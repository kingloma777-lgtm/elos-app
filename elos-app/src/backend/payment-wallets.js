'use strict';

/**
 * 💳 إدارة المحافظ والحسابات البنكية — مسارات CRUD لا حساب الأرصدة.
 *
 * المرجع: `D:\elos-full\db.js` — 41253 · 41314 · 41376 · 41402 · 41449 ·
 * 41497 · 41525 · 41597 · 41643 · 41669 · 41718.
 *
 * ⚠️ ليس `src/backend/wallets.js`: ذاك منقول `db/wallet-guard.js` ويحرس
 *    الدرج ويحسب أرصدته. هذا يُنشئ المحافظ ويعدّلها ويحذفها. الفصل مقصود —
 *    الأول حارس لا يكتب، والثاني كتابة إدارية بلا حساب.
 *
 * ═══ لماذا هذه الشريحة خطرة رغم أنها «إدارة» ═══
 * المحفظة ليست تسمية: هي **مفتاح تجميع المال**. `safeWalletBalances` تجمع
 * الحركات على `wallet_id`، والصفوف القديمة بلا معرّف تُنسب إلى **الافتراضية من
 * نوعها**. لذلك:
 *
 *   • **محفظة كاش واحدة فقط** (41336). محفظتان نقديتان تعنيان أن «رصيد الكاش»
 *     في الشاشة يتوزّع على اثنتين ولا واحدة منهما تساوي ما في الدرج.
 *   • **حذف الافتراضية ممنوع** (41470): الصفوف القديمة بلا `wallet_id` تُنسب
 *     إليها؛ حذفها يترك تلك الحركات بلا محفظة ⇒ مال يختفي من «مجموع المحافظ»
 *     ويبقى في «إجمالي الخزنة» — وهو الفرق الذي يبلّغ عنه
 *     `safe-reconciliation` كخطأ عالي.
 *   • **المستخدمة في أي حركة لا تُحذف بل تُعطَّل** (41478): الحذف الفعلي يترك
 *     `safe_transactions.wallet_id` يشير إلى العدم.
 *   • **فرع الجهاز وحده** في كل كتابة (`ownBranchOnly`): محافظ الفروع الأخرى
 *     موجودة هنا كنسخ مزامنة للقراءة، ومسّها يفجّر حارس الملكية ويُفشل الحفظ
 *     كله — ولو عدّى كان سيسرق «افتراضي» فرع آخر.
 *   • **كل تعيين افتراضي يفضّ الافتراضي السابق** في نفس النوع، وإلا صار للنوع
 *     افتراضيان والقاعدة التي تنسب الصفوف القديمة تختار واحدًا بلا معيار.
 */

const {
  ValidationError, NotFoundError, ForbiddenError,
} = require('./errors');
const { withTransaction } = require('./tx');
const {
  reqStr, sanitizeText, sanitizeNotes, sanitizeEnum, posInt,
} = require('./text');
const { currentBranchId } = require('./settings');
const { deleteWithTombstones } = require('./cloud-tombstones');

/** الأنواع الثلاثة — CHECK على الجدول نفسه (schema:780). */
const WALLET_TYPES = ['cash', 'mobile_wallet', 'bank'];

/** الافتراضيات التي تُزرع ذاتيًا — db.js:41266 · 41331. */
const DEFAULT_WALLETS = Object.freeze({
  cash: 'كاش سائل - افتراضي',
  mobile_wallet: 'محفظة إلكترونية - افتراضي',
  bank: 'حساب بنكي - افتراضي',
});

class PaymentWalletBackend {
  /** @param {{db: import('../db').AppDatabase}} opts */
  constructor({ db } = {}) {
    if (!db) throw new Error('قاعدة البيانات مطلوبة لشريحة المحافظ');
    this.app = db;
  }

  get conn() { return this.app.db; }

  _tx(fn) { return withTransaction(this.conn, fn); }

  _branch() { return currentBranchId(this.conn); }

  /** `ownBranchOnly(alias)` — db.js:381. */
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

  _admin(actor) {
    if (!actor || String(actor.role) !== 'admin') {
      throw new ForbiddenError('wallets', 'هذه العملية مخصصة للمديرين فقط');
    }
  }

