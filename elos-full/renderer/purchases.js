// ═══════════════════════════════════════════════════════════════
// 🛒 ELOS PURCHASES SYSTEM - ENHANCED v1.2 (Using Shared Utils)
// ═══════════════════════════════════════════════════════════════

// Fallbacks if utils.js not loaded yet
if (!window.Logger) window.Logger = { log: () => {}, warn: () => {}, error: console.error, debug: () => {}, info: () => {} };
if (!window.fmt) window.fmt = (n, decimals = 2) => Number(n || 0).toLocaleString('en-US', { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
if (!window.escapeHtml) window.escapeHtml = (text) => { if (text === null || text === undefined) return ''; const div = document.createElement('div'); div.textContent = String(text); return div.innerHTML; };
// رمز العملة الحالي — لقيم الـ inputs اللي مبيوصلهاش مُبدِّل العملة (currency-relabel.js)
if (!window.curSym) window.curSym = () => { try { return JSON.parse(localStorage.getItem('appSettings') || '{}').currency || 'ج.م'; } catch (e) { return 'ج.م'; } };
const fmt = window.fmt;
const curSym = window.curSym;
const escapeHtml = window.escapeHtml;

// ═════════════════════════════════════
// 🛠️ UTILITIES (Using Shared)
// ═════════════════════════════════════
const todayISO = window.SalesShared?.todayISO || (() => new Date().toISOString().slice(0, 10));
const debounce = window.SalesShared?.debounce || function(func, delay = 300) {
  let timeoutId;
  return function (...args) {
    clearTimeout(timeoutId);
    timeoutId = setTimeout(() => func.apply(this, args), delay);
  };
};

// ═══════════════════════════════════════════════════════════════
// 🔒 DOUBLE-SUBMIT PROTECTION - منع تكرار التوريد
// ═══════════════════════════════════════════════════════════════
let isQuickPurchaseSubmitting = false;
let isBulkPurchaseSubmitting = false;

// ═══════════════════════════════════════════════════════════════
// 🔔 CUSTOM CONFIRM MODAL - بديل للـ confirm العادي
// ═══════════════════════════════════════════════════════════════
function showPaymentWarning(message, inputId) {
  return new Promise((resolve) => {
    // حذف أي popup قديم وإنشاء جديد
    let oldPopup = document.getElementById('paymentWarningPopup');
    if (oldPopup) oldPopup.remove();

    // إنشاء الـ overlay
    const overlay = document.createElement('div');
    overlay.id = 'paymentWarningPopup';
    Object.assign(overlay.style, {
      position: 'fixed',
      top: '0',
      left: '0',
      width: '100vw',
      height: '100vh',
      background: 'rgba(0, 0, 0, 0.7)',
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'center',
      zIndex: '999999'
    });

    // إنشاء الـ popup box
    const box = document.createElement('div');
    Object.assign(box.style, {
      background: '#1e1e2e',
      borderRadius: '16px',
      boxShadow: '0 25px 80px rgba(0, 0, 0, 0.6)',
      width: '380px',
      maxWidth: '90vw',
      overflow: 'hidden',
      border: '1px solid rgba(255,255,255,0.1)'
    });

    // Header
    const header = document.createElement('div');
    Object.assign(header.style, {
      background: 'linear-gradient(135deg, #f59e0b, #d97706)',
      padding: '16px 20px',
      textAlign: 'center'
    });
    header.innerHTML = '<span style="color: white; font-size: 17px; font-weight: 700;">⚠️ تحذير: المبلغ المدفوع = 0</span>';

    // Body
    const body = document.createElement('div');
    Object.assign(body.style, {
      padding: '24px',
      textAlign: 'center'
    });

    // Message
    const msg = document.createElement('div');
    msg.id = 'paymentWarningMessage';
    Object.assign(msg.style, {
      fontSize: '15px',
      lineHeight: '1.9',
      color: '#e0e0e0',
      marginBottom: '24px',
      whiteSpace: 'pre-line'
    });
    msg.textContent = message;

    // Buttons container
    const btns = document.createElement('div');
    Object.assign(btns.style, {
      display: 'flex',
      gap: '12px',
      justifyContent: 'center'
    });

    // Cancel button (primary - إدخال المبلغ)
    const cancelBtn = document.createElement('button');
    cancelBtn.id = 'paymentWarningCancel';
    cancelBtn.innerHTML = '✏️ إدخال المبلغ';
    Object.assign(cancelBtn.style, {
      padding: '12px 28px',
      borderRadius: '10px',
      fontSize: '14px',
      fontWeight: '600',
      cursor: 'pointer',
      border: 'none',
      background: 'linear-gradient(135deg, #3b82f6, #2563eb)',
      color: 'white'
    });

    // Confirm button (secondary - متابعة)
    const confirmBtn = document.createElement('button');
    confirmBtn.id = 'paymentWarningConfirm';
    confirmBtn.innerHTML = 'متابعة بدون دفع';
    Object.assign(confirmBtn.style, {
      padding: '12px 28px',
      borderRadius: '10px',
      fontSize: '14px',
      fontWeight: '600',
      cursor: 'pointer',
      border: 'none',
      background: '#3d3d54',
      color: '#aaa'
    });

    // تجميع العناصر
    btns.appendChild(cancelBtn);
    btns.appendChild(confirmBtn);
    body.appendChild(msg);
    body.appendChild(btns);
    box.appendChild(header);
    box.appendChild(body);
    overlay.appendChild(box);
    document.body.appendChild(overlay);

    // Event handlers
    const cleanup = () => {
      overlay.remove();
    };

    confirmBtn.onclick = () => {
      cleanup();
      resolve(true); // المستخدم وافق على المتابعة بدون دفع
    };

    cancelBtn.onclick = () => {
      cleanup();
      // Focus على الـ input بعد إغلاق الـ popup
      setTimeout(() => {
        const paymentInput = document.getElementById(inputId);
        if (paymentInput) {
          paymentInput.scrollIntoView({ behavior: 'smooth', block: 'center' });
          paymentInput.focus();
          paymentInput.select();
        }
      }, 100);
      resolve(false); // المستخدم اختار الرجوع
    };
  });
}

// ═════════════════════════════════════════════════════════════
// 🔔 إشعار الصفحات الحيّة بعد أي عملية كاتبة
// ─────────────────────────────────────────────────────────────
// إشعار المخزون كان موجود من إصلاح 12 أغسطس، بس إشعار المحافظ كان ناقص:
// كل فلو هنا بيحرّك فلوس (دفع مورد، مرتجع، حذف توريد بيعكس حركات الخزينة)
// والخزينة كانت بتفضل عارضة أرصدة قديمة لحد ما تتقفل وتتفتح تاني.
// نفس الهيلبر بالظبط في accessory-purchases.js و repair-parts-purchases.js.
//
// wallets=false للعمليات اللي بتلمس المخزون بس.
function syncAfterWrite(reason, opts) {
  try { window.notifyStockChanged?.(reason); } catch (e) { /* الإشعار مش سبب لكسر العملية */ }
  if (!opts || opts.wallets !== false) {
    try { window.notifyWalletsChanged?.(); } catch (e) {}
  }
}

/**
 * 🏪 مخزن الصفحة الافتراضي في مودالات التوريد الثلاثة.
 *
 * 🐞 كانت التلاتة بتقرا localStorage['currentWarehouseId'] — وده المفتاح
 * **العالمي** اللي صفحة المخزون/المخازن بتكتبه لنفسها. يعني آخر مخزن فتحته
 * في صفحة المخازن كان بيبقى وجهة التوريد الصامتة هنا، والمستخدم يورّد
 * أجهزة لمخزن هو مش واقف عليه أصلاً من غير ما ياخد باله.
 *
 * القاعدة (نفس اللي اتحسمت في المخازن): الأداة المشتركة تاخد سياق الصفحة
 * صراحة — والمفتاح بتاع الصفحة دي هو currentPurchasesWarehouseId اللي
 * WarehouseHandler بيديره تحت اسم النوع 'purchases'.
 *
 * لو مفيش مخزن للصفحة، بنسيب اختيار populateWarehouseSelect الافتراضي
 * (المخزن الرئيسي) زي ما هو.
 */
function applyPageWarehouseDefault(selectId) {
  const pageWarehouseId = window.WarehouseHandler?.getCurrentWarehouseId('purchases');
  if (!pageWarehouseId) return;

  const select = document.getElementById(selectId);
  // نطبّقه بس لو موجود فعلاً ضمن مخازن الأجهزة المعروضة في القائمة
  if (select && Array.from(select.options).some(o => o.value === String(pageWarehouseId))) {
    select.value = String(pageWarehouseId);
  }
}

// 📍 مكان الأجهزة في المحل (اختياري) — بيتفضّى مع كل فتحة وبتتحدّث الاقتراحات حسب المخزن المختار
function initPurchaseLocation(prefix) {
  const input = document.getElementById(prefix + 'Location');
  if (input) input.value = '';
  const whSel = document.getElementById(prefix + 'WarehouseId');
  const refill = () => window.ElosItemLocation?.fill(prefix + 'LocationList', 'devices', whSel?.value || undefined);
  refill();
  if (whSel && !whSel.dataset.locBound) {
    whSel.dataset.locBound = '1';
    whSel.addEventListener('change', refill);
  }
}

let bulkDevices = [];
let deviceCounter = 0;
let allSuppliers = []; // قائمة الموردين

// ═══════════════════════════════════════════════════════════════
// 📄 PAGINATION & FILTER SYSTEM
// ═══════════════════════════════════════════════════════════════
let allPurchases = [];
let allInventory = [];
const ITEMS_PER_PAGE = 25;

let currentPageNum = {
  all: 1,
  quick: 1,
  bulk: 1
};

let filteredData = {
  all: [],
  quick: [],
  bulk: []
};

let filters = {
  dateFrom: '',
  dateTo: '',
  sourceType: '',
  searchTerm: ''
};

// ملحوظة: currentPage/itemsPerPage/totalPages اتشالوا مع نظام الـpagination
// القديم — كانوا بيتقروا من جواه بس. العدّادات الحيّة هي currentPageNum.

// ═══════════════════════════════════════════════════════════════
// 🌐 GLOBAL FUNCTIONS (للاستخدام من HTML)
// ═══════════════════════════════════════════════════════════════
// الأربعة اللي كانوا هنا مكررين (closeQuickPurchaseModal،
// closeBulkPurchaseModal، openBulkPurchaseFastModal،
// closeBulkPurchaseFastModal) اتشالوا — كل واحد فيهم بيصدّر نفسه جنب
// تعريفه تحت، وده النمط الغالب في الملف.
window.openPurchaseModal = openPurchaseModal;
window.closePurchaseModal = closePurchaseModal;
window.openQuickPurchaseModal = openQuickPurchaseModal;
window.openBulkPurchaseModal = openBulkPurchaseModal;
window.switchTab = switchTab;
window.loadPurchases = loadPurchases;
window.applyFilters = applyFilters;
window.clearFilters = clearFilters;
window.showPurchaseDetails = showPurchaseDetails;
// initHeaderClock اتشالت (Phase 4): الساعة كانت في الهيدر اللي spa-mode.js
// بيخفيه — setInterval كل ثانية بيكتب في عنصر مش بيظهر.

// ═══════════════════════════════════════════════════════════════
// 📊 HEADER STATS
// ═══════════════════════════════════════════════════════════════
// آخر أرقام محسوبة — «الرقم جه منين» بيقرا منها بدل ما يعيد الحساب
let kpiSnapshot = null;

/**
 * شرايح المؤشرات.
 * الهيدر المخفي اتشال (Phase 4)، فالأرقام كانت بتتكتب مرتين: مرة في كروت
 * `.stats-grid` ومرة في كروت الهيدر اللي `spa-mode.js` بيخفيه — يعني نص
 * الكتابة كان بيروح لعناصر مش بتظهر أصلاً.
 *
 * ⚠️ الأرقام دي **على كل التوريدات** مش على المفلتر — عشان تفضل ثابتة زي ما
 * كانت (لو اتغيّرت للمفلتر يبقى تغيير في معنى الرقم، ومكانه Phase 5 مع
 * endpoint التلخيص).
 */
/**
 * الشرايح من **السيرفر** (Phase 5) — بنفس شظايا db/stats.js اللي الرئيسية
 * والتقارير بيستخدموها.
 * 🐞 وكانت بتجيب **كل** التوريدات من غير أي فلتر، فالشرايح ماكانتش بتتأثر
 *    بفلاتر الصفحة خالص: تفلتر بمورد والأرقام فوق تفضل بتاعة الكل.
 */
function purchasesQueryParams() {
  const p = new URLSearchParams();
  const from = document.getElementById('filterDateFrom')?.value;
  const to = document.getElementById('filterDateTo')?.value;
  if (from) p.set('from', from);
  if (to) p.set('to', to);
  const src = document.getElementById('filterSourceType')?.value;
  if (src) p.set('src', src);
  const sup = document.getElementById('filterSupplier')?.value;
  if (sup) p.set('supplier_id', sup);
  const term = (document.getElementById('searchPurchases')?.value || '').trim();
  if (term) p.set('search', term);
  return p;
}

async function updateHeaderStats() {
  try {
    const p = purchasesQueryParams();
    p.set('stats', 'true');
    const res = await fetch('elos-db://purchases?' + p.toString());
    if (!res.ok) throw new Error(await res.text());
    kpiSnapshot = await res.json();

    const k = kpiSnapshot;
    const money = (n) => window.fmtMoney(Number(n) || 0, { abbrev: false, currency: false });
    const set = (id, v) => { const el = document.getElementById(id); if (el) el.textContent = v; };
    set('totalPurchases', Number(k.count || 0).toLocaleString('en-US'));
    set('purchasedDevices', Math.round(Number(k.qty) || 0).toLocaleString('en-US'));
    set('totalCost', money(k.revenue));
    set('devicesInStock', Number(k.devices_in_stock || 0).toLocaleString('en-US'));
    set('monthCost', money(k.month_revenue));
  } catch (error) {
    Logger.error('Failed to update stats:', error);
  }
}

// ── «الرقم جه منين» ──────────────────────────────────────────
window.closeKpiBreakdown = function () {
  document.getElementById('kpiBreakdownModal')?.classList.remove('active', 'show');
};

window.showKpiBreakdown = function (kind) {
  if (!kpiSnapshot) return;
  const k = kpiSnapshot;

  const titleEl = document.getElementById('kpiBreakdownTitle');
  const bodyEl = document.getElementById('kpiBreakdownBody');
  if (!titleEl || !bodyEl) return;

  const money = (n) => window.fmtMoney(Number(n) || 0, { abbrev: false, currency: false });
  const num = (n) => Number(n || 0).toLocaleString('en-US');

  // التفكيك **بالمورد** — جاي من السيرفر (by_supplier) بنفس دلالة الشريحة
  const bySupplier = {};
  (k.by_supplier || []).forEach(v => {
    bySupplier[v.name] = { count: v.count, cost: v.revenue, devices: Math.round(Number(v.qty) || 0) };
  });

  const specs = {
    count:   { title: 'عدد التوريدات', col: 'توريدات', get: v => v.count,   fmt: num,   sum: k.count },
    devices: { title: 'الأجهزة الموردة', col: 'أجهزة',  get: v => v.devices, fmt: num,   sum: Math.round(Number(k.qty) || 0) },
    cost:    { title: 'إجمالي التكلفة',  col: 'التكلفة', get: v => v.cost,    fmt: money, sum: k.revenue },
    // ⚠️ شريحة الشهر بتفكّك بالمورد على **الفترة المفلترة**، والمجموع
    //    بتاعها من رقم الشهر server-side — فالتفكيك إرشادي هنا
    month:   { title: 'مشتريات هذا الشهر', col: 'التكلفة', get: v => v.cost,  fmt: money, sum: k.month_revenue }
  };
  const spec = specs[kind];
  if (!spec) return;

  titleEl.textContent = spec.title + ' — الرقم جه منين';

  const list = Object.entries(bySupplier)
    .map(([name, v]) => ({ name, val: spec.get(v) }))
    .filter(r => r.val !== 0)
    .sort((a, b) => b.val - a.val)
    .slice(0, 12);

  const parts = [];
  if (!list.length) {
    parts.push('<div class="led-bd-note">مفيش توريدات في المدى ده.</div>');
  } else {
    parts.push('<table class="led-bd"><thead><tr><th>المورد</th><th>' + spec.col + '</th></tr></thead><tbody>');
    list.forEach(r => parts.push('<tr><td>' + escapeHtml(r.name) + '</td><td>' + spec.fmt(r.val) + '</td></tr>'));
    parts.push('</tbody><tfoot><tr><td>الإجمالي</td><td>' + spec.fmt(spec.sum) + '</td></tr></tfoot></table>');
  }
  parts.push('<div class="led-bd-note">الأرقام دي بتتبع الفلاتر المطبّقة فوق (الفترة والمورد والمصدر والبحث).</div>');

  bodyEl.innerHTML = parts.join('');
  document.getElementById('kpiBreakdownModal')?.classList.add('active');
};

// ═══════════════════════════════════════════════════════════════
// 📋 LOAD PURCHASES
// ═══════════════════════════════════════════════════════════════
async function loadPurchases() {
  try {
    const purchases = await fetch('elos-db://purchases').then(r => r.json());
    
    // فلترة بالـ warehouse_id (using unified handler)
    let filteredPurchases = purchases;
    
    if (window.WarehouseHandler) {
      const warehouseId = window.WarehouseHandler.getCurrentWarehouseId('purchases');
      if (warehouseId) {
        Logger.log('[PURCHASES] Filtering by warehouse ID:', warehouseId);
        filteredPurchases = window.WarehouseHandler.filterByWarehouse(
          purchases, 
          warehouseId, 
          'device_warehouse_id'
        );
      }
    } else {
      // Fallback
      const warehouseId = localStorage.getItem('currentPurchasesWarehouseId');
      if (warehouseId) {
        Logger.log('[PURCHASES] Filtering by warehouse ID:', warehouseId);
        filteredPurchases = purchases.filter(p => {
          if (p.device_warehouse_id) {
            return p.device_warehouse_id == warehouseId;
          }
          return true;
        });
      }
    }
    
    // حفظ البيانات الكاملة
    allPurchases = filteredPurchases;
    
    // Initialize filtered data
    filteredData.all = [...allPurchases];
    filteredData.quick = allPurchases.filter(p => p.purchase_type === 'quick' || !p.purchase_type);
    filteredData.bulk = allPurchases.filter(p => p.purchase_type === 'bulk');
    
    // Apply filters and render
    initFilters();
    applyFilters();
    
    await updateHeaderStats();
  } catch (error) {
    // Use shared error handler if available
    if (window.SalesErrorHandler) {
      window.SalesErrorHandler.showError(error, {
        NETWORK_ERROR: 'فشل الاتصال بالخادم. يرجى التحقق من الاتصال.',
        SERVER_ERROR: 'حدث خطأ في الخادم. يرجى المحاولة مرة أخرى.'
      }, {
        duration: window.SalesConstants?.NOTIFICATIONS.ERROR_DURATION || 5000
      });
    } else {
      Logger.error('Load purchases error:', error);
      showToast('فشل تحميل المشتريات: ' + error.message, 'error');
    }
  }
}

// 📄 نظام الـpagination القديم اتشال (Phase 1): renderCurrentPage +
//    updatePaginationControls + createPageButton + goToPage +
//    setupScrollPagination كانوا جزيرة مقفولة بينادوا بعض وبس — ومحدش
//    برّاهم بينادي أي واحد فيهم. وكانوا بيدوروا على #purchasesBody اللي
//    موجود في purchases-general.html مش هنا (renderCurrentPage كانت هترمي
//    على null). النظام الحي هو renderPaginationNew/goToPageNew.

// ═══════════════════════════════════════════════════════════════
// 🪟 MODAL MANAGEMENT
// ═══════════════════════════════════════════════════════════════
function openPurchaseModal() {
  const modal = document.getElementById('purchaseModal');
  if (modal) {
    modal.classList.add('show');
  } else {
    // Open Quick Purchase Modal
    openQuickPurchaseModal();
  }
}

// ═══════════════════════════════════════════════════════════════
// 🧠 ذاكرة خانات التوريد
// ───────────────────────────────────────────────────────────────
// المورّد بيعيد نفس الاختيارات كل فاتورة: نفس الشركة، نفس المساحة،
// نفس الحالة… والموديلات بتيجي من نفس المجموعة اللي بيشتغل عليها.
//
// ⚠️ الخانات المالية (تكلفة/بيع/جملة/ضريبة/رسوم/مدفوع) و IMEI واختيار
//    المورد **مقصود** إنهم برّه الذاكرة: رقم فلوس أو مورد بيرجع لوحده
//    في فاتورة جديدة بيعدّي من غير ما حد ياخد باله ويطلع قيد غلط.
// ═══════════════════════════════════════════════════════════════
const FM_KEY = {
  type:      'purchase.device.type',
  model:     'purchase.device.model',
  storage:   'purchase.device.storage',
  ram:       'purchase.device.ram',
  color:     'purchase.device.color',
  condition: 'purchase.device.condition',
  box:       'purchase.device.box'
};

// آخر مواصفات اتسجّلت — عشان «إضافة جهاز» في الفاتورة تبدأ منها
function fmLastSpecs() {
  const FM = window.ElosFieldMemory;
  if (!FM) return {};
  return {
    type: FM.last(FM_KEY.type),
    storage: FM.last(FM_KEY.storage),
    ram: FM.last(FM_KEY.ram),
    condition: FM.last(FM_KEY.condition),
    box: FM.last(FM_KEY.box)
  };
}

// 📊 خيار الباركود في مودال الشراء السريع — نفس سلوك صفحة المخازن
window.toggleQuickBarcodeField = function () {
  const manual = document.querySelector('input[name="quickBarcodeType"]:checked')?.value === 'manual';
  const field = document.getElementById('quickBarcodeManualField');
  if (field) field.style.display = manual ? 'block' : 'none';
  if (manual) setTimeout(() => document.getElementById('quickBarcode')?.focus(), 50);
};

/** الباركود المكتوب لو الوضع «يدوي» — وإلا null (السيرفر بيولّد) */
function quickManualBarcode() {
  const manual = document.querySelector('input[name="quickBarcodeType"]:checked')?.value === 'manual';
  if (!manual) return null;
  return document.getElementById('quickBarcode')?.value?.trim() || null;
}

function applyQuickFieldMemory() {
  const FM = window.ElosFieldMemory;
  if (!FM) return;
  const el = (id) => document.getElementById(id);

  // fire: اختيار الشركة بيقرر إظهار الرام/البطارية وخانة «اسم الشركة»
  FM.sticky(el('quickDeviceType'), FM_KEY.type, { fire: true });
  FM.sticky(el('quickDeviceStorage'), FM_KEY.storage);
  FM.sticky(el('quickDeviceRam'), FM_KEY.ram);
  FM.sticky(el('quickDeviceCondition'), FM_KEY.condition);
  FM.sticky(el('quickBox'), FM_KEY.box);

  FM.suggest(el('quickDeviceModel'), FM_KEY.model);
  FM.suggest(el('quickDeviceColor'), FM_KEY.color);
}

// 🧠 ذاكرة خانات مودال «دفعة واحدة»
// ───────────────────────────────────────────────────────────────
// المودال ده كان **الوحيد** بلا ذاكرة: مودال الشراء السريع بيقترح
// الموديلات المكتوبة قبل كده (`applyQuickFieldMemory`)، وكروت «أجهزة
// مختلفة» ليها قوايمها (`ensureBulkDatalists`) — بس خانة الموديل في
// الدفعة كانت بتتكتب من الأول كل مرة، والمحل بيدخّل نفس الموديلات يومياً.
//
// `suggest` بتعمل حاجتين: بتعلّق datalist بالقيم المحفوظة (بتفلتر وأنت
// بتكتب ومابتمنعش قيمة جديدة)، وبتحفظ القيمة الجديدة عند `change`.
// **نفس مفتاح** مودال الشراء السريع — فالموديل اللي اتكتب هنا يظهر هناك
// والعكس، بدل ذاكرتين منفصلتين لنفس الحاجة.
function applyBulkFieldMemory() {
  const FM = window.ElosFieldMemory;
  if (!FM) return;
  const el = (id) => document.getElementById(id);
  FM.suggest(el('bpfModel'), FM_KEY.model);
  FM.suggest(el('bpfApplyColor'), FM_KEY.color);
}

// قوايم الاقتراحات لكروت «أجهزة مختلفة» (الخانات جوّه الكروت مالهاش IDs)
function ensureBulkDatalists() {
  const FM = window.ElosFieldMemory;
  if (!FM) return;
  ['model', 'color'].forEach(k => {
    const probe = document.createElement('input');
    FM.suggest(probe, FM_KEY[k]);   // بتبني/بتحدّث الـdatalist في الصفحة
  });
}

async function openQuickPurchaseModal() {
  let modal = document.getElementById('quickPurchaseModal');
  if (!modal) {
    createQuickPurchaseModal();
    modal = document.getElementById('quickPurchaseModal');
  }
  // ✅ Force clean state then show
  modal.classList.remove('show');
  void modal.offsetHeight; // force reflow
  modal.classList.add('show');
  document.body.style.overflow = 'hidden';

  // 🏷️ فورم جديد → انسى اقتراح السعر بتاع المرة اللي فاتت
  if (window.ElosAutoPrice) ElosAutoPrice.clear(document.getElementById('quickExpectedPrice'));
  // 📎 صور بطاقة البائع — فاضية مع كل فتحة
  if (window.ElosPurchasePhotos) { ElosPurchasePhotos.clear('quick'); ElosPurchasePhotos.mount(document.getElementById('quickPhotosBox'), 'quick'); }

  // Set today's date
  const dateInput = document.getElementById('quickDeviceDate');
  if (dateInput) dateInput.value = todayISO();

  // تحميل الموردين وملء القائمة
  await loadSuppliers();
  populateSupplierDropdowns();

  // 🏷️ الشركات المخصصة تظهر كاختيار أساسي
  await loadCustomBrands();
  injectCustomBrandOptions(document.getElementById('quickDeviceType'));

  // تحميل المخازن للأجهزة — الافتراضي مخزن الأجهزة الرئيسي
  if (window.WarehouseHandler) {
    await window.WarehouseHandler.populateWarehouseSelect('quickWarehouseId', 'devices', null, 'optional');
    applyPageWarehouseDefault('quickWarehouseId');
  }
  initPurchaseLocation('quick');

  // تحميل أرصدة المحافظ
  await loadWalletBalances();
  setupWalletEvents('quick');

  // إعادة تعيين حقول المورد
  const supplierSelect = document.getElementById('quickSupplierId');
  if (supplierSelect) supplierSelect.value = '';
  const balanceInput = document.getElementById('supplierBalance');
  if (balanceInput) balanceInput.value = '';
  const nameInput = document.getElementById('quickPartyName');
  if (nameInput) { nameInput.value = ''; nameInput.readOnly = false; }
  const phoneInput = document.getElementById('quickPartyPhone');
  if (phoneInput) { phoneInput.value = ''; phoneInput.readOnly = false; }

  // Reset RAM/Battery visibility - RAM visible, Battery hidden by default
  const ramRow = document.getElementById('quickRamRow');
  const batteryRow = document.getElementById('batteryRow');
  if (ramRow) ramRow.style.display = 'block';
  if (batteryRow) batteryRow.style.display = 'none';

  // 🧠 بعد ما القوايم اتملت من السيرفر — يرجّع آخر اختيارات ويحدّث الاقتراحات
  applyQuickFieldMemory();
  // 🔁 دورات الشحن: مالهاش ذاكرة (كل جهاز رقمه)، والحالة ممكن ترجع من الذاكرة —
  //    نفضّيها ونظبط الخانة على الشركة/الحالة الحالية
  const quickCyclesInput = document.getElementById('quickCycles');
  if (quickCyclesInput) quickCyclesInput.value = '';
  syncCyclesField('quickDeviceType', 'quickDeviceCondition', 'quickCyclesField', 'quickCycles');
}

function closeQuickPurchaseModal() {
  const modal = document.getElementById('quickPurchaseModal');
  if (modal) {
    modal.classList.remove('show');
    document.body.style.overflow = '';
    
    // Reset form
    const form = document.getElementById('quickDeviceForm');
    if (form) form.reset();
    
    // Reset summary
    updateQuickSummary();
  }
}
window.closeQuickPurchaseModal = closeQuickPurchaseModal;

// opts.forEdit: editBulkInvoice بيفتح نفس المودال للتعديل — مالوش مسودة
async function openBulkPurchaseModal(opts) {
  const forEdit = !!(opts && opts.forEdit === true);
  let modal = document.getElementById('bulkPurchaseModal');
  if (!modal) {
    createBulkPurchaseModal();
    modal = document.getElementById('bulkPurchaseModal');
  }
  // ✅ Force clean state then show
  modal.classList.remove('show');
  void modal.offsetHeight;
  modal.classList.add('show');
  document.body.style.overflow = 'hidden';

  // Set today's date
  const dateInput = document.getElementById('bulkDate');
  if (dateInput) dateInput.value = todayISO();

  // 📎 صور بطاقة البائع — للتوريد الجديد بس (تعديل الفاتورة له شاشة تفاصيل)
  if (window.ElosPurchasePhotos) {
    ElosPurchasePhotos.clear('bulk');
    const _pb = document.getElementById('bulkPhotosBox');
    if (_pb) { ElosPurchasePhotos.mount(_pb, 'bulk'); _pb.style.display = forEdit ? 'none' : ''; }
  }

  // Reset devices
  bulkDevices = [];
  deviceCounter = 0;
  ensureBulkDatalists();   // 🧠 قوايم الاقتراحات لازم تبقى موجودة قبل رسم الكروت
  applyBulkFieldMemory();  // 🧠 وذاكرة خانات الدفعة نفسها (الموديل واللون)
  renderBulkDevicesList();

  // إعادة ضبط وضع التعديل والعنوان (مودال جديد افتراضياً)
  window.__editingBulkInvoice = null;
  const bulkTitleEl = document.querySelector('#bulkPurchaseModal .modal-title');
  if (bulkTitleEl) bulkTitleEl.textContent = '📋 أجهزة مختلفة';

  // تحميل الموردين
  await loadSuppliers();
  populateSupplierDropdowns();

  // 🏷️ الشركات المخصصة تظهر كاختيار أساسي في كروت الأجهزة
  await loadCustomBrands();

  // تحميل المخازن للأجهزة — الافتراضي مخزن الأجهزة الرئيسي
  if (window.WarehouseHandler) {
    await window.WarehouseHandler.populateWarehouseSelect('bulkWarehouseId', 'devices', null, 'optional');
    applyPageWarehouseDefault('bulkWarehouseId');
  }
  initPurchaseLocation('bulk');

  // تحميل أرصدة المحافظ
  await loadWalletBalances();
  await loadPaymentWallets(); // ✅ تحميل المحافظ الفعلية
  setupWalletEvents('bulk');

  // إعادة تعيين حقول المورد
  const supplierSelect = document.getElementById('bulkSupplierId');
  if (supplierSelect) supplierSelect.value = '';
  const balanceInput = document.getElementById('bulkSupplierBalance');
  if (balanceInput) balanceInput.value = '';
  const nameInput = document.getElementById('bulkSupplierName');
  if (nameInput) { nameInput.value = ''; nameInput.readOnly = false; }
  const phoneInput = document.getElementById('bulkSupplierPhone');
  if (phoneInput) { phoneInput.value = ''; phoneInput.readOnly = false; }
  const paidInput = document.getElementById('bulkPaidNow');
  if (paidInput) paidInput.value = '';

  // 📝 المسودة (js/form-draft.js) — بعد كل التحميل والتصفير فوق وإلا بيمسحوها
  if (window.ElosDraft) {
    ElosDraft.bind(modal, BULK_DRAFT, bulkDraftSnapshot, 800);
    const draft = !forEdit && ElosDraft.load(BULK_DRAFT);
    if (draft && await ElosDraft.ask(BULK_DRAFT, draft, 'فاتورة أجهزة')) await restoreBulkDraft(draft.data);
  }
}

// ═══════════════════════════════════════════════════════════════════
// 📝 مسودات مودالات التوريد — الفاتورة في النص مابتضيعش لو الصفحة/البرنامج
//    اتقفل. فاتورة جديدة بس؛ بتتمسح لما الحفظ ينجح أو «ابدأ جديدة».
// ═══════════════════════════════════════════════════════════════════
const BULK_DRAFT = 'purchases-bulk';
const BPF_DRAFT = 'purchases-bulk-fast';
const BULK_DRAFT_FIELDS = ['bulkWarehouseId', 'bulkSupplierId', 'bulkSupplierName', 'bulkSupplierPhone', 'bulkRegisterSupplier',
  'bulkDate', 'bulkDeviceAdditionalFees', 'bulkPaymentMethod', 'bulkWalletType', 'bulkWalletSelect', 'bulkPaidNow'];
const BPF_MODEL_FIELDS = ['bpfCustomType', 'bpfModel', 'bpfStorage', 'bpfRam', 'bpfBattery', 'bpfCycles', 'bpfCondition', 'bpfBox',
  'bpfCost', 'bpfPrice', 'bpfWholesale', 'bpfQtyNoImei', 'bpfWarehouseId', 'bpfApplyColor'];
const BPF_DRAFT_FIELDS = ['bpfType', ...BPF_MODEL_FIELDS, 'bpfSupplierId', 'bpfSupplierName', 'bpfSupplierPhone', 'bpfDate',
  'bpfRegisterSupplier', 'bpfAdditionalFees', 'bpfPaymentMethod', 'bpfWalletType', 'bpfWalletSelect', 'bpfPaidNow'];
const modalShown = (id) => !!document.getElementById(id)?.classList.contains('show');

function bulkDraftSnapshot() {
  // مودال مقفول (الحفظ نجح ← اتمسحت) أو تعديل فاتورة قديمة → مفيش مسودة
  if (window.__editingBulkInvoice || !modalShown('bulkPurchaseModal')) return null;
  const header = ElosDraft.readFields(BULK_DRAFT_FIELDS, ['bulkDeviceFeesMode']);
  const devices = bulkDevices.filter(d => d && (d.model || d.imei1 || d.imei2 || Number(d.cost) > 0));
  if (!devices.length && !header.bulkSupplierId && !header.bulkSupplierName) return null;
  return { header, devices: JSON.parse(JSON.stringify(bulkDevices)) };
}

async function restoreBulkDraft(d) {
  const h = (d && d.header) || {};
  bulkDevices = Array.isArray(d.devices) ? d.devices : [];
  deviceCounter = bulkDevices.reduce((m, x) => Math.max(m, Number(x && x.id) || 0), 0);
  renderBulkDevicesList();
  ElosDraft.writeFields(h, ['bulkWarehouseId', 'bulkDate', 'bulkDeviceAdditionalFees', 'bulkRegisterSupplier', 'radio:bulkDeviceFeesMode']);
  ElosDraft.writeFields(h, ['bulkSupplierId']);
  const sup = document.getElementById('bulkSupplierId');
  if (sup && sup.value) handleBulkSupplierSelect(sup);
  else ElosDraft.writeFields(h, ['bulkSupplierName', 'bulkSupplierPhone']);
  ElosDraft.writeFields(h, ['bulkPaymentMethod', 'bulkWalletType']);
  try { await toggleWalletSelect('bulk'); } catch (_) {}
  ElosDraft.writeFields(h, ['bulkWalletSelect', 'bulkPaidNow']);
  updateBulkSummary();
  showToast('📝 رجعت المسودة — كمّل من مكان ما وقفت', 'success');
}

function bpfDraftSnapshot() {
  if (!modalShown('bulkPurchaseFastModal')) return null;
  const header = ElosDraft.readFields(BPF_DRAFT_FIELDS, ['bpfFeesMode', 'bpfBarcodeType']);
  const rows = [...document.querySelectorAll('#bpfDevicesBody tr')].map(tr => {
    const n = tr.id.replace('bpfRow_', '');
    const v = (p) => document.getElementById(p + n)?.value || '';
    return { imei1: v('bpfImei1_'), imei2: v('bpfImei2_'), color: v('bpfColor_'), barcode: v('bpfBarcode_') };
  });
  const hasRow = rows.some(r => r.imei1 || r.imei2 || r.barcode);
  if (!hasRow && !header.bpfModel && !header.bpfSupplierId && !header.bpfSupplierName) return null;
  return { header, rows };
}

async function restoreBpfDraft(d) {
  const h = (d && d.header) || {};
  // الشركة الأول: toggleBpfRamBattery بيفضّي/يظبط الرام والبطارية فلازم قبلهم
  ElosDraft.writeFields(h, ['bpfType']);
  document.getElementById('bpfType')?.dispatchEvent(new Event('change', { bubbles: true }));
  ElosDraft.writeFields(h, [...BPF_MODEL_FIELDS, 'bpfDate', 'bpfAdditionalFees', 'bpfRegisterSupplier', 'radio:bpfFeesMode', 'radio:bpfBarcodeType']);
  // الحالة رجعت من غير أحداث — خانة الدورات تتظبط عليها (جديد = تتخفي وتتمسح)
  syncCyclesField('bpfType', 'bpfCondition', 'bpfCyclesField', 'bpfCycles');

  const tbody = document.getElementById('bpfDevicesBody');
  if (tbody) tbody.innerHTML = '';
  bpfRowIndex = 0;
  const rows = (d.rows && d.rows.length) ? d.rows : [{}];
  rows.forEach(r => {
    addBpfRow();
    const n = bpfRowIndex;
    const set = (p, val) => { const el = document.getElementById(p + n); if (el && val != null) el.value = val; };
    set('bpfImei1_', r.imei1 || ''); set('bpfImei2_', r.imei2 || '');
    if (r.color) set('bpfColor_', r.color);
    set('bpfBarcode_', r.barcode || '');
  });
  toggleBpfBarcodeColumn();
  updateBpfRowNumbers();

  ElosDraft.writeFields(h, ['bpfSupplierId']);
  const sup = document.getElementById('bpfSupplierId');
  if (sup && sup.value) handleBpfSupplierSelect(sup);
  else ElosDraft.writeFields(h, ['bpfSupplierName', 'bpfSupplierPhone']);
  ElosDraft.writeFields(h, ['bpfPaymentMethod', 'bpfWalletType']);
  try { await toggleBpfWalletFields(); } catch (_) {}
  ElosDraft.writeFields(h, ['bpfWalletSelect', 'bpfPaidNow']);
  updateBulkPurchaseFastSummary();
  showToast('📝 رجعت المسودة — كمّل من مكان ما وقفت', 'success');
}

function closeBulkPurchaseModal() {
  const modal = document.getElementById('bulkPurchaseModal');
  if (modal) {
    modal.classList.remove('show');
    document.body.style.overflow = '';
    bulkDevices = [];
    deviceCounter = 0;
    // مسح وضع التعديل وإرجاع العنوان الافتراضي
    window.__editingBulkInvoice = null;
    const t = modal.querySelector('.modal-title');
    if (t) t.textContent = '📋 أجهزة مختلفة';
  }
}
window.closeBulkPurchaseModal = closeBulkPurchaseModal;

function closePurchaseModal() {
  const modal = document.getElementById('purchaseModal');
  if (modal) {
    modal.classList.remove('show');
  }
  closeQuickPurchaseModal();
  closeBulkPurchaseModal();
}

function switchTab(tab) {
  // Legacy support - redirect to new modals
  if (tab === 'quick') {
    openQuickPurchaseModal();
  } else if (tab === 'bulk') {
    openBulkPurchaseModal();
  }
}

// ═══════════════════════════════════════════════════════════════
// 🎨 CREATE QUICK PURCHASE MODAL
// ═══════════════════════════════════════════════════════════════
function createQuickPurchaseModal() {
  const modalHtml = `
    <div class="modal-overlay" id="quickPurchaseModal">
      <div class="modal" style="max-width: 800px;">
        <div class="modal-header">
          <div class="modal-title-block">
            <div class="modal-title" data-sewing-text="🧵 ماكينة واحدة">📱 جهاز واحد</div>
            <div class="modal-subtitle arabic-text" data-sewing-text="إضافة ماكينة بمفردها — شركة، موديل، مسلسل">إضافة جهاز بمفرده — شركة، موديل، IMEI</div>
          </div>
          <button class="modal-close" onclick="closeQuickPurchaseModal()">✕</button>
        </div>
        <div class="modal-body">
          <form id="quickDeviceForm" onsubmit="handleQuickDeviceSubmit(event)">

            <!-- Device Info Section -->
            <div class="form-section">
              <div class="section-title">📱 معلومات الجهاز</div>
              <div class="form-row">
                <div class="form-group">
                  <label class="form-label">الشركة <span class="required">*</span></label>
                  <select class="form-select" id="quickDeviceType" required data-industry-brands onchange="toggleCustomType(this); toggleBatteryForApple(this)">
                    <option value="">-- اختر الشركة --</option>
                    <option value="Apple">Apple</option>
                    <option value="Samsung">Samsung</option>
                    <option value="Oppo">Oppo</option>
                    <option value="Realme">Realme</option>
                    <option value="Vivo">Vivo</option>
                    <option value="Huawei">Huawei</option>
                    <option value="Xiaomi">Xiaomi</option>
                    <option value="Other">أخرى</option>
                  </select>
                </div>
                <div class="form-group" id="customTypeGroup" style="display:none;">
                  <label class="form-label">اسم الشركة</label>
                  <input type="text" class="form-input" id="quickCustomType" placeholder="اكتب اسم الشركة">
                </div>
                <div class="form-group">
                  <label class="form-label">الموديل <span class="required">*</span></label>
                  <input type="text" class="form-input" id="quickDeviceModel" required placeholder="مثال: iPhone 15 Pro Max" data-sewing-placeholder="مثال: DDL-8700">
                </div>
              </div>

              <div class="form-row">
                <div class="form-group" data-industry-only="phones">
                  <label class="form-label">💾 المساحة</label>
                  <select class="form-select" id="quickDeviceStorage">
                    <option value="">-- اختر --</option>
                    <option value="32GB">32GB</option>
                    <option value="64GB">64GB</option>
                    <option value="128GB">128GB</option>
                    <option value="256GB">256GB</option>
                    <option value="512GB">512GB</option>
                    <option value="1TB">1TB</option>
                  </select>
                </div>
                <div class="form-group" id="quickRamRow" data-industry-only="phones">
                  <label class="form-label">🧠 الرام</label>
                  <select class="form-select" id="quickDeviceRam">
                    <option value="">-- اختر --</option>
                    <option value="2GB">2GB</option>
                    <option value="3GB">3GB</option>
                    <option value="4GB">4GB</option>
                    <option value="6GB">6GB</option>
                    <option value="8GB">8GB</option>
                    <option value="12GB">12GB</option>
                    <option value="16GB">16GB</option>
                  </select>
                </div>
              </div>

              <div class="form-row">
                <div class="form-group">
                  <label class="form-label">🎨 اللون</label>
                  <input type="text" class="form-input" id="quickDeviceColor" placeholder="مثال: أسود، ذهبي، فضي">
                </div>
              </div>

              <div class="form-row">
                <div class="form-group">
                  <label class="form-label">⚙️ الحالة</label>
                  <select class="form-select" id="quickDeviceCondition">
                    <option value="new">جديد</option>
                    <option value="like_new">كالجديد</option>
                    <option value="used" selected>مستعمل</option>
                    <option value="faulty">عاطل</option>
                  </select>
                </div>
                <div class="form-group">
                  <label class="form-label">📦 العلبة/الكرتونة</label>
                  <select class="form-select" id="quickBox">
                    <option value="without_box">بدون علبة</option>
                    <option value="with_box">بعلبة</option>
                  </select>
                </div>
              </div>

              <!-- 🧵 خانات الماكينة (js/industry.js) — فاضية ومخفية في الموبايل -->
              <div class="form-row" data-machine-fields="quick" data-industry-only="sewing" data-group-class="form-group" data-label-class="form-label" data-input-class="form-input" data-select-class="form-select" style="flex-wrap:wrap"></div>

              <div class="form-row" id="batteryRow" data-industry-only="phones" style="display:none;">
                <div class="form-group">
                  <label class="form-label">🔋 صحة البطارية %</label>
                  <input type="number" class="form-input" id="quickBattery" min="0" max="100" placeholder="مثال: 87">
                </div>
                <!-- 🔁 دورات الشحن (M187) — أبل المستعمل بس، اختيارية -->
                <div class="form-group" id="quickCyclesField" style="display:none;">
                  <label class="form-label">🔁 عدد دورات الشحن</label>
                  <input type="number" class="form-input" id="quickCycles" min="0" max="9999" step="1" placeholder="مثال: 320">
                </div>
              </div>

              <div class="form-row">
                <div class="form-group">
                  <label class="form-label" data-sewing-text="🔢 رقم المسلسل">🔢 IMEI 1</label>
                  <input type="text" class="form-input" id="quickImei1" placeholder="الرقم التسلسلي الأول" style="font-family:monospace;">
                </div>
                <div class="form-group">
                  <label class="form-label" data-sewing-text="🔢 رقم مسلسل 2 (اختياري)">🔢 IMEI 2 (اختياري)</label>
                  <input type="text" class="form-input" id="quickImei2" placeholder="الرقم التسلسلي الثاني" style="font-family:monospace;">
                </div>
              </div>

              <!-- 📊 الباركود — نفس خيار صفحة المخازن بالظبط.
                   «يدوي» = امسح الباركود الموجود على الجهاز والجهاز يتسجّل بيه،
                   فالمسح في نقطة البيع يلاقيه بنفس الرقم. -->
              <div class="form-group">
                <label class="form-label">📊 الباركود</label>
                <div style="display:flex;gap:14px;margin-bottom:8px;">
                  <label style="display:flex;align-items:center;gap:6px;cursor:pointer;">
                    <input type="radio" name="quickBarcodeType" value="auto" checked onchange="toggleQuickBarcodeField()">
                    <span style="font-size:13px;">🔄 تلقائي</span>
                  </label>
                  <label style="display:flex;align-items:center;gap:6px;cursor:pointer;">
                    <input type="radio" name="quickBarcodeType" value="manual" onchange="toggleQuickBarcodeField()">
                    <span style="font-size:13px;">📷 يدوي/سكان</span>
                  </label>
                </div>
                <div id="quickBarcodeManualField" style="display:none;">
                  <input type="text" class="form-input" id="quickBarcode" placeholder="امسح الباركود أو أدخله يدوياً..." autocomplete="off" style="font-family:monospace;">
                  <small style="color:var(--text-secondary);font-size:11px;margin-top:4px;display:block;">
                    استخدم قارئ الباركود أو أدخل الرقم الموجود على الجهاز
                  </small>
                </div>
              </div>
            </div>

            <!-- Warehouse Selection Section -->
            <div class="form-section">
              <div class="section-title">🏪 المخزن</div>
              <div class="form-row">
                <div class="form-group">
                  <label class="form-label">المخزن <span style="color:var(--text-secondary);font-size:11px;">(اختياري)</span></label>
                  <select class="form-select" id="quickWarehouseId">
                    <option value="">-- اختر المخزن --</option>
                  </select>
                  <small style="color:var(--text-secondary);font-size:10px;margin-top:3px;display:block;">سيتم إضافة الجهاز للمخزن المحدد</small>
                </div>
                <div class="form-group">
                  <label class="form-label">📍 المكان في المحل (اختياري)</label>
                  <input type="text" class="form-input" id="quickLocation" maxlength="100" placeholder="مثال: رف 3" list="quickLocationList" autocomplete="off">
                  <datalist id="quickLocationList"></datalist>
                </div>
              </div>
            </div>

            <!-- Source Info Section -->
            <div class="form-section">
              <div class="section-title">👤 مصدر الشراء</div>
              <div class="form-row">
                <div class="form-group">
                  <label class="form-label">نوع المصدر</label>
                  <select class="form-select" id="quickSourceType" onchange="toggleSourceFields(this)">
                    <option value="vendor">تاجر/مورد</option>
                    <option value="customer">عميل</option>
                  </select>
                </div>
                <div class="form-group">
                  <label class="form-label">📅 التاريخ</label>
                  <input type="date" class="form-input" id="quickDeviceDate">
                </div>
              </div>

              <!-- Supplier Selection (for vendor) -->
              <div class="form-row" id="supplierSelectRow">
                <div class="form-group" style="flex: 2;">
                  <label class="form-label">اختر مورد <span style="color:var(--text-secondary);font-size:11px;">(اختياري)</span></label>
                  <select class="form-select" id="quickSupplierId" onchange="handleSupplierSelect(this)">
                    <option value="">-- مورد جديد --</option>
                  </select>
                </div>
                <div class="form-group" style="flex: 1;">
                  <label class="form-label">رصيد المورد</label>
                  <input type="text" class="form-input" id="supplierBalance" readonly placeholder="-" style="text-align:center;background:var(--bg-tertiary);">
                </div>
              </div>

              <div class="form-row" id="partyInfoRow">
                <div class="form-group">
                  <label class="form-label">الاسم</label>
                  <input type="text" class="form-input" id="quickPartyName" placeholder="اسم التاجر/العميل">
                </div>
                <div class="form-group">
                  <label class="form-label">📞 الهاتف</label>
                  <input type="tel" class="form-input" id="quickPartyPhone" placeholder="رقم الهاتف" dir="ltr">
                </div>
              </div>
              <label style="display:flex;align-items:center;gap:8px;font-size:12px;color:var(--text-secondary);cursor:pointer;margin-top:6px;">
                <input type="checkbox" id="quickRegisterSupplier" checked>
                🆕 تسجيل المورد الجديد في قائمة الموردين مع أول فاتورة
              </label>
            </div>

            <!-- Pricing Section -->
            <div class="form-section">
              <div class="section-title">💰 التسعير</div>
              <div class="form-row">
                <div class="form-group">
                  <label class="form-label">💵 تكلفة الشراء <span class="required">*</span></label>
                  <input type="number" class="form-input" id="quickCost" required min="0" step="0.01" placeholder="0.00" oninput="updateQuickSummary()">
                </div>
                <div class="form-group">
                  <label class="form-label">🏷️ سعر البيع المتوقع <span class="required">*</span></label>
                  <input type="number" class="form-input" id="quickExpectedPrice" required min="0" step="0.01" placeholder="0.00" oninput="updateQuickSummary()">
                </div>
              </div>
              <div class="form-row">
                <div class="form-group">
                  <label class="form-label">🏷️ سعر الجملة</label>
                  <input type="number" class="form-input" id="quickWholesalePrice" min="0" step="0.01" placeholder="0 = استخدام سعر القطاعي">
                </div>
              </div>
              <div class="form-row">
                <div class="form-group" data-country-only="EG" data-industry-only="phones">
                  <label class="form-label">🏛️ ضريبة NTRA (اختياري)</label>
                  <input type="number" class="form-input" id="quickNtraTax" min="0" step="0.01" placeholder="0.00" oninput="updateQuickSummary()">
                  <small style="color:var(--text-secondary);font-size:10px;margin-top:3px;display:block;">ضريبة الجمارك للأجهزة المستوردة</small>
                </div>
                <div class="form-group">
                  <label class="form-label">🚚 رسوم إضافية (شحن/نقل)</label>
                  <input type="number" class="form-input" id="quickDeviceAdditionalFees" min="0" step="0.01" placeholder="0.00" oninput="updateQuickSummary()">
                </div>
              </div>
              <div class="form-group" id="quickDeviceFeesOptionsRow" style="display:none;">
                <div style="display:flex;gap:16px;align-items:center;flex-wrap:wrap;">
                  <label style="display:flex;align-items:center;gap:6px;cursor:pointer;font-size:13px;">
                    <input type="radio" name="quickDeviceFeesMode" value="total" checked onchange="updateQuickSummary()"> إضافة على الإجمالي فقط
                  </label>
                  <label style="display:flex;align-items:center;gap:6px;cursor:pointer;font-size:13px;">
                    <input type="radio" name="quickDeviceFeesMode" value="distribute" onchange="updateQuickSummary()"> إضافة على تكلفة الجهاز
                  </label>
                </div>
              </div>
              <div class="form-group">
                <label class="form-label">📝 ملاحظات</label>
                <textarea class="form-input" id="quickNotes" placeholder="ملاحظات إضافية..." style="min-height:60px;resize:vertical;"></textarea>
              </div>
            </div>

            <!-- Payment Section - في الآخر بعد كل البيانات -->
            <div class="form-section" style="background: linear-gradient(135deg, rgba(245, 158, 11, 0.1) 0%, rgba(59, 130, 246, 0.05) 100%); border: 2px solid var(--warning); border-radius: 12px;">
              <div class="section-title" style="color: var(--warning);">💰 الدفع للمورد</div>
              <div class="form-row">
                <div class="form-group">
                  <label class="form-label">نوع الدفع</label>
                  <select class="form-select" id="quickPaymentMethod" style="padding: 15px; font-weight: bold;" onchange="toggleWalletSelect('quick')">
                    <option value="cash">💵 دفع فوري</option>
                    <option value="credit">📋 آجل (على الحساب)</option>
                  </select>
                </div>
                <div class="form-group" id="quickWalletGroup">
                  <label class="form-label">🏦 من المحفظة</label>
                  <select class="form-select" id="quickWalletType" style="padding: 15px;" onchange="updatePurchaseWalletsList('quick')">
                    <option value="cash">💵 كاش سائل</option>
                    <option value="mobile_wallet">📱 محفظة إلكترونية</option>
                    <option value="bank">🏛️ البنك</option>
                  </select>
                  <!-- ✅ Dropdown للمحافظ المحددة -->
                  <div class="form-group" id="quickWalletSelectGroup" style="margin-top: 8px; display: none;">
                    <label class="form-label" style="font-size: 13px; color: var(--text-secondary);">اختر المحفظة المحددة</label>
                    <select class="form-select" id="quickWalletSelect" style="padding: 12px;" onchange="updateWalletBalanceDisplay('quick')">
                      <option value="">-- اختر المحفظة --</option>
                    </select>
                  </div>
                </div>
              </div>
              <div class="form-row" id="quickWalletRow">
                <div class="form-group" style="flex: 2;">
                  <label class="form-label">💵 المبلغ المدفوع الآن</label>
                  <input type="number" class="form-input" id="quickPaidNow" min="0" step="0.01" placeholder="أدخل المبلغ المدفوع..." oninput="updateQuickSummary()" style="font-size: 18px; font-weight: bold; padding: 15px; border: 2px solid var(--warning);">
                </div>
                <div class="form-group" style="flex: 1;">
                  <label class="form-label">💰 رصيد المحفظة</label>
                  <input type="text" class="form-input" id="quickWalletBalance" readonly style="text-align:center;background:var(--bg-tertiary);font-weight:bold;color:var(--success);" value="جاري التحميل...">
                </div>
              </div>
              <small style="color:var(--warning);font-size:11px;display:block;text-align:center;margin-top:8px;">⚠️ تأكد من إدخال المبلغ المدفوع - سيتم تحذيرك إذا كان صفر</small>
            </div>

            <!-- 📎 صور مرفقة (بطاقة البائع) -->
            <div id="quickPhotosBox"></div>

            <!-- Summary -->
            <div class="summary-box show">
              <div class="summary-header"><span>📊</span><span>ملخص التوريد</span></div>
              <div class="summary-grid">
                <div class="summary-item">
                  <span class="summary-label">التكلفة</span>
                  <span class="summary-value" id="summaryQuickCost">0.00</span>
                </div>
                <div class="summary-item">
                  <span class="summary-label">الضريبة</span>
                  <span class="summary-value" id="summaryQuickTax">0.00</span>
                </div>
                <div class="summary-item">
                  <span class="summary-label">المتبقي للمورد</span>
                  <span class="summary-value" id="summaryQuickRemaining">0.00</span>
                </div>
                <div class="summary-item">
                  <span class="summary-label">الربح المتوقع</span>
                  <span class="summary-value text-success" id="summaryQuickProfit">0.00</span>
                </div>
              </div>
              <div class="summary-total">
                <span class="summary-total-label">إجمالي التكلفة</span>
                <span class="summary-total-value" id="summaryQuickTotal">0.00 ج.م</span>
              </div>
            </div>
          </form>
        </div>
        <div class="modal-footer">
          <button type="button" class="btn-modal btn-cancel" onclick="closeQuickPurchaseModal()">إلغاء</button>
          <button type="submit" form="quickDeviceForm" class="btn-modal btn-submit">✓ تأكيد التوريد</button>
        </div>
      </div>
    </div>
  `;

  document.body.insertAdjacentHTML('beforeend', modalHtml);
  // 🧵 المودال اتبنى بعد تحميل الصفحة → المسميات والماركات وخانات الماكينة
  if (window.ELOS_INDUSTRY) ELOS_INDUSTRY.applyDom(document);
  // ❌ الإغلاق بالضغط على الخلفية معطّل عمداً (يحافظ على بيانات التوريد المُدخلة) — يُغلَق من ✕/إلغاء فقط
  // توافق: عند اختيار "جديد" → مع كرتونة
  // 🏷️ تسعير تلقائي بنسبة ربح (js/auto-price.js) — السعر الفاضي بيتملا من التكلفة
  if (window.ElosAutoPrice) ElosAutoPrice.bind(document.getElementById('quickCost'), document.getElementById('quickExpectedPrice'), 'devices');
  const qCond = document.getElementById('quickDeviceCondition');
  if (qCond) qCond.addEventListener('change', function() {
    const qBox = document.getElementById('quickBox');
    if (qBox && this.value === 'new') qBox.value = 'with_box';
    syncCyclesField('quickDeviceType', 'quickDeviceCondition', 'quickCyclesField', 'quickCycles');
  });
}

// ═══════════════════════════════════════════════════════════════
// 🎨 CREATE BULK PURCHASE MODAL
// ═══════════════════════════════════════════════════════════════
function createBulkPurchaseModal() {
  const modalHtml = `
    <div class="modal-overlay" id="bulkPurchaseModal">
      <div class="modal" style="max-width: 1100px;">
        <div class="modal-header">
          <div class="modal-title-block">
            <div class="modal-title">📋 أجهزة مختلفة</div>
            <div class="modal-subtitle arabic-text">عدة أجهزة — كل جهاز بمواصفاته وسعره (مثل فاتورة)</div>
          </div>
          <button class="modal-close" onclick="closeBulkPurchaseModal()">✕</button>
        </div>
        <div class="modal-body">
          <form id="bulkDeviceForm" onsubmit="handleBulkDeviceSubmit(event)">

            <!-- Warehouse Selection Section -->
            <div class="form-section">
              <div class="section-title">🏪 المخزن</div>
              <div class="form-row">
                <div class="form-group">
                  <label class="form-label">المخزن <span style="color:var(--text-secondary);font-size:11px;">(اختياري)</span></label>
                  <select class="form-select" id="bulkWarehouseId">
                    <option value="">-- اختر المخزن --</option>
                  </select>
                  <small style="color:var(--text-secondary);font-size:10px;margin-top:3px;display:block;">سيتم إضافة جميع الأجهزة للمخزن المحدد</small>
                </div>
                <div class="form-group">
                  <label class="form-label">📍 المكان في المحل (اختياري)</label>
                  <input type="text" class="form-input" id="bulkLocation" maxlength="100" placeholder="مثال: رف 3" list="bulkLocationList" autocomplete="off">
                  <datalist id="bulkLocationList"></datalist>
                </div>
              </div>
            </div>

            <!-- Supplier Info -->
            <div class="form-section">
              <div class="section-title">👤 المورد</div>
              <div class="form-row">
                <div class="form-group" style="flex: 2;">
                  <label class="form-label">اختر مورد <span style="color:var(--text-secondary);font-size:11px;">(اختياري)</span></label>
                  <select class="form-select" id="bulkSupplierId" onchange="handleBulkSupplierSelect(this)">
                    <option value="">-- مورد جديد --</option>
                  </select>
                </div>
                <div class="form-group" style="flex: 1;">
                  <label class="form-label">رصيد المورد</label>
                  <input type="text" class="form-input" id="bulkSupplierBalance" readonly placeholder="-" style="text-align:center;background:var(--bg-tertiary);">
                </div>
              </div>
              <div class="form-row">
                <div class="form-group">
                  <label class="form-label">اسم المورد</label>
                  <input type="text" class="form-input" id="bulkSupplierName" placeholder="اسم المورد">
                </div>
                <div class="form-group">
                  <label class="form-label">📞 الهاتف</label>
                  <input type="tel" class="form-input" id="bulkSupplierPhone" placeholder="رقم الهاتف" dir="ltr">
                </div>
                <div class="form-group" style="display:flex;align-items:flex-end;">
                  <label style="display:flex;align-items:center;gap:8px;font-size:12px;color:var(--text-secondary);cursor:pointer;">
                    <input type="checkbox" id="bulkRegisterSupplier" checked>
                    🆕 تسجيله في الموردين
                  </label>
                </div>
                <div class="form-group">
                  <label class="form-label">📅 التاريخ</label>
                  <input type="date" class="form-input" id="bulkDate">
                </div>
              </div>
            </div>

            <!-- Devices List -->
            <div class="form-section">
              <div class="section-title" style="display:flex;justify-content:space-between;align-items:center;">
                <span>📱 الأجهزة</span>
                <button type="button" class="btn-add-device" onclick="addBulkDevice()">+ إضافة جهاز</button>
              </div>
              <div id="bulkDevicesList"></div>
            </div>

            <!-- رسوم إضافية للدفعة -->
            <div class="form-section">
              <div class="form-row">
                <div class="form-group">
                  <label class="form-label">🚚 رسوم إضافية (شحن/نقل)</label>
                  <input type="number" class="form-input" id="bulkDeviceAdditionalFees" min="0" step="0.01" placeholder="0.00" oninput="updateBulkSummary()">
                </div>
              </div>
              <div id="bulkDeviceFeesOptionsRow" style="display:none;margin-top:8px;">
                <div style="display:flex;gap:16px;align-items:center;flex-wrap:wrap;">
                  <label style="display:flex;align-items:center;gap:6px;cursor:pointer;font-size:13px;">
                    <input type="radio" name="bulkDeviceFeesMode" value="total" checked onchange="updateBulkSummary()"> إضافة على الإجمالي فقط
                  </label>
                  <label style="display:flex;align-items:center;gap:6px;cursor:pointer;font-size:13px;">
                    <input type="radio" name="bulkDeviceFeesMode" value="distribute" onchange="updateBulkSummary()"> توزيع على تكلفة كل جهاز
                  </label>
                </div>
              </div>
            </div>

            <!-- Payment Section - بعد إدخال الأجهزة -->
            <div class="form-section" style="background: linear-gradient(135deg, rgba(245, 158, 11, 0.1) 0%, rgba(59, 130, 246, 0.05) 100%); border: 2px solid var(--warning); border-radius: 12px;">
              <div class="section-title" style="color: var(--warning);">💰 الدفع للمورد</div>
              <div class="form-row">
                <div class="form-group">
                  <label class="form-label">نوع الدفع</label>
                  <select class="form-select" id="bulkPaymentMethod" style="padding: 15px; font-weight: bold;" onchange="toggleWalletSelect('bulk')">
                    <option value="cash">💵 دفع فوري</option>
                    <option value="credit">📋 آجل (على الحساب)</option>
                  </select>
                </div>
                <div class="form-group" id="bulkWalletGroup">
                  <label class="form-label">🏦 من المحفظة</label>
                  <select class="form-select" id="bulkWalletType" style="padding: 15px;" onchange="updatePurchaseWalletsList('bulk')">
                    <option value="cash">💵 كاش سائل</option>
                    <option value="mobile_wallet">📱 محفظة إلكترونية</option>
                    <option value="bank">🏛️ البنك</option>
                  </select>
                  <!-- ✅ Dropdown للمحافظ المحددة -->
                  <div class="form-group" id="bulkWalletSelectGroup" style="margin-top: 8px; display: none;">
                    <label class="form-label" style="font-size: 13px; color: var(--text-secondary);">اختر المحفظة المحددة</label>
                    <select class="form-select" id="bulkWalletSelect" style="padding: 12px;" onchange="updateWalletBalanceDisplay('bulk')">
                      <option value="">-- اختر المحفظة --</option>
                    </select>
                  </div>
                </div>
              </div>
              <div class="form-row" id="bulkWalletRow">
                <div class="form-group" style="flex: 2;">
                  <label class="form-label">💵 المبلغ المدفوع الآن</label>
                  <input type="number" class="form-input" id="bulkPaidNow" min="0" step="0.01" placeholder="أدخل المبلغ المدفوع..." oninput="updateBulkSummary()" style="font-size: 18px; font-weight: bold; padding: 15px; border: 2px solid var(--warning);">
                </div>
                <div class="form-group" style="flex: 1;">
                  <label class="form-label">💰 رصيد المحفظة</label>
                  <input type="text" class="form-input" id="bulkWalletBalance" readonly style="text-align:center;background:var(--bg-tertiary);font-weight:bold;color:var(--success);" value="جاري التحميل...">
                </div>
              </div>
              <small style="color:var(--warning);font-size:11px;display:block;text-align:center;margin-top:8px;">⚠️ تأكد من إدخال المبلغ المدفوع - سيتم تحذيرك إذا كان صفر</small>
            </div>

            <!-- 📎 صور مرفقة (بطاقة البائع) -->
            <div id="bulkPhotosBox"></div>

            <!-- Summary -->
            <div class="summary-box show">
              <div class="summary-header"><span>📊</span><span>ملخص الفاتورة</span></div>
              <div class="summary-grid">
                <div class="summary-item">
                  <span class="summary-label">عدد الأجهزة</span>
                  <span class="summary-value" id="summaryBulkCount">0</span>
                </div>
                <div class="summary-item">
                  <span class="summary-label">إجمالي الضرائب</span>
                  <span class="summary-value" id="summaryBulkTax">0.00</span>
                </div>
                <div class="summary-item">
                  <span class="summary-label">المدفوع</span>
                  <span class="summary-value" id="summaryBulkPaid" style="color:var(--success);">0.00</span>
                </div>
                <div class="summary-item">
                  <span class="summary-label">المتبقي للمورد</span>
                  <span class="summary-value" id="summaryBulkRemaining" style="color:var(--warning);">0.00</span>
                </div>
              </div>
              <div class="summary-total">
                <span class="summary-total-label">إجمالي التكلفة</span>
                <span class="summary-total-value" id="summaryBulkTotal">0.00 ج.م</span>
              </div>
            </div>
          </form>
        </div>
        <div class="modal-footer">
          <button type="button" class="btn-modal btn-cancel" onclick="closeBulkPurchaseModal()">إلغاء</button>
          <button type="submit" form="bulkDeviceForm" class="btn-modal btn-submit">✓ حفظ الفاتورة</button>
        </div>
      </div>
    </div>
  `;

  document.body.insertAdjacentHTML('beforeend', modalHtml);
  // ❌ الإغلاق بالضغط على الخلفية معطّل عمداً (يحافظ على بيانات التوريد المُدخلة) — يُغلَق من ✕/إلغاء فقط
  // 🏷️ تسعير تلقائي: الكروت بتترسم من جديد كتير، فمستمع واحد على القايمة.
  //    الـchange اللي بيتبعت على خانة السعر بيشغّل updateBulkDevice فالسعر بيدخل bulkDevices
  if (window.ElosAutoPrice) ElosAutoPrice.delegate(document.getElementById('bulkDevicesList'), 'input.bd-cost', 'input.bd-price', 'devices', { row: '.bulk-device-card' });
}

// ═══════════════════════════════════════════════════════════════
// 🚀 دفعة واحدة - موديل واحد + عدة IMEI (Bulk Purchase Fast)
// ═══════════════════════════════════════════════════════════════
let bpfRowIndex = 0;

function createBulkPurchaseFastModal() {
  const modalHtml = `
    <div class="modal-overlay" id="bulkPurchaseFastModal">
      <div class="modal" style="max-width: 1000px;">
        <div class="modal-header">
          <div class="modal-title-block">
            <div class="modal-title">🚀 دفعة واحدة</div>
            <div class="modal-subtitle arabic-text" data-sewing-text="موديل واحد — إدخال عدة أرقام مسلسل ولون">موديل واحد — إدخال عدة IMEI ولون</div>
          </div>
          <button class="modal-close" onclick="closeBulkPurchaseFastModal()">✕</button>
        </div>
        <div class="modal-body">
          <form id="bpfForm" onsubmit="submitBulkPurchaseFast(event)">

            <div class="form-section">
              <div class="section-title">📋 موديل واحد</div>
              <div class="form-row">
                <div class="form-group">
                  <label class="form-label">الشركة <span class="required">*</span></label>
                  <select class="form-select" id="bpfType" data-industry-brands onchange="toggleBpfRamBattery()">
                    <option value="">-- اختر --</option>
                    <option value="Apple">Apple</option>
                    <option value="Samsung">Samsung</option>
                    <option value="Oppo">Oppo</option>
                    <option value="Realme">Realme</option>
                    <option value="Vivo">Vivo</option>
                    <option value="Huawei">Huawei</option>
                    <option value="Xiaomi">Xiaomi</option>
                    <option value="Other">أخرى</option>
                  </select>
                </div>
                <div class="form-group" id="bpfCustomTypeField" style="display:none;">
                  <label class="form-label">🏷️ اسم الشركة <span class="required">*</span></label>
                  <input type="text" class="form-input" id="bpfCustomType" placeholder="اكتب اسم الشركة">
                </div>
                <div class="form-group">
                  <label class="form-label">الموديل <span class="required">*</span></label>
                  <input type="text" class="form-input" id="bpfModel" placeholder="مثال: Galaxy A54" data-sewing-placeholder="مثال: DDL-8700">
                </div>
                <div class="form-group" data-industry-only="phones">
                  <label class="form-label">💾 المساحة</label>
                  <select class="form-select" id="bpfStorage">
                    <option value="">-- اختر --</option>
                    <option value="32GB">32GB</option>
                    <option value="64GB">64GB</option>
                    <option value="128GB">128GB</option>
                    <option value="256GB">256GB</option>
                    <option value="512GB">512GB</option>
                    <option value="1TB">1TB</option>
                  </select>
                </div>
                <div class="form-group" id="bpfRamField" data-industry-only="phones">
                  <label class="form-label">🧠 الرام</label>
                  <select class="form-select" id="bpfRam">
                    <option value="">-- اختر --</option>
                    <option value="2GB">2GB</option>
                    <option value="3GB">3GB</option>
                    <option value="4GB">4GB</option>
                    <option value="6GB">6GB</option>
                    <option value="8GB">8GB</option>
                    <option value="12GB">12GB</option>
                    <option value="16GB">16GB</option>
                  </select>
                </div>
                <div class="form-group" id="bpfBatteryField" data-industry-only="phones" style="display:none;">
                  <label class="form-label">🔋 البطارية %</label>
                  <input type="number" class="form-input" id="bpfBattery" placeholder="85" min="0" max="100">
                </div>
                <!-- 🔁 دورات الشحن (M187) — أبل المستعمل بس، اختيارية -->
                <div class="form-group" id="bpfCyclesField" data-industry-only="phones" style="display:none;">
                  <label class="form-label">🔁 عدد دورات الشحن</label>
                  <input type="number" class="form-input" id="bpfCycles" placeholder="مثال: 320" min="0" max="9999" step="1">
                </div>
              </div>
              <!-- 🧵 خانات الماكينة المشتركة (js/industry.js) -->
              <div class="form-row" data-machine-fields="bpf" data-industry-only="sewing" data-group-class="form-group" data-label-class="form-label" data-input-class="form-input" data-select-class="form-select" style="flex-wrap:wrap"></div>
              <div class="form-row">
                <div class="form-group">
                  <label class="form-label">⚙️ الحالة</label>
                  <select class="form-select" id="bpfCondition">
                    <option value="new">جديد</option>
                    <option value="like_new">كالجديد</option>
                    <option value="used" selected>مستعمل</option>
                    <option value="faulty">عاطل</option>
                  </select>
                </div>
                <div class="form-group">
                  <label class="form-label">📦 الكرتونة</label>
                  <select class="form-select" id="bpfBox">
                    <option value="without_box" selected>بدون علبة</option>
                    <option value="with_box">بعلبة</option>
                  </select>
                </div>
                <div class="form-group">
                  <label class="form-label">💰 سعر الشراء <span class="required">*</span></label>
                  <input type="number" class="form-input" id="bpfCost" min="0" step="0.01" placeholder="0" oninput="updateBulkPurchaseFastSummary()">
                </div>
                <div class="form-group">
                  <label class="form-label">💵 سعر البيع المتوقع</label>
                  <input type="number" class="form-input" id="bpfPrice" min="0" step="0.01" placeholder="0">
                </div>
                <div class="form-group">
                  <label class="form-label">🏷️ سعر الجملة</label>
                  <input type="number" class="form-input" id="bpfWholesale" min="0" step="0.01" placeholder="0 = القطاعي">
                </div>
                <!-- 🔢 الإضافة بالعدد (م2 — docs/device-qty-plan.md): أجهزة زيادة من غير IMEI -->
                <div class="form-group">
                  <label class="form-label">🔢 عدد من غير IMEI</label>
                  <input type="number" class="form-input" id="bpfQtyNoImei" min="0" max="500" step="1" placeholder="0" oninput="updateBulkPurchaseFastSummary()"
                         title="أجهزة زيادة من نفس الموديل من غير IMEI — أقصى 500 في المرة">
                </div>
                <div class="form-group">
                  <label class="form-label">🏪 المخزن</label>
                  <select class="form-select" id="bpfWarehouseId">
                    <option value="">-- اختر المخزن --</option>
                  </select>
                </div>
                <div class="form-group">
                  <label class="form-label">📍 المكان في المحل (اختياري)</label>
                  <input type="text" class="form-input" id="bpfLocation" maxlength="100" placeholder="مثال: رف 3" list="bpfLocationList" autocomplete="off">
                  <datalist id="bpfLocationList"></datalist>
                </div>
              </div>
            </div>

            <div class="form-section">
              <div class="section-title" style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;">
                <span data-sewing-text="🧵 المسلسل + لون">📱 IMEI + لون</span>
                <div style="display:flex;gap:8px;">
                  <button type="button" class="btn-add-device" onclick="pasteBpfIMEIs()" data-sewing-text="📋 لصق أرقام">📋 لصق IMEIs</button>
                  <button type="button" class="btn-add-device" onclick="addBpfRow()">➕ إضافة صف</button>
                </div>
              </div>
              <!-- 📊 وضع الباركود — كان ضمنياً (اكتب = يدوي، سيبه فاضي = تلقائي)
                   وده مش واضح للمستخدم. المفتاح بيخلّيه صريح زي صفحة المخازن،
                   و«تلقائي» بيخفي العمود خالص عشان مايشغلش مساحة ولا يلخبط. -->
              <div style="display:flex;gap:14px;align-items:center;margin-bottom:10px;flex-wrap:wrap;">
                <span style="font-size:12.5px;font-weight:700;">📊 الباركود:</span>
                <label style="display:flex;align-items:center;gap:6px;cursor:pointer;">
                  <input type="radio" name="bpfBarcodeType" value="auto" checked onchange="toggleBpfBarcodeColumn()">
                  <span style="font-size:13px;">🔄 تلقائي</span>
                </label>
                <label style="display:flex;align-items:center;gap:6px;cursor:pointer;">
                  <input type="radio" name="bpfBarcodeType" value="manual" onchange="toggleBpfBarcodeColumn()">
                  <span style="font-size:13px;">📷 يدوي/سكان</span>
                </label>
                <small id="bpfBarcodeHint" style="color:var(--text-secondary);font-size:11px;">الأرقام بتتولّد تلقائياً</small>
              </div>
              <div style="overflow-x:auto;max-height:220px;overflow-y:auto;">
                <table style="width:100%;border-collapse:collapse;">
                  <thead>
                    <tr style="background:var(--bg-tertiary);">
                      <th style="padding:10px;text-align:right;font-size:12px;">#</th>
                      <th style="padding:10px;text-align:right;font-size:12px;" data-sewing-text="المسلسل *">IMEI 1 *</th>
                      <th style="padding:10px;text-align:right;font-size:12px;" data-sewing-text="مسلسل 2">IMEI 2</th>
                      <th style="padding:10px;text-align:right;font-size:12px;">اللون</th>
                      <th style="padding:10px;text-align:right;font-size:12px;" id="bpfBarcodeCol">📊 الباركود</th>
                      <th style="width:44px;"></th>
                    </tr>
                  </thead>
                  <tbody id="bpfDevicesBody"></tbody>
                </table>
              </div>
              <div style="margin-top:12px;display:flex;gap:10px;align-items:center;flex-wrap:wrap;">
                <label style="font-size:12px;color:var(--text-secondary);">🎨 تطبيق لون على الكل:</label>
                <input type="text" id="bpfApplyColor" placeholder="أسود" style="padding:8px 12px;border-radius:8px;border:1px solid var(--border);background:var(--bg-tertiary);color:var(--text-primary);font-size:13px;width:120px;">
                <button type="button" onclick="applyBpfColorToAll()" style="padding:8px 14px;border-radius:8px;border:none;background:var(--accent);color:white;font-size:13px;cursor:pointer;font-weight:600;">تطبيق</button>
              </div>
            </div>

            <div class="form-section">
              <div class="section-title">👤 المورد</div>
              <div class="form-row">
                <div class="form-group" style="flex:2;">
                  <label class="form-label">اختر مورد</label>
                  <select class="form-select" id="bpfSupplierId" onchange="handleBpfSupplierSelect(this)">
                    <option value="">-- مورد جديد --</option>
                  </select>
                </div>
                <div class="form-group">
                  <label class="form-label">رصيد المورد</label>
                  <input type="text" class="form-input" id="bpfSupplierBalance" readonly placeholder="-" style="text-align:center;background:var(--bg-tertiary);">
                </div>
              </div>
              <div class="form-row">
                <div class="form-group">
                  <label class="form-label">اسم المورد</label>
                  <input type="text" class="form-input" id="bpfSupplierName" placeholder="اسم المورد">
                </div>
                <div class="form-group">
                  <label class="form-label">📞 الهاتف</label>
                  <input type="tel" class="form-input" id="bpfSupplierPhone" placeholder="رقم الهاتف" dir="ltr">
                </div>
                <div class="form-group">
                  <label class="form-label">📅 التاريخ</label>
                  <input type="date" class="form-input" id="bpfDate">
                </div>
              </div>
              <label style="display:flex;align-items:center;gap:8px;font-size:12px;color:var(--text-secondary);cursor:pointer;margin-top:6px;">
                <input type="checkbox" id="bpfRegisterSupplier" checked>
                🆕 تسجيل المورد الجديد في قائمة الموردين مع أول فاتورة
              </label>
            </div>

            <!-- رسوم إضافية -->
            <div class="form-section">
              <div class="form-row">
                <div class="form-group">
                  <label class="form-label">🚚 رسوم إضافية (شحن/نقل)</label>
                  <input type="number" class="form-input" id="bpfAdditionalFees" min="0" step="0.01" placeholder="0.00" oninput="updateBulkPurchaseFastSummary()">
                </div>
              </div>
              <div id="bpfFeesOptionsRow" style="display:none;margin-top:8px;">
                <div style="display:flex;gap:16px;align-items:center;flex-wrap:wrap;">
                  <label style="display:flex;align-items:center;gap:6px;cursor:pointer;font-size:13px;">
                    <input type="radio" name="bpfFeesMode" value="total" checked onchange="updateBulkPurchaseFastSummary()"> إضافة على الإجمالي فقط
                  </label>
                  <label style="display:flex;align-items:center;gap:6px;cursor:pointer;font-size:13px;">
                    <input type="radio" name="bpfFeesMode" value="distribute" onchange="updateBulkPurchaseFastSummary()"> توزيع على تكلفة كل جهاز
                  </label>
                </div>
              </div>
            </div>

            <div class="form-section" style="background:linear-gradient(135deg,rgba(245,158,11,0.1) 0%,rgba(59,130,246,0.05) 100%);border:2px solid var(--warning);">
              <div class="section-title" style="color:var(--warning);">💰 الدفع للمورد</div>
              <div class="form-row">
                <div class="form-group">
                  <label class="form-label">نوع الدفع</label>
                  <select class="form-select" id="bpfPaymentMethod" onchange="toggleBpfWalletFields()">
                    <option value="cash">💵 دفع فوري</option>
                    <option value="credit">📋 آجل (على الحساب)</option>
                  </select>
                </div>
                <div class="form-group" id="bpfWalletGroup">
                  <label class="form-label">🏦 من المحفظة</label>
                  <select class="form-select" id="bpfWalletType" onchange="updatePurchaseWalletsList('bpf')">
                    <option value="cash">💵 كاش سائل</option>
                    <option value="mobile_wallet">📱 محفظة إلكترونية</option>
                    <option value="bank">🏛️ البنك</option>
                  </select>
                  <div class="form-group" id="bpfWalletSelectGroup" style="margin-top:8px;display:none;">
                    <label class="form-label" style="font-size:12px;">اختر المحفظة</label>
                    <select class="form-select" id="bpfWalletSelect" onchange="updateWalletBalanceDisplay('bpf')">
                      <option value="">-- اختر المحفظة --</option>
                    </select>
                  </div>
                </div>
              </div>
              <div class="form-row" id="bpfWalletRow">
                <div class="form-group" style="flex:2;">
                  <label class="form-label">💵 المبلغ المدفوع الآن</label>
                  <input type="number" class="form-input" id="bpfPaidNow" min="0" step="0.01" placeholder="أدخل المبلغ..." oninput="updateBulkPurchaseFastSummary()" style="font-weight:bold;">
                </div>
                <div class="form-group">
                  <label class="form-label">💰 رصيد المحفظة</label>
                  <input type="text" class="form-input" id="bpfWalletBalance" readonly style="text-align:center;background:var(--bg-tertiary);" value="جاري التحميل...">
                </div>
              </div>
              <small style="color:var(--warning);font-size:11px;display:block;margin-top:6px;">⚠️ تأكد من إدخال المبلغ المدفوع - سيتم تحذيرك إذا كان صفر</small>
            </div>

            <!-- 📎 صور مرفقة (بطاقة البائع) -->
            <div id="bpfPhotosBox"></div>

            <div class="summary-box show">
              <div class="summary-header"><span>📊</span><span>ملخص التوريد السريع المتعدد</span></div>
              <div class="summary-grid">
                <div class="summary-item">
                  <span class="summary-label">عدد الأجهزة</span>
                  <span class="summary-value" id="bpfSummaryCount">0</span>
                </div>
                <div class="summary-item">
                  <span class="summary-label">إجمالي التكلفة</span>
                  <span class="summary-value" id="bpfSummaryTotal">0.00</span>
                </div>
                <div class="summary-item">
                  <span class="summary-label">المدفوع</span>
                  <span class="summary-value" id="bpfSummaryPaid" style="color:var(--success);">0.00</span>
                </div>
                <div class="summary-item">
                  <span class="summary-label">المتبقي للمورد</span>
                  <span class="summary-value" id="bpfSummaryRemaining" style="color:var(--warning);">0.00</span>
                </div>
              </div>
              <div class="summary-total">
                <span class="summary-total-label">إجمالي</span>
                <span class="summary-total-value" id="bpfSummaryTotalVal">0.00 ج.م</span>
              </div>
            </div>
          </form>
        </div>
        <div class="modal-footer">
          <button type="button" class="btn-modal btn-cancel" onclick="closeBulkPurchaseFastModal()">إلغاء</button>
          <button type="submit" form="bpfForm" class="btn-modal btn-submit">✓ حفظ الدفعة</button>
        </div>
      </div>
    </div>
  `;
  document.body.insertAdjacentHTML('beforeend', modalHtml);
  // 🧵 المودال اتبنى بعد تحميل الصفحة → المسميات والماركات وخانات الماكينة
  if (window.ELOS_INDUSTRY) ELOS_INDUSTRY.applyDom(document);
  // ❌ الإغلاق بالضغط على الخلفية معطّل عمداً (يحافظ على بيانات التوريد المُدخلة) — يُغلَق من ✕/إلغاء فقط
  // توافق: عند اختيار "جديد" → مع كرتونة
  // 🏷️ تسعير تلقائي بنسبة ربح — سعر البيع المشترك من التكلفة المشتركة
  if (window.ElosAutoPrice) ElosAutoPrice.bind(document.getElementById('bpfCost'), document.getElementById('bpfPrice'), 'devices');
  const bpfCond = document.getElementById('bpfCondition');
  if (bpfCond) bpfCond.addEventListener('change', function() {
    const bpfBoxEl = document.getElementById('bpfBox');
    if (bpfBoxEl && this.value === 'new') bpfBoxEl.value = 'with_box';
    syncCyclesField('bpfType', 'bpfCondition', 'bpfCyclesField', 'bpfCycles');
  });
}

async function openBulkPurchaseFastModal() {
  let modal = document.getElementById('bulkPurchaseFastModal');
  if (!modal) {
    createBulkPurchaseFastModal();
    modal = document.getElementById('bulkPurchaseFastModal');
  }
  // ✅ Force clean state then show
  modal.classList.remove('show');
  void modal.offsetHeight;
  modal.classList.add('show');
  document.body.style.overflow = 'hidden';

  const dateInput = document.getElementById('bpfDate');
  if (dateInput) dateInput.value = todayISO();

  resetBpfForm();
  if (window.ElosPurchasePhotos) { ElosPurchasePhotos.clear('bpf'); ElosPurchasePhotos.mount(document.getElementById('bpfPhotosBox'), 'bpf'); }
  await loadSuppliers();
  populateSupplierDropdowns();

  // 🏷️ الشركات المخصصة تظهر كاختيار أساسي
  await loadCustomBrands();
  injectCustomBrandOptions(document.getElementById('bpfType'));

  // تحميل المخازن للأجهزة — الافتراضي مخزن الأجهزة الرئيسي
  if (window.WarehouseHandler) {
    await window.WarehouseHandler.populateWarehouseSelect('bpfWarehouseId', 'devices', null, 'optional');
    applyPageWarehouseDefault('bpfWarehouseId');
  }
  initPurchaseLocation('bpf');

  await loadWalletBalances();
  await loadPaymentWallets();
  updatePurchaseWalletsList('bpf').catch(() => {});
  toggleBpfWalletFields();

  const supplierSelect = document.getElementById('bpfSupplierId');
  if (supplierSelect) supplierSelect.value = '';
  const balanceInput = document.getElementById('bpfSupplierBalance');
  if (balanceInput) balanceInput.value = '';
  const nameInput = document.getElementById('bpfSupplierName');
  if (nameInput) { nameInput.value = ''; nameInput.readOnly = false; }
  const phoneInput = document.getElementById('bpfSupplierPhone');
  if (phoneInput) { phoneInput.value = ''; phoneInput.readOnly = false; }
  const paidInput = document.getElementById('bpfPaidNow');
  if (paidInput) paidInput.value = '';

  addBpfRow(); // صف واحد بس — المستخدم بيضيف جهاز جهاز
  updateBulkPurchaseFastSummary();
  toggleBpfRamBattery();

  // 📝 المسودة — بعد التصفير فوق
  if (window.ElosDraft) {
    ElosDraft.bind(modal, BPF_DRAFT, bpfDraftSnapshot, 800);
    const draft = ElosDraft.load(BPF_DRAFT);
    if (draft && await ElosDraft.ask(BPF_DRAFT, draft, 'دفعة أجهزة')) {
      // 🏷️ سعر المسودة بتاع المستخدم — التسعير التلقائي مايكتبش فوقه
      if (window.ElosAutoPrice) ElosAutoPrice.clear(document.getElementById('bpfPrice'));
      await restoreBpfDraft(draft.data);
    }
  }
}
window.openBulkPurchaseFastModal = openBulkPurchaseFastModal;

function closeBulkPurchaseFastModal() {
  const modal = document.getElementById('bulkPurchaseFastModal');
  if (modal) {
    modal.classList.remove('show');
    document.body.style.overflow = '';
  }
}
window.closeBulkPurchaseFastModal = closeBulkPurchaseFastModal;

function resetBpfForm() {
  bpfRowIndex = 0;
  const tbody = document.getElementById('bpfDevicesBody');
  if (tbody) tbody.innerHTML = '';
  const colorInput = document.getElementById('bpfApplyColor');
  if (colorInput) colorInput.value = '';
  // 🔁 دورات الشحن مابتتفتكرش من دفعة لدفعة (البطارية بترجع 100 من toggleBpfRamBattery)
  const cyclesInput = document.getElementById('bpfCycles');
  if (cyclesInput) cyclesInput.value = '';
}

window.toggleBpfRamBattery = function() {
  const typeVal = document.getElementById('bpfType')?.value || '';
  const ramField = document.getElementById('bpfRamField');
  const batteryField = document.getElementById('bpfBatteryField');
  const customTypeField = document.getElementById('bpfCustomTypeField');
  const ramInput = document.getElementById('bpfRam');
  const batteryInput = document.getElementById('bpfBattery');
  const customTypeInput = document.getElementById('bpfCustomType');

  // ✅ إظهار/إخفاء حقل اسم الشركة المخصص
  if (typeVal === 'Other') {
    // "أخرى" غالباً أندرويد — الرام مطلوبة زيها زي باقي الشركات (البطارية للأبل بس)
    if (customTypeField) customTypeField.style.display = 'block';
    if (ramField) ramField.style.display = 'block';
    if (batteryField) batteryField.style.display = 'none';
    if (batteryInput) batteryInput.value = '';
  } else if (typeVal === 'Apple') {
    if (customTypeField) customTypeField.style.display = 'none';
    if (customTypeInput) customTypeInput.value = '';
    if (ramField) ramField.style.display = 'none';
    if (batteryField) batteryField.style.display = 'block';
    if (ramInput) ramInput.value = '';
    if (batteryInput) batteryInput.value = '100';
  } else {
    if (customTypeField) customTypeField.style.display = 'none';
    if (customTypeInput) customTypeInput.value = '';
    if (ramField) ramField.style.display = 'block';
    if (batteryField) batteryField.style.display = 'none';
    if (batteryInput) batteryInput.value = '';
  }
  syncCyclesField('bpfType', 'bpfCondition', 'bpfCyclesField', 'bpfCycles');
};

// 🔁 دورات الشحن (M187) — الخانة بتظهر لأبل + حالة غير «جديد» بس، ولو اتخفت
//    بتتمسح. مالهاش افتراضي ولا إجبارية (نفس قاعدة السيرفر في db/battery-cycles.js).
function syncCyclesField(typeId, condId, fieldId, inputId) {
  const type = document.getElementById(typeId)?.value || '';
  const cond = document.getElementById(condId)?.value || 'used';
  const show = type === 'Apple' && cond !== 'new';
  const field = document.getElementById(fieldId);
  const input = document.getElementById(inputId);
  if (field) field.style.display = show ? 'block' : 'none';
  if (!show && input) input.value = '';
  return show;
}

async function toggleBpfWalletFields() {
  const pm = document.getElementById('bpfPaymentMethod')?.value;
  const row = document.getElementById('bpfWalletRow');
  const group = document.getElementById('bpfWalletGroup');
  if (pm === 'credit') {
    if (row) row.style.display = 'none';
    if (group) group.style.display = 'none';
  } else {
    if (row) row.style.display = 'grid';
    if (group) group.style.display = 'block';
    await updatePurchaseWalletsList('bpf');
  }
  updateBulkPurchaseFastSummary();
}
window.toggleBpfWalletFields = toggleBpfWalletFields;

window.addBpfRow = function() {
  const tbody = document.getElementById('bpfDevicesBody');
  if (!tbody) return;
  bpfRowIndex++;
  const row = document.createElement('tr');
  row.id = 'bpfRow_' + bpfRowIndex;
  row.innerHTML = `
    <td class="row-num">${bpfRowIndex}</td>
    <td><input type="text" id="bpfImei1_${bpfRowIndex}" placeholder="${window.ELOS_INDUSTRY && ELOS_INDUSTRY.current() !== 'phones' ? 'المسلسل' : 'IMEI 1'}" maxlength="20" onchange="updateBulkPurchaseFastSummary()" style="width:100%;padding:8px;border-radius:6px;border:1px solid var(--border);background:var(--bg-tertiary);color:var(--text-primary);"></td>
    <td><input type="text" id="bpfImei2_${bpfRowIndex}" placeholder="${window.ELOS_INDUSTRY && ELOS_INDUSTRY.current() !== 'phones' ? 'مسلسل 2' : 'IMEI 2'}" maxlength="20" style="width:100%;padding:8px;border-radius:6px;border:1px solid var(--border);background:var(--bg-tertiary);color:var(--text-primary);"></td>
    <td><input type="text" id="bpfColor_${bpfRowIndex}" placeholder="اللون" value="أسود" style="width:100%;padding:8px;border-radius:6px;border:1px solid var(--border);background:var(--bg-tertiary);color:var(--text-primary);"></td>
    <td class="bpf-barcode-cell"><input type="text" id="bpfBarcode_${bpfRowIndex}" placeholder="امسح الباركود" style="width:100%;padding:8px;border-radius:6px;border:1px solid var(--border);background:var(--bg-tertiary);color:var(--text-primary);"></td>
    <td><button type="button" onclick="removeBpfRow(${bpfRowIndex})" style="width:36px;height:36px;border:none;background:rgba(239,68,68,0.15);color:var(--danger);border-radius:8px;cursor:pointer;font-size:18px;">×</button></td>
  `;
  tbody.appendChild(row);
  toggleBpfBarcodeColumn();   // الصف الجديد يتبع الوضع المختار
  updateBpfRowNumbers();
  updateBulkPurchaseFastSummary();
  const first = document.getElementById('bpfImei1_' + bpfRowIndex);
  if (first) first.focus();
};

// 📊 إظهار/إخفاء عمود الباركود حسب الوضع المختار
window.toggleBpfBarcodeColumn = function () {
  const manual = document.querySelector('input[name="bpfBarcodeType"]:checked')?.value === 'manual';
  const col = document.getElementById('bpfBarcodeCol');
  if (col) col.style.display = manual ? '' : 'none';
  document.querySelectorAll('#bpfDevicesBody .bpf-barcode-cell').forEach(td => {
    td.style.display = manual ? '' : 'none';
    // ⚠️ التفضية مهمة: خانة مخفية فيها قيمة قديمة كانت هتتبعت للسيرفر
    //    ويتسجّل بيها الجهاز رغم إن المستخدم رجع لـ«تلقائي».
    if (!manual) { const i = td.querySelector('input'); if (i) i.value = ''; }
  });
  const hint = document.getElementById('bpfBarcodeHint');
  if (hint) hint.textContent = manual
    ? 'امسح باركود كل جهاز — اللي هتسيبه فاضي هياخد رقم تلقائي'
    : 'الأرقام بتتولّد تلقائياً';
};

window.removeBpfRow = function(idx) {
  const tbody = document.getElementById('bpfDevicesBody');
  if (tbody && tbody.querySelectorAll('tr').length <= 1) return; // لازم يفضل صف واحد على الأقل
  const row = document.getElementById('bpfRow_' + idx);
  if (row) {
    row.remove();
    updateBpfRowNumbers();
    updateBulkPurchaseFastSummary();
  }
};

function updateBpfRowNumbers() {
  const tbody = document.getElementById('bpfDevicesBody');
  if (!tbody) return;
  const rows = tbody.querySelectorAll('tr');
  rows.forEach((r, i) => {
    const cell = r.querySelector('.row-num');
    if (cell) cell.textContent = i + 1;
  });
}

window.pasteBpfIMEIs = async function() {
  try {
    const text = await navigator.clipboard.readText();
    if (!text) { showToast('الحافظة فارغة', 'warning'); return; }
    const lines = text.split(/[\n\r\t,;]+/).map(l => l.trim()).filter(l => l.length > 0);
    if (!lines.length) { showToast('لم يتم العثور على بيانات صالحة', 'warning'); return; }

    const tbody = document.getElementById('bpfDevicesBody');
    const existing = tbody?.querySelectorAll('tr') || [];
    existing.forEach(r => {
      const inp = r.querySelector('input[id^="bpfImei1_"]');
      if (inp && !inp.value.trim()) r.remove();
    });

    const defaultColor = document.getElementById('bpfApplyColor')?.value || 'أسود';
    lines.forEach(imei => {
      bpfRowIndex++;
      const tr = document.createElement('tr');
      tr.id = 'bpfRow_' + bpfRowIndex;
      tr.innerHTML = `
        <td class="row-num">${bpfRowIndex}</td>
        <td><input type="text" id="bpfImei1_${bpfRowIndex}" value="${escapeHtml(imei)}" maxlength="20" onchange="updateBulkPurchaseFastSummary()" style="width:100%;padding:8px;border-radius:6px;border:1px solid var(--border);background:var(--bg-tertiary);color:var(--text-primary);"></td>
        <td><input type="text" id="bpfImei2_${bpfRowIndex}" style="width:100%;padding:8px;border-radius:6px;border:1px solid var(--border);background:var(--bg-tertiary);color:var(--text-primary);"></td>
        <td><input type="text" id="bpfColor_${bpfRowIndex}" value="${escapeHtml(defaultColor)}" style="width:100%;padding:8px;border-radius:6px;border:1px solid var(--border);background:var(--bg-tertiary);color:var(--text-primary);"></td>
        <td><input type="text" id="bpfBarcode_${bpfRowIndex}" style="width:100%;padding:8px;border-radius:6px;border:1px solid var(--border);background:var(--bg-tertiary);color:var(--text-primary);"></td>
        <td><button type="button" onclick="removeBpfRow(${bpfRowIndex})" style="width:36px;height:36px;border:none;background:rgba(239,68,68,0.15);color:var(--danger);border-radius:8px;cursor:pointer;font-size:18px;">×</button></td>
      `;
      tbody.appendChild(tr);
    });
    updateBpfRowNumbers();
    updateBulkPurchaseFastSummary();
    showToast('✅ تم لصق ' + lines.length + ' IMEI', 'success');
  } catch (e) {
    Logger.error('pasteBpfIMEIs', e);
    showToast('خطأ في قراءة الحافظة', 'error');
  }
};

window.applyBpfColorToAll = function() {
  const color = document.getElementById('bpfApplyColor')?.value?.trim();
  if (!color) { showToast('أدخل اللون أولاً', 'warning'); return; }
  const tbody = document.getElementById('bpfDevicesBody');
  if (!tbody) return;
  const inputs = tbody.querySelectorAll('input[id^="bpfColor_"]');
  inputs.forEach(inp => { inp.value = color; });
  // الأجهزة اللي من غير IMEI بتاخد اللون ده وقت الحفظ (common.color)
  const qty = Math.max(0, parseInt(document.getElementById('bpfQtyNoImei')?.value || '0', 10) || 0);
  const filled = Array.from(inputs).filter(inp =>
    document.getElementById('bpfImei1_' + inp.id.replace('bpfColor_', ''))?.value?.trim()).length;
  showToast('✅ تم تطبيق اللون على ' + (filled + qty) + ' جهاز', 'success');
};

window.updateBulkPurchaseFastSummary = function() {
  const tbody = document.getElementById('bpfDevicesBody');
  const costInput = document.getElementById('bpfCost');
  const paidInput = document.getElementById('bpfPaidNow');
  const countEl = document.getElementById('bpfSummaryCount');
  const totalEl = document.getElementById('bpfSummaryTotal');
  const paidEl = document.getElementById('bpfSummaryPaid');
  const remainingEl = document.getElementById('bpfSummaryRemaining');
  const totalValEl = document.getElementById('bpfSummaryTotalVal');

  let count = 0;
  if (tbody) {
    tbody.querySelectorAll('tr').forEach(r => {
      const inp = r.querySelector('input[id^="bpfImei1_"]');
      if (inp?.value?.trim()) count++;
    });
  }
  // 🔢 العدد من غير IMEI (م2)
  count += Math.max(0, Math.min(500, parseInt(document.getElementById('bpfQtyNoImei')?.value || '0', 10) || 0));
  const cost = parseFloat(costInput?.value) || 0;
  const bpfFees = parseFloat(document.getElementById('bpfAdditionalFees')?.value) || 0;
  const total = (count * cost) + bpfFees;
  const paid = parseFloat(paidInput?.value) || 0;
  const remaining = total - paid;

  // إظهار/إخفاء خيارات الرسوم
  const feesRow = document.getElementById('bpfFeesOptionsRow');
  if (feesRow) feesRow.style.display = bpfFees > 0 ? 'block' : 'none';

  if (countEl) countEl.textContent = count;
  if (totalEl) totalEl.textContent = fmt(total);
  if (paidEl) {
    paidEl.textContent = fmt(paid);
    paidEl.style.color = paid > 0 ? 'var(--success)' : 'var(--text-secondary)';
  }
  if (remainingEl) {
    remainingEl.textContent = fmt(remaining);
    remainingEl.style.color = remaining > 0 ? 'var(--warning)' : 'var(--success)';
  }
  if (totalValEl) totalValEl.textContent = fmt(total) + ' ج.م';
};

let isBulkPurchaseFastSubmitting = false;

async function submitBulkPurchaseFast(e) {
  e.preventDefault();
  if (isBulkPurchaseFastSubmitting) {
    showToast('جاري الحفظ... انتظر', 'warning');
    return;
  }

  let type = document.getElementById('bpfType')?.value?.trim();
  const model = document.getElementById('bpfModel')?.value?.trim();
  const cost = parseFloat(document.getElementById('bpfCost')?.value) || 0;
  if (!type) { showToast('يرجى اختيار الشركة', 'error'); return; }
  // ✅ استخدام اسم الشركة المخصص إذا كان "أخرى"
  if (type === 'Other') {
    const customType = document.getElementById('bpfCustomType')?.value?.trim();
    if (!customType) { showToast('يرجى كتابة اسم الشركة', 'error'); return; }
    type = customType;
    rememberCustomBrand(customType);
  }
  if (!model) { showToast('يرجى إدخال الموديل', 'error'); return; }
  if (cost <= 0) { showToast('يرجى إدخال سعر الشراء', 'error'); return; }
  // 📎 حدود الصور قبل ما الأجهزة تتسجل
  const bpfPhotos = (window.ElosPurchasePhotos ? ElosPurchasePhotos.get('bpf') : []);
  const bpfPhotoErr = bpfPhotos.length ? ElosPurchasePhotos.check(bpfPhotos) : null;
  if (bpfPhotoErr) { showToast(bpfPhotoErr, 'error'); return; }

  const tbody = document.getElementById('bpfDevicesBody');
  const devices = [];
  if (tbody) {
    tbody.querySelectorAll('tr').forEach(r => {
      const rowId = r.id?.replace('bpfRow_', '');
      if (!rowId) return;
      const imei1 = document.getElementById('bpfImei1_' + rowId)?.value?.trim();
      if (!imei1) return;
      const imei2 = document.getElementById('bpfImei2_' + rowId)?.value?.trim() || '';
      const color = document.getElementById('bpfColor_' + rowId)?.value?.trim() || 'أسود';
      const barcode = document.getElementById('bpfBarcode_' + rowId)?.value?.trim() || '';
      devices.push({ imei1, imei2, color, short_code: barcode || null });
    });
  }
  // 🔢 العدد من غير IMEI (م2) — بيتضاف بعد صفوف الـIMEI بنفس البيانات المشتركة
  const qtyNoImei = Math.max(0, parseInt(document.getElementById('bpfQtyNoImei')?.value || '0', 10) || 0);
  if (qtyNoImei > 500) { showToast('أقصى عدد من غير IMEI في المرة 500 جهاز', 'error'); return; }
  if (devices.length === 0 && qtyNoImei === 0) {
    showToast('امسح IMEI، أو اكتب «عدد من غير IMEI» لو مش محتاجه', 'error');
    return;
  }
  const unitCount = devices.length + qtyNoImei;

  // 🚫 نفس الـ IMEI مرتين في نفس الفاتورة
  const imeiDupMsg = findInvoiceImeiDup(devices);
  if (imeiDupMsg) {
    showToast('🚫 ' + imeiDupMsg, 'error');
    return;
  }

  const paymentMethod = document.getElementById('bpfPaymentMethod')?.value || 'cash';
  let totalPaid = parseFloat(document.getElementById('bpfPaidNow')?.value) || 0;
  const bpfAdditionalFees = parseFloat(document.getElementById('bpfAdditionalFees')?.value) || 0;
  const bpfFeesMode = document.querySelector('input[name="bpfFeesMode"]:checked')?.value || 'total';
  const feePerDevice = (bpfAdditionalFees > 0 && bpfFeesMode === 'distribute' && unitCount > 0)
    ? elosRound((bpfAdditionalFees / unitCount)) : 0;
  const effectiveCost = cost + feePerDevice;
  const totalCost = (unitCount * cost) + bpfAdditionalFees;

  if (paymentMethod !== 'credit' && totalPaid === 0) {
    const ok = await showPaymentWarning(
      'إجمالي التوريد: ' + fmt(totalCost) + ' ج.م\nعدد الأجهزة: ' + unitCount + '\n\nهل تريد التسجيل بدون دفع؟ سيُسجّل كامل المبلغ مستحقاً للمورد.',
      'bpfPaidNow'
    );
    if (!ok) return;
  }
  if (totalPaid > totalCost) {
    showToast('المبلغ المدفوع أكبر من الإجمالي', 'error');
    return;
  }
  const bpfPartyMsg = partyRequiredForDebtMsg(totalCost, totalPaid,
    document.getElementById('bpfSupplierId')?.value, document.getElementById('bpfSupplierName')?.value);
  if (bpfPartyMsg) {
    showToast(bpfPartyMsg, 'error', 6000);
    return;
  }

  const warehouseId = document.getElementById('bpfWarehouseId')?.value || null;
  const effectiveWh = warehouseId ? Number(warehouseId) : null;

  const common = {
    type,
    model,
    storage: document.getElementById('bpfStorage')?.value || '',
    ram: document.getElementById('bpfRam')?.value || '',
    battery_health: document.getElementById('bpfBattery')?.value || '',
    battery_cycles: document.getElementById('bpfCycles')?.value || '', // 🔁 M187
    condition: document.getElementById('bpfCondition')?.value || 'used',
    has_box: document.getElementById('bpfBox')?.value === 'with_box' ? 'with_box' : 'without_box',
    purchase_cost: effectiveCost,
    expected_price: parseFloat(document.getElementById('bpfPrice')?.value) || 0,
    wholesale_price: parseFloat(document.getElementById('bpfWholesale')?.value) || 0,
    warehouse_id: effectiveWh || '',
    location: document.getElementById('bpfLocation')?.value?.trim() || '',
    source: 'bulk_fast',
    quantity: qtyNoImei,
    // 🎨 لون الأجهزة اللي من غير IMEI = «لون الكل» (كانت بتتحفظ من غير لون)
    color: document.getElementById('bpfApplyColor')?.value?.trim() || '',
    // 🔗 المورد — عشان الأجهزة تتربط بيه ويتعمل سجل شراء لكل واحد
    source_name: document.getElementById('bpfSupplierName')?.value?.trim() || null,
    supplier_id: Number(document.getElementById('bpfSupplierId')?.value) || null,
    additional_fees: bpfAdditionalFees,
    distribute_fees: bpfFeesMode === 'distribute',
    // 🧵 خانات الماكينة المشتركة — {} في الموبايل
    ...(window.ELOS_INDUSTRY ? ELOS_INDUSTRY.readMachineFields('bpf') : {})
  };

  isBulkPurchaseFastSubmitting = true;
  const submitBtn = document.querySelector('#bulkPurchaseFastModal button[type="submit"]');
  const origText = submitBtn?.textContent;
  if (submitBtn) { submitBtn.disabled = true; submitBtn.textContent = '⏳ جاري الحفظ...'; }

  let results = [];
  try {
    showToast('⏳ جاري إضافة الأجهزة...', 'info', 2000);
    const bulkRes = await fetch('elos-db://inventory-bulk-add', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      // atomic: أي جهاز مرفوض (IMEI مكرر...) → الفاتورة كلها تترفض بدل ما جزء
      // منها يتسجل بصمت والباقي يضيع
      // skip_purchase_record: صف التوريد الحقيقي بيتسجّل تحت بـpurchase-add — مش هنا
      body: JSON.stringify({ common, devices, atomic: true, skip_purchase_record: true })
    });
    const bulkData = await bulkRes.json();

    if (!bulkRes.ok || !bulkData.success) {
      throw new Error(bulkData.error || 'فشل إضافة الأجهزة');
    }

    results = bulkData.devices || bulkData.results || [];
    const supplierId = document.getElementById('bpfSupplierId')?.value || null;
    const supplierName = document.getElementById('bpfSupplierName')?.value || '';
    const supplierPhone = document.getElementById('bpfSupplierPhone')?.value || '';
    const walletType = document.getElementById('bpfWalletType')?.value || 'cash';
    const walletSelect = document.getElementById('bpfWalletSelect');
    const walletId = (walletSelect?.value && paymentMethod !== 'credit') ? parseInt(walletSelect.value) : null;

    // 🆕 مورد جديد + مطلوب تسجيله → نسجّله الأول وكل صفوف الفاتورة تتربط بيه
    let effectiveSupplierId = supplierId ? Number(supplierId) : null;
    const registerSupplier = document.getElementById('bpfRegisterSupplier')?.checked !== false;
    if (!effectiveSupplierId && registerSupplier && supplierName.trim()) {
      // فشل التسجيل مايوقفش الفاتورة — السيرفر بيسجّل المورد تلقائياً لو فيه مستحقات
      try { effectiveSupplierId = await ensureSupplierRegistered(supplierName, supplierPhone); }
      catch (e) { Logger.warn('[BPF] Supplier registration failed:', e); showToast('⚠️ تعذّر تسجيل المورد — لو فيه مستحقات هيتسجل تلقائياً', 'warning'); }
    }

    // 🚚 رسوم "على الإجمالي" بتتحمّل على أول صف توريد — قبل كده كانت بتضيع من
    // سجلات التوريد تماماً (المحفظة ومستحقات المورد كانا ناقصين قيمة الشحن)
    let bpfInvoiceFeesPending = (bpfAdditionalFees > 0 && bpfFeesMode !== 'distribute') ? bpfAdditionalFees : 0;

    let balanceWarning = null;
    let supplierDebt = 0;
    const savedForBarcode = [];
    const printLines = []; // 🖨️ سطور فاتورة المشتريات
    const savedPurchaseIds = []; // أرقام صفوف التوريد → رقم الفاتورة PU-..
    let remainingPayment = totalPaid;

    for (let i = 0; i < results.length; i++) {
      const r = results[i];
      const dev = devices[i] || { imei1: r.imei1, imei2: '', color: 'أسود' };
      // تكلفة صف التوريد: في وضع التوزيع بتشمل نصيب الجهاز من الرسوم،
      // وفي وضع "على الإجمالي" أول صف بياخد الرسوم كاملة
      const rowFee = bpfFeesMode === 'distribute' ? feePerDevice : bpfInvoiceFeesPending;
      bpfInvoiceFeesPending = 0;
      const rowCost = cost + rowFee;
      const paidNow = Math.min(remainingPayment, rowCost);
      remainingPayment -= paidNow;

      const purchasePayload = {
        device_id: r.id,
        device_type: type,
        device_model: model,
        device_storage: common.storage,
        device_color: dev.color,
        device_condition: common.condition,
        battery_health: common.battery_health || '',
        battery_cycles: common.battery_cycles || '',
        has_box: common.has_box === 'with_box' ? 'with_box' : 'without_box',
        imei1: dev.imei1,
        imei2: dev.imei2 || '',
        source_type: 'vendor',
        supplier_id: effectiveSupplierId,
        party_name: supplierName,
        party_phone: supplierPhone,
        total_cost: rowCost,
        expected_price: common.expected_price,
        ntra_tax: 0,
        notes: rowFee > 0 && bpfFeesMode !== 'distribute' ? `(رسوم إضافية للفاتورة: ${fmt(rowFee)} ج.م)` : undefined,
        paid_now: paidNow,
        payment_method: paymentMethod,
        wallet_type: paymentMethod !== 'credit' ? walletType : null,
        wallet_id: paymentMethod !== 'credit' ? walletId : null,
        warehouse_id: effectiveWh || null,
        purchase_type: 'bulk',
        // 🧵 خانات الماكينة في سجل الشراء (فاضية في الموبايل)
        ...(window.ELOS_INDUSTRY ? ELOS_INDUSTRY.readMachineFields('bpf') : {})
      };

      const pr = await fetch('elos-db://purchase-add', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(purchasePayload)
      });
      let prJson = {};
      try { prJson = await pr.json(); } catch (_) { prJson = {}; }
      if (!pr.ok) {
        const errMsg = prJson.error || pr.statusText || 'فشل تسجيل التوريد';
        throw new Error(errMsg);
      }
      if (prJson.balanceWarning && !balanceWarning) balanceWarning = prJson.balanceWarning;
      if (i === 0 && prJson.supplierDebt > 0) supplierDebt = prJson.supplierDebt;
      if (prJson.id != null) savedPurchaseIds.push(prJson.id);

      printLines.push(devicePrintLine(type, model,
        { storage: common.storage, color: dev.color, condition: common.condition, imei1: dev.imei1 }, rowCost));
      savedForBarcode.push({
        id: r.id,
        type,
        model,
        storage: common.storage,
        ram: common.ram || '',
        color: dev.color,
        condition: common.condition,
        battery_health: common.battery_health || '',
        battery_cycles: common.battery_cycles || '',
        short_code: r.short_code || '',
        expected_price: common.expected_price
      });
    }

    // 📎 الصور: نداء واحد بعد اللوب لكل أرقام التوريد. فشله مايلغيش التوريد (اتسجّل خلاص)
    let bpfPhotosFailed = false;
    if (bpfPhotos.length && savedPurchaseIds.length) {
      try { await ElosPurchasePhotos.save(savedPurchaseIds, bpfPhotos); }
      catch (pe) { Logger.warn('[BPF] purchase-attachments failed:', pe); bpfPhotosFailed = true; }
    }

    if (balanceWarning) showToast('⚠️ ' + balanceWarning, 'warning', 5000);
    if (supplierDebt > 0) showToast('💳 تم تسجيل ' + fmt(supplierDebt) + ' ج.م مستحق لـ "' + supplierName + '"', 'info', 4000);
    syncAfterWrite('purchases');
    if (bpfPhotosFailed) showToast('التوريد اتسجل بس الصور ما اتحفظتش، ضيفها من التفاصيل', 'warning', 8000);
    if (window.ElosPurchasePhotos) ElosPurchasePhotos.clear('bpf');
    showToast('✅ تم توريد ' + results.length + ' جهاز بإجمالي ' + fmt(totalCost) + ' ج.م', 'success');
    if (window.ElosDraft) ElosDraft.clear(BPF_DRAFT); // 📝 اتحفظت فعلاً
    closeBulkPurchaseFastModal();
    if (typeof loadPurchases === 'function') await loadPurchases();

    // 🧾 مودال واحد: الفاتورة + ملصق الصنف/الباركود
    {
      const printTotal = printLines.reduce((s, l) => s + l.total, 0);
      const printPaid = Math.max(0, totalPaid - remainingPayment);
      const extra = [];
      // 🏷️ ملصق الصنف (م2): ملصق واحد للموديل — الأجهزة اللي من غير IMEI مالهاش غيره
      if (qtyNoImei > 0 && Array.isArray(bulkData.skus) && bulkData.skus.length && window.BarcodeGenerator?.printSkuLabels) {
        extra.push({ icon: '🏷️', label: 'طباعة ملصق الصنف',
          hint: 'ملصق واحد للموديل بيتمسح في نقطة البيع — ' + bulkData.skus.map(x => `${x.model} ${x.storage || ''}${x.ram ? ' / ' + x.ram : ''} (${x.count})`).join('، '),
          run: () => BarcodeGenerator.printSkuLabels(bulkData.skus) });
      } else if (savedForBarcode.length && typeof printBarcodeLabels === 'function') {
        extra.push({ icon: '🏷️', label: 'طباعة باركود الأجهزة', hint: `${savedForBarcode.length} جهاز`,
          run: () => printBarcodeLabels(savedForBarcode, { type: 'device' }) });
      }
      await openPostPurchaseActions({
        invoiceNumber: puInvoiceNumber(savedPurchaseIds),
        partyName: supplierName, partyPhone: supplierPhone,
        items: printLines, total: printTotal, paid: printPaid,
        paymentMethod: purchasePayMethodLabel({ total_cost: printTotal, paid_now: printPaid, payment_method: paymentMethod === 'credit' ? 'cash' : walletType }),
        notes: bpfAdditionalFees > 0 ? `شاملة رسوم إضافية ${fmt(bpfAdditionalFees)} ج.م` : ''
      }, extra);
    }
  } catch (err) {
    Logger.error('submitBulkPurchaseFast', err);
    if (results.length > 0) {
      try {
        for (const r of results) {
          const del = await fetch('elos-db://delete-device', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ id: r.id })
          });
          if (del.ok) Logger.log('[BPF] Rollback: deleted device ' + r.id);
        }
        // الأجهزة اتضافت فعلاً قبل التراجع — POS ممكن يكون شافها، فنبلّغه بالحالة النهائية
        syncAfterWrite('purchases');
        showToast('تم التراجع عن الأجهزة المُضافة. ' + (err.message || 'خطأ في الحفظ'), 'error');
      } catch (e) {
        Logger.warn('[BPF] Rollback delete failed:', e);
        showToast('فشل تسجيل التوريد لكن الأجهزة مُضافة للمخزن. احذفها يدوياً أو أعد المحاولة. ' + (err.message || ''), 'error');
      }
    } else {
      showToast(err.message || 'خطأ في الحفظ', 'error');
    }
  } finally {
    isBulkPurchaseFastSubmitting = false;
    if (submitBtn) { submitBtn.disabled = false; submitBtn.textContent = origText || '✓ حفظ الدفعة'; }
  }
}
window.submitBulkPurchaseFast = submitBulkPurchaseFast;

