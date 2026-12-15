// ═══════════════════════════════════════════════════════════════
// 🔧 ELOS REPAIRS SYSTEM - Repair Tickets Management
// ═══════════════════════════════════════════════════════════════

// Logger fallback if utils.js not loaded yet
if (!window.Logger) window.Logger = { log: () => {}, warn: () => {}, error: console.error, debug: () => {}, info: () => {} };

// fmt fallback if utils.js not loaded yet
if (!window.fmt) window.fmt = (n, decimals = 2) => Number(n || 0).toLocaleString('en-US', { minimumFractionDigits: decimals, maximumFractionDigits: decimals });

// escapeHtml fallback if utils.js not loaded yet
if (!window.escapeHtml) window.escapeHtml = (text) => { if (text === null || text === undefined) return ''; const div = document.createElement('div'); div.textContent = String(text); return div.innerHTML; };

// ═══════════════════════════════════════════════════════════════
// 🛡️ GLOBAL ERROR BOUNDARIES
// ═══════════════════════════════════════════════════════════════
(function initGlobalErrorHandlers() {
  window.addEventListener('error', (event) => {
    Logger.error('🔴 Global Error:', {
      message: event.message,
      filename: event.filename,
      lineno: event.lineno,
      colno: event.colno,
      error: event.error
    });

    if (typeof showToast === 'function') {
      showToast('حدث خطأ غير متوقع', 'error');
    }

    event.preventDefault();
  });

  window.addEventListener('unhandledrejection', (event) => {
    Logger.error('🔴 Unhandled Promise Rejection:', event.reason);

    if (typeof showToast === 'function') {
      const message = event.reason?.message || 'حدث خطأ في العملية';
      showToast(message, 'error');
    }

    event.preventDefault();
  });

  Logger.log('✅ Repairs: Global error handlers initialized');
})();

// ═══════════════════════════════════════════════════════════════
// 🛡️ OVERLAY GUARD - حماية ضد تعليق المودالات
// ═══════════════════════════════════════════════════════════════
(function initOverlayGuard() {
  function cleanupStaleOverlays() {
    // تنظيف المودالات اللي بتستخدم .active (repairs-modal)
    document.querySelectorAll('.repairs-modal').forEach(modal => {
      if (!modal.classList.contains('active')) return; // مش ظاهر
      const container = modal.querySelector('.modal-content, .repairs-modal-content, [class*="content"]');
      if (container && container.offsetHeight > 0) return; // شغال فعلاً
      Logger.warn('[OverlayGuard] 🧹 تنظيف modal عالق:', modal.id);
      modal.classList.remove('active');
    });

    // تنظيف المودالات اللي بتستخدم .show (dayClosingModal, printPromptModal)
    document.querySelectorAll('.day-closing-modal-overlay.show, .print-prompt-modal-overlay.show').forEach(modal => {
      const container = modal.querySelector('[class*="content"], [class*="container"]');
      if (container && container.offsetHeight > 0) return;
      Logger.warn('[OverlayGuard] 🧹 تنظيف overlay عالق:', modal.id);
      modal.classList.remove('show');
    });

    // تنظيف أي مودال ديناميكي عالق
    document.querySelectorAll('.modal[style*="display: flex"], .modal-overlay[style*="display: flex"]').forEach(modal => {
      const container = modal.querySelector('[class*="content"], [class*="container"]');
      if (container && container.offsetHeight > 0) return;
      Logger.warn('[OverlayGuard] 🧹 تنظيف dynamic modal عالق:', modal.id);
      modal.style.display = 'none';
    });
  }

  // فحص دوري كل 3 ثواني
  setInterval(() => {
    const hasActiveModal = document.querySelector(
      '.repairs-modal.active, .day-closing-modal-overlay.show, .print-prompt-modal-overlay.show'
    );
    if (!hasActiveModal) cleanupStaleOverlays();
  }, 3000);

  // لو اليوزر ضغط على body = في overlay عالق
  document.addEventListener('click', (e) => {
    if (e.target === document.body || e.target === document.documentElement) {
      cleanupStaleOverlays();
    }
  }, true);

  Logger.log('✅ Repairs: Overlay guard initialized');
})();

// ═══════════════════════════════════════════════════════════════
// 📦 STATE
// ═══════════════════════════════════════════════════════════════
let tickets = [];
let allTickets = []; // Full source of tickets for search

// 🏢 شارة الفرع — بتبان **بس** لما النتيجة فيها أكتر من فرع (يعني الإدارة
//    مبدّلة على «كل الفروع مجمّعة»). في العرض العادي شارة على كل صف
//    بتكرّر معلومة معروفة وبتاكل مساحة من غير فايدة.
function branchChipHtml(row) {
  try {
    if (!row || !row.branch_name) return '';
    const many = new Set(allTickets.map(t => t.branch_id)).size > 1;
    if (!many) return '';
    return '<span class="branch-chip" title="فرع التذكرة">' +
           window.escapeHtml(row.branch_name) + '</span>';
  } catch (_) { return ''; }
}
let filteredTickets = []; // Current filtered view
let activeRowIndex = -1; // Keyboard navigation index
let quickSearchTerm = ''; // Current search term
let accessories = [];
let isLoading = false;
let currentRepairId = null;
let paymentWallets = []; // قائمة المحافظ المتاحة
let currentViewMode = 'table'; // 'table' or 'kanban'
let employees = []; // قائمة الموظفين (للاختيار كفني)
let technicianFilter = ''; // فلتر حسب الفني: '' = الكل، أو اسم الفني
let statusFilter = ''; // فلتر حسب الحالة: '' = الكل، أو اسم الحالة
const REPAIRS_PAGE_SIZE = 50;
let repairsCurrentPage = 1;

// Device category labels
const DEVICE_CATEGORIES = {
  'mobile': 'موبايل',
  'tablet': 'تابلت',
  'laptop': 'لابتوب',
  'desktop': 'كمبيوتر',
  'printer': 'طابعة',
  'other': 'أخرى'
};
// 🧵 مسميات فئات كل الأنشطة (js/industry.js) — عشان تذكرة اتعملت بنشاط تاني
//    تتعرض باسمها حتى لو المحل غيّر نشاطه. الموبايل بيضيف نفس الـ6 اللي فوق.
if (window.ELOS_INDUSTRY) {
  ELOS_INDUSTRY.codes().forEach(code => (ELOS_INDUSTRY.get(code).repairCategories || []).forEach(c => {
    if (!DEVICE_CATEGORIES[c.value]) DEVICE_CATEGORIES[c.value] = c.label;
  }));
}
// الفئة الافتراضية للتذكرة الجديدة (موبايل: mobile زي زمان)
// «الجهاز» في التقارير والإيصالات المطبوعة من هنا حسب النشاط
function repairDeviceWord() {
  return window.ELOS_INDUSTRY && ELOS_INDUSTRY.current() === 'sewing' ? 'الماكينة' : 'الجهاز';
}
function defaultRepairCategory() {
  return (window.ELOS_INDUSTRY && ELOS_INDUSTRY.profile().defaultRepairCategory) || 'mobile';
}

// ═══════════════════════════════════════════════════════════════
// 📱 اسم الجهاز للعرض
//    خانة «الشركة» في الاستلام اختيارية، والـ placeholder بتاع خانة
//    «الجهاز» بيقول «مثال: iPhone 13 Pro» — فالمستخدم بيكتب الماركة
//    مع الموديل ويسيب الشركة فاضية، وده تمام. المشكلة لما يكتب «12»
//    بس: الجهاز بيتعرض «12» في التذكرة والجدول والواتساب ومحدش عارف
//    جهاز إيه (في الداتا الحالية 2 من 3 تذاكر كده).
//    الحل: الموديل اللي فيه كلمة (٣ حروف فأكتر) بيتعرض زي ما هو،
//    واللي مفيهوش بيتسبق بنوع الجهاز → «موبايل 12».
// ═══════════════════════════════════════════════════════════════
// ء-ي = حروف عربية بس. مش بنستخدم ؀-ۿ كامل لأن
// الأرقام العربية ٠-٩ (٠-٩) جواه، فـ «١٢» كانت هتعدّي كأنها كلمة.
const DEVICE_MODEL_HAS_WORD = /[A-Za-zء-ي]{3,}/;

function deviceLabel(ticket) {
  const categoryLabel = DEVICE_CATEGORIES[ticket.device_category] || ticket.device_category || '';
  const brand = (ticket.device_brand || '').trim();
  const model = (ticket.device_model || '').trim();

  if (brand) return [brand, model].filter(Boolean).join(' ');
  if (!model) return categoryLabel || '-';
  if (DEVICE_MODEL_HAS_WORD.test(model)) return model;
  return categoryLabel ? `${categoryLabel} ${model}` : model;
}

// ═══════════════════════════════════════════════════════════════
// 📊 أعمدة الكانبان
//    مصدر واحد للرسم والتنقل بالكيبورد ومناطق الإفلات — قبل كده كانت
//    الأعمدة مكتوبة بإيدين في 3 أماكن (كائن statusGroups، و6 نداءات
//    renderKanbanColumn، والماركب).
// ═══════════════════════════════════════════════════════════════
const KANBAN_COLUMNS = [
  { key: 'received',         bodyId: 'kanbanReceived',   countId: 'kanbanCountReceived' },
  { key: 'diagnosing',       bodyId: 'kanbanDiagnosing', countId: 'kanbanCountDiagnosing' },
  { key: 'waiting_approval', bodyId: 'kanbanWaiting',    countId: 'kanbanCountWaiting' },
  { key: 'in_repair',        bodyId: 'kanbanInRepair',   countId: 'kanbanCountInRepair' },
  { key: 'ready',            bodyId: 'kanbanReady',      countId: 'kanbanCountReady' },
  // 🚫 عمود عرض بس (virtual): تذاكر ملغية بانتظار التسليم (ready + cancel_pending).
  //    مش حالة — مايتسحبش عليه، ومش في قايمة النقل ولا Ctrl+سهم، وبيستخبى لو فاضي.
  { key: 'cancel_ready',     bodyId: 'kanbanCancelReady', countId: 'kanbanCountCancelReady', virtual: true },
  { key: 'delivered',        bodyId: 'kanbanDelivered',  countId: 'kanbanCountDelivered' }
];

// الحالات النهائية — مالهاش عمود، بتروح لشريط «ملغي / مرتجع» تحت البورد
const KANBAN_CLOSED_STATUSES = new Set(['cancelled', 'canceled', 'refunded']);

// خريطة الحالة → العمود. بتشمل الحالات القديمة (pending / in_progress)
// اللي كانت بتتسقط من البورد في صمت.
const KANBAN_STATUS_TO_COLUMN = {
  received: 'received',
  pending: 'received',
  diagnosing: 'diagnosing',
  waiting_approval: 'waiting_approval',
  in_repair: 'in_repair',
  in_progress: 'in_repair',
  ready: 'ready',
  delivered: 'delivered'
};

// Status labels and classes
const STATUS_CONFIG = {
  'received': { label: 'مستلم', class: 'pending' },
  'diagnosing': { label: 'قيد الفحص', class: 'in-progress' },
  'waiting_approval': { label: 'في انتظار موافقة العميل', class: 'pending' },
  'in_repair': { label: 'تحت الصيانة', class: 'in-progress' },
  'ready': { label: 'جاهز للتسليم', class: 'ready' },
  'delivered': { label: 'تم التسليم', class: 'delivered' },
  'cancelled': { label: 'ملغي / لم يتم الإصلاح', class: 'cancelled' },
  'refunded': { label: 'مرتجع / تم الاسترداد', class: 'cancelled' },
  // Legacy statuses for backward compatibility
  'pending': { label: 'قيد الانتظار', class: 'pending' },
  'in_progress': { label: 'جاري العمل', class: 'in-progress' },
  'canceled': { label: 'ملغي / لم يتم الإصلاح', class: 'cancelled' }
};

// ═══════════════════════════════════════════════════════════════
// 🕐 TIME DISPLAY
// ═══════════════════════════════════════════════════════════════
function updateHeaderTime() {
  const timeEl = document.getElementById('headerTime');
  if (timeEl) {
    const now = new Date();
    timeEl.textContent = now.toLocaleTimeString('ar-EG-u-nu-latn', {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false
    });
  }
}

// ═══════════════════════════════════════════════════════════════
// 👤 USER DISPLAY
// ═══════════════════════════════════════════════════════════════
function updateUserDisplay() {
  const user = window.currentUser || {};
  const nameEl = document.getElementById('userName');
  const roleEl = document.getElementById('userRole');
  const avatarEl = document.getElementById('userAvatar');

  if (nameEl) nameEl.textContent = user.username || user.name || 'المستخدم';

  if (roleEl) {
    const roleNames = {
      'admin': 'مدير النظام',
      'cashier': 'كاشير',
      'viewer': 'مشاهد',
      'technician': 'فني صيانة'
    };
    roleEl.textContent = roleNames[user.role] || user.role || 'مدير';
  }

  if (avatarEl && (user.username || user.name)) {
    avatarEl.textContent = (user.username || user.name).charAt(0).toUpperCase();
  }
}

// ═══════════════════════════════════════════════════════════════
// 🌐 API LAYER
// ═══════════════════════════════════════════════════════════════
// هيدر الجلسة للاستدعاءات اللي مينفعش تستخدم apiRequest (لأنها بتقرأ نص
// الخطأ بنفسها زي مسار الحذف المتسلسل). من غيره الطلب بيروح بدون
// x-session-id — نفس الباج اللي كان في الدفعات والمرتجع والمحافظ.
function sessionHeaders(extra = {}) {
  const sessionId = localStorage.getItem('sessionId');
  return {
    'Content-Type': 'application/json',
    ...(sessionId && { 'x-session-id': sessionId }),
    ...extra
  };
}

async function apiRequest(url, options = {}) {
  try {
    const sessionId = localStorage.getItem('sessionId');
    const headers = {
      'Content-Type': 'application/json',
      ...(sessionId && { 'x-session-id': sessionId }),
      ...options.headers
    };

    const res = await fetch(url, { cache: 'no-store', ...options, headers });
    // الرد ممكن يبقى نص عادي في بعض الأخطاء (مش JSON) — منقراه كنص الأول
    const raw = await res.text();
    let data;
    try {
      data = JSON.parse(raw);
    } catch (parseErr) {
      if (!res.ok) throw new Error(raw || 'فشل في الاتصال');
      throw parseErr;
    }

    if (!res.ok) {
      const httpErr = new Error(data.error || data.message || 'فشل في الاتصال');
      httpErr.status = res.status;
      httpErr.body = data; // عشان code/existing_client يوصلوا للي بينادي
      throw httpErr;
    }

    return data;
  } catch (error) {
    Logger.error('API Error:', error);
    throw error;
  }
}

// ═══════════════════════════════════════════════════════════════
// 🏷️ كود مسح التذكرة — مصدر واحد لكل الباركودات
// ═══════════════════════════════════════════════════════════════
// كل باركود بيتطبع لتذكرة (إيصال الاستلام، الملصق، شاشة التذكرة) لازم
// يشفّر الرقم ده بالظبط، وهو نفسه المتخزّن في repair_tickets.scan_code.
// ليه أرقام بس؟ لأن BarcodeService.decideFormat بيشيل أي حرف قبل ما يرسم
// الخطوط — يعني RP000123 بيتطبع 000123 وR-202608-000012 بيتطبع
// 202608000012. فبدل ما نطبع حاجة ونشفّر حاجة تانية، بنطبع المشفّر نفسه.
// ⚠️ لازم تفضل مطابِقة لـ repairScanCode في db.js وMigration 129.
function getRepairScanCode(ticket) {
  if (!ticket) return '';
  if (ticket.scan_code) return String(ticket.scan_code);
  const src = ticket.ticket_no || ticket.barcode || ticket.id || '';
  return String(src).replace(/[^0-9]/g, '');
}
window.getRepairScanCode = getRepairScanCode;

// ═══════════════════════════════════════════════════════════════
// 🔗 صفحة متابعة الصيانة للعميل — elos-system.com/track?t=TOKEN
// ═══════════════════════════════════════════════════════════════
// التوكن (public_token) بيتولّد مع التذكرة (Migration 170) وبيتزامن للسحابة،
// والصفحة بتقرا الحالة من الـproxy. الميزة مقفولة افتراضيًا (إعداد
// repairTrackEnabled في الإعدادات ← الطباعة ← فواتير الصيانة).
const REPAIR_TRACK_BASE = 'https://elos-system.com/track/?t=';
function repairTrackEnabled() {
  try {
    const v = (JSON.parse(localStorage.getItem('appSettings') || '{}')).repairTrackEnabled;
    return v === true || v === 'true';
  } catch (e) { return false; }
}
function repairTrackUrl(ticket) {
  if (!ticket || !repairTrackEnabled()) return '';
  const tok = String(ticket.public_token || '').trim();
  return tok ? REPAIR_TRACK_BASE + encodeURIComponent(tok) : '';
}
// QR كـSVG من راوت داخلي (مكتبة qrcode في main) — فاضي لو فشل، والإيصال يطبع من غيره
async function fetchQrSvg(text, size) {
  if (!text) return '';
  try {
    const r = await fetch(`elos-db://qr?text=${encodeURIComponent(text)}&size=${size || 110}`);
    if (!r.ok) return '';
    const svg = await r.text();
    return /^\s*<svg/i.test(svg) ? svg : '';
  } catch (e) { return ''; }
}
window.repairTrackUrl = repairTrackUrl;

/**
 * 🏷️ طباعة ملصق باركود التذكرة — مصدر واحد لزر التاب وزر قايمة الطباعة
 * @param {Object} ticket - التذكرة (لو مش متبعتة بناخد المفتوحة حالياً)
 */
function printTicketBarcode(ticket) {
  const t = ticket || (typeof currentTicket !== 'undefined' ? currentTicket : null);
  if (!t) {
    if (typeof showToast === 'function') showToast('لا توجد تذكرة مفتوحة', 'error');
    return;
  }

  if (window.BarcodeGenerator) {
    // نفس كود المسح في كل الحقول عشان getPrintableCode مهما اختار منهم
    // يطلع نفس الرقم اللي على الشاشة وعلى إيصال الاستلام وفي scan_code.
    // تمرير RP000123 كان بيتحوّل لـ 000123 (المولّد بيشيل الحروف) = رقم
    // مالوش وجود في الداتا بيز.
    const scanCode = getRepairScanCode(t);
    window.BarcodeGenerator.showBarcodePreviewModal({
      model: t.device_model || t.device_category || 'صيانة',
      name: t.customer_name || '',
      barcode: scanCode,
      short_code: scanCode,
      code: scanCode,
      price: 0 // بدون سعر
    }, 'repair');
  } else {
    // Fallback إذا BarcodeGenerator غير متاح
    printRepairBarcode(t);
  }
}

/**
 * 🏷️ طباعة باركود التذكرة مباشرة (من غير مودال المعاينة) — لمسار «طباعة الكل»
 *    بعد الاستلام. بياخد المقاس المحفوظ من آخر معاينة (barcodeSettings) ونسخة واحدة.
 */
async function printTicketBarcodeDirect(ticket) {
  const t = ticket || (typeof currentTicket !== 'undefined' ? currentTicket : null);
  if (!t) return;
  if (!window.BarcodeGenerator || typeof window.BarcodeGenerator.printBarcodeLabels !== 'function') {
    printTicketBarcode(t); // fallback: المعاينة
    return;
  }
  try {
    const scanCode = getRepairScanCode(t);
    let saved = {};
    try { saved = JSON.parse(localStorage.getItem('barcodeSettings') || '{}'); } catch (_) {}
    await window.BarcodeGenerator.printBarcodeLabels([{
      model: t.device_model || t.device_category || 'صيانة',
      name: t.customer_name || '',
      barcode: scanCode,
      short_code: scanCode,
      code: scanCode,
      price: 0
    }], {
      type: 'repair',
      labelType: saved.labelType === 'split' ? 'split' : 'single',
      copies: 1,
      showPrice: false,
      skipShortCodeGeneration: true // كود التذكرة ثابت من السيرفر — مفيش short_code يتولّد
    });
  } catch (e) {
    Logger.error('[REPAIR] printTicketBarcodeDirect failed:', e);
    printTicketBarcode(t);
  }
}
window.printTicketBarcodeDirect = printTicketBarcodeDirect;

// ═══════════════════════════════════════════════════════════════
// 📊 DASHBOARD STATS
// ═══════════════════════════════════════════════════════════════
async function updateDashboardStats() {
  // Calculate stats from tickets array
  const openTickets = tickets.filter(t => 
    t.status === 'received' || 
    t.status === 'diagnosing' || 
    t.status === 'waiting_approval' || 
    t.status === 'in_repair' ||
    t.status === 'pending' || 
    t.status === 'in_progress'
  ).length;
  const ready = tickets.filter(t => t.status === 'ready').length;

  // Check user role for permissions
  const userRole = window.currentUser?.role;
  const isAdmin = userRole === 'admin' || userRole === 'super_admin';

  // Fetch today's collections, revenue, parts cost, and net profit from API
  let todayCollections = 0;
  let todayRevenue = 0;
  let todayPartsCost = 0;
  let todayNetProfit = 0;
  
  try {
    const stats = await apiRequest('elos-db://repairs/stats');
    todayCollections = stats.today_collections || 0;
    todayRevenue = stats.today_revenue || 0;
    // Only fetch financial KPIs if admin
    if (isAdmin) {
      todayPartsCost = stats.today_repair_parts_cost || 0;
      todayNetProfit = stats.today_repair_net_profit || 0;
    }
  } catch (error) {
    Logger.error('Failed to fetch repair stats:', error);
    // Fallback to 0, don't break the page
    todayCollections = 0;
    todayRevenue = 0;
    todayPartsCost = 0;
    todayNetProfit = 0;
  }

  const openEl = document.getElementById('openTicketsCount');
  const readyEl = document.getElementById('readyCount');
  const collectionsEl = document.getElementById('todayCollections');
  const revenueEl = document.getElementById('todayRevenue');
  const partsCostEl = document.getElementById('todayPartsCost');
  const netProfitEl = document.getElementById('todayNetProfit');
  const financialKPIsRow = document.getElementById('financialKPIsRow');

  if (openEl) openEl.textContent = openTickets;
  if (readyEl) readyEl.textContent = ready;
  if (collectionsEl) collectionsEl.textContent = window.fmt(todayCollections, 0);
  if (revenueEl) revenueEl.textContent = window.fmt(todayRevenue, 0);
  
  // Show/hide financial KPIs based on role
  // (بقت مجموعة شيبس جوه الشريط — inline-flex مش grid)
  if (financialKPIsRow) {
    financialKPIsRow.style.display = isAdmin ? 'inline-flex' : 'none';
  }
  
  if (isAdmin) {
    if (partsCostEl) partsCostEl.textContent = window.fmt(todayPartsCost, 2) + ' ج.م';
    if (netProfitEl) {
      netProfitEl.textContent = window.fmt(todayNetProfit, 2) + ' ج.م';
      // Color code: green for positive, red for negative
      if (netProfitEl.parentElement) {
        if (todayNetProfit >= 0) {
          netProfitEl.style.color = 'var(--success)';
        } else {
          netProfitEl.style.color = 'var(--danger)';
        }
      }
    }
  }

  Logger.log('📊 Dashboard stats updated');
}

// ═══════════════════════════════════════════════════════════════
// 👁️ إخفاء/إظهار شريط الإحصائيات — الحالة بتتحفظ للمستخدم
// ═══════════════════════════════════════════════════════════════
const KPI_STRIP_HIDDEN_KEY = 'repairs_kpi_hidden';

function toggleKpiStrip() {
  const strip = document.getElementById('repairsKpiStrip');
  if (!strip) return;
  const hidden = strip.classList.toggle('kpi-strip--collapsed');
  try { localStorage.setItem(KPI_STRIP_HIDDEN_KEY, hidden ? '1' : '0'); } catch (_) {}
}

// طبّق الاختيار المحفوظ قبل أول رسم — عشان الأرقام ماتلمعش لحظة عند الفتح
(function applySavedKpiStripState() {
  function apply() {
    try {
      if (localStorage.getItem(KPI_STRIP_HIDDEN_KEY) === '1') {
        const strip = document.getElementById('repairsKpiStrip');
        if (strip) strip.classList.add('kpi-strip--collapsed');
      }
    } catch (_) {}
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', apply);
  else apply();
})();

// ═══════════════════════════════════════════════════════════════
// 📑 DETAILS MODAL - TAB SYSTEM + STATUS STEPPER
// ═══════════════════════════════════════════════════════════════

let currentDetailsTab = 'tabInfo';

const STATUS_STEPS = [
  { key: 'received', label: 'مستلم', icon: 'clipboard-list' },
  { key: 'diagnosing', label: 'فحص', icon: 'search' },
  { key: 'waiting_approval', label: 'موافقة', icon: 'hourglass' },
  { key: 'in_repair', label: 'صيانة', icon: 'wrench' },
  { key: 'ready', label: 'جاهز', icon: 'check-circle' },
  { key: 'delivered', label: 'تسليم', icon: 'package' }
];

function switchDetailsTab(tabName) {
  document.querySelectorAll('.details-tab').forEach(t => t.classList.remove('active'));
  document.querySelectorAll('.details-tab-content').forEach(c => c.classList.remove('active'));

  const tabBtn = document.querySelector(`.details-tab[data-tab="${tabName}"]`);
  const tabContent = document.getElementById(tabName);

  if (tabBtn) tabBtn.classList.add('active');
  if (tabContent) tabContent.classList.add('active');

  // رجوع لأول التاب: من غير كده لو المستخدم كان نازل في تاب طويل
  // وبدّل، بيلاقي نفسه في نص محتوى تاب تاني من غير سياق
  document.getElementById('detailsContent')?.scrollTo?.({ top: 0 });

  currentDetailsTab = tabName;
}
window.switchDetailsTab = switchDetailsTab;

function updateStatusStepper(currentStatus) {
  const container = document.getElementById('ticketStepper');
  if (!container) return;

  const currentIndex = STATUS_STEPS.findIndex(s => s.key === currentStatus);
  const isCancelled = currentStatus === 'cancelled' || currentStatus === 'canceled';

  container.innerHTML = STATUS_STEPS.map((step, i) => {
    let stepClass = 'future';
    if (isCancelled) {
      stepClass = 'cancelled-all';
    } else if (i < currentIndex) {
      stepClass = 'completed';
    } else if (i === currentIndex) {
      stepClass = 'current';
    }

    const lineHtml = i < STATUS_STEPS.length - 1
      ? `<div class="stepper-line ${!isCancelled && i < currentIndex ? 'completed' : ''}"></div>`
      : '';

    // 15px مش 18px — الاستيبر بقى جوه الهيدر الثابت المضغوط
    const circleIcon = (isCancelled && i === 0)
      ? `<i data-lucide="x" style="width:15px;height:15px;"></i>`
      : `<i data-lucide="${step.icon}" style="width:15px;height:15px;"></i>`;

    return `
      <div class="stepper-step ${stepClass}">
        <div class="stepper-circle">${circleIcon}</div>
        <div class="stepper-label">${isCancelled && i === 0 ? 'ملغي' : step.label}</div>
      </div>
      ${lineHtml}
    `;
  }).join('');

  window.refreshLucideIcons?.();
}

function getDefaultTab(status) {
  switch (status) {
    case 'received':
    case 'diagnosing':
      return 'tabInfo';
    case 'waiting_approval':
      return 'tabFinancial';
    case 'in_repair':
      return 'tabParts';
    case 'ready':
      return 'tabFinancial';
    case 'delivered':
    case 'cancelled':
    case 'canceled':
      return 'tabHistory';
    default:
      return 'tabInfo';
  }
}

function updateTabNotifications(remaining, hasReservedParts) {
  const financialDot = document.getElementById('tabDotFinancial');
  const partsDot = document.getElementById('tabDotParts');

  if (financialDot) {
    financialDot.style.display = (remaining && remaining > 0) ? 'block' : 'none';
  }
  if (partsDot) {
    partsDot.style.display = hasReservedParts ? 'block' : 'none';
  }
}

// ═══════════════════════════════════════════════════════════════
// 💡 التكلفة المتوقعة وقت الاستلام — تذكير داخل التذكرة (بدون أثر مالي)
//    بتظهر في تبويب التفاصيل وفي لوحة السعر، مع فرقها عن التكلفة الفعلية.
// ═══════════════════════════════════════════════════════════════
function renderExpectedCost(ticket) {
  const t = ticket || (typeof currentTicket !== 'undefined' ? currentTicket : null);
  const expected = t && t.expected_cost != null && t.expected_cost !== '' ? Number(t.expected_cost) : null;
  const has = expected != null && !isNaN(expected) && expected > 0;

  const section = document.getElementById('detailExpectedCostSection');
  const row = document.getElementById('repairExpectedCostRow');
  if (section) section.style.display = has ? '' : 'none';
  if (row) row.style.display = has ? 'flex' : 'none';
  if (!has) return;

  const money = (n) => `${window.fmt(n, 2)} ج.م`;
  const valEl = document.getElementById('detailExpectedCost');
  const rowVal = document.getElementById('repairExpectedCostValue');
  if (valEl) valEl.textContent = money(expected);
  if (rowVal) rowVal.textContent = money(expected);

  // الفعلي = اللي متعرض دلوقتي في لوحة السعر (بيتحدّث مع الكتابة)، وإلا إجمالي التذكرة
  let actual = null;
  const totalInput = document.getElementById('repairTotalCost');
  if (totalInput && totalInput.value !== '' && !isNaN(parseFloat(totalInput.value))) {
    actual = parseFloat(totalInput.value);
  } else if (t && t.total_cost != null) {
    actual = Number(t.total_cost);
  }

  const diffTxt = (el) => {
    if (!el) return;
    if (actual == null || actual <= 0) { el.style.display = 'none'; return; }
    const diff = actual - expected;
    el.style.display = '';
    if (Math.abs(diff) < 0.005) {
      el.textContent = '✓ مطابق للمتوقع';
      el.style.background = 'rgba(16,185,129,0.15)';
      el.style.color = '#059669';
    } else if (diff > 0) {
      el.textContent = `أعلى بـ ${money(diff)}`;
      el.style.background = 'rgba(239,68,68,0.15)';
      el.style.color = '#dc2626';
    } else {
      el.textContent = `أقل بـ ${money(Math.abs(diff))}`;
      el.style.background = 'rgba(16,185,129,0.15)';
      el.style.color = '#059669';
    }
  };
  diffTxt(document.getElementById('detailExpectedCostDiff'));
  diffTxt(document.getElementById('repairExpectedCostDiff'));
}

function populateSummaryCard(ticket) {
  const deviceDisplay = deviceLabel(ticket);
  const statusConfig = STATUS_CONFIG[ticket.status] || STATUS_CONFIG['received'] || {};
  const techName = (ticket.assigned_tech_name || '').trim();

  // الهيدر بيقص النص الطويل بـ ellipsis — من غير title المستخدم مش هيعرف
  // إن فيه باقي أصلًا
  const el = (id, val) => {
    const e = document.getElementById(id);
    if (!e) return;
    e.textContent = val || '-';
    e.title = val || '';
  };
  el('summaryCustomerName', ticket.customer_name);
  el('summaryCustomerPhone', ticket.customer_phone);
  el('summaryDevice', deviceDisplay);
  el('summaryTechnician', techName ? `الفني: ${techName}` : 'الفني: لم يُحدد');

  // 🙋 اسم المستلم — بيظهر بس لو متسجل (التذاكر القديمة من قبل الميزة مالهاش)
  const receiverName = (ticket.received_by || '').trim();
  const receiverWrap = document.getElementById('summaryReceiverWrap');
  const receiverSep = document.getElementById('summaryReceiverSep');
  if (receiverWrap && receiverSep) {
    receiverWrap.style.display = receiverName ? '' : 'none';
    receiverSep.style.display = receiverName ? '' : 'none';
    if (receiverName) el('summaryReceiver', `المستلم: ${receiverName}`);
  }

  // 🧾 بطاقة التكلفة المتوقعة — جنب الإجمالي/المدفوع/المتبقي، بس لو اتكتبت وقت الاستلام
  const expectedVal = Number(ticket.expected_cost || 0);
  const expectedBox = document.getElementById('headExpectedBox');
  if (expectedBox) {
    expectedBox.style.display = expectedVal > 0 ? '' : 'none';
    const expectedEl = document.getElementById('headExpected');
    if (expectedEl) expectedEl.textContent = window.fmt ? window.fmt(expectedVal, 2) : expectedVal.toFixed(elosDp());
  }

  const summaryStatus = document.getElementById('summaryStatus');
  if (summaryStatus) {
    const pendingBadge = ticket.cancel_pending
      ? ` <span class="status-badge cancelled" style="font-size:10px; padding:2px 8px;">🚫 ملغي — بانتظار التسليم</span>`
      : '';
    summaryStatus.innerHTML = `<span class="status-badge ${statusConfig.class}" style="font-size:11px; padding:2px 8px;">${statusConfig.label}</span>${pendingBadge}${repairHoldBadge(ticket, 'inline')}`;
  }
}

// ═══════════════════════════════════════════════════════════════
// 💰 مزامنة أرقام الفلوس مع الهيدر الثابت للتذكرة
//    الأرقام دي بتتكتب من 5 أماكن متفرقة في الملف (تحميل الدفعات،
//    تحديث التكلفة، التحصيل، حذف دفعة، حساب الأجرة). بدل ما نحط نداء
//    في كل واحدة ونسيب باب مفتوح لمسار جديد ينسى يزامن — بنراقب
//    العناصر نفسها، فأي مسار بيكتب فيها بيتزامن أوتوماتيك.
// ═══════════════════════════════════════════════════════════════
function syncTicketHeadMoney() {
  const pick = (id) => {
    const e = document.getElementById(id);
    return e ? (e.textContent || '').replace('ج.م', '').trim() : '';
  };
  const num = (txt) => parseFloat(String(txt).replace(/[^0-9.-]/g, '')) || 0;

  // التذاكر اللي عليها تذاكر تعديل: الأرقام الحقيقية في «الملخص النهائي»
  // مش في صندوق التكلفة العادي — لولا كده الهيدر هيكدب على المستخدم.
  const aggSection = document.getElementById('aggregatedTotalsSection');
  const useAgg = aggSection && aggSection.style.display !== 'none';

  const set = (id, txt) => {
    const e = document.getElementById(id);
    if (e) e.textContent = txt || '0.00';
  };
  set('headTotal', useAgg ? pick('aggFinalTotal') : pick('repairTotalCostDisplay'));
  set('headPaid', useAgg ? pick('aggFinalPaid') : pick('repairPaidTotal'));

  const remaining = useAgg ? pick('aggFinalRemaining') : pick('repairRemaining');
  set('headRemaining', remaining);

  const box = document.getElementById('theadRemainingBox');
  if (box) box.classList.toggle('settled', num(remaining) <= 0.004);
}

// ═══════════════════════════════════════════════════════════════
// ⏭️ زر الخطوة الجاية في هيدر التذكرة
//    المستخدم كان لازم يعرف إن «تغيير الحالة» مدفون جوه تاب «الحالة»،
//    يفتحه، ويدور على الزرار الصح وسط 5 أزرار + سيليكت. الزر ده بياخد
//    الخطوة اللي بعديها في نفس شريط التقدم اللي المستخدم شايفه فوق —
//    فالسلوك متوقع: «الزرار بيوديني للدايرة اللي جاية».
//    الحالات الأخطر (تسليم / إلغاء) بتعدّي على مسار التأكيد الموجود.
// ═══════════════════════════════════════════════════════════════
const TICKET_NEXT_ACTION = {
  received:         { status: 'diagnosing',       label: 'بدء الفحص',            icon: 'search' },
  diagnosing:       { status: 'waiting_approval', label: 'انتظار موافقة العميل', icon: 'hourglass' },
  waiting_approval: { status: 'in_repair',        label: 'بدء الإصلاح',          icon: 'wrench' },
  in_repair:        { status: 'ready',            label: 'جاهز للتسليم',         icon: 'check-circle' }
};

function updateTicketNextAction() {
  const btn = document.getElementById('btnTicketNextAction');
  if (!btn) return;

  const hide = () => { btn.style.display = 'none'; btn.onclick = null; };
  const t = currentTicket;
  if (!t || !t.status) return hide();

  // نفس شروط قسم «تغيير الحالة»: صلاحية المستخدم + التذكرة مش مقفولة ماليًا
  const section = document.getElementById('changeStatusSection');
  if (!section || section.style.display === 'none') return hide();
  if (typeof isTicketFinanciallyClosed === 'function' && isTicketFinanciallyClosed(t)) return hide();

  const remainingTxt = document.getElementById('headRemaining')?.textContent || '';
  const remaining = parseFloat(remainingTxt.replace(/[^0-9.-]/g, '')) || 0;

  let label, icon, money = false, onClick;

  if (t.status === 'ready') {
    if (t.cancel_pending) {
      // إلغاء بمرحلتين: التذكرة اتلغت والجهاز مستني التسليم عشان يتقفل
      label = 'تسليم وإقفال الإلغاء'; icon = 'package';
      onClick = () => quickChangeStatus('delivered');
    } else if (remaining > 0.004) {
      // ⚠️ مش بنسلّم وعلى التذكرة فلوس من غير ما نوري الكاشير الحساب
      label = 'تحصيل وتسليم'; icon = 'wallet'; money = true;
      onClick = () => {
        switchDetailsTab('tabFinancial');
        const amt = document.getElementById('repairPayAmount');
        if (amt && !amt.disabled) {
          amt.value = remaining.toFixed(elosDp());
          updateRepairPayAfterHint();
          amt.focus();
          amt.select();
        }
      };
    } else {
      label = 'تسليم الجهاز'; icon = 'package'; money = true;
      onClick = () => quickChangeStatus('delivered');
    }
  } else {
    const next = TICKET_NEXT_ACTION[t.status];
    if (!next) return hide();   // delivered / cancelled / حالة مش معروفة
    label = next.label; icon = next.icon;
    onClick = () => quickChangeStatus(next.status);
  }

  document.getElementById('btnTicketNextLabel').textContent = label;

  // الأيقونة بتتعاد بناءها بس لما تتغير فعلًا: المراقب بينده الدالة دي
  // مع كل تحديث لأرقام الفلوس، و refreshLucideIcons بيمسح الصفحة كلها.
  if (btn.dataset.icon !== icon) {
    btn.dataset.icon = icon;
    const iconEl = document.getElementById('btnTicketNextIcon');
    if (iconEl) {
      // lucide بيستبدل الـ<i> بـ<svg>، فلازم نبني عنصر جديد
      const fresh = document.createElement('i');
      fresh.id = 'btnTicketNextIcon';
      fresh.setAttribute('data-lucide', icon);
      iconEl.replaceWith(fresh);
      window.refreshLucideIcons?.();
    }
  }
  btn.classList.toggle('money', money);
  btn.onclick = onClick;
  btn.style.display = 'inline-flex';
}

let _headMoneyObserver = null;
function initTicketHeadMoneySync() {
  if (_headMoneyObserver || typeof MutationObserver === 'undefined') return;
  const targets = [
    'repairTotalCostDisplay', 'repairPaidTotal', 'repairRemaining',
    'aggFinalTotal', 'aggFinalPaid', 'aggFinalRemaining'
  ].map(id => document.getElementById(id)).filter(Boolean);
  if (!targets.length) return;

  _headMoneyObserver = new MutationObserver(() => {
    syncTicketHeadMoney();
    updateTicketNextAction();
  });
  targets.forEach(t => _headMoneyObserver.observe(t, {
    childList: true, characterData: true, subtree: true
  }));
}

// ═══════════════════════════════════════════════════════════════
// 🎫 TICKETS TABLE
// ═══════════════════════════════════════════════════════════════
// ⏳ قبل أول تحميل ناجح بنعرض سكيلتون بدل «لا توجد تذاكر» — الرسالة كانت
//    بتلمع ثانيتين قبل وصول الداتا فالمستخدم يفتكر إن فيه مشكلة
let _ticketsFirstLoadDone = false;

function renderTicketsSkeleton(tbody) {
  tbody.innerHTML = [92, 85, 95, 78, 88, 70]
    .map(w => `<tr class="skl-row"><td colspan="10"><div class="skl" style="width:${w}%"></div></td></tr>`)
    .join('');
}

async function loadTickets() {
  const tbody = document.getElementById('ticketsBody');
  const emptyState = document.getElementById('emptyState');

  if (!tbody) return;

  try {
    isLoading = true;

    // Get filter from localStorage (default: 'original')
    const filterType = localStorage.getItem('repairsAdjustmentsFilter') || 'original';
    const filterSelect = document.getElementById('adjustmentsFilter');
    if (filterSelect) filterSelect.value = filterType;

    // Fetch tickets from API with filter (cache-bust to avoid stale data)
    const cacheBust = `&_t=${Date.now()}`;
    const url = filterType === 'original' ? `elos-db://repairs?type=original${cacheBust}` :
                filterType === 'adjustments' ? `elos-db://repairs?type=adjustment${cacheBust}` :
                `elos-db://repairs?type=all${cacheBust}`;
    const data = await apiRequest(url);
    tickets = data.tickets || data || [];
    allTickets = tickets.slice(); // Store full source for search
    _ticketsFirstLoadDone = true; // من هنا ورايح «لا توجد تذاكر» تبقى حقيقية مش لسه بنحمّل
    fillTechnicianFilterDropdown();
    applyRepairsQuickSearch(true); // Reset selection after loading

    // Update dashboard stats
    await updateDashboardStats();

    Logger.log('🎫 Tickets loaded:', tickets.length);
  } catch (error) {
    Logger.error('Failed to load tickets:', error);
    // Show empty state on error (ونعتبر التحميل خلص عشان السكيلتون ما يفضلش لولب للأبد)
    _ticketsFirstLoadDone = true;
    tbody.innerHTML = '';
    if (emptyState) emptyState.style.display = 'table-footer-group';
  } finally {
    isLoading = false;
  }
}

// ═══════════════════════════════════════════════════════════════
// 🔍 QUICK SEARCH
// ═══════════════════════════════════════════════════════════════
function normalizeSearch(s) {
  return String(s || '')
    .toLowerCase()
    .replace(/[٠-٩]/g, d => '0123456789'['٠١٢٣٤٥٦٧٨٩'.indexOf(d)])
    .trim();
}

// 📞 مقارنة أرقام الموبايل من غير تنسيق — الرقم بيتكتب بمسافات أو شرط أو
//    كود دولة، والمطابقة النصية الحرفية كانت بتفشل في الحالات دي.
//    الأرقام الطويلة بترجع لآخر 10 خانات، فـ«+201012345678» و
//    «01012345678» و«201012345678» كلهم بيطابقوا بعض.
function phoneDigits(s) {
  return normalizeSearch(s).replace(/\D/g, '');
}
function phoneKey(s) {
  const d = phoneDigits(s);
  return d.length > 10 ? d.slice(-10) : d;
}

function ticketSearchBlob(t) {
  return normalizeSearch([
    t.ticket_no, t.id,
    // 🏷️ الباركود وكود المسح — من غيرهم كتابة/مسح الكود في خانة البحث
    //    ماكانتش بتجيب حاجة، لأن رقم التذكرة متخزّن بشرطات (R-202608-000012)
    //    والباركود المطبوع أرقام بس (202608000012).
    t.barcode, t.scan_code, String(t.ticket_no || '').replace(/[^0-9]/g, ''),
    t.customer_name, t.customer_phone,
    t.assigned_tech_name,
    t.device_category, t.device_brand, t.device_model,
    t.problem_desc, t.notes, t.issue_description,
    t.group_no // 👨‍👩‍👧 البحث برقم المجموعة يجيب كل تذاكرها
  ].filter(Boolean).join(' | '));
}

function applyRepairsQuickSearch(resetSelection = false) {
  let list = allTickets.slice();
  const term = normalizeSearch(quickSearchTerm);
  if (term) {
    // 📞 لو المكتوب رقم موبايل (٤ خانات فأكتر) بنطابق على الأرقام المجرّدة
    //    كمان، عشان المسافات/الشرط/كود الدولة مايفشّلوش البحث
    const tDigits = phoneDigits(term);
    const tKey = phoneKey(term);
    const asPhone = tDigits.length >= 4;
    list = list.filter(t => {
      if (ticketSearchBlob(t).includes(term)) return true;
      if (!asPhone) return false;
      const p = t.customer_phone;
      if (!p) return false;
      return phoneDigits(p).includes(tDigits) || phoneKey(p).includes(tKey);
    });
  }
  if (statusFilter) {
    list = list.filter(t => t.status === statusFilter);
  }
  if (technicianFilter) {
    list = list.filter(t => (t.assigned_tech_name || '').trim() === technicianFilter);
  }
  filteredTickets = list;
  // 👨‍👩‍👧 وحدات العرض (المجموعات بتتلمّ في صف واحد) — activeRowIndex
  //    والترقيم بيشتغلوا عليها مش على التذاكر
  displayUnits = buildDisplayUnits(filteredTickets);

  const counter = document.getElementById('repairsSearchCounter');
  if (counter) counter.textContent = `عدد النتائج: ${filteredTickets.length}`;

  if (resetSelection) {
    activeRowIndex = displayUnits.length ? 0 : -1;
    repairsCurrentPage = 1;
  } else {
    if (activeRowIndex >= displayUnits.length) activeRowIndex = displayUnits.length - 1;
  }

  refreshCurrentView();
}

function fillTechnicianFilterDropdown() {
  const sel = document.getElementById('technicianFilter');
  if (!sel) return;
  const currentVal = sel.value || '';
  const names = [...new Set(allTickets.map(t => (t.assigned_tech_name || '').trim()).filter(Boolean))].sort();
  sel.innerHTML = '<option value="">الكل</option>';
  names.forEach(name => {
    const opt = document.createElement('option');
    opt.value = name;
    opt.textContent = name;
    if (name === currentVal) opt.selected = true;
    sel.appendChild(opt);
  });
}

// ═══════════════════════════════════════════════════════════════
// 👨‍👩‍👧 وحدات العرض — الاستلام المتعدد بيبقى صف واحد قابل للفتح
//    كل جهاز في المجموعة تذكرة مستقلة (حالة ومتبقي وفني لوحده)، بس
//    عرضهم كصفوف منفصلة بيغرق الجدول: استلام واحد بـ4 أجهزة = 4 صفوف
//    متشابهة. الوحدة = تذكرة مفردة أو مجموعة كاملة، والترقيم وتنقل
//    الأسهم بقوا على الوحدات مش على التذاكر.
// ═══════════════════════════════════════════════════════════════
let displayUnits = [];
const expandedRepairGroups = new Set();

function buildDisplayUnits(list) {
  const counts = new Map();
  list.forEach(t => { if (t.group_no) counts.set(t.group_no, (counts.get(t.group_no) || 0) + 1); });

  const units = [];
  const byGroup = new Map();
  list.forEach(t => {
    const g = t.group_no;
    // مجموعة ظاهر منها عضو واحد بس (بسبب بحث أو فلتر حالة) بتتعرض
    // كتذكرة عادية — مالوش لازمة نلفّها في صف مجموعة فيه واحد
    if (!g || (counts.get(g) || 0) < 2) {
      units.push({ type: 'single', ticket: t });
      return;
    }
    let u = byGroup.get(g);
    if (!u) {
      u = { type: 'group', group_no: g, tickets: [] };
      byGroup.set(g, u);
      units.push(u);   // المجموعة بتاخد مكان أول عضو فيها
    }
    u.tickets.push(t);
  });
  return units;
}

function getPaginatedTickets() {
  const total = displayUnits.length;
  const totalPages = Math.max(1, Math.ceil(total / REPAIRS_PAGE_SIZE));
  const page = Math.min(Math.max(1, repairsCurrentPage), totalPages);
  const start = (page - 1) * REPAIRS_PAGE_SIZE;
  return {
    page,
    totalPages,
    start,
    end: Math.min(start + REPAIRS_PAGE_SIZE, total),
    total,
    tickets: displayUnits.slice(start, start + REPAIRS_PAGE_SIZE)
  };
}

window.toggleRepairGroupRow = function(groupNo) {
  if (expandedRepairGroups.has(groupNo)) expandedRepairGroups.delete(groupNo);
  else expandedRepairGroups.add(groupNo);
  renderTicketsTable();
};

function renderRepairsPagination() {
  const wrap = document.getElementById('repairsPagination');
  if (!wrap) return;
  if (currentViewMode !== 'table') {
    wrap.style.display = 'none';
    return;
  }
  const info = wrap.querySelector('.repairs-pagination-info');
  const controls = wrap.querySelector('.repairs-pagination-controls');
  if (!info || !controls) return;

  const total = filteredTickets.length;
  if (total === 0) {
    wrap.style.display = 'none';
    return;
  }

  const { page, totalPages, start, end } = getPaginatedTickets();
  wrap.style.display = 'flex';

  // ⚠️ بعد ما الترقيم بقى على وحدات العرض، start/end بقوا بالصفوف بينما
  //    total كان لسه بالتذاكر — فالسطر كان بيطلع مخلوط («عرض 1-3 من 5
  //    تذكرة» والصفوف تلاتة). دلوقتي بنعدّ صفوف، وبنذكر عدد التذاكر
  //    جنبه بس لما يكون مختلف (يعني فيه مجموعات).
  const totalUnits = displayUnits.length;
  info.textContent = totalUnits === total
    ? `عرض ${start + 1} - ${end} من ${total} تذكرة • صفحة ${page} من ${totalPages}`
    : `عرض ${start + 1} - ${end} من ${totalUnits} صف (${total} تذكرة) • صفحة ${page} من ${totalPages}`;

  controls.innerHTML = '';
  const btnPrev = document.createElement('button');
  btnPrev.type = 'button';
  btnPrev.textContent = '← السابق';
  btnPrev.disabled = page <= 1;
  btnPrev.onclick = () => { repairsCurrentPage = Math.max(1, repairsCurrentPage - 1); refreshCurrentView(); };
  controls.appendChild(btnPrev);

  const pageNum = document.createElement('span');
  pageNum.style.fontSize = '12px';
  pageNum.style.padding = '0 8px';
  pageNum.textContent = `${page} / ${totalPages}`;
  controls.appendChild(pageNum);

  const btnNext = document.createElement('button');
  btnNext.type = 'button';
  btnNext.textContent = 'التالي →';
  btnNext.disabled = page >= totalPages;
  btnNext.onclick = () => { repairsCurrentPage = Math.min(totalPages, repairsCurrentPage + 1); refreshCurrentView(); };
  controls.appendChild(btnNext);
}

// حساب تكلفة التذكرة بعد الخصم — يطابق صيغة الـ backend
function computeTicketCost(ticket) {
  const base = Number(ticket.total_cost != null ? ticket.total_cost : (ticket.package_price || 0)) || 0;
  let cost = base;
  const dv = Number(ticket.discount_value || 0);
  if (ticket.discount_type === 'percentage' && dv > 0) cost = base * (1 - Math.min(dv, 100) / 100);
  else if (ticket.discount_type === 'fixed' && dv > 0) cost = Math.max(0, base - dv);
  return cost;
}

// حساب المتبقي على التذكرة (الإجمالي بعد الخصم − المدفوع) — يطابق صيغة الـ backend
function computeTicketRemaining(ticket) {
  const paid = Number(ticket.total_paid || 0);
  return Math.max(0, computeTicketCost(ticket) - paid);
}

function renderTicketsTable() {
  const tbody = document.getElementById('ticketsBody');
  const emptyState = document.getElementById('emptyState');
  if (!tbody) return;

  if (filteredTickets.length === 0) {
    // ⏳ لسه في التحميل الأولي → سكيلتون مش «لا توجد تذاكر»
    if (!_ticketsFirstLoadDone) {
      renderTicketsSkeleton(tbody);
      if (emptyState) emptyState.style.display = 'none';
      return;
    }
    tbody.innerHTML = '';
    if (emptyState) emptyState.style.display = 'table-footer-group';
    renderRepairsPagination();
    updateRepairsFooter();
    return;
  }

  if (emptyState) emptyState.style.display = 'none';

  const { tickets: pageUnits, start } = getPaginatedTickets();

  tbody.innerHTML = pageUnits.map((unit, i) => {
    const globalIndex = start + i;
    if (unit.type === 'group') return renderGroupRow(unit, globalIndex);
    const ticket = unit.ticket;
    const statusConfig = STATUS_CONFIG[ticket.status] || STATUS_CONFIG['received'] || STATUS_CONFIG['pending'];
    const deviceName = deviceLabel(ticket);
    const techName = (ticket.assigned_tech_name || '').trim() || '-';
    const createdAt = ticket.created_at ? new Date(ticket.created_at).toLocaleDateString('ar-EG-u-nu-latn') : '-';
    const issueFull = (ticket.issue_description || ticket.problem_desc || '').trim();
    const issueShort = issueFull.length > 45 ? issueFull.slice(0, 45) + '…' : issueFull;
    const costAfterDiscount = computeTicketCost(ticket);
    const paidSoFar = Number(ticket.total_paid || 0);
    const remaining = Math.max(0, costAfterDiscount - paidSoFar);
    let remainingHtml;
    if (costAfterDiscount <= 0.005 && paidSoFar <= 0.005) {
      // لسه ماتحددتش تكلفة ولا اتحصّل أي مبلغ
      remainingHtml = `<span style="color:var(--text-secondary);">لم تُحدَّد التكلفة</span>`;
    } else if (remaining > 0.005) {
      remainingHtml = `<span style="color:var(--warning);font-weight:700;">${window.fmt(remaining, 2)} ج.م</span>`;
    } else {
      remainingHtml = `<span style="color:var(--success);font-weight:700;">مدفوعة</span>`;
    }
    const isAdjustment = ticket.is_adjustment === 1;
    const ticketNoDisplay = `#${window.escapeHtml(ticket.ticket_no || ticket.id)}`;
    const adjBadge = isAdjustment ? '<span style="display: inline-block; margin-right: 6px; padding: 2px 6px; background: var(--warning); color: white; border-radius: 3px; font-size: 10px; font-weight: 600;">ADJ</span>' : '';
    const originalTicketInfo = isAdjustment && ticket.original_ticket_no ? `<div style="font-size: 11px; color: var(--text-secondary); margin-top: 2px;">أصل: #${window.escapeHtml(ticket.original_ticket_no)}</div>` : '';
    // 🛡️ تذكرة ضمان (الجهاز رجع في مدة ضمان تذكرة قبلها)
    const warrantyClaimBadge = ticket.warranty_parent_id
      ? '<span title="استلام في الضمان" style="display:inline-block;margin-right:6px;padding:2px 6px;background:#059669;color:white;border-radius:3px;font-size:10px;font-weight:600;">🛡️ ضمان</span>'
      : '';
    const warrantyLeftHtml = ticketWarrantyChip(ticket);
    // 👨‍👩‍👧 بادج المجموعة (استلام متعدد الأجهزة) — الضغط بيفلتر على المجموعة
    const groupBadge = ticket.group_no
      ? `<span onclick="event.stopPropagation(); filterByRepairGroup('${window.escapeHtml(ticket.group_no)}')" title="ضمن مجموعة ${window.escapeHtml(ticket.group_no)} — اضغط لعرض كل أجهزتها" style="display:inline-block;margin-right:6px;padding:2px 6px;background:var(--primary,#6366f1);color:white;border-radius:3px;font-size:10px;font-weight:600;cursor:pointer;">👨‍👩‍👧 مجموعة</span>`
      : '';
    // 📞 رقم الموبايل — الرقم موجود على التذكرة أصلاً (`SELECT rt.*`)
    //    والبحث السريع بيدوّر بيه من زمان؛ اللي كان ناقص هو **عرضه**،
    //    فالمستخدم كان لازم يفتح كل تذكرة عشان يكلّم صاحبها.
    //    `dir="ltr"` عشان الأرقام ماتتقلبش في صفحة عربية.
    const phoneRaw = String(ticket.customer_phone || '').trim();
    const phoneCellHtml = phoneRaw
      ? `<span dir="ltr" style="unicode-bidi:isolate;">${window.escapeHtml(phoneRaw)}</span>`
      : '<span style="color:var(--text-secondary);">-</span>';
    const rowActiveClass = globalIndex === activeRowIndex ? 'row-active' : '';

    return `
      <tr data-id="${ticket.id}" data-index="${globalIndex}" class="${rowActiveClass}" tabindex="-1">
        <td>
          <strong>${adjBadge}${warrantyClaimBadge}${groupBadge}${ticketNoDisplay}</strong>${branchChipHtml(ticket)}
          ${originalTicketInfo}
        </td>
        <td>${window.escapeHtml(ticket.customer_name || '-')}</td>
        <td>${phoneCellHtml}</td>
        <td>${window.escapeHtml(deviceName)}</td>
        <td title="${window.escapeHtml(issueFull)}" style="max-width:220px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${window.escapeHtml(issueShort) || '-'}</td>
        <td>
          <span class="status-badge ${statusConfig.class}">${statusConfig.label}</span>
          ${ticket.cancel_pending ? '<div style="margin-top:3px;"><span class="status-badge cancelled" style="font-size:10px;">🚫 ملغي — بانتظار التسليم</span></div>' : ''}
          ${repairHoldBadge(ticket, 'table')}
          ${warrantyLeftHtml ? `<div style="margin-top:3px;">${warrantyLeftHtml}</div>` : ''}
        </td>
        <td>${window.escapeHtml(techName)}</td>
        <td>${createdAt}</td>
        <td>${remainingHtml}</td>
        <td>
          <button class="btn-action view" onclick="openDetailsModal(${ticket.id})">
            <span><i data-lucide="eye" style="width:16px;height:16px;"></i></span>
            <span>فتح</span>
          </button>
        </td>
      </tr>
    `;
  }).join('');

  window.refreshLucideIcons?.();

  renderRepairsPagination();
  updateRepairsFooter();

  if (!tbody.hasAttribute('data-search-initialized')) {
    tbody.setAttribute('data-search-initialized', 'true');
    tbody.addEventListener('click', (e) => {
      const tr = e.target.closest('tr[data-index]');
      if (!tr) return;
      activeRowIndex = parseInt(tr.getAttribute('data-index'), 10);
      const groupNo = tr.getAttribute('data-group');
      if (groupNo) toggleRepairGroupRow(groupNo);  // بيعمل رندر جواه
      else renderTicketsTable();
    });
  }
}

// 👨‍👩‍👧 صف المجموعة: ملخّص واحد + الأجهزة تحته لما يتفتح
function renderGroupRow(unit, globalIndex) {
  const list = unit.tickets;
  const first = list[0] || {};
  const open = expandedRepairGroups.has(unit.group_no);
  const rowActiveClass = globalIndex === activeRowIndex ? 'row-active' : '';

  // ملخّص الحالات: «2 مستلم • 1 تحت الصيانة»
  const byStatus = new Map();
  list.forEach(t => {
    const cfg = STATUS_CONFIG[t.status] || STATUS_CONFIG['received'] || {};
    const key = cfg.label || t.status || '-';
    if (!byStatus.has(key)) byStatus.set(key, { n: 0, cls: cfg.class || '' });
    byStatus.get(key).n++;
  });
  const statusSummary = [...byStatus.entries()]
    .map(([label, v]) => `<span class="status-badge ${v.cls}" style="font-size:10.5px;">${v.n} ${window.escapeHtml(label)}</span>`)
    .join(' ');

  // المتبقي = مجموع المتبقي على كل الأجهزة (نفس معادلة الصف المفرد)
  let sumRemaining = 0, anyPriced = false;
  list.forEach(t => {
    const cost = computeTicketCost(t);
    const paid = Number(t.total_paid || 0);
    if (cost > 0.005 || paid > 0.005) anyPriced = true;
    sumRemaining += Math.max(0, cost - paid);
  });
  let remainingHtml;
  if (!anyPriced) remainingHtml = `<span style="color:var(--text-secondary);">لم تُحدَّد التكلفة</span>`;
  else if (sumRemaining > 0.005) remainingHtml = `<span style="color:var(--warning);font-weight:700;">${window.fmt(sumRemaining, 2)} ج.م</span>`;
  else remainingHtml = `<span style="color:var(--success);font-weight:700;">مدفوعة</span>`;

  const techs = [...new Set(list.map(t => (t.assigned_tech_name || '').trim()).filter(Boolean))];
  const techName = techs.length === 0 ? '-' : (techs.length === 1 ? techs[0] : `${techs.length} فنيين`);
  const createdAt = first.created_at ? new Date(first.created_at).toLocaleDateString('ar-EG-u-nu-latn') : '-';

  const childRows = !open ? '' : list.map(t => {
    const cfg = STATUS_CONFIG[t.status] || STATUS_CONFIG['received'] || {};
    const cost = computeTicketCost(t);
    const paid = Number(t.total_paid || 0);
    const rem = Math.max(0, cost - paid);
    const remTxt = (cost <= 0.005 && paid <= 0.005)
      ? `<span style="color:var(--text-secondary);">لم تُحدَّد</span>`
      : (rem > 0.005 ? `<span style="color:var(--warning);font-weight:700;">${window.fmt(rem, 2)} ج.م</span>`
                     : `<span style="color:var(--success);font-weight:700;">مدفوعة</span>`);
    const issue = (t.issue_description || '').trim();
    return `
      <tr class="group-child-row">
        <td style="padding-right:28px;color:var(--text-secondary);font-size:12px;">└ #${window.escapeHtml(t.ticket_no || t.id)}</td>
        <td></td>
        <td>${window.escapeHtml(deviceLabel(t))}</td>
        <td title="${window.escapeHtml(issue)}" style="max-width:220px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${window.escapeHtml(issue.length > 45 ? issue.slice(0, 45) + '…' : issue) || '-'}</td>
        <td><span class="status-badge ${cfg.class}">${cfg.label}</span></td>
        <td>${window.escapeHtml((t.assigned_tech_name || '').trim() || '-')}</td>
        <td></td>
        <td>${remTxt}</td>
        <td>
          <button class="btn-action view" onclick="event.stopPropagation(); openDetailsModal(${t.id})">
            <span><i data-lucide="eye" style="width:16px;height:16px;"></i></span>
            <span>فتح</span>
          </button>
        </td>
      </tr>`;
  }).join('');

  return `
    <tr data-index="${globalIndex}" data-group="${window.escapeHtml(unit.group_no)}" class="group-parent-row ${rowActiveClass}" tabindex="-1" style="cursor:pointer;">
      <td>
        <strong>
          <span class="group-caret ${open ? 'open' : ''}">▾</span>
          <span style="display:inline-block;margin-right:6px;padding:2px 6px;background:var(--primary,#6366f1);color:white;border-radius:3px;font-size:10px;font-weight:600;">👨‍👩‍👧 مجموعة</span>
          #${window.escapeHtml(unit.group_no)}
        </strong>
      </td>
      <td>${window.escapeHtml(first.customer_name || '-')}</td>
      <td><strong>${list.length} أجهزة</strong></td>
      <td style="color:var(--text-secondary);">${open ? 'الأجهزة تحت' : 'اضغط لعرض الأجهزة'}</td>
      <td>${statusSummary}</td>
      <td>${window.escapeHtml(techName)}</td>
      <td>${createdAt}</td>
      <td>${remainingHtml}</td>
      <td>
        <button class="btn-action view" type="button" tabindex="-1">
          <span><i data-lucide="${open ? 'chevron-up' : 'chevron-down'}" style="width:16px;height:16px;"></i></span>
          <span>${open ? 'إخفاء' : 'الأجهزة'}</span>
        </button>
      </td>
    </tr>
    ${childRows}`;
}

function updateRepairsFooter() {
  const el = document.getElementById('repairsFooterCount');
  if (el) el.textContent = `${filteredTickets.length} تذكرة`;
}

// 👨‍👩‍👧 فلترة القائمة على مجموعة معينة (من بادج المجموعة)
window.filterByRepairGroup = function(groupNo) {
  const input = document.getElementById('repairsQuickSearch');
  if (input) input.value = groupNo;
  quickSearchTerm = groupNo;
  applyRepairsQuickSearch(true);
  showToast(`عرض أجهزة المجموعة ${groupNo}`, 'info', 2500);
};

// ═══════════════════════════════════════════════════════════════
// 📊 KANBAN VIEW - عرض Kanban
// ═══════════════════════════════════════════════════════════════
function switchRepairsView(viewMode) {
  currentViewMode = viewMode;

  const tableView = document.getElementById('tableView');
  const kanbanView = document.getElementById('kanbanView');
  const btnTableView = document.getElementById('btnTableView');
  const btnKanbanView = document.getElementById('btnKanbanView');
  const contentWrap = document.querySelector('.repairs-content-wrap');

  if (viewMode === 'kanban') {
    if (tableView) { tableView.style.display = 'none'; }
    if (kanbanView) { kanbanView.style.display = 'flex'; }
    if (btnTableView) btnTableView.classList.remove('active');
    if (btnKanbanView) btnKanbanView.classList.add('active');
    renderKanbanView();
  } else {
    if (kanbanView) { kanbanView.style.display = 'none'; }
    if (tableView) { tableView.style.display = 'flex'; }
    if (btnTableView) btnTableView.classList.add('active');
    if (btnKanbanView) btnKanbanView.classList.remove('active');
    // ✅ FIX: إعادة رسم الجدول عند الرجوع من الكانبان لتجنب ظهور "لا توجد تذاكر" لحظياً
    renderTicketsTable();
  }

  // إعادة حساب التخطيط بعد التبديل لتفادي مشكلة "الزوم" وعدم الأسكرول
  requestAnimationFrame(() => {
    if (contentWrap) void contentWrap.offsetHeight;
    if (tableView && tableView.style.display !== 'none') void tableView.offsetHeight;
    if (kanbanView && kanbanView.style.display !== 'none') void kanbanView.offsetHeight;
  });

  localStorage.setItem('repairs_view_mode', viewMode);
}
window.switchRepairsView = switchRepairsView;

function renderKanbanView() {
  const board = document.getElementById('kanbanBoard');
  const buckets = {};
  KANBAN_COLUMNS.forEach(c => { buckets[c.key] = []; });
  const closed = [];

  // ⚠️ كان: filteredTickets.length > 0 || quickSearchTerm ? filteredTickets : allTickets
  //    يعني فلتر نتيجته صفر (مثلاً فلتر الحالة على «ملغي») كان بيعرض
  //    **كل** التذاكر بدل ما يعرض حالة فاضية. المصدر بقى filteredTickets
  //    من غير شرط — وهي دايمًا متبنية قبل أول رسم للبورد لأن init بينده
  //    loadTickets (وجواها applyRepairsQuickSearch) قبل switchRepairsView.
  filteredTickets.forEach(ticket => {
    const status = ticket.status || 'received';
    if (KANBAN_CLOSED_STATUSES.has(status)) { closed.push(ticket); return; }
    const col = KANBAN_STATUS_TO_COLUMN[status];
    if (col === 'ready' && ticket.cancel_pending) { buckets.cancel_ready.push(ticket); return; }
    if (col) { buckets[col].push(ticket); return; }
    // حالة مش معروفة: بتتعرض في «مستلم» ومعلّمة على الكارت بدل ما
    // تتسقط في صمت زي ما كان بيحصل
    ticket._unknownStatus = true;
    buckets.received.push(ticket);
  });

  // حالة فاضية على مستوى البورد كله — أوضح من 6 رسائل «لا توجد تذاكر»
  const boardEmpty = document.getElementById('kanbanBoardEmpty');
  const boardLoading = document.getElementById('kanbanBoardLoading');
  const isEmpty = filteredTickets.length === 0;
  // ⏳ التحميل الأولي: سكيلتون بدل رسالة «لا توجد تذاكر مطابقة»
  const stillLoading = isEmpty && !_ticketsFirstLoadDone;
  if (board) board.style.display = isEmpty ? 'none' : '';
  if (boardEmpty) boardEmpty.style.display = (isEmpty && !stillLoading) ? 'flex' : 'none';
  if (boardLoading) boardLoading.style.display = stillLoading ? 'flex' : 'none';

  const groupSizes = kanbanGroupSizes();
  KANBAN_COLUMNS.forEach(c => renderKanbanColumn(c.bodyId, c.countId, buckets[c.key], groupSizes));
  KANBAN_COLUMNS.filter(c => c.virtual).forEach(c => {
    const colEl = document.querySelector(`.kanban-column[data-status="${c.key}"]`);
    if (colEl) colEl.style.display = buckets[c.key].length ? '' : 'none';
  });
  renderKanbanClosedStrip(closed, groupSizes);
  initKanbanClickDelegation();
  initKanbanDragDrop();

  // 🎨 مرة واحدة لكل رسم — كانت جوه renderKanbanColumn فبتمسح المستند
  //    كله 6 مرات في كل رندر
  window.refreshLucideIcons?.();

  // ⚠️ شريط الترقيم بتاع الجدول كان بيفضل ظاهر تحت لوحة الكانبان:
  //    renderRepairsPagination بتخفي نفسها لما العرض مش جدول، بس مفيش
  //    حاجة كانت بتناديها غير من جوه renderTicketsTable — فالتبديل من
  //    الجدول للكانبان بعد ما الجدول اترسم كان بيسيب الشريط مكانه.
  //    المكان ده بيغطي كل مسارات رسم البورد (switchRepairsView و
  //    refreshCurrentView وأي مسار جديد). والترقيم مالوش معنى هنا أصلًا
  //    لأن البورد بيرسم filteredTickets كلها مش صفحة.
  renderRepairsPagination();
}

// 🚫 شريط «ملغي / مرتجع» تحت البورد — مطوي افتراضيًا
let _kanbanClosedOpen = localStorage.getItem('repairs_kanban_closed_open') === '1';

function renderKanbanClosedStrip(tickets, groupSizes) {
  const strip = document.getElementById('kanbanClosedStrip');
  const body = document.getElementById('kanbanClosedBody');
  const label = document.getElementById('kanbanClosedLabel');
  const toggle = document.getElementById('kanbanClosedToggle');
  if (!strip || !body) return;

  if (!tickets.length) {
    strip.style.display = 'none';
    body.innerHTML = '';
    return;
  }

  strip.style.display = 'block';
  if (label) label.textContent = `ملغي / مرتجع (${tickets.length})`;
  if (toggle) toggle.setAttribute('aria-expanded', String(_kanbanClosedOpen));
  strip.classList.toggle('is-open', _kanbanClosedOpen);
  body.hidden = !_kanbanClosedOpen;

  // بنرسم بس وهو مفتوح — مفيش داعي لبناء 40 كارت مخفيين
  body.innerHTML = _kanbanClosedOpen
    ? tickets
        .slice()
        .sort((a, b) => new Date(b.updated_at || b.created_at) - new Date(a.updated_at || a.created_at))
        .map(t => kanbanCardHtml(t, { closed: true, groupSizes }))
        .join('')
    : '';
}

window.toggleKanbanClosedStrip = function() {
  _kanbanClosedOpen = !_kanbanClosedOpen;
  localStorage.setItem('repairs_kanban_closed_open', _kanbanClosedOpen ? '1' : '0');
  renderKanbanView();
};

// من زر «مسح الفلاتر» في الحالة الفاضية
window.clearRepairsFilters = function() {
  const search = document.getElementById('repairsQuickSearch');
  if (search) search.value = '';
  quickSearchTerm = '';
  const statusEl = document.getElementById('statusFilter');
  if (statusEl) statusEl.value = '';
  statusFilter = '';
  const techEl = document.getElementById('technicianFilter');
  if (techEl) techEl.value = '';
  technicianFilter = '';
  applyRepairsQuickSearch(true);
};

function renderKanbanColumn(containerId, countId, tickets, groupSizes) {
  const container = document.getElementById(containerId);
  const countEl = document.getElementById(countId);

  if (!container) return;

  // Update count
  if (countEl) {
    countEl.textContent = tickets.length;
  }

  // العمود الفاضي بيضيق عشان الأعمدة الشغّالة تاخد المساحة
  container.closest('.kanban-column')?.classList.toggle('is-empty', tickets.length === 0);

  if (tickets.length === 0) {
    container.innerHTML = '<div class="kanban-empty">لا توجد تذاكر</div>';
    return;
  }

  // Sort by date (newest first)
  tickets.sort((a, b) => new Date(b.created_at) - new Date(a.created_at));

  container.innerHTML = tickets.map(t => kanbanCardHtml(t, { groupSizes })).join('');
  // refreshLucideIcons بقت مرة واحدة في آخر renderKanbanView
}

// ═══════════════════════════════════════════════════════════════
// 🃏 بطاقة الكانبان — راسم واحد للأعمدة ولشريط الملغي/المرتجع
// ═══════════════════════════════════════════════════════════════
function kanbanGroupSizes() {
  const m = new Map();
  filteredTickets.forEach(t => { if (t.group_no) m.set(t.group_no, (m.get(t.group_no) || 0) + 1); });
  return m;
}

function kanbanCardHtml(ticket, ctx = {}) {
  const closed = !!ctx.closed;
  const ticketNo = window.escapeHtml(String(ticket.ticket_no || ticket.id));
  const customerName = window.escapeHtml(ticket.customer_name || '-');
  const deviceName = window.escapeHtml(deviceLabel(ticket));
  const techName = (ticket.assigned_tech_name || '').trim();
  const issue = window.escapeHtml((ticket.issue_description || '').trim().slice(0, 80));
  const stamp = formatRelativeDate(ticket.created_at);

  // 💰 نفس صياغة وألوان عمود «المتبقي» في الجدول بالحرف
  const cost = computeTicketCost(ticket);
  const paid = Number(ticket.total_paid || 0);
  const remaining = Math.max(0, cost - paid);
  let moneyHtml;
  if (cost <= 0.005 && paid <= 0.005) {
    moneyHtml = `<span style="color:var(--text-secondary);">لم تُحدَّد التكلفة</span>`;
  } else if (remaining > 0.005) {
    moneyHtml = `<span style="color:var(--warning);font-weight:700;">${window.fmt(remaining, 2)} ج.م</span>`;
  } else {
    moneyHtml = `<span style="color:var(--success);font-weight:700;">مدفوعة</span>`;
  }
  const partial = (paid > 0.005 && remaining > 0.005)
    ? `<span class="kanban-card-paid">مدفوع ${window.fmt(paid, 2)} من ${window.fmt(cost, 2)}</span>` : '';

  // 🚫 الإلغاء بمرحلتين: التذكرة بتفضل في «جاهز للتسليم» بعلامة انتظار.
  //    من غير البادج ده الإلغاء بيبان كأنه معملش حاجة.
  const cancelBadge = ticket.cancel_pending
    ? `<div class="kanban-card-flag"><span class="status-badge cancelled" style="font-size:10px;">🚫 ملغي — بانتظار التسليم</span></div>` : '';

  // 🛡️ تذكرة ضمان + باقي الضمان على المتسلّمة
  const warrantyChip = ticketWarrantyChip(ticket);
  const warrantyBadge = (ticket.warranty_parent_id || warrantyChip)
    ? `<div class="kanban-card-flag">${ticket.warranty_parent_id ? '<span class="status-badge" style="font-size:10px;background:rgba(5,150,105,.14);color:#059669;">🛡️ استلام في الضمان</span> ' : ''}${warrantyChip}</div>` : '';

  const unknownBadge = ticket._unknownStatus
    ? `<div class="kanban-card-flag"><span class="status-badge cancelled" style="font-size:10px;">⚠️ حالة غير معروفة: ${window.escapeHtml(String(ticket.status || ''))}</span></div>` : '';

  // 👨‍👩‍👧 بادج المجموعة — كليكابل زي بادج الجدول. العدد بيعكس الظاهر
  //    تحت الفلتر الحالي، فبنكتبه كعدد أجهزة مش كموضع «2 من 3».
  const gSize = ctx.groupSizes ? (ctx.groupSizes.get(ticket.group_no) || 0) : 0;
  const groupBadge = ticket.group_no
    ? `<span class="kanban-group-badge" title="مجموعة ${window.escapeHtml(ticket.group_no)} — اضغط لعرض أجهزتها"
             onclick="event.stopPropagation(); filterByRepairGroup('${window.escapeHtml(ticket.group_no)}')">👨‍👩‍👧${gSize > 1 ? ' ' + gSize + ' أجهزة' : ''}</span>` : '';

  // ⏳ التقادم — من updated_at (السيرفر بيجدّدها مع كل تغيير حالة)،
  //    يعني «ساكن من غير أي حركة». متخفي في التسليم وفي الشريط.
  let ageChip = '';
  if (!closed && ticket.status !== 'delivered') {
    const base = ticket.updated_at || ticket.created_at;
    const days = base ? Math.floor((Date.now() - new Date(base).getTime()) / 86400000) : 0;
    if (days >= 3) {
      ageChip = `<span class="kanban-age-chip ${days >= 7 ? 'is-hot' : ''}">⏳ ساكن ${days} يوم</span>`;
    }
  }

  const canDrag = !closed && canDragTicket(ticket);
  // سبب منع السحب — عشان المستخدم مايفضلش يجرب ويستغرب
  let lockTitle = '';
  if (!canDrag) {
    lockTitle = TICKET_TERMINAL_STATUSES.has(ticket.status)
      ? 'حالة نهائية — مايتغيرش منها'
      : 'مقفولة ماليًا — اعمل تذكرة تعديل';
  }

  return `
    <div class="kanban-card${closed ? ' is-closed' : ''}${canDrag ? '' : ' is-locked'}"
         data-ticket-id="${ticket.id}" data-status="${window.escapeHtml(String(ticket.status || ''))}"
         draggable="${canDrag}" tabindex="0" role="button"
         ${lockTitle ? `title="${lockTitle}"` : ''}
         aria-label="تذكرة ${ticketNo}، ${customerName}، ${deviceName}، ${window.escapeHtml(STATUS_CONFIG[ticket.status]?.label || ticket.status || '')}، ${remaining > 0.005 ? 'متبقي ' + window.fmt(remaining, 2) + ' جنيه' : 'مدفوعة'}">
      <div class="kanban-card-header">
        <span class="kanban-card-ticket">#${ticketNo}${groupBadge}${branchChipHtml(ticket)}</span>
        <span class="kanban-card-date">${stamp}</span>
        ${canDrag ? '<button type="button" class="kanban-card-menu-btn" aria-label="تغيير الحالة" title="تغيير الحالة">⋮</button>' : ''}
      </div>
      <div class="kanban-card-customer">${customerName}</div>
      <div class="kanban-card-device">
        <span><i data-lucide="smartphone" style="width:14px;height:14px;"></i></span>
        <span>${deviceName}</span>
      </div>
      ${techName ? `<div class="kanban-card-tech"><i data-lucide="user" style="width:14px;height:14px;"></i> ${window.escapeHtml(techName)}</div>` : ''}
      ${issue ? `<div class="kanban-card-issue">${issue}…</div>` : ''}
      ${cancelBadge}${unknownBadge}${warrantyBadge}${repairHoldBadge(ticket, 'kanban')}
      <div class="kanban-card-money">${moneyHtml}${partial}${ageChip}</div>
    </div>`;
}

// الكليك مفوَّض مرة واحدة على الحاوية بدل onclick على كل كارت —
// طبقة السحب (المرحلة الجاية) محتاجة تفرّق بين الكليك والسحب، وده
// بيخليها فلاج واحد بدل N.
function initKanbanClickDelegation() {
  const root = document.getElementById('kanbanView');
  if (!root || root.hasAttribute('data-click-initialized')) return;
  root.setAttribute('data-click-initialized', 'true');
  root.addEventListener('click', (e) => {
    if (e.target.closest('.kanban-group-badge, .kanban-closed-toggle, .kanban-board-empty')) return;
    // ⋮ = قايمة الحالات (مسار اللمس — السحب مابيشتغلش باللمس خالص)
    const menuBtn = e.target.closest('.kanban-card-menu-btn');
    if (menuBtn) { e.stopPropagation(); openKanbanStatusMenu(menuBtn); return; }
    if (e.target.closest('.kanban-status-menu')) return;
    const card = e.target.closest('.kanban-card');
    if (!card) return;
    const id = Number(card.dataset.ticketId);
    if (id) openDetailsModal(id);
  });
}

// قايمة تغيير الحالة من الكارت — نفس مسار السحب بالظبط
function closeKanbanStatusMenu() {
  document.getElementById('kanbanStatusMenu')?.remove();
}

function openKanbanStatusMenu(btn) {
  closeKanbanStatusMenu();
  const card = btn.closest('.kanban-card');
  const ticketId = Number(card?.dataset.ticketId);
  const current = card?.dataset.status;
  if (!ticketId) return;

  const menu = document.createElement('div');
  menu.id = 'kanbanStatusMenu';
  menu.className = 'kanban-status-menu';
  menu.innerHTML =
    KANBAN_COLUMNS
      .filter(c => c.key !== current && !c.virtual)
      .map(c => `<button type="button" data-to="${c.key}">${window.escapeHtml(STATUS_CONFIG[c.key]?.label || c.key)}</button>`)
      .join('') +
    `<button type="button" class="is-danger" data-to="cancelled">إلغاء الصيانة</button>`;

  card.appendChild(menu);
  menu.addEventListener('click', (e) => {
    const item = e.target.closest('button[data-to]');
    if (!item) return;
    e.stopPropagation();
    const to = item.dataset.to;
    closeKanbanStatusMenu();
    changeTicketStatusFromBoard(ticketId, to);
  });

  // القفل بكليك برّا أو Escape — نفس نمط قوايم الفوتر
  setTimeout(() => {
    document.addEventListener('click', closeKanbanStatusMenu, { once: true });
  }, 0);
}
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeKanbanStatusMenu(); });

// ═══════════════════════════════════════════════════════════════
// 🖐️ سحب وإفلات بطاقات الكانبان
//    نمط pos.js/safe.js (كروت المحافظ) بـ4 فروق مقصودة:
//    1. تفويض على البورد بدل ربط لكل كارت — البورد بيتعاد رسمه كل 30
//       ثانية ومع كل حرف بحث، فالربط لكل كارت هيفضل بيتكرر.
//    2. preventDefault على dragenter كمان مش dragover بس — الهدف هنا
//       حاوية (عمود) مش عنصر شقيق، ومن غيرها drop مابيحصلش في كروم.
//    3. draggable لكل كارت حسب canDragTicket — مش على الكل.
//    4. تجميد التحديث التلقائي أثناء السحب، وإلا الرندر بيحصل في نص
//       السحب والإفلات بيقع على عنصر منفصل عن الشجرة.
// ═══════════════════════════════════════════════════════════════
let _boardDragActive = false;
let _draggedTicketId = null;
let _dragOverColumn = null;

function initKanbanDragDrop() {
  const board = document.getElementById('kanbanBoard');
  if (!board || board.hasAttribute('data-dnd-initialized')) return;
  board.setAttribute('data-dnd-initialized', 'true');

  const clearDragOver = () => {
    board.querySelectorAll('.drag-over, .drop-forbidden')
         .forEach(el => el.classList.remove('drag-over', 'drop-forbidden'));
    _dragOverColumn = null;
  };

  board.addEventListener('dragstart', (e) => {
    const card = e.target.closest('.kanban-card');
    if (!card || card.getAttribute('draggable') !== 'true') return;
    _draggedTicketId = Number(card.dataset.ticketId);
    _boardDragActive = true;
    document.body.classList.add('board-dragging');
    card.classList.add('dragging');
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', String(_draggedTicketId));
  });

  // ⚠️ dragend بيولّع على الكارت المصدر. بعد الإفلات الناجح البورد
  //    بيتعاد رسمه فالكارت ده بيبقى منفصل عن الشجرة — فالحدث مابيوصلش
  //    للمستمع اللي على البورد، و_boardDragActive كان بيفضل true
  //    والتحديث التلقائي متجمّد للأبد لحد ما الصفحة تتقفل.
  //    الحل: التنظيف في دالة واحدة، بتتنادى من dragend على البورد
  //    ومن document (شبكة أمان) ومن drop نفسه على طول.
  const endBoardDrag = () => {
    if (!_boardDragActive && _draggedTicketId == null) return;
    document.querySelectorAll('.kanban-card.dragging').forEach(c => c.classList.remove('dragging'));
    document.body.classList.remove('board-dragging');
    document.getElementById('kanbanCancelDropzone')?.classList.remove('drag-over');
    clearDragOver();
    _draggedTicketId = null;
    _boardDragActive = false;
  };
  board.addEventListener('dragend', endBoardDrag);
  document.addEventListener('dragend', endBoardDrag);
  board._endBoardDrag = endBoardDrag;

  // dragenter + dragover: الاتنين لازم preventDefault عشان الحاوية
  // تُقبل كهدف إفلات
  const markTarget = (e) => {
    if (_draggedTicketId == null) return;
    const column = e.target.closest('.kanban-column');
    if (!column) return;
    e.preventDefault();

    const from = allTickets.find(t => t.id === _draggedTicketId)?.status;
    const to = column.dataset.status;
    // نفس العمود = مفيش تغيير؛ والعمود الافتراضي (ملغي — للتسليم) مش حالة
    const forbidden = to === from || column.dataset.virtual === '1';
    e.dataTransfer.dropEffect = forbidden ? 'none' : 'move';

    if (_dragOverColumn !== column) {
      clearDragOver();
      _dragOverColumn = column;
    }
    column.classList.toggle('drag-over', !forbidden);
    column.classList.toggle('drop-forbidden', forbidden);
  };
  board.addEventListener('dragenter', markTarget);
  board.addEventListener('dragover', markTarget);

  // dragleave بيولّع كل ما نعدّي على كارت جوه العمود — بنقارن بالعمود
  // اللي متعلّم دلوقتي بدل ما نشيل التعليم مع كل حركة
  board.addEventListener('dragleave', (e) => {
    const column = e.target.closest('.kanban-column');
    if (column && column === _dragOverColumn && !column.contains(e.relatedTarget)) clearDragOver();
  });

  // منطقة إفلات الإلغاء (برّا #kanbanBoard فمش داخلة في التفويض)
  const cancelZone = document.getElementById('kanbanCancelDropzone');
  if (cancelZone) {
    const over = (e) => {
      if (_draggedTicketId == null) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'move';
      cancelZone.classList.add('drag-over');
    };
    cancelZone.addEventListener('dragenter', over);
    cancelZone.addEventListener('dragover', over);
    cancelZone.addEventListener('dragleave', () => cancelZone.classList.remove('drag-over'));
    cancelZone.addEventListener('drop', async (e) => {
      if (_draggedTicketId == null) return;
      e.preventDefault();
      const id = _draggedTicketId;
      endBoardDrag();
      await changeTicketStatusFromBoard(id, 'cancelled');
    });
  }

  board.addEventListener('drop', async (e) => {
    const column = e.target.closest('.kanban-column');
    if (!column || _draggedTicketId == null) return;
    e.preventDefault();
    if (column.dataset.virtual === '1') { endBoardDrag(); return; }
    const id = _draggedTicketId;
    const to = column.dataset.status;
    // بننهي السحب **قبل** الاستدعاء: بعد الرد البورد بيتعاد رسمه
    // والكارت المصدر بيتفصل، فـdragend مش هيوصل
    endBoardDrag();
    // متشائم مش متفائل: الإلغاء بمرحلتين معناه إن الحالة الناتجة
    // كتير مش الحالة اللي أفلتّها، فاختراع تراجع أعقد من انتظار الرد
    await changeTicketStatusFromBoard(id, to);
  });
}

// ═══════════════════════════════════════════════════════════════
// ⌨️ كيبورد الكانبان
//    السحب HTML5 مابيشتغلش باللمس **خالص** ولا بالكيبورد — فده مسار
//    أساسي مش تكرمة. أي حاجة تقدر تعملها بالسحب لازم تعملها من هنا.
//    اليمين/الشمال بالترتيب **البصري** (الصفحة RTL فالعمود الأول على
//    اليمين) — الترتيب المنطقي كان هيخلي البورد حاسس إنه مقلوب.
// ═══════════════════════════════════════════════════════════════
function kanbanFocusableCards(columnKey) {
  const col = document.querySelector(`.kanban-column[data-status="${columnKey}"]`);
  return col ? [...col.querySelectorAll('.kanban-card')] : [];
}

function handleKanbanKeydown(e) {
  const card = document.activeElement?.closest?.('.kanban-card');

  // مفيش كارت مركّز: أول سهم بيركّز أول كارت في البورد
  if (!card) {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp' && e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return false;
    const first = document.querySelector('#kanbanBoard .kanban-card');
    if (!first) return false;
    e.preventDefault();
    first.focus();
    return true;
  }

  const colEl = card.closest('.kanban-column');
  const colKey = colEl?.dataset.status;
  const colIdx = KANBAN_COLUMNS.findIndex(c => c.key === colKey);
  const ticketId = Number(card.dataset.ticketId);

  // ⚠️ الأسهم بتتاكل هنا **دايمًا** طول ما فيه كارت مركّز، حتى لو مفيش
  //    مكان نروحه. لو رجّعنا false، المعالج اللي تحت (بتاع الجدول)
  //    بينده moveActiveRow اللي بيعيد رسم البورد فالكارت المركّز بيتدمّر
  //    والفوكس بيضيع — يعني آخر كارت في العمود، سهم تحت بيفقدك مكانك.

  // فوق/تحت: جوه نفس العمود
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    e.preventDefault();
    const cards = kanbanFocusableCards(colKey);
    const next = cards[cards.indexOf(card) + (e.key === 'ArrowDown' ? 1 : -1)];
    if (next) { next.focus(); next.scrollIntoView({ block: 'nearest' }); }
    return true;
  }

  // يمين/شمال: بين الأعمدة. RTL — العمود اللي بعده بصريًا على الشمال.
  if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
    e.preventDefault();
    if (colIdx < 0) return true;
    const step = e.key === 'ArrowLeft' ? 1 : -1;   // شمال = العمود التالي
    // Ctrl = نقل الحالة بدل التنقل
    if (e.ctrlKey || e.metaKey) {
      let target = KANBAN_COLUMNS[colIdx + step];
      if (target && target.virtual) target = KANBAN_COLUMNS[colIdx + step * 2];
      // كارت في العمود الافتراضي حالته الحقيقية «جاهز» — النقل بيبدأ من عنده
      if (KANBAN_COLUMNS[colIdx]?.virtual && step < 0) target = KANBAN_COLUMNS[colIdx - 2];
      if (target) changeTicketStatusFromBoard(ticketId, target.key);
      return true;
    }
    for (let i = colIdx + step; i >= 0 && i < KANBAN_COLUMNS.length; i += step) {
      const cards = kanbanFocusableCards(KANBAN_COLUMNS[i].key);
      if (cards.length) { cards[0].focus(); cards[0].scrollIntoView({ block: 'nearest' }); return true; }
    }
    return true;
  }

  if (e.key === 'Enter') { e.preventDefault(); openDetailsModal(ticketId); return true; }

  // Delete = إلغاء الصيانة (بيعدّي على مسار التأكيد كامل)
  if (e.key === 'Delete') { e.preventDefault(); changeTicketStatusFromBoard(ticketId, 'cancelled'); return true; }

  return false;
}

// شرط السحب. isTicketFinanciallyClosed **مش كافية** لوحدها: بترجّع false
// لتذكرة مُسلَّمة لو المستخدم أدمن، وfalse لتذكرة مرتجعة لأي حد — بينما
// السيرفر بيرفض أي تغيير حالة من delivered/cancelled/refunded بـ409
// (db.js: TERMINAL_STATES). فبنمنع السحب على الاتنين.
const TICKET_TERMINAL_STATUSES = new Set(['delivered', 'cancelled', 'canceled', 'refunded']);
function canDragTicket(ticket) {
  if (!ticket || TICKET_TERMINAL_STATUSES.has(ticket.status)) return false;
  return !isTicketFinanciallyClosed(ticket);
}

function formatRelativeDate(dateStr) {
  if (!dateStr) return '-';
  try {
    const date = new Date(dateStr);
    const now = new Date();
    const diffMs = now - date;
    const diffMins = Math.floor(diffMs / 60000);
    const diffHours = Math.floor(diffMs / 3600000);
    const diffDays = Math.floor(diffMs / 86400000);

    if (diffMins < 1) return 'الآن';
    if (diffMins < 60) return `منذ ${diffMins} دقيقة`;
    if (diffHours < 24) return `منذ ${diffHours} ساعة`;
    if (diffDays < 7) return `منذ ${diffDays} يوم`;

    return date.toLocaleDateString('ar-EG-u-nu-latn', { month: 'short', day: 'numeric' });
  } catch (e) {
    return dateStr;
  }
}

// Update Kanban or Table when tickets change
function refreshCurrentView() {
  if (currentViewMode === 'kanban') {
    renderKanbanView();
  } else {
    renderTicketsTable();
  }
  updateRepairsFooter();
}

// ═══════════════════════════════════════════════════════════════
// 👥 EMPLOYEES - جلب الموظفين للاختيار كفني
// ═══════════════════════════════════════════════════════════════
async function loadEmployees() {
  if (employees.length > 0) return employees;
  try {
    // employees-basic (id+الاسم للنشطين بس) بدل employees الكاملة —
    // الكاشير على الجهاز الفرعي ماعندوش صلاحية إدارة الموظفين فكانت
    // القايمة بترجع 403 بصمت والتذكرة بتتسجل من غير فني
    const list = await apiRequest('elos-db://employees-basic');
    employees = Array.isArray(list) ? list : [];
    return employees;
  } catch (e) {
    Logger.warn('Failed to load employees:', e);
    employees = [];
    return employees;
  }
}

function fillTechnicianSelect(selectEl, selectedName) {
  if (!selectEl) return;
  const firstOpt = selectEl.options[0];
  selectEl.innerHTML = '';
  if (firstOpt) selectEl.appendChild(firstOpt);
  employees.forEach(emp => {
    const name = (emp.name || '').trim();
    if (!name) return;
    const opt = document.createElement('option');
    opt.value = name;
    opt.textContent = name;
    if (selectedName && name === selectedName) opt.selected = true;
    selectEl.appendChild(opt);
  });
}

// ═══════════════════════════════════════════════════════════════
// 📋 INTAKE MODAL
// ═══════════════════════════════════════════════════════════════
async function openIntakeModal() {
  const modal = document.getElementById('intakeModal');
  if (modal) {
    // Reset form
    const form = document.getElementById('intakeForm');
    if (form) form.reset();
    resetIntakeWarranty();   // 🛡️

    // Clear accessories
    accessories = [];
    renderAccessoriesList();

    // Reset quick accessories checkboxes
    document.querySelectorAll('.accessory-quick-check').forEach(cb => cb.checked = false);

    // 👨‍👩‍👧 تصفير دفعة الأجهزة المتعددة — استلام جديد يبدأ نضيف
    intakeBatchDevices = [];
    renderIntakeBatchBar();

    // 📎 تصفير صور التذكرة
    intakeAttachments = [];
    renderIntakePhotos();

    // 📝 تحديث اقتراحات خانات الاستلام (هيستوري + التذاكر المحمّلة)
    populateRepairIntakeSuggestions();

    // Reset new fields
    const deviceNameField = document.getElementById('deviceName');
    const estimatedCostField = document.getElementById('intakeEstimatedCost');
    if (deviceNameField) deviceNameField.value = '';
    if (estimatedCostField) estimatedCostField.value = '';

    // Reset brand select
    const brandSelect = document.getElementById('intakeBrandSelect');
    const brandCustom = document.getElementById('intakeBrandCustom');
    if (brandSelect) brandSelect.value = '';
    if (brandCustom) { brandCustom.value = ''; brandCustom.style.display = 'none'; }

    // Reset device category to default
    const deviceCategoryField = document.getElementById('deviceCategory');
    if (deviceCategoryField) deviceCategoryField.value = defaultRepairCategory();

    // Reset extra details section (collapse it)
    const extraContent = document.getElementById('extraDetailsContent');
    const extraIcon = document.getElementById('extraDetailsIcon');
    const extraText = document.getElementById('extraDetailsText');
    if (extraContent) extraContent.style.display = 'none';
    if (extraIcon) { extraIcon.innerHTML = '<i data-lucide="plus" style="width:16px;height:16px;"></i>'; window.refreshLucideIcons?.(); }
    if (extraText) extraText.textContent = (window.ELOS_INDUSTRY && !ELOS_INDUSTRY.has('passcode') ? 'تفاصيل إضافية (الملحقات، الصور...)' : 'تفاصيل إضافية (كلمة المرور، الملحقات...)');

    // Reset deposit fields explicitly
    const depositAmountField = document.getElementById('intakeDepositAmount');
    const depositWalletField = document.getElementById('intakeDepositWallet');
    const depositWalletSelectGroup = document.getElementById('intakeDepositWalletSelectGroup');
    const depositPaymentRow = document.getElementById('intakeDepositPaymentRow');
    if (depositAmountField) depositAmountField.value = '';
    const expectedCostField = document.getElementById('intakeExpectedCost');
    if (expectedCostField) expectedCostField.value = '';
    const warrantyDaysField = document.getElementById('intakeWarrantyDays');
    if (warrantyDaysField) warrantyDaysField.value = '';
    renderIntakeWarrantyDaysHint();
    if (depositWalletField) depositWalletField.value = 'cash';
    if (depositWalletSelectGroup) depositWalletSelectGroup.style.display = 'none';
    if (depositPaymentRow) depositPaymentRow.style.display = 'none';

    // Reset client autocomplete state
    const hiddenClientId = document.getElementById('selectedClientId');
    const saveNewRow = document.getElementById('saveNewClientRow');
    const saveNewCheckbox = document.getElementById('saveAsNewClient');
    if (hiddenClientId) hiddenClientId.value = '';
    if (saveNewRow) saveNewRow.style.display = 'none';
    if (saveNewCheckbox) saveNewCheckbox.checked = false;
    // reset خيار توقيت تسجيل الكشف (الافتراضي: مؤجّل لبعد التسليم = غير متعلّم + مخفي)
    const ledgerNowCb = document.getElementById('intakeLedgerNow');
    if (ledgerNowCb) ledgerNowCb.checked = false;
    updateIntakeLedgerToggle();
    hideClientSuggestions();

    // Reset pattern lock
    _patternSequence = [];
    _patternInitialized = false;
    const patternDisplay = document.getElementById('patternSequenceDisplay');
    const patternHidden = document.getElementById('devicePasscodePattern');
    if (patternDisplay) patternDisplay.textContent = '-';
    if (patternHidden) patternHidden.value = '';
    switchPasscodeType('pin');

    // Load payment wallets if not loaded
    if (paymentWallets.length === 0) {
      await loadPaymentWallets();
    }

    // Load employees and fill technician dropdown (اختياري أثناء الاستلام)
    await loadEmployees();
    const intakeTechSelect = document.getElementById('intakeTechnicianSelect');
    if (intakeTechSelect) fillTechnicianSelect(intakeTechSelect, null);

    // 🙋 اسم المستلم: اقتراحات من الموظفين + حرية كتابة أي اسم،
    //    والافتراضي = المستخدم اللي فاتح البرنامج (أغلب الأحوال هو اللي بيستلم)
    const receiverList = document.getElementById('receiverSuggestions');
    if (receiverList) {
      receiverList.innerHTML = employees
        .map(emp => (emp.name || '').trim()).filter(Boolean)
        .map(n => `<option value="${window.escapeHtml ? window.escapeHtml(n) : n}"></option>`).join('');
    }
    const receiverInput = document.getElementById('intakeReceiverName');
    if (receiverInput) {
      receiverInput.value = (window.currentUser && (window.currentUser.display_name || window.currentUser.name || window.currentUser.username)) || '';
    }

    // Initialize client autocomplete (once)
    initClientAutocomplete();

    // Show modal
    modal.classList.add('active');

    // Focus first input
    setTimeout(() => {
      const firstInput = document.getElementById('customerName');
      if (firstInput) firstInput.focus();
    }, 100);
  }
}

function closeIntakeModal() {
  const modal = document.getElementById('intakeModal');
  if (modal) {
    modal.classList.remove('active');
  }
}

// ═══════════════════════════════════════════════════════════════
// 🔍 CLIENT AUTOCOMPLETE - البحث التلقائي عن العملاء
// ═══════════════════════════════════════════════════════════════
let _clientSearchTimer = null;
let _clientSuggestions = [];
let _clientSuggestionIndex = -1;
let _clientsCache = null; // كاش العملاء لتسريع البحث

async function fetchClientsForAutocomplete(query) {
  try {
    // العملاء المسجلين + أسماء زباين تذاكر الصيانة السابقة (غير المسجلين) — مع بعض
    const [clientsData, ticketNames] = await Promise.all([
      apiRequest(`elos-db://clients?q=${encodeURIComponent(query)}&_t=${Date.now()}`).catch(() => []),
      apiRequest(`elos-db://repairs-customer-suggest?q=${encodeURIComponent(query)}`).catch(() => [])
    ]);
    const clients = (Array.isArray(clientsData) ? clientsData : (clientsData.data || []))
      .map(c => ({ ...c, _source: 'client' }));
    // استبعاد أسماء التذاكر المطابقة لعميل مسجل (عشان مايتكررش الاسم مرتين)
    const seen = new Set(clients.map(c => ((c.name || '').trim().toLowerCase() + '|' + String(c.phone || '').trim())));
    const tickets = (Array.isArray(ticketNames) ? ticketNames : [])
      .filter(t => t && t.name && !seen.has(((t.name || '').trim().toLowerCase() + '|' + String(t.phone || '').trim())))
      .map(t => ({ ...t, _source: 'ticket' }));
    return [...clients, ...tickets].slice(0, 10);
  } catch (e) {
    Logger.error('Client search error:', e);
    return [];
  }
}

// ⌨️ تسلسل الإدخال بـ Enter في مودال الاستلام:
// العميل ← التليفون ← الموديل ← IMEI ← العطل.
// مهم للسكانر (بيبعت Enter تلقائي بعد الكود) وللكاشير السريع.
// ملاحظة: سكانر الصفحة نفسه بيتجاهل خانات الإدخال أصلًا، فمفيش خطر إن
// سكان IMEI هنا يفتح تذكرة تانية.
let _intakeEnterChainInit = false;
function initIntakeEnterChain() {
  if (_intakeEnterChainInit) return;
  _intakeEnterChainInit = true;

  const chain = [
    ['customerName', 'customerPhone'],
    ['customerPhone', 'deviceName'],
    ['deviceName', 'imeiOrSerial'],
    ['imeiOrSerial', 'issueDescription']
  ];

  chain.forEach(([fromId, toId]) => {
    const el = document.getElementById(fromId);
    if (!el) return;
    el.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter') return;
      // خانة العميل أو التليفون: لو قايمة الاقتراحات مفتوحة سيبها تختار
      // العميل الأول بدل ما تقفز للخانة اللي بعدها
      const ddId = fromId === 'customerName' ? 'clientSuggestionsDropdown'
                 : fromId === 'customerPhone' ? 'customerPhoneSuggestions'
                 : null;
      if (ddId) {
        const dd = document.getElementById(ddId);
        if (dd && dd.style.display !== 'none' && _clientSuggestions.length) return;
      }
      e.preventDefault();
      e.stopPropagation();
      const next = document.getElementById(toId);
      if (next) { next.focus(); if (next.select) next.select(); }
    });
  });
}

let _clientAutocompleteInitialized = false;
function initClientAutocomplete() {
  if (_clientAutocompleteInitialized) return;
  const input = document.getElementById('customerName');
  const phoneInput = document.getElementById('customerPhone');
  const dropdown = document.getElementById('clientSuggestionsDropdown');
  const hiddenId = document.getElementById('selectedClientId');
  const saveNewRow = document.getElementById('saveNewClientRow');
  const saveNewCheckbox = document.getElementById('saveAsNewClient');

  if (!input || !dropdown) return;
  _clientAutocompleteInitialized = true;

  initIntakeEnterChain();

  // تعليم/إلغاء "حفظ كعميل جديد" يظهر/يخفي خيار توقيت تسجيل الكشف
  if (saveNewCheckbox) saveNewCheckbox.addEventListener('change', updateIntakeLedgerToggle);

  // عند الكتابة في حقل الاسم
  input.addEventListener('input', () => {
    const val = input.value.trim();
    // لو المستخدم عدّل النص بعد ما اختار عميل → نلغي الاختيار
    if (hiddenId) hiddenId.value = '';

    if (val.length < 2) {
      hideClientSuggestions();
      if (saveNewRow) saveNewRow.style.display = 'none';
      if (saveNewCheckbox) saveNewCheckbox.checked = false;
      updateIntakeLedgerToggle();
      return;
    }
    updateIntakeLedgerToggle();

    // Debounce البحث
    clearTimeout(_clientSearchTimer);
    _clientSearchTimer = setTimeout(async () => {
      _clientSuggestions = await fetchClientsForAutocomplete(val);
      _clientSuggestionIndex = -1;

      if (_clientSuggestions.length > 0) {
        renderClientSuggestions(_clientSuggestions, val, dropdown);
        dropdown.style.display = 'block';
        if (saveNewRow) saveNewRow.style.display = 'none';
      } else {
        dropdown.style.display = 'none';
        // مفيش نتائج → نعرض خيار "حفظ كعميل جديد"
        if (saveNewRow) saveNewRow.style.display = 'block';
      }
    }, 250);
  });

  // التنقل بالكيبورد في القائمة
  input.addEventListener('keydown', (e) => {
    if (dropdown.style.display === 'none' || _clientSuggestions.length === 0) return;

    if (e.key === 'ArrowDown') {
      e.preventDefault();
      _clientSuggestionIndex = Math.min(_clientSuggestionIndex + 1, _clientSuggestions.length - 1);
      highlightSuggestion(dropdown);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      _clientSuggestionIndex = Math.max(_clientSuggestionIndex - 1, 0);
      highlightSuggestion(dropdown);
    } else if (e.key === 'Enter' && _clientSuggestionIndex >= 0) {
      e.preventDefault();
      selectClient(_clientSuggestions[_clientSuggestionIndex]);
    } else if (e.key === 'Escape') {
      hideClientSuggestions();
    }
  });

  // إخفاء القائمة لما نضغط برا
  document.addEventListener('click', (e) => {
    if (!e.target.closest('#customerName') && !e.target.closest('#clientSuggestionsDropdown')) {
      hideClientSuggestions();
      // لو كتب اسم ومختارش عميل من القائمة → نعرض خيار الحفظ
      const val = input.value.trim();
      if (val.length >= 2 && !hiddenId.value) {
        if (saveNewRow) saveNewRow.style.display = 'block';
      }
    }
  });

  // ═══════════════════════════════════════════════════════════════
  // 📞 نفس الأوتوكومبليت على خانة التليفون
  //    الكاشير بيسأل الزبون رقمه قبل اسمه، والرقم أدق من الاسم في
  //    التمييز (الأسماء بتتكرر والأرقام لأ). الاختيار بيملا الاسم
  //    والرقم ويربط العميل لو مسجّل.
  // ═══════════════════════════════════════════════════════════════
  const phoneDropdown = document.getElementById('customerPhoneSuggestions');
  if (phoneInput && phoneDropdown) {
    let phoneTimer = null;

    const hidePhoneSuggestions = () => {
      phoneDropdown.style.display = 'none';
      _clientSuggestionIndex = -1;
    };

    phoneInput.addEventListener('input', () => {
      // 3 خانات كحد أدنى — أقل من كده بيرجّع نص المحل
      const val = phoneInput.value.trim();
      if (val.replace(/\D/g, '').length < 3) { hidePhoneSuggestions(); return; }

      clearTimeout(phoneTimer);
      phoneTimer = setTimeout(async () => {
        _clientSuggestions = await fetchClientsForAutocomplete(val);
        _clientSuggestionIndex = -1;
        if (_clientSuggestions.length > 0) {
          renderClientSuggestions(_clientSuggestions, val, phoneDropdown);
          phoneDropdown.style.display = 'block';
        } else {
          hidePhoneSuggestions();
        }
      }, 250);
    });

    phoneInput.addEventListener('keydown', (e) => {
      if (phoneDropdown.style.display === 'none' || _clientSuggestions.length === 0) return;

      if (e.key === 'ArrowDown') {
        e.preventDefault();
        _clientSuggestionIndex = Math.min(_clientSuggestionIndex + 1, _clientSuggestions.length - 1);
        highlightSuggestion(phoneDropdown);
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        _clientSuggestionIndex = Math.max(_clientSuggestionIndex - 1, 0);
        highlightSuggestion(phoneDropdown);
      } else if (e.key === 'Enter') {
        // مفيش اختيار بالأسهم؟ ناخد أول واحد — «اكتب الرقم واضغط Enter»
        // لازم تشتغل من غير ما الكاشير يسيب الكيبورد
        e.preventDefault();
        const idx = _clientSuggestionIndex >= 0 ? _clientSuggestionIndex : 0;
        selectClient(_clientSuggestions[idx]);
      } else if (e.key === 'Escape') {
        hidePhoneSuggestions();
      }
    });

    document.addEventListener('click', (e) => {
      if (!e.target.closest('#customerPhone') && !e.target.closest('#customerPhoneSuggestions')) {
        phoneDropdown.style.display = 'none';
      }
    });
  }

  function renderClientSuggestions(clients, query, dropdownEl) {
    const regex = new RegExp(`(${query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')})`, 'gi');
    dropdownEl.innerHTML = clients.slice(0, 10).map((c, i) => {
      const highlightedName = window.escapeHtml(c.name).replace(regex, '<mark style="background:#fde68a;padding:0 1px;border-radius:2px;">$1</mark>');
      const phone = c.phone ? `<span class="client-phone">${window.escapeHtml(c.phone)}</span>` : '';
      const isTicket = c._source === 'ticket';
      // 🕓 اسم من تذاكر صيانة سابقة (زبون غير مسجل كعميل)
      const badge = isTicket
        ? `<span style="font-size:10px;color:var(--text-secondary);background:var(--bg-tertiary,#f1f5f9);padding:2px 6px;border-radius:6px;">🕓 صيانة سابقة${c.tickets > 1 ? ' ×' + c.tickets : ''}</span>`
        : (c.category === 'vip' ? '<span class="client-badge">VIP</span>' : '');
      const icon = isTicket ? 'history' : 'user';
      return `<div class="client-suggestion-item" data-index="${i}" onclick="selectClientByIndex(${i})">
        <div style="display:flex;align-items:center;gap:6px;">
          <span style="font-size:16px;"><i data-lucide="${icon}" style="width:16px;height:16px;"></i></span>
          <span class="client-name">${highlightedName}</span>
          ${badge}
        </div>
        ${phone}
      </div>`;
    }).join('');
    window.refreshLucideIcons?.();
  }

  function highlightSuggestion(dropdownEl) {
    (dropdownEl || dropdown).querySelectorAll('.client-suggestion-item').forEach((el, i) => {
      el.classList.toggle('active', i === _clientSuggestionIndex);
      if (i === _clientSuggestionIndex) el.scrollIntoView({ block: 'nearest' });
    });
  }
}

// 🧾 يظهر خيار "توقيت تسجيل الكشف" فقط لما يكون فيه عميل مسجّل
//   (متحدد من القائمة) أو على وشك التسجيل (متعلّم "حفظ كعميل جديد").
function updateIntakeLedgerToggle() {
  const row = document.getElementById('intakeLedgerTimingRow');
  if (!row) return;
  const hasSelected = !!document.getElementById('selectedClientId')?.value;
  const saveNew = !!document.getElementById('saveAsNewClient')?.checked;
  row.style.display = (hasSelected || saveNew) ? '' : 'none';
}
window.updateIntakeLedgerToggle = updateIntakeLedgerToggle;

function selectClient(client) {
  const input = document.getElementById('customerName');
  const phoneInput = document.getElementById('customerPhone');
  const hiddenId = document.getElementById('selectedClientId');
  const saveNewRow = document.getElementById('saveNewClientRow');
  const saveNewCheckbox = document.getElementById('saveAsNewClient');

  if (input) input.value = client.name;
  if (phoneInput && client.phone) phoneInput.value = client.phone;
  // 🕓 اسم من تذاكر سابقة (زبون غير مسجل) → تعبئة الاسم والرقم فقط بدون ربط عميل
  if (hiddenId) hiddenId.value = client._source === 'ticket' ? '' : (client.id || '');
  if (saveNewRow) saveNewRow.style.display = 'none';
  if (saveNewCheckbox) saveNewCheckbox.checked = false;
  updateIntakeLedgerToggle();

  hideClientSuggestions();
  // الانتقال لحقل الجهاز
  document.getElementById('deviceName')?.focus();
}

// دالة عامة للنقر من الـ HTML
window.selectClientByIndex = function(index) {
  if (_clientSuggestions[index]) {
    selectClient(_clientSuggestions[index]);
  }
};

function hideClientSuggestions() {
  // القايمتين مع بعض — الاختيار ممكن يكون جاي من خانة الاسم أو التليفون
  ['clientSuggestionsDropdown', 'customerPhoneSuggestions'].forEach(id => {
    const dd = document.getElementById(id);
    if (dd) dd.style.display = 'none';
  });
  _clientSuggestionIndex = -1;
}

// ═══════════════════════════════════════════════════════════════
// 📝 اقتراحات خانات الاستلام — نفس نمط اقتراحات موديلات المخزن:
//   datalist + هيستوري localStorage (بحد أقصى) + دمج بدون تكرار
//   العمال بيشتكوا من كتر الكتابة عند الاستلام — اللي بيتكتب مرة بيتقترح
// ═══════════════════════════════════════════════════════════════
const REPAIR_SUGGEST_MAX = 300;
const REPAIR_SUGGEST_KEYS = {
  model: 'elos_repair_model_history',
  accessory: 'elos_repair_accessory_history',
  brand: 'elos_repair_brand_history'
};

function loadRepairHistory(key) {
  try {
    const raw = JSON.parse(localStorage.getItem(key) || '[]');
    return Array.isArray(raw) ? raw.filter(m => typeof m === 'string' && m.trim()) : [];
  } catch (e) { return []; }
}

function rememberRepairValue(key, value) {
  const clean = String(value || '').trim();
  if (clean.length < 2) return;
  try {
    const history = loadRepairHistory(key);
    const filtered = history.filter(m => m.toLowerCase() !== clean.toLowerCase());
    filtered.unshift(clean);
    localStorage.setItem(key, JSON.stringify(filtered.slice(0, REPAIR_SUGGEST_MAX)));
  } catch (e) { /* localStorage ممتلي — مش حرج */ }
}

function fillRepairDatalist(datalistId, values) {
  const dl = document.getElementById(datalistId);
  if (!dl) return;
  const seen = new Set();
  const out = [];
  values.forEach(v => {
    const clean = String(v || '').trim();
    if (clean.length < 2) return;
    const k = clean.toLowerCase();
    if (seen.has(k)) return;
    seen.add(k);
    out.push(clean);
  });
  dl.innerHTML = out.slice(0, REPAIR_SUGGEST_MAX)
    .map(v => `<option value="${v.replace(/"/g, '&quot;')}"></option>`).join('');
}

// ملء اقتراحات الاستلام: الهيستوري الأول + قيم التذاكر المحمّلة كمصدر إضافي
function populateRepairIntakeSuggestions() {
  const tickets = Array.isArray(allTickets) ? allTickets : [];
  fillRepairDatalist('repairModelSuggestions', [
    ...loadRepairHistory(REPAIR_SUGGEST_KEYS.model),
    ...tickets.map(t => t.device_model)
  ]);
  fillRepairDatalist('repairAccessorySuggestions', loadRepairHistory(REPAIR_SUGGEST_KEYS.accessory));
  fillRepairDatalist('repairBrandSuggestions', [
    ...loadRepairHistory(REPAIR_SUGGEST_KEYS.brand),
    ...tickets.map(t => t.device_brand)
  ]);
  // الشركات المسجلة في المخزن كمصدر إضافي لخانة «شركة أخرى» (اتساق مع المخزن)
  apiRequest('elos-db://device-brands').then(list => {
    if (!Array.isArray(list)) return;
    fillRepairDatalist('repairBrandSuggestions', [
      ...loadRepairHistory(REPAIR_SUGGEST_KEYS.brand),
      ...tickets.map(t => t.device_brand),
      ...list
    ]);
  }).catch(() => { /* مش حرج */ });
}

// 🧹 مسح هيستوري اقتراحات الاستلام كله (موديلات/شركات/ملحقات) — بيتراكم لحد 300
//    لكل خانة وناس بتحب تبدأ من الأول. اقتراحات جاية من تذاكر مسجلة فعلاً بتفضل.
window.clearRepairIntakeSuggestions = async function() {
  const proceed = typeof showConfirm === 'function'
    ? await showConfirm('مسح كل الاقتراحات المحفوظة من الكتابة السابقة؟\n(الموديلات والشركات والملحقات — مش بيأثر على أي تذاكر مسجلة)', 'مسح', 'إلغاء', 'warning')
    : true;
  if (!proceed) return;
  try {
    Object.values(REPAIR_SUGGEST_KEYS).forEach(k => localStorage.removeItem(k));
  } catch (e) { /* مش حرج */ }
  populateRepairIntakeSuggestions();
  showToast('🧹 اتمسح هيستوري الاقتراحات — هيبدأ يتجمع من الأول مع كل استلام جديد', 'success', 3500);
};

// تسجيل قيم جهاز في الهيستوري (بيتنده بعد نجاح الإنشاء — فردي أو جماعي)
function rememberRepairIntakeValues(device) {
  if (!device) return;
  rememberRepairValue(REPAIR_SUGGEST_KEYS.model, device.device_model);
  rememberRepairValue(REPAIR_SUGGEST_KEYS.brand, device.device_brand);
  (Array.isArray(device.accessories_received) ? device.accessories_received : []).forEach(a =>
    rememberRepairValue(REPAIR_SUGGEST_KEYS.accessory, a));
  populateRepairIntakeSuggestions();
}

// ═══════════════════════════════════════════════════════════════
// 👨‍👩‍👧 استلام أكتر من جهاز دفعة واحدة (مجموعة تذاكر)
//   الفورم الواحد بيتستخدم لكل جهاز بالدور: «حفظ وإضافة جهاز تاني»
//   بيلقط حقول الجهاز الحالية في القائمة ويفضّيها للجهاز اللي بعده —
//   من غير أي لمس لبنية الفورم (الكانفاس/القوالب/الملحقات شغالين عادي)
// ═══════════════════════════════════════════════════════════════
let intakeBatchDevices = [];

// ═══════════════════════════════════════
// 📎 صور التذكرة — صورة الجهاز / بطاقة صاحبه
//    نفس نمط مستندات الأقساط: ضغط في المتصفح (≤1000px JPEG 0.7)
//    وتخزين data URLs في عمود JSON — بيتزامن مع الداتابيز وبيشتغل
//    في وضع الشبكة من غير ملفات على الديسك.
// ═══════════════════════════════════════
const TICKET_PHOTOS_MAX = 6;
let intakeAttachments = [];

function repCompressImage(dataUrl, cb) {
  const img = new Image();
  img.onload = () => {
    let { width, height } = img;
    const maxDim = 1000;
    if (width > maxDim || height > maxDim) {
      const scale = maxDim / Math.max(width, height);
      width = Math.round(width * scale); height = Math.round(height * scale);
    }
    const canvas = document.createElement('canvas');
    canvas.width = width; canvas.height = height;
    canvas.getContext('2d').drawImage(img, 0, 0, width, height);
    try { cb(canvas.toDataURL('image/jpeg', 0.7)); } catch (e) { cb(dataUrl); }
  };
  img.onerror = () => cb(null);
  img.src = dataUrl;
}

// قراءة ملفات (اختيار أو إفلات) → ضغط → إضافة للمصفوفة المستهدفة → رندر
function addTicketPhotoFiles(fileList, targetArr, renderFn) {
  const files = Array.from(fileList || []).filter(f => f && /^image\//.test(f.type));
  const skipped = Array.from(fileList || []).length - files.length;
  if (skipped > 0) showToast(`اتجاهل ${skipped} ملف مش صورة`, 'warning');
  files.forEach(file => {
    if (targetArr.length >= TICKET_PHOTOS_MAX) { showToast(`الحد الأقصى ${TICKET_PHOTOS_MAX} صور للتذكرة`, 'warning'); return; }
    const reader = new FileReader();
    reader.onload = e => {
      repCompressImage(e.target.result, dataUrl => {
        if (!dataUrl) { showToast('تعذّر قراءة الصورة', 'error'); return; }
        if (targetArr.length >= TICKET_PHOTOS_MAX) return;
        targetArr.push(dataUrl);
        renderFn();
      });
    };
    reader.readAsDataURL(file);
  });
}

function ticketPhotoThumb(dataUrl, onView, onRemove) {
  const wrap = document.createElement('div');
  wrap.style.cssText = 'position:relative;width:84px;height:84px;border-radius:8px;overflow:hidden;border:1px solid var(--border);';
  const img = document.createElement('img');
  img.src = dataUrl;
  img.style.cssText = 'width:100%;height:100%;object-fit:cover;cursor:zoom-in;display:block;';
  img.addEventListener('click', onView);
  wrap.appendChild(img);
  if (onRemove) {
    const x = document.createElement('button');
    x.type = 'button';
    x.textContent = '✕';
    x.title = 'حذف الصورة';
    x.style.cssText = 'position:absolute;top:3px;left:3px;width:20px;height:20px;border:none;border-radius:50%;background:rgba(239,68,68,0.9);color:#fff;font-size:11px;cursor:pointer;line-height:1;';
    x.addEventListener('click', (e) => { e.stopPropagation(); onRemove(); });
    wrap.appendChild(x);
  }
  return wrap;
}

// عارض الصورة بالحجم الكامل — إغلاق بالضغط في أي حتة أو Esc
function viewTicketPhoto(dataUrl) {
  document.getElementById('ticketPhotoLightbox')?.remove();
  const box = document.createElement('div');
  box.id = 'ticketPhotoLightbox';
  box.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,0.88);z-index:100000;display:flex;align-items:center;justify-content:center;cursor:zoom-out;padding:24px;';
  box.innerHTML = `<img src="${dataUrl}" style="max-width:100%;max-height:100%;border-radius:10px;box-shadow:0 12px 48px rgba(0,0,0,0.6);">`;
  box.addEventListener('click', () => box.remove());
  const esc = (e) => { if (e.key === 'Escape') { box.remove(); document.removeEventListener('keydown', esc); } };
  document.addEventListener('keydown', esc);
  document.body.appendChild(box);
}

function renderIntakePhotos() {
  const list = document.getElementById('intakePhotosList');
  if (!list) return;
  list.innerHTML = '';
  intakeAttachments.forEach((d, i) => {
    list.appendChild(ticketPhotoThumb(d, () => viewTicketPhoto(d), () => {
      intakeAttachments.splice(i, 1);
      renderIntakePhotos();
    }));
  });
}

// تركيب مستمعي منطقة الصور في فورم الاستلام (اختيار + سحب وإفلات)
(function initIntakePhotos() {
  const setup = () => {
    const drop = document.getElementById('intakePhotosDrop');
    const input = document.getElementById('intakePhotosInput');
    if (!drop || !input) return;
    drop.addEventListener('click', () => input.click());
    input.addEventListener('change', (e) => { addTicketPhotoFiles(e.target.files, intakeAttachments, renderIntakePhotos); input.value = ''; });
    ['dragenter', 'dragover'].forEach(t => drop.addEventListener(t, e => { e.preventDefault(); e.stopPropagation(); drop.style.borderColor = 'var(--accent)'; }));
    ['dragleave', 'drop'].forEach(t => drop.addEventListener(t, e => { e.preventDefault(); e.stopPropagation(); drop.style.borderColor = ''; }));
    drop.addEventListener('drop', e => addTicketPhotoFiles(e.dataTransfer && e.dataTransfer.files, intakeAttachments, renderIntakePhotos));
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', setup, { once: true });
  else setup();
})();

// ── صور التذكرة في مودال التفاصيل ──────────────────────────────
let _ticketAttachments = [];

function renderTicketAttachments(ticket) {
  const grid = document.getElementById('ticketAttachmentsGrid');
  const count = document.getElementById('ticketAttachmentsCount');
  if (!grid) return;
  try { _ticketAttachments = ticket.attachments ? JSON.parse(ticket.attachments) : []; }
  catch (e) { _ticketAttachments = []; }
  if (!Array.isArray(_ticketAttachments)) _ticketAttachments = [];
  _renderTicketAttachmentsGrid();
}

function _renderTicketAttachmentsGrid() {
  const grid = document.getElementById('ticketAttachmentsGrid');
  const count = document.getElementById('ticketAttachmentsCount');
  if (!grid) return;
  grid.innerHTML = '';
  if (!_ticketAttachments.length) {
    grid.innerHTML = '<span style="font-size:12px;color:var(--text-secondary);">مفيش صور مرفقة — «إضافة صورة» لرفع صورة الجهاز أو بطاقة صاحبه</span>';
  } else {
    _ticketAttachments.forEach((d, i) => {
      grid.appendChild(ticketPhotoThumb(d, () => viewTicketPhoto(d), async () => {
        if (!confirm('حذف الصورة دي من التذكرة؟')) return;
        const backup = [..._ticketAttachments];
        _ticketAttachments.splice(i, 1);
        _renderTicketAttachmentsGrid();
        const ok = await _saveTicketAttachments();
        if (!ok) { _ticketAttachments = backup; _renderTicketAttachmentsGrid(); }
      }));
    });
  }
  if (count) count.textContent = _ticketAttachments.length ? `(${_ticketAttachments.length}/${TICKET_PHOTOS_MAX})` : '';
}

async function _saveTicketAttachments() {
  if (!currentTicket?.id) return false;
  try {
    await apiRequest('elos-db://repairs/attachments', {
      method: 'POST',
      body: JSON.stringify({ ticket_id: currentTicket.id, attachments: _ticketAttachments })
    });
    // نحدّث نسخة التذكرة المحمّلة عشان إعادة فتح المودال من غير تحميل تعرض الصح
    currentTicket.attachments = _ticketAttachments.length ? JSON.stringify(_ticketAttachments) : null;
    showToast('📎 اتحدّثت صور التذكرة', 'success');
    return true;
  } catch (e) {
    showToast(e.message || 'فشل حفظ الصور', 'error');
    return false;
  }
}

// زر «إضافة صورة» في مودال التفاصيل
(function initTicketPhotoAdd() {
  const setup = () => {
    const btn = document.getElementById('btnAddTicketPhoto');
    const input = document.getElementById('ticketPhotoInput');
    if (!btn || !input) return;
    btn.addEventListener('click', () => input.click());
    input.addEventListener('change', (e) => {
      const before = _ticketAttachments.length;
      addTicketPhotoFiles(e.target.files, _ticketAttachments, () => {
        _renderTicketAttachmentsGrid();
        // بنحفظ مرة واحدة بعد ما آخر صورة تتضغط — العدّ بيزيد مع كل صورة
        clearTimeout(window.__ticketPhotoSaveTimer);
        window.__ticketPhotoSaveTimer = setTimeout(async () => {
          if (_ticketAttachments.length !== before) {
            const ok = await _saveTicketAttachments();
            if (!ok) {
              _ticketAttachments = _ticketAttachments.slice(0, before);
              _renderTicketAttachmentsGrid();
            }
          }
        }, 600);
      });
      input.value = '';
    });
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', setup, { once: true });
  else setup();
})();

// 🛡️ خانة «مدة الضمان» في الاستلام: فاضية = null (لسه ماتحددش — وقت التسليم
//    بياخد الافتراضي)، 0 = من غير ضمان، والحد 10 سنين (نفس warrantyDaysOf في السيرفر)
function readIntakeWarrantyDays() {
  const raw = String(document.getElementById('intakeWarrantyDays')?.value ?? '').trim();
  if (raw === '') return null;
  const n = parseInt(raw, 10);
  return Number.isFinite(n) ? Math.min(3650, Math.max(0, n)) : null;
}
function renderIntakeWarrantyDaysHint() {
  const el = document.getElementById('intakeWarrantyDaysHint');
  if (!el) return;
  const def = defaultWarrantyDays();
  el.textContent = def ? `فاضي = تتحدد وقت التسليم (الافتراضي ${def} يوم)` : 'فاضي = تتحدد وقت التسليم';
  const input = document.getElementById('intakeWarrantyDays');
  if (input) input.placeholder = def ? `الافتراضي ${def}` : 'اختياري';
}

// لقط حقول الجهاز الحالية (نفس قراءة submitIntakeForm بالظبط)
// بيرجع null مع توست لو الحقول الإجبارية ناقصة
function collectIntakeDeviceData({ silent = false } = {}) {
  const deviceNameVal = document.getElementById('deviceName')?.value?.trim() || null;
  const issueVal = document.getElementById('issueDescription')?.value?.trim() || null;

  if (!deviceNameVal) {
    if (!silent) { showToast('يرجى إدخال اسم الجهاز', 'error'); document.getElementById('deviceName')?.focus(); }
    return null;
  }
  if (!issueVal) {
    if (!silent) { showToast('يرجى وصف المشكلة', 'error'); document.getElementById('issueDescription')?.focus(); }
    return null;
  }

  const brandErr = validateIntakeDeviceIdentity(deviceNameVal);
  if (brandErr) {
    if (!silent) { showToast(brandErr, 'error'); document.getElementById('intakeBrandSelect')?.focus(); }
    return null;
  }

  const quickAccessories = collectQuickAccessories();
  const allAccessories = [...new Set([...accessories, ...quickAccessories])];
  const estimatedCostVal = document.getElementById('intakeEstimatedCost')?.value;
  const expectedCostVal = document.getElementById('intakeExpectedCost')?.value;

  return {
    device_category: document.getElementById('deviceCategory')?.value || defaultRepairCategory(),
    device_brand: getIntakeBrandValue() || null,
    device_model: deviceNameVal,
    imei_or_serial: document.getElementById('imeiOrSerial')?.value?.trim() || null,
    issue_description: issueVal,
    accessories_received: allAccessories.length > 0 ? allAccessories : null,
    device_passcode: document.getElementById('devicePasscodePattern')?.value || document.getElementById('devicePasscode')?.value?.trim() || null,
    notes: document.getElementById('intakeNotes')?.value?.trim() || null,
    assigned_tech_name: document.getElementById('intakeTechnicianSelect')?.value?.trim() || null,
    received_by: document.getElementById('intakeReceiverName')?.value?.trim() || null,
    package_price: estimatedCostVal ? parseFloat(estimatedCostVal) : null,
    expected_cost: expectedCostVal ? parseFloat(expectedCostVal) : null,
    // 🛡️ مدة الضمان من الاستلام — فاضي = لسه ماتحددش (null)، 0 = من غير ضمان
    warranty_days: readIntakeWarrantyDays(),
    // 📎 صور الجهاز ده — نسخة مستقلة، عشان تصفير الحقول للجهاز اللي بعده مايلمسهاش
    attachments: intakeAttachments.length ? [...intakeAttachments] : null,
    // 🛡️ الجهاز ده استلام في ضمان تذكرة قبل كده
    warranty_parent_id: parseInt(document.getElementById('intakeWarrantyParentId')?.value || '', 10) || null
  };
}

// تفضية حقول الجهاز بس — العميل والعربون والفني بيفضلوا زي ما هم
function clearIntakeDeviceFields() {
  const ids = ['deviceName', 'imeiOrSerial', 'issueDescription', 'devicePasscode', 'intakeExpectedCost', 'intakeWarrantyDays', 'intakeEstimatedCost', 'intakeNotes', 'accessoryInput'];
  ids.forEach(id => { const el = document.getElementById(id); if (el) el.value = ''; });
  resetIntakeWarranty();   // 🛡️ الجهاز الجاي مش هو اللي في الضمان
  // 📎 صور الجهاز اللي اتحفظ — الجهاز الجديد يبدأ من غير صور
  intakeAttachments = [];
  renderIntakePhotos();
  const patternHidden = document.getElementById('devicePasscodePattern');
  if (patternHidden) patternHidden.value = '';
  if (typeof window.clearPattern === 'function') { try { window.clearPattern(); } catch (e) { /* الكانفاس ممكن ميكونش متهيأ */ } }

  // ⚠️ دول كانوا فاضلين من الجهاز اللي قبله:
  //    - القالب: وصفه بيتمسح من خانة المشكلة بس الشيب بيفضل متعلّم،
  //      فالمستخدم فاكر إن القالب لسه مطبّق على الجهاز الجديد
  //    - الشركة ونوع الجهاز: أخطر — الجهاز التاني كان بياخد ماركة
  //      الجهاز الأول من غير ما حد ياخد باله
  document.querySelectorAll('.quick-template-btn.active').forEach(b => b.classList.remove('active'));
  const brandSelect = document.getElementById('intakeBrandSelect');
  const brandCustom = document.getElementById('intakeBrandCustom');
  if (brandSelect) brandSelect.value = '';
  if (brandCustom) { brandCustom.value = ''; brandCustom.style.display = 'none'; }
  const catSelect = document.getElementById('deviceCategory');
  if (catSelect) catSelect.value = defaultRepairCategory();

  accessories = [];
  renderAccessoriesList();
  document.querySelectorAll('.accessory-quick-check').forEach(cb => cb.checked = false);
  document.getElementById('deviceName')?.focus();
}

function renderIntakeBatchBar() {
  const bar = document.getElementById('intakeBatchBar');
  const list = document.getElementById('intakeBatchList');
  if (!bar || !list) return;

  if (intakeBatchDevices.length === 0) {
    bar.style.display = 'none';
    list.innerHTML = '';
    return;
  }

  bar.style.display = 'block';
  list.innerHTML = intakeBatchDevices.map((d, i) => `
    <span style="display:inline-flex;align-items:center;gap:6px;padding:5px 10px;background:var(--card);border:1px solid var(--border);border-radius:8px;font-size:12px;">
      <b>${i + 1}.</b> ${d.warranty_parent_id ? '<span title="استلام في الضمان">🛡️</span>' : ''}${window.escapeHtml ? window.escapeHtml([d.device_brand, d.device_model].filter(Boolean).join(' ')) : d.device_model}
      <span style="color:var(--text-secondary);">— ${window.escapeHtml ? window.escapeHtml((d.issue_description || '').slice(0, 25)) : ''}</span>
      <button type="button" onclick="removeIntakeBatchDevice(${i})" style="border:none;background:transparent;color:var(--danger,#ef4444);cursor:pointer;font-weight:900;font-size:13px;">✕</button>
    </span>`).join('');
}

window.removeIntakeBatchDevice = function(index) {
  intakeBatchDevices.splice(index, 1);
  renderIntakeBatchBar();
};

// زر «➕ حفظ وإضافة جهاز تاني»
window.saveIntakeDeviceAndAddAnother = function() {
  const device = collectIntakeDeviceData();
  if (!device) return;
  intakeBatchDevices.push(device);
  renderIntakeBatchBar();
  clearIntakeDeviceFields();
  showToast(`✅ اتحفظ الجهاز ${intakeBatchDevices.length} — ادخل بيانات الجهاز اللي بعده`, 'success', 2500);
};

async function submitIntakeForm(e) {
  e.preventDefault();

  // 👨‍👩‍👧 فيه أجهزة محفوظة في الدفعة → مسار الاستلام الجماعي
  if (intakeBatchDevices.length > 0) {
    return submitIntakeBatch();
  }

  const submitBtn = document.getElementById('btnSubmitIntake');
  if (submitBtn) submitBtn.disabled = true;

  try {
    // Gather form data
    const depositAmountVal = document.getElementById('intakeDepositAmount')?.value;
    const depositAmount = depositAmountVal ? parseFloat(depositAmountVal) : 0;

    const techSelect = document.getElementById('intakeTechnicianSelect');
    const assignedTechName = techSelect?.value?.trim() || null;

    // Collect accessories from both checkboxes and manual list
    const quickAccessories = collectQuickAccessories();
    const allAccessories = [...new Set([...accessories, ...quickAccessories])]; // Remove duplicates

    // حقل الجهاز الجديد → يروح لـ device_model
    const deviceNameVal = document.getElementById('deviceName')?.value?.trim() || null;
    // التكلفة الإجمالية
    const estimatedCostVal = document.getElementById('intakeEstimatedCost')?.value;
    const packagePrice = estimatedCostVal ? parseFloat(estimatedCostVal) : null;
    // 🧾 التكلفة المتوقعة — للإيصال فقط، لا تدخل أي حساب مالي
    const expectedCostVal = document.getElementById('intakeExpectedCost')?.value;
    const expectedCost = expectedCostVal ? parseFloat(expectedCostVal) : null;

    // ✅ Client ID: من الاختيار من القائمة أو من حفظ عميل جديد
    const selectedClientId = document.getElementById('selectedClientId')?.value;
    const saveAsNewClient = document.getElementById('saveAsNewClient')?.checked;
    const customerName = document.getElementById('customerName')?.value?.trim();
    const customerPhone = document.getElementById('customerPhone')?.value?.trim() || null;

    let clientId = selectedClientId ? parseInt(selectedClientId) : null;

    // لو العميل مش موجود والمستخدم اختار حفظه كعميل جديد
    if (!clientId && saveAsNewClient && customerName) {
      try {
        const newClient = await apiRequest('elos-db://clients-add', {
          method: 'POST',
          body: JSON.stringify({
            name: customerName,
            phone: customerPhone,
            client_type: 'repair'
          })
        });
        if (newClient.ok && newClient.id) {
          clientId = newClient.id;
          Logger.log('✅ New client created:', clientId);
        }
      } catch (clientError) {
        Logger.warn('⚠️ Could not create new client:', clientError.message);
        // نستمر بدون client_id - مش هنوقف الاستلام
      }
    }

    const formData = {
      customer_name: customerName,
      customer_phone: customerPhone,
      client_id: clientId || null,
      device_category: document.getElementById('deviceCategory')?.value || defaultRepairCategory(),
      device_brand: getIntakeBrandValue() || document.getElementById('deviceBrand')?.value?.trim() || null,
      device_model: deviceNameVal || document.getElementById('deviceModel')?.value?.trim() || null,
      imei_or_serial: document.getElementById('imeiOrSerial')?.value?.trim() || null,
      issue_description: document.getElementById('issueDescription')?.value?.trim(),
      accessories_received: allAccessories.length > 0 ? allAccessories : null,
      device_passcode: document.getElementById('devicePasscodePattern')?.value || document.getElementById('devicePasscode')?.value?.trim() || null,
      notes: document.getElementById('intakeNotes')?.value?.trim() || null,
      assigned_tech_name: assignedTechName,
      received_by: document.getElementById('intakeReceiverName')?.value?.trim() || null,
      package_price: packagePrice,
      // 🧾 توقيت تسجيل التذكرة في كشف الحساب: متعلّم = من الآن (0)، غير متعلّم = بعد التسليم (1)
      //    الافتراضي مؤجّل؛ يهم فقط لو فيه عميل مسجّل (الباك بيتجاهله من غير عميل)
      ledger_defer: document.getElementById('intakeLedgerNow')?.checked ? 0 : 1,
      // 🧾 التكلفة المتوقعة — للإيصال فقط
      expected_cost: expectedCost,
      // 🛡️ مدة الضمان من الاستلام — فاضي = لسه ماتحددش (null)
      warranty_days: readIntakeWarrantyDays(),
      // 🛡️ استلام في الضمان → ربط بالتذكرة الأصلية
      warranty_parent_id: parseInt(document.getElementById('intakeWarrantyParentId')?.value || '', 10) || null,
      // 📎 صور التذكرة (جهاز/بطاقة) — مضغوطة data URLs
      attachments: intakeAttachments.length ? intakeAttachments : null,
      deposit_amount: depositAmount > 0 ? depositAmount : null,
      deposit_wallet_id: (() => {
        if (depositAmount <= 0) return null;
        const walletType = document.getElementById('intakeDepositWallet')?.value || 'cash';
        const walletSelect = document.getElementById('intakeDepositWalletSelect');

        if (walletType === 'cash') {
          const defaultCashWallet = paymentWallets.find(w => w.type === 'cash' && w.is_default);
          return defaultCashWallet ? defaultCashWallet.id : null;
        } else if (walletSelect && walletSelect.value) {
          return parseInt(walletSelect.value);
        } else {
          const defaultWallet = paymentWallets.find(w => w.type === walletType && w.is_default);
          return defaultWallet ? defaultWallet.id : null;
        }
      })()
    };

    // Validate required fields
    if (!formData.customer_name) {
      if (typeof showToast === 'function') showToast('يرجى إدخال اسم العميل', 'error');
      document.getElementById('customerName')?.focus();
      return;
    }

    if (!deviceNameVal) {
      if (typeof showToast === 'function') showToast('يرجى إدخال اسم الجهاز', 'error');
      document.getElementById('deviceName')?.focus();
      return;
    }

    if (!formData.issue_description) {
      if (typeof showToast === 'function') showToast('يرجى وصف المشكلة', 'error');
      document.getElementById('issueDescription')?.focus();
      return;
    }

    const brandErr = validateIntakeDeviceIdentity(deviceNameVal);
    if (brandErr) {
      if (typeof showToast === 'function') showToast(brandErr, 'error');
      document.getElementById('intakeBrandSelect')?.focus();
      return;
    }

    Logger.log('📋 Submitting intake form:', formData);

    // Submit to API
    const result = await apiRequest('elos-db://repairs', {
      method: 'POST',
      body: JSON.stringify(formData)
    });

    Logger.log('✅ Ticket created:', result);

    // ✅ FIX: دمج بيانات الفورم مع نتيجة الـ API عشان الطباعة تشتغل
    // الـ API بيرجع { ok, id, ticket_no, barcode } بس - مش فيه بيانات العميل/الجهاز
    const fullTicketData = {
      ...result,
      customer_name: formData.customer_name,
      customer_phone: formData.customer_phone,
      device_category: formData.device_category,
      device_brand: formData.device_brand,
      device_model: formData.device_model,
      imei_or_serial: formData.imei_or_serial,
      issue_description: formData.issue_description,
      accessories_received: formData.accessories_received,
      deposit_amount: formData.deposit_amount || 0,
      assigned_tech_name: formData.assigned_tech_name,
      received_by: formData.received_by,
      device_passcode: formData.device_passcode,
      package_price: formData.package_price,
      expected_cost: formData.expected_cost,
      warranty_days: formData.warranty_days,
      notes: formData.notes,
      created_at: new Date().toISOString()
    };

    // 📝 حفظ القيم في هيستوري اقتراحات الاستلام
    rememberRepairIntakeValues(formData);

    // Show success message
    if (typeof showToast === 'function') {
      const depositMsg = depositAmount > 0 ? ` (عربون: ${window.fmt(depositAmount, 2)})` : '';
      showToast(`تم تسجيل الاستلام بنجاح${depositMsg}`, 'success');
    }

    // Play success sound if available
    if (typeof playSound === 'function') {
      playSound('success');
    }

    // Close modal
    closeIntakeModal();

    // ✅ FIX: إضافة التذكرة الجديدة محلياً فوراً لضمان ظهورها حتى لو الـ GET رجع data قديمة
    const optimisticTicket = {
      id: fullTicketData.id,
      ticket_no: fullTicketData.ticket_no,
      barcode: fullTicketData.barcode,
      customer_name: fullTicketData.customer_name,
      customer_phone: fullTicketData.customer_phone,
      device_category: fullTicketData.device_category,
      device_brand: fullTicketData.device_brand,
      device_model: fullTicketData.device_model,
      imei_or_serial: fullTicketData.imei_or_serial,
      issue_description: fullTicketData.issue_description,
      accessories_received: fullTicketData.accessories_received,
      device_passcode: fullTicketData.device_passcode,
      package_price: fullTicketData.package_price,
      assigned_tech_name: fullTicketData.assigned_tech_name,
      status: 'received',
      created_at: fullTicketData.created_at,
      total_paid: fullTicketData.deposit_amount || 0,
      is_adjustment: 0
    };

    // Reload tickets from server
    await loadTickets();

    // ✅ FIX: لو التذكرة الجديدة مش موجودة في النتيجة، نضيفها يدوياً
    const ticketExists = allTickets.some(t => t.id === optimisticTicket.id || t.ticket_no === optimisticTicket.ticket_no);
    if (!ticketExists) {
      Logger.warn('⚠️ New ticket not found in API response, adding optimistically:', optimisticTicket.ticket_no);
      allTickets.unshift(optimisticTicket);
      tickets = allTickets.slice();
      applyRepairsQuickSearch(true);
    }

    // Show print prompt modal with full data
    showPrintPromptModal(fullTicketData);

  } catch (error) {
    Logger.error('Failed to submit intake form:', error);
    if (typeof showToast === 'function') {
      showToast(error.message || 'فشل في تسجيل الاستلام', 'error');
    }
  } finally {
    if (submitBtn) submitBtn.disabled = false;
  }
}

// 👨‍👩‍👧 تسجيل الاستلام الجماعي — بيتنده من submitIntakeForm لما يكون فيه
//    أجهزة محفوظة في الدفعة
async function submitIntakeBatch() {
  const submitBtn = document.getElementById('btnSubmitIntake');
  if (submitBtn) submitBtn.disabled = true;

  try {
    // لو حقول الجهاز الحالية متملية — نضيفها للدفعة تلقائياً (silent: لو
    // فاضية خالص يبقى المستخدم ضاف كل حاجة بالزر — عادي)
    const currentDevice = collectIntakeDeviceData({ silent: true });
    if (currentDevice) {
      intakeBatchDevices.push(currentDevice);
      renderIntakeBatchBar();
      // ⚠️ تفضية الحقول فوراً بعد الإضافة — لو نداء التسجيل فشل (شبكة) والمستخدم
      //    داس تاني، من غير التفضية كان الجهاز هيتلقط تاني ويتضاف مرتين
      clearIntakeDeviceFields();
    } else if (document.getElementById('deviceName')?.value?.trim() || document.getElementById('issueDescription')?.value?.trim()) {
      // متملية جزئياً — نوقف عشان المستخدم يكمل أو يفضّي
      const stillValid = collectIntakeDeviceData(); // بيعرض التوست المناسب
      if (!stillValid) return;
    }

    if (intakeBatchDevices.length === 0) {
      showToast('مفيش أجهزة في الدفعة', 'error');
      return;
    }

    // البيانات المشتركة (نفس قراءة المسار الفردي)
    const customerName = document.getElementById('customerName')?.value?.trim();
    const customerPhone = document.getElementById('customerPhone')?.value?.trim() || null;
    if (!customerName) {
      showToast('يرجى إدخال اسم العميل', 'error');
      document.getElementById('customerName')?.focus();
      return;
    }

    const selectedClientIdVal = document.getElementById('selectedClientId')?.value;
    const saveAsNewClient = document.getElementById('saveAsNewClient')?.checked;
    let clientId = selectedClientIdVal ? parseInt(selectedClientIdVal) : null;
    if (!clientId && saveAsNewClient && customerName) {
      try {
        const newClient = await apiRequest('elos-db://clients-add', {
          method: 'POST',
          body: JSON.stringify({ name: customerName, phone: customerPhone, client_type: 'repair' })
        });
        if (newClient.ok && newClient.id) clientId = newClient.id;
      } catch (clientError) {
        Logger.warn('⚠️ Could not create new client:', clientError.message);
      }
    }

    const depositAmountVal = document.getElementById('intakeDepositAmount')?.value;
    const depositAmount = depositAmountVal ? parseFloat(depositAmountVal) : 0;

    const payload = {
      customer_name: customerName,
      customer_phone: customerPhone,
      client_id: clientId || null,
      ledger_defer: document.getElementById('intakeLedgerNow')?.checked ? 0 : 1,
      deposit_amount: depositAmount > 0 ? depositAmount : null,
      deposit_wallet_id: (() => {
        if (depositAmount <= 0) return null;
        const walletType = document.getElementById('intakeDepositWallet')?.value || 'cash';
        const walletSelect = document.getElementById('intakeDepositWalletSelect');
        if (walletType === 'cash') {
          const defaultCashWallet = paymentWallets.find(w => w.type === 'cash' && w.is_default);
          return defaultCashWallet ? defaultCashWallet.id : null;
        } else if (walletSelect && walletSelect.value) {
          return parseInt(walletSelect.value);
        }
        const defaultWallet = paymentWallets.find(w => w.type === walletType && w.is_default);
        return defaultWallet ? defaultWallet.id : null;
      })(),
      devices: intakeBatchDevices
    };

    // جهاز واحد بس في الدفعة؟ المسار الفردي العادي بنفس الشكل
    if (payload.devices.length === 1) {
      const d = payload.devices[0];
      const singlePayload = { ...payload, ...d };
      delete singlePayload.devices;
      const result = await apiRequest('elos-db://repairs', { method: 'POST', body: JSON.stringify(singlePayload) });
      showToast('تم تسجيل الاستلام بنجاح', 'success');
      if (typeof playSound === 'function') playSound('success');
      rememberRepairIntakeValues(d);
      intakeBatchDevices = [];
      renderIntakeBatchBar();
      closeIntakeModal();
      await loadTickets();
      showPrintPromptModal({ ...result, ...singlePayload, deposit_amount: depositAmount, created_at: new Date().toISOString() });
      return;
    }

    Logger.log('📋 Submitting intake batch:', payload.devices.length, 'devices');
    const result = await apiRequest('elos-db://repairs-batch', {
      method: 'POST',
      body: JSON.stringify(payload)
    });

    showToast(`✅ اتسجلت ${result.tickets.length} تذاكر ضمن مجموعة ${result.group_no}${depositAmount > 0 ? ` (عربون: ${window.fmt(depositAmount, 2)})` : ''}`, 'success', 4500);
    if (typeof playSound === 'function') playSound('success');

    // بيانات الطباعة الجماعية قبل ما نفضّي الحالة
    const batchPrintData = {
      group_no: result.group_no,
      customer_name: customerName,
      customer_phone: customerPhone,
      deposit_amount: depositAmount,
      tickets: result.tickets,
      devices: intakeBatchDevices.map((d, i) => ({ ...d, ticket_no: result.tickets[i]?.ticket_no, barcode: result.tickets[i]?.barcode, public_token: result.tickets[i]?.public_token }))
    };

    // 📝 حفظ قيم كل الأجهزة في هيستوري اقتراحات الاستلام
    batchPrintData.devices.forEach(d => rememberRepairIntakeValues(d));

    intakeBatchDevices = [];
    renderIntakeBatchBar();
    closeIntakeModal();
    await loadTickets();

    showBatchPrintPromptModal(batchPrintData);
  } catch (error) {
    Logger.error('Failed to submit intake batch:', error);
    showToast(error.message || 'فشل تسجيل الاستلام الجماعي', 'error');
  } finally {
    if (submitBtn) submitBtn.disabled = false;
  }
}

// مودال الطباعة بعد الاستلام الجماعي: إيصال المجموعة / ليبل لكل جهاز / الاتنين
function showBatchPrintPromptModal(batch) {
  const overlay = document.createElement('div');
  overlay.className = 'print-prompt-modal-overlay show';
  overlay.innerHTML = `
    <div class="print-prompt-modal-content">
      <div class="print-prompt-header">
        <span class="print-prompt-icon">✅</span>
        <h3>اتسجلت ${batch.tickets.length} تذاكر!</h3>
        <p class="print-prompt-ticket-no">مجموعة: ${batch.group_no}</p>
      </div>
      <div class="print-prompt-body">
        <p>هل تريد طباعة المستندات؟</p>
        <div class="print-prompt-buttons">
          <button type="button" class="btn btn-primary" data-act="receipt">🧾 إيصال المجموعة (الكل في ورقة)</button>
          <button type="button" class="btn btn-primary" data-act="labels">🏷️ ليبل لكل جهاز (${batch.tickets.length})</button>
          <button type="button" class="btn btn-secondary" data-act="both">🖨️ الاثنين</button>
        </div>
      </div>
      <div class="print-prompt-footer">
        <button type="button" class="btn btn-ghost" data-act="skip">تخطي</button>
      </div>
    </div>`;

  const printBatchReceipt = async () => {
    const now = new Date();
    // 🔗 QR متابعة لكل جهاز (لو الميزة مفعّلة) — بالتوازي
    const trackUrls = batch.devices.map(d => repairTrackUrl(d));
    const qrSvgs = await Promise.all(trackUrls.map(u => u ? fetchQrSvg(u, 90) : ''));
    const html = buildIntakeReceiptHTML({
      groupNo: batch.group_no,
      scanCode: getRepairScanCode({ ticket_no: batch.group_no }),
      customerName: batch.customer_name,
      customerPhone: batch.customer_phone,
      dateStr: now.toLocaleDateString('ar-EG-u-nu-latn'),
      timeStr: now.toLocaleTimeString('ar-EG-u-nu-latn', { hour: '2-digit', minute: '2-digit' }),
      deposit: batch.deposit_amount || 0,
      receivedBy: (batch.devices[0]?.received_by || '').trim()
        || (window.currentUser && (window.currentUser.display_name || window.currentUser.name || window.currentUser.username)) || '',
      devices: batch.devices.map((d, i) => ({
        ticketNo: d.ticket_no,
        trackUrl: trackUrls[i], qrSvg: qrSvgs[i],
        deviceCategory: translateDeviceCategory(d.device_category),
        deviceInfo: [d.device_brand, d.device_model].filter(Boolean).join(' '),
        imei: d.imei_or_serial || '-',
        techName: d.assigned_tech_name || '',
        issueDescription: d.issue_description || '',
        accessories: Array.isArray(d.accessories_received) ? d.accessories_received.join('، ') : '',
        expectedCost: d.expected_cost || 0,
        warrantyDays: intakeReceiptWarrantyDays(d)
      }))
    });
    printReceiptHTML(html, '🖨️ تم طباعة إيصال المجموعة');
  };

  const printBatchLabels = () => {
    batch.devices.forEach((d, i) => {
      setTimeout(() => {
        printDeviceLabel({
          ticket_no: d.ticket_no,
          barcode: d.barcode,
          customer_name: batch.customer_name,
          customer_phone: batch.customer_phone,
          device_brand: d.device_brand,
          device_model: d.device_model,
          device_category: d.device_category,
          issue_description: d.issue_description
        });
      }, i * 900); // مهلة بين الليبلات عشان الطابعة الحرارية تلحق
    });
  };

  overlay.addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-act]');
    if (!btn && e.target !== overlay) return;
    const act = btn ? btn.dataset.act : 'skip';
    if (act === 'receipt') printBatchReceipt();
    else if (act === 'labels') printBatchLabels();
    else if (act === 'both') { printBatchLabels(); setTimeout(printBatchReceipt, batch.devices.length * 900 + 300); }
    overlay.remove();
  });

  document.body.appendChild(overlay);
}

// ═══════════════════════════════════════════════════════════════
// ⚡ QUICK TEMPLATES - قوالب الأعطال الشائعة
//   ✅ قابلة للتخصيص لكل محل: بتتخزن JSON في settings تحت مفتاح
//   repair_quick_templates، ولو مفيش قالب محفوظ بيظهر الافتراضي.
// ═══════════════════════════════════════════════════════════════
const DEFAULT_QUICK_TEMPLATES = [
  { label: 'شاشة مكسورة',   icon: 'smartphone', description: 'الشاشة مكسورة وتحتاج تغيير - يرجى فحص الإطار والتاتش' },
  { label: 'تغيير بطارية',  icon: 'battery',    description: 'البطارية ضعيفة وتنفد بسرعة - العميل يطلب تغيير البطارية' },
  { label: 'لا يشحن',       icon: 'plug',       description: 'الجهاز لا يشحن - يرجى فحص مدخل الشحن والشاحن والبطارية' },
  { label: 'سقط في الماء',  icon: 'droplets',   description: 'الجهاز سقط في الماء - يحتاج تنظيف وفحص شامل للأجزاء الداخلية' },
  { label: 'مشكلة سوفتوير', icon: 'settings',   description: 'مشكلة في السوفتوير - الجهاز بطيء / يعلق / يعيد التشغيل تلقائياً' },
  { label: 'سماعة / مايك',  icon: 'volume-2',   description: 'مشكلة في السماعة أو المايك - الصوت غير واضح / لا يسمع الطرف الآخر' },
  { label: 'مشكلة كاميرا',  icon: 'camera',     description: 'مشكلة في الكاميرا - الصورة غير واضحة / الكاميرا لا تعمل' },
  { label: 'أزرار لا تعمل', icon: 'circle-dot', description: 'الأزرار لا تعمل - زر الباور / زر الصوت / زر الهوم' }
];

// 🧵 الافتراضي حسب نشاط المحل — الموبايل: DEFAULT_QUICK_TEMPLATES زي ما هي
function industryDefaultQuickTemplates() {
  const t = window.ELOS_INDUSTRY && ELOS_INDUSTRY.profile().repairQuickTemplates;
  return Array.isArray(t) && t.length ? t : DEFAULT_QUICK_TEMPLATES;
}

let quickTemplatesList = [...industryDefaultQuickTemplates()];

async function loadQuickTemplates() {
  try {
    const res = await apiRequest('elos-db://settings?key=repair_quick_templates');
    const raw = res && res.repair_quick_templates;
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed) && parsed.length) {
        quickTemplatesList = parsed
          .filter(t => t && (t.label || '').trim())
          .map(t => ({
            label: String(t.label).trim(),
            icon: t.icon || 'wrench',
            description: String(t.description || t.issue_description || '').trim()
          }));
        if (!quickTemplatesList.length) quickTemplatesList = [...industryDefaultQuickTemplates()];
      }
    }
  } catch (e) { /* 404 = مفيش قالب مخصص → الافتراضي */ }
  renderQuickTemplates();
}

function renderQuickTemplates() {
  const grid = document.getElementById('quickTemplatesGrid');
  if (!grid) return;
  grid.innerHTML = quickTemplatesList.map((t, i) => `
    <button type="button" class="quick-template-btn" onclick="applyQuickTemplate(${i}, this)"
            style="padding: 8px 14px; background: var(--card); border: 1px solid var(--border); border-radius: 8px; cursor: pointer; font-size: 12px; color: var(--text-primary); transition: all 0.2s; display: flex; align-items: center; gap: 6px;">
      <span><i data-lucide="${window.escapeHtml(t.icon || 'wrench')}" style="width:16px;height:16px;"></i></span> ${window.escapeHtml(t.label)}
    </button>
  `).join('');
  window.refreshLucideIcons?.();
}

function applyQuickTemplate(templateIndex, btnEl) {
  const template = quickTemplatesList[templateIndex];
  if (!template) return;

  // Apply template values
  const issueTextarea = document.getElementById('issueDescription');

  if (issueTextarea && template.description) {
    issueTextarea.value = template.description;
  }

  // Highlight the selected template button
  document.querySelectorAll('.quick-template-btn').forEach(btn => {
    btn.classList.remove('active');
  });
  // العنصر بيتمرر صراحة بدل الاعتماد على window.event الضمنية
  const activeBtn = btnEl || document.querySelectorAll('.quick-template-btn')[templateIndex];
  activeBtn?.classList.add('active');

  // Show success feedback
  if (typeof showToast === 'function') {
    showToast(`✓ تم تطبيق قالب "${template.label}"`, 'success', 2000);
  }

  // Focus on customer name if empty
  const customerName = document.getElementById('customerName');
  if (customerName && !customerName.value.trim()) {
    customerName.focus();
  }
}
window.applyQuickTemplate = applyQuickTemplate;

// ✏️ محرر قوالب الأعطال الشائعة — كل محل يظبط قايمته بنفسه (بتتحفظ في settings)
window.openQuickTemplatesEditor = function() {
  document.getElementById('qtEditorOverlay')?.remove();
  const overlay = document.createElement('div');
  overlay.id = 'qtEditorOverlay';
  overlay.style.cssText = 'position:fixed;inset:0;z-index:100000;background:rgba(0,0,0,0.6);display:flex;align-items:center;justify-content:center;backdrop-filter:blur(4px);';
  document.body.appendChild(overlay);

  // نسخة شغل — مش بتتحفظ غير لما يدوس حفظ
  let working = quickTemplatesList.map(t => ({ ...t }));

  const inputStyle = 'padding:8px 10px;border-radius:8px;border:1px solid var(--border,#334155);background:var(--bg-secondary,#151921);color:var(--text-primary,#f1f5f9);font-size:12.5px;font-family:inherit;outline:none;';

  function render() {
    overlay.innerHTML = `
      <div style="background:var(--card,#1e293b);border:1px solid var(--border,#334155);border-radius:16px;max-width:640px;width:94%;max-height:86vh;display:flex;flex-direction:column;box-shadow:0 20px 60px rgba(0,0,0,0.5);">
        <div style="padding:18px 24px 10px;text-align:center;">
          <div style="font-size:32px;margin-bottom:4px;">⚡</div>
          <h3 style="font-size:16px;font-weight:700;color:var(--text-primary,#f1f5f9);margin:0 0 4px;">تعديل قوالب الأعطال الشائعة</h3>
          <div style="font-size:12px;color:var(--text-secondary,#94a3b8);">الاسم بيظهر على الزر، والوصف بيتكتب تلقائياً في خانة العطل</div>
        </div>
        <div id="qtRows" style="padding:8px 24px;overflow-y:auto;flex:1;display:grid;gap:8px;">
          ${working.map((t, i) => `
            <div style="display:flex;gap:8px;align-items:center;">
              <input type="text" data-qt-label="${i}" value="${window.escapeHtml(t.label)}" placeholder="اسم العطل" style="${inputStyle}width:150px;flex-shrink:0;">
              <input type="text" data-qt-desc="${i}" value="${window.escapeHtml(t.description || '')}" placeholder="الوصف اللي هيتكتب في خانة العطل" style="${inputStyle}flex:1;">
              <button type="button" data-qt-del="${i}" title="حذف" style="border:none;background:transparent;color:var(--danger,#ef4444);cursor:pointer;font-size:16px;padding:0 4px;flex-shrink:0;">✕</button>
            </div>
          `).join('') || '<div style="text-align:center;color:var(--text-secondary,#94a3b8);font-size:13px;padding:12px;">مفيش قوالب — ضيف أول عطل</div>'}
        </div>
        <div style="padding:10px 24px 0;">
          <button type="button" id="qtAdd" style="width:100%;padding:9px;border-radius:8px;border:1px dashed var(--border,#334155);background:transparent;color:var(--text-secondary,#94a3b8);font-size:13px;cursor:pointer;font-family:inherit;">➕ إضافة عطل جديد</button>
        </div>
        <div style="padding:14px 24px 18px;display:flex;gap:8px;">
          <button type="button" id="qtReset" title="الرجوع للقائمة الافتراضية" style="padding:11px 14px;border-radius:10px;border:1px solid var(--border,#334155);background:var(--bg-secondary,#151921);color:var(--text-secondary,#94a3b8);font-size:12.5px;cursor:pointer;font-family:inherit;">↺ الافتراضي</button>
          <button type="button" id="qtCancel" style="flex:1;padding:11px;border-radius:10px;border:1px solid var(--border,#334155);background:var(--bg-secondary,#151921);color:var(--text-primary,#f1f5f9);font-size:13.5px;font-weight:600;cursor:pointer;font-family:inherit;">إلغاء</button>
          <button type="button" id="qtSave" style="flex:1;padding:11px;border-radius:10px;border:none;background:linear-gradient(135deg,#10b981,#059669);color:#fff;font-size:13.5px;font-weight:700;cursor:pointer;font-family:inherit;">💾 حفظ القوالب</button>
        </div>
      </div>
    `;

    // قراءة القيم الحالية من الحقول قبل أي إعادة رسم (عشان التعديلات متضيعش)
    const syncWorking = () => {
      overlay.querySelectorAll('[data-qt-label]').forEach(inp => {
        const i = parseInt(inp.getAttribute('data-qt-label'));
        if (working[i]) working[i].label = inp.value;
      });
      overlay.querySelectorAll('[data-qt-desc]').forEach(inp => {
        const i = parseInt(inp.getAttribute('data-qt-desc'));
        if (working[i]) working[i].description = inp.value;
      });
    };

    overlay.querySelectorAll('[data-qt-del]').forEach(btn => {
      btn.onclick = () => {
        syncWorking();
        working.splice(parseInt(btn.getAttribute('data-qt-del')), 1);
        render();
      };
    });

    overlay.querySelector('#qtAdd').onclick = () => {
      syncWorking();
      working.push({ label: '', icon: 'wrench', description: '' });
      render();
      const labels = overlay.querySelectorAll('[data-qt-label]');
      labels[labels.length - 1]?.focus();
    };

    overlay.querySelector('#qtReset').onclick = () => {
      working = industryDefaultQuickTemplates().map(t => ({ ...t }));
      render();
    };

    overlay.querySelector('#qtCancel').onclick = () => overlay.remove();

    overlay.querySelector('#qtSave').onclick = async () => {
      syncWorking();
      const cleaned = working
        .map(t => ({ label: (t.label || '').trim(), icon: t.icon || 'wrench', description: (t.description || '').trim() }))
        .filter(t => t.label);
      if (!cleaned.length) {
        return showToast('ضيف عطل واحد على الأقل (أو استخدم "الافتراضي")', 'error');
      }
      try {
        await apiRequest('elos-db://settings', {
          method: 'POST',
          body: JSON.stringify({ repair_quick_templates: JSON.stringify(cleaned) })
        });
        quickTemplatesList = cleaned;
        renderQuickTemplates();
        overlay.remove();
        showToast('✅ تم حفظ قوالب الأعطال — هتظهر لكل مستخدمي المحل', 'success');
      } catch (e) {
        Logger.error('Failed to save quick templates:', e);
        showToast(e.message || 'فشل حفظ القوالب', 'error');
      }
    };
  }

  overlay.addEventListener('click', e => { if (e.target === overlay) overlay.remove(); });
  render();
};

// تحميل قوالب المحل عند فتح الصفحة
if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', () => loadQuickTemplates());
} else {
  loadQuickTemplates();
}

// ═══════════════════════════════════════════════════════════════
// ➕ TOGGLE EXTRA DETAILS - إظهار/إخفاء التفاصيل الإضافية
// ═══════════════════════════════════════════════════════════════
// ═══════════════════════════════════════
// 🏭 Brand select handler (intake modal)
// ═══════════════════════════════════════
function handleIntakeBrandSelect() {
  const select = document.getElementById('intakeBrandSelect');
  const customInput = document.getElementById('intakeBrandCustom');
  if (!select || !customInput) return;

  if (select.value === '__other__') {
    customInput.style.display = 'block';
    customInput.focus();
  } else {
    customInput.style.display = 'none';
    customInput.value = '';
    // Sync with extra details brand field
    const extraBrand = document.getElementById('deviceBrand');
    if (extraBrand) extraBrand.value = select.value;
  }
}
window.handleIntakeBrandSelect = handleIntakeBrandSelect;

function getIntakeBrandValue() {
  const select = document.getElementById('intakeBrandSelect');
  if (!select) return null;
  if (select.value === '__other__') {
    return document.getElementById('intakeBrandCustom')?.value?.trim() || null;
  }
  return select.value || null;
}

// ═══════════════════════════════════════════════════════════════
// 🏷️ التذكرة لازم يتعرف منها الجهاز
//    خانة «الشركة» اختيارية والـ placeholder بيشجّع إن الماركة تتكتب
//    مع الموديل («مثال: iPhone 13 Pro») — وده تمام. اللي مش تمام إن
//    المستخدم يكتب «12» بس ويسيب الشركة فاضية، فالتذكرة والجدول
//    والواتساب كلهم بيقولوا «12».
//    بنمنع الحالة دي بس: مفيش شركة + الموديل مفيهوش ولا كلمة.
//    (نفس قاعدة deviceLabel — عشان الاتنين يفضلوا متسقين)
//    بترجّع رسالة الخطأ أو null لو تمام.
// ═══════════════════════════════════════════════════════════════
function validateIntakeDeviceIdentity(deviceNameVal) {
  const model = (deviceNameVal || '').trim();
  if (!model) return null;                          // تحقق «اسم الجهاز» بيمسكها
  if (getIntakeBrandValue()) return null;           // فيه شركة مختارة
  if (DEVICE_MODEL_HAS_WORD.test(model)) return null; // الماركة مكتوبة مع الموديل
  return `اختر «الشركة» أو اكتبها مع اسم الجهاز — «${model}» لوحده مش هيعرّف الجهاز في التذكرة والفاتورة`;
}

function toggleIntakeExtraDetails() {
  const content = document.getElementById('extraDetailsContent');
  const icon = document.getElementById('extraDetailsIcon');
  const text = document.getElementById('extraDetailsText');

  if (!content) return;

  const isHidden = content.style.display === 'none';

  if (isHidden) {
    content.style.display = 'block';
    if (icon) icon.innerHTML = '<i data-lucide="minus" style="width:16px;height:16px;"></i>';
    if (text) text.textContent = 'إخفاء التفاصيل الإضافية';
  } else {
    content.style.display = 'none';
    if (icon) icon.innerHTML = '<i data-lucide="plus" style="width:16px;height:16px;"></i>';
    if (text) text.textContent = (window.ELOS_INDUSTRY && !ELOS_INDUSTRY.has('passcode') ? 'تفاصيل إضافية (الملحقات، الصور...)' : 'تفاصيل إضافية (كلمة المرور، الملحقات...)');
  }
  window.refreshLucideIcons?.();
}
window.toggleIntakeExtraDetails = toggleIntakeExtraDetails;

// ═══════════════════════════════════════════════════════════════
// 💵 TOGGLE DEPOSIT PAYMENT METHOD - إظهار/إخفاء طريقة دفع العربون
// ═══════════════════════════════════════════════════════════════
function toggleDepositPaymentMethod() {
  const depositAmount = parseFloat(document.getElementById('intakeDepositAmount')?.value) || 0;
  const paymentRow = document.getElementById('intakeDepositPaymentRow');
  if (paymentRow) {
    paymentRow.style.display = depositAmount > 0 ? 'block' : 'none';
  }
}
window.toggleDepositPaymentMethod = toggleDepositPaymentMethod;

// ═══════════════════════════════════════════════════════════════
// ✅ QUICK ACCESSORIES - جمع الملحقات من الـ checkboxes
// ═══════════════════════════════════════════════════════════════
function collectQuickAccessories() {
  const quickAccessories = [];
  document.querySelectorAll('.accessory-quick-check:checked').forEach(cb => {
    if (cb.value && !accessories.includes(cb.value)) {
      quickAccessories.push(cb.value);
    }
  });
  return quickAccessories;
}

// ═══════════════════════════════════════════════════════════════
// 🏷️ ACCESSORIES LIST
// ═══════════════════════════════════════════════════════════════
function addAccessory() {
  const input = document.getElementById('accessoryInput');
  if (!input) return;

  const value = input.value.trim();
  if (!value) return;

  // Avoid duplicates
  if (!accessories.includes(value)) {
    accessories.push(value);
    renderAccessoriesList();
  }

  input.value = '';
  input.focus();
}

function removeAccessory(index) {
  accessories.splice(index, 1);
  renderAccessoriesList();
}

function renderAccessoriesList() {
  const container = document.getElementById('accessoriesList');
  const hiddenInput = document.getElementById('accessoriesReceived');

  if (!container) return;

  if (accessories.length === 0) {
    container.innerHTML = '';
  } else {
    container.innerHTML = accessories.map((acc, idx) => `
      <span class="accessory-tag">
        <span>${window.escapeHtml(acc)}</span>
        <span class="remove" onclick="removeAccessory(${idx})">✕</span>
      </span>
    `).join('');
  }

  // Update hidden input
  if (hiddenInput) {
    hiddenInput.value = accessories.join(', ');
  }
}

// ═══════════════════════════════════════════════════════════════
// 🔐 PASSCODE TOGGLE
// ═══════════════════════════════════════════════════════════════
function togglePasscodeVisibility() {
  const input = document.getElementById('devicePasscode');
  const btn = document.getElementById('togglePasscode');

  if (!input || !btn) return;

  if (input.type === 'password') {
    input.type = 'text';
    btn.innerHTML = '<span><i data-lucide="eye-off" style="width:16px;height:16px;"></i></span> إخفاء';
  } else {
    input.type = 'password';
    btn.innerHTML = '<span><i data-lucide="eye" style="width:16px;height:16px;"></i></span> إظهار';
  }
  window.refreshLucideIcons?.();
}

// ═══════════════════════════════════════════════════════════════
// 🔗 PATTERN LOCK GRID
// ═══════════════════════════════════════════════════════════════
let _patternSequence = [];
let _patternDrawing = false;
let _patternInitialized = false;

window.switchPasscodeType = function(type) {
  const pinDiv = document.getElementById('passcodeInputPin');
  const patternDiv = document.getElementById('passcodeInputPattern');
  const btnPin = document.getElementById('btnPasscodePin');
  const btnPattern = document.getElementById('btnPasscodePattern');
  if (!pinDiv || !patternDiv) return;

  if (type === 'pattern') {
    pinDiv.style.display = 'none';
    patternDiv.style.display = '';
    btnPin.classList.remove('active');
    btnPattern.classList.add('active');
    if (!_patternInitialized) initPatternCanvas();
  } else {
    pinDiv.style.display = 'flex';
    patternDiv.style.display = 'none';
    btnPin.classList.add('active');
    btnPattern.classList.remove('active');
  }
};

function initPatternCanvas() {
  const canvas = document.getElementById('patternCanvas');
  if (!canvas) return;
  _patternInitialized = true;
  const ctx = canvas.getContext('2d');
  const dotRadius = 12;
  const padding = 25;
  const spacing = (canvas.width - padding * 2) / 2;

  // Dot positions (1-9)
  const dots = [];
  for (let row = 0; row < 3; row++) {
    for (let col = 0; col < 3; col++) {
      dots.push({
        x: padding + col * spacing,
        y: padding + row * spacing,
        num: row * 3 + col + 1
      });
    }
  }

  function drawPattern() {
    ctx.clearRect(0, 0, canvas.width, canvas.height);

    // Draw lines
    if (_patternSequence.length > 1) {
      ctx.beginPath();
      ctx.strokeStyle = '#3b82f6';
      ctx.lineWidth = 3;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      for (let i = 0; i < _patternSequence.length; i++) {
        const dot = dots[_patternSequence[i] - 1];
        if (i === 0) ctx.moveTo(dot.x, dot.y);
        else ctx.lineTo(dot.x, dot.y);
      }
      ctx.stroke();
    }

    // Draw dots
    dots.forEach(dot => {
      const isSelected = _patternSequence.includes(dot.num);
      const idx = _patternSequence.indexOf(dot.num);

      // Outer circle
      ctx.beginPath();
      ctx.arc(dot.x, dot.y, dotRadius, 0, Math.PI * 2);
      ctx.fillStyle = isSelected ? '#3b82f6' : 'rgba(148,163,184,0.3)';
      ctx.fill();

      // Inner circle
      ctx.beginPath();
      ctx.arc(dot.x, dot.y, dotRadius - 4, 0, Math.PI * 2);
      ctx.fillStyle = isSelected ? '#fff' : 'rgba(148,163,184,0.5)';
      ctx.fill();

      // Number
      if (isSelected) {
        ctx.fillStyle = '#3b82f6';
        ctx.font = 'bold 9px Arial';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText((idx + 1).toString(), dot.x, dot.y);
      }
    });
  }

  function getDotAtPos(x, y) {
    for (const dot of dots) {
      const dist = Math.sqrt((x - dot.x) ** 2 + (y - dot.y) ** 2);
      if (dist <= dotRadius + 8) return dot;
    }
    return null;
  }

  function getCanvasPos(e) {
    const rect = canvas.getBoundingClientRect();
    const touch = e.touches ? e.touches[0] : e;
    return {
      x: (touch.clientX - rect.left) * (canvas.width / rect.width),
      y: (touch.clientY - rect.top) * (canvas.height / rect.height)
    };
  }

  function addDot(dot) {
    if (!_patternSequence.includes(dot.num)) {
      _patternSequence.push(dot.num);
      updatePatternDisplay();
      drawPattern();
    }
  }

  function startDraw(e) {
    e.preventDefault();
    _patternSequence = [];
    _patternDrawing = true;
    const pos = getCanvasPos(e);
    const dot = getDotAtPos(pos.x, pos.y);
    if (dot) addDot(dot);
  }

  function moveDraw(e) {
    if (!_patternDrawing) return;
    e.preventDefault();
    const pos = getCanvasPos(e);
    const dot = getDotAtPos(pos.x, pos.y);
    if (dot) addDot(dot);
  }

  function endDraw(e) {
    if (e) e.preventDefault();
    _patternDrawing = false;
  }

  canvas.addEventListener('mousedown', startDraw);
  canvas.addEventListener('mousemove', moveDraw);
  canvas.addEventListener('mouseup', endDraw);
  canvas.addEventListener('mouseleave', endDraw);
  canvas.addEventListener('touchstart', startDraw, { passive: false });
  canvas.addEventListener('touchmove', moveDraw, { passive: false });
  canvas.addEventListener('touchend', endDraw, { passive: false });

  drawPattern();
}

function updatePatternDisplay() {
  const display = document.getElementById('patternSequenceDisplay');
  const hidden = document.getElementById('devicePasscodePattern');
  const patternStr = _patternSequence.join(' → ');
  const patternVal = 'pattern:' + _patternSequence.join('-');
  if (display) display.textContent = patternStr || '-';
  if (hidden) hidden.value = _patternSequence.length > 0 ? patternVal : '';
}

function renderPatternMini(nums) {
  if (!nums || nums.length === 0) return '-';
  const size = 80;
  const pad = 12;
  const sp = (size - pad * 2) / 2;
  const dots = [];
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 3; c++) {
      dots.push({ x: pad + c * sp, y: pad + r * sp, n: r * 3 + c + 1 });
    }
  }
  let lines = '';
  for (let i = 1; i < nums.length; i++) {
    const a = dots[nums[i-1] - 1], b = dots[nums[i] - 1];
    lines += `<line x1="${a.x}" y1="${a.y}" x2="${b.x}" y2="${b.y}" stroke="#3b82f6" stroke-width="2" stroke-linecap="round"/>`;
  }
  let circles = '';
  dots.forEach(d => {
    const sel = nums.includes(d.n);
    circles += `<circle cx="${d.x}" cy="${d.y}" r="${sel ? 6 : 4}" fill="${sel ? '#3b82f6' : '#cbd5e1'}" />`;
    if (sel) {
      circles += `<circle cx="${d.x}" cy="${d.y}" r="3" fill="#fff" />`;
      const idx = nums.indexOf(d.n) + 1;
      circles += `<text x="${d.x}" y="${d.y + 1}" text-anchor="middle" dominant-baseline="middle" font-size="5" font-weight="700" fill="#3b82f6">${idx}</text>`;
    }
  });
  const seqText = nums.join(' → ');
  return `<div style="display:flex;align-items:center;gap:8px;">
    <svg width="${size}" height="${size}" viewBox="0 0 ${size} ${size}" style="border:1px solid var(--border);border-radius:8px;background:var(--bg-hover);">${lines}${circles}</svg>
    <span style="font-family:monospace;font-size:12px;font-weight:600;color:var(--primary);">${seqText}</span>
  </div>`;
}

window.clearPattern = function() {
  _patternSequence = [];
  updatePatternDisplay();
  const canvas = document.getElementById('patternCanvas');
  if (canvas && _patternInitialized) {
    const ctx = canvas.getContext('2d');
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    initPatternCanvas();
  }
};

// ═══════════════════════════════════════════════════════════════
// 📄 DETAILS MODAL
// ═══════════════════════════════════════════════════════════════
let currentTicket = null; // Store current ticket for status change
let currentTicketId = null; // Store current ticket ID

// ═══════════════════════════════════════════════════════════════
// 🔒 LOCK DETECTION (Phase 1)
// ═══════════════════════════════════════════════════════════════
function isTicketFinanciallyClosed(ticket) {
  // Check for explicit financial closure indicators
  if (ticket.is_financially_closed === 1 || ticket.is_financially_closed === true) {
    return true;
  }
  if (ticket.close_id !== null && ticket.close_id !== undefined) {
    return true;
  }
  if (ticket.day_closed === 1 || ticket.day_closed === true) {
    return true;
  }
  if (ticket.closed_at && ticket.closed_at.trim() !== '') {
    return true;
  }

  // الحالات النهائية:
  // - الملغية: مقفولة للجميع (مفيش معنى لتعديلها).
  // - المُسلَّمة: مقفولة للكاشير، لكن الأدمن يقدر يصحّح في مكانها طول ما الفترة (اليوم) لسه مفتوحة
  //   (الـ backend بيسمح بكده ومفيش تقرير مقفول يتأثر). بعد إقفال اليوم بترجع مقفولة للجميع
  //   عبر is_financially_closed بالأعلى، ووقتها بيتعمل تعديل (adjustment).
  const status = ticket.status || '';
  if (status === 'cancelled' || status === 'canceled') {
    return true;
  }
  if (status === 'delivered') {
    const role = window.currentUser?.role;
    const isAdmin = role === 'admin' || role === 'super_admin';
    return !isAdmin;
  }

  return false;
}

// ═══════════════════════════════════════════════════════════════
// 🔒 LOCKED BANNER (Phase 2)
// ═══════════════════════════════════════════════════════════════
function showLockedBanner(ticket) {
  const banner = document.getElementById('lockedBanner');
  if (!banner) return;

  // Fill banner fields
  const closeDateEl = document.getElementById('lockedCloseDate');
  const closeIdEl = document.getElementById('lockedCloseId');
  const closeByEl = document.getElementById('lockedCloseBy');
  const closeByContainer = document.getElementById('lockedCloseByContainer');
  const statusReasonEl = document.getElementById('lockedStatusReason');
  const adjustmentHint = document.getElementById('adjustmentHint');

  // Format date nicely
  const formatDate = (dateStr) => {
    if (!dateStr || dateStr === '-') return '-';
    try {
      const date = new Date(dateStr);
      return date.toLocaleDateString('ar-EG-u-nu-latn', {
        year: 'numeric',
        month: 'short',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit'
      });
    } catch (e) {
      return dateStr;
    }
  };

  if (closeDateEl) {
    const closeDate = ticket.closed_at || ticket.delivered_at || ticket.updated_at || '-';
    closeDateEl.textContent = formatDate(closeDate);
  }

  if (closeIdEl) {
    const closeId = ticket.close_id;
    closeIdEl.textContent = closeId ? `#${closeId}` : 'إقفال تلقائي';
  }

  if (closeByEl && closeByContainer) {
    if (ticket.closed_by) {
      closeByEl.textContent = ticket.closed_by;
      closeByContainer.style.display = 'flex';
    } else {
      closeByContainer.style.display = 'none';
    }
  }

  // Show status reason
  if (statusReasonEl) {
    const statusLabels = {
      'delivered': 'تم التسليم للعميل',
      'cancelled': 'تم إلغاء التذكرة',
      'canceled': 'تم إلغاء التذكرة'
    };
    const status = ticket.status || '';
    if (ticket.close_id) {
      statusReasonEl.textContent = 'إقفال وردية';
    } else if (statusLabels[status]) {
      statusReasonEl.textContent = statusLabels[status];
    } else {
      statusReasonEl.textContent = 'مقفلة مالياً';
    }
  }

  // Show create adjustment button for admin only
  const btnCreateAdjustment = document.getElementById('btnCreateAdjustment');
  const userRole = window.currentUser?.role;
  const isAdmin = userRole === 'admin' || userRole === 'super_admin';

  if (btnCreateAdjustment) {
    btnCreateAdjustment.style.display = isAdmin ? 'inline-flex' : 'none';
  }

  if (adjustmentHint) {
    adjustmentHint.style.display = isAdmin ? 'list-item' : 'none';
  }

  banner.style.display = 'block';
}

function hideLockedBanner() {
  const banner = document.getElementById('lockedBanner');
  if (banner) {
    banner.style.display = 'none';
  }
}

// ═══════════════════════════════════════════════════════════════
// ✏️ GENERIC EDIT SECTION SETUP
// ═══════════════════════════════════════════════════════════════
function setupEditSection(config) {
  const editBtn = document.getElementById(config.editBtn);
  const saveBtn = document.getElementById(config.saveBtn);
  const cancelBtn = document.getElementById(config.cancelBtn);
  const actionsContainer = document.getElementById(config.actionsContainer);
  if (!editBtn || !saveBtn || !cancelBtn) return;

  // Enter edit mode
  editBtn.addEventListener('click', () => {
    config.fields.forEach(f => {
      const displayEl = document.getElementById(f.display);
      const inputEl = document.getElementById(f.input);
      if (!displayEl || !inputEl) return;
      displayEl.style.display = 'none';

      if (f.compound) {
        // Brand/Model compound field
        const currentText = displayEl.textContent || '';
        const parts = currentText !== '-' ? currentText.split(' ') : ['', ''];
        inputEl.value = currentTicket?.device_brand || parts[0] || '';
        inputEl.style.display = 'block';
        const input2 = document.getElementById(f.compoundInput2);
        if (input2) {
          input2.value = currentTicket?.device_model || parts.slice(1).join(' ') || '';
          input2.style.display = 'block';
        }
      } else if (f.isSelect) {
        // For select (device category), use the raw value from currentTicket
        inputEl.value = currentTicket?.[f.key] || '';
        inputEl.style.display = 'block';
      } else {
        const val = displayEl.textContent;
        inputEl.value = val !== '-' ? val : '';
        inputEl.style.display = 'block';
      }
    });
    editBtn.style.display = 'none';
    if (actionsContainer) actionsContainer.style.display = 'block';
  });

  // Cancel edit
  cancelBtn.addEventListener('click', () => {
    config.fields.forEach(f => {
      const displayEl = document.getElementById(f.display);
      const inputEl = document.getElementById(f.input);
      if (displayEl) displayEl.style.display = '';
      if (inputEl) inputEl.style.display = 'none';
      if (f.compound) {
        const input2 = document.getElementById(f.compoundInput2);
        if (input2) input2.style.display = 'none';
      }
    });
    editBtn.style.display = '';
    if (actionsContainer) actionsContainer.style.display = 'none';
  });

  // Save changes
  saveBtn.addEventListener('click', async () => {
    if (currentRepairId == null) return;
    const body = {};
    config.fields.forEach(f => {
      if (f.compound) {
        const input1 = document.getElementById(f.input);
        const input2 = document.getElementById(f.compoundInput2);
        body[f.key] = input1 ? input1.value.trim() || null : null;
        body[f.compoundKey2] = input2 ? input2.value.trim() || null : null;
      } else {
        const inputEl = document.getElementById(f.input);
        body[f.key] = inputEl ? inputEl.value.trim() || null : null;
      }
    });

    try {
      console.log('[REPAIR-EDIT] Saving changes for ticket:', currentRepairId, 'body:', JSON.stringify(body));
      const saveResult = await apiRequest(`elos-db://repairs/${currentRepairId}`, {
        method: 'PUT',
        body: JSON.stringify(body)
      });
      console.log('[REPAIR-EDIT] Save result:', saveResult);

      // ✅ مسح الكاش عشان البيانات الجديدة تتحمل
      if (typeof SmartCache !== 'undefined') SmartCache.invalidate();

      // Update display values
      config.fields.forEach(f => {
        const displayEl = document.getElementById(f.display);
        const inputEl = document.getElementById(f.input);
        if (!displayEl) return;

        if (f.compound) {
          const input2 = document.getElementById(f.compoundInput2);
          const brand = inputEl ? inputEl.value.trim() : '';
          const model = input2 ? input2.value.trim() : '';
          const combined = [brand, model].filter(Boolean).join(' ');
          displayEl.textContent = combined || '-';
          if (currentTicket) {
            currentTicket[f.key] = brand || null;
            currentTicket[f.compoundKey2] = model || null;
          }
        } else if (f.isSelect && f.displayMap) {
          const val = inputEl ? inputEl.value : '';
          displayEl.textContent = f.displayMap[val] || val || '-';
          if (currentTicket) currentTicket[f.key] = val || null;
        } else {
          const val = inputEl ? inputEl.value.trim() : '';
          displayEl.textContent = val || '-';
          if (currentTicket) currentTicket[f.key] = val || null;
        }
        if (displayEl) displayEl.style.display = '';
        if (inputEl) inputEl.style.display = 'none';
        if (f.compound) {
          const input2 = document.getElementById(f.compoundInput2);
          if (input2) input2.style.display = 'none';
        }
      });

      editBtn.style.display = '';
      if (actionsContainer) actionsContainer.style.display = 'none';

      // ✅ تحديث بيانات التذكرة في جدول العرض
      if (currentRepairId && currentTicket) {
        const updateInArray = (arr) => {
          if (!arr) return;
          const idx = arr.findIndex(t => t.id === currentRepairId);
          if (idx !== -1) Object.assign(arr[idx], body);
        };
        updateInArray(tickets);
        updateInArray(allTickets);
        updateInArray(filteredTickets);
        renderTicketsTable();
      }

      if (typeof showToast === 'function') showToast('تم تحديث البيانات بنجاح', 'success');
    } catch (e) {
      Logger.error('Failed to update ticket info:', e);
      if (typeof showToast === 'function') showToast(e.message || 'فشل في تحديث البيانات', 'error');
    }
  });
}

// ═══════════════════════════════════════════════════════════════
// 🔒 DISABLE EDIT CONTROLS (Phase 1)
// ═══════════════════════════════════════════════════════════════
function disableEditControls(locked, role) {
  // Status change controls
  const statusSelect = document.getElementById('changeStatusSelect');
  const btnChangeStatus = document.getElementById('btnChangeStatus');
  const statusChangeMessage = document.getElementById('statusChangeMessage');
  const changeStatusSection = document.getElementById('changeStatusSection');
  
  if (locked) {
    if (statusSelect) statusSelect.disabled = true;
    if (btnChangeStatus) btnChangeStatus.disabled = true;
    if (statusChangeMessage) statusChangeMessage.style.display = 'block';
    
    // Total cost input
    const repairTotalCost = document.getElementById('repairTotalCost');
    if (repairTotalCost) {
      repairTotalCost.readOnly = true;
      repairTotalCost.style.background = '#f3f4f6';
      repairTotalCost.style.cursor = 'not-allowed';
    }
    
    // Payment section
    const repairPayAmount = document.getElementById('repairPayAmount');
    const repairPayMethod = document.getElementById('repairPayMethod');
    const repairWalletSelect = document.getElementById('repairWalletSelect');
    const repairWalletSelectGroup = document.getElementById('repairWalletSelectGroup');
    const repairPayNote = document.getElementById('repairPayNote');
    const btnRepairPay = document.getElementById('btnRepairPay');
    const repairPayError = document.getElementById('repairPayError');
    
    if (repairPayAmount) {
      repairPayAmount.disabled = true;
      repairPayAmount.style.background = '#f3f4f6';
    }
    if (repairPayMethod) repairPayMethod.disabled = true;
    if (repairWalletSelect) repairWalletSelect.disabled = true;
    if (repairWalletSelectGroup) repairWalletSelectGroup.style.display = 'none';
    if (repairPayNote) repairPayNote.disabled = true;
    if (btnRepairPay) {
      btnRepairPay.disabled = true;
      btnRepairPay.style.opacity = '0.5';
      btnRepairPay.style.cursor = 'not-allowed';
    }
    if (repairPayError) repairPayError.style.display = 'none';
    
    // Parts section
    const repairPartSelect = document.getElementById('repairPartSelect');
    const repairPartQty = document.getElementById('repairPartQty');
    const btnReservePart = document.getElementById('btnReservePart');
    const repairPartError = document.getElementById('repairPartError');
    
    if (repairPartSelect) repairPartSelect.disabled = true;
    const repairPartSearchDisable = document.getElementById('repairPartSearch');
    if (repairPartSearchDisable) { repairPartSearchDisable.disabled = true; repairPartSearchDisable.style.background = '#f3f4f6'; }
    if (repairPartQty) {
      repairPartQty.disabled = true;
      repairPartQty.style.background = '#f3f4f6';
    }
    if (btnReservePart) {
      btnReservePart.disabled = true;
      btnReservePart.style.opacity = '0.5';
      btnReservePart.style.cursor = 'not-allowed';
    }
    if (repairPartError) repairPartError.style.display = 'none';

    // الفني: إخفاء زر التعديل ومنع تغيير الفني عند التذكرة المقفولة
    const btnEditTech = document.getElementById('btnEditTechnician');
    const detailTechnicianSelect = document.getElementById('detailTechnicianSelect');
    const btnSaveTech = document.getElementById('btnSaveTechnician');
    const btnCancelTech = document.getElementById('btnCancelTechnician');
    const detailTechnicianDisplay = document.getElementById('detailTechnicianDisplay');
    if (btnEditTech) btnEditTech.style.display = 'none';
    if (detailTechnicianSelect) detailTechnicianSelect.style.display = 'none';
    if (btnSaveTech) btnSaveTech.style.display = 'none';
    if (btnCancelTech) btnCancelTech.style.display = 'none';
    if (detailTechnicianDisplay) detailTechnicianDisplay.style.display = '';

    // إخفاء أزرار التعديل الجديدة عند القفل (إلا للأدمن)
    if (role !== 'admin') {
      const editBtns = ['btnEditCustomerInfo', 'btnEditDeviceInfo', 'btnEditIssue'];
      editBtns.forEach(id => {
        const btn = document.getElementById(id);
        if (btn) btn.style.display = 'none';
      });
    }
  } else {
    if (statusSelect) statusSelect.disabled = false;
    if (btnChangeStatus) btnChangeStatus.disabled = false;
    if (statusChangeMessage) statusChangeMessage.style.display = 'none';
    
    // Total cost input
    const repairTotalCost = document.getElementById('repairTotalCost');
    if (repairTotalCost) {
      repairTotalCost.readOnly = false;
      repairTotalCost.style.background = '';
      repairTotalCost.style.cursor = '';
    }
    
    // Payment section
    const repairPayAmount = document.getElementById('repairPayAmount');
    const repairPayMethod = document.getElementById('repairPayMethod');
    const repairWalletSelect = document.getElementById('repairWalletSelect');
    const repairPayNote = document.getElementById('repairPayNote');
    const btnRepairPay = document.getElementById('btnRepairPay');
    
    if (repairPayAmount) {
      repairPayAmount.disabled = false;
      repairPayAmount.style.background = '';
    }
    if (repairPayMethod) repairPayMethod.disabled = false;
    if (repairWalletSelect) repairWalletSelect.disabled = false;
    if (repairPayNote) repairPayNote.disabled = false;
    if (btnRepairPay) {
      btnRepairPay.disabled = false;
      btnRepairPay.style.opacity = '';
      btnRepairPay.style.cursor = '';
    }
    
    // Parts section
    const repairPartSelect = document.getElementById('repairPartSelect');
    const repairPartQty = document.getElementById('repairPartQty');
    const btnReservePart = document.getElementById('btnReservePart');
    
    if (repairPartSelect) repairPartSelect.disabled = false;
    const repairPartSearchEnable = document.getElementById('repairPartSearch');
    if (repairPartSearchEnable) { repairPartSearchEnable.disabled = false; repairPartSearchEnable.style.background = ''; }
    if (repairPartQty) {
      repairPartQty.disabled = false;
      repairPartQty.style.background = '';
    }
    if (btnReservePart) {
      btnReservePart.disabled = false;
      btnReservePart.style.opacity = '';
      btnReservePart.style.cursor = '';
    }

    // الفني: إظهار زر التعديل عندما التذكرة غير مقفولة
    const btnEditTech = document.getElementById('btnEditTechnician');
    if (btnEditTech) btnEditTech.style.display = 'inline-flex';
  }
}

// ═══════════════════════════════════════════════════════════════
// 📢 POLICY MESSAGING HELPER
// ═══════════════════════════════════════════════════════════════
function showPolicyMessage(msg) {
  if (typeof showToast === 'function') {
    showToast(msg, 'warning');
  } else {
    alert(msg);
  }
}

async function openDetailsModal(ticketId) {
  const modal = document.getElementById('detailsModal');
  if (!modal) return;

  // شبكة أمان: لو تذكرة متبنّاة من البورد فضلت من غير تحرير، يبقى فيه
  // مسار خروج فاتنا — بنسجّلها وننضّف قبل ما نكمل
  if (_boardAdoptedId != null) {
    Logger.warn('[BOARD] تذكرة متبنّاة لسه متسجلة عند فتح التفاصيل:', _boardAdoptedId);
    _boardAdoptedId = null;
  }

  try {
    // Show modal immediately with loading state
    modal.classList.add('active');

    // Fetch ticket details
    const data = await apiRequest(`elos-db://repairs/${ticketId}`);
    const ticket = data.ticket || data;
    currentTicket = ticket; // Store for status change
    currentTicketId = ticketId; // Store ticket ID
    currentRepairId = ticketId; // Set global currentRepairId

    // 🏁 نتيجة الصيانة — الحقل بيتملي من التذكرة، والتلميحة بتوري
    //    المستخدم رسالة الواتساب هتقول إيه بالظبط قبل ما يبعتها.
    syncRepairResultUI(ticket);

    // الآجل بقى عن طريق التسليم بمتبقي — السطر ده بيتحدّث مع المتبقي
    _repairLastRemaining = 0;
    updateDeferredHint();

    Logger.log('📄 Ticket details loaded:', ticket);
    Logger.log('📄 Received ticket keys:', Object.keys(ticket));

    // ✅ Reset tabs and stepper when opening new ticket
    switchDetailsTab('tabInfo');
    document.querySelectorAll('.tab-dot').forEach(d => d.style.display = 'none');
    // تاب المرتجع يفضل مخفي لحد ما updateRefundSection تقرر — من غير كده
    // بيفضل ظاهر من تذكرة مسلّمة قبل كده طول ما التحميل شغال
    const _refundTab = document.getElementById('tabBtnRefund');
    if (_refundTab) _refundTab.style.display = 'none';

    // 💰 تصفير فلوس الهيدر — من غير كده بيفضل شايل أرقام التذكرة
    //    اللي قبلها لحد ما التحميل يخلص
    ['headTotal', 'headPaid', 'headRemaining'].forEach(id => {
      const e = document.getElementById(id);
      if (e) e.textContent = '—';
    });
    document.getElementById('theadRemainingBox')?.classList.remove('settled');
    // زر الخطوة الجاية يفضل مخفي لحد ما نعرف حالة التذكرة الجديدة —
    // من غير كده بيفضل شايل إجراء التذكرة اللي قبلها
    const _nextBtn = document.getElementById('btnTicketNextAction');
    if (_nextBtn) { _nextBtn.style.display = 'none'; _nextBtn.onclick = null; }

    // ⚠️ فورم التحصيل: مبلغ متساب من تذكرة قبل كده ممكن يتسجل على
    //    التذكرة الجديدة بالغلط — بنفضّيه مع كل فتح
    const _payAmt = document.getElementById('repairPayAmount');
    const _payNote = document.getElementById('repairPayNote');
    if (_payAmt) _payAmt.value = '';
    if (_payNote) _payNote.value = '';
    const _payHint = document.getElementById('repairPayAfterHint');
    if (_payHint) { _payHint.textContent = ''; _payHint.classList.remove('is-over', 'is-clear'); }
    const _payErr = document.getElementById('repairPayError');
    if (_payErr) _payErr.style.display = 'none';
    document.getElementById('detailsContent')?.scrollTo?.({ top: 0 });

    // ✅ Reset adjustment badge and original ticket button
    const adjustmentBadge = document.getElementById('adjustmentBadge');
    const btnOpenOriginal = document.getElementById('btnOpenOriginalTicket');
    if (adjustmentBadge) adjustmentBadge.style.display = 'none';
    if (btnOpenOriginal) btnOpenOriginal.style.display = 'none';

    // Load employees for technician dropdown (إن وجد)
    await loadEmployees();

    // Update modal content
    document.getElementById('detailsTicketNo').textContent = `#${ticket.ticket_no || ticket.id}`;
    document.getElementById('detailCustomerName').textContent = ticket.customer_name || '-';
    document.getElementById('detailCustomerPhone').textContent = ticket.customer_phone || '-';
    document.getElementById('detailDeviceCategory').textContent = DEVICE_CATEGORIES[ticket.device_category] || ticket.device_category || '-';

    // Backward compatibility: fallback to brand/model if device_brand/device_model is empty
    const brand = ticket.device_brand || '';
    const model = ticket.device_model || '';
    const brandModel = [brand, model].filter(Boolean).join(' ');
    document.getElementById('detailDeviceBrandModel').textContent = brandModel || '-';

    document.getElementById('detailImei').textContent = ticket.imei_or_serial || '-';

    const statusConfig = STATUS_CONFIG[ticket.status] || STATUS_CONFIG['received'] || STATUS_CONFIG['pending'];
    document.getElementById('detailStatus').innerHTML = `<span class="status-badge ${statusConfig.class}">${statusConfig.label}</span>`
      + (ticket.cancel_pending ? ` <span class="status-badge cancelled" style="font-size:10px;">🚫 ملغي — بانتظار التسليم</span>` : '');

    document.getElementById('detailIssue').textContent = ticket.issue_description || '-';

    // 📝 ملاحظات الاستلام
    const notesEl = document.getElementById('detailNotes');
    if (notesEl) notesEl.textContent = (ticket.notes || '').trim() || '-';

    // 📎 صور التذكرة
    renderTicketAttachments(ticket);

    // ═══ عرض كلمة مرور الجهاز ═══
    const passcodeEl = document.getElementById('detailDevicePasscode');
    if (passcodeEl) {
      const passcode = ticket.device_passcode || '';
      if (passcode.startsWith('pattern:')) {
        const nums = passcode.replace('pattern:', '').split('-').map(Number).filter(n => n >= 1 && n <= 9);
        passcodeEl.innerHTML = renderPatternMini(nums);
      } else {
        passcodeEl.textContent = passcode || '-';
      }
    }

    // ═══ عرض الملحقات المستلمة ═══
    const accSection = document.getElementById('detailAccessoriesSection');
    const accList = document.getElementById('detailAccessoriesList');
    if (accSection && accList) {
      let accArr = ticket.accessories_received || [];
      if (typeof accArr === 'string') {
        try { accArr = JSON.parse(accArr); } catch(e) { accArr = accArr.split(',').map(s => s.trim()).filter(Boolean); }
      }
      if (Array.isArray(accArr) && accArr.length > 0) {
        accSection.style.display = '';
        accList.innerHTML = accArr.map(a => `<span style="padding: 6px 12px; background: var(--surface); border: 1px solid var(--border); border-radius: 8px; font-size: 12px; color: var(--text-primary);">${window.escapeHtml(a)}</span>`).join('');
      } else {
        accSection.style.display = 'none';
        accList.innerHTML = '';
      }
    }

    // ✅ بطاقة الملخص + شريط التقدم
    populateSummaryCard(ticket);
    updateStatusStepper(ticket.status);

    // 💡 تذكير بالتكلفة المتوقعة اللي اتكتبت وقت الاستلام
    renderExpectedCost(ticket);

    // ═══ الفني - عرض وتعديل ═══
    const techDisplay = document.getElementById('detailTechnicianDisplay');
    const techSelect = document.getElementById('detailTechnicianSelect');
    const btnEditTech = document.getElementById('btnEditTechnician');
    const btnSaveTech = document.getElementById('btnSaveTechnician');
    const btnCancelTech = document.getElementById('btnCancelTechnician');
    const techName = ticket.assigned_tech_name ? String(ticket.assigned_tech_name).trim() : '';
    if (techDisplay) techDisplay.textContent = techName || '-';
    if (techSelect) {
      fillTechnicianSelect(techSelect, techName);
      techSelect.value = techName || '';
      techSelect.style.display = 'none';
    }
    if (btnEditTech) btnEditTech.style.display = 'inline-flex';
    if (btnSaveTech) btnSaveTech.style.display = 'none';
    if (btnCancelTech) btnCancelTech.style.display = 'none';

    // 🙋 اسم مستلم الجهاز وقت الاستلام (لو التذكرة قديمة قبل الميزة → created_by)
    const receivedByEl = document.getElementById('detailReceivedBy');
    if (receivedByEl) receivedByEl.textContent = (ticket.received_by || '').trim() || (ticket.created_by || '').trim() || '-';

    // 🛡️ الضمان (مدة/باقي + تذكرة الضمان الأصلية + المرات اللي رجع فيها)
    renderTicketWarranty(ticket);

    // ═══ Update Ticket Barcode in Details Modal (V2.1) ═══
    // 🏷️ الكود المعروض = الكود المشفّر في الخطوط = اللي الباركود بيدوّر بيه.
    //    قبل كده كان بيتعرض RP000123 والخطوط بتشفّر 000123 (المولّد بيشيل
    //    الحروف) فالمسح كان بيرجّع تذكرة تانية أو مايرجّعش.
    const ticketBarcode = getRepairScanCode(ticket);
    const ticketNo = ticket.ticket_no || ticket.id || '';
    const barcodeContainer = document.getElementById('ticketBarcodeSVG');
    const barcodeNumber = document.getElementById('ticketBarcodeNumber');

    if (barcodeContainer && barcodeNumber && ticketBarcode) {
      // Generate barcode using unified service (V2.1 - with Code128-C optimization)
      if (typeof BarcodeService !== 'undefined') {
        // استخدام الدالة المحسّنة التي تختار تلقائياً Code128-C للأرقام
        const barcodeSVG = BarcodeService.generateOptimalBarcodeSVG
          ? BarcodeService.generateOptimalBarcodeSVG(ticketBarcode, 200, 50)
          : BarcodeService.generateCode128SVG(ticketBarcode, 200, 50);
        barcodeContainer.innerHTML = barcodeSVG;
        barcodeNumber.textContent = ticketBarcode;
      } else if (typeof generateBarcodeSVG === 'function') {
        // Fallback to local function
        barcodeContainer.innerHTML = generateBarcodeSVG(ticketBarcode);
        barcodeNumber.textContent = ticketBarcode;
      } else {
        // No barcode available
        barcodeContainer.innerHTML = '<div style="padding: 20px; color: var(--text-secondary);">باركود غير متاح</div>';
        barcodeNumber.textContent = `#${ticketNo}`;
      }
    }

    // ═══ تحديث زر طباعة الباركود ═══
    const printBarcodeBtn = document.getElementById('printRepairBarcodeBtn');
    if (printBarcodeBtn) printBarcodeBtn.onclick = () => printTicketBarcode(ticket);

    // ═══ LOCK DETECTION (Phase 1) ═══
    const locked = isTicketFinanciallyClosed(ticket);
    const userRole = window.currentUser?.role;
    
    // Show/hide locked banner (Phase 2)
    if (locked) {
      showLockedBanner(ticket);
    } else {
      hideLockedBanner();
    }
    
    // Disable edit controls (Phase 1)
    disableEditControls(locked, userRole);
    refreshClientLinkUI();

    // Initialize status change controls
    const statusSelect = document.getElementById('changeStatusSelect');
    const statusNote = document.getElementById('changeStatusNote');
    const changeStatusSection = document.getElementById('changeStatusSection');
    
    // Check permissions - hide section if not admin or cashier
    const canChangeStatus = userRole === 'admin' || userRole === 'super_admin' || userRole === 'cashier';
    
    if (changeStatusSection) {
      changeStatusSection.style.display = canChangeStatus ? 'block' : 'none';
    }
    
    if (statusSelect) {
      const currentStatus = ticket.status || 'received';
      statusSelect.value = currentStatus;
      // Update quick status buttons
      updateQuickStatusButtons(currentStatus);
    }

    if (statusNote) {
      statusNote.value = '';
    }

    // Render history (sync — no fetch)
    if (ticket.status_history || data.status_history) {
      renderTicketHistory(ticket.status_history || data.status_history || []);
    }

    // ⚡ تحميلات مستقلة بالتوازي بدل 5 awaits ورا بعض (كانت بتبطّأ/تجمّد فتح التذكرة).
    // سلسلة القطع تفضل بترتيبها: loadRepairParts قبل loadTicketParts/Payments عشان حساب الأجرة صح.
    let _invoices = [];
    await Promise.all([
      loadTicketEvents(ticket.id).catch(() => {}),
      (async () => {
        await loadRepairParts();
        await loadTicketParts(ticket.id);
        await loadTicketPayments(ticket.id);
      })().catch(() => {}),
      apiRequest('elos-db://repairs/invoices').then(inv => { _invoices = inv || []; }).catch(() => { _invoices = []; }),
    ]);

    // ═══ INVOICE BUTTONS VISIBILITY ═══
    const hasInvoice = Array.isArray(_invoices) && _invoices.some(inv => inv.ticket_id === ticket.id);

    // ✅ FIX: زر "إنشاء فاتورة" - يظهر لو الفاتورة مش موجودة
    const btnGenerateInvoice = document.getElementById('btnGenerateInvoice');
    if (btnGenerateInvoice) {
      btnGenerateInvoice.style.display = hasInvoice ? 'none' : 'flex';
    }

    // ═══ DELETE BUTTON VISIBILITY (أدمن فقط) ═══
    const btnDeleteTicket = document.getElementById('btnDeleteTicket');
    if (btnDeleteTicket) {
      const isAdmin = window.currentUser?.role === 'admin' || window.currentUser?.role === 'super_admin';
      btnDeleteTicket.style.display = isAdmin ? 'inline-flex' : 'none';
      const divider = document.getElementById('footerDeleteDivider');
      if (divider) divider.style.display = isAdmin ? 'block' : 'none';
    }

    // ═══ ADJUSTMENT TICKETS HANDLING ═══
    // Check if this is an adjustment ticket or original ticket
    if (ticket.is_adjustment === 1 && ticket.original_repair_id) {
      // This is an adjustment ticket - show badge and link to original
      const adjustmentBadge = document.getElementById('adjustmentBadge');
      const btnOpenOriginal = document.getElementById('btnOpenOriginalTicket');
      if (adjustmentBadge) adjustmentBadge.style.display = 'inline-block';
      if (btnOpenOriginal) {
        btnOpenOriginal.style.display = 'inline-block';
        btnOpenOriginal.onclick = () => {
          closeDetailsModal();
          setTimeout(() => openDetailsModal(ticket.original_repair_id), 300);
        };
      }
      // Hide adjustments section for adjustment tickets
      const linkedAdjustmentsSection = document.getElementById('linkedAdjustmentsSection');
      if (linkedAdjustmentsSection) linkedAdjustmentsSection.style.display = 'none';
      const aggregatedTotalsSection = document.getElementById('aggregatedTotalsSection');
      if (aggregatedTotalsSection) aggregatedTotalsSection.style.display = 'none';
      // ✅ لوحة التسعير بالإجمالي النهائي (منع تضاعف السعر)
      await setupAdjustmentPricePanel(ticket);
    } else {
      // This is an original ticket - hide badge and link, load adjustments
      const adjustmentBadge = document.getElementById('adjustmentBadge');
      const btnOpenOriginal = document.getElementById('btnOpenOriginalTicket');
      if (adjustmentBadge) adjustmentBadge.style.display = 'none';
      if (btnOpenOriginal) btnOpenOriginal.style.display = 'none';
      // ✅ إخفاء لوحة تسعير التعديل للتذاكر العادية
      await setupAdjustmentPricePanel(null);
      // Load and render linked adjustments
      await loadLinkedAdjustments(ticket.id);
      // Load and render aggregated totals
      await loadAggregatedTotals(ticket.id);
    }

    // 👨‍👩‍👧 أجهزة نفس المجموعة (استلام متعدد الأجهزة)
    await loadGroupDevices(ticket);

    // ✅ اختيار التاب الافتراضي حسب حالة التذكرة
    const defaultTab = getDefaultTab(ticket.status);
    switchDetailsTab(defaultTab);

    // ✅ تحديث إشعارات التابات
    const remainingEl = document.getElementById('repairRemaining');
    const remainingText = remainingEl ? remainingEl.textContent : '0';
    const remainingVal = parseFloat(remainingText.replace(/[^0-9.-]/g, '')) || 0;
    const partsListEl = document.getElementById('repairPartsList');
    const hasReservedParts = partsListEl ? partsListEl.innerHTML.trim().length > 0 : false;
    updateTabNotifications(remainingVal, hasReservedParts);

    // ✅ عرض/إخفاء section المرتجع
    await updateRefundSection(ticket);

    // 💰 أرقام الفلوس في الهيدر الثابت (المراقب بيمسك التحديثات اللي بعد كده)
    initTicketHeadMoneySync();
    syncTicketHeadMoney();
    updateTicketNextAction();

    // 🎨 تأكيد رندر أيقونات lucide بعد تعبئة كل محتوى المودال (أزرار الفوتر بالذات)
    window.refreshLucideIcons?.();

  } catch (error) {
    Logger.error('Failed to load ticket details:', error);
    if (typeof showToast === 'function') {
      showToast('فشل في تحميل تفاصيل التذكرة', 'error');
    }
    closeDetailsModal();
  }
}

// ═══════════════════════════════════════════════════════════════
// 🖨️ قوايم الفوتر (طباعة / نسخ)
// ═══════════════════════════════════════════════════════════════
function toggleFooterMenu(btn) {
  const menu = btn.closest('.footer-menu');
  if (!menu) return;
  const wasOpen = menu.classList.contains('open');
  closeFooterMenus();
  if (!wasOpen) menu.classList.add('open');
}
window.toggleFooterMenu = toggleFooterMenu;

function closeFooterMenus() {
  document.querySelectorAll('.footer-menu.open').forEach(m => m.classList.remove('open'));
}

document.addEventListener('click', (e) => {
  // كليك على زرار القايمة نفسه بيتظبط في toggleFooterMenu.
  // أي كليك تاني (بند من القايمة أو برة خالص) بيقفل.
  if (!e.target.closest('.footer-menu-btn')) closeFooterMenus();
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') closeFooterMenus();
});

function closeDetailsModal() {
  closeFooterMenus();
  const modal = document.getElementById('detailsModal');
  if (modal) {
    modal.classList.remove('active');
  }
  currentTicket = null; // Clear current ticket
  currentTicketId = null; // Clear ticket ID
  currentRepairId = null; // Clear current repair ID

  // تحديث البطاقات والجدول عند إغلاق المودال لضمان تحديث KPIs
  renderTicketsTable();
  updateDashboardStats();
}

// ═══════════════════════════════════════════════════════════════
// 🗑️ DELETE TICKET - حذف تذكرة صيانة نهائياً (أدمن فقط)
// ═══════════════════════════════════════════════════════════════
async function deleteTicket() {
  if (!currentTicket || !currentTicketId) return;

  const ticket = currentTicket;
  const statusLabel = STATUS_CONFIG[ticket.status]?.label || ticket.status;

  // تأكيد أول: عرض تفاصيل التذكرة
  const confirmed = await showConfirm(
    `⚠️ حذف تذكرة نهائياً\n\n` +
    `التذكرة: #${ticket.ticket_no}\n` +
    `العميل: ${ticket.customer_name}\n` +
    `الجهاز: ${ticket.device_category || ''} ${ticket.device_brand || ''} ${ticket.device_model || ''}\n` +
    `الحالة: ${statusLabel}\n` +
    `التكلفة: ${ticket.total_cost || 0} ج.م\n\n` +
    `سيتم:\n` +
    `• حذف التذكرة وكل بياناتها نهائياً\n` +
    `• استرجاع المدفوعات للمحافظ\n` +
    `• إعادة القطع المستهلكة للمخزون\n\n` +
    `هذا الإجراء لا يمكن التراجع عنه!`,
    'حذف نهائي', 'إلغاء', 'danger'
  );
  if (!confirmed) return;

  // تأكيد ثاني: تأكيد نهائي
  const finalConfirm = await showConfirm(
    `🚨 تأكيد نهائي\n\nهل أنت متأكد من حذف تذكرة #${ticket.ticket_no} نهائياً؟`,
    'نعم، احذف', 'تراجع', 'danger'
  );
  if (!finalConfirm) return;

  try {
    let res = await fetch(`elos-db://repairs/${currentTicketId}`, { method: 'DELETE', headers: sessionHeaders() });
    let data = await res.json();

    // ✅ التذكرة عليها تذاكر تعديل مرتبطة → عرض حذف الكل مرة واحدة
    if ((!res.ok || !data.ok) && (data.error || '').includes('تذكرة تعديل مرتبطة')) {
      const cascadeOk = await showConfirm(
        `${data.error}\n\n` +
        `تحب تحذف التذكرة وكل تعديلاتها مرة واحدة؟\n` +
        `(كل تذكرة هيتعكس ماليها بنفس قواعد الحذف العادي)`,
        'حذف الكل', 'إلغاء', 'danger'
      );
      if (!cascadeOk) return;
      res = await fetch(`elos-db://repairs/${currentTicketId}?cascade=1`, { method: 'DELETE', headers: sessionHeaders() });
      data = await res.json();
    }

    if (!res.ok || !data.ok) {
      throw new Error(data.error || 'فشل في حذف التذكرة');
    }

    // إزالة التذكرة من المصفوفة المحلية فوراً
    const deletedId = currentTicketId;
    tickets = tickets.filter(t => t.id !== deletedId);

    const cascadeNote = (data.cascade_deleted || 0) > 0 ? ` و${data.cascade_deleted} تذكرة تعديل مرتبطة` : '';
    showToast(`تم حذف تذكرة #${ticket.ticket_no}${cascadeNote} نهائياً`, 'success');
    closeDetailsModal();

    // إعادة تحميل التذاكر من السيرفر لضمان تحديث كل البيانات والبطاقات
    await loadTickets();
  } catch (err) {
    showToast(err.message || 'خطأ في حذف التذكرة', 'error');
  }
}

// ═══════════════════════════════════════════════════════════════
// 💸 مصروف من شفت الصيانة + 🤝 صرف عمولة فني كاش
//    الصرف بيتسجل فوراً كحركة خزينة (reference_type=repair_shift)
//    وبيظهر في تقفيل اليومية وبيتخصم من «صافي النقدي في الدرج»
// ═══════════════════════════════════════════════════════════════
window.openRepairShiftExpenseModal = async function() {
  document.getElementById('repairShiftExpenseModal')?.remove();

  let cats = [];
  try { cats = await apiRequest('elos-db://expense-categories'); } catch (e) { cats = []; }
  if (!Array.isArray(cats)) cats = [];

  const modal = document.createElement('div');
  modal.id = 'repairShiftExpenseModal';
  modal.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,0.75);z-index:99999;display:flex;align-items:center;justify-content:center;';
  modal.innerHTML = `
    <div style="background:var(--card);border-radius:16px;padding:22px;width:92%;max-width:420px;border:1px solid var(--line);box-shadow:0 20px 60px rgba(0,0,0,0.5);">
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:16px;border-bottom:1px solid var(--line);padding-bottom:12px;">
        <h3 style="margin:0;font-size:17px;font-weight:700;">💸 مصروف من شفت الصيانة</h3>
        <button type="button" onclick="document.getElementById('repairShiftExpenseModal').remove()" style="background:none;border:none;font-size:22px;cursor:pointer;color:var(--muted);">×</button>
      </div>
      <div class="form-group">
        <label class="form-label">فئة المصروف</label>
        <select class="form-control" id="rseCategory">
          ${cats.map(c => `<option value="${window.escapeHtml(c.name)}">${window.escapeHtml(c.name)}</option>`).join('') || '<option value="مصاريف عامة">مصاريف عامة</option>'}
        </select>
      </div>
      <div class="form-group" style="margin-top:10px;" id="rseAmountGroup">
        <label class="form-label">المبلغ</label>
        <input type="number" class="form-control" id="rseAmount" min="0" step="0.01" placeholder="0.00">
      </div>
      <div class="form-group" style="margin-top:10px;" id="rseDescGroup">
        <label class="form-label">البيان (اختياري)</label>
        <input type="text" class="form-control" id="rseDescription" placeholder="مثال: بنزين مشوار قطعة غيار...">
      </div>
      <!-- 💼 وضع الرواتب: فئة «رواتب» = صرف راتب حقيقي من مسار الرواتب الرسمي،
           مش مصروف حر — وإلا الراتب كان هيفضل «غير مصروف» ويتصرف تاني -->
      <div id="rseSalarySection" style="display:none;">
        <div class="form-group" style="margin-top:10px;">
          <label class="form-label">الراتب المستحق</label>
          <select class="form-control" id="rseSalarySelect"></select>
        </div>
        <div style="font-size:11px;color:var(--muted);margin-top:8px;line-height:1.6;">
          بيصرف من مسار الرواتب الرسمي: الراتب بيتعلم «مصروف» والعمولات المحجوزة له بتتعلم
          وقسط السلفة بيتخصم — ومايتصرفش تاني من صفحة الموظفين. لو الموظف مش في القائمة
          يبقى راتبه لسه ماتحسبش من صفحة الموظفين.
        </div>
      </div>
      <div style="font-size:11px;color:var(--muted);margin-top:10px;line-height:1.6;" id="rseFootHint">
        بيتسجل فوراً في المصاريف والخزينة، وبيظهر في تقفيل اليومية وبيتخصم من صافي نقدي الدرج.
      </div>
      <!-- ⚠️ تحذير «اليومية هتبقى بالسالب» + خيار التمويل من الخزينة الرئيسية -->
      <div id="rseDangerSection" style="display:none;margin-top:12px;border:1px solid #ef4444;border-radius:12px;padding:12px;background:rgba(239,68,68,0.06);">
        <div style="font-weight:700;color:#ef4444;font-size:13px;margin-bottom:6px;">⚠️ خطر: يومية الصيانة هتبقى بالسالب</div>
        <div id="rseDangerText" style="font-size:12px;line-height:1.8;color:var(--text-secondary);"></div>
        <div id="rseFundGroup" style="margin-top:10px;">
          <label class="form-label" style="font-size:12px;">مبلغ السحب من الخزينة الرئيسية (كاش)</label>
          <input type="number" class="form-control" id="rseFundAmount" min="0" step="0.01">
          <div id="rseFundHint" style="font-size:11px;color:var(--muted);margin-top:4px;line-height:1.6;"></div>
        </div>
        <div style="display:flex;flex-direction:column;gap:6px;margin-top:10px;">
          <button type="button" class="btn btn-primary" id="rseFundBtn">🏦 اسحب من الخزينة ونفّذ الصرف</button>
          <button type="button" class="btn btn-secondary" id="rseForceBtn" style="border-color:#ef4444;color:#ef4444;">⚠️ كمّل والدرج بالسالب — على مسئوليتي</button>
          <button type="button" class="btn btn-secondary" id="rseBackBtn">رجوع</button>
        </div>
      </div>
      <div style="display:flex;gap:8px;margin-top:16px;" id="rseMainButtons">
        <button type="button" class="btn btn-primary" id="rseSaveBtn" style="flex:1;">تسجيل المصروف</button>
        <button type="button" class="btn btn-secondary" onclick="document.getElementById('repairShiftExpenseModal').remove()">إلغاء</button>
      </div>
    </div>`;
  document.body.appendChild(modal);
  document.getElementById('rseAmount')?.focus();

  // ── وضع الرواتب ──────────────────────────────────────────────
  const isSalaryCat = (v) => /راتب|رواتب/.test(String(v || ''));
  let pendingSalaries = null; // بتتجاب مرة واحدة عند أول اختيار للفئة

  async function refreshExpenseMode() {
    const salaryMode = isSalaryCat(document.getElementById('rseCategory')?.value);
    document.getElementById('rseAmountGroup').style.display = salaryMode ? 'none' : '';
    document.getElementById('rseDescGroup').style.display = salaryMode ? 'none' : '';
    document.getElementById('rseSalarySection').style.display = salaryMode ? '' : 'none';
    document.getElementById('rseFootHint').style.display = salaryMode ? 'none' : '';
    document.getElementById('rseSaveBtn').textContent = salaryMode ? 'صرف الراتب كاش' : 'تسجيل المصروف';

    if (salaryMode && pendingSalaries === null) {
      const sel = document.getElementById('rseSalarySelect');
      sel.innerHTML = '<option value="">⏳ جاري تحميل الرواتب المستحقة...</option>';
      try {
        const res = await apiRequest('elos-db://employee-salaries?status=pending');
        pendingSalaries = Array.isArray(res) ? res : (res.rows || []);
      } catch (e) {
        pendingSalaries = [];
        showToast(e.message || 'فشل جلب الرواتب — محتاج صلاحية الموظفين', 'error');
      }
      sel.innerHTML = pendingSalaries.length
        ? pendingSalaries.map(s => `<option value="${s.id}">${window.escapeHtml(s.employee_name || '')} — ${s.period_label ? 'أسبوع ' + window.escapeHtml(s.period_label) : s.month + '/' + s.year} — صافي ${window.fmt(s.net_salary || 0)} ج.م</option>`).join('')
        : '<option value="">— مفيش رواتب محسوبة مستنية الصرف —</option>';
    }
  }
  document.getElementById('rseCategory').addEventListener('change', refreshExpenseMode);
  refreshExpenseMode();

  // ═══ ⚠️ حارس «اليومية بالسالب» ═════════════════════════════════
  // قبل أي صرف كاش من الشفت (مصروف أو راتب): لو المبلغ أكبر من كاش
  // الدرج الحالي بنوقف ونعرض التحذير مع خيار التمويل من الخزينة.
  // الفلوس المموّلة كاش من محفظة الكاش بس — السيرفر بيرفض غير كده.
  async function guardDrawerThenRun(amount, runPayout) {
    let cash = null;
    try { cash = await apiRequest('elos-db://repairs/shift-cash'); } catch (e) { cash = null; }
    const drawer = Number(cash?.drawer_cash);
    // لو فشل جلب الأرقام مانوقفش الشغل — السيرفر لسه بيحرس إجمالي الكاش
    if (cash === null || !isFinite(drawer) || amount <= drawer + 0.005) { await runPayout(); return; }

    const safeCash = Number(cash.safe_cash) || 0;
    const shortfall = Math.max(0, Math.ceil((amount - drawer) * elosScale()) / elosScale());
    const after = drawer - amount;

    document.getElementById('rseMainButtons').style.display = 'none';
    document.getElementById('rseSalarySection').style.display = 'none';
    document.getElementById('rseAmountGroup').style.display = 'none';
    document.getElementById('rseDescGroup').style.display = 'none';
    document.getElementById('rseFootHint').style.display = 'none';
    const danger = document.getElementById('rseDangerSection');
    danger.style.display = '';
    document.getElementById('rseDangerText').innerHTML =
      `كاش يومية الصيانة دلوقتي: <b>${window.fmt(drawer)} ج.م</b><br>` +
      `المطلوب صرفه: <b>${window.fmt(amount)} ج.م</b><br>` +
      `لو كمّلت من غير تمويل، الدرج هيقفل على: <b style="color:#ef4444;">${window.fmt(after)} ج.م</b>`;

    const fundInput = document.getElementById('rseFundAmount');
    fundInput.value = shortfall.toFixed(elosDp());
    const fundBtn = document.getElementById('rseFundBtn');
    const fundHint = document.getElementById('rseFundHint');
    const canFund = safeCash >= shortfall - 0.005;
    fundHint.innerHTML = `المتاح في محفظة <b>الكاش</b> بالخزينة الرئيسية: <b>${window.fmt(safeCash)} ج.م</b>` +
      (canFund ? '' : '<br><span style="color:#ef4444;">مش كافي لتغطية الفرق — المحافظ الإلكترونية والبنك مش بيموّلوا درج كاش.</span>');
    if (!canFund) { fundBtn.disabled = true; fundBtn.style.opacity = '0.5'; }

    const restore = () => {
      danger.style.display = 'none';
      document.getElementById('rseMainButtons').style.display = 'flex';
      document.getElementById('rseSaveBtn').disabled = false;
      refreshExpenseMode();
    };
    document.getElementById('rseBackBtn').onclick = restore;

    document.getElementById('rseForceBtn').onclick = async () => {
      document.getElementById('rseForceBtn').disabled = true;
      await runPayout();
    };

    fundBtn.onclick = async () => {
      const fundAmount = parseFloat(fundInput.value) || 0;
      if (fundAmount < shortfall - 0.005) { showToast(`مبلغ التمويل أقل من الفرق المطلوب (${window.fmt(shortfall)} ج.م)`, 'error'); return; }
      if (fundAmount > safeCash + 0.005) { showToast('المبلغ أكبر من كاش الخزينة المتاح', 'error'); return; }
      fundBtn.disabled = true;
      try {
        await apiRequest('elos-db://repairs/shift-fund', {
          method: 'POST',
          body: JSON.stringify({ amount: fundAmount })
        });
        showToast(`🏦 اتسحب ${window.fmt(fundAmount)} ج.م من الخزينة لتمويل اليومية`, 'success');
        await runPayout();
      } catch (e) {
        showToast(e.message || 'فشل التمويل من الخزينة', 'error');
        fundBtn.disabled = false;
      }
    };
  }

  document.getElementById('rseSaveBtn').onclick = async () => {
    const category = document.getElementById('rseCategory')?.value || '';
    const btn = document.getElementById('rseSaveBtn');

    // 💼 فئة رواتب → صرف راتب من المسار الرسمي
    if (isSalaryCat(category)) {
      const salaryId = parseInt(document.getElementById('rseSalarySelect')?.value);
      if (!salaryId) { showToast('اختر الراتب المراد صرفه — أو احسبه الأول من صفحة الموظفين', 'error'); return; }
      const chosen = (pendingSalaries || []).find(s => s.id === salaryId);
      btn.disabled = true;
      await guardDrawerThenRun(Number(chosen?.net_salary) || 0, async () => {
        try {
          await apiRequest(`elos-db://employee-salary-pay/${salaryId}`, {
            method: 'POST',
            body: JSON.stringify({ payment_method: 'cash', source: 'repair_shift' })
          });
          showToast(`✅ اتصرف راتب ${chosen?.employee_name || ''} (${window.fmt(chosen?.net_salary || 0)} ج.م) كاش من شفت الصيانة`, 'success');
          modal.remove();
          if (window.notifyWalletsChanged) try { notifyWalletsChanged(); } catch (e) {}
        } catch (e) {
          showToast(e.message || 'فشل صرف الراتب', 'error');
          btn.disabled = false;
        }
      });
      return;
    }

    const amount = parseFloat(document.getElementById('rseAmount')?.value) || 0;
    const description = document.getElementById('rseDescription')?.value?.trim() || null;
    if (amount <= 0) { showToast('أدخل مبلغ صحيح', 'error'); return; }
    if (!category) { showToast('اختر فئة المصروف', 'error'); return; }

    btn.disabled = true;
    await guardDrawerThenRun(amount, async () => {
      try {
        await apiRequest('elos-db://repairs/shift-expense', {
          method: 'POST',
          body: JSON.stringify({ amount, category, description })
        });
        showToast(`✅ اتسجل مصروف ${window.fmt(amount)} ج.م من شفت الصيانة`, 'success');
        modal.remove();
        if (window.notifyWalletsChanged) try { notifyWalletsChanged(); } catch (e) {}
      } catch (e) {
        showToast(e.message || 'فشل تسجيل المصروف', 'error');
        btn.disabled = false;
      }
    });
  };
};

// ═══════════════════════════════════════════════════════════════
// 🏭 دفع لمورد من يومية الصيانة (كاش بس — زي مصروف الصيانة)
//    السداد مش مصروف: بيقلل مستحق المورد وبيتخصم من كاش الدرج
// ═══════════════════════════════════════════════════════════════
window.openRepairSupplierPayModal = async function() {
  document.getElementById('repairSupplierPayModal')?.remove();

  let suppliers = [];
  try {
    const res = await apiRequest('elos-db://repairs/shift-suppliers');
    suppliers = Array.isArray(res) ? res : (res.rows || []);
  } catch (e) {
    showToast(e.message || 'فشل جلب الموردين', 'error');
    return;
  }
  if (!suppliers.length) { showToast('مفيش موردين ليهم مستحق في الفرع ده', 'info'); return; }

  const esc = window.escapeHtml;
  const owed = (s) => Number(s.stored_balance) || 0;
  const modal = document.createElement('div');
  modal.id = 'repairSupplierPayModal';
  modal.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,0.75);z-index:99999;display:flex;align-items:center;justify-content:center;';
  modal.innerHTML = `
    <div style="background:var(--card);border-radius:16px;padding:22px;width:92%;max-width:420px;max-height:90vh;overflow-y:auto;border:1px solid var(--line);box-shadow:0 20px 60px rgba(0,0,0,0.5);">
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:16px;border-bottom:1px solid var(--line);padding-bottom:12px;">
        <h3 style="margin:0;font-size:17px;font-weight:700;">🏭 دفع لمورد من يومية الصيانة</h3>
        <button type="button" id="rspClose" style="background:none;border:none;font-size:22px;cursor:pointer;color:var(--muted);">×</button>
      </div>
      <div id="rspFormSection">
        <div class="form-group">
          <label class="form-label">المورد</label>
          <input type="text" class="form-control" id="rspSearch" placeholder="ابحث باسم المورد أو التليفون..." autocomplete="off">
          <div id="rspSupplier" role="listbox" style="margin-top:8px;max-height:216px;overflow-y:auto;border:1px solid var(--line);border-radius:10px;"></div>
        </div>
        <div id="rspInfo" style="font-size:12px;line-height:1.8;color:var(--text-secondary);margin-top:8px;"></div>
        <div class="form-group" style="margin-top:10px;">
          <label class="form-label">المبلغ (كاش)</label>
          <div style="display:flex;gap:6px;">
            <input type="number" class="form-control" id="rspAmount" min="0" step="0.01" placeholder="0.00" style="flex:1;">
            <button type="button" class="btn btn-secondary" id="rspAllBtn">كل المستحق</button>
          </div>
        </div>
        <div class="form-group" style="margin-top:10px;">
          <label class="form-label">ملاحظة (اختياري)</label>
          <input type="text" class="form-control" id="rspNotes" placeholder="مثال: سداد فاتورة قطع شاشات...">
        </div>
        <div style="font-size:11px;color:var(--muted);margin-top:10px;line-height:1.6;">
          بيتخصم كاش من درج الصيانة وبيقلل مستحق المورد، وبيظهر في تقفيل اليومية كـ«سداد موردين».
        </div>
      </div>
      <div id="rspDangerSection" style="display:none;margin-top:12px;border:1px solid #ef4444;border-radius:12px;padding:12px;background:rgba(239,68,68,0.06);">
        <div style="font-weight:700;color:#ef4444;font-size:13px;margin-bottom:6px;">⚠️ خطر: يومية الصيانة هتبقى بالسالب</div>
        <div id="rspDangerText" style="font-size:12px;line-height:1.8;color:var(--text-secondary);"></div>
        <div style="margin-top:10px;">
          <label class="form-label" style="font-size:12px;">مبلغ السحب من الخزينة الرئيسية (كاش)</label>
          <input type="number" class="form-control" id="rspFundAmount" min="0" step="0.01">
          <div id="rspFundHint" style="font-size:11px;color:var(--muted);margin-top:4px;line-height:1.6;"></div>
        </div>
        <div style="display:flex;flex-direction:column;gap:6px;margin-top:10px;">
          <button type="button" class="btn btn-primary" id="rspFundBtn">🏦 اسحب من الخزينة وادفع</button>
          <button type="button" class="btn btn-secondary" id="rspForceBtn" style="border-color:#ef4444;color:#ef4444;">⚠️ كمّل والدرج بالسالب — على مسئوليتي</button>
          <button type="button" class="btn btn-secondary" id="rspBackBtn">رجوع</button>
        </div>
      </div>
      <div style="display:flex;gap:8px;margin-top:16px;" id="rspMainButtons">
        <button type="button" class="btn btn-primary" id="rspSaveBtn" style="flex:1;">تسجيل الدفع للمورد</button>
        <button type="button" class="btn btn-secondary" id="rspCancel">إلغاء</button>
      </div>
    </div>`;
  document.body.appendChild(modal);
  const $ = (id) => document.getElementById(id);
  const close = () => modal.remove();
  $('rspClose').onclick = close;
  $('rspCancel').onclick = close;

  let selectedId = null;
  const selected = () => suppliers.find(s => s.id === selectedId) || null;

  function renderInfo() {
    const s = selected();
    const amount = parseFloat($('rspAmount').value) || 0;
    if (!s) { $('rspInfo').innerHTML = ''; return; }
    const rest = owed(s) - amount;
    $('rspInfo').innerHTML =
      `المستحق للمورد دلوقتي: <b>${window.fmt(owed(s))} ج.م</b>` +
      (amount > 0 ? `<br>الباقي بعد السداد: <b style="color:${rest < -0.005 ? '#ef4444' : 'var(--success)'};">${window.fmt(Math.max(rest, 0))} ج.م</b>` +
        (rest < -0.005 ? '<br><span style="color:#ef4444;">المبلغ أكبر من المستحق للمورد.</span>' : '') : '');
  }

  function renderList() {
    const q = ($('rspSearch').value || '').trim().toLowerCase();
    const list = suppliers.filter(s => !q || String(s.name || '').toLowerCase().includes(q) || String(s.phone || '').includes(q));
    // صف لكل مورد: الاسم (وتحته التليفون) في ناحية والمستحق في الناحية التانية.
    // قبل كده كانت <select> عادية: الاسم والمبلغ في سطر واحد والمبالغ مش متحاذية.
    $('rspSupplier').innerHTML = list.length
      ? list.map((s, i) => {
          const on = s.id === selectedId;
          return `<button type="button" role="option" aria-selected="${on}" data-id="${s.id}" style="display:flex;align-items:center;justify-content:space-between;gap:12px;width:100%;padding:10px 12px;border:none;${i ? 'border-top:1px solid var(--line);' : ''}border-inline-start:3px solid ${on ? 'var(--primary, #3b82f6)' : 'transparent'};background:${on ? 'rgba(59,130,246,0.14)' : 'transparent'};color:inherit;font-family:inherit;text-align:start;cursor:pointer;">
            <span style="min-width:0;flex:1;">
              <span style="display:block;font-size:13px;font-weight:${on ? 700 : 600};white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${esc(s.name || '')}</span>
              ${s.phone ? `<span style="display:block;font-size:11px;color:var(--muted);direction:ltr;text-align:end;margin-top:2px;">${esc(String(s.phone))}</span>` : ''}
            </span>
            <span style="flex-shrink:0;text-align:end;">
              <span style="display:block;font-size:13px;font-weight:700;font-variant-numeric:tabular-nums;white-space:nowrap;">${window.fmt(owed(s))} <span style="font-size:11px;font-weight:400;color:var(--muted);">ج.م</span></span>
              <span style="display:block;font-size:10px;color:var(--muted);margin-top:2px;">مستحق</span>
            </span>
          </button>`;
        }).join('')
      : '<div style="padding:14px;text-align:center;font-size:12px;color:var(--muted);">مفيش مورد بالاسم ده</div>';
  }
  $('rspSearch').addEventListener('input', renderList);
  $('rspSupplier').addEventListener('click', (e) => {
    const row = e.target.closest('[data-id]');
    if (!row) return;
    selectedId = parseInt(row.dataset.id) || null;
    renderList();
    renderInfo();
    $('rspAmount').focus();
  });
  $('rspAmount').addEventListener('input', renderInfo);
  $('rspAmount').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); $('rspSaveBtn').click(); } });
  $('rspAllBtn').onclick = () => {
    const s = selected();
    if (!s) { showToast('اختر المورد الأول', 'error'); return; }
    $('rspAmount').value = owed(s).toFixed(elosDp());
    renderInfo();
  };
  renderList();
  $('rspSearch').focus();

  // ═══ ⚠️ حارس «اليومية بالسالب» — نفس منطق مودال المصروف ═══
  async function guardDrawerThenRun(amount, runPayout) {
    let cash = null;
    try { cash = await apiRequest('elos-db://repairs/shift-cash'); } catch (e) { cash = null; }
    const drawer = Number(cash?.drawer_cash);
    if (cash === null || !isFinite(drawer) || amount <= drawer + 0.005) { await runPayout(); return; }

    const safeCash = Number(cash.safe_cash) || 0;
    const shortfall = Math.max(0, Math.ceil((amount - drawer) * elosScale()) / elosScale());

    $('rspMainButtons').style.display = 'none';
    $('rspFormSection').style.display = 'none';
    const danger = $('rspDangerSection');
    danger.style.display = '';
    $('rspDangerText').innerHTML =
      `كاش يومية الصيانة دلوقتي: <b>${window.fmt(drawer)} ج.م</b><br>` +
      `المطلوب دفعه للمورد: <b>${window.fmt(amount)} ج.م</b><br>` +
      `لو كمّلت من غير تمويل، الدرج هيقفل على: <b style="color:#ef4444;">${window.fmt(drawer - amount)} ج.م</b>`;

    const fundInput = $('rspFundAmount');
    fundInput.value = shortfall.toFixed(elosDp());
    const fundBtn = $('rspFundBtn');
    const canFund = safeCash >= shortfall - 0.005;
    $('rspFundHint').innerHTML = `المتاح في محفظة <b>الكاش</b> بالخزينة الرئيسية: <b>${window.fmt(safeCash)} ج.م</b>` +
      (canFund ? '' : '<br><span style="color:#ef4444;">مش كافي لتغطية الفرق — المحافظ الإلكترونية والبنك مش بيموّلوا درج كاش.</span>');
    if (!canFund) { fundBtn.disabled = true; fundBtn.style.opacity = '0.5'; }

    $('rspBackBtn').onclick = () => {
      danger.style.display = 'none';
      $('rspFormSection').style.display = '';
      $('rspMainButtons').style.display = 'flex';
      $('rspSaveBtn').disabled = false;
    };
    $('rspForceBtn').onclick = async () => {
      $('rspForceBtn').disabled = true;
      await runPayout();
    };
    fundBtn.onclick = async () => {
      const fundAmount = parseFloat(fundInput.value) || 0;
      if (fundAmount < shortfall - 0.005) { showToast(`مبلغ التمويل أقل من الفرق المطلوب (${window.fmt(shortfall)} ج.م)`, 'error'); return; }
      if (fundAmount > safeCash + 0.005) { showToast('المبلغ أكبر من كاش الخزينة المتاح', 'error'); return; }
      fundBtn.disabled = true;
      try {
        await apiRequest('elos-db://repairs/shift-fund', { method: 'POST', body: JSON.stringify({ amount: fundAmount }) });
        showToast(`🏦 اتسحب ${window.fmt(fundAmount)} ج.م من الخزينة لتمويل اليومية`, 'success');
        await runPayout();
      } catch (e) {
        showToast(e.message || 'فشل التمويل من الخزينة', 'error');
        fundBtn.disabled = false;
      }
    };
  }

  $('rspSaveBtn').onclick = async () => {
    const s = selected();
    const amount = parseFloat($('rspAmount').value) || 0;
    const notes = $('rspNotes').value.trim() || null;
    if (!s) { showToast('اختر المورد', 'error'); return; }
    if (amount <= 0) { showToast('أدخل مبلغ صحيح', 'error'); return; }
    if (amount > owed(s) + 0.005) { showToast(`المبلغ أكبر من المستحق للمورد (${window.fmt(owed(s))} ج.م)`, 'error'); return; }

    const btn = $('rspSaveBtn');
    btn.disabled = true;
    await guardDrawerThenRun(amount, async () => {
      try {
        const res = await apiRequest('elos-db://repairs/shift-supplier-payment', {
          method: 'POST',
          body: JSON.stringify({ supplier_id: s.id, amount, notes })
        });
        const after = res && res.balance_after != null ? Number(res.balance_after) : owed(s) - amount;
        showToast(`✅ اتسدد ${window.fmt(amount)} ج.م للمورد ${res?.supplier_name || s.name} — الباقي عليه ${window.fmt(Math.max(after, 0))} ج.م`, 'success');
        modal.remove();
        if (window.notifyWalletsChanged) try { notifyWalletsChanged(); } catch (e) {}
      } catch (e) {
        showToast(e.message || 'فشل سداد المورد', 'error');
        btn.disabled = false;
      }
    });
  };
};

window.openTechCommissionPayModal = async function() {
  document.getElementById('techCommissionPayModal')?.remove();

  let rows = [];
  try {
    const res = await apiRequest('elos-db://repairs/pending-commissions');
    rows = res.rows || [];
  } catch (e) {
    showToast(e.message || 'فشل جلب العمولات المستحقة', 'error');
    return;
  }
  if (!rows.length) { showToast('مفيش عمولات فنيين مستحقة للصرف حالياً', 'info'); return; }

  // تجميع حسب الفني
  const byEmp = {};
  rows.forEach(r => {
    if (!byEmp[r.employee_id]) byEmp[r.employee_id] = { name: r.employee_name, rows: [] };
    byEmp[r.employee_id].rows.push(r);
  });
  const empIds = Object.keys(byEmp);

  const modal = document.createElement('div');
  modal.id = 'techCommissionPayModal';
  modal.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,0.75);z-index:99999;display:flex;align-items:center;justify-content:center;';
  modal.innerHTML = `
    <div style="background:var(--card);border-radius:16px;padding:22px;width:92%;max-width:480px;max-height:85vh;overflow-y:auto;border:1px solid var(--line);box-shadow:0 20px 60px rgba(0,0,0,0.5);">
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:16px;border-bottom:1px solid var(--line);padding-bottom:12px;">
        <h3 style="margin:0;font-size:17px;font-weight:700;">🤝 صرف عمولة فني كاش</h3>
        <button type="button" onclick="document.getElementById('techCommissionPayModal').remove()" style="background:none;border:none;font-size:22px;cursor:pointer;color:var(--muted);">×</button>
      </div>
      <div class="form-group">
        <label class="form-label">الفني</label>
        <select class="form-control" id="tcpEmployee">
          ${empIds.map(id => {
            const e = byEmp[id];
            const t = e.rows.reduce((s, r) => s + (r.commission_amount || 0), 0);
            return `<option value="${id}">${window.escapeHtml(e.name)} — مستحق ${window.fmt(t)} ج.م (${e.rows.length} عمولة)</option>`;
          }).join('')}
        </select>
      </div>
      <div id="tcpRows" style="margin-top:12px;display:flex;flex-direction:column;gap:6px;max-height:300px;overflow-y:auto;"></div>
      <div style="display:flex;justify-content:space-between;margin-top:12px;padding-top:10px;border-top:1px solid var(--line);font-size:14px;">
        <span style="color:var(--muted);">إجمالي الصرف</span>
        <strong id="tcpTotal" style="color:var(--success);">0.00 ج.م</strong>
      </div>
      <div style="font-size:11px;color:var(--muted);margin-top:8px;line-height:1.6;">
        العمولات المصروفة هنا بتتعلم «مصروفة» فوراً — مش هتتحسب تاني في كشف راتب الفني.
      </div>
      <div style="display:flex;gap:8px;margin-top:14px;">
        <button type="button" class="btn btn-primary" id="tcpPayBtn" style="flex:1;background:var(--success);">صرف كاش</button>
        <button type="button" class="btn btn-secondary" onclick="document.getElementById('techCommissionPayModal').remove()">إلغاء</button>
      </div>
    </div>`;
  document.body.appendChild(modal);

  const renderRows = () => {
    const empId = document.getElementById('tcpEmployee').value;
    const list = (byEmp[empId]?.rows) || [];
    document.getElementById('tcpRows').innerHTML = list.map(r => `
      <label style="display:flex;align-items:center;gap:8px;padding:7px 10px;background:var(--bg-hover);border:1px solid var(--line);border-radius:8px;cursor:pointer;font-size:12px;">
        <input type="checkbox" class="tcp-row-check" value="${r.id}" data-amount="${r.commission_amount || 0}" checked>
        <span style="flex:1;">${r.entry_type === 'reward' ? '🎁 مكافأة' : 'تذكرة'} ${window.escapeHtml(r.ticket_no || '')}
          <span style="color:var(--muted);font-size:11px;">— ${String(r.created_at || '').slice(0, 10)}</span></span>
        <strong>${window.fmt(r.commission_amount || 0)} ج.م</strong>
      </label>`).join('');
    updateTotal();
    document.querySelectorAll('.tcp-row-check').forEach(cb => cb.addEventListener('change', updateTotal));
  };
  const updateTotal = () => {
    let t = 0;
    document.querySelectorAll('.tcp-row-check:checked').forEach(cb => { t += parseFloat(cb.dataset.amount) || 0; });
    document.getElementById('tcpTotal').textContent = `${window.fmt(t)} ج.م`;
  };
  document.getElementById('tcpEmployee').addEventListener('change', renderRows);
  renderRows();

  document.getElementById('tcpPayBtn').onclick = async () => {
    const empId = parseInt(document.getElementById('tcpEmployee').value);
    const ids = [...document.querySelectorAll('.tcp-row-check:checked')].map(cb => parseInt(cb.value));
    if (!ids.length) { showToast('اختر عمولة واحدة على الأقل', 'error'); return; }

    const btn = document.getElementById('tcpPayBtn');
    btn.disabled = true;
    try {
      const res = await apiRequest('elos-db://repairs/pay-tech-commission', {
        method: 'POST',
        body: JSON.stringify({ employee_id: empId, commission_ids: ids })
      });
      showToast(`✅ اتصرف ${window.fmt(res.total)} ج.م عمولات (${res.count}) كاش`, 'success');
      modal.remove();
      if (window.notifyWalletsChanged) try { notifyWalletsChanged(); } catch (e) {}
    } catch (e) {
      showToast(e.message || 'فشل صرف العمولة', 'error');
      btn.disabled = false;
    }
  };
};

// ═══════════════════════════════════════════════════════════════
// 💬 WHATSAPP STATUS - إرسال حالة الجهاز واتساب
// ═══════════════════════════════════════════════════════════════
const WA_DEFAULT_TEMPLATE_REPAIR = `السلام عليكم {customer_name}
من {company_name}

تحديث حالة جهازك:
📱 الجهاز: {device}
🔖 رقم التذكرة: {ticket_no}
📌 الحالة: {status}
🔧 النتيجة: {repair_result}
💰 التكلفة: {total_cost} ج.م
🏷️ الخصم: {discount} ج.م
✅ بعد الخصم: {final_total} ج.م
🛡️ الضمان: {warranty}

شكراً لثقتكم 🙏`;

// النسخة القديمة من الافتراضي — اللي محفوظ عنده القالب ده بالحرف (يعني عمره ما عدّله)
// بياخد الافتراضي الجديد أوتوماتيك؛ أي قالب متخصص بيتساب زي ما هو.
// ⚠️ السلسلة كلها (الأول / الخصم فوق / من غير الضمان) في js/repair-warranty-text.js
//    (ElosRepairWarranty.PREV_DEFAULTS) — ده أول حلقة فيها ومتثبّت في print-golden
const WA_LEGACY_TEMPLATE_REPAIR = `السلام عليكم {customer_name}
من {company_name}

تحديث حالة جهازك:
📱 الجهاز: {device}
🔖 رقم التذكرة: {ticket_no}
📌 الحالة: {status}
💰 التكلفة: {total_cost} ج.م

شكراً لثقتكم 🙏`;

// 🧵 افتراضي نشاط الخياطة (نفس المتغيّرات) — القالب المحفوظ للمحل بيغلب زي زمان
const WA_DEFAULT_TEMPLATE_REPAIR_SEWING = `السلام عليكم {customer_name}
من {company_name}

تحديث حالة ماكينتك:
🧵 الماكينة: {device}
🔖 رقم التذكرة: {ticket_no}
📌 الحالة: {status}
🔧 النتيجة: {repair_result}
💰 التكلفة: {total_cost} ج.م
🏷️ الخصم: {discount} ج.م
✅ بعد الخصم: {final_total} ج.م
🛡️ الضمان: {warranty}

شكراً لثقتكم 🙏`;
// 🛡️ 2026-11: سطر «الضمان: {warranty}» اتضاف للافتراضي — بيتشال لوحده لو التذكرة
//    مفيهاش مدة متحددة. الافتراضيات اللي قبله (من غير الضمان، والخصم فوق قبل
//    2026-10-16، والأول خالص) في ElosRepairWarranty.PREV_DEFAULTS — المحفوظ بالحرف بيترقّى.

function waDefaultRepairTemplate() {
  return window.ELOS_INDUSTRY && ELOS_INDUSTRY.current() === 'sewing'
    ? WA_DEFAULT_TEMPLATE_REPAIR_SEWING : WA_DEFAULT_TEMPLATE_REPAIR;
}

async function sendWhatsAppStatus() {
  // 📝 سبب النتيجة لسه بيتحفظ (blur من الخانة لما دوست الزرار) — استنى
  //    عشان الرسالة تطلع بآخر سبب مكتوب
  try { await _rrSaveChain; } catch (_) { /* الحفظ نفسه بيعرض خطأه */ }
  if (!currentTicket) {
    showToast('لا توجد تذكرة مفتوحة', 'error');
    return;
  }

  const ticket = currentTicket;
  const phone = ticket.customer_phone ? ticket.customer_phone.replace(/[^0-9]/g, '') : '';

  if (!phone) {
    showToast('لا يوجد رقم هاتف للعميل', 'error');
    return;
  }

  const shopName = getShopName();
  const statusLabel = STATUS_CONFIG[ticket.status]?.label || ticket.status;
  const device = deviceLabel(ticket) || (window.ELOS_INDUSTRY && ELOS_INDUSTRY.current() === 'sewing' ? 'الماكينة' : 'الجهاز');
  const ticketNo = ticket.ticket_no || ticket.id;

  // جلب بيانات المدفوعات
  let totalPaid = 0, remaining = 0, finalTotal = 0;
  try {
    const payments = await apiRequest(`elos-db://repairs/${ticket.id}/payments`);
    totalPaid = Number(payments.total_paid || 0);
    remaining = Number(payments.remaining || 0);
    finalTotal = Number(payments.final_total || 0);
  } catch (e) {
    finalTotal = -1; // بيتحسب تحت من التكلفة ناقص الخصم
  }

  // تحميل القالب من الإعدادات
  const settings = JSON.parse(localStorage.getItem('appSettings') || '{}');
  // المحفوظ = افتراضي قديم بالحرف (عمره ما اتعدّل) → رقّيه للجديد
  let template = ElosRepairWarranty.resolveTemplate(settings.waRepairTemplate, waDefaultRepairTemplate());

  // 🏁 نتيجة الصيانة — **القيمة اللي الفني كتبها بتغلب** الاشتقاق.
  //    الاشتقاق من الحالة بيكدب في حالة شائعة: جهاز ماتصلحش والعميل
  //    استلمه — الحالة `delivered` فالرسالة كانت بتقول «تم التصليح».
  //    و`repair_result` فاضي = التذاكر القديمة تفضل شغالة زي ما هي.
  //    ومع «لم يتم التصليح» / «العميل رفض الإصلاح» السبب بيتلزق على نفس
  //    القيمة («… — السبب: …») فكل قالب بيطلّعه من غير متغيّر جديد.
  const repairResult = ElosRepairWarranty.repairResultText(ticket);

  // 💸 خصم التذكرة بالجنيه (نسبة أو مبلغ ثابت على التكلفة)
  const _discBase = Number(ticket.total_cost || ticket.package_price || 0);
  const _discVal = Number(ticket.discount_value || 0);
  let discountAmount = 0;
  if (ticket.discount_type === 'percentage' && _discVal > 0) discountAmount = _discBase * Math.min(_discVal, 100) / 100;
  else if (ticket.discount_type === 'fixed' && _discVal > 0) discountAmount = Math.min(_discBase, _discVal);

  if (finalTotal < 0) { finalTotal = Math.max(0, _discBase - discountAmount); remaining = finalTotal; }
  // 💰 {total_cost} = التكلفة **قبل** الخصم و{final_total} = بعده — كان {total_cost}
  //    بعد الخصم، فـ«التكلفة 700 / خصم 100» والعميل مش حاسس بالخصم (2026-10-16)
  const costBeforeDiscount = finalTotal + discountAmount;

  // «لو موجود»: مفيش خصم → سطر {discount} و{final_total} بيتشالوا (الصافي = التكلفة)
  // 🛡️ {warranty} من المدة المتسجّلة على التذكرة بس (مش الافتراضي) — فاضية → السطر بيتشال
  const warrantyText = ElosRepairWarranty.waWarrantyText(ticket);
  template = ElosRepairWarranty.dropTemplateLines(template, [
    ...(discountAmount <= 0 ? ['{discount}', '{final_total}'] : []),
    ...(!warrantyText ? ['{warranty}'] : [])
  ]);

  // استبدال المتغيرات
  const vars = {
    '{customer_name}': ticket.customer_name || '',
    '{ticket_no}': ticketNo,
    '{company_name}': shopName,
    '{device}': device,
    '{device_brand}': ticket.device_brand || '',
    '{device_model}': ticket.device_model || '',
    '{status}': statusLabel,
    '{repair_result}': repairResult,
    '{discount}': discountAmount > 0 ? (window.fmt ? window.fmt(discountAmount) : discountAmount.toString()) : '0',
    '{total_cost}': costBeforeDiscount > 0 ? (window.fmt ? window.fmt(costBeforeDiscount) : costBeforeDiscount.toString()) : '0',
    '{final_total}': finalTotal > 0 ? (window.fmt ? window.fmt(finalTotal) : finalTotal.toString()) : '0',
    '{remaining}': remaining > 0 ? (window.fmt ? window.fmt(remaining) : remaining.toString()) : '0',
    '{paid}': totalPaid > 0 ? (window.fmt ? window.fmt(totalPaid) : totalPaid.toString()) : '0',
    '{issue}': ticket.issue_description || '',
    '{tech_name}': ticket.assigned_tech_name || '',
    '{date}': new Date().toLocaleDateString('ar-EG-u-nu-latn'),
    '{track_link}': repairTrackUrl(ticket),
    '{warranty}': warrantyText,
  };

  let message = template;
  // 🔗 رابط المتابعة: لو الميزة مفعّلة والقالب مفيهوش {track_link} نضيفه سطر قبل الختام
  const _trackLink = repairTrackUrl(ticket);
  if (_trackLink && !template.includes('{track_link}')) {
    message = message.replace(/\n\s*شكراً لثقتكم/, '\n🔗 تابع حالة جهازك: ' + _trackLink + '\n\nشكراً لثقتكم');
    if (!message.includes(_trackLink)) message += '\n🔗 تابع حالة جهازك: ' + _trackLink;
  }
  for (const [key, val] of Object.entries(vars)) {
    message = message.replace(new RegExp(key.replace(/[{}]/g, '\\$&'), 'g'), val);
  }

  // استبدال رمز العملة في نص الرسالة حسب العملة المختارة
  try { var _curMsg = (JSON.parse(localStorage.getItem('appSettings') || '{}').currency || '').trim(); if (_curMsg && _curMsg !== 'ج.م') message = message.replace(/ج\.م/g, _curMsg); } catch (e) {}

  // إرسال موحّد: خدمة Baileys لو مفعّلة (أوتوماتيكي من رقم المحل) وإلا wa.me
  await window.elosSendWhatsApp({ phone, text: message, customerName: ticket.customer_name || '', ref: String(ticketNo) });
}
window.sendWhatsAppStatus = sendWhatsAppStatus;

// ═══════════════════════════════════════════════════════════════
// ⚡ QUICK STATUS CHANGE - تغيير الحالة بضغطة واحدة
// ═══════════════════════════════════════════════════════════════
async function quickChangeStatus(newStatus) {
  Logger.log('[QUICK STATUS] quickChangeStatus called with:', newStatus);

  if (currentRepairId === null) {
    if (typeof showToast === 'function') {
      showToast('لا توجد تذكرة مفتوحة', 'error');
    }
    return;
  }

  // Get current status
  const statusSelect = document.getElementById('changeStatusSelect');
  const currentStatus = statusSelect?.value;

  // Don't allow changing to same status
  if (currentStatus === newStatus) {
    if (typeof showToast === 'function') {
      showToast('التذكرة بالفعل في هذه الحالة', 'info');
    }
    return;
  }

  // 🚫 الإلغاء بضغطة واحدة لازم تأكيد — المسار العادي بيلغي على طول لو مفيش مدفوع
  if (newStatus === 'cancelled') {
    const ok = typeof showConfirm === 'function'
      ? await showConfirm('إلغاء التذكرة؟\nالجهاز هيتعلّم «ملغي / لم يتم الإصلاح»، ولو فيه مدفوع هتختار تسترده ولا لأ.', 'إلغاء التذكرة', 'رجوع', 'warning')
      : confirm('إلغاء التذكرة؟');
    if (!ok) return;
  }

  // For delivered/cancelled status, use the normal flow (needs confirmation/refund handling)
  if (newStatus === 'delivered' || newStatus === 'cancelled') {
    // Set the select value and trigger normal change
    if (statusSelect) {
      statusSelect.value = newStatus;
    }
    await changeRepairStatus();
    return;
  }

  // For other statuses, change directly
  try {
    // Disable buttons during change
    const quickButtons = document.querySelectorAll('.quick-status-btn');
    quickButtons.forEach(btn => btn.disabled = true);

    await executeStatusChange(newStatus, 'تغيير سريع');

    if (typeof showToast === 'function') {
      const statusLabels = {
        'received': 'مستلم',
        'diagnosing': 'قيد الفحص',
        'waiting_approval': 'انتظار الموافقة',
        'in_repair': 'تحت الصيانة',
        'ready': 'جاهز للتسليم',
        'delivered': 'تم التسليم'
      };
      showToast(`✓ تم تغيير الحالة إلى "${statusLabels[newStatus] || newStatus}"`, 'success', 2000);
    }

    // Update quick status buttons
    updateQuickStatusButtons(newStatus);

  } catch (error) {
    Logger.error('[QUICK STATUS] Error:', error);
    if (typeof showToast === 'function') {
      showToast(error.message || 'فشل في تغيير الحالة', 'error');
    }
  } finally {
    // Re-enable buttons
    const quickButtons = document.querySelectorAll('.quick-status-btn');
    quickButtons.forEach(btn => btn.disabled = false);
    updateQuickStatusButtons(document.getElementById('changeStatusSelect')?.value);
  }
}
window.quickChangeStatus = quickChangeStatus;

// ═══════════════════════════════════════════════════════════════
// 🔄 UPDATE QUICK STATUS BUTTONS - تحديث أزرار الحالة السريعة
// ═══════════════════════════════════════════════════════════════
function updateQuickStatusButtons(currentStatus) {
  const buttons = document.querySelectorAll('.quick-status-btn');

  buttons.forEach(btn => {
    const btnStatus = btn.getAttribute('data-status');
    btn.classList.remove('current-status');
    btn.disabled = false;

    // Mark current status button
    if (btnStatus === currentStatus) {
      btn.classList.add('current-status');
    }

    // Disable buttons based on workflow (optional - can be removed if free flow is preferred)
    // For now, we allow free status changes
  });

  // ⏸️ «إيقاف الإصلاح» بيظهر بس قبل ما الشغل يخلص
  const holdBtn = document.getElementById('quickHoldBtn');
  if (holdBtn) holdBtn.style.display = ['received', 'diagnosing', 'in_repair'].includes(currentStatus) ? '' : 'none';
  renderRepairHold();

  // Hide quick status section if ticket is delivered or cancelled
  const quickSection = document.getElementById('quickStatusSection');
  if (quickSection) {
    if (currentStatus === 'delivered' || currentStatus === 'cancelled' || currentStatus === 'refunded') {
      quickSection.style.display = 'none';
    } else {
      quickSection.style.display = 'block';
    }
  }
}
window.updateQuickStatusButtons = updateQuickStatusButtons;

// ═══════════════════════════════════════════════════════════════
// ⏸️ إيقاف الإصلاح لموافقة العميل (Migration 177)
//   أثناء الشغل بتطلع مشكلة غير المتفق عليها: الفني بيوقف ويكتب السبب
//   + تكلفة إضافية مقترحة → «انتظار الموافقة». العميل يوافق (الإضافة
//   بتتجمع على الإجمالي)، أو يرفض (كمّل على الاتفاق)، أو تتلغي.
//   السيرفر بيمسح الإيقاف أول ما التذكرة تخرج من انتظار الموافقة.
// ═══════════════════════════════════════════════════════════════
function repairOnHold(t) {
  return !!(t && t.hold_reason && t.status === 'waiting_approval');
}

function repairHoldBadge(t, where) {
  if (!repairOnHold(t)) return '';
  const full = String(t.hold_reason || '');
  const short = full.length > 40 ? full.slice(0, 40) + '…' : full;
  const extra = Number(t.hold_extra) || 0;
  const extraTxt = extra > 0 ? ` (+${window.fmt ? window.fmt(extra, 2) : extra})` : '';
  const badge = `<span class="status-badge pending" title="${window.escapeHtml(full)}" style="font-size:10px; background:rgba(245,158,11,0.15); color:#f59e0b; border:1px solid rgba(245,158,11,0.35);">⏸ متوقف: ${window.escapeHtml(short)}${extraTxt}</span>`;
  if (where === 'inline') return ' ' + badge;
  if (where === 'kanban') return `<div class="kanban-card-flag">${badge}</div>`;
  return `<div style="margin-top:3px;">${badge}</div>`;
}

function renderRepairHold() {
  const panel = document.getElementById('repairHoldPanel');
  if (!panel) return;
  const t = currentTicket;
  if (!repairOnHold(t)) { panel.style.display = 'none'; panel.innerHTML = ''; return; }
  const m = (v) => (window.fmt ? window.fmt(v, 2) : Number(v).toFixed(2)) + ' ج.م';
  const extra = Number(t.hold_extra) || 0;
  const base = Number(t.total_cost != null ? t.total_cost : t.package_price) || 0;
  panel.style.display = '';
  panel.innerHTML = `
    <div style="padding:14px; border-radius:10px; background:rgba(245,158,11,0.10); border:1px solid rgba(245,158,11,0.4);">
      <div style="display:flex; align-items:center; gap:8px; font-weight:700; color:#f59e0b; margin-bottom:6px;">
        <i data-lucide="pause-circle" style="width:18px;height:18px;"></i> الإصلاح متوقف — مستني موافقة العميل
      </div>
      <div style="font-size:13px; margin-bottom:4px;"><b>السبب:</b> ${window.escapeHtml(t.hold_reason)}</div>
      ${extra > 0 ? `<div style="font-size:13px; margin-bottom:4px;"><b>التكلفة الإضافية:</b> ${m(extra)} — الإجمالي لو وافق: <b>${m(base + extra)}</b></div>` : ''}
      <div style="font-size:11px; color:var(--text-secondary); margin-bottom:10px;">${window.escapeHtml(t.hold_by || '')}${t.hold_at ? ' • ' + window.escapeHtml(String(t.hold_at).slice(0, 16)) : ''}</div>
      <div style="display:flex; flex-wrap:wrap; gap:8px;">
        <button type="button" class="btn btn-success btn-sm" onclick="resolveRepairHold('approve')">✔ العميل وافق، كمّل${extra > 0 ? ` (+${m(extra)})` : ''}</button>
        <button type="button" class="btn btn-secondary btn-sm" onclick="resolveRepairHold('continue')">↩ رفض الإضافة — كمّل على الاتفاق</button>
        <button type="button" class="btn btn-danger btn-sm" onclick="quickChangeStatus('cancelled')">🚫 رفض — إلغاء التذكرة</button>
        <button type="button" class="btn btn-secondary btn-sm" onclick="sendRepairHoldWhatsApp()">💬 ابعت للعميل واتساب</button>
      </div>
    </div>`;
  window.refreshLucideIcons?.();
}
window.renderRepairHold = renderRepairHold;

window.openRepairHoldModal = function() {
  if (currentRepairId == null || !currentTicket) return;
  document.getElementById('repairHoldModal')?.remove();
  const modal = document.createElement('div');
  modal.id = 'repairHoldModal';
  modal.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,0.75);z-index:99999;display:flex;align-items:center;justify-content:center;';
  modal.innerHTML = `
    <div style="background:var(--card);border-radius:16px;padding:22px;width:92%;max-width:440px;border:1px solid var(--border);box-shadow:0 20px 60px rgba(0,0,0,0.5);">
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:14px;">
        <h3 style="margin:0;font-size:17px;font-weight:700;">⏸ إيقاف الإصلاح</h3>
        <button type="button" onclick="document.getElementById('repairHoldModal').remove()" style="background:none;border:none;font-size:22px;cursor:pointer;color:var(--text-secondary);">×</button>
      </div>
      <div style="font-size:12px;color:var(--text-secondary);margin-bottom:12px;">ظهرت مشكلة غير المتفق عليها؟ التذكرة هتتنقل «انتظار الموافقة» لحد ما العميل يرد.</div>
      <div class="form-group">
        <label class="form-label">السبب / المشكلة الجديدة <span style="color:var(--danger)">*</span></label>
        <textarea id="repairHoldReason" class="form-control" rows="3" maxlength="300" placeholder="مثال: ظهر عطل في الشاحن غير الشاشة المتفق عليها"></textarea>
      </div>
      <div class="form-group">
        <label class="form-label">التكلفة الإضافية المقترحة (اختياري)</label>
        <input type="number" id="repairHoldExtra" class="form-control" min="0" step="0.01" placeholder="0">
      </div>
      <div style="display:flex;gap:8px;justify-content:flex-start;margin-top:14px;">
        <button type="button" class="btn btn-primary" id="repairHoldSubmit">⏸ إيقاف</button>
        <button type="button" class="btn btn-secondary" onclick="document.getElementById('repairHoldModal').remove()">رجوع</button>
      </div>
    </div>`;
  document.body.appendChild(modal);
  setTimeout(() => document.getElementById('repairHoldReason')?.focus(), 50);
  document.getElementById('repairHoldSubmit').onclick = async () => {
    const reason = document.getElementById('repairHoldReason').value.trim();
    const extraRaw = document.getElementById('repairHoldExtra').value.trim();
    const extra = extraRaw === '' ? 0 : Number(extraRaw);
    if (!reason) { showToast('اكتب السبب', 'error'); document.getElementById('repairHoldReason').focus(); return; }
    if (!Number.isFinite(extra) || extra < 0) { showToast('التكلفة الإضافية غير صحيحة', 'error'); return; }
    const btn = document.getElementById('repairHoldSubmit');
    btn.disabled = true;
    await executeStatusChange('waiting_approval', `⏸ ${reason}`, { hold_reason: reason, hold_extra: extra });
    modal.remove();
    updateQuickStatusButtons(currentTicket?.status);
    if (repairOnHold(currentTicket)) {
      const send = typeof showConfirm === 'function'
        ? await showConfirm('تبعت للعميل واتساب بالمشكلة والتكلفة الإضافية؟', '💬 ابعت', 'بعدين', 'info')
        : false;
      if (send) await sendRepairHoldWhatsApp();
    }
  };
};

window.resolveRepairHold = async function(decision) {
  if (!repairOnHold(currentTicket)) return;
  const extra = Number(currentTicket.hold_extra) || 0;
  if (decision === 'approve' && extra > 0) {
    const base = Number(currentTicket.total_cost != null ? currentTicket.total_cost : currentTicket.package_price) || 0;
    const ok = typeof showConfirm === 'function'
      ? await showConfirm(`العميل وافق؟\nهيتضاف ${window.fmt(extra, 2)} على الإجمالي ويبقى ${window.fmt(base + extra, 2)}، والتذكرة ترجع «تحت الصيانة».`, 'وافق، كمّل', 'رجوع', 'info')
      : true;
    if (!ok) return;
  }
  await executeStatusChange('in_repair', null, { hold_decision: decision === 'approve' ? 'approve' : 'continue' });
  updateQuickStatusButtons(currentTicket?.status);
  // الإجمالي اتغيّر على السيرفر — خانات التكلفة والمدفوع/المتبقي
  if (decision === 'approve' && typeof loadTicketPayments === 'function') {
    try { await loadTicketPayments(currentRepairId); } catch (_) {}
  }
};

window.sendRepairHoldWhatsApp = async function() {
  const t = currentTicket;
  if (!repairOnHold(t)) return;
  const phone = t.customer_phone || t.client_phone || '';
  if (!phone) { showToast('مفيش رقم موبايل للعميل', 'error'); return; }
  const m = (v) => window.fmt(v, 2) + ' ' + (window.currencyLabel ? window.currencyLabel() : 'ج.م');
  const extra = Number(t.hold_extra) || 0;
  let total = Number(t.total_cost != null ? t.total_cost : t.package_price) || 0;
  try {
    const pay = await apiRequest(`elos-db://repairs/${t.id}/payments`);
    if (pay && pay.final_total != null) total = Number(pay.final_total) || total;
  } catch (_) {}
  const lines = [
    `أهلاً ${t.customer_name || ''} 👋`,
    `بخصوص جهازك ${deviceLabel(t)} (تذكرة #${t.ticket_no || t.id}):`,
    `أثناء الإصلاح ظهرت مشكلة جديدة غير المتفق عليها:`,
    `• ${t.hold_reason}`
  ];
  if (extra > 0) {
    lines.push(`التكلفة الإضافية: ${m(extra)}`);
    lines.push(`الإجمالي بعد الإضافة: ${m(total + extra)}`);
  }
  const _wt = ElosRepairWarranty.waWarrantyText(t);   // 🛡️ بس لو التذكرة عليها ضمان متحدد
  if (_wt) lines.push(`🛡️ الضمان: ${_wt}`);
  lines.push('', 'من فضلك رد علينا بالموافقة عشان نكمّل الإصلاح 🙏');
  const link = repairTrackUrl(t);
  if (link) lines.push('', `تابع حالة جهازك: ${link}`);
  lines.push('', '{{WA_CLOSING}}');
  await window.elosSendWhatsApp({ phone, text: lines.join('\n'), customerName: t.customer_name, ref: `repair-hold-${t.id}` });
};

// ═══════════════════════════════════════════════════════════════
// 🛡️ ضمان الصيانة
//   المدة ممكن تتحدد من الاستلام أو من التفاصيل في أي وقت، ووقت التسليم
//   بتتأكد (فاضية = الافتراضي من الإعدادات repairWarrantyDays) وبتبدأ من
//   delivered_at. قبل التسليم الورق والواتساب بيقولوا «N يوم من تاريخ التسليم»
//   من غير تاريخ انتهاء، وبس لو التذكرة عليها مدة صريحة (ticketWarrantyPrint).
// ═══════════════════════════════════════════════════════════════
let pendingDeliveryWarranty = null;   // المدة اللي اتختارت في مودال التسليم

function defaultWarrantyDays() {
  try {
    const n = parseInt(JSON.parse(localStorage.getItem('appSettings') || '{}').repairWarrantyDays || '0', 10);
    return n > 0 && n <= 3650 ? n : 0;
  } catch (_) { return 0; }
}
function ticketWarrantyDays(t) {
  // الملغية مالهاش ضمان (مفيش إصلاح اتعمل)
  if (t && (t.cancel_pending || ['cancelled', 'canceled', 'refunded'].includes(t.status))) return 0;
  if (t && t.warranty_days != null && t.warranty_days !== '') return parseInt(t.warranty_days, 10) || 0;
  return defaultWarrantyDays();
}
function _warrantyLocalDate(s) {
  if (!s) return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(s));
  return m ? new Date(+m[1], +m[2] - 1, +m[3]) : null;
}
function fmtWarrantyDate(d) {
  if (!d) return '';
  const p = (n) => String(n).padStart(2, '0');
  return `${p(d.getDate())}/${p(d.getMonth() + 1)}/${d.getFullYear()}`;
}
// { days, until, daysLeft, active, delivered } — until = يوم التسليم (أو النهارده لو لسه) + المدة
function ticketWarrantyInfo(t) {
  const days = ticketWarrantyDays(t);
  if (!days) return { days: 0 };
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const base = _warrantyLocalDate(t && t.delivered_at) || today;
  const until = new Date(base.getFullYear(), base.getMonth(), base.getDate() + days);
  const daysLeft = Math.round((until - today) / 86400000);
  return { days, until, daysLeft, active: daysLeft >= 0, delivered: !!(t && t.delivered_at) };
}
// شيب صغير للجدول/الكانبان: المتسلّمة اللي ضمانها لسه ساري بس (المدة المتسجّلة
// فعلاً — مش الافتراضي، عشان التذاكر القديمة ماتبانش في الضمان)
function ticketWarrantyChip(t) {
  if (!t || t.status !== 'delivered' || t.warranty_days == null || t.warranty_days === '') return '';
  const i = ticketWarrantyInfo(t);
  if (!i.days || !i.active) return '';
  return `<span class="status-badge" title="ضمان ${i.days} يوم — لحد ${fmtWarrantyDate(i.until)}" style="font-size:10px;background:rgba(5,150,105,.12);color:#059669;">🛡️ باقي ${i.daysLeft} يوم</span>`;
}
function warrantyUntilStr(t) {
  const i = ticketWarrantyInfo(t);
  return i.days ? fmtWarrantyDate(i.until) : '';
}
// 🖨️ الضمان على الورق: { days, until, fromDelivery }
//   متسلّمة → زي زمان بالظبط (المدة أو الافتراضي + تاريخ الانتهاء)
//   لسه ماتسلّمتش → بس لو عليها مدة صريحة > 0 (مانعلنش الافتراضي على ورقة قبل
//   ما حد يقرر)، ومن غير تاريخ انتهاء — «N يوم من تاريخ التسليم»
function ticketWarrantyPrint(t) {
  if (t && t.status === 'delivered') return { days: ticketWarrantyDays(t), until: warrantyUntilStr(t), fromDelivery: false };
  if (!t || ElosRepairWarranty.isCancelled(t)) return { days: 0, until: '', fromDelivery: false };
  const d = ElosRepairWarranty.storedWarrantyDays(t) || 0;
  return { days: d, until: '', fromDelivery: d > 0 };
}
// 🧾 إيصال الاستلام: المدة الصريحة بس (> 0)، والإيصال بيقول «من تاريخ التسليم»
function intakeReceiptWarrantyDays(t) {
  if (!t || ElosRepairWarranty.isCancelled(t)) return 0;
  return ElosRepairWarranty.storedWarrantyDays(t) || 0;
}

// مودال اختيار مدة الضمان — بيرجّع عدد الأيام أو null لو اتلغى
function askWarrantyDays({ title, subtitle, initial, confirmLabel }) {
  return new Promise((resolve) => {
    document.getElementById('warrantyPromptModal')?.remove();
    const m = document.createElement('div');
    m.id = 'warrantyPromptModal';
    m.className = 'print-prompt-modal-overlay show';
    m.style.zIndex = '10060';
    const chips = [0, 7, 14, 30, 90, 180];
    m.innerHTML = `
      <div class="print-prompt-modal-content" style="max-width:400px;">
        <div class="print-prompt-header">
          <span class="print-prompt-icon">🛡️</span>
          <h3>${window.escapeHtml(title || 'مدة الضمان')}</h3>
          ${subtitle ? `<p class="print-prompt-ticket-no">${window.escapeHtml(subtitle)}</p>` : ''}
        </div>
        <div class="print-prompt-body">
          <label class="form-label" style="font-size:13px;">مدة ضمان الصيانة (يوم)</label>
          <input type="number" id="warrantyPromptDays" class="form-control" min="0" max="3650" step="1" value="${Number(initial) || 0}" style="font-size:18px;font-weight:700;text-align:center;">
          <div style="display:flex;flex-wrap:wrap;gap:6px;margin-top:8px;justify-content:center;">
            ${chips.map(d => `<button type="button" class="btn btn-sm btn-secondary" data-wdays="${d}" style="padding:4px 12px;font-size:12px;">${d === 0 ? 'من غير ضمان' : d + ' يوم'}</button>`).join('')}
          </div>
          <div id="warrantyPromptHint" style="margin-top:10px;font-size:12.5px;text-align:center;color:var(--text-secondary);"></div>
          <div class="print-prompt-buttons" style="margin-top:16px;">
            <button type="button" class="btn btn-success" id="btnWarrantyPromptOk">
              <span><i data-lucide="check-circle" style="width:16px;height:16px;"></i></span>
              <span>${window.escapeHtml(confirmLabel || 'تأكيد')}</span>
            </button>
            <button type="button" class="btn btn-ghost" id="btnWarrantyPromptCancel">إلغاء</button>
          </div>
        </div>
      </div>`;
    document.body.appendChild(m);
    window.refreshLucideIcons?.();

    const input = m.querySelector('#warrantyPromptDays');
    const hint = m.querySelector('#warrantyPromptHint');
    const read = () => Math.min(3650, Math.max(0, parseInt(input.value || '0', 10) || 0));
    const refresh = () => {
      const d = read();
      if (!d) { hint.textContent = 'التذكرة هتتسلّم من غير ضمان'; return; }
      const t = new Date(); t.setHours(0, 0, 0, 0); t.setDate(t.getDate() + d);
      hint.innerHTML = `ساري لحد <b dir="ltr">${fmtWarrantyDate(t)}</b>`;
    };
    const onKey = (e) => {
      if (e.key === 'Escape') { e.stopPropagation(); e.preventDefault(); close(null); }
      else if (e.key === 'Enter') { e.stopPropagation(); e.preventDefault(); close(read()); }
    };
    const close = (v) => { document.removeEventListener('keydown', onKey, true); m.remove(); resolve(v); };
    m.querySelectorAll('[data-wdays]').forEach(b => b.addEventListener('click', () => { input.value = b.dataset.wdays; refresh(); input.focus(); }));
    input.addEventListener('input', refresh);
    m.querySelector('#btnWarrantyPromptOk').addEventListener('click', () => close(read()));
    m.querySelector('#btnWarrantyPromptCancel').addEventListener('click', () => close(null));
    m.addEventListener('click', (e) => { if (e.target === m) close(null); });
    document.addEventListener('keydown', onKey, true);
    refresh();
    setTimeout(() => { input.focus(); input.select(); }, 30);
  });
}

// كارت «الضمان» في تفاصيل التذكرة
function renderTicketWarranty(ticket) {
  const item = document.getElementById('detailWarrantyItem');
  const box = document.getElementById('detailWarranty');
  if (!item || !box || !ticket) return;
  const esc = window.escapeHtml;
  const link = (id, no) => `<a href="#" onclick="event.preventDefault();openDetailsModal(${Number(id)})" style="color:var(--primary);font-weight:700;">#${esc(no || id)}</a>`;
  const rows = [];

  if (ticket.warranty_parent) {
    rows.push(`<span class="status-badge" style="background:rgba(16,185,129,.12);color:#059669;font-size:11px;">🛡️ استلام في الضمان</span> على ${link(ticket.warranty_parent.id, ticket.warranty_parent.ticket_no)}`);
  }
  // 🛡️ سطر المدة + ✏️ تعديل — لأي تذكرة مش ملغية (المدة بتتحدد من الاستلام)
  if (!ElosRepairWarranty.isCancelled(ticket)) {
    let line;
    if (ticket.status === 'delivered') {
      const i = ticketWarrantyInfo(ticket);
      if (!i.days) line = '<span style="color:var(--text-secondary);">من غير ضمان</span>';
      else if (i.active) line = `<span style="color:#059669;font-weight:700;">🛡️ ${i.days} يوم — باقي ${i.daysLeft} يوم</span> <span style="color:var(--text-secondary);font-size:12px;">(لحد <span dir="ltr">${fmtWarrantyDate(i.until)}</span>)</span>`;
      else line = `<span style="color:var(--text-secondary);">انتهى الضمان (${i.days} يوم) في <span dir="ltr">${fmtWarrantyDate(i.until)}</span></span>`;
    } else {
      const stored = ElosRepairWarranty.storedWarrantyDays(ticket);
      if (stored > 0) line = `<span style="color:#059669;font-weight:700;">🛡️ ضمان ${stored} يوم</span> <span style="color:var(--text-secondary);font-size:12px;">— يبدأ من يوم التسليم</span>`;
      else if (stored === 0) line = '<span style="color:var(--text-secondary);">من غير ضمان</span>';
      else {
        const def = defaultWarrantyDays();
        line = `<span style="color:var(--text-secondary);font-size:12.5px;">لسه ماتحددش — الافتراضي عند التسليم ${def ? `${def} يوم` : 'من غير ضمان'}</span>`;
      }
    }
    line += ` <button type="button" class="btn btn-sm btn-secondary" onclick="editTicketWarranty()" style="padding:2px 8px !important;font-size:11px !important;min-height:0 !important;height:auto !important;line-height:1.5;margin-inline-start:6px;vertical-align:middle;">✏️ تعديل</button>`;
    rows.push(line);
  }
  const claims = Array.isArray(ticket.warranty_claims) ? ticket.warranty_claims : [];
  if (claims.length) {
    rows.push(`<span style="font-size:12px;">↩️ رجع في الضمان: ${claims.map(c => link(c.id, c.ticket_no)).join('، ')}</span>`);
  }

  item.style.display = rows.length ? '' : 'none';
  box.innerHTML = rows.map(r => `<div style="margin-bottom:3px;">${r}</div>`).join('');
}

async function editTicketWarranty() {
  if (!currentTicket || currentRepairId == null) return;
  const days = await askWarrantyDays({
    title: 'تعديل مدة الضمان',
    subtitle: `تذكرة #${currentTicket.ticket_no || currentTicket.id} — المدة من يوم التسليم`,
    initial: ticketWarrantyDays(currentTicket),
    confirmLabel: 'حفظ'
  });
  if (days === null) return;
  try {
    const res = await apiRequest(`elos-db://repairs/${currentRepairId}/warranty`, {
      method: 'PUT',
      body: JSON.stringify({ warranty_days: days })
    });
    currentTicket.warranty_days = res.warranty_days;
    // الجدول/الكانبان (شيب الضمان) — نفس كائن التذكرة في القوايم
    const _lt = (typeof tickets !== 'undefined' && tickets) ? tickets.find(x => x.id === currentRepairId) : null;
    if (_lt && _lt !== currentTicket) _lt.warranty_days = res.warranty_days;
    if (typeof applyRepairsQuickSearch === 'function') applyRepairsQuickSearch(false);
    renderTicketWarranty(currentTicket);
    if (typeof updateRefundSection === 'function') updateRefundSection(currentTicket);
    if (typeof loadTicketEvents === 'function') loadTicketEvents(currentRepairId);
    showToast(days ? `🛡️ الضمان بقى ${days} يوم` : 'اتلغى ضمان التذكرة', 'success');
  } catch (e) {
    showToast(e.message || 'فشل تعديل الضمان', 'error');
  }
}
window.editTicketWarranty = editTicketWarranty;

// ═══════════════════════════════════════════════════════════════
// 🔄 STATUS CHANGE
// ═══════════════════════════════════════════════════════════════
async function changeRepairStatus() {
  console.log('🔴 changeRepairStatus() CALLED!'); // Direct console.log for debugging
  Logger.log('[STATUS] changeRepairStatus() called, currentRepairId:', currentRepairId);

  // Check if currentRepairId is set
  if (currentRepairId === null) {
    Logger.error('[STATUS] currentRepairId is null!');
    if (typeof showToast === 'function') {
      showToast('لا توجد تذكرة مفتوحة', 'error');
    }
    return;
  }

  const statusSelect = document.getElementById('changeStatusSelect');
  const statusNote = document.getElementById('changeStatusNote');
  const btnChangeStatus = document.getElementById('btnChangeStatus');

  Logger.log('[STATUS] Elements found:', { statusSelect: !!statusSelect, statusNote: !!statusNote, btnChangeStatus: !!btnChangeStatus });

  if (!statusSelect || !btnChangeStatus) {
    Logger.error('[STATUS] Required elements not found!');
    return;
  }

  const newStatus = statusSelect.value;
  const note = statusNote ? statusNote.value.trim() : '';

  Logger.log('[STATUS] newStatus:', newStatus, 'note:', note);

  // Get current ticket status
  if (!currentTicket) {
    Logger.error('[STATUS] currentTicket is null!');
    if (typeof showToast === 'function') {
      showToast('لا توجد تذكرة مفتوحة', 'error');
    }
    return;
  }

  const currentStatus = currentTicket.status || 'received';
  Logger.log('[STATUS] currentStatus:', currentStatus);

  // Check if status changed
  if (newStatus === currentStatus) {
    Logger.log('[STATUS] Status unchanged, skipping');
    if (typeof showToast === 'function') {
      showToast('لم يتم تغيير الحالة', 'info');
    }
    return;
  }

  Logger.log('[STATUS] Status will change from', currentStatus, 'to', newStatus);

  pendingDeliveryWarranty = null;

  // ═══ إذا كانت الحالة الجديدة "تم التسليم"، تحقق من المتبقي ═══
  if (newStatus === 'delivered') {
    // 🚫 تذكرة ملغية بانتظار التسليم → التسليم هنا إقفال نهائي «ملغي»:
    // مفيش متبقي مطلوب من العميل — بس لو فيه عربون مدفوع نعرض استرداده
    if (currentTicket && currentTicket.cancel_pending) {
      try {
        const paymentsData = await apiRequest(`elos-db://repairs/${currentRepairId}/payments`);
        const totalPaid = paymentsData.total_paid || 0;
        if (totalPaid > 0) {
          showRefundModal(totalPaid, note);
          return;
        }
      } catch (err) {
        Logger.error('[CANCEL-DELIVER] Error checking payments:', err);
      }
      await executeStatusChange('delivered', note);
      return;
    }
    // 🛡️ مدة الضمان — بتتسأل هنا وبتتبعت مع التسليم (executeStatusChange)
    const _wd = await askWarrantyDays({
      title: 'تسليم الجهاز',
      subtitle: `تذكرة #${currentTicket.ticket_no || currentTicket.id} — الضمان بيبدأ من النهارده`,
      initial: ticketWarrantyDays(currentTicket),
      confirmLabel: 'تسليم'
    });
    if (_wd === null) {
      if (statusSelect) statusSelect.value = currentStatus;
      return;
    }
    pendingDeliveryWarranty = _wd;
    try {
      const paymentsData = await apiRequest(`elos-db://repairs/${currentRepairId}/payments`);
      const remaining = paymentsData.remaining || 0;
      if (remaining > 0) {
        showDeferredDeliveryModal(remaining, note);
        return;
      }
    } catch (err) {
      Logger.error('[DELIVER] Error checking remaining:', err);
    }
  }

  // ═══ إذا كانت الحالة الجديدة "ملغي"، تحقق من وجود مدفوعات ═══
  if (newStatus === 'cancelled' || newStatus === 'canceled') {
    console.log('[CANCEL] Checking for payments before cancellation...');
    try {
      // جلب المدفوعات للتذكرة
      console.log('[CANCEL] Fetching payments for ticket:', currentRepairId);
      const paymentsData = await apiRequest(`elos-db://repairs/${currentRepairId}/payments`);
      console.log('[CANCEL] Payments data received:', paymentsData);
      const totalPaid = paymentsData.total_paid || 0;
      console.log('[CANCEL] Total paid:', totalPaid);

      if (totalPaid > 0) {
        console.log('[CANCEL] Found payments, showing refund modal. Total paid:', totalPaid);
        // عرض نافذة استرداد العربون
        showRefundModal(totalPaid, note);
        return; // انتظار اختيار المستخدم من النافذة
      } else {
        console.log('[CANCEL] No payments found, proceeding with cancellation');
      }
    } catch (err) {
      console.error('[CANCEL] Error checking payments:', err);
      // في حالة الخطأ، نتابع بدون استرداد
    }
  }

  // متابعة تغيير الحالة بدون استرداد
  console.log('[CANCEL] Executing status change to:', newStatus);
  await executeStatusChange(newStatus, note);
}

// ═══════════════════════════════════════════════════════════════
// 📦 DEFERRED DELIVERY MODAL - تسليم آجل مع متبقي على حساب العميل
// ═══════════════════════════════════════════════════════════════
function showDeferredDeliveryModal(remaining, note) {
  const hasClient = !!(currentTicket && currentTicket.client_id);
  const customerName = currentTicket?.customer_name || '';
  const customerPhone = currentTicket?.customer_phone || '';

  // إزالة أي مودال سابق
  let modal = document.getElementById('deferredDeliveryModal');
  if (modal) modal.remove();

  modal = document.createElement('div');
  modal.id = 'deferredDeliveryModal';
  modal.className = 'print-prompt-modal-overlay show';

  if (hasClient) {
    // العميل مسجل → تأكيد مباشر
    modal.innerHTML = `
      <div class="print-prompt-modal-content">
        <div class="print-prompt-header">
          <span class="print-prompt-icon"><i data-lucide="package" style="width:20px;height:20px;"></i></span>
          <h3>تسليم آجل</h3>
          <p class="print-prompt-ticket-no">تذكرة #${window.escapeHtml(currentTicket?.ticket_no || '')}</p>
        </div>
        <div class="print-prompt-body">
          <div style="background:rgba(245,158,11,0.08);border:1px solid rgba(245,158,11,0.25);border-radius:10px;padding:14px;margin-bottom:14px;text-align:center;">
            <div style="font-size:13px;color:var(--text-secondary);margin-bottom:6px;">المبلغ المتبقي</div>
            <div style="font-size:24px;font-weight:800;color:#f59e0b;">${window.fmt(remaining, 2)} ج.م</div>
          </div>
          <p style="font-size:13px;line-height:1.7;color:var(--text-primary);text-align:center;">
            سيتم تسليم الجهاز وتسجيل المتبقي <strong>آجل</strong> على حساب العميل<br>
            <strong style="color:var(--primary);">${window.escapeHtml(customerName)}</strong>
          </p>
          <div class="print-prompt-buttons" style="margin-top:16px;">
            <button type="button" class="btn btn-success" id="btnConfirmDeferredDelivery">
              <span><i data-lucide="check-circle" style="width:16px;height:16px;"></i></span>
              <span>تأكيد التسليم آجل</span>
            </button>
            <button type="button" class="btn btn-ghost" id="btnCancelDeferredDelivery">إلغاء</button>
          </div>
        </div>
      </div>
    `;
  } else {
    // العميل مش مسجل → اختيار/تسجيل عميل
    modal.innerHTML = `
      <div class="print-prompt-modal-content" style="max-width:420px;">
        <div class="print-prompt-header">
          <span class="print-prompt-icon"><i data-lucide="package" style="width:20px;height:20px;"></i></span>
          <h3>تسليم آجل - تسجيل عميل</h3>
          <p class="print-prompt-ticket-no">تذكرة #${window.escapeHtml(currentTicket?.ticket_no || '')}</p>
        </div>
        <div class="print-prompt-body">
          <div style="background:rgba(245,158,11,0.08);border:1px solid rgba(245,158,11,0.25);border-radius:10px;padding:14px;margin-bottom:14px;text-align:center;">
            <div style="font-size:13px;color:var(--text-secondary);margin-bottom:6px;">المبلغ المتبقي</div>
            <div style="font-size:24px;font-weight:800;color:#f59e0b;">${window.fmt(remaining, 2)} ج.م</div>
          </div>
          <p style="font-size:12px;color:var(--text-secondary);text-align:center;margin-bottom:14px;">
            العميل غير مسجل. اختر عميل موجود أو سجّل عميل جديد لتسجيل المتبقي آجل.
          </p>
          <div class="form-group" style="margin-bottom:10px;">
            <label class="form-label" style="font-size:12px;">بحث عن عميل</label>
            <input type="text" class="form-control" id="deferredClientSearch" placeholder="اكتب اسم أو رقم العميل..." value="${window.escapeHtml(customerName)}" autocomplete="off">
            <div id="deferredClientDropdown" style="display:none;position:absolute;z-index:1000;width:calc(100% - 32px);max-height:160px;overflow-y:auto;background:var(--bg-primary);border:1px solid var(--border);border-radius:8px;box-shadow:0 4px 12px rgba(0,0,0,0.15);margin-top:2px;"></div>
          </div>
          <div id="deferredSelectedClient" style="display:none;background:var(--bg-hover);border:1px solid var(--border);border-radius:8px;padding:10px 14px;margin-bottom:10px;display:none;align-items:center;justify-content:space-between;">
            <div>
              <div id="deferredSelectedName" style="font-weight:700;font-size:13px;color:var(--text-primary);"></div>
              <div id="deferredSelectedPhone" style="font-size:11px;color:var(--text-secondary);"></div>
            </div>
            <button type="button" id="btnClearDeferredClient" style="background:none;border:none;color:var(--text-secondary);cursor:pointer;font-size:16px;">&times;</button>
          </div>
          <div style="text-align:center;margin:8px 0;">
            <span style="font-size:11px;color:var(--text-secondary);">أو</span>
          </div>
          <button type="button" class="btn btn-secondary" id="btnCreateNewDeferredClient" style="width:100%;margin-bottom:14px;">
            <span><i data-lucide="plus" style="width:16px;height:16px;"></i></span>
            <span>تسجيل "${window.escapeHtml(customerName)}" كعميل جديد</span>
          </button>
          <div class="print-prompt-buttons">
            <button type="button" class="btn btn-success" id="btnConfirmDeferredDelivery" disabled>
              <span><i data-lucide="check-circle" style="width:16px;height:16px;"></i></span>
              <span>تأكيد التسليم آجل</span>
            </button>
            <button type="button" class="btn btn-ghost" id="btnCancelDeferredDelivery">إلغاء</button>
          </div>
        </div>
      </div>
    `;
  }

  document.body.appendChild(modal);
  window.refreshLucideIcons?.();

  let selectedDeferredClientId = null;

  // === إعداد البحث عن العميل (لو مش مسجل) ===
  if (!hasClient) {
    const searchInput = document.getElementById('deferredClientSearch');
    const dropdown = document.getElementById('deferredClientDropdown');
    const selectedDiv = document.getElementById('deferredSelectedClient');
    const confirmBtn = document.getElementById('btnConfirmDeferredDelivery');
    let searchTimer = null;

    function selectDeferredClient(client) {
      selectedDeferredClientId = client.id;
      document.getElementById('deferredSelectedName').textContent = client.name;
      document.getElementById('deferredSelectedPhone').textContent = client.phone || '';
      selectedDiv.style.display = 'flex';
      searchInput.style.display = 'none';
      dropdown.style.display = 'none';
      confirmBtn.disabled = false;
    }

    function clearDeferredClient() {
      selectedDeferredClientId = null;
      selectedDiv.style.display = 'none';
      searchInput.style.display = '';
      searchInput.value = '';
      searchInput.focus();
      confirmBtn.disabled = true;
    }

    searchInput.addEventListener('input', () => {
      const val = searchInput.value.trim();
      if (val.length < 2) { dropdown.style.display = 'none'; return; }
      clearTimeout(searchTimer);
      searchTimer = setTimeout(async () => {
        const clients = await fetchClientsForAutocomplete(val);
        if (clients.length > 0) {
          dropdown.innerHTML = clients.map(c => `
            <div class="deferred-client-item" data-id="${c.id}" style="padding:8px 12px;cursor:pointer;border-bottom:1px solid var(--border);font-size:12px;transition:background 0.15s;"
                 onmouseover="this.style.background='var(--bg-hover)'" onmouseout="this.style.background='transparent'">
              <div style="font-weight:600;">${window.escapeHtml(c.name)}</div>
              ${c.phone ? `<div style="color:var(--text-secondary);font-size:11px;">${window.escapeHtml(c.phone)}</div>` : ''}
            </div>
          `).join('');
          dropdown.style.display = 'block';
          dropdown.querySelectorAll('.deferred-client-item').forEach(item => {
            item.addEventListener('click', () => {
              const client = clients.find(c => c.id === parseInt(item.dataset.id));
              if (client) selectDeferredClient(client);
            });
          });
        } else {
          dropdown.style.display = 'none';
        }
      }, 250);
    });

    document.getElementById('btnClearDeferredClient').addEventListener('click', clearDeferredClient);

    // زر تسجيل عميل جديد
    document.getElementById('btnCreateNewDeferredClient').addEventListener('click', async () => {
      try {
        const newClient = await apiRequest('elos-db://clients-add', {
          method: 'POST',
          body: JSON.stringify({ name: customerName, phone: customerPhone, client_type: 'repair' })
        });
        if (newClient.ok && newClient.id) {
          selectDeferredClient({ id: newClient.id, name: customerName, phone: customerPhone });
          if (typeof showToast === 'function') showToast('تم تسجيل العميل بنجاح', 'success');
        }
      } catch (err) {
        Logger.error('Failed to create client:', err);
        if (typeof showToast === 'function') showToast(err.message || 'فشل في تسجيل العميل', 'error');
      }
    });

    // Trigger search immediately if customer name exists
    if (customerName.length >= 2) {
      searchInput.dispatchEvent(new Event('input'));
    }
  }

  // === أحداث الأزرار ===
  document.getElementById('btnConfirmDeferredDelivery').addEventListener('click', async () => {
    const confirmBtn = document.getElementById('btnConfirmDeferredDelivery');
    confirmBtn.disabled = true;
    confirmBtn.innerHTML = '<span><i data-lucide="hourglass" style="width:16px;height:16px;"></i></span> <span>جاري التسليم...</span>';
    window.refreshLucideIcons?.();

    try {
      // لو اختار عميل جديد (مش مسجل) → نحدث التذكرة
      if (!hasClient && selectedDeferredClientId) {
        await apiRequest(`elos-db://repairs/${currentRepairId}`, {
          method: 'PUT',
          body: JSON.stringify({ client_id: selectedDeferredClientId })
        });
        currentTicket.client_id = selectedDeferredClientId;
      }

      modal.remove();
      await executeStatusChange('delivered', note);
    } catch (err) {
      Logger.error('Deferred delivery error:', err);
      if (typeof showToast === 'function') showToast(err.message || 'فشل في التسليم', 'error');
      confirmBtn.disabled = false;
      confirmBtn.innerHTML = '<span><i data-lucide="check-circle" style="width:16px;height:16px;"></i></span> <span>تأكيد التسليم آجل</span>';
      window.refreshLucideIcons?.();
    }
  });

  const dismissDeferred = () => { modal.remove(); releaseAdoptedTicket(); };
  document.getElementById('btnCancelDeferredDelivery').addEventListener('click', dismissDeferred);
  modal.addEventListener('click', (e) => { if (e.target === modal) dismissDeferred(); });
}

// ═══════════════════════════════════════════════════════════════
// 👤 ربط التذكرة بعميل مسجّل (من "معلومات العميل")
// ═══════════════════════════════════════════════════════════════
// سطر «عايز تقفل آجل؟» في قسم الدفع — بيظهر لما فيه متبقي
let _repairLastRemaining = 0;
function updateDeferredHint() {
  const hint = document.getElementById('repairDeferredHint');
  const txt = document.getElementById('repairDeferredHintText');
  if (!hint || !txt) return;
  const linked = !!(currentTicket && currentTicket.client_id);
  txt.textContent = linked
    ? 'عايز تقفل التذكرة آجل؟ سلّم الجهاز والمتبقي هيتسجّل على حساب العميل'
    : 'عايز تقفل التذكرة آجل؟ ضيف العميل لقايمة العملاء من "معلومات العميل" فوق، وبعدين سلّم الجهاز والمتبقي هيتسجّل على حسابه';
  hint.style.display = _repairLastRemaining > 0 ? 'block' : 'none';
}

const _FINAL_TICKET_STATUSES = ['delivered', 'cancelled', 'canceled', 'refunded', 'returned'];

// بيظبط علامة "عميل مسجّل" وزرار "إضافة لقايمة العملاء" حسب حالة التذكرة
function refreshClientLinkUI() {
  const t = currentTicket;
  const badge = document.getElementById('clientLinkedBadge');
  const row = document.getElementById('clientLinkRow');
  if (!t) return;
  const linked = !!t.client_id;
  const role = window.currentUser?.role;
  const isAdmin = role === 'admin' || role === 'super_admin';
  const isFinal = _FINAL_TICKET_STATUSES.includes(t.status || '');
  updateDeferredHint();
  if (badge) badge.style.display = linked ? 'inline-block' : 'none';
  // التذكرة النهائية السيرفر بيرفض تعديلها لغير الأدمن (409) — فمنظهرش الزرار
  if (row) row.style.display = (!linked && (!isFinal || isAdmin)) ? 'block' : 'none';
}

function showLinkClientModal() {
  if (!currentTicket || currentRepairId == null || currentTicket.client_id) return;

  // لو المستخدم في وضع التعديل وغيّر الاسم/التليفون ولسه ما حفظش، بناخد قيم الخانات
  const nameInput = document.getElementById('editCustomerName');
  const phoneInput = document.getElementById('editCustomerPhone');
  const editing = !!(nameInput && nameInput.style.display === 'block');
  const customerName = (editing ? nameInput.value : (currentTicket.customer_name || '')).trim();
  const customerPhone = (editing ? (phoneInput?.value || '') : (currentTicket.customer_phone || '')).trim();

  if (!customerName) {
    if (typeof showToast === 'function') showToast('اكتب اسم العميل الأول وبعدين ضيفه لقايمة العملاء', 'warning');
    return;
  }

  document.getElementById('linkClientModal')?.remove();
  const modal = document.createElement('div');
  modal.id = 'linkClientModal';
  modal.className = 'print-prompt-modal-overlay show';
  const esc = window.escapeHtml;
  modal.innerHTML = `
    <div class="print-prompt-modal-content" style="max-width:420px;">
      <div class="print-prompt-header">
        <span class="print-prompt-icon"><i data-lucide="user-plus" style="width:20px;height:20px;"></i></span>
        <h3>إضافة لقايمة العملاء</h3>
        <p class="print-prompt-ticket-no">تذكرة #${esc(currentTicket.ticket_no || '')}</p>
      </div>
      <div class="print-prompt-body">
        <div id="linkClientMain">
          <button type="button" class="btn btn-success" id="btnLinkCreateClient" style="width:100%;margin-bottom:4px;">
            <span><i data-lucide="user-plus" style="width:16px;height:16px;"></i></span>
            <span>تسجيل "${esc(customerName)}" كعميل جديد</span>
          </button>
          <div style="font-size:11px;color:var(--text-secondary);text-align:center;margin-bottom:12px;">${customerPhone ? 'رقم التليفون: ' + esc(customerPhone) : 'من غير رقم تليفون'}</div>
          <div style="text-align:center;margin:8px 0;"><span style="font-size:11px;color:var(--text-secondary);">أو</span></div>
          <div class="form-group" style="margin-bottom:10px;position:relative;">
            <label class="form-label" style="font-size:12px;">ربط بعميل موجود</label>
            <input type="text" class="form-control" id="linkClientSearch" placeholder="اكتب اسم أو رقم العميل..." autocomplete="off">
            <div id="linkClientDropdown" style="display:none;position:absolute;z-index:1000;left:0;right:0;max-height:160px;overflow-y:auto;background:var(--bg-primary);border:1px solid var(--border);border-radius:8px;box-shadow:0 4px 12px rgba(0,0,0,0.15);margin-top:2px;"></div>
          </div>
        </div>
        <div id="linkClientExisting" style="display:none;"></div>
        <p style="font-size:11px;line-height:1.7;color:var(--text-secondary);text-align:center;margin:10px 0 0;">المتبقي على التذكرة بيظهر على حساب العميل بعد التسليم.</p>
        <div class="print-prompt-buttons" style="margin-top:14px;">
          <button type="button" class="btn btn-ghost" id="btnLinkClientCancel">إلغاء</button>
        </div>
      </div>
    </div>
  `;
  document.body.appendChild(modal);
  window.refreshLucideIcons?.();

  const close = () => modal.remove();
  document.getElementById('btnLinkClientCancel').addEventListener('click', close);
  modal.addEventListener('click', (e) => { if (e.target === modal) close(); });

  let busy = false;
  const createBtn = document.getElementById('btnLinkCreateClient');
  const searchInput = document.getElementById('linkClientSearch');
  const dropdown = document.getElementById('linkClientDropdown');
  const mainDiv = document.getElementById('linkClientMain');
  const existingDiv = document.getElementById('linkClientExisting');
  const toast = (m, t) => { if (typeof showToast === 'function') showToast(m, t); };

  // الربط الفعلي: PUT على التذكرة (ومعاه الاسم/التليفون لو كان في وضع التعديل)
  async function linkTo(clientId) {
    if (busy) return;
    busy = true;
    try {
      const body = { client_id: clientId };
      if (editing) { body.customer_name = customerName; body.customer_phone = customerPhone || null; }
      await apiRequest(`elos-db://repairs/${currentRepairId}`, { method: 'PUT', body: JSON.stringify(body) });
      if (typeof SmartCache !== 'undefined') SmartCache.invalidate();
      const rid = currentRepairId;
      close();
      // خروج من وضع التعديل (لو كان مفتوح) قبل إعادة التحميل
      if (editing) document.getElementById('btnCancelCustomerInfo')?.click();
      const upd = (arr) => { const x = arr && arr.find(t => t.id === rid); if (x) Object.assign(x, body); };
      upd(tickets); upd(allTickets); upd(filteredTickets);
      if (currentTicket) currentTicket.client_id = clientId;
      toast('تم ربط التذكرة بالعميل — تقدر تقفلها آجل', 'success');
      await openDetailsModal(rid); // ريلود للتذكرة: "آجل" والتسليم الآجل يشتغلوا
      renderTicketsTable();
    } catch (err) {
      Logger.error('Link client error:', err);
      toast(err.message || 'فشل في ربط العميل', 'error');
      busy = false;
    }
  }

  // الرقم متسجل قبل كده → نسأل قبل الربط، والموقوف ما نربطوش
  function showExistingPhone(c) {
    mainDiv.style.display = 'none';
    existingDiv.style.display = 'block';
    const inactive = c.is_active === 0 || c.is_active === false;
    existingDiv.innerHTML = `
      <div style="background:rgba(245,158,11,0.08);border:1px solid rgba(245,158,11,0.25);border-radius:10px;padding:14px;text-align:center;font-size:13px;line-height:1.8;">
        الرقم ده متسجل باسم <strong>${esc(c.name || '')}</strong>
        ${c.phone ? `<div style="font-size:11px;color:var(--text-secondary);">${esc(c.phone)}</div>` : ''}
        ${inactive
          ? '<div style="color:var(--ds-danger, #ef4444);font-weight:700;margin-top:6px;">العميل ده موقوف — فعّله من صفحة العملاء الأول وجرّب تاني.</div>'
          : '<div style="margin-top:6px;">تربط التذكرة بيه؟</div>'}
      </div>
      <div class="print-prompt-buttons" style="margin-top:12px;">
        ${inactive ? '' : '<button type="button" class="btn btn-success" id="btnLinkExistingPhone">ربط التذكرة بيه</button>'}
        <button type="button" class="btn btn-ghost" id="btnLinkBack">رجوع</button>
      </div>`;
    document.getElementById('btnLinkExistingPhone')?.addEventListener('click', () => linkTo(c.id));
    document.getElementById('btnLinkBack').addEventListener('click', () => {
      existingDiv.style.display = 'none';
      mainDiv.style.display = '';
    });
  }

  createBtn.addEventListener('click', async () => {
    if (busy) return;
    createBtn.disabled = true;
    try {
      const res = await apiRequest('elos-db://clients-add', {
        method: 'POST',
        body: JSON.stringify({ name: customerName, phone: customerPhone, client_type: 'repair' })
      });
      if (res.ok && res.id) {
        await linkTo(res.id);
      } else {
        toast('معرفناش نسجّل العميل — جرّب تاني', 'error');
      }
    } catch (err) {
      if (err.body && err.body.code === 'PHONE_EXISTS' && err.body.existing_client) {
        showExistingPhone(err.body.existing_client);
      } else {
        Logger.error('Create client error:', err);
        toast(err.message || 'فشل في تسجيل العميل', 'error');
      }
    }
    if (document.body.contains(createBtn)) createBtn.disabled = false;
  });

  // بحث عن عميل موجود (نفس بحث التسليم الآجل — العملاء المسجلين بس)
  let searchTimer = null;
  searchInput.addEventListener('input', () => {
    const val = searchInput.value.trim();
    clearTimeout(searchTimer);
    if (val.length < 2) { dropdown.style.display = 'none'; return; }
    searchTimer = setTimeout(async () => {
      const found = (await fetchClientsForAutocomplete(val)).filter(c => c._source === 'client' && c.id);
      if (!found.length) {
        dropdown.innerHTML = '<div style="padding:8px 12px;font-size:12px;color:var(--text-secondary);">مفيش عميل بالاسم ده</div>';
        dropdown.style.display = 'block';
        return;
      }
      dropdown.innerHTML = found.map(c => {
        const off = c.is_active === 0 || c.is_active === false;
        return `<div class="link-client-item" data-id="${c.id}" style="padding:8px 12px;cursor:${off ? 'not-allowed' : 'pointer'};opacity:${off ? 0.5 : 1};border-bottom:1px solid var(--border);font-size:12px;">
          <div style="font-weight:600;">${esc(c.name)}${off ? ' <span style="color:var(--ds-danger, #ef4444);font-size:10px;">(موقوف)</span>' : ''}</div>
          ${c.phone ? `<div style="color:var(--text-secondary);font-size:11px;">${esc(c.phone)}</div>` : ''}
        </div>`;
      }).join('');
      dropdown.style.display = 'block';
      dropdown.querySelectorAll('.link-client-item').forEach(el => {
        el.addEventListener('click', () => {
          const c = found.find(x => x.id === parseInt(el.dataset.id));
          if (!c) return;
          if (c.is_active === 0 || c.is_active === false) { toast('العميل ده موقوف — فعّله من صفحة العملاء الأول', 'warning'); return; }
          linkTo(c.id);
        });
      });
    }, 250);
  });
  searchInput.focus();
}

// ═══════════════════════════════════════════════════════════════
// 💰 REFUND MODAL - نافذة استرداد العربون عند الإلغاء
// ═══════════════════════════════════════════════════════════════
function showRefundModal(totalPaid, note) {
  console.log('[REFUND MODAL] showRefundModal called with totalPaid:', totalPaid);

  // إزالة أي نافذة موجودة
  const existingModal = document.getElementById('refundModal');
  if (existingModal) existingModal.remove();

  const modal = document.createElement('div');
  modal.id = 'refundModal';
  // لا نستخدم modal-overlay لأنها مخفية بالـ CSS، نستخدم styles مباشرة
  modal.style.cssText = 'position:fixed;top:0;left:0;right:0;bottom:0;background:rgba(0,0,0,0.85);z-index:99999;display:flex;align-items:center;justify-content:center;opacity:1;visibility:visible;';

  console.log('[REFUND MODAL] Creating modal element...');

  modal.innerHTML = `
    <div style="background:var(--bg-secondary,#1a1f2e);border-radius:16px;padding:24px;max-width:450px;width:90%;box-shadow:0 8px 32px rgba(0,0,0,0.3);">
      <h3 style="margin:0 0 16px;color:var(--text-primary,white);font-size:18px;display:flex;align-items:center;gap:8px;">
        <span><i data-lucide="wallet" style="width:20px;height:20px;"></i></span>
        <span>استرداد المدفوعات</span>
      </h3>

      <p style="color:var(--text-secondary,#a0aec0);margin:0 0 16px;font-size:14px;">
        يوجد مبلغ <strong style="color:#f59e0b;">${window.fmt(totalPaid)} ج.م</strong> مدفوع على هذه التذكرة.
        <br>هل تريد استرداد المبلغ للعميل؟
      </p>

      <div style="margin-bottom:16px;">
        <label style="display:flex;align-items:center;gap:8px;padding:12px;background:var(--bg-tertiary,#252b3b);border-radius:8px;cursor:pointer;margin-bottom:8px;">
          <input type="radio" name="refundChoice" value="refund" checked style="accent-color:#10b981;">
          <span style="color:var(--text-primary,white);">نعم، استرداد المبلغ</span>
        </label>
        <label style="display:flex;align-items:center;gap:8px;padding:12px;background:var(--bg-tertiary,#252b3b);border-radius:8px;cursor:pointer;">
          <input type="radio" name="refundChoice" value="no_refund" style="accent-color:#ef4444;">
          <span style="color:var(--text-primary,white);">لا، إلغاء بدون استرداد</span>
        </label>
      </div>

      <div id="refundWalletSection" style="margin-bottom:16px;">
        <label style="display:block;color:var(--text-secondary,#a0aec0);margin-bottom:8px;font-size:13px;">استرداد من:</label>
        <select id="refundWalletType" style="width:100%;padding:12px;border-radius:8px;border:1px solid var(--border-color,#3a4557);background:var(--bg-tertiary,#252b3b);color:var(--text-primary,white);font-size:14px;">
          <option value="cash">💵 الكاش (الخزينة)</option>
          <option value="mobile_wallet">📱 المحفظة الإلكترونية</option>
          <option value="bank">🏦 الحساب البنكي</option>
        </select>
      </div>

      <div id="refundWalletIdSection" style="margin-bottom:16px;display:none;">
        <label style="display:block;color:var(--text-secondary,#a0aec0);margin-bottom:8px;font-size:13px;">اختر المحفظة:</label>
        <select id="refundWalletId" style="width:100%;padding:12px;border-radius:8px;border:1px solid var(--border-color,#3a4557);background:var(--bg-tertiary,#252b3b);color:var(--text-primary,white);font-size:14px;">
        </select>
      </div>

      <div style="display:flex;gap:12px;justify-content:flex-end;">
        <button onclick="closeRefundModal()" style="padding:10px 20px;border-radius:8px;border:1px solid var(--border-color,#3a4557);background:transparent;color:var(--text-secondary,#a0aec0);cursor:pointer;font-size:14px;">
          إلغاء
        </button>
        <button onclick="confirmCancellation('${note.replace(/'/g, "\\'")}', ${totalPaid})" style="padding:10px 20px;border-radius:8px;border:none;background:linear-gradient(135deg,#ef4444,#dc2626);color:white;cursor:pointer;font-size:14px;font-weight:600;">
          تأكيد الإلغاء
        </button>
      </div>
    </div>
  `;

  document.body.appendChild(modal);
  window.refreshLucideIcons?.();
  console.log('[REFUND MODAL] Modal appended to body. Modal element:', modal);
  console.log('[REFUND MODAL] Modal visible?', modal.offsetParent !== null);

  // إضافة event listeners
  const refundChoices = modal.querySelectorAll('input[name="refundChoice"]');
  const walletSection = document.getElementById('refundWalletSection');
  const walletIdSection = document.getElementById('refundWalletIdSection');
  const walletTypeSelect = document.getElementById('refundWalletType');

  refundChoices.forEach(radio => {
    radio.addEventListener('change', (e) => {
      walletSection.style.display = e.target.value === 'refund' ? 'block' : 'none';
      walletIdSection.style.display = 'none';
    });
  });

  // عند تغيير نوع المحفظة، جلب قائمة المحافظ
  walletTypeSelect.addEventListener('change', async (e) => {
    const walletType = e.target.value;
    if (walletType === 'mobile_wallet' || walletType === 'bank') {
      try {
        const wallets = await apiRequest(`elos-db://payment-wallets?type=${walletType === 'mobile_wallet' ? 'mobile' : 'bank'}`);
        const walletIdSelect = document.getElementById('refundWalletId');
        walletIdSelect.innerHTML = wallets.map(w => `<option value="${w.id}">${w.name}</option>`).join('');
        walletIdSection.style.display = 'block';
      } catch (err) {
        Logger.warn('Could not load wallets:', err);
        walletIdSection.style.display = 'none';
      }
    } else {
      walletIdSection.style.display = 'none';
    }
  });
}

function closeRefundModal() {
  const modal = document.getElementById('refundModal');
  if (modal) modal.remove();

  // لو التذكرة كانت متبنّاة من البورد (المودال مقفول) نحررها
  releaseAdoptedTicket();

  // إعادة تفعيل زر تغيير الحالة
  const btnChangeStatus = document.getElementById('btnChangeStatus');
  if (btnChangeStatus) {
    btnChangeStatus.disabled = false;
    btnChangeStatus.innerHTML = '<span><i data-lucide="refresh-cw" style="width:16px;height:16px;"></i></span> <span>تحديث الحالة</span>';
    window.refreshLucideIcons?.();
  }
}

// ═══════════════════════════════════════════════════════════════
// ↩️ POST-DELIVERY REFUND (مرتجع بعد التسليم)
// ═══════════════════════════════════════════════════════════════

// 💰 تحديث تلميح خانة مبلغ الاسترداد أثناء الكتابة (كامل/جزئي + تفصيلة كاش/دين)
window.onRefundAmountInput = function() {
  const hint = document.getElementById('refundAmountHint');
  const input = document.getElementById('refundAmountInput');
  if (!hint || !input || !currentTicket) return;

  const maxRefund = Number(currentTicket._refundAmount || 0);
  const entered = Number(input.value);
  if (!Number.isFinite(entered) || entered <= 0) {
    hint.innerHTML = 'متعبأ تلقائياً بكامل تكلفة التذكرة — قلّله لو هتمسك جزء (رسوم فحص مثلاً).';
    return;
  }
  const amount = Math.min(entered, maxRefund);
  if (entered > maxRefund) input.value = maxRefund.toFixed(elosDp());

  const totalPaid = Number(currentTicket._refundTotalPaid || 0);
  const cash = Math.min(amount, totalPaid);
  const debt = Math.max(0, amount - cash);
  const kept = maxRefund - amount;

  let msg = `هيرجع للعميل: <b style="color:var(--success);">${cash.toLocaleString()} ج.م كاش</b>`;
  if (debt > 0) msg += ` + <b style="color:var(--warning);">${debt.toLocaleString()} ج.م</b> إلغاء دين`;
  if (kept > 0.001) msg += ` — وهيتم مسك <b style="color:var(--danger);">${kept.toLocaleString()} ج.م</b>`;
  hint.innerHTML = msg;
};

// ↩️ المرتجع بقى تاب مستقل — الدالة سايبينها كنقطة دخول للكود التاني
//    (بدل ما كانت بتودّي لتاب الحالة وتعمل scroll لقسم مدفون فيه)
window.jumpToRefundSection = function() {
  if (typeof switchDetailsTab === 'function') switchDetailsTab('tabRefund');
  setTimeout(() => document.getElementById('refundReason')?.focus(), 150);
};

async function updateRefundSection(ticket) {
  const section = document.getElementById('refundSection');
  if (!section) return;

  // ↩️ تاب «مرتجع» بيظهر بس للتذاكر المُسلَّمة
  const isDelivered = ticket.status === 'delivered';
  const refundTabBtn = document.getElementById('tabBtnRefund');
  if (refundTabBtn) refundTabBtn.style.display = isDelivered ? 'flex' : 'none';

  if (!isDelivered) {
    section.style.display = 'none';
    // لو التاب كان مفتوح من تذكرة مسلّمة قبل كده، نرجّع لتاب آمن
    if (currentDetailsTab === 'tabRefund') switchDetailsTab(getDefaultTab(ticket.status));
    return;
  }

  section.style.display = 'block';

  // حساب فترة الضمان: مدة التذكرة من التسليم — التذاكر القديمة (قبل ما المدة
  // تتسجّل) على القاعدة القديمة 14 يوم
  const warrantyTotal = ticket.warranty_days != null && ticket.warranty_days !== '' ? (parseInt(ticket.warranty_days, 10) || 0) : 14;
  const deliveredAt = ticket.delivered_at ? new Date(ticket.delivered_at) : null;
  let warrantyDaysLeft = 0;
  let warrantyExpired = false;
  let deliveredDateStr = '-';

  if (deliveredAt && !isNaN(deliveredAt)) {
    deliveredDateStr = deliveredAt.toLocaleDateString('ar-EG-u-nu-latn', { year: 'numeric', month: 'short', day: 'numeric' });
    const now = new Date();
    const diffMs = now - deliveredAt;
    const diffDays = Math.floor(diffMs / (1000 * 60 * 60 * 24));
    warrantyDaysLeft = Math.max(0, warrantyTotal - diffDays);
    warrantyExpired = diffDays > warrantyTotal;
  }

  // جلب المبلغ المُحصّل فعلاً من API
  let totalPaid = 0;
  try {
    const paymentsData = await apiRequest(`elos-db://repairs/${ticket.id}/payments`);
    totalPaid = Number(paymentsData.total_paid || 0);
  } catch (e) {
    Logger.warn('Could not fetch payments for refund section:', e);
    totalPaid = Number(ticket.total_cost || 0); // fallback: افترض إنها مدفوعة
  }

  // تكلفة التذكرة بعد الخصم (نفس حساب السيرفر)
  let totalAfterDiscount = Number(ticket.total_cost || ticket.package_price || 0);
  if (ticket.discount_type === 'percentage' && (ticket.discount_value || 0) > 0) {
    totalAfterDiscount -= totalAfterDiscount * Math.min(ticket.discount_value, 100) / 100;
  } else if (ticket.discount_type === 'fixed' && (ticket.discount_value || 0) > 0) {
    totalAfterDiscount = Math.max(0, totalAfterDiscount - ticket.discount_value);
  }

  // المرتجع = إلغاء التذكرة كلها: كاش راجع بقدر المحصّل + الباقي (الآجل) يتشال من حساب العميل
  const cashBack = Math.min(totalAfterDiscount, Math.max(0, totalPaid));
  const debtCancel = Math.max(0, totalAfterDiscount - cashBack);
  currentTicket._refundAmount = totalAfterDiscount;
  currentTicket._refundCashBack = cashBack;
  currentTicket._refundDebtCancel = debtCancel;
  currentTicket._refundTotalPaid = Math.max(0, totalPaid);

  // 💰 خانة مبلغ الاسترداد — متعبأة بالكامل والمدير يقدر يقللها (استرداد جزئي)
  const amountInput = document.getElementById('refundAmountInput');
  if (amountInput) {
    amountInput.value = totalAfterDiscount > 0 ? totalAfterDiscount.toFixed(elosDp()) : '';
    amountInput.max = totalAfterDiscount;
  }

  // بناء info box — تفصيلة الكاش/الآجل
  const infoBox = document.getElementById('refundInfoBox');
  if (infoBox) {
    infoBox.innerHTML = `
      <div class="refund-info-row">
        <span class="refund-info-label"><span><i data-lucide="receipt" style="width:16px;height:16px;"></i></span> تكلفة التذكرة (بعد الخصم)</span>
        <span class="refund-info-value">${totalAfterDiscount.toLocaleString()} ج.م</span>
      </div>
      <div class="refund-info-row">
        <span class="refund-info-label"><span><i data-lucide="wallet" style="width:16px;height:16px;"></i></span> المُحصّل فعلاً (يرجع كاش)</span>
        <span class="refund-info-value" style="color: var(--success);">${cashBack.toLocaleString()} ج.م</span>
      </div>
      ${debtCancel > 0 ? `
      <div class="refund-info-row">
        <span class="refund-info-label"><span><i data-lucide="user-minus" style="width:16px;height:16px;"></i></span> آجل غير مدفوع (يتشال من حساب العميل)</span>
        <span class="refund-info-value" style="color: var(--warning);">${debtCancel.toLocaleString()} ج.م</span>
      </div>` : ''}
      <div class="refund-info-row">
        <span class="refund-info-label"><span><i data-lucide="calendar" style="width:16px;height:16px;"></i></span> تاريخ التسليم</span>
        <span class="refund-info-value">${deliveredDateStr}</span>
      </div>
      ${warrantyExpired ? `
        <div class="refund-warranty-badge expired">
          <i data-lucide="alert-triangle" style="width:16px;height:16px;"></i> ${warrantyTotal ? `انتهت فترة الضمان (${warrantyTotal} يوم)` : 'التذكرة من غير ضمان'} - المرتجع على مسؤولية الإدارة
        </div>
      ` : `
        <div class="refund-warranty-badge active">
          <i data-lucide="check-circle" style="width:16px;height:16px;"></i> باقي ${warrantyDaysLeft} يوم على انتهاء فترة الضمان
        </div>
      `}
    `;
    window.refreshLucideIcons?.();
  }

  // اختيار المحفظة يظهر فقط لو فيه كاش هيرجع فعلاً
  // (تذكرة آجلة بالكامل: مفيش فلوس اتقبضت → مفيش "استرداد من" — إلغاء دين بس)
  const walletGroup = document.getElementById('refundWalletTypeSelect')?.closest('.form-group');
  if (walletGroup) walletGroup.style.display = cashBack > 0 ? '' : 'none';

  // جلب القطع المستهلكة وعرضها
  const partsSection = document.getElementById('refundPartsSection');
  const partsList = document.getElementById('refundPartsList');
  if (partsSection && partsList) {
    try {
      const allParts = await apiRequest(`elos-db://repairs/${ticket.id}/parts`);
      const consumedParts = allParts.filter(p => p.status === 'consumed' || p.status === 'deducted');
      if (consumedParts.length > 0) {
        partsSection.style.display = 'block';
        partsList.innerHTML = consumedParts.map(p => `
          <div class="refund-part-item" data-part-id="${p.id}">
            <div class="part-info">
              <span class="part-name">${escapeHtml(p.part_name)}</span>
              <span class="part-detail">الكمية: ${p.qty} × ${(p.unit_price || p.unit_cost || 0).toLocaleString()} ج.م</span>
            </div>
            <div class="refund-part-toggle">
              <button type="button" class="active-return" onclick="toggleRefundPartAction(this,'return')" data-action="return" title="رجع للمخزون"><i data-lucide="check-circle" style="width:14px;height:14px;"></i> رجع</button>
              <button type="button" onclick="toggleRefundPartAction(this,'loss')" data-action="loss" title="خسارة - لا ترجع"><i data-lucide="x" style="width:14px;height:14px;"></i> خسارة</button>
            </div>
          </div>
        `).join('');
        window.refreshLucideIcons?.();
      } else {
        partsSection.style.display = 'none';
      }
    } catch (e) {
      Logger.warn('Could not fetch parts for refund:', e);
      partsSection.style.display = 'none';
    }
  }

  // Reset form
  const reasonEl = document.getElementById('refundReason');
  if (reasonEl) reasonEl.value = '';
  const walletTypeEl = document.getElementById('refundWalletTypeSelect');
  if (walletTypeEl) walletTypeEl.value = 'cash';
  const walletIdGroup = document.getElementById('refundWalletIdGroup');
  if (walletIdGroup) walletIdGroup.style.display = 'none';
}

function toggleRefundPartAction(btn, action) {
  const container = btn.closest('.refund-part-toggle');
  container.querySelectorAll('button').forEach(b => {
    b.classList.remove('active-return', 'active-loss');
  });
  btn.classList.add(action === 'return' ? 'active-return' : 'active-loss');
}

async function onRefundWalletTypeChange() {
  const walletType = document.getElementById('refundWalletTypeSelect')?.value;
  const walletIdGroup = document.getElementById('refundWalletIdGroup');
  const walletIdSelect = document.getElementById('refundWalletIdSelect');

  if (walletType === 'mobile_wallet' || walletType === 'bank') {
    try {
      const wallets = await apiRequest(`elos-db://payment-wallets?type=${walletType === 'mobile_wallet' ? 'mobile' : 'bank'}`);
      walletIdSelect.innerHTML = wallets.map(w => `<option value="${w.id}">${escapeHtml(w.name)}</option>`).join('');
      walletIdGroup.style.display = 'block';
    } catch (err) {
      Logger.warn('Could not load wallets for refund:', err);
      walletIdGroup.style.display = 'none';
    }
  } else {
    walletIdGroup.style.display = 'none';
  }
}

async function confirmRefund() {
  if (!currentTicket || !currentRepairId) {
    showToast('لا توجد تذكرة مفتوحة', 'error');
    return;
  }

  // التحقق من السبب
  const reason = document.getElementById('refundReason')?.value?.trim();
  if (!reason) {
    showToast('يجب كتابة سبب المرتجع', 'error');
    document.getElementById('refundReason')?.focus();
    return;
  }

  // جمع بيانات المحفظة
  const walletType = document.getElementById('refundWalletTypeSelect')?.value || 'cash';
  const walletId = document.getElementById('refundWalletIdSelect')?.value || null;

  // 💰 المبلغ من الخانة القابلة للتعديل (استرداد كامل أو جزئي) — مقلّم على
  //    إجمالي التذكرة بعد الخصم. نفس منطق السيرفر: الكاش الراجع بحد المحصّل
  //    والباقي بيتشال من دين العميل
  const maxRefund = Number(currentTicket._refundAmount || currentTicket.total_cost || 0);
  const enteredVal = Number(document.getElementById('refundAmountInput')?.value);
  const refundAmount = Number.isFinite(enteredVal) && enteredVal > 0
    ? Math.min(enteredVal, maxRefund)
    : maxRefund;
  const totalPaidForRefund = Number(currentTicket._refundTotalPaid ?? currentTicket._refundCashBack ?? refundAmount);
  const cashBack = Math.min(refundAmount, totalPaidForRefund);
  const debtCancel = Math.max(0, refundAmount - cashBack);

  if (refundAmount <= 0) {
    showToast('لا يوجد مبلغ للاسترداد', 'error');
    return;
  }

  // جمع قرارات القطع
  const partsDecisions = [];
  document.querySelectorAll('#refundPartsList .refund-part-item').forEach(item => {
    const partId = parseInt(item.dataset.partId);
    const activeBtn = item.querySelector('.refund-part-toggle button.active-return, .refund-part-toggle button.active-loss');
    const action = activeBtn?.classList.contains('active-loss') ? 'loss' : 'return';
    partsDecisions.push({ part_id: partId, action });
  });

  // بناء رسالة التأكيد مع تفاصيل القطع
  const returnCount = partsDecisions.filter(p => p.action === 'return').length;
  const lossCount = partsDecisions.filter(p => p.action === 'loss').length;
  let partsMsg = '';
  if (partsDecisions.length > 0) {
    partsMsg = `\n\n<strong>القطع:</strong> ${returnCount > 0 ? `<i data-lucide="check-circle" style="width:14px;height:14px;"></i> ${returnCount} قطعة ترجع للمخزون` : ''}${returnCount > 0 && lossCount > 0 ? ' | ' : ''}${lossCount > 0 ? `<i data-lucide="x" style="width:14px;height:14px;"></i> ${lossCount} قطعة خسارة` : ''}`;
  }

  // رسالة التأكيد — تفصيلة الكاش الراجع vs الآجل اللي بيتشال من الحساب
  let refundBreakdown = '';
  if (cashBack > 0 && debtCancel > 0) {
    refundBreakdown = `سيتم رد <strong>${cashBack.toLocaleString()} ج.م</strong> كاش للعميل + إلغاء <strong>${debtCancel.toLocaleString()} ج.م</strong> (آجل غير مدفوع) من كشف حسابه`;
  } else if (cashBack > 0) {
    refundBreakdown = `سيتم استرداد مبلغ <strong>${cashBack.toLocaleString()} ج.م</strong> للعميل`;
  } else {
    refundBreakdown = `التذكرة آجلة والعميل لم يدفع — سيتم إلغاء <strong>${debtCancel.toLocaleString()} ج.م</strong> من كشف حسابه (بدون رد كاش)`;
  }
  // 💰 استرداد جزئي؟ نوضح الفرق الممسوك
  if (refundAmount < maxRefund - 0.001) {
    refundBreakdown += `<br><span style="color:var(--warning);">استرداد جزئي — هيتم مسك <strong>${(maxRefund - refundAmount).toLocaleString()} ج.م</strong> من إجمالي ${maxRefund.toLocaleString()} ج.م</span>`;
  }

  // تأكيد بالمودال المخصص
  const confirmed = await showCustomConfirm({
    icon: '<i data-lucide="undo-2" style="width:20px;height:20px;"></i>',
    title: 'تأكيد المرتجع',
    message: `${refundBreakdown} وتغيير حالة التذكرة إلى "مرتجع".\n\nالسبب: ${reason}${partsMsg}`,
    okText: '<i data-lucide="undo-2" style="width:16px;height:16px;"></i> تأكيد المرتجع',
    cancelText: 'إلغاء',
    danger: true
  });

  if (!confirmed) return;

  const btn = document.getElementById('btnConfirmRefund');
  if (btn) {
    btn.disabled = true;
    btn.innerHTML = '<span><i data-lucide="hourglass" style="width:16px;height:16px;"></i></span> <span>جاري معالجة المرتجع...</span>';
    window.refreshLucideIcons?.();
  }

  try {
    // ✅ apiRequest بدل fetch الخام — بيضيف x-session-id (كان ناقص) وبيرمي
    //    الخطأ برسالته من غير التعامل اليدوي مع النص
    const result = await apiRequest(`elos-db://repairs/${currentRepairId}/refund`, {
      method: 'POST',
      body: JSON.stringify({
        reason,
        refund_amount: refundAmount,
        refund_wallet_type: walletType,
        refund_wallet_id: walletId,
        parts_decisions: partsDecisions
      })
    });

    if (result.ok) {
      const rc = Number(result.cash_refund || 0);
      const rd = Number(result.debt_cancelled || 0);
      if (rc > 0 && rd > 0) showToast(`✅ تم المرتجع: رد ${rc.toLocaleString()} ج.م كاش + إلغاء ${rd.toLocaleString()} ج.م من حساب العميل`, 'success', 5000);
      else if (rd > 0) showToast(`✅ تم المرتجع: إلغاء ${rd.toLocaleString()} ج.م من حساب العميل (تذكرة آجلة — بدون رد كاش)`, 'success', 5000);
      else showToast('✅ تم المرتجع والاسترداد بنجاح', 'success');

      // تحديث حالة التذكرة في الـ UI
      currentTicket.status = 'refunded';

      // تحديث status badge
      const statusConfig = STATUS_CONFIG['refunded'];
      const statusEl = document.getElementById('detailStatus');
      if (statusEl) {
        statusEl.innerHTML = `<span class="status-badge ${statusConfig.class}">${statusConfig.label}</span>`;
      }

      // إخفاء section المرتجع
      const refundSection = document.getElementById('refundSection');
      if (refundSection) refundSection.style.display = 'none';

      // إخفاء section تغيير الحالة
      const changeStatusSection = document.getElementById('changeStatusSection');
      if (changeStatusSection) changeStatusSection.style.display = 'none';

      // تحديث الجدول والإحصائيات
      const ticketIndex = tickets.findIndex(t => t.id === currentTicket.id);
      if (ticketIndex !== -1) tickets[ticketIndex].status = 'refunded';

      renderTicketsTable();
      await updateDashboardStats();
      await loadTicketEvents(currentRepairId);
      updateStatusStepper('refunded');
      populateSummaryCard(currentTicket);
    }
  } catch (error) {
    Logger.error('Refund failed:', error);
    showToast(error.message || 'فشل في عملية المرتجع', 'error');
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.innerHTML = '<span><i data-lucide="undo-2" style="width:16px;height:16px;"></i></span> <span>تأكيد المرتجع والاسترداد</span>';
      window.refreshLucideIcons?.();
    }
  }
}

async function confirmCancellation(note, totalPaid) {
  const refundChoice = document.querySelector('input[name="refundChoice"]:checked')?.value;
  const walletType = document.getElementById('refundWalletType')?.value || 'cash';
  const walletId = document.getElementById('refundWalletId')?.value || null;

  closeRefundModal();

  // تغيير الحالة مع معلومات الاسترداد
  const refundInfo = refundChoice === 'refund' ? {
    refund: true,
    refund_amount: totalPaid,
    refund_wallet_type: walletType,
    refund_wallet_id: walletId
  } : { refund: false };

  await executeStatusChange('cancelled', note, refundInfo);
}

// ═══════════════════════════════════════════════════════════════
// 🔄 EXECUTE STATUS CHANGE - تنفيذ تغيير الحالة
// ═══════════════════════════════════════════════════════════════
// ═══════════════════════════════════════════════════════════════
// 🔀 نواة تغيير الحالة — مستقلة عن مودال التفاصيل
//    executeStatusChange كانت بتقرا currentRepairId و currentTicket
//    وبتكتب في DOM المودال على طول. الكانبان محتاج يغيّر الحالة
//    والمودال مقفول، ولو استعملنا الدالة زي ما هي:
//      · الطلب بيتبني من currentRepairId — لو شايل id قديم بيغيّر حالة
//        **التذكرة الغلط**
//      · currentTicket.status = ... بترمي TypeError لو null، وهي بعد
//        الـPUT جوه الـtry — فالسيرفر بينفّذ والمستخدم يشوف «فشل»
//      · بتنده renderTicketsTable بس، فالبورد عمره ما بيتحدث
// ═══════════════════════════════════════════════════════════════
function isDetailsModalOpen() {
  return !!document.getElementById('detailsModal')?.classList.contains('active');
}

// الـPUT بس — من غير DOM ولا متغيرات عامة
async function putTicketStatus(ticketId, newStatus, note, refundInfo = null) {
  const requestBody = { status: newStatus, note: note || null };
  if (refundInfo) Object.assign(requestBody, refundInfo);
  return apiRequest(`elos-db://repairs/${ticketId}/status`, {
    method: 'PUT',
    body: JSON.stringify(requestBody)
  });
}

// التوست الواعي بالإلغاء بمرحلتين
function statusChangeToast(result) {
  if (typeof showToast !== 'function') return;
  const cancelStage = result.cancel_stage || null;
  if (cancelStage === 'mark') {
    showToast('🚫 تم إلغاء الصيانة — الجهاز في قسم "جاهز للتسليم" لحين تسليمه للعميل', 'success', 4500);
  } else if (cancelStage === 'finalize') {
    showToast('📦 تم تسليم الجهاز وإقفال التذكرة الملغية', 'success');
  } else {
    const statusLabel = STATUS_CONFIG[result.status]?.label || result.status;
    showToast(`تم تحديث الحالة إلى: ${statusLabel}`, 'success');
  }
}

// تحديث نسخ التذكرة في الذاكرة + إعادة رسم العرض النشط (جدول أو كانبان)
async function applyStatusResultToLists(ticketId, effectiveStatus, result) {
  // allTickets = tickets.slice() — نسخة سطحية، فنفس الكائن. تعديل واحد
  // بيبان في التلاتة (tickets / allTickets / filteredTickets).
  const t = (typeof tickets !== 'undefined' && tickets)
    ? tickets.find(x => x.id === ticketId)
    : null;
  if (t) {
    t.status = effectiveStatus;
    if (result?.ticket) {
      t.cancel_pending = result.ticket.cancel_pending || 0;
      if (result.ticket.updated_at) t.updated_at = result.ticket.updated_at;
    }
  }
  // بيعيد اشتقاق filteredTickets و displayUnits وينده refreshCurrentView
  // اللي بيرسم العرض النشط أيًا كان. مش loadTickets — دي إعادة جلب كاملة.
  applyRepairsQuickSearch(false);
  await updateDashboardStats();
}

async function executeStatusChange(newStatus, note, refundInfo = null) {
  Logger.log('[EXECUTE] executeStatusChange called with:', { newStatus, note, refundInfo });

  if (currentRepairId == null) {
    Logger.error('[EXECUTE] مفيش تذكرة محدّدة');
    return;
  }

  const statusSelect = document.getElementById('changeStatusSelect');
  const btnChangeStatus = document.getElementById('btnChangeStatus');

  // ⚠️ كان: if (!btnChangeStatus) return; — وده كان بيلغي العملية كلها
  //    لو الزرار مش موجود. بقى الزرار اختياري.
  let originalText = '';
  if (btnChangeStatus) {
    btnChangeStatus.disabled = true;
    originalText = btnChangeStatus.innerHTML;
    btnChangeStatus.innerHTML = '<span>⏳</span> <span>جاري التحديث...</span>';
  }

  try {
    // 🛡️ مدة الضمان اللي اتختارت في مودال التسليم
    let _extra = refundInfo;
    const _wdSent = (newStatus === 'delivered' && pendingDeliveryWarranty != null) ? pendingDeliveryWarranty : null;
    if (_wdSent != null) _extra = Object.assign({}, refundInfo || {}, { warranty_days: _wdSent });
    pendingDeliveryWarranty = null;
    const result = await putTicketStatus(currentRepairId, newStatus, note, _extra);
    if (_wdSent != null && currentTicket && (result.status || newStatus) === 'delivered') {
      currentTicket.warranty_days = _wdSent;
      const _n = new Date(), _p = (x) => String(x).padStart(2, '0');
      currentTicket.delivered_at = currentTicket.delivered_at || `${_n.getFullYear()}-${_p(_n.getMonth() + 1)}-${_p(_n.getDate())} ${_p(_n.getHours())}:${_p(_n.getMinutes())}:00`;
    }

    Logger.log('✅ Status changed:', result);

    // 🚫 السيرفر ممكن يحوّل الحالة (إلغاء بمرحلتين): طلب الإلغاء → ready+cancel_pending،
    // وتسليم تذكرة ملغية → إقفال نهائي cancelled — نكمل على الحالة الفعلية
    newStatus = result.status || newStatus;

    statusChangeToast(result);

    // Play success sound if available
    if (typeof playSound === 'function') {
      playSound('success');
    }

    // القوايم والعرض النشط (بيغطي الجدول والكانبان)
    await applyStatusResultToLists(currentRepairId, newStatus, result);

    // ═══ من هنا لتحت: تحديثات مودال التفاصيل. بتتخطى لو مقفول ═══
    if (!isDetailsModalOpen()) {
      releaseAdoptedTicket();
      return;
    }

    // Update current ticket status
    if (currentTicket) currentTicket.status = newStatus;

    // Update UI immediately (no full reload)
    // 1. Update status badge in modal
    const statusConfig = STATUS_CONFIG[newStatus] || STATUS_CONFIG['received'];
    document.getElementById('detailStatus').innerHTML = `<span class="status-badge ${statusConfig.class}">${statusConfig.label}</span>`;

    // 2. Update status select value
    if (statusSelect) {
      statusSelect.value = newStatus;
      
      // Disable if new status is delivered or cancelled
      const isLocked = newStatus === 'delivered' || newStatus === 'cancelled' || newStatus === 'refunded';
      statusSelect.disabled = isLocked;
      btnChangeStatus.disabled = isLocked;
      
      const statusChangeMessage = document.getElementById('statusChangeMessage');
      if (statusChangeMessage) {
        statusChangeMessage.style.display = isLocked ? 'block' : 'none';
      }
    }

    // 3. Clear note field
    const statusNote = document.getElementById('changeStatusNote');
    if (statusNote) {
      statusNote.value = '';
    }

    // 4. Append history item to detailHistoryList
    const historyList = document.getElementById('detailHistoryList');
    if (historyList) {
      const now = new Date();
      const timeStr = now.toLocaleString('ar-EG-u-nu-latn');
      const userName = window.currentUser?.username || window.currentUser?.name || 'نظام';
      const statusLabel = STATUS_CONFIG[newStatus]?.label || newStatus;
      
      // Remove empty state if exists
      const emptyState = historyList.querySelector('.empty-state');
      if (emptyState) {
        emptyState.remove();
      }
      
      const historyItem = document.createElement('div');
      historyItem.className = 'history-item';
      historyItem.innerHTML = `
        <span class="history-icon"><i data-lucide="refresh-cw" style="width:16px;height:16px;"></i></span>
        <div class="history-content">
          <div class="history-title">تم تغيير الحالة إلى: ${window.escapeHtml(statusLabel)}${note ? ' - ' + window.escapeHtml(note) : ''}</div>
          <div class="history-meta">${window.escapeHtml(userName)} • ${timeStr}</div>
        </div>
      `;
      // Insert at the top
      historyList.insertBefore(historyItem, historyList.firstChild);
      window.refreshLucideIcons?.();
    }

    // 5/6/7. (تحديث القوايم + إعادة رسم العرض + إحصائيات اللوحة اتنقلوا
    //         لـapplyStatusResultToLists فوق — بيشتغلوا سواء المودال
    //         مفتوح أو مقفول، وبيرسموا الكانبان كمان مش الجدول بس)
    if (result.ticket && currentTicket) currentTicket.cancel_pending = result.ticket.cancel_pending || 0;

    // 8. Reload events to show new status_change event
    await loadTicketEvents(currentRepairId);

    // 9. Re-fetch ticket details to ensure we have latest data
    try {
      const data = await apiRequest(`elos-db://repairs/${currentRepairId}`);
      const updatedTicket = data.ticket || data;
      currentTicket = updatedTicket;
    } catch (err) {
      Logger.error('Failed to reload ticket details:', err);
    }

    // 10. ✅ تحديث شريط التقدم وبطاقة الملخص
    updateStatusStepper(newStatus);
    if (currentTicket) {
      currentTicket.status = newStatus;
      populateSummaryCard(currentTicket);
    }
    updateTicketNextAction();

  } catch (error) {
    Logger.error('Failed to change status:', error);
    if (typeof showToast === 'function') {
      showToast(error.message || 'فشل في تحديث الحالة', 'error');
    }
  } finally {
    // Re-enable button (unless locked) — الزرار اختياري دلوقتي
    if (btnChangeStatus) {
      const st = currentTicket?.status;
      btnChangeStatus.disabled = st === 'delivered' || st === 'cancelled' || st === 'refunded';
      btnChangeStatus.innerHTML = originalText;
    }
  }
}

// ═══════════════════════════════════════════════════════════════
// 🎯 مدخل تغيير الحالة من لوحة الكانبان (المودال مقفول)
//    بيكرر حراس السيرفر قبل ما يبعت، عشان المستخدم يشوف سبب مفهوم
//    بدل رسالة 400/409 جاية من الباك اند.
// ═══════════════════════════════════════════════════════════════
// ═══════════════════════════════════════════════════════════════
// 🏁 نتيجة الصيانة
// ═══════════════════════════════════════════════════════════════
// النصوص والاشتقاق والسبب في js/repair-warranty-text.js (دوال نقية — نفس
// الملف اللي الراوت بيقرر بيه السبب، والتستات: tests/repair-warranty-text.test.js)
const REPAIR_RESULT_LABEL = ElosRepairWarranty.REPAIR_RESULT_LABEL;

// الاشتقاق القديم — بيفضل هو الافتراضي لما الفني مايحددش نتيجة.
// (كل التذاكر القديمة `repair_result` فيها NULL، فمفيش أي تغيير عندهم.)
function derivedRepairResult(ticket) {
  return ElosRepairWarranty.derivedRepairResult(ticket);
}

// بتملي السيليكت وخانة السبب والتلميحة من التذكرة المفتوحة
function syncRepairResultUI(ticket) {
  const sel = document.getElementById('repairResultSelect');
  if (!sel || !ticket) return;
  sel.value = ticket.repair_result || '';
  syncRepairResultReasonUI(ticket, true);
  syncRepairResultHint(ticket);
}

// التلميحة = النص اللي هيروح في الرسالة بالظبط (بالسبب)
function syncRepairResultHint(ticket) {
  const hint = document.getElementById('repairResultHint');
  if (!hint || !ticket) return;
  const effective = ElosRepairWarranty.repairResultText(ticket);
  hint.textContent = ticket.repair_result
    ? `رسالة الواتساب هتقول: «${effective}»`
    : `تلقائي — رسالة الواتساب هتقول: «${effective}» (حسب حالة التذكرة)`;
}

// 📝 خانة السبب: بتبان مع «لم يتم التصليح» / «العميل رفض الإصلاح» بس،
//    واسمها بيتبع النتيجة. fill = املاها من المتخزّن (فتح تذكرة / بعد حفظ)
function syncRepairResultReasonUI(ticket, fill) {
  const wrap = document.getElementById('repairResultReasonWrap');
  const input = document.getElementById('repairResultReasonInput');
  if (!wrap || !input) return;
  const result = ticket && ticket.repair_result;
  const show = ElosRepairWarranty.resultTakesReason(result);
  wrap.style.display = show ? '' : 'none';
  const label = document.getElementById('repairResultReasonLabel');
  if (label) label.textContent = ElosRepairWarranty.resultReasonLabel(result);
  if (!show) {
    clearTimeout(_rrReasonTimer);
    input.value = '';
  } else if (fill && document.activeElement !== input) {
    input.value = (ticket && ticket.repair_result_reason) || '';
  }
}

// 🔁 كل حفظ للنتيجة/السبب بيمشي في طابور واحد — اختيار نتيجة وكتابة سبب
//    وراها على طول مايطلعوش طلبين متعارضين (النتيجة الأول وبعدها السبب).
let _rrSaveChain = Promise.resolve();
let _rrReasonTimer = null;
function _rrEnqueue(job) {
  _rrSaveChain = _rrSaveChain.then(job, job);
  return _rrSaveChain;
}

// 🔑 الجسم فيه النتيجة و/أو السبب **بس** — السيرفر بيسمح بتعديلهم بعد
//    التسليم وإقفال اليوم بس لما يكونوا هم الحاجة الوحيدة المتغيّرة.
async function _rrPut(ticketId, payload) {
  return apiRequest(`elos-db://repairs/${ticketId}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
}

// الرد بيرجّع النتيجة والسبب المتخزّنين فعلاً (السيرفر بيمسح السبب مع أي نتيجة تانية)
function _rrApplySaved(ticketId, res, fallback) {
  if (!currentTicket || Number(currentTicketId) !== Number(ticketId)) return false;
  const saved = res && typeof res === 'object' && 'repair_result' in res ? res : fallback;
  currentTicket.repair_result = saved.repair_result || null;
  currentTicket.repair_result_reason = saved.repair_result_reason || null;
  return true;
}

async function saveRepairResult() {
  const sel = document.getElementById('repairResultSelect');
  if (!sel || !currentTicketId) return;
  const ticketId = currentTicketId;
  const value = sel.value || '';
  const takesReason = ElosRepairWarranty.resultTakesReason(value);
  // نتيجة بتاخد سبب → السبب اللي في الخانة بيتبعت **معاها في نفس الطلب**
  // (من «لم يتم» لـ«رفض» بيفضل زي ما هو، وكتابة لسه ماتحفظتش ماتضيعش)
  const reasonInput = document.getElementById('repairResultReasonInput');
  const payload = { repair_result: value };
  if (takesReason && reasonInput) payload.repair_result_reason = ElosRepairWarranty.cleanResultReason(reasonInput.value);
  // الخانة بتبان/تختفي فوراً؛ لو النتيجة مابتاخدش سبب الخانة بتتمسح
  clearTimeout(_rrReasonTimer);
  syncRepairResultReasonUI({ repair_result: value }, false);
  return _rrEnqueue(async () => {
    try {
      const res = await _rrPut(ticketId, payload);
      if (!_rrApplySaved(ticketId, res, { repair_result: value || null,
        repair_result_reason: takesReason ? (payload.repair_result_reason || null) : null })) return;
      syncRepairResultReasonUI(currentTicket, true);
      syncRepairResultHint(currentTicket);
      showToast(value ? `النتيجة اتسجّلت: ${REPAIR_RESULT_LABEL[value]}` : 'النتيجة رجعت تلقائي', 'success', 1800);
    } catch (e) {
      showToast('تعذّر حفظ نتيجة الصيانة: ' + (e?.message || ''), 'error');
      // رجّع السيليكت لآخر قيمة محفوظة عشان مايفضلش مكذوب عليه
      sel.value = (currentTicket && currentTicket.repair_result) || '';
      if (currentTicket) syncRepairResultReasonUI(currentTicket, true);
    }
  });
}
window.saveRepairResult = saveRepairResult;

// وقفة كتابة (900ms) = حفظ؛ والتلميحة بتتحدّث مع كل حرف
function onRepairResultReasonInput() {
  const input = document.getElementById('repairResultReasonInput');
  const sel = document.getElementById('repairResultSelect');
  if (currentTicket && input) {
    // النتيجة من السيليكت (ممكن حفظها لسه ماخلصش)
    syncRepairResultHint({ ...currentTicket, repair_result: (sel && sel.value) || currentTicket.repair_result, repair_result_reason: input.value });
  }
  clearTimeout(_rrReasonTimer);
  _rrReasonTimer = setTimeout(() => saveRepairResultReason(), 900);
}
window.onRepairResultReasonInput = onRepairResultReasonInput;

async function saveRepairResultReason() {
  clearTimeout(_rrReasonTimer);
  const input = document.getElementById('repairResultReasonInput');
  if (!input || !currentTicketId) return;
  const ticketId = currentTicketId;
  // القيمة وقت الحدث (blur بييجي قبل onchange بتاع السيليكت اللي ممكن يمسح الخانة)
  const reason = ElosRepairWarranty.cleanResultReason(input.value);
  return _rrEnqueue(async () => {
    // النتيجة بتتقري وقت الإرسال (بعد ما أي حفظ نتيجة قبله خلص). لو التذكرة
    // اتقفلت في النص الحفظ بيكمل والسيرفر هو اللي بيقرر (بيتجاهل السبب لو
    // النتيجة مابتاخدش سبب)
    const open = currentTicket && Number(currentTicketId) === Number(ticketId);
    if (open && !ElosRepairWarranty.resultTakesReason(currentTicket.repair_result)) return;
    if (open && reason === (currentTicket.repair_result_reason || '')) return;
    try {
      const res = await _rrPut(ticketId, { repair_result_reason: reason });
      if (!_rrApplySaved(ticketId, res, { repair_result: open ? currentTicket.repair_result : null, repair_result_reason: reason || null })) return;
      syncRepairResultReasonUI(currentTicket, true);
      syncRepairResultHint(currentTicket);
      showToast(reason ? 'السبب اتسجّل' : 'السبب اتمسح', 'success', 1800);
    } catch (e) {
      showToast('تعذّر حفظ السبب: ' + (e?.message || ''), 'error');
    }
  });
}
window.saveRepairResultReason = saveRepairResultReason;

async function changeTicketStatusFromBoard(ticketId, newStatus, note = 'من لوحة الكانبان') {
  const ticket = (typeof allTickets !== 'undefined' && allTickets)
    ? allTickets.find(t => t.id === ticketId) : null;
  if (!ticket) {
    showToast('التذكرة مش موجودة في القايمة — حدّث الصفحة', 'error');
    return false;
  }

  // db.js:24864 — السيرفر بيرفض نفس الحالة بـ400
  if (ticket.status === newStatus) return false;

  // db.js:24872 — TERMINAL_STATES بترجّع 409
  if (TICKET_TERMINAL_STATUSES.has(ticket.status)) {
    showToast('تذكرة مُسلَّمة أو ملغية أو مرتجعة مايتغيرش حالتها. للاسترداد استخدم المرتجع من داخل التذكرة.', 'warning', 4500);
    return false;
  }

  if (isTicketFinanciallyClosed(ticket)) {
    showToast('التذكرة مقفولة ماليًا — افتحها واعمل تذكرة تعديل', 'warning', 4000);
    return false;
  }

  // التسليم والإلغاء ليهم مسار تأكيد كامل (استرداد / تسليم آجل) —
  // بنتبنّى التذكرة ونعدّي على نفس المسار بدل ما نكرره
  if (newStatus === 'delivered' || newStatus === 'cancelled') {
    await boardConfirmStatus(ticketId, newStatus);
    return true;
  }

  const card = document.querySelector(`.kanban-card[data-ticket-id="${ticketId}"]`);
  card?.classList.add('is-updating');
  try {
    const result = await putTicketStatus(ticketId, newStatus, note);
    statusChangeToast(result);
    if (typeof playSound === 'function') playSound('success');
    await applyStatusResultToLists(ticketId, result.status || newStatus, result);
    return true;
  } catch (error) {
    Logger.error('[BOARD] Failed to change status:', error);
    // رسالة السيرفر موجّهة للمستخدم فعلًا (قفل اليوم مثلاً) — بنعرضها زي ما هي
    showToast(error.message || 'فشل في تحديث الحالة', 'error', 4500);
    card?.classList.remove('is-updating');
    return false;
  }
}
window.changeTicketStatusFromBoard = changeTicketStatusFromBoard;

// ═══════════════════════════════════════════════════════════════
// 🤝 تبنّي التذكرة — التسليم والإلغاء من البورد بيعدّوا على نفس التأكيد
//    مسار التأكيد (changeRepairStatus → مودال التسليم الآجل / مودال
//    المرتجع → confirmCancellation → executeStatusChange) كله بيقرا
//    currentTicket / currentRepairId. إعادة كتابته للبورد = تكرار ~500
//    سطر بيمسّوا المحافظ والعملاء وحساب الاسترداد.
//    فبدل ما نفتح المودال، بنتبنّى التذكرة في المتغيرات العامة مؤقتًا.
// ═══════════════════════════════════════════════════════════════
let _boardAdoptedId = null;

async function withAdoptedTicket(ticketId, fn) {
  if (isDetailsModalOpen()) return fn();   // متبنّاة أصلًا

  // بنجيب التذكرة من السيرفر مش من القايمة: ده قرار مالي، وصف قايمة
  // عمره لحد 30 ثانية مش مصدر موثوق للمتبقي والحالة
  const data = await apiRequest(`elos-db://repairs/${ticketId}`);
  const ticket = data.ticket || data;
  currentTicket = ticket;
  currentTicketId = ticketId;
  currentRepairId = ticketId;
  _boardAdoptedId = ticketId;

  // changeRepairStatus بتقرا الحالة الجديدة من السيليكت وبتقارنها
  // بـcurrentTicket.status — فلازم السيليكت يبقى على الحقيقة
  const sel = document.getElementById('changeStatusSelect');
  if (sel) sel.value = ticket.status || 'received';

  return fn();
}

// ⚠️ التحرير **مش** بيحصل بعد fn على طول: changeRepairStatus بترجع
//    قبل ما المستخدم يرد على مودال الاسترداد/التسليم الآجل (بتعمل
//    return وتسيب المودال مفتوح). فالتحرير من كل مسارات الخروج.
function releaseAdoptedTicket() {
  if (_boardAdoptedId == null) return;
  if (isDetailsModalOpen()) { _boardAdoptedId = null; return; }
  _boardAdoptedId = null;
  currentTicket = null;
  currentTicketId = null;
  currentRepairId = null;
}
window.releaseAdoptedTicket = releaseAdoptedTicket;

// التسليم أو الإلغاء من البورد — بيورّث مسار التأكيد كامل
async function boardConfirmStatus(ticketId, newStatus) {
  try {
    await withAdoptedTicket(ticketId, async () => {
      const sel = document.getElementById('changeStatusSelect');
      if (sel) sel.value = newStatus;
      await changeRepairStatus();
    });
  } catch (err) {
    Logger.error('[BOARD] confirm status failed:', err);
    showToast(err.message || 'فشل تنفيذ العملية', 'error');
    releaseAdoptedTicket();
  }
}
window.boardConfirmStatus = boardConfirmStatus;

// ═══════════════════════════════════════════════════════════════
// 📜 LOAD TICKET EVENTS
// ═══════════════════════════════════════════════════════════════
async function loadTicketEvents(ticketId) {
  try {
    const data = await apiRequest(`elos-db://repairs/${ticketId}/events`);
    // API returns events array directly or wrapped in object
    const events = Array.isArray(data) ? data : (data.events || []);
    renderTicketEvents(events);
  } catch (error) {
    Logger.error('Failed to load ticket events:', error);
    // Fallback to empty state
    renderTicketEvents([]);
  }
}

function renderTicketEvents(events) {
  const container = document.getElementById('detailHistoryList');
  if (!container) return;

  if (!events || events.length === 0) {
    container.innerHTML = `
      <div class="empty-state" style="padding: 20px;">
        <span class="icon" style="font-size: 32px;"><i data-lucide="clipboard-list" style="width:32px;height:32px;"></i></span>
        <div class="title" style="font-size: 14px;">لا يوجد سجل أحداث</div>
      </div>
    `;
    window.refreshLucideIcons?.();
    return;
  }

  container.innerHTML = events.map(item => {
    const date = item.created_at ? new Date(item.created_at).toLocaleString('ar-EG-u-nu-latn') : '';

    // Build description from event
    let description = '';
    let icon = 'pin';

    if (item.event_type === 'status_change') {
      const fromLabel = getStatusLabel(item.from_status);
      const toLabel = getStatusLabel(item.to_status);
      description = `تغيير الحالة: ${fromLabel} → ${toLabel}`;
      icon = getHistoryIcon(item.to_status || 'status_change');
    } else if (item.event_type === 'received' || (item.from_status === null && item.to_status)) {
      const toLabel = getStatusLabel(item.to_status);
      description = `تم الاستلام - الحالة: ${toLabel}`;
      icon = 'clipboard-list';
    } else if (item.event_type === 'part_consumed') {
      description = item.note || 'استهلاك قطعة غيار';
      icon = 'check-circle';
    } else if (item.event_type === 'part_released') {
      description = item.note || 'فك حجز قطعة غيار';
      icon = 'lock-open';
    } else if (item.event_type === 'client_linked') {
      description = 'ربط بعميل مسجّل';
      icon = 'user-check';
    } else if (item.event_type === 'note') {
      description = item.note || 'ملاحظة';
      icon = 'file-text';
    } else if (String(item.event_type || '').startsWith('hold')) {
      description = item.note || 'إيقاف الإصلاح';
      icon = getHistoryIcon(item.event_type);
    } else {
      description = item.note || 'حدث غير محدد';
    }

    // الملاحظة بتتلزق بس على الأحداث اللي وصفها مش هو الملاحظة نفسها —
    // كانت بتتكرر مرتين في السطر (قطع الغيار/الضمان/…)
    if (item.note && description !== item.note && item.event_type !== 'note') {
      description += ` - ${item.note}`;
    }

    return `
      <div class="history-item">
        <span class="history-icon"><i data-lucide="${icon}" style="width:16px;height:16px;"></i></span>
        <div class="history-content">
          <div class="history-title">${window.escapeHtml(description)}</div>
          <div class="history-meta">${window.escapeHtml(item.created_by || '')} • ${date}</div>
        </div>
      </div>
    `;
  }).join('');

  window.refreshLucideIcons?.();
}

function renderTicketHistory(history) {
  const container = document.getElementById('detailHistoryList');
  if (!container) return;

  if (!history || history.length === 0) {
    container.innerHTML = `
      <div class="empty-state" style="padding: 20px;">
        <span class="icon" style="font-size: 32px;"><i data-lucide="clipboard-list" style="width:32px;height:32px;"></i></span>
        <div class="title" style="font-size: 14px;">لا يوجد سجل أحداث</div>
      </div>
    `;
    window.refreshLucideIcons?.();
    return;
  }

  container.innerHTML = history.map(item => {
    const date = item.created_at ? new Date(item.created_at).toLocaleString('ar-EG-u-nu-latn') : '';
    
    // Build description from status change
    let description = '';
    if (item.from_status === null && item.to_status) {
      description = `تم الاستلام - الحالة: ${getStatusLabel(item.to_status)}`;
    } else if (item.from_status && item.to_status) {
      description = `تغيير الحالة: ${getStatusLabel(item.from_status)} → ${getStatusLabel(item.to_status)}`;
    } else {
      description = item.note || 'حدث غير محدد';
    }
    
    if (item.note) {
      description += ` - ${item.note}`;
    }
    
    const icon = getHistoryIcon(item.to_status || 'status_change');

    return `
      <div class="history-item">
        <span class="history-icon"><i data-lucide="${icon}" style="width:16px;height:16px;"></i></span>
        <div class="history-content">
          <div class="history-title">${window.escapeHtml(description)}</div>
          <div class="history-meta">${window.escapeHtml(item.created_by || '')} • ${date}</div>
        </div>
      </div>
    `;
  }).join('');

  window.refreshLucideIcons?.();
}

function getStatusLabel(status) {
  return STATUS_CONFIG[status]?.label || status || '-';
}

function getHistoryIcon(status) {
  const icons = {
    'received': 'clipboard-list',
    'diagnosing': 'search',
    'waiting_approval': 'hourglass',
    'in_repair': 'wrench',
    'ready': 'check-circle',
    'delivered': 'check-circle',
    'cancelled': 'x',
    'status_change': 'refresh-cw',
    'payment': 'wallet',
    'hold': 'pause-circle',
    'hold_approved': 'check-circle',
    'hold_rejected': 'undo-2'
  };
  return icons[status] || 'pin';
}

// ═══════════════════════════════════════════════════════════════
// 🔧 REPAIR PARTS MANAGEMENT
// ═══════════════════════════════════════════════════════════════
let allRepairParts = [];
let ticketParts = [];

let _repairPartsLoadedAt = 0;
async function loadRepairParts(force = false) {
  try {
    // ⚡ cache: الكتالوج بيتحمّل كامل كل مرة تفتح تذكرة. لو محمّل من أقل من 20 ثانية نعيد الرسم
    // بس من غير fetch (يقلّل الضغط على الـmain process المتزامن). التحديث الصريح بيمرّر force=true.
    if (!force && Array.isArray(allRepairParts) && allRepairParts.length && (Date.now() - _repairPartsLoadedAt) < 20000) {
      renderRepairPartDropdown('');
      return;
    }
    // for_repair=1: قطع فرع الجهاز من المخزن الرئيسي + المخازن التخزينية النشطة
    const parts = await apiRequest('elos-db://repair-parts?for_repair=1');
    allRepairParts = parts || [];
    _repairPartsLoadedAt = Date.now();

    // Populate searchable parts dropdown
    renderRepairPartDropdown('');
  } catch (error) {
    Logger.error('Failed to load repair parts:', error);
    if (typeof showToast === 'function') {
      showToast('فشل في تحميل قطع الغيار', 'error');
    }
  }
}

// Make refresh function globally available for repair-parts.js (force fresh fetch)
window.refreshRepairPartsList = () => loadRepairParts(true);

// ═══════════════════════════════════════════════════════════════
// 🆕 إضافة قطعة جديدة من التذكرة
// ═══════════════════════════════════════════════════════════════

// ═══ Searchable Parts Dropdown ═══
function renderRepairPartDropdown(query) {
  const dropdown = document.getElementById('repairPartDropdown');
  if (!dropdown) return;

  const q = (query || '').trim().toLowerCase();
  const filtered = allRepairParts.filter(part => {
    if (!q) return true;
    const name = (part.name || '').toLowerCase();
    const category = (part.category || '').toLowerCase();
    const sku = (part.sku || '').toLowerCase();
    const whName = (part.warehouse_name || '').toLowerCase();
    return name.includes(q) || category.includes(q) || sku.includes(q) || whName.includes(q);
  });

  if (filtered.length === 0) {
    dropdown.innerHTML = '<div style="padding: 12px 16px; font-size: 12px; color: var(--text-secondary); text-align: center;">لا توجد نتائج</div>';
    return;
  }

  dropdown.innerHTML = filtered.map(part => {
    // المتاح = الكمية − المحجوز (نفس اللي السيرفر هيسمح بحجزه)
    const availableQty = Math.max(0, (part.qty || 0) - (part.reserved_qty || 0));
    const whBadge = (part.warehouse_is_storage === 1 && part.warehouse_name)
      ? `<span style="background: var(--ds-bg-hover, #e2e6ec); color: var(--text-secondary); font-size: 10px; padding: 1px 6px; border-radius: 8px; margin-inline-start: 4px;">${window.escapeHtml(part.warehouse_name)}</span>` : '';
    const locText = part.location
      ? `<div style="font-size: 11px; color: var(--text-secondary); margin-top: 2px;">📍 ${window.escapeHtml(part.location)}</div>` : '';
    const statusText = availableQty === 0 ? '<span style="color: var(--danger);">غير متوفر</span>' : `<span style="color: var(--success);">متاح: ${availableQty}</span>`;
    const categoryText = part.category ? `<span style="color: var(--text-secondary); font-size: 11px;">(${window.escapeHtml(part.category)})</span>` : '';
    return `<div class="repair-part-option" data-id="${part.id}" data-name="${window.escapeHtml(part.name)}"
      style="padding: 10px 16px; cursor: pointer; border-bottom: 1px solid var(--line, var(--ds-border, #d1d5db)); font-size: 13px; display: flex; justify-content: space-between; align-items: center; transition: background 0.15s;"
      onmouseenter="this.style.background='var(--card-hover, var(--ds-bg-hover, #e2e6ec))'" onmouseleave="this.style.background=''"
      onclick="selectRepairPart(${part.id}, '${window.escapeHtml(part.name).replace(/'/g, "\\'")}')">
      <span>${window.escapeHtml(part.name)} ${categoryText}${whBadge}${locText}</span>
      <span style="font-size: 11px;">${statusText}</span>
    </div>`;
  }).join('');
}

function selectRepairPart(partId, partName) {
  const hidden = document.getElementById('repairPartSelect');
  const search = document.getElementById('repairPartSearch');
  const dropdown = document.getElementById('repairPartDropdown');
  if (hidden) hidden.value = partId;
  if (search) search.value = partName;
  if (dropdown) dropdown.style.display = 'none';
}

// Setup search events
document.addEventListener('DOMContentLoaded', () => {
  const searchInput = document.getElementById('repairPartSearch');
  const dropdown = document.getElementById('repairPartDropdown');
  if (!searchInput || !dropdown) return;

  searchInput.addEventListener('focus', () => {
    renderRepairPartDropdown(searchInput.value);
    dropdown.style.display = '';
  });

  searchInput.addEventListener('input', () => {
    // Clear selection when typing
    const hidden = document.getElementById('repairPartSelect');
    if (hidden) hidden.value = '';
    renderRepairPartDropdown(searchInput.value);
    dropdown.style.display = '';
  });

  // Close dropdown when clicking outside
  document.addEventListener('click', (e) => {
    if (!e.target.closest('#repairPartSearch') && !e.target.closest('#repairPartDropdown')) {
      dropdown.style.display = 'none';
    }
  });
});

function showAddPartModal() {
  // إزالة أي modal سابق
  const existingModal = document.getElementById('addPartModal');
  if (existingModal) existingModal.remove();

  const modal = document.createElement('div');
  modal.id = 'addPartModal';
  modal.style.cssText = 'position:fixed;top:0;left:0;right:0;bottom:0;background:rgba(0,0,0,0.85);z-index:99999;display:flex;align-items:center;justify-content:center;opacity:1;visibility:visible;';

  modal.innerHTML = `
    <div style="background: var(--card); border-radius: 16px; padding: 24px; width: 90%; max-width: 450px; max-height: 90vh; overflow-y: auto; box-shadow: 0 20px 60px rgba(0,0,0,0.5); border: 1px solid var(--line);">
      <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 20px; border-bottom: 1px solid var(--line); padding-bottom: 16px;">
        <h3 style="margin: 0; font-size: 18px; font-weight: 700; color: var(--text);">
          <span style="margin-left: 8px;"><i data-lucide="plus" style="width:18px;height:18px;"></i></span>
          إضافة قطعة جديدة
        </h3>
        <button type="button" id="closeAddPartModal" style="background: none; border: none; font-size: 24px; cursor: pointer; color: var(--muted); padding: 4px 8px;">×</button>
      </div>

      <div style="display: flex; flex-direction: column; gap: 16px;">
        <div class="form-group" style="margin: 0;">
          <label class="form-label" style="margin-bottom: 6px; display: block;">اسم القطعة <span style="color: var(--danger);">*</span></label>
          <input type="text" id="newPartName" class="form-control" placeholder="مثال: شاشة آيفون 12" style="width: 100%;">
        </div>

        <div class="form-group" style="margin: 0;">
          <label class="form-label" style="margin-bottom: 6px; display: block;">الفئة</label>
          <input type="text" id="newPartCategory" class="form-control" placeholder="مثال: شاشات" style="width: 100%;">
        </div>

        <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 12px;">
          <div class="form-group" style="margin: 0;">
            <label class="form-label" style="margin-bottom: 6px; display: block;">سعر التكلفة</label>
            <input type="number" id="newPartCost" class="form-control" placeholder="0" min="0" step="0.01" style="width: 100%;">
          </div>

          <div class="form-group" style="margin: 0;">
            <label class="form-label" style="margin-bottom: 6px; display: block;">سعر البيع</label>
            <input type="number" id="newPartSellPrice" class="form-control" placeholder="0" min="0" step="0.01" style="width: 100%;">
          </div>
        </div>

        <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 12px;">
          <div class="form-group" style="margin: 0;">
            <label class="form-label" style="margin-bottom: 6px; display: block;">الكمية</label>
            <input type="number" id="newPartQty" class="form-control" placeholder="1" min="0" step="0.01" value="1" style="width: 100%;">
          </div>

          <div class="form-group" style="margin: 0;">
            <label class="form-label" style="margin-bottom: 6px; display: block;">الحد الأدنى</label>
            <input type="number" id="newPartMinQty" class="form-control" placeholder="0" min="0" step="1" value="0" style="width: 100%;">
          </div>
        </div>

        <div class="form-group" style="margin: 0;">
          <label class="form-label" style="margin-bottom: 6px; display: block;">ملاحظات</label>
          <textarea id="newPartNotes" class="form-control" placeholder="ملاحظات إضافية..." rows="2" style="width: 100%; resize: vertical;"></textarea>
        </div>

        <div id="addPartError" style="display: none; padding: 10px; background: var(--danger-bg); border: 1px solid var(--danger); border-radius: 8px; color: var(--danger); font-size: 13px;"></div>

        <div style="display: flex; gap: 12px; margin-top: 8px;">
          <button type="button" id="btnSaveNewPart" class="btn btn-primary" style="flex: 1; padding: 12px; font-size: 14px; font-weight: 600;">
            <span><i data-lucide="save" style="width:16px;height:16px;"></i></span>
            <span>حفظ القطعة</span>
          </button>
          <button type="button" id="btnCancelNewPart" class="btn btn-secondary" style="flex: 1; padding: 12px; font-size: 14px;">
            <span>إلغاء</span>
          </button>
        </div>
      </div>
    </div>
  `;

  document.body.appendChild(modal);
  window.refreshLucideIcons?.();

  // Focus على حقل الاسم
  setTimeout(() => {
    const nameInput = document.getElementById('newPartName');
    if (nameInput) nameInput.focus();
  }, 100);

  // Event handlers
  const closeModal = () => modal.remove();

  document.getElementById('closeAddPartModal').addEventListener('click', closeModal);
  document.getElementById('btnCancelNewPart').addEventListener('click', closeModal);

  // إغلاق بالضغط على الخلفية
  modal.addEventListener('click', (e) => {
    if (e.target === modal) closeModal();
  });

  // إغلاق بـ Escape
  const escHandler = (e) => {
    if (e.key === 'Escape') {
      closeModal();
      document.removeEventListener('keydown', escHandler);
    }
  };
  document.addEventListener('keydown', escHandler);

  // حفظ القطعة
  document.getElementById('btnSaveNewPart').addEventListener('click', async () => {
    const errorDiv = document.getElementById('addPartError');
    const name = document.getElementById('newPartName').value.trim();
    const category = document.getElementById('newPartCategory').value.trim();
    const unitCost = parseFloat(document.getElementById('newPartCost').value) || 0;
    const sellPrice = parseFloat(document.getElementById('newPartSellPrice').value) || 0;
    const qty = parseFloat(document.getElementById('newPartQty').value) || 0;
    const minQty = parseFloat(document.getElementById('newPartMinQty').value) || 0;
    const notes = document.getElementById('newPartNotes').value.trim();

    // التحقق من الاسم
    if (!name) {
      errorDiv.textContent = 'اسم القطعة مطلوب';
      errorDiv.style.display = 'block';
      document.getElementById('newPartName').focus();
      return;
    }

    errorDiv.style.display = 'none';

    try {
      const saveBtn = document.getElementById('btnSaveNewPart');
      saveBtn.disabled = true;
      saveBtn.innerHTML = '<span>⏳</span> <span>جاري الحفظ...</span>';

      const response = await fetch('elos-db://repair-parts', {
        method: 'POST',
        headers: sessionHeaders(),
        body: JSON.stringify({
          name,
          category: category || null,
          unit_cost: unitCost,
          sell_price: sellPrice,
          qty,
          min_qty: minQty,
          notes: notes || null
        })
      });

      if (!response.ok) {
        const errData = await response.json().catch(() => ({}));
        throw new Error(errData.message || 'فشل في حفظ القطعة');
      }

      const newPart = await response.json();
      try { window.notifyStockChanged?.('repairs'); } catch (e) {}

      // تحديث قائمة القطع (force: قطعة جديدة اتضافت، لازم نتخطّى الكاش)
      await loadRepairParts(true);

      // اختيار القطعة الجديدة في الـ dropdown
      const select = document.getElementById('repairPartSelect');
      if (select && newPart.id) {
        select.value = newPart.id;
        const searchInput = document.getElementById('repairPartSearch');
        if (searchInput) searchInput.value = newPart.name || '';
      }

      // إغلاق الـ modal
      closeModal();

      // إظهار رسالة نجاح
      if (typeof showToast === 'function') {
        showToast('تم إضافة القطعة بنجاح', 'success');
      }

    } catch (error) {
      Logger.error('Failed to save new part:', error);
      errorDiv.textContent = error.message || 'حدث خطأ أثناء حفظ القطعة';
      errorDiv.style.display = 'block';

      const saveBtn = document.getElementById('btnSaveNewPart');
      saveBtn.disabled = false;
      saveBtn.innerHTML = '<span><i data-lucide="save" style="width:16px;height:16px;"></i></span> <span>حفظ القطعة</span>';
      window.refreshLucideIcons?.();
    }
  });
}

async function loadTicketParts(ticketId) {
  try {
    const parts = await apiRequest(`elos-db://repairs/${ticketId}/parts`);
    ticketParts = parts || [];
    renderTicketPartsList(ticketParts);
  } catch (error) {
    Logger.error('Failed to load ticket parts:', error);
    ticketParts = [];
    renderTicketPartsList([]);
  }
}

// حساب مجموع أسعار قطع الغيار المحجوزة
function calculateReservedPartsTotal() {
  const reservedParts = ticketParts.filter(part => part.status === 'reserved');
  return reservedParts.reduce((sum, part) => {
    const unitPrice = part.unit_price && part.unit_price > 0 
      ? part.unit_price 
      : (part.part_sell_price && part.part_sell_price > 0 ? part.part_sell_price : (part.unit_cost || 0));
    return sum + ((part.qty || 0) * unitPrice);
  }, 0);
}

function renderTicketPartsList(parts) {
  const container = document.getElementById('repairPartsList');
  const emptyState = document.getElementById('repairPartsEmpty');
  if (!container) return;

  if (!parts || parts.length === 0) {
    container.innerHTML = '';
    if (emptyState) emptyState.style.display = 'flex';
    return;
  }

  if (emptyState) emptyState.style.display = 'none';

  const statusLabels = {
    'reserved': { label: 'محجوز', class: 'warning', icon: '🔒' },
    'deducted': { label: 'مستهلك', class: 'success', icon: '✅' },
    'consumed': { label: 'مستهلك', class: 'success', icon: '✅' },
    'released': { label: 'مفكوك الحجز', class: 'info', icon: '🔓' },
    'cancelled': { label: 'ملغي', class: 'cancelled', icon: '❌' },
    'damaged': { label: 'تالف', class: 'danger', icon: '🗑️' }
  };

  // 💲 تعديل السعر: القطع المحجوزة بس، والتذكرة مش مقفولة ماليًا
  const priceEditable = !(currentTicket && typeof isTicketFinanciallyClosed === 'function' && isTicketFinanciallyClosed(currentTicket));

  container.innerHTML = parts.map(part => {
    const statusInfo = statusLabels[part.status] || { label: part.status, class: '', icon: '📦' };
    const canCancel = part.status === 'reserved';
    const canEditPrice = canCancel && priceEditable;
    const date = part.updated_at ? new Date(part.updated_at).toLocaleString('ar-EG-u-nu-latn') : 
                 (part.created_at ? new Date(part.created_at).toLocaleString('ar-EG-u-nu-latn') : '');
    // Use unit_price (sell price) for display, fallback to sell_price or unit_cost for legacy rows
    const unitPrice = part.unit_price && part.unit_price > 0 
      ? part.unit_price 
      : (part.part_sell_price && part.part_sell_price > 0 ? part.part_sell_price : (part.unit_cost || 0));
    const totalCost = (part.qty || 0) * unitPrice;
    const partName = window.escapeHtml(part.part_name || 'غير محدد');
    const category = part.part_category ? ` <span style="color: var(--muted); font-size: 11px;">(${window.escapeHtml(part.part_category)})</span>` : '';

    return `
      <tr style="border-bottom: 1px solid var(--line);">
        <td style="padding: 10px; text-align: right; font-size: 12px;">
          <strong>${partName}</strong>${category}
        </td>
        <td style="padding: 10px; text-align: right; font-size: 12px;">
          ${window.fmt(part.qty || 0, 2)}
        </td>
        <td style="padding: 10px; text-align: right; font-size: 12px;" id="partPriceCell-${part.id}">
          <span>${window.fmt(unitPrice, 2)} ج.م</span>
          ${canEditPrice ? `<button type="button" onclick="editPartPrice(${part.id})" title="تعديل سعر القطعة" style="background:none;border:none;cursor:pointer;padding:2px 4px;font-size:12px;opacity:.75;">✏️</button>` : ''}
        </td>
        <td style="padding: 10px; text-align: right; font-size: 12px; font-weight: 600;">
          ${window.fmt(totalCost, 2)} ج.م
        </td>
        <td style="padding: 10px; text-align: right; font-size: 12px;">
          <span class="status-badge ${statusInfo.class}">${statusInfo.label}</span>
          ${part.status === 'damaged' ? damageChargeBadgeHtml(part) : ''}
        </td>
        <td style="padding: 10px; text-align: right; font-size: 11px; color: var(--muted);">
          ${date}
        </td>
        <td style="padding: 10px; text-align: right; font-size: 12px;">
          ${canCancel ? `
            <button class="btn-action" onclick="cancelPartReservation(${part.id})" style="background: rgba(239, 68, 68, 0.15); color: var(--danger); padding: 4px 8px; font-size: 11px;">
              <span><i data-lucide="x" style="width:14px;height:14px;"></i></span>
              <span>إلغاء</span>
            </button>
            <button class="btn-action" onclick="markPartDamaged(${part.id})" style="background: rgba(239, 68, 68, 0.3); color: var(--danger); padding: 4px 8px; font-size: 11px; margin-top: 4px;">
              <span><i data-lucide="trash-2" style="width:14px;height:14px;"></i></span>
              <span>تالف</span>
            </button>
          ` : (part.status === 'damaged' ? damageChargeActionsHtml(part) : '-')}
        </td>
      </tr>
    `;
  }).join('');

  window.refreshLucideIcons?.();
}

// 🧑‍🔧 شارة حساب القطعة التالفة (هالك عادي / خصم على الفني) + حالة الخصم
function damageChargeBadgeHtml(part) {
  const dc = part.damage_charge;
  const muted = 'font-size:11px;color:var(--ds-text-muted,var(--muted));';
  if (part.damage_charge_to === 'technician' && dc) {
    const st = { pending: 'معلّق', reserved: 'محسوب في مرتب', applied: 'اتخصم' }[dc.status] || dc.status;
    return `<div style="${muted}margin-top:4px;">خصم على ${window.escapeHtml(dc.employee_name || 'الفني')}: ${window.fmt(dc.amount, 2)} ج.م</div>` +
           `<div style="font-size:11px;font-weight:600;">${window.escapeHtml(st)}</div>`;
  }
  if (part.damage_charge_to === 'shop') return `<div style="${muted}margin-top:4px;">هالك عادي</div>`;
  return '';
}

// أزرار تغيير حساب القطعة التالفة (من غير أزرار لو الخصم اتحسب في مرتب)
function damageChargeActionsHtml(part) {
  const btn = 'padding:4px 8px;font-size:11px;margin-top:4px;display:block;background:rgba(245,158,11,0.15);color:var(--ink);border:1px solid rgba(245,158,11,0.4);';
  const dc = part.damage_charge;
  if (part.damage_charge_to === 'shop' && part.tech_charge && part.tech_charge.available) {
    return `<button type="button" class="btn-action" onclick="chargeDamagedPartToTech(${part.id})" style="${btn}">اخصمها على الفني</button>`;
  }
  if (part.damage_charge_to === 'technician' && dc && dc.can_undo) {
    return `<button type="button" class="btn-action" onclick="editDamageChargeAmount(${part.id})" style="${btn}">تعديل المبلغ</button>` +
           `<button type="button" class="btn-action" onclick="undoDamageCharge(${part.id})" style="${btn}">رجّعها هالك عادي</button>`;
  }
  return '-';
}

// بعد أي نجاح: toast وإعادة تحميل قطع التذكرة؛ الرفض بنعرض رسالة السيرفر زي ما هي
async function postDamageCharge(ticketPartId, body, okMsg) {
  try {
    await apiRequest(`elos-db://repairs/${currentRepairId}/parts/damage-charge`, {
      method: 'POST',
      body: JSON.stringify({ ticket_part_id: ticketPartId, ...body })
    });
    if (typeof showToast === 'function') showToast(okMsg, 'success');
    await loadTicketParts(currentRepairId);
    try { await loadTicketEvents(currentRepairId); } catch (e) {}
  } catch (error) {
    Logger.error('Failed to change damage charge:', error);
    if (typeof showToast === 'function') showToast(error.message || 'فشل تغيير حساب القطعة التالفة', 'error');
  }
}

// خانة مبلغ الخصم على الفني (Enter تأكيد · Esc إلغاء) — بترجّع الرقم أو null
function promptDamageAmount(part, title, def) {
  return new Promise((resolve) => {
    const overlay = document.createElement('div');
    overlay.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,0.6);z-index:10000;display:flex;align-items:center;justify-content:center;backdrop-filter:blur(4px);';
    overlay.innerHTML = `
      <div style="background:var(--card, #1e293b);border-radius:16px;padding:22px;width:360px;max-width:90vw;color:var(--ink, #e2e8f0);box-shadow:0 20px 60px rgba(0,0,0,0.5);border:1px solid rgba(255,255,255,0.1);">
        <h3 style="margin:0 0 6px;font-size:17px;font-weight:700;text-align:center;">${window.escapeHtml(title)}</h3>
        <div style="font-size:13px;color:var(--ds-text-muted,#94a3b8);text-align:center;margin-bottom:12px;">${window.escapeHtml(part.part_name || '')} — اكتب مبلغ الخصم على الفني</div>
        <input type="number" id="damageAmountInput" value="${Number(def) || 0}" min="0" step="0.01"
          style="width:100%;padding:10px 12px;border-radius:8px;border:1px solid rgba(255,255,255,0.15);background:rgba(255,255,255,0.05);color:var(--ink);font-size:15px;font-weight:600;text-align:center;" />
        <div style="display:flex;gap:8px;margin-top:14px;">
          <button type="button" id="damageAmountOk" style="flex:1;padding:10px;border:none;border-radius:10px;font-size:14px;font-weight:700;cursor:pointer;background:linear-gradient(135deg,#ef4444,#dc2626);color:white;">تأكيد</button>
          <button type="button" id="damageAmountCancel" style="flex:1;padding:10px;border:none;border-radius:10px;font-size:13px;cursor:pointer;background:rgba(100,116,139,0.2);color:var(--ds-text-muted,#94a3b8);">إلغاء</button>
        </div>
      </div>`;
    document.body.appendChild(overlay);
    const input = overlay.querySelector('#damageAmountInput');
    const done = (v) => { overlay.remove(); resolve(v); };
    const submit = () => {
      const n = parseFloat(input.value);
      if (!(n > 0)) {
        if (typeof showToast === 'function') showToast('اكتب مبلغ أكبر من صفر', 'warning');
        input.focus();
        return;
      }
      done(n);
    };
    overlay.querySelector('#damageAmountOk').onclick = submit;
    overlay.querySelector('#damageAmountCancel').onclick = () => done(null);
    overlay.addEventListener('click', (e) => { if (e.target === overlay) done(null); });
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); submit(); }
      else if (e.key === 'Escape') { e.preventDefault(); done(null); }
    });
    input.focus();
    input.select();
  });
}

async function chargeDamagedPartToTech(ticketPartId) {
  const part = ticketParts.find(p => p.id === ticketPartId);
  if (!part) return;
  const def = (part.qty || 0) * (part.unit_cost || 0);
  const amt = await promptDamageAmount(part, 'خصم على الفني', def);
  if (amt == null) return;
  await postDamageCharge(ticketPartId, { charge_to: 'technician', charge_amount: amt }, 'اتسجّل خصم معلّق على الفني');
}

async function editDamageChargeAmount(ticketPartId) {
  const part = ticketParts.find(p => p.id === ticketPartId);
  if (!part || !part.damage_charge) return;
  const amt = await promptDamageAmount(part, 'تعديل مبلغ الخصم', part.damage_charge.amount);
  if (amt == null) return;
  await postDamageCharge(ticketPartId, { charge_to: 'technician', charge_amount: amt }, 'اتعدّل مبلغ الخصم');
}

async function undoDamageCharge(ticketPartId) {
  const part = ticketParts.find(p => p.id === ticketPartId);
  if (!part) return;
  const ok = await showConfirm(
    `هيتشال الخصم المعلّق على الفني والقطعة "${part.part_name || ''}" ترجع هالك عادي على المحل.`,
    'رجّعها هالك عادي', 'إلغاء', 'danger');
  if (!ok) return;
  await postDamageCharge(ticketPartId, { charge_to: 'shop' }, 'القطعة رجعت هالك عادي والخصم اتشال');
}

window.chargeDamagedPartToTech = chargeDamagedPartToTech;
window.editDamageChargeAmount = editDamageChargeAmount;
window.undoDamageCharge = undoDamageCharge;

async function reservePart() {
  const partSelect = document.getElementById('repairPartSelect');
  const qtyInput = document.getElementById('repairPartQty');
  const errorDiv = document.getElementById('repairPartError');

  if (!partSelect || !qtyInput || !currentRepairId) {
    return;
  }

  const partId = partSelect.value;
  const qty = parseFloat(qtyInput.value);

  // Reset error
  if (errorDiv) {
    errorDiv.style.display = 'none';
    errorDiv.textContent = '';
  }

  // Validation
  if (!partId) {
    if (errorDiv) {
      errorDiv.textContent = 'يرجى اختيار قطعة';
      errorDiv.style.display = 'block';
    }
    return;
  }

  if (!qty || qty <= 0) {
    if (errorDiv) {
      errorDiv.textContent = 'يرجى إدخال كمية صحيحة';
      errorDiv.style.display = 'block';
    }
    return;
  }

  // التحقق من الكمية المتاحة - منع الحجز إذا كانت الكمية 0
  const selectedPart = allRepairParts.find(p => p.id === parseInt(partId));
  if (selectedPart) {
    const availableQty = Math.max(0, parseFloat(selectedPart.qty || 0) - parseFloat(selectedPart.reserved_qty || 0));
    if (availableQty === 0) {
      if (errorDiv) {
        errorDiv.textContent = 'لا يمكن حجز هذه القطعة - الكمية غير متوفرة';
        errorDiv.style.display = 'block';
      }
      if (typeof showToast === 'function') {
        showToast('لا يمكن حجز هذه القطعة - الكمية غير متوفرة', 'error');
      }
      return;
    }
    
    if (qty > availableQty) {
      if (errorDiv) {
        errorDiv.textContent = `الكمية المطلوبة (${window.fmt(qty, 2)}) أكبر من الكمية المتاحة (${window.fmt(availableQty, 2)})`;
        errorDiv.style.display = 'block';
      }
      if (typeof showToast === 'function') {
        showToast(`الكمية المطلوبة أكبر من الكمية المتاحة`, 'error');
      }
      return;
    }
  }

  try {
    // 🏷️ وضع التسعير المختار (قطاعي/جملة) — الجملة بترجع للقطاعي لو مش متسجلة
    const priceMode = document.querySelector('input[name="repairPartPriceMode"]:checked')?.value || 'retail';
    const result = await apiRequest(`elos-db://repairs/${currentRepairId}/parts/reserve`, {
      method: 'POST',
      body: JSON.stringify({
        part_id: parseInt(partId),
        qty: qty,
        price_mode: priceMode
      })
    });

    if (result.ok) {
      try { window.notifyStockChanged?.('repairs'); } catch (e) {}
      if (typeof showToast === 'function') {
        showToast('تم حجز القطعة بنجاح', 'success');
      }

      // Clear form
      partSelect.value = '';
      qtyInput.value = '1'; // رجّعها للافتراضي بعد الحجز — مش فاضية
      const searchInput = document.getElementById('repairPartSearch');
      if (searchInput) searchInput.value = '';

      // Reload parts list
      await loadTicketParts(currentRepairId);
      await loadTicketEvents(currentRepairId); // Reload events to show the reservation event
      await loadRepairParts(); // Reload parts to update available quantities

      // ✅ تحديث التكلفة الإجمالية وحفظها (قطع الغيار + تكلفة الصيانة)
      await updateRepairTotalCost(false);
    }
  } catch (error) {
    Logger.error('Failed to reserve part:', error);
    const errorMsg = error.message || 'فشل في حجز القطعة';
    if (errorDiv) {
      errorDiv.textContent = errorMsg;
      errorDiv.style.display = 'block';
    }
    if (typeof showToast === 'function') {
      showToast(errorMsg, 'error');
    }
  }
}

// ═══════════════════════════════════════════════════════════════
// 🛒 شراء قطعة من مورد + إضافتها للتذكرة في خطوة واحدة
//   سيناريو الورش: القطعة مش في المخزن — الفني بيجيبها من مورد آجل
//   ويحاسبه آخر الأسبوع. المودال بيعمل: (إضافة الصنف لو جديد) ← توريد
//   بمورد (آجل/نقدي، بيسجل دين المورد) ← حجز القطعة على التذكرة.
//   التسوية بتتم من صفحة الموردين (سداد دين) زي أي توريد عادي.
// ═══════════════════════════════════════════════════════════════
window.openSupplierPartModal = async function() {
  if (!currentRepairId) return;
  document.getElementById('supPartOverlay')?.remove();

  // القطع والموردين
  if (!allRepairParts || !allRepairParts.length) {
    try { await loadRepairParts(); } catch (e) { /* هنكمل بقايمة فاضية */ }
  }
  let suppliers = [];
  try {
    const list = await apiRequest('elos-db://suppliers');
    suppliers = Array.isArray(list) ? list : [];
  } catch (e) { suppliers = []; }
  // 🆕 مفيش موردين؟ مش مشكلة — تقدر تسجّل مورد جديد من جوه المودال نفسه

  const state = { partId: null, newName: '' };
  const inputStyle = 'width:100%;padding:9px 11px;border-radius:8px;border:1px solid var(--border,#334155);background:var(--bg-secondary,#151921);color:var(--text-primary,#f1f5f9);font-size:13px;font-family:inherit;outline:none;';

  const overlay = document.createElement('div');
  overlay.id = 'supPartOverlay';
  overlay.style.cssText = 'position:fixed;inset:0;z-index:100000;background:rgba(0,0,0,0.6);display:flex;align-items:center;justify-content:center;backdrop-filter:blur(4px);';
  overlay.innerHTML = `
    <div style="background:var(--card,#1e293b);border:1px solid var(--border,#334155);border-radius:16px;max-width:480px;width:94%;max-height:88vh;overflow-y:auto;box-shadow:0 20px 60px rgba(0,0,0,0.5);">
      <div style="padding:18px 22px 8px;text-align:center;">
        <div style="font-size:30px;margin-bottom:4px;">🛒</div>
        <h3 style="font-size:15.5px;font-weight:700;color:var(--text-primary,#f1f5f9);margin:0 0 2px;">شراء قطعة من مورد</h3>
        <div style="font-size:12px;color:var(--text-secondary,#94a3b8);">تذكرة #${window.escapeHtml(currentTicket?.ticket_no || String(currentRepairId))} — القطعة هتتضاف للتذكرة على طول</div>
      </div>
      <div style="padding:8px 22px 0;display:grid;gap:10px;">
        <div style="position:relative;">
          <label style="font-size:12px;font-weight:600;color:var(--text-secondary,#94a3b8);display:block;margin-bottom:4px;">القطعة</label>
          <input type="text" id="supPartSearch" placeholder="اكتب اسم القطعة... (لو مش موجودة هتقدر تضيفها)" autocomplete="off" style="${inputStyle}">
          <div id="supPartChip" style="display:none;align-items:center;justify-content:space-between;background:var(--bg-hover);border:1px solid var(--border,#334155);border-radius:8px;padding:8px 12px;">
            <span id="supPartChipName" style="font-size:13px;font-weight:700;color:var(--text-primary,#f1f5f9);"></span>
            <button type="button" id="supPartChipClear" style="border:none;background:transparent;color:var(--text-secondary,#94a3b8);cursor:pointer;font-size:15px;">✕</button>
          </div>
          <div id="supPartDropdown" style="display:none;position:absolute;top:100%;left:0;right:0;z-index:100001;max-height:190px;overflow-y:auto;background:var(--bg-primary,#0f1420);border:1px solid var(--border,#334155);border-radius:8px;box-shadow:0 6px 18px rgba(0,0,0,0.35);margin-top:2px;"></div>
        </div>
        <div style="display:flex;gap:8px;">
          <div style="flex:1;">
            <label style="font-size:12px;font-weight:600;color:var(--text-secondary,#94a3b8);display:block;margin-bottom:4px;">سعر الشراء (من المورد)</label>
            <input type="number" id="supPartCost" min="0" step="0.01" placeholder="0.00" style="${inputStyle}">
          </div>
          <div style="flex:1;">
            <label style="font-size:12px;font-weight:600;color:var(--text-secondary,#94a3b8);display:block;margin-bottom:4px;">سعر البيع (للعميل)</label>
            <input type="number" id="supPartSell" min="0" step="0.01" placeholder="0.00" style="${inputStyle}">
          </div>
          <div style="width:84px;">
            <label style="font-size:12px;font-weight:600;color:var(--text-secondary,#94a3b8);display:block;margin-bottom:4px;">الكمية</label>
            <input type="number" id="supPartQty" min="0.01" step="1" value="1" style="${inputStyle}">
          </div>
        </div>
        <div>
          <label style="font-size:12px;font-weight:600;color:var(--text-secondary,#94a3b8);display:block;margin-bottom:4px;">المورد</label>
          <select id="supPartSupplier" style="${inputStyle}">
            <option value="">اختر المورد...</option>
            <option value="__new__">➕ مورد جديد…</option>
            ${suppliers.map(s => {
              // اتجاه الرصيد بنفس صياغة شاشة الموردين: موجب = إحنا مديونين
              // **له** («مستحق له»)، سالب = هو اللي مديون لنا («عليه لنا»).
              // الصياغة القديمة «(عليه X)» كانت بتقلب الاتجاه وتوحي إن
              // المورد اللي إحنا مديونين له هو اللي واخد فلوس مننا.
              const b = s.balance || 0;
              const tag = b > 0 ? ` (مستحق له ${window.fmt(b, 2)} ج.م)`
                        : b < 0 ? ` (عليه لنا ${window.fmt(Math.abs(b), 2)} ج.م)` : '';
              return `<option value="${s.id}">${window.escapeHtml(s.name)}${tag}</option>`;
            }).join('')}
          </select>
          <div id="supPartNewSupplier" style="display:none;gap:8px;margin-top:8px;">
            <input type="text" id="supPartNewSupName" placeholder="اسم المورد الجديد *" style="${inputStyle}flex:2;">
            <input type="tel" id="supPartNewSupPhone" placeholder="التليفون (اختياري)" dir="ltr" style="${inputStyle}flex:1;">
          </div>
          <div id="supPartNewSupplierHint" style="display:none;font-size:11px;color:var(--text-secondary,#94a3b8);margin-top:4px;">🆕 هيتسجل في قائمة الموردين تلقائياً مع تسجيل الشراء</div>
        </div>
        <div>
          <label style="font-size:12px;font-weight:600;color:var(--text-secondary,#94a3b8);display:block;margin-bottom:4px;">الدفع</label>
          <select id="supPartPay" style="${inputStyle}">
            <option value="deferred" selected>⏳ آجل — المبلغ يتسجل مستحق للمورد (تسوية آخر الأسبوع)</option>
            <option value="cash">💵 كاش من الخزينة</option>
            <option value="mobile_wallet">📱 محفظة إلكترونية</option>
            <option value="bank">🏦 حساب بنكي</option>
          </select>
        </div>
        <div id="supPartTotal" style="display:flex;justify-content:space-between;padding:9px 12px;background:rgba(245,158,11,0.08);border:1px solid rgba(245,158,11,0.3);border-radius:8px;font-size:12.5px;">
          <span style="color:var(--text-secondary,#94a3b8);">إجمالي الشراء:</span>
          <strong id="supPartTotalVal" style="color:#f59e0b;">0.00 ج.م</strong>
        </div>
      </div>
      <div style="padding:14px 22px 18px;display:flex;gap:10px;">
        <button type="button" id="supPartCancel" style="flex:1;padding:11px;border-radius:10px;border:1px solid var(--border,#334155);background:var(--bg-secondary,#151921);color:var(--text-primary,#f1f5f9);font-size:13.5px;font-weight:600;cursor:pointer;font-family:inherit;">إلغاء</button>
        <button type="button" id="supPartConfirm" style="flex:1.4;padding:11px;border-radius:10px;border:none;background:linear-gradient(135deg,#10b981,#059669);color:#fff;font-size:13.5px;font-weight:700;cursor:pointer;font-family:inherit;">🛒 شراء وإضافة للتذكرة</button>
      </div>
    </div>
  `;
  document.body.appendChild(overlay);
  overlay.addEventListener('click', e => { if (e.target === overlay) overlay.remove(); });

  const searchInput = overlay.querySelector('#supPartSearch');
  const dropdown = overlay.querySelector('#supPartDropdown');
  const chip = overlay.querySelector('#supPartChip');
  const chipName = overlay.querySelector('#supPartChipName');
  const costInput = overlay.querySelector('#supPartCost');
  const sellInput = overlay.querySelector('#supPartSell');
  const qtyInput = overlay.querySelector('#supPartQty');

  const updateTotal = () => {
    const total = (parseFloat(costInput.value) || 0) * (parseFloat(qtyInput.value) || 0);
    overlay.querySelector('#supPartTotalVal').textContent = `${window.fmt(total, 2)} ج.م`;
  };
  costInput.addEventListener('input', updateTotal);
  qtyInput.addEventListener('input', updateTotal);

  const choosePart = (part) => {
    state.partId = part ? part.id : null;
    state.newName = part ? '' : searchInput.value.trim();
    chipName.textContent = part ? `📦 ${part.name}` : `➕ صنف جديد: ${state.newName}`;
    if (part) {
      if (part.unit_cost > 0) costInput.value = part.unit_cost;
      if (part.sell_price > 0) sellInput.value = part.sell_price;
    }
    searchInput.style.display = 'none';
    dropdown.style.display = 'none';
    chip.style.display = 'flex';
    updateTotal();
    costInput.focus();
  };

  overlay.querySelector('#supPartChipClear').onclick = () => {
    state.partId = null; state.newName = '';
    chip.style.display = 'none';
    searchInput.style.display = '';
    searchInput.focus();
  };

  searchInput.addEventListener('input', () => {
    const q = searchInput.value.trim();
    if (q.length < 1) { dropdown.style.display = 'none'; return; }
    const matches = (allRepairParts || [])
      .filter(pt => (pt.name || '').toLowerCase().includes(q.toLowerCase()))
      .slice(0, 8);
    dropdown.innerHTML = matches.map(pt => `
      <div data-sup-part="${pt.id}" style="padding:9px 12px;cursor:pointer;border-bottom:1px solid var(--border,#334155);font-size:12.5px;color:var(--text-primary,#f1f5f9);display:flex;justify-content:space-between;">
        <span>📦 ${window.escapeHtml(pt.name)}${pt.warehouse_is_storage === 1 && pt.warehouse_name ? ' <small>(' + window.escapeHtml(pt.warehouse_name) + ')</small>' : ''}</span>
        <span style="color:var(--text-secondary,#94a3b8);font-size:11px;">متاح: ${window.fmt(Math.max(0, (pt.qty || 0) - (pt.reserved_qty || 0)), 0)} • بيع: ${window.fmt(pt.sell_price || 0, 2)}</span>
      </div>
    `).join('') + `
      <div data-sup-part="new" style="padding:9px 12px;cursor:pointer;font-size:12.5px;color:#10b981;font-weight:700;">
        ➕ إضافة "${window.escapeHtml(q)}" كصنف جديد
      </div>
    `;
    dropdown.style.display = 'block';
    dropdown.querySelectorAll('[data-sup-part]').forEach(el => {
      el.onclick = () => {
        const v = el.getAttribute('data-sup-part');
        choosePart(v === 'new' ? null : (allRepairParts || []).find(pt => pt.id === parseInt(v)));
      };
    });
  });

  overlay.querySelector('#supPartCancel').onclick = () => overlay.remove();

  // 🆕 اختيار "مورد جديد" → إظهار خانتي الاسم/التليفون
  overlay.querySelector('#supPartSupplier').addEventListener('change', (e) => {
    const isNew = e.target.value === '__new__';
    const newRow = overlay.querySelector('#supPartNewSupplier');
    const newHint = overlay.querySelector('#supPartNewSupplierHint');
    if (newRow) newRow.style.display = isNew ? 'flex' : 'none';
    if (newHint) newHint.style.display = isNew ? 'block' : 'none';
    if (isNew) setTimeout(() => overlay.querySelector('#supPartNewSupName')?.focus(), 50);
  });

  overlay.querySelector('#supPartConfirm').onclick = async () => {
    const qty = parseFloat(qtyInput.value) || 0;
    const cost = parseFloat(costInput.value) || 0;
    const sell = parseFloat(sellInput.value) || 0;
    const supplierSelVal = overlay.querySelector('#supPartSupplier').value;
    const payMethod = overlay.querySelector('#supPartPay').value;

    if (!state.partId && !state.newName) return showToast('اختر القطعة أو اكتب اسم صنف جديد', 'error');
    if (cost <= 0) return showToast('اكتب سعر الشراء من المورد', 'error');
    if (qty <= 0) return showToast('اكتب كمية صحيحة', 'error');
    if (!supplierSelVal) return showToast('اختر المورد', 'error');

    // 🆕 مورد جديد — التحقق من الاسم قبل أي تنفيذ
    const newSupName = supplierSelVal === '__new__'
      ? (overlay.querySelector('#supPartNewSupName')?.value || '').trim()
      : '';
    if (supplierSelVal === '__new__' && !newSupName) return showToast('اكتب اسم المورد الجديد', 'error');

    const confirmBtn = overlay.querySelector('#supPartConfirm');
    confirmBtn.disabled = true;
    confirmBtn.textContent = '⏳ جاري التنفيذ...';

    // 🆕 تسجيل المورد الجديد الأول (أو إعادة استخدام مورد موجود بنفس الاسم)
    let supplierId = supplierSelVal === '__new__' ? null : (parseInt(supplierSelVal) || null);
    let supplierName = suppliers.find(s => s.id === supplierId)?.name || 'المورد';
    if (supplierSelVal === '__new__') {
      const existingSup = suppliers.find(s => (s.name || '').trim().toLowerCase() === newSupName.toLowerCase());
      if (existingSup) {
        supplierId = existingSup.id;
        supplierName = existingSup.name;
      } else {
        try {
          const newSupPhone = (overlay.querySelector('#supPartNewSupPhone')?.value || '').trim();
          const created = await apiRequest('elos-db://suppliers-add', {
            method: 'POST',
            body: JSON.stringify({ name: newSupName, phone: newSupPhone, notes: 'تم تسجيله من شراء قطعة داخل تذكرة صيانة' })
          });
          if (!created || !created.id) throw new Error('لم يُرجَع معرف المورد');
          supplierId = created.id;
          supplierName = newSupName;
          suppliers.push({ id: supplierId, name: newSupName, balance: 0 });
          showToast(`✅ تم تسجيل المورد "${newSupName}" في قائمة الموردين`, 'success');
        } catch (e) {
          Logger.error('Supplier creation from repair ticket failed:', e);
          confirmBtn.disabled = false;
          confirmBtn.textContent = '🛒 شراء وإضافة للتذكرة';
          return showToast(e.message || 'فشل تسجيل المورد الجديد', 'error');
        }
      }
    }
    const effectiveSell = sell > 0 ? sell : cost;
    const total = elosRound(qty * cost);
    const isDeferred = payMethod === 'deferred';
    let partId = state.partId;
    let partName = state.newName;

    try {
      // 1) صنف جديد؟ نضيفه الأول (بكمية صفر — التوريد هو اللي بيزود الكمية)
      if (!partId) {
        const created = await apiRequest('elos-db://repair-parts', {
          method: 'POST',
          body: JSON.stringify({ name: state.newName, unit_cost: cost, sell_price: effectiveSell, qty: 0 })
        });
        partId = created.id;
        allRepairParts?.push({ id: partId, name: state.newName, qty: 0, unit_cost: cost, sell_price: effectiveSell });
      } else {
        partName = (allRepairParts || []).find(pt => pt.id === partId)?.name || 'القطعة';
      }

      // 2) توريد من المورد (بيزود المخزون + يسجل دين المورد لو آجل / يخصم من الخزينة لو نقدي)
      // 🔗 ticket_id بيتسجل على الحركة — عشان لو الحجز اتلغى بعدين نعرف إن
      //    القطعة دي اتشترت مخصوص ونعرض «ترجع للمورد؟»
      var purchaseMovementId = null;
      const movementResult = await apiRequest('elos-db://repair-parts-movements', {
        method: 'POST',
        body: JSON.stringify({
          part_id: partId,
          type: 'in',
          qty: qty,
          unit_cost: cost,
          sell_price: effectiveSell,
          total_price: total,
          paid_amount: isDeferred ? 0 : total,
          payment_method: payMethod,
          supplier_id: supplierId,
          ticket_id: currentRepairId,
          note: `شراء لتذكرة #${currentTicket?.ticket_no || currentRepairId}`
        })
      });
      purchaseMovementId = movementResult?.id || null;
      try { window.notifyStockChanged?.('repairs'); } catch (e) {}
    } catch (e) {
      Logger.error('Supplier part purchase failed:', e);
      confirmBtn.disabled = false;
      confirmBtn.textContent = '🛒 شراء وإضافة للتذكرة';
      return showToast(e.message || 'فشل تسجيل الشراء من المورد', 'error');
    }

    // 3) ربط القطعة بالتذكرة — لو فشل، الشراء نفسه متسجل والقطعة في المخزن
    try {
      await apiRequest(`elos-db://repairs/${currentRepairId}/parts/reserve`, {
        method: 'POST',
        body: JSON.stringify({ part_id: partId, qty: qty, source_movement_id: purchaseMovementId })
      });
      overlay.remove();
      showToast(`🛒 اتشترت "${partName}" من ${supplierName}${isDeferred ? ' (آجل — المبلغ اتسجل مستحق له)' : ''} واتضافت للتذكرة`, 'success');
    } catch (e) {
      Logger.error('Reserve after purchase failed:', e);
      overlay.remove();
      showToast(`الشراء اتسجل والقطعة دخلت المخزن، بس فشل ربطها بالتذكرة (${e.message || ''}) — اخترها من قايمة القطع فوق`, 'warning');
    }

    // تحديث الشاشات
    try {
      await loadTicketParts(currentRepairId);
      await loadTicketEvents(currentRepairId);
      await loadRepairParts();
      await updateRepairTotalCost(false);
    } catch (e) { /* ignore */ }
  };

  searchInput.focus();
};

// 🛒↩️ نافذة الاختيار: القطعة اتشترت من مورد مخصوص للتذكرة — ترجع له ولا تفضل في المخزن؟
// بترجع: 'return' | 'keep' | null (إلغاء)
function showSupplierReturnChoice(partRow) {
  return new Promise((resolve) => {
    const partName = partRow.part_name || 'القطعة';
    const supplierName = partRow.source_supplier_name || 'المورد';
    const totalCost = ((partRow.qty || 1) * (partRow.unit_cost || 0)).toFixed(elosDp());

    const overlay = document.createElement('div');
    overlay.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,0.6);z-index:10000;display:flex;align-items:center;justify-content:center;';
    overlay.innerHTML = `
      <div style="background:var(--bg-secondary,#151921);border:1px solid var(--line,#2a2f3a);border-radius:14px;max-width:440px;width:92%;padding:22px;direction:rtl;">
        <div style="font-size:17px;font-weight:800;margin-bottom:10px;">🛒 القطعة دي متشراة مخصوص من المورد</div>
        <div style="font-size:13px;color:var(--muted,#94a3b8);line-height:1.9;margin-bottom:16px;">
          «${partName}» اتشترت من <b>${supplierName}</b> علشان التذكرة دي
          (التكلفة: <b>${totalCost} ج.م</b>).<br>
          بعد إلغاءها من التذكرة — عايز تعمل إيه فيها؟
        </div>
        <div style="display:flex;flex-direction:column;gap:8px;">
          <button data-choice="return" style="padding:12px;border:none;border-radius:10px;background:var(--danger,#ef4444);color:#fff;font-weight:700;cursor:pointer;font-size:14px;">
            ↩️ إرجاعها للمورد (يتخصم من حسابه)
          </button>
          <button data-choice="keep" style="padding:12px;border:1px solid var(--line,#2a2f3a);border-radius:10px;background:transparent;color:var(--ink,#f1f5f9);font-weight:700;cursor:pointer;font-size:14px;">
            📦 تفضل عندي في المخزن
          </button>
          <button data-choice="cancel" style="padding:10px;border:none;border-radius:10px;background:transparent;color:var(--muted,#94a3b8);cursor:pointer;font-size:13px;">
            رجوع
          </button>
        </div>
      </div>`;

    overlay.addEventListener('click', (e) => {
      const btn = e.target.closest('button[data-choice]');
      if (!btn && e.target !== overlay) return;
      const choice = btn ? btn.dataset.choice : 'cancel';
      overlay.remove();
      resolve(choice === 'cancel' ? null : choice);
    });
    document.body.appendChild(overlay);
  });
}

// ═══════════════════════════════════════════════════════════════
// 💲 تعديل سعر قطعة محجوزة من التذكرة (خانة مكان السعر: Enter حفظ · Esc إلغاء)
//    تحت التكلفة: المدير بياخد تأكيد بالتكلفة، غيره بيترفض (من غير ما نكشف التكلفة)
// ═══════════════════════════════════════════════════════════════
function editPartPrice(ticketPartId) {
  const cell = document.getElementById(`partPriceCell-${ticketPartId}`);
  const part = (ticketParts || []).find(p => p.id === ticketPartId);
  if (!cell || !part || cell.querySelector('input')) return;
  const current = part.unit_price && part.unit_price > 0
    ? part.unit_price
    : (part.part_sell_price && part.part_sell_price > 0 ? part.part_sell_price : (part.unit_cost || 0));
  const original = cell.innerHTML;
  cell.innerHTML = `
    <div style="display:flex;gap:4px;align-items:center;">
      <input type="number" min="0" step="0.01" value="${Number(current)}" class="form-control"
             style="width:90px;padding:4px 6px;font-size:12px;" id="partPriceInput-${ticketPartId}">
      <button type="button" class="btn btn-sm btn-primary" style="padding:3px 8px;font-size:11px;" data-act="save">حفظ</button>
      <button type="button" class="btn btn-sm btn-secondary" style="padding:3px 8px;font-size:11px;" data-act="cancel">✕</button>
    </div>`;
  const input = cell.querySelector('input');
  let busy = false;
  const restore = () => { cell.innerHTML = original; };
  const save = async () => {
    if (busy) return;
    const v = parseFloat(input.value);
    if (!Number.isFinite(v) || v < 0) { showToast('اكتب سعر صحيح', 'warning'); input.focus(); return; }
    if (Math.abs(v - current) < 1e-9) { restore(); return; }
    const cost = Number(part.unit_cost) || 0;
    if (v < cost) {
      const role = window.currentUser?.role;
      if (role !== 'admin' && role !== 'super_admin') {
        showToast('السعر ده أقل من المسموح — النزول تحت التكلفة للمدير بس', 'warning', 4000);
        input.focus(); input.select();
        return;
      }
      busy = true;
      const ok = typeof showConfirm === 'function'
        ? await showConfirm(`السعر ${window.fmt(v, 2)} أقل من تكلفة القطعة (${window.fmt(cost, 2)}) — هتخسر ${window.fmt((cost - v) * (part.qty || 1), 2)} في القطعة. تكمّل؟`, 'أيوه، احفظ', 'رجوع', 'warning')
        : true;
      busy = false;
      if (!ok) { input.focus(); return; }
    }
    busy = true;
    try {
      await apiRequest(`elos-db://repairs/${currentRepairId}/parts/price`, {
        method: 'POST',
        body: JSON.stringify({ ticket_part_id: ticketPartId, unit_price: v })
      });
      showToast(`💲 سعر «${part.part_name || 'القطعة'}» بقى ${window.fmt(v, 2)}`, 'success');
      await loadTicketParts(currentRepairId);
      await loadTicketEvents(currentRepairId);
      // الإجمالي = القطع المحجوزة + الأجرة → إعادة حساب وحفظ
      await updateRepairTotalCost(false);
    } catch (e) {
      busy = false;
      showToast(e.message || 'فشل تعديل السعر', 'error');
      input.focus();
    }
  };
  cell.querySelector('[data-act="save"]').addEventListener('click', save);
  cell.querySelector('[data-act="cancel"]').addEventListener('click', restore);
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); save(); }
    else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); restore(); }
  });
  input.focus();
  input.select();
}
window.editPartPrice = editPartPrice;

async function cancelPartReservation(ticketPartId) {
  if (!currentRepairId || !ticketPartId) {
    return;
  }

  // 🛒 لو القطعة متشراة من مورد مخصوص للتذكرة (فيه ربط بحركة الشراء) —
  //    نسأل: ترجع للمورد ولا تفضل في المخزن؟ القطع القديمة/من المخزون
  //    مالهاش ربط فبتاخد التأكيد العادي زي ما هو
  const partRow = (ticketParts || []).find(p => p.id === ticketPartId);
  const hasSupplierSource = partRow
    && partRow.status === 'reserved'
    && partRow.source_movement_id
    && partRow.source_supplier_id
    && partRow.source_movement_status !== 'returned';

  let supplierChoice = null;
  if (hasSupplierSource) {
    supplierChoice = await showSupplierReturnChoice(partRow);
    if (supplierChoice === null) return; // رجوع
  } else {
    // ✅ FIX: confirm() الأصلي في Electron بيجمّد خانات الكتابة بعد إغلاقه
    // (المستخدم كان مضطر يعيد تشغيل البرنامج عشان يكتب في بحث القطع تاني)
    const confirmedCancel = typeof showConfirm === 'function'
      ? await showConfirm('هل أنت متأكد من إلغاء حجز هذه القطعة؟', 'إلغاء الحجز', 'رجوع', 'warning')
      : true;
    if (!confirmedCancel) {
      return;
    }
  }

  try {
    const result = await apiRequest(`elos-db://repairs/${currentRepairId}/parts/cancel`, {
      method: 'POST',
      body: JSON.stringify({
        ticket_part_id: ticketPartId
      })
    });

    if (result.ok) {
      try { window.notifyStockChanged?.('repairs'); } catch (e) {}
      // ↩️ الإرجاع للمورد — بعد نجاح إلغاء الحجز (الترتيب مقصود: لو المرتجع
      //    فشل، الحالة = «محتفَظ بيها في المخزن» وهي حالة سليمة يتعافى منها
      //    يدوياً — العكس كان هيسيب مخزون مخصوم وحجز قايم)
      if (supplierChoice === 'return') {
        try {
          await apiRequest('elos-db://repair-parts-purchase-return', {
            method: 'POST',
            body: JSON.stringify({
              reference_type: 'quick',
              reference_id: partRow.source_movement_id,
              supplier_id: partRow.source_supplier_id,
              items: [{
                part_id: partRow.part_id,
                quantity: partRow.qty,
                unit_cost: partRow.unit_cost,
                refund_amount: (partRow.qty || 1) * (partRow.unit_cost || 0)
              }],
              total_refund: (partRow.qty || 1) * (partRow.unit_cost || 0),
              // الافتراضي (null): الخصم من دين المورد الأول — الشراء آجل فده الطبيعي
              settlement_option: null,
              reason: `إلغاء قطعة من تذكرة #${currentTicket?.ticket_no || currentRepairId}`
            })
          });
          showToast(`↩️ اترجعت «${partRow.part_name}» للمورد ${partRow.source_supplier_name || ''} واتخصمت من حسابه`, 'success', 4500);
          try { window.notifyStockChanged?.('repairs'); } catch (e2) {}
        } catch (returnError) {
          Logger.error('Supplier return after cancel failed:', returnError);
          showToast(`⚠️ الحجز اتلغى والقطعة في المخزن، بس فشل إرجاعها للمورد (${returnError.message || ''}) — نفّذ المرتجع يدوياً من شاشة مشتريات قطع الغيار`, 'warning', 7000);
        }
      } else if (typeof showToast === 'function') {
        showToast('تم إلغاء الحجز بنجاح', 'success');
      }

      // Reload parts list
      await loadTicketParts(currentRepairId);
      await loadTicketEvents(currentRepairId); // Reload events to show the cancellation event
      await loadRepairParts(); // Reload parts to update available quantities

      // ✅ تحديث التكلفة الإجمالية وحفظها بعد إلغاء القطعة
      await updateRepairTotalCost(false);
    }
  } catch (error) {
    Logger.error('Failed to cancel part reservation:', error);
    if (typeof showToast === 'function') {
      showToast(error.message || 'فشل في إلغاء الحجز', 'error');
    }
  }
}

// Make cancelPartReservation available globally
window.cancelPartReservation = cancelPartReservation;

// ═══════════════════════════════════════════════════════════════
// 🗑️ DAMAGED PART + REFUND PROMPT
// ═══════════════════════════════════════════════════════════════

/**
 * يعرض modal يسأل المستخدم: عايز تسترد مبلغ القطعة التالفة للعميل؟
 * @returns {Promise<{refund: boolean, amount: number, wallet_type: string}|null>} null = إلغاء كل حاجة
 */
function showDamagedRefundPrompt(partInfo) {
  const unitPrice = partInfo.unit_price && partInfo.unit_price > 0
    ? partInfo.unit_price
    : (partInfo.part_sell_price && partInfo.part_sell_price > 0 ? partInfo.part_sell_price : (partInfo.unit_cost || 0));
  const suggestedRefund = unitPrice * (partInfo.qty || 1);
  const lossCost = (partInfo.unit_cost || 0) * (partInfo.qty || 1);
  const partName = partInfo.part_name || 'غير محدد';
  const techCharge = partInfo.tech_charge || { available: false, message: null };
  const techName = techCharge.employee_name || 'الفني';

  return new Promise((resolve) => {
    const overlay = document.createElement('div');
    overlay.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,0.6);z-index:10000;display:flex;align-items:center;justify-content:center;backdrop-filter:blur(4px);';

    overlay.innerHTML = `
      <div style="background:var(--card, #1e293b);border-radius:16px;padding:24px;width:400px;max-width:90vw;max-height:92vh;overflow-y:auto;color:var(--ink, #e2e8f0);box-shadow:0 20px 60px rgba(0,0,0,0.5);border:1px solid rgba(255,255,255,0.1);">
        <div style="text-align:center;margin-bottom:16px;">
          <div style="font-size:36px;margin-bottom:8px;"><i data-lucide="trash-2" style="width:36px;height:36px;"></i></div>
          <h3 style="margin:0;font-size:18px;font-weight:700;">قطعة تالفة: ${window.escapeHtml(partName)}</h3>
        </div>

        <div style="background:rgba(239,68,68,0.1);border:1px solid rgba(239,68,68,0.3);border-radius:10px;padding:12px;margin-bottom:16px;">
          <div style="display:flex;justify-content:space-between;margin-bottom:6px;">
            <span style="color:#94a3b8;">خسارة (تكلفة القطعة):</span>
            <span style="color:#ef4444;font-weight:700;">${window.fmt(lossCost)} ج.م</span>
          </div>
          <div style="display:flex;justify-content:space-between;">
            <span style="color:#94a3b8;">سعر البيع للعميل:</span>
            <span style="color:#f59e0b;font-weight:700;">${window.fmt(suggestedRefund)} ج.م</span>
          </div>
        </div>

        <div style="margin-bottom:16px;">
          <label style="display:block;margin-bottom:8px;font-weight:600;font-size:14px;">الخسارة تتحسب على مين؟</label>
          <label style="display:flex;align-items:center;gap:8px;margin-bottom:6px;font-size:14px;cursor:pointer;">
            <input type="radio" name="damagedChargeTo" value="shop" checked /> هالك عادي (على المحل)
          </label>
          <label style="display:flex;align-items:center;gap:8px;font-size:14px;${techCharge.available ? 'cursor:pointer;' : 'opacity:.55;cursor:not-allowed;'}">
            <input type="radio" name="damagedChargeTo" value="technician" ${techCharge.available ? '' : 'disabled'} /> خصم على الفني${techCharge.available ? ' ' + window.escapeHtml(techName) : ''}
          </label>
          ${techCharge.available ? '' : `<div style="font-size:12px;color:var(--ds-text-muted,#94a3b8);margin-top:6px;">${window.escapeHtml(techCharge.message || 'الخصم على الفني مش متاح للتذكرة دي')}</div>`}
          <div id="damagedChargeBox" style="display:none;margin-top:10px;">
            <label style="font-size:13px;color:var(--ds-text-muted,#94a3b8);display:block;margin-bottom:4px;">مبلغ الخصم على الفني</label>
            <input type="number" id="damagedChargeAmount" value="${lossCost}" min="0" step="0.01"
              style="width:100%;padding:10px 12px;border-radius:8px;border:1px solid rgba(255,255,255,0.15);background:rgba(255,255,255,0.05);color:var(--ink);font-size:15px;font-weight:600;text-align:center;" />
            <div style="font-size:12px;color:var(--ds-text-muted,#94a3b8);margin-top:6px;">هيتسجّل خصم معلّق على ${window.escapeHtml(techName)} ويدخل مرتبه الجاي</div>
          </div>
        </div>

        <div style="margin-bottom:16px;">
          <label style="display:block;margin-bottom:8px;font-weight:600;font-size:14px;">هل تريد استرداد مبلغ القطعة للعميل؟</label>

          <div style="margin-bottom:10px;">
            <label style="font-size:13px;color:#94a3b8;display:block;margin-bottom:4px;">مبلغ الاسترداد</label>
            <input type="number" id="damagedRefundAmount" value="${suggestedRefund}" min="0" max="${suggestedRefund}" step="0.01"
              style="width:100%;padding:10px 12px;border-radius:8px;border:1px solid rgba(255,255,255,0.15);background:rgba(255,255,255,0.05);color:var(--ink);font-size:15px;font-weight:600;text-align:center;" />
          </div>

          <div style="margin-bottom:10px;">
            <label style="font-size:13px;color:#94a3b8;display:block;margin-bottom:4px;">طريقة الاسترداد</label>
            <select id="damagedRefundWallet"
              style="width:100%;padding:10px 12px;border-radius:8px;border:1px solid rgba(255,255,255,0.15);background:rgba(255,255,255,0.05);color:var(--ink);font-size:14px;">
              <option value="cash">💵 كاش</option>
              <option value="mobile_wallet">📱 محفظة إلكترونية</option>
              <option value="bank">🏦 تحويل بنكي</option>
            </select>
          </div>
        </div>

        <div style="display:flex;gap:8px;flex-direction:column;">
          <button id="btnDamagedRefund" style="width:100%;padding:12px;border:none;border-radius:10px;font-size:14px;font-weight:700;cursor:pointer;background:linear-gradient(135deg,#ef4444,#dc2626);color:white;">
            <i data-lucide="banknote" style="width:16px;height:16px;"></i> تسجيل تالف + استرداد للعميل
          </button>
          <button id="btnDamagedNoRefund" style="width:100%;padding:12px;border:none;border-radius:10px;font-size:14px;font-weight:600;cursor:pointer;background:rgba(245,158,11,0.2);color:#f59e0b;border:1px solid rgba(245,158,11,0.3);">
            <i data-lucide="trash-2" style="width:16px;height:16px;"></i> تسجيل تالف بدون استرداد
          </button>
          <button id="btnDamagedCancel" style="width:100%;padding:10px;border:none;border-radius:10px;font-size:13px;cursor:pointer;background:rgba(100,116,139,0.2);color:#94a3b8;">
            إلغاء
          </button>
        </div>
      </div>
    `;

    document.body.appendChild(overlay);
    window.refreshLucideIcons?.();

    const cleanup = () => { if (overlay.parentNode) overlay.remove(); };

    // اختيار الحساب: هالك عادي أو خصم على الفني (خانة المبلغ بتظهر لما الخصم يتختار)
    const chargeBox = overlay.querySelector('#damagedChargeBox');
    overlay.querySelectorAll('input[name="damagedChargeTo"]').forEach(r => {
      r.onchange = () => {
        const v = overlay.querySelector('input[name="damagedChargeTo"]:checked').value;
        chargeBox.style.display = v === 'technician' ? 'block' : 'none';
      };
    });
    // بيرجّع null لو المبلغ غلط (والتنبيه اتعرض)
    const readCharge = () => {
      const chargeTo = overlay.querySelector('input[name="damagedChargeTo"]:checked').value;
      if (chargeTo !== 'technician') return { charge_to: 'shop' };
      const amt = parseFloat(overlay.querySelector('#damagedChargeAmount').value);
      if (!(amt > 0)) {
        if (typeof showToast === 'function') showToast('اكتب مبلغ الخصم على الفني (أكبر من صفر) أو اختار «هالك عادي»', 'warning');
        return null;
      }
      return { charge_to: 'technician', charge_amount: amt };
    };

    overlay.querySelector('#btnDamagedRefund').onclick = () => {
      const amount = parseFloat(overlay.querySelector('#damagedRefundAmount').value) || 0;
      const walletType = overlay.querySelector('#damagedRefundWallet').value || 'cash';
      if (amount <= 0) {
        if (typeof showToast === 'function') showToast('مبلغ الاسترداد يجب أن يكون أكبر من صفر', 'warning');
        return;
      }
      const charge = readCharge();
      if (!charge) return;
      cleanup();
      resolve({ refund: true, amount, wallet_type: walletType, ...charge });
    };

    overlay.querySelector('#btnDamagedNoRefund').onclick = () => {
      const charge = readCharge();
      if (!charge) return;
      cleanup();
      resolve({ refund: false, amount: 0, wallet_type: 'cash', ...charge });
    };

    overlay.querySelector('#btnDamagedCancel').onclick = () => {
      cleanup();
      resolve(null);
    };

    // Close on overlay click
    overlay.addEventListener('click', (e) => {
      if (e.target === overlay) { cleanup(); resolve(null); }
    });
  });
}

async function markPartDamaged(ticketPartId) {
  if (!currentRepairId || !ticketPartId) {
    return;
  }

  // البحث عن بيانات القطعة من الـ array المحمل
  const partInfo = ticketParts.find(p => p.id === ticketPartId);
  if (!partInfo) {
    if (typeof showToast === 'function') showToast('لم يتم العثور على بيانات القطعة', 'error');
    return;
  }

  // الخطوة 1: تأكيد التلف
  const confirmed = typeof showConfirm === 'function'
    ? await showConfirm(
        `القطعة "${partInfo.part_name}" هتتسجل كتالفة.\nهتتخصم من المخزون نهائي كخسارة.`,
        'تأكيد تالف', 'إلغاء', 'danger'
      )
    : confirm('القطعة اتكسرت؟ هتتخصم من المخزون نهائي كخسارة.');

  if (!confirmed) return;

  // الخطوة 2: سؤال عن الاسترداد
  const refundDecision = await showDamagedRefundPrompt(partInfo);
  if (refundDecision === null) return; // إلغاء كل حاجة

  try {
    const result = await apiRequest(`elos-db://repairs/${currentRepairId}/parts/damaged`, {
      method: 'POST',
      body: JSON.stringify({
        ticket_part_id: ticketPartId,
        refund: refundDecision.refund,
        refund_amount: refundDecision.amount,
        refund_wallet_type: refundDecision.wallet_type,
        charge_to: refundDecision.charge_to,
        ...(refundDecision.charge_to === 'technician' ? { charge_amount: refundDecision.charge_amount } : {})
      })
    });

    if (result.ok) {
      try { window.notifyStockChanged?.('repairs'); } catch (e) {}
      let msg = 'تم تسجيل القطعة كتالفة وخصمها من المخزون';
      if (result.refund_created) {
        msg += ` + استرداد ${window.fmt(result.refund_amount)} ج.م للعميل`;
      }
      if (result.charge_to === 'technician' && result.damage_charge) {
        msg += ` + خصم ${window.fmt(result.damage_charge.amount)} ج.م معلّق على ${result.damage_charge.employee_name}`;
      }
      if (typeof showToast === 'function') {
        showToast(msg, 'success');
      }

      // Reload parts list
      await loadTicketParts(currentRepairId);
      await loadTicketEvents(currentRepairId);
      await loadTicketPayments(currentRepairId);
      await loadRepairParts();

      // تحديث التكلفة الإجمالية
      await updateRepairTotalCost(false);

      // تحديث البطاقات الرئيسية
      if (typeof loadRepairStats === 'function') await loadRepairStats();
    }
  } catch (error) {
    Logger.error('Failed to mark part as damaged:', error);
    if (typeof showToast === 'function') {
      showToast(error.message || 'فشل في تسجيل التلف', 'error');
    }
  }
}

// Make markPartDamaged available globally
window.markPartDamaged = markPartDamaged;

// ═══════════════════════════════════════════════════════════════
// 💰 PAYMENT MANAGEMENT
// ═══════════════════════════════════════════════════════════════
// ═════════════════════════════════════════════════
// 🎁 نقاط الولاء على تذكرة الصيانة — استبدال كخصم (السيرفر بيقلّم على السقف والمتبقي)
// ═════════════════════════════════════════════════
const repairLoyalty = { enabled: false, balance: 0, pointValue: 0.5, maxPct: 50, minPts: 1, net: 0, remaining: 0 };
function repairLoyaltyMaxPoints() {
  if (!repairLoyalty.enabled || !(repairLoyalty.pointValue > 0)) return 0;
  const maxValue = Math.min(repairLoyalty.net * (repairLoyalty.maxPct / 100), repairLoyalty.remaining);
  return Math.max(0, Math.min(repairLoyalty.balance, Math.floor(maxValue / repairLoyalty.pointValue)));
}
function updateRepairLoyaltyHint() {
  const hint = document.getElementById('repairLoyaltyHint');
  const input = document.getElementById('repairLoyaltyPoints');
  if (!hint || !input) return;
  const maxPts = repairLoyaltyMaxPoints();
  const pts = Math.min(Math.max(0, Math.floor(Number(input.value) || 0)), maxPts);
  const fmtM = (v) => (typeof fmtMoney === 'function' ? fmtMoney(v, { abbrev: false }) : `${Number(v).toFixed(elosDp())} ج.م`);
  hint.innerHTML = pts > 0
    ? `هيتخصم <b style="color:#10b981;">${fmtM(pts * repairLoyalty.pointValue)}</b> من التذكرة (${pts} نقطة)`
    : `متاح تستخدم لحد ${maxPts} نقطة على التذكرة دي (سقف ${repairLoyalty.maxPct}% من الصافي وبحد المتبقي)`;
}
async function loadRepairLoyalty(paymentsData) {
  const block = document.getElementById('repairLoyaltyBlock');
  if (!block) return;
  const cid = currentTicket && currentTicket.client_id;
  const finalState = currentTicket && (['delivered', 'refunded', 'cancelled'].includes(currentTicket.status) || currentTicket.cancel_pending);
  if (!cid || finalState || (typeof isTicketFinanciallyClosed === 'function' && isTicketFinanciallyClosed(currentTicket))) { block.style.display = 'none'; return; }
  try {
    const d = await apiRequest(`elos-db://loyalty-summary?client_id=${cid}`);
    repairLoyalty.enabled = !!d.enabled;
    repairLoyalty.balance = Number(d.balance) || 0;
    repairLoyalty.pointValue = Number(d.point_value) || 0.5;
    repairLoyalty.maxPct = Number(d.max_redeem_percent) || 50;
    repairLoyalty.minPts = Number(d.min_redeem_points) || 1;
    repairLoyalty.net = Number(paymentsData && paymentsData.final_total) || 0;
    repairLoyalty.remaining = Number(paymentsData && paymentsData.remaining) || 0;
    const show = repairLoyalty.enabled && repairLoyalty.balance >= repairLoyalty.minPts && repairLoyalty.remaining > 0 && repairLoyaltyMaxPoints() > 0;
    block.style.display = show ? 'block' : 'none';
    if (!show) return;
    const label = document.getElementById('repairLoyaltyBalance');
    if (label) label.textContent = `— الرصيد ${repairLoyalty.balance} نقطة ≈ ${(repairLoyalty.balance * repairLoyalty.pointValue).toFixed(elosDp())} ج.م`;
    const input = document.getElementById('repairLoyaltyPoints');
    if (input) { input.value = ''; input.max = String(repairLoyaltyMaxPoints()); }
    updateRepairLoyaltyHint();
  } catch (_) { block.style.display = 'none'; }
}
async function redeemRepairLoyalty() {
  if (!currentRepairId) return;
  const input = document.getElementById('repairLoyaltyPoints');
  const pts = Math.floor(Number(input && input.value) || 0);
  if (pts <= 0) { if (typeof showToast === 'function') showToast('اكتب عدد النقاط اللي عاوز تستبدلها', 'warning'); input && input.focus(); return; }
  const btn = document.getElementById('btnRepairLoyaltyRedeem');
  if (btn) btn.disabled = true;
  try {
    const r = await apiRequest(`elos-db://repairs/${currentRepairId}/redeem-loyalty`, { method: 'POST', body: JSON.stringify({ points: pts }) });
    if (typeof showToast === 'function') showToast(`تم استبدال ${r.points} نقطة = خصم ${Number(r.value).toFixed(elosDp())} ج.م${r.clamped ? ' (اتقلّم على السقف)' : ''}`, 'success');
    if (typeof SoundFX !== 'undefined') SoundFX.play('success');
    await loadTicketPayments(currentRepairId);
    if (typeof loadTicketEvents === 'function') await loadTicketEvents(currentRepairId);
  } catch (e) {
    if (typeof showToast === 'function') showToast(e.message || 'فشل استبدال النقاط', 'error');
  } finally { if (btn) btn.disabled = false; }
}
async function loadTicketPayments(ticketId) {
  try {
    const data = await apiRequest(`elos-db://repairs/${ticketId}/payments`);
    loadRepairLoyalty(data);   // كتلة نقاط الولاء (بتختفي لو مفيش عميل/رصيد/متبقي)
    
    // حساب تكلفة الصيانة = الإجمالي - قطع الغيار
    const totalCost = data.total_cost || 0;
    const reservedPartsTotal = calculateReservedPartsTotal();
    const serviceFee = Math.max(0, totalCost - reservedPartsTotal);

    // تعبئة حقل تكلفة الصيانة (اللي المستخدم يقدر يغيره)
    const serviceFeeEl = document.getElementById('repairServiceFee');
    if (serviceFeeEl) serviceFeeEl.value = serviceFee || '';

    // تحميل بيانات الخصم
    const discountTypeEl = document.getElementById('repairDiscountType');
    const discountValueEl = document.getElementById('repairDiscountValue');
    const discountWrapper = document.getElementById('repairDiscountValueWrapper');
    const discountUnitEl = document.getElementById('repairDiscountUnit');

    if (discountTypeEl) discountTypeEl.value = data.discount_type || '';
    if (data.discount_type && discountValueEl) {
      discountValueEl.value = data.discount_value || '';
      if (discountWrapper) discountWrapper.style.display = 'flex';
      if (discountUnitEl) discountUnitEl.textContent = data.discount_type === 'percentage' ? '%' : 'ج.م';
    } else {
      if (discountValueEl) discountValueEl.value = '';
      if (discountWrapper) discountWrapper.style.display = 'none';
    }

    // تحديث الـ hidden input والعرض
    const totalCostInput = document.getElementById('repairTotalCost');
    if (totalCostInput) {
      totalCostInput.value = totalCost;
      const discountType = data.discount_type || '';
      const discountValue = data.discount_value || 0;
      totalCostInput.dataset.lastSaveKey = `${totalCost}_${discountType}_${discountValue}`;
    }

    // تحديث العرض (بدون حفظ)
    updateRepairTotalCost(true); // skipSave = true

    // Update paid and remaining displays
    const paidTotalEl = document.getElementById('repairPaidTotal');
    const remainingEl = document.getElementById('repairRemaining');
    if (paidTotalEl) {
      paidTotalEl.textContent = `${window.fmt(data.total_paid || 0, 2)} ج.م`;
    }
    if (remainingEl) {
      const remaining = data.remaining || 0;
      _repairLastRemaining = remaining;
      updateDeferredHint();
      remainingEl.textContent = `${window.fmt(remaining, 2)} ج.م`;
      // Change color based on remaining amount
      if (remaining <= 0) {
        remainingEl.style.color = 'var(--success)';
      } else {
        remainingEl.style.color = 'var(--warning)';
      }
    }

    // 🔄 كتابة المدفوع في نسخة التذكرة اللي في الذاكرة + إعادة رسم الجدول.
    //    الجدول بيحسب «المتبقي» من tickets[] المحليّة عن طريق
    //    computeTicketRemaining، ومحدش كان بيحدّثها بعد التحصيل — فالعمود
    //    كان بيفضل قديم لحد ما المستخدم يعمل ريفريش كامل (حتى قفل المودال
    //    ماكانش بيصلّحها لأنه بيعيد الرسم من نفس المصفوفة القديمة).
    //    محطوطة هنا مش في addRepairPayment عشان تغطي كمان تعديل وحذف
    //    الدفعة — الثلاثة بينادوا loadTicketPayments.
    try {
      const paidNow = Number(data.total_paid || 0);
      let changed = false;
      [
        (typeof tickets !== 'undefined' && tickets) ? tickets : [],
        (typeof allTickets !== 'undefined' && allTickets) ? allTickets : []
      ].forEach(arr => {
        const t = Array.isArray(arr) ? arr.find(x => x.id === ticketId) : null;
        if (t && Number(t.total_paid || 0) !== paidNow) {
          t.total_paid = paidNow;
          changed = true;
        }
      });
      // بنعيد الرسم بس لما الرقم يتغيّر فعلًا — عشان فتح التذكرة العادي
      // ما يعملش رندر ونداء شبكة من غير داعي
      if (changed) {
        if (typeof renderTicketsTable === 'function') renderTicketsTable();
        if (typeof updateDashboardStats === 'function') updateDashboardStats();
      }
    } catch (e) { /* ignore */ }

    // Render payments list
    renderPaymentsList(data.payments || []);
  } catch (error) {
    Logger.error('Failed to load ticket payments:', error);
    // Show empty state
    renderPaymentsList([]);
  }
}

// آخر قائمة دفعات معروضة — عشان مودال تعديل الدفعة يلاقي بياناتها
let _lastTicketPayments = [];

function renderPaymentsList(payments) {
  const container = document.getElementById('repairPaymentsList');
  if (!container) return;
  _lastTicketPayments = payments || [];

  if (!payments || payments.length === 0) {
    container.innerHTML = `
      <div class="empty-state" style="padding: 20px;">
        <span class="icon" style="font-size: 32px;"><i data-lucide="wallet" style="width:32px;height:32px;"></i></span>
        <div class="title" style="font-size: 14px;">لا توجد مدفوعات</div>
      </div>
    `;
    window.refreshLucideIcons?.();
    return;
  }

  const methodLabels = {
    'cash': 'كاش',
    'mobile_wallet': 'محفظة إلكترونية',
    'card': 'محفظة إلكترونية',
    'bank': 'تحويل بنكي',
    'transfer': 'تحويل بنكي'
  };

  const kindLabels = {
    'deposit': 'عربون',
    'partial': 'دفعة',
    'final': 'تسوية',
    'refund': 'استرداد'
  };

  container.innerHTML = payments.map(payment => {
    const methodLabel = methodLabels[payment.method || payment.wallet_type] || 'كاش';
    const kindLabel = kindLabels[payment.kind] || 'دفعة';
    const date = payment.created_at ? new Date(payment.created_at).toLocaleString('ar-EG-u-nu-latn') : '';
    const amount = payment.amount || 0;
    const note = payment.note ? ` - ${window.escapeHtml(payment.note)}` : '';
    // ✏️ تعديل متاح لغير الاسترداد والآجل (الباك اند بيتحقق كمان من تقفيل اليوم)
    const canEdit = payment.kind !== 'refund' && payment.method !== 'deferred';

    return `
      <div class="history-item">
        <span class="history-icon"><i data-lucide="wallet" style="width:16px;height:16px;"></i></span>
        <div class="history-content">
          <div class="history-title">${kindLabel}: ${window.fmt(amount, 2)} ج.م - ${methodLabel}${note}</div>
          <div class="history-meta">${window.escapeHtml(payment.created_by || '')} • ${date}</div>
        </div>
        ${canEdit ? `<button type="button" class="btn btn-sm" onclick="openEditRepairPaymentModal(${payment.id})" title="تعديل ${kindLabel}" style="flex-shrink:0;padding:4px 8px;background:rgba(59,130,246,0.12);color:#3b82f6;border:none;border-radius:6px;cursor:pointer;font-size:12px;">✏️</button>` : ''}
      </div>
    `;
  }).join('');

  window.refreshLucideIcons?.();
}

// ═══════════════════════════════════════════════════════════════
// ✏️ تعديل دفعة (عربون/دفعة) من داخل التذكرة — قبل تقفيل يومها
// ═══════════════════════════════════════════════════════════════
async function openEditRepairPaymentModal(paymentId) {
  const payment = (_lastTicketPayments || []).find(p => p.id === paymentId);
  if (!payment) {
    if (typeof showToast === 'function') showToast('الدفعة غير موجودة', 'error');
    return;
  }
  if (paymentWallets.length === 0) {
    try { await loadPaymentWallets(); } catch (e) {}
  }

  const kindLabels = { deposit: 'العربون', partial: 'الدفعة', final: 'التسوية' };
  const kindLabel = kindLabels[payment.kind] || 'الدفعة';
  const curWalletType = payment.wallet_type || 'cash';

  const existing = document.getElementById('editRepairPaymentModal');
  if (existing) existing.remove();

  const overlay = document.createElement('div');
  overlay.id = 'editRepairPaymentModal';
  overlay.style.cssText = 'position:fixed;inset:0;z-index:99999;display:flex;align-items:center;justify-content:center;background:rgba(15,23,42,0.55);backdrop-filter:blur(4px);padding:16px;';
  overlay.innerHTML = `
    <div style="background:var(--bg-primary,#fff);border-radius:16px;width:400px;max-width:95vw;box-shadow:0 20px 50px rgba(0,0,0,0.35);direction:rtl;overflow:hidden;">
      <div style="padding:16px 20px;border-bottom:1px solid var(--border,#e2e8f0);display:flex;align-items:center;gap:10px;background:linear-gradient(135deg,rgba(59,130,246,0.08),rgba(16,185,129,0.08));">
        <span style="font-size:22px;">✏️</span>
        <div>
          <div style="font-weight:800;font-size:15px;color:var(--text-primary,#0f172a);">تعديل ${kindLabel}</div>
          <div style="font-size:11px;color:var(--text-secondary,#64748b);margin-top:2px;">المبلغ الحالي: ${window.fmt(payment.amount || 0, 2)} ج.م</div>
        </div>
      </div>
      <div style="padding:16px 20px;display:flex;flex-direction:column;gap:12px;">
        <div>
          <label style="display:block;font-size:12px;color:var(--text-secondary,#64748b);margin-bottom:5px;">المبلغ الجديد <span style="color:#ef4444;">*</span></label>
          <input type="number" id="editPayAmount" min="0.01" step="0.01" value="${payment.amount || 0}"
                 style="width:100%;padding:11px 12px;border:1px solid var(--border,#e2e8f0);border-radius:10px;background:var(--bg-secondary,#f8fafc);color:var(--text-primary,#0f172a);font-size:16px;font-weight:700;text-align:center;">
        </div>
        <div>
          <label style="display:block;font-size:12px;color:var(--text-secondary,#64748b);margin-bottom:5px;">المحفظة</label>
          <select id="editPayWalletType" style="width:100%;padding:10px 12px;border:1px solid var(--border,#e2e8f0);border-radius:10px;background:var(--bg-secondary,#f8fafc);color:var(--text-primary,#0f172a);font-size:14px;">
            <option value="cash" ${curWalletType === 'cash' ? 'selected' : ''}>💵 كاش</option>
            <option value="mobile_wallet" ${curWalletType === 'mobile_wallet' ? 'selected' : ''}>📱 محفظة إلكترونية</option>
            <option value="bank" ${curWalletType === 'bank' ? 'selected' : ''}>🏦 بنك</option>
          </select>
          <select id="editPayWalletId" style="width:100%;margin-top:8px;padding:10px 12px;border:1px solid var(--border,#e2e8f0);border-radius:10px;background:var(--bg-secondary,#f8fafc);color:var(--text-primary,#0f172a);font-size:13px;"></select>
        </div>
        <div style="font-size:11px;color:var(--text-secondary,#64748b);background:rgba(245,158,11,0.08);border:1px solid rgba(245,158,11,0.3);border-radius:8px;padding:8px 10px;line-height:1.5;">
          ⚠️ التعديل متاح فقط قبل تقفيل يوم الصيانة الخاص بالدفعة — بعد التقفيل الفلوس بتترحّل للخزينة.
        </div>
      </div>
      <div style="padding:14px 20px 18px;display:flex;gap:10px;">
        <button type="button" id="editPaySaveBtn" style="flex:1;padding:12px;border:none;border-radius:10px;background:linear-gradient(135deg,#3b82f6,#2563eb);color:#fff;font-weight:800;font-size:14px;cursor:pointer;">💾 حفظ التعديل</button>
        <button type="button" id="editPayCancelBtn" style="padding:12px 20px;border:1px solid var(--border,#e2e8f0);border-radius:10px;background:transparent;color:var(--text-secondary,#64748b);font-size:13px;cursor:pointer;">إلغاء</button>
      </div>
    </div>`;
  document.body.appendChild(overlay);

  // ملء قائمة المحافظ حسب النوع المختار (مع اختيار محفظة الدفعة الحالية)
  const fillWallets = () => {
    const type = document.getElementById('editPayWalletType').value;
    const sel = document.getElementById('editPayWalletId');
    const options = (paymentWallets || []).filter(w => w.type === type && w.is_active !== 0);
    if (options.length === 0) {
      sel.innerHTML = '<option value="">المحفظة الافتراضية</option>';
      return;
    }
    sel.innerHTML = options.map(w => {
      const isCur = payment.wallet_id && w.id == payment.wallet_id;
      const isDef = !payment.wallet_id && w.is_default;
      return `<option value="${w.id}" ${(isCur || isDef) ? 'selected' : ''}>${window.escapeHtml(w.name || ('محفظة ' + w.id))}${w.is_default ? ' (افتراضي)' : ''}</option>`;
    }).join('');
  };
  fillWallets();
  document.getElementById('editPayWalletType').addEventListener('change', fillWallets);

  const close = () => overlay.remove();
  document.getElementById('editPayCancelBtn').onclick = close;
  overlay.addEventListener('click', (e) => { if (e.target === overlay) close(); });

  document.getElementById('editPaySaveBtn').onclick = async () => {
    const amount = parseFloat(document.getElementById('editPayAmount').value) || 0;
    if (amount <= 0) {
      if (typeof showToast === 'function') showToast('أدخل مبلغاً صحيحاً', 'warning');
      return;
    }
    const walletType = document.getElementById('editPayWalletType').value;
    const walletId = document.getElementById('editPayWalletId').value || null;
    const btn = document.getElementById('editPaySaveBtn');
    btn.disabled = true;
    btn.textContent = '⏳ جاري الحفظ...';
    try {
      const res = await fetch(`elos-db://repairs/${currentRepairId}/payments/${paymentId}`, {
        method: 'PUT',
        headers: sessionHeaders(),
        body: JSON.stringify({ amount, wallet_type: walletType, wallet_id: walletId ? Number(walletId) : null })
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok) throw new Error(data.error || 'فشل تعديل الدفعة');
      close();
      if (typeof showToast === 'function') showToast(`✅ تم تعديل ${kindLabel} بنجاح`, 'success');
      await loadTicketPayments(currentRepairId);
    } catch (err) {
      if (typeof showToast === 'function') showToast(err.message || 'فشل تعديل الدفعة', 'error');
      btn.disabled = false;
      btn.textContent = '💾 حفظ التعديل';
    }
  };

  setTimeout(() => {
    const amountEl = document.getElementById('editPayAmount');
    if (amountEl) { amountEl.focus(); amountEl.select(); }
  }, 80);
}
window.openEditRepairPaymentModal = openEditRepairPaymentModal;

// ═══════════════════════════════════════════════════════════════
// ✏️ ADJUSTMENT CREATION (Phase 3 & 4)
// ═══════════════════════════════════════════════════════════════
function openAdjustmentReasonModal() {
  const modal = document.getElementById('adjustmentReasonModal');
  if (!modal) return;
  
  // Reset form
  const reasonTextarea = document.getElementById('adjustmentReason');
  const errorEl = document.getElementById('adjustmentReasonError');
  if (reasonTextarea) reasonTextarea.value = '';
  if (errorEl) {
    errorEl.textContent = '';
    errorEl.style.display = 'none';
  }
  
  modal.classList.add('active');
  
  // Focus textarea
  if (reasonTextarea) {
    setTimeout(() => reasonTextarea.focus(), 100);
  }
}

function closeAdjustmentReasonModal() {
  const modal = document.getElementById('adjustmentReasonModal');
  if (modal) {
    modal.classList.remove('active');
  }
}

async function createAdjustmentTicket() {
  Logger.log('[Adjustment] Confirm clicked', { currentTicketId });

  if (!currentTicketId) {
    showPolicyMessage('لا توجد تذكرة مفتوحة');
    return;
  }

  const reasonTextarea = document.getElementById('adjustmentReason');
  const errorEl = document.getElementById('adjustmentReasonError');
  const btnConfirm = document.getElementById('btnConfirmAdjustment');

  if (!reasonTextarea || !errorEl || !btnConfirm) {
    Logger.warn('[Adjustment] Missing DOM elements', {
      reasonTextarea: !!reasonTextarea,
      errorEl: !!errorEl,
      btnConfirm: !!btnConfirm
    });
    return;
  }
  
  const reason = reasonTextarea.value.trim();
  
  // Validation (Phase 4)
  if (reason.length < 20) {
    errorEl.textContent = 'سبب التعديل إلزامي (20 حرف على الأقل).';
    errorEl.style.display = 'block';
    return;
  }
  
  errorEl.style.display = 'none';
  btnConfirm.disabled = true;
  const originalText = btnConfirm.innerHTML;
  btnConfirm.innerHTML = '<span>⏳</span> <span>جاري الإنشاء...</span>';
  
  try {
    const result = await apiRequest(`elos-db://repairs/${currentTicketId}/create-adjustment`, {
      method: 'POST',
      body: JSON.stringify({ reason })
    });
    
    if (result.ok && result.adjustment_id) {
      closeAdjustmentReasonModal();
      
      if (typeof showToast === 'function') {
        showToast('تم إنشاء تذكرة تعديل بنجاح.', 'success');
      }
      
      // Open the newly created adjustment ticket (Phase 4)
      setTimeout(() => {
        openDetailsModal(result.adjustment_id);
      }, 300);
    } else {
      throw new Error(result.error || 'فشل إنشاء التعديل');
    }
  } catch (error) {
    Logger.error('Failed to create adjustment:', error);
    
    let errorMsg = 'فشل إنشاء التعديل';
    if (error.message && error.message.includes('403')) {
      errorMsg = 'صلاحيات غير كافية لإنشاء تعديل.';
    } else if (error.message && error.message.includes('401')) {
      errorMsg = 'صلاحيات غير كافية لإنشاء تعديل.';
    } else if (error.message) {
      errorMsg = error.message;
    }
    
    errorEl.textContent = errorMsg;
    errorEl.style.display = 'block';
    
    if (typeof showToast === 'function') {
      showToast(errorMsg, 'error');
    }
  } finally {
    btnConfirm.disabled = false;
    btnConfirm.innerHTML = originalText;
  }
}

// ═══════════════════════════════════════════════════════════════
// 👨‍👩‍👧 GROUP DEVICES - أجهزة نفس المجموعة (استلام متعدد الأجهزة)
// ═══════════════════════════════════════════════════════════════
async function loadGroupDevices(ticket) {
  const section = document.getElementById('groupDevicesSection');
  const list = document.getElementById('groupDevicesList');
  if (!section || !list) return;

  if (!ticket || !ticket.group_no) {
    section.style.display = 'none';
    return;
  }

  try {
    const siblings = (await apiRequest(`elos-db://repairs?group_no=${encodeURIComponent(ticket.group_no)}&type=all`)) || [];
    const all = Array.isArray(siblings) ? siblings : [];

    // مفيش غير التذكرة دي في المجموعة → مفيش داعي للقسم
    if (all.length <= 1) { section.style.display = 'none'; return; }

    section.style.display = 'block';
    const noEl = document.getElementById('groupDevicesNo');
    if (noEl) noEl.textContent = `(${ticket.group_no} — ${all.length} أجهزة)`;

    // ⚠️ كان بيعرض الأجهزة التانية بس (all.filter(t => t.id !== ticket.id))
    //    بينما العنوان بيقول العدد الكامل — فالمستخدم اللي استلم 3 أجهزة
    //    بيقرا «3 أجهزة» وبيشوف صفّين ويفتكر إن واحد ضاع.
    //    دلوقتي بنعرضهم كلهم والتذكرة الحالية متعلّمة ومش قابلة للضغط.
    list.innerHTML = all.map(t => {
      const statusConfig = STATUS_CONFIG[t.status] || STATUS_CONFIG['received'];
      const deviceName = deviceLabel(t);
      const isCurrent = t.id === ticket.id;
      return `
        <div ${isCurrent ? '' : `onclick="closeDetailsModal(); setTimeout(() => openDetailsModal(${t.id}), 300);"`}
             style="display:flex;align-items:center;justify-content:space-between;gap:10px;padding:10px 12px;margin-bottom:6px;background:${isCurrent ? 'var(--ds-brand-light)' : 'var(--bg-hover)'};border:1px solid ${isCurrent ? 'var(--accent)' : 'var(--border)'};border-radius:8px;cursor:${isCurrent ? 'default' : 'pointer'};">
          <div style="min-width:0;">
            <div style="font-weight:700;font-size:13px;">#${window.escapeHtml(t.ticket_no || t.id)} — ${window.escapeHtml(deviceName)}${isCurrent ? ' <span style="font-size:10.5px;font-weight:700;color:var(--accent);">— التذكرة دي</span>' : ''}</div>
            <div style="font-size:11.5px;color:var(--text-secondary);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${window.escapeHtml((t.issue_description || '').slice(0, 60))}</div>
          </div>
          <span class="status-badge ${statusConfig.class}" style="flex-shrink:0;">${statusConfig.label}</span>
        </div>`;
    }).join('');
  } catch (e) {
    Logger.warn('Failed to load group devices:', e);
    section.style.display = 'none';
  }
}

// ═══════════════════════════════════════════════════════════════
// 🔗 LINKED ADJUSTMENTS & AGGREGATES
// ═══════════════════════════════════════════════════════════════

// Load and render linked adjustments for original ticket
async function loadLinkedAdjustments(ticketId) {
  try {
    const adjustments = await apiRequest(`elos-db://repairs/${ticketId}/adjustments`);
    
    const section = document.getElementById('linkedAdjustmentsSection');
    const list = document.getElementById('linkedAdjustmentsList');
    
    if (!section || !list) return;
    
    if (!adjustments || adjustments.length === 0) {
      section.style.display = 'none';
      return;
    }
    
    section.style.display = 'block';
    
    // Render adjustments list
    if (Array.isArray(adjustments)) {
      list.innerHTML = adjustments.map(adj => {
        const date = adj.created_at ? new Date(adj.created_at).toLocaleDateString('ar-EG-u-nu-latn') : '-';
        const reasonSnippet = (adj.adjustment_reason || '').substring(0, 50);
        const totalCost = window.fmt(adj.total_cost || 0, 2);
        const paidAmount = window.fmt(adj.paid_amount || 0, 2);
        const statusConfig = STATUS_CONFIG[adj.status] || STATUS_CONFIG['received'];
        
        return `
          <div style="padding: 12px; margin-bottom: 8px; background: var(--bg-hover); border-radius: 6px; border: 1px solid var(--border);">
            <div style="display: flex; justify-content: space-between; align-items: start; margin-bottom: 8px;">
              <div style="flex: 1;">
                <div style="display: flex; align-items: center; gap: 8px; margin-bottom: 4px;">
                  <span style="font-weight: 600; color: var(--text-primary);">${adj.ticket_no || '#' + adj.id}</span>
                  <span class="status-badge ${statusConfig.class}" style="font-size: 10px;">${statusConfig.label}</span>
                </div>
                <div style="font-size: 12px; color: var(--text-secondary); margin-bottom: 4px;">
                  <span><i data-lucide="calendar" style="width:14px;height:14px;"></i> ${date}</span>
                  ${adj.created_by ? `<span style="margin-right: 12px;"><i data-lucide="user" style="width:14px;height:14px;"></i> ${adj.created_by}</span>` : ''}
                </div>
                ${reasonSnippet ? `<div style="font-size: 11px; color: var(--text-muted); margin-top: 4px;">${window.escapeHtml(reasonSnippet)}${(adj.adjustment_reason || '').length > 50 ? '...' : ''}</div>` : ''}
              </div>
              <div style="text-align: left; margin-right: 12px;">
                <div style="font-size: 12px; color: var(--text-secondary);">الإجمالي</div>
                <div style="font-weight: 600; color: var(--text-primary);">${totalCost} ج.م</div>
                <div style="font-size: 11px; color: var(--success); margin-top: 2px;">مدفوع: ${paidAmount} ج.م</div>
              </div>
            </div>
            <button type="button" class="btn btn-sm btn-primary" onclick="openDetailsModal(${adj.id})" style="padding: 4px 12px; font-size: 11px;">
              <span><i data-lucide="link" style="width:14px;height:14px;"></i></span>
              <span>فتح التعديل</span>
            </button>
          </div>
        `;
      }).join('');
      window.refreshLucideIcons?.();
    } else {
      list.innerHTML = '<div style="padding: 12px; text-align: center; color: var(--text-muted);">لا توجد تعديلات مرتبطة</div>';
    }
  } catch (error) {
    Logger.error('Failed to load linked adjustments:', error);
    const section = document.getElementById('linkedAdjustmentsSection');
    if (section) section.style.display = 'none';
  }
}

// Load and render aggregated totals for original ticket
async function loadAggregatedTotals(ticketId) {
  try {
    const aggregates = await apiRequest(`elos-db://repairs/${ticketId}/aggregates`);
    
    const section = document.getElementById('aggregatedTotalsSection');
    if (!section) return;
    
    if (!aggregates) {
      section.style.display = 'none';
      return;
    }
    
    // Show section only if there are adjustments (delta != 0)
    const adjustmentsDelta = aggregates.adjustments?.total_delta || aggregates.adjustments_total_delta || 0;
    const adjustmentsPaidDelta = aggregates.adjustments?.paid_delta || aggregates.adjustments_paid_delta || 0;
    
    if (adjustmentsDelta === 0 && adjustmentsPaidDelta === 0) {
      section.style.display = 'none';
      return;
    }
    
    section.style.display = 'block';
    
    // Support both nested and flat structure (backward compatibility)
    const original = aggregates.original || {
      total: aggregates.original_total || 0,
      paid: aggregates.original_paid || 0,
      remaining: aggregates.original_remaining || 0
    };
    const adjustments = aggregates.adjustments || {
      total_delta: aggregates.adjustments_total_delta || 0,
      paid_delta: aggregates.adjustments_paid_delta || 0
    };
    const final = aggregates.final || {
      total: aggregates.final_total || 0,
      paid: aggregates.final_paid || 0,
      remaining: aggregates.final_remaining || 0
    };
    
    // Update aggregate fields
    const originalTotalEl = document.getElementById('aggOriginalTotal');
    const adjustmentsDeltaEl = document.getElementById('aggAdjustmentsDelta');
    const finalTotalEl = document.getElementById('aggFinalTotal');
    const finalPaidEl = document.getElementById('aggFinalPaid');
    const finalRemainingEl = document.getElementById('aggFinalRemaining');
    
    if (originalTotalEl) {
      originalTotalEl.textContent = `${window.fmt(original.total || 0, 2)} ج.م`;
    }
    
    if (adjustmentsDeltaEl) {
      const delta = adjustments.total_delta || 0;
      adjustmentsDeltaEl.textContent = `${delta >= 0 ? '+' : ''}${window.fmt(delta, 2)} ج.م`;
      adjustmentsDeltaEl.style.color = delta >= 0 ? 'var(--success)' : 'var(--danger)';
    }
    
    if (finalTotalEl) {
      finalTotalEl.textContent = `${window.fmt(final.total || 0, 2)} ج.م`;
    }
    
    if (finalPaidEl) {
      finalPaidEl.textContent = `${window.fmt(final.paid || 0, 2)} ج.م`;
    }
    
    if (finalRemainingEl) {
      const remaining = final.remaining || 0;
      finalRemainingEl.textContent = `${window.fmt(remaining, 2)} ج.م`;
      finalRemainingEl.style.color = remaining <= 0 ? 'var(--success)' : 'var(--warning)';
    }
  } catch (error) {
    Logger.error('Failed to load aggregated totals:', error);
    const section = document.getElementById('aggregatedTotalsSection');
    if (section) section.style.display = 'none';
  }
}

// ═══════════════════════════════════════════════════════════════
// ✅ تسعير تذكرة التعديل بالإجمالي النهائي (منع تضاعف السعر)
//   تذكرة التعديل بتشيل "الفرق" بس — المستخدم كان بيكتب فيها السعر
//   الكامل الجديد فيتجمع فوق الأصلية ويتضاعف. اللوحة دي بتخليه يكتب
//   الإجمالي النهائي المطلوب والنظام يحسب الفرق ويسجّله بنفسه.
// ═══════════════════════════════════════════════════════════════
let _adjOriginalBaseTotal = 0; // إجمالي التذكرة الأصلية + باقي التعديلات (من غير التذكرة المفتوحة)

async function setupAdjustmentPricePanel(ticket) {
  const panel = document.getElementById('adjustmentPricePanel');
  const feeLabel = document.getElementById('repairServiceFeeLabel');
  if (!panel) return;

  if (!(ticket && ticket.is_adjustment === 1 && ticket.original_repair_id)) {
    panel.style.display = 'none';
    if (feeLabel) feeLabel.textContent = 'تكلفة الصيانة';
    _adjOriginalBaseTotal = 0;
    return;
  }

  // إجمالي الأصلية (شامل تعديلات سابقة) مطروح منه قيمة التذكرة المفتوحة نفسها
  _adjOriginalBaseTotal = 0;
  try {
    const agg = await apiRequest(`elos-db://repairs/${ticket.original_repair_id}/aggregates`);
    const aggFinal = agg?.final?.total || 0;
    _adjOriginalBaseTotal = Math.max(0, aggFinal - Number(ticket.total_cost || 0));
  } catch (e) {
    Logger.warn('Failed to load original aggregates for adjustment panel:', e);
  }

  const myDelta = Number(ticket.total_cost || 0);
  const origEl = document.getElementById('adjOriginalTotal');
  const finalInput = document.getElementById('adjNewFinalTotal');
  const deltaEl = document.getElementById('adjDeltaDisplay');
  if (origEl) origEl.textContent = `${window.fmt(_adjOriginalBaseTotal, 2)} ج.م`;
  if (finalInput) finalInput.value = (_adjOriginalBaseTotal + myDelta).toFixed(elosDp());
  if (deltaEl) deltaEl.textContent = `${myDelta >= 0 ? '+' : ''}${window.fmt(myDelta, 2)} ج.م`;
  if (feeLabel) feeLabel.textContent = 'قيمة التعديل (الفرق)';
  panel.style.display = 'block';
}

// المستخدم كتب "الإجمالي النهائي المطلوب" → نحسب الفرق ونسجّله كسعر التعديل
window.applyAdjustmentFinalTotal = async function() {
  const finalInput = document.getElementById('adjNewFinalTotal');
  const serviceFeeEl = document.getElementById('repairServiceFee');
  if (!finalInput || !serviceFeeEl) return;
  if (finalInput.value === '' || finalInput.value == null) return;

  const desired = parseFloat(finalInput.value) || 0;
  const delta = elosRound((desired - _adjOriginalBaseTotal));

  if (delta < 0) {
    if (typeof showToast === 'function') {
      showToast(`الإجمالي الجديد أقل من إجمالي الأصلية (${window.fmt(_adjOriginalBaseTotal, 2)} ج.م). تخفيض السعر بيتعمل باسترداد (💸) على التذكرة الأصلية مش بتذكرة تعديل`, 'warning');
    }
    finalInput.value = (_adjOriginalBaseTotal + (parseFloat(serviceFeeEl.value) || 0)).toFixed(elosDp());
    return;
  }

  // الفرق = أجرة التعديل + قطع الغيار المحجوزة على تذكرة التعديل
  const partsTotal = (typeof calculateReservedPartsTotal === 'function') ? calculateReservedPartsTotal() : 0;
  serviceFeeEl.value = Math.max(0, elosRound((delta - partsTotal)));
  await window.updateRepairTotalCost(false);
};

// Make function globally accessible for onblur handler
window.updateRepairTotalCost = async function updateRepairTotalCost(skipSave) {
  // Policy check: if locked, only allow display update (skipSave=true), block manual edits
  const isLocked = currentTicket && isTicketFinanciallyClosed(currentTicket);
  if (isLocked && !skipSave) {
    showPolicyMessage('لا يمكن تعديل هذه التذكرة لأنها مُقفلة مالياً. استخدم: إنشاء تعديل.');
    return;
  }

  if (!currentRepairId) return;

  const totalCostInput = document.getElementById('repairTotalCost');
  if (!totalCostInput) return;

  // حساب مجموع قطع الغيار المحجوزة
  const reservedPartsTotal = calculateReservedPartsTotal();

  // تكلفة الصيانة (يدوية)
  const serviceFeeEl = document.getElementById('repairServiceFee');
  const serviceFee = serviceFeeEl ? (parseFloat(serviceFeeEl.value) || 0) : 0;

  // التكلفة الإجمالية = قطع الغيار + تكلفة الصيانة (ديناميكية)
  const totalCost = reservedPartsTotal + serviceFee;

  // حساب الخصم
  const discountTypeEl = document.getElementById('repairDiscountType');
  const discountValueEl = document.getElementById('repairDiscountValue');
  const discountType = discountTypeEl ? discountTypeEl.value : '';
  const discountValue = discountValueEl ? (parseFloat(discountValueEl.value) || 0) : 0;

  let discountAmount = 0;
  if (discountType === 'percentage' && discountValue > 0) {
    discountAmount = totalCost * Math.min(discountValue, 100) / 100;
  } else if (discountType === 'fixed' && discountValue > 0) {
    discountAmount = Math.min(discountValue, totalCost);
  }
  const finalTotal = Math.max(0, totalCost - discountAmount);

  // تحديث العرض
  const partsTotalEl = document.getElementById('repairPartsTotal');
  const totalCostDisplay = document.getElementById('repairTotalCostDisplay');
  if (partsTotalEl) partsTotalEl.textContent = `${window.fmt(reservedPartsTotal, 2)} ج.م`;
  if (totalCostDisplay) totalCostDisplay.textContent = `${window.fmt(finalTotal, 2)} ج.م`;
  totalCostInput.value = totalCost;

  // 💡 تحديث فرق التكلفة الفعلية عن المتوقعة وقت الاستلام (لحظي مع الكتابة)
  try { if (typeof renderExpectedCost === 'function') renderExpectedCost(currentTicket); } catch (e) {}

  // تحديث عرض الخصم
  const discountAmountDisplay = document.getElementById('repairDiscountAmountDisplay');
  const totalLabel = document.getElementById('repairTotalLabel');
  if (discountAmount > 0) {
    if (discountAmountDisplay) {
      discountAmountDisplay.style.display = '';
      discountAmountDisplay.textContent = `- ${window.fmt(discountAmount, 2)} ج.م`;
    }
    if (totalLabel) totalLabel.textContent = 'الإجمالي بعد الخصم';
  } else {
    if (discountAmountDisplay) discountAmountDisplay.style.display = 'none';
    if (totalLabel) totalLabel.textContent = 'التكلفة الإجمالية';
  }

  // ✅ مزامنة لوحة تسعير التعديل (لو التذكرة المفتوحة تذكرة تعديل)
  const isAdjTicket = currentTicket && currentTicket.is_adjustment === 1;
  if (isAdjTicket) {
    const adjDeltaEl = document.getElementById('adjDeltaDisplay');
    const adjFinalInput = document.getElementById('adjNewFinalTotal');
    if (adjDeltaEl) adjDeltaEl.textContent = `+${window.fmt(finalTotal, 2)} ج.م`;
    if (adjFinalInput && document.activeElement !== adjFinalInput) {
      adjFinalInput.value = (_adjOriginalBaseTotal + finalTotal).toFixed(elosDp());
    }
  }

  // skipSave = true لما نكون بنحمّل البيانات بس مش بنحفظ
  if (skipSave || isLocked) return;

  // ✅ التحقق من تغيير القيمة - منع الحفظ المكرر
  const saveKey = `${totalCost}_${discountType}_${discountValue}`;
  const lastSaveKey = totalCostInput.dataset.lastSaveKey || '';
  if (saveKey === lastSaveKey) {
    return;
  }

  // ✅ شبكة أمان: لو المستخدم كتب في "قيمة التعديل" رقم ≥ إجمالي الأصلية،
  //    غالباً قصده السعر الكامل الجديد مش الفرق — نلفت نظره (من غير ما نمنعه)
  if (isAdjTicket && _adjOriginalBaseTotal > 0 && totalCost >= _adjOriginalBaseTotal) {
    if (typeof showToast === 'function') {
      showToast(`⚠️ انتبه: قيمة التعديل (${window.fmt(totalCost, 2)}) أكبر من أو تساوي إجمالي التذكرة الأصلية (${window.fmt(_adjOriginalBaseTotal, 2)}). لو قصدك ده يكون الإجمالي النهائي، استخدم خانة "الإجمالي النهائي المطلوب" فوق`, 'warning');
    }
  }

  try {
    const result = await apiRequest(`elos-db://repairs/${currentRepairId}/total_cost`, {
      method: 'PUT',
      body: JSON.stringify({ total_cost: totalCost, discount_type: discountType || null, discount_value: discountValue })
    });

    // ✅ تحديث القيمة المحفوظة
    totalCostInput.dataset.lastSaveKey = saveKey;

    // Update displays
    const paidTotalEl = document.getElementById('repairPaidTotal');
    const remainingEl = document.getElementById('repairRemaining');
    if (paidTotalEl) {
      paidTotalEl.textContent = `${window.fmt(result.total_paid || 0, 2)} ج.م`;
    }
    if (remainingEl) {
      const remaining = result.remaining || 0;
      remainingEl.textContent = `${window.fmt(remaining, 2)} ج.م`;
      if (remaining <= 0) {
        remainingEl.style.color = 'var(--success)';
      } else {
        remainingEl.style.color = 'var(--warning)';
      }
    }

    // ✅ تحديث التذكرة في الذاكرة وإعادة رسم الجدول فوراً (من غير reload/إعادة فتح)
    try {
      const tArr = (typeof tickets !== 'undefined' && tickets) ? tickets : [];
      const aArr = (typeof allTickets !== 'undefined' && allTickets) ? allTickets : [];
      [tArr.find(x => x.id === currentRepairId), aArr.find(x => x.id === currentRepairId)]
        .filter(Boolean)
        .forEach(t => {
          t.total_cost = totalCost;
          t.discount_type = discountType || null;
          t.discount_value = discountValue || 0;
          if (result && result.total_paid != null) t.total_paid = result.total_paid;
        });
      if (typeof renderTicketsTable === 'function') renderTicketsTable();
    } catch (e) { /* ignore */ }

    // Reload events to show the new note event
    await loadTicketEvents(currentRepairId);

    if (typeof showToast === 'function') {
      showToast('تم تحديث التكلفة', 'success');
    }
  } catch (error) {
    Logger.error('Failed to update total cost:', error);
    if (typeof showToast === 'function') {
      showToast(error.message || 'فشل في تحديث التكلفة', 'error');
    }
  }
}

// ✅ دالة تحديث التكلفة لما المستخدم يغير تكلفة الصيانة يدوياً
window.updateRepairTotalFromServiceFee = function() {
  updateRepairTotalCost(false);
}

// ✅ دالة تحديث الخصم
window.onRepairDiscountChange = function() {
  const discountType = document.getElementById('repairDiscountType')?.value;
  const wrapper = document.getElementById('repairDiscountValueWrapper');
  const unitEl = document.getElementById('repairDiscountUnit');

  if (discountType) {
    if (wrapper) wrapper.style.display = 'flex';
    if (unitEl) unitEl.textContent = discountType === 'percentage' ? '%' : 'ج.م';
  } else {
    if (wrapper) wrapper.style.display = 'none';
    // Clear discount value when type is removed
    const discountValueEl = document.getElementById('repairDiscountValue');
    if (discountValueEl) discountValueEl.value = '';
  }

  updateRepairTotalCost(false);
}

async function addRepairPayment() {
  // Policy check: exit early if locked
  if (currentTicket && isTicketFinanciallyClosed(currentTicket)) {
    showPolicyMessage('لا يمكن تعديل هذه التذكرة لأنها مُقفلة مالياً. استخدم: إنشاء تعديل.');
    return;
  }
  
  if (!currentRepairId) {
    if (typeof showToast === 'function') {
      showToast('لا توجد تذكرة مفتوحة', 'error');
    }
    return;
  }

  const amountInput = document.getElementById('repairPayAmount');
  const methodSelect = document.getElementById('repairPayMethod');
  const noteInput = document.getElementById('repairPayNote');
  const errorDiv = document.getElementById('repairPayError');
  const payButton = document.getElementById('btnRepairPay');

  if (!amountInput || !methodSelect) return;

  const amount = parseFloat(amountInput.value) || 0;
  const method = methodSelect.value;
  const isDeferred = method === 'deferred';
  const walletSelect = document.getElementById('repairWalletSelect');
  const walletId = (!isDeferred && walletSelect && walletSelect.value) ? parseInt(walletSelect.value) : null;
  const note = noteInput ? noteInput.value.trim() : '';

  // ✅ التحقق من أن العميل مسجل لو آجل
  if (isDeferred && !(currentTicket && currentTicket.client_id)) {
    if (errorDiv) {
      errorDiv.textContent = 'الدفع الآجل للعملاء المسجلين بس — ضيف العميل لقايمة العملاء من "معلومات العميل" فوق';
      errorDiv.style.display = 'block';
    }
    return;
  }

  // Validation
  if (amount <= 0) {
    if (errorDiv) {
      errorDiv.textContent = 'المبلغ يجب أن يكون أكبر من صفر';
      errorDiv.style.display = 'block';
    }
    amountInput.focus();
    return;
  }

  // Validate amount does not exceed remaining balance
  const remainingEl = document.getElementById('repairRemaining');
  if (remainingEl) {
    const remainingText = remainingEl.textContent.replace(/[^\d.]/g, '');
    const remaining = parseFloat(remainingText) || 0;
    if (remaining <= 0) {
      if (errorDiv) {
        errorDiv.textContent = 'التذكرة مسددة بالكامل - لا يوجد متبقي للتحصيل';
        errorDiv.style.display = 'block';
      }
      amountInput.focus();
      return;
    }
    if (amount > remaining + 0.01) {
      if (errorDiv) {
        errorDiv.textContent = `المبلغ (${amount.toFixed(elosDp())}) أكبر من المتبقي (${remaining.toFixed(elosDp())})`;
        errorDiv.style.display = 'block';
      }
      amountInput.focus();
      return;
    }
  }

  // Hide error
  if (errorDiv) {
    errorDiv.style.display = 'none';
  }

  // Disable button during request
  if (payButton) {
    payButton.disabled = true;
    const originalText = payButton.innerHTML;
    payButton.innerHTML = '<span>⏳</span> <span>جاري المعالجة...</span>';
  }

  try {
    const result = await apiRequest(`elos-db://repairs/${currentRepairId}/payments`, {
      method: 'POST',
      body: JSON.stringify({
        amount: amount,
        method: isDeferred ? 'deferred' : method,
        wallet_id: isDeferred ? null : walletId,
        wallet_type: isDeferred ? null : method,
        note: isDeferred ? (note || 'دفع آجل على حساب العميل') : (note || null),
        is_deferred: isDeferred
      })
    });

    // Clear form
    if (amountInput) amountInput.value = '';
    if (noteInput) noteInput.value = '';
    updateRepairPayAfterHint();
    if (methodSelect) methodSelect.value = 'cash';
    if (walletSelect) {
      walletSelect.innerHTML = '<option value="">جاري التحميل...</option>';
      document.getElementById('repairWalletSelectGroup').style.display = 'none';
    }

    // Update displays
    const paidTotalEl = document.getElementById('repairPaidTotal');
    const remainingEl = document.getElementById('repairRemaining');
    if (paidTotalEl) {
      paidTotalEl.textContent = `${window.fmt(result.total_paid || 0, 2)} ج.م`;
    }
    if (remainingEl) {
      const remaining = result.remaining || 0;
      remainingEl.textContent = `${window.fmt(remaining, 2)} ج.م`;
      if (remaining <= 0) {
        remainingEl.style.color = 'var(--success)';
      } else {
        remainingEl.style.color = 'var(--warning)';
      }
    }

    // Reload payments list and events
    await loadTicketPayments(currentRepairId);
    await loadTicketEvents(currentRepairId);

    // Update dashboard stats to reflect new payment
    await updateDashboardStats();

    if (typeof showToast === 'function') {
      showToast('تم تسجيل الدفع بنجاح', 'success');
    }

    // Play success sound if available
    if (typeof playSound === 'function') {
      playSound('success');
    }
  } catch (error) {
    Logger.error('Failed to add payment:', error);
    if (errorDiv) {
      errorDiv.textContent = error.message || 'فشل في تسجيل الدفع';
      errorDiv.style.display = 'block';
    }
    if (typeof showToast === 'function') {
      showToast(error.message || 'فشل في تسجيل الدفع', 'error');
    }
  } finally {
    // Re-enable button
    if (payButton) {
      payButton.disabled = false;
      payButton.innerHTML = '<span><i data-lucide="wallet" style="width:16px;height:16px;"></i></span> <span>تحصيل</span>';
      window.refreshLucideIcons?.();
    }
  }
}

// ═══════════════════════════════════════════════════════════════
// 💳 PAYMENT WALLETS MANAGEMENT
// ═══════════════════════════════════════════════════════════════
async function loadPaymentWallets() {
  try {
    // ✅ apiRequest بدل fetch الخام — بيضيف x-session-id (كان ناقص)
    paymentWallets = await apiRequest('elos-db://payment-wallets?active_only=true');
    return paymentWallets;
  } catch (error) {
    Logger.error('Failed to load payment wallets:', error);
    return [];
  }
}

// ✅ تحديث قائمة المحافظ للعربون في استلام الجهاز
async function updateIntakeDepositWalletsList() {
  const walletTypeSelect = document.getElementById('intakeDepositWallet');
  const walletSelectGroup = document.getElementById('intakeDepositWalletSelectGroup');
  const walletSelect = document.getElementById('intakeDepositWalletSelect');
  
  if (!walletTypeSelect || !walletSelectGroup || !walletSelect) return;
  
  const walletType = walletTypeSelect.value;
  
  // Load wallets if not already loaded
  if (paymentWallets.length === 0) {
    await loadPaymentWallets();
  }
  
  // Filter wallets by type
  const filteredWallets = paymentWallets.filter(w => w.type === walletType);
  
  if (filteredWallets.length === 0) {
    walletSelectGroup.style.display = 'none';
    walletSelect.innerHTML = '<option value="">لا توجد محافظ متاحة</option>';
    return;
  }
  
  // Show the select and populate options (only for mobile_wallet and bank)
  if (walletType === 'mobile_wallet' || walletType === 'bank') {
    walletSelectGroup.style.display = 'block';
    walletSelect.innerHTML = filteredWallets.map(w => {
      const isDefault = w.is_default ? ' (افتراضي)' : '';
      const displayName = w.name + isDefault;
      return `<option value="${w.id}" ${w.is_default ? 'selected' : ''}>${displayName}</option>`;
    }).join('');
  } else {
    walletSelectGroup.style.display = 'none';
  }
}
window.updateIntakeDepositWalletsList = updateIntakeDepositWalletsList;

// Update wallets list when payment method changes
async function updateRepairWalletsList() {
  const methodSelect = document.getElementById('repairPayMethod');
  const walletSelectGroup = document.getElementById('repairWalletSelectGroup');
  const walletSelect = document.getElementById('repairWalletSelect');

  if (!methodSelect || !walletSelectGroup || !walletSelect) return;

  const method = methodSelect.value;

  // ✅ لو آجل: إخفاء المحافظ
  if (method === 'deferred') {
    walletSelectGroup.style.display = 'none';
    return;
  }

  // Load wallets if not already loaded
  if (paymentWallets.length === 0) {
    await loadPaymentWallets();
  }

  // Filter wallets by type
  const filteredWallets = paymentWallets.filter(w => w.type === method);
  
  if (filteredWallets.length === 0) {
    // No wallets of this type, hide the select
    walletSelectGroup.style.display = 'none';
    walletSelect.innerHTML = '<option value="">لا توجد محافظ متاحة</option>';
    return;
  }
  
  // Show the select and populate options
  walletSelectGroup.style.display = 'block';
  walletSelect.innerHTML = filteredWallets.map(w => {
    const isDefault = w.is_default ? ' (افتراضي)' : '';
    const displayName = w.name + isDefault;
    return `<option value="${w.id}" ${w.is_default ? 'selected' : ''}>${displayName}</option>`;
  }).join('');
}

// Make function available globally
window.updateRepairWalletsList = updateRepairWalletsList;

// ═══════════════════════════════════════════════════════════════
// 🎯 EVENT HANDLERS
// ═══════════════════════════════════════════════════════════════
// ═══════════════════════════════════════════════════════════════
// 🔍 QUICK SEARCH INITIALIZATION
// ═══════════════════════════════════════════════════════════════
function initRepairsQuickSearch() {
  const input = document.getElementById('repairsQuickSearch');
  const clearBtn = document.getElementById('repairsQuickSearchClear');
  const helpBtn = document.getElementById('repairsShortcutsBtn');

  if (input) {
    input.addEventListener('input', () => {
      quickSearchTerm = input.value;
      applyRepairsQuickSearch(true);
    });
  }

  if (clearBtn) {
    clearBtn.addEventListener('click', () => {
      if (input) input.value = '';
      quickSearchTerm = '';
      applyRepairsQuickSearch(true);
      input?.focus();
    });
  }

  if (helpBtn) {
    helpBtn.addEventListener('click', openShortcutsModal);
  }
}

function scrollActiveRowIntoView() {
  const tbody = document.getElementById('ticketsBody');
  if (!tbody) return;
  const row = tbody.querySelector(`tr[data-index="${activeRowIndex}"]`);
  row?.scrollIntoView({block: 'nearest'});
}

// نقل التحديد بالأسهم — كان بيعمل renderTicketsTable() كاملة لكل ضغطة
// (50 صف يتبنوا من الأول في كل ضغطة سهم). دلوقتي بنبدّل الكلاس بس،
// وما نعيدش الرندر غير لو التحديد خرج بره الصفحة الحالية.
function moveActiveRow(delta) {
  if (!displayUnits.length) return;
  const next = Math.min(displayUnits.length - 1, Math.max(0, activeRowIndex + delta));
  if (next === activeRowIndex) return;

  const tbody = document.getElementById('ticketsBody');
  const targetRow = tbody?.querySelector(`tr[data-index="${next}"]`);

  if (targetRow) {
    tbody.querySelector('tr.row-active')?.classList.remove('row-active');
    targetRow.classList.add('row-active');
    activeRowIndex = next;
    targetRow.scrollIntoView({ block: 'nearest' });
    return;
  }

  // الصف مش في الصفحة المعروضة → ننقل الصفحة ونعيد الرندر
  activeRowIndex = next;
  repairsCurrentPage = Math.floor(next / REPAIRS_PAGE_SIZE) + 1;
  refreshCurrentView();
  scrollActiveRowIntoView();
}

function isTypingTarget(el) {
  if (!el) return false;
  const tag = el.tagName?.toLowerCase();
  return tag === 'input' || tag === 'textarea' || el.isContentEditable;
}

// Keyboard shortcuts handler
// ⌨️ Enter = تأكيد في مودالات الصيانة اللي بتاخد إدخال.
// بالاسم عمدًا — مودال تقفيل اليومية مستثنى (عملية خطيرة، تتأكد بالكليك بس)
// ومودالات العرض مالهاش تأكيد أصلًا.
const REPAIRS_ENTER_MODALS = [
  { id: 'repairReceiveClientModal', activeClass: 'active', confirmBtn: '#btnConfirmRepairReceive' },
  { id: 'adjustmentReasonModal', activeClass: 'active', confirmBtn: '#btnConfirmAdjustment' },
  { id: 'customConfirmOverlay', activeClass: 'show', confirmBtn: '#confirmOkBtn' }
];

function initRepairsEnterToConfirm() {
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
    // Enter جوه textarea = سطر جديد
    if (document.activeElement?.tagName === 'TEXTAREA') return;

    const open = REPAIRS_ENTER_MODALS.find(m =>
      document.getElementById(m.id)?.classList.contains(m.activeClass)
    );
    if (!open) return;

    const btn = document.querySelector(`#${open.id} ${open.confirmBtn}`);
    if (btn && !btn.disabled) {
      e.preventDefault();
      e.stopPropagation();
      btn.click();
    }
  });
}

// تحديث يدوي بإحساس واضح — بيفرّق عن التحديث التلقائي الصامت
let _repairsRefreshing = false;
async function refreshRepairsWithFeedback() {
  if (_repairsRefreshing) return;
  _repairsRefreshing = true;
  try {
    await loadTickets();
    showToast(`✅ اتحدّثت القايمة — ${filteredTickets.length} تذكرة`, 'success', 1800);
  } catch (err) {
    showToast(err.message || 'فشل التحديث', 'error');
  } finally {
    _repairsRefreshing = false;
  }
}
window.refreshRepairsWithFeedback = refreshRepairsWithFeedback;

function initRepairsKeyboardShortcuts() {
  initRepairsEnterToConfirm();

  document.addEventListener('keydown', (e) => {
    const input = document.getElementById('repairsQuickSearch');

    // Ctrl+K
    if ((e.ctrlKey || e.metaKey) && shortcutKey(e) === 'k') {
      e.preventDefault();
      input?.focus();
      input?.select();
      return;
    }

    // Ctrl+R refresh
    // ⚠️ الـpreventDefault بيمنع الريلود الأصلي، فالمستخدم كان بيدوس
    //    ومايشوفش أي حاجة (loadTickets بتحدّث في صمت، والداتا غالبًا
    //    زي ما هي بسبب التحديث التلقائي كل 30 ثانية) — فكان مقتنع إن
    //    الاختصار مش شغال في الصيانة بس.
    if ((e.ctrlKey || e.metaKey) && shortcutKey(e) === 'r') {
      e.preventDefault();
      refreshRepairsWithFeedback();
      return;
    }

    // Ctrl+N new intake
    if ((e.ctrlKey || e.metaKey) && shortcutKey(e) === 'n') {
      e.preventDefault();
      openIntakeModal();
      return;
    }

    // Help
    if (!e.ctrlKey && !e.metaKey && e.key === '?') {
      if (!isTypingTarget(document.activeElement)) {
        e.preventDefault();
        openShortcutsModal();
      }
      return;
    }

    // Esc behavior: if search focused and no modal open -> clear only
    const activeModal = document.querySelector('.repairs-modal.active, #shortcutsModal.active');
    if (e.key === 'Escape' && document.activeElement === input && !activeModal) {
      e.preventDefault();
      input.value = '';
      quickSearchTerm = '';
      applyRepairsQuickSearch(true);
      input.blur();
      return;
    }

    // Row navigation (only when not typing and no modal open)
    if (!isTypingTarget(document.activeElement)) {
      const activeModal = document.querySelector('.repairs-modal.active, #shortcutsModal.active');
      if (activeModal) return; // Don't navigate when modal is open

      // 📊 الكانبان له تنقله الخاص — لازم قبل معالج الجدول اللي تحت
      //    لأنه مربوط بـdisplayUnits و moveActiveRow (صفوف جدول)
      if (currentViewMode === 'kanban' && handleKanbanKeydown(e)) return;

      if (e.key === 'ArrowDown') {
        if (displayUnits.length) {
          e.preventDefault();
          if (activeRowIndex < 0) { activeRowIndex = -1; }
          moveActiveRow(1);
        }
        return;
      }
      if (e.key === 'ArrowUp') {
        if (displayUnits.length) {
          e.preventDefault();
          moveActiveRow(-1);
        }
        return;
      }
      if (e.key === 'Enter') {
        const unit = displayUnits[activeRowIndex];
        if (unit) {
          e.preventDefault();
          // مجموعة → تفتح/تتقفل، تذكرة مفردة → تفتح التفاصيل
          if (unit.type === 'group') toggleRepairGroupRow(unit.group_no);
          else openDetailsModal(unit.ticket.id);
        }
        return;
      }
    }
  });
}

// Shortcuts modal functions
function openShortcutsModal() {
  const modal = document.getElementById('shortcutsModal');
  if (modal) modal.classList.add('active');
}

function closeShortcutsModal() {
  const modal = document.getElementById('shortcutsModal');
  if (modal) modal.classList.remove('active');
}

window.openShortcutsModal = openShortcutsModal;
window.closeShortcutsModal = closeShortcutsModal;

// Wire shortcuts modal close button
function initShortcutsModal() {
  const closeBtn = document.getElementById('shortcutsModalClose');
  if (closeBtn) {
    closeBtn.addEventListener('click', closeShortcutsModal);
  }
  // Also close on backdrop click
  const modal = document.getElementById('shortcutsModal');
  if (modal) {
    modal.addEventListener('click', (e) => {
      if (e.target === modal) {
        closeShortcutsModal();
      }
    });
  }
}

function initEventHandlers() {
  // New Ticket Button
  const btnNewTicket = document.getElementById('btnNewTicket');
  if (btnNewTicket) {
    btnNewTicket.addEventListener('click', openIntakeModal);
  }

  // Intake Modal - Close buttons
  const intakeModalClose = document.getElementById('intakeModalClose');
  const btnCancelIntake = document.getElementById('btnCancelIntake');

  if (intakeModalClose) intakeModalClose.addEventListener('click', closeIntakeModal);
  if (btnCancelIntake) btnCancelIntake.addEventListener('click', closeIntakeModal);

  // Intake Modal - Form submit
  const intakeForm = document.getElementById('intakeForm');
  if (intakeForm) {
    intakeForm.addEventListener('submit', submitIntakeForm);
  }

  // Add accessory button
  const btnAddAccessory = document.getElementById('btnAddAccessory');
  if (btnAddAccessory) {
    btnAddAccessory.addEventListener('click', addAccessory);
  }

  // Add accessory on Enter key
  const accessoryInput = document.getElementById('accessoryInput');
  if (accessoryInput) {
    accessoryInput.addEventListener('keypress', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        addAccessory();
      }
    });
  }

  // Toggle passcode visibility
  const togglePasscodeBtn = document.getElementById('togglePasscode');
  if (togglePasscodeBtn) {
    togglePasscodeBtn.addEventListener('click', togglePasscodeVisibility);
  }

  // Details Modal - Close buttons
  const detailsModalClose = document.getElementById('detailsModalClose');
  const btnCloseDetails = document.getElementById('btnCloseDetails');

  if (detailsModalClose) detailsModalClose.addEventListener('click', closeDetailsModal);
  if (btnCloseDetails) btnCloseDetails.addEventListener('click', closeDetailsModal);

  // Details Modal - Technician edit / save / cancel
  const btnEditTech = document.getElementById('btnEditTechnician');
  const btnSaveTech = document.getElementById('btnSaveTechnician');
  const btnCancelTech = document.getElementById('btnCancelTechnician');
  const detailTechnicianDisplay = document.getElementById('detailTechnicianDisplay');
  const detailTechnicianSelect = document.getElementById('detailTechnicianSelect');

  if (btnEditTech) {
    btnEditTech.addEventListener('click', () => {
      if (detailTechnicianDisplay) detailTechnicianDisplay.style.display = 'none';
      if (detailTechnicianSelect) {
        detailTechnicianSelect.style.display = 'block';
        detailTechnicianSelect.value = (detailTechnicianDisplay && detailTechnicianDisplay.textContent !== '-') ? detailTechnicianDisplay.textContent : '';
      }
      btnEditTech.style.display = 'none';
      if (btnSaveTech) btnSaveTech.style.display = 'inline-flex';
      if (btnCancelTech) btnCancelTech.style.display = 'inline-flex';
    });
  }
  if (btnCancelTech) {
    btnCancelTech.addEventListener('click', () => {
      if (detailTechnicianDisplay) detailTechnicianDisplay.style.display = '';
      if (detailTechnicianSelect) detailTechnicianSelect.style.display = 'none';
      if (btnEditTech) btnEditTech.style.display = 'inline-flex';
      if (btnSaveTech) btnSaveTech.style.display = 'none';
      btnCancelTech.style.display = 'none';
      if (detailTechnicianSelect) detailTechnicianSelect.value = (detailTechnicianDisplay && detailTechnicianDisplay.textContent !== '-') ? detailTechnicianDisplay.textContent : '';
    });
  }
  if (btnSaveTech) {
    btnSaveTech.addEventListener('click', async () => {
      if (currentRepairId == null) return;
      const newName = detailTechnicianSelect ? (detailTechnicianSelect.value || '').trim() : '';
      try {
        await apiRequest(`elos-db://repairs/${currentRepairId}`, {
          method: 'PUT',
          body: JSON.stringify({ assigned_tech_name: newName || null })
        });
        if (detailTechnicianDisplay) {
          detailTechnicianDisplay.textContent = newName || '-';
          detailTechnicianDisplay.style.display = '';
        }
        if (detailTechnicianSelect) detailTechnicianSelect.style.display = 'none';
        if (btnEditTech) btnEditTech.style.display = 'inline-flex';
        btnSaveTech.style.display = 'none';
        if (btnCancelTech) btnCancelTech.style.display = 'none';
        if (currentTicket) currentTicket.assigned_tech_name = newName || null;
        if (typeof showToast === 'function') showToast('تم تحديث اسم الفني', 'success');
      } catch (e) {
        Logger.error('Failed to update technician:', e);
        if (typeof showToast === 'function') showToast(e.message || 'فشل في تحديث الفني', 'error');
      }
    });
  }

  // ═══ تعديل معلومات العميل ═══
  setupEditSection({
    editBtn: 'btnEditCustomerInfo',
    saveBtn: 'btnSaveCustomerInfo',
    cancelBtn: 'btnCancelCustomerInfo',
    actionsContainer: 'customerEditActions',
    fields: [
      { display: 'detailCustomerName', input: 'editCustomerName', key: 'customer_name' },
      { display: 'detailCustomerPhone', input: 'editCustomerPhone', key: 'customer_phone' }
    ]
  });

  document.getElementById('btnLinkClient')?.addEventListener('click', showLinkClientModal);

  // ═══ تعديل معلومات الجهاز ═══
  setupEditSection({
    editBtn: 'btnEditDeviceInfo',
    saveBtn: 'btnSaveDeviceInfo',
    cancelBtn: 'btnCancelDeviceInfo',
    actionsContainer: 'deviceEditActions',
    fields: [
      { display: 'detailDeviceCategory', input: 'editDeviceCategory', key: 'device_category', isSelect: true, displayMap: typeof DEVICE_CATEGORIES !== 'undefined' ? DEVICE_CATEGORIES : null },
      { display: 'detailDeviceBrandModel', input: 'editDeviceBrand', key: 'device_brand', compound: true, compoundInput2: 'editDeviceModel', compoundKey2: 'device_model' },
      { display: 'detailImei', input: 'editImei', key: 'imei_or_serial' },
      { display: 'detailDevicePasscode', input: 'editDevicePasscode', key: 'device_passcode' }
    ]
  });

  // ═══ تعديل ملاحظات الاستلام ═══
  setupEditSection({
    editBtn: 'btnEditNotes',
    saveBtn: 'btnSaveNotes',
    cancelBtn: 'btnCancelNotes',
    actionsContainer: 'notesEditActions',
    fields: [
      { display: 'detailNotes', input: 'editRepairNotes', key: 'notes' }
    ]
  });

  // ═══ تعديل المشكلة ═══
  setupEditSection({
    editBtn: 'btnEditIssue',
    saveBtn: 'btnSaveIssue',
    cancelBtn: 'btnCancelIssue',
    actionsContainer: 'issueEditActions',
    fields: [
      { display: 'detailIssue', input: 'editIssueDescription', key: 'issue_description' }
    ]
  });

  // Details Modal - Update status button
  const btnChangeStatus = document.getElementById('btnChangeStatus');
  if (btnChangeStatus) {
    btnChangeStatus.addEventListener('click', changeRepairStatus);
  }

  // Payment button
  const btnRepairPay = document.getElementById('btnRepairPay');
  if (btnRepairPay) {
    btnRepairPay.addEventListener('click', addRepairPayment);
  }

  // ⌨️ Enter = تحصيل — مقصور على خانتَي المبلغ والملاحظة. مودال التذكرة
  //    فيه إجراءات كتير فـEnter عام عليه هيبقى ملغوم.
  ['repairPayAmount', 'repairPayNote'].forEach(id => {
    document.getElementById(id)?.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter') return;
      e.preventDefault();
      const btn = document.getElementById('btnRepairPay');
      if (btn && !btn.disabled) btn.click();
    });
  });

  // Repair Parts - Reserve button
  const btnReservePart = document.getElementById('btnReservePart');
  if (btnReservePart) {
    btnReservePart.addEventListener('click', reservePart);
  }

  // Repair Parts - Add new part button
  const btnAddNewPart = document.getElementById('btnAddNewPart');
  if (btnAddNewPart) {
    btnAddNewPart.addEventListener('click', showAddPartModal);
  }

  // Repair Parts - Enter key on quantity input
  const repairPartQty = document.getElementById('repairPartQty');
  if (repairPartQty) {
    repairPartQty.addEventListener('keypress', (e) => {
      if (e.key === 'Enter') {
        reservePart();
      }
    });
  }

  // (هاندلر Enter القديم على repairPayAmount اتشال — اتوحّد مع خانة
  //  الملاحظة فوق. القديم كان بينده addRepairPayment مباشرة من غير ما
  //  يبص على حالة الزرار، فتذكرة مقفولة كانت لسه بتحاول تسجّل دفعة.)

  // Close modals on backdrop click
  const modals = document.querySelectorAll('.repairs-modal');
  modals.forEach(modal => {
    modal.addEventListener('click', (e) => {
      if (e.target === modal) {
        modal.classList.remove('active');
      }
    });
  });

  // ✅ FIX: Escape handler تكراري محذوف - بيتم التعامل معاه من الـ handler الموحد (سطر 3368)

  // ═══ Adjustments Filter ═══
  const adjustmentsFilter = document.getElementById('adjustmentsFilter');
  if (adjustmentsFilter) {
    // Load saved filter
    const savedFilter = localStorage.getItem('repairsAdjustmentsFilter') || 'original';
    adjustmentsFilter.value = savedFilter;
    
    adjustmentsFilter.addEventListener('change', (e) => {
      localStorage.setItem('repairsAdjustmentsFilter', e.target.value);
      loadTickets();
    });
  }

  const statusFilterEl = document.getElementById('statusFilter');
  if (statusFilterEl) {
    statusFilterEl.addEventListener('change', () => {
      statusFilter = (statusFilterEl.value || '').trim();
      applyRepairsQuickSearch(true);
    });
  }

  const technicianFilterEl = document.getElementById('technicianFilter');
  if (technicianFilterEl) {
    technicianFilterEl.addEventListener('change', () => {
      technicianFilter = (technicianFilterEl.value || '').trim();
      applyRepairsQuickSearch(true);
    });
  }

  // ═══ Day Closing Button ═══
  const btnClosingDay = document.getElementById('btnClosingDay');
  if (btnClosingDay) {
    btnClosingDay.addEventListener('click', openDayClosingModal);
  }

  // Day Closing Modal handlers
  const closeDayClosingModal = document.getElementById('closeDayClosingModal');
  const btnCancelClosing = document.getElementById('btnCancelClosing');
  const btnConfirmClosing = document.getElementById('btnConfirmClosing');
  const btnPrintClosingReport = document.getElementById('btnPrintClosingReport');
  // (#closingDate و #btnLoadClosingPreview اتشالوا — مش موجودين في الصفحة.
  //  فترة التقفيل بيحددها السيرفر من آخر تقفيلة، مفيش اختيار تاريخ.)
  if (closeDayClosingModal) closeDayClosingModal.addEventListener('click', closeDayClosingModalFn);
  if (btnCancelClosing) btnCancelClosing.addEventListener('click', closeDayClosingModalFn);
  if (btnConfirmClosing) btnConfirmClosing.addEventListener('click', confirmDayClosing);
  if (btnPrintClosingReport) btnPrintClosingReport.addEventListener('click', printClosingReport);

  // ═══ Shift Details Button + Modal ═══
  // تقرير الصيانة (اتصلحت / ما اتصلحتش في يوم)
  const btnRepairDayReport = document.getElementById('btnRepairDayReport');
  if (btnRepairDayReport) btnRepairDayReport.addEventListener('click', openRepairDayReportModal);
  const rrModal = document.getElementById('repairDayReportModal');
  if (rrModal) {
    const on = (id, fn) => { const el = document.getElementById(id); if (el) el.addEventListener('click', fn); };
    on('closeRepairDayReport', closeRepairDayReportModal);
    on('btnCloseRepairDayReport', closeRepairDayReportModal);
    on('btnRefreshRepairDayReport', loadRepairDayReport);
    on('btnPrintRepairDayReport', printRepairDayReport);
    on('rrPrevDay', () => rrSetDay(rrShiftDay(-1)));
    on('rrNextDay', () => rrSetDay(rrShiftDay(1)));
    on('rrToday', () => rrSetDay(rrToday()));
    const rrInput = document.getElementById('rrDayInput');
    if (rrInput) rrInput.addEventListener('change', () => rrSetDay(rrInput.value));
    rrModal.addEventListener('click', (e) => { if (e.target === rrModal) closeRepairDayReportModal(); });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && rrModal.classList.contains('show')) closeRepairDayReportModal();
    });
  }

  const btnShiftDetails = document.getElementById('btnShiftDetails');
  if (btnShiftDetails) btnShiftDetails.addEventListener('click', openShiftDetailsModal);

  const closeShiftDetailsBtn = document.getElementById('closeShiftDetailsModal');
  const btnCloseShiftDetails = document.getElementById('btnCloseShiftDetails');
  const btnRefreshShiftDetails = document.getElementById('btnRefreshShiftDetails');
  const btnPrintShiftDetails = document.getElementById('btnPrintShiftDetails');
  if (closeShiftDetailsBtn) closeShiftDetailsBtn.addEventListener('click', closeShiftDetailsModalFn);
  if (btnCloseShiftDetails) btnCloseShiftDetails.addEventListener('click', closeShiftDetailsModalFn);
  if (btnRefreshShiftDetails) btnRefreshShiftDetails.addEventListener('click', loadShiftDetails);
  if (btnPrintShiftDetails) btnPrintShiftDetails.addEventListener('click', printShiftDetailsReport);

  // قفل بالضغط برّه المودال أو بـ Escape
  const shiftDetailsModal = document.getElementById('shiftDetailsModal');
  if (shiftDetailsModal) {
    shiftDetailsModal.addEventListener('click', (e) => {
      if (e.target === shiftDetailsModal) closeShiftDetailsModalFn();
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && shiftDetailsModal.classList.contains('show')) closeShiftDetailsModalFn();
    });
  }

  // شيبس الشفت في شريط المؤشرات بتفتح نفس المودال (الرقم اللي قدامك = جاي منين)
  document.querySelectorAll('.kpi-chip--collections, .kpi-chip--revenue, .kpi-chip--parts, .kpi-chip--profit')
    .forEach(chip => {
      chip.style.cursor = 'pointer';
      chip.title = 'اضغط لتفاصيل الشفت';
      chip.addEventListener('click', openShiftDetailsModal);
    });

  // ═══ Operations Panel Buttons ═══
  const btnPrintIntake = document.getElementById('btnPrintIntake');
  const btnPrintLabel = document.getElementById('btnPrintLabel');
  const btnPrintInvoiceOps = document.getElementById('btnPrintInvoiceOps');
  const btnCopyTicketNo = document.getElementById('btnCopyTicketNo');
  const btnCopyPhone = document.getElementById('btnCopyPhone');
  const btnGenerateInvoice = document.getElementById('btnGenerateInvoice');

  if (btnPrintIntake) btnPrintIntake.addEventListener('click', printIntakeReceipt);
  // ⚠️ لازم arrow function: الربط المباشر بيبعت الـ MouseEvent كـ providedTicket
  //    فيتعامل معاه كتذكرة جاهزة ويطلع ملصق فاضي بدل ما يجيب التذكرة المفتوحة.
  if (btnPrintLabel) btnPrintLabel.addEventListener('click', () => printDeviceLabel());
  // نفس زر الباركود اللي في تاب التذكرة — بس من قايمة الطباعة على طول
  const btnPrintTicketBarcode = document.getElementById('btnPrintTicketBarcode');
  if (btnPrintTicketBarcode) btnPrintTicketBarcode.addEventListener('click', () => printTicketBarcode());
  if (btnPrintInvoiceOps) btnPrintInvoiceOps.addEventListener('click', printRepairInvoice);
  const btnInvoicePdf = document.getElementById('btnInvoicePdf');
  if (btnInvoicePdf) btnInvoicePdf.addEventListener('click', showRepairInvoicePdfOptions);
  if (btnCopyTicketNo) btnCopyTicketNo.addEventListener('click', copyTicketNumber);
  if (btnCopyPhone) btnCopyPhone.addEventListener('click', copyCustomerPhone);
  if (btnGenerateInvoice) btnGenerateInvoice.addEventListener('click', generateRepairInvoice);

  // (هاندلر Enter على #repairTotalCost اتشال — العنصر بقى input مخفي)

  // ═══ Adjustment Creation (Phase 3 & 4) ═══
  const btnCreateAdjustment = document.getElementById('btnCreateAdjustment');
  if (btnCreateAdjustment) {
    btnCreateAdjustment.addEventListener('click', openAdjustmentReasonModal);
  }

  const adjustmentReasonModalClose = document.getElementById('adjustmentReasonModalClose');
  const btnCancelAdjustment = document.getElementById('btnCancelAdjustment');
  const btnConfirmAdjustment = document.getElementById('btnConfirmAdjustment');

  if (adjustmentReasonModalClose) adjustmentReasonModalClose.addEventListener('click', closeAdjustmentReasonModal);
  if (btnCancelAdjustment) btnCancelAdjustment.addEventListener('click', closeAdjustmentReasonModal);

  if (btnConfirmAdjustment) {
    btnConfirmAdjustment.addEventListener('click', createAdjustmentTicket);
    Logger.log('[Repairs] btnConfirmAdjustment bound successfully');
  } else {
    Logger.warn('[Repairs] btnConfirmAdjustment not found - DOM not ready?');
    // Fallback: retry binding once after next paint
    requestAnimationFrame(() => {
      const retryBtn = document.getElementById('btnConfirmAdjustment');
      if (retryBtn) {
        retryBtn.addEventListener('click', createAdjustmentTicket);
        Logger.log('[Repairs] btnConfirmAdjustment bound on retry');
      } else {
        Logger.warn('[Repairs] btnConfirmAdjustment still not found after retry');
      }
    });
  }

  // ═══ Keyboard Shortcuts ═══
  document.addEventListener('keydown', (e) => {
    // Ctrl+F: Focus search box
    // ⚠️ كان بيدور على #searchInput (مش موجود في الصفحة) → بيلغي بحث المتصفح
    //    ومفيش بديل. خانة البحث الفعلية هي #repairsQuickSearch (زي Ctrl+K).
    if ((e.ctrlKey || e.metaKey) && shortcutKey(e) === 'f') {
      e.preventDefault();
      const searchInput = document.getElementById('repairsQuickSearch');
      if (searchInput) { searchInput.focus(); searchInput.select(); }
    }

    // ✅ FIX: Escape بيقفل المودال الأعلى بس - مع إصلاح أسماء الـ classes
    if (e.key === 'Escape') {
      // ترتيب حسب الأولوية (z-index الأعلى أولاً)
      const dayClosingModal = document.getElementById('dayClosingModal');
      if (dayClosingModal && dayClosingModal.classList.contains('show')) {
        closeDayClosingModalFn();
        return;
      }
      // printPromptModal (ممكن يكون مفتوح)
      const printModal = document.getElementById('printPromptModal');
      if (printModal && printModal.classList.contains('show')) {
        closePrintPromptModal();
        return;
      }
      // باقي المودالات بتستخدم .active مش .show
      const adjustmentReasonModal = document.getElementById('adjustmentReasonModal');
      if (adjustmentReasonModal && adjustmentReasonModal.classList.contains('active')) {
        closeAdjustmentReasonModal();
        return;
      }
      const detailsModal = document.getElementById('detailsModal');
      if (detailsModal && detailsModal.classList.contains('active')) {
        closeDetailsModal();
        return;
      }
      const intakeModal = document.getElementById('intakeModal');
      if (intakeModal && intakeModal.classList.contains('active')) {
        closeIntakeModal();
        return;
      }
      const shortcutsModal = document.getElementById('shortcutsModal');
      if (shortcutsModal && shortcutsModal.classList.contains('active')) {
        closeShortcutsModal();
        return;
      }
    }
  });

  Logger.log('✅ Event handlers initialized');
}

// ═══════════════════════════════════════════════════════════════
// 💰 RECEIVE CLIENT PAYMENT - استلام دفعة من عميل
// ═══════════════════════════════════════════════════════════════

let _repairReceiveRows = [];      // تذاكر العميل المختار (المفتوحة)
let _repairReceiveChecked = new Set(); // ids المعلّمة
let _repairReceiveAmounts = {};   // { id: مبلغ } لكل تذكرة
// الإجمالي مكتوب بإيد الكاشير (أو مبلغ سريع)؟ ولا متجمّع من العلامات؟
// الفرق مهم في التعليم: الإجمالي المكتوب يتوزّع من جديد، أما المتجمّع فالعلامة
// بتجيب متبقي التذكرة نفسها. (ورقة الموظفين 2026-11-03: علّم #12 → 500، شيلها
// وعلّم #20 → كان بيجيب 500 تاني بدل 1000 لأن الـ500 اتعاملت كإجمالي مكتوب)
let _rpTotalTyped = false;
// العملاء اللي عليهم مديونية صيانة — محسوبين من التذاكر نفسها (مش fetch لكل تذكرة)
let _repairDebtors = [];
let _rpAcSugg = [];
let _rpAcIdx = -1;
let _rpAcTimer = null;
let _rpAcInitialized = false;

// بيبني قايمة المدينين من مصفوفة تذاكر باستخدام computeTicketRemaining
// (نفس معادلة الباك اند اللي بيستخدمها عمود «المتبقي» في الجدول)
function buildRepairDebtors(allTickets) {
  const byClient = new Map();
  (allTickets || []).forEach(t => {
    if (!t.client_id) return;
    if (t.status === 'cancelled' || t.status === 'refunded') return;
    const remaining = computeTicketRemaining(t);
    if (remaining <= 0.005) return;

    const key = String(t.client_id);
    if (!byClient.has(key)) {
      byClient.set(key, {
        id: t.client_id,
        name: t.customer_name || 'بدون اسم',
        phone: t.customer_phone || '',
        totalRemaining: 0,
        tickets: []
      });
    }
    const entry = byClient.get(key);
    entry.totalRemaining += remaining;
    entry.tickets.push({
      id: t.id,
      created_at: t.created_at || '',
      ticket_no: t.ticket_no,
      device: t.device_model || t.device_name || '-',
      final_total: computeTicketCost(t),
      total_paid: Number(t.total_paid || 0),
      remaining
    });
  });
  // الأكبر مديونية الأول — هو اللي غالبًا بتتعمل عشانه العملية
  return [...byClient.values()].sort((a, b) => b.totalRemaining - a.totalRemaining);
}

window.openRepairReceiveClientModal = async function() {
  const modal = document.getElementById('repairReceiveClientModal');
  if (!modal) return;

  // Reset everything
  _repairReceiveRows = []; _repairReceiveChecked = new Set(); _repairReceiveAmounts = {}; _rpTotalTyped = false;
  document.getElementById('repairReceiveClientSearch').value = '';
  document.getElementById('repairReceiveClientId').value = '';
  document.getElementById('repairReceiveAmount').value = '';
  document.getElementById('repairReceiveMethod').value = 'cash';
  document.getElementById('repairReceiveNotes').value = '';
  document.getElementById('repairReceiveWalletGroup').style.display = 'none';
  document.getElementById('repairClientBalanceBox').style.display = 'none';
  document.getElementById('repairClientTicketsSection').style.display = 'none';
  document.getElementById('repairReceiveAmountSection').style.display = 'none';
  document.getElementById('repairReceivePaymentSection').style.display = 'none';
  document.getElementById('repairReceiveAfterHint').textContent = '';
  const sugg = document.getElementById('repairReceiveClientSuggestions');
  if (sugg) sugg.style.display = 'none';

  const hint = document.getElementById('repairReceiveClientHint');
  if (hint) hint.textContent = 'جاري حساب المديونيات...';

  modal.classList.add('active');

  // مصدر التذاكر: المحمّلة في الصفحة لو الفلتر «الكل»، وإلا تحميل واحد كامل
  // (فلتر «الأصل فقط»/«التعديلات فقط» بيخلي tickets[] ناقصة)
  try {
    const filterType = localStorage.getItem('repairsAdjustmentsFilter') || 'original';
    let source = tickets;
    if (filterType !== 'all') {
      source = await apiRequest(`elos-db://repairs?type=all&_t=${Date.now()}`) || [];
    }
    _repairDebtors = buildRepairDebtors(source);
  } catch (e) {
    Logger.error('Failed to build repair debtors:', e);
    _repairDebtors = buildRepairDebtors(tickets);
  }

  if (hint) {
    hint.textContent = _repairDebtors.length > 0
      ? `${_repairDebtors.length} عميل عليهم مديونية صيانة — اكتب حرف وهيظهروا`
      : 'مفيش عملاء عليهم مديونية صيانة حاليًا';
  }

  initRepairReceiveAutocomplete();
  setTimeout(() => document.getElementById('repairReceiveClientSearch')?.focus(), 120);
};

// ═══ أوتوكومبليت عميل الدفعة — من المدينين المحسوبين محليًا (صفر fetch) ═══
function initRepairReceiveAutocomplete() {
  if (_rpAcInitialized) return;
  const input = document.getElementById('repairReceiveClientSearch');
  const box = document.getElementById('repairReceiveClientSuggestions');
  if (!input || !box) return;
  _rpAcInitialized = true;

  const hide = () => { box.style.display = 'none'; _rpAcIdx = -1; };

  const highlight = () => {
    box.querySelectorAll('.client-suggestion-item').forEach((el, i) => {
      el.classList.toggle('active', i === _rpAcIdx);
      if (i === _rpAcIdx) el.scrollIntoView({ block: 'nearest' });
    });
  };

  const render = () => {
    box.innerHTML = '';
    _rpAcSugg.forEach((c, i) => {
      const item = document.createElement('div');
      item.className = 'client-suggestion-item';
      item.dataset.index = i;

      const nm = document.createElement('span');
      nm.className = 'client-name';
      nm.textContent = c.name;

      const ph = document.createElement('span');
      ph.className = 'client-phone';
      ph.textContent = c.phone || '';

      const debt = document.createElement('span');
      debt.className = 'client-debt';
      debt.textContent = `عليه ${window.fmt(c.totalRemaining)}`;

      item.append(nm, ph, debt);
      item.addEventListener('click', () => pickRepairReceiveClient(c));
      box.appendChild(item);
    });
    box.style.display = 'block';
  };

  input.addEventListener('input', () => {
    // تعديل النص بعد الاختيار = فك الربط
    if (document.getElementById('repairReceiveClientId').value) {
      resetRepairReceiveSelection();
    }
    const q = normalizeSearch(input.value.trim());
    clearTimeout(_rpAcTimer);
    if (!q) { hide(); return; }

    _rpAcTimer = setTimeout(() => {
      _rpAcSugg = _repairDebtors.filter(c =>
        normalizeSearch(c.name).includes(q) || String(c.phone || '').includes(q)
      ).slice(0, 8);
      _rpAcIdx = -1;
      if (_rpAcSugg.length) render(); else hide();
    }, 180);
  });

  input.addEventListener('keydown', (e) => {
    const open = box.style.display !== 'none' && _rpAcSugg.length > 0;
    if (!open) return;
    if (e.key === 'ArrowDown') { e.preventDefault(); _rpAcIdx = Math.min(_rpAcIdx + 1, _rpAcSugg.length - 1); highlight(); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); _rpAcIdx = Math.max(_rpAcIdx - 1, 0); highlight(); }
    else if (e.key === 'Enter') {
      // Enter هنا بيختار العميل بس — مش بيأكد الاستلام
      e.preventDefault(); e.stopPropagation();
      if (_rpAcIdx >= 0) pickRepairReceiveClient(_rpAcSugg[_rpAcIdx]);
      else if (_rpAcSugg.length === 1) pickRepairReceiveClient(_rpAcSugg[0]);
    }
    else if (e.key === 'Escape') { e.stopPropagation(); hide(); }
  });

  document.addEventListener('click', (e) => {
    if (!e.target.closest('#repairReceiveClientSearch') && !e.target.closest('#repairReceiveClientSuggestions')) {
      const b = document.getElementById('repairReceiveClientSuggestions');
      if (b) b.style.display = 'none';
    }
  });
}

function resetRepairReceiveSelection() {
  document.getElementById('repairReceiveClientId').value = '';
  _repairReceiveRows = []; _repairReceiveChecked = new Set(); _repairReceiveAmounts = {}; _rpTotalTyped = false;
  document.getElementById('repairClientBalanceBox').style.display = 'none';
  document.getElementById('repairClientTicketsSection').style.display = 'none';
  document.getElementById('repairReceiveAmountSection').style.display = 'none';
  document.getElementById('repairReceivePaymentSection').style.display = 'none';
  document.getElementById('repairReceiveAfterHint').textContent = '';
}

// اختيار عميل → عرض مديونيته وكل تذاكره المفتوحة (علامة + مبلغ لكل تذكرة)
// من الداتا المحسوبة — من غير أي fetch. المبلغ الإجمالي بيتوزّع الأقدم الأول
// (ElosRepairSplit في js/repair-receive-split.js) والكاشير يعدّل كل تذكرة بإيده.
function pickRepairReceiveClient(client) {
  document.getElementById('repairReceiveClientId').value = client.id;
  document.getElementById('repairReceiveClientSearch').value =
    `${client.name}${client.phone ? ' (' + client.phone + ')' : ''}`;
  document.getElementById('repairReceiveClientSuggestions').style.display = 'none';
  _rpAcIdx = -1;
  _repairReceiveRows = client.tickets.slice();
  // مفيش تذكرة معلّمة في الأول: الكاشير يعلّم اللي هيستلم عليها (فتيجي بمتبقيها)،
  // أو يكتب إجمالي فيتعلّم الكل ويتوزّع الأقدم الأول
  _repairReceiveChecked = new Set();
  _repairReceiveAmounts = {};
  _rpTotalTyped = false;

  const balanceBox = document.getElementById('repairClientBalanceBox');
  const balanceValue = document.getElementById('repairClientBalanceValue');
  balanceBox.style.display = 'block';
  balanceValue.textContent = `${window.fmt(client.totalRemaining)} ج.م`;

  document.getElementById('repairClientTicketsSection').style.display = 'block';
  document.getElementById('repairReceiveAmountSection').style.display = 'block';
  document.getElementById('repairReceivePaymentSection').style.display = 'block';
  document.getElementById('repairReceiveAmount').value = '';
  renderRepairReceiveRows();
  updateRepairReceiveSummary();
  setTimeout(() => document.getElementById('repairReceiveAmount')?.focus(), 50);
}

function _rpDp() { return (typeof window.elosDp === 'function' ? window.elosDp() : 2); }

function renderRepairReceiveRows() {
  const list = document.getElementById('repairClientTicketsList');
  if (!list) return;
  const rows = window.ElosRepairSplit.sortOldestFirst(_repairReceiveRows);
  list.innerHTML = rows.map(t => {
    const id = String(t.id);
    const on = _repairReceiveChecked.has(id);
    return `
    <div class="receive-ticket-item ${on ? 'selected' : ''}" data-ticket-id="${id}">
      <label style="display:flex;align-items:center;gap:8px;flex:1;cursor:pointer;margin:0;">
        <input type="checkbox" ${on ? 'checked' : ''} onchange="onRepairReceiveToggle('${id}', this.checked)">
        <div style="flex:1;">
          <div style="font-weight:600;font-size:13px;color:var(--text-primary);">
            #${window.escapeHtml(String(t.ticket_no))} - ${window.escapeHtml(t.device)}
          </div>
          <div style="font-size:11px;color:var(--text-secondary);margin-top:2px;">
            الإجمالي: ${window.fmt(t.final_total)} | مدفوع: ${window.fmt(t.total_paid)} | متبقي: <span style="color:var(--danger);font-weight:700;">${window.fmt(t.remaining)}</span>
          </div>
        </div>
      </label>
      <input type="number" class="form-control" id="rpRowAmt_${id}" min="0" max="${t.remaining}" step="any"
             placeholder="0.00" style="width:96px;font-weight:600;" ${on ? '' : 'disabled'}
             value="${_repairReceiveAmounts[id] ? _repairReceiveAmounts[id] : ''}"
             oninput="onRepairReceiveRowInput('${id}', this.value)">
    </div>`;
  }).join('');
}

function _rpCheckedRows() {
  return _repairReceiveRows.filter(t => _repairReceiveChecked.has(String(t.id)));
}

// سطر الملخص + تلوين الصفوف اللي أكبر من متبقيها
function updateRepairReceiveSummary() {
  const S = window.ElosRepairSplit, dp = _rpDp();
  const rows = _rpCheckedRows();
  const remainingSum = rows.reduce((s, t) => s + t.remaining, 0);
  const lbl = document.getElementById('repairReceiveTicketRemaining');
  if (lbl) lbl.textContent = `متبقي المعلّم: ${window.fmt(remainingSum)} ج.م`;
  const total = Number(document.getElementById('repairReceiveAmount')?.value || 0);
  const hint = document.getElementById('repairReceiveAfterHint');
  let overRow = false;
  _repairReceiveRows.forEach(t => {
    const el = document.getElementById('rpRowAmt_' + t.id);
    if (!el) return;
    const bad = Number(el.value || 0) > t.remaining + 0.0001;
    el.style.borderColor = bad ? 'var(--danger)' : '';
    if (bad) overRow = true;
  });
  if (!hint) return;
  hint.classList.remove('is-over', 'is-clear');
  if (!total) { hint.textContent = ''; return; }
  const sum = S.sumAmounts(Object.fromEntries(rows.map(t => [t.id, _repairReceiveAmounts[String(t.id)] || 0])), dp);
  if (overRow) {
    hint.classList.add('is-over');
    hint.textContent = '⚠️ فيه تذكرة مبلغها أكبر من المتبقي عليها';
  } else if (total - sum > 0.0001) {
    hint.classList.add('is-over');
    hint.textContent = `⚠️ المبلغ أكبر من متبقي التذاكر المعلّمة بـ ${window.fmt(total - sum)} ج.م`;
  } else {
    const after = remainingSum - sum;
    hint.classList.toggle('is-clear', after <= 0.0001);
    hint.textContent = after <= 0.0001 ? '✅ الدفعة دي هتقفل كل التذاكر المعلّمة'
                                       : `المتبقي بعد الدفعة: ${window.fmt(after)} ج.م`;
  }
}

// كتابة الإجمالي → توزيع الأقدم الأول على المعلّم (ولو مفيش معلّم نعلّم الكل)
function redistributeRepairReceive() {
  const S = window.ElosRepairSplit, dp = _rpDp();
  const total = Number(document.getElementById('repairReceiveAmount')?.value || 0);
  if (total > 0 && _rpCheckedRows().length === 0) {
    _repairReceiveRows.forEach(t => _repairReceiveChecked.add(String(t.id)));
    renderRepairReceiveRows();
  }
  const res = S.distributeOldestFirst(total, _rpCheckedRows(), dp);
  _repairReceiveAmounts = {};
  _repairReceiveRows.forEach(t => {
    const id = String(t.id);
    const v = res.amounts[t.id] || 0;
    if (_repairReceiveChecked.has(id) && v > 0) _repairReceiveAmounts[id] = v;
    const el = document.getElementById('rpRowAmt_' + id);
    if (el) el.value = (_repairReceiveChecked.has(id) && v > 0) ? v : '';
  });
}

window.onRepairReceiveToggle = function(id, checked) {
  const el = document.getElementById('rpRowAmt_' + id);
  const row = el?.closest('.receive-ticket-item');
  if (row) row.classList.toggle('selected', checked);
  if (checked) _repairReceiveChecked.add(String(id)); else _repairReceiveChecked.delete(String(id));
  if (el) el.disabled = !checked;
  const total = Number(document.getElementById('repairReceiveAmount')?.value || 0);
  if (_rpTotalTyped && total > 0) {
    redistributeRepairReceive();
  } else {
    // من غير إجمالي مكتوب: التعليم بيملا المتبقي كله، وفك التعليم بيصفّر
    const t = _repairReceiveRows.find(x => String(x.id) === String(id));
    if (checked && t) _repairReceiveAmounts[String(id)] = t.remaining; else delete _repairReceiveAmounts[String(id)];
    if (el) el.value = checked && t ? t.remaining : '';
    _rpSyncTotalFromRows();
  }
  updateRepairReceiveSummary();
};

function _rpSyncTotalFromRows() {
  const dp = _rpDp();
  const sum = window.ElosRepairSplit.sumAmounts(_repairReceiveAmounts, dp);
  const tot = document.getElementById('repairReceiveAmount');
  if (tot) tot.value = sum > 0 ? sum : '';
  _rpTotalTyped = false;
}

// تعديل مبلغ تذكرة بإيد الكاشير → الإجمالي يتحدّث
window.onRepairReceiveRowInput = function(id, value) {
  const v = parseFloat(value) || 0;
  if (v > 0) _repairReceiveAmounts[String(id)] = v; else delete _repairReceiveAmounts[String(id)];
  _rpSyncTotalFromRows();
  updateRepairReceiveSummary();
};

// مبلغ سريع
// ═══════════════════════════════════════════════════════════════
// 💵 التحصيل من داخل التذكرة (التاب المالي)
//    نفس مكونات مودال «استلام دفعة» بالظبط — ده الفورم اللي الكاشير
//    بيستعمله يوميًا وكان أفقر من المودال: من غير سداد المتبقي ولا
//    مبالغ سريعة ولا سطر «المتبقي بعد الدفعة» ولا Enter.
//    المتبقي بنقراه من الهيدر عشان يبقى نفس المصدر المصحّح (بيراعي
//    «الملخص النهائي» للتذاكر اللي عليها تذاكر تعديل).
// ═══════════════════════════════════════════════════════════════
function getTicketRemainingValue() {
  const txt = document.getElementById('headRemaining')?.textContent || '';
  return parseFloat(txt.replace(/[^0-9.-]/g, '')) || 0;
}

function setRepairPayAmount(val) {
  const el = document.getElementById('repairPayAmount');
  if (!el || el.disabled) return;
  el.value = val;
  updateRepairPayAfterHint();
  el.focus();
}

function setRepairPayFullAmount() {
  const el = document.getElementById('repairPayAmount');
  if (!el || el.disabled) return;
  const remaining = getTicketRemainingValue();
  el.value = remaining > 0 ? remaining.toFixed(elosDp()) : '';
  updateRepairPayAfterHint();
  el.focus();
}

function updateRepairPayAfterHint() {
  const hint = document.getElementById('repairPayAfterHint');
  if (!hint) return;
  const amount = Number(document.getElementById('repairPayAmount')?.value || 0);
  const remaining = getTicketRemainingValue();
  if (!amount || remaining <= 0) {
    hint.textContent = '';
    hint.classList.remove('is-over', 'is-clear');
    return;
  }
  const after = elosRound((remaining - amount));
  hint.classList.toggle('is-over', after < 0);
  hint.classList.toggle('is-clear', after === 0);
  hint.textContent = after < 0
    ? `⚠️ المبلغ أكبر من المتبقي بـ ${window.fmt(Math.abs(after))} ج.م`
    : (after === 0 ? '✅ الدفعة دي هتقفل التذكرة بالكامل'
                   : `المتبقي بعد الدفعة: ${window.fmt(after)} ج.م`);
}

window.setRepairPayAmount = setRepairPayAmount;
window.setRepairPayFullAmount = setRepairPayFullAmount;
window.updateRepairPayAfterHint = updateRepairPayAfterHint;

function setRepairReceiveAmount(val) {
  const el = document.getElementById('repairReceiveAmount');
  if (!el) return;
  el.value = val;
  updateRepairReceiveAfterHint();
  el.focus();
}
window.setRepairReceiveAmount = setRepairReceiveAmount;

// سداد المتبقي بالكامل على التذاكر المعلّمة (أو كلها لو مفيش معلّم)
function setRepairReceiveFullAmount() {
  const el = document.getElementById('repairReceiveAmount');
  if (!el || !_repairReceiveRows.length) return;
  if (_rpCheckedRows().length === 0) {
    _repairReceiveRows.forEach(t => _repairReceiveChecked.add(String(t.id)));
    renderRepairReceiveRows();
  }
  const sum = _rpCheckedRows().reduce((s, t) => s + t.remaining, 0);
  el.value = elosRound(sum);
  updateRepairReceiveAfterHint();
  _rpTotalTyped = false; // = مجموع المعلّم، فالتعليم بعد كده يزوّد/ينقّص متبقي التذكرة
  el.focus();
}
window.setRepairReceiveFullAmount = setRepairReceiveFullAmount;

// بيتنادى من خانة الإجمالي (oninput) ومن المبالغ السريعة: يوزّع ويحدّث الملخص
function updateRepairReceiveAfterHint() {
  _rpTotalTyped = Number(document.getElementById('repairReceiveAmount')?.value || 0) > 0;
  redistributeRepairReceive();
  updateRepairReceiveSummary();
}
window.updateRepairReceiveAfterHint = updateRepairReceiveAfterHint;

window.closeRepairReceiveClientModal = function() {
  const modal = document.getElementById('repairReceiveClientModal');
  if (modal) modal.classList.remove('active');
};

// (onRepairClientSelectChange القديمة اتشالت — كانت بتجيب كل التذاكر ثم
//  GET /payments لكل تذكرة في لوب تسلسلي (N+1). دلوقتي المديونيات
//  بتتحسب محليًا في buildRepairDebtors من نفس داتا الجدول.)

window.onRepairReceiveMethodChange = async function() {
  const method = document.getElementById('repairReceiveMethod').value;
  const walletGroup = document.getElementById('repairReceiveWalletGroup');
  const walletSelect = document.getElementById('repairReceiveWalletSelect');

  if (method === 'mobile_wallet' || method === 'bank') {
    walletGroup.style.display = 'block';
    try {
      const type = method === 'mobile_wallet' ? 'mobile' : 'bank';
      const wallets = await apiRequest(`elos-db://payment-wallets?type=${type}`);
      walletSelect.innerHTML = wallets.map(w => `<option value="${w.id}">${escapeHtml(w.name)}</option>`).join('');
    } catch (e) {
      walletSelect.innerHTML = '<option value="">لا توجد محافظ</option>';
    }
  } else {
    walletGroup.style.display = 'none';
  }
};

window.confirmRepairReceiveClient = async function() {
  const clientIdVal = document.getElementById('repairReceiveClientId')?.value || '';
  if (!clientIdVal || !_repairReceiveRows.length) {
    showToast('اختر العميل أولاً', 'error');
    return;
  }

  // تحقق: كل تذكرة ≤ متبقيها، ومبلغ واحد على الأقل
  const checkedRows = _rpCheckedRows().map(t => ({ id: t.id, remaining: t.remaining, ticket_no: t.ticket_no, created_at: t.created_at }));
  const v = window.ElosRepairSplit.validateBatch(checkedRows, _repairReceiveAmounts, _rpDp());
  if (!v.ok) {
    showToast(v.errors[0].message, 'error');
    document.getElementById('repairReceiveAmount').focus();
    return;
  }
  const total = v.total;

  const method = document.getElementById('repairReceiveMethod').value;
  const walletId = (method !== 'cash') ? document.getElementById('repairReceiveWalletSelect')?.value : null;
  const notes = document.getElementById('repairReceiveNotes')?.value?.trim() || '';

  // اسم العميل من قايمة المدينين (السيليكت القديم اتشال لصالح الأوتوكومبليت)
  const clientName = _repairDebtors.find(c => String(c.id) === String(clientIdVal))?.name || '';
  const nosList = v.items.map(it => {
    const t = _repairReceiveRows.find(x => String(x.id) === String(it.ticket_id));
    return `#${escapeHtml(String(t?.ticket_no ?? it.ticket_id))} (${window.fmt(it.amount)})`;
  }).join('، ');

  const confirmed = await showCustomConfirm({
    icon: '<i data-lucide="wallet" style="width:20px;height:20px;"></i>',
    title: 'تأكيد استلام دفعة',
    message: `استلام <strong>${window.fmt(total)} ج.م</strong> من العميل <strong>${escapeHtml(clientName)}</strong><br>موزّعة على ${v.items.length} تذكرة: ${nosList}`,
    okText: '<i data-lucide="check-circle" style="width:16px;height:16px;"></i> تأكيد الاستلام',
    cancelText: 'إلغاء'
  });

  if (!confirmed) return;

  const btn = document.getElementById('btnConfirmRepairReceive');
  if (btn) { btn.disabled = true; btn.innerHTML = '<span><i data-lucide="hourglass" style="width:16px;height:16px;"></i></span> جاري المعالجة...'; window.refreshLucideIcons?.(); }

  try {
    // 🔒 راوت واحد ذرّي: دفعة لكل تذكرة في معاملة واحدة (الكل أو لا شيء)
    // ✅ apiRequest بدل fetch الخام — بيضيف x-session-id (كان ناقص)
    await apiRequest(`elos-db://repairs/client-batch-payment`, {
      method: 'POST',
      body: JSON.stringify({
        client_id: parseInt(clientIdVal, 10),
        method,
        wallet_type: method,
        wallet_id: walletId ? parseInt(walletId) : null,
        note: notes || `تحصيل دفعة من العميل: ${clientName}`,
        items: v.items
      })
    });

    showToast(`✅ تم استلام ${window.fmt(total)} ج.م على ${v.items.length} تذكرة`, 'success');
    closeRepairReceiveClientModal();

    // تحديث الإحصائيات والجدول
    // ⚠️ كان بينده على loadRepairTickets (دالة مش موجودة أصلًا) فالجدول
    //    والمتبقي عمرهم ما اتحدثوا بعد استلام دفعة. الاسم الصح loadTickets.
    if (typeof updateDashboardStats === 'function') await updateDashboardStats();
    if (typeof loadTickets === 'function') await loadTickets();

  } catch (e) {
    Logger.error('Receive client payment failed:', e);
    showToast(e.message || 'فشل في تسجيل الدفعة', 'error');
  } finally {
    if (btn) { btn.disabled = false; btn.innerHTML = '<span><i data-lucide="check-circle" style="width:16px;height:16px;"></i></span> تأكيد الاستلام'; window.refreshLucideIcons?.(); }
  }
};

// ═══════════════════════════════════════════════════════════════
// 📊 DAY CLOSING FUNCTIONS - تقفيل يومية الصيانة
// ═══════════════════════════════════════════════════════════════
let closingPreviewData = null;

// ═══════════════════════════════════════════════════════════════
// 🔓 إعادة فتح يومية مقفولة — أدمن بس
// ───────────────────────────────────────────────────────────────
// الراوت `POST repairs/open-day` كان موجود وكامل (بيعكس حركات الخزنة
// بتاعة التقفيلة ويعلّم `reopened_at/by/reason` ويسجّل في التدقيق) —
// بس **مالوش أي زرار في الواجهة**، فالميزة كانت مقفولة على المستخدم
// ورسالة القفل بتوعد بحاجة مالهاش طريق.
//
// ⚠️ إعادة الفتح **مابتعيدش حساب اللقطة** — لازم تقفل اليوم تاني بعد
//    التعديل عشان الأرقام تتحدّث. المودال بيقول ده صراحةً.
// ═══════════════════════════════════════════════════════════════
const REOPEN_MIN_REASON = 10;
let _reopenTarget = null;

function openReopenDayModal() {
  if (!_reopenTarget) {
    if (typeof showToast === 'function') showToast('مفيش يومية مقفولة محددة', 'warning');
    return;
  }
  const el = (id) => document.getElementById(id);
  if (el('reopenDayDateLabel')) el('reopenDayDateLabel').textContent = (_reopenTarget.date || '—') + (_reopenTarget.time ? ` (تقفيلة الساعة ${_reopenTarget.time})` : '');
  if (el('reopenDayClosedBy')) el('reopenDayClosedBy').textContent = _reopenTarget.closedBy || '—';
  if (el('reopenDayReason')) el('reopenDayReason').value = '';
  if (el('reopenDayErr')) el('reopenDayErr').style.display = 'none';
  updateReopenReasonCount();
  const m = el('reopenDayModal');
  if (m) m.classList.add('show');
}

function closeReopenDayModal() {
  const m = document.getElementById('reopenDayModal');
  if (m) m.classList.remove('show');
}

function updateReopenReasonCount() {
  const len = (document.getElementById('reopenDayReason')?.value || '').trim().length;
  const el = document.getElementById('reopenReasonCount');
  const btn = document.getElementById('btnConfirmReopenDay');
  const okLen = len >= REOPEN_MIN_REASON;
  if (el) {
    el.textContent = okLen ? `${len} حرف` : `${len} / ${REOPEN_MIN_REASON} حرف`;
    el.style.color = okLen ? '#10b981' : 'var(--text-secondary)';
  }
  if (btn) btn.disabled = !okLen;
  return okLen;
}

async function confirmReopenDay() {
  if (!_reopenTarget || !updateReopenReasonCount()) return;
  const reason = (document.getElementById('reopenDayReason')?.value || '').trim();
  const btn = document.getElementById('btnConfirmReopenDay');
  const errEl = document.getElementById('reopenDayErr');
  if (btn) btn.disabled = true;
  try {
    const res = await fetch('elos-db://repairs/open-day', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ date: _reopenTarget.date, closing_id: _reopenTarget.id, reason }),
    });
    if (!res.ok) {
      let msg = 'فشل إعادة فتح اليوم';
      try { const e = await res.json(); msg = e.error || msg; } catch (_) {}
      if (errEl) { errEl.textContent = msg; errEl.style.display = ''; }
      return;
    }
    const out = await res.json();
    closeReopenDayModal();
    if (typeof showToast === 'function') {
      showToast(
        `اتفتحت يومية ${out.date} — واتعكست ${out.reversed_transactions} حركة خزنة. ` +
        'اقفل اليوم تاني بعد ما تخلّص تعديلاتك.',
        'success', 9000
      );
    }
    if (typeof loadClosingPreview === 'function') loadClosingPreview();
  } catch (e) {
    if (errEl) { errEl.textContent = 'فشل إعادة الفتح: ' + e.message; errEl.style.display = ''; }
  } finally {
    if (btn) btn.disabled = false;
  }
}

function openDayClosingModal() {
  const modal = document.getElementById('dayClosingModal');
  if (modal) {
    modal.classList.add('show');

    // Reset period info
    const periodLabel = document.getElementById('closingPeriodLabel');
    if (periodLabel) periodLabel.textContent = '⏳ جاري التحميل...';

    // Reset state
    const closingPreview = document.getElementById('closingPreview');
    const closingLoading = document.getElementById('closingLoading');
    const closingError = document.getElementById('closingError');
    const closingAlreadyClosed = document.getElementById('closingAlreadyClosed');
    const btnConfirmClosing = document.getElementById('btnConfirmClosing');
    const btnPrintClosingReport = document.getElementById('btnPrintClosingReport');

    if (closingPreview) closingPreview.style.display = 'none';
    if (closingLoading) closingLoading.style.display = 'block';
    if (closingError) closingError.style.display = 'none';
    if (closingAlreadyClosed) closingAlreadyClosed.style.display = 'none';
    if (btnConfirmClosing) btnConfirmClosing.style.display = 'none';
    if (btnPrintClosingReport) btnPrintClosingReport.style.display = 'none';
    closingPreviewData = null;

    // تحميل البيانات تلقائياً (من آخر تقفيل)
    loadClosingPreview();
  }
}

function closeDayClosingModalFn() {
  const modal = document.getElementById('dayClosingModal');
  if (modal) {
    // Only use classList - CSS handles display via .show class
    modal.classList.remove('show');
  }
  closingPreviewData = null;
}

async function loadClosingPreview() {
  const loadingDiv = document.getElementById('closingLoading');
  const previewDiv = document.getElementById('closingPreview');
  const errorDiv = document.getElementById('closingError');
  const alreadyClosedDiv = document.getElementById('closingAlreadyClosed');
  const confirmBtn = document.getElementById('btnConfirmClosing');
  const printBtn = document.getElementById('btnPrintClosingReport');

  // Show loading, hide others
  if (loadingDiv) loadingDiv.style.display = 'block';
  if (previewDiv) previewDiv.style.display = 'none';
  if (errorDiv) errorDiv.style.display = 'none';
  if (alreadyClosedDiv) alreadyClosedDiv.style.display = 'none';
  if (confirmBtn) confirmBtn.style.display = 'none';
  if (printBtn) printBtn.style.display = 'none';

  try {
    // ✅ بدون تاريخ - السيرفر يحسب من آخر تقفيل تلقائياً
    const data = await apiRequest(`elos-db://repairs/close-day`);
    closingPreviewData = data;

    // ✅ عرض معلومات الفترة في الهيدر
    const periodLabel = document.getElementById('closingPeriodLabel');
    if (periodLabel) {
      if (data.since) {
        const sinceDate = new Date(data.since);
        const sinceStr = sinceDate.toLocaleString('ar-EG-u-nu-latn', { year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
        periodLabel.innerHTML = `<i data-lucide="calendar" style="width:16px;height:16px;"></i> من: <strong>${sinceStr}</strong> حتى الآن`;
      } else {
        periodLabel.innerHTML = `<i data-lucide="calendar" style="width:16px;height:16px;"></i> من البداية حتى الآن`;
      }
      window.refreshLucideIcons?.();
    }

    // Update stats
    document.getElementById('closingNewTickets').textContent = data.stats.new_tickets || 0;
    document.getElementById('closingDelivered').textContent = data.stats.delivered || 0;
    document.getElementById('closingCancelled').textContent = data.stats.cancelled || 0;
    document.getElementById('closingOpen').textContent = data.stats.open || 0;

    // Update financial - الإيراد = التحصيلات الفعلية
    const originalRevenue = data.financial.revenue || 0;
    const adjustmentsTotal = data.financial.adjustments_total || 0;
    const finalRevenue = originalRevenue;

    document.getElementById('closingRevenue').textContent = `${window.fmt(finalRevenue)} ج.م`;
    document.getElementById('closingCollections').textContent = `${window.fmt(data.financial.collections || 0)} ج.م`;
    document.getElementById('closingCash').textContent = window.fmt(data.financial.by_wallet?.cash || 0);
    document.getElementById('closingMobile').textContent = window.fmt(data.financial.by_wallet?.mobile_wallet || 0);
    document.getElementById('closingBank').textContent = window.fmt(data.financial.by_wallet?.bank || 0);

    // بطاقة الآجل
    const deferredAmount = Number(data.financial.deferred_amount || 0);
    const deferredCount = Number(data.financial.deferred_count || 0);
    const deferredRow = document.getElementById('closingDeferredRow');
    if (deferredRow) {
      if (deferredAmount > 0.001) {
        deferredRow.style.display = 'flex';
        document.getElementById('closingDeferredValue').textContent = `${window.fmt(deferredAmount)} ج.م`;
        document.getElementById('closingDeferredCountLabel').textContent = `${deferredCount} تذكرة مُسلَّمة لسه عليها متبقي`;
      } else {
        deferredRow.style.display = 'none';
      }
    }

    // 💸 مصروفات الشفت + صافي النقدي المتوقع في الدرج
    const payoutsSection = document.getElementById('closingPayoutsSection');
    const payoutsList = document.getElementById('closingPayoutsList');
    const payouts = data.financial.shift_payouts || [];
    if (payoutsSection && payoutsList) {
      if (payouts.length > 0) {
        payoutsSection.style.display = 'block';
        const payoutRowHtml = (x) => {
          const isComm = x.sub_type === 'repair_tech_commission';
          const isFund = x.sub_type === 'repair_shift_fund';
          const isSup = x.sub_type === 'repair_shift_supplier_payment';
          const label = isComm ? (x.description || 'عمولة فني')
            : isFund ? `تمويل من الخزينة الرئيسية${x.description ? ' — ' + x.description : ''}`
            : isSup ? (/^سداد/.test(x.description || '') ? x.description : `سداد مورد: ${x.description || ''}`)
            : `${x.category || 'مصروف'}${x.description ? ' — ' + x.description : ''}`;
          const icon = isComm ? '🤝' : isFund ? '🏦' : isSup ? '🏭' : '💸';
          return `<div style="display:flex;justify-content:space-between;gap:8px;font-size:12px;">
            <span style="color:var(--text-secondary);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${icon} ${window.escapeHtml(label)}</span>
            <span style="font-weight:600;color:${isFund ? '#10b981' : '#ef4444'};white-space:nowrap;">${isFund ? '+' : '-'}${window.fmt(x.amount)} ج.م</span>
          </div>`;
        };
        const supRows = payouts.filter(x => x.sub_type === 'repair_shift_supplier_payment');
        const otherRows = payouts.filter(x => x.sub_type !== 'repair_shift_supplier_payment');
        const supTotal = Number(data.financial.supplier_payments_total) || 0;
        payoutsList.innerHTML = otherRows.map(payoutRowHtml).join('') +
          (supRows.length ? `<div style="margin-top:6px;padding-top:6px;border-top:1px dashed rgba(239,68,68,0.35);display:flex;justify-content:space-between;font-size:12px;font-weight:700;"><span>🏭 سداد موردين</span><span style="color:#ef4444;">-${window.fmt(supTotal)} ج.م</span></div>` + supRows.map(payoutRowHtml).join('') : '');
        const totalPayouts = (data.financial.shift_expenses_total || 0) + (data.financial.commissions_paid_total || 0) + supTotal;
        document.getElementById('closingPayoutsTotal').textContent = `${window.fmt(totalPayouts)} ج.م`;
      } else {
        payoutsSection.style.display = 'none';
      }
    }
    const netCashEl = document.getElementById('closingNetCash');
    if (netCashEl) {
      const netCash = data.financial.expected_cash_in_drawer != null
        ? data.financial.expected_cash_in_drawer
        : (data.financial.by_wallet?.cash || 0);
      netCashEl.textContent = `${window.fmt(netCash)} ج.م`;
      netCashEl.style.color = netCash >= 0 ? '#10b981' : '#ef4444';
    }

    // Adjustment breakdown (show if adjustments exist)
    const adjustmentsBreakdown = document.getElementById('closingAdjustmentsBreakdown');
    if (adjustmentsBreakdown) {
      if (adjustmentsTotal !== 0) {
        adjustmentsBreakdown.style.display = 'block';
        document.getElementById('closingOriginalRevenue').textContent = `${window.fmt(originalRevenue)} ج.م`;
        const adjustmentsEl = document.getElementById('closingAdjustmentsRevenue');
        adjustmentsEl.textContent = `${adjustmentsTotal >= 0 ? '+' : ''}${window.fmt(adjustmentsTotal)} ج.م`;
        adjustmentsEl.style.color = adjustmentsTotal >= 0 ? '#10b981' : '#ef4444';
        document.getElementById('closingFinalRevenue').textContent = `${window.fmt(finalRevenue)} ج.م`;
      } else {
        adjustmentsBreakdown.style.display = 'none';
      }
    }

    // تفصيل التحصيلات حسب النوع (عربونات / تحصيل نهائي / مستردات)
    const kindBreakdownDiv = document.getElementById('closingKindBreakdown');
    const kindItemsDiv = document.getElementById('closingKindItems');
    const byKind = data.financial.by_kind;
    if (kindBreakdownDiv && kindItemsDiv && byKind) {
      const kindLabels = {
        deposit: { label: 'عربونات / دفعات مقدمة', icon: '<i data-lucide="wallet" style="width:14px;height:14px;"></i>' },
        final: { label: 'تحصيل نهائي (أجهزة مُسلَّمة)', icon: '<i data-lucide="check-circle" style="width:14px;height:14px;"></i>' },
        refund: { label: 'مستردات', icon: '<i data-lucide="undo-2" style="width:14px;height:14px;"></i>' }
      };
      let kindHtml = '';
      let hasAnyKind = false;
      ['final', 'deposit', 'refund'].forEach(kind => {
        const amount = byKind[kind] || 0;
        const count = byKind[kind + '_count'] || 0;
        if (count > 0) {
          hasAnyKind = true;
          const info = kindLabels[kind];
          const displayAmount = kind === 'refund' ? `-${window.fmt(amount)}` : window.fmt(amount);
          kindHtml += `<span class="dc-kind-tag ${kind}">${info.icon} ${info.label}: ${displayAmount} ج.م <span class="dc-kind-count">(${count})</span></span>`;
        }
      });
      if (hasAnyKind) {
        kindItemsDiv.innerHTML = kindHtml;
        kindBreakdownDiv.style.display = 'block';
        window.refreshLucideIcons?.();
      } else {
        kindBreakdownDiv.style.display = 'none';
      }
    }

    // Admin KPIs
    const adminKpisDiv = document.getElementById('closingAdminKpis');
    if (data.is_admin) {
      if (adminKpisDiv) adminKpisDiv.style.display = 'block';
      document.getElementById('closingPartsCost').textContent = `${window.fmt(data.financial.parts_cost || 0)} ج.م`;

      // خسائر قطع تالفة
      const damagedLoss = data.financial.damaged_parts_loss || 0;
      const damagedLossItem = document.getElementById('closingDamagedLossItem');
      if (damagedLossItem) {
        if (damagedLoss > 0) {
          damagedLossItem.style.display = '';
          document.getElementById('closingDamagedLoss').textContent = `${window.fmt(damagedLoss)} ج.م`;
        } else {
          damagedLossItem.style.display = 'none';
        }
      }

      const netProfit = data.financial.net_profit || 0;
      const netProfitEl = document.getElementById('closingNetProfit');
      netProfitEl.textContent = `${window.fmt(netProfit)} ج.م`;
      netProfitEl.style.color = netProfit >= 0 ? '#10b981' : '#ef4444';
    } else {
      if (adminKpisDiv) adminKpisDiv.style.display = 'none';
    }

    // 🔓 زرار «إعادة فتح آخر يومية» — بيتربط بـ`last_closing` الجاي من
    //    الراوت (تقفيلة سارية مش متفتوحة). أدمن بس، والراوت بيتحقق كمان.
    //    ⚠️ الكتلة `data.is_closed && data.closing` تحت **مابتتنفّذش**:
    //    الراوت بيرجّع `is_closed: false` دايماً. فالربط هنا مش هناك.
    _reopenTarget = data.last_closing
      ? { id: data.last_closing.id, date: data.last_closing.closing_date,
          time: String(data.last_closing.closed_at || '').slice(11, 16),
          closedBy: data.last_closing.closed_by || '—' }
      : null;
    {
      const _btnReopen = document.getElementById('btnReopenDay');
      if (_btnReopen) {
        const _role = window.currentUser?.role;
        _btnReopen.style.display = (_reopenTarget && (_role === 'admin' || _role === 'super_admin'))
          ? 'inline-flex' : 'none';
      }
    }

    // Check if already closed (no pending data since last closing)
    if (data.is_closed && data.closing) {
      if (alreadyClosedDiv) alreadyClosedDiv.style.display = 'block';
      document.getElementById('closingClosedBy').textContent = data.closing.closed_by || '';
      document.getElementById('closingClosedAt').textContent = data.closing.closed_at ? new Date(data.closing.closed_at).toLocaleString('ar-EG-u-nu-latn') : '';
      if (confirmBtn) confirmBtn.style.display = 'none';
      if (printBtn) printBtn.style.display = 'inline-flex';
    } else {
      if (alreadyClosedDiv) alreadyClosedDiv.style.display = 'none';
      if (confirmBtn) confirmBtn.style.display = 'inline-flex';
      if (printBtn) printBtn.style.display = 'inline-flex';
    }

    if (loadingDiv) loadingDiv.style.display = 'none';
    if (previewDiv) previewDiv.style.display = 'block';

  } catch (error) {
    Logger.error('Failed to load closing preview:', error);
    if (loadingDiv) loadingDiv.style.display = 'none';
    if (errorDiv) errorDiv.style.display = 'block';
    if (typeof showToast === 'function') showToast(error.message || 'فشل في تحميل البيانات', 'error');
  }
}

// ═══════════════════════════════════════════════════════════════
// ⚠️ CUSTOM CONFIRM DIALOG - بديل لـ confirm() المتصفح
// ═══════════════════════════════════════════════════════════════
function showCustomConfirm({ icon = '<i data-lucide="alert-triangle" style="width:20px;height:20px;"></i>', title = 'تأكيد', message = 'هل أنت متأكد؟', okText = 'تأكيد', cancelText = 'إلغاء', danger = false }) {
  return new Promise((resolve) => {
    const overlay = document.getElementById('customConfirmOverlay');
    const iconEl = document.getElementById('confirmIcon');
    const titleEl = document.getElementById('confirmTitle');
    const messageEl = document.getElementById('confirmMessage');
    const okBtn = document.getElementById('confirmOkBtn');
    const cancelBtn = document.getElementById('confirmCancelBtn');

    if (!overlay) { resolve(confirm(message)); return; }

    iconEl.innerHTML = icon;
    titleEl.textContent = title;
    messageEl.innerHTML = message;
    okBtn.innerHTML = okText;
    cancelBtn.textContent = cancelText;

    // Apply danger style
    okBtn.classList.toggle('danger', danger);

    window.refreshLucideIcons?.();

    overlay.classList.add('show');

    function cleanup() {
      overlay.classList.remove('show');
      okBtn.removeEventListener('click', onOk);
      cancelBtn.removeEventListener('click', onCancel);
      overlay.removeEventListener('click', onOverlayClick);
      document.removeEventListener('keydown', onKey, true);
    }

    function onOk() { cleanup(); resolve(true); }
    function onCancel() { cleanup(); resolve(false); }
    function onOverlayClick(e) { if (e.target === overlay) { cleanup(); resolve(false); } }
    // Esc = إلغاء (Enter = تأكيد بيتغطى بهاندلر REPAIRS_ENTER_MODALS العام).
    // capture عشان يسبق كاسكيد الـ Escape العام اللي بيقفل مودالات تانية.
    function onKey(e) {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); onCancel(); }
    }

    okBtn.addEventListener('click', onOk);
    cancelBtn.addEventListener('click', onCancel);
    overlay.addEventListener('click', onOverlayClick);
    document.addEventListener('keydown', onKey, true);
    setTimeout(() => { try { okBtn.focus(); } catch (_) {} }, 40);
  });
}

async function confirmDayClosing() {
  const notesInput = document.getElementById('closingNotes');
  const notes = notesInput ? notesInput.value.trim() : '';

  // عرض معلومات الفترة في رسالة التأكيد
  let periodMsg = 'الفترة الحالية';
  if (closingPreviewData && closingPreviewData.since) {
    const sinceDate = new Date(closingPreviewData.since);
    periodMsg = `من ${sinceDate.toLocaleString('ar-EG-u-nu-latn', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })} حتى الآن`;
  } else if (closingPreviewData) {
    periodMsg = 'من البداية حتى الآن';
  }

  const confirmed = await showCustomConfirm({
    icon: '<i data-lucide="lock" style="width:20px;height:20px;"></i>',
    title: 'تأكيد التقفيل',
    message: `سيتم تقفيل الفترة: <strong style="color: #3b82f6;">${periodMsg}</strong><br><span style="color: #f59e0b;">لن يمكن تعديل تذاكر هذه الفترة بعد التقفيل</span>`,
    okText: '<i data-lucide="check-circle" style="width:16px;height:16px;"></i> تأكيد التقفيل',
    cancelText: 'رجوع',
    danger: false
  });

  if (!confirmed) return;

  const confirmBtn = document.getElementById('btnConfirmClosing');
  if (confirmBtn) {
    confirmBtn.disabled = true;
    confirmBtn.innerHTML = '<span><i data-lucide="hourglass" style="width:16px;height:16px;"></i></span> <span>جاري التقفيل...</span>';
    window.refreshLucideIcons?.();
  }

  try {
    // ✅ بدون تاريخ - السيرفر يحسب تلقائياً من آخر تقفيل
    const sessionId = localStorage.getItem('sessionId');
    const res = await fetch('elos-db://repairs/close-day', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(sessionId && { 'x-session-id': sessionId })
      },
      body: JSON.stringify({ notes })
    });

    const responseText = await res.text();

    if (!res.ok) {
      let errorMsg;
      try {
        const errData = JSON.parse(responseText);
        errorMsg = errData.error || errData.message || responseText;
      } catch {
        errorMsg = responseText;
      }
      throw new Error(errorMsg);
    }

    const result = JSON.parse(responseText);

    if (result.ok) {
      closeDayClosingModalFn();
      if (typeof showToast === 'function') showToast('✅ تم التقفيل بنجاح', 'success');
      await loadTickets();
    }
  } catch (error) {
    Logger.error('Failed to close day:', error);
    const errMsg = error.message || 'فشل في التقفيل';
    if (errMsg.includes('تم تقفيل') || errMsg.includes('بالفعل')) {
      if (typeof showToast === 'function') showToast('🔒 ' + errMsg, 'info');
      if (confirmBtn) confirmBtn.style.display = 'none';
      const alreadyClosedDiv = document.getElementById('closingAlreadyClosed');
      if (alreadyClosedDiv) alreadyClosedDiv.style.display = 'block';
    } else {
      if (typeof showToast === 'function') showToast(errMsg, 'error');
    }
  } finally {
    if (confirmBtn) {
      confirmBtn.disabled = false;
      confirmBtn.innerHTML = '<span><i data-lucide="check-circle" style="width:16px;height:16px;"></i></span> <span>تأكيد التقفيل</span>';
      window.refreshLucideIcons?.();
    }
  }
}

function printClosingReport() {
  if (!closingPreviewData) {
    if (typeof showToast === 'function') showToast('لا توجد بيانات للطباعة', 'error');
    return;
  }
  const html = buildRepairClosingReportHTML();
  showRepairClosingPreview(html);
}

/**
 * بناء HTML تقرير تقفيل يومية الصيانة بمقاس الطابعة الحرارية (80مم) — بنفس ستايل تقرير تقفيل الشفت
 */
function buildRepairClosingReportHTML() {
  const settings = JSON.parse(localStorage.getItem('appSettings') || '{}');
  const _fmt = window.fmt || function(n){ return Number(n||0).toLocaleString('en-US',{minimumFractionDigits:elosDp(),maximumFractionDigits:elosDp()}); };
  const _esc = window.escapeHtml || function(s){ return String(s||''); };
  const _barcode = typeof generateBarcodeSVG === 'function' ? generateBarcodeSVG : function(c){ return '<div style="font-family:monospace;font-size:12px;font-weight:900">'+c+'</div>'; };

  const paperWidth = settings.printerPaperWidth === '58' ? '54mm' : '76mm';
  const pageSize = settings.printerPaperWidth || '80';
  const fontSizes = {
    small:  { title:'16px', header:'13px', normal:'11px', small:'10px' },
    normal: { title:'18px', header:'14px', normal:'12px', small:'11px' },
    large:  { title:'20px', header:'16px', normal:'14px', small:'12px' },
    xlarge: { title:'24px', header:'19px', normal:'17px', small:'14px' }
  };
  const fonts = fontSizes[settings.printerFontSize] || fontSizes.normal;

  const d = closingPreviewData || {};
  const stats = d.stats || {};
  const fin = d.financial || {};
  const bw = fin.by_wallet || {};
  const bk = fin.by_kind || {};
  const isAdmin = !!d.is_admin;
  const shopName = getShopName();
  const notesEl = document.getElementById('closingNotes');
  const notes = ((notesEl && notesEl.value) || '').trim();
  const userName = (window.currentUser && window.currentUser.username) || 'النظام';
  const currency = settings.currency || 'ج.م';

  const now = new Date();
  const dateStr = now.toLocaleDateString('ar-EG-u-nu-latn', { year:'numeric', month:'long', day:'numeric' });
  const timeStr = now.toLocaleTimeString('ar-EG-u-nu-latn', { hour:'2-digit', minute:'2-digit' });
  let periodStr = 'من البداية حتى الآن';
  if (d.since) {
    const sd = new Date(d.since);
    periodStr = 'من ' + sd.toLocaleString('ar-EG-u-nu-latn', { month:'short', day:'numeric', hour:'2-digit', minute:'2-digit' }) + ' حتى الآن';
  }
  const reportNumber = 'RC-' + now.getFullYear() + String(now.getMonth()+1).padStart(2,'0') + String(now.getDate()).padStart(2,'0') + '-' + String(now.getHours()).padStart(2,'0') + String(now.getMinutes()).padStart(2,'0');

  let h = '<!DOCTYPE html><html dir="rtl" lang="ar"><head><meta charset="UTF-8"><title>تقفيل يومية الصيانة</title><style>';
  h += '*{margin:0;padding:0;box-sizing:border-box}';
  // ملاحظة: مفيش size في @page عمداً — نسيب كروميوم يرتّب المحتوى على عرض صفحة الطباعة الفعلي
  // (زي فاتورة الصيانة الشغالة). تحديد size:80mm كان بيرتّب على 80مم ويتطبع على صفحة 72مم فيحصل انزياح/قص.
  h += '@page{margin:0}';
  // هامش أفقي متساوٍ — دلوقتي الطابعة بتمركز الصفحة (عرض الصفحة = عرض الورق) فمحتاجين هامش متماثل
  // فقط عشان نبعد المحتوى عن المنطقة غير القابلة للطباعة (~4مم كل جنب على ورق 80مم)
  h += 'body{font-family:Arial,Tahoma,sans-serif;width:' + paperWidth + ';max-width:' + paperWidth + ';margin:0 auto;padding:2mm 6mm;background:#fff;color:#000;font-size:' + fonts.normal + ';line-height:1.3;font-weight:700;-webkit-print-color-adjust:exact;print-color-adjust:exact}';
  // عند الطباعة الفعلية: املأ عرض الطابعة بالكامل بدل توسيط بلوك ثابت العرض (يمنع انزياح/قص الفاتورة على بعض الطابعات)
  h += '@media print{body{width:100%;max-width:100%;margin:0}}';
  h += '.header{text-align:center;padding-bottom:2mm;border-bottom:0.8mm double #000;margin-bottom:2mm}';
  h += '.logo{max-width:18mm;max-height:18mm;margin:0 auto 1mm;display:block}';
  h += '.shop-name{font-size:' + fonts.title + ';font-weight:900}';
  h += '.title-box{background:#000;color:#fff;padding:2.5mm;text-align:center;font-weight:900;font-size:' + fonts.header + ';margin:2mm 0}';
  h += '.info-box{border:0.4mm solid #000;padding:2mm;margin-bottom:2mm}';
  h += '.info-row{display:flex;justify-content:space-between;font-weight:700;font-size:' + fonts.small + ';padding:0.5mm 0}';
  h += '.info-row.bold{font-weight:900;font-size:' + fonts.normal + '}';
  h += '.section-box{border:0.4mm solid #000;margin-bottom:2mm}';
  h += '.section-header{background:#000;color:#fff;padding:1.5mm;font-weight:900;text-align:center;font-size:' + fonts.normal + '}';
  h += '.section-content{padding:2mm}';
  h += '.row{display:flex;justify-content:space-between;font-weight:700;font-size:' + fonts.small + ';padding:1mm 0}';
  h += '.row.bold{font-weight:900;font-size:' + fonts.normal + '}';
  h += '.row.border-top{border-top:0.4mm solid #000;margin-top:1mm;padding-top:2mm}';
  h += '.total-box{background:#000;color:#fff;padding:4mm 2mm;text-align:center;margin:2mm 0}';
  h += '.total-label{font-size:' + fonts.header + ';font-weight:900}';
  h += '.total-amount{font-size:' + fonts.title + ';font-weight:900;margin-top:1mm}';
  h += '.footer{text-align:center;padding-top:2mm;border-top:0.8mm double #000;margin-top:2mm}';
  h += '.footer-info{font-size:' + fonts.small + ';font-weight:700}';
  h += '.barcode{margin-top:2mm;text-align:center}.barcode svg{max-width:90%;height:auto}';
  h += '.barcode-num{font-family:monospace;font-size:9px;font-weight:700;margin-top:1mm}';
  h += '.elos-signature{margin-top:3mm;text-align:center}.sig-line{font-size:8px}.sig-logo{font-size:11px;font-weight:900;margin:1mm 0;letter-spacing:2px}.sig-text{font-size:7px;font-weight:600;color:#333}.sig-website{font-size:6px;color:#666;margin-top:0.5mm}';
  h += '</style></head><body>';

  // Header
  h += '<div class="header">';
  if (settings.companyLogo) h += '<img src="' + settings.companyLogo + '" class="logo" />';
  h += '<div class="shop-name">' + _esc(settings.companyName || shopName || ElosBrand.fallback()) + '</div>';
  h += '</div>';

  // عنوان التقرير
  h += '<div class="title-box">☆ تقفيل يومية الصيانة ☆</div>';

  // معلومات التقرير
  h += '<div class="info-box">';
  h += '<div class="info-row bold"><span>رقم التقرير:</span><span>' + reportNumber + '</span></div>';
  h += '<div class="info-row"><span>التاريخ:</span><span>' + dateStr + '</span></div>';
  h += '<div class="info-row"><span>الوقت:</span><span>' + timeStr + '</span></div>';
  h += '<div class="info-row"><span>المستخدم:</span><span>' + _esc(userName) + '</span></div>';
  h += '<div class="info-row" style="justify-content:center;color:#000;margin-top:1mm">' + _esc(periodStr) + '</div>';
  h += '</div>';

  // ملخص التذاكر
  h += '<div class="section-box"><div class="section-header">☆ ملخص التذاكر ☆</div><div class="section-content">';
  h += '<div class="row"><span>تذاكر جديدة:</span><span>' + (stats.new_tickets || 0) + '</span></div>';
  h += '<div class="row"><span>تم التسليم:</span><span>' + (stats.delivered || 0) + '</span></div>';
  h += '<div class="row"><span>ملغاة:</span><span>' + (stats.cancelled || 0) + '</span></div>';
  h += '<div class="row"><span>مفتوحة حالياً (إجمالي):</span><span>' + (stats.open || 0) + '</span></div>';
  h += '</div></div>';

  // الملخص المالي
  h += '<div class="section-box"><div class="section-header">☆ الملخص المالي ☆</div><div class="section-content">';
  h += '<div class="row bold"><span>الإيرادات:</span><span>' + _fmt(fin.revenue || 0) + '</span></div>';
  h += '<div class="row"><span>التحصيلات:</span><span>' + _fmt(fin.collections || 0) + '</span></div>';
  h += '<div class="row border-top"><span>كاش:</span><span>' + _fmt(bw.cash || 0) + '</span></div>';
  h += '<div class="row"><span>محفظة:</span><span>' + _fmt(bw.mobile_wallet || 0) + '</span></div>';
  h += '<div class="row"><span>بنك:</span><span>' + _fmt(bw.bank || 0) + '</span></div>';
  h += '</div></div>';

  // تفصيل التحصيلات حسب النوع
  const kinds = [
    { key:'final', label:'تحصيل نهائي' },
    { key:'deposit', label:'عربون/مقدم' },
    { key:'refund', label:'مستردات' }
  ];
  let kindRows = '';
  kinds.forEach(function(k){
    const cnt = bk[k.key + '_count'] || 0;
    if (cnt > 0) {
      const amt = bk[k.key] || 0;
      const disp = (k.key === 'refund' ? '-' : '') + _fmt(amt);
      kindRows += '<div class="row"><span>' + k.label + ' (' + cnt + '):</span><span>' + disp + '</span></div>';
    }
  });
  if (kindRows) {
    h += '<div class="section-box"><div class="section-header">☆ تفصيل التحصيلات ☆</div><div class="section-content">' + kindRows + '</div></div>';
  }

  // مؤشرات الإدارة (للأدمن فقط)
  if (isAdmin) {
    h += '<div class="section-box"><div class="section-header">☆ مؤشرات الإدارة ☆</div><div class="section-content">';
    h += '<div class="row"><span>تكلفة القطع:</span><span>' + _fmt(fin.parts_cost || 0) + '</span></div>';
    if ((fin.damaged_parts_loss || 0) > 0) h += '<div class="row"><span>خسائر قطع تالفة:</span><span>' + _fmt(fin.damaged_parts_loss || 0) + '</span></div>';
    h += '<div class="row bold border-top"><span>صافي الربح:</span><span>' + _fmt(fin.net_profit || 0) + '</span></div>';
    h += '</div></div>';
  }

  // ملاحظات
  if (notes) {
    h += '<div class="section-box"><div class="section-header">☆ ملاحظات ☆</div><div class="section-content"><div style="font-weight:700;font-size:' + fonts.small + '">' + _esc(notes).replace(/\n/g,'<br>') + '</div></div></div>';
  }

  // الإجمالي
  h += '<div class="total-box"><div class="total-label">☆ إجمالي الإيرادات ☆</div><div class="total-amount">' + _fmt(fin.revenue || 0) + ' ' + currency + '</div></div>';

  // Footer
  h += '<div class="footer"><div class="footer-info">تم التقفيل بواسطة: ' + _esc(userName) + '</div>';
  h += '<div class="barcode">' + _barcode(reportNumber.replace(/[^A-Z0-9]/gi,'').slice(-12)) + '<div class="barcode-num">' + reportNumber + '</div></div>';
  h += ElosBrand.html('<div class="elos-signature"><div class="sig-line">═══════════════════════</div><div class="sig-logo">◆ ELOS ◆</div><div class="sig-text">Powered by ELOS System</div><div class="sig-website">www.elos-system.com</div>') + '</div>';
  h += '</div></body></html>';
  return h;
}

/**
 * معاينة تقرير تقفيل الصيانة بمقاس الطابعة الحرارية مع زر طباعة (عبر printReceiptHTML زي الفواتير)
 */
function showRepairClosingPreview(html, previewTitle) {
  const existing = document.getElementById('repairClosingPreviewModal');
  if (existing) existing.remove();

  const modal = document.createElement('div');
  modal.id = 'repairClosingPreviewModal';
  // z-index أعلى من مودال التقفيل (999999) عشان المعاينة تظهر فوقه مش وراه
  modal.style.cssText = 'position:fixed;top:0;left:0;right:0;bottom:0;background:rgba(0,0,0,0.6);z-index:1000001;display:flex;justify-content:center;align-items:center;padding:20px;';

  modal.innerHTML = '<div style="background:#fff;border-radius:12px;max-width:380px;width:100%;max-height:85vh;display:flex;flex-direction:column;box-shadow:0 25px 80px rgba(0,0,0,0.6);overflow:hidden;">' +
    '<div style="display:flex;justify-content:space-between;align-items:center;padding:14px 18px;background:linear-gradient(135deg,#8b5cf6,#7c3aed);color:white;">' +
    '<span style="font-weight:bold;font-size:16px;">' + (previewTitle || '🖨️ معاينة تقفيل الصيانة') + '</span>' +
    '<button id="closeRepairClosingPreviewBtn" style="background:rgba(255,255,255,0.2);border:none;font-size:20px;cursor:pointer;color:white;width:32px;height:32px;border-radius:50%;display:flex;align-items:center;justify-content:center;">&times;</button>' +
    '</div>' +
    '<div id="repairClosingPreviewArea" style="flex:1;overflow-y:auto;background:#fff;max-height:60vh;"></div>' +
    '<div style="display:flex;gap:12px;padding:14px 18px;background:#f1f5f9;border-top:1px solid #e2e8f0;">' +
    '<button id="backRepairClosingPreviewBtn" style="flex:1;padding:14px;border:none;background:linear-gradient(135deg,#64748b,#475569);color:#fff;border-radius:10px;cursor:pointer;font-size:15px;font-weight:bold;">رجوع</button>' +
    '<button id="confirmRepairClosingPrintBtn" style="flex:2;padding:14px;border:none;background:linear-gradient(135deg,#10b981,#059669);color:#fff;border-radius:10px;cursor:pointer;font-size:15px;font-weight:bold;">🖨️ طباعة الآن</button>' +
    '</div>' +
    '</div>';

  document.body.appendChild(modal);

  const area = document.getElementById('repairClosingPreviewArea');
  const iframe = document.createElement('iframe');
  iframe.style.cssText = 'width:100%;border:none;background:#fff;';
  area.appendChild(iframe);
  const doc = iframe.contentDocument || iframe.contentWindow.document;
  doc.open();
  doc.write(html);
  doc.close();

  const adjustHeight = function() {
    try {
      iframe.style.height = Math.min(doc.body.scrollHeight + 20, 500) + 'px';
    } catch (e) {
      iframe.style.height = '500px';
    }
  };
  iframe.onload = adjustHeight;
  setTimeout(adjustHeight, 100);

  document.getElementById('closeRepairClosingPreviewBtn').onclick = function() { modal.remove(); };
  document.getElementById('backRepairClosingPreviewBtn').onclick = function() { modal.remove(); };
  document.getElementById('confirmRepairClosingPrintBtn').onclick = function() {
    if (typeof printReceiptHTML === 'function') {
      printReceiptHTML(html, '🖨️ تم إرسال التقرير للطابعة');
    } else if (typeof showToast === 'function') {
      showToast('دالة الطباعة غير متاحة', 'error');
    }
    modal.remove();
  };
  modal.onclick = function(e) { if (e.target === modal) modal.remove(); };
}

// ═══════════════════════════════════════════════════════════════
// 🧾 SHIFT DETAILS - تفاصيل الشفت الحالي
// ═══════════════════════════════════════════════════════════════
// نفس نافذة شريط المؤشرات ومودال التقفيل (من آخر تقفيل حتى الآن) — الفرق
// إن ده بيوريك الرقم جاي منين: كل تذكرة، كل دفعة، كل قطعة غيار.
// ═══════════════════════════════════════════════════════════════

let shiftDetailsData = null;
let sdActiveTab = 'collections';
const sdOpenTickets = new Set();

const SD_WALLET_LABELS = { cash: 'كاش', mobile_wallet: 'محفظة', bank: 'بنك' };
const SD_KIND_LABELS = { final: 'تحصيل نهائي', deposit: 'عربون / دفعة', refund: 'مرتجع' };

function sdFmt(n) {
  return window.fmt ? window.fmt(Number(n) || 0, 2) : (Number(n) || 0).toFixed(elosDp());
}

function sdEsc(s) {
  return window.escapeHtml ? window.escapeHtml(s == null ? '' : s) : String(s == null ? '' : s);
}

function sdDateTime(s, withDate) {
  if (!s) return '-';
  const d = new Date(String(s).replace(' ', 'T'));
  if (isNaN(d.getTime())) return String(s);
  const opts = withDate === false
    ? { hour: '2-digit', minute: '2-digit' }
    : { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' };
  return d.toLocaleString('ar-EG-u-nu-latn', opts);
}

function openShiftDetailsModal() {
  const modal = document.getElementById('shiftDetailsModal');
  if (!modal) return;
  modal.classList.add('show');
  sdOpenTickets.clear();
  loadShiftDetails();
}

function closeShiftDetailsModalFn() {
  const modal = document.getElementById('shiftDetailsModal');
  if (modal) modal.classList.remove('show');
}

async function loadShiftDetails() {
  const loading = document.getElementById('sdLoading');
  const errorBox = document.getElementById('sdError');
  const main = document.getElementById('sdMain');

  if (loading) loading.style.display = 'grid';
  if (errorBox) errorBox.style.display = 'none';
  if (main) main.style.display = 'none';

  try {
    const data = await apiRequest('elos-db://repairs/shift-details');
    shiftDetailsData = data;

    const periodLabel = document.getElementById('sdPeriodLabel');
    if (periodLabel) {
      periodLabel.textContent = data.since
        ? `من ${sdDateTime(data.since)} حتى الآن`
        : 'من البداية حتى الآن (مفيش تقفيل سابق)';
    }

    renderShiftDetails();

    if (loading) loading.style.display = 'none';
    if (main) main.style.display = 'block';
    window.refreshLucideIcons?.();
  } catch (error) {
    Logger.error('Failed to load shift details:', error);
    if (loading) loading.style.display = 'none';
    const msgEl = document.getElementById('sdErrorMsg');
    if (msgEl) msgEl.textContent = error?.message || 'فشل تحميل تفاصيل الشفت';
    if (errorBox) errorBox.style.display = 'grid';
    window.refreshLucideIcons?.();
  }
}

function renderShiftDetails() {
  const d = shiftDetailsData;
  if (!d) return;
  const t = d.totals || {};
  const isAdmin = !!d.is_admin;

  // ═══ كروت الملخص ═══
  const bw = t.by_wallet || {};
  const bk = t.by_kind || {};
  const cards = [];

  cards.push(sdCard('wallet', 'تحصيلات الشفت', sdFmt(t.collections) + ' ج.م',
    `${t.payments_count || 0} دفعة على ${t.tickets_count || 0} تذكرة`, 'brand'));
  cards.push(sdCard('bar-chart-3', 'إيراد الشفت', sdFmt(t.revenue) + ' ج.م',
    'الإيراد = المحصّل فعلياً', 'good'));
  cards.push(`
    <div class="sd-card">
      <div class="sd-card-label"><i data-lucide="banknote"></i> توزيع التحصيلات</div>
      <div class="sd-wallets">
        <span><b>كاش</b><span class="sd-num">${sdFmt(bw.cash)}</span></span>
        <span><b>محفظة</b><span class="sd-num">${sdFmt(bw.mobile_wallet)}</span></span>
        <span><b>بنك</b><span class="sd-num">${sdFmt(bw.bank)}</span></span>
      </div>
    </div>`);
  cards.push(sdCard('clipboard-list', 'تذاكر جديدة', String(t.new_tickets_count || 0),
    `بقيمة ${sdFmt(t.new_tickets_value)} ج.م`, ''));
  cards.push(sdCard('check-circle', 'تم التسليم', String(t.delivered_count || 0),
    `ملغاة: ${t.cancelled_count || 0}`, ''));
  if ((t.deferred_count || 0) > 0) {
    cards.push(sdCard('hourglass', 'آجل على العملاء', sdFmt(t.deferred_amount) + ' ج.م',
      `${t.deferred_count} تذكرة مُسلَّمة عليها متبقي`, 'warn'));
  }
  if (isAdmin) {
    cards.push(sdCard('wrench', 'تكلفة قطع الغيار', sdFmt(t.parts_cost) + ' ج.م',
      (t.damaged_parts_loss > 0 ? `منها تالف: ${sdFmt(t.damaged_parts_loss)}` : 'للتذاكر اللي اتحصل منها'), 'bad'));
    cards.push(sdCard('trending-up', 'صافي ربح الشفت', sdFmt(t.net_profit) + ' ج.م',
      'التحصيلات − تكلفة القطع', (t.net_profit || 0) >= 0 ? 'good' : 'bad'));
  }

  const summaryEl = document.getElementById('sdSummary');
  if (summaryEl) summaryEl.innerHTML = cards.join('');

  // ═══ التابات ═══
  const tabs = [
    { key: 'collections', label: 'التحصيلات', icon: 'wallet', count: (d.tickets || []).length },
    { key: 'new', label: 'تذاكر جديدة', icon: 'clipboard-list', count: (d.new_tickets || []).length },
    { key: 'delivered', label: 'تم التسليم', icon: 'check-circle', count: (d.delivered_tickets || []).length }
  ];
  if ((d.deferred_tickets || []).length) {
    tabs.push({ key: 'deferred', label: 'آجل', icon: 'hourglass', count: d.deferred_tickets.length });
  }
  if (isAdmin) {
    const partsCount = (d.tickets || []).reduce((s, x) => s + (x.parts || []).length, 0);
    tabs.push({ key: 'parts', label: 'قطع الغيار', icon: 'wrench', count: partsCount });
    tabs.push({ key: 'profit', label: 'الأرباح', icon: 'trending-up', count: (d.tickets || []).length });
  }
  tabs.push({ key: 'users', label: 'حسب المستخدم', icon: 'user', count: (d.by_user || []).length });
  if ((d.shift_payouts || []).length) {
    tabs.push({ key: 'payouts', label: 'المصروف من اليومية', icon: 'banknote', count: d.shift_payouts.length });
  }

  if (!tabs.some(x => x.key === sdActiveTab)) sdActiveTab = 'collections';

  const tabsEl = document.getElementById('sdTabs');
  if (tabsEl) {
    tabsEl.innerHTML = tabs.map(tab => `
      <button type="button" class="sd-tab ${tab.key === sdActiveTab ? 'active' : ''}" data-sd-tab="${tab.key}" onclick="sdSwitchTab('${tab.key}')">
        <i data-lucide="${tab.icon}" style="width:14px;height:14px;"></i>
        <span>${tab.label}</span>
        <span class="sd-tab-count">${tab.count}</span>
      </button>
    `).join('');
  }

  sdRenderTabBody();
}

function sdCard(icon, label, value, sub, tone) {
  return `
    <div class="sd-card ${tone ? 'sd-card--' + tone : ''}">
      <div class="sd-card-label"><i data-lucide="${icon}"></i> ${label}</div>
      <div class="sd-card-value sd-num">${value}</div>
      ${sub ? `<div class="sd-card-sub">${sub}</div>` : ''}
    </div>`;
}

function sdSwitchTab(key) {
  sdActiveTab = key;
  document.querySelectorAll('#sdTabs .sd-tab').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.sdTab === key);
  });
  sdRenderTabBody();
}

function sdRenderTabBody() {
  const body = document.getElementById('sdTabBody');
  if (!body || !shiftDetailsData) return;

  const renderers = {
    collections: sdRenderCollections,
    new: sdRenderNewTickets,
    delivered: sdRenderDelivered,
    deferred: sdRenderDeferred,
    parts: sdRenderParts,
    profit: sdRenderProfit,
    users: sdRenderUsers,
    payouts: sdRenderPayouts
  };
  body.innerHTML = (renderers[sdActiveTab] || sdRenderCollections)();
  window.refreshLucideIcons?.();
}

function sdEmpty(msg) {
  return `<div class="sd-empty"><i data-lucide="inbox" style="width:26px;height:26px;"></i><div style="margin-top:6px;">${msg}</div></div>`;
}

// ═══ تاب التحصيلات: صف لكل تذكرة + صف مخفي بكل دفعاتها ═══
function sdRenderCollections() {
  const d = shiftDetailsData;
  const list = d.tickets || [];
  if (!list.length) return sdEmpty('مفيش أي تحصيل في الشفت ده لحد دلوقتي');

  const rows = list.map(t => {
    const isOpen = sdOpenTickets.has(t.id);
    const paymentsRows = (t.payments || []).map(p => `
      <tr>
        <td class="sd-time sd-muted">${sdDateTime(p.created_at, false)}</td>
        <td><span class="sd-chip sd-chip--${p.effective_kind}">${SD_KIND_LABELS[p.effective_kind] || p.kind}</span></td>
        <td>${SD_WALLET_LABELS[p.wallet_type] || p.wallet_type || '-'}</td>
        <td class="sd-num ${p.kind === 'refund' ? 'sd-bad' : 'sd-good'}">${p.kind === 'refund' ? '−' : ''}${sdFmt(p.amount)}</td>
        <td class="sd-muted">${sdEsc(p.created_by || '-')}</td>
        <td class="sd-muted">${sdEsc(p.note || '')}</td>
      </tr>`).join('');

    return `
      <tr class="sd-row-main ${isOpen ? 'open' : ''}" onclick="sdToggleTicket(${t.id})">
        <td><span class="sd-caret">▸</span> #${sdEsc(t.ticket_no || t.id)}</td>
        <td>${sdEsc(t.customer_name || '-')}</td>
        <td class="sd-muted">${sdEsc(t.device || '-')}</td>
        <td><span class="sd-chip">${sdEsc(getStatusLabel(t.status))}</span></td>
        <td class="sd-num">${(t.payments || []).length}</td>
        <td class="sd-num ${(t.collected || 0) < 0 ? 'sd-bad' : 'sd-good'}"><strong>${sdFmt(t.collected)}</strong></td>
        <td class="sd-num sd-muted">${sdFmt(t.effective_cost)}</td>
        <td class="sd-num ${(t.remaining || 0) > 0.001 ? 'sd-warn' : 'sd-muted'}">${sdFmt(t.remaining)}</td>
      </tr>
      <tr class="sd-sub-row" id="sdSub${t.id}" style="display:${isOpen ? 'table-row' : 'none'};">
        <td colspan="8">
          <table class="sd-sub-table">
            <thead><tr><th>الوقت</th><th>النوع</th><th>المحفظة</th><th>المبلغ</th><th>المستخدم</th><th>ملاحظة</th></tr></thead>
            <tbody>${paymentsRows}</tbody>
          </table>
        </td>
      </tr>`;
  }).join('');

  const totalCollected = list.reduce((s, t) => s + (t.collected || 0), 0);
  return `
    <div class="sd-table-wrap">
      <table class="sd-table">
        <thead>
          <tr>
            <th>التذكرة</th><th>العميل</th><th>${repairDeviceWord()}</th><th>الحالة</th>
            <th>دفعات</th><th>محصّل في الشفت</th><th>إجمالي التذكرة</th><th>المتبقي</th>
          </tr>
        </thead>
        <tbody>${rows}</tbody>
        <tfoot>
          <tr>
            <td colspan="5">الإجمالي — ${list.length} تذكرة</td>
            <td class="sd-num sd-good">${sdFmt(totalCollected)}</td>
            <td colspan="2"></td>
          </tr>
        </tfoot>
      </table>
    </div>
    <div class="sd-card-sub" style="margin-top:8px;">اضغط على أي تذكرة عشان تشوف دفعاتها بالتفصيل.</div>`;
}

function sdToggleTicket(id) {
  const row = document.getElementById('sdSub' + id);
  if (!row) return;
  const isOpen = row.style.display !== 'none';
  row.style.display = isOpen ? 'none' : 'table-row';
  if (isOpen) sdOpenTickets.delete(id); else sdOpenTickets.add(id);
  const mainRow = row.previousElementSibling;
  if (mainRow) mainRow.classList.toggle('open', !isOpen);
}

// ═══ تاب التذاكر الجديدة ═══
function sdRenderNewTickets() {
  const list = shiftDetailsData.new_tickets || [];
  if (!list.length) return sdEmpty('مفيش تذاكر اتفتحت في الشفت ده');

  const rows = list.map(t => `
    <tr>
      <td>#${sdEsc(t.ticket_no || t.id)}</td>
      <td class="sd-time sd-muted">${sdDateTime(t.created_at, false)}</td>
      <td>${sdEsc(t.customer_name || '-')}</td>
      <td class="sd-muted">${sdEsc(t.device || '-')}</td>
      <td class="sd-muted">${sdEsc(t.assigned_tech_name || '-')}</td>
      <td><span class="sd-chip">${sdEsc(getStatusLabel(t.status))}</span></td>
      <td class="sd-num">${sdFmt(t.effective_cost)}</td>
      <td class="sd-num sd-good">${sdFmt(t.paid)}</td>
      <td class="sd-num ${(t.remaining || 0) > 0.001 ? 'sd-warn' : 'sd-muted'}">${sdFmt(t.remaining)}</td>
      <td class="sd-muted">${sdEsc(t.created_by || '-')}</td>
    </tr>`).join('');

  const sum = k => list.reduce((s, t) => s + (t[k] || 0), 0);
  return `
    <div class="sd-table-wrap">
      <table class="sd-table">
        <thead>
          <tr>
            <th>التذكرة</th><th>الوقت</th><th>العميل</th><th>${repairDeviceWord()}</th><th>الفني</th>
            <th>الحالة</th><th>قيمة التذكرة</th><th>مدفوع</th><th>متبقي</th><th>بواسطة</th>
          </tr>
        </thead>
        <tbody>${rows}</tbody>
        <tfoot>
          <tr>
            <td colspan="6">الإجمالي — ${list.length} تذكرة</td>
            <td class="sd-num">${sdFmt(sum('effective_cost'))}</td>
            <td class="sd-num sd-good">${sdFmt(sum('paid'))}</td>
            <td class="sd-num sd-warn">${sdFmt(sum('remaining'))}</td>
            <td></td>
          </tr>
        </tfoot>
      </table>
    </div>
    <div class="sd-card-sub" style="margin-top:8px;">دي قيمة الشغل اللي دخل في الشفت — مش بالضرورة اتحصل كله.</div>`;
}

// ═══ تاب التسليمات ═══
function sdRenderDelivered() {
  const list = shiftDetailsData.delivered_tickets || [];
  if (!list.length) return sdEmpty('مفيش أجهزة اتسلّمت في الشفت ده');
  return sdDeliveredTable(list, 'الإجمالي');
}

function sdRenderDeferred() {
  const list = shiftDetailsData.deferred_tickets || [];
  if (!list.length) return sdEmpty('مفيش تذاكر آجلة في الشفت ده');
  return sdDeliveredTable(list, 'إجمالي الآجل') +
    `<div class="sd-card-sub" style="margin-top:8px;">تذاكر اتسلّمت للعميل ولسه عليها متبقي — بتفضل دين على حساب العميل.</div>`;
}

function sdDeliveredTable(list, footLabel) {
  const rows = list.map(t => `
    <tr>
      <td>#${sdEsc(t.ticket_no || t.id)}</td>
      <td class="sd-time sd-muted">${sdDateTime(t.delivered_at, false)}</td>
      <td>${sdEsc(t.customer_name || '-')}</td>
      <td class="sd-muted">${sdEsc(t.device || '-')}</td>
      <td><span class="sd-chip">${sdEsc(getStatusLabel(t.status))}</span></td>
      <td class="sd-num">${sdFmt(t.effective_cost)}</td>
      <td class="sd-num sd-good">${sdFmt(t.paid)}</td>
      <td class="sd-num ${(t.remaining || 0) > 0.001 ? 'sd-warn' : 'sd-muted'}">${sdFmt(t.remaining)}</td>
    </tr>`).join('');

  const sum = k => list.reduce((s, t) => s + (t[k] || 0), 0);
  return `
    <div class="sd-table-wrap">
      <table class="sd-table">
        <thead>
          <tr>
            <th>التذكرة</th><th>وقت التسليم</th><th>العميل</th><th>${repairDeviceWord()}</th>
            <th>الحالة</th><th>قيمة التذكرة</th><th>مدفوع</th><th>متبقي</th>
          </tr>
        </thead>
        <tbody>${rows}</tbody>
        <tfoot>
          <tr>
            <td colspan="5">${footLabel} — ${list.length} تذكرة</td>
            <td class="sd-num">${sdFmt(sum('effective_cost'))}</td>
            <td class="sd-num sd-good">${sdFmt(sum('paid'))}</td>
            <td class="sd-num sd-warn">${sdFmt(sum('remaining'))}</td>
          </tr>
        </tfoot>
      </table>
    </div>`;
}

// ═══ تاب قطع الغيار (مدير) ═══
function sdRenderParts() {
  const tickets = shiftDetailsData.tickets || [];
  const rows = [];
  tickets.forEach(t => {
    (t.parts || []).forEach(p => {
      rows.push(`
        <tr>
          <td>${sdEsc(p.part_name)}</td>
          <td>#${sdEsc(t.ticket_no || t.id)}</td>
          <td class="sd-muted">${sdEsc(t.customer_name || '-')}</td>
          <td class="sd-num">${window.fmt ? window.fmt(p.qty, 0) : p.qty}</td>
          <td class="sd-num">${sdFmt(p.unit_cost)}</td>
          <td class="sd-num sd-bad">${sdFmt(p.total)}</td>
          <td>${p.status === 'damaged' ? '<span class="sd-chip sd-chip--damaged">تالفة</span>' : '<span class="sd-chip">مستهلكة</span>'}</td>
        </tr>`);
    });
  });

  if (!rows.length) return sdEmpty('مفيش قطع غيار متسجلة على تذاكر الشفت ده');

  const t = shiftDetailsData.totals || {};
  return `
    <div class="sd-table-wrap">
      <table class="sd-table">
        <thead>
          <tr><th>القطعة</th><th>التذكرة</th><th>العميل</th><th>الكمية</th><th>تكلفة الوحدة</th><th>الإجمالي</th><th>الحالة</th></tr>
        </thead>
        <tbody>${rows.join('')}</tbody>
        <tfoot>
          <tr>
            <td colspan="5">إجمالي تكلفة القطع${(t.damaged_parts_loss || 0) > 0 ? ` (منها تالف ${sdFmt(t.damaged_parts_loss)})` : ''}</td>
            <td class="sd-num sd-bad">${sdFmt(t.parts_cost)}</td>
            <td></td>
          </tr>
        </tfoot>
      </table>
    </div>
    <div class="sd-card-sub" style="margin-top:8px;">القطع المستهلكة على التذاكر اللي اتحصل منها فلوس في الشفت — القطع المحجوزة لسه متتحسبش.</div>`;
}

// ═══ تاب الأرباح (مدير) ═══
function sdRenderProfit() {
  const list = shiftDetailsData.tickets || [];
  if (!list.length) return sdEmpty('مفيش حركة مالية في الشفت ده');

  const rows = list.map(t => `
    <tr>
      <td>#${sdEsc(t.ticket_no || t.id)}</td>
      <td>${sdEsc(t.customer_name || '-')}</td>
      <td class="sd-muted">${sdEsc(t.device || '-')}</td>
      <td class="sd-muted">${sdEsc(t.assigned_tech_name || '-')}</td>
      <td class="sd-num sd-good">${sdFmt(t.collected)}</td>
      <td class="sd-num sd-bad">${sdFmt(t.parts_cost)}</td>
      <td class="sd-num ${(t.profit || 0) >= 0 ? 'sd-good' : 'sd-bad'}"><strong>${sdFmt(t.profit)}</strong></td>
    </tr>`).join('');

  const t = shiftDetailsData.totals || {};
  return `
    <div class="sd-table-wrap">
      <table class="sd-table">
        <thead>
          <tr><th>التذكرة</th><th>العميل</th><th>${repairDeviceWord()}</th><th>الفني</th><th>محصّل</th><th>تكلفة القطع</th><th>صافي</th></tr>
        </thead>
        <tbody>${rows}</tbody>
        <tfoot>
          <tr>
            <td colspan="4">الإجمالي</td>
            <td class="sd-num sd-good">${sdFmt(t.collections)}</td>
            <td class="sd-num sd-bad">${sdFmt(t.parts_cost)}</td>
            <td class="sd-num ${(t.net_profit || 0) >= 0 ? 'sd-good' : 'sd-bad'}">${sdFmt(t.net_profit)}</td>
          </tr>
        </tfoot>
      </table>
    </div>
    <div class="sd-card-sub" style="margin-top:8px;">الربح هنا = المحصّل − تكلفة القطع. حوافز الفنيين والمصروفات مش داخلة في الرقم ده.</div>`;
}

// ═══ تاب المستخدمين ═══
function sdRenderUsers() {
  const list = shiftDetailsData.by_user || [];
  if (!list.length) return sdEmpty('مفيش تحصيلات في الشفت ده');

  const rows = list.map(u => `
    <tr>
      <td>${sdEsc(u.user)}</td>
      <td class="sd-num">${u.count}</td>
      <td class="sd-num ${u.amount < 0 ? 'sd-bad' : 'sd-good'}">${sdFmt(u.amount)}</td>
    </tr>`).join('');

  const total = list.reduce((s, u) => s + (u.amount || 0), 0);
  return `
    <div class="sd-table-wrap">
      <table class="sd-table">
        <thead><tr><th>المستخدم</th><th>عدد الدفعات</th><th>إجمالي المحصّل</th></tr></thead>
        <tbody>${rows}</tbody>
        <tfoot><tr><td>الإجمالي</td><td class="sd-num">${list.reduce((s, u) => s + (u.count || 0), 0)}</td><td class="sd-num sd-good">${sdFmt(total)}</td></tr></tfoot>
      </table>
    </div>`;
}

// ═══ المصروف من اليومية: مصروف / عمولة / تمويل / سداد مورد ═══
function sdPayoutInfo(x) {
  const sub = x.sub_type;
  if (sub === 'repair_tech_commission') return { icon: '🤝', kind: 'عمولة فني', text: x.description || 'عمولة فني', fund: false };
  if (sub === 'repair_shift_fund') return { icon: '🏦', kind: 'تمويل من الخزينة', text: x.description || 'تمويل من الخزينة الرئيسية', fund: true };
  if (sub === 'repair_shift_supplier_payment') return { icon: '🏭', kind: 'سداد مورد', text: /^سداد/.test(x.description || '') ? x.description : 'سداد مورد: ' + (x.description || ''), fund: false };
  return { icon: '💸', kind: 'مصروف', text: (x.category || 'مصروف') + (x.description ? ' — ' + x.description : ''), fund: false };
}

function sdPayoutTotalsRows() {
  const t = (shiftDetailsData && shiftDetailsData.totals) || {};
  return [
    ['💸 مصروفات الشفت', t.shift_expenses_total],
    ['🤝 عمولات فنيين', t.commissions_paid_total],
    ['🏭 سداد موردين', t.supplier_payments_total],
    ['🏦 تمويل من الخزينة (+)', t.shift_funds_total]
  ];
}

function sdRenderPayouts() {
  const list = shiftDetailsData.shift_payouts || [];
  if (!list.length) return sdEmpty('مفيش صرف من اليومية في الشفت ده');
  const t = shiftDetailsData.totals || {};
  const rows = list.map(x => {
    const p = sdPayoutInfo(x);
    return `
    <tr>
      <td class="sd-time sd-muted">${sdDateTime(x.created_at, false)}</td>
      <td>${p.icon} ${sdEsc(p.kind)}</td>
      <td>${sdEsc(p.text)}</td>
      <td class="sd-num ${p.fund ? 'sd-good' : 'sd-bad'}">${p.fund ? '+' : '−'}${sdFmt(x.amount)}</td>
    </tr>`;
  }).join('');
  const totals = sdPayoutTotalsRows().filter(r => Number(r[1]) > 0.001).map(r =>
    `<tr><td colspan="3">${r[0]}</td><td class="sd-num">${sdFmt(r[1])}</td></tr>`).join('');
  return `
    <div class="sd-table-wrap">
      <table class="sd-table">
        <thead><tr><th>الوقت</th><th>النوع</th><th>البيان</th><th>المبلغ</th></tr></thead>
        <tbody>${rows}</tbody>
        <tfoot>${totals}<tr><td colspan="3">المتوقع في الدرج</td><td class="sd-num ${(t.expected_cash_in_drawer || 0) >= 0 ? 'sd-good' : 'sd-bad'}">${sdFmt(t.expected_cash_in_drawer)}</td></tr></tfoot>
      </table>
    </div>`;
}

// ═══ طباعة تقرير تفاصيل الشفت (حراري — نفس ستايل تقرير التقفيل) ═══
function printShiftDetailsReport() {
  if (!shiftDetailsData) {
    if (typeof showToast === 'function') showToast('لا توجد بيانات للطباعة', 'error');
    return;
  }
  const html = buildShiftDetailsReportHTML();
  showRepairClosingPreview(html, '🧾 معاينة تفاصيل الشفت');
}

function buildShiftDetailsReportHTML() {
  const settings = JSON.parse(localStorage.getItem('appSettings') || '{}');
  const d = shiftDetailsData || {};
  const t = d.totals || {};
  const bw = t.by_wallet || {};
  const bk = t.by_kind || {};
  const isAdmin = !!d.is_admin;

  const paperWidth = settings.printerPaperWidth === '58' ? '54mm' : '76mm';
  const fontSizes = {
    small:  { title: '16px', header: '13px', normal: '11px', small: '10px' },
    normal: { title: '18px', header: '14px', normal: '12px', small: '11px' },
    large:  { title: '20px', header: '16px', normal: '14px', small: '12px' },
    xlarge: { title: '24px', header: '19px', normal: '17px', small: '14px' }
  };
  const fonts = fontSizes[settings.printerFontSize] || fontSizes.normal;

  const now = new Date();
  const dateStr = now.toLocaleDateString('ar-EG-u-nu-latn', { year: 'numeric', month: 'long', day: 'numeric' });
  const timeStr = now.toLocaleTimeString('ar-EG-u-nu-latn', { hour: '2-digit', minute: '2-digit' });
  const userName = (window.currentUser && window.currentUser.username) || 'النظام';
  const periodStr = d.since ? ('من ' + sdDateTime(d.since) + ' حتى الآن') : 'من البداية حتى الآن';
  const reportNumber = 'SD-' + now.getFullYear() + String(now.getMonth() + 1).padStart(2, '0') + String(now.getDate()).padStart(2, '0') +
    '-' + String(now.getHours()).padStart(2, '0') + String(now.getMinutes()).padStart(2, '0');

  let h = '<!DOCTYPE html><html dir="rtl" lang="ar"><head><meta charset="UTF-8"><title>تفاصيل الشفت</title><style>';
  h += '*{margin:0;padding:0;box-sizing:border-box}';
  h += '@page{margin:0}';
  h += 'body{font-family:Arial,Tahoma,sans-serif;width:' + paperWidth + ';max-width:' + paperWidth + ';margin:0 auto;padding:2mm 6mm;background:#fff;color:#000;font-size:' + fonts.normal + ';line-height:1.3;font-weight:700;-webkit-print-color-adjust:exact;print-color-adjust:exact}';
  h += '@media print{body{width:100%;max-width:100%;margin:0}}';
  h += '.header{text-align:center;padding-bottom:2mm;border-bottom:0.8mm double #000;margin-bottom:2mm}';
  h += '.logo{max-width:18mm;max-height:18mm;margin:0 auto 1mm;display:block}';
  h += '.shop-name{font-size:' + fonts.title + ';font-weight:900}';
  h += '.title-box{background:#000;color:#fff;padding:2.5mm;text-align:center;font-weight:900;font-size:' + fonts.header + ';margin:2mm 0}';
  h += '.info-box{border:0.4mm solid #000;padding:2mm;margin-bottom:2mm}';
  h += '.info-row{display:flex;justify-content:space-between;font-weight:700;font-size:' + fonts.small + ';padding:0.5mm 0}';
  h += '.info-row.bold{font-weight:900;font-size:' + fonts.normal + '}';
  h += '.section-box{border:0.4mm solid #000;margin-bottom:2mm}';
  h += '.section-header{background:#000;color:#fff;padding:1.5mm;font-weight:900;text-align:center;font-size:' + fonts.normal + '}';
  h += '.section-content{padding:2mm}';
  h += '.row{display:flex;justify-content:space-between;font-weight:700;font-size:' + fonts.small + ';padding:1mm 0}';
  h += '.row.bold{font-weight:900;font-size:' + fonts.normal + '}';
  h += '.row.border-top{border-top:0.4mm solid #000;margin-top:1mm;padding-top:2mm}';
  h += '.tk{border-bottom:0.3mm dashed #000;padding:1.5mm 0}';
  h += '.tk:last-child{border-bottom:none}';
  h += '.tk-head{display:flex;justify-content:space-between;font-weight:900;font-size:' + fonts.small + '}';
  h += '.tk-sub{font-size:9px;font-weight:700;color:#222;padding-right:2mm}';
  h += '.tk-sub .l{display:flex;justify-content:space-between}';
  h += '.total-box{background:#000;color:#fff;padding:4mm 2mm;text-align:center;margin:2mm 0}';
  h += '.total-label{font-size:' + fonts.header + ';font-weight:900}';
  h += '.total-amount{font-size:' + fonts.title + ';font-weight:900;margin-top:1mm}';
  h += '.footer{text-align:center;padding-top:2mm;border-top:0.8mm double #000;margin-top:2mm}';
  h += '.footer-info{font-size:' + fonts.small + ';font-weight:700}';
  h += '</style></head><body>';

  // Header
  h += '<div class="header">';
  if (settings.companyLogo) h += '<img src="' + settings.companyLogo + '" class="logo" />';
  h += '<div class="shop-name">' + sdEsc(settings.companyName || (typeof getShopName === 'function' ? getShopName() : '') || ElosBrand.fallback()) + '</div>';
  h += '</div>';

  h += '<div class="title-box">☆ تفاصيل الشفت الحالي ☆</div>';

  h += '<div class="info-box">';
  h += '<div class="info-row bold"><span>رقم التقرير:</span><span>' + reportNumber + '</span></div>';
  h += '<div class="info-row"><span>التاريخ:</span><span>' + dateStr + '</span></div>';
  h += '<div class="info-row"><span>الوقت:</span><span>' + timeStr + '</span></div>';
  h += '<div class="info-row"><span>المستخدم:</span><span>' + sdEsc(userName) + '</span></div>';
  h += '<div class="info-row" style="justify-content:center;margin-top:1mm">' + sdEsc(periodStr) + '</div>';
  h += '</div>';

  // ملخص
  h += '<div class="section-box"><div class="section-header">☆ الملخص ☆</div><div class="section-content">';
  h += '<div class="row bold"><span>التحصيلات:</span><span>' + sdFmt(t.collections) + '</span></div>';
  h += '<div class="row"><span>عدد الدفعات:</span><span>' + (t.payments_count || 0) + '</span></div>';
  h += '<div class="row"><span>تذاكر اتحصل منها:</span><span>' + (t.tickets_count || 0) + '</span></div>';
  h += '<div class="row border-top"><span>تذاكر جديدة:</span><span>' + (t.new_tickets_count || 0) + ' بقيمة ' + sdFmt(t.new_tickets_value) + '</span></div>';
  h += '<div class="row"><span>تم التسليم:</span><span>' + (t.delivered_count || 0) + '</span></div>';
  h += '<div class="row"><span>ملغاة:</span><span>' + (t.cancelled_count || 0) + '</span></div>';
  if ((t.deferred_count || 0) > 0) {
    h += '<div class="row"><span>آجل على العملاء:</span><span>' + sdFmt(t.deferred_amount) + ' (' + t.deferred_count + ')</span></div>';
  }
  h += '<div class="row border-top"><span>كاش:</span><span>' + sdFmt(bw.cash) + '</span></div>';
  h += '<div class="row"><span>محفظة:</span><span>' + sdFmt(bw.mobile_wallet) + '</span></div>';
  h += '<div class="row"><span>بنك:</span><span>' + sdFmt(bw.bank) + '</span></div>';
  if (bk.final_count) h += '<div class="row border-top"><span>تحصيل نهائي (' + bk.final_count + '):</span><span>' + sdFmt(bk.final) + '</span></div>';
  if (bk.deposit_count) h += '<div class="row"><span>عربونات/دفعات (' + bk.deposit_count + '):</span><span>' + sdFmt(bk.deposit) + '</span></div>';
  if (bk.refund_count) h += '<div class="row"><span>مستردات (' + bk.refund_count + '):</span><span>-' + sdFmt(bk.refund) + '</span></div>';
  h += '</div></div>';

  // تفصيل التحصيلات لكل تذكرة
  const tickets = d.tickets || [];
  if (tickets.length) {
    h += '<div class="section-box"><div class="section-header">☆ التحصيلات بالتفصيل ☆</div><div class="section-content">';
    tickets.forEach(tk => {
      h += '<div class="tk">';
      h += '<div class="tk-head"><span>#' + sdEsc(tk.ticket_no || tk.id) + ' — ' + sdEsc(tk.customer_name || '') + '</span><span>' + sdFmt(tk.collected) + '</span></div>';
      if (tk.device) h += '<div class="tk-sub">' + sdEsc(tk.device) + '</div>';
      h += '<div class="tk-sub">';
      (tk.payments || []).forEach(p => {
        h += '<div class="l"><span>' + sdDateTime(p.created_at, false) + ' · ' + (SD_KIND_LABELS[p.effective_kind] || p.kind) +
          ' · ' + (SD_WALLET_LABELS[p.wallet_type] || p.wallet_type || '') + '</span><span>' +
          (p.kind === 'refund' ? '-' : '') + sdFmt(p.amount) + '</span></div>';
      });
      if ((tk.remaining || 0) > 0.001) {
        h += '<div class="l"><span>متبقي على التذكرة</span><span>' + sdFmt(tk.remaining) + '</span></div>';
      }
      h += '</div></div>';
    });
    h += '</div></div>';
  }

  // تذاكر جديدة
  const newTickets = d.new_tickets || [];
  if (newTickets.length) {
    h += '<div class="section-box"><div class="section-header">☆ تذاكر اتفتحت في الشفت ☆</div><div class="section-content">';
    newTickets.forEach(tk => {
      h += '<div class="tk"><div class="tk-head"><span>#' + sdEsc(tk.ticket_no || tk.id) + ' — ' + sdEsc(tk.customer_name || '') + '</span><span>' + sdFmt(tk.effective_cost) + '</span></div>';
      h += '<div class="tk-sub"><div class="l"><span>' + sdDateTime(tk.created_at, false) + ' · ' + sdEsc(tk.device || '') + '</span><span>مدفوع ' + sdFmt(tk.paid) + ' / متبقي ' + sdFmt(tk.remaining) + '</span></div></div></div>';
    });
    h += '</div></div>';
  }

  // المصروف من اليومية
  const payoutLines = d.shift_payouts || [];
  if (payoutLines.length) {
    h += '<div class="section-box"><div class="section-header">☆ المصروف من اليومية ☆</div><div class="section-content">';
    payoutLines.forEach(x => {
      const p = sdPayoutInfo(x);
      h += '<div class="row"><span>' + p.icon + ' ' + sdEsc(p.kind) + ' — ' + sdEsc(p.text) + '</span><span>' + (p.fund ? '+' : '-') + sdFmt(x.amount) + '</span></div>';
    });
    sdPayoutTotalsRows().filter(r => Number(r[1]) > 0.001).forEach((r, i) => {
      h += '<div class="row' + (i === 0 ? ' border-top' : '') + '"><span>' + r[0] + ':</span><span>' + sdFmt(r[1]) + '</span></div>';
    });
    h += '<div class="row bold border-top"><span>المتوقع في الدرج:</span><span>' + sdFmt(t.expected_cash_in_drawer) + '</span></div>';
    h += '</div></div>';
  }

  // قطع الغيار + الأرباح (مدير)
  if (isAdmin) {
    const partLines = [];
    tickets.forEach(tk => (tk.parts || []).forEach(p => partLines.push({ tk, p })));
    if (partLines.length) {
      h += '<div class="section-box"><div class="section-header">☆ قطع الغيار ☆</div><div class="section-content">';
      partLines.forEach(({ tk, p }) => {
        h += '<div class="row"><span>' + sdEsc(p.part_name) + ' ×' + p.qty + (p.status === 'damaged' ? ' (تالفة)' : '') + ' — #' + sdEsc(tk.ticket_no || tk.id) + '</span><span>' + sdFmt(p.total) + '</span></div>';
      });
      h += '<div class="row bold border-top"><span>إجمالي تكلفة القطع:</span><span>' + sdFmt(t.parts_cost) + '</span></div>';
      if ((t.damaged_parts_loss || 0) > 0) h += '<div class="row"><span>منها قطع تالفة:</span><span>' + sdFmt(t.damaged_parts_loss) + '</span></div>';
      h += '</div></div>';
    }

    if (tickets.length) {
      h += '<div class="section-box"><div class="section-header">☆ الأرباح لكل تذكرة ☆</div><div class="section-content">';
      tickets.forEach(tk => {
        h += '<div class="row"><span>#' + sdEsc(tk.ticket_no || tk.id) + ' (محصّل ' + sdFmt(tk.collected) + ' − قطع ' + sdFmt(tk.parts_cost) + ')</span><span>' + sdFmt(tk.profit) + '</span></div>';
      });
      h += '</div></div>';
    }

    h += '<div class="total-box"><div class="total-label">صافي ربح الشفت</div><div class="total-amount">' + sdFmt(t.net_profit) + ' ' + (settings.currency || 'ج.م') + '</div></div>';
  } else {
    h += '<div class="total-box"><div class="total-label">إجمالي تحصيلات الشفت</div><div class="total-amount">' + sdFmt(t.collections) + ' ' + (settings.currency || 'ج.م') + '</div></div>';
  }

  h += '<div class="footer"><div class="footer-info">تقرير عرض فقط — مش تقفيل. التقفيل من زر «تقفيل اليومية».</div></div>';
  h += '</body></html>';
  return h;
}

// ═══════════════════════════════════════════════════════════════
// 📋 REPAIR DAY REPORT - تقرير الصيانة: اللي اتصلحت واللي ما اتصلحتش في يوم
// ═══════════════════════════════════════════════════════════════
// «اليوم» = يوم ما التذكرة اتحسمت (بقت جاهزة/اتسلمت أو اتقرر إنها مش هتتصلح).
// قراءة بس من elos-db://repairs/day-report — مفيش تكلفة ولا ربح في الرد.
// ═══════════════════════════════════════════════════════════════

let repairDayReportData = null;
let rrDay = '';
let rrActiveTab = 'repaired';
let rrLoadSeq = 0;

const RR_RESULT_LABELS = {
  repaired: 'تم التصليح', not_repaired: 'لم يتم التصليح', refused: 'العميل رفض الإصلاح',
  cancelled: 'ملغي', refunded: 'مسترد'
};

function rrFmtDay(d) {
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}

function rrToday() { return rrFmtDay(new Date()); }

function rrShiftDay(delta) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(rrDay || '');
  if (!m) return rrToday();
  return rrFmtDay(new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + delta));
}

function rrDayLabel(day) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day || '');
  if (!m) return day || '';
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return d.toLocaleDateString('ar-EG-u-nu-latn', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' });
}

function rrResultLabel(r) {
  const map = (typeof REPAIR_RESULT_LABEL !== 'undefined' && REPAIR_RESULT_LABEL) || {};
  return RR_RESULT_LABELS[r] || map[r] || r || '-';
}

function rrStatusLabel(row) {
  if (Number(row.cancel_pending) === 1) return 'ملغي — بانتظار التسليم';
  const l = { ready: 'جاهز للتسليم', delivered: 'تم التسليم', cancelled: 'ملغي', refunded: 'مسترد' };
  return l[row.status] || getStatusLabel(row.status);
}

function rrDevice(row) {
  return [row.device_brand, row.device_model].filter(Boolean).join(' ') || row.device_category || '-';
}

function rrBranchesCount(d) {
  return new Set([...(d.repaired || []), ...(d.not_repaired || [])].map(r => r.branch_id)).size;
}

function openRepairDayReportModal() {
  const modal = document.getElementById('repairDayReportModal');
  if (!modal) return;
  modal.classList.add('show');
  rrDay = rrToday();
  rrActiveTab = 'repaired';
  loadRepairDayReport();
}

function closeRepairDayReportModal() {
  const modal = document.getElementById('repairDayReportModal');
  if (modal) modal.classList.remove('show');
}

function rrSetDay(day) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day || '')) return;
  rrDay = day;
  loadRepairDayReport();
}

async function loadRepairDayReport() {
  const loading = document.getElementById('rrLoading');
  const errorBox = document.getElementById('rrError');
  const main = document.getElementById('rrMain');
  const input = document.getElementById('rrDayInput');
  if (!rrDay) rrDay = rrToday();
  if (input) input.value = rrDay;

  if (loading) loading.style.display = 'grid';
  if (errorBox) errorBox.style.display = 'none';
  if (main) main.style.display = 'none';

  const seq = ++rrLoadSeq;
  try {
    const data = await apiRequest('elos-db://repairs/day-report?date=' + encodeURIComponent(rrDay));
    if (seq !== rrLoadSeq) return; // المستخدم غيّر اليوم قبل ما الرد يوصل
    repairDayReportData = data;
    renderRepairDayReport();
    if (loading) loading.style.display = 'none';
    if (main) main.style.display = 'block';
    window.refreshLucideIcons?.();
  } catch (error) {
    if (seq !== rrLoadSeq) return;
    Logger.error('Failed to load repair day report:', error);
    repairDayReportData = null;
    if (loading) loading.style.display = 'none';
    const msgEl = document.getElementById('rrErrorMsg');
    if (msgEl) msgEl.textContent = error?.message || 'فشل تحميل تقرير الصيانة';
    if (errorBox) errorBox.style.display = 'grid';
    window.refreshLucideIcons?.();
  }
}

function renderRepairDayReport() {
  const d = repairDayReportData;
  if (!d) return;
  const s = d.summary || {};
  const by = s.not_repaired_by_result || {};

  const splits = ['not_repaired', 'refused', 'cancelled', 'refunded']
    .filter(k => Number(by[k]) > 0)
    .map(k => `${sdEsc(rrResultLabel(k))}: ${Number(by[k])}`).join(' · ');

  const cards = [
    sdCard('check-circle', 'اتصلحت', String(s.repaired_count || 0), 'أجهزة اتحسمت كمصلّحة في اليوم ده', 'good'),
    sdCard('x-circle', 'ما اتصلحتش', String(s.not_repaired_count || 0), splits, (s.not_repaired_count || 0) > 0 ? 'bad' : ''),
    sdCard('banknote', 'إجمالي اللي اتصلحت', sdFmt(s.repaired_total) + ' ج.م', '', 'brand'),
    sdCard('wallet', 'المحصّل', sdFmt(s.repaired_paid) + ' ج.م', '', 'good'),
    sdCard('hourglass', 'المتبقي', sdFmt(s.repaired_remaining) + ' ج.م', '', (s.repaired_remaining || 0) > 0.001 ? 'warn' : '')
  ];
  const summaryEl = document.getElementById('rrSummary');
  if (summaryEl) {
    summaryEl.innerHTML = cards.join('') +
      `<div class="sd-card-sub" style="grid-column:1/-1;">لسه تحت الصيانة: ${Number(s.still_in_repair_count) || 0}</div>`;
  }

  const tabs = [
    { key: 'repaired', label: 'اتصلحت', icon: 'check-circle', count: (d.repaired || []).length },
    { key: 'not_repaired', label: 'ما اتصلحتش', icon: 'x-circle', count: (d.not_repaired || []).length }
  ];
  const tabsEl = document.getElementById('rrTabs');
  if (tabsEl) {
    tabsEl.innerHTML = tabs.map(tab => `
      <button type="button" class="sd-tab ${tab.key === rrActiveTab ? 'active' : ''}" data-rr-tab="${tab.key}" onclick="rrSwitchTab('${tab.key}')">
        <i data-lucide="${tab.icon}" style="width:14px;height:14px;"></i>
        <span>${tab.label}</span>
        <span class="sd-tab-count">${tab.count}</span>
      </button>`).join('');
  }
  rrRenderTabBody();
}

function rrSwitchTab(key) {
  rrActiveTab = key;
  document.querySelectorAll('#rrTabs .sd-tab').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.rrTab === key);
  });
  rrRenderTabBody();
}

function rrRenderTabBody() {
  const body = document.getElementById('rrTabBody');
  const d = repairDayReportData;
  if (!body || !d) return;
  const notRepaired = rrActiveTab === 'not_repaired';
  const list = (notRepaired ? d.not_repaired : d.repaired) || [];
  if (!list.length) {
    body.innerHTML = sdEmpty('مفيش أجهزة اتحسمت في اليوم ده');
    window.refreshLucideIcons?.();
    return;
  }

  const multi = rrBranchesCount(d) > 1;
  const rows = list.map(r => `
    <tr class="sd-row-main" onclick="rrOpenTicket(${Number(r.id) || 0})" title="افتح التذكرة">
      <td>#${sdEsc(r.ticket_no || r.id)}${multi && r.branch_name ? `<div class="rr-branch">${sdEsc(r.branch_name)}</div>` : ''}</td>
      <td>${sdEsc(r.customer_name || '-')}${r.customer_phone ? `<div class="rr-branch">${sdEsc(r.customer_phone)}</div>` : ''}</td>
      <td class="sd-muted">${sdEsc(rrDevice(r))}</td>
      <td class="sd-muted">${sdEsc(r.issue_description || '-')}</td>
      <td class="sd-muted">${sdEsc(r.tech_name || '-')}</td>
      <td class="sd-time sd-muted">${sdDateTime(r.decided_at, false)}</td>
      <td><span class="sd-chip">${sdEsc(rrStatusLabel(r))}</span></td>
      ${notRepaired
        ? `<td>${sdEsc(rrResultLabel(r.result))}${r.result_reason ? `<div class="rr-reason">${sdEsc(r.result_reason)}</div>` : ''}</td>`
        : `<td class="sd-num">${sdFmt(r.total)}</td>
           <td class="sd-num sd-good">${sdFmt(r.paid)}</td>
           <td class="sd-num ${(r.remaining || 0) > 0.001 ? 'sd-warn' : 'sd-muted'}">${sdFmt(r.remaining)}</td>`}
    </tr>`).join('');

  const head = notRepaired
    ? '<th>النتيجة والسبب</th>'
    : '<th>الإجمالي</th><th>المدفوع</th><th>المتبقي</th>';
  body.innerHTML = `
    <div class="sd-table-wrap">
      <table class="sd-table">
        <thead><tr>
          <th>التذكرة</th><th>العميل</th><th>${repairDeviceWord()}</th><th>العطل</th><th>الفني</th>
          <th>وقت الحسم</th><th>الحالة</th>${head}
        </tr></thead>
        <tbody>${rows}</tbody>
      </table>
    </div>
    <div class="sd-card-sub" style="margin-top:8px;">اضغط على أي صف لفتح التذكرة.</div>`;
  window.refreshLucideIcons?.();
}

// فتح التذكرة من التقرير — مودال التقرير فوق مودال التفاصيل، فبنقفله الأول
function rrOpenTicket(id) {
  if (!id) return;
  closeRepairDayReportModal();
  openDetailsModal(id);
}

// ═══ طباعة تقرير الصيانة (نفس مسار تفاصيل الشفت: معاينة ثم طباعة) ═══
function printRepairDayReport() {
  if (!repairDayReportData) {
    if (typeof showToast === 'function') showToast('لا توجد بيانات للطباعة', 'error');
    return;
  }
  showRepairClosingPreview(buildRepairDayReportHTML(), '📋 معاينة تقرير الصيانة');
}

function buildRepairDayReportHTML() {
  const settings = JSON.parse(localStorage.getItem('appSettings') || '{}');
  const d = repairDayReportData || {};
  const s = d.summary || {};
  const by = s.not_repaired_by_result || {};
  const paperWidth = settings.printerPaperWidth === '58' ? '54mm' : '76mm';
  const fontSizes = {
    small:  { title: '16px', header: '13px', normal: '11px', small: '10px' },
    normal: { title: '18px', header: '14px', normal: '12px', small: '11px' },
    large:  { title: '20px', header: '16px', normal: '14px', small: '12px' },
    xlarge: { title: '24px', header: '19px', normal: '17px', small: '14px' }
  };
  const fonts = fontSizes[settings.printerFontSize] || fontSizes.normal;
  const now = new Date();
  const timeStr = now.toLocaleString('ar-EG-u-nu-latn', { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
  const userName = (window.currentUser && window.currentUser.username) || 'النظام';
  const dayLabel = rrDayLabel(d.date || rrDay);
  const multi = rrBranchesCount(d) > 1;
  const cur = settings.currency || 'ج.م';

  let h = '<!DOCTYPE html><html dir="rtl" lang="ar"><head><meta charset="UTF-8"><title>تقرير الصيانة</title><style>';
  h += '*{margin:0;padding:0;box-sizing:border-box}';
  h += '@page{margin:0}';
  h += 'body{font-family:Arial,Tahoma,sans-serif;width:' + paperWidth + ';max-width:' + paperWidth + ';margin:0 auto;padding:2mm 6mm;background:#fff;color:#000;font-size:' + fonts.normal + ';line-height:1.3;font-weight:700;-webkit-print-color-adjust:exact;print-color-adjust:exact}';
  h += '@media print{body{width:100%;max-width:100%;margin:0}}';
  h += '.header{text-align:center;padding-bottom:2mm;border-bottom:0.8mm double #000;margin-bottom:2mm}';
  h += '.logo{max-width:18mm;max-height:18mm;margin:0 auto 1mm;display:block}';
  h += '.shop-name{font-size:' + fonts.title + ';font-weight:900}';
  h += '.title-box{background:#000;color:#fff;padding:2.5mm;text-align:center;font-weight:900;font-size:' + fonts.header + ';margin:2mm 0}';
  h += '.info-box{border:0.4mm solid #000;padding:2mm;margin-bottom:2mm}';
  h += '.info-row{display:flex;justify-content:space-between;font-weight:700;font-size:' + fonts.small + ';padding:0.5mm 0}';
  h += '.section-box{border:0.4mm solid #000;margin-bottom:2mm}';
  h += '.section-header{background:#000;color:#fff;padding:1.5mm;font-weight:900;text-align:center;font-size:' + fonts.normal + '}';
  h += '.section-content{padding:2mm}';
  h += '.row{display:flex;justify-content:space-between;font-weight:700;font-size:' + fonts.small + ';padding:1mm 0}';
  h += '.row.bold{font-weight:900;font-size:' + fonts.normal + '}';
  h += '.row.border-top{border-top:0.4mm solid #000;margin-top:1mm;padding-top:2mm}';
  h += '.tk{border-bottom:0.3mm dashed #000;padding:1.5mm 0;break-inside:avoid}';
  h += '.tk:last-child{border-bottom:none}';
  h += '.tk-head{display:flex;justify-content:space-between;font-weight:900;font-size:' + fonts.small + '}';
  h += '.tk-sub{font-size:9px;font-weight:700;color:#222;padding-right:2mm}';
  h += '.tk-sub .l{display:flex;justify-content:space-between}';
  h += '.empty{text-align:center;font-size:' + fonts.small + ';padding:2mm 0}';
  h += '.footer{text-align:center;padding-top:2mm;border-top:0.8mm double #000;margin-top:2mm}';
  h += '.footer-info{font-size:' + fonts.small + ';font-weight:700}';
  h += '</style></head><body>';

  h += '<div class="header">';
  if (settings.companyLogo) h += '<img src="' + settings.companyLogo + '" class="logo" />';
  h += '<div class="shop-name">' + sdEsc(settings.companyName || (typeof getShopName === 'function' ? getShopName() : '') || ElosBrand.fallback()) + '</div>';
  h += '</div>';
  h += '<div class="title-box">تقرير الصيانة — ' + sdEsc(d.date || rrDay) + '</div>';

  h += '<div class="info-box">';
  h += '<div class="info-row"><span>اليوم:</span><span>' + sdEsc(dayLabel) + '</span></div>';
  h += '<div class="info-row"><span>طُبع في:</span><span>' + sdEsc(timeStr) + '</span></div>';
  h += '<div class="info-row"><span>المستخدم:</span><span>' + sdEsc(userName) + '</span></div>';
  h += '</div>';

  h += '<div class="section-box"><div class="section-header">☆ الملخص ☆</div><div class="section-content">';
  h += '<div class="row bold"><span>اتصلحت:</span><span>' + (s.repaired_count || 0) + '</span></div>';
  h += '<div class="row bold"><span>ما اتصلحتش:</span><span>' + (s.not_repaired_count || 0) + '</span></div>';
  ['not_repaired', 'refused', 'cancelled', 'refunded'].forEach(k => {
    if (Number(by[k]) > 0) h += '<div class="row"><span>— ' + sdEsc(rrResultLabel(k)) + ':</span><span>' + Number(by[k]) + '</span></div>';
  });
  h += '<div class="row border-top"><span>إجمالي اللي اتصلحت:</span><span>' + sdFmt(s.repaired_total) + ' ' + sdEsc(cur) + '</span></div>';
  h += '<div class="row"><span>المحصّل:</span><span>' + sdFmt(s.repaired_paid) + '</span></div>';
  h += '<div class="row"><span>المتبقي:</span><span>' + sdFmt(s.repaired_remaining) + '</span></div>';
  h += '<div class="row border-top"><span>لسه تحت الصيانة:</span><span>' + (Number(s.still_in_repair_count) || 0) + '</span></div>';
  h += '</div></div>';

  const section = (title, list, notRepaired) => {
    h += '<div class="section-box"><div class="section-header">☆ ' + title + ' (' + list.length + ') ☆</div><div class="section-content">';
    if (!list.length) h += '<div class="empty">مفيش أجهزة اتحسمت في اليوم ده</div>';
    list.forEach(r => {
      h += '<div class="tk">';
      h += '<div class="tk-head"><span>#' + sdEsc(r.ticket_no || r.id) + ' — ' + sdEsc(r.customer_name || '') + '</span>' +
        '<span>' + (notRepaired ? sdEsc(rrResultLabel(r.result)) : sdFmt(r.total)) + '</span></div>';
      h += '<div class="tk-sub">';
      h += '<div class="l"><span>' + sdEsc(rrDevice(r)) + (r.customer_phone ? ' · ' + sdEsc(r.customer_phone) : '') + '</span>' +
        '<span>' + sdEsc(rrStatusLabel(r)) + '</span></div>';
      if (r.issue_description) h += '<div class="l"><span>العطل: ' + sdEsc(r.issue_description) + '</span></div>';
      h += '<div class="l"><span>' + (r.tech_name ? 'الفني: ' + sdEsc(r.tech_name) + ' · ' : '') + sdDateTime(r.decided_at, false) + '</span>' +
        (notRepaired ? '' : '<span>مدفوع ' + sdFmt(r.paid) + ' / متبقي ' + sdFmt(r.remaining) + '</span>') + '</div>';
      if (notRepaired && r.result_reason) h += '<div class="l"><span>السبب: ' + sdEsc(r.result_reason) + '</span></div>';
      if (multi && r.branch_name) h += '<div class="l"><span>الفرع: ' + sdEsc(r.branch_name) + '</span></div>';
      h += '</div></div>';
    });
    h += '</div></div>';
  };
  section('اتصلحت', d.repaired || [], false);
  section('ما اتصلحتش', d.not_repaired || [], true);

  h += '<div class="footer"><div class="footer-info">تقرير عرض فقط — مش تقفيل.</div></div>';
  h += '</body></html>';
  return h;
}

// ═══════════════════════════════════════════════════════════════
// 🖨️ PRINTING FUNCTIONS - طباعة الإيصالات والفواتير
// ═══════════════════════════════════════════════════════════════

// Store newly created ticket for print prompt
let newlyCreatedTicket = null;

/**
 * توليد باركود Code128 كـ SVG - متوافق مع الطابعات الحرارية
 * (نسخ من pos.js للاستخدام في repairs.js)
 */
function generateBarcodeSVG(text) {
  // Use unified BarcodeService if available
  if (typeof BarcodeService !== 'undefined') {
    return BarcodeService.generateCode128SVG(text, 200, 35);
  }
  
  // Fallback implementation (should not be reached if barcode-service.js is loaded)
  Logger.warn('[REPAIRS] Using fallback generateBarcodeSVG - barcode-service.js not loaded');
  const CODE128B = {
    ' ': '11011001100', '!': '11001101100', '"': '11001100110', '#': '10010011000',
    '$': '10010001100', '%': '10001001100', '&': '10011001000', "'": '10011000100',
    '(': '10001100100', ')': '11001001000', '*': '11001000100', '+': '11000100100',
    ',': '10110011100', '-': '10011011100', '.': '10011001110', '/': '10111001100',
    '0': '10011101100', '1': '11001011100', '2': '11001001110', '3': '11011100100',
    '4': '11001110100', '5': '11101101110', '6': '11101001100', '7': '11100101100',
    '8': '11100100110', '9': '11101100100', ':': '11100110100', ';': '11100110010',
    '<': '11011011000', '=': '11011000110', '>': '11000110110', '?': '10100011000',
    '@': '10001011000', 'A': '10001000110', 'B': '10110001000', 'C': '10001101000',
    'D': '10001100010', 'E': '11010001000', 'F': '11000101000', 'G': '11000100010',
    'H': '10110111000', 'I': '10110001110', 'J': '10001101110', 'K': '10111011000',
    'L': '10111000110', 'M': '10001110110', 'N': '11101110110', 'O': '11010001110',
    'P': '11000101110', 'Q': '11011101000', 'R': '11011100010', 'S': '11011101110',
    'T': '11101011000', 'U': '11101000110', 'V': '11100010110', 'W': '11101101000',
    'X': '11101100010', 'Y': '11100011010', 'Z': '11101111010', '[': '11001000010',
    '\\': '11110001010', ']': '10100110000', '^': '10100001100', '_': '10010110000',
    '`': '10010000110', 'a': '10000101100', 'b': '10000100110', 'c': '10110010000',
    'd': '10110000100', 'e': '10011010000', 'f': '10011000010', 'g': '10000110100',
    'h': '10000110010', 'i': '11000010010', 'j': '11001010000', 'k': '11110111010',
    'l': '11000010100', 'm': '10001111010', 'n': '10100111100', 'o': '10010111100',
    'p': '10010011110', 'q': '10111100100', 'r': '10011110100', 's': '10011110010',
    't': '11110100100', 'u': '11110010100', 'v': '11110010010', 'w': '11011011110',
    'x': '11011110110', 'y': '11110110110', 'z': '10101111000', '{': '10100011110',
    '|': '10001011110', '}': '10111101000', '~': '10111100010'
  };

  const START_B = '11010010000';
  const STOP = '1100011101011';

  const upperText = text.toUpperCase();
  let pattern = START_B;
  let checksum = 104;

  for (let i = 0; i < upperText.length; i++) {
    const char = upperText[i];
    const code = CODE128B[char];
    if (code) {
      pattern += code;
      const charValue = char.charCodeAt(0) - 32;
      checksum += charValue * (i + 1);
    }
  }

  const checksumChar = String.fromCharCode((checksum % 103) + 32);
  if (CODE128B[checksumChar]) {
    pattern += CODE128B[checksumChar];
  }

  pattern += STOP;

  const barWidth = 1.5;
  const height = 35;
  const width = pattern.length * barWidth;

  let svg = '<svg xmlns="http://www.w3.org/2000/svg" width="' + width + '" height="' + height + '" viewBox="0 0 ' + width + ' ' + height + '">';
  svg += '<rect width="100%" height="100%" fill="white"/>';

  let x = 0;
  for (let i = 0; i < pattern.length; i++) {
    if (pattern[i] === '1') {
      svg += '<rect x="' + x + '" y="0" width="' + barWidth + '" height="' + height + '" fill="black"/>';
    }
    x += barWidth;
  }

  svg += '</svg>';
  return svg;
}

function showPrintPromptModal(ticket) {
  newlyCreatedTicket = ticket;

  // Create modal if not exists
  let modal = document.getElementById('printPromptModal');
  if (!modal) {
    modal = document.createElement('div');
    modal.id = 'printPromptModal';
    modal.className = 'print-prompt-modal-overlay';
    modal.innerHTML = `
      <div class="print-prompt-modal-content">
        <div class="print-prompt-header">
          <span class="print-prompt-icon"><i data-lucide="check-circle" style="width:20px;height:20px;"></i></span>
          <h3>تم تسجيل الاستلام بنجاح!</h3>
          <p class="print-prompt-ticket-no"></p>
        </div>
        <div class="print-prompt-body">
          <p>هل تريد طباعة المستندات؟</p>
          <div class="print-prompt-buttons">
            <button type="button" class="btn btn-primary" id="btnPrintPromptLabel">
              <span><i data-lucide="tag" style="width:16px;height:16px;"></i></span>
              <span>طباعة ستيكر الجهاز</span>
            </button>
            <button type="button" class="btn btn-primary" id="btnPrintPromptReceipt">
              <span><i data-lucide="file-text" style="width:16px;height:16px;"></i></span>
              <span>طباعة إيصال الاستلام</span>
            </button>
            <button type="button" class="btn btn-primary" id="btnPrintPromptBarcode">
              <span><i data-lucide="barcode" style="width:16px;height:16px;"></i></span>
              <span>طباعة باركود التذكرة</span>
            </button>
            <!-- 🖨️ الأكتر استخداماً: الستيكر + الإيصال بضغطة واحدة (طلب عملاء كتير — 2026-09-22) -->
            <button type="button" class="btn btn-primary" id="btnPrintPromptLabelReceipt">
              <span><i data-lucide="printer" style="width:16px;height:16px;"></i></span>
              <span>طباعة الستيكر + الإيصال</span>
            </button>
            <button type="button" class="btn btn-secondary" id="btnPrintPromptBoth">
              <span><i data-lucide="layers" style="width:16px;height:16px;"></i></span>
              <span>طباعة الكل (الثلاثة)</span>
            </button>
          </div>
        </div>
        <div class="print-prompt-footer">
          <button type="button" class="btn btn-ghost" id="btnPrintPromptSkip">تخطي</button>
        </div>
      </div>
    `;
    document.body.appendChild(modal);
    window.refreshLucideIcons?.();

    // Add event listeners
    document.getElementById('btnPrintPromptLabel').addEventListener('click', () => {
      printNewTicketLabel();
      closePrintPromptModal();
    });
    document.getElementById('btnPrintPromptReceipt').addEventListener('click', () => {
      printNewTicketReceipt();
      closePrintPromptModal();
    });
    // 🏷️ باركود التذكرة لوحده — نفس معاينة زر «باركود» جوه التذكرة (بتختار المقاس والنسخ)
    document.getElementById('btnPrintPromptBarcode').addEventListener('click', () => {
      const ticketBackup = newlyCreatedTicket ? { ...newlyCreatedTicket } : null;
      closePrintPromptModal();
      if (ticketBackup) printTicketBarcode(ticketBackup);
    });
    // 🖨️ الستيكر + الإيصال (من غير الباركود) — نفس تسلسل «الكل» بس بيوقف عند الاتنين
    const printLabelAndReceipt = () => {
      // ✅ FIX: نحفظ نسخة من البيانات قبل إغلاق المودال (اللي بيعمل null لـ newlyCreatedTicket)
      const ticketBackup = newlyCreatedTicket ? { ...newlyCreatedTicket } : null;
      printNewTicketLabel();
      closePrintPromptModal();
      // الإيصال بعد تأخير - نستخدم النسخة المحفوظة
      setTimeout(() => {
        if (ticketBackup) {
          newlyCreatedTicket = ticketBackup;
          printNewTicketReceipt();
          newlyCreatedTicket = null;
        }
      }, 800);
      return ticketBackup;
    };
    document.getElementById('btnPrintPromptLabelReceipt').addEventListener('click', () => { printLabelAndReceipt(); });
    document.getElementById('btnPrintPromptBoth').addEventListener('click', () => {
      const ticketBackup = printLabelAndReceipt();
      // 🏷️ باركود التذكرة تالتهم — طباعة مباشرة من غير معاينة عشان «الكل» يطلع بضغطة واحدة
      setTimeout(() => { if (ticketBackup) printTicketBarcodeDirect(ticketBackup); }, 1700);
    });
    document.getElementById('btnPrintPromptSkip').addEventListener('click', closePrintPromptModal);

    // Click outside to close
    modal.addEventListener('click', (e) => {
      if (e.target === modal) closePrintPromptModal();
    });
  }

  // Update ticket number
  modal.querySelector('.print-prompt-ticket-no').textContent = `رقم التذكرة: ${ticket.ticket_no}`;

  // Show modal
  modal.classList.add('show');
}

function closePrintPromptModal() {
  const modal = document.getElementById('printPromptModal');
  if (modal) {
    modal.classList.remove('show');
  }
  newlyCreatedTicket = null;
}

function printNewTicketLabel() {
  if (!newlyCreatedTicket) return;

  // ✅ نفس ملصق الجهاز الجديد المستخدم من داخل التذكرة (printDeviceLabel) — توحيد الشكل
  printDeviceLabel(newlyCreatedTicket);
}

// 🔢 ملصقات الصيانة بتتبني هنا مش في BarcodeService — نفس إعداد صيغة الأرقام (invoiceDigits)
function _labelDigits(html) {
  return window.ElosPrintDigits ? window.ElosPrintDigits.html(html) : html;
}

function printLabelDirect(ticketNo, customerName, deviceModel, shopName, qrData, size = '58mm') {
  const is58mm = size === '58mm';
  const width = is58mm ? '58mm' : '50mm';
  const height = is58mm ? '40mm' : '25mm';

  const printContent = `
<!DOCTYPE html>
<html dir="rtl">
<head>
  <meta charset="UTF-8">
  <title>ستيكر - ${ticketNo}</title>
  <style>
    @page { size: ${width} ${height}; margin: 0; }
    * { margin: 0; padding: 0; box-sizing: border-box; }
    body {
      font-family: 'Segoe UI', Arial, sans-serif;
      width: ${width};
      height: ${height};
      padding: 2mm;
      display: flex;
      flex-direction: column;
      justify-content: space-between;
    }
    .header {
      text-align: center;
      font-size: ${is58mm ? '10px' : '8px'};
      font-weight: bold;
      border-bottom: 1px solid #000;
      padding-bottom: 1mm;
      margin-bottom: 1mm;
    }
    .ticket-no {
      text-align: center;
      font-size: ${is58mm ? '16px' : '12px'};
      font-weight: bold;
      letter-spacing: 1px;
      margin: 1mm 0;
    }
    .info {
      font-size: ${is58mm ? '9px' : '7px'};
      text-align: center;
      line-height: 1.3;
    }
    .qr-placeholder {
      text-align: center;
      margin-top: auto;
      font-size: 8px;
      padding: 2mm;
      background: #f5f5f5;
      border: 1px dashed #999;
    }
  </style>
</head>
<body>
  <div class="header">${window.escapeHtml(shopName)}</div>
  <div class="ticket-no">🎫 ${window.escapeHtml(ticketNo)}</div>
  <div class="info">
    ${window.escapeHtml(customerName)}<br>
    ${window.escapeHtml(deviceModel)}
  </div>
  <div class="qr-placeholder">
    <small>QR: ${window.escapeHtml(ticketNo)}</small>
  </div>
</body>
</html>
  `;

  const printWindow = window.open('', '_blank', 'width=250,height=200');
  if (printWindow) {
    printWindow.document.write(_labelDigits(printContent));
    printWindow.document.close();
    printWindow.focus();
    setTimeout(() => printWindow.print(), 300);
  }
}

async function printNewTicketReceipt() {
  if (!newlyCreatedTicket) return;

  const ticket = newlyCreatedTicket;
  // 🔗 QR متابعة الحالة (لو الميزة مفعّلة) — بنجيبه قبل ما نبني الإيصال
  const trackUrl = repairTrackUrl(ticket);
  const qrSvg = trackUrl ? await fetchQrSvg(trackUrl) : '';
  
  // Get settings
  const settings = JSON.parse(localStorage.getItem('appSettings') || '{}');
  const companyName = settings.companyName || ElosBrand.fallback();
  const companyLogo = settings.companyLogo || '';
  const companyPhone = settings.companyPhone || '';
  const companyAddress = settings.companyAddress || '';
  const paperWidth = settings.printerPaperWidth === '58' ? '54mm' : '72mm';
  const pageSize = settings.printerPaperWidth || '80';

  const ticketNo = ticket.ticket_no || '';
  const customerName = ticket.customer_name || '';
  const customerPhone = ticket.customer_phone || '';
  const deviceCategory = translateDeviceCategory(ticket.device_category);
  const deviceBrand = ticket.device_brand || '';
  const deviceModel = ticket.device_model || '';
  const deviceInfo = [deviceBrand, deviceModel].filter(Boolean).join(' ') || deviceCategory;
  const issueDescription = ticket.issue_description || '';
  const accessories = ticket.accessories_received || [];
  const accessoriesStr = Array.isArray(accessories) ? accessories.join('، ') : (accessories || '-');
  const deposit = ticket.deposit_amount || 0;
  const totalCostVal = ticket.package_price || ticket.total_cost || 0;
  const now = new Date();
  const dateStr = now.toLocaleDateString('ar-EG-u-nu-latn');
  const timeStr = now.toLocaleTimeString('ar-EG-u-nu-latn', { hour: '2-digit', minute: '2-digit' });
  const imei = ticket.imei_or_serial || '-';
  const techName = (ticket.assigned_tech_name || '').trim() || '';

  // ✅ استخدام التصميم المشترك + طباعة مباشرة
  if (typeof buildIntakeReceiptHTML === 'function') {
    const html = buildIntakeReceiptHTML({
      ticketNo, scanCode: getRepairScanCode(ticket),
      dateStr, timeStr, customerName, customerPhone,
      deviceCategory, deviceInfo, imei,
      techName, issueDescription,
      receivedBy: (ticket.received_by || '').trim() || (window.currentUser && (window.currentUser.display_name || window.currentUser.name || window.currentUser.username)) || ticket.created_by || '',
      accessories: accessoriesStr,
      notes: ticket.notes || '',
      totalCost: totalCostVal, deposit,
      expectedCost: ticket.expected_cost || 0,
      warrantyDays: intakeReceiptWarrantyDays(ticket),
      trackUrl, qrSvg
    });
    printReceiptHTML(html, '🖨️ تم طباعة إيصال الاستلام');
  } else {
    showToast('دالة الطباعة غير متوفرة - أعد تحميل الصفحة', 'error');
  }
}

function translateDeviceCategory(category) {
  const categories = {
    'mobile': 'موبايل',
    'tablet': 'تابلت',
    'laptop': 'لابتوب',
    'desktop': 'كمبيوتر',
    'printer': 'طابعة',
    'other': 'أخرى'
  };
  // 🧵 فئات الأنشطة التانية (صناعي/أوفرلوك…) من DEVICE_CATEGORIES المدموجة
  return categories[category] || DEVICE_CATEGORIES[category] || category || '-';
}

function getShopName() {
  try {
    const settings = JSON.parse(localStorage.getItem('appSettings') || '{}');
    return settings.companyName || ElosBrand.fallback();
  } catch (e) {
    return ElosBrand.fallback();
  }
}

// Minimal QR Code generator (inline, no external dependencies)
function generateQRCode(data, size = 100) {
  // Use a simple base64 QR code placeholder with data encoded in URL
  // In production, you'd use a library like qrcode-generator
  // This creates a simple QR-like pattern for demonstration
  const encoded = encodeURIComponent(data);
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}" width="${size}" height="${size}">
    <rect width="${size}" height="${size}" fill="white"/>
    <text x="50%" y="50%" text-anchor="middle" dominant-baseline="middle" font-size="8" font-family="monospace">${data.substring(0, 15)}</text>
    <rect x="5" y="5" width="20" height="20" fill="black"/>
    <rect x="${size-25}" y="5" width="20" height="20" fill="black"/>
    <rect x="5" y="${size-25}" width="20" height="20" fill="black"/>
    <rect x="10" y="10" width="10" height="10" fill="white"/>
    <rect x="${size-20}" y="10" width="10" height="10" fill="white"/>
    <rect x="10" y="${size-20}" width="10" height="10" fill="white"/>
  </svg>`;
}

async function printIntakeReceipt() {
  if (!currentRepairId) {
    if (typeof showToast === 'function') showToast('لا توجد تذكرة مفتوحة', 'error');
    return;
  }
  // 🔗 QR متابعة الحالة من التذكرة المفتوحة
  const _trackUrl = repairTrackUrl((typeof currentTicket !== 'undefined' && currentTicket) || null);
  const _qrSvg = _trackUrl ? await fetchQrSvg(_trackUrl) : '';

  // Get current ticket data from the DOM
  const ticketNo = document.getElementById('detailsTicketNo')?.textContent?.replace('#', '') || '';
  const customerName = document.getElementById('detailCustomerName')?.textContent || '';
  const customerPhone = document.getElementById('detailCustomerPhone')?.textContent || '';
  const deviceCategory = document.getElementById('detailDeviceCategory')?.textContent || '';
  const deviceBrandModel = document.getElementById('detailDeviceBrandModel')?.textContent || '';
  const detailImei = document.getElementById('detailImei')?.textContent || '';
  const issueDescription = document.getElementById('detailIssue')?.textContent || '';
  const devicePasscode = document.getElementById('detailDevicePasscode')?.textContent || '';
  const createdAt = document.getElementById('detailCreatedAt')?.textContent || '';
  const depositText = document.getElementById('repairPaidTotal')?.textContent || '0.00 ج.م';
  const depositAmount = parseFloat(depositText.replace(/[^0-9.]/g, '')) || 0;
  const totalCostVal = parseFloat(document.getElementById('repairTotalCost')?.value) || 0;

  // Get settings
  const settings = JSON.parse(localStorage.getItem('appSettings') || '{}');
  const companyName = settings.companyName || ElosBrand.fallback();
  const companyLogo = settings.companyLogo || '';
  const companyPhone = settings.companyPhone || '';
  const companyAddress = settings.companyAddress || '';
  const paperWidth = settings.printerPaperWidth === '58' ? '54mm' : '72mm';
  const pageSize = settings.printerPaperWidth || '80';

  const now = new Date();
  const dateStr = createdAt || now.toLocaleDateString('ar-EG-u-nu-latn');
  const timeStr = now.toLocaleTimeString('ar-EG-u-nu-latn', { hour: '2-digit', minute: '2-digit' });
  const techDisplay = document.getElementById('detailTechnicianDisplay');
  const techNameReceipt = (techDisplay?.textContent || '').trim();
  const techNameForReceipt = techNameReceipt && techNameReceipt !== '-' ? techNameReceipt : '';

  // ✅ استخدام التصميم المشترك
  if (typeof buildIntakeReceiptHTML === 'function') {
    const html = buildIntakeReceiptHTML({
      ticketNo,
      trackUrl: _trackUrl, qrSvg: _qrSvg,
      scanCode: getRepairScanCode((typeof currentTicket !== 'undefined' && currentTicket) || { ticket_no: ticketNo }),
      dateStr, timeStr, customerName, customerPhone,
      deviceCategory, deviceInfo: deviceBrandModel, imei: detailImei,
      techName: techNameForReceipt, issueDescription,
      receivedBy: ((typeof currentTicket !== 'undefined' && currentTicket && currentTicket.received_by) || '').trim()
        || (window.currentUser && (window.currentUser.display_name || window.currentUser.name || window.currentUser.username)) || '',
      // 🐛 الملحقات كانت ناقصة خالص في إعادة الطباعة من التذكرة + الملاحظات جديدة
      accessories: (function () {
        var a = (typeof currentTicket !== 'undefined' && currentTicket) ? currentTicket.accessories_received : null;
        if (!a) return '';
        if (typeof a === 'string') {
          try { a = JSON.parse(a); } catch (e) { return a; }
        }
        return Array.isArray(a) ? a.join('، ') : String(a || '');
      })(),
      notes: (typeof currentTicket !== 'undefined' && currentTicket && currentTicket.notes) || '',
      totalCost: totalCostVal, deposit: depositAmount,
      expectedCost: (typeof currentTicket !== 'undefined' && currentTicket && currentTicket.expected_cost) || 0,
      warrantyDays: intakeReceiptWarrantyDays((typeof currentTicket !== 'undefined' && currentTicket) || null)
    });
    printReceiptHTML(html, '🖨️ تم طباعة إيصال الاستلام');
    return;
  }

  // Fallback: الكود القديم
  const printContent = `
<!DOCTYPE html>
<html dir="rtl" lang="ar">
<head>
  <meta charset="UTF-8">
  <title>إيصال استلام - ${ticketNo}</title>
  <style>
    * { margin: 0; padding: 0; box-sizing: border-box; }
    @page { size: ${pageSize}mm auto; margin: 0; }
    
    body {
      font-family: Arial, Tahoma, sans-serif;
      width: ${paperWidth};
      max-width: ${paperWidth};
      margin: 0 auto;
      padding: 3mm;
      background: #fff;
      color: #000;
      font-size: 12px;
      line-height: 1.4;
      font-weight: 600;
      -webkit-print-color-adjust: exact;
      print-color-adjust: exact;
    }
    
    .header {
      text-align: center;
      padding-bottom: 3mm;
      border-bottom: 0.5mm solid #000;
      margin-bottom: 2mm;
    }
    .logo { max-width: 14mm; max-height: 14mm; margin-bottom: 1mm; }
    .shop-name { font-size: 16px; font-weight: 700; letter-spacing: 0.5mm; }
    
    .ticket-no {
      text-align: center;
      font-size: 18px;
      font-weight: 700;
      margin: 3mm 0;
      padding: 2mm;
      background: #f0f0f0;
      border: 0.3mm dashed #000;
    }
    
    .info {
      display: flex;
      justify-content: space-between;
      padding: 2mm 0;
      font-size: 11px;
      font-weight: 600;
      color: #000;
      border-bottom: 0.3mm solid #000;
    }
    .info-num { font-weight: 700; font-size: 12px; }
    
    .section {
      padding: 2mm 0;
      border-bottom: 0.3mm solid #000;
    }
    .section-title {
      font-size: 10px;
      font-weight: 700;
      color: #000;
      margin-bottom: 1.5mm;
      padding-bottom: 1mm;
      border-bottom: 0.2mm dashed #000;
    }
    .data-row {
      display: flex;
      justify-content: space-between;
      font-size: 11px;
      padding: 1mm 0;
      font-weight: 600;
    }
    .data-value { 
      font-weight: 700; 
      max-width: 55%; 
      text-align: left; 
    }
    
    .issue-box {
      background: #f0f0f0;
      padding: 2mm;
      margin: 2mm 0;
      font-size: 10px;
      font-weight: 600;
      color: #000;
    }
    
    .deposit {
      background: #000;
      color: #fff;
      margin: 2mm -3mm;
      padding: 2.5mm 3mm;
      text-align: center;
      font-size: 13px;
      font-weight: 700;
    }
    
    .policy {
      background: #fff8e1;
      border: 0.3mm solid #ffc107;
      padding: 2mm;
      margin: 2mm 0;
      font-size: 8px;
      text-align: center;
      line-height: 1.4;
    }
    
    .footer {
      text-align: center;
      padding-top: 3mm;
      margin-top: 2mm;
      border-top: 0.3mm solid #000;
    }
    .footer-msg {
      font-size: 11px;
      font-weight: 600;
      color: #000;
      margin-bottom: 2mm;
    }
    .barcode { margin-top: 2mm; }
    .barcode svg { max-width: 85%; height: auto; }
    .barcode-num {
      font-family: monospace;
      font-size: 10px;
      font-weight: 700;
      color: #000;
      margin-top: 1mm;
    }
    .elos-sig {
      margin-top: 3mm;
      padding-top: 2mm;
      border-top: 0.3mm dashed #000;
      font-size: 9px;
      font-weight: 600;
      color: #000;
      letter-spacing: 0.3mm;
    }
  </style>
</head>
<body>

  <div class="header">
    ${companyLogo ? `<img src="${companyLogo}" class="logo" />` : ''}
    <div class="shop-name">${companyName}</div>
    ${companyPhone ? `<div style="font-size: 10px; margin-top: 1mm;">📞 ${companyPhone}</div>` : ''}
    ${companyAddress ? `<div style="font-size: 9px; margin-top: 0.5mm;">📍 ${companyAddress}</div>` : ''}
  </div>

  <div class="ticket-no">🎫 #${window.escapeHtml(ticketNo)}</div>

  <div class="info">
    <div>
      <div class="info-num">${dateStr} - ${timeStr}</div>
    </div>
    ${customerName || customerPhone ? `
      <div style="text-align: left;">
        ${customerName ? `<div style="font-weight: 700;">${window.escapeHtml(customerName)}</div>` : ''}
        ${customerPhone ? `<div>${window.escapeHtml(customerPhone)}</div>` : ''}
      </div>
    ` : ''}
  </div>

  <div class="section">
    <div class="section-title">📱 بيانات الجهاز</div>
    <div class="data-row">
      <span>النوع:</span>
      <span class="data-value">${window.escapeHtml(deviceCategory)}</span>
    </div>
    ${deviceBrandModel ? `
      <div class="data-row">
        <span>الماركة/الموديل:</span>
        <span class="data-value">${window.escapeHtml(deviceBrandModel)}</span>
      </div>
    ` : ''}
    ${detailImei && detailImei !== '-' ? `
      <div class="data-row">
        <span>${window.ELOS_INDUSTRY && ELOS_INDUSTRY.current() === 'sewing' ? 'رقم المسلسل:' : 'IMEI/Serial:'}</span>
        <span class="data-value" style="font-family: monospace;">${window.escapeHtml(detailImei)}</span>
      </div>
    ` : ''}
    ${devicePasscode && devicePasscode !== '-' ? `
      <div class="data-row">
        <span>كلمة المرور:</span>
        <span class="data-value" style="font-family: monospace;">${window.escapeHtml(devicePasscode)}</span>
      </div>
    ` : ''}
    ${techNameForReceipt ? `
      <div class="data-row">
        <span>الفني:</span>
        <span class="data-value">${window.escapeHtml(techNameForReceipt)}</span>
      </div>
    ` : ''}
  </div>

  ${issueDescription && issueDescription !== '-' ? `
    <div class="section">
      <div class="section-title">🔧 المشكلة</div>
      <div class="issue-box">${window.escapeHtml(issueDescription)}</div>
    </div>
  ` : ''}

  ${totalCostVal > 0 ? `
    <div class="deposit" style="font-size: 13px; font-weight: 700;">
      💲 التكلفة الإجمالية: ${window.fmt(totalCostVal)} ج.م
    </div>
  ` : ''}

  ${depositAmount > 0 ? `
    <div class="deposit">
      💰 العربون المدفوع: ${window.fmt(depositAmount)} ج.م
    </div>
  ` : ''}

  <div class="policy">
    ⚠️ ${(settings.repairReceiptNote || 'يرجى الاحتفاظ بهذا الإيصال لاستلام الجهاز\nالمحل غير مسؤول عن الأجهزة التي لم تُستلم خلال 30 يوم').replace(/\n/g, '<br>')}
  </div>

  <div class="footer">
    <div class="footer-msg">${settings.printerFooterMessage || 'شكراً لتعاملكم معنا'}</div>
    <div class="barcode" style="margin: 4mm 0; text-align: center; padding: 2mm 0; border-top: 0.3mm dashed #000; border-bottom: 0.3mm dashed #000;">
      ${typeof BarcodeService !== 'undefined'
        ? BarcodeService.generateCode128SVG(getRepairScanCode({ ticket_no: ticketNo || currentRepairId }) || '000000', 200, 45)
        : generateBarcodeSVG(getRepairScanCode({ ticket_no: ticketNo || currentRepairId }) || '000000')
      }
      <div class="barcode-num" style="margin-top: 2mm; font-size: 12px; font-weight: 700; letter-spacing: 1px;">#${window.escapeHtml(ticketNo || currentRepairId || '')}</div>
    </div>
    ${window.ElosShopContacts ? ElosShopContacts.thermal(settings) : ''}
    ${ElosBrand.html(`<div class="elos-sig">
      <div>ELOS ACCOUNTING SYSTEM</div>
      <div>01031372078</div>
    </div>`)}
  </div>

</body>
</html>`;

  const printWindow = window.open('', '_blank', 'width=350,height=700');
  if (!printWindow) {
    if (typeof showToast === 'function') showToast('فشل فتح نافذة الطباعة', 'error');
    return;
  }

  printWindow.document.write(printContent);
  printWindow.document.close();

  printWindow.onload = function() {
    setTimeout(() => {
      printWindow.print();
      printWindow.close();
    }, 300);
  };

  if (typeof showToast === 'function') showToast('جاري طباعة إيصال الاستلام...', 'info');
}

async function printDeviceLabel(providedTicket = null) {
  try {
    // ✅ نقبل تذكرة جاهزة (مسار ما بعد الاستلام) أو نجيبها من التذكرة المفتوحة — عشان نفس الملصق الجديد في الحالتين
    let ticket;
    // نتجاهل أي argument من نوع Event (لو الدالة اترّبطت كـ event handler بالغلط)
    // عشان ما يتعاملش معاه كتذكرة ويطلع ملصق فاضي.
    if (providedTicket && !(typeof Event !== 'undefined' && providedTicket instanceof Event)) {
      ticket = providedTicket;
    } else {
      if (!currentRepairId) {
        if (typeof showToast === 'function') showToast('لا توجد تذكرة مفتوحة', 'error');
        return;
      }
      const data = await apiRequest(`elos-db://repairs/${currentRepairId}`);
      ticket = data.ticket || data;
    }

    // الحصول على البيانات من التذكرة
    const ticketNo = ticket.ticket_no || ticket.id || '';
    const customerName = ticket.customer_name || '-';
    const customerPhone = ticket.customer_phone || '';
    const deviceModel = ticket.device_model || '';
    const deviceBrand = ticket.device_brand || '';
    const deviceCategory = DEVICE_CATEGORIES[ticket.device_category] || ticket.device_category || '';
    const issueDescription = ticket.issue_description || 'صيانة';
    const imeiSerial = ticket.imei_or_serial || '';
    // ✅ التكلفة: نقرأ من total_cost (الأدق - مجموع قطع وأجور) ثم package_price كـ fallback
    const estimatedCost = Number(ticket.total_cost) || Number(ticket.package_price) || 0;
    // 📅 التاريخ من غير علامات الاتجاه المخفية: toLocaleDateString بـar-EG
    //    بيحشر U+200F جوه التاريخ (10‏/8‏/2026)، ولما يتحط في سطر فيه نص
    //    عربي أو رمز العملة بتقلب الترتيب فيطلع مطبوع «10ج1,350 | 2026/8/».
    const receivedDate = ticket.created_at
      ? new Date(ticket.created_at).toLocaleDateString('ar-EG-u-nu-latn').replace(/[‎‏؜]/g, '')
      : '';
    const shopName = getShopName();
    const techNameSticker = (ticket.assigned_tech_name || '').trim() || '';

    // دمج الموديل مع النوع
    const deviceInfo = [deviceBrand, deviceModel].filter(v => v && v !== '-').join(' ');
    const devicePasscode = ticket.device_passcode || '';

  // ✅ طباعة مباشرة على طابعة الباركود
  const _bs = JSON.parse(localStorage.getItem('appSettings') || '{}');

  // 🏷️ مقاس الملصق من الإعدادات — العادي 38×25 أو الكبير 60×40 (4×6 سم)
  // fontScale: بنكبّر الخط بنسبة المقاس عشان الملصق الكبير يبقى مقروء من بعيد
  const LABEL_SIZES = {
    '38x25': { w: 38, h: 25, fontScale: 1, pad: '1mm 1.5mm' },
    '60x40': { w: 60, h: 40, fontScale: 1.55, pad: '1.5mm 2.5mm' }
  };
  const LB = LABEL_SIZES[_bs.repairLabelSize] || LABEL_SIZES['38x25'];
  // بيحوّل مقاس خط الملصق العادي للمقاس المختار
  const fs = (px) => (px * LB.fontScale).toFixed(1) + 'px';

  const _bPb = window.printBridge || (window.parent && window.parent.printBridge) || null;
  // 🏷️ ملصق واحد للمسارين: الطباعة المباشرة ونافذة المعاينة كانوا بيبنوا
  //    تصميمين مختلفين تماماً (المباشر جدول مضغوط بشريط أسود، والنافذة
  //    معاينة بأيقونات وحدود) — فاللي بيتطبع بيختلف حسب الإعداد. دلوقتي
  //    نفس الماركب ونفس الستايل، والفرق بس إن النافذة بتزوّد أزرار معاينة.
  {
    const _e = window.escapeHtml || function(s){return String(s||'')};
    const shortTicket = (ticketNo || '').replace(/^R-/, '');
    // ✅ ملصق مضغوط - 5 صفوف فقط عشان يتسع في 25mm
    const line3 = _e(deviceInfo || deviceCategory);
    // 👤 اسم الفني (لو اتحدد في الاستلام أو من داخل التذكرة) — بيقاسم سطر المشكلة.
    // بنقصّر وصف المشكلة لما يبقى في اسم فني عشان السطر ما يتزحمش على 38مم.
    const techShort = techNameSticker ? techNameSticker.split(/\s+/).slice(0, 2).join(' ').substring(0, 14) : '';
    const techCell = techShort
      ? `<td style="font-size:${fs(9)};font-weight:900;text-align:left">فني: ${_e(techShort)}</td>`
      : '';
    const line4 = _e(issueDescription).substring(0, techShort ? 20 : 35);
    // 🧭 السطر الأخير كان string واحد فيه تاريخ + رمز عملة عربي مع بعض
    //    (direction:ltr) — خليط اتجاهات بيتقلب عند الطباعة. بقى خانتين
    //    منفصلتين، كل واحدة اتجاهها واضح لوحدها.
    const costPart = estimatedCost > 0 ? `${estimatedCost.toLocaleString()}ج` : '';
    const line5Left = [devicePasscode ? 'P:' + _e(devicePasscode) : '', _e(receivedDate)]
      .filter(Boolean).join(' | ');
    // 🔍 خطوط أكبر + كله أسود عريض (900) — الرمادي/الخفيف كان بيطلع باهت ومكسّر
    // على طابعة الملصقات، والخطوط 8-10px كانت صغيرة تتقرا على الجهاز
    // ⚠️ print-color-adjust ضروري للشريط الأسود: من غيره نافذة الويندوز
    //    بتوقف طباعة الخلفيات فرقم التذكرة (أبيض على أسود) بيختفي خالص.
    // direction:ltr صريح: مستند الطباعة المباشرة مالوش dir (يعني LTR)، ونافذة
    // المعاينة صفحتها dir="rtl" — من غير التثبيت ده ترتيب الخانات بيختلف
    // بين المسارين وده كان سبب اختلاف اتجاه الكلام.
    // 📐 مقاس الملصق بالـpx مش بالـmm: الخطوط بالـpx فلو الصفحة متزوّمة
    //    (نافذة الطباعة بترث زوم البرنامج) الخط بيكبر والصندوق بالـmm ثابت
    //    → الأرقام بتتقص. بالـpx الاتنين بيكبروا مع بعض والنسبة تفضل ثابتة،
    //    و@page بالـmm هو اللي بيحدد المقاس الفعلي على الورق.
    const PX_PER_MM = 96 / 25.4;
    // 🎯 معايرة الإزاحة: طابعة الملصقات بتزيح المحتوى لليمين شوية، فآخر
    //    حاجة على اليمين (التليفون/التكلفة) بتقع بره الاستيكر. بنضيّق
    //    الملصق بمقدار الإزاحة ونثبّته على الشمال، فبعد ما الدرايفر يزيحه
    //    يقع جوه الورق بالظبط. قابل للمعايرة من الإعدادات لكل طابعة.
    const _offRaw = parseFloat(_bs.repairLabelOffsetMm);
    const offsetMm = Number.isFinite(_offRaw) && _offRaw >= 0 && _offRaw <= 10 ? _offRaw : 2;
    const boxW = Math.max(10, LB.w - offsetMm) * PX_PER_MM;
    const boxH = LB.h * PX_PER_MM;
    const LABEL_BOX_CSS = `font-family:Arial,sans-serif;width:${boxW.toFixed(1)}px;height:${boxH.toFixed(1)}px;padding:0;background:#fff;color:#000;overflow:hidden;display:flex;flex-direction:column;direction:ltr;margin:0 auto 0 0;-webkit-print-color-adjust:exact;print-color-adjust:exact`;
    // نفس قواعد الجدول للمسارين — الفرق بس في الـselector (body أو .elos-label)
    // ⚠️ table-layout:fixed ضروري: من غيره الجدول بياخد عرض محتواه (كل
    //    الخانات nowrap) فبيفضل 38.5مم مهما ضيّقنا الملصق، والزيادة بتتقص
    //    من على اليمين — ده كان سبب «التكلفة ناقصة رقم» ومكانش ليه علاقة
    //    بالطابعة. مع fixed الجدول بيلتزم بعرض الملصق والخانات الطويلة
    //    (الاسم/المشكلة) هي اللي بتتقص بنقط بدل الأرقام.
    const labelTableCSS = (pfx) => `${pfx} table{width:100%;max-width:100%;table-layout:fixed;border-collapse:collapse;flex:1}${pfx} td{padding:0.4mm 0.6mm;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;vertical-align:middle;line-height:1.15;-webkit-print-color-adjust:exact;print-color-adjust:exact}`;
    const LABEL_TABLE_HTML = `<table><tr><td colspan="2" style="background:#000;color:#fff;font-size:${fs(11.5)};font-weight:900;text-align:center;padding:0.8mm;letter-spacing:1px">${_e(shortTicket)}</td></tr><tr><td style="font-size:${fs(11)};font-weight:900;width:45%">${_e(customerName)}</td><td style="font-size:${fs(9.5)};font-weight:900;text-align:left;direction:ltr;font-family:monospace;width:55%">${_e(customerPhone)}</td></tr><tr><td colspan="2" style="font-size:${fs(11.5)};font-weight:900;border-top:1.5px solid #000;border-bottom:1.5px solid #000;padding:0.6mm 1mm">${line3}</td></tr><tr><td ${techCell ? '' : 'colspan="2" '}style="font-size:${fs(9.5)};font-weight:900">${line4}</td>${techCell}</tr><tr><td style="font-size:${fs(9.5)};font-weight:900;font-family:monospace;direction:ltr;text-align:left;border-top:1.5px solid #000;padding:0.6mm 0.6mm">${line5Left}</td><td style="font-size:${fs(9.5)};font-weight:900;direction:rtl;text-align:right;border-top:1.5px solid #000;padding:0.6mm 0.6mm">${costPart}</td></tr></table>`;

    // 🏷️ التصميم الكلاسيكي (القديم) — اختياري من الإعدادات (repairLabelStyle):
    //    اسم المحل + رقم التذكرة كامل فوق بخط تحته، وتحته سطور بسيطة
    //    بأيقونات (جهاز/عطل/فني) زي الملصق اللي ناس اتعودت عليه.
    //    نفس بنية القياسات (LB/fs/الإزاحة) فالمقاسين والمعايرة شغالين عليه برضه.
    const CLASSIC_LABEL_HTML = `<div style="display:flex;flex-direction:column;height:100%;width:100%;padding:${LB.pad};direction:rtl;overflow:hidden">
      <div style="display:flex;justify-content:space-between;align-items:baseline;gap:1mm;direction:ltr;border-bottom:1.5px solid #000;padding-bottom:0.7mm">
        <span style="font-size:${fs(9.5)};font-weight:900;letter-spacing:0.5px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${_e(shopName)}</span>
        <span style="font-size:${fs(9.5)};font-weight:900;white-space:nowrap;flex:0 0 auto">#${_e(ticketNo)}</span>
      </div>
      <div style="display:flex;justify-content:space-between;align-items:baseline;gap:2mm;margin-top:0.6mm">
        <span style="font-size:${fs(11)};font-weight:900;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${_e(customerName)}</span>
        <span style="font-size:${fs(9)};font-weight:900;font-family:monospace;direction:ltr;white-space:nowrap">${_e(customerPhone)}</span>
      </div>
      <div style="font-size:${fs(10.5)};font-weight:900;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">📱 ${line3}</div>
      <div style="font-size:${fs(9)};font-weight:700;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">🔧 ${_e(issueDescription).substring(0, 40)}</div>
      ${techNameSticker ? `<div style="font-size:${fs(9)};font-weight:700;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">👤 ${_e(techNameSticker)}</div>` : ''}
      <div style="margin-top:auto;border-top:1px solid #000;padding-top:0.5mm;display:flex;justify-content:space-between;gap:2mm">
        <span style="font-size:${fs(8.5)};font-weight:700;font-family:monospace;direction:ltr;white-space:nowrap">${_e(receivedDate)}${devicePasscode ? ' | P:' + _e(devicePasscode) : ''}</span>
        ${costPart ? `<span style="font-size:${fs(9.5)};font-weight:900;white-space:nowrap">${costPart}</span>` : ''}
      </div>
    </div>`;

    // الاختيار من الإعدادات — الافتراضي الحديث
    const LABEL_INNER_HTML = _labelDigits(_bs.repairLabelStyle === 'classic' ? CLASSIC_LABEL_HTML : LABEL_TABLE_HTML);

    const labelDocHTML = `<!DOCTYPE html><html><head><meta charset="UTF-8"><style>@page{size:${LB.w}mm ${LB.h}mm;margin:0}*{margin:0;padding:0;box-sizing:border-box}body{${LABEL_BOX_CSS}}${labelTableCSS('body')}</style></head><body>${LABEL_INNER_HTML}</body></html>`;

    // ═══ الطباعة عبر إلكترون — نفس المحرك ونفس مقاس الصفحة في الحالتين ═══
    // الفرق الوحيد: silent = على طول للطابعة المحددة، وغير كده = ديالوج
    // اختيار طابعة. ⚠️ لازم يفضلوا على نفس المسار: الطباعة من نافذة منبثقة
    // بـwindow.print() بتسيب كروم ياخد ورق الدرايفر ويعمل fit-to-printable،
    // وعلى ملصق 38×25 ده بيكبّر المحتوى فالتليفون والتكلفة بيقعوا بره الاستيكر.
    if (_bPb) {
      const silentMode = !!_bs.barcodePrinterSilentMode;
      _bPb.printSilent({
        htmlContent: labelDocHTML,
        deviceName: _bs.barcodePrinterDeviceName || undefined,
        pageSize: { width: LB.w * 1000, height: LB.h * 1000 },
        showDialog: !silentMode
      });
      if (typeof showToast === 'function') {
        showToast(silentMode ? '🏷️ تم إرسال الملصق لطابعة الباركود' : '🖨️ اختار الطابعة من نافذة الطباعة', 'success');
      }
      return;
    }

    // ═══ احتياطي (من غير جسر طباعة): نافذة معاينة + طباعة المتصفح ═══
    const printWindow = window.open('', '_blank', 'width=520,height=420');
    if (!printWindow) {
      if (typeof showToast === 'function') showToast('فشل فتح نافذة الطباعة', 'error');
      return;
    }
    printWindow.document.write(`<!DOCTYPE html><html dir="rtl"><head><meta charset="UTF-8">
<title>ملصق الجهاز — ${_e(ticketNo)}</title>
<style>
  @page{size:${LB.w}mm ${LB.h}mm;margin:0}
  *{margin:0;padding:0;box-sizing:border-box}
  body{font-family:Arial,Tahoma,sans-serif;background:#f0f0f0;padding:20px;display:flex;flex-direction:column;align-items:center;gap:14px}
  /* outline مش border: مع box-sizing:border-box البوردر بياكل 2px من عرض
     الملصق فالمعاينة بتقص حرف من التليفون — outline مالوش أثر على المقاس */
  .elos-label{${LABEL_BOX_CSS};outline:1px solid #999;box-shadow:0 3px 12px rgba(0,0,0,0.18)}
  ${labelTableCSS('.elos-label')}
  .preview-title{font-size:14px;font-weight:bold;color:#333}
  .controls{display:flex;gap:10px}
  .btn{padding:9px 26px;border:none;border-radius:8px;cursor:pointer;font-size:14px;font-weight:bold;color:#fff}
  .btn-print{background:#4CAF50}.btn-close{background:#666}
  @media print{
    body{background:#fff;padding:0;display:block}
    .preview-title,.controls{display:none !important}
    .elos-label{outline:none;box-shadow:none}
  }
</style></head><body>
<div class="preview-title">معاينة ملصق الجهاز — ${LB.w} × ${LB.h} مم</div>
<div class="elos-label">${LABEL_INNER_HTML}</div>
<div class="controls">
  <button class="btn btn-close" onclick="window.close()">إغلاق</button>
  <button class="btn btn-print" onclick="window.print()">طباعة</button>
</div>
</body></html>`);
    printWindow.document.close();
    if (typeof showToast === 'function') showToast('جاري عرض ملصق الجهاز...', 'info');
    return;
  }

  } catch (error) {
    Logger.error('Error printing device label:', error);
    if (typeof showToast === 'function') showToast('فشل في طباعة ملصق الجهاز', 'error');
  }
}

// ═══════════════════════════════════════════════════════════════
// 📄 فاتورة PDF — حفظ على الجهاز أو إرسالها للعميل واتساب
// ═══════════════════════════════════════════════════════════════

// تحميل html2pdf عند الطلب (نفس نمط صفحة الأقساط — الـ bundle شامل jsPDF وhtml2canvas)
let _repairsPdfLibPromise = null;
function ensureRepairsPdfLib() {
  if (typeof html2pdf !== 'undefined') return Promise.resolve();
  if (_repairsPdfLibPromise) return _repairsPdfLibPromise;
  _repairsPdfLibPromise = new Promise((res, rej) => {
    const s = document.createElement('script');
    s.src = 'libs/html2pdf.min.js';
    s.onload = res;
    s.onerror = () => { _repairsPdfLibPromise = null; rej(new Error('فشل تحميل مكتبة الـ PDF')); };
    document.head.appendChild(s);
  });
  return _repairsPdfLibPromise;
}

// إعدادات البرنامج (اسم الشركة/اللوجو/التليفون/العنوان/العملة) — المصدر الرسمي
// هو قاعدة البيانات (elos-db://settings)؛ الـ localStorage مجرد كاش بيتحدث لما
// صفحة الإعدادات تتفتح، فممكن يكون فاضي أو قديم على جهاز جديد/فرعي
async function getAppSettingsFresh() {
  let local = {};
  try { local = JSON.parse(localStorage.getItem('appSettings') || '{}'); } catch (e) {}
  try {
    const dbSettings = await apiRequest('elos-db://settings');
    if (dbSettings && typeof dbSettings === 'object' && !Array.isArray(dbSettings)) {
      return { ...local, ...dbSettings }; // قاعدة البيانات بتكسب، والكاش بيكمّل النواقص
    }
  } catch (e) { /* أوفلاين عن السيرفر؟ نكمل بالكاش */ }
  return local;
}

// رمز العملة المختار (بدل "ج.م" الافتراضي) — الـ PDF بيتولّد في عنصر منفصل
// فمش بيعدّي على الـ currency-relabel بتاع الـ DOM
function repairsCurrencySymbol(settings) {
  const c = ((settings && settings.currency) || '').trim();
  if (c) return c;
  try {
    const lc = (JSON.parse(localStorage.getItem('appSettings') || '{}').currency || '').trim();
    if (lc) return lc;
  } catch (e) {}
  return 'ج.م';
}

// قالب فاتورة A4 أنيقة (منفصل عن قالب الطابعة الحرارية الضيّق)
function buildRepairInvoicePdfHTML(d, settings) {
  settings = settings || {};
  const cur = repairsCurrencySymbol(settings);
  const esc = window.escapeHtml || (s => String(s || ''));
  const money = (n) => `${window.fmt(n)} ${cur}`;
  const companyName = settings.companyName || ElosBrand.fallback();
  const companyLogo = settings.companyLogo || '';
  const companyPhone = settings.companyPhone || '';
  const companyAddress = settings.companyAddress || '';
  // 📋 نفس مصادر الفاتورة الورقية: شروط الضمان + رسالة النهاية من الإعدادات
  const warrantyTerms = (settings.repairWarrantyTerms || '').trim();
  const footerMsg = (settings.repairInvoiceFooter || settings.printerFooterMessage || 'شكراً لتعاملكم معنا').trim();

  const partsRows = (d.parts || []).map(p => `
    <tr>
      <td>${esc(p.name)}</td>
      <td class="c">${p.qty}</td>
      <td class="c">${money(p.unitPrice)}</td>
      <td class="c">${money(p.qty * p.unitPrice)}</td>
    </tr>`).join('');

  const paymentsRows = (d.payments || []).map(p => {
    const methodMap = { cash: 'كاش', mobile_wallet: 'محفظة', bank: 'بنك', card: 'محفظة', transfer: 'تحويل' };
    const kindMap = { deposit: 'عربون', partial: 'دفعة', final: 'تسوية', refund: 'استرداد' };
    return `<tr>
      <td>${kindMap[p.kind] || 'دفعة'} — ${methodMap[p.method || p.wallet_type] || 'كاش'}</td>
      <td class="c">${new Date(p.created_at).toLocaleDateString('ar-EG-u-nu-latn')}</td>
      <td class="c">${money(p.amount)}</td>
    </tr>`;
  }).join('');

  return `
  <style>
    .rinv, .rinv * { margin:0; padding:0; box-sizing:border-box; font-family:'Segoe UI',Tahoma,Arial,sans-serif; }
    .rinv { direction:rtl; width:100%; max-width:760px; margin:0 auto; background:#fff; color:#1e293b; padding:32px 36px; font-size:13px; }
    .rinv .hdr { display:flex; justify-content:space-between; align-items:center; border-bottom:3px solid #2563eb; padding-bottom:16px; }
    .rinv .hdr .co { display:flex; align-items:center; gap:14px; }
    .rinv .hdr img { max-height:64px; max-width:140px; object-fit:contain; }
    .rinv .hdr .co-name { font-size:22px; font-weight:800; color:#0f172a; }
    .rinv .hdr .co-sub { font-size:11px; color:#64748b; margin-top:3px; }
    .rinv .hdr .inv-badge { text-align:left; }
    .rinv .hdr .inv-title { font-size:18px; font-weight:800; color:#2563eb; }
    .rinv .hdr .inv-no { font-size:12px; color:#475569; margin-top:4px; }
    .rinv .meta { display:flex; gap:12px; margin:18px 0; }
    .rinv .meta .box { flex:1; background:#f8fafc; border:1px solid #e2e8f0; border-radius:10px; padding:12px 14px; }
    .rinv .meta .box h4 { font-size:11px; color:#2563eb; font-weight:700; margin-bottom:8px; }
    .rinv .meta .row { display:flex; justify-content:space-between; padding:2px 0; }
    .rinv .meta .row .l { color:#64748b; }
    .rinv .meta .row .v { font-weight:600; color:#0f172a; max-width:60%; text-align:left; }
    .rinv table { width:100%; border-collapse:collapse; margin-top:6px; }
    .rinv th { background:#1e293b; color:#fff; font-size:12px; padding:8px 10px; text-align:right; }
    .rinv th.c, .rinv td.c { text-align:center; }
    .rinv td { border-bottom:1px solid #e2e8f0; padding:8px 10px; }
    .rinv tr:nth-child(even) td { background:#f8fafc; }
    .rinv .sec-title { font-size:13px; font-weight:800; color:#0f172a; margin:18px 0 4px; }
    .rinv .totals { margin-top:16px; display:flex; justify-content:flex-start; }
    .rinv .totals .tbl { width:300px; border:1px solid #e2e8f0; border-radius:10px; overflow:hidden; }
    .rinv .totals .trow { display:flex; justify-content:space-between; padding:8px 14px; border-bottom:1px solid #eef2f7; }
    .rinv .totals .trow:last-child { border-bottom:none; }
    .rinv .totals .grand { background:#2563eb; color:#fff; font-weight:800; font-size:14px; }
    .rinv .totals .paid { color:#16a34a; font-weight:700; }
    .rinv .totals .rem { color:#dc2626; font-weight:700; }
    .rinv .warranty { margin-top:14px; background:#f0fdf4; border:1px solid #bbf7d0; color:#166534; border-radius:8px; padding:8px 12px; font-size:12px; }
    .rinv .terms { margin-top:10px; background:#f8fafc; border:1px solid #e2e8f0; border-right:3px solid #2563eb; border-radius:8px; padding:10px 14px; font-size:11.5px; color:#475569; line-height:1.9; }
    .rinv .terms b { display:block; color:#0f172a; font-size:12px; margin-bottom:3px; }
    .rinv .ftr { margin-top:26px; border-top:1px solid #e2e8f0; padding-top:12px; text-align:center; color:#64748b; font-size:11px; }
    .rinv .ftr .thanks { font-size:13px; font-weight:700; color:#2563eb; margin-bottom:3px; }
  </style>
  <div class="rinv">
    <div class="hdr">
      <div class="co">
        ${companyLogo ? `<img src="${companyLogo}" />` : ''}
        <div>
          <div class="co-name">${esc(companyName)}</div>
          <div class="co-sub">${esc(companyPhone)}${companyPhone && companyAddress ? ' • ' : ''}${esc(companyAddress)}</div>
        </div>
      </div>
      <div class="inv-badge">
        <div class="inv-title">فاتورة صيانة</div>
        <div class="inv-no">${esc(d.invoiceNo)}</div>
        <div class="inv-no">${d.dateStr} — ${d.timeStr}</div>
        ${(d.cashierName && settings.printerShowSeller !== false && settings.printerShowSeller !== 'false') ? `<div class="inv-no">الكاشير: ${esc(d.cashierName)}</div>` : ''}
      </div>
    </div>

    <div class="meta">
      <div class="box">
        <h4>بيانات العميل</h4>
        <div class="row"><span class="l">الاسم</span><span class="v">${esc(d.customerName) || '-'}</span></div>
        <div class="row"><span class="l">الهاتف</span><span class="v">${esc(d.customerPhone) || '-'}</span></div>
      </div>
      <div class="box">
        <h4>بيانات الجهاز</h4>
        <div class="row"><span class="l">${repairDeviceWord()}</span><span class="v">${esc(d.deviceModel) || '-'}</span></div>
        <div class="row"><span class="l">رقم التذكرة</span><span class="v">${esc(d.ticketNo)}</span></div>
        <div class="row"><span class="l">العطل</span><span class="v">${esc(d.issueDescription) || '-'}</span></div>
      </div>
    </div>

    <div class="sec-title">تفاصيل الفاتورة</div>
    <table>
      <thead><tr><th>البيان</th><th class="c">الكمية</th><th class="c">السعر</th><th class="c">الإجمالي</th></tr></thead>
      <tbody>
        <tr><td>أجرة الصيانة</td><td class="c">1</td><td class="c">${money(d.serviceFee)}</td><td class="c">${money(d.serviceFee)}</td></tr>
        ${partsRows}
      </tbody>
    </table>

    ${paymentsRows ? `
    <div class="sec-title">المدفوعات</div>
    <table>
      <thead><tr><th>الدفعة</th><th class="c">التاريخ</th><th class="c">المبلغ</th></tr></thead>
      <tbody>${paymentsRows}</tbody>
    </table>` : ''}

    <div class="totals">
      <div class="tbl">
        <div class="trow"><span>الإجمالي</span><span>${money(d.totalCost)}</span></div>
        ${d.discountAmount > 0 ? `<div class="trow"><span>الخصم ${d.discountInfo ? '(' + d.discountInfo + ')' : ''}</span><span>- ${money(d.discountAmount)}</span></div>` : ''}
        <div class="trow grand"><span>الصافي</span><span>${money(d.finalTotal)}</span></div>
        <div class="trow"><span>المدفوع</span><span class="paid">${money(d.totalPaid)}</span></div>
        <div class="trow"><span>المتبقي</span><span class="rem">${money(d.remaining)}</span></div>
      </div>
    </div>

    ${d.warrantyDays > 0 ? `<div class="warranty">🛡️ ضمان الإصلاح: ${d.warrantyDays} يوم من تاريخ التسليم${d.warrantyUntil ? ` — ساري حتى <span dir="ltr">${esc(d.warrantyUntil)}</span>` : ''}</div>` : ''}

    ${warrantyTerms ? `<div class="terms"><b>شروط وأحكام الضمان</b>${esc(warrantyTerms).replace(/\n/g, '<br>')}</div>` : ''}

    ${window.ElosShopContacts ? ElosShopContacts.a4(settings, settings.a4AccentColor) : ''}
    <div class="ftr">
      <div class="thanks">${esc(footerMsg)}</div>
      ${companyPhone || companyAddress ? `${esc(companyPhone)}${companyPhone && companyAddress ? ' — ' : ''}${esc(companyAddress)}` : ''}
    </div>
  </div>`;
}

// تجميع بيانات الفاتورة (نفس مصادر executePrintRepairInvoice) وبناء الـ PDF
async function exportRepairInvoicePDF(mode, opts) {
  // mode: 'save' (حفظ فقط) | 'save_whatsapp' (حفظ ثم واتساب) | 'whatsapp_direct' (إرسال مباشر بدون حفظ)
  // opts.includeParts === false → الفاتورة من غير قطع الغيار (الإجمالي كله أجرة صيانة — نفس الحرارية)
  opts = opts || {};
  // توافق عكسي: true/false القديمة
  if (mode === true) mode = 'save_whatsapp';
  if (mode === false || mode === undefined) mode = 'save';
  const saveFile = mode !== 'whatsapp_direct';
  const openWhatsAppAfter = mode === 'save_whatsapp' || mode === 'whatsapp_direct';
  if (!currentRepairId) {
    if (typeof showToast === 'function') showToast('لا توجد تذكرة مفتوحة', 'error');
    return;
  }
  try {
    const ticket = await apiRequest(`elos-db://repairs/${currentRepairId}`);

    let invoice = null;
    try {
      const invoices = await apiRequest('elos-db://repairs/invoices');
      invoice = (invoices || []).find(inv => inv.ticket_id === currentRepairId) || null;
    } catch (e) {}
    if (!invoice && ticket.status !== 'delivered') {
      if (typeof showToast === 'function') showToast('لا توجد فاتورة. يتم إنشاء الفاتورة عند التسليم.', 'warning');
      return;
    }

    // قطع الغيار — بتظهر إلا لو المستخدم اختار «بدون قطع الغيار» في المودال
    let parts = [];
    if (opts.includeParts !== false) try {
      const all = await apiRequest(`elos-db://repairs/${currentRepairId}/parts`);
      parts = (all || []).filter(p => p.status === 'reserved' || p.status === 'deducted' || p.status === 'consumed')
        .map(p => {
          const up = p.unit_price && p.unit_price > 0 ? p.unit_price
            : (p.part_sell_price && p.part_sell_price > 0 ? p.part_sell_price : (p.unit_cost || 0));
          return { name: p.part_name || 'قطعة', qty: p.qty || 1, unitPrice: up };
        });
    } catch (e) {}

    const paymentsData = await apiRequest(`elos-db://repairs/${currentRepairId}/payments`);
    const totalCost = ticket.total_cost || 0;
    const partsTotal = parts.reduce((s, p) => s + p.qty * p.unitPrice, 0);
    const now = new Date();

    const data = {
      invoiceNo: invoice?.invoice_no || `INV-${ticket.ticket_no || ''}`,
      ticketNo: ticket.ticket_no || '',
      dateStr: now.toLocaleDateString('ar-EG-u-nu-latn'),
      timeStr: now.toLocaleTimeString('ar-EG-u-nu-latn', { hour: '2-digit', minute: '2-digit' }),
      customerName: ticket.customer_name || '',
      customerPhone: ticket.customer_phone || '',
      deviceModel: ticket.device_model || ticket.device_category || '',
      issueDescription: ticket.issue_description || '',
      parts,
      serviceFee: Math.max(0, totalCost - partsTotal),
      totalCost,
      discountAmount: paymentsData.discount_amount || 0,
      discountInfo: paymentsData.discount_type === 'percentage' ? (paymentsData.discount_value || 0) + '%' : '',
      finalTotal: paymentsData.final_total || totalCost,
      payments: paymentsData.payments || [],
      totalPaid: paymentsData.total_paid || 0,
      remaining: paymentsData.remaining || 0,
      // 🛡️ قبل التسليم: المدة الصريحة بس ومن غير تاريخ انتهاء (ticketWarrantyPrint)
      warrantyDays: ticketWarrantyPrint(ticket).days,
      warrantyUntil: ticketWarrantyPrint(ticket).until,
      // 🧑‍💼 الكاشير اللي أنشأ الفاتورة (اسم العرض من السيرفر) — وإلا المستخدم الحالي
      cashierName: (invoice && (invoice.created_by_name || invoice.created_by)) || (typeof window.elosCurrentSellerName === 'function' ? window.elosCurrentSellerName() : '')
    };

    // ✅ الإرسال المباشر: يحتاج رقم عميل + خدمة واتساب مفعّلة (هي اللي بتبعت الـ PDF بدون حفظ)
    if (mode === 'whatsapp_direct') {
      if (!data.customerPhone) {
        if (typeof showToast === 'function') showToast('لا يوجد رقم هاتف للعميل', 'warning');
        return;
      }
      const st = await (window.elosWAStatus ? window.elosWAStatus() : null);
      if (!(st && st.enabled && st.riskAccepted)) {
        if (typeof showToast === 'function') showToast('⚠️ الإرسال المباشر يحتاج تفعيل خدمة إرسال واتساب من الإعدادات — أو استخدم "حفظ + واتساب"', 'warning', 5000);
        return;
      }
    }

    if (typeof showToast === 'function') showToast('جارٍ إنشاء الـ PDF…', 'info');
    // بيانات الشركة من قاعدة البيانات (الإعدادات المحفوظة فعلاً) مش الكاش المحلي
    const appSettings = await getAppSettingsFresh();
    const invoiceBody = buildRepairInvoicePdfHTML(data, appSettings);
    const fileName = `فاتورة-صيانة-${data.ticketNo || data.invoiceNo}.pdf`;

    // ✅ المسار الأساسي: printToPDF الأصلي عبر الـ main process — نص عربي سليم
    // وقابل للتحديد وملف أصغر. (html2canvas كان بيقص الهيدر ويضيّع المسافات
    // بين الكلمات العربية لأنه بيحوّل الصفحة لصورة raster)
    const pb = window.printBridge || (window.parent && window.parent.printBridge) || null;
    if (saveFile && pb && typeof pb.exportPdf === 'function') {
      const fullDoc = `<!DOCTYPE html><html dir="rtl" lang="ar"><head><meta charset="UTF-8"><title>فاتورة صيانة</title></head><body style="margin:0;background:#fff;">${invoiceBody}</body></html>`;
      const r = await pb.exportPdf({ html: fullDoc, fileName });
      if (!r || r.canceled) return; // المستخدم قفل نافذة الحفظ
      if (!r.success) {
        if (typeof showToast === 'function') showToast(r.error || 'فشل إنشاء الـ PDF', 'error');
        return;
      }
      if (typeof showToast === 'function') showToast('تم حفظ فاتورة الـ PDF', 'success');
    } else if (saveFile) {
      // مسار احتياطي (لو الـ preload قديم من غير exportPdf): html2pdf
      await ensureRepairsPdfLib();
      const holder = document.createElement('div');
      holder.style.cssText = 'width:760px;background:#fff;';
      holder.innerHTML = invoiceBody;
      const imgs = Array.from(holder.querySelectorAll('img'));
      await Promise.all(imgs.map(img => (img.complete && img.naturalWidth)
        ? Promise.resolve()
        : new Promise(res => { img.onload = img.onerror = () => res(); setTimeout(res, 1500); })));
      await html2pdf().set({
        margin: [8, 8, 8, 8],
        filename: fileName,
        image: { type: 'jpeg', quality: 0.97 },
        // scrollX/scrollY: 0 — من غيرهم html2canvas بيزيح الالتقاط بمقدار سكرول
        // الصفحة فبيقص أول الفاتورة (الهيدر). وشيلنا letterRendering لأنه بيضيّع
        // المسافات بين الكلمات العربية.
        html2canvas: { scale: 2, useCORS: true, backgroundColor: '#ffffff', scrollX: 0, scrollY: 0 },
        jsPDF: { unit: 'mm', format: 'a4', orientation: 'portrait' },
        pagebreak: { mode: ['avoid-all', 'css', 'legacy'] }
      }).from(holder).save();
      if (holder.parentNode) holder.parentNode.removeChild(holder);
      if (typeof showToast === 'function') showToast('تم حفظ فاتورة الـ PDF', 'success');
    }

    // إرسال الفاتورة واتساب
    if (openWhatsAppAfter) {
      if (!data.customerPhone) {
        if (typeof showToast === 'function') showToast('لا يوجد رقم هاتف للعميل', 'warning');
        return;
      }
      const cur = repairsCurrencySymbol(appSettings);
      // 🛡️ سطر الضمان بس لو التذكرة عليها مدة متحددة (مش الافتراضي)
      const _wt = ElosRepairWarranty.waWarrantyText(ticket);
      const _wLine = _wt ? `\n🛡️ الضمان: ${_wt}` : '';
      // لو خدمة Baileys مفعّلة → بنبعت النص + PDF الفاتورة تلقائياً (مفيش إرفاق يدوي)
      if (window.waServiceReady && window.waServiceReady()) {
        const msg = `مرحباً ${data.customerName || ''} 🌟\nفاتورة صيانة ${data.deviceModel || 'جهازك'} رقم ${data.invoiceNo}\nالإجمالي: ${window.fmt(data.finalTotal)} ${cur}${_wLine}`;
        const fullDoc = `<!DOCTYPE html><html dir="rtl" lang="ar"><head><meta charset="UTF-8"><title>فاتورة صيانة</title></head><body style="margin:0;background:#fff;">${invoiceBody}</body></html>`;
        await window.elosSendWhatsApp({ phone: data.customerPhone, text: msg, html: fullDoc, customerName: data.customerName || '', ref: String(data.invoiceNo || data.ticketNo || '') });
      } else {
        // مفيش خدمة → wa.me نص فقط (المستخدم يرفق ملف الـ PDF المحفوظ يدوياً)
        const msg = `مرحباً ${data.customerName || ''} 🌟\nفاتورة صيانة ${data.deviceModel || 'جهازك'} رقم ${data.invoiceNo}\nالإجمالي: ${window.fmt(data.finalTotal)} ${cur}${_wLine}\n📎 الفاتورة PDF مرفقة مع الرسالة`;
        const opened = await window.elosSendWhatsApp({ phone: data.customerPhone, text: msg });
        // false = الخدمة متصلة ومقفولة (elosSendWhatsApp قال السبب) — مفيش واتساب اتفتح
        if (opened && typeof showToast === 'function') showToast('افتح المرفقات في واتساب وأرفق ملف الفاتورة المحفوظ', 'info');
      }
    }
  } catch (error) {
    Logger.error('Failed to export invoice PDF:', error);
    if (typeof showToast === 'function') showToast(error.message || 'فشل إنشاء فاتورة الـ PDF', 'error');
  }
}

// اختيار: حفظ فقط / حفظ + واتساب — ومع/بدون قطع الغيار (نفس سؤال الطابعة الحرارية)
async function showRepairInvoicePdfOptions() {
  let modal = document.getElementById('repairInvoicePdfOptionsModal');
  if (modal) modal.remove();
  // 🔧 عدد قطع الغيار في التذكرة — عشان نعرض الخيار بس لو فيه قطع فعلاً
  let partsCount = 0;
  if (currentRepairId) {
    try {
      const all = await apiRequest(`elos-db://repairs/${currentRepairId}/parts`);
      partsCount = (all || []).filter(p => p.status === 'reserved' || p.status === 'deducted' || p.status === 'consumed').length;
    } catch (e) {}
  }
  modal = document.createElement('div');
  modal.id = 'repairInvoicePdfOptionsModal';
  modal.className = 'print-prompt-modal-overlay show';
  modal.innerHTML = `
    <div class="print-prompt-modal-content">
      <div class="print-prompt-header">
        <span class="print-prompt-icon"><i data-lucide="file-down" style="width:20px;height:20px;"></i></span>
        <h3>فاتورة PDF</h3>
      </div>
      <div class="print-prompt-body">
        <p>ابعت الفاتورة PDF للعميل واتساب مباشرةً، أو احفظها كملف على الجهاز.</p>
        ${partsCount > 0 ? `
        <label style="display:flex;align-items:center;justify-content:space-between;gap:10px;margin:0 0 12px;padding:10px 12px;border:1px solid var(--border,#e2e8f0);border-radius:10px;cursor:pointer;font-size:13px;">
          <span><i data-lucide="package" style="width:16px;height:16px;vertical-align:-3px;"></i> إظهار قطع الغيار في الفاتورة
            <small style="display:block;color:#8b93a6;margin-top:2px;">يوجد ${partsCount} قطعة غيار في هذه التذكرة — بدونها بيظهر الإجمالي كأجرة صيانة</small></span>
          <input type="checkbox" id="pdfIncludeParts" checked style="width:18px;height:18px;">
        </label>` : ''}
        <div class="print-prompt-buttons" style="flex-direction:column;">
          <button type="button" class="btn btn-success" id="btnPdfDirectWhatsApp" style="background:#25d366;border:none;">
            <span><i data-lucide="send" style="width:16px;height:16px;"></i></span>
            <span>إرسال واتساب مباشر (بدون حفظ)</span>
          </button>
          <button type="button" class="btn btn-primary" id="btnPdfSaveOnly">
            <span><i data-lucide="download" style="width:16px;height:16px;"></i></span>
            <span>حفظ على الجهاز</span>
          </button>
          <button type="button" class="btn btn-success" id="btnPdfSaveWhatsApp" style="background:#128c7e;border:none;">
            <span><i data-lucide="message-circle" style="width:16px;height:16px;"></i></span>
            <span>حفظ + واتساب العميل</span>
          </button>
        </div>
      </div>
      <div class="print-prompt-footer">
        <button type="button" class="btn btn-ghost" id="btnPdfCancel">إلغاء</button>
      </div>
    </div>`;
  document.body.appendChild(modal);
  window.refreshLucideIcons?.();
  const pdfOpts = () => ({ includeParts: partsCount > 0 ? !!document.getElementById('pdfIncludeParts')?.checked : true });
  document.getElementById('btnPdfDirectWhatsApp').addEventListener('click', () => { const o = pdfOpts(); modal.remove(); exportRepairInvoicePDF('whatsapp_direct', o); });
  document.getElementById('btnPdfSaveOnly').addEventListener('click', () => { const o = pdfOpts(); modal.remove(); exportRepairInvoicePDF('save', o); });
  document.getElementById('btnPdfSaveWhatsApp').addEventListener('click', () => { const o = pdfOpts(); modal.remove(); exportRepairInvoicePDF('save_whatsapp', o); });
  document.getElementById('btnPdfCancel').addEventListener('click', () => modal.remove());
  modal.addEventListener('click', (e) => { if (e.target === modal) modal.remove(); });
}

async function printRepairInvoice() {
  if (!currentRepairId) {
    if (typeof showToast === 'function') showToast('لا توجد تذكرة مفتوحة', 'error');
    return;
  }

  try {
    // Try to get invoice from the ticket
    const ticket = await apiRequest(`elos-db://repairs/${currentRepairId}`);

    // Check if invoice exists
    let invoice;
    try {
      const invoices = await apiRequest('elos-db://repairs/invoices');
      invoice = invoices.find(inv => inv.ticket_id === currentRepairId);
    } catch (e) {
      // No invoice yet
    }

    if (!invoice && ticket.status !== 'delivered') {
      if (typeof showToast === 'function') showToast('لا توجد فاتورة. يتم إنشاء الفاتورة عند التسليم.', 'warning');
      return;
    }

    // Fetch ticket parts to check if any exist
    let ticketPartsForInvoice = [];
    try {
      const parts = await apiRequest(`elos-db://repairs/${currentRepairId}/parts`);
      ticketPartsForInvoice = (parts || []).filter(p => p.status === 'reserved' || p.status === 'deducted' || p.status === 'consumed');
    } catch (e) {
      // No parts
    }

    // If parts exist, show option modal before printing
    if (ticketPartsForInvoice.length > 0) {
      showRepairInvoicePrintOptions(ticket, invoice, ticketPartsForInvoice);
    } else {
      // No parts, print directly
      executePrintRepairInvoice(ticket, invoice, []);
    }

  } catch (error) {
    Logger.error('Failed to print invoice:', error);
    if (typeof showToast === 'function') showToast(error.message || 'فشل في طباعة الفاتورة', 'error');
  }
}

function showRepairInvoicePrintOptions(ticket, invoice, parts) {
  // Remove existing modal if any
  let modal = document.getElementById('repairInvoicePrintOptionsModal');
  if (modal) modal.remove();

  modal = document.createElement('div');
  modal.id = 'repairInvoicePrintOptionsModal';
  modal.className = 'print-prompt-modal-overlay show';
  modal.innerHTML = `
    <div class="print-prompt-modal-content">
      <div class="print-prompt-header">
        <span class="print-prompt-icon"><i data-lucide="printer" style="width:20px;height:20px;"></i></span>
        <h3>خيارات طباعة الفاتورة</h3>
        <p class="print-prompt-ticket-no">تذكرة #${window.escapeHtml(ticket.ticket_no || '')}</p>
      </div>
      <div class="print-prompt-body">
        <p>هل تريد إظهار قطع الغيار في الفاتورة؟</p>
        <p style="font-size: 12px; color: #8b93a6; margin-top: -8px;">يوجد ${parts.length} قطعة غيار في هذه التذكرة</p>
        <div class="print-prompt-buttons">
          <button type="button" class="btn btn-primary" id="btnPrintInvoiceWithParts">
            <span><i data-lucide="package" style="width:16px;height:16px;"></i></span>
            <span>طباعة مع قطع الغيار</span>
          </button>
          <button type="button" class="btn btn-secondary" id="btnPrintInvoiceWithoutParts">
            <span><i data-lucide="file-text" style="width:16px;height:16px;"></i></span>
            <span>طباعة بدون قطع الغيار</span>
          </button>
        </div>
      </div>
      <div class="print-prompt-footer">
        <button type="button" class="btn btn-ghost" id="btnPrintInvoiceCancel">إلغاء</button>
      </div>
    </div>
  `;
  document.body.appendChild(modal);
  window.refreshLucideIcons?.();

  document.getElementById('btnPrintInvoiceWithParts').addEventListener('click', () => {
    modal.remove();
    executePrintRepairInvoice(ticket, invoice, parts);
  });
  document.getElementById('btnPrintInvoiceWithoutParts').addEventListener('click', () => {
    modal.remove();
    executePrintRepairInvoice(ticket, invoice, []);
  });
  document.getElementById('btnPrintInvoiceCancel').addEventListener('click', () => {
    modal.remove();
  });
  modal.addEventListener('click', (e) => {
    if (e.target === modal) modal.remove();
  });
}

async function executePrintRepairInvoice(ticket, invoice, partsToShow) {
  try {
    // Get settings
    const settings = JSON.parse(localStorage.getItem('appSettings') || '{}');
    const companyName = settings.companyName || ElosBrand.fallback();
    const companyLogo = settings.companyLogo || '';
    const companyPhone = settings.companyPhone || '';
    const companyAddress = settings.companyAddress || '';
    const paperWidth = settings.printerPaperWidth === '58' ? '54mm' : '72mm';
    const pageSize = settings.printerPaperWidth || '80';

    const ticketNo = ticket.ticket_no || '';
    const invoiceNo = invoice?.invoice_no || `INV-${ticketNo}`;
    const customerName = ticket.customer_name || '';
    const customerPhone = ticket.customer_phone || '';
    const deviceModel = ticket.device_model || ticket.device_category || '';
    const totalCost = ticket.total_cost || 0;
    const issueDescription = ticket.issue_description || '';

    // Get payments
    const paymentsData = await apiRequest(`elos-db://repairs/${currentRepairId}/payments`);
    const payments = paymentsData.payments || [];
    const totalPaid = paymentsData.total_paid || 0;
    const remaining = paymentsData.remaining || 0;
    const discountType = paymentsData.discount_type || null;
    const discountValue = paymentsData.discount_value || 0;
    const discountAmount = paymentsData.discount_amount || 0;
    const finalTotal = paymentsData.final_total || totalCost;

    const now = new Date();
    const dateStr = now.toLocaleDateString('ar-EG-u-nu-latn');
    const timeStr = now.toLocaleTimeString('ar-EG-u-nu-latn', { hour: '2-digit', minute: '2-digit' });

    // Build payments HTML only
    const methodLabelsMap = { cash: 'كاش', mobile_wallet: 'محفظة', bank: 'بنك', card: 'محفظة', transfer: 'تحويل' };
    const kindLabelsMap = { deposit: 'عربون', partial: 'دفعة', final: 'تسوية', refund: 'استرداد' };

    let paymentsHTML = '';
    if (payments.length > 0) {
      payments.forEach(p => {
        const methodLabel = methodLabelsMap[p.method || p.wallet_type] || 'كاش';
        const kindLabel = kindLabelsMap[p.kind] || 'دفعة';
        const payDate = new Date(p.created_at).toLocaleDateString('ar-EG-u-nu-latn');
        paymentsHTML += `
          <div class="acc-item">
            <span>${kindLabel} - ${methodLabel} (${payDate})</span>
            <span>${window.fmt(p.amount)}</span>
          </div>`;
      });
    }

    // Build parts HTML
    let partsHTML = '';
    let partsTotalCost = 0;
    if (partsToShow && partsToShow.length > 0) {
      partsToShow.forEach(part => {
        const unitPrice = part.unit_price && part.unit_price > 0
          ? part.unit_price
          : (part.part_sell_price && part.part_sell_price > 0 ? part.part_sell_price : (part.unit_cost || 0));
        const lineTotal = (part.qty || 0) * unitPrice;
        partsTotalCost += lineTotal;
        const partName = part.part_name || 'غير محدد';
        partsHTML += `
          <div class="acc-item">
            <span>${window.escapeHtml(partName)} × ${part.qty || 1}</span>
            <span>${window.fmt(lineTotal)}</span>
          </div>`;
      });
    }

    // تكلفة الصيانة = الإجمالي - قطع الغيار
    const serviceFee = Math.max(0, totalCost - partsTotalCost);

    // ✅ استخدام التصميم المشترك
    if (typeof buildRepairInvoiceHTML === 'function') {
      var partsForBuilder = (partsToShow||[]).map(function(p) {
        var up = p.unit_price && p.unit_price > 0 ? p.unit_price : (p.part_sell_price && p.part_sell_price > 0 ? p.part_sell_price : (p.unit_cost || 0));
        return { name: p.part_name || 'قطعة', qty: p.qty || 1, unitPrice: up };
      });
      var html = buildRepairInvoiceHTML({
        invoiceNo: invoiceNo, ticketNo: ticketNo,
        scanCode: getRepairScanCode(ticket || { ticket_no: ticketNo }),
        dateStr: dateStr, timeStr: timeStr,
        customerName: customerName, customerPhone: customerPhone, deviceModel: deviceModel,
        issueDescription: issueDescription,
        parts: partsForBuilder, serviceFee: serviceFee, totalCost: totalCost,
        discountAmount: discountAmount, discountInfo: discountType === 'percentage' ? discountValue + '%' : '',
        finalTotal: finalTotal, payments: payments, totalPaid: totalPaid, remaining: remaining,
        // 🛡️ قبل التسليم: المدة الصريحة بس ومن غير تاريخ انتهاء (ticketWarrantyPrint)
        warrantyDays: ticketWarrantyPrint(ticket).days,
        warrantyUntil: ticketWarrantyPrint(ticket).until,
        warrantyFromDelivery: ticketWarrantyPrint(ticket).fromDelivery,
        // 🧑‍💼 الكاشير اللي أنشأ الفاتورة (اسم العرض من السيرفر) — وإلا المستخدم الحالي
        cashierName: (invoice && (invoice.created_by_name || invoice.created_by)) || (typeof window.elosCurrentSellerName === 'function' ? window.elosCurrentSellerName() : '')
      });
      printReceiptHTML(html, '🖨️ تم طباعة فاتورة الصيانة');
      return;
    }

    // Fallback: الكود القديم
    const printContent = `
<!DOCTYPE html>
<html dir="rtl" lang="ar">
<head>
  <meta charset="UTF-8">
  <title>فاتورة صيانة - ${invoiceNo}</title>
  <style>
    * { margin: 0; padding: 0; box-sizing: border-box; }
    @page { size: ${pageSize}mm auto; margin: 0; }

    body {
      font-family: Arial, Tahoma, sans-serif;
      width: ${paperWidth};
      max-width: ${paperWidth};
      margin: 0 auto;
      padding: 4mm;
      background: #fff;
      color: #000;
      font-size: 11px;
      line-height: 1.4;
      font-weight: 600;
      -webkit-print-color-adjust: exact;
      print-color-adjust: exact;
    }

    .header {
      text-align: center;
      padding-bottom: 3mm;
      border-bottom: 0.5mm solid #000;
      margin-bottom: 3mm;
    }
    .logo { max-width: 14mm; max-height: 14mm; margin-bottom: 1mm; }
    .shop-name { font-size: 15px; font-weight: 700; letter-spacing: 0.5mm; }
    .shop-info { font-size: 9px; color: #444; margin-top: 0.5mm; }

    .inv-title {
      text-align: center;
      font-size: 13px;
      font-weight: 700;
      padding: 2mm 0;
      border-bottom: 0.3mm solid #000;
      letter-spacing: 0.5mm;
    }

    .info-grid {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 1mm;
      padding: 2mm 0;
      border-bottom: 0.3mm solid #000;
      font-size: 10px;
    }
    .info-grid .info-item { padding: 1mm 0; }
    .info-grid .info-label { color: #666; font-weight: 600; }
    .info-grid .info-val { font-weight: 700; }

    .section {
      padding: 2.5mm 0;
      border-bottom: 0.3mm solid #000;
    }
    .section-title {
      font-size: 10px;
      font-weight: 700;
      margin-bottom: 2mm;
      padding-bottom: 1mm;
      border-bottom: 0.2mm dashed #aaa;
    }

    .line-item {
      display: flex;
      justify-content: space-between;
      padding: 1.5mm 0;
      font-size: 11px;
      font-weight: 600;
    }
    .line-item.subtotal {
      border-top: 0.2mm dashed #aaa;
      margin-top: 1mm;
      padding-top: 2mm;
      font-weight: 700;
    }

    .total-box {
      background: #000;
      color: #fff;
      margin: 3mm -4mm;
      padding: 3.5mm 4mm;
      display: flex;
      justify-content: space-between;
      align-items: center;
    }
    .total-box .total-label { font-size: 12px; font-weight: 700; }
    .total-box .total-amount { font-size: 16px; font-weight: 900; }

    .summary-row {
      display: flex;
      justify-content: space-between;
      padding: 2mm 0;
      font-size: 11px;
      font-weight: 700;
      border-bottom: 0.2mm dashed #aaa;
    }
    .summary-row:last-child { border-bottom: none; }
    .summary-row.remaining {
      background: #f5f5f5;
      margin: 0 -4mm;
      padding: 2.5mm 4mm;
      font-size: 12px;
      font-weight: 900;
      border-bottom: none;
    }
    .paid-full {
      text-align: center;
      font-size: 11px;
      font-weight: 700;
      padding: 2mm 0;
    }

    .footer {
      text-align: center;
      padding-top: 3mm;
      margin-top: 2mm;
      border-top: 0.3mm solid #000;
    }
    .footer-msg {
      font-size: 10px;
      font-weight: 600;
      margin-bottom: 1.5mm;
    }
    .barcode { margin-top: 2mm; }
    .barcode svg { max-width: 80%; height: auto; }
    .barcode-num {
      font-family: monospace;
      font-size: 10px;
      font-weight: 700;
      margin-top: 1mm;
    }
    .elos-sig {
      margin-top: 3mm;
      padding-top: 2mm;
      border-top: 0.3mm dashed #000;
      font-size: 9px;
      font-weight: 600;
      letter-spacing: 0.3mm;
    }
  </style>
</head>
<body>

  <!-- Header -->
  <div class="header">
    ${companyLogo ? `<img src="${companyLogo}" class="logo" />` : ''}
    <div class="shop-name">${companyName}</div>
    ${companyPhone ? `<div class="shop-info">📞 ${companyPhone}</div>` : ''}
    ${companyAddress ? `<div class="shop-info">📍 ${companyAddress}</div>` : ''}
  </div>

  <div class="inv-title">فاتورة صيانة</div>

  <!-- معلومات الفاتورة -->
  <div class="info-grid">
    <div class="info-item">
      <span class="info-label">رقم الفاتورة:</span>
      <span class="info-val">#${window.escapeHtml(invoiceNo)}</span>
    </div>
    <div class="info-item">
      <span class="info-label">التاريخ:</span>
      <span class="info-val">${dateStr}</span>
    </div>
    ${customerName ? `
    <div class="info-item">
      <span class="info-label">العميل:</span>
      <span class="info-val">${window.escapeHtml(customerName)}</span>
    </div>` : ''}
    ${customerPhone ? `
    <div class="info-item">
      <span class="info-label">الهاتف:</span>
      <span class="info-val">${window.escapeHtml(customerPhone)}</span>
    </div>` : ''}
    <div class="info-item">
      <span class="info-label">الجهاز:</span>
      <span class="info-val">${window.escapeHtml(deviceModel)}</span>
    </div>
    <div class="info-item">
      <span class="info-label">التذكرة:</span>
      <span class="info-val">#${window.escapeHtml(ticketNo)}</span>
    </div>
  </div>

  ${issueDescription ? `
  <div class="section" style="border-bottom:none;padding-bottom:0;">
    <div class="section-title">الأعمال المنفذة</div>
    <div style="font-size:10px;line-height:1.6;padding:1mm 0;">${window.escapeHtml(issueDescription)}</div>
  </div>
  ` : ''}

  <!-- تفاصيل التكلفة -->
  <div class="section">
    <div class="section-title">تفاصيل التكلفة</div>

    ${partsHTML ? `
      ${partsHTML}
      <div class="line-item subtotal">
        <span>إجمالي قطع الغيار</span>
        <span>${window.fmt(partsTotalCost)}</span>
      </div>
    ` : ''}

    ${serviceFee > 0 ? `
      <div class="line-item" ${partsHTML ? '' : ''}>
        <span>تكلفة الصيانة</span>
        <span>${window.fmt(serviceFee)}</span>
      </div>
    ` : ''}

    ${discountAmount > 0 ? `
      <div class="line-item subtotal" style="border-top: 0.2mm dashed #aaa; margin-top: 1mm; padding-top: 2mm;">
        <span>الإجمالي قبل الخصم</span>
        <span>${window.fmt(totalCost)}</span>
      </div>
      <div class="line-item" style="color: #c00;">
        <span>خصم ${discountType === 'percentage' ? discountValue + '%' : ''}</span>
        <span>- ${window.fmt(discountAmount)}</span>
      </div>
    ` : ''}
  </div>

  <!-- الإجمالي -->
  <div class="total-box">
    <span class="total-label">الإجمالي</span>
    <span class="total-amount">${window.fmt(finalTotal)} ج.م</span>
  </div>

  <!-- المدفوعات -->
  ${payments.length > 0 ? `
    <div class="section" style="border-bottom:none;">
      <div class="section-title">المدفوعات</div>
      ${paymentsHTML}
    </div>
  ` : ''}

  <!-- المدفوع / المتبقي -->
  ${remaining > 0 ? `
    <div class="summary-row">
      <span>إجمالي المدفوع</span>
      <span>${window.fmt(totalPaid)} ج.م</span>
    </div>
    <div class="summary-row remaining">
      <span>المتبقي</span>
      <span>${window.fmt(remaining)} ج.م</span>
    </div>
  ` : `
    <div class="paid-full">✅ تم الدفع بالكامل</div>
  `}

  <!-- Footer -->
  <div class="footer">
    <div class="footer-msg">${settings.repairInvoiceFooter || settings.printerFooterMessage || 'شكراً لتعاملكم معنا'}</div>
    ${(() => { const w = ticketWarrantyPrint(ticket); return w.days ? `<div class="footer-msg" style="font-size: 10px;">ضمان الصيانة: ${w.days} يوم ${w.until ? `— حتى <span dir="ltr">${w.until}</span>` : 'من تاريخ التسليم'}</div>` : ''; })()}
    ${settings.repairWarrantyTerms ? `<div class="footer-msg" style="font-size: 9px; margin-top: 1mm;">${settings.repairWarrantyTerms.replace(/\n/g, '<br>')}</div>` : ''}
    <div class="barcode" style="margin: 4mm 0; text-align: center;">
      ${typeof BarcodeService !== 'undefined'
        ? BarcodeService.generateCode128SVG(getRepairScanCode(ticket || { ticket_no: ticketNo }) || '000000', 200, 40)
        : generateBarcodeSVG(getRepairScanCode(ticket || { ticket_no: ticketNo }) || '000000')
      }
      <div class="barcode-num" style="margin-top: 2mm; font-size: 11px; font-weight: 700;">${window.escapeHtml(invoiceNo)}</div>
    </div>
    ${window.ElosShopContacts ? ElosShopContacts.thermal(settings) : ''}
    ${ElosBrand.html(`<div class="elos-sig">
      <div>ELOS ACCOUNTING SYSTEM</div>
      <div>01031372078</div>
    </div>`)}
  </div>

</body>
</html>`;

    const printWindow = window.open('', '_blank', 'width=350,height=700');
    if (!printWindow) {
      if (typeof showToast === 'function') showToast('فشل فتح نافذة الطباعة', 'error');
      return;
    }

    printWindow.document.write(printContent);
    printWindow.document.close();

    printWindow.onload = function() {
      setTimeout(() => {
        printWindow.print();
        printWindow.close();
      }, 300);
    };

    if (typeof showToast === 'function') showToast('جاري طباعة فاتورة الصيانة...', 'info');

  } catch (error) {
    Logger.error('Failed to print invoice:', error);
    if (typeof showToast === 'function') showToast(error.message || 'فشل في طباعة الفاتورة', 'error');
  }
}

async function generateRepairInvoice() {
  if (!currentRepairId) {
    if (typeof showToast === 'function') showToast('لا توجد تذكرة مفتوحة', 'error');
    return;
  }

  try {
    const result = await apiRequest(`elos-db://repairs/${currentRepairId}/generate-invoice`, {
      method: 'POST',
      body: JSON.stringify({})
    });

    if (result.ok || result.invoice_no) {
      if (typeof showToast === 'function') showToast(`تم إنشاء الفاتورة: ${result.invoice_no}`, 'success');
      // Update UI
      document.getElementById('btnGenerateInvoice').style.display = 'none';
      await loadTicketEvents(currentRepairId);
      // تحديث بطاقات KPI بعد إنشاء الفاتورة
      await updateDashboardStats();
    }
  } catch (error) {
    Logger.error('Failed to generate invoice:', error);
    if (typeof showToast === 'function') showToast(error.message || 'فشل في إنشاء الفاتورة', 'error');
  }
}

function copyTicketNumber() {
  const ticketNo = document.getElementById('detailsTicketNo')?.textContent || '';
  if (ticketNo) {
    navigator.clipboard.writeText(ticketNo).then(() => {
      if (typeof showToast === 'function') showToast('تم نسخ رقم التذكرة', 'success');
    }).catch(err => {
      Logger.error('Failed to copy:', err);
    });
  }
}

function copyCustomerPhone() {
  const phone = document.getElementById('detailCustomerPhone')?.textContent || '';
  if (phone) {
    navigator.clipboard.writeText(phone).then(() => {
      if (typeof showToast === 'function') showToast('تم نسخ رقم الهاتف', 'success');
    }).catch(err => {
      Logger.error('Failed to copy:', err);
    });
  }
}

// ═══════════════════════════════════════════════════════════════
// 🏷️ BARCODE PRINTING FOR REPAIRS (V2.1)
// ═══════════════════════════════════════════════════════════════

/**
 * طباعة ملصق استلام الصيانة (نص فقط - بدون باركود)
 * يُطبع على ملصق 38×25mm بخط واضح قابل للقراءة
 * @param {Object} ticket - بيانات التذكرة
 * @param {Object} options - خيارات الطباعة
 */
async function printRepairBarcode(ticket, options = {}) {
  if (!ticket) {
    if (typeof showToast === 'function') showToast('لا توجد تذكرة للطباعة', 'error');
    return;
  }

  try {
    // إعداد بيانات الاستلام
    const ticketNo = ticket.ticket_no || ticket.id || '';
    const deviceModel = ticket.device_model || ticket.model || 'غير محدد';
    const deviceCategory = DEVICE_CATEGORIES[ticket.device_category] || ticket.device_category || '';
    const clientName = ticket.customer_name || '';
    const clientPhone = ticket.customer_phone || '';
    const problemDesc = (ticket.issue_description || '').substring(0, 40); // اقطع لو طويل
    const receivedDate = ticket.created_at ? new Date(ticket.created_at).toLocaleDateString('ar-EG-u-nu-latn') : '';
    // ✅ التكلفة: نقرأ من total_cost (الأدق - مجموع قطع وأجور) ثم package_price كـ fallback
    const estimatedCost = Number(ticket.total_cost) || Number(ticket.package_price) || 0;
    const techLabel = (ticket.assigned_tech_name || '').trim() || '';

    Logger.log('🖨️ Printing repair receipt label:', ticketNo);

    const devicePasscode = ticket.device_passcode || '';
    const shopName = getShopName();

    // إنشاء ملصق نصي (38×25mm = 140×90px)
    const labelHTML = `
      <div class="repair-receipt-label" style="
        width: 140px;
        height: 90px;
        max-width: 140px;
        max-height: 90px;
        background: #ffffff;
        padding: 2px;
        font-family: Arial, Tahoma, sans-serif;
        box-sizing: border-box;
        display: flex;
        flex-direction: column;
        justify-content: space-between;
        overflow: hidden;
        direction: rtl;
        color: #000000;
        -webkit-print-color-adjust: exact;
        print-color-adjust: exact;
      ">
        <!-- Header: رقم التذكرة + اسم المحل -->
        <div style="
          display: flex;
          justify-content: space-between;
          align-items: center;
          border-bottom: 1.5px solid #000;
          padding-bottom: 1px;
          margin-bottom: 1px;
        ">
          <span style="font-size: 9px; font-weight: 900; font-family: Consolas, monospace; direction: ltr; letter-spacing: 0.3px;">#${ticketNo}</span>
          <span style="font-size: 7px; font-weight: 900; text-transform: uppercase;">${window.escapeHtml(shopName)}</span>
        </div>

        <!-- العميل + التليفون -->
        <div style="
          display: flex;
          justify-content: space-between;
          align-items: center;
          line-height: 1.2;
        ">
          <span style="font-size: 8px; font-weight: 900; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 55%;">${clientName}</span>
          ${clientPhone ? `<span style="font-size: 8px; font-weight: 900; font-family: Consolas, monospace; direction: ltr; white-space: nowrap;">${clientPhone}</span>` : ''}
        </div>

        <!-- الجهاز -->
        <div style="
          font-size: 8px;
          font-weight: 900;
          color: #000000;
          white-space: nowrap;
          overflow: hidden;
          text-overflow: ellipsis;
          line-height: 1.2;
        ">${deviceModel}${deviceCategory ? ' - ' + deviceCategory : ''}</div>

        <!-- المشكلة -->
        <div style="
          font-size: 7px;
          font-weight: 800;
          color: #000;
          white-space: nowrap;
          overflow: hidden;
          text-overflow: ellipsis;
          line-height: 1.2;
        ">${problemDesc || 'صيانة'}</div>

        ${techLabel ? `<div style="font-size: 7px; font-weight: 800; color: #000; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; line-height: 1.2;">${window.escapeHtml(techLabel)}</div>` : ''}

        ${devicePasscode ? `
        <div style="
          display: flex;
          align-items: center;
          gap: 2px;
          line-height: 1.2;
        ">
          <span style="font-size: 7px; font-weight: 800; color: #000;">كود:</span>
          <span style="font-size: 8px; font-weight: 900; font-family: Consolas, monospace; direction: ltr; border: 1px solid #000; padding: 0 3px; border-radius: 1px;">${window.escapeHtml(devicePasscode)}</span>
        </div>` : ''}

        <!-- التاريخ والتكلفة -->
        <div style="
          display: flex;
          justify-content: space-between;
          align-items: center;
          font-size: 7px;
          font-weight: 900;
          color: #000000;
          border-top: 1.5px solid #000;
          padding-top: 1px;
          margin-top: 1px;
        ">
          <span>${receivedDate}</span>
          ${estimatedCost > 0 ? `<span style="border: 1px solid #000; padding: 0 3px; font-weight: 900;">${estimatedCost.toLocaleString()} ج</span>` : ''}
        </div>
      </div>
    `;

    // بناء HTML الطباعة الكامل
    const printHTML = `
      <!DOCTYPE html>
      <html>
      <head>
        <meta charset="UTF-8">
        <title>ملصق استلام صيانة - #${ticketNo}</title>
        <style>
          * { margin: 0; padding: 0; box-sizing: border-box; }
          body { background: white; margin: 0; padding: 0; }
          @media print {
            @page { size: 38mm 25mm; margin: 0; }
            body { background: white; }
            .repair-receipt-label {
              page-break-after: always;
              page-break-inside: avoid;
            }
            .repair-receipt-label * {
              color: #000000 !important;
              -webkit-print-color-adjust: exact !important;
              print-color-adjust: exact !important;
            }
          }
        </style>
      </head>
      <body>${_labelDigits(labelHTML)}</body>
      </html>
    `;

    // ✅ طباعة مباشرة على طابعة الباركود
    const _bSett = JSON.parse(localStorage.getItem('appSettings') || '{}');
    const _bPbr = window.printBridge || (window.parent && window.parent.printBridge) || null;
    if (_bSett.barcodePrinterSilentMode && _bPbr) {
      _bPbr.printSilent({
        htmlContent: printHTML,
        deviceName: _bSett.barcodePrinterDeviceName || undefined,
        pageSize: { width: 38000, height: 25000 }
      });
      if (typeof showToast === 'function') showToast('🏷️ تم إرسال الملصق لطابعة الباركود', 'success');
      return;
    }

    // Fallback: نافذة معاينة
    const printWindow = window.open('', '_blank', 'width=400,height=350');
    printWindow.document.write(`
      <!DOCTYPE html>
      <html>
      <head>
        <meta charset="UTF-8">
        <title>ملصق استلام صيانة - #${ticketNo}</title>
        <style>
          * { margin: 0; padding: 0; box-sizing: border-box; }
          body { font-family: Arial, sans-serif; background: #f0f0f0; padding: 20px; text-align: center; }
          .controls { margin-bottom: 20px; }
          .controls button {
            padding: 10px 20px; margin: 0 5px; border: none; border-radius: 5px;
            font-size: 14px; font-weight: bold; cursor: pointer;
          }
          .btn-print { background: #3b82f6; color: white; }
          .btn-close { background: #666; color: white; }
          .preview { display: inline-block; border: 1px dashed #999; background: white; }
          @media print {
            @page { size: 38mm 25mm; margin: 0; }
            .controls { display: none !important; }
            body { background: white; padding: 0; }
            .preview { border: none; }
            .repair-receipt-label * {
              color: #000000 !important;
              -webkit-print-color-adjust: exact !important;
              print-color-adjust: exact !important;
            }
          }
        </style>
      </head>
      <body>
        <div class="controls">
          <button class="btn-print" onclick="window.print()">🖨️ طباعة</button>
          <button class="btn-close" onclick="window.close()">✕ إغلاق</button>
        </div>
        <div class="preview">${_labelDigits(labelHTML)}</div>
      </body>
      </html>
    `);
    printWindow.document.close();

    if (typeof showToast === 'function') {
      showToast('تم فتح نافذة طباعة ملصق الاستلام', 'info');
    }

  } catch (error) {
    Logger.error('Print repair receipt error:', error);
    if (typeof showToast === 'function') {
      showToast(error.message || 'فشل في طباعة ملصق الاستلام', 'error');
    }
  }
}

/**
 * البحث عن تذكرة بالباركود
 * @param {String} barcode - الباركود
 * @returns {Object} بيانات التذكرة
 */
async function searchTicketByBarcode(barcode) {
  if (!barcode || barcode.trim().length < 2) {
    return null;
  }

  // ملاحظة: مابنبلعش الخطأ هنا — الاستدعاء بيميّز بين «مفيش تذكرة»
  // و«البحث نفسه فشل» (صلاحيات/سيرفر)، وقبل كده الاتنين كانوا بيطلعوا
  // نفس الرسالة «لم يتم العثور».
  return await apiRequest(`elos-db://repairs/by-barcode/${encodeURIComponent(barcode.trim())}`);
}

/**
 * فتح تذكرة عبر السكانر
 * يستخدم عند مسح الباركود من السكانر
 */
async function openTicketByBarcodeScan(barcode) {
  if (!barcode) return;

  try {
    const result = await searchTicketByBarcode(barcode);

    // كود مربوط بأكتر من تذكرة — نعرضهم بدل ما نخمّن
    if (result && result.ambiguous && Array.isArray(result.candidates)) {
      showBarcodeCandidates(barcode, result.candidates);
      return;
    }

    if (result && result.id) {
      openDetailsModal(result.id);
      if (typeof showToast === 'function') {
        showToast(`تذكرة #${result.ticket_no || result.id} — كود ${barcode}`, 'success', 2000);
      }
    } else if (typeof showToast === 'function') {
      showToast(`مفيش تذكرة بالكود ${barcode}`, 'warning', 3500);
    }
  } catch (error) {
    Logger.error('Open ticket by barcode error:', error);
    if (typeof showToast === 'function') {
      // بنعرض الكود المسحوب في الرسالة — من غيره مافيش طريقة تعرف
      // السكانر قرا إيه بالظبط لما الحاجة تبوظ
      showToast(`${error?.message || 'خطأ في البحث'} (الكود: ${barcode})`, 'error', 4000);
    }
  }
}

/**
 * كود واحد على أكتر من تذكرة — نخلي المستخدم يختار بدل ما نفتح صف عشوائي
 */
function showBarcodeCandidates(code, candidates) {
  const esc = window.escapeHtml || (s => String(s == null ? '' : s));
  const existing = document.getElementById('barcodeCandidatesOverlay');
  if (existing) existing.remove();

  const overlay = document.createElement('div');
  overlay.id = 'barcodeCandidatesOverlay';
  overlay.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,0.6);z-index:1000002;display:flex;align-items:center;justify-content:center;padding:20px;';
  overlay.innerHTML = `
    <div style="background:var(--bg-secondary,#1e2530);border:1px solid var(--border);border-radius:12px;max-width:520px;width:100%;overflow:hidden;">
      <div style="padding:14px 16px;border-bottom:1px solid var(--border);font-weight:700;color:var(--warning);">
        الكود ${esc(code)} على ${candidates.length} تذاكر — اختار الصح
      </div>
      <div style="max-height:50vh;overflow-y:auto;">
        ${candidates.map(c => `
          <button type="button" data-ticket-id="${c.id}" style="display:block;width:100%;text-align:right;padding:12px 16px;background:transparent;border:none;border-bottom:1px solid var(--border);color:var(--text-primary);cursor:pointer;font-size:13px;">
            <strong>#${esc(c.ticket_no)}</strong> — ${esc(c.customer_name || '')}
            <div style="font-size:11.5px;color:var(--text-muted);margin-top:2px;">${esc(c.device || '')} · ${esc(getStatusLabel(c.status))}</div>
          </button>`).join('')}
      </div>
      <div style="padding:10px 16px;text-align:left;">
        <button type="button" id="barcodeCandidatesClose" class="btn btn-secondary">إلغاء</button>
      </div>
    </div>`;

  document.body.appendChild(overlay);
  overlay.querySelectorAll('[data-ticket-id]').forEach(btn => {
    btn.addEventListener('click', () => {
      const id = parseInt(btn.getAttribute('data-ticket-id'), 10);
      overlay.remove();
      openDetailsModal(id);
    });
  });
  overlay.querySelector('#barcodeCandidatesClose').addEventListener('click', () => overlay.remove());
  overlay.addEventListener('click', (e) => { if (e.target === overlay) overlay.remove(); });
}

// ═══════════════════════════════════════════════════════════════
// 📷 BARCODE SCANNER SUPPORT
// ═══════════════════════════════════════════════════════════════
// ═══════════════════════════════════════════════════════════════
// السكانر بيتعرف بالسرعة مش بمكان الفوكس.
// المشكلة القديمة: الهاندلر كان بيقف لو الفوكس في أي input — وصفحة
// الصيانة كيبورد-أولًا فخانة البحث ماسكة الفوكس دايمًا، يعني كل مسح
// كان بيروح للبحث (اللي بيقارن نص فيه شرطات) بدل البحث بالباركود.
// دلوقتي: أي دفعة حروف بفواصل زمنية بشرية-مستحيلة (<40ms) = سكانر،
// حتى لو الفوكس في خانة إدخال، وبنرجّع محتوى الخانة زي ما كان.
// وكمان بنقبل حروف وأرقام مش أرقام بس (باركودات RP القديمة).
// ═══════════════════════════════════════════════════════════════
let repairBarcodeBuffer = '';
let repairBarcodeTimeout = null;
let repairScanLastKeyAt = 0;
let repairScanFastCount = 0;

const SCAN_MAX_GAP_MS = 40;   // أقصى فاصل بين حرفين عشان يتعتبر سكانر
const SCAN_MIN_LENGTH = 4;    // أقصر كود مقبول

function isScannerTarget(el) {
  if (!el) return false;
  const tag = el.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || el.isContentEditable;
}

// موديل مفتوح فيه إدخال (استلام/دفعة/…): مابنخطفش الكتابة منه.
// مودال التفاصيل مستثنى — المسح جواه معناه «افتح التذكرة التانية».
function isBlockingModalOpen() {
  const details = document.getElementById('detailsModal');
  // ⚠️ مودالات الصفحة دي كلاسها .repairs-modal.active مش .modal —
  //    الحارس القديم كان بيدوّر على style inline بس فماكانش بيمسك ولا واحد
  const openSelectors = [
    '.repairs-modal.active', '.modal.active', '.modal.show',
    '.modal[style*="display: flex"]', '.modal[style*="display:flex"]',
    '.sd-overlay.show', '.day-closing-modal-overlay.show',
    '#barcodeCandidatesOverlay', '#barcodePreviewModal'
  ];
  const open = document.querySelectorAll(openSelectors.join(','));
  for (const el of open) {
    if (details && el === details) continue;
    return true;
  }
  return false;
}

function resetRepairScanState() {
  repairBarcodeBuffer = '';
  repairScanFastCount = 0;
  clearTimeout(repairBarcodeTimeout);
}

// إعداد السكانر للبحث السريع عن التذاكر
function setupRepairBarcodeScanner() {
  document.addEventListener('keydown', (e) => {
    if (e.ctrlKey || e.altKey || e.metaKey) return;
    if (isBlockingModalOpen()) { resetRepairScanState(); return; }

    const now = Date.now();
    const gap = now - repairScanLastKeyAt;
    repairScanLastKeyAt = now;

    if (e.key === 'Enter') {
      clearTimeout(repairBarcodeTimeout);
      const code = repairBarcodeBuffer;
      const wasScan = repairScanFastCount >= SCAN_MIN_LENGTH - 1 &&
                      code.length >= SCAN_MIN_LENGTH &&
                      gap <= 200 &&
                      /^[A-Za-z0-9\-_]+$/.test(code);
      resetRepairScanState();
      if (wasScan) {
        // الكود اتكتب في خانة الإدخال (لو الفوكس كان فيها) — بنشيله
        e.preventDefault();
        e.stopPropagation();
        clearScannedTextFrom(document.activeElement, code);
        processRepairBarcode(code);
      }
      return;
    }

    // حروف الباركود بس (السكانر مابيبعتش رموز غريبة)
    if (e.key.length !== 1 || !/[A-Za-z0-9\-_]/.test(e.key)) {
      resetRepairScanState();
      return;
    }

    // فاصل بشري = بداية buffer جديد
    if (gap > SCAN_MAX_GAP_MS) {
      repairBarcodeBuffer = e.key;
      repairScanFastCount = 0;
    } else {
      repairBarcodeBuffer += e.key;
      repairScanFastCount++;
    }

    // سكانرات من غير Enter: بننتظر شوية بعد آخر حرف
    clearTimeout(repairBarcodeTimeout);
    repairBarcodeTimeout = setTimeout(() => {
      const code = repairBarcodeBuffer;
      const wasScan = repairScanFastCount >= SCAN_MIN_LENGTH - 1 && code.length >= 6;
      resetRepairScanState();
      if (wasScan && !isScannerTarget(document.activeElement)) {
        processRepairBarcode(code);
      }
    }, 180);
  }, true);

  Logger.log('✅ Repair barcode scanner initialized (speed-based)');
}

// شيل نص الباركود اللي السكانر كتبه في الخانة قبل ما نلتقطه
function clearScannedTextFrom(el, code) {
  if (!isScannerTarget(el) || !code) return;
  const val = el.value != null ? String(el.value) : '';
  if (val.endsWith(code)) {
    el.value = val.slice(0, -code.length);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  }
}

async function processRepairBarcode(code) {
  Logger.log('📷 Repair barcode scanned:', code);

  // تشغيل صوت المسح
  if (typeof SoundFX !== 'undefined' && SoundFX.play) {
    SoundFX.play('scan');
  }

  const cleanCode = String(code).trim();

  // فتح التذكرة بالباركود
  await openTicketByBarcodeScan(cleanCode);
}

// ═══════════════════════════════════════════════════════════════
// 🚀 INITIALIZATION
// ═══════════════════════════════════════════════════════════════
(async function init() {
  Logger.log('🔧 Initializing Repairs page...');

  // Update time immediately and every second
  updateHeaderTime();
  setInterval(updateHeaderTime, 1000);

  // Update user display
  updateUserDisplay();

  // Initialize event handlers
  initEventHandlers();

  // Initialize quick search
  initRepairsQuickSearch();

  // Initialize keyboard shortcuts
  initRepairsKeyboardShortcuts();

  // Initialize shortcuts modal
  initShortcutsModal();

  // Load saved view mode preference
  const savedViewMode = localStorage.getItem('repairs_view_mode') || 'table';
  currentViewMode = savedViewMode;

  // Load tickets from API
  await loadTickets();

  // Apply saved view mode after loading
  switchRepairsView(savedViewMode);

  // Initialize barcode scanner for quick search
  setupRepairBarcodeScanner();

  // ═══════════════════════════════════════════════════════════════
  // 🔄 AUTO-REFRESH — reload tickets periodically for multi-device sync
  // Directly reloads tickets every 15 seconds (like POS search pattern)
  // ═══════════════════════════════════════════════════════════════
  let _lastTicketCount = tickets.length;
  let _lastTicketIds = tickets.map(t => t.id).join(',');
  let _lastChangeStamp = null;  // بصمة آخر حالة معروفة لبيانات الصيانة (من السيرفر)
  let _stampSupported = true;   // سيرفر قديم (وضع الشبكة) مش بيعرف changestamp → نبطّل الفحص بدل سحب مزدوج
  const REFRESH_INTERVAL = 30_000; // 30s (كان 15) — التحديث بيجيب كل التذاكر + يعيد الرسم، تقيل على الـmain process المتزامن

  async function autoRefreshTickets() {
    // Skip if modal is open, already loading, page hidden, or user is typing
    if (isLoading) return;
    // 🖐️ سحب شغّال: إعادة الرسم دلوقتي هتفصل الكارت المسحوب عن الشجرة
    //    والإفلات هيقع على عنصر ميت
    if (_boardDragActive) return;
    if (document.hidden) return; // ⚡ مايحدّثش والصفحة مش ظاهرة (يمنع تجميد دوري بلا داعي)
    // ⚡ document.hidden مبيرصدش إخفاء الـ iframe نفسه (keepAlive في الخلفية) —
    // الفلاج ده جاي من رسايل الـ page-loader (elos:page-hide/reshow عبر shared.js)
    if (window.ELOS_PAGE_VISIBLE === false) return;
    const ae = document.activeElement;
    if (ae && (ae.tagName === 'INPUT' || ae.tagName === 'TEXTAREA' || ae.tagName === 'SELECT')) return; // مايقاطعش الكتابة
    if (document.querySelector('.repairs-modal.active, .day-closing-modal-overlay.show, .print-prompt-modal-overlay.show')) return;

    try {
      // ⚡ فحص بصمة التغيير الأول (استعلام خفيف جداً) — لو مفيش أي تغيير في
      // التذاكر/الدفعات/القطع مانسحبش كل التذاكر ونعيد الرسم بلا داعي
      if (_stampSupported) {
        try {
          const stampRes = await apiRequest(`elos-db://repairs?action=changestamp&_t=${Date.now()}`);
          const raw = stampRes && !Array.isArray(stampRes) && stampRes.stamp;
          if (raw) {
            // بنضيف تاريخ اليوم المحلي: إحصائيات "اليوم" (تحصيلات/إيرادات) لازم
            // تتحدث بعد منتصف الليل حتى لو بيانات التذاكر نفسها ماتغيرتش
            const stamp = raw + '|' + new Date().toDateString();
            if (stamp === _lastChangeStamp) return; // مفيش جديد
            _lastChangeStamp = stamp;
          } else {
            // السيرفر رجّع القايمة الكاملة بدل البصمة (نسخة قديمة في وضع الشبكة) —
            // نبطّل الفحص نهائياً وإلا كل دورة هتسحب البيانات مرتين
            _stampSupported = false;
            Logger.warn('[Repairs] changestamp غير مدعوم من السيرفر — رجوع للتحديث الكامل');
          }
        } catch (e) { /* لو فحص البصمة فشل نكمّل بالتحديث الكامل زي الأول */ }
      }

      await loadTickets();
      // Check if data actually changed
      const newIds = tickets.map(t => t.id).join(',');
      if (newIds !== _lastTicketIds) {
        Logger.log(`🔄 Repairs refreshed: ${_lastTicketCount} → ${tickets.length} tickets`);
        _lastTicketIds = newIds;
        _lastTicketCount = tickets.length;
      }
    } catch (e) {
      // Silent fail — auto-refresh should never disrupt the user
    }
  }

  setInterval(autoRefreshTickets, REFRESH_INTERVAL);

  // Also refresh when user returns to this page (keepAlive iframe)
  window.addEventListener('focus', () => {
    setTimeout(autoRefreshTickets, 500);
  });

  Logger.log('✅ Repairs page ready!');
})();

// ═══════════════════════════════════════════════════════════════
// 🛡️ فحص الضمان وقت الاستلام — الجهاز (IMEI) أو العميل (الرقم) ليه
//    تذكرة متسلّمة وضمانها لسه ساري → بنعرضها ونسمح بـ«استلام في الضمان»
// ═══════════════════════════════════════════════════════════════
let intakeWarrantyMatches = [];
let _intakeWarrantyTimer = null;
let _intakeWarrantySeq = 0;

function resetIntakeWarranty() {
  intakeWarrantyMatches = [];
  _intakeWarrantySeq++;
  const h = document.getElementById('intakeWarrantyParentId');
  if (h) h.value = '';
  renderIntakeWarrantyBanner();
}

function scheduleIntakeWarrantyCheck() {
  clearTimeout(_intakeWarrantyTimer);
  _intakeWarrantyTimer = setTimeout(runIntakeWarrantyCheck, 450);
}

async function runIntakeWarrantyCheck() {
  const imei = (document.getElementById('imeiOrSerial')?.value || '').trim();
  const phone = (document.getElementById('customerPhone')?.value || '').trim();
  const seq = ++_intakeWarrantySeq;
  let rows = [];
  if (imei.length >= 4 || phone.replace(/\D/g, '').length >= 7) {
    try {
      rows = await apiRequest(`elos-db://repairs-warranty-check?imei=${encodeURIComponent(imei)}&phone=${encodeURIComponent(phone)}`);
    } catch (_) { rows = []; }
  }
  if (seq !== _intakeWarrantySeq) return;   // اتكتب حاجة أحدث
  intakeWarrantyMatches = Array.isArray(rows) ? rows : [];
  const h = document.getElementById('intakeWarrantyParentId');
  if (h && h.value && !intakeWarrantyMatches.some(r => String(r.id) === h.value)) h.value = '';
  renderIntakeWarrantyBanner();
}

function renderIntakeWarrantyBanner() {
  const box = document.getElementById('intakeWarrantyBanner');
  if (!box) return;
  const sel = document.getElementById('intakeWarrantyParentId')?.value || '';
  if (!intakeWarrantyMatches.length) { box.style.display = 'none'; box.innerHTML = ''; return; }
  const esc = window.escapeHtml;
  box.style.display = 'block';
  box.innerHTML = intakeWarrantyMatches.map(r => {
    const chosen = String(r.id) === sel;
    const dev = [r.device_brand, r.device_model].filter(Boolean).join(' ');
    const until = fmtWarrantyDate(_warrantyLocalDate(r.warranty_until));
    const why = r.matched_by === 'imei' ? 'نفس IMEI' : 'نفس رقم العميل';
    const bits = [dev, r.issue_description, `باقي ${r.days_left} يوم (لحد <span dir="ltr">${until}</span>)`, why]
      .filter(Boolean).map((b, i) => i === 2 ? b : esc(b));
    return `
      <div style="display:flex;align-items:center;gap:10px;padding:10px 12px;margin-bottom:6px;border-radius:10px;border:1px solid ${chosen ? '#10b981' : 'rgba(16,185,129,.35)'};background:rgba(16,185,129,${chosen ? '.15' : '.07'});">
        <span style="font-size:20px;">🛡️</span>
        <div style="flex:1;min-width:0;font-size:12.5px;line-height:1.6;">
          <div style="font-weight:800;">${chosen ? '✅ هيتسجّل استلام في الضمان' : 'الجهاز ده لسه في الضمان'} — تذكرة #${esc(r.ticket_no)}${r.customer_name ? ' · ' + esc(r.customer_name) : ''}</div>
          <div style="color:var(--text-secondary);">${bits.join(' · ')}</div>
        </div>
        <button type="button" class="btn btn-sm ${chosen ? 'btn-secondary' : 'btn-success'}" onclick="toggleIntakeWarranty(${Number(r.id)})" style="white-space:nowrap;">${chosen ? 'إلغاء' : 'استلام في الضمان'}</button>
      </div>`;
  }).join('');
}

window.toggleIntakeWarranty = function (id) {
  const h = document.getElementById('intakeWarrantyParentId');
  const r = intakeWarrantyMatches.find(x => Number(x.id) === Number(id));
  if (!h || !r) return;
  if (h.value === String(id)) {
    h.value = '';
  } else {
    h.value = String(id);
    // نملى الفاضي بس من التذكرة الأصلية — اللي الكاشير كتبه مانلمسوش
    const fill = (elId, v) => { const el = document.getElementById(elId); if (el && !el.value.trim() && v) el.value = v; };
    fill('customerName', r.customer_name);
    fill('customerPhone', r.customer_phone);
    fill('deviceName', r.device_model);
    fill('imeiOrSerial', r.imei_or_serial);
    fill('issueDescription', r.issue_description ? `ضمان — ${r.issue_description}` : 'ضمان');
  }
  renderIntakeWarrantyBanner();
};

(function bindIntakeWarrantyCheck() {
  const go = () => {
    ['imeiOrSerial', 'customerPhone'].forEach(id => {
      const el = document.getElementById(id);
      if (el && !el.dataset.warrantyBound) {
        el.dataset.warrantyBound = '1';
        el.addEventListener('input', scheduleIntakeWarrantyCheck);
        el.addEventListener('change', scheduleIntakeWarrantyCheck);
      }
    });
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', go);
  else go();
})();

