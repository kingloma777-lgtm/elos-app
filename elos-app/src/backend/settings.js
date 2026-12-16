'use strict';

/**
 * ⚙️ الإعدادات — النطاق والكتابة وفئات المصروفات.
 *
 * المرجع:
 *   `D:\elos-full\db\context.js:442-515`  BRANCH_SCOPED_SETTINGS · currentBranchId
 *                                          · settingScope · readSetting · writeSetting
 *   `D:\elos-full\db.js:23987`            POST /settings  (دفعة مفاتيح)
 *   `D:\elos-full\db.js:24053`            PUT  /settings/:key
 *   `D:\elos-full\db.js:19133-19159`      فئات المصروفات: قائمة · إضافة · تعطيل
 *
 * ═══ لماذا النطاق مهم ═══
 * كل مفتاح يُكتب في نطاقه: إعدادات الشركة على `branch_id = 0`، وإعدادات
 * **العتاد** على رقم الفرع — فتغيير طابعة في فرع لا يغيّرها عند الباقين.
 * وهذا ليس تفصيلًا: مفتاح واحد في النطاق الخطأ يُزامَن لكل الفروع (الإعدادات
 * تتزامن بشرط `branch_id = 0`)، فيصير جهاز فرع يطبع على طابعة فرع آخر.
 *
 * ═══ قيد UNIQUE ═══
 * `ON CONFLICT (branch_id, key)` لا `(key)`: القيد القديم أُزيل في Migration
 * 139، و SQLite يرمي استثناءً على أي `ON CONFLICT` يسمّي عمودًا بلا فهرس
 * فريد مطابق.
 *
 * ═══ مفتاح PUT لا يُؤخذ من المسار المطبَّع ═══
 * الأصل يحذّر (db.js:24062): المسار عندهم مُطبَّع إلى أحرف صغيرة، فـ
 * `settings/companyName` كان يُقرأ «companyname» — مفتاح آخر يُكتب ولا يقرأه
 * أحد، والمسار يرجّع 200 كأنه نجح. هنا `ctx.params.id` يأتي من المسار الخام
 * (`raw: true` في الموزِّع)، و`p.key` من الجسم يتقدّم عليه — نفس ترتيب الأصل.
 */

const { ValidationError, NotFoundError, ForbiddenError } = require('./errors');
const { withTransaction } = require('./tx');
const { reqStr, num, posInt } = require('./text');
const country = require('./country');

/**
 * المفاتيح التي تُكتب على **الفرع** لا على الشركة — 35 مفتاحًا، منقولة كما هي
 * من `db/context.js:442`. ترتيبها هناك مقصود (مجموعات بتعليقاتها)، وهنا
 * مجموعات لا قائمة واحدة بلا سبب.
 */
const BRANCH_SCOPED_SETTINGS = new Set([
  // 🖨️ الطابعات — كل جهاز بطابعته
  'printerDeviceName', 'printerSilentMode', 'printerAutoCut', 'printerFontSize',
  'printerPaperWidth', 'printerShowDetails', 'printerSilentBodyWidth',
  'barcodePrinterDeviceName', 'barcodePrinterSilentMode', 'a4PrinterDeviceName',
  'repairLabelOffsetMm', 'repairLabelSize', 'posInvoicePaper', 'repairInvoicePaper',
  // 🔔 التنبيهات والنسخ الاحتياطي — لكل جهاز
  'autoBackup', 'notifications', 'sounds', 'salesNotif', 'stockNotif', 'reminderNotif',
  // 🌐 الشبكة والواتساب
  'network_pairing_pin', 'connected_clients', 'whatsappConnectedNumber',
  // 📱 حساب الموبايل لكل فرع
  'mobile_link_email', 'mobile_link_password', 'mobile_link_password_hash',
  'mobile_link_shop_id', 'mobile_machine_id', 'mobile_link_qr_token_hash',
  'mobile_link_qr_expires_at', 'mobile_link_invites',
  // ☁️ حالة الرفع السحابي — لكل جهاز
  'cloud_backup_last_hash', 'cloud_backup_last_at', 'cloud_backup_last_status',
  // 🔓 درج الكاش
  'cashDrawerPrinter', 'cashDrawerCommand', 'cashDrawerCustom',
  // 👻 «نضّف السحابة» — للجهاز الذي دُوس عليه فقط
  'syncCloudCleanupRequestedAt', 'syncCloudCleanupConfirmedAt',
]);

