'use strict';

/**
 * «تغيير أسعار المخزون» — منقول من `D:\elos-full\db\inventory-revaluation.js`.
 *
 * لماذا: التوريد بـ«آخر سعر» يغيّر تكلفة المخزون القديم كله — وهذا إعادة
 * تقييم للقديم لا توريد جديد. بلا تسجيله، ينقص المخزون في الموقف المالي
 * (المحسوب بالتكلفة) وينقص رأس المال من غير أن يعرف أحد السبب. الأصل يسجّل
 * الفرق في `inventory_cost_changes`، والجدول موجود عندنا في المخطط نفسه.
 *
 * فروق مقصودة عن الأصل — سطران فقط:
 *   ١. **لا معاملة داخلية.** الأصل يلفّ بـ`db.transaction` (better-sqlite3
 *      يفتح SAVEPOINT عند التداخل). `withTransaction` عندنا يفتح
 *      `BEGIN IMMEDIATE` ويرفض التداخل. فالدالة هنا **تفترض أن المستدعي
 *      داخل معاملة** — وكل مستدعيها كذلك (`DayBackend.purchaseStock` يعمل
 *      داخل `_tx`). من يناديها خارج معاملة يفتح واحدة بنفسه.
 *   ٢. `moneyEps()` عندهم تقرأ الإعداد في كل نداء؛ هنا `moneyEpsilon(dp)`
 *      تأخذ منازل العملة من المستدعي — نفس الرقم، بلا قراءة إعداد مخفية.
 *
 * قرارات الأصل التي نُقلت كما هي:
 *   · الفرق يُحسب من **التكلفة** لا من سعر البيع.
 *   · الكمية = الأقل بين قبل وبعد (اللي كان في المخزن وفضل فيه).
 *   · الصنف المتباع أو بكمية صفر لا يُسجَّل (تغيّر التكلفة أثره في الربح لا
 *     في المخزون).
 *   · مخزن الأصول الثابتة خارج الحساب (`warehouses.type = 'fixed_assets'`).
 */

const { roundMoney, moneyDp, moneyEpsilon } = require('./money');

/** مخزن الأصول الثابتة لا يُقيَّم كبضاعة — نفس تعبير الأصل. */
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

/** لقطة تكلفة+كمية قبل التعديل أو بعده. */
function snapshot(db, type, ids) {
  const list = (ids || []).map(Number).filter((n) => Number.isInteger(n) && n > 0);
  if (!list.length || !ITEM_SQL[type]) return new Map();
  const sql = ITEM_SQL[type].replace('__IDS__', list.map(() => '?').join(','));
  return new Map(db.prepare(sql).all(...list).map((r) => [r.id, r]));
}

/**
 * يلفّ تعديل تكلفة أصناف: لقطة قبل، التعديل، لقطة بعد، ثم صفّ لكل صنف
 * تغيّرت تكلفته وفيه كمية في المخزن. يعيد نتيجة `fn` كما هي.
 *
 * @param {object} db اتصال SQLite — **يجب** أن يكون المستدعي داخل معاملة
 */
function trackCostChange(db, { type, ids, source, user }, fn) {
  const before = snapshot(db, type, ids);
  const out = fn();
  const after = snapshot(db, type, ids);
  const dp = moneyDp(db);
  const eps = moneyEpsilon(dp);
  const ins = db.prepare(`
    INSERT INTO inventory_cost_changes (item_type, item_id, item_name, old_cost, new_cost, qty, delta, source, created_by)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  for (const [id, b] of before) {
    const a = after.get(id);
    if (!a) continue;
    const oldCost = roundMoney(b.cost, dp);
    const newCost = roundMoney(a.cost, dp);
    // الكمية = الأقل بين قبل وبعد: التغيّر يُحسب على اللي كان في المخزن وفضل فيه.
    const qty = Math.min(Number(b.qty) || 0, Number(a.qty) || 0);
    if (Math.abs(newCost - oldCost) < eps || qty <= 0) continue;
    ins.run(type, id, a.name || b.name || '', oldCost, newCost, qty,
      roundMoney((newCost - oldCost) * qty, dp), source || 'edit', user || 'system');
  }
  return out;
}

/**
 * ملخّص «تغيير أسعار المخزون» لفترة — db/inventory-revaluation.js:summarize.
 *
 * معلوماتي **جنب** الموقف المالي: الأثر خارج الأصول (المخزون قُيِّم بالجديد
 * أصلًا) وخارج الربح. فالأرقام هنا للإحاطة لا للترحيل.
 *
 * الفرق الوحيد عن الأصل: `roundMoney` هنا يأخذ منازل العملة صراحةً (عندهم
 * لها افتراضي) — نفس الرقم، بلا افتراض مخفي.
 */
function summarize(db, { from, to, scopeSql, limit = 200 } = {}) {
  const where = ['date(created_at) >= date(?)', 'date(created_at) <= date(?)'];
  if (scopeSql) where.push(scopeSql);
  const W = where.join(' AND ');
  const dp = moneyDp(db);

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
    from,
    to,
    n: Number(agg.n) || 0,
    net: roundMoney(agg.net, dp),
    decrease: roundMoney(agg.decrease, dp),
    increase: roundMoney(agg.increase, dp),
    items,
  };
}

module.exports = { trackCostChange, snapshot, summarize };
