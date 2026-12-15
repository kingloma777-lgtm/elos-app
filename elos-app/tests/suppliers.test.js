'use strict';

/**
 * 🚚 الموردون — الإضافة والتعديل والحذف والاستيراد الجماعي.
 *
 * المرجع: `D:\elos-full\db.js` — 14206 · 14247 · 14312 · 14359.
 *
 * ما تحرسه هذه المجموعة — **المال** لا الشكل:
 *   · **الرصيد المخزّن = الافتتاحي + الدفتر** بعد كل عملية. هذا هو الشرط
 *     الذي يمنع افتراق قائمة الموردين عن «مستحق الموردين».
 *   · **الاستيراد لا ينسخ الرصيد** — `opening_balance` يُكتب، و`balance`
 *     يُشتق. الدورة تصدير→استيراد كانت تُضاعف المستحقات في الأصل القديم.
 *   · **تعديل الافتتاحي يزيح المخزّن بالفرق**، والرصيد المُرسل صريحًا بغير
 *     الفرق يُسجَّل قيد `adjustment` بالفرق.
 *   · **الحذف يرفض رصيدًا غير صفري**، ويُنعّم إن وُجد تاريخ مالي، ويفكّ
 *     ارتباط الصفوف قبل الحذف الفعلي.
 */

const test = require('node:test');
const assert = require('node:assert');

const { AppDatabase } = require('../src/db');
const { SliceBackend } = require('../src/backend/slice');
const { SettingsBackend } = require('../src/backend/settings');
const { SupplierBackend } = require('../src/backend/suppliers');
const { createViews, supplierBalanceSQL } = require('../src/main/db-views');
const { createAuth } = require('../src/main/auth');
const { createElosDb } = require('../src/main/elos-db');
const { tempDir, dbPaths, cleanup } = require('./helpers');

async function fresh(fn) {
  const dir = tempDir('elos-sup-');
  const { dbPath, metaPath } = dbPaths(dir);
  const app = new AppDatabase({ dbPath, metaPath });
  app.open();
  const d = app.db;

  d.prepare("INSERT INTO branches (id, code, name, is_hq, is_active) VALUES (1,'HQ','الرئيسية',1,1)").run();
  d.prepare('INSERT OR IGNORE INTO sync_control (id, branch_id) VALUES (1, 1)').run();

  const slice = new SliceBackend({ db: app });
  slice.provision();
  const settings = new SettingsBackend({ db: app });
  const suppliers = new SupplierBackend({ db: app });
  const views = createViews({ app });
  const auth = createAuth({ app });
  auth.provision();
  auth.createUser({ username: 'owner', password: 'owner-1234', role: 'admin' });

  const ctx = { app, slice, settings, suppliers, views, auth };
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

  // الرصيد المشتق — يُقرأ بنفس النصّ الذي تقرأه به الشاشات.
  const derived = (id) => d.prepare(`SELECT ${supplierBalanceSQL('s')} AS b FROM suppliers s WHERE s.id = ?`).get(id).b;
  const stored = (id) => Number(d.prepare('SELECT balance FROM suppliers WHERE id = ?').get(id).balance) || 0;

  try {
    return await fn({ app, d, call, sid, derived, stored });
  } finally {
    app.close();
    cleanup(dir);
  }
}

test('t-SUP-1: إضافة مورد — الرصيد المخزّن يساوي الافتتاحي والمشتق', async () => {
  await fresh(async ({ d, call, derived, stored }) => {
    const res = await call('suppliers-add', 'POST', {
      name: 'مورد الجملة', phone: '01001234567', address: 'القاهرة', opening_balance: 750,
    });
    assert.strictEqual(res.status, 200, JSON.stringify(res.body));
    assert.strictEqual(res.body.ok, true);
    const id = res.body.id;

    const row = d.prepare('SELECT * FROM suppliers WHERE id = ?').get(id);
    assert.strictEqual(row.name, 'مورد الجملة');
    assert.strictEqual(row.phone, '01001234567');
    assert.strictEqual(row.opening_balance, 750);
    assert.strictEqual(stored(id), 750);
    assert.strictEqual(derived(id), 750);

    const noName = await call('suppliers-add', 'POST', { phone: '0100' });
    assert.strictEqual(noName.status, 400);
  });
});

test('t-SUP-2: تعديل الافتتاحي يزيح المخزّن بالفرق وحده', async () => {
  await fresh(async ({ d, call, derived, stored }) => {
    const created = await call('suppliers-add', 'POST', { name: 'مورد', opening_balance: 1000 });
    const id = created.body.id;

    const res = await call('suppliers-update', 'POST', { id, opening_balance: 1600 });
    assert.strictEqual(res.status, 200, JSON.stringify(res.body));
    assert.strictEqual(res.body.rev, 1);
    assert.strictEqual(stored(id), 1600, 'زيادة ٦٠٠ على المخزّن');
    assert.strictEqual(derived(id), 1600);
    assert.strictEqual(
      d.prepare('SELECT COUNT(*) n FROM supplier_transactions WHERE supplier_id = ?').get(id).n, 0,
      'إزاحة الافتتاحي ليست قيدًا'
    );

    // الحقول الأخرى لا تتغيّر إن لم تُرسل.
    const again = await call('suppliers-update', 'POST', { id, name: 'مورد جديد' });
    assert.strictEqual(again.status, 200, JSON.stringify(again.body));
    const row = d.prepare('SELECT name, opening_balance, phone FROM suppliers WHERE id = ?').get(id);
    assert.strictEqual(row.name, 'مورد جديد');
    assert.strictEqual(row.opening_balance, 1600);
    assert.strictEqual(row.phone, null);
  });
});

