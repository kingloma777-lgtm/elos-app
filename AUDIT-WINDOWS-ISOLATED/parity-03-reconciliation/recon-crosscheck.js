'use strict';
/**
 * recon-crosscheck.js — §3A
 *
 * ثلاث مجموعات مختلفة المنشأ، لا يجوز مقارنتها كأنها نفس الشيء:
 *   A) ops-definitive.json        مسح الباك-إند المصحّح        (522 زوج route::method)
 *   B) parity-01/original-routes  المسح الأصلي المعتمد          (514 زوج حارس / 456 اسم)
 *   C) parity-01/calls.json       مواقع نداء الواجهة (byte-identical) (515 زوج)
 *
 * المخرَج: إثبات أن 514 ≠ 515 بالمنشأ، وتحديد كل عملية مفقودة بالاسم.
 */
const fs = require('fs');
const path = require('path');

const RECON = __dirname;
const P01 = path.join(__dirname, '..', 'parity-01');

const A = JSON.parse(fs.readFileSync(path.join(RECON, 'ops-definitive.json'), 'utf8')).operations;
const Braw = JSON.parse(fs.readFileSync(path.join(P01, 'original-routes.json'), 'utf8'));
const Craw = JSON.parse(fs.readFileSync(path.join(P01, 'calls.json'), 'utf8'));

/* ---------- A ---------- */
const Aset = new Map(); // route::METHOD -> [op]
for (const o of A) {
  const k = `${o.route}::${o.method}`;
  if (!Aset.has(k)) Aset.set(k, []);
  Aset.get(k).push(o);
}

/* ---------- B ---------- */
const Bset = new Map(); // route::METHOD -> {route, method, line, kind}
for (const r of Braw.routes) {
  for (const m of r.methods) {
    const k = `${r.route}::${m}`;
    if (!Bset.has(k)) Bset.set(k, { route: r.route, method: m, line: r.firstLine, kind: r.kind });
  }
}

/* ---------- C ---------- */
function normCalled(r) {
  let s = String(r).split('?')[0];
  s = s.replace(/\$\{[^}]*\}/g, ':id');
  s = s.replace(/\/+$/, '');
  return s;
}
const Cset = new Map();
for (const r of Craw.routes) {
  const k = `${normCalled(r.route)}::${(r.method || 'GET').toUpperCase()}`;
  if (!Cset.has(k)) Cset.set(k, r);
}

/* ---------- فروق ---------- */
const onlyA = [...Aset.keys()].filter((k) => !Bset.has(k)).sort();
const onlyB = [...Bset.keys()].filter((k) => !Aset.has(k)).sort();
const both = [...Aset.keys()].filter((k) => Bset.has(k)).sort();
const onlyC = [...Cset.keys()].filter((k) => !Aset.has(k)).sort();

function whyMissed(k) {
  const route = k.split('::')[0];
  const ops = Aset.get(k) || [];
  const o = ops[0] || {};
  if (['sales', 'export-csv', 'repairs/open-day'].includes(route)) return 'D1 — تعليق عربي كسر موازنة الأقواس';
  if (o.file && o.file !== 'db.js') return 'D4 — سطح إرسال ثانٍ db/held-*.js لم يُمسح';
  if (o.discriminator) return 'D6 — راوت متعدد بنفس البادئة (' + o.discriminator + ')';
  if (route === 'held-invoices' || route === 'held-settings' || route.startsWith('held-purchases'))
    return 'D3 — شرط مركّب || في db.js:4203 قرأ أول مسند فقط';
  if (ops.length > 1) return 'D6 — نفس المسار بعدة مواضع';
  return 'UNVERIFIED — يحتاج فحصاً يدوياً';
}

const onlyAcls = onlyA.map((k) => {
  const ops = Aset.get(k);
  return { key: k, at: ops.map((o) => `${o.file}:${o.line}`).join(' , '), cause: whyMissed(k), kind: ops[0].kind };
});
const causes = {};
for (const x of onlyAcls) causes[x.cause] = (causes[x.cause] || 0) + 1;

const report = {
  generatedAt: new Date().toISOString(),
  denominators: {
    A: { name: 'مسح الباك-إند المصحّح', pairs: Aset.size, raw: A.length, unit: 'route::method' },
    B: { name: 'parity-01/original-routes', pairs: Braw.guards, distinctRoutes: Braw.distinct, unit: 'guard × method' },
    C: { name: 'parity-01/calls.json (واجهة)', pairs: Cset.size, distinctRoutes: Craw.routes.length, unit: 'call-site × method' },
  },
  comparison: {
    A_and_B: both.length,
    onlyA: onlyA.length,
    onlyB: onlyB.length,
    C_not_in_A: onlyC.length,
    C_in_A: [...Cset.keys()].filter((k) => Aset.has(k)).length,
  },
  onlyA_byCause: causes,
  onlyA: onlyAcls,
  onlyB: onlyB.map((k) => ({ key: k, at: Bset.get(k).line })),
  onlyC: onlyC.slice(0, 80),
};

fs.writeFileSync(path.join(RECON, 'crosscheck.json'), JSON.stringify(report, null, 2), 'utf8');

console.log('=== §3A — ثلاث مقامات مختلفة ===');
console.log('A الباك-إند المصحّح :', Aset.size, 'زوج');
console.log('B parity-01        :', Braw.guards, 'زوج /', Braw.distinct, 'اسم مسار');
console.log('C نداءات الواجهة   :', Cset.size, 'زوج /', Craw.routes.length, 'اسم مسار');
console.log('');
console.log('A∩B مشترك          :', both.length);
console.log('فقط A (ناقص من 514):', onlyA.length);
console.log('فقط B (زائد في 514):', onlyB.length);
console.log('C بلا تنفيذ في A   :', onlyC.length);
console.log('');
console.log('=== أسباب نقص 514 ===');
for (const [k, v] of Object.entries(causes).sort((a, b) => b[1] - a[1])) console.log('  ', String(v).padStart(3), k);
console.log('');
console.log('=== العمليات الناقصة من 514 (بالحصر) ===');
for (const x of onlyAcls) console.log('  ', x.key.padEnd(46), '|', x.at, '|', x.cause);
console.log('');
console.log('=== موجود في 514 وغائب عن المسح المصحّح ===');
for (const x of report.onlyB) console.log('  ', x.key, '|', x.at);