// ═══════════════════════════════════════════════════════════════
// 🔧 MODAL HELPER FUNCTIONS
// ═══════════════════════════════════════════════════════════════
function toggleCustomType(select) {
  const customGroup = document.getElementById('customTypeGroup');
  if (customGroup) {
    customGroup.style.display = select.value === 'Other' ? 'block' : 'none';
  }
}
window.toggleCustomType = toggleCustomType;

function toggleBatteryField(select) {
  const batteryRow = document.getElementById('batteryRow');
  if (batteryRow) {
    const condition = select.value;
    if (condition === 'new') {
      batteryRow.style.opacity = '0.5';
    } else {
      batteryRow.style.opacity = '1';
    }
  }
}
window.toggleBatteryField = toggleBatteryField;

function toggleBatteryForApple(select) {
  const batteryRow = document.getElementById('batteryRow');
  const batteryInput = document.getElementById('quickBattery');
  const ramRow = document.getElementById('quickRamRow');
  const ramInput = document.getElementById('quickDeviceRam');

  // Apple: Show battery, Hide RAM — توافق: أيفون = بطارية 100% افتراضياً
  if (select.value === 'Apple') {
    if (batteryRow) batteryRow.style.display = 'grid';
    if (batteryInput) {
      batteryInput.placeholder = 'مثال: 87';
      batteryInput.value = '100';
    }
    if (ramRow) ramRow.style.display = 'none';
    if (ramInput) ramInput.value = '';
  } else {
    if (batteryRow) batteryRow.style.display = 'none';
    if (batteryInput) batteryInput.value = '';
    if (ramRow) ramRow.style.display = 'block';
  }
  syncCyclesField('quickDeviceType', 'quickDeviceCondition', 'quickCyclesField', 'quickCycles');
}
window.toggleBatteryForApple = toggleBatteryForApple;

