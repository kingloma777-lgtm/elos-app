// db/context.js
// ═══════════════════════════════════════════════════════════════════
// Shared Context - الحالة المشتركة والدوال المساعدة لكل الـ modules
// ═══════════════════════════════════════════════════════════════════

const crypto = require('crypto');
const ElosIndustry = require('../renderer/js/industry.js');

// ═══════════════════════════════════════════════════════════════════
// Safe Console - Prevent EPIPE errors + Performance Mode
// ═══════════════════════════════════════════════════════════════════
const IS_DEBUG = process.env.ELOS_DEBUG === 'true';
const LOG_LEVEL = process.env.LOG_LEVEL || 'error';

const safeLog = (...args) => {
  if (!IS_DEBUG && LOG_LEVEL === 'error') {
    const firstArg = String(args[0] || '');
    if (!firstArg.includes('[DB] 🎉') && !firstArg.includes('[BACKUP] ✅') && !firstArg.includes('Error')) {
      return;
    }
  }
  try {
    if (process.stdout && process.stdout.writable) {
      console.log(...args);
    }
  } catch (e) {
    // Ignore EPIPE errors
  }
};

const safeError = (...args) => {
  try {
    if (process.stderr && process.stderr.writable) {
      console.error(...args);
    }
  } catch (e) {
    // Ignore EPIPE errors
  }
};

// ═══════════════════════════════════════════════════════════════════
// Shared State - المتغيرات المشتركة
// ═══════════════════════════════════════════════════════════════════
let _db = null;
let _licenseManager = null;
const activeSessions = new Map();

function getDb() { return _db; }
function setDb(db) { _db = db; }
function getLicenseManager() { return _licenseManager; }
function setLicenseManager(lm) { _licenseManager = lm; }

// ═══════════════════════════════════════════════════════════════════
// CORS Headers
// ═══════════════════════════════════════════════════════════════════
const corsHeaders = {
  'content-type': 'application/json',
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, x-session-id'
};

// ═══════════════════════════════════════════════════════════════════
// Response Helpers - دوال الاستجابة
// ═══════════════════════════════════════════════════════════════════

// Imported from outside: markTableModified - will be set after middleware loads
let _markTableModified = null;
function setMarkTableModified(fn) { _markTableModified = fn; }

function json(obj, modifiedTable = null) {
  if (modifiedTable && _markTableModified) {
    _markTableModified(modifiedTable);
  }
  return new Response(JSON.stringify(obj), { headers: corsHeaders });
}

function err(message, code = 400, extraHeaders = {}) {
  return new Response(JSON.stringify({ error: message }), { status: code, headers: { ...corsHeaders, ...extraHeaders } });
}

function reqStr(v, msg) {
  const s = String(v || '').trim();
  if (!s) throw new Response(msg, { status: 400 });
  return s;
}

function num(v, f = 0) {
  const n = Number(v);
  return Number.isFinite(n) ? n : f;
}

function posNum(v, msg) {
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) throw new Response(msg, { status: 400 });
  return n;
}

function posInt(v, msg) {
  const n = parseInt(v, 10);
  if (!Number.isFinite(n) || n <= 0) throw new Response(msg, { status: 400 });
  return n;
}

// ═══════════════════════════════════════════════════════════════════
// Brand Normalizer — توحيد اسم الشركة وقت الحفظ
// ═══════════════════════════════════════════════════════════════════
// حقل الشركة كتابة حرة، فـ«انفنكس» اتسجلت بعشر كتابات مختلفة وكل كتابة
// كانت بتظهر كشركة لوحدها في فلاتر نقطة البيع. أي مسار بيكتب
// devices.type أو purchases.device_type لازم يعدي من هنا. القواعد:
// 1) مطابقة الاسم كله أو أول كلمة منه (case-insensitive) على الاسم
//    القياسي أو مرادفاته — يشمل خطوط الموديلات المميزة لشركة واحدة
//    (HOT/SMART → Infinix، SPARK/CAMON → TECNO)
// 2) مسافة تحرير (Damerau) صغيرة تلقط الأخطاء الإملائية الجديدة:
//    ≤2 للأسماء من 6 حروف فأكثر، ≤1 من 4-5 حروف
// اللي مش بيطابق حاجة بيرجع زي ما هو (شركات مخصصة زي «صحروي»).
const BRAND_CANONICAL = [
  { name: 'Apple',   aliases: ['iphone', 'ايفون', 'آيفون'] },
  { name: 'Samsung', aliases: ['galaxy', 'سامسونج'] },
  { name: 'Oppo',    aliases: ['اوبو', 'أوبو'] },
  { name: 'Xiaomi',  aliases: ['redmi', 'poco', 'شاومي'] },
  { name: 'Realme',  aliases: ['ريلمي'] },
  { name: 'Vivo',    aliases: ['فيفو'] },
  { name: 'Huawei',  aliases: ['هواوي'] },
  { name: 'NOKIA',   aliases: ['نوكيا'] },
  { name: 'HONOR',   aliases: ['هونر'] },
  { name: 'Infinix', aliases: ['انفنكس', 'إنفنكس', 'انفينكس', 'hot', 'smart'] },
  { name: 'TECNO',   aliases: ['تكنو', 'spark', 'camon', 'pova'] },
  { name: 'itel',    aliases: ['ايتل', 'إيتل'] },
];

