'use strict';
/**
 * Parity check for `POST repair-part-sale` (db.js:27525-27813):
 *   seller validation (resolvePosSeller), client/supplier exclusivity,
 *   raw 404 supplier error, part/qty/ticket/held checks, loss policy, VAT
 *   via vatConfig, full sale (split payment + trade_in skip + note + stamp +
 *   commission + loyalty), duplicate invoice idempotency, supplier sale ledger
 *   (partial / fully paid), wholesale (no loyalty), single payment methods
 *   (bank / trade_in fallback), final DB state comparison.
 */
const fs = require('fs');
const path = require('path');
const ref = require('./lib/boot-ref');
const rebuilt = require('./lib/boot-new');

const OUT = path.join(__dirname, '..', 'evidence', 'scenarios');
fs.mkdirSync(OUT, { recursive: true });

let refSys;
let newSys;

const TS_KEYS = new Set(['created_at', 'updated_at', 'completed_at', 'claimed_at', 'claim_expires_at', 'expires_at', 'closed_at', 'opened_at', 'last_visit', 'returned_at', 'cancelled_at']);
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
  const setS = db.prepare("INSERT OR REPLACE INTO settings (branch_id, key, value, category) VALUES (0, ?, ?, 'general')");
  setS.run('currency', 'EGP');
  setS.run('decimal_places', '2');
  setS.run('vatEnabled', 'true');
  setS.run('vatRate', '14');
  setS.run('loyaltyEnabled', 'true');
  for (const k of ['lossSalePolicy']) {
    try { db.prepare('DELETE FROM settings WHERE key = ?').run(k); } catch (_e) {}
  }

  for (const t of ['held_invoice_events', 'held_invoice_items', 'held_invoices', 'sales_commissions', 'loyalty_transactions',
    'invoice_notes', 'supplier_transactions', 'repair_parts_pos_sales', 'repair_parts_movements',
    'repair_ticket_parts', 'repair_tickets', 'cash_ledger', 'repair_parts', 'clients', 'suppliers',
    'employees', 'payment_wallets']) {
    try { db.prepare(`DELETE FROM ${t}`).run(); } catch (_e) { /* optional */ }
  }
  try {
    db.prepare("DELETE FROM sqlite_sequence WHERE name IN ('held_invoices','held_invoice_items','held_invoice_events','sales_commissions','loyalty_transactions','supplier_transactions','repair_parts_pos_sales','repair_parts_movements','repair_tickets','cash_ledger','repair_parts','clients','suppliers','employees','payment_wallets')").run();
  } catch (_e) {}

  db.prepare("INSERT INTO employees (id, name, job_title, salary, hire_date, status, branch_id, sales_commission_pct) VALUES (1, 'سارة', 'بائعة', 6000, '2025-01-01', 'active', 1, 10)").run();
  db.prepare("INSERT INTO employees (id, name, job_title, salary, hire_date, status, branch_id, sales_commission_pct) VALUES (2, 'موظف قديم', 'بائع', 5000, '2024-01-01', 'inactive', 1, 10)").run();

  db.prepare("INSERT INTO payment_wallets (id, name, type, is_default, is_active, branch_id) VALUES (10, 'الدرج الرئيسي', 'cash', 1, 1, 1)").run();
  db.prepare("INSERT INTO payment_wallets (id, name, type, is_default, is_active, branch_id) VALUES (12, 'فودافون كاش', 'mobile_wallet', 1, 1, 1)").run();
  db.prepare("INSERT INTO payment_wallets (id, name, type, is_default, is_active, branch_id) VALUES (13, 'حساب بنكي', 'bank', 1, 1, 1)").run();
  db.prepare("INSERT INTO payment_wallets (id, name, type, is_default, is_active, branch_id) VALUES (14, 'درج فرع 2', 'cash', 1, 1, 2)").run();

  const part = db.prepare(`INSERT INTO repair_parts (id, name, unit_cost, qty, sell_price, wholesale_price, branch_id)
    VALUES (?, ?, ?, ?, ?, ?, 1)`);
  part.run(1, 'شاشة', 300, 6, 600, 550);
  part.run(2, 'بطارية', 100, 2, 250, 220);
  part.run(3, 'شاحن قديم', 100, 1, 150, 140);
  part.run(4, 'كيبل', 50, 10, 120, 110);

  db.prepare("INSERT INTO repair_tickets (id, ticket_no, customer_name, issue_description, status, branch_id) VALUES (1, 'T-1', 'عميل صيانة', 'شاشة', 'received', 1)").run();
  db.prepare("INSERT INTO repair_ticket_parts (ticket_id, part_id, qty, unit_cost, status, branch_id) VALUES (1, 2, 1, 100, 'reserved', 1)").run();

  db.prepare("INSERT INTO clients (id, name, phone, credit_limit, visit_count, branch_id) VALUES (1, 'أحمد العميل', '01012345678', 0, 0, 1)").run();
  db.prepare("INSERT INTO suppliers (id, name, phone, balance, is_active, branch_id) VALUES (1, 'مورد القطع', '01000000000', 5000, 1, 1)").run();
  db.prepare("INSERT INTO suppliers (id, name, phone, balance, is_active, branch_id) VALUES (2, 'مورد موقوف', '01000000001', 100, 0, 1)").run();

  // فاتورة معلّقة محجوزة على القطعة 3 (شاحن قديم) — الحارس داخل المعاملة يرفض بيعها.
  db.prepare(`INSERT INTO held_invoices (id, branch_id, kind, number, status, source, subtotal, total, qr_token, expires_at, created_at, updated_at)
    VALUES (600, 1, 'sale', 'H-6000', 'open', 'desktop', 150, 150, 'QRHELD600', '2027-01-01 00:00:00', '2026-06-01 10:00:00', '2026-06-01 10:00:00')`).run();
  db.prepare(`INSERT INTO held_invoice_items (held_invoice_id, line_no, kind, item_id, label, qty, base_price, unit_price, discount, reserved)
    VALUES (600, 1, 'repair_part', 3, 'شاحن قديم', 1, 150, 150, 0, 1)`).run();
}

