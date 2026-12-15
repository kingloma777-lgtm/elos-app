'use strict';
/**
 * Parity check for the sales-ledger batch (2 routes):
 *   GET item-ledger  — db.js:6861  (6 combos: devices/accessories/repair_parts × sales/purchases)
 *   GET invoices     — db.js:7949  (union of device sales + accessory sales + repair-part sales)
 *
 * Same requests to the reference (`D:/elos-full/db.js`) and to the rebuilt
 * dispatcher, then byte-compare the JSON answers.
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

  // ── users: ref has admin id 1; rebuilt keeps logins in auth_users, but rows
  //    we insert carry user_id = 1 and the legacy `users` FK must resolve.
  db.prepare("INSERT OR IGNORE INTO users (id, username, password_hash, role) VALUES (1, 'admin', 'x', 'admin')").run();

  // ── branches / settings ──
  db.prepare("INSERT OR IGNORE INTO branches (id, code, name, is_hq, is_active) VALUES (1, 'HQ', 'الرئيسية', 1, 1)").run();
  db.prepare("UPDATE branches SET code = 'HQ', name = 'الرئيسية', is_hq = 1, is_active = 1 WHERE id = 1").run();
  db.prepare("INSERT OR REPLACE INTO branches (id, code, name, is_hq, is_active) VALUES (2, 'BR2', 'فرع تاني', 0, 1)").run();
  db.prepare("INSERT OR IGNORE INTO sync_control (id, branch_id) VALUES (1, 1)").run();
  db.prepare("INSERT OR REPLACE INTO settings (branch_id, key, value, category) VALUES (0, 'currency', 'EGP', 'general')").run();
  db.prepare("INSERT OR REPLACE INTO settings (branch_id, key, value, category) VALUES (0, 'decimal_places', '2', 'general')").run();

  // ── clean child tables (same order on both) ──
  for (const t of ['sales', 'purchases', 'purchase_invoices', 'accessory_movements', 'accessories',
    'repair_parts_pos_sales', 'repair_parts_movements', 'repair_parts', 'devices', 'clients', 'suppliers']) {
    try { db.prepare(`DELETE FROM ${t}`).run(); } catch (_e) { /* table optional */ }
  }

  // ── warehouse 1 ──
  db.prepare("INSERT OR IGNORE INTO warehouses (id, name, type, is_active, branch_id) VALUES (1, 'مخزن الأجهزة الرئيسي', 'devices', 1, 1)").run();
  db.prepare("UPDATE warehouses SET name = 'مخزن الأجهزة الرئيسي', type = 'devices', is_active = 1, branch_id = 1 WHERE id = 1").run();

  // ── clients / suppliers ──
  db.prepare("INSERT INTO clients (id, name, phone, branch_id, is_active) VALUES (1, 'عميل أول', '01000000001', 1, 1)").run();
  db.prepare("INSERT INTO suppliers (id, name, phone, branch_id) VALUES (1, 'مورد أول', '01100000001', 1)").run();

  // ── devices: Samsung A1 64 (1,2,4-branch2) + Samsung A2 128 (3) ──
  const dev = db.prepare(`INSERT INTO devices (id, type, model, storage, imei1, short_code, purchase_cost, expected_price, status, quantity, warehouse_id, branch_id, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 1, ?, '2026-01-01 00:00:00')`);
  dev.run(1, 'Samsung', 'A1', '64', '111111111111111', 'D1', 600, 900, 'sold', 1);
  dev.run(2, 'Samsung', 'A1', '64', '222222222222222', 'D2', 500, 800, 'sold', 1);
  dev.run(3, 'Samsung', 'A2', '128', '333333333333333', 'D3', 300, 600, 'sold', 1);
  dev.run(4, 'Samsung', 'A1', '64', '444444444444444', 'D4', 350, 900, 'sold', 2);

  // ── device sales ──
  const sale = db.prepare(`INSERT INTO sales (id, device_id, sell_price, discount, vat_amount, cost_at_sale, status, refund_amount, return_fee, invoice_number, client_id, customer_name, customer_phone, payment_method, paid_now, user_id, username, created_at, branch_id)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'cash', ?, 1, 'admin', ?, ?)`);
  sale.run(1, 1, 1000, 100, 0, 600, 'completed', 0, 0, 'INV-100', 1, 'اسم بيعة', '01000000001', 900, '2026-12-01 10:00:00', 1);
  sale.run(2, 2, 700, 0, 50, 450, 'returned', 700, 20, 'INV-101', null, 'عميل تاني', '01000000002', 700, '2026-11-15 10:00:00', 1);
  sale.run(3, 3, 800, 0, 0, 300, 'completed', 0, 0, 'INV-101', null, null, null, 800, '2026-12-02 09:00:00', 1);
  sale.run(4, 4, 800, 0, 0, 300, 'completed', 0, 0, 'INV-200', null, null, null, 800, '2026-12-03 09:00:00', 2);

  // ── device purchases ──
  const pur = db.prepare(`INSERT INTO purchases (id, device_id, source_type, supplier_id, party_name, total_cost, paid_now, created_at, branch_id)
    VALUES (?, ?, 'vendor', ?, ?, ?, ?, ?, ?)`);
  pur.run(1, 1, 1, 'مورد أول', 600, 400, '2026-12-01 08:00:00', 1);
  pur.run(2, 2, null, 'مورد نقدي', 500, 500, '2026-11-15 08:00:00', 1);
  pur.run(3, 3, 1, 'مورد أول', 300, 100, '2026-12-02 08:00:00', 1);
  pur.run(4, 4, 1, 'مورد أول', 650, 650, '2026-12-03 08:00:00', 2);

  // ── accessories + movements ──
  const acc = db.prepare('INSERT INTO accessories (id, name, category, purchase_price, sale_price, quantity, warehouse_id, branch_id) VALUES (?, ?, ?, ?, ?, ?, 1, 1)');
  acc.run(1, 'كفر شفاف', 'كفرات', 20, 60, 10);
  acc.run(2, 'شاحن', 'شواحن', 30, 80, 5);
  const am = db.prepare(`INSERT INTO accessory_movements (id, accessory_id, type, quantity, quantity_before, quantity_after, unit_price, total_price, paid_amount, cost_at_sale, returned_quantity, status, return_fee, invoice_number, reference_type, reference_id, supplier_id, client_id, client_name, client_phone, payment_method, user_id, username, created_at, branch_id)
    VALUES (?, ?, ?, ?, 10, 8, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 'admin', ?, 1)`);
  am.run(1, 1, 'sale', -2, 50, 100, 100, 20, 0, 'completed', 0, 'INV-100', null, null, null, 1, 'عميل إكسسوار', '01000000003', 'cash', '2026-12-01 11:00:00');
  am.run(2, 1, 'sale', -3, 60, 180, 180, 20, 1, 'completed', 0, 'INV-102', null, null, null, null, 'عميل جزئي', '01000000004', 'cash', '2026-12-04 11:00:00');
  am.run(3, 2, 'sale', -1, 80, 80, 80, 30, 0, 'returned', 5, 'INV-103', null, null, null, null, 'عميل إكسسوار', '01000000003', 'cash', '2026-11-20 11:00:00');
  am.run(4, 1, 'purchase', 5, 20, 100, 0, null, 0, 'completed', 0, null, 'invoice', 1, 1, null, null, null, 'cash', '2026-12-01 09:00:00');
  am.run(5, 2, 'purchase', 2, 30, 60, 60, null, 0, 'completed', 0, null, null, null, null, null, null, null, 'cash', '2026-12-02 09:00:00');
  db.prepare("INSERT INTO purchase_invoices (id, invoice_number, supplier_id, invoice_date, total_amount, paid_amount, status, branch_id) VALUES (1, 'PUR-1', 1, '2026-12-01', 200, 100, 'completed', 1)").run();

  // ── repair parts + pos sales + movements ──
  db.prepare("INSERT INTO repair_parts (id, name, category, sku, unit_cost, sell_price, qty, warehouse_id, branch_id) VALUES (1, 'شاشة', 'شاشات', 'RP1', 100, 200, 10, 1, 1)").run();
  const rps = db.prepare(`INSERT INTO repair_parts_pos_sales (id, part_id, quantity, unit_price, total_price, paid_amount, cost_price, profit, returned_quantity, status, return_fee, invoice_number, client_name, client_phone, payment_method, user_id, username, created_at, branch_id)
    VALUES (?, 1, ?, 200, ?, ?, 100, 0, ?, ?, ?, ?, ?, ?, 'cash', 1, 'admin', ?, 1)`);
  rps.run(1, 1, 200, 200, 0, 'completed', 0, 'INV-101', 'عميل قطع', '01000000005', '2026-12-02 10:00:00');
  rps.run(2, 2, 400, 400, 1, 'completed', 0, 'INV-104', 'عميل قطع', '01000000005', '2026-12-05 10:00:00');
  rps.run(3, 1, 200, 200, 0, 'returned', 10, 'INV-105', null, null, '2026-11-25 09:00:00');
  const rpm = db.prepare(`INSERT INTO repair_parts_movements (id, part_id, type, qty, unit_cost, supplier_id, note, created_at, branch_id)
    VALUES (?, 1, ?, ?, ?, ?, '', ?, 1)`);
  rpm.run(1, 'in', 5, 90, 1, '2026-12-01 09:00:00');
  rpm.run(2, 'in', 3, 80, null, '2026-12-02 09:00:00');
  rpm.run(3, 'consume', 1, 100, null, '2026-12-03 09:00:00');
}

