'use strict';
/**
 * recon-v3.js — المسح النهائي (الجولة 15)
 *
 * التصميم: بنية على مصدر محجوب (mask.js)، محتوى من الأصل، نفس الفهارس.
 * هذا يعالج كل العيوب المُثبتة:
 *   D1  تعليق عربي به ' يكسر موازنة الأقواس        -> maskSource
 *   D2  حارس بجملة واحدة بلا كتلة                  -> نهاية الجملة عند ; بمستوى 0
 *   D3  شرط مركّب || بعدة راوتات                    -> كل المسندات
 *   D4  سطح إرسال ثانٍ db/held-*.js                 -> نُمسح
 *   D5  بوابات negated/تفويض                        -> تُستبعد بدليل
 *   D6  راوتات متعددة بنفس البادئة                  -> مُميِّز في المفتاح
 *   D8  أقواس متداخلة بعد if ((route ...))          -> مسح حر لا يعتمد على شكل
 *   D9  طرق مستنتجة من نافذة قصيرة                  -> الطرق من كامل الكتلة
 *
 * قراءة فقط.
 */
const fs = require('fs');
const path = require('path');
const { maskSource, matchBrace } = require('./mask');

const ROOT = 'D:/elos-full';
const OUT = __dirname;

const FILES = [
  'db.js', 'db/held-invoices.js', 'db/held-purchases.js', 'db/middleware.js',
];