  /**
   * زرع المحافظ الافتراضية الناقصة — db.js:41266 · 41331.
   *
   * 🔴 الفحص **بفرع الجهاز** لا بنطاق الرؤية ولا بلا فلتر: بلا فلتر يجد الفرع
   *    الجديد محفظة الفرع 1 (نسخة المزامنة) فيستنتج «موجودة» ويتخطّاها —
   *    والنتيجة صفحة خزينة بلا محافظ ونقطة بيع بلا محفظة تختارها.
   *    وبنطاق الرؤية، الإدارة الشايفة «الكل» لن تُنشئ محفظة فرعها هي.
   */
  ensureDefaults() {
    let created = 0;
    for (const [type, name] of Object.entries(DEFAULT_WALLETS)) {
      const exists = this.conn.prepare(
        `SELECT id FROM payment_wallets WHERE ${this._own('')} AND type = ? AND is_default = 1`
      ).get(type);
      if (exists) continue;
      this.conn.prepare(
        'INSERT INTO payment_wallets (name, type, is_default, is_active) VALUES (?, ?, 1, 1)'
      ).run(name, type);
      created += 1;
    }
    return created;
  }

  // ══════════════════════════════════════════════════════════════════
  // GET /payment-wallets — db.js:41253
  // ══════════════════════════════════════════════════════════════════
  /**
   * القائمة مع اسم البنك (LEFT JOIN) — الشاشة تعرض «البنك» لا `bank_id`.
   *
   * `type=mobile` مقبول كمرادف: واجهات كثيرة ترسله، والنوع الفعلي في الجدول
   * `mobile_wallet`؛ بلا التطبيع ترجع القائمة فارغة **بصمت** (41301).
   */
  listWallets(query = {}) {
    this.ensureDefaults();

    const raw = query.type ? String(query.type) : '';
    const type = raw === 'mobile' ? 'mobile_wallet' : raw;
    const activeOnly = String(query.active_only) === 'true';

    let sql = `
      SELECT pw.*, ba.bank_name, ba.account_name AS bank_account_name
      FROM payment_wallets pw
      LEFT JOIN bank_accounts ba ON pw.bank_id = ba.id
      WHERE ${this._own('pw')}`;
    const params = [];
    if (type) { sql += ' AND pw.type = ?'; params.push(type); }
    if (activeOnly) sql += ' AND pw.is_active = 1';
    sql += ' ORDER BY pw.type, pw.is_default DESC, pw.name';
    return this.conn.prepare(sql).all(...params);
  }

  // ══════════════════════════════════════════════════════════════════
  // POST /payment-wallets — db.js:41314
  // ══════════════════════════════════════════════════════════════════
  createWallet(payload = {}, actor = {}) {
    this._admin(actor);
    const p = payload;

    const name = reqStr(p.name, 'اسم المحفظة مطلوب');
    const type = sanitizeEnum(p.type, WALLET_TYPES, 'cash');
    const provider = p.provider ? sanitizeText(p.provider, 100) : null;
    const accountNumber = p.account_number ? sanitizeText(p.account_number, 100) : null;
    const bankId = p.bank_id ? posInt(p.bank_id, 'معرف الحساب البنكي غير صحيح') : null;
    const isActive = p.is_active !== undefined ? (p.is_active ? 1 : 0) : 1;
    const isDefault = p.is_default !== undefined ? (p.is_default ? 1 : 0) : 0;
    const notes = p.notes ? sanitizeNotes(p.notes) : null;

    // ⛔ محفظة كاش واحدة فقط — db.js:41336.
    if (type === 'cash') {
      const existing = this.conn.prepare(
        `SELECT id FROM payment_wallets WHERE ${this._own('')} AND type = 'cash'`
      ).get();
      if (existing) {
        throw new ValidationError(
          'wallets', 'type',
          'محفظة الكاش السائل موجودة بالفعل. لا يمكن إضافة أكثر من محفظة كاش.'
        );
      }
    }

    if (type === 'bank' && !bankId) {
      throw new ValidationError('wallets', 'bank_id', 'يجب تحديد حساب بنكي للمحفظة من نوع بنكي');
    }

    return this._tx(() => {
      if (isDefault) {
        this.conn.prepare(
          `UPDATE payment_wallets SET is_default = 0 WHERE type = ? AND ${this._own('')}`
        ).run(type);
      }
      const res = this.conn.prepare(`
        INSERT INTO payment_wallets (name, type, provider, account_number, bank_id, is_active, is_default, notes)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `).run(name, type, provider, accountNumber, bankId, isActive, isDefault, notes);

      const walletId = Number(res.lastInsertRowid);
      this._audit('PAYMENT_WALLET_CREATED', { wallet_id: walletId, name, type }, actor.userId);

      return { ok: true, wallet_id: walletId, message: 'تم إنشاء المحفظة بنجاح' };
    });
  }

