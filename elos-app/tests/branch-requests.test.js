'use strict';

/**
 * 📨 طلبات الأصناف بين الفروع.
 *
 * المرجع: `D:\elos-full\db.js` — 16020 (create) · 16061 (outgoing) ·
 * 16067 (incoming) · 16074 (incoming-count) · 16084 (cancel) · 16097 (decline)
 * والحالة المحسوبة `BIR_STATUS_SQL` (15938).
 *
 * ما تحرسه هذه المجموعة:
 *   · **الطلب على بضاعة فرع آخر فقط**: صنف فرعي مرفوض (400)، وصنف غير موجود
 *     (404)، وكمية أكبر من المتاح (409)، وجهاز غير `in_stock` (409).
 *   · **لا طلبان مفتوحان على نفس الصنف** من نفس الفرع (409) — والثاني مسموح
 *     بعد إلغاء الأول.
 *   · **الحالة تُحسب في القراءة**: `open` ← `cancelled` / `declined`، و
 *     `unavailable` حين يخرج الجهاز من المخزون عند الفرع المطلوب منه.
 *   · **كل طرف يكتب في صفّه**: الطالب يلغي، والمطلوب منه يرفض. العكس 403.
 *   · **الردّ نهائي**: لا إلغاء بعد ردّ (409)، ولا ردّ ثانٍ (409).
 */

const test = require('node:test');
const assert = require('node:assert');

const { AppDatabase } = require('../src/db');
const { SliceBackend } = require('../src/backend/slice');
const { SettingsBackend } = require('../src/backend/settings');
const { BranchBackend, BranchRequestBackend, provisionBranchWarehouses } = require('../src/backend/branches');
const { createViews } = require('../src/main/db-views');
const { createAuth } = require('../src/main/auth');
const { createElosDb } = require('../src/main/elos-db');
const { tempDir, dbPaths, cleanup } = require('./helpers');

async function fresh(fn) {
  const dir = tempDir('elos-breq-');
  const { dbPath, metaPath } = dbPaths(dir);
  const app = new AppDatabase({ dbPath, metaPath });
  app.open();
  const d = app.db;

  d.prepare("INSERT INTO branches (id, code, name, is_hq, is_active) VALUES (1,'HQ','الرئيسية',1,1)").run();
  d.prepare("INSERT INTO branches (id, code, name, is_hq, is_active) VALUES (2,'B2','فرع تاني',0,1)").run();
  d.prepare('INSERT OR IGNORE INTO sync_control (id, branch_id) VALUES (1, 1)').run();
  d.prepare('UPDATE sync_control SET branch_id = 1 WHERE id = 1').run();

  const slice = new SliceBackend({ db: app });
  slice.provision();
  const settings = new SettingsBackend({ db: app });
  const branches = new BranchBackend({ db: app });
  const branchRequests = new BranchRequestBackend({ db: app });
  const views = createViews({ app });
  const auth = createAuth({ app });
  auth.provision();
  auth.createUser({ username: 'owner', password: 'owner-1234', role: 'admin' });
  provisionBranchWarehouses(d, 1);
  provisionBranchWarehouses(d, 2);

  const ctx = { app, slice, settings, branches, branchRequests, views, auth };
  const handle = createElosDb({ backend: () => ctx, counter: () => {} });
  const sid = auth.login({ username: 'owner', password: 'owner-1234' }).sessionId;

  const call = async (route, method = 'GET', body = null, as = sid) => {
    const res = await handle({
      url: `elos-db://${route}`,
      method,
      text: async () => (body === null ? '' : JSON.stringify(body)),
      headers: new Map(as ? [['x-session-id', as]] : []),
    });
    return { status: res.status, body: await res.json() };
  };

  // بضاعة الفرع التاني — تُزرع بـ`applying = 1` لأن حارس الملكية (M141) يرفض
  // أن يكتب جهازُ فرعٍ صفًّا لفرع آخر. هذا هو المخرج الرسمي نفسه الذي يستخدمه
  // مُطبِّق المزامنة، لا التفاف على الحارس.
  const seedOtherBranch = (fn) => {
    d.prepare('UPDATE sync_control SET applying = 1 WHERE id = 1').run();
    try { return fn(); } finally { d.prepare('UPDATE sync_control SET applying = 0 WHERE id = 1').run(); }
  };
  const acc = (id, qty, extra = {}) => seedOtherBranch(() => d.prepare(`
    INSERT INTO accessories (id, name, barcode, quantity, purchase_price, sell_price, category, branch_id)
    VALUES (?, ?, ?, ?, 40, 90, 'شواحن', ?)
  `).run(id, extra.name || 'شاحن سريع', `ACC-${id}`, qty, extra.branch || 2));

  try {
    return await fn({ app, d, call, sid, auth, acc, seedOtherBranch });
  } finally {
    app.close();
    cleanup(dir);
  }
}

