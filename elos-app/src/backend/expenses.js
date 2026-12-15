'use strict';

/**
 * 🧾 المصروفات — العرض الموحّد والملخص والمصروفات المتكررة.
 *
 * المرجع: `D:\elos-full\db.js` — 19057 · 19074 · 19086 · 19223 · 19247
 * و`db/stats.js` — `safeExpenseWhere` · `expenseKeys` · `ownerWithdrawalKeys`.
 *
 * ═══ لماذا هذا الملف مهم ═══
 * صفحة المصروفات والخزينة كانتا تعريفين مختلفين لـ«مصروف»، فالرقم يختلف
 * بينهما. هنا تعريف واحد: `safeExpenseWhere` المنقول حرفًا في
 * `src/main/statement.js` — نفس الشرط للقائمة والملخص وللخزينة.
 *
 *   • `expenses-list` و`expenses-summary` يتشاركان **نفس** الـWHERE ونفس
 *     تعبير `kind`، فيستحيل أن يختلف مجموع الكروت عن صفوف الجدول.
 *   • «محصّل» هنا: مصروفات تشغيلية + رواتب/سلف + مسحوبات مالك.
 *   • المتكرر: قالب `safe_transaction_templates` بـ`is_recurring = 1`،
 *     والتوليد ذرّي: صف مصروف + تعليم `last_generated_month` معًا.
 */

const { BackendError, ValidationError, NotFoundError, CODES } = require('./errors');
const { withTransaction } = require('./tx');
const { moneyDp, roundMoney } = require('./money');
const { currentBranchId } = require('./settings');
const { posInt } = require('./text');
const {
  safeExpenseWhere, EXPENSE_KEYS, OWNER_WITHDRAWAL_KEYS,
} = require('../main/statement');

/** نفس `DATE_PARAM_RE` عندهم (context.js:227) — بما فيه الوقت الاختياري. */
const DATE_PARAM_RE = /^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2})?)?$/;

/** `dateParam(v, msg)` عندهم — يرمي 400 عند الصيغة الخاطئة، لا يمرّر null. */
function strictDateParam(v, msg) {
  if (v === null || v === undefined) return null;
  const s = String(v).trim();
  if (!s) return null;
  if (!DATE_PARAM_RE.test(s)) throw new ValidationError('expenses', msg, msg);
  return s;
}

class ExpensesBackend {
  /** @param {{db: import('../db').AppDatabase, views?: object}} opts */
  constructor({ db, views } = {}) {
    if (!db) throw new BackendError('E_NO_DATABASE', 'قاعدة البيانات مطلوبة لشريحة المصروفات');
    this.app = db;
    this.views = views || null;
  }

  get conn() { return this.app.db; }

  _tx(fn) { return withTransaction(this.conn, fn); }

  _dp() { return moneyDp(this.conn); }

  _r(v) { return roundMoney(Number(v) || 0, this._dp()); }

  _branch() { return currentBranchId(this.conn); }

  _own(alias) {
    const col = alias ? `${alias}.branch_id` : 'branch_id';
    return `${col} = ${this._branch()}`;
  }

  _scope(alias, url) {
    if (this.views && typeof this.views.scope === 'function') return this.views.scope(alias, url);
    return this._own(alias);
  }

  /** `EXPENSES_SCOPE` — db.js:19189: حيّ + نطاق العرض + تعريف المصروف الموحّد. */
  _expensesScope(url) {
    return (a) => `${a}.deleted_at IS NULL AND ${this._scope(a, url)} AND (${safeExpenseWhere(a)} OR ${a}.reference_type = 'salary')`;
  }

  /** `EXPENSE_KIND_SQL` — db.js:19204. */
  static get KIND_SQL() {
    return `
      CASE
        WHEN st.reference_type = 'salary' OR st.sub_type = 'salary' OR st.category = 'رواتب'
             OR st.reference_type = 'advance' OR st.sub_type = 'advance' OR st.category = 'سلف'
             OR (SELECT ec.kind FROM expense_categories ec WHERE ec.name = TRIM(COALESCE(st.category, '')) LIMIT 1) = 'salary' THEN 'salary'
        WHEN st.sub_type = 'owner_withdrawal' OR st.category = 'سحب شخصي'
             OR st.category LIKE 'سحب شخصي%' OR st.category = 'مسحوبات المالك'
             OR (SELECT ec.kind FROM expense_categories ec WHERE ec.name = TRIM(COALESCE(st.category, '')) LIMIT 1) = 'owner_withdrawal' THEN 'owner_withdrawal'
        ELSE 'operating'
      END`;
  }

