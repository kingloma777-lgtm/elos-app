// ═══════════════════════════════════════════════════════════════════════════
// main/stocktake-handlers.js — أنواع طابور الموبايل للجرد بالباركود
// ───────────────────────────────────────────────────────────────────────────
// SPEC-mobile-update-Z-stocktake.md §3.2. على نفس نموذج main/held-invoice-handlers.js:
// الملف بيصدّر {TYPES, PROBES, NO_RERUN, apply} وmobile-request-handlers.js بيدمجهم.
//
//   stocktake_open         ← راوت POST stocktakes نفسه (requireAdmin + «جرد مفتوح واحد للمخزن»)
//                            بالجلسة المنتحَلة. فيه جرد مفتوح للمخزن → applied + تحذير already_open.
//   stocktake_count_batch  ← راوت POST stocktakes/:id/count-batch (db/stocktake-mobile.js):
//                            قاعدة العدّ المشتركة بسقف الجهاز = 1، transaction واحدة، idempotent بـ batch_id.
//
// الموبايل «أعمى»: local_result فيه المعدود بس — مفيش كمية سيستم ولا فرق ولا تكلفة.
// الاتنين للمالك/المدير بس (مش في SALESPERSON_TYPES) والاتنين في NO_RERUN.
// ═══════════════════════════════════════════════════════════════════════════
'use strict';

const stocktakeMobile = require('../db/stocktake-mobile');

const T = Object.freeze({
  OPEN: 'stocktake_open',
  COUNT: 'stocktake_count_batch',
});
const TYPES = Object.freeze([T.OPEN, T.COUNT]);
const TYPE_SET = new Set(TYPES);

// إعادة open لو مش عارفين = الراوت نفسه بيرفض جرد تاني لنفس المخزن (آمنة)، بس الدفعة
// = عدّ مكرّر → الاتنين يتفحصوا بالمسبار، ولو المسبار «مش عارف» → مراجعة يدوية.
const NO_RERUN = Object.freeze(TYPES.slice());

const posInt = (v) => {
  const n = typeof v === 'number' ? v : (typeof v === 'string' && /^\d+$/.test(v.trim()) ? Number(v) : NaN);
  return Number.isSafeInteger(n) && n > 0 ? n : 0;
};
const str = (v) => (v === null || v === undefined) ? '' : String(v).trim();

const rejected = (error, errorCode) => ({ state: 'rejected', localResult: null, warnings: null, error, errorCode: errorCode || null });
const applied = (localResult, warnings) => ({
  state: warnings && warnings.length ? 'applied_with_warnings' : 'applied',
  localResult: localResult || null,
  warnings: warnings && warnings.length ? warnings : null,
  error: null, errorCode: null,
});

/** الجرد المفتوح (in_progress) للمخزن — أرقام المخازن فريدة بين الفروع (Migration 140) */
function openStocktakeOf(db, warehouseId) {
  return db.prepare(`SELECT id, stocktake_no FROM stocktakes WHERE warehouse_id = ? AND status = 'in_progress' ORDER BY id DESC LIMIT 1`).get(warehouseId) || null;
}
function totalItemsOf(db, stocktakeId) {
  return db.prepare('SELECT COUNT(*) AS n FROM stocktake_items WHERE stocktake_id = ?').get(stocktakeId).n;
}
function openResult(db, st, alreadyOpen) {
  return { stocktake_id: st.id, stocktake_no: st.stocktake_no, total_items: totalItemsOf(db, st.id), already_open: !!alreadyOpen };
}

const ALREADY_OPEN_MSG = 'فيه جرد مفتوح للمخزن ده بالفعل';
const ALREADY_APPLIED_MSG = 'الدفعة دي اتعدّت قبل كده — ماتعدّتش تاني';
const OUTCOME_MSG = {
  already_counted: (n) => `${n} جهاز اتعدّ قبل كده — ماتزادش`,
  not_in_stocktake: (n) => `${n} كود مش في الجرد ده`,
  already_committed: (n) => `${n} صنف اترحّل قبل كده — ماتعدّش`,
};

// ───────────────────────────────────────────────────────────────────────────
// المسابر (نفس عقد mobile-request-handlers.PROBES): (db, payload, since) →
//   {found:true, id, localResult?} | {found:false} | {unknown:true}
// localResult (اختياري): الـinbox بيرجّعه للموبايل بدل {id, already_applied} — الموبايل
// محتاج نتيجة كل سطر في الدفعة، مش رقم بس.
// ───────────────────────────────────────────────────────────────────────────
const PROBES = {
  [T.OPEN](db, p) {
    const wh = posInt(p && p.warehouse_id);
    if (!wh) return { found: false }; // التنفيذ هيرفض validation
    const st = openStocktakeOf(db, wh);
    return st ? { found: true, id: st.id, localResult: openResult(db, st, true) } : { found: false };
  },
  [T.COUNT](db, p) {
    const batchId = str(p && p.batch_id);
    if (!stocktakeMobile.UUID_RE.test(batchId)) return { found: false }; // التنفيذ هيرفض validation
    const stored = stocktakeMobile.getBatchResult(db, batchId); // جدول ناقص → يرمي → unknown (probeRequest)
    return stored ? { found: true, id: stored.stocktake_id, localResult: stored } : { found: false };
  },
};

