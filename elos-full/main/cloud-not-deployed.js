// ═══════════════════════════════════════════════════════════════════════════
// main/cloud-not-deployed.js — «السحابة لسه ماتحدّثتش» (MEDIUM-1، مراجعة 4.1.0)
// ───────────────────────────────────────────────────────────────────────────
// ديسكتوب 4.1.0 ممكن يوصل للمحل قبل ما SQL الـP1/P3/P4 أو ملفات البروكسي تتنشر.
// ساعتها الرفع على جدول جديد (sync_kpis، sync_held_invoices، sync_member_permissions،
// sync_client_payment_allocations، sync_inventory_cost_changes، sync_safe_month_closings …)
// بيرجع 400 table_not_allowed (البروكسي) أو 404 (endpoint/جدول مش موجود) أو رسالة
// Supabase «Could not find the table» / «relation … does not exist».
//
// ده مش خطأ مزامنة: مايتعدّش في sync_errors_24h، ومايتسجّلش كل دورة. القاعدة الموحّدة:
//   • backoff ساعة للجدول ده بس (باقي المزامنة شغّالة عادي)
//   • سطر لوج واحد لكل جدول (لحد ما يرجع يشتغل)
//   • مفيش recordError
// كل مسارات الرفع الجديدة بتستخدم نفس الـgate (singleton) فالسلوك واحد.
// ═══════════════════════════════════════════════════════════════════════════
'use strict';

const BACKOFF_MS = 60 * 60 * 1000;

// جداول الرفع الجديدة في 4.1.0 (P1/P3/P4) — الجداول القديمة مابتعدّيش على الـgate:
// 404/table_not_allowed عليها خطأ حقيقي (بروكسي غلط) لازم يبان.
const NEW_CLOUD_TABLES = new Set([
  'sync_kpis', 'sync_safe_month_closings', 'sync_client_payment_allocations', 'sync_inventory_cost_changes',
  'sync_member_permissions', 'sync_held_invoices',
  // الجرد للموبايل (docs/cloud-migrations/2026-11-17-stocktake.sql)
  'sync_stocktakes',
  // يومية التحويلات (docs/cloud-migrations/2026-12-03-transfer-shift-closings.sql)
  'sync_transfer_shift_closings', 'sync_transfer_shift_closing_lines',
]);

const TABLE_MSG_RE = /table_not_allowed|unknown[ _]table|could not find the table|relation .* does not exist|PGRST205|42P01/i;

/** الخطأ ده معناه إن الجدول/الـendpoint لسه مش متنشر في السحابة؟ */
function isCloudNotDeployed(err) {
  if (!err) return false;
  const status = Number(err.status) || 0;
  const msg = String((err && err.message) || '') + ' ' + String((err && err.body && err.body.error) || '');
  if (TABLE_MSG_RE.test(msg)) return status === 0 || status === 400 || status === 404 || status >= 500;
  // 404 من غير رسالة معروفة = بروكسي أقدم مالوش الـendpoint (مثلاً /api/members)
  return status === 404;
}

function createGate(opts) {
  opts = opts || {};
  const now = opts.now || (() => Date.now());
  const log = opts.log || ((m) => { try { console.log('[CLOUD]', m); } catch (_) { /* EPIPE */ } });
  const backoffMs = opts.backoffMs || BACKOFF_MS;
  const until = new Map();   // table → ms
  const logged = new Set();  // table — سطر واحد لحد ما يرجع يشتغل

  return {
    BACKOFF_MS: backoffMs,
    /** الجدول ده في فترة الـbackoff؟ */
    blocked(table, t) { const u = until.get(table); return !!u && u > (t == null ? now() : t); },
    /** لو الخطأ «مش متنشر»: يعلّم الـbackoff ويرجّع true (والمنادي مايعملش recordError) */
    note(table, err, t) {
      if (!isCloudNotDeployed(err)) return false;
      const at = (t == null ? now() : t) + backoffMs;
      until.set(table, at);
      if (err && typeof err === 'object') { try { err.cloudNotDeployed = true; } catch (_) { /* frozen */ } }
      if (!logged.has(table)) {
        logged.add(table);
        log(`${table}: السحابة لسه ماتحدّثتش (${(err && err.message) || err}) — هنجرّب تاني بعد ساعة`);
      }
      return true;
    },
    /** رفع نجح → نشيل الـbackoff ونسمح بلوج جديد لو رجع */
    clear(table) { until.delete(table); logged.delete(table); },
    until(table) { return until.get(table) || 0; },
    _reset() { until.clear(); logged.clear(); },
  };
}

/** خطأ «متأجّل» بيترمي من غير طلب شبكة أثناء الـbackoff */
function blockedError(table) {
  const e = new Error(`${table}: cloud_not_deployed (backoff)`);
  e.cloudNotDeployed = true;
  e.status = 0;
  return e;
}

const gate = createGate();

module.exports = { isCloudNotDeployed, createGate, blockedError, gate, BACKOFF_MS, NEW_CLOUD_TABLES };