function toggleSourceFields(select) {
  const partyRow = document.getElementById('partyInfoRow');
  const supplierRow = document.getElementById('supplierSelectRow');
  
  if (select.value === 'vendor') {
    // تاجر/مورد - إظهار اختيار المورد
    if (supplierRow) supplierRow.style.display = 'grid';
    if (partyRow) partyRow.style.display = 'grid';
  } else if (select.value === 'customer') {
    // عميل - إخفاء اختيار المورد
    if (supplierRow) supplierRow.style.display = 'none';
    if (partyRow) partyRow.style.display = 'grid';
    // مسح المورد المختار
    const supplierSelect = document.getElementById('quickSupplierId');
    if (supplierSelect) supplierSelect.value = '';
    const balanceInput = document.getElementById('supplierBalance');
    if (balanceInput) balanceInput.value = '';
  } else {
    // المحل - إخفاء كل شيء
    if (supplierRow) supplierRow.style.display = 'none';
    if (partyRow) partyRow.style.display = 'none';
  }
}
window.toggleSourceFields = toggleSourceFields;

// ═══════════════════════════════════════════════════════════════
// 🏦 WALLET MANAGEMENT - إدارة المحافظ
// ═══════════════════════════════════════════════════════════════
let walletBalances = { cash: 0, mobile_wallet: 0, bank: 0 };
let paymentWallets = []; // ✅ المحافظ الفعلية من قاعدة البيانات
let individualWalletBalances = []; // ✅ أرصدة المحافظ الفردية

