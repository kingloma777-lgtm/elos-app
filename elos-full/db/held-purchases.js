// ═══════════════════════════════════════════════════════════════════════════
// db/held-purchases.js — الشراء من البائع (P4 — T4)
// ───────────────────────────────────────────────────────────────────────────
// التصميم: docs/v5/P4-held-invoices-design.md §12 + §18 + §23 + «✅ القرارات»
// (الكاشير يراجع ويدفع فوراً، IMEI في البلاك ليست = رفض، الكاشير يشوف آخر
// شراء/بيع لنفس الموديل، اسم وتليفون البائع الأصلي إجباري، push للمالك بعد الدفع).
//
// • البائع (موبايل held_purchase_create أو ديسكتوب) بيسجّل «طلب شراء» = صف
//   held_invoices(kind='purchase', number='HP-0007', purchase_meta=JSON). مفيش
//   حجز ومفيش فلوس (الجهاز لسه مش عندنا).
// • «دفع واستلام» (purchases.write إلزامي): transaction واحدة =
//   إعادة فحص البلاك ليست + IMEI → insertDeviceRow → insertPurchaseRow →
//   حركة درج الكاشير (cash_ledger out بـ user_id الكاشير) → completed.
//   أي خطوة تقع = rollback كامل (مفيش «جهاز من غير فاتورة شراء»).
// • insertDeviceRow / insertPurchaseRow **نسخ** من راوتات inventory-add /
//   purchase-add في db.js — الراوتين القدام مااتلمسوش (قرار T4). لو حد عدّل
//   الـINSERT هناك يراجع النسخة هنا.
// • إشعار المالك: بيتسجّل event 'owner_notify' (طابور دائم على الصف) وبعد
//   الـcommit بيتبعت عبر الـnotifier المتسجّل (held-notify / T3) لو موجود.
// • التسجيل: db/held-invoices.js register() بينادي register(deps) هنا
//   وبيستخدم الـhandler اللي بيرجع لأي راوت held-purchases*.
// ═══════════════════════════════════════════════════════════════════════════
'use strict';

const ctx = require('./context');
const batteryCycles = require('./battery-cycles');

let H = null; // db/held-invoices.js (بييجي من register deps — أو lazy require)
function held() {
  if (!H) H = require('./held-invoices');
  return H;
}
const HeldError = (...a) => new (held().HeldError)(...a);
const nowStamp = () => held().stamp();
const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const okJson = (obj) => new Response(JSON.stringify(obj), { headers: ctx.corsHeaders });

// ───────────────────────────── التستات: نقطة فشل اختيارية ─────────────────
let _failpoint = null;
function _setFailpoint(name) { _failpoint = name || null; }
function failpoint(name) {
  if (_failpoint === name) throw new Error(`failpoint:${name}`);
}

// ───────────────────────────── الإشعارات ───────────────────────────────────
let _notifier = null; // ({title, message, data}) => Promise|void
function setOwnerNotifier(fn) { _notifier = typeof fn === 'function' ? fn : null; }

function audit(action, details, userId) {
  try { require('./middleware').logAudit(action, details, userId || null); } catch (_) { /* ignore */ }
}

/**
 * طابور إشعار المالك: event 'owner_notify' على الصف (لو فيه صف) + audit، وبعدين
 * إرسال best-effort بعد الـcommit. الطلب المرفوض (بلاك ليست وقت الإنشاء) مالوش صف
 * فبيتسجّل في audit_log وبيتبعت على طول.
 */
function enqueueOwnerNotification(db, heldId, n) {
  const payload = { title: n.title, message: n.message, data: n.data || {} };
  let eventId = null;
  if (heldId) {
    const info = db.prepare(`INSERT INTO held_invoice_events (held_invoice_id, event, actor_user_id, actor_name, actor_source, details, created_at)
      VALUES (?, 'owner_notify', NULL, 'system', 'system', ?, ?)`).run(heldId, JSON.stringify(Object.assign({ sent: false }, payload)), nowStamp());
    eventId = Number(info.lastInsertRowid);
  }
  audit('HELD_OWNER_NOTIFY', Object.assign({ held_id: heldId || null }, payload), null);
  if (_notifier) {
    Promise.resolve().then(() => _notifier(payload)).then(() => {
      if (eventId) markOwnerNotified(db, eventId);
    }).catch(() => { /* المحاولة الجاية من drain */ });
  }
  return eventId;
}

function markOwnerNotified(db, eventId) {
  try {
    const e = db.prepare(`SELECT details FROM held_invoice_events WHERE id = ? AND event = 'owner_notify'`).get(eventId);
    if (!e) return;
    const d = JSON.parse(e.details || '{}');
    d.sent = true;
    db.prepare('UPDATE held_invoice_events SET details = ? WHERE id = ?').run(JSON.stringify(d), eventId);
  } catch (_) { /* ignore */ }
}

/** الإشعارات اللي لسه ماتبعتتش (held-notify / T3 بيفضّيها) */
function pendingOwnerNotifications(db) {
  return db.prepare(`SELECT e.id, e.held_invoice_id, e.details, e.created_at FROM held_invoice_events e
    WHERE e.event = 'owner_notify' AND json_extract(e.details, '$.sent') = 0 ORDER BY e.id`).all()
    .map(r => Object.assign({ id: r.id, held_invoice_id: r.held_invoice_id, created_at: r.created_at }, JSON.parse(r.details || '{}')));
}

