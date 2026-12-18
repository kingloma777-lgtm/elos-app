'use strict';

const fs = require('fs');
const path = require('path');
const { openDb, closeQuietly, looksLikeSqlite } = require('./connection');
const { DbError, CODES, mapError } = require('./errors');
const { readVersion } = require('./schema-build');
const { OWNED_OVERLAY_TABLES } = require('./status');

/** يهرّب مسارًا ليُستخدم داخل نص SQL أحادي التنصيص */
function sqlPath(p) {
  return String(p).replace(/'/g, "''");
}

/**
 * نسخة آمنة والقاعدة شغالة: VACUUM INTO (ليس نسخ ملف).
 * ثم فحص سلامة النسخة قبل اعتبارها صالحة.
 */
function backupTo(db, destPath, opts = {}) {
  const { overwrite = false } = opts;

  if (fs.existsSync(destPath)) {
    if (!overwrite) {
      throw new DbError(CODES.BACKUP_INVALID, `ملف النسخة موجود بالفعل: ${destPath}`, { destPath });
    }
    removeDbFiles(destPath);
  }
  const dir = path.dirname(destPath);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });

  try {
    // VACUUM INTO لا يقبل معاملات مربوطة — المسار يُهرَّب نصيًا.
    db.exec(`VACUUM INTO '${sqlPath(destPath)}'`);
  } catch (err) {
    throw mapError(err, { destPath, op: 'backup' });
  }

  let info;
  try {
    info = verifyBackupFile(destPath);
  } catch (err) {
    removeDbFiles(destPath);
    throw new DbError(
      CODES.BACKUP_INVALID,
      `النسخة أُنشئت لكنها لم تجتز فحص السلامة، فحُذفت: ${err.message}`,
      { destPath, cause: err.message }
    );
  }

  return { path: destPath, bytes: fs.statSync(destPath).size, ...info };
}

/** يفتح نسخة ويقيس سلامتها — يرمي خطأً واضحًا لو تالفة */
function verifyBackupFile(file) {
  if (!fs.existsSync(file)) {
    throw new DbError(CODES.NOT_FOUND, `ملف النسخة غير موجود: ${file}`, { file });
  }
  if (!looksLikeSqlite(file)) {
    throw new DbError(CODES.CORRUPT, `الملف ليس قاعدة SQLite: ${file}`, { file });
  }
  const db = openDb(file, { readonly: true, fileMustExist: true });
  try {
    const integrity = db.pragma('integrity_check', { simple: true });
    if (integrity !== 'ok') {
      throw new DbError(CODES.CORRUPT, `فحص السلامة فشل: ${integrity}`, { file, integrity });
    }
    // Reference-schema tables only (owned overlay excluded, as in status()).
    const tables = db.prepare(
      `SELECT count(*) c FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'
       AND name NOT IN (${OWNED_OVERLAY_TABLES.map(() => '?').join(', ')})`
    ).get(...OWNED_OVERLAY_TABLES).c;
    const version = readVersion(db);
    return { integrity, tables, version };
  } finally {
    closeQuietly(db);
  }
}

function removeDbFiles(base) {
  for (const suffix of ['', '-wal', '-shm']) {
    const f = base + suffix;
    try { if (fs.existsSync(f)) fs.unlinkSync(f); } catch (_) { /* تجاهل */ }
  }
}

/**
 * استرجاع آمن:
 *  1) فحص النسخة المصدر
 *  2) نسخة وقائية من القاعدة الحالية (VACUUM INTO) — لا نستبدل بلا شبكة أمان
 *  3) إغلاق الاتصال، استبدال الملف، إعادة الفتح
 *  4) فحص السلامة والإصدار بعد الاسترجاع، وإلا رجوع للنسخة الوقائية
 *
 * @param {{db: any, dbPath: string, backupPath: string, open: (p:string)=>any}} args
 */
function restoreFromBackup({ db, dbPath, backupPath, open }) {
  const src = verifyBackupFile(backupPath); // يرمي لو تالفة

  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const protective = `${dbPath}.pre-restore-${stamp}.bak`;

  // النسخة الوقائية من القاعدة الحالية — عبر VACUUM INTO، لا نسخ ملف.
  try {
    db.exec(`VACUUM INTO '${sqlPath(protective)}'`);
  } catch (err) {
    throw new DbError(
      CODES.RESTORE_FAILED,
      `تعذّر إنشاء نسخة وقائية قبل الاسترجاع، فأُلغي الاسترجاع: ${err.message}`,
      { protective, cause: err.message }
    );
  }
  verifyBackupFile(protective); // لو الوقائية نفسها تالفة، لا نمضي

  try {
    closeQuietly(db);
    removeDbFiles(dbPath);
    fs.copyFileSync(backupPath, dbPath);
  } catch (err) {
    // نحاول إرجاع الوقائية حتى لا نترك المستخدم بلا قاعدة.
    try {
      removeDbFiles(dbPath);
      fs.copyFileSync(protective, dbPath);
    } catch (_) { /* تجاهل */ }
    throw mapError(err, { dbPath, backupPath, op: 'restore-copy' });
  }

  let newDb;
  try {
    newDb = open(dbPath);
    const integrity = newDb.pragma('integrity_check', { simple: true });
    if (integrity !== 'ok') throw new Error(`فحص السلامة بعد الاسترجاع: ${integrity}`);
    const version = readVersion(newDb);
    return { db: newDb, protective, restoredFrom: backupPath, sourceTables: src.tables, version, integrity };
  } catch (err) {
    closeQuietly(newDb);
    try {
      removeDbFiles(dbPath);
      fs.copyFileSync(protective, dbPath);
    } catch (_) { /* تجاهل */ }
    throw new DbError(
      CODES.RESTORE_FAILED,
      `فشل الاسترجاع، وأُعيدت القاعدة السابقة من النسخة الوقائية: ${err.message}`,
      { dbPath, backupPath, protective, cause: err.message }
    );
  }
}

module.exports = { backupTo, restoreFromBackup, verifyBackupFile, removeDbFiles, sqlPath };
