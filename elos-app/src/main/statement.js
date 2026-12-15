'use strict';

/**
 * بيان الأرباح — نقلٌ لِـ `computeProfitStatement` عندهم.
 *
 * **أين يعيش عندهم.** الموجز سمّى `db/statement.js`، وهذا الملف غير موجود في
 * شجرتهم (`ls db/` لا يحويه). الكود الحقيقي في مكانين:
 *
 *   · `db.js:2200-2295` — `computeProfitStatement(from, to, url)`، وهو الدالة
 *     التي تناديها `dashboard-kpis` (`db.js:17876`).
 *   · `db/stats.js:38-160` — `EXPR` و`statsSelect` و`finalize`: شظايا الـSQL
 *     التي تعرّف «إيراد» و«تكلفة» و«صافي» لكل نوع بيع، و
 *     `db/stats.js:196-360` — `SAFE` و`safeExpenseWhere` و`profitExpenseWhere`
 *     و`ownerWithdrawalWhere` التي تعرّف «مصروف تشغيلي».
 *
 * لذلك «نقل الموديول» هنا = نقل هذين الموضعين، وقد نُقلا.
 *
 * **لماذا كل شيء في SQL.** قاعدة المشروع: لا حساب على المال في كودنا.
 * `finalize()` عندهم يطرح `revenue - cost` في JS، و`computeProfitStatement`
 * يجمع الفئات في JS. هنا كل طرح وجمع ومتوسط ونسبة داخل الـSELECT الواحد:
 * الكود يستلم صفًّا جاهزًا وينقل أرقامه إلى الكائن بلا عملية واحدة.
 *
 * **ما لم يُنقل، مسمًّى:** `stats.EXPR.purchases` (يخصّ صفحة المشتريات، لا
 * البيان) و`groupedStatsSelect` (تفكيك لا يطلبه البيان) و`mergeStats`.
 * `repair_parts_ticket` في `EXPR` لا يدخل البيان عندهم أيضًا (تكلفة قطع
 * التذاكر تُقرأ من `repair_ticket_parts` مباشرةً) — لم يُنقل.
 */

// ══════════════════════════════════════════════════════════════════
// «مصروف» و«مسحوبات المالك» — منقولة حرفًا من `db/stats.js:196-250`
// ══════════════════════════════════════════════════════════════════

/** مفاتيح «مصروف» — تُطابق `sub_type` أو `category`، كما يخزّنونها. */
const EXPENSE_KEYS = [
  'operating_expense', 'owner_withdrawal', 'salary', 'advance',
  'repair_shift_expense', 'repair_tech_commission', 'repair_shift_salary',
  'مصروفات تشغيلية', 'سحب شخصي', 'مسحوبات المالك', 'رواتب', 'سلف',
  'أكل ومشروبات', 'مواصلات', 'مصروف يومي', 'كهرباء', 'كهرباء ومياه',
  'مياه', 'غاز', 'إنترنت', 'إيجار', 'صيانة', 'تسويق', 'ضرائب', 'نقل',
  'أدوات مكتبية', 'مستلزمات', 'أخرى',
];

/** مفاتيح «مسحوبات المالك» — فلوس خرجت، لكنها ليست مصروف فترة. */
const OWNER_WITHDRAWAL_KEYS = ['owner_withdrawal', 'سحب شخصي', 'مسحوبات المالك'];

