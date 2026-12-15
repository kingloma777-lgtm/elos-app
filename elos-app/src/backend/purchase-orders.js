'use strict';

/**
 * 📦 طلبات التوريد (صفحة النواقص) — `db/purchase-orders.js` حرفًا (Migration 199).
 *
 * المستخدم يجهّز «طلب توريد» لكل مورد من النواقص + أصناف بالإيد، والطلب
 * يُحفظ (رقم، مورد، بنود، حالة) ليرجع له ويُرسل تاني. الإرسال نفسه من الشاشة
 * (`buildPurchaseOrderHTML` → `elosSendWhatsApp`) ثم `purchase-orders-mark-sent`.
 * الجداول **محلية** (لا تزامن ولا سحابة) — `branch_id` بفرع الجهاز وكل
 * القراءات مقصورة عليه.
 */

const { roundMoney, moneyDp } = require('./money');
const { withTransaction } = require('./tx');
const { BackendError, CODES } = require('./errors');
const { lastCostSql, deviceLastCost } = require('./shortages');

const STATUSES = ['draft', 'sent', 'cancelled'];
const KINDS = ['accessory', 'repair_part', 'device', 'free'];
const MAX_ITEMS = 500;

class PoError extends BackendError {
  constructor(msg, status = 400) {
    const code = status === 404 ? CODES.NOT_FOUND
      : status === 409 ? CODES.CONFLICT
        : status === 403 ? CODES.FORBIDDEN
          : CODES.INVALID_INPUT;
    super(code, msg);
    this.name = 'PoError';
    this.status = status;
  }
}

/** تكلفة بند من الكتالوج (السيرفر بيحسبها بنفسه — مابيثقش في الواجهة). */
function catalogCost(db, kind, ref, branchId) {
  if (kind === 'accessory' || kind === 'repair_part') {
    const T = kind === 'accessory' ? 'accessories' : 'repair_parts';
    const q = lastCostSql(kind, 'x');
    const r = db.prepare(`SELECT x.id, ${q.cost} AS cost FROM ${T} x WHERE x.id = ? AND x.branch_id = ?`).get(Number(ref), Number(branchId));
    if (!r) return { found: false, cost: null };
    return { found: true, cost: r.cost == null ? null : Number(r.cost) };
  }
  if (kind === 'device') {
    const d = deviceLastCost(db, ref, branchId);
    return { found: true, cost: d ? d.cost : null };
  }
  return { found: true, cost: null };
}

// ───────────────────────────── القراءة ─────────────────────────────
function orderPrefix(branchId) {
  return Number(branchId) === 1 ? 'PO-' : `PO-B${String(branchId).padStart(2, '0')}-`;
}

function nextOrderNumber(db, branchId) {
  const prefix = orderPrefix(branchId);
  const r = db.prepare(`SELECT MAX(CAST(SUBSTR(order_number, ?) AS INTEGER)) AS n FROM purchase_orders
    WHERE branch_id = ? AND order_number LIKE ? AND order_number NOT LIKE 'PO-TMP-%'`).get(prefix.length + 1, Number(branchId), prefix + '%');
  return prefix + String((Number(r && r.n) || 0) + 1).padStart(6, '0');
}

function listOrders(db, { branchId, status, page, pageSize }) {
  const where = ['o.branch_id = @b'];
  const args = { b: Number(branchId) };
  if (status && STATUSES.includes(status)) { where.push('o.status = @st'); args.st = status; }
  const size = Math.min(200, Math.max(1, parseInt(pageSize, 10) || 50));
  const pg = Math.max(1, parseInt(page, 10) || 1);
  const total = db.prepare(`SELECT COUNT(*) n FROM purchase_orders o WHERE ${where.join(' AND ')}`).get(args).n;
  const data = db.prepare(`
    SELECT o.id, o.order_number, o.supplier_id, COALESCE(s.name, o.supplier_name) AS supplier_name,
           COALESCE(NULLIF(s.phone, ''), o.supplier_phone) AS supplier_phone, o.status, o.notes, o.show_prices,
           o.est_total, o.created_by, o.created_at, o.updated_at, o.sent_at, o.sent_count, o.last_send_channel,
           (SELECT COUNT(*) FROM purchase_order_items i WHERE i.order_id = o.id) AS items_count
    FROM purchase_orders o LEFT JOIN suppliers s ON s.id = o.supplier_id
    WHERE ${where.join(' AND ')}
    ORDER BY o.id DESC LIMIT @lim OFFSET @off`).all(Object.assign({}, args, { lim: size, off: (pg - 1) * size }));
  return { data, total, page: pg, pageSize: size };
}

