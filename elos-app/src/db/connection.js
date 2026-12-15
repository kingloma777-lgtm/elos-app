'use strict';

const fs = require('fs');
const { open } = require('./sqlite');
const { mapError } = require('./errors');

/**
 * إعدادات الاتصال المعتمدة. لا تُغيَّر من أي مكان آخر.
 * WAL · foreign_keys ON · synchronous NORMAL · busy_timeout محدد.
 */
const PRAGMAS = Object.freeze({
  journal_mode: 'WAL',
  synchronous: 'NORMAL',
  foreign_keys: 'ON',
  busy_timeout: 5000,
});

/**
 * يفتح القاعدة ويضبط إعدادات الاتصال.
 * @param {string} file مسار ملف القاعدة
 * @param {{readonly?: boolean, busyTimeout?: number, fileMustExist?: boolean}} [opts]
 */
function openDb(file, opts = {}) {
  const { readonly = false, busyTimeout = PRAGMAS.busy_timeout, fileMustExist = false } = opts;

  if (fileMustExist && !fs.existsSync(file)) {
    throw mapError(new Error('no such file or directory: ' + file), { file, op: 'open' });
  }

  let db;
  try {
    db = open(file, { readonly });
  } catch (err) {
    throw mapError(err, { file, op: 'open' });
  }

  try {
    if (!readonly) {
      db.pragma(`journal_mode = ${PRAGMAS.journal_mode}`);
      db.pragma(`synchronous = ${PRAGMAS.synchronous}`);
    }
    // مفعّلة في الوضعين: القراءة فقط تحتاجها للاتساق المرجعي.
    db.pragma(`foreign_keys = ${PRAGMAS.foreign_keys}`);
    db.pragma(`busy_timeout = ${busyTimeout}`);
  } catch (err) {
    try { db.close(); } catch (_) { /* تجاهل */ }
    throw mapError(err, { file, op: 'pragmas' });
  }

  return db;
}

function closeQuietly(db) {
  if (!db) return;
  try { db.close(); } catch (_) { /* تجاهل */ }
}

/** true لو الملف يبدو قاعدة SQLite (رأس الملف) */
function looksLikeSqlite(file) {
  try {
    const fd = fs.openSync(file, 'r');
    try {
      const buf = Buffer.alloc(16);
      const n = fs.readSync(fd, buf, 0, 16, 0);
      return n === 16 && buf.toString('latin1') === 'SQLite format 3\u0000';
    } finally { fs.closeSync(fd); }
  } catch (_) {
    return false;
  }
}

module.exports = { openDb, closeQuietly, looksLikeSqlite, PRAGMAS };
