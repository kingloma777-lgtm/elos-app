'use strict';

/**
 * 🛍️ طلبات حجز الستور (S3) — منقول من الأصل الرسمي 4.3.1
 * `db/store-requests.js` (498 سطرًا؛ الراوتات في handle:469-498 وتُسجَّل
 * في `src/main/elos-db.js`، والصلاحيات sales.read/sales.write في
 * authz.gen.json من db/middleware.js:478-482 + بادئة :561).
 *
 * المسار: الزائر ← الـproxy ← سحب فرع الجهاز (main/store-requests.js
 * عندهم، S4 عندنا) ← الجدول المحلي store_requests (M207) ← الشاشة:
 * قبول = فاتورة معلّقة 24 ساعة (held-invoices createHeld، الجهاز
 * reserved، بلا حركة فلوس، بلا إنشاء/ربط عميل — الاسم والرقم على
 * الفاتورة المعلّقة بس)؛ رفض/انتهاء يُرفع للزائر عبر push_pending.
 *
 * التكييفات عن الأصل (لا تغيير سلوك مرئي):
 *   • `ctx.*` ← helpers عندنا (currentBranchId/readSetting/sanitizeNotes)
 *     بنفس النطاق؛ فرع الجهاز من sync_control كما الأصل.
 *   • `db.transaction` (better-sqlite3، يتداخل بـSAVEPOINT) ←
 *     withTransaction (BEGIN IMMEDIATE، لا يتداخل): القبول ينادي
 *     createHeld بمعاملته الخاصة ثم يعلّم الطلب accepted في معاملة
 *     تالية بشرط pending — ترتيب الكتابة والنتائج نفسها؛ الفرق الوحيد
 *     نظري تحت سباق متزامن (طلب اتردّ عليه بين الخطوتين يترك فاتورة
 *     معلّقة يتيمة بـclient_request_id='store:<id>' بدل التراجع الكامل).
 *   • audit ← نفس شكل logAudit عندهم مع فحص وجود المستخدم (FK) كما
 *     backend/store.js.
 *   • لا poller عندنا بعد (S4): `sync: null` في القائمة كما الأصل حين
 *     لا يعمل المؤقّت، وtrack_url من إعداد storeSlug فقط (اسم السيرفر
 *     المقفل slugLocked يصل مع مزامن S4). القرار لا يُرفع من هنا أبدًا:
 *     push_pending=1 فقط — لا نجاح كاذب للزائر.
 * 🔒 فرع الجهاز بس في كل قراءة/كتابة كما الأصل حرفيًا (القائمة/العدّ/
 *    المرشّحون/القبول/الرفض): طلب فرع تاني = 404 بلا تأكيد وجود، ولا
 *    اسم/رقم زائر يخرج لغير صلاحية المبيعات (البوابة المركزية).
 */

const deviceSku = require('./device-sku');
const { currentBranchId, readSetting } = require('./settings');
const { sanitizeNotes } = require('./text');
const { withTransaction } = require('./tx');
const { ensureStoreRequestsSchema } = require('../db/migrations-431');
const { HeldInvoicesBackend, stamp, parseStamp } = require('./held-invoices');
const { moneyDp, roundMoney } = require('./money');
const { STORE_DOMAIN } = require('./store');

const KINDS = ['sku', 'device', 'accessory'];
const STATUSES = ['pending', 'accepted', 'rejected', 'expired'];
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CODE_RE = /^[A-Z2-9]{10}$/;
const CLIENT_PREFIX = 'store:';
const PUSH_BATCH = 20;
// مهلة حجز الستور بعد القبول: 24 ساعة — ثابت منفصل عن held_invoice_ttl_minutes.
const STORE_HOLD_MINUTES = 1440;
const MAX_DECISION_NOTE = 200;
const MAX_PRICE = 100_000_000; // نفس سقف سعر العرض في store.js
const SKU_SQL = (a) => `elos_sku_key(${a}.type, ${a}.model, ${a}.storage, ${a}.ram, ${a}.condition)`;
const IS_NEW_SQL = (a) => `LOWER(TRIM(COALESCE(${a}.condition, ''))) = 'new'`;
// جلسة نظام لفك حجز اتعمل على طلب السحابة قالت إنه انتهى قبل القبول
const SYSTEM_SESSION = Object.freeze({ userId: null, username: 'store', displayName: 'ستور المحل', role: 'admin' });