function getOrder(db, id, branchId) {
  const order = db.prepare(`
    SELECT o.*, COALESCE(s.name, o.supplier_name) AS supplier_name, COALESCE(NULLIF(s.phone, ''), o.supplier_phone) AS supplier_phone
    FROM purchase_orders o LEFT JOIN suppliers s ON s.id = o.supplier_id
    WHERE o.id = ? AND o.branch_id = ?`).get(Number(id), Number(branchId));
  if (!order) return null;
  const items = db.prepare(`SELECT id, line_no, item_kind, item_ref, name, details, qty, last_cost, source, notes
    FROM purchase_order_items WHERE order_id = ? ORDER BY line_no, id`).all(order.id);
  return { order, items };
}

// ───────────────────────────── الحفظ ─────────────────────────────
function cleanStr(v, max) {
  const s = String(v == null ? '' : v).replace(/\s+/g, ' ').trim();
  return s ? s.slice(0, max) : '';
}

/**
 * orders: [{ id?, supplier_id|null, notes?, show_prices?, items:[{item_kind,item_ref?,name,details?,qty,notes?,source?}] }]
 * بيرجّع [{ id, order_number, supplier_id, items_count, est_total }]
 */
function saveOrders(db, orders, { branchId, username, userId }) {
  if (!Array.isArray(orders) || !orders.length) throw new PoError('مفيش طلبات للحفظ');
  if (orders.length > 50) throw new PoError('الحد الأقصى 50 طلب في المرة');
  const b = Number(branchId);
  const dp = moneyDp(db);
  const out = [];
  withTransaction(db, () => {
    for (const o of orders) {
      const items = Array.isArray(o && o.items) ? o.items : [];
      if (!items.length) throw new PoError('الطلب فاضي — ضيف صنف واحد على الأقل');
      if (items.length > MAX_ITEMS) throw new PoError(`الحد الأقصى ${MAX_ITEMS} صنف في الطلب`);
      let supplier = null;
      if (o.supplier_id !== undefined && o.supplier_id !== null && o.supplier_id !== '') {
        supplier = db.prepare('SELECT id, name, phone FROM suppliers WHERE id = ? AND branch_id = ? AND COALESCE(is_active, 1) = 1 AND deleted_at IS NULL').get(Number(o.supplier_id), b);
        if (!supplier) throw new PoError('المورد غير موجود');
      }
      const clean = items.map((it, i) => {
        const kind = String((it && it.item_kind) || 'free');
        if (!KINDS.includes(kind)) throw new PoError('نوع الصنف غير معروف');
        const name = cleanStr(it.name, 200);
        if (!name) throw new PoError('اسم الصنف مطلوب');
        const qty = Number(it.qty);
        if (!Number.isFinite(qty) || qty <= 0) throw new PoError('الكمية لازم تكون أكبر من صفر');
        if (qty > 1000000) throw new PoError('الكمية كبيرة جداً');
        const ref = kind === 'free' ? null : cleanStr(it.item_ref, 200);
        if (kind !== 'free' && !ref) throw new PoError('الصنف من غير مرجع');
        const cc = catalogCost(db, kind, ref, b);
        if (!cc.found) throw new PoError(`الصنف «${name}» مش موجود في الفرع`);
        return {
          kind, ref, name, details: cleanStr(it.details, 300) || null, qty, cost: cc.cost, notes: cleanStr(it.notes, 300) || null,
          source: it.source === 'shortage' ? 'shortage' : 'manual', line: i + 1,
        };
      });
      const est = clean.reduce((s, it) => s + (it.cost != null ? it.cost * it.qty : 0), 0);
      const hasCost = clean.some((it) => it.cost != null);
      const showPrices = o.show_prices === undefined ? 1 : (o.show_prices ? 1 : 0);
      const notes = cleanStr(o.notes, 1000) || null;
      let id;
      if (o.id) {
        const cur = db.prepare('SELECT id, status FROM purchase_orders WHERE id = ? AND branch_id = ?').get(Number(o.id), b);
        if (!cur) throw new PoError('الطلب غير موجود', 404);
        if (cur.status !== 'draft') throw new PoError('الطلب اتبعت — اعمل نسخة جديدة', 409);
        id = cur.id;
        db.prepare(`UPDATE purchase_orders SET supplier_id = ?, supplier_name = ?, supplier_phone = ?, notes = ?, show_prices = ?,
          est_total = ?, updated_at = datetime('now','localtime') WHERE id = ?`)
          .run(supplier ? supplier.id : null, supplier ? supplier.name : null, supplier ? (supplier.phone || null) : null, notes, showPrices,
            hasCost ? roundMoney(est, dp) : null, id);
        db.prepare('DELETE FROM purchase_order_items WHERE order_id = ?').run(id);
      } else {
        const tmp = `PO-TMP-${Date.now()}-${Math.random().toString(36).slice(2)}`;
        id = Number(db.prepare(`INSERT INTO purchase_orders (order_number, branch_id, supplier_id, supplier_name, supplier_phone, notes, show_prices, est_total, created_by, user_id)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
          .run(tmp, b, supplier ? supplier.id : null, supplier ? supplier.name : null, supplier ? (supplier.phone || null) : null, notes, showPrices,
            hasCost ? roundMoney(est, dp) : null, username || null, userId || null).lastInsertRowid);
        db.prepare('UPDATE purchase_orders SET order_number = ? WHERE id = ?').run(nextOrderNumber(db, b), id);
      }
      const ins = db.prepare(`INSERT INTO purchase_order_items (order_id, line_no, item_kind, item_ref, name, details, qty, last_cost, source, notes)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
      for (const it of clean) ins.run(id, it.line, it.kind, it.ref, it.name, it.details, it.qty, it.cost, it.source, it.notes);
      const row = db.prepare('SELECT id, order_number, supplier_id, est_total FROM purchase_orders WHERE id = ?').get(id);
      out.push(Object.assign(row, { items_count: clean.length }));
    }
  });
  return out;
}

function markSent(db, id, channel, branchId) {
  const cur = db.prepare('SELECT id, status FROM purchase_orders WHERE id = ? AND branch_id = ?').get(Number(id), Number(branchId));
  if (!cur) throw new PoError('الطلب غير موجود', 404);
  if (cur.status === 'cancelled') throw new PoError('الطلب ملغي', 409);
  const ch = channel === 'wa_me' ? 'wa_me' : 'service';
  db.prepare(`UPDATE purchase_orders SET status = 'sent', sent_at = datetime('now','localtime'), sent_count = sent_count + 1,
    last_send_channel = ?, updated_at = datetime('now','localtime') WHERE id = ?`).run(ch, cur.id);
  return getOrder(db, cur.id, branchId).order;
}

/** المسودة بتتمسح، والمبعوت بيتلغي (يفضل في السجل). */
function deleteOrder(db, id, branchId) {
  const cur = db.prepare('SELECT id, status FROM purchase_orders WHERE id = ? AND branch_id = ?').get(Number(id), Number(branchId));
  if (!cur) throw new PoError('الطلب غير موجود', 404);
  if (cur.status === 'draft') {
    db.prepare('DELETE FROM purchase_order_items WHERE order_id = ?').run(cur.id);
    db.prepare('DELETE FROM purchase_orders WHERE id = ?').run(cur.id);
    return { deleted: true, cancelled: false };
  }
  if (cur.status === 'sent') {
    db.prepare("UPDATE purchase_orders SET status = 'cancelled', updated_at = datetime('now','localtime') WHERE id = ?").run(cur.id);
  }
  return { deleted: false, cancelled: true };
}

/** last_cost/est_total تتشال للي مالوش يشوف التكلفة. */
function stripCosts(obj) {
  if (!obj) return obj;
  if (Array.isArray(obj)) return obj.map(stripCosts);
  const o = Object.assign({}, obj);
  if ('last_cost' in o) o.last_cost = null;
  if ('last_cost_at' in o) o.last_cost_at = null;
  if ('est_total' in o) o.est_total = null;
  return o;
}

module.exports = {
  STATUSES, KINDS, MAX_ITEMS, PoError,
  catalogCost, orderPrefix, nextOrderNumber,
  listOrders, getOrder, saveOrders, markSent, deleteOrder, stripCosts,
};