const WALLET_CONFIG = {
  cash: { name: 'كاش سائل', icon: '💵', color: 'var(--success)' },
  mobile_wallet: { name: 'محفظة إلكترونية', icon: '📱', color: 'var(--purple)' },
  bank: { name: 'البنك', icon: '🏛️', color: 'var(--info)' }
};

// ✅ تحميل المحافظ الفعلية
async function loadPaymentWallets() {
  try {
    const res = await fetch('elos-db://payment-wallets?active_only=true');
    if (!res.ok) throw new Error(await res.text());
    paymentWallets = await res.json();
    return paymentWallets;
  } catch (error) {
    Logger.error('Failed to load payment wallets:', error);
    return [];
  }
}

// تحميل أرصدة المحافظ من الخزينة
async function loadWalletBalances() {
  try {
    const res = await fetch('elos-db://safe-balance');
    if (!res.ok) throw new Error(await res.text());
    const data = await res.json();

    // ✅ دعم النظام الجديد: wallets array
    if (data.wallets && Array.isArray(data.wallets)) {
      individualWalletBalances = data.wallets;
      // حساب الأرصدة المجمعة حسب النوع (للتوافق العكسي)
      walletBalances = { cash: 0, mobile_wallet: 0, bank: 0 };
      data.wallets.forEach(w => {
        const balance = Number(w.balance || 0);
        if (w.type === 'cash') walletBalances.cash += balance;
        else if (w.type === 'mobile_wallet') walletBalances.mobile_wallet += balance;
        else if (w.type === 'bank') walletBalances.bank += balance;
      });
    } 
    // ✅ دعم النظام القديم: wallets object
    else if (data.wallets && typeof data.wallets === 'object') {
      walletBalances.cash = Number(data.wallets.cash?.balance || 0);
      walletBalances.mobile_wallet = Number(data.wallets.mobile_wallet?.balance || 0);
      walletBalances.bank = Number(data.wallets.bank?.balance || 0);
    }

    Logger.log('[WALLETS] Loaded balances:', walletBalances);
    return walletBalances;
  } catch (error) {
    Logger.error('[WALLETS] Load error:', error);
    return walletBalances;
  }
}

// ✅ تحديث قائمة المحافظ حسب النوع
async function updatePurchaseWalletsList(prefix) {
  const walletTypeSelect = document.getElementById(`${prefix}WalletType`);
  const walletSelectGroup = document.getElementById(`${prefix}WalletSelectGroup`);
  const walletSelect = document.getElementById(`${prefix}WalletSelect`);
  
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
    // تحديث الرصيد المجمع
    updateWalletBalanceDisplay(prefix);
    return;
  }
  
  // Show the select and populate options
  walletSelectGroup.style.display = 'block';
  walletSelect.innerHTML = filteredWallets.map(w => {
    const isDefault = w.is_default ? ' (افتراضي)' : '';
    const displayName = w.name + isDefault;
    return `<option value="${w.id}" ${w.is_default ? 'selected' : ''}>${displayName}</option>`;
  }).join('');
  
  // تحديث الرصيد بعد اختيار المحفظة
  updateWalletBalanceDisplay(prefix);
}

// تحديث عرض رصيد المحفظة المختارة
function updateWalletBalanceDisplay(prefix) {
  const walletTypeSelect = document.getElementById(`${prefix}WalletType`);
  const walletSelect = document.getElementById(`${prefix}WalletSelect`);
  const balanceInput = document.getElementById(`${prefix}WalletBalance`);

  if (!walletTypeSelect || !balanceInput) return;

  const walletType = walletTypeSelect.value;
  let balance = 0;
  
  // ✅ إذا كان هناك محفظة محددة (wallet_id)
  if (walletSelect && walletSelect.value && individualWalletBalances.length > 0) {
    const walletId = parseInt(walletSelect.value);
    const wallet = individualWalletBalances.find(w => w.id == walletId);
    if (wallet) {
      balance = Number(wallet.balance || 0);
    }
  } else {
    // استخدام الرصيد المجمع حسب النوع (للتوافق العكسي)
    balance = walletBalances[walletType] || 0;
  }
  
  const config = WALLET_CONFIG[walletType];

  balanceInput.value = `${fmt(balance)} ${curSym()}`;
  balanceInput.style.color = balance > 0 ? config.color : 'var(--danger)';
}

// إخفاء/إظهار صف المحفظة حسب طريقة الدفع
async function toggleWalletSelect(prefix) {
  const paymentMethod = document.getElementById(`${prefix}PaymentMethod`)?.value;
  const walletRow = document.getElementById(`${prefix}WalletRow`);
  const walletGroup = document.getElementById(`${prefix}WalletGroup`);

  // إخفاء للآجل، إظهار للدفع الفوري
  if (paymentMethod === 'credit') {
    if (walletRow) walletRow.style.display = 'none';
    if (walletGroup) walletGroup.style.display = 'none';
  } else {
    if (walletRow) walletRow.style.display = 'grid';
    if (walletGroup) walletGroup.style.display = 'block';
    // ✅ تحديث قائمة المحافظ حسب النوع
    await updatePurchaseWalletsList(prefix);
  }
}
window.toggleWalletSelect = toggleWalletSelect;

// إعداد أحداث تغيير المحفظة
function setupWalletEvents(prefix) {
  const walletSelect = document.getElementById(`${prefix}WalletType`);
  if (walletSelect) {
    walletSelect.addEventListener('change', () => updateWalletBalanceDisplay(prefix));
    // تحديث أولي
    updateWalletBalanceDisplay(prefix);
  }
}

// ═══════════════════════════════════════════════════════════════
// 🚚 SUPPLIERS MANAGEMENT
// ═══════════════════════════════════════════════════════════════
// ═══════════════════════════════════════════════════════════════
// 🏷️ الشركات المخصصة — أي اسم شركة اتكتب قبل كده تحت "أخرى" واتسجل
// على جهاز، بيظهر بعدها كاختيار أساسي في قوائم الشركة بكل الموديلات
// ═══════════════════════════════════════════════════════════════
const BUILTIN_BRANDS = ['Apple', 'Samsung', 'Oppo', 'Realme', 'Vivo', 'Huawei', 'Xiaomi', 'Other'];
let customBrands = [];

async function loadCustomBrands() {
  try {
    const res = await fetch('elos-db://device-brands');
    if (!res.ok) return customBrands;
    const list = await res.json();
    const builtin = new Set(BUILTIN_BRANDS.map(b => b.toLowerCase()));
    customBrands = (Array.isArray(list) ? list : [])
      .map(b => String(b).trim())
      .filter(b => b && b !== 'أخرى' && !builtin.has(b.toLowerCase()));
    return customBrands;
  } catch (e) {
    Logger.warn('[BRANDS] Load error:', e);
    return customBrands;
  }
}

// حقن الشركات المخصصة قبل خيار "أخرى" في select موجود
function injectCustomBrandOptions(selectEl) {
  if (!selectEl) return;
  const existing = new Set(Array.from(selectEl.options).map(o => o.value.toLowerCase()));
  const otherOpt = Array.from(selectEl.options).find(o => o.value === 'Other');
  customBrands.forEach(brand => {
    if (existing.has(brand.toLowerCase())) return;
    const opt = document.createElement('option');
    opt.value = brand;
    opt.textContent = brand;
    selectEl.insertBefore(opt, otherOpt || null);
  });
}

// خيارات الشركات المخصصة كسترنج HTML — لكروت "أجهزة مختلفة" اللي بتترندر ديناميكياً
function customBrandOptionsHTML(selectedType) {
  return customBrands.map(b =>
    `<option value="${escapeHtml(b)}" ${selectedType === b ? 'selected' : ''}>${escapeHtml(b)}</option>`
  ).join('');
}

// 🔒 باقي فلوس من غير مورد ولا اسم = دين على مين؟ كان بيعدّي والباقي بيضيع
//    (مفيش مورد يتسجل عليه). بيرجع رسالة الخطأ أو null لو سليم
function partyRequiredForDebtMsg(total, paid, supplierId, partyName) {
  const remaining = elosRound(total - paid);
  if (remaining <= 0 || supplierId || (partyName || '').trim()) return null;
  return `فيه ${fmt(remaining)} ج.م باقيين — اختار مورد أو اكتب اسمه عشان يتسجلوا عليه، أو ادفع المبلغ كله`;
}

// 🔒 فحص تكرار الـ IMEI داخل نفس الفاتورة — قبل الإرسال للسيرفر
// list: [{imei1, imei2}, ...] — بيرجع رسالة الخطأ أو null لو سليم
function findInvoiceImeiDup(list) {
  const seen = new Map(); // imei → رقم الجهاز اللي ظهر فيه الأول
  for (let i = 0; i < list.length; i++) {
    const im1 = String(list[i].imei1 || '').trim();
    const im2 = String(list[i].imei2 || '').trim();
    if (im1 && im2 && im1 === im2) {
      return `جهاز ${i + 1}: IMEI 1 و IMEI 2 متطابقين (${im1})`;
    }
    for (const im of [im1, im2].filter(Boolean)) {
      if (seen.has(im)) {
        return `الـ IMEI ${im} متكرر في نفس الفاتورة (جهاز ${seen.get(im)} وجهاز ${i + 1})`;
      }
      seen.set(im, i + 1);
    }
  }
  return null;
}

// بعد حفظ فاتورة بشركة مخصصة جديدة — ضيفها للقايمة فوراً (من غير انتظار إعادة فتح الصفحة)
function rememberCustomBrand(name) {
  const n = String(name || '').trim();
  if (!n) return;
  const builtin = new Set(BUILTIN_BRANDS.map(b => b.toLowerCase()));
  if (builtin.has(n.toLowerCase())) return;
  if (!customBrands.some(b => b.toLowerCase() === n.toLowerCase())) customBrands.push(n);
}
// ═══════════════════════════════════════════════════════════════
// 🏢 الموردين — المنطق كله في js/supplier-picker.js المشترك
// ───────────────────────────────────────────────────────────────
// الدوال دي بقت أغلفة رفيعة عشان مواقع النداء الموجودة تفضل شغالة زي
// ما هي، والمنطق (التسجيل/منع التكرار/عرض الرصيد/تحديث القوايم) بقى في
// مكان واحد بدل تلات نسخ اتعدّلت كل واحدة لوحدها.
// ═══════════════════════════════════════════════════════════════
const SUPPLIER_SELECTS = ['quickSupplierId', 'bulkSupplierId', 'bpfSupplierId'];

async function loadSuppliers() {
  await window.SupplierPicker.load(true);
  allSuppliers = window.SupplierPicker.all;   // بيفضل متزامن للكود اللي بيقراه
  return allSuppliers;
}

async function ensureSupplierRegistered(name, phone) {
  const id = await window.SupplierPicker.ensure(name, phone, { refillSelects: SUPPLIER_SELECTS });
  allSuppliers = window.SupplierPicker.all;
  populateSupplierFilter();                   // فلتر المورد في التوليبار كمان
  return id;
}

function populateSupplierDropdowns() {
  window.SupplierPicker.fill(SUPPLIER_SELECTS);
}

function handleSupplierSelect(select) {
  const selectedOption = select.options[select.selectedIndex];
  const supplierId = select.value;
  
  const nameInput = document.getElementById('quickPartyName');
  const phoneInput = document.getElementById('quickPartyPhone');
  const balanceInput = document.getElementById('supplierBalance');
  
  if (supplierId && selectedOption) {
    // مورد موجود - ملء البيانات
    const supplier = allSuppliers.find(s => s.id == supplierId);
    if (supplier) {
      if (nameInput) nameInput.value = supplier.name || '';
      if (phoneInput) phoneInput.value = supplier.phone || '';
      if (balanceInput) {
        const balance = Number(supplier.balance) || 0;
        // المورد: balance > 0 = مستحق له (نحن مديونين له) - أخضر، balance < 0 = له عندنا فائض
        const label = balance > 0 ? 'مستحق له: ' : balance < 0 ? 'له عندنا: ' : '';
        balanceInput.value = label + fmt(Math.abs(balance)) + ' ' + curSym();
        balanceInput.style.color = balance > 0 ? 'var(--warning)' : balance < 0 ? 'var(--success)' : 'var(--text-primary)';
      }
      // جعل الحقول للقراءة فقط
      if (nameInput) nameInput.readOnly = true;
      if (phoneInput) phoneInput.readOnly = true;
    }
  } else {
    // مورد جديد - تفريغ وتفعيل الحقول
    if (nameInput) { nameInput.value = ''; nameInput.readOnly = false; }
    if (phoneInput) { phoneInput.value = ''; phoneInput.readOnly = false; }
    if (balanceInput) { balanceInput.value = ''; balanceInput.style.color = ''; }
  }
}
window.handleSupplierSelect = handleSupplierSelect;

function handleBulkSupplierSelect(select) {
  const supplierId = select.value;
  
  const nameInput = document.getElementById('bulkSupplierName');
  const phoneInput = document.getElementById('bulkSupplierPhone');
  const balanceInput = document.getElementById('bulkSupplierBalance');
  
  if (supplierId) {
    const supplier = allSuppliers.find(s => s.id == supplierId);
    if (supplier) {
      if (nameInput) nameInput.value = supplier.name || '';
      if (phoneInput) phoneInput.value = supplier.phone || '';
      if (balanceInput) {
        const balance = Number(supplier.balance) || 0;
        // المورد: balance > 0 = مستحق له (نحن مديونين له)، balance < 0 = له عندنا فائض
        const label = balance > 0 ? 'مستحق له: ' : balance < 0 ? 'له عندنا: ' : '';
        balanceInput.value = label + fmt(Math.abs(balance)) + ' ' + curSym();
        balanceInput.style.color = balance > 0 ? 'var(--warning)' : balance < 0 ? 'var(--success)' : 'var(--text-primary)';
      }
      if (nameInput) nameInput.readOnly = true;
      if (phoneInput) phoneInput.readOnly = true;
    }
  } else {
    if (nameInput) { nameInput.value = ''; nameInput.readOnly = false; }
    if (phoneInput) { phoneInput.value = ''; phoneInput.readOnly = false; }
    if (balanceInput) { balanceInput.value = ''; balanceInput.style.color = ''; }
  }
}
window.handleBulkSupplierSelect = handleBulkSupplierSelect;

function handleBpfSupplierSelect(select) {
  const supplierId = select.value;
  const nameInput = document.getElementById('bpfSupplierName');
  const phoneInput = document.getElementById('bpfSupplierPhone');
  const balanceInput = document.getElementById('bpfSupplierBalance');
  if (!nameInput || !phoneInput || !balanceInput) return;
  if (supplierId) {
    const supplier = allSuppliers.find(s => s.id == supplierId);
    if (supplier) {
      nameInput.value = supplier.name || '';
      phoneInput.value = supplier.phone || '';
      const balance = Number(supplier.balance) || 0;
      const label = balance > 0 ? 'مستحق له: ' : balance < 0 ? 'له عندنا: ' : '';
      balanceInput.value = label + fmt(Math.abs(balance)) + ' ' + curSym();
      balanceInput.style.color = balance > 0 ? 'var(--warning)' : balance < 0 ? 'var(--success)' : 'var(--text-primary)';
      nameInput.readOnly = true;
      phoneInput.readOnly = true;
    }
  } else {
    nameInput.value = '';
    phoneInput.value = '';
    balanceInput.value = '';
    balanceInput.style.color = '';
    nameInput.readOnly = false;
    phoneInput.readOnly = false;
  }
}
window.handleBpfSupplierSelect = handleBpfSupplierSelect;

function updateQuickSummary() {
  const cost = parseFloat(document.getElementById('quickCost')?.value) || 0;
  const tax = parseFloat(document.getElementById('quickNtraTax')?.value) || 0;
  const paid = parseFloat(document.getElementById('quickPaidNow')?.value) || 0;
  const expected = parseFloat(document.getElementById('quickExpectedPrice')?.value) || 0;
  const additionalFees = parseFloat(document.getElementById('quickDeviceAdditionalFees')?.value) || 0;
  const feesMode = document.querySelector('input[name="quickDeviceFeesMode"]:checked')?.value || 'total';

  // إظهار/إخفاء خيارات الرسوم
  const feesRow = document.getElementById('quickDeviceFeesOptionsRow');
  if (feesRow) feesRow.style.display = additionalFees > 0 ? 'block' : 'none';

  // التكلفة الفعلية (لو توزيع = التكلفة + الرسوم)
  const effectiveCost = (additionalFees > 0 && feesMode === 'distribute') ? cost + additionalFees : cost;
  const totalCost = cost + additionalFees;

  const remaining = totalCost - paid;
  const profit = expected - effectiveCost;

  const el = (id) => document.getElementById(id);
  if (el('summaryQuickCost')) el('summaryQuickCost').textContent = fmt(totalCost);
  if (el('summaryQuickTax')) el('summaryQuickTax').textContent = fmt(tax);
  if (el('summaryQuickRemaining')) {
    el('summaryQuickRemaining').textContent = fmt(remaining);
    el('summaryQuickRemaining').style.color = remaining > 0 ? 'var(--warning)' : 'var(--success)';
  }
  if (el('summaryQuickProfit')) {
    el('summaryQuickProfit').textContent = fmt(profit);
    el('summaryQuickProfit').style.color = profit >= 0 ? 'var(--success)' : 'var(--danger)';
  }
  if (el('summaryQuickTotal')) el('summaryQuickTotal').textContent = fmt(totalCost) + ' ج.م';
}
window.updateQuickSummary = updateQuickSummary;

// ═══════════════════════════════════════════════════════════════
// 📱 BULK DEVICES MANAGEMENT
// ═══════════════════════════════════════════════════════════════
function addBulkDevice() {
  deviceCounter++;

  // 🧠 الكارت الجديد بيبدأ من مواصفات الجهاز اللي قبله في نفس الفاتورة،
  //    وأول كارت بيبدأ من آخر مرة اتوردت. الموديل والـIMEI والأسعار
  //    بتفضل فاضية عن قصد — دي اللي بتفرق بين جهاز وجهاز.
  const prev = bulkDevices[bulkDevices.length - 1];
  const seed = prev
    ? { type: prev.type, customType: prev.customType, storage: prev.storage,
        ram: prev.ram, condition: prev.condition, box: prev.box }
    : fmLastSpecs();

  bulkDevices.push({
    id: deviceCounter,
    type: seed.type || '',
    customType: seed.customType || '',
    model: '',
    storage: seed.storage || '',
    ram: seed.ram || '',
    color: '',
    condition: seed.condition || 'used',
    battery: '',
    cycles: '',
    box: seed.box || 'without_box',
    imei1: '',
    imei2: '',
    cost: 0,
    price: 0,
    tax: 0
  });
  renderBulkDevicesList();
}
window.addBulkDevice = addBulkDevice;

function removeBulkDevice(id) {
  bulkDevices = bulkDevices.filter(d => d.id !== id);
  renderBulkDevicesList();
}
window.removeBulkDevice = removeBulkDevice;

// الخانات اللي بتتحفظ من كروت الفاتورة — الفلوس والـIMEI برّه القايمة
const FM_BULK_FIELDS = ['type', 'model', 'storage', 'ram', 'color', 'condition', 'box'];

function updateBulkDevice(id, field, value) {
  const device = bulkDevices.find(d => d.id === id);
  if (device) {
    device[field] = value;
    updateBulkSummary();
    if (window.ElosFieldMemory && FM_BULK_FIELDS.includes(field) && FM_KEY[field]) {
      window.ElosFieldMemory.remember(FM_KEY[field], value);
    }
  }
}
window.updateBulkDevice = updateBulkDevice;

function renderBulkDevicesList() {
  const container = document.getElementById('bulkDevicesList');
  if (!container) return;

  if (bulkDevices.length === 0) {
    container.innerHTML = '<div class="empty-devices">اضغط "إضافة جهاز" للبدء</div>';
    updateBulkSummary();
    return;
  }

  container.innerHTML = bulkDevices.map((dev, idx) => {
    const showBattery = dev.type === 'Apple';
    // الرام لأي شركة غير Apple — بما فيها "أخرى" (غالباً أندرويد)
    const showRam = dev.type && dev.type !== 'Apple';
    const showCustomType = dev.type === 'Other';
    // 🧵 نشاط تاني غير الموبايل: ماركاته، نوع الماكينة والخيوط بدل المساحة والرام
    const _ind = window.ELOS_INDUSTRY && ELOS_INDUSTRY.current() !== 'phones' ? ELOS_INDUSTRY : null;
    const _catOpts = _ind ? ((_ind.MACHINE_FIELDS || [])[0] || {}).options || [] : [];
    return `
    <div class="bulk-device-card">
      <div class="device-card-header">
        <span class="device-number">${_ind ? '🧵 ماكينة' : '📱 جهاز'} ${idx + 1}</span>
        <button type="button" class="btn-remove-device" onclick="removeBulkDevice(${dev.id})">🗑️</button>
      </div>
      <div class="device-card-body">
        <!-- Row 1: Company, Custom Type / Model, Storage, Color -->
        <div class="device-row">
          <select class="form-select" onchange="updateBulkDevice(${dev.id}, 'type', this.value); renderBulkDevicesList();">
            <option value="">${_ind ? '🧵' : '📱'} الشركة</option>
            ${_ind ? _ind.brands().map(b => `<option value="${b}" ${dev.type === b ? 'selected' : ''}>${b}</option>`).join('') : `
            <option value="Apple" ${dev.type === 'Apple' ? 'selected' : ''}>Apple</option>
            <option value="Samsung" ${dev.type === 'Samsung' ? 'selected' : ''}>Samsung</option>
            <option value="Oppo" ${dev.type === 'Oppo' ? 'selected' : ''}>Oppo</option>
            <option value="Xiaomi" ${dev.type === 'Xiaomi' ? 'selected' : ''}>Xiaomi</option>
            <option value="Huawei" ${dev.type === 'Huawei' ? 'selected' : ''}>Huawei</option>
            <option value="Realme" ${dev.type === 'Realme' ? 'selected' : ''}>Realme</option>
            <option value="Vivo" ${dev.type === 'Vivo' ? 'selected' : ''}>Vivo</option>`}
            ${customBrandOptionsHTML(dev.type)}
            <option value="Other" ${dev.type === 'Other' ? 'selected' : ''}>أخرى</option>
          </select>
          ${showCustomType ? `<input type="text" class="form-input" value="${dev.customType || ''}" placeholder="🏷️ اسم الشركة *" onchange="updateBulkDevice(${dev.id}, 'customType', this.value)">` : ''}
          <input type="text" class="form-input" list="fm-dl-purchase-device-model" value="${dev.model}" placeholder="📲 الموديل *" onchange="updateBulkDevice(${dev.id}, 'model', this.value)">
          ${_ind ? `
          <select class="form-select" onchange="updateBulkDevice(${dev.id}, 'machine_category', this.value)">
            <option value="">🧵 نوع الماكينة</option>
            ${_catOpts.map(o => `<option value="${o}" ${dev.machine_category === o ? 'selected' : ''}>${o}</option>`).join('')}
          </select>
          <input type="number" class="form-input" value="${dev.thread_count || ''}" min="1" max="20" placeholder="🧶 الخيوط" onchange="updateBulkDevice(${dev.id}, 'thread_count', this.value)">
          ` : ''}
          <select class="form-select" data-industry-only="phones" onchange="updateBulkDevice(${dev.id}, 'storage', this.value)">
            <option value="">💾 المساحة</option>
            <option value="32GB" ${dev.storage === '32GB' ? 'selected' : ''}>32GB</option>
            <option value="64GB" ${dev.storage === '64GB' ? 'selected' : ''}>64GB</option>
            <option value="128GB" ${dev.storage === '128GB' ? 'selected' : ''}>128GB</option>
            <option value="256GB" ${dev.storage === '256GB' ? 'selected' : ''}>256GB</option>
            <option value="512GB" ${dev.storage === '512GB' ? 'selected' : ''}>512GB</option>
            <option value="1TB" ${dev.storage === '1TB' ? 'selected' : ''}>1TB</option>
          </select>
          ${showRam && !_ind ? `
          <select class="form-select" onchange="updateBulkDevice(${dev.id}, 'ram', this.value)">
            <option value="">🧠 الرام</option>
            <option value="2GB" ${dev.ram === '2GB' ? 'selected' : ''}>2GB</option>
            <option value="3GB" ${dev.ram === '3GB' ? 'selected' : ''}>3GB</option>
            <option value="4GB" ${dev.ram === '4GB' ? 'selected' : ''}>4GB</option>
            <option value="6GB" ${dev.ram === '6GB' ? 'selected' : ''}>6GB</option>
            <option value="8GB" ${dev.ram === '8GB' ? 'selected' : ''}>8GB</option>
            <option value="12GB" ${dev.ram === '12GB' ? 'selected' : ''}>12GB</option>
            <option value="16GB" ${dev.ram === '16GB' ? 'selected' : ''}>16GB</option>
          </select>
          ` : ''}
          <input type="text" class="form-input" list="fm-dl-purchase-device-color" value="${dev.color || ''}" placeholder="🎨 اللون" onchange="updateBulkDevice(${dev.id}, 'color', this.value)">
        </div>
        <!-- Row 2: Condition, Box, Battery (for Apple), IMEI -->
        <div class="device-row">
          <select class="form-select" onchange="updateBulkDevice(${dev.id}, 'condition', this.value); renderBulkDevicesList();">
            <option value="new" ${dev.condition === 'new' ? 'selected' : ''}>⚙️ جديد</option>
            <option value="like_new" ${dev.condition === 'like_new' ? 'selected' : ''}>⚙️ كالجديد</option>
            <option value="used" ${dev.condition === 'used' ? 'selected' : ''}>⚙️ مستعمل</option>
            <option value="faulty" ${dev.condition === 'faulty' ? 'selected' : ''}>⚙️ عاطل</option>
          </select>
          <select class="form-select" onchange="updateBulkDevice(${dev.id}, 'box', this.value)">
            <option value="without_box" ${dev.box === 'without_box' ? 'selected' : ''}>📦 بدون علبة</option>
            <option value="with_box" ${dev.box === 'with_box' ? 'selected' : ''}>📦 بعلبة</option>
          </select>
          ${showBattery ? `<input type="number" class="form-input" value="${dev.battery || ''}" min="0" max="100" placeholder="🔋 البطارية %" onchange="updateBulkDevice(${dev.id}, 'battery', this.value)">` : ''}
          ${showBattery && dev.condition !== 'new' ? `<input type="number" class="form-input" value="${dev.cycles ?? ''}" min="0" max="9999" step="1" placeholder="🔁 دورات الشحن" title="عدد دورات الشحن (اختياري)" onchange="updateBulkDevice(${dev.id}, 'cycles', this.value)">` : ''}
          <input type="text" class="form-input" value="${dev.imei1 || ''}" placeholder="${_ind ? '🔢 المسلسل' : '🔢 IMEI 1'}" style="font-family:monospace;" onchange="updateBulkDevice(${dev.id}, 'imei1', this.value)">
          <input type="text" class="form-input" value="${dev.imei2 || ''}" placeholder="${_ind ? '🔢 مسلسل 2' : '🔢 IMEI 2'}" style="font-family:monospace;" onchange="updateBulkDevice(${dev.id}, 'imei2', this.value)">
        </div>
        <!-- Row 3: Cost, Expected Price, Tax -->
        <div class="device-row">
          <input type="number" class="form-input bd-cost" value="${dev.cost || ''}" placeholder="💵 التكلفة *" min="0" step="0.01" onchange="updateBulkDevice(${dev.id}, 'cost', parseFloat(this.value) || 0)" style="flex:1.5;">
          <input type="number" class="form-input bd-price" value="${dev.price || ''}" placeholder="🏷️ سعر البيع المتوقع *" min="0" step="0.01" onchange="updateBulkDevice(${dev.id}, 'price', parseFloat(this.value) || 0)" style="flex:1.5;">
          <input type="number" class="form-input" value="${dev.wholesale || ''}" placeholder="🏷️ سعر الجملة" min="0" step="0.01" onchange="updateBulkDevice(${dev.id}, 'wholesale', parseFloat(this.value) || 0)">
          <input type="number" class="form-input" data-country-only="EG" data-industry-only="phones" value="${dev.tax || ''}" placeholder="🏛️ ضريبة NTRA" min="0" step="0.01" onchange="updateBulkDevice(${dev.id}, 'tax', parseFloat(this.value) || 0)">
        </div>
      </div>
    </div>
  `;}).join('');

  updateBulkSummary();
}

