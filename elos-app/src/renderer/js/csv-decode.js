// ═══════════════════════════════════════════════════════════════════
// 🧾 قراءة ملف CSV بترميزه الصح (استيراد قطع الغيار/الإكسسوارات/العملاء/الموردين)
// ═══════════════════════════════════════════════════════════════════
// Excel على ويندوز عربي بيحفظ «CSV (Comma delimited)» بترميز windows-1256 مش UTF-8.
// الاستيراد كان بيقرا الملف UTF-8 على طول (`readAsText(file, 'UTF-8')`)، فكل حرف عربي
// بيتحوّل لـ � ويتسجّل كده في القاعدة — عميل نوفمبر 2026: 2,384 قطعة غيار بأسماء تالفة.
//
//   • الملف UTF-8 سليم (بـBOM أو من غيره) → زي ما هو.
//   • البايتات مش UTF-8 صالح → windows-1256.
// الملف اللي حروفه تالفة **جوّاه** أصلاً (اتحفظ بعد ما باظ) بيعدّي من هنا UTF-8 سليم وفيه �،
// والسيرفر بيرفضه (db/import-text.js).
(function (root) {
  'use strict';

  /** @param {ArrayBuffer|Uint8Array} input → { text, encoding } */
  function elosDecodeCsvBytes(input) {
    const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
    try {
      return { text: new TextDecoder('utf-8', { fatal: true }).decode(bytes), encoding: 'utf-8' };
    } catch (_) {
      return { text: new TextDecoder('windows-1256').decode(bytes), encoding: 'windows-1256' };
    }
  }

  /** بديل `reader.readAsText(file, 'UTF-8')` — بيرجّع نص الملف */
  function elosReadCsvText(file) {
    return file.arrayBuffer().then((buf) => elosDecodeCsvBytes(buf).text);
  }

  if (typeof module !== 'undefined' && module.exports) module.exports = { elosDecodeCsvBytes, elosReadCsvText };
  if (root) { root.elosDecodeCsvBytes = elosDecodeCsvBytes; root.elosReadCsvText = elosReadCsvText; }
})(typeof window !== 'undefined' ? window : null);

