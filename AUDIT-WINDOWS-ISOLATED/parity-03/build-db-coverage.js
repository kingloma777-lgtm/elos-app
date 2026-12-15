'use strict';
/**
 * ELOS-PARITY-03 — DATABASE-COVERAGE-MATRIX.
 *
 * لكل جدول من جداول المخطط الـ113: من يقرأه ويكتبه في الأصل، ومن يقرأه
 * ويكتبه في الجديد، وحالته. الحالة تُشتق من العمليات لا من وجود الجدول:
 * جدول موجود في المخطط ولا يكتب فيه الجديد = لا مكافئ وظيفي.
 */

const fs = require('fs');
const OUT = 'D:/temo/AUDIT-WINDOWS-ISOLATED/parity-03';

const orig = require(`${OUT}/original-functions.json`);
const neu = require(`${OUT}/new-functions.json`);

const SCHEMA = fs.readFileSync('D:/temo/elos-app/src/db/schema/elos-schema.sql', 'utf8');
const TABLES = [...new Set(
  [...SCHEMA.matchAll(/CREATE TABLE\s+(?:IF NOT EXISTS\s+)?["'`[]?([A-Za-z_][A-Za-z0-9_]*)/gi)]
    .map((m) => m[1].toLowerCase()),
)].sort();

// ── الأصل ──────────────────────────────────────────────────────────────
const oRead = new Map(); const oWrite = new Map();
const oFn = new Map(); // table -> Set(domain)
for (const r of orig.rows) {
  for (const t of r.tables) {
    if (!oRead.has(t)) oRead.set(t, 0);
    oRead.set(t, oRead.get(t) + 1);
    if (!oFn.has(t)) oFn.set(t, new Set());
    oFn.get(t).add(r.domain);
  }
  for (const t of r.writes) {
    if (!oWrite.has(t)) oWrite.set(t, 0);
    oWrite.set(t, oWrite.get(t) + 1);
  }
}

// ── الجديد ─────────────────────────────────────────────────────────────
// القراءة/الكتابة تُنسب للمسار لا للوحدة: هذا ما يعنيه «عملية متاحة».
const nRead = new Map(); const nWrite = new Map();
const nRoutesW = new Map();
for (const r of neu.rows) {
  for (const t of r.readTables.concat(r.writeTables)) {
    if (!nRead.has(t)) nRead.set(t, 0);
    nRead.set(t, nRead.get(t) + 1);
  }
  for (const t of r.writeTables) {
    if (!nWrite.has(t)) nWrite.set(t, 0);
    nWrite.set(t, nWrite.get(t) + 1);
    if (!nRoutesW.has(t)) nRoutesW.set(t, []);
    nRoutesW.get(t).push(`${r.method} ${r.route}`);
  }
}
// أثر الكتابة في الشيفرة كلها (قد يكون في وحدة غير موصولة بمسار)
const codeW = new Set(neu.totals.globalWrites);

// ── التصنيف ────────────────────────────────────────────────────────────
const INTERNAL = new Set([
  'sync_control', 'sync_queue', 'sync_log', 'sync_tombstones', 'app_settings',
  'schema_migrations', 'meta', 'audit_log', 'invoice_counters', 'held_invoices',
  'held_invoice_items', 'held_invoice_events', 'reminders', 'device_id',
  // جدول داخلي لـSQLite (AUTOINCREMENT) ورد في تفريغ المخطط — ليس جدول عمل
  'sqlite_sequence',
]);
const LICENCE = /^licence_/;

function kindOf(t) {
  if (LICENCE.test(t)) return 'LICENCE';
  if (INTERNAL.has(t)) return 'INTERNAL';
  return 'BUSINESS';
}

function statusOf(t) {
  const ow = oWrite.get(t) || 0;
  const nw = nWrite.get(t) || 0;
  if (!ow && !nw) return (nRead.get(t) || 0) ? 'READ_ONLY_BOTH' : 'UNUSED';
  if (ow && nw) return 'WRITTEN_BOTH';
  if (ow && !nw) return codeW.has(t) ? 'WRITTEN_UNREACHABLE' : 'WRITE_MISSING';
  return 'NEW_ONLY';
}

const rows = TABLES.map((t) => {
  const ow = oWrite.get(t) || 0;
  const nw = nWrite.get(t) || 0;
  const st = statusOf(t);
  const domains = [...(oFn.get(t) || [])].sort();
  let note = '';
  if (st === 'WRITTEN_UNREACHABLE') note = 'الشيفرة تكتبه لكن لا مسار يوصلها (كود ميت/اختباري)';
  if (st === 'WRITE_MISSING') note = 'الأصل يكتب فيه، الجديد لا';
  if (st === 'UNUSED') note = 'لا يقرأه ولا يكتبه أي طرف';
  if (st === 'READ_ONLY_BOTH') note = 'قراءة فقط في الطرفين';
  return {
    table: t,
    kind: kindOf(t),
    origReads: oRead.get(t) || 0,
    origWrites: ow,
    newReads: nRead.get(t) || 0,
    newWrites: nw,
    newWriteRoutes: (nRoutesW.get(t) || []).join(' | '),
    domains: domains.join(' '),
    status: st,
    note,
  };
});

const COLS = ['Table', 'Kind', 'Original Reads', 'Original Writes', 'New Reads',
  'New Writes', 'New Write Routes', 'Domains', 'Status', 'Note'];
const cell = (v) => {
  const s = String(v == null ? '' : v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
const out = ['\uFEFF' + COLS.join(',')];
for (const r of rows) {
  out.push([r.table, r.kind, r.origReads, r.origWrites, r.newReads, r.newWrites,
    r.newWriteRoutes, r.domains, r.status, r.note].map(cell).join(','));
}
fs.writeFileSync(`${OUT}/DATABASE-COVERAGE-MATRIX.csv`, out.join('\n'), 'utf8');

const byStatus = {};
for (const r of rows) byStatus[r.status] = (byStatus[r.status] || 0) + 1;
const byKind = {};
for (const r of rows) byKind[r.kind] = (byKind[r.kind] || 0) + 1;

fs.writeFileSync(`${OUT}/db-coverage-stats.json`, JSON.stringify({
  generatedAt: new Date().toISOString(),
  tables: rows.length, byStatus, byKind, rows,
}, null, 2));

console.log('جداول المخطط:', rows.length);
console.log('التوزيع:', JSON.stringify(byStatus, null, 1));
console.log('النوع:', JSON.stringify(byKind, null, 1));
console.log('\nمكتوبة في الأصل وغائبة في الجديد:');
for (const r of rows.filter((x) => x.status === 'WRITE_MISSING' || x.status === 'WRITTEN_UNREACHABLE')) {
  console.log(`  ${r.table.padEnd(30)} ${r.status.padEnd(20)} أصل:${r.origWrites} جديد:${r.newWrites}`);
}
