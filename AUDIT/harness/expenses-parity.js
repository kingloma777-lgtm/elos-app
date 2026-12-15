'use strict';
/**
 * Parity check for the expenses group: the same requests to the reference
 * (`D:/elos-full/db.js`) and to the rebuilt dispatcher, then the same rows.
 *
 * Covers: GET expenses-list · GET expenses-summary (same filters on both) ·
 * GET expense-recurring · POST expense-recurring-update ·
 * POST expense-recurring-generate (atomic, once per month, zero-amount and
 * missing-template refusals) · invalid date filters (400).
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
  // wallets: keep whatever exists, make sure a default cash wallet exists on branch 1
  const hasCash = db.prepare("SELECT id FROM payment_wallets WHERE type = 'cash' AND is_default = 1 AND is_active = 1 AND branch_id = 1 LIMIT 1").get();
  if (!hasCash) {
    db.prepare("INSERT INTO payment_wallets (name, type, is_default, is_active, branch_id) VALUES ('كاش', 'cash', 1, 1, 1)").run();
  }

  // user categories: one salary, one owner withdrawal, two operating
  for (const [name, kind, sort] of [['سامح', 'salary', 10], ['مسحوب عائلة', 'owner_withdrawal', 20], ['ضيافة', 'operating', 30], ['تحويل', 'operating', 40]]) {
    db.prepare('INSERT INTO expense_categories (name, kind, sort) VALUES (?, ?, ?)').run(name, kind, sort);
  }

  const ins = db.prepare(`
    INSERT INTO safe_transactions (type, amount, category, description, payment_method, wallet_type, reference_type, sub_type, affects_capital, affects_profit, created_at, deleted_at, branch_id)
    VALUES (?, ?, ?, ?, 'cash', 'cash', ?, ?, ?, ?, ?, ?, 1)`);
  // opening deposit so the negative-balance guard never interferes
  ins.run('deposit', 1000000, 'رصيد افتتاحي', 'رصيد افتتاحي', null, null, 0, 0, '2026-01-01 00:00:00', null);

  ins.run('expense', 100, 'كهرباء', 'فاتورة كهرباء نوفمبر', null, null, 0, 0, '2026-11-05 10:00:00', null);
  ins.run('expense', 250, 'كهرباء', 'فاتورة كهرباء ديسمبر', null, null, 0, 0, '2026-12-05 10:00:00', null);
  ins.run('expense', 300, 'ضيافة', 'ضيافة عملاء', null, null, 0, 0, '2026-12-06 10:00:00', null);
  ins.run('expense', 400, 'رواتب', 'راتب موظف', 'salary', null, 0, 0, '2026-12-06 11:00:00', null);
  ins.run('withdrawal', 200, 'سلف', 'سلفة موظف', null, 'advance', 0, 0, '2026-12-07 10:00:00', null);
  ins.run('expense', 150, 'سامح', 'راتب سامح', null, null, 0, 0, '2026-12-08 10:00:00', null);
  ins.run('withdrawal', 350, 'سحب شخصي', 'سحب المالك', null, null, 1, 0, '2026-12-09 10:00:00', null);
  ins.run('withdrawal', 175, 'مسحوب عائلة', 'مسحوب عائلة', null, null, 1, 0, '2026-12-10 10:00:00', null);
  ins.run('withdrawal', 400, 'تحويل', 'تحويل داخلي', null, 'internal_transfer', 0, 0, '2026-12-11 10:00:00', null);
  // excluded: unknown category, deleted row, salary referenced by reference_type with any category
  ins.run('expense', 50, 'بند غير معروف', 'ليس مصروفًا', null, null, 0, 0, '2026-12-12 10:00:00', null);
  ins.run('expense', 999, 'كهرباء', 'محذوف', null, null, 0, 0, '2026-12-13 10:00:00', '2026-12-14 10:00:00');
  ins.run('expense', 275, 'أخرى', 'مكافأة موظف', 'salary', null, 0, 0, '2026-12-14 10:00:00', null);

  const curMonth = db.prepare("SELECT strftime('%Y-%m','now','localtime') m").get().m;
  const tpl = db.prepare(`
    INSERT INTO safe_transaction_templates (name, type, amount, category, description, wallet_type, is_recurring, day_of_month, last_generated_month)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  tpl.run('إيجار', 'expense', 1000, 'إيجار', 'إيجار المحل', 'cash', 1, 1, null);
  tpl.run('إنترنت', 'expense', 200, 'إنترنت', null, 'cash', 1, 28, curMonth);
  tpl.run('بلا مبلغ', 'expense', null, 'كهرباء', null, null, 1, 1, null);
  tpl.run('قالب إيداع', 'deposit', 50, 'إيداع', null, null, 1, 1, null);
  tpl.run('غير متكرر', 'expense', 70, 'أخرى', null, null, 0, 1, null);
  tpl.run('سحب', 'expense', 500, 'سحب شخصي', null, 'cash', 1, 1, null);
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

  const listAll = await both('list-all', 'expenses-list');
  const listDec = await both('list-december', 'expenses-list?from=2026-12-01&to=2026-12-31');
  const listOp = await both('list-operating', 'expenses-list?kind=operating');
  const listSal = await both('list-salary', 'expenses-list?kind=salary');
  const listOwn = await both('list-owner', 'expenses-list?kind=owner_withdrawal');
  const listCat = await both('list-category', 'expenses-list?category=' + encodeURIComponent('كهرباء'));
  const listSearch = await both('list-search', 'expenses-list?search=250');

  const sumAll = await both('summary-all', 'expenses-summary');
  const sumDec = await both('summary-december', 'expenses-summary?from=2026-12-01&to=2026-12-31');
  const sumOp = await both('summary-operating', 'expenses-summary?kind=operating');
  const sumSal = await both('summary-salary', 'expenses-summary?kind=salary');
  const sumOwn = await both('summary-owner', 'expenses-summary?kind=owner_withdrawal');
  const sumCat = await both('summary-category', 'expenses-summary?category=' + encodeURIComponent('كهرباء'));
  const sumSearch = await both('summary-search', 'expenses-summary?search=250');

  const badFrom = await both('bad-from', 'expenses-list?from=not-a-date');
  const badTo = await both('bad-to', 'expenses-summary?to=2026/12/01');

  const recBefore = await both('recurring-list-before', 'expense-recurring');

  // template ids are seeded identically
  const ids = (db) => db.prepare('SELECT id, name FROM safe_transaction_templates ORDER BY id').all();
  const tA = ids(dbA);
  const tB = ids(dbB);
  const byName = (rows, n) => rows.find((r) => r.name === n).id;
  const idA = (n) => byName(tA, n);
  const idB = (n) => byName(tB, n);

  const updA = await A('expense-recurring-update', { method: 'POST', body: { id: idA('إنترنت'), is_recurring: 1, day_of_month: 40 } });
  const updB = await B('expense-recurring-update', { method: 'POST', body: { id: idB('إنترنت'), is_recurring: 1, day_of_month: 40 } });
  log.push({ label: 'recurring-update-clamp', refStatus: updA.status, newStatus: updB.status });

  const updMissingA = await A('expense-recurring-update', { method: 'POST', body: { id: 9999 } });
  const updMissingB = await B('expense-recurring-update', { method: 'POST', body: { id: 9999 } });
  log.push({ label: 'recurring-update-missing', refStatus: updMissingA.status, newStatus: updMissingB.status });

  const gen1A = await A('expense-recurring-generate', { method: 'POST', body: { id: idA('إيجار') } });
  const gen1B = await B('expense-recurring-generate', { method: 'POST', body: { id: idB('إيجار') } });
  log.push({ label: 'generate-rent', refStatus: gen1A.status, newStatus: gen1B.status });

  const genDupA = await A('expense-recurring-generate', { method: 'POST', body: { id: idA('إيجار') } });
  const genDupB = await B('expense-recurring-generate', { method: 'POST', body: { id: idB('إيجار') } });
  log.push({ label: 'generate-rent-again', refStatus: genDupA.status, newStatus: genDupB.status });

  const genZeroA = await A('expense-recurring-generate', { method: 'POST', body: { id: idA('بلا مبلغ') } });
  const genZeroB = await B('expense-recurring-generate', { method: 'POST', body: { id: idB('بلا مبلغ') } });
  log.push({ label: 'generate-zero-refused', refStatus: genZeroA.status, newStatus: genZeroB.status });

  const genMissA = await A('expense-recurring-generate', { method: 'POST', body: { id: idA('غير متكرر') } });
  const genMissB = await B('expense-recurring-generate', { method: 'POST', body: { id: idB('غير متكرر') } });
  log.push({ label: 'generate-nonrecurring-refused', refStatus: genMissA.status, newStatus: genMissB.status });

  const genOwnA = await A('expense-recurring-generate', { method: 'POST', body: { id: idA('سحب') } });
  const genOwnB = await B('expense-recurring-generate', { method: 'POST', body: { id: idB('سحب') } });
  log.push({ label: 'generate-owner-withdrawal', refStatus: genOwnA.status, newStatus: genOwnB.status });

  const recAfter = await both('recurring-list-after', 'expense-recurring');
  const listAfter = await both('list-after-generate', 'expenses-list');
  const sumAfter = await both('summary-after-generate', 'expenses-summary');

  // ── rows ────────────────────────────────────────────────────────────
  const pick = (rows, cols) => rows.map((r) => Object.fromEntries(cols.map((c) => [c, r[c]])));
  const safeCols = ['type', 'amount', 'category', 'description', 'payment_method', 'wallet_type', 'reference_type', 'sub_type', 'affects_capital', 'affects_profit', 'created_by', 'branch_id'];
  const safeRows = (db) => pick(db.prepare(`SELECT ${safeCols.join(', ')} FROM safe_transactions ORDER BY id`).all(), safeCols);
  const tplCols = ['name', 'type', 'amount', 'category', 'description', 'wallet_type', 'is_recurring', 'day_of_month', 'last_generated_month'];
  const tplRows = (db) => pick(db.prepare(`SELECT ${tplCols.join(', ')} FROM safe_transaction_templates ORDER BY id`).all(), tplCols);

  const sections = {
    safe: { ref: safeRows(dbA), new: safeRows(dbB) },
    templates: { ref: tplRows(dbA), new: tplRows(dbB) },
  };

  const normNew = (v) => JSON.parse(JSON.stringify(v === undefined ? null : v).replace(/AUDITOR/g, 'admin'));
  for (const name of Object.keys(sections)) sections[name].new = normNew(sections[name].new);
  const differing = [];
  for (const [name, pair] of Object.entries(sections)) {
    if (JSON.stringify(pair.ref) !== JSON.stringify(pair.new)) differing.push(name);
  }

  const errShape = (r) => (r && r.json && r.json.error
    ? { status: r.status, error: r.json.error }
    : r);

  const responses = {
    listAll: { ref: listAll.a, new: normNew(listAll.b) },
    listDec: { ref: listDec.a, new: normNew(listDec.b) },
    listOp: { ref: listOp.a, new: normNew(listOp.b) },
    listSal: { ref: listSal.a, new: normNew(listSal.b) },
    listOwn: { ref: listOwn.a, new: normNew(listOwn.b) },
    listCat: { ref: listCat.a, new: normNew(listCat.b) },
    listSearch: { ref: listSearch.a, new: normNew(listSearch.b) },
    sumAll: { ref: sumAll.a, new: normNew(sumAll.b) },
    sumDec: { ref: sumDec.a, new: normNew(sumDec.b) },
    sumOp: { ref: sumOp.a, new: normNew(sumOp.b) },
    sumSal: { ref: sumSal.a, new: normNew(sumSal.b) },
    sumOwn: { ref: sumOwn.a, new: normNew(sumOwn.b) },
    sumCat: { ref: sumCat.a, new: normNew(sumCat.b) },
    sumSearch: { ref: sumSearch.a, new: normNew(sumSearch.b) },
    badFrom: { ref: errShape(badFrom.a), new: errShape(badFrom.b) },
    badTo: { ref: errShape(badTo.a), new: errShape(badTo.b) },
    recBefore: { ref: recBefore.a, new: normNew(recBefore.b) },
    recAfter: { ref: recAfter.a, new: normNew(recAfter.b) },
    upd: { ref: updA, new: normNew(updB) },
    updMissing: { ref: errShape(updMissingA), new: errShape(updMissingB) },
    genRent: { ref: gen1A, new: normNew(gen1B) },
    genDup: { ref: errShape(genDupA), new: errShape(genDupB) },
    genZero: { ref: errShape(genZeroA), new: errShape(genZeroB) },
    genMiss: { ref: errShape(genMissA), new: errShape(genMissB) },
    genOwner: { ref: genOwnA, new: normNew(genOwnB) },
    listAfter: { ref: listAfter.a, new: normNew(listAfter.b) },
    sumAfter: { ref: sumAfter.a, new: normNew(sumAfter.b) },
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
  fs.writeFileSync(path.join(OUT, 'expenses.json'), JSON.stringify(result, null, 2));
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
