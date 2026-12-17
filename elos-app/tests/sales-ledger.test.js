'use strict';

/**
 * 📊 سجل الصنف والفواتير المجمّعة — مجموعة التكافؤ:
 *   · GET item-ledger — db.js:6861 (ستة تركيبات: أجهزة/إكسسوارات/قطع × مبيعات/مشتريات)
 *   · GET invoices    — db.js:7949 (اتحاد ثلاثة مصادر، تجميع برقم الفاتورة)
 */

const test = require('node:test');
const assert = require('node:assert');

const { AppDatabase } = require('../src/db');
const { SliceBackend } = require('../src/backend/slice');
const { SettingsBackend } = require('../src/backend/settings');
const { SalesLedgerBackend } = require('../src/backend/sales-ledger');
const { createViews } = require('../src/main/db-views');
const { createAuth } = require('../src/main/auth');
const { createElosDb } = require('../src/main/elos-db');
const { tempDir, dbPaths, cleanup } = require('./helpers');

async function fresh(fn) {
  const dir = tempDir('elos-ledger-');
  const { dbPath, metaPath } = dbPaths(dir);
  const app = new AppDatabase({ dbPath, metaPath });
  app.open();
  const d = app.db;

  d.prepare("INSERT INTO branches (id, code, name, is_hq, is_active) VALUES (1, 'HQ', 'الرئيسية', 1, 1)").run();
  d.prepare("INSERT INTO branches (id, code, name, is_hq, is_active) VALUES (2, 'BR2', 'فرع تاني', 0, 1)").run();
  d.prepare("INSERT INTO users (id, username, password_hash, role) VALUES (1, 'owner', 'x', 'admin')").run();
  d.prepare("INSERT INTO users (id, username, password_hash, role) VALUES (2, 'cashier', 'x', 'cashier')").run();
  d.prepare('INSERT OR IGNORE INTO sync_control (id, branch_id) VALUES (1, 1)').run();
  d.prepare("INSERT INTO settings (branch_id, key, value, category) VALUES (0,'currency','EGP','general')").run();
  d.prepare("INSERT INTO settings (branch_id, key, value, category) VALUES (0,'decimal_places','2','general')").run();

  const slice = new SliceBackend({ db: app });
  slice.provision();
  const settings = new SettingsBackend({ db: app });
  const views = createViews({ app });
  const auth = createAuth({ app });
  auth.provision();
  auth.createUser({ username: 'owner', password: 'owner-1234', role: 'admin', branchId: 1 });
  auth.createUser({ username: 'cashier', password: 'cashier-1234', role: 'cashier', branchId: 1 });
  // Unbound HQ admin (branchId 0): branch_scope oversight as in the original.
  // The bound owner above is clamped to branch 1 (batch19 security).
  auth.createUser({ username: 'hq', password: 'hq-1234', role: 'admin', branchId: 0 });
  const salesLedger = new SalesLedgerBackend({ db: app, views });

  // ── عملاء وموردون ومخزن ──
  d.prepare("INSERT INTO clients (id, name, phone, branch_id, is_active) VALUES (1, 'عميل أول', '01000000001', 1, 1)").run();
  d.prepare("INSERT INTO suppliers (id, name, phone, branch_id) VALUES (1, 'مورد أول', '01100000001', 1)").run();
  // provision() يزرع مخازن افتراضية — upsert يثبّت مخزن الأجهزة رقم 1
  d.prepare("INSERT INTO warehouses (id, name, type, is_active, branch_id) VALUES (1, 'مخزن الأجهزة الرئيسي', 'devices', 1, 1) ON CONFLICT(id) DO UPDATE SET name=excluded.name, type=excluded.type, is_active=excluded.is_active, branch_id=excluded.branch_id").run();

  // ── أجهزة: Samsung A1 64 (ثلاثة: 1، 2، 4 في فرع 2) + Samsung A2 128 ──
  const dev = d.prepare(`INSERT INTO devices (id, type, model, storage, imei1, short_code, purchase_cost, expected_price, status, quantity, warehouse_id, branch_id, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 1, ?, '2026-01-01 00:00:00')`);
  dev.run(1, 'Samsung', 'A1', '64', '111111111111111', 'D1', 600, 900, 'sold', 1);
  dev.run(2, 'Samsung', 'A1', '64', '222222222222222', 'D2', 500, 800, 'sold', 1);
  dev.run(3, 'Samsung', 'A2', '128', '333333333333333', 'D3', 300, 600, 'sold', 1);
  dev.run(4, 'Samsung', 'A1', '64', '444444444444444', 'D4', 350, 900, 'sold', 2);

  // ── مبيعات الأجهزة ──
  const sale = d.prepare(`INSERT INTO sales (id, device_id, sell_price, discount, vat_amount, cost_at_sale, status, refund_amount, return_fee, invoice_number, client_id, customer_name, customer_phone, payment_method, paid_now, user_id, username, created_at, branch_id)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'cash', ?, 1, 'owner', ?, ?)`);
  sale.run(1, 1, 1000, 100, 0, 600, 'completed', 0, 0, 'INV-100', 1, 'اسم بيعة', '01000000001', 900, '2026-12-01 10:00:00', 1);
  sale.run(2, 2, 700, 0, 50, 450, 'returned', 700, 20, 'INV-101', null, 'عميل تاني', '01000000002', 700, '2026-11-15 10:00:00', 1);
  sale.run(3, 3, 800, 0, 0, 300, 'completed', 0, 0, 'INV-101', null, null, null, 800, '2026-12-02 09:00:00', 1);
  sale.run(4, 4, 800, 0, 0, 300, 'completed', 0, 0, 'INV-200', null, null, null, 800, '2026-12-03 09:00:00', 2);

  // ── مشتريات الأجهزة ──
  const pur = d.prepare(`INSERT INTO purchases (id, device_id, source_type, supplier_id, party_name, total_cost, paid_now, created_at, branch_id)
    VALUES (?, ?, 'vendor', ?, ?, ?, ?, ?, ?)`);
  pur.run(1, 1, 1, 'مورد أول', 600, 400, '2026-12-01 08:00:00', 1);
  pur.run(2, 2, null, 'مورد نقدي', 500, 500, '2026-11-15 08:00:00', 1);
  pur.run(3, 3, 1, 'مورد أول', 300, 100, '2026-12-02 08:00:00', 1);
  pur.run(4, 4, 1, 'مورد أول', 650, 650, '2026-12-03 08:00:00', 2);

  // ── إكسسوارات وحركاتها ──
  const acc = d.prepare('INSERT INTO accessories (id, name, category, purchase_price, sale_price, quantity, branch_id) VALUES (?, ?, ?, ?, ?, ?, 1)');
  acc.run(1, 'كفر شفاف', 'كفرات', 20, 60, 10);
  acc.run(2, 'شاحن', 'شواحن', 30, 80, 5);
  const am = d.prepare(`INSERT INTO accessory_movements (id, accessory_id, type, quantity, quantity_before, quantity_after, unit_price, total_price, paid_amount, cost_at_sale, returned_quantity, status, return_fee, invoice_number, reference_type, reference_id, supplier_id, client_id, client_name, client_phone, payment_method, user_id, username, created_at, branch_id)
    VALUES (?, ?, ?, ?, 10, 8, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 'owner', ?, 1)`);
  am.run(1, 1, 'sale', -2, 50, 100, 100, 20, 0, 'completed', 0, 'INV-100', null, null, null, 1, 'عميل إكسسوار', '01000000003', 'cash', '2026-12-01 11:00:00');
  am.run(2, 1, 'sale', -3, 60, 180, 180, 20, 1, 'completed', 0, 'INV-102', null, null, null, null, 'عميل جزئي', '01000000004', 'cash', '2026-12-04 11:00:00');
  am.run(3, 2, 'sale', -1, 80, 80, 80, 30, 0, 'returned', 5, 'INV-103', null, null, null, null, 'عميل إكسسوار', '01000000003', 'cash', '2026-11-20 11:00:00');
  am.run(4, 1, 'purchase', 5, 20, 100, 0, null, 0, 'completed', 0, null, 'invoice', 1, 1, null, null, null, 'cash', '2026-12-01 09:00:00');
  am.run(5, 2, 'purchase', 2, 30, 60, 60, null, 0, 'completed', 0, null, null, null, null, null, null, null, 'cash', '2026-12-02 09:00:00');
  d.prepare("INSERT INTO purchase_invoices (id, invoice_number, supplier_id, invoice_date, total_amount, paid_amount, status, branch_id) VALUES (1, 'PUR-1', 1, '2026-12-01', 200, 100, 'completed', 1)").run();

  // ── قطع غيار ومبيعاتها ومشترياتها ──
  d.prepare("INSERT INTO repair_parts (id, name, category, sku, unit_cost, sell_price, qty, branch_id) VALUES (1, 'شاشة', 'شاشات', 'RP1', 100, 200, 10, 1)").run();
  const rps = d.prepare(`INSERT INTO repair_parts_pos_sales (id, part_id, quantity, unit_price, total_price, paid_amount, cost_price, profit, returned_quantity, status, return_fee, invoice_number, client_name, client_phone, payment_method, user_id, username, created_at, branch_id)
    VALUES (?, 1, ?, 200, ?, ?, 100, 0, ?, ?, ?, ?, ?, ?, 'cash', 1, 'owner', ?, 1)`);
  rps.run(1, 1, 200, 200, 0, 'completed', 0, 'INV-101', 'عميل قطع', '01000000005', '2026-12-02 10:00:00');
  rps.run(2, 2, 400, 400, 1, 'completed', 0, 'INV-104', 'عميل قطع', '01000000005', '2026-12-05 10:00:00');
  rps.run(3, 1, 200, 200, 0, 'returned', 10, 'INV-105', null, null, '2026-11-25 09:00:00');
  const rpm = d.prepare(`INSERT INTO repair_parts_movements (id, part_id, type, qty, unit_cost, supplier_id, note, created_at, branch_id)
    VALUES (?, 1, ?, ?, ?, ?, '', ?, 1)`);
  rpm.run(1, 'in', 5, 90, 1, '2026-12-01 09:00:00');
  rpm.run(2, 'in', 3, 80, null, '2026-12-02 09:00:00');
  rpm.run(3, 'consume', 1, 100, null, '2026-12-03 09:00:00');

  // دور مقيَّد القراءة على المبيعات فقط — لفحص أن صلاحية `item-ledger` تتبع نوع الصنف
  d.prepare("INSERT INTO auth_roles (name, permissions, is_system) VALUES ('salesonly', ?, 0)")
    .run(JSON.stringify({ homePage: 'pos.html', pages: ['pos.html'], resources: { sales: { read: true, write: false, delete: false } }, capabilities: {} }));
  auth.createUser({ username: 'limited', password: 'limited-1234', role: 'salesonly', branchId: 1 });

  const ctx = { app, slice, settings, views, salesLedger, auth };
  const handle = createElosDb({ backend: () => ctx, counter: () => {} });
  const sid = auth.login({ username: 'owner', password: 'owner-1234' }).sessionId;
  const sidCashier = auth.login({ username: 'cashier', password: 'cashier-1234' }).sessionId;
  const sidLimited = auth.login({ username: 'limited', password: 'limited-1234' }).sessionId;
  const sidHq = auth.login({ username: 'hq', password: 'hq-1234' }).sessionId;

  const call = async (route, method = 'GET', body = null, session = sid) => {
    const headers = new Map();
    if (session) headers.set('x-session-id', session);
    const res = await handle({
      url: `elos-db://${route}`,
      method,
      text: async () => (body === null ? '' : JSON.stringify(body)),
      headers,
    });
    return { status: res.status, body: await res.json() };
  };

  try {
    return await fn({ app, d, call, sidCashier, sidLimited, sidHq });
  } finally {
    app.close();
    cleanup(dir);
  }
}

