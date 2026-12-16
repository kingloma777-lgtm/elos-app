'use strict';

/**
 * النصف المحلي من المزامنة بين الفروع — منقول من `elos-full/db/sync-engine.js`.
 *
 * نصفان مستقلان تمامًا عن وسيلة النقل، ليعمل كلٌّ منهما بلا أي سيرفر:
 *   · **المُرسِل**: صندوق الصادر ← دفعة جاهزة للرفع.
 *   · **المُطبِّق**: دفعة قادمة من فرع آخر ← تُكتب محليًا.
 *
 * المعمارية: «ملكية بالفرع + نسخ مقسّم» — كل صف له فرع مالك واحد يكتب فيه،
 * والباقي يأخذون نسخة قراءة فقط.
 */

/** أقصى عدد صفوف في الدفعة الواحدة — يمنع رفعة عملاقة بعد أوفلاين طويل */
const DEFAULT_BATCH = 500;

const { claimIdBlocks, idBelongsToBranch, BRANCH_OWNED_TABLES } = require('./id-ranges');
const { deleteWithTombstones } = require('../backend/cloud-tombstones');
const { PULL_TOUCH_TABLES } = require('./touch');
const { withTransaction } = require('../backend/tx');
const registry = require('./registry');

const PULL_TOUCH_SET = new Set(PULL_TOUCH_TABLES);

function currentBranchId(db) {
  try {
    const r = db.prepare('SELECT branch_id FROM sync_control WHERE id = 1').get();
    return (r && r.branch_id) || 1;
  } catch (_) { return 1; }
}

/**
 * 🩹 «صاحب الفرع هو المرجع» — علاج تصادم مخازن الفرع المزدوجة.
 *
 * الحادثة (test moamen، أغسطس 2026): الرئيسي يعمل «سقالة» مخازن للفرع
 * الجديد عند إنشائه، والفرع يعمل مخازنه الحقيقية عند الربط — طرفان ينشئان
 * نفس المخازن كلٌّ بأرقامه. لو اختلفت الأرقام، مخزن الفرع الوارد يُرفض
 * بصمت بقيد `UNIQUE(branch_id, name)`، والبضاعة الواردة تشير إلى مخزن غير
 * موجود ⇒ «المخازن فاضية» رغم أن البضاعة وصلت فعلًا.
 *
 * القاعدة: الوارد مخزن **فرع آخر** (صاحبه هو من أرسله) والمتصادم المحلي
 * صف لنفس الفرع بمفتاح مختلف = سقالة ⇒ تُشال ويُطبَّق الوارد. وعلى جهاز
 * الصاحب نفسه (`incBranch === myBranchId`) لا علاج — نسخته هي الأصل.
 */
function healScaffoldWarehouse(db, c, myBranchId, retry) {
  try {
    const incBranch = Number(c.data && c.data.branch_id);
    const name = c.data && c.data.name;
    if (!name || !Number.isFinite(incBranch) || incBranch === Number(myBranchId)) return false;
    const rival = db.prepare(
      'SELECT id FROM warehouses WHERE branch_id = ? AND name = ? AND id <> ?'
    ).get(incBranch, name, c.row_id);
    if (!rival) return false;
    // السقالة رُفعت للسحابة باسم الفرع — بلا شاهد يبقى مخزن مكرّر على الموبايل
    deleteWithTombstones(db, 'warehouses', 'id = ?', rival.id);
    retry();
    return true;
  } catch (_) { return false; }
}

/** اسم عمود المفتاح الأساسي — ليس دائمًا `id` */
const _pkCache = new Map();
const _colsCache = new Map();

/** أعمدة الجدول — تُقرأ مرة واحدة لكل جدول */
function columnsOf(db, tbl) {
  if (_colsCache.has(tbl)) return _colsCache.get(tbl);
  let cols = [];
  try { cols = db.prepare(`PRAGMA table_info(${tbl})`).all().map((c) => c.name); } catch (_) { /* جدول غير موجود */ }
  _colsCache.set(tbl, cols);
  return cols;
}

function primaryKeyOf(db, tbl) {
  if (_pkCache.has(tbl)) return _pkCache.get(tbl);
  const info = db.prepare(`PRAGMA table_info(${tbl})`).all();
  const pks = info.filter((c) => c.pk > 0);
  const pk = pks.length === 1 ? pks[0].name : null;
  _pkCache.set(tbl, pk);
  return pk;
}

/** للاختبارات: تُفرِّغ ذاكرة الأعمدة بين قواعد مختلفة */
function forgetSchemaCaches() {
  _pkCache.clear();
  _colsCache.clear();
}

// ══════════════════════════════════════════════════════════════════
// المُرسِل
// ══════════════════════════════════════════════════════════════════

