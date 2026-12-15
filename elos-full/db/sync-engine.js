// ═══════════════════════════════════════════════════════════════════
// db/sync-engine.js — النصف المحلي من المزامنة بين الفروع
// ───────────────────────────────────────────────────────────────────
// نصفين مستقلين تماماً عن وسيلة النقل، عشان يتجربوا من غير أي سيرفر:
//   • **المُرسِل**: صندوق الصادر → دفعة جاهزة للرفع
//   • **المُطبِّق**: دفعة جاية من فرع تاني → تتكتب محلياً
//
// المعمارية: «ملكية بالفرع + نسخ مقسّم» — كل صف له فرع مالك واحد بيكتب فيه،
// والباقي بياخدوا نسخة قراءة فقط. التفاصيل في docs/multi-branch-online-plan.md
// ═══════════════════════════════════════════════════════════════════
'use strict';

/** أقصى عدد صفوف في الدفعة الواحدة — يمنع رفعة عملاقة بعد أوفلاين طويل */
const DEFAULT_BATCH = 500;

/** حساب نطاقات المفاتيح وملكيتها — مصدر واحد مع `schema.js` */
const { claimIdBlocks, idBelongsToBranch, BRANCH_OWNED_TABLES } = require('./schema');
const { deleteWithTombstones } = require('./cloud-tombstones');
const { PULL_TOUCH_TABLES } = require('./sync-touch');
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
 * الحادثة (test moamen، أغسطس 2026): الرئيسي بيعمل «سقّالة» مخازن للفرع
 * الجديد عند إنشائه (`branches-add`)، والفرع بيعمل مخازنه الحقيقية عند
 * الربط — طرفين بينشئوا نفس المخازن كل واحد بأرقامه. لو الأرقام اختلفت
 * (جهاز فرع له تاريخ سابق)، مخزن الفرع الوارد بيترفض بصمت بقيد
 * `UNIQUE(branch_id, name)` (M146)، والبضاعة الواردة بتشاور على مخزن مش
 * موجود → «المخازن فاضية» رغم إن البضاعة وصلت فعلاً.
 *
 * القاعدة: الوارد مخزن **فرع تاني** (صاحبه هو اللي باعته) والمتصادم
 * المحلي صف لنفس الفرع بمفتاح مختلف = سقّالة → تتشال والوارد يتطبّق.
 * وعلى جهاز الصاحب نفسه (`incBranch === myBranchId`) مفيش علاج —
 * نسخته هي الأصل والسقّالة الواردة هي اللي بتتركن (skip عادي).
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
    // السقّالة اتترفعت للسحابة باسم الفرع — من غير الشاهد يفضل مخزن مكرّر على الموبايل
    deleteWithTombstones(db, 'warehouses', 'id = ?', rival.id);
    retry();
    return true;
  } catch (_) { return false; }
}

/** اسم عمود المفتاح الأساسي — مش دايماً `id` (مثلاً `user_permissions.user_id`) */
const _pkCache = new Map();
const _colsCache = new Map();

/** أعمدة الجدول — بتتقرا مرة واحدة لكل جدول */
function columnsOf(db, tbl) {
  if (_colsCache.has(tbl)) return _colsCache.get(tbl);
  let cols = [];
  try { cols = db.prepare(`PRAGMA table_info(${tbl})`).all().map(c => c.name); } catch (_) {}
  _colsCache.set(tbl, cols);
  return cols;
}
function primaryKeyOf(db, tbl) {
  if (_pkCache.has(tbl)) return _pkCache.get(tbl);
  const info = db.prepare(`PRAGMA table_info(${tbl})`).all();
  const pks = info.filter(c => c.pk > 0);
  const pk = pks.length === 1 ? pks[0].name : null;
  _pkCache.set(tbl, pk);
  return pk;
}

// ═══════════════════════════════════════════════════════════════════
// المُرسِل
// ═══════════════════════════════════════════════════════════════════