// ══════════════════════════════════════════════════════════════════
// l01 — الأجهزة × المبيعات
// ══════════════════════════════════════════════════════════════════

test('l01 — item-ledger أجهزة×مبيعات: المكتمل والمرتجع ورسومه والمجاميع', async () => {
  await fresh(async ({ call }) => {
    const r = await call('item-ledger?kind=devices&side=sales&id=Samsung|A1|64');
    assert.strictEqual(r.status, 200, JSON.stringify(r.body));
    assert.strictEqual(r.body.kind, 'devices');
    assert.strictEqual(r.body.side, 'sales');
    assert.strictEqual(r.body.label, 'Samsung A1 64');
    assert.strictEqual(r.body.qty, 2);
    assert.strictEqual(r.body.invoices, 2);
    assert.strictEqual(r.body.clients, 1);
    assert.strictEqual(r.body.revenue, 1720);
    assert.strictEqual(r.body.cost, 900);
    assert.strictEqual(r.body.profit, 820);
    assert.strictEqual(r.body.return_fees, 20);
    assert.strictEqual(r.body.avg_price, 850);
    assert.strictEqual(r.body.returned_qty, 1);
    assert.strictEqual(r.body.returned_amount, 700);
    assert.strictEqual(r.body.last_at, '2026-12-03 09:00:00');
    assert.deepStrictEqual(r.body.top_clients, [
      { name: 'عميل أول', qty: 1, total: 900 },
      { name: 'بدون اسم', qty: 1, total: 800 },
    ]);
    assert.deepStrictEqual(r.body.months, [{ ym: '2026-12', qty: 2, total: 1700 }]);

    // فلتر التاريخ يستبعد ما قبل from (البيعة 4 في 12-03)
    const r2 = await call('item-ledger?kind=devices&side=sales&id=Samsung|A1|64&from=2026-12-01&to=2026-12-01');
    assert.strictEqual(r2.status, 200);
    assert.strictEqual(r2.body.qty, 1);
    assert.strictEqual(r2.body.revenue, 900);
    assert.strictEqual(r2.body.returned_qty, 0);
    assert.strictEqual(r2.body.return_fees, 0);
    assert.strictEqual(r2.body.returned_amount, 0);

    // موديل بلا مبيعات: أصفار صريحة لا خطأ
    const r3 = await call('item-ledger?kind=devices&side=sales&id=Apple|iPhone|256');
    assert.strictEqual(r3.status, 200);
    assert.strictEqual(r3.body.qty, 0);
    assert.strictEqual(r3.body.revenue, 0);
    assert.strictEqual(r3.body.avg_price, 0);
    assert.strictEqual(r3.body.last_at, null);
    assert.deepStrictEqual(r3.body.top_clients, []);
    assert.deepStrictEqual(r3.body.months, []);
  });
});

