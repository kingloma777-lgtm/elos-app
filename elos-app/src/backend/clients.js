'use strict';

/**
 * العملاء — قائمة، إنشاء، وفتح عميل واحد. لا أكثر.
 *
 * كل قاعدة هنا مأخوذة من مسار العملاء في الأصل، لا من اختراع:
 *
 *   الجدول        clients: name NOT NULL · phone · address · notes ·
 *                 credit_limit · category · client_type · opening_balance ·
 *                 is_active · deleted_at · branch_id          (schema:84-93)
 *   ربط البيعة    sales.client_id FK، ويُكتب من نقطة البيع       (db.js:7406)
 *                 والحركة تحمل client_id أيضًا                 (schema:349)
 *                 مع لقطة نصية client_name/client_phone        (schema:353)
 *   الاسم         إلزامي، منقّى، بحد 100 حرف  db.js:12929 (reqStr + sanitizeName)
 *   الهاتف        اختياري؛ وإن وُجد فلا يتكرر على عميل نشط آخر
 *                 ⇒ PHONE_EXISTS ومعها العميل الموجود   db.js:12932-12944
 *   الفئة         regular | vip | new                     db.js:12947
 *   النوع         sales | repair | both                    db.js:12948
 *   العنوان       بحد 200 حرف                             db.js:12952
 *   صف القائمة    الاسم · الهاتف · العنوان · الرصيد · عدد الفواتير ·
 *                 تاريخ الإضافة                        db.js:12800-12840
 *                 وأعمدة الشاشة نفسها                    clients.html:1480-1487
 *
 * الرصيد: الأصل يحسبه بـclientBalanceSQL على جداول كثيرة (مبيعات، صيانة،
 * قطع، تحويلات، تسويات). عندنا جدولان فقط، فالمعادلة هي جزؤهما الذي
 * يخصّنا: ما لم يُدفع من فواتير الأجهزة + ما لم يُدفع من فواتير الإكسسوار.
 * وهو صفر دائمًا اليوم لأن البيع الآجل مرفوض في هذه الشريحة — لكن العمود
 * يُحسب ولا يُخترع، فحين يُسمح بالآجل يصير رقمًا بلا تغيير في الشاشة.
 */

const { BackendError, ValidationError, NotFoundError, ConflictError, ForbiddenError, CODES } = require('./errors');
const { withTransaction } = require('./tx');
const {
  sanitizeName, sanitizePhone, sanitizeText, sanitizeNotes, sanitizeEnum, num, reqStr, posInt, posNum,
} = require('./text');
const { deleteWithTombstones, queueTombstone } = require('./cloud-tombstones');
const { brokenImportError } = require('./import-text');
const { moneyDp, roundMoney, isValidMoney, MAX_MONEY, strictNum, strictId } = require('./money');
const { currentBranchId } = require('./settings');
const { walletAvailable, safeNegativeBlocked } = require('./safe-balance');
const loyalty = require('./loyalty');
const repairAllocations = require('./repair-allocations');
// التعريف الكانوني لرصيد العميل وعدد فواتيره — منقول حرفًا من `db.js:967` و
// `db.js:12784`. لا نسخة محلية هنا: النسخة المحلية السابقة جمعت بندين من
// أحد عشر، فأي عميل له صيانة أو تحويل أو تسوية أو تحصيل قديم في `cash_ledger`
// كان يظهر برصيد أقل من رصيده في الكشف وشاشة العملاء — رقمين لنفس العميل.
const {
  clientBalanceSQL,
  clientInvoiceCountSQL,
  clientInvoiceCountListSQL,
} = require('../main/balance-sql');

/** الفئات والأنواع كما في الأصل — تُرفض غيرها صراحةً لا تُصحَّح صامتة */
const CATEGORIES = ['regular', 'vip', 'new'];
const CLIENT_TYPES = ['sales', 'repair', 'both'];

const NAME_MAX = 100;    // db.js:12929 — sanitizeName(name, 100)
const ADDRESS_MAX = 200; // db.js:12952

/**
 * تطبيع عربي للبحث — الأصل يستخدم arNormSQL على الاسم والعنوان
 * (db.js:12842): الهمزات تُوحَّد، والتاء المربوطة تصير هاءً، والألف
 * المقصورة ياءً، والتشكيل يُطوى. الشاشة تبحث بما يكتبه الكاشير، وهو
 * يكتب «احمد» و«أحمد» بالنيّة نفسها.
 */
