// 📅 DAILY + MONTHLY REPORT - التقرير اليومي والتقرير الشهري
// ───────────────────────────────────────────────────────────────
// الاتنين بيشتغلوا على **نفس** دوال التحميل والبناء والرسم والطباعة والتصدير بمدى (from,to):
//   اليومي: يوم واحد (from = to)   |   الشهري: أول الشهر لآخره.
// الفرق كله في `_DR_MODES` (معرّفات العناصر وبادئة الـids): جسم الشهري نسخة مولّدة وقت
// التحميل من جسم اليومي (ids بتبدأ بـ`mr` بدل `dr`) عشان ما نكررش الـHTML.
// ═══════════════════════════════════════════════════════════════

const _DR_MODES = {
  day:   { kind: 'day',   p: 'dr', pickerId: 'dailyReportDate',    labelId: 'dailyReportDayLabel',   contentId: 'dailyReportContent' },
  month: { kind: 'month', p: 'mr', pickerId: 'monthlyReportMonth', labelId: 'monthlyReportDayLabel', contentId: 'monthlyReportContent' },
};
// آخر نموذج اتبنى + آخر قيمة اتحمّلت لكل وضع
const _drState = { day: { model: null, loadedFor: null }, month: { model: null, loadedFor: null } };

const _drPad = (n) => String(n).padStart(2, '0');
const _drIsoDate = (d) => `${d.getFullYear()}-${_drPad(d.getMonth() + 1)}-${_drPad(d.getDate())}`;
const _drIsoMonth = (d) => `${d.getFullYear()}-${_drPad(d.getMonth() + 1)}`;

