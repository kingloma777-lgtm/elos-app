// ═══════════════════════════════════════════════════════════════
// 🎧 ELOS ACCESSORY SALES SYSTEM - v1.2 (Using Shared Utils)
// ═══════════════════════════════════════════════════════════════

// Fallbacks if utils.js not loaded yet
if (!window.Logger) window.Logger = { log: () => {}, warn: () => {}, error: console.error, debug: () => {}, info: () => {} };
if (!window.fmt) window.fmt = (n, decimals = 2) => Number(n || 0).toLocaleString('en-US', { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
if (!window.escapeHtml) window.escapeHtml = (text) => { if (text === null || text === undefined) return ''; const div = document.createElement('div'); div.textContent = String(text); return div.innerHTML; };
const fmt = window.fmt;
const escapeHtml = window.escapeHtml;

// ═════════════════════════════════════
// 🛠️ UTILITIES (Using Shared)
// ═════════════════════════════════════

// Use shared utilities if available, otherwise fallback
const todayISO = window.SalesShared?.todayISO || (() => new Date().toISOString().slice(0, 10));
const debounce = window.SalesShared?.debounce || function(func, delay = 300) {
  let timeoutId;
  return function (...args) {
    clearTimeout(timeoutId);
    timeoutId = setTimeout(() => func.apply(this, args), delay);
  };
};
const throttle = window.SalesShared?.throttle || function(func, limit = 100) {
  let inThrottle;
  return function (...args) {
    if (!inThrottle) {
      func.apply(this, args);
      inThrottle = true;
      setTimeout(() => inThrottle = false, limit);
    }
  };
};

// Debounced search using shared constants
const searchDebounceDelay = window.SalesConstants?.TIMING.SEARCH_DEBOUNCE || 200;
const debouncedRenderTable = debounce(renderTable, searchDebounceDelay);

// ═════════════════════════════════════
// 💾 CACHE SYSTEM (Using Shared)
// ═════════════════════════════════════
// Use shared cache if available, otherwise create local one
const SalesCache = window.SalesShared?.createCache('accessorySalesCache') || {
  data: null,
  timestamp: null,
  cacheKey: null,
  duration: window.SalesConstants?.CACHE.DURATION || 5 * 60 * 1000,
  
  set(sales, key) {
    this.data = sales;
    this.timestamp = Date.now();
    this.cacheKey = key;
    try {
      sessionStorage.setItem('accessorySalesCache', JSON.stringify({
        data: sales,
        timestamp: this.timestamp,
        cacheKey: key
      }));
    } catch (e) {
      Logger.warn('Cache storage failed:', e);
    }
  },
  
  get() {
    if (this.data && this.timestamp && (Date.now() - this.timestamp < this.duration)) {
      return this.data;
    }
    
    try {
      const cached = sessionStorage.getItem('accessorySalesCache');
      if (cached) {
        const { data, timestamp, cacheKey } = JSON.parse(cached);
        if (Date.now() - timestamp < this.duration) {
          this.data = data;
          this.timestamp = timestamp;
          this.cacheKey = cacheKey;
          return data;
        }
      }
    } catch (e) {
      Logger.warn('Cache retrieval failed:', e);
    }
    
    return null;
  },
  
  invalidate() {
    this.data = null;
    this.timestamp = null;
    this.cacheKey = null;
    try {
      sessionStorage.removeItem('accessorySalesCache');
    } catch (e) {}
  },
  
  isValid() {
    return this.data && this.timestamp && (Date.now() - this.timestamp < this.duration);
  }
};

// ═════════════════════════════════════
// 🔔 TOAST NOTIFICATION SYSTEM
// ═════════════════════════════════════
function createToastContainer() {
  if (document.getElementById('toast-container')) return;
  const container = document.createElement('div');
  container.id = 'toast-container';
  container.style.cssText = `
    position: fixed;
    top: 80px;
    left: 50%;
    transform: translateX(-50%);
    z-index: 10000;
    display: flex;
    flex-direction: column;
    gap: 12px;
    pointer-events: none;
  `;
  document.body.appendChild(container);
}

function showToast(message, type = 'info', duration = 3000) {
  createToastContainer();
  
  const toast = document.createElement('div');
  const icons = {
    success: '✅',
    error: '❌',
    warning: '⚠️',
    info: 'ℹ️'
  };
  
  const colors = {
    success: '#10b981',
    error: '#ef4444',
    warning: '#f59e0b',
    info: '#8b5cf6'
  };
  
  toast.innerHTML = `
    <div style="
      background: linear-gradient(135deg, #1a1f29 0%, #151921 100%);
      border: 1px solid ${colors[type]};
      border-radius: 12px;
      padding: 14px 20px;
      color: #e6e8ee;
      box-shadow: 0 8px 32px rgba(0,0,0,0.4), 0 0 0 1px ${colors[type]}40;
      display: flex;
      align-items: center;
      gap: 12px;
      min-width: 300px;
      max-width: 500px;
      pointer-events: auto;
      animation: slideIn 0.3s ease-out;
      font-family: system-ui, 'Cairo', sans-serif;
      font-size: 14px;
      font-weight: 500;
    ">
      <span style="font-size: 20px;">${icons[type]}</span>
      <span style="flex: 1;">${escapeHtml(message)}</span>
    </div>
  `;
  
  if (!document.getElementById('toast-animations')) {
    const style = document.createElement('style');
    style.id = 'toast-animations';
    style.textContent = `
      @keyframes slideIn {
        from { opacity: 0; transform: translateY(-20px); }
        to { opacity: 1; transform: translateY(0); }
      }
      @keyframes slideOut {
        from { opacity: 1; transform: translateY(0); }
        to { opacity: 0; transform: translateY(-20px); }
      }
    `;
    document.head.appendChild(style);
  }
  
  const container = document.getElementById('toast-container');
  container.appendChild(toast);
  
  setTimeout(() => {
    toast.style.animation = 'slideOut 0.3s ease-out';
    setTimeout(() => toast.remove(), 300);
  }, duration);
}

// ═════════════════════════════════════
// 🔄 LOADING SPINNER
// ═════════════════════════════════════
let isLoading = false;

function createSpinner() {
  if (document.getElementById('loading-spinner')) return;
  
  const spinner = document.createElement('div');
  spinner.id = 'loading-spinner';
  spinner.style.cssText = `
    position: fixed;
    top: 50%;
    left: 50%;
    transform: translate(-50%, -50%);
    z-index: 9999;
    display: none;
  `;
  
  spinner.innerHTML = `
    <div style="
      width: 60px;
      height: 60px;
      border: 4px solid rgba(139, 92, 246, 0.1);
      border-top-color: #8b5cf6;
      border-radius: 50%;
      animation: spin 0.8s linear infinite;
    "></div>
  `;
  
  if (!document.getElementById('spinner-animations')) {
    const style = document.createElement('style');
    style.id = 'spinner-animations';
    style.textContent = `
      @keyframes spin {
        to { transform: rotate(360deg); }
      }
    `;
    document.head.appendChild(style);
  }
  
  document.body.appendChild(spinner);
}

function showLoading() {
  createSpinner();
  document.getElementById('loading-spinner').style.display = 'block';
  isLoading = true;
}

function hideLoading() {
  const spinner = document.getElementById('loading-spinner');
  if (spinner) spinner.style.display = 'none';
  isLoading = false;
}

// ═════════════════════════════════════
// 🌐 API CALLS
// ═════════════════════════════════════
/**
 * باراميترات الطلب — **مصدر واحد** للقايمة وللتلخيص (Phase 5).
 * الفئة والمخزن والبحث نزلوا السيرفر عشان الشريحة تحسب **نفس** صفوف
 * الجدول بالظبط؛ الفلترة في الكلاينت كانت بتخلّيها تحسب أكتر.
 */
function accQueryParams({ fromISO, toISO, type }) {
  const p = new URLSearchParams();
  if (fromISO) p.set('from', fromISO);
  if (toISO) p.set('to', toISO);
  if (type && type !== 'all') p.set('type', type);

  const cat = document.getElementById('fCategory')?.value || '';
  if (cat) p.set('category', cat);
  const warehouseId = window.WarehouseHandler?.getCurrentWarehouseId('accessory_sales');
  if (warehouseId) p.set('warehouse_id', warehouseId);
  const term = (document.getElementById('q')?.value || '').trim();
  if (term) p.set('search', term);
  return p;
}

async function loadAccessoryMovements({ fromISO, toISO, type, page, pageSize }) {
  const p = accQueryParams({ fromISO, toISO, type });
  // ── ترقيم server-side (Phase 5) — الدَين المسجّل من Phase 2 ──
  p.set('page', String(page || 1));
  p.set('pageSize', String(pageSize || 50));
  // «بيع فقط» لازم يفضّل يعرض البيع اللي اتعمله مرتجع (زي ما كان)
  if (type === 'sale') p.set('include_returned', 'true');

  const res = await fetch('elos-db://accessory-movements?' + p.toString());
  if (!res.ok) throw new Error(await res.text());

  const body = await res.json();
  if (Array.isArray(body)) return { rows: body, total: body.length, pageSize: body.length || 50 };
  return {
    rows: body.data || [],
    total: body.pagination?.total || 0,
    pageSize: body.pagination?.pageSize || (pageSize || 50)
  };
}

/** قايمة الفئات المتاحة — من السيرفر مش من الصفحة المحمّلة */
async function loadCategoryFacets({ fromISO, toISO, type }) {
  try {
    const p = accQueryParams({ fromISO, toISO, type });
    p.delete('category');
    p.set('facets', 'true');
    // نفس شرط الجدول: «بيع فقط» بيعرض البيع المرتجع، فالفئات لازم تشوفه برضه
    if (type === 'sale') p.set('include_returned', 'true');
    const res = await fetch('elos-db://accessory-movements?' + p.toString());
    if (!res.ok) return [];
    return (await res.json()).categories || [];
  } catch (e) { return []; }
}

// ═════════════════════════════════════
// 📊 STATE MANAGEMENT (Using Shared)
// ═════════════════════════════════════
let allMovements = [];
let filteredMovements = [];
let serverTotal = 0;     // إجمالي الفترة — من السيرفر مش من طول القايمة
let lastFilterKey = null;

// حالة الترقيم — بسيطة وظاهرة دايمًا (كان في نظام «عرض الكل» و«اقفز لصفحة»
// وشريط بيستخبى لحد ما تعمل سكرول 40%؛ اتشالوا لصالح شريط الترقيم الموحّد)
let currentPage = 1;
let rowsPerPage = 50;

// ═════════════════════════════════════
// 🎨 RENDERING FUNCTIONS
// ═════════════════════════════════════

function getTypeLabel(type) {
  const labels = {
    sale: 'بيع',
    return: 'مرتجع',
    purchase: 'شراء',
    adjustment_increase: 'تسوية (زيادة)',
    adjustment_decrease: 'تسوية (نقص)',
    transfer_in: 'تحويل وارد',
    transfer_out: 'تحويل صادر'
  };
  return labels[type] || type || 'غير محدد';
}

/** شريحة نوع العملية — .led-state من ledger.css (بدل .status-badge المحلية) */
function typeBadge(type) {
  if (type === 'return') {
    return '<span class="led-state led-state--returned"><i data-lucide="rotate-ccw"></i>مرتجع</span>';
  }
  return '<span class="led-state led-state--done"><i data-lucide="check"></i>بيع</span>';
}

// ── التنسيقات الموحّدة ─────────────────────────────────────────
// فلوس: fmtMoney حصريًا — هي اللي currency-relabel.js بيفهمها.
const money = (n) => window.fmtMoney(Number(n) || 0, { abbrev: false, currency: false });

// تواريخ: صيغة واحدة في الصفحة كلها — ar-EG بأرقام لاتينية.
// كانت en-US هنا، يعني الصفحة كانت بتعرض «Aug 12, 2026» في واجهة عربية.
function fmtDate(raw) {
  if (!raw) return '—';
  const d = new Date(String(raw).replace(' ', 'T'));
  if (!Number.isFinite(d.getTime())) return '—';
  return d.toLocaleDateString('ar-EG-u-nu-latn', { year: 'numeric', month: 'short', day: 'numeric' })
    + ' · ' + d.toLocaleTimeString('ar-EG-u-nu-latn', { hour: '2-digit', minute: '2-digit' });
}

/**
 * صف الجدول على قالب المخازن.
 *
 * الإجراءات: أزرار ظاهرة (تفاصيل / مرتجع / طباعة) + قائمة ⋯ للباقي.
 * قبل كده كانت أزرار إيموجي بلابل نصية جوّه خلية واحدة.
 *
 * ⚠️ فخ 7 من خطة المخازن: قايمة الـ⋯ لازم تتنقل لـ<body> وقت الفتح، لأن أي
 * أب فيه backdrop-filter/transform بيعمل containing block لـposition:fixed
 * فالقايمة بتتقص جوه الجدول. النقل في toggleAccRowMenu تحت.
 */
function rowHtml(m) {
  const isReturn = m.type === 'return';
  const qty = Math.abs(Number(m.quantity) || 0);
  const returnedQty = Number(m.returned_quantity) || 0;
  const available = qty - returnedQty;

  const customer = (m.client_name && String(m.client_name).trim())
    || (m.supplier_name && String(m.supplier_name).trim())
    || '—';

  // شارة المرتجع الجزئي — المعلومة دي ماكانتش ظاهرة في الجدول خالص قبل كده،
  // رغم إنها بتغيّر الأرقام (الـKPIs بتخصمها من Phase 0).
  const partialTag = (!isReturn && returnedQty > 0 && available > 0)
    ? ` <span class="wh-badge wh-badge--warn" title="اترجع ${returnedQty} من ${qty}">مرتجع جزئي</span>`
    : '';

  const menuItems = [];
  // 📒 سجل الصنف — تفكيك كامل للصنف ده (القرار 8)
  menuItems.push(
    `<button class="wh-menu-item" onclick="closeAccRowMenus(); openAccessoryItemLedger(${m.id})">
       <i data-lucide="history"></i><span>سجل الصنف</span>
     </button>`);
  menuItems.push(
    `<button class="wh-menu-item" onclick="closeAccRowMenus(); showSaleDetails(${m.id})">
       <i data-lucide="file-text"></i><span>كل التفاصيل</span>
     </button>`);

  const menu = `
    <div class="wh-menu">
      <button class="wh-row-btn" onclick="toggleAccRowMenu(event, ${m.id})" title="إجراءات أكتر" aria-label="إجراءات أكتر">
        <i data-lucide="more-horizontal"></i>
      </button>
      <div class="wh-menu-list">${menuItems.join('')}</div>
    </div>`;

  const canReturn = !isReturn && m.invoice_number && available > 0;
  const canPrint = m.invoice_number;

  const actions = `
    <button class="wh-row-btn" onclick="showSaleDetails(${m.id})" title="تفاصيل" aria-label="تفاصيل">
      <i data-lucide="eye"></i>
    </button>
    ${canReturn ? `<button class="wh-row-btn" onclick="openAccessoryReturn(${m.id})" title="مرتجع" aria-label="مرتجع">
      <i data-lucide="rotate-ccw"></i>
    </button>` : ''}
    ${canPrint ? `<button class="wh-row-btn" onclick="printAccessoryInvoice('${escapeHtml(String(m.invoice_number))}')" title="طباعة الفاتورة" aria-label="طباعة">
      <i data-lucide="printer"></i>
    </button>` : ''}${menu}`;

  return `<tr class="${isReturn ? 'led-row--returned' : ''}" data-mv-id="${m.id}">
    <td>${fmtDate(m.created_at)}</td>
    <td><strong>${escapeHtml(m.accessory_name || '—')}</strong>${partialTag}</td>
    <td>${escapeHtml(m.category || '—')}</td>
    <td class="num">${qty.toLocaleString('en-US')}</td>
    <td class="num">${money(m.unit_price)}</td>
    <td class="num"><strong>${money(Math.abs(Number(m.total_price) || 0))}</strong></td>
    <td>${escapeHtml(customer)}</td>
    <td>${typeBadge(m.type)}</td>
    <td><div class="wh-row-actions">${actions}</div></td>
  </tr>`;
}

// ── قايمة الـ⋯ في الصف — بتتنقل لـ<body> عشان تعدّي فخ الـcontaining block
let accMenuHome = null;

window.closeAccRowMenus = function () {
  document.querySelectorAll('.wh-menu.is-open').forEach(w => w.classList.remove('is-open'));
  document.querySelectorAll('body > .wh-menu-list.wh-menu-floating').forEach(l => {
    l.classList.remove('wh-menu-floating');
    l.removeAttribute('style');
    if (accMenuHome) accMenuHome.appendChild(l);
  });
  accMenuHome = null;
};

window.toggleAccRowMenu = function (event) {
  event.stopPropagation();
  const wrap = event.currentTarget.closest('.wh-menu');
  if (!wrap) return;
  const wasOpen = wrap.classList.contains('is-open');
  window.closeAccRowMenus();
  if (wasOpen) return;

  const list = wrap.querySelector('.wh-menu-list');
  if (!list) return;

  const r = event.currentTarget.getBoundingClientRect();
  wrap.classList.add('is-open');

  accMenuHome = wrap;
  list.classList.add('wh-menu-floating');
  document.body.appendChild(list);

  list.style.position = 'fixed';
  list.style.display = 'block';
  list.style.insetInlineEnd = 'auto';
  list.style.top = '0px';
  list.style.left = '0px';

  // بنقلبها فوق الزرار لو مفيش مكان تحته — ده اللي بيخلّي آخر صف يشتغل
  const lw = list.offsetWidth, lh = list.offsetHeight;
  const top = (window.innerHeight - r.bottom > lh + 12) ? r.bottom + 6 : r.top - lh - 6;
  const left = Math.min(Math.max(8, r.right - lw), window.innerWidth - lw - 8);
  list.style.top = Math.max(8, top) + 'px';
  list.style.left = left + 'px';

  if (window.lucide?.createIcons) window.lucide.createIcons();
};

document.addEventListener('click', () => window.closeAccRowMenus());
window.addEventListener('scroll', () => window.closeAccRowMenus(), true);

/** 📒 سجل الصنف للإكسسوار بتاع الحركة دي — المدى الافتراضي فلتر الصفحة */
window.openAccessoryItemLedger = function (movementId) {
  const m = (allMovements || []).find(x => x.id === movementId);
  if (!m) { showToast('تعذّر العثور على الحركة', 'error'); return; }
  if (typeof window.openItemLedger !== 'function') {
    showToast('مكوّن سجل الصنف غير محمّل', 'error');
    return;
  }
  if (!m.accessory_id) { showToast('الحركة دي مش مربوطة بصنف', 'warning'); return; }
  const { from, to } = currentRange();
  // ⚠️ أسماء المفاتيح من عقد js/item-ledger.js: id/label — مش itemId/title.
  // المكوّن بيخرج صامت لو الـid ناقص، فالخطأ ده مابيبانش غير بالفحص.
  window.openItemLedger({
    kind: 'accessories',
    side: 'sales',
    id: m.accessory_id,
    label: m.accessory_name || 'إكسسوار',
    from, to
  });
};

// ═════════════════════════════════════
// 🔎 الفلترة في الكلاينت
// ═════════════════════════════════════
/**
 * السيرفر بيفلتر بالتاريخ والنوع؛ اللي هنا هو البحث والفئة —
 * الاتنين اختيارات مشتقة من نفس النتيجة فمالهمش لزمة دورة سيرفر.
 */
function applyFiltersLocal() {
  // ⚠️ المخزن والفئة والبحث نزلوا **السيرفر** (Phase 5) — الفلترة هنا
  //    كانت بتخلّي التلخيص يشوف صفوف أكتر من اللي الجدول بيعرضها.
  //    فضل فلتر النوع بس: هو بيبدّل **شكل الصفوف المعروضة** (بيع/مرتجع)
  //    والشرايح بتوصف المبيعات، فبيتعامل معاه في updateStats صراحةً.
  // فلتر النوع بقى على السيرفر (boot بيبعت النوع) — الصفحة جاية مفلترة
  return allMovements;
}

/** يملّي قايمة الفئات من الداتا نفسها */
function populateCategoryFilter(cats) {
  const sel = document.getElementById('fCategory');
  if (!sel) return;
  const keep = sel.value;
  const list = cats || [];
  sel.innerHTML = '<option value="">كل الفئات</option>'
    + list.map(c => `<option value="${escapeHtml(c)}">${escapeHtml(c)}</option>`).join('');
  if (list.includes(keep)) sel.value = keep;
}

// ═════════════════════════════════════
// 🎬 الرسم
// ═════════════════════════════════════
function renderTable() {
  const tbody = document.getElementById('tbody');
  if (!tbody) return;

  filteredMovements = applyFiltersLocal();

  // ⚠️ مفيش تقطيع — الصفحة جاية **مقطوعة من السيرفر**. `serverTotal` هو
  //    إجمالي الفترة، و`filteredMovements` هي صفوف الصفحة الحالية بس.
  const total = serverTotal;
  const totalPages = Math.max(1, Math.ceil(total / rowsPerPage));
  const start = (currentPage - 1) * rowsPerPage;

  tbody.innerHTML = filteredMovements.map(rowHtml).join('');

  const emptyEl = document.getElementById('empty');
  const wrapEl = document.querySelector('.wh-table-wrap');
  const shown = filteredMovements.length;
  if (emptyEl) emptyEl.style.display = shown === 0 ? '' : 'none';
  if (wrapEl) wrapEl.style.display = shown === 0 ? 'none' : '';

  const resCount = document.getElementById('resCount');
  if (resCount) resCount.textContent = total.toLocaleString('en-US');

  renderPager(total, totalPages, start, filteredMovements.length);
  updateStats();

  if (window.lucide?.createIcons) window.lucide.createIcons();
}

function renderPager(total, totalPages, start, shown) {
  const pager = document.getElementById('pager');
  if (!pager) return;
  pager.style.display = total > rowsPerPage ? '' : 'none';
  const info = document.getElementById('pagerInfo');
  const pageEl = document.getElementById('pagerPage');
  if (info) info.textContent = total ? `${start + 1}–${start + shown} من ${total}` : '—';
  if (pageEl) pageEl.textContent = `${currentPage} / ${totalPages}`;
  const prev = document.getElementById('pagerPrev');
  const next = document.getElementById('pagerNext');
  if (prev) prev.disabled = currentPage <= 1;
  if (next) next.disabled = currentPage >= totalPages;
}

window.gotoAccPage = function (delta) {
  const totalPages = Math.max(1, Math.ceil(serverTotal / rowsPerPage));
  const next = currentPage + delta;
  if (next < 1 || next > totalPages) return;
  currentPage = next;
  window.boot(false);   // الصفحة الجديدة بتتجاب من السيرفر
  document.querySelector('.wh-table-wrap')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
};

// ═════════════════════════════════════
// 📊 KPIs
// ═════════════════════════════════════

// آخر أرقام محسوبة — «الرقم جه منين» بيقرا منها بدل ما يعيد الحساب
let kpiSnapshot = null;

/**
 * 🐞 حاجتين كانوا بيرفعوا الأرقام فوق الحقيقة:
 *  (1) لما الفلتر «كل الحركات» الـAPI بيرجّع صفوف البيع المرتجعة كمان
 *      (استبعادها بيحصل بس لما type=sale)، وكانت بتتجمع عادي.
 *  (2) المرتجع الجزئي (returned_quantity) كان متجاهل تمامًا.
 * الاتنين بيتحلوا بـ netFactor المشتركة — نفس دلالة التقارير بالظبط.
 *
 * والتكلفة على cost_at_sale (لقطة وقت البيع) مع الوقوع على purchase_price
 * للحركات الأقدم من العمود ده.
 */
async function updateStats() {
  const type = document.getElementById('typeFilter')?.value || 'all';
  const set = (id, v) => { const el = document.getElementById(id); if (el) el.textContent = v; };

  // ⚠️ فلتر «مرتجع» بيعرض صفوف المرتجعات — والشرايح بتوصف **المبيعات**،
  //    فبتتصفّر زي ما كانت بالظبط قبل النقل للسيرفر.
  if (type === 'return') {
    kpiSnapshot = { count: 0, qty: 0, revenue: 0, cost: 0, profit: 0, returned_count: 0, returned_value: 0, by_category: [] };
  } else {
    const { from, to } = currentRange();
    const p = accQueryParams({ fromISO: from, toISO: to, type });
    p.set('stats', 'true');
    try {
      const res = await fetch('elos-db://accessory-movements?' + p.toString());
      if (!res.ok) throw new Error(await res.text());
      kpiSnapshot = await res.json();
    } catch (e) {
      Logger.error('[KPI] فشل جلب التلخيص:', e);
      kpiSnapshot = null;
    }
  }

  const k = kpiSnapshot || { count: 0, revenue: 0, profit: 0, qty: 0, returned_count: 0 };
  set('kCount', Number(k.count || 0).toLocaleString('en-US'));
  set('kTotal', money(k.revenue));
  set('kProfit', money(k.profit));
  set('kQty', Math.round(Number(k.qty) || 0).toLocaleString('en-US'));
  set('kReturns', Number(k.returned_count || 0).toLocaleString('en-US'));

  // شريحة المرتجعات بتظهر بس لما يكون فيه مرتجعات فعلاً
  const has = Number(k.returned_count || 0) > 0;
  const chip = document.getElementById('kpiReturnsChip');
  const sep = document.getElementById('kpiReturnsSep');
  if (chip) { chip.classList.toggle('is-empty', !has); chip.style.display = has ? '' : 'none'; }
  if (sep) sep.style.display = has ? '' : 'none';

  updateBestSellers(filteredMovements.filter(m => m.type === 'sale'));
}

// ── «الرقم جه منين» ──────────────────────────────────────────
window.closeKpiBreakdown = function () {
  document.getElementById('kpiBreakdownModal')?.classList.remove('show');
};

window.showKpiBreakdown = function (kind) {
  if (!kpiSnapshot) return;
  const k = kpiSnapshot;

  const titleEl = document.getElementById('kpiBreakdownTitle');
  const bodyEl = document.getElementById('kpiBreakdownBody');
  if (!titleEl || !bodyEl) return;

  // ⚠️ التفكيك كمان من السيرفر (by_category) — لو اتحسب هنا كان هيرجع
  //    يختلف عن الشريحة بنفس السبب اللي Phase 5 موجودة عشانه.
  const specs = {
    count:  { title: 'العمليات', col: 'عمليات', get: v => v.count, fmt: n => Number(n || 0).toLocaleString('en-US'), sum: k.count },
    total:  { title: 'إجمالي المبيعات', col: 'الإجمالي', get: v => v.revenue, fmt: money, sum: k.revenue },
    profit: { title: 'صافي الربح', col: 'الربح', get: v => v.profit, fmt: money, sum: k.profit },
    qty:    { title: 'القطع المباعة', col: 'قطع', get: v => v.qty, fmt: n => Math.round(Number(n) || 0).toLocaleString('en-US'), sum: k.qty }
  };
  const spec = specs[kind];
  if (!spec) return;

  titleEl.textContent = spec.title + ' — الرقم جه منين';

  const list = (k.by_category || [])
    .map(v => ({ name: v.category, val: spec.get(v) }))
    .filter(r => r.val !== 0)
    .sort((a, b) => b.val - a.val);

  const parts = [];
  if (!list.length) {
    parts.push('<div class="led-bd-note">مفيش عمليات في الفترة دي.</div>');
  } else {
    parts.push('<table class="led-bd"><thead><tr><th>الفئة</th><th>' + spec.col + '</th></tr></thead><tbody>');
    list.forEach(r => {
      parts.push('<tr><td>' + escapeHtml(r.name) + '</td><td>' + spec.fmt(r.val) + '</td></tr>');
    });
    parts.push('</tbody><tfoot><tr><td>الإجمالي</td><td>' + spec.fmt(spec.sum) + '</td></tr></tfoot></table>');
  }

  if (Number(k.returned_count || 0) > 0) {
    parts.push('<div class="led-bd-note">➕ ' + Number(k.returned_count).toLocaleString('en-US')
      + ' عملية مرتجع في الفترة — مستبعدة من الأرقام دي زي ما التقارير بتعمل.</div>');
  }

  bodyEl.innerHTML = parts.join('');
  document.getElementById('kpiBreakdownModal')?.classList.add('show');
};

/** شريحة المرتجعات بتفلتر بالضغط — نفس نمط «تحت الحد الأدنى» في المخازن */
window.filterReturnedOnly = function () {
  const sel = document.getElementById('typeFilter');
  if (!sel) return;
  sel.value = sel.value === 'return' ? 'all' : 'return';
  currentPage = 1;
  window.boot(false);
};

/** الأكثر مبيعًا — بيتحسب على المبيعات الصافية بس (المرتجع مستبعد) */
function updateBestSellers(rows) {
  const box = document.getElementById('bestSellers');
  if (!box) return;

  const byItem = {};
  rows.forEach(m => {
    const totalQty = Math.abs(Number(m.quantity) || 0);
    if (!totalQty) return;
    const netQty = totalQty - (Number(m.returned_quantity) || 0);
    if (netQty <= 0) return;
    const name = m.accessory_name || 'بدون اسم';
    byItem[name] = byItem[name] || { qty: 0, total: 0 };
    byItem[name].qty += netQty;
    byItem[name].total += (Math.abs(Number(m.total_price) || 0) / totalQty) * netQty;
  });

  const top = Object.entries(byItem)
    .sort((a, b) => b[1].qty - a[1].qty)
    .slice(0, 5);

  if (!top.length) {
    box.innerHTML = '<div class="led-rank"><span class="led-rank-name">مفيش مبيعات في الفترة دي</span></div>';
    return;
  }

  box.innerHTML = top.map(([name, v], i) => `
    <div class="led-rank">
      <span class="led-rank-no led-rank-no--${i + 1}">${i + 1}</span>
      <span class="led-rank-name">${escapeHtml(name)}
        <span class="led-rank-sub">${Math.round(v.qty).toLocaleString('en-US')} قطعة</span>
      </span>
      <span class="led-rank-val">${money(v.total)}</span>
    </div>`).join('');
}
// ═════════════════════════════════════
// 🔄 مرتجع إكسسوار في صف المنتج (مكوّن موحّد)
// ═════════════════════════════════════
window.openAccessoryReturn = function(movementId) {
  const m = (allMovements || []).find(x => x.id === movementId);
  if (!m) { showToast('تعذّر العثور على الحركة', 'error'); return; }
  if (m.type !== 'sale') { showToast('هذه الحركة غير قابلة للإرجاع', 'warning'); return; }
  if (typeof window.openInlineReturn !== 'function') { showToast('مكوّن المرتجع غير محمّل', 'error'); return; }

  const totalQty = Math.abs(Number(m.quantity) || 1);
  const available = totalQty - (Number(m.returned_quantity) || 0);
  if (available <= 0) { showToast('تم إرجاع كل الكمية بالفعل', 'warning'); return; }

  // سعر الوحدة الفعلي المدفوع = إجمالي السطر ÷ الكمية (يشمل الخصم)
  const unitRefund = Math.abs(Number(m.total_price) || 0) / totalQty;
  window.openInlineReturn({
    invoice_number: m.invoice_number,
    sale_id: m.id,
    item_type: 'accessory',
    item_name: m.accessory_name || 'إكسسوار',
    max_qty: available,
    unit_price: unitRefund,
    default_refund: unitRefund * available,
    payment_method: m.payment_method,
    onDone: () => window.boot(false),
  });
};

// ═════════════════════════════════════
// 🖨️ طباعة فاتورة (نفس شكل الطباعة عند البيع)
// ═════════════════════════════════════
window.printAccessoryInvoice = async function(invoiceNumber) {
  if (!invoiceNumber || !invoiceNumber.trim()) {
    showToast('لا يوجد رقم فاتورة لهذه العملية', 'warning');
    return;
  }
  try {
    showToast('جاري تحميل الفاتورة...', 'info');
    const res = await fetch(`elos-db://invoice/${encodeURIComponent(invoiceNumber.trim())}`);
    if (!res.ok) throw new Error(await res.text());
    const invoice = await res.json();

    const invoiceDate = invoice.created_at ? new Date(invoice.created_at) : new Date();
    const items = (invoice.items || []).map(item => ({
      name: item.item_type === 'device' ? ((item.type || '') + ' ' + (item.model || 'جهاز')).trim()
        : (item.item_type === 'repair_part' ? (item.item_name || 'قطعة غيار') : (item.item_name || 'إكسسوار')),
      // 🧾 price المخزّن شامل الضريبة (إجمالي السطر) — نعرض الصافي والضريبة سطر لوحده
      price: (Number(item.price) || 0) - (Number(item.vat_amount) || 0),
      qty: Number(item.quantity) || 1,
      details: [item.storage, item.color, item.condition].filter(Boolean).join('·'),
      imei: item.imei1 || '',
      discount: 0
    }));
    const invVat = Number(invoice.total_vat) || 0;

    // ✅ استخدام التصميم المشترك
    const receiptHTML = buildReceiptHTML({
      invoiceNumber: invoiceNumber,
      dateStr: invoiceDate.toLocaleDateString('ar-EG-u-nu-latn'),
      timeStr: invoiceDate.toLocaleTimeString('ar-EG-u-nu-latn', { hour: '2-digit', minute: '2-digit' }),
      customerName: invoice.customer_name || '',
      items: items,
      subtotal: (Number(invoice.total_amount) || 0) - invVat,
      totalDiscount: Number(invoice.total_discount) || 0,
      vatAmount: invVat,
      vatRate: Number(invoice.vat_rate) || 0,
      sellerName: invoice.seller_name || '',
      // 📝 ملاحظة الفاتورة المتسجّلة (Migration 186)
      invoiceNote: invoice.invoice_note || '',
      total: Number(invoice.total_paid) || 0,
      paymentMethod: invoice.payment_method || 'cash',
      splitMethods: invoice.payment_methods ? (typeof invoice.payment_methods === 'string' ? JSON.parse(invoice.payment_methods) : invoice.payment_methods) : null
    });

    // ✅ مسار الطباعة الموحّد (حراري أو A4 حسب الإعدادات) — receipt-builder.js
    printReceiptHTML(receiptHTML, '🖨️ تم إرسال الفاتورة للطابعة');
  } catch (e) {
    Logger.error('Print accessory invoice error:', e);
    showToast('خطأ في طباعة الفاتورة: ' + (e.message || 'فاتورة غير موجودة'), 'error');
  }
};

// ═════════════════════════════════════
// 📄 SALE DETAILS MODAL
// ═════════════════════════════════════
window.showSaleDetails = function(movementId) {
  const movement = allMovements.find(m => m.id === movementId);
  if (!movement) {
    showToast('لم يتم العثور على العملية', 'error');
    return;
  }
  
  const modal = document.getElementById('saleModal');
  const detailsDiv = document.getElementById('saleDetails');

  // ⚠️ كل قيمة جاية من المستخدم في القالب ده لازم تعدّي على escapeHtml —
  // اسم الصنف والعميل والمورد والملاحظات كلها بيكتبها المستخدم وبتترسم
  // بـinnerHTML. escapeHtml كان مستورد فوق ومش مستخدم في الملف ده أصلاً.
  detailsDiv.innerHTML = `
    <div class="detail-row">
      <span class="detail-label">رقم العملية</span>
      <span class="detail-value">#${movement.id}</span>
    </div>
    <div class="detail-row">
      <span class="detail-label">التاريخ</span>
      <span class="detail-value">${fmtDate(movement.created_at)}</span>
    </div>
    <div class="detail-row">
      <span class="detail-label">نوع العملية</span>
      <span class="detail-value">${typeBadge(movement.type)}</span>
    </div>
    <div class="detail-row">
      <span class="detail-label">المنتج</span>
      <span class="detail-value"><strong>${escapeHtml(movement.accessory_name || '-')}</strong></span>
    </div>
    <div class="detail-row">
      <span class="detail-label">الفئة</span>
      <span class="detail-value">${escapeHtml(movement.category || '-')}</span>
    </div>
    <div class="detail-row">
      <span class="detail-label">الباركود</span>
      <span class="detail-value">${escapeHtml(movement.barcode || '-')}</span>
    </div>
    <div class="detail-row">
      <span class="detail-label">الكمية</span>
      <span class="detail-value"><strong>${movement.type === 'sale' ? Math.abs(movement.quantity || 0) : (movement.quantity || 0)}</strong></span>
    </div>
    <div class="detail-row">
      <span class="detail-label">سعر الوحدة</span>
      <span class="detail-value">${money(movement.unit_price || 0)}</span>
    </div>
    ${(movement.discount || 0) > 0 ? `
    <div class="detail-row">
      <span class="detail-label">السعر قبل الخصم</span>
      <span class="detail-value"><s style="color:var(--text-muted)">${money((movement.unit_price || 0) * Math.abs(movement.quantity || 1))}</s></span>
    </div>
    <div class="detail-row">
      <span class="detail-label">الخصم</span>
      <span class="detail-value" style="color:var(--danger)">- ${money(movement.discount)}</span>
    </div>
    ` : ''}
    <div class="detail-row">
      <span class="detail-label">الإجمالي${(movement.discount || 0) > 0 ? ' بعد الخصم' : ''}</span>
      <span class="detail-value"><strong>${money(movement.total_price || 0)}</strong></span>
    </div>
    ${movement.payment_method ? `
    <div class="detail-row">
      <span class="detail-label">طريقة الدفع</span>
      <span class="detail-value">${movement.payment_method === 'cash' ? '💵 كاش' : movement.payment_method === 'deferred' ? '📋 آجل' : movement.payment_method === 'mobile_wallet' ? '📱 محفظة' : movement.payment_method === 'bank' ? '🏦 بنكي' : movement.payment_method === 'split' ? '➗ تقسيم' : escapeHtml(movement.payment_method)}</span>
    </div>
    ` : ''}
    ${movement.payment_method === 'deferred' && movement.paid_amount != null ? `
    <div class="detail-row">
      <span class="detail-label">المدفوع</span>
      <span class="detail-value" style="color:var(--success)">${money(movement.paid_amount || 0)}</span>
    </div>
    <div class="detail-row">
      <span class="detail-label">المتبقي</span>
      <span class="detail-value" style="color:var(--danger)">${money(Math.abs(movement.total_price || 0) - (movement.paid_amount || 0))}</span>
    </div>
    ` : ''}
    ${movement.client_name ? `
      <div class="detail-row">
        <span class="detail-label">العميل</span>
        <span class="detail-value">${escapeHtml(movement.client_name)}</span>
      </div>
    ` : ''}
    ${movement.supplier_name ? `
      <div class="detail-row">
        <span class="detail-label">المورد</span>
        <span class="detail-value">${escapeHtml(movement.supplier_name)}</span>
      </div>
    ` : ''}
    <div class="detail-row">
      <span class="detail-label">الكمية قبل</span>
      <span class="detail-value">${movement.quantity_before || 0}</span>
    </div>
    <div class="detail-row">
      <span class="detail-label">الكمية بعد</span>
      <span class="detail-value">${movement.quantity_after || 0}</span>
    </div>
    ${movement.notes ? `
      <div class="detail-row">
        <span class="detail-label">ملاحظات</span>
        <span class="detail-value">${escapeHtml(movement.notes)}</span>
      </div>
    ` : ''}
    ${movement.reason ? `
      <div class="detail-row">
        <span class="detail-label">السبب</span>
        <span class="detail-value">${escapeHtml(movement.reason)}</span>
      </div>
    ` : ''}
  `;

  var btnPrint = document.getElementById('btnPrintSaleInvoice');
  if (btnPrint) {
    if (movement.type === 'sale' && movement.invoice_number) {
      btnPrint.style.display = 'inline-flex';
      btnPrint.onclick = function(ev) { ev.preventDefault(); printAccessoryInvoice(movement.invoice_number); };
    } else {
      btnPrint.style.display = 'none';
      btnPrint.onclick = null;
    }
  }

  modal.classList.add('show');
};
// ═════════════════════════════════════
// 📅 الفترة
// ═════════════════════════════════════
function periodRange(period) {
  const pad = (n) => String(n).padStart(2, '0');
  const iso = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const today = new Date();

  switch (period) {
    case 'today': return { from: iso(today), to: iso(today) };
    case 'week': {
      const d = new Date(); d.setDate(d.getDate() - 6);
      return { from: iso(d), to: iso(today) };
    }
    case '30days': {
      const d = new Date(); d.setDate(d.getDate() - 29);
      return { from: iso(d), to: iso(today) };
    }
    case 'all': return { from: '', to: '' };
    case 'month':
    default: {
      const d = new Date(today.getFullYear(), today.getMonth(), 1);
      return { from: iso(d), to: iso(today) };
    }
  }
}

/** بيرجّع الفترة الفعّالة: المخصصة لو المستخدم اختارها، وإلا المشتقة */
function currentRange() {
  const period = document.getElementById('fPeriod')?.value || 'month';
  if (period === 'custom') {
    return {
      from: document.getElementById('from')?.value || '',
      to: document.getElementById('to')?.value || ''
    };
  }
  return periodRange(period);
}

/** خانتا التاريخ بتظهروا بس في وضع «فترة مخصصة» */
function syncCustomDateInputs() {
  const isCustom = (document.getElementById('fPeriod')?.value || '') === 'custom';
  const fromEl = document.getElementById('from');
  const toEl = document.getElementById('to');
  if (fromEl) fromEl.style.display = isCustom ? '' : 'none';
  if (toEl) toEl.style.display = isCustom ? '' : 'none';
  if (!isCustom) {
    const { from, to } = currentRange();
    if (fromEl) fromEl.value = from;
    if (toEl) toEl.value = to;
  }
}

// ═════════════════════════════════════
// 🚀 التحميل
// ═════════════════════════════════════
window.boot = async function (useCache = true) {
  if (isLoading) return;

  try {
    showLoading();

    const { from, to } = currentRange();

    // بنجيب البيع والمرتجع دايمًا (فلتر النوع بيشتغل على الصفوف المعروضة)،
    // والـKPIs بتفضل شايفة المرتجعات عشان تستبعدها بنفس دلالة التقارير.
    // ⚠️ الفئة والبحث نزلوا السيرفر (Phase 5) فلازم يبقوا جزء من مفتاح
    //    الكاش — من غيرهم تبديل الفلتر بيرجّع نتيجة الفلتر اللي قبله.
    const fCat = document.getElementById('fCategory')?.value || '';
    const fTerm = (document.getElementById('q')?.value || '').trim();
    const uiType = document.getElementById('typeFilter')?.value || 'all';
    const reqType = uiType === 'all' ? 'sales_and_returns' : uiType;
    const cacheKey = `${from}_${to}_${fCat}_${fTerm}_${reqType}`;

    // ⚠️ أي تغيير في الفلاتر بيرجّع لأول صفحة — من غير كده تبديل الفلتر
    //    وإنت على صفحة 3 بيطلب صفحة 3 من نتيجة جديدة (غالبًا فاضية).
    if (lastFilterKey !== null && lastFilterKey !== cacheKey) currentPage = 1;
    lastFilterKey = cacheKey;

    // ⚠️ رقم الصفحة جزء من مفتاح الكاش — الكاش بقى بيخزّن **صفحة** مش
    //    الفترة كلها، فمن غيره الصفحة التانية بترجع صفوف الأولى.
    const pageKey = `${cacheKey}_p${currentPage}_${rowsPerPage}`;

    if (useCache && SalesCache.isValid() && SalesCache.cacheKey === pageKey) {
      const cached = SalesCache.get();
      allMovements = cached.rows || [];
      serverTotal = cached.total || 0;
    } else {
      const res = await loadAccessoryMovements({
        fromISO: from || null,
        toISO: to || null,
        type: reqType,
        page: currentPage,
        pageSize: rowsPerPage
      });
      allMovements = (res.rows || []).filter(m => m.type === 'sale' || m.type === 'return');
      serverTotal = res.total;
      // الكلاينت بيتزامن مع حجم الصفحة الفعلي (الهيلبر المشترك بيسقّفه)
      if (res.pageSize && res.pageSize !== rowsPerPage) rowsPerPage = res.pageSize;
      SalesCache.set({ rows: allMovements, total: serverTotal }, pageKey);
    }

    populateCategoryFilter(await loadCategoryFacets({ fromISO: from || null, toISO: to || null, type: reqType }));
    renderTable();

  } catch (err) {
    if (window.SalesErrorHandler) {
      window.SalesErrorHandler.showError(err, {
        NETWORK_ERROR: 'فشل الاتصال بالخادم. يرجى التحقق من الاتصال.',
        SERVER_ERROR: 'حدث خطأ في الخادم. يرجى المحاولة مرة أخرى.'
      }, {
        duration: window.SalesConstants?.NOTIFICATIONS.ERROR_DURATION || 5000
      });
    } else {
      Logger.error('Boot error:', err);
      showToast('فشل تحميل البيانات: ' + err.message, 'error');
    }
    allMovements = [];
    renderTable();
  } finally {
    hideLoading();
  }
};

function forceRefresh() {
  SalesCache.invalidate();
  window.boot(false);
}

// ═════════════════════════════════════
// 🔌 الربط
// ═════════════════════════════════════
document.addEventListener('DOMContentLoaded', () => {
  const on = (id, ev, fn) => document.getElementById(id)?.addEventListener(ev, fn);

  // كاش الجلسة بيتصفّر عند كل فتحة عشان الصفحة ماتبدأش بأرقام قديمة
  SalesCache.invalidate();

  syncCustomDateInputs();

  // البحث والفئة بيفلتروا محليًا — من غير دورة سيرفر
  // البحث والفئة نزلوا السيرفر (Phase 5) — بيعيدوا التحميل زي الفترة
  const debouncedReload = debounce(() => { currentPage = 1; window.boot(false); }, searchDebounceDelay);
  on('q', 'input', debouncedReload);
  on('fCategory', 'change', () => { currentPage = 1; window.boot(false); });
  // فلتر النوع بيشتغل على الصفوف المعروضة بس — من غير دورة سيرفر
  on('typeFilter', 'change', () => { currentPage = 1; window.boot(false); });

  // الفترة بتعمل دورة سيرفر
  on('fPeriod', 'change', () => { syncCustomDateInputs(); window.boot(false); });
  on('from', 'change', () => window.boot(false));
  on('to', 'change', () => window.boot(false));

  on('btnRefresh', 'click', forceRefresh);

  on('btnResetFilters', 'click', () => {
    const q = document.getElementById('q'); if (q) q.value = '';
    const cat = document.getElementById('fCategory'); if (cat) cat.value = '';
    const type = document.getElementById('typeFilter'); if (type) type.value = 'all';
    const per = document.getElementById('fPeriod'); if (per) per.value = 'month';
    syncCustomDateInputs();
    window.boot(false);
  });

  // الترقيم
  on('pagerPrev', 'click', () => window.gotoAccPage(-1));
  on('pagerNext', 'click', () => window.gotoAccPage(1));
  on('pagerSize', 'change', (e) => {
    // ⚠️ لازم يعيد **التحميل** مش الرندر — الترقيم بقى server-side،
    //    والرندر لوحده كان بيسيب الجدول على صفوف الحجم القديم والشريط
    //    بيحسب على الحجم الجديد (يقول «1 / 2» والجدول فيه كل الصفوف).
    rowsPerPage = Number(e.target.value) || 50;
    currentPage = 1;
    window.boot(false);
  });

  // مودال التفاصيل
  const closeModal = () => document.getElementById('saleModal')?.classList.remove('show');
  on('btnClose', 'click', closeModal);
  on('btnCloseX', 'click', closeModal);
  document.getElementById('saleModal')?.addEventListener('click', (e) => {
    if (e.target.id === 'saleModal') closeModal();
  });

  document.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && (e.key === 'f' || e.key === 'ف')) {
      e.preventDefault();
      document.getElementById('q')?.focus();
    }
    if ((e.ctrlKey || e.metaKey) && (e.key === 'r' || e.key === 'ق')) {
      e.preventDefault();
      forceRefresh();
    }
    if (e.key === 'Escape') {
      closeModal();
      window.closeKpiBreakdown();
      window.closeAccRowMenus();
      if (typeof window.closeItemLedger === 'function') window.closeItemLedger();
    }
  });

  window.boot(true);

  // 🔄 الصفحة بقت **تسمع**: أي بيعة أو مرتجع من نقطة البيع بيصفّي الكاش
  //    ويعيد التحميل. قبل كده كاش الـ5 دقايق كان بيعرض أرقام قديمة.
  window.SalesShared?.bindDataSync(SalesCache, () => window.boot(false));

  if (window.lucide?.createIcons) window.lucide.createIcons();
});
