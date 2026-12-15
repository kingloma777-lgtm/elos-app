// db/stocktake-live.js — الجرد على الكمية الحية مش على لقطة الفتح
//
// 🔑 المشكلة (2026-10-03، عميل «رامي فون»): الجرد كان بياخد لقطة من كميات
//    الأصناف لحظة الفتح (`system_quantity`) وماكانش بيبصلها تاني. أي توريد أو
//    بيع حصل والجرد مفتوح ماكانش بيظهر: صنف اتورّد عليه 5 وهو 7 فضل ظاهر 7 في
//    الجرد والمخزن فيه 12. والأخطر: صنف اتباع منه أثناء العد كان بيطلع «عجز»
//    وبيتسجّل هالك رغم إنه اتباع وفلوسه في الدرج، والترحيل كان بيكتب
//    `quantity = counted` فيمسح أي حركة حصلت بعد العد.
//
// القاعدة دلوقتي (إكسسوارات + قطع غيار؛ الأجهزة وحدة بالحالة ومش داخلة هنا):
//   • صنف لسه ما اتعدّش → «كمية السيستم» = الكمية الحية (بتتحدّث كل ما الجرد يتفتح).
//   • لحظة العد → «كمية السيستم» = الكمية الحية في اللحظة دي (اللقطة الصح).
//   • الترحيل → الكمية الجديدة = الحية الآن + (المعدود − السيستم وقت العد)،
//     فالفرق بس هو اللي بيتطبق وأي بيع/توريد بعد العد بيفضل محسوب.

const LIVE = {
  accessory:  { table: 'accessories',  qty: 'quantity', cost: 'purchase_price' },
  spare_part: { table: 'repair_parts', qty: 'qty',      cost: 'unit_cost' },
};

/** الكمية والتكلفة الحية لصنف جرد، أو null لو النوع مش بالكمية / الصنف اتمسح */
function liveOf(db, itemType, itemId) {
  const t = LIVE[itemType];
  if (!t) return null;
  const row = db.prepare(`SELECT ${t.qty} AS qty, ${t.cost} AS cost FROM ${t.table} WHERE id = ?`).get(itemId);
  if (!row) return null;
  return { qty: Number(row.qty) || 0, cost: Number(row.cost) || 0 };
}

/** يحدّث «كمية السيستم» والتكلفة للأصناف اللي لسه ما اتعدّتش ولا اترحّلت. بيرجّع عدد الصفوف اللي اتغيّرت. */
function refreshUncounted(db, stocktakeId) {
  // تحديث العرض مايكسرش فتح الجرد أبداً (حارس ملكية الفرع مثلاً) — أسوأ حالة يفضل القديم
  try { return refreshUncountedUnsafe(db, stocktakeId); }
  catch (e) { console.warn('[STOCKTAKE] live refresh skipped:', e.message); return 0; }
}

