'use strict';

/**
 * 🔳 QR كـSVG — المرجع `D:\elos-full\db.js:23901`.
 *
 * لماذا في الخلفية لا في الجسر: الجسر ينقل ولا يحسب (tests/shell.test.js:t54)،
 * وحصر المقاس بين 60 و400 حساب. فالمقاس يُقصّ هنا، والجسر يبني الردّ فقط.
 *
 * لماذا QR على الخادم أصلًا: الواجهة معزولة (contextIsolation) فمالهاش وصول
 * للمكتبة؛ إيصال الاستلام يجلبه من هنا ويضعه inline. بلا حالة ولا كتابة.
 */

const qrcode = require('qrcode');

const MIN_SIZE = 60;
const MAX_SIZE = 400;
const DEFAULT_SIZE = 120;
const MAX_TEXT = 512;

/** المقاس كما في الأصل: افتراضي 120، ومحصور بين 60 و400. */
function clampSize(raw) {
  const n = parseInt(raw, 10) || DEFAULT_SIZE;
  return Math.min(MAX_SIZE, Math.max(MIN_SIZE, n));
}

/** النص كما في الأصل: مقصوص على 512 خانة. */
function clampText(raw) {
  return String(raw === undefined || raw === null ? '' : raw).slice(0, MAX_TEXT);
}

/**
 * SVG للرمز. يرمي لو فشل التوليد — والمستدعي يحوّله ردًّا.
 * @param {string} text
 * @param {string|number} size
 */
async function svg(text, size) {
  return qrcode.toString(text, {
    type: 'svg',
    margin: 0,
    width: clampSize(size),
    errorCorrectionLevel: 'M',
  });
}

module.exports = { svg, clampSize, clampText, MIN_SIZE, MAX_SIZE, DEFAULT_SIZE, MAX_TEXT };
