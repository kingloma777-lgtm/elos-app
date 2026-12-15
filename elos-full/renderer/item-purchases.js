/**
 * ELOS — صفحة توريدات الأصناف الموحّدة (إكسسوارات + قطع غيار)
 * ═══════════════════════════════════════════════════════════════
 * الصفحة دي بتحل محل فوركين كانوا **14,779 سطر** بتطابق مقيس 95% في
 * أسماء الدوال و51% في الأجسام حرفيًا — لدرجة إن دوال باسم
 * `executeAccessoryReturn` كانت هي الشغالة فعليًا جوّه فورك قطع الغيار.
 *
 * ⚠️ القاعدة الملزمة: **ممنوع** أي اسم حقل أو endpoint خاص بنوع يتكتب هنا.
 *    كل فرق بين النوعين متغلّف في `js/item-purchases-adapter.js` (IP).
 *    السبب مش تجميلي: `.quantity` على صنف قطع غيار بترجّع `undefined`
 *    فالكمية تبقى صفر والتوريد يتسجّل غلط ومن غير ما حد يلاحظ.
 *
 * التصنيف اللي كل قراءة حقل بتتحكم بيه:
 *   • صنف من الكتالوج  → IP.stockOf / IP.itemCostOf / IP.sellPriceOf / IP.minStockOf
 *   • صف حركة من الـAPI → IP.qtyOf / IP.costOf / IP.itemIdOf / IP.lineTotalOf
 *   • حالة داخلية لسطور الفاتورة → أسماء محايدة (item_id/quantity/unit_price)،
 *     والتحويل لأسماء الـAPI في IP.invoiceItemBody / IP.returnBody بس.
 */

var IP = window.ItemPurchases;
IP.init(new URLSearchParams(location.search).get('type'));

// Fallbacks لو utils.js لسه ماتحمّلش
if (!window.Logger) window.Logger = { log: () => {}, warn: () => {}, error: console.error, debug: () => {}, info: () => {} };
if (!window.fmt) window.fmt = (n, d = 2) => Number(n || 0).toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d });
if (!window.escapeHtml) window.escapeHtml = (t) => { if (t === null || t === undefined) return ''; const d = document.createElement('div'); d.textContent = String(t); return d.innerHTML; };
const fmt = window.fmt;
const escapeHtml = window.escapeHtml;

// فلوس: fmtMoney الموحّدة حصريًا — هي اللي currency-relabel.js بيفهمها.
// ممنوع `ج.م` هاردكود وممنوع curSym() محلية (القاعدة 5 في قسم الدروس).
const ipMoney = (n) => window.fmtMoney(Number(n) || 0, { abbrev: false, currency: false });
const ipMoneyCur = (n) => window.fmtMoney(Number(n) || 0, { abbrev: false });
const ipNum = (n) => Number(n || 0).toLocaleString('en-US');

/** تاريخ بصيغة واحدة في الصفحة كلها */
function ipDate(raw, withTime) {
  if (!raw) return '—';
  const d = new Date(String(raw).replace(' ', 'T'));
  if (!Number.isFinite(d.getTime())) return '—';
  const day = d.toLocaleDateString('ar-EG-u-nu-latn', { year: 'numeric', month: 'short', day: 'numeric' });
  if (!withTime) return day;
  return day + ' · ' + d.toLocaleTimeString('ar-EG-u-nu-latn', { hour: '2-digit', minute: '2-digit' });
}

function ipToday() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

// ═════════════════════════════════════════════════════════════
// 🔔 إشعار الصفحات الحيّة بعد أي عملية كاتبة
// ─────────────────────────────────────────────────────────────
// نقطة البيع بتفضل عايشة في iframe طول تشغيل البرنامج (keepAlive)،
// والخزينة بتفضل عارضة أرصدة محمّلة. الصفحة فيها 9 عمليات بتغيّر المخزون
// و/أو المحافظ — من غير الإشعار ده بيفضلوا عارضين أرقام قديمة.
// wallets=false للعمليات اللي بتلمس الكتالوج بس (إنشاء صنف بكمية 0).
// ═════════════════════════════════════════════════════════════
function syncAfterWrite(reason, opts) {
  try { window.notifyStockChanged?.(reason); } catch (e) { /* الإشعار مش سبب لكسر العملية */ }
  if (!opts || opts.wallets !== false) {
    try { window.notifyWalletsChanged?.(); } catch (e) {}
  }
}

/** اسم الإشعار بيحمل النوع عشان يبان في اللوج مين اللي كتب */
const syncTag = (what) => `${IP.type}-${what}`;

// ═════════════════════════════════════
// 🌐 الحالة
// ═════════════════════════════════════
let allItems = [];        // كتالوج الأصناف (إكسسوارات أو قطع غيار)
let allSuppliers = [];
let allPurchases = [];    // حركات التوريد السريع
let allInvoices = [];
let allReturns = [];
let selectedQuickItem = null;
let invoiceItems = [];    // سطور الفاتورة — بأسماء **محايدة**
let paymentWallets = [];
let kpiSnapshot = null;

const ITEMS_PER_PAGE = 25;
let currentPage = { all: 1, invoices: 1, quick: 1, returns: 1 };
let filteredData = { all: [], invoices: [], quick: [], returns: [] };
let filters = { dateFrom: '', dateTo: '', supplierId: '', searchTerm: '' };

// ═════════════════════════════════════
// 💳 المحافظ
// ═════════════════════════════════════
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

function fillWalletSelect(selectEl, walletType) {
  const list = paymentWallets.filter(w => w.type === walletType);
  if (!list.length) {
    selectEl.innerHTML = '<option value="">لا توجد محافظ متاحة</option>';
    return false;
  }
  selectEl.innerHTML = list.map(w =>
    `<option value="${w.id}" ${w.is_default ? 'selected' : ''}>${escapeHtml(w.name + (w.is_default ? ' (افتراضي)' : ''))}</option>`
  ).join('');
  return true;
}

/** قايمة المحافظ في مودالات التوريد (prefix = quick | invoice) */
async function updatePaymentWalletsList(prefix) {
  const methodSelect = document.getElementById(`${prefix}PaymentMethod`);
  const group = document.getElementById(`${prefix}WalletSelectGroup`);
  const select = document.getElementById(`${prefix}WalletSelect`);
  const paidInput = document.getElementById(`${prefix}PaidAmount`);
  if (!methodSelect || !group || !select) return;

  const method = methodSelect.value;

  // «آجل» → المدفوع صفر تلقائي (ومنع إعادة الملء التلقائي بعدها)
  if (method === 'deferred' && paidInput) {
    paidInput.value = '0';
    paidInput.dataset.userModified = 'true';
    if (prefix === 'quick') calculateQuickPayment(); else calculateInvoicePayment();
  }

  if (method !== 'mobile_wallet' && method !== 'bank') {
    group.style.display = 'none';
    return;
  }
  if (paymentWallets.length === 0) await loadPaymentWallets();
  group.style.display = fillWalletSelect(select, method) ? 'block' : 'none';
}
window.updatePaymentWalletsList = updatePaymentWalletsList;

/** قايمة المحافظ في خيارات التسوية جوّه المرتجع */
async function updateSettlementWalletsList() {
  const radio = document.querySelector('input[name="settlementOption"]:checked');
  const group = document.getElementById('settlementWalletSelectGroup');
  const select = document.getElementById('settlementWalletSelect');
  if (!radio || !group || !select) return;

  const opt = radio.value;
  if (opt !== 'refund_wallet' && opt !== 'refund_bank') { group.style.display = 'none'; return; }
  if (paymentWallets.length === 0) await loadPaymentWallets();
  group.style.display = fillWalletSelect(select, opt === 'refund_wallet' ? 'mobile_wallet' : 'bank') ? 'block' : 'none';
}
window.updateSettlementWalletsList = updateSettlementWalletsList;

/** قايمة المحافظ في الاسترداد العادي جوّه المرتجع */
async function updateRefundWalletsList() {
  const radio = document.querySelector('input[name="refundWalletType"]:checked');
  const group = document.getElementById('refundWalletSelectGroup');
  const select = document.getElementById('refundWalletSelect');
  if (!radio || !group || !select) return;

  const t = radio.value;
  if (t !== 'mobile_wallet' && t !== 'bank') { group.style.display = 'none'; return; }
  if (paymentWallets.length === 0) await loadPaymentWallets();
  group.style.display = fillWalletSelect(select, t) ? 'block' : 'none';
}
window.updateRefundWalletsList = updateRefundWalletsList;

// ═════════════════════════════════════════════════════════════
// 🏢 الموردين — المنطق كله في js/supplier-picker.js المشترك
// ─────────────────────────────────────────────────────────────
// الأغلفة دي رفيعة عن قصد: التسجيل/منع التكرار/عرض الرصيد/تحديث القوايم
// كلهم في مكان واحد بدل نسخة لكل صفحة (اللي كانت بتتباعد بصمت).
// ═════════════════════════════════════════════════════════════
const SUPPLIER_SELECTS = ['quickSupplierId', 'invoiceSupplierId'];

/**
 * SupplierPicker.fill بيحط خيار أول واحد بس، والصفحة دي محتاجة اتنين:
 * «بدون مورد» + «مورد جديد…». فبنملّي بالمشترك وبنحقن الخيار التاني بعده.
 */
function populateSupplierSelects() {
  window.SupplierPicker.fill(SUPPLIER_SELECTS, { newOptionValue: '', newOptionLabel: 'بدون مورد' });
  SUPPLIER_SELECTS.forEach(id => {
    const select = document.getElementById(id);
    if (!select || select.querySelector('option[value="__new__"]')) return;
    const opt = document.createElement('option');
    opt.value = '__new__';
    opt.textContent = '➕ مورد جديد…';
    select.insertBefore(opt, select.options[1] || null);
  });
}

async function loadSuppliers() {
  await window.SupplierPicker.load(true);
  allSuppliers = window.SupplierPicker.all;
  return allSuppliers;
}

/** الرصيد الحي من الكاش المشترك (موجب = مستحق للمورد علينا) */
const supplierBalanceOf = (id) => window.SupplierPicker.balanceOf(id);
const supplierNameOf = (id) => (allSuppliers.find(s => String(s.id) === String(id))?.name) || '';

async function resolveSupplierSelection(selectId, nameId, phoneId) {
  const id = await window.SupplierPicker.resolve({
    selectId, nameId, phoneId,
    newValue: '__new__',
    refillSelects: null            // بنملّي بنفسنا عشان خيار «مورد جديد» مايضيعش
  });
  allSuppliers = window.SupplierPicker.all;
  if (id) { populateSupplierSelects(); populateSupplierFilter(); }
  return id ? String(id) : null;
}

function populateSupplierFilter() {
  const el = document.getElementById('filterSupplier');
  if (!el) return;
  const keep = el.value;
  el.innerHTML = '<option value="">كل الموردين</option>' + allSuppliers
    .filter(s => s.is_active !== 0)
    .map(s => `<option value="${s.id}">${escapeHtml(s.name || ('مورد #' + s.id))}</option>`)
    .join('');
  if (keep) el.value = keep;
}

// ═══════════════════════════════════════════════════════════════
// 💡 المبلغ المدفوع الافتراضي
// طالما فيه مورد متحدد → الافتراضي **صفر** (الفاتورة على حسابه)، عشان
// حد مايسجّلش فاتورة «مدفوعة» بالغلط وهو بس اختار المورد والأصناف.
// من غير مورد (شراء نقدي عابر) بيتعبّى بالإجمالي.
// ═══════════════════════════════════════════════════════════════
function defaultPaidValue(supplierSelectId, grandTotal) {
  const sid = (document.getElementById(supplierSelectId)?.value || '').trim();
  if (sid) return '0';   // شامل «__new__» (مورد جديد = حساب برضه)
  return grandTotal > 0 ? grandTotal.toFixed(elosDp()) : '';
}

// ═════════════════════════════════════════════════════════════
// 🪪 هوية الصفحة — من الـadapter مش هاردكود
// ═════════════════════════════════════════════════════════════
function applyPageIdentity() {
  const cfg = IP.cfg;
  document.title = `${cfg.pageTitle} | ELOS`;
  const set = (id, v) => { const el = document.getElementById(id); if (el) el.textContent = v; };
  set('pageTitle', cfg.pageTitle);
  set('pageSub', cfg.pageSub);
  const ico = document.getElementById('pageIcon');
  if (ico) ico.innerHTML = `<i data-lucide="${cfg.icon}"></i>`;

  document.querySelectorAll('[data-item-word]').forEach(el => { el.textContent = cfg.itemWord; });
  document.querySelectorAll('[data-item-word-plural]').forEach(el => { el.textContent = cfg.itemWordPlural; });
  const quickSearch = document.getElementById('quickItemSearch');
  if (quickSearch) quickSearch.placeholder = `اكتب اسم ${cfg.itemWord} للبحث أو انقر مرتين...`;
  const mainSearch = document.getElementById('searchAll');
  if (mainSearch) mainSearch.placeholder = `بحث برقم الفاتورة، اسم ${cfg.itemWord}، أو المورد...`;
  const extraLabel = document.getElementById('addItemExtraLabel');
  if (extraLabel) extraLabel.textContent = cfg.newItemExtraLabel;

  if (window.lucide?.createIcons) window.lucide.createIcons();
}

// ═════════════════════════════════════════════════════════════
// 📊 تحميل البيانات
// ═════════════════════════════════════════════════════════════
async function loadInitialData() {
  try {
    // الكتالوج
    const itemsRes = await fetch(IP.url('itemsList'));
    if (itemsRes.ok) {
      const data = await itemsRes.json();
      allItems = normalizeList(data);
    } else {
      Logger.error('[DATA] فشل تحميل الأصناف:', itemsRes.status);
    }

    await loadSuppliers();

    // الحركات → التوريد السريع بس (فلتر النوع من الـadapter)
    const movementsRes = await fetch(IP.url('movements'));
    if (movementsRes.ok) {
      const data = await movementsRes.json();
      const movements = Array.isArray(data) ? data : (data?.movements || []);
      allPurchases = movements.filter(m => IP.isQuickPurchase(m));
    }

    // الفواتير
    try {
      const invRes = await fetch(IP.url('invoicesQuery'));
      if (invRes.ok) {
        const data = await invRes.json();
        allInvoices = Array.isArray(data) ? data : [];
      }
    } catch (e) {
      allInvoices = [];
    }

    await loadReturns();
  } catch (error) {
    if (window.SalesErrorHandler) {
      window.SalesErrorHandler.showError(error, {
        NETWORK_ERROR: 'فشل الاتصال بالخادم. يرجى التحقق من الاتصال.',
        SERVER_ERROR: 'حدث خطأ في الخادم. يرجى المحاولة مرة أخرى.'
      });
    } else {
      Logger.error('[DATA] Error:', error);
    }
    showToast('فشل تحميل البيانات', 'error');
  }

  populateSupplierFilter();
  applyFilters();
  updateStats();
}

/** الردود بتيجي أحيانًا Array وأحيانًا مغلّفة — بنطبّعها في مكان واحد */
function normalizeList(data) {
  if (Array.isArray(data)) return data;
  if (data && Array.isArray(data.accessories)) return data.accessories;
  if (data && Array.isArray(data.parts)) return data.parts;
  if (data && Array.isArray(data.data)) return data.data;
  if (data && typeof data === 'object') return Object.values(data);
  return [];
}

async function loadReturns() {
  try {
    const res = await fetch(IP.url('purchaseReturns'));
    const result = await res.json();
    allReturns = result?.success ? (result.data || []) : (Array.isArray(result) ? result : []);
  } catch (err) {
    Logger.error('[RETURNS] load failed:', err);
    allReturns = [];
  }
  const countEl = document.getElementById('returnsCount');
  if (countEl) {
    countEl.textContent = allReturns.length;
    countEl.style.display = allReturns.length ? 'inline-flex' : 'none';
  }
  return allReturns;
}

// ═════════════════════════════════════════════════════════════
// 📊 شريط المؤشرات + «الرقم جه منين»
// ═════════════════════════════════════════════════════════════
/**
 * الشرايح من **السيرفر** (Phase 5) — `item-purchases-stats` بيجمع التوريد
 * السريع والفواتير بنفس دلالة باقي الشاشات، ومعاه التفكيك بالمورد.
 * ⚠️ نفس فلاتر الجدول (الفترة والمورد) بتتبعت معاه.
 */
async function updateStats() {
  const p = new URLSearchParams();
  p.set('type', IP.type);
  const from = document.getElementById('filterDateFrom')?.value;
  const to = document.getElementById('filterDateTo')?.value;
  if (from) p.set('from', from);
  if (to) p.set('to', to);
  const sup = document.getElementById('filterSupplier')?.value;
  if (sup) p.set('supplier_id', sup);

  try {
    const res = await fetch('elos-db://item-purchases-stats?' + p.toString());
    if (!res.ok) throw new Error(await res.text());
    kpiSnapshot = await res.json();
  } catch (e) {
    Logger.error('[KPI] فشل جلب التلخيص:', e);
    kpiSnapshot = null;
  }

  const k = kpiSnapshot || { count: 0, invoices_count: 0, cost: 0, month_cost: 0, returns_value: 0 };
  const set = (id, v) => { const el = document.getElementById(id); if (el) el.textContent = v; };
  set('totalPurchases', ipNum(k.count));
  set('totalInvoices', ipNum(k.invoices_count));
  set('totalCost', ipMoney(k.cost));
  set('monthCost', ipMoney(k.month_cost));
  set('returnsAmount', ipMoney(k.returns_value));

  const totalEl = document.getElementById('returnsTotal');
  if (totalEl) totalEl.textContent = ipMoney(k.returns_value);
}

window.closeKpiBreakdown = function () {
  document.getElementById('kpiBreakdownModal')?.classList.remove('active', 'show');
};

/** التفكيك **بالمورد** — السؤال الطبيعي في صفحة مشتريات */
window.showKpiBreakdown = function (kind) {
  if (!kpiSnapshot) return;
  const k = kpiSnapshot;
  const titleEl = document.getElementById('kpiBreakdownTitle');
  const bodyEl = document.getElementById('kpiBreakdownBody');
  if (!titleEl || !bodyEl) return;

  // التفكيك **بالمورد** — جاي من السيرفر (by_supplier) بنفس دلالة الشريحة
  const specs = {
    count:    { title: 'عدد التوريدات', col: 'توريدات', get: v => v.count,    fmt: ipNum,   sum: k.count },
    invoices: { title: 'عدد الفواتير',  col: 'فواتير',  get: v => v.invoices, fmt: ipNum,   sum: k.invoices_count },
    cost:     { title: 'إجمالي التكلفة', col: 'التكلفة', get: v => v.cost,    fmt: ipMoney, sum: k.cost },
    month:    { title: 'توريدات هذا الشهر', col: 'التكلفة', get: v => v.cost, fmt: ipMoney, sum: k.month_cost }
  };
  const spec = specs[kind];
  if (!spec) return;

  const list = (k.by_supplier || [])
    .map(v => ({ name: v.name, val: spec.get(v) }))
    .filter(r => r.val > 0)
    .sort((a, b) => b.val - a.val);

  titleEl.textContent = `${spec.title} — التفكيك بالمورد`;
  bodyEl.innerHTML = list.length ? `
    <table class="led-bd">
      <thead><tr><th>المورد</th><th>${spec.col}</th></tr></thead>
      <tbody>${list.map(r => `<tr><td>${escapeHtml(r.name)}</td><td>${spec.fmt(r.val)}</td></tr>`).join('')}</tbody>
      <tfoot><tr><td>الإجمالي</td><td>${spec.fmt(spec.sum)}</td></tr></tfoot>
    </table>
    <div class="led-bd-note">الأرقام دي بتتبع الفلاتر المطبّقة فوق (الفترة والمورد).</div>
  ` : '<div class="led-bd-note">مفيش بيانات في الفترة دي.</div>';

  document.getElementById('kpiBreakdownModal')?.classList.add('active');
};

// ═════════════════════════════════════════════════════════════
// 📋 التبويبات
// ═════════════════════════════════════════════════════════════
window.switchViewTab = function (tabName) {
  document.querySelectorAll('.led-tab').forEach(t => t.classList.toggle('is-active', t.dataset.tab === tabName));
  document.querySelectorAll('.tab-content').forEach(c => {
    const on = c.id === tabName + 'Tab';
    c.classList.toggle('is-active', on);
    c.style.display = on ? '' : 'none';
  });
  if (tabName === 'returns') renderReturnsTable();
  if (window.lucide?.createIcons) window.lucide.createIcons();
};

