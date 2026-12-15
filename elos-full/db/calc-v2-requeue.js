'use strict';

// ═══════════════════════════════════════════════════════════════════
// db/calc-v2-requeue.js — إعادة رفع ملخصات الأيام اللي فيها رسوم إضافية (CALC_VERSION 2)
// ───────────────────────────────────────────────────────────────────
// v5/fix-extra-fees صلّح إيراد الإكسسوار/القطع (الرسوم كانت بتتعدّ مرتين). رفع
// CALC_VERSION لوحده **مابيعيدش** الأيام القديمة: الـbackfill بيتعمل مرة واحدة
// ('__backfill' = done)، فسحابة sync_daily_stats كانت هتفضل بالرقم القديم لأي يوم
// مااتلمسش تاني. هنا — **مرة واحدة** (sync_state '__calc_v2_requeue') — بنحط في
// sync_touched_days كل يوم فيه بيعة إكسسوار/قطعة برسوم > 0 من 2026-04-11
// (d80a5e2، أول ما الرسوم اتضافت)، لصفوف فروع الجهاز بس (نفس ownBranchValues).
// التصريف بالمسار الموجود: syncDailyStats ≤ 10 أيام/دورة قبل الـbackfill (حدود 2.5)،
// واليوم اللي رقمه ماتغيّرش مابيترفعش (changedOnly).
//
// ⚠️ ON CONFLICT → done = 0 مش IGNORE: يوم اتعلّم done بالمعادلة القديمة لازم يرجع
//    للطابور، وإلا الرقم الغلط يفضل في السحابة.
// ═══════════════════════════════════════════════════════════════════

const STATE_KEY = '__calc_v2_requeue';
const FEES_SINCE = '2026-04-11';

