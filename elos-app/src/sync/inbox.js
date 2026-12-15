'use strict';

/**
 * طبقة الوارد — §7 و§8 و§9 من المواصفة.
 *
 * ثلاث مسؤوليات، ولا رابعة:
 *   1. **منع التكرار الحقيقي**: `sync_inbox` صفّ لكل حدث طُبِّق. الـupsert
 *      يجعل تكرار *الصف* آمنًا، لكنه لا يحمي عملية غير idempotent (خصم رصيد،
 *      زيادة عدّاد) — والحدث الذي يصل مرتين كان سيُنفِّذها مرتين.
 *   2. **عدم فقدان فاشل**: `sync_inbox_errors` حجر صحي دائم بالحمولة نفسها،
 *      فالسؤال «لماذا لم يُطبَّق هذا الحدث؟» له جواب في القاعدة لا في سجل
 *      مؤقت، وإعادة المحاولة ممكنة بلا طلب جديد من الـhub.
 *   3. **المؤشر لا يسبق التطبيق**: التطبيق + صف الوارد + تقديم المؤشر في
 *      **معاملة واحدة**. ولو انفصلت، لكان انقطاع بينهما يعني حدثًا ضائعًا
 *      إلى الأبد أو حدثًا مُطبَّقًا مرتين.
 *
 * ولماذا الجداول تُنشأ وقت التشغيل لا في ملف الاسكيما: هذا المنتج **بلا آلية
 * ترحيل** (`buildFromDump` يتخطى البناء إن كان `version >= SCHEMA_VERSION`)،
 * فإضافة جدول إلى الـdump لا تصل إلى قاعدة قائمة. النمط القائم في
 * `touch.js` هو الحلّ: `CREATE TABLE IF NOT EXISTS` عند التشغيل، فالقاعدة
 * القديمة تُشفى والجديدة تبدأ سليمة.
 */

const { withTransaction } = require('../backend/tx');
const { applyChanges, withApplySession, currentBranchId } = require('./engine');
const registry = require('./registry');

const DDL = `
  CREATE TABLE IF NOT EXISTS sync_inbox (
    event_id       TEXT PRIMARY KEY,
    server_seq     INTEGER,
    transaction_id TEXT,
    tbl            TEXT,
    row_id         TEXT,
    op             TEXT,
    status         TEXT NOT NULL DEFAULT 'applied',
    note           TEXT,
    applied_at     TEXT NOT NULL DEFAULT (datetime('now','localtime'))
  );
  CREATE INDEX IF NOT EXISTS idx_sync_inbox_seq ON sync_inbox(server_seq);

  CREATE TABLE IF NOT EXISTS sync_inbox_errors (
    event_id       TEXT PRIMARY KEY,
    server_seq     INTEGER,
    transaction_id TEXT,
    tbl            TEXT,
    row_id         TEXT,
    op             TEXT,
    error          TEXT NOT NULL,
    payload        TEXT,
    attempts       INTEGER NOT NULL DEFAULT 1,
    first_seen_at  TEXT NOT NULL DEFAULT (datetime('now','localtime')),
    last_attempt_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
    resolved_at    TEXT,
    resolution     TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_sync_inbox_errors_open
    ON sync_inbox_errors(resolved_at, server_seq);

  CREATE TABLE IF NOT EXISTS sync_tombstones (
    tbl        TEXT NOT NULL,
    row_id     TEXT NOT NULL,
    branch_id  INTEGER,
    deleted_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
    server_seq INTEGER,
    event_id   TEXT,
    purged_at  TEXT,
    PRIMARY KEY (tbl, row_id)
  );
  CREATE INDEX IF NOT EXISTS idx_sync_tombstones_at ON sync_tombstones(deleted_at);
`;

function tableExists(db, name) {
  return !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name);
}

/** ينشئ جداول الوارد إن غابت — idempotent، ويُنادى في كل إقلاع */
function ensureInboxTables(db) {
  db.exec(DDL);
  return true;
}

/**
 * عمود المؤشر: موجود في الاسكيما، لكن قاعدة قديمة قد تسبقه. الإضافة
 * `ADD COLUMN` عملية غير مدمّرة ومسموحة في SQLite بلا إعادة بناء.
 */
