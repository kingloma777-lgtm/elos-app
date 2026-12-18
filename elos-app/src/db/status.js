'use strict';

const crypto = require('crypto');

const { readVersion } = require('./schema-build');
const { mapError } = require('./errors');

/**
 * طبقة المصادقة المملوكة لنا — ليست من مخطط المرجع.
 *
 * `config/baseline.ref.json` عقدُ مخطط المرجع وحده (959 كائن SQL)،
 * وجداول `auth_*` تُنشأ فوق نفس القاعدة عند أول `backend()` في
 * `src/main/auth.js` — أي قبل فحص `--smoke` دائمًا. عدُّها ضمن المرجع
 * كان يجعل الإقلاع السليم يبدو منحرفًا: 964 كائنًا خامًا مقابل 959،
 * و119 جدولًا مقابل 116، وبصمة مختلفة، رغم أن مخطط المرجع لم يتغيّر.
 *
 * لذلك تُستبعد هذه الكائنات الخمسة المسمّاة صراحة من أعداد المرجع
 * وبصمته، وتُعلَن في `ownedOverlay`/`rawSqlObjects` فلا تُخفى.
 * أي كائن آخر زائد أو ناقص أو متغيّر النص ما يزال يكسر العقد.
 */
const OWNED_OVERLAY_OBJECTS = Object.freeze([
  'auth_roles',
  'auth_sessions',
  'auth_users',
  'idx_auth_sessions_exp',
  'idx_auth_sessions_user',
  // Numbered-migration ledger + its unique indexes (src/db/migrations.js).
  // An index skipped over legacy duplicates is simply absent here.
  'schema_migrations',
  'ux_accessories_branch_barcode_active',
  'ux_installment_payments_plan_number',
  'ux_held_invoice_items_line',
  'ux_purchase_order_items_line',
]);
const OWNED_OVERLAY_TABLES = Object.freeze(['auth_roles', 'auth_sessions', 'auth_users', 'schema_migrations']);

/** يقرأ حالة مخطط المرجع الفعلية من sqlite_master — لا أرقام محفوظة */
function readStatus(db, filePath) {
  try {
    const notOverlay = `name NOT IN (${OWNED_OVERLAY_OBJECTS.map(() => '?').join(', ')})`;
    const notOverlayTable = `tbl_name NOT IN (${OWNED_OVERLAY_TABLES.map(() => '?').join(', ')})`;
    const one = (sql, params = []) => db.prepare(sql).get(...params).c;

    const tables = one(
      `SELECT count(*) c FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' AND ${notOverlay}`,
      OWNED_OVERLAY_OBJECTS
    );
    let fks = 0;
    for (const t of db.prepare(
      `SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' AND ${notOverlay}`
    ).all(...OWNED_OVERLAY_OBJECTS)) {
      fks += db.prepare(`PRAGMA foreign_key_list("${t.name}")`).all().length;
    }
    const indexesExplicit = one(
      `SELECT count(*) c FROM sqlite_master WHERE type='index' AND sql IS NOT NULL AND ${notOverlay} AND ${notOverlayTable}`,
      [...OWNED_OVERLAY_OBJECTS, ...OWNED_OVERLAY_TABLES]
    );
    // الفهارس التلقائية (UNIQUE) بلا SQL واسمها sqlite_autoindex_* —
    // تُستبعد بجدولها، وإلا رفعت جداول auth العدد بثلاثة.
    const indexesAuto = one(
      `SELECT count(*) c FROM sqlite_master WHERE type='index' AND sql IS NULL AND ${notOverlayTable}`,
      OWNED_OVERLAY_TABLES
    );

    // بصمة المحتوى: كل SQL في مخطط المرجع، مرتّبًا، مُجزَّأً.
    // الأعداد قد تتطابق وكائن واحد تغيّر نصه — البصمة تكشف ذلك.
    const sqlRows = db.prepare(
      `SELECT type, name, sql FROM sqlite_master
       WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%' AND ${notOverlay}
       ORDER BY type, name`
    ).all(...OWNED_OVERLAY_OBJECTS);
    const sqlHash = crypto
      .createHash('sha256')
      .update(sqlRows.map((r) => `${r.type}|${r.name}|${r.sql}`).join('\n'), 'utf8')
      .digest('hex');

    const overlayPresent = db.prepare(
      `SELECT name FROM sqlite_master WHERE sql IS NOT NULL AND ${notOverlay.replace('NOT IN', 'IN')} ORDER BY name`
    ).all(...OWNED_OVERLAY_OBJECTS).map((r) => r.name);

    return {
      path: filePath,
      version: readVersion(db),
      tables,
      fks,
      indexes: indexesExplicit + indexesAuto,
      indexesExplicit,
      indexesAuto,
      triggers: one(
        `SELECT count(*) c FROM sqlite_master WHERE type='trigger' AND ${notOverlay} AND ${notOverlayTable}`,
        [...OWNED_OVERLAY_OBJECTS, ...OWNED_OVERLAY_TABLES]
      ),
      views: one(
        `SELECT count(*) c FROM sqlite_master WHERE type='view' AND ${notOverlay}`,
        OWNED_OVERLAY_OBJECTS
      ),
      integrity: db.pragma('integrity_check', { simple: true }),
      sqlObjects: sqlRows.length,
      sqlHash,
      // الخام قبل استبعاد طبقتنا: عند الإقلاع الكامل 964 = 959 + 5.
      rawSqlObjects: sqlRows.length + overlayPresent.length,
      ownedOverlay: { objects: overlayPresent, sqlObjects: overlayPresent.length },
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

module.exports = { readStatus, evaluate, OWNED_OVERLAY_OBJECTS, OWNED_OVERLAY_TABLES };
