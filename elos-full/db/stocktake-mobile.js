// ═══════════════════════════════════════════════════════════════════════════
// db/stocktake-mobile.js — دفعات العدّ من الموبايل (SPEC-mobile-update-Z-stocktake.md §3.2)
// ───────────────────────────────────────────────────────────────────────────
// الموبايل سكانر بس: بيبعت دفعة أكواد بـ batch_id ثابت، والديسكتوب بيعدّها بنفس
// قاعدة راوت الباركود (stocktake-live.countByCode) مع سقف الجهاز = 1.
//
// الـidempotency: جدول محلي `stocktake_mobile_batches` (Migration 192). صف الدفعة
// وكل العدّ بيتكتبوا في transaction واحدة، فالدفعة يا اتعدّت كلها وصفها موجود،
// يا ماتعدّش منها حاجة. نفس الدفعة تاني = النتيجة المتخزّنة من غير أي عدّ.
//
// النتيجة «عمياء»: مفيش كمية سيستم ولا فرق ولا تكلفة — المعدود بس.
// موديول pure (مفيش شبكة ولا ctx) — بياخد الـdb من المنادي.
// ═══════════════════════════════════════════════════════════════════════════
'use strict';

const stocktakeLive = require('./stocktake-live');

const DDL = `
CREATE TABLE IF NOT EXISTS stocktake_mobile_batches (
  batch_id      TEXT PRIMARY KEY,
  stocktake_id  INTEGER NOT NULL,
  request_id    TEXT,
  counted_by    TEXT,
  applied_at    TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  result_json   TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_stocktake_mobile_batches_stocktake ON stocktake_mobile_batches(stocktake_id);
`;

function ensureStocktakeMobileBatchesTable(db) {
  db.exec(DDL);
}

const OUTCOMES = Object.freeze(['counted', 'already_counted', 'not_in_stocktake', 'already_committed']);
const CLOSED = new Set(['completed', 'cancelled']);

/** النتيجة المتخزّنة لدفعة، أو null لو ماتطبّقتش */
function getBatchResult(db, batchId) {
  const row = db.prepare('SELECT result_json FROM stocktake_mobile_batches WHERE batch_id = ?').get(String(batchId));
  if (!row) return null;
  try { return JSON.parse(row.result_json); } catch (_) { return null; }
}

/** الجرد ملك الفرع ده؟ branch_id فاضي/0 (صفوف قبل الفروع) = ملك الجهاز */
function ownsStocktake(st, branchId) {
  const bid = Number(st.branch_id) || 0;
  return bid === 0 || bid === Number(branchId);
}

/**
 * يطبّق دفعة عدّ (transaction واحدة).
 * args: { stocktakeId, batchId, counts: [{code, quantity}], requestId, countedBy, branchId }
 * returns:
 *   { ok: true, duplicate: false, result }   ← اتعدّت دلوقتي
 *   { ok: true, duplicate: true,  result }   ← الدفعة اتطبّقت قبل كده (مفيش عدّ)
 *   { ok: false, code, error }               ← رفض للدفعة كلها (مفيش عدّ)
 */
function applyCountBatch(db, args) {
  const a = args || {};
  const run = db.transaction(() => {
    const stored = getBatchResult(db, a.batchId);
    if (stored) return { ok: true, duplicate: true, result: stored };

    const st = db.prepare('SELECT id, status, branch_id FROM stocktakes WHERE id = ?').get(a.stocktakeId);
    if (!st) return { ok: false, code: 'stocktake_not_found', error: 'الجرد غير موجود' };
    if (!ownsStocktake(st, a.branchId)) return { ok: false, code: 'wrong_branch', error: 'الجرد ده تبع فرع تاني' };
    if (CLOSED.has(st.status)) return { ok: false, code: 'stocktake_closed', error: 'لا يمكن العد في جرد مكتمل أو ملغي' };

    const summary = { counted: 0, already_counted: 0, not_in_stocktake: 0, already_committed: 0 };
    const lines = [];
    for (const line of a.counts) {
      const c = stocktakeLive.countByCode(db, st.id, line.code, line.quantity, { capDevices: true, countedBy: a.countedBy });
      summary[c.outcome]++;
      lines.push({
        code: line.code,
        status: c.outcome,
        item_type: c.item ? c.item.item_type : null,
        item_name: c.item ? c.item.item_name : null,
        counted_quantity: c.item && c.counted_quantity !== undefined ? c.counted_quantity : null,
      });
    }

    // عدّادات الجرد + updated_at (راوت الباركود مابيحدّثهمش — الموبايل بيقراهم من sync_stocktakes)
    stocktakeLive.recomputeStats(db, st.id);
    db.prepare(`UPDATE stocktakes SET updated_at = datetime('now', 'localtime') WHERE id = ?`).run(st.id);
    const stats = db.prepare(`SELECT COUNT(*) AS total_items,
        COUNT(CASE WHEN counted_quantity IS NOT NULL THEN 1 END) AS counted_items
      FROM stocktake_items WHERE stocktake_id = ?`).get(st.id);

    const result = {
      stocktake_id: st.id,
      batch_id: a.batchId,
      summary,
      stats: { total_items: stats.total_items, counted_items: stats.counted_items },
      lines,
    };
    db.prepare(`INSERT INTO stocktake_mobile_batches (batch_id, stocktake_id, request_id, counted_by, result_json)
      VALUES (?, ?, ?, ?, ?)`).run(a.batchId, st.id, a.requestId || null, a.countedBy || null, JSON.stringify(result));
    return { ok: true, duplicate: false, result };
  });
  return run();
}

