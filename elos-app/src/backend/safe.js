'use strict';

/**
 * 🏦 الخزنة — كتابة الحركات وتعديلها وحذفها والتحويل بين المحافظ.
 *
 * المرجع: `D:\elos-full\db.js` — 18559 (safe-transaction-add) ·
 * 18773 (safe-transfer-add) · 18834 (delete) · 18906 (edit) ·
 * 18979 (bulk-delete) · 19109-19128 (templates) و`db/supplier-safe-reversal.js`
 * و`db/stats.js:551` (safeTransferTwinId).
 *
 * ═══ القاعدة الحاكمة ═══
 * كل كتابة هنا **مال**. لذلك:
 *   • كل عملية في `BEGIN IMMEDIATE` (يأخذه `withTransaction` دائمًا): كشف
 *     التكرار + فحص الرصيد + التحقق من الوجهة + الإدخال تحت قفل كتابة واحد،
 *     فلا يتجاوز سحبان متزامنان الفحص نفسه (overdraw) ولا تدخل المعاملة مرتين.
 *   • `ownBranchOnly` لا `branchScope` في **كل** حارس رصيد: الإدارة وهي شايفة
 *     «كل الفروع» لا تعدّل حركة لرقم أكبر من رصيد فرعها بحجّة رصيد مجمَّع.
 *   • مسح حركة مورد **يعكس دفتر المورد** — وإلا رجع المبلغ للخزنة وبقي المورد
 *     شايفه مستلمًا (`db/supplier-safe-reversal.js`).
 *   • مسح رجل تحويل داخلي يمسح توأمها، وإلا بقيت رجل يتيمة تُفَرِّق الإجمالي
 *     عن «مجموع المحافظ».
 */

const {
  BackendError, ValidationError, NotFoundError, ConflictError, ForbiddenError, CODES,
} = require('./errors');
const { withTransaction } = require('./tx');
const { moneyDp, moneyScale, roundMoney, isValidMoney, strictNum } = require('./money');
const { currentBranchId } = require('./settings');
const { walletAvailable, safeNegativeBlocked } = require('./safe-balance');
const { supplierBalanceSQL } = require('../main/db-views');

/** نفس الأنواع المعروفة — db.js:18783. نوع آخر يكتب رجلًا لا تظهر في أي محفظة. */
const VALID_WALLET_TYPES = ['cash', 'mobile_wallet', 'bank'];

const WALLET_NAMES = Object.freeze({
  cash: 'الكاش',
  mobile_wallet: 'المحفظة الإلكترونية',
  bank: 'الحساب البنكي',
});

// ══════════════════════════════════════════════════════════════════
// db/supplier-safe-reversal.js — نقل حرفي
// ══════════════════════════════════════════════════════════════════
/**
 * مسح حركة مورد من الخزنة يعكسها على دفتر المورد.
 *
 * 🔴 البق الذي وُلد منه: «لو مسحت سداد مورد من الخزنة الفلوس مش بترجع للمورد
 *    تاني». مسح الحركة كان soft-delete للصف فقط، وقيد الدفتر والرصيد المخزّن
 *    يفضلوا زي ما هم.
 *
 * ليه العملاء مش محتاجين ده: رصيد العميل مشتق من `safe_transactions` نفسها
 * (`deleted_at IS NULL`)، فمسح الحركة يرجّع الدين لوحده. المورد رصيده من
 * دفتره هو، ومفيش ربط بين صف الخزنة وصف الدفتر (`reference_id` في الخزنة =
 * id المورد مش القيد). فتُكتب **حركة عكسية** بدل الدوران على القيد الأصلي.
 */
const REVERSIBLE = Object.freeze({
  supplier_payment: { sign: +1, label: 'إلغاء سداد — اتمسح من الخزنة' },
  supplier_receipt: { sign: -1, label: 'إلغاء قبض — اتمسح من الخزنة' },
  supplier_disbursement: { sign: +1, label: 'إلغاء صرف — اتمسح من الخزنة' },
});

function reverseSupplierSafeTx(db, row, deletedBy) {
  const rule = row && REVERSIBLE[row.reference_type];
  if (!rule || !row.reference_id) return null;
  const amount = roundMoney(Math.abs(Number(row.amount) || 0), moneyDp(db));
  if (!(amount > 0)) return null;

  const done = db.prepare("SELECT 1 FROM supplier_transactions WHERE reference_type = 'safe_tx_delete' AND reference_id = ?").get(row.id);
  if (done) return null;

  const supplier = db.prepare('SELECT id, balance FROM suppliers WHERE id = ?').get(row.reference_id);
  if (!supplier) return null;

  const signed = rule.sign * amount;
  const before = Number(supplier.balance) || 0;
  const after = roundMoney(before + signed, moneyDp(db));
  db.prepare('UPDATE suppliers SET balance = ? WHERE id = ?').run(after, supplier.id);
  db.prepare(`
    INSERT INTO supplier_transactions(supplier_id, type, amount, balance_before, balance_after,
      reference_type, reference_id, payment_method, notes, created_by)
    VALUES (?, 'adjustment', ?, ?, ?, 'safe_tx_delete', ?, ?, ?, ?)
  `).run(
    supplier.id, signed, before, after, row.id,
    (row.wallet_type && row.wallet_type !== 'cash') ? 'transfer' : 'cash',
    `${rule.label} (حركة #${row.id})`, deletedBy || 'system'
  );
  return { supplier_id: supplier.id, amount: signed, balance_after: after };
}