/**
 * بيجمع دفعة من صندوق الصادر ويقرا حالة كل صف **دلوقتي**.
 *
 * الصندوق بيخزّن (جدول، مفتاح، عملية) بس — القراءة وقت الإرسال معناها إن
 * الصف اللي اتعدّل 10 مرات بيتبعت مرة واحدة بآخر حالة. وبنعتمد كمان على
 * الفهرس الفريد الجزئي في Migration 142 (قيد واحد معلّق لكل صف)، بس بنعمل
 * `GROUP BY` برضه كطبقة أمان لو الفهرس مش موجود في قاعدة قديمة.
 *
 * حالة خاصة: صف اتضاف واتحذف قبل المزامنة → بيتبعت كـ`D` بس. حذف صف الطرف
 * التاني ماشافوش أصلاً = عملية بلا أثر، فمفيش مشكلة.
 *
 * @returns {{branchId:number, changes:Array, seqs:Array<number>}}
 */
function collectPending(db, limit = DEFAULT_BATCH) {
  const entries = db.prepare(`
    SELECT tbl, row_id, MAX(seq) AS seq, MAX(rev) AS rev,
           -- لو فيه حذف في أي قيد للصف ده، الحذف هو الكلمة الأخيرة
           CASE WHEN SUM(CASE WHEN op = 'D' THEN 1 ELSE 0 END) > 0 THEN 'D' ELSE 'U' END AS op
    FROM sync_outbox
    WHERE sent_at IS NULL
    GROUP BY tbl, row_id
    ORDER BY MAX(seq)
    LIMIT ?
  `).all(limit);

  const changes = [];
  for (const e of entries) {
    if (e.op === 'D') {
      changes.push({ tbl: e.tbl, row_id: e.row_id, op: 'D', data: null });
      continue;
    }
    const pk = primaryKeyOf(db, e.tbl);
    if (!pk) continue;                       // جدول بمفتاح مركّب — مش متزامن
    let row = null;
    try {
      row = db.prepare(`SELECT * FROM ${e.tbl} WHERE ${pk} = ?`).get(e.row_id);
    } catch (_) { continue; }                // الجدول اختفى
    if (!row) {
      // اتحذف بين التسجيل والإرسال → tombstone
      changes.push({ tbl: e.tbl, row_id: e.row_id, op: 'D', data: null });
    } else {
      changes.push({ tbl: e.tbl, row_id: e.row_id, op: 'U', data: row });
    }
  }

  // بنرجّع (seq, rev) مش seq بس — راجع `markSent`
  return {
    branchId: currentBranchId(db),
    changes,
    marks: entries.map(e => ({ seq: e.seq, rev: e.rev })),
  };
}

/**
 * بيعلّم القيود إنها اتبعتت.
 *
 * 🔴 **بيتحقق من `rev` مش من `seq` بس.** الفهرس الفريد الجزئي بيخلّي أي تغيير
 *    جديد على نفس الصف **يدوس على نفس القيد المعلّق** (نفس الـseq). فلو
 *    الكاشير عدّل فاتورة بعد ما الدفعة اتجمعت وقبل ما تتعلّم، التعليم بالـseq
 *    كان هيعلّم التعديل الجديد كمان و**يضيع للأبد** من غير ما حد ياخد باله.
 *    الـtrigger بيزوّد `rev` عند كل تغيير، فالتعليم بيمشي **بس** لو الـrev
 *    لسه زي ما هو — غير كده القيد بيفضل معلّق ويتبعت في الدفعة الجاية.
 *
 * @param {Array<{seq:number, rev:number}>} marks اللي جه من `collectPending`
 */
function markSent(db, marks) {
  if (!marks || !marks.length) return 0;
  const stmt = db.prepare(`
    UPDATE sync_outbox SET sent_at = datetime('now','localtime')
    WHERE seq = ? AND rev = ? AND sent_at IS NULL
  `);
  return db.transaction((list) => {
    let n = 0;
    for (const m of list) {
      const seq = typeof m === 'object' ? m.seq : m;
      const rev = typeof m === 'object' ? m.rev : 0;
      n += stmt.run(seq, rev).changes;
    }
    return n;
  })(marks);
}

