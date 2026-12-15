'use strict';

/**
 * 📒 يومية التحويلات + تقفيل الشفت — منقول من `D:\elos-full\db\transfer-closings.js`
 * (Migration 200) بحرفه.
 *
 * «التقفيلة» = لقطة للنافذة من آخر تقفيلة سارية لفرع الجهاز لحد دلوقتي. لكل
 * محفظة: افتتاحي / داخل / خارج / ختامي (رصيد السيستم) + رصيد فعلي اختياري
 * والفرق (توثيق فقط). كاش التحويلات يُرحَّل للخزنة الرئيسية (نقل أصل
 * `affects_capital=0, affects_profit=0`). حدود النافذة بأرقام الصفوف لا بالوقت.
 */

const { roundMoney, moneyDp } = require('./money');
const { withTransaction } = require('./tx');
const { BackendError, CODES } = require('./errors');

class TcError extends BackendError {
  constructor(message, status = 400) {
    const code = status === 404 ? CODES.NOT_FOUND
      : status === 409 ? CODES.CONFLICT
        : status === 403 ? CODES.FORBIDDEN
          : CODES.INVALID_INPUT;
    super(code, message);
    this.name = 'TcError';
    this.status = status;
  }
}

const DDL = `
CREATE TABLE IF NOT EXISTS transfer_shift_closings (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  opened_at TEXT,
  closed_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  from_movement_id INTEGER NOT NULL DEFAULT 0,
  to_movement_id INTEGER NOT NULL DEFAULT 0,
  from_transfer_id INTEGER NOT NULL DEFAULT 0,
  to_transfer_id INTEGER NOT NULL DEFAULT 0,
  transfers_count INTEGER NOT NULL DEFAULT 0,
  deposits_count INTEGER NOT NULL DEFAULT 0,
  deposits_total REAL NOT NULL DEFAULT 0,
  withdrawals_count INTEGER NOT NULL DEFAULT 0,
  withdrawals_total REAL NOT NULL DEFAULT 0,
  commission_total REAL NOT NULL DEFAULT 0,
  commission_collected REAL NOT NULL DEFAULT 0,
  commission_deferred REAL NOT NULL DEFAULT 0,
  deferred_count INTEGER NOT NULL DEFAULT 0,
  deferred_total REAL NOT NULL DEFAULT 0,
  voided_count INTEGER NOT NULL DEFAULT 0,
  opening_total REAL NOT NULL DEFAULT 0,
  in_total REAL NOT NULL DEFAULT 0,
  out_total REAL NOT NULL DEFAULT 0,
  closing_total REAL NOT NULL DEFAULT 0,
  sweep_amount REAL NOT NULL DEFAULT 0,
  remaining_total REAL NOT NULL DEFAULT 0,
  actual_total REAL,
  diff_total REAL,
  cash_wallet_id INTEGER,
  safe_wallet_id INTEGER,
  safe_transaction_id INTEGER,
  sweep_movement_id INTEGER,
  notes TEXT,
  closed_by TEXT,
  user_id INTEGER,
  idempotency_key TEXT,
  branch_id INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX IF NOT EXISTS idx_transfer_shift_closings_branch ON transfer_shift_closings(branch_id, id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_transfer_shift_closings_idem ON transfer_shift_closings(idempotency_key) WHERE idempotency_key IS NOT NULL;

CREATE TABLE IF NOT EXISTS transfer_shift_closing_lines (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  closing_id INTEGER NOT NULL,
  wallet_id INTEGER NOT NULL,
  wallet_name TEXT,
  wallet_type TEXT,
  opening_balance REAL NOT NULL DEFAULT 0,
  total_in REAL NOT NULL DEFAULT 0,
  total_out REAL NOT NULL DEFAULT 0,
  closing_balance REAL NOT NULL DEFAULT 0,
  swept_amount REAL NOT NULL DEFAULT 0,
  remaining_balance REAL NOT NULL DEFAULT 0,
  actual_balance REAL,
  diff REAL,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  branch_id INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX IF NOT EXISTS idx_transfer_shift_closing_lines_closing ON transfer_shift_closing_lines(closing_id);
CREATE INDEX IF NOT EXISTS idx_transfer_shift_closing_lines_branch ON transfer_shift_closing_lines(branch_id);
`;

const TABLES = ['transfer_shift_closings', 'transfer_shift_closing_lines'];

