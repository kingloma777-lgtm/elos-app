// db/stats.js — مصدر الحقيقة الواحد لدلالة أرقام المبيعات والمشتريات
// ═══════════════════════════════════════════════════════════════════
// الخلفية (Phase 0 و5 في docs/sales-purchases-ux-plan.md): كان فيه **تلات
// دلالات مختلفة** لنفس الرقم على السيرفر، وكل صفحة بتحسب لنفسها في الكلاينت:
//
//   1. computeSalesTarget      → بيستبعد returned **و**بيخصم returned_quantity
//   2. dashboard-kpis          → بيستبعد returned بس، وتكلفة الأجهزة من
//                                purchase_cost **الحي** مش لقطة وقت البيع
//   3. reports-pricing-margin  → cost_at_sale (صح) بس صفر معالجة لـreturned_quantity
//
// النتيجة العملية: نفس الفترة بتدي تلات أرقام في تلات شاشات، والمستخدم
// مش عارف مين الصح.
//
// الملف ده بيملك **الدلالة** مش الاستعلام: بيصدّر شظايا SQL كل واحدة
// بتعرّف مفهوم واحد (الصافي/الإيراد/التكلفة/الكمية)، وكل راوت بيركّبها
// على شرط الـWHERE بتاعه هو. الفايدة المزدوجة:
//   • **دلالة واحدة** في كل الشاشات (صفحة/رئيسية/تقارير) — التطابق مضمون
//     بالبناء مش بالمصادفة.
//   • **نفس فلاتر الصفحة بالظبط** — الشرط مش متكرر ولا متقرّب، فمستحيل
//     تلخيص يحسب صفوف غير اللي الجدول بيعرضها.
//
// ⚠️ أي تغيير في المعادلات دي بيغيّر أرقام بيشوفها المستخدم في كل مكان
//    مرة واحدة. ده المقصود — بس يتوثّق في سجل التنفيذ.
// ═══════════════════════════════════════════════════════════════════

'use strict';

// `currentBranchId` عايش في context.js (مالوش أي اعتماديات) فمفيش دورة استيراد.
const ctx = require('./context');
const { roundMoney, moneyDp } = require('./money');

/**
 * معامل الصافي (net) — منقول حرفيًا من دلالة `computeSalesTarget`:
 *   status='returned'            → 0 (البيعة المرتجعة بالكامل مش بيعة)
 *   وإلا ينقص returned_quantity بالتناسب مع الكمية الأصلية
 * الأجهزة مالهاش كمية أصلاً (كل بيعة جهاز واحد) فبتقع على 0/1.
 */
function partialNet(alias, qtyCol, returnedCol) {
  return `CASE WHEN ${alias}.status = 'returned' THEN 0.0
               ELSE 1.0 - MIN(1.0, COALESCE(${alias}.${returnedCol}, 0) * 1.0
                          / MAX(ABS(COALESCE(${alias}.${qtyCol}, 0)), 1)) END`;
}

const EXPR = {
  // ── مبيعات الأجهزة ────────────────────────────────────────────
  devices: {
    net: `CASE WHEN s.status = 'returned' THEN 0.0 ELSE 1.0 END`,
    // ⚠️ الرسوم الإضافية جزء من الإيراد — التقارير بتحسبها والصفحة
    //    والرئيسية كانوا بيهملوها، فبيعة فيها رسوم كانت بتبان أقل.
    // 🧾 ضريبة القيمة المضافة داخلة في sell_price المخزّن (Migration 163) —
    //    مش إيراد للمحل، فبتتطرح هنا مرة واحدة لكل التقارير.
    revenue: `(COALESCE(s.sell_price, 0) - COALESCE(s.discount, 0) + COALESCE(s.extra_fees, 0) - COALESCE(s.vat_amount, 0))`,
    // ⚠️ لقطة وقت البيع أولاً — purchase_cost لوحده هو التكلفة **الحالية**،
    //    فتعديلها بعد البيع كان بيغيّر ربح بيعة قديمة بأثر رجعي.
    cost: `COALESCE(s.cost_at_sale, d.purchase_cost, 0)`,
    qty: `1.0`,
    // 💸 رسوم المرتجع (Migration 174): اللي المحل احتفظ بيه لما رجّع أقل من
    //    المحصّل — إيراد من غير تكلفة، **مش** مضروب في net (البيعة مرتجعة
    //    فالـnet صفر، والرسوم فضلت في الدرج).
    fee: `COALESCE(s.return_fee, 0)`
  },

  // ── مبيعات الإكسسوارات ────────────────────────────────────────
  accessories: {
    net: partialNet('am', 'quantity', 'returned_quantity'),
    // ⚠️ total_price المخزّن **شامل** الرسوم الإضافية والضريبة (نقطة البيع بتبعت
    //    itemTotal = السعر − الخصم + الرسوم + الضريبة، وdb.js بيخزّنه زي ما هو
    //    من d80a5e2). عشان كده الرسوم **ماتتزوّدش** تاني — الإضافة القديمة
    //    (`+ extra_fees`) كانت بتعدّ الرسوم مرتين. الضريبة بس اللي بتتطرح.
    //    مثال: صنف 100 + رسوم 10 + ضريبة 14 → total_price=124 → إيراد 110.
    //    (عكس الأجهزة: sell_price هناك **من غير** الرسوم فبتتزوّد.)
    //    الصفوف الأقدم من الرسوم extra_fees=0 فمش بتتأثر.
    revenue: `(ABS(COALESCE(am.total_price, 0)) - COALESCE(am.vat_amount, 0))`,
    // التقارير كانت بتستخدم cost_at_sale لوحدها — الحركات الأقدم من العمود
    // ده تكلفتها بتطلع صفر فالربح بيتضخّم. الوقوع على تكلفة الصنف بيقفلها.
    cost: `(COALESCE(am.cost_at_sale, a.purchase_price, 0) * ABS(COALESCE(am.quantity, 0)))`,
    qty: `ABS(COALESCE(am.quantity, 0))`,
    fee: `COALESCE(am.return_fee, 0)`
  },

  // ── قطع الغيار: بيع نقطة البيع ────────────────────────────────
  repair_parts_pos: {
    net: partialNet('rps', 'quantity', 'returned_quantity'),
    // ⚠️ نفس دلالة الإكسسوارات: total_price شامل الرسوم والضريبة → الضريبة بس بتتطرح
    revenue: `(COALESCE(rps.total_price, 0) - COALESCE(rps.vat_amount, 0))`,
    cost: `(COALESCE(rps.cost_price, rp.unit_cost, 0) * ABS(COALESCE(rps.quantity, 0)))`,
    qty: `ABS(COALESCE(rps.quantity, 0))`,
    fee: `COALESCE(rps.return_fee, 0)`
  },

  // ── قطع الغيار: المصروف في تذاكر الصيانة ──────────────────────
  // مفيش مرتجع جزئي هنا (القطعة إما اتصرفت في التذكرة أو لأ)
  repair_parts_ticket: {
    net: `1.0`,
    revenue: `COALESCE(rii.line_total, 0)`,
    cost: `(COALESCE(rpm.unit_cost, rp.unit_cost, 0) * ABS(COALESCE(rii.qty, 0)))`,
    qty: `ABS(COALESCE(rii.qty, 0))`,
    fee: `0`
  },

  // ── مشتريات الأجهزة ───────────────────────────────────────────
  // «الصافي» هنا = التوريدة اللي **مااترجعتش** (نفس تعريف عمود status
  // المحسوب في راوت purchases بالحرف)
  purchases: {
    net: `CASE WHEN pr.id IS NOT NULL OR d.status = 'returned' THEN 0.0 ELSE 1.0 END`,
    revenue: `COALESCE(p.total_cost, 0)`,
    cost: `0`,
    qty: `CASE WHEN p.device_id IS NOT NULL THEN 1.0 ELSE 0.0 END`,
    fee: `0`
  }
};