const METHOD_RE = /(?:req\.method|(?:^|[^A-Za-z0-9_$.])(?:m|method))\s*===?\s*'([A-Z]+)'/g;
const RESPONSE_RE = /return\s+(?:json|err|okJson|fail|new\s+Response|sendJson|respond)\s*\(/;

function predsOf(cond) {
  const out = [];
  for (const m of cond.matchAll(/route\s*===?\s*'([^']+)'/g)) out.push({ kind: 'exact', route: m[1] });
  for (const m of cond.matchAll(/route\s*\.\s*startsWith\(\s*'([^']+)'\s*\)/g)) out.push({ kind: 'prefix', route: m[1] });
  for (const m of cond.matchAll(/route\s*\.\s*match\(\s*\/((?:\\.|[^/\n])+)\/[a-z]*\s*\)/g))
    out.push({ kind: 'regex', route: m[1].replace(/\\\//g, '/') });
  return out;
}
function discOf(cond) {
  const d = [];
  for (const m of cond.matchAll(/route\s*\.\s*endsWith\(\s*'([^']+)'\s*\)/g)) d.push('ends:' + m[1]);
  for (const m of cond.matchAll(/route\s*\.\s*includes\(\s*'([^']+)'\s*\)/g)) d.push('incl:' + m[1]);
  return d.join('&');
}

const ops = [];
const rejected = [];
const perFile = {};

for (const rel of FILES) {
  const abs = path.join(ROOT, rel);
  const src = fs.readFileSync(abs, 'utf8');
  const masked = maskSource(src);
  if (masked.length !== src.length) throw new Error('mask length drift: ' + rel);

  const lineStarts = [0];
  for (let i = 0; i < src.length; i++) if (src[i] === '\n') lineStarts.push(i + 1);
  const lineOf = (idx) => {
    let lo = 0, hi = lineStarts.length - 1;
    while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (lineStarts[mid] <= idx) lo = mid; else hi = mid - 1; }
    return lo + 1;
  };

  let found = 0;
  // نمشي على كل `if (` في المصدر المحجوب
  const re = /\bif\s*\(/g;
  let m;
  while ((m = re.exec(masked)) !== null) {
    const parenOpen = masked.indexOf('(', m.index);
    // نهاية الشرط: أول ) يوازن
    let depth = 0, pEnd = -1;
    for (let i = parenOpen; i < masked.length; i++) {
      if (masked[i] === '(') depth++;
      else if (masked[i] === ')') { depth--; if (depth === 0) { pEnd = i; break; } }
    }
    if (pEnd < 0) continue;
    const cond = src.slice(parenOpen + 1, pEnd);
    if (!/\broute\b/.test(cond)) continue;

    const preds = predsOf(cond);
    if (!preds.length) continue;

    // نهاية الجسم: كتلة { } أو جملة واحدة حتى ;
    let bStart = pEnd + 1;
    while (bStart < masked.length && /\s/.test(masked[bStart])) bStart++;
    let bodyEnd, isBlock;
    if (masked[bStart] === '{') { bodyEnd = matchBrace(masked, bStart); isBlock = true; }
    else { let k = bStart; while (k < masked.length && masked[k] !== ';') k++; bodyEnd = k; isBlock = false; }
    if (bodyEnd < 0) bodyEnd = Math.min(masked.length, pEnd + 4000);

    const body = src.slice(pEnd + 1, bodyEnd + 1);
    // البوابة negated تبدأ بـ ! دائماً: if (!route.x) أو if (!(route === ...))
    // أما !route.includes(...) داخل الشرط فهو مُميِّز لا نفي
    const negated = /^\s*\(*\s*!/.test(cond);
    const delegation = /(?:heldRoutes|heldPurchases|heldInvoices|heldPurch)\s*\.\s*handle\s*\(/.test(body);
    const hasResponse = RESPONSE_RE.test(body);
    const isHandler = hasResponse && !delegation && !negated;

    if (!isHandler) {
      rejected.push({
        file: rel, line: lineOf(m.index),
        why: negated ? 'NEGATED_GATE' : delegation ? 'DELEGATION_GATE' : 'NO_RESPONSE',
        cond: cond.replace(/\s+/g, ' ').trim().slice(0, 130),
      });
      continue;
    }

    // الطرق: من الشرط، وإلا من كامل الجسم
    let ms = [...new Set([...cond.matchAll(METHOD_RE)].map((x) => x[1]))];
    if (!ms.length) ms = [...new Set([...body.matchAll(METHOD_RE)].map((x) => x[1]))];
    if (!ms.length) ms = ['GET'];

    const disc = discOf(cond);
    for (const p of preds) {
      for (const method of ms) {
        found++;
        ops.push({
          file: rel, line: lineOf(m.index), kind: p.kind, route: p.route, method,
          discriminator: disc, isBlock,
          key: `${p.kind}|${p.route}|${method}${disc ? '|' + disc : ''}`,
        });
      }
    }
  }
  perFile[rel] = found;
}

// إزالة التكرار على مستوى المفتاح، مع تسجيل كل إسقاط
const seen = new Map();
const dups = [];
for (const o of ops) {
  if (seen.has(o.key)) { dups.push({ key: o.key, kept: `${seen.get(o.key).file}:${seen.get(o.key).line}`, dropped: `${o.file}:${o.line}` }); continue; }
  seen.set(o.key, o);
}
const unique = [...seen.values()].sort((a, b) => a.key.localeCompare(b.key));

const count = (arr, fn) => arr.reduce((a, x) => { const k = fn(x); a[k] = (a[k] || 0) + 1; return a; }, {});
const result = {
  generatedAt: new Date().toISOString(),
  rawOccurrences: ops.length,
  duplicateKeys: dups.length,
  uniqueOperations: unique.length,
  uniqueRouteNames: new Set(unique.map((o) => o.route)).size,
  byKind: count(unique, (o) => o.kind),
  byMethod: count(unique, (o) => o.method),
  byFile: count(unique, (o) => o.file),
  withDiscriminator: unique.filter((o) => o.discriminator).length,
  singleStatementHandlers: unique.filter((o) => !o.isBlock).length,
  rejectedCount: rejected.length,
  rejectedByReason: count(rejected, (r) => r.why),
  duplicates: dups,
  rejected,
  operations: unique,
};

fs.writeFileSync(path.join(OUT, 'ops-v3.json'), JSON.stringify(result, null, 2), 'utf8');

console.log('=== المسح النهائي v3 (محجوب + موازنة آمنة) ===');
console.log('وقائع خام:', result.rawOccurrences);
console.log('مفاتيح مكررة:', result.duplicateKeys);
console.log('عمليات فريدة:', result.uniqueOperations);
console.log('أسماء مسارات فريدة:', result.uniqueRouteNames);
console.log('بالبوابة:', JSON.stringify(result.byKind));
console.log('بالطريقة:', JSON.stringify(result.byMethod));
console.log('بالملف:', JSON.stringify(result.byFile));
console.log('بمُميِّز:', result.withDiscriminator, '| بجملة واحدة:', result.singleStatementHandlers);
console.log('مرفوضة:', result.rejectedCount, JSON.stringify(result.rejectedByReason));
console.log('--- التكرارات ---');
for (const d of result.duplicates) console.log('  ', d.key, '| أُبقي', d.kept, '| أُسقط', d.dropped);