// ═════════════════════════════════════════════════════════════
// 🔍 الفلاتر — **خانة بحث واحدة** بدل أربعة
// ─────────────────────────────────────────────────────────────
// الصفحة القديمة كان فيها searchAll + searchInvoices + searchQuick +
// searchReturns، وكل واحدة بتفلتر جدول لوحدها — فالمستخدم اللي كتب في
// واحدة وبدّل تبويب كان بيلاقي نتايج مختلفة من غير سبب ظاهر.
// ═════════════════════════════════════════════════════════════
function applyFilters() {
  const dateFrom = document.getElementById('filterDateFrom')?.value || '';
  const dateTo = document.getElementById('filterDateTo')?.value || '';
  const supplierId = document.getElementById('filterSupplier')?.value || '';
  const searchTerm = (document.getElementById('searchAll')?.value || '').toLowerCase().trim();

  filters = { dateFrom, dateTo, supplierId, searchTerm };

  const inRange = (raw) => {
    const d = String(raw || '');
    if (dateFrom && d < dateFrom) return false;
    if (dateTo && d > dateTo + 'T23:59:59') return false;
    return true;
  };

  filteredData.invoices = allInvoices.filter(inv => {
    if (!inRange(inv.invoice_date || inv.created_at)) return false;
    if (supplierId && String(inv.supplier_id) !== String(supplierId)) return false;
    if (searchTerm) {
      const hay = `${inv.invoice_number || ''} ${supplierNameOf(inv.supplier_id)} ${inv.notes || ''}`.toLowerCase();
      if (!hay.includes(searchTerm)) return false;
    }
    return true;
  });

  filteredData.quick = allPurchases.filter(p => {
    if (!inRange(p.created_at)) return false;
    if (supplierId && String(p.supplier_id) !== String(supplierId)) return false;
    if (searchTerm) {
      const item = itemOfMovement(p);
      const hay = `${item?.name || ''} ${item?.category || ''} ${supplierNameOf(p.supplier_id)} ${p.notes || p.note || ''}`.toLowerCase();
      if (!hay.includes(searchTerm)) return false;
    }
    return true;
  });

  filteredData.returns = (allReturns || []).filter(r => {
    if (!inRange(r.created_at || r.returned_at)) return false;
    if (searchTerm) {
      const hay = `${IP.nameOf(r)} ${r.supplier_name || ''} ${r.return_reason || r.notes || ''}`.toLowerCase();
      if (!hay.includes(searchTerm)) return false;
    }
    return true;
  });

  currentPage = { all: 1, invoices: 1, quick: 1, returns: 1 };
  renderAll();
  updateStats();
}
window.applyFilters = applyFilters;

/** الصنف اللي الحركة دي بتخصه — من الكتالوج بمعرّف الحركة */
function itemOfMovement(m) {
  const id = IP.itemIdOf(m);
  return allItems.find(a => String(a.id) === String(id)) || null;
}

function clearFilters() {
  const set = (id, v) => { const el = document.getElementById(id); if (el) el.value = v; };
  set('searchAll', '');
  set('filterSupplier', '');
  set('fPeriod', 'all');
  onPeriodChange();
}
window.clearFilters = clearFilters;

/** اختيار الفترة — نفس مفردات صفحة مشتريات الأجهزة */
function onPeriodChange() {
  const v = document.getElementById('fPeriod')?.value || 'all';
  const from = document.getElementById('filterDateFrom');
  const to = document.getElementById('filterDateTo');
  const custom = v === 'custom';
  if (from) from.style.display = custom ? '' : 'none';
  if (to) to.style.display = custom ? '' : 'none';
  if (custom) { applyFilters(); return; }

  const now = new Date();
  const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  let start = '';
  if (v === 'today') start = iso(now);
  else if (v === 'week') { const d = new Date(now); d.setDate(d.getDate() - 7); start = iso(d); }
  else if (v === 'month') start = iso(new Date(now.getFullYear(), now.getMonth(), 1));
  else if (v === '30days') { const d = new Date(now); d.setDate(d.getDate() - 30); start = iso(d); }

  if (from) from.value = start;
  if (to) to.value = v === 'all' ? '' : iso(now);
  applyFilters();
}
window.onPeriodChange = onPeriodChange;

function initFilters() {
  const debounced = (() => {
    let t;
    return () => { clearTimeout(t); t = setTimeout(applyFilters, 250); };
  })();
  document.getElementById('searchAll')?.addEventListener('input', debounced);
  ['filterDateFrom', 'filterDateTo', 'filterSupplier'].forEach(id => {
    document.getElementById(id)?.addEventListener('change', applyFilters);
  });
  document.getElementById('fPeriod')?.addEventListener('change', onPeriodChange);
}

// ═════════════════════════════════════════════════════════════
// 📄 الترقيم — ظاهر دايمًا (مش بيستخبى لحد سكرول 40% زي القديم)
// ═════════════════════════════════════════════════════════════
function renderPager(containerId, tabName, totalItems) {
  const container = document.getElementById(containerId);
  if (!container) return;

  const totalPages = Math.max(1, Math.ceil(totalItems / ITEMS_PER_PAGE));
  const page = currentPage[tabName];

  if (totalItems <= ITEMS_PER_PAGE) { container.style.display = 'none'; container.innerHTML = ''; return; }
  container.style.display = '';

  const start = (page - 1) * ITEMS_PER_PAGE + 1;
  const end = Math.min(page * ITEMS_PER_PAGE, totalItems);

  container.innerHTML = `
    <span class="led-pager-info">${start}–${end} من ${totalItems}</span>
    <div class="led-pager-controls">
      <button class="btn btn-secondary btn-sm" ${page <= 1 ? 'disabled' : ''} onclick="goToPage('${tabName}', ${page - 1})" title="السابق">
        <i data-lucide="chevron-right"></i>
      </button>
      <span class="led-pager-info">${page} / ${totalPages}</span>
      <button class="btn btn-secondary btn-sm" ${page >= totalPages ? 'disabled' : ''} onclick="goToPage('${tabName}', ${page + 1})" title="التالي">
        <i data-lucide="chevron-left"></i>
      </button>
    </div>`;
  if (window.lucide?.createIcons) window.lucide.createIcons();
}

function goToPage(tabName, page) {
  const total = (filteredData[tabName] || []).length;
  const totalPages = Math.max(1, Math.ceil(total / ITEMS_PER_PAGE));
  if (page < 1 || page > totalPages) return;
  currentPage[tabName] = page;
  renderAll();
}
window.goToPage = goToPage;

const pageSlice = (data, tab) => data.slice((currentPage[tab] - 1) * ITEMS_PER_PAGE, currentPage[tab] * ITEMS_PER_PAGE);

// ═════════════════════════════════════════════════════════════
// 🎨 مساعدات الصف — على قالب المخازن
// ═════════════════════════════════════════════════════════════
function statusBadge(isReturned) {
  return isReturned
    ? '<span class="led-state led-state--returned"><i data-lucide="rotate-ccw"></i>مرتجع</span>'
    : '<span class="led-state led-state--done"><i data-lucide="check"></i>مكتمل</span>';
}

/**
 * إجراءات الصف: زرارين ظاهرين + قايمة ⋯ للباقي — بلابل نصية.
 * ⚠️ فخ 7: القايمة بتتنقل لـ<body> — التفاصيل في toggleRowMenu.
 */
function quickRowActions(p) {
  const id = Number(p.id);
  const isReturned = p.status === 'returned';
  const item = itemOfMovement(p);

  const menu = [];
  if (IP.itemIdOf(p)) {
    menu.push(`<button class="wh-menu-item" onclick="closeRowMenus(); openMovementItemLedger(${id})">
      <i data-lucide="history"></i><span>سجل الصنف</span></button>`);
  }
  if (item?.short_code || item?.barcode) {
    menu.push(`<button class="wh-menu-item" onclick="closeRowMenus(); printQuickPurchaseBarcode(${id})">
      <i data-lucide="tag"></i><span>طباعة باركود</span></button>`);
  }
  if (!isReturned) {
    menu.push(`<button class="wh-menu-item" onclick="closeRowMenus(); openReturnFor('quick', ${id})">
      <i data-lucide="rotate-ccw"></i><span>مرتجع التوريد</span></button>`);
    menu.push(`<button class="wh-menu-item" onclick="closeRowMenus(); deleteQuickPurchase(${id})">
      <i data-lucide="trash-2"></i><span>حذف التوريد</span></button>`);
  }

  return `<div class="wh-row-actions">
    <button class="wh-row-btn" onclick="showPurchaseDetails(${id})" title="تفاصيل" aria-label="تفاصيل"><i data-lucide="eye"></i></button>
    ${!isReturned ? `<button class="wh-row-btn" onclick="openReturnFor('quick', ${id})" title="مرتجع" aria-label="مرتجع"><i data-lucide="rotate-ccw"></i></button>` : ''}
    <div class="wh-menu">
      <button class="wh-row-btn" onclick="toggleRowMenu(event)" title="إجراءات أكتر" aria-label="إجراءات أكتر"><i data-lucide="more-horizontal"></i></button>
      <div class="wh-menu-list">${menu.join('')}</div>
    </div>
  </div>`;
}

function invoiceRowActions(inv) {
  const id = Number(inv.id);
  const isReturned = inv.status === 'returned' || inv.status === 'cancelled';
  const menu = [
    `<button class="wh-menu-item" onclick="closeRowMenus(); sendInvoiceWhatsApp(${id})">
      <i data-lucide="message-circle"></i><span>إرسال الفاتورة واتساب</span></button>`,
    `<button class="wh-menu-item" onclick="closeRowMenus(); printInvoiceBarcode(${id})">
      <i data-lucide="tag"></i><span>طباعة باركود</span></button>`,
    `<button class="wh-menu-item" onclick="closeRowMenus(); printPurchaseInvoiceA4(${id})">
      <i data-lucide="printer"></i><span>طباعة الفاتورة</span></button>`
  ];
  if (!isReturned) {
    menu.push(`<button class="wh-menu-item" onclick="closeRowMenus(); editInvoice(${id})">
      <i data-lucide="pencil"></i><span>تعديل الفاتورة</span></button>`);
    menu.push(`<button class="wh-menu-item" onclick="closeRowMenus(); openReturnFor('invoice', ${id})">
      <i data-lucide="rotate-ccw"></i><span>مرتجع الفاتورة</span></button>`);
    menu.push(`<button class="wh-menu-item" onclick="closeRowMenus(); deleteInvoice(${id})">
      <i data-lucide="trash-2"></i><span>حذف الفاتورة</span></button>`);
  }

  return `<div class="wh-row-actions">
    <button class="wh-row-btn" onclick="viewInvoice(${id})" title="تفاصيل الفاتورة" aria-label="تفاصيل"><i data-lucide="eye"></i></button>
    ${!isReturned ? `<button class="wh-row-btn" onclick="openReturnFor('invoice', ${id})" title="مرتجع" aria-label="مرتجع"><i data-lucide="rotate-ccw"></i></button>` : ''}
    <div class="wh-menu">
      <button class="wh-row-btn" onclick="toggleRowMenu(event)" title="إجراءات أكتر" aria-label="إجراءات أكتر"><i data-lucide="more-horizontal"></i></button>
      <div class="wh-menu-list">${menu.join('')}</div>
    </div>
  </div>`;
}

// ── قايمة الـ⋯ في الصف — بتتنقل لـ<body> عشان تعدّي فخ الـcontaining block
// (أي أب فيه backdrop-filter/transform بيكسر position:fixed جوّه).
let rowMenuHome = null;

window.closeRowMenus = function () {
  document.querySelectorAll('.wh-menu.is-open').forEach(w => w.classList.remove('is-open'));
  document.querySelectorAll('body > .wh-menu-list.wh-menu-floating').forEach(l => {
    l.classList.remove('wh-menu-floating');
    l.removeAttribute('style');
    if (rowMenuHome) rowMenuHome.appendChild(l);
  });
  rowMenuHome = null;
};

window.toggleRowMenu = function (event) {
  event.stopPropagation();
  const wrap = event.currentTarget.closest('.wh-menu');
  if (!wrap) return;
  const wasOpen = wrap.classList.contains('is-open');
  window.closeRowMenus();
  if (wasOpen) return;

  const list = wrap.querySelector('.wh-menu-list');
  if (!list) return;

  const r = event.currentTarget.getBoundingClientRect();
  wrap.classList.add('is-open');

  rowMenuHome = wrap;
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

document.addEventListener('click', () => window.closeRowMenus());
window.addEventListener('scroll', () => window.closeRowMenus(), true);

/** 📒 سجل الصنف — نفس المكوّن المشترك، جهة المشتريات */
window.openMovementItemLedger = function (movementId) {
  const p = allPurchases.find(x => Number(x.id) === Number(movementId));
  if (!p) { showToast('تعذّر العثور على التوريد', 'error'); return; }
  openItemLedgerFor(IP.itemIdOf(p), IP.nameOf(p) || itemOfMovement(p)?.name);
};

function openItemLedgerFor(itemId, label) {
  if (!itemId) { showToast('الصنف غير معروف', 'warning'); return; }
  if (typeof window.openItemLedger !== 'function') { showToast('مكوّن سجل الصنف غير محمّل', 'error'); return; }
  window.openItemLedger({
    kind: IP.cfg.ledgerKind,
    side: 'purchases',
    id: String(itemId),
    label: label || IP.cfg.itemWord,
    from: document.getElementById('filterDateFrom')?.value || '',
    to: document.getElementById('filterDateTo')?.value || ''
  });
}
window.openItemLedgerFor = openItemLedgerFor;

// ═════════════════════════════════════════════════════════════
// 📋 الجداول
// ═════════════════════════════════════════════════════════════
function renderAll() {
  renderAllTable();
  renderInvoicesTable();
  renderQuickTable();
  renderReturnsTable();

  const total = (filteredData.all || []).length;
  const resCount = document.getElementById('resCount');
  if (resCount) resCount.textContent = ipNum(total);
  const emptyEl = document.getElementById('empty');
  if (emptyEl) emptyEl.style.display = total === 0 ? '' : 'none';

  if (window.lucide?.createIcons) window.lucide.createIcons();
}

function renderAllTable() {
  const tbody = document.getElementById('allTableBody');
  if (!tbody) return;

  // دمج الفواتير والتوريدات السريعة في سجل واحد مرتّب بالتاريخ
  const merged = [
    ...(filteredData.invoices || []).map(inv => ({
      kind: 'invoice',
      id: inv.id,
      date: inv.invoice_date || inv.created_at,
      supplier_id: inv.supplier_id,
      title: inv.invoice_number || `INV-${inv.id}`,
      sub: `${inv.items_count || 0} صنف`,
      qty: null,
      unit: null,
      total: parseFloat(inv.total_amount) || 0,
      returned: inv.status === 'returned' || inv.status === 'cancelled',
      raw: inv
    })),
    ...(filteredData.quick || []).map(p => ({
      kind: 'quick',
      id: p.id,
      date: p.created_at,
      supplier_id: p.supplier_id,
      title: IP.nameOf(p) || itemOfMovement(p)?.name || 'غير معروف',
      sub: itemOfMovement(p)?.category || '—',
      qty: IP.qtyOf(p),
      unit: IP.costOf(p),
      total: IP.lineTotalOf(p),
      returned: p.status === 'returned',
      raw: p
    }))
  ].sort((a, b) => new Date(b.date) - new Date(a.date));

  filteredData.all = merged;

  tbody.innerHTML = pageSlice(merged, 'all').map(r => `
    <tr class="${r.returned ? 'led-row--returned' : ''}">
      <td>${ipDate(r.date, true)}</td>
      <td><span class="wh-badge ${r.kind === 'invoice' ? 'wh-badge--info' : 'wh-badge--ok'}">${r.kind === 'invoice' ? 'فاتورة' : 'سريع'}</span></td>
      <td><strong>${escapeHtml(r.title)}</strong><div class="led-sub">${escapeHtml(r.sub)}</div></td>
      <td class="num">${r.qty == null ? '—' : ipNum(r.qty)}</td>
      <td class="num">${r.unit == null ? '—' : ipMoney(r.unit)}</td>
      <td>${escapeHtml(supplierNameOf(r.supplier_id) || '—')}</td>
      <td class="num"><strong>${ipMoney(r.total)}</strong></td>
      <td>${statusBadge(r.returned)}</td>
      <td>${r.kind === 'invoice' ? invoiceRowActions(r.raw) : quickRowActions(r.raw)}</td>
    </tr>`).join('');

  renderPager('paginationAll', 'all', merged.length);
}

function renderInvoicesTable() {
  const tbody = document.getElementById('invoicesTableBody');
  if (!tbody) return;
  const data = filteredData.invoices || [];

  tbody.innerHTML = pageSlice(data, 'invoices').map(inv => {
    const returned = inv.status === 'returned' || inv.status === 'cancelled';
    return `<tr class="${returned ? 'led-row--returned' : ''}">
      <td><span class="led-ref led-ref--strong">${escapeHtml(inv.invoice_number || ('INV-' + inv.id))}</span></td>
      <td>${ipDate(inv.invoice_date || inv.created_at)}</td>
      <td>${escapeHtml(supplierNameOf(inv.supplier_id) || '—')}</td>
      <td class="num">${ipNum(inv.items_count || 0)}</td>
      <td class="num"><strong>${ipMoney(inv.total_amount)}</strong></td>
      <td>${statusBadge(returned)}</td>
      <td>${invoiceRowActions(inv)}</td>
    </tr>`;
  }).join('');

  renderPager('paginationInvoices', 'invoices', data.length);
}

function renderQuickTable() {
  const tbody = document.getElementById('quickTableBody');
  if (!tbody) return;
  const data = filteredData.quick || [];

  tbody.innerHTML = pageSlice(data, 'quick').map(p => {
    const item = itemOfMovement(p);
    const returned = p.status === 'returned';
    return `<tr class="${returned ? 'led-row--returned' : ''}">
      <td>${ipDate(p.created_at, true)}</td>
      <td><strong>${escapeHtml(IP.nameOf(p) || item?.name || 'غير معروف')}</strong></td>
      <td>${escapeHtml(item?.category || '—')}</td>
      <td class="num">${ipNum(IP.qtyOf(p))}</td>
      <td class="num">${ipMoney(IP.costOf(p))}</td>
      <td>${escapeHtml(supplierNameOf(p.supplier_id) || '—')}</td>
      <td class="num"><strong>${ipMoney(IP.lineTotalOf(p))}</strong></td>
      <td>${statusBadge(returned)}</td>
      <td>${quickRowActions(p)}</td>
    </tr>`;
  }).join('');

  renderPager('paginationQuick', 'quick', data.length);
}

function renderReturnsTable() {
  const tbody = document.getElementById('returnsTableBody');
  if (!tbody) return;
  const data = filteredData.returns || [];

  tbody.innerHTML = pageSlice(data, 'returns').map(r => {
    const amount = parseFloat(r.refund_amount) || parseFloat(r.total_price) || 0;
    const reason = r.return_reason || r.notes || '—';
    return `<tr>
      <td>${ipDate(r.created_at || r.returned_at)}</td>
      <td><strong>${escapeHtml(IP.nameOf(r) || '—')}</strong></td>
      <td>${escapeHtml(r.supplier_name || '—')}</td>
      <td class="num">${ipNum(IP.returnRowQty(r))}</td>
      <td class="num"><strong>${ipMoney(amount)}</strong></td>
      <td title="${escapeHtml(reason)}">${escapeHtml(String(reason).slice(0, 60))}</td>
      <td><span class="wh-badge">${escapeHtml(r.settlement_type || 'خصم من الرصيد')}</span></td>
    </tr>`;
  }).join('');

  renderPager('paginationReturns', 'returns', data.length);
}

// ═════════════════════════════════════════════════════════════
// ⚡ مودال التوريد السريع
// ═════════════════════════════════════════════════════════════
// ═══════════════════════════════════════════════════════════════
// 🧠 ذاكرة خانات التوريد
// ───────────────────────────────────────────────────────────────
// المفاتيح متفرّعة على نوع الصفحة (إكسسوار / قطع غيار) — مخزن
// الإكسسوارات مايرجعش في صفحة قطع الغيار والعكس.
//
// ⚠️ الفلوس (تكلفة/بيع/جملة/رسوم/مدفوع) واختيار المورد وطريقة الدفع
//    **برّه** الذاكرة عن قصد: رقم أو مورد بيرجع لوحده في فاتورة جديدة
//    بيعدّي من غير ما حد ياخد باله ويطلع قيد غلط.
// ═══════════════════════════════════════════════════════════════
function fmKey(name) {
  var t = (IP && IP.cfg && IP.cfg.storageType) || 'items';
  return 'purchase.' + t + '.' + name;
}

// المخزن هنا مالوش افتراضي من الإعدادات (مش زي مخزن الأجهزة)، فبيتساب
// على «-- اختر المخزن --» كل مرة رغم إنه بيبقى نفسه دايمًا
function fmStickyWarehouse(selectId) {
  var FM = window.ElosFieldMemory;
  if (FM) FM.sticky(document.getElementById(selectId), fmKey('warehouse'));
}

// خانات مودال «صنف جديد» — تصنيفات مش فلوس
function fmApplyNewItemMemory() {
  var FM = window.ElosFieldMemory;
  if (!FM) return;
  var el = function (id) { return document.getElementById(id); };

  // الفئة ليها datalist من السيرفر أصلاً — بنرجّع آخر قيمة بس من غير ما
  // نلمس قايمة الاقتراحات بتاعتها
  FM.sticky(el('addItemCategory'), fmKey('item.category'));
  FM.sticky(el('addItemMin'), fmKey('item.minStock'));
  FM.suggest(el('addItemExtra'), fmKey('item.extra'));   // البراند/اللون
}

// ═══════════════════════════════════════════════════════════════
// 🏷️ تسعير تلقائي بنسبة ربح (js/auto-price.js)
// ───────────────────────────────────────────────────────────────
// التوريد بيبقى لصنف **موجود**: الاقتراح بيظهر بس لو سعر بيع الصنف في
// الكتالوج صفر — صنف ليه سعر مابنحطّلوش «سعر بيع جديد» من عندنا أبداً.
// الصنف الجديد (مودال «إضافة صنف») بياخد الاقتراح عادي.
// ═══════════════════════════════════════════════════════════════
function ipAutoKindFor(item) {
  if (!item) return null;
  return (Number(IP.sellPriceOf(item)) || 0) > 0 ? null : IP.cfg.key;
}
function ipBindAutoPrice(costId, priceId, kind, opts) {
  if (!window.ElosAutoPrice || !window.ElosAutoPrice.bind) return;
  const cost = document.getElementById(costId), price = document.getElementById(priceId);
  if (!cost || !price) return;
  window.ElosAutoPrice.bind(cost, price, kind, opts);
  window.ElosAutoPrice.clear(price);
}

// 📍 مكان الصنف في المحل (اختياري) — الاقتراحات حسب النوع والمخزن المختار
function ipBindLocation(prefix, whSelectId) {
  const whSel = document.getElementById(whSelectId || (prefix + 'WarehouseId'));
  const refill = () => window.ElosItemLocation?.fill(prefix + 'LocationList', IP.cfg.key, whSel?.value || undefined);
  refill();
  if (whSel && !whSel.dataset.locBound) {
    whSel.dataset.locBound = '1';
    whSel.addEventListener('change', refill);
  }
}

function openQuickPurchaseModal() {
  const modal = document.getElementById('quickPurchaseModal');
  if (!modal) return;

  selectedQuickItem = null;
  highlightedIndex = -1;

  document.getElementById('quickPurchaseForm')?.reset();
  ipBindAutoPrice('quickUnitPrice', 'quickNewSellPrice', () => ipAutoKindFor(selectedQuickItem));
  const setVal = (id, v) => { const el = document.getElementById(id); if (el) el.value = v; };
  setVal('quickItemSearch', '');
  setVal('quickItemId', '');
  setVal('quickTotalDisplay', '0.00');
  document.getElementById('quickItemSelect')?.classList.remove('has-value');
  document.getElementById('quickItemInfo')?.classList.remove('show');
  document.getElementById('quickSummaryBox')?.classList.remove('show');
  document.getElementById('quickPriceWarning')?.classList.remove('show');

  const hide = (id) => { const el = document.getElementById(id); if (el) el.style.display = 'none'; };
  hide('quickWeightedAvgRow');
  hide('quickWeightedAvgPreview');
  hide('quickRemainingRow');
  hide('quickSupplierBalanceRow');
  hide('quickNewSupplierRow');
  hide('quickFeesOptionsRow');

  const paidInput = document.getElementById('quickPaidAmount');
  if (paidInput) { paidInput.value = ''; paidInput.dataset.userModified = ''; }
  setVal('quickPaymentMethod', 'cash');

  loadPaymentWallets().then(() => updatePaymentWalletsList('quick'));

  // المخزن: **مخزن الصفحة** — ممنوع قراءة currentWarehouseId العالمي
  // (باج «المخزن الشارد» اللي اتصلح في Phase 0).
  if (window.WarehouseHandler) {
    window.WarehouseHandler.populateWarehouseSelect('quickWarehouseId', IP.cfg.storageType, null, 'optional');
    fmStickyWarehouse('quickWarehouseId');   // 🧠 بعد ما القايمة تتملى
  }
  ipBindLocation('quick');

  initQuickItemSearch();
  populateSupplierSelects();

  modal.classList.remove('active');
  void modal.offsetHeight;
  modal.classList.add('active');
  document.body.style.overflow = 'hidden';
  modal.scrollTop = 0;
  const body = modal.querySelector('.modal-body');
  if (body) body.scrollTop = 0;

  setTimeout(() => document.getElementById('quickItemSearch')?.focus(), 100);
}
window.openQuickPurchaseModal = openQuickPurchaseModal;

function closeQuickPurchaseModal() {
  const modal = document.getElementById('quickPurchaseModal');
  if (!modal) return;
  modal.classList.remove('active');
  document.body.style.overflow = '';
  modal.style.pointerEvents = 'none';
  setTimeout(() => { modal.style.pointerEvents = ''; }, 350);
}
window.closeQuickPurchaseModal = closeQuickPurchaseModal;

// ═════════════════════════════════════════════════════════════
// 🔍 بحث الكتالوج الذكي
// ═════════════════════════════════════════════════════════════
let quickSearchTimeout = null;
let highlightedIndex = -1;
let quickSearchBound = false;

function initQuickItemSearch() {
  const input = document.getElementById('quickItemSearch');
  const dropdown = document.getElementById('quickItemDropdown');
  const container = document.getElementById('quickItemSelect');
  if (!input || !dropdown || quickSearchBound) return;
  quickSearchBound = true;   // المستمعين مرة واحدة — كانوا بيتراكموا مع كل فتحة

  input.addEventListener('dblclick', () => {
    renderItemDropdown(input.value);
    dropdown.classList.add('show');
  });

  input.addEventListener('input', (e) => {
    clearTimeout(quickSearchTimeout);
    quickSearchTimeout = setTimeout(() => {
      renderItemDropdown(e.target.value);
      dropdown.classList.add('show');
      highlightedIndex = -1;
    }, 150);
  });

  input.addEventListener('keydown', (e) => {
    const items = dropdown.querySelectorAll('.searchable-dropdown-item');
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (!dropdown.classList.contains('show')) {
        renderItemDropdown(input.value);
        dropdown.classList.add('show');
      }
      highlightedIndex = Math.min(highlightedIndex + 1, items.length - 1);
      updateHighlight(items);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      highlightedIndex = Math.max(highlightedIndex - 1, 0);
      updateHighlight(items);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (highlightedIndex >= 0 && items[highlightedIndex]) {
        const id = items[highlightedIndex].dataset.id;
        if (id) selectQuickItem(id);
        else if (items[highlightedIndex].classList.contains('add-new-item')) items[highlightedIndex].click();
      } else if (dropdown.classList.contains('show')) {
        dropdown.querySelector('.add-new-item')?.click();
      }
    } else if (e.key === 'Escape') {
      dropdown.classList.remove('show');
      input.blur();
    }
  });

  document.addEventListener('click', (e) => {
    if (container && !container.contains(e.target)) dropdown.classList.remove('show');
  });
}

