'use strict';

/**
 * 🧾 عمليات المبيعات — مجموعة التكافؤ:
 *   GET  check-wallet-balance  (db.js:5112)
 *   GET  cash-in-shop          (db.js:19492)
 *   GET  return-lookup/:code   (db.js:8143)
 *   GET  invoice-by-code/:code (db.js:8192)
 *   POST invoice-seller        (db.js:7603)
 *   POST delete-sale           (db.js:9921)
 */

const test = require('node:test');
const assert = require('node:assert');

const { AppDatabase } = require('../src/db');
const { SliceBackend } = require('../src/backend/slice');
const { SettingsBackend } = require('../src/backend/settings');
const { SalesOpsBackend } = require('../src/backend/sales-ops');
const { ReportsOpsBackend } = require('../src/backend/reports-ops');
const { createViews } = require('../src/main/db-views');
const { createAuth } = require('../src/main/auth');
const { createElosDb } = require('../src/main/elos-db');
const { tempDir, dbPaths, cleanup } = require('./helpers');

async function fresh(fn) {
  const dir = tempDir('elos-salesops-');
  const { dbPath, metaPath } = dbPaths(dir);
  const app = new AppDatabase({ dbPath, metaPath });
  app.open();
  const d = app.db;

  d.prepare("INSERT INTO branches (id, code, name, is_hq, is_active) VALUES (1,'HQ','الرئيسية',1,1)").run();
  // صفّ مستخدم قديم (جداول المصادقة منفصلة) — مفاتيح user_id في الدفاتر تشاور عليه.
  d.prepare("INSERT INTO users (id, username, password_hash, role) VALUES (1, 'owner', 'x', 'admin')").run();
  d.prepare('INSERT OR IGNORE INTO sync_control (id, branch_id) VALUES (1, 1)').run();
  d.prepare("INSERT INTO settings (branch_id, key, value, category) VALUES (0,'currency','EGP','general')").run();
  d.prepare("INSERT INTO settings (branch_id, key, value, category) VALUES (0,'decimal_places','2','general')").run();

  const slice = new SliceBackend({ db: app });
  slice.provision();
  const settings = new SettingsBackend({ db: app });
  const views = createViews({ app });
  const salesOps = new SalesOpsBackend({ db: app, views });
  const reportsOps = new ReportsOpsBackend({ db: app, views });
  const auth = createAuth({ app });
  auth.provision();
  auth.createUser({ username: 'owner', password: 'owner-1234', role: 'admin' });
  auth.createUser({ username: 'cashier', password: 'cashier-1234', role: 'cashier' });

  d.prepare("INSERT INTO payment_wallets (id, name, type, is_default, is_active, branch_id) VALUES (1, 'الخزنة الرئيسية', 'cash', 1, 1, 1)").run();
  d.prepare("INSERT INTO payment_wallets (id, name, type, is_default, is_active, branch_id) VALUES (2, 'حساب بنكي - افتراضي', 'bank', 1, 1, 1)").run();
  d.prepare("INSERT INTO payment_wallets (id, name, type, is_default, is_active, branch_id) VALUES (3, 'محفظة إلكترونية - افتراضي', 'mobile_wallet', 1, 1, 1)").run();

  // موظفون بائعون
  const emp = d.prepare("INSERT INTO employees (id, name, sales_commission_pct, status, branch_id, hire_date) VALUES (?, ?, ?, ?, 1, '2026-01-01')");
  emp.run(1, 'بائع أول', 10, 'active');
  emp.run(2, 'بائع تاني', 5, 'active');
  emp.run(3, 'موظف موقوف', 10, 'inactive');

  // عميل ولاء
  d.prepare("INSERT INTO clients (id, name, phone, branch_id, is_active) VALUES (1, 'عميل ولاء', '01000000009', 1, 1)").run();

  // أجهزة ومبيعات
  const dev = d.prepare("INSERT INTO devices (id, type, model, imei1, short_code, purchase_cost, status, quantity, branch_id) VALUES (?, 'phone', ?, ?, ?, ?, ?, 1, 1)");
  dev.run(1, 'A1', '111111111111111', 'D1', 600, 'sold');
  dev.run(2, 'A2', '222222222222222', 'D2', 400, 'sold');
  dev.run(3, 'A3', '333333333333333', 'D3', 500, 'sold');
  dev.run(4, 'A4', '444444444444444', 'D4', 300, 'sold');
  dev.run(5, 'A5', '555555555555555', 'D5', 200, 'in_stock');

  const sale = d.prepare(`INSERT INTO sales (id, device_id, sell_price, discount, vat_amount, cost_at_sale, status, invoice_number, user_id, username, created_at, branch_id)
    VALUES (?, ?, ?, 0, 0, ?, ?, ?, 1, 'owner', ?, 1)`);
  sale.run(1, 1, 1000, 600, 'completed', 'SAL-000101', '2026-12-01 10:00:00');
  sale.run(2, 2, 500, 400, 'returned', 'SAL-000102', '2026-12-02 10:00:00');
  sale.run(3, 3, 900, 500, 'completed', 'SAL-000103', '2026-12-03 10:00:00');
  sale.run(4, 4, 800, 300, 'completed', 'SAL-000104', '2026-12-04 10:00:00');

  // إكسسوارات وحركاتها
  const acc = d.prepare('INSERT INTO accessories (id, name, barcode, short_code, sku, purchase_price, sale_price, quantity, branch_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1)');
  acc.run(1, 'كفر شفاف', 'ACC-BAR-1', 'AS1', 'ACC-SKU-1', 20, 60, 10);
  acc.run(2, 'شاحن', 'ACC-BAR-2', 'AS2', 'ACC-SKU-2', 30, 80, 5);
  const am = d.prepare(`INSERT INTO accessory_movements (id, accessory_id, type, quantity, quantity_before, quantity_after, total_price, vat_amount, cost_at_sale, returned_quantity, status, invoice_number, user_id, username, created_at, branch_id)
    VALUES (?, ?, 'sale', ?, 10, 8, ?, 0, ?, ?, ?, ?, 1, 'owner', ?, 1)`);
  am.run(1, 1, 2, 100, 20, 0, 'completed', 'SAL-000101', '2026-12-01 10:00:00');
  am.run(2, 2, 1, 80, 30, 1, 'returned', 'SAL-000102', '2026-12-02 10:00:00');
  am.run(3, 1, 1, 50, 20, 0, 'completed', 'ACC-000777', '2026-12-05 11:00:00');

  // قطع غيار وبيعها
  d.prepare("INSERT INTO repair_parts (id, name, barcode, sku, unit_cost, sell_price, qty, branch_id) VALUES (1, 'شاشة', 'RP-BAR-1', 'RP-SKU-1', 100, 200, 10, 1)").run();
  d.prepare(`INSERT INTO repair_parts_pos_sales (id, part_id, movement_id, quantity, total_price, cost_price, profit, returned_quantity, status, invoice_number, user_id, username, created_at, branch_id)
    VALUES (1, 1, NULL, 1, 150, 100, 50, 0, 'completed', 'SAL-000101', 1, 'owner', '2026-12-01 10:00:00', 1)`).run();

  // عمولات قائمة على SAL-000101 (ستُعكس وتُسجَّل من جديد)
  const sc = d.prepare(`INSERT INTO sales_commissions (id, employee_id, employee_name, user_id, invoice_number, sale_type, sale_id, profit_base, commission_pct, commission_amount, entry_type, status, created_at, branch_id)
    VALUES (?, 1, 'بائع أول', 1, 'SAL-000101', ?, ?, ?, 10, ?, 'commission', 'pending', '2026-12-01 10:00:00', 1)`);
  sc.run(1, 'device', 1, 400, 40);
  sc.run(2, 'accessory', 1, 60, 6);
  sc.run(3, 'repair_part', 1, 50, 5);

  // دفتر الدرج
  const cl = d.prepare(`INSERT INTO cash_ledger (id, kind, amount, ref, note, wallet_type, wallet_id, user_id, username, shift_id, branch_id, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'owner', ?, 1, ?)`);
  cl.run(1, 'in', 500, 'sale', 'فاتورة#1', 'cash', 1, 1, null, '2026-12-01 10:00:00');
  cl.run(2, 'out', 100, 'expense', 'مصروف', 'cash', 1, 1, null, '2026-12-01 11:00:00');
  cl.run(3, 'in', 300, 'sale', 'فاتورة#1', 'bank', 2, 1, null, '2026-12-01 12:00:00');
  cl.run(4, 'in', 50, 'sale', 'مبيعة تانية', 'cash', 1, 2, null, '2026-12-02 10:00:00');
  cl.run(5, 'in', 200, 'sale', 'فاتورة#3', 'cash', 1, 1, null, '2026-12-03 10:00:00');
  cl.run(6, 'out', 80, 'return', 'مرتجع فاتورة#3', 'cash', 1, 1, null, '2026-12-03 11:00:00');
  cl.run(7, 'out', 40, 'cancel', 'إلغاء فاتورة#3', 'cash', 1, 1, null, '2026-12-03 12:00:00');
  cl.run(8, 'out', 250, 'trade_in_refund', 'فرق استبدال فاتورة SAL-000104', 'cash', 1, 1, null, '2026-12-04 10:00:00');
  cl.run(9, 'out', 150, 'trade_in_refund', 'فرق استبدال فاتورة SAL-000104', 'cash', 1, 1, 7, '2026-12-04 11:00:00');

  // نقاط ولاء لبيعة 3
  d.prepare(`INSERT INTO loyalty_transactions (id, client_id, kind, points, ref_type, ref_id, note, user_id, username, created_at, branch_id)
    VALUES (1, 1, 'earn', 50, 'sale', '3', 'نقاط بيعة 3', 1, 'owner', '2026-12-03 10:00:00', 1)`).run();

  // خزنة افتتاحية
  d.prepare("INSERT INTO safe_transactions (type, amount, category, description, payment_method, wallet_type, wallet_id, affects_capital, affects_profit, created_at, branch_id) VALUES ('deposit', 1000, 'رصيد افتتاحي', 'رصيد افتتاحي', 'cash', 'cash', 1, 0, 0, '2026-01-01 00:00:00', 1)").run();

  const ctx = { app, slice, settings, views, salesOps, reportsOps, auth };
  const handle = createElosDb({ backend: () => ctx, counter: () => {} });
  const sid = auth.login({ username: 'owner', password: 'owner-1234' }).sessionId;
  const sidCashier = auth.login({ username: 'cashier', password: 'cashier-1234' }).sessionId;

  const call = async (route, method = 'GET', body = null, session = sid) => {
    const res = await handle({
      url: `elos-db://${route}`,
      method,
      text: async () => (body === null ? '' : JSON.stringify(body)),
      headers: new Map([['x-session-id', session]]),
    });
    return { status: res.status, body: await res.json() };
  };

  try {
    return await fn({ app, d, call, sidCashier });
  } finally {
    app.close();
    cleanup(dir);
  }
}

