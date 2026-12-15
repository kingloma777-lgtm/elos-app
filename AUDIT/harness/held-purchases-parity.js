'use strict';
/**
 * Parity check for the held-purchases batch (db/held-purchases.js):
 *   GET/POST held-purchases · GET held-purchases/:id · GET :id/context
 *   POST :id/pay · POST :id/cancel
 *
 * Same request sequence against the reference (D:/elos-full/db.js) and the
 * rebuilt dispatcher; responses compared after masking volatile fields
 * (timestamps + qr_token). Final DB state is also compared.
 */
const fs = require('fs');
const path = require('path');
const ref = require('./lib/boot-ref');
const rebuilt = require('./lib/boot-new');

const OUT = path.join(__dirname, '..', 'evidence', 'scenarios');
fs.mkdirSync(OUT, { recursive: true });

let refSys;
let newSys;

const TS_KEYS = new Set([
  'created_at', 'updated_at', 'claimed_at', 'claim_expires_at', 'expires_at',
  'completed_at', 'cancelled_at', 'expired_at', 'expiry_warned_at', 'dropped_at',
]);
function norm(v, key) {
  if (Array.isArray(v)) return v.map((x) => norm(x));
  if (v && typeof v === 'object') {
    const o = {};
    for (const k of Object.keys(v).sort()) {
      if (k === 'qr_token') o[k] = v[k] == null ? v[k] : '<tok>';
      else if (TS_KEYS.has(k)) o[k] = v[k] == null ? v[k] : '<ts>';
      else o[k] = norm(v[k], k);
    }
    return o;
  }
  if (typeof v === 'string') return v.replace(/\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}/g, '<ts>');
  return v;
}

