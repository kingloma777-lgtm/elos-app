'use strict';
/**
 * Parity check for the purchases writes group:
 *   invoice-number/purchase · purchase-add (supplier / party-name supplier
 *   reuse / guards / attachments) · purchase-edit (update + remove row +
 *   refusal) · purchase-return (settlement refund + normal deduction + double
 *   refusal) · purchase-attachments GET/POST · purchase-orders* (save, list,
 *   get, mark-sent, delete draft/sent, save-after-sent refusal).
 * Same seeded rows on both systems, same requests, compare responses and rows.
 */
const fs = require('fs');
const path = require('path');
const ref = require('./lib/boot-ref');
const rebuilt = require('./lib/boot-new');

const OUT = path.join(__dirname, '..', 'evidence', 'scenarios');
fs.mkdirSync(OUT, { recursive: true });

let refSys;
let newSys;

const DATA_URL = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

function seed(sys) {
  const db = sys === 'ref' ? refSys.ctx.db : newSys.ctx.app.db;
  const hasCash = db.prepare("SELECT id FROM payment_wallets WHERE type = 'cash' AND is_default = 1 AND is_active = 1 AND branch_id = 1 LIMIT 1").get();
  if (!hasCash) db.prepare("INSERT INTO payment_wallets (name, type, is_default, is_active, branch_id) VALUES ('كاش', 'cash', 1, 1, 1)").run();
  const hasWallet = db.prepare("SELECT id FROM payment_wallets WHERE type = 'mobile_wallet' AND is_default = 1 AND is_active = 1 AND branch_id = 1 LIMIT 1").get();
  if (!hasWallet) db.prepare("INSERT INTO payment_wallets (name, type, is_default, is_active, branch_id) VALUES ('محفظة', 'mobile_wallet', 1, 1, 1)").run();

  // opening cash so the negative-balance guard never interferes
  db.prepare("INSERT INTO safe_transactions (type, amount, category, description, payment_method, wallet_type, created_at, branch_id) VALUES ('deposit', 1000000, 'رصيد افتتاحي', 'رصيد افتتاحي', 'cash', 'cash', '2026-01-01 00:00:00', 1)").run();

  db.prepare("INSERT INTO suppliers (id, name, phone, balance, branch_id) VALUES (1, 'مورد أ', '01000000001', 0, 1)").run();
  db.prepare("INSERT INTO suppliers (id, name, phone, balance, branch_id) VALUES (2, 'مورد ب', '01000000002', 10000, 1)").run();
  db.prepare("INSERT INTO suppliers (id, name, phone, balance, branch_id) VALUES (3, 'مورد ج', '01000000003', 0, 1)").run();
  db.prepare("INSERT INTO warehouses (id, name, type, is_active, branch_id) VALUES (50, 'المخزن الرئيسي', 'main', 1, 1)").run();

  const insDev = db.prepare(`INSERT INTO devices (id, type, model, storage, color, condition, purchase_cost, expected_price, status, imei1, imei2, warehouse_id, branch_id)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 50, 1)`);
  insDev.run(1, 'موبايل', 'A55', '128', 'أسود', 'used', 0, 12000, 'in_stock', '111111111111101', null);
  insDev.run(2, 'موبايل', 'A15', '64', 'أزرق', 'used', 0, 6000, 'in_stock', '111111111111102', null);
  insDev.run(3, 'موبايل', 'A35', '128', 'أبيض', 'used', 0, 9000, 'in_stock', '111111111111103', null);
  insDev.run(4, 'موبايل', 'S24', '256', 'رمادي', 'used', 0, 25000, 'in_stock', '111111111111104', null);
  insDev.run(5, 'موبايل', 'M15', '128', 'أسود', 'used', 0, 7000, 'in_stock', '111111111111105', null);
  insDev.run(6, 'موبايل', 'M25', '128', 'أزرق', 'used', 0, 8000, 'in_stock', '111111111111106', null);
  insDev.run(7, 'موبايل', 'A05', '64', 'أسود', 'used', 0, 5000, 'in_stock', '111111111111107', null);
  insDev.run(8, 'موبايل', 'A55', '256', 'أبيض', 'used', 0, 13000, 'in_stock', '111111111111108', null);

  db.prepare("INSERT INTO accessories (id, name, category, barcode, brand, purchase_price, sale_price, sell_price, quantity, supplier_id, branch_id) VALUES (1, 'شاحن', 'اكسسوارات', 'BC-1', 'براند', 100, 150, 150, 20, 1, 1)").run();
  db.prepare("INSERT INTO accessory_movements (id, accessory_id, type, quantity, quantity_before, quantity_after, unit_price, total_price, paid_amount, payment_method, reference_type, supplier_id, notes, created_at, status, branch_id) VALUES (1, 1, 'purchase', 10, 0, 10, 100, 1000, 1000, 'cash', 'quick', 1, 'توريدة', '2026-12-01 10:00:00', 'completed', 1)").run();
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

  const dbA = refSys.ctx.db;
  const dbB = newSys.ctx.app.db;
  const call = async (sys, route, opts) => {
    const r = await sys.call(route, opts);
    return { status: r.status, json: r.json };
  };
  const A = (route, opts) => call(refSys, route, opts);
  const B = (route, opts) => call(newSys, route, opts);
  const log = [];
  const both = async (label, route, opts) => {
    const a = await A(route, opts);
    const b = await B(route, opts);
    log.push({ label, route, refStatus: a.status, newStatus: b.status });
    return { a, b };
  };

  // 1) invoice-number/purchase
  const inv1 = await both('invoice-number-1', 'invoice-number/purchase');
  const inv2 = await both('invoice-number-2', 'invoice-number/purchase');
  const invMissing = await both('invoice-number-missing', 'invoice-number/nope');

  // 2) purchase-add: device 1 with supplier 1 (9000 total, 5000 paid)
  const addBody1 = {
    device_id: 1, supplier_id: 1, total_cost: 9000, paid_now: 5000, payment_method: 'cash',
    device_type: 'موبايل', device_model: 'A55', device_storage: '128', device_color: 'أسود',
    device_condition: 'used', imei1: '111111111111101', expected_price: 12000, ntra_tax: 100,
    purchase_type: 'quick', warehouse_id: 50, notes: 'توريدة أولى',
  };
  const add1 = await both('add-1', 'purchase-add', { method: 'POST', body: addBody1 });

  // 3) purchase-add: device 2 from supplier 2 (4000 total, 4000 paid)
  const add2 = await both('add-2', 'purchase-add', {
    method: 'POST',
    body: { device_id: 2, supplier_id: 2, total_cost: 4000, paid_now: 4000, payment_method: 'cash', device_type: 'موبايل', device_model: 'A15', device_storage: '64', device_color: 'أزرق', device_condition: 'used', imei1: '111111111111102', purchase_type: 'quick' },
  });

  // 4) purchase-add: device 3 with party_name only → creates supplier, remaining 1500
  const add3 = await both('add-3-party-new', 'purchase-add', {
    method: 'POST',
    body: { device_id: 3, party_name: 'مورد جديد', party_phone: '01099999999', total_cost: 2000, paid_now: 500, payment_method: 'cash', device_type: 'موبايل', device_model: 'A35', device_storage: '128', device_color: 'أبيض', device_condition: 'used', imei1: '111111111111103', purchase_type: 'quick' },
  });

  // 5) purchase-add: device 4 same party_name → reuses supplier, remaining 800
  const add4 = await both('add-4-party-reuse', 'purchase-add', {
    method: 'POST',
    body: { device_id: 4, party_name: 'مورد جديد', party_phone: '01099999999', total_cost: 800, paid_now: 0, payment_method: 'credit', device_type: 'موبايل', device_model: 'S24', device_storage: '256', device_color: 'رمادي', device_condition: 'used', imei1: '111111111111104', purchase_type: 'quick' },
  });

  // 6) guards: no supplier/party with remaining; negative balance; zero-cost edit
  const guardNoParty = await both('add-guard-no-party', 'purchase-add', {
    method: 'POST', body: { device_id: 5, total_cost: 1000, paid_now: 400, payment_type: 'quick', purchase_type: 'quick' },
  });
  const guardNeg = await both('add-guard-negative', 'purchase-add', {
    method: 'POST', body: { device_id: 5, supplier_id: 1, total_cost: 1000, paid_now: 2000000, payment_method: 'cash', purchase_type: 'quick' },
  });

  // 7) purchase-add with attachments on device 7
  const addAtt = await both('add-7-attachments', 'purchase-add', {
    method: 'POST',
    body: { device_id: 7, supplier_id: 1, total_cost: 3000, paid_now: 3000, payment_method: 'cash', device_type: 'موبايل', device_model: 'A05', device_storage: '64', device_color: 'أسود', device_condition: 'used', imei1: '111111111111107', purchase_type: 'quick', attachments: [DATA_URL] },
  });
  const attByPurchase = await both('attachments-get-by-purchase', `purchase-attachments?purchase_id=${addAtt.a.json.id}`);
  const attByDevice = await both('attachments-get-by-device', 'purchase-attachments?device_id=7');
  const attReplace = await both('attachments-replace', 'purchase-attachments', { method: 'POST', body: { purchase_id: addAtt.a.json.id, attachments: [DATA_URL, DATA_URL] } });
  // NOTE: the rebuilt call must use its own purchase id
  {
    // redo rebuilt replace with its own id (the both() call above used ref id which matches)
    if (addAtt.a.json.id !== addAtt.b.json.id) {
      const b = await B('purchase-attachments', { method: 'POST', body: { purchase_id: addAtt.b.json.id, attachments: [DATA_URL, DATA_URL] } });
      log.push({ label: 'attachments-replace-new-id', route: 'purchase-attachments', refStatus: attReplace.a.status, newStatus: b.status });
    }
  }
  const attInvalid = await both('attachments-invalid', 'purchase-attachments', { method: 'POST', body: { purchase_id: addAtt.a.json.id, attachments: ['not-a-data-url'] } });
  const attMissing = await both('attachments-missing-purchase', 'purchase-attachments', { method: 'POST', body: { purchase_id: 9999, attachments: [] } });

  // 8) bulk invoice: devices 5 & 6 added then edit removes device 6
  const add5 = await both('add-5-bulk', 'purchase-add', { method: 'POST', body: { device_id: 5, supplier_id: 1, total_cost: 2000, paid_now: 2000, payment_method: 'cash', device_type: 'موبايل', device_model: 'M15', device_storage: '128', device_color: 'أسود', device_condition: 'used', imei1: '111111111111105', purchase_type: 'bulk' } });
  const add6 = await both('add-6-bulk', 'purchase-add', { method: 'POST', body: { device_id: 6, supplier_id: 1, total_cost: 2500, paid_now: 2500, payment_method: 'cash', device_type: 'موبايل', device_model: 'M25', device_storage: '128', device_color: 'أزرق', device_condition: 'used', imei1: '111111111111106', purchase_type: 'bulk' } });

  const p5A = add5.a.json.id; const p5B = add5.b.json.id;
  const p6A = add6.a.json.id; const p6B = add6.b.json.id;
  const editRemoveA = await A('purchase-edit', { method: 'POST', body: { purchase_ids: [p5A, p6A], rows: [{ purchase_id: p5A, total_cost: 2100 }], supplier_id: 1, paid_total: 2100, payment_method: 'cash' } });
  const editRemoveB = await B('purchase-edit', { method: 'POST', body: { purchase_ids: [p5B, p6B], rows: [{ purchase_id: p5B, total_cost: 2100 }], supplier_id: 1, paid_total: 2100, payment_method: 'cash' } });
  log.push({ label: 'edit-remove-row', route: 'purchase-edit', refStatus: editRemoveA.status, newStatus: editRemoveB.status });

  // 9) purchase-edit on purchase 3: raise total 2000→2500, paid 500→1000, change model
  const p3A = add3.a.json.id; const p3B = add3.b.json.id;
  const supNewA = dbA.prepare("SELECT id FROM suppliers WHERE name = 'مورد جديد'").get().id;
  const supNewB = dbB.prepare("SELECT id FROM suppliers WHERE name = 'مورد جديد'").get().id;
  const edit3A = await A('purchase-edit', { method: 'POST', body: { purchase_ids: [p3A], rows: [{ purchase_id: p3A, total_cost: 2500, model: 'A36' }], supplier_id: supNewA, paid_total: 1000, payment_method: 'cash' } });
  const edit3B = await B('purchase-edit', { method: 'POST', body: { purchase_ids: [p3B], rows: [{ purchase_id: p3B, total_cost: 2500, model: 'A36' }], supplier_id: supNewB, paid_total: 1000, payment_method: 'cash' } });
  log.push({ label: 'edit-update', route: 'purchase-edit', refStatus: edit3A.status, newStatus: edit3B.status });

  // edit refusal: paid > total
  const editBadA = await A('purchase-edit', { method: 'POST', body: { purchase_ids: [p3A], rows: [{ purchase_id: p3A, total_cost: 2500 }], supplier_id: supNewA, paid_total: 9999 } });
  const editBadB = await B('purchase-edit', { method: 'POST', body: { purchase_ids: [p3B], rows: [{ purchase_id: p3B, total_cost: 2500 }], supplier_id: supNewB, paid_total: 9999 } });
  log.push({ label: 'edit-paid-over-total-refused', route: 'purchase-edit', refStatus: editBadA.status, newStatus: editBadB.status });

  // 10) purchase-return: purchase 1 (paid 5000, supplier balance 4000+...) refund_cash
  const p1A = add1.a.json.id; const p1B = add1.b.json.id;
  const ret1A = await A('purchase-return', { method: 'POST', body: { purchase_id: p1A, reason: 'عيب مصنع', refund_amount: 9000, settlement_option: 'refund_cash' } });
  const ret1B = await B('purchase-return', { method: 'POST', body: { purchase_id: p1B, reason: 'عيب مصنع', refund_amount: 9000, settlement_option: 'refund_cash' } });
  log.push({ label: 'return-1-refund', route: 'purchase-return', refStatus: ret1A.status, newStatus: ret1B.status });

  // purchase 2: supplier 2 balance 10000 ≥ 4000 → normal deduction keep_credit
  const p2A = add2.a.json.id; const p2B = add2.b.json.id;
  const ret2A = await A('purchase-return', { method: 'POST', body: { purchase_id: p2A, reason: 'خطأ طلب', refund_amount: 4000 } });
  const ret2B = await B('purchase-return', { method: 'POST', body: { purchase_id: p2B, reason: 'خطأ طلب', refund_amount: 4000 } });
  log.push({ label: 'return-2-deduct', route: 'purchase-return', refStatus: ret2A.status, newStatus: ret2B.status });

  const retDupA = await A('purchase-return', { method: 'POST', body: { purchase_id: p2A, reason: 'مرة تانية' } });
  const retDupB = await B('purchase-return', { method: 'POST', body: { purchase_id: p2B, reason: 'مرة تانية' } });
  log.push({ label: 'return-twice-refused', route: 'purchase-return', refStatus: retDupA.status, newStatus: retDupB.status });

  // 11) purchase-orders
  const ordSave1 = await both('order-save-draft', 'purchase-orders-save', {
    method: 'POST',
    body: { orders: [{ supplier_id: 1, notes: 'طلب شهري', show_prices: 1, items: [
      { item_kind: 'accessory', item_ref: '1', name: 'شاحن', qty: 3, source: 'shortage' },
      { item_kind: 'free', name: 'بند حر', details: 'مواصفات', qty: 2 },
    ] }] },
  });
  const ordIdA = ordSave1.a.json.orders[0].id;
  const ordIdB = ordSave1.b.json.orders[0].id;
  const ordList = await both('order-list', 'purchase-orders');
  const ordGetA = await A(`purchase-orders?id=${ordIdA}`);
  const ordGetB = await B(`purchase-orders?id=${ordIdB}`);
  log.push({ label: 'order-get', route: 'purchase-orders?id', refStatus: ordGetA.status, newStatus: ordGetB.status });
  const ordMissing = await both('order-get-missing', 'purchase-orders?id=9999');
  const ordSentA = await A('purchase-orders-mark-sent', { method: 'POST', body: { id: ordIdA, channel: 'service' } });
  const ordSentB = await B('purchase-orders-mark-sent', { method: 'POST', body: { id: ordIdB, channel: 'service' } });
  log.push({ label: 'order-mark-sent', route: 'purchase-orders-mark-sent', refStatus: ordSentA.status, newStatus: ordSentB.status });
  const ordResaveA = await A('purchase-orders-save', { method: 'POST', body: { orders: [{ id: ordIdA, supplier_id: 1, items: [{ item_kind: 'free', name: 'x', qty: 1 }] }] } });
  const ordResaveB = await B('purchase-orders-save', { method: 'POST', body: { orders: [{ id: ordIdB, supplier_id: 1, items: [{ item_kind: 'free', name: 'x', qty: 1 }] }] } });
  log.push({ label: 'order-resave-sent-refused', route: 'purchase-orders-save', refStatus: ordResaveA.status, newStatus: ordResaveB.status });
  const ordDelSentA = await A('purchase-orders-delete', { method: 'POST', body: { id: ordIdA } });
  const ordDelSentB = await B('purchase-orders-delete', { method: 'POST', body: { id: ordIdB } });
  log.push({ label: 'order-delete-sent-cancels', route: 'purchase-orders-delete', refStatus: ordDelSentA.status, newStatus: ordDelSentB.status });

  const ordSave2 = await both('order-save-draft2', 'purchase-orders-save', {
    method: 'POST', body: { orders: [{ supplier_id: null, notes: 'مسودة', items: [{ item_kind: 'free', name: 'بند', qty: 1 }] }] },
  });
  const d2A = ordSave2.a.json.orders[0].id; const d2B = ordSave2.b.json.orders[0].id;
  const ordDelDraftA = await A('purchase-orders-delete', { method: 'POST', body: { id: d2A } });
  const ordDelDraftB = await B('purchase-orders-delete', { method: 'POST', body: { id: d2B } });
  log.push({ label: 'order-delete-draft', route: 'purchase-orders-delete', refStatus: ordDelDraftA.status, newStatus: ordDelDraftB.status });

  const ordBadSave = await both('order-save-empty-refused', 'purchase-orders-save', { method: 'POST', body: { orders: [{ supplier_id: 1, items: [] }] } });
  const ordBadQty = await both('order-save-qty-refused', 'purchase-orders-save', { method: 'POST', body: { orders: [{ supplier_id: 1, items: [{ item_kind: 'free', name: 'x', qty: 0 }] }] } });

  // ── rows ────────────────────────────────────────────────────────────
  const pick = (rows, cols) => rows.map((r) => Object.fromEntries(cols.map((c) => [c, r[c]])));
  const q = (db, sql, cols) => pick(db.prepare(sql).all(), cols);

  const purchaseCols = ['id', 'device_id', 'source_type', 'party_name', 'party_phone', 'supplier_id', 'total_cost', 'paid_now', 'payment_method', 'notes', 'device_type', 'device_model', 'device_color', 'device_storage', 'device_condition', 'imei1', 'imei2', 'battery_health', 'battery_cycles', 'has_box', 'ntra_tax', 'expected_price', 'purchase_type', 'branch_id'];
  const deviceCols = ['id', 'type', 'model', 'storage', 'color', 'condition', 'purchase_cost', 'expected_price', 'status', 'imei1', 'imei2', 'warehouse_id', 'supplier_id', 'notes'];
  const safeCols = ['id', 'type', 'amount', 'category', 'description', 'payment_method', 'wallet_type', 'reference_type', 'reference_id', 'created_by', 'branch_id'];
  const supCols = ['id', 'name', 'phone', 'balance', 'notes', 'branch_id'];
  const supTxCols = ['id', 'supplier_id', 'type', 'amount', 'balance_before', 'balance_after', 'payment_method', 'reference_type', 'reference_id', 'notes', 'created_by'];
  const retCols = ['id', 'purchase_id', 'item_type', 'return_reason', 'refund_amount', 'status', 'branch_id'];
  const ordCols = ['id', 'order_number', 'branch_id', 'supplier_id', 'supplier_name', 'supplier_phone', 'status', 'notes', 'show_prices', 'est_total', 'created_by', 'sent_count', 'last_send_channel'];
  const ordItemCols = ['id', 'order_id', 'line_no', 'item_kind', 'item_ref', 'name', 'details', 'qty', 'last_cost', 'source', 'notes'];
  const attCols = ['id', 'photo_count', 'created_by', 'attachments'];
  const linkCols = ['purchase_id', 'attachment_id'];

  const sections = {
    purchases: { ref: q(dbA, 'SELECT * FROM purchases ORDER BY id', purchaseCols), new: q(dbB, 'SELECT * FROM purchases ORDER BY id', purchaseCols) },
    devices: { ref: q(dbA, 'SELECT * FROM devices ORDER BY id', deviceCols), new: q(dbB, 'SELECT * FROM devices ORDER BY id', deviceCols) },
    safe: { ref: q(dbA, 'SELECT * FROM safe_transactions ORDER BY id', safeCols), new: q(dbB, 'SELECT * FROM safe_transactions ORDER BY id', safeCols) },
    suppliers: { ref: q(dbA, 'SELECT * FROM suppliers ORDER BY id', supCols), new: q(dbB, 'SELECT * FROM suppliers ORDER BY id', supCols) },
    supplierTransactions: { ref: q(dbA, 'SELECT * FROM supplier_transactions ORDER BY id', supTxCols), new: q(dbB, 'SELECT * FROM supplier_transactions ORDER BY id', supTxCols) },
    purchaseReturns: { ref: q(dbA, 'SELECT * FROM purchase_returns ORDER BY id', retCols), new: q(dbB, 'SELECT * FROM purchase_returns ORDER BY id', retCols) },
    purchaseOrders: { ref: q(dbA, 'SELECT * FROM purchase_orders ORDER BY id', ordCols), new: q(dbB, 'SELECT * FROM purchase_orders ORDER BY id', ordCols) },
    purchaseOrderItems: { ref: q(dbA, 'SELECT * FROM purchase_order_items ORDER BY id', ordItemCols), new: q(dbB, 'SELECT * FROM purchase_order_items ORDER BY id', ordItemCols) },
    attachments: { ref: q(dbA, 'SELECT * FROM device_purchase_attachments ORDER BY id', attCols), new: q(dbB, 'SELECT * FROM device_purchase_attachments ORDER BY id', attCols) },
    attachmentLinks: { ref: q(dbA, 'SELECT * FROM device_purchase_attachment_links ORDER BY purchase_id', linkCols), new: q(dbB, 'SELECT * FROM device_purchase_attachment_links ORDER BY purchase_id', linkCols) },
  };

  const normNew = (v) => JSON.parse(JSON.stringify(v === undefined ? null : v).replace(/AUDITOR/g, 'admin'));
  for (const name of Object.keys(sections)) sections[name].new = normNew(sections[name].new);
  const differing = [];
  for (const [name, pair] of Object.entries(sections)) {
    if (JSON.stringify(pair.ref) !== JSON.stringify(pair.new)) differing.push(name);
  }

  const errShape = (r) => (r && r.json && r.json.error ? { status: r.status, error: r.json.error } : r);
  const N = (r) => errShape({ status: r.status, json: normNew(r.json) });

  const responses = {
    inv1: { ref: N(inv1.a), new: N(inv1.b) },
    inv2: { ref: N(inv2.a), new: N(inv2.b) },
    invMissing: { ref: N(invMissing.a), new: N(invMissing.b) },
    add1: { ref: N(add1.a), new: N(add1.b) },
    add2: { ref: N(add2.a), new: N(add2.b) },
    add3: { ref: N(add3.a), new: N(add3.b) },
    add4: { ref: N(add4.a), new: N(add4.b) },
    guardNoParty: { ref: N(guardNoParty.a), new: N(guardNoParty.b) },
    guardNeg: { ref: N(guardNeg.a), new: N(guardNeg.b) },
    addAtt: { ref: N(addAtt.a), new: N(addAtt.b) },
    attByPurchase: { ref: N(attByPurchase.a), new: N(attByPurchase.b) },
    attByDevice: { ref: N(attByDevice.a), new: N(attByDevice.b) },
    attReplace: { ref: N(attReplace.a), new: N(attReplace.b) },
    attInvalid: { ref: N(attInvalid.a), new: N(attInvalid.b) },
    attMissing: { ref: N(attMissing.a), new: N(attMissing.b) },
    add5: { ref: N(add5.a), new: N(add5.b) },
    add6: { ref: N(add6.a), new: N(add6.b) },
    editRemove: { ref: N(editRemoveA), new: N(editRemoveB) },
    edit3: { ref: N(edit3A), new: N(edit3B) },
    editBad: { ref: N(editBadA), new: N(editBadB) },
    ret1: { ref: N(ret1A), new: N(ret1B) },
    ret2: { ref: N(ret2A), new: N(ret2B) },
    retDup: { ref: N(retDupA), new: N(retDupB) },
    ordSave1: { ref: N(ordSave1.a), new: N(ordSave1.b) },
    ordList: { ref: N(ordList.a), new: N(ordList.b) },
    ordGet: { ref: N(ordGetA), new: N(ordGetB) },
    ordMissing: { ref: N(ordMissing.a), new: N(ordMissing.b) },
    ordSent: { ref: N(ordSentA), new: N(ordSentB) },
    ordResave: { ref: N(ordResaveA), new: N(ordResaveB) },
    ordDelSent: { ref: N(ordDelSentA), new: N(ordDelSentB) },
    ordSave2: { ref: N(ordSave2.a), new: N(ordSave2.b) },
    ordDelDraft: { ref: N(ordDelDraftA), new: N(ordDelDraftB) },
    ordBadSave: { ref: N(ordBadSave.a), new: N(ordBadSave.b) },
    ordBadQty: { ref: N(ordBadQty.a), new: N(ordBadQty.b) },
    log,
  };

  const responseDiffs = [];
  for (const [k, pair] of Object.entries(responses)) {
    if (k === 'log') continue;
    if (JSON.stringify(pair.ref) !== JSON.stringify(pair.new)) responseDiffs.push(k);
  }

  const result = {
    generatedAt: new Date().toISOString(),
    differingSections: differing,
    differingResponses: responseDiffs,
    sections,
    responses,
  };
  fs.writeFileSync(path.join(OUT, 'purchases-writes.json'), JSON.stringify(result, null, 2));
  console.log = quiet;
  console.log(JSON.stringify({
    differingSections: differing,
    differingResponses: responseDiffs,
    statusMismatches: log.filter((x) => x.refStatus !== x.newStatus),
    log,
    responseDiffsDetail: responseDiffs.reduce((o, k) => { o[k] = responses[k]; return o; }, {}),
  }, null, 2));
  refSys.close();
  newSys.close();
  process.exit(0);
})().catch((e) => { console.error('FATAL', e && e.stack || e); process.exit(1); });