// ══════════════════════════════════════════════════════════════════
// db/stats.js:551 — safeTransferTwinId (نقل حرفي)
// ══════════════════════════════════════════════════════════════════
/**
 * رجل تحويل **قديمة** (قبل الربط المتبادل): تُوجد توأمها من بصمة الإنشاء
 * (نوع معاكس، نفس المبلغ، فرق ≤ ٥ ثوانٍ، والمحافظ متقابلة). من غير ذلك تبقى
 * الرجل اليتيمة تُفَرِّق الإجمالي عن «مجموع المحافظ».
 */
function safeTransferTwinId(db, row) {
  if (!row || row.sub_type !== 'internal_transfer') return null;
  // الرجل المربوطة لها مسار حذفها (`reference_id`) — ليست شغلتنا
  if (row.reference_type === 'internal_transfer' && row.reference_id) return null;
  const opposite = row.type === 'withdrawal' ? 'deposit'
    : row.type === 'deposit' ? 'withdrawal' : null;
  if (!opposite) return null;
  const twin = db.prepare(`
    SELECT t.id FROM safe_transactions t
    WHERE t.id <> @id
      AND t.deleted_at IS NULL
      AND t.branch_id IS @branch
      AND t.sub_type = 'internal_transfer'
      AND t.type = @opposite
      AND t.amount = @amount
      AND NOT (t.reference_type = 'internal_transfer' AND t.reference_id IS NOT NULL)
      AND ABS(strftime('%s', t.created_at) - strftime('%s', @created_at)) <= 5
      -- المحفظة التي كتبها التوأم هدفًا = محفظتنا، والعكس
      AND (@target_wallet_id IS NULL OR t.wallet_id IS @target_wallet_id)
      AND (@target_wallet IS NULL OR t.wallet_type IS @target_wallet)
      AND (t.target_wallet_id IS NULL OR t.target_wallet_id IS @wallet_id)
      AND (t.target_wallet IS NULL OR t.target_wallet IS @wallet_type)
    ORDER BY ABS(t.id - @id) LIMIT 1
  `).get({
    id: row.id,
    branch: row.branch_id == null ? null : row.branch_id,
    opposite,
    amount: row.amount,
    created_at: row.created_at,
    target_wallet_id: row.target_wallet_id == null ? null : row.target_wallet_id,
    target_wallet: row.target_wallet || null,
    wallet_id: row.wallet_id == null ? null : row.wallet_id,
    wallet_type: row.wallet_type || null,
  });
  return twin ? twin.id : null;
}

class SafeBackend {
  /** @param {{db: import('../db').AppDatabase}} opts */
  constructor({ db } = {}) {
    if (!db) throw new Error('قاعدة البيانات مطلوبة لشريحة الخزنة');
    this.app = db;
  }

  get conn() { return this.app.db; }

  _tx(fn) { return withTransaction(this.conn, fn); }

  _dp() { return moneyDp(this.conn); }

  _branch() { return currentBranchId(this.conn); }

  /** `ownBranchOnly(alias)` — db.js:381: فرع الجهاز وحده، بلا نطاق عرض. */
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

  /** رصيد محفظة — `stats.safeWalletBalance` عندهم = `walletAvailable` عندنا. */
  _walletBalance(walletType, walletId) {
    return walletAvailable(this.conn, walletType, walletId, this._branch(), this._dp());
  }

  /**
   * حلّ المحفظة كما في `safe-transaction-add`: معرّف ⇒ يجب أن يكون نشطًا على
   * فرع الجهاز ونوعه هو النوع الفعلي (لا ما أرسلته الشاشة)؛ بلا معرّف ⇒
   * الافتراضية لهذا النوع إن وُجدت، وإلا يبقى `null` (العمود يقبل الغياب).
   */
  _resolveWallet(walletId, walletType) {
    if (walletId) {
      const w = this.conn.prepare(
        `SELECT id, type FROM payment_wallets WHERE ${this._own('')} AND id = ? AND is_active = 1`
      ).get(walletId);
      if (!w) throw new NotFoundError('safe', 'المحفظة', 'المحفظة غير موجودة أو معطلة');
      return { id: Number(w.id), type: w.type };
    }
    const def = this.conn.prepare(
      `SELECT id FROM payment_wallets
        WHERE ${this._own('')} AND type = ? AND is_default = 1 AND is_active = 1
        LIMIT 1`
    ).get(walletType);
    return { id: def ? Number(def.id) : null, type: walletType };
  }