/**
 * يجمع دفعة من صندوق الصادر ويقرأ حالة كل صف **الآن**.
 *
 * الصندوق يخزّن (جدول، مفتاح، عملية) فقط — والقراءة وقت الإرسال تعني أن
 * الصف الذي عُدِّل عشر مرات يُرسَل مرة واحدة بآخر حالة. ونعتمد أيضًا على
 * الفهرس الفريد الجزئي (قيد معلّق واحد لكل صف)، لكن نعمل `GROUP BY` كطبقة
 * أمان لو كان الفهرس غير موجود في قاعدة قديمة.
 *
 * حالة خاصة: صف أُضيف ثم حُذف قبل المزامنة ⇒ يُرسَل كـ`D` فقط.
 *
 * @returns {{branchId:number, changes:Array, marks:Array<{seq:number, rev:number}>}}
 */
/**
 * معرّف الحدث — **مشتق، لا مخزَّن**.
 *
 * §3 تطلب `event_id` ثابتًا عند إعادة الإرسال. والاشتقاق من
 * `(branch, tbl, row_id, rev)` يعطي ذلك بالضبط: `rev` لا يتغيّر إلا بتغيير
 * جديد على الصف، فإعادة إرسال نفس الحالة تعطي نفس المعرّف حرفًا بحرف،
 * والتعديل يعطي معرّفًا جديدًا. ولا يحتاج عمودًا ولا ترحيلًا — والمنتج لا
 * يملك آلية ترحيل أصلًا.
 */
function eventIdOf(branchId, tbl, rowId, rev) {
  return `${branchId}:${tbl}:${rowId}:${Number(rev) || 0}`;
}

function collectPending(db, limit = DEFAULT_BATCH) {
  limit = Number(limit);
  if (!Number.isInteger(limit) || limit < 1) limit = DEFAULT_BATCH;
  limit = Math.min(limit, 5000);
  const entries = db.prepare(`
    SELECT tbl, row_id, MAX(seq) AS seq, MAX(rev) AS rev,
           CASE WHEN SUM(CASE WHEN op = 'D' THEN 1 ELSE 0 END) > 0 THEN 'D' ELSE 'U' END AS op
    FROM sync_outbox
    WHERE sent_at IS NULL
    GROUP BY tbl, row_id
    ORDER BY MAX(seq)
    LIMIT ?
  `).all(limit);

  const changes = [];
  const dropped = [];
  const reg = registry.forDb(db);
  const myBranch = currentBranchId(db);

  for (const e of entries) {
    // §4: ما لم يُصنَّف «يُزامَن» لا يُرفَع — ولا يبقى معلّقًا للأبد في الصندوق
    const rec = reg.get(e.tbl);
    if (rec && !rec.sync) { dropped.push({ seq: e.seq, rev: e.rev, tbl: e.tbl, why: `غير مزامَن (${rec.cls})` }); continue; }

    if (e.op === 'D') {
      changes.push({ tbl: e.tbl, row_id: e.row_id, op: 'D', data: null, event_id: eventIdOf(myBranch, e.tbl, e.row_id, e.rev) });
      continue;
    }
    const pk = primaryKeyOf(db, e.tbl);
    if (!pk) continue;                       // جدول بمفتاح مركّب — غير متزامن
    let row = null;
    try {
      row = db.prepare(`SELECT * FROM ${e.tbl} WHERE ${pk} = ?`).get(e.row_id);
    } catch (_) { continue; }                // الجدول اختفى
    if (!row) {
      // حُذف بين التسجيل والإرسال ⇒ tombstone
      changes.push({ tbl: e.tbl, row_id: e.row_id, op: 'D', data: null, event_id: eventIdOf(myBranch, e.tbl, e.row_id, e.rev) });
    } else {
      // §16: السرّ لا يخرج. `settings` لها triggers، وتوكن ربط الموبايل
      // يُخزَّن فيها — بلا هذا السطر يصل التوكن إلى الـhub ثم إلى كل فرع.
      const red = registry.redactRow(e.tbl, row);
      if (red.row === null) { dropped.push({ seq: e.seq, rev: e.rev, tbl: e.tbl, why: 'سرّ (§16)' }); continue; }
      changes.push({ tbl: e.tbl, row_id: e.row_id, op: 'U', data: red.row, event_id: eventIdOf(myBranch, e.tbl, e.row_id, e.rev) });
    }
  }

  return {
    branchId: myBranch,
    changes,
    dropped,
    marks: entries
      .filter((e) => !dropped.some((d) => d.seq === e.seq))
      .map((e) => ({ seq: e.seq, rev: e.rev })),
  };
}

