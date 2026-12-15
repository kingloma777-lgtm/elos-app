'use strict';
/**
 * mask.js — أداة واحدة مشتركة: تحجب محتوى التعليقات والنصوص بمسافات مع الحفاظ على الطول.
 * الغرض: موازنة الأقواس على كود "نظيف" بنفس الفهارس، ثم استخراج المحتوى من الأصل.
 *
 * هذا هو الإصلاح الجذري للعيب D1: تعليق عربي يحتوي ' كان يفتح "نصاً" لا يُغلق.
 */
function maskSource(src) {
  const out = src.split('');
  const n = src.length;
  let i = 0;
  const blank = (from, to) => { for (let k = from; k < to && k < n; k++) if (out[k] !== '\n') out[k] = ' '; };

  while (i < n) {
    const c = src[i], d = src[i + 1];

    if (c === '/' && d === '/') {              // تعليق سطر
      let j = i; while (j < n && src[j] !== '\n') j++;
      blank(i, j); i = j; continue;
    }
    if (c === '/' && d === '*') {              // تعليق كتلة
      let j = i + 2; while (j < n && !(src[j] === '*' && src[j + 1] === '/')) j++;
      blank(i, Math.min(j + 2, n)); i = Math.min(j + 2, n); continue;
    }
    if (c === "'" || c === '"' || c === '`') { // نص
      let j = i + 1;
      while (j < n) {
        if (src[j] === '\\') { j += 2; continue; }
        if (src[j] === c) { j++; break; }
        if (c !== '`' && src[j] === '\n') break;   // نص غير مغلق: توقف عند السطر
        j++;
      }
      blank(i + 1, j - 1);                        // نبقي علامتي الاقتباس
      i = j; continue;
    }
    i++;
  }
  return out.join('');
}

/** يجد نهاية الكتلة { } بدءاً من فهرس قوس الفتح، على مصدر محجوب */
function matchBrace(masked, open) {
  let depth = 0;
  for (let i = open; i < masked.length; i++) {
    const c = masked[i];
    if (c === '{') depth++;
    else if (c === '}') { depth--; if (depth === 0) return i; }
  }
  return -1;
}

module.exports = { maskSource, matchBrace };
