'use strict';

/**
 * 💰 الفلوس — عدد المنازل العشرية يتبع الدولة/العملة، لا ثابتًا في الكود.
 *
 * المصدر هو نفس ما يقرأه الأصل (db/money.js:27 → renderer/js/country.js):
 *   settings(branch_id = 0, key = 'currency')  ثم  settings(key = 'country')
 * وعند غياب الاثنين عملة التطبيق الافتراضية EGP — ومنازلها 2، لا لأن 2 ثابت،
 * بل لأنها منازل EGP. لا شيء في مسار التقريب يفترض 2.
 *
 * EGP · SAR · AED بمنزلتين، KWD بثلاث. أي عملة أخرى → منازل EGP.
 *
 * roundMoney(x, dp) يستخدم 10^dp لا 100، ويُقرأ dp عند كل نداء حتى يتبع
 * تغيير الإعداد القيدَ التالي مباشرةً.
 */

const DEFAULT_CURRENCY = 'EGP';

// ملف الدولة — مصدر `moneyDecimals` الوحيد، كما في `db/money.js:27`.
// لا دورة استيراد: `country.js` لا يستورد هذا الملف (الدوال النقدية تُستدعى
// عند المستدعي الذي يملك الاتصال).
const country = require('./country');

const CURRENCY_DP = Object.freeze({
  EGP: 2,
  SAR: 2,
  AED: 2,
  KWD: 3,
});

const COUNTRY_CURRENCY = Object.freeze({
  EG: 'EGP',
  SA: 'SAR',
  AE: 'AED',
  KW: 'KWD',
});

/** منازل عملة معروفة — أي رمز آخر يأخذ منازل العملة الافتراضية. */
function moneyDpFor(currencyCode) {
  const code = currencyCode ? String(currencyCode).trim().toUpperCase() : '';
  return Object.prototype.hasOwnProperty.call(CURRENCY_DP, code)
    ? CURRENCY_DP[code]
    : CURRENCY_DP[DEFAULT_CURRENCY];
}

/** 10^dp — 100 لمصر، 1000 للكويت. */
function moneyScale(dp) {
  return 10 ** dp;
}

/**
 * roundMoney(x, dp) — 10^dp لا 100.
 *
 * dp **إلزامي**: لا قيمة افتراضية. أي دالة تقريب بسقف افتراضي هي نفس العلّة
 * مؤجّلة إلى المستدعي التالي — فالمستدعي يقول منازله صراحةً أو يفشل هنا.
 */
function roundMoney(x, dp) {
  if (!Number.isInteger(dp) || dp < 0 || dp > 6) {
    throw new TypeError(`roundMoney: عدد المنازل مطلوب صراحةً (وصلك ${String(dp)})`);
  }
  const f = moneyScale(dp);
  return Math.round((Number(x) + Number.EPSILON) * f) / f;
}

/**
 * منازل العملة من القاعدة نفسها.
 *
 * الترتيب هو ترتيب الأصل حرفًا (`db/money.js:27`):
 *   `ElosCountry.get({ country, currency }).moneyDecimals`
 * أي **الدولة أولًا** ثم استنتاجها من العملة. الفرق ليس شكليًّا: الإعداد
 * `currency` يُخزَّن عندهم بالرمز العربي («د.ك») لا بكود ISO، و`CURRENCY_DP`
 * لا يعرف الرموز — فمحلّ كويتي عملته «د.ك» كان يُقرأ بمنزلتين ويُقرَّب
 * 12.125 إلى 12.13، أي فلسٌ يضيع في كل فاتورة. القراءة من ملف الدولة تعرف
 * الرمز والكود معًا.
 *
 * @param {{prepare: Function}|null} db اتصال مفتوح، أو null قبل الفتح
 */
