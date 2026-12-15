'use strict';
/**
 * gen-deliverables.js — يولّد ملفَي البيانات في parity-03-reconciliation
 *   OPERATION-CLASSIFICATION.csv
 *   ROUTE-AND-MODULE-MAPPING.csv
 * قراءة فقط على المصدر؛ يكتب داخل مجلد الجولة فقط.
 */
const fs = require('fs');
const path = require('path');

const RECON = __dirname;
const P01 = path.join(__dirname, '..', 'parity-01');
const P03 = path.join(__dirname, '..', 'parity-03');

const v3 = JSON.parse(fs.readFileSync(path.join(RECON, 'ops-v3.json'), 'utf8'));
const orig = JSON.parse(fs.readFileSync(path.join(P01, 'original-routes.json'), 'utf8'));
const calls = JSON.parse(fs.readFileSync(path.join(P01, 'calls.json'), 'utf8'));

/* ---------- فهرس الكتابة من original-routes ---------- */
const writeByRoute = new Map(); // route -> Set(tables)
const domainByRoute = new Map();
for (const r of orig.routes) {
  if (!writeByRoute.has(r.route)) writeByRoute.set(r.route, new Set());
  for (const w of r.writes || []) writeByRoute.get(r.route).add(w);
}

/* ---------- فهرس نداءات الواجهة ---------- */
function normCalled(s) {
  return String(s).split('?')[0].replace(/\$\{[^}]*\}/g, ':id').replace(/\/+$/, '');
}
const calledNames = new Set(calls.routes.map((r) => normCalled(r.route)));
const calledPairs = new Set(calls.routes.map((r) => `${normCalled(r.route)}::${(r.method || 'GET').toUpperCase()}`));

/* ---------- الحالة من مصفوفة الجولة 14 ---------- */
function csvRows(file) {
  const txt = fs.readFileSync(file, 'utf8').split(/\r?\n/).filter(Boolean);
  const parse = (l) => { const c = []; let cur = '', q = false; for (const ch of l) { if (ch === '"') { q = !q; continue; } if (ch === ',' && !q) { c.push(cur); cur = ''; continue; } cur += ch; } c.push(cur); return c; };
  const hdr = parse(txt[0]).map((h) => h.replace(/^\uFEFF/, '').trim());
  const I = {}; hdr.forEach((h, i) => (I[h] = i));
  return txt.slice(1).map((l) => { const c = parse(l); const o = {}; for (const k of hdr) o[k] = (c[I[k]] || '').trim(); return o; });
}
const matrix = csvRows(path.join(P03, 'MASTER-FUNCTION-MATRIX.csv'));

// route::method -> {status, domain, tables}
const statusMap = new Map();
for (const m of matrix) {
  const k = `${m['Original Route']}::${m['Original Method']}`;
  if (!statusMap.has(k)) statusMap.set(k, { status: m.Status, domain: m['Business Domain'], origTables: m['Original Tables'], newTables: m['New Tables'], newFn: m['New Function'], newRoute: m['New Route'] });
}
const domainOf = (route) => {
  for (const [k, v] of statusMap) if (k.split('::')[0] === route) return v.domain;
  return 'UNMAPPED';
};

/* ---------- 1) OPERATION-CLASSIFICATION.csv ---------- */
const OUT1 = [];
OUT1.push([
  'Op Key', 'Route', 'Method', 'Kind', 'Discriminator', 'Source File', 'Source Line',
  'In Parity-01 (514)', 'Called By Renderer', 'Write Tables (count)', 'Write Tables',
  'Write Attribution', 'Parity-03 Status', 'Operation Class', 'Evidence',
].join(','));

const classCount = {};
const classDirect = {};
for (const o of v3.operations) {
  const inP01 = orig.routes.some((r) => r.route === o.route);
  const inCalls = calledNames.has(o.route) && calledPairs.has(`${o.route}::${o.method}`);
  const wt = writeByRoute.get(o.route) || new Set();
  const st = statusMap.get(`${o.route}::${o.method}`) || statusMap.get(`${o.route}::GET`) || null;
  const status = st ? st.status : 'NOT_IN_MATRIX';
  // السمة: المسارات البادئية (prefix) ترث جداول كتابة مجمَّعة من كل أفعالها الفرعية
  const attribution = wt.size === 0 ? 'NONE' : (o.kind === 'prefix' ? 'AGGREGATED' : 'DIRECT');
  let cls;
  if (wt.size === 0) cls = 'READ_ONLY';
  else if (wt.size >= 4) cls = 'COMPOSITE_WRITE';
  else cls = 'SIMPLE_WRITE';
  classCount[cls] = (classCount[cls] || 0) + 1;
  if (attribution === 'DIRECT') classDirect[cls] = (classDirect[cls] || 0) + 1;
  const ev = [
    inP01 ? 'مسح-01' : 'مُستعاد-15',
    inCalls ? 'واجهة' : 'بلا-نداء',
    wt.size ? `كتابة:${wt.size}` : 'قراءة',
  ].join(' | ');
  OUT1.push([
    o.key, o.route, o.method, o.kind, o.discriminator || '', o.file, o.line,
    inP01 ? 'YES' : 'NO', inCalls ? 'YES' : 'NO', wt.size,
    '"' + [...wt].sort().join(' ') + '"', attribution, status, cls, ev,
  ].join(','));
}
fs.writeFileSync(path.join(RECON, 'OPERATION-CLASSIFICATION.csv'), OUT1.join('\n'), 'utf8');