  // ══════════════════════════════════════════════════════════════════
  // GET /payment-wallets/:id — db.js:41376
  // ══════════════════════════════════════════════════════════════════
  getWallet(id) {
    const wid = posInt(id, 'معرف المحفظة غير صحيح');
    const w = this.conn.prepare(
      `SELECT * FROM payment_wallets WHERE ${this._own('')} AND id = ?`
    ).get(wid);
    if (!w) throw new NotFoundError('wallets', 'المحفظة غير موجودة');
    return w;
  }

  // ══════════════════════════════════════════════════════════════════
  // PUT /payment-wallets/:id — db.js:41402
  // ══════════════════════════════════════════════════════════════════
  updateWallet(id, payload = {}, actor = {}) {
    this._admin(actor);
    const wid = posInt(id, 'معرف المحفظة غير صحيح');
    const p = payload;

    const wallet = this.conn.prepare(
      `SELECT * FROM payment_wallets WHERE ${this._own('')} AND id = ?`
    ).get(wid);
    if (!wallet) throw new NotFoundError('wallets', 'المحفظة غير موجودة');

    const name = p.name ? reqStr(p.name, 'اسم المحفظة مطلوب') : wallet.name;
    const provider = p.provider !== undefined ? (p.provider ? sanitizeText(p.provider, 100) : null) : wallet.provider;
    const accountNumber = p.account_number !== undefined
      ? (p.account_number ? sanitizeText(p.account_number, 100) : null) : wallet.account_number;
    const bankId = p.bank_id !== undefined
      ? (p.bank_id ? posInt(p.bank_id, 'معرف الحساب البنكي غير صحيح') : null) : wallet.bank_id;
    const isActive = p.is_active !== undefined ? (p.is_active ? 1 : 0) : wallet.is_active;
    const isDefault = p.is_default !== undefined ? (p.is_default ? 1 : 0) : wallet.is_default;
    const notes = p.notes !== undefined ? (p.notes ? sanitizeNotes(p.notes) : null) : wallet.notes;

    return this._tx(() => {
      // 🔴 `ownBranchOnly` هنا أيضًا: الأصل يكتب `id != ?` بلا فلتر فرع
      //    (41434) فيمسّ افتراضيات الفروع الأخرى. الحارس يمنع الكتابة أصلًا،
      //    لكن تقييد الشرط يجعل النية مطابقة للسلوك لا معلَّقة على الحارس.
      if (isDefault && !wallet.is_default) {
        this.conn.prepare(
          `UPDATE payment_wallets SET is_default = 0 WHERE type = ? AND id != ? AND ${this._own('')}`
        ).run(wallet.type, wid);
      }
      this.conn.prepare(`
        UPDATE payment_wallets
        SET name = ?, provider = ?, account_number = ?, bank_id = ?,
            is_active = ?, is_default = ?, notes = ?,
            updated_at = datetime('now', 'localtime')
        WHERE id = ?
      `).run(name, provider, accountNumber, bankId, isActive, isDefault, notes, wid);

      this._audit('PAYMENT_WALLET_UPDATED', { wallet_id: wid, name }, actor.userId);
      return { ok: true, message: 'تم تحديث المحفظة بنجاح' };
    });
  }