let _nowMs = () => Date.now();
function _setClock(fn) { _nowMs = typeof fn === 'function' ? fn : () => Date.now(); }
const nowIso = () => new Date(_nowMs()).toISOString();

class StoreRequestError extends Error {
  constructor(code, message, status, details) {
    super(message || code);
    this.name = 'StoreRequestError';
    this.code = code;
    this.status = status || 409;
    if (details) this.details = details;
  }
}

function tableExists(db, name) {
  return !!db.prepare(`SELECT 1 FROM sqlite_master WHERE type='table' AND name = ?`).get(name);
}
function audit(db, action, details, userId) {
  try {
    let uid = null;
    const id = Number(userId);
    if (Number.isInteger(id) && id > 0 && db.prepare('SELECT id FROM users WHERE id = ?').get(id)) uid = id;
    db.prepare('INSERT INTO audit_log(action, details, user_id) VALUES (?, ?, ?)')
      .run(action, JSON.stringify(details), uid);
  } catch (_) { /* ignore */ }
}
const myBranch = (db) => Number(currentBranchId(db));
const isoOf = (v) => { const t = Date.parse(String(v == null ? '' : v)); return Number.isFinite(t) ? new Date(t).toISOString() : null; };
const localStamp = () => stamp(_nowMs());

class StoreRequestsBackend {
  /** @param {{db: object, held?: object}} opts */
  constructor({ db, held } = {}) {
    if (!db) throw new Error('قاعدة البيانات مطلوبة لشريحة طلبات الستور');
    this.app = db;
    this._held = held || null;
    try { deviceSku.registerSqlFunctions(this.conn); } catch (_e) {}
    ensureStoreRequestsSchema(this.conn);
  }

  get conn() { return this.app.db; }

  held() {
    if (!this._held) this._held = new HeldInvoicesBackend({ db: this.app });
    return this._held;
  }

