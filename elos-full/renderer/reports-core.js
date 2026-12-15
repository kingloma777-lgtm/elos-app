// 🧾 ضريبة السطر على الكمية المتبقية بعد المرتجع الجزئي (مراجعة Codex #4):
//    refund_amount شامل ضريبة الجزء المرتجع، فطرح vat_amount كاملة كان بيطرحها مرتين.
//    نفس دلالة stats.EXPR (الإيراد الصافي × نسبة الكمية المتبقية).
function vatForRemainingQty(s) {
  const vat = parseFloat(s && s.vat_amount) || 0;
  if (!vat) return 0;
  const qty = Math.abs(parseFloat(s.quantity) || 0);
  if (!(qty > 0)) return vat;
  const ret = Math.min(qty, Math.max(0, parseFloat(s.returned_quantity) || 0));
  return vat * (qty - ret) / qty;
}
window.vatForRemainingQty = vatForRemainingQty;
// ═══════════════════════════════════════════════════════════════
// 📊 ELOS ERP REPORTS & ANALYTICS SYSTEM v2.1
// نظام التقارير والتحليلات المتكامل
// ═══════════════════════════════════════════════════════════════

// Fallbacks if utils.js not loaded yet
if (!window.Logger) window.Logger = { log: () => {}, warn: () => {}, error: console.error, debug: () => {}, info: () => {} };
if (!window.escapeHtml) window.escapeHtml = (text) => { if (text === null || text === undefined) return ''; const div = document.createElement('div'); div.textContent = String(text); return div.innerHTML; };
const fmt = window.fmt;
const escapeHtml = window.escapeHtml;

// 🏷️ خلية تكلفة مع تمييز التكلفة الصفرية/المفقودة (تلميع محاسبي — يمنع ابتلاع الخسارة بصمت)
if (!window.costCell) window.costCell = (cost) => {
  const c = Number(cost) || 0;
  if (c > 0) return `${window.fmtMoney(c, { abbrev: false })}`;
  return `<span style="color:var(--warning,#f59e0b); font-weight:700;" title="تكلفة الشراء مفقودة — الربح المعروض قد يكون مضخّماً">⚠️ ${window.fmtMoney(c, { abbrev: false })}</span>`;
};
const costCell = window.costCell;

// ═══════════════════════════════════════════════════════════════
// ✅ [موحّد] تعريف "المصروف" في كل تقارير المصروفات/الربح — مصدر واحد لمنع التضارب.
//   يشمل: type='expense' (فئات غير مستبعدة) + سحب بـ sub_type operating_expense/salary
//   + الرواتب المسجّلة بـ reference_type='salary' (مسار صرف الرواتب لا يضبط sub_type
//     ولا affects_profit، فنقبلها صراحةً حتى لا تُستبعَد ولا تُحتسب خارج صافي الربح).
//   يستبعد: الإيداعات/المبيعات/التحويلات الداخلية/المصروف الرأسمالي/المرتجعات/العجز.
// ═══════════════════════════════════════════════════════════════
const REPORT_EXPENSE_SUBTYPES = ['salary', 'operating_expense'];
const REPORT_NOT_EXPENSE_CATEGORIES = ['مرتجعات مبيعات', 'مسحوبات درج الكاش', 'سحب لدرج الكاش', 'سحب لمرتجع', 'عجز كاش', 'تحويل لدرج الكاش', 'فائض سحب للدرج', 'زيادة كاش'];
function reportIsNotExpenseCategory(cat) {
  if (!cat) return false;
  const c = String(cat).trim();
  return REPORT_NOT_EXPENSE_CATEGORIES.includes(c) || c.includes('مرتجع') || c.includes('عجز') || c === 'سحب';
}
function reportIsSalaryTx(t) {
  return !!t && t.type === 'withdrawal' && (t.reference_type === 'salary' || t.sub_type === 'salary');
}
// ═══ مفاتيح المصروف الكانونية — من السيرفر مش منسوخة هنا ═══
// `safe-balance` بيرجّع `expense_keys` (نفس `SAFE.EXPENSE_KEYS` في db/stats.js).
// نسخها في الكلاينت كانت هتبقى نسخة تانية تنجرف عن الأصل بأول تعديل.
let REPORT_EXPENSE_KEYS = null;
// 👤 مفاتيح مسحوبات المالك (`owner_withdrawal_keys` من نفس الراوت) — الثابتة
//    + فئات المستخدم من نوع owner_withdrawal. الافتراضي الثابت بيشتغل لو
//    الراوت ما رجّعش المفاتيح (نسخة سيرفر أقدم) عشان السحب الشخصي مايرجعش
//    يتحسب خسارة بالصمت.
let REPORT_OWNER_WITHDRAWAL_KEYS = new Set(['owner_withdrawal', 'سحب شخصي', 'مسحوبات المالك']);
async function loadCanonicalExpenseKeys() {
  if (REPORT_EXPENSE_KEYS) return REPORT_EXPENSE_KEYS;
  try {
    const res = await fetch('elos-db://safe-balance');
    if (res.ok) {
      const d = await res.json();
      if (Array.isArray(d.expense_keys) && d.expense_keys.length) {
        REPORT_EXPENSE_KEYS = new Set(d.expense_keys.map(k => String(k).trim()));
      }
      if (Array.isArray(d.owner_withdrawal_keys) && d.owner_withdrawal_keys.length) {
        d.owner_withdrawal_keys.forEach(k => REPORT_OWNER_WITHDRAWAL_KEYS.add(String(k).trim()));
      }
    }
  } catch (e) { Logger.warn?.('[REPORTS] تعذّر جلب مفاتيح المصروف الكانونية', e); }
  return REPORT_EXPENSE_KEYS;
}

