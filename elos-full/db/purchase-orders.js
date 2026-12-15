// db/purchase-orders.js — طلبات التوريد (صفحة النواقص)
//
// المستخدم بيجهّز «طلب توريد» لكل مورد (من النواقص + أصناف بالإيد)، والطلب بيتحفظ
// (رقم، مورد، بنود، حالة) عشان يرجعله ويبعته تاني. الإرسال نفسه من الشاشة:
// buildPurchaseOrderHTML → elosSendWhatsApp (نفس مسار فاتورة المشتريات للمورد)، وبعده
// purchase-orders-mark-sent. **تحويل الطلب لفاتورة توريد مش في المرحلة دي.**
//
// الجداول **محلية** (مش من جداول الفروع، ولا بتتزامن، ولا بتطلع السحابة): الطلب مستند
// داخلي للفرع. branch_id بيتكتب صراحةً بفرع الجهاز وكل القراءات مقصورة عليه.
'use strict';

const { roundMoney } = require('./money');

const STATUSES = ['draft', 'sent', 'cancelled'];
const KINDS = ['accessory', 'repair_part', 'device', 'free'];
const MAX_ITEMS = 500;

// ───────────────────────────── Migration 199 ─────────────────────────────
function ensurePurchaseOrderTables(db) {
  const before = new Set(db.prepare(`SELECT name FROM sqlite_master WHERE type='table' AND name IN ('purchase_orders','purchase_order_items')`).all().map(r => r.name));
  db.exec(`CREATE TABLE IF NOT EXISTS purchase_orders (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    order_number TEXT UNIQUE NOT NULL,
    branch_id INTEGER NOT NULL,
    supplier_id INTEGER,
    supplier_name TEXT,
    supplier_phone TEXT,
    status TEXT NOT NULL DEFAULT 'draft' CHECK(status IN ('draft','sent','cancelled')),
    notes TEXT,
    show_prices INTEGER NOT NULL DEFAULT 1,
    est_total REAL,
    created_by TEXT,
    user_id INTEGER,
    created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
    sent_at TEXT,
    sent_count INTEGER NOT NULL DEFAULT 0,
    last_send_channel TEXT
  )`);
  db.exec(`CREATE TABLE IF NOT EXISTS purchase_order_items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    order_id INTEGER NOT NULL REFERENCES purchase_orders(id) ON DELETE CASCADE,
    line_no INTEGER NOT NULL DEFAULT 0,
    item_kind TEXT NOT NULL CHECK(item_kind IN ('accessory','repair_part','device','free')),
    item_ref TEXT,
    name TEXT NOT NULL,
    details TEXT,
    qty REAL NOT NULL CHECK(qty > 0),
    last_cost REAL,
    source TEXT,
    notes TEXT
  )`);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_purchase_orders_branch_status ON purchase_orders(branch_id, status, created_at)`);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_purchase_order_items_order ON purchase_order_items(order_id)`);
  return ['purchase_orders', 'purchase_order_items'].filter(t => !before.has(t));
}