// ══════════════════════════════════════════════════════════════════

test('t-SOP-1 — check-wallet-balance: رصيد المحفظة بفرع الجهاز + فلتر المستخدم + النقص', async () => {
  await fresh(async ({ call }) => {
    const none = await call('check-wallet-balance');
    assert.strictEqual(none.status, 400);
    assert.strictEqual(none.body.error, 'wallet_id مطلوب');

    // محفظة 1: 500 + 50 + 200 − 100 − 80 − 40 − 250 − 150 = 130
    const w1 = await call('check-wallet-balance?wallet_id=1&amount=100');
    assert.strictEqual(w1.status, 200);
    assert.strictEqual(w1.body.walletId, 1);
    assert.strictEqual(w1.body.balance, 130);
    assert.strictEqual(w1.body.sufficient, true);
    assert.strictEqual(w1.body.shortfall, 0);

    const short = await call('check-wallet-balance?wallet_id=1&amount=200');
    assert.strictEqual(short.body.sufficient, false);
    assert.strictEqual(short.body.shortfall, 70);

    // محفظة 2 (بنك): 300
    const w2 = await call('check-wallet-balance?wallet_id=2&amount=300');
    assert.strictEqual(w2.body.balance, 300);
    assert.strictEqual(w2.body.sufficient, true);

    // فلتر المستخدم: مستخدم 2 له 50 فقط
    const u2 = await call('check-wallet-balance?wallet_id=1&user_id=2&amount=60');
    assert.strictEqual(u2.body.balance, 50);
    assert.strictEqual(u2.body.sufficient, false);
    assert.strictEqual(u2.body.shortfall, 10);

    // محفظة بلا حركات = صفر
    const w3 = await call('check-wallet-balance?wallet_id=3&amount=0');
    assert.strictEqual(w3.body.balance, 0);
    assert.strictEqual(w3.body.sufficient, true);
  });
});