function updateBulkSummary() {
  const count = bulkDevices.length;
  const devicesCost = bulkDevices.reduce((sum, d) => sum + (parseFloat(d.cost) || 0), 0);
  const totalTax = bulkDevices.reduce((sum, d) => sum + (parseFloat(d.tax) || 0), 0);
  const bulkFees = parseFloat(document.getElementById('bulkDeviceAdditionalFees')?.value) || 0;
  const totalCost = devicesCost + bulkFees;
  const paidNow = parseFloat(document.getElementById('bulkPaidNow')?.value) || 0;
  const remaining = totalCost - paidNow;

  // إظهار/إخفاء خيارات الرسوم
  const feesRow = document.getElementById('bulkDeviceFeesOptionsRow');
  if (feesRow) feesRow.style.display = bulkFees > 0 ? 'block' : 'none';

  const el = (id) => document.getElementById(id);
  if (el('summaryBulkCount')) el('summaryBulkCount').textContent = count;
  if (el('summaryBulkTax')) el('summaryBulkTax').textContent = fmt(totalTax) + ' (منفصلة)';
  if (el('summaryBulkPaid')) {
    el('summaryBulkPaid').textContent = fmt(paidNow);
    el('summaryBulkPaid').style.color = paidNow > 0 ? 'var(--success)' : 'var(--text-secondary)';
  }
  if (el('summaryBulkRemaining')) {
    el('summaryBulkRemaining').textContent = fmt(remaining);
    el('summaryBulkRemaining').style.color = remaining > 0 ? 'var(--warning)' : 'var(--success)';
  }
  if (el('summaryBulkTotal')) el('summaryBulkTotal').textContent = fmt(totalCost) + ' ج.م';
}

// ═══════════════════════════════════════════════════════════════
// 💾 HANDLE QUICK DEVICE SUBMIT (NEW)
// ═══════════════════════════════════════════════════════════════
async function handleQuickDeviceSubmit(e) {
  e.preventDefault();

  // ═══════════════════════════════════════════════════════════════
  // 🔒 DOUBLE-SUBMIT PROTECTION - منع تكرار التوريد
  // ═══════════════════════════════════════════════════════════════
  if (isQuickPurchaseSubmitting) {
    Logger.warn('[QUICK PURCHASE] Submit already in progress, ignoring duplicate request');
    showToast('جاري حفظ التوريد... انتظر لحظة', 'warning');
    return;
  }

  isQuickPurchaseSubmitting = true;

  // الحصول على زر الحفظ وتعطيله
  const submitBtn = document.querySelector('#quickPurchaseModal .btn-primary, #quickPurchaseModal button[type="submit"]');
  const originalBtnText = submitBtn?.textContent || 'حفظ';
  if (submitBtn) {
    submitBtn.disabled = true;
    submitBtn.textContent = '⏳ جاري الحفظ...';
    submitBtn.style.opacity = '0.7';
  }

  try {
    // ═══════════════════════════════════════════════════════════════
    // ✅ VALIDATION - التحقق من الحقول المطلوبة
    // ═══════════════════════════════════════════════════════════════
    let deviceType = document.getElementById('quickDeviceType').value;
    if (!deviceType) throw new Error('يجب اختيار الشركة');
    // 📎 حدود الصور قبل ما الجهاز يتسجل (لو الصور اترفضت بعد التسجيل بيحصل تراجع)
    const quickPhotos = (window.ElosPurchasePhotos ? ElosPurchasePhotos.get('quick') : []);
    const quickPhotoErr = quickPhotos.length ? ElosPurchasePhotos.check(quickPhotos) : null;
    if (quickPhotoErr) throw new Error(quickPhotoErr);

    if (deviceType === 'Other') {
      deviceType = document.getElementById('quickCustomType')?.value?.trim() || '';
      if (!deviceType) throw new Error('يجب كتابة اسم الشركة');
      rememberCustomBrand(deviceType);
    }

    const model = document.getElementById('quickDeviceModel').value.trim();
    if (!model) throw new Error('الموديل مطلوب');

    const cost = parseFloat(document.getElementById('quickCost').value) || 0;
    if (cost <= 0) throw new Error('تكلفة الشراء مطلوبة ويجب أن تكون أكبر من صفر');

    const expectedPrice = parseFloat(document.getElementById('quickExpectedPrice').value) || 0;
    if (expectedPrice <= 0) throw new Error('سعر البيع المتوقع مطلوب');

    // ═══════════════════════════════════════════════════════════════
    // 💰 PAYMENT VALIDATION - التحقق من المبلغ المدفوع
    // ═══════════════════════════════════════════════════════════════
    const paidNowInput = document.getElementById('quickPaidNow');
    const paymentMethod = document.getElementById('quickPaymentMethod').value;
    let paidNow = parseFloat(paidNowInput?.value) || 0;

    // لو طريقة الدفع مش آجل ومحدش كتب المبلغ المدفوع
    if (paymentMethod !== 'credit' && paidNow === 0) {
      const confirmNoPay = await showPaymentWarning(
        `تكلفة الجهاز: ${fmt(cost)} ج.م\n\n` +
        `هل تريد تسجيل التوريد بدون دفع أي مبلغ؟\n` +
        `سيتم تسجيل كامل المبلغ كمستحق للمورد.`,
        'quickPaidNow'
      );
      if (!confirmNoPay) {
        return; // المستخدم اختار الرجوع لإدخال المبلغ
      }
    }

    // ✅ الرسوم الإضافية
    const deviceAdditionalFees = parseFloat(document.getElementById('quickDeviceAdditionalFees')?.value) || 0;
    const deviceFeesMode = document.querySelector('input[name="quickDeviceFeesMode"]:checked')?.value || 'total';
    const totalCost = cost + deviceAdditionalFees;
    const effectiveCost = (deviceAdditionalFees > 0 && deviceFeesMode === 'distribute') ? totalCost : cost;

    // التحقق من أن المبلغ المدفوع لا يتجاوز التكلفة
    if (paidNow > totalCost) {
      throw new Error(`المبلغ المدفوع (${fmt(paidNow)}) أكبر من التكلفة (${fmt(totalCost)})`);
    }
    const quickPartyMsg = partyRequiredForDebtMsg(totalCost, paidNow,
      document.getElementById('quickSupplierId')?.value, document.getElementById('quickPartyName')?.value);
    if (quickPartyMsg) throw new Error(quickPartyMsg);

    // الضريبة منفصلة - من تفاصيل الجهاز مش من التكلفة
    const ntraTax = parseFloat(document.getElementById('quickNtraTax').value) || 0;

    // Build device object - استخدام نفس أسماء الحقول الموجودة في المخزن
    const boxValue = document.getElementById('quickBox').value;
    const warehouseId = document.getElementById('quickWarehouseId')?.value || null;
    const device = {
      type: deviceType,
      model: model,
      storage: document.getElementById('quickDeviceStorage').value,
      ram: document.getElementById('quickDeviceRam').value,
      color: document.getElementById('quickDeviceColor').value,
      condition: document.getElementById('quickDeviceCondition').value,
      battery_health: document.getElementById('quickBattery')?.value || '',
      battery_cycles: document.getElementById('quickCycles')?.value || '', // 🔁 M187
      has_box: boxValue === 'with_box',
      imei1: document.getElementById('quickImei1').value.trim(),
      imei2: document.getElementById('quickImei2').value.trim(),
      purchase_cost: effectiveCost,
      expected_price: expectedPrice,
      wholesale_price: parseFloat(document.getElementById('quickWholesalePrice')?.value) || 0,
      ntra_tax: ntraTax,
      warehouse_id: warehouseId ? Number(warehouseId) : null,
      notes: document.getElementById('quickNotes').value,
      location: document.getElementById('quickLocation')?.value?.trim() || '',
      // 📊 باركود يدوي لو المستخدم اختاره — السيرفر (`inventory-add`) بيفحص
      //    تفرّده ويستخدمه، وبيولّد واحد تلقائي لو فاضي.
      short_code: quickManualBarcode(),
      additional_fees: deviceAdditionalFees,
      distribute_fees: deviceFeesMode === 'distribute',
      // 🧵 خانات الماكينة — {} في الموبايل
      ...(window.ELOS_INDUSTRY ? ELOS_INDUSTRY.readMachineFields('quick') : {})
    };
    
    Logger.log('[DEVICE] Sending to inventory:', device);

    // 🚫 نفس الرقم في الخانتين
    if (device.imei1 && device.imei2 && device.imei1.trim() === device.imei2.trim()) {
      throw new Error('IMEI 1 و IMEI 2 متطابقين — راجع الأرقام');
    }

    // ═══════════════════════════════════════════════════════════════
    // 🚫 IMEI CHECK - التحقق من IMEI قبل الإضافة
    // ═══════════════════════════════════════════════════════════════
    if (device.imei1 && device.imei1.length >= 10) {
      try {
        const checkRes = await fetch(`elos-db://check-imei/${device.imei1}`);
        const checkData = await checkRes.json();

        if (checkData.warnings && checkData.warnings.length > 0) {
          let warningMessages = checkData.warnings.map(w => {
            if (w.type === 'blacklist') {
              return `🚫 تحذير خطير!\n${w.message}\nالسبب: ${w.reason}\nالمالك: ${w.owner || '-'}\nالتواصل: ${w.phone || '-'}`;
            } else if (w.type === 'duplicate') {
              return `⚠️ ${w.message}\n${w.device}`;
            }
            return w.message;
          }).join('\n\n');

          // ✅ استخدام showConfirm بدلاً من confirm لتجنب تجمد الـ inputs
          const proceed = await showConfirm(warningMessages + '\n\nهل تريد المتابعة رغم ذلك؟', 'متابعة', 'إلغاء', 'warning');
          if (!proceed) {
            showToast('تم إلغاء التوريد', 'info');
            return;
          }
        }
      } catch (e) {
        Logger.warn('[IMEI CHECK] Error:', e);
      }
    }

    if (device.imei2 && device.imei2.length >= 10 && device.imei2 !== device.imei1) {
      try {
        const checkRes = await fetch(`elos-db://check-imei/${device.imei2}`);
        const checkData = await checkRes.json();

        if (checkData.warnings && checkData.warnings.length > 0) {
          let warningMessages = checkData.warnings.map(w => {
            if (w.type === 'blacklist') {
              return `🚫 تحذير خطير! (IMEI2)\n${w.message}\nالسبب: ${w.reason}\nالمالك: ${w.owner || '-'}\nالتواصل: ${w.phone || '-'}`;
            } else if (w.type === 'duplicate') {
              return `⚠️ ${w.message} (IMEI2)\n${w.device}`;
            }
            return w.message;
          }).join('\n\n');

          // ✅ استخدام showConfirm بدلاً من confirm لتجنب تجمد الـ inputs
          const proceed = await showConfirm(warningMessages + '\n\nهل تريد المتابعة رغم ذلك؟', 'متابعة', 'إلغاء', 'warning');
          if (!proceed) {
            showToast('تم إلغاء التوريد', 'info');
            return;
          }
        }
      } catch (e) {
        Logger.warn('[IMEI CHECK] Error:', e);
      }
    }

    // ⬆️ تحديد المورد اتنقل هنا قبل إضافة الجهاز: كان بيتحدد بعدها فالجهاز
    //    كان بيتخلق من غير مصدر ولا ربط بمورد، ويبان في نقطة البيع «إضافة
    //    يدوية» رغم إنه جه بفاتورة توريد.
    // Note: 'store' is converted to 'vendor' for database constraint
    let sourceType = document.getElementById('quickSourceType').value;
    if (sourceType === 'store') sourceType = 'vendor'; // DB constraint fix

    // الحصول على المورد المختار
    const supplierId = document.getElementById('quickSupplierId')?.value || null;
    // 🆕 مورد جديد + مطلوب تسجيله → نسجّله الأول ونربط التوريد بيه
    let effectiveSupplierId = supplierId ? Number(supplierId) : null;
    const registerSupplier = document.getElementById('quickRegisterSupplier')?.checked !== false;
    const quickPartyNameVal = document.getElementById('quickPartyName')?.value || '';
    if (!effectiveSupplierId && registerSupplier && quickPartyNameVal.trim() && sourceType === 'vendor') {
      // فشل التسجيل مايوقفش الفاتورة — السيرفر بيسجّل المورد تلقائياً لو فيه مستحقات
      try { effectiveSupplierId = await ensureSupplierRegistered(quickPartyNameVal, document.getElementById('quickPartyPhone')?.value || ''); }
      catch (e) { Logger.warn('[QUICK] Supplier registration failed:', e); showToast('⚠️ تعذّر تسجيل المورد — لو فيه مستحقات هيتسجل تلقائياً', 'warning'); }
    }

    // 🏷️ مصدر الجهاز نفسه — عشان بطاقة نقطة البيع وتاريخ الجهاز
    device.source = sourceType === 'customer' ? 'customer_purchase' : 'purchase';
    device.source_name = quickPartyNameVal.trim() || null;
    device.supplier_id = effectiveSupplierId;

    // Add device to inventory
    const deviceRes = await fetch('elos-db://inventory-add', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(device)
    });

    if (!deviceRes.ok) throw new Error(await deviceRes.text());
    const deviceResult = await deviceRes.json();

    // Create purchase record - التكلفة بدون الضريبة
    // paidNow تم تعريفها في validation section
    const remainingAmount = totalCost - paidNow;
    
    // ✅ الحصول على المحفظة المختارة للدفع (wallet_id و wallet_type)
    const walletType = document.getElementById('quickWalletType')?.value || 'cash';
    const walletSelect = document.getElementById('quickWalletSelect');
    const walletId = (walletSelect && walletSelect.value && paymentMethod !== 'credit') 
      ? parseInt(walletSelect.value) : null;

    const purchase = {
      device_id: deviceResult.id,
      device_type: deviceType,
      device_model: model,
      device_color: device.color,
      device_storage: device.storage,
      device_condition: device.condition,
      battery_health: device.battery_health,
      battery_cycles: device.battery_cycles,
      has_box: device.has_box ? 'with_box' : 'without_box',
      imei1: device.imei1,
      imei2: device.imei2,
      source_type: sourceType,
      supplier_id: effectiveSupplierId,
      party_name: document.getElementById('quickPartyName')?.value || '',
      party_phone: document.getElementById('quickPartyPhone')?.value || '',
      total_cost: totalCost,
      ntra_tax: ntraTax,
      expected_price: expectedPrice,
      paid_now: paidNow,
      remaining_amount: remainingAmount, // المبلغ المتبقي للمورد
      payment_method: paymentMethod,
      wallet_type: paymentMethod !== 'credit' ? walletType : null,
      wallet_id: paymentMethod !== 'credit' ? walletId : null,
      warehouse_id: warehouseId ? Number(warehouseId) : null,
      notes: deviceAdditionalFees > 0 ? `${device.notes || ''} (رسوم إضافية: ${fmt(deviceAdditionalFees)} ج.م)`.trim() : device.notes,
      purchase_type: 'quick',
      additional_fees: deviceAdditionalFees,
      distribute_fees: deviceFeesMode === 'distribute',
      ...(quickPhotos.length ? { attachments: quickPhotos } : {}), // 📎 صور بطاقة البائع
      // 🧵 خانات الماكينة في سجل الشراء (فاضية في الموبايل)
      ...(window.ELOS_INDUSTRY ? ELOS_INDUSTRY.readMachineFields('quick') : {})
    };
    
    Logger.log('[PURCHASE] Sending purchase data:', purchase);
    
    const purchaseRes = await fetch('elos-db://purchase-add', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(purchase)
    });

    if (!purchaseRes.ok) {
      const errText = await purchaseRes.text();
      let errMsg = errText;
      try { const j = JSON.parse(errText); errMsg = j.error || j.message || errText; } catch (e) {}
      // تراجع: حذف الجهاز المُضاف لأن تسجيل التوريد فشل (تجنب تكرار IMEI عند إعادة المحاولة)
      try {
        const del = await fetch('elos-db://delete-device', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ id: deviceResult.id })
        });
        if (del.ok) Logger.log('[QUICK] Rollback: device deleted after purchase-add failure');
        else Logger.warn('[QUICK] Rollback delete-device failed:', await del.text());
      } catch (e) { Logger.warn('[QUICK] Rollback delete-device error:', e); }
      throw new Error(errMsg);
    }

    const purchaseResult = await purchaseRes.json();
    
    // عرض تحذير الرصيد لو موجود
    if (purchaseResult.balanceWarning) {
      showToast(`⚠️ ${purchaseResult.balanceWarning}`, 'warning', 5000);
    }
    
    // عرض رسالة المستحق للمورد
    if (purchaseResult.supplierDebt > 0) {
      const partyName = document.getElementById('quickPartyName')?.value || 'المورد';
      showToast(`💳 تم تسجيل ${fmt(purchaseResult.supplierDebt)} ج.م مستحق لـ "${partyName}"`, 'info', 4000);
    }

    syncAfterWrite('purchases');
    showToast(`✅ تم توريد "${deviceType} ${model}" بنجاح`, 'success');
    closeQuickPurchaseModal();
    await loadPurchases();

    // 🧾 مودال واحد: الفاتورة (من سجل التوريد نفسه: رقم PU والمدفوع الفعلي) + الباركود
    {
      const rec = (allPurchases || []).find(x => String(x.device_id) === String(deviceResult.id));
      const cost = rec ? (Number(rec.total_cost) || 0) : 0;
      const invoiceOpts = rec ? {
        invoiceNumber: 'PU-' + rec.id,
        partyLabel: rec.source_type === 'customer' ? 'البائع (عميل)' : 'المورد',
        partyName: rec.party_name || rec.supplier_name || '',
        partyPhone: rec.party_phone || '',
        items: [devicePrintLine(rec.device_type || deviceType, rec.device_model || model,
          { storage: rec.device_storage, color: rec.device_color, condition: rec.device_condition, imei1: rec.imei1 }, cost)],
        total: cost,
        paid: Number(rec.paid_now) || 0,
        paymentMethod: purchasePayMethodLabel(rec),
        notes: rec.notes || ''
      } : null;

      const extra = [];
      if (typeof showBarcodePreviewModal === 'function') {
        // short_code الجديد (6 أرقام) من نتيجة الإضافة
        const shortCode = deviceResult.short_code || deviceResult.shortCode || '';
        const deviceForBarcode = {
          id: deviceResult.id,
          type: deviceType,
          model: model,
          storage: device.storage,
          ram: device.ram || '',
          color: device.color,
          condition: device.condition,
          battery_health: device.battery_health || '',
          battery_cycles: device.battery_cycles || '',
          short_code: shortCode,
          expected_price: expectedPrice
        };
        extra.push({ icon: '🏷️', label: 'طباعة باركود الجهاز',
          hint: [`${deviceType} ${model}`, device.storage, device.color, shortCode ? 'كود: ' + shortCode : ''].filter(Boolean).join(' • '),
          run: () => showBarcodePreviewModal(deviceForBarcode, 'device') });
      }
      await openPostPurchaseActions(invoiceOpts, extra);
    }

  } catch (error) {
    Logger.error('[QUICK DEVICE] Error:', error);
    showToast(error.message, 'error');
  } finally {
    // ═══════════════════════════════════════════════════════════════
    // 🔓 إعادة تفعيل الزر وإزالة حماية التكرار
    // ═══════════════════════════════════════════════════════════════
    isQuickPurchaseSubmitting = false;
    const submitBtn = document.querySelector('#quickPurchaseModal .btn-primary, #quickPurchaseModal button[type="submit"]');
    if (submitBtn) {
      submitBtn.disabled = false;
      submitBtn.textContent = '💾 حفظ التوريد';
      submitBtn.style.opacity = '1';
    }
  }
}
window.handleQuickDeviceSubmit = handleQuickDeviceSubmit;

// ═══════════════════════════════════════════════════════════════
// 💾 HANDLE BULK DEVICE SUBMIT (NEW)
// ═══════════════════════════════════════════════════════════════
async function handleBulkDeviceSubmit(e) {
  e.preventDefault();

  // ═══════════════════════════════════════════════════════════════
  // 🔒 DOUBLE-SUBMIT PROTECTION - منع تكرار التوريد المتعدد
  // ═══════════════════════════════════════════════════════════════
  if (isBulkPurchaseSubmitting) {
    Logger.warn('[BULK PURCHASE] Submit already in progress, ignoring duplicate request');
    showToast('جاري حفظ التوريد... انتظر لحظة', 'warning');
    return;
  }

  isBulkPurchaseSubmitting = true;

  // الحصول على زر الحفظ وتعطيله
  const submitBtn = document.querySelector('#bulkPurchaseModal .btn-primary, #bulkPurchaseModal button[type="submit"]');
  const originalBtnText = submitBtn?.textContent || 'حفظ';
  if (submitBtn) {
    submitBtn.disabled = true;
    submitBtn.textContent = '⏳ جاري الحفظ...';
    submitBtn.style.opacity = '0.7';
  }

  // ⚠️ لازم يتعرّفوا قبل الـ try: الـ catch بيستخدم savedCount — لما كان معرّف
  // جوّه الـ try كان أي خطأ validation بيرمي ReferenceError جوّه الـ catch نفسه
  // فمفيش أي رسالة بتظهر للمستخدم (الحفظ "مش بيعمل حاجة")
  let savedCount = 0;
  let failedCount = 0;
  let firstFailureMsg = null;

  try {
    // ═══════════════════════════════════════════════════════════════
    // ✅ VALIDATION - التحقق من الأجهزة المضافة
    // ═══════════════════════════════════════════════════════════════
    if (bulkDevices.length === 0) throw new Error('يجب إضافة جهاز واحد على الأقل');
    // 📎 حدود الصور قبل ما أي جهاز يتسجل
    const bulkPhotos = (window.ElosPurchasePhotos ? ElosPurchasePhotos.get('bulk') : []);
    const bulkPhotoErr = bulkPhotos.length ? ElosPurchasePhotos.check(bulkPhotos) : null;
    if (bulkPhotoErr) throw new Error(bulkPhotoErr);

    // التحقق من صحة بيانات كل جهاز
    for (let i = 0; i < bulkDevices.length; i++) {
      const dev = bulkDevices[i];
      if (!dev.type) throw new Error(`جهاز ${i + 1}: يجب اختيار الشركة`);
      if (dev.type === 'Other' && !dev.customType) throw new Error(`جهاز ${i + 1}: يجب كتابة اسم الشركة`);
      if (!dev.model) throw new Error(`جهاز ${i + 1}: يجب إدخال الموديل`);
      if (!dev.cost || parseFloat(dev.cost) <= 0) throw new Error(`جهاز ${i + 1}: يجب إدخال تكلفة الشراء`);
      if (!dev.price || parseFloat(dev.price) <= 0) throw new Error(`جهاز ${i + 1}: يجب إدخال سعر البيع المتوقع`);
    }

    // 🚫 نفس الـ IMEI مرتين في نفس الفاتورة — قبل ما نبدأ نسجل أي جهاز
    const imeiDupMsg = findInvoiceImeiDup(bulkDevices);
    if (imeiDupMsg) throw new Error('🚫 ' + imeiDupMsg);

    const supplierId = document.getElementById('bulkSupplierId')?.value || null;
    const supplierName = document.getElementById('bulkSupplierName')?.value || '';
    const supplierPhone = document.getElementById('bulkSupplierPhone')?.value || '';
    const paymentMethod = document.getElementById('bulkPaymentMethod')?.value || 'cash';
    const walletType = document.getElementById('bulkWalletType')?.value || 'cash';
    // ✅ قراءة المحفظة المحددة (كان ناقص وبيسبب خطأ غير معروف)
    const walletSelect = document.getElementById('bulkWalletSelect');
    const walletId = (walletSelect?.value && paymentMethod !== 'credit') ? parseInt(walletSelect.value) : null;

    // ✅ الرسوم الإضافية — لازم تتقري قبل فحص المدفوع، لأن الإجمالي الحقيقي شاملها
    const bulkAdditionalFees = parseFloat(document.getElementById('bulkDeviceAdditionalFees')?.value) || 0;
    const bulkFeesMode = document.querySelector('input[name="bulkDeviceFeesMode"]:checked')?.value || 'total';
    const validDeviceCount = bulkDevices.filter(d => d.model && !d._savedToInventory).length;
    const feePerDevice = (bulkAdditionalFees > 0 && bulkFeesMode === 'distribute' && validDeviceCount > 0)
      ? elosRound((bulkAdditionalFees / validDeviceCount)) : 0;

    // حساب إجمالي التكلفة أولاً
    let totalCost = 0;
    for (const dev of bulkDevices) {
      if (!dev.model) continue;
      totalCost += parseFloat(dev.cost) || 0;
    }
    // ⚠️ الإجمالي الفعلي شامل رسوم الشحن — الملخص في الواجهة بيعرضه شاملها،
    // فالمقارنات لازم تبقى عليه (قبل كده دفع الإجمالي شامل الشحن كان بيترفض)
    const totalWithFees = totalCost + bulkAdditionalFees;

    // ═══════════════════════════════════════════════════════════════
    // 💰 PAYMENT VALIDATION - التحقق من المبلغ المدفوع
    // ═══════════════════════════════════════════════════════════════
    const paidNowInput = document.getElementById('bulkPaidNow');
    let totalPaid = parseFloat(paidNowInput?.value) || 0;

    // لو طريقة الدفع مش آجل ومحدش كتب المبلغ المدفوع
    if (paymentMethod !== 'credit' && totalPaid === 0) {
      const confirmNoPay = await showPaymentWarning(
        `إجمالي الفاتورة: ${fmt(totalWithFees)} ج.م\n` +
        `عدد الأجهزة: ${bulkDevices.length}\n\n` +
        `هل تريد تسجيل التوريد بدون دفع أي مبلغ؟\n` +
        `سيتم تسجيل كامل المبلغ كمستحق للمورد.`,
        'bulkPaidNow'
      );
      if (!confirmNoPay) {
        return; // المستخدم اختار الرجوع لإدخال المبلغ
      }
    }

    // التحقق من أن المبلغ المدفوع لا يتجاوز التكلفة (شاملة الرسوم)
    if (totalPaid > totalWithFees) {
      throw new Error(`المبلغ المدفوع (${fmt(totalPaid)}) أكبر من إجمالي التكلفة شاملة الرسوم (${fmt(totalWithFees)})`);
    }
    const partyMsg = partyRequiredForDebtMsg(totalWithFees, totalPaid, supplierId, supplierName);
    if (partyMsg) throw new Error(partyMsg);

    // 🆕 مورد جديد (مش مختار من القائمة) + مطلوب تسجيله → نسجّله الأول
    // وكل صفوف الفاتورة تتربط بيه (زي "حفظ كعميل جديد" في نقطة البيع)
    let effectiveSupplierId = supplierId ? Number(supplierId) : null;
    const registerSupplier = document.getElementById('bulkRegisterSupplier')?.checked !== false;
    if (!effectiveSupplierId && registerSupplier && supplierName.trim()) {
      // فشل التسجيل مايوقفش الفاتورة — السيرفر بيسجّل المورد تلقائياً لو فيه مستحقات
      try { effectiveSupplierId = await ensureSupplierRegistered(supplierName, supplierPhone); }
      catch (e) { Logger.warn('[BULK] Supplier registration failed:', e); showToast('⚠️ تعذّر تسجيل المورد — لو فيه مستحقات هيتسجل تلقائياً', 'warning'); }
    }

    let totalSupplierDebt = 0;
    let balanceWarning = null;
    const savedDevicesForBarcode = []; // لتخزين الأجهزة المحفوظة للباركود
    const savedDeviceIds = []; // ✅ تتبع الأجهزة المحفوظة لمنع التكرار

    // Get warehouse ID from modal (مرة واحدة بس مش جوا الـ loop)
    const warehouseId = document.getElementById('bulkWarehouseId')?.value || null;

    // 🚚 وضع "إضافة على الإجمالي": الرسوم بتتسجل على أول صف توريد في الفاتورة
    // (عشان تدخل حسابات المحفظة ومستحقات المورد بدل ما كانت بتضيع تماماً)
    let invoiceFeesPending = (bulkAdditionalFees > 0 && bulkFeesMode !== 'distribute') ? bulkAdditionalFees : 0;

    // ✏️ وضع التعديل: طلب واحد ذرّي (purchase-edit) بيعدّل الأجهزة والتوريد في
    //    مكانهم — نفس الجهاز ونفس الباركود، والفرق قيود على المورد والخزنة.
    //    قبل كده: عكس الفاتورة كلها (bulk-purchase-reverse) وإنشاء أجهزة جديدة
    //    بطلبات منفصلة — باركود جديد، ومش ذرّي، وممنوع لو جهاز واحد اتباع.
    if (window.__editingBulkInvoice) {
      await submitBulkInvoiceEdit({
        supplierId: effectiveSupplierId, supplierName, supplierPhone,
        paymentMethod, walletType, walletId, totalPaid, bulkAdditionalFees, totalWithFees
      });
      return;
    }

    // حفظ الأجهزة
    let isFirstDevice = true;
    let remainingBulkPayment = totalPaid;
    const printLines = []; // 🖨️ سطور فاتورة المشتريات للأجهزة اللي اتحفظت فعلاً
    const savedPurchaseIds = []; // أرقام صفوف التوريد → رقم الفاتورة PU-..
    for (let i = 0; i < bulkDevices.length; i++) {
      const dev = bulkDevices[i];
      if (!dev.model) continue;

      if (dev._savedToInventory) {
        Logger.warn(`[BULK PURCHASE] Device ${i + 1} already saved, skipping`);
        savedCount++;
        continue;
      }

      const cost = (parseFloat(dev.cost) || 0) + feePerDevice;
      const price = parseFloat(dev.price) || 0;
      const tax = parseFloat(dev.tax) || 0;

      // ✅ استخدام اسم الشركة المخصص إذا كان "أخرى"
      const deviceType = dev.type === 'Other' ? (dev.customType || 'Other') : dev.type;
      if (dev.type === 'Other' && dev.customType) rememberCustomBrand(dev.customType);

      const deviceRes = await fetch('elos-db://inventory-add', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          type: deviceType,
          model: dev.model,
          storage: dev.storage,
          ram: dev.ram,
          color: dev.color,
          condition: dev.condition,
          battery_health: dev.battery,
          battery_cycles: dev.cycles ?? '', // 🔁 M187 — السيرفر بيطبّق قاعدة أبل المستعمل
          has_box: dev.box === 'with_box',
          imei1: dev.imei1,
          imei2: dev.imei2,
          purchase_cost: cost,
          expected_price: price,
          wholesale_price: parseFloat(dev.wholesale) || 0,
          ntra_tax: tax,
          warehouse_id: warehouseId ? Number(warehouseId) : null,
          location: document.getElementById('bulkLocation')?.value?.trim() || '',
          // 🏷️ مصدر الجهاز + ربطه بالمورد (كان ناقص فالجهاز يبان «إضافة يدوية»)
          source: 'purchase',
          source_name: supplierName || null,
          supplier_id: effectiveSupplierId,
          // 🧵 خانات الماكينة من الصف (مش موجودة في الموبايل → مابتتبعتش)
          ...(dev.machine_category || dev.thread_count ? { machine_category: dev.machine_category || '', thread_count: dev.thread_count || '' } : {})
        })
      });

      if (!deviceRes.ok) {
        // ⚠️ كان بيتخطى في صمت — دلوقتي بنجمع الفشل ونبلّغ في الآخر
        failedCount++;
        if (!firstFailureMsg) {
          try { const t = await deviceRes.text(); const j = JSON.parse(t); firstFailureMsg = j.error || j.message || t; }
          catch (_) { firstFailureMsg = 'فشل إضافة الجهاز للمخزون'; }
        }
        continue;
      }
      const deviceResult = await deviceRes.json();

      // حفظ بيانات الجهاز للباركود - استخدام short_code الجديد (6 أرقام)
      const barcodeEntry = {
        id: deviceResult.id,
        type: deviceType,
        model: dev.model,
        storage: dev.storage,
        ram: dev.ram || '',
        color: dev.color,
        condition: dev.condition,
        battery_health: dev.battery || '',
        battery_cycles: dev.cycles ?? '',
        short_code: deviceResult.short_code || deviceResult.shortCode || '',
        expected_price: price
      };

      // 🚚 رسوم "على الإجمالي" بتتحمّل على أول صف توريد (مرة واحدة للفاتورة)
      const purchaseFee = invoiceFeesPending;
      invoiceFeesPending = 0;
      const rowCost = cost + purchaseFee;

      // توزيع المبلغ المدفوع على الأجهزة بالتناسب مع تكلفة كل جهاز (شاملة الرسوم)
      const devicePaid = Math.min(remainingBulkPayment, rowCost);
      remainingBulkPayment -= devicePaid;

      // Create purchase record
      const purchaseRes = await fetch('elos-db://purchase-add', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          device_id: deviceResult.id,
          device_type: deviceType,
          device_model: dev.model,
          device_storage: dev.storage,
          device_ram: dev.ram,
          device_color: dev.color,
          device_condition: dev.condition,
          battery_health: dev.battery,
          battery_cycles: dev.cycles ?? '',
          has_box: dev.box,
          imei1: dev.imei1,
          imei2: dev.imei2,
          source_type: 'vendor',
          supplier_id: effectiveSupplierId,
          party_name: supplierName,
          party_phone: supplierPhone,
          total_cost: rowCost,
          expected_price: price,
          ntra_tax: tax,
          paid_now: devicePaid, // توزيع المدفوع على كل جهاز
          payment_method: paymentMethod,
          wallet_type: paymentMethod !== 'credit' ? walletType : null,
          wallet_id: paymentMethod !== 'credit' ? walletId : null,
          warehouse_id: warehouseId ? Number(warehouseId) : null,
          notes: purchaseFee > 0 ? `(رسوم إضافية للفاتورة: ${fmt(purchaseFee)} ج.م)` : undefined,
          purchase_type: 'bulk',
          ...(dev.machine_category || dev.thread_count ? { machine_category: dev.machine_category || '', thread_count: dev.thread_count || '' } : {})
        })
      });

      if (purchaseRes.ok) {
        const result = await purchaseRes.json();
        if (result.balanceWarning && !balanceWarning) {
          balanceWarning = result.balanceWarning;
        }
        if (isFirstDevice && result.supplierDebt > 0) {
          totalSupplierDebt = result.supplierDebt;
        }
        isFirstDevice = false; // ✅ بعد أول جهاز ناجح
        if (result.id != null) savedPurchaseIds.push(result.id);
        savedCount++;
        // ✅ الجهاز «اتحفظ» بس لما الجهاز وسجل التوريد الاتنين ينجحوا — عشان
        //    إعادة المحاولة بعد خطأ متكررهوش
        dev._savedToInventory = true;
        dev._savedDeviceId = deviceResult.id;
        savedDevicesForBarcode.push(barcodeEntry);
        printLines.push(devicePrintLine(deviceType, dev.model,
          { storage: dev.storage, color: dev.color, condition: dev.condition, imei1: dev.imei1 }, rowCost));
      } else {
        // ⚠️ فشل تسجيل التوريد كان بيتعد "ناجح" في صمت — دلوقتي بنبلّغ
        failedCount++;
        if (!firstFailureMsg) {
          try { const t = await purchaseRes.text(); const j = JSON.parse(t); firstFailureMsg = j.error || j.message || t; }
          catch (_) { firstFailureMsg = 'فشل تسجيل التوريد'; }
        }
        // 🔙 تراجع: الجهاز كان بيفضل في المخزن من غير فاتورة (رصيد الخزنة مش
        //    كفاية مثلاً)، وإعادة المحاولة كانت بتتخطاه وتقول «تم» — زي التوريد
        //    السريع والمتعدد السريع: نمسح الجهاز اللي اتضاف
        remainingBulkPayment += devicePaid;
        invoiceFeesPending += purchaseFee;
        try {
          const del = await fetch('elos-db://delete-device', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ id: deviceResult.id })
          });
          if (!del.ok) {
            Logger.warn('[BULK] Rollback delete-device failed:', await del.text());
            firstFailureMsg += ' — والجهاز اتضاف للمخزن من غير فاتورة، امسحه يدوياً';
          }
        } catch (e) {
          Logger.warn('[BULK] Rollback delete-device error:', e);
          firstFailureMsg += ' — والجهاز اتضاف للمخزن من غير فاتورة، امسحه يدوياً';
        }
      }
    }

    // ⚠️ لو فيه أي فشل، نعرضه بوضوح (مع عدد اللي نجح)
    if (failedCount > 0) {
      if (savedCount === 0) throw new Error(firstFailureMsg || 'لم يتم حفظ أي جهاز');
      showToast(`⚠️ فشل حفظ ${failedCount} جهاز: ${firstFailureMsg || ''}`, 'error', 8000);
    }
    
    // 📎 الصور: نداء واحد بعد اللوب لكل أرقام التوريد. فشله مايلغيش التوريد (اتسجّل خلاص)
    let bulkPhotosFailed = false;
    if (bulkPhotos.length && savedPurchaseIds.length) {
      try { await ElosPurchasePhotos.save(savedPurchaseIds, bulkPhotos); }
      catch (pe) { Logger.warn('[BULK] purchase-attachments failed:', pe); bulkPhotosFailed = true; }
    }
    if (window.ElosPurchasePhotos) ElosPurchasePhotos.clear('bulk');

    // عرض التحذيرات والرسائل
    if (balanceWarning) {
      showToast(`⚠️ ${balanceWarning}`, 'warning', 5000);
    }
    if (bulkPhotosFailed) showToast('التوريد اتسجل بس الصور ما اتحفظتش، ضيفها من التفاصيل', 'warning', 8000);
    
    if (totalSupplierDebt > 0) {
      showToast(`💳 تم تسجيل ${fmt(totalSupplierDebt)} ج.م مستحق لـ "${supplierName}"`, 'info', 4000);
    }
    
    const wasEditing = !!window.__editingBulkInvoice;
    window.__editingBulkInvoice = null;
    syncAfterWrite('purchases');
    showToast(`✅ ${wasEditing ? 'تم تعديل الفاتورة' : 'تم توريد'} ${savedCount} جهاز بإجمالي ${fmt(totalWithFees)} ج.م`, 'success');
    if (!wasEditing && window.ElosDraft) ElosDraft.clear(BULK_DRAFT); // 📝 اتحفظت فعلاً
    closeBulkPurchaseModal();
    await loadPurchases();

    // 🧾 مودال واحد: الفاتورة + باركود الأجهزة
    {
      const printTotal = printLines.reduce((s, l) => s + l.total, 0);
      const printPaid = Math.max(0, totalPaid - remainingBulkPayment);
      const extra = [];
      if (savedDevicesForBarcode.length > 0 && typeof printBarcodeLabels === 'function') {
        extra.push({ icon: '🏷️', label: 'طباعة باركود الأجهزة', hint: `${savedDevicesForBarcode.length} جهاز`,
          run: () => printBarcodeLabels(savedDevicesForBarcode, { type: 'device' }) });
      }
      await openPostPurchaseActions({
        invoiceNumber: puInvoiceNumber(savedPurchaseIds),
        partyName: supplierName, partyPhone: supplierPhone,
        items: printLines, total: printTotal, paid: printPaid,
        paymentMethod: purchasePayMethodLabel({ total_cost: printTotal, paid_now: printPaid, payment_method: paymentMethod === 'credit' ? 'cash' : walletType }),
        notes: bulkAdditionalFees > 0 ? `شاملة رسوم إضافية ${fmt(bulkAdditionalFees)} ج.م` : ''
      }, extra);
    }

  } catch (error) {
    Logger.error('[BULK DEVICE] Error:', error);
    // ✅ رسالة واضحة لو بعض الأجهزة اتحفظت قبل الخطأ
    if (savedCount > 0) {
      showToast(`⚠️ تم حفظ ${savedCount} جهاز قبل الخطأ. اضغط حفظ مرة تانية لإكمال الباقي.\n${error.message}`, 'warning', 8000);
    } else {
      showToast(error.message, 'error');
    }
  } finally {
    // ═══════════════════════════════════════════════════════════════
    // 🔓 إعادة تفعيل الزر وإزالة حماية التكرار
    // ═══════════════════════════════════════════════════════════════
    isBulkPurchaseSubmitting = false;
    const submitBtn = document.querySelector('#bulkPurchaseModal .btn-primary, #bulkPurchaseModal button[type="submit"]');
    if (submitBtn) {
      submitBtn.disabled = false;
      submitBtn.textContent = '💾 حفظ التوريد';
      submitBtn.style.opacity = '1';
    }
  }
}
window.handleBulkDeviceSubmit = handleBulkDeviceSubmit;

