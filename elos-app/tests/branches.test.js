'use strict';

/**
 * 🏢 الفروع — إضافة وتعديل وحذف وبحث وتوكن المزامنة.
 *
 * المرجع: `D:\elos-full\db.js` — 14942 · 14978 · 15202 · 15957 · 15028 · 15046
 * و`db/schema.js:1044 · 1070`.
 *
 * ما تحرسه هذه المجموعة — **حالة القاعدة** لا رمز الردّ:
 *   · **الفرع يُولد كاملًا**: صفّ الفرع + عدّاداته (بادئة `B02-`) + مخازنه
 *     الأربعة، في معاملة واحدة. فرع بلا عدّاد يصدر فاتورة برقم فرع آخر.
 *   · **`sync_enabled` يُفتح** عند أول فرع إضافي — من هنا الشركة متعددة.
 *   · **الرئيسي وفرع الجهاز محميّان**: لا حذف ولا إيقاف.
 *   · **الحذف للفاضي وحده**: السقّالة المزروعة لا تُحسب بيانات، وصفّ واحد
 *     فوقها ⇒ 409 مع اقتراح الإيقاف، ولا يُحذف شيء.
 *   · **الحذف يترك أثرًا للمزامنة**: قيود `sync_outbox` + شواهد السحابة.
 *   · **البحث لا يرى فرعي**: صفوف فرع الجهاز مستثناة، والتكلفة محجوبة عن
 *     غير المدير/المدير التنفيذي.
 *   · **مفاتيح الإدارة للمدير وحده**: دور يملك `settings/write` وليس admin
 *     يُرفض بـ403 — الفحص على الدور لا على الصلاحية.
 */

const test = require('node:test');
const assert = require('node:assert');

const { AppDatabase } = require('../src/db');
const { SliceBackend } = require('../src/backend/slice');
const { SettingsBackend } = require('../src/backend/settings');
const { BranchBackend, SEEDED_ROWS, provisionBranchWarehouses } = require('../src/backend/branches');
const { createViews } = require('../src/main/db-views');
const { createAuth } = require('../src/main/auth');
const { createElosDb } = require('../src/main/elos-db');
const { tempDir, dbPaths, cleanup } = require('./helpers');

async function fresh(fn, opts = {}) {
  const dir = tempDir('elos-br-');
  const { dbPath, metaPath } = dbPaths(dir);
  const app = new AppDatabase({ dbPath, metaPath });
  app.open();
  const d = app.db;

  d.prepare("INSERT INTO branches (id, code, name, is_hq, is_active) VALUES (1,'HQ','الرئيسية',1,1)").run();
  d.prepare('INSERT OR IGNORE INTO sync_control (id, branch_id) VALUES (1, 1)').run();
  d.prepare('UPDATE sync_control SET branch_id = 1, sync_enabled = 0 WHERE id = 1').run();

  const slice = new SliceBackend({ db: app });
  slice.provision();
  const settings = new SettingsBackend({ db: app });
  const branches = new BranchBackend({ db: app });
  const views = createViews({ app });
  const auth = createAuth({ app });
  auth.provision();
  auth.createUser({ username: 'owner', password: 'owner-1234', role: 'admin' });

  if (opts.withNotAdminPower) {
    d.prepare("INSERT INTO auth_roles (name, permissions, is_system) VALUES (?, ?, 0)").run(
      'power', JSON.stringify(auth.roleByName('admin').permissions)
    );
    auth.createUser({ username: 'power', password: 'power-1234', role: 'power' });
  }

  const ctx = { app, slice, settings, branches, views, auth };
  const handle = createElosDb({ backend: () => ctx, counter: () => {} });

  const login = (u, pw) => auth.login({ username: u, password: pw }).sessionId;
  const sid = login('owner', 'owner-1234');
  const powerSid = opts.withNotAdminPower ? login('power', 'power-1234') : null;

  const call = async (route, method = 'GET', body = null, as = sid) => {
    const res = await handle({
      url: `elos-db://${route}`,
      method,
      text: async () => (body === null ? '' : JSON.stringify(body)),
      headers: new Map(as ? [['x-session-id', as]] : []),
    });
    return { status: res.status, body: await res.json() };
  };

  try {
    return await fn({ app, d, call, sid, powerSid, branches, auth });
  } finally {
    app.close();
    cleanup(dir);
  }
}

