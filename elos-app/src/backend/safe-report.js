'use strict';

/**
 * 📊 تقارير الخزنة والتقفيل الشهري وقفل الفترة.
 *
 * المرجع: `D:\elos-full\db.js` — 676 (`safeMonthSnapshot`) · 19283
 * (`safe-reconciliation`) · 19396 (`safe-report`) · 32456
 * (`safe-month-closings`) · 32496 (`safe-month-close`) · 32559
 * (`safe-month-reopen`) · و`db/safe-period-lock.js` · و`db/stats.js:450`
 * (`safeWalletBalance`).
 *
 * ═══ القاعدة الحاكمة ═══
 * التقفيل الشهري **لقطة لا قيود**: رصيد الخزنة مجموع حركاتها، فلا مال ينتقل
 * آخر الشهر (عكس تقفيل درج الكاش اليومي الذي ينقل مبيعات الكاشير للخزنة).
 * الذي يحمي اللقطة أن حركات الشهر المقفول **لا تُعدَّل ولا تُحذف** — وإلا تغيّر
 * رصيد شهر مقفول من وراء التقفيلة وصار افتتاحي الشهر التالي لا يطابق ختامي
 * السابق. الحارس trigger على الجدول (`trg_safe_period_lock_*`، موجود في
 * المخطط) لا فحص في الراوت: ستة مواضع خارج صفحة الخزنة تحذف حركات حذفًا
 * فعليًا (حذف توريدة، عكس توريدات، تعديل/حذف فاتورة توريد، حذف حركة إكسسوار،
 * حذف حركة قطعة غيار).
 *
 * ═══ الفروق المعلنة ═══
 *   • `safeWalletBalance` هنا تُمرَّر إليها `branchId` و`dp` صراحةً؛ في الأصل
 *     تقرأهما من الإعدادات العامة. القيمة واحدة، والمصدر أوضح.
 *   • `dateParam` (تطبيع `YYYY-MM-DD`) منقول من `db.js` مساعدًا محليًا.
 */

const {
  ValidationError, NotFoundError, ConflictError, ForbiddenError,
} = require('./errors');
const { withTransaction } = require('./tx');
const { moneyDp, moneyEpsilon, roundMoney } = require('./money');
const { currentBranchId } = require('./settings');
const { sanitizeText, posInt, posNum, num } = require('./text');
const { supplierBalanceSQL } = require('../main/db-views');
// التعريف الواحد لـ«مصروف» — db/stats.js:293 عبر src/main/statement.js:52
const { safeExpenseWhere } = require('../main/statement');

/** أنواع الداخل والخارج — db/stats.js:198. */
const SAFE_IN = "('deposit','sale')";
const SAFE_OUT = "('withdrawal','purchase','expense')";

/** رسالة الحارس — db/safe-period-lock.js:33، حرفيًا. */
const LOCK_MESSAGE = 'الفترة مقفولة — الحركة دي في شهر متقفّل في الخزنة الرئيسية. افتح الشهر من صفحة الخزنة ← التقفيلات الأول';

/** هل الخطأ من حارس قفل الفترة؟ — `isPeriodLockError` عندهم. */
function isPeriodLockError(e) {
  return !!(e && String(e.message || e).includes('الفترة مقفولة'));
}

/** آخر يوم مقفول لفرع — `lockedUntil(db, branchId)`. */
function lockedUntil(db, branchId) {
  try {
    const r = db.prepare(`
      SELECT MAX(period_to) AS until FROM safe_month_closings
      WHERE branch_id = ? AND (reopened_at IS NULL OR reopened_at = '')
    `).get(Number(branchId));
    return r && r.until ? r.until : null;
  } catch (_e) { return null; }
}

/**
 * `dateParam` — تطبيع تاريخ إلى `YYYY-MM-DD`، أو `null` إن لم يكن تاريخًا.
 * الأصل يقبل `YYYY-MM-DD` و`YYYY/MM/DD`، ويرفض ما ليس تاريخًا بدل أن يمرّره
 * إلى SQLite فيصير مقارنة نصّية بلا معنى.
 */