function arNorm(value) {
  return String(value === null || value === undefined ? '' : value)
    .replace(/[\u064B-\u0652\u0670\u0640]/g, '')  // تشكيل وتطويل
    .replace(/[\u0623\u0625\u0622]/g, '\u0627')    // أ إ آ ⇒ ا
    .replace(/\u0629/g, '\u0647')                  // ة ⇒ ه
    .replace(/\u0649/g, '\u064A')                  // ى ⇒ ي
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

/** الهاتف كما في الأصل: أرقام فقط بعد إزالة الفواصل — sanitizePhone */
function normalisePhone(value) {
  const raw = String(value === null || value === undefined ? '' : value).trim();
  if (!raw) return null;
  // Violent-audit: نفس الرقم بصيغ (مسافات/+20/أرقام عربية) كان يُسجَّل
  // عملاء مكررين. صيغة قانونية واحدة: أرقام لاتينية، ومقدمة مصر الدولية
  // (20/0020) ترجع للصفر المحلي.
  let digits = raw
    .replace(/[٠-٩]/g, (c) => String(c.charCodeAt(0) - 0x660))
    .replace(/[۰-۹]/g, (c) => String(c.charCodeAt(0) - 0x6f0))
    .replace(/[^0-9]/g, '');
  if (digits.startsWith('0020') && digits.length === 14) digits = '0' + digits.slice(4);
  else if (digits.startsWith('20') && digits.length === 12) digits = '0' + digits.slice(2);
  return digits || null;
}

class ClientBackend {
  /** @param {{db: import('../db').AppDatabase}} opts */
  constructor({ db } = {}) {
    if (!db) throw new BackendError('E_NO_DATABASE', 'قاعدة البيانات مطلوبة لشريحة العملاء');
    this.app = db;
  }

  get conn() { return this.app.db; }

  _tx(fn) { return withTransaction(this.conn, fn); }

  /**
   * سجل التدقيق — `logAudit` عندهم. `audit_log.user_id` مفتاح خارجي إلى
   * `users`، والحسابات عندنا في `auth_users`، فالهوية تُمرَّر فقط إن كان
   * لها صفّ حقيقي في `users` وإلا صار الحقل `NULL` (وإلا فشل القيد الخارجي
   * وأسقط المعاملة كلها).
   */
  _audit(action, details, userId) {
    try {
      let uid = null;
      const id = Number(userId);
      if (Number.isInteger(id) && id > 0 && this.conn.prepare('SELECT id FROM users WHERE id = ?').get(id)) uid = id;
      this.conn.prepare('INSERT INTO audit_log(action, details, user_id) VALUES (?, ?, ?)')
        .run(action, JSON.stringify(details), uid);
    } catch (_e) { /* السجل لا يمنع العملية */ }
  }

  _moneyDp() { return moneyDp(this.conn); }

  /** `ownBranchOnly(alias)` — db.js:381: فرع الجهاز وحده، بلا نطاق عرض. */
  _own(alias) {
    const col = alias ? `${alias}.branch_id` : 'branch_id';
    return `${col} = ${this._branch()}`;
  }

  _branch() { return currentBranchId(this.conn); }

  _r2(v) { return roundMoney(Number(v) || 0, this._moneyDp()); }

  /**
   * رفض «المشاهد» كما في `isViewerRequest` (db/middleware.js:62): طبقة دفاع
   * خلفية فوق إخفاء الأزرار. الدور لا الصلاحية — دور مخصّص يملك
   * `clients/write` وليس `viewer` يمرّ.
   */
  _denyViewer(actor) {
    if (actor && String(actor.role) === 'viewer') {
      throw new ForbiddenError('clients', 'ليس لديك صلاحية لتنفيذ هذا الإجراء');
    }
  }

  /**
   * Violent-audit: مستخدم مربوط بفرع لا يلمس عميل فرع آخر (تحصيل/قيد/
   * ولاء/تعديل/حذف) — كان التحصيل والقيد يمران على عميل الفرع الآخر.
   * غير المربوط (HQ) كما هو.
   */
  _assertClientBranch(client, actor) {
    const bound = Number(actor && actor.branchId) || 0;
    if (bound && client && Number(client.branch_id) !== bound) {
      throw new NotFoundError('clients', 'العميل', 'العميل غير موجود');
    }
  }

  /** اسم الفاعل كما يُكتب على الحركة — `session?.username || 'system'`. */
  _actorName(actor) {
    return (actor && actor.username) ? String(actor.username) : 'system';
  }

  /** معرّف مستخدم صالح لعمود `audit_log.user_id` (FK على `users`). */
  _userIdOrNull(userId) {
    const id = Number(userId);
    if (!Number.isInteger(id) || id <= 0) return null;
    return this.conn.prepare('SELECT id FROM users WHERE id = ?').get(id) ? id : null;
  }

  /**
   * حلّ المحفظة كما في `clients-payment` / `clients-payout` حرفًا:
   *   • معرّف مُرسَل: يجب أن يكون نشطًا وعلى فرع الجهاز، ونوعه مطابق للنوع
   *     المطلوب — وإلا 404 «المحفظة غير موجودة أو معطلة» أو 400 «النوع لا يتطابق».
   *   • بلا معرّف: المحفظة الافتراضية لهذا النوع على فرع الجهاز، وإلا `null`
   *     (والأصل يمرّر `null` أيضًا — العمود يقبل الغياب).
   */
  _wallet(walletType, providedId) {
    // db.js:13208 — `p.wallet_id ? posInt(p.wallet_id, …) : null` حرفًا:
    // الصفر/الفارغ يعني «الافتراضية»، و`11.9` تُقرأ 11 بـparseInt.
    const raw = providedId ? posInt(providedId, 'معرف المحفظة غير صحيح', 'wallet_id') : null;
    if (raw !== null) {
      const wallet = this.conn.prepare(
        `SELECT id, type FROM payment_wallets WHERE ${this._own('')} AND id = ? AND is_active = 1`
      ).get(raw);
      if (!wallet) throw new NotFoundError('clients', 'wallet', 'المحفظة غير موجودة أو معطلة');
      if (wallet.type !== walletType) {
        throw new ValidationError('clients', 'wallet_type', 'نوع المحفظة لا يتطابق مع طريقة الدفع');
      }
      return Number(wallet.id);
    }
    const def = this.conn.prepare(
      `SELECT id FROM payment_wallets
        WHERE ${this._own('')} AND type = ? AND is_default = 1 AND is_active = 1
        LIMIT 1`
    ).get(walletType);
    return def ? Number(def.id) : null;
  }

  /**
   * رصيد العميل — `clientBalanceSQL` حرفًا (db.js:967-1002).
   *
   * كان هنا جمع بندين (مبيعات مكتملة + إكسسوارات بيع) بمنطق مختلف عن الأصل:
   * بلا رصيد افتتاحي، بلا رسوم إضافية، بلا قطع صيانة، بلا تذاكر صيانة، بلا
   * تحويلات، بلا تسويات، وبلا خصم تحصيلات `safe_transactions`/`cash_ledger`.
   * أي عميل عنده أحد هذه البنود كان رقمه هنا يخالف رقمه في الكشف والتنبيهات.
   *
   * الآن استعلام واحد بالتعريف الكانوني نفسه — لا حساب في JavaScript.
   */
  _balance(clientId) {
    const row = this.conn.prepare(
      `SELECT ${clientBalanceSQL('c')} AS v FROM clients c WHERE c.id = ?`
    ).get(Number(clientId));
    if (!row) return 0;
    return roundMoney(Number(row.v) || 0, this._moneyDp());
  }

  /**
   * عدد الفواتير — `db.js:12784-12790` حرفًا: أربعة بنود لا بندان.
   * مبيعات مكتملة · إكسسوارات بيع غير مرتجعة · قطع صيانة غير مرتجعة ·
   * تذاكر صيانة سارية (بلا الملغى/المردود/المؤجّل غير المسلَّم).
   */
  _invoiceCount(clientId) {
    const row = this.conn.prepare(
      `SELECT ${clientInvoiceCountSQL('c')} AS v FROM clients c WHERE c.id = ?`
    ).get(Number(clientId));
    if (!row) return 0;
    return Number(row.v) || 0;
  }

  /**
   * القائمة — بحث بالاسم أو الهاتف أو العنوان، والنشطون فقط.
   *
   * `is_active = 1` شرط الأصل في كل استعلاماته (db.js:12694/12832)، والحذف
   * عنده ناعم (`deleted_at`) فلا يظهر المحذوف.
   *
   * الحد 500 هو حدّ الأصل نفسه في القائمة غير المرقّمة (db.js:12915) —
   * نُظهره كما هو بدل أن ندّعي ترقيمًا لا نملكه.
   */
  list({ q = '', limit = 500 } = {}) {
    // الرصيد والعدد يُحسبان في نفس استعلام القائمة — كما يفعل الأصل
    // (`db.js:12801-12834`)، لا بنداء منفصل لكل عميل. النداء المنفصل كان
    // يعني N+1 وأن الرقم يمرّ بمسارين مختلفين للعميل الواحد.
    const rows = this.conn.prepare(
      `SELECT c.id, c.name, c.phone, c.address, c.category, c.client_type,
              c.visit_count, c.opening_balance, c.created_at, c.last_visit,
              ${clientBalanceSQL('c')} AS balance,
              ${clientInvoiceCountListSQL('c')} AS invoice_count
         FROM clients c
        WHERE c.is_active = 1 AND c.deleted_at IS NULL
        ORDER BY c.id`
    ).all();

    const needle = arNorm(q);
    const dp = this._moneyDp();

    const mapped = rows.map((row) => ({
      clientId: Number(row.id),
      name: row.name,
      phone: row.phone || null,
      address: row.address || null,
      category: row.category || 'regular',
      clientType: row.client_type || 'sales',
      visitCount: Number(row.visit_count) || 0,
      createdAt: row.created_at,
      lastActivity: row.last_visit || row.created_at,
      balance: roundMoney(Number(row.balance) || 0, dp),
      invoiceCount: Number(row.invoice_count) || 0,
    }));

    const filtered = needle
      ? mapped.filter((c) => arNorm(c.name).includes(needle)
        || arNorm(c.phone || '').includes(needle)
        || arNorm(c.address || '').includes(needle))
      : mapped;

    return filtered.slice(0, Math.max(1, Number(limit) || 500));
  }

  /** عميل واحد بفواتيره — ما تحتاجه شاشة «فتح». قراءة خالصة. */
  get(clientId) {
    const id = Number(clientId);
    if (!Number.isInteger(id) || id <= 0) {
      throw new ValidationError('clients', 'clientId', 'الحقل «clientId» مطلوب');
    }

    const row = this.conn.prepare(
      `SELECT id, name, phone, address, notes, category, client_type, visit_count,
              opening_balance, credit_limit, created_at, last_visit
         FROM clients WHERE id = ? AND deleted_at IS NULL`
    ).get(id);
    if (!row) throw new NotFoundError('clients', `العميل #${id}`);

    const dp = this._moneyDp();

    // فواتيره: الأجهزة والإكسسوار، بالرقم والتاريخ والحالة
    const deviceInvoices = this.conn.prepare(
      `SELECT invoice_number, created_at, sell_price, discount, paid_now, status
         FROM sales WHERE client_id = ? ORDER BY id DESC`
    ).all(id).map((r) => ({
      invoiceNumber: r.invoice_number,
      kind: 'device',
      createdAt: r.created_at,
      total: roundMoney(Number(r.sell_price) - Number(r.discount), dp),
      paid: Number(r.paid_now),
      status: r.status,
    }));

    const accessoryInvoices = this.conn.prepare(
      `SELECT invoice_number, created_at, total_price, paid_amount, status
         FROM accessory_movements WHERE client_id = ? AND type = 'sale' ORDER BY id DESC`
    ).all(id).map((r) => ({
      invoiceNumber: r.invoice_number,
      kind: 'accessory',
      createdAt: r.created_at,
      total: Math.abs(Number(r.total_price)),
      paid: Math.abs(Number(r.paid_amount)),
      status: r.status,
    }));

    return {
      clientId: Number(row.id),
      name: row.name,
      phone: row.phone || null,
      address: row.address || null,
      notes: row.notes || null,
      category: row.category || 'regular',
      clientType: row.client_type || 'sales',
      visitCount: Number(row.visit_count) || 0,
      openingBalance: Number(row.opening_balance) || 0,
      creditLimit: Number(row.credit_limit) || 0,
      createdAt: row.created_at,
      lastActivity: row.last_visit || row.created_at,
      balance: this._balance(id),
      invoiceCount: this._invoiceCount(id),
      invoices: deviceInvoices.concat(accessoryInvoices)
        .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt))),
    };
  }

  /**
   * إنشاء عميل — بنفس قواعد الأصل: اسم إلزامي، وهاتف فريد إن وُجد.
   *
   * التكرار يُرفض بـE_CLIENT_PHONE_EXISTS ومعها العميل القائم في
   * `details.existingClient`، كما يفعل الأصل (code: PHONE_EXISTS +
   * existing_client، db.js:12938-12942): الشاشة تعرض «مسجَّل بالفعل»
   * بدل أن تترك الكاشير يخمّن.
   */
  create({ name, phone = null, address = null, notes = null, category = 'regular', clientType = 'sales' } = {}) {
    const cleanName = String(name === null || name === undefined ? '' : name).replace(/\s+/g, ' ').trim();
    if (!cleanName) throw new ValidationError('clients', 'name', 'اسم العميل مطلوب');
    if (cleanName.length > NAME_MAX) {
      throw new ValidationError('clients', 'name', `اسم العميل أطول من ${NAME_MAX} حرف`);
    }

    const cat = String(category || 'regular').trim();
    if (!CATEGORIES.includes(cat)) {
      throw new ValidationError('clients', 'category', `«category» يجب أن يكون أحد: ${CATEGORIES.join(' · ')}`);
    }

    const type = String(clientType || 'sales').trim();
    if (!CLIENT_TYPES.includes(type)) {
      throw new ValidationError('clients', 'clientType', `«clientType» يجب أن يكون أحد: ${CLIENT_TYPES.join(' · ')}`);
    }

    const cleanAddress = address === null || address === undefined ? '' : String(address).trim();
    if (cleanAddress.length > ADDRESS_MAX) {
      throw new ValidationError('clients', 'address', `العنوان أطول من ${ADDRESS_MAX} حرف`);
    }

    const cleanPhone = normalisePhone(phone);
    if (cleanPhone && !/^\d{6,15}$/.test(cleanPhone)) {
      throw new ValidationError('clients', 'phone', 'رقم الهاتف يجب أن يكون أرقامًا فقط (6 إلى 15)');
    }

    if (cleanPhone) {
      const existing = this.conn.prepare(
        'SELECT id, name, phone FROM clients WHERE phone = ? AND is_active = 1 AND deleted_at IS NULL'
      ).get(cleanPhone);
      if (existing) {
        throw new BackendError(
          'E_CLIENT_PHONE_EXISTS',
          `رقم الهاتف مسجَّل لعميل آخر: ${existing.name}`,
          { phone: cleanPhone, existingClient: { id: Number(existing.id), name: existing.name, phone: existing.phone } }
        );
      }
    }

    const res = this.conn.prepare(
      `INSERT INTO clients (name, phone, address, notes, category, client_type, balance,
                            opening_balance, is_active, branch_id, created_at)
       VALUES (?, ?, ?, ?, ?, ?, 0, 0, 1, 1, datetime('now','localtime'))`
    ).run(
      cleanName,
      cleanPhone,
      cleanAddress || null,
      notes === null || notes === undefined || String(notes).trim() === '' ? null : String(notes).trim(),
      cat,
      type
    );

    return this.get(Number(res.lastInsertRowid));
  }

  /**
   * POST /clients-add — db.js:12926 حرفًا. مختلف عن `create` (عقد IPC الداخلي
   * الأشدّ): هنا تنقية لا رفض (اسم طويل يُقصّ، فئة غلط تسقط للافتراضي، هاتف
   * قصير/بحروف يُنقّى ويُقبل)، و`opening_balance`/`credit_limit` يُحفظان،
   * وتكرار الهاتف يُفحص على فرع الجهاز وحده وبين كل العملاء (حتى المحذوفين
   * ناعمًا) ويرجع PHONE_EXISTS مع العميل الموجود. الاسم الرمزي كله يصير ''
   * ويُسجَّل كما عندهم.
   */
  addRoute(payload = {}, actor = {}) {
    this._denyViewer(actor);
    const p = payload || {};
    const name = sanitizeName(reqStr(p.name, 'اسم العميل مطلوب'), 100);
    if (p.credit_limit !== undefined && p.credit_limit !== null && p.credit_limit !== ''
        && !isValidMoney(p.credit_limit)) {
      throw new ValidationError('clients', 'credit_limit', 'الحد الائتماني غير صالح');
    }
    if (p.opening_balance !== undefined && p.opening_balance !== null && p.opening_balance !== ''
        && !(Number.isFinite(Number(p.opening_balance)) && Math.abs(Number(p.opening_balance)) <= MAX_MONEY)) {
      throw new ValidationError('clients', 'opening_balance', 'الرصيد الافتتاحي غير صالح');
    }
    const phone = normalisePhone(p.phone);
    if (phone) {
      const existing = this.conn.prepare(
        `SELECT id, name, phone, is_active FROM clients WHERE ${this._own('')} AND phone IS NOT NULL`
      ).all().find((r) => normalisePhone(r.phone) === phone);
      if (existing) {
        throw new BackendError('PHONE_EXISTS', 'رقم الهاتف مسجل لعميل آخر', {
          existing_client: {
            id: existing.id, name: existing.name, phone: existing.phone,
            is_active: Number(existing.is_active) === 1 ? 1 : 0,
          },
        });
      }
    }
    const info = this.conn.prepare(`
      INSERT INTO clients(name, phone, address, balance, notes, credit_limit, category, opening_balance, client_type)
      VALUES (@name, @phone, @address, 0, @notes, @credit_limit, @category, @opening_balance, @client_type)
    `).run({
      name,
      phone: phone || null,
      address: sanitizeText(p.address, 200) || null,
      notes: sanitizeNotes(p.notes) || null,
      credit_limit: num(p.credit_limit, 0),
      category: sanitizeEnum(p.category, CATEGORIES, 'regular'),
      opening_balance: num(p.opening_balance, 0),
      client_type: sanitizeEnum(p.client_type, CLIENT_TYPES, 'sales'),
    });
    return { ok: true, id: Number(info.lastInsertRowid) };
  }

  // ══════════════════════════════════════════════════════════════════
  // POST /clients-update — db.js:13047
  // ══════════════════════════════════════════════════════════════════
  /**
   * تعديل عميل — الحقول المُرسلة وحدها تتغيّر.
   *
   * ثلاثة قيود منقولة حرفًا:
   *   • **الهاتف فريد** بين العملاء الحقيقيين (لا المحذوفين)، وتغييره إلى رقم
   *     عميل آخر مرفوض.
   *   • **تزامن تفاؤلي بـ`rev`** (`AUTH-004`): حفظ من جلسة فتحت نسخة قديمة
   *     يُرفض 409 بدل أن يدوس تعديل جلسة أخرى بصمت.
   *   • **`client_type`** واحد من `sales`/`repair`/`both`، وأي قيمة أخرى
   *     تسقط على القيمة الحالية لا على قيمة مخترعة.
   *
   * `opening_balance` يُعدَّل هنا ولا يُلمس `balance`: الثاني عمود مهجور
   * يُحسب من المبيعات، والأول هو رصيد الافتتاح الذي يدخل في معادلة الدين.
   */
  update(payload = {}, actor = {}) {
    const p = payload || {};
    const id = strictId(p.id);
    if (id === null) {
      throw new ValidationError('clients', 'id', 'معرف العميل غير صحيح');
    }
    if (p.opening_balance != null && p.opening_balance !== ''
        && (strictNum(p.opening_balance) === null || Math.abs(strictNum(p.opening_balance)) > MAX_MONEY)) {
      throw new ValidationError('clients', 'opening_balance', 'الرصيد الافتتاحي غير صالح');
    }

    return this._tx(() => {
      const cur = this.conn.prepare('SELECT * FROM clients WHERE id = ?').get(id);
      if (!cur) throw new NotFoundError('clients', `العميل #${id}`);
      this._assertClientBranch(cur, actor);

      const phone = p.phone != null ? normalisePhone(p.phone) : (cur.phone || null);
      if (phone && normalisePhone(cur.phone) !== phone) {
        const existing = this.conn.prepare(
          'SELECT id, phone FROM clients WHERE id != ? AND is_active = 1 AND deleted_at IS NULL AND phone IS NOT NULL'
        ).all(id).find((r) => normalisePhone(r.phone) === phone);
        if (existing) throw new ValidationError('clients', 'phone', 'رقم الهاتف مسجل لعميل آخر');
      }

      const currentRev = Number(cur.rev || 0);
      if (p.expected_rev != null && Number(p.expected_rev) !== currentRev) {
        throw new ConflictError(
          'clients',
          'السجل اتعدّل من جلسة تانية بعد ما فتحته. اقفل واعمل تحديث عشان تشوف آخر نسخة قبل ما تحفظ.',
          { rev: currentRev }
        );
      }

      const newName = p.name != null ? String(p.name).trim() : cur.name;
      const newAddress = p.address != null ? String(p.address).trim() : cur.address;
      const newNotes = p.notes != null ? String(p.notes).trim() : cur.notes;
      if (p.credit_limit != null && !isValidMoney(p.credit_limit)) {
        throw new ValidationError('clients', 'credit_limit', 'الحد الائتماني غير صالح');
      }
      const newCreditLimit = p.credit_limit != null ? num(p.credit_limit, cur.credit_limit || 0) : (cur.credit_limit || 0);
      const newCategory = p.category != null
        ? sanitizeEnum(p.category, CATEGORIES, cur.category || 'regular')
        : (cur.category || 'regular');
      const newOpeningBalance = p.opening_balance != null ? num(p.opening_balance, cur.opening_balance ?? 0) : (cur.opening_balance ?? 0);
      const newClientType = p.client_type != null
        ? sanitizeEnum(p.client_type, CLIENT_TYPES, cur.client_type || 'sales')
        : (cur.client_type || 'sales');

      const changes = {};
      if (newName !== cur.name) changes.name = { from: cur.name, to: newName };
      if (phone !== cur.phone) changes.phone = { from: cur.phone, to: phone };
      if (newAddress !== cur.address) changes.address = { from: cur.address, to: newAddress };
      if (newCreditLimit !== (cur.credit_limit || 0)) changes.credit_limit = { from: cur.credit_limit, to: newCreditLimit };
      if (newCategory !== (cur.category || 'regular')) changes.category = { from: cur.category, to: newCategory };
      if (newOpeningBalance !== (cur.opening_balance ?? 0)) changes.opening_balance = { from: cur.opening_balance, to: newOpeningBalance };
      if (newClientType !== (cur.client_type || 'sales')) changes.client_type = { from: cur.client_type, to: newClientType };

      this.conn.prepare(`
        UPDATE clients
        SET name = @name, phone = @phone, address = @address, notes = @notes,
            credit_limit = @credit_limit, category = @category,
            opening_balance = @opening_balance, client_type = @client_type,
            rev = @rev, updated_at = datetime('now','localtime')
        WHERE id = @id
      `).run({
        id,
        name: newName,
        phone: phone || null,
        address: newAddress,
        notes: newNotes,
        credit_limit: newCreditLimit,
        category: newCategory,
        opening_balance: newOpeningBalance,
        client_type: newClientType,
        rev: currentRev + 1,
      });

      if (Object.keys(changes).length > 0) {
        this._audit('CLIENT_UPDATE', { client_id: id, client_name: newName, changes }, actor.userId);
      }

      return { ok: true, rev: currentRev + 1 };
    });
  }

  // ══════════════════════════════════════════════════════════════════
  // POST /clients-delete — db.js:13125 (حذف ناعم أو فعلي)
  // ══════════════════════════════════════════════════════════════════
  /**
   * حذف العميل — **ناعم إن كانت له مبيعات، فعلي إن لم تكن**.
   *
   * لماذا الحذف الناعم ليس تفضيلًا: الفاتورة تحمل `client_id`، وحذف العميل
   * الفعلي كان سيترك فواتير بمرجع معلّق — أو يمسحها بالكاسكيد فيضيع تاريخ
   * بيع حقيقي. فيُخفى العميل ويبقى السجل.
   *
   * وفي الحالتين يُكتب أثر للمزامنة: الحذف الناعم يخرج من `syncClients`
   * (التي تفلتر `is_active = 1`) فلا بدّ من شاهد سحابي صريح، والحذف الفعلي
   * يمرّ من `deleteWithTombstones` (والكاسكيد لا يكتب شواهد، فتسويات العميل
   * تُمسح صريحًا أولًا).
   */
  remove(payload = {}, actor = {}) {
    this._denyViewer(actor);
    const p = payload || {};
    const id = posInt(p.id, 'معرف العميل غير صحيح');

    return this._tx(() => {
      const client = this.conn.prepare('SELECT * FROM clients WHERE id = ? AND is_active = 1').get(id);
      if (!client) throw new BackendError(CODES.NOT_FOUND, 'العميل غير موجود');
      this._assertClientBranch(client, actor);

      const hasSales = this.conn.prepare('SELECT COUNT(*) AS count FROM sales WHERE client_id = ?').get(id);
      // Violent-audit: عميل له أقساط/ولاء/حركات بلا مبيعات أجهزة كان
      // يُحذف فعليًا فيسقط على FK بـ500 — أي ارتباط = حذف ناعم.
      let related = hasSales && hasSales.count > 0;
      if (!related) {
        for (const [table, col] of [['accessory_movements', 'client_id'], ['installment_plans', 'client_id'],
          ['loyalty_transactions', 'client_id'], ['repair_parts_pos_sales', 'client_id']]) {
          try {
            if (this.conn.prepare(`SELECT COUNT(*) c FROM ${table} WHERE ${col} = ?`).get(id).c > 0) { related = true; break; }
          } catch (_e) { /* جدول غائب في نسخة قديمة */ }
        }
      }

      if (related) {
        this.conn.prepare(
          "UPDATE clients SET is_active = 0, deleted_at = datetime('now','localtime') WHERE id = ?"
        ).run(id);
        queueTombstone(this.conn, 'sync_clients', id);

        this._audit('CLIENT_SOFT_DELETE', {
          client_id: id, client_name: client.name, sales_count: hasSales.count, reason: 'has_sales',
        }, actor.userId);

        return { ok: true, softDeleted: true, salesCount: hasSales.count };
      }

      deleteWithTombstones(this.conn, 'client_adjustments', 'client_id = ?', id);
      deleteWithTombstones(this.conn, 'clients', 'id = ?', id);

      this._audit('CLIENT_HARD_DELETE', { client_id: id, client_name: client.name }, actor.userId);
      return { ok: true, softDeleted: false };
    });
  }

  // ══════════════════════════════════════════════════════════════════
  // POST /clients-bulk-import — db.js:12978
  // ══════════════════════════════════════════════════════════════════
  /**
   * استيراد جماعي — **لا يُفشِل الملف كله لسطر واحد**.
   *
   * كل سطر يُعالج وحده: الفاشل يدخل `errors` (أول ٥٠) ويُعدّ في `failed`،
   * والباقي يمرّ. والعدّادات خمسة كما في الأصل: `added` · `updated` ·
   * `skippedExisting` · `skippedNoName` · `failed`.
   *
   * `mode='update'` مع `existingId` يعدّل؛ بلا `mode` أو بـ`add` يتخطّى
   * الموجود (`skippedExisting`) ولا يدوسه. الهاتف المكرّر **لا يُرفض** هنا
   * قصدًا: دفتر عملاء قديم فيه أرقام مكرّرة، ورفض الملف كله لأجلها يمنع
   * استيراد آلاف سجلات سليمة.
   */
  bulkImport(payload = {}, actor = {}) {
    this._denyViewer(actor);
    const p = payload || {};
    const rows = Array.isArray(p.clients) ? p.clients : [];
    const mode = p.mode === 'update' ? 'update' : 'add';
    if (!rows.length) throw new ValidationError('clients', 'clients', 'لا توجد بيانات للاستيراد');

    // ملف اتقرأ بترميز غلط (أسماء كلها �) يُرفض كله — db/import-text.js
    const badText = brokenImportError(rows);
    if (badText) throw new ValidationError('clients', 'clients', badText);

    let added = 0;
    let updated = 0;
    let skippedExisting = 0;
    let skippedNoName = 0;
    let failed = 0;
    const errors = [];

    const insertStmt = this.conn.prepare(`
      INSERT INTO clients(name, phone, address, balance, notes, credit_limit, category, opening_balance, client_type)
      VALUES (@name, @phone, @address, 0, @notes, @credit_limit, @category, @opening_balance, @client_type)
    `);
    const updateStmt = this.conn.prepare(`
      UPDATE clients
      SET name = @name, phone = @phone, address = @address, notes = @notes,
          credit_limit = @credit_limit, category = @category, opening_balance = @opening_balance
      WHERE id = @id
    `);

    return this._tx(() => {
      for (let i = 0; i < rows.length; i++) {
        const c = rows[i] || {};
        try {
          const rawName = (c.name == null ? '' : String(c.name)).trim();
          if (!rawName) { skippedNoName++; continue; }

          const name = sanitizeName(rawName, 100);
          const phone = normalisePhone(c.phone);
          const address = sanitizeText(c.address, 200) || null;
          const notes = sanitizeNotes(c.notes) || null;
          if (c.credit_limit !== undefined && c.credit_limit !== null && c.credit_limit !== ''
              && !isValidMoney(c.credit_limit)) throw new Error('الحد الائتماني غير صالح');
          const creditLimit = num(c.credit_limit, 0);
          const category = sanitizeEnum(c.category, CATEGORIES, 'regular');
          if (c.opening_balance !== undefined && c.opening_balance !== null && c.opening_balance !== ''
              && (strictNum(c.opening_balance) === null || Math.abs(strictNum(c.opening_balance)) > MAX_MONEY)) {
            throw new Error('الرصيد الافتتاحي غير صالح');
          }
          const openingBalance = num(c.opening_balance, 0);
          const existingId = c.existingId ? strictId(c.existingId) : null;
          if (c.existingId && existingId === null) throw new Error('معرف العميل غير صحيح');

          if (existingId) {
            if (mode === 'update') {
              updateStmt.run({
                id: existingId, name, phone, address, notes,
                credit_limit: creditLimit, category, opening_balance: openingBalance,
              });
              updated++;
            } else {
              skippedExisting++;
            }
            continue;
          }

          insertStmt.run({
            name, phone, address, notes,
            credit_limit: creditLimit, category,
            opening_balance: openingBalance, client_type: 'sales',
          });
          added++;
        } catch (e) {
          failed++;
          if (errors.length < 50) errors.push({ index: i, name: c && c.name, error: e && e.message });
        }
      }

      this._audit('CLIENTS_BULK_IMPORT', {
        total: rows.length, added, updated, skippedExisting, skippedNoName, failed,
      }, actor.userId);

      const out = {
        ok: true, added, updated, skippedExisting, skippedNoName, failed, total: rows.length,
      };
      if (errors.length) out.errors = errors;
      return out;
    });
  }

  // ══════════════════════════════════════════════════════════════════
  // GET /client-recent — db.js:13870 · بطاقة العميل السريعة في نقطة البيع
  // ══════════════════════════════════════════════════════════════════
  /**
   * العميل + آخر معاملاته + تنبيه الحد الائتماني.
   *
   * المعاملات من **ثلاثة** مصادر لا واحد: بيع جهاز، بيع إكسسوار، وتحصيل.
   * والرصيد من التعريف الكانوني (`clientBalanceSQL`) لا من جمع محلي — كان
   * هذا الموضع يحسبه يدويًا بلا `client_adjustments` فيخالف شاشة العملاء.
   *
   * @param {{id?:string, limit?:string}} query
   */
  recent(query = {}) {
    const q = query || {};
    // الأصل: الغياب وحده 400؛ أي قيمة أخرى (abc/0/سالب/كسري) تبحث ولا تجد 404.
    if (q.id === null || q.id === undefined || q.id === '') {
      throw new ValidationError('clients', 'id', 'معرف العميل مطلوب');
    }
    const clientId = Number(q.id);
    const limit = Math.min(Number(q.limit) || 5, 20);

    const client = this.conn.prepare(`
      SELECT id, name, phone, credit_limit, category, last_visit, visit_count, opening_balance
      FROM clients WHERE id = ?
    `).get(clientId);
    if (!client) throw new BackendError(CODES.NOT_FOUND, 'العميل غير موجود');

    const balRow = this.conn.prepare(
      `SELECT ${clientBalanceSQL('c')} AS balance FROM clients c WHERE c.id = ?`
    ).get(clientId);
    client.balance = (balRow && balRow.balance) || 0;

    const deviceSales = this.conn.prepare(`
      SELECT s.id, 'device_sale' AS type,
             s.sell_price - s.discount + COALESCE(s.extra_fees, 0) AS amount,
             s.paid_now, s.created_at,
             d.type || ' ' || d.model AS description, s.status
      FROM sales s
      LEFT JOIN devices d ON s.device_id = d.id
      WHERE s.client_id = ?
      ORDER BY s.created_at DESC LIMIT ?
    `).all(clientId, limit);

    const accessorySales = this.conn.prepare(`
      SELECT am.id, 'accessory_sale' AS type, am.total_price AS amount,
             am.paid_amount AS paid_now, am.created_at,
             a.name || ' (' || ABS(am.quantity) || ' قطعة)' AS description,
             'completed' AS status
      FROM accessory_movements am
      LEFT JOIN accessories a ON am.accessory_id = a.id
      WHERE am.client_id = ? AND am.type = 'sale'
      ORDER BY am.created_at DESC LIMIT ?
    `).all(clientId, limit);

    const payments = this.conn.prepare(`
      SELECT id, 'payment' AS type, amount, amount AS paid_now, created_at,
             description, 'completed' AS status
      FROM safe_transactions
      WHERE reference_type = 'client_payment' AND reference_id = ? AND deleted_at IS NULL
      ORDER BY created_at DESC LIMIT ?
    `).all(clientId, limit);

    const transactions = [...deviceSales, ...accessorySales, ...payments]
      .sort((a, b) => new Date(b.created_at) - new Date(a.created_at))
      .slice(0, limit);

    // تنبيه الحد الائتماني عند ٨٠٪ وما فوق — والنصّ يقول «تجاوز» عند ١٠٠٪.
    let creditWarning = null;
    if (client.credit_limit > 0 && client.balance > 0) {
      const usagePercent = (client.balance / client.credit_limit) * 100;
      if (usagePercent >= 80) {
        creditWarning = {
          level: usagePercent >= 100 ? 'exceeded' : 'warning',
          message: usagePercent >= 100
            ? `تجاوز الحد الائتماني (${Math.round(usagePercent)}%)`
            : `اقتراب من الحد الائتماني (${Math.round(usagePercent)}%)`,
          current: client.balance,
          limit: client.credit_limit,
        };
      }
    }

    return { client, transactions, creditWarning };
  }

  // ══════════════════════════════════════════════════════════════════
  // GET /account-adjustments — db.js:13774 · القيود اليدوية على الحساب
  // ══════════════════════════════════════════════════════════════════
  /**
   * قيود التسوية على حساب عميل أو مورد.
   *
   * فرقان مقصودان بين الحسابين:
   *   • **العميل**: من `client_adjustments`، و`deleted_at IS NULL`.
   *   • **المورد**: من `supplier_transactions` بالنوع `adjustment` وحده،
   *     و**باستثناء** `reference_type = 'safe_tx_delete'` — ذاك قيد عكس مسح
   *     حركة خزنة لا قيد يدوي؛ عرضه هنا يجعل حذفه من الشاشة يُرجع الرصيد
   *     الأصلي فيظهر المورد مستلمًا والفلوس في الخزنة.
   *
   * @param {{account_type?:string, account_id?:string, from?:string, to?:string}} query
   */
  adjustments(query = {}) {
    const q = query || {};
    const accountType = sanitizeEnum(q.account_type, ['client', 'supplier'], null);
    if (!accountType) throw new ValidationError('clients', 'account_type', 'نوع الحساب غير صحيح');
    const accountId = Number(q.account_id);
    if (!Number.isInteger(accountId) || accountId <= 0) {
      throw new ValidationError('clients', 'account_id', 'معرف الحساب غير صحيح');
    }

    const args = [];
    if (accountType === 'client') {
      let sql = 'SELECT id, amount, description, created_at, created_by FROM client_adjustments WHERE client_id = ? AND deleted_at IS NULL';
      args.push(accountId);
      if (q.from) { sql += ' AND date(created_at) >= date(?)'; args.push(q.from); }
      if (q.to) { sql += ' AND date(created_at) <= date(?)'; args.push(q.to); }
      sql += ' ORDER BY created_at DESC';
      return this.conn.prepare(sql).all(...args);
    }

    let sql = `SELECT id, amount, notes AS description, created_at, created_by
               FROM supplier_transactions
               WHERE supplier_id = ? AND type = 'adjustment'
                 AND COALESCE(reference_type, '') <> 'safe_tx_delete'`;
    args.push(accountId);
    if (q.from) { sql += ' AND date(created_at) >= date(?)'; args.push(q.from); }
    if (q.to) { sql += ' AND date(created_at) <= date(?)'; args.push(q.to); }
    sql += ' ORDER BY created_at DESC';
    return this.conn.prepare(sql).all(...args);
  }

  // ══════════════════════════════════════════════════════════════════
  // GET /loyalty-transactions — db.js:13354
  // ══════════════════════════════════════════════════════════════════
  /**
   * دفتر نقاط الولاء + الرصيد.
   *
   * الرصيد **مجموع الدفتر** لا العمود المخزّن (`clients.loyalty_points`) —
   * `loyalty.getBalance` (db/loyalty.js:65) يجمع `loyalty_transactions`.
   * الفرق ليس تفصيلًا: العمود المخزّن يُحدَّث بعد الكتابة، وأي كتابة فشلت في
   * منتصفها تتركه متأخرًا؛ والدفتر هو الحقيقة.
   *
   * @param {{client_id?:string, limit?:string}} query
   */
  loyaltyTransactions(query = {}, scopeSql) {
    const q = query || {};
    const clientId = Number(q.client_id);
    if (!Number.isInteger(clientId) || clientId <= 0) {
      throw new ValidationError('clients', 'client_id', 'معرف العميل غير صحيح');
    }
    const limit = Math.min(500, Number(q.limit) || 100);

    // db.js:13358: branchScope('', url) — الصفوف بنطاق العرض، والرصيد
    // مجموع الدفتر كله بلا نطاق (كما في الأصل حرفًا).
    const scope = scopeSql || `branch_id = ${this._branch()}`;
    const transactions = this.conn.prepare(`
      SELECT * FROM loyalty_transactions WHERE ${scope} AND client_id = ?
      ORDER BY created_at DESC, id DESC LIMIT ?
    `).all(clientId, limit);

    const balance = Number(this.conn.prepare(
      'SELECT COALESCE(SUM(points), 0) AS pts FROM loyalty_transactions WHERE client_id = ?'
    ).get(clientId).pts) || 0;

    return { transactions, balance };
  }

  // ══════════════════════════════════════════════════════════════════
  // POST /clients-payment — db.js:13185 · تحصيل من عميل
  // ══════════════════════════════════════════════════════════════════
  /**
   * تحصيل دفعة من عميل مدين — **من صفحة العملاء أو من نقطة البيع**، ولكل
   * منهما مكان كتابة مختلف:
   *
   *   • `from_pos = true`  ⇒ `cash_ledger(kind='in')` — درج الكاشير، و`ref`
   *     هو `client_payment_<id>` فيظهر في التقفيل.
   *   • `from_pos = false` ⇒ `safe_transactions(deposit, debt_collection)` —
   *     الخزنة، بلا أثر على رأس المال أو الربح (`affects_* = 0`): تحصيل دين
   *     ليس إيرادًا، الدين سُجّل إيرادًا وقت البيع.
   *
   * 🔒 القسم الحرج ذرّي (`BEGIN IMMEDIATE`): قراءة الرصيد + الفحص + التسجيل
   *    تحت قفل كتابة واحد — يمنع التحصيل الزائد عن المستحق عند تزامن أكثر من
   *    كاشير (TOCTOU). و`withTransaction` عندنا يبدأ بـ`BEGIN IMMEDIATE` دائمًا.
   *
   * 📝 سبب «استلام من عميل» في نقطة البيع: سطر واحد ومنقّى ومتقصّر، والنص
   *    الافتراضي ليس سببًا. و«فاتورة#<رقم>» تُفصل بمسافة: حذف البيعة يمسح من
   *    `cash_ledger` أي `note` فيها «فاتورة#<رقمها>»، فسبب مثل «باقي فاتورة#12»
   *    كان سيمسح التحصيل نفسه مع البيعة 12.
   *
   * الحارس على المصدر الموحّد `clientBalanceSQL` لا على معادلة محلية — الأصل
   * كان عنده أربع نسخ مختلفة للرقم نفسه.
   */
  payment(payload = {}, actor = {}) {
    this._denyViewer(actor);
    const p = payload || {};
    const id = posInt(p.client_id, 'معرف العميل غير صحيح', 'client_id');
    if (!isValidMoney(p.amount, { positive: true })) {
      throw new ValidationError('clients', 'amount', 'المبلغ غير صحيح');
    }
    const amount = strictNum(p.amount);
    // Violent-audit: طريقة مجهولة كانت تسقط على CHECK فيردّ 500.
    const methodMap = {
      cash: 'cash', card: 'card', transfer: 'transfer', check: 'check',
      bank: 'transfer', wallet: 'card', mobile_wallet: 'card', instapay: 'card', visa: 'card',
    };
    const rawMethod = String(p.payment_method || 'cash').trim().toLowerCase();
    if (!methodMap[rawMethod]) throw new ValidationError('clients', 'payment_method', 'طريقة الدفع غير صحيحة');
    const paymentMethod = methodMap[rawMethod];
    const notes = p.notes || '';
    const fromPOS = p.from_pos === true;

    const posPaymentReason = (raw) => {
      const r = sanitizeNotes(String(raw || '').replace(/\s+/g, ' '), 200).trim().replace(/فاتورة\s*#/g, 'فاتورة #');
      return (r === 'تحصيل من نقطة البيع' || r === 'دفعة من نقطة البيع') ? '' : r;
    };

    const walletTypeMap = {
      cash: 'cash', card: 'mobile_wallet', transfer: 'bank', check: 'bank',
    };
    if (p.wallet_type && !['cash', 'mobile_wallet', 'bank'].includes(p.wallet_type)) {
      throw new ValidationError('clients', 'wallet_type', 'نوع المحفظة غير صحيح');
    }
    const walletType = p.wallet_type || walletTypeMap[paymentMethod] || 'cash';
    const walletId = this._wallet(walletType, p.wallet_id);

    const walletNames = { cash: 'كاش', mobile_wallet: 'محفظة إلكترونية', bank: 'بنك' };
    const dp = this._moneyDp();
    const username = this._actorName(actor);

    const out = this._tx(() => {
      const client = this.conn.prepare('SELECT * FROM clients WHERE id = ?').get(id);
      if (!client) throw new NotFoundError('clients', `العميل #${id}`, 'العميل غير موجود');
      this._assertClientBranch(client, actor);

      const balRow = this.conn.prepare(
        `SELECT ${clientBalanceSQL('c')} AS balance FROM clients c WHERE c.id = ?`
      ).get(id);
      // db.js:13260 — الرصيد خام بلا تقريب: التقريب هنا كان يرفض تحصيل
      // رصيد كسري (100.004) كاملًا ويغيّر new_balance عن الأصل.
      const currentBalance = Number((balRow && balRow.balance) || 0);

      // مجموع التحصيلات السابقة — مطلوب لتوزيع نقاط الولاء FIFO
      const previousPayments = (Number(this.conn.prepare(
        "SELECT COALESCE(SUM(amount), 0) t FROM safe_transactions WHERE reference_type = 'client_payment' AND reference_id = ? AND deleted_at IS NULL"
      ).get(id).t) || 0) + (Number(this.conn.prepare(
        "SELECT COALESCE(SUM(amount), 0) t FROM cash_ledger WHERE kind = 'in' AND ref = ?"
      ).get(`client_payment_${id}`).t) || 0);

      if (currentBalance <= 0) {
        throw new ValidationError('clients', 'client_id', 'هذا العميل ليس لديه رصيد مدين');
      }
      if (amount > currentBalance) {
        throw new ValidationError(
          'clients', 'amount',
          `المبلغ المدخل (${amount.toFixed(dp)}) أكبر من الرصيد المستحق (${currentBalance.toFixed(dp)})`
        );
      }

      let paySource = null;
      if (fromPOS) {
        paySource = { source: 'cash_ledger' };
        const posNote = `تحصيل من العميل في POS: ${client.name} (${walletNames[walletType] || walletType})`;
        const posReason = posPaymentReason(notes);
        paySource.id = this.conn.prepare(`
          INSERT INTO cash_ledger(kind, amount, ref, note, wallet_type, wallet_id, user_id, username)
          VALUES ('in', ?, ?, ?, ?, ?, ?, ?)
        `).run(
          amount, `client_payment_${id}`, posReason ? `${posNote} — ${posReason}` : posNote,
          walletType, walletId, actor.userId || null, actor.username || null
        ).lastInsertRowid;
      } else {
        paySource = { source: 'safe' };
        paySource.id = this.conn.prepare(`
          INSERT INTO safe_transactions(type, sub_type, amount, category, description, payment_method, wallet_type, wallet_id, reference_type, reference_id, affects_capital, affects_profit, created_by)
          VALUES ('deposit', 'debt_collection', ?, 'تحصيل ديون', ?, ?, ?, ?, 'client_payment', ?, 0, 0, ?)
        `).run(
          amount, notes || `تحصيل من العميل: ${client.name}`, paymentMethod,
          walletType, walletId, id, username
        ).lastInsertRowid;
      }

      // التحصيل ينزل على تذاكر الصيانة المفتوحة (الأقدم أولًا، أو ما حدده الكاشير)
      let allocations;
      try {
        allocations = repairAllocations.allocateClientPayment(this.conn, {
          clientId: id,
          amount,
          source: paySource.source,
          sourceId: paySource.id,
          plan: Array.isArray(p.allocations) ? p.allocations : undefined,
          createdBy: username,
        });
      } catch (e) {
        throw new ValidationError('clients', 'allocations', e.message);
      }

      // ⭐ نقاط الولاء على الدين المحصّل — توزيع FIFO على الفواتير المفتوحة
      loyalty.accrueOnClientPayment(this.conn, {
        clientId: id,
        amount,
        priorPayments: previousPayments,
        paymentRef: null,
        userId: actor.userId || null,
        username: actor.username || null,
      });

      return { currentBalance, allocations };
    });

    // db.js:13323 — logAudit بلا userId (NULL في السجل) حرفًا.
    this._audit('CLIENT_PAYMENT', {
      client_id: id,
      amount,
      previous_balance: out.currentBalance,
      wallet_id: walletId,
      wallet_type: walletType,
      from_pos: fromPOS,
    }, null);

    return {
      ok: true,
      new_balance: Math.max(0, out.currentBalance - amount),
      from_pos: fromPOS,
      repair_allocations: out.allocations,
    };
  }

  // ══════════════════════════════════════════════════════════════════
  // POST /clients-payout — db.js:13483 · دفع لعميل (رصيد دائن)
  // ══════════════════════════════════════════════════════════════════
  /**
   * عكس التحصيل: عميل رصيده **دائن** (سالب) يُرد له الفرق نقدًا.
   *
   * حارسان لا واحد، وكلاهما داخل المعاملة:
   *   • `currentBalance >= 0` ⇒ لا رصيد دائن ⇒ 400.
   *   • المبلغ > |الرصيد الدائن| ⇒ 400.
   *   • كفاية رصيد المحفظة (سياسة `safeNegativePolicy = 'block'`) ⇒ 400،
   *     قبل أي كتابة — وإلا خرجت خزنة سالبة.
   *
   * الحركة `withdrawal / client_payout` بلا أثر على رأس المال أو الربح.
   */
  payout(payload = {}, actor = {}) {
    this._denyViewer(actor);
    const p = payload || {};
    const id = posInt(p.client_id, 'معرف العميل غير صحيح', 'client_id');
    if (!isValidMoney(p.amount, { positive: true })) {
      throw new ValidationError('clients', 'amount', 'المبلغ غير صحيح');
    }
    const amount = strictNum(p.amount);
    const notes = p.notes ? sanitizeNotes(p.notes) : '';
    if (p.wallet_type && !['cash', 'mobile_wallet', 'bank'].includes(p.wallet_type)) {
      throw new ValidationError('clients', 'wallet_type', 'نوع المحفظة غير صحيح');
    }
    const walletType = p.wallet_type || 'cash';
    const walletId = this._wallet(walletType, p.wallet_id);

    const dp = this._moneyDp();
    const walletNamesPayout = {
      cash: 'الكاش', mobile_wallet: 'المحفظة الإلكترونية', bank: 'الحساب البنكي',
    };
    const username = this._actorName(actor);

    const currentBalance = this._tx(() => {
      const client = this.conn.prepare('SELECT * FROM clients WHERE id = ?').get(id);
      if (!client) throw new NotFoundError('clients', `العميل #${id}`, 'العميل غير موجود');
      this._assertClientBranch(client, actor);

      const balRow = this.conn.prepare(
        `SELECT ${clientBalanceSQL('c')} AS balance FROM clients c WHERE c.id = ?`
      ).get(id);
      // db.js:13525 — خام بلا تقريب كما في التحصيل.
      const balance = Number((balRow && balRow.balance) || 0);

      if (balance >= 0) {
        throw new ValidationError('clients', 'client_id', 'هذا العميل ليس لديه رصيد دائن');
      }
      const creditAmount = Math.abs(balance);
      if (amount > creditAmount) {
        throw new ValidationError(
          'clients', 'amount',
          `المبلغ المدخل (${amount.toFixed(dp)}) أكبر من الرصيد الدائن (${creditAmount.toFixed(dp)})`
        );
      }

      const available = walletAvailable(this.conn, walletType, walletId, this._branch(), dp);
      if (safeNegativeBlocked(this.conn) && amount > available) {
        throw new ValidationError(
          'clients', 'amount',
          `رصيد ${walletNamesPayout[walletType] || 'المحفظة'} غير كافٍ. الرصيد الحالي: ${available.toFixed(dp)} ج.م، المطلوب: ${amount.toFixed(dp)} ج.م`
        );
      }

      this.conn.prepare(`
        INSERT INTO safe_transactions(type, sub_type, amount, category, description, payment_method, wallet_type, wallet_id, reference_type, reference_id, affects_capital, affects_profit, created_by)
        VALUES ('withdrawal', 'client_payout', ?, 'دفع للعميل', ?, ?, ?, ?, 'client_payout', ?, 0, 0, ?)
      `).run(
        amount, notes || `دفع للعميل: ${client.name}`, walletType,
        walletType, walletId, id, username
      );

      return balance;
    });

    // db.js:13563 — logAudit بلا userId حرفًا.
    this._audit('CLIENT_PAYOUT', {
      client_id: id,
      amount,
      previous_balance: currentBalance,
      wallet_id: walletId,
      wallet_type: walletType,
    }, null);

    return { ok: true, new_balance: currentBalance + amount };
  }

  // ══════════════════════════════════════════════════════════════════
  // POST /loyalty-redeem — db.js:13366 · استبدال نقاط كخصم على فاتورة
  // ══════════════════════════════════════════════════════════════════
  /**
   * استبدال نقاط الولاء كخصم على فاتورة **مسجَّلة بالفعل**.
   *
   * ⚠️ السقف يُحسب على النقاط التي ستُمنح فعلًا لا المطلوبة، وإلا لو قُلّمت
   *    صار الخصم أكبر من النسبة المسموحة من الفاتورة الحقيقية. الفاتورة
   *    المسجّلة (`netRecorded`) أصلًا مخصوم منها قيمة النقاط، يعني:
   *      الإجمالي = netRecorded + قيمة_الخصم
   *    والشرط: قيمة_الخصم ≤ نسبة × الإجمالي
   *    نحلّها: قيمة_الخصم ≤ نسبة × netRecorded ÷ (1 − نسبة)
   *
   * نُقلّم بدل أن نرفض — الفاتورة سُجّلت خلاص، والرفض سيترك خصمًا بلا مقابل.
   * والتكرار محمي بفهرس `ux_loyalty_once`: `insertLoyaltyTx` يرجّع `null`
   * فنردّ `duplicate: true` بنقاط القيد السابق بدل خصم ثانٍ.
   */
  loyaltyRedeem(payload = {}, actor = {}) {
    this._denyViewer(actor);
    const p = payload || {};
    const clientId = strictId(p.client_id);
    if (clientId === null) {
      throw new ValidationError('clients', 'client_id', 'معرف العميل غير صحيح');
    }
    const invoiceNumber = sanitizeText(p.invoice_number || '', 50);
    const requested = strictId(p.points) || 0;

    if (!invoiceNumber) throw new ValidationError('clients', 'invoice_number', 'رقم الفاتورة مطلوب');
    if (requested <= 0) throw new ValidationError('clients', 'points', 'عدد النقاط غير صحيح');

    const result = this._tx(() => {
      const cfg = loyalty.getLoyaltyConfig(this.conn);
      if (!cfg.enabled) throw new ValidationError('clients', 'client_id', 'نظام نقاط الولاء غير مفعّل');

      const balance = loyalty.getBalance(this.conn, clientId);
      if (balance < cfg.minRedeemPoints) {
        throw new ValidationError(
          'clients', 'points',
          `الحد الأدنى للاستبدال ${cfg.minRedeemPoints} نقطة (الرصيد ${balance})`
        );
      }

      // صافي الفاتورة المسجّل فعلًا (خصم الولاء متطبّق عليه من الواجهة)
      const netSales = Number(this.conn.prepare(`
        SELECT COALESCE(SUM(sell_price - discount), 0) AS t
        FROM sales WHERE invoice_number = ? AND status = 'completed'
      `).get(invoiceNumber).t) || 0;
      const netAcc = Number(this.conn.prepare(`
        SELECT COALESCE(SUM(total_price), 0) AS t
        FROM accessory_movements
        WHERE invoice_number = ? AND type = 'sale' AND (status IS NULL OR status != 'returned')
      `).get(invoiceNumber).t) || 0;
      const netParts = Number(this.conn.prepare(`
        SELECT COALESCE(SUM(total_price), 0) AS t
        FROM repair_parts_pos_sales
        WHERE ${this._own('')} AND invoice_number = ? AND (status IS NULL OR status != 'returned')
      `).get(invoiceNumber).t) || 0;

      const netRecorded = netSales + netAcc + netParts;
      if (netRecorded <= 0) throw new BackendError(CODES.NOT_FOUND, 'الفاتورة غير موجودة أو مرتجعة', { route: 'clients' });

      const m = cfg.maxRedeemPct / 100;
      const maxValue = m >= 1 ? Infinity : (m * netRecorded) / (1 - m);

      let points = Math.min(requested, balance);
      if (cfg.pointValue > 0 && Number.isFinite(maxValue)) {
        points = Math.min(points, Math.floor(maxValue / cfg.pointValue));
      }
      if (points <= 0) {
        throw new ValidationError('clients', 'points', 'لا توجد نقاط قابلة للاستبدال على هذه الفاتورة');
      }

      const txId = loyalty.insertLoyaltyTx(this.conn, {
        clientId,
        kind: 'redeem',
        points: -points,
        refType: 'invoice',
        refId: invoiceNumber,
        amountEgp: points * cfg.pointValue,
        rateUsed: cfg.pointValue,
        note: `استبدال نقاط على فاتورة ${invoiceNumber}`,
        userId: actor.userId || null,
        username: actor.username || null,
      });

      // insertLoyaltyTx ترجع null لو الفهرس الفريد منع التكرار (طلب متكرر)
      if (txId === null) {
        const prev = this.conn.prepare(`
          SELECT points FROM loyalty_transactions
          WHERE kind = 'redeem' AND ref_type = 'invoice' AND ref_id = ?
        `).get(invoiceNumber);
        return {
          duplicate: true,
          points: Math.abs(Number((prev && prev.points) || 0)),
          value: 0,
          balance: loyalty.getBalance(this.conn, clientId),
        };
      }

      return {
        duplicate: false,
        points,
        value: points * cfg.pointValue,
        clamped: points < requested,
        balance: loyalty.getBalance(this.conn, clientId),
      };
    });

    this._audit('LOYALTY_REDEEM', {
      client_id: clientId, invoice_number: invoiceNumber, requested, applied: result.points,
    }, null); // الأصل: logAudit بلا userId (db.js:13450) — القيد غير منسوب
    void actor;

    return Object.assign({ ok: true }, result);
  }

  // ══════════════════════════════════════════════════════════════════
  // POST /loyalty-adjust — db.js:13455 · تسوية يدوية (إضافة/خصم نقاط)
  // ══════════════════════════════════════════════════════════════════
  /**
   * تسوية يدوية للمدير. `points` بإشارتها: موجب يضيف، سالب يخصم — لا حقل
   * `effect` هنا (خلافًا لقيود الحساب).
   */
  loyaltyAdjust(payload = {}, actor = {}) {
    this._denyViewer(actor);
    const p = payload || {};
    const clientId = strictId(p.client_id);
    if (clientId === null) {
      throw new ValidationError('clients', 'client_id', 'معرف العميل غير صحيح');
    }
    const rawPoints = strictNum(p.points);
    const points = rawPoints !== null && Number.isInteger(rawPoints) ? rawPoints : 0;
    if (Math.abs(points) > 1000000) {
      throw new ValidationError('clients', 'points', 'عدد النقاط أكبر من المسموح');
    }
    const note = sanitizeText(p.note || '', 200);
    if (!points) throw new ValidationError('clients', 'points', 'عدد النقاط غير صحيح');

    const client = this.conn.prepare('SELECT id, branch_id FROM clients WHERE id = ?').get(clientId);
    if (!client) throw new BackendError(CODES.NOT_FOUND, 'العميل غير موجود', { route: 'clients' });
    this._assertClientBranch(client, actor);

    // داخل معاملة — insertLoyaltyTx تكتب قيدًا وتحدّث الرصيد المخزّن كخطوتين
    this._tx(() => {
      loyalty.insertLoyaltyTx(this.conn, {
        clientId,
        kind: 'adjust',
        points,
        refType: 'manual',
        refId: null,
        note: note || (points > 0 ? 'تسوية إضافة نقاط' : 'تسوية خصم نقاط'),
        userId: actor.userId || null,
        username: actor.username || null,
      });
    });

    this._audit('LOYALTY_ADJUST', { client_id: clientId, points, note }, null); // db.js:13478 بلا userId
    return { ok: true, balance: loyalty.getBalance(this.conn, clientId) };
  }

  // ══════════════════════════════════════════════════════════════════
  // POST /account-adjustment-add — db.js:13717 · قيد يدوي على حساب
  // ══════════════════════════════════════════════════════════════════
  /**
   * قيد يدوي بلا خزينة: `effect` = increase|decrease، والإشارة تُطبَّق هنا
   * لا في الشاشة.
   *
   * فرقان جوهريان بين الطرفين:
   *   • **العميل**: صف في `client_adjustments` فقط. الرصيد **يُشتق** من
   *     `clientBalanceSQL` فيصحّح نفسه تلقائيًا — لا عمود مخزّن يُحدَّث.
   *   • **المورد**: `supplier_transactions(adjustment)` **و** عمود
   *     `suppliers.balance` المخزّن، في معاملة واحدة. تحديث العمود وحده أو
   *     القيد وحده يترك رصيدين مختلفين لنفس المورد.
   *
   * 🔐 الأصل يفحص صلاحية الطرف نفسه (عميل ≠ مورد) فوق صلاحية المسار العامة
   *    (`account-adjustment-add` تقبل `clients` أو `suppliers`). هذه الشريحة
   *    لا تملك الجلسة الكاملة، فالبوابة في `elos-db.js` هي التي تُطبّق الفحص
   *    العام؛ والفحص النوعي يبقى مسؤولية البوابة أيضًا لأنها هي التي ترى
   *    `session.permissions`. ما يُفرض هنا هو ما لا تراه البوابة: الدور.
   */
  adjustmentAdd(payload = {}, actor = {}) {
    if (actor && String(actor.role) === 'viewer') {
      throw new ForbiddenError('clients', 'ليس لديك صلاحية لإضافة قيد');
    }
    const p = payload || {};
    const accountType = sanitizeEnum(p.account_type, ['client', 'supplier'], null);
    if (!accountType) throw new ValidationError('clients', 'account_type', 'نوع الحساب غير صحيح');
    const accountId = posInt(p.account_id, 'معرف الحساب غير صحيح', 'account_id');
    // Violent-audit: مبلغ ضخم (1e15) دخل الدين، وeffect مجهول صار
    // increase صامتًا فيزيد الدين بدل أن يُرفض.
    if (!isValidMoney(p.amount, { positive: true })) {
      throw new ValidationError('clients', 'amount', 'المبلغ غير صحيح');
    }
    const rawAmount = strictNum(p.amount);
    if (p.effect !== undefined && p.effect !== null && p.effect !== ''
        && !['increase', 'decrease'].includes(String(p.effect).trim().toLowerCase())) {
      throw new ValidationError('clients', 'effect', 'اتجاه القيد غير صحيح');
    }
    const effect = sanitizeEnum(p.effect, ['increase', 'decrease'], 'increase');
    const signedAmount = effect === 'increase' ? rawAmount : -rawAmount;
    const description = sanitizeNotes(p.description) || 'قيد يدوي';
    const createdBy = (actor && actor.username) ? String(actor.username) : 'system';

    if (accountType === 'client') {
      const client = this.conn.prepare('SELECT * FROM clients WHERE id = ? AND is_active = 1').get(accountId);
      if (!client) throw new NotFoundError('clients', `العميل #${accountId}`, 'العميل غير موجود');
      this._assertClientBranch(client, actor);
      const info = this.conn.prepare(`
        INSERT INTO client_adjustments(client_id, amount, description, created_by)
        VALUES (?, ?, ?, ?)
      `).run(accountId, signedAmount, description, createdBy);
      this._audit('CLIENT_ADJUSTMENT', { client_id: accountId, amount: signedAmount, description }, actor.userId);
      return { ok: true, id: Number(info.lastInsertRowid) };
    }

    // ===== المورد: قيد في الدفتر + تحديث الرصيد المخزَّن ذرّيًا =====
    const balanceAfter = this._tx(() => {
      const supplier = this.conn.prepare('SELECT * FROM suppliers WHERE id = ?').get(accountId);
      if (!supplier) throw new NotFoundError('clients', `المورد #${accountId}`, 'المورد غير موجود');
      const boundSup = Number(actor && actor.branchId) || 0;
      if (boundSup && Number(supplier.branch_id) !== boundSup) {
        throw new NotFoundError('clients', `المورد #${accountId}`, 'المورد غير موجود');
      }
      const balanceBefore = Number(supplier.balance) || 0;
      const after = balanceBefore + signedAmount; // db.js:13758 خام بلا تقريب
      this.conn.prepare('UPDATE suppliers SET balance = ? WHERE id = ?').run(after, accountId);
      this.conn.prepare(`
        INSERT INTO supplier_transactions(supplier_id, type, amount, balance_before, balance_after, notes, created_by)
        VALUES (?, 'adjustment', ?, ?, ?, ?, ?)
      `).run(accountId, signedAmount, balanceBefore, after, description, createdBy);
      return after;
    });

    this._audit('SUPPLIER_ADJUSTMENT', {
      supplier_id: accountId, amount: signedAmount, description,
    }, actor.userId);
    return { ok: true, balance_after: balanceAfter };
  }

  // ══════════════════════════════════════════════════════════════════
  // POST /account-adjustment-delete — db.js:13812 · حذف/عكس قيد يدوي
  // ══════════════════════════════════════════════════════════════════
  /**
   * **العميل**: حذف ناعم (`deleted_at`) — الرصيد يُشتق فيتصحّح تلقائيًا.
   * **المورد**: عكس القيد (تحديث الرصيد + حذف صف القيد بشاهد سحابي) ذرّيًا.
   *
   * 🛡️ قيد `safe_tx_delete` **لا يُحذف من هنا**: هو عكس مسح حركة خزنة لا قيد
   *    يدوي؛ مسحه يُرجع الرصيد الأصلي فيظهر المورد مستلمًا والفلوس في الخزنة.
   *    وكذلك قيد سداد تحويل آجل — يُعكس من صفحة التحويلات حتى يرجع الدين
   *    ومحفظة التحويلات معًا.
   */
  adjustmentDelete(payload = {}, actor = {}) {
    if (actor && String(actor.role) === 'viewer') {
      throw new ForbiddenError('clients', 'ليس لديك صلاحية لحذف قيد');
    }
    const p = payload || {};
    const accountType = sanitizeEnum(p.account_type, ['client', 'supplier'], null);
    if (!accountType) throw new ValidationError('clients', 'account_type', 'نوع الحساب غير صحيح');
    const entryId = posInt(p.id, 'معرف القيد غير صحيح', 'id');

    if (accountType === 'client') {
      const row = this.conn.prepare('SELECT * FROM client_adjustments WHERE id = ? AND deleted_at IS NULL').get(entryId);
      if (!row) throw new NotFoundError('clients', `القيد #${entryId}`, 'القيد غير موجود');
      // 🔐 عزل فروع: قيد عميل فرع آخر غير موجود لمستخدم مربوط بفرع.
      const boundDel = Number(actor && actor.branchId) || 0;
      if (boundDel) {
        const owner = this.conn.prepare('SELECT branch_id FROM clients WHERE id = ?').get(row.client_id);
        if (!owner || Number(owner.branch_id) !== boundDel) {
          throw new NotFoundError('clients', `القيد #${entryId}`, 'القيد غير موجود');
        }
      }
      // 💸 سداد تحويل آجل: مسحه من هنا كان سيرجّع الدين ويسيب الفلوس في محفظة التحويلات
      if (this._isTransferRepayAdjustment(entryId)) {
        throw new ValidationError(
          'clients', 'id',
          'القيد ده سداد تحويل آجل — اعكسه من صفحة التحويلات عشان الدين ومحفظة التحويلات يرجعوا مع بعض'
        );
      }
      this.conn.prepare("UPDATE client_adjustments SET deleted_at = datetime('now','localtime') WHERE id = ?").run(entryId);
      this._audit('CLIENT_ADJUSTMENT_DELETE', {
        id: entryId, client_id: row.client_id, amount: row.amount,
      }, actor.userId);
      return { ok: true };
    }

    const res = this._tx(() => {
      const row = this.conn.prepare(
        "SELECT * FROM supplier_transactions WHERE id = ? AND type = 'adjustment' AND COALESCE(reference_type, '') <> 'safe_tx_delete'"
      ).get(entryId);
      if (!row) throw new NotFoundError('clients', `القيد #${entryId}`, 'القيد غير موجود');
      const supplier = this.conn.prepare('SELECT * FROM suppliers WHERE id = ?').get(row.supplier_id);
      if (!supplier) throw new NotFoundError('clients', `المورد #${row.supplier_id}`, 'المورد غير موجود');
      const boundSupDel = Number(actor && actor.branchId) || 0;
      if (boundSupDel && Number(supplier.branch_id) !== boundSupDel) {
        throw new NotFoundError('clients', `القيد #${entryId}`, 'القيد غير موجود');
      }
      const balanceAfter = (Number(supplier.balance) || 0) - (Number(row.amount) || 0); // db.js:13850 خام
      this.conn.prepare('UPDATE suppliers SET balance = ? WHERE id = ?').run(balanceAfter, row.supplier_id);
      deleteWithTombstones(this.conn, 'supplier_transactions', 'id = ?', entryId);
      return { supplier_id: row.supplier_id, amount: row.amount, balanceAfter };
    });

    this._audit('SUPPLIER_ADJUSTMENT_DELETE', {
      id: entryId, supplier_id: res.supplier_id, amount: res.amount,
    }, actor.userId);
    return { ok: true, balance_after: res.balanceAfter };
  }

  // ══════════════════════════════════════════════════════════════════
  // POST /account-receipt · /account-disbursement — db.js:13607
  // قبض/صرف نقدي على حساب عميل أو مورد من كشف الحساب.
  // ══════════════════════════════════════════════════════════════════
  /**
   * كان الزرّان ميّتين: الشاشة تبني المسار بمتغيّر
   * (`'elos-db://' + route`) فلم يره كاشف المطابقة الحرفي، ولا معالج
   * مسجَّلًا أصلًا ⇒ 501 ولا مال يتحرك.
   *
   * دلالة الأصل: قبض العميل إيداع خزنة `client_receipt` بمرجع
   * `client_payment` (فيراه رصيد العميل المشتق) + توزيع تذاكر الصيانة
   * FIFO + نقاط ولاء؛ صرف العميل سحب `client_disbursement` بمرجع
   * `client_payout`. المورد: إيداع/سحب خزنة + `suppliers.balance`
   * (+قبض/−صرف) + صف دفتر (`receipt`/`payment`) ذرّيًا.
   *
   * 🔐 عزل الفروع (انحراف أمني مقصود عن الأصل غير المنضبط): الحساب
   * يجب أن يكون على فرع الجلسة/الجهاز وإلا 404 — لا تأكيد لوجود
   * حساب فرع آخر. الصرف محروس بكفاية المحفظة عند منع السالب.
   */
  accountCashEntry(kind, payload = {}, actor = {}) {
    this._denyViewer(actor);
    if (kind !== 'receipt' && kind !== 'disbursement') {
      throw new ValidationError('clients', 'kind', 'نوع العملية غير صحيح');
    }
    const p = payload || {};
    const accountType = sanitizeEnum(p.account_type, ['client', 'supplier'], null);
    if (!accountType) throw new ValidationError('clients', 'account_type', 'نوع الحساب غير صحيح');
    const accountId = posInt(p.account_id, 'معرف الحساب غير صحيح', 'account_id');
    if (!isValidMoney(p.amount, { positive: true })) {
      throw new ValidationError('clients', 'amount', 'المبلغ غير صحيح');
    }
    const amount = strictNum(p.amount);
    const notes = p.notes ? sanitizeNotes(p.notes, 500) : '';
    if (p.wallet_type && !['cash', 'mobile_wallet', 'bank'].includes(p.wallet_type)) {
      throw new ValidationError('clients', 'wallet_type', 'نوع المحفظة غير صحيح');
    }
    const walletType = p.wallet_type || 'cash';
    const walletId = this._wallet(walletType, p.wallet_id);
    const dp = this._moneyDp();
    const username = this._actorName(actor);
    const branch = Number(actor && actor.branchId) || this._branch();
    const receipt = kind === 'receipt';
    const paymentMethod = { cash: 'cash', mobile_wallet: 'card', bank: 'transfer' }[walletType];

    // فحص وجود/فرع قبل حارس المحفظة: حساب فرع آخر يجب أن يردّ 404
    // دائمًا، لا 400 كفاية محفظة يكشف ترتيب الفحوص.
    if (accountType === 'client') {
      const c = this.conn.prepare('SELECT branch_id FROM clients WHERE id = ? AND is_active = 1').get(accountId);
      if (!c || Number(c.branch_id) !== branch) {
        throw new NotFoundError('clients', `العميل #${accountId}`, 'العميل غير موجود');
      }
    } else {
      const sup = this.conn.prepare('SELECT branch_id FROM suppliers WHERE id = ?').get(accountId);
      if (!sup || Number(sup.branch_id) !== branch) {
        throw new NotFoundError('clients', `المورد #${accountId}`, 'المورد غير موجود');
      }
    }

    const out = this._tx(() => {
      if (!receipt && safeNegativeBlocked(this.conn)) {
        const available = walletAvailable(this.conn, walletType, walletId, this._branch(), dp);
        if (amount > available) {
          throw new ValidationError(
            'clients', 'amount',
            `رصيد المحفظة غير كافٍ. الرصيد الحالي: ${available.toFixed(dp)} ج.م، المطلوب: ${amount.toFixed(dp)} ج.م`
          );
        }
      }

      if (accountType === 'client') {
        const client = this.conn.prepare('SELECT * FROM clients WHERE id = ? AND is_active = 1').get(accountId);
        if (!client || Number(client.branch_id) !== branch) {
          throw new NotFoundError('clients', `العميل #${accountId}`, 'العميل غير موجود');
        }
        const previousPayments = receipt ? (Number(this.conn.prepare(
          "SELECT COALESCE(SUM(amount), 0) t FROM safe_transactions WHERE reference_type = 'client_payment' AND reference_id = ? AND deleted_at IS NULL"
        ).get(accountId).t) || 0) + (Number(this.conn.prepare(
          "SELECT COALESCE(SUM(amount), 0) t FROM cash_ledger WHERE kind = 'in' AND ref = ?"
        ).get(`client_payment_${accountId}`).t) || 0) : 0;
        const info = this.conn.prepare(`
          INSERT INTO safe_transactions(type, sub_type, amount, category, description, payment_method, wallet_type, wallet_id, reference_type, reference_id, affects_capital, affects_profit, created_by)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, ?)
        `).run(
          receipt ? 'deposit' : 'withdrawal',
          receipt ? 'client_receipt' : 'client_disbursement',
          amount,
          receipt ? 'قبض من عميل' : 'صرف لعميل',
          notes || (receipt ? `قبض من العميل: ${client.name}` : `صرف للعميل: ${client.name}`),
          paymentMethod, walletType, walletId,
          receipt ? 'client_payment' : 'client_payout', accountId, username
        );
        if (receipt) {
          repairAllocations.allocateClientPayment(this.conn, {
            clientId: accountId, amount, source: 'safe',
            sourceId: Number(info.lastInsertRowid), createdBy: username,
          });
          loyalty.accrueOnClientPayment(this.conn, {
            clientId: accountId, amount, priorPayments: previousPayments,
            paymentRef: null, userId: actor.userId || null, username: actor.username || null,
          });
        }
        return { name: client.name };
      }

      const supplier = this.conn.prepare('SELECT * FROM suppliers WHERE id = ?').get(accountId);
      if (!supplier || Number(supplier.branch_id) !== branch) {
        throw new NotFoundError('clients', `المورد #${accountId}`, 'المورد غير موجود');
      }
      const balanceBefore = Number(supplier.balance) || 0;
      const balanceAfter = receipt ? balanceBefore + amount : balanceBefore - amount;
      this.conn.prepare(`
        INSERT INTO safe_transactions(type, sub_type, amount, category, description, payment_method, wallet_type, wallet_id, reference_type, reference_id, affects_capital, affects_profit, created_by)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, ?)
      `).run(
        receipt ? 'deposit' : 'withdrawal',
        receipt ? 'supplier_receipt' : 'supplier_disbursement',
        amount,
        receipt ? 'قبض من مورد' : 'صرف لمورد',
        notes || (receipt ? `قبض من المورد: ${supplier.name}` : `صرف للمورد: ${supplier.name}`),
        paymentMethod, walletType, walletId,
        receipt ? 'supplier_receipt' : 'supplier_disbursement', accountId, username
      );
      this.conn.prepare('UPDATE suppliers SET balance = ? WHERE id = ?').run(balanceAfter, accountId);
      this.conn.prepare(`
        INSERT INTO supplier_transactions(supplier_id, type, amount, balance_before, balance_after, payment_method, notes, created_by)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        accountId, receipt ? 'receipt' : 'payment', amount,
        balanceBefore, balanceAfter, paymentMethod, notes, username
      );
      return { name: supplier.name, balance_after: balanceAfter };
    });

    this._audit(receipt ? 'ACCOUNT_RECEIPT' : 'ACCOUNT_DISBURSEMENT', {
      account_type: accountType, account_id: accountId, amount,
      wallet_id: walletId, wallet_type: walletType,
    }, actor.userId);
    return { ok: true, success: true, ...out };
  }

  /**
   * `transferDeferredRepay.isRepayAdjustment` — db/transfer-deferred-repay.js:239
   * حرفًا: القيد سدادُ تحويلٍ آجل إن وُجدت حركة محفظة بـ`ref = 'deferred_repay_<id>'`.
   * الربط بالحركة لا بنصّ الوصف: الوصف قد يُحرَّر، والحركة هي الدليل.
   */
  _isTransferRepayAdjustment(adjustmentId) {
    try {
      const row = this.conn.prepare(
        "SELECT 1 AS hit FROM transfer_wallet_movements WHERE ref = ? LIMIT 1"
      ).get(`deferred_repay_${Number(adjustmentId)}`);
      return !!row;
    } catch (_e) {
      return false;
    }
  }
}

module.exports = { ClientBackend, CATEGORIES, CLIENT_TYPES, arNorm, normalisePhone };
