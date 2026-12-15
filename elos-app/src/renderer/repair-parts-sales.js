// ═══════════════════════════════════════════════════════════════
// 🔧 ELOS REPAIR PARTS SALES SYSTEM - v1.2 (Using Shared Utils)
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
const SalesCache = window.SalesShared?.createCache('repairPartsSalesCache') || {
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
 * سجل موحّد **مقطوع من السيرفر** (Phase 5 — الترقيم).
 * قبل كده الصفحة كانت بتجيب المصدرين كاملين (`limit=10000`) وتطبّعهم
 * وتدمجهم وتصفّحهم في الرندرر. `repair-parts-sales-feed` بيعمل التطبيع
 * والاتحاد والفلترة والترقيم في استعلام واحد، وبيرجّع **نفس أسماء
 * الحقول** اللي الصفحة بترسم بيها — فشكل الصف مااتغيرش.
 */
function rpQueryParams() {
  const p = new URLSearchParams();
  const { from, to } = currentRange();
  if (from) p.set('from', from);
  if (to) p.set('to', to);
  const src = document.getElementById('fSource')?.value || '';
  if (src) p.set('source', src);
  const cat = document.getElementById('fCategory')?.value || '';
  if (cat) p.set('category', cat);
  const term = (document.getElementById('q')?.value || '').trim();
  if (term) p.set('search', term);
  return p;
}

async function loadRepairPartsSales({ page, pageSize }) {
  const p = rpQueryParams();
  p.set('page', String(page || 1));
  p.set('pageSize', String(pageSize || 50));

  const res = await fetch('elos-db://repair-parts-sales-feed?' + p.toString());
  if (!res.ok) throw new Error(await res.text());
  const body = await res.json();
  return { rows: body.data || [], total: body.total || 0, pageSize: body.pageSize || (pageSize || 50) };
}

/** قايمة الفئات المتاحة — من السيرفر مش من الصفحة المحمّلة */
async function loadRpCategoryFacets() {
  try {
    const p = rpQueryParams();
    p.delete('category');
    p.set('facets', 'true');
    const res = await fetch('elos-db://repair-parts-sales-feed?' + p.toString());
    if (!res.ok) return [];
    return (await res.json()).categories || [];
  } catch (e) { return []; }
}

// ═════════════════════════════════════
// 📊 STATE MANAGEMENT (Using Shared)
// ═════════════════════════════════════
let allSales = [];
let filteredSales = [];
let serverTotal = 0;     // إجمالي الفترة — من السيرفر
let lastFilterKey = null;

// حالة الترقيم — بسيطة وظاهرة دايمًا (كان في «عرض الكل» و«اقفز لصفحة»
// وشريط بيستخبى لحد ما تعمل سكرول 40%؛ اتشالوا لصالح الشريط الموحّد)
let currentPage = 1;
let rowsPerPage = 50;

// ═════════════════════════════════════
// 🎨 RENDERING FUNCTIONS
// ═════════════════════════════════════

// getStatusLabel اتشالت: كانت بتترجم consumed/deducted ومحدش بيناديها بعد
// ما عمود «الحالة» اتبدل بعمود «المصدر».

// getStatusBadgeClass اتشالت (Phase 1): صفر مراجع، وفرعينها كانوا بيرجّعوا
// نفس القيمة ('status-sale') أصلاً.

// ── التنسيقات الموحّدة ─────────────────────────────────────────
// فلوس: fmtMoney حصريًا — هي اللي currency-relabel.js بيفهمها.
const money = (n) => window.fmtMoney(Number(n) || 0, { abbrev: false, currency: false });

// تواريخ: صيغة واحدة — ar-EG بأرقام لاتينية (كانت en-US في واجهة عربية)
function fmtDate(raw) {
  if (!raw) return '—';
  const d = new Date(String(raw).replace(' ', 'T'));
  if (!Number.isFinite(d.getTime())) return '—';
  return d.toLocaleDateString('ar-EG-u-nu-latn', { year: 'numeric', month: 'short', day: 'numeric' })
    + ' · ' + d.toLocaleTimeString('ar-EG-u-nu-latn', { hour: '2-digit', minute: '2-digit' });
}

/** شريحة المصدر — .led-state من ledger.css */
function sourceBadge(source) {
  return source === 'pos'
    ? '<span class="led-state led-state--done"><i data-lucide="shopping-cart"></i>نقطة بيع</span>'
    : '<span class="led-state led-state--info"><i data-lucide="wrench"></i>تذكرة</span>';
}

/** الصافي المعروض للسطر — نفس معادلة الصفحة من Phase 0 */
function lineTotal(s) {
  const gross = (Number(s.qty) || 0) * (Number(s.unit_cost) || 0);
  // 🔴 **الصافي بعد المرتجع**: القطعة اللي اترجعت كانت بتتحسب بيعة كاملة
  //    في إجمالي الصفحة — الرقم بيقول إن فيه مبيعات والفلوس اترجعت فعلاً.
  //    (`net_total` جاي من الفيد = `total_price - refund_amount`.)
  if (s.source === 'pos' && s.net_total !== undefined && s.net_total !== null) return Number(s.net_total);
  return s.source === 'pos' && s.total_price ? Number(s.total_price) : (gross - Number(s.discount || 0));
}

/**
 * صف الجدول على قالب المخازن.
 * ⚠️ فخ 7: قايمة الـ⋯ بتتنقل لـ<body> — تفاصيل في toggleRpRowMenu.
 */
function rowHtml(s) {
  const isPos = s.source === 'pos';
  const qty = Number(s.qty) || 0;
  const returnedQty = Number(s.returned_quantity) || 0;
  const total = lineTotal(s);

  // 🔴 المرتجع **الكامل** ماكانش ليه شارة خالص — الصف كان شكله بيعة عادية.
  //    (الجزئي بس هو اللي كان متعلَّم.)
  const partialTag = (returnedQty > 0 && returnedQty >= qty) || s.status === 'returned'
    ? ` <span class="wh-badge wh-badge--danger" title="اترجع بالكامل">مرتجع</span>`
    : (returnedQty > 0 && returnedQty < qty)
    ? ` <span class="wh-badge wh-badge--warn" title="اترجع ${returnedQty} من ${qty}">مرتجع جزئي</span>`
    : '';

  const ref = s.ticket_no || String(s.ticket_id || '—');

  const menuItems = [];
  menuItems.push(
    `<button class="wh-menu-item" onclick="closeRpRowMenus(); openPartItemLedger('${String(s.id).replace(/'/g, "\\'")}')">
       <i data-lucide="history"></i><span>سجل الصنف</span>
     </button>`);
  if (!isPos && s.ticket_no) {
    menuItems.push(
      `<button class="wh-menu-item" onclick="closeRpRowMenus(); openRepairTicket('${escapeHtml(String(s.ticket_no))}')">
         <i data-lucide="external-link"></i><span>فتح التذكرة</span>
       </button>`);
  }

  const menu = `
    <div class="wh-menu">
      <button class="wh-row-btn" onclick="toggleRpRowMenu(event)" title="إجراءات أكتر" aria-label="إجراءات أكتر">
        <i data-lucide="more-horizontal"></i>
      </button>
      <div class="wh-menu-list">${menuItems.join('')}</div>
    </div>`;

  const sid = String(s.id).replace(/'/g, "\\'");
  // 🔄 مرتجع — بيعات نقطة البيع بس ولسه فيها كمية (التذكرة مرتجعها من التذكرة)
  const canReturn = rpUserCanReturn() && !!window.ElosRepairPartReturn?.isReturnableRow(s);
  const actions = `
    <button class="wh-row-btn" onclick="showSaleDetails('${sid}')" title="تفاصيل" aria-label="تفاصيل">
      <i data-lucide="eye"></i>
    </button>
    ${canReturn ? `<button class="wh-row-btn" onclick="openRepairPartReturn('${sid}')" title="مرتجع" aria-label="مرتجع">
      <i data-lucide="rotate-ccw"></i>
    </button>` : ''}
    <button class="wh-row-btn" onclick="printRepairInvoice('${sid}')" title="طباعة الفاتورة" aria-label="طباعة">
      <i data-lucide="printer"></i>
    </button>${menu}`;

  return `<tr data-sale-id="${escapeHtml(String(s.id))}">
    <td>${fmtDate(s.delivered_at || s.created_at)}</td>
    <td><strong>${escapeHtml(s.part_name || '—')}</strong>${partialTag}</td>
    <td>${escapeHtml(s.part_category || '—')}</td>
    <td><span class="led-ref">#${escapeHtml(ref)}</span></td>
    <td class="num">${qty.toLocaleString('en-US')}</td>
    <td class="num">${money(s.unit_cost)}</td>
    <td class="num"><strong>${money(total)}</strong></td>
    <td>${escapeHtml(s.customer_name || '—')}</td>
    <td>${sourceBadge(s.source)}</td>
    <td><div class="wh-row-actions">${actions}</div></td>
  </tr>`;
}

// ── قايمة الـ⋯ في الصف — بتتنقل لـ<body> (فخ 7)
let rpMenuHome = null;

window.closeRpRowMenus = function () {
  document.querySelectorAll('.wh-menu.is-open').forEach(w => w.classList.remove('is-open'));
  document.querySelectorAll('body > .wh-menu-list.wh-menu-floating').forEach(l => {
    l.classList.remove('wh-menu-floating');
    l.removeAttribute('style');
    if (rpMenuHome) rpMenuHome.appendChild(l);
  });
  rpMenuHome = null;
};

window.toggleRpRowMenu = function (event) {
  event.stopPropagation();
  const wrap = event.currentTarget.closest('.wh-menu');
  if (!wrap) return;
  const wasOpen = wrap.classList.contains('is-open');
  window.closeRpRowMenus();
  if (wasOpen) return;

  const list = wrap.querySelector('.wh-menu-list');
  if (!list) return;

  const r = event.currentTarget.getBoundingClientRect();
  wrap.classList.add('is-open');

  rpMenuHome = wrap;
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

document.addEventListener('click', () => window.closeRpRowMenus());
window.addEventListener('scroll', () => window.closeRpRowMenus(), true);

/** 📒 سجل الصنف للقطعة بتاعة الصف ده */
window.openPartItemLedger = function (saleId) {
  const s = (allSales || []).find(x => String(x.id) === String(saleId));
  if (!s) { showToast('تعذّر العثور على العملية', 'error'); return; }
  if (!s.part_id) { showToast('العملية دي مش مربوطة بقطعة مسجّلة', 'warning'); return; }
  if (typeof window.openItemLedger !== 'function') {
    showToast('مكوّن سجل الصنف غير محمّل', 'error');
    return;
  }
  const { from, to } = currentRange();
  // ⚠️ مفاتيح عقد js/item-ledger.js: id/label (مش itemId/title)
  window.openItemLedger({
    kind: 'repair_parts',
    side: 'sales',
    id: s.part_id,
    label: s.part_name || 'قطعة غيار',
    from, to
  });
};

// ═════════════════════════════════════
// 🔄 مرتجع قطعة غيار في صف البيعة (نفس مودال صفحة الإكسسوار)
// ═════════════════════════════════════
// ⚠️ مفيش راوت جديد: المودال الموحّد (js/inline-return.js) بيبعت لـ
//    `return-invoice` — نفس راوت مرتجع نقطة البيع، وهو اللي بيعمل الكمية
//    الجزئية والتالف والآجل والمحفظة وعكس العمولة ودفتر المورد.
//    الحسبة (المتاح/السقف/الصلاحية) في js/repair-part-return.js ومتختبرة.
function rpCurrentUser() {
  if (window.currentUser) return window.currentUser;
  try { return JSON.parse(localStorage.getItem('currentUser') || 'null'); } catch (_) { return null; }
}
function rpUserCanReturn() {
  return !!window.ElosRepairPartReturn?.canReturnSales(rpCurrentUser());
}

let rpReturnOpening = false;
window.openRepairPartReturn = async function (saleId) {
  if (rpReturnOpening) return;
  const s = (allSales || []).find(x => String(x.id) === String(saleId));
  if (!s) { showToast('تعذّر العثور على العملية', 'error'); return; }
  const R = window.ElosRepairPartReturn;
  if (!R || typeof window.openInlineReturn !== 'function') { showToast('مكوّن المرتجع غير محمّل', 'error'); return; }
  if (!R.isReturnableRow(s)) { showToast('العملية دي مش قابلة للإرجاع من هنا', 'warning'); return; }

  rpReturnOpening = true;
  try {
    // 🔄 السطر **الحي** من الفاتورة (نفس اللي مرتجع نقطة البيع بيقراه): الفيد
    //    مافيهوش paid_amount اللي السيرفر بيحسب بيه السقف، والصفحة ممكن تكون
    //    متكاشة بعد مرتجع جزئي من جهاز تاني.
    const res = await fetch(`elos-db://invoice/${encodeURIComponent(String(s.invoice_number).trim())}`);
    if (!res.ok) {
      let msg = await res.text();
      try { msg = JSON.parse(msg).error || msg; } catch (_) {}
      throw new Error(msg);
    }
    const invoice = await res.json();
    const rawId = Number(s.rawId);
    const item = (invoice.items || []).find(i => i.item_type === 'repair_part' && Number(i.sale_id) === rawId);
    const dp = typeof window.elosDp === 'function' ? window.elosDp() : 2;
    const opts = R.inlineReturnOptions(invoice.invoice_number || s.invoice_number, item, dp);
    if (opts.error) {
      showToast(opts.error, 'warning');
      SalesCache.invalidate();
      window.boot(false);
      return;
    }
    await window.openInlineReturn({
      ...opts,
      item_name: opts.item_name || s.part_name || 'قطعة غيار',
      onDone: () => { SalesCache.invalidate(); window.boot(false); },
    });
  } catch (e) {
    Logger.error('[RP-RETURN] open error:', e);
    showToast('تعذّر فتح المرتجع: ' + (e.message || e), 'error');
  } finally {
    rpReturnOpening = false;
  }
};

// ═════════════════════════════════════
// 🔎 الفلترة في الكلاينت
// ═════════════════════════════════════
function applyFiltersLocal() {
  // ⚠️ فضيت عن قصد (Phase 5): المصدر والفئة والبحث نزلوا **السيرفر** مع
  //    الفترة، والصفحة بتعرض الصفوف اللي جاتلها مقطوعة زي ما هي.
  return allSales;
}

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

  filteredSales = applyFiltersLocal();

  // ⚠️ مفيش تقطيع — الصفحة جاية **مقطوعة من السيرفر**
  const total = serverTotal;
  const totalPages = Math.max(1, Math.ceil(total / rowsPerPage));
  const start = (currentPage - 1) * rowsPerPage;

  tbody.innerHTML = filteredSales.map(rowHtml).join('');

  const emptyEl = document.getElementById('empty');
  const wrapEl = document.querySelector('.wh-table-wrap');
  if (emptyEl) emptyEl.style.display = total === 0 ? '' : 'none';
  if (wrapEl) wrapEl.style.display = total === 0 ? 'none' : '';

  const resCount = document.getElementById('resCount');
  if (resCount) resCount.textContent = total.toLocaleString('en-US');

  renderPager(total, totalPages, start, filteredSales.length);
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

window.gotoRpPage = function (delta) {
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
let kpiSnapshot = null;

/**
 * 🐞 كان: شريحة «صافي الربح» بتتغذى من totalCost اللي بيتحسب بنفس معادلة
 * totalSales بالحرف — يعني الشريحتين كانوا بيعرضوا نفس الرقم تحت اسمين.
 * اتصلح في Phase 0؛ ده نفس الحساب على القالب الجديد.
 */
/**
 * الشرايح من **السيرفر** (Phase 5) — بنفس شظايا db/stats.js اللي الرئيسية
 * والتقارير بيستخدموها. الصفحة بتخلط مصدرين والـendpoint بيرجّع المجموع
 * وتفكيكه بالمصدر (وده بالظبط سؤال «الرقم جه منين» هنا).
 * ⚠️ نفس فلاتر الجدول (المصدر/الفئة/البحث) بتتبعت معاه — وإلا الشريحة
 *    بتحسب صفوف غير المعروضة.
 */
async function updateStats() {
  const { from, to } = currentRange();
  const p = new URLSearchParams();
  if (from) p.set('from', from);
  if (to) p.set('to', to);
  // ⚠️ قيم الفلتر في الصفحة `pos`/`repair_ticket` والـendpoint بيفهم
  //    `pos`/`ticket` — من غير التحويل ده الفلتر بيعدّي كأنه «كل المصادر»
  const src = document.getElementById('fSource')?.value || '';
  if (src) p.set('source', src === 'repair_ticket' ? 'ticket' : src);
  const cat = document.getElementById('fCategory')?.value || '';
  if (cat) p.set('category', cat);
  const term = (document.getElementById('q')?.value || '').trim();
  if (term) p.set('search', term);
  p.set('stats', 'true');

  try {
    const res = await fetch('elos-db://repair-parts-sales?' + p.toString());
    if (!res.ok) throw new Error(await res.text());
    kpiSnapshot = await res.json();
  } catch (e) {
    Logger.error('[KPI] فشل جلب التلخيص:', e);
    kpiSnapshot = null;
  }

  const k = kpiSnapshot || { count: 0, revenue: 0, profit: 0, qty: 0 };
  const set = (id, v) => { const el = document.getElementById(id); if (el) el.textContent = v; };
  set('kCount', Number(k.count || 0).toLocaleString('en-US'));
  set('kTotal', money(k.revenue));
  set('kProfit', money(k.profit));
  set('kQty', Math.round(Number(k.qty) || 0).toLocaleString('en-US'));

  updateBestSellers(filteredSales.map(s2 => ({ s: s2, revenue: lineTotal(s2), qty: Number(s2.qty) || 0 })));
}

window.closeKpiBreakdown = function () {
  document.getElementById('kpiBreakdownModal')?.classList.remove('show');
};

window.showKpiBreakdown = function (kind) {
  if (!kpiSnapshot) return;
  const k = kpiSnapshot;

  const titleEl = document.getElementById('kpiBreakdownTitle');
  const bodyEl = document.getElementById('kpiBreakdownBody');
  if (!titleEl || !bodyEl) return;

  // التفكيك بالمصدر — جاي من السيرفر (by_source) بنفس دلالة الشريحة
  const SRC_LABEL = { pos: 'نقطة البيع', ticket: 'تذكرة صيانة' };
  const bySrc = {};
  Object.entries(k.by_source || {}).forEach(([key, v]) => {
    if (!v || (!v.count && !v.revenue)) return;
    bySrc[SRC_LABEL[key] || key] = { count: v.count, total: v.revenue, profit: v.profit, qty: v.qty };
  });

  const specs = {
    count:  { title: 'العمليات', col: 'عمليات', get: v => v.count, fmt: n => Number(n || 0).toLocaleString('en-US'), sum: k.count },
    total:  { title: 'إجمالي المبيعات', col: 'الإجمالي', get: v => v.total, fmt: money, sum: k.revenue },
    profit: { title: 'صافي الربح', col: 'الربح', get: v => v.profit, fmt: money, sum: k.profit },
    qty:    { title: 'القطع المباعة', col: 'قطع', get: v => v.qty, fmt: n => Math.round(Number(n) || 0).toLocaleString('en-US'), sum: k.qty }
  };
  const spec = specs[kind];
  if (!spec) return;

  titleEl.textContent = spec.title + ' — الرقم جه منين';

  const list = Object.entries(bySrc)
    .map(([name, v]) => ({ name, val: spec.get(v) }))
    .filter(r => r.val !== 0)
    .sort((a, b) => b.val - a.val);

  const parts = [];
  if (!list.length) {
    parts.push('<div class="led-bd-note">مفيش عمليات في الفترة دي.</div>');
  } else {
    parts.push('<table class="led-bd"><thead><tr><th>المصدر</th><th>' + spec.col + '</th></tr></thead><tbody>');
    list.forEach(r => parts.push('<tr><td>' + escapeHtml(r.name) + '</td><td>' + spec.fmt(r.val) + '</td></tr>'));
    parts.push('</tbody><tfoot><tr><td>الإجمالي</td><td>' + spec.fmt(spec.sum) + '</td></tr></tfoot></table>');
  }

  if (kind === 'profit') {
    parts.push('<div class="led-bd-note">الربح = الصافي بعد الخصم − تكلفة القطعة وقت البيع '
      + '(cost_price لبيوعات نقطة البيع، وتكلفة حركة الصرف لقطع التذاكر).</div>');
  }

  bodyEl.innerHTML = parts.join('');
  document.getElementById('kpiBreakdownModal')?.classList.add('show');
};

/** الأكثر مبيعًا — على الصافي بعد المرتجع */
function updateBestSellers(rows) {
  const box = document.getElementById('bestSellers');
  if (!box) return;

  const byItem = {};
  rows.forEach(r => {
    const name = r.s.part_name || 'بدون اسم';
    byItem[name] = byItem[name] || { qty: 0, total: 0 };
    byItem[name].qty += r.qty;
    byItem[name].total += r.revenue;
  });

  const top = Object.entries(byItem).sort((a, b) => b[1].qty - a[1].qty).slice(0, 5);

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
// 📄 REPAIR SALE CONTROL CENTER MODAL
// ═════════════════════════════════════
window.showSaleDetails = function(saleId) {
  const sale = allSales.find(s => String(s.id) === String(saleId));
  if (!sale) {
    showToast('لم يتم العثور على العملية', 'error');
    return;
  }

  const isPos = sale.source === 'pos';
  const sourceLabel = isPos ? 'نقطة البيع' : 'تذكرة الصيانة';

  const modal = document.getElementById('saleModal');
  const detailsDiv = document.getElementById('saleDetails');
  const modalTitle = document.getElementById('modalTitle');
  const modalSubtitle = document.getElementById('modalSubtitle');
  const modalStatusBadge = document.getElementById('modalStatusBadge');

  const grossPrice = (sale.qty || 0) * (sale.unit_cost || 0);
  const discountAmount = Number(sale.discount || 0);
  const totalPrice = sale.source === 'pos' && sale.total_price ? Number(sale.total_price) : (grossPrice - discountAmount);
  const deliveryDate = sale.delivered_at || sale.updated_at || sale.created_at;
  const ticketNo = sale.ticket_no || sale.ticket_id || '-';
  const isDelivered = !!sale.delivered_at;

  if (isPos) {
    modalTitle.textContent = 'تفاصيل بيع من نقطة البيع';
    modalSubtitle.innerHTML = '<span>رقم الفاتورة: <strong>#' + escapeHtml(ticketNo) + '</strong></span>';
  } else {
    modalTitle.textContent = 'تفاصيل عملية صيانة (قطعة من تذكرة)';
    modalSubtitle.innerHTML = '<span>رقم التذكرة: <strong>#' + escapeHtml(ticketNo) + '</strong></span>';
  }

  if (isDelivered) {
    modalStatusBadge.className = 'status-badge-large status-delivered';
    modalStatusBadge.textContent = 'تم التسليم';
  } else {
    modalStatusBadge.className = 'status-badge-large status-pending';
    modalStatusBadge.textContent = 'قيد الانتظار';
  }

  const saleIdEsc = String(sale.id).replace(/\\/g, '\\\\').replace(/'/g, "\\'");

  if (isPos) {
    // ─── مودال بيع عادي من نقطة البيع: تفاصيل الفاتورة فقط + طباعة
    detailsDiv.innerHTML = `
      <div class="modal-section">
        <div class="modal-section-title"><span>📄</span><span>الفاتورة والعميل</span></div>
        <div class="detail-row">
          <span class="detail-label">رقم الفاتورة</span>
          <span class="detail-value"><strong>#${escapeHtml(ticketNo)}</strong></span>
        </div>
        <div class="detail-row">
          <span class="detail-label">التاريخ</span>
          <span class="detail-value">${fmtDate(deliveryDate)}</span>
        </div>
        <div class="detail-row">
          <span class="detail-label">العميل</span>
          <span class="detail-value"><strong>${escapeHtml(sale.customer_name || '-')}</strong></span>
        </div>
        ${sale.customer_phone ? `<div class="detail-row"><span class="detail-label">الهاتف</span><span class="detail-value">${escapeHtml(sale.customer_phone)}</span></div>` : ''}
        ${sale.payment_method ? `<div class="detail-row"><span class="detail-label">طريقة الدفع</span><span class="detail-value">${escapeHtml(sale.payment_method)}</span></div>` : ''}
      </div>
      <div class="modal-section">
        <div class="modal-section-title"><span>🔧</span><span>القطعة والمبلغ</span></div>
        <div class="detail-row">
          <span class="detail-label">القطعة</span>
          <span class="detail-value"><strong>${escapeHtml(sale.part_name || '-')}</strong></span>
        </div>
        ${sale.part_category ? `<div class="detail-row"><span class="detail-label">الفئة</span><span class="detail-value">${escapeHtml(sale.part_category)}</span></div>` : ''}
        <div class="detail-row">
          <span class="detail-label">الكمية × سعر الوحدة</span>
          <span class="detail-value">${fmt(sale.qty || 0, 2)} × ${fmt(sale.unit_cost || 0, 2)} ج.م</span>
        </div>
        ${discountAmount > 0 ? `
        <div class="detail-row">
          <span class="detail-label">الخصم</span>
          <span class="detail-value" style="color:var(--danger, #ef4444)">- ${fmt(discountAmount, 2)} ج.م</span>
        </div>` : ''}
        <div class="detail-row">
          <span class="detail-label">الإجمالي</span>
          <span class="detail-value highlight"><strong>${fmt(totalPrice, 2)} ج.م</strong></span>
        </div>
      </div>
      <div class="modal-section">
        <div class="modal-section-title"><span>🖨️</span><span>إجراء</span></div>
        <div class="modal-actions-group">
          <button class="btn-print-primary" onclick="printRepairInvoice('${saleIdEsc}')">
            <span>🖨️</span><span>طباعة الفاتورة</span>
          </button>
        </div>
      </div>
    `;
  } else {
    // ─── مودال تذكرة صيانة: تفاصيل عملية صيانة كاملة + إجراءات التذكرة
    detailsDiv.innerHTML = `
      <div class="modal-section">
        <div class="modal-section-title"><span>🔧</span><span>المصدر</span></div>
        <div class="detail-row">
          <span class="detail-label">نوع العملية</span>
          <span class="detail-value"><strong>تذكرة الصيانة</strong></span>
        </div>
      </div>
      <div class="modal-section">
        <div class="modal-section-title"><span>👤</span><span>العميل والقطعة</span></div>
        <div class="detail-row">
          <span class="detail-label">اسم العميل</span>
          <span class="detail-value"><strong>${escapeHtml(sale.customer_name || '-')}</strong></span>
        </div>
        ${sale.customer_phone ? `<div class="detail-row"><span class="detail-label">هاتف العميل</span><span class="detail-value">${escapeHtml(sale.customer_phone)}</span></div>` : ''}
        <div class="detail-row">
          <span class="detail-label">اسم القطعة</span>
          <span class="detail-value"><strong>${escapeHtml(sale.part_name || '-')}</strong></span>
        </div>
        <div class="detail-row">
          <span class="detail-label">الفئة</span>
          <span class="detail-value">${escapeHtml(sale.part_category || '-')}</span>
        </div>
        ${sale.part_sku ? `<div class="detail-row"><span class="detail-label">SKU</span><span class="detail-value">${escapeHtml(sale.part_sku)}</span></div>` : ''}
        <div class="detail-row">
          <span class="detail-label">رقم التذكرة</span>
          <span class="detail-value"><strong>#${escapeHtml(ticketNo)}</strong></span>
        </div>
        ${sale.ticket_status ? `<div class="detail-row"><span class="detail-label">حالة التذكرة</span><span class="detail-value">${escapeHtml(sale.ticket_status)}</span></div>` : ''}
        <div class="detail-row">
          <span class="detail-label">التاريخ</span>
          <span class="detail-value">${fmtDate(deliveryDate)}</span>
        </div>
      </div>
      <div class="modal-section">
        <div class="modal-section-title"><span>💰</span><span>ملخص مالي</span></div>
        <div class="financial-grid">
          <div class="financial-item">
            <div class="financial-item-label">سعر الوحدة</div>
            <div class="financial-item-value">${fmt(sale.unit_cost || 0, 2)} ج.م</div>
          </div>
          <div class="financial-item">
            <div class="financial-item-label">الكمية</div>
            <div class="financial-item-value">${fmt(sale.qty || 0, 2)}</div>
          </div>
          <div class="financial-item" style="grid-column: span 2;">
            <div class="financial-item-label">الإجمالي</div>
            <div class="financial-item-value highlight">${fmt(totalPrice, 2)} ج.م</div>
          </div>
        </div>
      </div>
      <div class="modal-section">
        <div class="modal-section-title"><span>⚙️</span><span>الإجراءات</span></div>
        <div class="modal-actions-group">
          <button class="btn-print-primary" onclick="printRepairInvoice('${saleIdEsc}')">
            <span>🖨️</span><span>طباعة فاتورة صيانة</span>
          </button>
          <button class="btn-print-secondary" onclick="printDeliveryReceipt('${saleIdEsc}')">
            <span>📄</span><span>طباعة إيصال استلام / تسليم</span>
          </button>
          <button class="btn-print-secondary" onclick="printDeviceBarcode('${saleIdEsc}')">
            <span>🏷️</span><span>طباعة باركود الجهاز</span>
          </button>
          ${ticketNo && ticketNo !== '-' ? `
            <button class="btn-print-secondary" onclick="openRepairTicket('${String(ticketNo).replace(/\\/g, '\\\\').replace(/'/g, "\\'")}')">
              <span>🔧</span><span>فتح تذكرة الصيانة</span>
            </button>
          ` : ''}
        </div>
      </div>
    `;
  }

  var btnPrintFooter = document.getElementById('btnPrintSaleInvoice');
  if (btnPrintFooter) {
    btnPrintFooter.style.display = 'inline-flex';
    btnPrintFooter.onclick = function(ev) { ev.preventDefault(); printRepairInvoice(sale.id); };
  }

  modal.classList.add('show');
};

// Store current sale for print functions
let currentSaleForPrint = null;

// ═════════════════════════════════════
// 🖨️ PRINT FUNCTIONS
// ═════════════════════════════════════

window.printRepairInvoice = function(saleId) {
  const sale = allSales.find(s => String(s.id) === String(saleId));
  if (!sale) {
    showToast('لم يتم العثور على العملية', 'error');
    return;
  }

  currentSaleForPrint = sale;
  const grossPrice = (sale.qty || 0) * (sale.unit_cost || 0);
  const discountAmount = Number(sale.discount || 0);
  const totalPrice = sale.source === 'pos' && sale.total_price ? Number(sale.total_price) : (grossPrice - discountAmount);
  const invoiceNo = sale.source === 'pos' && sale.invoice_number ? sale.invoice_number : `REP-${sale.rawId != null ? sale.rawId : sale.id}`;
  const deliveryDate = sale.delivered_at || sale.updated_at || sale.created_at;
  const invoiceDate = deliveryDate ? new Date(deliveryDate) : new Date();

  // ✅ استخدام التصميم المشترك
  if (typeof buildReceiptHTML === 'function') {
    const receiptHTML = buildReceiptHTML({
      invoiceNumber: invoiceNo,
      sellerName: sale.seller_name || sale.username || '',
      // 📝 ملاحظة الفاتورة (Migration 186) — بيعات نقطة البيع بس، التذاكر مالهاش
      invoiceNote: sale.invoice_note || '',
      dateStr: invoiceDate.toLocaleDateString('ar-EG-u-nu-latn'),
      timeStr: invoiceDate.toLocaleTimeString('ar-EG-u-nu-latn', { hour: '2-digit', minute: '2-digit' }),
      customerName: sale.customer_name || '',
      customerPhone: sale.customer_phone || '',
      items: [{
        name: sale.part_name || 'قطعة غيار',
        price: grossPrice,
        qty: sale.qty || 1,
        details: sale.part_category || '',
        imei: '',
        discount: discountAmount
      }],
      total: totalPrice,
      paymentMethod: sale.payment_method || 'cash'
    });

    // ✅ مسار الطباعة الموحّد (حراري أو A4 حسب الإعدادات) — receipt-builder.js
    printReceiptHTML(receiptHTML, '🖨️ تم إرسال الفاتورة للطابعة');
  } else {
    showToast('دالة الطباعة غير متوفرة', 'error');
  }
};

window.printDeliveryReceipt = function(saleId) {
  const sale = allSales.find(s => String(s.id) === String(saleId));
  if (!sale) {
    showToast('لم يتم العثور على العملية', 'error');
    return;
  }
  
  const settings = JSON.parse(localStorage.getItem('appSettings') || '{}');
  const companyName = settings.companyName || 'ELOS System';
  const companyLogo = settings.companyLogo || '';
  
  const ticketNo = sale.ticket_no || sale.ticket_id || '-';
  const deliveryDate = sale.delivered_at || sale.updated_at || sale.created_at;
  const dateStr = fmtDate(deliveryDate);
  
  const receiptHTML = `
<!DOCTYPE html>
<html dir="rtl" lang="ar">
<head>
  <meta charset="UTF-8">
  <title>إيصال استلام / تسليم</title>
  <style>
    * { margin: 0; padding: 0; box-sizing: border-box; }
    body {
      font-family: 'Cairo', Arial, sans-serif;
      width: 76mm;
      padding: 8px;
      background: #fff;
      color: #000;
      direction: rtl;
    }
    .header {
      text-align: center;
      padding-bottom: 10px;
      border-bottom: 2px dashed #000;
      margin-bottom: 10px;
    }
    .logo { max-width: 50px; max-height: 50px; margin-bottom: 5px; }
    .company-name { font-size: 16px; font-weight: 900; }
    .receipt-title {
      text-align: center;
      background: #000;
      color: #fff;
      padding: 6px;
      font-weight: 900;
      font-size: 14px;
      margin: 10px 0;
    }
    .info-section {
      background: #f5f5f5;
      padding: 10px;
      margin-bottom: 10px;
      border: 1px solid #000;
    }
    .info-row {
      display: flex;
      justify-content: space-between;
      font-size: 11px;
      padding: 4px 0;
    }
    .device-info {
      padding: 10px;
      border: 1px solid #000;
      margin-bottom: 10px;
    }
    .device-name {
      font-weight: 700;
      font-size: 13px;
      margin-bottom: 8px;
      text-align: center;
    }
    .disclaimer {
      background: #fff3cd;
      border: 1px solid #ffc107;
      padding: 10px;
      margin-top: 15px;
      font-size: 9px;
      text-align: center;
      line-height: 1.4;
    }
    .footer {
      text-align: center;
      padding-top: 10px;
      border-top: 2px dashed #000;
      margin-top: 10px;
      font-size: 10px;
    }
    @media print {
      body { width: 100%; }
      @page { margin: 0; }
    }
  </style>
</head>
<body>
  <div class="header">
    ${companyLogo ? `<img src="${companyLogo}" class="logo" />` : ''}
    <div class="company-name">${companyName}</div>
  </div>

  <div class="receipt-title">إيصال استلام / تسليم جهاز</div>

  <div class="info-section">
    <div class="info-row">
      <span>رقم التذكرة:</span>
      <span><strong>#${ticketNo}</strong></span>
    </div>
    <div class="info-row">
      <span>التاريخ:</span>
      <span>${dateStr}</span>
    </div>
    <div class="info-row">
      <span>العميل:</span>
      <span>${escapeHtml(sale.customer_name || '-')}</span>
    </div>
    ${sale.customer_phone ? `
      <div class="info-row">
        <span>الهاتف:</span>
        <span>${escapeHtml(sale.customer_phone)}</span>
      </div>
    ` : ''}
  </div>

  <div class="device-info">
    <div class="device-name">${escapeHtml(sale.part_name || 'قطعة صيانة')}</div>
    <div style="font-size: 11px; text-align: center; color: #333;">
      ${sale.part_category ? `الفئة: ${escapeHtml(sale.part_category)}` : ''}
    </div>
  </div>

  <div class="disclaimer">
    <strong>تنبيه:</strong><br>
    يرجى التأكد من استلام / تسليم الجهاز بشكل صحيح.<br>
    هذا الإيصال يؤكد عملية الاستلام أو التسليم فقط.
  </div>

  <div class="footer">
    <div>✨ ${settings.printerFooterMessage || 'شكراً لتعاملكم معنا'} ✨</div>
    <div style="margin-top:8px;font-size:8px;color:#999">ELOS System</div>
  </div>

  <script>
    setTimeout(() => {
      window.print();
      setTimeout(() => window.close(), 500);
    }, 300);
  </script>
</body>
</html>`;

  const printWindow = window.open('', '_blank', 'width=400,height=600');
  if (!printWindow) {
    showToast('فشل فتح نافذة الطباعة', 'error');
    return;
  }
  
  printWindow.document.write(receiptHTML);
  printWindow.document.close();
  
  showToast('جاري طباعة الإيصال...', 'info');
};

window.printDeviceBarcode = function(saleId) {
  const sale = allSales.find(s => String(s.id) === String(saleId));
  if (!sale) {
    showToast('لم يتم العثور على العملية', 'error');
    return;
  }
  
  // Use ticket number or sale ID for barcode
  const barcodeValue = String(sale.ticket_no || sale.ticket_id || `REP${sale.id}`);
  
  // Wait a bit for barcode generator to load if needed
  setTimeout(() => {
    // Use barcode generator if available
    if (typeof window.BarcodeGenerator !== 'undefined' && window.BarcodeGenerator.generateCode128SVG) {
      const settings = JSON.parse(localStorage.getItem('appSettings') || '{}');
      const companyName = settings.companyName || ElosBrand.fallback();
      
      const barcodeSVG = window.BarcodeGenerator.generateCode128SVG(barcodeValue, 130, 35);
      
      const labelHTML = `
<!DOCTYPE html>
<html dir="rtl" lang="ar">
<head>
  <meta charset="UTF-8">
  <title>باركود جهاز صيانة</title>
  <style>
    * { margin: 0; padding: 0; box-sizing: border-box; }
    body {
      font-family: Arial, sans-serif;
      background: white;
      padding: 20px;
      display: flex;
      justify-content: center;
      align-items: center;
      min-height: 100vh;
    }
    .label {
      width: 144px;
      height: 94px;
      background: white;
      padding: 2px;
      border: 1px solid #ccc;
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: space-between;
    }
    .shop-name {
      width: 95%;
      text-align: right;
      font-size: 8px;
      font-weight: bold;
      border-bottom: 1px solid #000;
      padding-bottom: 1px;
      margin-bottom: 2px;
    }
    .barcode-container {
      flex-grow: 1;
      display: flex;
      justify-content: center;
      align-items: center;
      width: 100%;
    }
    .product-name {
      width: 95%;
      text-align: center;
      font-size: 7px;
      font-weight: bold;
      direction: rtl;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
      margin-top: 2px;
    }
    .ticket-number {
      width: 95%;
      text-align: center;
      font-size: 8px;
      font-weight: bold;
      margin-top: 2px;
      font-family: monospace;
    }
    @media print {
      body { padding: 0; }
      .label { border: none; }
      @page { size: 38mm 25mm; margin: 0; }
    }
  </style>
</head>
<body>
  <div class="label">
    <div class="shop-name">${companyName}</div>
    <div class="barcode-container">
      ${barcodeSVG}
    </div>
    <div class="product-name">${escapeHtml(sale.part_name || 'قطعة صيانة')}</div>
    <div class="ticket-number">#${barcodeValue}</div>
  </div>
  <script>
    setTimeout(() => {
      window.print();
      setTimeout(() => window.close(), 500);
    }, 300);
  </script>
</body>
</html>`;

      const printWindow = window.open('', '_blank', 'width=300,height=200');
      if (!printWindow) {
        showToast('فشل فتح نافذة الطباعة', 'error');
        return;
      }
      
      printWindow.document.write(window.ElosPrintDigits ? window.ElosPrintDigits.html(labelHTML) : labelHTML);
      printWindow.document.close();
      showToast('جاري طباعة الباركود...', 'info');
    } else {
      // Fallback: simple text barcode
      showToast('مولد الباركود غير متاح. يرجى التأكد من تحميل barcode-generator.js', 'warning');
    }
  }, 100);
};

window.openRepairTicket = function(ticketNo) {
  // Try to navigate to repairs page with ticket filter
  if (typeof window.navigateToRepair !== 'undefined') {
    window.navigateToRepair(ticketNo);
  } else {
    // Fallback: open repairs page
    window.location.href = `repairs.html?ticket=${ticketNo}`;
  }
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
    // ⚠️ كل الفلاتر بقت جزء من المفتاح — نزلوا السيرفر (Phase 5)
    const cacheKey = rpQueryParams().toString();

    // أي تغيير في الفلاتر بيرجّع لأول صفحة
    if (lastFilterKey !== null && lastFilterKey !== cacheKey) currentPage = 1;
    lastFilterKey = cacheKey;

    // الكاش بقى بيخزّن **صفحة** مش الفترة كلها
    const pageKey = `${cacheKey}_p${currentPage}_${rowsPerPage}`;

    if (useCache && SalesCache.isValid() && SalesCache.cacheKey === pageKey) {
      const cached = SalesCache.get();
      allSales = cached.rows || [];
      serverTotal = cached.total || 0;
    } else {
      const res = await loadRepairPartsSales({ page: currentPage, pageSize: rowsPerPage });
      allSales = res.rows;
      serverTotal = res.total;
      if (res.pageSize && res.pageSize !== rowsPerPage) rowsPerPage = res.pageSize;
      SalesCache.set({ rows: allSales, total: serverTotal }, pageKey);
    }

    populateCategoryFilter(await loadRpCategoryFacets());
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
    allSales = [];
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

  // البحث والفلاتر نزلوا السيرفر (Phase 5) — بيعيدوا التحميل زي الفترة
  const debouncedReload = debounce(() => { currentPage = 1; window.boot(false); }, searchDebounceDelay);
  on('q', 'input', debouncedReload);
  on('fSource', 'change', () => { currentPage = 1; window.boot(false); });
  on('fCategory', 'change', () => { currentPage = 1; window.boot(false); });

  // الفترة بتعمل دورة سيرفر
  on('fPeriod', 'change', () => { syncCustomDateInputs(); window.boot(false); });
  on('from', 'change', () => window.boot(false));
  on('to', 'change', () => window.boot(false));

  on('btnRefresh', 'click', forceRefresh);

  on('btnResetFilters', 'click', () => {
    const q = document.getElementById('q'); if (q) q.value = '';
    const src = document.getElementById('fSource'); if (src) src.value = '';
    const cat = document.getElementById('fCategory'); if (cat) cat.value = '';
    const per = document.getElementById('fPeriod'); if (per) per.value = 'month';
    syncCustomDateInputs();
    window.boot(false);
  });

  // الترقيم
  on('pagerPrev', 'click', () => window.gotoRpPage(-1));
  on('pagerNext', 'click', () => window.gotoRpPage(1));
  on('pagerSize', 'change', (e) => {
    // لازم يعيد **التحميل** — الترقيم بقى server-side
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
      window.closeRpRowMenus();
      if (typeof window.closeItemLedger === 'function') window.closeItemLedger();
    }
  });

  window.boot(true);

  // 🔄 الصفحة بقت **تسمع**: أي بيعة أو مرتجع من نقطة البيع بيصفّي الكاش
  //    ويعيد التحميل. قبل كده كاش الـ5 دقايق كان بيعرض أرقام قديمة.
  window.SalesShared?.bindDataSync(SalesCache, () => window.boot(false));

  if (window.lucide?.createIcons) window.lucide.createIcons();
});