test('t-SOP-2 — cash-in-shop: خزنة + درج (حركات cash_ledger بعد آخر تقفيلة)', async () => {
  await fresh(async ({ call, d }) => {
    const r = await call('cash-in-shop');
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.body.safe_balance, 1000);
    // الدرج: مجموع cash_ledger كله (لا تقفيلات) = 500+300+50+200−100−80−40−250−150 = 430
    assert.strictEqual(r.body.drawer_balance, 430);
    assert.strictEqual(r.body.total, 1430);
    assert.strictEqual(r.body.drawer_since, null);

    // تقفيلة شفت بتاريخ مستقبلي ⇒ الدرج يصفر (لا حركات بعدها)
    d.prepare("INSERT INTO shift_closings (shift_date, closed_at, branch_id) VALUES ('2999-01-01', '2999-01-01 00:00:00', 1)").run();
    const r2 = await call('cash-in-shop');
    assert.strictEqual(r2.body.drawer_balance, 0);
    assert.strictEqual(r2.body.total, 1000);
    assert.ok(r2.body.drawer_since);
  });
});

test('t-SOP-3 — return-lookup/:code: جهاز/إكسسوار/قطعة بالباركود وحالات الرفض', async () => {
  await fresh(async ({ call }) => {
    const dev = await call('return-lookup/111111111111111');
    assert.strictEqual(dev.status, 200);
    assert.deepStrictEqual(dev.body, { ok: true, found: true, invoice_number: 'SAL-000101', item_type: 'device', sale_id: 1, item_name: 'phone A1' });

    const ret = await call('return-lookup/222222222222222');
    assert.strictEqual(ret.body.found, false);
    assert.strictEqual(ret.body.reason, 'fully_returned');
    assert.strictEqual(ret.body.last_invoice_number, 'SAL-000102');

    const never = await call('return-lookup/555555555555555');
    assert.strictEqual(never.body.found, false);
    assert.strictEqual(never.body.reason, 'never_sold');

    const acc = await call('return-lookup/ACC-BAR-1');
    assert.strictEqual(acc.body.found, true);
    assert.strictEqual(acc.body.item_type, 'accessory');
    // آخر بيعة مفتوحة للإكسسوار 1 هي ACC-000777 (2026-12-05) — الترتيب بالأحدث
    assert.strictEqual(acc.body.invoice_number, 'ACC-000777');

    const accRet = await call('return-lookup/ACC-BAR-2');
    assert.strictEqual(accRet.body.reason, 'fully_returned');

    const part = await call('return-lookup/RP-BAR-1');
    assert.strictEqual(part.body.found, true);
    assert.strictEqual(part.body.item_type, 'repair_part');
    assert.strictEqual(part.body.sale_id, 1);

    const bySku = await call('return-lookup/RP-SKU-1');
    assert.strictEqual(bySku.body.found, true);

    const unknown = await call('return-lookup/NOPE-999');
    assert.strictEqual(unknown.body.found, false);
    assert.strictEqual(unknown.body.reason, 'not_found');
    assert.strictEqual(unknown.body.error, 'مفيش صنف بالكود NOPE-999');

    const empty = await call('return-lookup/%20');
    assert.strictEqual(empty.status, 400);
    assert.strictEqual(empty.body.error, 'الكود مطلوب');
  });
});

test('t-SOP-4 — invoice-by-code/:code: الرقم الكامل ← بلا فواصل ← أرقام أخيرة، والالتباس صريح', async () => {
  await fresh(async ({ call }) => {
    const exact = await call('invoice-by-code/SAL-000101');
    assert.deepStrictEqual(exact.body, { ok: true, invoice_number: 'SAL-000101' });

    const lower = await call('invoice-by-code/sal-000101');
    assert.deepStrictEqual(lower.body, { ok: true, invoice_number: 'SAL-000101' });

    const noDash = await call('invoice-by-code/SAL000101');
    assert.deepStrictEqual(noDash.body, { ok: true, invoice_number: 'SAL-000101' });

    const digits = await call('invoice-by-code/000101');
    assert.deepStrictEqual(digits.body, { ok: true, invoice_number: 'SAL-000101' });

    const short = await call('invoice-by-code/0101');
    assert.deepStrictEqual(short.body, { ok: true, invoice_number: 'SAL-000101' });

    // «777» يطابق SAL-000777 (لم نزرعها هنا) و ACC-000777 فقط ⇒ نتيجة واحدة
    const one = await call('invoice-by-code/777');
    assert.deepStrictEqual(one.body, { ok: true, invoice_number: 'ACC-000777' });

    const missing = await call('invoice-by-code/ZZZ-999');
    assert.strictEqual(missing.status, 404);
    assert.strictEqual(missing.body.error, 'مفيش فاتورة بالكود ZZZ-999');

    const empty = await call('invoice-by-code/%20');
    assert.strictEqual(empty.status, 400);
    assert.strictEqual(empty.body.error, 'الكود مطلوب');
  });
});