/**
 * يُغلق القيود التي قرّر المُرسِل عدم إرسالها (جدول محلي/سرّ) بلا شبكة.
 *
 * لا تُحذف من الصندوق مباشرة: نفس مسار `markSent` وبنفس تحقّق `rev`، وإلا
 * كان «الإسقاط» بابًا خلفيًا يعلّم تعديلًا لم يُقرأ. والفرق الوحيد أن السبب
 * يُسجَّل — فسؤال «لماذا لم يُرسَل هذا الصف؟» له جواب في القاعدة.
 */
function markDropped(db, dropped) {
  if (!dropped || !dropped.length) return 0;
  const stmt = db.prepare(`
    UPDATE sync_outbox SET sent_at = datetime('now','localtime')
    WHERE seq = ? AND rev = ? AND sent_at IS NULL
  `);
  return withTransaction(db, () => {
    let n = 0;
    for (const m of dropped) n += stmt.run(m.seq, m.rev).changes;
    return n;
  });
}

/**
 * يعلّم القيود أنها أُرسلت.
 *
 * 🔴 **يتحقق من `rev` لا من `seq` وحده.** الفهرس الفريد الجزئي يجعل أي تغيير
 *    جديد على نفس الصف **يدوس على نفس القيد المعلّق** (نفس الـseq). فلو عدّل
 *    الكاشير فاتورة بعد جمع الدفعة وقبل تعليمها، كان التعليم بالـseq يعلّم
 *    التعديل الجديد أيضًا و**يضيع للأبد** بلا أن يلاحظ أحد. الـtrigger يزيد
 *    `rev` عند كل تغيير، فالتعليم يمضي **فقط** لو كان `rev` كما هو.
 */
function markSent(db, marks) {
  if (!marks || !marks.length) return 0;
  const stmt = db.prepare(`
    UPDATE sync_outbox SET sent_at = datetime('now','localtime')
    WHERE seq = ? AND rev = ? AND sent_at IS NULL
  `);
  return withTransaction(db, () => {
    let n = 0;
    for (const m of marks) {
      const seq = typeof m === 'object' ? m.seq : m;
      const rev = typeof m === 'object' ? m.rev : 0;
      n += stmt.run(seq, rev).changes;
    }
    return n;
  });
}

/** تنظيف القيود المرسلة (بعد أن يؤكّد الـhub) */
function pruneSent(db, keepDays = 7) {
  return db.prepare(
    'DELETE FROM sync_outbox WHERE sent_at IS NOT NULL AND sent_at < datetime(\'now\', ?)'
  ).run(`-${Number(keepDays) || 7} days`).changes;
}

// ══════════════════════════════════════════════════════════════════
// المُطبِّق
// ══════════════════════════════════════════════════════════════════

/**
 * يطبّق دفعة تغييرات قادمة من فرع آخر.
 *
 * ثلاثة أمور ضرورية وكلها هنا:
 *  1. **`applying = 1`** طول التطبيق: يوقف triggers الصندوق (وإلا عاد
 *     التغيير يُرسَل إلى الفرع الذي أرسله = حلقة) ويوقف حارس الملكية (وإلا
 *     لم يستطع الفرع كتابة صفوف الفروع الأخرى أصلًا).
 *  2. **`foreign_keys = OFF`**: الدفعة قد تصل بترتيب يخالف الاعتماديات (بيعة
 *     قبل جهازها). المصدر يضمن التكامل أصلًا، والقفل هنا يمنع رفض صفوف سليمة.
 *  3. **upsert بالمفتاح**: آمن للتكرار — نفس الدفعة مرتين تعطي نفس النتيجة.
 *     هذا ما يجعل إعادة المحاولة بعد انقطاع آمنة.
 *
 * @returns {{applied:number, deleted:number, skipped:Array}}
 */
function applyRemote(db, changes, opts = {}) {
  if (!Array.isArray(changes) || !changes.length) {
    return { applied: 0, deleted: 0, skipped: [] };
  }
  if (changes.length > 5000) {
    return { applied: 0, deleted: 0, skipped: [{ why: 'دفعة مزامنة أكبر من الحد المسموح' }] };
  }
  return withApplySession(db, () => applyChanges(db, changes, opts));
}

/**
 * جلسة التطبيق: `foreign_keys = OFF` و`applying = 1`، ثم **معاملة واحدة**
 * يملكها المستدعي.
 *
 * لماذا فُصلت عن الحلقة: طبقة الـinbox تحتاج أن تُطبِّق الحدث وتُسجّل
 * `sync_inbox` وتُقدّم المؤشر **في معاملة واحدة**. ولو نادت `applyRemote`
 * لفتح كل حدث معاملته الخاصة، لكان المؤشر يُقدَّم في معاملة ثانية — وهو
 * بالضبط ما تمنعه §8.5.
 *
 * و`foreign_keys` تُضبط **قبل** `BEGIN` لأن SQLite يتجاهل تغييرها داخل
 * معاملة مفتوحة بصمت (سلوك موثَّق، ومُقاس في هذا المشروع).
 */
