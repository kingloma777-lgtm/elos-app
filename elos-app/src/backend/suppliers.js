'use strict';

/**
 * 🚚 الموردون — الإضافة والتعديل والحذف والاستيراد الجماعي.
 *
 * المرجع: `D:\elos-full\db.js` — 14206 (add) · 14247 (bulk-import) ·
 * 14312 (update) · 14359 (delete).
 *
 * ═══ القاعدة التي يقوم عليها الملف كله ═══
 * رصيد المورد **مشتق**: `opening_balance + دفتر الحركات` (`supplierBalanceSQL`
 * — db/stats.js:601). العمود `suppliers.balance` مخزّن للتوافق وللسرعة، ويجب
 * أن يبقى **مقفولًا** على المشتق. أي عملية هنا تلمس المخزّن لازم تحرّكه بحيث
 * يظل مساويًا للمشتق، وإلا افترقت قائمة الموردين عن «مستحق الموردين» في
 * الحسابات العامة — بصمت، لأن الشاشتين تقرآن عمودين مختلفين.
 *
 * ═══ ازدواج الاستيراد — الحادثة التي شكّلت الكود ═══
 * الأصل كان يكتب في وضع التحديث `opening_balance = imported` **و**
 * `balance = imported` معًا. والتصدير يضع الرصيد **الحالي** في عمود «الرصيد
 * الافتتاحي». فدورة تصدير→استيراد واحدة كانت تحوّل أثر الدفتر كله إلى رصيد
 * افتتاحي **والدفتر لسه موجود** ⇒ ازدواج كامل في المستحقات.
 * القاعدة الآن: `opening_balance` يُكتب كما ورد، و`balance` **يُشتق** بعدها
 * من `opening_balance + الدفتر` — فلا يمكن أن يتضاعف.
 */

const { ValidationError, NotFoundError, ConflictError, ForbiddenError, BackendError, CODES } = require('./errors');
const { withTransaction } = require('./tx');
const { moneyDp, moneyEpsilon, roundMoney, isValidMoney, MAX_MONEY } = require('./money');
const { deleteWithTombstones } = require('./cloud-tombstones');
const { currentBranchId } = require('./settings');
const { walletAvailable, safeNegativeBlocked } = require('./safe-balance');
const {
  sanitizeName, sanitizePhone, sanitizeText, sanitizeNotes, num, reqStr, posInt,
} = require('./text');
const { brokenImportError } = require('./import-text');
const { supplierBalanceSQL } = require('../main/db-views');
const { dateRangeSargable } = require('./date-range');

/** أقصى عدد صفوف في استيراد واحد — `db.js:14262` */
const MAX_IMPORT_ROWS = 20000;

class SupplierBackend {
  /** @param {{db: import('../db').AppDatabase, views?: object}} opts */
  constructor({ db, views } = {}) {
    if (!db) throw new Error('قاعدة البيانات مطلوبة لشريحة الموردين');
    this.app = db;
    this.views = views || null;
  }

  get conn() { return this.app.db; }

  /** نطاق العرض — `branchScope(alias, url)` عندهم (db.js:348). */
  _scope(alias, url) {
    if (this.views && typeof this.views.scope === 'function') return this.views.scope(alias, url);
    const row = this.conn.prepare('SELECT branch_id FROM sync_control WHERE id = 1').get();
    const me = Number(row && row.branch_id) || 1;
    return `${alias ? `${alias}.` : ''}branch_id = ${me}`;
  }

  _tx(fn) { return withTransaction(this.conn, fn); }

  _branch() { return currentBranchId(this.conn); }

  /** `ownBranchOnly(alias)` — db.js:381: فرع الجهاز وحده، بلا نطاق عرض. */
  _own(alias) {
    const col = alias ? `${alias}.branch_id` : 'branch_id';
    return `${col} = ${this._branch()}`;
  }

  _dp() { return moneyDp(this.conn); }

  _eps() { return moneyEpsilon(this._dp()); }

  _audit(action, details, userId) {
    try {
      let uid = null;
      const id = Number(userId);
      if (Number.isInteger(id) && id > 0 && this.conn.prepare('SELECT id FROM users WHERE id = ?').get(id)) uid = id;
      this.conn.prepare('INSERT INTO audit_log(action, details, user_id) VALUES (?, ?, ?)')
        .run(action, JSON.stringify(details), uid);
    } catch (_e) { /* السجل لا يمنع العملية */ }
  }