function ensureTransferClosingTables(db) {
  const before = new Set(db.prepare(`SELECT name FROM sqlite_master WHERE type='table' AND name IN ('transfer_shift_closings','transfer_shift_closing_lines')`).all().map((r) => r.name));
  db.exec(DDL);
  return TABLES.filter((t) => !before.has(t));
}

// ───────────────────────────── تصنيف الحركات ─────────────────────────────
const CATEGORY_LABELS = {
  transfer: 'تحويلات',
  commission: 'عمولات',
  void: 'عكس إلغاء تحويل',
  float_in: 'شحن رصيد',
  float_out: 'سحب رصيد',
  float_in_safe: 'شحن من الخزنة',
  float_out_safe: 'ترحيل يدوي للخزنة',
  closing_sweep: 'ترحيل التقفيل للخزنة',
  deferred_repay: 'سداد آجل',
  deferred_repay_void: 'عكس سداد آجل',
  other: 'حركات أخرى',
};

function categoryOf(ref) {
  const r = String(ref || '');
  if (/^transfer_closing_\d+$/.test(r)) return 'closing_sweep';
  if (/^transfer_\d+$/.test(r)) return 'transfer';
  if (/^commission_\d+$/.test(r)) return 'commission';
  if (/^void_transfer_\d+$/.test(r)) return 'void';
  if (/^deferred_repay_\d+$/.test(r)) return 'deferred_repay';
  if (/^void_deferred_repay_\d+$/.test(r)) return 'deferred_repay_void';
  if (['float_in', 'float_out', 'float_in_safe', 'float_out_safe'].includes(r)) return r;
  return 'other';
}

const sumBy = (rows, f, r2) => r2(rows.reduce((s, x) => s + (Number(f(x)) || 0), 0));

/** آخر تقفيلة للفرع (مفيش إعادة فتح — فكلها سارية) */
function lastClosing(db, branchId) {
  return db.prepare(`SELECT * FROM transfer_shift_closings WHERE branch_id = ? ORDER BY id DESC LIMIT 1`).get(branchId) || null;
}

function todayStart(db) {
  return db.prepare(`SELECT date('now','localtime') || ' 00:00:00' AS t`).get().t;
}

/**
 * نافذة الشفت المفتوح: من بعد آخر تقفيلة (بالأرقام) لحد دلوقتي.
 * أول تقفيلة: من أول النهاردة.
 */
function openShiftWindow(db, branchId) {
  const prev = lastClosing(db, branchId);
  if (prev) {
    return {
      kind: 'ids', fromM: prev.to_movement_id, toM: null, fromT: prev.to_transfer_id, toT: null,
      opened_at: prev.closed_at, prev_closing_id: prev.id,
    };
  }
  const start = todayStart(db);
  const fromM = db.prepare(`
    SELECT COALESCE(MAX(m.id), 0) AS m FROM transfer_wallet_movements m
    JOIN transfer_wallets w ON w.id = m.wallet_id
    WHERE w.branch_id = ? AND m.created_at < ?`).get(branchId, start).m;
  const fromT = db.prepare(`
    SELECT COALESCE(MAX(id), 0) AS m FROM money_transfers
    WHERE branch_id = ? AND independent = 1 AND created_at < ?`).get(branchId, start).m;
  return { kind: 'ids', fromM, toM: null, fromT, toT: null, opened_at: start, prev_closing_id: null };
}

// شروط SQL للنافذة (حركات m / تحويلات mt) + شرط «بعد النافذة» للحركات
function windowSql(win) {
  if (win.kind === 'time') {
    return {
      mIn: `m.created_at >= @start AND m.created_at <= @end`,
      mAfter: `m.created_at > @end`,
      tIn: `mt.created_at >= @start AND mt.created_at <= @end`,
    };
  }
  return {
    mIn: `m.id > @fromM` + (win.toM != null ? ` AND m.id <= @toM` : ''),
    mAfter: win.toM != null ? `m.id > @toM` : `0`,
    tIn: `mt.id > @fromT` + (win.toT != null ? ` AND mt.id <= @toT` : ''),
  };
}

function mainCashWallet(db, branchId) {
  return db.prepare(`SELECT * FROM transfer_wallets WHERE branch_id = ? AND type = 'cash' AND is_active = 1 ORDER BY is_default DESC, id LIMIT 1`).get(branchId) || null;
}