// ───────────────────────────── آخر مورد وآخر سعر شراء ─────────────────────────────
// الإكسسوار: آخر حركة type='purchase' (توريد سريع + سطور الفواتير) → احتياطي الصنف.
// قطع الغيار: آخر حركة type IN ('in','purchase') بكمية موجبة → احتياطي الصنف.
//   (حركة 'in' ممكن تكون قطعة راجعة من تذكرة ومالهاش مورد — فالمورد من آخر حركة
//    فيها supplier_id، والسعر من آخر حركة unit_cost > 0.)
// الأجهزة: آخر جهاز بنفس الصنف (elos_sku_key) في الفرع.
function lastCostSql(kind, A) {
  if (kind === 'accessory') {
    return {
      supplier: `COALESCE((SELECT m.supplier_id FROM accessory_movements m WHERE m.accessory_id = ${A}.id AND m.type = 'purchase' AND m.supplier_id IS NOT NULL ORDER BY m.created_at DESC, m.id DESC LIMIT 1), ${A}.supplier_id)`,
      supplierSource: `CASE WHEN EXISTS (SELECT 1 FROM accessory_movements m WHERE m.accessory_id = ${A}.id AND m.type = 'purchase' AND m.supplier_id IS NOT NULL) THEN 'last_purchase' WHEN ${A}.supplier_id IS NOT NULL THEN 'item' END`,
      cost: `COALESCE((SELECT COALESCE(NULLIF(m.unit_price, 0), m.total_price / NULLIF(ABS(m.quantity), 0)) FROM accessory_movements m WHERE m.accessory_id = ${A}.id AND m.type = 'purchase' AND (COALESCE(m.unit_price, 0) > 0 OR COALESCE(m.total_price, 0) > 0) ORDER BY m.created_at DESC, m.id DESC LIMIT 1), NULLIF(${A}.purchase_price, 0))`,
      costAt: `(SELECT m.created_at FROM accessory_movements m WHERE m.accessory_id = ${A}.id AND m.type = 'purchase' AND (COALESCE(m.unit_price, 0) > 0 OR COALESCE(m.total_price, 0) > 0) ORDER BY m.created_at DESC, m.id DESC LIMIT 1)`,
    };
  }
  if (kind === 'repair_part') {
    return {
      supplier: `COALESCE((SELECT m.supplier_id FROM repair_parts_movements m WHERE m.part_id = ${A}.id AND m.type IN ('in','purchase') AND m.qty > 0 AND m.supplier_id IS NOT NULL ORDER BY m.created_at DESC, m.id DESC LIMIT 1), ${A}.supplier_id)`,
      supplierSource: `CASE WHEN EXISTS (SELECT 1 FROM repair_parts_movements m WHERE m.part_id = ${A}.id AND m.type IN ('in','purchase') AND m.qty > 0 AND m.supplier_id IS NOT NULL) THEN 'last_purchase' WHEN ${A}.supplier_id IS NOT NULL THEN 'item' END`,
      cost: `COALESCE((SELECT m.unit_cost FROM repair_parts_movements m WHERE m.part_id = ${A}.id AND m.type IN ('in','purchase') AND m.qty > 0 AND COALESCE(m.unit_cost, 0) > 0 ORDER BY m.created_at DESC, m.id DESC LIMIT 1), NULLIF(${A}.unit_cost, 0))`,
      costAt: `(SELECT m.created_at FROM repair_parts_movements m WHERE m.part_id = ${A}.id AND m.type IN ('in','purchase') AND m.qty > 0 AND COALESCE(m.unit_cost, 0) > 0 ORDER BY m.created_at DESC, m.id DESC LIMIT 1)`,
    };
  }
  throw new Error('kind غير معروف: ' + kind);
}

/** آخر جهاز بنفس الصنف في الفرع: { supplier_id, cost, cost_at } */
function deviceLastCost(db, skuKey, branchId) {
  const r = db.prepare(`
    SELECT supplier_id, NULLIF(purchase_cost, 0) AS cost, created_at
    FROM devices WHERE branch_id = ? AND elos_sku_key(type, model, storage, ram, condition) = ?
    ORDER BY created_at DESC, id DESC LIMIT 1`).get(Number(branchId), String(skuKey));
  return r ? { supplier_id: r.supplier_id || null, cost: r.cost == null ? null : Number(r.cost), cost_at: r.created_at } : null;
}

