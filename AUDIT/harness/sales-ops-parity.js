'use strict';
/**
 * Parity check for the sales-ops batch:
 *   GET  check-wallet-balance   db.js:5112
 *   GET  cash-in-shop           db.js:19492
 *   GET  return-lookup/:code    db.js:8143
 *   GET  invoice-by-code/:code  db.js:8192
 *   POST invoice-seller         db.js:7603
 *   POST delete-sale            db.js:9921
 *
 * Same requests to the reference (`D:/elos-full/db.js`) and to the rebuilt
 * dispatcher, then the same rows.
 */
const fs = require('fs');
const path = require('path');
const ref = require('./lib/boot-ref');
const rebuilt = require('./lib/boot-new');

const OUT = path.join(__dirname, '..', 'evidence', 'scenarios');
fs.mkdirSync(OUT, { recursive: true });

let refSys;
let newSys;

function seed(sys) {
  const db = sys === 'ref' ? refSys.ctx.db : newSys.ctx.app.db;

  // ── users (ref seeds admin id 1; rebuilt keeps auth_users separately) ──
  if (!db.prepare('SELECT id FROM users WHERE id = 1').get()) {
    db.prepare("INSERT INTO users (id, username, password_hash, role) VALUES (1, 'admin', 'x', 'admin')").run();
  }

  // ── wallets (upsert; ref seeds 3 defaults) ──
  const upW = db.prepare(`INSERT INTO payment_wallets (id, name, type, is_default, is_active, branch_id) VALUES (?, ?, ?, ?, 1, 1)
    ON CONFLICT(id) DO UPDATE SET name = excluded.name, type = excluded.type, is_default = excluded.is_default, is_active = 1, branch_id = 1`);
  upW.run(1, 'الخزنة الرئيسية', 'cash', 1);
  upW.run(2, 'حساب بنكي - افتراضي', 'bank', 1);
  upW.run(3, 'محفظة إلكترونية - افتراضي', 'mobile_wallet', 1);

  // ── employees ──
  db.prepare('DELETE FROM sales_commissions').run();
  const emp = db.prepare("INSERT INTO employees (id, name, sales_commission_pct, status, branch_id, hire_date) VALUES (?, ?, ?, ?, 1, '2026-01-01')");
  emp.run(1, 'بائع أول', 10, 'active');
  emp.run(2, 'بائع تاني', 5, 'active');
  emp.run(3, 'موظف موقوف', 10, 'inactive');

  // ── clients ──
  db.prepare('DELETE FROM loyalty_transactions').run();
  db.prepare("DELETE FROM clients WHERE id = 1").run();
  db.prepare("INSERT INTO clients (id, name, phone, branch_id, is_active) VALUES (1, 'عميل ولاء', '01000000009', 1, 1)").run();

  // ── devices ──
  db.prepare('DELETE FROM sales').run();
  db.prepare('DELETE FROM devices').run();
  const dev = db.prepare(`INSERT INTO devices (id, type, model, imei1, short_code, purchase_cost, status, quantity, branch_id) VALUES (?, 'phone', ?, ?, ?, ?, ?, 1, 1)`);
  dev.run(1, 'A1', '111111111111111', 'D1', 600, 'sold');
  dev.run(2, 'A2', '222222222222222', 'D2', 400, 'sold');
  dev.run(3, 'A3', '333333333333333', 'D3', 500, 'sold');
  dev.run(4, 'A4', '444444444444444', 'D4', 300, 'sold');
  dev.run(5, 'A5', '555555555555555', 'D5', 200, 'in_stock');
  dev.run(6, 'A6', '666666666666666', 'D6', 200, 'sold');

  // ── sales ──
  const sale = db.prepare(`INSERT INTO sales (id, device_id, sell_price, discount, vat_amount, cost_at_sale, status, invoice_number, user_id, username, created_at, branch_id)
    VALUES (?, ?, ?, 0, 0, ?, ?, ?, 1, 'admin', ?, 1)`);
  sale.run(1, 1, 1000, 600, 'completed', 'SAL-000101', '2026-12-01 10:00:00');
  sale.run(2, 2, 500, 400, 'returned', 'SAL-000102', '2026-12-02 10:00:00');
  sale.run(3, 3, 900, 500, 'completed', 'SAL-000103', '2026-12-03 10:00:00');
  sale.run(4, 4, 800, 300, 'completed', 'SAL-000104', '2026-12-04 10:00:00');
  sale.run(5, 5, 700, 200, 'completed', 'SAL-000777', '2026-12-05 10:00:00');
  db.prepare(`INSERT INTO sales (id, device_id, sell_price, discount, extra_fees, vat_amount, cost_at_sale, status, invoice_number, user_id, username, created_at, branch_id, is_wholesale)
    VALUES (6, 6, 600, 50, 20, 30, 200, 'completed', 'SAL-000106', 1, 'admin', '2026-12-06 10:00:00', 1, 1)`).run();

  // ── suppliers (قبل حركات التوريد: مفاتيح أجنبية) ──
  db.prepare('DELETE FROM suppliers').run();
  db.prepare("INSERT INTO suppliers (id, name, balance, is_active, branch_id) VALUES (1, 'مورد أول', 0, 1, 1)").run();
  db.prepare("INSERT INTO suppliers (id, name, balance, is_active, branch_id) VALUES (2, 'مورد تاني', 0, 1, 1)").run();

  // ── accessories + movements ──
  db.prepare('DELETE FROM accessory_movements').run();
  db.prepare('DELETE FROM accessories').run();
  const acc = db.prepare('INSERT INTO accessories (id, name, barcode, short_code, sku, purchase_price, sale_price, quantity, branch_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1)');
  acc.run(1, 'كفر شفاف', 'ACC-BAR-1', 'AS1', 'ACC-SKU-1', 20, 60, 10);
  acc.run(2, 'شاحن', 'ACC-BAR-2', 'AS2', 'ACC-SKU-2', 30, 80, 5);
  const am = db.prepare(`INSERT INTO accessory_movements (id, accessory_id, type, quantity, quantity_before, quantity_after, total_price, vat_amount, cost_at_sale, returned_quantity, status, invoice_number, user_id, username, created_at, branch_id)
    VALUES (?, ?, 'sale', ?, 10, 8, ?, 0, ?, ?, ?, ?, 1, 'admin', ?, 1)`);
  am.run(1, 1, 2, 100, 20, 0, 'completed', 'SAL-000101', '2026-12-01 10:00:00');
  am.run(2, 2, 1, 80, 30, 1, 'returned', 'SAL-000102', '2026-12-02 10:00:00');
  am.run(3, 1, 1, 50, 20, 0, 'completed', 'ACC-000777', '2026-12-05 11:00:00');
  db.prepare(`INSERT INTO accessory_movements (id, accessory_id, type, quantity, quantity_before, quantity_after, total_price, vat_amount, cost_at_sale, returned_quantity, status, is_wholesale, created_at, branch_id)
    VALUES (4, 1, 'sale', 4, 10, 6, 200, 10, 25, 1, 'completed', 1, '2026-12-06 10:00:00', 1)`).run();
  // purchase / return movements (item-purchases-stats)
  db.prepare(`INSERT INTO accessory_movements (id, accessory_id, type, quantity, quantity_before, quantity_after, unit_price, total_price, supplier_id, reference_type, created_at, branch_id)
    VALUES (5, 1, 'purchase', 10, 0, 10, 18, 180, 1, NULL, '2026-12-02 09:00:00', 1)`).run();
  db.prepare(`INSERT INTO accessory_movements (id, accessory_id, type, quantity, quantity_before, quantity_after, unit_price, total_price, supplier_id, reference_type, created_at, branch_id)
    VALUES (6, 2, 'purchase', 5, 0, 5, 25, 125, 2, 'invoice', '2026-12-03 09:00:00', 1)`).run();
  db.prepare(`INSERT INTO accessory_movements (id, accessory_id, type, quantity, quantity_before, quantity_after, unit_price, total_price, supplier_id, reference_type, created_at, branch_id)
    VALUES (7, 1, 'return', 2, 10, 8, 18, 36, 1, 'purchase_return', '2026-12-04 09:00:00', 1)`).run();

  // ── repair parts + pos sales ──
  db.prepare('DELETE FROM repair_parts_pos_sales').run();
  db.prepare('DELETE FROM repair_parts').run();
  db.prepare("INSERT INTO repair_parts (id, name, barcode, sku, unit_cost, sell_price, qty, branch_id) VALUES (1, 'شاشة', 'RP-BAR-1', 'RP-SKU-1', 100, 200, 10, 1)").run();
  db.prepare(`INSERT INTO repair_parts_pos_sales (id, part_id, movement_id, quantity, total_price, cost_price, profit, returned_quantity, status, invoice_number, user_id, username, created_at, branch_id)
    VALUES (1, 1, NULL, 1, 150, 100, 50, 0, 'completed', 'SAL-000101', 1, 'admin', '2026-12-01 10:00:00', 1)`).run();

  db.prepare(`INSERT INTO repair_parts_pos_sales (id, part_id, movement_id, quantity, total_price, vat_amount, cost_price, profit, returned_quantity, status, is_wholesale, invoice_number, user_id, username, created_at, branch_id)
    VALUES (2, 1, NULL, 2, 300, 10, 90, 120, 1, 'completed', 0, 'SAL-000106', 1, 'admin', '2026-12-06 10:00:00', 1)`).run();

  // ── suppliers + purchase movements/invoices (item-purchases-stats) ──
  db.prepare('DELETE FROM purchase_invoice_items').run();
  db.prepare('DELETE FROM purchase_invoices').run();
  db.prepare('DELETE FROM repair_parts_movements').run();
  const rpm = db.prepare(`INSERT INTO repair_parts_movements (id, part_id, type, qty, unit_cost, note, created_at, reference_type, supplier_id, branch_id)
    VALUES (?, 1, ?, ?, ?, ?, ?, ?, ?, 1)`);
  rpm.run(1, 'in', 5, 80, 'توريد سريع', '2026-12-02 09:00:00', null, 1);
  rpm.run(2, 'in', 3, 70, 'فاتورة توريد 55', '2026-12-03 09:00:00', null, 1);
  rpm.run(3, 'in', 2, 90, 'توريد سريع', '2026-12-04 09:00:00', null, 2);
  rpm.run(4, 'out', -1, 80, 'مرتجع', '2026-12-05 09:00:00', 'invoice_return', 1);
  const pi = db.prepare(`INSERT INTO purchase_invoices (id, invoice_number, supplier_id, invoice_date, total_amount, status, created_at, branch_id)
    VALUES (?, ?, ?, ?, ?, ?, ?, 1)`);
  pi.run(1, 'PINV-1', 1, '2026-12-03', 900, 'confirmed', '2026-12-03 10:00:00');
  pi.run(2, 'PINV-2', 2, '2026-12-04', 400, 'confirmed', '2026-12-04 10:00:00');
  pi.run(3, 'PINV-3', 1, '2026-12-05', 300, 'cancelled', '2026-12-05 10:00:00');
  const pii = db.prepare(`INSERT INTO purchase_invoice_items (id, invoice_id, accessory_id, part_id, quantity, unit_price, total_price, branch_id)
    VALUES (?, ?, ?, ?, ?, ?, ?, 1)`);
  pii.run(1, 1, 1, null, 10, 50, 500);
  pii.run(2, 1, null, 1, 5, 80, 400);
  pii.run(3, 2, 2, null, 5, 80, 400);
  pii.run(4, 3, 1, null, 3, 100, 300);

  // ── commissions (pre-existing, to be reversed/re-recorded by invoice-seller) ──
  const sc = db.prepare(`INSERT INTO sales_commissions (id, employee_id, employee_name, user_id, invoice_number, sale_type, sale_id, profit_base, commission_pct, commission_amount, entry_type, status, created_at, branch_id)
    VALUES (?, ?, ?, 1, ?, ?, ?, ?, 10, ?, 'commission', 'pending', '2026-12-01 10:00:00', 1)`);
  sc.run(1, 1, 'بائع أول', 'SAL-000101', 'device', 1, 400, 40);
  sc.run(2, 1, 'بائع أول', 'SAL-000101', 'accessory', 1, 60, 6);
  sc.run(3, 1, 'بائع أول', 'SAL-000101', 'repair_part', 1, 50, 5);

  // ── cash ledger ──
  db.prepare('DELETE FROM cash_ledger').run();
  db.prepare('DELETE FROM pending_supabase_deletes').run();
  db.prepare('DELETE FROM audit_log').run();
  const cl = db.prepare(`INSERT INTO cash_ledger (id, kind, amount, ref, note, wallet_type, wallet_id, user_id, username, shift_id, branch_id, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, 1, 'admin', ?, 1, ?)`);
  cl.run(1, 'in', 500, 'sale', 'فاتورة#1', 'cash', 1, null, '2026-12-01 10:00:00');
  cl.run(2, 'out', 100, 'expense', 'مصروف', 'cash', 1, null, '2026-12-01 11:00:00');
  cl.run(3, 'in', 300, 'sale', 'فاتورة#1', 'bank', 2, null, '2026-12-01 12:00:00');
  cl.run(4, 'in', 50, 'sale', 'فاتورة#2', 'cash', 1, null, '2026-12-02 10:00:00');
  cl.run(5, 'in', 200, 'sale', 'فاتورة#3', 'cash', 1, null, '2026-12-03 10:00:00');
  cl.run(6, 'out', 80, 'return', 'مرتجع فاتورة#3', 'cash', 1, null, '2026-12-03 11:00:00');
  cl.run(7, 'out', 40, 'cancel', 'إلغاء فاتورة#3', 'cash', 1, null, '2026-12-03 12:00:00');
  cl.run(8, 'out', 250, 'trade_in_refund', 'فرق استبدال فاتورة SAL-000104', 'cash', 1, null, '2026-12-04 10:00:00');
  cl.run(9, 'out', 150, 'trade_in_refund', 'فرق استبدال فاتورة SAL-000104', 'cash', 1, 7, '2026-12-04 11:00:00');
  cl.run(10, 'out', 60, 'expense', 'مصروف تاني', 'cash', 1, null, '2026-12-04 12:00:00');

  // ── technician commissions ──
  db.prepare('DELETE FROM technician_commissions').run();
  const tc = db.prepare(`INSERT INTO technician_commissions (id, employee_id, employee_name, ticket_no, commission_amount, entry_type, status, created_at, branch_id, applied_salary_id)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?)`);
  tc.run(1, 1, 'فني أول', 'T-1', 50, 'commission', 'pending', '2026-12-01 10:00:00', null);
  tc.run(2, 1, 'فني أول', 'T-2', 30, 'commission', 'pending', '2026-12-05 10:00:00', null);
  tc.run(3, 1, 'فني أول', 'T-3', -20, 'reversal', 'pending', '2026-12-06 10:00:00', null);
  tc.run(4, 2, 'فني تاني', 'T-4', 40, 'commission', 'reversed', '2026-12-02 10:00:00', null);
  tc.run(5, 1, 'فني أول', 'T-5', 100, 'target_reward', 'pending', '2026-12-07 10:00:00', 7);
  tc.run(6, 1, 'فني أول', 'T-6', 25, 'commission', 'pending', '2026-11-20 10:00:00', null);

  // ── loyalty earn for sale 3 ──
  db.prepare(`INSERT INTO loyalty_transactions (id, client_id, kind, points, ref_type, ref_id, note, user_id, username, created_at, branch_id)
    VALUES (1, 1, 'earn', 50, 'sale', '3', 'نقاط بيعة 3', 1, 'admin', '2026-12-03 10:00:00', 1)`).run();
}