/**
 * شظية الـSELECT بتاعة التلخيص — بتتركّب على أي FROM/WHERE.
 * كل الأرقام بتطلع بنفس الدلالة مهما كان الراوت اللي ناداها.
 */
function statsSelect(kind) {
  const e = EXPR[kind];
  if (!e) throw new Error('[STATS] نوع غير معروف: ' + kind);
  return `
    COUNT(CASE WHEN ${e.net} > 0 THEN 1 END)                  AS count,
    COALESCE(SUM((${e.net}) * (${e.qty})), 0)                 AS qty,
    COALESCE(SUM((${e.net}) * (${e.revenue}) + (${e.fee || '0'})), 0) AS revenue,
    COALESCE(SUM(${e.fee || '0'}), 0)                         AS return_fees,
    COALESCE(SUM((${e.net}) * (${e.cost})), 0)                AS cost,
    COUNT(CASE WHEN (${e.net}) < 1 THEN 1 END)                AS returned_count,
    -- ⚠️ < 1 مش <= 0: شريحة «مرتجعات» بتعدّ أي عملية فيها مرتجع — كامل **أو
    --    جزئي**. بـ<= 0 المرتجع الجزئي كان بيختفي من العدّ (الشريحة تقول 0
    --    وفيه مرتجع بقيمة فعلية) — ارتداد عن السلوك المعتمد في Phase 3.
    --    الإيراد والتكلفة مش بيتأثروا: العدّ بس.
    COALESCE(SUM((1.0 - (${e.net})) * (${e.revenue})), 0)     AS returned_value`;
}

/** نفس الشظية بس مجمّعة على عمود (للتفكيك «الرقم جه منين») */
function groupedStatsSelect(kind, groupExpr, label) {
  return `${groupExpr} AS ${label},` + statsSelect(kind);
}

const r2 = (v) => roundMoney((Number(v) || 0));

/** بيكمّل الأرقام المشتقة — الربح والمتوسط مش بيتخزنوا، بيتحسبوا هنا بس */
function finalize(row) {
  const revenue = r2(row && row.revenue);
  const cost = r2(row && row.cost);
  const count = Number((row && row.count) || 0);
  return {
    count,
    qty: r2(row && row.qty),
    revenue,
    cost,
    profit: r2(revenue - cost),
    avg: count ? r2(revenue / count) : 0,
    returned_count: Number((row && row.returned_count) || 0),
    returned_value: r2(row && row.returned_value),
    // 💸 جوه الإيراد فوق — ومعروضة لوحدها عشان «الرقم جه منين»
    return_fees: r2(row && row.return_fees)
  };
}

/** جمع تلخيصين أو أكتر (مصادر متعددة لنفس الشاشة) */
function mergeStats(list) {
  const out = { count: 0, qty: 0, revenue: 0, cost: 0, returned_count: 0, returned_value: 0, return_fees: 0 };
  (list || []).forEach(s => {
    if (!s) return;
    out.count += Number(s.count) || 0;
    out.qty += Number(s.qty) || 0;
    out.revenue += Number(s.revenue) || 0;
    out.cost += Number(s.cost) || 0;
    out.returned_count += Number(s.returned_count) || 0;
    out.returned_value += Number(s.returned_value) || 0;
    out.return_fees += Number(s.return_fees) || 0;
  });
  return finalize(out);
}

/** تاريخ بصيغة ISO أو الافتراضي — نفس التحقق المستخدم في التقارير */
function isoDate(v, fallback) {
  return (v && /^\d{4}-\d{2}-\d{2}$/.test(v)) ? v : fallback;
}