// Initialize pickers (اليوم الحالي / الشهر الحالي) + نسخ جسم التقرير للتقرير الشهري
document.addEventListener('DOMContentLoaded', () => {
  const today = new Date();
  const picker = document.getElementById('dailyReportDate');
  if (picker) picker.value = _drIsoDate(today);
  const mPicker = document.getElementById('monthlyReportMonth');
  if (mPicker) mPicker.value = _drIsoMonth(today);

  const src = document.getElementById('dailyReportBody');
  const dst = document.getElementById('monthlyReportBody');
  if (src && dst) {
    dst.innerHTML = src.innerHTML
      .replace(/id="dailyReport/g, 'id="monthlyReport')
      .replace(/id="dr/g, 'id="mr')
      .replace(/<th>الوقت<\/th>/g, '<th>التاريخ والوقت</th>')
      .replace('التذاكر المُسلَّمة اليوم', 'التذاكر المُسلَّمة في الشهر')
      .replace(/اختر يوم واضغط "عرض التقرير"/g, 'اختر شهر واضغط "عرض التقرير"');
  }
});

// Shift date by +/- days
function shiftDailyDate(delta) {
  const picker = document.getElementById('dailyReportDate');
  if (!picker || !picker.value) return;
  const d = new Date(picker.value + 'T00:00:00');
  d.setDate(d.getDate() + delta);
  picker.value = _drIsoDate(d);
  loadDailyReport();
}

// Shift month by +/- months
function shiftMonthlyDate(delta) {
  const picker = document.getElementById('monthlyReportMonth');
  if (!picker || !picker.value) return;
  const [y, m] = picker.value.split('-').map(Number);
  picker.value = _drIsoMonth(new Date(y, m - 1 + delta, 1));
  loadMonthlyReport();
}

// مدى التقرير من قيمة الخانة: يوم → (يوم، يوم)، شهر → (أول يوم، آخر يوم)
function _drRange(mode, value) {
  if (mode.kind !== 'month') return { from: value, to: value };
  const [y, m] = value.split('-').map(Number);
  return { from: `${y}-${_drPad(m)}-01`, to: `${y}-${_drPad(m)}-${_drPad(new Date(y, m, 0).getDate())}` };
}

// العنوان اللي بيظهر للمستخدم: «الأحد، ١ ديسمبر ٢٠٢٦» / «ديسمبر ٢٠٢٦»
function _drLabel(mode, value) {
  if (mode.kind === 'month') {
    const [y, m] = value.split('-').map(Number);
    return new Date(y, m - 1, 1).toLocaleDateString('ar-EG-u-nu-latn', { month: 'long', year: 'numeric' });
  }
  return new Date(value + 'T00:00:00').toLocaleDateString('ar-EG-u-nu-latn', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' });
}

// 💰 صافي تكلفة تذكرة الصيانة **بعد الخصم** — نفس صيغة الباك اند وصفحة الصيانة
//    (computeTicketCost في repairs.js). التقارير كانت بتاخد الإجمالي قبل الخصم فبتضخّم الإيراد.
// Helper: التاريخ جوّه المدى (from..to شاملين الطرفين). اليومي: from = to فبقى نفس مقارنة اليوم الواحد.
function _drInRange(dateStr, from, to) {
  if (!dateStr) return false;
  const d = (dateStr.includes('T') ? dateStr.split('T')[0] : dateStr.split(' ')[0]).trim();
  return d >= from && d <= to;
}

// Helper: extract time from date string
function _drExtractTime(dateStr) {
  if (!dateStr) return '-';
  try {
    const dt = new Date(dateStr);
    return dt.toLocaleTimeString('ar-EG-u-nu-latn', { hour: '2-digit', minute: '2-digit' });
  } catch(e) { return '-'; }
}

// الشهري: التاريخ والوقت («٠٣/١٢ ١٤:٠٥») عشان الصفوف من أيام مختلفة
function _drExtractDateTime(dateStr) {
  if (!dateStr) return '-';
  const dt = new Date(dateStr);
  if (isNaN(dt.getTime())) return '-';
  return `${_drPad(dt.getDate())}/${_drPad(dt.getMonth() + 1)} ${_drExtractTime(dateStr)}`;
}

// الراوتات اللي ليها سقف صفوف في السيرفر (safe-transactions: 1000، purchases: 1000) —
// على شهر ممكن تتقص في صمت، فبنقراها صفحة صفحة (200) لحد ما تخلص.
async function _drFetchAllPages(base, rowsOf, hasNextOf) {
  const out = [];
  for (let page = 1; page <= 500; page++) {
    const res = await fetch(`${base}${base.includes('?') ? '&' : '?'}page=${page}&limit=200&pageSize=200`)
      .then(r => (r.ok ? r.json() : null)).catch(() => null);
    if (!res) break;
    out.push(...rowsOf(res));
    if (!hasNextOf(res)) break;
  }
  return out;
}

function loadDailyReport() { return _drLoad(_DR_MODES.day); }
function loadMonthlyReport() { return _drLoad(_DR_MODES.month); }

async function _drLoad(mode) {
  const isMonth = mode.kind === 'month';
  const picker = document.getElementById(mode.pickerId);
  if (!picker || !picker.value) {
    showToast(isMonth ? 'اختر شهر أولاً' : 'اختر يوم أولاً', 'warning');
    return;
  }
  const selectedDate = picker.value;
  const { from, to } = _drRange(mode, selectedDate);
  const dayFormatted = _drLabel(mode, selectedDate);

  // Show day label
  const dayLabel = document.getElementById(mode.labelId);
  if (dayLabel) {
    dayLabel.textContent = isMonth ? `التقرير الشهري — ${dayFormatted}` : dayFormatted;
    dayLabel.style.display = 'block';
  }

  showToast(isMonth ? `جاري تحميل التقرير الشهري — ${dayFormatted}...` : `جاري تحميل تقرير يوم ${dayFormatted}...`, 'info');

  try {
    // ═══ Fetch all data in parallel ═══
    // ⚠️ كان سطر واحد `fetch('elos-db://inventory')` بيسحب **جدول الأجهزة كله**
    //    عشان يفلتر منه في المتصفح صفوف يوم واحد. بقى نداءين مفلترين على
    //    السيرفر (`sold_from/to` و`purchased_from/to`) — التقرير محتاج
    //    المجموعتين دول بس.
    const [
      soldRes, boughtRes, accSalesRes, accPurchasesRes, repPartsPosSalesRes,
      repPartsSalesRes, repPartsPurchasesRes, repairsRes, cashflowRes, devPurchasesRes, damagedRes, ticketDamagedRes
    ] = await Promise.all([
      fetch(`elos-db://inventory?sold_from=${from}&sold_to=${to}&limit=100000`).then(r => r.ok ? r.json() : []).catch(() => []),
      fetch(`elos-db://inventory?purchased_from=${from}&purchased_to=${to}&limit=100000`).then(r => r.ok ? r.json() : []).catch(() => []),
      fetch(`elos-db://accessory-movements?type=sale&from=${from}&to=${to}`).then(r => r.ok ? r.json() : []).catch(() => []),
      fetch(`elos-db://accessory-movements?type=purchase&from=${from}&to=${to}`).then(r => r.ok ? r.json() : []).catch(() => []),
      // ⚠️ الراوت ده سقفه الافتراضي 100 صف — يوم فيه أكتر كان بيقص الجدول في صمت
      fetch(`elos-db://repair-parts-pos-sales?from=${from}&to=${to}&limit=100000`).then(r => r.ok ? r.json() : []).catch(() => []),
      fetch(`elos-db://repair-parts-sales?from=${from}&to=${to}`).then(r => r.ok ? r.json() : []).catch(() => []),
      fetch(`elos-db://repair-parts-purchases?from=${from}&to=${to}`).then(r => r.ok ? r.json() : []).catch(() => []),
      // الشهري: السقف 5000 ممكن يتعدّى في شهر زحمة → بنرفعه (الراوت نفسه سقفه الافتراضي 10000)
      fetch(`elos-db://repairs?from=${from}&to=${to}&date_mode=activity&limit=${isMonth ? 100000 : 5000}`).then(r => r.ok ? r.json() : []).catch(() => []),
      // ⚠️ safe-transactions سقفه 1000 صف من غير page — في الشهري بنقراه بالصفحات
      isMonth
        ? _drFetchAllPages(`elos-db://safe-transactions?from=${from}&to=${to}`, r => r.transactions || [], r => !!r.pagination?.has_next)
        : fetch(`elos-db://safe-transactions?from=${from}&to=${to}`).then(r => r.ok ? r.json() : []).catch(() => []),
      // 👤 الزبون اللي اتشرى منه الجهاز: `inventory` بقى بيرجّع المورد المربوط
      //    (supplier_name/phone) والاسم المكتوب (source_name)، بس الشراء من زبون
      //    مابيكتبش اسمه ولا تليفونه على الجهاز — دول في سجل الشراء (`purchases`) بس.
      //    لو المستخدم مالوش صلاحية المشتريات بيرجع فاضي والخانة بتقع على «المصدر».
      isMonth
        ? _drFetchAllPages(`elos-db://purchases?from=${from}&to=${to}`, r => r.data || [], r => !!r.pagination?.hasNext)
        : fetch(`elos-db://purchases?from=${from}&to=${to}`).then(r => r.ok ? r.json() : []).catch(() => []),
      // 🗑️ سجل الهالك (يدوي + مرتجع تالف + عجز جرد). null لو الراوت وقع/مفيش صلاحية مخزون.
      fetch(`elos-db://damaged-items?from=${from}&to=${to}`).then(r => r.ok ? r.json() : null).catch(() => null),
      // 🗑️ قطع الغيار اللي اتلفت على تذاكر صيانة (مش في سجل الهالك) — بتاريخ تسجيل التلف
      fetch(`elos-db://repairs/damaged-parts?from=${from}&to=${to}`).then(r => r.ok ? r.json() : null).catch(() => null)
    ]);

    // ═══ Process Devices (sold on this day) ═══
    // الفلترة بقت على السيرفر — الفلتر المحلي فضل **حارس** بس (لو الراوت
    // القديم بلا فلاتر اتنادى من مسار تاني، الشرط لسه بيقفل الفرق).
    const unwrap = (res) => Array.isArray(res) ? res : (res.devices || res.inventory || []);
    const soldDevices = unwrap(soldRes).filter(d => d.status === 'sold' && _drInRange(d.sale_date, from, to));

    // ═══ Process Accessory Sales ═══
    const accSales = Array.isArray(accSalesRes) ? accSalesRes : (accSalesRes.movements || []);

    // ═══ Process Accessory Purchases ═══
    const accPurchases = Array.isArray(accPurchasesRes) ? accPurchasesRes : (accPurchasesRes.movements || []);

    // ═══ Process Repair Parts POS Sales ═══
    const rpPosSales = Array.isArray(repPartsPosSalesRes) ? repPartsPosSalesRes : (repPartsPosSalesRes.sales || []);

    // ═══ Process Repair Parts Sales (maintenance) ═══
    const rpSales = Array.isArray(repPartsSalesRes) ? repPartsSalesRes : (repPartsSalesRes.sales || []);

    // ═══ Process Repair Parts Purchases ═══
    const rpPurchases = Array.isArray(repPartsPurchasesRes) ? repPartsPurchasesRes : (repPartsPurchasesRes.purchases || []);

    // ═══ Process Devices Purchased on this day ═══
    const purchasedDevices = unwrap(boughtRes).filter(d => _drInRange(d.purchase_date || d.created_at, from, to) && d.purchase_cost > 0);

    // ═══ Process Repairs ═══
    // 📅 إيراد الصيانة بيتحقق **عند التسليم** مش عند فتح التذكرة — فتقرير اليوم
    //    بيحسب التذاكر اللي **اتسلّمت** في اليوم ده (زي المبيعات بالظبط).
    //    التذاكر اللي اتفتحت النهاردة بتتعرض كعدّاد منفصل (نشاط استلام) بدون إيراد.
    const allRepairs = Array.isArray(repairsRes) ? repairsRes : (repairsRes.tickets || repairsRes.repairs || []);
    const dayRepairs = allRepairs.filter(r => r.delivered_at && _drInRange(r.delivered_at, from, to));
    const dayRepairsOpened = allRepairs.filter(r => _drInRange(r.created_at, from, to));

    // ═══ Process Cashflow ═══
    const allCashflow = Array.isArray(cashflowRes) ? cashflowRes : (cashflowRes.transactions || []);

    // ═══ Process Damaged (الهالك) ═══
    // صفوف موحّدة (created_at, kind_label, name, qty, unit_cost, loss, reason, where, by).
    // هالك قطع التذاكر (repair_ticket_parts بحالة damaged) من راوته بنفس الشكل الموحّد.
    // ⚠️ خسارته **داخلة أصلًا** في تكلفة قطع التذكرة (parts_cost) — معروضة هنا للعلم، ما تتطرحش تاني.
    const damagedRows = ElosDailyReport.damagedRowsFromItems(damagedRes && damagedRes.items);
    ((ticketDamagedRes && ticketDamagedRes.items) || []).forEach(x => {
      const ch = x.charged_to === 'technician' && x.damage_charge
        ? `خصم على الفني ${x.damage_charge.employee_name || ''}: ${_drMoney(x.damage_charge.amount)}` : 'هالك على المحل';
      damagedRows.push({
        created_at: x.damaged_at, kind_label: 'قطعة غيار (تذكرة صيانة)', name: x.part_name || '-',
        qty: Number(x.qty) || 0, unit_cost: Number(x.unit_cost) || 0, loss: Number(x.loss) || 0,
        reason: `${ch} — داخلة في تكلفة الصيانة`, where: x.ticket_no ? `تذكرة ${x.ticket_no}` : '', by: x.recorded_by || x.technician_name || '',
      });
    });
    damagedRows.sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || '')));
    const damagedLoss = damagedRows.reduce((s, r) => s + (Number(r.loss) || 0), 0);

    // ═══ CALCULATE KPIs ═══
    // Sales
    // ✅ F-discount: طرح الخصم من إيراد الجهاز (اتساقاً مع تقرير الأرباح)
    const deviceSalesRevenue = soldDevices.reduce((s, d) => s + ((parseFloat(d.sell_price) || 0) - (parseFloat(d.discount) || 0)), 0);
    const deviceSalesCost = soldDevices.reduce((s, d) => s + (parseFloat(d.purchase_cost) || 0), 0);
    // ✅ F3: خصم المرتجعات الجزئية | F4: تفضيل لقطة التكلفة cost_at_sale
    const accSalesRevenue = accSales.reduce((s, a) => {
      const qty = Math.abs(parseFloat(a.quantity) || 0);
      const gross = parseFloat(a.total_price) || (qty * (parseFloat(a.unit_price) || 0));
      return s + (gross - (parseFloat(a.refund_amount) || 0));
    }, 0);
    const accSalesCost = accSales.reduce((s, a) => {
      const qty = Math.abs(parseFloat(a.quantity) || 0);
      const netQty = Math.max(0, qty - (parseFloat(a.returned_quantity) || 0));
      return s + (netQty * (parseFloat(a.cost_at_sale ?? a.purchase_price) || 0));
    }, 0);
    const rpPosSalesRevenue = rpPosSales.reduce((s, r) => s + ((parseFloat(r.total_price) || 0) - (parseFloat(r.refund_amount) || 0)), 0);
    const rpPosSalesCost = rpPosSales.reduce((s, r) => {
      const qty = parseFloat(r.quantity) || 1;
      const netQty = Math.max(0, qty - (parseFloat(r.returned_quantity) || 0));
      return s + (parseFloat(r.cost_price) || 0) * netQty;
    }, 0);

    // ═══ إجماليات المبيعات: من المصدر الكانوني مش من حساب الكلاينت ═══
    // ⚠️ الجمع اللي تحت كان بيدي **رقم تاني** عن صفحة المبيعات والأرباح لنفس
    //    اليوم، لتلات أسباب في الأجهزة تحديدًا: التكلفة بتتقرا من `purchase_cost`
    //    **الحي** بدل لقطة `cost_at_sale` (فتعديل تكلفة جهاز بعد بيعه بيغيّر ربح
    //    يوم قديم)، والرسوم الإضافية مش داخلة الإيراد، والمصدر أصلاً جدول
    //    `inventory` كامل مسحوب للمتصفح. `sales-general-stats` بيلخّص الأربع
    //    مصادر بشظايا `db/stats.js` نفسها اللي صفحة المبيعات بتستخدمها.
    let salesAgg = null;
    try {
      const aggRes = await fetch(`elos-db://sales-general-stats?from=${from}&to=${to}`);
      if (aggRes.ok) salesAgg = await aggRes.json();
    } catch (e) { Logger.warn?.('[DAILY] sales-general-stats غير متاح — وقعنا على الحساب المحلي', e); }

    // الحساب المحلي فضل **fallback معلَن** بس: لو الـendpoint وقع، الأرقام
    // بترجع للسلوك القديم بدل ما الصفحة تفضل فاضية.
    const localSalesRevenue = deviceSalesRevenue + accSalesRevenue + rpPosSalesRevenue;
    const localSalesCost = deviceSalesCost + accSalesCost + rpPosSalesCost;

    // ⚠️ **ممنوع نستخدم إجمالي `sales-general-stats` كما هو هنا.** الراوت بيدمج
    //    **أربع** مصادر: أجهزة + إكسسوار + قطع POS + **قطع غيار التذاكر**.
    //    وكارت «إيراد الصيانة» في التقرير اليومي بيحسب `repairNetTotal` اللي
    //    شامل القطع أصلاً — فالإجمالي المدموج كان هيعدّ قطع التذاكر **مرتين**
    //    في إيراد اليوم. بناخد الثلاثة من `by_type` والصيانة تفضل كارتها.
    const pick = (kinds) => (salesAgg?.by_type || [])
      .filter(t => kinds.includes(t.kind))
      .reduce((a, t) => ({
        revenue: a.revenue + (Number(t.revenue) || 0),
        cost: a.cost + (Number(t.cost) || 0),
        count: a.count + (Number(t.count) || 0)
      }), { revenue: 0, cost: 0, count: 0 });
    const agg3 = salesAgg ? pick(['device', 'accessory', 'repair_pos']) : null;

    const totalSalesRevenue = agg3 ? agg3.revenue : localSalesRevenue;
    const totalSalesCost = agg3 ? agg3.cost : localSalesCost;
    const totalSalesProfit = (agg3 ? agg3.revenue - agg3.cost : localSalesRevenue - localSalesCost);
    const totalSalesCount = agg3 ? agg3.count
      : (soldDevices.length + accSales.length + rpPosSales.length);
    const profitMargin = totalSalesRevenue > 0 ? ((totalSalesProfit / totalSalesRevenue) * 100).toFixed(1) : 0;

    // Purchases
    const devicePurchasesCost = purchasedDevices.reduce((s, d) => s + (parseFloat(d.purchase_cost) || 0), 0);
    const accPurchasesCost = accPurchases.reduce((s, a) => {
      const qty = Math.abs(parseFloat(a.quantity) || 0);
      return s + (parseFloat(a.total_price) || (qty * (parseFloat(a.unit_price) || 0)));
    }, 0);
    const rpPurchasesCost = rpPurchases.reduce((s, r) => s + (parseFloat(r.total_cost) || parseFloat(r.total_price) || 0), 0);
    const totalPurchasesCost = devicePurchasesCost + accPurchasesCost + rpPurchasesCost;
    const totalPurchasesCount = purchasedDevices.length + accPurchases.length + rpPurchases.length;

    // Repairs - التكلفة الفعلية **بعد الخصم** (نفس صيغة الباك اند وصفحة الصيانة)
    const repairsRevenue = dayRepairs.reduce((s, r) => s + repairNetTotal(r), 0);
    const repairsPartsCost = dayRepairs.reduce((s, r) => s + (parseFloat(r.parts_cost) || 0), 0);
    const repairsProfit = repairsRevenue - repairsPartsCost;

    // Cashflow - المبالغ مخزنة كقيم موجبة، النوع يحدد الاتجاه
    const cashIn = allCashflow.filter(t => t.type === 'deposit' || t.type === 'sale').reduce((s, t) => s + (parseFloat(t.amount) || 0), 0);
    const cashOut = allCashflow.filter(t => t.type === 'withdrawal' || t.type === 'expense' || t.type === 'purchase').reduce((s, t) => s + (parseFloat(t.amount) || 0), 0);
    const expenses = allCashflow.filter(t => reportIsExpenseTx(t));
    const totalExpenses = expenses.reduce((s, t) => s + (parseFloat(t.amount) || 0), 0);
    const netCashflow = cashIn - cashOut;

    // ═══ UPDATE KPI CARDS ═══
    // صافي الربح = أرباح المبيعات + أرباح الصيانة
    const totalDayProfit = totalSalesProfit + repairsProfit;
    const totalDayRevenue = totalSalesRevenue + repairsRevenue;
    const totalProfitMargin = totalDayRevenue > 0 ? ((totalDayProfit / totalDayRevenue) * 100).toFixed(1) : 0;

    // ═══ النموذج الواحد: الشاشة والطباعة والـPDF والـExcel كلهم من هنا ═══
    // (js/daily-report-excel.js) — قبل كده الطباعة والـPDF كانوا بيقشّروا الـDOM،
    // ولو المستخدم غيّر التاريخ من غير «عرض التقرير» كانوا بيطبعوا يوم بعنوان يوم تاني.
    const devPurchases = Array.isArray(devPurchasesRes) ? devPurchasesRes
      : (devPurchasesRes.purchases || devPurchasesRes.data || devPurchasesRes.rows || []);
    const model = ElosDailyReport.buildModel({
      date: selectedDate, soldDevices, accSales, rpPosSales, purchasedDevices, accPurchases, rpPurchases,
      devicePurchases: devPurchases, dayRepairs, cashflow: allCashflow, expenses,
      kpis: {
        salesRevenue: totalSalesRevenue, salesCost: totalSalesCost, salesProfit: totalSalesProfit, salesCount: totalSalesCount,
        repairsRevenue, repairsProfit, repairsDelivered: dayRepairs.length, repairsOpened: dayRepairsOpened.length,
        dayProfit: totalDayProfit, profitMargin: totalProfitMargin,
        purchasesCost: totalPurchasesCost, purchasesCount: totalPurchasesCount,
        expenses: totalExpenses, expensesCount: expenses.length,
        cashIn, cashOut, netCashflow,
        // الهالك بند معروض لوحده — مش داخل في صافي الربح (dayProfit)
        damagedLoss, damagedCount: damagedRows.length,
      },
      damaged: damagedRows, kind: mode.kind, label: dayFormatted, from, to,
    }, {
      specLine: (d) => (typeof window.deviceSpecLine === 'function' ? window.deviceSpecLine(d) : ''),
      timeOf: isMonth ? _drExtractDateTime : _drExtractTime,
      statusLabel: (s) => (typeof getRepairStatusLabel === 'function' ? getRepairStatusLabel(s) : (s || '-')),
      repairNet: repairNetTotal,
    });
    model.dayFormatted = dayFormatted;
    model.damagedUnavailable = !damagedRes; // الراوت وقع أو مفيش صلاحية مخزون — ما نقولش «مفيش هالك» غلط
    _drState[mode.kind].model = model;
    _renderDailyReport(model);

    // Show content
    const content = document.getElementById(mode.contentId);
    if (content) content.style.display = 'block';

    _drState[mode.kind].loadedFor = selectedDate;
    showToast(isMonth ? `تم تحميل التقرير الشهري — ${dayFormatted}` : `تم تحميل تقرير يوم ${dayFormatted}`, 'success');

  } catch (error) {
    Logger.error('Error loading daily/monthly report:', error);
    showToast(isMonth ? 'خطأ في تحميل التقرير الشهري' : 'خطأ في تحميل التقرير اليومي', 'error');
  }
}

