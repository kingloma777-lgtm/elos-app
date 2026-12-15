'use strict';
/**
 * إعادة استخراج حرّاس الأصل بماسح يفهم التعليقات والنصوص.
 *
 * سبب إعادة الاستخراج: ماسح parity-01 (`trace-original.js:20`) يعدّ `'` داخل
 * تعليق عربي بداية نص، فلا يجد قوس الإغلاق ويعيد -1، فيُسقط الحارس كاملًا.
 * مثال مثبت: `if (route === 'sales')` في db.js:5923 — موجود في الملف،
 * وregex يجده، وماسح الأقواس يُسقطه.
 */
const fs = require('fs');
const DB = 'D:/elos-full/db.js';
const src = fs.readFileSync(DB, 'utf8');

/** نسخة بنفس الطول: التعليقات ومحتوى النصوص تُستبدل بمسافات. */
function maskSource(text) {
  const out = text.split('');
  let i = 0;
  const n = text.length;
  let state = 'code';
  let quote = null;
  while (i < n) {
    const ch = text[i]; const nx = text[i + 1];
    if (state === 'code') {
      if (ch === '/' && nx === '/') { state = 'line'; out[i] = ' '; out[i + 1] = ' '; i += 2; continue; }
      if (ch === '/' && nx === '*') { state = 'block'; out[i] = ' '; out[i + 1] = ' '; i += 2; continue; }
      if (ch === '"' || ch === "'" || ch === '`') { state = 'str'; quote = ch; i += 1; continue; }
      i += 1; continue;
    }
    if (state === 'line') {
      if (ch === '\n') { state = 'code'; i += 1; continue; }
      out[i] = ' '; i += 1; continue;
    }
    if (state === 'block') {
      if (ch === '*' && nx === '/') { out[i] = ' '; out[i + 1] = ' '; state = 'code'; i += 2; continue; }
      if (ch !== '\n') out[i] = ' ';
      i += 1; continue;
    }
    // داخل نص: نُبقي على الأقواس المعكوسة، ونمسح الباقي
    if (ch === '\\') { out[i] = ' '; if (i + 1 < n) out[i + 1] = ' '; i += 2; continue; }
    if (ch === quote) { state = 'code'; quote = null; i += 1; continue; }
    if (ch !== '\n') out[i] = ' ';
    i += 1;
  }
  return out.join('');
}

const clean = maskSource(src);

function matchBrace(text, open) {
  let d = 0;
  for (let i = open; i < text.length; i += 1) {
    if (text[i] === '{') d += 1;
    else if (text[i] === '}') { d -= 1; if (d === 0) return i; }
  }
  return -1;
}
function matchParen(text, open) {
  let d = 0;
  for (let i = open; i < text.length; i += 1) {
    if (text[i] === '(') d += 1;
    else if (text[i] === ')') { d -= 1; if (d === 0) return i; }
  }
  return -1;
}
const lineAt = (idx) => src.slice(0, idx).split('\n').length;

const RES = [
  { kind: 'exact', re: /if\s*\(\s*route\s*===?\s*'([^']+)'/g },
  { kind: 'prefix', re: /if\s*\(\s*route\.startsWith\(\s*'([^']+)'/g },
  { kind: 'regex', re: /if\s*\(\s*route\.match\(\s*\/((?:\\.|[^/\n])+)\/[a-z]*\s*\)/g },
];

const guards = [];
for (const { kind, re } of RES) {
  re.lastIndex = 0;
  for (const m of src.matchAll(re)) {
    const condStart = clean.indexOf('(', m.index);
    const condEnd = matchParen(clean, condStart);
    if (condEnd < 0) continue;
    const braceOpen = clean.indexOf('{', condEnd);
    if (braceOpen < 0 || braceOpen - condEnd > 8) continue;
    const braceEnd = matchBrace(clean, braceOpen);
    if (braceEnd < 0) continue;

    const cond = src.slice(condStart, condEnd + 1);
    const body = src.slice(braceOpen, braceEnd + 1);
    const methods = [...new Set(
      [...`${cond}\n${body}`.matchAll(/req\.method\s*===?\s*'(GET|POST|PUT|DELETE|PATCH)'/gi)].map((x) => x[1].toUpperCase()),
    )];
    const suffixes = [...cond.matchAll(/endsWith\(\s*'([^']+)'\s*\)/g)].map((x) => x[1]);

    guards.push({
      kind,
      route: kind === 'regex' ? m[1].replace(/\\\//g, '/') : m[1],
      methods: methods.length ? methods : ['GET'],
      line: lineAt(m.index),
      lines: body.split('\n').length,
      suffixes,
      hasTx: /\.transaction\(|BEGIN IMMEDIATE/.test(body),
    });
  }
}

guards.sort((a, b) => a.line - b.line);

// إسقاط التكرار: نفس (النوع، المسار، الفعل، السطر)
const seen = new Set();
const uniq = [];
for (const g of guards) {
  for (const method of g.methods) {
    const k = `${g.kind}|${g.route}|${method}|${g.line}`;
    if (seen.has(k)) continue;
    seen.add(k);
    uniq.push({ ...g, method });
  }
}

const byRoute = new Map();
for (const g of uniq) {
  const k = `${g.kind}:${g.route}`;
  if (!byRoute.has(k)) byRoute.set(k, { route: g.route, kind: g.kind, methods: new Set(), lines: [] });
  byRoute.get(k).methods.add(g.method);
  byRoute.get(k).lines.push(g.line);
}

const report = {
  generatedAt: new Date().toISOString(),
  source: DB,
  rawGuards: guards.length,
  pairs: uniq.length,
  distinctRoutes: byRoute.size,
  byKind: {
    exact: uniq.filter((g) => g.kind === 'exact').length,
    prefix: uniq.filter((g) => g.kind === 'prefix').length,
    regex: uniq.filter((g) => g.kind === 'regex').length,
  },
  droppedByOldScanner: null,
};
fs.writeFileSync('recon-guards.json', JSON.stringify({ report, guards: uniq, routes: [...byRoute.values()].map((r) => ({ ...r, methods: [...r.methods] })) }, null, 2));

console.log('حرّاس خام:', report.rawGuards);
console.log('أزواج (مسار×فعل):', report.pairs);
console.log('مسارات متمايزة:', report.distinctRoutes);
console.log('بالبوابة:', JSON.stringify(report.byKind));
