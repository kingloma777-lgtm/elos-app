'use strict';

/**
 * 🗃️ درج الكاش — رصيده والتحويل من الخزنة إليه.
 *
 * المرجع: `D:\elos-full\db.js` — 18461 (`transfer-to-cash-drawer`) · 31621
 * (`cash-drawer-balance`) · 33438 (`safe-to-drawer-transfer`).
 *
 * ═══ ما يجب أن يُفهَم قبل قراءة الكود ═══
 * الدرج والخزنة **حسابان مختلفان**:
 *   • الخزنة = `safe_transactions` (إيداع/سحب).
 *   • الدرج  = `cash_ledger` (داخل/خارج) **بالإضافة إلى** مبيعات اليوم النقدية
 *     من `sales` و`accessory_movements`، لأن مبيعات نقطة البيع لا تُكتب في
 *     الخزنة تلقائيًا — تُكتب عند تقفيل الشفت.
 *
 * فتحويل من الخزنة إلى الدرج يكتب **صفّين**: سحب في الخزنة، وداخل في الدرج.
 * ولو كُتب صفّ واحد لظهر المال في مكان واحد فقط — إما ضاع من الخزنة أو ظهر
 * في الدرج من العدم.
 *
 * ⚠️ المسارَان (18461 و33438) متطابقان تقريبًا لكن بينهما فرق حقيقي:
 *    الأول يخصم من **محفظة بعينها** بمبلغ ≤ رصيدها، والثاني يقبل
 *    `admin_password` بدل صلاحية المدير، ويكتب `reference_type='drawer_transfer'`
 *    لا `sub_type='to_cash_drawer'`. كلاهما محفوظ كما هو — لا توحيد يغيّر
 *    شكل الصفوف التي تقرأها التقارير.
 */

const {
  ValidationError, NotFoundError, ForbiddenError,
} = require('./errors');
const crypto = require('node:crypto');
const { withTransaction } = require('./tx');
const { moneyDp, roundMoney } = require('./money');
const { currentBranchId } = require('./settings');
const { posNum, num, posInt } = require('./text');
const { safeNegativeBlocked } = require('./safe-balance');
const { verifyPassword } = require('../main/auth');

/** أسماء المحافظ في الرسائل — db.js:18486 · 33548. */
const WALLET_NAMES = Object.freeze({
  cash: 'الكاش',
  mobile_wallet: 'المحفظة الإلكترونية',
  bank: 'الحساب البنكي',
});

/** تسميات رسالة الرفض — db.js:33546. */
const WALLET_LABELS = Object.freeze({
  cash: 'الكاش السائل',
  mobile_wallet: 'المحفظة الإلكترونية',
  bank: 'البنك',
});

/** نوع المحفظة ⇒ `payment_method` المسموح في CHECK — db.js:33576. */
const PAYMENT_METHOD_OF = Object.freeze({
  cash: 'cash',
  mobile_wallet: 'transfer',
  bank: 'transfer',
});

/** مراجع `cash_ledger` التي لا تُعدّ حركة درج (محسوبة من مصدر آخر) — 31631. */
const IGNORED_REFS = Object.freeze([
  'sale', 'accessory_sale', 'purchase', 'device_purchase',
  'accessory_purchase', 'accessory_invoice',
]);

/** مراجع مرتجعات التوريد — تذهب للخزنة لا للدرج. */
const PURCHASE_RETURN_REFS = Object.freeze([
  'accessory_return', 'purchase_return_settlement', 'invoice_return', 'quick_return',
]);

class DrawerBackend {
  /** @param {{db: import('../db').AppDatabase, auth?: object}} opts */
  constructor({ db, auth = null } = {}) {
    if (!db) throw new Error('قاعدة البيانات مطلوبة لشريحة درج الكاش');
    this.app = db;
    this.auth = auth;
  }

  get conn() { return this.app.db; }

  _tx(fn) { return withTransaction(this.conn, fn); }

  _dp() { return moneyDp(this.conn); }

