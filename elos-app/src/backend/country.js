'use strict';

/**
 * 🌍 ملف الدولة — مصدر واحد لكل ما يختلف من بلد لبلد.
 *
 * المرجع: `D:\elos-full\renderer\js\country.js` (٣٣١ سطرًا) — الملف نفسه كان
 * يعمل في مكانين عندهم: الواجهة (`window.ElosCountry`) والباك إند
 * (`require('./renderer/js/country.js')`). هنا النسخة الخلفية وحدها: الجداول
 * والدوال النقيّة التي يقرأها الخادم، بلا أي لمسة DOM.
 *
 * ═══ ما يُنقل حرفيًا ولماذا ═══
 * `PROFILES` يُنقل كما هو — العملة، ورمز ISO، وعدد منازل الفلوس، ونسبة الضريبة،
 * و`ntra` (ضريبة أجهزة مصر)، وطول الرقم القومي وتسميته، ومحافظ البنك
 * الافتراضية. أي «تحسين» هنا يغيّر مبلغًا على فاتورة أو محفظة تُزرع في القاعدة،
 * وهو تغيير في العمل لا في الشكل.
 *
 * ═══ لماذا `moneyDecimals` هنا و`money.js` هناك ═══
 * `money.js` يشتق المنازل من **العملة** (`currency` ← `country`) كما يشتقها
 * `db/money.js` عندهم. هذا الملف يعطي المنازل من **الدولة** مباشرة. الاثنان
 * يتفقان على الجدول نفسه (EGP/ج.م = 2 · KWD/د.ك = 3)، والاختبار يثبت الاتفاق
 * بدل أن يترك رقمين يسافران.
 *
 * ═══ تجهيزات الدولة ═══
 * `applyCountryDefaults` منقولة من `db.js:735`. عقدها كما هو:
 *   • مصر: لا شيء (`{applied:false}`) — الصفحات والمحافظ مكتوبة لمصر أصلًا.
 *   • أي دولة أخرى: تُزرع محافظ البنك (`bankWallets`)، وتُقفل محافظ التحويلات
 *     المصرية المزروعة **بشرطين معًا**: رصيدها صفر، ولا حركة واحدة عليها.
 *   • لا شيء يُرجَع للوراء عند العودة لمصر — المحافظ تُعدَّل من شاشة الخزنة.
 *   • تُنادى أكثر من مرة بلا أثر ثانٍ (idempotent).
 */

/**
 * ملفات الدول — منقولة حرفيًا من `renderer/js/country.js:22-58`.
 * `mobile` نمط RegExp كما هو (يُستخدم في التحقق من الهاتف).
 */
const PROFILES = Object.freeze({
  EG: Object.freeze({
    code: 'EG', name: 'مصر', flag: '🇪🇬',
    currency: 'ج.م', currencyIso: 'EGP',
    dial: '20', trunk: '0', mobile: /^1[0125]\d{8}$/, phonePlaceholder: '01xxxxxxxxx',
    moneyDecimals: 2, vatRate: 14, ntra: true,
    idLen: 14, idLabel: 'الرقم القومي',
    pmLabels: null,
  }),
  KW: Object.freeze({
    code: 'KW', name: 'الكويت', flag: '🇰🇼',
    currency: 'د.ك', currencyIso: 'KWD',
    dial: '965', trunk: '', mobile: /^[4569]\d{7}$/, phonePlaceholder: '9xxxxxxx',
    moneyDecimals: 3, vatRate: 0, ntra: false,
    idLen: 12, idLabel: 'الرقم المدني',
    // KNET بيتسجّل كمحفظة من النوع البنكي — فالنوع ده في الفاتورة اسمه كي نت
    pmLabels: Object.freeze({
      ar: Object.freeze({ bank: 'كي نت / تحويل بنكي' }),
      en: Object.freeze({ bank: 'K-NET / Bank' }),
    }),
    // المحافظ اللي بتتعمل أول ما الدولة تتختار (من النوع البنكي)
    bankWallets: Object.freeze(['K-NET', 'تحويل بنكي']),
  }),
  SA: Object.freeze({
    code: 'SA', name: 'السعودية', flag: '🇸🇦',
    currency: 'ر.س', currencyIso: 'SAR',
    dial: '966', trunk: '0', mobile: /^5\d{8}$/, phonePlaceholder: '05xxxxxxxx',
    moneyDecimals: 2, vatRate: 15, ntra: false,
    idLen: 10, idLabel: 'رقم الهوية',
    pmLabels: null,
  }),
  AE: Object.freeze({
    code: 'AE', name: 'الإمارات', flag: '🇦🇪',
    currency: 'د.إ', currencyIso: 'AED',
    dial: '971', trunk: '0', mobile: /^5\d{8}$/, phonePlaceholder: '05xxxxxxxx',
    moneyDecimals: 2, vatRate: 5, ntra: false,
    idLen: 15, idLabel: 'رقم الهوية الإماراتية',
    pmLabels: null,
  }),
});