const quoteList = (arr) => arr.map((v) => "'" + String(v).replace(/'/g, "''") + "'").join(',');

const EXPENSE_IN = quoteList(EXPENSE_KEYS);
const OWNER_IN = quoteList(OWNER_WITHDRAWAL_KEYS);

/** `safeExpenseWhere` — نفس الشرط، بنفس استثناء فئات المستخدم. */
const safeExpenseWhere = (a) => `(${a}.type IN ('expense','withdrawal')
  AND (
    TRIM(COALESCE(${a}.sub_type, ${a}.category, '')) IN (${EXPENSE_IN})
    OR EXISTS (SELECT 1 FROM expense_categories ec WHERE ec.name = TRIM(COALESCE(${a}.category, '')))
  ))`;

/** `ownerWithdrawalWhere` — نفس الشرط. */
const ownerWithdrawalWhere = (a) => `(COALESCE(${a}.sub_type, '') = 'owner_withdrawal'
  OR TRIM(COALESCE(${a}.category, '')) IN (${OWNER_IN})
  OR TRIM(COALESCE(${a}.category, '')) LIKE 'سحب شخصي%'
  OR EXISTS (SELECT 1 FROM expense_categories ec
             WHERE ec.name = TRIM(COALESCE(${a}.category, '')) AND ec.kind = 'owner_withdrawal'))`;

/** `profitExpenseWhere` — مصروف، ليس سحبًا شخصيًا، وليس رأسماليًا. */
const profitExpenseWhere = (a) => `(${safeExpenseWhere(a)}
  AND NOT ${ownerWithdrawalWhere(a)}
  AND COALESCE(${a}.sub_type, '') <> 'capital_expense')`;

// ══════════════════════════════════════════════════════════════════
// شظايا `statsSelect` الثلاثة التي يحتاجها البيان (db/stats.js:38-120)
// ══════════════════════════════════════════════════════════════════

/**
 * `partialNet` — صافي الصف: صفر للمرتجع كاملًا، وإلا نسبة الكمية غير المرتجعة.
 * تُنقل كما هي حرفًا بحرف: أي تغيير في `MIN/MAX` هنا يغيّر كل رقم في الشاشة.
 */
const partialNet = (alias, qtyCol, returnedCol) =>
  `CASE WHEN ${alias}.status = 'returned' THEN 0.0
        ELSE 1.0 - MIN(1.0, COALESCE(${alias}.${returnedCol}, 0) * 1.0
                   / MAX(ABS(COALESCE(${alias}.${qtyCol}, 0)), 1)) END`;

/** أعمدة (count, qty, revenue, cost) لنوع بيع — نفس `statsSelect` بلا `fee` منفصل. */
function saleAgg(kind) {
  const e = {
    devices: {
      net: `CASE WHEN s.status = 'returned' THEN 0.0 ELSE 1.0 END`,
      revenue: `(COALESCE(s.sell_price, 0) - COALESCE(s.discount, 0) + COALESCE(s.extra_fees, 0) - COALESCE(s.vat_amount, 0))`,
      cost: `COALESCE(s.cost_at_sale, d.purchase_cost, 0)`,
      qty: `1.0`,
      fee: `COALESCE(s.return_fee, 0)`,
    },
    accessories: {
      net: partialNet('am', 'quantity', 'returned_quantity'),
      revenue: `(ABS(COALESCE(am.total_price, 0)) - COALESCE(am.vat_amount, 0))`,
      cost: `(COALESCE(am.cost_at_sale, a.purchase_price, 0) * ABS(COALESCE(am.quantity, 0)))`,
      qty: `ABS(COALESCE(am.quantity, 0))`,
      fee: `COALESCE(am.return_fee, 0)`,
    },
    repair_parts_pos: {
      net: partialNet('rps', 'quantity', 'returned_quantity'),
      revenue: `(COALESCE(rps.total_price, 0) - COALESCE(rps.vat_amount, 0))`,
      cost: `(COALESCE(rps.cost_price, rp.unit_cost, 0) * ABS(COALESCE(rps.quantity, 0)))`,
      qty: `ABS(COALESCE(rps.quantity, 0))`,
      fee: `COALESCE(rps.return_fee, 0)`,
    },
  }[kind];

  return `
    COUNT(CASE WHEN ${e.net} > 0 THEN 1 END) AS count,
    COALESCE(SUM((${e.net}) * (${e.revenue}) + (${e.fee})), 0) AS revenue,
    COALESCE(SUM((${e.net}) * (${e.cost})), 0) AS cost`;
}

// ══════════════════════════════════════════════════════════════════
// `statsSelect` — db/stats.js:38-160. الشظية الواحدة التي تُلخّص أي نوع بيع.
// `saleAgg` أعلاه مجموعة فرعية منها (البيان لا يحتاج qty/returned)، وهذه
// للمرحلة 15: تقارير المبيعات وقطع الغيار تحتاج الأعمدة السبعة كلها.
// ══════════════════════════════════════════════════════════════════

/** `EXPR` — نفس تعبيراتهم حرفًا (db/stats.js:44-120). */
const EXPR = {
  devices: {
    net: `CASE WHEN s.status = 'returned' THEN 0.0 ELSE 1.0 END`,
    revenue: `(COALESCE(s.sell_price, 0) - COALESCE(s.discount, 0) + COALESCE(s.extra_fees, 0) - COALESCE(s.vat_amount, 0))`,
    cost: `COALESCE(s.cost_at_sale, d.purchase_cost, 0)`,
    qty: `1.0`,
    fee: `COALESCE(s.return_fee, 0)`,
  },
  accessories: {
    net: partialNet('am', 'quantity', 'returned_quantity'),
    revenue: `(ABS(COALESCE(am.total_price, 0)) - COALESCE(am.vat_amount, 0))`,
    cost: `(COALESCE(am.cost_at_sale, a.purchase_price, 0) * ABS(COALESCE(am.quantity, 0)))`,
    qty: `ABS(COALESCE(am.quantity, 0))`,
    fee: `COALESCE(am.return_fee, 0)`,
  },
  repair_parts_pos: {
    net: partialNet('rps', 'quantity', 'returned_quantity'),
    revenue: `(COALESCE(rps.total_price, 0) - COALESCE(rps.vat_amount, 0))`,
    cost: `(COALESCE(rps.cost_price, rp.unit_cost, 0) * ABS(COALESCE(rps.quantity, 0)))`,
    qty: `ABS(COALESCE(rps.quantity, 0))`,
    fee: `COALESCE(rps.return_fee, 0)`,
  },
  // مشتريات الأجهزة — db/stats.js EXPR.purchases (Batch18 dashboard-kpis)
  purchases: {
    net: `CASE WHEN pr.id IS NOT NULL OR d.status = 'returned' THEN 0.0 ELSE 1.0 END`,
    revenue: `COALESCE(p.total_cost, 0)`,
    cost: `0`,
    qty: `CASE WHEN p.device_id IS NOT NULL THEN 1.0 ELSE 0.0 END`,
    fee: `0`,
  },
  // قطع الغيار المصروفة في تذكرة — لا مرتجع جزئي هنا.
  repair_parts_ticket: {
    net: `1.0`,
    revenue: `COALESCE(rii.line_total, 0)`,
    cost: `(COALESCE(rpm.unit_cost, rp.unit_cost, 0) * ABS(COALESCE(rii.qty, 0)))`,
    qty: `ABS(COALESCE(rii.qty, 0))`,
    fee: `0`,
  },
};

/**
 * نفس `statsSelect` عندهم، **والربح والمتوسط في SQL**.
 * `finalize()` عندهم يطرح ويقسم في JS؛ هنا عمودان إضافيان:
 *   profit = Σ(net×revenue + fee) − Σ(net×cost)
 *   avg    = نفس الإيراد ÷ العدّ
 * فالكود يستلم الصفّ جاهزًا (قاعدة: لا حساب على المال في JS — t94).
 */
/** `safeFlowSelect` — db/stats.js: تدفق الخزينة بلا تحويل داخلي. */
function safeFlowSelect(a) {
  const alias = a || 'st';
  const notInternal = `COALESCE(${alias}.sub_type, '') <> 'internal_transfer'`;
  return `
    COALESCE(SUM(CASE WHEN ${alias}.type IN ('deposit','sale') AND ${notInternal} THEN ${alias}.amount ELSE 0 END), 0) AS flow_in,
    COALESCE(SUM(CASE WHEN ${alias}.type IN ('withdrawal','purchase','expense') AND ${notInternal} THEN ${alias}.amount ELSE 0 END), 0) AS flow_out,
    COALESCE(SUM(CASE WHEN ${safeExpenseWhere(alias)} THEN ${alias}.amount ELSE 0 END), 0) AS expenses,
    COUNT(*) AS tx_count`;
}

function statsSelect(kind) {
  const e = EXPR[kind];
  if (!e) throw new Error(`[STATS] نوع غير معروف: ${kind}`);
  const rev = `COALESCE(SUM((${e.net}) * (${e.revenue}) + (${e.fee})), 0)`;
  const cost = `COALESCE(SUM((${e.net}) * (${e.cost})), 0)`;
  const cnt = `COUNT(CASE WHEN ${e.net} > 0 THEN 1 END)`;
  return `
    ${cnt} AS count,
    COALESCE(SUM((${e.net}) * (${e.qty})), 0) AS qty,
    ${rev} AS revenue,
    COALESCE(SUM(${e.fee}), 0) AS return_fees,
    ${cost} AS cost,
    (${rev} - ${cost}) AS profit,
    CASE WHEN ${cnt} > 0 THEN ${rev} * 1.0 / ${cnt} ELSE 0 END AS avg,
    COUNT(CASE WHEN (${e.net}) < 1 THEN 1 END) AS returned_count,
    COALESCE(SUM((1.0 - (${e.net})) * (${e.revenue})), 0) AS returned_value`;
}

// ══════════════════════════════════════════════════════════════════
// البيان — استعلام واحد
// ══════════════════════════════════════════════════════════════════

/**
 * @param {(alias: string) => string} scope  شرط نطاق العرض (فرع المستخدم)
 * @returns {{sql: string, params: object}}
 *
 * كل `?` اسمه `@from` و`@to`، فترتيب الوسائط لا يهمّ ولا ينزلق.
 */
function statementQuery(scope) {
  const D = `date(?) BETWEEN date(@from) AND date(@to)`;

  // الفئات الثلاث من المبيعات — نفس FROM/WHERE عندهم بالحرف.
  const dev = `SELECT ${saleAgg('devices')} FROM sales s
      LEFT JOIN devices d ON d.id = s.device_id
      WHERE ${scope('s')} AND date(s.created_at) BETWEEN date(@from) AND date(@to)`;
  const acc = `SELECT ${saleAgg('accessories')} FROM accessory_movements am
      LEFT JOIN accessories a ON a.id = am.accessory_id
      WHERE ${scope('am')} AND am.type = 'sale'
        AND date(am.created_at) BETWEEN date(@from) AND date(@to)`;
  const parts = `SELECT ${saleAgg('repair_parts_pos')} FROM repair_parts_pos_sales rps
      LEFT JOIN repair_parts rp ON rp.id = rps.part_id
      WHERE ${scope('rps')} AND date(rps.created_at) BETWEEN date(@from) AND date(@to)`;

  // الصيانة: الإيراد محصّل في الفترة، والتكلفة قطع التذاكر التي حُصّلت.
  const rep = `SELECT
      COALESCE(SUM(CASE WHEN kind = 'refund' THEN -amount ELSE amount END), 0) AS revenue,
      COUNT(DISTINCT ticket_id) AS count
    FROM repair_payments
    WHERE ${scope('')} AND date(created_at) BETWEEN date(@from) AND date(@to)`;

  const repCost = `SELECT
      COALESCE(SUM(qty * unit_cost), 0) AS cost,
      COALESCE(SUM(CASE WHEN status = 'damaged' THEN qty * unit_cost ELSE 0 END), 0) AS damaged
    FROM repair_ticket_parts
    WHERE status IN ('consumed','deducted','damaged')
      AND ticket_id IN (SELECT DISTINCT ticket_id FROM repair_payments
                        WHERE ${scope('')} AND date(created_at) BETWEEN date(@from) AND date(@to))`;

  const transfers = `SELECT COALESCE(SUM(commission), 0) AS revenue FROM money_transfers
    WHERE ${scope('')} AND voided_at IS NULL AND date(created_at) BETWEEN date(@from) AND date(@to)`;

  const alive = (a) => `${a}.deleted_at IS NULL AND ${scope(a)}`;

  const safeSum = (where) => `SELECT COALESCE(SUM(st.amount), 0) AS v FROM safe_transactions st
    WHERE ${alive('st')} AND ${where} AND date(st.created_at) BETWEEN date(@from) AND date(@to)`;

  const otherRevenue = safeSum(`st.type = 'deposit' AND (st.sub_type = 'revenue' OR st.affects_profit = 1)`);
  const manualProfit = safeSum(`st.type = 'deposit' AND st.category = 'ربح صافي'
    AND NOT (COALESCE(st.sub_type,'') = 'revenue' OR COALESCE(st.affects_profit,0) = 1)`);
  const opExpenses = safeSum(profitExpenseWhere('st'));
  const ownerWithdrawals = safeSum(`st.type IN ('expense','withdrawal') AND ${ownerWithdrawalWhere('st')}`);
  const capitalExpenses = safeSum(`st.type IN ('expense','withdrawal') AND st.sub_type = 'capital_expense'`);

  const scrapped = `SELECT COUNT(*) AS count, COALESCE(SUM(purchase_cost), 0) AS v FROM devices
    WHERE ${scope('')} AND status = 'scrapped'
      AND date(COALESCE(updated_at, created_at)) BETWEEN date(@from) AND date(@to)`;

  const stockDamaged = `SELECT COUNT(*) AS count,
      COALESCE(SUM(CASE WHEN item_type = 'accessory' THEN total_loss ELSE 0 END), 0) AS acc,
      COALESCE(SUM(CASE WHEN item_type = 'repair_part' THEN total_loss ELSE 0 END), 0) AS parts
    FROM damaged_items
    WHERE ${scope('')} AND item_type IN ('accessory', 'repair_part')
      AND date(created_at) BETWEEN date(@from) AND date(@to)`;

  const sql = `
    WITH dev AS (${dev}), acc AS (${acc}), parts AS (${parts}),
         rep AS (${rep}), repcost AS (${repCost}), tr AS (${transfers}),
         otherrev AS (${otherRevenue}), manual AS (${manualProfit}),
         opex AS (${opExpenses}), ownerw AS (${ownerWithdrawals}), capex AS (${capitalExpenses}),
         scrapped AS (${scrapped}), dmg AS (${stockDamaged})
    SELECT
      dev.count AS dev_count, dev.revenue AS dev_rev, dev.cost AS dev_cost,
      acc.count AS acc_count, acc.revenue AS acc_rev, acc.cost AS acc_cost,
      parts.count AS part_count, parts.revenue AS part_rev, parts.cost AS part_cost,
      rep.count AS rep_count, rep.revenue AS rep_rev,
      repcost.cost AS rep_cost, repcost.damaged AS rep_damaged,
      tr.revenue AS tr_rev,
      otherrev.v AS other_rev, manual.v AS manual_rev,
      opex.v AS opex, ownerw.v AS owner_w, capex.v AS capex,
      scrapped.v AS scrapped_loss, scrapped.count AS scrapped_count,
      dmg.acc AS dmg_acc, dmg.parts AS dmg_parts, dmg.count AS dmg_count,

      (dev.revenue + acc.revenue + parts.revenue + rep.revenue) AS sales_revenue,
      (dev.count + acc.count + parts.count + rep.count) AS sales_count,

      (dev.revenue + acc.revenue + parts.revenue + rep.revenue + tr.revenue + otherrev.v + manual.v) AS total_revenue,
      (dev.cost + acc.cost + parts.cost + repcost.cost) AS total_cogs,

      ((dev.revenue + acc.revenue + parts.revenue + rep.revenue + tr.revenue + otherrev.v + manual.v)
        - (dev.cost + acc.cost + parts.cost + repcost.cost)) AS gross_profit,

      ((dev.revenue + acc.revenue + parts.revenue + rep.revenue + tr.revenue + otherrev.v + manual.v)
        - (dev.cost + acc.cost + parts.cost + repcost.cost)
        - opex.v - scrapped.v - (dmg.acc + dmg.parts)) AS net_profit,

      (dev.revenue - dev.cost) AS dev_profit,
      (acc.revenue - acc.cost) AS acc_profit,
      (parts.revenue - parts.cost) AS part_profit,
      (rep.revenue - repcost.cost) AS rep_profit,

      ROUND(ROUND((((dev.revenue + acc.revenue + parts.revenue + rep.revenue + tr.revenue + otherrev.v + manual.v)
        - (dev.cost + acc.cost + parts.cost + repcost.cost)
        - opex.v - scrapped.v - (dmg.acc + dmg.parts)) * 1000.0)
        / NULLIF((dev.revenue + acc.revenue + parts.revenue + rep.revenue + tr.revenue + otherrev.v + manual.v), 0)) / 10.0, 1) AS margin,

      ROUND(ROUND((((dev.revenue + acc.revenue + parts.revenue + rep.revenue + tr.revenue + otherrev.v + manual.v)
        - (dev.cost + acc.cost + parts.cost + repcost.cost)) * 1000.0)
        / NULLIF((dev.revenue + acc.revenue + parts.revenue + rep.revenue + tr.revenue + otherrev.v + manual.v), 0)) / 10.0, 1) AS gross_margin,

      (scrapped.v + dmg.acc + dmg.parts) AS damaged_total,
      (dmg.acc + dmg.parts) AS dmg_total
    FROM dev, acc, parts, rep, repcost, tr, otherrev, manual, opex, ownerw, capex, scrapped, dmg
  `;

  return { sql, params: {} };
}

/**
 * ينفّذ البيان ويعيد الشكل الذي يعيده `computeProfitStatement` عندهم.
 * لا عملية حسابية هنا: كل رقم جاء من العمود المقابل في الصف.
 */
function computeStatement(conn, scope, from, to) {
  const { sql } = statementQuery(scope);
  const row = conn.prepare(sql).get({ from, to });
  // Batch18: exact computeProfitStatement rounding (db.js:2202) — every
  // category revenue/cost is roundMoney'd first (finalize/cat), totals
  // sum the rounded categories, net subtracts raw opex from rounded
  // gross. SQL ROUND / unrounded sums drifted by a cent on .005 money.
  const { moneyDp } = require('../backend/money');
  const scale = 10 ** moneyDp(conn);
  const r2 = (v) => Math.round((Number(v) || 0) * scale) / scale;
  // devices/accessories/parts pass through stats.finalize first
  // (profit from rounded revenue/cost); repairs/transfers/other/manual
  // go straight to cat (profit from raw values) — db.js:2256.
  const cat = (rev, cost, extra, finalized) => {
    const revenue = r2(rev); const c = r2(cost);
    const profit = finalized ? r2(revenue - c)
      : r2((Number(rev) || 0) - (Number(cost) || 0));
    return Object.assign({ revenue, cost: c, profit }, extra || {});
  };
  const categories = {
    devices: cat(row.dev_rev, row.dev_cost, { count: row.dev_count }, true),
    accessories: cat(row.acc_rev, row.acc_cost, { count: row.acc_count }, true),
    repair_parts: cat(row.part_rev, row.part_cost, { count: row.part_count }, true),
    repairs: cat(row.rep_rev, row.rep_cost, {
      count: row.rep_count,
      damaged_parts: r2(row.rep_damaged),
    }),
    transfers: cat(row.tr_rev, 0),
    other_revenue: cat(row.other_rev, 0),
    manual_profit: cat(row.manual_rev, 0),
  };
  const totalRevenue = r2(Object.values(categories).reduce((t, c) => t + c.revenue, 0));
  const totalCogs = r2(Object.values(categories).reduce((t, c) => t + c.cost, 0));
  const grossProfit = r2(totalRevenue - totalCogs);
  const scrappedLoss = r2(row.scrapped_loss);
  const stockDamagedAcc = r2(row.dmg_acc);
  const stockDamagedParts = r2(row.dmg_parts);
  const stockDamagedLoss = r2(stockDamagedAcc + stockDamagedParts);
  const netProfit = r2(grossProfit - (Number(row.opex) || 0) - scrappedLoss - stockDamagedLoss);
  return {
    period: { from, to },
    categories,
    sales_revenue: r2(categories.devices.revenue + categories.accessories.revenue
      + categories.repair_parts.revenue + (Number(row.rep_rev) || 0)),
    sales_count: row.sales_count,
    total_revenue: totalRevenue,
    total_cogs: totalCogs,
    gross_profit: grossProfit,
    operating_expenses: r2(row.opex),
    damaged: {
      scrapped_devices: scrappedLoss,
      scrapped_count: row.scrapped_count,
      stock_items: stockDamagedLoss,
      stock_items_count: row.dmg_count,
      accessories: stockDamagedAcc,
      repair_parts: stockDamagedParts,
      total: r2(scrappedLoss + stockDamagedLoss),
      repair_parts_in_cogs: r2(row.rep_damaged),
    },
    net_profit: netProfit,
    margin: totalRevenue > 0 ? Math.round((netProfit / totalRevenue) * 1000) / 10 : 0,
    // dashboard-kpis totals only; profit-statement strips it (db.js:17740
    // returns computeProfitStatement, which has no gross_margin).
    gross_margin: totalRevenue > 0 ? Math.round((grossProfit / totalRevenue) * 1000) / 10 : 0,
    owner_withdrawals: r2(row.owner_w),
    capital_expenses: r2(row.capex),
  };
}

module.exports = {
  computeStatement,
  statementQuery,
  saleAgg,
  statsSelect,
  EXPR,
  EXPENSE_KEYS,
  OWNER_WITHDRAWAL_KEYS,
  safeExpenseWhere,
  ownerWithdrawalWhere,
  profitExpenseWhere,
  safeFlowSelect,
};
