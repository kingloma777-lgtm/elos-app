'use strict';

/**
 * 📦 المشتريات — سجل المشتريات الموحّد وتفاصيله (Phase 5).
 *
 * المرجع: `D:\elos-full\db.js` — 6506 (purchases-feed) · 6653 (purchases-feed-details).
 *
 * ما تحرسه هذه المجموعة:
 *   · الاتحاد الثلاثي: جهاز (`purchases`) + إكسسوار (`accessory_movements`)
 *     + قطعة غيار (`repair_parts_movements`) بأعمدة موحّدة وترتيب تاريخ تنازلي.
 *   · المدفوع: مدفوع الجهاز من `paid_now`، والإكسسوار من الفاتورة بنسبة قيمة
 *     السطر، وقطعة الغيار من مجموع `safe_transactions` بمرجع الحركة.
 *   · الفلاتر (نوع/مورد/حالة/بحث/فترة) والترقيم وإحصاءات `stats=true`.
 *   · التفاصيل لكل نوع، و404/400 للأخطاء.
 */

const test = require('node:test');
const assert = require('node:assert');

const { AppDatabase } = require('../src/db');
const { SliceBackend } = require('../src/backend/slice');
const { SettingsBackend } = require('../src/backend/settings');
const { PurchasesBackend } = require('../src/backend/purchases');
const { createViews } = require('../src/main/db-views');
const { createAuth } = require('../src/main/auth');
const { createElosDb } = require('../src/main/elos-db');
const { tempDir, dbPaths, cleanup } = require('./helpers');

async function fresh(fn) {
  const dir = tempDir('elos-purchases-');
  const { dbPath, metaPath } = dbPaths(dir);
  const app = new AppDatabase({ dbPath, metaPath });
  app.open();
  const d = app.db;

  d.prepare("INSERT INTO branches (id, code, name, is_hq, is_active) VALUES (1,'HQ','الرئيسية',1,1)").run();
  d.prepare('INSERT OR IGNORE INTO sync_control (id, branch_id) VALUES (1, 1)').run();
  d.prepare("INSERT INTO settings (branch_id, key, value, category) VALUES (0,'currency','EGP','general')").run();
  d.prepare("INSERT INTO settings (branch_id, key, value, category) VALUES (0,'decimal_places','2','general')").run();
  d.prepare("INSERT INTO payment_wallets (name, type, is_default, is_active, branch_id) VALUES ('كاش', 'cash', 1, 1, 1)").run();

  const slice = new SliceBackend({ db: app });
  slice.provision();
  const settings = new SettingsBackend({ db: app });
  const views = createViews({ app });
  const purchases = new PurchasesBackend({ db: app, views });
  const auth = createAuth({ app });
  auth.provision();
  auth.createUser({ username: 'owner', password: 'owner-1234', role: 'admin' });

  const ctx = { app, slice, settings, views, purchases, auth };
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

  try {
    return await fn({ app, d, call });
  } finally {
    app.close();
    cleanup(dir);
  }
}