test('t-SUP-3: رصيد صريح بغير فرق الافتتاحي يُسجَّل قيد تسوية', async () => {
  await fresh(async ({ d, call, derived, stored }) => {
    const created = await call('suppliers-add', 'POST', { name: 'مورد', opening_balance: 500 });
    const id = created.body.id;

    const res = await call('suppliers-update', 'POST', { id, balance: 800 });
    assert.strictEqual(res.status, 200, JSON.stringify(res.body));
    assert.strictEqual(stored(id), 800);

    const adj = d.prepare(
      "SELECT * FROM supplier_transactions WHERE supplier_id = ? AND type = 'adjustment' AND reference_type = 'manual_balance'"
    ).all(id);
    assert.strictEqual(adj.length, 1, 'قيد واحد بالفرق');
    assert.strictEqual(Number(adj[0].amount), 300);
    assert.strictEqual(Number(adj[0].balance_before), 500);
    assert.strictEqual(Number(adj[0].balance_after), 800);

    // الدفتر يحمل القيد ⇒ المشتق يجب أن يطابق المخزّن.
    assert.strictEqual(derived(id), 800, `المشتق ${derived(id)} ≠ المخزّن 800`);
  });
});

test('t-SUP-4: rev قديم يُرفض 409', async () => {
  await fresh(async ({ call }) => {
    const created = await call('suppliers-add', 'POST', { name: 'مورد' });
    const id = created.body.id;

    const first = await call('suppliers-update', 'POST', { id, name: 'أ', expected_rev: 0 });
    assert.strictEqual(first.status, 200, JSON.stringify(first.body));

    const stale = await call('suppliers-update', 'POST', { id, name: 'ب', expected_rev: 0 });
    assert.strictEqual(stale.status, 409, JSON.stringify(stale.body));
    assert.match(stale.body.error, /جلسة تانية/);

    const missing = await call('suppliers-update', 'POST', { id: 999, name: 'x' });
    assert.strictEqual(missing.status, 404);
  });
});

test('t-SUP-5: الاستيراد لا ينسخ الرصيد — التصدير ثم الاستيراد لا يضاعف', async () => {
  await fresh(async ({ d, call, derived, stored }) => {
    const created = await call('suppliers-add', 'POST', { name: 'مورد دفتر', phone: '01055555555', opening_balance: 200 });
    const id = created.body.id;
    // دفتر حركات: توريد ١٠٠٠ ⇒ المشتق 1200
    d.prepare(`INSERT INTO supplier_transactions (supplier_id, type, amount, branch_id)
               VALUES (?, 'purchase', 1000, 1)`).run(id);
    d.prepare(`UPDATE suppliers SET balance = (SELECT ROUND(${supplierBalanceSQL('s2')}, 2) FROM suppliers s2 WHERE s2.id = suppliers.id) WHERE id = ?`).run(id);
    assert.strictEqual(derived(id), 1200);

    // ملف تصدير: عمود «الرصيد الافتتاحي» فيه الرصيد **الحالي** 1200 (كما يفعل التصدير)
    const res = await call('suppliers-bulk-import', 'POST', {
      mode: 'update',
      rows: [{ name: 'مورد دفتر', phone: '01055555555', opening_balance: 1200 }],
    });
    assert.strictEqual(res.status, 200, JSON.stringify(res.body));
    assert.strictEqual(res.body.updated, 1);

    assert.strictEqual(Number(d.prepare('SELECT opening_balance FROM suppliers WHERE id = ?').get(id).opening_balance), 1200);
    // المخزّن = الافتتاحي الجديد + الدفتر = 1200 + 1000 = 2200 (لا 1200 + 1200 + 1000)
    assert.strictEqual(derived(id), 2200, `المشتق ${derived(id)}`);
    assert.strictEqual(stored(id), 2200, 'المخزّن تابع للمشتق بعد الاستيراد');
  });
});

test('t-SUP-6: الاستيراد — العدّادات والتمييز بالهاتف وadd يتخطّى الموجود', async () => {
  await fresh(async ({ d, call }) => {
    await call('suppliers-add', 'POST', { name: 'موجود', phone: '01011111111' });

    const res = await call('suppliers-bulk-import', 'POST', {
      rows: [
        { name: 'جديد ١', phone: '01022222222', opening_balance: 50 },
        { name: 'موجود', phone: '01011111111' },   // يتخطّى في وضع add
        { name: '   ' },
        { name: 'بلا هاتف' },                      // لا مفتاح ⇒ يُضاف
      ],
    });
    assert.strictEqual(res.status, 200, JSON.stringify(res.body));
    assert.strictEqual(res.body.added, 2);
    assert.strictEqual(res.body.skipped, 1);
    assert.strictEqual(res.body.updated, 0);
    assert.strictEqual(res.body.total, 4);
    assert.strictEqual(res.body.errors.length, 1, 'سطر بلا اسم يُعدّ خطأً');
    assert.strictEqual(d.prepare('SELECT COUNT(*) n FROM suppliers').get().n, 3);
  });
});