  // ══════════════════════════════════════════════════════════════════
  // POST /safe-transaction-add — db.js:18559
  // ══════════════════════════════════════════════════════════════════
  /**
   * حركة خزنة يدوية. الحالات الثلاث التي تُرجع كائنًا لا استثناءً في الأصل
   * (تكرار · رصيد غير كافٍ · خطأ تحقق داخلي) صارت أخطاءً صريحة هنا بالحالة
   * نفسها: `409` للتكرار، `400` للرصيد، `400/404` للتحقق — لا استثناءات
   * تُقرأ نجاحًا.
   *
   * كشف التكرار: نفس النوع ونفس المبلغ ونفس **نوع** المحفظة خلال ٥ دقائق،
   * **على فرع الجهاز فقط** — حركة مطابقة في فرع آخر (واردة جدًا) لا تمنع
   * هذا الفرع من تسجيل حركته الحقيقية. النوع لا المعرّف: رجل تقفيل
   * يومية الصيانة تحمل wallet_id مختلفًا عن محفظة الإيداع اليدوي،
   * فحارس بالمعرّف كان يفوّت التكرار الذي يمسكه الأصل.
   */
  transactionAdd(payload = {}, actor = {}) {
    const p = payload || {};
    const type = String(p.type == null ? '' : p.type).trim();
    if (!type) throw new ValidationError('safe', 'type', 'type_required');
    // Violent-audit: نوع مجهول ('withdraw'/'steal') كان يسقط على CHECK
    // في القاعدة فيردّ 500 خامًا — القائمة هي قائمة القيد نفسه.
    if (!['deposit', 'withdrawal', 'sale', 'purchase', 'expense', 'transfer'].includes(type)) {
      throw new ValidationError('safe', 'type', 'نوع حركة الخزنة غير صحيح');
    }
    if (!isValidMoney(p.amount, { positive: true })) throw new ValidationError('safe', 'amount', 'invalid_amount');
    const amount = strictNum(p.amount);
    // Violent-audit: 0.001 في عملة بمنزلتين كان يدخل الخزنة كما هو.
    if (Math.abs(amount * moneyScale(this._dp()) - Math.round(amount * moneyScale(this._dp()))) > 1e-6) {
      throw new ValidationError('safe', 'amount', 'المبلغ أدق من منازل العملة');
    }

    const rawWalletId = p.wallet_id ? Number(p.wallet_id) : null;
    if (rawWalletId !== null && (!Number.isInteger(rawWalletId) || rawWalletId <= 0)) {
      throw new ValidationError('safe', 'wallet_id', 'معرف المحفظة غير صحيح');
    }
    const walletType = p.wallet_type || 'cash';
    const targetWallet = p.target_wallet || null;
    let targetWalletId = p.target_wallet_id ? Number(p.target_wallet_id) : null;
    if (p.target_wallet_id && (!Number.isInteger(targetWalletId) || targetWalletId <= 0)) {
      throw new ValidationError('safe', 'target_wallet_id', 'معرف المحفظة المستهدفة غير صحيح');
    }

    const wallet = this._resolveWallet(rawWalletId, walletType);
    const dp = this._dp();

    const out = this._tx(() => {
      // كشف المعاملات المكررة خلال ٥ دقائق
      if (!p.skip_duplicate_check) {
        const duplicate = this.conn.prepare(`
          SELECT id, created_at FROM safe_transactions
          WHERE type = ? AND amount = ? AND deleted_at IS NULL AND ${this._own('')}
            AND wallet_type = ?
            AND created_at >= datetime('now', 'localtime', '-5 minutes')
          LIMIT 1
        `).get(type, amount, wallet.type);
        if (duplicate) {
          throw new ConflictError(
            'safe',
            'تم اكتشاف معاملة مشابهة خلال آخر 5 دقائق',
            { duplicate: true, existing_id: Number(duplicate.id), existing_time: duplicate.created_at }
          );
        }
      }

      // فحص الرصيد قبل السحب أو المصروف أو التحويل
      if (['withdrawal', 'expense', 'transfer'].includes(type)) {
        const currentBalance = this._walletBalance(wallet.type, wallet.id);
        if (safeNegativeBlocked(this.conn) && currentBalance < amount) {
          throw new ValidationError(
            'safe', 'amount',
            `رصيد ${WALLET_NAMES[wallet.type] || 'المحفظة'} غير كافٍ. الرصيد الحالي: ${currentBalance.toFixed(dp)} ج.م`
          );
        }
      }

      // سداد قرض/سلفة: يجب أن يكون مربوطًا بقرض وألا يتجاوز المتبقي عليه
      if (type === 'withdrawal' && p.sub_type === 'loan_payment') {
        const loanRefId = p.reference_id ? Number(p.reference_id) : null;
        if (!loanRefId) {
          throw new ValidationError('safe', 'reference_id', 'يجب اختيار القرض/السلفة المراد سدادها');
        }
        const loan = this.conn.prepare(`
          SELECT id, amount FROM safe_transactions
          WHERE id = ? AND deleted_at IS NULL AND type = 'deposit' AND sub_type = 'loan_received'
        `).get(loanRefId);
        if (!loan) throw new NotFoundError('safe', 'القرض/السلفة', 'القرض/السلفة غير موجود');
        const paid = Number(this.conn.prepare(`
          SELECT COALESCE(SUM(amount), 0) total FROM safe_transactions
          WHERE deleted_at IS NULL AND type = 'withdrawal' AND sub_type = 'loan_payment'
            AND reference_type = 'loan' AND reference_id = ?
        `).get(loanRefId).total) || 0;
        const outstanding = (Number(loan.amount) || 0) - paid;
        if (amount > outstanding + 0.005) {
          throw new ValidationError(
            'safe', 'amount',
            `المبلغ أكبر من المتبقّي على القرض (المتبقّي: ${outstanding.toFixed(dp)} ج.م)`
          );
        }
      }

      // التحويل الداخلي: تحديد الوجهة ومنع التحويل لنفس المحفظة
      let finalTargetWalletId = targetWalletId;
      if (type === 'transfer' && p.sub_type === 'internal_transfer') {
        if (!targetWallet && !targetWalletId) {
          throw new ValidationError('safe', 'target_wallet', 'يجب تحديد المحفظة المستهدفة للتحويل');
        }
        if (!finalTargetWalletId && targetWallet) {
          const rec = this.conn.prepare(`
            SELECT id FROM payment_wallets WHERE ${this._own('')} AND type = ? AND is_active = 1
            ORDER BY is_default DESC LIMIT 1
          `).get(targetWallet);
          if (rec) finalTargetWalletId = Number(rec.id);
        }
        if (finalTargetWalletId && finalTargetWalletId === wallet.id) {
          throw new ValidationError('safe', 'target_wallet_id', 'لا يمكن التحويل لنفس المحفظة');
        }
        if (!finalTargetWalletId && targetWallet === walletType) {
          throw new ValidationError('safe', 'target_wallet', 'لا يمكن التحويل لنفس نوع المحفظة');
        }
      }

      const info = this.conn.prepare(`
        INSERT INTO safe_transactions(type, sub_type, amount, category, description, payment_method, wallet_type, wallet_id, target_wallet, target_wallet_id, reference_type, reference_id, created_by, affects_capital, affects_profit, branch_id)
        VALUES (@type, @subType, @amount, @cat, @desc, @method, @wallet, @walletId, @targetWallet, @targetWalletId, @refType, @refId, @creator, @affectsCapital, @affectsProfit, @branch)
      `).run({
        type,
        subType: (p.sub_type || '').trim() || null,
        amount,
        cat: (p.category || '').trim() || null,
        desc: (p.description || '').trim() || null,
        method: p.payment_method || 'cash',
        wallet: wallet.type,
        walletId: wallet.id,
        targetWallet,
        targetWalletId: finalTargetWalletId,
        refType: (p.reference_type || '').trim() || null,
        refId: p.reference_id ? Number(p.reference_id) : null,
        creator: (p.created_by || '').trim() || (actor.username ? String(actor.username) : 'system'),
        affectsCapital: p.affects_capital ? 1 : 0,
        affectsProfit: p.affects_profit ? 1 : 0,
        branch: this._branch(),
      });

      return { id: Number(info.lastInsertRowid), finalTargetWalletId };
    });

    this._audit('SAFE_TRANSACTION_ADDED', {
      id: out.id, type, amount, category: (p.category || '').trim(),
    }, actor.userId);

    return { ok: true, id: out.id };
  }

