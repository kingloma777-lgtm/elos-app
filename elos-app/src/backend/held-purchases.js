'use strict';

/**
 * 🛒 الشراء من البائع (P4 — T4) — منقول من `elos-full/db/held-purchases.js` (640 سطرًا).
 *
 * التصميم: «طلب شراء» = صف `held_invoices(kind='purchase', number='HP-…', purchase_meta=JSON)`
 * بلا حجز ولا فلوس (الجهاز لسه مش عندنا). و«دفع واستلام» (يحتاج `purchases.write`)
 * معاملة واحدة: إعادة فحص البلاك ليست + IMEI ← `insertDeviceRow` ← `insertPurchaseRow`
 * ← حركة درج الكاشير (`cash_ledger` out بـ`user_id` الكاشير، مع سحب الفرق من الخزنة
 * لو الدرج مش مكفّي) ← `completed`. أي خطوة تقع = rollback كامل.
 *
 * ═══ الراوتات ═══
 *   GET/POST held-purchases
 *   GET      held-purchases/:id            · {ok, held, meta, events}
 *   GET      held-purchases/:id/context    · آخر أسعار الموديل + البلاك ليست + تعارض IMEI
 *   POST     held-purchases/:id/pay        · دفع واستلام
 *   POST     held-purchases/:id/cancel     · سبب إجباري للديسكتوب
 *
 * ═══ فروق معلنة ═══
 *   • لا إشعارات push للمالك في خلفيتنا: `owner_notify` يُسجَّل في الطابور
 *     (`pendingOwnerNotifications`) و`setOwnerNotifier` متاح لمن يربطه لاحقًا.
 *   • `ensureWalletId`/`getDrawerBalance` هنا منقولان حرفيًا من `db/wallet-guard.js`
 *     (فرع الجهاز + نافذة آخر تقفيلة شفت + إنشاء الافتراضية باسمها) لأن
 *     `wallets.js` عندنا مبسّط على الفرع 1.
 */

const { withTransaction } = require('./tx');
const { currentBranchId } = require('./settings');
const { sanitizeName, sanitizePhone, sanitizeNotes } = require('./text');
const { normalizeBrand } = require('./brands');
const { machineFields } = require('./device-fields');
const { normalizeBatteryCycles } = require('./battery-cycles');
const authz = require('../main/authz');
const { HeldError, HeldInvoicesBackend, stamp, parseStamp, newQrToken } = require('./held-invoices');

const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const pad2 = (n) => String(n).padStart(2, '0');
const nowStamp = () => stamp();

// ───────────────────────────── نقطة فشل اختيارية (للتستات) ─────────────────
let _failpoint = null;
function _setFailpoint(name) { _failpoint = name || null; }
function failpoint(name) {
  if (_failpoint === name) throw new Error(`failpoint:${name}`);
}

const FINAL = new Set(['completed', 'cancelled', 'expired']);
const CONDITIONS = ['new', 'like_new', 'used', 'faulty'];
const WALLET_OF = { cash: 'cash', mobile_wallet: 'mobile_wallet', wallet: 'mobile_wallet', transfer: 'mobile_wallet', card: 'mobile_wallet', bank: 'bank' };
const PM_COL_OF = { cash: 'cash', mobile_wallet: 'transfer', bank: 'transfer' };
const DEFAULT_WALLET_NAMES = {
  cash: 'كاش سائل - افتراضي',
  mobile_wallet: 'محفظة إلكترونية - افتراضي',
  bank: 'حساب بنكي - افتراضي',
};

/** `sanitizeIMEI` — context.js:314: أرقام فقط، 15 حرفًا. */
const sanitizeIMEI = (imei) => (imei ? String(imei).replace(/\D/g, '').substring(0, 15) : '');
const deviceLabel = (m) => [m.type, m.model, m.storage].filter(Boolean).join(' ') || 'جهاز';
const fmt = (n) => Number(n || 0).toLocaleString('en-US', { maximumFractionDigits: 2 });

class HeldPurchasesBackend {
  constructor({ db, views, held } = {}) {
    if (!db) throw new Error('قاعدة البيانات مطلوبة لشريحة الشراء من البائع');
    this.app = db;
    this.views = views || null;
    this.held = held || new HeldInvoicesBackend({ db, views });
    this._notifier = null;
  }

  get conn() { return this.app.db; }

  _tx(fn) { return withTransaction(this.conn, fn); }

  _branch() { return currentBranchId(this.conn); }

  _audit(action, details, userId) {
    try {
      const id = Number(userId);
      this.conn.prepare('INSERT INTO audit_log(action, details, user_id) VALUES (?, ?, ?)')
        .run(action, JSON.stringify(details), Number.isInteger(id) && id > 0 ? id : null);
    } catch (_e) { /* السجل لا يمنع العملية */ }
  }

  setOwnerNotifier(fn) { this._notifier = typeof fn === 'function' ? fn : null; }

