'use strict';
/**
 * authz-coverage.js — §3 (Q2)
 * يعيد تطبيق منطق `resourceFor()` من src/main/authz.js:46-79 حرفيًا
 * على أسماء المسارات الـ383 المطلوبة، ليحدد أيّها سيرفض بـ403 «unknown».
 *
 * قراءة فقط.
 */
const fs = require('fs');
const path = require('path');

const GEN = require('D:/temo/elos-app/src/main/authz.gen.json');
const RECON = path.join(__dirname, '..', 'parity-03-reconciliation');

function parse(x) {
  const c = []; let cur = '', q = false;
  for (const ch of x) { if (ch === '"') { q = !q; continue; } if (ch === ',' && !q) { c.push(cur); cur = ''; continue; } cur += ch; }
  c.push(cur); return c;
}
const txt = fs.readFileSync(path.join(RECON, 'ROUTE-AND-MODULE-MAPPING.csv'), 'utf8').split(/\r?\n/).filter(Boolean);
const hdr = parse(txt[0]); const I = {}; hdr.forEach((k, i) => (I[k] = i));
const rows = txt.slice(1).map(parse).map((c) => ({
  name: c[I['Original Operation']],
  route: c[I['New Route']],
  module: c[I['Business Module']],
  methods: (c[I['Methods']] || 'GET').split('/').filter(Boolean),
  basis: c[I['Route Count Basis']],
  status: c[I['Parity-03 Status']],
}));

const ACTION = { GET: 'read', POST: 'write', PUT: 'write', PATCH: 'write', DELETE: 'delete' };

/** نظير resourceFor — يرجع {resource, source} */
function resourceFor(route, method) {
  const key = String(route || '');
  const withMethod = GEN.routes[`${method} ${key}`];
  const bare = GEN.routes[key];
  const entry = withMethod || bare;
  if (entry) {
    if (entry.session) return { resource: null, source: 'session' };
    const first = (entry.requires || [])[0];
    if (first && first.res) return { resource: first.res[0], source: 'registry' };
  }
  for (const [prefix, res] of GEN.prefixRules) {
    if (key === prefix || key.startsWith(prefix)) return { resource: res, source: 'prefix' };
  }
  return { resource: 'unknown', source: 'unmapped' };
}

const out = [];
const bySource = {};
const unknownList = [];
const moduleUnknown = {};

for (const r of rows) {
  // المسار النمطي `:id` لا يُطابق حرفيًا في الخريطة — نستبدله بقيمة نموذجية
  const probe = r.route.replace(/\$+$/, '').replace(/:id/g, '1');
  const results = r.methods.map((m) => {
    const info = resourceFor(probe, m);
    bySource[info.source] = (bySource[info.source] || 0) + 1;
    if (info.resource === 'unknown') {
      unknownList.push({ route: r.route, method: m, module: r.module });
      moduleUnknown[r.module] = (moduleUnknown[r.module] || 0) + 1;
    }
    return `${m}:${info.resource || 'session'}/${info.source}`;
  });
  out.push({
    route: r.route, module: r.module, methods: r.methods.join('/'),
    resolved: results.join(' | '),
    blocked: results.some((x) => x.includes('unknown')),
  });
}

const blockedNames = out.filter((o) => o.blocked).length;
const blockedOps = unknownList.length;
const totalOps = rows.reduce((s, r) => s + r.methods.length, 0);

console.log('=== تغطية خريطة الصلاحيات (authz.gen.json) ===');
console.log('أسماء مسارات مطلوبة      :', rows.length);
console.log('عمليات (route×method)    :', totalOps);
console.log('منها ستُرفض 403 unknown  :', blockedOps, 'عملية في', blockedNames, 'اسم مسار');
console.log('نسبة التغطية             :', ((1 - blockedOps / totalOps) * 100).toFixed(1) + '%');
console.log('');
console.log('توزيع مصدر الصلاحية:', JSON.stringify(bySource));
console.log('');
console.log('=== أسماء سترفض 403 (unknown) حسب الوحدة ===');
for (const [k, v] of Object.entries(moduleUnknown).sort((a, b) => b[1] - a[1])) console.log('  ', String(v).padStart(3), k);
console.log('');
console.log('=== قائمة المسارات المرفوضة (حتى 80) ===');
unknownList.slice(0, 80).forEach((u) => console.log('  ', u.method.padEnd(7), u.route.padEnd(42), u.module));

fs.writeFileSync(path.join(__dirname, 'authz-coverage.json'), JSON.stringify({
  totalNames: rows.length, totalOps, blockedOps, blockedNames, bySource, moduleUnknown,
  unknown: unknownList, rows: out,
}, null, 2), 'utf8');