/** «ده سحب شخصي للمالك؟» — نفس تصنيف `stats.ownerWithdrawalWhere` على السيرفر */
function reportIsOwnerWithdrawalTx(t) {
  if (!t) return false;
  if (t.sub_type === 'owner_withdrawal') return true;
  const cat = String(t.category || '').trim();
  if (!cat) return false;
  return REPORT_OWNER_WITHDRAWAL_KEYS.has(cat) || cat.startsWith('سحب شخصي');
}

/**
 * «ده مصروف بيخصم من الربح؟» — لقائمة الدخل بس.
 * 🔴 السحب الشخصي مصروف بالتعريف العام (فلوس خرجت من الخزنة، وبيظهر في
 *    تبويب المصروفات) لكنه **مش خسارة**: بيقلّل حقوق الملكية مش الربح.
 *    كان بيتخصم من صافي الربح وبيقلب الشهر «خاسر» (حالة 2026-09-12:
 *    سحب 44,000 + 40,000). المرجع على السيرفر: `stats.profitExpenseWhere`.
 */
function reportIsProfitExpenseTx(t) {
  return reportIsExpenseTx(t) && !reportIsOwnerWithdrawalTx(t);
}

function reportIsExpenseTx(t) {
  if (!t) return false;
  if (t.type === 'deposit' || t.type === 'sale' || t.type === 'transfer') return false;
  if (t.sub_type === 'internal_transfer' || t.sub_type === 'capital_expense') return false;

  // ═══ التعريف الكانوني: whitelist بالمفاتيح ═══
  // 🔴 القديم كان بيرفض أي صف `affects_profit = 0` — **ومصاريف التشغيل
  //    الحقيقية بتتخزن كده فعلاً**. مقيس على بيانات الفحص: الكانوني بيقول
  //    530 (كهرباء 350 + مواصلات 180) والتقارير كانت بتقول **صفر**. يعني
  //    التقارير كانت بتقلّل المصروفات وتضخّم صافي الربح بنفس المقدار.
  //    والـwhitelist بتستبعد «سداد موردين» و«تحويل لدرج الكاش» **بالبناء**
  //    من غير ما نحتاج blacklist بالكلمات.
  if (REPORT_EXPENSE_KEYS) {
    if (t.type !== 'expense' && t.type !== 'withdrawal') return false;
    return REPORT_EXPENSE_KEYS.has(String(t.sub_type || t.category || '').trim());
  }

  // fallback: لو المفاتيح ما وصلتش من السيرفر، السلوك القديم بدل ما الرقم يبقى صفر
  if (t.description && t.description.includes('تحويل')) return false;
  if (reportIsSalaryTx(t)) return true;
  if (Number(t.affects_profit) === 0) return false;
  if (t.type === 'expense' || t.category === 'expense') {
    if (reportIsNotExpenseCategory(t.category)) return false;
    if (t.description && (t.description.includes('مرتجعات') || t.description.includes('عجز في الكاش'))) return false;
    return true;
  }
  if (t.type === 'withdrawal' && REPORT_EXPENSE_SUBTYPES.includes(t.sub_type)) return true;
  return false;
}

let currentTab = 'dashboard';
let charts = {};
let reportsData = {
  devices: [],
  accessories: [],
  sales: [],
  purchases: [],
  partners: [],
  distributions: [],
  clients: [],
  suppliers: [],
  cashflow: [],
  warehouses: [],
  accessorySales: [],  // حركات بيع الإكسسوارات
  accessoryPurchases: [],  // حركات شراء الإكسسوارات
  invoices: [],  // فواتير نقطة البيع
  repairs: [],  // تذاكر الصيانة
  supplierTransactions: [],  // معاملات الموردين (مشتريات، مدفوعات، مرتجعات)
  repairPartsPurchases: [],  // مشتريات قطع الصيانة
  repairPartsPosSales: [],   // مبيعات قطع الغيار من نقطة البيع
  repairPartsSales: []       // مبيعات قطع الغيار من الصيانة (مستهلكة/مخصومة)
};

const REPORT_TABLE_PAGE_SIZE = 50;
const reportTableState = {
  devices: { page: 1, total: 0, rows: [] },
  accessories: { page: 1, total: 0, rows: [] },
  invoices: { page: 1, pageSize: 100, total: 0, rows: [] }
};

// ✅ المحافظ الفعلية من قاعدة البيانات (للتقارير)
let paymentWallets = [];

let reportsSearchIndex = null;

function getReportsSearchIndex() {
  if (reportsSearchIndex) return reportsSearchIndex;
  reportsSearchIndex = new Map();
  document.querySelectorAll('.reports-nav-item[data-tab]').forEach(item => {
    const panel = document.getElementById(item.dataset.tab + 'Panel');
    reportsSearchIndex.set(item.dataset.tab, (panel?.innerText || '').toLocaleLowerCase('ar'));
  });
  return reportsSearchIndex;
}