function snapshot(sys) {
  const db = sys === 'ref' ? refSys.ctx.db : newSys.ctx.app.db;
  const q = (sql) => { try { return db.prepare(sql).all(); } catch (_e) { return null; } };
  return norm({
    partSales: q(`SELECT id, part_id, movement_id, quantity, quantity_before, quantity_after, unit_price, total_price, paid_amount, cost_price,
        profit, discount, extra_fees, vat_amount, vat_rate, client_id, buyer_supplier_id, client_name, client_phone, payment_method,
        payment_methods, notes, invoice_number, user_id, username, is_wholesale, branch_id, seller_employee_id, seller_employee_name
        FROM repair_parts_pos_sales ORDER BY id`),
    partMov: q('SELECT id, part_id, type, qty, unit_cost, note, branch_id FROM repair_parts_movements ORDER BY id'),
    ledger: q('SELECT id, kind, amount, ref, note, wallet_type, wallet_id, user_id, username, branch_id FROM cash_ledger ORDER BY id'),
    comm: q('SELECT id, employee_id, employee_name, user_id, invoice_number, sale_type, sale_id, profit_base, commission_pct, commission_amount, entry_type, status FROM sales_commissions ORDER BY id'),
    loyalty: q('SELECT id, client_id, kind, points, ref_type, ref_id, amount_egp, rate_used, note, user_id, username, branch_id FROM loyalty_transactions ORDER BY id'),
    parts: q('SELECT id, qty FROM repair_parts ORDER BY id'),
    clients: q('SELECT id, name, credit_limit, visit_count, loyalty_points FROM clients ORDER BY id'),
    suppliers: q('SELECT id, name, balance, is_active FROM suppliers ORDER BY id'),
    supTx: q('SELECT id, supplier_id, type, amount, balance_before, balance_after, reference_type, reference_id, notes, created_by, branch_id FROM supplier_transactions ORDER BY id'),
    notes: q('SELECT invoice_number, note FROM invoice_notes ORDER BY invoice_number'),
    wallets: q('SELECT id, name, type, is_default, is_active, branch_id FROM payment_wallets ORDER BY id'),
    held: q('SELECT id, status, number FROM held_invoices ORDER BY id'),
    heldItems: q('SELECT id, held_invoice_id, kind, item_id, qty, reserved FROM held_invoice_items ORDER BY id'),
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
  newSys.ctx.app.db.prepare("UPDATE auth_users SET username = 'admin', full_name = 'Auditor' WHERE id = 1").run();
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
    const a = await refSys.call('repair-part-sale', opts);
    const b = await newSys.call('repair-part-sale', opts);
    responseMap[label] = { a, b };
    log.push({ label, route: 'repair-part-sale', refStatus: a.status, newStatus: b.status });
    return { a, b };
  };

  // ── 1) البائع والتحقق العام ──
  await post('badSellerZero', { part_id: 1, quantity: 1, unit_price: 600, seller_employee_id: 0 });
  await post('badSellerStr', { part_id: 1, quantity: 1, unit_price: 600, seller_employee_id: 'abc' });
  await post('inactiveSeller', { part_id: 1, quantity: 1, unit_price: 600, seller_employee_id: 2 });
  await post('clientAndSupplier', { part_id: 1, quantity: 1, unit_price: 600, client_id: 1, supplier_id: 1 });
  await post('supplierMissing', { part_id: 1, quantity: 1, unit_price: 600, supplier_id: 99 });
  await post('supplierInactive', { part_id: 1, quantity: 1, unit_price: 600, supplier_id: 2 });
  await post('missingPartId', { quantity: 1, unit_price: 600 });
  await post('zeroQtySellsOne', { part_id: 1, quantity: 0, unit_price: 600 });
  await post('partMissing', { part_id: 99, quantity: 1, unit_price: 600 });
  await post('qtyOver', { part_id: 1, quantity: 7, unit_price: 600 });
  await post('ticketReserved', { part_id: 2, quantity: 2, unit_price: 250, total_price: 500, paid_amount: 500 });

  // ── 2) سياسة البيع بالخسارة ──
  runBoth("INSERT OR REPLACE INTO settings (branch_id, key, value, category) VALUES (0, 'lossSalePolicy', 'block', 'general')");
  await post('lossBlocked', { part_id: 1, quantity: 1, unit_price: 100, total_price: 100, paid_amount: 100 });
  runBoth("DELETE FROM settings WHERE key = 'lossSalePolicy'");

  // ── 3) المحجوز لفاتورة معلّقة (داخل المعاملة → يُغلَّف برسالة الأصل) ──
  await post('heldReserved', { part_id: 3, quantity: 1, unit_price: 150, total_price: 150, paid_amount: 150 });

  // ── 4) بيعة كاملة: ضريبة + تقسيم محافظ + استبدال (يتجاهل القيد) + ملاحظة + بائع + عمولة + ولاء ──
  const fullPayload = {
    part_id: 1, quantity: 2, unit_price: 600, total_price: 1200, discount: 50, extra_fees: 20,
    paid_amount: 1000, payment_method: 'mixed',
    payment_methods: [
      { method: 'cash', amount: 500 },
      { method: 'mobile_wallet', amount: 300, wallet_id: 12 },
      { method: 'trade_in', amount: 200 },
    ],
    vat_amount: 144.91,
    client_id: 1, client_name: 'أحمد <b>العميل</b>', client_phone: '01012345678',
    seller_employee_id: 1,
    invoice_number: 'RP-1', invoice_note: 'شكراً <script>x</script> على الشراء',
    notes: 'ملاحظة البيع', is_wholesale: false,
  };
  await post('full', fullPayload);
  await post('dupInvoice', fullPayload);

  // ── 5) بيع لمورد: آجل جزئي (دفتر المورد) ثم مدفوع بالكامل ──
  await post('supplierPartial', {
    part_id: 1, quantity: 1, unit_price: 600, total_price: 600, extra_fees: 25,
    paid_amount: 200, payment_method: 'visa', supplier_id: 1,
    invoice_number: 'RP-SUP-1', notes: 'بيع مورد',
  });
  await post('supplierPaid', {
    part_id: 1, quantity: 1, unit_price: 600, total_price: 600,
    paid_amount: 600, payment_method: 'cash', supplier_id: 1,
    invoice_number: 'RP-SUP-2',
  });

  // ── 6) جملة بعميل: لا نقاط ولاء ──
  await post('wholesale', {
    part_id: 1, quantity: 1, unit_price: 550, total_price: 550, paid_amount: 550,
    payment_method: 'instapay', client_id: 1, seller_employee_id: 1,
    invoice_number: 'RP-WH-1', is_wholesale: true,
  });

  // ── 7) بلا فاتورة ولا عميل: paid_amount الافتراضي = الإجمالي + دفع بنكي ──
  await post('defaultPaidBank', { part_id: 4, quantity: 3, unit_price: 120, total_price: 360, payment_method: 'bank' });

  // ── 8) دفع مفرد trade_in: المسار المفرد يقع على cash (سلوك الأصل الحرفي) ──
  await post('singleTradeIn', { part_id: 4, quantity: 1, unit_price: 120, total_price: 120, paid_amount: 120, payment_method: 'trade_in' });

  const stateRef = snapshot('ref');
  const stateNew = snapshot('new');
  const stateEqual = JSON.stringify(stateRef) === JSON.stringify(stateNew);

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

  const stateCounts = {};
  for (const [k, v] of Object.entries(stateRef)) stateCounts[k] = Array.isArray(v) ? v.length : null;

  const result = {
    generatedAt: new Date().toISOString(),
    stateCounts,
    differingResponses: diffs,
    diffDetail,
    statusMismatches,
    stateEqual,
    stateDiff: stateEqual ? null : { ref: stateRef, new: stateNew },
    responses: Object.fromEntries(Object.entries(responseMap).map(([k, p]) => [k, { status: p.a.status, ref: norm(p.a.json), new: norm(p.b.json) }])),
    log,
  };
  fs.writeFileSync(path.join(OUT, 'repair-part-sale.json'), JSON.stringify(result, null, 2));
  console.log = quiet;
  console.log(JSON.stringify({
    differingResponses: diffs,
    diffDetail: diffs.slice(0, 12).reduce((o, k) => { o[k] = diffDetail[k]; return o; }, {}),
    statusMismatches,
    stateEqual,
    calls: log.length,
  }, null, 2));
  if (!stateEqual) {
    const a = stateRef, b = stateNew;
    for (const k of Object.keys(a)) {
      if (JSON.stringify(a[k]) !== JSON.stringify(b[k])) {
        console.log('STATE DIFF TABLE:', k);
        console.log('REF:', JSON.stringify(a[k]));
        console.log('NEW:', JSON.stringify(b[k]));
      }
    }
  }
  refSys.close();
  newSys.close();
  process.exit(0);
})().catch((e) => { console.error('FATAL', e && e.stack || e); process.exit(1); });