  /** `expenseFilters` — db.js:19207. نفس الفلاتر للقائمة والملخص. */
  _filters(q, args) {
    const KIND_SQL = ExpensesBackend.KIND_SQL;
    let w = '';
    if (q.from) { w += ` AND date(st.created_at) >= date(@from)`; args.from = strictDateParam(q.from, 'from'); }
    if (q.to) { w += ` AND date(st.created_at) <= date(@to)`; args.to = strictDateParam(q.to, 'to'); }
    if (q.category) { w += ` AND st.category = @category`; args.category = q.category; }
    if (q.kind) { w += ` AND ${KIND_SQL} = @kind`; args.kind = q.kind; }
    if (q.search) {
      w += ` AND (CAST(st.amount AS TEXT) LIKE @search OR st.description LIKE @search OR st.category LIKE @search)`;
      args.search = '%' + q.search + '%';
    }
    return w;
  }

  // ══════════════════════════════════════════════════════════════════
  // GET /expenses-list — db.js:19223
  // ══════════════════════════════════════════════════════════════════
  list(url) {
    const q = Object.fromEntries((url && url.searchParams ? url.searchParams : new URLSearchParams()).entries());
    const args = {};
    const scope = this._expensesScope(url);
    const where = ` WHERE ${scope('st')}` + this._filters(q, args);
    const KIND_SQL = ExpensesBackend.KIND_SQL;

    const LIMIT = 5000; // سقف معلَن — الملخص من السيرفر فمش متأثر بيه
    return this.conn.prepare(`
      SELECT st.*,
        ${KIND_SQL} AS kind,
        CASE WHEN st.reference_type IS NULL AND st.type IN ('expense','withdrawal')
               AND COALESCE(st.sub_type,'') <> 'internal_transfer' THEN 1 ELSE 0 END AS editable
      FROM safe_transactions st${where}
      ORDER BY st.id DESC LIMIT ${LIMIT}
    `).all(args);
  }

  // ══════════════════════════════════════════════════════════════════
  // GET /expenses-summary — db.js:19247
  // ══════════════════════════════════════════════════════════════════
  summary(url) {
    const q = Object.fromEntries((url && url.searchParams ? url.searchParams : new URLSearchParams()).entries());
    const args = {};
    const scope = this._expensesScope(url);
    const where = ` WHERE ${scope('st')}` + this._filters(q, args);
    const KIND_SQL = ExpensesBackend.KIND_SQL;

    const t = this.conn.prepare(`
      SELECT
        COALESCE(SUM(st.amount), 0) AS total,
        COALESCE(SUM(CASE WHEN ${KIND_SQL} = 'operating'         THEN st.amount ELSE 0 END), 0) AS operating,
        COALESCE(SUM(CASE WHEN ${KIND_SQL} = 'salary'            THEN st.amount ELSE 0 END), 0) AS salary,
        COALESCE(SUM(CASE WHEN ${KIND_SQL} = 'owner_withdrawal'  THEN st.amount ELSE 0 END), 0) AS owner,
        COUNT(*) AS count
      FROM safe_transactions st${where}
    `).get(args) || {};

    const byCategory = this.conn.prepare(`
      SELECT COALESCE(NULLIF(TRIM(st.category), ''), 'أخرى') AS category,
             COALESCE(SUM(st.amount), 0) AS total,
             COUNT(*) AS count
      FROM safe_transactions st${where}
      GROUP BY 1 ORDER BY 2 DESC
    `).all(args);

    let userExpense = [];
    let userOwner = [];
    try {
      userExpense = this.conn.prepare('SELECT name FROM expense_categories').all()
        .map((r) => String(r.name).trim());
      userOwner = this.conn.prepare("SELECT name FROM expense_categories WHERE kind = 'owner_withdrawal'").all()
        .map((r) => String(r.name).trim());
    } catch (_) { /* جدول الفئات غير موجود */ }

    return {
      total: this._r(t.total),
      operating: this._r(t.operating),
      salary: this._r(t.salary),
      owner: this._r(t.owner),
      count: t.count || 0,
      by_category: byCategory.map((r) => ({ ...r, total: this._r(r.total) })),
      expense_keys: Array.from(new Set([...EXPENSE_KEYS, ...userExpense])),
      owner_withdrawal_keys: Array.from(new Set([...OWNER_WITHDRAWAL_KEYS, ...userOwner])),
    };
  }