  // ───────────────────────────── من السحابة ─────────────────────────────
  /** صفوف /api/store/requests/pull → الجدول المحلي. فرع الجهاز بس. بيرجّع عدد الطلبات الجديدة. */
  ingest(requests, branchId) {
    const db = this.conn;
    if (!Array.isArray(requests) || !requests.length) return { added: 0, revived: 0 };
    const b = Number(branchId == null ? myBranch(db) : branchId);
    const ins = db.prepare(`INSERT OR IGNORE INTO store_requests
      (id, code, branch_id, kind, item_key, item_title, item_price, customer_name, customer_phone, note, status, created_at, expires_at, received_at, updated_at)
      VALUES (@id, @code, @branch_id, @kind, @item_key, @item_title, @item_price, @customer_name, @customer_phone, @note, 'pending', @created_at, @expires_at, @now, @now)`);
    // ساعة الجهاز سابقة: الطلب اتعلّم «منتهي» محليًا والسحابة لسه شايفاه مستني → يرجع
    const revive = db.prepare(`UPDATE store_requests SET status = 'pending', status_reason = NULL, expires_at = ?, updated_at = ?
      WHERE id = ? AND status = 'expired' AND status_reason = 'no_response' AND push_pending = 0`);
    let added = 0, revived = 0;
    const now = localStamp();
    withTransaction(db, () => {
      for (const r of requests) {
        if (!r || !UUID_RE.test(String(r.id || '')) || Number(r.branch_id) !== b || !KINDS.includes(r.kind)) continue;
        const code = String(r.code || '').toUpperCase();
        const clean = (v) => String(v == null ? '' : v).replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, ' ').trim();
        const name = clean(r.customer_name).slice(0, 60);
        const phone = clean(r.customer_phone).slice(0, 20);
        const key = String(r.item_key == null ? '' : r.item_key).trim().slice(0, 200);
        if (!CODE_RE.test(code) || !name || !phone || !key) continue;
        const exp = isoOf(r.expires_at);
        const ch = ins.run({
          id: String(r.id).toLowerCase(), code, branch_id: b, kind: r.kind, item_key: key,
          item_title: r.item_title == null ? null : clean(r.item_title).slice(0, 120),
          item_price: Number.isFinite(Number(r.item_price)) && r.item_price !== null && Number(r.item_price) > 0 && Number(r.item_price) <= MAX_PRICE ? Math.round(Number(r.item_price) * 100) / 100 : null,
          customer_name: name, customer_phone: phone, note: r.note == null ? null : clean(r.note).slice(0, 300),
          created_at: isoOf(r.created_at), expires_at: exp, now,
        }).changes;
        if (ch) { added++; continue; }
        if (exp && exp > nowIso()) revived += revive.run(exp, now, String(r.id).toLowerCase()).changes;
      }
    });
    return { added, revived };
  }

  // ───────────────────────────── صيانة الحالات ─────────────────────────────
  /**
   * (1) طلب مستني عدّى مهلته → expired (no_response) — من غير رفع: السحابة بتحسبها لوحدها.
   * (2) طلب مقبول وفاتورته المعلّقة انتهت/اتلغت/اتمسحت → expired (hold_expired | hold_cancelled) + رفع.
   */
  maintain() {
    const db = this.conn;
    if (!tableExists(db, 'store_requests')) return { expired: 0, released: 0 };
    const b = myBranch(db);
    const now = localStamp();
    const expired = db.prepare(`UPDATE store_requests SET status = 'expired', status_reason = 'no_response', updated_at = ?
      WHERE branch_id = ? AND status = 'pending' AND expires_at IS NOT NULL AND expires_at <= ?`).run(now, b, nowIso()).changes;
    let released = 0;
    const rows = db.prepare(`SELECT sr.id, h.status AS hs FROM store_requests sr
      LEFT JOIN held_invoices h ON h.id = sr.held_invoice_id
      WHERE sr.branch_id = ? AND sr.status = 'accepted' AND (h.id IS NULL OR h.status IN ('expired','cancelled'))`).all(b);
    if (rows.length) {
      const upd = db.prepare(`UPDATE store_requests SET status = 'expired', status_reason = ?, push_pending = 1, push_error = NULL, updated_at = ?
        WHERE id = ? AND status = 'accepted'`);
      withTransaction(db, () => {
        for (const r of rows) released += upd.run(r.hs === 'expired' ? 'hold_expired' : 'hold_cancelled', now, r.id).changes;
      });
    }
    return { expired, released };
  }

  // ───────────────────────────── القراية ─────────────────────────────
  getRow(id) {
    return this.conn.prepare('SELECT * FROM store_requests WHERE id = ?').get(String(id || '').toLowerCase()) || null;
  }

  /** متاح دلوقتي في مخزن الفرع؟ (للطلبات المستنية بس) */
  availability(r) {
    const db = this.conn;
    const b = myBranch(db);
    if (r.kind === 'device') {
      const d = db.prepare('SELECT status, branch_id FROM devices WHERE id = ?').get(Number(r.item_key));
      return !!d && d.status === 'in_stock' && Number(d.branch_id) === b;
    }
    if (r.kind === 'accessory') {
      const a = db.prepare('SELECT quantity, branch_id, COALESCE(is_active, 1) AS active FROM accessories WHERE id = ?').get(Number(r.item_key));
      if (!a || Number(a.branch_id) !== b || !a.active) return false;
      return (Number(a.quantity) || 0) - this.held().heldReservedQty('accessory', Number(r.item_key)) >= 1;
    }
    return !!db.prepare(`SELECT 1 FROM devices d WHERE ${SKU_SQL('d')} = ? AND d.status = 'in_stock' AND d.branch_id = ? AND ${IS_NEW_SQL('d')} LIMIT 1`).get(r.item_key, b);
  }

  /**
   * أساس لينك المتابعة: https://<اسم اللينك>.elos-store.com/r/ — null لو مفيش اسم لينك.
   * عند الأصل اسم السيرفر (slugLocked) يكسب على الإعدادات؛ لا مزامن عندنا
   * بعد (S4) فالإعدادات بس — نفس النتيجة حين لا يعمل المزامن.
   */
  trackBase() {
    const slug = readSetting('storeSlug', this.conn) || null;
    return slug && /^[a-z0-9-]{3,32}$/.test(slug) ? `https://${slug}.${STORE_DOMAIN}/r/` : null;
  }

  toApi(r, holdStatus, base) {
    if (base === undefined) base = this.trackBase();
    return {
      id: r.id, code: r.code, status: r.status, status_reason: r.status_reason || null,
      track_url: base ? base + r.code : null,
      kind: r.kind, item_key: r.item_key, item_title: r.item_title, item_price: r.item_price == null ? null : Number(r.item_price),
      branch_id: r.branch_id,
      customer_name: r.customer_name, customer_phone: r.customer_phone, note: r.note || null,
      created_at: r.created_at, expires_at: r.expires_at, received_at: r.received_at,
      decided_at: r.decided_at || null, decided_by_name: r.decided_by_name || null, decision_note: r.decision_note || null,
      held_invoice_id: r.held_invoice_id == null ? null : Number(r.held_invoice_id), hold_number: r.hold_number || null,
      hold_expires_at: r.hold_expires_at || null, hold_status: holdStatus || null,
      sync: r.push_pending ? (r.push_error ? 'error' : 'pending') : 'done',
      push_error: r.push_error || null,
      available: r.status === 'pending' ? this.availability(r) : null,
    };
  }

  counts() {
    const out = { pending: 0, accepted: 0, rejected: 0, expired: 0 };
    for (const r of this.conn.prepare('SELECT status, COUNT(*) AS n FROM store_requests WHERE branch_id = ? GROUP BY status').all(myBranch(this.conn))) out[r.status] = r.n;
    return out;
  }

  /** q: { status: pending|accepted|rejected|expired|all, page, page_size } */
  list(q) {
    q = q || {};
    this.maintain();
    const db = this.conn;
    const status = String(q.status || 'pending');
    if (status !== 'all' && !STATUSES.includes(status)) throw new StoreRequestError('validation', 'الحالة غير صحيحة (pending / accepted / rejected / expired / all)', 400);
    const pageSize = Math.min(100, Math.max(1, parseInt(q.page_size, 10) || 50));
    const page = Math.min(100000, Math.max(1, parseInt(q.page, 10) || 1));
    const where = ['sr.branch_id = ?'];
    const args = [myBranch(db)];
    if (status !== 'all') { where.push('sr.status = ?'); args.push(status); }
    const total = db.prepare(`SELECT COUNT(*) AS n FROM store_requests sr WHERE ${where.join(' AND ')}`).get(...args).n;
    // المستني: الأقدم الأول (اللي مهلته هتخلص الأول). الباقي: الأحدث الأول.
    const order = status === 'pending' ? 'sr.created_at ASC' : 'COALESCE(sr.decided_at, sr.received_at) DESC, sr.created_at DESC';
    const rows = db.prepare(`SELECT sr.*, h.status AS hold_status FROM store_requests sr LEFT JOIN held_invoices h ON h.id = sr.held_invoice_id
      WHERE ${where.join(' AND ')} ORDER BY ${order} LIMIT ? OFFSET ?`).all(...args, pageSize, (page - 1) * pageSize);
    const base = this.trackBase();
    // sync: حالة مؤقّت السحب عند الأصل — null حين لا يعمل (لا poller عندنا بعد، S4)
    return { status, page, page_size: pageSize, total, counts: this.counts(), items: rows.map((r) => this.toApi(r, r.hold_status, base)), sync: null };
  }

  pendingCount() {
    const db = this.conn;
    if (!tableExists(db, 'store_requests')) return 0;
    return db.prepare(`SELECT COUNT(*) AS n FROM store_requests WHERE branch_id = ? AND status = 'pending' AND (expires_at IS NULL OR expires_at > ?)`).get(myBranch(db), nowIso()).n;
  }

  count() {
    this.maintain();
    return { ok: true, pending: this.pendingCount() };
  }

  /** الأجهزة اللي ممكن تتحجز للطلب ده (الصنف sku: كل قطعة متاحة؛ جهاز: نفسه؛ إكسسوار: الكمية المتاحة). من غير IMEI. */
  candidates(id) {
    this.maintain();
    const db = this.conn;
    const r = this.getRow(id);
    if (!r || Number(r.branch_id) !== myBranch(db)) throw new StoreRequestError('not_found', 'الطلب مش موجود', 404);
    const b = myBranch(db);
    const hasShort = db.prepare('PRAGMA table_info(devices)').all().some((c) => c.name === 'short_code');
    const cols = `d.id, d.type, d.model, d.storage, d.ram, d.color, d.condition, d.expected_price, ${hasShort ? 'd.short_code' : 'NULL'} AS short_code`;
    let devices = [];
    if (r.kind === 'sku') {
      devices = db.prepare(`SELECT ${cols} FROM devices d WHERE ${SKU_SQL('d')} = ? AND d.status = 'in_stock' AND d.branch_id = ? AND ${IS_NEW_SQL('d')} ORDER BY d.id`).all(r.item_key, b);
    } else if (r.kind === 'device') {
      devices = db.prepare(`SELECT ${cols} FROM devices d WHERE d.id = ? AND d.status = 'in_stock' AND d.branch_id = ?`).all(Number(r.item_key), b);
    }
    const out = { ok: true, id: r.id, kind: r.kind, available: this.availability(r) };
    if (r.kind === 'accessory') {
      const a = db.prepare('SELECT name, quantity FROM accessories WHERE id = ? AND branch_id = ?').get(Number(r.item_key), b);
      out.accessory = a ? { id: Number(r.item_key), name: a.name, available_qty: Math.max(0, (Number(a.quantity) || 0) - this.held().heldReservedQty('accessory', Number(r.item_key))) } : null;
    } else {
      out.devices = devices.map((d) => ({
        device_id: d.id, label: [d.type, d.model, d.storage, d.ram, d.color].filter(Boolean).join(' '),
        color: d.color || null, condition: d.condition || null, short_code: d.short_code || null, price: Number(d.expected_price) || 0,
      }));
    }
    return out;
  }

  // ───────────────────────────── القبول والرفض ─────────────────────────────
  loadPending(id) {
    this.maintain();
    const r = this.getRow(id);
    if (!r || Number(r.branch_id) !== myBranch(this.conn)) throw new StoreRequestError('not_found', 'الطلب مش موجود', 404);
    return r;
  }

  /** سطر الفاتورة المعلّقة للطلب */
  lineFor(r, p) {
    const db = this.conn;
    const b = myBranch(db);
    const kind = r.kind === 'accessory' ? 'accessory' : 'device';
    let itemId;
    if (r.kind === 'sku') {
      if (p.device_id != null && p.device_id !== '') {
        itemId = Number(p.device_id);
        const ok = Number.isInteger(itemId) && db.prepare(`SELECT 1 FROM devices d WHERE d.id = ? AND ${SKU_SQL('d')} = ? AND d.branch_id = ? AND ${IS_NEW_SQL('d')}`).get(itemId, r.item_key, b);
        if (!ok) throw new StoreRequestError('device_mismatch', 'الجهاز ده مش من نفس الصنف المطلوب', 409, { device_id: p.device_id });
      } else {
        const d = db.prepare(`SELECT d.id FROM devices d WHERE ${SKU_SQL('d')} = ? AND d.status = 'in_stock' AND d.branch_id = ? AND ${IS_NEW_SQL('d')} ORDER BY d.id LIMIT 1`).get(r.item_key, b);
        if (!d) throw new StoreRequestError('insufficient_stock', 'مفيش قطعة متاحة من الصنف ده في الفرع', 409);
        itemId = d.id;
      }
    } else {
      itemId = Number(r.item_key);
      if (r.kind === 'device' && p.device_id != null && p.device_id !== '' && Number(p.device_id) !== itemId) {
        throw new StoreRequestError('device_mismatch', 'الطلب على جهاز معيّن — مينفعش يتحجز غيره', 409);
      }
    }
    const line = { kind, item_id: itemId, qty: 1 };
    // السعر: اللي صاحب المحل كتبه، وإلا السعر اللي الزائر شافه في الستور، وإلا سعر البيع المسجّل
    if (p.unit_price != null && p.unit_price !== '') {
      const n = Number(p.unit_price);
      if (!Number.isFinite(n) || n < 0 || n > MAX_PRICE) throw new StoreRequestError('validation', 'السعر غير صحيح', 400);
      line.unit_price = roundMoney(n, moneyDp(this.conn));
    } else if (Number(r.item_price) > 0 && Number(r.item_price) <= MAX_PRICE) {
      line.unit_price = Number(r.item_price);
    }
    return line;
  }

  heldCard(id) {
    const h = this.conn.prepare('SELECT id, number, status, expires_at, total FROM held_invoices WHERE id = ?').get(id);
    return h ? { id: h.id, number: h.number, status: h.status, expires_at: h.expires_at, total: h.total } : null;
  }

  /**
   * قبول: فاتورة معلّقة بمهلة 24 ساعة + الطلب accepted.
   * p: { id, device_id? (للصنف sku)، unit_price?، note? (رسالة للزائر) }
   */
  accept(p, session) {
    p = p || {};
    const db = this.conn;
    const r = this.loadPending(p.id);
    if (r.status === 'accepted' && r.held_invoice_id) {
      return { ok: true, duplicate: true, request: this.toApi(this.getRow(r.id)), held: this.heldCard(r.held_invoice_id) };
    }
    if (r.status !== 'pending') {
      throw new StoreRequestError(r.status === 'expired' ? 'request_expired' : 'request_not_pending',
        r.status === 'expired' ? 'الطلب انتهى — المحل ماردّش في المهلة' : 'الطلب اتردّ عليه قبل كده', 409, { status: r.status });
    }
    const line = this.lineFor(r, p);
    const note = p.note == null ? null : sanitizeNotes(String(p.note), MAX_DECISION_NOTE) || null;
    const H = this.held();
    // createHeld بمعاملتها الخاصة (لا تتداخل عندنا) — انظر تكييفات الترويسة
    let card = H.createHeld({
      lines: [line],
      customer: { name: r.customer_name, phone: r.customer_phone },
      notes: `طلب من الستور ${r.code}${r.note ? ' — ' + r.note : ''}`,
      client_request_id: CLIENT_PREFIX + r.id,
    }, session);
    const actorName = (session && (session.displayName || session.username)) || null;
    withTransaction(db, () => {
      // الفاتورة من الشاشة (source=desktop) مالهاش مهلة افتراضيًا — حجز الستور ليه مهلة 24 ساعة
      const exp = stamp(_nowMs() + STORE_HOLD_MINUTES * 60000);
      db.prepare(`UPDATE held_invoices SET expires_at = ?, sync_dirty = 1 WHERE id = ? AND expires_at IS NULL AND status IN ('open','claimed')`).run(exp, card.id);
      const h = db.prepare('SELECT number, expires_at, qr_token FROM held_invoices WHERE id = ?').get(card.id);
      const now = localStamp();
      const ch = db.prepare(`UPDATE store_requests SET status = 'accepted', status_reason = NULL, decided_at = ?, decided_by = ?, decided_by_name = ?,
        decision_note = ?, held_invoice_id = ?, hold_number = ?, hold_ref = ?, hold_expires_at = ?, push_pending = 1, push_error = NULL, updated_at = ?
        WHERE id = ? AND status = 'pending'`).run(now, session && session.userId || null, actorName, note, card.id, h.number, h.qr_token || null, h.expires_at, now, r.id).changes;
      if (ch !== 1) throw new StoreRequestError('request_not_pending', 'الطلب اتردّ عليه حالًا', 409);
      card = Object.assign({}, card, { expires_at: h.expires_at });
    });
    audit(db, 'STORE_REQUEST_ACCEPTED', { id: r.id, code: r.code, held_id: card.id, number: card.number }, session && session.userId);
    return { ok: true, duplicate: !!card.duplicate, request: this.toApi(this.getRow(r.id)), held: this.heldCard(card.id) };
  }

  /** رفض. p: { id, note? (رسالة للزائر ≤ 200) } */
  reject(p, session) {
    p = p || {};
    const db = this.conn;
    const r = this.loadPending(p.id);
    if (r.status === 'rejected') return { ok: true, duplicate: true, request: this.toApi(r) };
    if (r.status !== 'pending') {
      throw new StoreRequestError(r.status === 'expired' ? 'request_expired' : 'request_not_pending',
        r.status === 'expired' ? 'الطلب انتهى خلاص' : 'الطلب اتقبل قبل كده — الغي الفاتورة المعلّقة لو عايز تفك الحجز', 409, { status: r.status });
    }
    const note = p.note == null ? null : sanitizeNotes(String(p.note), MAX_DECISION_NOTE) || null;
    const actorName = (session && (session.displayName || session.username)) || null;
    const now = localStamp();
    const ch = db.prepare(`UPDATE store_requests SET status = 'rejected', status_reason = NULL, decided_at = ?, decided_by = ?, decided_by_name = ?,
      decision_note = ?, push_pending = 1, push_error = NULL, updated_at = ? WHERE id = ? AND status = 'pending'`)
      .run(now, session && session.userId || null, actorName, note, now, r.id).changes;
    if (ch !== 1) throw new StoreRequestError('request_not_pending', 'الطلب اتردّ عليه حالًا', 409);
    audit(db, 'STORE_REQUEST_REJECTED', { id: r.id, code: r.code }, session && session.userId);
    return { ok: true, duplicate: false, request: this.toApi(this.getRow(r.id)) };
  }

  // ───────────────────────────── الرفع للسحابة (S4) ─────────────────────────────
  pendingPush(limit) {
    const db = this.conn;
    if (!tableExists(db, 'store_requests')) return [];
    return db.prepare('SELECT * FROM store_requests WHERE push_pending = 1 AND branch_id = ? ORDER BY updated_at, id LIMIT ?').all(myBranch(db), limit || PUSH_BATCH);
  }

  /** جسم POST /api/store/requests/decide لصف */
  pushBody(r) {
    const t = r.hold_expires_at ? parseStamp(r.hold_expires_at) : NaN;
    const body = { id: r.id, branchId: Number(r.branch_id), status: r.status };
    if (r.status === 'accepted') {
      body.holdNumber = r.hold_number || null;
      body.holdExpiresAt = Number.isFinite(t) ? new Date(t).toISOString() : null;
    }
    // مرجع الحجز: القبول والانتهاء — السحابة بتقبلهم بس لو هو نفس الحجز المتسجّل
    if ((r.status === 'accepted' || r.status === 'expired') && r.hold_ref) body.holdRef = r.hold_ref;
    if (r.decision_note) body.note = r.decision_note;
    if (r.status === 'expired' && r.status_reason) body.reason = r.status_reason;
    return body;
  }

  /**
   * نتيجة الرفع لصف اتقرا قبلها (sent). updated/already → اترفع. conflict → السحابة كسبت:
   * لو كنا قابلين والسحابة قالت انتهى/اترفض، الحجز بيتفك (لو الفاتورة لسه open) والطلب ياخد حالة السحابة.
   */
  applyPushResult(sent, res) {
    const db = this.conn;
    const outcome = res && res.outcome;
    const now = localStamp();
    if (outcome === 'updated' || outcome === 'already') {
      return db.prepare(`UPDATE store_requests SET push_pending = 0, push_error = NULL, pushed_at = ? WHERE id = ? AND updated_at = ? AND status = ?`)
        .run(now, sent.id, sent.updated_at, sent.status).changes ? 'done' : 'changed';
    }
    if (outcome === 'not_found') {
      db.prepare(`UPDATE store_requests SET push_pending = 0, push_error = 'not_found', pushed_at = ? WHERE id = ? AND updated_at = ?`).run(now, sent.id, sent.updated_at);
      return 'not_found';
    }
    const cs = res && res.current && STATUSES.includes(res.current.status) ? res.current.status : null;
    let released = false;
    // cancelHeld بمعاملتها الخاصة (لا تتداخل عندنا) فلا معاملة خارجية هنا
    const cur = this.getRow(sent.id);
    if (!cur) return 'conflict';
    // conflict وإحنا قابلين = الطلب اتقفل أو اتقبل بحجز جهاز تاني → حجزنا يتفك (لو لسه open)
    if (cur.status === 'accepted' && cs && cur.held_invoice_id) {
      const h = db.prepare('SELECT status FROM held_invoices WHERE id = ?').get(cur.held_invoice_id);
      if (h && h.status === 'open') {
        this.held().cancelHeld(cur.held_invoice_id, { reason: 'طلب الستور اتقفل قبل القبول (انتهى أو اتردّ عليه من جهاز تاني)' }, SYSTEM_SESSION);
        released = true;
      }
    }
    // 'accepted' من السحابة مايتاخدش محليًا أبدًا (مفيش حجز عندنا) → منتهي هنا بسبب cloud_conflict؛
    // غير كده الصيانة كانت هتلاقي «مقبول من غير حجز» وترفع انتهاء يلغي قبول الجهاز التاني.
    const next = cs === 'accepted' ? 'expired' : cs;
    db.prepare(`UPDATE store_requests SET status = COALESCE(?, status), status_reason = CASE WHEN ? IS NOT NULL AND (? <> status OR ? = 1) THEN 'cloud_conflict' ELSE status_reason END,
      push_pending = 0, push_error = 'conflict', pushed_at = ?, updated_at = ? WHERE id = ?`).run(next, next, next, cs === 'accepted' ? 1 : 0, now, now, sent.id);
    return released ? 'conflict_released' : 'conflict';
  }

  markPushError(id, message) {
    this.conn.prepare('UPDATE store_requests SET push_error = ? WHERE id = ? AND push_pending = 1').run(String(message || 'error').slice(0, 120), id);
  }
}

module.exports = {
  StoreRequestsBackend, StoreRequestError, STATUSES, CLIENT_PREFIX,
  SYSTEM_SESSION, STORE_HOLD_MINUTES, _setClock,
};