function filterReportsNavigation(value) {
  const query = String(value || '').trim().toLocaleLowerCase('ar');
  const index = getReportsSearchIndex();
  let visibleCount = 0;

  document.querySelectorAll('.reports-nav-item[data-tab]').forEach(item => {
    const label = item.innerText.toLocaleLowerCase('ar');
    const matches = !query || label.includes(query) || (index.get(item.dataset.tab) || '').includes(query);
    item.hidden = !matches;
    if (matches) visibleCount++;
  });

  document.querySelectorAll('.reports-nav-group').forEach(group => {
    group.hidden = !group.querySelector('.reports-nav-item:not([hidden])');
  });

  const empty = document.getElementById('reportsSearchEmpty');
  if (empty) empty.style.display = visibleCount ? 'none' : 'block';
}
// ═══════════════════════════════════════════════════════════════
// 🎯 TAB SWITCHING
// ═══════════════════════════════════════════════════════════════
// 🗓️ تبويبات ليها فلتر فترة **خاص بها** جوّه اللوحة (آخر يوم/7 أيام/30 يوم/مخصص…
//    أو تاريخ/شهر). الفلتر العام فوق (من/إلى + تحديث) ما بيأثرش فيها أصلاً —
//    كل واحدة بتجيب بياناتها بفترتها — فوجوده معاها كان فلترين لنفس الحاجة
//    والمستخدم بيغيّر اللي فوق ومفيش حاجة بتتحرك. بيتخفى فيها ويرجع في الباقي.
const OWN_PERIOD_FILTER_TABS = new Set([
  'sales', 'repairs', 'salesReturns', 'purchases', 'purchaseReturns', 'invoices',
  'cashflow', 'profits', 'expenses', 'moneyTransfers', 'dailyReport', 'monthlyReport', 'taxEstimate'
]);
function syncGlobalDateFilters(tabName) {
  const el = document.getElementById('globalDateFilters');
  if (el) el.style.display = OWN_PERIOD_FILTER_TABS.has(tabName) ? 'none' : 'contents';
}
window.syncGlobalDateFilters = syncGlobalDateFilters;

async function switchTab(tabName) {
  currentTab = tabName;
  syncGlobalDateFilters(tabName);

  document.querySelectorAll('.reports-nav-item').forEach(item => {
    item.classList.toggle('active', item.dataset.tab === tabName);
  });

  document.querySelectorAll('.panel').forEach(panel => {
    panel.classList.remove('active');
  });

  document.getElementById(tabName + 'Panel')?.classList.add('active');

  // Load specific report data
  await loadTabData(tabName);

  const activePanel = document.getElementById(tabName + 'Panel');
  if (activePanel && window.LucideInit) LucideInit.autoReplaceEmojis(activePanel);
}

async function loadTabData(tabName) {
  switch(tabName) {
    case 'dashboard': await loadDashboard(); break;
    case 'devices': await loadDevicesReport(); break;
    case 'accessories': await loadAccessoriesReport(); break;
    case 'repairParts': await loadRepairPartsReport(); break;
    case 'sales': await loadSalesReport(); break;
    case 'repairs': await loadRepairsReport(); break;
    case 'purchases': await loadPurchasesReport(); break;
    case 'invoices': await loadInvoicesReport(); break;
    case 'partners': await loadPartnersReport(); break;
    case 'cashflow': await loadCashflowReport(); break;
    case 'clients': await loadClientsReport(); break;
    case 'capital': await loadCapitalReport(); break;
    case 'profits': await loadProfitsReport(); break;
    case 'taxEstimate':
      // 🧾 تقرير ضريبة القيمة المضافة فوق تقدير ضريبة الدخل (vat-report.js)
      if (typeof loadVatReport === 'function') loadVatReport();
      await loadTaxEstimateReport(); break;
    case 'expenses': await loadExpensesReport(); break;
    case 'salesReturns': await loadSalesReturnsReport(); break;
    case 'purchaseReturns': await loadPurchaseReturnsReport(); break;
    case 'moneyTransfers': await loadMoneyTransfersReport(); break;
    case 'dailyReport':
      // بيحمّل تلقائي بتاريخ النهارده أول فتحة — «عرض التقرير» فضل للتغيير اليدوي
      if (typeof ensureDailyReportLoaded === 'function') ensureDailyReportLoaded();
      break;
    case 'monthlyReport':
      // نفس التقرير اليومي على شهر كامل — بيحمّل تلقائي بالشهر الحالي أول فتحة
      if (typeof ensureMonthlyReportLoaded === 'function') ensureMonthlyReportLoaded();
      break;
    case 'productHistory':
      setTimeout(() => document.getElementById('productHistorySearch')?.focus(), 100);
      break;
  }
}

// ═══════════════════════════════════════════════════════════════
// 📊 LOAD ALL REPORTS
// ═══════════════════════════════════════════════════════════════
async function loadAllReports() {
  showToast('جاري تحميل التقارير...', 'info');

  try {
    const dateFrom = document.getElementById('dateFrom').value;
    const dateTo = document.getElementById('dateTo').value;

    // ⚠️ **الجداول الكبيرة اتشالت من هنا** (الأجهزة · الإكسسوارات · العملاء
    //    والموردين). كانت بتتسحب **كاملة** عند فتح الصفحة قبل ما المستخدم
    //    يشوف أي تقرير — والصفحة بتفتح على شبكة الكروت أصلاً. بقت بتتحمّل
    //    عند أول تقرير يحتاجها عبر `ensureReportData(...)` وبتتكاش.
    //    الباقي هنا **مفلتر بالفترة** أصلاً فتكلفته محدودة.
    await Promise.all([
      loadAccessorySalesData(dateFrom, dateTo),
      loadAccessoryPurchasesData(dateFrom, dateTo),  // مشتريات الإكسسوارات
      loadSalesData(dateFrom, dateTo),
      loadPurchasesData(dateFrom, dateTo),
      loadRepairPartsSalesData(dateFrom, dateTo),  // مبيعات قطع الغيار POS
      loadPartnersData(),
      loadCashflowData(dateFrom, dateTo)
    ]);

    // ⚠️ الدالة دي كانت **بتخفي كل اللوحات** بعد التحميل وخلاص — يعني زرار
    //    «تحديث» جنب فلتر التاريخ بيسحب داتا جديدة **وما بيعيدش رسم التقرير
    //    المفتوح**، فالمستخدم بيغيّر الفترة ويدوس تحديث والأرقام ما بتتحركش.
    //    السلوك ده صح **عند الإقلاع بس** (الصفحة بتفتح على شبكة الكروت).
    //    لو فيه لوحة مفتوحة فعلاً، بنعيد رسمها بالفترة الجديدة.
    const openPanel = document.querySelector('.panel.active');
    if (openPanel && currentTab) {
      await loadTabData(currentTab);
    } else {
      document.querySelectorAll('.panel').forEach(p => p.classList.remove('active'));
    }

    showToast('تم تحميل التقارير بنجاح', 'success');
  } catch (error) {
    Logger.error('Error loading reports:', error);
    showToast('خطأ في تحميل التقارير', 'error');
  }
}