const hasTable = (db, t) => !!db.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?`).get(t);
const hasCol = (db, t, c) => db.prepare(`PRAGMA table_info(${t})`).all().some(x => x.name === c);

/**
 * @param db  better-sqlite3
 * @param ownBranchValues  قيم branch_id اللي الجهاز بيرفعها (supabase-sync ownBranchValues — 0 = جهاز الإدارة)
 * @returns عدد الأيام اللي اتحطت في الطابور (0 لو اتعمل قبل كده)
 */
function requeueCalcV2(db, ownBranchValues) {
  if (!hasTable(db, 'sync_touched_days') || !hasTable(db, 'sync_state')) return 0;
  const done = db.prepare(`SELECT 1 FROM sync_state WHERE table_name = ?`).get(STATE_KEY);
  if (done) return 0;
  const own = (ownBranchValues || []).map(Number).filter(Number.isInteger);
  if (!own.length) return 0;
  const inOwn = own.join(',');
  const parts = [];
  for (const [table, extra] of [['accessory_movements', `AND type = 'sale'`], ['repair_parts_pos_sales', '']]) {
    if (!hasTable(db, table) || !hasCol(db, table, 'extra_fees')) continue;
    const br = hasCol(db, table, 'branch_id') ? 'COALESCE(branch_id, 0)' : '0';
    parts.push(`SELECT DISTINCT ${br} AS b, date(created_at) AS d FROM ${table}
      WHERE COALESCE(extra_fees, 0) > 0 ${extra} AND date(created_at) >= '${FEES_SINCE}' AND ${br} IN (${inOwn})`);
  }
  let n = 0;
  db.transaction(() => {
    if (parts.length) {
      n = db.prepare(`INSERT INTO sync_touched_days (branch_id, day, done, touched_at)
        SELECT b, d, 0, datetime('now','localtime') FROM (${parts.join(' UNION ')}) WHERE d IS NOT NULL
        ON CONFLICT(branch_id, day) DO UPDATE SET done = 0, touched_at = excluded.touched_at`).run().changes;
    }
    db.prepare(`INSERT INTO sync_state (table_name, last_sync_at, last_success_at, last_error, synced_count)
      VALUES (?, datetime('now','localtime'), datetime('now','localtime'), 'done', ?)`).run(STATE_KEY, n);
  })();
  return n;
}

// ─── CALC_VERSION 3: «محصّل» (sales_summary.total_collected/total_credit) كان بيعدّ
// paid_now بتاع البيعة المرتجعة (الإجمالي 0 والمحصّل 6000 على الموبايل). نفس الفكرة:
// مرة واحدة ('__calc_v3_requeue') كل يوم فيه بيعة جهاز مرتجعة → الطابور.
const STATE_KEY_V3 = '__calc_v3_requeue';

function requeueCalcV3(db, ownBranchValues) {
  if (!hasTable(db, 'sync_touched_days') || !hasTable(db, 'sync_state') || !hasTable(db, 'sales')) return 0;
  if (db.prepare(`SELECT 1 FROM sync_state WHERE table_name = ?`).get(STATE_KEY_V3)) return 0;
  const own = (ownBranchValues || []).map(Number).filter(Number.isInteger);
  if (!own.length || !hasCol(db, 'sales', 'status')) return 0;
  const br = hasCol(db, 'sales', 'branch_id') ? 'COALESCE(branch_id, 0)' : '0';
  let n = 0;
  db.transaction(() => {
    n = db.prepare(`INSERT INTO sync_touched_days (branch_id, day, done, touched_at)
      SELECT b, d, 0, datetime('now','localtime') FROM (
        SELECT DISTINCT ${br} AS b, date(created_at) AS d FROM sales
        WHERE status = 'returned' AND ${br} IN (${own.join(',')})) WHERE d IS NOT NULL
      ON CONFLICT(branch_id, day) DO UPDATE SET done = 0, touched_at = excluded.touched_at`).run().changes;
    db.prepare(`INSERT INTO sync_state (table_name, last_sync_at, last_success_at, last_error, synced_count)
      VALUES (?, datetime('now','localtime'), datetime('now','localtime'), 'done', ?)`).run(STATE_KEY_V3, n);
  })();
  return n;
}

// ─── CALC_VERSION 4: صافي الربح بقى بيخصم الإكسسوار وقطع الغيار التالفة (damaged_items
// بتاريخ التسجيل — قرار أسامة 2026-11-29). الأيام القديمة اللي فيها هالك يدوي/عجز جرد
// كانت اترفعت بالصافي القديم، فالموبايل هيفضل بيقول رقم غير الدسكتوب. نفس الفكرة:
// مرة واحدة ('__calc_v4_requeue') كل يوم فيه صف هالك إكسسوار/قطعة → الطابور.
const STATE_KEY_V4 = '__calc_v4_requeue';

function requeueCalcV4(db, ownBranchValues) {
  if (!hasTable(db, 'sync_touched_days') || !hasTable(db, 'sync_state') || !hasTable(db, 'damaged_items')) return 0;
  if (db.prepare(`SELECT 1 FROM sync_state WHERE table_name = ?`).get(STATE_KEY_V4)) return 0;
  const own = (ownBranchValues || []).map(Number).filter(Number.isInteger);
  if (!own.length) return 0;
  const br = hasCol(db, 'damaged_items', 'branch_id') ? 'COALESCE(branch_id, 0)' : '0';
  let n = 0;
  db.transaction(() => {
    n = db.prepare(`INSERT INTO sync_touched_days (branch_id, day, done, touched_at)
      SELECT b, d, 0, datetime('now','localtime') FROM (
        SELECT DISTINCT ${br} AS b, date(created_at) AS d FROM damaged_items
        WHERE item_type IN ('accessory', 'repair_part') AND ${br} IN (${own.join(',')})) WHERE d IS NOT NULL
      ON CONFLICT(branch_id, day) DO UPDATE SET done = 0, touched_at = excluded.touched_at`).run().changes;
    db.prepare(`INSERT INTO sync_state (table_name, last_sync_at, last_success_at, last_error, synced_count)
      VALUES (?, datetime('now','localtime'), datetime('now','localtime'), 'done', ?)`).run(STATE_KEY_V4, n);
  })();
  return n;
}

module.exports = { requeueCalcV2, requeueCalcV3, requeueCalcV4, STATE_KEY, STATE_KEY_V3, STATE_KEY_V4, FEES_SINCE };