// ═══════════════════════════════════════════════════════════════════
// 💰 دلالة الخزينة — القسم اللي اتضاف في Phase 2
// ═══════════════════════════════════════════════════════════════════
// المرض اللي بيتعالج هنا (قسم 3.2 في خطة الخزينة):
//  • رصيد الخزنة كان بمعادلتين على مستوى الـAPI (`safe-balance` مقابل
//    `main-safe-balance` — بيختلفوا في معاملة تحويلات type='transfer'
//    القديمة) **وتالتة جوه `safe-balance` نفسها** (`getWalletBalanceByType`
//    للإجمالي مقابل لوب المحافظ للتفصيل).
//  • «مصروفات» كان ليها أربع معادلات، اتنين منهم في الكلاينت بيتناقضوا:
//    blacklist (`isExpenseExcluded`) وwhitelist (`isRealExpense`).
//
// القرار: **whitelist معلنة**، والرصيد بمعادلة واحدة الإجمالي فيها
// مطابق لمجموع المحافظ **بالبناء** مش بالمصادفة.

const SAFE = {
  // أنواع الحركة اللي بتزوّد الخزنة / بتنقّصها
  IN_TYPES:  ['deposit', 'sale'],
  OUT_TYPES: ['withdrawal', 'purchase', 'expense'],

  // ⚠️ type='transfer' = التمثيل **القديم** للتحويل الداخلي: صف واحد
  //    بمحفظة مصدر (wallet_type/wallet_id) ومحفظة هدف
  //    (target_wallet/target_wallet_id). النظام الجديد بيكتب صفّين
  //    (withdrawal + deposit) بـ sub_type='internal_transfer'.
  //
  //    عشان كده التحويل القديم **مستبعد من الإجمالي تمامًا**: الفلوس
  //    ماخرجتش من الخزنة، اتنقلت جواها. `main-safe-balance` كان بيطرحه
  //    من غير ما يرجّعه للهدف — يعني كل تحويل قديم كان **بيبخّر** قيمته
  //    من رصيد الرئيسية. ده أصل الفرق بين الشاشتين.
  //
  //    وعلى مستوى المحفظة الواحدة التحويل بيتحسب طبيعي: ناقص من المصدر
  //    وزايد على الهدف. فمجموع المحافظ = الإجمالي **إلا لو** في تحويل
  //    قديم هدفه مش قابل للحل (محفظة اتحذفت) — وده بالظبط اللي تقرير
  //    safe-reconciliation موجود عشان يمسكه.
  LEGACY_TRANSFER: 'transfer',

  // ── «مصروف» — التعريف الواحد المعلن ──────────────────────────────
  // whitelist مش blacklist. السبب: الـblacklist القديمة كانت بتعدّ **أي**
  // سحب مش مذكور فيها كمصروف — فسداد مورد (تخفيض التزام، مش مصروف) كان
  // بيتحسب مصروف تشغيلي ويضخّم «مصروفات اليوم».
  // المفاتيح بتتطابق على sub_type أو category (الاتنين بيتخزّنوا).
  EXPENSE_KEYS: [
    // sub_type اللي السيرفر بيكتبه
    'operating_expense', 'owner_withdrawal', 'salary', 'advance',
    // 🔧 صرف شفت الصيانة (مصروف صيانة / عمولة فني كاش / راتب من الدرج). التصنيف
    //    بيقرا sub_type قبل category، فمن غيرهم كانوا برّه «المصروف»: قائمة الدخل
    //    في التقارير ماكانتش بتخصمهم خالص، والسيرفر كان بيفوّت العمولة والراتب.
    //    السحب الشخصي منهم بيتشال بعدها بالفئة (ownerWithdrawalWhere).
    'repair_shift_expense', 'repair_tech_commission', 'repair_shift_salary',
    // مقابلاتها العربية (مسارات قديمة بتخزّن النص في نفس العمود)
    'مصروفات تشغيلية', 'سحب شخصي', 'مسحوبات المالك', 'رواتب', 'سلف',
    // فئات المصروف اللي المستخدم بيختارها من مودال المصروف / تقفيل الدرج
    'أكل ومشروبات', 'مواصلات', 'مصروف يومي', 'كهرباء', 'كهرباء ومياه',
    'مياه', 'غاز', 'إنترنت', 'إيجار', 'صيانة', 'تسويق', 'ضرائب', 'نقل',
    'أدوات مكتبية', 'مستلزمات', 'أخرى'
  ],

  // ── «مسحوبات المالك» — خارج قائمة الدخل ──────────────────────────
  // السحب الشخصي **فلوس خرجت من الخزنة** (فبيظهر في صفحة المصروفات وكشف
  // الخزنة كـ«خارج») لكنه **مش مصروف تشغيلي**: بيقلّل حقوق الملكية، مش
  // الربح. الصف نفسه بيتكتب بـ`affects_capital = 1, affects_profit = 0`
  // من أول يوم — لكن الثلاث حسابات ربح (قائمة الدخل، صافي الرئيسية،
  // حصص الشركاء) كانوا بيسحبوا من `EXPENSE_KEYS` مباشرة فبيخصموه.
  // حالة حقيقية 2026-09-12: سحب 44,000 + 40,000 قلب شهر رابح لـ«خاسر».
  // المفاتيح بتتطابق على sub_type أو category — نفس ما بتتخزّن.
  OWNER_WITHDRAWAL_KEYS: ['owner_withdrawal', 'سحب شخصي', 'مسحوبات المالك']
};

