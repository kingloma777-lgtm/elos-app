'use strict';

const fs = require('fs');
const path = require('path');

const { openDb, closeQuietly } = require('./connection');
const { buildFromDump, SCHEMA_VERSION, readVersion } = require('./schema-build');
const { openMeta, stampMeta, readMeta } = require('./meta');
const { readStatus, evaluate } = require('./status');
const { backupTo, restoreFromBackup } = require('./backup');
const { DbError, CODES } = require('./errors');
const { runSchemaPackage431, migration73, migration204,
  ensureStoreSchema, ensureStoreRequestsSchema } = require('./migrations-431');
const { runMigrations, pendingMigrations, MIGRATIONS, LATEST_VERSION } = require('./migrations');

const DEFAULT_SCHEMA = path.join(__dirname, 'schema', 'elos-schema.sql');

/**
 * Migration 205 (official 4.3.1): repair-part archiving.
 * `repair_parts.is_active INTEGER NOT NULL DEFAULT 1` + auto-unarchive-on-stock
 * trigger. The fresh-build dump carries both; this idempotent step upgrades
 * existing/restored databases (buildFromDump is a no-op for them). Additive
 * only: no row is changed. The trigger is dropped/recreated so its
 * sync-applying guard always matches the reference definition.
 */
function ensureRepairPartsArchive(db) {
  const cols = db.prepare('PRAGMA table_info(repair_parts)').all().map((c) => c.name);
  if (!cols.length) return;
  if (!cols.includes('is_active')) {
    db.exec('ALTER TABLE repair_parts ADD COLUMN is_active INTEGER NOT NULL DEFAULT 1');
  }
  const hasSyncCtl = !!db.prepare(
    "SELECT 1 FROM sqlite_master WHERE type='table' AND name='sync_control'"
  ).get();
  const notApplying = hasSyncCtl
    ? 'COALESCE((SELECT applying FROM sync_control WHERE id = 1), 0) = 0'
    : '1';
  db.exec('DROP TRIGGER IF EXISTS trg_repair_parts_unarchive_on_stock');
  db.exec(`
    CREATE TRIGGER trg_repair_parts_unarchive_on_stock AFTER UPDATE OF qty ON repair_parts
    WHEN NEW.qty > 0 AND NEW.is_active = 0 AND ${notApplying}
    BEGIN
      UPDATE repair_parts SET is_active = 1 WHERE id = NEW.id;
      DELETE FROM pending_supabase_deletes WHERE table_name = 'sync_repair_parts' AND local_id = NEW.id;
    END;
  `);
}

/**
 * واجهة واحدة لكل ما تحتاجه الطبقات الأعلى من القاعدة.
 * كل عملية تُرجع نتيجة أو ترمي DbError — لا نجاح صامت.
 */
/**
 * Protective copy before the first pending numbered migration on an
 * existing DB file: VACUUM INTO a sibling .bak (point-in-time, WAL-safe).
 * If the copy cannot be made, migrations do not run. The copy is kept —
 * deleting the only pre-migration snapshot is the owner's decision.
 */
function protectiveCopy(db, dbPath, pending) {
  const from = readVersion(db);
  const to = pending[pending.length - 1].version;
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const dest = `${dbPath}.pre-migration-v${from}-to-v${to}.${stamp}.bak`;
  db.exec(`VACUUM INTO '${dest.replace(/'/g, "''")}'`);
  return dest;
}

class AppDatabase {
  constructor({ dbPath, metaPath, schemaPath = DEFAULT_SCHEMA, busyTimeout }) {
    if (!dbPath) throw new DbError(CODES.SCHEMA, 'dbPath مطلوب');
    this.dbPath = dbPath;
    this.metaPath = metaPath || `${dbPath}.meta.db`;
    this.schemaPath = schemaPath;
    this.busyTimeout = busyTimeout;
    this.db = null;
    this.meta = null;
    this.buildResult = null;
    this.migrationFailures = [];
    this.migrationResults = {};
  }