/**
 * الحسبة كلها — تقرير اليوم / الشفت المفتوح / معاينة التقفيل.
 * المعادلة لكل محفظة: افتتاحي + داخل − خارج = ختامي، والختامي = الرصيد الحالي − صافي
 * الحركات بعد النافذة (فمحفظة مالهاش حركات افتتاحيها = ختاميها = رصيدها).
 */
function computeWindow(db, branchId, win, voidedAfter /* to_movement_id للتقفيلة المحفوظة */) {
  const dp = moneyDp(db);
  const r2 = (v) => roundMoney(Number(v) || 0, dp);
  const w = windowSql(win);
  // node:sqlite يرفض المعاملات المسمّاة الزائدة عن المذكورة في الاستعلام —
  // فلكل استعلام كائن معاملاته هو، لا كائن واحد للجميع.
  const pBase = win.kind === 'time' ? { b: branchId, start: win.start, end: win.end } : null;
  const pm = pBase || Object.assign({ b: branchId, fromM: win.fromM }, win.toM != null ? { toM: win.toM } : {});
  const pa = win.kind === 'time' ? { b: branchId, end: win.end } : Object.assign({ b: branchId }, win.toM != null ? { toM: win.toM } : {});
  const pt = pBase || Object.assign({ b: branchId, fromT: win.fromT }, win.toT != null ? { toT: win.toT } : {});
  // تقفيلة محفوظة: التحويل اللي اتلغى **بعد** التقفيل (أدمن) كان محسوب في اللقطة → يفضل في الكشف بعلامة
  const laterVoid = `EXISTS (SELECT 1 FROM transfer_wallet_movements v WHERE v.ref = 'void_transfer_' || mt.id AND v.id > @va)`;
  const notVoided = voidedAfter != null ? `(mt.voided_at IS NULL OR ${laterVoid})` : `mt.voided_at IS NULL`;
  const isVoided = voidedAfter != null ? `(mt.voided_at IS NOT NULL AND NOT ${laterVoid})` : `mt.voided_at IS NOT NULL`;
  const ptv = Object.assign({}, pt, voidedAfter != null ? { va: voidedAfter } : {});

  const wallets = db.prepare(`
    SELECT w.id, w.name, w.type, w.balance, w.is_active, w.is_default, w.sort_order
    FROM transfer_wallets w
    WHERE w.branch_id = @b AND (w.is_active = 1 OR EXISTS (
      SELECT 1 FROM transfer_wallet_movements m WHERE m.wallet_id = w.id AND ${w.mIn}))
    ORDER BY w.sort_order, w.id`).all(pm);

  const inWin = db.prepare(`
    SELECT m.wallet_id,
      COALESCE(SUM(CASE WHEN m.kind = 'in' THEN m.amount ELSE 0 END), 0) AS tin,
      COALESCE(SUM(CASE WHEN m.kind = 'out' THEN m.amount ELSE 0 END), 0) AS tout
    FROM transfer_wallet_movements m JOIN transfer_wallets w ON w.id = m.wallet_id
    WHERE w.branch_id = @b AND ${w.mIn} GROUP BY m.wallet_id`).all(pm);
  const after = db.prepare(`
    SELECT m.wallet_id, COALESCE(SUM(CASE WHEN m.kind = 'in' THEN m.amount ELSE -m.amount END), 0) AS net
    FROM transfer_wallet_movements m JOIN transfer_wallets w ON w.id = m.wallet_id
    WHERE w.branch_id = @b AND ${w.mAfter} GROUP BY m.wallet_id`).all(pa);
  const inMap = new Map(inWin.map((r) => [r.wallet_id, r]));
  const afterMap = new Map(after.map((r) => [r.wallet_id, r.net]));
  const cash = mainCashWallet(db, branchId);

  const lines = wallets.map((x) => {
    const t = inMap.get(x.id) || { tin: 0, tout: 0 };
    const closing = r2((Number(x.balance) || 0) - (Number(afterMap.get(x.id)) || 0));
    const tin = r2(t.tin), tout = r2(t.tout);
    return {
      wallet_id: x.id, wallet_name: x.name, wallet_type: x.type,
      is_main_cash: !!(cash && cash.id === x.id), is_active: x.is_active ? 1 : 0,
      opening_balance: r2(closing - tin + tout), total_in: tin, total_out: tout, closing_balance: closing,
    };
  });

  // الحركات كلها في النافذة — للتصنيف وقسم «حركات غير التحويلات»
  const moves = db.prepare(`
    SELECT m.id, m.created_at, m.wallet_id, w.name AS wallet_name, m.kind, m.amount, m.balance_after, m.ref, m.note, m.username
    FROM transfer_wallet_movements m JOIN transfer_wallets w ON w.id = m.wallet_id
    WHERE w.branch_id = @b AND ${w.mIn} ORDER BY m.id`).all(pm);
  const cats = new Map();
  const otherMoves = [];
  for (const m of moves) {
    const c = categoryOf(m.ref);
    const g = cats.get(c) || { category: c, label: CATEGORY_LABELS[c], count: 0, total_in: 0, total_out: 0 };
    g.count++;
    if (m.kind === 'in') g.total_in += Number(m.amount) || 0; else g.total_out += Number(m.amount) || 0;
    cats.set(c, g);
    if (c !== 'transfer' && c !== 'commission') otherMoves.push(Object.assign({ category: c, category_label: CATEGORY_LABELS[c] }, m));
  }
  const movements_breakdown = [...cats.values()].map((g) => Object.assign(g, { total_in: r2(g.total_in), total_out: r2(g.total_out) }));

  // التحويلات (غير الملغية) في النافذة
  const transfers = db.prepare(`
    SELECT mt.id, mt.created_at, mt.transfer_type, mt.direction, mt.transfer_amount, mt.commission,
      COALESCE(mt.commission_included, 0) AS commission_included,
      mt.customer_name, mt.customer_phone, mt.client_id, c.name AS client_name, mt.username, mt.notes,
      CASE WHEN mt.client_id IS NOT NULL THEN 1 ELSE 0 END AS is_deferred,
      fw.name AS from_wallet_name, tw.name AS to_wallet_name,
      CASE WHEN mt.voided_at IS NOT NULL THEN 1 ELSE 0 END AS voided_after_close
    FROM money_transfers mt
    LEFT JOIN clients c ON c.id = mt.client_id
    LEFT JOIN transfer_wallets fw ON fw.id = mt.from_wallet_id
    LEFT JOIN transfer_wallets tw ON tw.id = mt.to_wallet_id
    WHERE mt.branch_id = @b AND mt.independent = 1 AND ${notVoided} AND ${w.tIn}
    ORDER BY mt.created_at, mt.id`).all(ptv);
  const voidedCount = db.prepare(`
    SELECT COUNT(*) AS n FROM money_transfers mt
    WHERE mt.branch_id = @b AND mt.independent = 1 AND ${isVoided} AND ${w.tIn}`).get(ptv).n;

  const listOf = (dir) => {
    const rows = transfers.filter((t) => t.direction === dir);
    const def = rows.filter((t) => t.is_deferred);
    return {
      rows,
      totals: {
        count: rows.length,
        amount: sumBy(rows, (t) => t.transfer_amount, r2),
        commission: sumBy(rows, (t) => t.commission, r2),
        deferred_count: def.length,
        deferred_amount: sumBy(def, (t) => t.transfer_amount, r2),
        deferred_commission: sumBy(def, (t) => t.commission, r2),
      },
    };
  };
  const withdrawals = listOf('withdraw');
  const deposits = listOf('deposit');
  const deferred = transfers.filter((t) => t.is_deferred);
  const commissionTotal = sumBy(transfers, (t) => t.commission, r2);
  const commissionDeferred = sumBy(deferred, (t) => t.commission, r2);

  const summary = {
    transfers_count: transfers.length,
    deposits_count: deposits.totals.count, deposits_total: deposits.totals.amount,
    withdrawals_count: withdrawals.totals.count, withdrawals_total: withdrawals.totals.amount,
    commission_total: commissionTotal,
    commission_collected: r2(commissionTotal - commissionDeferred),
    commission_deferred: commissionDeferred,
    deferred_count: deferred.length,
    // الدين اللي اتسجّل على العملاء = المبلغ + العمولة (نفس صيغة كشف العميل)
    deferred_total: sumBy(deferred, (t) => (Number(t.transfer_amount) || 0) + (Number(t.commission) || 0), r2),
    voided_count: voidedCount,
  };
  const totals = {
    opening_total: sumBy(lines, (l) => l.opening_balance, r2),
    in_total: sumBy(lines, (l) => l.total_in, r2),
    out_total: sumBy(lines, (l) => l.total_out, r2),
    closing_total: sumBy(lines, (l) => l.closing_balance, r2),
  };
  return {
    wallets: lines, totals, summary, withdrawals, deposits, movements_breakdown, other_movements: otherMoves,
    main_cash_wallet_id: cash ? cash.id : null,
  };
}

