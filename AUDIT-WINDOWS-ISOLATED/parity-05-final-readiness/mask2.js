'use strict';
/**
 * mask2.js — حجب التعليقات فقط، مع **إبقاء النصوص**.
 *
 * لماذا: `maskSource` في الجولة السابقة يحجب محتوى النصوص أيضًا، وهذا صحيح
 * لموازنة الأقواس، لكنه **يمحو أسماء الجداول** لأنها داخل قوالب نصية
 * (`db.prepare(\`INSERT INTO purchase_orders ...\`)`). فكل فحص جدولي يحتاج
 * نسخة تُبقي النصوص وتحجب التعليقات وحدها.
 */
function maskComments(src) {
  const out = src.split('');
  const n = src.length;
  const blank = (a, b) => { for (let k = a; k < b && k < n; k++) if (out[k] !== '\n') out[k] = ' '; };
  let i = 0;
  while (i < n) {
    const c = src[i], d = src[i + 1];
    if (c === '/' && d === '/') { let j = i; while (j < n && src[j] !== '\n') j++; blank(i, j); i = j; continue; }
    if (c === '/' && d === '*') { let j = i + 2; while (j < n && !(src[j] === '*' && src[j + 1] === '/')) j++; blank(i, Math.min(j + 2, n)); i = Math.min(j + 2, n); continue; }
    if (c === "'" || c === '"' || c === '`') {
      let j = i + 1;
      while (j < n) {
        if (src[j] === '\\') { j += 2; continue; }
        if (src[j] === c) { j++; break; }
        if (c !== '`' && src[j] === '\n') break;
        j++;
      }
      i = j; continue;   // لا نحجب المحتوى
    }
    i++;
  }
  return out.join('');
}
module.exports = { maskComments };