// ══════════════════════════════════════════════════════════════════
// l02 — الأجهزة × المشتريات
// ══════════════════════════════════════════════════════════════════

test('l02 — item-ledger أجهزة×مشتريات: التكلفة والآجل والموردون والفواتير', async () => {
  await fresh(async ({ call }) => {
    const r = await call('item-ledger?kind=devices&side=purchases&id=Samsung|A1|64');
    assert.strictEqual(r.status, 200, JSON.stringify(r.body));
    assert.strictEqual(r.body.label, 'Samsung A1 64');
    assert.strictEqual(r.body.qty, 3);
    assert.strictEqual(r.body.invoices, 3);
    assert.strictEqual(r.body.suppliers, 2);
    assert.strictEqual(r.body.cost, 1750);
    assert.strictEqual(r.body.avg_cost, 583.33);
    assert.strictEqual(r.body.due_amount, 200);
    assert.strictEqual(r.body.last_at, '2026-12-03 08:00:00');
    assert.deepStrictEqual(r.body.top_clients, [
      { name: 'مورد أول', qty: 2, total: 1250 },
      { name: 'مورد نقدي', qty: 1, total: 500 },
    ]);
    assert.deepStrictEqual(r.body.months, [
      { ym: '2026-12', qty: 2, total: 1250 },
      { ym: '2026-11', qty: 1, total: 500 },
    ]);
    assert.strictEqual(r.body.revenue, undefined, 'جهة المشتريات بلا حقول مبيعات');
  });
});