function updateHighlight(items) {
  items.forEach((item, i) => item.classList.toggle('highlighted', i === highlightedIndex));
  items[highlightedIndex]?.scrollIntoView({ block: 'nearest' });
}

function highlightMatch(text, term) {
  const safe = escapeHtml(text || '');
  if (!term) return safe;
  const regex = new RegExp('(' + escapeHtml(term).replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + ')', 'gi');
  return safe.replace(regex, '<mark class="ip-mark">$1</mark>');
}

/** ماركب صفوف الـdropdown — مشترك بين التوريد السريع وسطور الفاتورة */
function dropdownItemsHtml(list, term, onclickFor, limit) {
  return list.slice(0, limit).map(a => {
    // ⚠️ الكمية من **الكتالوج** — stockOf مش qtyOf (ده صنف مش حركة)
    const stock = IP.stockOf(a);
    const stockClass = stock === 0 ? 'out' : stock < 10 ? 'low' : '';
    const selectedClass = selectedQuickItem && selectedQuickItem.id === a.id ? 'selected' : '';
    return `<div class="searchable-dropdown-item ${selectedClass}" data-id="${a.id}" onclick="${onclickFor(a.id)}">
      <div>
        <div class="searchable-item-name">${highlightMatch(a.name, term)}</div>
        <div class="searchable-item-details">${escapeHtml(a.category || '-')}</div>
      </div>
      <span class="searchable-item-stock ${stockClass}">${ipNum(stock)}</span>
    </div>`;
  }).join('');
}

