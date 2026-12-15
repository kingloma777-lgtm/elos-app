'use strict';
/**
 * جرد كامل لحرّاس الأصل بلا شرط جسم: كل `if (route …)` يُعدّ حارسًا.
 * الغرض: معرفة الحرّاس التي أسقطها ماسح parity-01 (بسبب التعليقات)، لا
 * إعادة بناء الجداول — تلك موجودة في original-functions.json.
 */
const fs = require('fs');
const DB = 'D:/elos-full/db.js';
const src = fs.readFileSync(DB, 'utf8');

function maskSource(text) {
  const out = text.split('');
  let i = 0; const n = text.length; let state = 'code'; let quote = null;
  while (i < n) {
    const ch = text[i]; const nx = text[i + 1];
    if (state === 'code') {
      if (ch === '/' && nx === '/') { state = 'line'; out[i] = ' '; out[i + 1] = ' '; i += 2; continue; }
      if (ch === '/' && nx === '*') { state = 'block'; out[i] = ' '; out[i + 1] = ' '; i += 2; continue; }
      if (ch === '"' || ch === "'" || ch === '`') { state = 'str'; quote = ch; i += 1; continue; }
      i += 1; continue;
    }
    if (state === 'line') { if (ch === '\n') { state = 'code'; i += 1; continue; } out[i] = ' '; i += 1; continue; }
    if (state === 'block') {
      if (ch === '*' && nx === '/') { out[i] = ' '; out[i + 1] = ' '; state = 'code'; i += 2; continue; }
      if (ch !== '\n') out[i] = ' '; i += 1; continue;
    }
    if (ch === '\\') { out[i] = ' '; if (i + 1 < n) out[i + 1] = ' '; i += 2; continue; }
    if (ch === quote) { state = 'code'; quote = null; i += 1; continue; }
    if (ch !== '\n') out[i] = ' ';
    i += 1;
  }
  return out.join('');
}
const clean = maskSource(src);
const lineAt = (idx) => src.slice(0, idx).split('\n').length;

function matchParen(text, open) {
  let d = 0;
  for (let i = open; i < text.length; i += 1) {
    if (text[i] === '(') d += 1;
    else if (text[i] === ')') { d -= 1; if (d === 0) return i; }
  }
  return -1;
}

const RES = [
  { kind: 'exact', re: /if\s*\(\s*route\s*===?\s*'([^']+)'/g },
  { kind: 'prefix', re: /if\s*\(\s*route\.startsWith\(\s*'([^']+)'/g },
  { kind: 'regex', re: /if\s*\(\s*route\.match\(\s*\/((?:\\.|[^/\n])+)\/[a-z]*\s*\)/g },
];

const found = [];
for (const { kind, re } of RES) {
  re.lastIndex = 0;
  for (const m of src.matchAll(re)) {
    const condStart = clean.indexOf('(', m.index);
    const condEnd = matchParen(clean, condStart);
    const cond = condEnd > 0 ? src.slice(condStart, condEnd + 1) : src.slice(m.index, m.index + 200);
    const methods = [...new Set(
      [...cond.matchAll(/req\.method\s*===?\s*'(GET|POST|PUT|DELETE|PATCH)'/gi)].map((x) => x[1].toUpperCase()),
    )];
    found.push({
      kind,
      route: kind === 'regex' ? m[1].replace(/\\\//g, '/') : m[1],
      line: lineAt(m.index),
      condMethods: methods,
      hasBlock: condEnd > 0 && clean.indexOf('{', condEnd) - condEnd <= 8,
    });
  }
}

// مقارنة مع مجموعة parity-01
const prev = require('D:/temo/AUDIT-WINDOWS-ISOLATED/parity-01/original-routes.json');
const prevKeys = new Set(prev.routes.map((r) => `${r.kind}:${r.route}`));
const nowKeys = new Set(found.map((g) => `${g.kind}:${g.route}`));

const missed = [...nowKeys].filter((k) => !prevKeys.has(k));
const extra = [...prevKeys].filter((k) => !nowKeys.has(k));

const out = {
  generatedAt: new Date().toISOString(),
  guardOccurrences: found.length,
  distinctGuardKeys: nowKeys.size,
  prevDistinct: prevKeys.size,
  prevPairs: prev.guards,
  missedByPrev: missed.map((k) => {
    const g = found.find((x) => `${x.kind}:${x.route}` === k);
    return { key: k, line: g.line, condMethods: g.condMethods, hasBlock: g.hasBlock };
  }),
  extraInPrev: extra,
  withoutBlock: found.filter((g) => !g.hasBlock).length,
};
fs.writeFileSync('recon-guards2.json', JSON.stringify({ ...out, all: found }, null, 2));

console.log('حرّاس موجودون فعلًا (تكرارات):', out.guardOccurrences);
console.log('مفاتيح متمايزة الآن:', out.distinctGuardKeys, '| في parity-01:', out.prevDistinct);
console.log('أسقطها الماسح القديم:', missed.length);
for (const m of out.missedByPrev) console.log('   ', m.key, '| سطر', m.line, '| أفعال الشرط', m.condMethods.join('/') || '—', '| جسم بلوك:', m.hasBlock);
console.log('زائدة في القديم:', extra.length, extra.join(' '));
console.log('حرّاس بلا جسم بلوك (سطر واحد):', out.withoutBlock);
