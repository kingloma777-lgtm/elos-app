'use strict';
/**
 * الجرد النهائي للعمليات — بمسح نصّي على مستوى السطر، لا بمطابقة أقواس.
 *
 * سبب التخلّي عن مطابقة الأقواس: ملف `db.js` يحوي تعبيرات قوالب ونصوصًا
 * عربية، وأي خلل واحد في ماسح النصوص يجعل مطابقة الأقواس تجري إلى نهاية
 * الملف (رأينا `parenEnd = 958156` لشرط في السطر 17709). المسح النصّي
 * لا يعتمد على ذلك، ونتيجته قابلة للتحقق يدويًا سطرًا بسطر.
 *
 * القاعدة: كل سطر يحمل `if (` و`route` يُفحص؛ تُستخرج منه كل المسندات.
 * الأسطر التي لا تُغلق شرطها تُكمَّل بالسطر التالي (حتى 3 أسطر).
 */
const fs = require('fs');
const ROOT = 'D:/elos-full';

const FILES = ['db.js', ...fs.readdirSync(`${ROOT}/db`).filter((f) => f.endsWith('.js')).map((f) => `db/${f}`)];

// ملفات فيها معالجات فعلًا (تفحص كاملة) — والباقي يُفحص لكن تُستبعد بواباته
const HANDLER_FILES = new Set(['db.js', 'db/held-invoices.js', 'db/held-purchases.js']);

const RESPONSE = /return\s+(?:json|err|okJson|fail|new Response|Response\.json)\s*\(/;

const ops = [];
const gates = [];

for (const rel of FILES) {
  const lines = fs.readFileSync(`${ROOT}/${rel}`, 'utf8').split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (!/\bif\s*\(/.test(line) || !/\broute\b/.test(line)) continue;

    // الشرط: من `if (` حتى إغلاق القوس — يُكمَّل بالسطور التالية عند الحاجة
    let cond = line;
    let extra = 0;
    while ((cond.split('(').length - 1) > (cond.split(')').length - 1) && i + extra + 1 < lines.length && extra < 3) {
      extra += 1; cond += `\n${lines[i + extra]}`;
    }
    if ((cond.split('(').length - 1) > (cond.split(')').length - 1)) continue; // شرط غير مغلق

    const preds = [];
    for (const x of cond.matchAll(/route\s*===?\s*'([^']+)'/g)) preds.push({ kind: 'exact', route: x[1] });
    for (const x of cond.matchAll(/route\.startsWith\(\s*'([^']+)'\s*\)/g)) preds.push({ kind: 'prefix', route: x[1] });
    for (const x of cond.matchAll(/route\.match\(\s*\/((?:\\.|[^/\n])+)\/[a-z]*\s*\)/g)) preds.push({ kind: 'regex', route: x[1].replace(/\\\//g, '/') });
    if (!preds.length) continue;

    // هل هذا معالج أم بوابة؟ نقرأ حتى 40 سطرًا بعد الشرط
    const ahead = lines.slice(i, Math.min(lines.length, i + 40)).join('\n');
    const isHandler = RESPONSE.test(ahead) && HANDLER_FILES.has(rel);

    if (!isHandler) {
      gates.push({ file: rel, line: i + 1, preds: preds.map((p) => `${p.kind}:${p.route}`) });
      continue;
    }

    const methods = [...new Set([...cond.matchAll(/(?:req\.method|\bm)\s*===?\s*'(GET|POST|PUT|DELETE|PATCH)'/gi)]
      .map((x) => x[1].toUpperCase()))];
    const disc = [...cond.matchAll(/(?:endsWith|includes)\(\s*'([^']+)'\s*\)/g)].map((x) => x[1]).join('+');

    for (const p of preds) {
      for (const method of (methods.length ? methods : ['GET'])) {
        ops.push({ file: rel, kind: p.kind, route: p.route, discriminator: disc, method, line: i + 1 });
      }
    }
  }
}

const key = (o) => `${o.kind}|${o.route}|${o.discriminator}|${o.method}`;
const seen = new Map(); const dups = [];
for (const o of ops) {
  const k = key(o);
  if (seen.has(k)) { dups.push({ key: k, first: seen.get(k).line, again: o.line, file: o.file }); continue; }
  seen.set(k, o);
}
const uniq = [...seen.values()];
uniq.forEach((o, i) => { o.id = `OP-${String(i + 1).padStart(3, '0')}`; });

fs.writeFileSync('ops-final.json', JSON.stringify({
  generatedAt: new Date().toISOString(),
  files: FILES.length,
  raw: ops.length, duplicates: dups, gates: gates.length, total: uniq.length, ops: uniq,
}, null, 2));

const byFile = {}; for (const o of uniq) byFile[o.file] = (byFile[o.file] || 0) + 1;
console.log('خام:', ops.length, '| مكرّر:', dups.length, '| نهائي:', uniq.length);
console.log('بالبوابة:', JSON.stringify({ exact: uniq.filter((o) => o.kind === 'exact').length, prefix: uniq.filter((o) => o.kind === 'prefix').length, regex: uniq.filter((o) => o.kind === 'regex').length }));
console.log('بالملف:', JSON.stringify(byFile));
console.log('بوابات:', gates.length);
console.log('تكرارات:', dups.length);
for (const d of dups.slice(0, 8)) console.log('  ', d.key, d.file, d.first, '→', d.again);