// 📅 تحميل تلقائي عند فتح التاب — التاب كان بيفتح فاضي (كله أصفار) لحد ما
// المستخدم يضغط «عرض التقرير»، وده كان بيتقري غلط كإن اليوم مفيهوش شغل.
// بيحمّل مرة واحدة لكل تاريخ — تبديل التابات رايح-جاي مش بيعيد التحميل.
function _drEnsureLoaded(mode) {
  const picker = document.getElementById(mode.pickerId);
  if (picker?.value && picker.value !== _drState[mode.kind].loadedFor) _drLoad(mode);
}
function ensureDailyReportLoaded() { _drEnsureLoaded(_DR_MODES.day); }
function ensureMonthlyReportLoaded() { _drEnsureLoaded(_DR_MODES.month); }

// ═══════════════════════════════════════════════════════════════
// 🧾 رسم التقرير من النموذج (ElosDailyReport.buildModel)
// ───────────────────────────────────────────────────────────────
// العميل كان بيقول «مفيش أسماء ولا سيريال ولا مساحة ولا بطارية في التقرير»:
// تحت اسم كل جهاز سطر باهت بالمواصفات (deviceSpecLine — نفس سطر الفاتورة) +
// الـIMEI، وتحت اسم العميل/المورد تليفونه. سطر مش أعمدة زيادة عشان الجدول
// يفضل مقروء — والتفاصيل كاملة في أعمدة حقيقية في الـExcel.
// الستايل inline عشان نافذة الطباعة والـPDF (اللي بياخدوا الجدول زي ما هو) يشوفوه.
// ═══════════════════════════════════════════════════════════════
const _drEsc = (v) => (window.escapeHtml ? window.escapeHtml(v == null ? '' : String(v)) : String(v == null ? '' : v));
const _drSub = (text) => (text ? `<div class="dr-subline" style="font-size:11px;color:var(--text-secondary,#6b7280);margin-top:2px;line-height:1.5;white-space:normal;word-break:break-word;">${_drEsc(text)}</div>` : '');
const _drKindBadge = {
  device: '<span style="background:rgba(59,130,246,0.15);color:#3b82f6;padding:2px 8px;border-radius:10px;font-size:11px;">جهاز</span>',
  accessory: '<span style="background:rgba(168,85,247,0.15);color:#a855f7;padding:2px 8px;border-radius:10px;font-size:11px;">إكسسوار</span>',
  part: '<span style="background:rgba(249,115,22,0.15);color:#f97316;padding:2px 8px;border-radius:10px;font-size:11px;">قطعة غيار</span>',
};
// سطر الصنف: المواصفات + IMEI (للجهاز)، الفئة/الباركود (للإكسسوار والقطعة)
function _drItemCell(r) {
  const imei = r.kind === 'device' && (r.imei1 || r.imei2)
    ? 'IMEI: ' + [r.imei1, r.imei2].filter(Boolean).join(' / ') : '';
  const sub = [r.spec, imei].filter(Boolean).join(' · ');
  return `<td style="min-width:160px;max-width:300px;white-space:normal;"><div style="font-weight:600;">${_drEsc(r.name)}</div>${_drSub(sub)}</td>`;
}
function _drPartyCell(name, sub) {
  return `<td style="white-space:normal;">${name ? _drEsc(name) : '-'}${_drSub(sub)}</td>`;
}
const _drMoney = (v) => fmtMoney(v, { abbrev: false });
const _drProfitTd = (p) => `<td style="color:${p >= 0 ? '#22c55e' : '#ef4444'};font-weight:700;">${_drMoney(p)}</td>`;

