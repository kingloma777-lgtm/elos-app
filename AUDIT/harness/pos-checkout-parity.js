'use strict';
/**
 * Parity check for `POST pos-checkout` (db.js:7666-7945):
 *   validation + raw errors, loss-sale policy, credit limit, stock/held/repair
 *   reservations, full multi-item checkout (device + accessory split payment +
 *   repair part) with VAT/commission/loyalty/ledger/client visit/note,
 *   duplicate invoice idempotency, supplier sale ledger, held-invoice checkout
 *   (mismatch, success, duplicate), final DB state comparison.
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
    'invoice_notes', 'supplier_transactions', 'sales', 'accessory_movements', 'repair_parts_pos_sales', 'repair_parts_movements',
    'repair_ticket_parts', 'repair_tickets', 'cash_ledger', 'devices', 'accessories', 'repair_parts', 'clients', 'suppliers',
    'employees', 'payment_wallets']) {
    try { db.prepare(`DELETE FROM ${t}`).run(); } catch (_e) { /* optional */ }
  }
  try {
    db.prepare("DELETE FROM sqlite_sequence WHERE name IN ('held_invoices','held_invoice_items','held_invoice_events','sales','sales_commissions','loyalty_transactions','supplier_transactions','accessory_movements','repair_parts_pos_sales','repair_parts_movements','cash_ledger','devices','accessories','repair_parts','clients','suppliers','employees','payment_wallets')").run();
  } catch (_e) {}

  db.prepare("INSERT OR IGNORE INTO warehouses (id, name, type, is_active, branch_id) VALUES (1, 'مخزن الأجهزة الرئيسي', 'devices', 1, 1)").run();
  db.prepare("INSERT INTO employees (id, name, job_title, salary, hire_date, status, branch_id, sales_commission_pct) VALUES (1, 'سارة', 'بائعة', 6000, '2025-01-01', 'active', 1, 10)").run();
  db.prepare("INSERT INTO employees (id, name, job_title, salary, hire_date, status, branch_id, sales_commission_pct) VALUES (2, 'موظف قديم', 'بائع', 5000, '2024-01-01', 'inactive', 1, 10)").run();

  db.prepare("INSERT INTO payment_wallets (id, name, type, is_default, is_active, branch_id) VALUES (10, 'الدرج الرئيسي', 'cash', 1, 1, 1)").run();
  db.prepare("INSERT INTO payment_wallets (id, name, type, is_default, is_active, branch_id) VALUES (12, 'فودافون كاش', 'mobile_wallet', 1, 1, 1)").run();
  db.prepare("INSERT INTO payment_wallets (id, name, type, is_default, is_active, branch_id) VALUES (13, 'حساب بنكي', 'bank', 1, 1, 1)").run();
  db.prepare("INSERT INTO payment_wallets (id, name, type, is_default, is_active, branch_id) VALUES (14, 'درج فرع 2', 'cash', 1, 1, 2)").run();

  const dev = db.prepare(`INSERT INTO devices (id, type, model, storage, color, condition, imei1, purchase_cost, expected_price, wholesale_price, status, warehouse_id, branch_id, held_invoice_id, created_at)
    VALUES (?, ?, ?, ?, ?, 'used', ?, ?, ?, ?, ?, 1, 1, ?, '2026-01-01 00:00:00')`);
  dev.run(1, 'Apple', 'iPhone 13', '128', 'أسود', '356000000000001', 9000, 12000, 11000, 'in_stock', null);
  dev.run(2, 'Apple', 'iPhone 12', '64', 'أبيض', '356000000000002', 5000, 8000, 7000, 'in_stock', null);
  dev.run(3, 'Apple', 'iPhone 11', '64', 'أحمر', '356000000000003', 4000, 5000, 4500, 'sold', null);
  dev.run(4, 'Apple', 'iPhone 14', '128', 'أزرق', '356000000000004', 8000, 10000, 9500, 'reserved', 500);
  dev.run(5, 'Samsung', 'A54', '128', 'أسود', '356000000000005', 6000, 7500, 7000, 'in_stock', null);

  db.prepare(`INSERT INTO accessories (id, name, purchase_price, sale_price, sell_price, wholesale_price, quantity, branch_id)
    VALUES (1, 'جراب سيليكون', 100, 250, 250, 220, 10, 1)`).run();
  db.prepare(`INSERT INTO accessories (id, name, purchase_price, sale_price, sell_price, wholesale_price, quantity, branch_id)
    VALUES (2, 'شاحن', 50, 120, 120, 100, 1, 1)`).run();
  db.prepare(`INSERT INTO repair_parts (id, name, unit_cost, qty, sell_price, wholesale_price, branch_id)
    VALUES (1, 'شاشة', 300, 5, 600, 550, 1)`).run();
  db.prepare(`INSERT INTO repair_parts (id, name, unit_cost, qty, sell_price, wholesale_price, branch_id)
    VALUES (2, 'بطارية', 100, 2, 250, 220, 1)`).run();
  db.prepare("INSERT INTO repair_tickets (id, ticket_no, customer_name, issue_description, status, branch_id) VALUES (1, 'T-1', 'عميل صيانة', 'شاشة', 'received', 1)").run();
  db.prepare("INSERT INTO repair_ticket_parts (ticket_id, part_id, qty, unit_cost, status, branch_id) VALUES (1, 2, 1, 100, 'reserved', 1)").run();

  db.prepare("INSERT INTO clients (id, name, phone, credit_limit, visit_count, branch_id) VALUES (1, 'أحمد العميل', '01012345678', 1000, 0, 1)").run();
  db.prepare("INSERT INTO clients (id, name, phone, credit_limit, visit_count, branch_id) VALUES (2, 'عميل نقدي', '01111111111', 0, 0, 1)").run();
  db.prepare("INSERT INTO suppliers (id, name, phone, balance, is_active, branch_id) VALUES (1, 'مورد الأجهزة', '01000000000', 5000, 1, 1)").run();
  db.prepare("INSERT INTO suppliers (id, name, phone, balance, is_active, branch_id) VALUES (2, 'مورد موقوف', '01000000001', 100, 0, 1)").run();

  db.prepare(`INSERT INTO held_invoices (id, branch_id, kind, number, status, source, subtotal, total, qr_token, claimed_by_user_id, claimed_by_name, expires_at, created_at, updated_at)
    VALUES (500, 1, 'sale', 'H-5000', 'claimed', 'desktop', 10000, 10000, 'QRHELD500', 1, 'admin', '2027-01-01 00:00:00', '2026-06-01 10:00:00', '2026-06-01 10:00:00')`).run();
  db.prepare(`INSERT INTO held_invoice_items (held_invoice_id, line_no, kind, item_id, label, imei1, qty, base_price, unit_price, discount, reserved)
    VALUES (500, 1, 'device', 4, 'Apple iPhone 14 128', '356000000000004', 1, 10000, 10000, 0, 1)`).run();
}