function seedPurchases(d) {
  d.prepare("INSERT INTO suppliers (id, name, phone, branch_id) VALUES (1, 'مورد أ', '01000000001', 1)").run();
  d.prepare("INSERT INTO suppliers (id, name, phone, branch_id) VALUES (2, 'مورد ب', '01000000002', 1)").run();
  d.prepare("INSERT INTO warehouses (id, name, type, is_active, branch_id) VALUES (50, 'المخزن', 'main', 1, 1)").run();
  d.prepare("INSERT INTO devices (id, type, model, storage, color, condition, purchase_cost, expected_price, status, warehouse_id, branch_id) VALUES (1,'موبايل','A55','128','أسود','used',9000,12000,'in_stock',50,1)").run();
  d.prepare("INSERT INTO devices (id, type, model, storage, color, condition, purchase_cost, expected_price, status, warehouse_id, branch_id) VALUES (2,'موبايل','A15','64','أزرق','used',4000,6000,'returned',50,1)").run();
  const insP = d.prepare(`
    INSERT INTO purchases (id, device_id, source_type, party_name, supplier_id, total_cost, paid_now, payment_method,
                           notes, created_at, device_type, device_model, device_color, device_storage, purchase_type, branch_id)
    VALUES (?, ?, 'vendor', ?, ?, ?, ?, 'cash', ?, ?, ?, ?, ?, ?, ?, 1)`);
  insP.run(1, 1, 'مورد أ', 1, 9000, 5000, 'توريدة 1', '2026-12-01 10:00:00', 'موبايل', 'A55', 'أسود', '128', 'quick');
  insP.run(2, 2, 'مورد ب', 2, 4000, 4000, 'توريدة 2', '2026-12-02 10:00:00', 'موبايل', 'A15', 'أزرق', '64', 'invoice');
  insP.run(3, null, 'مورد نقدي', null, 1500, 0, 'توريدة 3', '2026-11-20 09:00:00', 'تابلت', 'Tab S9', 'رمادي', '256', 'quick');
  d.prepare("INSERT INTO purchase_returns (purchase_id, item_type, return_reason, refund_amount, status, created_by, created_at, branch_id) VALUES (2, 'device', 'عيب', 4000, 'completed', 'owner', '2026-12-03 10:00:00', 1)").run();

  d.prepare("INSERT INTO accessories (id, name, category, barcode, brand, purchase_price, sale_price, sell_price, quantity, branch_id) VALUES (1, 'شاحن', 'اكسسوارات', 'BC-1', 'براند', 100, 150, 150, 10, 1)").run();
  const insAm = d.prepare(`
    INSERT INTO accessory_movements (id, accessory_id, type, quantity, quantity_before, quantity_after, unit_price, total_price,
                                     paid_amount, payment_method, reference_type, reference_id, supplier_id, notes, created_at, status, branch_id)
    VALUES (?, ?, 'purchase', ?, 0, ?, ?, ?, ?, 'cash', ?, ?, ?, ?, ?, 'completed', 1)`);
  insAm.run(1, 1, 10, 10, 100, 1000, 0, 'invoice', 1, 1, 'فاتورة', '2026-12-03 11:00:00');
  insAm.run(2, 1, 5, 15, 50, 250, 100, 'quick', null, 2, 'توريدة سريعة', '2026-12-04 11:00:00');
  d.prepare("INSERT INTO purchase_invoices (id, invoice_number, supplier_id, invoice_date, total_amount, paid_amount, payment_method, status, branch_id) VALUES (1, 'PI-1', 1, '2026-12-03', 1000, 600, 'cash', 'completed', 1)").run();

  d.prepare("INSERT INTO repair_parts (id, name, category, sku, qty, unit_cost, branch_id) VALUES (1, 'شاشة', 'قطع شاشات', 'SKU1', 6, 200, 1)").run();
  const insM = d.prepare(`
    INSERT INTO repair_parts_movements (id, part_id, type, qty, unit_cost, note, created_at, reference_type, supplier_id, status, branch_id)
    VALUES (?, ?, 'in', ?, ?, ?, ?, ?, ?, 'completed', 1)`);
  insM.run(1, 1, 4, 200, 'توريدة قطع', '2026-12-05 12:00:00', 'quick', 1);
  insM.run(2, 1, 2, 300, 'توريدة قطع 2', '2026-12-06 12:00:00', 'invoice', 2);

  d.prepare("INSERT INTO safe_transactions (type, amount, category, description, payment_method, wallet_type, created_at, branch_id) VALUES ('deposit', 1000000, 'رصيد افتتاحي', 'رصيد افتتاحي', 'cash', 'cash', '2026-01-01 00:00:00', 1)").run();
  d.prepare("INSERT INTO safe_transactions (type, amount, category, description, payment_method, wallet_type, reference_type, reference_id, created_at, branch_id) VALUES ('purchase', 500, 'مشتريات', 'دفعة قطع غيار', 'cash', 'cash', 'repair_parts_movement', 1, '2026-12-05 13:00:00', 1)").run();
}