function _renderDailyReport(m) {
  const k = m.kpis;
  const isMonth = m.kind === 'month';
  const p = isMonth ? 'mr' : 'dr';            // بادئة ids الجسم (اليومي dr، الشهري mr)
  const when = isMonth ? 'في هذا الشهر' : 'في هذا اليوم';
  const el = (suffix) => document.getElementById(p + suffix);
  const set = (id, text) => { const el = document.getElementById(id); if (el) el.textContent = text; };
  set(p + 'TotalSales', _drMoney(k.salesRevenue));
  set(p + 'SalesCount', k.salesCount + ' عملية بيع');
  set(p + 'TotalProfit', _drMoney(k.dayProfit));
  const profitEl = el('TotalProfit');
  if (profitEl) profitEl.style.color = k.dayProfit >= 0 ? 'var(--success, #22c55e)' : 'var(--danger, #ef4444)';
  set(p + 'ProfitMargin', `هامش ${k.profitMargin}%`);
  set(p + 'TotalPurchases', _drMoney(k.purchasesCost));
  set(p + 'PurchasesCount', k.purchasesCount + ' عملية شراء');
  set(p + 'RepairsRevenue', _drMoney(k.repairsRevenue));
  set(p + 'RepairsCount', k.repairsDelivered + ' تذكرة مُسلَّمة' + (k.repairsOpened ? ` · ${k.repairsOpened} استلام جديد` : ''));
  set(p + 'TotalExpenses', _drMoney(k.expenses));
  set(p + 'ExpensesCount', k.expensesCount + ' مصروف');
  set(p + 'NetCashflow', _drMoney(k.netCashflow));
  const cfEl = el('NetCashflow');
  if (cfEl) cfEl.style.color = k.netCashflow >= 0 ? 'var(--success, #22c55e)' : 'var(--danger, #ef4444)';
  set(p + 'CashflowDesc', `داخل: ${_drMoney(k.cashIn)} | خارج: ${_drMoney(k.cashOut)}`);
  set(p + 'DamagedLoss', _drMoney(k.damagedLoss || 0));
  set(p + 'DamagedCount', (k.damagedCount || 0) + ' بند');

  // ═══ SALES TABLE ═══
  const salesRows = m.sales.map((r, i) => `<tr>
        <td>${i + 1}</td>
        <td>${_drKindBadge[r.kind] || _drEsc(r.kindLabel)}</td>
        ${_drItemCell(r)}
        <td>${r.qty}</td>
        <td>${_drMoney(r.price)}</td>
        <td>${_drMoney(r.cost)}</td>
        ${_drProfitTd(r.profit)}
        ${_drPartyCell(r.party, r.phone)}
        <td>${_drEsc(r.time)}</td>
      </tr>`);
  el('SalesTableBody').innerHTML = salesRows.length > 0 ? salesRows.join('') :
    `<tr><td colspan="9" class="empty-state">لا توجد مبيعات ${when}</td></tr>`;
  set(p + 'SalesBadge', m.sales.length + ' عملية');

  // ═══ PURCHASES TABLE ═══
  const purchRows = m.purchases.map((r, i) => {
    // الاسم فوق، وتحته التليفون + المصدر لو بيقول حاجة زيادة عن الاسم («شراء من زبون · …»)
    // «فاتورة مشتريات · اسم المورد» — الاسم ظاهر فوق أصلاً، فالسطر الصغير بياخد نوع المصدر بس
    let srcExtra = r.source && r.source !== r.party ? String(r.source) : '';
    if (srcExtra && r.party) {
      const tail = ' · ' + r.party;
      if (srcExtra.endsWith(tail)) srcExtra = srcExtra.slice(0, -tail.length);
    }
    return `<tr>
        <td>${i + 1}</td>
        <td>${_drKindBadge[r.kind] || _drEsc(r.kindLabel)}</td>
        ${_drItemCell(r)}
        <td>${r.qty}</td>
        <td>${_drMoney(r.cost)}</td>
        ${_drPartyCell(r.party || r.source, [r.phone, r.party ? srcExtra : ''].filter(Boolean).join(' · '))}
        <td>${_drEsc(r.time)}</td>
      </tr>`;
  });
  el('PurchasesTableBody').innerHTML = purchRows.length > 0 ? purchRows.join('') :
    `<tr><td colspan="7" class="empty-state">لا توجد مشتريات ${when}</td></tr>`;
  set(p + 'PurchasesBadge', m.purchases.length + ' عملية');

  // ═══ REPAIRS TABLE ═══
  const repairRows = m.repairs.map((r, i) => `<tr>
        <td>${i + 1}</td>
        <td style="font-weight:700;font-family:monospace;">${_drEsc(r.ticket)}</td>
        ${_drPartyCell(r.customer, r.phone)}
        <td style="white-space:normal;">${_drEsc(r.device)}${_drSub(r.imei ? 'IMEI/S.N: ' + r.imei : '')}</td>
        <td style="max-width:200px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" title="${_drEsc(r.issue)}">${_drEsc(r.issue || '-')}</td>
        <td>${_drMoney(r.total)}</td>
        <td>${_drMoney(r.paid)}</td>
        <td><span class="badge">${_drEsc(r.status)}</span></td>
        <td>${_drEsc(r.tech || '-')}</td>
      </tr>`);
  el('RepairsTableBody').innerHTML = repairRows.length > 0 ? repairRows.join('') :
    `<tr><td colspan="9" class="empty-state">لا توجد تذاكر اتسلّمت ${when}</td></tr>`;
  set(p + 'RepairsBadge', m.repairs.length + ' مُسلَّمة');

  // ═══ DAMAGED TABLE (الهالك) ═══
  // مجمّع في صفوف موحّدة (m.damaged) — هالك تذاكر الصيانة لما راوته يتعمل بيتضاف لنفس المصفوفة
  const dmgRows = (m.damaged || []).map((r, i) => `<tr>
        <td>${i + 1}</td>
        <td>${_drEsc(r.time)}</td>
        <td>${_drEsc(r.kindLabel || '-')}</td>
        <td style="white-space:normal;font-weight:600;">${_drEsc(r.name)}</td>
        <td>${r.qty}</td>
        <td>${_drMoney(r.unitCost)}</td>
        <td style="color:#ef4444;font-weight:700;">${_drMoney(r.loss)}</td>
        <td style="white-space:normal;">${_drEsc(r.reason || '-')}</td>
        <td>${_drEsc(r.where || '-')}</td>
        <td>${_drEsc(r.by || '-')}</td>
      </tr>`);
  const dmgEmpty = m.damagedUnavailable
    ? 'تعذّر تحميل الهالك — تأكد من صلاحية المخزن وجرّب «عرض التقرير» تاني'
    : `مفيش هالك ${when}`;
  el('DamagedTableBody').innerHTML = dmgRows.length > 0 ? dmgRows.join('') :
    `<tr><td colspan="10" class="empty-state">${dmgEmpty}</td></tr>`;
  set(p + 'DamagedBadge', (m.damaged || []).length + ' بند');

  // ═══ EXPENSES TABLE ═══
  const expRows = m.expenses.map((t, i) => `<tr>
      <td>${i + 1}</td>
      <td>${_drEsc(t.description)}</td>
      <td style="color:#ef4444;font-weight:700;">${_drMoney(t.amount)}</td>
      <td>${_drEsc(t.wallet || '-')}</td>
      <td>${_drEsc(t.time)}</td>
    </tr>`);
  el('ExpensesTableBody').innerHTML = expRows.length > 0 ? expRows.join('') :
    `<tr><td colspan="5" class="empty-state">لا توجد مصروفات ${when}</td></tr>`;
  set(p + 'ExpensesBadge', m.expenses.length + ' مصروف');

  // ═══ CASHFLOW TABLE ═══
  const cfRows = m.cashflow.map((t, i) => `<tr>
        <td>${i + 1}</td>
        <td><span style="color:${t.isIn ? '#22c55e' : '#ef4444'};font-weight:700;">${t.isIn ? '↓ داخل' : '↑ خارج'}</span></td>
        <td>${_drEsc(t.description)}</td>
        <td style="color:${t.isIn ? '#22c55e' : '#ef4444'};font-weight:700;">${t.isIn ? '+' : '-'}${_drMoney(t.amount)}</td>
        <td>${_drEsc(t.wallet || '-')}</td>
        <td>${_drEsc(t.time)}</td>
      </tr>`);
  el('CashflowTableBody').innerHTML = cfRows.length > 0 ? cfRows.join('') :
    `<tr><td colspan="6" class="empty-state">لا توجد حركات ${when}</td></tr>`;
  set(p + 'CashflowBadge', m.cashflow.length + ' حركة');
}

// الطباعة والـPDF والـExcel لازم يطلعوا **نفس اليوم اللي في الخانة**: لو التقرير
// المعروض ليوم تاني (المستخدم غيّر التاريخ ومادّاش «عرض التقرير») بنحمّله الأول.
async function _drEnsureCurrentModel(mode) {
  const picker = document.getElementById(mode.pickerId);
  if (!picker || !picker.value) { showToast(mode.kind === 'month' ? 'اختر شهر أولاً' : 'اختر يوم أولاً', 'warning'); return null; }
  const st = _drState[mode.kind];
  if (!st.model || st.model.date !== picker.value) await _drLoad(mode);
  if (!st.model || st.model.date !== picker.value) { showToast('التقرير ماتحمّلش — جرّب «عرض التقرير»', 'error'); return null; }
  return st.model;
}

// عنوان الطباعة/الـPDF: اليومي زي ما كان (التاريخ)، الشهري «التقرير الشهري — <شهر سنة>»
const _drPeriodTitle = (m) => (m.kind === 'month' ? `التقرير الشهري — ${m.label}` : m.dayFormatted);

// الكروت في الطباعة والـPDF من النموذج (مش من نص الكروت على الشاشة)
function _drKpiTexts(m) {
  const k = m.kpis;
  return {
    sales: _drMoney(k.salesRevenue), profit: _drMoney(k.dayProfit), purchases: _drMoney(k.purchasesCost),
    repairs: _drMoney(k.repairsRevenue), expenses: _drMoney(k.expenses), cashflow: _drMoney(k.netCashflow),
    damaged: _drMoney(k.damagedLoss || 0),
  };
}

// ═══════════════════════════════════════════════════════════════
// 📊 تصدير Excel — ملف واحد، شيت لكل قسم (js/daily-report-excel.js)
// ═══════════════════════════════════════════════════════════════
// SheetJS تقيلة (~900KB) فبتتحمّل أول ما حد يضغط الزرار بس، مش مع كل فتحة للتقارير.
let _drXlsxLoading = null;
function _drLoadXlsx() {
  if (window.XLSX) return Promise.resolve(window.XLSX);
  if (!_drXlsxLoading) {
    _drXlsxLoading = new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = 'libs/xlsx.full.min.js';
      s.onload = () => (window.XLSX ? resolve(window.XLSX) : reject(new Error('مكتبة Excel مش متحمّلة')));
      s.onerror = () => { _drXlsxLoading = null; reject(new Error('مكتبة Excel مش متحمّلة')); };
      document.head.appendChild(s);
    });
  }
  return _drXlsxLoading;
}

function exportDailyReportExcel() { return _drExportExcel(_DR_MODES.day); }
function exportMonthlyReportExcel() { return _drExportExcel(_DR_MODES.month); }
async function _drExportExcel(mode) {
  try {
    const m = await _drEnsureCurrentModel(mode);
    if (!m) return;
    await _drLoadXlsx();
    const sheets = ElosDailyReport.buildSheets(m);
    ElosStockExcel.writeSheets(sheets, ElosDailyReport.fileName(m.date, m.kind));
    showToast(m.kind === 'month' ? 'تم تصدير التقرير الشهري لملف Excel ✅' : 'تم تصدير التقرير اليومي لملف Excel ✅', 'success');
  } catch (e) {
    console.error('[DAILY] Excel export error:', e);
    showToast('فشل تصدير Excel: ' + (e.message || ''), 'error');
  }
}