const DEFAULT = 'EG';

/** عملة → دولة (للعملاء اللي مسجّلين عملة ومفيش عندهم country) — country.js:62 */
const BY_CURRENCY = Object.freeze({
  'ج.م': 'EG', EGP: 'EG',
  'ر.س': 'SA', SAR: 'SA',
  'د.ك': 'KW', KWD: 'KW',
  'د.إ': 'AE', AED: 'AE',
});

/** رمز العملة من الإعداد (بيقبل كود ISO أو رمز) — country.js:200 */
const ISO_SYMBOLS = Object.freeze({
  EGP: 'ج.م', SAR: 'ر.س', AED: 'د.إ', KWD: 'د.ك', USD: '$', EUR: '€',
});

/** محافظ التحويلات المصرية المزروعة — db.js:734 */
const EG_SEEDED_TRANSFER_WALLETS = Object.freeze([
  'فودافون كاش', 'انستاباي', 'اتصالات كاش', 'أورنج كاش',
]);

/** الاسم الذي تزرعه Migration عندهم لمحفظة البنك الافتراضية — db.js:748 */
const DEFAULT_BANK_WALLET_NAME = 'حساب بنكي - افتراضي';

/** كود الدولة من الإعدادات: `country` أولًا، ثم استنتاج من العملة. */
function codeFrom(settings) {
  const s = settings || {};
  const c = String(s.country || '').trim().toUpperCase();
  if (PROFILES[c]) return c;
  const cur = String(s.currency || '').trim();
  if (BY_CURRENCY[cur]) return BY_CURRENCY[cur];
  if (BY_CURRENCY[cur.toUpperCase()]) return BY_CURRENCY[cur.toUpperCase()];
  if (cur.indexOf('ريال') !== -1) return 'SA';
  return DEFAULT;
}

/** ملف الدولة: نصًّا كان (كود) أو كائن إعدادات. */
function get(settingsOrCode) {
  if (typeof settingsOrCode === 'string') {
    return PROFILES[settingsOrCode.toUpperCase()] || PROFILES[DEFAULT];
  }
  return PROFILES[codeFrom(settingsOrCode)];
}

/** كل الملفات — لشاشة اختيار الدولة. */
function list() {
  return Object.keys(PROFILES).map((k) => PROFILES[k]);
}

/** رمز العملة من الإعداد — `country.js:201` */
function currencySymbol(settings) {
  const c = String((settings && settings.currency) || '').trim();
  if (!c) return 'ج.م';
  return ISO_SYMBOLS[c.toUpperCase()] || c;
}

/** «ج.م» المكتوبة ثابت في نص رايح برّه الشاشة (واتساب/إشعار) → رمز عملة المحل. */
function relabelCurrency(text, settings) {
  const sym = currencySymbol(settings);
  if (!text || sym === 'ج.م') return text;
  return String(text).replace(/ج\.م/g, sym);
}

/**
 * مفتاح مقارنة الأرقام في البحث: آخر N رقم حسب طول الموبايل في الدولة.
 * منقول من `renderer/js/country.js:186` في الأصل — تحتاجه مساعدات البحث
 * (`repairs-customer-suggest` و`repairs-warranty-check`) عشان «+2010…»
 * و«010…» يتطابقوا بدل ما يختلفوا بسبب التنسيق.
 */
function phoneMatchLen(profile) {
  const p = profile || PROFILES[DEFAULT];
  const probe = { EG: 10, SA: 9, AE: 9, KW: 8 }[p.code];
  return probe || 10;
}

/** تسمية طريقة الدفع حسب الدولة — `country.js:193` (null لو مفيش تسمية خاصة). */
function pmLabel(profile, method, lang) {
  const p = profile || PROFILES[DEFAULT];
  const t = p.pmLabels && p.pmLabels[lang === 'en' ? 'en' : 'ar'];
  return (t && t[method]) || null;
}

// ══════════════════════════════════════════════════════════════════════
// تجهيزات الدولة — db.js:735
// ══════════════════════════════════════════════════════════════════════

/**
 * فرع الجهاز الحالي — يُقرأ من `sync_control` كما في `settings.currentBranchId`.
 * مكرّر هنا بدل الاستيراد الدائري (`settings` يستورد `country`).
 */
function ownBranchId(db) {
  try {
    const r = db.prepare('SELECT branch_id FROM sync_control WHERE id = 1').get();
    return (r && r.branch_id) || 1;
  } catch (_) { return 1; }
}