  /** `isViewerRequest` عندهم (db/middleware.js:62): دور viewer ممنوع من
   * الكتابة حتى لو منحه تخصيصُ الصلاحيات موردَ suppliers — فحص المعالج
   * طبقة خلفية فوق بوابة الصلاحية، ويسبق قراءة الحقول. */
  _viewerGuard(actor) {
    if (actor && String(actor.role) === 'viewer') {
      throw new ForbiddenError('suppliers', 'ليس لديك صلاحية لتنفيذ هذا الإجراء');
    }
  }

  /** إعادة اشتقاق المخزّن من الافتتاحي + الدفتر — نفس نصّ الشاشات. */
  _rederive(id) {
    this.conn.prepare(`
      UPDATE suppliers SET balance = (
        SELECT ROUND(${supplierBalanceSQL('s2')}, ${this._dp()}) FROM suppliers s2 WHERE s2.id = suppliers.id
      ) WHERE id = ?
    `).run(id);
  }

  /** POST /suppliers-add — db.js:14206 */
  add(payload = {}, actor = {}) {
    this._viewerGuard(actor);
    const p = payload || {};
    if (p.opening_balance != null && p.opening_balance !== ''
      && (typeof p.opening_balance === 'boolean' || Array.isArray(p.opening_balance)
        || !Number.isFinite(Number(p.opening_balance))
        || Math.abs(Number(p.opening_balance)) > MAX_MONEY)) {
      throw new ValidationError('suppliers', 'opening_balance', 'الرصيد الافتتاحي غير صحيح');
    }
    const openingBalance = num(p.opening_balance, 0);

    return this._tx(() => {
      const info = this.conn.prepare(`
        INSERT INTO suppliers(name, phone, address, balance, notes, opening_balance, branch_id)
        VALUES (@name, @phone, @address, @balance, @notes, @opening_balance, 1)
      `).run({
        name: sanitizeName(reqStr(p.name, 'name_required'), 100),
        phone: sanitizePhone(p.phone) || null,
        address: sanitizeText(p.address, 200) || null,
        // المخزّن يبدأ مساويًا للافتتاحي — وهو المشتق عند مورد بلا دفتر.
        balance: openingBalance,
        notes: sanitizeNotes(p.notes) || null,
        opening_balance: openingBalance,
      });

      // بلا إعادة اشتقاق: المخزّن = الافتتاحي وهو المشتق لمورد بلا دفتر،
      // والأصل لا يحدّث الصف بعد إدخاله (أثر sync_touch/updated_at يفرق).
      return { ok: true, id: Number(info.lastInsertRowid) };
    });
  }

  // ══════════════════════════════════════════════════════════════════
  // POST /suppliers-bulk-import — db.js:14247
  // ══════════════════════════════════════════════════════════════════
  /**
   * استيراد بمعاملة واحدة: يا الملف كله يا ولا صفّ.
   *
   * التمييز بالمفتاح: **الهاتف** إن وُجد (`findByPhone`). بلا هاتف لا يوجد
   * مفتاح تمييز، فيُضاف المورد صفًّا جديدًا — نفس سلوك الأصل.
   *
   * @param {{rows?:Array, mode?:string}} payload
   */
  bulkImport(payload = {}, actor = {}) {
    this._viewerGuard(actor);
    const p = payload || {};
    const rows = Array.isArray(p.rows) ? p.rows : [];
    if (!rows.length) throw new ValidationError('suppliers', 'rows', 'لا توجد بيانات للاستيراد');
    if (rows.length > MAX_IMPORT_ROWS) {
      throw new ValidationError('suppliers', 'rows', `عدد الصفوف أكبر من المسموح (${MAX_IMPORT_ROWS.toLocaleString('en-US')})`);
    }
    const badText = brokenImportError(rows);
    if (badText) throw new ValidationError('suppliers', 'rows', badText);

    const mode = p.mode === 'update' ? 'update' : 'add';

    const findByPhone = this.conn.prepare('SELECT id, opening_balance FROM suppliers WHERE phone = ? LIMIT 1');
    const insert = this.conn.prepare(`
      INSERT INTO suppliers(name, phone, address, balance, notes, opening_balance, branch_id)
      VALUES (@name, @phone, @address, @opening_balance, @notes, @opening_balance, 1)
    `);
    const updateContact = this.conn.prepare(`
      UPDATE suppliers SET name = @name, phone = @phone, address = @address,
             notes = @notes, opening_balance = @opening_balance WHERE id = @id
    `);

    let added = 0;
    let updated = 0;
    let skipped = 0;
    const errors = [];

    try {
      return this._tx(() => {
        rows.forEach((raw, i) => {
          const name = sanitizeName(String(raw.name || '').trim(), 100);
          if (!name) { errors.push({ row: i + 1, error: 'الاسم مطلوب' }); return; }
          const phone = sanitizePhone(raw.phone);
          const address = sanitizeText(raw.address, 200) || null;
          const notes = sanitizeNotes(raw.notes) || null;
          if (raw.opening_balance != null && raw.opening_balance !== ''
            && (typeof raw.opening_balance === 'boolean' || Array.isArray(raw.opening_balance)
              || !Number.isFinite(Number(raw.opening_balance))
              || Math.abs(Number(raw.opening_balance)) > MAX_MONEY)) {
            errors.push({ row: i + 1, error: 'الرصيد الافتتاحي غير صحيح' }); return;
          }
          const openingBalance = num(raw.opening_balance, 0);

          const existing = phone ? findByPhone.get(phone) : null;
          if (existing) {
            if (mode !== 'update') { skipped++; return; }
            updateContact.run({
              id: existing.id, name, phone: phone || null, address, notes, opening_balance: openingBalance,
            });
            this._rederive(existing.id);
            updated++;
          } else {
            const info = insert.run({ name, phone: phone || null, address, notes, opening_balance: openingBalance });
            this._rederive(Number(info.lastInsertRowid));
            added++;
          }
        });

        return { ok: true, added, updated, skipped, errors, total: rows.length };
      });
    } catch (e) {
      // الأصل يلفّ أي فشل داخل المعاملة (صف null، حارس فرع) بهذه الرسالة
      // و500، والمعاملة كلها تتراجع — لا صفّ قبل الخطأ يبقى.
      throw new Error('فشل الاستيراد: ' + ((e && e.message) || ''));
    }
  }

