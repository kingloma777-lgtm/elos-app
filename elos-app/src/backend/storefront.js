'use strict';

/**
 * 🛍️ واجهة متجر العميل المحلية (storefront) — كود مملوك جديد.
 *
 * ما كان موجودًا: إدارة المعروضات (`store.js`) وطلبات حجز أحادية الصنف
 * تصل من السحابة (`store-requests.js`) وصفحة demo ثابتة في temo-web.
 * الناقص كان منطق متجر حقيقي محلي: كتالوج عام من المنشور فقط، تفاصيل،
 * توفر محسوب (مخزون − محجوز معلّق − طلبات معلّقة)، سلة، تحقق كميات،
 * checkout يpersist طلبًا متعدد الأصناف، قبول التاجر = فاتورة معلّقة
 * 24 ساعة بنفس محرك الحجز، وتتبّع بالكود. النشر العام (slug/DNS/proxy)
 * خارجي ومنفصل — لا ادّعاء نشر هنا.
 *
 * 🔒 قواعد:
 *   • فرع الجهاز فقط؛ لا سعر شراء ولا IMEI ولا short_code في أي رد عام.
 *   • المتجر مقفول أو الفرع مخفي = 404 عام (لا تأكيد وجود).
 *   • السعر من الخادم دائمًا — سعر العميل يُتجاهل؛ hide_prices يخفيه.
 *   • checkout بـidempotency_key: إعادة الإرسال ترجع نفس الطلب،
 *     ونفس المفتاح بحمولة مختلفة = 409.
 *   • سقوف ضد الإغراق: طلبات معلّقة لكل رقم وللفرع، أصناف/كميات محدودة.
 *   • الجداول تُنشأ كسولًا عند أول استعمال (نمط tech-notify-outbox)
 *     فلا تتغيّر عقود مخطط قاعدة لم تفتح المتجر أبدًا.
 */

const crypto = require('crypto');
const { currentBranchId, readSetting } = require('./settings');
const { withTransaction } = require('./tx');
const { getSettings, listItems, SECTIONS } = require('./store');
const { HeldInvoicesBackend, stamp } = require('./held-invoices');
const deviceSku = require('./device-sku');
const { moneyDp, roundMoney } = require('./money');

const KINDS = ['sku', 'device', 'accessory', 'part'];
const SECTION_KIND = { devices_new: 'sku', devices_used: 'device', accessories: 'accessory', parts: 'part' };
const SHOW_KEY = { devices_new: 'show_new', devices_used: 'show_used', accessories: 'show_accessories', parts: 'show_parts' };
const MAX_LINES = 20;
const MAX_QTY = 99;
const MAX_PENDING_PER_PHONE = 5;
const MAX_PENDING_BRANCH = 200;
const ORDER_TTL_HOURS = 48;
const HOLD_MINUTES = 1440;
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

class StorefrontError extends Error {
  constructor(code, message, status = 400, details) {
    super(message);
    this.name = 'StorefrontError';
    this.code = code;
    this.status = status;
    if (details) this.details = details;
  }
}
const err = (code, msg, status, details) => new StorefrontError(code, msg, status, details);

let _nowMs = () => Date.now();
function _setClock(fn) { _nowMs = typeof fn === 'function' ? fn : () => Date.now(); }
const nowStamp = () => stamp(_nowMs());

