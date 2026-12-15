// ═══════════════════════════════════════════════════════════════════════════
// main/mobile-request-handlers.js — تنفيذ طلبات الموبايل محلياً + مسابر «اتنفّذ قبل كده؟»
// ───────────────────────────────────────────────────────────────────────────
// اتنقل من supabase-sync.js (processMobileRequests) **من غير تغيير سلوك** في
// التنفيذ نفسه، مع فرق واحد مقصود (P0 — docs/v5/P0-safe-queue-design.md 4.7):
// النجاح الجزئي بقى `applied_with_warnings` بدل `applied` الصامت أو `rejected`
// الكاذب. قاعدة: **أي خطوة حرّكت فلوس أو مخزون = مش rejected**.
//
// الدوال هنا ماتعرفش حاجة عن الشبكة ولا البروكسي: بترجّع نتيجة، والـ inbox
// (main/mobile-inbox.js) هو اللي بيسجّلها في اللوج المحلي ويقفلها على السيرفر.
// ═══════════════════════════════════════════════════════════════════════════

'use strict';

const crypto = require('crypto');

const MOBILE_REQUEST_ROUTES = {
  device_add: 'inventory-add',
  purchase_invoice: 'purchase-invoices',
  accessory_create: 'accessories',
  repair_part_create: 'repair-parts',
  supplier_payment: 'suppliers-payment',
  repair_ticket_add: 'repairs',
  // إضافة موظف من الموبايل (طلب الموظفين — أغسطس 2026). النوع لازم يكون
  // متضاف في قيد mobile_requests_type_check (migration 2026-08-29).
  employee_add: 'employee-add',
};

// أنواع بمسارات ديناميكية (فيها id التذكرة من الـ payload) و/أو method غير POST.
// ticket_id هنا = الـ id المحلي في SQLite (الموبايل واخده من sync_repair_tickets.local_id).
const MOBILE_DYNAMIC_ROUTES = {
  repair_status_update: (p) => ({ route: `repairs/${p.ticket_id}/status`, method: 'PUT' }),
  repair_cost_update: (p) => ({ route: `repairs/${p.ticket_id}/total_cost`, method: 'PUT' }),
  repair_payment_add: (p) => ({ route: `repairs/${p.ticket_id}/payments`, method: 'POST' }),
  repair_part_reserve: (p) => ({ route: `repairs/${p.ticket_id}/parts/reserve`, method: 'POST' }),
};

// 🧾 P4: أنواع الفاتورة المعلّقة (main/held-invoice-handlers.js) — بتدخل قبل SUPPORTED_TYPES
//    عشان البروكسي يسلّمها للنسخة دي بس.
const held = require('./held-invoice-handlers');
Object.assign(MOBILE_REQUEST_ROUTES, held.ROUTES);
Object.assign(MOBILE_DYNAMIC_ROUTES, held.DYNAMIC_ROUTES);

// 📋 الجرد بالباركود من الموبايل (main/stocktake-handlers.js) — apply خاص بيه (local_result
//    بنتيجة كل سطر)، فمش في MOBILE_REQUEST_ROUTES؛ بيدخل SUPPORTED_TYPES بس.
const stocktake = require('./stocktake-handlers');

// الأنواع اللي النسخة دي بتعرف تنفّذها — بتتبعت للبروكسي (`supportedTypes`) عشان
// نوع جديد (P4) مايتسلّمش لنسخة مالهاش راوت ليه.
const SUPPORTED_TYPES = Object.freeze(
  Object.keys(MOBILE_REQUEST_ROUTES)
    .concat(Object.keys(MOBILE_DYNAMIC_ROUTES))
    .concat(['repair_part_supplier_add', 'wallet_transfer', 'full_sync'])
    .concat(stocktake.TYPES)
);

// الأنواع المسموحة لحساب البائع (Fable H1 — P4). أي نوع تاني (حتى full_sync) للمالك/المدير بس،
// حتى لو يوزر الديسكتوب المربوط بالبائع admin. الطلب من غير type = مرفوض برضه.
const SALESPERSON_TYPES = Object.freeze(new Set(['held_invoice_create', 'held_invoice_cancel', 'held_invoice_extend', 'held_purchase_create']));

function routeOk(r) {
  return r.status < 400 && r.body && r.body.success !== false && !r.body.error;
}
function routeMsg(r) {
  return (r.body && (r.body.error || r.body.message)) || ('HTTP ' + r.status);
}

function payloadHash(payload) {
  try { return crypto.createHash('sha1').update(JSON.stringify(payload || {})).digest('hex'); } catch (_) { return null; }
}

// ───────────────────────────────────────────────────────────────────────────
// الأنواع اللي فيها فلوس: لو مش قادرين نتأكد إنها اتنفّذت قبل كده → **مانعيدش**
// (قرار 5: rejected/needs_manual_check + إشعار). repair_ticket_add بعربون = فلوس برضه.
// ───────────────────────────────────────────────────────────────────────────
function isMoneyRequest(type, payload) {
  const p = payload || {};
  switch (type) {
    case 'supplier_payment':
    case 'repair_payment_add':
    case 'purchase_invoice':
    case 'repair_part_supplier_add':
      return true;
    case 'device_add':
      return Number(p.paid_now) > 0;
    case 'repair_ticket_add':
      return Number(p.deposit_amount) > 0;
    default:
      return false;
  }
}