// مسافة Damerau-Levenshtein (إدراج/حذف/استبدال/تبديل حرفين متجاورين)
function brandEditDistance(a, b) {
  const m = a.length, n = b.length;
  if (Math.abs(m - n) > 2) return 99;
  const d = Array.from({ length: m + 1 }, (_, i) => [i, ...Array(n).fill(0)]);
  for (let j = 0; j <= n; j++) d[0][j] = j;
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
      }
    }
  }
  return d[m][n];
}

// ═══════════════════════════════════════════════════════════════════
// 🧵 نشاط المحل — renderer/js/industry.js
// ═══════════════════════════════════════════════════════════════════
// المكان الوحيد في الباك-إند اللي بيحسم النشاط: إضافة industry:<code> في الترخيص
// الموقّع، وإلا phones (نفس ELOS_INDUSTRY.current() في الواجهة).
function getIndustry(db) {
  let addons = [];
  try {
    const lic = _licenseManager ? _licenseManager.getCurrentLicense() : null;
    if (lic && lic.valid && Array.isArray(lic.addons)) addons = lic.addons;
  } catch (_) { /* ترخيص مش جاهز → الإعداد */ }
  return ElosIndustry.resolve(null, addons).code;
}

/**
 * خانات ماكينات الخياطة (Migration 172) من البودي — nullable، فالموبايل اللي
 * مابيبعتهاش بيكتب NULL زي ما العمود بيتعمل أصلاً. `thread_count` رقم صحيح 1-20.
 */
const MACHINE_FIELDS = ['machine_category', 'thread_count', 'power_type', 'needle_type', 'motor_condition'];
function machineFields(p) {
  const src = p || {};
  const txt = (v) => (v === null || v === undefined || String(v).trim() === '') ? null : String(v).trim().slice(0, 60);
  const n = parseInt(src.thread_count, 10);
  return {
    machine_category: txt(src.machine_category),
    thread_count: Number.isFinite(n) && n > 0 ? Math.min(n, 20) : null,
    power_type: txt(src.power_type),
    needle_type: txt(src.needle_type),
    motor_condition: txt(src.motor_condition),
  };
}

/** الماركة الافتراضية لجهاز/ماكينة من غير ماركة (موبايل: Android زي زمان) */
function defaultBrand(db) {
  return ElosIndustry.get(getIndustry(db)).defaultBrand;
}

function normalizeBrand(v) {
  if (v === null || v === undefined) return v;
  const raw = String(v).trim().replace(/\s+/g, ' ');
  if (!raw) return raw;
  // الخياطة ليها قاموسها — من غير ماركات موبايل خالص (Jack ماتتلزقش على حاجة)
  let canonical = BRAND_CANONICAL;
  try { canonical = ElosIndustry.get(getIndustry()).brandCanonical || BRAND_CANONICAL; } catch (_) {}
  return normalizeBrandWith(raw, canonical);
}