  // ══════════════════════════════════════════════════════════════════
  // POST /safe-transfer-add — db.js:18773
  // ══════════════════════════════════════════════════════════════════
  /**
   * تحويل داخلي ذرّي ومربوط: رجل السحب + رجل الإيداع في معاملة واحدة،
   * مربوطتان بـ`reference_type='internal_transfer'` و`reference_id` متبادل.
   * هذا يمنع «نصف التحويل» (لو فشلت أي خطوة يرجع الكل) ويتيح حذف الزوج معًا.
   * التمثيل القانوني = withdrawal + deposit.
   */
  transferAdd(payload = {}, actor = {}) {
    const p = payload || {};
    if (!isValidMoney(p.amount, { positive: true })) throw new ValidationError('safe', 'amount', 'invalid_amount');
    const amount = strictNum(p.amount);
    // Violent-audit: 0.001 في عملة بمنزلتين كان يدخل الخزنة كما هو.
    if (Math.abs(amount * moneyScale(this._dp()) - Math.round(amount * moneyScale(this._dp()))) > 1e-6) {
      throw new ValidationError('safe', 'amount', 'المبلغ أدق من منازل العملة');
    }

    const resolve = (wid, wtype) => {
      if (wid) {
        const w = this.conn.prepare(
          `SELECT id, type FROM payment_wallets WHERE ${this._own('')} AND id = ? AND is_active = 1`
        ).get(wid);
        return w ? { id: Number(w.id), type: w.type } : null;
      }
      if (!VALID_WALLET_TYPES.includes(wtype)) return null;
      const def = this.conn.prepare(
        `SELECT id FROM payment_wallets WHERE ${this._own('')} AND type = ? AND is_default = 1 AND is_active = 1 LIMIT 1`
      ).get(wtype);
      return { id: def ? Number(def.id) : null, type: wtype };
    };

    const fromId = p.from_wallet_id ? Number(p.from_wallet_id) : null;
    if (fromId !== null && (!Number.isInteger(fromId) || fromId <= 0)) {
      throw new ValidationError('safe', 'from_wallet_id', 'معرف المحفظة المصدر غير صحيح');
    }
    const toId = p.to_wallet_id ? Number(p.to_wallet_id) : null;
    if (toId !== null && (!Number.isInteger(toId) || toId <= 0)) {
      throw new ValidationError('safe', 'to_wallet_id', 'معرف المحفظة الهدف غير صحيح');
    }

    const fromW = resolve(fromId, p.from_wallet_type || 'cash');
    const toW = resolve(toId, p.to_wallet_type || 'cash');
    if (!fromW) throw new NotFoundError('safe', 'المحفظة المصدر', 'المحفظة المصدر غير موجودة أو معطلة');
    if (!toW) throw new NotFoundError('safe', 'المحفظة الهدف', 'المحفظة الهدف غير موجودة أو معطلة');

    const sameWallet = (fromW.id && toW.id && fromW.id === toW.id)
      || (!fromW.id && !toW.id && fromW.type === toW.type);
    if (sameWallet) throw new ValidationError('safe', 'to_wallet_id', 'لا يمكن التحويل لنفس المحفظة');

    const desc = (p.description || '').trim();
    // الأصل (db.js:18773): created_by من الجسم أو 'system' — لا اسم الفاعل.
    const createdBy = (p.created_by || '').trim() || 'system';
    const skipDup = !!p.skip_duplicate_check;
    const dp = this._dp();

    const out = this._tx(() => {
      if (!skipDup) {
        const dup = this.conn.prepare(`
          SELECT id, created_at FROM safe_transactions
          WHERE type = 'withdrawal' AND sub_type = 'internal_transfer' AND amount = ? AND deleted_at IS NULL
            AND ${this._own('')}
            AND wallet_type = ?
            AND created_at >= datetime('now','localtime','-5 minutes')
          LIMIT 1
        `).get(amount, fromW.type);
        if (dup) {
          throw new ConflictError(
            'safe',
            'تم اكتشاف تحويل مشابه خلال آخر 5 دقائق',
            { duplicate: true, existing_id: Number(dup.id), existing_time: dup.created_at }
          );
        }
      }

      const bal = this._walletBalance(fromW.type, fromW.id);
      if (safeNegativeBlocked(this.conn) && bal < amount) {
        throw new ValidationError(
          'safe', 'amount',
          `الرصيد غير كافٍ. الرصيد الحالي: ${bal.toFixed(dp)} ج.م`
        );
      }

      // ١) رجل السحب من المصدر
      const w = this.conn.prepare(`
        INSERT INTO safe_transactions(type, sub_type, amount, category, description, payment_method, wallet_type, wallet_id, target_wallet, target_wallet_id, reference_type, created_by, affects_capital, affects_profit, branch_id)
        VALUES ('withdrawal','internal_transfer', @amount, 'تحويل داخلي', @desc, 'cash', @wt, @wid, @twt, @twid, 'internal_transfer', @by, 0, 0, @branch)
      `).run({
        amount, desc: desc || `🔄 تحويل إلى ${toW.type}`, wt: fromW.type, wid: fromW.id,
        twt: toW.type, twid: toW.id, by: createdBy, branch: this._branch(),
      });

      // ٢) رجل الإيداع في الهدف — مربوطة برجل السحب
      const d = this.conn.prepare(`
        INSERT INTO safe_transactions(type, sub_type, amount, category, description, payment_method, wallet_type, wallet_id, target_wallet, target_wallet_id, reference_type, reference_id, created_by, affects_capital, affects_profit, branch_id)
        VALUES ('deposit','internal_transfer', @amount, 'تحويل داخلي', @desc, 'cash', @wt, @wid, @twt, @twid, 'internal_transfer', @ref, @by, 0, 0, @branch)
      `).run({
        amount, desc: desc || `🔄 تحويل من ${fromW.type}`, wt: toW.type, wid: toW.id,
        twt: fromW.type, twid: fromW.id, ref: w.lastInsertRowid, by: createdBy, branch: this._branch(),
      });

      // ٣) ربط رجل السحب برجل الإيداع (ربط متبادل دائري)
      this.conn.prepare('UPDATE safe_transactions SET reference_id = ? WHERE id = ?')
        .run(d.lastInsertRowid, w.lastInsertRowid);

      return { withdrawal_id: Number(w.lastInsertRowid), deposit_id: Number(d.lastInsertRowid) };
    });

    this._audit('SAFE_TRANSFER_ADDED', {
      withdrawal_id: out.withdrawal_id, deposit_id: out.deposit_id, amount, from: fromW.type, to: toW.type,
    }, actor.userId);

    return { ok: true, withdrawal_id: out.withdrawal_id, deposit_id: out.deposit_id };
  }