test('t-BR-1: إضافة فرع تُولد عدّاداته ومخازنه وتفتح صندوق الصادر', async () => {
  await fresh(async ({ d, call }) => {
    // الفرع الرئيسي لازم يكون له عدّاد ومخازن حتى يُشتق منهما الجديد.
    d.prepare("UPDATE invoice_counters SET prefix = 'INV-', last_number = 12 WHERE branch_id = 1 AND type = 'sale'").run();
    provisionBranchWarehouses(d, 1);

    const res = await call('branches-add', 'POST', { name: 'فرع طنطا', code: 'TNT', phone: '0100' });
    assert.strictEqual(res.status, 200, JSON.stringify(res.body));
    assert.strictEqual(res.body.success, true);
    const id = res.body.id;
    assert.ok(id > 1);

    const row = d.prepare('SELECT * FROM branches WHERE id = ?').get(id);
    assert.strictEqual(row.name, 'فرع طنطا');
    assert.strictEqual(row.code, 'TNT');
    assert.strictEqual(row.is_hq, 0);
    assert.strictEqual(row.is_active, 1);

    // عدّاد مُشتقّ من الرئيسي ببادئة الفرع، ويبدأ من صفر.
    const counter = d.prepare("SELECT * FROM invoice_counters WHERE branch_id = ? AND type = 'sale'").get(id);
    assert.ok(counter, 'عدّاد الفاتورة مطلوب');
    assert.strictEqual(counter.prefix, 'INV-B02-');
    assert.strictEqual(counter.last_number, 0);

    // أربعة مخازن الفرع الافتراضية.
    const wh = d.prepare('SELECT type FROM warehouses WHERE branch_id = ? ORDER BY id').all(id).map((r) => r.type);
    assert.deepStrictEqual(wh.sort(), ['accessories', 'devices', 'fixed_assets', 'repair_parts']);

    // من هنا الشركة متعددة الفروع → صندوق الصادر يعمل.
    assert.strictEqual(d.prepare('SELECT sync_enabled FROM sync_control WHERE id = 1').get().sync_enabled, 1);
  });
});

test('t-BR-2: رمز مكرّر أو ناقص مرفوض، والاسم مطلوب', async () => {
  await fresh(async ({ d, call }) => {
    const ok = await call('branches-add', 'POST', { name: 'فرع أ', code: 'AA' });
    assert.strictEqual(ok.status, 200, JSON.stringify(ok.body));

    const dup = await call('branches-add', 'POST', { name: 'فرع ب', code: 'AA' });
    assert.strictEqual(dup.status, 400);
    assert.match(dup.body.error, /مستخدم بالفعل/);

    const noCode = await call('branches-add', 'POST', { name: 'فرع ج' });
    assert.strictEqual(noCode.status, 400);
    assert.match(noCode.body.error, /رمز الفرع مطلوب/);

    const noName = await call('branches-add', 'POST', { code: 'CC' });
    assert.strictEqual(noName.status, 400);
    assert.match(noName.body.error, /اسم الفرع مطلوب/);

    const longCode = await call('branches-add', 'POST', { name: 'فرع د', code: 'X'.repeat(21) });
    assert.strictEqual(longCode.status, 400);
    assert.match(longCode.body.error, /20 حرف/);

    assert.strictEqual(d.prepare('SELECT COUNT(*) n FROM branches').get().n, 2, 'لا فرع زيادة');
  });
});

test('t-BR-3: التعديل يغيّر الحقول المرسلة وحدها، ويرفض رمزًا مكرّرًا', async () => {
  await fresh(async ({ d, call }) => {
    const a = await call('branches-add', 'POST', { name: 'فرع أ', code: 'AA', phone: '111' });
    const b = await call('branches-add', 'POST', { name: 'فرع ب', code: 'BB' });

    const res = await call('branches-update', 'POST', { id: a.body.id, name: 'فرع أ الجديد' });
    assert.strictEqual(res.status, 200, JSON.stringify(res.body));
    assert.strictEqual(res.body.changed, 1);

    const row = d.prepare('SELECT * FROM branches WHERE id = ?').get(a.body.id);
    assert.strictEqual(row.name, 'فرع أ الجديد');
    assert.strictEqual(row.code, 'AA', 'الرمز لم يُرسل فلا يتغيّر');
    assert.strictEqual(row.phone, '111');

    const dup = await call('branches-update', 'POST', { id: a.body.id, code: 'BB' });
    assert.strictEqual(dup.status, 400);
    assert.match(dup.body.error, /مستخدم بالفعل/);

    const none = await call('branches-update', 'POST', { id: b.body.id });
    assert.strictEqual(none.status, 200);
    assert.strictEqual(none.body.changed, 0);

    const missing = await call('branches-update', 'POST', { id: 999, name: 'x' });
    assert.strictEqual(missing.status, 404);
  });
});

