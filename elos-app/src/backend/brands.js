'use strict';

/**
 * توحيد أسماء الشركات — منقول من `elos-full/db/context.js:117-217`.
 *
 * لماذا في الخلفية: مفتاح الصنف (`sku_key`) يُحسب في SQL على كل فرع، فلازم
 * نفس التوحيد في الاثنين — وإلا صار «ايفون 13» و«Apple 13» صنفين.
 *
 * ⚠️ فرق واحد معلن: الأصل يقرأ قاموس النشاط من `renderer/js/industry.js`
 * (`ElosIndustry.get(industry).brandCanonical`) — وهو ملف واجهة لا وحدة خلفية.
 * فنستخدم القائمة الأساسية (١٢ ماركة موبايل) دائمًا. الأثر: محل خياطة له
 * قاموس ماركات مختلف يُوحَّد بقائمة الموبايل. تجميع أصناف فقط، لا رقم مال.
 */

/** القائمة الأساسية — حرفًا من الأصل. */
const BRAND_CANONICAL = Object.freeze([
  { name: 'Apple', aliases: ['iphone', 'ايفون', 'آيفون'] },
  { name: 'Samsung', aliases: ['galaxy', 'سامسونج'] },
  { name: 'Oppo', aliases: ['اوبو', 'أوبو'] },
  { name: 'Xiaomi', aliases: ['redmi', 'poco', 'شاومي'] },
  { name: 'Realme', aliases: ['ريلمي'] },
  { name: 'Vivo', aliases: ['فيفو'] },
  { name: 'Huawei', aliases: ['هواوي'] },
  { name: 'NOKIA', aliases: ['نوكيا'] },
  { name: 'HONOR', aliases: ['هونر'] },
  { name: 'Infinix', aliases: ['انفنكس', 'إنفنكس', 'انفينكس', 'hot', 'smart'] },
  { name: 'TECNO', aliases: ['تكنو', 'spark', 'camon', 'pova'] },
  { name: 'itel', aliases: ['ايتل', 'إيتل'] },
]);

/** مسافة Damerau-Levenshtein (إدراج/حذف/استبدال/تبديل حرفين متجاورين) */
function brandEditDistance(a, b) {
  const m = a.length;
  const n = b.length;
  if (Math.abs(m - n) > 2) return 99;
  const d = Array.from({ length: m + 1 }, (_, i) => [i, ...Array(n).fill(0)]);
  for (let j = 0; j <= n; j++) d[0][j] = j;
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
      }
    }
  }
  return d[m][n];
}

function normalizeBrandWith(raw, canonical = BRAND_CANONICAL) {
  const lower = String(raw).toLowerCase();
  const firstWord = lower.split(' ')[0];

  for (const b of canonical) {
    const canon = b.name.toLowerCase();
    if (lower === canon || firstWord === canon) return b.name;
    if (b.aliases.includes(lower) || b.aliases.includes(firstWord)) return b.name;
  }
  // الأخطاء الإملائية: نقارن الاسم كله فقط (لا أول كلمة) حتى لا نعبث بأسماء
  // مركّبة مقصودة، وبمسافة مسموحة على قدر طول الاسم القياسي.
  const sorted = lower.split('').sort().join('');
  for (const b of canonical) {
    const canon = b.name.toLowerCase();
    const maxDist = canon.length >= 6 ? 2 : (canon.length >= 4 ? 1 : 0);
    if (maxDist && brandEditDistance(lower, canon) <= maxDist) return b.name;
    // نفس الحروف بترتيب متبعثر (NIFNIXI ← INFINIX) — مسافة التحرير تفشل فيها
    if (canon.length >= 5 && sorted === canon.split('').sort().join('')) return b.name;
  }
  return raw;
}

function normalizeBrand(v) {
  if (v === null || v === undefined) return v;
  const raw = String(v).trim().replace(/\s+/g, ' ');
  if (!raw) return raw;
  return normalizeBrandWith(raw, BRAND_CANONICAL);
}

module.exports = { BRAND_CANONICAL, brandEditDistance, normalizeBrandWith, normalizeBrand };
