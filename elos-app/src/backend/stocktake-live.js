'use strict';

/**
 * 📋 الجرد على الكمية الحية — لا على لقطة الفتح.
 *
 * المرجع: `D:\elos-full\db\stocktake-live.js` — نقل حرفي.
 *
 * 🔑 المشكلة التي شكّلت الملف: الجرد كان يأخذ لقطة من كميات الأصناف لحظة الفتح
 * (`system_quantity`) ولا يعود إليها. أي توريد أو بيع حصل والجرد مفتوح لم يظهر:
 * صنف وُرِّد عليه ٥ وهو ٧ ظلّ ظاهرًا ٧ والمخزن فيه ١٢. والأخطر: صنف بيع أثناء
 * العد ظهر «عجزًا» وسُجّل هالكًا رغم أن فلوسه في الدرج، والترحيل كتب
 * `quantity = counted` فمسح أي حركة بعد العد.
 *
 * القاعدة الآن (إكسسوارات + قطع غيار؛ الأجهزة وحدة بالحالة ولا تدخل هنا):
 *   • صنف لم يُعدّ بعد → «كمية السيستم» = الكمية الحية.
 *   • لحظة العد → «كمية السيستم» = الحية في تلك اللحظة (اللقطة الصحيحة).
 *   • الترحيل → الجديدة = الحية الآن + (المعدود − السيستم وقت العد)، فالفرق
 *     وحده هو ما يُطبَّق، وأي بيع/توريد بعد العد يبقى محسوبًا.
 */

const LIVE = Object.freeze({
  accessory: { table: 'accessories', qty: 'quantity', cost: 'purchase_price' },
  spare_part: { table: 'repair_parts', qty: 'qty', cost: 'unit_cost' },
});

/** الكمية والتكلفة الحية لصنف جرد، أو null لو النوع بلا كمية / الصنف مُحي. */
function liveOf(db, itemType, itemId) {
  const t = LIVE[itemType];
  if (!t) return null;
  const row = db.prepare(`SELECT ${t.qty} AS qty, ${t.cost} AS cost FROM ${t.table} WHERE id = ?`).get(itemId);
  if (!row) return null;
  return { qty: Number(row.qty) || 0, cost: Number(row.cost) || 0 };
}

/** يحدّث «كمية السيستم» والتكلفة للأصناف غير المعدودة وغير المرحّلة. */
function refreshUncounted(db, stocktakeId) {
  // تحديث العرض لا يكسر فتح الجرد أبدًا — أسوأ حالة يبقى القديم.
  try { return refreshUncountedUnsafe(db, stocktakeId); } catch (_e) { return 0; }
}

function refreshUncountedUnsafe(db, stocktakeId) {
  const st = db.prepare('SELECT status FROM stocktakes WHERE id = ?').get(stocktakeId);
  if (!st || st.status !== 'in_progress') return 0;
  let changed = 0;
  for (const [itemType, t] of Object.entries(LIVE)) {
    changed += db.prepare(`
      UPDATE stocktake_items
      SET system_quantity = (SELECT ${t.qty} FROM ${t.table} WHERE id = stocktake_items.item_id),
          unit_cost = COALESCE((SELECT ${t.cost} FROM ${t.table} WHERE id = stocktake_items.item_id), unit_cost)
      WHERE stocktake_id = ? AND item_type = ? AND counted_quantity IS NULL AND committed_at IS NULL
        AND EXISTS (SELECT 1 FROM ${t.table} WHERE id = stocktake_items.item_id)
        AND (system_quantity IS NOT (SELECT ${t.qty} FROM ${t.table} WHERE id = stocktake_items.item_id)
             OR unit_cost IS NOT (SELECT ${t.cost} FROM ${t.table} WHERE id = stocktake_items.item_id))
    `).run(stocktakeId, itemType).changes;
  }
  if (changed) recomputeStats(db, stocktakeId);
  return changed;
}

/** لقطة لحظة العد: «كمية السيستم» = الحية الآن. يعيد الكمية المسجّلة. */
function snapshotAtCount(db, item) {
  const live = liveOf(db, item.item_type, item.item_id);
  if (!live) return item.system_quantity;
  db.prepare('UPDATE stocktake_items SET system_quantity = ?, unit_cost = ? WHERE id = ?')
    .run(live.qty, live.cost, item.id);
  return live.qty;
}

/**
 * الترحيل: الفرق (المعدود − السيستم وقت العد) فوق الكمية الحية.
 * `before`/`after` هما ما يُكتب في الحركة والتسوية.
 */
function commitTarget(db, item) {
  const variance = item.counted_quantity - item.system_quantity;
  const live = liveOf(db, item.item_type, item.item_id);
  const before = live ? live.qty : item.system_quantity;
  return { variance, before, after: Math.max(0, before + variance) };
}

function recomputeStats(db, stocktakeId) {
  const s = db.prepare(`
    SELECT
      COUNT(CASE WHEN counted_quantity IS NOT NULL THEN 1 END) as counted_items,
      COUNT(CASE WHEN counted_quantity IS NOT NULL AND counted_quantity != system_quantity THEN 1 END) as variance_items,
      COALESCE(SUM(CASE WHEN counted_quantity IS NOT NULL THEN (counted_quantity - system_quantity) * unit_cost ELSE 0 END), 0) as total_variance_value
    FROM stocktake_items WHERE stocktake_id = ?
  `).get(stocktakeId);
  db.prepare('UPDATE stocktakes SET counted_items = ?, variance_items = ?, total_variance_value = ? WHERE id = ?')
    .run(s.counted_items, s.variance_items, s.total_variance_value, stocktakeId);
  return s;
}

