'use strict';
/**
 * أداة قياس الفجوة — تقرأ تصنيف العمليات من جولة RECON وتقارنه بما هو
 * مسجَّل فعلًا في `src/main/elos-db.js`. ليست تقريرًا: قائمة عمل.
 *
 * التشغيل: node tmp/gap.js [module ...]
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const CSV = path.join(ROOT, '..', 'AUDIT-WINDOWS-ISOLATED', 'parity-03-reconciliation', 'OPERATION-CLASSIFICATION.csv');

const { ROUTES, ROUTES_METHOD, DYNAMIC } = require(path.join(ROOT, 'src', 'main', 'elos-db'));

// نفس منطق `resolve()` لكن بلا تنفيذ: فعلٌ على مسار ← مسار ثابت ← ديناميكي.

function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < text.length; i += 1) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { field += '"'; i += 1; } else if (c === '"') { quoted = false; } else { field += c; }
    } else if (c === '"') { quoted = true; } else if (c === ',') { row.push(field); field = ''; } else if (c === '\n') { row.push(field); rows.push(row); row = []; field = ''; } else if (c !== '\r') { field += c; }
  }
  if (field || row.length) { row.push(field); rows.push(row); }
  return rows;
}

/**
 * مسار اختبار من صفّ التصنيف. التصنيف يكتب المعرّف `/:id` كشرطة مائلة أخيرة،
 * ويكتب بعض الصفوف كتعبير نمطي (`^repair-parts/\d+$`). بلا هذه الترجمة كان
 * كل صفّ نمطي يُقرأ «ناقصًا» ولو كان منفَّذًا — قائمة عمل كاذبة.
 */
function probeOf(route) {
  if (!/[\\^$*+?()[\]{}|]/.test(route)) return route.endsWith('/') ? `${route}0` : route;
  return route
    .replace(/^\^/, '')
    .replace(/\$$/, '')
    .replace(/\\\//g, '/')
    .replace(/\\d\+|\(\\d\+\)|\[0-9\]\+/g, '0')
    .replace(/\(\[\^\/\]\+\)|\[\^\/\]\+/g, 'x')
    .replace(/\\\./g, '.');
}

function registered(route, method) {
  const m = String(method || 'GET').toUpperCase();
  const probe = probeOf(route);
  const byMethod = ROUTES_METHOD[`${m} ${probe}`];
  if (byMethod) return 'ROUTES_METHOD';
  const fixed = ROUTES[probe] || ROUTES[route];
  if (fixed && fixed.method === m) return 'ROUTES';
  for (const d of DYNAMIC) {
    if (d.method !== m) continue;
    if (d.re.test(probe) || d.re.test(`${route}0`)) return 'DYNAMIC';
  }
  if (fixed) return `WRONG_METHOD(${fixed.method})`;
  return null;
}

const MODULES = {
  accessories: /^accessor/i,
  inventory: /^inventory|^assets-|^archive-device|^fix-old-returns|^old-returns-status|^integrity-check|^qr$|^meta\/accessories|^shortages\/|^barcode-config|^blacklist|^check-imei|^device$|^devices|^repair-parts/i,
  settings: /^settings|^expense-categor|^currencies|^tax-/i,
  warehouses: /^warehouse/i,
  branches: /^branches|^branch-/i,
  clients: /^client|^debtors|^loans-|^loyalty|^account-adjustment/i,
  suppliers: /^supplier/i,
  partners: /^partner/i,
};

function moduleOf(route) {
  for (const [name, re] of Object.entries(MODULES)) if (re.test(route)) return name;
  return 'other';
}

const rows = parseCsv(fs.readFileSync(CSV, 'utf8'));
const head = rows[0];
const iRoute = head.indexOf('Route');
const iMethod = head.indexOf('Method');
const iStatus = head.indexOf('Parity-03 Status');
const iKey = head.indexOf('Op Key');
const iKind = head.indexOf('Kind');
const iDisc = head.indexOf('Discriminator');

/**
 * مسار اختبار للعمليات من نوع `prefix`.
 *
 * التصنيف يسجّل مسارات مثل `branch-requests/` بشرط `ends:/cancel` — النص
 * وحده لا يطابق أي نمط، فكانت تُقرأ «ناقصة» وهي منفَّذة عبر `DYNAMIC`.
 * هنا نبني عيّنة حقيقية من البادئة + معرّف + الشرط (`branch-requests/0/cancel`)
 * وهي الصورة التي يراها المحلّل فعلًا. لا يُعدَّل التصنيف — القياس فقط.
 */
function probeForPrefix(route, kind, disc) {
  const k = String(kind || '').trim();
  if (k !== 'prefix') return null;
  const d = String(disc || '').trim();
  const ends = d.startsWith('ends:') ? d.slice(5) : '';
  return `${route}0${ends}`;
}

const out = [];
for (const r of rows.slice(1)) {
  if (!r[iRoute]) continue;
  const route = r[iRoute];
  const method = r[iMethod];
  const prefixProbe = probeForPrefix(route, r[iKind], r[iDisc]);
  const where = prefixProbe
    ? (registered(prefixProbe, method) ? 'DYNAMIC' : null)
    : registered(route, method);
  out.push({ key: r[iKey], route, method, where, status: r[iStatus], module: moduleOf(route) });
}

const filter = process.argv.slice(2);
const sel = filter.length ? out.filter((o) => filter.includes(o.module)) : out;

const missing = sel.filter((o) => !o.where);
const done = sel.filter((o) => o.where === 'ROUTES' || o.where === 'ROUTES_METHOD' || o.where === 'DYNAMIC');
const wrong = sel.filter((o) => o.where && o.where.startsWith('WRONG_METHOD'));

const byModule = {};
for (const o of sel) {
  const b = byModule[o.module] = byModule[o.module] || { total: 0, done: 0, missing: [], wrong: [] };
  b.total += 1;
  if (o.where === 'ROUTES' || o.where === 'ROUTES_METHOD' || o.where === 'DYNAMIC') b.done += 1;
  else if (o.where) b.wrong.push(`${o.method} ${o.route} (${o.where})`);
  else b.missing.push(`${o.method} ${o.route}`);
}

for (const [name, b] of Object.entries(byModule).sort((a, c) => c[1].total - a[1].total)) {
  console.log(`\n── ${name}: ${b.done}/${b.total} مُسجَّل — ناقص ${b.missing.length}`);
  for (const m of b.missing.sort()) console.log(`   MISSING ${m}`);
  for (const w of b.wrong.sort()) console.log(`   WRONG   ${w}`);
}
console.log(`\nالإجمالي: ${done.length}/${sel.length} مُسجَّل · ناقص ${missing.length} · فعل خاطئ ${wrong.length}`);