/**
 * 🌍 تجهيزات الدولة لما تتختار (الإعداد الأولي أو الإعدادات).
 *
 * @param {{prepare:Function, exec:Function}} db اتصال مفتوح — تُستدعى داخل معاملة المستدعي
 * @param {string} code كود الدولة (EG · KW · SA · AE)
 * @returns {{applied:boolean, changes:string[]}} `changes` بصيغة الأصل: `+اسم` · `-اسم` · `قديم→جديد`
 */
function applyCountryDefaults(db, code) {
  const p = get(String(code || 'EG'));
  if (p.code === 'EG') return { applied: false, changes: [] };

  const changes = [];
  const branchId = ownBranchId(db);

  // ── محافظ البنك ────────────────────────────────────────────────────
  const bankNames = p.bankWallets || [];
  if (bankNames.length) {
    const def = db.prepare(
      `SELECT id, name FROM payment_wallets
        WHERE type = 'bank' AND is_default = 1 AND branch_id = ?`
    ).get(branchId);

    if (!def) {
      db.prepare(
        `INSERT INTO payment_wallets (name, type, is_default, is_active, branch_id)
         VALUES (?, 'bank', 1, 1, ?)`
      ).run(bankNames[0], branchId);
      changes.push(`+${bankNames[0]}`);
    } else if (def.name === DEFAULT_BANK_WALLET_NAME) {
      db.prepare(
        `UPDATE payment_wallets SET name = ?, updated_at = datetime('now','localtime')
          WHERE id = ?`
      ).run(bankNames[0], def.id);
      changes.push(`${def.name}→${bankNames[0]}`);
    }

    for (const name of bankNames.slice(1)) {
      const has = db.prepare(
        `SELECT id FROM payment_wallets WHERE type = 'bank' AND name = ? AND branch_id = ?`
      ).get(name, branchId);
      if (!has) {
        db.prepare(
          `INSERT INTO payment_wallets (name, type, is_default, is_active, branch_id)
           VALUES (?, 'bank', 0, 1, ?)`
        ).run(name, branchId);
        changes.push(`+${name}`);
      }
    }
  }

  // ── إقفال محافظ التحويلات المصرية ──────────────────────────────────
  // الشرطان معًا مقصودان: محفظة عليها رصيد أو عليها حركة واحدة لا تُقفل —
  // إقفالها يخفي رصيدًا حقيقيًا من شاشة الخزنة، وهو مال لا يختفي بتغيير إعداد.
  const hasTW = db.prepare(
    `SELECT name FROM sqlite_master WHERE type='table' AND name='transfer_wallets'`
  ).get();
  if (hasTW) {
    const off = db.prepare(`
      UPDATE transfer_wallets SET is_active = 0, updated_at = datetime('now','localtime')
      WHERE is_active = 1 AND branch_id = ? AND name = ?
        AND ABS(COALESCE(balance, 0)) < 0.0005
        AND NOT EXISTS (SELECT 1 FROM transfer_wallet_movements m WHERE m.wallet_id = transfer_wallets.id)
    `);
    for (const name of EG_SEEDED_TRANSFER_WALLETS) {
      if (off.run(branchId, name).changes) changes.push(`-${name}`);
    }
  }

  return { applied: true, changes };
}

// ══════════════════════════════════════════════════════════════════════
// ضريبة القيمة المضافة — النسبة من الدولة، لا ثابت في الكود
// ══════════════════════════════════════════════════════════════════════

/**
 * نسبة الضريبة الفعلية لدولة، أو النسبة المحفوظة في الإعداد إن وُجدت.
 *
 * الأصل يقرأ `vatRate` من الدولة عند غياب إعداد صريح؛ الإعداد الصريح يتقدّم
 * دائمًا لأن المحل قد يكون مسجّلًا في نظام مختلف (منطقة حرة، إعفاء).
 *
 * @param {{prepare:Function}|null} db
 * @returns {number} نسبة مئوية (14 · 0 · 15 · 5)
 */
function vatRate(db) {
  if (db) {
    try {
      const row = db.prepare(
        "SELECT value FROM settings WHERE branch_id = 0 AND key = 'vatRate'"
      ).get();
      if (row && row.value !== null && row.value !== undefined && String(row.value).trim() !== '') {
        const n = Number(row.value);
        if (Number.isFinite(n) && n >= 0) return n;
      }
    } catch (_) { /* جدول الإعدادات غير موجود بعد */ }
  }
  if (!db) return PROFILES[DEFAULT].vatRate;
  try {
    const c = db.prepare(
      "SELECT value FROM settings WHERE branch_id = 0 AND key = 'country'"
    ).get();
    return get(c && c.value ? String(c.value) : DEFAULT).vatRate;
  } catch (_) {
    return PROFILES[DEFAULT].vatRate;
  }
}