// أنواع مش فلوس لكن إعادة تنفيذها مش آمنة لو مش عارفين إنها اتنفّذت (Fable M1c):
//   repair_status_update/repair_cost_update — بتسجّل history وممكن ترجّع حالة اتغيّرت بعدها
//   repair_part_reserve — بتحجز مخزون تاني
//   repair_ticket_add — تذكرة مكرّرة للعميل (ورقم تذكرة تاني)
const NO_RERUN_TYPES = new Set(['repair_status_update', 'repair_cost_update', 'repair_part_reserve', 'repair_ticket_add']);

// المسبار رجّع unknown → نوقف ونطلب مراجعة يدوية بدل إعادة التنفيذ؟
function needsManualCheckIfUnknown(type, payload) {
  return isMoneyRequest(type, payload) || NO_RERUN_TYPES.has(type);
}

// أخطاء «موجود بالفعل» من الراوت نفسه — لما الطلب مشبوه (attempts > 1) معناها
// إن المحاولة السابقة نجحت، فبتتحوّل applied_with_warnings/already_applied
const ALREADY_RE = /موجود بالفعل|موجود مسبقاً|نفس الحالة الجديدة|معاملة مشابهة|already exists|duplicate/i;
function looksAlreadyApplied(result) {
  if (!result || result.state !== 'rejected') return false;
  if (result.httpStatus === 409) return true;
  return ALREADY_RE.test(String(result.error || ''));
}

// ───────────────────────────────────────────────────────────────────────────
// المسابر (القسم 4.3): (db, payload, since) → {found:true, id} | {found:false} | {unknown:true}
//   since = وقت محلي 'YYYY-MM-DD HH:MM:SS' (أول حجز ناقص دقيقة أمان)
//   أي خطأ SQL (عمود ناقص في قاعدة قديمة) = unknown — عمرها ما بترمي.
// ───────────────────────────────────────────────────────────────────────────
const num = (v) => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v))) ? null : Number(v);
const str = (v) => (v === null || v === undefined) ? '' : String(v).trim();
const hit = (row) => row ? { found: true, id: row.id } : { found: false };

// «مورد جديد» من جوه فاتورة التوريد على الموبايل (ملاحظة الموظفين 11-05): الطلب بيجي
// بـ new_supplier {name, phone} من غير supplier_id. بندوّر بالاسم الأول (إعادة المحاولة
// أو مورد موجود بنفس الاسم = نفس المورد، مش نسخة تانية).
const newSupplierName = (p) => str(p && p.new_supplier && p.new_supplier.name).slice(0, 100);
function findSupplierByName(db, name) {
  if (!name) return null;
  try {
    return db.prepare(`SELECT id FROM suppliers WHERE lower(trim(name)) = lower(?) ORDER BY id LIMIT 1`).get(name) || null;
  } catch (_) { return null; }
}

