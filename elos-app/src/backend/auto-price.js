'use strict';

/**
 * 🏷️ التسعير التلقائي — منقول **حرفًا** من `D:\elos-full\renderer\js\auto-price.js`
 * (الوحدة نفسها، بلا الواجهة) مع وصلة الإعداد التي كانت في `db.js:817-829`.
 *
 * الإعداد `autoPricing` في `settings(branch_id = 0)`:
 *   `{ enabled, devices, accessories, repair_parts, round }`
 *   · النسبة على تكلفة الشراء: تكلفة 100 + 25% = 125
 *   · نسبة فاضية = النوع ده مش بيتسعّر تلقائي
 *   · round: 0 · 1 · 5 · 10 — التقريب لفوق دائمًا
 *
 * **ممنوع يغيّر أسعار مخزون موجود** — يملأ السعر الفاضي وقت الإدخال فقط.
 * سعر الجملة يدوي دائمًا.
 *
 * لماذا ننقله: بلا هذا، أي صنف يُضاف من استيراد إكسل أو من مسار لا تمرّ به
 * الشاشة يُسجَّل بسعر بيع صفر — والأصل يملؤه هنا. تركه كان يعني «وظيفة ناقصة
 * خلف واجهة تبدو مكتملة».
 */

const { moneyDp, COUNTRY_CURRENCY } = require('./money');

const KINDS = ['devices', 'accessories', 'repair_parts'];
const STEPS = [0, 1, 5, 10];
const KEY = 'autoPricing';

/** التقريب الافتراضي: مصر لأقرب 5 · باقي الدول بلا تقريب. */
function defaultRound(countryCode) {
  return String(countryCode || 'EG').toUpperCase() === 'EG' ? 5 : 0;
}

/** نسبة صالحة 0–1000 أو null (فاضي/مش رقم/سالب/أكبر من الحد). */
function parsePct(v) {
  if (v === null || v === undefined) return null;
  if (typeof v === 'string' && v.trim() === '') return null;
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0 || n > 1000) return null;
  return n;
}

function parseRound(v, countryCode) {
  if (v === 'none' || v === '0' || v === 0) return 0;
  const n = Number(v);
  if (v !== null && v !== undefined && v !== '' && STEPS.indexOf(n) !== -1) return n;
  return defaultRound(countryCode);
}

/** الإعداد كما هو مخزَّن (نص JSON أو كائن) ← شكل ثابت. أي شيء غير مفهوم = مقفول. */
function normalize(raw, countryCode) {
  let o = raw;
  if (typeof o === 'string') {
    try { o = JSON.parse(o); } catch (_e) { o = null; }
  }
  if (!o || typeof o !== 'object') o = {};
  return {
    enabled: o.enabled === true || o.enabled === 'true',
    devices: parsePct(o.devices),
    accessories: parsePct(o.accessories),
    repair_parts: parsePct(o.repair_parts),
    round: parseRound(o.round, countryCode),
  };
}

function roundTo(v, dp) {
  const m = dp === 3 ? 1000 : 100;
  return Math.round(v * m) / m;
}

/**
 * السعر = التكلفة × (1 + النسبة/100) مقرّبًا لفوق لأقرب step.
 * step = 0 ← مقرّب لخانات العملة (مصر 2 · الكويت 3) كأي فلوس في البرنامج.
 * @returns {number|null} null لو التكلفة ≤ 0 أو النسبة غير صالحة
 */
function compute(cost, pct, step, dp) {
  const c = Number(cost);
  const p = parsePct(pct);
  if (!Number.isFinite(c) || !(c > 0) || p === null) return null;
  // التقريب للقرش أولًا حتى لا يطلع 120 × 1.1 = 132.00000000000003 ← 133
  let v = roundTo(c * (1 + p / 100), dp);
  const s = Number(step) || 0;
  if (s > 0) v = Math.ceil(v / s - 1e-9) * s;
  return roundTo(v, dp);
}

/** سعر النوع من الإعداد — null لو مقفول أو النوع بلا نسبة. */
function priceFor(cfg, kind, cost, dp) {
  if (!cfg || !cfg.enabled || KINDS.indexOf(kind) === -1) return null;
  const pct = cfg[kind];
  if (pct === null || pct === undefined) return null;
  return compute(cost, pct, cfg.round, dp);
}

/**
 * للسيرفر: السعر الذي يُخزَّن في صفّ **جديد**.
 * سعر مُرسَل > 0 ← كما هو دائمًا. غير ذلك ← المحسوب إن وُجد، وإلا المُرسَل.
 */
function fillPrice(cfg, kind, cost, sentPrice, dp) {
  const sent = Number(sentPrice);
  if (Number.isFinite(sent) && sent > 0) return sent;
  const auto = priceFor(cfg, kind, cost, dp);
  if (auto !== null) return auto;
  return Number.isFinite(sent) ? sent : 0;
}

/** رمز الدولة من الإعداد — `ElosCountry.codeFrom` عندهم (db.js:818). */
function countryCode(db) {
  const pick = (key) => {
    try {
      const row = db.prepare('SELECT value FROM settings WHERE branch_id = 0 AND key = ?').get(key);
      return row && row.value !== null && row.value !== undefined ? String(row.value).trim() : '';
    } catch (_e) { return ''; }
  };
  const country = pick('country').toUpperCase();
  if (country) return country;
  const currency = pick('currency').toUpperCase();
  if (currency) {
    const found = Object.keys(COUNTRY_CURRENCY).find((c) => COUNTRY_CURRENCY[c] === currency);
    if (found) return found;
  }
  return 'EG';
}

/** `autoPricingConfig` — db.js:817. */
function configFrom(db) {
  let raw = null;
  try {
    const row = db.prepare('SELECT value FROM settings WHERE branch_id = 0 AND key = ?').get(KEY);
    raw = row ? row.value : null;
  } catch (_e) { raw = null; }
  return normalize(raw, countryCode(db));
}

/**
 * `autoSellPrice(kind, cost, sentPrice)` — db.js:822.
 * أي خطأ في الإعداد ← السعر المُرسَل كما هو (سلوك الأصل: `catch` يرجّع المُرسَل).
 */
function autoSellPrice(db, kind, cost, sentPrice) {
  try {
    return fillPrice(configFrom(db), kind, cost, sentPrice, moneyDp(db));
  } catch (_e) {
    const n = Number(sentPrice);
    return Number.isFinite(n) ? n : 0;
  }
}

module.exports = {
  KEY,
  KINDS,
  STEPS,
  defaultRound,
  normalize,
  compute,
  priceFor,
  fillPrice,
  countryCode,
  configFrom,
  autoSellPrice,
};
