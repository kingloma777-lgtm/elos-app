// ═══════════════════════════════════════════════════════════════════════════
// main/held-invoice-handlers.js — أنواع طابور الموبايل للفاتورة المعلّقة (P4 — T3)
// ───────────────────────────────────────────────────────────────────────────
// التصميم: docs/v5/P4-held-invoices-design.md §7 (التسجيل + المسابر) + «تسوية مع P3» بند 7.
// الملف ده بيصدّر {ROUTES, DYNAMIC_ROUTES, PROBES, NO_RERUN, TYPES, apply} والمايسترو
// بيدمجهم في main/mobile-request-handlers.js بسطر واحد (D2 ماسك الملف).
//
// ليه apply خاص بدل المسار العام في mobile-request-handlers.apply():
//   • المسار العام بيرفض أي نوع ديناميكي من غير ticket_id (الإلغاء/التمديد بـ held_id).
//   • المسار العام بيرجّع local_result = {id, short_code, …} — الموبايل محتاج
//     {held_id, number, qr_token, expires_at, total} عشان «اتسجلت H-0042» فوراً.
//   • المسار العام بيحط httpStatus، والـ inbox بيقلب أي 409 لطلب مشبوه لـ already_applied —
//     هنا 409 معناها being_paid / already_final / extend_limit (رفض حقيقي بكود ثابت).
//   • كود الرفض (error_code من الراوت) لازم يوصل للبائع زي ما هو (القسم 7).
//
// الجلسة: المنتحَلة من D2 (createSystemSession/setSessionMeta) — اتحسبت قبل apply،
// والعضو الموقوف اترفض هناك. member_inactive هنا خط دفاع تاني (التصميم A6/V0).
// ═══════════════════════════════════════════════════════════════════════════
'use strict';

const fs = require('fs');
const path = require('path');

const T = Object.freeze({
  CREATE: 'held_invoice_create',
  CANCEL: 'held_invoice_cancel',
  EXTEND: 'held_invoice_extend',
  PURCHASE: 'held_purchase_create',
});

// الشراء من البائع (T4 — db/held-purchases.js) لو الموديول مش موجود في النسخة دي، النوع
// مايتعلنش في supportedTypes → البروكسي يسيب الطلب pending بدل ما نرفضه.
function purchasesAvailable() {
  try { return fs.existsSync(path.join(__dirname, '..', 'db', 'held-purchases.js')); } catch (_) { return false; }
}

const heldIdOf = (p) => {
  const n = parseInt(p && p.held_id, 10);
  return Number.isInteger(n) && n > 0 ? n : 0;
};
const str = (v) => (v === null || v === undefined) ? '' : String(v).trim();
const hit = (row) => (row ? { found: true, id: row.id } : { found: false });

function buildTables(withPurchases) {
  const ROUTES = { [T.CREATE]: 'held-invoices' };
  if (withPurchases) ROUTES[T.PURCHASE] = 'held-purchases';
  // held_id = 0 → الراوت بيدوّر بالـ client_request_id بتاع الـ create (الديسكتوب كان مقفول
  // والموبايل لسه ماعرفش الرقم — التصميم §17 «الديسكتوب مقفول»).
  const DYNAMIC_ROUTES = {
    [T.CANCEL]: (p) => ({ route: `held-invoices/${heldIdOf(p)}/cancel`, method: 'POST' }),
    [T.EXTEND]: (p) => ({ route: `held-invoices/${heldIdOf(p)}/extend`, method: 'POST' }),
  };
  const TYPES = Object.keys(ROUTES).concat(Object.keys(DYNAMIC_ROUTES));
  return { ROUTES, DYNAMIC_ROUTES, TYPES };
}

const built = buildTables(purchasesAvailable());
const ROUTES = built.ROUTES;
const DYNAMIC_ROUTES = built.DYNAMIC_ROUTES;
const TYPES = Object.freeze(built.TYPES.slice());
const TYPE_SET = new Set(Object.values(T));