// ═══ Print Daily Report ═══
function printDailyReport() { return _drPrint(_DR_MODES.day); }
function printMonthlyReport() { return _drPrint(_DR_MODES.month); }
async function _drPrint(mode) {
  const m = await _drEnsureCurrentModel(mode);
  if (!m) return;
  const p = mode.p;
  const dayFormatted = _drPeriodTitle(m);
  const docTitle = m.kind === 'month' ? dayFormatted : `تقرير يومي - ${dayFormatted}`;
  const settings = JSON.parse(localStorage.getItem('appSettings') || '{}');
  const companyName = _drEsc(settings.companyName || ElosBrand.fallback());

  const kpis = _drKpiTexts(m);

  // الجداول: نفس جداول الشاشة اللي اترسمت من النموذج (_renderDailyReport) — بسطر المواصفات والتليفون
  const tbl = (n) => document.getElementById(p + n + 'TableBody')?.closest('table')?.outerHTML || '';
  const salesTable = tbl('Sales');
  const purchasesTable = tbl('Purchases');
  const repairsTable = tbl('Repairs');
  const damagedTable = tbl('Damaged');
  const expensesTable = tbl('Expenses');
  const cashflowTable = tbl('Cashflow');

  const printContent = `<!DOCTYPE html>
<html dir="rtl" lang="ar"><head><meta charset="UTF-8">
<title>${docTitle}</title>
<style>
  * { margin:0; padding:0; box-sizing:border-box; }
  body { font-family:Arial,Tahoma,sans-serif; padding:20px; color:#000; font-size:12px; }
  h1 { text-align:center; font-size:18px; margin-bottom:4px; }
  .subtitle { text-align:center; font-size:14px; color:#555; margin-bottom:16px; }
  .kpis { display:flex; flex-wrap:wrap; gap:8px; justify-content:center; margin-bottom:20px; }
  .kpi { padding:8px 16px; border:1px solid #ccc; border-radius:8px; text-align:center; min-width:140px; }
  .kpi-label { font-size:10px; color:#666; }
  .kpi-value { font-size:14px; font-weight:900; }
  h2 { font-size:14px; margin:16px 0 8px; padding:4px 8px; background:#f0f0f0; border-radius:4px; }
  table { width:100%; border-collapse:collapse; margin-bottom:12px; font-size:11px; }
  th, td { border:1px solid #ddd; padding:4px 6px; text-align:right; }
  th { background:#f5f5f5; font-weight:700; }
  .footer { text-align:center; margin-top:20px; font-size:10px; color:#999; border-top:1px solid #ccc; padding-top:8px; }
  @page { size: A4; margin: 10mm; }
  @media print { body { padding:10px; } }
</style></head><body>
  <h1>${companyName}</h1>
  <div class="subtitle">${dayFormatted}</div>
  <div class="kpis">
    <div class="kpi"><div class="kpi-label">المبيعات</div><div class="kpi-value">${kpis.sales}</div></div>
    <div class="kpi"><div class="kpi-label">الربح</div><div class="kpi-value">${kpis.profit}</div></div>
    <div class="kpi"><div class="kpi-label">المشتريات</div><div class="kpi-value">${kpis.purchases}</div></div>
    <div class="kpi"><div class="kpi-label">الصيانة</div><div class="kpi-value">${kpis.repairs}</div></div>
    <div class="kpi"><div class="kpi-label">المصروفات</div><div class="kpi-value">${kpis.expenses}</div></div>
    <div class="kpi"><div class="kpi-label">صافي التدفق</div><div class="kpi-value">${kpis.cashflow}</div></div>
    <div class="kpi"><div class="kpi-label">الهالك</div><div class="kpi-value">${kpis.damaged}</div></div>
  </div>
  <h2>💰 المبيعات</h2>${salesTable}
  <h2>🛒 المشتريات</h2>${purchasesTable}
  <h2>🔧 الصيانة</h2>${repairsTable}
  <h2>🗑️ الهالك</h2>${damagedTable}
  <h2>🧾 المصروفات</h2>${expensesTable}
  <h2>💵 حركات الصندوق</h2>${cashflowTable}
  ${ElosBrand.html('<div class="footer">ELOS ACCOUNTING SYSTEM</div>')}
</body></html>`;

  const printWindow = window.open('', '_blank', 'width=900,height=700');
  if (!printWindow) { showToast('فشل فتح نافذة الطباعة', 'error'); return; }
  printWindow.document.write(printContent);
  printWindow.document.close();
  printWindow.focus();
  setTimeout(() => {
    try { printWindow.print(); } catch(e) { console.error('Print error:', e); }
  }, 800);
}

// ═══════════════════════════════════════════════════════════════
// 📄 EXPORT DAILY REPORT AS PDF
// ═══════════════════════════════════════════════════════════════
function exportDailyReportPDF() { return _drExportPDF(_DR_MODES.day); }
function exportMonthlyReportPDF() { return _drExportPDF(_DR_MODES.month); }
async function _drExportPDF(mode) {
  const m = await _drEnsureCurrentModel(mode);
  if (!m) return;
  const p = mode.p;
  const isMonth = m.kind === 'month';

  showToast('جاري إنشاء التقرير...', 'info');

  const dayFormatted = isMonth ? '' : m.dayFormatted; // الشهري: الشهر جوّه العنوان نفسه

  // Get company settings
  let companyName = ElosBrand.fallback();
  let companyPhone = '';
  let companyAddress = '';
  let logoBase64 = '';
  try {
    const settingsRes = await fetch('elos-db://settings');
    if (settingsRes.ok) {
      const s = await settingsRes.json();
      companyName = s.company_name || ElosBrand.fallback();
      companyPhone = s.company_phone || '';
      companyAddress = s.company_address || '';
    }
  } catch (_) {}

  // Try to get logo
  try {
    const logoImg = document.querySelector('.sidebar-logo img, .titlebar-logo');
    if (logoImg && logoImg.src && !logoImg.src.includes('data:')) {
      // Use elos icon
      logoBase64 = '';
    }
  } catch (_) {}

  const kpis = _drKpiTexts(m);

  // الجداول: نفس جداول الشاشة اللي اترسمت من النموذج (_renderDailyReport)
  const tbl = (n) => document.getElementById(p + n + 'TableBody')?.closest('table')?.outerHTML || '<p>لا توجد بيانات</p>';
  const salesTable = tbl('Sales');
  const purchasesTable = tbl('Purchases');
  const repairsTable = tbl('Repairs');
  const damagedTable = tbl('Damaged');
  const expensesTable = tbl('Expenses');
  const cashflowTable = tbl('Cashflow');

  const now = new Date().toLocaleString('ar-EG-u-nu-latn');

  // Build professional PDF HTML
  const pdfHTML = `
    <div id="pdfContent" style="font-family:Arial,Tahoma,sans-serif;color:#1f2937;padding:0;direction:rtl;">
      <!-- Header -->
      <div style="text-align:center;padding-bottom:16px;border-bottom:3px solid #00BCD4;margin-bottom:20px;">
        <div style="font-size:28px;font-weight:900;color:#0D47A1;letter-spacing:2px;">${_drEsc(companyName)}</div>
        ${companyPhone ? `<div style="font-size:12px;color:#666;margin-top:4px;">📞 ${_drEsc(companyPhone)}</div>` : ''}
        ${companyAddress ? `<div style="font-size:12px;color:#666;margin-top:2px;">📍 ${_drEsc(companyAddress)}</div>` : ''}
        <div style="margin-top:12px;font-size:18px;font-weight:800;color:#00838F;">📅 ${isMonth ? `التقرير الشهري — ${_drEsc(m.label)}` : 'تقرير يومي'}</div>
        <div style="font-size:14px;color:#555;margin-top:4px;">${dayFormatted}</div>
      </div>

      <!-- KPI Cards -->
      <div style="display:flex;flex-wrap:wrap;gap:10px;justify-content:center;margin-bottom:24px;">
        <div style="flex:1;min-width:130px;text-align:center;padding:12px;border:2px solid #10b981;border-radius:10px;background:#f0fdf4;">
          <div style="font-size:10px;color:#666;margin-bottom:4px;">💰 إجمالي المبيعات</div>
          <div style="font-size:16px;font-weight:900;color:#10b981;">${kpis.sales}</div>
        </div>
        <div style="flex:1;min-width:130px;text-align:center;padding:12px;border:2px solid #3b82f6;border-radius:10px;background:#eff6ff;">
          <div style="font-size:10px;color:#666;margin-bottom:4px;">📊 صافي الربح</div>
          <div style="font-size:16px;font-weight:900;color:#3b82f6;">${kpis.profit}</div>
        </div>
        <div style="flex:1;min-width:130px;text-align:center;padding:12px;border:2px solid #f59e0b;border-radius:10px;background:#fffbeb;">
          <div style="font-size:10px;color:#666;margin-bottom:4px;">🛒 المشتريات</div>
          <div style="font-size:16px;font-weight:900;color:#f59e0b;">${kpis.purchases}</div>
        </div>
        <div style="flex:1;min-width:130px;text-align:center;padding:12px;border:2px solid #8b5cf6;border-radius:10px;background:#f5f3ff;">
          <div style="font-size:10px;color:#666;margin-bottom:4px;">🔧 الصيانة</div>
          <div style="font-size:16px;font-weight:900;color:#8b5cf6;">${kpis.repairs}</div>
        </div>
        <div style="flex:1;min-width:130px;text-align:center;padding:12px;border:2px solid #ef4444;border-radius:10px;background:#fef2f2;">
          <div style="font-size:10px;color:#666;margin-bottom:4px;">🧾 المصروفات</div>
          <div style="font-size:16px;font-weight:900;color:#ef4444;">${kpis.expenses}</div>
        </div>
        <div style="flex:1;min-width:130px;text-align:center;padding:12px;border:2px solid #06b6d4;border-radius:10px;background:#ecfeff;">
          <div style="font-size:10px;color:#666;margin-bottom:4px;">💵 صافي التدفق</div>
          <div style="font-size:16px;font-weight:900;color:#06b6d4;">${kpis.cashflow}</div>
        </div>
        <div style="flex:1;min-width:130px;text-align:center;padding:12px;border:2px solid #dc2626;border-radius:10px;background:#fef2f2;">
          <div style="font-size:10px;color:#666;margin-bottom:4px;">🗑️ الهالك</div>
          <div style="font-size:16px;font-weight:900;color:#dc2626;">${kpis.damaged}</div>
        </div>
      </div>

      <!-- Tables -->
      <div style="margin-bottom:20px;">
        <div style="font-size:14px;font-weight:800;padding:8px 12px;background:#00BCD4;color:white;border-radius:8px 8px 0 0;">💰 المبيعات</div>
        <div style="border:1px solid #e5e7eb;border-top:none;border-radius:0 0 8px 8px;overflow:hidden;">${salesTable}</div>
      </div>

      <div style="margin-bottom:20px;">
        <div style="font-size:14px;font-weight:800;padding:8px 12px;background:#f59e0b;color:white;border-radius:8px 8px 0 0;">🛒 المشتريات</div>
        <div style="border:1px solid #e5e7eb;border-top:none;border-radius:0 0 8px 8px;overflow:hidden;">${purchasesTable}</div>
      </div>

      <div style="margin-bottom:20px;">
        <div style="font-size:14px;font-weight:800;padding:8px 12px;background:#8b5cf6;color:white;border-radius:8px 8px 0 0;">🔧 الصيانة</div>
        <div style="border:1px solid #e5e7eb;border-top:none;border-radius:0 0 8px 8px;overflow:hidden;">${repairsTable}</div>
      </div>

      <div style="margin-bottom:20px;">
        <div style="font-size:14px;font-weight:800;padding:8px 12px;background:#dc2626;color:white;border-radius:8px 8px 0 0;">🗑️ الهالك</div>
        <div style="border:1px solid #e5e7eb;border-top:none;border-radius:0 0 8px 8px;overflow:hidden;">${damagedTable}</div>
      </div>

      <div style="margin-bottom:20px;">
        <div style="font-size:14px;font-weight:800;padding:8px 12px;background:#ef4444;color:white;border-radius:8px 8px 0 0;">🧾 المصروفات</div>
        <div style="border:1px solid #e5e7eb;border-top:none;border-radius:0 0 8px 8px;overflow:hidden;">${expensesTable}</div>
      </div>

      <div style="margin-bottom:20px;">
        <div style="font-size:14px;font-weight:800;padding:8px 12px;background:#06b6d4;color:white;border-radius:8px 8px 0 0;">💵 حركات الصندوق</div>
        <div style="border:1px solid #e5e7eb;border-top:none;border-radius:0 0 8px 8px;overflow:hidden;">${cashflowTable}</div>
      </div>

      <!-- Footer -->
      <div style="text-align:center;padding-top:16px;border-top:2px solid #e5e7eb;margin-top:20px;">
        <div style="font-size:11px;color:#9ca3af;">تم إنشاء التقرير: ${now}</div>
        ${ElosBrand.html('<div style="font-size:12px;font-weight:700;color:#00BCD4;margin-top:4px;">ELOS Accounting System V4</div>')}
      </div>
    </div>
  `;

  // Create temporary container
  const tempDiv = document.createElement('div');
  tempDiv.innerHTML = pdfHTML;
  tempDiv.style.cssText = 'position:absolute;left:-9999px;top:0;width:800px;background:white;';

  // Style tables inside
  tempDiv.querySelectorAll('table').forEach(t => {
    t.style.cssText = 'width:100%;border-collapse:collapse;font-size:11px;';
    t.querySelectorAll('th').forEach(th => {
      th.style.cssText = 'padding:6px 8px;text-align:right;background:#f8fafc;border:1px solid #e5e7eb;font-weight:700;font-size:10px;';
    });
    t.querySelectorAll('td').forEach(td => {
      td.style.cssText = 'padding:5px 8px;text-align:right;border:1px solid #e5e7eb;font-size:10px;';
    });
  });

  document.body.appendChild(tempDiv);

  try {
    const opt = {
      margin: [8, 10, 8, 10],
      filename: isMonth ? `التقرير_الشهري_${m.date}.pdf` : `تقرير_يومي_${m.date}.pdf`,
      image: { type: 'jpeg', quality: 0.95 },
      html2canvas: { scale: 2, useCORS: true, letterRendering: true },
      jsPDF: { unit: 'mm', format: 'a4', orientation: 'portrait' },
      pagebreak: { mode: ['avoid-all', 'css', 'legacy'] }
    };

    await html2pdf().set(opt).from(tempDiv.firstElementChild).save();
    showToast('تم تصدير التقرير بنجاح ✅', 'success');
  } catch (e) {
    console.error('PDF export error:', e);
    showToast('خطأ في تصدير PDF: ' + e.message, 'error');
  } finally {
    document.body.removeChild(tempDiv);
  }
}

