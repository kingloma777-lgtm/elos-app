'use strict';
/**
 * Parity check for purchases-feed + purchases-feed-details (Phase 5).
 * Same seeded rows on both systems, same GET requests, compare responses.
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
  const hasCash = db.prepare("SELECT id FROM payment_wallets WHERE type = 'cash' AND is_default = 1 AND is_active = 1 AND branch_id = 1 LIMIT 1").get();
  if (!hasCash) db.prepare("INSERT INTO payment_wallets (name, type, is_default, is_active, branch_id) VALUES ('كاش', 'cash', 1, 1, 1)").run();

  db.prepare("INSERT INTO suppliers (id, name, phone, branch_id) VALUES (1, 'مورد أ', '01000000001', 1)").run();
  db.prepare("INSERT INTO suppliers (id, name, phone, branch_id) VALUES (2, 'مورد ب', '01000000002', 1)").run();
  db.prepare("INSERT INTO warehouses (id, name, type, is_active, branch_id) VALUES (50, 'المخزن الرئيسي', 'main', 1, 1)").run();

  db.prepare("INSERT INTO devices (id, type, model, storage, color, condition, purchase_cost, expected_price, status, warehouse_id, branch_id) VALUES (1,'موبايل','A55','128','أسود','used',9000,12000,'in_stock',50,1)").run();
  db.prepare("INSERT INTO devices (id, type, model, storage, color, condition, purchase_cost, expected_price, status, warehouse_id, branch_id) VALUES (2,'موبايل','A15','64','أزرق','used',4000,6000,'returned',50,1)").run();

  const insP = db.prepare(`
    INSERT INTO purchases (id, device_id, source_type, party_name, supplier_id, total_cost, paid_now, payment_method,
                           notes, created_at, device_type, device_model, device_color, device_storage, purchase_type, branch_id)
    VALUES (?, ?, 'vendor', ?, ?, ?, ?, 'cash', ?, ?, ?, ?, ?, ?, ?, 1)`);
  insP.run(1, 1, 'مورد أ', 1, 9000, 5000, 'توريدة 1', '2026-12-01 10:00:00', 'موبايل', 'A55', 'أسود', '128', 'quick');
  insP.run(2, 2, 'مورد ب', 2, 4000, 4000, 'توريدة 2', '2026-12-02 10:00:00', 'موبايل', 'A15', 'أزرق', '64', 'invoice');
  insP.run(3, null, 'مورد نقدي', null, 1500, 0, 'توريدة 3', '2026-11-20 09:00:00', 'تابلت', 'Tab S9', 'رمادي', '256', 'quick');

  db.prepare("INSERT INTO purchase_returns (purchase_id, item_type, return_reason, refund_amount, status, created_by, created_at, branch_id) VALUES (2, 'device', 'عيب', 4000, 'completed', 'admin', '2026-12-03 10:00:00', 1)").run();

  db.prepare("INSERT INTO accessories (id, name, category, barcode, brand, purchase_price, sale_price, sell_price, quantity, branch_id) VALUES (1, 'شاحن', 'اكسسوارات', 'BC-1', 'براند', 100, 150, 150, 10, 1)").run();
  const insAm = db.prepare(`
    INSERT INTO accessory_movements (id, accessory_id, type, quantity, quantity_before, quantity_after, unit_price, total_price,
                                     paid_amount, payment_method, reference_type, reference_id, supplier_id, notes, created_at, status, branch_id)
    VALUES (?, ?, 'purchase', ?, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'completed', 1)`);
  insAm.run(1, 1, 10, 10, 100, 1000, 0, 'cash', 'invoice', 1, 1, 'فاتورة', '2026-12-03 11:00:00');
  insAm.run(2, 1, 5, 15, 50, 250, 100, 'cash', 'quick', null, 2, 'توريدة سريعة', '2026-12-04 11:00:00');
  db.prepare("INSERT INTO purchase_invoices (id, invoice_number, supplier_id, invoice_date, total_amount, paid_amount, payment_method, status, branch_id) VALUES (1, 'PI-1', 1, '2026-12-03', 1000, 600, 'cash', 'completed', 1)").run();

  db.prepare("INSERT INTO repair_parts (id, name, category, sku, qty, unit_cost, branch_id) VALUES (1, 'شاشة', 'قطع شاشات', 'SKU1', 6, 200, 1)").run();
  const insM = db.prepare(`
    INSERT INTO repair_parts_movements (id, part_id, type, qty, unit_cost, note, created_at, reference_type, supplier_id, status, branch_id)
    VALUES (?, ?, 'in', ?, ?, ?, ?, ?, ?, 'completed', 1)`);
  insM.run(1, 1, 4, 200, 'توريدة قطع', '2026-12-05 12:00:00', 'quick', 1);
  insM.run(2, 1, 2, 300, 'توريدة قطع 2', '2026-12-06 12:00:00', 'invoice', 2);

  // cash for the guard, then the repair-parts purchase payment
  db.prepare("INSERT INTO safe_transactions (type, amount, category, description, payment_method, wallet_type, created_at, branch_id) VALUES ('deposit', 1000000, 'رصيد افتتاحي', 'رصيد افتتاحي', 'cash', 'cash', '2026-01-01 00:00:00', 1)").run();
  db.prepare("INSERT INTO safe_transactions (type, amount, category, description, payment_method, wallet_type, reference_type, reference_id, created_at, branch_id) VALUES ('purchase', 500, 'مشتريات', 'دفعة قطع غيار', 'cash', 'cash', 'repair_parts_movement', 1, '2026-12-05 13:00:00', 1)").run();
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

  const call = async (sys, route) => {
    const r = await sys.call(route);
    return { status: r.status, json: r.json };
  };
  const A = (route) => call(refSys, route);
  const B = (route) => call(newSys, route);
  const normNew = (v) => JSON.parse(JSON.stringify(v === undefined ? null : v).replace(/AUDITOR/g, 'admin'));
  const errShape = (r) => (r && r.json && r.json.error ? { status: r.status, error: r.json.error } : r);

  const routes = [
    'purchases-feed',
    'purchases-feed?type=device',
    'purchases-feed?type=accessory',
    'purchases-feed?type=repair_part',
    'purchases-feed?supplier=' + encodeURIComponent('مورد أ'),
    'purchases-feed?status=returned',
    'purchases-feed?search=A55',
    'purchases-feed?from=2026-12-01&to=2026-12-31',
    'purchases-feed?page=1&pageSize=2',
    'purchases-feed?page=2&pageSize=2',
    'purchases-feed?pageSize=2&page=3',
    'purchases-feed?stats=true',
    'purchases-feed?stats=true&type=device',
    'purchases-feed?stats=true&from=2026-12-01&to=2026-12-31&supplier=' + encodeURIComponent('مورد ب'),
    'purchases-feed?from=bad-date',
    'purchases-feed-details?kind=device&id=1',
    'purchases-feed-details?kind=accessory&id=1',
    'purchases-feed-details?kind=accessory&id=2',
    'purchases-feed-details?kind=repair_part&id=1',
    'purchases-feed-details?kind=device&id=999',
    'purchases-feed-details?kind=accessory&id=999',
    'purchases-feed-details?kind=repair_part&id=999',
    'purchases-feed-details?kind=unknown&id=1',
    'purchases-feed-details?kind=device',
  ];

  const responses = {};
  const log = [];
  for (const route of routes) {
    const a = await A(route);
    const b = await B(route);
    const key = route;
    responses[key] = { ref: errShape(a), new: errShape({ status: b.status, json: normNew(b.json) }) };
    log.push({ route, refStatus: a.status, newStatus: b.status });
  }

  // Known, deliberate deviation: the reference catches its own 400 throw inside
  // try/catch and answers 500 'تعذّر جلب التفاصيل: undefined' when ?id is missing;
  // the rebuild keeps the validation answer 400 with the real message.
  const KNOWN = new Set(['purchases-feed-details?kind=device']);
  const responseDiffs = [];
  const knownDeviations = [];
  for (const [k, pair] of Object.entries(responses)) {
    if (JSON.stringify(pair.ref) !== JSON.stringify(pair.new)) {
      if (KNOWN.has(k)) knownDeviations.push({ route: k, reason: 'ref 500 (caught own validation) vs new 400', ref: pair.ref, new: pair.new });
      else responseDiffs.push(k);
    }
  }

  const result = {
    generatedAt: new Date().toISOString(),
    differingSections: [],
    differingResponses: responseDiffs,
    knownDeviations,
    responses,
    log,
  };
  fs.writeFileSync(path.join(OUT, 'purchases-feed.json'), JSON.stringify(result, null, 2));
  console.log = quiet;
  console.log(JSON.stringify({
    differingResponses: responseDiffs,
    statusMismatches: log.filter((x) => x.refStatus !== x.newStatus),
    log,
    detail: responseDiffs.reduce((o, k) => { o[k] = responses[k]; return o; }, {}),
  }, null, 2));
  refSys.close();
  newSys.close();
  process.exit(0);
})().catch((e) => { console.error('FATAL', e && e.stack || e); process.exit(1); });
