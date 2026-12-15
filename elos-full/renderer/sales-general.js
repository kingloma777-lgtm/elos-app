// ═══════════════════════════════════════════════════════════════
// 📈 ELOS GENERAL SALES SYSTEM - All Sales in One Page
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
const todayISO = window.SalesShared?.todayISO || (() => new Date().toISOString().slice(0, 10));
const debounce = window.SalesShared?.debounce || function(func, delay = 300) {
  let timeoutId;
  return function (...args) {
    clearTimeout(timeoutId);
    timeoutId = setTimeout(() => func.apply(this, args), delay);
  };
};

const searchDebounceDelay = window.SalesConstants?.TIMING.SEARCH_DEBOUNCE || 200;

// ═════════════════════════════════════
// 💾 CACHE SYSTEM (Using Shared)
// ═════════════════════════════════════
const SalesCache = window.SalesShared?.createCache('generalSalesCache') || {
  data: null,
  timestamp: null,
  cacheKey: null,
  duration: window.SalesConstants?.CACHE.DURATION || 5 * 60 * 1000,
  set(data, key) {
    this.data = data;
    this.timestamp = Date.now();
    this.cacheKey = key;
    try {
      sessionStorage.setItem('generalSalesCache', JSON.stringify({
        data: data,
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
      const cached = sessionStorage.getItem('generalSalesCache');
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
      sessionStorage.removeItem('generalSalesCache');
    } catch (e) {}
  }
};

// ═════════════════════════════════════
// 📊 STATE MANAGEMENT
// ═════════════════════════════════════
let allSales = []; // صفوف الصفحة الحالية — جاية مقطوعة من السيرفر
let serverTotal = 0;
let lastFilterKey = null;
let filteredSales = [];

// حالة الترقيم — بسيطة وظاهرة دايمًا (نفس باقي صفحات السجلات)
let currentPage = 1;
let rowsPerPage = 50;

// ═════════════════════════════════════
// 🌐 API CALLS
// ═════════════════════════════════════

/**
 * Load device sales
 */
/**
 * سجل موحّد **مقطوع من السيرفر** (Phase 5 — الترقيم).
 * قبل كده الصفحة كانت بتضرب **أربع** endpoints كاملة وتطبّعهم وتدمجهم
 * وتفلترهم وتصفّحهم في الرندرر. `sales-general-feed` بيعمل ده كله في
 * استعلام واحد وبيرجّع نفس أسماء الحقول اللي الصفحة بترسم بيها.
 */
function sgQueryParams() {
  const p = new URLSearchParams();
  const { from, to } = currentRange();
  if (from) p.set('from', from);
  if (to) p.set('to', to);
  const type = document.getElementById('typeFilter')?.value || 'all';
  if (type && type !== 'all') p.set('type', type);
  const status = document.getElementById('fStatus')?.value || '';
  if (status) p.set('status', status);
  const term = (document.getElementById('q')?.value || '').trim();
  if (term) p.set('search', term);
  return p;
}

async function loadAllSales({ page, pageSize }) {
  const p = sgQueryParams();
  p.set('page', String(page || 1));
  p.set('pageSize', String(pageSize || 50));

  const res = await fetch('elos-db://sales-general-feed?' + p.toString());
  if (!res.ok) throw new Error(await res.text());
  const body = await res.json();
  return { rows: body.data || [], total: body.total || 0, pageSize: body.pageSize || (pageSize || 50) };
}
// ── التنسيقات الموحّدة ─────────────────────────────────────────
const money = (n) => window.fmtMoney(Number(n) || 0, { abbrev: false, currency: false });

function fmtDate(raw) {
  if (!raw) return '—';
  const d = new Date(String(raw).replace(' ', 'T'));
  if (!Number.isFinite(d.getTime())) return '—';
  return d.toLocaleDateString('ar-EG-u-nu-latn', { year: 'numeric', month: 'short', day: 'numeric' })
    + ' · ' + d.toLocaleTimeString('ar-EG-u-nu-latn', { hour: '2-digit', minute: '2-digit' });
}

const TYPE_META = {
  device:     { label: 'جهاز',      icon: 'smartphone', ledger: 'devices' },
  accessory:  { label: 'إكسسوار',   icon: 'headphones', ledger: 'accessories' },
  repair:     { label: 'قطعة صيانة', icon: 'wrench',     ledger: 'repair_parts' },
  repair_pos: { label: 'قطعة غيار',  icon: 'package',    ledger: 'repair_parts' }
};

function typeBadge(type) {
  const m = TYPE_META[type] || TYPE_META.device;
  return `<span class="led-state led-state--info"><i data-lucide="${m.icon}"></i>${m.label}</span>`;
}

function statusBadge(status) {
  if (status === 'returned') {
    return '<span class="led-state led-state--returned"><i data-lucide="rotate-ccw"></i>مرتجع</span>';
  }
  if (status === 'pending') {
    return '<span class="led-state led-state--warn"><i data-lucide="clock"></i>منتظر</span>';
  }
  return '<span class="led-state led-state--done"><i data-lucide="check"></i>مكتمل</span>';
}

/**
 * صف الجدول على قالب المخازن.
 * ⚠️ فخ 7: قايمة الـ⋯ بتتنقل لـ<body> — تفاصيل في toggleSgRowMenu.
 */
function rowHtml(sale) {
  const isReturned = sale.status === 'returned';
  const meta = TYPE_META[sale.type] || TYPE_META.device;

  const product = `<strong>${escapeHtml(sale.product_name || '—')}</strong>`
    + (sale.product_details ? `<span class="led-sub">${escapeHtml(sale.product_details)}</span>` : '');

  const customer = `${escapeHtml(sale.customer_name || '—')}`
    + (sale.customer_phone ? `<span class="led-sub">${escapeHtml(sale.customer_phone)}</span>` : '');

  // 📒 سجل الصنف بيشتغل **حسب نوع الصف** — كل نوع بيروح للـkind بتاعه
  const canLedger = !!sale.item_id;
  const menu = `
    <div class="wh-menu">
      <button class="wh-row-btn" onclick="toggleSgRowMenu(event)" title="إجراءات أكتر" aria-label="إجراءات أكتر">
        <i data-lucide="more-horizontal"></i>
      </button>
      <div class="wh-menu-list">
        <button class="wh-menu-item" ${canLedger ? '' : 'disabled'}
                onclick="closeSgRowMenus(); openRowItemLedger('${escapeHtml(String(sale.type))}','${escapeHtml(String(sale.id))}')">
          <i data-lucide="history"></i><span>سجل الصنف</span>
        </button>
      </div>
    </div>`;

  return `<tr class="${isReturned ? 'led-row--returned' : ''}" data-sale-id="${escapeHtml(String(sale.id))}" data-sale-type="${escapeHtml(String(sale.type))}">
    <td>${fmtDate(sale.created_at)}</td>
    <td>${typeBadge(sale.type)}</td>
    <td>${product}</td>
    <td>${customer}</td>
    <td class="num">${Number(sale.quantity || 0).toLocaleString('en-US')}</td>
    <td class="num"><strong>${money(sale.total)}</strong></td>
    <td>${statusBadge(sale.status)}</td>
    <td><div class="wh-row-actions">${menu}</div></td>
  </tr>`;
}

// ── قايمة الـ⋯ في الصف — بتتنقل لـ<body> (فخ 7)
let sgMenuHome = null;

window.closeSgRowMenus = function () {
  document.querySelectorAll('.wh-menu.is-open').forEach(w => w.classList.remove('is-open'));
  document.querySelectorAll('body > .wh-menu-list.wh-menu-floating').forEach(l => {
    l.classList.remove('wh-menu-floating');
    l.removeAttribute('style');
    if (sgMenuHome) sgMenuHome.appendChild(l);
  });
  sgMenuHome = null;
};

window.toggleSgRowMenu = function (event) {
  event.stopPropagation();
  const wrap = event.currentTarget.closest('.wh-menu');
  if (!wrap) return;
  const wasOpen = wrap.classList.contains('is-open');
  window.closeSgRowMenus();
  if (wasOpen) return;

  const list = wrap.querySelector('.wh-menu-list');
  if (!list) return;

  const r = event.currentTarget.getBoundingClientRect();
  wrap.classList.add('is-open');

  sgMenuHome = wrap;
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

document.addEventListener('click', () => window.closeSgRowMenus());
window.addEventListener('scroll', () => window.closeSgRowMenus(), true);

/**
 * 📒 سجل الصنف حسب نوع الصف — ده اللي الخطة طلبته للصفحة دي بالظبط:
 * «في العامة بيشتغل حسب نوع الصف».
 */
window.openRowItemLedger = function (type, saleId) {
  const s = (allSales || []).find(x => String(x.id) === String(saleId) && x.type === type);
  if (!s) { showToast('تعذّر العثور على العملية', 'error'); return; }
  if (!s.item_id) { showToast('العملية دي مش مربوطة بصنف مسجّل', 'warning'); return; }
  if (typeof window.openItemLedger !== 'function') {
    showToast('مكوّن سجل الصنف غير محمّل', 'error');
    return;
  }
  const meta = TYPE_META[type] || TYPE_META.device;
  const { from, to } = currentRange();
  window.openItemLedger({
    kind: meta.ledger,
    side: 'sales',
    id: s.item_id,
    label: s.product_name || meta.label,
    from, to
  });
};

// ═════════════════════════════════════
// 🔎 الفلترة في الكلاينت
// ═════════════════════════════════════
function applyFiltersLocal() {
  // ⚠️ فضيت عن قصد (Phase 5): النوع والحالة والبحث نزلوا **السيرفر** مع
  //    الفترة، والصفحة بتعرض الصفوف اللي جاتلها مقطوعة زي ما هي.
  return allSales;
}

// ═════════════════════════════════════
// 🎬 الرسم
// ═════════════════════════════════════
function renderTable() {
  const tbody = document.getElementById('rows');
  if (!tbody) return;

  filteredSales = applyFiltersLocal();

  // ⚠️ مفيش تقطيع — الصفحة جاية **مقطوعة من السيرفر**
  const total = serverTotal;
  const totalPages = Math.max(1, Math.ceil(total / rowsPerPage));
  const start = (currentPage - 1) * rowsPerPage;

  tbody.innerHTML = filteredSales.map(rowHtml).join('');

  const emptyEl = document.getElementById('empty');
  const wrapEl = document.querySelector('.wh-table-wrap');
  const shown = filteredSales.length;
  if (emptyEl) emptyEl.style.display = shown === 0 ? '' : 'none';
  if (wrapEl) wrapEl.style.display = shown === 0 ? 'none' : '';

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

window.gotoSgPage = function (delta) {
  const totalPages = Math.max(1, Math.ceil(serverTotal / rowsPerPage));
  const next = currentPage + delta;
  if (next < 1 || next > totalPages) return;
  currentPage = next;
  boot(false, true);   // الصفحة الجديدة بتتجاب من السيرفر
  document.querySelector('.wh-table-wrap')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
};

// ═════════════════════════════════════
// 📊 KPIs
// ═════════════════════════════════════
let kpiSnapshot = null;

/**
 * 🐞 كانت بتجمع كل الصفوف زي ما هي — بما فيها المرتجعات والمرتجع الجزئي
 * (returned_quantity متجاهل). اتصلح في Phase 0 بـnetFactor؛ ده نفس الحساب
 * على القالب الجديد مع لقطة للتفكيك.
 */
/**
 * الشرايح من **السيرفر** (Phase 5) — `sales-general-stats` بيلخّص الأربع
 * مصادر بنفس شظايا db/stats.js وبيجمعهم، فمعيار المرحلة («مجموع الصفحات
 * الثلاثة = العامة») بيتحقق **بالبناء** مش بالمصادفة.
 * ⚠️ نفس فلاتر الجدول (النوع/الحالة/البحث) بتتبعت معاه.
 */
async function updateStats() {
  const { from, to } = currentRange();
  const p = new URLSearchParams();
  if (from) p.set('from', from);
  if (to) p.set('to', to);
  const type = document.getElementById('typeFilter')?.value || 'all';
  if (type && type !== 'all') p.set('type', type);
  const status = document.getElementById('fStatus')?.value || '';
  if (status) p.set('status', status);
  const term = (document.getElementById('q')?.value || '').trim();
  if (term) p.set('search', term);

  try {
    const res = await fetch('elos-db://sales-general-stats?' + p.toString());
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

  const has = Number(k.returned_count || 0) > 0;
  const chip = document.getElementById('kpiReturnsChip');
  const sep = document.getElementById('kpiReturnsSep');
  if (chip) { chip.classList.toggle('is-empty', !has); chip.style.display = has ? '' : 'none'; }
  if (sep) sep.style.display = has ? '' : 'none';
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

  // التفكيك **بالنوع** — جاي من السيرفر (by_type) بنفس دلالة الشريحة
  const LABEL = { device: 'أجهزة', accessory: 'إكسسوارات', repair: 'قطع صيانة (تذاكر)', repair_pos: 'قطع غيار (نقطة بيع)' };
  const byType = {};
  (k.by_type || []).forEach(v => {
    byType[LABEL[v.kind] || v.kind] = { count: v.count, total: v.revenue, profit: v.profit, avg: v.avg };
  });

  const specs = {
    count:  { title: 'العمليات', col: 'عمليات', get: v => v.count, fmt: n => Number(n || 0).toLocaleString('en-US'), sum: k.count },
    total:  { title: 'إجمالي المبيعات', col: 'الإجمالي', get: v => v.total, fmt: money, sum: k.revenue },
    profit: { title: 'صافي الربح', col: 'الربح', get: v => v.profit, fmt: money, sum: k.profit },
    avg:    { title: 'متوسط العملية', col: 'المتوسط', get: v => v.avg, fmt: money, sum: k.avg }
  };
  const spec = specs[kind];
  if (!spec) return;

  titleEl.textContent = spec.title + ' — الرقم جه منين';

  const list = Object.entries(byType)
    .map(([name, v]) => ({ name, val: spec.get(v) }))
    .filter(r => r.val !== 0)
    .sort((a, b) => b.val - a.val);

  const parts = [];
  if (!list.length) {
    parts.push('<div class="led-bd-note">مفيش عمليات في الفترة دي.</div>');
  } else {
    parts.push('<table class="led-bd"><thead><tr><th>النوع</th><th>' + spec.col + '</th></tr></thead><tbody>');
    list.forEach(r => parts.push('<tr><td>' + escapeHtml(r.name) + '</td><td>' + spec.fmt(r.val) + '</td></tr>'));
    parts.push('</tbody><tfoot><tr><td>الإجمالي</td><td>' + spec.fmt(spec.sum) + '</td></tr></tfoot></table>');
  }

  if (Number(k.returned_count || 0) > 0) {
    parts.push('<div class="led-bd-note">➕ ' + Number(k.returned_count).toLocaleString('en-US')
      + ' عملية مرتجع في الفترة — مستبعدة من الأرقام دي زي ما التقارير بتعمل، '
      + 'وظاهرة في الجدول لما تختار «مرتجع» من فلتر الحالة.</div>');
  }

  bodyEl.innerHTML = parts.join('');
  document.getElementById('kpiBreakdownModal')?.classList.add('show');
};

/** شريحة المرتجعات بتفلتر بالضغط */
window.filterReturnedOnly = function () {
  const sel = document.getElementById('fStatus');
  if (!sel) return;
  sel.value = sel.value === 'returned' ? '' : 'returned';
  currentPage = 1;
  renderTable();
};
// ═════════════════════════════════════
// 🔔 التوست والسبينر
// ═════════════════════════════════════
// التوست بيجي من shared.js — لو لأي سبب مش محمّل، fallback بسيط عشان
// رسالة خطأ ماتضيعش صامتة.
const showToast = window.showToast || function (msg) { console.log('[TOAST]', msg); };

let isLoading = false;

function showLoading() {
  isLoading = true;
  let el = document.getElementById('loading-spinner');
  if (!el) {
    el = document.createElement('div');
    el.id = 'loading-spinner';
    el.style.cssText = 'position:fixed;inset:0;display:flex;align-items:center;justify-content:center;z-index:9999;pointer-events:none;';
    el.innerHTML = '<div style="width:52px;height:52px;border:4px solid rgba(139,92,246,0.15);border-top-color:#8b5cf6;border-radius:50%;animation:spin .8s linear infinite"></div>';
    const st = document.createElement('style');
    st.textContent = '@keyframes spin{to{transform:rotate(360deg)}}';
    el.appendChild(st);
    document.body.appendChild(el);
  }
  el.style.display = 'flex';
}

function hideLoading() {
  isLoading = false;
  const el = document.getElementById('loading-spinner');
  if (el) el.style.display = 'none';
}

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
    case 'month':
    default: {
      const d = new Date(today.getFullYear(), today.getMonth(), 1);
      return { from: iso(d), to: iso(today) };
    }
  }
}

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
async function boot(loadToday = false, forceRefresh = false) {
  try {
    if (loadToday) {
      const sel = document.getElementById('fPeriod');
      if (sel) { sel.value = 'today'; syncCustomDateInputs(); }
    }

    // أي تغيير في الفلاتر بيرجّع لأول صفحة
    const filterKey = sgQueryParams().toString();
    if (lastFilterKey !== null && lastFilterKey !== filterKey) currentPage = 1;
    lastFilterKey = filterKey;

    const res = await loadAllSales({ page: currentPage, pageSize: rowsPerPage });
    allSales = res.rows;
    serverTotal = res.total;
    if (res.pageSize && res.pageSize !== rowsPerPage) rowsPerPage = res.pageSize;

    renderTable();

  } catch (err) {
    if (window.SalesErrorHandler) {
      window.SalesErrorHandler.showError(err, {
        NETWORK_ERROR: 'فشل الاتصال بالخادم. يرجى التحقق من الاتصال.',
        SERVER_ERROR: 'حدث خطأ في الخادم. يرجى المحاولة مرة أخرى.'
      });
    } else {
      Logger.error('Boot error:', err);
      showToast('فشل تحميل البيانات: ' + err.message, 'error');
    }
    allSales = [];
    renderTable();
    hideLoading();
  }
}

function forceRefreshAll() {
  SalesCache.invalidate();
  boot(false, true);
}

// ═════════════════════════════════════
// 🔌 الربط
// ═════════════════════════════════════
document.addEventListener('DOMContentLoaded', () => {
  const on = (id, ev, fn) => document.getElementById(id)?.addEventListener(ev, fn);

  // كاش الجلسة بيتصفّر عند كل فتحة عشان الصفحة ماتبدأش بأرقام قديمة
  SalesCache.invalidate();

  syncCustomDateInputs();

  const debouncedReload = debounce(() => { currentPage = 1; boot(false, true); }, searchDebounceDelay);
  on('q', 'input', debouncedReload);
  // نزلوا السيرفر (Phase 5) — بيعيدوا التحميل زي الفترة
  on('typeFilter', 'change', () => { currentPage = 1; boot(false, true); });
  on('fStatus', 'change', () => { currentPage = 1; boot(false, true); });

  on('fPeriod', 'change', () => { syncCustomDateInputs(); boot(false, true); });
  on('from', 'change', () => boot(false, true));
  on('to', 'change', () => boot(false, true));

  on('btnRefresh', 'click', forceRefreshAll);

  on('btnResetFilters', 'click', () => {
    const q = document.getElementById('q'); if (q) q.value = '';
    const t = document.getElementById('typeFilter'); if (t) t.value = 'all';
    const st = document.getElementById('fStatus'); if (st) st.value = '';
    const per = document.getElementById('fPeriod'); if (per) per.value = 'month';
    syncCustomDateInputs();
    boot(false, true);
  });

  on('pagerPrev', 'click', () => window.gotoSgPage(-1));
  on('pagerNext', 'click', () => window.gotoSgPage(1));
  on('pagerSize', 'change', (e) => {
    // لازم يعيد **التحميل** — الترقيم بقى server-side
    rowsPerPage = Number(e.target.value) || 50;
    currentPage = 1;
    boot(false, true);
  });

  document.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && (e.key === 'f' || e.key === 'ف')) {
      e.preventDefault();
      document.getElementById('q')?.focus();
    }
    if ((e.ctrlKey || e.metaKey) && (e.key === 'r' || e.key === 'ق')) {
      e.preventDefault();
      forceRefreshAll();
    }
    if (e.key === 'Escape') {
      window.closeKpiBreakdown();
      window.closeSgRowMenus();
      if (typeof window.closeItemLedger === 'function') window.closeItemLedger();
    }
  });

  boot(false, false);

  // 🔄 الصفحة بقت **تسمع**: أي بيعة أو مرتجع من نقطة البيع بيصفّي الكاش
  //    ويعيد التحميل. قبل كده كاش الـ5 دقايق كان بيعرض أرقام قديمة.
  window.SalesShared?.bindDataSync(SalesCache, () => boot(false, true));

  if (window.lucide?.createIcons) window.lucide.createIcons();
});

// Export for debugging
window.GeneralSales = {
  loadAllSales,
  renderTable,
  updateStats,
  get allSales() { return allSales; },
  get filteredSales() { return filteredSales; }
};