  // ══════════════════════════════════════════════════════════════════
  // DELETE /payment-wallets/:id — db.js:41449
  // ══════════════════════════════════════════════════════════════════
  /**
   * الحذف ثلاث حالات لا واحدة:
   *   • افتراضية ⇒ **403** (حماية بنية، لا حماية بيانات).
   *   • مستخدمة في أي حركة ⇒ **تعطيل** لا حذف، وإلا صارت الحركات تشير إلى العدم.
   *   • غير مستخدمة ⇒ حذف ناعم مع شواهد السحابة.
   *
   * ⚠️ `repair_payments` غير موجود في مخطط هذه الإعادة، فعدّاده صفر بالبناء
   *    — لا يُخترع الجدول لتطابق الشكل. الفرق معلن في الرد (`deactivated`).
   */
  removeWallet(id, actor = {}) {
    this._admin(actor);
    const wid = posInt(id, 'معرف المحفظة غير صحيح');

    const wallet = this.conn.prepare(
      `SELECT * FROM payment_wallets WHERE ${this._own('')} AND id = ?`
    ).get(wid);
    if (!wallet) throw new NotFoundError('wallets', 'المحفظة غير موجودة');

    if (Number(wallet.is_default) === 1) {
      throw new ForbiddenError(
        'wallets',
        'لا يمكن حذف المحفظة الافتراضية. المحافظ الافتراضية محمية من الحذف.'
      );
    }

    const cashLedger = this.conn.prepare('SELECT COUNT(*) AS c FROM cash_ledger WHERE wallet_id = ?').get(wid).c;
    const safeTrans = this.conn.prepare('SELECT COUNT(*) AS c FROM safe_transactions WHERE wallet_id = ?').get(wid).c;

    return this._tx(() => {
      if (cashLedger > 0 || safeTrans > 0) {
        this.conn.prepare(
          "UPDATE payment_wallets SET is_active = 0, updated_at = datetime('now', 'localtime') WHERE id = ?"
        ).run(wid);
        this._audit('PAYMENT_WALLET_DEACTIVATED', { wallet_id: wid, name: wallet.name }, actor.userId);
        return { ok: true, deactivated: true, message: 'تم تعطيل المحفظة (لأنها مستخدمة في معاملات)' };
      }

      deleteWithTombstones(this.conn, 'payment_wallets', `${this._own('')} AND id = ?`, wid);
      this._audit('PAYMENT_WALLET_DELETED', { wallet_id: wid, name: wallet.name }, actor.userId);
      return { ok: true, deactivated: false, message: 'تم حذف المحفظة بنجاح' };
    });
  }

  // ══════════════════════════════════════════════════════════════════
  // GET /bank-accounts — db.js:41497
  // ══════════════════════════════════════════════════════════════════
  /**
   * `bank_accounts` **بلا فلتر فرع** في الأصل (41509) — والجدول نفسه بلا
   * `branch_id` في المخطط، فهو معرَّف على مستوى الشركة. النقل يحفظ ذلك
   * بالحرف؛ وإضافة فلتر فرع هنا كانت ستخفي حسابات الشركة عن فروعها.
   */
  listBankAccounts(query = {}) {
    const activeOnly = String(query.active_only) === 'true';
    let sql = 'SELECT * FROM bank_accounts WHERE 1=1';
    if (activeOnly) sql += ' AND is_active = 1';
    sql += ' ORDER BY is_default DESC, bank_name, account_number';
    return this.conn.prepare(sql).all();
  }