function dateParam(v) {
  const s = String(v === undefined || v === null ? '' : v).trim();
  if (!s) return null;
  const m = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/.exec(s);
  if (!m) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return null;
  return `${String(y).padStart(4, '0')}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

class SafeReportBackend {
  /** @param {{db: import('../db').AppDatabase, views?: object}} opts */
  constructor({ db, views = null } = {}) {
    if (!db) throw new Error('قاعدة البيانات مطلوبة لشريحة تقارير الخزنة');
    this.app = db;
    this.views = views;
  }

  get conn() { return this.app.db; }

  _tx(fn) { return withTransaction(this.conn, fn); }

  _dp() { return moneyDp(this.conn); }

  _eps() { return moneyEpsilon(this._dp()); }

  _r(v) { return roundMoney(v, this._dp()); }

  _branch() { return currentBranchId(this.conn); }

  /** `ownBranchOnly(alias)` — db.js:381. */
  _own(alias) {
    const col = alias ? `${alias}.branch_id` : 'branch_id';
    return `${col} = ${this._branch()}`;
  }

  /** `branchScope(alias, url)` — نطاق العرض، وفرع الجهاز عند غياب `views`. */
  _scope(alias, url) {
    if (this.views && typeof this.views.scope === 'function') return this.views.scope(alias, url);
    return this._own(alias);
  }

  _audit(action, details, userId) {
    try {
      let uid = null;
      const id = Number(userId);
      if (Number.isInteger(id) && id > 0 && this.conn.prepare('SELECT id FROM users WHERE id = ?').get(id)) uid = id;
      this.conn.prepare('INSERT INTO audit_log(action, details, user_id) VALUES (?, ?, ?)')
        .run(action, JSON.stringify(details), uid);
    } catch (_e) { /* السجل لا يمنع العملية */ }
  }

  _admin(actor) {
    if (!actor || String(actor.role) !== 'admin') {
      throw new ForbiddenError('safe', 'هذه العملية مخصصة للمديرين فقط');
    }
  }

  // ══════════════════════════════════════════════════════════════════
  // `stats.safeWalletBalance` — db/stats.js:450
  // ══════════════════════════════════════════════════════════════════
  /**
   * رصيد محفظة واحدة **حتى نهاية يوم** (اختياريًا).
   *
   * 🔒 **مالهاش نطاق عرض بقصد** (db/stats.js:442-446): الرصيد المعروض يتبع
   *    نطاق الرؤية، أما الرصيد الذي يُقارَن بمبلغ للسماح بالصرف فلا. لو تبع
   *    النطاق، الإدارة الشايفة «كل الفروع» تقدر تصرف من فلوس فرع آخر.
   *
   * التحويل القديم (`type='transfer'`) يُحسب مرتين: خارجًا من المصدر (بشرط
   * انتماء المصدر)، وداخلًا إلى الهدف — والصفوف القديمة بلا `target_wallet_id`
   * تنسب إلى الافتراضية من نوع الهدف.
   */
  walletBalance({ walletId = null, walletType = 'cash', until = null } = {}) {
    const dp = this._dp();
    const id = walletId ? Number(walletId) : null;
    const type = walletType || 'cash';
    const UNTIL = (a) => `(@until IS NULL OR date(${a}.created_at) <= date(@until))`;
    const alive = (a) => `${a}.deleted_at IS NULL AND ${this._own(a)} AND ${UNTIL(a)}`;

    if (id) {
      const row = this.conn.prepare(`
        SELECT ROUND(COALESCE(SUM(CASE
            WHEN st.type IN ${SAFE_IN}  THEN st.amount
            WHEN st.type IN ${SAFE_OUT} THEN -st.amount
            WHEN st.type = 'transfer'   THEN -st.amount
            ELSE 0 END), 0)
          + COALESCE((SELECT SUM(t.amount) FROM safe_transactions t
                      WHERE ${alive('t')} AND t.type = 'transfer'
                        AND (t.target_wallet_id = @id
                             OR (t.target_wallet_id IS NULL AND t.target_wallet = @type
                                 AND EXISTS(SELECT 1 FROM payment_wallets w WHERE w.id = @id AND w.type = @type
                                            AND w.is_default = 1 AND ${this._own('w')})))), 0)
        , ${dp}) AS bal
        FROM safe_transactions st
        WHERE ${alive('st')}
          AND (st.wallet_id = @id OR (st.wallet_id IS NULL AND st.wallet_type = @type
               AND EXISTS(SELECT 1 FROM payment_wallets w WHERE w.id = @id AND w.type = @type
                          AND w.is_default = 1 AND ${this._own('w')})))
      `).get({ id, type, until }) || {};
      return this._r(Number(row.bal) || 0);
    }

    // بلا معرّف: إجمالي النوع (توافق الصفوف القديمة بلا `wallet_id`)
    const row = this.conn.prepare(`
      SELECT ROUND(COALESCE(SUM(CASE
          WHEN st.type IN ${SAFE_IN}  THEN st.amount
          WHEN st.type IN ${SAFE_OUT} THEN -st.amount
          WHEN st.type = 'transfer'   THEN -st.amount
          ELSE 0 END), 0)
        + COALESCE((SELECT SUM(t.amount) FROM safe_transactions t
                    WHERE ${alive('t')} AND t.type = 'transfer'
                      AND t.target_wallet = @type), 0), ${dp}) AS bal
      FROM safe_transactions st
      WHERE ${alive('st')}
        AND (st.wallet_type = @type OR (st.wallet_type IS NULL AND @type = 'cash'))
    `).get({ type, until }) || {};
    return this._r(Number(row.bal) || 0);
  }

  /** `stats.safeTotals` — إجمالي الخزنة داخل نطاق العرض (الرصيد لا حركة). */
  _totalBalance(url) {
    const row = this.conn.prepare(`
      SELECT COALESCE(SUM(CASE WHEN st.type IN ${SAFE_IN} THEN st.amount ELSE 0 END), 0) AS flow_in,
             COALESCE(SUM(CASE WHEN st.type IN ${SAFE_OUT} THEN st.amount ELSE 0 END), 0) AS flow_out
      FROM safe_transactions st
      WHERE st.deleted_at IS NULL AND ${this._scope('st', url)}
    `).get() || {};
    return this._r((Number(row.flow_in) || 0) - (Number(row.flow_out) || 0));
  }

  /** `safeFlowSelect` — db/stats.js:362 (التحويل الداخلي مستبعد من الطرفين). */
  _flowSelect(a) {
    const notInternal = `COALESCE(${a}.sub_type, '') <> 'internal_transfer'`;
    const inSum = `COALESCE(SUM(CASE WHEN ${a}.type IN ${SAFE_IN} AND ${notInternal} THEN ${a}.amount ELSE 0 END), 0)`;
    const outSum = `COALESCE(SUM(CASE WHEN ${a}.type IN ${SAFE_OUT} AND ${notInternal} THEN ${a}.amount ELSE 0 END), 0)`;
    return `
      ${inSum} AS flow_in,
      ${outSum} AS flow_out,
      ${inSum} - ${outSum} AS net,
      COALESCE(SUM(CASE WHEN ${this._expenseWhere(a)} THEN ${a}.amount ELSE 0 END), 0) AS expenses,
      COUNT(*) AS tx_count`;
  }

  /**
   * `safeExpenseWhere` — ما يُعدّ **مصروفًا** لا مجرد خارج.
   *
   * 🔴 لا نسخة محلية هنا. التعريف الكانوني في `src/main/statement.js:52`
   *    منقول حرفًا من `db/stats.js:293`، وفيه ما لا يُستنتج من نوع الحركة:
   *    فئات المصروف التي يعرّفها المستخدم بنفسه (`expense_categories`) تُعدّ
   *    مصروفًا ولو جاءت باسمها في `category` بلا `sub_type`. النسخة المحلية
   *    السابقة (نوع الحركة وحده) كانت تُخرج مصروفات المستخدم من الربح — ربح
   *    منتفخ وحصص شركاء على رقم غير حقيقي.
   */
  _expenseWhere(a) {
    return safeExpenseWhere(a);
  }

  // ══════════════════════════════════════════════════════════════════
  // GET /safe-report — db.js:19396
  // ══════════════════════════════════════════════════════════════════
  /**
   * تجميعات الخزنة server-side.
   *
   * 🔴 سبب وجوده: `safe-transactions` بلا ترقيم يردّ **1,000 صف** كحد أقصى،
   *    فالتقرير الشهري في محل نشط كان يُبتر **بصمت** — رقم أقل من الحقيقة بلا
   *    تحذير. التجميع هنا بـGROUP BY فلا سقف صفوف أصلًا.
   */
  report(url) {
    const todayLocal = this.conn.prepare("SELECT date('now','localtime') AS d").get().d;
    const from = dateParam(url.searchParams.get('from')) || todayLocal;
    const to = dateParam(url.searchParams.get('to')) || from;
    const groups = String(url.searchParams.get('group') || '').split(',').map((x) => x.trim());

    // فلتر المحفظة اختياري — تقرير المحافظ الشامل والتصدير يفلتران به.
    const walletId = url.searchParams.get('wallet_id');
    const walletWhere = walletId && walletId !== 'all'
      ? ` AND (st.wallet_id = ${Number(walletId) || 0}
             OR (st.wallet_id IS NULL AND st.wallet_type =
                 (SELECT type FROM payment_wallets WHERE ${this._own('')} AND id = ${Number(walletId) || 0})))`
      : '';

    const rangeWhere = `AND date(st.created_at) >= date(@from) AND date(st.created_at) <= date(@to)${walletWhere}`;

    const totalsOf = (f, t) => {
      const r = this.conn.prepare(`
        SELECT ${this._flowSelect('st')}
        FROM safe_transactions st
        WHERE st.deleted_at IS NULL AND ${this._scope('st', url)} ${rangeWhere}
      `).get({ from: f, to: t }) || {};
      const i = Number(r.flow_in) || 0;
      const o = Number(r.flow_out) || 0;
      return {
        in: i, out: o, expenses: Number(r.expenses) || 0, net: this._r(i - o), count: Number(r.tx_count) || 0,
      };
    };

    const out = { period: { from, to }, wallet_id: walletId || null, totals: totalsOf(from, to) };

    if (groups.includes('day')) {
      out.by_day = this.conn.prepare(`
        SELECT date(st.created_at) AS day, ${this._flowSelect('st')}
        FROM safe_transactions st
        WHERE st.deleted_at IS NULL AND ${this._scope('st', url)} ${rangeWhere}
        GROUP BY date(st.created_at) ORDER BY day ASC
      `).all({ from, to }).map((r) => ({
        day: r.day,
        in: Number(r.flow_in) || 0,
        out: Number(r.flow_out) || 0,
        expenses: Number(r.expenses) || 0,
        net: this._r((Number(r.flow_in) || 0) - (Number(r.flow_out) || 0)),
      }));
    }

    if (groups.includes('category')) {
      out.expenses_by_category = this.conn.prepare(`
        SELECT TRIM(COALESCE(st.sub_type, st.category, 'أخرى')) AS category,
               COUNT(*) AS count, COALESCE(SUM(st.amount), 0) AS total
        FROM safe_transactions st
        WHERE st.deleted_at IS NULL AND ${this._scope('st', url)} ${rangeWhere}
          AND ${this._expenseWhere('st')}
        GROUP BY category ORDER BY total DESC
      `).all({ from, to });

      // وكل الخارج (لا المصروفات فقط) — سداد مورد وتحويل درج فلوس خرجت وليست
      // مصروف تشغيل، وسؤال «راح فين؟» يحتاجها.
      out.outflow_by_category = this.conn.prepare(`
        SELECT TRIM(COALESCE(st.sub_type, st.category, 'أخرى')) AS category,
               COUNT(*) AS count, COALESCE(SUM(st.amount), 0) AS total,
               MAX(CASE WHEN ${this._expenseWhere('st')} THEN 1 ELSE 0 END) AS is_expense
        FROM safe_transactions st
        WHERE st.deleted_at IS NULL AND ${this._scope('st', url)} ${rangeWhere}
          AND st.type IN ('withdrawal','purchase','expense')
          AND COALESCE(st.sub_type, '') <> 'internal_transfer'
        GROUP BY category ORDER BY total DESC
      `).all({ from, to });

      out.inflow_by_category = this.conn.prepare(`
        SELECT TRIM(COALESCE(st.sub_type, st.category, 'أخرى')) AS category,
               COUNT(*) AS count, COALESCE(SUM(st.amount), 0) AS total
        FROM safe_transactions st
        WHERE st.deleted_at IS NULL AND ${this._scope('st', url)} ${rangeWhere}
          AND st.type IN ('deposit','sale')
          AND COALESCE(st.sub_type, '') <> 'internal_transfer'
        GROUP BY category ORDER BY total DESC
      `).all({ from, to });
    }

    if (url.searchParams.get('compare') === '1') {
      // نفس الطول بالظبط قبل بداية المدى — وإلا قارنّا أسبوعًا بشهر.
      const span = this.conn.prepare(
        'SELECT CAST(julianday(date(@to)) - julianday(date(@from)) AS INTEGER) AS d'
      ).get({ from, to }).d || 0;
      const prevTo = this.conn.prepare("SELECT date(@from, '-1 day') AS d").get({ from }).d;
      const prevFrom = this.conn.prepare("SELECT date(@prevTo, '-' || @span || ' days') AS d")
        .get({ prevTo, span }).d;
      out.compare = { period: { from: prevFrom, to: prevTo }, totals: totalsOf(prevFrom, prevTo) };
    }

    return out;
  }

  // ══════════════════════════════════════════════════════════════════
  // GET /safe-reconciliation — db.js:19283
  // ══════════════════════════════════════════════════════════════════
  /**
   * تدقيق سلامة الخزنة — **قراءة فقط، لا يكتب شيئًا**.
   *
   * يمسك ستة أنواع من الفروق، وكلها فروق **مال** لا شكل:
   *   1. محفظة رصيدها سالب ⇒ سحب زائد.
   *   2. مجموع أرصدة المحافظ ≠ إجمالي الخزنة ⇒ تحويل قديم هدفه محفظة محذوفة.
   *   3. رصيد مورد مخزّن ≠ مشتق من دفتره ⇒ انحراف يصيب كل الشاشات معًا.
   *   4. أزواج التحويل الداخلي غير متوازنة ⇒ رجل يتيمة.
   *   5. صفوف بلا `wallet_id` والنوع فيه أكثر من محفظة ⇒ عدّ مزدوج.
   *   6. مراجع يتيمة إلى محافظ غير موجودة.
   */
  reconciliation(url) {
    const dp = this._dp();
    const eps = this._eps();
    const issues = [];
    const add = (severity, message, extra) => issues.push({ severity, message, ...(extra || {}) });

    const activeWallets = this.conn.prepare(
      `SELECT id, name, type, is_default FROM payment_wallets
        WHERE ${this._own('')} AND is_active = 1 ORDER BY type, is_default DESC, name`
    ).all();
    const typeCounts = {};
    for (const w of activeWallets) typeCounts[w.type] = (typeCounts[w.type] || 0) + 1;

    const wallets = this._walletRows(url).map((w) => {
      if (Number(w.balance) < -eps) {
        add('high', `محفظة "${w.name}" رصيدها سالب (${Number(w.balance).toFixed(dp)} ج.م) — دليل سحب زائد.`, { wallet_id: w.id });
      }
      return {
        id: w.id, name: w.name, type: w.type, is_default: w.is_default, balance: w.balance,
      };
    });

    const sumWallets = this._r(wallets.reduce((s, w) => s + (Number(w.balance) || 0), 0));
    const totalBalance = this._totalBalance(url);
    if (Math.abs(sumWallets - totalBalance) > eps) {
      add('high', `فرق بين مجموع أرصدة المحافظ (${sumWallets.toFixed(dp)}) وإجمالي الخزينة (${totalBalance.toFixed(dp)}) = ${(sumWallets - totalBalance).toFixed(dp)} ج.م — غالبًا تحويل قديم هدفه محفظة محذوفة.`);
    }

    // 🚚 مطابقة أرصدة الموردين — العمود المخزّن مقابل المشتق من الدفتر.
    const supplierDrift = this.conn.prepare(`
      SELECT s.id, s.name,
             ROUND(COALESCE(s.balance, 0), ${dp}) AS stored,
             ROUND(${supplierBalanceSQL('s')}, ${dp}) AS derived
      FROM suppliers s
      WHERE COALESCE(s.is_active, 1) = 1
    `).all().filter((r) => Math.abs((Number(r.stored) || 0) - (Number(r.derived) || 0)) > eps);

    for (const r of supplierDrift) {
      add('high', `رصيد المورد "${r.name}" المخزّن (${Number(r.stored).toFixed(dp)}) مختلف عن المشتق من دفتر حركاته (${Number(r.derived).toFixed(dp)}) — فرق ${(Number(r.stored) - Number(r.derived)).toFixed(dp)} ج.م.`, { supplier_id: r.id });
    }

    const itDep = Number(this.conn.prepare(
      `SELECT COALESCE(SUM(amount),0) AS t FROM safe_transactions
        WHERE deleted_at IS NULL AND ${this._scope('', url)}
          AND sub_type = 'internal_transfer' AND type IN ('deposit','sale')`
    ).get().t) || 0;
    const itWd = Number(this.conn.prepare(
      `SELECT COALESCE(SUM(amount),0) AS t FROM safe_transactions
        WHERE deleted_at IS NULL AND ${this._scope('', url)}
          AND sub_type = 'internal_transfer' AND type IN ('withdrawal','purchase','expense')`
    ).get().t) || 0;
    if (Math.abs(itDep - itWd) > eps) {
      add('high', `أزواج التحويل الداخلي غير متوازنة: إيداع ${itDep.toFixed(dp)} مقابل سحب ${itWd.toFixed(dp)} (فرق ${(itDep - itWd).toFixed(dp)} ج.م).`);
    }

    const nullRows = this.conn.prepare(
      `SELECT COALESCE(wallet_type,'(null)') AS wt, COUNT(*) AS c FROM safe_transactions
        WHERE deleted_at IS NULL AND ${this._scope('', url)} AND wallet_id IS NULL GROUP BY wallet_type`
    ).all();
    for (const r of nullRows) {
      const n = typeCounts[r.wt] || 0;
      if (n > 1) add('high', `${r.c} صف بلا wallet_id من نوع "${r.wt}" والنوع فيه ${n} محافظ — بيتحسب في كلها (double-count).`);
      else if (r.c > 0) add('low', `${r.c} صف بلا wallet_id من نوع "${r.wt}".`);
    }

    const badWid = this.conn.prepare(
      `SELECT COUNT(*) AS c FROM safe_transactions t
        WHERE t.deleted_at IS NULL AND ${this._scope('t', url)}
          AND t.wallet_id IS NOT NULL
          AND NOT EXISTS (SELECT 1 FROM payment_wallets w WHERE w.id = t.wallet_id)`
    ).get().c;
    const badTwid = this.conn.prepare(
      `SELECT COUNT(*) AS c FROM safe_transactions t
        WHERE t.deleted_at IS NULL AND ${this._scope('t', url)}
          AND t.target_wallet_id IS NOT NULL
          AND NOT EXISTS (SELECT 1 FROM payment_wallets w WHERE w.id = t.target_wallet_id)`
    ).get().c;
    if (badWid > 0) add('medium', `${badWid} صف wallet_id بيشاور على محفظة غير موجودة.`);
    if (badTwid > 0) add('medium', `${badTwid} صف target_wallet_id بيشاور على محفظة غير موجودة.`);

    return {
      ok: true,
      clean: issues.length === 0,
      total_balance: totalBalance,
      sum_wallets: sumWallets,
      sum_total: totalBalance,
      supplier_drift: supplierDrift.map((r) => ({
        id: r.id,
        name: r.name,
        stored: r.stored,
        derived: r.derived,
        diff: this._r((Number(r.stored) || 0) - (Number(r.derived) || 0)),
      })),
      wallets,
      internal_transfers: { deposits: this._r(itDep), withdrawals: this._r(itWd) },
      issues,
      summary: {
        high: issues.filter((i) => i.severity === 'high').length,
        medium: issues.filter((i) => i.severity === 'medium').length,
        low: issues.filter((i) => i.severity === 'low').length,
      },
    };
  }

  /** أرصدة المحافظ بنطاق العرض — `stats.safeWalletBalances` (db/stats.js:404). */
  _walletRows(url) {
    const dp = this._dp();
    const mine = '(st.wallet_id = w.id OR (st.wallet_id IS NULL AND st.wallet_type = w.type AND w.is_default = 1))';
    const alive = `st.deleted_at IS NULL AND ${this._scope('st', url)}`;
    return this.conn.prepare(`
      SELECT w.id, w.name, w.type, w.is_default,
        ROUND(
          COALESCE((SELECT SUM(st.amount) FROM safe_transactions st
                    WHERE ${alive} AND st.type IN ${SAFE_IN} AND ${mine}), 0)
        - COALESCE((SELECT SUM(st.amount) FROM safe_transactions st
                    WHERE ${alive} AND st.type IN ${SAFE_OUT} AND ${mine}), 0)
        + COALESCE((SELECT SUM(st.amount) FROM safe_transactions st
                    WHERE ${alive} AND st.type = 'transfer'
                      AND (st.target_wallet_id = w.id
                           OR (st.target_wallet_id IS NULL AND st.target_wallet = w.type AND w.is_default = 1))), 0)
        - COALESCE((SELECT SUM(st.amount) FROM safe_transactions st
                    WHERE ${alive} AND st.type = 'transfer' AND ${mine}), 0)
        , ${dp}) AS balance
      FROM payment_wallets w
      WHERE w.is_active = 1 AND ${this._scope('w', url)}
      ORDER BY w.type, w.is_default DESC, w.name
    `).all().map((w) => ({
      id: w.id, name: w.name, type: w.type, balance: w.balance, is_default: Boolean(w.is_default),
    }));
  }

  // ══════════════════════════════════════════════════════════════════
  // `safeMonthSnapshot` — db.js:676
  // ══════════════════════════════════════════════════════════════════
  /**
   * لقطة شهر: افتتاحي وختامي **لكل محفظة** بمعادلة الرصيد نفسها، والحركة
   * داخله منفصلة عن التحويل الوارد (التحويل الداخلي ليس دخلًا).
   *
   * الافتتاحي = الرصيد حتى **اليوم السابق** لأول الشهر؛ والختامي = الرصيد حتى
   * آخر يوم فيه. الفرق بينهما هو حركة الشهر — وهذا ما يجعل الفحص الذاتي
   * ممكنًا: `opening + in − out = closing`.
   */
  monthSnapshot(month) {
    const m = String(month || '');
    if (!/^\d{4}-\d{2}$/.test(m)) throw new ValidationError('safe', 'month', 'صيغة الشهر لازم تكون YYYY-MM');

    const periodFrom = `${m}-01`;
    const periodTo = this.conn.prepare("SELECT date(?, '+1 month', '-1 day') AS d").get(periodFrom).d;
    const dayBefore = this.conn.prepare("SELECT date(?, '-1 day') AS d").get(periodFrom).d;
    const dp = this._dp();

    const wallets = this.conn.prepare(`
      SELECT id, name, type, COALESCE(is_default, 0) AS is_default
      FROM payment_wallets WHERE ${this._own('')} AND COALESCE(is_active, 1) = 1
      ORDER BY CASE type WHEN 'cash' THEN 0 WHEN 'mobile_wallet' THEN 1 ELSE 2 END, is_default DESC, name
    `).all();

    const flow = this.conn.prepare(`
      SELECT
        COALESCE(SUM(CASE WHEN st.type IN ('deposit','sale') THEN st.amount ELSE 0 END), 0) AS in_amt,
        COALESCE(SUM(CASE WHEN st.type IN ('withdrawal','purchase','expense','transfer') THEN st.amount ELSE 0 END), 0) AS out_amt,
        COUNT(*) AS cnt
      FROM safe_transactions st
      WHERE st.deleted_at IS NULL AND ${this._own('st')}
        AND date(st.created_at) BETWEEN date(@from) AND date(@to)
        AND (st.wallet_id = @id OR (st.wallet_id IS NULL AND st.wallet_type = @type AND @isDefault = 1))
    `);
    const incoming = this.conn.prepare(`
      SELECT COALESCE(SUM(t.amount), 0) AS amt FROM safe_transactions t
      WHERE t.deleted_at IS NULL AND ${this._own('t')} AND t.type = 'transfer'
        AND (t.target_wallet_id = @id OR (t.target_wallet_id IS NULL AND t.target_wallet = @type AND @isDefault = 1))
        AND date(t.created_at) BETWEEN date(@from) AND date(@to)
    `);

    const rows = wallets.map((w) => {
      const opening = this.walletBalance({ walletId: w.id, walletType: w.type, until: dayBefore });
      const closing = this.walletBalance({ walletId: w.id, walletType: w.type, until: periodTo });
      const f = flow.get({
        from: periodFrom, to: periodTo, id: w.id, type: w.type, isDefault: w.is_default ? 1 : 0,
      });
      const inc = Number(incoming.get({
        id: w.id, type: w.type, isDefault: w.is_default ? 1 : 0, from: periodFrom, to: periodTo,
      }).amt) || 0;
      return {
        id: w.id,
        name: w.name,
        type: w.type,
        opening,
        in: this._r((Number(f.in_amt) || 0) + inc),
        out: this._r(Number(f.out_amt) || 0),
        closing,
        count: f.cnt,
      };
    });

    const sum = (k) => this._r(rows.reduce((a, r) => a + (Number(r[k]) || 0), 0));
    return {
      month: m,
      period_from: periodFrom,
      period_to: periodTo,
      wallets: rows,
      totals: {
        opening: sum('opening'),
        in: sum('in'),
        out: sum('out'),
        closing: sum('closing'),
        count: rows.reduce((a, r) => a + r.count, 0),
      },
    };
  }

  // ══════════════════════════════════════════════════════════════════
  // GET /safe-month-closings — db.js:32456
  // ══════════════════════════════════════════════════════════════════
  monthClosings(url) {
    const thisMonth = this.conn.prepare("SELECT strftime('%Y-%m', 'now', 'localtime') AS m").get().m;
    const month = url.searchParams.get('month');

    if (month && url.searchParams.get('preview') === '1') {
      const snap = this.monthSnapshot(month);
      const existing = this.conn.prepare(
        `SELECT * FROM safe_month_closings WHERE ${this._own('')} AND month = ?
          AND (reopened_at IS NULL OR reopened_at = '')`
      ).get(month);
      const prev = this.conn.prepare(
        `SELECT month, closing_total FROM safe_month_closings WHERE ${this._own('')}
          AND month < ? AND (reopened_at IS NULL OR reopened_at = '')
          ORDER BY month DESC LIMIT 1`
      ).get(month);
      return {
        ...snap,
        this_month: thisMonth,
        closable: month < thisMonth && !existing,
        not_finished: month >= thisMonth,
        already_closed: existing || null,
        prev_closing: prev || null,
        opening_mismatch: !!(prev && Math.abs(Number(prev.closing_total) - snap.totals.opening) > this._eps()),
        locked_until: lockedUntil(this.conn, this._branch()),
      };
    }

    const limit = Math.min(200, Math.max(1, Number(url.searchParams.get('limit') || 24)));
    const rows = this.conn.prepare(
      `SELECT * FROM safe_month_closings WHERE ${this._scope('', url)}
        ORDER BY month DESC, id DESC LIMIT ?`
    ).all(limit).map((r) => {
      const row = { ...r };
      try { row.by_wallet = row.by_wallet_json ? JSON.parse(row.by_wallet_json) : []; } catch (_e) { row.by_wallet = []; }
      delete row.by_wallet_json;
      return row;
    });

    // الشهر المقترح: أول شهر خلص وغير مقفول (من آخر تقفيلة سارية + ١، أو السابق)
    const lastClosed = this.conn.prepare(
      `SELECT MAX(month) AS m FROM safe_month_closings WHERE ${this._own('')}
        AND (reopened_at IS NULL OR reopened_at = '')`
    ).get().m;
    const prevMonth = this.conn.prepare(
      "SELECT strftime('%Y-%m', 'now', 'localtime', 'start of month', '-1 day') AS m"
    ).get().m;
    let suggested = prevMonth;
    if (lastClosed) {
      const next = this.conn.prepare("SELECT strftime('%Y-%m', ? || '-01', '+1 month') AS m").get(lastClosed).m;
      suggested = next < thisMonth ? next : null;
    }

    return {
      closings: rows,
      locked_until: lockedUntil(this.conn, this._branch()),
      this_month: thisMonth,
      suggested_month: suggested,
    };
  }

  // ══════════════════════════════════════════════════════════════════
  // POST /safe-month-close — db.js:32496
  // ══════════════════════════════════════════════════════════════════
  /**
   * تقفيل شهر — مدير فقط، وشهر **خلص** فقط.
   *
   * ليه «خلص» شرط: الحارس يقفل كل حركة تاريخها ≤ آخر يوم مقفول؛ لو قُفل الشهر
   * الجاري لتعطّل الإدخال العادي فورًا. فالشرط ليس تحفّظًا شكليًا — هو ما
   * يجعل القفل غير مرئي في التشغيل اليومي.
   *
   * وفرق العدّ (`record_variance`) يُسجَّل **حركة حقيقية** بتاريخ اليوم (الفترة
   * المفتوحة) لا بتاريخ الشهر المقفول — وإلا رفضه الحارس نفسه. ومربوط بالتقفيلة
   * (`variance_tx_id`) حتى يشيله «فتح الشهر».
   */
  monthClose(payload = {}, actor = {}) {
    this._admin(actor);
    const p = payload;

    const month = String(p.month || '').trim();
    const thisMonth = this.conn.prepare("SELECT strftime('%Y-%m', 'now', 'localtime') AS m").get().m;
    if (!/^\d{4}-\d{2}$/.test(month)) throw new ValidationError('safe', 'month', 'صيغة الشهر لازم تكون YYYY-MM');
    if (month >= thisMonth) {
      throw new ValidationError('safe', 'month', 'مينفعش تقفيل شهر لسه ماخلصش — التقفيل بيبقى بعد نهاية الشهر');
    }

    const existing = this.conn.prepare(
      `SELECT id FROM safe_month_closings WHERE ${this._own('')} AND month = ?
        AND (reopened_at IS NULL OR reopened_at = '')`
    ).get(month);
    if (existing) {
      throw new ConflictError('safe', `الشهر ${month} متقفّل أصلاً — افتحه الأول لو عايز تعيد تقفيله`);
    }

    const snap = this.monthSnapshot(month);
    const prev = this.conn.prepare(
      `SELECT month, closing_total FROM safe_month_closings WHERE ${this._own('')}
        AND month < ? AND (reopened_at IS NULL OR reopened_at = '')
        ORDER BY month DESC LIMIT 1`
    ).get(month);
    const openingMismatch = !!(prev && Math.abs(Number(prev.closing_total) - snap.totals.opening) > this._eps());

    const rawCounted = p.counted_total;
    const counted = (rawCounted === null || rawCounted === undefined || rawCounted === '')
      ? null : Number(rawCounted);
    if (counted !== null && !Number.isFinite(counted)) {
      throw new ValidationError('safe', 'counted_total', 'الرصيد الفعلي غير صحيح');
    }
    const variance = counted === null ? 0 : this._r(counted - snap.totals.closing);
    const recordVariance = !!p.record_variance && counted !== null && Math.abs(variance) > 0.005;
    const notes = p.notes ? sanitizeText(String(p.notes), 500) : null;
    const by = actor.username || 'admin';

    const id = this._tx(() => {
      const info = this.conn.prepare(`
        INSERT INTO safe_month_closings(month, period_from, period_to, closed_by, opening_total, in_total, out_total, closing_total,
          counted_total, variance, prev_closing_total, opening_mismatch, by_wallet_json, notes)
        VALUES (@month, @from, @to, @by, @opening, @in, @out, @closing, @counted, @variance, @prevClosing, @mismatch, @wallets, @notes)
      `).run({
        month,
        from: snap.period_from,
        to: snap.period_to,
        by,
        opening: snap.totals.opening,
        in: snap.totals.in,
        out: snap.totals.out,
        closing: snap.totals.closing,
        counted,
        variance,
        prevClosing: prev ? Number(prev.closing_total) : null,
        mismatch: openingMismatch ? 1 : 0,
        wallets: JSON.stringify(snap.wallets),
        notes,
      });

      const closingId = Number(info.lastInsertRowid);

      if (recordVariance) {
        const cashWallet = this.conn.prepare(
          `SELECT id FROM payment_wallets WHERE ${this._own('')} AND type = 'cash'
            AND COALESCE(is_active,1) = 1 ORDER BY is_default DESC, id LIMIT 1`
        ).get();
        const vt = this.conn.prepare(`
          INSERT INTO safe_transactions(type, sub_type, amount, category, description, payment_method, wallet_type, wallet_id, reference_type, reference_id, affects_capital, affects_profit, created_by)
          VALUES (@type, 'month_close_variance', @amount, @category, @desc, 'cash', 'cash', @wid, 'safe_month_closing', @refId, 0, 1, @by)
        `).run({
          type: variance > 0 ? 'deposit' : 'expense',
          amount: Math.abs(variance),
          category: variance > 0 ? 'زيادة كاش' : 'عجز كاش',
          desc: `${variance > 0 ? 'زيادة' : 'عجز'} عدّ الخزنة — التقفيل الشهري ${month}`,
          wid: cashWallet ? cashWallet.id : null,
          refId: closingId,
          by,
        });
        this.conn.prepare('UPDATE safe_month_closings SET variance_tx_id = ? WHERE id = ?')
          .run(Number(vt.lastInsertRowid), closingId);
      }

      return closingId;
    });

    this._audit('SAFE_MONTH_CLOSED', {
      id, month, closing: snap.totals.closing, counted, variance,
    }, actor.userId);

    return {
      ok: true,
      closing: this.conn.prepare('SELECT * FROM safe_month_closings WHERE id = ?').get(id),
      opening_mismatch: openingMismatch,
      prev_closing: prev || null,
      variance_recorded: recordVariance,
    };
  }

  // ══════════════════════════════════════════════════════════════════
  // POST /safe-month-reopen — db.js:32559
  // ══════════════════════════════════════════════════════════════════
  /**
   * فتح شهر مقفول — مدير فقط، بسبب مكتوب (٣ حروف على الأقل)، **ومن الأحدث
   * للأقدم**.
   *
   * ليه الترتيب: فتح شهر في النص يترك شهورًا بعده مقفولة على افتتاحي يمكن أن
   * يتغيّر — فتصير لقطة شهر لاحق مبنية على ختامي شهر تغيّر بعد تقفيله.
   *
   * وحركة فرق العدّ تُمسح (soft) حتى تُحسب من جديد عند إعادة التقفيل. ولو كانت
   * في شهر آخر مقفول، الحارس يرفض — والرفض يُترجم 409 مفهومًا لا 500.
   */
  monthReopen(payload = {}, actor = {}) {
    this._admin(actor);
    const p = payload;

    const id = posInt(p.id, 'معرف التقفيلة غير صحيح');
    const reason = String(p.reason || '').trim();
    if (reason.length < 3) {
      throw new ValidationError('safe', 'reason', 'اكتب سبب فتح الشهر (3 حروف على الأقل) — بيتسجّل مع التقفيلة');
    }

    const row = this.conn.prepare(
      `SELECT * FROM safe_month_closings WHERE id = ? AND ${this._own('')}`
    ).get(id);
    if (!row) throw new NotFoundError('safe', 'التقفيلة', 'التقفيلة غير موجودة');
    if (row.reopened_at) throw new ConflictError('safe', 'الشهر مفتوح أصلاً');

    const newer = this.conn.prepare(
      `SELECT month FROM safe_month_closings WHERE ${this._own('')} AND month > ?
        AND (reopened_at IS NULL OR reopened_at = '')
        ORDER BY month DESC LIMIT 1`
    ).get(row.month);
    if (newer) {
      throw new ConflictError('safe', `افتح الشهر الأحدث الأول (${newer.month}) — الفتح بيبقى من الأحدث للأقدم`);
    }

    const by = actor.username || 'admin';
    try {
      this._tx(() => {
        this.conn.prepare(
          `UPDATE safe_month_closings SET reopened_at = datetime('now','localtime'), reopened_by = ?, reopen_reason = ?
            WHERE id = ?`
        ).run(by, sanitizeText(reason, 300), id);

        if (row.variance_tx_id) {
          this.conn.prepare(
            `UPDATE safe_transactions SET deleted_at = datetime('now','localtime'), deleted_by = ?
              WHERE id = ? AND deleted_at IS NULL`
          ).run(by, row.variance_tx_id);
        }
      });
    } catch (e) {
      if (isPeriodLockError(e)) {
        throw new ConflictError('safe', 'حركة فرق العدّ بتاعة التقفيلة دي واقعة في شهر متقفّل — افتح الشهر ده الأول');
      }
      if (String((e && e.message) || '').includes('الرصيد السالب ممنوع')) {
        throw new ConflictError('safe', 'مينفعش فتح الشهر: شيل حركة فرق العدّ هيسيب الخزنة بالسالب والرصيد السالب ممنوع في الإعدادات');
      }
      throw e;
    }

    this._audit('SAFE_MONTH_REOPENED', { id, month: row.month, reason }, actor.userId);

    return {
      ok: true,
      closing: this.conn.prepare('SELECT * FROM safe_month_closings WHERE id = ?').get(id),
      locked_until: lockedUntil(this.conn, this._branch()),
    };
  }
}

module.exports = {
  SafeReportBackend,
  lockedUntil,
  isPeriodLockError,
  dateParam,
  LOCK_MESSAGE,
  SAFE_IN,
  SAFE_OUT,
};