function withApplySession(db, fn) {
  const fkWasOn = db.pragma('foreign_keys', { simple: true });
  db.pragma('foreign_keys = OFF');
  db.prepare('UPDATE sync_control SET applying = 1 WHERE id = 1').run();
  try {
    return withTransaction(db, fn);
  } finally {
    db.prepare('UPDATE sync_control SET applying = 0 WHERE id = 1').run();
    db.pragma(`foreign_keys = ${fkWasOn ? 'ON' : 'OFF'}`);
  }
}

/**
 * الحلقة نفسها: **بلا معاملة وبلا pragma** — المستدعي يملك الجلسة.
 * كل ما تفعله: تصنيف، تنقية، حارس ملكية، upsert.
 */
function applyChanges(db, changes, opts = {}) {
  const senderBranch = Number(opts && opts.senderBranch) || 0;
  const skipped = [];
  const touched = new Set();
  const statementCache = new Map();

  const cachedStatement = (key, sql) => {
    let stmt = statementCache.get(key);
    if (!stmt) {
      stmt = db.prepare(sql);
      statementCache.set(key, stmt);
    }
    return stmt;
  };
  let applied = 0;
  let deleted = 0;

  // 🌿 صف وارد في جدول من PULL_TOUCH_TABLES ⇒ صف `sync_touch`، لتلتقطه دالة
  //    الرفع حتى لو كان تاريخه أقدم من آخر رفع. أي فشل هنا لا يوقف السحب.
  let hasSyncTouch = null;
  const recordPullTouch = (c) => {
    if (!PULL_TOUCH_SET.has(c.tbl)) return;
    try {
      if (hasSyncTouch === null) {
        hasSyncTouch = !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'sync_touch'").get();
      }
      if (!hasSyncTouch) return;
      cachedStatement(
        'pull-touch',
        "INSERT INTO sync_touch (table_name, local_id, op, branch_id) VALUES (?, ?, 'U', ?)"
      ).run(c.tbl, c.row_id, c.data.branch_id == null ? null : c.data.branch_id);
    } catch (_) { /* قاعدة قديمة/صف غريب — السحب يكمل */ }
  };

  const myBranchId = currentBranchId(db);

  // §4 + §8.6: لا يُطبَّق إلا ما صُنِّف «يُزامَن». القاعدة ليست «الجدول موجود»
  // بل «الجدول مصنَّف» — ودفعة تحمل جدولًا محليًا أو حسّاسًا (`users` بكلمة
  // سره، `audit_log`، `sync_outbox`) تُرفض وتُعلَن، لا تُكتب بصمت.
  const reg = registry.forDb(db);

  {
      for (const c of changes) {
        if (!c || !c.tbl || c.row_id == null) { skipped.push({ c, why: 'ناقص' }); continue; }
        if (!/^[a-z_][a-z0-9_]*$/.test(c.tbl)) { skipped.push({ c, why: 'اسم جدول غير صالح' }); continue; }

        const pk = primaryKeyOf(db, c.tbl);
        if (!pk) { skipped.push({ tbl: c.tbl, why: 'جدول غير موجود/مفتاح مركّب' }); continue; }

        // §4: تصنيف الجدول يحكم قبل أي كتابة
        const rec = reg.get(c.tbl);
        if (!rec) { skipped.push({ tbl: c.tbl, why: 'جدول غير مصنَّف في سجل المزامنة' }); continue; }
        if (!rec.sync) {
          skipped.push({ tbl: c.tbl, why: `جدول غير مزامَن (${rec.cls}) — رُفض` });
          continue;
        }

        // Audit-D78: سياسة التعارض تُفرض لا تُوثَّق فقط. HQ/tenant_shared
        // لا يكتبها إلا الرئيسي إن عُرف المرسل؛ وبلا مرسل معروف تُرفض
        // كتابة/حذف صفوفنا وصف الرئيسي (انظر حذف أدناه).
        const hqRow = (() => {
          try { return db.prepare('SELECT id FROM branches WHERE is_hq = 1 ORDER BY id LIMIT 1').get(); }
          catch (_e) { return null; }
        })();
        const hqBranch = hqRow ? Number(hqRow.id) : 1;
        const senderIsHq = senderBranch > 0 && senderBranch === hqBranch;
        if ((rec.conflict === 'hq_only' || rec.cls === 'tenant_shared') && senderBranch > 0 && !senderIsHq) {
          skipped.push({ tbl: c.tbl, row_id: c.row_id, why: 'جدول إدارة مركزية: الكتابة للرئيسي فقط' });
          continue;
        }
        // مفتاح البيانات لازم يطابق row_id وإلا دهس صف ضحية بمفتاح آخر.
        if (c.op !== 'D' && c.data && typeof c.data === 'object'
            && c.data[pk] != null && String(c.data[pk]) !== String(c.row_id)) {
          skipped.push({ tbl: c.tbl, row_id: c.row_id, why: 'مفتاح البيانات لا يطابق row_id — رُفض' });
          continue;
        }
        // فرع مالك: المرسل المعروف لا يرسل إلا صفوف فرعه؛ وبلا مرسل لا
        // نقبل صفًا جديدًا/محدّثًا يدّعي ملكية فرعنا (انتحال ملكية).
        {
          const cols0 = columnsOf(db, c.tbl);
          if (c.op !== 'D' && rec.cls === 'branch_owned' && cols0.includes('branch_id')
              && c.data && c.data.branch_id != null) {
            const incB = Number(c.data.branch_id);
            if (senderBranch > 0 && incB !== senderBranch) {
              skipped.push({ tbl: c.tbl, row_id: c.row_id, why: 'صف فرع آخر من مرسل لا يملكه — رُفض' });
              continue;
            }
            if (senderBranch === 0 && incB === Number(myBranchId)) {
              const exists0 = db.prepare(`SELECT branch_id FROM ${c.tbl} WHERE ${pk} = ?`).get(c.row_id);
              if (!exists0 || Number(exists0.branch_id) !== incB) {
                skipped.push({ tbl: c.tbl, row_id: c.row_id, why: 'صف يدّعي ملكية فرعنا من مرسل غير معروف — رُفض' });
                continue;
              }
              // تحديث صفنا القائم بلا مرسل معروف = دهس محلي؛ يُرفض أيضًا
              skipped.push({ tbl: c.tbl, row_id: c.row_id, why: 'تحديث صف فرعنا من مرسل غير معروف — رُفض' });
              continue;
            }
          }
        }

        // §16: الأسرار تُنقّى في الاتجاهين. ما لا يُرسَل لا يُقبل: وإلا زرع
        // فرعٌ `password_hash` في فرع آخر بمجرد إرساله. وصفّ إعداد حسّاس
        // يُلغى كاملًا (null) بدل أن يُكتب منقوصًا.
        let data = c.data;
        if (c.op !== 'D') {
          const red = registry.redactRow(c.tbl, data);
          if (red.row === null) {
            skipped.push({ tbl: c.tbl, row_id: c.row_id, why: 'صف حسّاس مرفوض بالنقل (§16)' });
            continue;
          }
          data = red.row;
        }

        // صفّ جديد في جدول فيه عمود محجوب `NOT NULL` (`users.password_hash`):
        // يُنشأ بقيمة مستحيلة لا بتجزئة قابلة للاستخدام. والصفّ الموجود لا
        // يُمسّ — لا يُدهس تجزئة محلية بتحديث وارد.
        const sentinel = registry.SENTINEL_COLUMNS[c.tbl];
        if (sentinel && c.op !== 'D') {
          const exists = cachedStatement(`exists:${c.tbl}`, `SELECT 1 FROM ${c.tbl} WHERE ${pk} = ?`).get(c.row_id);
          if (!exists) data = { ...data, ...sentinel };
        }

        if (c.op === 'D') {
          // Audit-D78: الحذف الوارد لا يمس صف فرعنا ولا صف الرئيسي ولا
          // جداول الإدارة من غير الرئيسي؛ والمرسل المعروف يحذف صفوفه فقط.
          const colsD = columnsOf(db, c.tbl);
          let localBranch = null; let existsD = false;
          try {
            const rowD = colsD.includes('branch_id')
              ? db.prepare(`SELECT branch_id FROM ${c.tbl} WHERE ${pk} = ?`).get(c.row_id)
              : db.prepare(`SELECT 1 AS x FROM ${c.tbl} WHERE ${pk} = ?`).get(c.row_id);
            existsD = !!rowD;
            if (rowD && rowD.branch_id != null) localBranch = Number(rowD.branch_id);
          } catch (_e) { /* يمر للحذف ويفشل هناك معلنًا */ }
          const isHqTable = rec.conflict === 'hq_only' || rec.cls === 'tenant_shared';
          if (existsD && (
            (localBranch !== null && localBranch === Number(myBranchId) && !senderIsHq)
            || (c.tbl === 'branches' && Number(c.row_id) === hqBranch && !senderIsHq)
            || (isHqTable && senderBranch > 0 && !senderIsHq)
            || (isHqTable && senderBranch === 0 && c.tbl === 'branches')
            || (senderBranch > 0 && localBranch !== null && localBranch !== senderBranch && !senderIsHq)
          )) {
            skipped.push({ tbl: c.tbl, row_id: c.row_id, why: 'حذف وارد لصف لا يملكه المرسل — رُفض' });
            continue;
          }
          try {
            deleted += cachedStatement(
              `delete:${c.tbl}`,
              `DELETE FROM ${c.tbl} WHERE ${pk} = ?`
            ).run(c.row_id).changes;
          } catch (e) { skipped.push({ tbl: c.tbl, row_id: c.row_id, why: e.message }); }
          continue;
        }
        touched.add(c.tbl);

        if (!data || typeof data !== 'object') { skipped.push({ c, why: 'بلا بيانات' }); continue; }

        // 🛡️ حارس التصادم: الصف الوارد **لا يغيّر ملكية سجل موجود**. الفحص
        //    على **الملكية** (`branch_id`) لا على المفتاح، ليبقى عاملًا حتى
        //    بعد انحراف المفاتيح (SYNC-012): داخل المحل الواحد لا مسار شرعيًا
        //    ينقل صفًّا من فرع لفرع — نفس المفتاح بفرعين مختلفين معناه
        //    **صفّان مختلفان تصادما**، لا تحديث. نرفضه ونعلنه بدل أن نضيّع
        //    سجلًا في صمت.
        const tblCols = columnsOf(db, c.tbl);
        if (tblCols.includes('branch_id')) {
          const localRow = cachedStatement(
            `guard-branch:${c.tbl}`,
            `SELECT branch_id FROM ${c.tbl} WHERE ${pk} = ?`
          ).get(c.row_id);
          const incomingBranch = data.branch_id;
          if (localRow && localRow.branch_id != null && incomingBranch != null &&
              Number(incomingBranch) !== Number(localRow.branch_id)) {
            skipped.push({
              tbl: c.tbl,
              row_id: c.row_id,
              why: `تصادم مفاتيح: المفتاح ده محجوز محلياً لسجل يخص فرع ${localRow.branch_id} ` +
                   `والوارد يخص فرع ${incomingBranch} — رُفض حفاظاً على السجل الموجود`,
            });
            continue;
          }
        } else if (idBelongsToBranch(db, c.row_id, myBranchId)) {
          // جدول بلا `branch_id` — نرجع لقاعدة الكتلة
          const mine = cachedStatement(
            `guard-exists:${c.tbl}`,
            `SELECT 1 FROM ${c.tbl} WHERE ${pk} = ?`
          ).get(c.row_id);
          if (mine) {
            skipped.push({
              tbl: c.tbl,
              row_id: c.row_id,
              why: 'تصادم مفاتيح: الصف الوارد بمفتاح داخل كتلة هذا الجهاز — رُفض حفاظاً على السجل المحلي',
            });
            continue;
          }
        }

        // نأخذ الأعمدة الموجودة عندنا فقط — الفرع الآخر قد يكون على نسخة أحدث
        // فيها أعمدة زائدة، وهذا لا يمنع تطبيق الباقي.
        const use = tblCols.filter((k) => Object.prototype.hasOwnProperty.call(data, k));
        if (!use.length) { skipped.push({ tbl: c.tbl, why: 'لا أعمدة مشتركة' }); continue; }

        const ph = use.map(() => '?').join(',');
        const upd = use.filter((k) => k !== pk).map((k) => `${k} = excluded.${k}`).join(', ');
        const sql = `INSERT INTO ${c.tbl} (${use.join(',')}) VALUES (${ph})` +
          (upd ? ` ON CONFLICT(${pk}) DO UPDATE SET ${upd}` : ' ON CONFLICT DO NOTHING');
        const stmt = cachedStatement(`upsert:${c.tbl}:${use.join(',')}`, sql);
        const args = use.map((k) => data[k]);
        try {
          stmt.run(...args);
          applied++;
          recordPullTouch(c);
        } catch (e) {
          // 🩹 مخزن فرع وارد تصادم بالاسم مع سقالة محلية
          if (c.tbl === 'warehouses' && /UNIQUE/i.test(String(e.message)) &&
              healScaffoldWarehouse(db, c, myBranchId, () => stmt.run(...args))) {
            applied++;
          } else {
            skipped.push({ tbl: c.tbl, row_id: c.row_id, why: e.message });
          }
        }
      }
  }
  // 🔑 بعد نزول صفوف من فرع آخر، يحجز الجهاز **نطاق مفاتيح يملكه** فوق كل
  //    الموجود، فأي مفتاح جديد بعد ذلك مستحيل أن يكون من نصيب فرع آخر.
  if (touched.size) {
    const claimed = claimIdBlocks(db, myBranchId, [...touched]);
    if (claimed.exhausted.length) {
      console.error(`[SYNC] ⛔ نطاقات المفاتيح خلصت في: ${claimed.exhausted.join(', ')}`);
    }
  }

  return { applied, deleted, skipped };
}

