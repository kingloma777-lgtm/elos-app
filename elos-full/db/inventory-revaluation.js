const { roundMoney, moneyEps } = require('./money');
// db/inventory-revaluation.js — «تغيير أسعار المخزون» في الموقف المالي
//
// طلب الموظفين (2026-11-01): المستخدم بينزّل تكلفة أجهزة/إكسسوار/قطع في
// المخزن (السوق نزل مثلاً)، فالمخزون في الموقف المالي — اللي محسوب بالتكلفة —
// بيقل ورأس المال بيقل من غير ما حد يعرف ليه. المطلوب بند يوضّح الخسارة أو
// الزيادة في رأس المال من تغيير الأسعار.
//
// قرارات أسامة:
//   · الفرق بيتحسب من **التكلفة** (مش سعر البيع) — هي اللي بيتقيّم بيها المخزون.
//   · البند في **الموقف بس**: مش داخل صافي الربح ولا توزيع الشركاء.
//   · تعديل فاتورة المشتريات **مش** تغيير سعر (تصحيح مع المورد) — مابيتسجّلش هنا،
//     ولا التوريد الجديد اللي بيعدّل متوسط التكلفة.
//
// ⚠️ البند **معلوماتي برّه مجموع الأصول**: المخزون نفسه اتقيّم بالتكلفة الجديدة
//    خلاص، فلو دخل المجموع الخسارة هتتحسب مرتين.
//
// الكمية: اللي في المخزن **وقت التغيير** وبنفس شروط الموقف (الجهاز in_stock،
// الإكسسوار النشط بكمية، القطعة بكمية، ومن غير مخزن الأصول الثابتة). الجهاز
// المتباع تغيير تكلفته بيأثر على ربح البيعة مش على المخزون، فمابيتسجّلش.

const NOT_FIXED = `(warehouse_id IS NULL OR warehouse_id NOT IN (SELECT id FROM warehouses WHERE type = 'fixed_assets'))`;

const ITEM_SQL = {
  device: `SELECT id, COALESCE(purchase_cost, 0) AS cost,
      CASE WHEN status = 'in_stock' AND ${NOT_FIXED} THEN 1 ELSE 0 END AS qty,
      TRIM(COALESCE(type, '') || ' ' || COALESCE(model, '') || COALESCE(' ' || storage, '')) AS name
    FROM devices WHERE id IN (__IDS__)`,
  accessory: `SELECT id, COALESCE(purchase_price, 0) AS cost,
      CASE WHEN is_active = 1 AND quantity > 0 AND ${NOT_FIXED} THEN quantity ELSE 0 END AS qty,
      name
    FROM accessories WHERE id IN (__IDS__)`,
  repair_part: `SELECT id, COALESCE(unit_cost, 0) AS cost,
      CASE WHEN qty > 0 AND ${NOT_FIXED} THEN qty ELSE 0 END AS qty,
      name
    FROM repair_parts WHERE id IN (__IDS__)`,
};

function snapshot(db, type, ids) {
  const list = (ids || []).map(Number).filter(n => Number.isInteger(n) && n > 0);
  if (!list.length || !ITEM_SQL[type]) return new Map();
  const sql = ITEM_SQL[type].replace('__IDS__', list.map(() => '?').join(','));
  return new Map(db.prepare(sql).all(...list).map(r => [r.id, r]));
}

/**
 * بيلف تعديل يدوي على تكلفة أصناف: لقطة قبل، التعديل، لقطة بعد، وكل صنف
 * تكلفته اتغيّرت وفيه منه في المخزن بيتسجّل فرقه. كله في transaction واحدة.
 * بيرجّع نتيجة fn زي ما هي.
 */
function trackCostChange(db, { type, ids, source, user }, fn) {
  return db.transaction(() => {
    const before = snapshot(db, type, ids);
    const out = fn();
    const after = snapshot(db, type, ids);
    const ins = db.prepare(`
      INSERT INTO inventory_cost_changes (item_type, item_id, item_name, old_cost, new_cost, qty, delta, source, created_by)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    for (const [id, b] of before) {
      const a = after.get(id);
      if (!a) continue;
      const oldCost = roundMoney(b.cost), newCost = roundMoney(a.cost);
      // الكمية = الأقل بين قبل وبعد: تغيير التكلفة على اللي كان في المخزن وفضل فيه بس.
      // جهاز اتغيّرت حالته مع التكلفة (متباع ← في المخزن أو العكس) أو كمية اتعدّلت
      // في نفس الطلب مايتحسبوش إعادة تقييم (مراجعة Fable 2026-11-01).
      const qty = Math.min(Number(b.qty) || 0, Number(a.qty) || 0);
      if (Math.abs(newCost - oldCost) < moneyEps() || qty <= 0) continue;
      ins.run(type, id, a.name || b.name || '', oldCost, newCost, qty,
        roundMoney((newCost - oldCost) * qty), source || 'edit', user || 'system');
    }
    return out;
  })();
}

/** ملخص الفترة للموقف المالي: الصافي + النقص + الزيادة + التفاصيل (الأحدث الأول) */
function summarize(db, { from, to, scopeSql, limit = 200 }) {
  const where = [`date(created_at) >= date(?)`, `date(created_at) <= date(?)`];
  if (scopeSql) where.push(scopeSql);
  const W = where.join(' AND ');
  const agg = db.prepare(`
    SELECT COUNT(*) AS n, COALESCE(SUM(delta), 0) AS net,
      COALESCE(SUM(CASE WHEN delta < 0 THEN delta ELSE 0 END), 0) AS decrease,
      COALESCE(SUM(CASE WHEN delta > 0 THEN delta ELSE 0 END), 0) AS increase
    FROM inventory_cost_changes WHERE ${W}
  `).get(from, to);
  const items = db.prepare(`
    SELECT id, item_type, item_id, item_name, old_cost, new_cost, qty, delta, source, created_by, created_at
    FROM inventory_cost_changes WHERE ${W} ORDER BY created_at DESC, id DESC LIMIT ${Number(limit) || 200}
  `).all(from, to);
  return {
    from, to, n: Number(agg.n) || 0,
    net: roundMoney(agg.net), decrease: roundMoney(agg.decrease), increase: roundMoney(agg.increase),
    items,
  };
}

module.exports = { trackCostChange, summarize, snapshot };