// ══════════════════════════════════════════════════════════════════
// l03 — الإكسسوارات × المبيعات
// ══════════════════════════════════════════════════════════════════

test('l03 — item-ledger إكسسوارات×مبيعات: المرتجع الجزئي بعامله ورسوم المرتجع', async () => {
  await fresh(async ({ call }) => {
    // كفر شفاف (id=1): بيعة كاملة 2×50 + بيعة 3×60 مرتجع منها 1 → الصافي 2
    const r = await call('item-ledger?kind=accessories&side=sales&id=1');
    assert.strictEqual(r.status, 200, JSON.stringify(r.body));
    assert.strictEqual(r.body.id, 1);
    assert.strictEqual(r.body.label, 'كفر شفاف');
    assert.strictEqual(r.body.qty, 4);
    assert.strictEqual(r.body.invoices, 2);
    assert.strictEqual(r.body.clients, 2);
    assert.strictEqual(r.body.revenue, 220);
    assert.strictEqual(r.body.cost, 80);
    assert.strictEqual(r.body.profit, 140);
    assert.strictEqual(r.body.return_fees, 0);
    assert.strictEqual(r.body.avg_price, 55);
    assert.strictEqual(r.body.returned_qty, 1);
    assert.strictEqual(r.body.returned_amount, 60);
    assert.strictEqual(r.body.last_at, '2026-12-04 11:00:00');
    assert.deepStrictEqual(r.body.top_clients, [
      { name: 'عميل جزئي', qty: 2, total: 120 },
      { name: 'عميل إكسسوار', qty: 2, total: 100 },
    ]);
    assert.deepStrictEqual(r.body.months, [{ ym: '2026-12', qty: 4, total: 220 }]);

    // شاحن (id=2): البيعة الوحيدة مرتجعة بالكامل — رسوم المرتجع وحدها إيراد.
    // الاسم من استعلام المبيعات الصافية (`NET > 0`) وهو فارغ هنا، فيسقط للبديل «إكسسوار» كما الأصل.
    const r2 = await call('item-ledger?kind=accessories&side=sales&id=2');
    assert.strictEqual(r2.status, 200, JSON.stringify(r2.body));
    assert.strictEqual(r2.body.label, 'إكسسوار');
    assert.strictEqual(r2.body.qty, 0);
    assert.strictEqual(r2.body.invoices, 0);
    assert.strictEqual(r2.body.clients, 0);
    assert.strictEqual(r2.body.revenue, 5);
    assert.strictEqual(r2.body.cost, 0);
    assert.strictEqual(r2.body.profit, 5);
    assert.strictEqual(r2.body.return_fees, 5);
    assert.strictEqual(r2.body.avg_price, 0);
    assert.strictEqual(r2.body.returned_qty, 1);
    assert.strictEqual(r2.body.returned_amount, 80);
    assert.strictEqual(r2.body.last_at, null);
    assert.deepStrictEqual(r2.body.top_clients, []);
    assert.deepStrictEqual(r2.body.months, []);
  });
});