  // ══════════════════════════════════════════════════════════════════
  // POST /suppliers-update — db.js:14312
  // ══════════════════════════════════════════════════════════════════
  /**
   * تعديل المورد مع **إزاحة** المخزّن بفرق الافتتاحي.
   *
   * لماذا إزاحة لا إعادة اشتقاق كاملة: لو دفتر مورد قديم ناقص، الاشتقاق
   * الكامل يقفز بالرصيد فجأة. الإزاحة تُبقي الطرفين مقفولين على نفس الفرق
   * الذي أدخله المستخدم، لا أكثر.
   *
   * وإذا أرسل المستدعي `balance` صريحًا بغير فرق الافتتاحي، يُكتب قيد
   * `adjustment` بالفرق — وإلا افترقت القائمة (تقرأ المخزّن) عن الحسابات
   * العامة (تقرأ الدفتر).
   */
  update(payload = {}, actor = {}) {
    this._viewerGuard(actor);
    const p = payload || {};
    const id = posInt(p.id, 'invalid_id');

    for (const f of ['opening_balance', 'balance']) {
      if (p[f] != null && p[f] !== ''
        && (typeof p[f] === 'boolean' || Array.isArray(p[f])
          || !Number.isFinite(Number(p[f])) || Math.abs(Number(p[f])) > MAX_MONEY)) {
        throw new ValidationError('suppliers', f, 'رصيد المورد غير صحيح');
      }
    }
    return this._tx(() => {
      const cur = this.conn.prepare('SELECT * FROM suppliers WHERE id = ?').get(id);
      if (!cur) throw new BackendError(CODES.NOT_FOUND, 'not_found', { route: 'suppliers', id });

      const currentRev = Number(cur.rev || 0);
      if (p.expected_rev != null && Number(p.expected_rev) !== currentRev) {
        throw new ConflictError('suppliers', 'السجل اتعدّل من جلسة تانية بعد ما فتحته. اقفل واعمل تحديث عشان تشوف آخر نسخة قبل ما تحفظ.');
      }

      const newOpeningBalance = p.opening_balance != null
        ? num(p.opening_balance, cur.opening_balance ?? 0)
        : (cur.opening_balance ?? 0);
      const openingDelta = newOpeningBalance - (cur.opening_balance ?? 0);

      const expectedStored = (Number(cur.balance) || 0) + openingDelta;
      const directDelta = p.balance != null ? roundMoney(Number(p.balance) - expectedStored, this._dp()) : 0;

      if (Math.abs(directDelta) >= this._eps()) {
        this.conn.prepare(`
          INSERT INTO supplier_transactions
            (supplier_id, type, amount, balance_before, balance_after, reference_type, notes, created_by, branch_id)
          VALUES (?, 'adjustment', ?, ?, ?, 'manual_balance', ?, ?, ?)
        `).run(
          id, directDelta, expectedStored, Number(p.balance),
          'تسوية يدوية للرصيد من تعديل المورد',
          actor.username || 'system',
          cur.branch_id || 1
        );
      }

      this.conn.prepare(`
        UPDATE suppliers
        SET name = @name, phone = @phone, address = @address, balance = @balance,
            notes = @notes, opening_balance = @opening_balance, rev = @rev
        WHERE id = @id
      `).run({
        id,
        name: p.name != null ? sanitizeName(p.name, 100) : cur.name,
        phone: p.phone != null ? sanitizePhone(p.phone) : cur.phone,
        address: p.address != null ? sanitizeText(p.address, 200) : cur.address,
        balance: p.balance != null ? Number(p.balance) : (Number(cur.balance) || 0) + openingDelta,
        notes: p.notes != null ? sanitizeNotes(p.notes) : cur.notes,
        opening_balance: newOpeningBalance,
        rev: currentRev + 1,
      });

      return { ok: true, rev: currentRev + 1 };
    });
  }