// ══════════════════════════════════════════════════════════════════
// الانتقال إلى محل آخر — إصلاح حادثة «الفرع ربط نفسه بنفسه»
// ══════════════════════════════════════════════════════════════════

/**
 * ينقل ملكية كل الصفوف المملوكة للفرع القديم إلى اسم الفرع الجديد.
 *
 * يُنادى **فقط** عند الانتقال إلى محل مختلف: صفوف الجهاز في المحل القديم لا
 * معنى لها هناك بعد أن تركه، وهي هنا «بيانات الجهاز» التي يجب أن تبقى ملكه.
 * صفوف الفروع **الأخرى** (نسخ القراءة المسحوبة من المحل القديم) لا تُلمس.
 *
 * `applying = 1` طول العملية: يُسكِت حارس الملكية وtriggers الصندوق
 * (والـbackfill بعدها يغطي القيد).
 *
 * @returns {number} عدد الصفوف التي انتقلت
 */
function restampOwnedRows(db, fromBranch, toBranch) {
  const from = Number(fromBranch);
  const to = Number(toBranch);
  if (!Number.isInteger(from) || !Number.isInteger(to) || from === to || from < 1 || to < 1) return 0;
  let moved = 0;
  db.prepare('UPDATE sync_control SET applying = 1 WHERE id = 1').run();
  try {
    for (const t of BRANCH_OWNED_TABLES) {
      const cols = columnsOf(db, t);
      if (!cols.length || !cols.includes('branch_id')) continue;
      try {
        moved += db.prepare(`UPDATE ${t} SET branch_id = ? WHERE branch_id = ?`).run(to, from).changes;
      } catch (_) { /* جدول ناقص في قاعدة قديمة — الباقي يكمل */ }
    }
  } finally {
    db.prepare('UPDATE sync_control SET applying = 0 WHERE id = 1').run();
  }
  return moved;
}

