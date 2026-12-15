'use strict';

/**
 * 📋 الجرد — الجلسات والعدّ والترحيل والفروقات.
 *
 * المرجع: `D:\elos-full\db.js` — 41777-42700 و`db/stocktake-live.js`.
 *
 * ما تحرسه هذه المجموعة — **المخزون** لا الشكل:
 *   · **الجرد على الكمية الحية**: بيع أو توريد أثناء الجرد المفتوح يظهر في
 *     «كمية السيستم» للصنف غير المعدود، والترحيل يطبّق **الفرق وحده** فوق
 *     الكمية الحية — فالحركة بعد العد لا تُمحى.
 *   · **العجز هالك موثّق** لكل الأنواع (إكسسوار · قطعة · جهاز)، لا خصم صامت.
 *   · **الترحيل مرة واحدة**: `committed_at` يمنع ترحيل الصف مرتين.
 *   · **الإكمال يتطلب عدّ كل الأصناف**، والملغي لا يُكمل، والمكتمل لا يُحذف.
 *   · **رقم الجرد فريد لكل فرع** ويحمل مقعطعه.
 */

const test = require('node:test');
const assert = require('node:assert');

const { AppDatabase } = require('../src/db');
const { SliceBackend } = require('../src/backend/slice');
const { SettingsBackend } = require('../src/backend/settings');
const { StocktakeBackend } = require('../src/backend/stocktakes');
const { createViews } = require('../src/main/db-views');
const { createAuth } = require('../src/main/auth');
const { createElosDb } = require('../src/main/elos-db');
const { tempDir, dbPaths, cleanup } = require('./helpers');

async function fresh(fn) {
  const dir = tempDir('elos-stk-');
  const { dbPath, metaPath } = dbPaths(dir);
  const app = new AppDatabase({ dbPath, metaPath });
  app.open();
  const d = app.db;

  d.prepare("INSERT INTO branches (id, code, name, is_hq, is_active) VALUES (1,'HQ','الرئيسية',1,1)").run();
  d.prepare('INSERT OR IGNORE INTO sync_control (id, branch_id) VALUES (1, 1)').run();
  d.prepare(`INSERT INTO warehouses (id, name, type, is_active, branch_id) VALUES (1, 'الإكسسوارات', 'accessories', 1, 1)`).run();
  d.prepare(`INSERT INTO invoice_counters (branch_id, type, prefix, last_number) VALUES (1, 'stocktake', 'ST', 0)`).run();

  const slice = new SliceBackend({ db: app });
  slice.provision();
  const settings = new SettingsBackend({ db: app });
  const views = createViews({ app });
  const stocktakes = new StocktakeBackend({ db: app, views });
  const auth = createAuth({ app });
  auth.provision();
  auth.createUser({ username: 'owner', password: 'owner-1234', role: 'admin' });

  const ctx = {
    app, slice, settings, views, stocktakes, auth,
  };
  const handle = createElosDb({ backend: () => ctx, counter: () => {} });
  const sid = auth.login({ username: 'owner', password: 'owner-1234' }).sessionId;

  const call = async (route, method = 'GET', body = null) => {
    const res = await handle({
      url: `elos-db://${route}`,
      method,
      text: async () => (body === null ? '' : JSON.stringify(body)),
      headers: new Map([['x-session-id', sid]]),
    });
    return { status: res.status, body: await res.json() };
  };

  const addAccessory = (name, qty, cost, code) => Number(d.prepare(`
    INSERT INTO accessories (name, barcode, short_code, quantity, purchase_price, is_active, warehouse_id, branch_id)
    VALUES (?, ?, ?, ?, ?, 1, 1, 1)
  `).run(name, code, code, qty, cost).lastInsertRowid);

  const qtyOf = (id) => d.prepare('SELECT quantity FROM accessories WHERE id = ?').get(id).quantity;

  try {
    return await fn({
      app, d, call, stocktakes, addAccessory, qtyOf,
    });
  } finally {
    app.close();
    cleanup(dir);
  }
}