function routeBody(r) { return (r && r.body) || {}; }
function routeOk(r) {
  const b = routeBody(r);
  return !!r && r.status < 400 && b.ok !== false && b.success !== false && !b.error;
}
function routeMsg(r) { const b = routeBody(r); return b.error || b.message || ('HTTP ' + (r ? r.status : '?')); }

async function applyOpen(reqRow, sessionId, h) {
  const p = reqRow.payload || {};
  const wh = posInt(p.warehouse_id);
  if (!wh) return rejected('warehouse_id مطلوب', 'validation');
  const body = { warehouse_id: wh };
  if (str(p.notes)) body.notes = str(p.notes).slice(0, 500);

  const r = await h.callLocalRoute('stocktakes', body, sessionId, 'POST');
  const b = routeBody(r);
  if (routeOk(r) && b.stocktake_id) {
    return applied({ stocktake_id: b.stocktake_id, stocktake_no: b.stocktake_no, total_items: b.total_items, already_open: false });
  }
  // الراوت رفض لأن فيه جرد مفتوح للمخزن (400) → مش رفض: الموبايل ياخد الجرد المفتوح
  // (الفحص بعد الراوت عمداً: requireAdmin والمخزن بيتفحصوا الأول زي الديسكتوب بالظبط)
  if (r && r.status === 400) {
    const st = openStocktakeOf(h.db, wh);
    if (st) return applied(openResult(h.db, st, true), [{ code: 'already_open', existing_id: st.id, message: ALREADY_OPEN_MSG }]);
  }
  const code = b.error_code || (r && r.status === 403 ? 'forbidden' : r && r.status === 404 ? 'warehouse_not_found' : 'route_error');
  return rejected(routeMsg(r), code);
}

async function applyCount(reqRow, sessionId, h) {
  const p = reqRow.payload || {};
  const sid = posInt(p.stocktake_id);
  if (!sid) return rejected('stocktake_id مطلوب', 'validation');
  // الراوت بيتحقق من باقي البايلود (batch_id/counts) — db/stocktake-mobile.js validateCountBatch
  const r = await h.callLocalRoute(`stocktakes/${sid}/count-batch`, { batch_id: p.batch_id, counts: p.counts }, sessionId, 'POST');
  const b = routeBody(r);
  if (!routeOk(r) || !b.result) {
    let code = b.error_code || null;
    if (!code && r && r.status === 404) code = 'unsupported_type'; // الراوت نفسه مش موجود
    if (!code && r && r.status === 403) code = 'forbidden';
    return rejected(routeMsg(r), code || 'route_error');
  }
  const res = b.result;
  if (b.duplicate) {
    return applied(res, [{ code: 'already_applied', existing_id: res.batch_id, message: ALREADY_APPLIED_MSG }]);
  }
  const warnings = [];
  for (const k of ['already_counted', 'not_in_stocktake', 'already_committed']) {
    const n = res.summary && res.summary[k];
    if (n > 0) warnings.push({ code: k, message: OUTCOME_MSG[k](n) });
  }
  return applied(res, warnings);
}

/**
 * ينفّذ طلب stocktake_* واحد. عمره ما بيرمي لأخطاء الراوت.
 * @param h { db, callLocalRoute(route, payload, sessionId, method), log? }
 */
async function apply(reqRow, sessionId, h) {
  const type = reqRow && reqRow.type;
  const log = (h && h.log) || (() => {});
  if (!TYPE_SET.has(type)) return rejected('نوع طلب غير مدعوم: ' + type, 'unsupported_type');
  const out = type === T.OPEN ? await applyOpen(reqRow, sessionId, h) : await applyCount(reqRow, sessionId, h);
  if (out.state === 'rejected') log(`Mobile request rejected: ${type} — ${out.errorCode || ''} ${out.error}`);
  else log(`Mobile request ${out.state}: ${type} (stocktake ${out.localResult && out.localResult.stocktake_id})`);
  return out;
}

module.exports = {
  TYPES, PROBES, NO_RERUN, apply,
  STOCKTAKE_TYPES: TYPE_SET,
  __test: { posInt, openStocktakeOf },
};

