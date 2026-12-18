'use strict';

/**
 * 🔁 التحويلات والمحافظ — `db.js:28195-28920` · `29569-29780` · `18383` +
 * `db/transfer-closings.js` (Migration 200) · `db/transfer-deferred-repay.js`.
 *
 * المسارات:
 *   GET  transfer-wallets · transfer-breakdown · transfers-list ·
 *        transfers-report · transfers-daily-report ·
 *        transfers-closing-preview · transfers-closings ·
 *        transfers-closing · transfers-deferred-debtors · wallet-sms-list ·
 *        wallet-transactions
 *   POST money-transfer · transfer-wallet · transfer-wallet-adjust ·
 *        transfer-create · transfer-delete · transfer-wallet-delete ·
 *        transfers-close-shift · transfers-deferred-repay ·
 *        transfers-deferred-repay-void · wallet-sms-resolve
 *
 * `money-transfer` (db.js:27995) ليس alias لـ`transfer-create`:
 * محافظه محافظ الخزنة (`payment_wallets`) وحركاته في `cash_ledger`
 * وصفّه `independent = 0`، بينما قسم التحويلات المستقل محافظه
 * `transfer_wallets` ولا يلمس الدرج.
 */

const { BackendError, CODES } = require('./errors');
const { moneyDp, roundMoney, isValidMoney } = require('./money');
const { withTransaction } = require('./tx');
const { currentBranchId, readSetting } = require('./settings');
const { posInt, sanitizeNotes } = require('./text');
const { deleteWithTombstones } = require('./cloud-tombstones');
const { safeNegativeBlocked } = require('./safe-balance');
const { clientBalanceSQL } = require('../main/balance-sql');
const { DEFAULT_WALLETS } = require('./payment-wallets');
const transferClosings = require('./transfer-closings');
const transferDeferredRepay = require('./transfer-deferred-repay');

const { TcError } = transferClosings;

const WALLET_SMS_PROVIDER_HINTS = {
  vodafone_cash: ['فودافون'],
  instapay: ['انستا', 'إنستا', 'instapay'],
  etisalat_cash: ['اتصالات', 'e&'],
  orange_cash: ['اورنج', 'أورنج', 'orange'],
  we_cash: ['وي', 'we'],
};