/** تنضيف القيود المتبعتة (بعد ما الـhub يأكّد) */
function pruneSent(db, keepDays = 7) {
  return db.prepare(
    `DELETE FROM sync_outbox WHERE sent_at IS NOT NULL AND sent_at < datetime('now', ?)`
  ).run(`-${Number(keepDays) || 7} days`).changes;
}

// ═══════════════════════════════════════════════════════════════════
// المُطبِّق
// ═══════════════════════════════════════════════════════════════════

/**
 * بيطبّق دفعة تغييرات جاية من فرع تاني.
 *
 * تلات حاجات ضرورية وكلها هنا:
 *  1. **`applying = 1`** طول التطبيق: بيوقف triggers الصندوق (وإلا التغيير
 *     يرجع يتبعت للفرع اللي بعته = حلقة) وبيوقف حارس الملكية (وإلا الفرع
 *     مايقدرش يكتب صفوف الفروع التانية أصلاً).
 *  2. **`foreign_keys = OFF`**: الدفعة ممكن توصل بترتيب يخالف الاعتماديات
 *     (بيعة قبل الجهاز بتاعها). المصدر ضامن التكامل أصلاً، والقفل هنا
 *     بيمنع رفض صفوف سليمة. بيترجّع بعد الانتهاء.
 *  3. **upsert بالمفتاح**: آمن للتكرار — نفس الدفعة تتطبّق مرتين تدّي نفس
 *     النتيجة. ده اللي بيخلّي إعادة المحاولة بعد انقطاع آمنة.
 *
 * @returns {{applied:number, deleted:number, skipped:Array}}
 */