test('t-PUR-1: purchases-feed — اتحاد ثلاثي مرتب بالتاريخ ومدفوع كل مصدر صحيح', async () => {
  await fresh(async ({ d, call }) => {
    seedPurchases(d);
    const r = await call('purchases-feed');
    assert.equal(r.status, 200);
    assert.equal(r.body.total, 7, '3 أجهزة + 2 إكسسوار + 2 قطع');
    assert.deepEqual(r.body.data.map((x) => x.kind), ['repair_part', 'repair_part', 'accessory', 'accessory', 'device', 'device', 'device']);
    const byKey = Object.fromEntries(r.body.data.map((x) => [`${x.kind}:${x.id}`, x]));

    const dev = byKey['device:1'];
    assert.equal(dev.product_name, 'A55 موبايل');
    assert.equal(dev.product_details, '128 أسود');
    assert.equal(dev.supplier_name, 'مورد أ');
    assert.equal(dev.total, 9000);
    assert.equal(dev.paid, 5000);
    assert.equal(dev.remaining, 4000);
    assert.equal(dev.status, 'completed');

    const ret = byKey['device:2'];
    assert.equal(ret.status, 'returned', 'له مرتجع مشتريات');

    const cash = byKey['device:3'];
    assert.equal(cash.supplier_name, 'مورد نقدي', 'بلا مورد ← party_name');

    const acc = byKey['accessory:1'];
    assert.equal(acc.product_name, 'شاحن');
    assert.equal(acc.total, 1000);
    assert.equal(acc.paid, 600, 'مدفوع الفاتورة موزّع بنسبة قيمة السطر');
    assert.equal(acc.remaining, 400);
    assert.equal(acc.ref_kind, 'invoice');

    const acc2 = byKey['accessory:2'];
    assert.equal(acc2.paid, 100);

    const part = byKey['repair_part:1'];
    assert.equal(part.product_name, 'شاشة');
    assert.equal(part.total, 800);
    assert.equal(part.paid, 500, 'المدفوع من الخزنة بمرجع الحركة');
    assert.equal(part.remaining, 300);
    assert.equal(part.supplier_name, 'مورد أ');
  });
});

test('t-PUR-2: الفلاتر والترقيم — نوع ومورد وحالة وبحث وفترة', async () => {
  await fresh(async ({ d, call }) => {
    seedPurchases(d);

    const devices = await call('purchases-feed?type=device');
    assert.equal(devices.body.total, 3);

    const parts = await call('purchases-feed?type=repair_part');
    assert.deepEqual(parts.body.data.map((x) => x.id), [2, 1]);

    const supplier = await call('purchases-feed?supplier=' + encodeURIComponent('مورد أ'));
    assert.deepEqual(supplier.body.data.map((x) => `${x.kind}:${x.id}`), ['repair_part:1', 'accessory:1', 'device:1']);

    const returned = await call('purchases-feed?status=returned');
    assert.deepEqual(returned.body.data.map((x) => `${x.kind}:${x.id}`), ['device:2']);

    const search = await call('purchases-feed?search=A55');
    assert.deepEqual(search.body.data.map((x) => `${x.kind}:${x.id}`), ['device:1']);

    const dec = await call('purchases-feed?from=2026-12-01&to=2026-12-31');
    assert.equal(dec.body.total, 6, 'توريدة نوفمبر خارج الفترة');
    assert.ok(dec.body.data.every((x) => !(x.kind === 'device' && x.id === 3)));

    const p1 = await call('purchases-feed?page=1&pageSize=2');
    const p2 = await call('purchases-feed?page=2&pageSize=2');
    const p4 = await call('purchases-feed?page=4&pageSize=2');
    assert.equal(p1.body.totalPages, 4);
    assert.equal(p1.body.data.length, 2);
    assert.equal(p2.body.data.length, 2);
    assert.equal(p4.body.data.length, 1);
    assert.notEqual(p1.body.data[0].kind + ':' + p1.body.data[0].id, p2.body.data[0].kind + ':' + p2.body.data[0].id);

    const badDate = await call('purchases-feed?from=not-a-date');
    assert.equal(badDate.status, 200, 'تاريخ غير صالح يسقط على البديل كما عند الأصل');
    assert.equal(badDate.body.total, 7);
  });
});