  // ══════════════════════════════════════════════════════════════════
  // GET /expense-recurring — db.js:19057
  // ══════════════════════════════════════════════════════════════════
  recurringList() {
    return this.conn.prepare(`
      SELECT *,
        strftime('%Y-%m','now','localtime') AS _cur_month,
        CAST(strftime('%d','now','localtime') AS INTEGER) AS _cur_day,
        CASE WHEN day_of_month IS NOT NULL
              AND day_of_month <= CAST(strftime('%d','now','localtime') AS INTEGER)
              AND (last_generated_month IS NULL OR last_generated_month <> strftime('%Y-%m','now','localtime'))
             THEN 1 ELSE 0 END AS is_due
      FROM safe_transaction_templates
      WHERE is_recurring = 1 AND type = 'expense'
      ORDER BY day_of_month ASC, name ASC
    `).all();
  }

  // ══════════════════════════════════════════════════════════════════
  // POST /expense-recurring-update — db.js:19074
  // ══════════════════════════════════════════════════════════════════
  recurringUpdate(p = {}) {
    const id = posInt(p.id, 'invalid_id', 'id');
    const tpl = this.conn.prepare('SELECT id FROM safe_transaction_templates WHERE id = ?').get(id);
    if (!tpl) throw new BackendError(CODES.NOT_FOUND, 'القالب غير موجود');
    const dom = (p.day_of_month != null && p.day_of_month !== '')
      ? Math.min(31, Math.max(1, parseInt(p.day_of_month, 10) || 1)) : null;
    this.conn.prepare('UPDATE safe_transaction_templates SET is_recurring = @r, day_of_month = @d WHERE id = @id')
      .run({ r: p.is_recurring ? 1 : 0, d: dom, id });
    return { ok: true };
  }

  // ══════════════════════════════════════════════════════════════════
  // POST /expense-recurring-generate — db.js:19086
  // ══════════════════════════════════════════════════════════════════
  recurringGenerate(p = {}, actor = {}) {
    const id = posInt(p.id, 'invalid_id', 'id');
    const tpl = this.conn.prepare(
      `SELECT * FROM safe_transaction_templates WHERE id = ? AND is_recurring = 1 AND type = 'expense'`
    ).get(id);
    if (!tpl) throw new BackendError(CODES.NOT_FOUND, 'قالب متكرر غير موجود');
    if (!(Number(tpl.amount) > 0)) throw new BackendError(CODES.INVALID_INPUT, 'القالب بدون مبلغ — حدّد مبلغاً أولاً');
    const curMonth = this.conn.prepare(`SELECT strftime('%Y-%m','now','localtime') m`).get().m;
    if (tpl.last_generated_month === curMonth) {
      throw new BackendError(CODES.INVALID_INPUT, 'تم توليد هذا المصروف لهذا الشهر بالفعل');
    }

    const ownerKeys = ['سحب شخصي', 'مسحوبات المالك', 'owner_withdrawal'];
    const cat = tpl.category || 'مصروف';
    const isOwner = ownerKeys.some((k) => cat === k || cat.startsWith(k + ' '));
    const username = (actor && actor.username) || 'system';

    // المحفظة: المعرّفة على القالب، وإلا الافتراضية للنوع على فرع الجهاز.
    let walletType = tpl.wallet_type || 'cash';
    let walletId = tpl.wallet_id || null;
    if (!walletId) {
      const defW = this.conn.prepare(
        `SELECT id FROM payment_wallets WHERE ${this._own('')} AND type = ? AND is_default = 1 AND is_active = 1 LIMIT 1`
      ).get(walletType);
      if (defW) walletId = defW.id;
    }

    return this._tx(() => {
      const info = this.conn.prepare(`
        INSERT INTO safe_transactions(type, amount, category, description, payment_method, wallet_type, wallet_id, created_by, affects_capital, affects_profit)
        VALUES ('expense', @amount, @cat, @desc, 'cash', @wt, @wid, @by, @ac, @ap)
      `).run({
        amount: tpl.amount, cat,
        desc: (tpl.description || `مصروف متكرر - ${cat}`) + ` (${curMonth})`,
        wt: walletType, wid: walletId, by: username,
        ac: isOwner ? 1 : 0, ap: isOwner ? 0 : 1,
      });
      this.conn.prepare('UPDATE safe_transaction_templates SET last_generated_month = ? WHERE id = ?').run(curMonth, id);
      return { ok: true, id: Number(info.lastInsertRowid), month: curMonth };
    });
  }
}

module.exports = { ExpensesBackend };