test('t-SOP-5 — invoice-seller: نقل البائع يعكس العمولة القديمة ويسجّل الجديدة للأسطر الحيّة فقط', async () => {
  await fresh(async ({ call, d, sidCashier }) => {
    const forbidden = await call('invoice-seller', 'POST', { invoice_number: 'SAL-000101', seller_employee_id: 2 }, sidCashier);
    assert.strictEqual(forbidden.status, 403);
    assert.strictEqual(forbidden.body.error, 'تغيير البائع للمدير بس');

    const noInv = await call('invoice-seller', 'POST', { seller_employee_id: 2 });
    assert.strictEqual(noInv.status, 400);
    assert.strictEqual(noInv.body.error, 'رقم الفاتورة مطلوب');

    const badSeller = await call('invoice-seller', 'POST', { invoice_number: 'SAL-000101', seller_employee_id: 'abc' });
    assert.strictEqual(badSeller.body.error, 'البائع غير صحيح');

    const inactive = await call('invoice-seller', 'POST', { invoice_number: 'SAL-000101', seller_employee_id: 3 });
    assert.strictEqual(inactive.body.error, 'البائع ده مش موظف نشط');

    const noSeller = await call('invoice-seller', 'POST', { invoice_number: 'SAL-000101' });
    assert.strictEqual(noSeller.body.error, 'اختار البائع');

    const unknown = await call('invoice-seller', 'POST', { invoice_number: 'SAL-999', seller_employee_id: 2 });
    assert.strictEqual(unknown.status, 404);
    assert.strictEqual(unknown.body.error, 'الفاتورة مش موجودة');

    // فاتورة SAL-000102 فيها جهاز مرتجع + إكسسوار مرتجع ⇒ عكس بلا تسجيل جديد
    const retOnly = await call('invoice-seller', 'POST', { invoice_number: 'SAL-000102', seller_employee_id: 2 });
    assert.strictEqual(retOnly.status, 200);
    assert.strictEqual(retOnly.body.rows, 2);
    const revOnly = d.prepare("SELECT COUNT(*) c FROM sales_commissions WHERE invoice_number='SAL-000102' AND entry_type='reversal'").get().c;
    const comOnly = d.prepare("SELECT COUNT(*) c FROM sales_commissions WHERE invoice_number='SAL-000102' AND entry_type='commission'").get().c;
    assert.strictEqual(revOnly, 0, 'لا عمولة أصلية على فاتورة مرتجعة');
    assert.strictEqual(comOnly, 0, 'لا عمولة جديدة على سطر مرتجع');

    const ok = await call('invoice-seller', 'POST', { invoice_number: 'SAL-000101', seller_employee_id: 2 });
    assert.strictEqual(ok.status, 200);
    assert.deepStrictEqual(ok.body, { ok: true, invoice_number: 'SAL-000101', seller_employee_id: 2, seller_name: 'بائع تاني', rows: 3 });

    // تحديث البائع على الأسطر الثلاثة
    const s1 = d.prepare('SELECT seller_employee_id, seller_employee_name FROM sales WHERE id = 1').get();
    assert.strictEqual(s1.seller_employee_id, 2);
    assert.strictEqual(s1.seller_employee_name, 'بائع تاني');
    assert.strictEqual(d.prepare('SELECT seller_employee_id FROM accessory_movements WHERE id = 1').get().seller_employee_id, 2);
    assert.strictEqual(d.prepare('SELECT seller_employee_id FROM repair_parts_pos_sales WHERE id = 1').get().seller_employee_id, 2);

    // عكس 3 عمولات أصلية + تسجيل 3 جديدة للبائع 2 بنسبة 5%
    const revs = d.prepare("SELECT sale_type, commission_amount, note FROM sales_commissions WHERE entry_type='reversal' AND original_commission_id IS NOT NULL ORDER BY original_commission_id").all();
    assert.strictEqual(revs.length, 3);
    assert.deepStrictEqual(revs.map((r) => r.commission_amount), [-40, -6, -5]);
    assert.ok(revs.every((r) => r.note === 'نقل العمولة — البائع اتغيّر لـبائع تاني'));

    const news = d.prepare("SELECT employee_id, sale_type, commission_amount, commission_pct FROM sales_commissions WHERE entry_type='commission' AND employee_id = 2 ORDER BY sale_type").all();
    assert.strictEqual(news.length, 3);
    // accessory: 60 × 5% = 3 · device: 400 × 5% = 20 · repair_part: 50 × 5% = 2.5
    const byType = Object.fromEntries(news.map((r) => [r.sale_type, r.commission_amount]));
    assert.strictEqual(byType.device, 20);
    assert.strictEqual(byType.accessory, 3);
    assert.strictEqual(byType.repair_part, 2.5);
  });
});