test('t-BR-4: لا إيقاف للرئيسي ولا لفرع الجهاز، والإيقاف لغيرهما مسموح', async () => {
  await fresh(async ({ d, call }) => {
    const a = await call('branches-add', 'POST', { name: 'فرع أ', code: 'AA' });

    const hq = await call('branches-update', 'POST', { id: 1, is_active: 0 });
    assert.strictEqual(hq.status, 400);
    assert.match(hq.body.error, /الفرع الرئيسي/);

    const mine = await call('branches-update', 'POST', { id: 1, name: 'الرئيسية' });
    assert.strictEqual(mine.status, 200, JSON.stringify(mine.body));

    // فرع الجهاز = 1 هنا، فإيقافه مرفوض بالرسالة الأولى (الرئيسي).
    const self = await call('branches-update', 'POST', { id: 1, is_active: 0 });
    assert.strictEqual(self.status, 400);

    const other = await call('branches-update', 'POST', { id: a.body.id, is_active: 0 });
    assert.strictEqual(other.status, 200, JSON.stringify(other.body));
    assert.strictEqual(d.prepare('SELECT is_active FROM branches WHERE id = ?').get(a.body.id).is_active, 0);
  });
});

test('t-BR-5: الحذف يرفض الفرع الرئيسي وفرع الجهاز', async () => {
  await fresh(async ({ call }) => {
    const hq = await call('branches-delete', 'POST', { id: 1 });
    assert.strictEqual(hq.status, 400);
    assert.match(hq.body.error, /الفرع الرئيسي/);

    const missing = await call('branches-delete', 'POST', { id: 999 });
    assert.strictEqual(missing.status, 404);
  });
});

test('t-BR-6: الفرع الفاضي يُحذف — السقّالة المزروعة لا تُحسب بيانات', async () => {
  await fresh(async ({ d, call }) => {
    const res = await call('branches-add', 'POST', { name: 'فرع فاضي', code: 'EMP' });
    const id = res.body.id;

    // السقّالة موجودة فعلًا: ٤ مخازن + ٣ محافظ + ٥ محافظ تحويلات.
    assert.strictEqual(d.prepare('SELECT COUNT(*) n FROM warehouses WHERE branch_id = ?').get(id).n, SEEDED_ROWS.warehouses);
    for (let i = 0; i < SEEDED_ROWS.payment_wallets; i++) {
      d.prepare("INSERT INTO payment_wallets (name, type, is_default, is_active, branch_id) VALUES (?, 'cash', 0, 1, ?)").run(`محفظة ${i}`, id);
    }
    for (let i = 0; i < SEEDED_ROWS.transfer_wallets; i++) {
      d.prepare("INSERT INTO transfer_wallets (name, type, balance, is_active, branch_id) VALUES (?, 'cash', 0, 1, ?)").run(`تحويل ${i}`, id);
    }

    const del = await call('branches-delete', 'POST', { id });
    assert.strictEqual(del.status, 200, JSON.stringify(del.body));
    assert.strictEqual(del.body.success, true);
    assert.strictEqual(del.body.name, 'فرع فاضي');
    assert.strictEqual(del.body.removed.warehouses, SEEDED_ROWS.warehouses);

    assert.strictEqual(d.prepare('SELECT COUNT(*) n FROM branches WHERE id = ?').get(id).n, 0);
    assert.strictEqual(d.prepare('SELECT COUNT(*) n FROM warehouses WHERE branch_id = ?').get(id).n, 0);
    assert.strictEqual(d.prepare('SELECT COUNT(*) n FROM payment_wallets WHERE branch_id = ?').get(id).n, 0);
    assert.strictEqual(d.prepare('SELECT COUNT(*) n FROM transfer_wallets WHERE branch_id = ?').get(id).n, 0);
  });
});

