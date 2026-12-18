'use strict';

/**
 * Numbered, idempotent schema migrations with a ledger.
 *
 * Before this, the only version marker was PRAGMA user_version = 1 forever
 * and every schema step was an ad-hoc "ensure" re-run on every boot,
 * failure-isolated (boot continued past a failed step). That is fine for
 * the official-4.3.1 parity package (migrations-431.js, kept as-is), but
 * money/schema changes we own need stronger guarantees:
 *
 *  - each migration runs ONCE, in its own transaction, in version order;
 *  - the ledger row (version, name, checksum, detail) is written in the
 *    same transaction as the change and the user_version bump — a crash
 *    or throw leaves the DB exactly at the previous version;
 *  - a failed migration THROWS (boot stops) instead of continuing on a
 *    half-migrated money schema; the caller takes a protective copy
 *    (VACUUM INTO) before the first pending migration on an existing DB;
 *  - an applied migration whose name/checksum no longer matches the code
 *    is a hard error (edited history), as is a DB from a newer build
 *    (user_version / ledger beyond what this build knows: no downgrade).
 *
 * Migrations must still be internally idempotent (IF NOT EXISTS, guarded
 * updates): a DB restored without its ledger, or a protective copy
 * restored over a migrated DB, re-runs them safely.
 */

const crypto = require('crypto');

const LEDGER_DDL = `
CREATE TABLE IF NOT EXISTS schema_migrations (
  version    INTEGER PRIMARY KEY,
  name       TEXT NOT NULL,
  checksum   TEXT NOT NULL,
  applied_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  detail     TEXT
)`;

function checksumOf(m) {
  return crypto.createHash('sha256').update(`${m.version}|${m.name}|${m.up.toString()}`, 'utf8').digest('hex');
}

function quoteIdent(name) {
  return `"${String(name).replace(/"/g, '""')}"`;
}

/**
 * Migration 2 — money float-noise snap + safe unique indexes.
 *
 * REAL money columns accumulate binary noise (0.30000000000000004,
 * 999.999999999). Snapping to 6dp removes noise beyond any currency
 * (max 3dp) or legitimate unit-cost precision while changing no amount
 * by more than 5e-7. Rows already clean are untouched (WHERE guard).
 *
 * Unique indexes are partial and branch-scoped where the table is, and
 * each is pre-checked: if existing duplicates would violate it, the
 * index is SKIPPED and recorded in the ledger detail — never delete or
 * merge money rows to force an index, and never fail boot over legacy
 * duplicates. Deliberately NOT unique: sales.invoice_number (one invoice
 * legitimately has many sale rows), devices.imei* (trade-in re-entry),
 * clients.phone (shared family numbers), held mobile_request_id
 * (semantics unproven).
 */
const UNIQUE_INDEXES = [
  {
    name: 'ux_accessories_branch_barcode_active',
    table: 'accessories',
    cols: ['branch_id', 'barcode'],
    where: "barcode IS NOT NULL AND barcode <> '' AND is_active = 1",
  },
  {
    name: 'ux_installment_payments_plan_number',
    table: 'installment_payments',
    cols: ['plan_id', 'installment_number'],
    where: null,
  },
  {
    name: 'ux_held_invoice_items_line',
    table: 'held_invoice_items',
    cols: ['held_invoice_id', 'line_no'],
    where: null,
  },
  {
    name: 'ux_purchase_order_items_line',
    table: 'purchase_order_items',
    cols: ['order_id', 'line_no'],
    where: null,
  },
];

function migration2(db) {
  const detail = { snappedRows: 0, snappedColumns: 0, indexesCreated: [], indexesSkipped: [] };
  const tables = db.prepare(
    "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name <> 'schema_migrations'"
  ).all().map((r) => r.name);
  for (const table of tables) {
    const cols = db.prepare(`PRAGMA table_info(${quoteIdent(table)})`).all()
      .filter((c) => /REAL/i.test(c.type || ''));
    for (const col of cols) {
      const q = quoteIdent(col.name);
      const r = db.prepare(
        `UPDATE ${quoteIdent(table)} SET ${q} = ROUND(${q}, 6) WHERE ${q} IS NOT NULL AND ${q} <> ROUND(${q}, 6)`
      ).run();
      if (r.changes > 0) { detail.snappedRows += r.changes; detail.snappedColumns += 1; }
    }
  }
  for (const idx of UNIQUE_INDEXES) {
    const exists = db.prepare(
      "SELECT 1 FROM sqlite_master WHERE type='table' AND name=?"
    ).get(idx.table);
    if (!exists) { detail.indexesSkipped.push({ index: idx.name, reason: 'table-missing' }); continue; }
    const have = new Set(db.prepare(`PRAGMA table_info(${quoteIdent(idx.table)})`).all().map((c) => c.name));
    if (!idx.cols.every((c) => have.has(c))) {
      detail.indexesSkipped.push({ index: idx.name, reason: 'column-missing' });
      continue;
    }
    const colList = idx.cols.map(quoteIdent).join(', ');
    const where = idx.where ? ` WHERE ${idx.where}` : '';
    const dup = db.prepare(
      `SELECT 1 FROM ${quoteIdent(idx.table)}${where} GROUP BY ${colList} HAVING COUNT(*) > 1 LIMIT 1`
    ).get();
    if (dup) { detail.indexesSkipped.push({ index: idx.name, reason: 'existing-duplicates' }); continue; }
    db.exec(
      `CREATE UNIQUE INDEX IF NOT EXISTS ${quoteIdent(idx.name)} ON ${quoteIdent(idx.table)}(${colList})${where}`
    );
    detail.indexesCreated.push(idx.name);
  }
  return detail;
}