// ═══════════════════════════════════════════════════════════════
// 📱 LOAD DATA FUNCTIONS
// ═══════════════════════════════════════════════════════════════
// ═══ التحميل الكسول للجداول الكبيرة (التقارير P0) ═══
// ⚠️ `loadAllReports()` كانت بتسحب **الأجهزة والإكسسوارات والعملاء والموردين
//    كاملين** عند فتح الصفحة — قبل ما المستخدم يشوف أي تقرير أصلاً (الصفحة
//    بتفتح على شبكة الكروت). محل بآلاف الأصناف بيدفع التمن ده كل مرة.
//    دلوقتي الجداول دي بتتحمّل **عند أول تقرير يحتاجها** وبتتكاش، والدوال
//    محتفظة بأسمائها وسلوكها عشان أي نداء قديم يفضل يشتغل.
const _dataLoaded = { devices: false, accessories: false, clients: false, repairParts: false };

async function loadDevicesData(force) {
  if (_dataLoaded.devices && !force) return;
  try {
    // 🔴 السقف الافتراضي للراوت 500 صف مرتّبين بـ`d.id DESC` — يعني
    //    أحدث 500 **جهاز اتسجّل**، مش أحدث 500 حركة. والقايمة دي بيتبني
    //    عليها تقارير على مستوى الصف (رأس المال · المخزون · خسارة التالف
    //    في الأرباح والخسائر). محل عنده أكتر من 500 جهاز: جهاز قديم
    //    (رقم صغير) اتهلك الشهر ده **مش بيتحسب في الخسارة** — والتقرير
    //    بيطلّع ربح أعلى من الحقيقة في صمت.
    //    (نفس عيل قايمة الفواتير اللي اتقفل.)
    const response = await fetch('elos-db://inventory?limit=100000');
    if (response.ok) {
      const data = await response.json();
      reportsData.devices = Array.isArray(data) ? data : (data.devices || data.inventory || []);
      _dataLoaded.devices = true;
    }
  } catch (e) {
    Logger.error('Error loading devices:', e);
    reportsData.devices = [];
  }
}

async function loadAccessoriesData(force) {
  if (_dataLoaded.accessories && !force) return;
  try {
    const response = await fetch('elos-db://accessories');
    if (response.ok) {
      const data = await response.json();
      // API returns { accessories: [...] } - extract the array
      reportsData.accessories = Array.isArray(data) ? data : (data.accessories || []);
      _dataLoaded.accessories = true;
    }
  } catch (e) {
    Logger.error('Error loading accessories:', e);
    reportsData.accessories = [];
  }
}

// بيتنادى في أول كل تقرير محتاج الجداول دي — بيحمّل مرة واحدة بس.
async function ensureReportData(...kinds) {
  const jobs = [];
  if (kinds.includes('devices')) jobs.push(loadDevicesData());
  if (kinds.includes('accessories')) jobs.push(loadAccessoriesData());
  if (kinds.includes('clients')) jobs.push(loadClientsData());
  if (kinds.includes('repairParts')) jobs.push(loadRepairPartsData());
  await Promise.all(jobs);
}

async function loadDashboardSummaries() {
  const stockThreshold = parseInt((JSON.parse(localStorage.getItem('appSettings') || '{}')).stockThreshold, 10) || 5;
  const [devicesRes, accessoriesRes, repairPartsRes] = await Promise.all([
    fetch('elos-db://inventory-stats?report_summary=true'),
    fetch(`elos-db://accessories?report_summary=true&threshold=${stockThreshold}`),
    fetch('elos-db://repair-parts?capital_summary=true')
  ]);
  return {
    devices: devicesRes.ok ? await devicesRes.json() : {},
    accessories: accessoriesRes.ok ? await accessoriesRes.json() : {},
    repairParts: repairPartsRes.ok ? await repairPartsRes.json() : {}
  };
}