// ══════════════════════════════════════════════════════════════════
// l04 — الإكسسوارات × المشتريات
// ══════════════════════════════════════════════════════════════════

test('l04 — item-ledger إكسسوارات×مشتريات: الآجل موزَّع من الفاتورة والحركة المستقلة', async () => {
  await fresh(async ({ call }) => {
    // كفر شفاف (id=1): حركة شراء على فاتورة PUR-1 (إجمالي 200 مدفوع 100)
    const r = await call('item-ledger?kind=accessories&side=purchases&id=1');
    assert.strictEqual(r.status, 200, JSON.stringify(r.body));
    assert.strictEqual(r.body.label, 'كفر شفاف');
    assert.strictEqual(r.body.qty, 5);
    assert.strictEqual(r.body.invoices, 1);
    assert.strictEqual(r.body.suppliers, 1);
    assert.strictEqual(r.body.cost, 100);
    assert.strictEqual(r.body.avg_cost, 20);
    assert.strictEqual(r.body.due_amount, 50, 'نصف الفاتورة المتبقي بنسبة قيمة السطر 100/200');
    assert.strictEqual(r.body.last_at, '2026-12-01 09:00:00');
    assert.deepStrictEqual(r.body.top_clients, [{ name: 'مورد أول', qty: 5, total: 100 }]);
    assert.deepStrictEqual(r.body.months, [{ ym: '2026-12', qty: 5, total: 100 }]);

    // شاحن (id=2): حركة مستقلة بلا فاتورة، مدفوعة بالكامل، بلا مورد
    const r2 = await call('item-ledger?kind=accessories&side=purchases&id=2');
    assert.strictEqual(r2.status, 200, JSON.stringify(r2.body));
    assert.strictEqual(r2.body.qty, 2);
    assert.strictEqual(r2.body.invoices, 1);
    assert.strictEqual(r2.body.suppliers, 1);
    assert.strictEqual(r2.body.cost, 60);
    assert.strictEqual(r2.body.avg_cost, 30);
    assert.strictEqual(r2.body.due_amount, 0);
    assert.deepStrictEqual(r2.body.top_clients, [{ name: 'بدون مورد', qty: 2, total: 60 }]);
  });
});