function addNewItemHtml(searchTerm, onclick) {
  const safeTerm = escapeHtml(String(searchTerm || '').trim());
  const dataTermAttr = String(searchTerm || '').trim().replace(/"/g, '&quot;');
  return `
    <div class="searchable-dropdown-empty ip-dd-sep"><span>لا يوجد صنف بهذا الاسم</span></div>
    <div class="searchable-dropdown-item add-new-item ip-add-new" data-term="${dataTermAttr}" onclick="${onclick}">
      <div class="ip-add-new-body">
        <i data-lucide="plus-circle"></i>
        <div>
          <div class="ip-add-new-title">إضافة «${safeTerm}» وتوريده</div>
          <div class="ip-add-new-sub">بكل التفاصيل: فئة، أسعار، باركود</div>
        </div>
      </div>
    </div>`;
}

function renderItemDropdown(searchTerm) {
  const dropdown = document.getElementById('quickItemDropdown');
  if (!dropdown) return;

  const term = String(searchTerm || '').trim().toLowerCase();
  let filtered = allItems.filter(a => a.is_active !== 0);
  if (term) filtered = filtered.filter(a => IP.matchesSearch(a, term));
  filtered.sort((a, b) => String(a.name || '').localeCompare(String(b.name || ''), 'ar'));

  if (filtered.length === 0) {
    dropdown.innerHTML = term
      ? addNewItemHtml(searchTerm, "openAddItemFromPurchaseModal('quick', null, this.dataset.term)")
      : '<div class="searchable-dropdown-empty">اكتب اسم الصنف للبحث أو الإضافة</div>';
    if (window.lucide?.createIcons) window.lucide.createIcons();
    return;
  }

  dropdown.innerHTML = dropdownItemsHtml(filtered, term, (id) => `selectQuickItem(${id})`, 50)
    + (filtered.length > 50 ? `<div class="searchable-dropdown-empty">... و ${filtered.length - 50} آخرين</div>` : '');
}

function selectQuickItem(id) {
  const item = allItems.find(a => String(a.id) === String(id));
  if (!item) return;
  selectedQuickItem = item;

  const input = document.getElementById('quickItemSearch');
  const hidden = document.getElementById('quickItemId');
  const container = document.getElementById('quickItemSelect');
  const dropdown = document.getElementById('quickItemDropdown');

  if (input) input.value = item.name || '';
  if (hidden) hidden.value = id;
  if (container) container.classList.add('has-value');
  if (dropdown) dropdown.classList.remove('show');

  // 📍 مكانه الحالي يظهر عشان يشوفه ويغيّره لو عاوز
  const locEl = document.getElementById('quickLocation');
  if (locEl) locEl.value = item.location || '';

  onQuickItemChange();
}
window.selectQuickItem = selectQuickItem;

function clearQuickItem() {
  selectedQuickItem = null;
  const setVal = (id, v) => { const el = document.getElementById(id); if (el) el.value = v; };
  setVal('quickItemSearch', '');
  setVal('quickItemId', '');
  setVal('quickLocation', '');
  setVal('quickUnitPrice', '');
  setVal('quickNewSellPrice', '');
  if (window.ElosAutoPrice) window.ElosAutoPrice.clear(document.getElementById('quickNewSellPrice'));
  setVal('quickTotalDisplay', '0.00');
  document.getElementById('quickItemSelect')?.classList.remove('has-value');
  document.getElementById('quickItemInfo')?.classList.remove('show');
  document.getElementById('quickSummaryBox')?.classList.remove('show');
  document.getElementById('quickPriceWarning')?.classList.remove('show');
}
window.clearQuickItem = clearQuickItem;

function onQuickItemChange() {
  const infoBox = document.getElementById('quickItemInfo');
  if (!selectedQuickItem || !infoBox) {
    infoBox?.classList.remove('show');
    updateQuickSummary();
    return;
  }

  // كل القراءات دي من **الكتالوج** — helpers الصنف مش helpers الحركة
  const stock = IP.stockOf(selectedQuickItem);
  const cost = IP.itemCostOf(selectedQuickItem);
  const sell = IP.sellPriceOf(selectedQuickItem);

  const set = (id, v) => { const el = document.getElementById(id); if (el) el.textContent = v; };
  set('quickCurrentStock', `${ipNum(stock)} قطعة`);
  set('quickLastPrice', cost ? ipMoneyCur(cost) : '-');
  set('quickSalePrice', sell ? ipMoneyCur(sell) : '-');
  set('quickCategory', selectedQuickItem.category || '-');

  const extra = IP.infoExtraOf(selectedQuickItem);
  set('quickExtra1Label', extra[0] ? extra[0].label : '');
  set('quickExtra1', extra[0] ? extra[0].value : '-');
  set('quickExtra2Label', extra[1] ? extra[1].label : '');
  set('quickExtra2', extra[1] ? extra[1].value : '-');

  infoBox.classList.add('show');

  const priceInput = document.getElementById('quickUnitPrice');
  if (priceInput && cost && (!priceInput.value || priceInput.value === '0')) {
    priceInput.value = cost;
    calculateQuickTotal();
  }

  const sellInput = document.getElementById('quickNewSellPrice');
  if (sellInput && sell && (!sellInput.value || sellInput.value === '0')) sellInput.value = sell;

  const wholesaleInput = document.getElementById('quickNewWholesalePrice');
  const wholesale = Number(selectedQuickItem.wholesale_price) || 0;
  if (wholesaleInput && wholesale && (!wholesaleInput.value || wholesaleInput.value === '0')) wholesaleInput.value = wholesale;

  showWeightedAvgOption();
  updateQuickSummary();
}

// ═══════════════════════════════════════════════════════════════
// 📊 متوسط التكلفة المرجح
// ═══════════════════════════════════════════════════════════════
function updateWeightedAvgPreview() {
  const checkbox = document.getElementById('quickUseWeightedAvg');
  const preview = document.getElementById('quickWeightedAvgPreview');
  const textEl = document.getElementById('quickWeightedAvgText');
  if (!checkbox || !preview || !textEl) return;

  if (!checkbox.checked || !selectedQuickItem) { preview.style.display = 'none'; return; }

  const currentQty = IP.stockOf(selectedQuickItem);
  const currentPrice = IP.itemCostOf(selectedQuickItem);
  const newQty = parseInt(document.getElementById('quickQuantity')?.value) || 0;
  const newPrice = parseFloat(document.getElementById('quickUnitPrice')?.value) || 0;

  if (newQty <= 0 || newPrice <= 0) { preview.style.display = 'none'; return; }

  const totalQty = currentQty + newQty;
  const weightedAvg = totalQty > 0 ? ((currentQty * currentPrice) + (newQty * newPrice)) / totalQty : newPrice;

  preview.style.display = 'block';
  textEl.textContent = `القديم ${ipMoney(currentPrice)} × ${ipNum(currentQty)} + الجديد ${ipMoney(newPrice)} × ${ipNum(newQty)} ← متوسط التكلفة ${ipMoney(weightedAvg)}`;
}
window.updateWeightedAvgPreview = updateWeightedAvgPreview;

function showWeightedAvgOption() {
  const row = document.getElementById('quickWeightedAvgRow');
  if (!row) return;
  const eligible = selectedQuickItem && IP.stockOf(selectedQuickItem) > 0 && IP.itemCostOf(selectedQuickItem) > 0;
  row.style.display = eligible ? 'block' : 'none';
}

function calculateQuickTotal() {
  const quantity = parseFloat(document.getElementById('quickQuantity')?.value || 0);
  const unitPrice = parseFloat(document.getElementById('quickUnitPrice')?.value || 0);
  const newSellPrice = parseFloat(document.getElementById('quickNewSellPrice')?.value || 0);
  const total = quantity * unitPrice;

  const totalEl = document.getElementById('quickTotalDisplay');
  if (totalEl) totalEl.value = ipMoney(total);

  const additionalFees = parseFloat(document.getElementById('quickAdditionalFees')?.value) || 0;
  const feesOptionsRow = document.getElementById('quickFeesOptionsRow');
  const grandTotalEl = document.getElementById('quickGrandTotal');
  const feePerUnitEl = document.getElementById('quickFeePerUnit');

  if (additionalFees > 0) {
    if (feesOptionsRow) feesOptionsRow.style.display = 'block';
    if (grandTotalEl) grandTotalEl.textContent = ipMoney(total + additionalFees);
    const feesMode = document.querySelector('input[name="quickFeesMode"]:checked')?.value || 'total';
    if (feesMode === 'distribute' && quantity > 0 && feePerUnitEl) {
      feePerUnitEl.style.display = 'inline';
      feePerUnitEl.textContent = `(+${ipMoney(additionalFees / quantity)} للقطعة)`;
    } else if (feePerUnitEl) {
      feePerUnitEl.style.display = 'none';
    }
  } else if (feesOptionsRow) {
    feesOptionsRow.style.display = 'none';
  }

  const paidInput = document.getElementById('quickPaidAmount');
  if (paidInput && !paidInput.dataset.userModified) {
    paidInput.value = defaultPaidValue('quickSupplierId', total + additionalFees);
  }

  calculateQuickPayment();
  showWeightedAvgOption();
  updateWeightedAvgPreview();

  if (selectedQuickItem) {
    const currentStock = IP.stockOf(selectedQuickItem);
    const set = (id, v) => { const el = document.getElementById(id); if (el) el.textContent = v; };
    set('quickCurrentStock', `${ipNum(currentStock)} ← ${ipNum(currentStock + (quantity || 0))} قطعة`);
    const itemCost = IP.itemCostOf(selectedQuickItem);
    set('quickLastPrice', unitPrice > 0 ? ipMoneyCur(unitPrice) : (itemCost ? ipMoneyCur(itemCost) : '-'));
    const itemSell = IP.sellPriceOf(selectedQuickItem);
    set('quickSalePrice', newSellPrice > 0 ? ipMoneyCur(newSellPrice) : (itemSell ? ipMoneyCur(itemSell) : '-'));
  }

  // تحذير فرق السعر عن آخر تكلفة
  const warningBox = document.getElementById('quickPriceWarning');
  const warningText = document.getElementById('quickPriceWarningText');
  const lastPrice = selectedQuickItem ? IP.itemCostOf(selectedQuickItem) : 0;
  if (warningBox && warningText && lastPrice > 0 && unitPrice > 0) {
    const diff = ((unitPrice - lastPrice) / lastPrice) * 100;
    if (Math.abs(diff) > 20) {
      warningText.textContent = `السعر ${diff > 0 ? 'أعلى' : 'أقل'} من آخر سعر بنسبة ${Math.abs(diff).toFixed(0)}%`;
      warningBox.classList.add('show');
    } else {
      warningBox.classList.remove('show');
    }
  } else if (warningBox) {
    warningBox.classList.remove('show');
  }

  updateQuickSummary();
}
window.calculateQuickTotal = calculateQuickTotal;

function calculateQuickPayment() {
  const quantity = parseFloat(document.getElementById('quickQuantity')?.value || 0);
  const unitPrice = parseFloat(document.getElementById('quickUnitPrice')?.value || 0);
  const fees = parseFloat(document.getElementById('quickAdditionalFees')?.value) || 0;
  const total = quantity * unitPrice + fees;
  const paid = parseFloat(document.getElementById('quickPaidAmount')?.value || 0);
  const remaining = total - paid;

  const remainingRow = document.getElementById('quickRemainingRow');
  const remainingInput = document.getElementById('quickRemainingAmount');
  if (remainingRow && remainingInput) {
    if (remaining > 0 && total > 0) {
      remainingRow.style.display = 'block';
      remainingInput.value = ipMoneyCur(remaining);
    } else {
      remainingRow.style.display = 'none';
    }
  }

  const paidInput = document.getElementById('quickPaidAmount');
  if (paidInput && document.activeElement === paidInput) paidInput.dataset.userModified = 'true';
}
window.calculateQuickPayment = calculateQuickPayment;

function onQuickSupplierChange() {
  const supplierId = document.getElementById('quickSupplierId')?.value;
  const balanceRow = document.getElementById('quickSupplierBalanceRow');
  const balanceInput = document.getElementById('quickSupplierBalance');
  const newRow = document.getElementById('quickNewSupplierRow');

  if (newRow) newRow.style.display = supplierId === '__new__' ? 'block' : 'none';
  if (supplierId === '__new__') {
    if (balanceRow) balanceRow.style.display = 'none';
    setTimeout(() => document.getElementById('quickNewSupplierName')?.focus(), 50);
    calculateQuickTotal();
    return;
  }

  if (supplierId && balanceRow && balanceInput) {
    const balance = supplierBalanceOf(supplierId);
    balanceInput.value = ipMoneyCur(balance);
    balanceInput.style.color = balance > 0 ? 'var(--danger)' : balance < 0 ? 'var(--success)' : 'var(--text-primary)';
    balanceRow.style.display = 'block';
  } else if (balanceRow) {
    balanceRow.style.display = 'none';
  }

  // المدفوع الافتراضي بيتغيّر بوجود مورد (آجل) أو غيابه (كاش)
  calculateQuickTotal();
}
window.onQuickSupplierChange = onQuickSupplierChange;

function updateQuickSummary() {
  const summaryBox = document.getElementById('quickSummaryBox');
  if (!selectedQuickItem) { summaryBox?.classList.remove('show'); return; }

  const quantity = parseFloat(document.getElementById('quickQuantity')?.value || 0);
  const unitPrice = parseFloat(document.getElementById('quickUnitPrice')?.value || 0);

  const set = (id, v) => { const el = document.getElementById(id); if (el) el.textContent = v; };
  set('summaryName', selectedQuickItem.name || '-');
  set('summaryCategory', selectedQuickItem.category || '-');
  set('summaryQuantity', ipNum(quantity));
  set('summaryNewStock', ipNum(IP.stockOf(selectedQuickItem) + quantity));
  set('summaryTotal', ipMoneyCur(quantity * unitPrice));

  summaryBox?.classList.add('show');
}

async function handleQuickPurchase(e) {
  e.preventDefault();

  // 🛡️ منع الإرسال المزدوج
  if (window.__quickSubmitting) return;
  window.__quickSubmitting = true;
  const submitBtn = document.querySelector('button[type="submit"][form="quickPurchaseForm"]');
  if (submitBtn) submitBtn.disabled = true;

  try {
    if (!selectedQuickItem) throw new Error(`يجب اختيار ${IP.cfg.itemWord}`);

    const quantity = parseInt(document.getElementById('quickQuantity').value);
    const unitPrice = parseFloat(document.getElementById('quickUnitPrice').value);
    const newSellPrice = parseFloat(document.getElementById('quickNewSellPrice')?.value) || 0;
    const newWholesalePrice = parseFloat(document.getElementById('quickNewWholesalePrice')?.value) || 0;
    const supplierId = await resolveSupplierSelection('quickSupplierId', 'quickNewSupplierName', 'quickNewSupplierPhone');
    const paidAmount = parseFloat(document.getElementById('quickPaidAmount').value) || 0;
    const paymentMethod = document.getElementById('quickPaymentMethod').value;
    const notes = document.getElementById('quickNotes')?.value || '';
    const warehouseId = document.getElementById('quickWarehouseId')?.value || null;

    const walletSelect = document.getElementById('quickWalletSelect');
    const walletId = (walletSelect && walletSelect.value && (paymentMethod === 'mobile_wallet' || paymentMethod === 'bank'))
      ? parseInt(walletSelect.value) : null;

    if (!(quantity > 0)) throw new Error('الكمية يجب أن تكون أكبر من صفر');
    if (!(unitPrice > 0)) throw new Error('السعر يجب أن يكون أكبر من صفر');
    // الآجل دين على مورد بالتعريف — السيرفر بيرفضها برضه، بس هنا أسرع
    if (paymentMethod === 'deferred' && !supplierId) {
      throw new Error('التوريد الآجل لازم يتسجل على مورد — اختر المورد الأول، أو غيّر طريقة الدفع.');
    }

    const totalPrice = quantity * unitPrice;
    // ⚠️ المخزون قبل/بعد من **الكتالوج** — stockOf مش qtyOf
    const quantityBefore = IP.stockOf(selectedQuickItem);
    const quantityAfter = quantityBefore + quantity;
    const itemCost = IP.itemCostOf(selectedQuickItem);

    const useWeightedAvg = document.getElementById('quickUseWeightedAvg')?.checked || false;
    let effectivePrice = unitPrice;
    if (useWeightedAvg && quantityBefore > 0 && itemCost > 0) {
      effectivePrice = ((quantityBefore * itemCost) + (quantity * unitPrice)) / quantityAfter;
      effectivePrice = elosRound(effectivePrice);
    }

    const additionalFees = parseFloat(document.getElementById('quickAdditionalFees')?.value) || 0;
    const feesMode = document.querySelector('input[name="quickFeesMode"]:checked')?.value || 'total';
    if (additionalFees > 0 && feesMode === 'distribute' && quantity > 0) {
      effectivePrice += elosRound((additionalFees / quantity));
    }
    const grandTotal = totalPrice + additionalFees;

    const response = await fetch(IP.url('movements'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(IP.cfg.supplyBody({
        itemId: selectedQuickItem.id,
        qty: quantity,
        before: quantityBefore,
        after: quantityAfter,
        unitCost: unitPrice,
        sell: newSellPrice || null,
        grandTotal: grandTotal,
        paid: paidAmount,
        method: paymentMethod,
        walletId: walletId,
        warehouseId: warehouseId ? Number(warehouseId) : null,
        location: document.getElementById('quickLocation')?.value?.trim() || '',
        supplierId: supplierId || null,
        notes: additionalFees > 0 ? `توريد سريع (رسوم إضافية: ${ipMoney(additionalFees)})` : (notes || 'توريد سريع'),
        weightedAvg: useWeightedAvg,
        fees: additionalFees,
        distributeFees: feesMode === 'distribute'
      }))
    });

    if (!response.ok) throw new Error(await readError(response, 'فشل التوريد'));
    const result = await response.json();

    // تحديث تكلفة الصنف وأسعار البيع
    await fetch(IP.url('itemById', selectedQuickItem.id), {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(IP.itemUpdateBody({ cost: effectivePrice, sell: newSellPrice, wholesale: newWholesalePrice }))
    });

    // ⚠️ الإشعار هنا مش بعد سؤال الباركود اللي بيستنى المستخدم — نقطة البيع
    //    ماتستناش قرار طباعة عشان تعرف إن المخزون اتغيّر.
    syncAfterWrite(syncTag('purchase'));

    if (result.balanceWarning) showToast(`⚠️ ${result.balanceWarning}`, 'error');
    if (result.supplierDebt > 0) {
      showToast(`💳 تم تسجيل ${ipMoneyCur(result.supplierDebt)} دين لـ "${supplierNameOf(supplierId) || 'المورد'}"`, 'info');
    }

    let msg = `✅ تم توريد ${ipNum(quantity)} قطعة من "${selectedQuickItem.name}" • المخزون الجديد: ${ipNum(quantityAfter)}`;
    if (useWeightedAvg && effectivePrice !== unitPrice) msg += `\n📊 متوسط التكلفة المرجح: ${ipMoneyCur(effectivePrice)}`;
    showToast(msg);
    closeQuickPurchaseModal();

    {
      const item = selectedQuickItem;
      const code = barcodeOf(item);
      const invOpts = quickSupplyInvoiceOpts({
        name: item.name,
        details: [item.brand, item.category].filter(Boolean).join(' • '),
        qty: quantity, unitCost: unitPrice, fees: additionalFees, total: grandTotal, paid: paidAmount,
        method: paymentMethod, partyName: supplierNameOf(supplierId) || ''
      });
      const waSupplier = supplierWithPhone(supplierId);
      await openPostPurchaseActions({
        partyName: supplierNameOf(supplierId) || '', count: 1, total: grandTotal,
        printInvoice: () => printQuickSupplyInvoice(invOpts),
        // التوريد السريع مالوش رقم فاتورة على المطبوع → من غير ref (مفيش منع تكرار؛ الزرار بيتقفل وقت الإرسال)
        sendWhatsApp: waSupplier ? () => sendPurchaseInvoiceWA(invOpts, waSupplier.phone, null) : null,
        waHint: waSupplier ? `${waSupplier.name || ''} • ${waSupplier.phone}` : '',
        printBarcode: code ? () => printItemBarcode(item, quantity, newSellPrice) : null,
        barcodeHint: code ? `${item.name} • ${ipNum(quantity)} نسخة • كود: ${code}` : ''
      });
    }
    await loadInitialData();
  } catch (error) {
    Logger.error('[QUICK] Error:', error);
    showToast(error.message, 'error');
  } finally {
    window.__quickSubmitting = false;
    if (submitBtn) submitBtn.disabled = false;
  }
}
window.handleQuickPurchase = handleQuickPurchase;

/** قراءة رسالة الخطأ من الرد سواء JSON أو نص خام */
async function readError(response, fallback) {
  try {
    const text = await response.text();
    try {
      const parsed = JSON.parse(text);
      return parsed.error || parsed.message || text || fallback;
    } catch (e) { return text || fallback; }
  } catch (e) {
    return `خطأ ${response.status}: ${response.statusText || fallback}`;
  }
}

// ═════════════════════════════════════════════════════════════
// 📄 مودال الفاتورة (أصناف مختلفة)
// ─────────────────────────────────────────────────────────────
// ⚠️ سطور الفاتورة في الحالة الداخلية بأسماء **محايدة**:
//    { item_id, quantity, unit_price, new_sell_price, new_wholesale_price }
//    والتحويل لأسماء الـAPI بيحصل في IP.invoiceItemBody بس.
// ═════════════════════════════════════════════════════════════
async function openInvoiceModal(editData) {
  const modal = document.getElementById('invoiceModal');
  if (!modal) return;

  window.__editingInvoiceId = editData ? editData.id : null;
  const titleEl = document.getElementById('invoiceModalTitle');
  if (titleEl) titleEl.textContent = editData ? `تعديل فاتورة ${editData.invoice_number || ''}` : 'أصناف مختلفة';

  invoiceItems = [];
  document.getElementById('invoiceForm')?.reset();
  const dateEl = document.getElementById('invoiceDate');
  if (dateEl) dateEl.value = ipToday();

  populateSupplierSelects();
  const invNewSupplierRow = document.getElementById('invoiceNewSupplierRow');
  if (invNewSupplierRow) invNewSupplierRow.style.display = 'none';

  if (window.WarehouseHandler) {
    await window.WarehouseHandler.populateWarehouseSelect('invoiceWarehouseId', IP.cfg.storageType, null, 'optional');
    fmStickyWarehouse('invoiceWarehouseId');   // 🧠 بعد ما القايمة تتملى
  }
  ipBindLocation('invoice');

  const itemsList = document.getElementById('invoiceItemsList');
  if (itemsList) itemsList.innerHTML = invoiceHeaderRowHtml();

  const paidInput = document.getElementById('invoicePaidAmount');
  if (paidInput) { paidInput.value = ''; paidInput.dataset.userModified = ''; }
  const hide = (id) => { const el = document.getElementById(id); if (el) el.style.display = 'none'; };
  hide('invoiceRemainingRow');
  hide('settlementBox');
  hide('supplierBalanceInfo');
  hide('invoiceFeesOptionsRow');
  const methodEl = document.getElementById('invoicePaymentMethod');
  if (methodEl) methodEl.value = 'cash';

  loadPaymentWallets().then(() => updatePaymentWalletsList('invoice'));
  updateInvoiceSummary();

  modal.classList.remove('active');
  void modal.offsetHeight;
  modal.classList.add('active');
  document.body.style.overflow = 'hidden';
  modal.scrollTop = 0;
  const body = modal.querySelector('.modal-body');
  if (body) body.scrollTop = 0;

  bindInvoiceDraft(modal);

  setTimeout(async () => {
    if (editData && Array.isArray(editData.lines) && editData.lines.length) {
      const supplierSelect = document.getElementById('invoiceSupplierId');
      if (supplierSelect && editData.supplier_id) supplierSelect.value = editData.supplier_id;
      if (editData.invoice_date && dateEl) dateEl.value = String(editData.invoice_date).split('T')[0].split(' ')[0];
      const notesEl = document.getElementById('invoiceNotes');
      if (notesEl) notesEl.value = editData.notes || '';

      editData.lines.forEach((line, i) => {
        addInvoiceItem();
        selectInvoiceItem(i, line.itemId);
        const qtyInput = document.getElementById(`invoiceQty-${i}`);
        const priceInput = document.getElementById(`invoicePrice-${i}`);
        if (qtyInput) { qtyInput.value = line.quantity; invoiceItems[i].quantity = line.quantity; qtyInput.disabled = false; }
        if (priceInput) { priceInput.value = line.unitCost; invoiceItems[i].unit_price = line.unitCost; priceInput.disabled = false; }
        updateInvoiceItemTotal(i);
      });

      if (paidInput && editData.paid_amount != null) { paidInput.value = editData.paid_amount; paidInput.dataset.userModified = '1'; }
      if (editData.payment_method && methodEl) methodEl.value = editData.payment_method;

      onInvoiceSupplierChange();
      updateInvoiceSummary();
    } else {
      // 📝 فاتورة جديدة ومعانا مسودة متسابة → نسأل نكمّلها
      const draft = window.ElosDraft && ElosDraft.load(invoiceDraftName());
      if (draft && await ElosDraft.ask(invoiceDraftName(), draft, 'فاتورة مشتريات')) await restoreInvoiceDraft(draft.data);
      else addInvoiceItem();
    }
  }, 120);
}
window.openInvoiceModal = openInvoiceModal;

// ═══════════════════════════════════════════════════════════════════
// 📝 مسودة الفاتورة (js/form-draft.js) — الفاتورة في النص مابتضيعش لو
//    الصفحة/البرنامج اتقفل. فاتورة جديدة بس (تعديل فاتورة قديمة مالوش مسودة)،
//    ولكل نوع مسودته (إكسسوار / قطع غيار).
// ═══════════════════════════════════════════════════════════════════
const INVOICE_DRAFT_FIELDS = ['invoiceNumber', 'invoiceDate', 'invoiceSupplierId', 'invoiceNewSupplierName',
  'invoiceNewSupplierPhone', 'invoiceWarehouseId', 'invoiceAdditionalFees', 'invoiceUseWeightedAvg', 'invoiceNotes',
  'invoicePaymentMethod', 'invoiceWalletSelect', 'invoicePaidAmount'];
const invoiceDraftName = () => 'item-purchases-invoice:' + (IP.cfg.storageType || 'items');

function invoiceDraftSnapshot() {
  // المودال اتقفل (حفظ نجح ← المسودة اتمسحت) — تايمر متأخر مايرجّعهاش
  if (window.__editingInvoiceId || !document.getElementById('invoiceModal')?.classList.contains('active')) return null;
  const lines = [];
  invoiceItems.forEach((l, i) => {
    if (!l || !l.item_id) return;
    const v = (id) => document.getElementById(`${id}-${i}`)?.value ?? '';
    lines.push({ item_id: l.item_id, name: v('invoiceItemSearch'), quantity: v('invoiceQty'), unit_price: v('invoicePrice'),
      sell: v('invoiceSellPrice'), wholesale: v('invoiceWholesalePrice'), wh: v('invoiceWh'), loc: v('invoiceLoc') });
  });
  const header = ElosDraft.readFields(INVOICE_DRAFT_FIELDS, ['invoiceFeesMode']);
  // فاتورة فاضية (مفيش ولا صنف ولا مورد) مش مسودة
  if (!lines.length && !header.invoiceSupplierId && !header.invoiceNewSupplierName) return null;
  header.paidUserModified = document.getElementById('invoicePaidAmount')?.dataset.userModified === '1';
  return { header, lines };
}

function bindInvoiceDraft(modal) {
  if (window.ElosDraft) ElosDraft.bind(modal, invoiceDraftName(), invoiceDraftSnapshot, 800);
}

async function restoreInvoiceDraft(d) {
  const h = (d && d.header) || {};
  ElosDraft.writeFields(h, INVOICE_DRAFT_FIELDS.filter(k => !['invoiceWalletSelect', 'invoicePaidAmount'].includes(k)));
  ElosDraft.writeFields(h, ['radio:invoiceFeesMode']);
  onInvoiceSupplierChange();

  // السطور: نفس طريقة تعديل الفاتورة — صنف اتمسح من الكتالوج بيتساب بتنبيه
  let missing = 0, i = 0;
  (d.lines || []).forEach(line => {
    if (!allItems.some(a => String(a.id) === String(line.item_id))) { missing++; return; }
    addInvoiceItem();
    selectInvoiceItem(i, line.item_id);
    const set = (id, val) => {
      const el = document.getElementById(`${id}-${i}`);
      if (!el || val === '' || val == null) return;
      el.value = val;
      el.dispatchEvent(new Event('change', { bubbles: true })); // نفس onchange السطر (updateInvoiceItem…)
    };
    set('invoiceQty', line.quantity); set('invoicePrice', line.unit_price);
    set('invoiceSellPrice', line.sell); set('invoiceWholesalePrice', line.wholesale); set('invoiceWh', line.wh);
    const locEl = document.getElementById(`invoiceLoc-${i}`);
    if (locEl && line.loc != null) { locEl.value = line.loc; updateInvoiceItemLocation(i, line.loc); }
    updateInvoiceItemTotal(i);
    i++;
  });
  if (!i) addInvoiceItem();

  const paidInput = document.getElementById('invoicePaidAmount');
  if (paidInput && h.paidUserModified && h.invoicePaidAmount !== '') { paidInput.value = h.invoicePaidAmount; paidInput.dataset.userModified = '1'; }
  try { await loadPaymentWallets(); await updatePaymentWalletsList('invoice'); } catch (_) {}
  ElosDraft.writeFields(h, ['invoiceWalletSelect']);
  updateInvoiceSummary();
  if (missing) showToast(`⚠️ ${missing} صنف من المسودة مش موجود في الكتالوج دلوقتي — اتشال`, 'warning');
  else showToast('📝 رجعت المسودة — كمّل من مكان ما وقفت', 'success');
}

function invoiceHeaderRowHtml() {
  return `<div class="invoice-item-row header">
    <span>${escapeHtml(IP.cfg.itemWord)}</span><span>الكمية</span><span>التكلفة</span><span>سعر البيع</span><span>سعر الجملة</span><span>المخزن</span><span>المكان</span><span>الإجمالي</span><span></span>
  </div>`;
}

// 🏬 خيارات مخزن السطر — منسوخة من قايمة مخزن الفاتورة (المتملية من
// WarehouseHandler عند فتح المودال). الافتراضي «—» = زي مخزن الفاتورة/مكانه.
function invoiceLineWarehouseOptionsHtml() {
  const src = document.getElementById('invoiceWarehouseId');
  let opts = '<option value="">— الافتراضي —</option>';
  if (src) {
    [...src.options].forEach(o => {
      if (o.value) opts += `<option value="${escapeHtml(o.value)}">${escapeHtml(o.textContent)}</option>`;
    });
  }
  return opts;
}

// المخزن مش رقم مالي — parseFloat('') كانت هتخليه 0، فليه معالجه الخاص
function updateInvoiceItemWarehouse(index, value) {
  if (!invoiceItems[index]) return;
  invoiceItems[index].warehouse_id = value ? Number(value) : null;
}
window.updateInvoiceItemWarehouse = updateInvoiceItemWarehouse;

// 📍 المكان نص مش رقم — معالجه الخاص (ما يمرش على parseFloat)
function updateInvoiceItemLocation(index, value) {
  if (!invoiceItems[index]) return;
  invoiceItems[index].location = String(value || '').trim();
}
window.updateInvoiceItemLocation = updateInvoiceItemLocation;

function closeInvoiceModal() {
  window.__editingInvoiceId = null;
  const modal = document.getElementById('invoiceModal');
  if (!modal) return;
  modal.classList.remove('active');
  modal.style.pointerEvents = 'none';
  setTimeout(() => { modal.style.pointerEvents = ''; }, 350);
  document.body.style.overflow = '';
}
window.closeInvoiceModal = closeInvoiceModal;

function addInvoiceItem() {
  const itemsList = document.getElementById('invoiceItemsList');
  if (!itemsList) return;

  const index = invoiceItems.length;
  invoiceItems.push({ item_id: '', quantity: 1, unit_price: 0, new_sell_price: null, new_wholesale_price: null, warehouse_id: null, location: '' });

  const row = document.createElement('div');
  row.className = 'invoice-item-row';
  row.id = `invoiceItem-${index}`;
  row.innerHTML = `
    <div class="searchable-select" id="invoiceItemSelect-${index}">
      <span class="searchable-select-icon"><i data-lucide="search"></i></span>
      <input type="text" class="searchable-select-input" id="invoiceItemSearch-${index}" placeholder="اكتب للبحث أو انقر مرتين..." autocomplete="off">
      <input type="hidden" id="invoiceItemId-${index}">
      <div class="searchable-dropdown" id="invoiceItemDropdown-${index}"></div>
    </div>
    <input type="number" min="1" value="1" id="invoiceQty-${index}" onchange="updateInvoiceItem(${index}, 'quantity', this.value)" disabled>
    <input type="number" min="0" step="0.01" id="invoicePrice-${index}" placeholder="التكلفة" onchange="updateInvoiceItem(${index}, 'unit_price', this.value)" disabled>
    <input type="number" min="0" step="0.01" id="invoiceSellPrice-${index}" placeholder="سعر البيع" onchange="updateInvoiceItem(${index}, 'new_sell_price', this.value)" disabled>
    <input type="number" min="0" step="0.01" id="invoiceWholesalePrice-${index}" placeholder="سعر الجملة" onchange="updateInvoiceItem(${index}, 'new_wholesale_price', this.value)" disabled>
    <select id="invoiceWh-${index}" title="مخزن الصنف ده — سيبه «الافتراضي» يمشي على مخزن الفاتورة أو يفضل مكانه"
      onchange="updateInvoiceItemWarehouse(${index}, this.value)" disabled>${invoiceLineWarehouseOptionsHtml()}</select>
    <input type="text" id="invoiceLoc-${index}" maxlength="100" placeholder="المكان (اختياري)" list="invoiceLocationList" autocomplete="off"
      oninput="updateInvoiceItemLocation(${index}, this.value)" disabled>
    <input type="text" readonly value="0.00" id="itemTotal-${index}" class="ip-line-total">
    <button type="button" class="btn-remove-item" onclick="removeInvoiceItem(${index})" title="حذف السطر">✕</button>
  `;

  itemsList.appendChild(row);
  // 🏷️ السطر grid مضغوط → من غير سطر التلميح؛ النوع بيتحسب وقت الكتابة (الصنف بيتختار بعدين)
  if (window.ElosAutoPrice && window.ElosAutoPrice.bind) {
    window.ElosAutoPrice.bind(row.querySelector(`#invoicePrice-${index}`), row.querySelector(`#invoiceSellPrice-${index}`),
      () => ipAutoKindFor(invoiceItems[index] && allItems.find(a => String(a.id) === String(invoiceItems[index].item_id))),
      { hint: false });
  }
  initInvoiceItemSearch(index);
  if (window.lucide?.createIcons) window.lucide.createIcons();
  setTimeout(() => document.getElementById(`invoiceItemSearch-${index}`)?.focus(), 50);
}
window.addInvoiceItem = addInvoiceItem;

function initInvoiceItemSearch(index) {
  const input = document.getElementById(`invoiceItemSearch-${index}`);
  const dropdown = document.getElementById(`invoiceItemDropdown-${index}`);
  const container = document.getElementById(`invoiceItemSelect-${index}`);
  if (!input || !dropdown) return;

  let searchTimeout = null;
  let highlightIdx = -1;

  input.addEventListener('dblclick', () => {
    renderInvoiceItemDropdown(index, input.value);
    dropdown.classList.add('show');
  });

  input.addEventListener('input', (e) => {
    clearTimeout(searchTimeout);
    searchTimeout = setTimeout(() => {
      renderInvoiceItemDropdown(index, e.target.value);
      dropdown.classList.add('show');
      highlightIdx = -1;
    }, 150);
  });

  input.addEventListener('keydown', (e) => {
    const items = dropdown.querySelectorAll('.searchable-dropdown-item');
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (!dropdown.classList.contains('show')) {
        renderInvoiceItemDropdown(index, input.value);
        dropdown.classList.add('show');
      }
      highlightIdx = Math.min(highlightIdx + 1, items.length - 1);
      items.forEach((item, i) => item.classList.toggle('highlighted', i === highlightIdx));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      highlightIdx = Math.max(highlightIdx - 1, 0);
      items.forEach((item, i) => item.classList.toggle('highlighted', i === highlightIdx));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (highlightIdx >= 0 && items[highlightIdx]) {
        const id = items[highlightIdx].dataset.id;
        if (id) selectInvoiceItem(index, id);
        else if (items[highlightIdx].classList.contains('add-new-item')) items[highlightIdx].click();
      } else if (dropdown.classList.contains('show')) {
        dropdown.querySelector('.add-new-item')?.click();
      }
    } else if (e.key === 'Escape') {
      dropdown.classList.remove('show');
    }
  });

  document.addEventListener('click', (e) => {
    if (container && !container.contains(e.target)) dropdown.classList.remove('show');
  });
}

