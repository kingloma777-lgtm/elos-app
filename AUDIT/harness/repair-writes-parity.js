'use strict';
/**
 * Parity check for the repair writes: the same requests to the reference
 * (`D:/elos-full/db.js`) and to the rebuilt dispatcher, then the same rows.
 *
 * Both systems get:
 *   1. a repair part (qty 5, cost 100, sell 150) and a technician (10%)
 *   2. POST /repairs with package_price 1000 and a 200 deposit
 *   3. POST /repairs/:id/payments 800
 *   4. PUT  /repairs/:id/total_cost 1000
 *   5. a reserved part (2) + PUT status delivered
 *   6. POST /repairs/close-day
 * Rows compared: ticket, payments, invoice, part qty, commission, safe rows.
 */
const fs = require('fs');
const path = require('path');
const ref = require('./lib/boot-ref');
const rebuilt = require('./lib/boot-new');

const OUT = path.join(__dirname, '..', 'evidence', 'scenarios');
fs.mkdirSync(OUT, { recursive: true });

const TICKET = {
  customer_name: 'عميل تكافؤ',
  customer_phone: '01000000000',
  device_category: 'mobile',
  device_brand: 'Samsung',
  device_model: 'A55',
  issue_description: 'شاشة مكسورة',
  package_price: 1000,
  deposit_amount: 200,
  deposit_wallet_type: 'cash',
  assigned_tech_name: 'فني أحمد',
};

function seed(sys) {
  const db = sys === 'ref' ? refSys.ctx.db : newSys.ctx.app.db;
  db.prepare("INSERT INTO repair_parts (name, qty, unit_cost, sell_price, branch_id) VALUES ('شاشة', 5, 100, 150, 1)").run();
  const cols = db.prepare('PRAGMA table_info(employees)').all().map((c) => c.name);
  const hire = cols.includes('hire_date') ? '2026-01-01' : null;
  if (hire) {
    db.prepare("INSERT INTO employees (name, status, repair_commission_pct, hire_date, branch_id) VALUES ('فني أحمد','active',10,?,1)").run(hire);
  } else {
    db.prepare("INSERT INTO employees (name, status, repair_commission_pct, branch_id) VALUES ('فني أحمد','active',10,1)").run();
  }
}