// ───────────────────────────── التقرير (قراءة بس) ─────────────────────────────
/**
 * mode: date (YYYY-MM-DD) | from/to مدة شاملة الطرفين (4.3.1) | closing_id | الشفت المفتوح (الافتراضي)
 */
function report(db, branchId, opts) {
  opts = opts || {};
  if (opts.closing_id) return closingDetail(db, opts.closing_id, opts.viewBranch);
  if (opts.date) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(opts.date))) throw new TcError('التاريخ لازم يكون YYYY-MM-DD');
    const win = { kind: 'time', start: opts.date + ' 00:00:00', end: opts.date + ' 23:59:59' };
    return Object.assign({
      ok: true, mode: 'date', date: opts.date, branch_id: branchId,
      from: win.start, to: win.end,
    }, computeWindow(db, branchId, win));
  }
  // 📅 4.3.1: مدة من يوم ليوم (الطرفين داخلين) — نفس حسبة «يوم بالتاريخ» على نافذة أطول
  if (opts.from || opts.to) {
    const isDay = (v) => /^\d{4}-\d{2}-\d{2}$/.test(String(v || ''));
    if (!isDay(opts.from) || !isDay(opts.to)) throw new TcError('حدّد تاريخ البداية والنهاية (YYYY-MM-DD)');
    if (opts.from > opts.to) throw new TcError('تاريخ البداية لازم يكون قبل تاريخ النهاية');
    const win = { kind: 'time', start: opts.from + ' 00:00:00', end: opts.to + ' 23:59:59' };
    return Object.assign({
      ok: true, mode: 'range', date_from: opts.from, date_to: opts.to, branch_id: branchId,
      from: win.start, to: win.end,
    }, computeWindow(db, branchId, win));
  }
  const win = openShiftWindow(db, branchId);
  return Object.assign({
    ok: true, mode: 'shift', branch_id: branchId, from: win.opened_at, to: null,
    prev_closing_id: win.prev_closing_id,
  }, computeWindow(db, branchId, win));
}