/** تكلفة بند من الكتالوج (السيرفر بيحسبها بنفسه — مابيثقش في الواجهة) */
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
// رقم مسلسل لكل فرع — مش الـid: الفروع بتاخد ids من نطاق 10¹² فكان هيطلع PO-B02-2000000000001.
// الفرع 1 من غير رمز زي باقي أرقام البرنامج: PO-000001 · الفرع 2: PO-B02-000001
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
class PoError extends Error { constructor(msg, status) { super(msg); this.status = status || 400; } }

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
  const out = [];
  const tx = db.transaction(() => {
    for (const o of orders) {
      const items = Array.isArray(o && o.items) ? o.items : [];
      if (!items.length) throw new PoError('الطلب فاضي — ضيف صنف واحد على الأقل');
      if (items.length > MAX_ITEMS) throw new PoError(`الحد الأقصى ${MAX_ITEMS} صنف في الطلب`);
      let supplier = null;
      if (o.supplier_id !== undefined && o.supplier_id !== null && o.supplier_id !== '') {
        supplier = db.prepare(`SELECT id, name, phone FROM suppliers WHERE id = ? AND branch_id = ? AND COALESCE(is_active, 1) = 1 AND deleted_at IS NULL`).get(Number(o.supplier_id), b);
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
        return { kind, ref, name, details: cleanStr(it.details, 300) || null, qty, cost: cc.cost, notes: cleanStr(it.notes, 300) || null,
          source: it.source === 'shortage' ? 'shortage' : 'manual', line: i + 1 };
      });
      const est = clean.reduce((s, it) => s + (it.cost != null ? it.cost * it.qty : 0), 0);
      const hasCost = clean.some(it => it.cost != null);
      const showPrices = o.show_prices === undefined ? 1 : (o.show_prices ? 1 : 0);
      const notes = cleanStr(o.notes, 1000) || null;
      let id;
      if (o.id) {
        const cur = db.prepare(`SELECT id, status FROM purchase_orders WHERE id = ? AND branch_id = ?`).get(Number(o.id), b);
        if (!cur) throw new PoError('الطلب غير موجود', 404);
        if (cur.status !== 'draft') throw new PoError('الطلب اتبعت — اعمل نسخة جديدة', 409);
        id = cur.id;
        db.prepare(`UPDATE purchase_orders SET supplier_id = ?, supplier_name = ?, supplier_phone = ?, notes = ?, show_prices = ?,
          est_total = ?, updated_at = datetime('now','localtime') WHERE id = ?`)
          .run(supplier ? supplier.id : null, supplier ? supplier.name : null, supplier ? (supplier.phone || null) : null, notes, showPrices,
            hasCost ? roundMoney(est) : null, id);
        db.prepare(`DELETE FROM purchase_order_items WHERE order_id = ?`).run(id);
      } else {
        const tmp = `PO-TMP-${Date.now()}-${Math.random().toString(36).slice(2)}`;
        id = db.prepare(`INSERT INTO purchase_orders (order_number, branch_id, supplier_id, supplier_name, supplier_phone, notes, show_prices, est_total, created_by, user_id)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
          .run(tmp, b, supplier ? supplier.id : null, supplier ? supplier.name : null, supplier ? (supplier.phone || null) : null, notes, showPrices,
            hasCost ? roundMoney(est) : null, username || null, userId || null).lastInsertRowid;
        db.prepare(`UPDATE purchase_orders SET order_number = ? WHERE id = ?`).run(nextOrderNumber(db, b), id);
      }
      const ins = db.prepare(`INSERT INTO purchase_order_items (order_id, line_no, item_kind, item_ref, name, details, qty, last_cost, source, notes)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
      for (const it of clean) ins.run(id, it.line, it.kind, it.ref, it.name, it.details, it.qty, it.cost, it.source, it.notes);
      const row = db.prepare(`SELECT id, order_number, supplier_id, est_total FROM purchase_orders WHERE id = ?`).get(id);
      out.push(Object.assign(row, { items_count: clean.length }));
    }
  });
  tx();
  return out;
}

function markSent(db, id, channel, branchId) {
  const cur = db.prepare(`SELECT id, status FROM purchase_orders WHERE id = ? AND branch_id = ?`).get(Number(id), Number(branchId));
  if (!cur) throw new PoError('الطلب غير موجود', 404);
  if (cur.status === 'cancelled') throw new PoError('الطلب ملغي', 409);
  const ch = channel === 'wa_me' ? 'wa_me' : 'service';
  db.prepare(`UPDATE purchase_orders SET status = 'sent', sent_at = datetime('now','localtime'), sent_count = sent_count + 1,
    last_send_channel = ?, updated_at = datetime('now','localtime') WHERE id = ?`).run(ch, cur.id);
  return getOrder(db, cur.id, branchId).order;
}

/** المسودة بتتمسح، والمبعوت بيتلغي (يفضل في السجل) */
function deleteOrder(db, id, branchId) {
  const cur = db.prepare(`SELECT id, status FROM purchase_orders WHERE id = ? AND branch_id = ?`).get(Number(id), Number(branchId));
  if (!cur) throw new PoError('الطلب غير موجود', 404);
  if (cur.status === 'draft') {
    db.prepare(`DELETE FROM purchase_order_items WHERE order_id = ?`).run(cur.id);
    db.prepare(`DELETE FROM purchase_orders WHERE id = ?`).run(cur.id);
    return { deleted: true, cancelled: false };
  }
  if (cur.status === 'sent') {
    db.prepare(`UPDATE purchase_orders SET status = 'cancelled', updated_at = datetime('now','localtime') WHERE id = ?`).run(cur.id);
  }
  return { deleted: false, cancelled: true };
}

/** last_cost/est_total بتتشال للي مالوش يشوف التكلفة (قرار أسامة: purchases read) */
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
  ensurePurchaseOrderTables, lastCostSql, deviceLastCost, catalogCost, orderPrefix, nextOrderNumber,
  listOrders, getOrder, saveOrders, markSent, deleteOrder, stripCosts,
};