  /** يفتح ويبني (idempotent) ويسجّل الإصدار */
  open() {
    if (!fs.existsSync(this.schemaPath)) {
      throw new DbError(CODES.NOT_FOUND, `ملف المخطط غير موجود: ${this.schemaPath}`, { schemaPath: this.schemaPath });
    }
    const dir = path.dirname(this.dbPath);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });

    const sqlText = fs.readFileSync(this.schemaPath, 'utf8');
    const existedBefore = fs.existsSync(this.dbPath) && fs.statSync(this.dbPath).size > 0;

    this.db = openDb(this.dbPath, { busyTimeout: this.busyTimeout });
    try {
      this.buildResult = buildFromDump(this.db, sqlText, { source: path.basename(this.schemaPath) });
      // Official 4.3.1 schema package (M73 rescue, M204, M205, M206, M207):
      // runs on every open, each step failure-isolated like the reference
      // (recorded in migrationFailures, boot continues). tech_notify_outbox
      // is deliberately NOT created here — lazy on first enqueue.
      const pkg = runSchemaPackage431(this.db, { ensureRepairPartsArchive });
      this.migrationFailures = pkg.failures;
      this.migrationResults = pkg.results;
      // Numbered migrations (ledger, checksums): unlike the parity
      // package above, a failure here stops boot — never run money code
      // on a half-migrated schema. Existing DBs get a protective copy
      // first; a fresh build has nothing to protect.
      this.migrationBackup = null;
      const mig = runMigrations(this.db, {
        beforeFirst: existedBefore && !this.buildResult.built
          ? (pending) => { this.migrationBackup = protectiveCopy(this.db, this.dbPath, pending); }
          : undefined,
      });
      this.migrationsApplied = mig.applied;
      this.meta = openMeta(this.metaPath);
      stampMeta(this.meta, {
        version: readVersion(this.db),
        source: this.buildResult.source,
      });
    } catch (err) {
      this.close();
      throw err;
    }
    return this;
  }

  /** حالة القاعدة الحقيقية + الحكم مقابل العقد */
  status(expected) {
    const s = readStatus(this.db, this.dbPath);
    const m = readMeta(this.meta);
    return {
      ...s,
      built: this.buildResult ? this.buildResult.built : null,
      statements: this.buildResult ? this.buildResult.statements : null,
      meta: m,
      rows: evaluate(s, expected),
    };
  }

  backup(destPath, opts) {
    return backupTo(this.db, destPath, opts);
  }

  restore(backupPath) {
    const r = restoreFromBackup({
      db: this.db,
      dbPath: this.dbPath,
      backupPath,
      open: (p) => openDb(p),
    });
    this.db = r.db;
    const pkg = runSchemaPackage431(this.db, { ensureRepairPartsArchive });
    this.migrationFailures = pkg.failures;
    this.migrationResults = pkg.results;
    // A restored backup may predate numbered migrations: bring it to the
    // current schema (protective copy of the restored file first).
    this.migrationBackup = null;
    const mig = runMigrations(this.db, {
      beforeFirst: (pending) => { this.migrationBackup = protectiveCopy(this.db, this.dbPath, pending); },
    });
    this.migrationsApplied = mig.applied;
    // الميتا تُعاد ختمها من إصدار القاعدة المسترجعة نفسها
    stampMeta(this.meta, { version: readVersion(this.db), source: 'restore:' + path.basename(backupPath) });
    this.buildResult = { built: false, version: readVersion(this.db), statements: 0, reason: 'restored' };
    return r;
  }

  close() {
    closeQuietly(this.db);
    closeQuietly(this.meta);
    this.db = null;
    this.meta = null;
  }
}

module.exports = {
  AppDatabase,
  ensureRepairPartsArchive,
  runSchemaPackage431,
  migration73,
  migration204,
  ensureStoreSchema,
  ensureStoreRequestsSchema,
  SCHEMA_VERSION,
  LATEST_VERSION,
  runMigrations,
  pendingMigrations,
  MIGRATIONS,
  DEFAULT_SCHEMA,
  readVersion,
  readStatus,
  evaluate,
  backupTo,
  restoreFromBackup,
};