function seed(sys) {
  const db = sys === 'ref' ? refSys.ctx.db : newSys.ctx.app.db;
  db.prepare("INSERT OR IGNORE INTO users (id, username, password_hash, role) VALUES (1, 'admin', 'x', 'admin')").run();
  db.prepare("INSERT OR IGNORE INTO branches (id, code, name, is_hq, is_active) VALUES (1, 'HQ', 'الرئيسية', 1, 1)").run();
  db.prepare("INSERT OR REPLACE INTO branches (id, code, name, is_hq, is_active) VALUES (2, 'BR2', 'فرع تاني', 0, 1)").run();
  db.prepare("INSERT OR IGNORE INTO sync_control (id, branch_id) VALUES (1, 1)").run();
  db.prepare("UPDATE sync_control SET branch_id = 1 WHERE id = 1").run();
  db.prepare("INSERT OR REPLACE INTO settings (branch_id, key, value, category) VALUES (0, 'currency', 'EGP', 'general')").run();
  db.prepare("INSERT OR REPLACE INTO settings (branch_id, key, value, category) VALUES (0, 'decimal_places', '2', 'general')").run();
  db.prepare("DELETE FROM settings WHERE key LIKE 'held_invoice_%'").run();

  for (const t of ['held_invoice_events', 'held_invoice_items', 'held_invoices', 'sales', 'purchases',
    'cash_ledger', 'safe_transactions', 'device_blacklist', 'devices', 'employees', 'payment_wallets', 'cloud_members']) {
    try { db.prepare(`DELETE FROM ${t}`).run(); } catch (_e) { /* optional */ }
  }
  try { db.prepare("DELETE FROM sqlite_sequence WHERE name IN ('held_invoices','held_invoice_items','held_invoice_events','devices','purchases','cash_ledger','safe_transactions','payment_wallets')").run(); } catch (_e) {}
  try { db.prepare("DELETE FROM invoice_counters WHERE type IN ('held','held_purchase')").run(); } catch (_e) {}

  db.prepare("INSERT OR IGNORE INTO warehouses (id, name, type, is_active, branch_id) VALUES (1, 'مخزن الأجهزة الرئيسي', 'devices', 1, 1)").run();
  db.prepare("UPDATE warehouses SET name = 'مخزن الأجهزة الرئيسي', type = 'devices', is_active = 1, branch_id = 1 WHERE id = 1").run();

  db.prepare("INSERT INTO employees (id, name, job_title, salary, hire_date, status, branch_id) VALUES (1, 'سارة', 'بائعة', 6000, '2025-01-01', 'active', 1)").run();
  db.prepare("INSERT INTO employees (id, name, job_title, salary, hire_date, status, branch_id) VALUES (2, 'موظف قديم', 'بائع', 5000, '2024-01-01', 'inactive', 1)").run();

  const dev = db.prepare(`INSERT INTO devices (id, type, model, storage, color, condition, imei1, purchase_cost, expected_price, wholesale_price, status, warehouse_id, branch_id, short_code, created_at)
    VALUES (?, ?, ?, ?, ?, 'used', ?, ?, ?, ?, ?, ?, ?, ?, '2026-01-01 00:00:00')`);
  dev.run(1, 'Apple', 'iPhone 13', '128', 'أسود', '356000000000001', 9000, 11500, 11000, 'in_stock', 1, 1, null);
  dev.run(2, 'Apple', 'iPhone 12', '64', 'أبيض', '356000000000002', 6000, 8000, 7500, 'in_stock', 1, 1, null);
  dev.run(3, 'Apple', 'iPhone 11', '64', 'أحمر', '356000000000003', 4000, 5000, 4500, 'sold', 1, 1, null);
  dev.run(4, 'Samsung', 'A1', '64', 'أزرق', '356000000000004', 500, 900, 800, 'in_stock', 2, 2, null);
  dev.run(5, 'Apple', 'iPhone X', '64', 'أسود', '999000000000001', 3000, 4000, 3500, 'in_stock', 1, 1, null);
  dev.run(90, 'Apple', 'iPhone 8', '64', 'فضي', '356000000000090', 2000, 3000, 2800, 'sold', 1, 1, null);
  dev.run(91, 'Apple', 'iPhone 13', '128', 'أبيض', '356000000000091', 8800, 12000, 11500, 'sold', 1, 1, '000100');
  dev.run(92, 'Apple', 'iPhone 13', '128', 'أزرق', '356000000000092', 7000, 10000, 9500, 'in_stock', 1, 2, null);
  db.prepare("INSERT INTO device_blacklist (id, imei, status, reason, device_name) VALUES (1, '999000000000001', 'active', 'مسروق', 'iPhone X')").run();

  const pur = db.prepare(`INSERT INTO purchases (id, device_id, source_type, party_name, total_cost, paid_now, payment_method, device_type, device_model, device_storage, created_at, branch_id)
    VALUES (?, ?, 'vendor', ?, ?, ?, 'cash', 'Apple', 'iPhone 13', '128', ?, ?)`);
  pur.run(100, 1, 'مورد', 9000, 9000, '2026-01-02 00:00:00', 1);
  pur.run(101, 91, 'مورد', 8800, 8800, '2026-01-04 00:00:00', 1);
  pur.run(102, 92, 'مورد', 7000, 7000, '2026-01-05 00:00:00', 2);

  const sale = db.prepare(`INSERT INTO sales (id, device_id, sell_price, discount, cost_at_sale, status, invoice_number, paid_now, created_at, branch_id)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  sale.run(50, 91, 11000, 500, 8800, 'completed', 'INV-50', 10500, '2026-01-03 00:00:00', 1);
  sale.run(51, 91, 12000, 0, 8800, 'returned', 'INV-51', 12000, '2026-01-06 00:00:00', 1);

  db.prepare("INSERT INTO payment_wallets (id, name, type, is_default, is_active, branch_id) VALUES (10, 'الدرج الرئيسي', 'cash', 1, 1, 1)").run();
  db.prepare("INSERT INTO payment_wallets (id, name, type, is_default, is_active, branch_id) VALUES (11, 'درج إضافي', 'cash', 0, 1, 1)").run();
  db.prepare("INSERT INTO payment_wallets (id, name, type, is_default, is_active, branch_id) VALUES (12, 'فودافون كاش', 'mobile_wallet', 0, 1, 1)").run();
  db.prepare("INSERT INTO payment_wallets (id, name, type, is_default, is_active, branch_id) VALUES (13, 'درج فرع 2', 'cash', 1, 1, 2)").run();

  db.prepare(`INSERT INTO safe_transactions (type, amount, category, description, payment_method, wallet_type, branch_id)
    VALUES ('deposit', 50000, 'رصيد افتتاحي', 'رصيد اختباري', 'cash', 'cash', 1)`).run();
}

function snapshot(sys) {
  const db = sys === 'ref' ? refSys.ctx.db : newSys.ctx.app.db;
  const q = (sql) => { try { return db.prepare(sql).all(); } catch (_e) { return null; } };
  return norm({
    held: q('SELECT * FROM held_invoices ORDER BY id'),
    events: q('SELECT * FROM held_invoice_events ORDER BY id'),
    devices: q(`SELECT id, type, model, storage, ram, condition, color, imei1, imei2, purchase_cost, expected_price, wholesale_price, ntra_tax,
        status, battery_health, battery_cycles, has_box, source, source_name, supplier_id, notes, warehouse_id, short_code,
        machine_category, thread_count, power_type, needle_type, motor_condition, branch_id FROM devices ORDER BY id`),
    purchases: q(`SELECT id, device_id, source_type, party_name, party_phone, supplier_id, total_cost, paid_now, payment_method, notes,
        device_type, device_model, device_color, device_storage, device_condition, imei1, imei2, battery_health, battery_cycles, has_box,
        ntra_tax, expected_price, purchase_type, branch_id FROM purchases ORDER BY id`),
    ledger: q('SELECT id, kind, amount, ref, note, wallet_type, wallet_id, user_id, username, branch_id FROM cash_ledger ORDER BY id'),
    safe: q('SELECT id, type, amount, category, description, payment_method, reference_type, reference_id, created_by, wallet_type, wallet_id, branch_id FROM safe_transactions ORDER BY id'),
    wallets: q('SELECT id, name, type, is_default, is_active, branch_id FROM payment_wallets ORDER BY id'),
    counters: q("SELECT branch_id, type, prefix, last_number, padding FROM invoice_counters WHERE type IN ('held','held_purchase') ORDER BY branch_id, type"),
    audit: q("SELECT action, details FROM audit_log WHERE action LIKE 'HELD_%' ORDER BY id"),
  });
}

(async () => {
  const quiet = console.log;
  refSys = ref.boot();
  newSys = rebuilt.boot();
  refSys.ctx.db.prepare("UPDATE users SET display_name = 'Auditor' WHERE id = 1").run();
  await refSys.loginAsAdmin();
  await newSys.loginAsAdmin();
  const auditorId = newSys.ctx.app.db.prepare("SELECT id FROM auth_users WHERE UPPER(username) = 'AUDITOR'").get();
  if (!auditorId || auditorId.id !== 1) throw new Error('rebuilt auditor id is not 1: ' + JSON.stringify(auditorId));
  // توحيد اسم المستخدم مع المرجع (admin) — الاسم بيُكتب في cash_ledger.username
  newSys.ctx.app.db.prepare("UPDATE auth_users SET username = 'admin' WHERE id = 1").run();
  console.log = () => {};

  seed('ref');
  seed('new');

  const runBoth = (sql, ...params) => {
    refSys.ctx.db.prepare(sql).run(...params);
    newSys.ctx.app.db.prepare(sql).run(...params);
  };

  const responseMap = {};
  const log = [];
  const both = async (label, route, opts) => {
    const a = await refSys.call(route, opts);
    const b = await newSys.call(route, opts);
    responseMap[label] = { a, b };
    log.push({ label, route, refStatus: a.status, newStatus: b.status });
    return { a, b };
  };
  const post = (label, route, body) => both(label, route, { method: 'POST', body });
  const v = (imei, extra) => Object.assign({
    type: 'Apple', model: 'iPhone 13', storage: '128', agreed_price: 8500,
    seller_name: 'محمد البائع', seller_phone: '01012345678', imei1: imei, condition: 'used',
  }, extra || {});

  // ── create: validation ──
  await post('cEmpty', 'held-purchases', {});
  await post('cNoType', 'held-purchases', { model: 'X', agreed_price: 100, seller_name: 'أ', seller_phone: '0101234567' });
  await post('cNoModel', 'held-purchases', { type: 'Apple', agreed_price: 100, seller_name: 'أ', seller_phone: '0101234567' });
  await post('cZeroPrice', 'held-purchases', v('359000000000001', { agreed_price: 0 }));
  await post('cNegPrice', 'held-purchases', v('359000000000001', { agreed_price: -5 }));
  await post('cNoSellerName', 'held-purchases', v('359000000000001', { seller_name: '  ' }));
  await post('cShortPhone', 'held-purchases', v('359000000000001', { seller_phone: '123' }));
  await post('cSameImei', 'held-purchases', v('359000000000001', { imei2: '359000000000001' }));
  await post('cBadBattery', 'held-purchases', v('359000000000001', { battery_health: 150 }));
  await post('cBadCondition', 'held-purchases', v('359000000000001', { condition: 'broken' }));
  await post('cBadEmployee', 'held-purchases', v('359000000000001', { seller_employee_id: 99 }));
  await post('cInactiveEmployee', 'held-purchases', v('359000000000001', { seller_employee_id: 2 }));

  // ── create: blacklist + imei conflict ──
  await post('cBlacklisted', 'held-purchases', v('999000000000001'));
  await post('cImeiExists', 'held-purchases', v('356000000000001'));

  // ── create #1 (valid, full fields) + idempotency ──
  await post('c1', 'held-purchases', {
    type: 'Apple', model: 'iPhone 13', storage: '128', ram: '4', color: 'أسود',
    condition: 'like_new', battery_health: 88, battery_cycles: 120, has_box: true,
    agreed_price: 8500, seller_name: 'محمد البائع', seller_phone: '01012345678',
    imei1: '359000000000111', imei2: '359000000000112', notes: 'جهاز نظيف',
    seller_employee_id: 1, client_request_id: 'hp-req-1',
    machine_category: 'sewing', thread_count: 3, power_type: 'electric', needle_type: 'DB', motor_condition: 'good',
  });
  await post('c1Dup', 'held-purchases', { ...v('359000000000199'), client_request_id: 'hp-req-1' });

  // ── create #2 (minimal) ──
  await post('c2', 'held-purchases', v('359000000000121', { model: 'iPhone 12', storage: '64', agreed_price: 4000 }));

  // ── create: imei conflicts with open #1 ──
  await post('cImeiHeld', 'held-purchases', v('359000000000111'));

  // ── create #3 (for blacklist/conflict at pay) ──
  await post('c3', 'held-purchases', v('359000000000301', { agreed_price: 5000 }));

  // ── list + filters ──
  await both('listAll', 'held-purchases');
  await both('listOpen', 'held-purchases?status=open,claimed');
  await both('listQNumber', 'held-purchases?q=HP-0001');
  await both('listQSeller', 'held-purchases?q=' + encodeURIComponent('سارة'));
  await both('listQCustomer', 'held-purchases?q=' + encodeURIComponent('محمد'));

  // ── detail + context ──
  await both('d1', 'held-purchases/1');
  await both('d2', 'held-purchases/2');
  await both('dMissing', 'held-purchases/999');
  await both('dZero', 'held-purchases/0');
  await both('ctx1', 'held-purchases/1/context');

  // ── blacklist at pay ──
  runBoth("INSERT INTO device_blacklist (id, imei, status, reason, device_name) VALUES (50, '359000000000301', 'active', 'مسروق', 'iPhone 13')");
  await post('pay3Blocked', 'held-purchases/3/pay', {});
  await both('d3AfterBlocked', 'held-purchases/3');
  await both('ctx3Blocked', 'held-purchases/3/context');

  // ── imei conflict at pay ──
  runBoth("UPDATE device_blacklist SET status = 'resolved' WHERE id = 50");
  runBoth(`INSERT INTO devices (id, type, model, storage, condition, imei1, status, warehouse_id, branch_id)
    VALUES (500, 'Samsung', 'X', '64', 'used', '359000000000301', 'in_stock', 1, 1)`);
  await post('pay3Conflict', 'held-purchases/3/pay', {});
  await both('ctx3Conflict', 'held-purchases/3/context');

  // ── cancel ──
  await post('cancel1NoReason', 'held-purchases/1/cancel', {});
  await post('cancelMissing', 'held-purchases/999/cancel', { reason: 'x' });
  await post('cancelZero', 'held-purchases/0/cancel', { reason: 'x' });
  await post('cancel1', 'held-purchases/1/cancel', { reason: 'الجهاز اتسرب' });
  await post('cancel1Again', 'held-purchases/1/cancel', { reason: 'x' });
  await both('d1AfterCancel', 'held-purchases/1');

  // ── pay validation on #2 ──
  await post('pay2BadPrice', 'held-purchases/2/pay', { price: 0 });
  await post('pay2BadMethod', 'held-purchases/2/pay', { payment_method: 'crypto' });
  await post('pay2BadExpected', 'held-purchases/2/pay', { expected_price: -1 });
  await post('pay2BadCondition', 'held-purchases/2/pay', { condition: 'broken' });
  runBoth("UPDATE held_invoices SET expires_at = '2026-01-01 00:00:00' WHERE id = 2");
  await post('pay2Expired', 'held-purchases/2/pay', {});
  await both('d2Expired', 'held-purchases/2');

  // ── happy cash pay #4 (drawer 0 → withdraw from safe) ──
  await post('c4', 'held-purchases', {
    type: 'Apple', model: 'iPhone 13', storage: '128', color: 'أسود', condition: 'like_new',
    battery_health: 88, battery_cycles: 120, has_box: true, agreed_price: 8500,
    seller_name: 'محمد البائع', seller_phone: '01012345678', imei1: '359000000000401', imei2: '359000000000402',
    notes: 'جهاز نظيف', seller_employee_id: 1,
  });
  await post('pay4', 'held-purchases/4/pay', { price: 8200, condition: 'used', expected_price: 12000, payment_method: 'cash' });
  await post('pay4Dup', 'held-purchases/4/pay', {});
  await both('d4AfterPay', 'held-purchases/4');
  await both('ctx4AfterPay', 'held-purchases/4/context');
  await both('listAfterPay', 'held-purchases?status=open,claimed,completed,cancelled,expired');

  // ── wallet / bank / card / wallet alias ──
  await post('c5', 'held-purchases', v('359000000000501', { agreed_price: 7000 }));
  await post('pay5Wallet', 'held-purchases/5/pay', { payment_method: 'mobile_wallet' });
  await post('c6', 'held-purchases', v('359000000000502', { agreed_price: 6000 }));
  await post('pay6Bank', 'held-purchases/6/pay', { payment_method: 'bank' });
  await post('cCard', 'held-purchases', v('359000000000504', { agreed_price: 5000 }));
  await post('payCard', 'held-purchases/7/pay', { payment_method: 'card', wallet_id: 12 });
  await post('cWallet', 'held-purchases', v('359000000000505', { agreed_price: 3000 }));
  await post('payWallet', 'held-purchases/8/pay', { payment_method: 'wallet' });
  await post('cBankWrongWallet', 'held-purchases', v('359000000000507', { agreed_price: 2000 }));
  await post('payBankWrongWallet', 'held-purchases/9/pay', { payment_method: 'bank', wallet_id: 12 });

  // ── insufficient funds (cash > safe) ──
  await post('cBig', 'held-purchases', v('359000000000503', { agreed_price: 60000 }));
  await post('payBigInsufficient', 'held-purchases/10/pay', { payment_method: 'cash' });
  await both('dBigAfterFail', 'held-purchases/10');

  // ── brand normalize (iphone → Apple) ──
  await post('cAlias', 'held-purchases', v('359000000000506', { type: 'iphone', model: 'iPhone 11', storage: '64', agreed_price: 3000 }));
  await post('payAliasCash', 'held-purchases/11/pay', { payment_method: 'cash' });

  // ── cancel #12 ──
  await post('c12', 'held-purchases', v('359000000000508', { agreed_price: 1500 }));
  await post('cancel12', 'held-purchases/12/cancel', { reason: 'العميل غيّر رأيه' });
  await post('cancel12Again', 'held-purchases/12/cancel', { reason: 'x' });
  await both('d12AfterCancel', 'held-purchases/12');

  // ── sale-kind held invoice is isolated from purchase routes ──
  runBoth(`INSERT INTO held_invoices (id, branch_id, kind, number, status, source, subtotal, total, qr_token, cancelled_at, created_at, updated_at)
    VALUES (900, 1, 'sale', 'H-9000', 'cancelled', 'desktop', 100, 100, 'SALEQR900', '2026-06-01 11:00:00', '2026-06-01 11:00:00', '2026-06-01 11:00:00')`);
  await both('dSale', 'held-purchases/900');
  await post('cancelSale', 'held-purchases/900/cancel', { reason: 'x' });
  await both('listFinal', 'held-purchases?status=open,claimed,completed,cancelled,expired');

  // ── final state ──
  const stateRef = snapshot('ref');
  const stateNew = snapshot('new');
  const stateEqual = JSON.stringify(stateRef) === JSON.stringify(stateNew);

  // ── compare ──
  const diffs = [];
  const diffDetail = {};
  for (const [k, pair] of Object.entries(responseMap)) {
    const ra = { status: pair.a.status, json: norm(pair.a.json) };
    const rb = { status: pair.b.status, json: norm(pair.b.json) };
    if (JSON.stringify(ra) !== JSON.stringify(rb)) {
      diffs.push(k);
      diffDetail[k] = { ref: ra, new: rb };
    }
  }
  const statusMismatches = log.filter((l) => l.refStatus !== l.newStatus);

  const result = {
    generatedAt: new Date().toISOString(),
    differingResponses: diffs,
    diffDetail,
    statusMismatches,
    stateEqual,
    stateDiff: stateEqual ? null : { ref: stateRef, new: stateNew },
    responses: Object.fromEntries(Object.entries(responseMap).map(([k, p]) => [k, { status: p.a.status, ref: norm(p.a.json), new: norm(p.b.json) }])),
    log,
  };
  fs.writeFileSync(path.join(OUT, 'held-purchases.json'), JSON.stringify(result, null, 2));
  console.log = quiet;
  console.log(JSON.stringify({
    differingResponses: diffs,
    diffDetail: diffs.slice(0, 12).reduce((o, k) => { o[k] = diffDetail[k]; return o; }, {}),
    statusMismatches,
    stateEqual,
    calls: log.length,
  }, null, 2));
  refSys.close();
  newSys.close();
  process.exit(0);
})().catch((e) => { console.error('FATAL', e && e.stack || e); process.exit(1); });