test('t-BR-7: الفرع الذي عليه بيانات لا يُحذف — 409 مع اقتراح الإيقاف', async () => {
  await fresh(async ({ d, call }) => {
    const res = await call('branches-add', 'POST', { name: 'فرع شغّال', code: 'BUSY' });
    const id = res.body.id;

    // صفّ واحد فوق السقّالة = بيانات عميل.
    d.prepare(`INSERT INTO accessories (name, quantity, purchase_price, sell_price, branch_id)
               VALUES ('شاحن', 3, 10, 20, ?)`).run(id);

    const del = await call('branches-delete', 'POST', { id });
    assert.strictEqual(del.status, 409, JSON.stringify(del.body));
    assert.match(del.body.error, /عليه بيانات فمايتحذفش/);
    assert.match(del.body.error, /استخدم «إيقاف»/);

    assert.strictEqual(d.prepare('SELECT COUNT(*) n FROM branches WHERE id = ?').get(id).n, 1, 'الفرع باقٍ');
    assert.strictEqual(d.prepare('SELECT COUNT(*) n FROM accessories WHERE branch_id = ?').get(id).n, 1);
  });
});

test('t-BR-8: عدّاد اشتغل يمنع الحذف حتى لو الصفوف اختفت', async () => {
  await fresh(async ({ d, call }) => {
    // الفرع الجديد يورّث عدّادات الرئيسي — فلازم يكون له عدّاد أولًا.
    d.prepare("UPDATE invoice_counters SET prefix = 'INV-', last_number = 3 WHERE branch_id = 1 AND type = 'sale'").run();

    const res = await call('branches-add', 'POST', { name: 'فرع أصدر', code: 'INV' });
    const id = res.body.id;
    d.prepare("UPDATE invoice_counters SET last_number = 5 WHERE branch_id = ? AND type = 'sale'").run(id);

    const del = await call('branches-delete', 'POST', { id });
    assert.strictEqual(del.status, 409, JSON.stringify(del.body));
    assert.match(del.body.error, /invoice_counters/);
  });
});

test('t-BR-9: الحذف يترك قيود صندوق الصادر وشواهد السحابة', async () => {
  await fresh(async ({ d, call }) => {
    const res = await call('branches-add', 'POST', { name: 'فرع مؤقت', code: 'TMP' });
    const id = res.body.id;
    const whIds = d.prepare('SELECT id FROM warehouses WHERE branch_id = ?').all(id).map((r) => r.id);

    const del = await call('branches-delete', 'POST', { id });
    assert.strictEqual(del.status, 200, JSON.stringify(del.body));

    const branchTomb = d.prepare("SELECT * FROM sync_outbox WHERE tbl = 'branches' AND row_id = ?").get(id);
    assert.ok(branchTomb, 'قيود حذف الفرع مطلوب');
    assert.strictEqual(branchTomb.op, 'D');

    const whTombs = d.prepare("SELECT COUNT(*) n FROM sync_outbox WHERE tbl = 'warehouses'").get().n;
    assert.strictEqual(whTombs, whIds.length, 'كل مخازن الفرع لها قيود حذف');

    const cloudBranch = d.prepare(
      "SELECT COUNT(*) n FROM pending_supabase_deletes WHERE table_name = 'sync_branches' AND local_id = ?"
    ).get(id).n;
    assert.strictEqual(cloudBranch, 1);

    const cloudWh = d.prepare(
      "SELECT COUNT(*) n FROM pending_supabase_deletes WHERE table_name = 'sync_warehouses'"
    ).get().n;
    assert.strictEqual(cloudWh, whIds.length);
  });
});

test('t-BR-10: البحث يرى بضاعة الفروع التانية وحدها، والتكلفة للمدير', async () => {
  await fresh(async ({ d, call }) => {
    const res = await call('branches-add', 'POST', { name: 'فرع تاني', code: 'B2' });
    const other = res.body.id;

    d.prepare(`INSERT INTO accessories (name, barcode, quantity, purchase_price, sell_price, branch_id)
               VALUES ('شاحن سريع', 'ACC-1', 7, 40, 90, ?)`).run(other);
    d.prepare(`INSERT INTO accessories (name, barcode, quantity, purchase_price, sell_price, branch_id)
               VALUES ('شاحن سريع', 'ACC-1', 9, 40, 90, 1)`).run();

    const r = await call('branch-search?q=شاحن&type=accessory');
    assert.strictEqual(r.status, 200, JSON.stringify(r.body));
    assert.strictEqual(r.body.items.length, 1, 'فرع الجهاز مستثنى');
    const item = r.body.items[0];
    assert.strictEqual(item.item_type, 'accessory');
    assert.strictEqual(item.branch_id, other);
    assert.strictEqual(item.branch_name, 'فرع تاني');
    assert.strictEqual(item.available, 7);
    assert.strictEqual(item.cost, 40, 'المدير يرى التكلفة');
    assert.strictEqual(item.has_open_request, 0);

    const short = await call('branch-search?q=ش');
    assert.strictEqual(short.status, 200);
    assert.deepStrictEqual(short.body.items, [], 'أقل من حرفين لا يبحث');
  });
});