async function loadAccessorySalesData(dateFrom, dateTo) {
  try {
    // جلب حركات البيع من accessory_movements
    let url = 'elos-db://accessory-movements?type=sale';
    if (dateFrom && dateTo) url += `&from=${dateFrom}&to=${dateTo}`;
    Logger.log('[REPORTS] Fetching accessory sales from:', url);
    const response = await fetch(url);
    Logger.log('[REPORTS] Accessory sales response status:', response.status);
    if (response.ok) {
      const data = await response.json();
      Logger.log('[REPORTS] Accessory sales raw data:', data);
      reportsData.accessorySales = Array.isArray(data) ? data : (data.movements || []);
      Logger.log('[REPORTS] Accessory sales stored:', reportsData.accessorySales.length, 'records');
    } else {
      Logger.error('[REPORTS] Failed to load accessory sales:', response.status);
      reportsData.accessorySales = [];
    }
  } catch (e) {
    Logger.error('[REPORTS] Error loading accessory sales:', e);
    reportsData.accessorySales = [];
  }
}

async function loadAccessoryPurchasesData(dateFrom, dateTo) {
  try {
    // جلب حركات الشراء من accessory_movements
    let url = 'elos-db://accessory-movements?type=purchase';
    if (dateFrom && dateTo) url += `&from=${dateFrom}&to=${dateTo}`;
    const response = await fetch(url);
    if (response.ok) {
      const data = await response.json();
      reportsData.accessoryPurchases = Array.isArray(data) ? data : (data.movements || []);
      Logger.log('[REPORTS] Accessory purchases loaded:', reportsData.accessoryPurchases.length);
    } else {
      reportsData.accessoryPurchases = [];
    }
  } catch (e) {
    Logger.error('[REPORTS] Error loading accessory purchases:', e);
    reportsData.accessoryPurchases = [];
  }
}

// جلب بيانات قطع الغيار
async function loadRepairPartsData(force) {
  if (_dataLoaded.repairParts && !force) return;
  try {
    const response = await fetch('elos-db://repair-parts?all=true');
    if (response.ok) {
      const data = await response.json();
      reportsData.repairParts = Array.isArray(data) ? data : (data.parts || []);
      _dataLoaded.repairParts = true;
      Logger.log('[REPORTS] Repair parts loaded:', reportsData.repairParts.length);
    }
  } catch (e) {
    Logger.error('[REPORTS] Error loading repair parts:', e);
    reportsData.repairParts = [];
  }
}

// جلب مبيعات قطع الغيار (نقطة البيع + الصيانة)
async function loadRepairPartsSalesData(dateFrom, dateTo) {
  reportsData.repairPartsPosSales = [];
  reportsData.repairPartsSales = [];
  if (!dateFrom || !dateTo) return;
  try {
    // مبيعات قطع الغيار من نقطة البيع — كل الصفحات مش أول 5,000 (نفس سبب fetchAllSales)
    reportsData.repairPartsPosSales = await fetchAllRepairPartsPosSales(dateFrom, dateTo);
    Logger.log('[REPORTS] Repair parts POS sales:', reportsData.repairPartsPosSales.length);
  } catch (e) {
    Logger.warn('[REPORTS] Error loading repair parts POS sales:', e);
  }
  try {
    // مبيعات قطع الغيار من الصيانة (مستهلكة/مخصومة عند التسليم)
    const repUrl = `elos-db://repair-parts-sales?from=${dateFrom}&to=${dateTo}`;
    const repRes = await fetch(repUrl);
    if (repRes.ok) {
      const repData = await repRes.json();
      reportsData.repairPartsSales = Array.isArray(repData) ? repData : [];
      Logger.log('[REPORTS] Repair parts (maintenance) sales:', reportsData.repairPartsSales.length);
    }
  } catch (e) {
    Logger.warn('[REPORTS] Error loading repair parts sales:', e);
  }
}

// 🔴 راوت /sales من غير `page` بيقصّ النتيجة على آخر 500 صف «لمنع النتائج
//    الضخمة». تقرير الأرباح كان بيجمع الربح من الـ500 دول بس: عميل عنده 1,043
//    عملية في 30 يوم شاف 196 ألف في التقرير و597 ألف في صفحة المبيعات لنفس
//    الفترة. بنلفّ على الصفحات (أقصى حجم صفحة في السيرفر 200) لحد ما تخلص.
async function fetchAllSales(dateFrom, dateTo) {
  const base = 'elos-db://sales?include_returned=true&pageSize=200'
    + (dateFrom && dateTo ? `&from=${dateFrom}&to=${dateTo}` : '');
  const all = [];
  for (let page = 1; page <= 500; page++) {
    const response = await fetch(`${base}&page=${page}`);
    if (!response.ok) throw new Error(await response.text());
    const data = await response.json();
    const rows = Array.isArray(data) ? data : (data.data || data.sales || []);
    all.push(...rows);
    if (Array.isArray(data) || !data.pagination?.hasNext) break;
  }
  return all;
}

// نفس اللفّ لراوت /repair-parts-pos-sales (limit/offset، أصله 100 صف)
async function fetchAllRepairPartsPosSales(dateFrom, dateTo) {
  const PAGE = 1000;
  const base = 'elos-db://repair-parts-pos-sales?limit=' + PAGE
    + (dateFrom && dateTo ? `&from=${dateFrom}&to=${dateTo}` : '');
  const all = [];
  for (let offset = 0; offset < PAGE * 500; offset += PAGE) {
    const response = await fetch(`${base}&offset=${offset}`);
    if (!response.ok) throw new Error(await response.text());
    const data = await response.json();
    const rows = Array.isArray(data) ? data : (data.sales || []);
    all.push(...rows);
    if (rows.length < PAGE) break;
  }
  return all;
}

