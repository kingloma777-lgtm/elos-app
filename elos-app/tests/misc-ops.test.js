'use strict';

/**
 * 🧩 المسارات المتنوعة — مجموعة التكافؤ (23 مسارًا):
 *   GET  system-info · global-device-search · sales-general-feed · cash-ledger
 *        users/active · invoice-counters · marketing-audience
 *   POST clear-all-data · auth/verify-admin · quick-add · delete-device · cash-ledger
 *        branches/set-device · shop-email/snooze · reminders-add/update/complete/delete
 *        repair-track/enable · assets-add · buy-device-from-customer · trade-in-device
 *   DELETE device/:id
 */

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const { AppDatabase } = require('../src/db');
const { SliceBackend } = require('../src/backend/slice');
const { SettingsBackend } = require('../src/backend/settings');
const { MiscOpsBackend } = require('../src/backend/misc-ops');
const { createViews } = require('../src/main/db-views');
const { createAuth } = require('../src/main/auth');
const { createElosDb } = require('../src/main/elos-db');
const { tempDir, dbPaths, cleanup } = require('./helpers');

async function fresh(fn) {
  const dir = tempDir('elos-miscops-');
  const { dbPath, metaPath } = dbPaths(dir);
  const app = new AppDatabase({ dbPath, metaPath });
  app.open();
  const d = app.db;

  const br = d.prepare("INSERT INTO branches (id, code, name, is_hq, is_active) VALUES (?, ?, ?, ?, ?)");
  br.run(1, 'HQ', 'الرئيسية', 1, 1);
  br.run(2, 'BR2', 'فرع تاني', 0, 1);
  br.run(3, 'BR3', 'فرع موقوف', 0, 0);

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
  const miscOps = new MiscOpsBackend({ db: app, views, auth });

  // محافظ
  d.prepare("INSERT INTO payment_wallets (id, name, type, is_default, is_active, branch_id) VALUES (1, 'الخزنة الرئيسية', 'cash', 1, 1, 1)").run();
  d.prepare("INSERT INTO payment_wallets (id, name, type, is_default, is_active, branch_id) VALUES (2, 'حساب بنكي - افتراضي', 'bank', 1, 1, 1)").run();
  d.prepare("INSERT INTO payment_wallets (id, name, type, is_default, is_active, branch_id) VALUES (3, 'محفظة إلكترونية - افتراضي', 'mobile_wallet', 1, 1, 1)").run();
  d.prepare("INSERT INTO payment_wallets (id, name, type, is_default, is_active, branch_id) VALUES (4, 'محفظة موقوفة', 'cash', 0, 0, 1)").run();

  // مخازن — provision() يزرع الافتراضية، فالتثبيت upsert لا إدخال أعمى
  d.prepare("INSERT INTO warehouses (id, name, type, is_active, branch_id) VALUES (1, 'مخزن الأجهزة الرئيسي', 'devices', 1, 1) ON CONFLICT(id) DO UPDATE SET name=excluded.name, type=excluded.type, is_active=excluded.is_active, branch_id=excluded.branch_id").run();
  d.prepare("INSERT INTO warehouses (id, name, type, is_active, branch_id) VALUES (2, 'مخزن الأصول الثابتة', 'fixed_assets', 1, 1) ON CONFLICT(id) DO UPDATE SET name=excluded.name, type=excluded.type, is_active=excluded.is_active, branch_id=excluded.branch_id").run();
  d.prepare("INSERT INTO warehouses (id, name, type, is_active, branch_id) VALUES (3, 'مخزن الإكسسوارات', 'accessories', 1, 1) ON CONFLICT(id) DO UPDATE SET name=excluded.name, type=excluded.type, is_active=excluded.is_active, branch_id=excluded.branch_id").run();

  // أجهزة
  const dev = d.prepare(`INSERT INTO devices (id, type, model, imei1, imei2, short_code, purchase_cost, expected_price, status, quantity, warehouse_id, branch_id, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 1, ?, '2026-01-01 00:00:00')`);
  dev.run(1, 'Samsung', 'A1', '111111111111111', null, 'D1', 600, 900, 'sold', 1);
  dev.run(2, 'Samsung', 'A2', '222222222222222', null, 'D2', 400, 700, 'sold', 1);
  dev.run(3, 'Samsung', 'A3', '333333333333333', null, 'D3', 500, 800, 'in_stock', 1);
  dev.run(4, 'Samsung', 'A4', '444444444444444', null, 'D4', 300, 500, 'reserved', 1);
  dev.run(5, 'Samsung', 'A5', '555555555555555', '555555555555556', 'D5', 200, 400, 'in_stock', 1);
  dev.run(6, 'Samsung', 'A6', '666666666666666', null, 'D6', 200, 400, 'in_stock', 1);
  dev.run(7, 'Samsung', 'A7', '777777777777777', null, 'D7', 300, 600, 'in_stock', 1);
  dev.run(8, 'Samsung', 'A8', '888888888888888', null, 'D8', 300, 600, 'archived', 1);
  dev.run(9, 'Samsung', 'A9', '999999999999999', null, 'D9', 300, 600, 'archived', 1);
  dev.run(10, 'Samsung', 'B1', '101010101010101', null, 'D10', 300, 600, 'in_stock', 2);
  dev.run(11, 'Samsung', 'Clone', '1555555555555555', null, 'D11', 300, 600, 'in_stock', 1);

  // مبيعات أجهزة
  const sale = d.prepare(`INSERT INTO sales (id, device_id, sell_price, discount, vat_amount, cost_at_sale, status, invoice_number, user_id, username, created_at, branch_id, customer_name, customer_phone, returned_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, 'owner', ?, ?, ?, ?, ?)`);
  sale.run(1, 1, 1000, 100, 0, 600, 'completed', 'SAL-1', '2026-12-01 10:00:00', 1, 'عميل أول', '01000000001', null);
  sale.run(2, 2, 500, 0, 50, 400, 'returned', 'SAL-2', '2026-12-02 10:00:00', 1, 'عميل تاني', '01000000002', '2026-12-03 12:00:00');
  sale.run(3, 7, 800, 0, 0, 300, 'completed', 'SAL-3', '2026-12-04 10:00:00', 1, null, null, null);
  sale.run(4, 9, 700, 0, 0, 300, 'completed', 'SAL-4', '2026-12-05 10:00:00', 1, 'اسم من البيعة', '01000000009', null);
  sale.run(5, 10, 650, 0, 0, 300, 'completed', 'SAL-5', '2026-12-06 10:00:00', 2, null, null, null);

  // إكسسوارات وحركاتها
  const acc = d.prepare('INSERT INTO accessories (id, name, category, purchase_price, sale_price, quantity, branch_id) VALUES (?, ?, ?, ?, ?, ?, 1)');
  acc.run(1, 'كفر شفاف', 'كفرات', 20, 60, 10);
  acc.run(2, 'شاحن', 'شواحن', 30, 80, 5);
  const am = d.prepare(`INSERT INTO accessory_movements (id, accessory_id, type, quantity, quantity_before, quantity_after, unit_price, total_price, vat_amount, cost_at_sale, returned_quantity, status, invoice_number, client_name, client_phone, user_id, username, created_at, returned_at, branch_id)
    VALUES (?, ?, ?, ?, 10, 8, ?, ?, 0, ?, ?, 'completed', ?, ?, ?, 1, 'owner', ?, ?, 1)`);
  am.run(1, 1, 'sale', 2, 50, 100, 20, 0, 'SAL-1', 'عميل إكسسوار', '01000000003', '2026-12-01 11:00:00', null);
  am.run(2, 2, 'return', 1, 80, 80, 30, 0, 'SAL-2', 'عميل إكسسوار', '01000000003', '2026-12-02 11:00:00', '2026-12-03 13:00:00');

  // قطع غيار وصيانة
  d.prepare("INSERT INTO repair_parts (id, name, category, sku, unit_cost, sell_price, qty, branch_id) VALUES (1, 'شاشة', 'شاشات', 'RP1', 100, 200, 10, 1)").run();
  d.prepare(`INSERT INTO repair_tickets (id, ticket_no, customer_name, customer_phone, issue_description, status, delivered_at, created_at, branch_id)
    VALUES (1, 'T-1', 'عميل صيانة', '01000000004', 'شاشة مكسورة', 'delivered', '2026-12-04 15:00:00', '2026-12-04 09:00:00', 1)`).run();
  d.prepare(`INSERT INTO repair_invoices (id, invoice_no, ticket_id, created_at, delivered_at, subtotal_parts, total, branch_id)
    VALUES (1, 'RINV-1', 1, '2026-12-04 14:00:00', '2026-12-04 15:00:00', 300, 300, 1)`).run();
  const rii = d.prepare('INSERT INTO repair_invoice_items (id, invoice_id, type, ref_id, name, qty, unit_price, line_total, branch_id) VALUES (?, 1, ?, ?, ?, ?, ?, ?, 1)');
  rii.run(1, 'part', 1, 'شاشة', 1, 300, 300);
  rii.run(2, 'labor', null, 'مصنعية', 1, 50, 50);
  d.prepare(`INSERT INTO repair_parts_movements (id, part_id, ticket_id, type, qty, unit_cost, note, created_at, branch_id)
    VALUES (1, 1, 1, 'consume', 1, 100, 'تذكرة #T-1', '2026-12-04 14:30:00', 1)`).run();
  d.prepare(`INSERT INTO repair_parts_pos_sales (id, part_id, quantity, unit_price, total_price, cost_price, profit, returned_quantity, status, invoice_number, client_name, client_phone, user_id, username, created_at, branch_id)
    VALUES (1, 1, 1, 150, 150, 100, 50, 0, 'completed', 'RP-1', 'عميل قطع', '01000000005', 1, 'owner', '2026-12-05 10:00:00', 1)`).run();

  // عملاء
  d.prepare("INSERT INTO clients (id, name, phone, branch_id, is_active) VALUES (1, 'عميل ولاء', '01000000009', 1, 1)").run();
  d.prepare("INSERT INTO clients (id, name, phone, branch_id, is_active) VALUES (2, 'عميل قديم', '01000000010', 1, 0)").run();
  d.prepare("INSERT INTO clients (id, name, phone, branch_id, is_active) VALUES (3, 'رقم غلط', '123', 1, 1)").run();

  // دفتر الدرج
  const cl = d.prepare(`INSERT INTO cash_ledger (id, kind, amount, ref, note, wallet_type, wallet_id, user_id, username, branch_id, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  cl.run(1, 'in', 500, 'sale', 'فاتورة 1', 'cash', 1, 1, 'owner', 1, '2026-12-01 10:00:00');
  cl.run(2, 'out', 100, 'expense', 'مصروف', 'cash', 1, 1, 'owner', 1, '2026-12-01 11:00:00');
  cl.run(3, 'in', 300, 'sale', 'فاتورة بنك', 'bank', 2, 1, 'owner', 1, '2026-12-02 10:00:00');
  cl.run(4, 'in', 50, 'sale', 'فاتورة كاشير', 'cash', 1, 2, 'cashier', 1, '2026-12-03 10:00:00');
  cl.run(5, 'in', 200, 'sale', 'فرع تاني', 'cash', 1, 1, 'owner', 2, '2026-12-04 10:00:00');
  cl.run(6, 'in', 70, 'client_payment_1', 'دفعة عميل من الدرج', 'cash', 1, 1, 'owner', 1, '2026-12-05 10:00:00');

  // خزنة
  d.prepare("INSERT INTO safe_transactions (type, amount, category, description, payment_method, wallet_type, wallet_id, affects_capital, affects_profit, created_at, branch_id) VALUES ('deposit', 1000, 'رصيد افتتاحي', 'رصيد افتتاحي', 'cash', 'cash', 1, 0, 0, '2026-01-01 00:00:00', 1)").run();
  d.prepare("INSERT INTO safe_transactions (type, amount, category, description, payment_method, wallet_type, wallet_id, reference_type, reference_id, created_at, branch_id) VALUES ('deposit', 70, 'دفعة عميل', 'دفعة عميل', 'cash', 'cash', 1, 'client_payment', 1, '2026-12-06 10:00:00', 1)").run();

  // عدادات فواتير (الافتراضية مزروعة من slice.provision للفرع 1)
  d.prepare("UPDATE invoice_counters SET last_number = 5 WHERE branch_id = 1 AND type = 'sale'").run();
  d.prepare("UPDATE invoice_counters SET last_number = 2 WHERE branch_id = 1 AND type = 'purchase'").run();
  d.prepare("INSERT INTO invoice_counters (branch_id, type, prefix, last_number, padding) VALUES (2, 'sale', 'B02-SAL-', 9, 6)").run();

  const ctx = { app, slice, settings, views, miscOps, auth };
  const handle = createElosDb({ backend: () => ctx, counter: () => {} });
  const sid = auth.login({ username: 'owner', password: 'owner-1234' }).sessionId;
  const sidCashier = auth.login({ username: 'cashier', password: 'cashier-1234' }).sessionId;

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
    return await fn({ app, d, call, sidCashier, dir });
  } finally {
    app.close();
    cleanup(dir);
  }
}

test('m01 — system-info: الحجم والنسخ والإحصاءات، ومتاح للكاشير', async () => {
  await fresh(async ({ call, sidCashier, dir }) => {
    const r = await call('system-info');
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.body.version, 'V 2.1');
    assert.match(r.body.dbSize, /^\d+\.\d{2} MB$/);
    assert.ok(r.body.dbSizeBytes > 0);
    assert.strictEqual(r.body.lastBackup, null);
    assert.strictEqual(r.body.lastBackupPath, null);
    assert.strictEqual(r.body.backupCount, 0);
    assert.deepStrictEqual(r.body.stats, { devices: 11, sales: 4, clients: 3 });

    const bdir = path.join(dir, 'backups', 'manual');
    fs.mkdirSync(bdir, { recursive: true });
    const f = path.join(bdir, 'snap.temo');
    fs.writeFileSync(f, 'x');
    const r2 = await call('system-info', 'GET', null, sidCashier);
    assert.strictEqual(r2.status, 200);
    assert.strictEqual(r2.body.backupCount, 1);
    assert.strictEqual(r2.body.lastBackupPath, f);
    assert.ok(typeof r2.body.lastBackup === 'string' && r2.body.lastBackup.includes('T'));
  });
});

test('m02 — clear-all-data: مدير فقط، تأكيد لفظي، نسخة إجبارية، والاحتفاظ بالتعريفات', async () => {
  await fresh(async ({ call, d, sidCashier }) => {
    const denied = await call('clear-all-data', 'POST', { confirm: 'حذف جميع البيانات' }, sidCashier);
    assert.strictEqual(denied.status, 403);
    assert.strictEqual(denied.body.error, 'هذه العملية مخصصة للمديرين فقط');

    const noConfirm = await call('clear-all-data', 'POST', {});
    assert.strictEqual(noConfirm.status, 400);
    assert.strictEqual(noConfirm.body.error, 'لتأكيد العملية اكتب: حذف جميع البيانات');

    const wrong = await call('clear-all-data', 'POST', { confirm: 'حذف' });
    assert.strictEqual(wrong.status, 400);
    assert.strictEqual(d.prepare('SELECT COUNT(*) c FROM devices').get().c, 11);

    const ok = await call('clear-all-data', 'POST', { confirm: 'حذف جميع البيانات' });
    assert.strictEqual(ok.status, 200);
    assert.strictEqual(ok.body.success, true);
    assert.ok(fs.existsSync(ok.body.backupFile), 'النسخة الإجبارية يجب أن تكون على القرص');
    assert.ok(ok.body.rowsDeleted > 0);
    assert.strictEqual(ok.body.deleted.devices, 11);
    assert.strictEqual(ok.body.deleted.sales, 5);
    assert.strictEqual(ok.body.cloudReset, 'not_linked');
    assert.ok(ok.body.kept.includes('settings'));
    assert.ok(ok.body.kept.includes('payment_wallets'));
    assert.ok(ok.body.kept.includes('invoice_counters'));
    assert.ok(ok.body.kept.includes('branches'));
    assert.ok(ok.body.kept.includes('auth_users'));

    assert.strictEqual(d.prepare('SELECT COUNT(*) c FROM devices').get().c, 0);
    assert.strictEqual(d.prepare('SELECT COUNT(*) c FROM sales').get().c, 0);
    assert.strictEqual(d.prepare('SELECT COUNT(*) c FROM clients').get().c, 0);
    assert.strictEqual(d.prepare('SELECT COUNT(*) c FROM auth_users').get().c, 2);
    assert.strictEqual(d.prepare("SELECT value FROM settings WHERE branch_id=0 AND key='currency'").get().value, 'EGP');
    assert.strictEqual(d.prepare('SELECT COUNT(*) c FROM payment_wallets').get().c, 4);
    assert.strictEqual(d.prepare("SELECT last_number FROM invoice_counters WHERE branch_id=1 AND type='sale'").get().last_number, 0);
    const audit = d.prepare("SELECT details FROM audit_log WHERE action='ALL_DATA_CLEARED'").get();
    assert.ok(audit);
    assert.ok(JSON.parse(audit.details).backup === ok.body.backupFile);
  });
});

test('m03 — auth/verify-admin: التحقق من المدير متاح لأي جلسة', async () => {
  await fresh(async ({ call, sidCashier }) => {
    const missing = await call('auth/verify-admin', 'POST', {});
    assert.strictEqual(missing.status, 400);
    assert.strictEqual(missing.body.error, 'أدخل اسم المستخدم وكلمة المرور');

    const bad = await call('auth/verify-admin', 'POST', { username: 'owner', password: 'wrong' });
    assert.strictEqual(bad.status, 401);
    assert.strictEqual(bad.body.error, 'بيانات المدير غير صحيحة أو المستخدم ليس مديراً');

    const notAdmin = await call('auth/verify-admin', 'POST', { username: 'cashier', password: 'cashier-1234' });
    assert.strictEqual(notAdmin.status, 401);

    const ok = await call('auth/verify-admin', 'POST', { username: 'OWNER', password: 'owner-1234' });
    assert.strictEqual(ok.status, 200);
    assert.deepStrictEqual(ok.body, { success: true, isAdmin: true });

    const viaCashier = await call('auth/verify-admin', 'POST', { username: 'owner', password: 'owner-1234' }, sidCashier);
    assert.strictEqual(viaCashier.status, 200);
    assert.deepStrictEqual(viaCashier.body, { success: true, isAdmin: true });
  });
});

test('m04 — global-device-search: 3 أحرف على الأقل، المطابق أولًا، ونطاق الفرع', async () => {
  await fresh(async ({ call }) => {
    const short = await call('global-device-search?imei=ab');
    assert.strictEqual(short.status, 400);
    assert.strictEqual(short.body.error, 'يجب إدخال 3 أحرف على الأقل للبحث');

    const exact = await call('global-device-search?imei=111111111111111');
    assert.strictEqual(exact.status, 200);
    assert.strictEqual(exact.body.count, 1);
    assert.strictEqual(exact.body.search_term, '111111111111111');
    assert.strictEqual(exact.body.devices[0].id, 1);
    assert.strictEqual(exact.body.devices[0].warehouse_display_name, 'مخزن الأجهزة الرئيسي');

    const both = await call('global-device-search?imei=555555555555555');
    assert.strictEqual(both.status, 200);
    assert.strictEqual(both.body.count, 2);
    assert.strictEqual(both.body.devices[0].id, 5, 'المطابق حرفيًا يتقدّم');
    assert.strictEqual(both.body.devices[1].id, 11);

    const other = await call('global-device-search?imei=101010101010101');
    assert.strictEqual(other.status, 200);
    assert.strictEqual(other.body.count, 0, 'جهاز فرع تاني خارج النطاق');

    const byModel = await call('global-device-search?imei=Clone');
    assert.strictEqual(byModel.body.count, 1);
    assert.strictEqual(byModel.body.devices[0].id, 11);
  });
});

test('m05 — quick-add: الموديل إلزامي، IMEI المكرر 409، والكود المختصر التلقائي واليدوي', async () => {
  await fresh(async ({ call, d }) => {
    const noModel = await call('quick-add', 'POST', {});
    assert.strictEqual(noModel.status, 400);
    assert.strictEqual(noModel.body.error, 'model_required');

    const dupImei = await call('quick-add', 'POST', { model: 'X1', imei1: '333333333333333' });
    assert.strictEqual(dupImei.status, 409);
    assert.strictEqual(dupImei.body.error, 'IMEI موجود مسبقاً: 333333333333333 (A3)');

    const dupImei2 = await call('quick-add', 'POST', { model: 'X2', imei2: '555555555555556' });
    assert.strictEqual(dupImei2.status, 409);
    assert.strictEqual(dupImei2.body.error, 'IMEI موجود مسبقاً: 555555555555556 (A5)');

    const soldImei = await call('quick-add', 'POST', { model: 'X3', imei1: '111111111111111', purchase_cost: 1000, expected_price: 1500, condition: 'new', type: 'samsung' });
    assert.strictEqual(soldImei.status, 200, 'IMEI جهاز مباع لا يمنع الإدخال');
    const row = d.prepare('SELECT * FROM devices WHERE id = ?').get(soldImei.body.id);
    assert.strictEqual(row.type, 'Samsung');
    assert.strictEqual(row.model, 'X3');
    assert.strictEqual(row.short_code, '1000');
    assert.strictEqual(row.status, 'in_stock');
    assert.strictEqual(row.warehouse_id, 1);
    assert.strictEqual(row.condition, 'new');
    assert.strictEqual(row.purchase_cost, 1000);
    assert.strictEqual(row.expected_price, 1500);

    const second = await call('quick-add', 'POST', { model: 'Auto2' });
    assert.strictEqual(second.status, 200);
    const row2 = d.prepare('SELECT * FROM devices WHERE id = ?').get(second.body.id);
    assert.strictEqual(row2.short_code, '1001');
    assert.strictEqual(row2.type, 'Android');
    assert.strictEqual(row2.condition, 'used');

    const manualDup = await call('quick-add', 'POST', { model: 'Dup', short_code: '1000' });
    assert.strictEqual(manualDup.status, 409);
    assert.strictEqual(manualDup.body.error, 'الباركود 1000 متسجّل على جهاز تاني (X3). امسح باركود مختلف أو سيبه تلقائي.');

    const manual = await call('quick-add', 'POST', { model: 'Manual', short_code: '7777' });
    assert.strictEqual(manual.status, 200);
    assert.strictEqual(d.prepare('SELECT short_code FROM devices WHERE id = ?').get(manual.body.id).short_code, '7777');
  });
});

test('m06 — sales-general-feed: الأنواع الأربعة، الفلاتر، البحث، والتصفّح', async () => {
  await fresh(async ({ call }) => {
    const all = await call('sales-general-feed');
    assert.strictEqual(all.status, 200);
    assert.strictEqual(all.body.total, 8);
    assert.strictEqual(all.body.page, 1);
    assert.strictEqual(all.body.pageSize, 50);
    assert.strictEqual(all.body.totalPages, 1);
    const byType = (t) => all.body.data.filter((r) => r.type === t);

    const dev = byType('device');
    assert.strictEqual(dev.length, 4);
    const sale1 = dev.find((r) => r.id === '1');
    assert.strictEqual(sale1.total, 900);
    assert.strictEqual(sale1.profit, 300);
    assert.strictEqual(sale1.customer_name, 'عميل أول');

    const acc = byType('accessory');
    assert.strictEqual(acc.length, 2);
    const accSale = acc.find((r) => r.id === '1');
    assert.strictEqual(accSale.total, 100);
    assert.strictEqual(accSale.profit, 60);
    const accRet = acc.find((r) => r.id === '2');
    assert.strictEqual(accRet.status, 'returned');
    assert.strictEqual(accRet.profit, 0);
    assert.strictEqual(accRet.total, 80);

    const rep = byType('repair');
    assert.strictEqual(rep.length, 1);
    assert.strictEqual(rep[0].total, 300);
    assert.strictEqual(rep[0].profit, 200);
    assert.strictEqual(rep[0].status, 'completed');
    assert.strictEqual(rep[0].customer_name, 'عميل صيانة');

    const rpos = byType('repair_pos');
    assert.strictEqual(rpos.length, 1);
    assert.strictEqual(rpos[0].profit, 50);

    const onlyDev = await call('sales-general-feed?type=device');
    assert.strictEqual(onlyDev.body.total, 4);

    const returned = await call('sales-general-feed?status=returned');
    assert.strictEqual(returned.body.total, 2);
    assert.ok(returned.body.data.every((r) => r.status === 'returned'));

    const completed = await call('sales-general-feed?status=completed');
    assert.strictEqual(completed.body.total, 6);

    const search = await call('sales-general-feed?search=' + encodeURIComponent('عميل تاني'));
    assert.strictEqual(search.body.total, 1);
    assert.strictEqual(search.body.data[0].id, '2');

    const range = await call('sales-general-feed?from=2026-12-04&to=2026-12-04');
    assert.strictEqual(range.body.total, 2);

    const paged = await call('sales-general-feed?pageSize=3&page=2');
    assert.strictEqual(paged.body.pageSize, 3);
    assert.strictEqual(paged.body.data.length, 3);
    assert.strictEqual(paged.body.totalPages, 3);

    const clamp = await call('sales-general-feed?pageSize=9999');
    assert.strictEqual(clamp.body.pageSize, 500);
  });
});

test('m07 — delete-device و DELETE device/:id: الحرّاس، الأرشفة بدل الحذف، والشواهد', async () => {
  await fresh(async ({ call, d }) => {
    const bad = await call('delete-device', 'POST', {});
    assert.strictEqual(bad.status, 400);

    const missing = await call('delete-device', 'POST', { id: 999 });
    assert.strictEqual(missing.status, 404);
    assert.strictEqual(missing.body.error, 'device_not_found');

    const sold = await call('delete-device', 'POST', { id: 1 });
    assert.strictEqual(sold.status, 400);
    assert.strictEqual(sold.body.error, 'لا يمكن حذف جهاز مباع! استخدم الأرشفة بدلاً من ذلك.');

    const reserved = await call('delete-device', 'POST', { id: 4 });
    assert.strictEqual(reserved.status, 400);
    assert.strictEqual(reserved.body.error, 'لا يمكن حذف جهاز محجوز!');

    const archived = await call('delete-device', 'POST', { id: 7 });
    assert.strictEqual(archived.status, 200);
    assert.deepStrictEqual(archived.body, { ok: true, archived: true, sales_count: 1 });
    assert.strictEqual(d.prepare('SELECT status FROM devices WHERE id=7').get().status, 'archived');
    assert.ok(d.prepare("SELECT 1 FROM audit_log WHERE action='DEVICE_ARCHIVED_INSTEAD_OF_DELETE'").get());

    d.prepare("INSERT INTO purchases (id, device_id, total_cost, notes, branch_id) VALUES (100, 6, 200, 'شراء', 1)").run();
    const clean = await call('delete-device', 'POST', { id: 6 });
    assert.strictEqual(clean.status, 200);
    assert.deepStrictEqual(clean.body, { ok: true });
    assert.strictEqual(d.prepare('SELECT COUNT(*) c FROM devices WHERE id=6').get().c, 0);
    const p = d.prepare('SELECT device_id, notes FROM purchases WHERE id=100').get();
    assert.strictEqual(p.device_id, null);
    assert.strictEqual(p.notes, 'شراء [جهاز محذوف #6]');
    assert.ok(d.prepare("SELECT 1 FROM pending_supabase_deletes WHERE table_name='sync_devices' AND local_id=6").get());
    assert.ok(d.prepare("SELECT 1 FROM audit_log WHERE action='DEVICE_DELETED_FROM_INVENTORY'").get());

    const notArchived = await call('device/3', 'DELETE');
    assert.strictEqual(notArchived.status, 400);
    assert.strictEqual(notArchived.body.error, 'only_archived_can_be_deleted');

    const archivedWithSale = await call('device/9', 'DELETE');
    assert.strictEqual(archivedWithSale.status, 400);
    assert.strictEqual(archivedWithSale.body.error, 'الجهاز عليه حركات بيع مسجلة — الحذف النهائي هيكسر سجلات المبيعات. سيبه في الأرشيف وتاريخه محفوظ.');

    const archivedClean = await call('device/8', 'DELETE');
    assert.strictEqual(archivedClean.status, 200);
    assert.deepStrictEqual(archivedClean.body, { ok: true });
    assert.strictEqual(d.prepare('SELECT COUNT(*) c FROM devices WHERE id=8').get().c, 0);
    assert.ok(d.prepare("SELECT 1 FROM pending_supabase_deletes WHERE table_name='sync_devices' AND local_id=8").get());
    assert.ok(d.prepare("SELECT 1 FROM audit_log WHERE action='DEVICE_DELETED'").get());
  });
});

test('m08 — GET cash-ledger: نطاق الفرع، البائع، المحفظة، التاريخ، والدمج مع دفعات العميل', async () => {
  await fresh(async ({ call, sidCashier }) => {
    const all = await call('cash-ledger');
    assert.strictEqual(all.status, 200);
    assert.deepStrictEqual(all.body.map((r) => r.id), [6, 4, 3, 2, 1]);

    const wallet = await call('cash-ledger?wallet_id=2');
    assert.deepStrictEqual(wallet.body.map((r) => r.id), [3]);

    const range = await call('cash-ledger?from=2026-12-02&to=2026-12-03');
    assert.deepStrictEqual(range.body.map((r) => r.id), [4, 3]);

    const after = await call('cash-ledger?after=' + encodeURIComponent('2026-12-02 10:00:00'));
    assert.deepStrictEqual(after.body.map((r) => r.id), [6, 4]);

    const current = await call('cash-ledger?user_id=current', 'GET', null, sidCashier);
    assert.deepStrictEqual(current.body.map((r) => r.id), [4]);

    const byUser = await call('cash-ledger?user_id=1');
    assert.deepStrictEqual(byUser.body.map((r) => r.id), [6, 3, 2, 1]);

    const limited = await call('cash-ledger?limit=2');
    assert.deepStrictEqual(limited.body.map((r) => r.id), [6, 4]);

    const client = await call('cash-ledger?client_id=1');
    assert.strictEqual(client.status, 200);
    assert.strictEqual(client.body.length, 2);
    assert.strictEqual(client.body[0].note, 'دفعة عميل');
    assert.strictEqual(client.body[0].kind, 'in');
    assert.strictEqual(client.body[1].ref, 'client_payment_1');
  });
});

test('m09 — POST cash-ledger: المبلغ موجب، المحفظة الافتراضية، وربح صافي يكتب في الخزنة', async () => {
  await fresh(async ({ call, d }) => {
    const zero = await call('cash-ledger', 'POST', { amount: 0 });
    assert.strictEqual(zero.status, 400);
    assert.strictEqual(zero.body.error, 'المبلغ يجب أن يكون أكبر من صفر');

    const badWallet = await call('cash-ledger', 'POST', { amount: 10, wallet_id: 'abc' });
    assert.strictEqual(badWallet.status, 400);
    assert.strictEqual(badWallet.body.error, 'معرف المحفظة غير صحيح');

    const beforeSafe = d.prepare('SELECT COUNT(*) c FROM safe_transactions').get().c;
    const out = await call('cash-ledger', 'POST', { kind: 'out', amount: 25.5, ref: 'test', note: 'ملاحظة', wallet_type: 'cash' });
    assert.strictEqual(out.status, 200);
    assert.strictEqual(out.body.ok, true);
    const row = d.prepare('SELECT * FROM cash_ledger WHERE id = ?').get(out.body.id);
    assert.strictEqual(row.kind, 'out');
    assert.strictEqual(row.amount, 25.5);
    assert.strictEqual(row.ref, 'test');
    assert.strictEqual(row.wallet_type, 'cash');
    assert.strictEqual(row.wallet_id, 1);
    assert.strictEqual(row.user_id, 1);
    assert.strictEqual(row.username, 'owner');
    assert.strictEqual(row.branch_id, 1);
    assert.strictEqual(d.prepare('SELECT COUNT(*) c FROM safe_transactions').get().c, beforeSafe);

    // wallet_id لمحفظة بنك مع نوع cash ← يسقط على الافتراضي النقدي
    const wrongType = await call('cash-ledger', 'POST', { amount: 10, wallet_type: 'cash', wallet_id: 2 });
    assert.strictEqual(wrongType.status, 200);
    assert.strictEqual(d.prepare('SELECT wallet_id FROM cash_ledger WHERE id = ?').get(wrongType.body.id).wallet_id, 1);

    const mobile = await call('cash-ledger', 'POST', { amount: 10, wallet_type: 'mobile_wallet' });
    assert.strictEqual(d.prepare('SELECT wallet_id FROM cash_ledger WHERE id = ?').get(mobile.body.id).wallet_id, 3);

    const profit = await call('cash-ledger', 'POST', { kind: 'in', amount: 40, category: 'ربح صافي', wallet_type: 'bank', wallet_id: 2 });
    assert.strictEqual(profit.status, 200);
    const st = d.prepare("SELECT * FROM safe_transactions WHERE reference_type='cash_ledger_profit' AND reference_id=?").get(profit.body.id);
    assert.ok(st);
    assert.strictEqual(st.type, 'deposit');
    assert.strictEqual(st.amount, 40);
    assert.strictEqual(st.category, 'ربح صافي');
    assert.strictEqual(st.description, 'ربح صافي - بنك');
    assert.strictEqual(st.payment_method, 'transfer');
    assert.strictEqual(st.wallet_type, 'bank');
    assert.strictEqual(st.wallet_id, 2);
    assert.strictEqual(st.created_by, 'owner');
  });
});

test('m10 — branches/set-device: مدير فقط، الربط ينقل الصفوف ويعيد الترقيم', async () => {
  await fresh(async ({ call, d, sidCashier }) => {
    const denied = await call('branches/set-device', 'POST', { branch_id: 2 }, sidCashier);
    assert.strictEqual(denied.status, 403);

    const bad = await call('branches/set-device', 'POST', { branch_id: 'x' });
    assert.strictEqual(bad.status, 400);
    assert.strictEqual(bad.body.error, 'معرف الفرع غير صحيح');

    const missing = await call('branches/set-device', 'POST', { branch_id: 99 });
    assert.strictEqual(missing.status, 404);
    assert.strictEqual(missing.body.error, 'الفرع غير موجود');

    const inactive = await call('branches/set-device', 'POST', { branch_id: 3 });
    assert.strictEqual(inactive.status, 400);
    assert.strictEqual(inactive.body.error, 'لا يمكن ربط الجهاز بفرع موقوف');

    const same = await call('branches/set-device', 'POST', { branch_id: 1 });
    assert.strictEqual(same.status, 200);
    assert.deepStrictEqual(same.body, { success: true, changed: false, branchId: 1 });

    const moved = await call('branches/set-device', 'POST', { branch_id: 2 });
    assert.strictEqual(moved.status, 200);
    assert.strictEqual(moved.body.success, true);
    assert.strictEqual(moved.body.changed, true);
    assert.strictEqual(moved.body.branchId, 2);
    assert.ok(moved.body.restamped > 0);
    assert.ok(fs.existsSync(moved.body.preJoinBackup));
    assert.strictEqual(moved.body.requiresRestart, true);
    assert.ok(moved.body.message.startsWith('تم ربط الجهاز بفرع «فرع تاني».'));
    assert.ok(moved.body.message.includes('اتنقلت معاك للفرع ده'));
    assert.ok(moved.body.message.endsWith('لازم تقفل البرنامج وتفتحه تاني.'));

    const ctl = d.prepare('SELECT branch_id, sync_enabled FROM sync_control WHERE id=1').get();
    assert.strictEqual(ctl.branch_id, 2);
    assert.strictEqual(ctl.sync_enabled, 1);
    assert.strictEqual(d.prepare('SELECT COUNT(*) c FROM devices WHERE branch_id=1').get().c, 0);
    assert.strictEqual(d.prepare('SELECT COUNT(*) c FROM devices WHERE branch_id=2').get().c, 11);
    assert.ok(d.prepare('SELECT COUNT(*) c FROM warehouses WHERE branch_id=2').get().c >= 1);
    assert.ok(d.prepare('SELECT COUNT(*) c FROM invoice_counters WHERE branch_id=2').get().c >= 1);
    const audit = d.prepare("SELECT details FROM audit_log WHERE action='BRANCH_DEVICE_SET'").get();
    assert.ok(audit);
    const det = JSON.parse(audit.details);
    assert.strictEqual(det.branchId, 2);
    assert.strictEqual(det.from, 1);
    assert.ok(det.preJoinBackup);
  });
});

test('m11 — shop-email/snooze وتذكيرات: إضافة وتعديل وإكمال وحذف', async () => {
  await fresh(async ({ call, d, sidCashier }) => {
    const denied = await call('shop-email/snooze', 'POST', {}, sidCashier);
    assert.strictEqual(denied.status, 403);

    const before = Date.now();
    const snooze = await call('shop-email/snooze', 'POST', {});
    assert.strictEqual(snooze.status, 200);
    assert.strictEqual(snooze.body.success, true);
    const diffDays = (new Date(snooze.body.until).getTime() - before) / 86400000;
    assert.ok(diffDays > 13.9 && diffDays < 14.1);
    assert.strictEqual(
      d.prepare("SELECT value FROM settings WHERE branch_id=0 AND key='shop_email_notice_snoozed_until'").get().value,
      snooze.body.until
    );
    assert.ok(d.prepare("SELECT 1 FROM audit_log WHERE action='SHOP_EMAIL_NOTICE_SNOOZED'").get());

    const noTitle = await call('reminders-add', 'POST', {});
    assert.strictEqual(noTitle.status, 400);
    const noDate = await call('reminders-add', 'POST', { title: 'اتصال' });
    assert.strictEqual(noDate.status, 400);

    const add = await call('reminders-add', 'POST', {
      title: 'اتصال بالمورد', description: 'متابعة', reminder_date: '2026-12-20', reminder_time: '10:00',
      category: 'followup', priority: 'high', related_type: 'device', related_id: 5, notes: 'ملاحظة',
    });
    assert.strictEqual(add.status, 200);
    assert.strictEqual(add.body.ok, true);
    const row = d.prepare('SELECT * FROM reminders WHERE id = ?').get(add.body.id);
    assert.strictEqual(row.title, 'اتصال بالمورد');
    assert.strictEqual(row.description, 'متابعة');
    assert.strictEqual(row.reminder_date, '2026-12-20');
    assert.strictEqual(row.reminder_time, '10:00');
    assert.strictEqual(row.category, 'followup');
    assert.strictEqual(row.priority, 'high');
    assert.strictEqual(row.related_type, 'device');
    assert.strictEqual(row.related_id, 5);
    assert.strictEqual(row.notes, 'ملاحظة');
    assert.strictEqual(row.status, 'pending');

    const upd = await call('reminders-update', 'POST', { id: add.body.id, title: 'متابعة المورد' });
    assert.strictEqual(upd.status, 200);
    const row2 = d.prepare('SELECT * FROM reminders WHERE id = ?').get(add.body.id);
    assert.strictEqual(row2.title, 'متابعة المورد');
    assert.strictEqual(row2.description, 'متابعة');

    const updMissing = await call('reminders-update', 'POST', { id: 999, title: 'x' });
    assert.strictEqual(updMissing.status, 404);
    assert.strictEqual(updMissing.body.error, 'not_found');

    const done = await call('reminders-complete', 'POST', { id: add.body.id });
    assert.strictEqual(done.status, 200);
    const row3 = d.prepare('SELECT * FROM reminders WHERE id = ?').get(add.body.id);
    assert.strictEqual(row3.status, 'completed');
    assert.ok(row3.completed_at);

    const del = await call('reminders-delete', 'POST', { id: add.body.id });
    assert.strictEqual(del.status, 200);
    assert.strictEqual(d.prepare('SELECT COUNT(*) c FROM reminders WHERE id = ?').get(add.body.id).c, 0);
    const delMissing = await call('reminders-delete', 'POST', { id: 999 });
    assert.strictEqual(delMissing.status, 200);
    assert.deepStrictEqual(delMissing.body, { ok: true });
  });
});

test('m12 — users/active و invoice-counters و repair-track/enable', async () => {
  await fresh(async ({ call, d, sidCashier }) => {
    const active0 = await call('users/active', 'GET', null, null);
    assert.strictEqual(active0.status, 200, 'شاشة الدخول تناديها بلا جلسة');
    assert.strictEqual(active0.body.success, true);
    assert.strictEqual(active0.body.users.length, 2);
    assert.deepStrictEqual(active0.body.users.map((u) => u.username).sort(), ['cashier', 'owner']);

    for (let i = 1; i <= 5; i += 1) {
      authCreate(d, `u${i}`);
    }
    const inactive = authCreate(d, 'uoff');
    d.prepare('UPDATE auth_users SET is_active = 0 WHERE id = ?').run(inactive);
    const active5 = await call('users/active', 'GET', null, null);
    assert.strictEqual(active5.body.users.length, 5);
    assert.ok(!active5.body.users.some((u) => u.username === 'uoff'));

    const counters = await call('invoice-counters');
    assert.strictEqual(counters.status, 200);
    assert.strictEqual(counters.body.length, 9);
    assert.deepStrictEqual(counters.body.map((r) => r.type), ['accessory_sale', 'expense', 'held', 'held_purchase', 'purchase', 'repair', 'return', 'sale', 'stocktake']);
    assert.strictEqual(counters.body.find((r) => r.type === 'sale').last_number, 5);
    assert.strictEqual(counters.body.find((r) => r.type === 'sale').prefix, 'SAL-');

    const denied = await call('repair-track/enable', 'POST', {}, sidCashier);
    assert.strictEqual(denied.status, 403);
    const noToken = await call('repair-track/enable', 'POST', {});
    assert.strictEqual(noToken.status, 200);
    assert.strictEqual(noToken.body.ok, true);
    assert.strictEqual(noToken.body.provisioned, false);
    assert.strictEqual(noToken.body.error, 'خدمة المزامنة مش متضبطة على الجهاز ده (ELOS_SYNC_PROXY_URL).');

    d.prepare("INSERT INTO settings (branch_id, key, value, category) VALUES (0, 'mobile_link_sync_token', 'tok', 'mobile_link')").run();
    const withToken = await call('repair-track/enable', 'POST', {});
    assert.strictEqual(withToken.status, 200);
    assert.strictEqual(withToken.body.provisioned, true);
    assert.strictEqual(withToken.body.error, null);
  });
});

/** إنشاء مستخدم مصادقة مباشرة (بلا scrypt بطيء متكرر في الاختبار). */
function authCreate(d, username) {
  const role = d.prepare("SELECT id FROM auth_roles WHERE name = 'cashier'").get();
  const info = d.prepare(
    "INSERT INTO auth_users (username, password_hash, password_salt, full_name, role_id, branch_id, is_active) VALUES (?, 'x', 'y', ?, ?, 1, 1)"
  ).run(username, username, role.id);
  return Number(info.lastInsertRowid);
}

test('m13 — assets-add: التحقق، مساهمة رأس المال، والشراء من الخزنة برصيد كافٍ', async () => {
  await fresh(async ({ call, d }) => {
    const noName = await call('assets-add', 'POST', { warehouse_id: 2, value: 100 });
    assert.strictEqual(noName.status, 400);
    assert.strictEqual(noName.body.error, 'اسم الأصل مطلوب');

    const badWh = await call('assets-add', 'POST', { name: 'أصل', warehouse_id: 'x', value: 100 });
    assert.strictEqual(badWh.status, 400);
    assert.strictEqual(badWh.body.error, 'معرف المخزن غير صحيح');

    const missingWh = await call('assets-add', 'POST', { name: 'أصل', warehouse_id: 99, value: 100 });
    assert.strictEqual(missingWh.status, 404);
    assert.strictEqual(missingWh.body.error, 'المخزن غير موجود');

    const wrongType = await call('assets-add', 'POST', { name: 'أصل', warehouse_id: 1, value: 100 });
    assert.strictEqual(wrongType.status, 400);
    assert.strictEqual(wrongType.body.error, 'المخزن المحدد ليس مخزن أصول ثابتة');

    const neg = await call('assets-add', 'POST', { name: 'أصل', warehouse_id: 2, value: -1 });
    assert.strictEqual(neg.status, 400);
    assert.strictEqual(neg.body.error, 'قيمة الأصل غير صحيحة');

    const badAcq = await call('assets-add', 'POST', { name: 'أصل', warehouse_id: 2, value: 100, acquisition: 'bogus' });
    assert.strictEqual(badAcq.status, 400);
    assert.strictEqual(badAcq.body.error, 'نوع الاقتناء غير صحيح');

    const safeBefore = d.prepare('SELECT COUNT(*) c FROM safe_transactions').get().c;
    const cap = await call('assets-add', 'POST', {
      name: 'ثلاجة', warehouse_id: 2, value: 500, quantity: 2, category: 'أجهزة', notes: 'ملاحظة', acquisition: 'capital',
    });
    assert.strictEqual(cap.status, 200);
    assert.strictEqual(cap.body.success, true);
    assert.strictEqual(cap.body.message, 'تم إضافة الأصل "ثلاجة" بنجاح');
    const asset = d.prepare('SELECT * FROM accessories WHERE id = ?').get(cap.body.id);
    assert.strictEqual(asset.warehouse_id, 2);
    assert.strictEqual(asset.name, 'ثلاجة');
    assert.strictEqual(asset.condition, 'جديد');
    assert.strictEqual(asset.purchase_price, 500);
    assert.strictEqual(asset.quantity, 2);
    assert.strictEqual(asset.status, 'أصل ثابت');
    assert.strictEqual(asset.category, 'أجهزة');
    assert.strictEqual(asset.notes, 'ملاحظة');
    const mv = d.prepare('SELECT * FROM accessory_movements WHERE accessory_id = ?').get(cap.body.id);
    assert.strictEqual(mv.type, 'adjustment');
    assert.strictEqual(mv.quantity, 2);
    assert.strictEqual(mv.quantity_before, 0);
    assert.strictEqual(mv.quantity_after, 2);
    assert.strictEqual(mv.unit_price, 500);
    assert.strictEqual(mv.total_price, 1000);
    assert.strictEqual(mv.reference_type, 'asset_acquisition');
    assert.strictEqual(mv.notes, 'اقتناء أصل (مساهمة رأس مال)');
    assert.strictEqual(mv.user_id, 1);
    assert.strictEqual(d.prepare('SELECT COUNT(*) c FROM safe_transactions').get().c, safeBefore);

    const poor = await call('assets-add', 'POST', { name: 'مكيف', warehouse_id: 2, value: 1500, acquisition: 'purchase', wallet_type: 'cash' });
    assert.strictEqual(poor.status, 400);
    assert.strictEqual(poor.body.error, 'رصيد الكاش غير كافٍ. الرصيد الحالي: 1070.00 ج.م');

    const badWallet = await call('assets-add', 'POST', { name: 'x', warehouse_id: 2, value: 10, acquisition: 'purchase', wallet_id: 999 });
    assert.strictEqual(badWallet.status, 404);
    assert.strictEqual(badWallet.body.error, 'المحفظة غير موجودة أو معطلة');

    const inactiveWallet = await call('assets-add', 'POST', { name: 'x', warehouse_id: 2, value: 10, acquisition: 'purchase', wallet_id: 4 });
    assert.strictEqual(inactiveWallet.status, 404);

    const buy = await call('assets-add', 'POST', { name: 'كرسي', warehouse_id: 2, value: 200, quantity: 1, acquisition: 'purchase', wallet_type: 'cash' });
    assert.strictEqual(buy.status, 200);
    const st = d.prepare("SELECT * FROM safe_transactions WHERE reference_type='asset_purchase' AND reference_id=?").get(buy.body.id);
    assert.ok(st);
    assert.strictEqual(st.type, 'withdrawal');
    assert.strictEqual(st.sub_type, 'asset_purchase');
    assert.strictEqual(st.amount, 200);
    assert.strictEqual(st.category, 'شراء أصل ثابت');
    assert.strictEqual(st.description, 'شراء أصل ثابت: كرسي');
    assert.strictEqual(st.payment_method, 'cash');
    assert.strictEqual(st.wallet_type, 'cash');
    assert.strictEqual(st.wallet_id, 1);
    assert.strictEqual(st.affects_capital, 0);
    assert.strictEqual(st.affects_profit, 0);
    assert.strictEqual(st.created_by, 'owner');
    const mv2 = d.prepare('SELECT notes FROM accessory_movements WHERE accessory_id = ?').get(buy.body.id);
    assert.strictEqual(mv2.notes, 'اقتناء أصل (شراء من الخزنة)');
    assert.ok(d.prepare("SELECT 1 FROM audit_log WHERE action='FIXED_ASSET_CREATED'").get());
  });
});

test('m14 — marketing-audience: توحيد الأرقام، الدمج، المصادر، والترتيب', async () => {
  await fresh(async ({ call }) => {
    const r = await call('marketing-audience');
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.body.ok, true);
    assert.strictEqual(r.body.total, 6);
    assert.strictEqual(r.body.skippedInvalid, 1);
    const byPhone = Object.fromEntries(r.body.customers.map((c) => [c.phone_e164, c]));

    const c9 = byPhone['201000000009'];
    assert.ok(c9);
    assert.strictEqual(c9.name, 'عميل ولاء', 'اسم العميل المسجَّل يتقدّم على اسم البيعة');
    assert.strictEqual(c9.registered, true);
    assert.deepStrictEqual([...c9.sources].sort(), ['client', 'sale']);
    assert.strictEqual(c9.last_sale_at, '2026-12-05 10:00:00');

    const c3 = byPhone['201000000003'];
    assert.strictEqual(c3.name, 'عميل إكسسوار');
    assert.strictEqual(c3.registered, false);
    assert.deepStrictEqual(c3.sources, ['accessory']);
    assert.strictEqual(c3.last_sale_at, '2026-12-01 11:00:00');

    const c4 = byPhone['201000000004'];
    assert.deepStrictEqual(c4.sources, ['repair']);
    assert.strictEqual(c4.last_repair_at, '2026-12-04 09:00:00');

    const c5 = byPhone['201000000005'];
    assert.deepStrictEqual(c5.sources, ['part']);
    assert.strictEqual(c5.last_sale_at, '2026-12-05 10:00:00');

    assert.ok(!byPhone['201000000010'], 'العميل الموقوف غير مشمول');
    assert.deepStrictEqual(r.body.customers.slice(2).map((c) => c.phone_e164), ['201000000004', '201000000002', '201000000003', '201000000001']);
  });
});

test('m15 — buy-device-from-customer: التحقق، تكرار IMEI، والشراء مع إنشاء عميل', async () => {
  await fresh(async ({ call, d }) => {
    const noName = await call('buy-device-from-customer', 'POST', {});
    assert.strictEqual(noName.status, 400);
    assert.strictEqual(noName.body.error, 'اسم الزبون مطلوب');

    const noType = await call('buy-device-from-customer', 'POST', { customer_name: 'ز' });
    assert.strictEqual(noType.status, 400);
    assert.strictEqual(noType.body.error, 'نوع الجهاز مطلوب');

    const noModel = await call('buy-device-from-customer', 'POST', { customer_name: 'ز', type: 'samsung' });
    assert.strictEqual(noModel.status, 400);
    assert.strictEqual(noModel.body.error, 'موديل الجهاز مطلوب');

    const noCost = await call('buy-device-from-customer', 'POST', { customer_name: 'ز', type: 'samsung', model: 'S21' });
    assert.strictEqual(noCost.status, 400);
    assert.strictEqual(noCost.body.error, 'سعر الشراء غير صحيح');

    const dupImei = await call('buy-device-from-customer', 'POST', { customer_name: 'ز', type: 'samsung', model: 'S21', purchase_cost: 100, imei: '333333333333333' });
    assert.strictEqual(dupImei.status, 409);
    assert.strictEqual(dupImei.body.error, 'IMEI موجود مسبقاً: 333333333333333 (A3)');

    const dupImei2 = await call('buy-device-from-customer', 'POST', { customer_name: 'ز', type: 'samsung', model: 'S21', purchase_cost: 100, imei2: '555555555555556' });
    assert.strictEqual(dupImei2.status, 409);
    assert.strictEqual(dupImei2.body.error, 'IMEI2 موجود مسبقاً: 555555555555556 (A5)');

    const ledgerBefore = d.prepare('SELECT COUNT(*) c FROM cash_ledger').get().c;
    const ok = await call('buy-device-from-customer', 'POST', {
      customer_name: 'زبون جديد', customer_phone: '01000000077', type: 'iphone', model: '13',
      imei: '222222222222229', storage: '128', color: 'أسود', condition: 'used', battery: '90',
      box: 'with_box', purchase_cost: 4000, payment_method: 'card', notes: 'حالة جيدة', save_as_client: true,
    });
    assert.strictEqual(ok.status, 200);
    assert.strictEqual(ok.body.success, true);
    assert.strictEqual(ok.body.short_code, '000001');
    assert.strictEqual(ok.body.attachment_id, null);
    assert.strictEqual(ok.body.clientCreated, true);
    assert.strictEqual(ok.body.message, 'تم شراء Apple 13 من زبون جديد بنجاح');

    const device = d.prepare('SELECT * FROM devices WHERE id = ?').get(ok.body.deviceId);
    assert.strictEqual(device.type, 'Apple');
    assert.strictEqual(device.model, '13');
    assert.strictEqual(device.source, 'customer_purchase');
    assert.strictEqual(device.status, 'in_stock');
    assert.strictEqual(device.notes, 'شراء من: زبون جديد. حالة جيدة');
    assert.strictEqual(device.battery_health, 90);
    assert.strictEqual(device.has_box, 1);
    assert.strictEqual(device.warehouse_id, 1);
    assert.strictEqual(device.short_code, '000001');
    assert.strictEqual(device.expected_price, 4800);

    const client = d.prepare('SELECT * FROM clients WHERE id = ?').get(ok.body.clientId);
    assert.strictEqual(client.name, 'زبون جديد');
    assert.strictEqual(client.phone, '01000000077');
    assert.strictEqual(client.notes, 'تم الإضافة من عملية شراء جهاز');

    const purchase = d.prepare('SELECT * FROM purchases WHERE id = ?').get(ok.body.purchase_id);
    assert.strictEqual(purchase.device_id, ok.body.deviceId);
    assert.strictEqual(purchase.source_type, 'customer');
    assert.strictEqual(purchase.party_name, 'زبون جديد');
    assert.strictEqual(purchase.party_phone, '01000000077');
    assert.strictEqual(purchase.client_id, ok.body.clientId);
    assert.strictEqual(purchase.total_cost, 4000);
    assert.strictEqual(purchase.paid_now, 4000);
    assert.strictEqual(purchase.payment_method, 'transfer');
    assert.strictEqual(purchase.purchase_type, 'customer');
    assert.strictEqual(purchase.notes, 'حالة جيدة');

    assert.strictEqual(d.prepare('SELECT COUNT(*) c FROM cash_ledger').get().c, ledgerBefore + 1);
    const cl = d.prepare("SELECT * FROM cash_ledger WHERE ref='pos_purchase' ORDER BY id DESC LIMIT 1").get();
    assert.strictEqual(cl.kind, 'out');
    assert.strictEqual(cl.amount, 4000);
    assert.strictEqual(cl.note, 'شراء Apple 13 من زبون جديد');
    assert.strictEqual(cl.wallet_type, 'mobile_wallet');
    assert.strictEqual(cl.wallet_id, null);
    assert.strictEqual(cl.user_id, 1);
    assert.strictEqual(cl.username, 'owner');
    assert.ok(d.prepare("SELECT 1 FROM audit_log WHERE action='CUSTOMER_DEVICE_PURCHASE'").get());

    // عميل موجود بنفس الاسم/الهاتف يُعاد استخدامه
    const second = await call('buy-device-from-customer', 'POST', {
      customer_name: 'زبون جديد', customer_phone: '01000000077', type: 'samsung', model: 'A10',
      purchase_cost: 500, payment_method: 'bank', save_as_client: true,
    });
    assert.strictEqual(second.status, 200);
    assert.strictEqual(second.body.clientId, ok.body.clientId);
    assert.strictEqual(second.body.short_code, '000002');
    const p2 = d.prepare('SELECT * FROM purchases WHERE id = ?').get(second.body.purchase_id);
    assert.strictEqual(p2.payment_method, 'transfer');
    const cl2 = d.prepare("SELECT * FROM cash_ledger WHERE ref='pos_purchase' ORDER BY id DESC LIMIT 1").get();
    assert.strictEqual(cl2.wallet_type, 'bank');
  });
});

test('m16 — trade-in-device: التحقق، الجهاز والتوريد بلا حركة خزنة', async () => {
  await fresh(async ({ call, d }) => {
    const noName = await call('trade-in-device', 'POST', {});
    assert.strictEqual(noName.status, 400);
    assert.strictEqual(noName.body.error, 'اسم الزبون مطلوب');

    const noModel = await call('trade-in-device', 'POST', { customer_name: 'ز', type: 'samsung' });
    assert.strictEqual(noModel.status, 400);
    assert.strictEqual(noModel.body.error, 'موديل الجهاز مطلوب');

    const noValue = await call('trade-in-device', 'POST', { customer_name: 'ز', type: 'samsung', model: 'S10' });
    assert.strictEqual(noValue.status, 400);
    assert.strictEqual(noValue.body.error, 'قيمة الاستبدال غير صحيحة');

    const ledgerBefore = d.prepare('SELECT COUNT(*) c FROM cash_ledger').get().c;
    const ok = await call('trade-in-device', 'POST', {
      customer_name: 'زبون استبدال', customer_phone: '01000000088', type: 'samsung', model: 'S10',
      imei: '121212121212121', storage: '64', color: 'أبيض', condition: 'used', battery: '85',
      tradein_value: 1500, related_sale_id: 3, notes: 'جهاز قديم',
    });
    assert.strictEqual(ok.status, 200);
    assert.strictEqual(ok.body.success, true);
    assert.strictEqual(ok.body.short_code, '000001');
    assert.strictEqual(ok.body.attachment_id, null);
    assert.strictEqual(ok.body.message, 'تم إضافة جهاز الاستبدال Samsung S10 بقيمة 1500 ج.م');

    const device = d.prepare('SELECT * FROM devices WHERE id = ?').get(ok.body.deviceId);
    assert.strictEqual(device.type, 'Samsung');
    assert.strictEqual(device.model, 'S10');
    assert.strictEqual(device.source, 'trade_in');
    assert.strictEqual(device.status, 'in_stock');
    assert.strictEqual(device.purchase_cost, 1500);
    assert.strictEqual(device.expected_price, 1800);
    assert.strictEqual(device.notes, 'استبدال من: زبون استبدال. جهاز قديم');
    assert.strictEqual(Number(device.battery_health), 85);
    assert.strictEqual(device.warehouse_id, 1);

    const purchase = d.prepare('SELECT * FROM purchases WHERE id = ?').get(ok.body.purchase_id);
    assert.strictEqual(purchase.device_id, ok.body.deviceId);
    assert.strictEqual(purchase.source_type, 'customer');
    assert.strictEqual(purchase.party_name, 'زبون استبدال');
    assert.strictEqual(purchase.total_cost, 1500);
    assert.strictEqual(purchase.paid_now, 0);
    assert.strictEqual(purchase.payment_method, 'cash');
    assert.strictEqual(purchase.purchase_type, 'trade_in');
    assert.strictEqual(purchase.notes, 'استبدال - فاتورة بيع #3. جهاز قديم');

    assert.strictEqual(d.prepare('SELECT COUNT(*) c FROM cash_ledger').get().c, ledgerBefore);
    assert.ok(d.prepare("SELECT 1 FROM audit_log WHERE action='TRADE_IN_DEVICE'").get());
  });
});