/**
 * يقيّد **كل** الصفوف التي يملكها هذا الفرع في صندوق الصادر من جديد.
 *
 * الصندوق يسجّل التغييرات من لحظة تشغيل المزامنة فقط — الصفوف التي كانت
 * موجودة قبلها (أو التي عُلِّمت `sent` لمحل آخر) لا ترفع نفسها أبدًا.
 * `INSERT OR IGNORE` يتصادم مع الفهرس الفريد الجزئي فالمقيَّد أصلًا لا
 * يتكرر، والذي «أُرسل» قبل ذلك يأخذ قيدًا معلّقًا جديدًا.
 *
 * ملاحظة حجم: محل جلس شهورًا يرفع آلاف الصفوف — الرفع يصفّي ٤٠٠ في الدورة.
 *
 * @returns {number} عدد القيود الجديدة
 */
function backfillOutbox(db, branchId) {
  const bid = Number(branchId);
  if (!Number.isInteger(bid) || bid < 1) return 0;
  let queued = 0;
  for (const t of BRANCH_OWNED_TABLES) {
    const cols = columnsOf(db, t);
    if (!cols.length || !cols.includes('branch_id')) continue;
    const pk = primaryKeyOf(db, t);
    if (!pk) continue;
    try {
      queued += db.prepare(`
        INSERT OR IGNORE INTO sync_outbox (tbl, row_id, op)
        SELECT '${t}', ${pk}, 'U' FROM ${t} WHERE branch_id = ?
      `).run(bid).changes;
    } catch (_) { /* جدول ناقص — الباقي يكمل */ }
  }
  return queued;
}

