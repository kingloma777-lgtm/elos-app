'use strict';
/**
 * recon-definitive.js — v2 (الجولة 15، §3A/§3B/§3C)
 *
 * عيوب المساحات السابقة، كلها مُثبتة بدليل سطري:
 *   D1  تعليق عربي يحتوي ' يكسر موازنة الأقواس          -> مسح سطري بلا موازنة كتل
 *   D2  حارس بجملة واحدة بلا كتلة يُسقط                 -> لا نشترط كتلة
 *   D3  شرط مركّب || يحمل عدة راوتات في سطر              -> نلتقط كل المسندات
 *   D4  سطح إرسال ثانٍ db/held-*.js                      -> نمسح الوحدات
 *   D5  بوابات negated/تفويض تُحسب عمليات                -> نستبعدها
 *   D6  راوتات متعددة بنفس البادئة يفترقها includes/endsWith -> مُميِّز داخل المفتاح
 *   D7  عدّاد الأقواس كان يراكم عبر الأسطر               -> إصلاح الحلقة
 *
 * قراءة فقط.
 */
const fs = require('fs');
const path = require('path');

const ROOT = 'D:/elos-full';
const OUT = __dirname;

const FILES = [
  { rel: 'db.js', abs: path.join(ROOT, 'db.js') },
  { rel: 'db/held-invoices.js', abs: path.join(ROOT, 'db/held-invoices.js') },
  { rel: 'db/held-purchases.js', abs: path.join(ROOT, 'db/held-purchases.js') },
  { rel: 'db/middleware.js', abs: path.join(ROOT, 'db/middleware.js') },
];

const METHOD_RE = /(?:req\.method|(?:^|[^A-Za-z0-9_$.])(?:m|method))\s*===?\s*'([A-Z]+)'/g;
const RESPONSE = /return\s+(?:json|err|okJson|fail|new\s+Response|sendJson|respond)\s*\(/;

function isNegated(cond) { return /!\s*\(?\s*route\b/.test(cond); }
function isDelegation(ahead) { return /(?:heldRoutes|heldPurchases|heldInvoices|heldPurch)\s*\.\s*handle\s*\(/.test(ahead); }

function predicates(cond) {
  const out = [];
  for (const m of cond.matchAll(/route\s*===?\s*'([^']+)'/g)) out.push({ kind: 'exact', route: m[1] });
  for (const m of cond.matchAll(/route\s*\.\s*startsWith\(\s*'([^']+)'\s*\)/g)) out.push({ kind: 'prefix', route: m[1] });
  for (const m of cond.matchAll(/route\s*\.\s*match\(\s*\/((?:\\.|[^/\n])+)\/[a-z]*\s*\)/g))
    out.push({ kind: 'regex', route: m[1].replace(/\\\//g, '/') });
  return out;
}

/** مُميِّز: includes/endsWith على route نفسه (لا على parts) */
function discriminator(cond) {
  const d = [];
  for (const m of cond.matchAll(/route\s*\.\s*endsWith\(\s*'([^']+)'\s*\)/g)) d.push('ends:' + m[1]);
  for (const m of cond.matchAll(/route\s*\.\s*includes\(\s*'([^']+)'\s*\)/g)) d.push('incl:' + m[1]);
  return d.join('&');
}

function methodsOf(cond, ahead) {
  const inCond = [...cond.matchAll(METHOD_RE)].map((x) => x[1]);
  if (inCond.length) return [...new Set(inCond)];
  const inBody = [...ahead.matchAll(METHOD_RE)].map((x) => x[1]);
  if (inBody.length) return [...new Set(inBody)];
  return ['GET'];
}

/** يجمع الشرط عبر أسطر حتى تتوازن الأقواس فعلاً (لا تراكم) */
function gatherCondition(lines, i) {
  let depth = 0;
  for (let k = 0; k < 4; k++) {
    const seg = lines[i + k];
    if (seg === undefined) break;
    for (const ch of seg) { if (ch === '(') depth++; else if (ch === ')') depth--; }
    if (depth <= 0) return lines.slice(i, i + k + 1).join(' ');
  }
  return lines.slice(i, i + 4).join(' ');
}

const ops = [];
const rejected = [];

for (const f of FILES) {
  const lines = fs.readFileSync(f.abs, 'utf8').split(/\r?\n/);

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!/\bif\s*\(/.test(line) || !/\broute\b/.test(line)) continue;

    const cond = gatherCondition(lines, i);
    const preds = predicates(cond);
    if (!preds.length) continue;

    const ahead = lines.slice(i, Math.min(lines.length, i + 60)).join('\n');
    const negated = isNegated(cond);
    const delegation = isDelegation(ahead);
    const isHandler = RESPONSE.test(ahead) && !delegation;

    if (negated || delegation || !isHandler) {
      rejected.push({
        file: f.rel, line: i + 1,
        why: negated ? 'NEGATED_GATE' : delegation ? 'DELEGATION_GATE' : 'NON_HANDLER_GATE',
        cond: cond.replace(/\s+/g, ' ').slice(0, 150),
      });
      continue;
    }

    const disc = discriminator(cond);
    const ms = methodsOf(cond, ahead);
    for (const p of preds) {
      for (const method of ms) {
        ops.push({
          file: f.rel, line: i + 1, kind: p.kind, route: p.route, method, discriminator: disc,
          key: `${p.kind}|${p.route}|${method}${disc ? '|' + disc : ''}`,
        });
      }
    }
  }
}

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
  byKind: count(unique, (o) => o.kind),
  byMethod: count(unique, (o) => o.method),
  byFile: count(unique, (o) => o.file),
  withDiscriminator: unique.filter((o) => o.discriminator).length,
  rejectedCount: rejected.length,
  rejectedByReason: count(rejected, (r) => r.why),
  duplicates: dups,
  rejected,
  operations: unique,
};

fs.writeFileSync(path.join(OUT, 'ops-definitive.json'), JSON.stringify(result, null, 2), 'utf8');

console.log('=== المسح النهائي v2 ===');
console.log('وقائع خام:', result.rawOccurrences);
console.log('مفاتيح مكررة:', result.duplicateKeys);
console.log('عمليات فريدة:', result.uniqueOperations);
console.log('بالبوابة:', JSON.stringify(result.byKind));
console.log('بالطريقة:', JSON.stringify(result.byMethod));
console.log('بالملف:', JSON.stringify(result.byFile));
console.log('بمُميِّز:', result.withDiscriminator);
console.log('مرفوضة:', result.rejectedCount, JSON.stringify(result.rejectedByReason));
console.log('--- التكرارات المتبقية ---');
for (const d of result.duplicates) console.log('  ', d.key, '| أُبقي', d.kept, '| أُسقط', d.dropped);