// ───────────────────────────────────────────────────────────────────────────
// التحقق من البايلود (SPEC §3.2): batch_id = UUID، 1–300 سطر، الكود 1–64 حرف،
// الكمية رقم صحيح 1–9999. أي غلط = رفض الدفعة كلها `validation`.
// ───────────────────────────────────────────────────────────────────────────
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_LINES = 300;
const MAX_CODE = 64;
const MAX_QTY = 9999;

/** returns { ok: true, value: { batchId, counts } } | { ok: false, error } */
function validateCountBatch(p) {
  const b = p || {};
  const batchId = typeof b.batch_id === 'string' ? b.batch_id.trim() : '';
  if (!UUID_RE.test(batchId)) return { ok: false, error: 'batch_id لازم يكون UUID' };
  if (!Array.isArray(b.counts) || b.counts.length < 1 || b.counts.length > MAX_LINES) {
    return { ok: false, error: `الدفعة لازم يكون فيها من 1 لـ ${MAX_LINES} سطر` };
  }
  const counts = [];
  for (let i = 0; i < b.counts.length; i++) {
    const l = b.counts[i];
    if (!l || typeof l !== 'object' || Array.isArray(l)) return { ok: false, error: `السطر ${i + 1}: بيانات غير صحيحة` };
    const code = typeof l.code === 'string' ? l.code.trim() : '';
    if (!code || code.length > MAX_CODE) return { ok: false, error: `السطر ${i + 1}: الكود لازم يكون من 1 لـ ${MAX_CODE} حرف` };
    const q = l.quantity;
    if (typeof q !== 'number' || !Number.isInteger(q) || q < 1 || q > MAX_QTY) {
      return { ok: false, error: `السطر ${i + 1}: الكمية لازم تكون رقم صحيح من 1 لـ ${MAX_QTY}` };
    }
    counts.push({ code, quantity: q });
  }
  return { ok: true, value: { batchId, counts } };
}

const HTTP_OF = { validation: 400, mobile_only: 403, stocktake_not_found: 404, wrong_branch: 409, stocktake_closed: 409 };

/**
 * جسم راوت `POST stocktakes/:id/count-batch` (db.js) — الصلاحيات والترخيص اتفحصوا في
 * الحارس المركزي قبل كده (نفس صلاحية راوت الباركود). للموبايل بس: الجلسة لازم تكون
 * جلسة طلب موبايل (main/mobile-request-handlers.js createSystemSession + setSessionMeta).
 * returns { status, body }
 */
function countBatchRoute(db, session, stocktakeId, payload, branchId) {
  const fail = (code, error) => ({ status: HTTP_OF[code] || 400, body: { error, error_code: code } });
  const meta = session && session.isSystem ? session.mobileRequest : null;
  if (!meta) return fail('mobile_only', 'العملية دي من الموبايل بس');
  const v = validateCountBatch(payload);
  if (!v.ok) return fail('validation', v.error);
  const countedBy = String(meta.requested_by_name || '').trim() || session.username;
  const r = applyCountBatch(db, {
    stocktakeId, batchId: v.value.batchId, counts: v.value.counts,
    requestId: meta.id || null, countedBy, branchId,
  });
  if (!r.ok) return fail(r.code, r.error);
  return { status: 200, body: { ok: true, duplicate: r.duplicate, result: r.result } };
}

module.exports = {
  DDL, ensureStocktakeMobileBatchesTable, getBatchResult, applyCountBatch, ownsStocktake, OUTCOMES,
  validateCountBatch, countBatchRoute, UUID_RE, MAX_LINES, MAX_CODE, MAX_QTY,
};