function applyRemote(db, changes) {
  if (!Array.isArray(changes) || !changes.length) {
    return { applied: 0, deleted: 0, skipped: [] };
  }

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
  let applied = 0, deleted = 0;

  // 🌿 صف وارد في جدول من PULL_TOUCH_TABLES → صف sync_touch، عشان دالة الرفع
  //    تلقطه حتى لو تاريخه أقدم من آخر رفع (db/sync-touch.js). أي فشل هنا
  //    مايوقّعش السحب: أسوأ حاجة الصف يستنى تعديل محلي أو full sync زي الأول.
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
        `INSERT INTO sync_touch (table_name, local_id, op, branch_id) VALUES (?, ?, 'U', ?)`
      ).run(c.tbl, c.row_id, c.data.branch_id == null ? null : c.data.branch_id);
    } catch (_) { /* قاعدة قديمة/صف غريب — السحب يكمّل */ }
  };

  const myBranchId = currentBranchId(db);

  const fkWasOn = db.pragma('foreign_keys', { simple: true });
  db.pragma('foreign_keys = OFF');
  db.prepare('UPDATE sync_control SET applying = 1 WHERE id = 1').run();

  try {
    db.transaction(() => {
      for (const c of changes) {
        if (!c || !c.tbl || c.row_id == null) { skipped.push({ c, why: 'ناقص' }); continue; }
        if (!/^[a-z_][a-z0-9_]*$/.test(c.tbl)) { skipped.push({ c, why: 'اسم جدول غير صالح' }); continue; }

        const pk = primaryKeyOf(db, c.tbl);
        if (!pk) { skipped.push({ tbl: c.tbl, why: 'جدول مش موجود/مفتاح مركّب' }); continue; }

        if (c.op === 'D') {
          try {
            deleted += cachedStatement(
              `delete:${c.tbl}`,
              `DELETE FROM ${c.tbl} WHERE ${pk} = ?`
            ).run(c.row_id).changes;
          } catch (e) { skipped.push({ tbl: c.tbl, row_id: c.row_id, why: e.message }); }
          continue;
        }
        touched.add(c.tbl);

        if (!c.data || typeof c.data !== 'object') { skipped.push({ c, why: 'بلا بيانات' }); continue; }

        // 🛡️ حارس التصادم: الصف الوارد **مايغيّرش ملكية سجل موجود**.
        //    الفحص على **الملكية** (`branch_id`) مش على المفتاح، عشان يفضل
        //    شغال حتى بعد ما يحصل درفت في المفاتيح (SYNC-012): جوه المحل
        //    الواحد مفيش أي مسار شرعي بينقل صف من فرع لفرع — نفس المفتاح
        //    بفرعين مختلفين معناه **صفّين مختلفين اتصادموا**، مش تحديث.
        //    نرفضه ونعلنه بدل ما نضيّع سجل في صمت.
        //    (النسخة الأولى كانت بتحمي صفوف فرع الجهاز نفسه بس — فجهاز
        //     الإدارة ساب مخازن الفرع 3 الواردة تدهس مفاتيح مخازن الفرع 2
        //     وبضاعة الفرع 2 بقت تشاور على مخازن مش موجودة — حادثة sys 003.)
        const tblCols = columnsOf(db, c.tbl);
        if (tblCols.includes('branch_id')) {
          const localRow = cachedStatement(
            `guard-branch:${c.tbl}`,
            `SELECT branch_id FROM ${c.tbl} WHERE ${pk} = ?`
          ).get(c.row_id);
          const incomingBranch = c.data.branch_id;
          if (localRow && localRow.branch_id != null && incomingBranch != null &&
              Number(incomingBranch) !== Number(localRow.branch_id)) {
            skipped.push({
              tbl: c.tbl, row_id: c.row_id,
              why: `تصادم مفاتيح: المفتاح ده محجوز محلياً لسجل يخص فرع ${localRow.branch_id} ` +
                   `والوارد يخص فرع ${incomingBranch} — رُفض حفاظاً على السجل الموجود`
            });
            continue;
          }
        } else if (idBelongsToBranch(c.row_id, myBranchId)) {
          // جدول بلا `branch_id` — بنرجع لقاعدة الكتلة
          const mine = cachedStatement(
            `guard-exists:${c.tbl}`,
            `SELECT 1 FROM ${c.tbl} WHERE ${pk} = ?`
          ).get(c.row_id);
          if (mine) {
            skipped.push({
              tbl: c.tbl, row_id: c.row_id,
              why: 'تصادم مفاتيح: الصف الوارد بمفتاح داخل كتلة هذا الجهاز — رُفض حفاظاً على السجل المحلي'
            });
            continue;
          }
        }

        // بناخد الأعمدة الموجودة عندنا بس — الفرع التاني ممكن يكون على نسخة
        // أحدث فيها أعمدة زيادة، وده مايمنعش تطبيق الباقي.
        const cols = tblCols;
        const use = cols.filter(k => Object.prototype.hasOwnProperty.call(c.data, k));
        if (!use.length) { skipped.push({ tbl: c.tbl, why: 'مفيش أعمدة مشتركة' }); continue; }

        const ph = use.map(() => '?').join(',');
        const upd = use.filter(k => k !== pk).map(k => `${k} = excluded.${k}`).join(', ');
        const sql = `INSERT INTO ${c.tbl} (${use.join(',')}) VALUES (${ph})` +
          (upd ? ` ON CONFLICT(${pk}) DO UPDATE SET ${upd}` : ' ON CONFLICT DO NOTHING');
        const stmt = cachedStatement(`upsert:${c.tbl}:${use.join(',')}`, sql);
        const args = use.map(k => c.data[k]);
        try {
          stmt.run(...args);
          applied++;
          recordPullTouch(c);
        } catch (e) {
          // 🩹 مخزن فرع وارد اتصادم بالاسم مع سقّالة محلية — راجع الدالة
          if (c.tbl === 'warehouses' && /UNIQUE/i.test(String(e.message)) &&
              healScaffoldWarehouse(db, c, myBranchId, () => stmt.run(...args))) {
            applied++;
          } else {
            skipped.push({ tbl: c.tbl, row_id: c.row_id, why: e.message });
          }
        }
      }
    })();
    // 🔑 بعد ما تنزل صفوف من فرع تاني، الجهاز بيحجز **نطاق مفاتيح يملكه**
    //    فوق كل الموجود، فأي مفتاح جديد بعد كده مستحيل يكون من نصيب فرع تاني
    //    (SYNC-012). تخفيض العدّاد مالوش أثر في SQLite — الرفع هو اللي بيشتغل.
    if (touched.size) {
      const claimed = claimIdBlocks(db, myBranchId, [...touched]);
      if (claimed.exhausted.length) {
        console.error(`[SYNC] ⛔ نطاقات المفاتيح خلصت في: ${claimed.exhausted.join(', ')}`);
      }
    }
  } finally {
    db.prepare('UPDATE sync_control SET applying = 0 WHERE id = 1').run();
    db.pragma(`foreign_keys = ${fkWasOn ? 'ON' : 'OFF'}`);
  }

  return { applied, deleted, skipped };
}

