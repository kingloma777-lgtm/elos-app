'use strict';

/**
 * 🧾 ضريبة القيمة المضافة على المبيعات — `vatConfig` / `resolveVat`
 * منقولان حرفيًا من `db.js:477-505`.
 *
 * المبدأ: الضريبة **داخلة ضمن** السعر المخزّن (`sell_price` / `total_price`)
 * ومسجّلة لوحدها في `vat_amount`. السيرفر **ما بيخترعش** ضريبة: لو الطلب
 * ماجابش `vat_amount` يبقى صفر، ولو جابها بنتأكد إنها في حدود التقريب من
 * النسبة المضبوطة وإلا بنشتقها من الإجمالي.
 */

const { roundMoney, moneyDp } = require('./money');
const { readSetting } = require('./settings');

/** `vatConfig` — db.js:477 · الإعدادات بمفتاحيها، والنسبة الافتراضية ١٤. */
function vatConfig(db) {
  const en = readSetting('vatEnabled', db);
  const rate = Number(readSetting('vatRate', db));
  return { enabled: en === 'true' || en === true, rate: (Number.isFinite(rate) && rate > 0) ? rate : 14 };
}

/** @param sent ضريبة الكلاينت · @param gross الإجمالي شامل الضريبة بعد الخصم (بدون الرسوم الإضافية) */
function resolveVat(db, sent, gross) {
  const dp = moneyDp(db);
  const v = roundMoney(Number(sent) || 0, dp);
  const g = Math.max(0, Number(gross) || 0);
  if (!(v > 0) || !(g > 0)) return { vat: 0, rate: 0 };
  const { rate } = vatConfig(db);
  const expected = roundMoney(g * rate / (100 + rate), dp);
  const vat = Math.abs(v - expected) <= 0.05 ? v : expected;
  return { vat: Math.min(vat, g), rate };
}

module.exports = { vatConfig, resolveVat };
