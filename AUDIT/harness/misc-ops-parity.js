'use strict';
/**
 * Parity check for the misc-ops batch (23 routes):
 *   GET  system-info · global-device-search · sales-general-feed · cash-ledger
 *        users/active · invoice-counters · marketing-audience
 *   POST clear-all-data · auth/verify-admin · quick-add · delete-device · cash-ledger
 *        branches/set-device · shop-email/snooze · reminders-add/update/complete/delete
 *        repair-track/enable · assets-add · buy-device-from-customer · trade-in-device
 *   DELETE device/:id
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
  const isRef = sys === 'ref';
  const db = isRef ? refSys.ctx.db : newSys.ctx.app.db;

  // ── users ──
  // ref seeds admin id 1; rebuilt loginAsAdmin creates AUDITOR — rename to `admin`
  // so `auth/verify-admin` and `users/active` compare the same names.
  if (!isRef) {
    db.prepare("UPDATE auth_users SET username = 'admin' WHERE UPPER(username) = 'AUDITOR'").run();
  }
  db.prepare("INSERT OR IGNORE INTO users (id, username, password_hash, role) VALUES (1, 'admin', 'x', 'admin')").run();
  if (isRef) {
    db.prepare("UPDATE users SET is_active = 1, work_branch_id = 1 WHERE id = 1").run();
    const u = db.prepare("INSERT OR IGNORE INTO users (id, username, password_hash, role, is_active, work_branch_id) VALUES (?, ?, 'x', 'cashier', ?, 1)");
    for (let i = 0; i < 5; i += 1) u.run(2 + i, `u${i + 1}`, 1);
    u.run(7, 'uoff', 0);
  } else {
    db.prepare("UPDATE auth_users SET branch_id = 1, is_active = 1 WHERE id = (SELECT id FROM auth_users WHERE username = 'admin')").run();
    const u = db.prepare(`INSERT OR IGNORE INTO auth_users (id, username, password_hash, password_salt, full_name, role_id, branch_id, is_active)
      VALUES (?, ?, 'x', 'y', ?, (SELECT id FROM auth_roles WHERE name = 'cashier'), 1, ?)`);
    for (let i = 0; i < 5; i += 1) u.run(2 + i, `u${i + 1}`, `u${i + 1}`, 1);
    u.run(7, 'uoff', 'uoff', 0);
  }

  // ── branches ──
  db.prepare("INSERT OR IGNORE INTO branches (id, code, name, is_hq, is_active) VALUES (1, 'HQ', 'الرئيسية', 1, 1)").run();
  db.prepare("UPDATE branches SET code = 'HQ', name = 'الرئيسية', is_hq = 1, is_active = 1 WHERE id = 1").run();
  db.prepare("INSERT OR REPLACE INTO branches (id, code, name, is_hq, is_active) VALUES (2, 'BR2', 'فرع تاني', 0, 1)").run();
  db.prepare("INSERT OR REPLACE INTO branches (id, code, name, is_hq, is_active) VALUES (3, 'BR3', 'فرع موقوف', 0, 0)").run();

  db.prepare('INSERT OR IGNORE INTO sync_control (id, branch_id) VALUES (1, 1)').run();
  db.prepare("INSERT OR REPLACE INTO settings (branch_id, key, value, category) VALUES (0, 'currency', 'EGP', 'general')").run();
  db.prepare("INSERT OR REPLACE INTO settings (branch_id, key, value, category) VALUES (0, 'decimal_places', '2', 'general')").run();
  db.prepare("DELETE FROM settings WHERE key IN ('mobile_link_sync_token', 'shop_email_notice_snoozed_until')").run();

  // ── wallets ──
  const upW = db.prepare(`INSERT OR REPLACE INTO payment_wallets (id, name, type, is_default, is_active, branch_id) VALUES (?, ?, ?, ?, ?, 1)`);
  upW.run(1, 'الخزنة الرئيسية', 'cash', 1, 1);
  upW.run(2, 'حساب بنكي - افتراضي', 'bank', 1, 1);
  upW.run(3, 'محفظة إلكترونية - افتراضي', 'mobile_wallet', 1, 1);
  upW.run(4, 'محفظة موقوفة', 'cash', 0, 0);

  // ── warehouses (نفس المجموعة في النظامين: 4 مخازن افتراضية) ──
  for (const t of ['sales', 'devices', 'accessory_movements', 'accessories', 'repair_parts_pos_sales',
    'repair_invoice_items', 'repair_invoices', 'repair_tickets', 'repair_parts_movements', 'repair_parts']) {
    db.prepare(`DELETE FROM ${t}`).run();
  }
  db.prepare('DELETE FROM warehouses').run();
  const upWh = db.prepare('INSERT INTO warehouses (id, name, type, is_active, branch_id) VALUES (?, ?, ?, 1, 1)');
  upWh.run(1, 'مخزن الأجهزة الرئيسي', 'devices');
  upWh.run(2, 'مخزن الأصول الثابتة', 'fixed_assets');
  upWh.run(3, 'مخزن الإكسسوارات', 'accessories');
  upWh.run(4, 'مخزن قطع الصيانة', 'repair_parts');

  // ── devices ──
  db.prepare('DELETE FROM sales').run();
  db.prepare('DELETE FROM devices').run();
  const dev = db.prepare(`INSERT INTO devices (id, type, model, imei1, imei2, short_code, purchase_cost, expected_price, status, quantity, warehouse_id, branch_id, created_at)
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

  // ── sales ──
  const sale = db.prepare(`INSERT INTO sales (id, device_id, sell_price, discount, vat_amount, cost_at_sale, status, invoice_number, user_id, username, created_at, branch_id, customer_name, customer_phone, returned_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, 'admin', ?, ?, ?, ?, ?)`);
  sale.run(1, 1, 1000, 100, 0, 600, 'completed', 'SAL-1', '2026-12-01 10:00:00', 1, 'عميل أول', '01000000001', null);
  sale.run(2, 2, 500, 0, 50, 400, 'returned', 'SAL-2', '2026-12-02 10:00:00', 1, 'عميل تاني', '01000000002', '2026-12-03 12:00:00');
  sale.run(3, 7, 800, 0, 0, 300, 'completed', 'SAL-3', '2026-12-04 10:00:00', 1, null, null, null);
  sale.run(4, 9, 700, 0, 0, 300, 'completed', 'SAL-4', '2026-12-05 10:00:00', 1, 'اسم من البيعة', '01000000009', null);
  sale.run(5, 10, 650, 0, 0, 300, 'completed', 'SAL-5', '2026-12-06 10:00:00', 2, null, null, null);

  // ── accessories + movements ──
  db.prepare('DELETE FROM accessory_movements').run();
  db.prepare('DELETE FROM accessories').run();
  const acc = db.prepare('INSERT INTO accessories (id, name, category, purchase_price, sale_price, quantity, branch_id) VALUES (?, ?, ?, ?, ?, ?, 1)');
  acc.run(1, 'كفر شفاف', 'كفرات', 20, 60, 10);
  acc.run(2, 'شاحن', 'شواحن', 30, 80, 5);
  const am = db.prepare(`INSERT INTO accessory_movements (id, accessory_id, type, quantity, quantity_before, quantity_after, unit_price, total_price, vat_amount, cost_at_sale, returned_quantity, status, invoice_number, client_name, client_phone, user_id, username, created_at, returned_at, branch_id)
    VALUES (?, ?, ?, ?, 10, 8, ?, ?, 0, ?, ?, 'completed', ?, ?, ?, 1, 'admin', ?, ?, 1)`);
  am.run(1, 1, 'sale', 2, 50, 100, 20, 0, 'SAL-1', 'عميل إكسسوار', '01000000003', '2026-12-01 11:00:00', null);
  am.run(2, 2, 'return', 1, 80, 80, 30, 0, 'SAL-2', 'عميل إكسسوار', '01000000003', '2026-12-02 11:00:00', '2026-12-03 13:00:00');

  // ── repair parts + tickets + invoices + pos sales ──
  db.prepare('DELETE FROM repair_parts_pos_sales').run();
  db.prepare('DELETE FROM repair_invoice_items').run();
  db.prepare('DELETE FROM repair_invoices').run();
  db.prepare('DELETE FROM repair_tickets').run();
  db.prepare('DELETE FROM repair_parts_movements').run();
  db.prepare('DELETE FROM repair_parts').run();
  db.prepare("INSERT INTO repair_parts (id, name, category, sku, unit_cost, sell_price, qty, branch_id) VALUES (1, 'شاشة', 'شاشات', 'RP1', 100, 200, 10, 1)").run();
  db.prepare(`INSERT INTO repair_tickets (id, ticket_no, customer_name, customer_phone, issue_description, status, delivered_at, created_at, branch_id)
    VALUES (1, 'T-1', 'عميل صيانة', '01000000004', 'شاشة مكسورة', 'delivered', '2026-12-04 15:00:00', '2026-12-04 09:00:00', 1)`).run();
  db.prepare(`INSERT INTO repair_invoices (id, invoice_no, ticket_id, created_at, delivered_at, subtotal_parts, total, branch_id)
    VALUES (1, 'RINV-1', 1, '2026-12-04 14:00:00', '2026-12-04 15:00:00', 300, 300, 1)`).run();
  const rii = db.prepare('INSERT INTO repair_invoice_items (id, invoice_id, type, ref_id, name, qty, unit_price, line_total, branch_id) VALUES (?, 1, ?, ?, ?, ?, ?, ?, 1)');
  rii.run(1, 'part', 1, 'شاشة', 1, 300, 300);
  rii.run(2, 'labor', null, 'مصنعية', 1, 50, 50);
  db.prepare(`INSERT INTO repair_parts_movements (id, part_id, ticket_id, type, qty, unit_cost, note, created_at, branch_id)
    VALUES (1, 1, 1, 'consume', 1, 100, 'تذكرة #T-1', '2026-12-04 14:30:00', 1)`).run();
  db.prepare(`INSERT INTO repair_parts_pos_sales (id, part_id, quantity, unit_price, total_price, cost_price, profit, returned_quantity, status, invoice_number, client_name, client_phone, user_id, username, created_at, branch_id)
    VALUES (1, 1, 1, 150, 150, 100, 50, 0, 'completed', 'RP-1', 'عميل قطع', '01000000005', 1, 'admin', '2026-12-05 10:00:00', 1)`).run();

  // ── clients ──
  db.prepare('DELETE FROM clients').run();
  db.prepare("INSERT INTO clients (id, name, phone, branch_id, is_active) VALUES (1, 'عميل ولاء', '01000000009', 1, 1)").run();
  db.prepare("INSERT INTO clients (id, name, phone, branch_id, is_active) VALUES (2, 'عميل قديم', '01000000010', 1, 0)").run();
  db.prepare("INSERT INTO clients (id, name, phone, branch_id, is_active) VALUES (3, 'رقم غلط', '123', 1, 1)").run();

  // ── cash ledger ──
  db.prepare('DELETE FROM cash_ledger').run();
  const cl = db.prepare(`INSERT INTO cash_ledger (id, kind, amount, ref, note, wallet_type, wallet_id, user_id, username, branch_id, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  cl.run(1, 'in', 500, 'sale', 'فاتورة 1', 'cash', 1, 1, 'admin', 1, '2026-12-01 10:00:00');
  cl.run(2, 'out', 100, 'expense', 'مصروف', 'cash', 1, 1, 'admin', 1, '2026-12-01 11:00:00');
  cl.run(3, 'in', 300, 'sale', 'فاتورة بنك', 'bank', 2, 1, 'admin', 1, '2026-12-02 10:00:00');
  cl.run(4, 'in', 50, 'sale', 'فاتورة كاشير', 'cash', 1, 2, 'u1', 1, '2026-12-03 10:00:00');
  cl.run(5, 'in', 200, 'sale', 'فرع تاني', 'cash', 1, 1, 'admin', 2, '2026-12-04 10:00:00');
  cl.run(6, 'in', 70, 'client_payment_1', 'دفعة عميل من الدرج', 'cash', 1, 1, 'admin', 1, '2026-12-05 10:00:00');

  // ── safe ──
  db.prepare('DELETE FROM safe_transactions').run();
  db.prepare("INSERT INTO safe_transactions (type, amount, category, description, payment_method, wallet_type, wallet_id, affects_capital, affects_profit, created_at, branch_id) VALUES ('deposit', 1000, 'رصيد افتتاحي', 'رصيد افتتاحي', 'cash', 'cash', 1, 0, 0, '2026-01-01 00:00:00', 1)").run();
  db.prepare("INSERT INTO safe_transactions (type, amount, category, description, payment_method, wallet_type, wallet_id, reference_type, reference_id, created_at, branch_id) VALUES ('deposit', 70, 'دفعة عميل', 'دفعة عميل', 'cash', 'cash', 1, 'client_payment', 1, '2026-12-06 10:00:00', 1)").run();

  // ── invoice counters ──
  const upSale = db.prepare("UPDATE invoice_counters SET last_number = 5, prefix = 'SAL-' WHERE branch_id = 1 AND type = 'sale'").run();
  if (!upSale.changes) db.prepare("INSERT INTO invoice_counters (branch_id, type, prefix, last_number, padding) VALUES (1, 'sale', 'SAL-', 5, 6)").run();
  const upPur = db.prepare("UPDATE invoice_counters SET last_number = 2, prefix = 'PUR-' WHERE branch_id = 1 AND type = 'purchase'").run();
  if (!upPur.changes) db.prepare("INSERT INTO invoice_counters (branch_id, type, prefix, last_number, padding) VALUES (1, 'purchase', 'PUR-', 2, 6)").run();
  db.prepare("INSERT OR REPLACE INTO invoice_counters (branch_id, type, prefix, last_number, padding) VALUES (2, 'sale', 'B02-SAL-', 9, 6)").run();

  // ── clean logs / tombstones / reminders ──
  db.prepare('DELETE FROM reminders').run();
  db.prepare('DELETE FROM audit_log').run();
  db.prepare('DELETE FROM pending_supabase_deletes').run();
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
  const bothDel = async (label, route) => both(label, route, { method: 'DELETE' });

  // ── system-info ──
  const sysInfo = await both('system-info', 'system-info');

  // ── auth/verify-admin ──
  const vaMissing = await bothPost('verify-admin-missing', 'auth/verify-admin', {});
  const vaBad = await bothPost('verify-admin-bad', 'auth/verify-admin', { username: 'admin', password: 'wrong' });
  const vaNonAdmin = await bothPost('verify-admin-nonadmin', 'auth/verify-admin', { username: 'u1', password: 'wrong' });
  const vaOk = await bothPost('verify-admin-ok', 'auth/verify-admin', { username: 'admin', password: 'AuditPass123!' });

  // ── global-device-search ──
  const gsShort = await both('gs-short', 'global-device-search?imei=ab');
  const gsExact = await both('gs-exact', 'global-device-search?imei=111111111111111');
  const gsBoth = await both('gs-both', 'global-device-search?imei=555555555555555');
  const gsOther = await both('gs-other-branch', 'global-device-search?imei=101010101010101');
  const gsModel = await both('gs-model', 'global-device-search?imei=Clone');

  // ── quick-add ──
  const qaNoModel = await bothPost('quick-add-nomodel', 'quick-add', {});
  const qaDupImei = await bothPost('quick-add-dup-imei', 'quick-add', { model: 'X1', imei1: '333333333333333' });
  const qaDupImei2 = await bothPost('quick-add-dup-imei2', 'quick-add', { model: 'X2', imei2: '555555555555556' });
  const qaAuto1 = await bothPost('quick-add-auto1', 'quick-add', { model: 'X3', imei1: '111111111111111', purchase_cost: 1000, expected_price: 1500, condition: 'new', type: 'samsung' });
  const qaAuto2 = await bothPost('quick-add-auto2', 'quick-add', { model: 'Auto2' });
  const qaManualDup = await bothPost('quick-add-manual-dup', 'quick-add', { model: 'Dup', short_code: '1000' });
  const qaManual = await bothPost('quick-add-manual', 'quick-add', { model: 'Manual', short_code: '7777' });

  // ── sales-general-feed ──
  const sgfAll = await both('sgf-all', 'sales-general-feed');
  const sgfDev = await both('sgf-device', 'sales-general-feed?type=device');
  const sgfRet = await both('sgf-returned', 'sales-general-feed?status=returned');
  const sgfDone = await both('sgf-completed', 'sales-general-feed?status=completed');
  const sgfSearch = await both('sgf-search', 'sales-general-feed?search=' + encodeURIComponent('عميل تاني'));
  const sgfRange = await both('sgf-range', 'sales-general-feed?from=2026-12-04&to=2026-12-04');
  const sgfPage = await both('sgf-page', 'sales-general-feed?pageSize=3&page=2');
  const sgfClamp = await both('sgf-clamp', 'sales-general-feed?pageSize=9999');

  // ── delete-device + device/:id ──
  const ddBad = await bothPost('delete-device-bad', 'delete-device', {});
  const ddMissing = await bothPost('delete-device-missing', 'delete-device', { id: 999 });
  const ddSold = await bothPost('delete-device-sold', 'delete-device', { id: 1 });
  const ddReserved = await bothPost('delete-device-reserved', 'delete-device', { id: 4 });
  const ddArchived = await bothPost('delete-device-archive', 'delete-device', { id: 7 });
  dbA.prepare("INSERT OR REPLACE INTO purchases (id, device_id, total_cost, notes, branch_id) VALUES (100, 6, 200, 'شراء', 1)").run();
  dbB.prepare("INSERT OR REPLACE INTO purchases (id, device_id, total_cost, notes, branch_id) VALUES (100, 6, 200, 'شراء', 1)").run();
  const ddClean = await bothPost('delete-device-clean', 'delete-device', { id: 6 });
  const devDelNotArchived = await bothDel('device-delete-not-archived', 'device/3');
  const devDelWithSale = await bothDel('device-delete-with-sale', 'device/9');
  const devDelClean = await bothDel('device-delete-clean', 'device/8');

  // ── cash-ledger GET ──
  const clAll = await both('cl-all', 'cash-ledger');
  const clWallet = await both('cl-wallet', 'cash-ledger?wallet_id=2');
  const clRange = await both('cl-range', 'cash-ledger?from=2026-12-02&to=2026-12-03');
  const clAfter = await both('cl-after', 'cash-ledger?after=' + encodeURIComponent('2026-12-02 10:00:00'));
  const clUser = await both('cl-user', 'cash-ledger?user_id=1');
  const clLimit = await both('cl-limit', 'cash-ledger?limit=2');
  const clClient = await both('cl-client', 'cash-ledger?client_id=1');

  // ── cash-ledger POST ──
  const clpZero = await bothPost('cl-post-zero', 'cash-ledger', { amount: 0 });
  const clpBadWallet = await bothPost('cl-post-bad-wallet', 'cash-ledger', { amount: 10, wallet_id: 'abc' });
  const clpOut = await bothPost('cl-post-out', 'cash-ledger', { kind: 'out', amount: 25.5, ref: 'test', note: 'ملاحظة', wallet_type: 'cash' });
  const clpWrongType = await bothPost('cl-post-wrong-type', 'cash-ledger', { amount: 10, wallet_type: 'cash', wallet_id: 2 });
  const clpMobile = await bothPost('cl-post-mobile', 'cash-ledger', { amount: 10, wallet_type: 'mobile_wallet' });
  const clpProfit = await bothPost('cl-post-profit', 'cash-ledger', { kind: 'in', amount: 40, category: 'ربح صافي', wallet_type: 'bank', wallet_id: 2 });

  // ── shop-email/snooze + reminders ──
  const snooze = await bothPost('snooze', 'shop-email/snooze', {});
  const remNoTitle = await bothPost('rem-nomtitle', 'reminders-add', {});
  const remNoDate = await bothPost('rem-nodate', 'reminders-add', { title: 'اتصال' });
  const remAdd = await bothPost('rem-add', 'reminders-add', {
    title: 'اتصال بالمورد', description: 'متابعة', reminder_date: '2026-12-20', reminder_time: '10:00',
    category: 'followup', priority: 'high', related_type: 'device', related_id: 5, notes: 'ملاحظة',
  });
  const remUpd = await bothPost('rem-update', 'reminders-update', { id: 1, title: 'متابعة المورد' });
  const remUpdMissing = await bothPost('rem-update-missing', 'reminders-update', { id: 999, title: 'x' });
  const remDone = await bothPost('rem-complete', 'reminders-complete', { id: 1 });
  const remDel = await bothPost('rem-delete', 'reminders-delete', { id: 1 });
  const remDelMissing = await bothPost('rem-delete-missing', 'reminders-delete', { id: 999 });

  // ── users/active · invoice-counters · repair-track/enable ──
  const usersActive = await both('users-active', 'users/active', { session: null });
  const counters = await both('invoice-counters', 'invoice-counters');
  const rtEnable = await bothPost('repair-track-enable', 'repair-track/enable', {});

  // ── assets-add ──
  const asNoName = await bothPost('asset-noname', 'assets-add', { warehouse_id: 2, value: 100 });
  const asBadWh = await bothPost('asset-bad-wh', 'assets-add', { name: 'أصل', warehouse_id: 'x', value: 100 });
  const asMissingWh = await bothPost('asset-missing-wh', 'assets-add', { name: 'أصل', warehouse_id: 99, value: 100 });
  const asWrongType = await bothPost('asset-wrong-type', 'assets-add', { name: 'أصل', warehouse_id: 1, value: 100 });
  const asNeg = await bothPost('asset-neg', 'assets-add', { name: 'أصل', warehouse_id: 2, value: -1 });
  const asBadAcq = await bothPost('asset-bad-acq', 'assets-add', { name: 'أصل', warehouse_id: 2, value: 100, acquisition: 'bogus' });
  const asCap = await bothPost('asset-capital', 'assets-add', { name: 'ثلاجة', warehouse_id: 2, value: 500, quantity: 2, category: 'أجهزة', notes: 'ملاحظة', acquisition: 'capital' });
  const asPoor = await bothPost('asset-poor', 'assets-add', { name: 'مكيف', warehouse_id: 2, value: 1500, acquisition: 'purchase', wallet_type: 'cash' });
  const asBadWallet = await bothPost('asset-bad-wallet', 'assets-add', { name: 'x', warehouse_id: 2, value: 10, acquisition: 'purchase', wallet_id: 999 });
  const asInactiveWallet = await bothPost('asset-inactive-wallet', 'assets-add', { name: 'x', warehouse_id: 2, value: 10, acquisition: 'purchase', wallet_id: 4 });
  const asBuy = await bothPost('asset-purchase', 'assets-add', { name: 'كرسي', warehouse_id: 2, value: 200, quantity: 1, acquisition: 'purchase', wallet_type: 'cash' });

  // ── marketing-audience ──
  const audience = await both('marketing-audience', 'marketing-audience');

  // ── buy-device-from-customer ──
  const bcNoName = await bothPost('buycust-noname', 'buy-device-from-customer', {});
  const bcNoType = await bothPost('buycust-notype', 'buy-device-from-customer', { customer_name: 'ز' });
  const bcNoModel = await bothPost('buycust-nomodel', 'buy-device-from-customer', { customer_name: 'ز', type: 'samsung' });
  const bcNoCost = await bothPost('buycust-nocost', 'buy-device-from-customer', { customer_name: 'ز', type: 'samsung', model: 'S21' });
  const bcDupImei = await bothPost('buycust-dup-imei', 'buy-device-from-customer', { customer_name: 'ز', type: 'samsung', model: 'S21', purchase_cost: 100, imei: '333333333333333' });
  const bcDupImei2 = await bothPost('buycust-dup-imei2', 'buy-device-from-customer', { customer_name: 'ز', type: 'samsung', model: 'S21', purchase_cost: 100, imei2: '555555555555556' });
  const bcOk = await bothPost('buycust-ok', 'buy-device-from-customer', {
    customer_name: 'زبون جديد', customer_phone: '01000000077', type: 'iphone', model: '13',
    imei: '222222222222229', storage: '128', color: 'أسود', condition: 'used', battery: '90',
    box: 'with_box', purchase_cost: 4000, payment_method: 'card', notes: 'حالة جيدة', save_as_client: true,
  });
  const bcSecond = await bothPost('buycust-second', 'buy-device-from-customer', {
    customer_name: 'زبون جديد', customer_phone: '01000000077', type: 'samsung', model: 'A10',
    purchase_cost: 500, payment_method: 'bank', save_as_client: true,
  });

  // ── trade-in-device ──
  const tiNoName = await bothPost('tradein-noname', 'trade-in-device', {});
  const tiNoModel = await bothPost('tradein-nomodel', 'trade-in-device', { customer_name: 'ز', type: 'samsung' });
  const tiNoValue = await bothPost('tradein-novalue', 'trade-in-device', { customer_name: 'ز', type: 'samsung', model: 'S10' });
  const tiOk = await bothPost('tradein-ok', 'trade-in-device', {
    customer_name: 'زبون استبدال', customer_phone: '01000000088', type: 'samsung', model: 'S10',
    imei: '121212121212121', storage: '64', color: 'أبيض', condition: 'used', battery: '85',
    tradein_value: 1500, related_sale_id: 3, notes: 'جهاز قديم',
  });

  // ── فرق توزيع الصفوف على الجداول المملوكة للفرع قبل النقل (تشخيص) ──
  const { BRANCH_OWNED_TABLES } = require('D:/temo/elos-app/src/sync/id-ranges');
  const restampDiag = {};
  for (const t of BRANCH_OWNED_TABLES) {
    const cnt = (db) => {
      try {
        const cols = db.prepare(`PRAGMA table_info(${t})`).all().map((c) => c.name);
        if (!cols.includes('branch_id')) return null;
        return db.prepare(`SELECT COUNT(*) c FROM ${t} WHERE branch_id = 1`).get().c;
      } catch (_e) { return null; }
    };
    const a = cnt(dbA); const b = cnt(dbB);
    if (a !== b) restampDiag[t] = { ref: a, new: b };
  }

  // ── branches/set-device ──
  const sdBad = await bothPost('set-device-bad', 'branches/set-device', { branch_id: 'x' });
  const sdMissing = await bothPost('set-device-missing', 'branches/set-device', { branch_id: 99 });
  const sdInactive = await bothPost('set-device-inactive', 'branches/set-device', { branch_id: 3 });
  const sdSame = await bothPost('set-device-same', 'branches/set-device', { branch_id: 1 });
  const sdMove = await bothPost('set-device-move', 'branches/set-device', { branch_id: 2 });

  // ── sections snapshot (before wipe) ──
  const normTs = (v) => JSON.parse(JSON.stringify(v === undefined ? null : v)
    .replace(/\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}/g, '<TS>')
    .replace(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z/g, '<TS>')
    .replace(/[A-Za-z]:[^"']*?audit-(?:ref|new)-[^"']*?\.(?:temo|db)/g, '<BACKUP>')
    .replace(/audit-(?:ref|new)-[A-Za-z0-9_]+/g, '<DIR>'));
  const pick = (rows, cols) => rows.map((r) => Object.fromEntries(cols.map((c) => [c, r[c]])));
  const section = (sql, cols) => ({
    ref: normTs(pick(dbA.prepare(sql).all(), cols)),
    new: normTs(pick(dbB.prepare(sql).all(), cols)),
  });
  const sections = {
    devices: section("SELECT id, type, model, imei1, imei2, status, source, short_code, branch_id, purchase_cost, expected_price, warehouse_id, notes, has_box, battery_health FROM devices ORDER BY id",
      ['id', 'type', 'model', 'imei1', 'imei2', 'status', 'source', 'short_code', 'branch_id', 'purchase_cost', 'expected_price', 'warehouse_id', 'notes', 'has_box', 'battery_health']),
    purchases: section('SELECT id, device_id, source_type, party_name, party_phone, client_id, total_cost, paid_now, payment_method, purchase_type, notes, expected_price, imei1 FROM purchases ORDER BY id',
      ['id', 'device_id', 'source_type', 'party_name', 'party_phone', 'client_id', 'total_cost', 'paid_now', 'payment_method', 'purchase_type', 'notes', 'expected_price', 'imei1']),
    sales: section('SELECT id, device_id, status, sell_price, branch_id FROM sales ORDER BY id',
      ['id', 'device_id', 'status', 'sell_price', 'branch_id']),
    clients: section('SELECT id, name, phone, notes, branch_id, is_active FROM clients ORDER BY id',
      ['id', 'name', 'phone', 'notes', 'branch_id', 'is_active']),
    cash_ledger: section('SELECT id, kind, amount, ref, note, wallet_type, wallet_id, category, user_id, username, branch_id, created_at FROM cash_ledger ORDER BY id',
      ['id', 'kind', 'amount', 'ref', 'note', 'wallet_type', 'wallet_id', 'category', 'user_id', 'username', 'branch_id', 'created_at']),
    safe_transactions: section('SELECT id, type, sub_type, amount, category, description, payment_method, wallet_type, wallet_id, reference_type, reference_id, affects_capital, affects_profit, created_by, branch_id, deleted_at FROM safe_transactions ORDER BY id',
      ['id', 'type', 'sub_type', 'amount', 'category', 'description', 'payment_method', 'wallet_type', 'wallet_id', 'reference_type', 'reference_id', 'affects_capital', 'affects_profit', 'created_by', 'branch_id', 'deleted_at']),
    accessories: section('SELECT id, warehouse_id, name, category, condition, purchase_price, sale_price, quantity, notes, status, branch_id FROM accessories ORDER BY id',
      ['id', 'warehouse_id', 'name', 'category', 'condition', 'purchase_price', 'sale_price', 'quantity', 'notes', 'status', 'branch_id']),
    accessory_movements: section('SELECT id, accessory_id, type, quantity, quantity_before, quantity_after, unit_price, total_price, reference_type, notes, user_id, branch_id FROM accessory_movements ORDER BY id',
      ['id', 'accessory_id', 'type', 'quantity', 'quantity_before', 'quantity_after', 'unit_price', 'total_price', 'reference_type', 'notes', 'user_id', 'branch_id']),
    reminders: section('SELECT id, title, description, reminder_date, reminder_time, category, priority, status, related_type, related_id, notes, completed_at FROM reminders ORDER BY id',
      ['id', 'title', 'description', 'reminder_date', 'reminder_time', 'category', 'priority', 'status', 'related_type', 'related_id', 'notes', 'completed_at']),
    audit_log: section('SELECT action, details, user_id FROM audit_log ORDER BY id',
      ['action', 'details', 'user_id']),
    tombstones: section('SELECT table_name, local_id FROM pending_supabase_deletes ORDER BY table_name, local_id',
      ['table_name', 'local_id']),
    invoice_counters: section('SELECT branch_id, type, prefix, last_number FROM invoice_counters ORDER BY branch_id, type',
      ['branch_id', 'type', 'prefix', 'last_number']),
    sync_control: section('SELECT branch_id, sync_enabled, applying FROM sync_control WHERE id = 1',
      ['branch_id', 'sync_enabled', 'applying']),
  };

  // ── clear-all-data (last: wipes everything) ──
  const wipeWrong = await bothPost('wipe-wrong-confirm', 'clear-all-data', { confirm: 'حذف' });
  const wipeOk = await bothPost('wipe-ok', 'clear-all-data', { confirm: 'حذف جميع البيانات' });
  const postWipe = {
    devices: section('SELECT COUNT(*) c FROM devices', ['c']),
    sales: section('SELECT COUNT(*) c FROM sales', ['c']),
    clients: section('SELECT COUNT(*) c FROM clients', ['c']),
    wallets: section('SELECT COUNT(*) c FROM payment_wallets', ['c']),
    settingsCurrency: section("SELECT value FROM settings WHERE branch_id = 0 AND key = 'currency'", ['value']),
    counters: section('SELECT branch_id, type, last_number FROM invoice_counters ORDER BY branch_id, type', ['branch_id', 'type', 'last_number']),
  };

  // ── compare ──
  const responseMap = {
    sysInfo, vaMissing, vaBad, vaNonAdmin, vaOk,
    gsShort, gsExact, gsBoth, gsOther, gsModel,
    qaNoModel, qaDupImei, qaDupImei2, qaAuto1, qaAuto2, qaManualDup, qaManual,
    sgfAll, sgfDev, sgfRet, sgfDone, sgfSearch, sgfRange, sgfPage, sgfClamp,
    ddBad, ddMissing, ddSold, ddReserved, ddArchived, ddClean,
    devDelNotArchived, devDelWithSale, devDelClean,
    clAll, clWallet, clRange, clAfter, clUser, clLimit, clClient,
    clpZero, clpBadWallet, clpOut, clpWrongType, clpMobile, clpProfit,
    snooze, remNoTitle, remNoDate, remAdd, remUpd, remUpdMissing, remDone, remDel, remDelMissing,
    usersActive, counters, rtEnable,
    asNoName, asBadWh, asMissingWh, asWrongType, asNeg, asBadAcq, asCap, asPoor, asBadWallet, asInactiveWallet, asBuy,
    audience,
    bcNoName, bcNoType, bcNoModel, bcNoCost, bcDupImei, bcDupImei2, bcOk, bcSecond,
    tiNoName, tiNoModel, tiNoValue, tiOk,
    sdBad, sdMissing, sdInactive, sdSame, sdMove,
    wipeWrong, wipeOk,
  };
  const errShape = (r) => {
    if (r && r.json && r.json.error) return { status: r.status, error: r.json.error };
    if (r && r.json && typeof r.json.__raw === 'string') return { status: r.status, error: r.json.__raw };
    return r;
  };
  // حقول تتغيّر بين تشغيلين بلا معنى (حجم ملف القاعدة · مسار النسخة · قائمة kept تختلف بجداول كل نظام)
  const declared = {
    sysInfo: (o) => { const x = JSON.parse(JSON.stringify(o)); if (x.json) { delete x.json.dbSize; delete x.json.dbSizeBytes; } return x; },
    // ترتيب صفوف العدّادات المزروعة و`id` التلقائي يختلف بين مخطط المرجع ومخططنا — القيم نفسها تُقارن.
    counters: (o) => {
      const x = JSON.parse(JSON.stringify(o));
      if (Array.isArray(x.json)) {
        x.json = x.json.map((r) => ({ branch_id: r.branch_id, type: r.type, prefix: r.prefix, last_number: r.last_number, padding: r.padding }));
      }
      return x;
    },
    wipeOk: (o) => {
      const x = JSON.parse(JSON.stringify(o));
      if (x.json) {
        x.json.backupFile = '<BACKUP>';
        // جدول نطاقات مفاتيح المزامنة عندنا فقط (ref بيستخدم sync_state/sync_outbox)
        x.json.kept = (x.json.kept || []).filter((k) => !k.startsWith('auth_'));
        const n = (x.json.deleted && x.json.deleted.sync_id_blocks) || 0;
        if (x.json.deleted) delete x.json.deleted.sync_id_blocks;
        if (n) { x.json.tablesCleared -= 1; x.json.rowsDeleted -= n; }
      }
      return x;
    },
  };
  const normalize = (label, r) => {
    const base = errShape(r);
    const withTs = normTs(base);
    return declared[label] ? normTs(declared[label](withTs)) : withTs;
  };
  const diffs = [];
  const diffDetail = {};
  for (const [k, pair] of Object.entries(responseMap)) {
    const ra = normalize(k, pair.a);
    const rb = normalize(k, pair.b);
    if (JSON.stringify(ra) !== JSON.stringify(rb)) {
      diffs.push(k);
      diffDetail[k] = { ref: ra, new: rb };
    }
  }
  const differingSections = [];
  const sectionDiffDetail = {};
  for (const [name, pair] of Object.entries(sections)) {
    if (JSON.stringify(pair.ref) !== JSON.stringify(pair.new)) {
      differingSections.push(name);
      sectionDiffDetail[name] = { refLen: pair.ref.length, newLen: pair.new.length };
      for (let i = 0; i < Math.max(pair.ref.length, pair.new.length); i += 1) {
        if (JSON.stringify(pair.ref[i]) !== JSON.stringify(pair.new[i])) {
          sectionDiffDetail[name].firstDiff = { index: i, ref: pair.ref[i], new: pair.new[i] };
          break;
        }
      }
    }
  }
  const postWipeDiffs = [];
  for (const [name, pair] of Object.entries(postWipe)) {
    if (JSON.stringify(pair.ref) !== JSON.stringify(pair.new)) postWipeDiffs.push(name);
  }
  const statusMismatches = log.filter((l) => l.refStatus !== l.newStatus);

  const declaredNotes = {
    sysInfo: 'dbSize/dbSizeBytes يقيسان ملف قاعدة كل نظام (يختلفان فيزيائيًا) — بقية الحقول تُقارن.',
    counters: 'id وتواريخ صفوف العدّادات المزروعة تختلف لاختلاف ترتيب الزرع؛ branch_id/type/prefix/last_number/padding تُقارن كاملة.',
    wipeOk: 'backupFile مسار مجلد مؤقت يختلف؛ kept يزيد جداول الدخول auth_* عندنا؛ deleted.sync_id_blocks جدول نطاقات مفاتيح عندنا فقط (100 صف) وعليه عُدّل tablesCleared/rowsDeleted في المقارنة.',
    usersActive: 'عندنا يُقرأ من auth_users والأصل من users — وُحّدت الأسماء في الزرع فطابق الردّ.',
    verifyAdmin: 'عندنا يُقرأ من auth_users (scrypt بملح) والأصل من users — وُحّدت الأسماء/الكلمة في الزرع فطابق الردّ.',
    repairTrackEnable: 'بلا تسجيل سحابي عندنا؛ الردّ طابق رسالة الأصل حين لا يكون ELOS_SYNC_PROXY_URL مضبوطًا.',
  };

  const result = {
    generatedAt: new Date().toISOString(),
    declaredNotes,
    differingSections,
    sectionDiffDetail,
    differingResponses: diffs,
    diffDetail,
    postWipeDiffs,
    postWipe,
    restampDiag,
    statusMismatches,
    sections,
    responses: Object.fromEntries(Object.entries(responseMap).map(([k, p]) => [k, { ref: normalize(k, p.a), new: normalize(k, p.b) }])),
    log,
  };
  fs.writeFileSync(path.join(OUT, 'misc-ops.json'), JSON.stringify(result, null, 2));
  console.log = quiet;
  console.log(JSON.stringify({
    differingSections,
    sectionDiffDetail,
    differingResponses: diffs,
    diffDetail,
    postWipeDiffs,
    restampDiag,
    statusMismatches,
    sectionSizes: Object.fromEntries(Object.entries(sections).map(([k, v]) => [k, v.ref.length])),
  }, null, 2));
  refSys.close();
  newSys.close();
  process.exit(0);
})().catch((e) => { console.error('FATAL', e && e.stack || e); process.exit(1); });