test('t-BR-11: توكن المزامنة — غائب 400، وقصير 400، وصحيح يُكتب ويُقرأ', async () => {
  await fresh(async ({ d, call }) => {
    const none = await call('branches/join-token');
    assert.strictEqual(none.status, 400, JSON.stringify(none.body));
    assert.match(none.body.error, /مش قادر يسجّل/);

    const short = await call('branches/set-sync-token', 'POST', { token: '1234567890' });
    assert.strictEqual(short.status, 400);
    assert.match(short.body.error, /الكود مش مظبوط/);

    const token = 'tok_0123456789abcdef';
    const ok = await call('branches/set-sync-token', 'POST', { token });
    assert.strictEqual(ok.status, 200, JSON.stringify(ok.body));
    assert.strictEqual(ok.body.success, true);

    const row = d.prepare("SELECT value, branch_id FROM settings WHERE key = 'mobile_link_sync_token'").get();
    assert.strictEqual(row.value, token);
    // 🔴 `mobile_link_sync_token` **إعداد شركة** بقصد (db/context.js:456):
    //    الإعدادات تتزامن بشرط `branch_id = 0`، ولو صار إعداد فرع لخرج الفرع
    //    الجديد بلا توكن فتوقف عن المزامنة بلا خطأ ظاهر.
    assert.strictEqual(row.branch_id, 0, 'التوكن إعداد شركة لا إعداد فرع');

    const read = await call('branches/join-token');
    assert.strictEqual(read.status, 200, JSON.stringify(read.body));
    assert.strictEqual(read.body.token, token);

    const audit = d.prepare("SELECT COUNT(*) n FROM audit_log WHERE action = 'BRANCH_SYNC_TOKEN_SET'").get().n;
    assert.strictEqual(audit, 1);
  });
});

test('t-BR-12: مسارات الإدارة للمدير وحده — دور بصلاحيات كاملة وليس admin يُرفض', async () => {
  await fresh(async ({ d, call, powerSid }) => {
    const add = await call('branches-add', 'POST', { name: 'فرع', code: 'P1' }, powerSid);
    assert.strictEqual(add.status, 403, JSON.stringify(add.body));
    assert.match(add.body.error, /للمديرين فقط/);

    const del = await call('branches-delete', 'POST', { id: 2 }, powerSid);
    assert.strictEqual(del.status, 403);

    const tok = await call('branches/join-token', 'GET', null, powerSid);
    assert.strictEqual(tok.status, 403);

    const setTok = await call('branches/set-sync-token', 'POST', { token: 'x'.repeat(20) }, powerSid);
    assert.strictEqual(setTok.status, 403);

    assert.strictEqual(d.prepare('SELECT COUNT(*) n FROM branches').get().n, 1, 'لا فرع اتضاف');

    // والبحث متاح له (قراءة مخزون) — الفحص على الدور يخص الإدارة وحدها.
    const search = await call('branch-search?q=شاحن', 'GET', null, powerSid);
    assert.strictEqual(search.status, 200, JSON.stringify(search.body));
  }, { withNotAdminPower: true });
});

test('t-BR-13: بلا جلسة كل مسارات الفروع مرفوضة 401', async () => {
  await fresh(async ({ d, call }) => {
    for (const [route, method, body] of [
      ['branches-add', 'POST', { name: 'x', code: 'Y' }],
      ['branches-update', 'POST', { id: 1, name: 'x' }],
      ['branches-delete', 'POST', { id: 2 }],
      ['branches/join-token', 'GET', null],
      ['branches/set-sync-token', 'POST', { token: 'x'.repeat(20) }],
      ['branch-search?q=شاحن', 'GET', null],
    ]) {
      const res = await call(route, method, body, null);
      assert.strictEqual(res.status, 401, `${route} بلا جلسة`);
    }
    assert.strictEqual(d.prepare('SELECT COUNT(*) n FROM branches').get().n, 1);
  });
});
