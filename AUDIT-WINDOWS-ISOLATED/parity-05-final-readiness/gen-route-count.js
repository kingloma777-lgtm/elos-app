'use strict';
/**
 * gen-route-count.js — §2
 * يبني ROUTE-COUNT-RECONCILIATION.csv: كل عملية من الـ415 صفًا،
 * مع تمييز صريح بين العملية والمسار والفعل والمعالج، وإثبات كل رقم.
 *
 * قراءة فقط.
 */
const fs = require('fs');
const path = require('path');

const OUT = __dirname;
const P03 = path.join(__dirname, '..', 'parity-03');

function parse(x) {
  const c = []; let cur = '', q = false;
  for (const ch of x) { if (ch === '"') { q = !q; continue; } if (ch === ',' && !q) { c.push(cur); cur = ''; continue; } cur += ch; }
  c.push(cur); return c;
}
const txt = fs.readFileSync(path.join(P03, 'MASTER-FUNCTION-MATRIX.csv'), 'utf8').split(/\r?\n/).filter(Boolean);
const hdr = parse(txt[0]).map((h) => h.replace(/^\uFEFF/, '').trim());
const I = {}; hdr.forEach((h, i) => (I[h] = i));
const rows = txt.slice(1).map(parse).map((c) => {
  const o = {}; for (const k of hdr) o[k] = (c[I[k]] || '').trim(); return o;
});

const need = rows.filter((r) => ['ROUTE_MISSING', 'WRONG_METHOD'].includes(r.Status));

/* اسم المسار النظيف */
function cleanRoute(n) {
  let s = n.replace(/^\^/, '').replace(/\\\$$/, '').replace(/\\\//g, '/').replace(/…/g, ':id').replace(/\\d\+/g, ':id');
  s = s.replace(/\([^)]*\)/g, ':id');
  s = s.replace(/\$+$/, '');
  return s;
}
function handlerName(route) {
  const s = cleanRoute(route).replace(/[^A-Za-z0-9]+/g, '_').replace(/^_|_$/g, '');
  return 'h_' + s;
}

/* تجميع حسب اسم المسار */
const byName = {};
for (const r of need) {
  const n = r['Original Route'];
  (byName[n] = byName[n] || []).push(r);
}

/* كشف التكرار الحقيقي: نفس route::method بأكثر من صف */
const pairCount = {};
for (const r of need) {
  const k = `${r['Original Route']}::${r['Original Method']}`;
  pairCount[k] = (pairCount[k] || 0) + 1;
}

const lines = [[
  'Operation ID', 'Original Function', 'Original File/Line', 'Original Route', 'HTTP Method',
  'Normalized Route', 'Required Handler', 'Methods On This Route', 'Operations On This Route',
  'Shares Route Name With (count)', 'Pair Row Index (1..n)', 'Pair Status',
  'Parity-03 Status', 'Distinct Pair?', 'Counting Note',
].join(',')];

const seenPair = {};
let ops = 0, distinctPairs = 0, dupRows = 0;
const nameSet = new Set();
const methodSet = new Set();

for (const r of need) {
  const name = r['Original Route'];
  const method = r['Original Method'];
  const pairKey = `${name}::${method}`;
  const norm = cleanRoute(name);
  const siblings = byName[name];
  const methodsOnName = [...new Set(siblings.map((x) => x['Original Method']))].sort();
  const idx = (seenPair[pairKey] = (seenPair[pairKey] || 0) + 1);
  const isFirst = idx === 1;
  const isDup = pairCount[pairKey] > 1;

  ops++;
  if (isFirst) distinctPairs++;
  else dupRows++;
  nameSet.add(name);
  methodSet.add(method);

  let note;
  if (isDup && isFirst) note = 'أول صف لهذا الزوج؛ الصفوف التالية عمليات فرعية بشرط مسار مختلف';
  else if (isDup) note = `صف ${idx} من ${pairCount[pairKey]} — عملية مستقلة بشرط مسار (route.includes/endsWith)، وليست تكرارًا`;
  else note = 'زوج فريد';

  lines.push([
    r['Function ID'], `"${r['Original Function']}"`, r['Original File/Line'], `"${name}"`, method,
    norm, handlerName(name), methodsOnName.join('/'), siblings.length,
    siblings.length - 1, idx, pairCount[pairKey] > 1 ? 'SHARED_PAIR' : 'UNIQUE_PAIR',
    r.Status, isFirst ? 'YES' : 'NO', `"${note}"`,
  ].join(','));
}

fs.writeFileSync(path.join(OUT, 'ROUTE-COUNT-RECONCILIATION.csv'), lines.join('\n'), 'utf8');

console.log('=== §2 إعادة حساب الأرقام ===');
console.log('صفوف العمليات (operations)      :', ops);
console.log('أزواج route::method مميزة       :', distinctPairs);
console.log('صفوف زائدة داخل نفس الزوج       :', dupRows);
console.log('أسماء مسارات فريدة (route names):', nameSet.size);
console.log('أفعال HTTP المستخدمة            :', [...methodSet].sort().join(', '), `(${methodSet.size} أنواع)`);
const perName = Object.values(byName).map((v) => new Set(v.map((x) => x['Original Method'])).size);
const dist = {};
perName.forEach((k) => (dist[k] = (dist[k] || 0) + 1));
console.log('توزيع عدد الأفعال لكل اسم       :', JSON.stringify(dist));
console.log('أسماء تحتاج أكثر من فعل         :', perName.filter((k) => k > 1).length);
console.log('Handlers لواحد-لكل-فعل (411)    :', distinctPairs);
console.log('Handlers لواحد-لكل-مسار (383)   :', nameSet.size);
const st = {};
need.forEach((r) => (st[r.Status] = (st[r.Status] || 0) + 1));
console.log('بالحالة                         :', JSON.stringify(st));
