// ═══════════════════════════════════════════════════════════════
// 📦 GENERAL PURCHASES PAGE - Unified View
// ═══════════════════════════════════════════════════════════════

// Fallbacks
if (!window.Logger) window.Logger = { log: () => {}, warn: () => {}, error: console.error, debug: () => {}, info: () => {} };
if (!window.fmt) window.fmt = (n, decimals = 2) => Number(n || 0).toLocaleString('en-US', { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
if (!window.escapeHtml) window.escapeHtml = (text) => { if (text === null || text === undefined) return ''; const div = document.createElement('div'); div.textContent = String(text); return div.innerHTML; };
const fmt = window.fmt;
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

// ═════════════════════════════════════
// 🔄 LOADING FUNCTIONS
// ═════════════════════════════════════
// Use Loading from shared.js if available, otherwise create fallback
function showLoading(message = 'جاري التحميل...') {
  if (window.Loading && typeof window.Loading.show === 'function') {
    window.Loading.show(message);
  } else {
    // Fallback: create simple loading overlay
    let overlay = document.getElementById('loadingOverlay');
    if (overlay) return;
    
    overlay = document.createElement('div');
    overlay.id = 'loadingOverlay';
    overlay.style.cssText = `
      position: fixed;
      inset: 0;
      background: rgba(0, 0, 0, 0.6);
      backdrop-filter: blur(4px);
      z-index: 10002;
      display: flex;
      align-items: center;
      justify-content: center;
      flex-direction: column;
      gap: 16px;
    `;
    overlay.innerHTML = `
      <style>
        @keyframes spin { to { transform: rotate(360deg); } }
      </style>
      <div style="
        width: 48px;
        height: 48px;
        border: 4px solid #3d4350;
        border-top-color: #00d4aa;
        border-radius: 50%;
        animation: spin 1s linear infinite;
      "></div>
      <span style="color: #e6e8ee; font-size: 14px;">${escapeHtml(message)}</span>
    `;
    document.body.appendChild(overlay);
  }
}

function hideLoading() {
  if (window.Loading && typeof window.Loading.hide === 'function') {
    window.Loading.hide();
  } else {
    // Fallback: remove loading overlay
    const overlay = document.getElementById('loadingOverlay');
    if (overlay) overlay.remove();
  }
}

// ═════════════════════════════════════
// 📊 STATE MANAGEMENT (Using Shared)
// ═════════════════════════════════════
let filteredPurchases = [];   // صفحة واحدة جاية من السيرفر
let feedTotal = 0;
let feedTotalPages = 1;
let feedStats = null;

// Pagination state (Using Shared)
const paginationState = window.SalesShared?.createPaginationState() || {
  currentPage: 1,
  rowsPerPage: 25,
  viewingAll: false
};

let currentPage = paginationState.currentPage;
let rowsPerPage = paginationState.rowsPerPage;
let viewingAll = paginationState.viewingAll;

// ═════════════════════════════════════
// 🌐 API CALLS
// ═════════════════════════════════════

/**
 * سجل المشتريات — **صفحة واحدة server-side** (Phase 5)
 * ───────────────────────────────────────────────────────────────
 * قبل كده الصفحة كانت بتسحب `repair-parts-movements` **كله** و
 * `safe-transactions` **كله** (جدولين كاملين) وتفلتر وتطبّع وتدمج وتصفّح
 * في الرندرر. دلوقتي `purchases-feed` بيعمل التطبيع والفلترة والترقيم
 * في استعلام واحد، والصفحة بتعرض اللي جالها بس.
 *
 * ومعاه المدفوع بقى صح لسطور الفواتير: الدفع بيتسجّل على مستوى الفاتورة
 * فالسطر كان بيبان آجل بالكامل — دلوقتي بيتوزّع بنسبة قيمة السطر.
 */
function feedParams(extra) {
  const p = new URLSearchParams();
  const from = document.getElementById('from')?.value;
  const to = document.getElementById('to')?.value;
  if (from) p.set('from', from);
  if (to) p.set('to', to);
  const type = document.getElementById('typeFilter')?.value;
  if (type && type !== 'all') p.set('type', type);
  const search = (document.getElementById('searchInput')?.value || '').trim();
  if (search) p.set('search', search);
  Object.entries(extra || {}).forEach(([k, v]) => p.set(k, v));
  return p;
}

async function loadAllPurchases() {
  try {
    showLoading();

    const [listRes, statsRes] = await Promise.all([
      fetch('elos-db://purchases-feed?' + feedParams({ page: currentPage, pageSize: rowsPerPage }).toString()),
      fetch('elos-db://purchases-feed?' + feedParams({ stats: 'true' }).toString())
    ]);
    if (!listRes.ok) throw new Error(await listRes.text());

    const payload = await listRes.json();
    feedTotal = payload.total || 0;
    feedTotalPages = payload.totalPages || 1;
    // الصفوف جاية منورملة من السيرفر — الصفحة مابتحسبش ولا بتطبّع
    filteredPurchases = (payload.data || []).map(r => ({
      id: r.id,
      type: r.kind,
      product_name: r.product_name || '-',
      product_details: r.product_details || '',
      supplier_name: r.supplier_name || '',
      price: Number(r.unit_price) || 0,
      quantity: Number(r.quantity) || 0,
      total: Number(r.total) || 0,
      paid: Number(r.paid) || 0,
      remaining: Number(r.remaining) || 0,
      created_at: r.created_at,
      status: r.status || 'completed',
      ref_kind: r.ref_kind || ''
    }));

    feedStats = statsRes.ok ? await statsRes.json() : null;
    renderSummary();
    renderTable();
    updatePagination();

    hideLoading();
  } catch (error) {
    hideLoading();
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

// ═════════════════════════════════════
// 📊 شرايح المؤشرات — الصفحة كانت **صفر KPIs**
// ─────────────────────────────────────
// الأرقام من `purchases-feed?stats=true` (نفس فلاتر الجدول بالحرف)،
// والصفحة مابتجمعش ولا رقم.
// ═════════════════════════════════════
const pgMoney = (n) => window.fmtMoney(Number(n) || 0, { abbrev: false, currency: false });
const pgNum = (n) => Number(n || 0).toLocaleString('en-US');

function renderSummary() {
  const set = (id, v) => { const el = document.getElementById(id); if (el) el.textContent = v; };
  const k = feedStats || { count: 0, qty: 0, total: 0, paid: 0, remaining: 0 };
  set('kCount', pgNum(k.count));
  set('kQty', pgNum(Math.round(Number(k.qty) || 0)));
  set('kTotal', pgMoney(k.total));
  set('kPaid', pgMoney(k.paid));
  set('kRemaining', pgMoney(k.remaining));
  set('resCount', pgNum(feedTotal));
}

// ── «الرقم جه منين» — التفكيك من السيرفر (by_kind / by_supplier) ──
window.closeKpiBreakdown = function () {
  document.getElementById('kpiBreakdownModal')?.classList.remove('is-open');
};

const PG_KIND_LABEL = { device: 'أجهزة', accessory: 'إكسسوارات', repair_part: 'قطع صيانة' };

window.showKpiBreakdown = function (kind) {
  if (!feedStats) return;
  const titleEl = document.getElementById('kpiBreakdownTitle');
  const bodyEl = document.getElementById('kpiBreakdownBody');
  if (!titleEl || !bodyEl) return;

  // العدد والقطع بيتفككوا **بالنوع**، والفلوس **بالمورد** — كل واحد
  // والسؤال الطبيعي عليه في سجل بيخلط تلات أنواع.
  const byKind = (feedStats.by_kind || []).map(v => ({ name: PG_KIND_LABEL[v.kind] || v.kind, count: v.count, total: v.total }));
  const bySupplier = (feedStats.by_supplier || []).map(v => ({ name: v.name, count: v.count, total: v.total }));

  const specs = {
    count: { title: 'عدد العمليات', col: 'عمليات', src: byKind, get: v => v.count, fmt: pgNum, sum: feedStats.count, head: 'النوع' },
    qty:   { title: 'عدد القطع', col: 'عمليات', src: byKind, get: v => v.count, fmt: pgNum, sum: feedStats.count, head: 'النوع' },
    total: { title: 'إجمالي المشتريات', col: 'الإجمالي', src: bySupplier, get: v => v.total, fmt: pgMoney, sum: feedStats.total, head: 'المورد' },
    paid:  { title: 'المدفوع', col: 'الإجمالي', src: bySupplier, get: v => v.total, fmt: pgMoney, sum: feedStats.total, head: 'المورد' }
  };
  const spec = specs[kind];
  if (!spec) return;

  const list = spec.src.map(v => ({ name: v.name, val: spec.get(v) })).filter(r => r.val > 0).sort((a, b) => b.val - a.val);

  titleEl.textContent = spec.title + ' — الرقم جه منين';
  bodyEl.innerHTML = list.length ? `
    <table class="led-bd">
      <thead><tr><th>${spec.head}</th><th>${spec.col}</th></tr></thead>
      <tbody>${list.map(r => `<tr><td>${escapeHtml(r.name)}</td><td>${spec.fmt(r.val)}</td></tr>`).join('')}</tbody>
      <tfoot><tr><td>الإجمالي</td><td>${spec.fmt(spec.sum)}</td></tr></tfoot>
    </table>
    <div class="led-bd-note">الأرقام دي بتتبع الفلاتر المطبّقة فوق (الفترة والنوع والبحث).</div>
  ` : '<div class="led-bd-note">مفيش بيانات في الفترة دي.</div>';

  document.getElementById('kpiBreakdownModal')?.classList.add('is-open');
};

function applyFilters() {
  // الفلترة بقت server-side — الصفحة بترجع لأولها وتعيد الطلب
  currentPage = 1;
  loadAllPurchases();
}

// ═════════════════════════════════════
// 🎨 RENDER TABLE
// ═════════════════════════════════════

function renderTable() {
  const tbody = document.getElementById('purchasesBody');
  if (!tbody) return;

  const emptyEl = document.getElementById('empty');
  const wrapEl = document.querySelector('.wh-table-wrap');
  const shown = filteredPurchases.length;
  if (emptyEl) emptyEl.style.display = shown === 0 ? '' : 'none';
  if (wrapEl) wrapEl.style.display = shown === 0 ? 'none' : '';

  // ⚠️ مفيش تقطيع هنا — الصفحة جاية **مقطوعة من السيرفر** أصلاً
  tbody.innerHTML = filteredPurchases.map(p => {
    const returned = p.status === 'returned';
    const badgeClass = p.type === 'device' ? 'wh-badge--info'
                     : p.type === 'repair_part' ? 'wh-badge--warn' : 'wh-badge--ok';
    const badgeText = PG_KIND_LABEL[p.type] || p.type;
    return `<tr class="pg-clickable ${returned ? 'led-row--returned' : ''}" data-kind="${escapeHtml(p.type)}" data-id="${escapeHtml(String(p.id))}">
      <td>${pgDate(p.created_at)}</td>
      <td><span class="wh-badge ${badgeClass}">${escapeHtml(badgeText)}</span></td>
      <td>
        <div class="pg-row-title">${escapeHtml(p.product_name || '—')}</div>
        ${p.product_details ? `<div class="led-sub">${escapeHtml(p.product_details)}</div>` : ''}
      </td>
      <td>${escapeHtml(p.supplier_name || '—')}</td>
      <td class="num">${pgNum(p.quantity || 0)}</td>
      <td class="num">${pgMoney(p.price)}</td>
      <td class="num"><strong>${pgMoney(p.total)}</strong></td>
      <td class="num">${pgMoney(p.paid)}</td>
      <td class="num">${pgMoney(p.remaining)}</td>
      <td>${returned
        ? '<span class="led-state led-state--returned"><i data-lucide="rotate-ccw"></i>مرتجع</span>'
        : '<span class="led-state led-state--done"><i data-lucide="check"></i>مكتمل</span>'}</td>
    </tr>`;
  }).join('');

  // النقر على الصف بيفتح التفاصيل — مربوط بالتفويض بدل onclick لكل صف
  tbody.querySelectorAll('tr[data-id]').forEach(tr => {
    tr.addEventListener('click', () => {
      const row = filteredPurchases.find(x => String(x.id) === tr.dataset.id && x.type === tr.dataset.kind);
      if (row) showPurchaseDetails(row);
    });
  });

  if (window.lucide?.createIcons) window.lucide.createIcons();
}

/** تاريخ بصيغة واحدة في الصفحة كلها */
function pgDate(raw) {
  if (!raw) return '—';
  const d = new Date(String(raw).replace(' ', 'T'));
  if (!Number.isFinite(d.getTime())) return '—';
  return d.toLocaleDateString('ar-EG-u-nu-latn', { year: 'numeric', month: 'short', day: 'numeric' });
}

// ═════════════════════════════════════
// 📄 PAGINATION
// ═════════════════════════════════════

function updatePagination() {
  const pager = document.getElementById('pager');
  const totalPages = feedTotalPages;
  // الشريط بيستخبى بس لما يكون فيه صفحة واحدة — مش بسكرول زي القديم
  if (pager) pager.style.display = feedTotal > rowsPerPage ? '' : 'none';

  const start = feedTotal === 0 ? 0 : (currentPage - 1) * rowsPerPage + 1;
  const end = Math.min(currentPage * rowsPerPage, feedTotal);

  const info = document.getElementById('paginationInfo');
  if (info) info.textContent = feedTotal ? `${start}–${end} من ${pgNum(feedTotal)}` : '—';
  const pageEl = document.getElementById('pageNumbers');
  if (pageEl) pageEl.textContent = `${currentPage} / ${totalPages}`;

  const prev = document.getElementById('prevPage');
  const next = document.getElementById('nextPage');
  if (prev) prev.disabled = currentPage <= 1;
  if (next) next.disabled = currentPage >= totalPages;
}

function goToPage(page) {
  if (page < 1 || page > feedTotalPages || page === currentPage) return;
  currentPage = page;
  loadAllPurchases();   // الصفحة الجديدة بتتجاب من السيرفر
}
window.goToPage = goToPage;

// ═════════════════════════════════════

/** اختيار الفترة — نفس مفردات باقي الصفحات */
function onPeriodChange() {
  const v = document.getElementById('fPeriod')?.value || '6months';
  const fromEl = document.getElementById('from');
  const toEl = document.getElementById('to');
  const custom = v === 'custom';
  if (fromEl) fromEl.style.display = custom ? '' : 'none';
  if (toEl) toEl.style.display = custom ? '' : 'none';
  if (custom) { applyFilters(); return; }

  const now = new Date();
  const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  let start = '';
  if (v === 'today') start = iso(now);
  else if (v === 'week') { const d = new Date(now); d.setDate(d.getDate() - 7); start = iso(d); }
  else if (v === 'month') start = iso(new Date(now.getFullYear(), now.getMonth(), 1));
  else if (v === 'year') start = iso(new Date(now.getFullYear(), 0, 1));
  else if (v === '6months') { const d = new Date(now); d.setMonth(d.getMonth() - 6); start = iso(d); }

  if (fromEl) fromEl.value = start;
  if (toEl) toEl.value = v === 'all' ? '' : iso(now);
  applyFilters();
}
window.onPeriodChange = onPeriodChange;

function clearFilters() {
  const set = (id, v) => { const el = document.getElementById(id); if (el) el.value = v; };
  set('searchInput', '');
  set('typeFilter', 'all');
  set('fPeriod', '6months');
  onPeriodChange();
}
window.clearFilters = clearFilters;

// ═════════════════════════════════════
// 🔍 DETAILS MODAL (Placeholder)
// ═════════════════════════════════════

const KIND_LABEL = { device: 'جهاز', accessory: 'إكسسوار', repair_part: 'قطعة صيانة' };

/**
 * تفاصيل الصف — كانت `TODO: Implement purchase details modal` بتطبع في
 * الكونسول وتطلّع توست باسم الصنف وبس. دلوقتي بتجيب الصف كامل من
 * `purchases-feed-details` (كل نوع وجدوله) وتعرضه في مودال.
 */
async function showPurchaseDetails(purchase) {
  try {
    const res = await fetch(`elos-db://purchases-feed-details?kind=${encodeURIComponent(purchase.type)}&id=${encodeURIComponent(purchase.id)}`);
    if (!res.ok) throw new Error(await res.text());
    const { kind, row } = await res.json();

    const money = (v) => fmt(Number(v) || 0) + ' ج.م';
    const dateStr = row.created_at
      ? new Date(String(row.created_at).replace(' ', 'T')).toLocaleString('ar-EG-u-nu-latn', {
          year: 'numeric', month: 'long', day: 'numeric', hour: '2-digit', minute: '2-digit'
        })
      : '-';

    const box = (label, value) => `<div class="pg-detail"><span class="pg-detail-label">${escapeHtml(label)}</span><span class="pg-detail-value">${escapeHtml(String(value ?? '-'))}</span></div>`;

    let specific = '';
    if (kind === 'device') {
      specific =
        box('الجهاز', [row.device_type || row.dev_type, row.device_model || row.dev_model].filter(Boolean).join(' ') || '-') +
        box('السعة / اللون', [row.device_storage || row.dev_storage, row.device_color || row.dev_color].filter(Boolean).join(' · ') || '-') +
        box('IMEI 1', row.imei1 || row.dev_imei1 || '-') +
        box('IMEI 2', row.imei2 || row.dev_imei2 || '-') +
        box('المخزن', row.warehouse_name || '-') +
        box('حالة الجهاز', row.device_status || '-');
    } else {
      specific =
        box('الصنف', row.item_name || '-') +
        box('الفئة', row.category || '-') +
        (kind === 'accessory' ? box('الباركود', row.barcode || '-') : box('الكود (SKU)', row.sku || '-')) +
        box('الكمية', Math.abs(Number(row.quantity ?? row.qty) || 0)) +
        box('سعر الوحدة', money(row.unit_price ?? row.unit_cost));
    }

    const paid = Number(row.paid_amount ?? row.paid_now) || 0;
    const total = kind === 'device'
      ? Number(row.total_cost) || 0
      : Number(row.total_price ?? (Math.abs(Number(row.qty) || 0) * (Number(row.unit_cost) || 0))) || 0;

    showDetailsModal(`تفاصيل ${KIND_LABEL[kind] || ''} — #${row.id}`, `
      <div class="pg-detail-grid">
        ${box('التاريخ', dateStr)}
        ${box('المورد', row.supplier_name || 'غير محدد')}
        ${box('تليفون المورد', row.supplier_phone || '-')}
        ${specific}
        ${box('الإجمالي', money(total))}
        ${box('المدفوع', money(paid))}
        ${box('المتبقي', money(Math.max(0, total - paid)))}
        ${box('الحالة', row.status === 'returned' ? 'مرتجع' : 'مكتمل')}
      </div>
      ${row.notes || row.note ? `<div class="pg-detail-notes"><b>ملاحظات:</b> ${escapeHtml(row.notes || row.note)}</div>` : ''}
    `);
  } catch (e) {
    Logger.error('[PG-DETAILS]', e);
    showToast('تعذّر جلب التفاصيل: ' + (e.message || ''), 'error');
  }
}

function showDetailsModal(title, html) {
  let modal = document.getElementById('pgDetailsModal');
  if (!modal) {
    modal = document.createElement('div');
    modal.id = 'pgDetailsModal';
    modal.className = 'pg-modal-overlay';
    modal.innerHTML = `
      <div class="pg-modal">
        <div class="pg-modal-header">
          <div class="pg-modal-title" id="pgDetailsTitle"></div>
          <button class="pg-modal-close" onclick="closePgDetails()" aria-label="إغلاق">✕</button>
        </div>
        <div class="pg-modal-body" id="pgDetailsBody"></div>
      </div>`;
    document.body.appendChild(modal);
    modal.addEventListener('mousedown', (e) => { if (e.target === modal) closePgDetails(); });
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closePgDetails(); });
  }
  document.getElementById('pgDetailsTitle').textContent = title;
  document.getElementById('pgDetailsBody').innerHTML = html;
  modal.classList.add('is-open');
}

function closePgDetails() {
  document.getElementById('pgDetailsModal')?.classList.remove('is-open');
}
window.closePgDetails = closePgDetails;

// ═════════════════════════════════════
// 🚀 INITIALIZATION
// ═════════════════════════════════════

window.boot = async function() {
  // Set default date range (last 6 months)
  const now = new Date();
  const sixMonthsAgo = new Date();
  sixMonthsAgo.setMonth(sixMonthsAgo.getMonth() - 6);

  const fromInput = document.getElementById('from');
  const toInput = document.getElementById('to');
  // المدى الافتراضي بيتحدد من `fPeriod` (آخر 6 شهور) — بالتاريخ **المحلي**
  // مش UTC، لأن toISOString كان بيرجّع يوم ورا حسب المنطقة الزمنية.
  onPeriodChange();

  // Event listeners
  document.getElementById('from')?.addEventListener('change', applyFilters);
  document.getElementById('to')?.addEventListener('change', applyFilters);
  document.getElementById('typeFilter')?.addEventListener('change', applyFilters);
  
  const searchInput = document.getElementById('searchInput');
  if (searchInput) {
    searchInput.addEventListener('input', debounce(applyFilters, 300));
  }

  // الفترة بقت select في شريط الأدوات بدل أربع أزرار في العمود الجانبي
  document.getElementById('fPeriod')?.addEventListener('change', onPeriodChange);

  // Refresh button
  document.getElementById('refreshBtn')?.addEventListener('click', loadAllPurchases);

  // Pagination buttons
  document.getElementById('prevPage')?.addEventListener('click', () => goToPage(currentPage - 1));
  document.getElementById('nextPage')?.addEventListener('click', () => goToPage(currentPage + 1));

  // التحميل الأولي بيحصل من onPeriodChange فوق (بيضبط المدى وبينادي applyFilters)
  if (window.lucide?.createIcons) window.lucide.createIcons();
};

// Auto-boot if DOM is ready
if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', window.boot);
} else {
  window.boot();
}