function renderInvoiceItemDropdown(index, searchTerm) {
  const dropdown = document.getElementById(`invoiceItemDropdown-${index}`);
  if (!dropdown) return;

  const term = String(searchTerm || '').trim().toLowerCase();

  // استبعاد الأصناف المختارة في سطور تانية
  const usedIds = invoiceItems
    .filter((line, i) => line && line.item_id && i !== index)
    .map(line => String(line.item_id));
  let filtered = allItems.filter(a => a.is_active !== 0 && !usedIds.includes(String(a.id)));
  if (term) filtered = filtered.filter(a => IP.matchesSearch(a, term));
  filtered.sort((a, b) => String(a.name || '').localeCompare(String(b.name || ''), 'ar'));

  if (filtered.length === 0) {
    dropdown.innerHTML = term
      ? addNewItemHtml(searchTerm, `openAddItemFromPurchaseModal('invoice', ${index}, this.dataset.term)`)
      : '<div class="searchable-dropdown-empty">اكتب اسم الصنف للبحث أو الإضافة</div>';
    if (window.lucide?.createIcons) window.lucide.createIcons();
    return;
  }

  dropdown.innerHTML = dropdownItemsHtml(filtered, term, (id) => `selectInvoiceItem(${index}, ${id})`, 30);
}

function selectInvoiceItem(index, id) {
  const item = allItems.find(a => String(a.id) === String(id));
  if (!item || !invoiceItems[index]) return;

  invoiceItems[index].item_id = id;

  const input = document.getElementById(`invoiceItemSearch-${index}`);
  const hidden = document.getElementById(`invoiceItemId-${index}`);
  const dropdown = document.getElementById(`invoiceItemDropdown-${index}`);
  const container = document.getElementById(`invoiceItemSelect-${index}`);

  if (input) input.value = item.name || '';
  if (hidden) hidden.value = id;
  if (dropdown) dropdown.classList.remove('show');
  if (container) container.classList.add('has-value');

  const qtyInput = document.getElementById(`invoiceQty-${index}`);
  const priceInput = document.getElementById(`invoicePrice-${index}`);
  const sellInput = document.getElementById(`invoiceSellPrice-${index}`);
  const wholesaleInput = document.getElementById(`invoiceWholesalePrice-${index}`);
  const whSelect = document.getElementById(`invoiceWh-${index}`);
  const locInput = document.getElementById(`invoiceLoc-${index}`);
  [qtyInput, priceInput, sellInput, wholesaleInput, whSelect, locInput].forEach(el => { if (el) el.disabled = false; });
  // 📍 مكانه الحالي يظهر (وفي وضع التعديل ده اللي بيتبعت زي ما هو)
  if (locInput) { locInput.value = item.location || ''; invoiceItems[index].location = item.location || ''; }

  // ⚠️ التكلفة الافتراضية من **الكتالوج** — itemCostOf مش costOf
  const cost = IP.itemCostOf(item);
  if (cost && priceInput) {
    priceInput.value = cost;
    invoiceItems[index].unit_price = cost;
    updateInvoiceItemTotal(index);
  }
  const sell = IP.sellPriceOf(item);
  if (sellInput && sell) sellInput.placeholder = ipMoneyCur(sell);
  const wholesale = Number(item.wholesale_price) || 0;
  if (wholesaleInput && wholesale) wholesaleInput.placeholder = ipMoneyCur(wholesale);
}
window.selectInvoiceItem = selectInvoiceItem;

function updateInvoiceItem(index, field, value) {
  if (!invoiceItems[index]) return;
  invoiceItems[index][field] = parseFloat(value) || 0;
  updateInvoiceItemTotal(index);
}
window.updateInvoiceItem = updateInvoiceItem;

function updateInvoiceItemTotal(index) {
  const line = invoiceItems[index];
  if (!line) return;
  const totalEl = document.getElementById(`itemTotal-${index}`);
  if (totalEl) totalEl.value = ipMoney((line.quantity || 0) * (line.unit_price || 0));
  updateInvoiceSummary();
}

function removeInvoiceItem(index) {
  document.getElementById(`invoiceItem-${index}`)?.remove();
  invoiceItems[index] = null;
  updateInvoiceSummary();
}
window.removeInvoiceItem = removeInvoiceItem;

const validInvoiceLines = () => invoiceItems.filter(l => l && l.item_id);
const invoiceLinesTotal = () => validInvoiceLines().reduce((s, l) => s + ((l.quantity || 0) * (l.unit_price || 0)), 0);
const invoiceFees = () => parseFloat(document.getElementById('invoiceAdditionalFees')?.value) || 0;

function updateInvoiceSummary() {
  const lines = validInvoiceLines();
  const itemsTotal = invoiceLinesTotal();
  const fees = invoiceFees();
  const grandTotal = itemsTotal + fees;

  const set = (id, v) => { const el = document.getElementById(id); if (el) el.textContent = v; };
  set('invoiceItemsCount', ipNum(lines.length));
  set('invoiceTotalQuantity', ipNum(lines.reduce((s, l) => s + (l.quantity || 0), 0)));
  set('invoiceGrandTotal', ipMoneyCur(grandTotal));

  const paidInput = document.getElementById('invoicePaidAmount');
  if (paidInput && !paidInput.dataset.userModified) {
    paidInput.value = defaultPaidValue('invoiceSupplierId', grandTotal);
  }

  const feesRow = document.getElementById('invoiceFeesOptionsRow');
  if (feesRow) feesRow.style.display = fees > 0 ? 'block' : 'none';
  const feesTotalEl = document.getElementById('invoiceFeesGrandTotal');
  if (feesTotalEl) feesTotalEl.textContent = ipMoney(grandTotal);

  calculateInvoicePayment();
}
window.updateInvoiceSummary = updateInvoiceSummary;

// النسخة القديمة كان فيها calculateInvoiceFees + updateInvoiceSummary_noRecurse
// بيستدعوا بعض في حلقة — دلوقتي حساب واحد في updateInvoiceSummary وخلاص.
window.calculateInvoiceFees = updateInvoiceSummary;

function calculateInvoicePayment() {
  const grandTotal = invoiceLinesTotal() + invoiceFees();
  const paid = parseFloat(document.getElementById('invoicePaidAmount')?.value || 0);
  const remaining = grandTotal - paid;

  const remainingRow = document.getElementById('invoiceRemainingRow');
  const remainingInput = document.getElementById('invoiceRemainingAmount');
  const settlementBox = document.getElementById('settlementBox');

  const supplierId = document.getElementById('invoiceSupplierId')?.value;
  const supplierBalance = supplierId && supplierId !== '__new__' ? supplierBalanceOf(supplierId) : 0;

  if (paid > grandTotal && grandTotal > 0 && supplierBalance > 0) {
    // تسوية: المدفوع أكبر من الفاتورة والمورد عليه رصيد سابق
    if (remainingRow) remainingRow.style.display = 'none';
    const maxSettlement = Math.min(paid - grandTotal, supplierBalance);
    if (settlementBox) {
      settlementBox.style.display = 'block';
      const set = (id, v) => { const el = document.getElementById(id); if (el) el.textContent = v; };
      set('settlementInvoicePay', ipMoneyCur(grandTotal));
      set('settlementOldDebt', ipMoneyCur(maxSettlement));
      set('settlementTotalPay', ipMoneyCur(paid));
      set('settlementRemainingBalance', ipMoneyCur(supplierBalance - maxSettlement));
    }
  } else {
    if (settlementBox) settlementBox.style.display = 'none';
    if (remainingRow && remainingInput) {
      if (remaining > 0 && grandTotal > 0) {
        remainingRow.style.display = 'block';
        remainingInput.value = ipMoneyCur(remaining);
      } else {
        remainingRow.style.display = 'none';
      }
    }
  }

  const paidInput = document.getElementById('invoicePaidAmount');
  if (paidInput && document.activeElement === paidInput) paidInput.dataset.userModified = 'true';
}
window.calculateInvoicePayment = calculateInvoicePayment;

function onInvoiceSupplierChange() {
  const supplierId = document.getElementById('invoiceSupplierId')?.value;
  const balanceInfo = document.getElementById('supplierBalanceInfo');
  const balanceAmount = document.getElementById('supplierBalanceAmount');
  const newRow = document.getElementById('invoiceNewSupplierRow');

  if (newRow) newRow.style.display = supplierId === '__new__' ? 'block' : 'none';
  if (supplierId === '__new__') {
    if (balanceInfo) balanceInfo.style.display = 'none';
    setTimeout(() => document.getElementById('invoiceNewSupplierName')?.focus(), 50);
    updateInvoiceSummary();
    return;
  }

  const balance = supplierId ? supplierBalanceOf(supplierId) : 0;
  if (balanceInfo && balanceAmount) {
    if (balance > 0) {
      balanceInfo.style.display = 'block';
      balanceAmount.textContent = ipMoney(balance);
    } else {
      balanceInfo.style.display = 'none';
    }
  }

  updateInvoiceSummary();
}
window.onInvoiceSupplierChange = onInvoiceSupplierChange;

async function handleInvoiceSubmit(e) {
  e.preventDefault();

  if (window.__invoiceSubmitting) return;
  window.__invoiceSubmitting = true;
  const submitBtn = document.querySelector('button[type="submit"][form="invoiceForm"]');
  if (submitBtn) submitBtn.disabled = true;

  try {
    const lines = invoiceItems.filter(l => l && l.item_id && l.quantity > 0);
    if (lines.length === 0) throw new Error('يجب إضافة صنف واحد على الأقل');

    const incomplete = invoiceItems.filter(l => l && !l.item_id);
    if (incomplete.length > 0) {
      const ok = await showConfirm(
        `⚠️ فيه ${incomplete.length} صف من غير اختيار صنف\n\nهيتحفظ ${lines.length} صنف بس (المختارين).\nتكمّل؟`,
        'متابعة', 'مراجعة الأصناف', 'warning'
      );
      if (!ok) return;
    }

    for (const line of lines) {
      if (!line.unit_price || parseFloat(line.unit_price) <= 0) {
        const item = allItems.find(a => String(a.id) === String(line.item_id));
        throw new Error(`صنف "${item?.name || ''}": يجب إدخال سعر الوحدة`);
      }
    }

    let invoiceNumber = document.getElementById('invoiceNumber').value;
    if (!invoiceNumber) {
      try {
        const res = await fetch('elos-db://invoice-number/purchase');
        const data = await res.json();
        invoiceNumber = data.success ? data.invoiceNumber : `PUR-${Date.now()}`;
      } catch (err) {
        invoiceNumber = `PUR-${Date.now()}`;
      }
    }

    const invoiceDate = document.getElementById('invoiceDate').value;
    const supplierId = await resolveSupplierSelection('invoiceSupplierId', 'invoiceNewSupplierName', 'invoiceNewSupplierPhone');
    const notes = document.getElementById('invoiceNotes').value;
    const paymentMethod = document.getElementById('invoicePaymentMethod').value;
    const warehouseId = document.getElementById('invoiceWarehouseId')?.value || null;

    const walletSelect = document.getElementById('invoiceWalletSelect');
    const walletId = (walletSelect && walletSelect.value && (paymentMethod === 'mobile_wallet' || paymentMethod === 'bank'))
      ? parseInt(walletSelect.value) : null;

    const itemsAmount = lines.reduce((s, l) => s + (parseFloat(l.quantity) * parseFloat(l.unit_price)), 0);
    const additionalFees = invoiceFees();
    const feesMode = document.querySelector('input[name="invoiceFeesMode"]:checked')?.value || 'total';
    const totalAmount = itemsAmount + additionalFees;

    let paidAmount = parseFloat(document.getElementById('invoicePaidAmount')?.value) || 0;

    // الآجل دين على مورد بالتعريف — السيرفر بيرفضها برضه، بس هنا الرسالة
    // بتوصل قبل ما المستخدم يكمّل (نفس ثغرة «التوريد الآجل بلا مورد»)
    if (paymentMethod === 'deferred' && !supplierId) {
      throw new Error('الفاتورة الآجلة لازم تتسجل على مورد — اختر المورد الأول، أو غيّر طريقة الدفع.');
    }
    // وأي باقي تاني من غير مورد (كاش مدفوع منه جزء) كان بيتبخر برضه
    if (!supplierId && totalAmount - paidAmount > 0.005) {
      throw new Error(`فيه ${ipMoneyCur(totalAmount - paidAmount)} باقيين على الفاتورة — اختار المورد عشان يتسجلوا عليه، أو ادفع المبلغ كله.`);
    }

    if (paymentMethod !== 'deferred' && paidAmount === 0) {
      const ok = await showConfirm(
        `⚠️ المبلغ المدفوع = 0\n\nإجمالي الفاتورة: ${ipMoneyCur(totalAmount)}\nعدد الأصناف: ${lines.length}\nالمورد: ${supplierNameOf(supplierId)}\n\nتسجّل الفاتورة من غير دفع؟ كامل المبلغ هيتسجل مستحق للمورد.`,
        'متابعة بدون دفع', 'إدخال المبلغ', 'warning'
      );
      if (!ok) { document.getElementById('invoicePaidAmount')?.focus(); return; }
    }

    // تسوية رصيد سابق لو المدفوع أكبر من الفاتورة
    if (paidAmount > totalAmount) {
      const supplierBalance = supplierId ? supplierBalanceOf(supplierId) : 0;
      const settlementAmount = paidAmount - totalAmount;
      if (!supplierId) throw new Error(`المبلغ المدفوع (${ipMoney(paidAmount)}) أكبر من إجمالي الفاتورة (${ipMoney(totalAmount)}).\nمفيش تسوية من غير مورد.`);
      if (supplierBalance <= 0) throw new Error(`المبلغ المدفوع (${ipMoney(paidAmount)}) أكبر من إجمالي الفاتورة (${ipMoney(totalAmount)}).\nالمورد مالوش رصيد سابق للتسوية.`);
      if (settlementAmount > supplierBalance) throw new Error(`مبلغ التسوية (${ipMoney(settlementAmount)}) أكبر من رصيد المورد (${ipMoney(supplierBalance)}).\nالحد الأقصى للدفع: ${ipMoneyCur(totalAmount + supplierBalance)}`);

      const ok = await showConfirm(
        `💰 تسوية رصيد مورد\n\nالمورد: ${supplierNameOf(supplierId)}\nإجمالي الفاتورة: ${ipMoneyCur(totalAmount)}\nالمبلغ المدفوع: ${ipMoneyCur(paidAmount)}\n\nسداد الفاتورة: ${ipMoneyCur(totalAmount)}\nتسوية رصيد سابق: ${ipMoneyCur(settlementAmount)}\nالرصيد بعد التسوية: ${ipMoneyCur(supplierBalance - settlementAmount)}`,
        'تأكيد التسوية', 'إلغاء', 'info'
      );
      if (!ok) return;
    }

    const useWeightedAvg = document.getElementById('invoiceUseWeightedAvg')?.checked || false;
    const editId = window.__editingInvoiceId;

    const response = await fetch(editId ? `elos-db://purchase-invoices/${editId}` : 'elos-db://purchase-invoices', {
      method: editId ? 'PUT' : 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        invoice_number: invoiceNumber,
        invoice_date: invoiceDate,
        supplier_id: supplierId || null,
        notes: notes,
        paid_amount: paidAmount,
        payment_method: paymentMethod,
        wallet_type: paymentMethod !== 'deferred' ? paymentMethod : null,
        wallet_id: paymentMethod !== 'deferred' ? walletId : null,
        use_weighted_avg: useWeightedAvg,
        additional_fees: additionalFees,
        distribute_fees: feesMode === 'distribute',
        // ⚠️ التحويل لأسماء الـAPI هنا بس — IP.invoiceItemBody
        // 🏬 مخزن السطر له الأولوية (الفواتير المختلطة لمخازن الفئات)،
        //    ولو «الافتراضي» بيقع على مخزن الفاتورة زي السلوك القديم بالظبط
        items: lines.map(l => IP.invoiceItemBody({
          item_id: l.item_id,
          quantity: l.quantity,
          unit_price: l.unit_price,
          new_sell_price: l.new_sell_price,
          new_wholesale_price: l.new_wholesale_price,
          location: l.location,
          warehouse_id: l.warehouse_id ? Number(l.warehouse_id) : (warehouseId ? Number(warehouseId) : null)
        }))
      })
    });

    if (!response.ok) throw new Error(await readError(response, 'فشل حفظ الفاتورة'));
    const result = await response.json();

    syncAfterWrite(syncTag(editId ? 'invoice-edit' : 'invoice'));

    if (result.balanceWarning) showToast(`⚠️ ${result.balanceWarning}`, 'error');
    if (result.supplierDebt > 0) showToast(`💳 تم تسجيل ${ipMoneyCur(result.supplierDebt)} دين لـ "${supplierNameOf(supplierId) || 'المورد'}"`, 'info');
    if (result.settlementAmount > 0) showToast(`✅ تم تسوية ${ipMoneyCur(result.settlementAmount)} من رصيد "${supplierNameOf(supplierId) || 'المورد'}"`, 'success');

    showToast(`✅ تم حفظ الفاتورة ${result.invoice_number || invoiceNumber} • ${lines.length} صنف`);
    if (!editId && window.ElosDraft) ElosDraft.clear(invoiceDraftName()); // 📝 اتحفظت فعلاً
    closeInvoiceModal();

    await loadSuppliers();       // الرصيد اتغيّر
    {
      const savedInvoiceId = result.invoice_id || result.id || editId;
      const waSupplier = supplierWithPhone(supplierId);
      await openPostPurchaseActions({
        partyName: supplierNameOf(supplierId), count: lines.length, total: totalAmount,
        printInvoice: savedInvoiceId ? () => printPurchaseInvoiceA4(savedInvoiceId) : null,
        // نفس مسار زرار القايمة: بيجيب الفاتورة من نفس راوت الطباعة
        sendWhatsApp: savedInvoiceId && waSupplier ? () => sendInvoiceWhatsApp(savedInvoiceId) : null,
        waHint: waSupplier ? `${waSupplier.name || ''} • ${waSupplier.phone}` : '',
        printBarcode: () => offerBarcodeForLines(lines), // بيفتح مودال عدد النسخ لكل صنف
        barcodeHint: 'تختار عدد النسخ لكل صنف'
      });
    }
    await loadInitialData();
  } catch (error) {
    Logger.error('[INVOICE] Error:', error);
    showToast(error.message, 'error');
  } finally {
    window.__invoiceSubmitting = false;
    if (submitBtn) submitBtn.disabled = false;
  }
}
window.handleInvoiceSubmit = handleInvoiceSubmit;