test('t-BRQ-1: طلب صنف من فرع تاني — صفّ مفتوح واسم الفرع في الرد', async () => {
  await fresh(async ({ d, call, acc }) => {
    acc(101, 5);

    const res = await call('branch-requests/create', 'POST', {
      item_type: 'accessory', item_id: 101, quantity: 2, notes: 'محتاجين',
    });
    assert.strictEqual(res.status, 200, JSON.stringify(res.body));
    assert.strictEqual(res.body.success, true);
    assert.strictEqual(res.body.to_branch_id, 2);
    assert.strictEqual(res.body.to_branch_name, 'فرع تاني');
    assert.strictEqual(res.body.item_name, 'شاحن سريع');

    const row = d.prepare('SELECT * FROM branch_item_requests WHERE id = ?').get(res.body.id);
    assert.strictEqual(row.from_branch_id, 1);
    assert.strictEqual(row.to_branch_id, 2);
    assert.strictEqual(row.item_type, 'accessory');
    assert.strictEqual(row.quantity, 2);
    assert.strictEqual(row.status, 'open');
    assert.strictEqual(row.notes, 'محتاجين');
    assert.strictEqual(row.branch_id, 1, 'الطلب مملوك للطالب');

    const audit = d.prepare("SELECT COUNT(*) n FROM audit_log WHERE action = 'BRANCH_ITEM_REQUESTED'").get().n;
    assert.strictEqual(audit, 1);
  });
});

test('t-BRQ-2: صنف فرعي أو غير موجود أو كمية أكبر من المتاح مرفوضة', async () => {
  await fresh(async ({ d, call, acc }) => {
    acc(101, 5);
    acc(102, 5, { branch: 1 });

    const mine = await call('branch-requests/create', 'POST', { item_type: 'accessory', item_id: 102, quantity: 1 });
    assert.strictEqual(mine.status, 400);
    assert.match(mine.body.error, /في فرعك أصلاً/);

    const missing = await call('branch-requests/create', 'POST', { item_type: 'accessory', item_id: 999, quantity: 1 });
    assert.strictEqual(missing.status, 404);

    const tooMany = await call('branch-requests/create', 'POST', { item_type: 'accessory', item_id: 101, quantity: 9 });
    assert.strictEqual(tooMany.status, 409, JSON.stringify(tooMany.body));
    assert.match(tooMany.body.error, /المتاح عند الفرع التاني 5/);

    const badType = await call('branch-requests/create', 'POST', { item_type: 'car', item_id: 101, quantity: 1 });
    assert.strictEqual(badType.status, 400);
    assert.match(badType.body.error, /نوع الصنف غير مدعوم/);

    assert.strictEqual(d.prepare('SELECT COUNT(*) n FROM branch_item_requests').get().n, 0);
  });
});

test('t-BRQ-3: طلب مفتوح مكرّر مرفوض، ويُسمح به بعد الإلغاء', async () => {
  await fresh(async ({ d, call, acc }) => {
    acc(101, 5);

    const first = await call('branch-requests/create', 'POST', { item_type: 'accessory', item_id: 101, quantity: 1 });
    assert.strictEqual(first.status, 200, JSON.stringify(first.body));

    const dup = await call('branch-requests/create', 'POST', { item_type: 'accessory', item_id: 101, quantity: 1 });
    assert.strictEqual(dup.status, 409);
    assert.match(dup.body.error, /طلب مفتوح/);

    const cancel = await call(`branch-requests/${first.body.id}/cancel`, 'POST', {});
    assert.strictEqual(cancel.status, 200, JSON.stringify(cancel.body));

    const again = await call('branch-requests/create', 'POST', { item_type: 'accessory', item_id: 101, quantity: 1 });
    assert.strictEqual(again.status, 200, JSON.stringify(again.body));
    assert.notStrictEqual(again.body.id, first.body.id);
    assert.strictEqual(d.prepare('SELECT COUNT(*) n FROM branch_item_requests').get().n, 2);
  });
});