const _q = (arr) => arr.map(v => "'" + String(v).replace(/'/g, "''") + "'").join(',');

// ═══════════════════════════════════════════════════════════════════
// 🔭 نطاق الفرع جوه دلالة الخزينة
// ═══════════════════════════════════════════════════════════════════
// الشظايا دي هي المصدر الواحد لكل أرقام الخزنة والمحافظ، فهي **أنسب مكان**
// يتحط فيه فلتر الفرع: أي شاشة بتستهلكها بتتفلتر من غير ما تعمل حاجة.
//
// 🔴 **الافتراضي ضيّق بقصد** — من غير `scope` بترجّع فرع الجهاز بس. لو حد
//    نسي يمرّر النطاق في شاشة عرض، النتيجة **رقم ناقص** (بيبان فورًا لصاحب
//    المحل) مش **رقم مخلوط** (مابيبانش أبدًا). الاتجاه ده مقصود: التسريب بين
//    الفروع أخطر من البتر.
//
// ⚠️ **العرض مقابل الحارس** — أخطر تفرقة هنا:
//    • `safeTotals` / `safeWalletBalances` / `cashInShop` → **عرض**، بتاخد
//      `scope` من `branchScope()` وبتتبع نطاق الرؤية.
//    • `safeWalletBalance` → **حارس صرف**، مالهاش باراميتر نطاق أصلاً
//      وبتقفل على فرع الجهاز. لو تبعت نطاق الرؤية، الإدارة وهي شايفة «كل
//      الفروع مجمّعة» تقدر تصرف من فلوس فرع تاني.
//
// `scope` **دالة** `(alias) => condition` مش نص، لأن نفس الاستعلام بيحتاج
// الشرط بأكتر من alias (`safeWalletBalances` بتفلتر `st` و`w` مع بعض).
// نص ثابت كان هيتحقن بالـalias الغلط ويرمي «no such column» — أو أسوأ،
// يتصادف مع alias موجود ويفلتر الجدول الغلط بصمت.
function branchWhere(alias, scope) {
  const a = alias || 'st';
  if (scope === undefined || scope === null) {
    return `${a}.branch_id = ${Number(ctx.currentBranchId())}`;
  }
  if (typeof scope !== 'function') {
    throw new TypeError('stats: scope لازم يكون دالة (alias) => condition — بص على viewScope() في db.js');
  }
  return `(${scope(a)})`;
}

/**
 * الصفوف الحيّة **في النطاق** (الملغي بيفضل في الجدول للتاريخ).
 * @param a alias الجدول
 * @param scope شرط نطاق الرؤية من `branchScope()` — من غيره: فرع الجهاز بس
 */
const SAFE_ALIVE = (a, scope) =>
  `${(a || 'st')}.deleted_at IS NULL AND ${branchWhere(a, scope)}`;

/** «ده مصروف؟» — الشرط الواحد اللي كل الشاشات بتستخدمه */
function safeExpenseWhere(a) {
  a = a || 'st';
  // ⚠️ القايمة الثابتة مش كفاية: التطبيق بيسمح للمستخدم يضيف **فئات مصروف بأسماء
  //    من عنده** (`expense-category-add`)، وصفحة المصروفات بتبعت `category` بالاسم
  //    ده من غير `sub_type`. فالمصروف كان بيخرج من الخزنة وما بيخصمش من الربح
  //    إطلاقاً — يعني حصص الشركاء بتتحسب على ربح منتفخ (اتمسكت في PART-009).
  //
  // 🔴 كانت بتقبل فئات المستخدم من نوع `operating` **بس**، بحجة إن الرواتب
  //    والسحب الشخصي ليهم مسارات خصم منفصلة. الحجة غلط لفئة المستخدم:
  //    صاحب محل عمل فئة «سامح» من نوع «رواتب» وبيسجّل أجرة الأسبوع عليها
  //    من مودال المصروف — الصف بيتكتب مرة واحدة في `safe_transactions`
  //    بـ`sub_type = NULL` و`reference_type = NULL`، ومفيش أي مسار تاني
  //    بيخصمه (مسار الرواتب الآلي بيكتب `reference_type = 'salary'` وبيتحسب
  //    من المفتاح الثابت 'رواتب' أصلاً). النتيجة: الفلوس خرجت من الخزنة،
  //    والمصروف **مش ظاهر** في صفحة المصروفات ولا الملخص ولا الربح — 1,300
  //    لعميل حقيقي يوم 2026-09-04 (وقبلها 5 قيود بنفس الشكل).
  //    الخصم المزدوج مش وارد لأن الصف واحد؛ فأي فئة معرّفة في
  //    `expense_categories` بتُعدّ مصروف بغضّ النظر عن نوعها.
  return `(${a}.type IN ('expense','withdrawal')
           AND (
             TRIM(COALESCE(${a}.sub_type, ${a}.category, '')) IN (${_q(SAFE.EXPENSE_KEYS)})
             OR EXISTS (
               SELECT 1 FROM expense_categories ec
               WHERE ec.name = TRIM(COALESCE(${a}.category, ''))
             )
           ))`;
}

/** «ده سحب شخصي للمالك؟» — نفس تصنيف `EXPENSE_KIND_SQL` في صفحة المصروفات */
function ownerWithdrawalWhere(a) {
  a = a || 'st';
  // ⚠️ COALESCE إلزامي: الشرط بيتحط تحت NOT في profitExpenseWhere، وsub_type
  //    NULL (الرواتب اليدوية مثلاً) كان بيخلّي الشرط NULL → NOT NULL = NULL →
  //    الصف بيختفي من المصروفات (اتقاس: 10,188 رواتب طارت من الخصم).
  return `(COALESCE(${a}.sub_type, '') = 'owner_withdrawal'
           OR TRIM(COALESCE(${a}.category, '')) IN (${_q(SAFE.OWNER_WITHDRAWAL_KEYS)})
           OR TRIM(COALESCE(${a}.category, '')) LIKE 'سحب شخصي%'
           OR EXISTS (
             SELECT 1 FROM expense_categories ec
             WHERE ec.name = TRIM(COALESCE(${a}.category, '')) AND ec.kind = 'owner_withdrawal'
           ))`;
}

/**
 * «ده مصروف بيخصم من الربح؟» — الشرط الواحد لكل حساب **ربح**.
 * = مصروف بالتعريف العام، ناقص مسحوبات المالك (حقوق ملكية) وناقص المصروف
 *   الرأسمالي (أصل، مش مصروف فترة). صفحة المصروفات وكشف الخزنة بيفضلوا
 *   على `safeExpenseWhere` لأن سؤالهم «الفلوس راحت فين؟» مش «كسبنا كام؟».
 */
function profitExpenseWhere(a) {
  a = a || 'st';
  return `(${safeExpenseWhere(a)}
           AND NOT ${ownerWithdrawalWhere(a)}
           AND COALESCE(${a}.sub_type, '') <> 'capital_expense')`;
}

/**
 * داخل/خارج/مصروف كتعبيرات — بتتركّب على أي WHERE.
 *
 * ⚠️ **التحويل الداخلي مستبعد من الطرفين.** النظام الجديد بيكتب صفّين
 * (withdrawal + deposit) بـ`sub_type='internal_transfer'` لنفس المبلغ.
 * عدّهم كـ«إيداعات» و«مسحوبات» بيضخّم الرقمين بقيمة مالهاش أي أثر على
 * الخزنة — والتقرير اليومي كان مستبعدهم أصلاً بينما الكارت كان بيعدّهم،
 * فنفس اليوم كان بيقول «105,500 إيداعات» في التقرير و«107,000» في الكارت.
 * الرصيد ما بيتأثرش بالاستبعاد (الساقان بيلغوا بعض)، فالمعادلة تفضل صح.
 *
 * على مستوى **المحفظة الواحدة** التحويل بيتحسب طبيعي (`safeWalletBalances`)
 * لأن الفلوس فعلاً اتنقلت من محفظة لمحفظة.
 */
function safeFlowSelect(a) {
  a = a || 'st';
  const notInternal = `COALESCE(${a}.sub_type, '') <> 'internal_transfer'`;
  return `
    COALESCE(SUM(CASE WHEN ${a}.type IN (${_q(SAFE.IN_TYPES)})  AND ${notInternal} THEN ${a}.amount ELSE 0 END), 0) AS flow_in,
    COALESCE(SUM(CASE WHEN ${a}.type IN (${_q(SAFE.OUT_TYPES)}) AND ${notInternal} THEN ${a}.amount ELSE 0 END), 0) AS flow_out,
    COALESCE(SUM(CASE WHEN ${safeExpenseWhere(a)} THEN ${a}.amount ELSE 0 END), 0) AS expenses,
    COUNT(*) AS tx_count`;
}

/**
 * رصيد الخزنة الإجمالي + الإيداعات/المسحوبات/المصروفات — **استعلام واحد**.
 * ده المصدر الوحيد: safe-balance و main-safe-balance والتقارير كلهم
 * بيندهوه، فمستحيل يختلفوا.
 * @param whereExtra شرط إضافي (مثلاً مدى تاريخ) — لازم يبدأ بـ AND
 * @param scope نطاق الرؤية من `branchScope('st', url)` — **عرض**، من غيره فرع الجهاز
 */
function safeTotals(db, whereExtra, scope) {
  const row = db.prepare(`
    SELECT ${safeFlowSelect('st')}
    FROM safe_transactions st
    WHERE ${SAFE_ALIVE('st', scope)} ${whereExtra || ''}
  `).get() || {};
  const flowIn = Number(row.flow_in) || 0;
  const flowOut = Number(row.flow_out) || 0;
  return {
    balance: r2(flowIn - flowOut),
    deposits: r2(flowIn),
    withdrawals: r2(flowOut),
    expenses: r2(row.expenses),
    net: r2(flowIn - flowOut),
    count: Number(row.tx_count) || 0
  };
}

/**
 * أرصدة المحافظ الفردية — استعلام واحد بصف لكل محفظة فعّالة.
 * شرط الانتماء: wallet_id المطابق، أو (wallet_id فاضي **و**النوع مطابق
 * **و**دي المحفظة الافتراضية للنوع) — الشرط التالت هو اللي بيمنع الـ
 * double-count لما يكون في أكتر من محفظة من نفس النوع والصف القديم مش
 * محدد wallet_id.
 */
function safeWalletBalances(db, scope) {
  const IN = _q(SAFE.IN_TYPES), OUT = _q(SAFE.OUT_TYPES);
  const mine = '(st.wallet_id = w.id OR (st.wallet_id IS NULL AND st.wallet_type = w.type AND w.is_default = 1))';
  const T = SAFE.LEGACY_TRANSFER;
  // ⚠️ `payment_wallets` **مملوك للفرع هو كمان** — من غير فلتر على `w` الفرع
  //    بيشوف محافظ الفروع التانية برصيد صفر، والإدارة بتشوف «كاش» متكرر
  //    بعدد الفروع. الفلتر لازم يكون على الاتنين بنفس النطاق.
  return db.prepare(`
    SELECT w.id, w.name, w.type, w.is_default, w.is_active,
      ROUND(
        COALESCE((SELECT SUM(st.amount) FROM safe_transactions st
                  WHERE ${SAFE_ALIVE('st', scope)} AND st.type IN (${IN})  AND ${mine}), 0)
      - COALESCE((SELECT SUM(st.amount) FROM safe_transactions st
                  WHERE ${SAFE_ALIVE('st', scope)} AND st.type IN (${OUT}) AND ${mine}), 0)
      + COALESCE((SELECT SUM(st.amount) FROM safe_transactions st
                  WHERE ${SAFE_ALIVE('st', scope)} AND st.type = '${T}'
                    AND (st.target_wallet_id = w.id
                         OR (st.target_wallet_id IS NULL AND st.target_wallet = w.type AND w.is_default = 1))), 0)
      - COALESCE((SELECT SUM(st.amount) FROM safe_transactions st
                  WHERE ${SAFE_ALIVE('st', scope)} AND st.type = '${T}' AND ${mine}), 0)
      , ${moneyDp()}) AS balance
    FROM payment_wallets w
    WHERE w.is_active = 1 AND ${branchWhere('w', scope)}
    ORDER BY w.type, w.is_default DESC, w.name
  `).all().map(w => ({
    id: w.id, name: w.name, type: w.type,
    balance: Number(w.balance) || 0,
    is_default: !!w.is_default, is_active: !!w.is_active
  }));
}

/**
 * رصيد **محفظة واحدة** — نفس تعبير `safeWalletBalances` بالحرف.
 * كان في **خمس نسخ محلية** من الحساب ده جوه حراس الدفع (تحصيل عميل،
 * دفع لعميل، سداد مورد، سحب، تحويل) — وكانوا بيختلفوا في حاجتين:
 * إدخال `transfer` في الخارج، وحل المحفظة بالـid ولا بالنوع. النتيجة إن
 * الحارس ممكن يرفض دفعة رصيدها كافي (أو يسمح بواحدة مش كافية) بفرق
 * قيمة التحويلات القديمة.
 * 🔒 **حارس — مالهاش باراميتر نطاق بقصد.** الرصيد ده بيتقارن بمبلغ عشان
 * يسمح بالصرف أو يمنعه (`transfer-to-cash-drawer` بيرفض فعليًا، والباقي
 * بيحذّر). لو تبع نطاق الرؤية، الإدارة وهي متفرجة على «كل الفروع مجمّعة»
 * يبقى الحارس شايف الرصيد المجمّع → **تقدر تصرف من فلوس فرع تاني**.
 * الرصيد المعروض بيتغيّر بالنطاق؛ الفلوس اللي تقدر تصرفها **لأ**.
 * @param sel {wallet_id?, wallet_type?, until?} — `until` (YYYY-MM-DD) = الرصيد
 *   **حتى نهاية اليوم ده** (للتقفيل الشهري: افتتاحي/ختامي الشهر بنفس المعادلة)
 */
function safeWalletBalance(db, sel) {
  sel = sel || {};
  const id = sel.wallet_id ? Number(sel.wallet_id) : null;
  const type = sel.wallet_type || 'cash';
  const until = sel.until || null;
  const UNTIL = (a) => `(@until IS NULL OR date(${a}.created_at) <= date(@until))`;
  const MINE = (a) => `${SAFE_ALIVE(a)} AND ${UNTIL(a)}`;   // بلا scope = فرع الجهاز وبس
  if (id) {
    const row = db.prepare(`
      SELECT ROUND(COALESCE(SUM(CASE
          WHEN st.type IN (${_q(SAFE.IN_TYPES)})  THEN st.amount
          WHEN st.type IN (${_q(SAFE.OUT_TYPES)}) THEN -st.amount
          WHEN st.type = '${SAFE.LEGACY_TRANSFER}' THEN -st.amount
          ELSE 0 END), 0)
        + COALESCE((SELECT SUM(t.amount) FROM safe_transactions t
                    WHERE ${MINE('t')} AND t.type = '${SAFE.LEGACY_TRANSFER}'
                      -- التحويل القديم الوارد بلا target_wallet_id بيتبع المحفظة الافتراضية من نوع
                      -- الهدف — نفس safeWalletBalances بالحرف (مراجعة Codex الجولة 4)
                      AND (t.target_wallet_id = @id
                           OR (t.target_wallet_id IS NULL AND t.target_wallet = @type
                               AND EXISTS(SELECT 1 FROM payment_wallets w WHERE w.id = @id AND w.type = @type
                                          AND w.is_default = 1 AND ${branchWhere('w')})))), 0), ${moneyDp()}) AS bal
      FROM safe_transactions st
      WHERE ${MINE('st')}
        AND (st.wallet_id = @id OR (st.wallet_id IS NULL AND st.wallet_type = @type
             AND EXISTS(SELECT 1 FROM payment_wallets w WHERE w.id = @id AND w.type = @type
                        AND w.is_default = 1 AND ${branchWhere('w')})))
    `).get({ id, type, until }) || {};
    return r2(row.bal);
  }
  // بلا id: إجمالي النوع (توافق مع الصفوف القديمة اللي wallet_id فيها NULL)
  const row = db.prepare(`
    SELECT ROUND(COALESCE(SUM(CASE
        WHEN st.type IN (${_q(SAFE.IN_TYPES)})  THEN st.amount
        WHEN st.type IN (${_q(SAFE.OUT_TYPES)}) THEN -st.amount
        WHEN st.type = '${SAFE.LEGACY_TRANSFER}' THEN -st.amount
        ELSE 0 END), 0)
      + COALESCE((SELECT SUM(t.amount) FROM safe_transactions t
                  WHERE ${MINE('t')} AND t.type = '${SAFE.LEGACY_TRANSFER}'
                    AND t.target_wallet = @type), 0), ${moneyDp()}) AS bal
    FROM safe_transactions st
    WHERE ${MINE('st')}
      AND (st.wallet_type = @type OR (st.wallet_type IS NULL AND @type = 'cash'))
  `).get({ type, until }) || {};
  return r2(row.bal);
}

/**
 * «الكاش في المحل» — السؤال اللي المستخدم جاي يسأله والسيستم كله ماكانش
 * بيجاوبه: رصيد الخزنة **+ درج الكاش المفتوح** (مبيعات اليوم اللي لسه
 * ما اتقفلش عليها شفت). قرار 1 في الخطة.
 * درج الكاش = حركات cash_ledger بعد آخر تقفيلة (كل المستخدمين).
 */
// ⚠️ **آخر تقفيلة بتتحسب لكل فرع لوحده** — مش تقفيلة واحدة عامة. لو أخدنا
//    أحدث تقفيلة في النظام كله وطبّقناها على دفاتر كل الفروع، فرع قفل
//    الساعة 11 بيبلع حركات فرع تاني لسه شغال (أو العكس) — والرقم الناتج
//    مايخصّش أي فرع. الاستعلام الفرعي مربوط بـ`cl.branch_id` فبيطلع صح
//    في الوضعين: فرع واحد أو الإدارة وهي بتجمّع.
function cashInShop(db, scope) {
  const safe = safeTotals(db, null, scope);
  const drawerRow = db.prepare(`
    SELECT COALESCE(SUM(CASE WHEN cl.kind = 'in' THEN cl.amount ELSE -cl.amount END), 0) AS total
    FROM cash_ledger cl
    WHERE ${branchWhere('cl', scope)}
      AND datetime(cl.created_at) > COALESCE(
            (SELECT MAX(datetime(sc.closed_at)) FROM shift_closings sc
             WHERE sc.branch_id = cl.branch_id),
            '0000-01-01 00:00:00')
  `).get() || {};
  const drawer = r2(drawerRow.total);
  // معلوماتي بس: أحدث تقفيلة جوه النطاق (مع أكتر من فرع مالهاش معنى واحد)
  const lastClosing = db.prepare(`
    SELECT MAX(datetime(sc.closed_at)) AS closed_at FROM shift_closings sc
    WHERE ${branchWhere('sc', scope)}
  `).get();
  const since = (lastClosing && lastClosing.closed_at) || null;
  return {
    safe_balance: safe.balance,
    drawer_balance: drawer,
    total: r2(safe.balance + drawer),
    drawer_since: since
  };
}

// ═══════════════════════════════════════════════════════════════════
// ═══════════════════════════════════════════════════════════════════
// 🔗 توأم رجل التحويل الداخلي القديمة (غير المربوطة)
// ═══════════════════════════════════════════════════════════════════
// التحويل الداخلي = رجلين (withdrawal + deposit) بـsub_type='internal_transfer'.
// من 2026-06-21 الرجلين بيتربطوا ببعض (reference_type='internal_transfer'
// + reference_id متبادل) والحذف بيشيلهم مع بعض. **الأرجل الأقدم من كده
// مش مربوطة** — وحذف واحدة منهم لوحدها بيسيب نص تحويل يتيم:
// `safeTotals` بيستبعد التحويلات الداخلية من الطرفين (على أساس إنها
// بتلغي بعض) بينما `safeWalletBalances` بيحسب كل رجل على محفظتها —
// فالإجمالي و«مجموع المحافظ» بيفترقوا بقيمة الرجل اليتيمة بالظبط.
// (اتمسكت عند عميل: رجل بنك اتحذفت 2026-05-10 → فرق 7,550 فضل 4 شهور.)
//
// الدالة دي بتلاقي التوأم من بصمة الإنشاء: الرجلين بيتكتبوا في معاملة
// واحدة فليهم نفس المبلغ ونفس الثانية (أو ثواني قليلة) ونوع معاكس، وكل
// واحدة بتشاور على محفظة التانية في target_wallet/target_wallet_id.
// بترجّع id التوأم الحيّ أو null. مالهاش نطاق رؤية: التوأم في نفس فرع الصف.
function safeTransferTwinId(db, row) {
  if (!row || row.sub_type !== 'internal_transfer') return null;
  // الرجل المربوطة ليها مسار الحذف بتاعها (reference_id) — مش شغلتنا
  if (row.reference_type === 'internal_transfer' && row.reference_id) return null;
  const opposite = row.type === 'withdrawal' ? 'deposit'
                 : row.type === 'deposit'    ? 'withdrawal' : null;
  if (!opposite) return null;
  const twin = db.prepare(`
    SELECT t.id FROM safe_transactions t
    WHERE t.id <> @id
      AND t.deleted_at IS NULL
      AND t.branch_id IS @branch
      AND t.sub_type = 'internal_transfer'
      AND t.type = @opposite
      AND t.amount = @amount
      AND NOT (t.reference_type = 'internal_transfer' AND t.reference_id IS NOT NULL)
      AND ABS(strftime('%s', t.created_at) - strftime('%s', @created_at)) <= 5
      -- المحفظة اللي التوأم كاتب إنه راح لها/جاي منها = محفظتنا، والعكس
      AND (@target_wallet_id IS NULL OR t.wallet_id IS @target_wallet_id)
      AND (@target_wallet IS NULL OR t.wallet_type IS @target_wallet)
      AND (t.target_wallet_id IS NULL OR t.target_wallet_id IS @wallet_id)
      AND (t.target_wallet IS NULL OR t.target_wallet IS @wallet_type)
    ORDER BY ABS(t.id - @id) LIMIT 1
  `).get({
    id: row.id, branch: row.branch_id == null ? null : row.branch_id,
    opposite, amount: row.amount, created_at: row.created_at,
    target_wallet_id: row.target_wallet_id == null ? null : row.target_wallet_id,
    target_wallet: row.target_wallet || null,
    wallet_id: row.wallet_id == null ? null : row.wallet_id,
    wallet_type: row.wallet_type || null
  });
  return twin ? twin.id : null;
}

// ═══════════════════════════════════════════════════════════════════
// 🚚 رصيد المورد — إعادة اشتقاق (قرار 7 في الخطة)
// ═══════════════════════════════════════════════════════════════════
// الرصيد **بيفضل عمود مخزّن** (قرار معماري قائم: الكتابة ذرّية تحت قفل
// واحد ومفيش إعادة حساب في كل قراءة). اللي كان ناقص هو **إعادة اشتقاق**
// نقارنه بيها — من غيرها أي انحراف بيصيب كل الشاشات معًا وبصمت.
//
// الاشتقاق = الافتتاحي + كل حركات supplier_transactions بإشارتها.
// ⚠️ إشارات الأنواع اتأكدت من مواضع الكتابة الفعلية في db.js مش من
// التخمين. أهم واحدة: `adjustment` بيتخزّن **بإشارته** (القيد اليدوي
// بيكتب `signedAmount`، واسترداد التسوية بيكتب `-settlementRefund`) —
// فبيتجمع زي ما هو. أول نسخة من الدالة دي كانت بتتوقع
// `adjustment_increase`/`adjustment_decrease` — وهما **مش موجودين
// أصلاً** — فكل قيد يدوي كان بيقع على ELSE 0 ويتجاهل.
// (فحص Phase 5 هو اللي كشفها: تسوية بـ100 خلّت المخزّن 1,000 والمشتق
//  1,100، وتقرير المطابقة بلّغ عنها فورًا. الحارس اشتغل.)
function supplierBalanceSQL(alias) {
  const A = alias || 's';
  return `(
    COALESCE(${A}.opening_balance, 0)
    + COALESCE((SELECT SUM(
        CASE
          -- 💰 «قبض من المورد» (account-receipt) بيكتب المخزّن before + amount —
          --    يعني القبض بيزوّد رصيد المورد عندنا (المورد بيسلّمنا فلوس/قيمة نسدّدها
          --    بعدين). الصيغة هنا كانت بتخصمه زي الصرف، فأي مورد شغله بالقبض والصرف
          --    (زي عميل «الكينج» 2026-09-07: 24 قبض بـ2,701,645 و35 صرف بـ1,890,650
          --    ورصيد مخزّن 810,995) كان بيطلع في القائمة والحسابات العامة −4,592,295.
          WHEN stx.type IN ('purchase', 'opening', 'receipt') THEN stx.amount
          -- ↩️ «مرتجع» و«سداد»: **بالقيمة المطلقة**. مسارات المرتجع الستة
          --    (أجهزة/إكسسوارات/قطع صيانة) كانت بتكتب -amount، وسداد التوريد
          --    السريع لقطع الصيانة كان بيكتب -paidAmount — فالصيغة دي كانت
          --    بتعكسهم: المرتجع بيزوّد المستحق للمورد بدل ما يخصمه. عميل
          --    2026-09-13: مورد مخزّنه 5,025 والقائمة بتقول 10,925 (مرتجع 2,950
          --    اتحسب مرتين بالعكس)، وتاني مخزّنه 0 والقائمة 800 (مرتجع 400).
          --    الكتابات اتوحّدت موجبة (Migration 169 بتطبّع القديم)، وABS هنا
          --    شبكة أمان لأي قيد قديم لسه بإشارته.
          WHEN stx.type IN ('payment', 'return') THEN -ABS(stx.amount)
          WHEN stx.type = 'adjustment' THEN stx.amount
          -- 🛒 البيع للمورد من نقطة البيع (Migration 159): البيعة الآجلة
          --    بتقلّل اللي إحنا مدينين له، والمرتجع بيرجّعه.
          --    ⚠️ من غير السطرين دول الحركتين بيقعوا على ELSE 0، فالمشتق
          --    يختلف عن المخزّن وتقرير المطابقة يبلّغ انحراف وهمي — زي
          --    ما حصل بالظبط مع نوع adjustment قبل كده.
          WHEN stx.type = 'sale' THEN -stx.amount
          WHEN stx.type = 'sale_return' THEN stx.amount
          ELSE 0
        END
      ) FROM supplier_transactions stx WHERE stx.supplier_id = ${A}.id), 0)
  )`;
}

/**
 * «المورد الحي» — الشرط الواحد اللي كل شاشة بتفلتر بيه قبل ما تجمع أرصدة
 * الموردين. الأرشفة (`suppliers-delete`) بتكتب `is_active = 0` و`deleted_at`
 * مع بعض، والصفوف القديمة `is_active` فيها NULL = حيّة.
 * ⚠️ صفحة الموردين كانت بتفلتر المؤرشفين والحسابات العامة **لأ** — فكارت
 *    «مستحق الموردين» كان بيقول رقم غير «المستحقات» في صفحة الموردين لو
 *    فيه مورد مؤرشف عليه رصيد. الشرط هنا بيخلّي الاتنين على نفس المجموعة.
 */
function supplierLiveWhere(alias) {
  const A = alias || 's';
  return `(COALESCE(${A}.is_active, 1) = 1 AND ${A}.deleted_at IS NULL)`;
}

/**
 * مفاتيح المصروف اللي بتتشحن للكلاينت (`expense_keys` في safe-balance
 * وexpenses-summary) — الصفحات بتصنّف صفوفها بيها.
 * ⚠️ لازم تطابق `safeExpenseWhere` بالحرف: القايمة الثابتة **+ فئات المستخدم**
 *    من `expense_categories`. لو اتشحنت الثابتة لوحدها، السيرفر بيقول
 *    «مصروف» والصفحة بتقول «مش مصروف» لنفس الصف.
 */
function expenseKeys(db) {
  let user = [];
  try { user = db.prepare('SELECT name FROM expense_categories').all().map(r => String(r.name).trim()); }
  catch (_) {}
  return Array.from(new Set([...SAFE.EXPENSE_KEYS, ...user]));
}

/**
 * مفاتيح مسحوبات المالك اللي بتتشحن للكلاينت (`owner_withdrawal_keys`) —
 * قائمة الدخل في التقارير بتستبعدها من المصروفات التشغيلية بنفس منطق
 * `ownerWithdrawalWhere`: الثابتة + فئات المستخدم من نوع owner_withdrawal.
 */
function ownerWithdrawalKeys(db) {
  let user = [];
  try {
    user = db.prepare("SELECT name FROM expense_categories WHERE kind = 'owner_withdrawal'").all()
      .map(r => String(r.name).trim());
  } catch (_) {}
  return Array.from(new Set([...SAFE.OWNER_WITHDRAWAL_KEYS, ...user]));
}

module.exports = {
  EXPR, statsSelect, groupedStatsSelect, finalize, mergeStats, isoDate,
  // دلالة الخزينة (Phase 2)
  SAFE, SAFE_ALIVE, safeExpenseWhere, ownerWithdrawalWhere, profitExpenseWhere, expenseKeys, ownerWithdrawalKeys, safeFlowSelect, safeTotals,
  safeWalletBalances, safeWalletBalance, cashInShop, safeTransferTwinId,
  // نطاق الفرع (للاستعلامات اللي بتتبني في db.js على نفس الجداول)
  branchWhere,
  // المورد
  supplierBalanceSQL, supplierLiveWhere
};