function ensureCursorColumn(db) {
  try {
    const cols = db.prepare('PRAGMA table_info(sync_control)').all().map((c) => c.name);
    if (cols.length && !cols.includes('last_pulled_seq')) {
      db.exec('ALTER TABLE sync_control ADD COLUMN last_pulled_seq INTEGER NOT NULL DEFAULT 0');
    }
  } catch (_) { /* جدول sync_control غائب — لا مؤشر بعد */ }
}

/**
 * صفّ التحكّم: `applying = 1` هو ما يُسكِت triggers الصندوق طول التطبيق.
 * ولو غاب الصفّ لكان `UPDATE ... WHERE id = 1` بلا أثر ⇒ **حلقة مزامنة**:
 * كل صفّ وارد يُقيَّد في الصندوق ويُرفَع إلى الفرع الذي أرسله.
 *
 * القيمة الافتراضية `sync_enabled = 0` مقصودة: إنشاء الصفّ ليس تفعيلًا.
 */
function ensureControlRow(db) {
  try {
    db.prepare('INSERT OR IGNORE INTO sync_control (id, branch_id, sync_enabled, applying) VALUES (1, 1, 0, 0)').run();
  } catch (_) { /* جدول غائب — لا مزامنة بلا sync_control */ }
}

/** يجهّز الطبقة كاملة: جداول + عمود المؤشر + صفّ التحكّم */
function prepare(db) {
  ensureInboxTables(db);
  ensureCursorColumn(db);
  ensureControlRow(db);
  return true;
}

// ══════════════════════════════════════════════════════════════════
// المؤشر
// ══════════════════════════════════════════════════════════════════

function getCursor(db) {
  try {
    const r = db.prepare('SELECT last_pulled_seq FROM sync_control WHERE id = 1').get();
    return r && r.last_pulled_seq != null ? Number(r.last_pulled_seq) : 0;
  } catch (_) { return 0; }
}

/**
 * يقدّم المؤشر — **إلى الأمام فقط**.
 *
 * `WHERE last_pulled_seq < ?` ليس تحسينًا: صفّان متزامنان أو إعادة تشغيل
 * متأخرة يمكن أن تحمل مؤشرًا أقدم، وتراجع المؤشر يعني إعادة تطبيق ما طُبِّق.
 */
function advanceCursor(db, seq) {
  const n = Number(seq);
  if (!Number.isFinite(n) || n <= 0) return 0;
  try {
    return db.prepare(
      'UPDATE sync_control SET last_pulled_seq = ? WHERE id = 1 AND last_pulled_seq < ?'
    ).run(n, n).changes;
  } catch (_) { return 0; }
}

// ══════════════════════════════════════════════════════════════════
// الشواهد
// ══════════════════════════════════════════════════════════════════

function isTombstoned(db, tbl, rowId) {
  if (!tableExists(db, 'sync_tombstones')) return false;
  try {
    return !!db.prepare(
      'SELECT 1 FROM sync_tombstones WHERE tbl = ? AND row_id = ? AND purged_at IS NULL'
    ).get(tbl, String(rowId));
  } catch (_) { return false; }
}

function recordTombstone(db, e, branchId) {
  db.prepare(`
    INSERT INTO sync_tombstones (tbl, row_id, branch_id, server_seq, event_id, purged_at)
    VALUES (?, ?, ?, ?, ?, NULL)
    ON CONFLICT(tbl, row_id) DO UPDATE SET
      deleted_at = datetime('now','localtime'),
      server_seq = COALESCE(excluded.server_seq, sync_tombstones.server_seq),
      event_id   = COALESCE(excluded.event_id, sync_tombstones.event_id),
      purged_at  = NULL
  `).run(e.tbl, String(e.row_id), branchId == null ? null : Number(branchId),
    e.server_seq == null ? null : Number(e.server_seq), e.event_id || null);
}

/**
 * إعادة الشواهد إلى حالة «غير منقّاة» لصفّ عاد للوجود (فرع أعاد إنشاء سجل
 * بنفس المفتاح). بلا هذا، كل تحديث لاحق يُرفض كبعث بعد الموت.
 */
