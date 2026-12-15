'use strict';

// ═══════════════════════════════════════════════════════════════════
// 🧾 حارس الاستيراد: نص تالف (�) مايتسجّلش
// ═══════════════════════════════════════════════════════════════════
// U+FFFD = «الحرف ده ماعرفتش أقراه». وجوده في اسم جاي من ملف معناه إن الملف اتقرا بترميز
// غلط (CSV من Excel بـwindows-1256 اتقرا UTF-8) أو اتحفظ بعد ما باظ. الاستيراد كان بيسجّله
// زي ما هو: عميل نوفمبر 2026 دخّل 2,384 قطعة غيار اسمها «����X660» ومحدش وقّفه.
// القراءة نفسها اتصلحت في الواجهة (renderer/js/csv-decode.js)؛ ده خط الدفاع التاني على
// السيرفر: الملف كله بيترفض — استيراد نص ملف تالف أسوأ من رفضه.

const BROKEN = '�';

/** عدد الصفوف اللي فيها أي قيمة نصية فيها � */
function brokenTextRows(rows) {
  let n = 0;
  for (const row of Array.isArray(rows) ? rows : []) {
    if (!row || typeof row !== 'object') continue;
    for (const v of Object.values(row)) {
      if (typeof v === 'string' && v.includes(BROKEN)) { n++; break; }
    }
  }
  return n;
}

/** رسالة الرفض، أو null لو الملف سليم */
function brokenImportError(rows) {
  const n = brokenTextRows(rows);
  if (!n) return null;
  return `ترميز الملف غلط: ${n} صف فيه حروف تالفة (�) بدل العربي — مااتسجّلش أي صف. `
    + 'افتح الملف في Excel واحفظه بصيغة «CSV UTF-8» وجرّب تاني.';
}

module.exports = { brokenTextRows, brokenImportError };