// ═══════════════════════════════════════════════════════════════
// ✏️ EDIT BULK INVOICE - تعديل فاتورة جملة كاملة
//    يفتح مودال الجملة مملوءاً بأجهزة الفاتورة، وعند الحفظ يعكس
//    الفاتورة القديمة (ذرّياً) ثم ينشئ الجديدة. ممنوع لو أي جهاز مباع.
// ═══════════════════════════════════════════════════════════════
async function editBulkInvoice(purchaseIds) {
  try {
    const ids = (purchaseIds || []).map(x => parseInt(x, 10)).filter(Number.isFinite);
    if (!ids.length) { showToast('فاتورة غير صالحة', 'error'); return; }

    // جلب صفوف التوريد المطلوبة من البيانات المحمّلة
    const rows = ids.map(id => allPurchases.find(p => p.id === id || p.id === String(id))).filter(Boolean);
    if (rows.length !== ids.length) { showToast('بعض بيانات الفاتورة غير متوفرة، حدّث الصفحة', 'error'); return; }

    // 🛡️ شراء من زبون/استبدال اتدفع من الدرج — مالوش تعديل من هنا
    if (rows.some(r => r.source_type === 'customer' || ['customer', 'trade_in', 'mobile'].includes(r.purchase_type))) {
      showToast('شراء الأجهزة من الزبون/الاستبدال مابيتعدّلش من فاتورة المورد', 'error');
      return;
    }
    // الجهاز المباع بيفضل في الفاتورة وتكلفته بس اللي تتصحّح (السيرفر بيحرس برضه)
    const lockedCount = rows.filter(r => r.device_id && (r.device_status !== 'in_stock' || r.status === 'returned')).length;

    // جلب بيانات الأجهزة الكاملة (للرام وباقي الحقول الغير موجودة في صف التوريد)
    const devicesById = {};
    try {
      const inv = await fetch('elos-db://inventory?limit=100000').then(r => r.ok ? r.json() : []);
      const list = Array.isArray(inv) ? inv : (inv?.devices || inv?.data || []);
      for (const d of list) devicesById[d.id] = d;
    } catch (e) { /* نكمّل ببيانات صف التوريد */ }

    // افتح المودال (بيصفّر bulkDevices ويعيد ضبط العنوان والعلم)
    await openBulkPurchaseModal({ forEdit: true });

    // عنوان وضع التعديل
    const titleEl = document.querySelector('#bulkPurchaseModal .modal-title');
    if (titleEl) titleEl.textContent = rows.length > 1 ? '✏️ تعديل فاتورة جملة' : '✏️ تعديل توريد';
    // الرسوم اتحسبت جوه تكلفة كل صف وقت الإنشاء — في التعديل التكلفة بتتعدّل مباشرة
    const feesInput = document.getElementById('bulkDeviceAdditionalFees');
    if (feesInput) feesInput.value = '';

    // تعبئة المورد
    const supplierId = rows[0].supplier_id;
    const supplierSelect = document.getElementById('bulkSupplierId');
    if (supplierSelect && supplierId) {
      supplierSelect.value = String(supplierId);
      if (typeof handleBulkSupplierSelect === 'function') handleBulkSupplierSelect(supplierSelect);
    } else {
      const nameInput = document.getElementById('bulkSupplierName');
      if (nameInput) nameInput.value = rows[0].party_name || rows[0].supplier_name || '';
      const phoneInput = document.getElementById('bulkSupplierPhone');
      if (phoneInput) phoneInput.value = rows[0].party_phone || '';
    }

    // طريقة الدفع + المبلغ المدفوع (مجموع الدفعات)
    const totalPaid = rows.reduce((s, r) => s + (parseFloat(r.paid_now) || 0), 0);
    const paidInput = document.getElementById('bulkPaidNow');
    if (paidInput) paidInput.value = totalPaid > 0 ? totalPaid : '';
    const payMethodSel = document.getElementById('bulkPaymentMethod');
    if (payMethodSel) {
      payMethodSel.value = totalPaid === 0 ? 'credit' : (rows[0].payment_method || 'cash');
      if (typeof toggleWalletSelect === 'function') toggleWalletSelect('bulk');
    }

    // المخزن
    const whId = rows.find(r => r.device_warehouse_id)?.device_warehouse_id;
    const whSelect = document.getElementById('bulkWarehouseId');
    if (whSelect && whId) whSelect.value = String(whId);

    // تعبئة الأجهزة
    const knownTypes = ['Apple', 'Samsung', 'Oppo', 'Xiaomi', 'Huawei', 'Realme', 'Vivo']
      .concat(window.ELOS_INDUSTRY && ELOS_INDUSTRY.current() !== 'phones' ? ELOS_INDUSTRY.brands() : []);
    bulkDevices = [];
    deviceCounter = 0;
    for (const r of rows) {
      const d = devicesById[r.device_id] || {};
      const rawType = d.type || r.device_type || '';
      // الشركات المخصصة بقت اختيارات أساسية في القايمة — نختارها مباشرة بدل "أخرى"
      const isKnown = knownTypes.includes(rawType) ||
        customBrands.some(b => b.toLowerCase() === rawType.toLowerCase());
      const hasBox = (d && d.has_box !== undefined && d.has_box !== null)
        ? (d.has_box == 1) : (r.has_box === 'with_box' || r.has_box == 1 || r.has_box === '1');
      const battery = parseFloat(d.battery_health ?? r.battery_health);
      const cycles = parseInt(d.battery_cycles ?? r.battery_cycles, 10); // 🔁 M187
      deviceCounter++;
      bulkDevices.push({
        id: deviceCounter,
        type: isKnown ? rawType : (rawType ? 'Other' : ''),
        customType: isKnown ? '' : rawType,
        model: d.model || r.device_model || '',
        storage: d.storage || r.device_storage || '',
        ram: d.ram || '',
        color: d.color || r.device_color || '',
        condition: d.condition || r.device_condition || 'used',
        battery: (Number.isFinite(battery) && battery > 0) ? String(battery) : '',
        cycles: Number.isFinite(cycles) ? String(cycles) : '',
        box: hasBox ? 'with_box' : 'without_box',
        imei1: d.imei1 || r.imei1 || '',
        imei2: d.imei2 || r.imei2 || '',
        // ✏️ تكلفة صف التوريد (شاملة نصيبه من الرسوم) — ده اللي المورد بيطالب بيه
        cost: parseFloat(r.total_cost ?? d.purchase_cost) || 0,
        _purchaseId: Number(r.id),
        _deviceStatus: r.status === 'returned' ? 'returned' : (r.device_status || 'in_stock'),
        price: parseFloat(d.expected_price ?? r.expected_price) || 0,
        tax: parseFloat(d.ntra_tax ?? r.ntra_tax) || 0,
        // 🧵 خانات الماكينة (بتتقري لو موجودة بس — الموبايل NULL)
        ...((d.machine_category ?? r.machine_category) || (d.thread_count ?? r.thread_count)
          ? { machine_category: d.machine_category ?? r.machine_category ?? '', thread_count: d.thread_count ?? r.thread_count ?? '' } : {})
      });
    }
    // لقطة البيانات الأصلية عشان نعرف الجهاز المقفول اتغيّرت بياناته ولا لأ
    for (const dev of bulkDevices) dev._orig = bulkIdentityOf(dev);
    renderBulkDevicesList();

    // علّم وضع التعديل (الحفظ بيروح لـpurchase-edit)
    window.__editingBulkInvoice = { purchaseIds: ids };
    if (lockedCount) {
      showToast(`ℹ️ فيه ${lockedCount} جهاز مباع/محجوز/مرتجع في الفاتورة — تقدر تصحّح تكلفته بس، ومينفعش يتشال.`, 'info', 6000);
    }
  } catch (error) {
    Logger.error('[EDIT BULK INVOICE] Error:', error);
    showToast('فشل فتح الفاتورة للتعديل: ' + error.message, 'error');
  }
}
window.editBulkInvoice = editBulkInvoice;

// بيانات الجهاز اللي بتحدد هويته (للمقارنة في وضع التعديل)
function bulkIdentityOf(dev) {
  const type = dev.type === 'Other' ? (dev.customType || 'Other') : dev.type;
  return JSON.stringify([type, dev.model, dev.storage, dev.ram, dev.color, dev.condition,
    String(dev.battery || ''), dev.box, (dev.imei1 || '').trim(), (dev.imei2 || '').trim(), String(dev.cycles ?? '')]);
}

// ✏️ حفظ التعديل — طلب واحد ذرّي (POST purchase-edit)
async function submitBulkInvoiceEdit(o) {
  const editing = window.__editingBulkInvoice;
  if (o.bulkAdditionalFees > 0) {
    throw new Error('في التعديل الرسوم الإضافية مش بتتوزّع تاني — عدّل تكلفة كل جهاز مباشرة (الرسوم القديمة محسوبة جواها).');
  }
  const rows = [];
  for (let i = 0; i < bulkDevices.length; i++) {
    const dev = bulkDevices[i];
    if (!dev.model) continue;
    if (!dev._purchaseId) {
      throw new Error(`جهاز ${i + 1}: مينفعش تضيف أجهزة جديدة وانت بتعدّل — احفظ التعديل الأول، وبعدين اعمل توريد جديد للأجهزة الزيادة.`);
    }
    const locked = dev._deviceStatus && dev._deviceStatus !== 'in_stock';
    if (locked && dev._orig && bulkIdentityOf(dev) !== dev._orig) {
      const st = { sold: 'مباع', reserved: 'محجوز', returned: 'مرتجع', scrapped: 'تالف', archived: 'مؤرشف' }[dev._deviceStatus] || dev._deviceStatus;
      throw new Error(`جهاز ${i + 1} (${dev.model}) ${st} — بياناته مينفعش تتغيّر، تقدر تصحّح التكلفة بس.`);
    }
    const deviceType = dev.type === 'Other' ? (dev.customType || 'Other') : dev.type;
    rows.push({
      purchase_id: dev._purchaseId,
      total_cost: parseFloat(dev.cost) || 0,
      ...(locked ? {} : {
        type: deviceType, model: dev.model, storage: dev.storage || '', ram: dev.ram || '',
        color: dev.color || '', condition: dev.condition || '', imei1: dev.imei1 || '', imei2: dev.imei2 || '',
        battery_health: dev.battery || '', battery_cycles: dev.cycles ?? '', has_box: dev.box === 'with_box',
        expected_price: parseFloat(dev.price) || 0, ntra_tax: parseFloat(dev.tax) || 0
      })
    });
  }
  const keptIds = new Set(rows.map(r => r.purchase_id));
  const removedCount = editing.purchaseIds.filter(id => !keptIds.has(id)).length;
  if (removedCount > 0) {
    const ok = await showConfirm(
      `🗑️ هتشيل ${removedCount} جهاز من الفاتورة — هيتمسحوا من المخزن ويتعكس توريدهم.\nتكمّل؟`,
      'تأكيد', 'رجوع', 'warning'
    );
    if (!ok) return;
  }

  const res = await fetch('elos-db://purchase-edit', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      purchase_ids: editing.purchaseIds,
      rows,
      supplier_id: o.supplierId || null,
      party_name: o.supplierName || '',
      party_phone: o.supplierPhone || '',
      paid_total: o.paymentMethod === 'credit' ? 0 : o.totalPaid,
      payment_method: o.paymentMethod,
      wallet_type: o.paymentMethod !== 'credit' ? o.walletType : null,
      wallet_id: o.paymentMethod !== 'credit' ? o.walletId : null
    })
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.success) throw new Error(data.error || data.message || 'فشل تعديل التوريد');

  window.__editingBulkInvoice = null;
  syncAfterWrite('purchases');
  const extra = data.soldCostFixes ? ` • اتصحّحت تكلفة ${data.soldCostFixes} بيعة` : '';
  showToast(`✅ تم تعديل التوريد • ${data.kept} جهاز بإجمالي ${fmt(data.total)} ج.م${removedCount ? ` • اتشال ${removedCount}` : ''}${extra}`, 'success', 5000);
  closeBulkPurchaseModal();
  await loadPurchases();
}

// 📦 بلوك «OLD BULK DEVICES MANAGEMENT (LEGACY)» اتشال (Phase 1):
//    addDeviceRow/removeDevice/updateDevice كانوا مجرد أغلفة بتنادي
//    addBulkDevice/removeBulkDevice/updateBulkDevice، و renderBulkDevices
//    كانت **متعرّفة مرتين** (التانية بتظلّل الأولى) ومحدش بينادي ولا واحدة —
//    الرندر الحي كله بيمر على renderBulkDevicesList.

// 🔔 showToast/createToastContainer المحليتين اتشالوا (Phase 1): كانوا بيعيدوا
//    تعريف الاسم العام اللي shared.js مصدّره، فحتى نداءات shared.js نفسها كانت
//    بتروح للنسخة المحلية (بباراميترات مختلفة — من غير playSound). دلوقتي
//    الصفحة بتستخدم toast الموحّد بتاع shared.js.

// 👥 طبقة vendors اتشالت (Phase 1): loadVendors + populateVendorSelects +
//    setupSourceTypeHandlers كانوا بيدوروا على qVendorSelect/bVendorSelect/
//    qSourceType/bSourceType — ولا واحد منهم موجود في أي HTML. النتيجة كانت
//    fetch حقيقي لـsuppliers مع كل تحميل للصفحة ونتيجته بتتلقى في الزبالة.
//    اختيار المورد الحي بيتعمل عبر populateSupplierDropdowns.

// ═══════════════════════════════════════════════════════════════
// 🚀 INITIALIZATION
// ═══════════════════════════════════════════════════════════════
(async function init() {
  Logger.log('🛒 ELOS Purchases System - Enhanced');
  
  // Setup custom type field handler
  const typeSelect = document.getElementById('qType');
  const customTypeField = document.getElementById('customTypeField');
  
  if (typeSelect && customTypeField) {
    typeSelect.addEventListener('change', function() {
      if (this.value === 'Other') {
        customTypeField.style.display = 'block';
      } else {
        customTypeField.style.display = 'none';
      }
    });
  }
  
  // Setup battery field handler (show only for used/like_new)
  const conditionSelect = document.getElementById('qCondition');
  const batteryField = document.getElementById('batteryField');
  const batteryFieldAlt = document.getElementById('batteryFieldAlt');
  
  if (conditionSelect && batteryField && batteryFieldAlt) {
    conditionSelect.addEventListener('change', function() {
      if (this.value === 'used' || this.value === 'like_new') {
        batteryField.style.display = 'grid';
        batteryFieldAlt.style.display = 'none';
      } else {
        batteryField.style.display = 'none';
        batteryFieldAlt.style.display = 'block';
      }
    });
  }
  
  // ⚠️ الترتيب مهم: initFilters (جوّه loadPurchases) بيملّي فلتر المورد من
  //    allSuppliers، فلازم الموردين يتحمّلوا **قبل** — وإلا الفلتر بيتملّى
  //    من التوريدات بس ويفوّت الموردين اللي لسه مالهمش توريد.
  await loadSuppliers();
  await loadPurchases();
  populateSupplierFilter();
})();
// 🎯 تجربة «unified purchases» اتشالت (Phase 1): toggleItemFields وبلوك حساب
//    إجمالي الإكسسوار كانوا بيشتغلوا على عناصر (deviceFields/accessoryFields/
//    accName/accQuantity...) مش موجودة في أي HTML في الريبو — toggleItemFields
//    كانت هترمي على null لو اتنادت أصلاً، وهي محدش بيناديها.

// ═══════════════════════════════════════════════════════════════
// 🔍 FILTER SYSTEM
// ═══════════════════════════════════════════════════════════════
function initFilters() {
  // الافتراضي: عدم تطبيق فلترة (عرض كل التوريدات) مثل "مسح الفلاتر"
  const dateFromInput = document.getElementById('filterDateFrom');
  const dateToInput = document.getElementById('filterDateTo');
  const sourceInput = document.getElementById('filterSourceType');
  const searchInput = document.getElementById('searchPurchases');
  if (dateFromInput) dateFromInput.value = '';
  if (dateToInput) dateToInput.value = '';
  if (sourceInput) sourceInput.value = '';
  if (searchInput) searchInput.value = '';

  // Event listeners
  let searchTimeout;
  if (searchInput) {
    searchInput.addEventListener('input', () => {
      clearTimeout(searchTimeout);
      const debounceDelay = window.SalesConstants?.TIMING.SEARCH_DEBOUNCE || 300;
      searchTimeout = setTimeout(applyFilters, debounceDelay);
    });
  }

  ['filterDateFrom', 'filterDateTo', 'filterSourceType', 'filterSupplier'].forEach(id => {
    const el = document.getElementById(id);
    if (el) el.addEventListener('change', applyFilters);
  });

  // اختيار الفترة بيملّي خانتي التاريخ (نفس نمط صفحات المبيعات)
  const period = document.getElementById('fPeriod');
  if (period) period.addEventListener('change', () => { syncPeriodInputs(); applyFilters(); });
  syncPeriodInputs();

  populateSupplierFilter();
  document.getElementById('btnRefresh')?.addEventListener('click', () => loadPurchases());
}

/** خانتا التاريخ بتظهروا بس في «فترة مخصصة»، وبتتملّوا من الاختيار غير كده */
function syncPeriodInputs() {
  const sel = document.getElementById('fPeriod');
  const fromEl = document.getElementById('filterDateFrom');
  const toEl = document.getElementById('filterDateTo');
  if (!sel || !fromEl || !toEl) return;

  const v = sel.value;
  const isCustom = v === 'custom';
  fromEl.style.display = isCustom ? '' : 'none';
  toEl.style.display = isCustom ? '' : 'none';
  if (isCustom) return;

  const pad = (n) => String(n).padStart(2, '0');
  const iso = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const today = new Date();
  let from = '', to = '';

  if (v === 'today') { from = to = iso(today); }
  else if (v === 'week') { const d = new Date(); d.setDate(d.getDate() - 6); from = iso(d); to = iso(today); }
  else if (v === '30days') { const d = new Date(); d.setDate(d.getDate() - 29); from = iso(d); to = iso(today); }
  else if (v === 'month') { from = iso(new Date(today.getFullYear(), today.getMonth(), 1)); to = iso(today); }
  // 'all' → الاتنين فاضيين

  fromEl.value = from;
  toEl.value = to;
}

/** قايمة الموردين بتتملّى من الموردين المسجّلين + اللي ظاهرين في التوريدات */
function populateSupplierFilter() {
  const sel = document.getElementById('filterSupplier');
  if (!sel) return;
  const keep = sel.value;

  const seen = new Map();
  (allSuppliers || []).forEach(s => { if (s && s.id) seen.set(String(s.id), s.name || ('مورد #' + s.id)); });
  (allPurchases || []).forEach(p => {
    if (p.supplier_id && !seen.has(String(p.supplier_id))) {
      seen.set(String(p.supplier_id), p.party_name || p.supplier_name || ('مورد #' + p.supplier_id));
    }
  });

  sel.innerHTML = '<option value="">كل الموردين</option>'
    + [...seen.entries()]
        .sort((a, b) => String(a[1]).localeCompare(String(b[1]), 'ar'))
        .map(([id, name]) => `<option value="${escapeHtml(id)}">${escapeHtml(name)}</option>`)
        .join('');
  if (seen.has(keep)) sel.value = keep;
}

function setDefaultDateFilter() {
  const now = new Date();
  const sixMonthsAgo = new Date();
  sixMonthsAgo.setMonth(sixMonthsAgo.getMonth() - 6);

  const toLocal = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const dateFrom = toLocal(sixMonthsAgo);
  const dateTo = toLocal(now);

  const dateFromInput = document.getElementById('filterDateFrom');
  const dateToInput = document.getElementById('filterDateTo');

  if (dateFromInput) dateFromInput.value = dateFrom;
  if (dateToInput) dateToInput.value = dateTo;

  const monthNames = ['يناير', 'فبراير', 'مارس', 'أبريل', 'مايو', 'يونيو', 'يوليو', 'أغسطس', 'سبتمبر', 'أكتوبر', 'نوفمبر', 'ديسمبر'];
  const fromMonth = monthNames[sixMonthsAgo.getMonth()];
  const toMonth = monthNames[now.getMonth()];
  setTimeout(() => {
    showToast(`📅 عرض توريدات آخر 6 شهور (${fromMonth} - ${toMonth})`, 'info');
  }, 800);
}

function applyFilters() {
  const dateFrom = document.getElementById('filterDateFrom')?.value || '';
  const dateTo = document.getElementById('filterDateTo')?.value || '';
  const sourceType = document.getElementById('filterSourceType')?.value || '';
  // 🆕 فلتر المورد — الصفحة كانت بتعرض عمود المورد وماكانش فيه أي طريقة
  //    تفلتر بيه، رغم إنه أكتر سؤال طبيعي في صفحة مشتريات.
  const supplierId = document.getElementById('filterSupplier')?.value || '';
  const searchTerm = document.getElementById('searchPurchases')?.value?.toLowerCase().trim() || '';

  filters = { dateFrom, dateTo, sourceType, supplierId, searchTerm };

  // Filter all purchases
  filteredData.all = allPurchases.filter(p => {
    // Get purchase date - just extract the date part directly
    let purchaseDate = '';
    if (p.created_at) {
      // Extract date part directly from ISO string (YYYY-MM-DD)
      purchaseDate = p.created_at.substring(0, 10);
    } else if (p.purchase_date) {
      purchaseDate = p.purchase_date.substring(0, 10);
    }
    
    // Date filters - include same day
    // purchaseDate >= dateFrom AND purchaseDate <= dateTo
    if (dateFrom && purchaseDate && purchaseDate < dateFrom) return false;
    if (dateTo && purchaseDate && purchaseDate > dateTo) return false;
    
    // Source type filter
    if (sourceType && p.source_type !== sourceType) return false;

    // Supplier filter
    if (supplierId && String(p.supplier_id || '') !== String(supplierId)) return false;

    // Search filter
    if (searchTerm) {
      const searchIn = `${p.device_model || ''} ${p.device_type || ''} ${p.party_name || ''} ${p.imei1 || ''} ${p.imei2 || ''} ${p.notes || ''}`.toLowerCase();
      if (!searchIn.includes(searchTerm)) return false;
    }
    
    return true;
  });

  // Filter quick purchases
  filteredData.quick = filteredData.all.filter(p => p.purchase_type === 'quick' || !p.purchase_type);
  
  // Filter bulk purchases
  filteredData.bulk = filteredData.all.filter(p => p.purchase_type === 'bulk');

  // Reset pages
  currentPageNum.all = 1;
  currentPageNum.quick = 1;
  currentPageNum.bulk = 1;

  // Re-render
  renderAllPurchases();
  // الشرايح بتتبع الفلاتر دلوقتي (Phase 5) — قبل كده كانت بتاعة الكل دايمًا
  updateHeaderStats();
}

function clearFilters() {
  const setVal = (id, v) => { const el = document.getElementById(id); if (el) el.value = v; };
  setVal('filterDateFrom', '');
  setVal('filterDateTo', '');
  setVal('filterSourceType', '');
  setVal('filterSupplier', '');
  setVal('searchPurchases', '');
  setVal('fPeriod', 'all');
  if (typeof syncPeriodInputs === 'function') syncPeriodInputs();

  filters = { dateFrom: '', dateTo: '', sourceType: '', supplierId: '', searchTerm: '' };
  filteredData.all = [...allPurchases];
  filteredData.quick = allPurchases.filter(p => p.purchase_type === 'quick' || !p.purchase_type);
  filteredData.bulk = allPurchases.filter(p => p.purchase_type === 'bulk');
  
  currentPageNum.all = 1;
  currentPageNum.quick = 1;
  currentPageNum.bulk = 1;
  
  renderAllPurchases();
  showToast('تم مسح الفلاتر', 'info');
}

// ═══════════════════════════════════════════════════════════════
// 📋 PURCHASE DETAILS
// ═══════════════════════════════════════════════════════════════
// 💳 طريقة الدفع المعروضة للتوريد. ⚠️ عمود payment_method في الداتابيز عليه CHECK
//    (cash/card/transfer بس)، فالآجل بيتخزّن 'cash' — المدفوع هو الحقيقة
//    (نفس منطق مودال التعديل: المدفوع صفر = آجل). وكانت بتتعرض بالإنجليزي خام.
function purchasePayMethodLabel(p) {
  const total = Number(p && p.total_cost) || 0;
  const paid = Number(p && p.paid_now) || 0;
  if (total > 0 && paid <= 0.004) return 'آجل';
  const names = { cash: 'كاش', card: 'محفظة إلكترونية', mobile_wallet: 'محفظة إلكترونية', transfer: 'تحويل بنكي', bank: 'تحويل بنكي' };
  // المحفظة اللي اتدفع منها فعلاً (من الخزنة) أدق من payment_method المتخزّن
  const wallet = p && p.paid_wallet_name ? (names[String(p.paid_wallet_name).toLowerCase()] || p.paid_wallet_name) : '';
  const m = wallet || names[String((p && p.payment_method) || 'cash').toLowerCase()] || (p && p.payment_method) || 'كاش';
  return (total > 0 && paid < total - 0.004) ? `${m} + آجل (جزئي)` : m;
}

function showPurchaseDetails(purchaseId) {
  // البحث في allPurchases أولاً ثم في filteredData
  let purchase = allPurchases.find(p => p.id === purchaseId || p.id === String(purchaseId));
  
  if (!purchase) {
    purchase = filteredData.all.find(p => p.id === purchaseId || p.id === String(purchaseId));
  }
  
  if (!purchase) {
    Logger.log('[DETAILS] Purchase not found:', purchaseId, 'Available:', allPurchases.map(p => p.id));
    showToast('لم يتم العثور على التوريد', 'error');
    return;
  }
  
  Logger.log('[DETAILS] Found purchase:', purchase);

  const date = new Date(purchase.created_at || purchase.purchase_date);
  const sourceTypes = { vendor: 'تاجر', customer: 'عميل' };
  const conditions = { new: 'جديد', used: 'مستعمل', like_new: 'شبه جديد' };
  
  // Get device info - handle different field names
  const deviceType = purchase.device_type || purchase.type || '-';
  const deviceModel = purchase.device_model || purchase.model || '-';
  const deviceColor = purchase.device_color || purchase.color || '-';
  const deviceStorage = purchase.device_storage || purchase.storage || '-';
  const deviceCondition = purchase.device_condition || purchase.condition || '';
  const batteryHealth = purchase.battery_health || purchase.battery || '';
  const batteryCycles = Number(purchase.battery_cycles) > 0 ? Number(purchase.battery_cycles) : null; // 🔁 M187
  const hasBox = purchase.has_box || purchase.box || '';
  const imei1 = purchase.imei1 || '-';
  const imei2 = purchase.imei2 || '-';

  const detailsHtml = `
    <div class="details-section">
      <div class="details-header">
        <span>📱</span>
        <span>معلومات الجهاز</span>
      </div>
      <div class="details-grid">
        <div class="detail-box highlight">
          <span class="detail-label">الجهاز</span>
          <span class="detail-value large">${deviceType} ${deviceModel}</span>
        </div>
        <div class="detail-box">
          <span class="detail-label">اللون</span>
          <span class="detail-value">${deviceColor}</span>
        </div>
        <div class="detail-box">
          <span class="detail-label">المساحة</span>
          <span class="detail-value">${deviceStorage}</span>
        </div>
        <div class="detail-box">
          <span class="detail-label">الحالة</span>
          <span class="detail-value">${conditions[deviceCondition] || deviceCondition || '-'}</span>
        </div>
        <div class="detail-box">
          <span class="detail-label">البطارية</span>
          <span class="detail-value">${batteryHealth ? batteryHealth + '%' : '-'}</span>
        </div>
        ${batteryCycles ? `<div class="detail-box">
          <span class="detail-label">دورات الشحن</span>
          <span class="detail-value">${batteryCycles}</span>
        </div>` : ''}
        <div class="detail-box">
          <span class="detail-label">العلبة</span>
          <span class="detail-value">${hasBox === 'with_box' ? 'بعلبة' : 'بدون علبة'}</span>
        </div>
      </div>
    </div>

    <div class="details-section">
      <div class="details-header">
        <span>🔢</span>
        <span>IMEI</span>
      </div>
      <div class="details-grid">
        <div class="detail-box">
          <span class="detail-label">IMEI 1</span>
          <span class="detail-value" style="font-family:monospace;">${imei1}</span>
        </div>
        <div class="detail-box">
          <span class="detail-label">IMEI 2</span>
          <span class="detail-value" style="font-family:monospace;">${imei2}</span>
        </div>
      </div>
    </div>

    <div class="details-section">
      <div class="details-header">
        <span>💰</span>
        <span>معلومات الشراء</span>
      </div>
      <div class="details-grid">
        <div class="detail-box">
          <span class="detail-label">المصدر</span>
          <span class="detail-value">${sourceTypes[purchase.source_type] || purchase.source_type || '-'}</span>
        </div>
        <div class="detail-box">
          <span class="detail-label">اسم الطرف</span>
          <span class="detail-value">${purchase.party_name || '-'}</span>
        </div>
        <div class="detail-box">
          <span class="detail-label">الهاتف</span>
          <span class="detail-value" dir="ltr">${purchase.party_phone || '-'}</span>
        </div>
        <div class="detail-box">
          <span class="detail-label">التكلفة</span>
          <span class="detail-value large text-success">${fmt(purchase.total_cost)} ج.م</span>
        </div>
        <div class="detail-box">
          <span class="detail-label">المدفوع</span>
          <span class="detail-value">${fmt(purchase.paid_now)} ج.م</span>
        </div>
        <div class="detail-box">
          <span class="detail-label">المتبقي</span>
          <span class="detail-value ${(purchase.total_cost - purchase.paid_now) > 0 ? 'text-warning' : ''}">${fmt(purchase.total_cost - purchase.paid_now)} ج.م</span>
        </div>
      </div>
    </div>

    <div class="details-section">
      <div class="details-header">
        <span>ℹ️</span>
        <span>معلومات إضافية</span>
      </div>
      <div class="details-grid">
        <div class="detail-box">
          <span class="detail-label">التاريخ</span>
          <span class="detail-value">${date.toLocaleDateString('ar-EG-u-nu-latn', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' })}</span>
        </div>
        <div class="detail-box">
          <span class="detail-label">الوقت</span>
          <span class="detail-value">${date.toLocaleTimeString('ar-EG-u-nu-latn')}</span>
        </div>
        <div class="detail-box">
          <span class="detail-label">طريقة الدفع</span>
          <span class="detail-value">${purchasePayMethodLabel(purchase)}</span>
        </div>
        <div class="detail-box">
          <span class="detail-label">رقم التوريد</span>
          <span class="detail-value" style="font-family:monospace;">#${purchase.id}</span>
        </div>
      </div>
      ${purchase.notes ? `<div style="margin-top:12px;padding:12px;background:var(--bg-primary);border-radius:8px;"><span class="detail-label">ملاحظات:</span> ${purchase.notes}</div>` : ''}
    </div>

    <div style="margin-top:16px;">
      <button onclick="sendPurchaseWhatsApp(${purchase.id})" style="width:100%;padding:13px;border:none;border-radius:10px;background:#25D366;color:#fff;font-size:15px;font-weight:800;cursor:pointer;display:flex;align-items:center;justify-content:center;gap:8px;">
        📱 إرسال الفاتورة واتساب${purchase.party_name ? ' — ' + purchase.party_name : ''}
      </button>
    </div>
  `;

  showDetailsModal('تفاصيل التوريد', detailsHtml);
}

