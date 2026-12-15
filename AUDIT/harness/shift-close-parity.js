'use strict';
/**
 * Parity check for `POST shift-close` (db.js:20004-21200):
 *   full shift closing from the cash ledger (sales/accessory/repair/reversals/
 *   commissions/client payments/wallet transfers/money transfers/safe withdraw
 *   surplus/POS purchase expense/deposits/withdraws/cash difference) + stamping
 *   + user_shifts closing + negative-safe guard (block rollback & allow_warn) +
 *   deferred-only shift + repeated-close rejection.
 *
 * Same request sequence against the reference (D:/elos-full/db.js) and the
 * rebuilt dispatcher; responses compared after masking timestamps; final DB
 * state is compared as well.
 */
const fs = require('fs');
const path = require('path');
const ref = require('./lib/boot-ref');
const rebuilt = require('./lib/boot-new');

const OUT = path.join(__dirname, '..', 'evidence', 'scenarios');
fs.mkdirSync(OUT, { recursive: true });

let refSys;
let newSys;

const TS_KEYS = new Set(['created_at', 'updated_at', 'closed_at', 'opened_at', 'claimed_at', 'completed_at']);
function norm(v, key) {
  if (Array.isArray(v)) return v.map((x) => norm(x));
  if (v && typeof v === 'object') {
    const o = {};
    for (const k of Object.keys(v).sort()) {
      if (TS_KEYS.has(k)) o[k] = v[k] == null ? v[k] : '<ts>';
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
  for (const k of ['safeNegativePolicy', '__safe_guard_batch']) {
    try { db.prepare('DELETE FROM settings WHERE key = ?').run(k); } catch (_e) {}
  }

  for (const t of ['shift_closings', 'user_shifts', 'cash_ledger', 'safe_transactions', 'safe_negative_events',
    'sales', 'devices', 'payment_wallets']) {
    try { db.prepare(`DELETE FROM ${t}`).run(); } catch (_e) { /* optional */ }
  }
  try {
    db.prepare("DELETE FROM sqlite_sequence WHERE name IN ('shift_closings','user_shifts','cash_ledger','safe_transactions','safe_negative_events','payment_wallets','sales','devices')").run();
  } catch (_e) {}

  db.prepare("INSERT OR IGNORE INTO warehouses (id, name, type, is_active, branch_id) VALUES (1, 'مخزن الأجهزة الرئيسي', 'devices', 1, 1)").run();
  db.prepare(`INSERT INTO devices (id, type, model, storage, color, condition, imei1, purchase_cost, expected_price, wholesale_price, status, warehouse_id, branch_id, created_at)
    VALUES (1, 'Apple', 'iPhone 13', '128', 'أسود', 'used', '356000000000001', 9000, 11500, 11000, 'sold', 1, 1, '2026-01-01 00:00:00')`).run();
  db.prepare(`INSERT INTO devices (id, type, model, storage, color, condition, imei1, purchase_cost, expected_price, wholesale_price, status, warehouse_id, branch_id, created_at)
    VALUES (2, 'Apple', 'iPhone 12', '64', 'أبيض', 'used', '356000000000002', 6000, 8000, 7500, 'sold', 1, 1, '2026-01-01 00:00:00')`).run();

  // محافظ: 10 كاش افتراضية · 11 كاش إضافية · 12 محفظة إلكترونية · 13 بنك · 14 كاش فرع 2
  db.prepare("INSERT INTO payment_wallets (id, name, type, is_default, is_active, branch_id) VALUES (10, 'الدرج الرئيسي', 'cash', 1, 1, 1)").run();
  db.prepare("INSERT INTO payment_wallets (id, name, type, is_default, is_active, branch_id) VALUES (11, 'درج إضافي', 'cash', 0, 1, 1)").run();
  db.prepare("INSERT INTO payment_wallets (id, name, type, is_default, is_active, branch_id) VALUES (12, 'فودافون كاش', 'mobile_wallet', 1, 1, 1)").run();
  db.prepare("INSERT INTO payment_wallets (id, name, type, is_default, is_active, branch_id) VALUES (13, 'حساب بنكي', 'bank', 1, 1, 1)").run();
  db.prepare("INSERT INTO payment_wallets (id, name, type, is_default, is_active, branch_id) VALUES (14, 'درج فرع 2', 'cash', 1, 1, 2)").run();

  // رصيد الخزنة الافتتاحي (كاش)
  db.prepare(`INSERT INTO safe_transactions (type, amount, category, description, payment_method, wallet_type, wallet_id, branch_id)
    VALUES ('deposit', 100000, 'رصيد افتتاحي', 'رصيد اختباري', 'cash', 'cash', 10, 1)`).run();

  // شفتات مفتوحة: (1/1) المستخدم 1 على الفرع 1 · (1/2) نفس المستخدم فرع 2 · (2/1) مستخدم تاني فرع 1
  const ins = db.prepare(`INSERT INTO user_shifts (user_id, username, opened_at, opening_balance, status, branch_id)
    VALUES (?, ?, '2026-06-01 09:00:00', 0, 'open', ?)`);
  ins.run(1, 'admin', 1);
  ins.run(1, 'admin', 2);
  ins.run(2, 'cashier', 1);
}

function snapshot(sys) {
  const db = sys === 'ref' ? refSys.ctx.db : newSys.ctx.app.db;
  const q = (sql) => { try { return db.prepare(sql).all(); } catch (_e) { return null; } };
  return norm({
    closings: q('SELECT * FROM shift_closings ORDER BY id'),
    ledger: q('SELECT id, kind, amount, ref, note, category, wallet_type, wallet_id, user_id, username, shift_id, branch_id FROM cash_ledger ORDER BY id'),
    shifts: q('SELECT id, user_id, username, opening_balance, closing_balance, status, shift_closing_id, branch_id FROM user_shifts ORDER BY id'),
    safe: q('SELECT id, type, amount, category, description, payment_method, reference_type, reference_id, created_by, wallet_type, wallet_id, branch_id FROM safe_transactions ORDER BY id'),
    negative: q('SELECT id, safe_tx_id, wallet_type, wallet_id, balance_after FROM safe_negative_events ORDER BY id'),
    policy: q("SELECT branch_id, key, value FROM settings WHERE key IN ('safeNegativePolicy','__safe_guard_batch') ORDER BY branch_id, key"),
    wallets: q('SELECT id, name, type, is_default, is_active, branch_id FROM payment_wallets ORDER BY id'),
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
  // توحيد اسم المستخدم مع المرجع (admin) — الاسم بيُكتب في closed_by/created_by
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
  const post = async (label, body) => {
    const opts = { method: 'POST', body };
    const a = await refSys.call('shift-close', opts);
    const b = await newSys.call('shift-close', opts);
    responseMap[label] = { a, b };
    log.push({ label, route: 'shift-close', refStatus: a.status, newStatus: b.status });
    return { a, b };
  };

  // صف دفتر درج في القاعدتين (created_at صريح أو datetime('now','localtime'))
  const ledger = (o) => {
    const r = Object.assign({
      kind: 'in', amount: 0, ref: 'sale', note: null, category: null,
      wallet_type: 'cash', wallet_id: 10, user_id: 1, username: 'admin',
      branch_id: 1, created_at: "'2026-06-01 10:00:00'",
    }, o);
    runBoth(`INSERT INTO cash_ledger(kind, amount, ref, note, category, wallet_type, wallet_id, user_id, username, branch_id, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ${r.created_at})`,
    r.kind, r.amount, r.ref, r.note, r.category, r.wallet_type, r.wallet_id, r.user_id, r.username, r.branch_id);
  };

  // ── 1) درج فارغ ──
  await post('empty', {});

  // ── 2) صفوف الشفت الكامل (user 1 / branch 1) ──
  ledger({ kind: 'in', amount: 10000, ref: 'sale', wallet_type: 'cash', wallet_id: 10 });
  ledger({ kind: 'out', amount: 1000, ref: 'return', wallet_type: 'cash', wallet_id: 10 });
  ledger({ kind: 'in', amount: 5000, ref: 'sale', wallet_type: 'mobile_wallet', wallet_id: 12 });
  ledger({ kind: 'in', amount: 2000, ref: 'accessory_sale_1', wallet_type: 'cash', wallet_id: 10 });
  ledger({ kind: 'out', amount: 500, ref: 'accessory_return', wallet_type: 'cash', wallet_id: 10 });
  ledger({ kind: 'in', amount: 1200, ref: 'repair_part_sale_9', wallet_type: 'bank', wallet_id: 13 });
  ledger({ kind: 'out', amount: 300, ref: 'sale_edit_reversal', category: 'sale_edit:accessory', wallet_type: 'cash', wallet_id: 10 });
  ledger({ kind: 'out', amount: 700, ref: 'sale_edit_reversal', category: 'sale_edit:repair_part', wallet_type: 'bank', wallet_id: 13 });
  ledger({ kind: 'out', amount: 800, ref: 'sale_edit_reversal', wallet_type: 'cash', wallet_id: 10 });
  ledger({ kind: 'in', amount: 250, ref: 'money_transfer_commission_1', wallet_type: 'cash', wallet_id: 10 });
  ledger({ kind: 'in', amount: 3000, ref: 'client_payment_5', wallet_type: 'cash', wallet_id: 10 });
  ledger({ kind: 'in', amount: 1500, ref: 'client_payment_6', wallet_type: 'mobile_wallet', wallet_id: 12 });
  ledger({ kind: 'out', amount: 1000, ref: 'wallet_transfer', wallet_type: 'cash', wallet_id: 10 });
  ledger({ kind: 'in', amount: 1000, ref: 'wallet_transfer', wallet_type: 'mobile_wallet', wallet_id: 12 });
  ledger({ kind: 'in', amount: 300, ref: 'safe_withdraw', note: 'سحب لشراء جهاز من زبون (HP-1)', wallet_type: 'cash', wallet_id: 10 });
  ledger({ kind: 'in', amount: 100, ref: 'safe_withdraw', note: 'تحويل لدرج الكاش', wallet_type: 'cash', wallet_id: 11 });
  ledger({ kind: 'out', amount: 2000, ref: 'money_transfer_out_1', wallet_type: 'cash', wallet_id: 10 });
  ledger({ kind: 'in', amount: 2000, ref: 'money_transfer_in_1', wallet_type: 'mobile_wallet', wallet_id: 12 });
  ledger({ kind: 'in', amount: 600, ref: 'deposit', category: 'ربح صافي', wallet_type: 'cash', wallet_id: 10 });
  ledger({ kind: 'in', amount: 900, ref: 'deposit', category: 'إيداع', wallet_type: 'cash', wallet_id: 10 });
  // خارج النطاق: مستخدم تاني على نفس الفرع + نفس المستخدم على فرع تاني
  ledger({ kind: 'in', amount: 333, ref: 'sale', user_id: 2, username: 'cashier', branch_id: 1 });
  ledger({ kind: 'in', amount: 444, ref: 'sale', user_id: 1, branch_id: 2, wallet_id: 14 });

  const fullPayload = {
    shift_date: '2026-06-01',
    sales_count: 2, sales_cash: 10000, sales_card: 5000, sales_transfer: 0,
    deposits_count: 1, deposits_total: 900,
    withdraws_count: 1, withdraws_total: 200,
    returns_count: 1, returns_total: 1000, returns_total_cash: 1000,
    pos_purchases_count: 1, pos_purchases_total: 500, pos_purchases_cash: 500,
    safe_withdraws_total: 400, safe_withdraws_cash: 400,
    client_payments_cash: 3000, client_payments_mobile: 1500,
    transfer_commissions_total: 250,
    final_cash: 12650, final_mobile: 7750, final_bank: 0,
    cash_verified: true, actual_cash: 12000,
    notes: 'ملاحظة التقفيل',
  };
  await post('full', fullPayload);

  // ── 3) تقفيلة مكررة بنفس الأرقام ──
  await post('repeat', fullPayload);

  // ── 4) حارس الرصيد السالب: منع (500 + تراجع كامل) ──
  ledger({ kind: 'in', amount: 1000, ref: 'sale', wallet_type: 'cash', wallet_id: 10, created_at: "datetime('now','localtime')" });
  const bigWithdraw = {
    shift_date: '2026-06-01', sales_count: 1, sales_cash: 1000,
    withdraws_count: 1, withdraws_total: 200000,
    withdraws_details: [{ amount: 200000, category: 'مصروف كبير' }],
  };
  await post('guardBlock', bigWithdraw);

  // ── 5) نفس التقفيلة بعد تحويل السياسة إلى allow_warn ──
  runBoth("INSERT OR REPLACE INTO settings (branch_id, key, value, category) VALUES (0, 'safeNegativePolicy', 'allow_warn', 'general')");
  await post('guardWarn', bigWithdraw);

  // ── 6) شفت بمبيعات آجلة بس (بلا صفوف درج جديدة) ──
  runBoth(`INSERT INTO sales (device_id, sell_price, discount, cost_at_sale, status, invoice_number, paid_now, user_id, created_at, branch_id)
    VALUES (2, 5000, 0, 4000, 'completed', 'INV-DEF', 0, 1, datetime('now','localtime'), 1)`);
  await post('deferredOnly', { shift_date: '2026-06-01', sales_count: 1 });

  // ── الحالة النهائية ──
  const stateRef = snapshot('ref');
  const stateNew = snapshot('new');
  const stateEqual = JSON.stringify(stateRef) === JSON.stringify(stateNew);

  // ── المقارنة ──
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
  fs.writeFileSync(path.join(OUT, 'shift-close.json'), JSON.stringify(result, null, 2));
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