// إعادة تنفيذ create = حجز مكرّر؛ cancel/extend مش فلوس بس attempts>1 لازم يتفحص بالمسبار.
// (isMoneyRequest = لأ للأربعة — الفلوس بتتحرّك عند الكاشير بس.)
const NO_RERUN = Object.freeze(Object.values(T));

// ───────────────────────────────────────────────────────────────────────────
// المسابر (نفس عقد mobile-request-handlers.PROBES): (db, payload, since) →
//   {found:true, id} | {found:false} | {unknown:true} — أي خطأ SQL بيتلقط برّه (probeRequest).
// ───────────────────────────────────────────────────────────────────────────
function findTarget(db, p) {
  const id = heldIdOf(p);
  if (id) return db.prepare('SELECT * FROM held_invoices WHERE id = ?').get(id) || null;
  const cr = str(p.client_request_id);
  if (cr) return db.prepare('SELECT * FROM held_invoices WHERE client_request_id = ?').get(cr) || null;
  return undefined; // مفيش مفتاح أصلاً
}

const PROBES = {
  // مفتاح طبيعي أكيد: UNIQUE(client_request_id)
  [T.CREATE](db, p) {
    const cr = str(p.client_request_id);
    if (!cr) return { unknown: true };
    return hit(db.prepare(`SELECT id FROM held_invoices WHERE client_request_id = ? AND kind = 'sale'`).get(cr));
  },
  [T.PURCHASE](db, p) {
    const cr = str(p.client_request_id);
    if (!cr) return { unknown: true };
    return hit(db.prepare(`SELECT id FROM held_invoices WHERE client_request_id = ? AND kind = 'purchase'`).get(cr));
  },
  [T.CANCEL](db, p) {
    const h = findTarget(db, p);
    if (h === undefined) return { unknown: true };
    if (!h) return { found: false }; // الراوت هيرفض not_found بنفسه
    return h.status === 'cancelled' && h.cancel_source === 'mobile' ? { found: true, id: h.id } : { found: false };
  },
  [T.EXTEND](db, p, since) {
    const h = findTarget(db, p);
    if (h === undefined) return { unknown: true };
    if (!h) return { found: false };
    return hit(db.prepare(`SELECT id FROM held_invoice_events WHERE held_invoice_id = ? AND event = 'extended'
      AND actor_source = 'mobile' AND created_at >= ? ORDER BY id DESC LIMIT 1`).get(h.id, since));
  },
};