  // ══════════════════════════════════════════════════════════════════
  // POST /safe-transaction-delete — db.js:18834 (أدمن)
  // ══════════════════════════════════════════════════════════════════
  /**
   * حذف ناعم لحركة خزنة — **للأدمن فقط** (`requireAdmin`).
   *
   * ثلاثة آثار لا واحد:
   *   ١) الصف يُعلَّم `deleted_at` و`deleted_by`.
   *   ٢) إن كانت حركة مورد، يُكتب قيد عكسي في دفتره — وإلا رجع المبلغ للخزنة
   *      وبقي المورد شايفه مستلمًا.
   *   ٣) إن كانت رجل تحويل داخلي مربوطة، تُحذف توأمها؛ وإن كانت رجلًا قديمة
   *      غير مربوطة، تُوجد توأمها من بصمة الإنشاء (`safeTransferTwinId`).
   *      من غير ذلك تبقى رجل يتيمة تُفَرِّق الإجمالي عن مجموع المحافظ.
   */
  transactionDelete(payload = {}, actor = {}) {
    if (!actor || String(actor.role) !== 'admin') {
      throw new ForbiddenError('safe', 'هذه العملية مخصصة للمديرين فقط');
    }
    const p = payload || {};
    const id = Number(p.id);
    if (!Number.isInteger(id) || id <= 0) throw new ValidationError('safe', 'id', 'معرف المعاملة غير صحيح');

    const existing = this.conn.prepare('SELECT * FROM safe_transactions WHERE id = ? AND deleted_at IS NULL').get(id);
    // الأصل يردّ {ok:false,error} (ومساعد json عنده يتجاهل وسيط الحالة،
    // فالحالة الفعلية 200) — نحفظ العقد كما هو بدل تحويله إلى 404.
    if (!existing) return { ok: false, error: 'المعاملة غير موجودة' };

    const deletedBy = (p.deleted_by || '').trim() || (actor.username ? String(actor.username) : 'system');

    const out = this._tx(() => {
      this.conn.prepare("UPDATE safe_transactions SET deleted_at = datetime('now', 'localtime'), deleted_by = ? WHERE id = ?")
        .run(deletedBy, id);
      const supplierReversed = reverseSupplierSafeTx(this.conn, existing, deletedBy);

      let pairedId = null;
      if (existing.reference_type === 'internal_transfer' && existing.reference_id) {
        const paired = this.conn.prepare(`
          SELECT id FROM safe_transactions
          WHERE id = ? AND reference_type = 'internal_transfer' AND reference_id = ? AND deleted_at IS NULL
        `).get(existing.reference_id, id);
        if (paired) {
          this.conn.prepare("UPDATE safe_transactions SET deleted_at = datetime('now', 'localtime'), deleted_by = ? WHERE id = ?")
            .run(deletedBy, paired.id);
          pairedId = Number(paired.id);
        }
      } else {
        const twinId = safeTransferTwinId(this.conn, existing);
        if (twinId) {
          this.conn.prepare("UPDATE safe_transactions SET deleted_at = datetime('now', 'localtime'), deleted_by = ? WHERE id = ? AND deleted_at IS NULL")
            .run(deletedBy, twinId);
          pairedId = twinId;
        }
      }
      return { supplierReversed, pairedId };
    });

    this._audit('SAFE_TRANSACTION_DELETED', {
      id,
      type: existing.type,
      amount: existing.amount,
      category: existing.category || '',
      description: existing.description || '',
      wallet_type: existing.wallet_type || '',
      paired_deleted: out.pairedId,
      supplier_reversed: out.supplierReversed,
      deleted_by: deletedBy,
    }, actor.userId);

    return {
      ok: true,
      deleted: existing,
      paired_deleted: out.pairedId,
      supplier_reversed: out.supplierReversed,
    };
  }