test('t-STK-1: إنشاء جرد — رقم بمقطع الفرع، وأصناف المخزن بكمياتها الحية، وجرد مفتوح واحد', async () => {
  await fresh(async ({ d, call, addAccessory }) => {
    addAccessory('شاحن', 7, 50, 'A-1');
    addAccessory('كيبل', 3, 10, 'A-2');

    const res = await call('stocktakes', 'POST', { warehouse_id: 1 });
    assert.strictEqual(res.status, 200, JSON.stringify(res.body));
    assert.strictEqual(res.body.total_items, 2);
    assert.match(res.body.stocktake_no, /^ST-\d{6}-0001$/);

    const items = d.prepare('SELECT * FROM stocktake_items WHERE stocktake_id = ? ORDER BY item_name').all(res.body.stocktake_id);
    assert.strictEqual(items.length, 2);
    const charger = items.find((i) => i.item_name === 'شاحن');
    assert.strictEqual(charger.system_quantity, 7);
    assert.strictEqual(charger.unit_cost, 50);
    assert.strictEqual(charger.counted_quantity, null);

    // جرد مفتوح ثانٍ لنفس المخزن مرفوض.
    const dup = await call('stocktakes', 'POST', { warehouse_id: 1 });
    assert.strictEqual(dup.status, 400, JSON.stringify(dup.body));
    assert.match(dup.body.error, /جرد مفتوح/);

    // مخزن غير موجود.
    const missing = await call('stocktakes', 'POST', { warehouse_id: 99 });
    assert.strictEqual(missing.status, 404);
  });
});

test('t-STK-2: العدّ بالباركود — يتجمّع، ولقطة «كمية السيستم» في لحظة أول عدّ', async () => {
  await fresh(async ({ d, call, addAccessory }) => {
    const accId = addAccessory('شاحن', 5, 40, 'A-1');
    const st = (await call('stocktakes', 'POST', { warehouse_id: 1 })).body;

    const first = await call(`stocktakes/${st.stocktake_id}/count`, 'POST', { barcode: 'A-1', quantity: 2 });
    assert.strictEqual(first.status, 200, JSON.stringify(first.body));
    assert.strictEqual(first.body.counted_quantity, 2);
    assert.strictEqual(first.body.system_quantity, 5);
    assert.strictEqual(first.body.variance, -3);

    const second = await call(`stocktakes/${st.stocktake_id}/count`, 'POST', { barcode: 'A-1', quantity: 2 });
    assert.strictEqual(second.body.counted_quantity, 4, 'العدّ يتجمّع');

    const unknown = await call(`stocktakes/${st.stocktake_id}/count`, 'POST', { barcode: 'ZZZ' });
    assert.strictEqual(unknown.status, 404);

    // كود بديل: البحث بكود آخر على نفس الصنف يصل لنفس صفّ الجرد.
    d.prepare('UPDATE accessories SET sku = ? WHERE id = ?').run('SKU-9', accId);
    const byAlt = await call(`stocktakes/${st.stocktake_id}/count`, 'POST', { barcode: 'SKU-9', quantity: 1 });
    assert.strictEqual(byAlt.status, 200, JSON.stringify(byAlt.body));
    assert.strictEqual(byAlt.body.counted_quantity, 5);
  });
});