test('t-SOP-6 — delete-sale: إرجاع الجهاز + عكس الولاء + حذف قيود الدرج + عكس فرق الاستبدال + شواهد', async () => {
  await fresh(async ({ call, d }) => {
    const bad = await call('delete-sale', 'POST', { sale_id: 'abc' });
    assert.strictEqual(bad.status, 400);
    assert.strictEqual(bad.body.error, 'invalid_sale_id');

    const missing = await call('delete-sale', 'POST', { sale_id: 999 });
    assert.strictEqual(missing.status, 404);
    assert.strictEqual(missing.body.error, 'sale_not_found');

    // بيعة 3: جهاز + درج (sale/return/cancel) + نقاط ولاء
    const ok = await call('delete-sale', 'POST', { sale_id: 3 });
    assert.strictEqual(ok.status, 200);
    assert.deepStrictEqual(ok.body, { ok: true });

    assert.strictEqual(d.prepare('SELECT status FROM devices WHERE id = 3').get().status, 'in_stock');
    assert.strictEqual(d.prepare('SELECT COUNT(*) c FROM sales WHERE id = 3').get().c, 0);
    assert.strictEqual(d.prepare("SELECT COUNT(*) c FROM cash_ledger WHERE note LIKE '%فاتورة#3%'").get().c, 0, 'قيود الدرج الثلاثة اتمسحت');
    const rev = d.prepare("SELECT kind, points, note FROM loyalty_transactions WHERE kind='reverse'").all();
    assert.strictEqual(rev.length, 1);
    assert.strictEqual(rev[0].points, -50);
    assert.strictEqual(rev[0].note, 'عكس نقاط - حذف بيعة#3');

    // شواهد الحذف: 3 قيود درج + البيعة
    const tombs = d.prepare("SELECT table_name, local_id FROM pending_supabase_deletes WHERE table_name IN ('sync_sales','sync_cash_ledger') ORDER BY table_name, local_id").all();
    assert.deepStrictEqual(tombs.map((t) => `${t.table_name}:${t.local_id}`), ['sync_cash_ledger:5', 'sync_cash_ledger:6', 'sync_cash_ledger:7', 'sync_sales:3']);

    const again = await call('delete-sale', 'POST', { sale_id: 3 });
    assert.strictEqual(again.status, 404);

    // بيعة 4: فرق استبدال — صف بلا شفت يُحذف، وصف بشفت 7 يُعكس بصف «in»
    const tradeIn = await call('delete-sale', 'POST', { sale_id: 4 });
    assert.strictEqual(tradeIn.status, 200);
    assert.strictEqual(d.prepare('SELECT COUNT(*) c FROM cash_ledger WHERE id = 8').get().c, 0, 'صف فرق الاستبدال بلا شفت اتمسح');
    assert.strictEqual(d.prepare('SELECT COUNT(*) c FROM cash_ledger WHERE id = 9').get().c, 1, 'صف فرق الاستبدال المقفول عليه شفت باقٍ');
    const revRow = d.prepare("SELECT kind, amount, ref, note, wallet_type, wallet_id, user_id FROM cash_ledger WHERE ref = 'trade_in_refund_reversal'").get();
    assert.strictEqual(revRow.kind, 'in');
    assert.strictEqual(revRow.amount, 150);
    assert.strictEqual(revRow.note, 'إلغاء فرق استبدال - حذف بيعة SAL-000104');
    assert.strictEqual(revRow.wallet_type, 'cash');
    assert.strictEqual(revRow.wallet_id, 1);
    assert.strictEqual(revRow.user_id, 1);

    // التدقيق: الأصل يسجّل SALE_DELETED بلا مستخدم
    const audits = d.prepare("SELECT action, details, user_id FROM audit_log WHERE action = 'SALE_DELETED' ORDER BY id").all();
    assert.strictEqual(audits.length, 2);
    assert.strictEqual(audits[0].user_id, null);
    const d0 = JSON.parse(audits[0].details);
    assert.strictEqual(d0.sale_id, 3);
    assert.strictEqual(d0.trade_in_refund_reversed, 0);
    const d1 = JSON.parse(audits[1].details);
    assert.strictEqual(d1.sale_id, 4);
    assert.strictEqual(d1.trade_in_refund_reversed, 400);
  });
});

test('t-SOP-7 — technician-commissions: الفلاتر والمجاميع (الصافي يستثني المعكوس ويضمّن القيود العكسية)', async () => {
  await fresh(async ({ call, d }) => {
    const tc = d.prepare(`INSERT INTO technician_commissions (id, employee_id, employee_name, ticket_no, commission_amount, entry_type, status, created_at, branch_id, applied_salary_id)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?)`);
    tc.run(1, 1, 'فني أول', 'T-1', 50, 'commission', 'pending', '2026-12-01 10:00:00', null);
    tc.run(2, 1, 'فني أول', 'T-2', 30, 'commission', 'pending', '2026-12-05 10:00:00', null);
    tc.run(3, 1, 'فني أول', 'T-3', -20, 'reversal', 'pending', '2026-12-06 10:00:00', null);
    tc.run(4, 2, 'فني تاني', 'T-4', 40, 'commission', 'reversed', '2026-12-02 10:00:00', null);
    tc.run(5, 1, 'فني أول', 'T-5', 100, 'target_reward', 'pending', '2026-12-07 10:00:00', 7);
    tc.run(6, 1, 'فني أول', 'T-6', 25, 'commission', 'pending', '2026-11-20 10:00:00', null);

    const all = await call('technician-commissions');
    assert.strictEqual(all.status, 200);
    assert.strictEqual(all.body.commissions.length, 6);
    assert.strictEqual(all.body.commissions[0].id, 5, 'الأحدث أولًا');
    assert.strictEqual(all.body.totalAmount, 185);
    assert.strictEqual(all.body.totalTickets, 3, 'commission فقط وغير المعكوس');

    const emp1 = await call('technician-commissions?employee_id=1');
    assert.strictEqual(emp1.body.commissions.length, 5);
    assert.strictEqual(emp1.body.totalAmount, 185);
    assert.strictEqual(emp1.body.totalTickets, 3);

    const emp2 = await call('technician-commissions?employee_id=2');
    assert.strictEqual(emp2.body.commissions.length, 1);
    assert.strictEqual(emp2.body.totalAmount, 0);
    assert.strictEqual(emp2.body.totalTickets, 0);

    const month = await call('technician-commissions?month=2026-11');
    assert.strictEqual(month.body.commissions.length, 1);
    assert.strictEqual(month.body.totalAmount, 25);
    assert.strictEqual(month.body.totalTickets, 1);

    const monthTo = await call('technician-commissions?month_to=2026-11');
    assert.strictEqual(monthTo.body.commissions.length, 1);

    const dateTo = await call('technician-commissions?date_to=2026-12-05');
    assert.strictEqual(dateTo.body.commissions.length, 4);
    assert.strictEqual(dateTo.body.totalAmount, 105);
    assert.strictEqual(dateTo.body.totalTickets, 3);

    const pending = await call('technician-commissions?status=pending');
    assert.strictEqual(pending.body.commissions.length, 5);
    assert.strictEqual(pending.body.totalAmount, 185);
    assert.strictEqual(pending.body.totalTickets, 3);

    const available = await call('technician-commissions?available=1');
    assert.strictEqual(available.body.commissions.length, 5);
    assert.strictEqual(available.body.totalAmount, 85);
    assert.strictEqual(available.body.totalTickets, 3);
  });
});