// ═══════════════════════════════════════════════════════════════════
// الانتقال لمحل تاني — إصلاح حادثة «الفرع ربط نفسه بنفسه» (أغسطس 2026)
// ───────────────────────────────────────────────────────────────────
// جهاز اتربط غلط بمحل مش محل الإدارة (كود الربط اتولّد من الجهاز الغلط)،
// وبضاعته كلها اتزامنت لستريم محل تاني. إعادة الربط بالكود الصح محتاجة
// حاجتين المسار العادي مابيعملهمش:
//   1. الصفوف اللي الجهاز يملكها لازم تتبع الجهاز لاسم فرعه الجديد
//      (`restampOwnedRows`) — من غيرها حارس الملكية (M141) يقفلها عليه.
//   2. كل اللي متعلّم «اترفع» اترفع **للمحل الغلط** — لازم يتقيّد من أول
//      وجديد عشان يوصل للمحل الصح (`backfillOutbox`).
// الاتنين بيتنادوا من راوت `branches/join-by-code` لما الـshop بيتغيّر بس.
// ═══════════════════════════════════════════════════════════════════

/**
 * بينقل ملكية كل الصفوف المملوكة للفرع القديم لاسم الفرع الجديد.
 *
 * بيتنادى **بس** عند الانتقال لمحل مختلف: صفوف الجهاز في المحل القديم
 * مالهاش معنى هناك بعد ما ساب المحل، وهنا هي «بيانات الجهاز» اللي لازم
 * تفضل ملكه. صفوف الفروع **التانية** (نُسخ القراءة المسحوبة من المحل
 * القديم) مابتتلمسش — دي مش ملكه لا هنا ولا هناك.
 *
 * `applying = 1` طول العملية: بيسكّت حارس الملكية (اللي بيرفض تعديل صفوف
 * فرع تاني) وtriggers الصندوق (الـbackfill بعدها بيغطي القيد).
 *
 * @returns {number} عدد الصفوف اللي اتنقلت
 */
function restampOwnedRows(db, fromBranch, toBranch) {
  const from = Number(fromBranch), to = Number(toBranch);
  if (!Number.isInteger(from) || !Number.isInteger(to) || from === to || from < 1 || to < 1) return 0;
  let moved = 0;
  db.prepare('UPDATE sync_control SET applying = 1 WHERE id = 1').run();
  try {
    for (const t of BRANCH_OWNED_TABLES) {
      const cols = columnsOf(db, t);
      if (!cols.length || !cols.includes('branch_id')) continue;
      try {
        moved += db.prepare(`UPDATE ${t} SET branch_id = ? WHERE branch_id = ?`).run(to, from).changes;
      } catch (_) { /* جدول ناقص في قاعدة قديمة — الباقي بيكمّل */ }
    }
  } finally {
    db.prepare('UPDATE sync_control SET applying = 0 WHERE id = 1').run();
  }
  return moved;
}