  // ══════════════════════════════════════════════════════════════════
  // الإشعارات
  // ══════════════════════════════════════════════════════════════════
  enqueueOwnerNotification(heldId, n) {
    const payload = { title: n.title, message: n.message, data: n.data || {} };
    let eventId = null;
    if (heldId) {
      const info = this.conn.prepare(`INSERT INTO held_invoice_events (held_invoice_id, event, actor_user_id, actor_name, actor_source, details, created_at)
        VALUES (?, 'owner_notify', NULL, 'system', 'system', ?, ?)`).run(heldId, JSON.stringify(Object.assign({ sent: false }, payload)), nowStamp());
      eventId = Number(info.lastInsertRowid);
    }
    this._audit('HELD_OWNER_NOTIFY', Object.assign({ held_id: heldId || null }, payload), null);
    if (this._notifier) {
      Promise.resolve().then(() => this._notifier(payload)).then(() => {
        if (eventId) this.markOwnerNotified(eventId);
      }).catch(() => { /* المحاولة الجاية من drain */ });
    }
    return eventId;
  }

  markOwnerNotified(eventId) {
    try {
      const e = this.conn.prepare(`SELECT details FROM held_invoice_events WHERE id = ? AND event = 'owner_notify'`).get(eventId);
      if (!e) return;
      const d = JSON.parse(e.details || '{}');
      d.sent = true;
      this.conn.prepare('UPDATE held_invoice_events SET details = ? WHERE id = ?').run(JSON.stringify(d), eventId);
    } catch (_e) { /* ignore */ }
  }

  pendingOwnerNotifications() {
    return this.conn.prepare(`SELECT e.id, e.held_invoice_id, e.details, e.created_at FROM held_invoice_events e
      WHERE e.event = 'owner_notify' AND json_extract(e.details, '$.sent') = 0 ORDER BY e.id`).all()
      .map((r) => Object.assign({ id: r.id, held_invoice_id: r.held_invoice_id, created_at: r.created_at }, JSON.parse(r.details || '{}')));
  }

  // ══════════════════════════════════════════════════════════════════
  // مساعدات
  // ══════════════════════════════════════════════════════════════════
  actorOf(session) {
    if (!session) return { id: null, name: 'system', source: 'system' };
    const mobile = !!session.isSystem;
    const meta = session.mobileRequest || {};
    return {
      id: session.userId || null,
      name: mobile ? (meta.requested_by_name || session.displayName || session.username || 'mobile') : (session.displayName || session.username || null),
      source: mobile ? 'mobile' : 'desktop',
    };
  }

  addEvent(heldId, event, actor, details) {
    const a = actor || { id: null, name: 'system', source: 'system' };
    this.conn.prepare(`INSERT INTO held_invoice_events (held_invoice_id, event, actor_user_id, actor_name, actor_source, details, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)`)
      .run(heldId, event, a.id, a.name, a.source, details ? JSON.stringify(details) : null, nowStamp());
  }

  nextNumber(branchId) {
    const conn = this.conn;
    conn.prepare(`INSERT OR IGNORE INTO invoice_counters (branch_id, type, prefix, last_number, padding) VALUES (?, 'held_purchase', 'HP-', 0, 4)`).run(branchId);
    conn.prepare(`UPDATE invoice_counters SET last_number = last_number + 1, updated_at = datetime('now','localtime') WHERE branch_id = ? AND type = 'held_purchase'`).run(branchId);
    const c = conn.prepare(`SELECT prefix, last_number, padding FROM invoice_counters WHERE branch_id = ? AND type = 'held_purchase'`).get(branchId);
    return `${c.prefix}${String(c.last_number).padStart(c.padding || 4, '0')}`;
  }