function clearTombstone(db, tbl, rowId) {
  try {
    return db.prepare('DELETE FROM sync_tombstones WHERE tbl = ? AND row_id = ?')
      .run(tbl, String(rowId)).changes;
  } catch (_) { return 0; }
}

/**
 * تقاعد الشواهد القديمة — **بوسم لا بحذف**.
 *
 * §9 تمنع حذف دليل الحذف قبل ضمان عدم الحاجة إليه. الوسم يُخرج الشاهد من
 * مسار القرار (فلا يمنع بعثًا جديدًا) ويُبقيه قابلًا للمراجعة. الحذف الفعلي
 * يحتاج قرارًا صريحًا (`hardPurge`) بعد نافذة أطول.
 *
 * @returns {{purged:number, remaining:number}}
 */
function retireTombstones(db, keepDays = 90) {
  ensureInboxTables(db);
  const days = Number(keepDays) > 0 ? Number(keepDays) : 90;
  const purged = db.prepare(`
    UPDATE sync_tombstones SET purged_at = datetime('now','localtime')
    WHERE purged_at IS NULL AND deleted_at < datetime('now','localtime', ?)
  `).run(`-${days} days`).changes;
  const remaining = db.prepare('SELECT COUNT(*) n FROM sync_tombstones WHERE purged_at IS NULL').get().n;
  return { purged, remaining };
}

/** حذف فعلي — لا يُنادى تلقائيًا، ويشترط أن يكون الشاهد متقاعدًا */
function hardPurgeTombstones(db, olderThanDays = 365) {
  ensureInboxTables(db);
  const days = Number(olderThanDays) > 0 ? Number(olderThanDays) : 365;
  return db.prepare(`
    DELETE FROM sync_tombstones
    WHERE purged_at IS NOT NULL AND purged_at < datetime('now','localtime', ?)
  `).run(`-${days} days`).changes;
}

// ══════════════════════════════════════════════════════════════════
// التحقق والحجر
// ══════════════════════════════════════════════════════════════════

function validateEvent(reg, e) {
  if (!e || typeof e !== 'object') return { ok: false, why: 'حدث غير صالح' };
  if (!e.event_id || typeof e.event_id !== 'string') return { ok: false, why: 'event_id مفقود' };
  if (typeof e.tbl !== 'string' || !/^[a-z_][a-z0-9_]*$/.test(e.tbl)) {
    return { ok: false, why: 'اسم جدول غير صالح' };
  }
  if (e.row_id == null || e.row_id === '') return { ok: false, why: 'row_id مفقود' };
  if (!['I', 'U', 'D'].includes(e.op)) return { ok: false, why: `عملية غير معروفة «${e.op}»` };

  const rec = reg.get(e.tbl);
  if (!rec) return { ok: false, why: 'جدول غير مصنَّف في سجل المزامنة' };
  if (!rec.sync) return { ok: false, why: `جدول غير مزامَن (${rec.cls})` };
  if (e.op !== 'D' && (!e.data || typeof e.data !== 'object')) {
    return { ok: false, why: 'بلا بيانات لعملية كتابة' };
  }
  return { ok: true, rec };
}