function normalizeBrandWith(raw, BRAND_CANONICAL) {
  const lower = raw.toLowerCase();
  const firstWord = lower.split(' ')[0];

  for (const b of BRAND_CANONICAL) {
    const canon = b.name.toLowerCase();
    if (lower === canon || firstWord === canon) return b.name;
    if (b.aliases.includes(lower) || b.aliases.includes(firstWord)) return b.name;
  }
  // الأخطاء الإملائية: نقارن الاسم كله بس (مش أول كلمة) عشان ما نلعبش
  // في أسماء مركّبة مقصودة، وبمسافة مسموحة على قد طول الاسم القياسي
  const sorted = lower.split('').sort().join('');
  for (const b of BRAND_CANONICAL) {
    const canon = b.name.toLowerCase();
    const maxDist = canon.length >= 6 ? 2 : (canon.length >= 4 ? 1 : 0);
    if (maxDist && brandEditDistance(lower, canon) <= maxDist) return b.name;
    // نفس الحروف بترتيب متبعثر (NIFNIXI ← INFINIX) — مسافة التحرير بتفشل فيها
    if (canon.length >= 5 && sorted === canon.split('').sort().join('')) return b.name;
  }
  return raw;
}

// ═══════════════════════════════════════════════════════════════════
// Date Param Guard — حارس باراميترات التاريخ
// ═══════════════════════════════════════════════════════════════════
// أي `from`/`to` جاي من الـquery string لازم يعدي من هنا. بيرجع null لو
// الباراميتر مش موجود (يعني «بلا فلتر»)، وبيرمي 400 لو الشكل مش
// YYYY-MM-DD أو YYYY-MM-DDTHH:MM(:SS). ده الحارس اللي بيخلي أي محاولة
// حقن (`1' OR 1=1 --`) تترد قبل ما توصل للـSQL أصلاً، حتى في المسارات
// اللي بتستخدم parameterized binding — دفاع في العمق.
const DATE_PARAM_RE = /^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2})?)?$/;
function dateParam(v, msg = 'صيغة التاريخ غير صحيحة (المتوقع YYYY-MM-DD)') {
  if (v === null || v === undefined) return null;
  const s = String(v).trim();
  if (!s) return null;
  if (!DATE_PARAM_RE.test(s)) throw new Response(JSON.stringify({ error: msg }), { status: 400, headers: corsHeaders });
  return s;
}

// ═══════════════════════════════════════════════════════════════════
// Pagination Helpers
// ═══════════════════════════════════════════════════════════════════
function paginate(query, page = 1, pageSize = 50, defaultSort = 'id DESC') {
  page = Math.max(1, parseInt(page) || 1);
  pageSize = Math.min(200, Math.max(10, parseInt(pageSize) || 50));
  const offset = (page - 1) * pageSize;
  return { page, pageSize, offset, limit: pageSize };
}

function paginatedJson(data, total, page, pageSize) {
  return json({
    data,
    pagination: {
      page,
      pageSize,
      total,
      totalPages: Math.ceil(total / pageSize),
      hasNext: page * pageSize < total,
      hasPrev: page > 1
    }
  });
}

// ═══════════════════════════════════════════════════════════════════
// Input Sanitization - تنظيف المدخلات
// ═══════════════════════════════════════════════════════════════════
// sanitizeText بتخزّن النص **مرمّزًا** (`&amp;` بدل `&`). الواجهة بترجّع القيمة
// المخزّنة زي ما هي عند التعديل، فلو رمّزنا تاني بيتراكم الترميز مع كل حفظ
// (قاعدة عميل: `repair_parts.category = 'VOL&amp;amp;POWER'` والأصل `VOL&POWER`).
// عشان كده بنفك الترميز الأول لحد ما النص يثبت، ثم ننضّف، ثم نرمّز مرة واحدة —
// فالنداء المتكرر idempotent: sanitizeText(sanitizeText(x)) === sanitizeText(x).
// الفك بيتم قبل إزالة الوسوم عشان `&lt;script&gt;` المخزّن ميعدّيش كوسم مفكوك.
const _HTML_ENTITY_RE = /&(amp|lt|gt|quot|apos|#39|#x27|#x2f|#47);/gi;
const _HTML_ENTITY_MAP = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", '#39': "'", '#x27': "'", '#x2f': '/', '#47': '/'
};
function unescapeHtmlFully(s) {
  // كل دورة بتقصّر النص، فالحلقة بتقف حتمًا
  let prev;
  do {
    prev = s;
    s = s.replace(_HTML_ENTITY_RE, (_, name) => _HTML_ENTITY_MAP[name.toLowerCase()]);
  } while (s !== prev);
  return s;
}