/**
 * ضريبة NTRA (أجهزة مصر) — تُفرض في مصر وحدها. `country.js:27` + شاشة الأجهزة.
 */
function hasNtra(db) {
  if (!db) return PROFILES[DEFAULT].ntra;
  try {
    const c = db.prepare(
      "SELECT value FROM settings WHERE branch_id = 0 AND key = 'country'"
    ).get();
    return get(c && c.value ? String(c.value) : DEFAULT).ntra === true;
  } catch (_) {
    return PROFILES[DEFAULT].ntra;
  }
}

// ─────────────────────────────────────────────────────────────────
// 📞 تطبيع الهاتف — منقول حرفًا من `renderer/js/country.js:80-130`.
//
// كان هذا الجزء غائبًا عن النسخة الخلفية، وتذكير المديونية يحتاجه: رقم غير
// مفهوم يعني رسالة لا تُرسل، ورقم مقبول خطأً يعني رسالة إلى شخص آخر. فالنقل
// هنا حرفي: نفس `OTHER_INTL`، ونفس `fullOk`، ونفس ترتيب الفحوص.
// ─────────────────────────────────────────────────────────────────

/** بادئات دولية أخرى معروفة — رقم عميل من بلد آخر يُقبل كما هو. */
const OTHER_INTL = Object.freeze([
  '971', '965', '973', '968', '974', '962', '964', '218', '216', '212', '213', '249', '966', '20',
]);

/** هل الرقم دولي صحيح لأي دولة معروفة؟ */
function fullOk(d) {
  for (const k of Object.keys(PROFILES)) {
    const p = PROFILES[k];
    if (d.indexOf(p.dial) === 0 && p.mobile.test(d.slice(p.dial.length))) return true;
  }
  return false;
}

/**
 * تطبيع رقم موبايل لصيغة دولية بلا `+` (للواتساب وwa.me).
 * @returns {{ok:boolean, e164:string|null, digits:string}}
 *   `ok=false` ⇒ الرقم غير مفهوم؛ `digits` = الأرقام الخام بعد التنضيف.
 */
function normalizePhone(raw, profile) {
  const p = profile || PROFILES[DEFAULT];
  if (!raw) return { ok: false, e164: null, digits: '' };
  let d = String(raw).replace(/\D+/g, '');
  if (!d) return { ok: false, e164: null, digits: '' };
  if (d.indexOf('00') === 0) d = d.slice(2);
  const startedPlus = String(raw).trim().charAt(0) === '+';

  if (fullOk(d)) return { ok: true, e164: d, digits: d };            // دولي صحيح لأي دولة معروفة
  if (p.trunk && d.charAt(0) === p.trunk) {                          // محلي بصفر البداية
    const m = p.dial + d.slice(p.trunk.length);
    if (p.mobile.test(d.slice(p.trunk.length))) return { ok: true, e164: m, digits: d };
  }
  if (p.mobile.test(d)) return { ok: true, e164: p.dial + d, digits: d }; // محلي بلا صفر
  for (const x of OTHER_INTL) {
    if (d.indexOf(x) === 0 && d.length >= x.length + 7) return { ok: true, e164: d, digits: d };
  }
  if (startedPlus && d.length >= 10 && d.length <= 15) return { ok: true, e164: d, digits: d };
  return { ok: false, e164: null, digits: d };
}

/**
 * نفس سلوك `waFormatPhone` القديم: صيغة دولية لو فُهم الرقم، وإلا الأرقام
 * كما هي (أو بصفر البداية مبدَّلًا بكود الدولة).
 */
function formatPhone(raw, profile) {
  const p = profile || PROFILES[DEFAULT];
  const r = normalizePhone(raw, p);
  if (r.ok) return r.e164;
  if (!r.digits) return '';
  if (p.trunk && r.digits.charAt(0) === p.trunk) return p.dial + r.digits.slice(p.trunk.length);
  return r.digits;
}

module.exports = {
  PROFILES,
  DEFAULT,
  BY_CURRENCY,
  ISO_SYMBOLS,
  EG_SEEDED_TRANSFER_WALLETS,
  DEFAULT_BANK_WALLET_NAME,
  OTHER_INTL,
  codeFrom,
  get,
  list,
  currencySymbol,
  relabelCurrency,
  phoneMatchLen,
  pmLabel,
  applyCountryDefaults,
  vatRate,
  hasNtra,
  fullOk,
  normalizePhone,
  formatPhone,
};