(async () => {
  const quiet = console.log;
  console.log = () => {};
  refSys = ref.boot();
  newSys = rebuilt.boot();
  await refSys.loginAsAdmin();
  await newSys.loginAsAdmin();
  seed('ref');
  seed('new');

  const call = async (sys, route, opts) => {
    const r = await sys.call(route, opts);
    return { status: r.status, json: r.json };
  };
  const A = (route, opts) => call(refSys, route, opts);
  const B = (route, opts) => call(newSys, route, opts);
  const dbA = refSys.ctx.db;
  const dbB = newSys.ctx.app.db;

  const log = [];
  const both = async (label, route, opts) => {
    const a = await A(route, opts);
    const b = await B(route, opts);
    log.push({ label, route, refStatus: a.status, newStatus: b.status });
    return { a, b };
  };
  const bothPost = async (label, route, body) => both(label, route, { method: 'POST', body });

  // ── check-wallet-balance ──
  const wbNone = await both('wallet-balance-none', 'check-wallet-balance');
  const wb1 = await both('wallet-balance-w1', 'check-wallet-balance?wallet_id=1&amount=300');
  const wbShort = await both('wallet-balance-short', 'check-wallet-balance?wallet_id=1&amount=99999');
  const wbUser = await both('wallet-balance-user', 'check-wallet-balance?wallet_id=1&user_id=1&amount=100');
  const wbUserNone = await both('wallet-balance-user-none', 'check-wallet-balance?wallet_id=1&user_id=999&amount=1');
  const wb2 = await both('wallet-balance-w2', 'check-wallet-balance?wallet_id=2&amount=100');
  const wb3 = await both('wallet-balance-w3', 'check-wallet-balance?wallet_id=3&amount=0');
  const wbBad = await both('wallet-balance-bad', 'check-wallet-balance?wallet_id=abc&amount=5');

  // ── cash-in-shop ──
  const cash = await both('cash-in-shop', 'cash-in-shop');

  // ── return-lookup ──
  const rlDevice = await both('lookup-device', 'return-lookup/111111111111111');
  const rlDeviceReturned = await both('lookup-device-returned', 'return-lookup/222222222222222');
  const rlDeviceNever = await both('lookup-device-never', 'return-lookup/555555555555555');
  const rlAcc = await both('lookup-acc', 'return-lookup/ACC-BAR-1');
  const rlAccReturned = await both('lookup-acc-returned', 'return-lookup/ACC-BAR-2');
  const rlPart = await both('lookup-part', 'return-lookup/RP-BAR-1');
  const rlPartSku = await both('lookup-part-sku', 'return-lookup/RP-SKU-1');
  const rlUnknown = await both('lookup-unknown', 'return-lookup/NOPE-999');
  const rlSpaces = await both('lookup-spaces', 'return-lookup/%20111111111111111%20');
  const rlEmpty = await both('lookup-empty', 'return-lookup/%20');

  // ── invoice-by-code ──
  const ibExact = await both('invoice-code-exact', 'invoice-by-code/SAL-000101');
  const ibLower = await both('invoice-code-lower', 'invoice-by-code/sal-000101');
  const ibNoDash = await both('invoice-code-nodash', 'invoice-by-code/SAL000101');
  const ibDigits = await both('invoice-code-digits', 'invoice-by-code/000101');
  const ibShort = await both('invoice-code-short', 'invoice-by-code/0001');
  const ibTwoDigits = await both('invoice-code-twodigits', 'invoice-by-code/01');
  const ibAmbiguous = await both('invoice-code-ambiguous', 'invoice-by-code/777');
  const ibMissing = await both('invoice-code-missing', 'invoice-by-code/ZZZ-999');
  const ibEmpty = await both('invoice-code-empty', 'invoice-by-code/%20');

  // ── invoice-seller ──
  const isNoInv = await bothPost('seller-no-invoice', 'invoice-seller', { seller_employee_id: 2 });
  const isBadSeller = await bothPost('seller-bad', 'invoice-seller', { invoice_number: 'SAL-000101', seller_employee_id: 'abc' });
  const isInactive = await bothPost('seller-inactive', 'invoice-seller', { invoice_number: 'SAL-000101', seller_employee_id: 3 });
  const isNoSeller = await bothPost('seller-missing', 'invoice-seller', { invoice_number: 'SAL-000101' });
  const isUnknownInv = await bothPost('seller-unknown-invoice', 'invoice-seller', { invoice_number: 'SAL-999', seller_employee_id: 2 });
  const isOk = await bothPost('seller-ok', 'invoice-seller', { invoice_number: 'SAL-000101', seller_employee_id: 2 });

  // ── technician-commissions ──
  const tcAll = await both('tc-all', 'technician-commissions');
  const tcEmp = await both('tc-emp', 'technician-commissions?employee_id=1');
  const tcEmp2 = await both('tc-emp2', 'technician-commissions?employee_id=2');
  const tcMonth = await both('tc-month', 'technician-commissions?month=2026-12');
  const tcMonthTo = await both('tc-month-to', 'technician-commissions?month_to=2026-11');
  const tcDateTo = await both('tc-date-to', 'technician-commissions?date_to=2026-12-05');
  const tcStatus = await both('tc-status', 'technician-commissions?status=pending');
  const tcAvail = await both('tc-available', 'technician-commissions?available=1');

  // ── sales-commissions ──
  const scAll = await both('sc-all', 'sales-commissions');
  const scEmp = await both('sc-emp', 'sales-commissions?employee_id=2');
  const scMonth = await both('sc-month', 'sales-commissions?month=2026-12');
  const scMonthNone = await both('sc-month-none', 'sales-commissions?month=2026-11');
  const scMonthTo = await both('sc-month-to', 'sales-commissions?month_to=2026-12');
  const scDateTo = await both('sc-date-to', 'sales-commissions?date_to=2026-12-01');
  const scStatus = await both('sc-status', 'sales-commissions?status=pending');
  const scAvail = await both('sc-available', 'sales-commissions?available=1');

  // ── delete-sale ──
  const dsBad = await bothPost('delete-sale-bad', 'delete-sale', { sale_id: 'abc' });
  const dsMissing = await bothPost('delete-sale-missing', 'delete-sale', { sale_id: 999 });
  const dsOk = await bothPost('delete-sale-ok', 'delete-sale', { sale_id: 3 });
  const dsAgain = await bothPost('delete-sale-again', 'delete-sale', { sale_id: 3 });
  const dsTradeIn = await bothPost('delete-sale-tradein', 'delete-sale', { sale_id: 4 });

  // ── reports-pricing-margin ──
  const pmAll = await both('margin-all', 'reports-pricing-margin');
  const pmRange = await both('margin-range', 'reports-pricing-margin?from=2026-12-01&to=2026-12-31');
  const pmOneDay = await both('margin-one-day', 'reports-pricing-margin?from=2026-12-06&to=2026-12-06');
  const pmBadDates = await both('margin-bad-dates', 'reports-pricing-margin?from=12-01-2026&to=xx');
  const pmEmpty = await both('margin-empty-range', 'reports-pricing-margin?from=2030-01-01&to=2030-12-31');

  // ── item-purchases-stats ──
  const ipAcc = await both('ip-acc', 'item-purchases-stats');
  const ipParts = await both('ip-parts', 'item-purchases-stats?type=repair_parts');
  const ipAccSup1 = await both('ip-acc-sup1', 'item-purchases-stats?supplier_id=1');
  const ipPartsSup1 = await both('ip-parts-sup1', 'item-purchases-stats?type=repair_parts&supplier_id=1');
  const ipPartsSup2 = await both('ip-parts-sup2', 'item-purchases-stats?type=repair_parts&supplier_id=2');
  const ipRange = await both('ip-range', 'item-purchases-stats?from=2026-12-03&to=2026-12-04');
  const ipOtherType = await both('ip-other-type', 'item-purchases-stats?type=devices');
  const ipEmpty = await both('ip-empty', 'item-purchases-stats?from=2030-01-01&to=2030-12-31');

  // ── final state ──
  const normTs = (v) => JSON.parse(JSON.stringify(v === undefined ? null : v)
    .replace(/\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}/g, '<TS>')
    .replace(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z/g, '<TS>')
    .replace(/AUDITOR/g, 'admin'));
  const errShape = (r) => {
    if (r && r.json && r.json.error) return { status: r.status, error: r.json.error };
    if (r && r.json && typeof r.json.__raw === 'string') return { status: r.status, error: r.json.__raw };
    return r;
  };
  const responseMap = {
    wbNone, wb1, wbShort, wbUser, wbUserNone, wb2, wb3, wbBad,
    cash,
    rlDevice, rlDeviceReturned, rlDeviceNever, rlAcc, rlAccReturned, rlPart, rlPartSku, rlUnknown, rlSpaces, rlEmpty,
    ibExact, ibLower, ibNoDash, ibDigits, ibShort, ibTwoDigits, ibAmbiguous, ibMissing, ibEmpty,
    isNoInv, isBadSeller, isInactive, isNoSeller, isUnknownInv, isOk,
    tcAll, tcEmp, tcEmp2, tcMonth, tcMonthTo, tcDateTo, tcStatus, tcAvail,
    scAll, scEmp, scMonth, scMonthNone, scMonthTo, scDateTo, scStatus, scAvail,
    dsBad, dsMissing, dsOk, dsAgain, dsTradeIn,
    pmAll, pmRange, pmOneDay, pmBadDates, pmEmpty,
    ipAcc, ipParts, ipAccSup1, ipPartsSup1, ipPartsSup2, ipRange, ipOtherType, ipEmpty,
  };
  const diffs = [];
  for (const [k, pair] of Object.entries(responseMap)) {
    const ra = errShape(pair.a);
    const rb = errShape(pair.b);
    if (JSON.stringify(normTs(ra)) !== JSON.stringify(normTs(rb))) diffs.push(k);
  }

  const pick = (rows, cols) => rows.map((r) => Object.fromEntries(cols.map((c) => [c, r[c]])));
  const section = (sql, cols) => ({
    ref: normTs(pick(dbA.prepare(sql).all(), cols)),
    new: normTs(pick(dbB.prepare(sql).all(), cols)),
  });
  const sections = {
    devices: section('SELECT id, model, imei1, status, purchase_cost, branch_id FROM devices ORDER BY id',
      ['id', 'model', 'imei1', 'status', 'purchase_cost', 'branch_id']),
    sales: section('SELECT id, device_id, sell_price, status, invoice_number, seller_employee_id, seller_employee_name, branch_id FROM sales ORDER BY id',
      ['id', 'device_id', 'sell_price', 'status', 'invoice_number', 'seller_employee_id', 'seller_employee_name', 'branch_id']),
    cash_ledger: section('SELECT id, kind, amount, ref, note, wallet_type, wallet_id, user_id, username, shift_id, branch_id, created_at FROM cash_ledger ORDER BY id',
      ['id', 'kind', 'amount', 'ref', 'note', 'wallet_type', 'wallet_id', 'user_id', 'username', 'shift_id', 'branch_id', 'created_at']),
    loyalty_transactions: section('SELECT id, client_id, kind, points, ref_type, ref_id, note, branch_id FROM loyalty_transactions ORDER BY id',
      ['id', 'client_id', 'kind', 'points', 'ref_type', 'ref_id', 'note', 'branch_id']),
    sales_commissions: section('SELECT id, employee_id, employee_name, user_id, invoice_number, sale_type, sale_id, profit_base, commission_pct, commission_amount, entry_type, original_commission_id, status, note, branch_id FROM sales_commissions ORDER BY id',
      ['id', 'employee_id', 'employee_name', 'user_id', 'invoice_number', 'sale_type', 'sale_id', 'profit_base', 'commission_pct', 'commission_amount', 'entry_type', 'original_commission_id', 'status', 'note', 'branch_id']),
    audit_log: section('SELECT action, details, user_id FROM audit_log ORDER BY id',
      ['action', 'details', 'user_id']),
    tombstones: section('SELECT table_name, local_id FROM pending_supabase_deletes ORDER BY table_name, local_id',
      ['table_name', 'local_id']),
    technician_commissions: section('SELECT id, employee_id, employee_name, ticket_no, commission_amount, entry_type, status, applied_salary_id, branch_id FROM technician_commissions ORDER BY id',
      ['id', 'employee_id', 'employee_name', 'ticket_no', 'commission_amount', 'entry_type', 'status', 'applied_salary_id', 'branch_id']),
  };
  const differingSections = [];
  for (const [name, pair] of Object.entries(sections)) {
    if (JSON.stringify(pair.ref) !== JSON.stringify(pair.new)) differingSections.push(name);
  }

  const statusMismatches = log.filter((l) => l.refStatus !== l.newStatus);
  const result = {
    generatedAt: new Date().toISOString(),
    differingSections,
    differingResponses: diffs,
    statusMismatches,
    sections,
    responses: Object.fromEntries(Object.entries(responseMap).map(([k, p]) => [k, { ref: errShape(p.a), new: errShape(p.b) }])),
    log,
  };
  fs.writeFileSync(path.join(OUT, 'sales-ops.json'), JSON.stringify(result, null, 2));
  console.log = quiet;
  console.log(JSON.stringify({
    differingSections,
    differingResponses: diffs,
    statusMismatches,
    log,
    diffDetail: diffs.reduce((o, k) => {
      o[k] = { ref: errShape(responseMap[k].a), new: errShape(responseMap[k].b) };
      return o;
    }, {}),
    sectionSizes: Object.fromEntries(Object.entries(sections).map(([k, v]) => [k, v.ref.length])),
  }, null, 2));
  refSys.close();
  newSys.close();
  process.exit(0);
})().catch((e) => { console.error('FATAL', e && e.stack || e); process.exit(1); });