function sanitizeText(str, maxLength = 500) {
  if (str === null || str === undefined) return '';
  let s = unescapeHtmlFully(String(str).trim());
  // إزالة الوسوم و on*= لحد ما يثبت (الإزالة ممكن تكوّن وسم/معالج جديد من الطرفين)
  let prev;
  do {
    prev = s;
    s = s.replace(/<[^>]*>/g, '');
    s = s.replace(/on\w+\s*=/gi, '');
  } while (s !== prev);
  s = s.replace(/[<>"'&]/g, c => ({
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#x27;',
    '&': '&amp;'
  }[c] || c));
  if (maxLength && s.length > maxLength) {
    s = s.substring(0, maxLength);
    // متقصّش كيان في نصّه (`&am`) — وإلا النداء التاني يرمّز الـ`&` المكسور ويطلع نص مختلف
    const amp = s.lastIndexOf('&');
    if (amp !== -1 && s.indexOf(';', amp) === -1) s = s.substring(0, amp);
  }
  return s;
}

function sanitizePhone(phone) {
  if (!phone) return '';
  return String(phone).replace(/[^\d+\-\s]/g, '').trim().substring(0, 20);
}

function sanitizeIMEI(imei) {
  if (!imei) return '';
  return String(imei).replace(/\D/g, '').substring(0, 15);
}

function sanitizeName(name, maxLength = 100) {
  if (!name) return '';
  let s = String(name).trim();
  s = s.replace(/[^\u0600-\u06FF\u0750-\u077F\w\s\-\.]/g, '');
  return s.substring(0, maxLength);
}

function sanitizeNotes(notes, maxLength = 2000) {
  if (!notes) return '';
  let s = String(notes).trim();
  s = s.replace(/<script\b[^<]*(?:(?!<\/script>)<[^<]*)*<\/script>/gi, '');
  s = s.replace(/on\w+\s*=/gi, '');
  return s.substring(0, maxLength);
}

function sanitizeEnum(value, allowedValues, defaultValue = '') {
  if (!value) return defaultValue;
  const v = String(value).trim().toLowerCase();
  return allowedValues.includes(v) ? v : defaultValue;
}

// ═══════════════════════════════════════════════════════════════════
// Body Parser
// ═══════════════════════════════════════════════════════════════════
async function body(req) {
  try {
    let text = '{}';

    if (typeof req.text === 'function') {
      try { text = await req.text(); } catch (_) { text = '{}'; }
    } else if (typeof req.arrayBuffer === 'function') {
      try {
        const ab = await req.arrayBuffer();
        text = ab && ab.byteLength ? Buffer.from(ab).toString('utf8') : '{}';
      } catch (_) { text = '{}'; }
    } else if (req.body && typeof req.body.getReader === 'function') {
      try {
        const reader = req.body.getReader();
        const chunks = [];
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          chunks.push(Buffer.from(value));
        }
        text = Buffer.concat(chunks).toString('utf8');
      } catch (_) { text = '{}'; }
    } else {
      text = '{}';
    }

    if (!text || /^\s*$/.test(text)) text = '{}';
    safeLog('[DB] Request body text:', (text || '').slice(0, 500));
    try { return JSON.parse(text); }
    catch (e) {
      console.warn('[DB] Body not valid JSON -> {}. Error:', e && e.message);
      return {};
    }
  } catch (e) {
    safeError('[DB] Error parsing body:', e);
    return {};
  }
}

// ═══════════════════════════════════════════════════════════════════
// PASSWORD HASHING & VERIFICATION
// ═══════════════════════════════════════════════════════════════════
function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.pbkdf2Sync(password, salt, 10000, 64, 'sha512').toString('hex');
  return `${salt}:${hash}`;
}

function verifyPassword(password, storedHash) {
  if (!storedHash || !storedHash.includes(':')) {
    console.error('[AUTH] Invalid password hash format');
    return false;
  }
  const [salt, hash] = storedHash.split(':');
  const verifyHash = crypto.pbkdf2Sync(password, salt, 10000, 64, 'sha512').toString('hex');
  const hashBuffer = Buffer.from(hash);
  const verifyBuffer = Buffer.from(verifyHash);
  if (hashBuffer.length !== verifyBuffer.length) return false;
  return crypto.timingSafeEqual(hashBuffer, verifyBuffer);
}