/** فرع الجهاز الحالي (من `sync_control`). 1 لو أي شيء أخطأ — الافتراضي الآمن. */
function currentBranchId(db) {
  try {
    const r = db.prepare('SELECT branch_id FROM sync_control WHERE id = 1').get();
    return (r && r.branch_id) || 1;
  } catch (_) { return 1; }
}

/** نطاق المفتاح: 0 = الشركة كلها · رقم الفرع = هذا الفرع فقط */
function settingScope(key, db, actorBranchId) {
  if (!BRANCH_SCOPED_SETTINGS.has(key)) return 0;
  const bound = Number(actorBranchId) || 0;
  return bound > 0 ? bound : currentBranchId(db);
}

/** مفاتيح سرّية — db.js:23890 عندهم. لا تُعاد قيمتها في أي ردّ أو سجلّ. */
const SENSITIVE_SETTING_KEYS = new Set(['mobile_link_sync_token', 'mobile_link_password',
  'mobile_link_password_hash', 'mobile_link_qr_token_hash', 'mobile_link_invites',
  'network_pairing_pin', 'mobile_link_email']);
function isSensitiveSettingKey(key) {
  const k = String(key || '').toLowerCase();
  // *_key و*pin: مفاتيح ترخيص/مزامنة وأرقام اقتران — لا تخرج في GET
  // settings لأي جلسة، وكتابتها للمدير وحده (guardSettingKeys).
  return SENSITIVE_SETTING_KEYS.has(k)
    || /_(?:token|secret|password|key)$/.test(k) || /pin$/.test(k);
}
const maskSettingValue = (key, value) => (isSensitiveSettingKey(key) ? null : value);
function maskChanges(p) {
  const out = {};
  for (const [k, v] of Object.entries(p || {})) out[k] = isSensitiveSettingKey(k) ? '<redacted>' : v;
  return out;
}

/** قراءة إعداد بنطاقه الصحيح. يعيد نصًّا أو null. */
function readSetting(key, db) {
  try {
    const r = db.prepare('SELECT value FROM settings WHERE branch_id = ? AND key = ?')
      .get(settingScope(key, db), key);
    return r ? r.value : null;
  } catch (_) { return null; }
}

/** كتابة إعداد بنطاقه الصحيح — `ON CONFLICT (branch_id, key)` لا `(key)`. */
function writeSetting(db, key, value, category, description, actorBranchId) {
  // category/description غير المُرسلة لا تدوس الموجود (POST عندهم يكتب
  // value+updated_at فقط)؛ الصفّ الجديد يأخذ 'general'/''.
  return db.prepare(`
    INSERT INTO settings (branch_id, key, value, category, description, updated_at)
    VALUES (?, ?, ?, COALESCE(?, 'general'), COALESCE(?, ''), datetime('now', 'localtime'))
    ON CONFLICT(branch_id, key) DO UPDATE SET
      value = excluded.value,
      category = COALESCE(?, settings.category),
      description = COALESCE(?, settings.description),
      updated_at = datetime('now', 'localtime')
  `).run(
    settingScope(key, db, actorBranchId), key, value,
    category === undefined ? null : category,
    description === undefined ? null : description,
    category === undefined ? null : category,
    description === undefined ? null : description
  );
}

/**
 * حارس كتابة الإعدادات: sync* والسرّية للمدير وحده (الأصل يحرس sync* في
 * POST فقط ويترك PUT والسرّية مفتوحة لصاحب settings/write)، ومفاتيح
 * الشركة لا يكتبها مستخدم مربوط بفرع غير الرئيسي — أثرها على كل الفروع.
 */