test('t-SOP-8 — sales-commissions: صنف كل صف (جهاز/إكسسوار/قطعة) + الفلاتر + الصافي', async () => {
  await fresh(async ({ call, d }) => {
    // القيود العكسية سالبة، وصف محجوز لراتب (applied_salary_id) لفحص available=1
    const sc = d.prepare(`INSERT INTO sales_commissions (id, employee_id, employee_name, user_id, invoice_number, sale_type, sale_id, profit_base, commission_pct, commission_amount, entry_type, original_commission_id, status, applied_salary_id, created_at, branch_id)
      VALUES (?, ?, ?, 1, ?, ?, ?, 0, 0, ?, ?, ?, 'pending', ?, ?, 1)`);
    sc.run(4, 1, 'بائع أول', 'SAL-000101', 'device', 1, -10, 'reversal', 1, null, '2026-12-02 10:00:00');
    sc.run(5, 2, 'بائع تاني', 'SAL-000102', 'device', 2, 5, 'commission', null, 7, '2026-12-10 10:00:00');

    const all = await call('sales-commissions');
    assert.strictEqual(all.status, 200);
    assert.strictEqual(all.body.commissions.length, 5);
    assert.strictEqual(all.body.totalAmount, 46); // 40+6+5-10+5
    assert.strictEqual(all.body.totalSales, 4, 'غير القيود العكسية');

    const byId = Object.fromEntries(all.body.commissions.map((c) => [c.id, c]));
    assert.strictEqual(byId[1].item_name, 'phone - A1');
    assert.strictEqual(byId[1].item_code, '111111111111111');
    assert.strictEqual(byId[1].item_qty, 1);
    assert.strictEqual(byId[1].item_sale_price, 1000);
    assert.strictEqual(byId[2].item_name, 'كفر شفاف');
    assert.strictEqual(byId[2].item_code, 'ACC-BAR-1');
    assert.strictEqual(byId[2].item_qty, 2);
    assert.strictEqual(byId[2].item_sale_price, 100);
    assert.strictEqual(byId[3].item_name, 'شاشة');
    assert.strictEqual(byId[3].item_code, 'RP-BAR-1');
    assert.strictEqual(byId[3].item_qty, 1);
    assert.strictEqual(byId[3].item_sale_price, 150);
    // صف العكس يشيل نفس صنف البيعة
    assert.strictEqual(byId[4].item_name, 'phone - A1');
    assert.strictEqual(byId[5].item_name, 'phone - A2');
    assert.strictEqual(byId[5].item_code, '222222222222222');
    assert.strictEqual(byId[5].item_sale_price, 500);

    const emp2 = await call('sales-commissions?employee_id=2');
    assert.strictEqual(emp2.body.commissions.length, 1);
    assert.strictEqual(emp2.body.totalAmount, 5);
    assert.strictEqual(emp2.body.totalSales, 1);

    const nov = await call('sales-commissions?month=2026-11');
    assert.strictEqual(nov.body.commissions.length, 0);
    assert.strictEqual(nov.body.totalAmount, 0);
    assert.strictEqual(nov.body.totalSales, 0);

    const dateTo = await call('sales-commissions?date_to=2026-12-01');
    assert.strictEqual(dateTo.body.commissions.length, 3);
    assert.strictEqual(dateTo.body.totalAmount, 51);
    assert.strictEqual(dateTo.body.totalSales, 3);

    const available = await call('sales-commissions?available=1');
    assert.strictEqual(available.body.commissions.length, 4);
    assert.strictEqual(available.body.totalAmount, 41);
    assert.strictEqual(available.body.totalSales, 3);
  });
});