test('t-STK-3: الكمية الحية — بيع أثناء الجرد يظهر في السيستم، والترحيل يطبّق الفرق وحده', async () => {
  await fresh(async ({ d, call, addAccessory, qtyOf }) => {
    const accId = addAccessory('شاحن', 10, 40, 'A-1');
    const st = (await call('stocktakes', 'POST', { warehouse_id: 1 })).body;

    // عدّ 8 (فرق −2 عن 10).
    await call(`stocktakes/${st.stocktake_id}/count`, 'POST', { barcode: 'A-1', quantity: 8 });

    // بيع 3 أثناء الجرد المفتوح: الكمية الحية 7.
    d.prepare('UPDATE accessories SET quantity = 7 WHERE id = ?').run(accId);

    // الترحيل: الفرق (−2) فوق الحية (7) ⇒ 5، لا 8.
    const commit = await call(`stocktakes/${st.stocktake_id}/commit-counted`, 'POST', { reason: 'جرد' });
    assert.strictEqual(commit.status, 200, JSON.stringify(commit.body));
    assert.strictEqual(commit.body.adjustments_count, 1);
    assert.strictEqual(qtyOf(accId), 5, 'الفرق فقط يُطبَّق فوق الكمية الحية');

    const adj = d.prepare('SELECT * FROM stocktake_adjustments WHERE stocktake_id = ?').get(st.stocktake_id);
    assert.strictEqual(adj.adjustment_type, 'decrease');
    assert.strictEqual(adj.quantity, 2);
    assert.strictEqual(adj.old_quantity, 7);
    assert.strictEqual(adj.new_quantity, 5);

    const mv = d.prepare("SELECT * FROM accessory_movements WHERE reference_type='stocktake' AND accessory_id=?").get(accId);
    assert.ok(mv, 'الترحيل يكتب حركة مخزون');
    assert.strictEqual(mv.type, 'adjustment_decrease');
    assert.strictEqual(mv.quantity_before, 7);
    assert.strictEqual(mv.quantity_after, 5);

    // العجز هالك موثّق.
    const dmg = d.prepare("SELECT * FROM damaged_items WHERE item_type='accessory' AND item_id=?").get(accId);
    assert.ok(dmg, 'عجز الإكسسوار يُسجَّل في damaged_items');
    assert.strictEqual(dmg.qty, 2);
    assert.strictEqual(dmg.total_loss, 80);

    // الترحيل مرة ثانية لا يكرّر شيئًا.
    const again = await call(`stocktakes/${st.stocktake_id}/commit-counted`, 'POST', {});
    assert.strictEqual(again.body.committed_count, 0);
    assert.strictEqual(qtyOf(accId), 5);
  });
});

test('t-STK-4: الإكمال يتطلب عدّ كل الأصناف، والملغي لا يُكمل، والمكتمل لا يُحذف', async () => {
  await fresh(async ({ call, addAccessory }) => {
    addAccessory('شاحن', 4, 30, 'A-1');
    addAccessory('كيبل', 6, 5, 'A-2');
    const st = (await call('stocktakes', 'POST', { warehouse_id: 1 })).body;
    const id = st.stocktake_id;

    await call(`stocktakes/${id}/count`, 'POST', { barcode: 'A-1', quantity: 4 });

    const early = await call(`stocktakes/${id}/complete`, 'POST', {});
    assert.strictEqual(early.status, 400, JSON.stringify(early.body));
    assert.match(early.body.error, /لم يتم عده/);

    // تصفير غير المعدود ثم الإكمال.
    const zero = await call(`stocktakes/${id}/zero-uncounted`, 'POST', {});
    assert.strictEqual(zero.body.zeroed_count, 1);

    const done = await call(`stocktakes/${id}/complete`, 'POST', {});
    assert.strictEqual(done.status, 200, JSON.stringify(done.body));
    assert.strictEqual(done.body.adjustments_count, 1, 'الكيبل فقط له فرق');

    const detail = await call(`stocktakes/${id}`);
    assert.strictEqual(detail.body.status, 'completed');

    const del = await call(`stocktakes/${id}`, 'DELETE');
    assert.strictEqual(del.status, 400, JSON.stringify(del.body));
    assert.match(del.body.error, /مكتمل/);

    // جرد ثانٍ: إلغاء ثم إكمال مرفوض.
    const st2 = (await call('stocktakes', 'POST', { warehouse_id: 1 })).body;
    await call(`stocktakes/${st2.stocktake_id}/status`, 'PUT', { status: 'cancelled' });
    const bad = await call(`stocktakes/${st2.stocktake_id}/complete`, 'POST', {});
    assert.strictEqual(bad.status, 400);

    // إعادة فتح الملغي مسموحة (مدير)، وبعدها الحذف مسموح.
    const reopen = await call(`stocktakes/${st2.stocktake_id}/status`, 'PUT', { status: 'in_progress' });
    assert.strictEqual(reopen.status, 200, JSON.stringify(reopen.body));
    const del2 = await call(`stocktakes/${st2.stocktake_id}`, 'DELETE');
    assert.strictEqual(del2.status, 200, JSON.stringify(del2.body));
  });
});