// 🔴 راوت /safe-transactions غير المرقّم بيقصّ على **آخر 1000 صف** (UNPAGED_CAP
//    في db.js). عميل «الكينج» (2026-09-17): سبتمبر فيه أكتر من 1000 حركة خزنة
//    (توريد أجهزة + صرف موردين)، فتقرير الأرباح كان شايف آخر 1000 بس — مصروفات
//    أول الشهر (إيجار 3,000 + مواصلات + أعمال خير…) وإيراد 300 طاروا من الحساب،
//    وصافي الربح طلع 306,002 بدل 299,647 اللي العميل حسبه بإيده. نفس فخ /sales
//    (fetchAllSales فوق): بنلفّ على الصفحات المرقّمة لحد ما تخلص.
async function fetchAllSafeTransactions(dateFrom, dateTo) {
  const base = 'elos-db://safe-transactions?limit=200'
    + (dateFrom ? `&from=${dateFrom}` : '') + (dateTo ? `&to=${dateTo}` : '');
  const all = [];
  for (let page = 1; page <= 1000; page++) {
    const response = await fetch(`${base}&page=${page}`);
    if (!response.ok) throw new Error(await response.text());
    const data = await response.json();
    const rows = Array.isArray(data) ? data : (data.transactions || []);
    all.push(...rows);
    if (Array.isArray(data) || !data.pagination?.has_next) break;
  }
  return all;
}

async function loadSalesData(dateFrom, dateTo) {
  try {
    reportsData.sales = await fetchAllSales(dateFrom, dateTo);
  } catch (e) {
    Logger.error('Error loading sales:', e);
    reportsData.sales = [];
  }
}

async function loadPurchasesData(dateFrom, dateTo) {
  try {
    // جلب مشتريات الأجهزة
    let url = 'elos-db://purchases';
    if (dateFrom && dateTo) url += `?from=${dateFrom}&to=${dateTo}`;
    const response = await fetch(url);
    if (response.ok) {
      const data = await response.json();
      reportsData.purchases = Array.isArray(data) ? data : (data.purchases || []);
    }

    // ✅ جلب معاملات الموردين (مشتريات، مدفوعات، مرتجعات)
    try {
      let supplierTxUrl = 'elos-db://supplier-transactions';
      if (dateFrom && dateTo) supplierTxUrl += `?from=${dateFrom}&to=${dateTo}`;
      const supplierTxRes = await fetch(supplierTxUrl);
      if (supplierTxRes.ok) {
        const supplierTxData = await supplierTxRes.json();
        reportsData.supplierTransactions = Array.isArray(supplierTxData)
          ? supplierTxData
          : (supplierTxData.transactions || []);
        Logger.log('[REPORTS] Loaded supplier transactions:', reportsData.supplierTransactions.length);
      }
    } catch (e) {
      Logger.warn('[REPORTS] Could not load supplier transactions:', e);
      reportsData.supplierTransactions = [];
    }

    // ✅ جلب مشتريات قطع الصيانة (repair_parts_movements من نوع purchase)
    try {
      let repairPartsPurchasesUrl = 'elos-db://repair-parts-purchases';
      if (dateFrom && dateTo) repairPartsPurchasesUrl += `?from=${dateFrom}&to=${dateTo}`;
      const repairPartsRes = await fetch(repairPartsPurchasesUrl);
      if (repairPartsRes.ok) {
        const repairPartsData = await repairPartsRes.json();
        reportsData.repairPartsPurchases = Array.isArray(repairPartsData)
          ? repairPartsData
          : (repairPartsData.purchases || repairPartsData.movements || []);
        Logger.log('[REPORTS] Loaded repair parts purchases:', reportsData.repairPartsPurchases?.length || 0);
      } else {
        reportsData.repairPartsPurchases = [];
      }
    } catch (e) {
      Logger.warn('[REPORTS] Could not load repair parts purchases:', e);
      reportsData.repairPartsPurchases = [];
    }
  } catch (e) {
    Logger.error('Error loading purchases:', e);
    reportsData.purchases = [];
    reportsData.supplierTransactions = [];
    reportsData.repairPartsPurchases = [];
  }
}

async function loadPartnersData() {
  try {
    const response = await fetch('elos-db://partners');
    if (response.ok) {
      const data = await response.json();
      reportsData.partners = Array.isArray(data) ? data : (data.partners || []);
    }

    const distResponse = await fetch('elos-db://partner-distributions');
    if (distResponse.ok) {
      const distData = await distResponse.json();
      reportsData.distributions = Array.isArray(distData) ? distData : (distData.distributions || []);
    }
  } catch (e) {
    Logger.error('Error loading partners:', e);
    reportsData.partners = [];
    reportsData.distributions = [];
  }
}

async function loadClientsData() {
  if (_dataLoaded.clients && !arguments[0]) return;   // كسول ومكاش زي إخواته
  try {
    const clientsRes = await fetch('elos-db://clients');
    if (clientsRes.ok) {
      const clientsData = await clientsRes.json();
      reportsData.clients = Array.isArray(clientsData) ? clientsData : (clientsData.clients || []);
      _dataLoaded.clients = true;
    }

    const suppliersRes = await fetch('elos-db://suppliers');
    if (suppliersRes.ok) {
      const suppliersData = await suppliersRes.json();
      reportsData.suppliers = Array.isArray(suppliersData) ? suppliersData : (suppliersData.suppliers || []);
    }
  } catch (e) {
    Logger.error('Error loading clients:', e);
    reportsData.clients = [];
    reportsData.suppliers = [];
  }
}