// ══════════════════════════════════════════════════════════════════
// l05 — قطع الغيار × المبيعات
// ══════════════════════════════════════════════════════════════════

test('l05 — item-ledger قطع غيار×مبيعات: المرتجع الجزئي والكامل', async () => {
  await fresh(async ({ call }) => {
    const r = await call('item-ledger?kind=repair_parts&side=sales&id=1');
    assert.strictEqual(r.status, 200, JSON.stringify(r.body));
    assert.strictEqual(r.body.label, 'شاشة');
    assert.strictEqual(r.body.qty, 2);
    assert.strictEqual(r.body.invoices, 2);
    assert.strictEqual(r.body.clients, 1);
    assert.strictEqual(r.body.revenue, 410);
    assert.strictEqual(r.body.cost, 200);
    assert.strictEqual(r.body.profit, 210);
    assert.strictEqual(r.body.return_fees, 10);
    assert.strictEqual(r.body.avg_price, 200);
    assert.strictEqual(r.body.returned_qty, 2);
    assert.strictEqual(r.body.returned_amount, 400);
    assert.strictEqual(r.body.last_at, '2026-12-05 10:00:00');
    assert.deepStrictEqual(r.body.top_clients, [{ name: 'عميل قطع', qty: 2, total: 400 }]);
    assert.deepStrictEqual(r.body.months, [{ ym: '2026-12', qty: 2, total: 400 }]);
  });
});

// ══════════════════════════════════════════════════════════════════
// l06 — قطع الغيار × المشتريات
// ══════════════════════════════════════════════════════════════════

test('l06 — item-ledger قطع غيار×مشتريات: التوريد فقط والآجل null لا صفر', async () => {
  await fresh(async ({ call }) => {
    const r = await call('item-ledger?kind=repair_parts&side=purchases&id=1');
    assert.strictEqual(r.status, 200, JSON.stringify(r.body));
    assert.strictEqual(r.body.label, 'شاشة');
    assert.strictEqual(r.body.qty, 8);
    assert.strictEqual(r.body.invoices, 2);
    assert.strictEqual(r.body.suppliers, 2);
    assert.strictEqual(r.body.cost, 690);
    assert.strictEqual(r.body.avg_cost, 86.25);
    assert.strictEqual(r.body.due_amount, null, 'قطع الغيار آجلها غير متتبّع — null لا 0');
    assert.strictEqual(r.body.last_at, '2026-12-02 09:00:00');
    assert.deepStrictEqual(r.body.top_clients, [
      { name: 'مورد أول', qty: 5, total: 450 },
      { name: 'بدون مورد', qty: 3, total: 240 },
    ]);
    assert.deepStrictEqual(r.body.months, [
      { ym: '2026-12', qty: 8, total: 690 },
    ]);
  });
});

// ══════════════════════════════════════════════════════════════════
// l07 — الصلاحيات والتحقق والافتراضيات
// ══════════════════════════════════════════════════════════════════

test('l07 — item-ledger: الصلاحية تتبع نوع الصنف، والمعرّف إلزامي للصنف', async () => {
  await fresh(async ({ call, sidLimited, sidCashier }) => {
    // دور يقرأ المبيعات فقط: البوابة تمرّ (sales read) لكن فحص نوع الصنف يرفض
    for (const kind of ['devices', 'accessories', 'repair_parts']) {
      const r = await call(`item-ledger?kind=${kind}&side=sales&id=1`, 'GET', null, sidLimited);
      assert.strictEqual(r.status, 403, `${kind}: ${JSON.stringify(r.body)}`);
      assert.strictEqual(r.body.error, `ليس لديك صلاحية القراءة لـ ${kind === 'devices' ? 'devices' : kind === 'accessories' ? 'accessories' : 'repairs'}`);
    }

    // الكاشير يملك الثلاثة → يمرّ
    const ok = await call('item-ledger?kind=devices&side=sales&id=Samsung|A1|64', 'GET', null, sidCashier);
    assert.strictEqual(ok.status, 200);
    assert.strictEqual(ok.body.qty, 2);

    // إكسسوار/قطعة بلا معرّف ⇒ 400 صريح
    for (const kind of ['accessories', 'repair_parts']) {
      for (const side of ['sales', 'purchases']) {
        const bad = await call(`item-ledger?kind=${kind}&side=${side}`);
        assert.strictEqual(bad.status, 400);
        assert.strictEqual(bad.body.error, 'معرّف الصنف مطلوب');
      }
    }

    // قيم kind/side غير المعروفة تسقط للافتراضي (devices/sales) كما sanitizeEnum
    const dflt = await call('item-ledger?kind=wat&side=nowhere&id=Samsung|A1|64');
    assert.strictEqual(dflt.status, 200);
    assert.strictEqual(dflt.body.kind, 'devices');
    assert.strictEqual(dflt.body.side, 'sales');

    // تاريخ غير مطابق للنمط يسقط للمدى المفتوح
    const badDate = await call('item-ledger?kind=devices&side=sales&id=Samsung|A1|64&from=xx&to=yy');
    assert.strictEqual(badDate.status, 200);
    assert.strictEqual(badDate.body.from, '1970-01-01');
    assert.strictEqual(badDate.body.to, '2999-12-31');
  });
});