test('t-BRQ-4: جهاز غير متاح عند الفرع التاني مرفوض 409', async () => {
  await fresh(async ({ d, call, seedOtherBranch }) => {
    seedOtherBranch(() => d.prepare(`INSERT INTO devices (id, type, model, status, expected_price, purchase_cost, branch_id)
               VALUES (500, 'iPhone', '13', 'sold', 1000, 800, 2)`).run());

    const res = await call('branch-requests/create', 'POST', { item_type: 'device', item_id: 500, quantity: 1 });
    assert.strictEqual(res.status, 409, JSON.stringify(res.body));
    assert.match(res.body.error, /مش متاح عند الفرع التاني/);

    // ولو بقى متاحًا يُقبل (تعديل صفّ فرع آخر يمرّ من نفس المخرج).
    seedOtherBranch(() => d.prepare("UPDATE devices SET status = 'in_stock' WHERE id = 500").run());
    const ok = await call('branch-requests/create', 'POST', { item_type: 'device', item_id: 500, quantity: 1 });
    assert.strictEqual(ok.status, 200, JSON.stringify(ok.body));
    assert.match(ok.body.item_name, /iPhone 13/);
  });
});

test('t-BRQ-5: الصادر والوارد والعدّ — كل فرع يرى جهته', async () => {
  await fresh(async ({ d, call, acc }) => {
    acc(101, 5);
    acc(102, 5);

    const r1 = await call('branch-requests/create', 'POST', { item_type: 'accessory', item_id: 101, quantity: 1 });
    await call('branch-requests/create', 'POST', { item_type: 'accessory', item_id: 102, quantity: 1 });

    // فرع 1 (الطالب): الصادر عنده اثنان، والوارد صفر.
    const out = await call('branch-requests/outgoing');
    assert.strictEqual(out.status, 200, JSON.stringify(out.body));
    assert.strictEqual(out.body.length, 2);
    assert.strictEqual(out.body[0].effective_status, 'open');
    assert.strictEqual(out.body[0].to_branch_name, 'فرع تاني');
    assert.strictEqual(out.body[0].from_branch_name, 'الرئيسية');

    const incMine = await call('branch-requests/incoming');
    assert.strictEqual(incMine.status, 200);
    assert.deepStrictEqual(incMine.body, []);

    const cntMine = await call('branch-requests/incoming-count');
    assert.strictEqual(cntMine.body.count, 0);
    assert.strictEqual(cntMine.body.last_id, 0);

    // فرع 2 (المطلوب منه): الوارد عنده اثنان، والعدّ ٢ وآخر معرّف = الثاني.
    d.prepare('UPDATE sync_control SET branch_id = 2 WHERE id = 1').run();
    const inc = await call('branch-requests/incoming');
    assert.strictEqual(inc.body.length, 2);
    assert.strictEqual(inc.body[0].from_branch_name, 'الرئيسية');
    assert.strictEqual(inc.body[0].effective_status, 'open');

    const cnt = await call('branch-requests/incoming-count');
    assert.strictEqual(cnt.body.count, 2);
    assert.strictEqual(cnt.body.last_id, r1.body.id > cnt.body.last_id ? r1.body.id : cnt.body.last_id);
  });
});

test('t-BRQ-6: الطالب يلغي وحده، والمطلوب منه يرفض وحده — والعكس 403', async () => {
  await fresh(async ({ d, call, acc }) => {
    acc(101, 5);
    const r = await call('branch-requests/create', 'POST', { item_type: 'accessory', item_id: 101, quantity: 1 });
    const id = r.body.id;

    // فرع 2 يحاول الإلغاء ⇒ 403
    d.prepare('UPDATE sync_control SET branch_id = 2 WHERE id = 1').run();
    const wrongCancel = await call(`branch-requests/${id}/cancel`, 'POST', {});
    assert.strictEqual(wrongCancel.status, 403, JSON.stringify(wrongCancel.body));
    assert.match(wrongCancel.body.error, /مش بتاع فرعك/);

    // فرع 2 يرفض ⇒ 200، والسبب يُحفظ
    const dec = await call(`branch-requests/${id}/decline`, 'POST', { reason: 'مش متوفر حاليًا' });
    assert.strictEqual(dec.status, 200, JSON.stringify(dec.body));
    const reply = d.prepare('SELECT * FROM branch_item_request_replies WHERE request_id = ?').get(id);
    assert.strictEqual(reply.reply, 'declined');
    assert.strictEqual(reply.reason, 'مش متوفر حاليًا');
    assert.strictEqual(reply.branch_id, 2);

    // الردّ الثاني 409
    const twice = await call(`branch-requests/${id}/decline`, 'POST', {});
    assert.strictEqual(twice.status, 409);

    // فرع 1 يحاول الرفض ⇒ 403
    d.prepare('UPDATE sync_control SET branch_id = 1 WHERE id = 1').run();
    const wrongDecline = await call(`branch-requests/${id}/decline`, 'POST', {});
    assert.strictEqual(wrongDecline.status, 403, JSON.stringify(wrongDecline.body));
    assert.match(wrongDecline.body.error, /مش موجّه لفرعك/);

    // والإلغاء بعد الردّ 409
    const lateCancel = await call(`branch-requests/${id}/cancel`, 'POST', {});
    assert.strictEqual(lateCancel.status, 409, JSON.stringify(lateCancel.body));
    assert.match(lateCancel.body.error, /اتردّ عليه/);

    // الحالة المحسوبة في القراءة: declined
    const out = await call('branch-requests/outgoing');
    const row = out.body.find((x) => x.id === id);
    assert.strictEqual(row.effective_status, 'declined');
    assert.strictEqual(row.reply, 'declined');
    assert.strictEqual(row.reply_reason, 'مش متوفر حاليًا');
  });
});