function snapshot(sys) {
  const db = sys === 'ref' ? refSys.ctx.db : newSys.ctx.app.db;
  const q = (sql) => { try { return db.prepare(sql).all(); } catch (_e) { return null; } };
  return norm({
    sales: q(`SELECT id, device_id, sell_price, discount, extra_fees, vat_amount, vat_rate, customer_name, customer_phone, client_id,
        buyer_supplier_id, paid_now, payment_method, payment_methods, invoice_number, user_id, username, cost_at_sale, is_wholesale,
        status, branch_id, seller_employee_id, seller_employee_name FROM sales ORDER BY id`),
    accMov: q(`SELECT id, accessory_id, type, quantity, quantity_before, quantity_after, unit_price, total_price, paid_amount, discount,
        extra_fees, vat_amount, vat_rate, client_id, buyer_supplier_id, client_name, client_phone, payment_method, payment_methods, notes,
        invoice_number, user_id, username, cost_at_sale, is_wholesale, branch_id, seller_employee_id, seller_employee_name
        FROM accessory_movements ORDER BY id`),
    partSales: q(`SELECT id, part_id, movement_id, quantity, quantity_before, quantity_after, unit_price, total_price, paid_amount, cost_price,
        profit, discount, extra_fees, vat_amount, vat_rate, client_id, buyer_supplier_id, client_name, client_phone, payment_method,
        payment_methods, notes, invoice_number, user_id, username, is_wholesale, branch_id, seller_employee_id, seller_employee_name
        FROM repair_parts_pos_sales ORDER BY id`),
    partMov: q('SELECT id, part_id, type, qty, unit_cost, note, branch_id FROM repair_parts_movements ORDER BY id'),
    ledger: q('SELECT id, kind, amount, ref, note, wallet_type, wallet_id, user_id, username, branch_id FROM cash_ledger ORDER BY id'),
    comm: q('SELECT id, employee_id, employee_name, user_id, invoice_number, sale_type, sale_id, profit_base, commission_pct, commission_amount, entry_type, status FROM sales_commissions ORDER BY id'),
    loyalty: q('SELECT id, client_id, kind, points, ref_type, ref_id, amount_egp, rate_used, note, user_id, username, branch_id FROM loyalty_transactions ORDER BY id'),
    devices: q('SELECT id, status, held_invoice_id, warehouse_id, branch_id FROM devices ORDER BY id'),
    accessories: q('SELECT id, quantity FROM accessories ORDER BY id'),
    parts: q('SELECT id, qty FROM repair_parts ORDER BY id'),
    clients: q('SELECT id, name, credit_limit, visit_count, loyalty_points FROM clients ORDER BY id'),
    suppliers: q('SELECT id, name, balance, is_active FROM suppliers ORDER BY id'),
    supTx: q('SELECT id, supplier_id, type, amount, balance_before, balance_after, reference_type, reference_id, notes, created_by, branch_id FROM supplier_transactions ORDER BY id'),
    notes: q('SELECT invoice_number, note FROM invoice_notes ORDER BY invoice_number'),
    held: q('SELECT id, status, invoice_number, result_ref, claimed_by_user_id, claim_expires_at FROM held_invoices ORDER BY id'),
    heldItems: q('SELECT id, held_invoice_id, line_no, kind, item_id, qty, reserved, dropped_at FROM held_invoice_items ORDER BY id'),
    heldEvents: q('SELECT id, held_invoice_id, event, actor_user_id, actor_name, actor_source, details FROM held_invoice_events ORDER BY id'),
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
    const a = await refSys.call('pos-checkout', opts);
    const b = await newSys.call('pos-checkout', opts);
    responseMap[label] = { a, b };
    log.push({ label, route: 'pos-checkout', refStatus: a.status, newStatus: b.status });
    return { a, b };
  };

  const dev = (id, price, extra) => Object.assign({ kind: 'device', id, price, discount: 0, extra_fees: 0, amount_paid: price, payment_method: 'cash' }, extra || {});

  // ── 1) تحقق عام ──
  await post('emptyCart', {});
  await post('badSeller', { seller_employee_id: 99, items: [dev(1, 12000)] });
  await post('inactiveSeller', { seller_employee_id: 2, items: [dev(1, 12000)] });
  await post('badClientId', { client_id: 'abc', items: [dev(1, 12000)] });
  await post('supplierAndClient', { supplier_id: 1, client_id: 1, items: [dev(1, 12000)] });
  await post('supplierMissing', { supplier_id: 99, items: [dev(1, 12000)] });
  await post('supplierInactive', { supplier_id: 2, items: [dev(1, 12000)] });
  await post('deviceMissing', { items: [dev(999, 1000)] });
  await post('deviceSold', { items: [dev(3, 5000)] });
  await post('invalidKind', { items: [{ kind: 'x' }] });
  await post('invalidId', { items: [{ kind: 'device', id: 'abc', price: 100 }] });
  await post('invalidPrice', { items: [{ kind: 'device', id: 1, price: 0 }] });

  // ── 2) سياسة البيع بالخسارة ──
  runBoth("INSERT OR REPLACE INTO settings (branch_id, key, value, category) VALUES (0, 'lossSalePolicy', 'block', 'general')");
  await post('lossBlocked', { items: [dev(1, 8000)] });
  await post('lossAccBlocked', { items: [{ kind: 'accessory', accessory_id: 1, quantity: 1, unit_price: 50, total_price: 50, paid_amount: 50 }] });
  runBoth("DELETE FROM settings WHERE key = 'lossSalePolicy'");

  // ── 3) الحد الائتماني + المخزون المحجوز ──
  await post('creditLimit', { client_id: 1, items: [dev(1, 12000, { discount: 500, extra_fees: 100, amount_paid: 500 })] });
  runBoth('UPDATE clients SET credit_limit = 50000 WHERE id = 1');
  await post('accInsufficient', { items: [{ kind: 'accessory', accessory_id: 2, quantity: 2, unit_price: 120, total_price: 240, paid_amount: 240 }] });
  await post('partTicketReserved', { items: [{ kind: 'repair_part', part_id: 2, quantity: 2, unit_price: 250, total_price: 500, paid_amount: 500 }] });
  await post('partMissing', { items: [{ kind: 'repair_part', part_id: 99, quantity: 1, unit_price: 100, total_price: 100, paid_amount: 100 }] });
  await post('accMissing', { items: [{ kind: 'accessory', accessory_id: 99, quantity: 1, unit_price: 100, total_price: 100, paid_amount: 100 }] });

  // ── 4) فاتورة كاملة (جهاز + إكسسوار مقسوم + قطعة غيار) ──
  const fullPayload = {
    invoice_number: 'INV-POS-1',
    client_id: 1,
    customer_name: 'أحمد <b>العميل</b>',
    customer_phone: '01012345678-extra',
    seller_employee_id: 1,
    invoice_note: 'شكراً لزيارتكم <script>x</script>',
    items: [
      dev(1, 12000, { discount: 500, extra_fees: 100, vat_amount: 1412.28, amount_paid: 8000, payment_method: 'cash' }),
      { kind: 'accessory', accessory_id: 1, quantity: 2, unit_price: 250, total_price: 500, discount: 0, extra_fees: 0,
        paid_amount: 500, payment_method: 'mixed',
        payment_methods: [{ method: 'cash', amount: 300 }, { method: 'mobile_wallet', amount: 200 }] },
      { kind: 'repair_part', part_id: 1, quantity: 1, unit_price: 600, total_price: 600, discount: 50, extra_fees: 20,
        paid_amount: 570, payment_method: 'bank' },
    ],
  };
  await post('full', fullPayload);
  await post('dupInvoice', fullPayload);

  // ── 5) بيع لمورد (آجل على دفتر المورد) ──
  await post('supplierSale', {
    invoice_number: 'INV-SUP-1', supplier_id: 1,
    items: [dev(2, 8000, { amount_paid: 3000, payment_method: 'cash' })],
  });

  // ── 6) الفاتورة المعلّقة ──
  await post('heldMismatch', {
    held_invoice_id: 500, invoice_number: 'INV-HELD-1',
    items: [dev(4, 9000, { amount_paid: 9000 })],
  });
  await post('heldBadId', { held_invoice_id: 999, items: [dev(4, 10000)] });
  await post('heldCheckout', {
    held_invoice_id: 500, invoice_number: 'INV-HELD-1',
    items: [dev(4, 10000, { amount_paid: 10000, payment_method: 'cash' })],
  });
  await post('heldDup', {
    held_invoice_id: 500, invoice_number: 'INV-HELD-1',
    items: [dev(4, 10000, { amount_paid: 10000, payment_method: 'cash' })],
  });

  // ── 7) فاتورة بلا عميل/مورد (بيع نقدي مباشر + جملة) ──
  await post('wholesaleCash', {
    invoice_number: 'INV-WH-1',
    items: [dev(5, 7500, { amount_paid: 7500, payment_method: 'cash', is_wholesale: true })],
  });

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
  fs.writeFileSync(path.join(OUT, 'pos-checkout.json'), JSON.stringify(result, null, 2));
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