  _r(v) { return roundMoney(v, this._dp()); }

  _branch() { return currentBranchId(this.conn); }

  _own(alias) {
    const col = alias ? `${alias}.branch_id` : 'branch_id';
    return `${col} = ${this._branch()}`;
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

  /**
   * رصيد محفظة للصرف — **بمعادلة الأصل حرفًا** لا بـ`walletAvailable`.
   *
   * 🔴 الفرق ليس تجميليًا: الأصل (33515-33563) يحسب
   *      داخل − خارج + تحويل وارد
   *    حيث «خارج» يشمل `transfer` (رجل السحب من التحويل الداخلي)، و«وارد»
   *    تحويلات `target_wallet = النوع` فقط. `walletAvailable` في هذا المشروع
   *    لا تُدخل `transfer` في الخارج، فتكون **أكبر** من الأصل عند وجود تحويلات
   *    داخلية — أي أنها تسمح بصرف أكثر مما يسمح به الأصل.
   *
   * والفرع فرع الجهاز (`ownBranchOnly`) لأن المقارنة بمبلغ للسماح بالصرف.
   */
  _walletForSpend(walletType, walletId) {
    const branch = this._branch();
    const ids = this.conn.prepare(
      `SELECT id FROM payment_wallets WHERE type = ? AND is_active = 1 AND branch_id = ?`
    ).all(walletType, branch).map((w) => Number(w.id));

    const scope = ids.length
      ? `(wallet_id IN (${ids.map(() => '?').join(',')}) OR (wallet_id IS NULL AND wallet_type = ?))`
      : "(wallet_type = ? OR (wallet_type IS NULL AND ? = 'cash'))";
    const args = ids.length ? [...ids, walletType] : [walletType, walletType];

    const dep = Number(this.conn.prepare(
      `SELECT COALESCE(SUM(amount), 0) AS t FROM safe_transactions
        WHERE branch_id = ? AND type IN ('deposit','sale') AND ${scope}`
    ).get(branch, ...args).t) || 0;

    const wd = Number(this.conn.prepare(
      `SELECT COALESCE(SUM(amount), 0) AS t FROM safe_transactions
        WHERE branch_id = ? AND type IN ('withdrawal','purchase','expense','transfer') AND ${scope}`
    ).get(branch, ...args).t) || 0;

    const inc = Number(this.conn.prepare(
      `SELECT COALESCE(SUM(amount), 0) AS t FROM safe_transactions
        WHERE branch_id = ? AND type = 'transfer' AND target_wallet = ?`
    ).get(branch, walletType).t) || 0;

    // `wallet_id` غير مستخدم في الحساب بعد المطابقة — الأصل أيضًا لا يميّزه
    // لأن الشروط أعلاه تجمع كل محافظ النوع. مُبقًى في التوقيع للتوثيق.
    void walletId;
    return this._r(dep - wd + inc);
  }

  /** حلّ المحفظة: بالمعرّف (ونوعه الفعلي)، أو بالافتراضية من النوع. */
  _resolve(walletId, walletType) {
    if (walletId) {
      const w = this.conn.prepare(
        `SELECT id, type FROM payment_wallets WHERE ${this._own('')} AND id = ? AND is_active = 1`
      ).get(walletId);
      if (!w) throw new NotFoundError('drawer', 'المحفظة غير موجودة أو معطلة');
      return { id: Number(w.id), type: w.type };
    }
    const def = this.conn.prepare(
      `SELECT id FROM payment_wallets WHERE ${this._own('')} AND type = ? AND is_default = 1 AND is_active = 1 LIMIT 1`
    ).get(walletType);
    return { id: def ? Number(def.id) : null, type: walletType };
  }

  // ══════════════════════════════════════════════════════════════════
  // POST /transfer-to-cash-drawer — db.js:18461
  // ══════════════════════════════════════════════════════════════════
  /**
   * تحويل من محفظة الخزنة إلى الدرج — **بلا بوابة صلاحية** في الأصل، لأن
   * المستدعي هو نقطة البيع نفسها (شراء جهاز من زبون).
   */
  transferToDrawer(payload = {}) {
    const p = payload;
    const amount = posNum(p.amount, 'المبلغ غير صحيح');
    const walletId = p.wallet_id ? posInt(p.wallet_id, 'معرف المحفظة غير صحيح') : null;
    const walletType = p.wallet_type || 'cash';
    const notes = p.notes || '';
    const userId = p.user_id || null;
    const username = p.username || 'system';

    const w = this._resolve(walletId, walletType);
    const label = WALLET_NAMES[w.type] || 'المحفظة';

    const result = this._tx(() => {
      const balance = this._walletForSpend(w.type, w.id);
      if (safeNegativeBlocked(this.conn) && amount > balance) {
        return { status: 'insufficient', balance };
      }
      // 1. سحب من محفظة الخزنة
      this.conn.prepare(`
        INSERT INTO safe_transactions(type, sub_type, amount, category, description, payment_method, wallet_type, wallet_id, affects_capital, affects_profit, created_by)
        VALUES ('withdrawal', 'to_cash_drawer', ?, 'تحويل لدرج الكاش', ?, 'cash', ?, ?, 0, 0, ?)
      `).run(amount, notes || `تحويل من ${label} لدرج نقطة البيع`, w.type, w.id, username);

      // 2. داخل في الدرج
      this.conn.prepare(`
        INSERT INTO cash_ledger(kind, amount, ref, note, wallet_type, wallet_id, user_id, username)
        VALUES ('in', ?, 'safe_withdraw', ?, ?, ?, ?, ?)
      `).run(amount, notes || `تحويل من الخزنة (${label})`, w.type, w.id, userId, username);

      return { status: 'ok' };
    });

    if (result.status === 'insufficient') {
      throw new ValidationError(
        'drawer',
        `رصيد ${label} غير كافٍ. الرصيد الحالي: ${result.balance.toFixed(this._dp())} ج.م`
      );
    }

    this._audit('TRANSFER_TO_CASH_DRAWER', { amount, wallet_id: w.id, wallet_type: w.type });
    return { ok: true, amount, wallet_id: w.id, wallet_type: w.type };
  }

  // ══════════════════════════════════════════════════════════════════
  // POST /safe-to-drawer-transfer — db.js:33438
  // ══════════════════════════════════════════════════════════════════
  /**
   * تحويل من الخزنة للدرج **بإذن**: مدير، أو غير مدير مع `admin_password`
   * صحيحة. هذا هو الفرق الجوهري عن المسار السابق — هنا فلوس تخرج من الخزنة
   * بقرار بشري لا بضغط زر في نقطة البيع.
   */
  safeToDrawer(payload = {}, actor = {}) {
    const p = payload;

    const amount = num(p.amount, 0);
    const adminPassword = p.admin_password;
    const walletId = p.wallet_id ? posInt(p.wallet_id, 'معرف المحفظة غير صحيح') : null;
    const targetWallet = p.wallet_type || 'cash';
    const reason = String(p.reason || 'تحويل لدرج الكاش').trim();

    if (amount <= 0) throw new ValidationError('drawer', 'المبلغ غير صحيح');

    if (!walletId && !['cash', 'mobile_wallet', 'bank'].includes(targetWallet)) {
      throw new ValidationError('drawer', 'نوع المحفظة غير صحيح');
    }

    const w = this._resolve(walletId, targetWallet);

    // إذن المدير — بالدور لا بالصلاحية، ونفس نصّ الأصل.
    const isAdmin = actor && String(actor.role) === 'admin';
    if (!isAdmin) {
      if (!adminPassword) throw new ForbiddenError('drawer', 'مطلوب باسورد المدير لإتمام العملية');
      if (!this._adminPasswordOk(adminPassword)) {
        throw new ForbiddenError('drawer', 'باسورد المدير غير صحيح');
      }
    }

    const label = WALLET_LABELS[w.type] || w.type;
    const balance = this._walletForSpend(w.type, w.id);
    if (safeNegativeBlocked(this.conn) && amount > balance) {
      throw new ValidationError(
        'drawer',
        `رصيد محفظة ${label} غير كافي (${balance.toFixed(this._dp())} ج.م)`
      );
    }

    const method = PAYMENT_METHOD_OF[targetWallet] || 'cash';

    this._tx(() => {
      this.conn.prepare(`
        INSERT INTO safe_transactions(type, amount, category, description, payment_method, wallet_type, wallet_id, reference_type, created_by)
        VALUES ('withdrawal', ?, 'تحويل لدرج الكاش', ?, ?, ?, ?, 'drawer_transfer', ?)
      `).run(amount, reason, method, w.type, w.id, actor.username || 'system');

      // ✅ `user_id` و`username` — بدونهما كان السحب يظهر في درج بلا كاشير.
      this.conn.prepare(`
        INSERT INTO cash_ledger(kind, amount, ref, note, wallet_type, wallet_id, user_id, username)
        VALUES ('in', ?, 'safe_withdraw', ?, ?, ?, ?, ?)
      `).run(amount, reason, w.type, w.id, actor.userId || null, actor.username || 'system');
    });

    this._audit('SAFE_TO_DRAWER_TRANSFER', {
      amount,
      wallet_id: w.id,
      wallet_type: w.type,
      reason,
      authorizedBy: isAdmin ? actor.username : 'admin_password',
    }, actor.userId);

    return { success: true, message: `تم تحويل ${amount.toFixed(this._dp())} ج.م لدرج الكاش` };
  }

  /**
   * `admin_password` — الأصل يفحصها على جدول `users` (db.js:33513) بصيغة
   * `salt:hash` بـPBKDF2-SHA512. في هذه الإعادة حسابات الدخول في `auth_users`
   * (scrypt + ملح في عمود مستقل)، و`users` بقي جدول الموظفين.
   *
   * فنفحص **الاثنين بصيغتيهما**: رفض باسورد صحيح هنا يعني تعطيل مسار مالي
   * بالكامل لغير المدير — وهو أسوأ من فحصين.
   */
  _adminPasswordOk(plain) {
    const pass = String(plain || '');
    if (!pass) return false;

    // (١) حسابات الدخول الفعلية — scrypt، ملح مستقل. الدور في `auth_roles`
    //     لا في عمود `role` على المستخدم.
    try {
      const rows = this.conn.prepare(`
        SELECT u.password_hash, u.password_salt
        FROM auth_users u JOIN auth_roles r ON r.id = u.role_id
        WHERE r.name = 'admin' AND u.is_active = 1
      `).all();
      for (const r of rows) {
        if (r.password_hash && r.password_salt && verifyPassword(pass, r.password_hash, r.password_salt)) return true;
      }
    } catch (_e) { /* جدول غائب في قاعدة قديمة — نجرّب الثاني */ }

    // (٢) صيغة الأصل `salt:hash` (pbkdf2) — لبيانات مستوردة لم تُرقَّ بعد.
    try {
      const rows = this.conn.prepare(
        "SELECT password_hash FROM users WHERE role = 'admin' AND is_active = 1"
      ).all();
      for (const r of rows) {
        const stored = String(r.password_hash || '');
        if (!stored.includes(':')) continue;   // بلا ملح = غير قابل للتحقق، لا يُقبل
        const [salt, hash] = stored.split(':');
        const candidate = crypto.pbkdf2Sync(pass, salt, 10000, 64, 'sha512').toString('hex');
        const a = Buffer.from(hash);
        const b = Buffer.from(candidate);
        if (a.length === b.length && crypto.timingSafeEqual(a, b)) return true;
      }
    } catch (_e) { /* لا جدول — النتيجة رفض */ }

    return false;
  }

  // ══════════════════════════════════════════════════════════════════
  // GET /cash-drawer-balance — db.js:31621
  // ══════════════════════════════════════════════════════════════════
  /**
   * رصيد الدرج الآن = مبيعات نقدية (أجهزة + إكسسوارات) + داخل − خارج.
   *
   * الاستثناءات ليست عبثًا: `sale` و`purchase` مكتوبة في `cash_ledger` **و**
   * محسوبة من `sales`/`accessory_movements`، فعدّها مرتين يضاعف الرقم. ومرتجع
   * التوريد يذهب للخزنة لا للدرج. و`pos_purchase` (شراء جهاز من زبون) يُخصم
   * منفصلًا لأنه ليس مصروف تشغيل.
   */
  cashDrawerBalance(url) {
    const today = this.conn.prepare("SELECT date('now','localtime') AS d").get().d;
    const afterTime = url.searchParams.get('after') || null;

    const ledger = this.conn.prepare(
      `SELECT * FROM cash_ledger WHERE ${this._own('')} AND date(created_at) = ?`
    ).all(today);

    let deposits = 0;
    let withdraws = 0;
    let safeWithdraws = 0;
    let posPurchases = 0;

    const closingTs = afterTime ? new Date(afterTime).getTime() : 0;

    for (const tx of ledger) {
      if (afterTime && tx.created_at) {
        let s = tx.created_at;
        if (!String(s).includes('T')) s = `${String(s).replace(' ', 'T')}Z`;
        if (new Date(s).getTime() <= closingTs) continue;
      }
      if (IGNORED_REFS.includes(tx.ref)) continue;
      if (tx.ref && String(tx.ref).startsWith('accessory_sale_')) continue;
      if (tx.ref && String(tx.ref).startsWith('supplier_payment_')) continue;
      if (tx.kind === 'in' && tx.ref && (
        PURCHASE_RETURN_REFS.includes(tx.ref)
        || String(tx.ref).includes('purchase_return')
        || String(tx.ref).includes('_return')
      )) continue;

      if (tx.kind === 'in') {
        if (tx.ref === 'safe_withdraw') safeWithdraws += Number(tx.amount || 0);
        else deposits += Number(tx.amount || 0);
      } else if (tx.kind === 'out') {
        if (tx.ref === 'pos_purchase') posPurchases += Number(tx.amount || 0);
        else withdraws += Number(tx.amount || 0);
      }
    }

    const sumCash = (sql, ...args) => Number(this.conn.prepare(sql).get(...args).t) || 0;

    const deviceSales = afterTime
      ? sumCash(
        `SELECT COALESCE(SUM(paid_now), 0) AS t FROM sales
          WHERE ${this._own('')} AND date(created_at) = ? AND created_at > ?
            AND status = 'completed' AND (payment_method = 'cash' OR payment_method IS NULL)`,
        today, afterTime
      )
      : sumCash(
        `SELECT COALESCE(SUM(paid_now), 0) AS t FROM sales
          WHERE ${this._own('')} AND date(created_at) = ?
            AND status = 'completed' AND (payment_method = 'cash' OR payment_method IS NULL)`,
        today
      );

    const accessorySales = afterTime
      ? sumCash(
        `SELECT COALESCE(SUM(total_price), 0) AS t FROM accessory_movements
          WHERE ${this._own('')} AND date(created_at) = ? AND created_at > ?
            AND type = 'sale' AND (payment_method = 'cash' OR payment_method IS NULL)`,
        today, afterTime
      )
      : sumCash(
        `SELECT COALESCE(SUM(total_price), 0) AS t FROM accessory_movements
          WHERE ${this._own('')} AND date(created_at) = ?
            AND type = 'sale' AND (payment_method = 'cash' OR payment_method IS NULL)`,
        today
      );

    return {
      balance: this._r(deviceSales + accessorySales + deposits + safeWithdraws - withdraws - posPurchases),
    };
  }
}

module.exports = {
  DrawerBackend,
  WALLET_NAMES,
  WALLET_LABELS,
  PAYMENT_METHOD_OF,
  IGNORED_REFS,
  PURCHASE_RETURN_REFS,
};