// ═══════════════════════════════════════════════════════════════
// 📊 DASHBOARD
// ═══════════════════════════════════════════════════════════════
// ═══════════════════════════════════════════════════════════════
// 🔗 شارة التطابق: رصيد المحافظ = صافي حركات الخزينة (إيداع − سحب)
// مصدر الأرقام server-side من /safe-balance (بيانات كاملة، يستبعد الملغي).
// تأكيد سلامة الخزينة + إنذار مبكر لأي تحويل غير متوازن/خلل. تختفي عند الفشل.
// ═══════════════════════════════════════════════════════════════
async function renderReconciliationBadge() {
  const el = document.getElementById('reconBadge');
  if (!el) return;
  try {
    const r = await fetch('elos-db://safe-balance');
    if (!r.ok) { el.innerHTML = ''; return; }
    const d = await r.json();
    const A = parseFloat(d.balance ?? d.netFlow ?? 0) || 0;        // مجموع أرصدة المحافظ
    const B = (parseFloat(d.deposits) || 0) - (parseFloat(d.withdrawals) || 0); // صافي مستقل
    const diff = A - B;
    const ok = Math.abs(diff) < 1;
    const color = ok ? 'var(--success, #22c55e)' : 'var(--warning, #f59e0b)';
    el.innerHTML = `
      <div class="summary-box" style="display:flex; align-items:center; gap:12px; padding:12px 16px; margin-bottom:16px; border-right:4px solid ${color};">
        <span style="font-size:22px;">${ok ? '🔗' : '⚠️'}</span>
        <div style="flex:1;">
          <div style="font-weight:800; font-size:14px; color:${color};">${ok ? 'الأرقام متصالحة' : 'تنبيه: فرق في مطابقة الخزينة'}</div>
          <div style="font-size:12px; color:var(--text-secondary);">رصيد المحافظ ${fmtMoney(A, { abbrev: false })} = صافي الحركات (إيداع − سحب) ${fmtMoney(B, { abbrev: false })}${ok ? ' ✓' : ` — فرق ${fmtMoney(diff, { abbrev: false })} يحتاج مراجعة`}</div>
        </div>
      </div>`;
  } catch (e) {
    Logger.warn('[RECON] badge failed:', e);
    el.innerHTML = '';
  }
}