// ───────────────────────────────────────────────────────────────────────────
// member_inactive (خط دفاع تاني — D2 بيرفض قبل كده)
// ───────────────────────────────────────────────────────────────────────────
function memberStatus(db, userId) {
  if (!db || !userId) return null;
  try {
    if (!db.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'cloud_members'`).get()) return null;
    const r = db.prepare('SELECT status FROM cloud_members WHERE user_id = ?').get(String(userId).toLowerCase());
    return r ? r.status : null;
  } catch (_) { return null; }
}

const MEMBER_INACTIVE_MSG = 'حسابك موقوف — كلّم المالك';

const rejected = (error, errorCode) => ({ state: 'rejected', localResult: null, warnings: null, error, errorCode: errorCode || null });
const applied = (localResult, warnings) => ({
  state: warnings && warnings.length ? 'applied_with_warnings' : 'applied',
  localResult: localResult || null,
  warnings: warnings && warnings.length ? warnings : null,
  error: null, errorCode: null,
});

/** الرد الفوري للموبايل (التصميم §7: local_result) — مفيش تكلفة ولا تليفون */
function localResultOf(type, b) {
  const id = b.id != null ? b.id : (b.held_id != null ? b.held_id : null);
  const base = { id, held_id: id };
  if (type === T.CREATE || type === T.PURCHASE) {
    return Object.assign(base, {
      number: b.number != null ? b.number : null,
      branch_id: b.branch_id != null ? b.branch_id : null,
      qr_token: b.qr_token != null ? b.qr_token : null,
      expires_at: b.expires_at != null ? b.expires_at : null,
      total: b.total != null ? b.total : null,
      status: b.status || 'open',
    });
  }
  if (type === T.CANCEL) return Object.assign(base, { number: b.number != null ? b.number : null, status: b.status || 'cancelled' });
  return Object.assign(base, { expires_at: b.expires_at != null ? b.expires_at : null, extend_count: b.extend_count != null ? b.extend_count : null });
}

function emitChanged(info) {
  try { require('./held-sync').notifyChanged(info); } catch (_) { /* كماليات */ }
}

/**
 * ينفّذ طلب held_* واحد. عمره ما بيرمي لأخطاء الراوت.
 * @param reqRow صف الطلب ({id, type, payload, client_request_id, requested_by_*})
 * @param sessionId الجلسة المنتحَلة (D2)
 * @param h { db, callLocalRoute(route, payload, sessionId, method), log? }
 */
async function apply(reqRow, sessionId, h) {
  const type = reqRow && reqRow.type;
  const log = (h && h.log) || (() => {});
  if (!TYPE_SET.has(type)) return rejected('نوع طلب غير مدعوم: ' + type, 'unsupported_type');

  const st = memberStatus(h && h.db, reqRow.requested_by_user_id);
  if (st && st !== 'active') {
    log(`Mobile request rejected: ${type} — member_inactive`);
    return rejected(MEMBER_INACTIVE_MSG, 'member_inactive');
  }

  const p = Object.assign({}, reqRow.payload || {});
  let route = ROUTES[type];
  let method = 'POST';
  if (!route && DYNAMIC_ROUTES[type]) {
    if (!heldIdOf(p) && !str(p.client_request_id)) return rejected('held_id أو client_request_id مطلوب', 'validation');
    const r = DYNAMIC_ROUTES[type](p);
    route = r.route;
    method = r.method;
  }
  if (!route) return rejected('الشراء من البائع مش متاح في النسخة دي من البرنامج', 'unsupported_type');

  // create: الـ client_request_id بتاع الطلب هو مفتاح الـ idempotency (والمسبار)
  if ((type === T.CREATE || type === T.PURCHASE) && !str(p.client_request_id) && str(reqRow.client_request_id)) {
    p.client_request_id = str(reqRow.client_request_id);
  }

  const r = await h.callLocalRoute(route, p, sessionId, method);
  const b = (r && r.body) || {};
  const ok = r && r.status < 400 && b.ok !== false && b.success !== false && !b.error;
  if (!ok) {
    let code = b.error_code || null;
    if (!code && r && r.status === 404) code = 'unsupported_type'; // الراوت نفسه مش موجود
    const msg = b.error || b.message || ('HTTP ' + (r ? r.status : '?'));
    log(`Mobile request rejected: ${type} — ${code || ''} ${msg}`);
    // من غير httpStatus عمداً: 409 هنا رفض حقيقي، مش «اتنفّذ قبل كده» (looksAlreadyApplied)
    return rejected(msg, code || 'route_error');
  }

  const lr = localResultOf(type, b);
  const warnings = b.duplicate
    ? [{ code: 'already_applied', existing_id: lr.held_id, message: 'الفاتورة دي اتسجلت قبل كده بنفس الطلب — مفيش حجز تاني' }]
    : null;
  emitChanged({
    id: lr.held_id, number: lr.number || null, kind: type === T.PURCHASE ? 'purchase' : 'sale',
    source: 'mobile', type, seller: reqRow.requested_by_name || null,
  });
  log(`Mobile request applied: ${type} (held ${lr.held_id}${lr.number ? ' ' + lr.number : ''})${warnings ? ' duplicate' : ''}`);
  return applied(lr, warnings);
}

module.exports = {
  TYPES, ROUTES, DYNAMIC_ROUTES, PROBES, NO_RERUN, apply,
  HELD_TYPES: TYPE_SET,
  __test: { buildTables, localResultOf, memberStatus, purchasesAvailable, heldIdOf },
};

