'use strict';

const fs = require('fs');
const path = require('path');

const { openDb, closeQuietly } = require('./connection');
const { buildFromDump, SCHEMA_VERSION, readVersion } = require('./schema-build');
const { openMeta, stampMeta, readMeta } = require('./meta');
const { readStatus, evaluate } = require('./status');
const { backupTo, restoreFromBackup } = require('./backup');
const { DbError, CODES } = require('./errors');

const DEFAULT_SCHEMA = path.join(__dirname, 'schema', 'elos-schema.sql');

/**
 * واجهة واحدة لكل ما تحتاجه الطبقات الأعلى من القاعدة.
 * كل عملية تُرجع نتيجة أو ترمي DbError — لا نجاح صامت.
 */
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
  }

  /** يفتح ويبني (idempotent) ويسجّل الإصدار */
  open() {
    if (!fs.existsSync(this.schemaPath)) {
      throw new DbError(CODES.NOT_FOUND, `ملف المخطط غير موجود: ${this.schemaPath}`, { schemaPath: this.schemaPath });
    }
    const dir = path.dirname(this.dbPath);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });

    const sqlText = fs.readFileSync(this.schemaPath, 'utf8');

    this.db = openDb(this.dbPath, { busyTimeout: this.busyTimeout });
    try {
      this.buildResult = buildFromDump(this.db, sqlText, { source: path.basename(this.schemaPath) });
      this.meta = openMeta(this.metaPath);
      stampMeta(this.meta, {
        version: this.buildResult.version,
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
    // الميتا تُعاد ختمها من إصدار القاعدة المسترجعة نفسها
    stampMeta(this.meta, { version: r.version, source: 'restore:' + path.basename(backupPath) });
    this.buildResult = { built: false, version: r.version, statements: 0, reason: 'restored' };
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
  SCHEMA_VERSION,
  DEFAULT_SCHEMA,
  readVersion,
  readStatus,
  evaluate,
  backupTo,
  restoreFromBackup,
};