  // ══════════════════════════════════════════════════════════════════
  // POST /suppliers-delete — db.js:14359
  // ══════════════════════════════════════════════════════════════════
  /**
   * الحذف: **رصيد غير صفري يمنع** (يجب التسوية أولًا)، و**تاريخ مالي يجعله
   * ناعمًا**، والفاضي تمامًا يُحذف فعليًا مع فكّ ارتباطاته.
   *
   * فكّ الارتباط خطوة لا يمكن إسقاطها: `purchases.supplier_id` و
   * `devices.supplier_id` وغيرها كانت ستبقى معلّقة على مورد غير موجود.
   */
  remove(payload = {}, actor = {}) {
    this._viewerGuard(actor);
    const p = payload || {};
    const id = posInt(p.id, 'invalid_id');

    const supplier = this.conn.prepare('SELECT * FROM suppliers WHERE id = ?').get(id);
    if (!supplier) throw new BackendError(CODES.NOT_FOUND, 'المورد غير موجود', { route: 'suppliers', id });

    if (supplier.balance && Math.abs(supplier.balance) > this._eps()) {
      throw new ValidationError(
        'suppliers', 'balance',
        `لا يمكن حذف مورد لديه رصيد (${Number(supplier.balance).toFixed(this._dp())} ج.م). يرجى تسوية الرصيد أولاً.`
      );
    }

    const hasColumn = (table, column) => {
      try {
        return this.conn.prepare(`PRAGMA table_info(${table})`).all().some((c) => c.name === column);
      } catch (_) { return false; }
    };

    let historyCount = 0;
    try { if (hasColumn('purchases', 'supplier_id')) historyCount += this.conn.prepare('SELECT COUNT(*) c FROM purchases WHERE supplier_id = ?').get(id).c; } catch (_) { /* لا جدول */ }
    try { historyCount += this.conn.prepare('SELECT COUNT(*) c FROM supplier_transactions WHERE supplier_id = ?').get(id).c; } catch (_) { /* لا جدول */ }
    try { if (hasColumn('purchase_invoices', 'supplier_id')) historyCount += this.conn.prepare('SELECT COUNT(*) c FROM purchase_invoices WHERE supplier_id = ?').get(id).c; } catch (_) { /* لا جدول */ }

    if (historyCount > 0) {
      return this._tx(() => {
        this.conn.prepare(
          "UPDATE suppliers SET is_active = 0, deleted_at = datetime('now','localtime') WHERE id = ?"
        ).run(id);
        this._audit('SUPPLIER_SOFT_DELETE', {
          supplier_id: id, supplier_name: supplier.name, history_count: historyCount,
        }, actor.userId);
        return { ok: true, softDeleted: true, historyCount };
      });
    }

    return this._tx(() => {
      try { deleteWithTombstones(this.conn, 'supplier_transactions', 'supplier_id = ?', id); } catch (_) { /* لا جدول */ }
      try { deleteWithTombstones(this.conn, 'cash_ledger', 'ref = ?', `supplier_payment_${id}`); } catch (_) { /* لا جدول */ }

      for (const [table, column] of [
        ['purchases', 'supplier_id'],
        ['devices', 'supplier_id'],
        ['accessory_transactions', 'supplier_id'],
        ['warehouse_items', 'supplier_id'],
        ['warehouse_transactions', 'supplier_id'],
        ['repair_parts', 'supplier_id'],
      ]) {
        if (hasColumn(table, column)) {
          this.conn.prepare(`UPDATE ${table} SET ${column} = NULL WHERE ${column} = ?`).run(id);
        }
      }

      deleteWithTombstones(this.conn, 'suppliers', 'id = ?', id);
      return { ok: true, softDeleted: false };
    });
  }