const MIGRATIONS = Object.freeze([
  { version: 2, name: 'money-noise-snap-and-unique-indexes', up: migration2 },
]);

const LATEST_VERSION = MIGRATIONS[MIGRATIONS.length - 1].version;

function readLedger(db) {
  const has = db.prepare(
    "SELECT 1 FROM sqlite_master WHERE type='table' AND name='schema_migrations'"
  ).get();
  if (!has) return [];
  return db.prepare('SELECT version, name, checksum FROM schema_migrations ORDER BY version').all();
}

/**
 * Validate ledger + user_version against this build; return pending list.
 * Throws on edited history or a newer-than-known DB.
 */
function pendingMigrations(db, migrations = MIGRATIONS) {
  const byVersion = new Map(migrations.map((m) => [m.version, m]));
  const latest = migrations.length ? migrations[migrations.length - 1].version : 1;
  const userVersion = Number(db.pragma('user_version', { simple: true }) || 0);
  if (userVersion > latest) {
    throw new Error(
      `قاعدة البيانات من إصدار أحدث (user_version=${userVersion} > ${latest}) — رفض الرجوع لإصدار أقدم`
    );
  }
  const applied = new Set();
  for (const row of readLedger(db)) {
    const m = byVersion.get(row.version);
    if (!m) {
      throw new Error(
        `ترحيل مطبّق غير معروف لهذا الإصدار (#${row.version} ${row.name}) — رفض الرجوع لإصدار أقدم`
      );
    }
    if (m.name !== row.name || checksumOf(m) !== row.checksum) {
      throw new Error(`الترحيل #${row.version} تغيّر بعد تطبيقه (checksum) — لا يُعدَّل تاريخ الترحيلات`);
    }
    applied.add(row.version);
  }
  return migrations.filter((m) => !applied.has(m.version));
}

/**
 * Apply pending migrations in order, one transaction each.
 * @param {object} db open connection (not in a transaction)
 * @param {{migrations?: Array, beforeFirst?: Function}} [opts]
 *   beforeFirst(pending) is called once before the first pending
 *   migration (protective copy); if it throws, nothing is applied.
 * @returns {{applied: number[], detail: object}}
 */
function runMigrations(db, opts = {}) {
  const migrations = opts.migrations || MIGRATIONS;
  const pending = pendingMigrations(db, migrations);
  const detail = {};
  if (!pending.length) return { applied: [], detail };
  if (opts.beforeFirst) opts.beforeFirst(pending);
  const applied = [];
  for (const m of pending) {
    const nested = db.inTransaction === true;
    db.exec(nested ? 'SAVEPOINT schema_migration' : 'BEGIN IMMEDIATE');
    try {
      db.exec(LEDGER_DDL);
      const d = m.up(db) || {};
      db.prepare('INSERT INTO schema_migrations (version, name, checksum, detail) VALUES (?, ?, ?, ?)')
        .run(m.version, m.name, checksumOf(m), JSON.stringify(d));
      db.pragma(`user_version = ${m.version}`);
      db.exec(nested ? 'RELEASE schema_migration' : 'COMMIT');
      detail[m.version] = d;
      applied.push(m.version);
    } catch (e) {
      try { db.exec(nested ? 'ROLLBACK TO schema_migration' : 'ROLLBACK'); } catch (_) { /* ignore */ }
      if (nested) { try { db.exec('RELEASE schema_migration'); } catch (_) { /* ignore */ } }
      throw new Error(`فشل الترحيل #${m.version} (${m.name}): ${e.message} — القاعدة كما كانت قبل الترحيل`);
    }
  }
  return { applied, detail };
}

module.exports = {
  MIGRATIONS,
  LATEST_VERSION,
  UNIQUE_INDEXES,
  checksumOf,
  pendingMigrations,
  runMigrations,
};