test('t-PUR-3: stats=true — المجاميع تستثني المرتجع وتفك بالبند والمورد', async () => {
  await fresh(async ({ d, call }) => {
    seedPurchases(d);
    const s = await call('purchases-feed?stats=true');
    assert.equal(s.status, 200);
    assert.equal(s.body.count, 7);
    // total = 800+600 + 1000+250 + 9000+0(مرتجع)+1500 = 13150
    assert.equal(s.body.total, 13150);
    // paid = 500 + 600+100 + 5000+0+0 = 6200
    assert.equal(s.body.paid, 6200);
    assert.equal(s.body.remaining, 6950);
    assert.equal(s.body.returned_count, 1);
    assert.equal(s.body.qty, 4 + 2 + 10 + 5 + 1 + 0 + 1, 'كمية المرتجع لا تُحتسب');
    const kinds = Object.fromEntries(s.body.by_kind.map((x) => [x.kind, x]));
    assert.equal(kinds.device.count, 3);
    assert.equal(kinds.device.total, 10500);
    assert.equal(kinds.accessory.total, 1250);
    assert.equal(kinds.repair_part.total, 1400);
    const sup = Object.fromEntries(s.body.by_supplier.map((x) => [x.name, x]));
    assert.equal(sup['مورد أ'].total, 9000 + 1000 + 800);
    assert.equal(sup['بدون مورد'], undefined);
    assert.ok(sup['مورد نقدي']);

    const devOnly = await call('purchases-feed?stats=true&type=device&from=2026-12-01&to=2026-12-31');
    assert.equal(devOnly.body.count, 2);
    assert.equal(devOnly.body.total, 9000);
    assert.equal(devOnly.body.paid, 5000);
    assert.equal(devOnly.body.returned_count, 1);
  });
});

test('t-PUR-4: purchases-feed-details — صف كل نوع وأخطاء 404/400', async () => {
  await fresh(async ({ d, call }) => {
    seedPurchases(d);

    const dev = await call('purchases-feed-details?kind=device&id=1');
    assert.equal(dev.status, 200);
    assert.equal(dev.body.kind, 'device');
    assert.equal(dev.body.row.dev_model, 'A55');
    assert.equal(dev.body.row.supplier_name, 'مورد أ');
    assert.equal(dev.body.row.warehouse_name, 'المخزن');
    assert.equal(dev.body.row.status, 'completed');

    const ret = await call('purchases-feed-details?kind=device&id=2');
    assert.equal(ret.body.row.status, 'returned');

    const acc = await call('purchases-feed-details?kind=accessory&id=1');
    assert.equal(acc.body.row.item_name, 'شاحن');
    assert.equal(acc.body.row.total_price, 1000);
    assert.equal(acc.body.row.reference_id, 1);

    const part = await call('purchases-feed-details?kind=repair_part&id=1');
    assert.equal(part.body.row.item_name, 'شاشة');
    assert.equal(part.body.row.paid_amount, 500);

    assert.equal((await call('purchases-feed-details?kind=device&id=999')).status, 404);
    assert.equal((await call('purchases-feed-details?kind=accessory&id=999')).status, 404);
    assert.equal((await call('purchases-feed-details?kind=repair_part&id=999')).status, 404);
    assert.equal((await call('purchases-feed-details?kind=weird&id=1')).status, 400);
    assert.equal((await call('purchases-feed-details?kind=device')).status, 400);
  });
});