  // ══════════════════════════════════════════════════════════════════
  // POST /bank-accounts — db.js:41525
  // ══════════════════════════════════════════════════════════════════
  /**
   * الحساب **ومحفظته** في معاملة واحدة: حساب بلا محفظة يعني بنكًا لا يمكن
   * استقبال مال فيه، ومحفظة بلا حساب تعني محفظة بنكية بلا مرجع.
   */
  createBankAccount(payload = {}, actor = {}) {
    this._admin(actor);
    const p = payload;

    const bankName = reqStr(p.bank_name, 'اسم البنك مطلوب');
    const accountNumber = reqStr(p.account_number, 'رقم الحساب مطلوب');
    const accountName = p.account_name ? sanitizeText(p.account_name, 200) : null;
    const branchName = p.branch_name ? sanitizeText(p.branch_name, 200) : null;
    const iban = p.iban ? sanitizeText(p.iban, 50) : null;
    const swiftCode = p.swift_code ? sanitizeText(p.swift_code, 20) : null;
    const isActive = p.is_active !== undefined ? (p.is_active ? 1 : 0) : 1;
    const isDefault = p.is_default !== undefined ? (p.is_default ? 1 : 0) : 0;
    const notes = p.notes ? sanitizeNotes(p.notes) : null;

    return this._tx(() => {
      if (isDefault) {
        this.conn.prepare('UPDATE bank_accounts SET is_default = 0').run();
        this.conn.prepare(
          `UPDATE payment_wallets SET is_default = 0 WHERE type = 'bank' AND ${this._own('')}`
        ).run();
      }

      const res = this.conn.prepare(`
        INSERT INTO bank_accounts (bank_name, account_number, account_name, branch_name, iban, swift_code, is_active, is_default, notes)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(bankName, accountNumber, accountName, branchName, iban, swiftCode, isActive, isDefault, notes);

      const accountId = Number(res.lastInsertRowid);
      const walletName = `${bankName} - ${String(accountNumber).slice(-4)}`;

      const walletRes = this.conn.prepare(`
        INSERT INTO payment_wallets (name, type, bank_id, account_number, is_active, is_default, notes)
        VALUES (?, 'bank', ?, ?, ?, ?, ?)
      `).run(walletName, accountId, accountNumber, isActive, isDefault, notes);

      this._audit('BANK_ACCOUNT_CREATED', {
        account_id: accountId,
        wallet_id: Number(walletRes.lastInsertRowid),
        bank_name: bankName,
        account_number: accountNumber,
      }, actor.userId);

      return {
        ok: true,
        account_id: accountId,
        wallet_id: Number(walletRes.lastInsertRowid),
        message: 'تم إنشاء الحساب البنكي والمحفظة المرتبطة بنجاح',
      };
    });
  }

  // ══════════════════════════════════════════════════════════════════
  // POST /bank-accounts/sync-wallets — db.js:41597
  // ══════════════════════════════════════════════════════════════════
  syncBankWallets(actor = {}) {
    this._admin(actor);

    const accounts = this.conn.prepare(`
      SELECT ba.* FROM bank_accounts ba
      LEFT JOIN payment_wallets pw ON pw.bank_id = ba.id
      WHERE pw.id IS NULL AND ba.is_active = 1
    `).all();

    return this._tx(() => {
      let created = 0;
      for (const a of accounts) {
        const walletName = `${a.bank_name} - ${String(a.account_number).slice(-4)}`;
        this.conn.prepare(`
          INSERT INTO payment_wallets (name, type, bank_id, account_number, is_active, is_default, notes)
          VALUES (?, 'bank', ?, ?, ?, ?, ?)
        `).run(walletName, a.id, a.account_number, a.is_active, a.is_default, a.notes);
        created += 1;
      }
      return { ok: true, synced_count: created, message: `تم إنشاء ${created} محفظة للحسابات البنكية` };
    });
  }

  // ══════════════════════════════════════════════════════════════════
  // GET /bank-accounts/:id — db.js:41643
  // ══════════════════════════════════════════════════════════════════
  getBankAccount(id) {
    const aid = posInt(id, 'معرف الحساب البنكي غير صحيح');
    const a = this.conn.prepare('SELECT * FROM bank_accounts WHERE id = ?').get(aid);
    if (!a) throw new NotFoundError('wallets', 'الحساب البنكي غير موجود');
    return a;
  }

  // ══════════════════════════════════════════════════════════════════
  // PUT /bank-accounts/:id — db.js:41669
  // ══════════════════════════════════════════════════════════════════
  updateBankAccount(id, payload = {}, actor = {}) {
    this._admin(actor);
    const aid = posInt(id, 'معرف الحساب البنكي غير صحيح');
    const p = payload;

    const account = this.conn.prepare('SELECT * FROM bank_accounts WHERE id = ?').get(aid);
    if (!account) throw new NotFoundError('wallets', 'الحساب البنكي غير موجود');

    const bankName = p.bank_name ? reqStr(p.bank_name, 'اسم البنك مطلوب') : account.bank_name;
    const accountNumber = p.account_number ? reqStr(p.account_number, 'رقم الحساب مطلوب') : account.account_number;
    const accountName = p.account_name !== undefined ? (p.account_name ? sanitizeText(p.account_name, 200) : null) : account.account_name;
    const branchName = p.branch_name !== undefined ? (p.branch_name ? sanitizeText(p.branch_name, 200) : null) : account.branch_name;
    const iban = p.iban !== undefined ? (p.iban ? sanitizeText(p.iban, 50) : null) : account.iban;
    const swiftCode = p.swift_code !== undefined ? (p.swift_code ? sanitizeText(p.swift_code, 20) : null) : account.swift_code;
    const isActive = p.is_active !== undefined ? (p.is_active ? 1 : 0) : account.is_active;
    const isDefault = p.is_default !== undefined ? (p.is_default ? 1 : 0) : account.is_default;
    const notes = p.notes !== undefined ? (p.notes ? sanitizeNotes(p.notes) : null) : account.notes;

    return this._tx(() => {
      if (isDefault && !account.is_default) {
        this.conn.prepare('UPDATE bank_accounts SET is_default = 0 WHERE id != ?').run(aid);
      }
      this.conn.prepare(`
        UPDATE bank_accounts
        SET bank_name = ?, account_number = ?, account_name = ?, branch_name = ?,
            iban = ?, swift_code = ?, is_active = ?, is_default = ?, notes = ?,
            updated_at = datetime('now', 'localtime')
        WHERE id = ?
      `).run(bankName, accountNumber, accountName, branchName, iban, swiftCode, isActive, isDefault, notes, aid);

      this._audit('BANK_ACCOUNT_UPDATED', { account_id: aid, bank_name: bankName }, actor.userId);
      return { ok: true, message: 'تم تحديث الحساب البنكي بنجاح' };
    });
  }

  // ══════════════════════════════════════════════════════════════════
  // DELETE /bank-accounts/:id — db.js:41718
  // ══════════════════════════════════════════════════════════════════
  /**
   * تعطيل أو حذف — حسب وجود حركات على محفظته. والحذف يمسح المحفظة أولًا
   * (`payment_wallets.bank_id → bank_accounts.id`)، وإلا فشل الحذف بالـFK.
   */
  removeBankAccount(id, actor = {}) {
    this._admin(actor);
    const aid = posInt(id, 'معرف الحساب البنكي غير صحيح');

    const account = this.conn.prepare('SELECT * FROM bank_accounts WHERE id = ?').get(aid);
    if (!account) throw new NotFoundError('wallets', 'الحساب البنكي غير موجود');

    const linked = this.conn.prepare(
      `SELECT id FROM payment_wallets WHERE ${this._own('')} AND bank_id = ?`
    ).get(aid);

    let hasTransactions = false;
    if (linked) {
      const cashLedger = this.conn.prepare('SELECT COUNT(*) AS c FROM cash_ledger WHERE wallet_id = ?').get(linked.id).c;
      const safeTrans = this.conn.prepare('SELECT COUNT(*) AS c FROM safe_transactions WHERE wallet_id = ?').get(linked.id).c;
      hasTransactions = cashLedger > 0 || safeTrans > 0;
    }

    return this._tx(() => {
      if (hasTransactions) {
        this.conn.prepare(
          "UPDATE bank_accounts SET is_active = 0, updated_at = datetime('now', 'localtime') WHERE id = ?"
        ).run(aid);
        this.conn.prepare(
          "UPDATE payment_wallets SET is_active = 0, updated_at = datetime('now', 'localtime') WHERE bank_id = ?"
        ).run(aid);
        this._audit('BANK_ACCOUNT_DEACTIVATED', { account_id: aid, bank_name: account.bank_name }, actor.userId);
        return { ok: true, deactivated: true, message: 'تم تعطيل الحساب البنكي والمحفظة المرتبطة (لوجود معاملات)' };
      }

      if (linked) {
        deleteWithTombstones(this.conn, 'payment_wallets', `${this._own('')} AND bank_id = ?`, aid);
      }
      this.conn.prepare('DELETE FROM bank_accounts WHERE id = ?').run(aid);
      this._audit('BANK_ACCOUNT_DELETED', { account_id: aid, bank_name: account.bank_name }, actor.userId);
      return { ok: true, deactivated: false, message: 'تم حذف الحساب البنكي والمحفظة المرتبطة بنجاح' };
    });
  }
}

module.exports = { PaymentWalletBackend, WALLET_TYPES, DEFAULT_WALLETS };
