'use strict';

/**
 * أدوات النصّ والرقم — منقولة من `D:\elos-full\db\context.js:82-332`، حرفًا.
 *
 * لماذا ملف مستقل: هذه الدوال هي **حدّ الإدخال** في كل معالج كتابة عندهم
 * (`reqStr`, `num`, `posInt`, `sanitizeText`, `sanitizeNotes`). لو نسخ كل
 * معالج نسخته، لاختلفت قواعد التنقية بين مسارين يكتبان العمود نفسه — وهو
 * بالضبط ما ينتج عنه صنف اسمه فيه `&amp;` وآخر اسمه فيه `&`.
 *
 * القاعدة: لا تُعدّل هذه الدوال إلا بنقل جديد من `db/context.js`.
 */

const { ValidationError } = require('./errors');
const { strictNum, strictId } = require('./money');

/** خريطة الكيانات — `_HTML_ENTITY_MAP` عندهم (context.js:270). */
const HTML_ENTITY_MAP = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", '#39': "'", '#x27': "'", '#x2f': '/', '#47': '/',
};
const HTML_ENTITY_RE = /&(#x?[0-9a-f]+|[a-z]+);/gi;

/** فكّ الكيانات حتى تثبت — كل دورة تقصّر النص، فالحلقة تقف حتمًا. */
function unescapeHtmlFully(value) {
  let s = String(value);
  let prev;
  do {
    prev = s;
    s = s.replace(HTML_ENTITY_RE, (_, name) => {
      const key = String(name).toLowerCase();
      return Object.prototype.hasOwnProperty.call(HTML_ENTITY_MAP, key) ? HTML_ENTITY_MAP[key] : `&${name};`;
    });
  } while (s !== prev);
  return s;
}

/**
 * `sanitizeText` — context.js:283.
 *
 * يفكّ الكيانات، يحذف الوسوم ومعالجات `on*=`, ثم يعيد ترميز `<>"'&`.
 * القصّ لا يقطع كيانًا في نصفه (`&am`) لأن النداء التالي كان سيرمّز الـ`&`
 * المكسور فينتج نصًّا مختلفًا عن الأول.
 */
function sanitizeText(str, maxLength = 500) {
  if (str === null || str === undefined) return '';
  if (typeof str !== 'string' && typeof str !== 'number') return '';
  let s = unescapeHtmlFully(String(str).trim());
  let prev;
  do {
    prev = s;
    s = s.replace(/<[^>]*>/g, '');
    s = s.replace(/on\w+\s*=/gi, '');
  } while (s !== prev);
  s = s.replace(/[<>"'&]/g, (c) => ({
    '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#x27;', '&': '&amp;',
  }[c] || c));
  if (maxLength && s.length > maxLength) {
    s = s.substring(0, maxLength);
    const amp = s.lastIndexOf('&');
    if (amp !== -1 && s.indexOf(';', amp) === -1) s = s.substring(0, amp);
  }
  return s;
}

/**
 * `sanitizeNotes` — context.js:326. **مختلف عن** `sanitizeText` قصدًا:
 * الملاحظات تُخزَّن خامًا (تُهرَّب وقت العرض)، فحذف الوسوم والـ`on*=` يكفي
 * بلا ترميز — وإلا قرأ الكاشير `&amp;` في ملاحظته.
 */
function sanitizeNotes(notes, maxLength = 2000) {
  if (!notes || (typeof notes !== 'string' && typeof notes !== 'number')) return '';
  let s = String(notes).trim();
  s = s.replace(/<script\b[^<]*(?:(?!<\/script>)<[^<]*)*<\/script>/gi, '');
  s = s.replace(/on\w+\s*=/gi, '');
  return s.substring(0, maxLength);
}

/**
 * `sanitizeName` — context.js:319. اسم إنسان/صنف: عربي ولاتيني وأرقام و`_-.`
 * والمسافات، والباقي يُحذف. القصّ ١٠٠ افتراضيًا.
 */
function sanitizeName(name, maxLength = 100) {
  if (!name || (typeof name !== 'string' && typeof name !== 'number')) return '';
  let s = String(name).trim();
  s = s.replace(/[^\u0600-\u06FF\u0750-\u077F\w\s\-.\s]/g, '');
  return s.substring(0, maxLength);
}

/** `sanitizePhone` — context.js:309. أرقام و`+-` ومسافات فقط، ٢٠ حرفًا. */
function sanitizePhone(phone) {
  if (!phone || (typeof phone !== 'string' && typeof phone !== 'number')) return '';
  return String(phone).replace(/[^\d+\-\s]/g, '').trim().substring(0, 20);
}

/**
 * `sanitizeEnum` — context.js:334. قيمة من قائمة مسموحة أو الافتراضي.
 * المقارنة بعد `toLowerCase` — فـ`VIP` تُقبل كـ`vip`.
 */
function sanitizeEnum(value, allowedValues, defaultValue = '') {
  if (!value) return defaultValue;
  const v = String(value).trim().toLowerCase();
  return allowedValues.includes(v) ? v : defaultValue;
}

/** `reqStr` — context.js:82. نصّ غير فارغ أو خطأ 400. */
function reqStr(value, message, field = 'value') {
  // Type-strict: an object/array/boolean must not coerce to
  // '[object Object]'/'true' and be stored as a name.
  if (typeof value !== 'string') throw new ValidationError('input', field, message);
  const s = value.trim();
  if (!s) throw new ValidationError('input', field, message);
  return s;
}

/**
 * `num` — context.js:88. رقم أو البديل؛ لا يرمي.
 * Violent-audit: التحويل صارم — true/[]/'0x10' ليست أرقامًا فتسقط
 * للبديل بدل أن تصير 1/0/16 في مال أو مخزون.
 */
function num(value, fallback = 0) {
  const n = strictNum(value);
  return n === null ? fallback : n;
}

/** `posNum` — context.js:93. أكبر من صفر أو 400. */
function posNum(value, message, field = 'value') {
  const n = strictNum(value);
  if (n === null || n <= 0) throw new ValidationError('input', field, message);
  return n;
}

/** `posInt` — context.js:99. صحيح موجب أو 400. */
function posInt(value, message, field = 'value') {
  // Violent-audit: parseInt كان يقتطع 1.5 و'1 OR 1=1' إلى 1 فيُحذف/
  // يُباع سجل غير المقصود. المعرّف صحيح موجب كامل أو 400.
  const n = strictId(value);
  if (n === null) throw new ValidationError('input', field, message);
  return n;
}

module.exports = {
  sanitizeText,
  sanitizeNotes,
  sanitizeName,
  sanitizePhone,
  sanitizeEnum,
  reqStr,
  num,
  posNum,
  posInt,
  unescapeHtmlFully,
};