const fmt2 = (n) => Number(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

class TransfersBackend {
  /** @param {{db: import('../db').AppDatabase, views?: object}} opts */
  constructor({ db, views } = {}) {
    if (!db) throw new BackendError(CODES.NO_DATABASE, 'قاعدة البيانات مطلوبة لشريحة التحويلات');
    this.app = db;
    this.views = views || null;
  }

  get conn() { return this.app.db; }

  _dp() { return moneyDp(this.conn); }

  _branch() { return currentBranchId(this.conn); }

  _own(alias) {
    const col = alias ? `${alias}.branch_id` : 'branch_id';
    return `${col} = ${this._branch()}`;
  }

  _scope(alias, url) {
    if (this.views && typeof this.views.scope === 'function') return this.views.scope(alias, url);
    const col = alias ? `${alias}.branch_id` : 'branch_id';
    return `${col} = ${this._branch()}`;
  }

  /** زرع محافظ الخزنة الافتراضية الناقصة — نفس `PaymentWalletBackend.ensureDefaults` (db.js:41266). */
  _ensureSafeDefaults() {
    try {
      for (const [type, name] of Object.entries(DEFAULT_WALLETS)) {
        const exists = this.conn.prepare(
          `SELECT id FROM payment_wallets WHERE ${this._own('')} AND type = ? AND is_default = 1`
        ).get(type);
        if (exists) continue;
        this.conn.prepare(
          'INSERT INTO payment_wallets (name, type, is_default, is_active) VALUES (?, ?, 1, 1)'
        ).run(name, type);
      }
    } catch (_e) { /* العلاج الذاتي لا يُسقط العملية */ }
  }

  _audit(action, details, userId) {
    try {
      const id = Number(userId);
      this.conn.prepare('INSERT INTO audit_log(action, details, user_id) VALUES (?, ?, ?)')
        .run(action, JSON.stringify(details), Number.isInteger(id) && id > 0 ? id : null);
    } catch (_e) { /* السجل لا يمنع العملية */ }
  }

  /** خطأ برسالة وحالة — نفس `err(msg, status)` في الأصل. */
  _fail(message, status = 400) {
    const code = status === 404 ? CODES.NOT_FOUND
      : status === 409 ? CODES.CONFLICT
        : status === 403 ? CODES.FORBIDDEN
          : status === 401 ? CODES.UNAUTHORIZED
            : CODES.INVALID_INPUT;
    return new BackendError(code, String(message));
  }

  /** tcFail: أخطاء التقفيلة تمرّ بحالتها، وغيرها يُغلَّف بالعنوان. */
  _wrapTc(error, label) {
    if (error instanceof TcError) return error;
    // posInt/reqStr عند الأصل يرميان Response برسالته الصريحة بلا تغليف
    if (error && error.name === 'ValidationError') return error;
    if (error instanceof BackendError && error.code !== CODES.INVALID_INPUT) return error;
    return this._fail(label + ': ' + (error && error.message ? error.message : error), 400);
  }

  _wrap(error, label) {
    if (error instanceof BackendError) {
      // رسائل TcError تخرج كما هي (بحالتها)، وغيرها يُغلَّف
      if (error instanceof TcError) return error;
      if (error.name === 'ValidationError' || error.name === 'BackendError') {
        // posInt/ValidationError من الدوال المشتركة تحمل رسالتها الصريحة
        return error;
      }
      return error;
    }
    return this._fail(label + ': ' + (error && error.message ? error.message : error), 400);
  }

  // ══════════════════════════════════════════════════════════════════
  // GET /transfer-wallets — db.js:28196
  // ══════════════════════════════════════════════════════════════════
  walletList(url) {
    const db = this.conn;
    try {
      const includeAll = url.searchParams.get('all') === '1';

      // 🩹 علاج ذاتي: محفظة الكاش أساسية للقسم — لو اتعطلت أو مش موجودة نرجّعها/نزرعها
      try {
        const activeCash = db.prepare(
          `SELECT id FROM transfer_wallets WHERE ${this._own('')} AND type = 'cash' AND is_active = 1 LIMIT 1`
        ).get();
        if (!activeCash) {
          const dormantCash = db.prepare(
            `SELECT id FROM transfer_wallets WHERE ${this._own('')} AND type = 'cash' ORDER BY id LIMIT 1`
          ).get();
          if (dormantCash) {
            db.prepare(`UPDATE transfer_wallets SET is_active = 1, updated_at = datetime('now','localtime') WHERE id = ?`).run(dormantCash.id);
          } else {
            db.prepare(`INSERT INTO transfer_wallets (name, type, is_default, icon, sort_order, branch_id) VALUES ('كاش التحويلات', 'cash', 1, 'banknote', 0, ?)`)
              .run(this._branch());
          }
        }
      } catch (_healErr) { /* العلاج الذاتي لا يُسقط التحميل */ }

      const wallets = db.prepare(
        `SELECT * FROM transfer_wallets WHERE ${this._scope('', url)}${includeAll ? '' : ' AND is_active = 1'} ORDER BY sort_order, id`
      ).all();
      const totalBalance = wallets.reduce((s, w) => s + (Number(w.balance) || 0), 0);

      const monthUsedStmt = db.prepare(`
        SELECT COALESCE(SUM(transfer_amount),0) used
        FROM money_transfers
        WHERE ${this._scope('', url)} AND independent = 1 AND voided_at IS NULL
          AND from_wallet_id = ?
          AND created_at >= date('now','localtime','start of month') || ' 00:00:00'
          AND created_at <  date('now','localtime','start of month','+1 month') || ' 00:00:00'
      `);
      wallets.forEach((w) => {
        const lim = Number(w.limit_monthly) || 0;
        if (lim > 0) {
          const used = monthUsedStmt.get(w.id).used || 0;
          w.used_monthly = used;
          w.remaining_monthly = Math.max(0, lim - used);
        } else {
          w.used_monthly = 0;
          w.remaining_monthly = null;
        }
      });

      // 📱 مطابقة الرصيد الفعلي من رسائل المحفظة
      try {
        const lastBalStmt = db.prepare(`
          SELECT balance_after, received_at FROM wallet_sms_transfers
          WHERE ${this._scope('', url)} AND provider = ? AND balance_after IS NOT NULL
          ORDER BY datetime(received_at) DESC, id DESC LIMIT 1
        `);
        for (const w of wallets) {
          if (w.type === 'cash') continue;
          const n = (w.name || '').toLowerCase();
          const provider = Object.keys(WALLET_SMS_PROVIDER_HINTS).find((p) => WALLET_SMS_PROVIDER_HINTS[p].some((h) => n.includes(String(h).toLowerCase())));
          if (!provider) continue;
          const row = lastBalStmt.get(provider);
          if (row) { w.sms_balance = row.balance_after; w.sms_balance_at = row.received_at; }
        }
      } catch (_) { /* كماليات — متكسرش تحميل المحافظ */ }

      const today = db.prepare(`
        SELECT COALESCE(SUM(commission),0) commission, COALESCE(SUM(transfer_amount),0) amount, COUNT(*) count,
               COALESCE(SUM(CASE WHEN direction='deposit'  THEN transfer_amount ELSE 0 END),0) deposits,
               COALESCE(SUM(CASE WHEN direction='withdraw' THEN transfer_amount ELSE 0 END),0) withdrawals
        FROM money_transfers
        WHERE ${this._scope('', url)} AND independent = 1 AND voided_at IS NULL
          AND created_at >= date('now','localtime') || ' 00:00:00'
          AND created_at <  date('now','localtime','+1 day') || ' 00:00:00'
      `).get();
      return {
        ok: true, wallets, total_balance: totalBalance,
        commission_today: today.commission, amount_today: today.amount, count_today: today.count,
        deposits_today: today.deposits, withdrawals_today: today.withdrawals,
      };
    } catch (error) {
      throw this._wrap(error, 'فشل جلب محافظ التحويلات');
    }
  }

  // ══════════════════════════════════════════════════════════════════
  // POST /transfer-wallet — db.js:28294 · إنشاء/تعديل محفظة تحويلات
  // ══════════════════════════════════════════════════════════════════
  walletSave(p = {}) {
    const db = this.conn;
    try {
      const name = (p.name || '').trim();
      const type = ['cash', 'mobile_wallet', 'bank'].includes(p.type) ? p.type : 'mobile_wallet';
      if (!name) throw this._fail('اسم المحفظة مطلوب');
      let limitMonthly = null;
      if (p.limit_monthly != null && p.limit_monthly !== '') {
        limitMonthly = Number(p.limit_monthly);
        if (!isFinite(limitMonthly) || limitMonthly < 0) throw this._fail('الحد الشهري غير صحيح');
      }
      if (p.id) {
        db.prepare(`UPDATE transfer_wallets SET name=?, type=?, is_active=?, icon=?, limit_monthly=COALESCE(?, limit_monthly), updated_at=datetime('now','localtime') WHERE id=?`)
          .run(name, type, (p.is_active === undefined ? 1 : (p.is_active ? 1 : 0)), p.icon || null, limitMonthly, posInt(p.id, 'معرف غير صحيح', 'id'));
        return { ok: true, id: Number(p.id), updated: true };
      }
      const newLimit = limitMonthly != null ? limitMonthly : (type === 'mobile_wallet' ? 200000 : 0);
      const r = db.prepare(`INSERT INTO transfer_wallets (name, type, icon, sort_order, limit_monthly) VALUES (?, ?, ?, ?, ?)`)
        .run(name, type, p.icon || 'smartphone', Number(p.sort_order || 99), newLimit);
      return { ok: true, id: Number(r.lastInsertRowid) };
    } catch (error) {
      throw this._wrap(error, 'فشل حفظ المحفظة');
    }
  }

  // ══════════════════════════════════════════════════════════════════
  // POST /transfer-wallet-adjust — db.js:28326 · شحن/سحب float من محفظة
  // ══════════════════════════════════════════════════════════════════
  walletAdjust(p = {}) {
    const db = this.conn;
    const dp = this._dp();
    try {
      const walletId = posInt(p.wallet_id, 'معرف المحفظة غير صحيح', 'wallet_id');
      const kind = p.kind === 'out' ? 'out' : 'in';
      const amount = Number(p.amount);
      if (!amount || amount <= 0 || !isFinite(amount)) throw this._fail('المبلغ يجب أن يكون أكبر من صفر');
      const w = db.prepare(`SELECT * FROM transfer_wallets WHERE id = ?`).get(walletId);
      if (!w) throw this._fail('المحفظة غير موجودة', 404);

      const fromSafe = kind === 'in' && p.source === 'safe';
      if (fromSafe || (kind === 'out' && p.dest === 'safe')) this._ensureSafeDefaults();
      const toSafe = kind === 'out' && p.dest === 'safe';
      let safeWallet = null;
      if (fromSafe || toSafe) {
        if (p.safe_wallet_id) {
          safeWallet = db.prepare(`SELECT * FROM payment_wallets WHERE ${this._own('')} AND id = ? AND is_active = 1`).get(posInt(p.safe_wallet_id, 'معرف محفظة الخزنة غير صحيح', 'safe_wallet_id'));
        } else {
          safeWallet = db.prepare(`SELECT * FROM payment_wallets WHERE ${this._own('')} AND type = 'cash' AND is_default = 1 AND is_active = 1 LIMIT 1`).get()
            || db.prepare(`SELECT * FROM payment_wallets WHERE ${this._own('')} AND type = 'cash' AND is_active = 1 ORDER BY id LIMIT 1`).get();
        }
        if (!safeWallet) throw this._fail('محفظة الخزنة غير موجودة', 404);
      }
      if (fromSafe) {
        const dep = db.prepare(`SELECT COALESCE(SUM(amount),0) t FROM safe_transactions WHERE deleted_at IS NULL AND type IN ('deposit','sale') AND (wallet_id = ? OR (wallet_id IS NULL AND wallet_type = ?))`).get(safeWallet.id, safeWallet.type).t || 0;
        const wd = db.prepare(`SELECT COALESCE(SUM(amount),0) t FROM safe_transactions WHERE deleted_at IS NULL AND type IN ('withdrawal','purchase','expense','transfer') AND (wallet_id = ? OR (wallet_id IS NULL AND wallet_type = ?))`).get(safeWallet.id, safeWallet.type).t || 0;
        const inc = db.prepare(`SELECT COALESCE(SUM(amount),0) t FROM safe_transactions WHERE deleted_at IS NULL AND ${this._own('')} AND type = 'transfer' AND target_wallet = ?`).get(safeWallet.type).t || 0;
        const safeBalance = dep - wd + inc;
        if (safeNegativeBlocked(db) && safeBalance < amount) {
          throw this._fail(`رصيد الخزنة غير كافٍ في «${safeWallet.name}» (المتاح ${fmt2(safeBalance)})`, 400);
        }
      }

      const delta = kind === 'in' ? amount : -amount;
      const balanceAfter = withTransaction(db, () => {
        // حارس ذرّي: امنع الرصيد السالب — السحب لا ينجح إلا لو الرصيد كافٍ
        const upd = db.prepare(`UPDATE transfer_wallets SET balance = ROUND(balance + ?, ?), updated_at = datetime('now','localtime') WHERE id = ? AND balance + ? >= 0`).run(delta, moneyDp(db), walletId, delta);
        if (upd.changes === 0) throw new Error(`الرصيد غير كافٍ في «${w.name}» (المتاح ${fmt2(w.balance)})`);
        const after = db.prepare(`SELECT balance FROM transfer_wallets WHERE id = ?`).get(walletId).balance;
        const defNote = fromSafe ? `شحن من الخزنة «${safeWallet.name}»`
          : toSafe ? `ترحيل للخزنة «${safeWallet.name}»`
            : (kind === 'in' ? 'شحن رصيد' : 'سحب رصيد');
        const moveRef = fromSafe ? 'float_in_safe' : toSafe ? 'float_out_safe' : (kind === 'in' ? 'float_in' : 'float_out');
        db.prepare(`INSERT INTO transfer_wallet_movements (wallet_id, kind, amount, balance_after, ref, note, user_id, username) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
          .run(walletId, kind, amount, after, moveRef, p.note || defNote, p.user_id || null, p.username || null);

        if (fromSafe || toSafe) {
          const payMethod = safeWallet.type === 'cash' ? 'cash' : (safeWallet.type === 'mobile_wallet' ? 'card' : 'transfer');
          if (fromSafe) {
            db.prepare(`INSERT INTO safe_transactions(type, sub_type, amount, category, description, payment_method, wallet_type, wallet_id, reference_type, reference_id, affects_capital, affects_profit, created_by)
              VALUES ('withdrawal', 'transfer_float_funding', ?, 'تمويل محفظة تحويلات', ?, ?, ?, ?, 'transfer_wallet', ?, 0, 0, ?)`)
              .run(amount, `تمويل float «${w.name}» من الخزنة`, payMethod, safeWallet.type, safeWallet.id, walletId, p.username || 'system');
          } else {
            db.prepare(`INSERT INTO safe_transactions(type, sub_type, amount, category, description, payment_method, wallet_type, wallet_id, reference_type, reference_id, affects_capital, affects_profit, created_by)
              VALUES ('deposit', 'transfer_float_return', ?, 'ترحيل من محفظة تحويلات', ?, ?, ?, ?, 'transfer_wallet', ?, 0, 0, ?)`)
              .run(amount, `ترحيل فايض «${w.name}» للخزنة`, payMethod, safeWallet.type, safeWallet.id, walletId, p.username || 'system');
          }
        }
        return after;
      });
      return { ok: true, wallet_id: walletId, balance: balanceAfter, funded_from_safe: fromSafe, swept_to_safe: toSafe };
    } catch (error) {
      throw this._wrap(error, 'فشل تعديل الرصيد');
    }
  }

  // ══════════════════════════════════════════════════════════════════
  // POST /transfer-create — db.js:28401 · تسجيل تحويل مستقل
  // ══════════════════════════════════════════════════════════════════
  create(p = {}) {
    const db = this.conn;
    const dp = this._dp();
    let idemKey = null;
    try {
      const {
        transfer_type, direction = 'deposit', commission: commissionOverride,
        from_wallet_id, to_wallet_id, customer_name, customer_phone, notes, user_id, username, client_id: clientIdParam,
      } = p;
      idemKey = (typeof p.idempotency_key === 'string' && p.idempotency_key.trim()) ? p.idempotency_key.trim() : null;
      if (idemKey) {
        const existing = db.prepare(`SELECT * FROM money_transfers WHERE idempotency_key = ?`).get(idemKey);
        if (existing) {
          return {
            ok: true, transfer_id: existing.id, transfer_amount: existing.transfer_amount,
            commission: existing.commission, direction: existing.direction, transfer_type: existing.transfer_type, duplicate: true,
          };
        }
      }
      const isDeferred = !!clientIdParam && clientIdParam !== '';
      const clientId = isDeferred ? posInt(clientIdParam, 'معرف العميل غير صحيح', 'client_id') : null;
      if (isDeferred) {
        const c = db.prepare('SELECT id FROM clients WHERE id = ? AND is_active = 1').get(clientId);
        if (!c) throw this._fail('العميل غير موجود أو غير نشط', 404);
      }
      const amount = Number(p.transfer_amount);
      if (!transfer_type) throw this._fail('نوع التحويل مطلوب');
      if (!amount || amount <= 0 || !isFinite(amount)) throw this._fail('مبلغ التحويل يجب أن يكون أكبر من صفر');
      if (!['deposit', 'withdraw'].includes(direction)) throw this._fail('اتجاه التحويل غير صحيح');
      if (!from_wallet_id) throw this._fail('يجب تحديد المحفظة المصدر');
      if (!isDeferred && (!to_wallet_id || from_wallet_id === to_wallet_id)) {
        if (!to_wallet_id) throw this._fail('يجب تحديد المحفظة الوجهة');
        throw this._fail('لا يمكن التحويل لنفس المحفظة');
      }
      // العمولة
      let commission = commissionOverride, commissionRate = null;
      if (commission === undefined || commission === null) {
        const rateSetting = readSetting(`transferCommissionRate_${transfer_type}`, db);
        const typeSetting = readSetting('transferCommissionType', db);
        const rate = Number(rateSetting || 10);
        const calcType = typeSetting || 'per_1000';
        commissionRate = rate;
        if (calcType === 'per_1000') commission = Math.ceil(amount / 1000) * rate;
        else if (calcType === 'percentage') commission = roundMoney(amount * rate / 100, dp);
        else commission = rate;
      } else commission = Number(commission);
      if (!isFinite(commission)) throw this._fail('قيمة العمولة غير صحيحة');
      if (commission < 0) throw this._fail('العمولة لا يمكن أن تكون سالبة');

      const commissionIncluded = p.commission_included === true || p.commission_included === 'true' || p.commission_included === 1;
      if (commissionIncluded) {
        if (isDeferred) throw this._fail('«العمولة من المبلغ» غير متاحة مع التحويل الآجل');
        if (commission >= amount) throw this._fail('العمولة لازم تكون أقل من المبلغ لما تكون مخصومة منه');
      }

      const fromW = db.prepare(`SELECT * FROM transfer_wallets WHERE id = ?`).get(from_wallet_id);
      if (!fromW) throw this._fail('المحفظة المصدر غير موجودة');
      if (isDeferred && direction === 'withdraw' && fromW.type !== 'cash') throw this._fail('السحب الآجل لازم يطلع من محفظة الكاش');
      let toW = null;
      if (!isDeferred && to_wallet_id) {
        toW = db.prepare(`SELECT * FROM transfer_wallets WHERE id = ?`).get(to_wallet_id);
        if (!toW) throw this._fail('المحفظة الوجهة غير موجودة');
      }
      const cashW = db.prepare(`SELECT * FROM transfer_wallets WHERE ${this._own('')} AND type = 'cash' AND is_active = 1 ORDER BY is_default DESC, id LIMIT 1`).get();
      const dirLabel = direction === 'deposit' ? 'إيداع' : 'سحب';

      const transferId = withTransaction(db, () => {
        const result = db.prepare(`
          INSERT INTO money_transfers (transfer_type, direction, transfer_amount, commission, commission_rate,
            customer_name, customer_phone, from_wallet_id, to_wallet_id, notes, user_id, username, client_id, independent, idempotency_key,
            commission_included)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)
        `).run(transfer_type, direction, amount, commission, commissionRate,
          customer_name || null, customer_phone || null, from_wallet_id, isDeferred ? null : to_wallet_id,
          notes || null, user_id || null, username || null, clientId, idemKey,
          commissionIncluded ? 1 : 0);
        const tid = Number(result.lastInsertRowid);

        const moveWallet = (wid, delta, kind, ref, note, label) => {
          const upd = db.prepare(`UPDATE transfer_wallets SET balance = ROUND(balance + ?, ?), updated_at = datetime('now','localtime') WHERE id = ? AND balance + ? >= 0`).run(delta, moneyDp(db), wid, delta);
          if (upd.changes === 0) throw new Error(`الرصيد غير كافٍ في «${label || ('محفظة #' + wid)}»`);
          const after = db.prepare(`SELECT balance FROM transfer_wallets WHERE id = ?`).get(wid).balance;
          db.prepare(`INSERT INTO transfer_wallet_movements (wallet_id, kind, amount, balance_after, ref, note, user_id, username) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
            .run(wid, kind, Math.abs(delta), after, ref, note, user_id || null, username || null);
        };
        const outAmount = commissionIncluded ? (amount - commission) : amount;
        const outNote = commissionIncluded
          ? `تحويل ${dirLabel} - ${transfer_type} (عمولة ${commission} مخصومة من المبلغ)`
          : `تحويل ${dirLabel} - ${transfer_type}`;
        moveWallet(from_wallet_id, -outAmount, 'out', `transfer_${tid}`, outNote, fromW.name);
        if (!isDeferred && toW) moveWallet(to_wallet_id, amount, 'in', `transfer_${tid}`, `تحويل ${dirLabel} - ${transfer_type}`, toW.name);
        if (commission > 0 && !commissionIncluded && !isDeferred && cashW) moveWallet(cashW.id, commission, 'in', `commission_${tid}`, `عمولة ${transfer_type}`, cashW.name);
        return tid;
      });
      return { ok: true, transfer_id: transferId, transfer_amount: amount, commission, direction, transfer_type, commission_included: commissionIncluded };
    } catch (error) {
      // backstop: لو الفهرس الفريد رفض التكرار (سباق نادر)، رجّع التحويل الموجود
      if (idemKey && /UNIQUE/i.test((error && error.message) || '')) {
        const existing = db.prepare(`SELECT * FROM money_transfers WHERE idempotency_key = ?`).get(idemKey);
        if (existing) {
          return {
            ok: true, transfer_id: existing.id, transfer_amount: existing.transfer_amount,
            commission: existing.commission, direction: existing.direction, transfer_type: existing.transfer_type, duplicate: true,
          };
        }
      }
      throw this._wrap(error, 'فشل تسجيل التحويل');
    }
  }

  // ══════════════════════════════════════════════════════════════════
  // POST /money-transfer — db.js:27995 · تحويل أموال على محافظ الخزنة
  // صف `money_transfers` (`independent = 0`) + خروج/دخول/عمولة في
  // `cash_ledger`. الآجل لعميل: خروج فقط والعمولة على دين العميل.
  // فروق مقصودة: مال ضخم مرفوض، وعميل فرع آخر «غير موجود».
  // ══════════════════════════════════════════════════════════════════
  moneyTransfer(p = {}) {
    const db = this.conn;
    const dp = this._dp();
    try {
      const {
        transfer_type, direction = 'deposit', transfer_amount,
        commission: commissionOverride, from_wallet_id, to_wallet_id,
        customer_name, customer_phone, notes, user_id, username,
        client_id: clientIdParam,
      } = p || {};
      const isTransferToClient = !!clientIdParam && clientIdParam !== '';
      const clientId = isTransferToClient
        ? posInt(clientIdParam, 'معرف العميل غير صحيح', 'client_id') : null;
      if (isTransferToClient) {
        const client = db.prepare(
          `SELECT id FROM clients WHERE id = ? AND is_active = 1 AND ${this._own('')}`
        ).get(clientId);
        if (!client) throw this._fail('العميل غير موجود أو غير نشط', 404);
      }
      if (!transfer_type) throw this._fail('نوع التحويل مطلوب');
      if (!isValidMoney(transfer_amount, { positive: true })) {
        throw this._fail('مبلغ التحويل يجب أن يكون أكبر من صفر');
      }
      const amount = Number(transfer_amount);
      if (!['deposit', 'withdraw'].includes(direction)) {
        throw this._fail('اتجاه التحويل غير صحيح');
      }
      if (!from_wallet_id) throw this._fail('يجب تحديد المحفظة المصدر');
      if (!isTransferToClient && (!to_wallet_id
        || Number(from_wallet_id) === Number(to_wallet_id))) {
        if (!to_wallet_id) throw this._fail('يجب تحديد المحفظة الوجهة');
        throw this._fail('لا يمكن التحويل لنفس المحفظة');
      }

      let commission = commissionOverride;
      let commissionRate = null;
      if (commission === undefined || commission === null) {
        const rate = Number(readSetting(`transferCommissionRate_${transfer_type}`, db) || 10);
        const calcType = readSetting('transferCommissionType', db) || 'per_1000';
        commissionRate = rate;
        if (calcType === 'per_1000') commission = Math.ceil(amount / 1000) * rate;
        else if (calcType === 'percentage') commission = roundMoney(amount * rate / 100, dp);
        else commission = rate;
      } else {
        commission = Number(commission);
      }
      if (!isValidMoney(commission)) {
        throw this._fail(commission < 0
          ? 'العمولة لا يمكن أن تكون سالبة' : 'قيمة العمولة غير صحيحة');
      }

      const fromWallet = db.prepare(
        `SELECT * FROM payment_wallets WHERE ${this._own('')} AND id = ?`
      ).get(from_wallet_id);
      if (!fromWallet) throw this._fail('المحفظة المصدر غير موجودة');
      let toWallet = null;
      if (!isTransferToClient && to_wallet_id) {
        toWallet = db.prepare(
          `SELECT * FROM payment_wallets WHERE ${this._own('')} AND id = ?`
        ).get(to_wallet_id);
        if (!toWallet) throw this._fail('المحفظة الوجهة غير موجودة');
      }

      const transferId = withTransaction(db, () => {
        const result = db.prepare(`
          INSERT INTO money_transfers (
            transfer_type, direction, transfer_amount, commission, commission_rate,
            customer_name, customer_phone, from_wallet_id, to_wallet_id,
            notes, user_id, username, client_id
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
          transfer_type, direction, amount, commission, commissionRate,
          customer_name || null, customer_phone || null,
          from_wallet_id, isTransferToClient ? null : to_wallet_id,
          notes || null, user_id || null, username || null, clientId
        );
        const tid = Number(result.lastInsertRowid);
        const transferLabel = isTransferToClient
          ? 'تحويل آجل لعميل' : (direction === 'deposit' ? 'إيداع' : 'سحب');

        db.prepare(`
          INSERT INTO cash_ledger (kind, amount, ref, note, wallet_type, wallet_id, user_id, username)
          VALUES ('out', ?, ?, ?, ?, ?, ?, ?)
        `).run(
          amount, `money_transfer_out_${tid}`,
          isTransferToClient
            ? `تحويل آجل - ${transfer_type} - ${amount} ج.م`
            : `تحويل ${transferLabel} - ${transfer_type} - ${amount} ج.م`,
          fromWallet.type, from_wallet_id, user_id || null, username || null
        );
        if (!isTransferToClient && toWallet) {
          db.prepare(`
            INSERT INTO cash_ledger (kind, amount, ref, note, wallet_type, wallet_id, user_id, username)
            VALUES ('in', ?, ?, ?, ?, ?, ?, ?)
          `).run(
            amount, `money_transfer_in_${tid}`,
            `تحويل ${transferLabel} - ${transfer_type} - ${amount} ج.م`,
            toWallet.type, to_wallet_id, user_id || null, username || null
          );
        }
        if (commission > 0 && !isTransferToClient) {
          const cashWallet = db.prepare(
            `SELECT * FROM payment_wallets WHERE ${this._own('')} AND type = 'cash' AND is_default = 1`
          ).get();
          db.prepare(`
            INSERT INTO cash_ledger (kind, amount, ref, note, wallet_type, wallet_id, user_id, username)
            VALUES ('in', ?, ?, ?, 'cash', ?, ?, ?)
          `).run(
            commission, `money_transfer_commission_${tid}`,
            `عمولة تحويل ${transfer_type} - ${amount} ج.م`,
            cashWallet ? cashWallet.id : null, user_id || null, username || null
          );
        }
        return tid;
      });

      return {
        ok: true, transfer_id: transferId, transfer_amount: amount,
        commission, direction, transfer_type,
      };
    } catch (error) {
      throw this._wrap(error, 'فشل تسجيل التحويل');
    }
  }

  // ══════════════════════════════════════════════════════════════════
  // POST /transfer-delete — db.js:28526 · إلغاء/عكس تحويل مستقل
  // ══════════════════════════════════════════════════════════════════
  remove(p = {}, actor = {}) {
    const db = this.conn;
    try {
      const id = posInt(p.id != null ? p.id : p.transfer_id, 'معرف التحويل غير صحيح', 'id');
      const reason = (typeof p.reason === 'string' && p.reason.trim()) ? p.reason.trim() : null;
      const user_id = p.user_id || null, username = p.username || null;

      const t = db.prepare(`SELECT * FROM money_transfers WHERE id = ? AND independent = 1`).get(id);
      if (!t) throw this._fail('التحويل غير موجود', 404);
      if (t.voided_at) throw this._fail('التحويل ملغي بالفعل');
      // 🔒 يومية مقفولة (Migration 200): الإلغاء للأدمن بس
      const lockedBy = transferClosings.lockingClosing(db, t);
      if (lockedBy) {
        const role = actor && actor.role;
        if (role !== 'admin' && role !== 'super_admin') {
          throw this._fail(`التحويل ده في يومية مقفولة (تقفيلة #${lockedBy.id} — ${lockedBy.closed_at}). إلغاؤه للمدير بس`, 403);
        }
      }

      // 🔒 تحويل آجل والعميل سدّد منه: لازم السداد يتعكس الأول (حتى للمدير)
      const repaidBlock = transferDeferredRepay.repaidBlockingTransferVoid(db, t);
      if (repaidBlock) {
        throw this._fail(`العميل سدّد ${repaidBlock.repaid} من تحويلاته الآجلة — اعكس السداد الأول من «سداد آجل» في صفحة التحويلات وبعدين الغي التحويل`);
      }

      const moves = db.prepare(`SELECT * FROM transfer_wallet_movements WHERE ref IN (?, ?)`)
        .all(`transfer_${id}`, `commission_${id}`);

      const reverseMove = (wid, delta, kind, label) => {
        const upd = db.prepare(`UPDATE transfer_wallets SET balance = ROUND(balance + ?, ?), updated_at = datetime('now','localtime') WHERE id = ? AND balance + ? >= 0`).run(delta, moneyDp(db), wid, delta);
        if (upd.changes === 0) throw new Error(`الرصيد غير كافٍ في «${label || ('محفظة #' + wid)}» لعكس التحويل`);
        const after = db.prepare(`SELECT balance FROM transfer_wallets WHERE id = ?`).get(wid).balance;
        db.prepare(`INSERT INTO transfer_wallet_movements (wallet_id, kind, amount, balance_after, ref, note, user_id, username) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
          .run(wid, kind, Math.abs(delta), after, `void_transfer_${id}`, `عكس إلغاء تحويل #${id}`, user_id, username);
      };

      withTransaction(db, () => {
        for (const m of moves) {
          const w = db.prepare(`SELECT name FROM transfer_wallets WHERE id = ?`).get(m.wallet_id);
          const label = w ? w.name : null;
          if (m.kind === 'out') reverseMove(m.wallet_id, +m.amount, 'in', label);
          else reverseMove(m.wallet_id, -m.amount, 'out', label);
        }
        db.prepare(`UPDATE money_transfers SET voided_at = datetime('now','localtime'), voided_by = ?, void_reason = ?, voided_client_id = client_id, client_id = NULL WHERE id = ?`)
          .run(username, reason, id);
      });
      return { ok: true, voided: true, id };
    } catch (error) {
      throw this._wrap(error, 'فشل إلغاء التحويل');
    }
  }

  // ══════════════════════════════════════════════════════════════════
  // POST /transfer-wallet-delete — db.js:28590 · حذف محفظة
  // ══════════════════════════════════════════════════════════════════
  walletDelete(p = {}) {
    const db = this.conn;
    try {
      const id = posInt(p.id != null ? p.id : p.wallet_id, 'معرف المحفظة غير صحيح', 'id');
      const w = db.prepare(`SELECT * FROM transfer_wallets WHERE id = ?`).get(id);
      if (!w) throw this._fail('المحفظة غير موجودة', 404);
      if (w.type === 'cash') {
        throw this._fail('محفظة الكاش أساسية لقسم التحويلات — كل عملية بيقابلها حركة كاش، فمش ممكن حذفها', 400);
      }
      if (Math.abs(Number(w.balance) || 0) > 0.001) {
        throw this._fail(`لا يمكن حذف محفظة بها رصيد (${fmt2(w.balance)}). رحّل الرصيد أو صفّره أولاً.`);
      }
      const movs = db.prepare(`SELECT COUNT(*) c FROM transfer_wallet_movements WHERE wallet_id = ?`).get(id).c || 0;
      const refd = db.prepare(`SELECT COUNT(*) c FROM money_transfers WHERE from_wallet_id = ? OR to_wallet_id = ?`).get(id, id).c || 0;
      if (movs > 0 || refd > 0) {
        db.prepare(`UPDATE transfer_wallets SET is_active = 0, updated_at = datetime('now','localtime') WHERE id = ?`).run(id);
        return { ok: true, deactivated: true, id };
      }
      deleteWithTombstones(db, 'transfer_wallets', 'id = ?', id);
      return { ok: true, deleted: true, id };
    } catch (error) {
      throw this._wrap(error, 'فشل حذف المحفظة');
    }
  }

  // ══════════════════════════════════════════════════════════════════
  // GET /transfers-list — db.js:28625 · سجل تحويلات القسم المستقل
  // ══════════════════════════════════════════════════════════════════
  list(url) {
    const db = this.conn;
    try {
      const from = url.searchParams.get('from'), to = url.searchParams.get('to');
      const type = url.searchParams.get('type'), dir = url.searchParams.get('direction');
      const search = (url.searchParams.get('q') || '').trim();
      const lim = Math.min(Math.max(parseInt(url.searchParams.get('limit') || '500', 10) || 500, 1), 2000);
      const offset = Math.max(parseInt(url.searchParams.get('offset') || '0', 10) || 0, 0);

      const joins = `
        FROM money_transfers mt
        LEFT JOIN transfer_wallets fw ON fw.id = mt.from_wallet_id
        LEFT JOIN transfer_wallets tw ON tw.id = mt.to_wallet_id
        LEFT JOIN clients c ON c.id = mt.client_id`;

      let where = ` WHERE ${this._scope('mt', url)} AND mt.independent = 1 AND mt.voided_at IS NULL`;
      const args = [];
      if (from) { where += ` AND mt.created_at >= ?`; args.push(from.length <= 10 ? from + ' 00:00:00' : from); }
      if (to) { where += ` AND mt.created_at <= ?`; args.push(to.length <= 10 ? to + ' 23:59:59' : to); }
      if (type) { where += ` AND mt.transfer_type = ?`; args.push(type); }
      if (dir) { where += ` AND mt.direction = ?`; args.push(dir); }
      if (search) {
        const like = '%' + search + '%';
        where += ` AND (
          mt.customer_name LIKE ? OR mt.customer_phone LIKE ? OR mt.notes LIKE ? OR mt.username LIKE ?
          OR c.name LIKE ?
          OR EXISTS (SELECT 1 FROM wallet_sms_transfers s
                      WHERE s.matched_transfer_id = mt.id AND s.reference_id LIKE ?)
        )`;
        args.push(like, like, like, like, like, like);
      }

      const rows = db.prepare(`
        SELECT mt.*, fw.name AS from_wallet_name, tw.name AS to_wallet_name, c.name AS client_name,
          (SELECT s.reference_id FROM wallet_sms_transfers s WHERE s.matched_transfer_id = mt.id AND s.reference_id IS NOT NULL ORDER BY s.id LIMIT 1) AS sms_reference,
          (SELECT COUNT(*) FROM wallet_sms_transfers s WHERE s.matched_transfer_id = mt.id) AS sms_count
        ${joins} ${where}
        ORDER BY mt.created_at DESC, mt.id DESC LIMIT ? OFFSET ?`).all(...args, lim, offset);

      const totals = db.prepare(`
        SELECT COUNT(*) AS count,
               COALESCE(SUM(mt.commission),0) AS commission,
               COALESCE(SUM(CASE WHEN mt.direction='deposit'  THEN mt.transfer_amount ELSE 0 END),0) AS deposits,
               COALESCE(SUM(CASE WHEN mt.direction='withdraw' THEN mt.transfer_amount ELSE 0 END),0) AS withdrawals
        ${joins} ${where}`).get(...args);

      return {
        ok: true, transfers: rows, totals,
        total: totals.count, offset, limit: lim,
        has_more: offset + rows.length < totals.count,
      };
    } catch (error) {
      throw this._wrap(error, 'فشل جلب سجل التحويلات');
    }
  }

  // ══════════════════════════════════════════════════════════════════
  // GET /transfer-breakdown — db.js:28696 · «الرقم ده جه منين»
  // ══════════════════════════════════════════════════════════════════
  breakdown(url) {
    const db = this.conn;
    try {
      const kind = url.searchParams.get('kind') || 'commission';
      if (kind === 'balance') {
        const rows = db.prepare(`
          SELECT id, name, type, balance, limit_monthly, is_active
          FROM transfer_wallets WHERE ${this._scope('', url)} AND is_active = 1 ORDER BY sort_order, id`).all();
        return {
          ok: true, kind, group_by: 'wallet', rows,
          total: rows.reduce((s, w) => s + (Number(w.balance) || 0), 0),
        };
      }

      const from = url.searchParams.get('from') || new Date().toLocaleDateString('en-CA');
      const to = url.searchParams.get('to') || from;

      let where = ` WHERE ${this._scope('mt', url)} AND mt.independent = 1 AND mt.voided_at IS NULL
                      AND mt.created_at >= ? AND mt.created_at <= ?`;
      const args = [from + ' 00:00:00', to + ' 23:59:59'];
      if (kind === 'deposits') where += ` AND mt.direction = 'deposit'`;
      else if (kind === 'withdrawals') where += ` AND mt.direction = 'withdraw'`;

      const rows = db.prepare(`
        SELECT mt.id, mt.created_at, mt.transfer_type, mt.direction, mt.transfer_amount, mt.commission,
               mt.customer_name, mt.customer_phone, mt.username, mt.client_id,
               fw.name AS from_wallet_name, tw.name AS to_wallet_name, c.name AS client_name
        FROM money_transfers mt
        LEFT JOIN transfer_wallets fw ON fw.id = mt.from_wallet_id
        LEFT JOIN transfer_wallets tw ON tw.id = mt.to_wallet_id
        LEFT JOIN clients c ON c.id = mt.client_id
        ${where}
        ORDER BY mt.created_at DESC, mt.id DESC`).all(...args);

      const groupSum = (keyFn) => {
        const m = new Map();
        rows.forEach((r) => {
          const k = keyFn(r) || '—';
          const g = m.get(k) || { key: k, count: 0, amount: 0, commission: 0 };
          g.count++; g.amount += Number(r.transfer_amount) || 0; g.commission += Number(r.commission) || 0;
          m.set(k, g);
        });
        const field = kind === 'commission' ? 'commission' : 'amount';
        return [...m.values()].sort((a, b) => b[field] - a[field]);
      };

      return {
        ok: true, kind, from, to, count: rows.length,
        total: rows.reduce((s, r) => s + (Number(kind === 'commission' ? r.commission : r.transfer_amount) || 0), 0),
        by_service: groupSum((r) => r.transfer_type),
        by_user: groupSum((r) => r.username),
        by_direction: groupSum((r) => r.direction),
        rows,
      };
    } catch (error) {
      throw this._wrap(error, 'فشل جلب تفاصيل الرقم');
    }
  }

  // ══════════════════════════════════════════════════════════════════
  // GET /transfers-report — db.js:28806 · ملخص يومي/فترة (المستقل فقط)
  // ══════════════════════════════════════════════════════════════════
  report(url) {
    const db = this.conn;
    try {
      const from = url.searchParams.get('from');
      const to = url.searchParams.get('to');
      let q = `SELECT COUNT(*) count, COALESCE(SUM(transfer_amount),0) total_amount,
               COALESCE(SUM(commission),0) total_commission,
               COALESCE(SUM(CASE WHEN direction='deposit' THEN transfer_amount ELSE 0 END),0) deposits,
               COALESCE(SUM(CASE WHEN direction='withdraw' THEN transfer_amount ELSE 0 END),0) withdraws
               FROM money_transfers
               WHERE ${this._scope('', url)} AND independent = 1 AND voided_at IS NULL`;
      const args = [];
      if (from) { q += ' AND created_at >= ?'; args.push(from.length <= 10 ? from + ' 00:00:00' : from); }
      if (to) { q += ' AND created_at <= ?'; args.push(to.length <= 10 ? to + ' 23:59:59' : to); }
      return { ok: true, ...db.prepare(q).get(...args) };
    } catch (error) {
      throw this._wrap(error, 'فشل جلب تقرير التحويلات');
    }
  }

  // ══════════════════════════════════════════════════════════════════
  // يومية التحويلات + التقفيل — db.js:28795-28865 · db/transfer-closings.js
  // ══════════════════════════════════════════════════════════════════
  dailyReport(url) {
    const db = this.conn;
    try {
      return transferClosings.report(db, this._branch(), {
        date: url.searchParams.get('date') || null,
        from: url.searchParams.get('from') || null,
        to: url.searchParams.get('to') || null,
        closing_id: url.searchParams.get('closing_id') || null,
        viewBranch: this._branch(),
      });
    } catch (error) {
      throw this._wrapTc(error, 'فشل جلب يومية التحويلات');
    }
  }

  closingPreview() {
    const db = this.conn;
    try {
      this._ensureSafeDefaults();
      const r = transferClosings.report(db, this._branch(), {});
      const cashLine = r.wallets.find((l) => l.is_main_cash) || null;
      const safeWallets = db.prepare(`SELECT id, name, type, is_default FROM payment_wallets WHERE ${this._own('')} AND is_active = 1 ORDER BY (type = 'cash') DESC, is_default DESC, id`).all();
      const defSafe = safeWallets.find((w) => w.type === 'cash' && w.is_default) || safeWallets.find((w) => w.type === 'cash') || null;
      return Object.assign(r, {
        sweep_default: cashLine ? Math.max(0, cashLine.closing_balance) : 0,
        sweep_max: cashLine ? Math.max(0, cashLine.closing_balance) : 0,
        safe_wallets: safeWallets,
        default_safe_wallet_id: defSafe ? defSafe.id : null,
      });
    } catch (error) {
      throw this._wrapTc(error, 'فشل جلب معاينة التقفيل');
    }
  }

  closeShift(p = {}, actor = {}) {
    const db = this.conn;
    try {
      this._ensureSafeDefaults();
      const r = transferClosings.closeShift(db, this._branch(), p, {
        username: (actor && actor.username) || p.username || null,
        userId: actor ? actor.userId : null,
      });
      if (!r.duplicate) {
        this._audit('TRANSFER_SHIFT_CLOSED', { id: r.closing.id, sweep: r.closing.sweep_amount, diff: r.closing.diff_total }, actor ? actor.userId : null);
      }
      return r;
    } catch (error) {
      throw this._wrapTc(error, 'فشل تقفيل يومية التحويلات');
    }
  }

  closings(url) {
    const db = this.conn;
    try {
      return transferClosings.listClosings(db, this._scope('', url), {
        from: url.searchParams.get('from'), to: url.searchParams.get('to'),
        limit: url.searchParams.get('limit'), offset: url.searchParams.get('offset'),
      });
    } catch (error) {
      throw this._wrapTc(error, 'فشل جلب التقفيلات');
    }
  }

  closing(url) {
    const db = this.conn;
    try {
      const id = posInt(url.searchParams.get('id'), 'رقم التقفيلة غير صحيح', 'id');
      const c = db.prepare(`SELECT branch_id FROM transfer_shift_closings WHERE id = ? AND ${this._scope('', url)}`).get(id);
      if (!c) throw this._fail('التقفيلة غير موجودة', 404);
      return transferClosings.closingDetail(db, id);
    } catch (error) {
      throw this._wrapTc(error, 'فشل جلب التقفيلة');
    }
  }

  // ══════════════════════════════════════════════════════════════════
  // 💸 سداد التحويلات الآجلة — db.js:28869-28905
  // ══════════════════════════════════════════════════════════════════
  deferredDebtors(url) {
    const db = this.conn;
    try {
      const cid = url.searchParams.get('client_id');
      return transferDeferredRepay.listDebtors(db, this._branch(), clientBalanceSQL, {
        client_id: cid ? posInt(cid, 'معرف العميل غير صحيح', 'client_id') : null,
        all: url.searchParams.get('all') === '1',
      });
    } catch (error) {
      throw this._wrapTc(error, 'فشل جلب عملاء التحويلات الآجلة');
    }
  }

  deferredRepay(p = {}, actor = {}) {
    const db = this.conn;
    try {
      if (typeof p.notes === 'string') p.notes = sanitizeNotes(p.notes, 300);
      const r = transferDeferredRepay.repay(db, this._branch(), clientBalanceSQL, p, {
        username: (actor && actor.username) || null, userId: actor ? actor.userId : null,
      });
      if (!r.duplicate) {
        this._audit('TRANSFER_DEFERRED_REPAY', { repay_id: r.repay_id, client_id: r.client_id, amount: r.amount, wallet_id: r.wallet_id }, actor ? actor.userId : null);
      }
      return r;
    } catch (error) {
      throw this._wrapTc(error, 'فشل تسجيل سداد التحويل الآجل');
    }
  }

  deferredRepayVoid(p = {}, actor = {}) {
    const db = this.conn;
    try {
      if (typeof p.reason === 'string') p.reason = sanitizeNotes(p.reason, 300);
      const r = transferDeferredRepay.voidRepay(db, this._branch(), clientBalanceSQL, p, {
        username: (actor && actor.username) || null, userId: actor ? actor.userId : null, role: actor ? actor.role : null,
      });
      this._audit('TRANSFER_DEFERRED_REPAY_VOID', { repay_id: r.repay_id, client_id: r.client_id, reason: p.reason || null }, actor ? actor.userId : null);
      return r;
    } catch (error) {
      throw this._wrapTc(error, 'فشل عكس سداد التحويل الآجل');
    }
  }

  // ══════════════════════════════════════════════════════════════════
  // 💬 wallet-sms-list / resolve — db.js:29580 · 29648
  // ══════════════════════════════════════════════════════════════════
  smsList(url) {
    const db = this.conn;
    try {
      const status = url.searchParams.get('status') || 'pending';
      const rows = db.prepare(
        `SELECT * FROM wallet_sms_transfers WHERE ${this._scope('', url)} AND status = ? ORDER BY datetime(received_at) DESC, id DESC LIMIT 300`
      ).all(status);

      const wallets = db.prepare(`SELECT id, name, type FROM transfer_wallets WHERE ${this._scope('', url)} AND is_active = 1`).all();
      const matchWallet = (provider) => {
        const hints = WALLET_SMS_PROVIDER_HINTS[provider] || [];
        for (const w of wallets) {
          const n = (w.name || '').toLowerCase();
          if (hints.some((h) => n.includes(String(h).toLowerCase()))) return w;
        }
        return null;
      };

      const suggestStmt = db.prepare(`
        SELECT mt.id, mt.transfer_amount, mt.direction, mt.transfer_type, mt.created_at,
               fw.name AS from_wallet_name, tw.name AS to_wallet_name
        FROM money_transfers mt
        LEFT JOIN transfer_wallets fw ON fw.id = mt.from_wallet_id
        LEFT JOIN transfer_wallets tw ON tw.id = mt.to_wallet_id
        WHERE ${this._scope('mt', url)} AND mt.independent = 1 AND mt.voided_at IS NULL
          AND ABS(mt.transfer_amount - ?) < 0.01
          AND datetime(mt.created_at) BETWEEN datetime(?, '-15 minutes') AND datetime(?, '+15 minutes')
        ORDER BY ABS(strftime('%s', mt.created_at) - strftime('%s', ?)) ASC
        LIMIT 1
      `);

      const enriched = rows.map((r) => {
        const wallet = matchWallet(r.provider);
        let suggestion = null, confidence = 0;
        if (r.amount != null && r.received_at) {
          try {
            const cand = suggestStmt.get(r.amount, r.received_at, r.received_at, r.received_at);
            if (cand) {
              confidence = 0.6;
              const dirMatch = (r.direction === 'in' && cand.direction === 'deposit')
                || (r.direction === 'out' && cand.direction === 'withdraw');
              if (dirMatch) confidence += 0.2;
              const dt = Math.abs((new Date(cand.created_at) - new Date(r.received_at)) / 60000);
              confidence += Math.max(0, 0.2 * (1 - dt / 15));
              suggestion = cand;
            }
          } catch (_) { /* اقتراح المطابقة كماليات */ }
        }
        return { ...r, matched_wallet: wallet, suggestion, suggested_confidence: Math.round(confidence * 100) };
      });

      const counts = db.prepare(`SELECT status, COUNT(*) c FROM wallet_sms_transfers WHERE ${this._scope('', url)} GROUP BY status`).all();
      return { ok: true, rows: enriched, wallets, counts };
    } catch (error) {
      throw this._wrap(error, 'فشل جلب رسائل المحافظ');
    }
  }

  smsResolve(p = {}, actor = {}) {
    const db = this.conn;
    const dp = this._dp();
    try {
      const id = posInt(p.id, 'معرف الرسالة غير صحيح', 'id');
      const action = p.action;
      const reviewer = actor && actor.username ? actor.username : null;

      const smsRow = db.prepare(`SELECT * FROM wallet_sms_transfers WHERE id = ?`).get(id);
      if (!smsRow) throw this._fail('الرسالة غير موجودة', 404);
      if (smsRow.status !== 'pending') throw this._fail('الرسالة تمت مراجعتها بالفعل');

      if (action === 'ignore') {
        db.prepare(`UPDATE wallet_sms_transfers SET status='ignored', reviewed_by=?, reviewed_at=datetime('now','localtime') WHERE id=?`)
          .run(reviewer, id);
        return { ok: true, ignored: true };
      }

      if (action === 'link') {
        const transferId = posInt(p.transfer_id, 'معرف التحويل غير صحيح', 'transfer_id');
        const t = db.prepare(`SELECT id FROM money_transfers WHERE id = ? AND independent = 1`).get(transferId);
        if (!t) throw this._fail('التحويل غير موجود', 404);
        db.prepare(`UPDATE wallet_sms_transfers SET status='linked', matched_transfer_id=?, match_confidence=?, reviewed_by=?, reviewed_at=datetime('now','localtime') WHERE id=?`)
          .run(transferId, p.confidence != null ? Number(p.confidence) : null, reviewer, id);
        return { ok: true, linked: true, transfer_id: transferId };
      }

      if (action === 'create') {
        const amount = smsRow.amount != null ? Number(smsRow.amount) : Number(p.transfer_amount);
        if (!amount || amount <= 0) throw this._fail('المبلغ غير صالح — عدّله يدوياً');
        const direction = p.direction || (smsRow.direction === 'in' ? 'deposit' : 'withdraw');
        const transfer_type = p.transfer_type || smsRow.provider || 'vodafone_cash';
        const from_wallet_id = posInt(p.from_wallet_id, 'المحفظة المصدر مطلوبة', 'from_wallet_id');
        const to_wallet_id = p.to_wallet_id ? posInt(p.to_wallet_id, 'المحفظة الوجهة غير صحيحة', 'to_wallet_id') : null;
        if (!to_wallet_id || from_wallet_id === to_wallet_id) throw this._fail('يجب تحديد محفظتين مختلفتين');

        let commission = p.commission;
        let commissionRate = null;
        if (commission === undefined || commission === null) {
          const rateSetting = readSetting(`transferCommissionRate_${transfer_type}`, db);
          const typeSetting = readSetting('transferCommissionType', db);
          const rate = Number(rateSetting || 10);
          const calcType = typeSetting || 'per_1000';
          commissionRate = rate;
          if (calcType === 'per_1000') commission = Math.ceil(amount / 1000) * rate;
          else if (calcType === 'percentage') commission = roundMoney(amount * rate / 100, dp);
          else commission = rate;
        } else commission = Number(commission);

        const fromW = db.prepare(`SELECT * FROM transfer_wallets WHERE id = ?`).get(from_wallet_id);
        const toW = db.prepare(`SELECT * FROM transfer_wallets WHERE id = ?`).get(to_wallet_id);
        if (!fromW) throw this._fail('المحفظة المصدر غير موجودة');
        if (!toW) throw this._fail('المحفظة الوجهة غير موجودة');
        const cashW = db.prepare(`SELECT * FROM transfer_wallets WHERE type='cash' AND is_active=1 ORDER BY is_default DESC, id LIMIT 1`).get();
        const dirLabel = direction === 'deposit' ? 'إيداع' : 'سحب';

        const transferId = withTransaction(db, () => {
          const result = db.prepare(`
            INSERT INTO money_transfers (transfer_type, direction, transfer_amount, commission, commission_rate,
              customer_name, customer_phone, from_wallet_id, to_wallet_id, notes, username, independent)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)
          `).run(transfer_type, direction, amount, commission, commissionRate,
            p.customer_name || null, smsRow.counterparty || null, from_wallet_id, to_wallet_id,
            `من رسالة محفظة (SMS #${id})`, reviewer);
          const tid = Number(result.lastInsertRowid);
          const moveWallet = (wid, delta, kind, ref, note, label) => {
            const upd = db.prepare(`UPDATE transfer_wallets SET balance = ROUND(balance + ?, ?), updated_at = datetime('now','localtime') WHERE id = ? AND balance + ? >= 0`).run(delta, moneyDp(db), wid, delta);
            if (upd.changes === 0) throw new Error(`الرصيد غير كافٍ في «${label}»`);
            const after = db.prepare(`SELECT balance FROM transfer_wallets WHERE id = ?`).get(wid).balance;
            db.prepare(`INSERT INTO transfer_wallet_movements (wallet_id, kind, amount, balance_after, ref, note, username) VALUES (?, ?, ?, ?, ?, ?, ?)`)
              .run(wid, kind, Math.abs(delta), after, ref, note, reviewer);
          };
          moveWallet(from_wallet_id, -amount, 'out', `transfer_${tid}`, `تحويل ${dirLabel} - ${transfer_type}`, fromW.name);
          moveWallet(to_wallet_id, amount, 'in', `transfer_${tid}`, `تحويل ${dirLabel} - ${transfer_type}`, toW.name);
          if (commission > 0 && cashW) moveWallet(cashW.id, commission, 'in', `commission_${tid}`, `عمولة ${transfer_type}`, cashW.name);
          db.prepare(`UPDATE wallet_sms_transfers SET status='created', matched_transfer_id=?, reviewed_by=?, reviewed_at=datetime('now','localtime') WHERE id=?`)
            .run(tid, reviewer, id);
          return tid;
        });
        return { ok: true, created: true, transfer_id: transferId, commission };
      }

      throw this._fail('إجراء غير معروف: ' + action);
    } catch (error) {
      throw this._wrap(error, 'فشل حسم رسالة المحفظة');
    }
  }

  // ══════════════════════════════════════════════════════════════════
  // GET /wallet-transactions — db.js:18385 · سجل معاملات محفظة معينة
  // ══════════════════════════════════════════════════════════════════
  walletTransactions(url) {
    const db = this.conn;
    try {
      const q = Object.fromEntries(url.searchParams.entries());
      const walletType = q.wallet || q.wallet_type || 'cash';
      const walletId = q.wallet_id ? posInt(q.wallet_id, 'invalid_wallet_id', 'wallet_id') : null;

      let transactions;
      if (walletId) {
        transactions = db.prepare(`
          SELECT
            id, type, sub_type, amount, category, description, wallet_type, wallet_id,
            target_wallet, target_wallet_id, created_at
          FROM safe_transactions
          WHERE deleted_at IS NULL AND ${this._scope('', url)} AND (
            wallet_id = ?
            OR (wallet_id IS NULL AND wallet_type = ?)
            OR (type = 'transfer' AND target_wallet = ?)
          )
          ORDER BY created_at DESC
          LIMIT 100
        `).all(walletId, walletType, walletType);
      } else {
        transactions = db.prepare(`
          SELECT
            id, type, sub_type, amount, category, description, wallet_type, wallet_id,
            target_wallet, target_wallet_id, created_at
          FROM safe_transactions
          WHERE deleted_at IS NULL AND ${this._scope('', url)} AND (
            wallet_type = ?
            OR (wallet_type IS NULL AND ? = 'cash')
            OR (type = 'transfer' AND target_wallet = ?)
          )
          ORDER BY created_at DESC
          LIMIT 100
        `).all(walletType, walletType, walletType);
      }

      const processedTransactions = transactions.map((t) => {
        if (t.type === 'transfer' && t.target_wallet === walletType && t.wallet_type !== walletType) {
          return { ...t, type: 'transfer_in' };
        }
        if (t.type === 'transfer' && t.wallet_type === walletType) {
          return { ...t, type: 'transfer_out' };
        }
        return t;
      });

      return { transactions: processedTransactions };
    } catch (error) {
      throw this._wrap(error, 'فشل جلب معاملات المحفظة');
    }
  }
}

module.exports = { TransfersBackend };
