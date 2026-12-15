'use strict';
/**
 * Parity check for the transfers & wallets group:
 * the same requests to the reference (`D:/elos-full/db.js` + db/transfer-*.js)
 * and to the rebuilt dispatcher, then the same rows.
 *
 * Covers: transfer-wallets · transfer-wallet · transfer-wallet-adjust ·
 * transfer-create · transfer-delete · transfer-wallet-delete · transfers-list ·
 * transfer-breakdown · transfers-daily-report · transfers-closing-preview ·
 * transfers-close-shift · transfers-closings · transfers-closing ·
 * transfers-deferred-debtors · transfers-deferred-repay ·
 * transfers-deferred-repay-void · wallet-sms-list · wallet-sms-resolve ·
 * wallet-transactions.
 */
const fs = require('fs');
const path = require('path');
const ref = require('./lib/boot-ref');
const rebuilt = require('./lib/boot-new');

const OUT = path.join(__dirname, '..', 'evidence', 'scenarios');
fs.mkdirSync(OUT, { recursive: true });

let refSys;
let newSys;

const pad = (n) => String(n).padStart(2, '0');
const d = new Date();
const TODAY = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const T = (hhmmss) => `${TODAY} ${hhmmss}`;

function seed(sys) {
  const db = sys === 'ref' ? refSys.ctx.db : newSys.ctx.app.db;

  // start from an empty wallet set on both systems so ids are deterministic
  db.prepare('DELETE FROM transfer_wallet_movements').run();
  db.prepare('DELETE FROM transfer_wallets').run();

  // ── safe wallets (payment_wallets) — upsert on both (ref seeds 3 defaults at init) ──
  const upSafe = db.prepare(`INSERT INTO payment_wallets (id, name, type, is_default, is_active, branch_id) VALUES (?, ?, ?, ?, 1, 1)
    ON CONFLICT(id) DO UPDATE SET name = excluded.name, type = excluded.type, is_default = excluded.is_default, is_active = 1, branch_id = 1`);
  upSafe.run(1, 'الخزنة الرئيسية', 'cash', 1);
  upSafe.run(2, 'محفظة إلكترونية - افتراضي', 'mobile_wallet', 1);
  upSafe.run(3, 'حساب بنكي - افتراضي', 'bank', 1);
  upSafe.run(4, 'خزنة ثانية', 'cash', 0);

  // ── transfer wallets ──
  const tw = db.prepare(`INSERT INTO transfer_wallets (id, name, type, balance, is_active, is_default, icon, sort_order, limit_monthly, branch_id)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`);
  tw.run(1, 'كاش التحويلات', 'cash', 2936, 1, 1, 'banknote', 0, 0);
  tw.run(2, 'فودافون كاش', 'mobile_wallet', 4500, 1, 0, 'smartphone', 1, 200000);
  tw.run(3, 'انستا باي', 'bank', 1200, 1, 0, 'account_balance', 2, 0);
  tw.run(4, 'أورنج كاش', 'mobile_wallet', 0, 1, 0, 'smartphone', 3, 50000);
  tw.run(5, 'محفظة قديمة', 'bank', 0, 0, 0, 'account_balance', 4, 0);

  // ── clients ──
  db.prepare("INSERT INTO clients (id, name, phone, branch_id, is_active) VALUES (1, 'عميل آجل', '01000000001', 1, 1)").run();
  db.prepare("INSERT INTO clients (id, name, phone, branch_id, is_active) VALUES (2, 'عميل بلا دين', '01000000002', 1, 1)").run();

  // ── opening safe deposit (so the safe balance guard never interferes) ──
  db.prepare(`INSERT INTO safe_transactions (type, amount, category, description, payment_method, wallet_type, wallet_id, affects_capital, affects_profit, created_at, branch_id)
    VALUES ('deposit', 1000000, 'رصيد افتتاحي', 'رصيد افتتاحي', 'cash', 'cash', 1, 0, 0, '2026-01-01 00:00:00', 1)`).run();

  // ── seeded transfers (past + today) ──
  const mt = db.prepare(`INSERT INTO money_transfers (id, transfer_type, direction, transfer_amount, commission, commission_rate,
    customer_name, customer_phone, from_wallet_id, to_wallet_id, notes, username, client_id, independent, voided_at, voided_by, void_reason, created_at, branch_id)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, 1)`);
  mt.run(1, 'vodafone_cash', 'deposit', 500, 10, 10, 'أحمد', '01000000003', 1, 2, 'تحويل قديم', 'موظف', null, null, null, null, '2026-12-10 10:00:00');
  mt.run(2, 'instapay', 'withdraw', 300, 5, 10, 'سارة', '01000000004', 2, 1, 'سحب قديم', 'موظف', null, null, null, null, '2026-12-11 11:00:00');
  mt.run(3, 'vodafone_cash', 'deposit', 700, 14, 10, 'محمد', '01000000005', 1, 2, null, 'موظف', null, null, null, null, T('01:00:00'));
  mt.run(4, 'instapay', 'withdraw', 200, 4, 10, 'نورا', '01000000006', 2, 3, null, 'موظف', null, null, null, null, T('01:05:00'));
  mt.run(5, 'vodafone_cash', 'deposit', 400, 8, 10, 'عميل آجل', '01000000001', 1, null, 'آجل', 'موظف', 1, null, null, null, T('01:10:00'));
  mt.run(6, 'vodafone_cash', 'deposit', 150, 3, 10, 'ملغي', '01000000007', 1, 3, null, 'موظف', null, T('01:20:00'), 'admin', 'خطأ', T('01:15:00'));
  mt.run(7, 'vodafone_cash', 'deposit', 1000, 10, 10, 'عميل سمس', '01000000008', 1, 2, 'قبل الرسالة', 'موظف', null, null, null, null, T('01:12:00'));

  // ── movements matching the seeded balances ──
  const mv = db.prepare(`INSERT INTO transfer_wallet_movements (wallet_id, kind, amount, balance_after, ref, note, user_id, username, created_at, branch_id)
    VALUES (?, ?, ?, ?, ?, ?, NULL, ?, ?, 1)`);
  const rows = [
    [1, 'out', 1000, 4000, 'transfer_7', 'تحويل إيداع - vodafone_cash', 'موظف', T('01:12:00')],
    [2, 'in', 1000, 4000, 'transfer_7', 'تحويل إيداع - vodafone_cash', 'موظف', T('01:12:00')],
    [1, 'in', 10, 4010, 'commission_7', 'عمولة vodafone_cash', 'موظف', T('01:12:00')],
    [1, 'out', 700, 3310, 'transfer_3', 'تحويل إيداع - vodafone_cash', 'موظف', T('01:00:00')],
    [2, 'in', 700, 4700, 'transfer_3', 'تحويل إيداع - vodafone_cash', 'موظف', T('01:00:00')],
    [1, 'in', 14, 3324, 'commission_3', 'عمولة vodafone_cash', 'موظف', T('01:00:00')],
    [2, 'out', 200, 4500, 'transfer_4', 'تحويل سحب - instapay', 'موظف', T('01:05:00')],
    [3, 'in', 200, 1200, 'transfer_4', 'تحويل سحب - instapay', 'موظف', T('01:05:00')],
    [1, 'in', 4, 3328, 'commission_4', 'عمولة instapay', 'موظف', T('01:05:00')],
    [1, 'out', 400, 2928, 'transfer_5', 'تحويل إيداع - vodafone_cash', 'موظف', T('01:10:00')],
    [1, 'in', 8, 2936, 'commission_5', 'عمولة vodafone_cash', 'موظف', T('01:10:00')],
    [1, 'out', 150, 2786, 'transfer_6', 'تحويل إيداع - vodafone_cash', 'موظف', T('01:15:00')],
    [3, 'in', 150, 1350, 'transfer_6', 'تحويل إيداع - vodafone_cash', 'موظف', T('01:15:00')],
    [1, 'in', 3, 2789, 'commission_6', 'عمولة vodafone_cash', 'موظف', T('01:15:00')],
    [1, 'in', 150, 2939, 'void_transfer_6', 'عكس إلغاء تحويل #6', 'admin', T('01:20:00')],
    [3, 'out', 150, 1200, 'void_transfer_6', 'عكس إلغاء تحويل #6', 'admin', T('01:20:00')],
    [1, 'out', 3, 2936, 'void_transfer_6', 'عكس إلغاء تحويل #6', 'admin', T('01:20:00')],
  ];
  for (const r of rows) mv.run(...r);

  // ── SMS wallet messages ──
  const sms = db.prepare(`INSERT INTO wallet_sms_transfers (id, dedupe_hash, provider, direction, amount, counterparty, reference_id, balance_after, raw_text, parsed, received_at, status, branch_id)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, 1)`);
  sms.run(1, 'h1', 'vodafone_cash', 'in', 1000, 'عميل سمس', 'REF-1000', 4000, 'نص 1', T('01:20:00'), 'pending');
  sms.run(2, 'h2', 'etisalat_cash', 'in', 555, 'عميل اتصالات', 'REF-555', 2555, 'نص 2', T('01:21:00'), 'pending');
  sms.run(3, 'h3', 'instapay', 'in', 700, 'عميل انستا', 'REF-700', 2000, 'نص 3', T('01:22:00'), 'pending');
  sms.run(4, 'h4', 'orange_cash', 'out', 200, 'عميل أورنج', 'REF-200', 100, 'نص 4', T('01:23:00'), 'pending');
  sms.run(5, 'h5', 'vodafone_cash', 'in', 999999, 'عميل كبير', 'REF-BIG', 5000, 'نص 5', T('01:24:00'), 'pending');
  sms.run(6, 'h6', 'etisalat_cash', 'in', null, 'بلا مبلغ', 'REF-NULL', null, 'نص 6', T('01:25:00'), 'pending');
  sms.run(7, 'h7', 'vodafone_cash', 'in', 120, 'قديم', 'REF-OLD', 300, 'نص 7', '2026-12-09 10:00:00', 'pending');
  sms.run(8, 'h8', 'vodafone_cash', 'in', 88, 'مراجعة سابقة', 'REF-DONE', 300, 'نص 8', T('01:26:00'), 'ignored');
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
  const bothPost = async (label, route, body) => both(label, route, { method: 'POST', body });
  const responses = {};
  const record = (key, a, b) => { responses[key] = { ref: a, new: b }; return { a, b }; };

  const wl0 = await both('wallets-initial', 'transfer-wallets');
  const wl0All = await both('wallets-all', 'transfer-wallets?all=1');

  // ── wallet save ──
  const wNew = await bothPost('wallet-create', 'transfer-wallet', { name: 'اتصالات كاش', type: 'mobile_wallet', sort_order: 5 });
  const wNewId = wNew.a.json && wNew.a.json.id;
  const wUpd = await bothPost('wallet-update', 'transfer-wallet', { id: wNewId, name: 'اتصالات كاش', type: 'mobile_wallet', is_active: 1, limit_monthly: 75000, icon: 'smartphone' });
  const wNoName = await bothPost('wallet-noname', 'transfer-wallet', { name: '  ' });
  const wBadLimit = await bothPost('wallet-badlimit', 'transfer-wallet', { name: 'سيئة', limit_monthly: -5 });

  // ── wallet adjust ──
  const adjIn = await bothPost('adjust-in', 'transfer-wallet-adjust', { wallet_id: wNewId, kind: 'in', amount: 500, note: 'شحن تجريبي', username: 'موظف' });
  const adjOut = await bothPost('adjust-out', 'transfer-wallet-adjust', { wallet_id: wNewId, kind: 'out', amount: 100, username: 'موظف' });
  const adjOver = await bothPost('adjust-over', 'transfer-wallet-adjust', { wallet_id: wNewId, kind: 'out', amount: 99999, username: 'موظف' });
  const adjFromSafe = await bothPost('adjust-from-safe', 'transfer-wallet-adjust', { wallet_id: wNewId, kind: 'in', amount: 250, source: 'safe', safe_wallet_id: 2, username: 'موظف' });
  const adjToSafe = await bothPost('adjust-to-safe', 'transfer-wallet-adjust', { wallet_id: wNewId, kind: 'out', amount: 100, dest: 'safe', username: 'موظف' });
  const adjMissing = await bothPost('adjust-missing', 'transfer-wallet-adjust', { wallet_id: 999, kind: 'in', amount: 10 });
  const adjZero = await bothPost('adjust-zero', 'transfer-wallet-adjust', { wallet_id: 2, kind: 'in', amount: 0 });
  const adjSafeOver = await bothPost('adjust-safe-over', 'transfer-wallet-adjust', { wallet_id: wNewId, kind: 'in', amount: 99999999, source: 'safe', safe_wallet_id: 2, username: 'موظف' });

  // ── transfer create ──
  const cDep = await bothPost('create-deposit', 'transfer-create', { transfer_type: 'vodafone_cash', direction: 'deposit', transfer_amount: 1000, from_wallet_id: 1, to_wallet_id: 2, customer_name: 'زبون جديد', customer_phone: '01111111111', username: 'موظف' });
  const cDepId = cDep.a.json && cDep.a.json.transfer_id;
  const cWith = await bothPost('create-withdraw', 'transfer-create', { transfer_type: 'instapay', direction: 'withdraw', transfer_amount: 500, commission: 3, from_wallet_id: 2, to_wallet_id: 1, username: 'موظف' });
  const cIncl = await bothPost('create-commission-included', 'transfer-create', { transfer_type: 'vodafone_cash', direction: 'deposit', transfer_amount: 1000, commission: 20, commission_included: true, from_wallet_id: 1, to_wallet_id: 2, username: 'موظف' });
  const cDef = await bothPost('create-deferred', 'transfer-create', { transfer_type: 'vodafone_cash', direction: 'deposit', transfer_amount: 600, from_wallet_id: 2, client_id: 1, customer_name: 'عميل آجل', username: 'موظف' });
  const cDefId = cDef.a.json && cDef.a.json.transfer_id;
  const cIdem1 = await bothPost('create-idem-1', 'transfer-create', { transfer_type: 'instapay', direction: 'deposit', transfer_amount: 120, from_wallet_id: 1, to_wallet_id: 3, idempotency_key: 'idem-tr-1', username: 'موظف' });
  const cIdem2 = await bothPost('create-idem-2', 'transfer-create', { transfer_type: 'instapay', direction: 'deposit', transfer_amount: 120, from_wallet_id: 1, to_wallet_id: 3, idempotency_key: 'idem-tr-1', username: 'موظف' });
  const cNoType = await bothPost('create-notype', 'transfer-create', { direction: 'deposit', transfer_amount: 100, from_wallet_id: 1, to_wallet_id: 2 });
  const cBadDir = await bothPost('create-baddir', 'transfer-create', { transfer_type: 'vodafone_cash', direction: 'sideways', transfer_amount: 100, from_wallet_id: 1, to_wallet_id: 2 });
  const cZero = await bothPost('create-zero', 'transfer-create', { transfer_type: 'vodafone_cash', direction: 'deposit', transfer_amount: 0, from_wallet_id: 1, to_wallet_id: 2 });
  const cSame = await bothPost('create-same-wallet', 'transfer-create', { transfer_type: 'vodafone_cash', direction: 'deposit', transfer_amount: 100, from_wallet_id: 2, to_wallet_id: 2 });
  const cNoTo = await bothPost('create-noto', 'transfer-create', { transfer_type: 'vodafone_cash', direction: 'deposit', transfer_amount: 100, from_wallet_id: 2 });
  const cNoFrom = await bothPost('create-nofrom', 'transfer-create', { transfer_type: 'vodafone_cash', direction: 'deposit', transfer_amount: 100, to_wallet_id: 2 });
  const cDefWithdraw = await bothPost('create-deferred-withdraw-noncash', 'transfer-create', { transfer_type: 'vodafone_cash', direction: 'withdraw', transfer_amount: 100, from_wallet_id: 2, client_id: 1 });
  const cMissingClient = await bothPost('create-missing-client', 'transfer-create', { transfer_type: 'vodafone_cash', direction: 'deposit', transfer_amount: 100, from_wallet_id: 2, client_id: 999 });
  const cNegComm = await bothPost('create-negative-commission', 'transfer-create', { transfer_type: 'vodafone_cash', direction: 'deposit', transfer_amount: 100, commission: -1, from_wallet_id: 1, to_wallet_id: 2 });
  const cInclGe = await bothPost('create-included-ge-amount', 'transfer-create', { transfer_type: 'vodafone_cash', direction: 'deposit', transfer_amount: 50, commission: 50, commission_included: true, from_wallet_id: 1, to_wallet_id: 2 });

  // ── reads: list / breakdown / report ──
  const listAll = await both('list-all', 'transfers-list');
  const listType = await both('list-type', 'transfers-list?type=vodafone_cash');
  const listDir = await both('list-dir', 'transfers-list?direction=withdraw');
  const listSearch = await both('list-search', 'transfers-list?q=' + encodeURIComponent('أحمد'));
  const listClient = await both('list-search-client', 'transfers-list?q=' + encodeURIComponent('عميل آجل'));
  const listRange = await both('list-range', 'transfers-list?from=2026-12-10&to=2026-12-11');
  const listPage = await both('list-page', 'transfers-list?limit=2&offset=1');
  const brComm = await both('breakdown-commission', 'transfer-breakdown?kind=commission');
  const brDep = await both('breakdown-deposits', 'transfer-breakdown?kind=deposits');
  const brWith = await both('breakdown-withdrawals', 'transfer-breakdown?kind=withdrawals');
  const brBal = await both('breakdown-balance', 'transfer-breakdown?kind=balance');
  const brDate = await both('breakdown-range', 'transfer-breakdown?kind=commission&from=2026-12-10&to=2026-12-11');

  const repShift = await both('report-shift', 'transfers-daily-report');
  const repDate = await both('report-date', 'transfers-daily-report?date=' + TODAY);
  const repBadDate = await both('report-bad-date', 'transfers-daily-report?date=15-12-2026');
  const preview = await both('closing-preview', 'transfers-closing-preview');

  // ── close shift ──
  const closeNoPrev = await bothPost('close-no-prev', 'transfers-close-shift', { sweep_amount: 100 });
  const closeWrongPrev = await bothPost('close-wrong-prev', 'transfers-close-shift', { prev_closing_id: 99, sweep_amount: 100 });
  const closeOverSweep = await bothPost('close-over-sweep', 'transfers-close-shift', { prev_closing_id: null, sweep_amount: 99999999 });
  const closeBadActual = await bothPost('close-bad-actual', 'transfers-close-shift', { prev_closing_id: null, sweep_amount: 0, actual_balances: { 2: -5 } });
  const closeUnknownWallet = await bothPost('close-unknown-wallet', 'transfers-close-shift', { prev_closing_id: null, sweep_amount: 0, actual_balances: { 999: 10 } });
  const closeOk = await bothPost('close-ok', 'transfers-close-shift', { prev_closing_id: null, sweep_amount: 1000, safe_wallet_id: 1, actual_balances: { 1: 1500, 2: 100 }, notes: 'تقفيلة أولى', idempotency_key: 'close-idem-1', username: 'موظف' });
  const closeId = closeOk.a.json && closeOk.a.json.closing && closeOk.a.json.closing.id;
  const closeDup = await bothPost('close-dup', 'transfers-close-shift', { prev_closing_id: null, sweep_amount: 1000, idempotency_key: 'close-idem-1' });
  const closeSecondWrongPrev = await bothPost('close-second-wrong-prev', 'transfers-close-shift', { prev_closing_id: null, sweep_amount: 0 });

  const closings = await both('closings', 'transfers-closings');
  const closingsRange = await both('closings-range', 'transfers-closings?from=' + TODAY + '&to=' + TODAY);
  const closingOne = await both('closing-one', 'transfers-closing?id=' + closeId);
  const closingMissing = await both('closing-missing', 'transfers-closing?id=999');
  const closingBad = await both('closing-bad-id', 'transfers-closing?id=abc');
  const repByClosing = await both('report-by-closing', 'transfers-daily-report?closing_id=' + closeId);
  const repShiftAfter = await both('report-shift-after-close', 'transfers-daily-report');

  // ── deferred repay ──
  const debtors0 = await both('debtors-default', 'transfers-deferred-debtors');
  const debtorsAll = await both('debtors-all', 'transfers-deferred-debtors?all=1');
  const debtorOne = await both('debtor-one', 'transfers-deferred-debtors?client_id=1');
  const debtorMissing = await both('debtor-missing', 'transfers-deferred-debtors?client_id=999');
  const debtorBad = await both('debtor-bad', 'transfers-deferred-debtors?client_id=abc');

  const repayBadAmount = await bothPost('repay-zero', 'transfers-deferred-repay', { client_id: 1, amount: 0, wallet_id: 3 });
  const repayNoWallet = await bothPost('repay-no-wallet', 'transfers-deferred-repay', { client_id: 1, amount: 50 });
  const repayMissingClient = await bothPost('repay-missing-client', 'transfers-deferred-repay', { client_id: 999, amount: 50, wallet_id: 3 });
  const repayInactiveWallet = await bothPost('repay-inactive-wallet', 'transfers-deferred-repay', { client_id: 1, amount: 50, wallet_id: 5 });
  const repayOver = await bothPost('repay-over', 'transfers-deferred-repay', { client_id: 1, amount: 99999, wallet_id: 3 });
  const repayOk = await bothPost('repay-ok', 'transfers-deferred-repay', { client_id: 1, amount: 300, wallet_id: 3, notes: 'دفعة أولى', idempotency_key: 'repay-idem-1', username: 'موظف' });
  const repayId = repayOk.a.json && repayOk.a.json.repay_id;
  const repayDup = await bothPost('repay-dup', 'transfers-deferred-repay', { client_id: 1, amount: 300, wallet_id: 3, idempotency_key: 'repay-idem-1' });
  const debtorAfter = await both('debtor-after-repay', 'transfers-deferred-debtors?client_id=1');
  const delDeferredBlocked = await bothPost('delete-deferred-blocked', 'transfer-delete', { id: cDefId || 5, username: 'admin' });
  const repayVoid = await bothPost('repay-void', 'transfers-deferred-repay-void', { id: repayId, reason: 'خطأ في المبلغ', username: 'admin' });
  const repayVoidAgain = await bothPost('repay-void-again', 'transfers-deferred-repay-void', { id: repayId });
  const repayVoidMissing = await bothPost('repay-void-missing', 'transfers-deferred-repay-void', { id: 999 });
  const debtorAfterVoid = await both('debtor-after-void', 'transfers-deferred-debtors?client_id=1');

  // ── transfer delete ──
  const delOk = await bothPost('delete-ok', 'transfer-delete', { id: cDepId, reason: 'إلغاء تجريبي', username: 'admin' });
  const delAgain = await bothPost('delete-again', 'transfer-delete', { id: cDepId, username: 'admin' });
  const delMissing = await bothPost('delete-missing', 'transfer-delete', { id: 999 });

  // ── wallet delete ──
  const wDeactCreate = await bothPost('wallet-create-deact', 'transfer-wallet', { name: 'للتعطيل', type: 'bank' });
  const wDeactId = wDeactCreate.a.json && wDeactCreate.a.json.id;
  await bothPost('deact-in', 'transfer-wallet-adjust', { wallet_id: wDeactId, kind: 'in', amount: 100, username: 'موظف' });
  await bothPost('deact-out', 'transfer-wallet-adjust', { wallet_id: wDeactId, kind: 'out', amount: 100, username: 'موظف' });
  const wdelDeactivate = await bothPost('wallet-delete-deactivate', 'transfer-wallet-delete', { id: wDeactId });
  const wdelEmpty = await bothPost('wallet-delete-empty', 'transfer-wallet-delete', { id: 4 });
  const wdelHasMoves = await bothPost('wallet-delete-moves', 'transfer-wallet-delete', { id: wNewId });
  const wdelCash = await bothPost('wallet-delete-cash', 'transfer-wallet-delete', { id: 1 });
  const wdelMissing = await bothPost('wallet-delete-missing', 'transfer-wallet-delete', { id: 999 });

  // ── sms list / resolve ──
  const smsPending = await both('sms-pending', 'wallet-sms-list');
  const smsIgnored = await both('sms-ignored', 'wallet-sms-list?status=ignored');
  const smsBadAction = await bothPost('sms-bad-action', 'wallet-sms-resolve', { id: 1, action: 'explode' });
  const smsMissing = await bothPost('sms-missing', 'wallet-sms-resolve', { id: 999, action: 'ignore' });
  const smsIgnore = await bothPost('sms-ignore', 'wallet-sms-resolve', { id: 4, action: 'ignore' });
  const smsIgnoreAgain = await bothPost('sms-ignore-again', 'wallet-sms-resolve', { id: 4, action: 'ignore' });
  const smsLinkMissing = await bothPost('sms-link-missing', 'wallet-sms-resolve', { id: 3, action: 'link', transfer_id: 999 });
  const smsLink = await bothPost('sms-link', 'wallet-sms-resolve', { id: 3, action: 'link', transfer_id: 4, confidence: 0.9 });
  const smsCreateNoTo = await bothPost('sms-create-noto', 'wallet-sms-resolve', { id: 1, action: 'create', from_wallet_id: 1 });
  const smsCreate = await bothPost('sms-create', 'wallet-sms-resolve', { id: 1, action: 'create', from_wallet_id: 1, to_wallet_id: 2, customer_name: 'عميل سمس' });
  const smsCreateNullAmount = await bothPost('sms-create-null-amount', 'wallet-sms-resolve', { id: 6, action: 'create', from_wallet_id: 1, to_wallet_id: 2 });
  const smsPendingAfter = await both('sms-pending-after', 'wallet-sms-list');
  const smsCreated = await both('sms-created', 'wallet-sms-list?status=created');

  // ── wallet transactions ──
  const wtDefault = await both('wallet-tx-default', 'wallet-transactions');
  const wtCashId = await both('wallet-tx-cash-id', 'wallet-transactions?wallet_id=1');
  const wtBank = await both('wallet-tx-bank', 'wallet-transactions?wallet=bank');
  const wtBad = await both('wallet-tx-bad-id', 'wallet-transactions?wallet_id=abc');

  // ── final state: all responses (normalised) ──
  const normNew = (v) => JSON.parse(JSON.stringify(v === undefined ? null : v).replace(/AUDITOR/g, 'admin'));
  const normTs = (v) => JSON.parse(JSON.stringify(v === undefined ? null : v).replace(/\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}/g, '<TS>').replace(/AUDITOR/g, 'admin'));
  const errShape = (r) => {
    if (r && r.json && r.json.error) return { status: r.status, error: r.json.error };
    if (r && r.json && typeof r.json.__raw === 'string') return { status: r.status, error: r.json.__raw };
    return r;
  };

  const responseMap = {
    walletsInitial: wl0, walletsAll: wl0All,
    walletCreate: wNew, walletUpdate: wUpd, walletNoName: wNoName, walletBadLimit: wBadLimit,
    adjIn, adjOut, adjOver, adjFromSafe, adjToSafe, adjMissing, adjZero, adjSafeOver,
    cDep, cWith, cIncl, cDef, cIdem1, cIdem2, cNoType, cBadDir, cZero, cSame, cNoTo, cNoFrom,
    cDefWithdraw, cMissingClient, cNegComm, cInclGe,
    listAll, listType, listDir, listSearch, listClient, listRange, listPage,
    brComm, brDep, brWith, brBal, brDate,
    repShift, repDate, repBadDate, preview,
    closeNoPrev, closeWrongPrev, closeOverSweep, closeBadActual, closeUnknownWallet, closeOk, closeDup, closeSecondWrongPrev,
    closings, closingsRange, closingOne, closingMissing, closingBad, repByClosing, repShiftAfter,
    debtors0, debtorsAll, debtorOne, debtorMissing, debtorBad,
    repayBadAmount, repayNoWallet, repayMissingClient, repayInactiveWallet, repayOver, repayOk, repayDup,
    debtorAfter, delDeferredBlocked, repayVoid, repayVoidAgain, repayVoidMissing, debtorAfterVoid,
    delOk, delAgain, delMissing,
    wDeactCreate, wdelDeactivate, wdelEmpty, wdelHasMoves, wdelCash, wdelMissing,
    smsPending, smsIgnored, smsBadAction, smsMissing, smsIgnore, smsIgnoreAgain, smsLinkMissing, smsLink,
    smsCreateNoTo, smsCreate, smsCreateNullAmount, smsPendingAfter, smsCreated,
    wtDefault, wtCashId, wtBank, wtBad,
  };
  const diffs = [];
  for (const [k, pair] of Object.entries(responseMap)) {
    const ra = errShape(pair.a);
    const rb = errShape(pair.b);
    if (JSON.stringify(normTs(ra)) !== JSON.stringify(normTs(rb))) diffs.push(k);
  }
  // close responses: created timestamps normalized inside normTs already

  // ── rows ──
  const pick = (rows, cols) => rows.map((r) => Object.fromEntries(cols.map((c) => [c, r[c]])));
  const section = (sql, cols) => ({
    ref: pick(dbA.prepare(sql).all(), cols),
    new: pick(dbB.prepare(sql).all(), cols),
  });
  const sections = {
    wallets: section('SELECT id, name, type, balance, is_active, is_default, icon, sort_order, limit_monthly, branch_id FROM transfer_wallets ORDER BY id',
      ['id', 'name', 'type', 'balance', 'is_active', 'is_default', 'icon', 'sort_order', 'limit_monthly', 'branch_id']),
    movements: section('SELECT id, wallet_id, kind, amount, balance_after, ref, note, user_id, username, branch_id FROM transfer_wallet_movements ORDER BY id',
      ['id', 'wallet_id', 'kind', 'amount', 'balance_after', 'ref', 'note', 'user_id', 'username', 'branch_id']),
    transfers: section('SELECT id, transfer_type, direction, transfer_amount, commission, commission_rate, customer_name, customer_phone, from_wallet_id, to_wallet_id, notes, user_id, username, client_id, independent, idempotency_key, voided_by, void_reason, voided_client_id, commission_included, branch_id FROM money_transfers ORDER BY id',
      ['id', 'transfer_type', 'direction', 'transfer_amount', 'commission', 'commission_rate', 'customer_name', 'customer_phone', 'from_wallet_id', 'to_wallet_id', 'notes', 'user_id', 'username', 'client_id', 'independent', 'idempotency_key', 'voided_by', 'void_reason', 'voided_client_id', 'commission_included', 'branch_id']),
    safe: section('SELECT id, type, sub_type, amount, category, description, payment_method, wallet_type, wallet_id, reference_type, reference_id, affects_capital, affects_profit, created_by, branch_id FROM safe_transactions ORDER BY id',
      ['id', 'type', 'sub_type', 'amount', 'category', 'description', 'payment_method', 'wallet_type', 'wallet_id', 'reference_type', 'reference_id', 'affects_capital', 'affects_profit', 'created_by', 'branch_id']),
    clientAdjustments: section('SELECT id, client_id, amount, description, created_by, branch_id FROM client_adjustments ORDER BY id',
      ['id', 'client_id', 'amount', 'description', 'created_by', 'branch_id']),
    closings: section('SELECT id, opened_at, from_movement_id, to_movement_id, from_transfer_id, to_transfer_id, transfers_count, deposits_count, deposits_total, withdrawals_count, withdrawals_total, commission_total, commission_collected, commission_deferred, deferred_count, deferred_total, voided_count, opening_total, in_total, out_total, closing_total, sweep_amount, remaining_total, actual_total, diff_total, cash_wallet_id, safe_wallet_id, safe_transaction_id, sweep_movement_id, notes, closed_by, user_id, idempotency_key, branch_id FROM transfer_shift_closings ORDER BY id',
      ['id', 'opened_at', 'from_movement_id', 'to_movement_id', 'from_transfer_id', 'to_transfer_id', 'transfers_count', 'deposits_count', 'deposits_total', 'withdrawals_count', 'withdrawals_total', 'commission_total', 'commission_collected', 'commission_deferred', 'deferred_count', 'deferred_total', 'voided_count', 'opening_total', 'in_total', 'out_total', 'closing_total', 'sweep_amount', 'remaining_total', 'actual_total', 'diff_total', 'cash_wallet_id', 'safe_wallet_id', 'safe_transaction_id', 'sweep_movement_id', 'notes', 'closed_by', 'user_id', 'idempotency_key', 'branch_id']),
    closingLines: section('SELECT id, closing_id, wallet_id, wallet_name, wallet_type, opening_balance, total_in, total_out, closing_balance, swept_amount, remaining_balance, actual_balance, diff, branch_id FROM transfer_shift_closing_lines ORDER BY id',
      ['id', 'closing_id', 'wallet_id', 'wallet_name', 'wallet_type', 'opening_balance', 'total_in', 'total_out', 'closing_balance', 'swept_amount', 'remaining_balance', 'actual_balance', 'diff', 'branch_id']),
    sms: section('SELECT id, dedupe_hash, provider, direction, amount, counterparty, reference_id, balance_after, raw_text, parsed, received_at, status, matched_transfer_id, match_confidence, reviewed_by, branch_id FROM wallet_sms_transfers ORDER BY id',
      ['id', 'dedupe_hash', 'provider', 'direction', 'amount', 'counterparty', 'reference_id', 'balance_after', 'raw_text', 'parsed', 'received_at', 'status', 'matched_transfer_id', 'match_confidence', 'reviewed_by', 'branch_id']),
    returnRequestKeys: section('SELECT idempotency_key, invoice_number, return_invoice_number FROM return_request_keys ORDER BY idempotency_key',
      ['idempotency_key', 'invoice_number', 'return_invoice_number']),
  };
  for (const name of Object.keys(sections)) sections[name].new = normNew(sections[name].new);
  const differingSections = [];
  for (const [name, pair] of Object.entries(sections)) {
    if (JSON.stringify(pair.ref) !== JSON.stringify(pair.new)) differingSections.push(name);
  }

  const logNorm = log.map((l) => ({ ...l, refStatus: l.refStatus, newStatus: l.newStatus }));
  const statusMismatches = log.filter((l) => l.refStatus !== l.newStatus);

  const result = {
    generatedAt: new Date().toISOString(),
    today: TODAY,
    differingSections,
    differingResponses: diffs,
    statusMismatches,
    sections,
    responses: Object.fromEntries(Object.entries(responseMap).map(([k, p]) => [k, { ref: errShape(p.a), new: errShape(p.b) }])),
    log: logNorm,
  };
  fs.writeFileSync(path.join(OUT, 'transfers.json'), JSON.stringify(result, null, 2));
  console.log = quiet;
  console.log(JSON.stringify({
    differingSections,
    differingResponses: diffs,
    statusMismatches,
    log,
    diffDetail: diffs.reduce((o, k) => {
      o[k] = { ref: errShape(responseMap[k].a), new: errShape(responseMap[k].b) };
      return o;
    }, {}),
  }, null, 2));
  refSys.close();
  newSys.close();
  process.exit(0);
})().catch((e) => { console.error('FATAL', e && e.stack || e); process.exit(1); });