// ══════════════════════════════════════════════════════════════════
// l08 — invoices: التجميع والحالات والترتيب
// ══════════════════════════════════════════════════════════════════

test('l08 — invoices: تجميع المصادر الثلاثة برقم الفاتورة وحالة المرتجع', async () => {
  await fresh(async ({ call }) => {
    const r = await call('invoices');
    assert.strictEqual(r.status, 200);
    assert.ok(Array.isArray(r.body));
    const nums = r.body.map((x) => x.invoice_number);
    assert.deepStrictEqual(nums, ['INV-104', 'INV-102', 'INV-101', 'INV-100', 'INV-105', 'INV-103'],
      'الأحدث أولًا وفرع 2 مستبعد بنطاق الفرع');

    const byNum = Object.fromEntries(r.body.map((x) => [x.invoice_number, x]));

    // INV-100: جهاز + إكسسوار
    const inv100 = byNum['INV-100'];
    assert.strictEqual(inv100.customer_name, 'اسم بيعة');
    assert.strictEqual(inv100.customer_phone, '01000000001');
    assert.strictEqual(inv100.client_id, 1);
    assert.strictEqual(inv100.client_name, 'عميل أول');
    assert.strictEqual(inv100.created_at, '2026-12-01 10:00:00');
    assert.strictEqual(inv100.payment_method, 'cash');
    assert.strictEqual(inv100.items.length, 2);
    assert.deepStrictEqual(inv100.items.map((i) => i.item_type), ['device', 'accessory']);
    assert.strictEqual(inv100.total_amount, 1100);
    assert.strictEqual(inv100.total_paid, 1000);
    assert.strictEqual(inv100.total_discount, 100);
    assert.strictEqual(inv100.devices_count, 1);
    assert.strictEqual(inv100.accessories_count, 2);
    assert.strictEqual(inv100.repair_parts_count, 0);
    assert.strictEqual(inv100.status, 'completed');
    assert.strictEqual(inv100.items[0].item_name, 'Samsung A1');
    assert.strictEqual(inv100.items[0].storage, '64');
    assert.strictEqual(inv100.items[0].imei1, '111111111111111');
    assert.strictEqual(inv100.items[1].item_name, 'كفر شفاف');
    assert.strictEqual(inv100.items[1].quantity, 2);

    // INV-101: جهازان (أحدهما مرتجع) + قطعة غيار ← partially_returned
    const inv101 = byNum['INV-101'];
    assert.strictEqual(inv101.status, 'partially_returned');
    assert.strictEqual(inv101.customer_name, 'عميل نقدي', 'أول سطر هو الأحدث (البيعة 3 بلا اسم)');
    assert.strictEqual(inv101.items.length, 3);
    assert.strictEqual(inv101.devices_count, 2);
    assert.strictEqual(inv101.repair_parts_count, 1);
    assert.strictEqual(inv101.total_amount, 1700);
    assert.strictEqual(inv101.total_paid, 1700);
    assert.strictEqual(inv101.created_at, '2026-12-02 09:00:00', 'created_at من أول سطر في الفاتورة');

    // INV-102: إكسسوار بلا اسم عميل ← «عميل نقدي»
    const inv102 = byNum['INV-102'];
    assert.strictEqual(inv102.customer_name, 'عميل نقدي');
    assert.strictEqual(inv102.customer_phone, '');
    assert.strictEqual(inv102.client_id, null);
    assert.strictEqual(inv102.client_name, null);
    assert.strictEqual(inv102.accessories_count, 3);
    assert.strictEqual(inv102.total_amount, 180);
    assert.strictEqual(inv102.status, 'completed');

    // INV-103 و INV-105: مرتجع بالكامل
    assert.strictEqual(byNum['INV-103'].status, 'returned');
    assert.strictEqual(byNum['INV-103'].customer_name, 'عميل نقدي');
    assert.strictEqual(byNum['INV-105'].status, 'returned');

    // INV-104: قطعة غيار بكمية 2
    const inv104 = byNum['INV-104'];
    assert.strictEqual(inv104.repair_parts_count, 2);
    assert.strictEqual(inv104.customer_name, 'عميل قطع');
    assert.strictEqual(inv104.customer_phone, '01000000005');
    assert.strictEqual(inv104.items[0].item_type, 'repair_part');
    assert.strictEqual(inv104.items[0].item_name, 'شاشة');
  });
});

