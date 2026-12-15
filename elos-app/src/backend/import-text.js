'use strict';

/**
 * 🧾 حارس الاستيراد: نص تالف (�) لا يُسجَّل — **منقول حرفًا** من
 * `D:\elos-full\db\import-text.js`.
 *
 * U+FFFD = «الحرف ده ما عرفتش أقراه». وجوده في اسم قادم من ملف معناه أن
 * الملف قُرئ بترميز خطأ (CSV من Excel بـwindows-1256 قُرئ UTF-8) أو حُفظ
 * بعد أن فسد. الاستيراد كان يسجّله كما هو: عميل نوفمبر 2026 أدخل 2,384 قطعة
 * غيار اسمها «����X660» ولم يوقفه أحد.
 *
 * القراءة نفسها أُصلحت في الواجهة (renderer/js/csv-decode.js)؛ هذا خط
 * الدفاع الثاني على الخادم: **الملف كله يُرفض** — استيراد نصف ملف تالف
 * أسوأ من رفضه.
 *
 * مواضع الأصل (db.js): 12985 · 14257 · 26600 (إكسسوارات) · 39654 (قطع صيانة).
 */

const BROKEN = '\uFFFD';

/** عدد الصفوف التي فيها أي قيمة نصية تحوي � */
function brokenTextRows(rows) {
  let n = 0;
  for (const row of Array.isArray(rows) ? rows : []) {
    if (!row || typeof row !== 'object') continue;
    for (const v of Object.values(row)) {
      if (typeof v === 'string' && v.includes(BROKEN)) { n += 1; break; }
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