/** يكتب صفّ حجر — أو يزيد محاولة صفّ قائم، فلا يضيع أثر التكرار */
function quarantine(db, e, why) {
  const payload = (() => {
    try { return JSON.stringify(e); } catch (_) { return null; }
  })();
  const id = (e && e.event_id) || `بلا-معرّف:${Date.now()}:${Math.random().toString(36).slice(2, 8)}`;

  const updated = db.prepare(`
    UPDATE sync_inbox_errors
    SET attempts = attempts + 1, error = ?, last_attempt_at = datetime('now','localtime'),
        payload = COALESCE(?, payload)
    WHERE event_id = ? AND resolved_at IS NULL
  `).run(String(why), payload, String(id)).changes;

  if (updated) return { event_id: String(id), why, repeated: true };

  db.prepare(`
    INSERT INTO sync_inbox_errors (event_id, server_seq, transaction_id, tbl, row_id, op, error, payload)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    String(id),
    e && e.server_seq != null ? Number(e.server_seq) : null,
    (e && e.transaction_id) || null,
    (e && e.tbl) || null,
    e && e.row_id != null ? String(e.row_id) : null,
    (e && e.op) || null,
    String(why),
    payload
  );
  return { event_id: String(id), why, repeated: false };
}

function recordInbox(db, e, status, note) {
  db.prepare(`
    INSERT INTO sync_inbox (event_id, server_seq, transaction_id, tbl, row_id, op, status, note)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(event_id) DO NOTHING
  `).run(
    String(e.event_id),
    e.server_seq == null ? null : Number(e.server_seq),
    e.transaction_id || null,
    e.tbl || null,
    e.row_id == null ? null : String(e.row_id),
    e.op || null,
    status,
    note || null
  );
}

function seenInInbox(db, eventId) {
  return !!db.prepare('SELECT 1 FROM sync_inbox WHERE event_id = ?').get(String(eventId));
}

function openQuarantine(db, eventId) {
  return db.prepare(
    'SELECT * FROM sync_inbox_errors WHERE event_id = ? AND resolved_at IS NULL'
  ).get(String(eventId));
}

// ══════════════════════════════════════════════════════════════════
// التطبيق
// ══════════════════════════════════════════════════════════════════

function savepoint(db, name, fn) {
  db.exec(`SAVEPOINT ${name}`);
  try {
    const out = fn();
    db.exec(`RELEASE ${name}`);
    return out;
  } catch (err) {
    try { db.exec(`ROLLBACK TO ${name}`); db.exec(`RELEASE ${name}`); } catch (_) { /* تجاهل */ }
    throw err;
  }
}

/**
 * يطبّق دفعة واردة — الحدث، وصفّ الوارد، والمؤشر، في **معاملة واحدة**.
 *
 * لكل حدث `SAVEPOINT`: حدث فاسد لا يُسقِط إخوته، ولا يُترك نصف مطبَّق. وبعد
 * التراجع الجزئي يُكتب صفّ الحجر **داخل المعاملة الأم**، فإما أن يُثبَّت
 * الاثنان (التطبيق والحجر) أو لا شيء.
 *
 * والمؤشر يتقدّم بمقدار ما **عُولج فعلًا** — مطبَّقًا أو مكرَّرًا أو محجورًا.
 * الحدث المحجور لا يُجمّد الفرع: أثره محفوظ بحمولته، فيمكن إعادة المحاولة
 * لاحقًا بلا انتظار الـhub. أما حدث لم يُعالَج لسبب غير متوقع فيوقف الدفعة
 * عند نقطته ولا يتقدّم المؤشر فوقه.
 *
 * @param {object} db
 * @param {{events?:Array, cursor?:number}} batch
 * @returns {{applied:number, duplicates:number, quarantined:number, deleted:number,
 *            skipped:Array, cursor:number, errors:Array}}
 */
function applyBatch(db, batch = {}) {
  prepare(db);

  const events = Array.isArray(batch.events) ? batch.events : [];
  // إعادة المحاولة الصريحة تتجاوز فحص «محجور سابقًا» — وإلا لكان الحجر
  // سجنًا دائمًا: كل محاولة تُعيد الحجر بدل أن تُطبِّق.
  const retryMode = batch.retry === true;
  if (!events.length) {
    return { applied: 0, duplicates: 0, quarantined: 0, deleted: 0, skipped: [], cursor: getCursor(db), errors: [] };
  }

  const reg = registry.forDb(db);
  const myBranch = currentBranchId(db);

  return withApplySession(db, () => {
    let applied = 0;
    let duplicates = 0;
    let quarantined = 0;
    let deleted = 0;
    const skipped = [];
    const errors = [];
    let maxSeq = getCursor(db);

    for (let i = 0; i < events.length; i++) {
      const e = events[i];
      const seq = e && e.server_seq != null ? Number(e.server_seq) : null;

      // ① مكرَّر: سبق تطبيقه — لا يُطبَّق ثانية، ولا يُحجر
      if (e && e.event_id && seenInInbox(db, e.event_id)) {
        duplicates += 1;
        if (seq) maxSeq = Math.max(maxSeq, seq);
        continue;
      }

      // ② محجور سابقًا وما زال مفتوحًا: لا نعيد المحاولة تلقائيًا في كل سحب
      if (!retryMode && e && e.event_id && openQuarantine(db, e.event_id)) {
        const q = quarantine(db, e, 'محجور سابقًا — ينتظر إعادة محاولة صريحة');
        quarantined += 1;
        errors.push(q);
        if (seq) maxSeq = Math.max(maxSeq, seq);
        continue;
      }

      // ③ تحقق قبل أي كتابة
      const v = validateEvent(reg, e);
      if (!v.ok) {
        const q = quarantine(db, e, v.why);
        quarantined += 1;
        errors.push(q);
        skipped.push({ tbl: e && e.tbl, row_id: e && e.row_id, why: v.why });
        if (seq) maxSeq = Math.max(maxSeq, seq);
        continue;
      }

      try {
        // فرع الصف المالك يُقرأ **قبل** الحذف: بعده لا يوجد صفّ يُسأل
        let deletedBranch = null;
        if (e.op === 'D') {
          try {
            const cols = db.prepare(`PRAGMA table_info(${e.tbl})`).all().map((c) => c.name);
            const pk = (db.prepare(`PRAGMA table_info(${e.tbl})`).all().filter((c) => c.pk > 0)[0] || {}).name;
            if (cols.includes('branch_id') && pk) {
              const row = db.prepare(`SELECT branch_id FROM ${e.tbl} WHERE ${pk} = ?`).get(e.row_id);
              if (row && row.branch_id != null) deletedBranch = Number(row.branch_id);
            }
          } catch (_) { /* جدول بلا branch_id أو مفتاح غريب */ }
        }

        const out = savepoint(db, `ev${i}`, () => {
          // ④ لا بعث بعد الموت: صفّ له شاهد حذف لا يُعاد إنشاؤه بتحديث متأخر
          if (e.op !== 'D' && isTombstoned(db, e.tbl, e.row_id)) {
            recordInbox(db, e, 'skipped', 'شاهد حذف قائم — رُفض بعث متأخر');
            return { revived: false };
          }

          const res = applyChanges(db, [{
            tbl: e.tbl, row_id: e.row_id, op: e.op, data: e.data || null,
          }]);

          if (!res.applied && res.skipped.length) {
            // سبب الرفض من الحلقة نفسها (ملكية، تصنيف، سرّ، قيد UNIQUE…)
            const why = res.skipped[0].why || 'رُفض بلا سبب';
            const err = new Error(why);
            err.syncWhy = why;
            throw err;
          }

          if (e.op === 'D') recordTombstone(db, e, deletedBranch);
          else if (e.op !== 'D') clearTombstone(db, e.tbl, e.row_id);

          recordInbox(db, e, 'applied', null);
          return { revived: true, res };
        });

        if (out.revived) {
          applied += 1;
          if (e.op === 'D') deleted += 1;
        } else {
          skipped.push({ tbl: e.tbl, row_id: e.row_id, why: 'شاهد حذف قائم' });
        }
      } catch (err) {
        const why = err.syncWhy || err.message || 'فشل غير معروف';
        const q = quarantine(db, e, why);
        quarantined += 1;
        errors.push(q);
        skipped.push({ tbl: e.tbl, row_id: e.row_id, why });
      }

      if (seq) maxSeq = Math.max(maxSeq, seq);
    }

    const moved = advanceCursor(db, maxSeq);
    return {
      applied, duplicates, quarantined, deleted, skipped, errors,
      cursor: getCursor(db), cursorMoved: moved,
    };
  });
}

/**
 * إعادة محاولة حدث محجور — بحمولته المحفوظة، بلا طلب جديد من الـhub.
 *
 * تُنفَّذ كدفعة من حدث واحد، فتمرّ من **نفس** المسار: تحقق، ملكية، تنقية،
 * معاملة، مؤشر. وإذا نجحت يُعلَّم صفّ الحجر `resolved` ولا يُحذف — أثر
 * «كان فاشلًا ثم نجح» جزء من السجل.
 *
 * @returns {{ok:boolean, why?:string, result?:object}}
 */
function retryQuarantined(db, eventId) {
  prepare(db);
  const row = db.prepare('SELECT * FROM sync_inbox_errors WHERE event_id = ?').get(String(eventId));
  if (!row) return { ok: false, why: 'لا صفّ حجر بهذا المعرّف' };
  if (row.resolved_at) return { ok: false, why: 'الحدث مُعالَج بالفعل' };

  let payload;
  try { payload = JSON.parse(row.payload || 'null'); } catch (_) { payload = null; }
  if (!payload) return { ok: false, why: 'لا حمولة محفوظة — أعد السحب من الـhub' };

  // الحدث نفسه، والمؤشر لا يُحرَّك بإعادة المحاولة (هي ليست سحبًا)
  const saved = getCursor(db);
  const res = applyBatch(db, { events: [payload], retry: true });
  if (saved !== getCursor(db)) advanceCursor(db, saved); // حماية: لا تراجع

  const okNow = res.applied > 0 || res.duplicates > 0;
  if (okNow) {
    db.prepare(`
      UPDATE sync_inbox_errors
      SET resolved_at = datetime('now','localtime'), resolution = 'أُعيدت المحاولة ونجحت'
      WHERE event_id = ?
    `).run(String(eventId));
  } else {
    // العدّاد يزيد مرة واحدة لكل محاولة: `applyBatch` في وضع المحاولة
    // يكتب صفّ حجر محدَّثًا (يزيد مرة)، فلا نزيد هنا مرة ثانية.
    db.prepare(`
      UPDATE sync_inbox_errors
      SET last_attempt_at = datetime('now','localtime')
      WHERE event_id = ? AND resolved_at IS NULL
    `).run(String(eventId));
  }
  return { ok: okNow, result: res };
}

// ══════════════════════════════════════════════════════════════════
// القراءة والتشخيص
// ══════════════════════════════════════════════════════════════════

function stats(db) {
  if (!tableExists(db, 'sync_inbox')) {
    return { applied: 0, quarantined: 0, open: 0, tombstones: 0, cursor: 0 };
  }
  const one = (sql) => { try { return db.prepare(sql).get().n; } catch (_) { return 0; } };
  return {
    applied: one('SELECT COUNT(*) n FROM sync_inbox'),
    quarantined: one('SELECT COUNT(*) n FROM sync_inbox_errors'),
    open: one('SELECT COUNT(*) n FROM sync_inbox_errors WHERE resolved_at IS NULL'),
    tombstones: one('SELECT COUNT(*) n FROM sync_tombstones WHERE purged_at IS NULL'),
    cursor: getCursor(db),
  };
}

function openErrors(db, limit = 100) {
  if (!tableExists(db, 'sync_inbox_errors')) return [];
  return db.prepare(`
    SELECT event_id, server_seq, tbl, row_id, op, error, attempts, first_seen_at, last_attempt_at
    FROM sync_inbox_errors WHERE resolved_at IS NULL
    ORDER BY first_seen_at LIMIT ?
  `).all(limit);
}

/**
 * تنظيف صفوف الوارد القديمة.
 *
 * آمن لأن المؤشر يمنع إعادة تسليم ما سبق، ولأن التطبيق upsert: لو وصل حدث
 * أقدم من نافذة الاحتفاظ مرة أخرى لكان تكراره بلا أثر. ولا يُمسّ صفّ حجر
 * مفتوح أبدًا.
 */
function pruneInbox(db, keepDays = 30) {
  prepare(db);
  const days = Number(keepDays) > 0 ? Number(keepDays) : 30;
  const inbox = db.prepare(
    "DELETE FROM sync_inbox WHERE applied_at < datetime('now','localtime', ?)"
  ).run(`-${days} days`).changes;
  const resolved = db.prepare(`
    DELETE FROM sync_inbox_errors
    WHERE resolved_at IS NOT NULL AND resolved_at < datetime('now','localtime', ?)
  `).run(`-${days} days`).changes;
  return { inbox, resolved };
}

module.exports = {
  ensureInboxTables, ensureCursorColumn, ensureControlRow, prepare,
  getCursor, advanceCursor,
  applyBatch, retryQuarantined, quarantine,
  isTombstoned, recordTombstone, clearTombstone, retireTombstones, hardPurgeTombstones,
  stats, openErrors, pruneInbox, validateEvent,
};