test('t-SUP-7: الحذف يرفض رصيدًا غير صفري', async () => {
  await fresh(async ({ d, call }) => {
    const created = await call('suppliers-add', 'POST', { name: 'مدين', opening_balance: 300 });
    const res = await call('suppliers-delete', 'POST', { id: created.body.id });
    assert.strictEqual(res.status, 400, JSON.stringify(res.body));
    assert.match(res.body.error, /لا يمكن حذف مورد لديه رصيد/);
    assert.strictEqual(d.prepare('SELECT COUNT(*) n FROM suppliers').get().n, 1);
  });
});

test('t-SUP-8: تاريخ مالي ⇒ حذف ناعم، وبلا تاريخ ⇒ فعلي مع فكّ الارتباط', async () => {
  await fresh(async ({ d, call }) => {
    const withHistory = await call('suppliers-add', 'POST', { name: 'له دفتر' });
    const clean = await call('suppliers-add', 'POST', { name: 'نظيف' });
    const idHist = withHistory.body.id;
    const idClean = clean.body.id;

    d.prepare(`INSERT INTO supplier_transactions (supplier_id, type, amount, branch_id) VALUES (?, 'purchase', 500, 1)`).run(idHist);
    // تصفير المخزّن يدويًا: الرصيد المشتق 500، والحذف مرفوض قبل التسوية — نسوّيه بقيد معاكس.
    d.prepare(`INSERT INTO supplier_transactions (supplier_id, type, amount, branch_id) VALUES (?, 'payment', 500, 1)`).run(idHist);
    d.prepare(`UPDATE suppliers SET balance = 0 WHERE id = ?`).run(idHist);

    const soft = await call('suppliers-delete', 'POST', { id: idHist });
    assert.strictEqual(soft.status, 200, JSON.stringify(soft.body));
    assert.strictEqual(soft.body.softDeleted, true);
    assert.ok(soft.body.historyCount >= 1);
    const row = d.prepare('SELECT is_active, deleted_at FROM suppliers WHERE id = ?').get(idHist);
    assert.strictEqual(row.is_active, 0);
    assert.ok(row.deleted_at);

    // المورد النظيف: حذف فعلي، وصفوفه المرتبطة تُفكّ.
    d.prepare("INSERT INTO devices (id, type, model, status, supplier_id, branch_id) VALUES (1, 'Apple', 'iPhone', 'in_stock', ?, 1)").run(idClean);
    const hard = await call('suppliers-delete', 'POST', { id: idClean });
    assert.strictEqual(hard.status, 200, JSON.stringify(hard.body));
    assert.strictEqual(hard.body.softDeleted, false);
    assert.strictEqual(d.prepare('SELECT COUNT(*) n FROM suppliers WHERE id = ?').get(idClean).n, 0);
    assert.strictEqual(d.prepare('SELECT supplier_id FROM devices WHERE id = 1').get().supplier_id, null);

    const missing = await call('suppliers-delete', 'POST', { id: 999 });
    assert.strictEqual(missing.status, 404);
  });
});

test('t-SUP-9: الاستيراد يرفض جسمًا فارغًا وملفًا بترميز مكسور', async () => {
  await fresh(async ({ d, call }) => {
    const empty = await call('suppliers-bulk-import', 'POST', { rows: [] });
    assert.strictEqual(empty.status, 400);
    assert.match(empty.body.error, /لا توجد بيانات للاستيراد/);

    const broken = await call('suppliers-bulk-import', 'POST', {
      rows: [{ name: '\uFFFD\uFFFD' }, { name: '\uFFFD\uFFFD' }, { name: '\uFFFD\uFFFD' }],
    });
    assert.strictEqual(broken.status, 400, JSON.stringify(broken.body));
    assert.strictEqual(d.prepare('SELECT COUNT(*) n FROM suppliers').get().n, 0);
  });
});

test('t-SUP-10: بلا جلسة مسارات الموردين مرفوضة 401', async () => {
  await fresh(async ({ d, call }) => {
    for (const [route, body] of [
      ['suppliers-add', { name: 'x' }],
      ['suppliers-update', { id: 1, name: 'x' }],
      ['suppliers-delete', { id: 1 }],
      ['suppliers-bulk-import', { rows: [{ name: 'x' }] }],
    ]) {
      const res = await call(route, 'POST', body, null);
      assert.strictEqual(res.status, 401, `${route} بلا جلسة`);
    }
    assert.strictEqual(d.prepare('SELECT COUNT(*) n FROM suppliers').get().n, 0);
  });
});
