'use strict';
/**
 * التصنيف النهائي الموحّد — 517 عملية.
 *
 * التصحيح الجوهري عن parity-03: الماسح القديم أسقط 3 حرّاس لأن ماسح الأقواس
 * لا يتخطّى التعليقات. وأُضيف مميِّز رابع (`route.includes('/x')`) لأن خمسة
 * حرّاس `repairs/` POST كانوا يُعدّون عملية واحدة.
 */
const fs = require('fs');
const P1 = 'D:/temo/AUDIT-WINDOWS-ISOLATED/parity-01';
const P3 = 'D:/temo/AUDIT-WINDOWS-ISOLATED/parity-03';
const src = fs.readFileSync('D:/elos-full/db.js', 'utf8');

// ── ماسح يفهم التعليقات ────────────────────────────────────────────────
function maskSource(text) {
  const out = text.split(''); let i = 0; const n = text.length; let state = 'code'; let quote = null;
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
const lineAt = (i) => src.slice(0, i).split('\n').length;
function matchParen(t, o) { let d = 0; for (let i = o; i < t.length; i += 1) { if (t[i] === '(') d += 1; else if (t[i] === ')') { d -= 1; if (d === 0) return i; } } return -1; }
function matchBrace(t, o) { let d = 0; for (let i = o; i < t.length; i += 1) { if (t[i] === '{') d += 1; else if (t[i] === '}') { d -= 1; if (d === 0) return i; } } return -1; }

const SCHEMA = new Set([...fs.readFileSync('D:/temo/elos-app/src/db/schema/elos-schema.sql', 'utf8')
  .matchAll(/CREATE TABLE\s+(?:IF NOT EXISTS\s+)?["'`[]?([A-Za-z_][A-Za-z0-9_]*)/gi)].map((m) => m[1].toLowerCase()));

// ── كل حرّاس الأصل، بمميِّزاتها الأربعة ────────────────────────────────
const RES = [
  { kind: 'exact', re: /if\s*\(\s*route\s*===?\s*'([^']+)'/g },
  { kind: 'prefix', re: /if\s*\(\s*route\.startsWith\(\s*'([^']+)'/g },
  { kind: 'regex', re: /if\s*\(\s*route\.match\(\s*\/((?:\\.|[^/\n])+)\/[a-z]*\s*\)/g },
];

const ops = [];
for (const { kind, re } of RES) {
  re.lastIndex = 0;
  for (const m of src.matchAll(re)) {
    const condStart = clean.indexOf('(', m.index);
    const condEnd = matchParen(clean, condStart);
    if (condEnd < 0) continue;
    const cond = src.slice(condStart, condEnd + 1);
    const braceOpen = clean.indexOf('{', condEnd);
    const braceEnd = braceOpen > 0 ? matchBrace(clean, braceOpen) : -1;
    const body = braceEnd > 0 ? src.slice(braceOpen, braceEnd + 1) : '';

    const methods = [...new Set([...`${cond}\n${body}`.matchAll(/req\.method\s*===?\s*'(GET|POST|PUT|DELETE|PATCH)'/gi)]
      .map((x) => x[1].toUpperCase()))];
    const suffixes = [...cond.matchAll(/endsWith\(\s*'([^']+)'\s*\)/g)].map((x) => x[1]);
    const includes = [...cond.matchAll(/route\.includes\(\s*'([^']+)'\s*\)/g)].map((x) => x[1]);
    const discriminator = [...suffixes, ...includes].join('+');

    const tables = new Set(); const writes = new Set();
    for (const t of body.matchAll(/\b(?:INSERT\s+(?:OR\s+\w+\s+)?INTO|UPDATE|DELETE\s+FROM|FROM|JOIN)\s+([A-Za-z_][\w]*)/gi)) {
      const nm = t[1].toLowerCase(); if (SCHEMA.has(nm)) tables.add(nm);
    }
    for (const t of body.matchAll(/\bINSERT\s+(?:OR\s+\w+\s+)?INTO\s+([A-Za-z_][\w]*)/gi)) writes.add(t[1].toLowerCase());
    for (const t of body.matchAll(/\bUPDATE\s+([A-Za-z_][\w]*)\s+SET\b/gi)) writes.add(t[1].toLowerCase());
    for (const t of body.matchAll(/\bDELETE\s+FROM\s+([A-Za-z_][\w]*)/gi)) writes.add(t[1].toLowerCase());

    for (const method of (methods.length ? methods : ['GET'])) {
      ops.push({
        kind,
        route: kind === 'regex' ? m[1].replace(/\\\//g, '/') : m[1],
        discriminator, method,
        line: lineAt(m.index),
        lines: body ? body.split('\n').length : 0,
        tables: [...tables].sort(),
        writes: [...writes].sort(),
        inTx: /\.transaction\(|BEGIN IMMEDIATE/.test(body),
      });
    }
  }
}
ops.sort((a, b) => a.line - b.line || a.method.localeCompare(b.method));

// مفتاح التشغيل: النوع + المسار + المميِّز + الفعل
const opKey = (o) => `${o.kind}|${o.route}|${o.discriminator || ''}|${o.method}`;
const uniq = []; const seen = new Set(); const dups = [];
for (const o of ops) {
  const k = opKey(o);
  if (seen.has(k)) { dups.push({ key: k, line: o.line }); continue; }
  seen.add(k); uniq.push(o);
}
uniq.forEach((o, i) => { o.id = `OP-${String(i + 1).padStart(3, '0')}`; });

// ── الجديد ────────────────────────────────────────────────────────────
const neu = require(`${P3}/new-functions.json`);
const newByRoute = new Map();
for (const r of neu.rows) {
  if (!newByRoute.has(r.route)) newByRoute.set(r.route, []);
  newByRoute.get(r.route).push(r);
}
const newDyn = neu.rows.filter((r) => r.kind === 'dynamic').map((r) => ({ row: r, re: new RegExp(`^(?:${r.route})$`) }));
const probeOf = (s) => String(s).replace(/^\^/, '').replace(/\$$/, '')
  .replace(/\\d\+/g, '0').replace(/\\\//g, '/').replace(/\\\./g, '.').replace(/\[\^\/\]\+/g, 'x').replace(/\\w\+/g, 'w');

function candidates(o) {
  const out = [];
  if (o.kind === 'exact') { for (const r of newByRoute.get(o.route) || []) out.push(r); return out; }
  if (o.kind === 'prefix') {
    const pre = o.route.replace(/\/$/, '');
    for (const r of neu.rows) {
      if (r.kind !== 'static') continue;
      if (!(r.route === pre || r.route.startsWith(`${pre}/`))) continue;
      if (o.discriminator && !r.route.endsWith(o.discriminator.split('+').pop())) continue;
      out.push(r);
    }
    for (const d of newDyn) {
      if (o.discriminator && !d.row.route.replace(/\\\\/g, '/').endsWith(o.discriminator.split('+').pop())) continue;
      if (d.re.test(pre) || d.re.test(`${pre}/0`)) out.push(d.row);
    }
    return out;
  }
  const probe = probeOf(o.route);
  for (const r of newByRoute.get(probe) || []) out.push(r);
  for (const d of newDyn) if (d.re.test(probe)) out.push(d.row);
  return out;
}

const OVERRIDES = {
  'GET settings': ['RESULT_CONTRACT_DIFFERENT', 'لا تنقيح للمفاتيح الحساسة'],
  'GET suppliers': ['EXACT_CODE_MATCH', 'مطابقة سطرية كاملة'],
  'GET clients': ['RESULT_CONTRACT_DIFFERENT', 'stats/filter/page تُهمَل؛ N+1 للرصيد'],
  'GET profit-statement': ['RESULT_CONTRACT_DIFFERENT', 'لا تقريب نقدي؛ مفتاح gross_margin زائد'],
  'POST sell': ['PARTIAL_IMPLEMENTATION', 'كاش فقط؛ لا كتابة clients'],
  'POST accessory-sale': ['PARTIAL_IMPLEMENTATION', 'remaining=0 بالبناء'],
  'POST return-sale': ['PARTIAL_IMPLEMENTATION', 'لا safe_transactions؛ لا منع تكرار'],
  'POST clients-add': ['BUSINESS_LOGIC_DIFFERENT', 'إسقاط opening_balance/credit_limit؛ branch_id=1'],
  'GET safe-balance': ['READ_ONLY', 'لا تهيئة تلقائية للمحافظ'],
};

function classify(o) {
  const c = candidates(o);
  if (!c.length) return { status: 'ROUTE_MISSING', row: null };
  const same = c.filter((r) => r.method === o.method);
  if (!same.length) return { status: 'WRONG_METHOD', row: c[0] };
  const open = same.filter((r) => !r.blocked);
  if (!open.length) return { status: 'FUNCTION_MISSING', row: same[0] };
  open.sort((a, b) => (b.writeTables.filter((t) => o.writes.includes(t)).length * 10
    + b.readTables.filter((t) => o.tables.includes(t)).length)
    - (a.writeTables.filter((t) => o.writes.includes(t)).length * 10
      + a.readTables.filter((t) => o.tables.includes(t)).length));
  const pick = open[0];
  const ow = new Set(o.writes); const nw = new Set(pick.writeTables);
  const inter = [...ow].filter((t) => nw.has(t));
  const missing = [...ow].filter((t) => !nw.has(t));
  if (ow.size && !nw.size) return { status: 'READ_ONLY', row: pick, missing };
  if (ow.size && missing.length && inter.length) return { status: 'PARTIAL_IMPLEMENTATION', row: pick, missing };
  if (ow.size && !inter.length) return { status: 'DATABASE_MAPPING_DIFFERENT', row: pick, missing };
  if (missing.length) return { status: 'PARTIAL_IMPLEMENTATION', row: pick, missing };
  return { status: 'PRESENT_UNVERIFIED', row: pick, missing: [] };
}

for (const o of uniq) {
  const c = classify(o);
  const key = `${o.method} ${o.route}`;
  const ov = OVERRIDES[key];
  o.status = ov ? ov[0] : c.status;
  o.newRow = c.row ? { method: c.row.method, route: c.row.route, line: c.row.line, writes: c.row.writeTables } : null;
  o.missingWrites = c.missing || [];
  o.evidence = ov ? ov[1] : (c.row ? `مطابقة آلية: ${c.status}` : 'لا مسار مقابل');
  o.domain = domainOf(o.route);
}

function domainOf(route) {
  const r = String(route).toLowerCase().replace(/^\^/, '').replace(/\$$/, '').replace(/\\d\+/g, '0').replace(/\\/g, '/');
  const D = [
    ['SALES', /^(sell$|sell\/|pos-|sales|invoice|invoice-|cancel-sale|delete-sale|held-|quick-add|return-sale|return-invoice|return-lookup|edit-invoice-item|trade-in|buy-device)/],
    ['PURCHASES', /^(purchase|pos-purchase|bulk-purchase|supplier-return|accessory-purchase|repair-parts-purchase|item-purchases|item-ledger)/],
    ['INSTALLMENTS', /^installment/],
    ['CLIENTS', /^(clients|client-|loyalty|account-adjustment|debt|loans)/],
    ['SUPPLIERS', /^(suppliers|supplier-)/],
    ['EMPLOYEES', /^(employee|attendance|payroll|salary|advance|commission|technician-|lateness|my-sales-target)/],
    ['PARTNERS', /^(partners|partner-)/],
    ['SAFE', /^(safe-|cash-|check-cash|money-transfer|transfer|drawer|wallet|bank-account|payment-wallet|expense|shift-clos|shift-close|check-wallet)/],
    ['ACCOUNTS', /^(general-account|accounts|profit|vat|zakat|capital|balance|summary)/],
    ['WAREHOUSES', /^(warehouse|stocktake)/],
    ['ACCESSORIES', /^accessor/],
    ['DEVICES', /^(devices|device|inventory|archive|blacklist|barcode|check-imei|assets|qr|meta)/],
    ['INVENTORY', /^(repair-parts|damaged|shortage|product-search|item-location|fix-old-returns|old-returns|integrity-check)/],
    ['REPAIRS', /^(repairs|repair-)/],
    ['USERS', /^(users|user-|sessions|session|auth|current-user|permissions|verify-admin|api\/lock)/],
    ['BRANCHES', /^(branches|branch-|branch-scope)/],
    ['SETTINGS', /^(settings|setup|first-setup|clear-all-data|health|system-info|shop-email)/],
    ['REPORTS', /^(dashboard|reports|stats|export-csv|sales-general|purchase-invoices|purchases-feed)/],
    ['AUDIT', /^(audit-log)/],
    ['NOTIFICATIONS', /^(reminders|notification|wa-|whatsapp|marketing)/],
    ['BACKUP', /^(create-backup|backup|restore)/],
    ['LICENCE', /^(license)/],
    ['SYNC', /^(api\/sync|sync|cloud-|api\/network|network)/],
  ];
  for (const [n, re] of D) if (re.test(r)) return n;
  return 'OTHER';
}

const byStatus = {};
for (const o of uniq) byStatus[o.status] = (byStatus[o.status] || 0) + 1;

fs.writeFileSync('operations.json', JSON.stringify({
  generatedAt: new Date().toISOString(),
  total: uniq.length,
  droppedDuplicates: dups,
  byStatus,
  ops: uniq,
}, null, 2));

console.log('العمليات النهائية:', uniq.length, '| تكرارات مُسقَطة:', dups.length);
console.log('التوزيع:', JSON.stringify(byStatus, null, 1));
const w = uniq.filter((o) => o.writes.length);
console.log('كاتبة:', w.length, '| ذرّية:', uniq.filter((o) => o.inTx).length);
const dist = {};
for (const o of w) { const n = Math.min(o.writes.length, 6); dist[n] = (dist[n] || 0) + 1; }
console.log('توزيع عدد جداول الكتابة (6=6+):', JSON.stringify(dist));
