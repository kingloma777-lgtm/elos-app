'use strict';
/**
 * ELOS-FULL-PARITY-01 — مستخرج المسارات (v2).
 * قراءة فقط.
 *
 * v1 كان يبحث عن حارس الطريقة في ٣ أسطر فقط، فأخطأ في `login` و`sell`
 * وغيرهما حيث يكون الحارس داخل الكتلة. v2 يمسح الكتلة كاملة: من سطر
 * `route === 'x'` حتى سطر `route ===` التالي.
 * ويجمع المسارات الديناميكية `route.startsWith('x/')` منفصلة.
 */

const fs = require('fs');
const path = require('path');

const ORIG = 'D:/elos-full/db.js';
const NEW = 'D:/temo/elos-app/src/main/elos-db.js';
const OUT = 'D:/temo/AUDIT-WINDOWS-ISOLATED/parity-01';

const METHODS = ['GET', 'POST', 'PUT', 'DELETE', 'PATCH'];

function extractOriginal() {
  const lines = fs.readFileSync(ORIG, 'utf8').split(/\r?\n/);
  const starts = [];
  for (let i = 0; i < lines.length; i += 1) {
    if (/route === '/.test(lines[i])) starts.push(i);
  }
  const rows = [];
  for (let k = 0; k < starts.length; k += 1) {
    const from = starts[k];
    const to = k + 1 < starts.length ? starts[k + 1] : Math.min(lines.length, from + 80);
    const block = lines.slice(from, to).join('\n');
    const names = [...block.matchAll(/route === '([^']+)'/g)].map((m) => m[1]);
    const methods = new Set();
    for (const m of block.matchAll(/req\.method\s*===\s*'(GET|POST|PUT|DELETE|PATCH)'/g)) methods.add(m[1]);
    if (methods.size === 0) methods.add('GET'); // بلا حارس = GET
    for (const name of names) {
      for (const method of methods) rows.push({ method, route: name, line: from + 1 });
    }
  }

  // المسارات الديناميكية
  const dyn = new Map();
  for (let i = 0; i < lines.length; i += 1) {
    const m = lines[i].match(/route\.startsWith\('([^']+)'\)/);
    if (!m) continue;
    const prefix = m[1];
    const block = lines.slice(i, Math.min(lines.length, i + 40)).join('\n');
    const methods = new Set();
    for (const mm of block.matchAll(/req\.method\s*===\s*'(GET|POST|PUT|DELETE|PATCH)'/g)) methods.add(mm[1]);
    if (methods.size === 0) methods.add('GET');
    if (!dyn.has(prefix)) dyn.set(prefix, new Set());
    for (const method of methods) dyn.get(prefix).add(method);
  }

  return { rows, dynamic: [...dyn.entries()].map(([prefix, s]) => ({ prefix, methods: [...s] })) };
}

function extractNew() {
  const lines = fs.readFileSync(NEW, 'utf8').split(/\r?\n/);
  const rows = [];
  let current = null;
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const key = line.match(/^\s{2}'([^']+)':\s*\{\s*$/);
    if (key) { current = { route: key[1], line: i + 1, method: 'GET' }; continue; }
    if (current) {
      const mm = line.match(/^\s*method:\s*'(POST|PUT|DELETE|PATCH)'/);
      if (mm) { current.method = mm[1]; rows.push(current); current = null; continue; }
      if (/^\s{2}\},?\s*$/.test(line)) { rows.push(current); current = null; }
    }
  }
  return rows;
}

const orig = extractOriginal();
const nw = extractNew();

const origByRoute = new Map();
for (const r of orig.rows) {
  if (!origByRoute.has(r.route)) origByRoute.set(r.route, new Set());
  origByRoute.get(r.route).add(r.method);
}
const newByRoute = new Map();
for (const r of nw) {
  if (!newByRoute.has(r.route)) newByRoute.set(r.route, new Set());
  newByRoute.get(r.route).add(r.method);
}

const covered = [];
const partial = [];   // المسار موجود لكن ليس بنفس الطريقة
const missing = [];

for (const [route, methods] of origByRoute) {
  const theirs = newByRoute.get(route);
  if (!theirs) { missing.push({ route, methods: [...methods] }); continue; }
  const sameMethod = [...methods].every((m) => theirs.has(m));
  if (sameMethod) covered.push({ route, methods: [...methods] });
  else partial.push({ route, orig: [...methods], mine: [...theirs] });
}

const extra = [...newByRoute.keys()].filter((r) => !origByRoute.has(r)).map((r) => ({ route: r, methods: [...newByRoute.get(r)] }));

const count = (arr, key) => arr.reduce((a, r) => { const m = r.methods || []; a[key] = (a[key] || 0) + m.length; return a; }, {});

const report = {
  generatedAt: new Date().toISOString(),
  original: {
    file: ORIG,
    distinctRoutes: origByRoute.size,
    methodEntries: orig.rows.length,
    dynamicPrefixes: orig.dynamic.length,
    dynamicPrefixList: orig.dynamic,
  },
  newSystem: { file: NEW, distinctRoutes: newByRoute.size, entries: nw.length },
  coverage: {
    fullMatch: covered.length,
    methodGap: partial.length,
    missing: missing.length,
    extra: extra.length,
    percentByRoute: +((covered.length / origByRoute.size) * 100).toFixed(1),
  },
  missing,
  partial,
  extra,
};

fs.writeFileSync(path.join(OUT, 'routes.json'), JSON.stringify(report, null, 2));

console.log('الأصلي: مسارات', origByRoute.size, '· مداخل طريقة', orig.rows.length, '· بوادئ ديناميكية', orig.dynamic.length);
console.log('الجديد: مسارات', newByRoute.size, '· مداخل', nw.length);
console.log('مطابق كامل:', covered.length, '· فرق طريقة:', partial.length, '· ناقص:', missing.length, '· زائد:', extra.length);
console.log('نسبة تغطية المسارات (مطابق كامل ÷ الأصل):', report.coverage.percentByRoute + '%');
console.log('');
console.log('فرق الطريقة:');
console.log(partial.slice(0, 20).map((r) => `  ${r.route}: الأصل ${r.orig.join('/')} ← الجديد ${r.mine.join('/')}`).join('\n'));
