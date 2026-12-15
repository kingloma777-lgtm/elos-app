'use strict';
/**
 * recon-names.js — §3A الحاسم
 *
 * الوحدة الوحيدة القابلة للمقارنة بين المجموعات الثلاث هي «اسم المسار».
 * 514 = أزواج (اسم × طريقة) فوق 456 اسماً.
 * 515 = أسماء مسارات فقط، بلا تفريق طرق.
 * لذلك مقارنة 514 بـ515 مقارنة بين وحدتين مختلفتين — هذا سبب الاختلاف الأول.
 *
 * هذا السكربت يقارن على مستوى الاسم، ويُبيّن لكل اسم أي الطرق يدعمه كل مصدر.
 */
const fs = require('fs');
const path = require('path');

const RECON = __dirname;
const P01 = path.join(__dirname, '..', 'parity-01');

const Aops = JSON.parse(fs.readFileSync(path.join(RECON, 'ops-v3.json'), 'utf8')).operations;
const Braw = JSON.parse(fs.readFileSync(path.join(P01, 'original-routes.json'), 'utf8'));
const Craw = JSON.parse(fs.readFileSync(path.join(P01, 'calls.json'), 'utf8'));

function normCalled(r) {
  let s = String(r).split('?')[0];
  s = s.replace(/\$\{[^}]*\}/g, ':id').replace(/\/+$/, '');
  return s;
}

/* A: name -> Set(methods), with provenance */
const A = new Map();
for (const o of Aops) {
  if (!A.has(o.route)) A.set(o.route, { methods: new Set(), at: [], kinds: new Set() });
  const e = A.get(o.route);
  e.methods.add(o.method);
  e.at.push(`${o.file}:${o.line}`);
  e.kinds.add(o.kind);
}

/* B: name -> Set(methods) */
const B = new Map();
for (const r of Braw.routes) {
  B.set(r.route, { methods: new Set(r.methods), line: r.firstLine, kind: r.kind });
}

/* C: name -> Set(methods) */
const C = new Map();
for (const r of Craw.routes) {
  const n = normCalled(r.route);
  if (!C.has(n)) C.set(n, { methods: new Set(), status: r.status, sites: 0 });
  const e = C.get(n);
  e.methods.add((r.method || 'GET').toUpperCase());
  e.status = r.status;
  e.sites += (r.sites || []).length;
}

const names = new Set([...A.keys(), ...B.keys(), ...C.keys()]);
const rows = [];
for (const n of [...names].sort()) {
  const a = A.get(n), b = B.get(n), c = C.get(n);
  rows.push({
    name: n,
    inA: !!a, inB: !!b, inC: !!c,
    mA: a ? [...a.methods].sort().join('/') : '',
    mB: b ? [...b.methods].sort().join('/') : '',
    mC: c ? [...c.methods].sort().join('/') : '',
    kindA: a ? [...a.kinds].join('+') : '',
    atA: a ? a.at[0] : '',
    lineB: b ? b.line : '',
    statusC: c ? c.status : '',
    sites: c ? c.sites : 0,
  });
}

const onlyA = rows.filter((r) => r.inA && !r.inB);
const onlyB = rows.filter((r) => r.inB && !r.inA);
const onlyC = rows.filter((r) => r.inC && !r.inA && !r.inB);
const allThree = rows.filter((r) => r.inA && r.inB && r.inC);
const methodConflict = rows.filter((r) => r.inA && r.inB && r.mA !== r.mB);

const pairA = rows.reduce((s, r) => s + (r.inA ? r.mA.split('/').filter(Boolean).length : 0), 0);
const pairB = Braw.guards;
const pairC = rows.reduce((s, r) => s + (r.inC ? r.mC.split('/').filter(Boolean).length : 0), 0);

const out = {
  generatedAt: new Date().toISOString(),
  units: {
    namesUnion: names.size,
    namesA: A.size,
    namesB: B.size,
    namesC: C.size,
    pairsA: pairA,
    pairsB: pairB,
    pairsC: pairC,
  },
  reconciliation: {
    allThree: allThree.length,
    onlyA_backendNotScanned: onlyA.length,
    onlyB_scannerNotReproduced: onlyB.length,
    onlyC_rendererNoBackend: onlyC.length,
    methodConflicts: methodConflict.length,
  },
  onlyA: onlyA.map((r) => ({ name: r.name, methods: r.mA, at: r.atA, kind: r.kindA })),
  onlyB: onlyB.map((r) => ({ name: r.name, methods: r.mB, line: r.lineB })),
  onlyC: onlyC.map((r) => ({ name: r.name, methods: r.mC, status: r.statusC, sites: r.sites })),
  methodConflicts: methodConflict.map((r) => ({ name: r.name, A: r.mA, B: r.mB, at: r.atA, line: r.lineB })),
  rows,
};

fs.writeFileSync(path.join(RECON, 'names-recon.json'), JSON.stringify(out, null, 2), 'utf8');

console.log('=== §3A — على مستوى الاسم (الوحدة الوحيدة القابلة للمقارنة) ===');
console.log('اتحاد الأسماء        :', names.size);
console.log('A أسماء / أزواج      :', A.size, '/', pairA);
console.log('B أسماء / أزواج      :', B.size, '/', pairB);
console.log('C أسماء / أزواج      :', C.size, '/', pairC);
console.log('');
console.log('في الثلاثة           :', allThree.length);
console.log('فقط A (ناقص من 514)  :', onlyA.length);
console.log('فقط B                :', onlyB.length);
console.log('فقط C (واجهة بلا باك):', onlyC.length);
console.log('تعارض في الطرق       :', methodConflict.length);
console.log('');
console.log('=== فقط A — عمليات الباك-إند التي فوّتها المسح القديم ===');
for (const r of out.onlyA) console.log('  ', r.name.padEnd(40), r.methods.padEnd(14), r.at, r.kind);
console.log('');
console.log('=== فقط B — موجود في 514 ولم يُعَد إنتاجه ===');
for (const r of out.onlyB) console.log('  ', r.name.padEnd(40), r.methods.padEnd(14), r.line);
console.log('');
console.log('=== تعارض الطرق (نفس الاسم، طرق مختلفة) ===');
for (const r of out.methodConflicts) console.log('  ', r.name.padEnd(40), 'A=' + String(r.A).padEnd(12), 'B=' + String(r.B).padEnd(12), r.at, '/', r.line);