  // ══════════════════════════════════════════════════════════════════
  // POST /suppliers-payment — db.js:14449 (+ `supplierPaymentTx` 14526)
  // ══════════════════════════════════════════════════════════════════
  /**
   * سداد مورد — **المنطق الواحد** لصفحة الموردين ونقطة البيع (ويومية الصيانة).
   *
   * ثلاثة حرّاس لا حارس:
   *   • لا رصيد مستحق (`balanceBefore <= 0`) ⇒ 400 — لا سداد لمورد بلا دين.
   *   • المبلغ > المستحق ⇒ 400 — لا دفعة تسبق فاتورتها.
   *   • كفاية المحفظة (سياسة `block`) ⇒ 400، **إلا** من نقطة البيع: الدرج
   *     يُفحص مسبقًا في مسار البيع نفسه، فلا يُفحص مرتين برصيد مختلف.
   *
   * مكان الكتابة يتبع مصدر الدفع، كما في التحصيل بالعكس:
   *   • `from_pos`  ⇒ `cash_ledger(kind='out', ref='supplier_payment_<id>')`
   *   • خلاف ذلك  ⇒ `safe_transactions(withdrawal, 'سداد موردين')`
   *   • **دائمًا** ⇒ `supplier_transactions(type='payment')` — دفتر المورد لا
   *     يُستغنى عنه بأي حال، فهو مصدر الرصيد المشتق.
   *
   * 🔒 المعاملة ذرّية (`BEGIN IMMEDIATE`): قراءة الرصيد + الفحوصات + التحديث
   *    تحت قفل كتابة واحد — يمنع الـlost-update عند تزامن كاشيرين على نفس
   *    المورد (الرصيد مخزَّن).
   *
   * ⚠️ المخزّن يُكتب `before − amount` خامًا كما عندهم — لا تقريب ولا
   *    إعادة اشتقاق من الدفتر (batch8 cluster D: التقريب كان يبتلع دفعة
   *    0.001، وإعادة الاشتقاق كانت تقفز بالمخزّن المنحرف إلى المشتق).
   */
  payment(payload = {}, actor = {}) {
    if (actor && String(actor.role) === 'viewer') {
      throw new ForbiddenError('suppliers', 'ليس لديك صلاحية لتنفيذ هذا الإجراء');
    }
    const p = payload || {};
    // `posInt` عندهم (db/context.js:99): parseInt — 1.9 و'1abc' يصلان للمورد 1.
    const id = parseInt(p.supplier_id, 10);
    if (!Number.isFinite(id) || id <= 0) {
      throw new ValidationError('suppliers', 'supplier_id', 'invalid_supplier_id');
    }
    if (!isValidMoney(p.amount, { positive: true })) {
      throw new ValidationError('suppliers', 'amount', 'invalid_amount');
    }
    const amount = Number(p.amount);
    const paymentMethod = p.payment_method || 'cash';
    if (!['cash', 'card', 'transfer', 'mobile_wallet', 'bank'].includes(paymentMethod)) {
      throw new ValidationError('suppliers', 'payment_method', 'طريقة الدفع غير صحيحة');
    }
    const notes = p.notes || '';
    const fromPOS = p.from_pos === true;

    const walletTypeMap = { cash: 'cash', card: 'mobile_wallet', transfer: 'bank' };
    const walletType = p.wallet_type || walletTypeMap[paymentMethod] || 'cash';

    // عندهم: `p.wallet_id ? posInt(...) : null` — الصفري/الفارغ/‏false يعني الافتراضية،
    // و‏10.9 تُبتر إلى 10 (posInt = parseInt).
    let walletId = null;
    if (p.wallet_id) {
      const rawWallet = parseInt(p.wallet_id, 10);
      if (!Number.isFinite(rawWallet) || rawWallet <= 0) {
        throw new ValidationError('suppliers', 'wallet_id', 'معرف المحفظة غير صحيح');
      }
      const wallet = this.conn.prepare(
        `SELECT id, type FROM payment_wallets WHERE ${this._own('')} AND id = ? AND is_active = 1`
      ).get(rawWallet);
      if (!wallet) throw new NotFoundError('suppliers', 'wallet', 'المحفظة غير موجودة أو معطلة');
      if (wallet.type !== walletType) {
        throw new ValidationError('suppliers', 'wallet_type', 'نوع المحفظة لا يتطابق مع طريقة الدفع');
      }
      walletId = Number(wallet.id);
    } else {
      const def = this.conn.prepare(
        `SELECT id FROM payment_wallets
          WHERE ${this._own('')} AND type = ? AND is_default = 1 AND is_active = 1
          LIMIT 1`
      ).get(walletType);
      if (def) walletId = Number(def.id);
    }

    const dp = this._dp();
    const createdBy = (actor && actor.username) ? String(actor.username) : 'system';
    const walletNames = { cash: 'الكاش', mobile_wallet: 'المحفظة الإلكترونية', bank: 'الحساب البنكي' };

    const balanceAfter = this._tx(() => {
      const supplier = this.conn.prepare('SELECT * FROM suppliers WHERE id = ?').get(id);
      if (!supplier) throw new NotFoundError('suppliers', 'supplier', 'المورد غير موجود');

      const balanceBefore = Number(supplier.balance) || 0;
      if (balanceBefore <= 0) {
        throw new ValidationError(
          'suppliers', 'supplier_id',
          `لا يوجد رصيد مستحق لهذا المورد (الرصيد الحالي: ${balanceBefore.toFixed(dp)} ج.م)`
        );
      }
      if (amount > balanceBefore) {
        throw new ValidationError(
          'suppliers', 'amount',
          `المبلغ المدخل (${amount.toFixed(dp)} ج.م) أكبر من المستحق للمورد (${balanceBefore.toFixed(dp)} ج.م)`
        );
      }

      if (!fromPOS) {
        const available = walletAvailable(this.conn, walletType, walletId, this._branch(), dp);
        if (safeNegativeBlocked(this.conn) && amount > available) {
          throw new ValidationError(
            'suppliers', 'amount',
            `رصيد ${walletNames[walletType] || 'المحفظة'} غير كافٍ. الرصيد الحالي: ${available.toFixed(dp)} ج.م، المطلوب: ${amount.toFixed(dp)} ج.م`
          );
        }
      }

      // ✅ من نقطة البيع — درج الكاش مع تتبّع المحفظة
      if (fromPOS) {
        const spWalletType = walletType === 'card' ? 'mobile_wallet' : (walletType || 'cash');
        let spWalletId = walletId ? Number(walletId) : null;
        if (!spWalletId) {
          const spDefW = this.conn.prepare(
            `SELECT id FROM payment_wallets WHERE ${this._own('')} AND type = ? AND is_default = 1 AND is_active = 1 LIMIT 1`
          ).get(spWalletType);
          if (spDefW) spWalletId = Number(spDefW.id);
        }
        this.conn.prepare(
          "INSERT INTO cash_ledger(kind,amount,ref,note,wallet_type,wallet_id,user_id,username) VALUES ('out',?,?,?,?,?,?,?)"
        ).run(
          amount, `supplier_payment_${id}`, `دفع للمورد من POS: ${supplier.name}`,
          spWalletType, spWalletId, actor.userId || null, (actor && actor.username) || 'unknown'
        );
      } else {
        // ✅ من صفحة الموردين — الخزنة فقط
        const paymentMethodMap = { cash: 'cash', mobile_wallet: 'transfer', bank: 'transfer' };
        const safePaymentMethod = paymentMethodMap[walletType] || 'cash';
        this.conn.prepare(`
          INSERT INTO safe_transactions(type, sub_type, amount, category, description, payment_method, wallet_type, wallet_id, reference_type, reference_id, created_by)
          VALUES ('withdrawal', ?, ?, 'سداد موردين', ?, ?, ?, ?, 'supplier_payment', ?, ?)
        `).run(
          null, amount, `سداد للمورد: ${supplier.name}`, safePaymentMethod,
          walletType, walletId, id, createdBy
        );
      }

      // دفتر المورد — دائمًا. الرصيد خام بلا تقريب ولا إعادة اشتقاق: الأصل
      // يكتب `balance = before - amount` في المخزّن والدفتر والردّ كما هو
      // (دفعة 0.001 من 19500 تترك 19499.999، ومخزّن منحرف عن المشتق يتحرّك
      // من قيمته هو لا من المشتق). ولا audit عندهم لهذا المسار.
      const balanceAfter = balanceBefore - amount;
      this.conn.prepare('UPDATE suppliers SET balance = ? WHERE id = ?').run(balanceAfter, id);
      this.conn.prepare(`
        INSERT INTO supplier_transactions(supplier_id, type, amount, balance_before, balance_after, payment_method, notes, created_by)
        VALUES (?, 'payment', ?, ?, ?, ?, ?, ?)
      `).run(
        id, amount, balanceBefore, balanceAfter, paymentMethod,
        notes || (fromPOS ? 'دفعة من نقطة البيع' : ''), createdBy
      );

      return balanceAfter;
    });

    return { ok: true, balance_after: balanceAfter, from_pos: fromPOS };
  }