// 💬 نص رسالة فاتورة التوريد (الكابشن) من نفس opts بتاعة الطباعة — جهاز واحد أو فاتورة متعددة
function purchaseInvoiceWaText(opts) {
  const settings = JSON.parse(localStorage.getItem('appSettings') || '{}');
  const shop = settings.companyName || 'ELOS';
  const cur = (settings.currency || 'ج.م').trim();
  const items = opts.items || [];
  const total = Number(opts.total) || 0;
  const paid = Number(opts.paid) || 0;
  const remaining = Math.max(0, total - paid);
  const lines = items.map(i => `📱 ${i.name || 'جهاز'}${i.details ? ' — ' + i.details : ''}${items.length > 1 ? ' — ' + fmt(i.total) + ' ' + cur : ''}`).join('\n');

  let msg = `🧾 *${shop}*\nفاتورة توريد${opts.invoiceNumber ? ' ' + opts.invoiceNumber : ''}\n${[opts.dateStr, opts.timeStr].filter(Boolean).join(' ')}\n`;
  if (opts.partyName) msg += `${opts.partyLabel || 'المورد'}: ${opts.partyName}\n`;
  msg += `━━━━━━━━━━\n${lines}\n━━━━━━━━━━\n`;
  msg += `*الإجمالي: ${fmt(total)} ${cur}*\n`;
  msg += `المدفوع: ${fmt(paid)} ${cur}\n`;
  if (remaining > 0) msg += `*المتبقي (مستحق لكم): ${fmt(remaining)} ${cur}*\n`;
  else msg += `✅ تم السداد بالكامل\n`;
  msg += `\n{{WA_CLOSING}}`;
  return msg;
}

// 💬 إرسال فاتورة توريد للمورد/العميل على واتساب (نص + PDF/صورة الفاتورة) — عبر الخدمة الموحّدة.
//    مشتركة بين زرار القايمة/التفاصيل ومودال «تم التوريد»: opts = نفس opts بتاعة «طباعة الفاتورة»
//    فالمورد بيستلم نفس الفاتورة المطبوعة بالحرف، وref = رقم الفاتورة المطبوع (PU-..) فاسم
//    المرفق «فاتورة-PU-42.pdf» ومنع التكرار على نفس الرقم. HTML خام زي فاتورة البيع (قواعد
//    الطابعة الحرارية/تعويض الإزاحة جوه printReceiptHTML بس). الباني مش متحمّل/فشل → نص بس.
//    بترجّع true لو الرسالة دخلت الطابور/اتفتح واتساب.
async function sendPurchaseInvoiceWA(opts, phone) {
  let html = null;
  if (typeof window.buildPurchaseInvoiceHTML === 'function' && (opts.items || []).length) {
    try { html = window.buildPurchaseInvoiceHTML(opts); }
    catch (e) { Logger.warn('[PURCHASE-WA] build PDF html failed, sending text only:', e); html = null; }
  }
  return window.elosSendWhatsApp({ phone, text: purchaseInvoiceWaText(opts), html: html || undefined,
    customerName: opts.partyName || '', ref: opts.invoiceNumber || null });
}

// 💬 زرار القايمة/التفاصيل: فاتورة صف التوريد (جهاز واحد PU-<id> — نفس «طباعة الفاتورة» للصف)
async function sendPurchaseWhatsApp(purchaseId) {
  const purchase = findPurchaseRow(purchaseId);
  if (!purchase) { showToast('لم يتم العثور على التوريد', 'error'); return false; }
  if (!purchase.party_phone) { showToast('لا يوجد رقم هاتف — أضف رقم المورد/الطرف على التوريد', 'warning', 4000); return false; }
  return sendPurchaseInvoiceWA(devicePurchaseInvoiceOpts(purchase), purchase.party_phone);
}
window.sendPurchaseWhatsApp = sendPurchaseWhatsApp;

function showDetailsModal(title, content) {
  let modal = document.getElementById('detailsModal');
  
  if (!modal) {
    modal = document.createElement('div');
    modal.id = 'detailsModal';
    modal.className = 'modal-overlay';
    modal.style.cssText = 'display:none;position:fixed;inset:0;background:rgba(0,0,0,0.75);backdrop-filter:blur(4px);z-index:10000;align-items:center;justify-content:center;';
    modal.innerHTML = `
      <div class="modal details-modal" style="background:var(--bg-secondary);border:1px solid var(--border);border-radius:16px;max-width:650px;width:95%;max-height:90vh;display:flex;flex-direction:column;">
        <div class="modal-header" style="display:flex;justify-content:space-between;align-items:center;padding:20px 24px;border-bottom:1px solid var(--border);">
          <div class="modal-title" id="detailsModalTitle" style="font-size:18px;font-weight:700;color:var(--accent);"></div>
          <button onclick="closeDetailsModal()" style="background:none;border:none;color:var(--text-secondary);font-size:24px;cursor:pointer;">✕</button>
        </div>
        <div class="modal-body" id="detailsModalBody" style="padding:20px;overflow-y:auto;flex:1;"></div>
        <div class="modal-footer" style="display:flex;gap:12px;justify-content:flex-end;padding:16px 24px;border-top:1px solid var(--border);">
          <button onclick="closeDetailsModal()" style="padding:10px 24px;background:var(--bg-tertiary);color:var(--text-primary);border:1px solid var(--border);border-radius:8px;cursor:pointer;">إغلاق</button>
        </div>
      </div>
    `;
    document.body.appendChild(modal);
    // ✅ Backdrop click to close
    modal.addEventListener('mousedown', (e) => {
      if (e.target === modal) closeDetailsModal();
    });
  }

  document.getElementById('detailsModalTitle').innerHTML = `📋 ${title}`;
  document.getElementById('detailsModalBody').innerHTML = content;

  modal.style.display = 'flex';
  document.body.style.overflow = 'hidden';
}

function closeDetailsModal() {
  const modal = document.getElementById('detailsModal');
  if (modal) {
    modal.style.display = 'none';
    document.body.style.overflow = '';
  }
}
window.closeDetailsModal = closeDetailsModal;

// ═══════════════════════════════════════════════════════════════
// 📦 BULK INVOICE DETAILS - عرض تفاصيل فاتورة التوريد المتعدد
// ═══════════════════════════════════════════════════════════════
function showBulkInvoiceDetails(deviceIds) {
  // جلب بيانات الأجهزة من allPurchases
  const devices = deviceIds.map(id =>
    allPurchases.find(p => p.id === id || p.id === String(id))
  ).filter(Boolean);

  if (devices.length === 0) {
    showToast('لم يتم العثور على بيانات الفاتورة', 'error');
    return;
  }

  // حساب الإجماليات
  const totalCost = devices.reduce((sum, d) => sum + (parseFloat(d.total_cost) || 0), 0);
  const totalPaid = devices.reduce((sum, d) => sum + (parseFloat(d.paid_now) || 0), 0);
  const date = new Date(devices[0].created_at || devices[0].purchase_date);
  const supplierName = devices[0].party_name || devices[0].supplier_name || '-';
  const conditions = { new: 'جديد', used: 'مستعمل', like_new: 'شبه جديد', faulty: 'عاطل' };

  // بناء جدول الأجهزة
  const devicesTable = devices.map((d, i) => `
    <tr>
      <td>${i + 1}</td>
      <td><strong>${d.device_type || ''} ${d.device_model || '-'}</strong></td>
      <td>${d.device_storage || '-'}</td>
      <td>${d.device_color || '-'}</td>
      <td>${conditions[d.device_condition] || d.device_condition || '-'}</td>
      <td style="font-family:monospace;font-size:11px;">${d.imei1 || '-'}</td>
      <td><strong style="color:var(--success)">${fmt(d.total_cost)}</strong></td>
    </tr>
  `).join('');

  const detailsHtml = `
    <div class="details-section">
      <div class="details-header">
        <span>📦</span>
        <span>معلومات الفاتورة</span>
      </div>
      <div class="details-grid">
        <div class="detail-box highlight">
          <span class="detail-label">عدد الأجهزة</span>
          <span class="detail-value large" style="color:var(--info)">${devices.length} جهاز</span>
        </div>
        <div class="detail-box">
          <span class="detail-label">المورد</span>
          <span class="detail-value">${supplierName}</span>
        </div>
        <div class="detail-box">
          <span class="detail-label">التاريخ</span>
          <span class="detail-value">${date.toLocaleDateString('ar-EG-u-nu-latn', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' })}</span>
        </div>
        <div class="detail-box">
          <span class="detail-label">إجمالي التكلفة</span>
          <span class="detail-value large text-success">${fmt(totalCost)} ج.م</span>
        </div>
        <div class="detail-box">
          <span class="detail-label">المدفوع</span>
          <span class="detail-value">${fmt(totalPaid)} ج.م</span>
        </div>
        <div class="detail-box">
          <span class="detail-label">المتبقي</span>
          <span class="detail-value ${(totalCost - totalPaid) > 0 ? 'text-warning' : ''}">${fmt(totalCost - totalPaid)} ج.م</span>
        </div>
      </div>
    </div>

    <div class="details-section">
      <div class="details-header">
        <span>📱</span>
        <span>قائمة الأجهزة</span>
      </div>
      <div style="overflow-x:auto;">
        <table style="width:100%;border-collapse:collapse;font-size:13px;">
          <thead>
            <tr style="background:var(--bg-tertiary);">
              <th style="padding:10px;text-align:right;border-bottom:1px solid var(--border);">#</th>
              <th style="padding:10px;text-align:right;border-bottom:1px solid var(--border);">الجهاز</th>
              <th style="padding:10px;text-align:right;border-bottom:1px solid var(--border);">المساحة</th>
              <th style="padding:10px;text-align:right;border-bottom:1px solid var(--border);">اللون</th>
              <th style="padding:10px;text-align:right;border-bottom:1px solid var(--border);">الحالة</th>
              <th style="padding:10px;text-align:right;border-bottom:1px solid var(--border);">IMEI</th>
              <th style="padding:10px;text-align:right;border-bottom:1px solid var(--border);">التكلفة</th>
            </tr>
          </thead>
          <tbody>
            ${devicesTable}
          </tbody>
          <tfoot>
            <tr style="background:var(--bg-tertiary);font-weight:bold;">
              <td colspan="6" style="padding:10px;text-align:left;border-top:2px solid var(--border);">الإجمالي</td>
              <td style="padding:10px;border-top:2px solid var(--border);color:var(--success);">${fmt(totalCost)} ج.م</td>
            </tr>
          </tfoot>
        </table>
      </div>
    </div>
  `;

  showDetailsModal('تفاصيل فاتورة التوريد المتعدد', detailsHtml);
}
window.showBulkInvoiceDetails = showBulkInvoiceDetails;

// ═══════════════════════════════════════════════════════════════
// 📄 ENHANCED PAGINATION
// ═══════════════════════════════════════════════════════════════
/**
 * شريط الترقيم — **ظاهر دايمًا**.
 * 🐞 قبل كده كان مخفي لحد ما تعمل سكرول 40% في الجدول (مستمع سكرول كامل
 * كان بيتركّب لكل تبويب عشان كده) — يعني المستخدم اللي عنده صفحتين بيانات
 * ماكانش يعرف إن فيه صفحة تانية أصلاً إلا لو صادف ونزل تحت.
 */
function renderPaginationNew(containerId, tabName, totalItems) {
  const container = document.getElementById(containerId);
  if (!container) return;

  const totalPagesCount = Math.max(1, Math.ceil(totalItems / ITEMS_PER_PAGE));
  const page = currentPageNum[tabName];

  if (totalItems <= ITEMS_PER_PAGE) {
    container.style.display = 'none';
    container.innerHTML = '';
    return;
  }
  container.style.display = '';

  const start = (page - 1) * ITEMS_PER_PAGE + 1;
  const end = Math.min(page * ITEMS_PER_PAGE, totalItems);
  const go = (p) => `goToPageNew('${tabName}', ${p})`;

  container.innerHTML = `
    <span class="led-pager-info">${start}–${end} من ${totalItems}</span>
    <div class="led-pager-controls">
      <button class="btn btn-secondary btn-sm" ${page <= 1 ? 'disabled' : ''} onclick="${go(page - 1)}" title="السابق">
        <i data-lucide="chevron-right"></i>
      </button>
      <span class="led-pager-info">${page} / ${totalPagesCount}</span>
      <button class="btn btn-secondary btn-sm" ${page >= totalPagesCount ? 'disabled' : ''} onclick="${go(page + 1)}" title="التالي">
        <i data-lucide="chevron-left"></i>
      </button>
    </div>`;

  if (window.lucide?.createIcons) window.lucide.createIcons();
}

function goToPageNew(tabName, page) {
  const data = filteredData[tabName];
  const totalPagesCount = Math.ceil(data.length / ITEMS_PER_PAGE);
  
  if (page < 1 || page > totalPagesCount) return;
  
  currentPageNum[tabName] = page;
  renderAllPurchases();
}
window.goToPageNew = goToPageNew;

// ═══════════════════════════════════════════════════════════════
// 📊 RENDER ALL PURCHASES (UPDATED)
// ═══════════════════════════════════════════════════════════════
// ═══════════════════════════════════════════════════════════════
// 🎨 مساعدات الصف — على قالب المخازن
// ═══════════════════════════════════════════════════════════════

// فلوس: fmtMoney حصريًا · تواريخ: صيغة واحدة ar-EG بأرقام لاتينية
const puMoney = (n) => window.fmtMoney(Number(n) || 0, { abbrev: false, currency: false });

function puDate(raw) {
  if (!raw) return '—';
  const d = new Date(String(raw).replace(' ', 'T'));
  if (!Number.isFinite(d.getTime())) return '—';
  return d.toLocaleDateString('ar-EG-u-nu-latn', { year: 'numeric', month: 'short', day: 'numeric' })
    + ' · ' + d.toLocaleTimeString('ar-EG-u-nu-latn', { hour: '2-digit', minute: '2-digit' });
}

const PU_SOURCE_LABEL = { vendor: 'تاجر', customer: 'عميل', store: 'المحل' };

function puStatusBadge(isReturned) {
  return isReturned
    ? '<span class="led-state led-state--returned"><i data-lucide="rotate-ccw"></i>مرتجع</span>'
    : '<span class="led-state led-state--done"><i data-lucide="check"></i>مكتمل</span>';
}

/**
 * إجراءات الصف: زرارين ظاهرين + قايمة ⋯ للباقي.
 * 🐞 قبل كده كانت **5 أزرار إيموجي** جنب بعض (📋 📱 🏷️ ↩️ 🗑️) من غير أي
 * لابل نصي — المستخدم لازم يجرّب الزرار عشان يعرف بيعمل إيه، وواحد منهم
 * بيحذف التوريد ويعكس حركات الخزينة.
 *
 * ⚠️ فخ 7: قايمة الـ⋯ بتتنقل لـ<body> — تفاصيل في togglePuRowMenu.
 */
function puRowActions(p, opts) {
  opts = opts || {};
  const isReturned = p.status === 'returned';
  const id = Number(p.id);

  const items = [];
  if (p.device_id) {
    items.push(`<button class="wh-menu-item" onclick="closePuRowMenus(); openPurchaseItemLedger(${id})">
        <i data-lucide="history"></i><span>سجل الصنف</span>
      </button>`);
  }
  items.push(`<button class="wh-menu-item" onclick="closePuRowMenus(); sendPurchaseWhatsApp(${id})">
      <i data-lucide="message-circle"></i><span>إرسال الفاتورة واتساب</span>
    </button>`);
  items.push(`<button class="wh-menu-item" onclick="closePuRowMenus(); printDevicePurchaseBarcode(${id})">
      <i data-lucide="tag"></i><span>طباعة باركود</span>
    </button>`);
  items.push(`<button class="wh-menu-item" onclick="closePuRowMenus(); printDevicePurchaseInvoice(${id})">
      <i data-lucide="printer"></i><span>طباعة الفاتورة</span>
    </button>`);
  // 📎 صور مرفقة (بطاقة البائع) — عرض/إضافة/حذف، حتى لشراء قديم من غير صور
  items.push(`<button class="wh-menu-item" onclick="closePuRowMenus(); openPurchasePhotos(${id})">
      <i data-lucide="paperclip"></i><span>صور مرفقة</span>
    </button>`);
  // ✏️ تعديل التوريد (نفس مودال الإضافة متعبّي) — مش لشراء الزبون/الاستبدال (اتدفع من الدرج)
  const editable = !isReturned && p.source_type !== 'customer' && !['customer', 'trade_in', 'mobile'].includes(p.purchase_type);
  if (editable) {
    items.push(`<button class="wh-menu-item" onclick="closePuRowMenus(); editBulkInvoice([${id}])">
        <i data-lucide="pencil"></i><span>تعديل التوريد</span>
      </button>`);
  }
  if (!isReturned) {
    items.push(`<button class="wh-menu-item" onclick="closePuRowMenus(); openPurchaseReturnModal(${id})">
        <i data-lucide="rotate-ccw"></i><span>مرتجع التوريد</span>
      </button>`);
    items.push(`<button class="wh-menu-item" onclick="closePuRowMenus(); deletePurchase(${id})">
        <i data-lucide="trash-2"></i><span>حذف التوريد</span>
      </button>`);
  }

  const photoCount = Number(p.attachments_count) || 0;
  return `<div class="wh-row-actions">
    <button class="wh-row-btn" onclick="showPurchaseDetails(${id})" title="تفاصيل" aria-label="تفاصيل">
      <i data-lucide="eye"></i>
    </button>
    ${photoCount > 0 ? `<button class="wh-row-btn" onclick="openPurchasePhotos(${id})" title="صور مرفقة (${photoCount})" aria-label="صور مرفقة" style="width:auto;padding:0 8px;font-size:12px;">📎 ${photoCount}</button>` : ''}
    ${!isReturned ? `<button class="wh-row-btn" onclick="openPurchaseReturnModal(${id})" title="مرتجع" aria-label="مرتجع">
      <i data-lucide="rotate-ccw"></i>
    </button>` : ''}
    <div class="wh-menu">
      <button class="wh-row-btn" onclick="togglePuRowMenu(event)" title="إجراءات أكتر" aria-label="إجراءات أكتر">
        <i data-lucide="more-horizontal"></i>
      </button>
      <div class="wh-menu-list">${items.join('')}</div>
    </div>
  </div>`;
}

// 📎 مودال صور الشراء من السجل — الكتابة بتتأكد منها السيرفر (403 بيظهر برسالته)
window.openPurchasePhotos = function (purchaseId) {
  if (!window.ElosPurchasePhotos) return;
  ElosPurchasePhotos.openViewer({
    purchaseId,
    canEdit: true,
    title: 'صور مرفقة بالشراء (بطاقة البائع)',
    onChange: () => { if (typeof loadPurchases === 'function') loadPurchases(); }
  });
};

// ── قايمة الـ⋯ في الصف — بتتنقل لـ<body> عشان تعدّي فخ الـcontaining block
let puMenuHome = null;

window.closePuRowMenus = function () {
  document.querySelectorAll('.wh-menu.is-open').forEach(w => w.classList.remove('is-open'));
  document.querySelectorAll('body > .wh-menu-list.wh-menu-floating').forEach(l => {
    l.classList.remove('wh-menu-floating');
    l.removeAttribute('style');
    if (puMenuHome) puMenuHome.appendChild(l);
  });
  puMenuHome = null;
};

window.togglePuRowMenu = function (event) {
  event.stopPropagation();
  const wrap = event.currentTarget.closest('.wh-menu');
  if (!wrap) return;
  const wasOpen = wrap.classList.contains('is-open');
  window.closePuRowMenus();
  if (wasOpen) return;

  const list = wrap.querySelector('.wh-menu-list');
  if (!list) return;

  const r = event.currentTarget.getBoundingClientRect();
  wrap.classList.add('is-open');

  puMenuHome = wrap;
  list.classList.add('wh-menu-floating');
  document.body.appendChild(list);

  list.style.position = 'fixed';
  list.style.display = 'block';
  list.style.insetInlineEnd = 'auto';
  list.style.top = '0px';
  list.style.left = '0px';

  const lw = list.offsetWidth, lh = list.offsetHeight;
  const top = (window.innerHeight - r.bottom > lh + 12) ? r.bottom + 6 : r.top - lh - 6;
  const left = Math.min(Math.max(8, r.right - lw), window.innerWidth - lw - 8);
  list.style.top = Math.max(8, top) + 'px';
  list.style.left = left + 'px';

  if (window.lucide?.createIcons) window.lucide.createIcons();
};

document.addEventListener('click', () => window.closePuRowMenus());
window.addEventListener('scroll', () => window.closePuRowMenus(), true);

/** 📒 سجل الصنف للجهاز بتاع التوريد ده — بمفتاح نوع|موديل|سعة زي المبيعات */
window.openPurchaseItemLedger = function (purchaseId) {
  const p = (allPurchases || []).find(x => Number(x.id) === Number(purchaseId));
  if (!p) { showToast('تعذّر العثور على التوريد', 'error'); return; }
  if (typeof window.openItemLedger !== 'function') {
    showToast('مكوّن سجل الصنف غير محمّل', 'error');
    return;
  }
  window.openItemLedger({
    kind: 'devices',
    side: 'purchases',
    id: [p.device_type || '', p.device_model || '', p.device_storage || ''].join('|'),
    label: [p.device_type, p.device_model, p.device_storage].filter(Boolean).join(' ') || 'جهاز',
    from: document.getElementById('filterDateFrom')?.value || '',
    to: document.getElementById('filterDateTo')?.value || ''
  });
};

function renderAllPurchases() {
  const allBody = document.getElementById('allTableBody');
  const quickBody = document.getElementById('quickTableBody');

  // عدّاد النتايج + حالة الفراغ الموحّدة (.wh-empty) بدل صف فاضي في كل جدول
  const totalShown = (filteredData.all || allPurchases || []).length;
  const resCountEl = document.getElementById('resCount');
  if (resCountEl) resCountEl.textContent = totalShown.toLocaleString('en-US');
  const emptyEl = document.getElementById('empty');
  if (emptyEl) emptyEl.style.display = totalShown === 0 ? '' : 'none';

  // Render All tab
  if (allBody) {
    const data = filteredData.all || allPurchases;
    if (data.length === 0) {
      allBody.innerHTML = '';
      renderPaginationNew('paginationAll', 'all', 0);
    } else {
      const start = (currentPageNum.all - 1) * ITEMS_PER_PAGE;
      const paginatedData = data.slice(start, start + ITEMS_PER_PAGE);
      
      allBody.innerHTML = paginatedData.map((p, i) => {
        const date = new Date(p.created_at || p.purchase_date);
        const dateStr = date.toLocaleDateString('ar-EG-u-nu-latn', { month: 'short', day: 'numeric' });
        const sourceTypes = { vendor: 'تاجر', customer: 'عميل', store: 'المحل' };
        
        const isReturned = p.status === 'returned';
        return `<tr class="${isReturned ? 'led-row--returned' : ''}" data-purchase-id="${p.id}">
          <td>${puDate(p.created_at || p.purchase_date)}</td>
          <td><span class="wh-badge ${p.purchase_type === 'bulk' ? 'wh-badge--info' : 'wh-badge--ok'}">${p.purchase_type === 'bulk' ? 'متعدد' : 'سريع'}</span></td>
          <td><strong>${escapeHtml(((p.device_type || '') + ' ' + (p.device_model || '')).trim() || '—')}</strong></td>
          <td>${escapeHtml(p.party_name || PU_SOURCE_LABEL[p.source_type] || '—')}</td>
          <td class="num"><strong>${puMoney(p.total_cost)}</strong></td>
          <td>${puStatusBadge(isReturned)}</td>
          <td>${puRowActions(p)}</td>
        </tr>`;
      }).join('');

      renderPaginationNew('paginationAll', 'all', data.length);
    }
  }

  // Render Quick tab
  if (quickBody) {
    const data = filteredData.quick || [];
    if (data.length === 0) {
      quickBody.innerHTML = '';
      renderPaginationNew('paginationQuick', 'quick', 0);
    } else {
      const start = (currentPageNum.quick - 1) * ITEMS_PER_PAGE;
      const paginatedData = data.slice(start, start + ITEMS_PER_PAGE);
      
      quickBody.innerHTML = paginatedData.map((p, i) => {
        const date = new Date(p.created_at || p.purchase_date);
        const dateStr = date.toLocaleDateString('ar-EG-u-nu-latn', { month: 'short', day: 'numeric' });
        const sourceTypes = { vendor: 'تاجر', customer: 'عميل', store: 'المحل' };
        const isReturned = p.status === 'returned';

        return `<tr class="${isReturned ? 'led-row--returned' : ''}" data-purchase-id="${p.id}">
          <td>${puDate(p.created_at || p.purchase_date)}</td>
          <td><strong>${escapeHtml(((p.device_type || '') + ' ' + (p.device_model || '')).trim() || '—')}</strong></td>
          <td><span class="led-ref">${escapeHtml(p.imei1 || '—')}</span></td>
          <td>${escapeHtml(p.party_name || PU_SOURCE_LABEL[p.source_type] || '—')}</td>
          <td class="num"><strong>${puMoney(p.total_cost)}</strong></td>
          <td>${puStatusBadge(isReturned)}</td>
          <td>${puRowActions(p)}</td>
        </tr>`;
      }).join('');

      renderPaginationNew('paginationQuick', 'quick', data.length);
    }
  }

  // Render Bulk tab - تجميع الأجهزة كفواتير
  const bulkBody = document.getElementById('bulkTableBody');
  if (bulkBody) {
    const bulkData = filteredData.bulk || [];

    if (bulkData.length === 0) {
      bulkBody.innerHTML = '';
      renderPaginationNew('paginationBulk', 'bulk', 0);
    } else {
      // تجميع الأجهزة كفواتير بناءً على التاريخ والمورد
      const invoicesMap = new Map();

      for (const p of bulkData) {
        // إنشاء مفتاح فريد للفاتورة (التاريخ + المورد)
        // 🔴 المفتاح ده بيجمّع مشتريات الدفعة الواحدة في فاتورة. من غير
        //    `.split(' ')[0]` الوقت بيفضل في المفتاح، فكل جهاز في الدفعة
        //    بياخد مفتاح مختلف ويطلع **فاتورة لوحده** — دفعة 10 أجهزة
        //    بتتعرض 10 فواتير.
        const dateKey = (p.created_at || p.purchase_date || '').split('T')[0].split(' ')[0];
        const supplierKey = p.supplier_id || p.party_name || 'unknown';
        const invoiceKey = `${dateKey}_${supplierKey}`;

        if (!invoicesMap.has(invoiceKey)) {
          invoicesMap.set(invoiceKey, {
            date: p.created_at || p.purchase_date,
            supplier_name: p.party_name || p.supplier_name || '-',
            supplier_id: p.supplier_id,
            devices: [],
            total_cost: 0,
            device_ids: []
          });
        }

        const invoice = invoicesMap.get(invoiceKey);
        invoice.devices.push(p);
        invoice.total_cost += parseFloat(p.total_cost) || 0;
        invoice.device_ids.push(p.id);
      }

      // تحويل الـ Map لـ Array وترتيبها بالتاريخ
      const invoices = Array.from(invoicesMap.values()).sort((a, b) =>
        new Date(b.date) - new Date(a.date)
      );

      const start = (currentPageNum.bulk - 1) * ITEMS_PER_PAGE;
      const paginatedInvoices = invoices.slice(start, start + ITEMS_PER_PAGE);

      bulkBody.innerHTML = paginatedInvoices.map((inv, i) => {
        const date = new Date(inv.date);
        const dateStr = date.toLocaleDateString('ar-EG-u-nu-latn', { month: 'short', day: 'numeric' });
        const deviceIds = inv.device_ids.join(',');
        // ✏️ التعديل في مكانه (purchase-edit): المباع تكلفته بس، فالفاتورة قابلة
        //    للتعديل طول ما فيها جهاز مش مرتجع — القيود على كل جهاز في المودال والسيرفر
        const canEdit = inv.devices.some(d => d.status !== 'returned');

        return `<tr>
          <td>${puDate(inv.date)}</td>
          <td class="num"><strong>${inv.devices.length}</strong></td>
          <td>${escapeHtml(inv.supplier_name || '—')}</td>
          <td class="num"><strong>${puMoney(inv.total_cost)}</strong></td>
          <td>${puStatusBadge(false)}</td>
          <td>
            <div class="wh-row-actions">
              <button class="wh-row-btn" onclick="showBulkInvoiceDetails([${deviceIds}])" title="تفاصيل الفاتورة" aria-label="تفاصيل">
                <i data-lucide="eye"></i>
              </button>
              ${canEdit ? `<button class="wh-row-btn" onclick="editBulkInvoice([${deviceIds}])" title="تعديل الفاتورة" aria-label="تعديل">
                <i data-lucide="pencil"></i>
              </button>` : ''}
            </div>
          </td>
        </tr>`;
      }).join('');

      renderPaginationNew('paginationBulk', 'bulk', invoices.length);
    }
  }

  // الأيقونات في الصفوف بتتولّد كـ<i data-lucide> فمحتاجة إعادة رسم بعد كل تحديث
  if (window.lucide?.createIcons) window.lucide.createIcons();
}

// ═══════════════════════════════════════════════════════════════
// 🔄 PURCHASE RETURN FUNCTIONS
// ═══════════════════════════════════════════════════════════════

// متغير لتخزين بيانات المرتجع الحالي
let currentReturnPurchase = null;
let currentSupplierBalance = 0;