/* ---------- 2) ROUTE-AND-MODULE-MAPPING.csv ---------- */
const MODULE_OF = {
  SAFE: 'safe', REPAIRS: 'repairs', EMPLOYEES: 'employees', USERS: 'users', BRANCHES: 'branches',
  DEVICES: 'devices', PURCHASES: 'purchases', SALES: 'sales', WAREHOUSES: 'warehouses',
  INVENTORY: 'inventory', CLIENTS: 'clients', SYNC: 'sync', PARTNERS: 'partners',
  ACCESSORIES: 'accessories', INSTALLMENTS: 'installments', NOTIFICATIONS: 'notifications',
  SETTINGS: 'settings', BACKUP: 'backup', LICENCE: 'licence', SUPPLIERS: 'suppliers',
  ACCOUNTS: 'accounts', REPORTS: 'reports', AUDIT: 'audit', OTHER: 'misc',
};
const need = matrix.filter((m) => ['ROUTE_MISSING', 'WRONG_METHOD'].includes(m.Status));
const byName = new Map();
for (const m of need) {
  const n = m['Original Route'];
  if (!byName.has(n)) byName.set(n, { methods: new Set(), domain: m['Business Domain'], tables: new Set(), statuses: new Set(), fns: new Set() });
  const e = byName.get(n);
  e.methods.add(m['Original Method']);
  e.statuses.add(m.Status);
  e.fns.add(m['Original Function']);
  for (const w of writeByRoute.get(n) || []) e.tables.add(w);
}
function clean(n) { let s = n.replace(/^\^/, '').replace(/\\\$$/, '').replace(/\\\//g, '/').replace(/…/g, ':id').replace(/\\d\+/g, ':id'); return s.replace(/\([^)]*\)/g, ':id').replace(/\/+$/, ''); }
function handlerName(n) {
  const s = clean(n).replace(/[^A-Za-z0-9]+/g, '_').replace(/^_|_$/g, '');
  return 'h_' + s;
}
const OUT2 = [];
OUT2.push(['Original Operation', 'New Route', 'Handler', 'Business Module', 'Required Tables', 'Methods', 'Parity-03 Status', 'Route Count Basis'].join(','));
const names = [...byName.keys()].sort();
for (const n of names) {
  const e = byName.get(n);
  const c = clean(n);
  const mod = MODULE_OF[e.domain] || 'misc';
  const isDyn = c.includes(':id') || n.startsWith('^');
  OUT2.push([
    '"' + n + '"',
    c,
    handlerName(n),
    mod,
    '"' + [...e.tables].sort().join(' ') + '"',
    [...e.methods].sort().join('/'),
    [...e.statuses].join('+'),
    isDyn ? 'PARAMETERISED' : 'STATIC',
  ].join(','));
}
fs.writeFileSync(path.join(RECON, 'ROUTE-AND-MODULE-MAPPING.csv'), OUT2.join('\n'), 'utf8');

console.log('OPERATION-CLASSIFICATION.csv :', OUT1.length - 1, 'صفاً');
console.log('  التصنيف (كل المفاتيح):', JSON.stringify(classCount));
console.log('  التصنيف (إسناد مباشر فقط):', JSON.stringify(classDirect));
console.log('ROUTE-AND-MODULE-MAPPING.csv :', OUT2.length - 1, 'صفاً');
const mods = new Set(names.map((n) => MODULE_OF[byName.get(n).domain] || 'misc'));
console.log('  الوحدات المطلوبة:', mods.size, [...mods].sort().join(', '));
const stat = names.filter((n) => !(clean(n).includes(':id') || n.startsWith('^'))).length;
console.log('  ثابتة:', stat, '| مُعامَلة:', names.length - stat);