(async () => {
  const quiet = console.log;
  refSys = ref.boot();
  newSys = rebuilt.boot();
  await refSys.loginAsAdmin();
  await newSys.loginAsAdmin();
  console.log = () => {};

  seed('ref');
  seed('new');

  const dbA = refSys.ctx.db;
  const dbB = newSys.ctx.app.db;
  const counts = (db) => {
    const out = {};
    for (const t of ['sales', 'purchases', 'accessories', 'accessory_movements', 'repair_parts_pos_sales', 'repair_parts_movements', 'invoices']) {
      try { out[t] = db.prepare(`SELECT COUNT(*) c FROM ${t}`).get().c; } catch (_e) { out[t] = null; }
    }
    return out;
  };
  const before = { ref: counts(dbA), new: counts(dbB) };

  const responseMap = {};
  const log = [];
  const both = async (label, route) => {
    const a = await refSys.call(route);
    const b = await newSys.call(route);
    responseMap[label] = { a, b };
    log.push({ label, route, refStatus: a.status, newStatus: b.status });
    return { a, b };
  };

  // ── item-ledger: 6 combos + filters + validations ──
  await both('ilDevSales', 'item-ledger?kind=devices&side=sales&id=Samsung%7CA1%7C64');
  await both('ilDevSalesRange', 'item-ledger?kind=devices&side=sales&id=Samsung%7CA1%7C64&from=2026-12-01&to=2026-12-01');
  await both('ilDevSalesNone', 'item-ledger?kind=devices&side=sales&id=Apple%7CiPhone%7C256');
  await both('ilDevPurch', 'item-ledger?kind=devices&side=purchases&id=Samsung%7CA1%7C64');
  await both('ilAccSales1', 'item-ledger?kind=accessories&side=sales&id=1');
  await both('ilAccSales2', 'item-ledger?kind=accessories&side=sales&id=2');
  await both('ilAccPurch1', 'item-ledger?kind=accessories&side=purchases&id=1');
  await both('ilAccPurch2', 'item-ledger?kind=accessories&side=purchases&id=2');
  await both('ilPartSales', 'item-ledger?kind=repair_parts&side=sales&id=1');
  await both('ilPartPurch', 'item-ledger?kind=repair_parts&side=purchases&id=1');
  await both('ilAccNoId', 'item-ledger?kind=accessories&side=sales');
  await both('ilPartNoId', 'item-ledger?kind=repair_parts&side=purchases');
  await both('ilDefaults', 'item-ledger?kind=wat&side=nowhere&id=Samsung%7CA1%7C64');
  await both('ilBadDates', 'item-ledger?kind=devices&side=sales&id=Samsung%7CA1%7C64&from=xx&to=yy');
  await both('ilAccNoRows', 'item-ledger?kind=accessories&side=sales&id=999');

  // ── invoices ──
  await both('invAll', 'invoices');
  await both('invRange', 'invoices?from=2026-12-01&to=2026-12-02');
  await both('invDay', 'invoices?from=2026-12-05&to=2026-12-05');
  await both('invSearchName', 'invoices?search=' + encodeURIComponent('شاحن'));
  await both('invSearchCustomer', 'invoices?search=' + encodeURIComponent('عميل قطع'));
  await both('invSearchNumber', 'invoices?search=INV-100');
  await both('invSearchModel', 'invoices?search=A2');
  await both('invSearchClient', 'invoices?search=' + encodeURIComponent('عميل أول'));
  await both('invBranch2', 'invoices?branch_scope=2');
  await both('invBranchAll', 'invoices?branch_scope=all');

  const after = { ref: counts(dbA), new: counts(dbB) };
  const readOnly = JSON.stringify(before) === JSON.stringify(after);

  // ── compare ──
  const diffs = [];
  const diffDetail = {};
  for (const [k, pair] of Object.entries(responseMap)) {
    const ra = { status: pair.a.status, json: pair.a.json };
    const rb = { status: pair.b.status, json: pair.b.json };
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
    readOnly: { ok: readOnly, before, after },
    responses: Object.fromEntries(Object.entries(responseMap).map(([k, p]) => [k, { status: p.a.status, ref: p.a.json, new: p.b.json }])),
    log,
  };
  fs.writeFileSync(path.join(OUT, 'sales-ledger.json'), JSON.stringify(result, null, 2));
  console.log = quiet;
  console.log(JSON.stringify({
    differingResponses: diffs,
    diffDetail,
    statusMismatches,
    readOnly: result.readOnly,
    calls: log.length,
  }, null, 2));
  refSys.close();
  newSys.close();
  process.exit(0);
})().catch((e) => { console.error('FATAL', e && e.stack || e); process.exit(1); });