async function openPurchaseReturnModal(purchaseId) {
  // البحث عن التوريد
  let purchase = allPurchases.find(p => p.id === purchaseId || p.id === String(purchaseId));

  if (!purchase) {
    purchase = filteredData.all.find(p => p.id === purchaseId || p.id === String(purchaseId));
  }

  if (!purchase) {
    showToast('لم يتم العثور على التوريد', 'error');
    return;
  }

  // التحقق من حالة الجهاز
  if (purchase.status === 'returned') {
    showToast('هذا التوريد تم إرجاعه مسبقاً', 'warning');
    return;
  }

  currentReturnPurchase = purchase;

  // جلب رصيد المورد لو موجود
  currentSupplierBalance = 0;
  if (purchase.supplier_id) {
    try {
      const response = await fetch(`elos-db://suppliers?id=${purchase.supplier_id}`);
      const result = await response.json();
      // الـ API بيرجع الـ object مباشرة لما نطلب بـ id
      if (result && result.balance !== undefined) {
        currentSupplierBalance = parseFloat(result.balance) || 0;
      } else if (result.success && result.data && result.data.length > 0) {
        currentSupplierBalance = parseFloat(result.data[0].balance) || 0;
      }
      Logger.log('[RETURN] Supplier balance:', currentSupplierBalance, 'for supplier_id:', purchase.supplier_id);
    } catch (err) {
      Logger.error('[RETURN] Error fetching supplier balance:', err);
    }
  } else {
    Logger.log('[RETURN] No supplier_id found in purchase:', purchase);
  }

  const deviceInfo = `${purchase.device_type || ''} ${purchase.device_model || ''}`.trim() || 'جهاز';
  const supplierName = purchase.party_name || purchase.supplier_name || '-';
  const totalCost = parseFloat(purchase.total_cost) || 0;

  // التحقق من حالة التسوية
  const needsSettlement = totalCost > currentSupplierBalance && currentSupplierBalance >= 0;
  const settlementAmount = needsSettlement ? totalCost - currentSupplierBalance : 0;

  const modalHtml = `
    <div id="purchaseReturnModal" class="modal-overlay" style="display:flex;position:fixed;inset:0;background:rgba(0,0,0,0.75);backdrop-filter:blur(4px);z-index:10000;align-items:center;justify-content:center;">
      <div class="modal" style="background:var(--bg-secondary);border:1px solid var(--border);border-radius:16px;max-width:550px;width:95%;max-height:90vh;display:flex;flex-direction:column;">
        <div class="modal-header" style="display:flex;justify-content:space-between;align-items:center;padding:20px 24px;border-bottom:1px solid var(--border);background:linear-gradient(135deg, rgba(239,68,68,0.1) 0%, rgba(239,68,68,0.05) 100%);">
          <div style="display:flex;align-items:center;gap:10px;font-size:18px;font-weight:700;color:var(--danger);">
            <span>↩️</span>
            <span>مرتجع مشتريات</span>
          </div>
          <button onclick="closePurchaseReturnModal()" style="background:none;border:none;color:var(--text-secondary);font-size:24px;cursor:pointer;">✕</button>
        </div>

        <div class="modal-body" style="padding:24px;overflow-y:auto;flex:1;">
          <!-- معلومات الجهاز -->
          <div style="background:var(--bg-tertiary);border:1px solid var(--border);border-radius:12px;padding:16px;margin-bottom:20px;">
            <div style="display:flex;align-items:center;gap:10px;margin-bottom:12px;color:var(--accent);font-weight:600;">
              <span>📱</span>
              <span>معلومات الجهاز</span>
            </div>
            <div style="display:grid;grid-template-columns:1fr 1fr;gap:12px;">
              <div>
                <div style="font-size:11px;color:var(--text-secondary);margin-bottom:4px;">الجهاز</div>
                <div style="font-weight:600;">${deviceInfo}</div>
              </div>
              <div>
                <div style="font-size:11px;color:var(--text-secondary);margin-bottom:4px;">المورد</div>
                <div style="font-weight:600;">${supplierName}</div>
              </div>
              <div>
                <div style="font-size:11px;color:var(--text-secondary);margin-bottom:4px;">IMEI</div>
                <div style="font-family:monospace;font-size:12px;">${purchase.imei1 || '-'}</div>
              </div>
              <div>
                <div style="font-size:11px;color:var(--text-secondary);margin-bottom:4px;">سعر الشراء</div>
                <div style="font-weight:700;color:var(--success);">${fmt(totalCost)} ج.م</div>
              </div>
            </div>
          </div>

          ${needsSettlement ? `
          <!-- قسم التسوية الذكية -->
          <div id="settlementSection" style="background:linear-gradient(135deg, rgba(245,158,11,0.15) 0%, rgba(245,158,11,0.05) 100%);border:2px solid rgba(245,158,11,0.4);border-radius:12px;padding:16px;margin-bottom:20px;">
            <div style="display:flex;align-items:center;gap:10px;margin-bottom:16px;">
              <span style="font-size:24px;">⚠️</span>
              <div>
                <div style="font-weight:700;color:var(--warning);font-size:15px;">قيمة المرتجع أكبر من رصيد المورد</div>
                <div style="font-size:12px;color:var(--text-secondary);margin-top:4px;">يجب تحديد كيفية التعامل مع الفرق</div>
              </div>
            </div>

            <div style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:12px;margin-bottom:16px;background:var(--bg-secondary);border-radius:8px;padding:12px;">
              <div style="text-align:center;">
                <div style="font-size:11px;color:var(--text-secondary);margin-bottom:4px;">رصيد المورد الحالي</div>
                <div style="font-weight:700;color:var(--danger);">${fmt(currentSupplierBalance)} ج.م</div>
              </div>
              <div style="text-align:center;">
                <div style="font-size:11px;color:var(--text-secondary);margin-bottom:4px;">قيمة المرتجع</div>
                <div style="font-weight:700;color:var(--warning);">${fmt(totalCost)} ج.م</div>
              </div>
              <div style="text-align:center;">
                <div style="font-size:11px;color:var(--text-secondary);margin-bottom:4px;">الفرق لصالحك</div>
                <div style="font-weight:700;color:var(--success);">${fmt(settlementAmount)} ج.م</div>
              </div>
            </div>

            <div style="font-size:13px;color:var(--text-secondary);margin-bottom:10px;">كيف تريد التعامل مع الفرق؟</div>
            <div style="display:flex;flex-direction:column;gap:8px;">
              <label style="display:flex;align-items:center;gap:10px;padding:10px 12px;background:var(--bg-secondary);border:1px solid var(--border);border-radius:8px;cursor:pointer;transition:all 0.2s;">
                <input type="radio" name="settlementOption" value="refund_cash" checked style="accent-color:var(--success);">
                <span>💵 استرداد نقدي (إضافة للكاش)</span>
              </label>
              <label style="display:flex;align-items:center;gap:10px;padding:10px 12px;background:var(--bg-secondary);border:1px solid var(--border);border-radius:8px;cursor:pointer;transition:all 0.2s;">
                <input type="radio" name="settlementOption" value="refund_wallet" onchange="updatePurchaseReturnWalletsList()" style="accent-color:var(--success);">
                <span>📱 استرداد على المحفظة الإلكترونية</span>
              </label>
              <label style="display:flex;align-items:center;gap:10px;padding:10px 12px;background:var(--bg-secondary);border:1px solid var(--border);border-radius:8px;cursor:pointer;transition:all 0.2s;">
                <input type="radio" name="settlementOption" value="refund_bank" onchange="updatePurchaseReturnWalletsList()" style="accent-color:var(--success);">
                <span>🏦 استرداد على الحساب البنكي</span>
              </label>
              <!-- ✅ Dropdown للمحافظ المحددة -->
              <div id="purchaseReturnWalletSelectGroup" style="margin-top: 8px; display: none; margin-right: 24px;">
                <label style="font-size: 13px; color: var(--text-secondary); display: block; margin-bottom: 6px;">اختر المحفظة المحددة</label>
                <select id="purchaseReturnWalletSelect" style="width: 100%; padding: 10px; background: var(--bg-secondary); border: 1px solid var(--border); border-radius: 8px; color: var(--text-primary); font-size: 14px;">
                  <option value="">-- اختر المحفظة --</option>
                </select>
              </div>
              <label style="display:flex;align-items:center;gap:10px;padding:10px 12px;background:var(--bg-secondary);border:1px solid var(--border);border-radius:8px;cursor:pointer;transition:all 0.2s;">
                <input type="radio" name="settlementOption" value="keep_credit" style="accent-color:var(--success);">
                <span>📋 إبقاء كرصيد دائن (يُخصم من الفاتورة القادمة)</span>
              </label>
            </div>
          </div>
          ` : `
          <!-- تفاصيل المرتجع العادي -->
          <div style="background:var(--bg-tertiary);border:1px solid var(--border);border-radius:12px;padding:16px;margin-bottom:20px;">
            <div style="display:flex;align-items:center;gap:10px;margin-bottom:12px;color:var(--success);font-weight:600;">
              <span>✅</span>
              <span>رصيد المورد كافٍ</span>
            </div>
            <div style="font-size:13px;color:var(--text-secondary);">
              رصيد المورد الحالي: <strong>${fmt(currentSupplierBalance)} ج.م</strong><br>
              سيتم خصم <strong>${fmt(totalCost)} ج.م</strong> من رصيده
            </div>
          </div>
          `}

          <!-- سبب الإرجاع -->
          <div style="background:var(--bg-tertiary);border:1px solid var(--border);border-radius:12px;padding:16px;margin-bottom:20px;">
            <div class="form-group">
              <label style="display:block;margin-bottom:6px;font-size:13px;color:var(--text-secondary);">سبب الإرجاع</label>
              <select id="returnReason"
                style="width:100%;padding:12px;background:var(--bg-secondary);border:1px solid var(--border);border-radius:8px;color:var(--text-primary);font-size:14px;">
                <option value="عيب مصنعي">عيب مصنعي</option>
                <option value="مواصفات غير مطابقة">مواصفات غير مطابقة</option>
                <option value="تلف أثناء الشحن">تلف أثناء الشحن</option>
                <option value="خطأ في الطلب">خطأ في الطلب</option>
                <option value="جهاز مستعمل/ليس جديد">جهاز مستعمل/ليس جديد</option>
                <option value="مشكلة في البطارية">مشكلة في البطارية</option>
                <option value="مشكلة في الشاشة">مشكلة في الشاشة</option>
                <option value="اتفاق مع المورد">اتفاق مع المورد</option>
                <option value="سبب آخر">سبب آخر</option>
              </select>
            </div>
          </div>

          <!-- ملخص العملية -->
          <div style="background:rgba(16,185,129,0.1);border:1px solid rgba(16,185,129,0.3);border-radius:8px;padding:12px;display:flex;align-items:center;gap:10px;">
            <span style="font-size:18px;">📋</span>
            <div style="font-size:13px;color:var(--success);">
              ${needsSettlement
                ? `سيتم تصفير دين المورد (${fmt(currentSupplierBalance)} ج.م) واسترداد الفرق (${fmt(settlementAmount)} ج.م) حسب اختيارك`
                : `سيتم خصم ${fmt(totalCost)} ج.م من رصيد المورد`
              }
            </div>
          </div>
        </div>

        <div class="modal-footer" style="display:flex;gap:12px;justify-content:flex-end;padding:16px 24px;border-top:1px solid var(--border);background:var(--bg-tertiary);">
          <button onclick="closePurchaseReturnModal()" style="padding:12px 24px;background:var(--bg-secondary);color:var(--text-secondary);border:1px solid var(--border);border-radius:8px;cursor:pointer;font-weight:600;">إلغاء</button>
          <button onclick="submitPurchaseReturn(${purchase.id})" style="padding:12px 24px;background:linear-gradient(135deg, var(--danger) 0%, #dc2626 100%);color:white;border:none;border-radius:8px;cursor:pointer;font-weight:600;">تأكيد الإرجاع</button>
        </div>
      </div>
    </div>
  `;

  // إزالة أي مودال قديم
  const existingModal = document.getElementById('purchaseReturnModal');
  if (existingModal) existingModal.remove();

  document.body.insertAdjacentHTML('beforeend', modalHtml);
  document.body.style.overflow = 'hidden';
  
  // ✅ تحميل المحافظ عند فتح المودال
  await loadPaymentWallets();
}
window.openPurchaseReturnModal = openPurchaseReturnModal;

function closePurchaseReturnModal() {
  const modal = document.getElementById('purchaseReturnModal');
  if (modal) {
    modal.remove();
    document.body.style.overflow = '';
  }
  currentReturnPurchase = null;
  currentSupplierBalance = 0;
}
window.closePurchaseReturnModal = closePurchaseReturnModal;

async function submitPurchaseReturn(purchaseId) {
  if (!currentReturnPurchase) {
    showToast('خطأ: بيانات التوريد غير متوفرة', 'error');
    return;
  }

  const totalCost = parseFloat(currentReturnPurchase.total_cost) || 0;
  const reason = document.getElementById('returnReason')?.value || 'سبب آخر';

  // ✅ تحديد خيار التسوية والمحفظة المحددة
  let settlementOption = null;
  const settlementRadio = document.querySelector('input[name="settlementOption"]:checked');
  if (settlementRadio) {
    settlementOption = settlementRadio.value;
  }
  
  // ✅ الحصول على المحفظة المحددة (للمحافظ الإلكترونية والحسابات البنكية)
  let walletId = null;
  if (settlementOption === 'refund_wallet' || settlementOption === 'refund_bank') {
    const walletSelect = document.getElementById('purchaseReturnWalletSelect');
    if (walletSelect && walletSelect.value) {
      walletId = parseInt(walletSelect.value);
    }
    // تحديد wallet_type بناءً على settlementOption
    const walletType = settlementOption === 'refund_wallet' ? 'mobile_wallet' : 'bank';
    // إرسال wallet_type و wallet_id
    // (سيتم إرسالهما في body)
  }

  try {
    const response = await fetch('elos-db://purchase-return', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        purchase_id: purchaseId,
        refund_amount: totalCost,
        settlement_option: settlementOption,
        wallet_type: (settlementOption === 'refund_wallet' || settlementOption === 'refund_bank') 
          ? (settlementOption === 'refund_wallet' ? 'mobile_wallet' : 'bank') 
          : null, // للتوافق العكسي
        wallet_id: walletId, // ✅ المحفظة المحددة
        reason: reason
      })
    });

    const result = await response.json();

    if (result.success) {
      showToast('تم إرجاع الجهاز بنجاح', 'success');

      // رسالة التسوية
      if (result.settlementRefund > 0) {
        const settlementMessages = {
          refund_cash: `💵 تم استرداد ${fmt(result.settlementRefund)} ج.م نقداً`,
          refund_wallet: `📱 تم استرداد ${fmt(result.settlementRefund)} ج.م على المحفظة`,
          refund_bank: `🏦 تم استرداد ${fmt(result.settlementRefund)} ج.م على البنك`,
          keep_credit: `📋 تم إضافة ${fmt(result.settlementRefund)} ج.م كرصيد دائن للمورد`
        };
        setTimeout(() => {
          showToast(settlementMessages[result.settlementOption] || `تم تسوية ${fmt(result.settlementRefund)} ج.م`, 'success');
        }, 500);
      }

      closePurchaseReturnModal();
      // تحديث البيانات
      syncAfterWrite('purchases');
      await loadPurchases();
    } else {
      showToast(result.error || 'حدث خطأ أثناء الإرجاع', 'error');
    }
  } catch (error) {
    Logger.error('[RETURN] Error:', error);
    showToast('حدث خطأ في الاتصال', 'error');
  }
}
window.submitPurchaseReturn = submitPurchaseReturn;

// ✅ تحديث قائمة المحافظ حسب نوع التسوية (للمرتجع)
async function updatePurchaseReturnWalletsList() {
  const settlementRadio = document.querySelector('input[name="settlementOption"]:checked');
  const walletSelectGroup = document.getElementById('purchaseReturnWalletSelectGroup');
  const walletSelect = document.getElementById('purchaseReturnWalletSelect');
  
  if (!settlementRadio || !walletSelectGroup || !walletSelect) return;
  
  const settlementOption = settlementRadio.value;
  
  // فقط للمحافظ الإلكترونية والحسابات البنكية
  if (settlementOption !== 'refund_wallet' && settlementOption !== 'refund_bank') {
    walletSelectGroup.style.display = 'none';
    return;
  }
  
  const walletType = settlementOption === 'refund_wallet' ? 'mobile_wallet' : 'bank';
  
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
  
  // Show the select and populate options
  walletSelectGroup.style.display = 'block';
  walletSelect.innerHTML = filteredWallets.map(w => {
    const isDefault = w.is_default ? ' (افتراضي)' : '';
    const displayName = w.name + isDefault;
    return `<option value="${w.id}" ${w.is_default ? 'selected' : ''}>${displayName}</option>`;
  }).join('');
}
window.updatePurchaseReturnWalletsList = updatePurchaseReturnWalletsList;

// ═══════════════════════════════════════════════════════════════
// 🔄 RETURNS TAB FUNCTIONS
// ═══════════════════════════════════════════════════════════════

let allReturns = [];
let currentReturnsPage = 1;
const RETURNS_PER_PAGE = 20;

function showReturnsTab() {
  switchViewTab('returns');
  loadPurchaseReturns();
}
window.showReturnsTab = showReturnsTab;

async function loadPurchaseReturns() {
  try {
    const response = await fetch('elos-db://purchase-returns');
    allReturns = await response.json();

    // تحديث العداد
    const countEl = document.getElementById('returnsCount');
    if (countEl) {
      if (allReturns.length > 0) {
        countEl.textContent = allReturns.length;
        countEl.style.display = 'inline';
      } else {
        countEl.style.display = 'none';
      }
    }

    // تحديث الإجمالي
    const totalRefund = allReturns.reduce((sum, r) => sum + (parseFloat(r.refund_amount) || 0), 0);
    const totalEl = document.getElementById('returnsTotal');
    if (totalEl) {
      totalEl.textContent = `إجمالي المستردات: ${fmt(totalRefund)} ج.م`;
    }

    renderReturnsTable();
  } catch (error) {
    Logger.error('Error loading returns:', error);
    showToast('خطأ في تحميل المرتجعات', 'error');
  }
}

function renderReturnsTable() {
  const tbody = document.getElementById('returnsTableBody');
  if (!tbody) return;

  if (allReturns.length === 0) {
    tbody.innerHTML = '';
    renderPaginationNew('paginationReturns', 'returns', 0);
    return;
  }

  const start = (currentReturnsPage - 1) * RETURNS_PER_PAGE;
  const paginatedData = allReturns.slice(start, start + RETURNS_PER_PAGE);

  tbody.innerHTML = paginatedData.map((r, i) => {
    const date = new Date(r.created_at);
    const dateStr = date.toLocaleDateString('ar-EG-u-nu-latn', { month: 'short', day: 'numeric', year: 'numeric' });
    const itemType = r.item_type === 'accessory' ? 'إكسسوار' : 'جهاز';
    const itemName = r.item_type === 'accessory'
      ? `${r.device_type || ''}`
      : `${r.device_type || ''} ${r.device_model || ''}`;

    return `<tr>
      <td>${puDate(r.created_at)}</td>
      <td><span class="wh-badge ${r.item_type === 'accessory' ? 'wh-badge--info' : 'wh-badge--muted'}">${itemType}</span></td>
      <td><strong>${escapeHtml(itemName.trim() || '—')}</strong>${r.imei1 ? `<span class="led-sub">${escapeHtml(r.imei1)}</span>` : ''}</td>
      <td>${escapeHtml(r.supplier_name || r.party_name || '—')}</td>
      <td class="num"><strong>${puMoney(r.refund_amount)}</strong></td>
      <td title="${escapeHtml(r.return_reason || '')}">${escapeHtml(r.return_reason || '—')}</td>
    </tr>`;
  }).join('');

  // Pagination
  const totalPages = Math.ceil(allReturns.length / RETURNS_PER_PAGE);
  const container = document.getElementById('paginationReturns');
  if (container && totalPages > 1) {
    let html = `<div class="pagination-info">عرض ${start + 1} - ${Math.min(start + RETURNS_PER_PAGE, allReturns.length)} من ${allReturns.length}</div>`;
    html += '<div class="pagination-buttons">';
    html += `<button class="page-btn" ${currentReturnsPage === 1 ? 'disabled' : ''} onclick="goToReturnsPage(${currentReturnsPage - 1})">❮</button>`;

    for (let p = 1; p <= totalPages; p++) {
      if (p === 1 || p === totalPages || (p >= currentReturnsPage - 2 && p <= currentReturnsPage + 2)) {
        html += `<button class="page-btn ${p === currentReturnsPage ? 'active' : ''}" onclick="goToReturnsPage(${p})">${p}</button>`;
      } else if (p === currentReturnsPage - 3 || p === currentReturnsPage + 3) {
        html += '<span class="page-dots">...</span>';
      }
    }

    html += `<button class="page-btn" ${currentReturnsPage === totalPages ? 'disabled' : ''} onclick="goToReturnsPage(${currentReturnsPage + 1})">❯</button>`;
    html += '</div>';
    container.innerHTML = html;
    container.classList.add('visible');
  } else if (container) {
    container.innerHTML = '';
    container.classList.remove('visible');
  }
}

function goToReturnsPage(page) {
  const totalPages = Math.ceil(allReturns.length / RETURNS_PER_PAGE);
  if (page < 1 || page > totalPages) return;
  currentReturnsPage = page;
  renderReturnsTable();
}
window.goToReturnsPage = goToReturnsPage;

// ═══════════════════════════════════════════════════════════════
// 🔄 RETURN SELECTION MODAL - مودال اختيار المشتريات للإرجاع
// ═══════════════════════════════════════════════════════════════

let returnSelectionData = [];

function openReturnSelectionModal() {
  // جلب المشتريات الغير مرتجعة
  const availablePurchases = allPurchases.filter(p => p.status !== 'returned');

  returnSelectionData = availablePurchases;

  const modalHtml = `
    <div id="returnSelectionModal" class="modal-overlay" style="display:flex;position:fixed;inset:0;background:rgba(0,0,0,0.75);backdrop-filter:blur(4px);z-index:10000;align-items:center;justify-content:center;">
      <div class="modal" style="background:var(--bg-secondary);border:1px solid var(--border);border-radius:16px;max-width:900px;width:95%;max-height:90vh;display:flex;flex-direction:column;">
        <div class="modal-header" style="display:flex;justify-content:space-between;align-items:center;padding:16px 20px;border-bottom:1px solid var(--border);background:var(--bg-tertiary);">
          <div style="display:flex;align-items:center;gap:9px;font-size:16px;font-weight:800;color:var(--warning);padding-inline-start:10px;border-inline-start:3px solid var(--warning);">
            <span>↩️</span>
            <span>اختر المشتريات للإرجاع</span>
          </div>
          <button onclick="closeReturnSelectionModal()" title="إغلاق"
            style="width:34px;height:34px;display:flex;align-items:center;justify-content:center;background:rgba(239,68,68,0.1);border:1px solid rgba(239,68,68,0.28);border-radius:8px;color:var(--danger);font-size:17px;cursor:pointer;">✕</button>
        </div>

        <div style="padding:12px 20px;border-bottom:1px solid var(--border);">
          <input type="text" id="returnSearchInput" placeholder="🔍 بحث بالموديل، IMEI، اسم المورد..."
            style="width:100%;box-sizing:border-box;padding:11px 14px;background:var(--bg-tertiary);border:1px solid var(--border);border-radius:9px;color:var(--text-primary);font-size:13.5px;outline:none;transition:border-color .15s,box-shadow .15s;"
            onfocus="this.style.borderColor='var(--warning)';this.style.boxShadow='0 0 0 3px rgba(245,158,11,.18)';"
            onblur="this.style.borderColor='var(--border)';this.style.boxShadow='none';"
            oninput="filterReturnSelectionList()">
        </div>

        <div class="modal-body" style="padding:0;overflow-y:auto;flex:1;max-height:500px;">
          <table style="width:100%;border-collapse:collapse;">
            <thead style="position:sticky;top:0;background:var(--bg-tertiary);z-index:1;">
              <tr style="font-size:12px;color:var(--text-secondary);text-transform:none;">
                <th style="padding:10px 12px;text-align:right;font-weight:700;border-bottom:1px solid var(--border);">التاريخ</th>
                <th style="padding:10px 12px;text-align:right;font-weight:700;border-bottom:1px solid var(--border);">الجهاز</th>
                <th style="padding:10px 12px;text-align:right;font-weight:700;border-bottom:1px solid var(--border);">IMEI</th>
                <th style="padding:10px 12px;text-align:right;font-weight:700;border-bottom:1px solid var(--border);">المورد</th>
                <th style="padding:10px 12px;text-align:right;font-weight:700;border-bottom:1px solid var(--border);">التكلفة</th>
                <th style="padding:10px 12px;text-align:center;font-weight:700;border-bottom:1px solid var(--border);">إرجاع</th>
              </tr>
            </thead>
            <tbody id="returnSelectionList">
              ${renderReturnSelectionRows(availablePurchases)}
            </tbody>
          </table>
          ${availablePurchases.length === 0 ? `
            <div style="padding:38px 24px;text-align:center;">
              <div style="font-size:42px;margin-bottom:12px;opacity:.75;">📦</div>
              <div style="color:var(--text-primary);font-weight:700;margin-bottom:5px;">لا توجد مشتريات متاحة للإرجاع</div>
              <div style="color:var(--text-secondary);font-size:12.5px;line-height:1.7;">الفاتورة اللي جهازها اتباع أو اترجع قبل كده مابتظهرش هنا</div>
            </div>
          ` : ''}
        </div>

        <div class="modal-footer" style="display:flex;gap:12px;justify-content:space-between;padding:16px 24px;border-top:1px solid var(--border);background:var(--bg-tertiary);">
          <div style="color:var(--text-secondary);font-size:13px;">
            إجمالي المشتريات المتاحة: <strong style="color:var(--text-primary)">${availablePurchases.length}</strong>
          </div>
          <button onclick="closeReturnSelectionModal()" style="padding:12px 24px;background:var(--bg-secondary);color:var(--text-secondary);border:1px solid var(--border);border-radius:8px;cursor:pointer;font-weight:600;">إغلاق</button>
        </div>
      </div>
    </div>
  `;

  // إزالة أي مودال قديم
  const existingModal = document.getElementById('returnSelectionModal');
  if (existingModal) existingModal.remove();

  document.body.insertAdjacentHTML('beforeend', modalHtml);
  document.body.style.overflow = 'hidden';

  // التركيز على البحث
  setTimeout(() => {
    document.getElementById('returnSearchInput')?.focus();
  }, 100);
}
window.openReturnSelectionModal = openReturnSelectionModal;

function renderReturnSelectionRows(purchases) {
  if (!purchases || purchases.length === 0) return '';

  return purchases.map(p => {
    const date = new Date(p.created_at || p.purchase_date);
    const dateStr = date.toLocaleDateString('ar-EG-u-nu-latn', { month: 'short', day: 'numeric' });
    const deviceName = `${p.device_type || ''} ${p.device_model || ''}`.trim() || '-';
    const supplierName = p.supplier_name || p.party_name || '-';

    return `<tr style="border-bottom:1px solid var(--border);transition:background 0.2s;" onmouseover="this.style.background='var(--bg-tertiary)'" onmouseout="this.style.background=''">
      <td style="padding:12px;">${dateStr}</td>
      <td style="padding:12px;"><strong>${deviceName}</strong></td>
      <td style="padding:12px;font-family:monospace;font-size:12px;">${p.imei1 || '-'}</td>
      <td style="padding:12px;">${supplierName}</td>
      <td style="padding:12px;"><strong style="color:var(--success)">${fmt(p.total_cost)} ج.م</strong></td>
      <td style="padding:12px;text-align:center;">
        <button onclick="selectPurchaseForReturn(${p.id})" style="padding:8px 16px;background:linear-gradient(135deg, var(--warning) 0%, #d97706 100%);color:white;border:none;border-radius:6px;cursor:pointer;font-weight:600;font-size:12px;">
          ↩️ إرجاع
        </button>
      </td>
    </tr>`;
  }).join('');
}

function filterReturnSelectionList() {
  const searchTerm = document.getElementById('returnSearchInput').value.toLowerCase().trim();
  const tbody = document.getElementById('returnSelectionList');

  if (!searchTerm) {
    tbody.innerHTML = renderReturnSelectionRows(returnSelectionData);
    return;
  }

  const filtered = returnSelectionData.filter(p => {
    const deviceName = `${p.device_type || ''} ${p.device_model || ''}`.toLowerCase();
    const imei = (p.imei1 || '').toLowerCase();
    const supplier = (p.supplier_name || p.party_name || '').toLowerCase();
    return deviceName.includes(searchTerm) || imei.includes(searchTerm) || supplier.includes(searchTerm);
  });

  tbody.innerHTML = renderReturnSelectionRows(filtered);

  if (filtered.length === 0) {
    tbody.innerHTML = `<tr><td colspan="6" style="padding:40px;text-align:center;color:var(--text-secondary);">لا توجد نتائج مطابقة</td></tr>`;
  }
}
window.filterReturnSelectionList = filterReturnSelectionList;

function selectPurchaseForReturn(purchaseId) {
  closeReturnSelectionModal();
  openPurchaseReturnModal(purchaseId);
}
window.selectPurchaseForReturn = selectPurchaseForReturn;

function closeReturnSelectionModal() {
  const modal = document.getElementById('returnSelectionModal');
  if (modal) {
    modal.remove();
    document.body.style.overflow = '';
  }
}
window.closeReturnSelectionModal = closeReturnSelectionModal;

// ═══════════════════════════════════════════════════════════════
// 🗑️ DELETE PURCHASE (حذف التوريد مع عكس العمليات)
// ═══════════════════════════════════════════════════════════════

/**
 * حذف توريد جهاز مع عكس كل العمليات المحاسبية
 */
async function deletePurchase(purchaseId) {
  const purchase = allPurchases.find(p => p.id === purchaseId);
  if (!purchase) {
    showToast('لم يتم العثور على التوريد', 'error');
    return;
  }

  const deviceName = `${purchase.device_type || ''} ${purchase.device_model || ''}`.trim() || 'غير معروف';
  const partyName = purchase.party_name || purchase.supplier_name || 'غير محدد';

  const confirmed = await showConfirm(
    `⚠️ تأكيد حذف التوريد\n\n📱 الجهاز: ${deviceName}\n🔢 IMEI: ${purchase.imei1 || '-'}\n🏢 المصدر: ${partyName}\n💰 التكلفة: ${fmt(purchase.total_cost)} ج.م\n\n❗ سيتم:\n• حذف الجهاز من المخزون (لو موجود)\n• عكس حركات الخزينة\n• تعديل رصيد المورد`,
    'حذف وعكس العمليات',
    'إلغاء',
    'danger'
  );

  if (!confirmed) return;

  try {
    const response = await fetch(`elos-db://purchases/${purchaseId}`, {
      method: 'DELETE'
    });

    const result = await response.json();

    if (result.success) {
      showToast(`تم حذف توريد ${deviceName} وعكس العمليات بنجاح ✓`, 'success');
      syncAfterWrite('purchases');
      await loadPurchases();
    } else {
      throw new Error(result.message || 'فشل حذف التوريد');
    }
  } catch (error) {
    console.error('[DELETE PURCHASE] Error:', error);
    showToast('فشل حذف التوريد: ' + error.message, 'error');
  }
}
window.deletePurchase = deletePurchase;

// ═══════════════════════════════════════════════════════════════
// 🏷️ PRINT DEVICE BARCODE (طباعة باركود الجهاز)
// ═══════════════════════════════════════════════════════════════

/**
 * طباعة باركود لجهاز من التوريد
 */
async function printDevicePurchaseBarcode(purchaseId) {
  const purchase = allPurchases.find(p => p.id === purchaseId);
  if (!purchase) {
    showToast('لم يتم العثور على التوريد', 'error');
    return;
  }

  try {
    // جلب بيانات الجهاز الفعلية من الـ API للحصول على short_code
    let device = null;
    if (purchase.device_id) {
      const response = await fetch(`elos-db://devices/${purchase.device_id}`);
      if (response.ok) {
        const data = await response.json();
        device = data.device || data;
        console.log('[BARCODE] Device from API:', device);
      }
    }

    if (!device) {
      showToast('لم يتم العثور على الجهاز في المخزن', 'error');
      return;
    }

    // استخدام short_code من الجهاز أو توليد واحد جديد
    let shortCode = device.short_code;

    // لو مفيش short_code، نولد واحد جديد ونحفظه
    if (!shortCode) {
      console.log('[BARCODE] No short_code found, generating new one...');
      if (typeof window.BarcodeGenerator?.generateAndSaveShortCode === 'function') {
        await window.BarcodeGenerator.generateAndSaveShortCode(device, 'device');
        shortCode = device.short_code;
        console.log('[BARCODE] Generated short_code:', shortCode);
      }
    }

    // تجهيز بيانات الجهاز للباركود (نفس طريقة صفحة المخزون)
    const deviceData = {
      ...device,
      short_code: device.short_code || device.barcode || device.code,
      barcode: device.short_code || device.barcode || device.code,
      code: device.short_code || device.code || device.barcode
    };

    console.log('[BARCODE] Device data for print:', deviceData);
    console.log('[BARCODE] short_code:', deviceData.short_code);

    // استخدام showBarcodePreviewModal مثل صفحة المخزون
    if (window.BarcodeGenerator && typeof window.BarcodeGenerator.showBarcodePreviewModal === 'function') {
      window.BarcodeGenerator.showBarcodePreviewModal(deviceData, 'device');
    } else if (typeof BarcodeService !== 'undefined' && BarcodeService.printLabels) {
      await BarcodeService.printLabels([deviceData], {
        type: 'device',
        copies: 1,
        showPrice: true
      });
    } else {
      showToast('لا تتوفر طريقة لطباعة الباركود', 'warning');
    }
  } catch (error) {
    console.error('[PRINT BARCODE] Error:', error);
    showToast('فشل طباعة الباركود: ' + error.message, 'error');
  }
}
window.printDevicePurchaseBarcode = printDevicePurchaseBarcode;

/** 🧾 opts بتاعة buildPurchaseInvoiceHTML لصف توريد جهاز واحد (PU-<id>).
 *  مصدر واحد لـ«طباعة الفاتورة» وPDF الواتساب — الاتنين نفس الفاتورة بالحرف. */
function devicePurchaseInvoiceOpts(p) {
  const d = new Date(p.created_at || p.purchase_date || Date.now());
  const validD = Number.isFinite(d.getTime()) ? d : new Date();
  const conditions = { new: 'جديد', used: 'مستعمل', like_new: 'شبه جديد', faulty: 'عاطل' };
  const type = p.device_type || p.type || '';
  const model = p.device_model || p.model || '';
  const details = [p.device_storage || p.storage, p.device_color || p.color, conditions[p.device_condition || p.condition],
    p.imei1 ? 'IMEI: ' + p.imei1 : ''].filter(Boolean).join(' • ');
  const cost = Number(p.total_cost) || 0;
  return {
    invoiceNumber: 'PU-' + p.id,
    dateStr: validD.toLocaleDateString('ar-EG-u-nu-latn'),
    timeStr: validD.toLocaleTimeString('ar-EG-u-nu-latn', { hour: '2-digit', minute: '2-digit' }),
    partyLabel: p.source_type === 'customer' ? 'البائع (عميل)' : 'المورد',
    partyName: p.party_name || p.supplier_name || '',
    partyPhone: p.party_phone || '',
    items: [{ name: (type + ' ' + model).trim() || 'جهاز', details, qty: 1, unitCost: cost, total: cost }],
    total: cost,
    paid: Number(p.paid_now) || 0,
    paymentMethod: typeof purchasePayMethodLabel === 'function' ? purchasePayMethodLabel(p) : 'كاش',
    notes: p.notes || ''
  };
}

/** صف التوريد من المحمّل (allPurchases أو نتيجة الفلتر) */
function findPurchaseRow(purchaseId) {
  return allPurchases.find(x => String(x.id) === String(purchaseId))
    || (typeof filteredData !== 'undefined' && filteredData.all ? filteredData.all.find(x => String(x.id) === String(purchaseId)) : null);
}

/** 🖨️ طباعة فاتورة توريد جهاز — حراري أو A4 حسب «مقاس ورق فاتورة البيع» — عرض/طباعة بس */
function printDevicePurchaseInvoice(purchaseId) {
  const p = findPurchaseRow(purchaseId);
  if (!p) { showToast('لم يتم العثور على التوريد', 'error'); return; }
  if (typeof window.buildPurchaseInvoiceHTML !== 'function' || typeof window.printReceiptHTML !== 'function') {
    showToast('الطباعة غير متاحة في الصفحة دي', 'warning'); return;
  }
  const html = window.buildPurchaseInvoiceHTML(devicePurchaseInvoiceOpts(p));
  window.printReceiptHTML(html, '🖨️ تم إرسال فاتورة المشتريات للطباعة');
}
window.printDevicePurchaseInvoice = printDevicePurchaseInvoice;

/** opts فاتورة ما بعد الحفظ كاملة (التاريخ/الوقت دلوقتي + «المورد» افتراضي) — بتتحسب مرة
 *  واحدة لما المودال يفتح، فالطباعة وواتساب نفس الفاتورة بالحرف */
function postSaveInvoiceOpts(opts) {
  const d = new Date();
  return Object.assign({
    dateStr: d.toLocaleDateString('ar-EG-u-nu-latn'),
    timeStr: d.toLocaleTimeString('ar-EG-u-nu-latn', { hour: '2-digit', minute: '2-digit' }),
    partyLabel: 'المورد'
  }, opts);
}

/** 🖨️ طباعة فاتورة المشتريات فوراً — حراري أو A4 حسب «مقاس ورق فاتورة البيع»
 *  (buildPurchaseInvoiceHTML بيختار لوحده). opts = opts كاملة (postSaveInvoiceOpts). */
function printPurchaseInvoiceNow(opts) {
  window.printReceiptHTML(window.buildPurchaseInvoiceHTML(opts), '🖨️ تم إرسال فاتورة المشتريات للطباعة');
}

/** رقم فاتورة التوريد المتعدد من أرقام صفوف التوريد اللي اتحفظت: PU-41 أو PU-41-45 */
function puInvoiceNumber(purchaseIds) {
  const ids = (purchaseIds || []).filter(x => x != null && x !== '');
  if (!ids.length) return '';
  return 'PU-' + ids[0] + (ids.length > 1 ? '-' + ids[ids.length - 1] : '');
}

function purchasePaperHint() {
  try { return JSON.parse(localStorage.getItem('appSettings') || '{}').posInvoicePaper === 'a4' ? 'ورق A4' : 'طابعة حرارية'; }
  catch (_) { return 'طابعة حرارية'; }
}

/**
 * 🧾 بعد حفظ التوريد: مودال واحد فيه «طباعة الفاتورة» + الباركود (js/post-purchase-actions.js)
 * بدل سؤالين ورا بعض — وبيفضل مفتوح بعد الطباعة لحد ما المستخدم يقفله.
 * invoiceOpts = opts بتاعة buildPurchaseInvoiceHTML (أو null)، extra = أزرار الباركود.
 */
async function openPostPurchaseActions(invoiceOpts, extra) {
  const actions = [];
  const canInvoice = invoiceOpts && Array.isArray(invoiceOpts.items) && invoiceOpts.items.length
    && typeof window.buildPurchaseInvoiceHTML === 'function' && typeof window.printReceiptHTML === 'function';
  const fullOpts = canInvoice ? postSaveInvoiceOpts(invoiceOpts) : null;
  if (canInvoice) {
    actions.push({ icon: '🧾', label: 'طباعة فاتورة المشتريات', hint: purchasePaperHint(), doneText: '✓ اتبعتت للطباعة',
      run: () => printPurchaseInvoiceNow(fullOpts) });
  }
  // 💬 زرار بس (مفيش إرسال تلقائي) وبس لو للطرف رقم — نفس الفاتورة اللي زرار الطباعة بيطبعها
  //    (الفاتورة المتعددة كلها PDF واحد). run بيرجّع false لو مااتبعتش فمانعلّمش «تم»
  if (canInvoice && fullOpts.partyPhone && typeof window.elosSendWhatsApp === 'function') {
    actions.push({ icon: '💬', label: 'إرسال الفاتورة واتساب', hint: [fullOpts.partyName, fullOpts.partyPhone].filter(Boolean).join(' • '),
      doneText: '✓ اتبعتت', run: async () => ((await sendPurchaseInvoiceWA(fullOpts, fullOpts.partyPhone)) ? undefined : false) });
  }
  (extra || []).forEach(a => { if (a) actions.push(a); });
  if (!actions.length || !window.ElosPostPurchase) return;
  const n = canInvoice ? invoiceOpts.items.length : 0;
  await window.ElosPostPurchase.open({
    title: '✅ تم التوريد',
    lines: canInvoice ? [
      invoiceOpts.partyName ? `🏪 ${invoiceOpts.partyName}` : '',
      `📦 ${n} ${n === 1 ? 'صنف' : 'أصناف'} • الإجمالي ${fmt(invoiceOpts.total)} ج.م`
    ] : []
  , actions });
}
window.openPostPurchaseActions = openPostPurchaseActions;

/** سطر فاتورة لجهاز: «Apple iPhone 13» + السعة/اللون/الحالة/IMEI */
function devicePrintLine(type, model, d, cost) {
  const conditions = { new: 'جديد', used: 'مستعمل', like_new: 'شبه جديد', faulty: 'عاطل' };
  const details = [d.storage, d.color, conditions[d.condition] || '', d.imei1 ? 'IMEI: ' + d.imei1 : ''].filter(Boolean).join(' • ');
  const c = Number(cost) || 0;
  return { name: `${type || ''} ${model || ''}`.trim() || 'جهاز', details, qty: 1, unitCost: c, total: c };
}

// ═══════════════════════════════════════════════════════════════