const PROBES = {
  device_add(db, p, since) {
    const imeis = [str(p.imei1), str(p.imei2)].filter(Boolean);
    if (imeis.length) {
      const ph = imeis.map(() => '?').join(',');
      return hit(db.prepare(
        `SELECT id FROM devices WHERE (imei1 IN (${ph}) OR imei2 IN (${ph}))
           AND (status NOT IN ('sold','archived','scrapped','returned') OR created_at >= ?)
         ORDER BY id DESC LIMIT 1`
      ).get(...imeis, ...imeis, since));
    }
    if (str(p.short_code)) {
      return hit(db.prepare('SELECT id FROM devices WHERE short_code = ? ORDER BY id DESC LIMIT 1').get(str(p.short_code)));
    }
    if (!str(p.model)) return { unknown: true };
    return hit(db.prepare(
      `SELECT id FROM devices WHERE IFNULL(type,'') = ? AND model = ? AND created_at >= ? ORDER BY id DESC LIMIT 1`
    ).get(str(p.type), str(p.model), since));
  },

  wallet_transfer(db, p) {
    if (!str(p.dedupe_hash)) return { unknown: true };
    return hit(db.prepare('SELECT id FROM wallet_sms_transfers WHERE dedupe_hash = ?').get(str(p.dedupe_hash)));
  },

  repair_ticket_add(db, p, since) {
    const model = str(p.device_model);
    const phone = str(p.customer_phone);
    const name = str(p.customer_name);
    if (!phone && !name) return { unknown: true };
    const row = phone
      ? db.prepare(`SELECT id FROM repair_tickets WHERE customer_phone = ? AND IFNULL(device_model,'') = ? AND created_at >= ? ORDER BY id DESC LIMIT 1`).get(phone, model, since)
      : db.prepare(`SELECT id FROM repair_tickets WHERE customer_name = ? AND IFNULL(device_model,'') = ? AND created_at >= ? ORDER BY id DESC LIMIT 1`).get(name, model, since);
    return hit(row);
  },

  repair_status_update(db, p) {
    const t = db.prepare('SELECT id, status FROM repair_tickets WHERE id = ?').get(parseInt(p.ticket_id, 10) || 0);
    if (!t || !str(p.status)) return { found: false }; // الراوت هيرفض بنفسه
    return t.status === str(p.status) ? { found: true, id: t.id } : { found: false };
  },

  repair_cost_update(db, p) {
    const want = num(p.total_cost);
    if (want === null) return { found: false };
    const t = db.prepare('SELECT id, total_cost FROM repair_tickets WHERE id = ?').get(parseInt(p.ticket_id, 10) || 0);
    if (!t) return { found: false };
    return Math.abs(Number(t.total_cost || 0) - want) < 0.005 ? { found: true, id: t.id } : { found: false };
  },

  repair_payment_add(db, p, since) {
    const amount = num(p.amount);
    const tid = parseInt(p.ticket_id, 10) || 0;
    if (!tid || amount === null) return { unknown: true };
    return hit(db.prepare(
      `SELECT id FROM repair_payments WHERE ticket_id = ? AND abs(amount - ?) < 0.005 AND created_at >= ? ORDER BY id DESC LIMIT 1`
    ).get(tid, amount, since));
  },

  repair_part_reserve(db, p, since) {
    const tid = parseInt(p.ticket_id, 10) || 0;
    const pid = parseInt(p.part_id, 10) || 0;
    if (!tid || !pid) return { unknown: true };
    return hit(db.prepare(
      `SELECT id FROM repair_ticket_parts WHERE ticket_id = ? AND part_id = ? AND created_at >= ? ORDER BY id DESC LIMIT 1`
    ).get(tid, pid, since));
  },

  repair_part_supplier_add(db, p, since) {
    const pid = parseInt(p.part_id, 10) || 0;
    const qty = num(p.qty);
    if (!pid || qty === null) return { unknown: true };
    return hit(db.prepare(
      `SELECT id FROM repair_parts_movements WHERE part_id = ? AND type = 'in' AND abs(qty - ?) < 0.0001
         AND abs(unit_cost - ?) < 0.005 AND created_at >= ? ORDER BY id DESC LIMIT 1`
    ).get(pid, qty, num(p.unit_cost) || 0, since));
  },

  supplier_payment(db, p, since) {
    const sid = parseInt(p.supplier_id, 10) || 0;
    const amount = num(p.amount);
    if (!sid || amount === null) return { unknown: true };
    return hit(db.prepare(
      `SELECT id FROM supplier_transactions WHERE supplier_id = ? AND type = 'payment' AND abs(amount - ?) < 0.005
         AND created_at >= ? ORDER BY id DESC LIMIT 1`
    ).get(sid, amount, since));
  },

  purchase_invoice(db, p, since) {
    let sid = parseInt(p.supplier_id, 10) || 0;
    const total = num(p.total_amount);
    if (!sid && newSupplierName(p)) {
      // المورد بيتعمل قبل الفاتورة: مفيش مورد بالاسم ده = الفاتورة ماتعملتش
      const s = findSupplierByName(db, newSupplierName(p));
      if (!s) return total === null ? { unknown: true } : { found: false };
      sid = s.id;
    }
    if (!sid || total === null) return { unknown: true };
    return hit(db.prepare(
      `SELECT id FROM purchase_invoices WHERE supplier_id = ? AND abs(IFNULL(total_amount,0) - ?) < 0.005
         AND created_at >= ? ORDER BY id DESC LIMIT 1`
    ).get(sid, total, since));
  },

  accessory_create(db, p, since) {
    if (!str(p.name)) return { unknown: true };
    return str(p.barcode)
      ? hit(db.prepare(`SELECT id FROM accessories WHERE name = ? AND barcode = ? AND created_at >= ? ORDER BY id DESC LIMIT 1`).get(str(p.name), str(p.barcode), since))
      : hit(db.prepare(`SELECT id FROM accessories WHERE name = ? AND created_at >= ? ORDER BY id DESC LIMIT 1`).get(str(p.name), since));
  },

  repair_part_create(db, p, since) {
    if (!str(p.name)) return { unknown: true };
    return hit(db.prepare(`SELECT id FROM repair_parts WHERE name = ? AND created_at >= ? ORDER BY id DESC LIMIT 1`).get(str(p.name), since));
  },

  employee_add(db, p) {
    if (!str(p.name)) return { unknown: true };
    return hit(db.prepare(`SELECT id FROM employees WHERE name = ? AND IFNULL(phone,'') = ? ORDER BY id DESC LIMIT 1`).get(str(p.name), str(p.phone)));
  },
};