function ensureTables(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS storefront_orders (
      id TEXT PRIMARY KEY,
      code TEXT NOT NULL UNIQUE,
      branch_id INTEGER NOT NULL,
      customer_name TEXT NOT NULL,
      customer_phone TEXT NOT NULL,
      note TEXT,
      status TEXT NOT NULL DEFAULT 'pending'
        CHECK(status IN ('pending','accepted','rejected','expired')),
      status_reason TEXT,
      price_hidden INTEGER NOT NULL DEFAULT 0,
      total REAL,
      idempotency_key TEXT NOT NULL UNIQUE,
      payload_hash TEXT NOT NULL,
      held_invoice_id INTEGER,
      decided_at TEXT,
      decided_by INTEGER,
      decided_by_name TEXT,
      decision_note TEXT,
      created_at TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_sf_orders_branch_status ON storefront_orders(branch_id, status);
    CREATE INDEX IF NOT EXISTS idx_sf_orders_phone ON storefront_orders(customer_phone, status);
    CREATE TABLE IF NOT EXISTS storefront_order_items (
      order_id TEXT NOT NULL REFERENCES storefront_orders(id),
      kind TEXT NOT NULL,
      item_key TEXT NOT NULL,
      title TEXT NOT NULL,
      unit_price REAL,
      qty INTEGER NOT NULL,
      line_total REAL,
      PRIMARY KEY (order_id, kind, item_key)
    );
  `);
}

function clean(v, max) {
  const s = String(v == null ? '' : v)
    .replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, ' ')
    .replace(/\s+/g, ' ').trim();
  return s ? s.slice(0, max) : null;
}

/** تطبيع بحث عربي: تشكيل/تطويل/همزات/ة/ى — «ايفون» تلاقي «آيفون». */
function normalizeAr(text) {
  return String(text || '').toLowerCase()
    .replace(/[ً-ٰٟـ]/g, '')
    .replace(/[آأإ]/g, 'ا').replace(/ى/g, 'ي').replace(/ة/g, 'ه')
    .trim();
}

function normalizePhone(raw) {
  let s = String(raw == null ? '' : raw).replace(/[\s\-()]/g, '');
  if (s.startsWith('00')) s = '+' + s.slice(2);
  if (/^01\d{9}$/.test(s)) s = '+20' + s.slice(1); // موبايل مصري محلي
  if (!/^\+\d{10,15}$/.test(s) && !/^\d{10,15}$/.test(s)) return null;
  return s.startsWith('+') ? s : '+' + s;
}

class StorefrontBackend {
  constructor({ db, held } = {}) {
    if (!db) throw new Error('قاعدة البيانات مطلوبة لواجهة المتجر');
    this.app = db;
    this._held = held || null;
    try { deviceSku.registerSqlFunctions(this.conn); } catch (_e) {}
  }
  get conn() { return this.app.db; }
  held() {
    if (!this._held) this._held = new HeldInvoicesBackend({ db: this.app });
    return this._held;
  }
  branch() { return Number(currentBranchId(this.conn)); }

  /** بوابة عامة: مقفول/مخفي = 404 بلا تأكيد. يرجع إعدادات آمنة للعرض. */
  gate() {
    const s = getSettings(this.conn);
    if (!s.company.enabled || !s.branch.visible) {
      throw err('store_closed', 'المتجر غير متاح حاليًا', 404);
    }
    return s;
  }
  shopInfo(s) {
    return {
      name: s.company.name || s.defaults.name || 'متجر المحل',
      about: s.company.about || '',
      color: s.company.color || '#0a1215',
      whatsapp: s.branch.whatsapp || s.company.whatsapp || '',
      address: s.branch.address || '',
      hours: s.branch.hours || '',
      map_url: s.branch.map_url || '',
      hide_prices: !!s.company.hide_prices,
    };
  }

  /** كمية محجوزة بطلبات متجر معلّقة (المقبولة محجوزة أصلًا في المعلّقة). */
  pendingQty(kind, key) {
    ensureTables(this.conn);
    const r = this.conn.prepare(`
      SELECT COALESCE(SUM(i.qty),0) AS n FROM storefront_order_items i
      JOIN storefront_orders o ON o.id = i.order_id
      WHERE o.branch_id = ? AND o.status = 'pending' AND o.expires_at > ?
        AND i.kind = ? AND i.item_key = ?`).get(this.branch(), nowStamp(), kind, key);
    return Number(r.n) || 0;
  }

  /** توفر فعلي لصنف منشور: مخزون − حجز معلّق − طلبات معلّقة. */
  availableQty(item) {
    let qty = Number(item.quantity) || 0;
    try {
      if (item.kind === 'accessory') qty -= this.held().heldReservedQty('accessory', Number(item.key));
      else if (item.kind === 'part') qty -= this.held().heldReservedQty('repair_part', Number(item.key));
      else if (item.kind === 'device') qty -= this.held().heldReservedQty('device', Number(item.key));
    } catch (_e) { /* لا جدول معلّق = لا حجز */ }
    qty -= this.pendingQty(item.kind, item.key);
    return Math.max(0, Math.floor(qty));
  }

  publicItem(item, hidePrices) {
    const available = this.availableQty(item);
    const price = Number(item.price) || 0;
    const orderable = available > 0 && (hidePrices || price > 0);
    return {
      kind: item.kind, key: item.key, title: item.title,
      storage: item.storage || null, ram: item.ram || null,
      condition: item.condition || null, category: item.category || null,
      brand: item.brand || null, colors: item.colors || [],
      battery_health: item.battery_health == null ? null : item.battery_health,
      has_box: !!item.has_box,
      description: item.description || '',
      photo_count: Number(item.photo_count) || 0,
      price: hidePrices ? null : (price > 0 ? price : null),
      available_qty: available,
      availability: available <= 0 ? 'out' : (available <= 2 ? 'low' : 'in'),
      orderable,
    };
  }

  /** كل المنشور في الأقسام الظاهرة (مصدره listItems نفسه — فرع الجهاز). */
  allPublished(s) {
    const out = [];
    for (const section of SECTIONS) {
      if (!s.company[SHOW_KEY[section]]) continue;
      const { items } = listItems(this.conn, { section, published: 'yes' }, { all: true });
      for (const it of items) out.push({ ...it, section });
    }
    return out;
  }

  /** q: {section?, q?, sort?: price_asc|price_desc|title, page, page_size} */
  catalog(q = {}) {
    const s = this.gate();
    const section = q.section ? String(q.section) : null;
    if (section && !SECTIONS.includes(section)) {
      throw err('validation', 'القسم غير صحيح', 400);
    }
    let items = this.allPublished(s)
      .filter((it) => !section || it.section === section)
      .map((it) => ({ ...this.publicItem(it, s.company.hide_prices), section: it.section }));
    const needle = normalizeAr(clean(q.q, 80) || '');
    if (needle) {
      const words = needle.split(/\s+/);
      items = items.filter((it) => {
        const hay = normalizeAr([it.title, it.brand, it.category, it.storage, it.description].filter(Boolean).join(' '));
        return words.every((w) => hay.includes(w));
      });
    }
    const sort = String(q.sort || 'title');
    if (!['title', 'price_asc', 'price_desc', 'availability'].includes(sort)) {
      throw err('validation', 'طريقة الفرز غير صحيحة', 400);
    }
    items.sort((a, b) => {
      if (sort === 'price_asc' || sort === 'price_desc') {
        const pa = a.price == null ? Infinity : a.price;
        const pb = b.price == null ? Infinity : b.price;
        return sort === 'price_asc' ? pa - pb : pb - pa;
      }
      if (sort === 'availability') return b.available_qty - a.available_qty;
      return String(a.title).localeCompare(String(b.title), 'ar');
    });
    const pageSize = Math.min(60, Math.max(1, parseInt(q.page_size, 10) || 24));
    const page = Math.min(100000, Math.max(1, parseInt(q.page, 10) || 1));
    const total = items.length;
    return {
      ok: true, shop: this.shopInfo(s), section, page, page_size: pageSize, total,
      items: items.slice((page - 1) * pageSize, page * pageSize),
    };
  }

  item(kind, key) {
    const s = this.gate();
    if (!KINDS.includes(kind)) throw err('validation', 'نوع المنتج غير صحيح', 400);
    const found = this.allPublished(s).find((it) => it.kind === kind && String(it.key) === String(key));
    if (!found) throw err('not_found', 'المنتج غير موجود أو غير منشور', 404);
    return { ok: true, shop: this.shopInfo(s), item: { ...this.publicItem(found, s.company.hide_prices), section: found.section } };
  }

  /** تطبيع سلة العميل: دمج المكرر، رفض الكميات الفاسدة صراحة. */
  normalizeCart(raw) {
    if (!Array.isArray(raw) || !raw.length) throw err('validation', 'السلة فارغة', 400);
    if (raw.length > MAX_LINES * 2) throw err('validation', `السلة أكبر من الحد (${MAX_LINES} صنف)`, 400);
    const merged = new Map();
    for (const line of raw) {
      if (!line || typeof line !== 'object') throw err('validation', 'سطر سلة غير صحيح', 400);
      const kind = String(line.kind || '');
      const key = String(line.key == null ? '' : line.key).trim();
      if (!KINDS.includes(kind) || !key || key.length > 300) {
        throw err('validation', 'صنف غير صحيح في السلة', 400);
      }
      const qty = Number(line.qty);
      if (!Number.isInteger(qty) || qty < 1 || qty > MAX_QTY) {
        throw err('validation', `الكمية لازم تكون عددًا صحيحًا من 1 لـ${MAX_QTY}`, 400, { kind, key });
      }
      if (kind === 'device' && qty !== 1) {
        throw err('validation', 'الجهاز المستعمل قطعة واحدة — الكمية 1 فقط', 400, { kind, key });
      }
      const id = kind + '|' + key;
      const prev = merged.get(id);
      const totalQty = (prev ? prev.qty : 0) + qty;
      if (totalQty > MAX_QTY || (kind === 'device' && totalQty !== 1)) {
        throw err('validation', 'الكمية المجمّعة أكبر من المسموح', 400, { kind, key });
      }
      merged.set(id, { kind, key, qty: totalQty });
    }
    const lines = [...merged.values()];
    if (lines.length > MAX_LINES) throw err('validation', `السلة أكبر من الحد (${MAX_LINES} صنف)`, 400);
    return lines;
  }

  /** تحقق سلة ضد الكتالوج الحالي — أسعار وتوفر من الخادم، بلا كتابة. */
  validateCart(rawCart) {
    const s = this.gate();
    const lines = this.normalizeCart(rawCart);
    const published = new Map(this.allPublished(s).map((it) => [it.kind + '|' + it.key, it]));
    const out = [];
    const problems = [];
    let total = 0;
    for (const line of lines) {
      const found = published.get(line.kind + '|' + line.key);
      if (!found) {
        problems.push({ ...line, code: 'not_published', message: 'المنتج لم يعد منشورًا' });
        continue;
      }
      const pub = this.publicItem(found, s.company.hide_prices);
      if (!s.company.hide_prices && pub.price == null) {
        problems.push({ ...line, code: 'no_price', message: 'المنتج بلا سعر معروض — تواصل مع المحل' });
        continue;
      }
      if (line.qty > pub.available_qty) {
        problems.push({ ...line, code: 'insufficient_stock', available_qty: pub.available_qty,
          message: pub.available_qty <= 0 ? 'المنتج نفد' : `المتاح ${pub.available_qty} فقط` });
        continue;
      }
      const lineTotal = pub.price == null ? null : roundMoney(pub.price * line.qty, moneyDp(this.conn));
      if (lineTotal != null) total += lineTotal;
      out.push({ kind: line.kind, key: line.key, title: pub.title, qty: line.qty,
        unit_price: pub.price, line_total: lineTotal, available_qty: pub.available_qty,
        pending_qty: this.pendingQty(line.kind, line.key) });
    }
    return {
      ok: problems.length === 0,
      hide_prices: !!s.company.hide_prices,
      lines: out, problems,
      total: s.company.hide_prices ? null : roundMoney(total, moneyDp(this.conn)),
    };
  }

  maintain() {
    ensureTables(this.conn);
    const now = nowStamp();
    return this.conn.prepare(`UPDATE storefront_orders SET status='expired', status_reason='no_response', updated_at=?
      WHERE branch_id=? AND status='pending' AND expires_at<=?`).run(now, this.branch(), now).changes;
  }

  /**
   * checkout: {customer:{name,phone}, note?, cart:[{kind,key,qty}], idempotency_key}
   * يpersist طلبًا معلّقًا — لا خصم مخزون ولا فلوس؛ القبول يحجز.
   */
  checkout(p = {}) {
    const s = this.gate();
    ensureTables(this.conn);
    this.maintain();
    const name = clean(p.customer && p.customer.name, 60);
    const phone = normalizePhone(p.customer && p.customer.phone);
    if (!name || name.length < 2) throw err('validation', 'اكتب الاسم', 400);
    if (!phone) throw err('validation', 'رقم الموبايل غير صحيح', 400);
    const note = clean(p.note, 300);
    const idem = String(p.idempotency_key || '').trim();
    if (!/^[A-Za-z0-9_-]{8,80}$/.test(idem)) {
      throw err('validation', 'مفتاح عدم التكرار مطلوب (idempotency_key)', 400);
    }
    // idempotency قبل تحقق التوفر: إعادة الإرسال بعد نجاح أول يجب أن
    // ترجع نفس الطلب حتى لو طلبُه نفسه أنقص التوفر تحت كميته.
    const rawLines = this.normalizeCart(p.cart);
    const payloadHash = crypto.createHash('sha256')
      .update(JSON.stringify({ name, phone, note, lines: rawLines.map((l) => [l.kind, l.key, l.qty]) }))
      .digest('hex');
    const existing = this.conn.prepare('SELECT * FROM storefront_orders WHERE idempotency_key = ?').get(idem);
    if (existing) {
      if (existing.payload_hash !== payloadHash) {
        throw err('idempotency_conflict', 'نفس مفتاح الطلب بحمولة مختلفة', 409);
      }
      return { ok: true, duplicate: true, order: this.orderView(existing, true) };
    }
    const cart = this.validateCart(p.cart);
    if (!cart.ok) {
      throw err('cart_invalid', 'فيه أصناف في السلة لم تعد متاحة', 409, { problems: cart.problems });
    }
    const branch = this.branch();
    const perPhone = this.conn.prepare(`SELECT COUNT(*) n FROM storefront_orders
      WHERE branch_id=? AND status='pending' AND customer_phone=?`).get(branch, phone).n;
    if (perPhone >= MAX_PENDING_PER_PHONE) {
      throw err('too_many_pending', 'عندك طلبات معلّقة كتير — استنى رد المحل', 429);
    }
    const perBranch = this.conn.prepare(`SELECT COUNT(*) n FROM storefront_orders
      WHERE branch_id=? AND status='pending'`).get(branch).n;
    if (perBranch >= MAX_PENDING_BRANCH) {
      throw err('store_busy', 'المتجر مشغول حاليًا — جرّب بعد شوية', 429);
    }
    const id = crypto.randomUUID();
    let code = '';
    for (let i = 0; i < 10; i++) code += CODE_ALPHABET[crypto.randomInt(CODE_ALPHABET.length)];
    const now = nowStamp();
    const expires = stamp(_nowMs() + ORDER_TTL_HOURS * 3600000);
    withTransaction(this.conn, () => {
      // إعادة تحقق داخل المعاملة: طلب معلّق اتعمل بين التحقق والكتابة
      // لا يسرق آخر قطعة بصمت.
      for (const l of cart.lines) {
        const stolen = this.pendingQty(l.kind, l.key) - (l.pending_qty || 0);
        if (stolen > 0 && l.qty > l.available_qty - stolen) {
          throw err('insufficient_stock', 'الكمية لم تعد متاحة', 409);
        }
      }
      this.conn.prepare(`INSERT INTO storefront_orders
        (id, code, branch_id, customer_name, customer_phone, note, status, price_hidden,
         total, idempotency_key, payload_hash, created_at, expires_at, updated_at)
        VALUES (?,?,?,?,?,?,'pending',?,?,?,?,?,?,?)`)
        .run(id, code, branch, name, phone, note, s.company.hide_prices ? 1 : 0,
          cart.total, idem, payloadHash, now, expires, now);
      const ins = this.conn.prepare(`INSERT INTO storefront_order_items
        (order_id, kind, item_key, title, unit_price, qty, line_total) VALUES (?,?,?,?,?,?,?)`);
      for (const l of cart.lines) ins.run(id, l.kind, l.key, l.title, l.unit_price, l.qty, l.line_total);
    });
    const row = this.conn.prepare('SELECT * FROM storefront_orders WHERE id = ?').get(id);
    return { ok: true, duplicate: false, order: this.orderView(row, true) };
  }

  orderView(r, withItems) {
    const view = {
      id: r.id, code: r.code, status: r.status, status_reason: r.status_reason || null,
      total: r.total == null ? null : Number(r.total),
      price_hidden: r.price_hidden === 1,
      created_at: r.created_at, expires_at: r.expires_at,
      decision_note: r.decision_note || null,
      held_invoice_id: r.held_invoice_id == null ? null : Number(r.held_invoice_id),
    };
    if (withItems) {
      view.items = this.conn.prepare(`SELECT kind, item_key AS key, title, unit_price, qty, line_total
        FROM storefront_order_items WHERE order_id = ? ORDER BY kind, item_key`).all(r.id)
        .map((i) => ({ ...i, unit_price: i.unit_price == null ? null : Number(i.unit_price),
          line_total: i.line_total == null ? null : Number(i.line_total) }));
    }
    return view;
  }

  /** تتبّع عام بالكود — بلا اسم ولا رقم. */
  track(code) {
    this.gate();
    ensureTables(this.conn);
    this.maintain();
    const c = String(code || '').trim().toUpperCase();
    if (!/^[A-Z2-9]{10}$/.test(c)) throw err('validation', 'كود الطلب غير صحيح', 400);
    const r = this.conn.prepare('SELECT * FROM storefront_orders WHERE code = ? AND branch_id = ?')
      .get(c, this.branch());
    if (!r) throw err('not_found', 'الطلب غير موجود', 404);
    return { ok: true, order: this.orderView(r, true) };
  }

  // ── جانب التاجر ──
  listOrders(q = {}) {
    ensureTables(this.conn);
    this.maintain();
    const status = String(q.status || 'pending');
    if (!['pending', 'accepted', 'rejected', 'expired', 'all'].includes(status)) {
      throw err('validation', 'الحالة غير صحيحة', 400);
    }
    const pageSize = Math.min(100, Math.max(1, parseInt(q.page_size, 10) || 50));
    const page = Math.min(100000, Math.max(1, parseInt(q.page, 10) || 1));
    const where = ['branch_id = ?']; const args = [this.branch()];
    if (status !== 'all') { where.push('status = ?'); args.push(status); }
    const total = this.conn.prepare(`SELECT COUNT(*) n FROM storefront_orders WHERE ${where.join(' AND ')}`).get(...args).n;
    const rows = this.conn.prepare(`SELECT * FROM storefront_orders WHERE ${where.join(' AND ')}
      ORDER BY created_at ${status === 'pending' ? 'ASC' : 'DESC'} LIMIT ? OFFSET ?`)
      .all(...args, pageSize, (page - 1) * pageSize);
    return { ok: true, status, page, page_size: pageSize, total,
      items: rows.map((r) => ({ ...this.orderView(r, true),
        customer_name: r.customer_name, customer_phone: r.customer_phone, note: r.note || null })) };
  }

  loadOrder(id) {
    ensureTables(this.conn);
    this.maintain();
    const r = this.conn.prepare('SELECT * FROM storefront_orders WHERE id = ? AND branch_id = ?')
      .get(String(id || ''), this.branch());
    if (!r) throw err('not_found', 'الطلب غير موجود', 404);
    return r;
  }

  /** قبول: فاتورة معلّقة 24 ساعة بكل الأصناف (sku يختار أول قطعة متاحة). */
  accept(p = {}, session) {
    const r = this.loadOrder(p.id);
    if (r.status === 'accepted' && r.held_invoice_id) {
      return { ok: true, duplicate: true, order: this.orderView(r, true) };
    }
    if (r.status !== 'pending') {
      throw err('order_not_pending', r.status === 'expired' ? 'الطلب انتهى' : 'الطلب اتردّ عليه قبل كده', 409, { status: r.status });
    }
    const items = this.conn.prepare('SELECT * FROM storefront_order_items WHERE order_id = ?').all(r.id);
    const branch = this.branch();
    const lines = [];
    const usedDevices = new Set();
    for (const it of items) {
      if (it.kind === 'sku') {
        const devs = this.conn.prepare(`SELECT d.id FROM devices d
          WHERE elos_sku_key(d.type, d.model, d.storage, d.ram, d.condition) = ?
            AND d.status = 'in_stock' AND d.branch_id = ?
            AND LOWER(TRIM(COALESCE(d.condition,''))) = 'new' ORDER BY d.id`).all(it.item_key, branch);
        const free = devs.filter((d) => !usedDevices.has(d.id)
          && this.held().heldReservedQty('device', d.id) === 0);
        if (free.length < it.qty) throw err('insufficient_stock', `مفيش قطع كفاية من «${it.title}»`, 409);
        for (let i = 0; i < it.qty; i++) {
          usedDevices.add(free[i].id);
          lines.push({ kind: 'device', item_id: free[i].id, qty: 1,
            ...(it.unit_price != null ? { unit_price: Number(it.unit_price) } : {}) });
        }
      } else {
        const kind = it.kind === 'part' ? 'repair_part' : it.kind;
        lines.push({ kind, item_id: Number(it.item_key), qty: it.qty,
          ...(it.unit_price != null ? { unit_price: Number(it.unit_price) } : {}) });
      }
    }
    const card = this.held().createHeld({
      lines,
      customer: { name: r.customer_name, phone: r.customer_phone },
      notes: `طلب متجر ${r.code}${r.note ? ' — ' + r.note : ''}`,
      client_request_id: 'storefront:' + r.id,
    }, session);
    const now = nowStamp();
    withTransaction(this.conn, () => {
      const exp = stamp(_nowMs() + HOLD_MINUTES * 60000);
      this.conn.prepare(`UPDATE held_invoices SET expires_at = ?, sync_dirty = 1
        WHERE id = ? AND expires_at IS NULL AND status IN ('open','claimed')`).run(exp, card.id);
      const ch = this.conn.prepare(`UPDATE storefront_orders SET status='accepted', status_reason=NULL,
        held_invoice_id=?, decided_at=?, decided_by=?, decided_by_name=?, decision_note=?, updated_at=?
        WHERE id=? AND status='pending'`)
        .run(card.id, now, (session && session.userId) || null,
          (session && (session.displayName || session.username)) || null,
          clean(p.note, 200), now, r.id).changes;
      if (ch !== 1) throw err('order_not_pending', 'الطلب اتردّ عليه حالًا', 409);
    });
    return { ok: true, duplicate: !!card.duplicate,
      order: this.orderView(this.loadOrder(r.id), true), held: { id: card.id, number: card.number } };
  }

  reject(p = {}, session) {
    const r = this.loadOrder(p.id);
    if (r.status === 'rejected') return { ok: true, duplicate: true, order: this.orderView(r, true) };
    if (r.status !== 'pending') {
      throw err('order_not_pending', r.status === 'expired' ? 'الطلب انتهى خلاص' : 'الطلب اتقبل قبل كده', 409, { status: r.status });
    }
    const now = nowStamp();
    const ch = this.conn.prepare(`UPDATE storefront_orders SET status='rejected', decided_at=?,
      decided_by=?, decided_by_name=?, decision_note=?, updated_at=? WHERE id=? AND status='pending'`)
      .run(now, (session && session.userId) || null,
        (session && (session.displayName || session.username)) || null,
        clean(p.note, 200), now, r.id).changes;
    if (ch !== 1) throw err('order_not_pending', 'الطلب اتردّ عليه حالًا', 409);
    return { ok: true, duplicate: false, order: this.orderView(this.loadOrder(r.id), true) };
  }
}

module.exports = {
  StorefrontBackend, StorefrontError, ensureTables, normalizeAr, normalizePhone,
  MAX_LINES, MAX_QTY, _setClock,
};
