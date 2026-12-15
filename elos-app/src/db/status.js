'use strict';

const crypto = require('crypto');

const { readVersion } = require('./schema-build');
const { mapError } = require('./errors');

/** يقرأ حالة القاعدة الفعلية من sqlite_master — لا أرقام محفوظة */
function readStatus(db, filePath) {
  try {
    const one = (sql) => db.prepare(sql).get().c;

    const tables = one("SELECT count(*) c FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'");
    let fks = 0;
    for (const t of db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").all()) {
      fks += db.prepare(`PRAGMA foreign_key_list("${t.name}")`).all().length;
    }
    const indexesExplicit = one("SELECT count(*) c FROM sqlite_master WHERE type='index' AND sql IS NOT NULL");
    const indexesAuto = one("SELECT count(*) c FROM sqlite_master WHERE type='index' AND sql IS NULL");

    // بصمة المحتوى: كل SQL في sqlite_master، مرتّبًا، مُجزَّأً.
    // الأعداد قد تتطابق وكائن واحد تغيّر نصه — البصمة تكشف ذلك.
    const sqlRows = db.prepare(
      "SELECT type, name, sql FROM sqlite_master WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%' ORDER BY type, name"
    ).all();
    const sqlHash = crypto
      .createHash('sha256')
      .update(sqlRows.map((r) => `${r.type}|${r.name}|${r.sql}`).join('\n'), 'utf8')
      .digest('hex');

    return {
      path: filePath,
      version: readVersion(db),
      tables,
      fks,
      indexes: indexesExplicit + indexesAuto,
      indexesExplicit,
      indexesAuto,
      triggers: one("SELECT count(*) c FROM sqlite_master WHERE type='trigger'"),
      views: one("SELECT count(*) c FROM sqlite_master WHERE type='view'"),
      integrity: db.pragma('integrity_check', { simple: true }),
      sqlObjects: sqlRows.length,
      sqlHash,
    };
  } catch (err) {
    throw mapError(err, { file: filePath, op: 'status' });
  }
}

/** الصفوف التي تعرضها النافذة، مع الحكم على كل رقم مقابل العقد */
function evaluate(status, expected) {
  const rows = [
    { key: 'tables', label: 'الجداول', value: status.tables },
    { key: 'fks', label: 'المفاتيح الأجنبية', value: status.fks },
    { key: 'indexes', label: 'الفهارس', value: status.indexes },
    { key: 'triggers', label: 'التريجرات', value: status.triggers },
    { key: 'views', label: 'العروض (views)', value: status.views },
    { key: 'integrity', label: 'سلامة القاعدة', value: status.integrity },
    { key: 'sqlObjects', label: 'كائنات المخطط', value: status.sqlObjects },
    { key: 'sqlHash', label: 'بصمة المحتوى', value: status.sqlHash },
  ];
  return rows.map((r) => {
    const has = expected && Object.prototype.hasOwnProperty.call(expected, r.key);
    return { ...r, expected: has ? expected[r.key] : null, ok: has ? expected[r.key] === r.value : null };
  });
}

module.exports = { readStatus, evaluate };