/** ✏️ تعديل فاتورة (المدير بس — الباك-إند بيتحقق) */
async function editInvoice(id) {
  try {
    const response = await fetch(`elos-db://purchase-invoices/${id}`);
    if (!response.ok) throw new Error('فشل جلب الفاتورة');
    const data = await response.json();
    const inv = data.invoice;
    if (!inv) throw new Error('الفاتورة غير موجودة');

    const lines = (data.items || []).map(it => IP.invoiceLineFromApi(it)).filter(l => l.itemId);
    if (!lines.length) { showToast(`الفاتورة دي مافيهاش أصناف ${IP.cfg.itemWordPlural} قابلة للتعديل هنا`, 'warning'); return; }

    await openInvoiceModal({
      id,
      invoice_number: inv.invoice_number,
      supplier_id: inv.supplier_id,
      invoice_date: inv.invoice_date || inv.created_at,
      notes: inv.notes,
      paid_amount: inv.paid_amount,
      payment_method: inv.payment_method,
      lines
    });
  } catch (e) {
    showToast('فشل فتح الفاتورة للتعديل: ' + e.message, 'error');
  }
}
window.editInvoice = editInvoice;

async function viewInvoice(id) {
  try {
    const response = await fetch(`elos-db://purchase-invoices/${id}`);
    if (!response.ok) throw new Error('فشل جلب الفاتورة');
    const data = await response.json();
    const inv = data.invoice;
    const apiItems = data.items || [];
    const supplierName = supplierNameOf(inv?.supplier_id) || 'غير محدد';

    const itemsHtml = apiItems.map((it, i) => {
      const line = IP.invoiceLineFromApi(it);
      const item = allItems.find(a => String(a.id) === String(line.itemId));
      return `<div class="detail-item-row">
        <span>${i + 1}</span>
        <span>${escapeHtml(item?.name || IP.nameOf(it) || 'غير معروف')}</span>
        <span>${ipNum(line.quantity)}</span>
        <span>${ipMoney(line.unitCost)}</span>
        <span class="text-success">${ipMoney(line.quantity * line.unitCost)}</span>
      </div>`;
    }).join('');

    showDetailsModal('تفاصيل الفاتورة', `
      <div class="details-section">
        <div class="details-header"><i data-lucide="file-text"></i><span>فاتورة رقم: <strong>${escapeHtml(inv?.invoice_number || '')}</strong></span></div>
        <div class="details-grid">
          <div class="detail-box"><span class="detail-label">التاريخ</span><span class="detail-value">${ipDate(inv?.invoice_date || inv?.created_at)}</span></div>
          <div class="detail-box"><span class="detail-label">المورد</span><span class="detail-value">${escapeHtml(supplierName)}</span></div>
          <div class="detail-box"><span class="detail-label">عدد الأصناف</span><span class="detail-value">${ipNum(inv?.items_count || apiItems.length)}</span></div>
          <div class="detail-box"><span class="detail-label">الحالة</span><span class="detail-value">${statusBadge(inv?.status !== 'completed')}</span></div>
          <div class="detail-box"><span class="detail-label">المدفوع</span><span class="detail-value">${ipMoneyCur(inv?.paid_amount || 0)}</span></div>
          <div class="detail-box"><span class="detail-label">بواسطة</span><span class="detail-value">${escapeHtml(inv?.user_name || 'النظام')}</span></div>
        </div>
        ${inv?.notes ? `<div class="detail-notes"><span class="detail-label">ملاحظات:</span> ${escapeHtml(inv.notes)}</div>` : ''}
      </div>
      <div class="details-section">
        <div class="details-header"><i data-lucide="package"></i><span>الأصناف</span></div>
        <div class="detail-items-list">
          <div class="detail-item-row header"><span>#</span><span>الصنف</span><span>الكمية</span><span>السعر</span><span>الإجمالي</span></div>
          ${itemsHtml}
        </div>
      </div>
      <div class="details-total"><span>الإجمالي الكلي</span><span>${ipMoneyCur(inv?.total_amount)}</span></div>
    `);
  } catch (error) {
    Logger.error('[INVOICE] Error:', error);
    showToast('فشل عرض الفاتورة', 'error');
  }
}
window.viewInvoice = viewInvoice;

/** 💬 نص رسالة فاتورة المشتريات (الكابشن) من نفس opts بتاعة الطباعة */
function purchaseInvoiceWaText(opts) {
  const settings = JSON.parse(localStorage.getItem('appSettings') || '{}');
  const shop = settings.companyName || 'ELOS';
  const lines = (opts.items || []).map(i => `• ${i.name || 'صنف'} ×${i.qty} — ${ipMoneyCur(i.total)}`).join('\n');
  return `🧾 *${shop}*\nفاتورة توريد${opts.invoiceNumber ? ' #' + opts.invoiceNumber : ''}\n${opts.dateStr || ''}\n`
    + (opts.partyName ? `${opts.partyLabel || 'المورد'}: ${opts.partyName}\n` : '')
    + `━━━━━━━━━━\n${lines}\n━━━━━━━━━━\n`
    + `*الإجمالي: ${ipMoneyCur(opts.total)}*\n\n{{WA_CLOSING}}`;
}

/** 💬 إرسال فاتورة مشتريات للمورد على واتساب (نص + PDF/صورة الفاتورة) — عبر الخدمة الموحّدة.
 *  مشتركة بين زرار القايمة ومودال «تم التوريد»: opts = نفس opts بتاعة «طباعة الفاتورة»،
 *  فالمورد بيستلم نفس الفاتورة المطبوعة بالحرف. HTML خام زي فاتورة البيع (قواعد الطابعة
 *  الحرارية/تعويض الإزاحة جوه printReceiptHTML بس). الباني مش متحمّل/فشل → نص بس.
 *  بترجّع true لو الرسالة دخلت الطابور/اتفتح واتساب. */
async function sendPurchaseInvoiceWA(opts, phone, ref) {
  let html = null;
  if (typeof window.buildPurchaseInvoiceHTML === 'function' && (opts.items || []).length) {
    try { html = window.buildPurchaseInvoiceHTML(opts); }
    catch (e) { Logger.warn('[INVOICE-WA] build PDF html failed, sending text only:', e); html = null; }
  }
  return window.elosSendWhatsApp({ phone, text: purchaseInvoiceWaText(opts), html: html || undefined,
    customerName: opts.partyName || '', ref: ref ? String(ref) : null });
}

/** المورد اللي له رقم (للزرار) — من غير رقم = null */
function supplierWithPhone(supplierId) {
  const s = supplierId ? allSuppliers.find(x => String(x.id) === String(supplierId)) : null;
  return s && s.phone ? s : null;
}

/** 💬 زرار القايمة: إرسال فاتورة مشتريات محفوظة للمورد (نفس راوت «طباعة الفاتورة») */
async function sendInvoiceWhatsApp(id) {
  try {
    const response = await fetch(`elos-db://purchase-invoices/${id}`);
    if (!response.ok) throw new Error('فشل جلب الفاتورة');
    const data = await response.json();
    const inv = data.invoice || {};
    const supplier = supplierWithPhone(inv.supplier_id);
    if (!supplier) {
      showToast('المورد ليس له رقم هاتف — أضف رقمه من شاشة الموردين', 'warning', 4000);
      return false;
    }
    return await sendPurchaseInvoiceWA(purchaseInvoiceOpts(inv, data.items || []), supplier.phone, inv.invoice_number || id);
  } catch (error) {
    Logger.error('[INVOICE-WA] Error:', error);
    showToast('تعذّر إرسال الفاتورة', 'error');
    return false;
  }
}
window.sendInvoiceWhatsApp = sendInvoiceWhatsApp;

// ═════════════════════════════════════════════════════════════
// ➕ إضافة صنف جديد من داخل التوريد
// ═════════════════════════════════════════════════════════════
let _addCtx = 'quick';
let _addInvoiceIndex = null;

function openAddItemFromPurchaseModal(context, invoiceIndex, prefillName) {
  _addCtx = context || 'quick';
  _addInvoiceIndex = invoiceIndex != null ? parseInt(invoiceIndex) : null;

  const setVal = (id, v) => { const el = document.getElementById(id); if (el) el.value = v; };
  setVal('addItemName', String(prefillName || '').trim());
  ['addItemCategory', 'addItemExtra', 'addItemCost', 'addItemSell', 'addItemWholesale', 'addItemMin', 'addItemBarcode', 'addItemLocation']
    .forEach(id => setVal(id, ''));
  ipBindLocation('addItem', _addCtx === 'invoice' ? 'invoiceWarehouseId' : 'quickWarehouseId');
  ipBindAutoPrice('addItemCost', 'addItemSell', IP.cfg.key);

  // اقتراحات الفئات من الأصناف الموجودة فعلاً
  const catList = document.getElementById('addItemCategorySuggestions');
  if (catList) {
    const cats = [...new Set(allItems.map(a => String(a.category || '').trim()).filter(Boolean))].slice(0, 30);
    catList.innerHTML = cats.map(c => `<option value="${escapeHtml(c)}"></option>`).join('');
  }

  fmApplyNewItemMemory();   // 🧠 لازم بعد التفضية فوق

  const modal = document.getElementById('addItemFromPurchaseModal');
  if (modal) {
    modal.classList.remove('active');
    void modal.offsetHeight;
    modal.classList.add('active');
    setTimeout(() => document.getElementById('addItemName')?.focus(), 80);
  }

  document.getElementById('quickItemDropdown')?.classList.remove('show');
  for (let i = 0; i < invoiceItems.length; i++) {
    document.getElementById(`invoiceItemDropdown-${i}`)?.classList.remove('show');
  }
}
window.openAddItemFromPurchaseModal = openAddItemFromPurchaseModal;

function closeAddItemFromPurchaseModal() {
  const modal = document.getElementById('addItemFromPurchaseModal');
  if (!modal) return;
  modal.classList.remove('active');
  modal.style.pointerEvents = 'none';
  setTimeout(() => { modal.style.pointerEvents = ''; }, 350);
}
window.closeAddItemFromPurchaseModal = closeAddItemFromPurchaseModal;

async function submitAddItemFromPurchase(e) {
  e.preventDefault();
  const name = document.getElementById('addItemName')?.value?.trim();
  if (!name) { showToast('اسم الصنف مطلوب', 'warning'); return; }

  const num = (id) => parseFloat(document.getElementById(id)?.value || 0) || 0;
  const str = (id) => document.getElementById(id)?.value?.trim() || '';

  // المخزن من المودال المفتوح حاليًا (سريع/فاتورة) — سياق صريح مش حالة عامة
  const ctxWarehouseId = _addCtx === 'invoice'
    ? (document.getElementById('invoiceWarehouseId')?.value || null)
    : (document.getElementById('quickWarehouseId')?.value || null);

  const btn = e.target.querySelector('button[type="submit"]');
  if (btn) { btn.disabled = true; btn.textContent = '⏳ جاري الإضافة...'; }

  try {
    const res = await fetch(IP.url('items'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(IP.cfg.newItemBody({
        name,
        category: str('addItemCategory'),
        brand: str('addItemExtra'),
        color: str('addItemExtra'),
        warehouseId: ctxWarehouseId ? Number(ctxWarehouseId) : null,
        cost: num('addItemCost'),
        sell: num('addItemSell'),
        wholesale: num('addItemWholesale'),
        min: num('addItemMin') || undefined,
        barcode: str('addItemBarcode') || null,
        location: str('addItemLocation')
      }))
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'فشل إضافة الصنف');
    const newId = data.id;
    if (!newId) throw new Error('لم يُرجَع معرف الصنف');

    syncAfterWrite(syncTag('item-created'), { wallets: false }); // كتالوج بكمية 0 — مش فلوس

    // إعادة تحميل الكتالوج، ولو الصنف لسه مش ظاهر نجيبه بالـid مباشرة
    const listRes = await fetch(IP.url('itemsList'));
    if (listRes.ok) allItems = normalizeList(await listRes.json());
    let added = allItems.find(a => String(a.id) === String(newId));
    if (!added) {
      try {
        const singleRes = await fetch(IP.url('itemById', newId));
        if (singleRes.ok) {
          const single = await singleRes.json();
          if (single && single.id) { allItems.unshift(single); added = single; }
        }
      } catch (err) { Logger.error('[ADD-ITEM] fetch by id failed:', err); }
    }

    if (added) {
      if (_addCtx === 'quick') selectQuickItem(added.id);
      else if (_addCtx === 'invoice' && _addInvoiceIndex != null) selectInvoiceItem(_addInvoiceIndex, added.id);
      closeAddItemFromPurchaseModal();
      showToast('تم إضافة الصنف واختياره للتوريد', 'success');
    } else {
      closeAddItemFromPurchaseModal();
      showToast('تم إضافة الصنف بنجاح، اختاره من القائمة', 'info');
    }
  } catch (err) {
    showToast(err.message || 'خطأ في الإضافة', 'error');
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = '✓ إضافة ثم اختيار'; }
  }
}
window.submitAddItemFromPurchase = submitAddItemFromPurchase;

// ═════════════════════════════════════════════════════════════
// 🏷️ الباركود
// ═════════════════════════════════════════════════════════════
const barcodeOf = (item) => item?.short_code || item?.barcode || '';

/** سؤال الطباعة بعد التوريد السريع */
/** باركود الصنف بعدد الكمية الموردة — من مودال «بعد التوريد» */
async function printItemBarcode(item, quantity, newSellPrice) {
  if (!item) return;
  const code = barcodeOf(item);
  if (!code) return;

  const sell = newSellPrice || IP.sellPriceOf(item);
  const payload = {
    id: item.id, name: item.name, category: item.category || '', brand: item.brand || '',
    short_code: code, sale_price: sell, sell_price: sell
  };

  if (typeof window.BarcodeGenerator?.printBarcodeLabels === 'function') {
    await window.BarcodeGenerator.printBarcodeLabels([payload], { type: 'accessory', copies: quantity, showPrice: true });
  } else if (typeof showBarcodePreviewModal === 'function') {
    showBarcodePreviewModal(payload, 'accessory');
  }
}

/** سؤال الطباعة بعد حفظ فاتورة — بسطورها */
async function offerBarcodeForLines(lines) {
  if (!lines.length) return;

  // تحديث الكتالوج الأول: الأصناف المنشأة حديثًا لازم تجيب أكوادها
  try {
    const res = await fetch(IP.url('itemsList'));
    if (res.ok) allItems = normalizeList(await res.json());
  } catch (e) { /* نكمّل بالكاش الحالي */ }

  const forBarcode = lines.map(l => {
    const item = allItems.find(a => String(a.id) === String(l.item_id));
    const sell = l.new_sell_price || (item ? IP.sellPriceOf(item) : 0);
    return {
      id: l.item_id,
      name: item?.name || 'غير معروف',
      category: item?.category || '',
      brand: item?.brand || '',
      short_code: barcodeOf(item),
      sale_price: sell, sell_price: sell,
      quantity: l.quantity
    };
  }).filter(x => x.short_code);

  if (!forBarcode.length) { showToast('مفيش أصناف ليها كود باركود', 'warning'); return false; }
  return printBarcodeBatch(forBarcode);
}

async function printBarcodeBatch(itemsForBarcode) {
  try {
    const options = typeof window.BarcodeGenerator?.showInvoiceBarcodeModal === 'function'
      ? await window.BarcodeGenerator.showInvoiceBarcodeModal(itemsForBarcode, 'accessory')
      : null;
    if (!options) return false; // اتلغى

    const labels = [];
    itemsForBarcode.forEach((item, idx) => {
      const count = (options.counts && options.counts[idx] != null) ? options.counts[idx] : (item.quantity || 1);
      for (let i = 0; i < count; i++) labels.push({ ...item });
    });

    if (labels.length && typeof window.BarcodeGenerator?.printBarcodeLabels === 'function') {
      await window.BarcodeGenerator.printBarcodeLabels(labels, {
        type: 'accessory',
        labelType: options.labelType,
        copies: options.copies,
        showPrice: options.showPrice
      });
    }
  } catch (error) {
    Logger.error('[BARCODE] Error:', error);
    showToast('فشل طباعة الباركود: ' + error.message, 'error');
  }
}

async function printQuickPurchaseBarcode(movementId) {
  const p = allPurchases.find(x => Number(x.id) === Number(movementId));
  if (!p) { showToast('لم يتم العثور على التوريد', 'error'); return; }
  const item = itemOfMovement(p);
  if (!item) { showToast('لم يتم العثور على بيانات الصنف', 'error'); return; }
  await printItemBarcode(item, IP.qtyOf(p), 0);
}
window.printQuickPurchaseBarcode = printQuickPurchaseBarcode;

async function printInvoiceBarcode(invoiceId) {
  try {
    const response = await fetch(`elos-db://purchase-invoices/${invoiceId}`);
    if (!response.ok) throw new Error('فشل جلب الفاتورة');
    const data = await response.json();
    const apiItems = data.items || [];
    if (!apiItems.length) { showToast('الفاتورة لا تحتوي على أصناف', 'warning'); return; }

    const forBarcode = apiItems.map(it => {
      const line = IP.invoiceLineFromApi(it);
      const item = allItems.find(a => String(a.id) === String(line.itemId));
      const sell = item ? IP.sellPriceOf(item) : 0;
      return {
        id: line.itemId,
        name: item?.name || IP.nameOf(it) || 'غير معروف',
        category: item?.category || '',
        brand: item?.brand || '',
        short_code: barcodeOf(item),
        sale_price: sell, sell_price: sell,
        quantity: line.quantity || 1
      };
    }).filter(x => x.short_code);

    if (!forBarcode.length) { showToast('لا توجد أصناف لها كود باركود', 'warning'); return; }
    await printBarcodeBatch(forBarcode);
  } catch (error) {
    Logger.error('[PRINT INVOICE BARCODE] Error:', error);
    showToast('فشل طباعة الباركود: ' + error.message, 'error');
  }
}
window.printInvoiceBarcode = printInvoiceBarcode;