function checkPassword(password, storedPassword) {
  if (!storedPassword || typeof storedPassword !== 'string' || !storedPassword.includes(':')) {
    console.warn('[AUTH] Rejected legacy plaintext password; hash upgrade required');
    return false;
  }
  return verifyPassword(password, storedPassword);
}

// ═══════════════════════════════════════════════════════════════════
// 📧 بريد المحل — الحقيقي مقابل المولّد
// ═══════════════════════════════════════════════════════════════════
// أول إقلاع البرنامج بيسجّل المحل على خدمة المزامنة بحساب بريده
// `shop_<machineId>@elos-mobile.app` (main.js → transport.provision).
// النطاق ده **مالوش صندوق وارد** — مجرد معرّف. فوجود `mobile_link_email`
// مايعنيش إن المحل يقدر يسترجع داتاه: يعني بس إنه اتسجّل.
//
// عايشة هنا عشان الشاشة (http-server) والتنبيه (db.js) والفاحص يقولوا نفس
// الكلام. تعريفين لنفس السؤال كان معناه شاشة تقول «مربوط» وتنبيه يقول
// «مش مسجّل» على نفس الجهاز.
const GENERATED_EMAIL_DOMAIN = '@elos-mobile.app';
function isGeneratedShopEmail(email) {
  return !!email && String(email).trim().toLowerCase().endsWith(GENERATED_EMAIL_DOMAIN);
}
/** المحل يقدر يسترجع داتاه؟ = عنده بريد حقيقي يوصله، مش المولّد. */
function hasRecoveryEmail(email) {
  return !!email && !isGeneratedShopEmail(email);
}

// ═══════════════════════════════════════════════════════════════════
// ⚙️ نطاق الإعدادات — شركة (0) مقابل فرع
// ═══════════════════════════════════════════════════════════════════
// عايش هنا مش في db.js عشان **كل** الكاتبين يستخدموا نفس المنطق:
// http-server (ربط الموبايل) · whatsapp-service · supabase-sync · main.js.
// أول ما اتقسمت الإعدادات (Migration 139) الموديولات دي كانت لسه بتستخدم
// `ON CONFLICT(key)` — والقيد ده اتشال، فكانت هترمي استثناء عند كل كتابة.
//
// المفاتيح دي **بتاعة الجهاز/الفرع**؛ أي مفتاح تاني = إعداد شركة يتشارك.
// ⚠️ لازم تفضل مطابقة لـ`DEVICE_KEYS` في Migration 139 (db/schema.js).
const BRANCH_SCOPED_SETTINGS = new Set([
  'printerDeviceName', 'printerSilentMode', 'printerAutoCut', 'printerFontSize',
  'printerPaperWidth', 'printerShowDetails', 'printerSilentBodyWidth',
  'barcodePrinterDeviceName', 'barcodePrinterSilentMode', 'a4PrinterDeviceName',
  'repairLabelOffsetMm', 'repairLabelSize', 'posInvoicePaper', 'repairInvoicePaper',
  'autoBackup', 'notifications', 'sounds', 'salesNotif', 'stockNotif', 'reminderNotif',
  'network_pairing_pin', 'connected_clients', 'whatsappConnectedNumber',

  // 📱 **حساب الموبايل لكل فرع** — كل فرع بيربط تليفونه بحسابه هو، فرسايل
  //    المحفظة وطلبات الموبايل تروح للفرع صاحبها.
  // 🔴 **`mobile_link_sync_token` مقصود إنه مش هنا** (فضل إعداد شركة):
  //    التوكن ده هو بوابة **مزامنة الفروع** نفسها — الفروع بتتشاركه لأنه
  //    إعداد شركة و`settings` بتتزامن بشرط `branch_id = 0`. لو بقى إعداد
  //    فرع، الفرع الجديد يفضل من غير توكن و**يقف عن المزامنة** — والعطل
  //    مابيبانش كخطأ، بيبان كإن الفرع «بطيء في التحديث».
  //    فالمفتاح الواحد كان بيحمل هويتين: بوابة المزامنة (مشتركة) وحساب
  //    التليفون (لكل فرع). الفصل ده هو الفرق.
  'mobile_link_email', 'mobile_link_password', 'mobile_link_shop_id', 'mobile_machine_id',

  // ☁️ حالة الرفع السحابي — **لكل جهاز**، مش للشركة.
  // 🔴 كل فرع عنده قاعدة بيانات مستقلة وبيرفع نسختـه هو. لو البصمة بقت
  //    إعداد شركة، بصمة الإدارة كانت هتتزامن للفرع (الإعدادات بتتزامن
  //    بشرط `branch_id = 0`) والفرع يقول «مفيش تغيير» ويبطّل يرفع خالص —
  //    فرع بيشتغل كل يوم وعمره ما ياخد نسخة سحابية، والعطل صامت.
  'cloud_backup_last_hash', 'cloud_backup_last_at', 'cloud_backup_last_status',

  // 🔓 درج الكاش — طابعته وأمره على حسب الجهاز اللي الدرج متوصّل بيه
  'cashDrawerPrinter', 'cashDrawerCommand', 'cashDrawerCustom',

  // 👻 «نضّف السحابة» (P1 3.11 — مراجعة Fable C1): الطلب والتأكيد التاني **للجهاز اللي اتداس
  //    عليه بس**. لو فضلوا إعداد شركة كانوا هيتزامنوا لأجهزة الفروع، وكل جهاز يعدّ ويمسح بتأكيد
  //    عدّ ماحدّش شافه على الجهاز ده.
  'syncCloudCleanupRequestedAt', 'syncCloudCleanupConfirmedAt',
]);