// ── الصنف بأي كود عليه ──────────────────────────────────────────────
// الجرد يسجّل كودًا واحدًا للصنف لحظة الفتح (`barcode || short_code`)، فإكسسوار
// عليه باركود مصنع لم يكن يُلتقَط بكود ELOS الذي على الاستيكر — لا بالمسح ولا
// بالبحث — رغم أن بحث المخزن يجده بالاثنين.
const CODES = Object.freeze({
  accessory: { table: 'accessories', cols: ['barcode', 'short_code', 'sku'] },
  spare_part: { table: 'repair_parts', cols: ['barcode', 'sku'] },
  device: { table: 'devices', cols: ['imei1', 'imei2', 'short_code'] },
});

function codeCols(db, table, cols) {
  const have = new Set(db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name));
  return cols.filter((c) => have.has(c));
}

/** صفّ الجرد المطابق لكود: الكود المسجّل أولًا، وبعده أي كود حيّ على الصنف نفسه. */
function findItemByCode(db, stocktakeId, code) {
  const c = String(code || '').trim();
  if (!c) return null;
  const direct = db.prepare('SELECT * FROM stocktake_items WHERE stocktake_id = ? AND barcode = ?').get(stocktakeId, c);
  if (direct) return direct;
  for (const [itemType, t] of Object.entries(CODES)) {
    const cols = codeCols(db, t.table, t.cols);
    if (!cols.length) continue;
    const row = db.prepare(`
      SELECT si.* FROM stocktake_items si
      JOIN ${t.table} x ON x.id = si.item_id
      WHERE si.stocktake_id = ? AND si.item_type = ?
        AND (${cols.map((col) => `x.${col} = ?`).join(' OR ')})
      LIMIT 1
    `).get(stocktakeId, itemType, ...cols.map(() => c));
    if (row) return row;
  }
  return null;
}

/**
 * عدّ كود واحد في جرد (الديسكتوب بالباركود + دفعات الموبايل).
 *
 * قاعدة عدّ واحدة للمسارين: الصنف بأي كود عليه · المرحّل لا يُعدّ ثانيًا ·
 * أول عدّ = لقطة الكمية الحية · الكمية تتجمّع · `capDevices` (الموبايل فقط)
 * يجعل الجهاز وحدة واحدة.
 *
 * @returns {{outcome:string, item:object|null, counted_quantity?:number, system_quantity?:number}}
 */
function countByCode(db, stocktakeId, code, quantity, opts) {
  const o = opts || {};
  const item = findItemByCode(db, stocktakeId, code);
  if (!item) return { outcome: 'not_in_stocktake', item: null };
  if (item.committed_at) return { outcome: 'already_committed', item, counted_quantity: item.counted_quantity };

  let add = quantity;
  if (o.capDevices && item.item_type === 'device') {
    if (Number(item.counted_quantity) >= 1) {
      return { outcome: 'already_counted', item, counted_quantity: item.counted_quantity };
    }
    add = 1 - (Number(item.counted_quantity) || 0);
  }

  // 📸 أول مسح للصنف = لحظة العد → «كمية السيستم» الحية الآن.
  if (item.counted_quantity === null || item.counted_quantity === undefined) {
    item.system_quantity = snapshotAtCount(db, item);
  }

  const newQuantity = (item.counted_quantity || 0) + add;
  db.prepare(`
    UPDATE stocktake_items
    SET counted_quantity = ?,
        counted_at = datetime('now', 'localtime'),
        counted_by = ?
    WHERE id = ?
  `).run(newQuantity, o.countedBy, item.id);

  return {
    outcome: 'counted', item, counted_quantity: newQuantity, system_quantity: item.system_quantity,
  };
}

/** يضيف `alt_codes` (كل أكواد الصنف الحية غير المسجّل) لصفوف الجرد — لبحث الشاشة. */
function attachAltCodes(db, items) {
  const byType = {};
  for (const it of items) (byType[it.item_type] = byType[it.item_type] || []).push(it);
  for (const [itemType, list] of Object.entries(byType)) {
    const t = CODES[itemType];
    if (!t) continue;
    const cols = codeCols(db, t.table, t.cols);
    if (!cols.length) continue;
    const stmt = db.prepare(`SELECT ${cols.join(', ')} FROM ${t.table} WHERE id = ?`);
    for (const it of list) {
      const r = stmt.get(it.item_id);
      const codes = r
        ? cols.map((col) => r[col]).filter((v) => v !== null && v !== undefined
          && String(v).trim() && String(v) !== String(it.barcode || ''))
        : [];
      it.alt_codes = [...new Set(codes.map(String))].join(' ');
    }
  }
  return items;
}

module.exports = {
  liveOf, refreshUncounted, snapshotAtCount, commitTarget, recomputeStats,
  findItemByCode, countByCode, attachAltCodes,
};