// ══════════════════════════════════════════════════════════════════
// l09 — invoices: الفلاتر والنطاق
// ══════════════════════════════════════════════════════════════════

test('l09 — invoices: فلاتر from/to/search ونطاق الفرع', async () => {
  await fresh(async ({ call, sidHq }) => {
    const range = await call('invoices?from=2026-12-01&to=2026-12-02');
    assert.strictEqual(range.status, 200);
    assert.deepStrictEqual(range.body.map((x) => x.invoice_number), ['INV-101', 'INV-100']);

    const oneDay = await call('invoices?from=2026-12-05&to=2026-12-05');
    assert.deepStrictEqual(oneDay.body.map((x) => x.invoice_number), ['INV-104']);

    const byName = await call('invoices?search=' + encodeURIComponent('شاحن'));
    assert.deepStrictEqual(byName.body.map((x) => x.invoice_number), ['INV-103']);

    const byCustomer = await call('invoices?search=' + encodeURIComponent('عميل قطع'));
    assert.deepStrictEqual(byCustomer.body.map((x) => x.invoice_number), ['INV-104', 'INV-101'],
      'بحث باسم عميل قطع الغيار (سطرا القطع في فاتورتين)');

    const byNumber = await call('invoices?search=INV-100');
    assert.deepStrictEqual(byNumber.body.map((x) => x.invoice_number), ['INV-100']);

    const byModel = await call('invoices?search=A2');
    assert.deepStrictEqual(byModel.body.map((x) => x.invoice_number), ['INV-101'], 'بحث بموديل الجهاز');

    const byClient = await call('invoices?search=' + encodeURIComponent('عميل أول'));
    assert.deepStrictEqual(byClient.body.map((x) => x.invoice_number), ['INV-100']);

    // نطاق الفرع: المستخدم المربوط بفرع 1 محصور فيه حتى مع branch_scope=2/all
    // (batch19 security clamp — لا تسريب لفرع آخر)، وإشراف HQ غير المربوط كما الأصل
    const boundBr2 = await call('invoices?branch_scope=2');
    assert.deepStrictEqual(boundBr2.body.map((x) => x.invoice_number),
      ['INV-104', 'INV-102', 'INV-101', 'INV-100', 'INV-105', 'INV-103'],
      'bound user clamped to own branch, INV-200 not leaked');
    const boundAll = await call('invoices?branch_scope=all');
    assert.strictEqual(boundAll.body.length, 6, 'bound user: all does not widen scope');

    const br2 = await call('invoices?branch_scope=2', 'GET', null, sidHq);
    assert.strictEqual(br2.status, 200);
    assert.deepStrictEqual(br2.body.map((x) => x.invoice_number), ['INV-200']);
    assert.strictEqual(br2.body[0].total_amount, 800);
    assert.strictEqual(br2.body[0].customer_name, 'عميل نقدي');

    const all = await call('invoices?branch_scope=all', 'GET', null, sidHq);
    assert.strictEqual(all.body.length, 7);
    assert.deepStrictEqual(all.body.map((x) => x.invoice_number),
      ['INV-104', 'INV-102', 'INV-200', 'INV-101', 'INV-100', 'INV-105', 'INV-103'],
      'الكل بالأحدث أولًا');
  });
});