/**
 * بيقيّد **كل** الصفوف اللي الفرع ده يملكها في صندوق الصادر من أول وجديد.
 *
 * الصندوق بيسجّل التغييرات من لحظة تشغيل المزامنة بس — الصفوف اللي كانت
 * موجودة قبلها (أو اللي اتعلّمت `sent` لمحل تاني) عمرها ما تترفع من نفسها.
 * `INSERT OR IGNORE` بيتصادم مع الفهرس الفريد الجزئي (قيد واحد معلّق لكل
 * صف) فالمقيّد أصلاً مابيتكررش، واللي «اتبعت» قبل كده بياخد قيد معلّق جديد.
 *
 * ملحوظة حجم: محل قعد شهور بيرفع آلاف الصفوف — الرفع بيصفّي 400 في الدورة
 * (دقيقة)، يعني 10,000 صف ≈ نص ساعة. بطيء وآمن أحسن من مفقود.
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
    } catch (_) { /* جدول ناقص — الباقي بيكمّل */ }
  }
  return queued;
}

// ═══════════════════════════════════════════════════════════════════
// إعادة ترقيم مستخدمي الجهاز عند الربط — علاج تصادم «أدمن id 1» (أغسطس 2026)
// ───────────────────────────────────────────────────────────────────
// كل قاعدة طازة بتتزرع بأدمن `id = 1` (schema.js) — نفس المفتاح على كل
// جهاز في الدنيا. `users` جدول إدارة بلا `branch_id`، فحارس التصادم بتاع
// `applyRemote` مابيحميهوش غير جوه نطاق الجهاز نفسه: أول ما أدمن الإدارة
// اتعدّل (تسجيل دخول = `last_login`)، نسخته وصلت لجهاز الفرع **وداست على
// أدمن الجهاز نفسه** بمفتاحه وباسوورده.
//
// العلاج من نفس عيلة M151 («مفتاح اليوزر بيقول اتعمل على جهاز أنهي فرع»):
// عند انضمام جهاز لأول مرة، مستخدميه المحليين بيتنقلوا لنطاق مفاتيح فرعه
// الجديد — فمفيش مفتاح متنازع عليه أصلاً، وتحديثات مستخدمي الإدارة بتنزل
// بمفاتيحها من غير ما تلمس حسابات الجهاز.
// ═══════════════════════════════════════════════════════════════════

/**
 * الأعمدة الرقمية اللي بتشاور على `users.id` — قائمة **صريحة ومتحقق منها**
 * من الاسكيما (مسح PRAGMA على القاعدة الحية)، مش تخمين بالأسماء: أعمدة
 * `*_by` النصية بتخزن usernames ومابتتأثرش، و`approved_by` الرقمية في
 * السُلف والأجازات مالهاش أي كاتب في `db.js` فمستثناة عمداً.
 */
