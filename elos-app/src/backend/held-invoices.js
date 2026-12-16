'use strict';

/**
 * 🧾 الفاتورة المعلّقة باسم البائع — منقول من `elos-full/db/held-invoices.js` (1383 سطرًا).
 *
 * التصميم: الفاتورة المعلّقة **حجز وسجل** لا حركة فلوس:
 *   • الجداول (ترحيل 185): `held_invoices` · `held_invoice_items` · `held_invoice_events`
 *     + `devices.held_invoice_id` + عدّادات `held`/`held_purchase` لكل فرع.
 *   • الحجز: الجهاز `status='reserved'` + `held_invoice_id`؛ الإكسسوار/القطع كميات
 *     محسوبة من `held_invoice_items` (`heldReservedQty`) — الكمية الفعلية لا تُخصم إلا عند الدفع.
 *   • الدفع = `pos-checkout` نفسه بـ`held_invoice_id` (بينادي `prepareCheckout` ·
 *     `checkoutDeviceOk` · `assertQtyAvailable` · `completeHeld`).
 *   • كل الكتابة داخل `withTransaction`؛ أي فشل = تراجع كامل (لا حجز نص-نص).
 *
 * ═══ الراوتات (عقد §23) ═══
 *   GET    held-invoices                     · POST held-invoices
 *   GET    held-invoices/:id
 *   POST   held-invoices/:id/claim · takeover · unclaim · cancel · extend · reprice · convert
 *   POST   held-invoices/:id/lines           · PATCH/POST/PUT held-invoices/:id/lines/:lineNo
 *   POST   held-invoices/mark-paid-manually  · POST held-invoices/legacy-import
 *   GET/PUT/POST held-settings
 *
 * ═══ فروق معلنة ═══
 *   • لا جلسات موبايل/مزامنة في خلفيتنا بعد: فروع `session.isSystem` و`mobileRequest`
 *     منقولة كما هي لكنها لا تُستدعى من جلسات الديسكتوب (لا `isSystem`).
 *   • `cloud_members` و`users.employee_id` غير موجودين في مخططنا → `memberStatus`/
 *     `memberEmployeeId` يسقطان لـnull كما يسقط الأصل عند غياب الجدول.
 *   • `ctx.currentBranchId(db)` عند الأصل تقرأ من `sync_control` عبر `db`؛ عندنا
 *     `currentBranchId(conn)` نفس القراءة.
 */

const crypto = require('node:crypto');

const { withTransaction } = require('./tx');
const { currentBranchId, readSetting, writeSetting } = require('./settings');
const { sanitizeName, sanitizePhone, sanitizeNotes } = require('./text');
const { assertLineWithinLimits, PermissionError, EPS } = require('./discount-guard');
const { isValidMoney, isValidQty, strictNum, strictId } = require('./money');

// ───────────────────────────── الساعة (قابلة للتبديل في التستات) ─────────────
let _nowMs = () => Date.now();
function _setClock(fn) { _nowMs = typeof fn === 'function' ? fn : () => Date.now(); }
const pad = (n) => String(n).padStart(2, '0');
/** 'YYYY-MM-DD HH:MM:SS' بتوقيت الجهاز (نفس datetime('now','localtime')) */
function stamp(ms) {
  const d = new Date(ms == null ? _nowMs() : ms);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}
function parseStamp(s) {
  const m = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?/.exec(String(s || ''));
  if (!m) return NaN;
  return new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +(m[6] || 0)).getTime();
}
const nowStamp = () => stamp();
const plusMin = (min, fromMs) => stamp((fromMs == null ? _nowMs() : fromMs) + min * 60000);

// ───────────────────────────── الأخطاء ─────────────────────────────────────
class HeldError extends Error {
  constructor(code, message, status, details) {
    super(message || code);
    this.name = 'HeldError';
    this.code = code;
    this.heldCode = code;
    this.status = status || 409;
    if (details) this.details = details;
  }
}
/** شكل الردّ الذي تقرأه الشاشة: `{error, error_code, details}` بحالته. */
function errorResponse(e) {
  const payload = { error: e.message || e.code, error_code: e.code || 'error' };
  if (e.details) payload.details = e.details;
  return { status: e.status || 409, body: payload };
}

const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

// ───────────────────────────── الإعدادات ─────────────────────────────────────
const SETTINGS_DEF = {
  ttl_minutes:   { key: 'held_invoice_ttl_minutes',   def: 120, min: 15, max: 720 },
  max_extends:   { key: 'held_invoice_max_extends',   def: 3,   min: 0,  max: 20 },
  claim_minutes: { key: 'held_invoice_claim_minutes', def: 20,  min: 5,  max: 240 },
  warn_minutes:  { key: 'held_invoice_warn_minutes',  def: 15,  min: 1,  max: 120 },
};

const QR_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // 32 حرف بدون 0/O/1/I
function newQrToken() {
  const bytes = crypto.randomBytes(10);
  let s = '';
  for (let i = 0; i < 10; i++) s += QR_ALPHABET[bytes[i] & 31];
  return s;
}

const FINAL = new Set(['completed', 'cancelled', 'expired']);