async function loadCashflowData(dateFrom, dateTo) {
  try {
    // جلب حركات الخزينة فقط (safe_transactions)
    // ملاحظة: نعرض حركات الخزينة فقط لأن cash_ledger يحتوي على نفس العمليات
    // وعرض الاتنين معاً يؤدي لتكرار العمليات
    // ⚠️ كل الصفحات — النداء غير المرقّم بيقصّ على آخر 1000 صف (راجع fetchAllSafeTransactions)
    const safeTransactions = await fetchAllSafeTransactions(dateFrom && dateTo ? dateFrom : null, dateFrom && dateTo ? dateTo : null);

    // ترتيب حسب التاريخ (الأقدم أولاً)
    safeTransactions.sort((a, b) => new Date(a.created_at) - new Date(b.created_at));

    // حساب الرصيد التراكمي
    let runningBalance = 0;
    safeTransactions.forEach(t => {
      const amount = parseFloat(t.amount) || 0;
      // الإيداع والمبيعات = تدفق داخل (زيادة)
      // السحب والمصروفات والمشتريات والتحويل = تدفق خارج (نقص)
      if (['deposit', 'sale'].includes(t.type)) {
        runningBalance += amount;
      } else {
        runningBalance -= amount;
      }
      t.balance = runningBalance;
      t.source = 'safe';
    });

    reportsData.cashflow = safeTransactions;
    reportsData.safeTransactions = safeTransactions;

    Logger.log('[REPORTS] Cashflow loaded:', safeTransactions.length, 'transactions');
  } catch (e) {
    Logger.error('Error loading cashflow:', e);
    reportsData.cashflow = [];
  }
}

// ═══════════════════════════════════════════════════════════════
// 📅 REPORT PERIOD FILTER (مشترك لجميع التبويبات)
// prefix: sales | purchases | purchaseReturns | invoice | cashflow | profit | expense
// ═══════════════════════════════════════════════════════════════
function getReportFilterDates(prefix) {
  const today = new Date();
  const getYMD = (d) => {
    const y = d.getFullYear(), m = String(d.getMonth() + 1).padStart(2, '0'), day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  };
  const periodEl = document.getElementById(prefix + 'PeriodFilter');
  const period = periodEl?.value || 'last_month';
  const fromEl = document.getElementById(prefix + 'DateFrom');
  const toEl = document.getElementById(prefix + 'DateTo');
  let dateFrom, dateTo;
  if (period === 'custom') {
    dateFrom = fromEl?.value || '';
    dateTo = toEl?.value || '';
    return { dateFrom, dateTo };
  }
  switch (period) {
    case 'last_day':
      dateFrom = dateTo = getYMD(today);
      break;
    case 'last_7': {
      const d7 = new Date(today);
      d7.setDate(today.getDate() - 6);
      dateFrom = getYMD(d7);
      dateTo = getYMD(today);
      break;
    }
    case 'last_month': {
      // 🔴 كان «من أول الشهر الحالي لليوم»: في أول أيام الشهر بيغطي يوم أو
      //    يومين فتقرير الأرباح يطلّع صفر بينما صفحة المبيعات (آخر 30 يوم)
      //    بتقول مئات الآلاف — نفس التسمية بمعنيين. بقى 30 يوم منتهيين
      //    النهارده زي صفحة المبيعات، والشهر الحالي بقى خيار مستقل this_month.
      const d30 = new Date(today);
      d30.setDate(today.getDate() - 29);
      dateFrom = getYMD(d30);
      dateTo = getYMD(today);
      break;
    }
    case 'this_month': {
      // الشهر الحالي من أول الشهر لليوم (مش الشهر السابق)
      const firstOfMonth = new Date(today.getFullYear(), today.getMonth(), 1);
      dateFrom = getYMD(firstOfMonth);
      dateTo = getYMD(today);
      break;
    }
    case 'last_3_months': {
      const d3 = new Date(today.getFullYear(), today.getMonth() - 2, 1);
      dateFrom = getYMD(d3);
      dateTo = getYMD(today);
      break;
    }
    case 'last_year': {
      // 🔴 كانت بتحسب **السنة الميلادية اللي فاتت كاملة** (1 يناير →
      //    31 ديسمبر للسنة السابقة) — يعني النطاق بينتهي قبل النهارده بشهور،
      //    والداتا الحالية كلها بره الفلتر فكل التقارير بتطلّع أصفار.
      //    وهي الخيار الوحيد اللي مانتهاش بالنهارده؛ باقي الخيارات كلها
      //    نوافذ متحركة بتنتهي النهارده. بقت 12 شهر منتهيين النهارده،
      //    بنفس أسلوب `last_3_months` (بداية الشهر).
      const d12 = new Date(today.getFullYear(), today.getMonth() - 11, 1);
      dateFrom = getYMD(d12);
      dateTo = getYMD(today);
      break;
    }
    default:
      dateFrom = getYMD(new Date(today.getFullYear(), today.getMonth(), 1));
      dateTo = getYMD(today);
  }
  if (fromEl) fromEl.value = dateFrom;
  if (toEl) toEl.value = dateTo;
  return { dateFrom, dateTo };
}

function applyReportPeriodFilter(prefix) {
  const period = document.getElementById(prefix + 'PeriodFilter')?.value || '';
  const group = document.getElementById(prefix + 'CustomDatesGroup');
  if (group) group.style.display = period === 'custom' ? 'flex' : 'none';
  if (period !== 'custom') getReportFilterDates(prefix);
}

function getSalesFilterDates() { return getReportFilterDates('sales'); }
function applySalesPeriodFilter() { applyReportPeriodFilter('sales'); }