test('t-STK-5: انتقالات الحالة — المكتمل لا يعود، وغير المسموح يُرفض', async () => {
  await fresh(async ({ call, addAccessory }) => {
    addAccessory('شاحن', 1, 10, 'A-1');
    const st = (await call('stocktakes', 'POST', { warehouse_id: 1 })).body;
    const id = st.stocktake_id;

    await call(`stocktakes/${id}/count`, 'POST', { barcode: 'A-1', quantity: 1 });
    const bad = await call(`stocktakes/${id}/status`, 'PUT', { status: 'completed' });
    assert.strictEqual(bad.status, 200, 'الإكمال عبر تغيير الحالة مسموح للمدير');

    const back = await call(`stocktakes/${id}/status`, 'PUT', { status: 'in_progress' });
    assert.strictEqual(back.status, 400, JSON.stringify(back.body));

    const wrong = await call(`stocktakes/${id}/status`, 'PUT', { status: 'nonsense' });
    assert.strictEqual(wrong.status, 400);
  });
});

test('t-STK-6: تقرير الفروقات — مجاميع الزيادة والنقص صحيحة', async () => {
  await fresh(async ({ call, addAccessory }) => {
    addAccessory('شاحن', 10, 40, 'A-1');
    addAccessory('كيبل', 5, 10, 'A-2');
    const st = (await call('stocktakes', 'POST', { warehouse_id: 1 })).body;
    const id = st.stocktake_id;

    await call(`stocktakes/${id}/count`, 'POST', { barcode: 'A-1', quantity: 7 }); // نقص 3 × 40 = 120
    await call(`stocktakes/${id}/count`, 'POST', { barcode: 'A-2', quantity: 8 }); // زيادة 3 × 10 = 30

    const rep = await call(`stocktakes/${id}/variance-report`);
    assert.strictEqual(rep.status, 200, JSON.stringify(rep.body));
    assert.strictEqual(rep.body.summary.variance_items, 2);
    assert.strictEqual(rep.body.summary.increase_items, 1);
    assert.strictEqual(rep.body.summary.decrease_items, 1);
    assert.strictEqual(rep.body.summary.total_decrease_value, 120);
    assert.strictEqual(rep.body.summary.total_increase_value, 30);
    // 4.3.1 parity (batch10): net_variance_value is the stocktake row's
    // stale total_variance_value counter (barcode counts do not refresh it),
    // so it stays 0 here; the live increase/decrease totals above imply -90.
    assert.strictEqual(rep.body.summary.net_variance_value, 0);
  });
});

test('t-STK-7: دفعة الموبايل — 403 لجلسة الديسكتوب، وidempotent بجلسة موبايل', async () => {
  await fresh(async ({ d, call, addAccessory, stocktakes }) => {
    addAccessory('شاحن', 5, 40, 'A-1');
    const st = (await call('stocktakes', 'POST', { warehouse_id: 1 })).body;
    const id = st.stocktake_id;

    // جلسة الديسكتوب: الرفض الصريح نفسه عندهم — لا تعطيل.
    const desktop = await call(`stocktakes/${id}/count-batch`, 'POST', {
      batch_id: '11111111-2222-3333-4444-555555555555',
      counts: [{ code: 'A-1', quantity: 2 }],
    });
    assert.strictEqual(desktop.status, 403, JSON.stringify(desktop.body));
    assert.strictEqual(desktop.body.error_code, 'mobile_only');

    // جلسة موبايل: الدفعة تُطبَّق مرة واحدة، وإعادتها بنفس batch_id لا تكرّر.
    const mobileSession = {
      username: 'mobile', mobileRequest: { id: 7, requested_by_name: 'سامي' },
    };
    const payload = {
      batch_id: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
      counts: [{ code: 'A-1', quantity: 2 }, { code: 'ZZZ', quantity: 1 }],
    };
    const r1 = stocktakes.countBatch(id, payload, mobileSession);
    assert.strictEqual(r1.__status, 200, JSON.stringify(r1.body));
    assert.strictEqual(r1.body.result.summary.counted, 1);
    assert.strictEqual(r1.body.result.summary.not_in_stocktake, 1);

    const r2 = stocktakes.countBatch(id, payload, mobileSession);
    assert.strictEqual(r2.body.duplicate, true);

    const row = d.prepare('SELECT * FROM stocktake_items WHERE stocktake_id = ?').get(id);
    assert.strictEqual(row.counted_quantity, 2, 'الدفعة لم تُطبَّق مرتين');
    assert.strictEqual(row.counted_by, 'سامي');
  });
});