/** 🧾 opts بتاعة buildPurchaseInvoiceHTML لفاتورة مشتريات من رد elos-db://purchase-invoices/:id.
 *  مصدر واحد للطباعة وPDF الواتساب — المورد بيستلم نفس الفاتورة المطبوعة بالحرف. */
function purchaseInvoiceOpts(inv, apiItems) {
  inv = inv || {};
  const items = (apiItems || []).map(it => {
    const line = IP.invoiceLineFromApi(it);
    const item = allItems.find(a => String(a.id) === String(line.itemId));
    return {
      name: item?.name || IP.nameOf(it) || 'غير معروف',
      details: [item?.brand, item?.category].filter(Boolean).join(' • '),
      qty: line.quantity, unitCost: line.unitCost,
      total: Number(it.total_price) || (line.quantity * line.unitCost)
    };
  });
  const d = new Date(inv.invoice_date || inv.created_at || Date.now());
  const validD = Number.isFinite(d.getTime()) ? d : new Date();
  return {
    invoiceNumber: inv.invoice_number || '',
    dateStr: validD.toLocaleDateString('ar-EG-u-nu-latn'),
    partyLabel: 'المورد',
    partyName: supplierNameOf(inv.supplier_id) || inv.supplier_name || '',
    items,
    total: Number(inv.total_amount) || items.reduce((s, i) => s + i.total, 0),
    paid: Number(inv.paid_amount) || 0,
    paymentMethod: IP_PAY_LABELS[inv.payment_method] || inv.payment_method || 'كاش',
    notes: inv.notes || '',
    userName: inv.user_name || inv.created_by || ''
  };
}

/** 🖨️ طباعة فاتورة المشتريات — حراري أو A4 حسب «مقاس ورق فاتورة البيع» (buildPurchaseInvoiceHTML
 *  بيختار لوحده). عرض/طباعة بس، مفيش أي تعديل. الاسم فاضل A4 عشان أزرار القوايم القديمة. */
async function printPurchaseInvoiceA4(invoiceId) {
  try {
    if (typeof window.buildPurchaseInvoiceHTML !== 'function' || typeof window.printReceiptHTML !== 'function') {
      showToast('الطباعة غير متاحة في الصفحة دي', 'warning'); return;
    }
    const response = await fetch(`elos-db://purchase-invoices/${invoiceId}`);
    if (!response.ok) throw new Error('فشل جلب الفاتورة');
    const data = await response.json();
    const inv = data.invoice || {};
    const apiItems = data.items || [];
    if (!apiItems.length) { showToast('الفاتورة لا تحتوي على أصناف', 'warning'); return; }

    const html = window.buildPurchaseInvoiceHTML(purchaseInvoiceOpts(inv, apiItems));
    window.printReceiptHTML(html, '🖨️ تم إرسال فاتورة المشتريات للطباعة');
  } catch (error) {
    Logger.error('[PRINT PURCHASE INVOICE] Error:', error);
    showToast('فشل طباعة الفاتورة: ' + error.message, 'error');
  }
}
window.printPurchaseInvoiceA4 = printPurchaseInvoiceA4;

const IP_PAY_LABELS = { cash: 'كاش', card: 'بطاقة', transfer: 'تحويل', bank: 'حساب بنكي', mobile_wallet: 'محفظة إلكترونية', deferred: 'آجل' };
function ipPaperLabel() {
  try { return JSON.parse(localStorage.getItem('appSettings') || '{}').posInvoicePaper === 'a4' ? 'ورق A4' : 'طابعة حرارية'; }
  catch (_) { return 'طابعة حرارية'; }
}

/**
 * 🧾 بعد التوريد: مودال واحد فيه «طباعة الفاتورة» + «طباعة الباركود»
 * (js/post-purchase-actions.js) بدل سؤالين ورا بعض — وبيفضل مفتوح بعد الطباعة
 * لحد ما المستخدم يقفله، عشان يقدر يطبع التانية كمان.
 */
async function openPostPurchaseActions({ partyName, count, total, printInvoice, sendWhatsApp, waHint, printBarcode, barcodeHint }) {
  const actions = [];
  if (printInvoice && typeof window.buildPurchaseInvoiceHTML === 'function') {
    actions.push({ icon: '🧾', label: 'طباعة فاتورة المشتريات', hint: ipPaperLabel(), doneText: '✓ اتبعتت للطباعة', run: printInvoice });
  }
  // 💬 زرار بس (مفيش إرسال تلقائي) — المستدعي بيبعته بس لو المورد له رقم.
  //    run بيرجّع false لو مااتبعتش (مكرر/مقفول) فمانعلّمش «تم»؛ المودال بيفضل مفتوح
  if (sendWhatsApp && typeof window.elosSendWhatsApp === 'function') {
    actions.push({ icon: '💬', label: 'إرسال الفاتورة واتساب', hint: waHint || '', doneText: '✓ اتبعتت',
      run: async () => ((await sendWhatsApp()) ? undefined : false) });
  }
  if (printBarcode) actions.push({ icon: '🏷️', label: 'طباعة الباركود', hint: barcodeHint || '', run: printBarcode });
  if (!actions.length || !window.ElosPostPurchase) return;
  await window.ElosPostPurchase.open({
    title: '✅ تم التوريد',
    lines: [partyName ? `🏪 ${partyName}` : '', `📦 ${ipNum(count)} ${count === 1 ? 'صنف' : 'أصناف'} • الإجمالي ${ipMoneyCur(total)}`],
    actions
  });
}

/** opts فاتورة التوريد السريع (صنف واحد من غير رقم فاتورة) من البيانات اللي في إيدنا —
 *  بتتحسب مرة واحدة فالطباعة وواتساب في مودال «تم التوريد» نفس الفاتورة (نفس الوقت كمان) */
function quickSupplyInvoiceOpts(o) {
  const d = new Date();
  const items = [{ name: o.name, details: o.details || '', qty: o.qty, unitCost: o.unitCost, total: o.qty * o.unitCost }];
  if (o.fees > 0) items.push({ name: 'رسوم إضافية', details: '', qty: 1, unitCost: o.fees, total: o.fees });
  return {
    invoiceNumber: o.invoiceNumber || '',
    dateStr: d.toLocaleDateString('ar-EG-u-nu-latn'),
    timeStr: d.toLocaleTimeString('ar-EG-u-nu-latn', { hour: '2-digit', minute: '2-digit' }),
    partyLabel: 'المورد', partyName: o.partyName || '',
    items, total: o.total, paid: o.paid,
    paymentMethod: o.total > 0 && o.paid <= 0.004 ? 'آجل' : (IP_PAY_LABELS[o.method] || o.method || 'كاش'),
    notes: o.notes || ''
  };
}
function printQuickSupplyInvoice(opts) {
  window.printReceiptHTML(window.buildPurchaseInvoiceHTML(opts), '🖨️ تم إرسال فاتورة المشتريات للطباعة');
}

// ═════════════════════════════════════════════════════════════
// 📋 مودال التفاصيل
// ═════════════════════════════════════════════════════════════
function showPurchaseDetails(movementId) {
  const p = allPurchases.find(x => Number(x.id) === Number(movementId));
  if (!p) { showToast('لم يتم العثور على التوريد', 'error'); return; }

  const item = itemOfMovement(p);
  const extra = item ? IP.infoExtraOf(item) : [];
  const notes = p.notes || p.note || '';

  showDetailsModal('تفاصيل التوريد', `
    <div class="details-section">
      <div class="details-header"><i data-lucide="${IP.cfg.icon}"></i><span>توريد سريع</span>
        <span class="wh-badge wh-badge--info ip-detail-id">#${Number(p.id)}</span></div>
      <div class="details-grid">
        <div class="detail-box highlight"><span class="detail-label">${escapeHtml(IP.cfg.itemWord)}</span>
          <span class="detail-value large">${escapeHtml(IP.nameOf(p) || item?.name || 'غير معروف')}</span></div>
        <div class="detail-box"><span class="detail-label">الفئة</span><span class="detail-value">${escapeHtml(item?.category || '-')}</span></div>
        ${extra.map(x => `<div class="detail-box"><span class="detail-label">${escapeHtml(x.label)}</span><span class="detail-value">${escapeHtml(x.value)}</span></div>`).join('')}
        <div class="detail-box"><span class="detail-label">الباركود</span><span class="detail-value led-ref">${escapeHtml(barcodeOf(item) || '-')}</span></div>
      </div>
    </div>

    <div class="details-section">
      <div class="details-header"><i data-lucide="bar-chart-3"></i><span>تفاصيل العملية</span></div>
      <div class="details-grid">
        <div class="detail-box"><span class="detail-label">الكمية</span><span class="detail-value large text-accent">${ipNum(IP.qtyOf(p))}</span></div>
        <div class="detail-box"><span class="detail-label">سعر الوحدة</span><span class="detail-value">${ipMoneyCur(IP.costOf(p))}</span></div>
        <div class="detail-box success-box"><span class="detail-label">الإجمالي</span><span class="detail-value large text-success">${ipMoneyCur(IP.lineTotalOf(p))}</span></div>
        <div class="detail-box"><span class="detail-label">المخزون قبل</span><span class="detail-value">${p.quantity_before != null ? ipNum(p.quantity_before) : '-'}</span></div>
        <div class="detail-box"><span class="detail-label">المخزون بعد</span><span class="detail-value text-success">${p.quantity_after != null ? ipNum(p.quantity_after) : '-'}</span></div>
        <div class="detail-box"><span class="detail-label">الحالة</span><span class="detail-value">${statusBadge(p.status === 'returned')}</span></div>
      </div>
    </div>

    <div class="details-section">
      <div class="details-header"><i data-lucide="info"></i><span>معلومات إضافية</span></div>
      <div class="details-grid">
        <div class="detail-box"><span class="detail-label">التاريخ</span><span class="detail-value">${ipDate(p.created_at, true)}</span></div>
        <div class="detail-box"><span class="detail-label">المورد</span><span class="detail-value">${escapeHtml(supplierNameOf(p.supplier_id) || 'غير محدد')}</span></div>
        <div class="detail-box"><span class="detail-label">بواسطة</span><span class="detail-value">${escapeHtml(p.user_name || p.created_by_name || 'النظام')}</span></div>
      </div>
      ${notes ? `<div class="detail-notes"><span class="detail-label">ملاحظات:</span> ${escapeHtml(notes)}</div>` : ''}
    </div>
  `);
}
window.showPurchaseDetails = showPurchaseDetails;

function showDetailsModal(title, content) {
  let modal = document.getElementById('detailsModal');
  if (!modal) {
    modal = document.createElement('div');
    modal.id = 'detailsModal';
    modal.className = 'modal-overlay';
    modal.innerHTML = `
      <div class="modal details-modal">
        <div class="modal-header">
          <div class="modal-title" id="detailsModalTitle"></div>
          <button class="modal-close" onclick="closeDetailsModal()">✕</button>
        </div>
        <div class="modal-body" id="detailsModalBody"></div>
        <div class="modal-footer">
          <button class="btn-modal btn-cancel" onclick="closeDetailsModal()">إغلاق</button>
        </div>
      </div>`;
    document.body.appendChild(modal);
    modal.addEventListener('mousedown', (e) => { if (e.target === modal) closeDetailsModal(); });
  }

  document.getElementById('detailsModalTitle').textContent = title;
  document.getElementById('detailsModalBody').innerHTML = content;

  modal.classList.remove('active');
  void modal.offsetHeight;
  modal.classList.add('active');
  document.body.style.overflow = 'hidden';
  if (window.lucide?.createIcons) window.lucide.createIcons();
}

function closeDetailsModal() {
  const modal = document.getElementById('detailsModal');
  if (!modal) return;
  modal.classList.remove('active');
  document.body.style.overflow = '';
  modal.style.pointerEvents = 'none';
  setTimeout(() => { modal.style.pointerEvents = ''; }, 350);
}
window.closeDetailsModal = closeDetailsModal;

// ═════════════════════════════════════════════════════════════
// ↩️ المرتجع — **فلو واحد** (المتعدد) للفواتير والتوريد السريع
// ─────────────────────────────────────────────────────────────
// الصفحة القديمة كان فيها **فلوين مستقلين**: مودال متبني بالـJS لحركة
// واحدة (بجسم `movement_id`)، ومودال HTML متعدد الأصناف. الاتنين بيلمسوا
// نفس الأرصدة بمنطق تسوية مختلف، وواحد منهم كان بيتنادى من زرار الصف
// والتاني من زرار الهيدر — فنفس العملية كان ليها سلوكين.
// المتعدد هو الأكمل: بيتعامل مع الفواتير كمان، وبيحسب المتبقي بعد
// المرتجعات السابقة، وفيه اختيار محفظة الاسترداد.
// زرار الصف دلوقتي بيفتح **نفس** الفلو ويقفز على تفاصيل التوريد ده.
// ═════════════════════════════════════════════════════════════
let selectedPurchaseForReturn = null;
let selectedReturnItems = [];

function openReturnModal() {
  const modal = document.getElementById('returnModal');
  if (!modal) return;

  selectedPurchaseForReturn = null;
  selectedReturnItems = [];

  const search = document.getElementById('returnSearchSection');
  const details = document.getElementById('returnDetailsSection');
  if (search) search.style.display = 'block';
  if (details) details.style.display = 'none';
  const searchInput = document.getElementById('returnSearchInput');
  if (searchInput) searchInput.value = '';
  const confirmBtn = document.getElementById('confirmReturnBtn');
  if (confirmBtn) confirmBtn.disabled = true;

  loadRecentPurchasesForReturn();

  modal.classList.remove('active');
  void modal.offsetHeight;
  modal.classList.add('active');
  document.body.style.overflow = 'hidden';

  setTimeout(() => document.getElementById('returnSearchInput')?.focus(), 100);
}
window.openReturnModal = openReturnModal;

/** فتح المرتجع مباشرة على توريد/فاتورة معيّنة (من زرار الصف) */
async function openReturnFor(type, id) {
  openReturnModal();
  await selectPurchaseForReturn(type, id);
}
window.openReturnFor = openReturnFor;

function closeReturnModal() {
  const modal = document.getElementById('returnModal');
  if (!modal) return;
  modal.classList.remove('active');
  document.body.style.overflow = '';
  modal.style.pointerEvents = 'none';
  setTimeout(() => { modal.style.pointerEvents = ''; }, 350);
  selectedPurchaseForReturn = null;
  selectedReturnItems = [];
}
window.closeReturnModal = closeReturnModal;

/** قايمة التوريدات القابلة للإرجاع — فواتير + توريد سريع */
function returnableList(query) {
  const q = String(query || '').trim().toLowerCase();
  const out = [];

  allInvoices
    .filter(inv => inv.status !== 'cancelled' && inv.status !== 'returned')
    .forEach(inv => {
      const supplierName = supplierNameOf(inv.supplier_id) || '-';
      if (q && !`${inv.invoice_number || ''} ${supplierName}`.toLowerCase().includes(q)) return;
      out.push({
        id: inv.id, type: 'invoice',
        number: inv.invoice_number || `INV-${inv.id}`,
        date: inv.invoice_date || inv.created_at,
        supplier_name: supplierName,
        total: parseFloat(inv.total_amount) || 0,
        sub: `${ipNum(inv.items_count || 0)} صنف`
      });
    });

  allPurchases
    .filter(p => p.status !== 'returned')
    .forEach(p => {
      const item = itemOfMovement(p);
      const supplierName = supplierNameOf(p.supplier_id) || '-';
      const name = IP.nameOf(p) || item?.name || 'غير معروف';
      if (q && !`${name} ${supplierName} ${p.id}`.toLowerCase().includes(q)) return;
      out.push({
        id: p.id, type: 'quick',
        number: `QP-${p.id}`,
        date: p.created_at,
        supplier_name: supplierName,
        total: IP.lineTotalOf(p),
        sub: `${escapeHtml(name)} • ${ipNum(IP.qtyOf(p))} قطعة`
      });
    });

  return out.sort((a, b) => new Date(b.date) - new Date(a.date));
}

function loadRecentPurchasesForReturn() {
  renderReturnPurchasesList(returnableList('').slice(0, 20));
}

function searchPurchasesForReturn(query) {
  const q = String(query || '').trim();
  renderReturnPurchasesList(q ? returnableList(q) : returnableList('').slice(0, 20));
}
window.searchPurchasesForReturn = searchPurchasesForReturn;

function renderReturnPurchasesList(purchases) {
  const list = document.getElementById('returnPurchasesList');
  if (!list) return;

  if (!purchases.length) {
    list.innerHTML = '<div class="wh-empty"><div class="wh-empty-title">لا توجد نتائج</div></div>';
    return;
  }

  list.innerHTML = purchases.map(p => `
    <div class="return-purchase-item" onclick="selectPurchaseForReturn('${p.type}', ${p.id})">
      <div class="purchase-info">
        <div class="ip-return-head">
          <span class="ip-return-num">${escapeHtml(p.number)}</span>
          <span class="purchase-type ${p.type === 'invoice' ? 'type-invoice' : 'type-quick'}">${p.type === 'invoice' ? 'فاتورة' : 'توريد سريع'}</span>
        </div>
        <div class="purchase-date">${ipDate(p.date)} • ${escapeHtml(p.supplier_name)} • ${p.sub}</div>
      </div>
      <div class="purchase-amount">${ipMoneyCur(p.total)}</div>
    </div>`).join('');
}

/**
 * الكمية المرتجعة سابقًا لصنف في توريد/فاتورة معيّنة.
 * ⚠️ من غير الحساب ده ممكن نفس السطر يترجّع مرتين ويتخصم من دين المورد
 * مرتين — الحارس السيرفري موجود للتوريد السريع بس.
 */
function returnedQtyFor(refId, itemId) {
  return (allReturns || [])
    .filter(r => String(r.reference_id) === String(refId) && String(IP.itemIdOf(r)) === String(itemId))
    .reduce((sum, r) => sum + IP.returnRowQty(r), 0);
}

async function selectPurchaseForReturn(type, id) {
  selectedReturnItems = [];
  await loadReturns();   // أحدث مرتجعات — الحساب مبني عليها

  if (type === 'invoice') {
    try {
      const response = await fetch(`elos-db://purchase-invoices/${id}`);
      if (!response.ok) throw new Error('فشل جلب الفاتورة');
      const data = await response.json();

      const mapped = (data.items || []).map(it => {
        const line = IP.invoiceLineFromApi(it);
        const item = allItems.find(a => String(a.id) === String(line.itemId));
        const returnedQty = returnedQtyFor(id, line.itemId);
        const remaining = Math.max(0, line.quantity - returnedQty);
        return {
          item_id: line.id,
          itemId: line.itemId,
          name: item?.name || IP.nameOf(it) || 'غير معروف',
          quantity: remaining,
          max_quantity: remaining,
          original_quantity: line.quantity,
          returned_quantity: returnedQty,
          unitCost: line.unitCost,
          total: remaining * line.unitCost
        };
      });
      const lines = mapped.filter(l => l.itemId && l.max_quantity > 0);

      if (!lines.length) { showToast('⚠️ تم إرجاع جميع أصناف الفاتورة دي مسبقاً', 'warning'); return; }

      selectedPurchaseForReturn = {
        type: 'invoice',
        id: data.invoice.id,
        number: data.invoice.invoice_number,
        date: data.invoice.invoice_date || data.invoice.created_at,
        supplier_id: data.invoice.supplier_id,
        supplier_name: supplierNameOf(data.invoice.supplier_id) || '-',
        total: parseFloat(data.invoice.total_amount) || 0,
        // المدفوع على الفاتورة نفسها + قيمة المرتجعات السابقة منها (كل السطور، حتى اللي رجعت بالكامل)
        paid: parseFloat(data.invoice.paid_amount) || 0,
        prior_returned: mapped.reduce((sum, l) => sum + (l.returned_quantity || 0) * l.unitCost, 0),
        items: lines
      };
    } catch (error) {
      Logger.error('[RETURN] invoice load failed:', error);
      showToast('فشل تحميل تفاصيل الفاتورة', 'error');
      return;
    }
  } else {
    const p = allPurchases.find(x => Number(x.id) === Number(id));
    if (!p) { showToast('التوريد غير موجود', 'error'); return; }

    const itemId = IP.itemIdOf(p);
    const originalQty = IP.qtyOf(p);
    const returnedQty = returnedQtyFor(id, itemId);
    const remaining = Math.max(0, originalQty - returnedQty);
    if (remaining === 0) { showToast('⚠️ تم إرجاع التوريد ده بالكامل مسبقاً', 'warning'); return; }

    const item = itemOfMovement(p);
    const unitCost = IP.costOf(p);
    selectedPurchaseForReturn = {
      type: 'quick',
      id: p.id,
      number: `QP-${p.id}`,
      date: p.created_at,
      supplier_id: p.supplier_id,
      supplier_name: supplierNameOf(p.supplier_id) || '-',
      total: p.ledger_total != null ? (Number(p.ledger_total) || 0) : IP.lineTotalOf(p),
      paid: quickPaidOf(p),
      prior_returned: returnedQty * unitCost,
      items: [{
        item_id: p.id,
        itemId: itemId,
        name: IP.nameOf(p) || item?.name || 'غير معروف',
        quantity: remaining,
        max_quantity: remaining,
        original_quantity: originalQty,
        returned_quantity: returnedQty,
        unitCost: unitCost,
        total: remaining * unitCost
      }]
    };
  }

  showReturnDetails();
}
window.selectPurchaseForReturn = selectPurchaseForReturn;