// 🚀 INITIALIZATION
// ═══════════════════════════════════════════════════════════════
window.addEventListener('DOMContentLoaded', async () => {
  Logger.log('📊 ELOS ERP Reports System v2.1 - Initializing...');

  // Set default date range
  // ⚠️ valueAsDate بيفسّر التاريخ UTC — قبل الساعة 2-3 صباحًا بتوقيت مصر
  //    كان بيرجع **يوم أمس** فالنطاق الافتراضي كان بيستبعد النهارده كله.
  const today = new Date();
  const firstDay = new Date(today.getFullYear(), today.getMonth(), 1);
  const localYMD = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  document.getElementById('dateFrom').value = localYMD(firstDay);
  document.getElementById('dateTo').value = localYMD(today);

  // مفاتيح المصروف الكانونية **قبل** أي تقرير — الترتيب مقصود: لو التقارير
  // اشتغلت قبلها هتقع على الـfallback القديم وتطلّع أرقام مختلفة عن الكانوني.
  await loadCanonicalExpenseKeys();

  // Load all reports
  await loadAllReports();
  await switchTab(currentTab);

  Logger.log('✅ ELOS ERP Reports System Ready!');
});

// ═══════════════════════════════════════════════════════════════

// Shared report presentation/export helpers.
function exportToCSV(data, filename) {
  if (!data || !data.length) {
    showToast('لا توجد بيانات للتصدير', 'warning');
    return;
  }

  const headers = Object.keys(data[0]);
  const csv = [
    headers.join(','),
    ...data.map(row => headers.map(h => `"${row[h] || ''}"`).join(','))
  ].join('\n');

  const blob = new Blob(['\ufeff' + csv], { type: 'text/csv;charset=utf-8' });
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = filename;
  link.click();

  showToast('تم التصدير بنجاح', 'success');
}

function getRepairStatusLabel(status) {
  const labels = {
    'received': 'مستلم',
    'diagnosing': 'قيد الفحص',
    'waiting_approval': 'في انتظار الموافقة',
    'in_repair': 'تحت الصيانة',
    'ready': 'جاهز للتسليم',
    'delivered': 'تم التسليم',
    'cancelled': 'ملغي',
    'canceled': 'ملغي',
    'open': 'مفتوحة',
    'closed': 'مقفولة',
    'unknown': 'غير معروف'
  };
  return labels[status] || status;
}

function formatDate(dateStr) {
  if (!dateStr) return '-';
  const d = new Date(dateStr);
  if (isNaN(d.getTime())) return '-';
  return d.toLocaleDateString('ar-EG-u-nu-latn');
}

function formatShortDate(dateStr) {
  if (!dateStr) return '-';
  const d = new Date(dateStr);
  if (isNaN(d.getTime())) return '-';
  return `${d.getDate()}/${d.getMonth() + 1}`;
}

function getLast7Days() {
  const days = [];
  // ✅ F6: تنسيق محلي — UTC يزحلق اليوم في مصر فتختلّ محاذاة بيانات الـchart مع تسمياتها
  const getYMD = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  for (let i = 6; i >= 0; i--) {
    const d = new Date();
    d.setDate(d.getDate() - i);
    days.push(getYMD(d));
  }
  return days;
}

function getChartOptions() {
  const gridColor = getComputedStyle(document.documentElement).getPropertyValue('--chart-grid').trim() || 'rgba(0, 0, 0, 0.1)';
  const textColor = getComputedStyle(document.documentElement).getPropertyValue('--chart-text').trim() || '#6c757d';
  return {
    responsive: true,
    maintainAspectRatio: false,
    plugins: { legend: { labels: { color: textColor } } },
    scales: {
      y: { ticks: { color: textColor }, grid: { color: gridColor } },
      x: { ticks: { color: textColor }, grid: { display: false } }
    }
  };
}

function getBarChartOptions() {
  const gridColor = getComputedStyle(document.documentElement).getPropertyValue('--chart-grid').trim() || 'rgba(0, 0, 0, 0.1)';
  const textColor = getComputedStyle(document.documentElement).getPropertyValue('--chart-text').trim() || '#6c757d';
  return {
    responsive: true,
    maintainAspectRatio: false,
    plugins: { legend: { labels: { color: textColor } } },
    scales: {
      y: { beginAtZero: true, ticks: { color: textColor }, grid: { color: gridColor } },
      x: { ticks: { color: textColor }, grid: { display: false } }
    }
  };
}

function showToast(message, type = 'success') {
  document.querySelectorAll('.toast').forEach(t => t.remove());

  const toast = document.createElement('div');
  toast.style.cssText = `
    position: fixed; top: 80px; left: 50%; transform: translateX(-50%);
    background: ${type === 'success' ? '#10b981' : type === 'error' ? '#ef4444' : type === 'warning' ? '#f59e0b' : '#3b82f6'};
    color: white; padding: 12px 24px; border-radius: 10px; font-weight: 600;
    z-index: 10000; animation: fadeIn 0.3s ease;
  `;
  toast.textContent = message;
  document.body.appendChild(toast);

  setTimeout(() => {
    toast.style.animation = 'fadeIn 0.3s reverse';
    setTimeout(() => toast.remove(), 300);
  }, 3000);
}

function repairNetTotal(ticket) {
  const base = Number(ticket.total_cost != null ? ticket.total_cost : (ticket.package_price || 0)) || 0;
  const dv = Number(ticket.discount_value || 0);
  if (ticket.discount_type === 'percentage' && dv > 0) return base * (1 - Math.min(dv, 100) / 100);
  if (ticket.discount_type === 'fixed' && dv > 0) return Math.max(0, base - dv);
  return base;
}