/** فرع الجهاز الحالي (من sync_control). 1 لو أي حاجة غلطت — الافتراضي الآمن. */
function currentBranchId(db) {
  const d = db || _db;
  try {
    const r = d.prepare('SELECT branch_id FROM sync_control WHERE id = 1').get();
    return (r && r.branch_id) || 1;
  } catch (_) { return 1; }
}

/** نطاق المفتاح: 0 = الشركة كلها · رقم الفرع = هذا الفرع بس */
function settingScope(key, db) {
  return BRANCH_SCOPED_SETTINGS.has(key) ? currentBranchId(db) : 0;
}

/** قراءة إعداد بنطاقه الصح. بترجّع نص أو null. */
function readSetting(key, db) {
  const d = db || _db;
  try {
    const r = d.prepare('SELECT value FROM settings WHERE branch_id = ? AND key = ?')
      .get(settingScope(key, d), key);
    return r ? r.value : null;
  } catch (_) { return null; }
}

/**
 * كتابة إعداد بنطاقه الصح.
 * ⚠️ **ممنوع** `ON CONFLICT(key)` — القيد ده اتشال في Migration 139 (بقى
 *    `UNIQUE(branch_id, key)`)، و SQLite بيرمي استثناء على أي `ON CONFLICT`
 *    بيسمّي عمود مالوش فهرس فريد مطابق.
 */
function writeSetting(key, value, category, description, db) {
  const d = db || _db;
  return d.prepare(`
    INSERT INTO settings (branch_id, key, value, category, description, updated_at)
    VALUES (?, ?, ?, COALESCE(?, 'general'), ?, datetime('now', 'localtime'))
    ON CONFLICT(branch_id, key) DO UPDATE SET
      value = excluded.value,
      category = COALESCE(excluded.category, settings.category),
      description = COALESCE(excluded.description, settings.description),
      updated_at = datetime('now', 'localtime')
  `).run(settingScope(key, d), key, value, category ?? null, description ?? null);
}

module.exports = {
  // Constants
  IS_DEBUG, LOG_LEVEL, corsHeaders,
  // Settings scope (فروع)
  BRANCH_SCOPED_SETTINGS, currentBranchId, settingScope, readSetting, writeSetting,
  // بريد المحل (حقيقي مقابل مولّد)
  GENERATED_EMAIL_DOMAIN, isGeneratedShopEmail, hasRecoveryEmail,
  // Logging
  safeLog, safeError,
  // State
  getDb, setDb, getLicenseManager, setLicenseManager,
  activeSessions,
  setMarkTableModified,
  // Response helpers
  json, err, reqStr, num, posNum, posInt, dateParam, normalizeBrand, normalizeBrandWith,
  // نشاط المحل (renderer/js/industry.js)
  getIndustry, defaultBrand, MACHINE_FIELDS, machineFields,
  paginate, paginatedJson,
  // Body parser
  body,
  // Sanitization
  sanitizeText, sanitizePhone, sanitizeIMEI, sanitizeName, sanitizeNotes, sanitizeEnum,
  // Password
  hashPassword, verifyPassword, checkPassword
};