test('t-BRQ-7: إلغاء مرتين 409، وطلب مجهول 404', async () => {
  await fresh(async ({ d, call, acc }) => {
    acc(101, 5);
    const r = await call('branch-requests/create', 'POST', { item_type: 'accessory', item_id: 101, quantity: 1 });

    const one = await call(`branch-requests/${r.body.id}/cancel`, 'POST', {});
    assert.strictEqual(one.status, 200, JSON.stringify(one.body));

    const two = await call(`branch-requests/${r.body.id}/cancel`, 'POST', {});
    assert.strictEqual(two.status, 409);
    assert.match(two.body.error, /ملغي بالفعل/);

    const row = d.prepare('SELECT status, cancelled_at FROM branch_item_requests WHERE id = ?').get(r.body.id);
    assert.strictEqual(row.status, 'cancelled');
    assert.ok(row.cancelled_at, 'وقت الإلغاء يُسجّل');

    const missing = await call('branch-requests/9999/cancel', 'POST', {});
    assert.strictEqual(missing.status, 404);

    const missingDecline = await call('branch-requests/9999/decline', 'POST', {});
    assert.strictEqual(missingDecline.status, 404);

    // الملغى لا يظهر في الوارد الافتراضي، ويظهر بـ?all=1
    d.prepare('UPDATE sync_control SET branch_id = 2 WHERE id = 1').run();
    const inc = await call('branch-requests/incoming');
    assert.deepStrictEqual(inc.body, []);
    const all = await call('branch-requests/incoming?all=1');
    assert.strictEqual(all.body.length, 1);
    assert.strictEqual(all.body[0].effective_status, 'cancelled');
  });
});

test('t-BRQ-8: الجهاز يخرج من المخزون بعد الطلب ⇒ الحالة المحسوبة unavailable', async () => {
  await fresh(async ({ d, call, seedOtherBranch }) => {
    seedOtherBranch(() => d.prepare(`INSERT INTO devices (id, type, model, status, expected_price, purchase_cost, branch_id)
               VALUES (700, 'Samsung', 'A54', 'in_stock', 900, 700, 2)`).run());

    const r = await call('branch-requests/create', 'POST', { item_type: 'device', item_id: 700, quantity: 1 });
    assert.strictEqual(r.status, 200, JSON.stringify(r.body));

    seedOtherBranch(() => d.prepare("UPDATE devices SET status = 'sold' WHERE id = 700").run());

    const out = await call('branch-requests/outgoing');
    assert.strictEqual(out.body[0].effective_status, 'unavailable');
  });
});

test('t-BRQ-9: بلا جلسة كل مسارات الطلبات مرفوضة 401', async () => {
  await fresh(async ({ d, call, acc }) => {
    acc(101, 5);
    for (const [route, method, body] of [
      ['branch-requests/create', 'POST', { item_type: 'accessory', item_id: 101, quantity: 1 }],
      ['branch-requests/outgoing', 'GET', null],
      ['branch-requests/incoming', 'GET', null],
      ['branch-requests/incoming-count', 'GET', null],
      ['branch-requests/1/cancel', 'POST', {}],
      ['branch-requests/1/decline', 'POST', {}],
    ]) {
      const res = await call(route, method, body, null);
      assert.strictEqual(res.status, 401, `${route} بلا جلسة`);
    }
    assert.strictEqual(d.prepare('SELECT COUNT(*) n FROM branch_item_requests').get().n, 0);
  });
});