// 🧾 P4: probes + منع إعادة التنفيذ لأنواع الفاتورة المعلّقة
Object.assign(PROBES, held.PROBES);
held.NO_RERUN.forEach((t) => NO_RERUN_TYPES.add(t));
// 📋 الجرد: open يدوّر على الجرد المفتوح للمخزن، والدفعة في stocktake_mobile_batches
Object.assign(PROBES, stocktake.PROBES);
stocktake.NO_RERUN.forEach((t) => NO_RERUN_TYPES.add(t));

function probeRequest(db, type, payload, since) {
  const fn = PROBES[type];
  if (!fn) return { unknown: true };
  try { return fn(db, payload || {}, since) || { unknown: true }; } catch (_) { return { unknown: true }; }
}

// ───────────────────────────────────────────────────────────────────────────
// التنفيذ
// ───────────────────────────────────────────────────────────────────────────
/**
 * deps: { db, getBridge: () => {handleProtocolRequest, activeSessions, getUserPermissions}, log?, notifyWalletSms?,
 *         requestFullSync?: () => { scheduled, nextAllowedAt? } }
 */
function createHandlers(deps) {
  const db = deps.db;
  const log = deps.log || (() => {});
  const notifyWalletSms = deps.notifyWalletSms || (() => {});
  const bridge = () => deps.getBridge();

  // استدعاء مسار db.js محلي بنفس شكل الطلب اللي بيبنيه http-server.js
  async function callLocalRoute(route, payload, sessionId, method) {
    const request = {
      url: 'elos-db:/' + route,
      method: method || 'POST',
      headers: { get: (k) => (String(k).toLowerCase() === 'x-session-id' ? sessionId : null) },
      text: async () => JSON.stringify(payload || {}),
      json: async () => payload || {},
    };
    const response = await bridge().handleProtocolRequest(request);
    if (response && typeof response.text === 'function') {
      const status = response.status || 200;
      let parsed = null;
      try { parsed = JSON.parse(await response.text()); } catch (_) { /* non-JSON */ }
      return { status, body: parsed };
    }
    return { status: 200, body: response };
  }

  function findAdmin() {
    return db.prepare(
      `SELECT id, username, display_name FROM users WHERE role = 'admin' AND is_active = 1 ORDER BY id LIMIT 1`
    ).get() || null;
  }

  // ─────────────────────────────────────────────────────────────────────
  // 🎭 P3 D2 — الانتحال (docs/v5/P3-members-permissions-design.md 7.3 + «تسوية مع P4» بند 5)
  // ─────────────────────────────────────────────────────────────────────
  // الطلب بيتنفّذ بهوية يوزر الديسكتوب المربوط بالعضو (cloud_members ← main/members-sync.js)
  // → صلاحيات الديسكتوب وحارس الخصم (db/discount-guard.js) بيتطبّقوا فعلاً في الراوت.
  //   • عضو حالته ≠ active، أو يوزره المربوط موقوف            → rejected/member_inactive
  //   • عضو مربوط بيوزر نشط                                   → جلسة impersonated بصلاحياته
  //   • بائع (requested_by_role أو الدور في السحابة) مش مربوط → rejected/member_unlinked (عمره ما ينفّذ admin)
  //   • مدير (أو دور مش معروف) مش مربوط                       → admin + تحذير acting_as_admin
  //   • المالك مش مربوط / طلب قديم من غير requested_by_*      → admin (المالك هو admin المحل — زي P0)
  // الربط: cloud_members.desktop_user_id، ولو لسه فاضي (السحب الجاي) → users.employee_id
  // = employee_id (نفس قاعدة trigger السحابة 5.10). عضو مش معروف → requestPull للدورة الجاية.
  const MEMBER_INACTIVE_MSG = 'العضوية دي موقوفة — الطلب ماتنفّذش';
  const MEMBER_UNLINKED_MSG = 'حساب البائع لسه مش مربوط بمستخدم على الكمبيوتر — الطلب ماتنفّذش';
  const UNSUPPORTED_FOR_ROLE_MSG = 'العملية دي مش مسموحة لحساب البائع';

  function hasCloudMembers() {
    try { return !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'cloud_members'").get(); } catch (_) { return false; }
  }

  function findMember(userId) {
    if (!userId || !hasCloudMembers()) return null;
    try { return db.prepare('SELECT * FROM cloud_members WHERE user_id = ?').get(String(userId).toLowerCase()) || null; } catch (_) { return null; }
  }

  function linkedUser(member) {
    const pick = 'SELECT id, username, display_name, role, is_active FROM users';
    try {
      if (member.desktop_user_id != null) {
        const u = db.prepare(`${pick} WHERE id = ?`).get(member.desktop_user_id);
        if (u) return u;
      }
      if (member.employee_id != null) {
        return db.prepare(`${pick} WHERE employee_id = ? ORDER BY is_active DESC, id LIMIT 1`).get(member.employee_id) || null;
      }
    } catch (_) { /* قاعدة من غير users.employee_id */ }
    return null;
  }

  function requestMembersPull() {
    try {
      if (typeof deps.requestMembersPull === 'function') deps.requestMembersPull();
      else require('./members-sync').requestPull();
    } catch (_) { /* كماليات */ }
  }

  /**
   * returns: { kind: 'impersonate', user, member } | { kind: 'admin', warnings } | { kind: 'reject', outcome }
   */
  function resolveIdentity(meta) {
    const m = meta || {};
    const uid = m.requested_by_user_id || null;
    const reqRole = m.requested_by_role || null;
    // Fable H1: البائع ليه أنواع محددة بس — بغض النظر عن دور يوزر الديسكتوب المربوط
    const gate = roleGate(m);
    if (gate) return { kind: 'reject', outcome: gate };
    if (!uid) {
      if (reqRole === 'salesperson') return { kind: 'reject', outcome: rejected(MEMBER_UNLINKED_MSG, 'member_unlinked') };
      return { kind: 'admin', warnings: [] };
    }
    const member = findMember(uid);
    if (member && member.status !== 'active') {
      return { kind: 'reject', outcome: rejected(MEMBER_INACTIVE_MSG, 'member_inactive') };
    }
    const salesperson = reqRole === 'salesperson' || (member && member.role === 'salesperson');
    const user = member ? linkedUser(member) : null;
    if (user) {
      if (Number(user.is_active) !== 1) return { kind: 'reject', outcome: rejected(MEMBER_INACTIVE_MSG, 'member_inactive') };
      return { kind: 'impersonate', user, member };
    }
    // المالك غالباً مالوش صف (كتابة كسولة 1.2) — مانسحبش عشانه
    if (!member && reqRole !== 'owner') requestMembersPull();
    if (salesperson) return { kind: 'reject', outcome: rejected(MEMBER_UNLINKED_MSG, 'member_unlinked') };
    const role = reqRole || (member && member.role) || null;
    if (role === 'owner') return { kind: 'admin', warnings: [] };
    return {
      kind: 'admin',
      warnings: [{ code: 'acting_as_admin', message: 'العضو مش مربوط بمستخدم على الكمبيوتر — الطلب اتنفّذ بصلاحيات المدير' }],
    };
  }

  /** بائع (requested_by_role أو دوره في cloud_members) بنوع برّه SALESPERSON_TYPES → rejected/unsupported_for_role */
  function roleGate(m) {
    const member = m.requested_by_user_id ? findMember(m.requested_by_user_id) : null;
    const salesperson = m.requested_by_role === 'salesperson' || (member && member.role === 'salesperson');
    if (!salesperson || SALESPERSON_TYPES.has(m.type)) return null;
    return rejected(UNSUPPORTED_FOR_ROLE_MSG + (m.type ? ` (${m.type})` : ''), 'unsupported_for_role');
  }

  function adminIdentity(admin, b) {
    return {
      userId: admin.id,
      username: admin.username,
      displayName: admin.display_name || admin.username,
      role: 'admin',
      permissions: b.getUserPermissions ? b.getUserPermissions(admin.id, 'admin') : null,
      impersonated: false,
      actingForMember: null,
    };
  }

  /**
   * يطبّق هوية الطلب على جلسة موجودة (في مكانها — الراوتات بتقرا الجلسة بالـ id كل نداء).
   * returns: { ok: true, userId, impersonated, warnings } | { ok: false, outcome }
   */
  function applyIdentity(sess, meta) {
    const b = bridge();
    sess.mobileRequest = meta || null;
    const id = resolveIdentity(meta);
    if (id.kind === 'reject') {
      // المنادي مابينفّذش؛ ولو نفّذ بالغلط الجلسة مقفولة (viewer من غير صلاحيات) —
      // عمرها ما تفضل بهوية admin أو بهوية الطلب اللي قبله
      Object.assign(sess, {
        userId: null, username: 'mobile-denied', displayName: 'mobile-denied', role: 'viewer',
        permissions: { pages: [], resources: {}, capabilities: { canEditPrices: false } },
        impersonated: false, actingForMember: null,
      });
      return { ok: false, outcome: id.outcome };
    }
    if (id.kind === 'impersonate') {
      const u = id.user;
      Object.assign(sess, {
        userId: u.id,
        username: u.username,
        displayName: u.display_name || u.username,
        role: u.role,
        permissions: b.getUserPermissions ? b.getUserPermissions(u.id, u.role) : null,
        impersonated: true,
        actingForMember: id.member.user_id,
      });
      return { ok: true, userId: u.id, impersonated: true, warnings: [] };
    }
    Object.assign(sess, adminIdentity(sess.__admin, b));
    return { ok: true, userId: sess.__admin.id, impersonated: false, warnings: id.warnings || [] };
  }

  // جلسة نظام مؤقتة — من غير meta: بهوية أول admin نشط (الدفعة)؛ بـ meta: الهوية المحسوبة
  // للطلب (impersonated أو admin). الرفض بيرجّع { rejected: outcome } من غير جلسة.
  function createSystemSession(meta) {
    const admin = findAdmin();
    if (!admin) return null;
    const b = bridge();
    const sessionId = 'mobile-req-' + crypto.randomBytes(16).toString('hex');
    const sess = Object.assign(adminIdentity(admin, b), {
      loginTime: Date.now(),
      lastActivity: Date.now(),
      isSystem: true,
      mobileRequest: null,
    });
    Object.defineProperty(sess, '__admin', { value: admin, enumerable: false });
    if (meta !== undefined) {
      const r = applyIdentity(sess, meta);
      if (!r.ok) return { rejected: r.outcome };
      b.activeSessions.set(sessionId, sess);
      return { sessionId, adminId: admin.id, userId: r.userId, impersonated: r.impersonated, warnings: r.warnings };
    }
    b.activeSessions.set(sessionId, sess);
    return { sessionId, adminId: admin.id };
  }

  // ميتاداتا الطلب على الجلسة (4.6) + الانتحال (P3): بيتنادى قبل كل طلب في الدفعة، فالهوية
  // بتتحسب من جديد لكل طلب (مفيش تسريب هوية طلب للي بعده).
  // returns: { ok: true, userId, impersonated, warnings } | { ok: false, outcome } | null (مفيش جلسة)
  function setSessionMeta(sessionId, meta) {
    try {
      const s = bridge().activeSessions.get(sessionId);
      if (!s) return null;
      if (!s.__admin) {
        // جلسة من برّه createSystemSession — ميتاداتا بس (سلوك P0)
        s.mobileRequest = meta || null;
        const gate = roleGate(meta || {});
        if (gate) return { ok: false, outcome: gate };
        return { ok: true, userId: s.userId, impersonated: false, warnings: [] };
      }
      return applyIdentity(s, meta);
    } catch (_) {
      return null;
    }
  }

  function dropSession(sessionId) {
    try { bridge().activeSessions.delete(sessionId); } catch (_) { /* ignore */ }
  }

  const rejected = (error, errorCode, extra) => Object.assign({ state: 'rejected', localResult: null, warnings: null, error, errorCode: errorCode || null }, extra || {});
  const applied = (localResult, warnings) => ({
    state: warnings && warnings.length ? 'applied_with_warnings' : 'applied',
    localResult: localResult || null,
    warnings: warnings && warnings.length ? warnings : null,
    error: null, errorCode: null,
  });

  // 💬 رسالة محفظة من تليفون صاحب المحل (owner build) → طابور مراجعة.
  // مفيش ترحيل صامت على أرصدة المحافظ — بيتسجّل هنا بس، والترحيل يدوي من شاشة التحويلات.
  // idempotent: INSERT OR IGNORE على dedupe_hash (نفس الرسالة مرتين = صف واحد).
  function applyWalletTransfer(payload) {
    try {
      const hash = payload.dedupe_hash;
      if (!hash || !payload.raw_text) return rejected('بيانات ناقصة (dedupe_hash/raw_text)', 'validation');

      // dedupe سيمانتي: نفس الرسالة بتتلقط مرتين في الموبايل (listener لحظي
      // + backfill من الـ inbox) والنصين بيختلفوا بحرف سطر زائد → hash مختلف.
      // رقم العملية أصدق مُعرِّف للعملية؛ ولو مفيش، مطابقة الحقول ± 10 دقايق.
      let semanticDup = null;
      try {
        if (payload.reference_id) {
          semanticDup = db.prepare(
            'SELECT id FROM wallet_sms_transfers WHERE provider IS ? AND reference_id = ?'
          ).get(payload.provider || null, String(payload.reference_id));
        } else if (payload.received_at) {
          semanticDup = db.prepare(`
            SELECT id FROM wallet_sms_transfers
            WHERE provider IS ? AND direction IS ? AND amount IS ? AND balance_after IS ?
              AND IFNULL(counterparty,'') = IFNULL(?,'')
              AND received_at IS NOT NULL
              AND abs(strftime('%s', received_at) - strftime('%s', ?)) <= 600
          `).get(
            payload.provider || null,
            (payload.direction === 'in' || payload.direction === 'out') ? payload.direction : null,
            payload.amount != null ? Number(payload.amount) : null,
            payload.balance_after != null ? Number(payload.balance_after) : null,
            payload.counterparty || null,
            payload.received_at
          );
        }
      } catch (_) {/* فشل الفحص → نكمل بالـ hash العادي */}
      if (semanticDup) {
        log('Mobile request applied: wallet_transfer (semantic duplicate ignored)');
        return applied({ duplicate: true, semantic: true, existing_id: semanticDup.id });
      }

      const info = db.prepare(`
        INSERT OR IGNORE INTO wallet_sms_transfers
          (dedupe_hash, provider, direction, amount, counterparty, reference_id,
           balance_after, raw_text, sender_id, parsed, received_at, uploaded_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now','localtime'))
      `).run(
        hash,
        payload.provider || null,
        (payload.direction === 'in' || payload.direction === 'out') ? payload.direction : null,
        payload.amount != null ? Number(payload.amount) : null,
        payload.counterparty || null,
        payload.reference_id || null,
        payload.balance_after != null ? Number(payload.balance_after) : null,
        payload.raw_text,
        payload.sender_id || null,
        payload.parsed ? 1 : 0,
        payload.received_at || null
      );
      const duplicate = info.changes === 0;
      if (!duplicate) notifyWalletSms(payload);
      log(`Mobile request applied: wallet_transfer${duplicate ? ' (duplicate ignored)' : ''}`);
      return applied({ duplicate });
    } catch (we) {
      log(`Mobile request rejected: wallet_transfer — ${we.message}`);
      return rejected(we.message || 'خطأ في حفظ رسالة المحفظة');
    }
  }

  // نوع مركّب: قطعة غيار من مورد لتذكرة — شراء سريع (رصيد مورد + خزنة) ثم حجز على التذكرة.
  // لو الحجز فشل بعد نجاح الشراء: الشراء حصل فعلاً (فلوس + مخزون) → applied_with_warnings
  // (كان rejected → الموبايل يعيد يبعت → شراء مكرّر).
  async function applySupplierPartToTicket(payload, sessionId) {
    const qty = Number(payload.qty) || 0;
    const unitCost = Number(payload.unit_cost) || 0;
    const buy = await callLocalRoute('repair-parts-movements', {
      part_id: payload.part_id,
      type: 'in',
      qty,
      unit_cost: unitCost,
      total_price: qty * unitCost,
      paid_amount: Number(payload.paid_amount) || 0,
      payment_method: payload.payment_method || 'cash',
      supplier_id: payload.supplier_id || null,
      note: 'شراء قطعة لتذكرة صيانة #' + payload.ticket_id + ' (من الموبايل)',
    }, sessionId, 'POST');
    if (!routeOk(buy)) {
      return rejected('فشل الشراء: ' + routeMsg(buy), null, { httpStatus: buy.status });
    }

    const reserve = await callLocalRoute(`repairs/${payload.ticket_id}/parts/reserve`, {
      part_id: payload.part_id,
      qty,
    }, sessionId, 'POST');
    if (!routeOk(reserve)) {
      const message = 'الشراء اتسجل لكن الحجز على التذكرة فشل (القطعة في المخزون): ' + routeMsg(reserve);
      return applied({ purchased: true, reserved: false }, [{ code: 'reserve_failed', step: 'parts/reserve', message }]);
    }
    return applied({ purchased: true, reserved: true });
  }

  /**
   * ينفّذ طلب واحد. عمره ما بيرمي لأخطاء الراوت (بترجع rejected)؛ بيرمي بس لو
   * handleProtocolRequest نفسه رمى — والـ inbox بيلقطها.
   * returns: { state, localResult, warnings, error, errorCode, httpStatus? }
   */
  async function apply(reqRow, sessionId) {
    const payload = reqRow.payload || {};

    if (reqRow.type === 'wallet_transfer') return applyWalletTransfer(payload);

    // 🔄 P1 (5.0 «اطلب مزامنة كاملة الآن»): مش فلوس ومش بيكتب في SQLite — بيعلّم الدورة
    //    الجاية full sync بس. idempotent (مش في NO_RERUN_TYPES)؛ التقنين (مرة/ساعتين/محل)
    //    في supabase-sync.js، والطلب الزيادة بيتقفل applied + تحذير already_scheduled.
    // 🧾 P4: الفاتورة المعلّقة ليها apply خاص (H-number/QR في local_result + مسارات بـ client_request_id)
    if (held.HELD_TYPES.has(reqRow.type)) return held.apply(reqRow, sessionId, { db, callLocalRoute, log });
    // 📋 الجرد بالباركود: نتيجة كل سطر في local_result + idempotency بـ batch_id
    if (stocktake.STOCKTAKE_TYPES.has(reqRow.type)) return stocktake.apply(reqRow, sessionId, { db, callLocalRoute, log });

    if (reqRow.type === 'full_sync') {
      const r = (typeof deps.requestFullSync === 'function' ? deps.requestFullSync() : null) || { scheduled: false };
      if (r.scheduled) return applied({ full_sync: 'scheduled' });
      return applied({ full_sync: 'already_scheduled', next_allowed_at: r.nextAllowedAt || null },
        [{ code: 'already_scheduled', step: 'full_sync', message: 'فيه مزامنة كاملة اتطلبت للمحل من أقل من ساعتين — الطلب ده مش هيعمل واحدة زيادة' }]);
    }

    if (reqRow.type === 'repair_part_supplier_add') {
      const tid = parseInt(payload.ticket_id, 10);
      const pid = parseInt(payload.part_id, 10);
      if (!tid || !pid || !(Number(payload.qty) > 0)) return rejected('بيانات ناقصة (ticket_id/part_id/qty)', 'validation');
      const combo = await applySupplierPartToTicket(payload, sessionId);
      log(`Mobile request ${combo.state}: repair_part_supplier_add (ticket ${tid})${combo.error ? ' — ' + combo.error : ''}`);
      return combo;
    }

    let route = MOBILE_REQUEST_ROUTES[reqRow.type];
    let method = 'POST';
    if (!route && MOBILE_DYNAMIC_ROUTES[reqRow.type]) {
      const tid = parseInt(payload.ticket_id, 10);
      if (!tid || tid <= 0) return rejected('ticket_id مفقود أو غير صحيح', 'validation');
      const resolved = MOBILE_DYNAMIC_ROUTES[reqRow.type](payload);
      route = resolved.route;
      method = resolved.method;
    }
    if (!route) return rejected('نوع طلب غير مدعوم: ' + reqRow.type, 'unsupported_type');

    let routePayload = payload;
    let createdSupplierId = null;
    if (reqRow.type === 'purchase_invoice' && !payload.supplier_id && newSupplierName(payload)) {
      const name = newSupplierName(payload);
      const existing = findSupplierByName(db, name);
      if (existing) {
        routePayload = { ...payload, supplier_id: existing.id };
      } else {
        const sr = await callLocalRoute('suppliers-add', {
          name, phone: str(payload.new_supplier.phone) || null, notes: 'اتضاف من الموبايل (فاتورة توريد)',
        }, sessionId, 'POST');
        if (!routeOk(sr) || !sr.body.id) {
          return rejected('تعذر إضافة المورد الجديد: ' + routeMsg(sr), null, { httpStatus: sr.status });
        }
        createdSupplierId = sr.body.id;
        routePayload = { ...payload, supplier_id: createdSupplierId };
      }
    }

    const r = await callLocalRoute(route, routePayload, sessionId, method);
    if (!routeOk(r)) {
      const msg = routeMsg(r);
      log(`Mobile request rejected: ${reqRow.type} — ${msg}`);
      // المورد اتضاف والفاتورة اترفضت: المورد بيفضل (من غير فلوس) — المحاولة الجاية بتلاقيه بالاسم
      return rejected(createdSupplierId ? msg + ' (المورد الجديد اتضاف)' : msg, null, { httpStatus: r.status });
    }

    const localResult = {
      id: (r.body.id !== undefined ? r.body.id : (r.body.invoice_id !== undefined ? r.body.invoice_id : null)),
      short_code: r.body.short_code !== undefined ? r.body.short_code : null,
      invoice_number: r.body.invoice_number !== undefined ? r.body.invoice_number : null,
      ticket_no: r.body.ticket_no !== undefined ? r.body.ticket_no : null,
      barcode: r.body.barcode !== undefined ? r.body.barcode : null,
    };
    if (routePayload !== payload) localResult.supplier_id = routePayload.supplier_id;
    const warnings = [];

    // device_add ومعاه بيانات توريد (مورد/مدفوع) → أنشئ فاتورة الشراء المرتبطة
    // بنفس مسار purchase-add (رصيد المورد + الخزنة بيتحدثوا هناك)
    const wantsPurchase = reqRow.type === 'device_add' && localResult.id &&
      (payload.supplier_id || payload.party_name ||
       Number(payload.paid_now) > 0 || Number(payload.total_cost) > 0);
    if (wantsPurchase) {
      const pr = await callLocalRoute('purchase-add', {
        device_id: localResult.id,
        source_type: 'vendor',
        supplier_id: payload.supplier_id || null,
        party_name: payload.party_name || '',
        party_phone: payload.party_phone || '',
        total_cost: payload.total_cost != null ? payload.total_cost : (payload.purchase_cost || 0),
        paid_now: payload.paid_now || 0,
        payment_method: payload.payment_method || 'cash',
        notes: payload.notes || '',
        device_type: payload.type || '',
        device_model: payload.model || '',
        device_color: payload.color || '',
        device_storage: payload.storage || '',
        device_condition: payload.condition || '',
        imei1: payload.imei1 || '',
        imei2: payload.imei2 || '',
        expected_price: payload.expected_price || payload.selling_price || 0,
        purchase_type: 'mobile',
      }, sessionId);
      const pok = routeOk(pr);
      localResult.purchase = pok
        ? { id: (pr.body.id !== undefined ? pr.body.id : null) }
        : { error: routeMsg(pr) };
      if (!pok) {
        log(`Mobile request ${reqRow.id}: device created but purchase failed — ${localResult.purchase.error}`);
        warnings.push({ code: 'purchase_failed', step: 'purchase-add', message: localResult.purchase.error });
      }
    }

    log(`Mobile request applied: ${reqRow.type} (local id ${localResult.id})${warnings.length ? ' with warnings' : ''}`);
    return applied(localResult, warnings);
  }

  return { apply, callLocalRoute, createSystemSession, setSessionMeta, dropSession, findAdmin, resolveIdentity };
}

module.exports = {
  MOBILE_REQUEST_ROUTES, MOBILE_DYNAMIC_ROUTES, SUPPORTED_TYPES, SALESPERSON_TYPES,
  PROBES, probeRequest, isMoneyRequest, NO_RERUN_TYPES, needsManualCheckIfUnknown, looksAlreadyApplied, payloadHash,
  createHandlers,
};

