'use strict';

const { openDb, closeQuietly } = require('./connection');
const { mapError } = require('./errors');

/**
 * سجل إصدار المخطط.
 *
 * لماذا ملف منفصل وليس جدولًا داخل قاعدة المرجع؟
 * قاعدة المرجع مطابقة لـ baseline.ref بالضبط: 112 جدولًا. أي جدول نضيفه
 * داخلها يرفع العدد إلى 113 ويُفشل بوابة ref — أي أننا سنكسر العقد الذي
 * وافقنا عليه. لذلك كتاباتنا الإدارية (إصدار المخطط) تعيش في قاعدة ميتا
 * منفصلة، وتبقى قاعدة المرجع نظيفة كما هي.
 *
 * الإصدار الحاكم للقراءة الآلية موجود أيضًا في PRAGMA user_version داخل
 * ملف القاعدة نفسه، فيسافر مع أي نسخة احتياطية بلا حاجة لملف الميتا.
 */

const META_DDL = `
CREATE TABLE IF NOT EXISTS schema_meta (
  id       INTEGER PRIMARY KEY CHECK (id = 1),
  version  INTEGER NOT NULL,
  source   TEXT    NOT NULL,
  built_at TEXT    NOT NULL
);
`;

function openMeta(metaPath) {
  const db = openDb(metaPath);
  try {
    db.exec(META_DDL);
  } catch (err) {
    closeQuietly(db);
    throw mapError(err, { file: metaPath, op: 'meta-ddl' });
  }
  return db;
}

function stampMeta(metaDb, { version, source }) {
  metaDb.prepare(`
    INSERT INTO schema_meta (id, version, source, built_at)
    VALUES (1, ?, ?, datetime('now','localtime'))
    ON CONFLICT(id) DO UPDATE SET
      version  = excluded.version,
      source   = excluded.source,
      built_at = excluded.built_at
  `).run(version, source);
}

function readMeta(metaDb) {
  try {
    const row = metaDb.prepare('SELECT id, version, source, built_at FROM schema_meta WHERE id = 1').get();
    return row || null;
  } catch (_) {
    return null;
  }
}

module.exports = { openMeta, stampMeta, readMeta, META_DDL };