async function loadDashboard() {
  const dashboardSummaries = await loadDashboardSummaries();
  const deviceSummary = dashboardSummaries.devices || {};
  const accessorySummary = dashboardSummaries.accessories || {};
  const repairPartsSummary = dashboardSummaries.repairParts || {};
  renderReconciliationBadge(); // 🔗 شارة تطابق الخزينة (إضافة آمنة، مستقلة)
  const sales = reportsData.sales || [];
  const partners = reportsData.partners || [];

  // Calculate stats from server-side summaries.
  const devicesSoldCount = Number(deviceSummary.soldCount) || 0;
  const devicesInStockCount = Number(deviceSummary.count) || 0;
  const totalDeviceSales = Number(deviceSummary.soldValue) || 0;
  const totalDeviceCost = Number(deviceSummary.soldCost) || 0;
  const deviceProfit = totalDeviceSales - totalDeviceCost;

  // حساب أرباح الإكسسوارات من جدول accessory_movements (نوع sale)
  const accessorySalesData = reportsData.accessorySales || [];
  Logger.log('[REPORTS] Accessory sales data:', accessorySalesData.length, 'records');

  // مبيعات الإكسسوارات
  // ✅ FIX: استخدام total_price (بعد الخصم) بدل unit_price (قبل الخصم)
  const totalAccessorySales = accessorySalesData.reduce((sum, s) => {
    const qty = Math.abs(parseFloat(s.quantity) || 0);
    const revenue = parseFloat(s.total_price) || (qty * (parseFloat(s.unit_price) || 0) - (parseFloat(s.discount) || 0));
    return sum + revenue;
  }, 0);

  // حساب تكلفة الإكسسوارات المباعة - purchase_price موجود في البيانات المرجعة من API
  const totalAccessoryCost = accessorySalesData.reduce((sum, s) => {
    const qty = Math.abs(parseFloat(s.quantity) || 0);
    // purchase_price يأتي من JOIN مع جدول accessories في API
    const purchasePrice = parseFloat(s.purchase_price) || 0;
    return sum + (qty * purchasePrice);
  }, 0);

  const accessoryProfit = totalAccessorySales - totalAccessoryCost;

  // ✅ ربح قطع الغيار (POS)
  const repairPartsSalesData = reportsData.repairPartsPosSales || [];
  const repairPartsPosRevenue = repairPartsSalesData.reduce((sum, s) => sum + (parseFloat(s.total_price) || 0), 0);
  const repairPartsPosCost = repairPartsSalesData.reduce((sum, s) => {
    const qty = Math.abs(parseFloat(s.quantity) || 1);
    const cost = parseFloat(s.cost_price) || 0;
    return sum + (qty * cost);
  }, 0);
  const repairPartsPosProfit = repairPartsPosRevenue - repairPartsPosCost;

  // ✅ أرصدة المخزون لحظية، وتأتي من الملخصات بدل نقل الجداول كاملة.
  const stockValue = Number(deviceSummary.totalCost) || 0;
  const accessoriesCount = Number(accessorySummary.total) || 0;
  const accessoriesTotalQty = Number(accessorySummary.totalQty) || 0;
  const accessoryStockValue = Number(accessorySummary.capitalCost) || 0;
  const accessoriesLowStock = Number(accessorySummary.lowStock) || 0;
  const repairPartsItemsCount = Number(repairPartsSummary.totalItems) || 0;
  const repairPartsStockValue = Number(repairPartsSummary.totalCost) || 0;
  const repairPartsTotalQty = Number(repairPartsSummary.totalQty) || 0;

  const partnersCapital = partners.filter(p => p.status === 'active').reduce((sum, p) => sum + (parseFloat(p.investment_amount) || parseFloat(p.capital) || 0), 0);

  // ✅ Calculate repairs revenue (if available) - تحميل بيانات الصيانة
  let repairs = reportsData.repairs || [];
  if (repairs.length === 0) {
    try {
      const repairsRes = await fetch('elos-db://repairs');
      if (repairsRes.ok) {
        const repairsData = await repairsRes.json();
        repairs = Array.isArray(repairsData) ? repairsData : (repairsData.tickets || repairsData.repairs || []);
        reportsData.repairs = repairs;
      }
    } catch (e) {
      Logger.warn('[DASHBOARD] Could not load repairs:', e);
    }
  }
  // 💰 بعد الخصم (r.total بيبقى صافي لو البيانات مطبّعة، وإلا بنحسبه من التذكرة الخام)
  const repairsRevenue = repairs.reduce((sum, r) => sum + (r.total != null ? (parseFloat(r.total) || 0) : repairNetTotal(r)), 0);
  const repairsTicketsCount = repairs.length;

  // ✅ ربح الصيانة (إيرادات - تكلفة القطع)
  let dashRepairsProfit = 0;
  try {
    const repKpisRes = await fetch('elos-db://repairs/kpis');
    if (repKpisRes.ok) {
      const repKpis = await repKpisRes.json();
      dashRepairsProfit = parseFloat(repKpis.net_profit) || 0;
    }
  } catch (e) { /* ignore */ }

  // ✅ عمولات التحويل من نقطة البيع (ربح صافي)
  let dashTransferCommissions = 0;
  try {
    const dateFrom = document.getElementById('dateFrom')?.value || '';
    const dateTo = document.getElementById('dateTo')?.value || '';
    let summaryUrl = 'elos-db://money-transfers-summary';
    if (dateFrom && dateTo) summaryUrl += `?from=${dateFrom}&to=${dateTo}`;
    const summaryRes = await fetch(summaryUrl);
    if (summaryRes.ok) {
      const summary = await summaryRes.json();
      dashTransferCommissions = parseFloat(summary.total_commission) || 0;
    }
  } catch (e) { /* ignore */ }

  // ═══ كروت الحركة بقت بالفترة المختارة (قرار صاحب المشروع 14 أغسطس) ═══
  // ⚠️ الصفحة فيها فلتر تاريخ فوق، وكروت «إجمالي المبيعات» و«صافي الربح»
  //    و«إيراد الصيانة» كانت بتتحسب على **كل الوقت** (`devices.filter(sold)`
  //    من جدول inventory كامل بلا أي فلتر) — يعني الفلتر ما بيأثرش على أهم
  //    كروت في الصفحة والمستخدم بيغيّر الفترة والرقم ما بيتحركش.
  //    دلوقتي بتتجاب من `dashboard-kpis` بنفس الفترة وبنفس شظايا db/stats.js.
  //
  //    ✅ المخزون والكاش **مااتفلترش بتاريخ عن قصد**: دول أرصدة لحظية
  //       (قيمة المخزون دلوقتي، الكاش دلوقتي) مش تدفّق فترة. فلترتهم بتاريخ
  //       معناها رقم مالوش معنى محاسبي.
  const dashFrom = document.getElementById('dateFrom')?.value || '';
  const dashTo = document.getElementById('dateTo')?.value || '';
  let periodKpis = null;
  try {
    const qs = (dashFrom && dashTo) ? `?from=${dashFrom}&to=${dashTo}` : '';
    const kRes = await fetch('elos-db://dashboard-kpis' + qs);
    if (kRes.ok) periodKpis = await kRes.json();
  } catch (e) { Logger.warn?.('[DASHBOARD] dashboard-kpis غير متاح — وقعنا على الحساب المحلي', e); }

  // الحساب المحلي فضل fallback معلَن (كل الوقت) لو الـendpoint وقع
  const localTotalSales = totalDeviceSales + totalAccessorySales + repairPartsPosRevenue + repairsRevenue;
  const localGrossProfit = deviceProfit + accessoryProfit + repairPartsPosProfit + dashRepairsProfit + dashTransferCommissions;

  const totalSales = periodKpis ? Number(periodKpis.totals?.revenue) || 0 : localTotalSales;
  // ⚠️ **ممنوع نزوّد `transfers.commissions` هنا** — `totals.gross_profit`
  //    شاملها أصلاً، وإضافتها تاني بتعدّها مرتين.
  // ⚠️ وبناخد **المجمل** مش `totals.profit`، لأن `totalProfit` تحت بيطرح
  //    المصروفات — و`totals.profit` بقى **صافي** بعدها. أخذ الصافي هنا =
  //    خصم المصروفات مرتين.
  const grossProfit = periodKpis
    ? (Number(periodKpis.totals?.gross_profit ?? periodKpis.totals?.profit) || 0)
    : localGrossProfit;
  const periodLabel = (periodKpis && dashFrom && dashTo)
    ? `${dashFrom} → ${dashTo}` : 'كل الفترات';

  // ✅ المصروفات التشغيلية (من الخزينة - مصاريف حقيقية فقط)
  const expenseSubTypes = ['salary', 'operating_expense'];
  const notExpenseCategories = [
    'مرتجعات مبيعات', 'مسحوبات درج الكاش', 'سحب لدرج الكاش', 'سحب لمرتجع',
    'عجز كاش', 'تحويل لدرج الكاش', 'فائض سحب للدرج', 'زيادة كاش'
  ];
  const isNotExpenseCat = (cat) => {
    if (!cat) return false;
    const c = String(cat).trim();
    return notExpenseCategories.includes(c) || c.includes('مرتجع') || c.includes('عجز') || c === 'سحب';
  };
  const dashExpenses = (reportsData.cashflow || []).filter(t => reportIsExpenseTx(t)).reduce((sum, t) => sum + (parseFloat(t.amount) || 0), 0);

  // 📈 الصافي من قائمة الدخل الموحّدة (totals.profit = computeProfitStatement على
  //    السيرفر — نفس الرئيسية وتقرير الأرباح والحسابات العامة). الحساب المحلي كان
  //    بيطرح reportIsExpenseTx (فيها السحب الشخصي) فبيقول رقم تاني. المحلي fallback بس.
  const totalProfit = periodKpis
    ? (Number(periodKpis.totals?.profit) || 0)
    : grossProfit - dashExpenses;
  // ✅ FIX (P0): هامش الربح = صافي الربح ÷ إجمالي الإيراد (المقام الصحيح محاسبياً) وليس ÷ إجمالي الربح
  const profitMargin = periodKpis && periodKpis.totals?.margin != null
    ? Number(periodKpis.totals.margin) || 0
    : (totalSales > 0 ? (totalProfit / totalSales * 100) : 0);

  // ✅ جلب الأرصدة النقدية من المحافظ المتعددة
  let totalCash = 0;
  let walletCash = 0;
  let walletMobile = 0;
  let walletBank = 0;
  let cashDrawerBalance = 0;

  try {
    // رصيد درج الكاش
    const cashRes = await fetch('elos-db://cash-balance');
    if (cashRes.ok) {
      const cashData = await cashRes.json();
      cashDrawerBalance = parseFloat(cashData.balance) || 0;
    }

    // رصيد الخزينة بالمحافظ
    const safeRes = await fetch('elos-db://safe-balance');
    if (safeRes.ok) {
      const safeData = await safeRes.json();

      // ✅ دعم النظام الجديد: wallets array
      if (safeData.wallets && Array.isArray(safeData.wallets)) {
        safeData.wallets.forEach(w => {
          const balance = Number(w.balance || 0);
          if (w.type === 'cash') walletCash += balance;
          else if (w.type === 'mobile_wallet') walletMobile += balance;
          else if (w.type === 'bank') walletBank += balance;
        });
      }
      // ✅ دعم النظام القديم: wallets object
      else if (safeData.wallets && typeof safeData.wallets === 'object') {
        walletCash = parseFloat(safeData.wallets.cash?.balance) || 0;
        walletMobile = parseFloat(safeData.wallets.mobile_wallet?.balance) || 0;
        walletBank = parseFloat(safeData.wallets.bank?.balance) || 0;
      }
    }

    totalCash = cashDrawerBalance + walletCash + walletMobile + walletBank;

    Logger.log('[DASHBOARD] Cash balances:', {
      cashDrawer: cashDrawerBalance,
      walletCash: walletCash,
      walletMobile: walletMobile,
      walletBank: walletBank,
      total: totalCash
    });
  } catch (e) {
    Logger.warn('[DASHBOARD] Could not fetch cash balances:', e);
  }

  // Render main stats
  document.getElementById('mainStats').innerHTML = `
    <div class="kpi-chip green">
      <div class="stat-header">
        <span class="stat-icon">💰</span>
        <span class="stat-trend up">▲ ${profitMargin.toFixed(1)}%</span>
      </div>
      <div class="stat-label">إجمالي المبيعات <span style="font-weight:400;opacity:.6;font-size:11px">· ${periodLabel}</span></div>
      <div class="stat-value">${fmtMoney(totalSales, { abbrev: false })}</div>
      <div class="stat-desc">${periodKpis
        ? `${periodKpis.sales?.count || 0} جهاز + ${periodKpis.accessories?.count || 0} إكسسوار + ${periodKpis.repair_parts?.count || 0} قطع غيار`
        : `${devicesSoldCount} جهاز + ${accessorySalesData.length} إكسسوار + ${repairPartsSalesData.length} قطع غيار`}</div>
    </div>
    <div class="kpi-chip purple">
      <div class="stat-header">
        <span class="stat-icon">📈</span>
        <span class="stat-trend ${totalProfit >= 0 ? 'up' : 'down'}">${totalProfit >= 0 ? '▲' : '▼'}</span>
      </div>
      <div class="stat-label">صافي الربح <span style="font-weight:400;opacity:.6;font-size:11px">· ${periodLabel}</span></div>
      <div class="stat-value" style="color:${totalProfit >= 0 ? 'var(--success)' : 'var(--danger)'}">${fmtMoney(totalProfit, { abbrev: false })}</div>
      <div class="stat-desc">هامش ${profitMargin.toFixed(1)}% بعد خصم المصروفات</div>
    </div>
    <div class="kpi-chip orange">
      <div class="stat-header">
        <span class="stat-icon">🔧</span>
        <span class="stat-trend">${repairsTicketsCount}</span>
      </div>
      <div class="stat-label">إيراد الصيانة <span style="font-weight:400;opacity:.6;font-size:11px">· ${periodLabel}</span></div>
      <div class="stat-value">${fmtMoney(periodKpis ? (Number(periodKpis.repairs?.revenue) || 0) : repairsRevenue, { abbrev: false })}</div>
      <div class="stat-desc">${periodKpis
        ? `${periodKpis.repairs?.delivered || 0} تذكرة مُسلَّمة من ${periodKpis.repairs?.total || 0}`
        : `${repairsTicketsCount} تذكرة صيانة`}</div>
    </div>
    <div class="kpi-chip cyan">
      <div class="stat-header">
        <span class="stat-icon">📱</span>
        <span class="stat-trend">${devicesInStockCount}</span>
      </div>
      <div class="stat-label">مخزون الأجهزة <span style="font-weight:400;opacity:.6;font-size:11px">· رصيد حالي</span></div>
      <div class="stat-value">${fmtMoney(stockValue, { abbrev: false })}</div>
      <div class="stat-desc">${devicesInStockCount} جهاز متاح</div>
    </div>
    <div class="kpi-chip orange">
      <div class="stat-header">
        <span class="stat-icon">🎧</span>
        <span class="stat-trend">${accessoriesCount}</span>
      </div>
      <div class="stat-label">مخزون الإكسسوارات</div>
      <div class="stat-value">${fmtMoney(accessoryStockValue, { abbrev: false })}</div>
      <div class="stat-desc">${accessoriesTotalQty} قطعة</div>
    </div>
    <div class="kpi-chip red">
      <div class="stat-header">
        <span class="stat-icon">🔩</span>
        <span class="stat-trend">${repairPartsItemsCount}</span>
      </div>
      <div class="stat-label">مخزون قطع الغيار</div>
      <div class="stat-value">${fmtMoney(repairPartsStockValue, { abbrev: false })}</div>
      <div class="stat-desc">${repairPartsTotalQty} قطعة</div>
    </div>
    <div class="kpi-chip pink">
      <div class="stat-header">
        <span class="stat-icon">🤝</span>
        <span class="stat-trend">${partners.filter(p => p.status === 'active').length}</span>
      </div>
      <div class="stat-label">رأس مال الشركاء</div>
      <div class="stat-value">${fmtMoney(partnersCapital, { abbrev: false })}</div>
      <div class="stat-desc">${partners.filter(p => p.status === 'active').length} شريك نشط</div>
    </div>
    ${totalCash > 0 ? `
    <div class="kpi-chip blue">
      <div class="stat-header">
        <span class="stat-icon">💵</span>
        <span class="stat-trend">${walletCash + walletMobile + walletBank > 0 ? '3' : '1'}</span>
      </div>
      <div class="stat-label">إجمالي النقدية</div>
      <div class="stat-value">${fmtMoney(totalCash, { abbrev: false })}</div>
      <div class="stat-desc">
        ${cashDrawerBalance > 0 ? fmtMoney(cashDrawerBalance, { abbrev: false }) + ' درج' : ''}
        ${walletCash > 0 ? (cashDrawerBalance > 0 ? ' + ' : '') + fmtMoney(walletCash, { abbrev: false }) + ' نقدي' : ''}
        ${walletMobile > 0 ? (cashDrawerBalance > 0 || walletCash > 0 ? ' + ' : '') + fmtMoney(walletMobile, { abbrev: false }) + ' محفظة' : ''}
        ${walletBank > 0 ? (cashDrawerBalance > 0 || walletCash > 0 || walletMobile > 0 ? ' + ' : '') + fmtMoney(walletBank, { abbrev: false }) + ' بنكي' : ''}
      </div>
    </div>
    ` : ''}
  `;

  // Update summary boxes
  document.getElementById('dashTotalSales').textContent = fmtMoney(totalSales, { abbrev: false });
  document.getElementById('dashDeviceSales').textContent = fmtMoney(totalDeviceSales, { abbrev: false });
  document.getElementById('dashAccessorySales').textContent = fmtMoney(totalAccessorySales, { abbrev: false });
  document.getElementById('dashNetProfit').textContent = fmtMoney(totalProfit, { abbrev: false });

  document.getElementById('dashDevicesStock').textContent = devicesInStockCount;
  document.getElementById('dashAccessoriesStock').textContent = accessoriesTotalQty;
  document.getElementById('dashStockValue').textContent = fmtMoney(stockValue + accessoryStockValue, { abbrev: false });
  document.getElementById('dashLowStock').textContent = accessoriesLowStock;

  document.getElementById('dashPartnersCount').textContent = partners.filter(p => p.status === 'active').length;
  document.getElementById('dashPartnersCapital').textContent = fmtMoney(partnersCapital, { abbrev: false });
  document.getElementById('dashPartnersProfit').textContent = fmtMoney(totalProfit, { abbrev: false });
  document.getElementById('dashPendingDist').textContent = reportsData.distributions?.filter(d => d.status === 'pending').length || 0;

  // Create charts
  createDashboardCharts(deviceSummary);

  // Top products
  renderTopProducts(deviceSummary);

  // Top clients
  renderTopClientsPreview(deviceSummary);
}