class HeldInvoicesBackend {
  /** @param {{db: import('../db').AppDatabase, views?: object}} opts */
  constructor({ db, views } = {}) {
    if (!db) throw new Error('قاعدة البيانات مطلوبة لشريحة الفواتير المعلّقة');
    this.app = db;
    this.views = views || null;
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

  _fail(message, status = 400) {
    return new HeldError('validation', String(message), status);
  }

  // ══════════════════════════════════════════════════════════════════
  // الإعدادات
  // ══════════════════════════════════════════════════════════════════

  getHeldSettings() {
    const out = {};
    for (const [k, d] of Object.entries(SETTINGS_DEF)) {
      const raw = readSetting(d.key, this.conn);
      const n = raw === null || raw === undefined || String(raw).trim() === '' ? NaN : Number(raw);
      out[k] = Number.isFinite(n) && n >= d.min && n <= d.max ? Math.round(n) : d.def;
    }
    const s = readSetting('held_invoice_sound', this.conn);
    out.sound = s === null || s === undefined ? '1' : (String(s) === '0' ? '0' : '1');
    return out;
  }

  canEditSettings(session) {
    if (!session) return false;
    if (session.role === 'admin') return true;
    const caps = (session.permissions && session.permissions.capabilities) || {};
    return caps.canEditSettings === true;
  }

  updateHeldSettings(p, session) {
    if (!this.canEditSettings(session)) throw new HeldError('forbidden', 'تعديل الإعدادات محتاج صلاحية', 403);
    const conn = this.conn;
    p = p || {};
    for (const [k, d] of Object.entries(SETTINGS_DEF)) {
      if (p[k] === undefined) continue;
      const n = Number(p[k]);
      if (!Number.isFinite(n) || n < d.min || n > d.max) throw new HeldError('validation', `${k} لازم بين ${d.min} و${d.max}`, 400);
      writeSetting(conn, d.key, String(Math.round(n)), 'held_invoices', null);
    }
    if (p.sound !== undefined) {
      writeSetting(conn, 'held_invoice_sound', String(p.sound) === '0' || p.sound === false ? '0' : '1', 'held_invoices', null);
    }
    return Object.assign({ ok: true }, this.getHeldSettings());
  }

  // ══════════════════════════════════════════════════════════════════
  // الحجز بالكميات
  // ══════════════════════════════════════════════════════════════════

  heldReservedQty(kind, itemId, opts) {
    const excl = opts && opts.excludeHeldId ? Number(opts.excludeHeldId) : 0;
    try {
      const r = this.conn.prepare(`
        SELECT COALESCE(SUM(hii.qty), 0) AS t
        FROM held_invoice_items hii JOIN held_invoices h ON h.id = hii.held_invoice_id
        WHERE hii.kind = ? AND hii.item_id = ? AND hii.reserved = 1
          AND h.status IN ('open','claimed') AND h.id <> ?
      `).get(kind, itemId, excl);
      return Number(r && r.t) || 0;
    } catch (e) {
      if (/no such table/i.test(String(e && e.message))) return 0;
      throw e;
    }
  }

  assertQtyAvailable(kind, itemId, qty, opts) {
    const conn = this.conn;
    const excludeHeldId = opts && opts.excludeHeldId;
    let stock, name, ticketRsv = 0;
    if (kind === 'accessory') {
      const a = conn.prepare('SELECT name, quantity FROM accessories WHERE id = ?').get(itemId);
      if (!a) throw new HeldError('insufficient_stock', 'الإكسسوار غير موجود', 409, { kind, item_id: itemId });
      stock = Number(a.quantity) || 0; name = a.name;
    } else {
      const p = conn.prepare('SELECT name, qty FROM repair_parts WHERE id = ?').get(itemId);
      if (!p) throw new HeldError('insufficient_stock', 'قطعة الغيار غير موجودة', 409, { kind, item_id: itemId });
      stock = Number(p.qty) || 0; name = p.name;
      if (!(opts && opts.skipTickets)) {
        ticketRsv = Number(conn.prepare(`SELECT COALESCE(SUM(qty), 0) t FROM repair_ticket_parts WHERE part_id = ? AND status = 'reserved'`).get(itemId).t) || 0;
      }
    }
    const held = this.heldReservedQty(kind, itemId, { excludeHeldId });
    const avail = stock - held - ticketRsv;
    if (avail + 1e-9 < qty) {
      throw new HeldError('insufficient_stock',
        `الكمية المتاحة من "${name}" غير كافية — المخزون ${stock} منه ${held} محجوز لفواتير معلّقة${ticketRsv ? ` و${ticketRsv} لتذاكر صيانة` : ''} (المتاح ${Math.max(0, avail)})`,
        409, { kind, item_id: itemId, stock, held_reserved: held, ticket_reserved: ticketRsv, requested: qty });
    }
    return avail;
  }

  holdsFor(kind, itemId) {
    try {
      return this.conn.prepare(`
        SELECT h.number, SUM(hii.qty) AS qty
        FROM held_invoice_items hii JOIN held_invoices h ON h.id = hii.held_invoice_id
        WHERE hii.kind = ? AND hii.item_id = ? AND hii.reserved = 1 AND h.status IN ('open','claimed')
        GROUP BY h.id ORDER BY h.id`).all(kind, itemId);
    } catch (e) {
      if (/no such table/i.test(String(e && e.message))) return [];
      throw e;
    }
  }

  decrementError(kind, itemId, decrement) {
    const conn = this.conn;
    const dec = Number(decrement) || 0;
    const id = Number(itemId);
    if (!(dec > 0) || !Number.isInteger(id) || id <= 0) return null;
    const held = this.heldReservedQty(kind, id);
    if (!(held > 0)) return null;
    const row = kind === 'accessory'
      ? conn.prepare('SELECT name, quantity AS q FROM accessories WHERE id = ?').get(id)
      : conn.prepare('SELECT name, qty AS q FROM repair_parts WHERE id = ?').get(id);
    if (!row) return null;
    const stock = Number(row.q) || 0;
    if (stock - dec + 1e-9 >= held) return null;
    const numbers = this.holdsFor(kind, id).map((h) => h.number);
    return new HeldError('qty_reserved_by_hold',
      `مينفعش — ${held} من "${row.name}" محجوزين لفواتير معلّقة (${numbers.join('، ')}). الغي أو ادفع الفاتورة المعلّقة الأول (المتاح ${Math.max(0, stock - held)})`,
      409, { kind, item_id: id, stock, held_reserved: held, requested: dec, holds: numbers });
  }

  assertDecrementOk(kind, itemId, decrement) {
    const e = this.decrementError(kind, itemId, decrement);
    if (e) throw e;
  }

  /** list = [{kind, itemId, qty}] — يجمّع نفس الصنف ويرجّع HeldError لأول مرفوض أو null */
  decrementBlockError(list) {
    const sum = new Map();
    for (const x of list || []) {
      if (!x || (x.kind !== 'accessory' && x.kind !== 'repair_part')) continue;
      const k = `${x.kind}:${Number(x.itemId)}`;
      sum.set(k, (sum.get(k) || 0) + (Number(x.qty) || 0));
    }
    for (const [k, q] of sum) {
      const [kind, id] = k.split(':');
      const e = this.decrementError(kind, Number(id), q);
      if (e) return e;
    }
    return null;
  }

  deviceHeldError(device) {
    if (!device || device.held_invoice_id == null) return null;
    let number = null;
    try {
      const h = this.conn.prepare('SELECT number, status FROM held_invoices WHERE id = ?').get(device.held_invoice_id);
      number = h ? h.number : null;
    } catch (_e) { /* قبل M185 */ }
    return new HeldError('device_held',
      `الجهاز محجوز في الفاتورة المعلّقة ${number || '#' + device.held_invoice_id} — الغيها أو حوّلها لسلة الأول`,
      409, { device_id: device.id, held_invoice_id: device.held_invoice_id, number });
  }

  // ══════════════════════════════════════════════════════════════════
  // أدوات داخلية
  // ══════════════════════════════════════════════════════════════════

  nextNumber(branchId, type) {
    const conn = this.conn;
    const prefixDef = type === 'held_purchase' ? 'HP-' : 'H-';
    conn.prepare(`INSERT OR IGNORE INTO invoice_counters (branch_id, type, prefix, last_number, padding) VALUES (?, ?, ?, 0, 4)`)
      .run(branchId, type, prefixDef);
    conn.prepare(`UPDATE invoice_counters SET last_number = last_number + 1, updated_at = datetime('now','localtime') WHERE branch_id = ? AND type = ?`)
      .run(branchId, type);
    const c = conn.prepare(`SELECT prefix, last_number, padding FROM invoice_counters WHERE branch_id = ? AND type = ?`).get(branchId, type);
    return `${c.prefix}${String(c.last_number).padStart(c.padding || 4, '0')}`;
  }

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

  isSupervisor(session) { return !!session && (session.role === 'admin' || session.role === 'manager'); }

  getHeld(id) {
    return this.conn.prepare('SELECT * FROM held_invoices WHERE id = ?').get(id) || null;
  }

  getLines(id, all) {
    return this.conn.prepare(`SELECT * FROM held_invoice_items WHERE held_invoice_id = ? ${all ? '' : 'AND dropped_at IS NULL'} ORDER BY line_no`).all(id);
  }

  /** السعر المسجّل الحالي للصنف (قطاعي/جملة) */
  catalogOf(kind, itemId) {
    const conn = this.conn;
    if (kind === 'device') {
      const d = conn.prepare('SELECT * FROM devices WHERE id = ?').get(itemId);
      if (!d) return null;
      return { row: d, retail: Number(d.expected_price) || 0, wholesale: Number(d.wholesale_price) || 0,
        label: [d.type, d.model, d.storage, d.color].filter(Boolean).join(' ') || 'جهاز', branchId: d.branch_id };
    }
    if (kind === 'accessory') {
      const a = conn.prepare('SELECT * FROM accessories WHERE id = ?').get(itemId);
      if (!a) return null;
      return { row: a, retail: Number(a.sell_price || a.sale_price || 0), wholesale: Number(a.wholesale_price) || 0,
        label: a.name || 'إكسسوار', branchId: a.branch_id };
    }
    if (kind === 'repair_part') {
      const p = conn.prepare('SELECT * FROM repair_parts WHERE id = ?').get(itemId);
      if (!p) return null;
      return { row: p, retail: Number(p.sell_price) || 0, wholesale: Number(p.wholesale_price) || 0,
        label: p.name || 'قطعة غيار', branchId: p.branch_id };
    }
    return null;
  }

  recomputeTotals(heldId) {
    const h = this.getHeld(heldId);
    const lines = this.getLines(heldId);
    let subtotal = 0, lineDisc = 0, fees = 0;
    for (const l of lines) { subtotal += l.unit_price * l.qty; lineDisc += l.discount; fees += l.extra_fees; }
    const discountTotal = lineDisc + (Number(h.global_discount) || 0);
    this.conn.prepare(`UPDATE held_invoices SET subtotal = ?, discount_total = ?, total = ?, updated_at = ?, sync_dirty = 1 WHERE id = ?`)
      .run(r2(subtotal), r2(discountTotal), r2(subtotal - discountTotal + fees), nowStamp(), heldId);
  }

  releaseDevice(deviceId, heldId) {
    return this.conn.prepare(`UPDATE devices SET status = 'in_stock', held_invoice_id = NULL, updated_at = datetime('now','localtime')
      WHERE id = ? AND status = 'reserved' AND held_invoice_id = ?`).run(deviceId, heldId).changes;
  }

  releaseAllDevices(heldId) {
    return this.conn.prepare(`UPDATE devices SET status = 'in_stock', held_invoice_id = NULL, updated_at = datetime('now','localtime')
      WHERE status = 'reserved' AND held_invoice_id = ?`).run(heldId).changes;
  }

  touch(heldId) {
    this.conn.prepare(`UPDATE held_invoices SET updated_at = ?, sync_dirty = 1 WHERE id = ?`).run(nowStamp(), heldId);
  }

  // ══════════════════════════════════════════════════════════════════
  // فحص السطور + الحجز — داخل transaction المنادي
  // ══════════════════════════════════════════════════════════════════

  validateLines(rawLines, o) {
    const conn = this.conn;
    if (!Array.isArray(rawLines) || rawLines.length === 0) throw new HeldError('validation', 'الفاتورة من غير أصناف', 400);
    if (rawLines.length > 50) throw new HeldError('validation', 'الحد الأقصى 50 سطر', 400);
    const seenDevices = new Set();
    const qtyByItem = new Map();
    const out = [];
    let lineNo = o.startLineNo || 1;

    for (const raw of rawLines) {
      const l = raw || {};
      const kind = l.kind;
      if (!['device', 'accessory', 'repair_part'].includes(kind)) throw new HeldError('validation', 'نوع صنف غير معروف', 400, { kind });
      const itemId = strictId(l.item_id);
      if (itemId === null) throw new HeldError('validation', 'رقم الصنف غير صحيح', 400);
      // Violent-audit: qty null/true/'0x10' كانت تُحوَّل بصمت (1/1/16).
      // الغائب وحده يعني 1؛ الحاضر لازم كمية صحيحة صريحة.
      if (kind !== 'device' && l.qty !== undefined && !isValidQty(l.qty)) {
        throw new HeldError('validation', 'الكمية غير صحيحة', 400, { line: lineNo });
      }
      if (kind === 'device' && l.qty !== undefined && !(isValidQty(l.qty) && strictNum(l.qty) === 1)) {
        throw new HeldError('validation', 'الكمية غير صحيحة', 400, { line: lineNo });
      }
      const qty = kind === 'device' ? 1 : (l.qty === undefined ? 1 : strictNum(l.qty));
      const priceMode = l.price_mode === 'wholesale' ? 'wholesale' : 'retail';
      for (const f of ['discount', 'extra_fees']) {
        if (l[f] !== undefined && l[f] !== null && l[f] !== '' && !isValidMoney(l[f])) {
          throw new HeldError('validation', 'الخصم أو الرسوم غير صحيحة', 400, { line: lineNo });
        }
      }
      const discount = l.discount == null || l.discount === '' ? 0 : strictNum(l.discount);
      const extraFees = l.extra_fees == null || l.extra_fees === '' ? 0 : strictNum(l.extra_fees);
      if (kind === 'device') {
        if (seenDevices.has(itemId)) throw new HeldError('validation', 'جهاز مكرّر في الفاتورة', 400, { item_id: itemId });
        seenDevices.add(itemId);
      }

      const cat = this.catalogOf(kind, itemId);
      if (!cat) throw new HeldError('insufficient_stock', 'الصنف مش موجود', 409, { line: lineNo, kind, item_id: itemId });
      // V2 — الفرع
      if (cat.branchId != null && Number(cat.branchId) !== Number(o.branchId)) {
        if (o.legacy) { out.push({ dropped: true, reason: 'legacy_unavailable', kind, item_id: itemId, qty, label: cat.label, line_no: lineNo++, raw: l, price_mode: priceMode, base: cat[priceMode], discount, extraFees }); continue; }
        throw new HeldError('wrong_branch', 'الصنف ده في فرع تاني', 409, { line: lineNo, kind, item_id: itemId });
      }
      const base = cat[priceMode];

      // V4 — السعر الأساسي = المسجّل (للموبايل). الجملة الفاضية = رفض.
      if (o.mobile) {
        if (priceMode === 'wholesale' && !(cat.wholesale > 0)) {
          throw new HeldError('price_mismatch', 'الصنف ده مالوش سعر جملة مسجّل', 403, { line: lineNo, kind, item_id: itemId });
        }
        const sent = strictNum(l.base_price);
        if (sent === null || !isValidMoney(sent) || Math.abs(sent - base) > EPS) {
          throw new HeldError('price_mismatch', 'السعر اتغيّر على الكمبيوتر — حدّث القايمة', 403, { line: lineNo, kind, item_id: itemId, sent: l.base_price, registered: base });
        }
      }
      // سعر الوحدة: الموبايل = الأساسي دائمًا؛ الديسكتوب ممكن يبعت سعر معدّل
      let unitPrice = base;
      if (!o.mobile && l.unit_price != null && l.unit_price !== '') {
        if (!isValidMoney(l.unit_price)) throw new HeldError('validation', 'السعر غير صحيح', 400, { line: lineNo });
        unitPrice = strictNum(l.unit_price);
      }
      if (discount > unitPrice * qty + EPS) throw new HeldError('validation', 'الخصم أكبر من السعر', 400, { line: lineNo });

      // V9 — البلاك ليست (بيع جهاز)
      if (kind === 'device') {
        const imeis = [cat.row.imei1, cat.row.imei2].filter(Boolean);
        if (imeis.length) {
          let bl = null;
          try {
            bl = conn.prepare(`SELECT id FROM device_blacklist WHERE status = 'active' AND imei IN (${imeis.map(() => '?').join(',')}) LIMIT 1`).get(...imeis);
          } catch (_e) { bl = null; }
          if (bl) throw new HeldError('blacklisted', 'الجهاز ده في البلاك ليست', 409, { line: lineNo, item_id: itemId });
        }
        // V3 — جهاز متاح
        if (cat.row.status !== 'in_stock') {
          if (o.legacy) { out.push({ dropped: true, reason: 'legacy_unavailable', kind, item_id: itemId, qty, label: cat.label, imei1: cat.row.imei1, line_no: lineNo++, raw: l, price_mode: priceMode, base, discount, extraFees }); continue; }
          throw new HeldError('insufficient_stock', 'الجهاز اتباع أو اتحجز', 409, { line: lineNo, kind, item_id: itemId, status: cat.row.status });
        }
      } else {
        const key = `${kind}:${itemId}`;
        const want = (qtyByItem.get(key) || 0) + qty;
        try {
          this.assertQtyAvailable(kind, itemId, want, {});
        } catch (e) {
          if (o.legacy && e instanceof HeldError) { out.push({ dropped: true, reason: 'legacy_unavailable', kind, item_id: itemId, qty, label: cat.label, line_no: lineNo++, raw: l, price_mode: priceMode, base, discount, extraFees }); continue; }
          if (e instanceof HeldError) e.details = Object.assign({ line: lineNo }, e.details || {});
          throw e;
        }
        qtyByItem.set(key, want);
      }

      out.push({
        line_no: lineNo++, kind, item_id: itemId, qty, price_mode: priceMode, base, unit_price: unitPrice,
        discount, extraFees, label: String(l.label || cat.label).slice(0, 200),
        imei1: kind === 'device' ? (cat.row.imei1 || null) : null,
        notes: l.notes ? sanitizeNotes(String(l.notes), 500) : null,
        cart_extra: l.cart_extra != null ? (typeof l.cart_extra === 'string' ? l.cart_extra : JSON.stringify(l.cart_extra)) : null,
      });
    }

    // V5 — حد الخصم بالحارس (P3 D3) على الجلسة المنتحَلة. الخصم العام بيتوزّع نسبياً قبل النداء.
    if (o.mobile) {
      const live = out.filter((x) => !x.dropped);
      const gross = live.reduce((s, x) => s + x.base * x.qty, 0);
      const g = Number(o.globalDiscount) || 0;
      const lineDiscSum = live.reduce((s, x) => s + x.discount, 0);
      if (g > gross - lineDiscSum + EPS) throw new HeldError('validation', 'الخصم العام أكبر من الإجمالي', 400);
      for (const x of live) {
        const share = gross > 0 ? g * (x.base * x.qty) / gross : 0;
        const perUnitDisc = (x.discount + share) / x.qty;
        try {
          assertLineWithinLimits(o.session, {
            basePrice: x.base, finalPrice: x.base - perUnitDisc, priceKind: x.price_mode, discount: perUnitDisc,
          }, { [x.price_mode]: x.base });
        } catch (e) {
          if (e instanceof PermissionError) throw new HeldError(e.code, e.message, 403, Object.assign({ line: x.line_no }, e.details || {}));
          throw e;
        }
      }
    }
    return out;
  }

  insertLines(heldId, lines) {
    const conn = this.conn;
    const ins = conn.prepare(`INSERT INTO held_invoice_items
      (held_invoice_id, line_no, kind, item_id, label, imei1, qty, price_mode, base_price, unit_price, discount, discount_pct, extra_fees, notes, cart_extra, reserved, dropped_at, dropped_reason)
      VALUES (@held, @line_no, @kind, @item_id, @label, @imei1, @qty, @price_mode, @base, @unit_price, @discount, @pct, @extra, @notes, @cart_extra, @reserved, @dropped_at, @dropped_reason)`);
    const reserveDev = conn.prepare(`UPDATE devices SET status = 'reserved', held_invoice_id = ?, updated_at = datetime('now','localtime')
      WHERE id = ? AND status = 'in_stock' AND branch_id = ?`);
    const branchId = this.getHeld(heldId).branch_id;
    const dropped = [];
    for (const x of lines) {
      if (x.dropped) {
        ins.run({ held: heldId, line_no: x.line_no, kind: x.kind, item_id: x.item_id, label: x.label, imei1: x.imei1 || null, qty: x.qty,
          price_mode: x.price_mode, base: Number(x.base) || 0, unit_price: Number(x.raw && x.raw.unit_price != null ? x.raw.unit_price : x.base) || 0,
          discount: x.discount || 0, pct: 0, extra: x.extraFees || 0, notes: null,
          cart_extra: x.raw && x.raw.cart_extra != null ? (typeof x.raw.cart_extra === 'string' ? x.raw.cart_extra : JSON.stringify(x.raw.cart_extra)) : null,
          reserved: 0, dropped_at: nowStamp(), dropped_reason: x.reason });
        dropped.push({ line_no: x.line_no, kind: x.kind, item_id: x.item_id, reason: x.reason });
        continue;
      }
      if (x.kind === 'device') {
        const ch = reserveDev.run(heldId, x.item_id, branchId).changes;
        if (ch !== 1) throw new HeldError('insufficient_stock', 'الجهاز اتباع أو اتحجز', 409, { line: x.line_no, kind: 'device', item_id: x.item_id });
      }
      const gross = x.unit_price * x.qty;
      ins.run({ held: heldId, line_no: x.line_no, kind: x.kind, item_id: x.item_id, label: x.label, imei1: x.imei1, qty: x.qty,
        price_mode: x.price_mode, base: x.base, unit_price: x.unit_price, discount: r2(x.discount),
        pct: gross > 0 ? r2(x.discount / gross * 100) : 0, extra: r2(x.extraFees), notes: x.notes, cart_extra: x.cart_extra,
        reserved: 1, dropped_at: null, dropped_reason: null });
    }
    return dropped;
  }

  // ══════════════════════════════════════════════════════════════════
  // create (held_invoice_create / F4 / legacy)
  // ══════════════════════════════════════════════════════════════════

  memberStatus(userId) {
    if (!userId) return null;
    try {
      const t = this.conn.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'cloud_members'`).get();
      if (!t) return null;
      const r = this.conn.prepare('SELECT status FROM cloud_members WHERE user_id = ?').get(userId);
      return r ? r.status : null;
    } catch (_e) { return null; }
  }

  memberEmployeeId(memberUserId, desktopUserId) {
    if (memberUserId) {
      try {
        const t = this.conn.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'cloud_members'`).get();
        if (t) {
          const r = this.conn.prepare('SELECT employee_id FROM cloud_members WHERE user_id = ?').get(String(memberUserId).toLowerCase());
          if (r && r.employee_id != null) return Number(r.employee_id);
        }
      } catch (_e) { /* ignore */ }
    }
    if (desktopUserId != null) {
      try {
        const u = this.conn.prepare('SELECT employee_id FROM users WHERE id = ?').get(desktopUserId);
        if (u && u.employee_id != null) return Number(u.employee_id);
      } catch (_e) { /* قاعدة من غير users.employee_id */ }
    }
    return null;
  }

  parseServerTime(s) {
    if (!s) return NaN;
    let str = String(s).trim();
    if (/[zZ]$|[+-]\d{2}(:?\d{2})?$/.test(str)) {
      str = str.replace(' ', 'T').replace(/([+-]\d{2})$/, '$1:00');
      const t = Date.parse(str);
      return Number.isFinite(t) ? t : NaN;
    }
    return parseStamp(str);
  }

  activeEmployee(id) {
    const n = Number(id);
    if (!Number.isInteger(n) || n <= 0) return null;
    return this.conn.prepare(`SELECT id, name FROM employees WHERE id = ? AND status = 'active'`).get(n) || null;
  }

  cardOf(h) {
    return { ok: true, id: h.id, number: h.number, branch_id: h.branch_id, qr_token: h.qr_token, expires_at: h.expires_at, total: h.total, status: h.status };
  }

  createHeld(p, session, opts) {
    const conn = this.conn;
    p = p || {};
    opts = opts || {};
    const mobile = !!(session && session.isSystem);
    const meta = (session && session.mobileRequest) || {};
    const settings = this.getHeldSettings();
    const branchId = this._branch();
    const source = mobile ? 'mobile' : (p.source === 'desktop_legacy' || opts.legacy ? 'desktop_legacy' : 'desktop');
    const legacy = source === 'desktop_legacy';
    const clientRequestId = (p.client_request_id || (mobile ? meta.client_request_id : null)) ? String(p.client_request_id || meta.client_request_id).slice(0, 80) : null;

    // idempotency: نفس client_request_id = نفس الفاتورة
    if (clientRequestId) {
      const prev = conn.prepare('SELECT * FROM held_invoices WHERE client_request_id = ?').get(clientRequestId);
      if (prev) return Object.assign(this.cardOf(prev), { duplicate: true });
    }

    let seller = null, sellerUserId = null, sellerRole = null;
    if (mobile) {
      const st = this.memberStatus(meta.requested_by_user_id);
      if (st && st !== 'active') throw new HeldError('member_inactive', 'حسابك موقوف — كلّم المالك', 403);
      sellerRole = meta.requested_by_role || null;
      sellerUserId = meta.requested_by_user_id || null;
      if (!sellerRole) throw new HeldError('seller_invalid', 'حسابك مش مربوط بموظف نشط — كلّم المالك', 403);
      if (sellerRole === 'salesperson') {
        const ownEmp = this.memberEmployeeId(sellerUserId, session && session.userId);
        seller = this.activeEmployee(ownEmp);
        if (!seller) throw new HeldError('seller_invalid', 'حسابك مش مربوط بموظف نشط — كلّم المالك', 403);
        const claimedIds = [meta.seller_employee_local_id, p.seller_employee_local_id, p.seller_employee_id]
          .filter((v) => v !== null && v !== undefined && v !== '');
        if (claimedIds.some((v) => Number(v) !== Number(seller.id))) {
          throw new HeldError('seller_mismatch', 'البائع في الطلب مش هو موظف حسابك — الطلب ماتنفّذش', 403, { claimed: claimedIds, own: seller.id });
        }
      } else {
        seller = this.activeEmployee(meta.seller_employee_local_id);
      }
      const serverMs = this.parseServerTime(meta.created_at);
      const sentMs = Number.isFinite(serverMs) ? serverMs : parseStamp(p.sent_at);
      if (Number.isFinite(sentMs) && _nowMs() - sentMs > settings.ttl_minutes * 60000) {
        throw new HeldError('stale_hold', `الطلب اتأخر أكتر من ${Math.round(settings.ttl_minutes / 60 * 10) / 10} ساعة — ابعته تاني لو الزبون لسه موجود`, 409,
          { sent_at: p.sent_at, created_at: meta.created_at || null, ttl_minutes: settings.ttl_minutes });
      }
    } else if (p.seller_employee_id != null && p.seller_employee_id !== '') {
      seller = this.activeEmployee(p.seller_employee_id);
      if (!seller) throw new HeldError('seller_invalid', 'البائع ده مش موظف نشط', 400);
    }

    // V8 — العميل
    const customer = p.customer || {};
    const rawClientId = customer.client_id != null && customer.client_id !== '' ? customer.client_id : (p.client_id != null && p.client_id !== '' ? p.client_id : null);
    const clientId = rawClientId == null ? null : strictId(rawClientId);
    if (rawClientId != null) {
      if (clientId === null || !conn.prepare('SELECT 1 FROM clients WHERE id = ?').get(clientId)) {
        throw new HeldError('validation', 'العميل مش موجود', 400);
      }
    }
    const custName = customer.name || p.customer_name ? sanitizeName(String(customer.name || p.customer_name), 100) : null;
    const custPhone = customer.phone || p.customer_phone ? sanitizePhone(String(customer.phone || p.customer_phone)) : null;
    if (p.global_discount !== undefined && p.global_discount !== null && p.global_discount !== ''
        && !isValidMoney(p.global_discount)) {
      throw new HeldError('validation', 'الخصم العام غير صحيح', 400);
    }
    const globalDiscount = p.global_discount == null || p.global_discount === '' ? 0 : strictNum(p.global_discount);

    const actor = this.actorOf(session);
    let result;
    this._tx(() => {
      const lines = this.validateLines(p.lines, { mobile, session, branchId, globalDiscount, legacy });
      if (!legacy && !lines.some((x) => !x.dropped)) throw new HeldError('validation', 'الفاتورة من غير أصناف', 400);
      const number = this.nextNumber(branchId, 'held');
      const now = nowStamp();
      const info = conn.prepare(`INSERT INTO held_invoices
        (branch_id, kind, number, status, source, seller_employee_id, seller_employee_name, seller_user_id, seller_role, created_by_user_id,
         client_request_id, mobile_request_id, client_id, customer_name, customer_phone, global_discount, suggested_payment, notes,
         expires_at, qr_token, created_at, updated_at, sync_dirty)
        VALUES (?, 'sale', ?, 'open', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`).run(
        branchId, number, source, seller ? seller.id : null, seller ? seller.name : null, sellerUserId, sellerRole,
        session ? session.userId || null : null, clientRequestId, meta.id ? String(meta.id) : null,
        clientId, custName, custPhone, r2(globalDiscount),
        p.suggested_payment != null ? JSON.stringify(p.suggested_payment) : (p.payment_methods != null ? JSON.stringify(p.payment_methods) : null),
        p.notes ? sanitizeNotes(String(p.notes), 1000) : null,
        source === 'mobile' ? plusMin(settings.ttl_minutes) : null, newQrToken(), now, now);
      const heldId = Number(info.lastInsertRowid);
      const dropped = this.insertLines(heldId, lines);
      this.recomputeTotals(heldId);
      this.addEvent(heldId, legacy ? 'legacy_imported' : 'created', actor, { source, lines: lines.length, dropped: dropped.length || undefined });
      const h = this.getHeld(heldId);
      result = Object.assign(this.cardOf(h), dropped.length ? { dropped_lines: dropped } : {});
    });
    this._audit('HELD_INVOICE_CREATED', { id: result.id, number: result.number, source, seller_employee_id: seller ? seller.id : null }, session && session.userId);
    return result;
  }

  // ══════════════════════════════════════════════════════════════════
  // صيانة الحالات: lease الـclaim، الانتهاء، التحذير، اليتامى
  // ══════════════════════════════════════════════════════════════════

  releaseStaleClaims() {
    const conn = this.conn;
    const now = nowStamp();
    const rows = conn.prepare(`SELECT id, expires_at FROM held_invoices WHERE branch_id = ? AND status = 'claimed' AND claim_expires_at IS NOT NULL AND claim_expires_at < ?`).all(this._branch(), now);
    if (!rows.length) return [];
    this._tx(() => {
      for (const r of rows) {
        const ch = conn.prepare(`UPDATE held_invoices SET status = 'open', claimed_by_user_id = NULL, claimed_by_name = NULL, claimed_at = NULL, claim_expires_at = NULL, updated_at = ?, sync_dirty = 1
          WHERE id = ? AND status = 'claimed'`).run(now, r.id).changes;
        if (ch !== 1) continue;
        this.addEvent(r.id, 'unclaimed', null, { reason: 'lease_expired' });
        if (r.expires_at && r.expires_at < now) {
          conn.prepare(`UPDATE held_invoices SET expires_at = ? WHERE id = ?`).run(plusMin(15), r.id);
          this.addEvent(r.id, 'auto_grace', null, { minutes: 15 });
        }
      }
    });
    return rows.map((r) => r.id);
  }

  warnDue() {
    const conn = this.conn;
    const s = this.getHeldSettings();
    const now = nowStamp();
    const rows = conn.prepare(`SELECT * FROM held_invoices WHERE branch_id = ? AND status = 'open' AND source = 'mobile' AND expires_at IS NOT NULL
      AND expiry_warned_at IS NULL AND expires_at <= ? AND expires_at > ?`).all(this._branch(), plusMin(s.warn_minutes), now);
    const out = [];
    for (const r of rows) {
      const ch = conn.prepare(`UPDATE held_invoices SET expiry_warned_at = ? WHERE id = ? AND expiry_warned_at IS NULL`).run(now, r.id).changes;
      if (ch === 1) { this.addEvent(r.id, 'expiry_warned', null, null); out.push(r); }
    }
    return out;
  }

  expireDue() {
    const conn = this.conn;
    this.releaseStaleClaims();
    const now = nowStamp();
    const rows = conn.prepare(`SELECT * FROM held_invoices WHERE branch_id = ? AND status = 'open' AND expires_at IS NOT NULL AND expires_at < ?`).all(this._branch(), now);
    const out = [];
    for (const r of rows) {
      this._tx(() => {
        const ch = conn.prepare(`UPDATE held_invoices SET status = 'expired', expired_at = ?, updated_at = ?, sync_dirty = 1 WHERE id = ? AND status = 'open'`)
          .run(now, now, r.id).changes;
        if (ch !== 1) return;
        const released = this.releaseAllDevices(r.id);
        this.addEvent(r.id, 'expired', null, { released_devices: released });
        out.push(this.getHeld(r.id));
      });
    }
    return out;
  }

  recoverHeldReservations() {
    try {
      const ch = this.conn.prepare(`UPDATE devices SET status = 'in_stock', held_invoice_id = NULL, updated_at = datetime('now','localtime')
        WHERE held_invoice_id IS NOT NULL AND status = 'reserved' AND branch_id = @b
          AND NOT EXISTS (SELECT 1 FROM held_invoices h WHERE h.id = devices.held_invoice_id AND h.status IN ('open','claimed'))`).run({ b: this._branch() }).changes;
      this.conn.prepare(`UPDATE devices SET held_invoice_id = NULL WHERE held_invoice_id IS NOT NULL AND status <> 'reserved' AND branch_id = ?`).run(this._branch());
      return ch;
    } catch (e) {
      if (/no such (table|column)/i.test(String(e && e.message))) return 0;
      throw e;
    }
  }

  // ══════════════════════════════════════════════════════════════════
  // claim / unclaim / takeover
  // ══════════════════════════════════════════════════════════════════

  denyMobile(session) {
    if (session && session.isSystem) throw new HeldError('forbidden_from_mobile', 'العملية دي من الكمبيوتر بس', 403);
  }

  loadOwn(id) {
    const h = this.getHeld(id);
    if (!h || Number(h.branch_id) !== Number(this._branch())) throw new HeldError('not_found', 'الفاتورة مش موجودة', 404);
    return h;
  }

  claimHeld(id, session, opts) {
    this.denyMobile(session);
    this.releaseStaleClaims();
    const conn = this.conn;
    const takeover = !!(opts && opts.takeover);
    if (takeover && !this.isSupervisor(session)) throw new HeldError('forbidden', 'سحب الفاتورة من كاشير تاني للمدير بس', 403);
    const s = this.getHeldSettings();
    const actor = this.actorOf(session);
    let out;
    this._tx(() => {
      const h = this.loadOwn(id);
      if (FINAL.has(h.status)) throw new HeldError('already_final', 'الفاتورة اتقفلت', 409, { status: h.status });
      if (h.status === 'open' && h.expires_at && h.expires_at < nowStamp()) throw new HeldError('held_expired', 'الفاتورة انتهت', 409);
      const now = nowStamp();
      const lease = plusMin(s.claim_minutes);
      if (h.status === 'claimed' && Number(h.claimed_by_user_id) !== Number(session.userId)) {
        if (!takeover) throw new HeldError('claimed_by_other', `الفاتورة مع ${h.claimed_by_name || 'كاشير تاني'}`, 409, { name: h.claimed_by_name });
      }
      const guard = h.status === 'open' ? `status = 'open'` : `status = 'claimed' AND claimed_by_user_id = ${Number(h.claimed_by_user_id) || -1}`;
      const ch = conn.prepare(`UPDATE held_invoices SET status = 'claimed', claimed_by_user_id = ?, claimed_by_name = ?, claimed_at = ?, claim_expires_at = ?, updated_at = ?, sync_dirty = 1
        WHERE id = ? AND ${guard}`)
        .run(session.userId, actor.name, h.status === 'claimed' && !takeover ? h.claimed_at : now, lease, now, id).changes;
      if (ch !== 1) throw new HeldError('claimed_by_other', 'الفاتورة اتسحبت حالاً', 409);
      if (takeover && h.status === 'claimed') this.addEvent(id, 'claim_taken_over', actor, { from: h.claimed_by_name });
      else if (h.status === 'open') this.addEvent(id, 'claimed', actor, null);
      out = { ok: true, id, status: 'claimed', claim_expires_at: lease };
    });
    return out;
  }

  unclaimHeld(id, session) {
    this.denyMobile(session);
    const conn = this.conn;
    const actor = this.actorOf(session);
    this._tx(() => {
      const h = this.loadOwn(id);
      if (h.status !== 'claimed') throw new HeldError('held_not_claimed', 'الفاتورة مش مسحوبة', 409, { status: h.status });
      if (Number(h.claimed_by_user_id) !== Number(session.userId) && !this.isSupervisor(session)) throw new HeldError('held_not_claimed_by_you', 'الفاتورة مع كاشير تاني', 409);
      const now = nowStamp();
      conn.prepare(`UPDATE held_invoices SET status = 'open', claimed_by_user_id = NULL, claimed_by_name = NULL, claimed_at = NULL, claim_expires_at = NULL, updated_at = ?, sync_dirty = 1 WHERE id = ? AND status = 'claimed'`).run(now, id);
      this.addEvent(id, 'unclaimed', actor, null);
      if (h.expires_at && h.expires_at < now) {
        conn.prepare(`UPDATE held_invoices SET expires_at = ? WHERE id = ?`).run(plusMin(15), id);
        this.addEvent(id, 'auto_grace', null, { minutes: 15 });
      }
    });
    return { ok: true };
  }

  assertClaimedByMe(h, session) {
    if (h.status !== 'claimed') throw new HeldError('held_not_claimed', 'اسحب الفاتورة الأول', 409, { status: h.status });
    if (Number(h.claimed_by_user_id) !== Number(session.userId) && !this.isSupervisor(session)) throw new HeldError('held_not_claimed_by_you', 'الفاتورة مع كاشير تاني', 409);
  }

  // ══════════════════════════════════════════════════════════════════
  // تعديل السطور (الكاشير — في حدود صلاحياته هو)
  // ══════════════════════════════════════════════════════════════════

  patchLine(id, lineNo, p, session) {
    this.denyMobile(session);
    const conn = this.conn;
    const actor = this.actorOf(session);
    p = p || {};
    let out;
    this._tx(() => {
      const h = this.loadOwn(id);
      this.assertClaimedByMe(h, session);
      const l = conn.prepare('SELECT * FROM held_invoice_items WHERE held_invoice_id = ? AND line_no = ? AND dropped_at IS NULL').get(id, lineNo);
      if (!l) throw new HeldError('not_found', 'السطر مش موجود', 404);
      if (p.drop === true || p.drop === 1 || p.drop === '1') {
        conn.prepare(`UPDATE held_invoice_items SET reserved = 0, dropped_at = ?, dropped_reason = ? WHERE id = ?`)
          .run(nowStamp(), p.reason ? String(p.reason).slice(0, 200) : 'dropped_by_cashier', l.id);
        if (l.kind === 'device') this.releaseDevice(l.item_id, id);
        this.addEvent(id, 'line_dropped', actor, { line_no: lineNo, label: l.label, reason: p.reason || null });
      } else {
        if ((p.unit_price != null && p.unit_price !== '' && !isValidMoney(p.unit_price))
            || (p.discount != null && p.discount !== '' && !isValidMoney(p.discount))) {
          throw new HeldError('validation', 'السعر أو الخصم غير صحيح', 400);
        }
        const unit = p.unit_price != null && p.unit_price !== '' ? strictNum(p.unit_price) : l.unit_price;
        const disc = p.discount != null && p.discount !== '' ? strictNum(p.discount) : l.discount;
        if (!Number.isFinite(unit) || unit < 0 || !Number.isFinite(disc) || disc < 0 || disc > unit * l.qty + EPS) {
          throw new HeldError('validation', 'السعر أو الخصم غير صحيح', 400);
        }
        const perUnitDisc = disc / l.qty;
        try {
          assertLineWithinLimits(session, {
            basePrice: l.base_price, finalPrice: unit - perUnitDisc, priceKind: l.price_mode,
            discount: Math.abs(unit - l.base_price) > EPS ? undefined : perUnitDisc,
          }, { [l.price_mode]: l.base_price });
          if (Math.abs(unit - l.base_price) > EPS) {
            const caps = (session.permissions && session.permissions.capabilities) || {};
            if (session.role !== 'admin' && caps.canEditPrices === false) throw new PermissionError('price_edit_denied', 'مش مسموح تعديل السعر');
          }
        } catch (e) {
          if (e instanceof PermissionError) throw new HeldError(e.code, e.message, 403, e.details);
          throw e;
        }
        const gross = unit * l.qty;
        conn.prepare(`UPDATE held_invoice_items SET unit_price = ?, discount = ?, discount_pct = ? WHERE id = ?`)
          .run(unit, r2(disc), gross > 0 ? r2(disc / gross * 100) : 0, l.id);
        if (Math.abs(unit - l.unit_price) > EPS) this.addEvent(id, 'line_price_changed', actor, { line_no: lineNo, from: l.unit_price, to: unit, reason: p.reason || null });
        if (Math.abs(disc - l.discount) > EPS) this.addEvent(id, 'line_discount_changed', actor, { line_no: lineNo, from: l.discount, to: r2(disc), reason: p.reason || null });
      }
      this.recomputeTotals(id);
      out = { ok: true, line: conn.prepare('SELECT * FROM held_invoice_items WHERE id = ?').get(l.id), held: this.getHeld(id) };
    });
    return out;
  }

  addLine(id, p, session) {
    this.denyMobile(session);
    const conn = this.conn;
    const actor = this.actorOf(session);
    p = p || {};
    let out;
    this._tx(() => {
      const h = this.loadOwn(id);
      this.assertClaimedByMe(h, session);
      const maxNo = conn.prepare('SELECT COALESCE(MAX(line_no), 0) m FROM held_invoice_items WHERE held_invoice_id = ?').get(id).m;
      const live = conn.prepare('SELECT COUNT(*) c FROM held_invoice_items WHERE held_invoice_id = ? AND dropped_at IS NULL').get(id).c;
      if (live >= 50) throw new HeldError('validation', 'الحد الأقصى 50 سطر', 400);
      if (p.kind === 'device' && conn.prepare(`SELECT 1 FROM held_invoice_items WHERE held_invoice_id = ? AND kind = 'device' AND item_id = ? AND dropped_at IS NULL`).get(id, Number(p.item_id))) {
        throw new HeldError('validation', 'الجهاز موجود في الفاتورة', 400);
      }
      const lines = this.validateLines([p], { mobile: false, session, branchId: h.branch_id, startLineNo: maxNo + 1 });
      const x = lines[0];
      try {
        assertLineWithinLimits(session, { basePrice: x.base, finalPrice: x.unit_price - x.discount / x.qty, priceKind: x.price_mode,
          discount: Math.abs(x.unit_price - x.base) > EPS ? undefined : x.discount / x.qty }, { [x.price_mode]: x.base });
        if (Math.abs(x.unit_price - x.base) > EPS) {
          const caps = (session.permissions && session.permissions.capabilities) || {};
          if (session.role !== 'admin' && caps.canEditPrices === false) throw new PermissionError('price_edit_denied', 'مش مسموح تعديل السعر');
        }
      } catch (e) {
        if (e instanceof PermissionError) throw new HeldError(e.code, e.message, 403, e.details);
        throw e;
      }
      this.insertLines(id, lines);
      this.recomputeTotals(id);
      this.addEvent(id, 'line_added', actor, { line_no: x.line_no, label: x.label, kind: x.kind, qty: x.qty, unit_price: x.unit_price });
      out = { ok: true, line: conn.prepare('SELECT * FROM held_invoice_items WHERE held_invoice_id = ? AND line_no = ?').get(id, x.line_no), held: this.getHeld(id) };
    });
    return out;
  }

  repriceHeld(id, session) {
    this.denyMobile(session);
    const conn = this.conn;
    const actor = this.actorOf(session);
    let out;
    this._tx(() => {
      const h = this.loadOwn(id);
      this.assertClaimedByMe(h, session);
      const changes = [];
      for (const l of this.getLines(id)) {
        const cat = this.catalogOf(l.kind, l.item_id);
        if (!cat) continue;
        const cur = cat[l.price_mode];
        if (Math.abs(cur - l.base_price) <= EPS) continue;
        const disc = Math.min(l.discount, cur * l.qty);
        conn.prepare('UPDATE held_invoice_items SET base_price = ?, unit_price = ?, discount = ? WHERE id = ?').run(cur, cur, r2(disc), l.id);
        changes.push({ line_no: l.line_no, from: l.base_price, to: cur });
      }
      if (changes.length) { this.recomputeTotals(id); this.addEvent(id, 'repriced', actor, { lines: changes }); }
      out = { ok: true, changed: changes, lines: this.getLines(id), held: this.getHeld(id) };
    });
    return out;
  }

  // ══════════════════════════════════════════════════════════════════
  // cancel / extend
  // ══════════════════════════════════════════════════════════════════

  resolveTarget(id, p) {
    if (Number.isInteger(id) && id > 0) return this.loadOwn(id);
    if (p && p.client_request_id) {
      const h = this.conn.prepare('SELECT * FROM held_invoices WHERE client_request_id = ?').get(String(p.client_request_id));
      if (h && Number(h.branch_id) === Number(this._branch())) return h;
    }
    throw new HeldError('not_found', 'الفاتورة مش موجودة', 404);
  }

  assertMobileOwner(h, session) {
    const meta = session.mobileRequest || {};
    const role = meta.requested_by_role;
    if (role === 'owner' || role === 'manager') return;
    if (!h.seller_user_id || h.seller_user_id !== meta.requested_by_user_id) throw new HeldError('not_your_hold', 'الفاتورة دي مش بتاعتك', 403);
  }

  cancelHeld(id, p, session) {
    p = p || {};
    const conn = this.conn;
    const mobile = !!(session && session.isSystem);
    const actor = this.actorOf(session);
    let out, held;
    this._tx(() => {
      const h = this.resolveTarget(id, p);
      held = h;
      if (FINAL.has(h.status)) throw new HeldError('already_final', 'الفاتورة اتقفلت خلاص', 409, { status: h.status });
      const reason = p.reason ? String(p.reason).slice(0, 300) : null;
      if (mobile) {
        if (this.memberStatus((session.mobileRequest || {}).requested_by_user_id) && this.memberStatus(session.mobileRequest.requested_by_user_id) !== 'active') {
          throw new HeldError('member_inactive', 'حسابك موقوف — كلّم المالك', 403);
        }
        this.assertMobileOwner(h, session);
        if (h.status === 'claimed') throw new HeldError('being_paid', 'الكاشير بيدفعها دلوقتي', 409);
      } else {
        if (h.status === 'claimed' && Number(h.claimed_by_user_id) !== Number(session.userId) && !this.isSupervisor(session)) {
          throw new HeldError('held_not_claimed_by_you', 'الفاتورة مع كاشير تاني — الإلغاء للمدير', 409);
        }
        if (h.source === 'mobile' && !reason) throw new HeldError('validation', 'سبب الإلغاء مطلوب لفاتورة البائع', 400);
      }
      const now = nowStamp();
      const ch = conn.prepare(`UPDATE held_invoices SET status = 'cancelled', cancelled_at = ?, cancelled_by_user_id = ?, cancelled_by_name = ?, cancel_reason = ?, cancel_source = ?,
        claimed_by_user_id = NULL, claimed_by_name = NULL, claim_expires_at = NULL, updated_at = ?, sync_dirty = 1 WHERE id = ? AND status = ?`)
        .run(now, actor.id, actor.name, reason, mobile ? 'mobile' : 'desktop', now, h.id, h.status).changes;
      if (ch !== 1) throw new HeldError('already_final', 'الفاتورة اتغيّرت حالاً', 409);
      const released = this.releaseAllDevices(h.id);
      this.addEvent(h.id, 'cancelled', actor, { reason, released_devices: released });
      out = { ok: true, id: h.id, number: h.number, status: 'cancelled' };
    });
    this._audit('HELD_INVOICE_CANCELLED', { id: held.id, number: held.number, source: mobile ? 'mobile' : 'desktop' }, session && session.userId);
    return out;
  }

  extendHeld(id, p, session) {
    const conn = this.conn;
    const mobile = !!(session && session.isSystem);
    const s = this.getHeldSettings();
    const actor = this.actorOf(session);
    let out;
    this._tx(() => {
      const h = this.resolveTarget(id, p);
      if (FINAL.has(h.status)) throw new HeldError('already_final', 'الفاتورة اتقفلت خلاص', 409, { status: h.status });
      if (mobile) this.assertMobileOwner(h, session);
      if (h.extend_count >= s.max_extends) throw new HeldError('extend_limit', `اتمدّت ${h.extend_count} مرات — ده الحد الأقصى`, 409, { max: s.max_extends });
      if (!h.expires_at) { out = { ok: true, expires_at: null, extend_count: h.extend_count }; return; }
      const fromMs = Math.max(parseStamp(h.expires_at) || 0, _nowMs());
      const exp = stamp(fromMs + 60 * 60000);
      conn.prepare(`UPDATE held_invoices SET expires_at = ?, extend_count = extend_count + 1, expiry_warned_at = NULL, updated_at = ?, sync_dirty = 1 WHERE id = ?`)
        .run(exp, nowStamp(), h.id);
      this.addEvent(h.id, 'extended', actor, { to: exp });
      out = { ok: true, id: h.id, expires_at: exp, extend_count: h.extend_count + 1 };
    });
    return out;
  }

  // ══════════════════════════════════════════════════════════════════
  // الدفع عبر pos-checkout (db.js:7666)
  // ══════════════════════════════════════════════════════════════════

  /**
   * قبل الـtransaction: الفاتورة لازم sale + claimed بالكاشير ده (أو مدير) + السلة = سطورها
   * بالظبط وصافي الإجمالي = صافي الفاتورة ± 0.01 — ويفرض seller_employee_id = بائع الفاتورة.
   * @returns {{held}|{response:{status, body}}}
   */
  prepareCheckout(p, session, opts) {
    const resolveVat = (opts && typeof opts.resolveVat === 'function') ? opts.resolveVat
      : (sent) => ({ vat: Math.max(0, Number(sent) || 0) });
    try {
      if (session && session.isSystem) throw new HeldError('forbidden_from_mobile', 'الدفع من الكمبيوتر بس', 403);
      const id = Number(p.held_invoice_id);
      if (!Number.isInteger(id) || id <= 0) throw new HeldError('validation', 'رقم الفاتورة المعلّقة غير صحيح', 400);
      const h = this.loadOwn(id);
      if (h.kind !== 'sale') throw new HeldError('validation', 'دي مش فاتورة بيع', 400);
      if (h.status === 'completed') {
        let ref = null; try { ref = JSON.parse(h.result_ref || 'null'); } catch (_e) { /* ignore */ }
        const ids = ref && Array.isArray(ref.sale_ids) ? ref.sale_ids : [];
        return { response: { status: 200, body: { ok: true, duplicate: true, held_invoice_id: id, invoice_number: h.invoice_number, sale_ids: ids, count: ids.length } } };
      }
      this.assertClaimedByMe(h, session || {});

      const liveLines = this.getLines(id);
      if (!liveLines.length) throw new HeldError('hold_empty', 'الفاتورة المعلّقة مفيهاش أصناف — الغيها', 409);
      const want = new Map();
      let heldNet = 0;
      for (const l of liveLines) {
        const k = `${l.kind}:${l.item_id}`;
        want.set(k, (want.get(k) || 0) + l.qty);
        heldNet += l.unit_price * l.qty - l.discount;
      }
      heldNet -= Number(h.global_discount) || 0;
      const got = new Map();
      let cartNet = 0;
      for (const it of (Array.isArray(p.items) ? p.items : [])) {
        let k, q, net;
        if (it.kind === 'device') {
          k = `device:${Number(it.id)}`; q = 1;
          const disc = Number(it.discount) || 0;
          const vat = resolveVat(it.vat_amount, Number(it.price) - disc).vat || 0;
          net = Number(it.price) - disc - vat;
        } else if (it.kind === 'accessory' || it.kind === 'repair_part') {
          q = Number(it.quantity == null ? 1 : it.quantity);
          k = `${it.kind}:${Number(it.kind === 'accessory' ? it.accessory_id : it.part_id)}`;
          const unit = Number(it.unit_price) || 0;
          const fees = Number(it.extra_fees) || 0;
          const total = it.total_price != null ? Number(it.total_price) : unit * q - (Number(it.discount) || 0);
          const vat = resolveVat(it.vat_amount, total - fees).vat || 0;
          net = total - fees - vat;
        } else { k = `?:${it.kind}`; q = 1; net = 0; }
        got.set(k, (got.get(k) || 0) + q);
        cartNet += Number.isFinite(net) ? net : NaN;
      }
      const diff = [];
      for (const [k, q] of want) if (Math.abs((got.get(k) || 0) - q) > 1e-9) diff.push({ item: k, held: q, cart: got.get(k) || 0 });
      for (const [k, q] of got) if (!want.has(k)) diff.push({ item: k, held: 0, cart: q });
      if (diff.length) throw new HeldError('held_items_mismatch', 'السلة مش مطابقة للفاتورة المعلّقة — شيل/ضيف السطر من اللوحة الأول', 409, { diff });
      if (!Number.isFinite(cartNet) || Math.abs(cartNet - heldNet) > 0.01 * Math.max(1, want.size) + 1e-9) {
        throw new HeldError('held_items_mismatch', 'إجمالي السلة مختلف عن الفاتورة المعلّقة — عدّل السعر/الخصم من اللوحة', 409, { held_net: r2(heldNet), cart_net: r2(cartNet) });
      }
      if (h.seller_employee_id) p.seller_employee_id = h.seller_employee_id;
      return { held: h };
    } catch (e) {
      if (e instanceof HeldError) return { response: errorResponse(e) };
      throw e;
    }
  }

  /** شرط الجهاز جوّه loop الدفع: in_stock أو محجوز للفاتورة دي بالذات */
  checkoutDeviceOk(dev, held) {
    if (!dev) return false;
    if (dev.status === 'in_stock') return true;
    return !!held && dev.status === 'reserved' && Number(dev.held_invoice_id) === Number(held.id);
  }

  /** جوّه نفس transaction الدفع: completed + فك أي حجز متبقّي + event + audit */
  completeHeld(held, o) {
    const conn = this.conn;
    const now = nowStamp();
    const session = o.session || {};
    const ref = { sale_ids: o.saleIds || [] };
    const actor = this.actorOf(session);
    const supervisor = this.isSupervisor(session);
    const cur = conn.prepare('SELECT claimed_by_user_id, claimed_by_name FROM held_invoices WHERE id = ?').get(held.id) || {};
    const byOther = cur.claimed_by_user_id != null && Number(cur.claimed_by_user_id) !== Number(session.userId);
    const ch = conn.prepare(`UPDATE held_invoices SET status = 'completed', completed_at = ?, invoice_number = ?, result_ref = ?, claim_expires_at = NULL, updated_at = ?, sync_dirty = 1
      WHERE id = ? AND status = 'claimed' ${supervisor ? '' : 'AND claimed_by_user_id = ?'}`)
      .run(...[now, o.invoiceNumber || null, JSON.stringify(ref), now, held.id].concat(supervisor ? [] : [session.userId == null ? -1 : session.userId])).changes;
    if (ch !== 1) {
      if (!supervisor && byOther) throw new HeldError('held_not_claimed_by_you', 'الفاتورة اتسحبت من كاشير تاني أثناء الدفع', 409, { name: cur.claimed_by_name || null });
      throw new HeldError('held_not_claimed', 'الفاتورة المعلّقة اتغيّرت أثناء الدفع', 409);
    }
    if (supervisor && byOther) this.addEvent(held.id, 'completed_by_supervisor', actor, { claimed_by_user_id: cur.claimed_by_user_id, claimed_by_name: cur.claimed_by_name || null });
    conn.prepare(`UPDATE devices SET held_invoice_id = NULL WHERE held_invoice_id = ? AND status <> 'reserved'`).run(held.id);
    this.releaseAllDevices(held.id);
    this.addEvent(held.id, 'completed', actor, { invoice_number: o.invoiceNumber || null, sale_ids: ref.sale_ids });
    this._audit('HELD_INVOICE_COMPLETED', { id: held.id, number: held.number, invoice_number: o.invoiceNumber || null, seller_employee_id: held.seller_employee_id }, session.userId);
  }

  /** «حوّلها لسلة عادية»: فك الحجز كله والفاتورة تفضل claimed لحد «اتدفعت يدوياً» */
  convertToCart(id, session) {
    this.denyMobile(session);
    const conn = this.conn;
    const actor = this.actorOf(session);
    this._tx(() => {
      const h = this.loadOwn(id);
      this.assertClaimedByMe(h, session);
      conn.prepare(`UPDATE held_invoice_items SET reserved = 0 WHERE held_invoice_id = ? AND dropped_at IS NULL`).run(id);
      const released = this.releaseAllDevices(id);
      this.touch(id);
      this.addEvent(id, 'converted_to_cart', actor, { released_devices: released });
    });
    return { ok: true };
  }

  markPaidManually(p, session) {
    this.denyMobile(session);
    const conn = this.conn;
    p = p || {};
    const id = Number(p.id);
    const inv = p.invoice_number ? String(p.invoice_number).slice(0, 50) : '';
    if (!inv) throw new HeldError('validation', 'رقم الفاتورة مطلوب', 400);
    const actor = this.actorOf(session);
    this._tx(() => {
      const h = this.loadOwn(id);
      this.assertClaimedByMe(h, session);
      const exists = conn.prepare(`SELECT 1 FROM sales WHERE invoice_number = ? UNION ALL SELECT 1 FROM accessory_movements WHERE invoice_number = ? AND type = 'sale'
        UNION ALL SELECT 1 FROM repair_parts_pos_sales WHERE invoice_number = ? LIMIT 1`).get(inv, inv, inv);
      if (!exists) throw new HeldError('validation', 'رقم الفاتورة ده مش موجود في المبيعات', 400);
      const now = nowStamp();
      conn.prepare(`UPDATE held_invoices SET status = 'completed', completed_at = ?, invoice_number = ?, result_ref = ?, updated_at = ?, sync_dirty = 1 WHERE id = ? AND status = 'claimed'`)
        .run(now, inv, JSON.stringify({ manual: true }), now, id);
      conn.prepare(`UPDATE held_invoice_items SET reserved = 0 WHERE held_invoice_id = ?`).run(id);
      conn.prepare(`UPDATE devices SET held_invoice_id = NULL WHERE held_invoice_id = ? AND status <> 'reserved'`).run(id);
      this.releaseAllDevices(id);
      this.addEvent(id, 'completed', actor, { invoice_number: inv, manual: true });
    });
    this._audit('HELD_INVOICE_COMPLETED', { id, invoice_number: inv, manual: true }, session.userId);
    return { ok: true };
  }

  // ══════════════════════════════════════════════════════════════════
  // القراءة
  // ══════════════════════════════════════════════════════════════════

  priceInfo(l) {
    const cat = this.catalogOf(l.kind, l.item_id);
    const cur = cat ? cat[l.price_mode] : null;
    return { current_base_price: cur, price_changed: cur != null && Math.abs(cur - l.base_price) > EPS };
  }

  listHeld(q, session) {
    const conn = this.conn;
    this.releaseStaleClaims();
    const branchId = this._branch();
    const where = ['h.branch_id = @b'];
    const args = { b: branchId };
    const statuses = String(q.status || 'open,claimed').split(',').map((s) => s.trim()).filter((s) => ['open', 'claimed', 'completed', 'cancelled', 'expired'].includes(s));
    if (statuses.length) where.push(`h.status IN (${statuses.map((s, i) => { args['s' + i] = s; return '@s' + i; }).join(',')})`);
    if (q.kind === 'sale' || q.kind === 'purchase') { where.push('h.kind = @kind'); args.kind = q.kind; }
    if (q.mine === '1') { where.push('h.claimed_by_user_id = @me'); args.me = session ? session.userId : 0; }
    if (q.since) { where.push('h.updated_at > @since'); args.since = String(q.since); }
    if (q.today === '1') { where.push(`h.created_at >= @today`); args.today = stamp().slice(0, 10) + ' 00:00:00'; }
    let tok = q.qr_token ? String(q.qr_token).trim() : '';
    const m = /^ELOSH1:(\d+):([A-Z0-9]+)$/i.exec(tok);
    if (m) {
      if (Number(m[1]) !== Number(branchId)) return { rows: [], counts: {}, other_branch: Number(m[1]) };
      tok = m[2];
    }
    if (tok) { where.push('h.qr_token = @tok'); args.tok = tok.toUpperCase(); }
    if (q.q) {
      where.push(`(h.number LIKE @q OR h.seller_employee_name LIKE @q OR h.customer_name LIKE @q OR h.customer_phone LIKE @q OR h.qr_token = @qe)`);
      args.q = `%${String(q.q).trim()}%`; args.qe = String(q.q).trim().toUpperCase();
    }
    const rows = conn.prepare(`SELECT h.id, h.number, h.kind, h.status, h.source, h.seller_employee_id, h.seller_employee_name, h.seller_role,
        h.customer_name, h.customer_phone, h.client_id, h.subtotal, h.discount_total, h.total, h.created_at, h.updated_at, h.expires_at,
        h.extend_count, h.claimed_by_user_id, h.claimed_by_name, h.claim_expires_at, h.qr_token, h.invoice_number, h.completed_at,
        h.cancel_reason, (SELECT COUNT(*) FROM held_invoice_items i WHERE i.held_invoice_id = h.id AND i.dropped_at IS NULL) AS items_count
      FROM held_invoices h WHERE ${where.join(' AND ')} ORDER BY h.id DESC LIMIT 300`).all(args);
    for (const r of rows) {
      r.price_changed = this.getLines(r.id).some((l) => this.priceInfo(l).price_changed);
    }
    const counts = {};
    for (const c of conn.prepare(`SELECT kind, status, COUNT(*) n FROM held_invoices WHERE branch_id = ? AND status IN ('open','claimed') GROUP BY kind, status`).all(branchId)) {
      if (c.kind === 'purchase') counts.purchase = (counts.purchase || 0) + c.n;
      else counts[c.status] = c.n;
    }
    return { rows, counts: Object.assign({ open: 0, claimed: 0, purchase: 0 }, counts) };
  }

  getHeldDetail(id) {
    const h = this.loadOwn(id);
    const lines = this.getLines(id, true).map((l) => {
      const cat = this.catalogOf(l.kind, l.item_id);
      return Object.assign({}, l, this.priceInfo(l), { item: cat ? cat.row : null });
    });
    const events = this.conn.prepare('SELECT * FROM held_invoice_events WHERE held_invoice_id = ? ORDER BY id').all(id);
    return { ok: true, held: h, lines, events };
  }

  // ══════════════════════════════════════════════════════════════════
  // legacy import (localStorage pos_held_invoices — مرة واحدة)
  // ══════════════════════════════════════════════════════════════════

  cartItemToLine(it) {
    const kind = it.kind || (it.type === 'accessory' ? 'accessory' : it.type === 'repair_part' ? 'repair_part' : 'device');
    const itemId = kind === 'accessory' ? (it.accessory_id || it.accessoryId || it.id) : kind === 'repair_part' ? (it.part_id || it.partId || it.id) : (it.item_id || it.id);
    return {
      kind, item_id: Number(it.item_id || itemId), qty: Number(it.qty || it.quantity || 1),
      price_mode: it.price_mode || (it.isWholesale || it.is_wholesale ? 'wholesale' : 'retail'),
      unit_price: it.unit_price != null ? it.unit_price : it.price, discount: Number(it.discount) || 0,
      cart_extra: it,
    };
  }

  legacyImport(p, session) {
    this.denyMobile(session);
    const list = Array.isArray(p && p.invoices) ? p.invoices : [];
    let imported = 0;
    const droppedLines = [];
    const results = [];
    for (const inv of list) {
      const lines = Array.isArray(inv.lines) ? inv.lines : (Array.isArray(inv.cart) ? inv.cart.map((c) => this.cartItemToLine(c)) : []);
      if (!lines.length) continue;
      try {
        const r = this.createHeld({
          source: 'desktop_legacy', lines,
          client_request_id: inv.id != null ? `legacy:${this._branch()}:${inv.id}` : null,
          customer: { name: inv.customerName || inv.customer_name || null, phone: inv.customerPhone || inv.customer_phone || null },
          suggested_payment: inv.paymentMethods || inv.payment_methods || null,
        }, session, { legacy: true });
        if (!r.duplicate) imported++;
        if (r.dropped_lines) droppedLines.push(...r.dropped_lines.map((d) => Object.assign({ number: r.number }, d)));
        results.push({ legacy_id: inv.id, id: r.id, number: r.number, duplicate: !!r.duplicate });
      } catch (e) {
        if (!(e instanceof HeldError)) throw e;
        results.push({ legacy_id: inv.id, error: e.code });
      }
    }
    return { ok: true, imported, dropped_lines: droppedLines, results };
  }
}

module.exports = {
  HeldInvoicesBackend, HeldError, errorResponse,
  newQrToken, stamp, parseStamp, _setClock,
  SETTINGS_DEF,
};