function moneyDp(db) {
  if (!db) return moneyDpFor(DEFAULT_CURRENCY);      // القاعدة غير مفتوحة بعد
  try {
    const pick = (key) => {
      const row = db.prepare('SELECT value FROM settings WHERE branch_id = 0 AND key = ?').get(key);
      return row && row.value !== null && row.value !== undefined ? String(row.value).trim() : '';
    };

    const p = country.get({ country: pick('country'), currency: pick('currency') });
    return p.moneyDecimals === 3 ? 3 : 2;
  } catch (_) {
    return moneyDpFor(DEFAULT_CURRENCY);             // جدول الإعدادات غير موجود بعد
  }
}

/**
 * أصغر فرق يُعتبر فرقًا في هذه العملة — نصف أصغر وحدة.
 *
 * لماذا نصف وحدة؟ لأن أي فرق أصغر منها لا يغيّر المبلغ بعد التقريب: 40.004
 * و40.00 يُعرضان 40.00. فمقارنة «هل المطلوب أكبر من السقف» بالمساواة الصارمة
 * ترفض 40.0000001 — وهو فرق عائم لا وجود له في النقود. الهامش هنا لا يسمح
 * بأكثر من السقف؛ يمنع رفض ما يساويه بعد التقريب.
 *
 * 0.005 لمصر (منزلتان)، 0.0005 للكويت (ثلاث).
 */
function moneyEpsilon(dp) {
  if (!Number.isInteger(dp) || dp < 0 || dp > 6) {
    throw new TypeError(`moneyEpsilon: عدد المنازل مطلوب صراحةً (وصلك ${String(dp)})`);
  }
  return 0.5 / moneyScale(dp);
}

/**
 * 🛡️ Audit-A (deep): سقف مبلغ واحد معقول لمحل — مليار وحدة عملة.
 * فوقه الرقم خطأ إدخال/عبث لا بيعة: كان 1e15 يدخل دفتر الدرج والتقارير
 * فيفسد كل مجموع بعده. يُفحص عند حدود الكتابة، لا عند القراءة.
 */
const MAX_MONEY = 1_000_000_000;

/**
 * 🛡️ Violent-audit 1-3: تحويل رقمي صارم عند حدود الكتابة.
 * `Number()` وحده كان يقبل true→1 و[]→0 و'0x10'→16 و'1e15' و'  '→0
 * فيدخل مال/مخزون من قيمة ليست رقمًا أصلًا. المقبول: رقم منتهٍ، أو
 * نصّ عشري صريح (أرقام ونقطة اختيارية) كما ترسله النماذج.
 * يرجع الرقم أو null.
 */
function strictNum(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string') {
    const s = value.trim();
    if (!/^[+-]?(\d+(\.\d*)?|\.\d+)$/.test(s)) return null;
    const n = Number(s);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

/** معرّف صارم: عدد صحيح موجب بلا اقتطاع (1.5 و'1 OR 1=1' ليسا 1). */
function strictId(value) {
  const n = strictNum(value);
  return n !== null && Number.isInteger(n) && n > 0 ? n : null;
}

/** رقم مالي صالح: منتهٍ، غير سالب (أو موجب صراحةً)، وداخل السقف. */
function isValidMoney(value, { positive = false } = {}) {
  const n = strictNum(value);
  if (n === null) return false;
  return (positive ? n > 0 : n >= 0) && n <= MAX_MONEY;
}

/** كمية أصناف منفصلة: عدد صحيح داخل سقف معقول (لا كسور مخزون). */
const MAX_QTY = 1_000_000;
function isValidQty(value, { positive = true } = {}) {
  const n = strictNum(value);
  if (n === null) return false;
  return Number.isInteger(n) && (positive ? n > 0 : n >= 0) && n <= MAX_QTY;
}

module.exports = {
  MAX_MONEY,
  MAX_QTY,
  isValidMoney,
  isValidQty,
  strictNum,
  strictId,
  moneyDp,
  moneyDpFor,
  moneyScale,
  moneyEpsilon,
  roundMoney,
  CURRENCY_DP,
  COUNTRY_CURRENCY,
  DEFAULT_CURRENCY,
};