function refreshUncountedUnsafe(db, stocktakeId) {
  // الجرد المكتمل/الملغي سجل تاريخي — مايتلمسش
  const st = db.prepare(`SELECT status FROM stocktakes WHERE id = ?`).get(stocktakeId);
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

/** لقطة لحظة العد: «كمية السيستم» = الحية دلوقتي. بيرجّع الكمية اللي اتسجّلت. */
function snapshotAtCount(db, item) {
  const live = liveOf(db, item.item_type, item.item_id);
  if (!live) return item.system_quantity;
  db.prepare(`UPDATE stocktake_items SET system_quantity = ?, unit_cost = ? WHERE id = ?`)
    .run(live.qty, live.cost, item.id);
  return live.qty;
}

/**
 * الترحيل: الفرق (المعدود − السيستم وقت العد) فوق الكمية الحية.
 * بيرجّع { variance, before, after } — before/after هما اللي يتكتبوا في الحركة والتسوية.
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
  db.prepare(`UPDATE stocktakes SET counted_items = ?, variance_items = ?, total_variance_value = ? WHERE id = ?`)
    .run(s.counted_items, s.variance_items, s.total_variance_value, stocktakeId);
  return s;
}

// ── الصنف بأي كود عليه ─────────────────────────────────────────────
// 🔑 (2026-10-11، رامي فون): الجرد بيسجّل كود واحد بس للصنف لحظة الفتح
//    (`barcode || short_code`)، فإكسسوار عليه باركود مصنع (8620250901012)
//    ماكانش بيتلاقي بكود ELOS اللي على الاستيكر (500303) — لا بالمسح ولا
//    بالبحث — رغم إن بحث المخزن بيلاقيه بالاتنين.
const CODES = {
  accessory:  { table: 'accessories',  cols: ['barcode', 'short_code', 'sku'] },
  spare_part: { table: 'repair_parts', cols: ['barcode', 'sku'] },
  device:     { table: 'devices',      cols: ['imei1', 'imei2', 'short_code'] },
};

function codeCols(db, table, cols) {
  const have = new Set(db.prepare(`PRAGMA table_info(${table})`).all().map(c => c.name));
  return cols.filter(c => have.has(c));
}

/** صف الجرد المطابق لكود: الكود المسجّل الأول، وبعده أي كود حي على الصنف نفسه */
function findItemByCode(db, stocktakeId, code) {
  const c = String(code || '').trim();
  if (!c) return null;
  const direct = db.prepare(`SELECT * FROM stocktake_items WHERE stocktake_id = ? AND barcode = ?`).get(stocktakeId, c);
  if (direct) return direct;
  for (const [itemType, t] of Object.entries(CODES)) {
    const cols = codeCols(db, t.table, t.cols);
    if (!cols.length) continue;
    const row = db.prepare(`
      SELECT si.* FROM stocktake_items si
      JOIN ${t.table} x ON x.id = si.item_id
      WHERE si.stocktake_id = ? AND si.item_type = ?
        AND (${cols.map(col => `x.${col} = ?`).join(' OR ')})
      LIMIT 1
    `).get(stocktakeId, itemType, ...cols.map(() => c));
    if (row) return row;
  }
  return null;
}

// ── عدّ كود واحد في جرد (الديسكتوب بالباركود + دفعات الموبايل) ──────────
// 🔑 قاعدة عدّ واحدة للمسارين (SPEC-mobile-update-Z-stocktake.md §3.1): الراوت
//    `POST stocktakes/:id/count` ودفعة الموبايل (`stocktake_count_batch`) بيعدّوا
//    بنفس الدالة. حالة الجرد نفسه (مكتمل/ملغي/فرع) مسؤولية المنادي.
//    • الصنف بأي كود عليه (findItemByCode).
//    • المترحّل مايتعدّش تاني أبداً.
//    • أول عدّ = لقطة الكمية الحية (snapshotAtCount).
//    • الكمية بتتجمع فوق المعدود؛ counted_at/counted_by بيتختموا.
//    • `capDevices` (الموبايل بس): الجهاز وحدة واحدة — لو اتعدّ قبل كده (≥ 1)
//      مابيزيدش ويرجع `already_counted`، وأول عدّ ليه = 1 مهما كانت الكمية.
//      الديسكتوب من غير سقف (سلوكه القديم: مسحتين = 2).
// بترجّع { outcome, item, counted_quantity?, system_quantity? }:
//   'not_in_stocktake' (item = null) | 'already_committed' | 'already_counted' | 'counted'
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

  // 📸 أول مسح للصنف = لحظة العد → «كمية السيستم» الحية دلوقتي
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

  return { outcome: 'counted', item, counted_quantity: newQuantity, system_quantity: item.system_quantity };
}

/** بيضيف `alt_codes` (كل أكواد الصنف الحية غير المسجّل) لصفوف الجرد — للبحث في الشاشة */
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
      const codes = r ? cols.map(col => r[col]).filter(v => v !== null && v !== undefined && String(v).trim() && String(v) !== String(it.barcode || '')) : [];
      it.alt_codes = [...new Set(codes.map(String))].join(' ');
    }
  }
  return items;
}

module.exports = { liveOf, refreshUncounted, snapshotAtCount, commitTarget, recomputeStats, findItemByCode, countByCode, attachAltCodes };

