'use strict';
/**
 * db-revalidate.js — §4
 * إعادة فحص الجداول الـ113 بأنماط وصول متعددة، لا بـ`INSERT INTO`/`UPDATE` فقط.
 *
 * الأنماط المفحوصة لكل جدول:
 *   P1 SQL مباشر: FROM / JOIN / INTO / UPDATE / DELETE FROM / REPLACE INTO
 *   P2 مساعد:     markTableModified('x')
 *   P3 فحص وجود:  hasTable(db, 'x')
 *   P4 ترحيل:     CREATE TABLE / ALTER TABLE / CREATE INDEX في schema.js
 *   P5 مصفوفة:    'x' داخل قائمة أسماء جداول
 *   P6 SQL ديناميكي: بناء الاسم بمتغيّر أو قالب نصي
 *
 * قراءة فقط.
 */
const fs = require('fs');
const path = require('path');
const { maskComments } = require('./mask2');

const ORIG = 'D:/elos-full';
const NEW = 'D:/temo/elos-app';
const OUT = __dirname;

/* ── قائمة الجداول من المخطط ── */
const schemaSql = fs.readFileSync(path.join(NEW, 'src/db/schema/elos-schema.sql'), 'utf8');
const TABLES = [...schemaSql.matchAll(/CREATE TABLE (?:IF NOT EXISTS )?[`"[]?([A-Za-z_][A-Za-z0-9_]*)/gi)]
  .map((m) => m[1])
  .filter((n) => !/^sqlite_/i.test(n));
const UNIQ = [...new Set(TABLES)].sort();

/* ── جمع المصادر ── */
function collect(dir, filter) {
  const out = [];
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) { if (!/node_modules|\.git|dist|build/.test(e.name)) walk(p); }
      else if (filter(e.name)) out.push(p);
    }
  };
  walk(dir);
  return out;
}
const origFiles = [path.join(ORIG, 'db.js'), ...collect(path.join(ORIG, 'db'), (n) => n.endsWith('.js'))];
const newFiles = collect(path.join(NEW, 'src'), (n) => n.endsWith('.js'));

function loadMasked(files) {
  return files.map((f) => {
    const raw = fs.readFileSync(f, 'utf8');
    return { file: f.replace(/\\/g, '/'), raw, masked: maskComments(raw) };
  });
}
const ORIG_SRC = loadMasked(origFiles);
const NEW_SRC = loadMasked(newFiles);

const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** يفحص جدولاً في مجموعة مصادر ويرجع {read, write, helper, hasTable, migration, literal, dynamic, files} */
function probe(sources, name) {
  const n = esc(name);
  const res = { read: 0, write: 0, helper: 0, hasTable: 0, migration: 0, literal: 0, dynamic: 0, files: new Set() };
  const RE = {
    read: new RegExp(`\\b(?:FROM|JOIN)\\s+[\`"\\[]?${n}[\`"\\]]?\\b`, 'gi'),
    write: new RegExp(`\\b(?:INSERT\\s+(?:OR\\s+\\w+\\s+)?INTO|UPDATE\\s+(?:OR\\s+\\w+\\s+)?|DELETE\\s+FROM|REPLACE\\s+INTO)\\s+[\`"\\[]?${n}[\`"\\]]?\\b`, 'gi'),
    helper: new RegExp(`markTableModified\\(\\s*['"\`]${n}['"\`]`, 'g'),
    hasTable: new RegExp(`hasTable\\(\\s*[A-Za-z_$][\\w$.]*\\s*,\\s*['"\`]${n}['"\`]`, 'g'),
    migration: new RegExp(`(?:CREATE\\s+TABLE(?:\\s+IF\\s+NOT\\s+EXISTS)?|ALTER\\s+TABLE|CREATE\\s+(?:UNIQUE\\s+)?INDEX(?:\\s+IF\\s+NOT\\s+EXISTS)?\\s+\\w+\\s+ON)\\s+[\`"\\[]?${n}[\`"\\]]?\\b`, 'gi'),
    literal: new RegExp(`['"\`]${n}['"\`]`, 'g'),
  };
  for (const s of sources) {
    let hit = false;
    for (const [k, re] of Object.entries(RE)) {
      re.lastIndex = 0;
      const m = s.masked.match(re);
      if (m) { res[k] += m.length; hit = true; }
    }
    // SQL ديناميكي: اسم الجدول داخل قالب نصي مع ${...} أو + متغيّر
    const dyn = new RegExp(`['"\`][^'"\`]*${n}[^'"\`]*['"\`]\\s*\\+|\\+\\s*['"\`][^'"\`]*${n}`, 'gi');
    dyn.lastIndex = 0;
    if (s.masked.match(dyn)) { res.dynamic++; hit = true; }
    if (hit) res.files.add(s.file.split('/').pop());
  }
  return res;
}

const rows = [];
for (const t of UNIQ) {
  const o = probe(ORIG_SRC, t);
  const nw = probe(NEW_SRC, t);

  // تصنيف الأصل
  let origClass;
  if (o.write > 0 && o.read > 0) origClass = 'READ_WRITE';
  else if (o.write > 0) origClass = 'WRITE_ONLY';
  else if (o.read > 0) origClass = 'READ_ONLY';
  else if (o.helper > 0) origClass = 'INDIRECT_WRITE';
  else if (o.hasTable > 0) origClass = 'EXISTENCE_CHECK_ONLY';
  else if (o.migration > 0) origClass = 'MIGRATION_ONLY';
  else if (o.literal > 0) origClass = 'NAME_REFERENCED';
  else origClass = 'NOT_REFERENCED';

  // حالة الجديد
  let newClass;
  if (nw.write > 0) newClass = 'WRITTEN';
  else if (nw.read > 0) newClass = 'READ_ONLY';
  else if (nw.migration > 0) newClass = 'SCHEMA_ONLY';
  else if (nw.literal > 0) newClass = 'NAME_ONLY';
  else newClass = 'ABSENT';

  // الفجوة
  let gap;
  const origUses = origClass !== 'MIGRATION_ONLY' && origClass !== 'NOT_REFERENCED';
  if (!origUses && newClass === 'ABSENT') gap = 'UNUSED_BOTH';
  else if (origUses && newClass === 'WRITTEN') gap = 'WRITTEN_BOTH';
  else if (origUses && (newClass === 'READ_ONLY')) gap = 'READ_BOTH_WRITE_MISSING';
  else if (origUses && (newClass === 'SCHEMA_ONLY' || newClass === 'NAME_ONLY' || newClass === 'ABSENT')) gap = 'WRITE_MISSING';
  else gap = 'UNVERIFIED';

  rows.push({
    table: t,
    origClass,
    origRead: o.read, origWrite: o.write, origHelper: o.helper, origHasTable: o.hasTable,
    origMigration: o.migration, origLiteral: o.literal, origDynamic: o.dynamic,
    origFiles: [...o.files].slice(0, 6).join(' '),
    newClass,
    newRead: nw.read, newWrite: nw.write, newLiteral: nw.literal,
    newFiles: [...nw.files].slice(0, 6).join(' '),
    gap,
  });
}

const hdr = ['Table', 'Original Access Class', 'Orig Reads', 'Orig Writes', 'Orig Helper', 'Orig hasTable', 'Orig Migration', 'Orig Literal Refs', 'Orig Dynamic', 'Orig Files',
  'New Access Class', 'New Reads', 'New Writes', 'New Literal Refs', 'New Files', 'Gap'];
const lines = [hdr.join(',')];
for (const r of rows) {
  lines.push([r.table, r.origClass, r.origRead, r.origWrite, r.origHelper, r.origHasTable, r.origMigration, r.origLiteral, r.origDynamic, `"${r.origFiles}"`,
    r.newClass, r.newRead, r.newWrite, r.newLiteral, `"${r.newFiles}"`, r.gap].join(','));
}
fs.writeFileSync(path.join(OUT, 'DATABASE-COVERAGE-REVALIDATION.csv'), lines.join('\n'), 'utf8');

const count = (k) => rows.reduce((a, r) => { a[r[k]] = (a[r[k]] || 0) + 1; return a; }, {});
console.log('=== إعادة فحص الجداول ===');
console.log('جداول المخطط:', UNIQ.length);
console.log('تصنيف الأصل :', JSON.stringify(count('origClass')));
console.log('حالة الجديد :', JSON.stringify(count('newClass')));
console.log('الفجوة      :', JSON.stringify(count('gap')));
console.log('');
console.log('=== الجداول التي كانت UNUSED سابقًا ===');
const OLD_UNUSED = 'app_settings cloud_members device_purchase_attachment_links device_purchase_attachments device_skus inventory_cost_changes member_permissions_uploaded mobile_request_applied purchase_order_items purchase_orders safe_negative_events stocktake_mobile_batches sync_kpis_local sync_skipped_rows sync_touch sync_touched_days transfer_shift_closing_lines transfer_shift_closings wallet_transactions whatsapp_contact_stats whatsapp_send_log'.split(' ');
for (const t of OLD_UNUSED) {
  const r = rows.find((x) => x.table === t);
  if (r) console.log('  ', t.padEnd(34), r.origClass.padEnd(22), 'r' + r.origRead, 'w' + r.origWrite, 'h' + r.origHelper, 'lit' + r.origLiteral, '|', r.gap);
}