// ───────────────────────────── التقفيل ─────────────────────────────
function parseActuals(raw, r2) {
  const out = new Map();
  if (!raw) return out;
  const put = (k, v) => {
    if (v === null || v === undefined || v === '') return;
    const n = Number(v);
    if (!isFinite(n) || n < 0) throw new TcError('الرصيد الفعلي لازم يكون رقم موجب أو صفر');
    out.set(Number(k), r2(n));
  };
  if (Array.isArray(raw)) raw.forEach((x) => x && put(x.wallet_id, x.actual_balance));
  else if (typeof raw === 'object') Object.keys(raw).forEach((k) => put(k, raw[k]));
  return out;
}

/**
 * POST التقفيل — كله جوه transaction واحدة:
 *   لقطة النافذة → صف التقفيلة + سطور المحافظ → ترحيل الكاش (حركة out + قيد خزنة
 *   بنفس شكل الترحيل اليدوي) → أرقام حدود النافذة.
 * p: { sweep_amount?, safe_wallet_id?, actual_balances?, notes?, prev_closing_id?, idempotency_key? }
 */
function closeShift(db, branchId, p, who) {
  p = p || {};
  who = who || {};
  const dp = moneyDp(db);
  const r2 = (v) => roundMoney(Number(v) || 0, dp);
  const idem = (typeof p.idempotency_key === 'string' && p.idempotency_key.trim()) ? p.idempotency_key.trim() : null;
  if (idem) {
    const ex = db.prepare(`SELECT id FROM transfer_shift_closings WHERE idempotency_key = ?`).get(idem);
    if (ex) return Object.assign(closingDetail(db, ex.id), { duplicate: true });
  }
  const actuals = parseActuals(p.actual_balances, r2);
  const notes = (typeof p.notes === 'string' && p.notes.trim()) ? p.notes.trim().slice(0, 1000) : null;

  const closingId = withTransaction(db, () => {
    const prev = lastClosing(db, branchId);
    // الشاشة بتبعت رقم آخر تقفيلة شافتها في المعاينة: لو حد قفل في النص (أو دبل كليك)
    // التقفيلة التانية كانت هترحّل الفكة اللي اتسابت للشفت الجاي.
    // إجباري: null = «مفيش تقفيلة قبل كده» (أول تقفيلة في الفرع).
    if (p.prev_closing_id === undefined) throw new TcError('ابعت prev_closing_id من المعاينة (null لو أول تقفيلة)');
    const expected = (p.prev_closing_id === null || p.prev_closing_id === '') ? 0 : (Number(p.prev_closing_id) || 0);
    if (expected !== (prev ? prev.id : 0)) throw new TcError('اتعملت تقفيلة تانية من ساعة ما فتحت المعاينة — حدّث الصفحة وراجع الأرقام', 409);
    const win = openShiftWindow(db, branchId);
    // حدود النافذة: آخر حركة وآخر تحويل لحظة التقفيل (قبل حركة الترحيل)
    const toT = db.prepare(`SELECT COALESCE(MAX(id), 0) AS m FROM money_transfers WHERE branch_id = ? AND independent = 1`).get(branchId).m;
    const toMBefore = db.prepare(`SELECT COALESCE(MAX(m.id), 0) AS m FROM transfer_wallet_movements m JOIN transfer_wallets w ON w.id = m.wallet_id WHERE w.branch_id = ?`).get(branchId).m;
    win.toT = Math.max(toT, win.fromT);
    win.toM = Math.max(toMBefore, win.fromM);
    const snap = computeWindow(db, branchId, win);

    for (const k of actuals.keys()) {
      if (!snap.wallets.some((l) => l.wallet_id === k)) throw new TcError(`المحفظة #${k} مش من محافظ التحويلات في الفرع ده`);
    }

    // مبلغ الترحيل: الافتراضي كل رصيد كاش السيستم
    const cashLine = snap.wallets.find((l) => l.is_main_cash) || null;
    const cashBal = cashLine ? cashLine.closing_balance : 0;
    let sweep;
    if (p.sweep_amount === undefined || p.sweep_amount === null || p.sweep_amount === '') sweep = Math.max(0, cashBal);
    else {
      sweep = Number(p.sweep_amount);
      if (!isFinite(sweep) || sweep < 0) throw new TcError('مبلغ الترحيل لازم يكون رقم موجب أو صفر');
    }
    sweep = r2(sweep);
    if (sweep > r2(cashBal)) throw new TcError(`مبلغ الترحيل (${sweep}) أكبر من رصيد كاش التحويلات (${cashBal})`);
    if (sweep > 0 && !cashLine) throw new TcError('مفيش محفظة كاش تحويلات نشطة للترحيل منها');

    // محفظة الخزنة — نفس اختيار transfer-wallet-adjust (dest=safe)
    let safeWallet = null;
    if (sweep > 0) {
      if (p.safe_wallet_id) {
        safeWallet = db.prepare(`SELECT * FROM payment_wallets WHERE branch_id = ? AND id = ? AND is_active = 1`).get(branchId, Number(p.safe_wallet_id));
      } else {
        safeWallet = db.prepare(`SELECT * FROM payment_wallets WHERE branch_id = ? AND type = 'cash' AND is_default = 1 AND is_active = 1 LIMIT 1`).get(branchId)
          || db.prepare(`SELECT * FROM payment_wallets WHERE branch_id = ? AND type = 'cash' AND is_active = 1 ORDER BY id LIMIT 1`).get(branchId);
      }
      if (!safeWallet) throw new TcError('محفظة الخزنة غير موجودة', 404);
    }

    const lineRows = snap.wallets.map((l) => {
      const swept = l.is_main_cash ? sweep : 0;
      const actual = actuals.has(l.wallet_id) ? actuals.get(l.wallet_id) : null;
      return Object.assign({}, l, {
        swept_amount: swept,
        remaining_balance: r2(l.closing_balance - swept),
        actual_balance: actual,
        // الفرق = الفعلي − رصيد السيستم قبل الترحيل (الجرد بيتعمل قبل ما الفلوس تتشال)
        diff: actual === null ? null : r2(actual - l.closing_balance),
      });
    });
    const withActual = lineRows.filter((l) => l.actual_balance !== null);
    const actualTotal = withActual.length ? sumBy(withActual, (l) => l.actual_balance, r2) : null;
    const diffTotal = withActual.length ? sumBy(withActual, (l) => l.diff, r2) : null;
    const s = snap.summary, t = snap.totals;

    const ins = db.prepare(`
      INSERT INTO transfer_shift_closings (opened_at, from_movement_id, to_movement_id, from_transfer_id, to_transfer_id,
        transfers_count, deposits_count, deposits_total, withdrawals_count, withdrawals_total,
        commission_total, commission_collected, commission_deferred, deferred_count, deferred_total, voided_count,
        opening_total, in_total, out_total, closing_total, sweep_amount, remaining_total, actual_total, diff_total,
        cash_wallet_id, safe_wallet_id, notes, closed_by, user_id, idempotency_key, branch_id)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
      win.opened_at, win.fromM, win.toM, win.fromT, win.toT,
      s.transfers_count, s.deposits_count, s.deposits_total, s.withdrawals_count, s.withdrawals_total,
      s.commission_total, s.commission_collected, s.commission_deferred, s.deferred_count, s.deferred_total, s.voided_count,
      t.opening_total, t.in_total, t.out_total, t.closing_total, sweep, r2(t.closing_total - sweep), actualTotal, diffTotal,
      cashLine ? cashLine.wallet_id : null, safeWallet ? safeWallet.id : null, notes, who.username || null, who.userId || null, idem, branchId);
    const cid = Number(ins.lastInsertRowid);

    const insLine = db.prepare(`
      INSERT INTO transfer_shift_closing_lines (closing_id, wallet_id, wallet_name, wallet_type, opening_balance, total_in, total_out,
        closing_balance, swept_amount, remaining_balance, actual_balance, diff, branch_id)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
    for (const l of lineRows) {
      insLine.run(cid, l.wallet_id, l.wallet_name, l.wallet_type, l.opening_balance, l.total_in, l.total_out,
        l.closing_balance, l.swept_amount, l.remaining_balance, l.actual_balance, l.diff, branchId);
    }

    let safeTxId = null, sweepMoveId = null, toM = win.toM;
    if (sweep > 0) {
      // نفس «ترحيل فايض للخزنة» (transfer-wallet-adjust kind=out dest=safe) بالظبط:
      // حارس ذرّي على الرصيد + حركة out + قيد خزنة deposit/transfer_float_return
      // ⚠️ الرصيد REAL وبيتراكم فيه كسر عائم، والمبلغ المرحّل متقرّب — سماحية 1e-6
      const upd = db.prepare(`UPDATE transfer_wallets
        SET balance = CASE WHEN ABS(balance - ?) < 0.000001 THEN 0 ELSE balance - ? END, updated_at = datetime('now','localtime')
        WHERE id = ? AND balance - ? >= -0.000001`).run(sweep, sweep, cashLine.wallet_id, sweep);
      if (upd.changes === 0) throw new TcError(`الرصيد غير كافٍ في «${cashLine.wallet_name}»`);
      const afterBal = db.prepare(`SELECT balance FROM transfer_wallets WHERE id = ?`).get(cashLine.wallet_id).balance;
      sweepMoveId = Number(db.prepare(`INSERT INTO transfer_wallet_movements (wallet_id, kind, amount, balance_after, ref, note, user_id, username) VALUES (?, 'out', ?, ?, ?, ?, ?, ?)`)
        .run(cashLine.wallet_id, sweep, afterBal, `transfer_closing_${cid}`, `ترحيل تقفيلة التحويلات #${cid} للخزنة «${safeWallet.name}»`, who.userId || null, who.username || null).lastInsertRowid);
      const payMethod = safeWallet.type === 'cash' ? 'cash' : (safeWallet.type === 'mobile_wallet' ? 'card' : 'transfer');
      safeTxId = Number(db.prepare(`INSERT INTO safe_transactions(type, sub_type, amount, category, description, payment_method, wallet_type, wallet_id, reference_type, reference_id, affects_capital, affects_profit, created_by)
        VALUES ('deposit', 'transfer_float_return', ?, 'ترحيل من محفظة تحويلات', ?, ?, ?, ?, 'transfer_wallet', ?, 0, 0, ?)`)
        .run(sweep, `ترحيل فايض «${cashLine.wallet_name}» للخزنة — تقفيلة التحويلات #${cid}`, payMethod, safeWallet.type, safeWallet.id, cashLine.wallet_id, who.username || 'system').lastInsertRowid);
      toM = sweepMoveId; // حركة الترحيل جزء من الشفت المقفول → افتتاحي اللي بعده = الباقي
    }
    db.prepare(`UPDATE transfer_shift_closings SET to_movement_id = ?, safe_transaction_id = ?, sweep_movement_id = ? WHERE id = ?`)
      .run(toM, safeTxId, sweepMoveId, cid);
    return cid;
  });
  return closingDetail(db, closingId);
}

// ───────────────────────────── القراءة ─────────────────────────────
function closingDetail(db, id, viewBranch) {
  const c = db.prepare(`SELECT * FROM transfer_shift_closings WHERE id = ?`).get(Number(id));
  if (!c || (viewBranch != null && Number(c.branch_id) !== Number(viewBranch))) throw new TcError('التقفيلة غير موجودة', 404);
  const lines = db.prepare(`SELECT * FROM transfer_shift_closing_lines WHERE closing_id = ? ORDER BY id`).all(c.id);
  // الكشوف التفصيلية من الصفوف نفسها (نفس حدود النافذة المحفوظة) — الأرصدة من اللقطة
  const win = { kind: 'ids', fromM: c.from_movement_id, toM: c.to_movement_id, fromT: c.from_transfer_id, toT: c.to_transfer_id };
  const live = computeWindow(db, c.branch_id, win, c.to_movement_id);
  return {
    ok: true, mode: 'closing', closing: c, lines,
    from: c.opened_at, to: c.closed_at,
    summary: {
      transfers_count: c.transfers_count, deposits_count: c.deposits_count, deposits_total: c.deposits_total,
      withdrawals_count: c.withdrawals_count, withdrawals_total: c.withdrawals_total,
      commission_total: c.commission_total, commission_collected: c.commission_collected, commission_deferred: c.commission_deferred,
      deferred_count: c.deferred_count, deferred_total: c.deferred_total, voided_count: c.voided_count,
    },
    withdrawals: live.withdrawals, deposits: live.deposits,
    movements_breakdown: live.movements_breakdown, other_movements: live.other_movements,
  };
}

function listClosings(db, branchSql, opts) {
  opts = opts || {};
  const limit = Math.min(Math.max(parseInt(opts.limit, 10) || 50, 1), 500);
  const offset = Math.max(parseInt(opts.offset, 10) || 0, 0);
  const args = [];
  let where = `WHERE ${branchSql}`;
  if (opts.from && /^\d{4}-\d{2}-\d{2}$/.test(opts.from)) { where += ` AND closed_at >= ?`; args.push(opts.from + ' 00:00:00'); }
  if (opts.to && /^\d{4}-\d{2}-\d{2}$/.test(opts.to)) { where += ` AND closed_at <= ?`; args.push(opts.to + ' 23:59:59'); }
  const rows = db.prepare(`
    SELECT id, branch_id, opened_at, closed_at, closed_by, transfers_count, deposits_count, deposits_total,
      withdrawals_count, withdrawals_total, commission_total, commission_collected, commission_deferred,
      deferred_count, deferred_total, opening_total, in_total, out_total, closing_total, sweep_amount,
      remaining_total, actual_total, diff_total, notes
    FROM transfer_shift_closings ${where} ORDER BY closed_at DESC, id DESC LIMIT ? OFFSET ?`).all(...args, limit, offset);
  const total = db.prepare(`SELECT COUNT(*) AS n FROM transfer_shift_closings ${where}`).get(...args).n;
  return { ok: true, closings: rows, total, limit, offset, has_more: offset + rows.length < total };
}

/** التحويل ده جوه يومية مقفولة؟ (لقفل الإلغاء) */
function lockingClosing(db, transfer) {
  if (!transfer) return null;
  return db.prepare(`SELECT id, closed_at FROM transfer_shift_closings WHERE branch_id = ? AND to_transfer_id >= ? AND from_transfer_id < ? ORDER BY id LIMIT 1`)
    .get(Number(transfer.branch_id) || 1, transfer.id, transfer.id) || null;
}

/** الحركة دي جوه يومية مقفولة؟ (لقفل عكس سداد الآجل — نفس فكرة lockingClosing بأرقام الحركات) */
function lockingMovementClosing(db, branchId, movementId) {
  if (!movementId) return null;
  return db.prepare(`SELECT id, closed_at FROM transfer_shift_closings WHERE branch_id = ? AND to_movement_id >= ? AND from_movement_id < ? ORDER BY id LIMIT 1`)
    .get(Number(branchId) || 1, movementId, movementId) || null;
}

module.exports = {
  ensureTransferClosingTables, report, closeShift, closingDetail, listClosings, lockingClosing, lockingMovementClosing,
  categoryOf, CATEGORY_LABELS, TcError, TABLES,
};
