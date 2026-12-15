'use strict';
/**
 * Parity check for the installments group: the same requests to the reference
 * (`D:/elos-full/db.js`) and to the rebuilt dispatcher, then the same rows.
 *
 * Covers: POST installment-plans · GET installment-plans[/:id] ·
 * POST installment-pay (partial, full, late fee, carry_forward, from_pos) ·
 * POST installment-create (sale + plan + schedule + drawer + commission +
 * idempotency) · POST installment-update (meta + reschedule + refusal after
 * collection) · POST installment-delete (reversal of sale/device/ledger/
 * commission/tombstones) · POST installment-settle (early settlement) ·
 * GET installment-stats · GET installment-due · GET installment-breakdown.
 */
const fs = require('fs');
const path = require('path');
const ref = require('./lib/boot-ref');
const rebuilt = require('./lib/boot-new');

const OUT = path.join(__dirname, '..', 'evidence', 'scenarios');
fs.mkdirSync(OUT, { recursive: true });

function seed(sys, name) {
  const db = sys === 'ref' ? refSys.ctx.db : newSys.ctx.app.db;
  db.prepare("INSERT INTO clients (id, name, phone, branch_id) VALUES (1, 'عميل تكافؤ', '01000000000', 1)").run();
  db.prepare("INSERT INTO devices (id, type, model, storage, color, condition, purchase_cost, expected_price, status, branch_id) VALUES (1,'موبايل','A55','128','أسود','used',9000,12000,'in_stock',1)").run();
  db.prepare("INSERT INTO devices (id, type, model, storage, color, condition, purchase_cost, expected_price, status, branch_id) VALUES (2,'موبايل','A15','64','أزرق','used',4000,6000,'in_stock',1)").run();
  db.prepare("INSERT INTO devices (id, type, model, storage, color, condition, purchase_cost, expected_price, status, branch_id) VALUES (3,'موبايل','S24','256','أبيض','used',20000,25000,'in_stock',1)").run();
  db.prepare("INSERT INTO payment_wallets (name, type, is_default, is_active, branch_id) VALUES ('كاش', 'cash', 1, 1, 1)").run();
  const empId = Number(db.prepare(
    "INSERT INTO employees (name, status, sales_commission_pct, hire_date, branch_id) VALUES ('بائع تكافؤ','active',10,'2026-01-01',1)"
  ).run().lastInsertRowid);
  // link the admin session user to the employee so recordSalesCommission sees it
  if (sys === 'ref') {
    db.prepare('UPDATE users SET employee_id = ? WHERE id = 1').run(empId);
  } else {
    const admin = db.prepare('SELECT id FROM auth_users LIMIT 1').get();
    db.prepare("INSERT OR IGNORE INTO users (id, username, password_hash, role, employee_id) VALUES (?, 'admin', 'x', 'admin', ?)").run(admin.id, empId);
    db.prepare('UPDATE users SET employee_id = ? WHERE id = ?').run(empId, admin.id);
  }
  return { empId };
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
  const dbA = refSys.ctx.db;
  const dbB = newSys.ctx.app.db;

  const log = [];
  const both = async (label, route, opts) => {
    const a = await A(route, opts);
    const b = await B(route, opts);
    log.push({ label, route, refStatus: a.status, newStatus: b.status, refOk: a.json && a.json.ok, newOk: b.json && b.json.ok });
    return { a, b };
  };

  // 1) simple plan
  const plan1 = await both('create-plan', 'installment-plans', {
    method: 'POST',
    body: {
      client_id: 1, total_amount: 900, down_payment: 100, installments_count: 4,
      frequency: 'monthly', start_date: '2026-01-15', invoice_number: 'PLAN-1', device_name: 'موبايل',
    },
  });
  const planIdA = plan1.a.json.id;
  const planIdB = plan1.b.json.id;

  // 2) plan reads
  const listA = await A('installment-plans');
  const listB = await B('installment-plans');
  const listPagedA = await A('installment-plans?limit=2&offset=0');
  const listPagedB = await B('installment-plans?limit=2&offset=0');
  const detailA = await A(`installment-plans/${planIdA}`);
  const detailB = await B(`installment-plans/${planIdB}`);

  // make plan1's second installment overdue with a late fee for deterministic late-fee math
  dbA.prepare('UPDATE installment_plans SET late_fee_per_day = 3 WHERE id = ?').run(planIdA);
  dbA.prepare("UPDATE installment_payments SET due_date = date('now','localtime','-10 day') WHERE plan_id = ? AND installment_number = 2").run(planIdA);
  dbB.prepare('UPDATE installment_plans SET late_fee_per_day = 3 WHERE id = ?').run(planIdB);
  dbB.prepare("UPDATE installment_payments SET due_date = date('now','localtime','-10 day') WHERE plan_id = ? AND installment_number = 2").run(planIdB);

  // 3) partial payment on first installment
  const payA1 = dbA.prepare('SELECT id FROM installment_payments WHERE plan_id = ? AND installment_number = 1').get(planIdA).id;
  const payB1 = dbB.prepare('SELECT id FROM installment_payments WHERE plan_id = ? AND installment_number = 1').get(planIdB).id;
  const ppA = await A(`installment-pay/${payA1}`, { method: 'POST', body: { amount: 150, payment_method: 'cash' } });
  const ppB = await B(`installment-pay/${payB1}`, { method: 'POST', body: { amount: 150, payment_method: 'cash' } });
  log.push({ label: 'pay-partial', refStatus: ppA.status, newStatus: ppB.status });

  // 4) full remainder on first installment (no late fee — not overdue)
  const pfA = await A(`installment-pay/${payA1}`, { method: 'POST', body: { payment_method: 'cash' } });
  const pfB = await B(`installment-pay/${payB1}`, { method: 'POST', body: { payment_method: 'cash' } });
  log.push({ label: 'pay-full', refStatus: pfA.status, newStatus: pfB.status });

  // 5) overdue installment #2: carry forward extra 50 onto #3
  const payA2 = dbA.prepare('SELECT id FROM installment_payments WHERE plan_id = ? AND installment_number = 2').get(planIdA).id;
  const payB2 = dbB.prepare('SELECT id FROM installment_payments WHERE plan_id = ? AND installment_number = 2').get(planIdB).id;
  const cfA = await A(`installment-pay/${payA2}`, { method: 'POST', body: { amount: 250, carry_forward: true, payment_method: 'cash', from_pos: true } });
  const cfB = await B(`installment-pay/${payB2}`, { method: 'POST', body: { amount: 250, carry_forward: true, payment_method: 'cash', from_pos: true } });
  log.push({ label: 'pay-carry', refStatus: cfA.status, newStatus: cfB.status });

  // 6) full contract
  const contractBody = {
    device_id: 1, client_id: 1, months: 12, start_date: '2026-02-01',
    annual_rate: 12, down_payment: 2000, admin_fees: 100, late_fee_per_day: 5,
    principal: 12000, invoice_number: 'INST-P-1', guarantor_name: 'ضامن',
    guarantor_phone: '01111111111', client_national_id: '29001011234567',
    idempotency_key: 'IDEM-P-1',
  };
  const conA = await A('installment-create', { method: 'POST', body: contractBody });
  const conB = await B('installment-create', { method: 'POST', body: contractBody });
  log.push({ label: 'create-contract', refStatus: conA.status, newStatus: conB.status });
  const dupA = await A('installment-create', { method: 'POST', body: contractBody });
  const dupB = await B('installment-create', { method: 'POST', body: contractBody });
  log.push({ label: 'create-contract-dup', refStatus: dupA.status, newStatus: dupB.status });

  const cPlanA = conA.json.id;
  const cPlanB = conB.json.id;

  // 7) update: reschedule before any collection, then meta edit
  const updA = await A(`installment-update/${cPlanA}`, { method: 'POST', body: { months: 10, start_date: '2026-03-01', guarantor_name: 'ضامن معدل', notes: 'عقد معدل' } });
  const updB = await B(`installment-update/${cPlanB}`, { method: 'POST', body: { months: 10, start_date: '2026-03-01', guarantor_name: 'ضامن معدل', notes: 'عقد معدل' } });
  log.push({ label: 'update-reschedule', refStatus: updA.status, newStatus: updB.status });

  // 8) pay first contract installment, then partial second
  const cPayA1 = dbA.prepare('SELECT id FROM installment_payments WHERE plan_id = ? AND installment_number = 1').get(cPlanA).id;
  const cPayB1 = dbB.prepare('SELECT id FROM installment_payments WHERE plan_id = ? AND installment_number = 1').get(cPlanB).id;
  const cp1A = await A(`installment-pay/${cPayA1}`, { method: 'POST', body: { payment_method: 'cash' } });
  const cp1B = await B(`installment-pay/${cPayB1}`, { method: 'POST', body: { payment_method: 'cash' } });
  log.push({ label: 'pay-contract-1', refStatus: cp1A.status, newStatus: cp1B.status });

  // refusal of reschedule after collection
  const refA = await A(`installment-update/${cPlanA}`, { method: 'POST', body: { months: 5 } });
  const refB = await B(`installment-update/${cPlanB}`, { method: 'POST', body: { months: 5 } });
  log.push({ label: 'update-after-collection-refused', refStatus: refA.status, newStatus: refB.status });

  // 9) settle plan1 early (unpaid installments #3/#4 remain, #2 was completed with carry)
  const stA = await A(`installment-settle/${planIdA}`, { method: 'POST', body: { payment_method: 'cash' } });
  const stB = await B(`installment-settle/${planIdB}`, { method: 'POST', body: { payment_method: 'cash' } });
  log.push({ label: 'settle', refStatus: stA.status, newStatus: stB.status });

  // 10) contract on device 3 then delete (no collections) — reversal of every effect
  const c3A = await A('installment-create', { method: 'POST', body: { device_id: 3, client_id: 1, months: 6, start_date: '2026-01-01', down_payment: 3000, principal: 25000, invoice_number: 'INST-DEL' } });
  const c3B = await B('installment-create', { method: 'POST', body: { device_id: 3, client_id: 1, months: 6, start_date: '2026-01-01', down_payment: 3000, principal: 25000, invoice_number: 'INST-DEL' } });
  const delA = await A(`installment-delete/${c3A.json.id}`, { method: 'POST', body: {} });
  const delB = await B(`installment-delete/${c3B.json.id}`, { method: 'POST', body: {} });
  log.push({ label: 'delete-plan', refStatus: delA.status, newStatus: delB.status });
  // delete with collections refused
  const delRefA = await A(`installment-delete/${planIdA}`, { method: 'POST', body: {} });
  const delRefB = await B(`installment-delete/${planIdB}`, { method: 'POST', body: {} });
  log.push({ label: 'delete-with-collections-refused', refStatus: delRefA.status, newStatus: delRefB.status });

  // 11) reads
  const statsA = await A('installment-stats');
  const statsB = await B('installment-stats');
  const dueA = await A('installment-due?scope=all');
  const dueB = await B('installment-due?scope=all');
  const brkA = {};
  const brkB = {};
  for (const kind of ['due_today', 'overdue', 'outstanding', 'collected', 'interest', 'active']) {
    brkA[kind] = (await A(`installment-breakdown?kind=${kind}`)).json;
    brkB[kind] = (await B(`installment-breakdown?kind=${kind}`)).json;
  }

  // ── rows ────────────────────────────────────────────────────────────
  const pick = (rows, cols) => rows.map((r) => Object.fromEntries(cols.map((c) => [c, r[c]])));

  const plans = (db) => pick(db.prepare(`
    SELECT sale_id, sale_type, client_id, total_amount, down_payment, remaining_amount,
           installments_count, installment_amount, frequency, start_date, status, notes, invoice_number,
           interest_method, annual_rate, interest_amount, admin_fees, principal_amount, device_name,
           client_national_id, guarantor_name, guarantor_phone, guarantor_national_id, documents,
           late_fee_per_day, settled_early, idempotency_key, branch_id
    FROM installment_plans ORDER BY id`).all(),
  ['sale_id','sale_type','client_id','total_amount','down_payment','remaining_amount','installments_count','installment_amount','frequency','start_date','status','notes','invoice_number','interest_method','annual_rate','interest_amount','admin_fees','principal_amount','device_name','client_national_id','guarantor_name','guarantor_phone','guarantor_national_id','documents','late_fee_per_day','settled_early','idempotency_key','branch_id']);

  const payments = (db) => pick(db.prepare(`
    SELECT plan_id, installment_number, due_date, amount, paid_amount, payment_method, wallet_type, wallet_id,
           status, notes, late_fee, days_late, branch_id
    FROM installment_payments ORDER BY id`).all(),
  ['plan_id','installment_number','due_date','amount','paid_amount','payment_method','wallet_type','wallet_id','status','notes','late_fee','days_late','branch_id']);

  const collections = (db) => pick(db.prepare(`
    SELECT plan_id, payment_id, amount, late_fee, payment_method, wallet_type, wallet_id, user_id, username, notes, branch_id
    FROM installment_collections ORDER BY id`).all(),
  ['plan_id','payment_id','amount','late_fee','payment_method','wallet_type','wallet_id','user_id','username','notes','branch_id']);

  const reminders = (db) => pick(db.prepare(`
    SELECT title, description, reminder_date, reminder_time, category, priority, status, related_type, related_id
    FROM reminders ORDER BY id`).all(),
  ['title','description','reminder_date','reminder_time','category','priority','status','related_type','related_id']);

  const sales = (db) => pick(db.prepare(`
    SELECT device_id, sell_price, discount, extra_fees, customer_name, customer_phone, client_id,
           paid_now, payment_method, invoice_number, username, cost_at_sale, status, branch_id
    FROM sales ORDER BY id`).all(),
  ['device_id','sell_price','discount','extra_fees','customer_name','customer_phone','client_id','paid_now','payment_method','invoice_number','username','cost_at_sale','status','branch_id']);

  const devices = (db) => pick(db.prepare('SELECT id, status FROM devices ORDER BY id').all(), ['id', 'status']);

  const ledger = (db) => pick(db.prepare(`
    SELECT kind, amount, ref, note, wallet_type, wallet_id, username, branch_id
    FROM cash_ledger ORDER BY id`).all(),
  ['kind','amount','ref','note','wallet_type','wallet_id','username','branch_id']);

  const safe = (db) => pick(db.prepare(`
    SELECT type, amount, category, description, payment_method, wallet_type, wallet_id, reference_type, reference_id, created_by, branch_id
    FROM safe_transactions ORDER BY id`).all(),
  ['type','amount','category','description','payment_method','wallet_type','wallet_id','reference_type','reference_id','created_by','branch_id']);

  const comms = (db) => pick(db.prepare(`
    SELECT employee_id, employee_name, invoice_number, sale_type, sale_id, profit_base, commission_pct,
           commission_amount, entry_type, original_commission_id, status, note
    FROM sales_commissions ORDER BY id`).all(),
  ['employee_id','employee_name','invoice_number','sale_type','sale_id','profit_base','commission_pct','commission_amount','entry_type','original_commission_id','status','note']);

  const tombstones = (db) => {
    try {
      return db.prepare('SELECT table_name, local_id FROM pending_supabase_deletes ORDER BY table_name, local_id').all()
        .map((r) => ({ table_name: r.table_name, local_id: r.local_id }));
    } catch (_) { return null; }
  };

  const sections = {
    plans: { ref: plans(dbA), new: plans(dbB) },
    payments: { ref: payments(dbA), new: payments(dbB) },
    collections: { ref: collections(dbA), new: collections(dbB) },
    reminders: { ref: reminders(dbA), new: reminders(dbB) },
    sales: { ref: sales(dbA), new: sales(dbB) },
    devices: { ref: devices(dbA), new: devices(dbB) },
    ledger: { ref: ledger(dbA), new: ledger(dbB) },
    safe: { ref: safe(dbA), new: safe(dbB) },
    commissions: { ref: comms(dbA), new: comms(dbB) },
    tombstones: { ref: tombstones(dbA), new: tombstones(dbB) },
  };

  // The rebuilt harness logs in as AUDITOR while the reference logs in as admin;
  // normalise that label (and error envelopes, which carry code/details in the
  // rebuilt product) so the comparison is about behaviour and rows only.
  const normNew = (v) => JSON.parse(JSON.stringify(v === undefined ? null : v).replace(/AUDITOR/g, 'admin'));
  for (const name of Object.keys(sections)) sections[name].new = normNew(sections[name].new);

  const differing = [];
  for (const [name, pair] of Object.entries(sections)) {
    if (JSON.stringify(pair.ref) !== JSON.stringify(pair.new)) differing.push(name);
  }

  const errShape = (r) => (r && r.json && r.json.error
    ? { status: r.status, error: r.json.error }
    : (r && r.status !== undefined && r.json === undefined ? r : r));

  const responses = {
    plan1: { ref: plan1.a, new: normNew(plan1.b) },
    list: { ref: { status: listA.status, len: listA.json && listA.json.length }, new: { status: listB.status, len: listB.json && listB.json.length } },
    listPaged: { ref: listPagedA.json, new: normNew(listPagedB.json) },
    detail: { ref: { status: detailA.status, paid_count: detailA.json.paid_count, paid_total: detailA.json.paid_total, payments: detailA.json.payments.length }, new: { status: detailB.status, paid_count: detailB.json.paid_count, paid_total: detailB.json.paid_total, payments: detailB.json.payments.length } },
    payPartial: { ref: ppA.json, new: normNew(ppB.json) },
    payFull: { ref: pfA.json, new: normNew(pfB.json) },
    payCarry: { ref: cfA.json, new: normNew(cfB.json) },
    createContract: { ref: conA.json, new: normNew(conB.json) },
    duplicate: { ref: dupA.json, new: normNew(dupB.json) },
    updateReschedule: { ref: updA.json, new: normNew(updB.json) },
    updateRefused: { ref: errShape(refA), new: errShape(refB) },
    settle: { ref: stA.json, new: normNew(stB.json) },
    deletePlan: { ref: delA.json, new: normNew(delB.json) },
    deleteRefused: { ref: errShape(delRefA), new: errShape(delRefB) },
    stats: { ref: statsA.json, new: normNew(statsB.json) },
    due: { ref: dueA.json, new: normNew(dueB.json) },
    breakdown: { ref: brkA, new: normNew(brkB) },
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
  fs.writeFileSync(path.join(OUT, 'installments.json'), JSON.stringify(result, null, 2));
  console.log = quiet;
  console.log(JSON.stringify({
    differingSections: differing,
    differingResponses: responseDiffs,
    log,
    responseDiffsDetail: responseDiffs.reduce((o, k) => { o[k] = responses[k]; return o; }, {}),
  }, null, 2));
  refSys.close();
  newSys.close();
  process.exit(0);
})().catch((e) => { console.error('FATAL', e && e.stack || e); process.exit(1); });