function showReturnDetails() {
  const searchSection = document.getElementById('returnSearchSection');
  const detailsSection = document.getElementById('returnDetailsSection');
  if (searchSection) searchSection.style.display = 'none';
  if (detailsSection) detailsSection.style.display = 'block';

  const info = document.getElementById('returnPurchaseInfo');
  if (info) {
    info.innerHTML = `
      <div class="info-row"><span>رقم التوريد:</span><span><strong>${escapeHtml(selectedPurchaseForReturn.number)}</strong></span></div>
      <div class="info-row"><span>النوع:</span><span>${selectedPurchaseForReturn.type === 'invoice' ? 'فاتورة توريد' : 'توريد سريع'}</span></div>
      <div class="info-row"><span>التاريخ:</span><span>${ipDate(selectedPurchaseForReturn.date)}</span></div>
      <div class="info-row"><span>المورد:</span><span>${escapeHtml(selectedPurchaseForReturn.supplier_name)}</span></div>
      <div class="info-row"><span>الإجمالي:</span><span class="ip-strong-accent">${ipMoneyCur(selectedPurchaseForReturn.total)}</span></div>`;
  }

  const itemsList = document.getElementById('returnItemsList');
  if (itemsList) {
    itemsList.innerHTML = selectedPurchaseForReturn.items.map((line, index) => {
      const qtyInfo = line.returned_quantity > 0
        ? `<span class="ip-qty-warn">أصلي: ${ipNum(line.original_quantity)} | مرتجع: ${ipNum(line.returned_quantity)} | متبقي: ${ipNum(line.max_quantity)}</span>`
        : `<span class="item-details">الكمية المتاحة: ${ipNum(line.max_quantity)}</span>`;
      return `
        <div class="return-item" id="returnItem-${index}">
          <input type="checkbox" id="returnItemCheck-${index}" onchange="toggleReturnItemSelection(${index})">
          <div class="item-info">
            <div class="item-name">${escapeHtml(line.name)}</div>
            <div class="item-details">سعر الوحدة: ${ipMoneyCur(line.unitCost)}</div>
            <div class="item-details">${qtyInfo}</div>
          </div>
          <input type="number" class="item-quantity" id="returnItemQty-${index}" value="${line.quantity}" min="1" max="${line.max_quantity}"
                 onchange="updateReturnItemQuantity(${index}, this.value)" title="الحد الأقصى: ${line.max_quantity}">
          <div class="item-total" id="returnItemTotal-${index}">${ipMoneyCur(line.total)}</div>
        </div>`;
    }).join('');
  }

  const selectAll = document.getElementById('selectAllReturnItems');
  if (selectAll) selectAll.checked = false;

  const settle = document.getElementById('balanceSettlementSection');
  if (settle) settle.style.display = 'none';   // عشان الاختيار الافتراضي يتحدد من جديد للفاتورة دي

  // توريد سريع = سطر واحد → نختاره تلقائي عشان المستخدم مايعملش خطوة زيادة
  if (selectedPurchaseForReturn.items.length === 1) {
    const cb = document.getElementById('returnItemCheck-0');
    if (cb) { cb.checked = true; toggleReturnItemSelection(0); }
  }

  updateReturnSummaryDisplay();
}

function backToReturnList() {
  const searchSection = document.getElementById('returnSearchSection');
  const detailsSection = document.getElementById('returnDetailsSection');
  if (searchSection) searchSection.style.display = 'block';
  if (detailsSection) detailsSection.style.display = 'none';
  selectedPurchaseForReturn = null;
  selectedReturnItems = [];
  const confirmBtn = document.getElementById('confirmReturnBtn');
  if (confirmBtn) confirmBtn.disabled = true;
}
window.backToReturnList = backToReturnList;

function toggleReturnItemSelection(index) {
  const checkbox = document.getElementById(`returnItemCheck-${index}`);
  const itemEl = document.getElementById(`returnItem-${index}`);
  const line = selectedPurchaseForReturn?.items[index];
  if (!checkbox || !line) return;

  if (checkbox.checked) {
    itemEl?.classList.add('selected');
    const qty = parseInt(document.getElementById(`returnItemQty-${index}`)?.value) || line.quantity;
    selectedReturnItems.push({
      index,
      item_id: line.item_id,
      itemId: line.itemId,
      name: line.name,
      quantity: qty,
      max_quantity: line.max_quantity,
      unitCost: line.unitCost,
      total: qty * line.unitCost
    });
  } else {
    itemEl?.classList.remove('selected');
    selectedReturnItems = selectedReturnItems.filter(i => i.index !== index);
  }

  updateReturnSummaryDisplay();
}
window.toggleReturnItemSelection = toggleReturnItemSelection;

function toggleSelectAllReturnItems(checked) {
  (selectedPurchaseForReturn?.items || []).forEach((line, index) => {
    const checkbox = document.getElementById(`returnItemCheck-${index}`);
    if (checkbox && checkbox.checked !== checked) {
      checkbox.checked = checked;
      toggleReturnItemSelection(index);
    }
  });
}
window.toggleSelectAllReturnItems = toggleSelectAllReturnItems;

function updateReturnItemQuantity(index, value) {
  const line = selectedPurchaseForReturn?.items[index];
  if (!line) return;
  const qty = Math.max(1, Math.min(parseInt(value) || 1, line.max_quantity));
  const total = qty * line.unitCost;

  const qtyEl = document.getElementById(`returnItemQty-${index}`);
  if (qtyEl) qtyEl.value = qty;
  const totalEl = document.getElementById(`returnItemTotal-${index}`);
  if (totalEl) totalEl.textContent = ipMoneyCur(total);

  const selected = selectedReturnItems.find(i => i.index === index);
  if (selected) {
    selected.quantity = qty;
    selected.total = total;
    updateReturnSummaryDisplay();
  }
}
window.updateReturnItemQuantity = updateReturnItemQuantity;

/** المدفوع على توريد سريع: الآجل صفر، وإلا paid_amount (قطع الصيانة بتيجي محسوبة من السيرفر) */
function quickPaidOf(p) {
  if (p.payment_method === 'deferred') return 0;
  if (p.paid_amount != null) return Number(p.paid_amount) || 0;
  return IP.lineTotalOf(p);   // مفيش بيانات دفع = شراء نقدي
}

/**
 * نفس قاعدة السيرفر (db/supplier-return.js): المرتجع يخصم من **الآجل المتبقي على
 * نفس الفاتورة** الأول، والباقي بس هو اللي كان مدفوع فعلاً ويستاهل استرداد.
 * فاتورة آجل بالكامل → كله يخصم من حساب المورد ومفيش فلوس بترجع للخزنة.
 */
function returnSplit(src, refund) {
  const r2 = (n) => elosRound((Number(n) || 0));
  const unpaidLeft = Math.max(0, r2((src.total || 0) - (src.paid || 0) - (src.prior_returned || 0)));
  const debtPart = r2(Math.min(refund, unpaidLeft));
  return { unpaidLeft, debtPart, cashPart: r2(refund - debtPart) };
}

function updateReturnSummaryDisplay() {
  const count = selectedReturnItems.length;
  const totalQty = selectedReturnItems.reduce((s, i) => s + i.quantity, 0);
  const totalAmount = selectedReturnItems.reduce((s, i) => s + i.total, 0);

  const set = (id, v) => { const el = document.getElementById(id); if (el) el.textContent = v; };
  set('selectedItemsCount', ipNum(count));
  set('selectedItemsQuantity', ipNum(totalQty));
  set('returnTotalAmount', ipMoneyCur(totalAmount));

  const confirmBtn = document.getElementById('confirmReturnBtn');
  if (confirmBtn) confirmBtn.disabled = count === 0;

  const settlementSection = document.getElementById('balanceSettlementSection');
  const normalRefundSection = document.getElementById('normalRefundSection');
  const debtOnlySection = document.getElementById('returnDebtOnlySection');
  if (!settlementSection) return;
  const show = (el, on) => { if (el) el.style.display = on ? 'block' : 'none'; };

  const src = selectedPurchaseForReturn;
  const supplierId = src?.supplier_id;
  if (!src || !supplierId) {
    // شراء نقدي من غير مورد: المبلغ كله كاش — الاختيار الوحيد يرجع للخزنة ولا لأ
    show(settlementSection, false); show(debtOnlySection, false); show(normalRefundSection, true);
    return;
  }
  show(normalRefundSection, false);
  if (totalAmount <= 0) { show(settlementSection, false); show(debtOnlySection, false); return; }

  const split = returnSplit(src, totalAmount);
  if (split.cashPart <= 0) {
    // كله من الآجل → يخصم من حساب المورد، مفيش خيارات
    set('debtOnlyPaid', ipMoneyCur(src.paid));
    set('debtOnlyUnpaid', ipMoneyCur(split.unpaidLeft));
    set('debtOnlyOffset', ipMoneyCur(split.debtPart));
    show(settlementSection, false); show(debtOnlySection, true);
    return;
  }
  // جزء مدفوع فعلاً → المستخدم يختار (خصم من حساب المورد / كاش / محفظة / بنك)
  set('settlePaid', ipMoneyCur(src.paid));
  set('settleDebtPart', ipMoneyCur(split.debtPart));
  set('settleCashPart', ipMoneyCur(split.cashPart));
  const wasHidden = settlementSection.style.display === 'none';
  show(debtOnlySection, false); show(settlementSection, true);
  if (wasHidden) {
    // الافتراضي: لو لسه مدينين للمورد بما يغطّي المبلغ → خصم من حسابه (زي ما كان)، غير كده استرداد نقدي
    const balanceAfterDebt = (supplierBalanceOf(supplierId) || 0) - split.debtPart;
    const def = balanceAfterDebt >= split.cashPart - 0.005 ? 'keep_credit' : 'refund_cash';
    const radio = document.querySelector(`input[name="settlementOption"][value="${def}"]`);
    if (radio) { radio.checked = true; updateSettlementWalletsList(); }
  }
}

function toggleWalletSelection() {
  const checkbox = document.getElementById('refundToWallet');
  const section = document.getElementById('walletSelectionSection');
  if (section && checkbox) section.style.display = checkbox.checked ? 'block' : 'none';
}
window.toggleWalletSelection = toggleWalletSelection;

const RETURN_REASONS = {
  defective: 'منتج معيب',
  wrong_item: 'صنف خاطئ',
  excess: 'كمية زائدة',
  quality: 'جودة غير مقبولة',
  other: 'سبب آخر'
};

async function confirmPurchaseReturn() {
  if (!selectedPurchaseForReturn || selectedReturnItems.length === 0) {
    showToast('يرجى اختيار أصناف للإرجاع', 'warning');
    return;
  }

  const confirmBtn = document.getElementById('confirmReturnBtn');
  const reasonKey = document.getElementById('returnReason')?.value || 'other';
  const notes = (document.getElementById('returnNotes')?.value || '').trim();
  // «استرداد للخزنة» بتاع الشراء النقدي من غير مورد بس؛ مع مورد التسوية بتتحدد من
  // قسم التسوية (لو فيه جزء مدفوع) أو بتتخصم من حسابه كلها (فاتورة آجل)
  const hasSupplier = !!selectedPurchaseForReturn.supplier_id;
  const refundToWallet = !hasSupplier && document.getElementById('refundToWallet')?.checked !== false;

  let walletType = document.querySelector('input[name="refundWalletType"]:checked')?.value || 'cash';
  let walletId = null;
  if (walletType === 'mobile_wallet' || walletType === 'bank') {
    const sel = document.getElementById('refundWalletSelect');
    if (sel && sel.value) walletId = parseInt(sel.value);
  }

  let settlementOption = null;
  let settlementWalletId = null;
  const settlementSection = document.getElementById('balanceSettlementSection');
  if (hasSupplier && settlementSection && settlementSection.style.display !== 'none') {
    settlementOption = document.querySelector('input[name="settlementOption"]:checked')?.value || 'keep_credit';
    if (settlementOption === 'refund_wallet' || settlementOption === 'refund_bank') {
      const sel = document.getElementById('settlementWalletSelect');
      if (sel && sel.value) settlementWalletId = parseInt(sel.value);
    }
  }

  const totalRefund = selectedReturnItems.reduce((s, i) => s + i.total, 0);
  if (confirmBtn) confirmBtn.disabled = true;

  try {
    const response = await fetch(IP.url('purchaseReturn'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(IP.returnBody({
        refType: selectedPurchaseForReturn.type,     // 'invoice' | 'quick'
        refId: selectedPurchaseForReturn.id,
        supplierId: selectedPurchaseForReturn.supplier_id,
        lines: selectedReturnItems,
        totalRefund,
        refundToWallet,
        walletType,
        walletId,
        settlementOption,
        settlementWalletId,
        reason: RETURN_REASONS[reasonKey] || reasonKey,
        notes
      }))
    });

    const result = await response.json().catch(() => ({}));
    if (!response.ok || result.success === false) {
      throw new Error(result.error || 'حدث خطأ أثناء الإرجاع');
    }

    syncAfterWrite(syncTag('purchase-return'));
    showToast(`✅ تم إرجاع ${ipNum(selectedReturnItems.length)} صنف • ${ipMoneyCur(totalRefund)}`, 'success');

    // ⚠️ قيمة المرتجع بتتقسم على وجهتين: جزء بيخصم من دين المورد وجزء
    //    بيرجع كاش للخزنة. عرض الاتنين صريح — قبل الإصلاح الواجهة كانت
    //    بتقول «اتضاف X للخزنة» بقيمة المرتجع كلها حتى لما يكون كله
    //    اتخصم من الدين، وده كان بيطابق باج حساب مزدوج في السيرفر.
    if (result.supplierDebtOffset > 0) {
      const supplierName = supplierNameOf(selectedPurchaseForReturn?.supplier_id) || 'المورد';
      showToast(`🧾 اتخصم ${ipMoneyCur(result.supplierDebtOffset)} من حساب "${supplierName}"`, 'info');
    }
    if (result.walletRefund > 0) {
      const names = { cash: 'الكاش السائل', mobile_wallet: 'المحفظة الإلكترونية', bank: 'الحساب البنكي' };
      showToast(`💰 تم إضافة ${ipMoneyCur(result.walletRefund)} لـ${names[result.walletType || walletType] || 'الخزينة'}`, 'info');
    }
    if (result.settlementRefund > 0) {
      const msgs = {
        refund_cash: `💵 تم استرداد ${ipMoneyCur(result.settlementRefund)} نقداً`,
        refund_wallet: `📱 تم استرداد ${ipMoneyCur(result.settlementRefund)} على المحفظة`,
        refund_bank: `🏦 تم استرداد ${ipMoneyCur(result.settlementRefund)} على البنك`,
        keep_credit: `📋 تم إضافة ${ipMoneyCur(result.settlementRefund)} كرصيد دائن`
      };
      showToast(msgs[settlementOption] || `تم تسوية ${ipMoneyCur(result.settlementRefund)}`, 'success');
    }

    closeReturnModal();
    await loadSuppliers();
    await loadInitialData();
  } catch (error) {
    Logger.error('[RETURN] Error:', error);
    showToast(error.message || 'حدث خطأ في الاتصال', 'error');
  } finally {
    if (confirmBtn) confirmBtn.disabled = false;
  }
}
window.confirmPurchaseReturn = confirmPurchaseReturn;

// ═════════════════════════════════════════════════════════════
// 🗑️ الحذف — بيعكس المخزون وحركات الخزينة ورصيد المورد
// ═════════════════════════════════════════════════════════════
async function deleteQuickPurchase(movementId) {
  const p = allPurchases.find(x => Number(x.id) === Number(movementId));
  if (!p) { showToast('لم يتم العثور على التوريد', 'error'); return; }

  const name = IP.nameOf(p) || itemOfMovement(p)?.name || 'غير معروف';
  const qty = IP.qtyOf(p);

  const confirmed = await showConfirm(
    `⚠️ تأكيد حذف التوريد السريع\n\n📦 الصنف: ${name}\n🔢 الكمية: ${ipNum(qty)}\n💰 المبلغ: ${ipMoneyCur(IP.lineTotalOf(p))}\n\n❗ هيتم:\n• تقليل المخزون بـ ${ipNum(qty)} قطعة\n• عكس حركات الخزينة\n• تعديل رصيد المورد`,
    'حذف وعكس العمليات', 'إلغاء', 'danger'
  );
  if (!confirmed) return;

  try {
    const response = await fetch(IP.url('movementById', movementId), { method: 'DELETE' });
    const result = await response.json().catch(() => ({}));
    if (!response.ok || !result.success) throw new Error(result.message || result.error || 'فشل حذف التوريد');

    syncAfterWrite(syncTag('purchase-delete'));   // بيرجّع المخزون ويعكس الخزينة
    showToast(`تم حذف توريد ${name} وعكس العمليات ✓`, 'success');
    await loadSuppliers();
    await loadInitialData();
  } catch (error) {
    Logger.error('[DELETE QUICK] Error:', error);
    showToast('فشل حذف التوريد: ' + error.message, 'error');
  }
}
window.deleteQuickPurchase = deleteQuickPurchase;

async function deleteInvoice(invoiceId) {
  const invoice = allInvoices.find(inv => Number(inv.id) === Number(invoiceId));
  if (!invoice) { showToast('لم يتم العثور على الفاتورة', 'error'); return; }

  const confirmed = await showConfirm(
    `⚠️ تأكيد حذف الفاتورة\n\n📄 رقم الفاتورة: ${invoice.invoice_number}\n🏢 المورد: ${supplierNameOf(invoice.supplier_id) || 'غير محدد'}\n📦 عدد الأصناف: ${ipNum(invoice.items_count || 0)}\n💰 الإجمالي: ${ipMoneyCur(invoice.total_amount)}\n\n❗ هيتم:\n• تقليل المخزون لكل الأصناف\n• عكس حركات الخزينة\n• تعديل رصيد المورد`,
    'حذف وعكس العمليات', 'إلغاء', 'danger'
  );
  if (!confirmed) return;

  try {
    const response = await fetch(`elos-db://purchase-invoices/${invoiceId}`, { method: 'DELETE' });
    const result = await response.json().catch(() => ({}));
    if (!response.ok || !result.success) throw new Error(result.message || result.error || 'فشل حذف الفاتورة');

    syncAfterWrite(syncTag('invoice-delete'));
    showToast(`تم حذف الفاتورة ${invoice.invoice_number} وعكس العمليات ✓`, 'success');
    await loadSuppliers();
    await loadInitialData();
  } catch (error) {
    Logger.error('[DELETE INVOICE] Error:', error);
    showToast('فشل حذف الفاتورة: ' + error.message, 'error');
  }
}
window.deleteInvoice = deleteInvoice;

// ═════════════════════════════════════════════════════════════
// 🚀 التشغيل
// ═════════════════════════════════════════════════════════════
document.addEventListener('DOMContentLoaded', async () => {
  applyPageIdentity();
  initFilters();
  onPeriodChange();            // بيضبط مدى الفترة الافتراضي وبينادي applyFilters
  await loadInitialData();
  if (window.lucide?.createIcons) window.lucide.createIcons();

  // ❌ الإغلاق بالضغط على الخلفية متعطّل عمدًا لمودالات التوريد — ضغطة
  //    بالغلط برّه المودال كانت بتضيّع البيانات المدخلة. الإغلاق من (✕)
  //    أو «إلغاء» بس.
});

// أي عملية في صفحة تانية بتغيّر المخزون → نعيد التحميل بدل عرض قديم
['stock_updated', 'pos_data_updated'].forEach(evt => {
  window.addEventListener('storage', (e) => {
    if (e.key === evt) loadInitialData();
  });
});
window.addEventListener('message', (e) => {
  if (e.data?.type === 'elos:page-reshow') loadInitialData();
});

if (window.parent && window.parent !== window) {
  window.parent.postMessage({ type: 'page-ready', page: 'item-purchases' }, '*');
}

