'use strict';

const { splitStatements, isSqliteInternal } = require('./sql-split');
const { DbError, CODES, mapError } = require('./errors');

/**
 * إصدار المخطط الذي ينتجه هذا البناء. يبدأ من 1.
 * يُخزَّن في مكانين:
 *   · PRAGMA user_version داخل ملف القاعدة (يسافر مع النسخ الاحتياطية)
 *   · جدول schema_meta في قاعدة الميتا المنفصلة (سجل مقروء)
 */
const SCHEMA_VERSION = 1;

function countTables(db) {
  return db.prepare(
    "SELECT count(*) AS c FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'"
  ).get().c;
}

function readVersion(db) {
  return Number(db.pragma('user_version', { simple: true }) || 0);
}

/**
 * يبني القاعدة من ملف SQL في خطوة واحدة داخل معاملة واحدة.
 * idempotent: لو القاعدة مبنية بالفعل يرجع { built:false } بلا خطأ وبلا تغيير.
 * fail-fast: أول بيان يفشل يوقف كل شيء ويُرجع خطأً يحمل رقم البيان ونصه.
 *
 * @param {import('better-sqlite3').Database} db
 * @param {string} sqlText محتوى ملف المخطط
 * @param {{source?: string}} [opts]
 */
function buildFromDump(db, sqlText, opts = {}) {
  const source = opts.source || 'elos-schema.sql';

  let tables;
  try {
    tables = countTables(db);
  } catch (err) {
    throw mapError(err, { op: 'count' });
  }
  const version = readVersion(db);

  // ── idempotent ────────────────────────────────────────────────
  if (tables > 0 && version >= SCHEMA_VERSION) {
    return { built: false, version, tables, statements: 0, reason: 'already-built', source };
  }
  if (tables > 0 && version === 0) {
    throw new DbError(
      CODES.SCHEMA,
      `القاعدة تحتوي ${tables} جدولًا لكن إصدار المخطط 0 — مصدرها غير معروف، لن نكتب فوقها.`,
      { tables, version }
    );
  }

  // ── بناء من صفر ───────────────────────────────────────────────
  const all = splitStatements(sqlText);
  const statements = all.filter((s) => !isSqliteInternal(s));
  if (!statements.length) {
    throw new DbError(CODES.BUILD, 'ملف المخطط لا يحتوي أي بيان قابل للتنفيذ.', { source });
  }

  try {
    db.exec('BEGIN IMMEDIATE');
  } catch (err) {
    // قفل من عملية أخرى يظهر هنا (SQLITE_BUSY) — نُخرجه كخطأ واضح لا كانهيار.
    throw mapError(err, { op: 'build-begin', source });
  }

  try {
    for (let i = 0; i < statements.length; i++) {
      try {
        db.exec(statements[i]);
      } catch (err) {
        throw new DbError(
          CODES.BUILD,
          `فشل البيان #${i + 1} من ${statements.length}: ${err.message}`,
          { index: i, statement: statements[i].replace(/\s+/g, ' ').slice(0, 200), cause: err.message }
        );
      }
    }
    // الإصدار يُكتب داخل نفس المعاملة: إما كل شيء أو لا شيء.
    db.pragma(`user_version = ${SCHEMA_VERSION}`);
    db.exec('COMMIT');
  } catch (err) {
    try { db.exec('ROLLBACK'); } catch (_) { /* تجاهل */ }
    throw err instanceof DbError ? err : mapError(err, { op: 'build' });
  }

  return {
    built: true,
    version: SCHEMA_VERSION,
    tables: countTables(db),
    statements: statements.length,
    source,
  };
}

module.exports = { buildFromDump, SCHEMA_VERSION, countTables, readVersion };