// ───────────────────────────── مساعدات ─────────────────────────────────────
function actorOf(session) {
  if (!session) return { id: null, name: 'system', source: 'system' };
  const mobile = !!session.isSystem;
  const meta = session.mobileRequest || {};
  return {
    id: session.userId || null,
    name: mobile ? (meta.requested_by_name || session.displayName || session.username || 'mobile') : (session.displayName || session.username || null),
    source: mobile ? 'mobile' : 'desktop',
  };
}
function addEvent(db, heldId, event, actor, details) {
  const a = actor || { id: null, name: 'system', source: 'system' };
  db.prepare(`INSERT INTO held_invoice_events (held_invoice_id, event, actor_user_id, actor_name, actor_source, details, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)`)
    .run(heldId, event, a.id, a.name, a.source, details ? JSON.stringify(details) : null, nowStamp());
}
function nextNumber(db, branchId) {
  db.prepare(`INSERT OR IGNORE INTO invoice_counters (branch_id, type, prefix, last_number, padding) VALUES (?, 'held_purchase', 'HP-', 0, 4)`).run(branchId);
  db.prepare(`UPDATE invoice_counters SET last_number = last_number + 1, updated_at = datetime('now','localtime') WHERE branch_id = ? AND type = 'held_purchase'`).run(branchId);
  const c = db.prepare(`SELECT prefix, last_number, padding FROM invoice_counters WHERE branch_id = ? AND type = 'held_purchase'`).get(branchId);
  return `${c.prefix}${String(c.last_number).padStart(c.padding || 4, '0')}`;
}
function memberStatus(db, userId) {
  if (!userId) return null;
  try {
    if (!db.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'cloud_members'`).get()) return null;
    const r = db.prepare('SELECT status FROM cloud_members WHERE user_id = ?').get(userId);
    return r ? r.status : null;
  } catch (_) { return null; }
}
function activeEmployee(db, id) {
  const n = Number(id);
  if (!Number.isInteger(n) || n <= 0) return null;
  return db.prepare(`SELECT id, name FROM employees WHERE id = ? AND status = 'active'`).get(n) || null;
}
const isSupervisor = (s) => !!s && (s.role === 'admin' || s.role === 'manager');
function hasPurchasesWrite(session) {
  try { return require('./middleware').hasPermission(session, 'purchases', 'write'); } catch (_) { return false; }
}
function denyMobile(session) {
  if (session && session.isSystem) throw HeldError('forbidden_from_mobile', 'العملية دي من الكمبيوتر بس', 403);
}
function parseMeta(h) {
  try { return JSON.parse(h.purchase_meta || '{}') || {}; } catch (_) { return {}; }
}
function loadPurchase(db, id) {
  const h = db.prepare('SELECT * FROM held_invoices WHERE id = ?').get(Number(id));
  if (!h || h.kind !== 'purchase' || Number(h.branch_id) !== Number(ctx.currentBranchId(db))) throw HeldError('not_found', 'طلب الشراء مش موجود', 404);
  return h;
}
// نفس CHECK بتاع devices.condition
const CONDITIONS = ['new', 'like_new', 'used', 'faulty'];
function normCondition(v) {
  if (v == null || String(v).trim() === '') return 'used';
  const c = String(v).trim().toLowerCase();
  if (!CONDITIONS.includes(c)) throw HeldError('validation', 'حالة الجهاز غير معروفة', 400, { field: 'condition', allowed: CONDITIONS });
  return c;
}
const deviceLabel = (m) => [m.type, m.model, m.storage].filter(Boolean).join(' ') || 'جهاز';
const fmt = (n) => Number(n || 0).toLocaleString('en-US', { maximumFractionDigits: 2 });

// ───────────────────────────── الفحوص (البلاك ليست + IMEI) ──────────────────
function imeisOf(m) {
  return [m.imei1, m.imei2].map(x => (x == null ? '' : String(x).trim())).filter(Boolean);
}
function blacklistHit(db, imeis) {
  if (!imeis.length) return null;
  return db.prepare(`SELECT id, imei, reason, device_name FROM device_blacklist
    WHERE status = 'active' AND imei IN (${imeis.map(() => '?').join(',')}) LIMIT 1`).get(...imeis) || null;
}
/** IMEI موجود في المخزون (نفس شرط inventory-add) أو في طلب شراء تاني مفتوح */
function imeiConflict(db, imeis, excludeHeldId) {
  if (!imeis.length) return null;
  const ph = imeis.map(() => '?').join(',');
  const dev = db.prepare(`SELECT id, model, status FROM devices
    WHERE (imei1 IN (${ph}) OR imei2 IN (${ph})) AND status NOT IN ('sold','archived','scrapped','returned') LIMIT 1`).get(...imeis, ...imeis);
  if (dev) return { device_id: dev.id, model: dev.model, status: dev.status };
  const h = db.prepare(`SELECT id, number FROM held_invoices
    WHERE kind = 'purchase' AND status IN ('open','claimed') AND id <> ?
      AND (json_extract(purchase_meta, '$.imei1') IN (${ph}) OR json_extract(purchase_meta, '$.imei2') IN (${ph})) LIMIT 1`)
    .get(Number(excludeHeldId) || -1, ...imeis, ...imeis);
  if (h) return { held_id: h.id, number: h.number };
  return null;
}

function blacklistNotify(db, heldId, m, actor, when) {
  enqueueOwnerNotification(db, heldId, {
    title: 'محاولة شراء جهاز مبلّغ عنه',
    message: `${actor && actor.name ? actor.name : 'بائع'} حاول يشتري ${deviceLabel(m)} — IMEI ${imeisOf(m).join(' / ')} في البلاك ليست${when === 'pay' ? ' (وقت الدفع)' : ''}`,
    data: { kind: 'held_purchase_blacklisted', held_id: heldId || null, stage: when },
  });
}

// ═══════════════════════════════════════════════════════════════════════════
// insertDeviceRow — نسخة من inventory-add (db.js) جوّه transaction المنادي
// ═══════════════════════════════════════════════════════════════════════════
function ownWarehouseId(db, requested) {
  const b = Number(ctx.currentBranchId(db));
  const fallback = () => {
    try {
      const row = db.prepare(`SELECT id FROM warehouses WHERE branch_id = ? AND type='devices' AND COALESCE(is_storage_only,0)=0 AND COALESCE(is_active,1)=1 ORDER BY id ASC LIMIT 1`).get(b);
      return row ? row.id : 1;
    } catch (_) { return 1; }
  };
  const id = Number(requested);
  if (!Number.isInteger(id) || id <= 0) return fallback();
  try {
    const w = db.prepare('SELECT id, branch_id FROM warehouses WHERE id = ?').get(id);
    if (!w || Number(w.branch_id) !== b) return fallback();
    return id;
  } catch (_) { return fallback(); }
}

/**
 * @param d {type, model, storage, ram, condition, color, imei1, imei2, purchase_cost, expected_price,
 *           wholesale_price, ntra_tax, battery_health, battery_cycles, has_box, source, source_name, supplier_id, notes, warehouse_id, short_code}
 * @returns {id, short_code}
 */
function insertDeviceRow(db, d) {
  const type = ctx.normalizeBrand(String(d.type || '').trim());
  const model = String(d.model || '').trim();
  if (!type) throw HeldError('validation', 'نوع الجهاز مطلوب', 400);
  if (!model) throw HeldError('validation', 'الموديل مطلوب', 400);
  const imei1 = String(d.imei1 || '').trim();
  const imei2 = String(d.imei2 || '').trim();
  if (imei1 && imei2 && imei1 === imei2) throw HeldError('validation', 'IMEI 1 و IMEI 2 متطابقين — راجع الأرقام', 400);
  const dupSql = `SELECT id, model FROM devices WHERE (imei1 = ? OR imei2 = ?) AND status NOT IN ('sold','archived','scrapped','returned')`;
  for (const im of [imei1, imei2]) {
    if (!im) continue;
    const dup = db.prepare(dupSql).get(im, im);
    if (dup) throw HeldError('imei_exists', `IMEI موجود بالفعل في المخزون: ${im} (${dup.model})`, 409, { device_id: dup.id });
  }

  let short_code = String(d.short_code || '').trim();
  if (short_code) {
    if (db.prepare(`SELECT id FROM devices WHERE short_code = ?`).get(short_code)) throw HeldError('validation', `الباركود ${short_code} موجود مسبقاً`, 400);
  } else {
    const last = db.prepare(`
      SELECT MAX(CAST(short_code AS INTEGER)) as max_code FROM devices
      WHERE short_code IS NOT NULL AND short_code != '' AND short_code NOT LIKE 'DV%'
        AND CAST(short_code AS INTEGER) >= 1 AND CAST(short_code AS INTEGER) < 500000`).get();
    let next = ((last && last.max_code) || 0) + 1;
    if (next < 1) next = 1;
    if (next >= 500000) next = 499999;
    short_code = String(next).padStart(6, '0');
  }

  const num = (v, def) => { const n = Number(v); return Number.isFinite(n) ? n : def; };
  const hasBox = d.has_box === 'with_box' || d.has_box === true || d.has_box === 1 || d.has_box === '1' ? 1 : 0;
  const condition = d.condition || 'used';
  // 🔁 دورات الشحن (M187) — نفس inventory-add: على الماركة بعد التوحيد والحالة النهائية
  const battery_cycles = batteryCycles.normalizeBatteryCycles(d.battery_cycles, type, condition);
  const info = db.prepare(`
    INSERT INTO devices(
      type, model, storage, ram, condition, color,
      imei1, imei2, purchase_cost, expected_price, wholesale_price, ntra_tax,
      status, battery_health, battery_cycles, has_box, source, source_name, supplier_id, notes, warehouse_id, short_code,
      machine_category, thread_count, power_type, needle_type, motor_condition
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    type, model, String(d.storage || '').trim(), String(d.ram || '').trim(), condition, String(d.color || '').trim(),
    imei1, imei2, num(d.purchase_cost, 0), num(d.expected_price, 0), num(d.wholesale_price, 0), num(d.ntra_tax, 0),
    d.status || 'in_stock', num(d.battery_health, 0), battery_cycles, hasBox, String(d.source || 'manual'), d.source_name || null,
    d.supplier_id ? Number(d.supplier_id) : null, String(d.notes || '').trim(), ownWarehouseId(db, d.warehouse_id), short_code,
    ...Object.values(ctx.machineFields(d))
  );
  return { id: Number(info.lastInsertRowid), short_code, type, model };
}

// ═══════════════════════════════════════════════════════════════════════════
// insertPurchaseRow — نسخة من purchase-add (db.js): صف purchases + مخزن الجهاز.
// الفلوس **مش** هنا (purchase-add بيكتبها في safe_transactions؛ الشراء من البائع
// بيدفع من درج الكاشير — insertDrawerOut). المدفوع = الإجمالي فمفيش دين مورد.
// ═══════════════════════════════════════════════════════════════════════════
function insertPurchaseRow(db, p) {
  const deviceId = Number(p.device_id);
  if (!Number.isInteger(deviceId) || deviceId <= 0) throw HeldError('validation', 'رقم الجهاز مطلوب', 400);
  const num = (v, def) => { const n = Number(v); return Number.isFinite(n) ? n : def; };
  let pm = String(p.payment_method || 'cash').toLowerCase();
  if (!['cash', 'card', 'transfer'].includes(pm)) pm = 'cash';
  const deviceType = ctx.normalizeBrand(p.device_type || '');
  const deviceCondition = String(p.device_condition || '').trim();
  // 🔁 دورات الشحن (M187) — نسخة السجل زي purchase-add: على نفس الماركة والحالة المكتوبين في الصف
  const battery_cycles = batteryCycles.normalizeBatteryCycles(p.battery_cycles, deviceType, deviceCondition);
  const info = db.prepare(`
    INSERT INTO purchases(
      device_id, source_type, party_name, party_phone,
      supplier_id, total_cost, paid_now, payment_method, notes,
      device_type, device_model, device_color, device_storage,
      device_condition, imei1, imei2, battery_health, battery_cycles, has_box,
      ntra_tax, expected_price, purchase_type,
      machine_category, thread_count, power_type, needle_type, motor_condition
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    deviceId, p.source_type || 'vendor', String(p.party_name || '').trim(), String(p.party_phone || '').trim(),
    p.supplier_id ? Number(p.supplier_id) : null, num(p.total_cost, 0), num(p.paid_now, 0), pm, String(p.notes || '').trim(),
    deviceType, String(p.device_model || '').trim(), String(p.device_color || '').trim(), String(p.device_storage || '').trim(),
    deviceCondition, String(p.imei1 || '').trim(), String(p.imei2 || '').trim(),
    p.battery_health == null ? '' : String(p.battery_health), battery_cycles, p.has_box == null ? '' : String(p.has_box),
    num(p.ntra_tax, 0), num(p.expected_price, 0), p.purchase_type || 'quick',
    ...Object.values(ctx.machineFields(p))
  );
  if (p.warehouse_id != null && p.warehouse_id !== '' && Number.isInteger(Number(p.warehouse_id))) {
    db.prepare(`UPDATE devices SET warehouse_id = ?, updated_at = datetime('now', 'localtime') WHERE id = ?`).run(Number(p.warehouse_id), deviceId);
  }
  return Number(info.lastInsertRowid);
}

// ═══════════════════════════════════════════════════════════════════════════
// درج الكاشير — نفس pos-purchase / buy-device-from-customer: cash_ledger out
// ref='pos_purchase' بـ user_id الكاشير. الكاش لو الدرج مش مكفّي → سحب الفرق من
// الخزنة (نفس pos-purchase)، وحارس الخزنة السالبة (trigger) بيرفض لو الخزنة كمان
// مش مكفّية → rollback.
// ═══════════════════════════════════════════════════════════════════════════
const WALLET_OF = { cash: 'cash', mobile_wallet: 'mobile_wallet', wallet: 'mobile_wallet', transfer: 'mobile_wallet', card: 'mobile_wallet', bank: 'bank' };
const PM_COL_OF = { cash: 'cash', mobile_wallet: 'transfer', bank: 'transfer' };

function insertDrawerOut(db, session, o) {
  const wg = require('./wallet-guard');
  const walletType = o.walletType || 'cash';
  const walletId = wg.ensureWalletId(walletType, o.walletId || null);
  const userId = session.userId || null;
  const username = session.username || 'unknown';
  let withdrawFromSafe = 0;
  if (walletType === 'cash') {
    const bal = wg.getDrawerBalance('cash', walletId);
    if (bal < o.amount - 1e-9) {
      withdrawFromSafe = r2(o.amount - Math.max(0, bal));
      db.prepare(`INSERT INTO safe_transactions(type, amount, category, description, payment_method, wallet_type, wallet_id, reference_type, reference_id, created_by)
        VALUES ('withdrawal', ?, 'سحب لدرج الكاش', ?, 'cash', 'cash', ?, 'pos_purchase', ?, 'pos')`)
        .run(withdrawFromSafe, `[POS] سحب لشراء جهاز من البائع: ${o.label}`, walletId, o.deviceId);
      db.prepare(`INSERT INTO cash_ledger(kind, amount, ref, note, wallet_type, wallet_id, user_id, username)
        VALUES ('in', ?, 'safe_withdraw', ?, 'cash', ?, ?, ?)`)
        .run(withdrawFromSafe, `[POS] سحب من الخزنة لشراء جهاز ${o.number}`, walletId, userId, username);
    }
  }
  const info = db.prepare(`INSERT INTO cash_ledger(kind, amount, ref, note, wallet_type, wallet_id, user_id, username)
    VALUES ('out', ?, 'pos_purchase', ?, ?, ?, ?, ?)`)
    .run(o.amount, `[POS] شراء ${o.label} من ${o.partyName} (${o.number})`, walletType, walletId, userId, username);
  return { ledgerId: Number(info.lastInsertRowid), walletId, walletType, withdrawFromSafe };
}

// ═══════════════════════════════════════════════════════════════════════════
// create (held_purchase_create من الموبايل / الديسكتوب)
// ═══════════════════════════════════════════════════════════════════════════
function cardOf(h) {
  return { ok: true, id: h.id, number: h.number, kind: 'purchase', branch_id: h.branch_id, qr_token: h.qr_token, expires_at: h.expires_at, total: h.total, status: h.status };
}

function createPurchase(db, session, p) {
  p = p || {};
  const hv = held();
  const mobile = !!(session && session.isSystem);
  const meta = (session && session.mobileRequest) || {};
  const settings = hv.getHeldSettings(db);
  const branchId = ctx.currentBranchId(db);
  const crid = p.client_request_id || (mobile ? meta.client_request_id : null);
  const clientRequestId = crid ? String(crid).slice(0, 80) : null;

  if (clientRequestId) {
    const prev = db.prepare('SELECT * FROM held_invoices WHERE client_request_id = ?').get(clientRequestId);
    if (prev) return Object.assign(cardOf(prev), { duplicate: true });
  }

  // V0/V1/V7 — نفس فاتورة البيع
  let seller = null, sellerUserId = null, sellerRole = null;
  if (mobile) {
    const st = memberStatus(db, meta.requested_by_user_id);
    if (st && st !== 'active') throw HeldError('member_inactive', 'حسابك موقوف — كلّم المالك', 403);
    sellerRole = meta.requested_by_role || null;
    sellerUserId = meta.requested_by_user_id || null;
    if (!sellerRole) throw HeldError('seller_invalid', 'حسابك مش مربوط بموظف نشط — كلّم المالك', 403);
    seller = activeEmployee(db, meta.seller_employee_local_id);
    if (sellerRole === 'salesperson' && !seller) throw HeldError('seller_invalid', 'حسابك مش مربوط بموظف نشط — كلّم المالك', 403);
    const sentMs = hv.parseStamp(p.sent_at);
    if (Number.isFinite(sentMs) && hv.parseStamp(nowStamp()) - sentMs > settings.ttl_minutes * 60000) {
      throw HeldError('stale_hold', 'الطلب اتأخر — ابعته تاني لو البائع لسه موجود', 409, { sent_at: p.sent_at, ttl_minutes: settings.ttl_minutes });
    }
  } else if (p.seller_employee_id != null && p.seller_employee_id !== '') {
    seller = activeEmployee(db, p.seller_employee_id);
    if (!seller) throw HeldError('seller_invalid', 'البائع ده مش موظف نشط', 400);
  }

  // V6 — الحقول
  const str = (v, n) => (v == null ? '' : String(v).trim().slice(0, n || 100));
  const type = str(p.type, 60);
  const model = str(p.model, 100);
  if (!type) throw HeldError('validation', 'نوع الجهاز مطلوب', 400, { field: 'type' });
  if (!model) throw HeldError('validation', 'الموديل مطلوب', 400, { field: 'model' });
  const agreed = Number(p.agreed_price);
  if (!Number.isFinite(agreed) || agreed <= 0) throw HeldError('validation', 'السعر المتفق عليه لازم يكون أكبر من صفر', 400, { field: 'agreed_price' });
  const sellerName = p.seller_name ? ctx.sanitizeName(String(p.seller_name), 100).trim() : '';
  if (!sellerName) throw HeldError('validation', 'اسم البائع (صاحب الجهاز) إجباري', 400, { field: 'seller_name' });
  const sellerPhone = p.seller_phone ? ctx.sanitizePhone(String(p.seller_phone)) : '';
  if (sellerPhone.replace(/\D/g, '').length < 7) throw HeldError('validation', 'تليفون البائع (صاحب الجهاز) إجباري', 400, { field: 'seller_phone' });
  const imei1 = p.imei1 ? ctx.sanitizeIMEI(p.imei1) : '';
  const imei2 = p.imei2 ? ctx.sanitizeIMEI(p.imei2) : '';
  if (imei1 && imei2 && imei1 === imei2) throw HeldError('validation', 'IMEI 1 و IMEI 2 متطابقين', 400);
  const bh = p.battery_health == null || p.battery_health === '' ? null : Number(p.battery_health);
  if (bh != null && (!Number.isFinite(bh) || bh < 0 || bh > 100)) throw HeldError('validation', 'صحة البطارية غير صحيحة', 400, { field: 'battery_health' });
  const condition = normCondition(p.condition);
  // 🔁 دورات الشحن (M187) — أبل المستعمل بس، فاضي/غلط = NULL (مش رفض). الدفع بيعيد
  //    التطبيع على الحالة اللي الكاشير بيأكدها (insertDeviceRow / insertPurchaseRow).
  const cycles = batteryCycles.normalizeBatteryCycles(p.battery_cycles, ctx.normalizeBrand(type), condition);

  const pmeta = {
    imei1: imei1 || null, imei2: imei2 || null, type, model,
    storage: str(p.storage, 30) || null, ram: str(p.ram, 30) || null, color: str(p.color, 40) || null,
    condition, battery_health: bh, battery_cycles: cycles,
    has_box: p.has_box === true || p.has_box === 1 || p.has_box === '1' || p.has_box === 'with_box',
    agreed_price: r2(agreed), seller_name: sellerName, seller_phone: sellerPhone,
    notes: p.notes ? ctx.sanitizeNotes(String(p.notes), 500) : null,
  };
  Object.assign(pmeta, ctx.machineFields(p));
  const imeis = imeisOf(pmeta);
  const actor = actorOf(session);

  // البلاك ليست (قرار 3 — الحماية الأولى) + push للمالك فوراً
  const bl = blacklistHit(db, imeis);
  if (bl) {
    blacklistNotify(db, null, pmeta, actor, 'create');
    audit('HELD_PURCHASE_BLACKLISTED', { imei: bl.imei, blacklist_id: bl.id, seller_employee_id: seller ? seller.id : null, stage: 'create' }, session && session.userId);
    throw HeldError('blacklisted', 'الجهاز ده مبلّغ عنه — ماتشتريهوش', 409, { imei: bl.imei });
  }
  const dup = imeiConflict(db, imeis, null);
  if (dup) throw HeldError('imei_exists', 'الـIMEI ده موجود في المخزون أو في طلب شراء مفتوح', 409, dup);

  let result;
  db.transaction(() => {
    const number = nextNumber(db, branchId);
    const now = nowStamp();
    const info = db.prepare(`INSERT INTO held_invoices
      (branch_id, kind, number, status, source, seller_employee_id, seller_employee_name, seller_user_id, seller_role, created_by_user_id,
       client_request_id, mobile_request_id, customer_name, customer_phone, subtotal, total, notes, expires_at, qr_token, purchase_meta,
       created_at, updated_at, sync_dirty)
      VALUES (?, 'purchase', ?, 'open', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`).run(
      branchId, number, mobile ? 'mobile' : 'desktop', seller ? seller.id : null, seller ? seller.name : null, sellerUserId, sellerRole,
      session ? session.userId || null : null, clientRequestId, meta.id ? String(meta.id) : null,
      sellerName, sellerPhone, pmeta.agreed_price, pmeta.agreed_price, pmeta.notes,
      held().stamp(hv.parseStamp(now) + settings.ttl_minutes * 60000), hv.newQrToken(), JSON.stringify(pmeta), now, now);
    const id = Number(info.lastInsertRowid);
    addEvent(db, id, 'created', actor, { kind: 'purchase', agreed_price: pmeta.agreed_price });
    result = cardOf(db.prepare('SELECT * FROM held_invoices WHERE id = ?').get(id));
  })();
  audit('HELD_PURCHASE_CREATED', { id: result.id, number: result.number, seller_employee_id: seller ? seller.id : null, agreed_price: pmeta.agreed_price }, session && session.userId);
  return result;
}

// ═══════════════════════════════════════════════════════════════════════════
// context — «آخر أسعار الموديل» (فيها تكلفة → الكاشير بس، مابيتزامنش)
// ═══════════════════════════════════════════════════════════════════════════
function modelPrices(db, m, limit) {
  const n = Math.max(1, Math.min(10, Number(limit) || 3));
  const b = Number(ctx.currentBranchId(db));
  const args = { type: ctx.normalizeBrand(m.type || '') || '', model: String(m.model || '').trim(), storage: String(m.storage || '').trim(), b, n };
  const same = `LOWER(TRIM(d.type)) = LOWER(@type) AND LOWER(TRIM(d.model)) = LOWER(@model) AND LOWER(TRIM(COALESCE(d.storage,''))) = LOWER(@storage)`;
  const last_purchases = db.prepare(`SELECT p.id, p.created_at AS date, p.total_cost AS cost, d.condition, p.source_type
    FROM purchases p JOIN devices d ON d.id = p.device_id
    WHERE ${same} AND p.branch_id = @b ORDER BY p.created_at DESC, p.id DESC LIMIT @n`).all(args);
  const last_sales = db.prepare(`SELECT s.id, s.created_at AS date, (s.sell_price - COALESCE(s.discount,0)) AS price, d.condition
    FROM sales s JOIN devices d ON d.id = s.device_id
    WHERE ${same} AND s.branch_id = @b AND COALESCE(s.status,'completed') NOT IN ('returned','cancelled')
    ORDER BY s.created_at DESC, s.id DESC LIMIT @n`).all(args);
  return { last_purchases, last_sales };
}

function purchaseContext(db, session, id) {
  denyMobile(session);
  const h = loadPurchase(db, id);
  const m = parseMeta(h);
  const imeis = imeisOf(m);
  const bl = blacklistHit(db, imeis);
  const dup = FINAL.has(h.status) ? null : imeiConflict(db, imeis, h.id);
  return Object.assign({ ok: true, id: h.id, number: h.number, status: h.status, meta: m, blacklisted: !!bl, imei_exists: dup }, modelPrices(db, m, 3));
}

// ═══════════════════════════════════════════════════════════════════════════
// pay — «دفع واستلام»
// ═══════════════════════════════════════════════════════════════════════════
const FINAL = new Set(['completed', 'cancelled', 'expired']);

function payPurchase(db, session, id, p) {
  p = p || {};
  denyMobile(session);
  if (!session || !hasPurchasesWrite(session)) throw HeldError('forbidden', '«دفع واستلام» محتاج صلاحية المشتريات (كتابة)', 403);
  const h0 = loadPurchase(db, id);
  if (h0.status === 'completed') {
    let ref = null; try { ref = JSON.parse(h0.result_ref || 'null'); } catch (_) {}
    return Object.assign({ ok: true, duplicate: true, invoice_number: h0.invoice_number }, ref || {});
  }
  if (FINAL.has(h0.status)) throw HeldError('already_final', 'الطلب اتقفل خلاص', 409, { status: h0.status });
  if (h0.status === 'claimed' && Number(h0.claimed_by_user_id) !== Number(session.userId) && !isSupervisor(session)) {
    throw HeldError('held_not_claimed_by_you', 'الطلب مع كاشير تاني', 409);
  }
  if (h0.status === 'open' && h0.expires_at && h0.expires_at < nowStamp()) throw HeldError('held_expired', 'طلب الشراء انتهى', 409);

  const m = parseMeta(h0);
  const price = p.price == null || p.price === '' ? Number(m.agreed_price) : Number(p.price);
  if (!Number.isFinite(price) || price <= 0) throw HeldError('validation', 'سعر الشراء غير صحيح', 400, { field: 'price' });
  const method = String(p.payment_method || 'cash').toLowerCase();
  const walletType = WALLET_OF[method];
  if (!walletType) throw HeldError('validation', 'طريقة الدفع غير معروفة', 400, { field: 'payment_method' });
  const condition = p.condition ? normCondition(p.condition) : (m.condition || 'used');
  const expected = p.expected_price == null || p.expected_price === '' ? 0 : Number(p.expected_price);
  if (!Number.isFinite(expected) || expected < 0) throw HeldError('validation', 'سعر البيع المتوقع غير صحيح', 400, { field: 'expected_price' });
  const actor = actorOf(session);
  const imeis = imeisOf(m);
  const label = deviceLabel(m);

  // 1) إعادة الفحص (الحالة ممكن تكون اتغيّرت من وقت الإنشاء)
  const bl = blacklistHit(db, imeis);
  if (bl) {
    db.transaction(() => {
      addEvent(db, h0.id, 'pay_blocked', actor, { reason: 'blacklisted', imei: bl.imei });
      blacklistNotify(db, h0.id, m, { name: h0.seller_employee_name || actor.name }, 'pay');
    })();
    throw HeldError('blacklisted', 'الجهاز ده مبلّغ عنه — ماتشتريهوش', 409, { imei: bl.imei });
  }

  let out;
  try {
    db.transaction(() => {
      const dup = imeiConflict(db, imeis, h0.id);
      if (dup) throw HeldError('imei_exists', 'الـIMEI ده دخل المخزون خلاص', 409, dup);
      // 2) الجهاز (نسخة inventory-add)
      const dev = insertDeviceRow(db, {
        type: m.type, model: m.model, storage: m.storage, ram: m.ram, condition, color: m.color,
        imei1: m.imei1, imei2: m.imei2, purchase_cost: price, expected_price: expected,
        battery_health: m.battery_health, battery_cycles: m.battery_cycles, has_box: m.has_box ? 1 : 0, status: 'in_stock',
        source: 'customer', source_name: m.seller_name, notes: `شراء من البائع ${h0.number}${m.notes ? ' — ' + m.notes : ''}`,
        warehouse_id: p.warehouse_id, machine_category: m.machine_category, thread_count: m.thread_count,
        power_type: m.power_type, needle_type: m.needle_type, motor_condition: m.motor_condition,
      });
      failpoint('after_device');
      // 3) فاتورة الشراء (نسخة purchase-add) — مدفوعة بالكامل من درج الكاشير
      const purchaseId = insertPurchaseRow(db, {
        device_id: dev.id, source_type: 'customer', party_name: m.seller_name, party_phone: m.seller_phone,
        total_cost: price, paid_now: price, payment_method: PM_COL_OF[walletType], notes: `[POS] شراء من البائع ${h0.number}`,
        device_type: m.type, device_model: m.model, device_color: m.color, device_storage: m.storage, device_condition: condition,
        imei1: m.imei1, imei2: m.imei2, battery_health: m.battery_health == null ? '' : m.battery_health,
        battery_cycles: m.battery_cycles,
        has_box: m.has_box ? 'with_box' : 'without_box', expected_price: expected, purchase_type: 'customer',
        machine_category: m.machine_category, thread_count: m.thread_count, power_type: m.power_type,
        needle_type: m.needle_type, motor_condition: m.motor_condition,
      });
      failpoint('after_purchase');
      const drawer = insertDrawerOut(db, session, {
        amount: r2(price), walletType, walletId: p.wallet_id || null, deviceId: dev.id,
        label, partyName: m.seller_name, number: h0.number,
      });
      failpoint('after_drawer');
      // 4) الطلب completed
      const invoiceNumber = `PUR-${purchaseId}`;
      const ref = { device_id: dev.id, purchase_id: purchaseId, ledger_id: drawer.ledgerId, short_code: dev.short_code };
      const now = nowStamp();
      const ch = db.prepare(`UPDATE held_invoices SET status = 'completed', completed_at = ?, invoice_number = ?, result_ref = ?, subtotal = ?, total = ?,
          claimed_by_user_id = COALESCE(claimed_by_user_id, ?), claimed_by_name = COALESCE(claimed_by_name, ?), claim_expires_at = NULL, updated_at = ?, sync_dirty = 1
        WHERE id = ? AND status IN ('open','claimed')`)
        .run(now, invoiceNumber, JSON.stringify(ref), r2(price), r2(price), session.userId || null, actor.name, now, h0.id).changes;
      if (ch !== 1) throw HeldError('already_final', 'الطلب اتغيّر حالاً', 409);
      if (Math.abs(price - Number(m.agreed_price)) > 0.005 || condition !== (m.condition || 'used')) {
        addEvent(db, h0.id, 'repriced', actor, { from: m.agreed_price, to: r2(price), condition_from: m.condition, condition_to: condition });
      }
      addEvent(db, h0.id, 'completed', actor, Object.assign({ invoice_number: invoiceNumber, price: r2(price), payment_method: walletType, withdraw_from_safe: drawer.withdrawFromSafe }, ref));
      // 5) push للمالك (قرار 8) — الطابور جوّه نفس الـcommit، الإرسال بعده
      enqueueOwnerNotification(db, h0.id, {
        title: 'اتشرى جهاز',
        message: `${label} بـ ${fmt(price)} — البائع ${h0.seller_employee_name || m.seller_name}، الكاشير ${actor.name || ''}`.trim(),
        data: { kind: 'held_purchase_paid', held_id: h0.id, number: h0.number, device_id: dev.id, purchase_id: purchaseId },
      });
      out = Object.assign({ ok: true, invoice_number: invoiceNumber, withdraw_from_safe: drawer.withdrawFromSafe }, ref);
    })();
  } catch (e) {
    if (e && e.name === 'HeldError') throw e;
    const msg = String((e && e.message) || e);
    if (/failpoint:/.test(msg)) throw HeldError('pay_failed', 'فشل الدفع — مااتسجّلش أي حاجة', 500, { cause: msg });
    if (/رصيد|negative|سالب|insufficient/i.test(msg)) throw HeldError('insufficient_funds', 'الرصيد مش مكفّي — مااتسجّلش أي حاجة', 409, { cause: msg });
    throw e;
  }
  audit('HELD_PURCHASE_PAID', { id: h0.id, number: h0.number, device_id: out.device_id, purchase_id: out.purchase_id, price: r2(price) }, session.userId);
  return out;
}

// ═══════════════════════════════════════════════════════════════════════════
// cancel — سبب إجباري (الكاشير)؛ المنطق نفسه = cancelHeld بتاع T1
// ═══════════════════════════════════════════════════════════════════════════
function cancelPurchase(db, session, id, p) {
  p = p || {};
  const h = loadPurchase(db, id);
  const mobile = !!(session && session.isSystem);
  if (!mobile && !String(p.reason || '').trim()) throw HeldError('validation', 'سبب الإلغاء مطلوب', 400, { field: 'reason' });
  return held().cancelHeld(db, session, h.id, p);
}

// ═══════════════════════════════════════════════════════════════════════════
// الراوتات — db.js → held-invoices dispatch → هنا (الحارس المركزي: held-purchases = purchases)
// ═══════════════════════════════════════════════════════════════════════════
async function handle(req, route, url, session) {
  if (!(route === 'held-purchases' || route.startsWith('held-purchases/'))) return null;
  const hv = held();
  const db = ctx.getDb();
  const m = req.method;
  try {
    if (route === 'held-purchases') {
      if (m === 'POST') return okJson(createPurchase(db, session, await ctx.body(req)));
      if (m === 'GET') {
        const q = Object.fromEntries(url.searchParams.entries());
        return okJson(hv.listHeld(db, session, Object.assign({}, q, { kind: 'purchase' })));
      }
      return null;
    }
    const parts = route.split('/');
    const id = Number(parts[1]);
    if (!Number.isInteger(id) || id <= 0) throw HeldError('validation', 'رقم الطلب غير صحيح', 400);
    const action = parts[2] || '';
    if (parts.length === 2 && m === 'GET') {
      const h = loadPurchase(db, id);
      const events = db.prepare(`SELECT * FROM held_invoice_events WHERE held_invoice_id = ? AND event <> 'owner_notify' ORDER BY id`).all(id);
      return okJson({ ok: true, held: h, meta: parseMeta(h), events });
    }
    if (action === 'context' && m === 'GET') return okJson(purchaseContext(db, session, id));
    if (action === 'pay' && m === 'POST') return okJson(payPurchase(db, session, id, await ctx.body(req)));
    if (action === 'cancel' && m === 'POST') return okJson(cancelPurchase(db, session, id, await ctx.body(req)));
    return null;
  } catch (e) {
    if (e && e.name === 'HeldError') return hv.errorResponse(e);
    if (e instanceof Response) return e;
    throw e;
  }
}

/** بيتنادى من db/held-invoices.js register() — بيرجّع الـhandler */
function register(deps) {
  if (deps && deps.held) H = deps.held;
  if (deps && typeof deps.notifyOwners === 'function') setOwnerNotifier(deps.notifyOwners);
  return handle;
}

module.exports = {
  register, handle,
  createPurchase, purchaseContext, payPurchase, cancelPurchase, modelPrices,
  insertDeviceRow, insertPurchaseRow, insertDrawerOut,
  blacklistHit, imeiConflict,
  enqueueOwnerNotification, pendingOwnerNotifications, markOwnerNotified, setOwnerNotifier,
  _setFailpoint,
};