// ══════════════════════════════════════════════════════════════════
// إعادة ترقيم مستخدمي الجهاز عند الربط — علاج تصادم «أدمن id 1»
// ══════════════════════════════════════════════════════════════════

/**
 * الأعمدة الرقمية التي تشير إلى `users.id` — قائمة **صريحة ومتحقق منها** من
 * الاسكيما، لا تخمينًا بالأسماء: أعمدة `*_by` النصية تخزّن usernames ولا
 * تتأثر، و`approved_by` الرقمية في السلف والأجازات ليس لها كاتب فمستثناة.
 */
const USER_ID_REF_COLUMNS = [
  ['user_permissions', 'user_id'],
  ['sales', 'user_id'],
  ['cash_ledger', 'user_id'],
  ['audit_log', 'user_id'],
  ['shift_closings', 'user_id'],
  ['accessory_movements', 'user_id'],
  ['warehouse_movements', 'user_id'],
  ['purchase_invoices', 'user_id'],
  ['repair_parts_pos_sales', 'user_id'],
  ['money_transfers', 'user_id'],
  ['transfer_wallet_movements', 'user_id'],
  ['sales_commissions', 'user_id'],
  ['loyalty_transactions', 'user_id'],
  ['installment_collections', 'user_id'],
  ['user_shifts', 'user_id'],
];