  // ══════════════════════════════════════════════════════════════════
  // POST /safe-transaction-edit — db.js:18906 (أدمن)
  // ══════════════════════════════════════════════════════════════════
  /**
   * تعديل مبلغ/تصنيف/وصف حركة **يدوية** فقط.
   *
   * ما لا يُعدَّل، ولماذا:
   *   • `sale`/`purchase`/`transfer`: مشتقة من بيع أو شراء أو تحويل — تعديلها
   *     يقطع الرابط بين الحركة ومصدرها.
   *   • أي حركة لها `reference_type`: مرتبطة بعملية أخرى (بيع/شراء/مرتجع/تقفيل).
   *   • رجل تحويل داخلي: تُعدَّل بحذف التحويل وإعادته، لا بنصف تعديل.
   *
   * الحارس: الرصيد **باستثناء هذه الحركة** + المبلغ الجديد لا يصير سالبًا.
   * ولأن المقارنة `resulting < 0` فالحساب بـ`ownBranchOnly` لا `branchScope`.
   * ولقطة قبل/بعد تُكتب في `safe_transaction_edits` — التعديل نفسه له تاريخ.
   */
  transactionEdit(payload = {}, actor = {}) {
    if (!actor || String(actor.role) !== 'admin') {
      throw new ForbiddenError('safe', 'هذه العملية مخصصة للمديرين فقط');
    }
    const p = payload || {};
    const id = Number(p.id);
    if (!Number.isInteger(id) || id <= 0) throw new ValidationError('safe', 'id', 'معرف المعاملة غير صحيح');
    const newAmount = Number(p.amount);
    if (!isValidMoney(newAmount, { positive: true })) throw new ValidationError('safe', 'amount', 'invalid_amount');
    const newCategory = (p.category || '').trim() || null;
    const newDescription = (p.description || '').trim() || null;
    const editedBy = (p.edited_by || '').trim() || (actor.username ? String(actor.username) : 'system');

    const existing = this.conn.prepare('SELECT * FROM safe_transactions WHERE id = ? AND deleted_at IS NULL').get(id);
    if (!existing) throw new NotFoundError('safe', 'المعاملة', 'المعاملة غير موجودة');

    if (!['deposit', 'withdrawal', 'expense'].includes(existing.type)) {
      throw new ValidationError('safe', 'id', 'لا يمكن تعديل هذا النوع من المعاملات');
    }
    if (existing.sub_type === 'internal_transfer' || existing.reference_type === 'internal_transfer') {
      throw new ValidationError('safe', 'id', 'معاملات التحويل الداخلي تُعدّل بحذف التحويل وإعادته');
    }
    if (existing.reference_type) {
      throw new ValidationError('safe', 'id', 'هذه المعاملة مرتبطة بعملية أخرى (بيع/شراء/مرتجع/تقفيل) ولا يمكن تعديلها مباشرة');
    }

    const isIncome = ['deposit', 'sale'].includes(existing.type);
    const dp = this._dp();

    this._tx(() => {
      const wId = existing.wallet_id;
      const wType = existing.wallet_type || 'cash';
      const cond = wId
        ? '(wallet_id = ? OR (wallet_id IS NULL AND wallet_type = ?))'
        : "(wallet_type = ? OR (wallet_type IS NULL AND ? = 'cash'))";
      const wArgs = wId ? [wId, wType] : [wType, wType];
      const MY = this._own('');
      const dep = Number(this.conn.prepare(
        `SELECT COALESCE(SUM(amount),0) t FROM safe_transactions WHERE deleted_at IS NULL AND ${MY} AND id != ? AND type IN ('deposit','sale') AND ${cond}`
      ).get(id, ...wArgs).t) || 0;
      const wd = Number(this.conn.prepare(
        `SELECT COALESCE(SUM(amount),0) t FROM safe_transactions WHERE deleted_at IS NULL AND ${MY} AND id != ? AND type IN ('withdrawal','purchase','expense','transfer') AND ${cond}`
      ).get(id, ...wArgs).t) || 0;
      const inc = Number(this.conn.prepare(
        `SELECT COALESCE(SUM(amount),0) t FROM safe_transactions WHERE deleted_at IS NULL AND ${MY} AND id != ? AND type='transfer' AND target_wallet = ?`
      ).get(id, wType).t) || 0;
      const balanceExcl = dep - wd + inc;
      const resulting = balanceExcl + (isIncome ? newAmount : -newAmount);
      if (safeNegativeBlocked(this.conn) && resulting < -0.005) {
        throw new ValidationError(
          'safe', 'amount',
          `التعديل هيخلّي رصيد المحفظة سالب (${resulting.toFixed(dp)} ج.م). راجع المبلغ.`
        );
      }

      this.conn.prepare(`
        INSERT INTO safe_transaction_edits(transaction_id, edited_by, old_amount, new_amount, old_category, new_category, old_description, new_description, branch_id)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        id, editedBy, existing.amount, newAmount,
        existing.category, newCategory, existing.description, newDescription, this._branch()
      );

      this.conn.prepare(`
        UPDATE safe_transactions
        SET amount = ?, category = ?, description = ?, edited_at = datetime('now','localtime'), edited_by = ?
        WHERE id = ?
      `).run(newAmount, newCategory, newDescription, editedBy, id);
    });

    this._audit('SAFE_TRANSACTION_EDITED', {
      id, old_amount: existing.amount, new_amount: newAmount, edited_by: editedBy,
    }, actor.userId);

    return { ok: true, id };
  }

  // ══════════════════════════════════════════════════════════════════
  // POST /safe-transactions-bulk-delete — db.js:18979 (أدمن)
  // ══════════════════════════════════════════════════════════════════
  /**
   * حذف جماعي ناعم في معاملة واحدة، مع كاسكيد لأزواج التحويل ونفس عكس دفتر
   * المورد. `deleted` = عدد الصفوف التي مُسحت فعلًا (يشمل التوائم) — لا عدد
   * المعرّفات المطلوبة.
   */
  transactionsBulkDelete(payload = {}, actor = {}) {
    if (!actor || String(actor.role) !== 'admin') {
      throw new ForbiddenError('safe', 'هذه العملية مخصصة للمديرين فقط');
    }
    const p = payload || {};
    const ids = Array.isArray(p.ids) ? p.ids.map(Number).filter((n) => Number.isInteger(n) && n > 0) : [];
    if (!ids.length) throw new ValidationError('safe', 'ids', 'لا توجد معاملات محددة');
    const deletedBy = (p.deleted_by || '').trim() || (actor.username ? String(actor.username) : 'system');

    let suppliersTouched = false;
    const deleted = this._tx(() => {
      let count = 0;
      const seen = new Set();
      for (const id of ids) {
        if (seen.has(id)) continue;
        const row = this.conn.prepare('SELECT * FROM safe_transactions WHERE id = ? AND deleted_at IS NULL').get(id);
        if (!row) continue;
        this.conn.prepare("UPDATE safe_transactions SET deleted_at = datetime('now','localtime'), deleted_by = ? WHERE id = ?")
          .run(deletedBy, id);
        seen.add(id);
        count++;
        if (reverseSupplierSafeTx(this.conn, row, deletedBy)) suppliersTouched = true;
        if (row.reference_type === 'internal_transfer' && row.reference_id && !seen.has(row.reference_id)) {
          const paired = this.conn.prepare(
            "SELECT id FROM safe_transactions WHERE id = ? AND reference_type='internal_transfer' AND reference_id = ? AND deleted_at IS NULL"
          ).get(row.reference_id, id);
          if (paired) {
            this.conn.prepare("UPDATE safe_transactions SET deleted_at = datetime('now','localtime'), deleted_by = ? WHERE id = ?")
              .run(deletedBy, paired.id);
            seen.add(Number(paired.id));
            count++;
          }
        } else if (row.sub_type === 'internal_transfer') {
          const twinId = safeTransferTwinId(this.conn, row);
          if (twinId && !seen.has(twinId)) {
            this.conn.prepare("UPDATE safe_transactions SET deleted_at = datetime('now','localtime'), deleted_by = ? WHERE id = ? AND deleted_at IS NULL")
              .run(deletedBy, twinId);
            seen.add(twinId);
            count++;
          }
        }
      }
      return count;
    });

    this._audit('SAFE_TRANSACTIONS_BULK_DELETED', {
      count: deleted, requested: ids.length, deleted_by: deletedBy,
    }, actor.userId);

    const out = { ok: true, deleted };
    if (suppliersTouched) out.suppliers_touched = true;
    return out;
  }

  // ══════════════════════════════════════════════════════════════════
  // قوالب معاملات الخزنة — db.js:19109-19128
  // ══════════════════════════════════════════════════════════════════
  /** GET /safe-transaction-templates — مرتّبة بالاسم كما عندهم. */
  templates() {
    return this.conn.prepare('SELECT * FROM safe_transaction_templates ORDER BY name').all();
  }

  /**
   * POST /safe-transaction-templates.
   * النوع من ثلاثة فقط (`deposit|withdrawal|expense`) — القالب ليس حركة، فلا
   * يقبل `sale`/`purchase`/`transfer` التي تُشتق من مصدرها.
   */
  templateAdd(payload = {}, actor = {}) {
    const p = payload || {};
    const name = String(p.name == null ? '' : p.name).trim();
    if (!name) throw new ValidationError('safe', 'name', 'اسم القالب مطلوب');
    const type = p.type;
    if (!['deposit', 'withdrawal', 'expense'].includes(type)) {
      throw new ValidationError('safe', 'type', 'نوع القالب غير صحيح');
    }
    const dayOfMonth = (p.day_of_month != null && p.day_of_month !== '')
      ? Math.min(31, Math.max(1, parseInt(p.day_of_month, 10) || 1))
      : null;

    const info = this.conn.prepare(`
      INSERT INTO safe_transaction_templates(name, type, amount, category, description, wallet_type, wallet_id, created_by, is_recurring, day_of_month)
      VALUES (@name, @type, @amount, @category, @description, @wt, @wid, @by, @isRec, @dom)
    `).run({
      name,
      type,
      amount: (p.amount != null && p.amount !== '') ? Number(p.amount) : null,
      category: (p.category || '').trim() || null,
      description: (p.description || '').trim() || null,
      wt: p.wallet_type || null,
      wid: p.wallet_id ? Number(p.wallet_id) : null,
      by: (p.created_by || '').trim() || (actor.username ? String(actor.username) : 'system'),
      isRec: p.is_recurring ? 1 : 0,
      dom: dayOfMonth,
    });
    return { ok: true, id: Number(info.lastInsertRowid) };
  }

  /** DELETE /safe-transaction-templates/:id — حذف فعلي (جدول قوالب لا دفتر). */
  templateDelete(id) {
    const tid = Number(id);
    if (!Number.isInteger(tid) || tid <= 0) throw new ValidationError('safe', 'id', 'معرف القالب غير صحيح');
    this.conn.prepare('DELETE FROM safe_transaction_templates WHERE id = ?').run(tid);
    return { ok: true };
  }
}

module.exports = {
  SafeBackend,
  reverseSupplierSafeTx,
  safeTransferTwinId,
  REVERSIBLE,
  VALID_WALLET_TYPES,
  WALLET_NAMES,
};