test('t-SOP-9 — reports-pricing-margin: تجزئة/جملة بالنوع بنفس شظايا stats (صافي المرتجع الجزئي)', async () => {
  await fresh(async ({ call, d }) => {
    // جهاز 6 + بيعة جملة (رسوم + خصم + ضريبة)
    d.prepare("INSERT INTO devices (id, type, model, imei1, short_code, purchase_cost, status, quantity, branch_id) VALUES (6, 'phone', 'A6', '666666666666666', 'D6', 200, 'sold', 1, 1)").run();
    d.prepare(`INSERT INTO sales (id, device_id, sell_price, discount, extra_fees, vat_amount, cost_at_sale, status, invoice_number, user_id, username, created_at, branch_id, is_wholesale)
      VALUES (6, 6, 600, 50, 20, 30, 200, 'completed', 'SAL-000106', 1, 'owner', '2026-12-06 10:00:00', 1, 1)`).run();
    // إكسسوار جملة مرتجع جزئيًا (1 من 4) + ضريبة
    d.prepare(`INSERT INTO accessory_movements (id, accessory_id, type, quantity, quantity_before, quantity_after, total_price, vat_amount, cost_at_sale, returned_quantity, status, is_wholesale, created_at, branch_id)
      VALUES (4, 1, 'sale', 4, 10, 6, 200, 10, 25, 1, 'completed', 1, '2026-12-06 10:00:00', 1)`).run();
    // قطعة غيار مرتجع جزئيًا (1 من 2) + ضريبة
    d.prepare(`INSERT INTO repair_parts_pos_sales (id, part_id, movement_id, quantity, total_price, vat_amount, cost_price, profit, returned_quantity, status, is_wholesale, invoice_number, user_id, username, created_at, branch_id)
      VALUES (2, 1, NULL, 2, 300, 10, 90, 120, 1, 'completed', 0, 'SAL-000106', 1, 'owner', '2026-12-06 10:00:00', 1)`).run();

    const all = await call('reports-pricing-margin');
    assert.strictEqual(all.status, 200);
    assert.strictEqual(all.body.from, '1970-01-01');
    assert.strictEqual(all.body.to, '2999-12-31');

    // أجهزة تجزئة: 1000+900+800 إيراد، 600+500+300 تكلفة، 3 بيعات (المرتجع مستبعد)
    assert.deepStrictEqual(all.body.byType.devices.retail, { revenue: 2700, cost: 1400, profit: 1300, count: 3 });
    // أجهزة جملة: 600−50+20−30 = 540 إيراد، 200 تكلفة
    assert.deepStrictEqual(all.body.byType.devices.wholesale, { revenue: 540, cost: 200, profit: 340, count: 1 });
    // إكسسوار تجزئة: am1 (100−40) + am3 (50−20) — المرتجع الكامل am2 صفر
    assert.deepStrictEqual(all.body.byType.accessories.retail, { revenue: 150, cost: 60, profit: 90, count: 2 });
    // إكسسوار جملة: (200−10)×0.75 = 142.5 إيراد، 25×4×0.75 = 75 تكلفة
    assert.deepStrictEqual(all.body.byType.accessories.wholesale, { revenue: 142.5, cost: 75, profit: 67.5, count: 1 });
    // قطع غيار تجزئة: rps1 (150−100) + rps2 (300−10)×0.5=145 إيراد، 90×2×0.5=90 تكلفة
    assert.deepStrictEqual(all.body.byType.repair_parts.retail, { revenue: 295, cost: 190, profit: 105, count: 2 });
    assert.deepStrictEqual(all.body.byType.repair_parts.wholesale, { revenue: 0, cost: 0, profit: 0, count: 0 });
    // الإجماليات: الربح = الإيراد − التكلفة
    assert.deepStrictEqual(all.body.totals.retail, { revenue: 3145, cost: 1650, profit: 1495, count: 7 });
    assert.deepStrictEqual(all.body.totals.wholesale, { revenue: 682.5, cost: 275, profit: 407.5, count: 2 });

    // نطاق يوم 2026-12-06 فقط
    const oneDay = await call('reports-pricing-margin?from=2026-12-06&to=2026-12-06');
    assert.deepStrictEqual(oneDay.body.byType.devices.retail, { revenue: 0, cost: 0, profit: 0, count: 0 });
    assert.deepStrictEqual(oneDay.body.byType.devices.wholesale, { revenue: 540, cost: 200, profit: 340, count: 1 });
    assert.deepStrictEqual(oneDay.body.byType.accessories.wholesale, { revenue: 142.5, cost: 75, profit: 67.5, count: 1 });
    assert.deepStrictEqual(oneDay.body.byType.repair_parts.retail, { revenue: 145, cost: 90, profit: 55, count: 1 });
    assert.deepStrictEqual(oneDay.body.totals.retail, { revenue: 145, cost: 90, profit: 55, count: 1 });
    assert.deepStrictEqual(oneDay.body.totals.wholesale, { revenue: 682.5, cost: 275, profit: 407.5, count: 2 });

    // تواريخ غير صالحة ⇒ الافتراضي (نفس نتيجة الكل)
    const bad = await call('reports-pricing-margin?from=12-01-2026&to=xx');
    assert.strictEqual(bad.body.from, '1970-01-01');
    assert.strictEqual(bad.body.to, '2999-12-31');
    assert.deepStrictEqual(bad.body.totals.retail, all.body.totals.retail);

    // نطاق فارغ
    const empty = await call('reports-pricing-margin?from=2030-01-01&to=2030-12-31');
    assert.deepStrictEqual(empty.body.totals.retail, { revenue: 0, cost: 0, profit: 0, count: 0 });
    assert.deepStrictEqual(empty.body.totals.wholesale, { revenue: 0, cost: 0, profit: 0, count: 0 });
  });
});