  // ══════════════════════════════════════════════════════════════════
  // GET /supplier-payments — db.js:14729
  // مدفوعات يوم واحد. الجدول الجديد أولًا؛ ولو فاضي (قاعدة قديمة) يرجع
  // لدفتر الخزنة `cash_ledger` بنفس اليوم. الفرق في الشكل مقصود عندهم:
  // صفوف `supplier_transactions` لها `supplier_name` من الربط، وصفوف الدفتر
  // تأخذ اسم المورد من **نمط المرجع** `supplier_payment_<id>`.
  // ══════════════════════════════════════════════════════════════════
  supplierPayments(query = {}, url) {
    const date = String(query.date || new Date().toISOString().slice(0, 10));

    // 🔒 أمان (PARTIAL مقصود، قاعدة المستخدم 2026-12-15: لا تسريب بين
    // الفروع): الاستعلام الأساسي عندهم بلا نطاق فرع أصلًا، فجهاز غير
    // رئيسي كان يشوف مدفوعات كل الفروع (والاحتياطي وحده كان منضبطًا
    // بـ`branchScope`). هنا الأساسي يأخذ نفس نطاق العرض: غير الرئيسي
    // فرعه وبس مهما طلب، والرئيسي فرعه افتراضيًا و`branch_scope=all`
    // للكل وبرقم لفرع محدد — إشراف الرئيسي محفوظ صريحًا كما صُمّم
    // `branchScope`، لا مخلوطًا افتراضيًا. واسم مورد فرع آخر على صف
    // من فرعنا (بيانات غير متسقة) يُخفى على غير الرئيسي؛ الرئيسي كما
    // الأصل. أثر جانبي مقصود: لو مدفوعات اليوم كلها من فرع آخر،
    // الأساسي يفضى فيُقرأ احتياطي دفتر الخزنة لفرعنا بدل تسريبها.
    const hq = this.views && typeof this.views.isHq === 'function'
      ? this.views.isHq()
      : (() => {
        try {
          const row = this.conn.prepare('SELECT is_hq FROM branches WHERE id = ?').get(this._branch());
          return Boolean(row && row.is_hq);
        } catch (_e) { return this._branch() === 1; }
      })();
    const joinGuard = hq ? '' : ' AND s.branch_id = %ALIAS%.branch_id';

    const payments = this.conn.prepare(`
      SELECT st.*, s.name as supplier_name
      FROM supplier_transactions st
      LEFT JOIN suppliers s ON s.id = st.supplier_id${joinGuard.replace('%ALIAS%', 'st')}
      WHERE ${this._scope('st', url)} AND st.type = 'payment'
        AND ${dateRangeSargable('st.created_at', '?', '?')}
      ORDER BY st.created_at DESC
    `).all(date, date);

    if (payments.length === 0) {
      return this.conn.prepare(`
        SELECT cl.*, s.name as supplier_name
        FROM cash_ledger cl
        LEFT JOIN suppliers s ON cl.ref LIKE 'supplier_payment_' || s.id${joinGuard.replace('%ALIAS%', 'cl')}
        WHERE ${this._scope('cl', url)} AND cl.ref LIKE 'supplier_payment_%'
          AND ${dateRangeSargable('cl.created_at', '?', '?')}
        ORDER BY cl.created_at DESC
      `).all(date, date);
    }
    return payments;
  }