const USER_ID_REF_COLUMNS = [
  ['user_permissions', 'user_id'],        // المفتاح الأساسي نفسه
  ['sales', 'user_id'],
  ['cash_ledger', 'user_id'],
  ['audit_log', 'user_id'],               // محلي (مش متزامن) — بس التاريخ يفضل صادق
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
 * بينقل كل المستخدمين المحليين اللي مفاتيحهم **بره** نطاقات الفرع الجديد
 * لمفاتيح جوه نطاقه، ويجرّ وراهم كل المراجع الرقمية.
 *
 * بيتنادى **بعد** `seedBranchIdRanges` (عشان عدّاد `users` يكون جوه نطاق
 * الفرع) و**بره** أي transaction مفتوح — لأن `PRAGMA foreign_keys` جوه
 * transaction بيتساب في صمت، و`user_permissions` ليه FK حقيقي على `users`.
 *
 * تلات تفاصيل مقصودة:
 *  1. تحديث `users` نفسه بيحصل **والصندوق شغّال** (`applying = 0`) —
 *     المستخدم المتنقّل بياخد قيد رفع بمفتاحه الجديد فيوصل للإدارة زي أي
 *     مستخدم اتعمل على جهاز فرع. مفيش tombstone للمفتاح القديم: لسه
 *     مافيش حاجة اترفعت من الجهاز ده أصلاً (الربط الأول).
 *  2. تحديث المراجع بيحصل تحت `applying = 1`: بيسكّت حارس الملكية (M141)
 *     — بيانات الجهاز التاريخية مختومة فرع 1 وتعديلها كفرع جديد مرفوض
 *     من غيره — وبيمنع ضجيج قيود رفع لصفوف مش بتتزامن أصلاً.
 *  3. `work_branch_id` بيتظبط على الفرع الجديد: الحساب اتعمل على الجهاز
 *     ده وبيشتغل فيه — نفس فلسفة M151، وبيحقق «كل فرع مستقل بذاته».
 *
 * @returns {{moved:number, map:Object<number,number>}} خريطة قديم → جديد
 */
function rekeyLocalUsers(db, branchId) {
  const bid = Number(branchId);
  if (!Number.isInteger(bid) || bid < 2) return { moved: 0, map: {} };

  const olds = db.prepare('SELECT id FROM users ORDER BY id').all()
    .map(r => Number(r.id))
    .filter(uid => !idBelongsToBranch(uid, bid));
  if (!olds.length) return { moved: 0, map: {} };

  const seqRow = db.prepare("SELECT seq FROM sqlite_sequence WHERE name = 'users'").get();
  const maxId = Number(db.prepare('SELECT COALESCE(MAX(id), 0) m FROM users').get().m) || 0;
  let base = Math.max(seqRow ? Number(seqRow.seq) || 0 : 0, maxId);

  // العدّاد لازم يكون جوه نطاق يملكه الفرع (seedBranchIdRanges المفروض
  // ضمنت كده) — لو مش كده بنرفض نتحرك بدل ما نولّد مفاتيح متنازع عليها.
  if (!idBelongsToBranch(base + 1, bid) || !idBelongsToBranch(base + olds.length, bid)) {
    console.error(`[SYNC] ⛔ rekeyLocalUsers: عدّاد users (${base}) مش جوه نطاق الفرع ${bid} — اتلغت`);
    return { moved: 0, map: {} };
  }

  const map = {};
  const fkWasOn = db.pragma('foreign_keys', { simple: true });
  db.pragma('foreign_keys = OFF');
  try {
    db.transaction(() => {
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

      // العدّاد يتقدّم لآخر مفتاح اتوزّع — عشان أول INSERT جديد مايدوسش
      const bumped = db.prepare("UPDATE sqlite_sequence SET seq = ? WHERE name = 'users'").run(base).changes;
      if (!bumped) db.prepare("INSERT INTO sqlite_sequence(name, seq) VALUES('users', ?)").run(base);
    })();
  } finally {
    db.pragma(`foreign_keys = ${fkWasOn ? 'ON' : 'OFF'}`);
  }
  return { moved: olds.length, map };
}

/** كام تغيير لسه مستني الرفع — للعرض في شاشة حالة المزامنة */
function pendingCount(db) {
  try {
    return db.prepare(
      'SELECT COUNT(*) n FROM (SELECT 1 FROM sync_outbox WHERE sent_at IS NULL GROUP BY tbl, row_id)'
    ).get().n;
  } catch (_) { return 0; }
}

module.exports = {
  collectPending, markSent, pruneSent, applyRemote, pendingCount,
  restampOwnedRows, backfillOutbox, rekeyLocalUsers, USER_ID_REF_COLUMNS,
  primaryKeyOf, currentBranchId, DEFAULT_BATCH,
};