/**
 * ينقل كل المستخدمين المحليين الذين مفاتيحهم **خارج** نطاقات الفرع الجديد
 * إلى مفاتيح داخل نطاقه، ويجرّ وراءهم كل المراجع الرقمية.
 *
 * يُنادى **بعد** `seedBranchIdRanges` و**خارج** أي معاملة مفتوحة — لأن
 * `PRAGMA foreign_keys` داخل معاملة يُترك بصمت، و`user_permissions` له FK
 * حقيقي على `users`.
 *
 * @returns {{moved:number, map:Object<number,number>}} خريطة قديم → جديد
 */
function rekeyLocalUsers(db, branchId) {
  const bid = Number(branchId);
  if (!Number.isInteger(bid) || bid < 2) return { moved: 0, map: {} };

  const olds = db.prepare('SELECT id FROM users ORDER BY id').all()
    .map((r) => Number(r.id))
    .filter((uid) => !idBelongsToBranch(db, uid, bid));
  if (!olds.length) return { moved: 0, map: {} };

  const seqRow = db.prepare("SELECT seq FROM sqlite_sequence WHERE name = 'users'").get();
  const maxId = Number(db.prepare('SELECT COALESCE(MAX(id), 0) m FROM users').get().m) || 0;
  let base = Math.max(seqRow ? Number(seqRow.seq) || 0 : 0, maxId);

  // العدّاد لازم يكون داخل نطاق يملكه الفرع — وإلا نرفض التحرك بدل أن نولّد
  // مفاتيح متنازعًا عليها.
  if (!idBelongsToBranch(db, base + 1, bid) || !idBelongsToBranch(db, base + olds.length, bid)) {
    console.error(`[SYNC] ⛔ rekeyLocalUsers: عدّاد users (${base}) ليس داخل نطاق الفرع ${bid} — أُلغيت`);
    return { moved: 0, map: {} };
  }

  const map = {};
  const fkWasOn = db.pragma('foreign_keys', { simple: true });
  db.pragma('foreign_keys = OFF');
  try {
    withTransaction(db, () => {
      const updUser = db.prepare('UPDATE users SET id = ?, work_branch_id = ? WHERE id = ?');
      for (const old of olds) {
        const next = ++base;
        updUser.run(next, bid, old);
        map[old] = next;
      }

      db.prepare('UPDATE sync_control SET applying = 1 WHERE id = 1').run();
      for (const [t, col] of USER_ID_REF_COLUMNS) {
        const cols = columnsOf(db, t);
        if (!cols.length || !cols.includes(col)) continue;
        const updRef = db.prepare(`UPDATE ${t} SET ${col} = ? WHERE ${col} = ?`);
        for (const old of olds) {
          try { updRef.run(map[old], old); } catch (_) { /* جدول ناقص في قاعدة قديمة */ }
        }
      }
      db.prepare('UPDATE sync_control SET applying = 0 WHERE id = 1').run();

      // العدّاد يتقدّم لآخر مفتاح وُزّع — كي لا يدوس أول INSERT جديد
      const bumped = db.prepare("UPDATE sqlite_sequence SET seq = ? WHERE name = 'users'").run(base).changes;
      if (!bumped) db.prepare("INSERT INTO sqlite_sequence(name, seq) VALUES('users', ?)").run(base);
    });
  } finally {
    db.pragma(`foreign_keys = ${fkWasOn ? 'ON' : 'OFF'}`);
  }
  return { moved: olds.length, map };
}

/** كم تغييرًا ما زال ينتظر الرفع — للعرض في شاشة حالة المزامنة */
function pendingCount(db) {
  try {
    return db.prepare(
      'SELECT COUNT(*) n FROM (SELECT 1 FROM sync_outbox WHERE sent_at IS NULL GROUP BY tbl, row_id)'
    ).get().n;
  } catch (_) { return 0; }
}

module.exports = {
  collectPending, markSent, markDropped, pruneSent, applyRemote, applyChanges, withApplySession, pendingCount,
  restampOwnedRows, backfillOutbox, rekeyLocalUsers, USER_ID_REF_COLUMNS,
  primaryKeyOf, currentBranchId, forgetSchemaCaches, eventIdOf, DEFAULT_BATCH,
};