  // ══════════════════════════════════════════════════════════════════
  // GET /supplier-sales-report — db.js:14761
  // كشف مبيعات المورد: ما اشتريناه منه، وما بِيع من تلك الأجهزة، والربح.
  // ══════════════════════════════════════════════════════════════════
  supplierSalesReport(query = {}, url) {
    const supplierId = parseInt(query.supplier_id, 10);
    if (!supplierId || Number.isNaN(supplierId)) {
      throw new ValidationError('supplier-sales-report', 'supplier_id', 'supplier_id مطلوب');
    }

    const supplier = this.conn.prepare('SELECT * FROM suppliers WHERE id = ?').get(supplierId);
    if (!supplier) throw new NotFoundError('supplier-sales-report', 'supplier', 'المورد غير موجود');

    const fromDate = query.from || null;
    const toDate = query.to || null;

    let purchaseDateCondition = '';
    let saleDateCondition = '';
    const purchaseParams = [supplierId];
    const saleParams = [supplierId];
    if (fromDate) {
      purchaseDateCondition += ` AND ${dateRangeSargable('p.created_at', '?', null)}`;
      purchaseParams.push(fromDate);
      saleDateCondition += ` AND ${dateRangeSargable('s.created_at', '?', null)}`;
      saleParams.push(fromDate);
    }
    if (toDate) {
      purchaseDateCondition += ` AND ${dateRangeSargable('p.created_at', null, '?')}`;
      purchaseParams.push(toDate);
      saleDateCondition += ` AND ${dateRangeSargable('s.created_at', null, '?')}`;
      saleParams.push(toDate);
    }

    // الاستعلامان معزولان كما عندهم: فشل أحدهما لا يُسقط الكشف كله —
    // إلا أن الأصل كان يبتلع الخطأ ويُكمل بقائمة فارغة، ونفس السلوك هنا.
    let purchases = [];
    try {
      purchases = this.conn.prepare(`
        SELECT p.id, p.device_id, p.created_at as purchase_date, p.total_cost, p.paid_now,
               d.type, d.model, d.storage, d.color, d.imei1, d.imei2, d.status as device_status
        FROM purchases p
        JOIN devices d ON p.device_id = d.id
        WHERE ${this._scope('p', url)} AND p.supplier_id = ? ${purchaseDateCondition}
        ORDER BY p.created_at DESC
      `).all(...purchaseParams);
    } catch (_e) { purchases = []; }

    let sales = [];
    try {
      sales = this.conn.prepare(`
        SELECT s.id, s.device_id, s.sell_price, s.discount, s.customer_name, s.customer_phone,
               s.client_id, s.paid_now, s.created_at as sale_date, s.status as sale_status,
               d.type, d.model, d.storage, d.color, d.imei1, d.imei2,
               c.name as client_name_from_table
        FROM sales s
        JOIN devices d ON s.device_id = d.id
        JOIN purchases p ON d.id = p.device_id
        LEFT JOIN clients c ON s.client_id = c.id
        WHERE ${this._scope('s', url)} AND p.supplier_id = ? AND s.status = 'completed' ${saleDateCondition}
        ORDER BY s.created_at DESC
      `).all(...saleParams);
    } catch (_e) { sales = []; }

    const totalPurchaseValue = purchases.reduce((sum, p) => sum + (Number(p.total_cost) || 0), 0);
    const totalSalesValue = sales.reduce((sum, s) => sum + (Number(s.sell_price) || 0), 0);
    const totalDiscount = sales.reduce((sum, s) => sum + (Number(s.discount) || 0), 0);
    const totalPaid = sales.reduce((sum, s) => sum + (Number(s.paid_now) || 0), 0);

    // الربح الإجمالي — `Map` بأول ظهور لكل جهاز (نفس سلوك `find` عندهم)،
    // لا `find` داخل حلقة: كانت O(n²) متزامنة على العملية الرئيسية.
    const purchaseByDevice = new Map();
    for (const p of purchases) {
      if (!purchaseByDevice.has(p.device_id)) purchaseByDevice.set(p.device_id, p);
    }
    let totalProfit = 0;
    for (const sale of sales) {
      const purchase = purchaseByDevice.get(sale.device_id);
      if (purchase) {
        totalProfit += (Number(sale.sell_price) || 0) - (Number(purchase.total_cost) || 0);
      }
    }

    return {
      success: true,
      supplier,
      purchases,
      sales,
      stats: {
        total_purchased: purchases.length,
        total_sold: sales.length,
        total_purchase_value: totalPurchaseValue,
        total_sales_value: totalSalesValue,
        total_discount: totalDiscount,
        total_paid: totalPaid,
        total_profit: totalProfit,
        profit_percentage: totalPurchaseValue > 0 ? (totalProfit / totalPurchaseValue) * 100 : 0,
      },
    };
  }
}

module.exports = { SupplierBackend, MAX_IMPORT_ROWS };