let refSys;
let newSys;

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

  const tA = await A('repairs', { method: 'POST', body: TICKET });
  const tB = await B('repairs', { method: 'POST', body: TICKET });

  const pA = await A(`repairs/${tA.json.id}/payments`, { method: 'POST', body: { amount: 800, method: 'cash' } });
  const pB = await B(`repairs/${tB.json.id}/payments`, { method: 'POST', body: { amount: 800, method: 'cash' } });

  const cA = await A(`repairs/${tA.json.id}/total_cost`, { method: 'PUT', body: { total_cost: 1000 } });
  const cB = await B(`repairs/${tB.json.id}/total_cost`, { method: 'PUT', body: { total_cost: 1000 } });

  const dbA = refSys.ctx.db;
  const dbB = newSys.ctx.app.db;
  dbA.prepare("INSERT INTO repair_ticket_parts (ticket_id, part_id, qty, unit_cost, unit_price, status, branch_id) VALUES (?, 1, 2, 100, 150, 'reserved', 1)").run(tA.json.id);
  dbB.prepare("INSERT INTO repair_ticket_parts (ticket_id, part_id, qty, unit_cost, unit_price, status, branch_id) VALUES (?, 1, 2, 100, 150, 'reserved', 1)").run(tB.json.id);

  const dA = await A(`repairs/${tA.json.id}/status`, { method: 'PUT', body: { status: 'delivered' } });
  const dB = await B(`repairs/${tB.json.id}/status`, { method: 'PUT', body: { status: 'delivered' } });

  // كاش افتتاحي حتى يُسمح بترحيل التقفيل (سياسة الرصيد السالب).
  dbA.prepare("INSERT INTO safe_transactions (type, amount, category, description, payment_method, wallet_type, branch_id) VALUES ('deposit', 500, 'افتتاحي', 'رصيد افتتاحي', 'cash', 'cash', 1)").run();
  dbB.prepare("INSERT INTO safe_transactions (type, amount, category, description, payment_method, wallet_type, branch_id) VALUES ('deposit', 500, 'افتتاحي', 'رصيد افتتاحي', 'cash', 'cash', 1)").run();
  const clA = await A('repairs/close-day', { method: 'POST', body: {} });
  const clB = await B('repairs/close-day', { method: 'POST', body: {} });

  // ── بيع قطعة غيار من نقطة البيع ────────────────────────────────────
  const psBody = {
    part_id: 1, quantity: 1, unit_price: 150, total_price: 150, paid_amount: 150,
    payment_method: 'cash', invoice_number: 'POS-RP-1',
  };
  const psA = await A('repair-part-sale', { method: 'POST', body: psBody });
  const psB = await B('repair-part-sale', { method: 'POST', body: psBody });
  const posRows = (db) => db.prepare('SELECT quantity, quantity_before, quantity_after, unit_price, total_price, paid_amount, cost_price, profit, vat_amount, vat_rate, payment_method FROM repair_parts_pos_sales ORDER BY id').all();
  const posDrawer = (db) => db.prepare("SELECT kind, amount, wallet_type FROM cash_ledger WHERE ref LIKE 'repair_part_sale_%' ORDER BY id").all();

  const tickets = (db) => db.prepare('SELECT status, total_cost, discount_type, discount_value, branch_id FROM repair_tickets ORDER BY id').all();
  const pays = (db) => db.prepare('SELECT kind, amount, method, wallet_type FROM repair_payments ORDER BY id').all();
  const inv = (db) => db.prepare('SELECT subtotal_labor, subtotal_parts, total, paid_total, remaining FROM repair_invoices ORDER BY id').all();
  const comm = (db) => db.prepare('SELECT entry_type, status, commission_base, commission_pct, commission_amount FROM technician_commissions ORDER BY id').all();
  const part = (db) => db.prepare("SELECT qty FROM repair_parts WHERE id = 1").get();
  const safe = (db) => db.prepare("SELECT type, wallet_type, amount, category FROM safe_transactions WHERE reference_type IN ('repair_day_closing') ORDER BY id").all();
  const closing = (db) => db.prepare('SELECT collections, cash_total, mobile_wallet_total, bank_total, parts_cost FROM repair_day_closings ORDER BY id').all();

  console.log = quiet;
  // ── صيغة الدليل القياسية (شكل فقط — السيناريو والمقارنات كما هي) ──
  // build-parity-map.js يتجاهل أي دليل بلا generatedAt حديث، ويعدّ النظيف
  // فقط differingResponses فارغة وبلا statusMismatches وstateEqual.
  // القيم هنا محسوبة من الأزواج المقارَنة أصلًا في هذا الملف، لا مُدّعاة:
  // الردود = statuses + payments + delivered + partSale، والحالة = صفوف
  // ticket/paymentsTable/invoice/commission/part/safe/closing وصفوف partSale.
  const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const responsePairs = {
    statuses: [[tA.status, pA.status, cA.status, dA.status, clA.status], [tB.status, pB.status, cB.status, dB.status, clB.status]],
    payments: [pA.json, pB.json],
    delivered: [dA.json && dA.json.status, dB.json && dB.json.status],
    partSaleStatus: [psA.status, psB.status],
    partSaleResponse: [psA.json, psB.json],
  };
  const differingResponses = Object.entries(responsePairs)
    .filter(([, [a, b]]) => !eq(a, b)).map(([k]) => k);
  const log = [
    { label: 'create', route: 'repairs', refStatus: tA.status, newStatus: tB.status },
    { label: 'payment', route: 'repairs/:id/payments', refStatus: pA.status, newStatus: pB.status },
    { label: 'totalCost', route: 'repairs/:id/total_cost', refStatus: cA.status, newStatus: cB.status },
    { label: 'delivered', route: 'repairs/:id/status', refStatus: dA.status, newStatus: dB.status },
    { label: 'closeDay', route: 'repairs/close-day', refStatus: clA.status, newStatus: clB.status },
    { label: 'partSale', route: 'repair-part-sale', refStatus: psA.status, newStatus: psB.status },
  ];
  const statusMismatches = log.filter((l) => l.refStatus !== l.newStatus);
  const statePairs = [
    [tickets(dbA), tickets(dbB)], [pays(dbA), pays(dbB)], [inv(dbA), inv(dbB)],
    [comm(dbA), comm(dbB)], [part(dbA), part(dbB)], [safe(dbA), safe(dbB)],
    [closing(dbA), closing(dbB)], [posRows(dbA), posRows(dbB)], [posDrawer(dbA), posDrawer(dbB)],
  ];
  const stateEqual = statePairs.every(([a, b]) => eq(a, b));
  const result = {
    generatedAt: new Date().toISOString(),
    differingResponses,
    statusMismatches,
    stateEqual,
    log,
    statuses: { ref: [tA.status, pA.status, cA.status, dA.status, clA.status], new: [tB.status, pB.status, cB.status, dB.status, clB.status] },
    payments: { ref: pA.json, new: pB.json },
    delivered: { ref: dA.json && dA.json.status, new: dB.json && dB.json.status },
    ticket: { ref: tickets(dbA), new: tickets(dbB) },
    paymentsTable: { ref: pays(dbA), new: pays(dbB) },
    invoice: { ref: inv(dbA), new: inv(dbB) },
    commission: { ref: comm(dbA), new: comm(dbB) },
    part: { ref: part(dbA), new: part(dbB) },
    safe: { ref: safe(dbA), new: safe(dbB) },
    closing: { ref: closing(dbA), new: closing(dbB) },
    partSale: {
      status: { ref: psA.status, new: psB.status },
      response: { ref: psA.json, new: psB.json },
      rows: { ref: posRows(dbA), new: posRows(dbB) },
      drawer: { ref: posDrawer(dbA), new: posDrawer(dbB) },
      qty: { ref: part(dbA), new: part(dbB) },
    },
  };
  fs.writeFileSync(path.join(OUT, 'repair-writes.json'), JSON.stringify(result, null, 2));
  console.log(JSON.stringify(result, null, 2));
  refSys.close();
  newSys.close();
  process.exit(0);
})().catch((e) => { console.error('FATAL', e && e.message); process.exit(1); });
