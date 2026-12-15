'use strict';
/**
 * ELOS-PARITY-02 — فهرس مسارات الأصل وجداولها.
 *
 * قراءة فقط على `D:/elos-full/db.js` (نسخة بايت-مطابقة للأصل المثبَّت).
 *
 * لكل حارس مسار (`route === 'x'` أو `route.startsWith('x')`) يستخرج:
 *   الفعل، السطر، امتداد الكتلة، والجداول التي يقرأها/يكتبها.
 * الجداول تُستخرج من الكتلة نفسها فقط — لا من الملف كلّه.
 */

const fs = require('fs');

const DB = 'D:/elos-full/db.js';
const OUT = 'D:/temo/AUDIT-WINDOWS-ISOLATED/parity-01/original-routes.json';

const src = fs.readFileSync(DB, 'utf8');
const lines = src.split(/\r?\n/);

function matchBrace(text, open) {
  let depth = 0; let q = null;
  for (let i = open; i < text.length; i += 1) {
    const ch = text[i];
    if (q) { if (ch === '\\') { i += 1; continue; } if (ch === q) q = null; continue; }
    if (ch === '"' || ch === "'" || ch === '`') { q = ch; continue; }
    if (ch === '{') depth += 1;
    else if (ch === '}') { depth -= 1; if (depth === 0) return i; }
  }
  return -1;
}

const guards = [];
const reExact = /if\s*\(\s*route\s*===?\s*'([^']+)'/g;
const rePrefix = /if\s*\(\s*route\.startsWith\(\s*'([^']+)'/g;
// نموذج ثالث لم يكن مأخوذًا في الحسبان: `route.match(/^payment-wallets\/\d+$/)`.
// إغفاله كان يجعل ٤٢ مسارًا (الخزائن، الأقساط، الجرد، الحسابات البنكية)
// تبدو «غير موجودة في الأصل» فتُصنَّف NOT_APPLICABLE — خطأ في الاتجاه الآمن
// لكنه خطأ: يُخفي نقصًا حقيقيًا في الجديد.
const reMatch = /if\s*\(\s*route\.match\(\s*\/((?:\\.|[^/\n])+)\/[a-z]*\s*\)/g;

for (const re of [reExact, rePrefix, reMatch]) {
  for (const m of src.matchAll(re)) {
    const line = src.slice(0, m.index).split('\n').length;
    // نص الشرط كاملًا: من `if (` حتى القوس الحاكم
    const condStart = src.indexOf('(', m.index);
    let depth = 0; let condEnd = -1;
    for (let i = condStart; i < src.length; i += 1) {
      if (src[i] === '(') depth += 1;
      else if (src[i] === ')') { depth -= 1; if (depth === 0) { condEnd = i; break; } }
    }
    if (condEnd < 0) continue;
    const cond = src.slice(condStart, condEnd + 1);
    const braceOpen = src.indexOf('{', condEnd);
    if (braceOpen < 0 || braceOpen - condEnd > 4) continue;
    const braceEnd = matchBrace(src, braceOpen);
    if (braceEnd < 0) continue;
    const body = src.slice(braceOpen, braceEnd + 1);

    const methods = [...new Set([...cond.matchAll(/req\.method\s*===?\s*'(GET|POST|PUT|DELETE|PATCH)'/gi)]
      .map((x) => x[1].toUpperCase()))];

    const tables = new Set();
    for (const t of body.matchAll(/\b(?:INSERT\s+(?:OR\s+\w+\s+)?INTO|UPDATE|DELETE\s+FROM|FROM|JOIN)\s+([A-Za-z_][\w]*)/gi)) {
      const name = t[1];
      if (/^(SELECT|WHERE|SET|VALUES|sqlite|json|json_each|temp|main)$/i.test(name)) continue;
      tables.add(name);
    }
    const writes = new Set();
    for (const t of body.matchAll(/\bINSERT\s+(?:OR\s+\w+\s+)?INTO\s+([A-Za-z_][\w]*)/gi)) writes.add(t[1]);
    for (const t of body.matchAll(/\bUPDATE\s+([A-Za-z_][\w]*)\s+SET\b/gi)) writes.add(t[1]);
    for (const t of body.matchAll(/\bDELETE\s+FROM\s+([A-Za-z_][\w]*)/gi)) writes.add(t[1]);

    const kind = re === reExact ? 'exact' : (re === rePrefix ? 'prefix' : 'regex');
    guards.push({
      route: kind === 'regex' ? m[1].replace(/\\\//g, '/') : m[1],
      pattern: kind === 'regex' ? m[1].replace(/\\\//g, '/') : null,
      kind,
      methods: methods.length ? methods : ['GET'],
      line,
      lines: body.split('\n').length,
      tables: [...tables],
      writes: [...writes],
    });
  }
}

guards.sort((a, b) => a.line - b.line);

// دمج: مسار واحد بأفعال متعدّدة على أسطر متقاربة
const byRoute = new Map();
for (const g of guards) {
  const key = `${g.kind}:${g.route}`;
  if (!byRoute.has(key)) {
    byRoute.set(key, { route: g.route, pattern: g.pattern || null, kind: g.kind, methods: new Set(), line: g.line, handlers: [], tables: new Set(), writes: new Set() });
  }
  const e = byRoute.get(key);
  g.methods.forEach((m) => e.methods.add(m));
  e.handlers.push({ line: g.line, methods: g.methods, lines: g.lines, tables: g.tables, writes: g.writes });
  g.tables.forEach((t) => e.tables.add(t));
  g.writes.forEach((t) => e.writes.add(t));
}

const out = [...byRoute.values()].map((e) => ({
  route: e.route,
  pattern: e.pattern,
  kind: e.kind,
  methods: [...e.methods],
  firstLine: e.line,
  handlers: e.handlers,
  tables: [...e.tables].sort(),
  writes: [...e.writes].sort(),
}));

fs.writeFileSync(OUT, JSON.stringify({
  generatedAt: new Date().toISOString(),
  source: DB,
  guards: guards.length,
  distinct: out.length,
  routes: out.sort((a, b) => a.firstLine - b.firstLine),
}, null, 2));

const withWrites = out.filter((r) => r.writes.length);
console.log('حرّاس مسارات:', guards.length, '| مسارات متمايزة:', out.length, '| منها كاتبة:', withWrites.length);
console.log('أفعال:', JSON.stringify(out.reduce((a, r) => { r.methods.forEach((m) => { a[m] = (a[m] || 0) + 1; }); return a; }, {})));
console.log('\n— مسارات كاتبة (أول ٣٠) —');
for (const r of withWrites.slice(0, 30)) {
  console.log(`  ${r.methods.join('/').padEnd(10)} ${r.route.padEnd(28)} سطر ${String(r.firstLine).padStart(5)} → ${r.writes.slice(0, 4).join(', ')}`);
}