  memberStatus(userId) {
    if (!userId) return null;
    try {
      if (!this.conn.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'cloud_members'`).get()) return null;
      const r = this.conn.prepare('SELECT status FROM cloud_members WHERE user_id = ?').get(userId);
      return r ? r.status : null;
    } catch (_e) { return null; }
  }

  activeEmployee(id) {
    const n = Number(id);
    if (!Number.isInteger(n) || n <= 0) return null;
    return this.conn.prepare(`SELECT id, name FROM employees WHERE id = ? AND status = 'active'`).get(n) || null;
  }

  isSupervisor(session) { return !!session && (session.role === 'admin' || session.role === 'manager'); }

  hasPurchasesWrite(session) {
    try { return authz.hasPermission(session && session.permissions, 'purchases', 'write'); } catch (_e) { return false; }
  }

  denyMobile(session) {
    if (session && session.isSystem) throw new HeldError('forbidden_from_mobile', 'العملية دي من الكمبيوتر بس', 403);
  }

  parseMeta(h) {
    try { return JSON.parse(h.purchase_meta || '{}') || {}; } catch (_e) { return {}; }
  }

  loadPurchase(id) {
    const n = Number(id);
    if (!Number.isInteger(n) || n <= 0) throw new HeldError('validation', 'رقم الطلب غير صحيح', 400);
    const h = this.conn.prepare('SELECT * FROM held_invoices WHERE id = ?').get(n);
    if (!h || h.kind !== 'purchase' || Number(h.branch_id) !== Number(this._branch())) {
      throw new HeldError('not_found', 'طلب الشراء مش موجود', 404);
    }
    return h;
  }

  normCondition(v) {
    if (v == null || String(v).trim() === '') return 'used';
    const c = String(v).trim().toLowerCase();
    if (!CONDITIONS.includes(c)) throw new HeldError('validation', 'حالة الجهاز غير معروفة', 400, { field: 'condition', allowed: CONDITIONS });
    return c;
  }

  imeisOf(m) {
    return [m.imei1, m.imei2].map((x) => (x == null ? '' : String(x).trim())).filter(Boolean);
  }

  blacklistHit(imeis) {
    if (!imeis.length) return null;
    return this.conn.prepare(`SELECT id, imei, reason, device_name FROM device_blacklist
      WHERE status = 'active' AND imei IN (${imeis.map(() => '?').join(',')}) LIMIT 1`).get(...imeis) || null;
  }

  /** IMEI موجود في المخزون (نفس شرط inventory-add) أو في طلب شراء تاني مفتوح */
  imeiConflict(imeis, excludeHeldId) {
    if (!imeis.length) return null;
    const conn = this.conn;
    const ph = imeis.map(() => '?').join(',');
    const dev = conn.prepare(`SELECT id, model, status FROM devices
      WHERE (imei1 IN (${ph}) OR imei2 IN (${ph})) AND status NOT IN ('sold','archived','scrapped','returned') LIMIT 1`).get(...imeis, ...imeis);
    if (dev) return { device_id: dev.id, model: dev.model, status: dev.status };
    const h = conn.prepare(`SELECT id, number FROM held_invoices
      WHERE kind = 'purchase' AND status IN ('open','claimed') AND id <> ?
        AND (json_extract(purchase_meta, '$.imei1') IN (${ph}) OR json_extract(purchase_meta, '$.imei2') IN (${ph})) LIMIT 1`)
      .get(Number(excludeHeldId) || -1, ...imeis, ...imeis);
    if (h) return { held_id: h.id, number: h.number };
    return null;
  }

  blacklistNotify(heldId, m, actor, when) {
    this.enqueueOwnerNotification(heldId, {
      title: 'محاولة شراء جهاز مبلّغ عنه',
      message: `${actor && actor.name ? actor.name : 'بائع'} حاول يشتري ${deviceLabel(m)} — IMEI ${this.imeisOf(m).join(' / ')} في البلاك ليست${when === 'pay' ? ' (وقت الدفع)' : ''}`,
      data: { kind: 'held_purchase_blacklisted', held_id: heldId || null, stage: when },
    });
  }

  // ══════════════════════════════════════════════════════════════════
  // محافظ الدرج — منقول حرفيًا من db/wallet-guard.js (فرع الجهاز)
  // ══════════════════════════════════════════════════════════════════
  ensureWalletId(walletType, providedWalletId) {
    const conn = this.conn;
    const branch = this._branch();
    const type = DEFAULT_WALLET_NAMES[walletType] ? walletType : 'cash';
    if (providedWalletId) {
      const id = parseInt(providedWalletId, 10);
      if (!Number.isNaN(id) && id > 0) {
        const exists = conn.prepare(`SELECT id FROM payment_wallets WHERE id = ? AND type = ? AND is_active = 1 AND branch_id = ?`).get(id, type, branch);
        if (exists) return id;
      }
    }
    const def = conn.prepare(`SELECT id FROM payment_wallets WHERE type = ? AND is_default = 1 AND is_active = 1 AND branch_id = ? LIMIT 1`).get(type, branch);
    if (def) return def.id;
    const any = conn.prepare(`SELECT id FROM payment_wallets WHERE type = ? AND is_active = 1 AND branch_id = ? LIMIT 1`).get(type, branch);
    if (any) return any.id;
    const created = conn.prepare(`INSERT INTO payment_wallets (name, type, is_default, is_active, branch_id) VALUES (?, ?, 1, 1, ?)`)
      .run(DEFAULT_WALLET_NAMES[type], type, branch);
    return Number(created.lastInsertRowid);
  }

  getDrawerBalance(walletType, walletId) {
    const conn = this.conn;
    const type = walletType || 'cash';
    const branch = this._branch();
    let id = null;
    if (walletId) {
      const n = parseInt(walletId, 10);
      if (!Number.isNaN(n) && n > 0) id = n;
    }
    if (!id) {
      try { id = this.ensureWalletId(type, null); } catch (_e) { id = null; }
    }
    const legacy = `(wallet_id IS NULL AND (wallet_type = ? OR (wallet_type IS NULL AND ? = 'cash')))`;
    const where = id ? `(wallet_id = ? OR ${legacy})` : legacy;
    const params = id ? [id, type, type] : [type, type];
    const lastClosing = conn.prepare(`SELECT closed_at FROM shift_closings WHERE branch_id = ? ORDER BY closed_at DESC LIMIT 1`).get(branch);
    let windowSql = '';
    const windowParams = [];
    if (lastClosing && lastClosing.closed_at) {
      windowSql = ` AND datetime(created_at) > datetime(?)`;
      windowParams.push(lastClosing.closed_at);
    }
    const row = conn.prepare(`
      SELECT COALESCE(SUM(CASE kind WHEN 'in' THEN amount ELSE -amount END), 0) AS bal
      FROM cash_ledger
      WHERE branch_id = ? AND (${where})${windowSql}
    `).get(branch, ...params, ...windowParams);
    return row ? row.bal : 0;
  }

  ownWarehouseId(requested) {
    const conn = this.conn;
    const b = this._branch();
    const fallback = () => {
      try {
        const row = conn.prepare(`SELECT id FROM warehouses WHERE branch_id = ? AND type='devices' AND COALESCE(is_storage_only,0)=0 AND COALESCE(is_active,1)=1 ORDER BY id ASC LIMIT 1`).get(b);
        return row ? row.id : 1;
      } catch (_e) { return 1; }
    };
    const id = Number(requested);
    if (!Number.isInteger(id) || id <= 0) return fallback();
    try {
      const w = conn.prepare('SELECT id, branch_id FROM warehouses WHERE id = ?').get(id);
      if (!w || Number(w.branch_id) !== b) return fallback();
      return id;
    } catch (_e) { return fallback(); }
  }

  // ══════════════════════════════════════════════════════════════════
  // insertDeviceRow / insertPurchaseRow / insertDrawerOut
  // ══════════════════════════════════════════════════════════════════
  insertDeviceRow(d) {
    const conn = this.conn;
    const type = normalizeBrand(String(d.type || '').trim());
    const model = String(d.model || '').trim();
    if (!type) throw new HeldError('validation', 'نوع الجهاز مطلوب', 400);
    if (!model) throw new HeldError('validation', 'الموديل مطلوب', 400);
    const imei1 = String(d.imei1 || '').trim();
    const imei2 = String(d.imei2 || '').trim();
    if (imei1 && imei2 && imei1 === imei2) throw new HeldError('validation', 'IMEI 1 و IMEI 2 متطابقين — راجع الأرقام', 400);
    const dupSql = `SELECT id, model FROM devices WHERE (imei1 = ? OR imei2 = ?) AND status NOT IN ('sold','archived','scrapped','returned')`;
    for (const im of [imei1, imei2]) {
      if (!im) continue;
      const dup = conn.prepare(dupSql).get(im, im);
      if (dup) throw new HeldError('imei_exists', `IMEI موجود بالفعل في المخزون: ${im} (${dup.model})`, 409, { device_id: dup.id });
    }

    let short_code = String(d.short_code || '').trim();
    if (short_code) {
      if (conn.prepare(`SELECT id FROM devices WHERE short_code = ?`).get(short_code)) throw new HeldError('validation', `الباركود ${short_code} موجود مسبقاً`, 400);
    } else {
      const last = conn.prepare(`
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
    const battery_cycles = normalizeBatteryCycles(d.battery_cycles, type, condition);
    const machine = machineFields(d);
    const info = conn.prepare(`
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
      d.supplier_id ? Number(d.supplier_id) : null, String(d.notes || '').trim(), this.ownWarehouseId(d.warehouse_id), short_code,
      machine.machine_category, machine.thread_count, machine.power_type, machine.needle_type, machine.motor_condition
    );
    return { id: Number(info.lastInsertRowid), short_code, type, model };
  }

  insertPurchaseRow(p) {
    const conn = this.conn;
    const deviceId = Number(p.device_id);
    if (!Number.isInteger(deviceId) || deviceId <= 0) throw new HeldError('validation', 'رقم الجهاز مطلوب', 400);
    const num = (v, def) => { const n = Number(v); return Number.isFinite(n) ? n : def; };
    let pm = String(p.payment_method || 'cash').toLowerCase();
    if (!['cash', 'card', 'transfer'].includes(pm)) pm = 'cash';
    const deviceType = normalizeBrand(p.device_type || '');
    const deviceCondition = String(p.device_condition || '').trim();
    const battery_cycles = normalizeBatteryCycles(p.battery_cycles, deviceType, deviceCondition);
    const machine = machineFields(p);
    const info = conn.prepare(`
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
      machine.machine_category, machine.thread_count, machine.power_type, machine.needle_type, machine.motor_condition
    );
    if (p.warehouse_id != null && p.warehouse_id !== '' && Number.isInteger(Number(p.warehouse_id))) {
      conn.prepare(`UPDATE devices SET warehouse_id = ?, updated_at = datetime('now', 'localtime') WHERE id = ?`).run(Number(p.warehouse_id), deviceId);
    }
    return Number(info.lastInsertRowid);
  }

  insertDrawerOut(session, o) {
    const conn = this.conn;
    const walletType = o.walletType || 'cash';
    const walletId = this.ensureWalletId(walletType, o.walletId || null);
    const userId = session.userId || null;
    const username = session.username || 'unknown';
    let withdrawFromSafe = 0;
    if (walletType === 'cash') {
      const bal = this.getDrawerBalance('cash', walletId);
      if (bal < o.amount - 1e-9) {
        withdrawFromSafe = r2(o.amount - Math.max(0, bal));
        conn.prepare(`INSERT INTO safe_transactions(type, amount, category, description, payment_method, wallet_type, wallet_id, reference_type, reference_id, created_by)
          VALUES ('withdrawal', ?, 'سحب لدرج الكاش', ?, 'cash', 'cash', ?, 'pos_purchase', ?, 'pos')`)
          .run(withdrawFromSafe, `[POS] سحب لشراء جهاز من البائع: ${o.label}`, walletId, o.deviceId);
        conn.prepare(`INSERT INTO cash_ledger(kind, amount, ref, note, wallet_type, wallet_id, user_id, username)
          VALUES ('in', ?, 'safe_withdraw', ?, 'cash', ?, ?, ?)`)
          .run(withdrawFromSafe, `[POS] سحب من الخزنة لشراء جهاز ${o.number}`, walletId, userId, username);
      }
    }
    const info = conn.prepare(`INSERT INTO cash_ledger(kind, amount, ref, note, wallet_type, wallet_id, user_id, username)
      VALUES ('out', ?, 'pos_purchase', ?, ?, ?, ?, ?)`)
      .run(o.amount, `[POS] شراء ${o.label} من ${o.partyName} (${o.number})`, walletType, walletId, userId, username);
    return { ledgerId: Number(info.lastInsertRowid), walletId, walletType, withdrawFromSafe };
  }

  // ══════════════════════════════════════════════════════════════════
  // create
  // ══════════════════════════════════════════════════════════════════
  cardOf(h) {
    return { ok: true, id: h.id, number: h.number, kind: 'purchase', branch_id: h.branch_id, qr_token: h.qr_token, expires_at: h.expires_at, total: h.total, status: h.status };
  }

  createPurchase(p, session) {
    const conn = this.conn;
    p = p || {};
    const mobile = !!(session && session.isSystem);
    const meta = (session && session.mobileRequest) || {};
    const settings = this.held.getHeldSettings();
    const branchId = this._branch();
    const crid = p.client_request_id || (mobile ? meta.client_request_id : null);
    const clientRequestId = crid ? String(crid).slice(0, 80) : null;

    if (clientRequestId) {
      const prev = conn.prepare('SELECT * FROM held_invoices WHERE client_request_id = ?').get(clientRequestId);
      if (prev) return Object.assign(this.cardOf(prev), { duplicate: true });
    }

    // V0/V1/V7 — نفس فاتورة البيع
    let seller = null, sellerUserId = null, sellerRole = null;
    if (mobile) {
      const st = this.memberStatus(meta.requested_by_user_id);
      if (st && st !== 'active') throw new HeldError('member_inactive', 'حسابك موقوف — كلّم المالك', 403);
      sellerRole = meta.requested_by_role || null;
      sellerUserId = meta.requested_by_user_id || null;
      if (!sellerRole) throw new HeldError('seller_invalid', 'حسابك مش مربوط بموظف نشط — كلّم المالك', 403);
      seller = this.activeEmployee(meta.seller_employee_local_id);
      if (sellerRole === 'salesperson' && !seller) throw new HeldError('seller_invalid', 'حسابك مش مربوط بموظف نشط — كلّم المالك', 403);
      const sentMs = parseStamp(p.sent_at);
      if (Number.isFinite(sentMs) && parseStamp(nowStamp()) - sentMs > settings.ttl_minutes * 60000) {
        throw new HeldError('stale_hold', 'الطلب اتأخر — ابعته تاني لو البائع لسه موجود', 409, { sent_at: p.sent_at, ttl_minutes: settings.ttl_minutes });
      }
    } else if (p.seller_employee_id != null && p.seller_employee_id !== '') {
      seller = this.activeEmployee(p.seller_employee_id);
      if (!seller) throw new HeldError('seller_invalid', 'البائع ده مش موظف نشط', 400);
    }

    // V6 — الحقول
    const str = (v, n) => (v == null ? '' : String(v).trim().slice(0, n || 100));
    const type = str(p.type, 60);
    const model = str(p.model, 100);
    if (!type) throw new HeldError('validation', 'نوع الجهاز مطلوب', 400, { field: 'type' });
    if (!model) throw new HeldError('validation', 'الموديل مطلوب', 400, { field: 'model' });
    const agreed = Number(p.agreed_price);
    if (!Number.isFinite(agreed) || agreed <= 0) throw new HeldError('validation', 'السعر المتفق عليه لازم يكون أكبر من صفر', 400, { field: 'agreed_price' });
    const sellerName = p.seller_name ? sanitizeName(String(p.seller_name), 100).trim() : '';
    if (!sellerName) throw new HeldError('validation', 'اسم البائع (صاحب الجهاز) إجباري', 400, { field: 'seller_name' });
    const sellerPhone = p.seller_phone ? sanitizePhone(String(p.seller_phone)) : '';
    if (sellerPhone.replace(/\D/g, '').length < 7) throw new HeldError('validation', 'تليفون البائع (صاحب الجهاز) إجباري', 400, { field: 'seller_phone' });
    const imei1 = p.imei1 ? sanitizeIMEI(p.imei1) : '';
    const imei2 = p.imei2 ? sanitizeIMEI(p.imei2) : '';
    if (imei1 && imei2 && imei1 === imei2) throw new HeldError('validation', 'IMEI 1 و IMEI 2 متطابقين', 400);
    const bh = p.battery_health == null || p.battery_health === '' ? null : Number(p.battery_health);
    if (bh != null && (!Number.isFinite(bh) || bh < 0 || bh > 100)) throw new HeldError('validation', 'صحة البطارية غير صحيحة', 400, { field: 'battery_health' });
    const condition = this.normCondition(p.condition);
    const cycles = normalizeBatteryCycles(p.battery_cycles, normalizeBrand(type), condition);

    const pmeta = {
      imei1: imei1 || null, imei2: imei2 || null, type, model,
      storage: str(p.storage, 30) || null, ram: str(p.ram, 30) || null, color: str(p.color, 40) || null,
      condition, battery_health: bh, battery_cycles: cycles,
      has_box: p.has_box === true || p.has_box === 1 || p.has_box === '1' || p.has_box === 'with_box',
      agreed_price: r2(agreed), seller_name: sellerName, seller_phone: sellerPhone,
      notes: p.notes ? sanitizeNotes(String(p.notes), 500) : null,
    };
    Object.assign(pmeta, machineFields(p));
    const imeis = this.imeisOf(pmeta);
    const actor = this.actorOf(session);

    // البلاك ليست (قرار 3 — الحماية الأولى) + push للمالك فوراً
    const bl = this.blacklistHit(imeis);
    if (bl) {
      this.blacklistNotify(null, pmeta, actor, 'create');
      this._audit('HELD_PURCHASE_BLACKLISTED', { imei: bl.imei, blacklist_id: bl.id, seller_employee_id: seller ? seller.id : null, stage: 'create' }, session && session.userId);
      throw new HeldError('blacklisted', 'الجهاز ده مبلّغ عنه — ماتشتريهوش', 409, { imei: bl.imei });
    }
    const dup = this.imeiConflict(imeis, null);
    if (dup) throw new HeldError('imei_exists', 'الـIMEI ده موجود في المخزون أو في طلب شراء مفتوح', 409, dup);

    let result;
    this._tx(() => {
      const number = this.nextNumber(branchId);
      const now = nowStamp();
      const info = conn.prepare(`INSERT INTO held_invoices
        (branch_id, kind, number, status, source, seller_employee_id, seller_employee_name, seller_user_id, seller_role, created_by_user_id,
         client_request_id, mobile_request_id, customer_name, customer_phone, subtotal, total, notes, expires_at, qr_token, purchase_meta,
         created_at, updated_at, sync_dirty)
        VALUES (?, 'purchase', ?, 'open', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`).run(
        branchId, number, mobile ? 'mobile' : 'desktop', seller ? seller.id : null, seller ? seller.name : null, sellerUserId, sellerRole,
        session ? session.userId || null : null, clientRequestId, meta.id ? String(meta.id) : null,
        sellerName, sellerPhone, pmeta.agreed_price, pmeta.agreed_price, pmeta.notes,
        stamp(parseStamp(now) + settings.ttl_minutes * 60000), newQrToken(), JSON.stringify(pmeta), now, now);
      const id = Number(info.lastInsertRowid);
      this.addEvent(id, 'created', actor, { kind: 'purchase', agreed_price: pmeta.agreed_price });
      result = this.cardOf(conn.prepare('SELECT * FROM held_invoices WHERE id = ?').get(id));
    });
    this._audit('HELD_PURCHASE_CREATED', { id: result.id, number: result.number, seller_employee_id: seller ? seller.id : null, agreed_price: pmeta.agreed_price }, session && session.userId);
    return result;
  }

  // ══════════════════════════════════════════════════════════════════
  // context — آخر أسعار الموديل
  // ══════════════════════════════════════════════════════════════════
  modelPrices(m, limit) {
    const n = Math.max(1, Math.min(10, Number(limit) || 3));
    const b = Number(this._branch());
    const args = { type: normalizeBrand(m.type || '') || '', model: String(m.model || '').trim(), storage: String(m.storage || '').trim(), b, n };
    const same = `LOWER(TRIM(d.type)) = LOWER(@type) AND LOWER(TRIM(d.model)) = LOWER(@model) AND LOWER(TRIM(COALESCE(d.storage,''))) = LOWER(@storage)`;
    const last_purchases = this.conn.prepare(`SELECT p.id, p.created_at AS date, p.total_cost AS cost, d.condition, p.source_type
      FROM purchases p JOIN devices d ON d.id = p.device_id
      WHERE ${same} AND p.branch_id = @b ORDER BY p.created_at DESC, p.id DESC LIMIT @n`).all(args);
    const last_sales = this.conn.prepare(`SELECT s.id, s.created_at AS date, (s.sell_price - COALESCE(s.discount,0)) AS price, d.condition
      FROM sales s JOIN devices d ON d.id = s.device_id
      WHERE ${same} AND s.branch_id = @b AND COALESCE(s.status,'completed') NOT IN ('returned','cancelled')
      ORDER BY s.created_at DESC, s.id DESC LIMIT @n`).all(args);
    return { last_purchases, last_sales };
  }

  purchaseContext(id, session) {
    this.denyMobile(session);
    const h = this.loadPurchase(id);
    const m = this.parseMeta(h);
    const imeis = this.imeisOf(m);
    const bl = this.blacklistHit(imeis);
    const dup = FINAL.has(h.status) ? null : this.imeiConflict(imeis, h.id);
    return Object.assign({ ok: true, id: h.id, number: h.number, status: h.status, meta: m, blacklisted: !!bl, imei_exists: dup }, this.modelPrices(m, 3));
  }

  // ══════════════════════════════════════════════════════════════════
  // pay — «دفع واستلام»
  // ══════════════════════════════════════════════════════════════════
  payPurchase(id, p, session) {
    const conn = this.conn;
    p = p || {};
    this.denyMobile(session);
    if (!session || !this.hasPurchasesWrite(session)) throw new HeldError('forbidden', '«دفع واستلام» محتاج صلاحية المشتريات (كتابة)', 403);
    const h0 = this.loadPurchase(id);
    if (h0.status === 'completed') {
      let ref = null; try { ref = JSON.parse(h0.result_ref || 'null'); } catch (_e) { /* ignore */ }
      return Object.assign({ ok: true, duplicate: true, invoice_number: h0.invoice_number }, ref || {});
    }
    if (FINAL.has(h0.status)) throw new HeldError('already_final', 'الطلب اتقفل خلاص', 409, { status: h0.status });
    if (h0.status === 'claimed' && Number(h0.claimed_by_user_id) !== Number(session.userId) && !this.isSupervisor(session)) {
      throw new HeldError('held_not_claimed_by_you', 'الطلب مع كاشير تاني', 409);
    }
    if (h0.status === 'open' && h0.expires_at && h0.expires_at < nowStamp()) throw new HeldError('held_expired', 'طلب الشراء انتهى', 409);

    const m = this.parseMeta(h0);
    const price = p.price == null || p.price === '' ? Number(m.agreed_price) : Number(p.price);
    if (!Number.isFinite(price) || price <= 0) throw new HeldError('validation', 'سعر الشراء غير صحيح', 400, { field: 'price' });
    const method = String(p.payment_method || 'cash').toLowerCase();
    const walletType = WALLET_OF[method];
    if (!walletType) throw new HeldError('validation', 'طريقة الدفع غير معروفة', 400, { field: 'payment_method' });
    const condition = p.condition ? this.normCondition(p.condition) : (m.condition || 'used');
    const expected = p.expected_price == null || p.expected_price === '' ? 0 : Number(p.expected_price);
    if (!Number.isFinite(expected) || expected < 0) throw new HeldError('validation', 'سعر البيع المتوقع غير صحيح', 400, { field: 'expected_price' });
    const actor = this.actorOf(session);
    const imeis = this.imeisOf(m);
    const label = deviceLabel(m);

    // 1) إعادة الفحص (الحالة ممكن تكون اتغيّرت من وقت الإنشاء)
    const bl = this.blacklistHit(imeis);
    if (bl) {
      this._tx(() => {
        this.addEvent(h0.id, 'pay_blocked', actor, { reason: 'blacklisted', imei: bl.imei });
        this.blacklistNotify(h0.id, m, { name: h0.seller_employee_name || actor.name }, 'pay');
      });
      throw new HeldError('blacklisted', 'الجهاز ده مبلّغ عنه — ماتشتريهوش', 409, { imei: bl.imei });
    }

    let out;
    try {
      this._tx(() => {
        const dup = this.imeiConflict(imeis, h0.id);
        if (dup) throw new HeldError('imei_exists', 'الـIMEI ده دخل المخزون خلاص', 409, dup);
        // 2) الجهاز (نسخة inventory-add)
        const dev = this.insertDeviceRow({
          type: m.type, model: m.model, storage: m.storage, ram: m.ram, condition, color: m.color,
          imei1: m.imei1, imei2: m.imei2, purchase_cost: price, expected_price: expected,
          battery_health: m.battery_health, battery_cycles: m.battery_cycles, has_box: m.has_box ? 1 : 0, status: 'in_stock',
          source: 'customer', source_name: m.seller_name, notes: `شراء من البائع ${h0.number}${m.notes ? ' — ' + m.notes : ''}`,
          warehouse_id: p.warehouse_id, machine_category: m.machine_category, thread_count: m.thread_count,
          power_type: m.power_type, needle_type: m.needle_type, motor_condition: m.motor_condition,
        });
        failpoint('after_device');
        // 3) فاتورة الشراء (نسخة purchase-add) — مدفوعة بالكامل من درج الكاشير
        const purchaseId = this.insertPurchaseRow({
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
        const drawer = this.insertDrawerOut(session, {
          amount: r2(price), walletType, walletId: p.wallet_id || null, deviceId: dev.id,
          label, partyName: m.seller_name, number: h0.number,
        });
        failpoint('after_drawer');
        // 4) الطلب completed
        const invoiceNumber = `PUR-${purchaseId}`;
        const ref = { device_id: dev.id, purchase_id: purchaseId, ledger_id: drawer.ledgerId, short_code: dev.short_code };
        const now = nowStamp();
        const ch = conn.prepare(`UPDATE held_invoices SET status = 'completed', completed_at = ?, invoice_number = ?, result_ref = ?, subtotal = ?, total = ?,
            claimed_by_user_id = COALESCE(claimed_by_user_id, ?), claimed_by_name = COALESCE(claimed_by_name, ?), claim_expires_at = NULL, updated_at = ?, sync_dirty = 1
          WHERE id = ? AND status IN ('open','claimed')`)
          .run(now, invoiceNumber, JSON.stringify(ref), r2(price), r2(price), session.userId || null, actor.name, now, h0.id).changes;
        if (ch !== 1) throw new HeldError('already_final', 'الطلب اتغيّر حالاً', 409);
        if (Math.abs(price - Number(m.agreed_price)) > 0.005 || condition !== (m.condition || 'used')) {
          this.addEvent(h0.id, 'repriced', actor, { from: m.agreed_price, to: r2(price), condition_from: m.condition, condition_to: condition });
        }
        this.addEvent(h0.id, 'completed', actor, Object.assign({ invoice_number: invoiceNumber, price: r2(price), payment_method: walletType, withdraw_from_safe: drawer.withdrawFromSafe }, ref));
        // 5) push للمالك (قرار 8) — الطابور جوّه نفس الـcommit، الإرسال بعده
        this.enqueueOwnerNotification(h0.id, {
          title: 'اتشرى جهاز',
          message: `${label} بـ ${fmt(price)} — البائع ${h0.seller_employee_name || m.seller_name}، الكاشير ${actor.name || ''}`.trim(),
          data: { kind: 'held_purchase_paid', held_id: h0.id, number: h0.number, device_id: dev.id, purchase_id: purchaseId },
        });
        out = Object.assign({ ok: true, invoice_number: invoiceNumber, withdraw_from_safe: drawer.withdrawFromSafe }, ref);
      });
    } catch (e) {
      if (e && e.name === 'HeldError') throw e;
      const msg = String((e && e.message) || e);
      if (/failpoint:/.test(msg)) throw new HeldError('pay_failed', 'فشل الدفع — مااتسجّلش أي حاجة', 500, { cause: msg });
      if (/رصيد|negative|سالب|insufficient/i.test(msg)) throw new HeldError('insufficient_funds', 'الرصيد مش مكفّي — مااتسجّلش أي حاجة', 409, { cause: msg });
      throw e;
    }
    this._audit('HELD_PURCHASE_PAID', { id: h0.id, number: h0.number, device_id: out.device_id, purchase_id: out.purchase_id, price: r2(price) }, session.userId);
    return out;
  }

  // ══════════════════════════════════════════════════════════════════
  // cancel — سبب إجباري للديسكتوب؛ المنطق نفسه = cancelHeld
  // ══════════════════════════════════════════════════════════════════
  cancelPurchase(id, p, session) {
    p = p || {};
    const h = this.loadPurchase(id);
    const mobile = !!(session && session.isSystem);
    if (!mobile && !String(p.reason || '').trim()) throw new HeldError('validation', 'سبب الإلغاء مطلوب', 400, { field: 'reason' });
    return this.held.cancelHeld(h.id, p, session);
  }

  // ══════════════════════════════════════════════════════════════════
  // القراءة
  // ══════════════════════════════════════════════════════════════════
  listPurchases(q, session) {
    return this.held.listHeld(Object.assign({}, q || {}, { kind: 'purchase' }), session);
  }

  getPurchaseDetail(id) {
    const h = this.loadPurchase(id);
    const events = this.conn.prepare(`SELECT * FROM held_invoice_events WHERE held_invoice_id = ? AND event <> 'owner_notify' ORDER BY id`).all(Number(id));
    return { ok: true, held: h, meta: this.parseMeta(h), events };
  }
}

module.exports = {
  HeldPurchasesBackend,
  _setFailpoint,
  failpoint,
};