function createDashboardCharts(deviceSummary = {}) {
  // Sales Trend Chart
  const salesCtx = document.getElementById('salesTrendChart');
  if (salesCtx) {
    if (charts.salesTrend) charts.salesTrend.destroy();

    const last7Days = getLast7Days();
    // ⚠️ صفوف /sales فيها created_at مش sale_date — الفلترة على sale_date بس
    //    كانت بتسيب الرسمة مسطّحة على الصفر دايمًا
    const saleDay = (s) => String(s.sale_date || s.created_at || '');
    const salesByDay = last7Days.map(day => {
      return reportsData.sales?.filter(s => saleDay(s).startsWith(day)).reduce((sum, s) => sum + (parseFloat(s.total) || parseFloat(s.sell_price) || 0), 0) || 0;
    });
    const profitByDay = last7Days.map(day => {
      return reportsData.sales?.filter(s => saleDay(s).startsWith(day)).reduce((sum, s) => {
        const revenue = parseFloat(s.total) || parseFloat(s.sell_price) || 0;
        const cost = parseFloat(s.cost) || parseFloat(s.cost_at_sale) || parseFloat(s.purchase_cost) || 0;
        return sum + (revenue - cost);
      }, 0) || 0;
    });

    charts.salesTrend = new Chart(salesCtx, {
      type: 'line',
      data: {
        labels: last7Days.map(d => formatShortDate(d)),
        datasets: [
          { label: 'المبيعات', data: salesByDay, borderColor: '#3b82f6', backgroundColor: 'rgba(59,130,246,0.1)', tension: 0.4, fill: true },
          { label: 'الأرباح', data: profitByDay, borderColor: '#10b981', backgroundColor: 'rgba(16,185,129,0.1)', tension: 0.4, fill: true }
        ]
      },
      options: getChartOptions()
    });
  }

  // Revenue Distribution Chart
  const revenueCtx = document.getElementById('revenueDistChart');
  if (revenueCtx) {
    if (charts.revenueDist) charts.revenueDist.destroy();

    const deviceRevenue = Number(deviceSummary.soldValue) || 0;
    const accessoryRevenue = reportsData.sales?.filter(s => s.type === 'accessory').reduce((sum, s) => sum + (parseFloat(s.total) || 0), 0) || 0;

    // Include repairs revenue if available
    const repairsRevenue = (reportsData.repairs || []).reduce((sum, r) => sum + (parseFloat(r.total || r.total_cost || 0)), 0);

    const labels = repairsRevenue > 0 ? ['الأجهزة', 'الإكسسوارات', 'الصيانة'] : ['الأجهزة', 'الإكسسوارات'];
    const data = repairsRevenue > 0 ? [deviceRevenue, accessoryRevenue, repairsRevenue] : [deviceRevenue, accessoryRevenue];
    const colors = repairsRevenue > 0 ? ['#3b82f6', '#a855f7', '#f59e0b'] : ['#3b82f6', '#a855f7'];

    charts.revenueDist = new Chart(revenueCtx, {
      type: 'doughnut',
      data: {
        labels: labels,
        datasets: [{
          data: data,
          backgroundColor: colors,
          borderWidth: 0
        }]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: {
          legend: { position: 'bottom', labels: { color: '#8b93a6' } }
        }
      }
    });
  }
}

function renderTopProducts(deviceSummary = {}) {
  const container = document.getElementById('topProductsBody');

  // Combine devices and accessories sales
  const productSales = {};

  (deviceSummary.products || []).forEach(product => {
    const name = product.name || 'غير محدد';
    if (!productSales[name]) productSales[name] = { name, type: 'جهاز', qty: 0, revenue: 0 };
    productSales[name].qty += Number(product.qty) || 0;
    productSales[name].revenue += Number(product.revenue) || 0;
  });

  reportsData.sales?.filter(s => s.type === 'accessory').forEach(s => {
    const name = s.product_name || 'غير محدد';
    if (!productSales[name]) productSales[name] = { name, type: 'إكسسوار', qty: 0, revenue: 0 };
    productSales[name].qty += parseInt(s.quantity) || 1;
    productSales[name].revenue += parseFloat(s.total) || 0;
  });

  const sorted = Object.values(productSales).sort((a, b) => b.revenue - a.revenue).slice(0, 5);

  if (!sorted.length) {
    container.innerHTML = '<tr><td colspan="5" class="empty-state">لا توجد مبيعات</td></tr>';
    return;
  }

  container.innerHTML = sorted.map((p, i) => `
    <tr>
      <td>${i + 1}</td>
      <td>${p.name}</td>
      <td><span class="badge ${p.type === 'جهاز' ? 'badge-info' : 'badge-purple'}">${p.type}</span></td>
      <td>${p.qty}</td>
      <td><strong>${fmtMoney(p.revenue, { abbrev: false })}</strong></td>
    </tr>
  `).join('');
}

function renderTopClientsPreview(deviceSummary = {}) {
  const container = document.getElementById('topClientsBody');

  const clientSales = {};
  reportsData.sales?.forEach(s => {
    const name = s.client_name || 'نقدي';
    if (!clientSales[name]) clientSales[name] = { name, count: 0, total: 0 };
    clientSales[name].count++;
    clientSales[name].total += parseFloat(s.total) || parseFloat(s.sell_price) || 0;
  });

  (deviceSummary.clients || []).forEach(client => {
    const name = client.name || 'نقدي';
    if (!clientSales[name]) clientSales[name] = { name, count: 0, total: 0 };
    clientSales[name].count += Number(client.count) || 0;
    clientSales[name].total += Number(client.total) || 0;
  });

  const sorted = Object.values(clientSales).sort((a, b) => b.total - a.total).slice(0, 5);

  if (!sorted.length) {
    container.innerHTML = '<tr><td colspan="4" class="empty-state">لا توجد بيانات</td></tr>';
    return;
  }

  container.innerHTML = sorted.map((c, i) => `
    <tr>
      <td>${i + 1}</td>
      <td>${c.name}</td>
      <td>${c.count}</td>
      <td><strong>${fmtMoney(c.total, { abbrev: false })}</strong></td>
    </tr>
  `).join('');
}

// ═══════════════════════════════════════════════════════════════

