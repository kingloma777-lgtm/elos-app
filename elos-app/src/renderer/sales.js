// ═══════════════════════════════════════════════════════════════
// 📈 ELOS SALES SYSTEM - Enhanced Version v1.2 (Using Shared Utils)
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
// ✅ استخدام التوقيت المحلي بدلاً من UTC
const todayISO = window.SalesShared?.todayISO || (() => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
});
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
const SalesCache = window.SalesShared?.createCache('salesCache') || {
  data: null,
  timestamp: null,
  cacheKey: null,
  duration: window.SalesConstants?.CACHE.DURATION || 5 * 60 * 1000,
  
  set(sales, key) {
    this.data = sales;
    this.timestamp = Date.now();
    this.cacheKey = key;
    // Store in sessionStorage for persistence
    try {
      sessionStorage.setItem('salesCache', JSON.stringify({
        data: sales,
        timestamp: this.timestamp,
        cacheKey: key
      }));
    } catch (e) {
      Logger.warn('Cache storage failed:', e);
    }
  },
  
  get() {
    // Try memory cache first
    if (this.data && this.timestamp && (Date.now() - this.timestamp < this.duration)) {
      return this.data;
    }
    
    // Try sessionStorage
    try {
      const cached = sessionStorage.getItem('salesCache');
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
      sessionStorage.removeItem('salesCache');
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
    info: '#3b82f6'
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
      border: 4px solid rgba(59, 130, 246, 0.1);
      border-top-color: #3b82f6;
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
 * الفلترة بقت **على السيرفر** (Phase 2).
 * قبل كده الصفحة كانت بتسحب 6 شهور كاملة وتفلتر كلها في الكلاينت، رغم إن
 * `db.js` بيدعم from/to/search من زمان — ولا صفحة كانت بتستخدمه.
 * البحث كمان بقى server-side: بيدوّر على IMEI ورقم البيعة واسم العميل
 * والموديل — حاجات الكلاينت ماكانش يقدر يوصلها كلها (IMEI مش في الصف).
 *
 * ⚠️ الترقيم (page/pageSize) لسه في الكلاينت عن قصد — تفاصيل القرار في
 * سجل التنفيذ: من غير endpoint التلخيص بتاع Phase 5، الترقيم server-side
 * كان هيخلّي الـKPIs تحسب صفحة واحدة بدل الفترة كلها.
 */
/**
 * باراميترات الطلب — **مصدر واحد** للقايمة وللتلخيص (Phase 5).
 * لازم يكونوا واحد بالحرف، وإلا الشريحة بتحسب صفوف غير اللي الجدول بيعرضها.
 */
function salesQueryParams({ fromISO, toISO, search }) {
  const p = new URLSearchParams();
  if (fromISO) p.set('from', fromISO);
  if (toISO) p.set('to', toISO);
  if (search && search.trim()) p.set('search', search.trim());

  // فلاتر كانت كلاينت-سايد ونزلت السيرفر عشان التلخيص يطابق الجدول
  const type = document.getElementById('fType')?.value || '';
  if (type) p.set('device_type', type);
  const status = document.getElementById('fStatus')?.value || '';
  if (status) p.set('status', status);
  const warehouseId = window.WarehouseHandler?.getCurrentWarehouseId('sales');
  if (warehouseId) p.set('warehouse_id', warehouseId);

  // المرتجعات بتتجاب عشان تفضل ظاهرة في الجدول — ودلالة الصافي
  // server-side هي اللي بتستبعدها من الأرقام، مش الاستعلام.
  p.set('include_returned', 'true');
  return p;
}

async function loadSales({ fromISO, toISO, search, page, pageSize }) {
  const p = salesQueryParams({ fromISO, toISO, search });
  // ── ترقيم server-side (Phase 5) ─────────────────────────────
  // الدَين المسجّل من Phase 2: الصفحة كانت بتسحب الفترة كلها وتقطّعها في
  // الرندرر، والسبب اللي منع النقل وقتها إن الشرايح كانت بتتحسب من نفس
  // القايمة — فترقيم server-side كان هيخلّيها تحسب صفحة واحدة. دلوقتي
  // الشرايح جاية من `?stats=true` على نفس الشرط، فالمانع اتشال.
  p.set('page', String(page || 1));
  p.set('pageSize', String(pageSize || 50));

  const res = await fetch('elos-db://sales?' + p.toString());
  if (!res.ok) throw new Error(await res.text());

  const body = await res.json();
  if (Array.isArray(body)) return { rows: body, total: body.length, pageSize: body.length || 50 };
  // ⚠️ بنرجّع حجم الصفحة **اللي السيرفر طبّقه فعلاً** مش اللي طلبناه —
  //    الهيلبر المشترك بيسقّف الحجم (حد أدنى 10 وأقصى 200)، ولو الكلاينت
  //    فضل على رقمه الشريط بيكذب: يقول «1–2 من 4» والجدول فيه 4 صفوف.
  return {
    rows: body.data || [],
    total: body.pagination?.total || 0,
    pageSize: body.pagination?.pageSize || (pageSize || 50)
  };
}

/** قايمة الأنواع المتاحة — من السيرفر، مش من الصفحة المحمّلة */
async function loadTypeFacets({ fromISO, toISO, search }) {
  try {
    const p = salesQueryParams({ fromISO, toISO, search });
    p.delete('device_type');
    p.set('facets', 'true');
    const res = await fetch('elos-db://sales?' + p.toString());
    if (!res.ok) return [];
    return (await res.json()).types || [];
  } catch (e) { return []; }
}

// ═════════════════════════════════════
// 🎨 RENDERING FUNCTIONS
// ═════════════════════════════════════

function getStatusLabel(status) {
  const labels = {
    completed: 'مكتمل',
    returned: 'مرتجع'
  };
  return labels[status] || status || 'مكتمل';
}

/** شريحة حالة العملية — .led-state من ledger.css (بدل .badge المحلية) */
function statusBadge(status) {
  if (status === 'returned') {
    return '<span class="led-state led-state--returned"><i data-lucide="rotate-ccw"></i>مرتجع</span>';
  }
  return '<span class="led-state led-state--done"><i data-lucide="check"></i>مكتمل</span>';
}

// ── التنسيقات الموحّدة ─────────────────────────────────────────
// فلوس: fmtMoney حصريًا — هي اللي currency-relabel.js بيفهمها. أي رمز
// عملة هاردكود هنا بيفضل ثابت لما المستخدم يغيّر العملة من الإعدادات.
const money = (n) => window.fmtMoney(Number(n) || 0, { abbrev: false, currency: false });

// تواريخ: صيغة واحدة في الصفحة كلها — ar-EG بأرقام لاتينية
function fmtDate(raw) {
  if (!raw) return '—';
  const d = new Date(String(raw).replace(' ', 'T'));
  if (!Number.isFinite(d.getTime())) return '—';
  return d.toLocaleDateString('ar-EG-u-nu-latn', { year: 'numeric', month: 'short', day: 'numeric' })
    + ' · ' + d.toLocaleTimeString('ar-EG-u-nu-latn', { hour: '2-digit', minute: '2-digit' });
}

/** الشركة من الموديل لو مش متسجلة لوحدها (نفس منطق المخزون) */
const DEVICE_BRANDS = ['Apple', 'Samsung', 'Oppo', 'Realme', 'Vivo', 'Xiaomi', 'Nokia', 'Huawei', 'OnePlus', 'Google'];
function brandOf(sale) {
  const model = sale.model || '';
  const hit = DEVICE_BRANDS.find(b => model.startsWith(b + ' '));
  return hit || sale.type || '';
}

/**
 * صف الجدول على قالب المخازن.
 *
 * الإجراءات: 3 أزرار ظاهرة **بلابل نصية** (تفاصيل / مرتجع / طباعة) + قائمة ⋯
 * للباقي (أرشفة / حذف). قبل كده كانت 4 أزرار إيموجي صامتة جنب بعض، وواحد
 * منهم (🗄️) من غير أي لابل — المستخدم لازم يجرّبه عشان يعرف بيعمل إيه.
 *
 * ⚠️ فخ 7 من خطة المخازن: قايمة الـ⋯ لازم تتنقل لـ<body> وقت الفتح، لأن أي
 * أب فيه backdrop-filter/transform بيعمل containing block لـposition:fixed
 * فالقايمة بتتقص جوه الجدول. النقل في toggleSaleRowMenu تحت.
 */
// 🏢 شارة الفرع — بتبان **بس** لما النتيجة نفسها فيها أكتر من فرع (يعني
//    الإدارة مبدّلة على «كل الفروع مجمّعة»).
//
//    القاعدة القديمة كانت `branch_id !== 1` وفيها عيبين:
//      • بتعرض **رقم** الفرع («فرع 2») مش اسمه — والرقم مايقولش حاجة.
//      • على **جهاز الفرع نفسه** كل صف كان بياخد شارة مكتوب عليها «من فرع
//        آخر» — وهو فرعه هو. ضوضاء + معلومة غلط.
function branchChipHtml(row) {
  try {
    if (!row || !row.branch_name) return '';
    if (new Set(filteredSales.map(r => r.branch_id)).size <= 1) return '';
    return ' <span class="branch-chip" title="فرع الفاتورة">' +
           escapeHtml(row.branch_name) + '</span>';
  } catch (_) { return ''; }
}

function rowHtml(s, i) {
  const isReturned = s.status === 'returned';
  const brand = brandOf(s);
  const model = s.model || '—';
  const net = (Number(s.sell_price) || 0) - (Number(s.discount) || 0);

  const customer = (s.client_name && s.client_name.trim())
    || (s.customer_name && s.customer_name.trim())
    || '—';

  // ⚠️ كل حقل جاي من المستخدم بيعدّي على escapeHtml — الموديل والنوع كانوا
  // بيترسموا خام قبل كده رغم إن المستخدم هو اللي بيكتبهم وقت التوريد.
  const deviceCell = brand
    ? `<strong>${escapeHtml(model)}</strong><span class="led-sub">${escapeHtml(brand)}</span>`
    : `<strong>${escapeHtml(model)}</strong>`;

  // عناصر قايمة الـ⋯ — بتختلف حسب حالة البيعة والجهاز
  const menuItems = [];
  // 📒 سجل الصنف — تفكيك كامل للموديل ده (القرار 8). الأجهزة بتتجمّع
  // بالموديل مش بالجهاز، لأن كل جهاز IMEI فريد فمالوش معنى نجمّع عليه.
  menuItems.push(
    `<button class="wh-menu-item" onclick="closeSaleRowMenus(); openSaleItemLedger(${s.id})">
       <i data-lucide="history"></i><span>سجل الصنف</span>
     </button>`);
  if (!isReturned && s.device_status === 'sold' && s.device_id) {
    menuItems.push(
      `<button class="wh-menu-item" onclick="closeSaleRowMenus(); archiveSoldDevice(${s.device_id})">
         <i data-lucide="archive"></i><span>أرشفة الجهاز</span>
       </button>`);
  }
  menuItems.push(
    `<button class="wh-menu-item" onclick="closeSaleRowMenus(); requestDeleteSale(${s.id})">
       <i data-lucide="trash-2"></i><span>حذف العملية</span>
     </button>`);

  const menu = `
    <div class="wh-menu">
      <button class="wh-row-btn" onclick="toggleSaleRowMenu(event, ${s.id})" title="إجراءات أكتر" aria-label="إجراءات أكتر">
        <i data-lucide="more-horizontal"></i>
      </button>
      <div class="wh-menu-list">${menuItems.join('')}</div>
    </div>`;

  // المرتجع مالوش زرار مرتجع تاني، والمؤرشف بيتقال كشارة مش كزرار
  const actions = isReturned
    ? `<button class="wh-row-btn" onclick="openSaleDetails(${s.id})" title="تفاصيل" aria-label="تفاصيل">
         <i data-lucide="eye"></i>
       </button>${menu}`
    : `<button class="wh-row-btn" onclick="openSaleDetails(${s.id})" title="تفاصيل" aria-label="تفاصيل">
         <i data-lucide="eye"></i>
       </button>
       <button class="wh-row-btn" onclick="openSaleReturn(${s.id})" title="مرتجع" aria-label="مرتجع">
         <i data-lucide="rotate-ccw"></i>
       </button>
       <button class="wh-row-btn" onclick="printDeviceSaleInvoice(${s.id})" title="طباعة الفاتورة" aria-label="طباعة">
         <i data-lucide="printer"></i>
       </button>${menu}`;

  const archivedTag = s.device_status === 'archived'
    ? '<span class="wh-badge wh-badge--muted" title="الجهاز في الأرشيف">مؤرشف</span>'
    : '';

  // المرجع = رقم الفاتورة لو موجود، والـid احتياطي.
  // مع الفروع الـid بقى 13 رقم (نطاق الفرع: 2×10¹²+) فعرضه خام بيبقى مقروء
  // بالعافية وبلا معنى للمستخدم — بينما `SAL-B02-000001` بيقول كل حاجة.
  const ref = s.invoice_number
    ? escapeHtml(s.invoice_number)
    : `#${s.id}`;
  const branchTag = branchChipHtml(s);

  return `<tr class="${isReturned ? 'led-row--returned' : ''}" data-sale-id="${s.id}">
    <td><span class="led-ref led-ref--strong">${ref}</span>${branchTag}</td>
    <td>${deviceCell}</td>
    <td>${escapeHtml(s.storage || '—')}</td>
    <td>${escapeHtml(s.ram || '—')}</td>
    <td class="num"><strong>${money(net)}</strong></td>
    <td>${escapeHtml(customer)}</td>
    <td>${fmtDate(s.created_at)}</td>
    <td>${statusBadge(s.status || 'completed')} ${archivedTag}</td>
    <td><div class="wh-row-actions">${actions}</div></td>
  </tr>`;
}

// ── قايمة الـ⋯ في الصف — بتتنقل لـ<body> عشان تعدّي فخ الـcontaining block
let saleMenuHome = null;

window.closeSaleRowMenus = function () {
  document.querySelectorAll('.wh-menu.is-open').forEach(w => w.classList.remove('is-open'));
  document.querySelectorAll('body > .wh-menu-list.wh-menu-floating').forEach(l => {
    l.classList.remove('wh-menu-floating');
    l.removeAttribute('style');
    if (saleMenuHome) saleMenuHome.appendChild(l);
  });
  saleMenuHome = null;
};

window.toggleSaleRowMenu = function (event, id) {
  event.stopPropagation();
  const wrap = event.currentTarget.closest('.wh-menu');
  if (!wrap) return;
  const wasOpen = wrap.classList.contains('is-open');
  window.closeSaleRowMenus();
  if (wasOpen) return;

  const list = wrap.querySelector('.wh-menu-list');
  if (!list) return;

  const r = event.currentTarget.getBoundingClientRect();
  wrap.classList.add('is-open');

  saleMenuHome = wrap;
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

document.addEventListener('click', () => window.closeSaleRowMenus());
window.addEventListener('scroll', () => window.closeSaleRowMenus(), true);

/**
 * 📒 فتح سجل الصنف للموديل بتاع البيعة دي.
 * المفتاح «نوع|موديل|سعة» — نفس التعريف اللي الـendpoint بيجمّع بيه،
 * والمدى الافتراضي = فلتر الصفحة الحالي.
 */
window.openSaleItemLedger = function (saleId) {
  const s = (currentSales || []).find(x => x.id === saleId);
  if (!s) { showToast('تعذّر العثور على العملية', 'error'); return; }
  if (typeof window.openItemLedger !== 'function') {
    showToast('مكوّن سجل الصنف غير محمّل', 'error');
    return;
  }
  const { from, to } = currentRange();
  window.openItemLedger({
    kind: 'devices',
    side: 'sales',
    id: [s.type || '', s.model || '', s.storage || ''].join('|'),
    label: [s.type, s.model, s.storage].filter(Boolean).join(' '),
    from, to
  });
};

/** حذف العملية — التأكيد هنا عشان عنصر القايمة يفضل سطر واحد */
window.requestDeleteSale = async function (saleId) {
  const ok = await showConfirm(
    'هل أنت متأكد من حذف هذه العملية نهائياً؟\nلا يمكن التراجع عن هذا الإجراء.',
    'حذف', 'إلغاء', 'danger'
  );
  if (ok) deleteSale(saleId);
};

// ═════════════════════════════════════
// 📊 STATE & FILTERING
// ═════════════════════════════════════
let currentSales = [];
let filteredSales = [];
let serverTotal = 0;   // إجمالي الصفوف في الفترة — من السيرفر مش من طول القايمة
let lastFilterKey = null;

// Pagination state (Using Shared)
const paginationState = window.SalesShared?.createPaginationState() || {
  currentPage: 1,
  rowsPerPage: window.SalesConstants?.PAGINATION.ROWS_PER_PAGE || 25,
  viewingAll: false,
  reset() { this.currentPage = 1; this.viewingAll = false; },
  getTotalPages(total) { return Math.ceil(total / this.rowsPerPage); },
  getPaginatedData(data) { 
    if (this.viewingAll) return data;
    const start = (this.currentPage - 1) * this.rowsPerPage;
    return data.slice(start, start + this.rowsPerPage);
  }
};

// Backward compatibility
let currentPage = paginationState.currentPage;
let rowsPerPage = paginationState.rowsPerPage;
let viewingAll = paginationState.viewingAll;

/**
 * الفلترة في الكلاينت بقت **على اللي السيرفر مرجّعه بالفعل** بس:
 * التاريخ والبحث اتنقلوا للسيرفر (loadSales)، وفضل هنا فلتر النوع وحالة
 * العملية — الاتنين اختيارات من قوايم مشتقة من نفس النتيجة، فمالهمش لزمة
 * دورة سيرفر جديدة.
 * فلتر المخزن بيفضل كلاينت لأن الراوت مابيدعمهوش.
 */
function applyFiltersLocal() {
  // ⚠️ فضيت عن قصد (Phase 5): فلاتر المخزن والنوع والحالة نزلت **السيرفر**
  //    مع البحث والتاريخ. الفلترة في الكلاينت كانت بتخلّي التلخيص
  //    server-side يشوف صفوف أكتر من اللي الجدول بيعرضها.
  return currentSales;
}

/** يملّي قايمة الأنواع من الداتا نفسها (كانت مفيش فلتر نوع أصلاً) */
function populateTypeFilter(types) {
  const sel = document.getElementById('fType');
  if (!sel) return;
  const keep = sel.value;
  const list = types || [];
  sel.innerHTML = '<option value="">كل الأنواع</option>'
    + list.map(t => `<option value="${escapeHtml(t)}">${escapeHtml(t)}</option>`).join('');
  if (list.includes(keep)) sel.value = keep;
}

// ═════════════════════════════════════
// 📊 KPIs
// ═════════════════════════════════════

// آخر أرقام محسوبة — «الرقم جه منين» بيقرا منها بدل ما يعيد الحساب
let kpiSnapshot = null;

/**
 * 🐞 الصفحة بتجيب `include_returned=true` عشان تعرض المرتجعات في الجدول —
 * بس الـKPIs كانت بتجمعها معاها، فأرقام الصفحة كانت أعلى من الرئيسية
 * والتقارير لنفس الفترة. المرتجع بيفضل في الجدول (بشارة «مرتجع») وبس.
 *
 * وأساس التكلفة اتوحّد على `cost_at_sale ?? purchase_cost` زي ما التقارير
 * بتحسبها: purchase_cost لوحده هو تكلفة الجهاز **الحالية**، فتعديلها بعد
 * البيع كان بيغيّر «ربح» بيعة قديمة بأثر رجعي.
 */
async function loadKpis() {
  const { from, to } = currentRange();
  const search = document.getElementById('q')?.value || '';
  const p = salesQueryParams({ fromISO: from, toISO: to, search });
  p.set('stats', 'true');

  try {
    const res = await fetch('elos-db://sales?' + p.toString());
    if (!res.ok) throw new Error(await res.text());
    kpiSnapshot = await res.json();
  } catch (e) {
    Logger.error('[KPI] فشل جلب التلخيص:', e);
    kpiSnapshot = null;
  }

  const k = kpiSnapshot || { count: 0, revenue: 0, profit: 0, avg: 0, returned_count: 0 };
  const set = (id, v) => { const el = document.getElementById(id); if (el) el.textContent = v; };
  set('kCount', Number(k.count || 0).toLocaleString('en-US'));
  set('kTotal', money(k.revenue));
  set('kProfit', money(k.profit));
  set('kAvg', money(k.avg));
  set('kReturns', Number(k.returned_count || 0).toLocaleString('en-US'));

  // شريحة المرتجعات بتظهر بس لما يكون فيه مرتجعات فعلاً
  const chip = document.getElementById('kpiReturnsChip');
  const sep = document.getElementById('kpiReturnsSep');
  const has = Number(k.returned_count || 0) > 0;
  if (chip) { chip.classList.toggle('is-empty', !has); chip.style.display = has ? '' : 'none'; }
  if (sep) sep.style.display = has ? '' : 'none';

  updateBestSellers(currentSales.filter(x => !window.SalesShared || !window.SalesShared.isFullyReturned(x)));
}

// ── «الرقم جه منين» ──────────────────────────────────────────
// الشريحة ما تبقاش رقم أعمى — تقول جه منين بالظبط. نفس نمط الرئيسية
// والمخازن والأقساط.
window.closeKpiBreakdown = function () {
  document.getElementById('kpiBreakdownModal')?.classList.remove('show');
};

window.showKpiBreakdown = function (kind) {
  if (!kpiSnapshot) return;
  const k = kpiSnapshot;

  const titleEl = document.getElementById('kpiBreakdownTitle');
  const bodyEl = document.getElementById('kpiBreakdownBody');
  if (!titleEl || !bodyEl) return;

  const row = (label, value, note) =>
    `<tr><td>${escapeHtml(label)}${note ? `<span class="led-sub">${escapeHtml(note)}</span>` : ''}</td><td>${value}</td></tr>`;
  const num = (n) => Number(n || 0).toLocaleString('en-US');

  // ⚠️ التفكيك كمان من السيرفر (by_day/by_type) — لو اتحسب في الكلاينت
  //    كان هيرجع يختلف عن الشريحة بنفس السبب اللي Phase 5 موجودة عشانه.
  const specs = {
    count: () => ({
      title: 'عدد العمليات',
      html: `<table class="led-bd">
        <thead><tr><th>البند</th><th>العدد</th></tr></thead>
        <tbody>
          ${row('عمليات محسوبة', num(k.count))}
          ${row('مرتجعة (مستبعدة)', num(k.returned_count))}
        </tbody>
        <tfoot><tr><td>إجمالي الصفوف المعروضة</td><td>${num((k.count || 0) + (k.returned_count || 0))}</td></tr></tfoot>
      </table>
      <div class="led-bd-note">المرتجعات بتفضل ظاهرة في الجدول بشارة «مرتجع» بس مش بتتحسب في الأرقام — نفس دلالة التقارير.</div>`
    }),
    total: () => ({
      title: 'إجمالي المبيعات',
      html: `<table class="led-bd">
        <thead><tr><th>اليوم</th><th>الإجمالي</th></tr></thead>
        <tbody>${(k.by_day || []).filter(d => d.revenue > 0).slice(0, 8).map(d =>
          row(new Date(d.day).toLocaleDateString('ar-EG-u-nu-latn', { day: 'numeric', month: 'short' }),
              money(d.revenue), num(d.count) + ' عملية')).join('') || '<tr><td colspan="2">—</td></tr>'}</tbody>
        <tfoot><tr><td>الإجمالي</td><td>${money(k.revenue)}</td></tr></tfoot>
      </table>
      <div class="led-bd-note">الإجمالي = سعر البيع − الخصم + الرسوم، للعمليات المش مرتجعة في الفترة المختارة.</div>`
    }),
    profit: () => ({
      title: 'صافي الربح',
      html: `<table class="led-bd">
        <thead><tr><th>البند</th><th>القيمة</th></tr></thead>
        <tbody>
          ${row('إجمالي المبيعات', money(k.revenue))}
          ${row('تكلفة الأجهزة المباعة', '− ' + money(k.cost), 'لقطة وقت البيع')}
        </tbody>
        <tfoot><tr><td>صافي الربح</td><td>${money(k.profit)}</td></tr></tfoot>
      </table>
      <div class="led-bd-note">أساس التكلفة «لقطة وقت البيع» — نفس أساس التقارير والرئيسية بالظبط.</div>`
    }),
    avg: () => ({
      title: 'متوسط البيعة',
      html: `<table class="led-bd">
        <thead><tr><th>النوع</th><th>المتوسط</th></tr></thead>
        <tbody>${(k.by_type || []).filter(t => t.count > 0).slice(0, 8).map(t =>
          row(t.type, money(t.avg), num(t.count) + ' عملية')).join('') || '<tr><td colspan="2">—</td></tr>'}</tbody>
        <tfoot><tr><td>المتوسط العام</td><td>${money(k.avg)}</td></tr></tfoot>
      </table>`
    }),
    returns: () => ({
      title: 'المرتجعات',
      html: `<table class="led-bd">
        <thead><tr><th>البند</th><th>القيمة</th></tr></thead>
        <tbody>
          ${row('عدد المرتجعات', num(k.returned_count))}
          ${row('قيمة المرتجع', money(k.returned_value))}
        </tbody>
      </table>
      <div class="led-bd-note">المرتجع الجزئي بيتخصم بالتناسب — نفس معادلة التقارير.</div>`
    })
  };

  const spec = (specs[kind] || specs.count)();
  titleEl.textContent = spec.title + ' — الرقم جه منين';
  bodyEl.innerHTML = spec.html;
  document.getElementById('kpiBreakdownModal')?.classList.add('show', 'active');
};

/** شريحة المرتجعات بتفلتر بالضغط — نفس نمط «تحت الحد الأدنى» في المخازن */
window.filterReturnedOnly = function () {
  const sel = document.getElementById('fStatus');
  if (!sel) return;
  sel.value = sel.value === 'returned' ? '' : 'returned';
  renderTable();
};

// ═════════════════════════════════════
// 🔥 الأكثر مبيعًا (كارت مطوي تحت الجدول)
// ═════════════════════════════════════
function updateBestSellers(list) {
  const container = document.getElementById('bestSellers');
  if (!container) return;

  if (!list.length) {
    container.innerHTML = '<div class="led-rank"><span class="led-rank-name">مفيش بيانات في الفترة دي</span></div>';
    return;
  }

  // 🐞 كان بياخد كل الصفوف بما فيها المرتجعة — دلوقتي بياخد النشطة بس
  // (loadKpis بيبعت الصفوف المش مرتجعة)، فالجهاز اللي اتباع واترجع مابيعدّش «أكتر مبيعًا».
  const counts = {};
  list.forEach(s => {
    const model = s.model || 'غير محدد';
    counts[model] = counts[model] || { n: 0, brand: brandOf(s), total: 0 };
    counts[model].n++;
    counts[model].total += (Number(s.sell_price) || 0) - (Number(s.discount) || 0);
  });

  const top = Object.entries(counts).sort((a, b) => b[1].n - a[1].n).slice(0, 5);

  container.innerHTML = top.map(([model, info], i) => `
    <div class="led-rank">
      <span class="led-rank-no led-rank-no--${i + 1}">${i + 1}</span>
      <span class="led-rank-name">${escapeHtml(model)}
        ${info.brand ? `<span class="led-rank-sub"> · ${escapeHtml(info.brand)}</span>` : ''}
      </span>
      <span class="led-rank-val">${info.n} <span class="led-rank-sub">جهاز · ${money(info.total)}</span></span>
    </div>
  `).join('');
}

// ═════════════════════════════════════
// 🎬 RENDERING
// ═════════════════════════════════════
function renderTable() {
  filteredSales = applyFiltersLocal();

  const tbody = document.getElementById('rows');
  const empty = document.getElementById('empty');
  const resCount = document.getElementById('resCount');
  const table = document.getElementById('salesTable');

  // القايمة المفتوحة لازم ترجع مكانها قبل ما الصفوف تتمسح، وإلا تفضل
  // معلّقة في <body> بعد اختفاء صفها
  window.closeSaleRowMenus();

  if (!filteredSales.length) {
    tbody.innerHTML = '';
    if (table) table.style.display = 'none';
    empty.style.display = '';
    renderPager(0);
  } else {
    if (table) table.style.display = '';
    empty.style.display = 'none';

    // ⚠️ مفيش تقطيع هنا — الصفحة جاية **مقطوعة من السيرفر**
    const start = (currentPage - 1) * rowsPerPage;
    tbody.innerHTML = filteredSales.map((s, i) => rowHtml(s, start + i)).join('');
    renderPager(serverTotal);
  }

  resCount.textContent = serverTotal.toLocaleString('en-US');
  loadKpis();   // الأرقام من السيرفر — الصفحة مابتحسبش

  // الأيقونات بتتولّد بعد كل رندر — lucide بيبدّل <i data-lucide> بـ<svg>
  if (window.lucide?.createIcons) window.lucide.createIcons();
}

/**
 * شريط الترقيم — **ظاهر دايمًا**.
 * قبل كده كان `display:none` ومربوط بمستمع سكرول بيظهّره بعد 40% من
 * ارتفاع الجدول، فالمستخدم اللي عنده صفحتين مايعرفش إن فيه صفحة تانية.
 */
function renderPager(total) {
  const pager = document.getElementById('pager');
  if (!pager) return;

  if (!total || total <= rowsPerPage) { pager.style.display = 'none'; return; }
  pager.style.display = '';

  const totalPages = Math.max(1, Math.ceil(total / rowsPerPage));
  const from = (currentPage - 1) * rowsPerPage + 1;
  const to = Math.min(currentPage * rowsPerPage, total);

  const info = document.getElementById('pagerInfo');
  const pageEl = document.getElementById('pagerPage');
  if (info) info.textContent = `${from}–${to} من ${total.toLocaleString('en-US')}`;
  if (pageEl) pageEl.textContent = `${currentPage} / ${totalPages}`;

  const prev = document.getElementById('pagerPrev');
  const next = document.getElementById('pagerNext');
  if (prev) prev.disabled = currentPage <= 1;
  if (next) next.disabled = currentPage >= totalPages;
}

window.gotoSalesPage = function (delta) {
  const totalPages = Math.max(1, Math.ceil(serverTotal / rowsPerPage));
  const next = Math.min(Math.max(1, currentPage + delta), totalPages);
  if (next === currentPage) return;
  currentPage = next;
  boot(false, false);   // الصفحة الجديدة بتتجاب من السيرفر
  document.querySelector('.wh-table-wrap')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
};

// ═════════════════════════════════════
// 🗄️ أرشفة جهاز مباع (نفس مسار مخزن الأجهزة — archive-device)
//    الأرشفة بتشيل الجهاز من قوائم المخزون وتوديه صفحة الأرشيف.
//    البيعة نفسها بتفضل زي ما هي، والمرتجع لسه ممكن بعدها.
// ═════════════════════════════════════
window.archiveSoldDevice = archiveSoldDevice;
async function archiveSoldDevice(deviceId) {
  if (!deviceId) return;
  const confirmed = await showConfirm(
    'أرشفة الجهاز هتشيله من قوائم المخزون وتنقله لصفحة «الأرشيف».\n\nالبيعة وأرقامها مش هتتأثر، ولسه تقدر تعمل مرتجع بعدها.',
    'أرشفة', 'إلغاء', 'warning'
  );
  if (!confirmed) return;

  try {
    const res = await fetch('elos-db://archive-device', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id: deviceId })
    });
    if (!res.ok) {
      const reason = await res.text();
      throw new Error(reason || `HTTP ${res.status}`);
    }
    // الأرشفة بتشيل الجهاز من قوائم المخزون — نقطة البيع بتفضل عارضاه للبيع
    // من غير الإشعار ده (هي الصفحة الوحيدة اللي بتفضل حيّة طول التشغيل)
    try { window.notifyStockChanged?.('device-archived'); } catch (e) {}
    showToast('🗄️ تم نقل الجهاز للأرشيف', 'success');
    forceRefresh();
  } catch (e) {
    console.error('[SALES] Archive error:', e);
    showToast('فشل نقل الجهاز للأرشيف', 'error');
  }
}

// دبل-كليك على الصف = فتح التفاصيل. أزرار الصف بقت onclick مباشر (نفس نمط
// المخازن)، فمابقاش فيه delegation للأزرار — الدبل-كليك بس.
function handleTableDblClick(e) {
  if (e.target.closest('button')) return;

  const row = e.target.closest('tr[data-sale-id]');
  if (row) {
    openSaleDetails(Number(row.dataset.saleId));
  }
}

// ═════════════════════════════════════
// 👁️ VIEW DETAILS
// ═════════════════════════════════════
window.openSaleDetails = openSaleDetails;
function openSaleDetails(saleId) {
  const sale = currentSales.find(s => s.id === saleId);
  
  if (!sale) {
    showToast('لم يتم العثور على العملية', 'error');
    return;
  }
  
  const dateStr = (sale.created_at || '').replace('T', ' ').slice(0, 16);
  
  // Extract brand from model (same logic as rowHtml)
  let displayType = sale.type || "—";
  let displayModel = sale.model || "—";
  
  const brands = ['Apple', 'Samsung', 'Oppo', 'Realme', 'Vivo', 'Xiaomi', 'Nokia', 'Huawei', 'OnePlus', 'Google'];
  for (const brand of brands) {
    if (displayModel.startsWith(brand + ' ')) {
      displayType = brand;
      break;
    }
  }
  
  // ✅ استخدام type مباشرة لو موجود ومش محدد من الموديل
  if (sale.type && !displayType) {
    displayType = sale.type;
  }
  
  // Check both customer_name and client_name
  const customerDisplay = escapeHtml((sale.client_name && sale.client_name.trim() !== '')
    ? sale.client_name
    : (sale.customer_name && sale.customer_name.trim() !== '')
      ? sale.customer_name
      : 'غير محدد');
  
  // Calculate discount percentage if exists
  const discount = Number(sale.discount || 0);
  const discountPercent = sale.sell_price > 0 ? ((discount / sale.sell_price) * 100).toFixed(1) : 0;
      
      // ✅ FIX: حساب السعر الفعلي بعد الخصم
      const paidNow = Number(sale.paid_now || 0);
      const sellPrice = Number(sale.sell_price || 0);
      const actualPrice = sellPrice - discount; // السعر بعد الخصم
      const remaining = actualPrice - paidNow;

      // Device info - الهامش يُحسب على السعر الفعلي بعد الخصم
      // نفس أساس التكلفة اللي في db/stats.js والتقارير: لقطة وقت البيع أولاً
      const cost = Number(sale.cost_at_sale ?? sale.purchase_cost ?? 0);
      const ntraTax = Number(sale.ntra_tax || 0);
      const margin = actualPrice - cost;
      const marginPct = cost > 0 ? ((margin / cost) * 100).toFixed(1) : 0;
      
      // Condition labels
      const conditionLabels = {
        'new': 'جديد',
        'like_new': 'ممتاز',
        'used': 'مستعمل',
        'faulty': 'به عيب'
      };
      const conditionDisplay = conditionLabels[sale.condition] || sale.condition || '—';
      
      // Format date
      const formatDate = (dateStr) => {
        if (!dateStr) return '—';
        const d = new Date(dateStr);
        return d.toLocaleDateString('en-US', { 
          year: 'numeric', 
          month: 'short', 
          day: 'numeric',
          hour: '2-digit',
          minute: '2-digit'
        });
      };
      
      document.getElementById('saleFields').innerHTML = `
        <!-- Header -->
        <div class="detail-header">
          <div style="font-size: 11px; color: var(--text-secondary); margin-bottom: 4px;">رقم البيع</div>
          <div class="detail-header-number">${sale.invoice_number ? escapeHtml(sale.invoice_number) : `#${sale.id}`}</div>
          ${sale.branch_id && Number(sale.branch_id) !== 1
            ? `<div style="margin-top:6px;font-size:12px;color:var(--accent);font-weight:800">🏢 فرع ${Number(sale.branch_id)}</div>` : ''}
          <div style="margin-top: 8px;">${statusBadge(sale.status || 'completed')}</div>
        </div>
        
        <!-- Device Info -->
        <div class="detail-section">
          <div class="detail-section-title">📱 الجهاز</div>
          <div class="detail-grid">
            <div class="detail-item">
              <div class="detail-item-label">الموديل</div>
              <div class="detail-item-value">${displayModel}</div>
            </div>
            <div class="detail-item">
              <div class="detail-item-label">النوع / السعة</div>
              <div class="detail-item-value">${displayType} • ${sale.storage || '—'}${sale.ram ? ' • ' + escapeHtml(sale.ram) + ' رام' : ''}</div>
            </div>
            <div class="detail-item">
              <div class="detail-item-label">الحالة</div>
              <div class="detail-item-value">${conditionDisplay}${(displayType === 'Apple' && sale.battery_health) ? ` • 🔋${sale.battery_health}%` : ''}${(displayType === 'Apple' && Number(sale.battery_cycles) > 0) ? ` • 🔁${Number(sale.battery_cycles)} دورة` : ''}</div>
            </div>
            ${sale.imei1 ? `
              <div class="detail-item">
                <div class="detail-item-label">IMEI</div>
                <div class="detail-item-value mono">${sale.imei1}</div>
              </div>
            ` : ''}
          </div>
        </div>
        
        <div class="detail-divider"></div>
        
        <!-- Financial Info -->
        <div class="detail-section">
          <div class="detail-section-title">💰 المالية</div>
          <div class="detail-grid">
            ${discount > 0 ? `
              <div class="detail-item full-width" style="background: linear-gradient(135deg, rgba(16,185,129,0.1) 0%, rgba(16,185,129,0.05) 100%); border-color: rgba(16,185,129,0.3);">
                <div class="detail-item-label">سعر البيع بعد الخصم</div>
                <div class="detail-item-value large success">${fmt(actualPrice)} ج.م</div>
              </div>
              <div class="detail-item">
                <div class="detail-item-label">السعر الأصلي</div>
                <div class="detail-item-value" style="text-decoration: line-through; opacity: 0.7;">${fmt(sellPrice)} ج.م</div>
              </div>
              <div class="detail-item">
                <div class="detail-item-label">الخصم</div>
                <div class="detail-item-value" style="color: var(--warning);">- ${fmt(discount)} ج.م (${discountPercent}%)</div>
              </div>
            ` : `
              <div class="detail-item full-width" style="background: linear-gradient(135deg, rgba(16,185,129,0.1) 0%, rgba(16,185,129,0.05) 100%); border-color: rgba(16,185,129,0.3);">
                <div class="detail-item-label">سعر البيع</div>
                <div class="detail-item-value large success">${fmt(sellPrice)} ج.م</div>
              </div>
            `}
            <div class="detail-item">
              <div class="detail-item-label">التكلفة</div>
              <div class="detail-item-value">${fmt(cost)} ج.م</div>
            </div>
            <div class="detail-item">
              <div class="detail-item-label">المدفوع</div>
              <div class="detail-item-value ${paidNow >= actualPrice ? 'success' : 'warning'}">${fmt(paidNow)} ج.م</div>
            </div>
            <div class="detail-item">
              <div class="detail-item-label">الهامش</div>
              <div class="detail-item-value ${margin >= 0 ? 'success' : 'danger'}">${fmt(margin)} ج.م (${marginPct}%)</div>
            </div>
            ${remaining > 0 ? `
              <div class="detail-item">
                <div class="detail-item-label">المتبقي</div>
                <div class="detail-item-value danger">${fmt(remaining)} ج.م</div>
              </div>
            ` : ''}
          </div>
        </div>
        
        <div class="detail-divider"></div>
        
        <!-- Customer & Date -->
        <div class="detail-section">
          <div class="detail-section-title">👤 العميل</div>
          <div class="detail-grid">
            <div class="detail-item">
              <div class="detail-item-label">الاسم</div>
              <div class="detail-item-value">${customerDisplay}</div>
            </div>
            ${sale.customer_phone ? `
              <div class="detail-item">
                <div class="detail-item-label">الهاتف</div>
                <div class="detail-item-value mono">${escapeHtml(sale.customer_phone)}</div>
              </div>
            ` : ''}
            <div class="detail-item ${!sale.customer_phone ? 'full-width' : ''}">
              <div class="detail-item-label">تاريخ البيع</div>
              <div class="detail-item-value">${formatDate(sale.created_at)}</div>
            </div>
          </div>
        </div>
        
        <!-- Return Info -->
        ${sale.status === 'returned' ? `
          <div class="detail-divider"></div>
          <div class="detail-section">
            <div class="detail-section-title" style="color: var(--danger);">🔄 المرتجع</div>
            <div class="detail-grid">
              <div class="detail-item" style="border-color: rgba(239,68,68,0.3);">
                <div class="detail-item-label">القيمة</div>
                <div class="detail-item-value danger">${fmt(sale.refund_amount || 0)} ج.م</div>
              </div>
              ${sale.return_reason ? `
                <div class="detail-item" style="border-color: rgba(239,68,68,0.3);">
                  <div class="detail-item-label">السبب</div>
                  <div class="detail-item-value">${sale.return_reason}</div>
                </div>
              ` : ''}
              ${sale.returned_at ? `
                <div class="detail-item ${!sale.return_reason ? 'full-width' : ''}" style="border-color: rgba(239,68,68,0.3);">
                  <div class="detail-item-label">التاريخ</div>
                  <div class="detail-item-value">${formatDate(sale.returned_at)}</div>
                </div>
              ` : ''}
            </div>
          </div>
        ` : ''}
      `;
      
      // أزرار المودال حسب الحالة. زرار الإقفال بقى الـ× في الهيدر ومربوط
      // مرة واحدة في setupEventListeners — قبل كده كان بيتعاد إنشاؤه وربطه
      // مع كل فتحة، فكل فتحة بتضيف مستمع جديد على نفس الزرار.
      const actionsDiv = document.getElementById('saleModalActions');
      actionsDiv.innerHTML = `
        <button class="btn btn-primary" onclick="printSaleDetails()">
          <i data-lucide="printer"></i><span>طباعة</span>
        </button>
        ${sale.status === 'returned' ? `
        <button class="btn btn-danger" onclick="requestDeleteSale(${sale.id})">
          <i data-lucide="trash-2"></i><span>حذف العملية</span>
        </button>` : ''}
      `;

      document.getElementById('saleModal').classList.add('show');
      if (window.lucide?.createIcons) window.lucide.createIcons();
}

// ═════════════════════════════════════
// 🗑️ DELETE SALE
// ═════════════════════════════════════
async function deleteSale(saleId) {
  if (isLoading) return;
  
  try {
    showLoading();
    
    const res = await fetch('elos-db://delete-sale', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ sale_id: saleId })
    });
    
    const text = await res.text();
    if (!res.ok) throw new Error(text);

    // حذف البيعة بيرجّع الجهاز للمخزون ويعكس حركات الخزينة — الاتنين لازم يتبلّغوا
    try { window.notifyStockChanged?.('sale-deleted'); } catch (e) {}
    try { window.notifyWalletsChanged?.(); } catch (e) {}

    // Close modal
    document.getElementById('saleModal').classList.remove('show');
    
    // إزالة الصف فوراً من الجدول بدون إعادة تحميل
    const row = document.querySelector(`tr[data-sale-id="${saleId}"]`);
    if (row) {
      row.style.animation = 'rowDelete 0.4s ease-out forwards';
      await new Promise(r => setTimeout(r, 400));
      row.remove();
      
      // تحديث البيانات المحلية ثم رندر كامل — بيظبط الترقيم وعدد النتائج
      // والـKPIs مرة واحدة، بدل ما كل واحد فيهم يتحدّث بإيده
      currentSales = currentSales.filter(s => s.id !== saleId);
      renderTable();
    }
    
    showToast('تم حذف العملية بنجاح', 'success');
    
  } catch (error) {
    Logger.error('Delete sale error:', error);
    showToast('تعذر حذف العملية: ' + error.message, 'error');
  } finally {
    hideLoading();
  }
}

// ═════════════════════════════════════
// 🔄 RETURN HANDLING
// ═════════════════════════════════════
// مرتجع في صف المنتج عبر المكوّن الموحّد (اختيار محفظة + تالف/مخزون)
window.openSaleReturn = function (saleId) {
  const s = (currentSales || []).find(x => x.id === saleId);
  if (!s) { showToast('تعذّر العثور على عملية البيع', 'error'); return; }
  if ((s.status || 'completed') !== 'completed') { showToast('هذه العملية مرتجعة بالفعل', 'warning'); return; }
  if (typeof window.openInlineReturn !== 'function') { showToast('مكوّن المرتجع غير محمّل', 'error'); return; }

  const net = (Number(s.sell_price) || 0) - (Number(s.discount) || 0);
  const name = [s.type, s.model, s.storage].filter(Boolean).join(' ') || `جهاز #${s.id}`;
  window.openInlineReturn({
    invoice_number: s.invoice_number || null,
    sale_id: s.id,
    item_type: 'device',
    item_name: name,
    max_qty: 1,
    unit_price: net,
    default_refund: net,
    payment_method: s.payment_method,
    onDone: () => boot(false),
  });
};

// ═════════════════════════════════════
// 🖨️ PRINT FUNCTION
// ═════════════════════════════════════
window.printSaleDetails = printSaleDetails;
function printSaleDetails() {
  // ✅ طباعة فاتورة بيع حقيقية (مثل فاتورة نقطة البيع)
  const sale = currentSales.find(s => {
    const modal = document.getElementById('saleModal');
    const idEl = modal?.querySelector('.detail-header-number');
    if (idEl) {
      const id = Number(idEl.textContent.replace('#', ''));
      return s.id === id;
    }
    return false;
  });

  if (!sale) {
    showToast('لم يتم العثور على بيانات البيع', 'error');
    return;
  }

  const settings = JSON.parse(localStorage.getItem('appSettings') || '{}');
  const paperWidth = settings.printerPaperWidth === '58' ? '54mm' : '72mm';
  const pageSize = settings.printerPaperWidth || '80';

  // بيانات البيع
  const sellPrice = Number(sale.sell_price || 0);
  const discount = Number(sale.discount || 0);
  const actualPrice = sellPrice - discount;
  const paidNow = Number(sale.paid_now || 0);
  const remaining = actualPrice - paidNow;
  const invoiceNumber = sale.invoice_number || `INV-${sale.id}`;

  // اسم الجهاز
  let deviceName = sale.model || 'جهاز';
  const details = [sale.storage, sale.color, sale.condition].filter(Boolean).join(' - ');

  // اسم العميل
  const customerName = sale.client_name || sale.customer_name || '';

  // التاريخ
  const invoiceDate = sale.created_at ? new Date(sale.created_at) : new Date();
  const dateStr = invoiceDate.toLocaleDateString('ar-EG-u-nu-latn');
  const timeStr = invoiceDate.toLocaleTimeString('ar-EG-u-nu-latn', { hour: '2-digit', minute: '2-digit' });

  // طريقة الدفع
  const paymentMethodMap = {
    'cash': 'نقدي',
    'mobile_wallet': 'محفظة إلكترونية',
    'bank': 'حساب بنكي',
    'split': 'تقسيم',
    'deferred': 'آجل',
    'DEFERRED': 'آجل',
    'credit': 'آجل'
  };
  const rawSaleMethod = sale.payment_method || 'cash';
  const isSaleDeferred = ['deferred','DEFERRED','credit'].includes(rawSaleMethod);
  let paymentMethod = paymentMethodMap[rawSaleMethod] || rawSaleMethod || 'نقدي';
  if (isSaleDeferred) {
    paymentMethod = remaining > 0 ? 'آجل (دفع جزئي)' : 'آجل';
  } else if (remaining > 0) {
    paymentMethod = 'آجل (دفع جزئي)';
  }

  const companyPhone = settings.companyPhone || '';
  const companyAddress = settings.companyAddress || '';

  const invoiceHTML = `<!DOCTYPE html>
<html dir="rtl" lang="ar">
<head>
  <meta charset="UTF-8">
  <title>فاتورة بيع #${invoiceNumber}</title>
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
    .header { text-align: center; padding-bottom: 3mm; border-bottom: 0.5mm solid #000; margin-bottom: 2mm; }
    .logo { max-width: 14mm; max-height: 14mm; margin-bottom: 1mm; display: block; margin-left: auto; margin-right: auto; }
    .shop-name { font-size: 16px; font-weight: 700; letter-spacing: 0.5mm; }
    .shop-info { font-size: 10px; font-weight: 600; margin-top: 1mm; }
    .info { display: flex; justify-content: space-between; padding: 2mm 0; font-size: 11px; font-weight: 600; border-bottom: 0.3mm solid #000; }
    .info-num { font-weight: 700; font-size: 12px; }
    .item { padding: 2mm 0; border-bottom: 0.3mm solid #000; }
    .item-header { display: flex; justify-content: space-between; font-weight: 700; font-size: 12px; }
    .item-details { font-size: 10px; font-weight: 600; margin-top: 0.5mm; }
    .item-imei { font-size: 10px; font-weight: 600; font-family: monospace; margin-top: 0.5mm; }
    .summary { border-top: 0.3mm solid #000; padding-top: 2mm; margin-top: 1mm; font-size: 11px; font-weight: 600; }
    .summary-row { display: flex; justify-content: space-between; padding: 1mm 0; }
    .total { background: #000; color: #fff; margin: 3mm -3mm; padding: 4mm 3mm; text-align: center; }
    .total-label { font-size: 10px; font-weight: 600; letter-spacing: 1mm; }
    .total-amount { font-size: 18px; font-weight: 700; margin-top: 1mm; }
    .payment { display: flex; justify-content: space-between; font-size: 11px; font-weight: 600; padding: 2mm 0; }
    .remaining { display: flex; justify-content: space-between; font-size: 11px; font-weight: 700; padding: 2mm 0; color: #000; border-top: 0.3mm dashed #000; }
    .footer { text-align: center; padding-top: 3mm; margin-top: 2mm; border-top: 0.3mm solid #000; }
    .footer-msg { font-size: 11px; font-weight: 600; margin-bottom: 2mm; }
    .elos-sig { margin-top: 3mm; padding-top: 2mm; border-top: 0.3mm dashed #000; font-size: 9px; font-weight: 600; letter-spacing: 0.3mm; }
  </style>
</head>
<body>
  <div class="header">
    ${settings.companyLogo ? `<img src="${settings.companyLogo}" class="logo" />` : ''}
    <div class="shop-name">${settings.companyName || ElosBrand.fallback()}</div>
    ${companyPhone ? `<div class="shop-info">📞 ${companyPhone}</div>` : ''}
    ${companyAddress ? `<div class="shop-info">📍 ${companyAddress}</div>` : ''}
  </div>

  <div class="info">
    <div>
      <div class="info-num">#${invoiceNumber}</div>
      <div>${dateStr} - ${timeStr}</div>
    </div>
    ${customerName ? `<div style="text-align: left; font-weight: 700;">${customerName}</div>` : ''}
  </div>

  <div style="padding: 2mm 0;">
    <div class="item">
      <div class="item-header">
        <span>${deviceName}</span>
        <span>${fmt(actualPrice)}</span>
      </div>
      ${details ? `<div class="item-details">${details}</div>` : ''}
      ${sale.imei1 ? `<div class="item-imei">IMEI: ${sale.imei1}</div>` : ''}
      ${discount > 0 ? `<div class="item-details">خصم: ${fmt(discount)}</div>` : ''}
    </div>
  </div>

  ${discount > 0 ? `
    <div class="summary">
      <div class="summary-row"><span>السعر الأصلي</span><span>${fmt(sellPrice)}</span></div>
      <div class="summary-row"><span>الخصم</span><span>- ${fmt(discount)}</span></div>
    </div>
  ` : ''}

  <div class="total">
    <div class="total-label">الإجمالي</div>
    <div class="total-amount">ج.م ${fmt(actualPrice)}</div>
  </div>

  <div class="payment">
    <span>طريقة الدفع:</span>
    <span>${paymentMethod}</span>
  </div>

  ${paidNow > 0 && paidNow < actualPrice ? `
    <div class="payment">
      <span>المدفوع:</span>
      <span>${fmt(paidNow)} ج.م</span>
    </div>
    <div class="remaining">
      <span>المتبقي:</span>
      <span>${fmt(remaining)} ج.م</span>
    </div>
  ` : ''}

  <div class="footer">
    <div class="footer-msg">${settings.printerFooterMessage || 'شكراً لتعاملكم معنا'}</div>
    ${window.ElosShopContacts ? ElosShopContacts.thermal(settings) : ''}
    ${ElosBrand.html(`<div class="elos-sig">
      <div>ELOS ACCOUNTING SYSTEM</div>
    </div>`)}
  </div>

</body>
</html>`;

  const w = window.open('', '_blank', 'width=400,height=700');
  w.document.write(invoiceHTML);
  w.document.close();

  setTimeout(() => {
    w.focus();
    w.print();
    setTimeout(() => w.close(), 500);
  }, 300);
}

// ═════════════════════════════════════
// ⚡ QUICK FILTERS
// ═════════════════════════════════════
// ═════════════════════════════════════
// 📅 الفترة
// ═════════════════════════════════════
// قايمة فترة واحدة بدل 4 أزرار «فلاتر سريعة» + خانتي تاريخ في لوحة جانبية.
// الافتراضي «هذا الشهر» — كان 6 شهور بتتسحب كلها للكلاينت كل فتحة.
function periodRange(period) {
  const pad = (n) => String(n).padStart(2, '0');
  const iso = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const today = new Date();

  switch (period) {
    case 'today':  return { from: iso(today), to: iso(today) };
    case 'week': {
      const d = new Date(); d.setDate(d.getDate() - 6);
      return { from: iso(d), to: iso(today) };
    }
    case '30days': {
      const d = new Date(); d.setDate(d.getDate() - 29);
      return { from: iso(d), to: iso(today) };
    }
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

// ═════════════════════════════════════
// 🚀 التحميل
// ═════════════════════════════════════
async function boot(loadToday = false, forceRefreshFlag = false) {
  if (isLoading) return;

  try {
    showLoading();

    if (loadToday) {
      const sel = document.getElementById('fPeriod');
      if (sel) { sel.value = 'today'; syncCustomDateInputs(); }
    }

    const { from, to } = currentRange();
    const search = document.getElementById('q')?.value || '';

    // خانتا التاريخ بتعكسا الفترة المختارة دايمًا — عشان المستخدم يشوف
    // الفترة اللي شغالة عليها فعلاً وقت ما يبدّل لـ«مخصصة»
    const fromEl = document.getElementById('from');
    const toEl = document.getElementById('to');
    if (fromEl && !fromEl.value) fromEl.value = from;
    if (toEl && !toEl.value) toEl.value = to;

    // ⚠️ الفلاتر الجديدة (نوع/حالة) جزء من المفتاح — من غيرها تبديل
    //    الفلتر بيرجّع نتيجة الفلتر اللي قبله من الكاش
    const fType = document.getElementById('fType')?.value || '';
    const fStatus = document.getElementById('fStatus')?.value || '';
    const cacheKey = `${from}_${to}_${search.trim()}_${fType}_${fStatus}`;

    // ⚠️ أي تغيير في الفلاتر لازم يرجّع لأول صفحة — من غير كده تبديل
    //    البحث وإنت على صفحة 3 بيطلب صفحة 3 من نتيجة جديدة (غالبًا فاضية).
    if (lastFilterKey !== null && lastFilterKey !== cacheKey) currentPage = 1;
    lastFilterKey = cacheKey;

    // ⚠️ رقم الصفحة جزء من مفتاح الكاش دلوقتي — الكاش بقى بيخزّن **صفحة**
    //    مش الفترة كلها، فمن غيره الصفحة التانية بترجع صفوف الأولى.
    const pageKey = `${cacheKey}_p${currentPage}_${rowsPerPage}`;

    if (!forceRefreshFlag && SalesCache.isValid() && SalesCache.cacheKey === pageKey) {
      const cached = SalesCache.get();
      currentSales = cached.rows || [];
      serverTotal = cached.total || 0;
    } else {
      const res = await loadSales({ fromISO: from, toISO: to, search, page: currentPage, pageSize: rowsPerPage });
      currentSales = res.rows;
      serverTotal = res.total;
      // الكلاينت بيتزامن مع حجم الصفحة الفعلي — وإلا الشريط والجدول يتفرقوا
      if (res.pageSize && res.pageSize !== rowsPerPage) rowsPerPage = res.pageSize;
      SalesCache.set({ rows: currentSales, total: serverTotal }, pageKey);
    }

    populateTypeFilter(await loadTypeFacets({ fromISO: from, toISO: to, search }));
    renderTable();

  } catch (error) {
    if (window.SalesErrorHandler) {
      window.SalesErrorHandler.showError(error, {
        NETWORK_ERROR: 'فشل الاتصال بالخادم. يرجى التحقق من الاتصال.',
        SERVER_ERROR: 'حدث خطأ في الخادم. يرجى المحاولة مرة أخرى.'
      }, {
        duration: window.SalesConstants?.NOTIFICATIONS.ERROR_DURATION || 5000
      });
    } else {
      Logger.error('Load sales error:', error);
      showToast('تعذر تحميل المبيعات: ' + error.message, 'error');
    }
    currentSales = [];
    renderTable();
  } finally {
    hideLoading();
  }
}

function forceRefresh() {
  SalesCache.invalidate();
  boot(false, true);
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
// 🔌 الربط
// ═════════════════════════════════════
function setupEventListeners() {
  const on = (id, ev, fn) => document.getElementById(id)?.addEventListener(ev, fn);

  // البحث — server-side، فبيعيد التحميل مش الرندر (بـdebounce)
  const debouncedReload = debounce(() => boot(false, true), 350);
  on('q', 'input', debouncedReload);
  on('q', 'keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); boot(false, true); } });

  on('fPeriod', 'change', () => { syncCustomDateInputs(); boot(false, true); });
  on('from', 'change', () => boot(false, true));
  on('to', 'change', () => boot(false, true));

  // نزلت السيرفر (Phase 5) — بتعيد التحميل زي البحث والفترة
  on('fType', 'change', () => { currentPage = 1; boot(false, true); });
  on('fStatus', 'change', () => { currentPage = 1; boot(false, true); });

  on('btnResetFilters', 'click', () => {
    const q = document.getElementById('q'); if (q) q.value = '';
    const t = document.getElementById('fType'); if (t) t.value = '';
    const st = document.getElementById('fStatus'); if (st) st.value = '';
    const p = document.getElementById('fPeriod'); if (p) p.value = 'month';
    syncCustomDateInputs();
    boot(false, true);
  });

  on('btnRefresh', 'click', forceRefresh);

  // الترقيم
  on('pagerPrev', 'click', () => window.gotoSalesPage(-1));
  on('pagerNext', 'click', () => window.gotoSalesPage(1));
  on('pagerSize', 'change', (e) => {
    rowsPerPage = Number(e.target.value) || 50;
    currentPage = 1;
    boot(false, false);
  });

  // المودالات
  on('btnClose', 'click', () => document.getElementById('saleModal')?.classList.remove('show'));
  on('btnPrint', 'click', printSaleDetails);

  document.getElementById('rows')?.addEventListener('dblclick', handleTableDblClick);

  window.addEventListener('click', (e) => {
    const saleModal = document.getElementById('saleModal');
    if (e.target === saleModal) saleModal.classList.remove('show');
  });

  document.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && shortcutKey(e) === 'f') {
      e.preventDefault();
      const q = document.getElementById('q');
      if (q) { q.focus(); q.select(); }
    }
    if ((e.ctrlKey || e.metaKey) && shortcutKey(e) === 'r') {
      e.preventDefault();
      forceRefresh();
    }
    if (e.key === 'Escape') {
      document.getElementById('saleModal')?.classList.remove('show');
      window.closeKpiBreakdown();
      window.closeSaleRowMenus();
    }
  });
}

// ═══════════════════════════════════════════════════════════════
// 🖨️ طباعة فاتورة جهاز - تستخدم التصميم المشترك
// ═══════════════════════════════════════════════════════════════
window.printDeviceSaleInvoice = function(saleId) {
  const sale = currentSales.find(s => s.id === saleId);
  if (!sale) {
    showToast('لم يتم العثور على العملية', 'error');
    return;
  }

  if (typeof buildReceiptHTML !== 'function') {
    showToast('دالة الطباعة غير متوفرة', 'error');
    return;
  }

  const saleDate = sale.created_at ? new Date(sale.created_at.replace(' ', 'T')) : new Date();
  const name = ((sale.type || '') + ' ' + (sale.model || '')).trim() || 'جهاز';
  const details = [sale.storage, sale.color, sale.condition].filter(Boolean).join('·');
  const discount = Number(sale.discount || 0);
  const sellPrice = Number(sale.sell_price || 0);
  // 🧾 السعر المخزّن شامل الضريبة — الفاتورة بتعرض الصافي والضريبة سطر لوحده
  const vat = Number(sale.vat_amount || 0);
  const netPrice = sellPrice - vat;

  const receiptHTML = buildReceiptHTML({
    invoiceNumber: sale.invoice_number || `SAL-${sale.id}`,
    dateStr: saleDate.toLocaleDateString('ar-EG-u-nu-latn'),
    timeStr: saleDate.toLocaleTimeString('ar-EG-u-nu-latn', { hour: '2-digit', minute: '2-digit' }),
    customerName: sale.customer_name || sale.client_name || '',
    customerPhone: sale.customer_phone || '',
    items: [{
      name: name,
      price: netPrice,
      qty: 1,
      details: details,
      imei: sale.imei1 || '',
      discount: discount
    }],
    subtotal: netPrice,
    totalDiscount: discount,
    vatAmount: vat,
    vatRate: Number(sale.vat_rate || 0),
    sellerName: sale.seller_name || sale.username || '',
    // 📝 ملاحظة الفاتورة المتسجّلة (Migration 186)
    invoiceNote: sale.invoice_note || '',
    total: sellPrice - discount,
    paymentMethod: sale.payment_method || 'cash',
    splitMethods: sale.payment_methods ? (typeof sale.payment_methods === 'string' ? JSON.parse(sale.payment_methods) : sale.payment_methods) : null
  });

  // مسار الطباعة الموحّد (حراري أو A4 حسب الإعدادات) — receipt-builder.js
  printReceiptHTML(receiptHTML, '🖨️ تم إرسال الفاتورة للطابعة');
};
// ⚠️ printDeviceSaleInvoice كانت **متداخلة جوه** initPaginationScrollDetection
// (القوس اللي كان هنا هو اللي بيقفلها) — يعني الدالة ماكانتش بتتعرّف غير لما
// مستمع سكرول الترقيم يتركّب. بقت top-level مع شيل نظام الترقيم القديم.

// ═════════════════════════════════════
// 🚀 INIT
// ═════════════════════════════════════
(async function init() {
  Logger.log('📈 ElOs Sales — قالب السجلات');

  // كاش الجلسة بيتصفّر عند كل فتحة عشان الصفحة ماتبدأش بأرقام قديمة
  SalesCache.invalidate();

  syncCustomDateInputs();
  setupEventListeners();

  try {
    await boot(false);
  } catch (error) {
    Logger.error('❌ Init error:', error);
    showToast('حدث خطأ أثناء تحميل النظام', 'error');
  }

  // 🔄 الصفحة بقت **تسمع** كمان: أي بيعة أو مرتجع من نقطة البيع بيصفّي
  //    الكاش ويعيد التحميل. اتنقل للهيلبر المشترك في Phase 3 عشان الأربع
  //    صفحات يبقوا نسخة واحدة — وبيضيف كمان إعادة التحميل عند رجوع الـiframe
  //    للظهور (elos:page-reshow) اللي كانت ناقصة هنا.
  window.SalesShared?.bindDataSync(SalesCache, () => boot(false, true));
})();