// Audit-B: قيم إعدادات مالية مستحيلة (ضريبة سالبة/ضخمة، كسور سالبة،
// عملة وهمية) كانت تُحفظ فتُفسد كل حساب لاحق بصمت.
function validateSettingValue(key, valueStr) {
  if (['__proto__', 'constructor', 'prototype'].includes(key)) {
    throw new ValidationError('settings', 'key', 'مفتاح الإعداد غير صحيح');
  }
  // شعار الشركة data-URL حتى 2MB عند الشاشة — سقف خاص به، وبصيغة صورة
  // فقط؛ بقية القيم 50 ألفًا.
  if (key === 'companyLogo') {
    if (valueStr && (valueStr.length > 3000000
        || !/^data:image\/[a-z0-9.+-]+;base64,/i.test(valueStr))) {
      throw new ValidationError('settings', key, 'شعار الشركة غير صحيح أو طويل جدًا');
    }
  } else if (valueStr.length > 50000) {
    throw new ValidationError('settings', key, 'قيمة الإعداد طويلة جدًا');
  }
  if (['taxRate', 'tax_rate', 'vatRate', 'vat_rate'].includes(key)) {
    const n = Number(valueStr);
    if (!Number.isFinite(n) || n < 0 || n > 100) {
      throw new ValidationError('settings', key, 'نسبة الضريبة يجب أن تكون بين 0 و 100');
    }
  }
  if (['decimal_places', 'decimalPlaces'].includes(key)) {
    const n = Number(valueStr);
    if (!Number.isInteger(n) || n < 0 || n > 4) {
      throw new ValidationError('settings', key, 'عدد الكسور يجب أن يكون بين 0 و 4');
    }
  }
  // العملة رمز عرض (ج.م / د.ك / EGP) لا ISO بالضرورة — قصير وبلا أرقام/وسوم.
  if (key === 'currency' && (!valueStr.trim() || valueStr.trim().length > 10 || /[0-9<>]/.test(valueStr))) {
    throw new ValidationError('settings', key, 'رمز العملة غير صحيح');
  }
  if (key === 'country' && valueStr
      && !['EG', 'KW', 'SA', 'AE'].includes(valueStr.trim().toUpperCase())) {
    throw new ValidationError('settings', key, 'رمز الدولة غير صحيح');
  }
  // بريد ربط الموبايل: حتى المدير لا يكتب قيمة ليست بريدًا من الباب
  // العام (المسار المخصّص set-login يتحقق؛ هنا لا يمرّ ما يفسده).
  if (String(key).toLowerCase() === 'mobile_link_email' && valueStr.trim()
      && !/^[A-Za-z0-9.!#$%&*+/=?^_{|}~-]+@[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?)+$/.test(valueStr.trim())) {
    throw new ValidationError('settings', key, 'البريد الإلكتروني غير صحيح');
  }
  // أمر فتح الدرج من قائمة الشاشة وحدها — لا نص حر يُبثّ للطابعة.
  if (String(key).toLowerCase() === 'cashdrawercommand' && valueStr.trim()
      && !['both', 'pin2', 'pin5', 'long', 'ascii', 'dle', 'custom'].includes(valueStr.trim())) {
    throw new ValidationError('settings', key, 'أمر فتح الدرج غير صحيح');
  }
}

/** مفاتيح لها مسار مخصّص محروس (ربط الموبايل/اقتران الشبكة/أمر فتح
 * الدرج الخام) — كتابتها من الإعدادات العامة للمدير وحده، فلا يزرع
 * صاحب settings/write بريد ربط أو PIN اقتران أو أمر درج من الباب الخلفي.
 * `cashDrawerCustom` رفيق الأمر (بايتات خام) فيأخذ حكمه. */
const DEDICATED_ADMIN_SETTING_KEYS = new Set([
  'mobile_link_email', 'network_pairing_pin',
  'cashdrawercommand', 'cashdrawercustom',
]);
const isDedicatedAdminSettingKey = (key) =>
  DEDICATED_ADMIN_SETTING_KEYS.has(String(key || '').toLowerCase());

function guardSettingKeys(keys, actor = {}) {
  const role = String(actor.role || '');
  if (keys.some((k) => /^sync/i.test(String(k)) || isSensitiveSettingKey(k)
      || isDedicatedAdminSettingKey(k))) {
    if (role !== 'admin') throw new ForbiddenError('settings', 'هذه العملية مخصصة للمديرين فقط');
  }
  const bound = Number(actor.branchId) || 0;
  // Any branch-bound actor (HQ-bound included) writes only branch-scoped
  // keys; company-wide keys need the unbound company admin. An HQ-bound
  // admin is branch-bound for users/sessions, so settings must match.
  if (bound > 0 && keys.some((k) => !BRANCH_SCOPED_SETTINGS.has(k))) {
    throw new ForbiddenError('settings', 'إعدادات الشركة للفرع الرئيسي فقط');
  }
}

/** Bounded, type-strict setting entries: object/array values must not
 * be coerced to '[object Object]', and key/count size is capped so a
 * hostile batch cannot bloat settings + audit. Validates ALL entries
 * before any write, so a bad batch writes nothing. */
function validatedEntries(p) {
  const entries = Object.entries(p);
  if (entries.length > 100) {
    throw new ValidationError('settings', 'payload', 'عدد الإعدادات كبير جدًا');
  }
  return entries.map(([key, value]) => {
    if (!key || key.length > 128 || /[\u0000-\u001f\u007f]/.test(key)) {
      throw new ValidationError('settings', 'key', 'مفتاح الإعداد غير صحيح');
    }
    if (value !== null && typeof value === 'object') {
      throw new ValidationError('settings', key, 'قيمة الإعداد غير صحيحة');
    }
    if (value !== null && !['string', 'number', 'boolean'].includes(typeof value)) {
      throw new ValidationError('settings', key, 'قيمة الإعداد غير صحيحة');
    }
    const valueStr = typeof value === 'boolean' ? value.toString()
      : value === null ? '' : String(value);
    validateSettingValue(key, valueStr);
    return [key, valueStr];
  });
}

/** فئات المصروفات — نفس تصنيف الأصل (أي قيمة أخرى تسقط على `operating`). */
const EXPENSE_KINDS = Object.freeze(['operating', 'salary', 'owner_withdrawal']);

class SettingsBackend {
  constructor({ db } = {}) {
    if (!db) throw new Error('قاعدة البيانات مطلوبة لشريحة الإعدادات');
    this.app = db;
  }

  get conn() { return this.app.db; }

  _tx(fn) { return withTransaction(this.conn, fn); }

  _audit(action, details, userId) {
    try {
      let uid = null;
      const id = Number(userId);
      if (Number.isInteger(id) && id > 0 && this.conn.prepare('SELECT id FROM users WHERE id = ?').get(id)) uid = id;
      this.conn.prepare('INSERT INTO audit_log(action, details, user_id) VALUES (?, ?, ?)')
        .run(action, JSON.stringify(details), uid);
    } catch (_e) { /* السجل لا يمنع العملية */ }
  }

  // ══════════════════════════════════════════════════════════════════
  // PUT /settings/:key — db.js:24053
  // ══════════════════════════════════════════════════════════════════
  /**
   * @param {string} routeKey مفتاح المسار كما ورد (بلا تطبيع) — `settings/companyName`
   * @param {object} payload `{ key?, value, category?, description? }`
   */
  updateOne(routeKey, payload = {}, actor = {}) {
    const p = payload || {};
    // `p.key` يتقدّم على المسار — نفس ترتيب الأصل (db.js:24070).
    const key = (typeof p.key === 'string' && p.key) ? p.key : String(routeKey || '').trim();
    if (!key) throw new ValidationError('settings', 'key', 'مفتاح الإعداد مطلوب');

    if (p.value === undefined && p.value !== false && p.value !== 0) {
      throw new ValidationError('settings', 'value', 'قيمة الإعداد مطلوبة');
    }

    guardSettingKeys([key], actor);
    if (key.length > 128 || /[\u0000-\u001f\u007f]/.test(key)
        || (p.value !== null && typeof p.value === 'object')
        || (p.value !== null && !['string', 'number', 'boolean'].includes(typeof p.value))
        || (p.category !== undefined && (typeof p.category !== 'string' || p.category.length > 64))
        || (p.description !== undefined && (typeof p.description !== 'string' || p.description.length > 500))) {
      throw new ValidationError('settings', key, 'قيمة الإعداد غير صحيحة');
    }
    const valueStr = typeof p.value === 'boolean' ? p.value.toString()
      : p.value === null ? '' : String(p.value);
    validateSettingValue(key, valueStr);

    return this._tx(() => {
      writeSetting(this.conn, key, valueStr, p.category || 'general', p.description || '', actor.branchId);
      // اسم الشركة → اسم الفرع الرئيسي (db.js:24084). بدونها تبقى الفاتورة
      // تحمل اسمًا قديمًا في ترويسة الفرع بعد تغيير الاسم من الإعدادات.
      if (key === 'companyName') this._refreshHqBranchName();
      this._audit('SETTING_UPDATED', { key, value: maskSettingValue(key, valueStr) }, actor.userId);
      return { success: true, message: `تم تحديث ${key}`, key, value: maskSettingValue(key, valueStr) };
    });
  }

  // ══════════════════════════════════════════════════════════════════
  // POST /settings — db.js:23987 (دفعة مفاتيح)
  // ══════════════════════════════════════════════════════════════════

  /**
   * حفظ دفعة مفاتيح. كل مفتاح يُكتب في نطاقه (`settingScope`).
   *
   * ═══ ترتيب الأصل — مُحافَظ عليه ═══
   *   ١. رفض جسم فارغ: «لا توجد بيانات للحفظ» (400).
   *   ٢. مفاتيح `sync*` **للمدير وحده** (db.js:24010 — مراجعة Fable C2):
   *      `syncCloudCleanupRequestedAt` يمسح من السحابة، و`syncUploadForBranches`
   *      يغيّر مَن يكتب أرقام فرع. ليست إعدادات عرض.
   *   ٣. الكتابة كلها في معاملة واحدة — دفعة نصفها مكتوب أسوأ من دفعة مرفوضة.
   *   ٤. `companyName` → اسم الفرع الرئيسي (refreshHqBranchName).
   *   ٥. تغيّر `country` → تجهيزات الدولة (محافظ البنك/التحويلات).
   *
   * ═══ لماذا تُقارَن الدولة قبل الكتابة ═══
   * التجهيزات تعمل مرة عند **التغيّر** لا عند كل حفظ. إعدادات تُحفظ عشرين مرة
   * في اليوم ودولتها ثابتة لا يجوز أن تُعيد زرع محافظ في كل مرة — وهذا ما
   * يمنع `ON CONFLICT` من إنقاذنا لاحقًا: الزرع `INSERT` لا `UPSERT`.
   *
   * @param {object} payload `{ key: value, … }`
   * @param {{userId?:number, role?:string}} actor
   */
  saveBatch(payload = {}, actor = {}) {
    const p = payload || {};
    // كائن عادي فقط. مصفوفة تُترجم `Object.keys` فيها إلى مفاتيح «0» و«1»
    // فتُكتب صفوف إعدادات لا يقرأها أحد — وتُزامَن لكل الفروع لأنها بلا نطاق
    // فرع. الأصل لم يفحص، لكن هذا فحص إدخال لا قاعدة عمل: لا أحد يقصد حفظ
    // مفتاح اسمه «0».
    if (Array.isArray(p) || typeof p !== 'object') {
      throw new ValidationError('settings', 'payload', 'لا توجد بيانات للحفظ');
    }
    if (Object.keys(p).length === 0) {
      throw new ValidationError('settings', 'payload', 'لا توجد بيانات للحفظ');
    }

    guardSettingKeys(Object.keys(p), actor);
    const entries = validatedEntries(p);

    const hasCountry = Object.prototype.hasOwnProperty.call(p, 'country');
    const countryBefore = hasCountry ? String(readSetting('country', this.conn) || '') : '';

    return this._tx(() => {
      for (const [key, valueStr] of entries) {
        writeSetting(this.conn, key, valueStr, undefined, undefined, actor.branchId);
      }

      if (Object.prototype.hasOwnProperty.call(p, 'companyName')) {
        this._refreshHqBranchName();
      }

      // 🌍 الدولة اتغيّرت → محافظ الدفع/التحويلات بتاعتها (K-NET للكويت …).
      // فشل التجهيزات لا يُفشل الحفظ: الإعداد مكتوب، والمحافظ تُعدَّل يدويًا من
      // الخزنة. نفس قرار الأصل (try/catch مع console.error).
      let countryChanges = [];
      if (hasCountry && String(p.country || '') !== countryBefore) {
        try {
          countryChanges = country.applyCountryDefaults(this.conn, p.country).changes;
        } catch (e) {
          console.error('[COUNTRY] apply failed:', e && e.message);
        }
      }

      this._audit('SETTINGS_UPDATED', { keys: Object.keys(p), changes: maskChanges(p) }, actor.userId);

      void countryChanges;
      return {
        success: true,
        message: 'تم حفظ الإعدادات بنجاح',
        updatedKeys: Object.keys(p),
      };
    });
  }

  /**
   * اسم الفرع الرئيسي يتبع اسم الشركة — db.js:875.
   * الفرع 1 وحده (الرئيسي)، وفقط لو للشركة اسم غير فارغ.
   */
  _refreshHqBranchName() {
    try {
      if (currentBranchId(this.conn) !== 1) return 0;
      const name = String(readSetting('companyName', this.conn) || '').trim();
      if (!name) return 0;
      return this.conn.prepare(
        "UPDATE branches SET name = ?, updated_at = datetime('now','localtime') WHERE id = 1 AND name <> ?"
      ).run(name, name).changes;
    } catch (_) { return 0; }
  }

  // ══════════════════════════════════════════════════════════════════
  // التنصيب الأول — db.js:3695 (check-setup) · db.js:4034 (first-setup)
  // ══════════════════════════════════════════════════════════════════

  /**
   * العلامة **وحدها** (`setupCompleted = 'true'`) — لا وجود مستخدم معها.
   *
   * تُستخدم في بوّابة المسارين العامَّين أثناء التنصيب، ويجب أن تبقى
   * العلامة وحدها هنا: شاشة التنصيب تنادي `setup-admin` ثم `first-setup`
   * **بلا جلسة**، فلو دخل وجود المستخدم في هذا الشرط لصار `first-setup`
   * محميًّا في منتصف السيكل بعد إنشاء الحساب ⇒ 401 وشاشة تقول «نجح» بلا
   * إعدادات. الثقب المُحتمل (قاعدة فيها حساب والعلامة ضائعة) يُسدّ في
   * معالج `users/setup-admin` نفسه بشرط «مدير فقط إن وُجد أي مستخدم».
   */
  isSetupCompleted() {
    return String(readSetting('setupCompleted', this.conn) || '') === 'true';
  }

  /**
   * GET /settings/check-setup — بوّابة الإقلاع: هل انتهى الإعداد؟
   *
   * الأصل يقرأ العلامة وحدها. هنا تُقرأ **مع** وجود مستخدم: قاعدة فيها مالك
   * فعلًا لا يجوز أن تعود إلى شاشة التنصيب لأن العلامة ضاعت (استعادة نسخة
   * قديمة، أو تنصيب توقّف في منتصفه). إشارتان، وأيّهما صحيح يكفي.
   */
  checkSetup() {
    const flag = this.isSetupCompleted();
    let hasOwner = false;
    try {
      hasOwner = Number(this.conn.prepare('SELECT COUNT(*) AS c FROM auth_users').get().c) > 0;
    } catch (_e) { hasOwner = false; }
    const done = flag || hasOwner;
    return { setupCompleted: done, redirectTo: done ? null : './first-setup.html' };
  }

  /**
   * POST /settings/first-setup — يحفظ إعدادات التنصيب ويرفع علامة الإكمال.
   *
   * الترتيب عندهم مقصود (first-setup-screen.js:284): إنشاء الأدمن **قبل**
   * رفع العلامة، لأن رفعها يغلق المسار على غير المصادق. هذا الترتيب مسؤولية
   * المستدعي، والعلامة هنا لا تُرفع إلا بعد حفظ المفاتيح كلها في معاملة واحدة.
   */
  firstSetup(payload = {}, actor = {}) {
    const p = payload || {};
    if (!p || Array.isArray(p) || typeof p !== 'object' || Object.keys(p).length === 0) {
      throw new ValidationError('settings', 'payload', 'لا توجد بيانات للحفظ');
    }
    // مفاتيح لا مكان لها في التنصيب أصلًا — لا عامًّا ولا بيد مدير عبر
    // هذا المسار: PIN اقتران، أمر درج خام، وكل mobile_link_* (لها
    // مسارها المحروس set-login) وsync*/السرّية. زرعها هنا كان يفتح
    // بابًا خلفيًا قبل وجود أي حساب.
    const forbiddenKey = (k) => /^sync/i.test(String(k)) || isSensitiveSettingKey(k)
      || /^mobile_/i.test(String(k)) || isDedicatedAdminSettingKey(k)
      || String(k) === 'network_pairing_pin';
    if (Object.keys(p).some(forbiddenKey)) {
      throw new ForbiddenError('settings', 'هذه العملية مخصصة للمديرين فقط');
    }
    if (!actor.public) guardSettingKeys(Object.keys(p), actor);
    // تحقق القيم **قبل** أي كتابة: كائن/مصفوفة لا تتحول إلى
    // '[object Object]'، وضريبة سالبة/دولة وهمية/قيمة ضخمة تُرفض
    // بنفس قواعد حفظ الإعدادات العادي.
    const entries = validatedEntries(p);

    return this._tx(() => {
      for (const [key, valueStr] of entries) {
        writeSetting(this.conn, key, valueStr, undefined, undefined, actor.branchId);
      }

      // 🏢 الفرع الرئيسي — Migration 135 عندهم (db/schema.js:7618) تزرعه على
      // قاعدة جديدة باسم المحل. زرعه هنا له نفس الأثر في اللحظة الصحيحة:
      // قبل الإعداد لا مستخدم ولا بيانات، وبعده يجب أن يكون للبيانات فرع.
      // (بلا هذا يبقى `branches` فارغًا فلا تُسنَد مبيعات ولا مخزون لفرع،
      // وتظهر لوحة التحكم فارغة لمحلٍّ سجّل للتوّ.)
      const company = p.companyName !== undefined ? String(p.companyName).trim() : '';
      {
        const n = Number(this.conn.prepare('SELECT COUNT(*) AS n FROM branches').get().n) || 0;
        if (n === 0) {
          let shopName = 'الفرع الرئيسي';
          if (company) shopName = company;
          else {
            const s = this.conn.prepare(
              "SELECT value FROM settings WHERE key IN ('companyName','company_name','shopName') AND value IS NOT NULL AND TRIM(value) <> '' LIMIT 1"
            ).get();
            if (s && s.value) shopName = String(s.value).trim();
          }
          this.conn.prepare(
            "INSERT INTO branches (id, code, name, is_hq, is_active) VALUES (1, 'B1', ?, 1, 1)"
          ).run(shopName);
        } else if (company) {
          // موجود ⇒ يتسمى باسم الشركة (refreshHqBranchName).
          this.conn.prepare('UPDATE branches SET name = ? WHERE COALESCE(is_hq, 0) = 1').run(company);
        }
        // هوية الجهاز: الافتراضي الفرع 1 — الصف قد يكون غائبًا على قاعدة جديدة.
        this.conn.prepare('INSERT OR IGNORE INTO sync_control (id, branch_id) VALUES (1, 1)').run();
        // مخازن الفرع الرئيسي الأربعة — بلا زرعها يبقى HQ بلا مخزن،
        // وأول فرع إضافي يأخذ المخازن 1-4 لنفسه فتختفي أجهزة الرئيسي
        // من قائمة مخزنه. require كسول: branches يستورد settings.
        require('./branches').provisionBranchWarehouses(this.conn, 1);
      }

      // 🌍 محافظ الدولة من أول يوم (الكويت: K-NET + تحويل بنكي) — db.js:4066.
      // تُنادى عند **وجود** `country` فقط، لا عند تغيّره: في التنصيب لا «قبل»
      // يُقارَن به. وفشلها لا يُفشل التنصيب (نفس try/catch عندهم).
      let countryChanges = [];
      if (p.country) {
        try {
          countryChanges = country.applyCountryDefaults(this.conn, p.country).changes;
        } catch (e) {
          console.error('[COUNTRY] apply failed:', e && e.message);
        }
      }

      // العلامة أخيرًا داخل نفس المعاملة: فشل الفرع/الدولة قبلها يلغي
      // كل شيء (rollback) فلا «اكتمل» بلا فرع ولا إعدادات نصف مكتوبة.
      writeSetting(this.conn, 'setupCompleted', 'true');
      writeSetting(this.conn, 'setupDate', new Date().toISOString());
      this._audit('FIRST_SETUP_COMPLETED', { keys: Object.keys(p) }, actor.userId);
      void countryChanges;
      return {
        success: true,
        message: 'تم حفظ الإعدادات بنجاح',
        setupCompleted: true,
      };
    });
  }

  // ══════════════════════════════════════════════════════════════════
  // فئات المصروفات — db.js:19133 · 19141 · 19152
  // ══════════════════════════════════════════════════════════════════

  /** GET /expense-categories?all=1&kind=… — النشط افتراضيًا. */
  listExpenseCategories(query = {}) {
    const q = query || {};
    let where = q.all === '1' ? '' : ' WHERE is_active = 1';
    if (q.kind) where += (where ? ' AND' : ' WHERE') + ' kind = @kind';
    return this.conn.prepare(`SELECT * FROM expense_categories${where} ORDER BY sort ASC, name ASC`)
      .all(q.kind ? { kind: q.kind } : {});
  }

  /** POST /expense-category-add — التكرار بالاسم مرفوض، والترتيب 10 خطوات. */
  addExpenseCategory(payload = {}, actor = {}) {
    const p = payload;
    const name = reqStr(p.name, 'name_required', 'name');
    const kind = EXPENSE_KINDS.includes(p.kind) ? p.kind : 'operating';

    return this._tx(() => {
      const exists = this.conn.prepare('SELECT id FROM expense_categories WHERE name = ?').get(name);
      if (exists) throw new ValidationError('settings', 'name', 'الفئة موجودة بالفعل');

      const maxSort = Number(this.conn.prepare(
        'SELECT COALESCE(MAX(sort), 0) AS m FROM expense_categories WHERE kind = ?'
      ).get(kind).m) || 0;

      const info = this.conn.prepare('INSERT INTO expense_categories(name, kind, sort) VALUES (?, ?, ?)')
        .run(name, kind, maxSort + 10);

      return { ok: true, id: Number(info.lastInsertRowid) };
    });
  }

  /** POST /expense-category-toggle — تبديل الحالة، وغير الموجود 404. */
  toggleExpenseCategory(payload = {}, actor = {}) {
    const p = payload;
    const id = posInt(p.id, 'invalid_id', 'id');

    return this._tx(() => {
      const cur = this.conn.prepare('SELECT id, name, is_active FROM expense_categories WHERE id = ?').get(id);
      if (!cur) throw new NotFoundError('settings', 'expense-category', 'الفئة غير موجودة');

      const next = cur.is_active ? 0 : 1;
      this.conn.prepare('UPDATE expense_categories SET is_active = ? WHERE id = ?').run(next, id);
      return { ok: true };
    });
  }
}

module.exports = {
  SettingsBackend,
  BRANCH_SCOPED_SETTINGS,
  currentBranchId,
  settingScope,
  readSetting,
  writeSetting,
  isSensitiveSettingKey,
  isDedicatedAdminSettingKey,
  maskSettingValue,
  validateSettingValue,
  EXPENSE_KINDS,
};
