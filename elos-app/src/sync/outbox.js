'use strict';

/**
 * triggers صندوق الصادر — تُنشأ من السجل، لا من قائمة مكتوبة بيد.
 *
 * ٢٣٧ trigger في ملف الاسكيما تغطي ٧٩ جدولًا. وأربعة جداول صُنِّفت «تُزامَن»
 * ولم يكن لها trigger واحد: `invoice_notes` · `purchase_orders` ·
 * `purchase_order_items` · `device_skus`. النتيجة أن الكتابة عليها لا تصل
 * إلى فرع آخر **أبدًا**، بلا خطأ ولا إشعار — عطل صامت بالتعريف.
 *
 * الحل ليس إضافة ١٢ trigger إلى ملف الاسكيما: قواعد قائمة بُنيت قبل اليوم
 * لن تراها، ولا آلية ترحيل في هذا المنتج تُعيد بناء الجداول. فالمسار هو نمط
 * `touch.js` نفسه: `CREATE TRIGGER IF NOT EXISTS` عند التشغيل، فالقاعدة
 * القديمة تُشفى والقاعدة الجديدة تبدأ سليمة، والاثنتان تمرّان من نفس الكود.
 *
 * والقاعدة التي يفرضها الملف: **لا trigger لجدول غير مصنَّف «يُزامَن»**،
 * ولا جدول مزامَن بلا trigger. الفحص في `tests/sync-registry.test.js`.
 */

const { withTransaction } = require('../backend/tx');
const registry = require('./registry');

const PREFIX = 'trg_outbox_';
const GATE = '(SELECT applying = 0 AND sync_enabled = 1 FROM sync_control WHERE id = 1)';

/**
 * SQL الـtrigger لجدول واحد.
 *
 * مفتاح الصف هو المفتاح الأساسي الفعلي لا `id`: `invoice_notes` مفتاحها
 * `invoice_number` نصّي، و`device_skus` مفتاحها `sku_key`. و`row_id` في
 * الصندوق معرَّف `INTEGER`، وSQLite يخزّن فيه النصّ كما هو (الأفضلية
 * INTEGER لا تُحوّل نصًّا غير رقمي) — فيصل النصّ إلى `applyRemote` سليمًا
 * ويُطابَق بـ`WHERE invoice_number = ?`.
 *
 * @returns {string|null} `null` = الجدول لا يصلح للمزامنة (بلا مفتاح واحد)
 */
function triggerSql(table, pk, op) {
  if (!pk) return null;
  const evt = op === 'I' ? 'INSERT' : op === 'U' ? 'UPDATE' : 'DELETE';
  const ref = op === 'D' ? 'OLD' : 'NEW';
  const name = `${PREFIX}${op.toLowerCase()}_${table}`;
  return `CREATE TRIGGER IF NOT EXISTS ${name} AFTER ${evt} ON ${table}
    WHEN ${GATE}
    BEGIN
      INSERT INTO sync_outbox (tbl, row_id, op)
      VALUES ('${table}', ${ref}.${pk}, '${op}')
      ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
      DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                    rev = sync_outbox.rev + 1;
    END;`;
}

/** أسماء triggers الصندوق الموجودة الآن */
function existingTriggers(db) {
  return new Set(
    db.prepare("SELECT name FROM sqlite_master WHERE type = 'trigger' AND name LIKE ?")
      .all(`${PREFIX}%`).map((r) => r.name)
  );
}

/**
 * يُنشئ ما ينقص من triggers الصندوق لكل جدول مصنَّف «يُزامَن».
 *
 * idempotent: الموجود لا يُعاد، فالتشغيل في كل إقلاع مجاني.
 *
 * @returns {{created:number, skipped:number, missingPk:string[]}}
 */
function ensureOutbox(db) {
  // فهرس sent_at: pruneSent وcollectPending يمسحان صندوقًا ينمو أبدًا
  // بدونه. runtime ensure يشفي القواعد القائمة (الاسكيما وحدها لا).
  try {
    db.exec('CREATE INDEX IF NOT EXISTS idx_sync_outbox_sent ON sync_outbox(sent_at) WHERE sent_at IS NOT NULL');
  } catch (_e) { /* جدول غائب في قاعدة ناقصة — الحارس لا يمنع الإقلاع */ }
  const map = registry.forDb(db);
  const have = existingTriggers(db);

  const pending = [];
  const missingPk = [];

  for (const rec of map.values()) {
    if (!rec.sync) continue;
    if (!rec.pk) { missingPk.push(rec.table); continue; }
    for (const op of ['I', 'U', 'D']) {
      if (have.has(`${PREFIX}${op.toLowerCase()}_${rec.table}`)) continue;
      const sql = triggerSql(rec.table, rec.pk, op);
      if (sql) pending.push(sql);
    }
  }

  if (!pending.length) return { created: 0, skipped: have.size, missingPk };

  const run = () => {
    let n = 0;
    for (const sql of pending) { db.exec(sql); n++; }
    return n;
  };
  const created = db.inTransaction ? run() : withTransaction(db, run);

  return { created, skipped: have.size, missingPk };
}

/**
 * يسقط كل triggers الصندوق — للاختبار وحده.
 *
 * ممنوع في الإنتاج: إسقاطها يوقف الرفع بلا أي إشارة، وهو أسوأ من تعطيل
 * المزامنة لأنه يبدو كأنه يعمل.
 */
function dropOutboxTriggers(db) {
  const names = [...existingTriggers(db)];
  for (const n of names) db.exec(`DROP TRIGGER IF EXISTS "${n}"`);
  return names.length;
}

module.exports = { PREFIX, triggerSql, ensureOutbox, dropOutboxTriggers, existingTriggers };
