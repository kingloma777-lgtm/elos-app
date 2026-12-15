'use strict';

/**
 * `dateRangeSargable` — db.js:49، منقولة حرفيًا.
 *
 * ⚠️ **ليست** `date(col) >= date(?)`: الأصل يقارن العمود الخام بحدّ سفلي،
 * ويستخدم `< date(?, '+1 day')` للحد الأعلى. النتيجة أن السطر الواقع في يوم
 * النهاية **داخل** المدى، وأن العمود يبقى قابلًا لاستخدام الفهرس (بلا دالة
 * عليه) — وهو سبب وجود الدالة أصلًا.
 *
 * الفرق ليس نظريًا: `date(col) BETWEEN` يفشل في التقاط سطور يوم النهاية لو
 * العمود يحمل وقتًا، و`col <= date(?)` يفشل في التقاط ما بعد منتصف الليل.
 */
function dateRangeSargable(col, fromParam, toParam) {
  const parts = [];
  if (fromParam) parts.push(`${col} >= date(${fromParam})`);
  if (toParam) parts.push(`${col} < date(${toParam}, '+1 day')`);
  return parts.length ? parts.join(' AND ') : '1=1';
}

module.exports = { dateRangeSargable };