test('t-SOP-10 — item-purchases-stats: توريد سريع + فواتير + مرتجعات + تفكيك المورد', async () => {
  await fresh(async ({ call, d }) => {
    const M = new Date().toISOString().slice(0, 7);
    const at = (day, hm = '09:00:00') => `${M}-${day} ${hm}`;

    d.prepare("INSERT INTO suppliers (id, name, balance, is_active, branch_id) VALUES (1, 'مورد أول', 0, 1, 1)").run();
    d.prepare("INSERT INTO suppliers (id, name, balance, is_active, branch_id) VALUES (2, 'مورد تاني', 0, 1, 1)").run();

    // إكسسوار: توريد سريع (1) + حركة فاتورة مستبعدة (2) + مرتجع توريد (3)
    const am = d.prepare(`INSERT INTO accessory_movements (id, accessory_id, type, quantity, quantity_before, quantity_after, unit_price, total_price, supplier_id, reference_type, created_at, branch_id)
      VALUES (?, ?, ?, ?, 0, 0, ?, ?, ?, ?, ?, 1)`);
    am.run(10, 1, 'purchase', 10, 18, 180, 1, null, at('02'));
    am.run(11, 2, 'purchase', 5, 25, 125, 2, 'invoice', at('03'));
    am.run(12, 1, 'return', 2, 18, 36, 1, 'purchase_return', at('04'));

    // قطع غيار: وارد سريع (1) + وارد بملاحظة «فاتورة توريد» (2 — مستبعد) + مورد 2 (3) + مرتجع (4)
    const rpm = d.prepare(`INSERT INTO repair_parts_movements (id, part_id, type, qty, unit_cost, note, created_at, reference_type, supplier_id, branch_id)
      VALUES (?, 1, ?, ?, ?, ?, ?, ?, ?, 1)`);
    rpm.run(10, 'in', 5, 80, 'توريد سريع', at('02'), null, 1);
    rpm.run(11, 'in', 3, 70, 'فاتورة توريد 55', at('03'), null, 1);
    rpm.run(12, 'in', 2, 90, 'توريد سريع', at('04'), null, 2);
    rpm.run(13, 'out', -1, 80, 'مرتجع', at('05'), 'invoice_return', 1);

    // فواتير: PINV-1 (إكسسوار + قطعة) · PINV-2 (إكسسوار فقط) · PINV-3 (ملغاة)
    const pi = d.prepare(`INSERT INTO purchase_invoices (id, invoice_number, supplier_id, invoice_date, total_amount, status, created_at, branch_id)
      VALUES (?, ?, ?, ?, ?, ?, ?, 1)`);
    pi.run(10, 'PINV-1', 1, `${M}-03`, 900, 'confirmed', at('03', '10:00:00'));
    pi.run(11, 'PINV-2', 2, `${M}-04`, 400, 'confirmed', at('04', '10:00:00'));
    pi.run(12, 'PINV-3', 1, `${M}-05`, 300, 'cancelled', at('05', '10:00:00'));
    const pii = d.prepare(`INSERT INTO purchase_invoice_items (id, invoice_id, accessory_id, part_id, quantity, unit_price, total_price, branch_id)
      VALUES (?, ?, ?, ?, ?, ?, ?, 1)`);
    pii.run(10, 10, 1, null, 10, 50, 500);
    pii.run(11, 10, null, 1, 5, 80, 400);
    pii.run(12, 11, 2, null, 5, 80, 400);
    pii.run(13, 12, 1, null, 3, 100, 300);

    // إكسسوارات (الافتراضي): سريع 180 + فاتورة PINV-2 400 · مرتجع 36
    const acc = await call('item-purchases-stats');
    assert.strictEqual(acc.status, 200);
    assert.deepStrictEqual(acc.body, {
      type: 'accessories',
      from: '1970-01-01', to: '2999-12-31',
      count: 2, quick_count: 1, invoices_count: 1,
      cost: 580, month_cost: 580,
      returns_count: 1, returns_value: 36,
      by_supplier: [
        { name: 'مورد تاني', count: 1, invoices: 1, cost: 400 },
        { name: 'مورد أول', count: 1, invoices: 0, cost: 180 },
      ],
    });

    // قطع الغيار: سريع 400+180 + فاتورة PINV-1 900 · مرتجع 80
    const parts = await call('item-purchases-stats?type=repair_parts');
    assert.strictEqual(parts.body.type, 'repair_parts');
    assert.strictEqual(parts.body.count, 3);
    assert.strictEqual(parts.body.quick_count, 2);
    assert.strictEqual(parts.body.invoices_count, 1);
    assert.strictEqual(parts.body.cost, 1480);
    assert.strictEqual(parts.body.month_cost, 1480);
    assert.strictEqual(parts.body.returns_count, 1);
    assert.strictEqual(parts.body.returns_value, 80);
    assert.deepStrictEqual(parts.body.by_supplier, [
      { name: 'مورد أول', count: 2, invoices: 1, cost: 1300 },
      { name: 'مورد تاني', count: 1, invoices: 0, cost: 180 },
    ]);

    // فلتر المورد: المرتجع لا يُفلتر (نفس الأصل)
    const accSup1 = await call('item-purchases-stats?supplier_id=1');
    assert.strictEqual(accSup1.body.count, 1);
    assert.strictEqual(accSup1.body.cost, 180);
    assert.strictEqual(accSup1.body.returns_count, 1);
    assert.strictEqual(accSup1.body.returns_value, 36);
    assert.deepStrictEqual(accSup1.body.by_supplier, [{ name: 'مورد أول', count: 1, invoices: 0, cost: 180 }]);

    const partsSup1 = await call('item-purchases-stats?type=repair_parts&supplier_id=1');
    assert.strictEqual(partsSup1.body.count, 2);
    assert.strictEqual(partsSup1.body.cost, 1300);
    assert.deepStrictEqual(partsSup1.body.by_supplier, [{ name: 'مورد أول', count: 2, invoices: 1, cost: 1300 }]);

    const partsSup2 = await call('item-purchases-stats?type=repair_parts&supplier_id=2');
    assert.strictEqual(partsSup2.body.count, 1);
    assert.strictEqual(partsSup2.body.cost, 180);

    // نطاق تاريخ
    const range = await call(`item-purchases-stats?from=${M}-03&to=${M}-04`);
    assert.strictEqual(range.body.count, 1);
    assert.strictEqual(range.body.quick_count, 0);
    assert.strictEqual(range.body.invoices_count, 1);
    assert.strictEqual(range.body.cost, 400);
    assert.strictEqual(range.body.returns_count, 1);

    // نوع غير معروف ⇒ إكسسوارات (نفس الأصل)
    const other = await call('item-purchases-stats?type=devices');
    assert.strictEqual(other.body.type, 'accessories');
    assert.strictEqual(other.body.count, 2);

    // نطاق فارغ
    const empty = await call('item-purchases-stats?from=2030-01-01&to=2030-12-31');
    assert.strictEqual(empty.body.count, 0);
    assert.strictEqual(empty.body.cost, 0);
    assert.deepStrictEqual(empty.body.by_supplier, []);
  });
});
