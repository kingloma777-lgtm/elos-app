// ═══════════════════════════════════════════════════════════════
// 🚚 ELOS SUPPLIERS MANAGEMENT SYSTEM - v2.1
// ═══════════════════════════════════════════════════════════════

// Fallbacks if utils.js not loaded yet
if (!window.Logger) window.Logger = { log: () => {}, warn: () => {}, error: console.error, debug: () => {}, info: () => {} };
if (!window.fmt) window.fmt = (n, decimals = 2) => Number(n || 0).toLocaleString('en-US', { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
if (!window.escapeHtml) window.escapeHtml = (text) => { if (text === null || text === undefined) return ''; const div = document.createElement('div'); div.textContent = String(text); return div.innerHTML; };
const fmt = window.fmt;
// رمز العملة الحالي — لقيم الـ inputs اللي مبيوصلهاش مُبدِّل العملة (currency-relabel.js)
if (!window.curSym) window.curSym = () => { try { return JSON.parse(localStorage.getItem('appSettings') || '{}').currency || 'ج.م'; } catch (e) { return 'ج.م'; } };
const curSym = window.curSym;
// تطبيع رقم الواتساب حسب كود الدولة المشتق من العملة (SAR→966 السعودية، غير كده→20 مصر)
if (!window.waFormatPhone) window.waFormatPhone = function (raw) {
  if (!raw) return '';
  var d = String(raw).replace(/[^0-9]/g, '');
  if (!d) return '';
  if (String(raw).trim().charAt(0) === '+') return d;
  var intl = ['966','971','965','973','968','974','962','964','218','216','212','213','249','20'];
  for (var i = 0; i < intl.length; i++) { if (d.indexOf(intl[i]) === 0 && d.length >= intl[i].length + 7) return d; }
  var sa = false;
  try { var c = (JSON.parse(localStorage.getItem('appSettings') || '{}').currency || '').toString().toUpperCase(); sa = (c === 'SAR' || c.indexOf('ريال') !== -1 || c.indexOf('ر.س') !== -1); } catch (e) {}
  if (d.charAt(0) === '0') return (sa ? '966' : '20') + d.slice(1);
  if (sa) { if (/^5\d{8}$/.test(d)) return '966' + d; }
  else if (/^1\d{9}$/.test(d)) return '20' + d;
  return d;
};
const escapeHtml = window.escapeHtml;

let suppliers = [];
let filteredSuppliers = [];
let currentSupplierRev = 0;
let currentSupplierId = null;

// Sorting state
let currentSort = { field: 'id', direction: 'asc' };

// Pagination state (server-side)
let suppliersPage = 1;
let suppliersTotal = 0;
const SUPPLIERS_PAGE_SIZE = 50;
let suppliersSearchTimer = null;

// 🔘 فلتر الرصيد/الحالة (زي فلاتر صفحة العملاء) — بيتبعت للسيرفر
let supplierFilter = 'all';

function setSupplierFilter(filter) {
  supplierFilter = filter;
  document.querySelectorAll('.filter-btn').forEach(btn => {
    btn.classList.remove('active', 'danger', 'success');
    if (btn.dataset.filter === filter) {
      btn.classList.add('active');
      if (filter === 'debt' || filter === 'late') btn.classList.add('danger');
      if (filter === 'credit') btn.classList.add('success');
    }
  });
  loadSuppliers(1);
  if (typeof SoundFX !== 'undefined' && SoundFX.play) SoundFX.play('click');
}
window.setSupplierFilter = setSupplierFilter;

// ═══════════════════════════════════════════════════════════════
// 🔒 الصلاحيات (مطابقة لصفحة العملاء): المشاهد (viewer) قراءة فقط
// ═══════════════════════════════════════════════════════════════
function getCurrentUser() {
  try { return window.currentUser || JSON.parse(localStorage.getItem('currentUser') || 'null'); } catch (e) { return null; }
}
function isViewer() {
  const u = getCurrentUser();
  return !!(u && u.role === 'viewer');
}
function checkSupplierPermission() {
  if (isViewer()) {
    showToast('ليس لديك صلاحية لتنفيذ هذا الإجراء', 'error');
    return false;
  }
  return true;
}

// ═══════════════════════════════════════════════════════════════
// 🚀 INITIALIZATION
// ═══════════════════════════════════════════════════════════════
document.addEventListener('DOMContentLoaded', async () => {
  Logger.log('🚚 ElOs Suppliers Management System v2.1');
  
  // Setup search
  const searchInput = document.getElementById('searchInput');
  if (searchInput) {
    searchInput.addEventListener('keypress', (e) => {
      if (e.key === 'Enter') loadSuppliers(1);
    });
  }
  
  // Close modals on overlay click
  document.querySelectorAll('.modal-overlay').forEach(modal => {
    modal.addEventListener('click', (e) => {
      if (e.target === modal) {
        modal.classList.remove('active');
      }
    });
  });
  
  // Keyboard shortcuts
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      closeModal();
      closePaymentModal();
      closeHistoryModal();
    }
    if ((e.ctrlKey || e.metaKey) && shortcutKey(e) === 'n') {
      e.preventDefault();
      openAddModal();
    }
  });
  
  // Load data
  await loadSuppliers();
  await loadTodayPayments();
  
  // (كان فيه توست ترحيبي بيطلع مع كل فتحة للصفحة — ضجيج من غير معلومة)
});

// ═══════════════════════════════════════════════════════════════
// 📋 LOAD SUPPLIERS
// ═══════════════════════════════════════════════════════════════
async function loadSuppliers(page = suppliersPage) {
  try {
    suppliersPage = page < 1 ? 1 : page;
    const query = (document.getElementById('searchInput')?.value || '').trim();
    const qParam = query ? `&q=${encodeURIComponent(query)}` : '';
    const fParam = (supplierFilter && supplierFilter !== 'all') ? `&filter=${supplierFilter}` : '';
    const url = `elos-db://suppliers?page=${suppliersPage}&pageSize=${SUPPLIERS_PAGE_SIZE}&sort=${currentSort.field}&dir=${currentSort.direction}${qParam}${fParam}`;
    const response = await fetch(url);
    if (!response.ok) throw new Error(await response.text());

    const result = await response.json();
    suppliers = result.data || [];
    filteredSuppliers = suppliers; // توافق مع أي مرجع قديم

    const total = result.pagination?.total || 0;
    suppliersTotal = total;
    const countEl = document.getElementById('suppliersCount');
    if (countEl) countEl.textContent = total;

    // سطر تحت العنوان: المستخدم يعرف إيه المعروض من غير ما ينزل لآخر
    // الجدول — نفس اللي في العملاء والمصروفات.
    const sub = document.getElementById('suppliersSubtitle');
    if (sub) {
      const pg = result.pagination || {};
      const page = pg.page || 1, pages = pg.totalPages || 1;
      const from = total ? ((page - 1) * (pg.pageSize || suppliers.length) + 1) : 0;
      const to = total ? (from + suppliers.length - 1) : 0;
      sub.textContent = `${total} مورد · معروض ${from}–${to} · صفحة ${page} من ${pages}`;
    }

    renderSuppliers();
    updateStats(result.stats);
    renderSuppliersPager(result.pagination);
  } catch (error) {
    Logger.error('Load suppliers error:', error);
    showToast('فشل تحميل الموردين: ' + error.message, 'error');

    document.getElementById('suppliersTableBody').innerHTML = `
      <tr>
        <td colspan="7" class="empty-state">
          <div class="empty-state-icon">❌</div>
          <div class="empty-state-text">فشل تحميل البيانات</div>
          <button class="btn btn-ghost" onclick="loadSuppliers()" style="margin-top: 10px;">
            🔄 إعادة المحاولة
          </button>
        </td>
      </tr>
    `;
  }
}

// ═══════════════════════════════════════════════════════════════
// 🔍 FILTER SUPPLIERS (بحث من السيرفر مع debounce + رجوع للصفحة 1)
// ═══════════════════════════════════════════════════════════════
function filterSuppliers() {
  clearTimeout(suppliersSearchTimer);
  suppliersSearchTimer = setTimeout(() => { loadSuppliers(1); }, 300);
}

// ═══════════════════════════════════════════════════════════════
// 🔀 SORT TABLE (ترتيب من السيرفر)
// ═══════════════════════════════════════════════════════════════
function sortTable(field) {
  if (currentSort.field === field) {
    currentSort.direction = currentSort.direction === 'asc' ? 'desc' : 'asc';
  } else {
    currentSort.field = field;
    currentSort.direction = 'asc';
  }

  // تحديث أنماط رأس الجدول
  document.querySelectorAll('th.sortable').forEach(th => {
    th.classList.remove('asc', 'desc');
    if (th.dataset.sort === field) {
      th.classList.add(currentSort.direction);
    }
  });

  loadSuppliers(1);

  // تشغيل صوت النقر
  if (typeof SoundFX !== 'undefined' && SoundFX.play) {
    SoundFX.play('click');
  }
}

// ═══════════════════════════════════════════════════════════════
// 🔢 شريط التنقّل بين الصفحات
// ═══════════════════════════════════════════════════════════════
function renderSuppliersPager(p) {
  const el = document.getElementById('suppliersPager');
  if (!el) return;
  if (!p || p.totalPages <= 1) { el.innerHTML = ''; return; }
  el.innerHTML = `
    <button class="btn btn-sm btn-ghost" onclick="loadSuppliers(${p.page - 1})" ${p.hasPrev ? '' : 'disabled'}>◀ السابق</button>
    <span style="font-size:13px;color:var(--text-secondary);">صفحة ${p.page} من ${p.totalPages} • ${p.total} مورد</span>
    <button class="btn btn-sm btn-ghost" onclick="loadSuppliers(${p.page + 1})" ${p.hasNext ? '' : 'disabled'}>التالي ▶</button>
  `;
}
window.loadSuppliers = loadSuppliers;
window.renderSuppliersPager = renderSuppliersPager;

// ═══════════════════════════════════════════════════════════════
// 🎨 RENDER SUPPLIERS
// ═══════════════════════════════════════════════════════════════
function renderSuppliers() {
  const tbody = document.getElementById('suppliersTableBody');
  const canEditSuppliers = !isViewer(); // 🔒 المشاهد لا يرى أزرار التعديل/الحذف/السداد

  // الخادم يتولّى الترتيب والفلترة والتصفّح — نعرض الصفحة كما هي
  const sortedSuppliers = suppliers;
  const rowOffset = (suppliersPage - 1) * SUPPLIERS_PAGE_SIZE;

  if (sortedSuppliers.length === 0) {
    tbody.innerHTML = `
      <tr>
        <td colspan="7" class="empty-state">
          <div class="empty-state-icon">🚚</div>
          <div class="empty-state-text">لا يوجد موردين</div>
          <button class="btn btn-primary" onclick="openAddModal()" style="margin-top: 10px;">
            ➕ إضافة مورد جديد
          </button>
        </td>
      </tr>
    `;
    return;
  }

  tbody.innerHTML = sortedSuppliers.map((supplier, index) => {
    const balance = Number(supplier.balance) || 0;
    const initials = getInitials(supplier.name);
    
    // اتجاه رصيد المورد:
    // موجب = مستحق للمورد عندنا، سالب = مستحق لنا عند المورد.
    let balanceClass, balanceText, balanceIcon;
    if (balance > 0) {
      balanceClass = 'debt';
      balanceText = `${fmt(balance)} مستحق له`;
      balanceIcon = '🔴 ';
    } else if (balance < 0) {
      balanceClass = 'credit';
      balanceText = `${fmt(Math.abs(balance))} عليه لنا`;
      balanceIcon = '🟢 ';
    } else {
      balanceClass = 'clear';
      balanceText = 'متوازن';
      balanceIcon = '';
    }
    
    // آخر معاملة
    const lastTransaction = supplier.last_transaction || supplier.updated_at;
    const lastTxDate = lastTransaction ? formatDate(lastTransaction) : '-';
    
    return `
      <tr data-id="${supplier.id}">
        <td style="color: var(--text-secondary); font-weight: 600;">${rowOffset + index + 1}</td>
        <td>
          <div class="supplier-name">
            <div class="supplier-avatar">${escapeHtml(initials)}</div>
            <div>
              <div style="font-weight: 700;">${escapeHtml(supplier.name || '—')}</div>
              ${supplier.notes ? `<div style="font-size: 11px; color: var(--text-secondary);">${escapeHtml(truncate(supplier.notes, 30))}</div>` : ''}
            </div>
          </div>
        </td>
        <td class="phone-cell">${escapeHtml(supplier.phone || '—')}</td>
        <td class="address-cell" title="${escapeHtml(supplier.address || '')}">${escapeHtml(supplier.address || '—')}</td>
        <td>
          <span class="balance-badge ${balanceClass}">
            ${balanceIcon}${balanceText}
          </span>
        </td>
        <td style="color: var(--text-secondary); font-size: 12px;">${lastTxDate}</td>
        <td onclick="event.stopPropagation()">
          <div class="wh-row-actions">
            <button class="wh-row-btn" onclick="showHistory(${supplier.id})" title="كشف حساب" aria-label="كشف حساب">
              <i data-lucide="file-text"></i>
            </button>
            ${canEditSuppliers && balance > 0 ? `
            <button class="wh-row-btn" onclick="openPaymentModal(${supplier.id})" title="سداد دفعة" aria-label="سداد دفعة">
              <i data-lucide="hand-coins"></i>
            </button>
            ` : ''}
            <div class="wh-menu">
              <button class="wh-row-btn" onclick="toggleWhRowMenu(event)" title="إجراءات أكتر" aria-label="إجراءات أكتر">
                <i data-lucide="more-horizontal"></i>
              </button>
              <div class="wh-menu-list">
                <button class="wh-menu-item" onclick="closeWhRowMenus(); showSupplierSalesReport(${supplier.id})">
                  <i data-lucide="bar-chart-3"></i><span>كشف مبيعات</span>
                </button>
                ${canEditSuppliers ? `
                <button class="wh-menu-item" onclick="closeWhRowMenus(); editSupplier(${supplier.id})">
                  <i data-lucide="pencil"></i><span>تعديل البيانات</span>
                </button>
                <button class="wh-menu-item" onclick="closeWhRowMenus(); deleteSupplier(${supplier.id})">
                  <i data-lucide="trash-2"></i><span>حذف المورد</span>
                </button>
                ` : ''}
              </div>
            </div>
          </div>
        </td>
      </tr>
    `;
  }).join('');

  // ✅ ترقية الإيموجي لأيقونات Lucide (يتدهور بأمان للإيموجي لو Lucide غير محمّل)
  if (window.LucideInit) window.LucideInit.autoReplaceEmojis(tbody);
}

// ═══════════════════════════════════════════════════════════════
// 📊 UPDATE STATS
// ═══════════════════════════════════════════════════════════════
function updateStats(stats) {
  // الإحصائيات تأتي من السيرفر (على كامل المجموعة المفلترة وليس الصفحة الحالية)
  if (!stats) return;
  const totalSuppliers = stats.total_suppliers || 0;
  const totalDebt = stats.total_debt || 0;
  // 💰 «لنا عندهم» — فلوس المحل عند الموردين (أرصدة سالبة)
  const totalCredit = stats.total_credit || 0;

  const elTotal = document.getElementById('statTotalSuppliers');
  const elDebt = document.getElementById('statTotalDebt');
  const elCredit = document.getElementById('statTotalCredit');
  if (elTotal) elTotal.textContent = totalSuppliers;
  if (elDebt) elDebt.textContent = fmt(totalDebt);
  if (elCredit) elCredit.textContent = fmt(totalCredit);
}

async function loadTodayPayments() {
  try {
    // كان toISOString (UTC) — والسيرفر بيقارن بـdate(created_at,'localtime')،
    // فسداد الفجر كان بيتحسب على امبارح والكارت يفضل صفر.
    const today = localDateStr();
    const response = await fetch(`elos-db://supplier-payments?date=${today}`);
    
    if (response.ok) {
      const payments = await response.json();
      const totalToday = Array.isArray(payments) 
        ? payments.reduce((sum, p) => sum + (Number(p.amount) || 0), 0)
        : 0;
      document.getElementById('statPaidToday').textContent = fmt(totalToday);
    }
  } catch (e) {
    Logger.log('No payments API or error:', e);
    document.getElementById('statPaidToday').textContent = '0.00';
  }
}

// ═══════════════════════════════════════════════════════════════
// 🪟 MODAL MANAGEMENT
// ═══════════════════════════════════════════════════════════════
function openAddModal() {
  if (!checkSupplierPermission()) return;
  currentSupplierId = null;
  document.getElementById('supplierForm').reset();
  document.getElementById('supplierId').value = '';
  currentSupplierRev = 0;
  document.getElementById('supplierBalance').value = '0';
  document.getElementById('balanceGroup').style.display = 'block';
  document.getElementById('modalTitle').innerHTML = '<span>➕</span><span class="arabic-text">إضافة مورد جديد</span>';
  document.getElementById('supplierModal').classList.add('active');
  document.getElementById('supplierName').focus();
}

function closeModal() {
  document.getElementById('supplierModal').classList.remove('active');
  document.getElementById('supplierForm').reset();
  document.getElementById('balanceGroup').style.display = 'block';
  currentSupplierId = null;
}

async function openPaymentModal(supplierId) {
  if (!checkSupplierPermission()) return;
  const supplier = suppliers.find(s => s.id === supplierId);
  if (!supplier) {
    showToast('المورد غير موجود', 'error');
    return;
  }

  currentSupplierId = supplierId;
  document.getElementById('paymentSupplierId').value = supplier.id;
  document.getElementById('paymentSupplierName').value = supplier.name;
  document.getElementById('paymentCurrentBalance').value = fmt(supplier.balance) + ' ' + curSym();
  document.getElementById('paymentAmount').value = '';
  document.getElementById('paymentMethod').value = 'cash';
  document.getElementById('paymentNotes').value = '';
  document.getElementById('remainingAfterPayment').style.display = 'none';

  // ✅ تحميل المحافظ وتحديث القائمة
  await loadPaymentWallets();
  await updateSupplierPaymentWalletsList();

  document.getElementById('paymentModal').classList.add('active');
  document.getElementById('paymentAmount').focus();
}

let paymentWallets = []; // ✅ المحافظ الفعلية من قاعدة البيانات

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

// ✅ تحديث قائمة المحافظ حسب النوع
async function updateSupplierPaymentWalletsList() {
  const walletTypeSelect = document.getElementById('paymentMethod');
  const walletSelectGroup = document.getElementById('supplierPaymentWalletSelectGroup');
  const walletSelect = document.getElementById('supplierPaymentWalletSelect');
  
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
    updateSupplierPaymentWalletBalance();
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
  
  updateSupplierPaymentWalletBalance();
}
window.updateSupplierPaymentWalletsList = updateSupplierPaymentWalletsList;

// دالة تحديث رصيد المحفظة المختارة
async function updateSupplierPaymentWalletBalance() {
  const walletType = document.getElementById('paymentMethod').value;
  const walletSelect = document.getElementById('supplierPaymentWalletSelect');
  const balanceInput = document.getElementById('paymentWalletBalance');

  try {
    const res = await fetch('elos-db://safe-balance');
    if (res.ok) {
      const data = await res.json();
      
      let balance = 0;
      
      // ✅ إذا كان هناك محفظة محددة (wallet_id)
      if (walletSelect && walletSelect.value && data.wallets && Array.isArray(data.wallets)) {
        const walletId = parseInt(walletSelect.value);
        const wallet = data.wallets.find(w => w.id == walletId);
        if (wallet) {
          balance = Number(wallet.balance || 0);
        }
      } else {
        // استخدام الرصيد المجمع حسب النوع (للتوافق العكسي)
        if (data.wallets && Array.isArray(data.wallets)) {
          data.wallets.forEach(w => {
            if (w.type === walletType) balance += Number(w.balance || 0);
          });
        } else if (data.wallets && typeof data.wallets === 'object') {
          balance = Number(data.wallets[walletType]?.balance || 0);
        }
      }
      
      balanceInput.value = fmt(balance) + ' ' + curSym();
      balanceInput.style.color = balance > 0 ? 'var(--success)' : 'var(--danger)';
    } else {
      balanceInput.value = 'غير متاح';
      balanceInput.style.color = 'var(--text-secondary)';
    }
  } catch (e) {
    Logger.error('[WALLET BALANCE] Error:', e);
    balanceInput.value = 'خطأ';
    balanceInput.style.color = 'var(--danger)';
  }
}
window.updateSupplierPaymentWalletBalance = updateSupplierPaymentWalletBalance;

function closePaymentModal() {
  document.getElementById('paymentModal').classList.remove('active');
  document.getElementById('paymentForm').reset();
  currentSupplierId = null;
}

function calculatePaymentRemaining() {
  const supplier = suppliers.find(s => s.id === currentSupplierId);
  if (!supplier) return;
  
  const currentBalance = Number(supplier.balance) || 0;
  const paymentAmount = Number(document.getElementById('paymentAmount').value) || 0;
  const remaining = currentBalance - paymentAmount;
  
  const remainingRow = document.getElementById('remainingAfterPayment');
  const remainingInput = document.getElementById('remainingAmount');
  
  if (paymentAmount > 0 && remaining !== currentBalance) {
    remainingRow.style.display = 'block';
    remainingInput.value = fmt(remaining) + ' ' + curSym();
    remainingInput.style.color = remaining > 0 ? 'var(--warning)' : 'var(--success)';
  } else {
    remainingRow.style.display = 'none';
  }
}

// متغيرات الفلتر
let historyDateFrom = null;
let historyDateTo = null;

async function showHistory(supplierId, dateFrom = null, dateTo = null) {
  const supplier = suppliers.find(s => s.id === supplierId);
  if (!supplier) {
    showToast('المورد غير موجود', 'error');
    return;
  }

  currentSupplierId = supplierId;
  document.getElementById('historyTitle').textContent = `كشف حساب: ${supplier.name}`;
  // 🔒 إخفاء زر القيد اليدوي عن المشاهد
  const manualBtn = document.getElementById('historyManualEntryBtn');
  if (manualBtn) manualBtn.style.display = isViewer() ? 'none' : '';
  document.getElementById('historyModal').classList.add('active');

  // الافتراضي: كل المعاملات (بدون فلتر تاريخ) حتى تظهر التوريدات الجديدة مباشرة
  if (!dateFrom && !dateTo && !historyDateFrom) {
    setHistoryDateRange('all');
  }

  // استخدام التواريخ المحفوظة أو المُمررة
  const fromDate = dateFrom || historyDateFrom;
  const toDate = dateTo || historyDateTo;

  // تحديث حقول الإدخال
  if (fromDate) document.getElementById('historyDateFrom').value = fromDate;
  if (toDate) document.getElementById('historyDateTo').value = toDate;

  const historyList = document.getElementById('historyList');
  historyList.innerHTML = '<div style="text-align: center; padding: 40px; color: var(--text-secondary);">⏳ جاري التحميل...</div>';

  try {
    // بناء الـ URL مع الفلتر
    let url = `elos-db://supplier-transactions?supplier_id=${supplierId}`;
    if (fromDate) url += `&from=${fromDate}`;
    if (toDate) url += `&to=${toDate}`;

    const response = await fetch(url);
    
    if (!response.ok) throw new Error('Failed to load');
    
    const data = await response.json();
    const transactions = data.transactions || [];
    const summary = data.summary || {};
    const openingBalance = summary.opening_balance || data.supplier?.opening_balance || 0;

    // لو مفيش معاملات ومفيش رصيد افتتاحي
    if (transactions.length === 0 && openingBalance === 0) {
      historyList.innerHTML = `
        <div class="empty-state">
          <div class="empty-state-icon">📜</div>
          <div class="empty-state-text">لا توجد معاملات مسجلة</div>
        </div>
      `;
      return;
    }

    // إضافة صف الرصيد الافتتاحي إذا كان موجوداً ومش موجود في المعاملات
    const hasOpeningBalanceTx = transactions.some(tx => tx.type === 'opening_balance');
    if (openingBalance !== 0 && !hasOpeningBalanceTx) {
      transactions.unshift({
        id: 'opening_balance',
        type: 'opening_balance',
        amount: openingBalance,
        created_at: data.supplier?.created_at || new Date().toISOString(),
        notes: 'رصيد افتتاحي'
      });
    }
    
    // عرض ملخص + المعاملات
    historyList.innerHTML = `
      <!-- ملخص الحساب -->
      <div class="account-summary">
        <div class="summary-item">
          <span class="summary-label">إجمالي المشتريات</span>
          <span class="summary-value purchase">${fmtMoney(summary.total_purchases || 0, { abbrev: false })}</span>
        </div>
        <div class="summary-item">
          <span class="summary-label">إجمالي المدفوعات</span>
          <span class="summary-value payment">${fmtMoney(summary.total_payments || 0, { abbrev: false })}</span>
        </div>
        <div class="summary-item">
          <span class="summary-label">إجمالي المرتجعات</span>
          <span class="summary-value return">${fmtMoney(summary.total_returns || 0, { abbrev: false })}</span>
        </div>
        ${Number(summary.total_adjustments || 0) !== 0 ? `
        <div class="summary-item">
          <span class="summary-label">قيود يدوية (صافي)</span>
          <span class="summary-value" style="color:#7c3aed;">${Number(summary.total_adjustments) > 0 ? '+' : ''}${fmtMoney(summary.total_adjustments, { abbrev: false })}</span>
        </div>
        ` : ''}
        <div class="summary-item highlight">
          <span class="summary-label">الرصيد الحالي</span>
          <span class="summary-value ${summary.current_balance > 0 ? 'debt' : 'clear'}">${fmtMoney(summary.current_balance || 0, { abbrev: false })}</span>
        </div>
      </div>
      
      <!-- أزرار التصدير -->
      <div class="export-buttons">
        <button class="btn btn-ghost" onclick="exportStatementPDF(${supplierId})">
          <span>📄</span> تصدير PDF
        </button>
        <button class="btn btn-ghost" onclick="shareWhatsApp(${supplierId})">
          <span>📱</span> إرسال واتساب
        </button>
        <button class="btn btn-ghost" onclick="printStatement(${supplierId})">
          <span>🖨️</span> طباعة
        </button>
      </div>
      
      <!-- جدول المعاملات -->
      <div class="transactions-table">
        <table>
          <thead>
            <tr>
              <th>التاريخ</th>
              <th>النوع</th>
              <th>المبلغ</th>
              <th>ملاحظات</th>
            </tr>
          </thead>
          <tbody>
            ${transactions.map(tx => {
              const isPayment = tx.type === 'payment';
              const isPurchase = tx.type === 'purchase';
              const isOpening = tx.type === 'opening_balance';
              const isReturn = tx.type === 'return' || (tx.type === 'adjustment' && (tx.notes || '').includes('مرتجع'));

              let icon, typeText, amountClass, sign;
              if (isPayment) {
                icon = '💰';
                typeText = 'سداد';
                amountClass = 'payment';
                sign = '-';
              } else if (isPurchase) {
                icon = '📦';
                typeText = 'توريد';
                amountClass = 'purchase';
                sign = '+';
              } else if (isOpening) {
                icon = '📋';
                typeText = 'رصيد افتتاحي';
                amountClass = 'opening';
                sign = '+';
              } else if (isReturn) {
                icon = '↩️';
                typeText = 'مرتجع';
                amountClass = 'return';
                sign = '-';
              } else if (tx.type === 'receipt') {
                // 💵 قبض من المورد — فلوس دخلت الخزينة منه فالمستحق له بيزيد
                icon = '💵';
                typeText = 'قبض من المورد';
                amountClass = 'purchase';
                sign = '+';
              } else if (tx.type === 'adjustment') {
                icon = '✍️';
                typeText = 'قيد يدوي';
                amountClass = 'adjustment';
                sign = Number(tx.amount) < 0 ? '-' : '+';
              } else {
                icon = '📄';
                typeText = tx.type || 'معاملة';
                amountClass = 'other';
                sign = tx.amount < 0 ? '-' : '+';
              }

              const delBtn = (tx.type === 'adjustment')
                ? ` <button onclick="deleteSupplierAdjustment('${tx.id}')" title="حذف القيد" style="background:none;border:none;color:var(--danger);cursor:pointer;font-size:13px;padding:0 4px;">✕</button>`
                : '';

              return `
                <tr>
                  <td>${formatDateTime(tx.created_at)}</td>
                  <td><span class="type-badge ${amountClass}">${icon} ${typeText}</span></td>
                  <td class="amount ${amountClass}">${sign}${fmtMoney(Math.abs(tx.amount), { abbrev: false })}</td>
                  <td class="notes">${escapeHtml(tx.notes || '-')}${delBtn}</td>
                </tr>
              `;
            }).join('')}
          </tbody>
        </table>
      </div>
    `;
    
  } catch (error) {
    Logger.error('History error:', error);
    historyList.innerHTML = `
      <div class="empty-state">
        <div class="empty-state-icon">📜</div>
        <div class="empty-state-text">لا توجد معاملات مسجلة حالياً</div>
      </div>
    `;
  }
}

// ═══════════════════════════════════════════════════════════════
// 📄 EXPORT STATEMENT PDF
// ═══════════════════════════════════════════════════════════════
async function exportStatementPDF(supplierId) {
  const supplier = suppliers.find(s => s.id === supplierId);
  if (!supplier) {
    showToast('المورد غير موجود', 'error');
    return;
  }

  try {
    showToast('⏳ جاري إنشاء كشف الحساب...', 'info');

    const response = await fetch(`elos-db://supplier-transactions?supplier_id=${supplierId}`);
    if (!response.ok) throw new Error('Failed to load');

    const data = await response.json();
    const transactions = data.transactions || [];
    const summary = data.summary || {};
    const openingBalance = summary.opening_balance || data.supplier?.opening_balance || 0;

    // إضافة صف الرصيد الافتتاحي إذا كان موجوداً ومش موجود في المعاملات
    const hasOpeningBalanceTx = transactions.some(tx => tx.type === 'opening_balance');
    if (openingBalance !== 0 && !hasOpeningBalanceTx) {
      transactions.unshift({
        id: 'opening_balance',
        type: 'opening_balance',
        amount: openingBalance,
        created_at: data.supplier?.created_at || new Date().toISOString(),
        notes: 'رصيد افتتاحي'
      });
    }

    // تحميل المكتبات
    await loadPDFLibraries();

    const { jsPDF } = window.jspdf;
    const pdf = new jsPDF('p', 'mm', 'a4');
    const pageWidth = pdf.internal.pageSize.getWidth();
    const pageHeight = pdf.internal.pageSize.getHeight();
    const margin = 10;
    const contentWidth = pageWidth - (margin * 2);

    // تقسيم المعاملات - 10 في كل صفحة
    const ROWS_PER_PAGE = 10;
    const totalPages = Math.max(1, Math.ceil(transactions.length / ROWS_PER_PAGE));

    for (let page = 0; page < totalPages; page++) {
      // الحصول على المعاملات الخاصة بهذه الصفحة
      const startIdx = page * ROWS_PER_PAGE;
      const pageTransactions = transactions.slice(startIdx, startIdx + ROWS_PER_PAGE);

      // إنشاء محتوى HTML لهذه الصفحة
      const printContent = generateStatementHTML(supplier, pageTransactions, summary, page + 1, totalPages, startIdx);

      // إنشاء iframe مخفي
      const iframe = document.createElement('iframe');
      iframe.style.cssText = 'position:fixed;left:-9999px;top:0;width:794px;';
      document.body.appendChild(iframe);
      iframe.contentDocument.write(printContent);
      iframe.contentDocument.close();

      // انتظار تحميل المحتوى
      await new Promise(resolve => setTimeout(resolve, 500));

      const body = iframe.contentDocument.body;

      // تحويل لـ canvas
      const canvas = await html2canvas(body, {
        scale: 2,
        useCORS: true,
        allowTaint: true,
        backgroundColor: '#ffffff',
        width: 794,
        windowWidth: 794
      });

      const imgData = canvas.toDataURL('image/jpeg', 0.95);
      const imgWidth = contentWidth;
      const imgHeight = (canvas.height * contentWidth) / canvas.width;

      // إضافة صفحة جديدة (ما عدا الأولى)
      if (page > 0) {
        pdf.addPage();
      }

      pdf.addImage(imgData, 'JPEG', margin, margin, imgWidth, imgHeight);

      // تنظيف الـ iframe
      document.body.removeChild(iframe);
    }

    // حفظ الملف
    const fileName = `كشف_حساب_${supplier.name.replace(/\s+/g, '_')}_${localDateStr()}.pdf`;
    pdf.save(fileName);

    showToast('✅ تم حفظ كشف الحساب بنجاح', 'success');

  } catch (error) {
    Logger.error('Export PDF error:', error);
    showToast('فشل إنشاء كشف الحساب: ' + error.message, 'error');
  }
}

// تحميل المكتبات
async function loadPDFLibraries() {
  const libs = [
    { name: 'html2canvas', url: 'libs/html2canvas.min.js', check: () => window.html2canvas },
    { name: 'jspdf', url: 'libs/jspdf.min.js', check: () => window.jspdf }
  ];
  for (const lib of libs) {
    if (!lib.check()) {
      await new Promise((resolve, reject) => {
        const script = document.createElement('script');
        script.src = lib.url;
        script.onload = resolve;
        script.onerror = reject;
        document.head.appendChild(script);
      });
    }
  }
}

function generateStatementHTML(supplier, transactions, summary, currentPage = 1, totalPages = 1, startIdx = 0) {
  const settings = JSON.parse(localStorage.getItem('appSettings') || '{}');
  const companyName = settings.companyName || 'ElOs';
  const companyLogo = settings.companyLogo || null;
  const today = new Date().toLocaleDateString('ar-EG-u-nu-latn', {
    year: 'numeric',
    month: 'long',
    day: 'numeric'
  });

  // تحديد اتجاه اللوجو
  const logoHTML = companyLogo
    ? `<img src="${companyLogo}" alt="Logo" style="width: 60px; height: 60px; object-fit: contain; border-radius: 10px;">`
    : `<div style="width: 60px; height: 60px; background: linear-gradient(135deg, #8b5cf6, #a855f7); border-radius: 10px; display: flex; align-items: center; justify-content: center; color: white; font-size: 24px; font-weight: bold;">${companyName.charAt(0)}</div>`;

  // رقم الصفحة
  const pageInfo = totalPages > 1 ? `<span style="font-size: 12px; color: #666;">صفحة ${currentPage} من ${totalPages}</span>` : '';

  const __supplierStmtHTML = `
    <!DOCTYPE html>
    <html lang="ar" dir="rtl">
    <head>
      <meta charset="UTF-8">
      <title>كشف حساب - ${escapeHtml(supplier.name)}</title>
      <!-- بدون خط خارجي (يعمل offline): يستخدم Cairo إن كان مثبتاً على النظام وإلا Segoe UI/Tahoma -->
      <style>
        * { margin: 0; padding: 0; box-sizing: border-box; }
        body {
          font-family: 'Cairo', 'Segoe UI', Tahoma, sans-serif;
          background: white;
          color: #1a1a2e;
          padding: 30px;
          line-height: 1.6;
          direction: rtl;
        }
        .header {
          display: flex;
          justify-content: space-between;
          align-items: center;
          border-bottom: 3px solid #8b5cf6;
          padding-bottom: 20px;
          margin-bottom: 25px;
        }
        .company-info {
          display: flex;
          align-items: center;
          gap: 15px;
        }
        .company-info h1 {
          font-size: 26px;
          color: #8b5cf6;
          font-weight: 800;
        }
        .company-info p {
          color: #666;
          font-size: 12px;
        }
        .statement-info {
          text-align: left;
        }
        .statement-info h2 {
          font-size: 18px;
          color: #333;
          margin-bottom: 5px;
        }
        .statement-info p {
          font-size: 12px;
          color: #666;
        }
        .supplier-card {
          background: linear-gradient(135deg, #f8f9fa 0%, #e9ecef 100%);
          border-radius: 12px;
          padding: 20px;
          margin-bottom: 25px;
          border-right: 5px solid #8b5cf6;
        }
        .supplier-card h3 {
          font-size: 20px;
          color: #333;
          margin-bottom: 10px;
          font-weight: 700;
        }
        .supplier-card .info-row {
          display: flex;
          gap: 40px;
          margin-top: 8px;
        }
        .supplier-card .info-item {
          display: flex;
          align-items: center;
          gap: 8px;
          font-size: 14px;
        }
        .supplier-card .info-item .label {
          color: #666;
        }
        .supplier-card .info-item .value {
          font-weight: 600;
          color: #333;
        }
        .summary-cards {
          display: flex;
          gap: 15px;
          margin-bottom: 25px;
        }
        .summary-card {
          flex: 1;
          background: white;
          border: 2px solid #eee;
          border-radius: 12px;
          padding: 18px;
          text-align: center;
        }
        .summary-card.purchase { border-top: 4px solid #ef4444; }
        .summary-card.payment { border-top: 4px solid #10b981; }
        .summary-card.balance { border-top: 4px solid #8b5cf6; }
        .summary-card .label {
          font-size: 12px;
          color: #666;
          margin-bottom: 8px;
          font-weight: 600;
        }
        .summary-card .value {
          font-size: 22px;
          font-weight: 800;
        }
        .summary-card.purchase .value { color: #ef4444; }
        .summary-card.payment .value { color: #10b981; }
        .summary-card.balance .value { color: #8b5cf6; }
        .section-title {
          font-size: 16px;
          font-weight: 700;
          color: #333;
          margin-bottom: 12px;
          display: flex;
          align-items: center;
          gap: 8px;
        }
        table {
          width: 100%;
          border-collapse: collapse;
          margin-top: 10px;
          font-size: 13px;
        }
        th {
          background: #8b5cf6;
          color: white;
          padding: 12px 15px;
          text-align: right;
          font-weight: 700;
          font-size: 12px;
        }
        th:first-child { border-radius: 0 8px 0 0; }
        th:last-child { border-radius: 8px 0 0 0; }
        td {
          padding: 12px 15px;
          border-bottom: 1px solid #eee;
        }
        tr:nth-child(even) {
          background: #f8f9fa;
        }
        .type-badge {
          display: inline-block;
          padding: 4px 12px;
          border-radius: 20px;
          font-size: 11px;
          font-weight: 700;
        }
        .type-badge.purchase { background: #fee2e2; color: #ef4444; }
        .type-badge.payment { background: #d1fae5; color: #10b981; }
        .type-badge.opening { background: linear-gradient(135deg, #818cf8, #6366f1); color: white; }
        .type-badge.adjustment { background: #ede9fe; color: #7c3aed; }
        .amount { 
          font-weight: 700; 
          font-size: 14px;
        }
        .amount.purchase { color: #ef4444; }
        .amount.payment { color: #10b981; }
        .amount.adjustment { color: #7c3aed; }
        .footer {
          margin-top: 30px;
          padding-top: 15px;
          border-top: 2px solid #eee;
          text-align: center;
          color: #666;
          font-size: 11px;
        }
        .footer p { margin: 3px 0; }

        /* منع قطع الصفوف بين الصفحات */
        tr {
          page-break-inside: avoid !important;
          break-inside: avoid !important;
        }
        thead {
          display: table-header-group;
        }
        tbody tr {
          page-break-inside: avoid !important;
          break-inside: avoid !important;
        }
        .header, .supplier-card, .summary-cards {
          page-break-inside: avoid !important;
          break-inside: avoid !important;
        }
        .section-title {
          page-break-after: avoid !important;
          break-after: avoid !important;
        }
        table {
          page-break-inside: auto;
        }

        @media print {
          body { padding: 15px; }
          .no-print { display: none; }
        }
      </style>
    </head>
    <body>
      <div class="header">
        <div class="company-info">
          ${logoHTML}
          <div>
            <h1>${companyName}</h1>
            <p>نظام المحاسبة المتكامل</p>
          </div>
        </div>
        <div class="statement-info">
          <h2>📜 كشف حساب مورد</h2>
          <p>تاريخ الإصدار: ${today}</p>
          ${pageInfo}
        </div>
      </div>
      
      <div class="supplier-card">
        <h3>🚚 ${escapeHtml(supplier.name)}</h3>
        <div class="info-row">
          <div class="info-item">
            <span class="label">📞 الهاتف:</span>
            <span class="value">${escapeHtml(supplier.phone || 'غير محدد')}</span>
          </div>
          <div class="info-item">
            <span class="label">📍 العنوان:</span>
            <span class="value">${escapeHtml(supplier.address || 'غير محدد')}</span>
          </div>
        </div>
      </div>
      
      <div class="summary-cards">
        <div class="summary-card purchase">
          <div class="label">إجمالي التوريدات</div>
          <div class="value">${fmtMoney(summary.total_purchases || 0, { abbrev: false })}</div>
        </div>
        <div class="summary-card payment">
          <div class="label">إجمالي المدفوعات</div>
          <div class="value">${fmtMoney(summary.total_payments || 0, { abbrev: false })}</div>
        </div>
        ${Number(summary.total_adjustments || 0) !== 0 ? `
        <div class="summary-card" style="border-top: 4px solid #7c3aed;">
          <div class="label">قيود يدوية (صافي)</div>
          <div class="value" style="color:#7c3aed;">${Number(summary.total_adjustments) > 0 ? '+' : ''}${fmtMoney(summary.total_adjustments, { abbrev: false })}</div>
        </div>
        ` : ''}
        <div class="summary-card balance">
          <div class="label">الرصيد المستحق</div>
          <div class="value">${fmtMoney(summary.current_balance || 0, { abbrev: false })}</div>
        </div>
      </div>
      
      <div class="section-title">📋 تفاصيل المعاملات</div>
      <table>
        <thead>
          <tr>
            <th style="width: 40px;">#</th>
            <th style="width: 100px;">التاريخ</th>
            <th style="width: 80px;">النوع</th>
            <th style="width: 120px;">المبلغ</th>
            <th>الملاحظات</th>
          </tr>
        </thead>
        <tbody>
          ${transactions.length === 0 ? `
            <tr>
              <td colspan="5" style="text-align: center; padding: 30px; color: #999;">
                لا توجد معاملات مسجلة
              </td>
            </tr>
          ` : transactions.map((tx, i) => {
            const isPayment = tx.type === 'payment';
            const isOpening = tx.type === 'opening_balance';
            const isAdjustment = tx.type === 'adjustment';
            const typeText = isOpening ? 'رصيد افتتاحي' : (isPayment ? 'سداد' : (isAdjustment ? 'قيد يدوي' : 'توريد'));
            const typeClass = isOpening ? 'opening' : (isPayment ? 'payment' : (isAdjustment ? 'adjustment' : 'purchase'));
            const dateStr = new Date(tx.created_at).toLocaleDateString('ar-EG-u-nu-latn');
            const sign = isPayment ? '-' : (isAdjustment ? (Number(tx.amount) < 0 ? '-' : '+') : '+');

            return `
              <tr ${isOpening ? 'style="background: linear-gradient(135deg, #e0e7ff 0%, #c7d2fe 100%);"' : ''}>
                <td style="text-align: center; font-weight: 600; color: #999;">${startIdx + i + 1}</td>
                <td>${dateStr}</td>
                <td><span class="type-badge ${typeClass}">${typeText}</span></td>
                <td class="amount ${typeClass}" style="${isOpening ? 'font-weight: 800;' : ''}">${sign}${fmtMoney(Math.abs(tx.amount), { abbrev: false })}</td>
                <td style="color: #666;">${escapeHtml(tx.notes || '-')}</td>
              </tr>
            `;
          }).join('')}
        </tbody>
      </table>
      
      <div class="footer">
        <p><strong>هذا كشف حساب رسمي صادر من ${companyName}</strong></p>
        <p>تاريخ الطباعة: ${new Date().toLocaleString('ar-EG-u-nu-latn')}</p>
      </div>
    </body>
    </html>
  `;

  // 💱 استبدال رمز العملة الثابت (ج.م) بعملة النظام — مسار PDF/الطباعة بيبني HTML منفصل
  try {
    const _cur = (settings.currency || '').trim();
    if (_cur && _cur !== 'ج.م') return __supplierStmtHTML.replace(/ج\.م/g, _cur);
  } catch (e) {}
  return __supplierStmtHTML;
}

// ═══════════════════════════════════════════════════════════════
// 📱 SHARE WHATSAPP
// ═══════════════════════════════════════════════════════════════
async function shareWhatsApp(supplierId) {
  const supplier = suppliers.find(s => s.id === supplierId);
  if (!supplier) {
    showToast('المورد غير موجود', 'error');
    return;
  }
  
  try {
    const response = await fetch(`elos-db://supplier-transactions?supplier_id=${supplierId}`);
    if (!response.ok) throw new Error('Failed to load');
    
    const data = await response.json();
    const summary = data.summary || {};
    const companyName = JSON.parse(localStorage.getItem('appSettings') || '{}').companyName || 'ElOs';
    
    // إنشاء نص الرسالة
    const message = `
📜 *كشف حساب*
━━━━━━━━━━━━━━━
🏢 *${companyName}*
━━━━━━━━━━━━━━━

👤 *المورد:* ${supplier.name}
📞 *الهاتف:* ${supplier.phone || '-'}

📊 *ملخص الحساب:*
┌─────────────────┐
│ 📦 التوريدات: ${fmtMoney(summary.total_purchases || 0, { abbrev: false })}
│ 💰 المدفوعات: ${fmtMoney(summary.total_payments || 0, { abbrev: false })}
${Number(summary.total_adjustments || 0) !== 0 ? `│ ✍️ قيود يدوية: ${Number(summary.total_adjustments) > 0 ? '+' : ''}${fmtMoney(summary.total_adjustments, { abbrev: false })}\n` : ''}│ ━━━━━━━━━━━━━━━
│ 💳 *المستحق: ${fmtMoney(summary.current_balance || 0, { abbrev: false })}*
└─────────────────┘

📅 تاريخ: ${new Date().toLocaleDateString('ar-EG-u-nu-latn')}

_شكراً لتعاملكم معنا_ 🙏
    `.trim();
    
    // إرسال موحّد — رمز العملة حسب المختارة، ثم خدمة Baileys أو wa.me
    let _waMsg = message;
    try { var _curMsg = (JSON.parse(localStorage.getItem('appSettings') || '{}').currency || '').trim(); if (_curMsg && _curMsg !== 'ج.م') _waMsg = _waMsg.replace(/ج\.م/g, _curMsg); } catch (e) {}
    await window.elosSendWhatsApp({ phone: supplier.phone || '', text: _waMsg, customerName: supplier.name || '' });

  } catch (error) {
    Logger.error('WhatsApp error:', error);
    showToast('فشل إرسال الرسالة', 'error');
  }
}

// ═══════════════════════════════════════════════════════════════
// 🖨️ PRINT STATEMENT
// ═══════════════════════════════════════════════════════════════
async function printStatement(supplierId) {
  const supplier = suppliers.find(s => s.id === supplierId);
  if (!supplier) {
    showToast('المورد غير موجود', 'error');
    return;
  }

  try {
    const response = await fetch(`elos-db://supplier-transactions?supplier_id=${supplierId}`);
    if (!response.ok) throw new Error('Failed to load');

    const data = await response.json();
    const transactions = data.transactions || [];
    const summary = data.summary || {};
    const openingBalance = summary.opening_balance || data.supplier?.opening_balance || 0;

    // إضافة صف الرصيد الافتتاحي إذا كان موجوداً ومش موجود في المعاملات
    const hasOpeningBalanceTx = transactions.some(tx => tx.type === 'opening_balance');
    if (openingBalance !== 0 && !hasOpeningBalanceTx) {
      transactions.unshift({
        id: 'opening_balance',
        type: 'opening_balance',
        amount: openingBalance,
        created_at: data.supplier?.created_at || new Date().toISOString(),
        notes: 'رصيد افتتاحي'
      });
    }

    // إنشاء محتوى HTML للطباعة
    const printContent = generateStatementHTML(supplier, transactions, summary);

    // فتح نافذة طباعة جديدة
    const printWindow = window.open('', '_blank', 'width=800,height=600');
    printWindow.document.write(printContent);
    printWindow.document.close();

    // انتظار تحميل المحتوى ثم طباعة
    printWindow.onload = function() {
      printWindow.print();
    };

  } catch (error) {
    Logger.error('Print error:', error);
    showToast('فشل الطباعة', 'error');
  }
}

function closeHistoryModal() {
  document.getElementById('historyModal').classList.remove('active');
}

// ═══════════════════════════════════════════════════════════════
// ✍️ القيد اليدوي على ذمم المورد (تعديل رصيد بدون حركة خزينة)
// ═══════════════════════════════════════════════════════════════
function openSupplierManualEntryModal() {
  if (!checkSupplierPermission()) return;
  if (!currentSupplierId) { showToast('لا يوجد مورد محدد', 'error'); return; }
  const supplier = suppliers.find(s => s.id === currentSupplierId);
  document.getElementById('supplierManualEntryName').textContent = supplier?.name || '—';
  document.getElementById('supplierManualEntryForm').reset();
  const inc = document.querySelector('input[name="supplierManualEffect"][value="increase"]');
  if (inc) inc.checked = true;
  updateSupplierManualVisual();
  document.getElementById('supplierManualEntryModal').classList.add('active');
  setTimeout(() => document.getElementById('supplierManualAmount').focus(), 100);
}

function closeSupplierManualEntryModal() {
  document.getElementById('supplierManualEntryModal').classList.remove('active');
}

function updateSupplierManualVisual() {
  const effect = document.querySelector('input[name="supplierManualEffect"]:checked')?.value || 'increase';
  const incL = document.getElementById('supplierManualIncreaseLabel');
  const decL = document.getElementById('supplierManualDecreaseLabel');
  if (incL) incL.style.borderColor = effect === 'increase' ? 'var(--danger)' : 'var(--border)';
  if (decL) decL.style.borderColor = effect === 'decrease' ? 'var(--success)' : 'var(--border)';
}
document.addEventListener('change', (e) => {
  if (e.target && e.target.name === 'supplierManualEffect') updateSupplierManualVisual();
});

async function saveSupplierAdjustment() {
  if (!checkSupplierPermission()) return;
  if (!currentSupplierId) { showToast('لا يوجد مورد محدد', 'error'); return; }
  const amount = parseFloat(document.getElementById('supplierManualAmount').value);
  const effect = document.querySelector('input[name="supplierManualEffect"]:checked')?.value || 'increase';
  const description = document.getElementById('supplierManualDescription').value.trim();
  if (!amount || amount <= 0) { showToast('الرجاء إدخال مبلغ صحيح', 'error'); return; }
  try {
    const res = await fetch('elos-db://account-adjustment-add', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ account_type: 'supplier', account_id: currentSupplierId, amount, effect, description })
    });
    if (!res.ok) throw new Error(await res.text());
    const result = await res.json();
    if (result.ok) {
      showToast('تم إضافة القيد بنجاح', 'success');
      closeSupplierManualEntryModal();
      await loadSuppliers();
      showHistory(currentSupplierId);
    }
  } catch (err) {
    showToast('فشل إضافة القيد: ' + err.message, 'error');
  }
}

// ═══════════════════════════════════════════════════════════════
// 💵 قبض / صرف على حساب المورد — حركة خزينة فعلية (مش مجرد قيد)
//    قبض  → فلوس داخلة الخزينة منه، والمستحق له بيزيد (أو رصيدنا عنده بينقص)
//    صرف  → فلوس خارجة له من الخزينة، والمستحق له بينقص (ممكن يبقى لينا رصيد)
// ═══════════════════════════════════════════════════════════════
let _supCashMode = 'receipt';
async function openSupplierCashEntryModal(mode) {
  if (!checkSupplierPermission()) return;
  if (!currentSupplierId) { showToast('لا يوجد مورد محدد', 'error'); return; }
  _supCashMode = mode === 'disbursement' ? 'disbursement' : 'receipt';
  const isReceipt = _supCashMode === 'receipt';

  const sup = (typeof suppliers !== 'undefined' && Array.isArray(suppliers))
    ? suppliers.find(s => s.id === currentSupplierId) : null;
  document.getElementById('supCashName').textContent = (sup && sup.name) || '—';
  document.getElementById('supCashIcon').textContent = isReceipt ? '💵' : '💸';
  document.getElementById('supCashTitle').textContent = isReceipt ? 'قبض من المورد' : 'صرف للمورد';
  document.getElementById('supCashHint').textContent = isReceipt
    ? 'الفلوس هتدخل الخزينة، والمستحق للمورد هيزيد بنفس المبلغ.'
    : 'الفلوس هتخرج من الخزينة، والمستحق للمورد هينقص (ممكن يبقى لينا رصيد عنده).';
  document.getElementById('supCashSubmitBtn').textContent = isReceipt ? '💵 تأكيد القبض' : '💸 تأكيد الصرف';
  document.getElementById('supplierCashEntryForm').reset();

  const sel = document.getElementById('supCashWallet');
  sel.innerHTML = '<option value="">⏳ تحميل المحافظ…</option>';
  try {
    const res = await fetch('elos-db://payment-wallets?active_only=true');
    const wallets = res.ok ? await res.json() : [];
    const icons = { cash: '💵', mobile_wallet: '📱', bank: '🏦' };
    sel.innerHTML = (wallets || []).length
      ? wallets.map(w => `<option value="${w.id}" data-type="${w.type}"${w.is_default ? ' selected' : ''}>${icons[w.type] || '💰'} ${escapeHtml(w.name)}</option>`).join('')
      : '<option value="" data-type="cash">💵 الخزينة (كاش)</option>';
  } catch (e) {
    sel.innerHTML = '<option value="" data-type="cash">💵 الخزينة (كاش)</option>';
  }

  document.getElementById('supplierCashEntryModal').classList.add('active');
  setTimeout(() => document.getElementById('supCashAmount').focus(), 100);
}

function closeSupplierCashEntryModal() {
  document.getElementById('supplierCashEntryModal').classList.remove('active');
}

async function saveSupplierCashEntry() {
  if (!checkSupplierPermission()) return;
  if (!currentSupplierId) { showToast('لا يوجد مورد محدد', 'error'); return; }
  const amount = parseFloat(document.getElementById('supCashAmount').value);
  if (!amount || amount <= 0) { showToast('الرجاء إدخال مبلغ صحيح', 'error'); return; }
  const sel = document.getElementById('supCashWallet');
  const opt = sel.options[sel.selectedIndex];
  const walletId = sel.value ? Number(sel.value) : null;
  const walletType = (opt && opt.dataset.type) || 'cash';
  const notes = document.getElementById('supCashNotes').value.trim();
  const btn = document.getElementById('supCashSubmitBtn');
  const oldTxt = btn.textContent;
  btn.disabled = true; btn.textContent = '⏳ جارٍ التنفيذ…';
  try {
    const route = _supCashMode === 'receipt' ? 'account-receipt' : 'account-disbursement';
    const res = await fetch('elos-db://' + route, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ account_type: 'supplier', account_id: currentSupplierId, amount, wallet_id: walletId, wallet_type: walletType, notes })
    });
    if (!res.ok) throw new Error(await res.text());
    await res.json();
    showToast(_supCashMode === 'receipt' ? '💵 تم القبض وتسجيله في الخزينة' : '💸 تم الصرف وتسجيله على حساب المورد', 'success');
    closeSupplierCashEntryModal();
    await loadSuppliers();
    showHistory(currentSupplierId);
    notifyWalletsChanged(); // 🔔 حركة خزينة فعلية
  } catch (err) {
    showToast('فشل تنفيذ العملية: ' + (err.message || ''), 'error');
  } finally {
    btn.disabled = false; btn.textContent = oldTxt;
  }
}

async function deleteSupplierAdjustment(rawId) {
  if (!checkSupplierPermission()) return;
  const id = parseInt(String(rawId).replace('st_', ''));
  if (!id) return;
  const ok = await showConfirm('هل تريد حذف هذا القيد؟', 'حذف', 'إلغاء', 'danger');
  if (!ok) return;
  try {
    const res = await fetch('elos-db://account-adjustment-delete', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ account_type: 'supplier', id })
    });
    if (!res.ok) throw new Error(await res.text());
    const result = await res.json();
    if (result.ok) {
      showToast('تم حذف القيد', 'success');
      await loadSuppliers();
      if (currentSupplierId) showHistory(currentSupplierId);
    }
  } catch (err) {
    showToast('فشل حذف القيد: ' + err.message, 'error');
  }
}

window.openSupplierManualEntryModal = openSupplierManualEntryModal;
window.closeSupplierManualEntryModal = closeSupplierManualEntryModal;
window.saveSupplierAdjustment = saveSupplierAdjustment;
window.deleteSupplierAdjustment = deleteSupplierAdjustment;

// ═══════════════════════════════════════════════════════════════
// 💾 SAVE SUPPLIER
// ═══════════════════════════════════════════════════════════════
async function saveSupplier(e) {
  e.preventDefault();
  if (!checkSupplierPermission()) return;

  const submitBtn = e.target.querySelector('button[type="submit"]') || document.querySelector('#supplierForm + .modal-footer button[type="submit"]');
  const originalText = submitBtn?.innerHTML;
  
  try {
    if (submitBtn) {
      submitBtn.disabled = true;
      submitBtn.innerHTML = '⏳ جاري الحفظ...';
    }
    
    const supplierId = document.getElementById('supplierId').value;
    const isEdit = !!supplierId;
    
    const supplierData = {
      name: document.getElementById('supplierName').value.trim(),
      phone: document.getElementById('supplierPhone').value.trim(),
      address: document.getElementById('supplierAddress').value.trim(),
      notes: document.getElementById('supplierNotes').value.trim()
    };
    
    if (!supplierData.name) {
      showToast('اسم المورد مطلوب', 'error');
      return;
    }
    
    let endpoint;
    
    if (isEdit) {
      endpoint = 'elos-db://suppliers-update';
      supplierData.id = Number(supplierId);
      supplierData.expected_rev = currentSupplierRev;
      supplierData.opening_balance = Number(document.getElementById('supplierBalance').value || 0);
    } else {
      endpoint = 'elos-db://suppliers-add';
      supplierData.opening_balance = Number(document.getElementById('supplierBalance').value || 0);
    }
    
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(supplierData)
    });
    
    if (!response.ok) {
      const errorData = await response.json().catch(() => ({ error: 'Unknown error' }));
      if (response.status === 409) {
        // حد تاني حفظ نفس المورد وإحنا فاتحينه — بنحدّث ونقفل من غير ما ندوس عليه
        showToast(errorData.error || 'السجل اتعدّل من جلسة تانية — تم التحديث', 'warning');
        closeModal();
        await loadSuppliers();
        return;
      }
      throw new Error(errorData.error || 'فشل في حفظ البيانات');
    }
    
    const result = await response.json();
    
    if (result.ok || result.success || result.id) {
      showToast(isEdit ? '✅ تم تحديث المورد بنجاح' : '✅ تم إضافة المورد بنجاح', 'success');
      closeModal();
      await loadSuppliers();
    } else {
      throw new Error(result.error || 'فشل في حفظ البيانات');
    }
  } catch (error) {
    Logger.error('Save supplier error:', error);
    showToast('فشل حفظ المورد: ' + error.message, 'error');
  } finally {
    if (submitBtn) {
      submitBtn.disabled = false;
      submitBtn.innerHTML = originalText;
    }
  }
}

// ═══════════════════════════════════════════════════════════════
// ✏️ EDIT SUPPLIER
// ═══════════════════════════════════════════════════════════════
function editSupplier(supplierId) {
  if (!checkSupplierPermission()) return;
  const supplier = suppliers.find(s => s.id === supplierId);

  if (!supplier) {
    showToast('المورد غير موجود', 'error');
    return;
  }

  currentSupplierId = supplierId;
  // 🛡️ النسخة اللي فتحنا عليها — بتترجع للسيرفر مع الحفظ عشان لو حد تاني
  //    عدّل نفس المورد في الوقت ده الحفظ يترفض بدل ما يدوس على تعديله.
  currentSupplierRev = Number(supplier.rev || 0);
  document.getElementById('supplierId').value = supplier.id;
  document.getElementById('supplierName').value = supplier.name || '';
  document.getElementById('supplierPhone').value = supplier.phone || '';
  document.getElementById('supplierAddress').value = supplier.address || '';
  document.getElementById('supplierNotes').value = supplier.notes || '';
  document.getElementById('supplierBalance').value = supplier.opening_balance ?? 0;
  
  // إظهار حقل الرصيد الافتتاحي في التعديل (يمكن تعديله أو إضافته)
  document.getElementById('balanceGroup').style.display = 'block';
  const balanceLabel = document.querySelector('#balanceGroup .form-label');
  if (balanceLabel) balanceLabel.textContent = 'رصيد افتتاحي';
  
  document.getElementById('modalTitle').innerHTML = '<span>✏️</span><span class="arabic-text">تعديل بيانات المورد</span>';
  document.getElementById('supplierModal').classList.add('active');
  document.getElementById('supplierName').focus();
}

// ═══════════════════════════════════════════════════════════════
// 🗑️ DELETE SUPPLIER
// ═══════════════════════════════════════════════════════════════
async function deleteSupplier(supplierId) {
  if (!checkSupplierPermission()) return;
  const supplier = suppliers.find(s => s.id === supplierId);

  if (!supplier) {
    showToast('المورد غير موجود', 'error');
    return;
  }

  const balance = Number(supplier.balance) || 0;
  let confirmMsg = `هل أنت متأكد من حذف المورد "${supplier.name}"؟`;
  
  if (balance > 0) {
    confirmMsg += `\n\n⚠️ تحذير: هذا المورد لديه رصيد مستحق (${fmtMoney(balance, { abbrev: false })})`;
  }
  
  confirmMsg += '\n\nسيتم حذف جميع البيانات المرتبطة به نهائياً.';

  // ✅ استخدام showConfirm بدلاً من confirm
  const confirmed = await showConfirm(confirmMsg, 'حذف', 'إلغاء', 'danger');
  if (!confirmed) return;
  
  try {
    const response = await fetch('elos-db://suppliers-delete', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: supplierId })
    });
    
    if (!response.ok) throw new Error(await response.text());
    
    const result = await response.json();
    
    if (result.ok || result.success) {
      if (result.softDeleted) {
        showToast(`تم إخفاء المورد من القائمة (له ${result.historyCount} سجل). سجلاته محفوظة في النظام.`, 'success');
      } else {
        showToast('✅ تم حذف المورد نهائياً', 'success');
      }
      await loadSuppliers();
    } else {
      throw new Error(result.error || 'فشل في الحذف');
    }
  } catch (error) {
    Logger.error('Delete supplier error:', error);
    showToast('فشل حذف المورد: ' + error.message, 'error');
  }
}

// ═══════════════════════════════════════════════════════════════
// 💰 SAVE PAYMENT
// ═══════════════════════════════════════════════════════════════
async function savePayment(e) {
  e.preventDefault();
  if (!checkSupplierPermission()) return;

  const submitBtn = e.target.querySelector('button[type="submit"]');
  const originalText = submitBtn?.innerHTML;
  
  try {
    if (submitBtn) {
      submitBtn.disabled = true;
      submitBtn.innerHTML = '⏳ جاري السداد...';
    }
    
    const supplierId = Number(document.getElementById('paymentSupplierId').value);
    const amount = Number(document.getElementById('paymentAmount').value || 0);
    const method = document.getElementById('paymentMethod').value;
    const notes = document.getElementById('paymentNotes').value.trim();
    
    if (!amount || amount <= 0) {
      showToast('الرجاء إدخال مبلغ صحيح', 'error');
      return;
    }
    
    const supplier = suppliers.find(s => s.id === supplierId);
    if (!supplier) {
      showToast('المورد غير موجود', 'error');
      return;
    }
    
    // تحذير إذا كان المبلغ أكبر من الرصيد
    if (amount > supplier.balance) {
      const confirmMsg = `⚠️ المبلغ المدخل (${fmtMoney(amount, { abbrev: false })}) أكبر من الرصيد الحالي (${fmtMoney(supplier.balance, { abbrev: false })})\n\nهل تريد المتابعة؟`;
      // ✅ استخدام showConfirm بدلاً من confirm
      const confirmed = await showConfirm(confirmMsg, 'متابعة', 'إلغاء', 'warning');
      if (!confirmed) return;
    }
    
    // ✅ الحصول على المحفظة المحددة
    const walletSelect = document.getElementById('supplierPaymentWalletSelect');
    const walletId = (walletSelect && walletSelect.value && (method === 'mobile_wallet' || method === 'bank')) 
      ? parseInt(walletSelect.value) : null;
    
    const response = await fetch('elos-db://suppliers-payment', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        supplier_id: supplierId,
        amount: amount,
        payment_method: method,
        wallet_type: method, // للتوافق العكسي
        wallet_id: walletId, // ✅ المحفظة المحددة
        notes: notes
      })
    });
    
    if (!response.ok) {
      const errorData = await response.json().catch(() => ({ error: 'Unknown error' }));
      throw new Error(errorData.error || 'فشل في السداد');
    }
    
    const result = await response.json();
    
    if (result.ok || result.success) {
      showToast(`✅ تم سداد ${fmtMoney(amount, { abbrev: false })} بنجاح`, 'success');
      closePaymentModal();
      await loadSuppliers();
      await loadTodayPayments();
      notifyWalletsChanged(); // 🔔 فلوس خرجت من محفظة
    } else {
      throw new Error(result.error || 'فشل في السداد');
    }
  } catch (error) {
    Logger.error('Payment error:', error);
    showToast('فشل السداد: ' + error.message, 'error');
  } finally {
    if (submitBtn) {
      submitBtn.disabled = false;
      submitBtn.innerHTML = originalText;
    }
  }
}

// ═══════════════════════════════════════════════════════════════
// 🛠️ UTILITY FUNCTIONS
// ═══════════════════════════════════════════════════════════════
function getInitials(name) {
  if (!name) return '?';
  const parts = name.trim().split(' ');
  if (parts.length >= 2) {
    return (parts[0][0] + parts[1][0]).toUpperCase();
  }
  return name.substring(0, 2).toUpperCase();
}

function truncate(str, length) {
  if (!str) return '';
  return str.length > length ? str.substring(0, length) + '...' : str;
}

function formatDate(dateStr) {
  if (!dateStr) return '-';
  const date = new Date(dateStr);
  return date.toLocaleDateString('ar-EG-u-nu-latn', {
    year: 'numeric',
    month: 'short',
    day: 'numeric'
  });
}

function formatDateTime(dateStr) {
  if (!dateStr) return '-';
  const date = new Date(dateStr);
  return date.toLocaleDateString('ar-EG-u-nu-latn', {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit'
  });
}

// ═══════════════════════════════════════════════════════════════
// 🔔 TOAST NOTIFICATIONS
// ═══════════════════════════════════════════════════════════════
function showToast(message, type = 'info', duration = 3000) {
  const container = document.getElementById('toastContainer') || createToastContainer();
  
  const toast = document.createElement('div');
  const icons = { success: '✅', error: '❌', warning: '⚠️', info: 'ℹ️' };
  const colors = { success: '#10b981', error: '#ef4444', warning: '#f59e0b', info: '#3b82f6' };
  
  toast.style.cssText = `
    background: linear-gradient(135deg, #1d2330 0%, #151921 100%);
    border: 1px solid ${colors[type]};
    border-radius: 12px;
    padding: 14px 20px;
    color: #e6e8ee;
    box-shadow: 0 8px 32px rgba(0,0,0,0.4);
    display: flex;
    align-items: center;
    gap: 12px;
    min-width: 300px;
    max-width: 500px;
    animation: slideIn 0.3s ease-out;
    font-size: 14px;
    font-weight: 500;
    margin-bottom: 12px;
    pointer-events: auto;
  `;
  
  toast.innerHTML = `<span style="font-size: 20px;">${icons[type]}</span><span>${escapeHtml(message)}</span>`;
  container.appendChild(toast);
  
  setTimeout(() => {
    toast.style.animation = 'slideOut 0.3s ease-out';
    setTimeout(() => toast.remove(), 300);
  }, duration);
}

function createToastContainer() {
  let container = document.getElementById('toastContainer');
  if (container) return container;
  
  container = document.createElement('div');
  container.id = 'toastContainer';
  container.style.cssText = `
    position: fixed;
    top: 80px;
    left: 50%;
    transform: translateX(-50%);
    z-index: 10000;
    display: flex;
    flex-direction: column;
    pointer-events: none;
  `;
  document.body.appendChild(container);
  return container;
}

// ═══════════════════════════════════════════════════════════════
// 📅 DATE FILTER FUNCTIONS
// ═══════════════════════════════════════════════════════════════
function setHistoryDateRange(range) {
  const today = new Date();
  let fromDate = new Date();
  let toDate = today;

  switch (range) {
    case 'week':
      fromDate.setDate(today.getDate() - 7);
      break;
    case 'month':
      fromDate.setMonth(today.getMonth() - 1);
      break;
    case '3months':
      fromDate.setMonth(today.getMonth() - 3);
      break;
    case 'year':
      fromDate.setFullYear(today.getFullYear() - 1);
      break;
    case 'all':
      fromDate = null;
      toDate = null;
      break;
  }

  // تحديث المتغيرات
  // الفلتر ده بيتبعت كـfrom/to للسيرفر اللي بيقارن بـdate(...,'localtime')
  historyDateFrom = fromDate ? localDateStr(fromDate) : '';
  historyDateTo = toDate ? localDateStr(toDate) : '';

  // تحديث حقول الإدخال
  document.getElementById('historyDateFrom').value = historyDateFrom;
  document.getElementById('historyDateTo').value = historyDateTo;

  // تحديث معلومات الفلتر
  updateFilterInfo(range);

  // تحديث تمييز الأزرار
  document.querySelectorAll('.date-filter-bar .btn-ghost').forEach(btn => {
    btn.style.background = '';
    btn.style.color = '';
  });
  event?.target?.style && (event.target.style.background = 'rgba(139,92,246,0.15)', event.target.style.color = 'var(--brand)');
}

function updateFilterInfo(range) {
  const infoEl = document.getElementById('historyFilterInfo');
  if (!infoEl) return;

  const labels = {
    'week': 'آخر أسبوع',
    'month': 'آخر شهر',
    '3months': 'آخر 3 شهور',
    'year': 'آخر سنة',
    'all': 'كل المعاملات'
  };

  infoEl.textContent = labels[range] || '';
}

function applyHistoryDateFilter() {
  // قراءة القيم من حقول الإدخال
  historyDateFrom = document.getElementById('historyDateFrom').value;
  historyDateTo = document.getElementById('historyDateTo').value;

  // إعادة تحميل البيانات
  if (currentSupplierId) {
    showHistory(currentSupplierId, historyDateFrom, historyDateTo);
  }
}

// ═══════════════════════════════════════════════════════════════
// 🌐 GLOBAL EXPORTS
// ═══════════════════════════════════════════════════════════════
window.loadSuppliers = loadSuppliers;
window.filterSuppliers = filterSuppliers;
window.openAddModal = openAddModal;
window.closeModal = closeModal;
window.saveSupplier = saveSupplier;
window.editSupplier = editSupplier;
window.deleteSupplier = deleteSupplier;
window.openPaymentModal = openPaymentModal;
window.closePaymentModal = closePaymentModal;
window.calculatePaymentRemaining = calculatePaymentRemaining;
window.savePayment = savePayment;
window.showHistory = showHistory;
window.closeHistoryModal = closeHistoryModal;
window.exportStatementPDF = exportStatementPDF;
window.shareWhatsApp = shareWhatsApp;
window.printStatement = printStatement;
window.setHistoryDateRange = setHistoryDateRange;
window.applyHistoryDateFilter = applyHistoryDateFilter;

// ═══════════════════════════════════════════════════════════════
// 📊 SUPPLIER SALES REPORT - كشف حساب مبيعات المورد
// ═══════════════════════════════════════════════════════════════

async function showSupplierSalesReport(supplierId) {
  const supplier = suppliers.find(s => s.id === supplierId);
  if (!supplier) {
    showToast('المورد غير موجود', 'error');
    return;
  }
  
  currentSupplierId = supplierId;
  
  // فتح مودال كشف المبيعات
  const modal = document.getElementById('supplierSalesReportModal');
  if (!modal) {
    showToast('مودال كشف المبيعات غير موجود', 'error');
    return;
  }
  
  document.getElementById('salesReportTitle').textContent = `كشف مبيعات: ${supplier.name}`;
  document.getElementById('salesReportBody').innerHTML = '<div style="text-align:center;padding:40px;">⏳ جاري التحميل...</div>';
  modal.classList.add('active');
  
  // تعيين التواريخ الافتراضية (آخر 3 أشهر)
  const today = new Date();
  const threeMonthsAgo = new Date();
  threeMonthsAgo.setMonth(threeMonthsAgo.getMonth() - 3);
  
  const dateFromInput = document.getElementById('salesReportDateFrom');
  const dateToInput = document.getElementById('salesReportDateTo');
  
  if (dateFromInput) dateFromInput.value = localDateStr(threeMonthsAgo);
  if (dateToInput) dateToInput.value = localDateStr(today);
  
  await loadSupplierSalesReport(supplierId);
}

async function loadSupplierSalesReport(supplierId) {
  if (!supplierId) supplierId = currentSupplierId;
  if (!supplierId) {
    showToast('معرف المورد غير موجود', 'error');
    return;
  }
  
  try {
    const fromDate = document.getElementById('salesReportDateFrom')?.value;
    const toDate = document.getElementById('salesReportDateTo')?.value;
    
    let url = `elos-db://supplier-sales-report?supplier_id=${supplierId}`;
    if (fromDate) url += `&from=${fromDate}`;
    if (toDate) url += `&to=${toDate}`;
    
    const response = await fetch(url);
    if (!response.ok) {
      const errorText = await response.text();
      throw new Error(errorText || 'فشل تحميل البيانات');
    }
    
    const data = await response.json();
    if (!data.success) throw new Error(data.error || 'فشل تحميل البيانات');
    
    renderSupplierSalesReport(data);
  } catch (error) {
    Logger.error('Load sales report error:', error);
    const body = document.getElementById('salesReportBody');
    if (body) {
      body.innerHTML = `
        <div class="empty-state">
          <div class="empty-state-icon">❌</div>
          <div class="empty-state-text">فشل تحميل البيانات: ${error.message}</div>
        </div>
      `;
    }
    showToast('فشل تحميل كشف المبيعات: ' + error.message, 'error');
  }
}

// ═══════════════════════════════════════════════════════════════════
// 🧾 صف كشف مبيعات المورد — اشتقاق واحد (Phase 5)
// ═══════════════════════════════════════════════════════════════════
// كان في **نسختين** من نفس الاشتقاق: واحدة في رندرر الشاشة وواحدة في
// رندرر الطباعة/الـPDF. الاتنين بيقروا نفس الراوت
// (`supplier-sales-report`) بنفس الفلاتر، بس كل واحد بيبني الصف بنفسه
// — يعني أي تعديل في واحد (اسم الجهاز، اسم العميل، الاتنين مهرّبين ولا
// لأ) لازم يتكرر في التاني، ونسيانه = المطبوع مختلف عن المعروض.
// الاشتقاق هنا مرة واحدة، والرندررين بيرسموا نفس الكائن.
function supplierSaleRow(sale) {
  return {
    customerName: sale.client_name_from_table || sale.customer_name || 'غير محدد',
    customerPhone: sale.customer_phone || '-',
    deviceName: `${sale.type || ''} ${sale.model || ''}`.trim() || 'جهاز',
    deviceDetails: `${sale.storage || ''} ${sale.color || ''}`.trim() || '',
    imei: sale.imei1 || '-'
  };
}

function renderSupplierSalesReport(data) {
  const { supplier, purchases, sales, stats } = data;
  const body = document.getElementById('salesReportBody');
  
  body.innerHTML = `
    <!-- ملخص الإحصائيات -->
    <div class="sales-report-summary">
      <div class="summary-card">
        <div class="summary-icon">📦</div>
        <div class="summary-content">
          <div class="summary-label">إجمالي المشتريات</div>
          <div class="summary-value">${stats.total_purchased} جهاز</div>
          <div class="summary-amount">${fmtMoney(stats.total_purchase_value, { abbrev: false })}</div>
        </div>
      </div>
      <div class="summary-card">
        <div class="summary-icon">💰</div>
        <div class="summary-content">
          <div class="summary-label">إجمالي المبيعات</div>
          <div class="summary-value">${stats.total_sold} جهاز</div>
          <div class="summary-amount">${fmtMoney(stats.total_sales_value, { abbrev: false })}</div>
        </div>
      </div>
    </div>
    
    <!-- أزرار التصدير -->
    <div class="export-buttons" style="margin: 20px 0; display: flex; gap: 12px; flex-wrap: wrap;">
      <button class="btn btn-primary" onclick="exportSupplierSalesPDF(${supplier.id})">
        📄 تصدير PDF
      </button>
      <button class="btn btn-secondary" onclick="printSupplierSalesReport(${supplier.id})">
        🖨️ طباعة
      </button>
    </div>
    
    <!-- جدول المبيعات -->
    <div class="sales-report-table">
      <h3 style="margin: 20px 0 10px; font-size: 18px; color: var(--text-primary);">📊 تفاصيل المبيعات</h3>
      <div style="overflow-x: auto;">
        <table style="width: 100%; border-collapse: collapse;">
          <thead>
            <tr style="background: var(--bg-secondary); border-bottom: 2px solid var(--border);">
              <th style="padding: 12px; text-align: right; font-weight: 600; color: var(--text-secondary);">#</th>
              <th style="padding: 12px; text-align: right; font-weight: 600; color: var(--text-secondary);">تاريخ البيع</th>
              <th style="padding: 12px; text-align: right; font-weight: 600; color: var(--text-secondary);">الجهاز</th>
              <th style="padding: 12px; text-align: right; font-weight: 600; color: var(--text-secondary);">IMEI</th>
              <th style="padding: 12px; text-align: right; font-weight: 600; color: var(--text-secondary);">اسم العميل</th>
              <th style="padding: 12px; text-align: right; font-weight: 600; color: var(--text-secondary);">هاتف العميل</th>
              <th style="padding: 12px; text-align: right; font-weight: 600; color: var(--text-secondary);">سعر البيع</th>
              <th style="padding: 12px; text-align: right; font-weight: 600; color: var(--text-secondary);">الخصم</th>
            </tr>
          </thead>
          <tbody>
            ${sales.length === 0 ? `
              <tr>
                <td colspan="8" style="padding: 40px; text-align: center; color: var(--text-secondary);">
                  <div>لا توجد مبيعات في الفترة المحددة</div>
                </td>
              </tr>
            ` : sales.map((sale, idx) => {
              const { customerName, customerPhone, deviceName, deviceDetails, imei } = supplierSaleRow(sale);
              
              return `
                <tr style="border-bottom: 1px solid var(--border); transition: background 0.2s;" onmouseover="this.style.background='var(--bg-secondary)'" onmouseout="this.style.background='transparent'">
                  <td style="padding: 12px; text-align: center; color: var(--text-secondary);">${idx + 1}</td>
                  <td style="padding: 12px; color: var(--text-primary);">${formatDate(sale.sale_date)}</td>
                  <td style="padding: 12px;">
                    <strong style="color: var(--text-primary);">${escapeHtml(deviceName)}</strong>
                    ${deviceDetails ? `<br><small style="color: var(--text-secondary); font-size: 11px;">${escapeHtml(deviceDetails)}</small>` : ''}
                  </td>
                  <td style="padding: 12px; font-family: monospace; font-size: 11px; color: var(--text-secondary);">${escapeHtml(imei)}</td>
                  <td style="padding: 12px; color: var(--text-primary);">${escapeHtml(customerName)}</td>
                  <td style="padding: 12px; color: var(--text-secondary);">${escapeHtml(customerPhone)}</td>
                  <td style="padding: 12px; font-weight: 600; color: var(--text-primary);">${fmtMoney(sale.sell_price, { abbrev: false })}</td>
                  <td style="padding: 12px; color: var(--warning);">${fmtMoney(sale.discount || 0, { abbrev: false })}</td>
                </tr>
              `;
            }).join('')}
          </tbody>
        </table>
      </div>
    </div>
  `;
}

function closeSupplierSalesReport() {
  const modal = document.getElementById('supplierSalesReportModal');
  if (modal) {
    modal.classList.remove('active');
  }
}

async function exportSupplierSalesPDF(supplierId) {
  const supplier = suppliers.find(s => s.id === supplierId);
  if (!supplier) {
    showToast('المورد غير موجود', 'error');
    return;
  }

  try {
    showToast('⏳ جاري إنشاء كشف المبيعات...', 'info');

    // جلب البيانات
    const fromDate = document.getElementById('salesReportDateFrom')?.value;
    const toDate = document.getElementById('salesReportDateTo')?.value;
    
    let url = `elos-db://supplier-sales-report?supplier_id=${supplierId}`;
    if (fromDate) url += `&from=${fromDate}`;
    if (toDate) url += `&to=${toDate}`;
    
    const response = await fetch(url);
    if (!response.ok) throw new Error('فشل تحميل البيانات');
    
    const data = await response.json();
    if (!data.success) throw new Error(data.error || 'فشل تحميل البيانات');
    
    const { supplier: supplierData, purchases, sales, stats } = data;

    // تحميل المكتبات
    await loadPDFLibraries();

    const { jsPDF } = window.jspdf;
    const pdf = new jsPDF('p', 'mm', 'a4');
    const pageWidth = pdf.internal.pageSize.getWidth();
    const pageHeight = pdf.internal.pageSize.getHeight();
    const margin = 10;
    const contentWidth = pageWidth - (margin * 2);

    // تقسيم المبيعات - 8 في كل صفحة (لأن الجدول أوسع)
    const ROWS_PER_PAGE = 8;
    const totalPages = Math.max(1, Math.ceil(sales.length / ROWS_PER_PAGE));

    for (let page = 0; page < totalPages; page++) {
      // الحصول على المبيعات الخاصة بهذه الصفحة
      const startIdx = page * ROWS_PER_PAGE;
      const pageSales = sales.slice(startIdx, startIdx + ROWS_PER_PAGE);

      // إنشاء محتوى HTML لهذه الصفحة
      const printContent = generateSupplierSalesReportHTML(
        supplierData, 
        pageSales, 
        purchases, 
        stats, 
        page + 1, 
        totalPages, 
        startIdx,
        fromDate,
        toDate
      );

      // إنشاء iframe مخفي
      const iframe = document.createElement('iframe');
      iframe.style.cssText = 'position:fixed;left:-9999px;top:0;width:794px;';
      document.body.appendChild(iframe);
      iframe.contentDocument.write(printContent);
      iframe.contentDocument.close();

      // انتظار تحميل المحتوى
      await new Promise(resolve => setTimeout(resolve, 500));

      const body = iframe.contentDocument.body;

      // تحويل لـ canvas
      const canvas = await html2canvas(body, {
        scale: 2,
        useCORS: true,
        allowTaint: true,
        backgroundColor: '#ffffff',
        width: 794,
        windowWidth: 794
      });

      const imgData = canvas.toDataURL('image/jpeg', 0.95);
      const imgWidth = contentWidth;
      const imgHeight = (canvas.height * contentWidth) / canvas.width;

      // إضافة صفحة جديدة (ما عدا الأولى)
      if (page > 0) {
        pdf.addPage();
      }

      pdf.addImage(imgData, 'JPEG', margin, margin, imgWidth, imgHeight);

      // تنظيف الـ iframe
      document.body.removeChild(iframe);
    }

    // حفظ الملف
    const dateRange = fromDate && toDate 
      ? `${fromDate}_${toDate}` 
      : localDateStr();
    const fileName = `كشف_مبيعات_${supplierData.name.replace(/\s+/g, '_')}_${dateRange}.pdf`;
    pdf.save(fileName);

    showToast('✅ تم حفظ كشف المبيعات بنجاح', 'success');

  } catch (error) {
    Logger.error('Export sales PDF error:', error);
    showToast('فشل إنشاء كشف المبيعات: ' + error.message, 'error');
  }
}

function generateSupplierSalesReportHTML(supplier, sales, purchases, stats, currentPage = 1, totalPages = 1, startIdx = 0, fromDate = null, toDate = null) {
  const settings = JSON.parse(localStorage.getItem('appSettings') || '{}');
  const companyName = settings.companyName || 'ElOs Accounting System';
  const companyLogo = settings.companyLogo || null;
  const today = new Date().toLocaleDateString('ar-EG-u-nu-latn', {
    year: 'numeric',
    month: 'long',
    day: 'numeric'
  });

  // تحديد اتجاه اللوجو
  const logoHTML = companyLogo
    ? `<img src="${companyLogo}" alt="Logo" style="width: 60px; height: 60px; object-fit: contain; border-radius: 10px;">`
    : `<div style="width: 60px; height: 60px; background: linear-gradient(135deg, #8b5cf6, #a855f7); border-radius: 10px; display: flex; align-items: center; justify-content: center; color: white; font-size: 24px; font-weight: bold;">${companyName.charAt(0)}</div>`;

  // رقم الصفحة
  const pageInfo = totalPages > 1 ? `<span style="font-size: 12px; color: #666;">صفحة ${currentPage} من ${totalPages}</span>` : '';

  // نطاق التاريخ
  const dateRange = fromDate && toDate 
    ? `من ${new Date(fromDate).toLocaleDateString('ar-EG-u-nu-latn')} إلى ${new Date(toDate).toLocaleDateString('ar-EG-u-nu-latn')}`
    : 'جميع الفترات';

  const __supplierSalesHTML = `
    <!DOCTYPE html>
    <html lang="ar" dir="rtl">
    <head>
      <meta charset="UTF-8">
      <title>كشف مبيعات - ${escapeHtml(supplier.name)}</title>
      <!-- بدون خط خارجي (يعمل offline): يستخدم Cairo إن كان مثبتاً على النظام وإلا Segoe UI/Tahoma -->
      <style>
        * { margin: 0; padding: 0; box-sizing: border-box; }
        body {
          font-family: 'Cairo', 'Segoe UI', Tahoma, sans-serif;
          background: white;
          color: #1a1a2e;
          padding: 30px;
          line-height: 1.6;
          direction: rtl;
        }
        .header {
          display: flex;
          justify-content: space-between;
          align-items: center;
          border-bottom: 3px solid #8b5cf6;
          padding-bottom: 20px;
          margin-bottom: 25px;
        }
        .company-info {
          display: flex;
          align-items: center;
          gap: 15px;
        }
        .company-info h1 {
          font-size: 26px;
          color: #8b5cf6;
          font-weight: 800;
        }
        .company-info p {
          color: #666;
          font-size: 12px;
        }
        .report-info {
          text-align: left;
        }
        .report-info h2 {
          font-size: 18px;
          color: #333;
          margin-bottom: 5px;
        }
        .report-info p {
          font-size: 12px;
          color: #666;
        }
        .supplier-card {
          background: linear-gradient(135deg, #f8f9fa 0%, #e9ecef 100%);
          border-radius: 12px;
          padding: 20px;
          margin-bottom: 25px;
          border-right: 5px solid #8b5cf6;
        }
        .supplier-card h3 {
          font-size: 20px;
          color: #333;
          margin-bottom: 10px;
          font-weight: 700;
        }
        .supplier-card .info-row {
          display: flex;
          gap: 40px;
          margin-top: 8px;
          flex-wrap: wrap;
        }
        .supplier-card .info-item {
          display: flex;
          align-items: center;
          gap: 8px;
          font-size: 14px;
        }
        .supplier-card .info-item .label {
          color: #666;
        }
        .supplier-card .info-item .value {
          font-weight: 600;
          color: #333;
        }
        .summary-cards {
          display: grid;
          grid-template-columns: repeat(2, 1fr);
          gap: 15px;
          margin-bottom: 25px;
        }
        .summary-card {
          background: white;
          border: 2px solid #eee;
          border-radius: 12px;
          padding: 18px;
          text-align: center;
        }
        .summary-card.purchase { border-top: 4px solid #ef4444; }
        .summary-card.sales { border-top: 4px solid #3b82f6; }
        .summary-card .label {
          font-size: 12px;
          color: #666;
          margin-bottom: 8px;
          font-weight: 600;
        }
        .summary-card .value {
          font-size: 20px;
          font-weight: 800;
          margin-bottom: 4px;
        }
        .summary-card .sub-value {
          font-size: 11px;
          color: #999;
        }
        .summary-card.purchase .value { color: #ef4444; }
        .summary-card.sales .value { color: #3b82f6; }
        .section-title {
          font-size: 16px;
          font-weight: 700;
          color: #333;
          margin-bottom: 12px;
          display: flex;
          align-items: center;
          gap: 8px;
        }
        table {
          width: 100%;
          border-collapse: collapse;
          margin-top: 10px;
          font-size: 11px;
        }
        th {
          background: #8b5cf6;
          color: white;
          padding: 10px 8px;
          text-align: right;
          font-weight: 700;
          font-size: 10px;
        }
        th:first-child { border-radius: 0 8px 0 0; }
        th:last-child { border-radius: 8px 0 0 0; }
        td {
          padding: 10px 8px;
          border-bottom: 1px solid #eee;
          font-size: 10px;
        }
        tr:nth-child(even) {
          background: #f8f9fa;
        }
        .device-info {
          font-weight: 600;
          color: #333;
        }
        .device-details {
          font-size: 9px;
          color: #666;
          margin-top: 2px;
        }
        .imei {
          font-family: 'Courier New', monospace;
          font-size: 9px;
          color: #666;
        }
        .customer-name {
          font-weight: 600;
          color: #333;
        }
        .customer-phone {
          font-size: 9px;
          color: #666;
          margin-top: 2px;
        }
        .amount {
          font-weight: 700;
          font-size: 11px;
        }
        .amount.sale { color: #3b82f6; }
        .amount.discount { color: #f59e0b; }
        .footer {
          margin-top: 30px;
          padding-top: 15px;
          border-top: 2px solid #eee;
          text-align: center;
          color: #666;
          font-size: 11px;
        }
        .footer p { margin: 3px 0; }
        tr {
          page-break-inside: avoid !important;
          break-inside: avoid !important;
        }
        thead {
          display: table-header-group;
        }
        tbody tr {
          page-break-inside: avoid !important;
          break-inside: avoid !important;
        }
      </style>
    </head>
    <body>
      <div class="header">
        <div class="company-info">
          ${logoHTML}
          <div>
            <h1>${companyName}</h1>
            <p>كشف حساب مبيعات المورد</p>
          </div>
        </div>
        <div class="report-info">
          <h2>📊 كشف مبيعات المورد</h2>
          <p>تاريخ التقرير: ${today}</p>
          <p>الفترة: ${dateRange}</p>
          ${pageInfo}
        </div>
      </div>

      <div class="supplier-card">
        <h3>${escapeHtml(supplier.name)}</h3>
        <div class="info-row">
          <div class="info-item">
            <span class="label">الهاتف:</span>
            <span class="value">${escapeHtml(supplier.phone || 'غير محدد')}</span>
          </div>
          <div class="info-item">
            <span class="label">العنوان:</span>
            <span class="value">${escapeHtml(supplier.address || 'غير محدد')}</span>
          </div>
        </div>
      </div>

      <div class="summary-cards">
        <div class="summary-card purchase">
          <div class="label">إجمالي المشتريات</div>
          <div class="value">${stats.total_purchased}</div>
          <div class="sub-value">${fmtMoney(stats.total_purchase_value, { abbrev: false })}</div>
        </div>
        <div class="summary-card sales">
          <div class="label">إجمالي المبيعات</div>
          <div class="value">${stats.total_sold}</div>
          <div class="sub-value">${fmtMoney(stats.total_sales_value, { abbrev: false })}</div>
        </div>
      </div>

      <div class="section-title">
        <span>📋</span>
        <span>تفاصيل المبيعات ${startIdx > 0 ? `(من ${startIdx + 1} إلى ${startIdx + sales.length})` : ''}</span>
      </div>

      <table>
        <thead>
          <tr>
            <th>#</th>
            <th>تاريخ البيع</th>
            <th>الجهاز</th>
            <th>IMEI</th>
            <th>اسم العميل</th>
            <th>هاتف العميل</th>
            <th>سعر البيع</th>
            <th>الخصم</th>
          </tr>
        </thead>
        <tbody>
          ${sales.length === 0 ? `
            <tr>
              <td colspan="8" style="text-align: center; padding: 40px; color: #666;">
                لا توجد مبيعات في الفترة المحددة
              </td>
            </tr>
          ` : sales.map((sale, idx) => {
            const { customerName, customerPhone, deviceName, deviceDetails, imei } = supplierSaleRow(sale);
            const saleDate = new Date(sale.sale_date).toLocaleDateString('ar-EG-u-nu-latn', {
              year: 'numeric',
              month: 'short',
              day: 'numeric',
              hour: '2-digit',
              minute: '2-digit'
            });
            
            return `
              <tr>
                <td style="text-align: center; color: #666;">${startIdx + idx + 1}</td>
                <td style="color: #333;">${saleDate}</td>
                <td>
                  <div class="device-info">${escapeHtml(deviceName)}</div>
                  ${deviceDetails ? `<div class="device-details">${escapeHtml(deviceDetails)}</div>` : ''}
                </td>
                <td class="imei">${escapeHtml(imei)}</td>
                <td>
                  <div class="customer-name">${escapeHtml(customerName)}</div>
                </td>
                <td>
                  <div class="customer-phone">${escapeHtml(customerPhone)}</div>
                </td>
                <td class="amount sale">${fmtMoney(sale.sell_price, { abbrev: false })}</td>
                <td class="amount discount">${fmtMoney(sale.discount || 0, { abbrev: false })}</td>
              </tr>
            `;
          }).join('')}
        </tbody>
      </table>

      <div class="footer">
        <p><strong>${companyName}</strong></p>
        <p>تم إنشاء هذا التقرير تلقائياً من نظام ElOs Accounting</p>
        <p>تاريخ الإنشاء: ${today}</p>
      </div>
    </body>
    </html>
  `;

  // 💱 استبدال رمز العملة الثابت (ج.م) بعملة النظام
  try {
    const _cur = (settings.currency || '').trim();
    if (_cur && _cur !== 'ج.م') return __supplierSalesHTML.replace(/ج\.م/g, _cur);
  } catch (e) {}
  return __supplierSalesHTML;
}

function printSupplierSalesReport(supplierId) {
  const supplier = suppliers.find(s => s.id === supplierId);
  if (!supplier) {
    showToast('المورد غير موجود', 'error');
    return;
  }

  // جلب البيانات
  const fromDate = document.getElementById('salesReportDateFrom')?.value;
  const toDate = document.getElementById('salesReportDateTo')?.value;
  
  let url = `elos-db://supplier-sales-report?supplier_id=${supplierId}`;
  if (fromDate) url += `&from=${fromDate}`;
  if (toDate) url += `&to=${toDate}`;
  
  fetch(url)
    .then(res => res.json())
    .then(data => {
      if (!data.success) throw new Error(data.error || 'فشل تحميل البيانات');
      
      const { supplier: supplierData, purchases, sales, stats } = data;
      
      // إنشاء محتوى HTML للطباعة
      const printContent = generateSupplierSalesReportHTML(
        supplierData,
        sales,
        purchases,
        stats,
        1,
        1,
        0,
        fromDate,
        toDate
      );
      
      // فتح نافذة طباعة
      const printWindow = window.open('', '_blank');
      printWindow.document.write(printContent);
      printWindow.document.close();
      
      // انتظار تحميل الصور ثم الطباعة
      setTimeout(() => {
        printWindow.print();
      }, 500);
    })
    .catch(error => {
      Logger.error('Print sales report error:', error);
      showToast('فشل تحميل البيانات للطباعة: ' + error.message, 'error');
    });
}

window.showSupplierSalesReport = showSupplierSalesReport;
window.loadSupplierSalesReport = loadSupplierSalesReport;
window.closeSupplierSalesReport = closeSupplierSalesReport;
window.exportSupplierSalesPDF = exportSupplierSalesPDF;
window.printSupplierSalesReport = printSupplierSalesReport;

// ═══════════════════════════════════════════════════════════════
// 📤 EXPORT SUPPLIERS TO CSV
// ═══════════════════════════════════════════════════════════════
// 📤 المسار غير المرقّم ليه **سقف 500 مورد**، يعني محل عنده 600 مورد
//    بيصدّر 500 ويسكت. بنسحب كل الصفحات صراحةً.
async function fetchAllSuppliers() {
  const allSuppliers = [];
  let _page = 1, _totalPages = 1;
  do {
    const response = await fetch(`elos-db://suppliers?page=${_page}&pageSize=200`);
    if (!response.ok) throw new Error(await response.text());
    const body = await response.json();
    allSuppliers.push(...(Array.isArray(body) ? body : (body.data || [])));
    _totalPages = (body.pagination && body.pagination.totalPages) || 1;
    _page++;
  } while (_page <= _totalPages && _page < 200);
  return allSuppliers;
}

// ═══════════════════════════════════════════════════════════════
// 📊 EXPORT SUPPLIER BALANCES TO EXCEL — زي «المديونيات Excel» في العملاء
// ═══════════════════════════════════════════════════════════════
// موجب = مستحق للمورد عندنا (شيت أول)، سالب = عليه لنا (شيت تاني لو فيه).
// مترتبين من الأكبر للأصغر وفي آخر كل شيت سطر الإجمالي.
async function exportSupplierBalancesExcel() {
  try {
    if (typeof XLSX === 'undefined') { showToast('❌ مكتبة Excel مش متاحة', 'error'); return; }
    showToast('📊 جاري تجهيز ملف أرصدة الموردين...', 'info');

    const all = await fetchAllSuppliers();
    const bal = (s) => Number(s.balance) || 0;
    const weOwe = all.filter(s => bal(s) > 0.005).sort((a, b) => bal(b) - bal(a));
    const theyOwe = all.filter(s => bal(s) < -0.005).sort((a, b) => bal(a) - bal(b));

    if (!weOwe.length && !theyOwe.length) {
      showToast('✅ كل الموردين متوازنين', 'info');
      return;
    }

    const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
    const buildSheet = (title, amountLabel, list) => {
      const header = ['م', 'اسم المورد', 'الهاتف', 'العنوان', amountLabel];
      const total = round2(list.reduce((s, x) => s + Math.abs(bal(x)), 0));
      const aoa = [
        [`${title} — ${localDateStr()}`],
        header,
        ...list.map((s, i) => [i + 1, s.name || '', s.phone ? String(s.phone) : '', s.address || '', round2(Math.abs(bal(s)))]),
        ['', `الإجمالي (${list.length} مورد)`, '', '', total],
      ];
      const ws = XLSX.utils.aoa_to_sheet(aoa);
      ws['!cols'] = [{ wch: 5 }, { wch: 28 }, { wch: 15 }, { wch: 28 }, { wch: 16 }];
      ws['!merges'] = [{ s: { r: 0, c: 0 }, e: { r: 0, c: header.length - 1 } }];
      // الهاتف نص صريح (الصفر اللي على الشمال)، والمبلغ بفاصل الآلاف
      for (let r = 2; r < aoa.length; r++) {
        const phone = ws[XLSX.utils.encode_cell({ r, c: 2 })];
        if (phone) phone.t = 's';
        const amt = ws[XLSX.utils.encode_cell({ r, c: 4 })];
        if (amt && amt.t === 'n') amt.z = '#,##0.00';
      }
      return ws;
    };

    const wb = XLSX.utils.book_new();
    wb.Workbook = { Views: [{ RTL: true }] }; // الشيت يفتح من اليمين
    if (weOwe.length) XLSX.utils.book_append_sheet(wb, buildSheet('مستحق للموردين', 'المستحق له', weOwe), 'مستحق للموردين');
    if (theyOwe.length) XLSX.utils.book_append_sheet(wb, buildSheet('موردين عليهم لنا', 'المستحق لنا', theyOwe), 'موردين عليهم لنا');
    XLSX.writeFile(wb, `أرصدة_الموردين_${localDateStr()}.xlsx`);

    showToast(`✅ تم تصدير ${weOwe.length + theyOwe.length} مورد`, 'success');
  } catch (error) {
    Logger.error('[EXPORT-SUPPLIER-BALANCES] Failed:', error);
    showToast('❌ فشل تصدير أرصدة الموردين', 'error');
  }
}

async function exportSuppliersToCSV() {
  try {
    showToast('📊 جاري تصدير بيانات الموردين...', 'info');

    const allSuppliers = await fetchAllSuppliers();

    if (!allSuppliers || allSuppliers.length === 0) {
      showToast('⚠️ لا توجد بيانات للتصدير', 'warning');
      return;
    }

    // إنشاء محتوى CSV
    const headers = ['الاسم', 'الهاتف', 'العنوان', 'الرصيد الافتتاحي', 'ملاحظات'];
    let csv = headers.join(',') + '\n';

    allSuppliers.forEach(supplier => {
      // ⚠️ العمود ده «رصيد افتتاحي» بالاسم وبالمعنى — بنصدّر
      //    `opening_balance` مش `balance`. كان بيصدّر الرصيد **الحالي**
      //    (افتتاحي + دفتر الحركات)، فدورة تصدير→استيراد كانت بتحوّل
      //    أثر الدفتر لرصيد افتتاحي **والدفتر لسه موجود** = ازدواج.
      const balanceToExport = supplier.opening_balance ?? 0;
      const row = [
        `"${(supplier.name || '').replace(/"/g, '""')}"`,
        `"${(supplier.phone || '').replace(/"/g, '""')}"`,
        `"${(supplier.address || '').replace(/"/g, '""')}"`,
        balanceToExport,
        `"${(supplier.notes || '').replace(/"/g, '""')}"`
      ];
      csv += row.join(',') + '\n';
    });

    // إنشاء رابط التحميل
    const blob = new Blob(['\ufeff' + csv], { type: 'text/csv;charset=utf-8;' });
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    link.download = `الموردين_${localDateStr()}.csv`;
    link.click();

    showToast(`✅ تم تصدير ${allSuppliers.length} مورد بنجاح`, 'success');

  } catch (error) {
    Logger.error('[EXPORT] Failed:', error);
    showToast('❌ فشل التصدير', 'error');
  }
}

// ═══════════════════════════════════════════════════════════════
// 📥 IMPORT SUPPLIERS FROM CSV
// ═══════════════════════════════════════════════════════════════
let supplierImportData = [];
let supplierImportMode = 'add'; // 'add' أو 'update'

function openSuppliersImportModal() {
  // إنشاء modal الاستيراد إذا لم يكن موجوداً
  let modal = document.getElementById('suppliersImportModal');
  if (!modal) {
    modal = document.createElement('div');
    modal.id = 'suppliersImportModal';
    modal.className = 'modal-overlay';
    modal.innerHTML = `
      <div class="modal-content" style="max-width: 800px;">
        <div class="modal-header">
          <h3 class="modal-title"><span>📥</span> <span class="arabic-text">استيراد الموردين</span></h3>
          <button class="modal-close" onclick="closeSuppliersImportModal()">✕</button>
        </div>
        <div class="modal-body" style="padding: 20px;">
          <!-- منطقة السحب والإفلات -->
          <div id="suppliersImportDropZone" style="border: 2px dashed var(--border); border-radius: 12px; padding: 30px 20px; text-align: center; cursor: pointer; transition: all 0.3s;" onclick="document.getElementById('suppliersImportFileInput').click()">
            <div style="font-size: 48px; margin-bottom: 15px;">📄</div>
            <p style="color: var(--text-secondary); margin-bottom: 10px;">اسحب ملف CSV هنا أو اضغط للاختيار</p>
            <p style="font-size: 12px; color: var(--text-secondary);">الأعمدة: الاسم، الهاتف، العنوان، الرصيد الافتتاحي، ملاحظات</p>
          </div>
          <input type="file" id="suppliersImportFileInput" accept=".csv" style="display: none;" onchange="handleSuppliersImportFile(event)">

          <!-- معلومات الملف -->
          <div id="suppliersImportFileInfo" style="display: none; margin-top: 15px; padding: 12px; background: var(--bg-tertiary); border-radius: 8px;">
            <div style="display: flex; align-items: center; justify-content: space-between;">
              <div style="display: flex; align-items: center; gap: 10px;">
                <span style="font-size: 24px;">📄</span>
                <div>
                  <div id="suppliersImportFileName" style="font-weight: 600;"></div>
                  <div id="suppliersImportFileCount" style="font-size: 12px; color: var(--text-secondary);"></div>
                </div>
              </div>
              <button class="btn btn-ghost" style="padding: 6px 12px; font-size: 12px;" onclick="document.getElementById('suppliersImportFileInput').click()">
                🔄 تغيير الملف
              </button>
            </div>
          </div>

          <!-- وضع الاستيراد -->
          <div id="suppliersImportModeSection" style="display: none; margin-top: 15px; padding: 15px; background: var(--bg-tertiary); border-radius: 8px;">
            <label style="font-weight: 600; margin-bottom: 10px; display: block;">⚙️ وضع الاستيراد:</label>
            <div style="display: flex; gap: 15px; flex-wrap: wrap;">
              <label style="display: flex; align-items: center; gap: 8px; cursor: pointer; padding: 10px 15px; background: var(--bg-secondary); border-radius: 8px; border: 2px solid var(--border); transition: all 0.3s;" id="supplierImportModeAdd">
                <input type="radio" name="supplierImportMode" value="add" checked onchange="setSupplierImportMode('add')" style="accent-color: var(--accent);">
                <div>
                  <div style="font-weight: 600;">➕ إضافة جديد فقط</div>
                  <div style="font-size: 11px; color: var(--text-secondary);">تجاهل الموردين الموجودين</div>
                </div>
              </label>
              <label style="display: flex; align-items: center; gap: 8px; cursor: pointer; padding: 10px 15px; background: var(--bg-secondary); border-radius: 8px; border: 2px solid var(--border); transition: all 0.3s;" id="supplierImportModeUpdate">
                <input type="radio" name="supplierImportMode" value="update" onchange="setSupplierImportMode('update')" style="accent-color: var(--warning);">
                <div>
                  <div style="font-weight: 600;">🔄 تحديث الموجودين</div>
                  <div style="font-size: 11px; color: var(--text-secondary);">تحديث بالهاتف + إضافة الجدد</div>
                </div>
              </label>
            </div>
          </div>

          <!-- معاينة البيانات -->
          <div id="suppliersImportPreview" style="display: none; margin-top: 15px;">
            <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 10px;">
              <label style="font-weight: 600;">👁️ معاينة البيانات:</label>
              <span id="suppliersPreviewStats" style="font-size: 12px; color: var(--text-secondary);"></span>
            </div>
            <div style="max-height: 250px; overflow: auto; border: 1px solid var(--border); border-radius: 8px;">
              <table style="width: 100%; border-collapse: collapse; font-size: 12px;">
                <thead style="position: sticky; top: 0; background: var(--bg-tertiary);">
                  <tr>
                    <th style="padding: 8px; text-align: right; border-bottom: 1px solid var(--border);">الحالة</th>
                    <th style="padding: 8px; text-align: right; border-bottom: 1px solid var(--border);">الاسم</th>
                    <th style="padding: 8px; text-align: right; border-bottom: 1px solid var(--border);">الهاتف</th>
                    <th style="padding: 8px; text-align: right; border-bottom: 1px solid var(--border);">العنوان</th>
                    <th style="padding: 8px; text-align: right; border-bottom: 1px solid var(--border);">الرصيد</th>
                  </tr>
                </thead>
                <tbody id="suppliersPreviewTableBody"></tbody>
              </table>
            </div>
          </div>

          <!-- زر الاستيراد -->
          <button id="suppliersImportBtn" class="btn btn-primary" style="width: 100%; margin-top: 20px; padding: 12px;" onclick="executeSuppliersImport()" disabled>
            📥 استيراد البيانات
          </button>

          <!-- ملاحظة النموذج -->
          <div style="margin-top: 15px; padding: 12px; background: rgba(139,92,246,0.1); border-radius: 8px;">
            <p style="font-size: 12px; color: var(--accent); margin: 0;">
              💡 <strong>ملاحظة:</strong> يمكنك تحميل
              <a href="#" onclick="downloadSuppliersTemplate(); return false;" style="color: var(--accent); text-decoration: underline;">نموذج CSV</a>
              للمساعدة في تنسيق البيانات
            </p>
          </div>
        </div>
      </div>
    `;
    document.body.appendChild(modal);
    setupSuppliersImportDragDrop();
  }

  supplierImportData = [];
  supplierImportMode = 'add';
  document.getElementById('suppliersImportFileInput').value = '';
  document.getElementById('suppliersImportFileInfo').style.display = 'none';
  document.getElementById('suppliersImportModeSection').style.display = 'none';
  document.getElementById('suppliersImportPreview').style.display = 'none';
  document.getElementById('suppliersImportBtn').disabled = true;
  modal.classList.add('active');
}

function setSupplierImportMode(mode) {
  supplierImportMode = mode;
  // تحديث تنسيق الأزرار
  const addBtn = document.getElementById('supplierImportModeAdd');
  const updateBtn = document.getElementById('supplierImportModeUpdate');
  if (mode === 'add') {
    addBtn.style.borderColor = 'var(--accent)';
    addBtn.style.background = 'rgba(139,92,246,0.1)';
    updateBtn.style.borderColor = 'var(--border)';
    updateBtn.style.background = 'var(--bg-secondary)';
  } else {
    updateBtn.style.borderColor = 'var(--warning)';
    updateBtn.style.background = 'rgba(245,158,11,0.1)';
    addBtn.style.borderColor = 'var(--border)';
    addBtn.style.background = 'var(--bg-secondary)';
  }
  // إعادة تحليل المعاينة
  if (supplierImportData.length > 0) {
    renderSuppliersImportPreview();
  }
}
window.setSupplierImportMode = setSupplierImportMode;

function closeSuppliersImportModal() {
  const modal = document.getElementById('suppliersImportModal');
  if (modal) modal.classList.remove('active');
  supplierImportData = [];
}

function setupSuppliersImportDragDrop() {
  const dropZone = document.getElementById('suppliersImportDropZone');
  if (!dropZone) return;

  dropZone.addEventListener('dragover', (e) => {
    e.preventDefault();
    dropZone.style.borderColor = 'var(--accent)';
    dropZone.style.background = 'rgba(139,92,246,0.1)';
  });

  dropZone.addEventListener('dragleave', (e) => {
    e.preventDefault();
    dropZone.style.borderColor = 'var(--border)';
    dropZone.style.background = 'transparent';
  });

  dropZone.addEventListener('drop', (e) => {
    e.preventDefault();
    dropZone.style.borderColor = 'var(--border)';
    dropZone.style.background = 'transparent';

    const file = e.dataTransfer.files[0];
    if (file && file.name.endsWith('.csv')) {
      processSuppliersImportFile(file);
    } else {
      showToast('⚠️ يرجى اختيار ملف CSV', 'warning');
    }
  });
}

function handleSuppliersImportFile(event) {
  const file = event.target.files[0];
  if (!file) return;

  if (!file.name.endsWith('.csv')) {
    showToast('⚠️ يرجى اختيار ملف CSV', 'warning');
    return;
  }

  processSuppliersImportFile(file);
}

function processSuppliersImportFile(file) {
  const reader = new FileReader();
  reader.onload = async function(e) {
    const content = e.target.result;
    supplierImportData = parseSuppliersCSV(content);

    document.getElementById('suppliersImportFileName').textContent = file.name;
    document.getElementById('suppliersImportFileCount').textContent = `${supplierImportData.length} مورد`;
    document.getElementById('suppliersImportFileInfo').style.display = 'block';

    if (supplierImportData.length > 0) {
      // إظهار وضع الاستيراد والمعاينة
      document.getElementById('suppliersImportModeSection').style.display = 'block';
      document.getElementById('suppliersImportPreview').style.display = 'block';
      document.getElementById('suppliersImportBtn').disabled = false;

      // رسم المعاينة
      await renderSuppliersImportPreview();

      showToast(`✅ تم قراءة ${supplierImportData.length} مورد من الملف`, 'success');
    } else {
      document.getElementById('suppliersImportModeSection').style.display = 'none';
      document.getElementById('suppliersImportPreview').style.display = 'none';
      showToast('⚠️ الملف فارغ أو غير صالح', 'warning');
    }
  };
  // CSV من Excel بيتحفظ windows-1256 — القراءة UTF-8 مباشرة كانت بتبوّظ العربي (js/csv-decode.js)
  window.elosReadCsvText(file).then(text => reader.onload({ target: { result: text } }))
    .catch(err => showToast('تعذّر قراءة الملف: ' + (err && err.message || err), 'error'));
}

async function renderSuppliersImportPreview() {
  const tbody = document.getElementById('suppliersPreviewTableBody');
  const statsEl = document.getElementById('suppliersPreviewStats');

  // جلب الموردين الحاليين للمقارنة
  let existingSuppliers = [];
  try {
    const response = await fetch('elos-db://suppliers');
    existingSuppliers = await response.json();
  } catch (e) {}

  // إنشاء map للبحث السريع بالهاتف
  const existingByPhone = {};
  existingSuppliers.forEach(s => {
    if (s.phone) existingByPhone[s.phone.trim()] = s;
  });

  let newCount = 0;
  let updateCount = 0;
  let skipCount = 0;

  let html = '';
  supplierImportData.forEach((supplier, index) => {
    const existing = supplier.phone ? existingByPhone[supplier.phone.trim()] : null;
    let status, statusColor, statusIcon;

    if (existing) {
      if (supplierImportMode === 'update') {
        status = 'تحديث';
        statusColor = 'var(--warning)';
        statusIcon = '🔄';
        updateCount++;
      } else {
        status = 'تجاهل';
        statusColor = 'var(--text-secondary)';
        statusIcon = '⏭️';
        skipCount++;
      }
    } else {
      status = 'جديد';
      statusColor = 'var(--success)';
      statusIcon = '✨';
      newCount++;
    }

    // تمييز supplier لاستخدامه لاحقاً
    supplier._existing = existing;
    supplier._status = status;

    html += `
      <tr style="border-bottom: 1px solid var(--border); ${existing && supplierImportMode === 'add' ? 'opacity: 0.5;' : ''}">
        <td style="padding: 8px;">
          <span style="display: inline-flex; align-items: center; gap: 4px; padding: 3px 8px; border-radius: 12px; font-size: 11px; background: ${statusColor}20; color: ${statusColor};">
            ${statusIcon} ${status}
          </span>
        </td>
        <td style="padding: 8px; font-weight: 600;">${escapeHtml(supplier.name || '-')}</td>
        <td style="padding: 8px; direction: ltr; font-family: monospace;">${escapeHtml(supplier.phone || '-')}</td>
        <td style="padding: 8px; max-width: 150px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;">${escapeHtml(supplier.address || '-')}</td>
        <td style="padding: 8px; font-family: monospace;">${Number(supplier.opening_balance) || 0}</td>
      </tr>
    `;
  });

  tbody.innerHTML = html;

  // تحديث الإحصائيات
  if (supplierImportMode === 'add') {
    statsEl.innerHTML = `<span style="color: var(--success);">✨ ${newCount} جديد</span> | <span style="color: var(--text-secondary);">⏭️ ${skipCount} تجاهل</span>`;
  } else {
    statsEl.innerHTML = `<span style="color: var(--success);">✨ ${newCount} جديد</span> | <span style="color: var(--warning);">🔄 ${updateCount} تحديث</span>`;
  }
}

function parseSuppliersCSV(content) {
  const lines = content.split('\n').filter(line => line.trim());
  if (lines.length < 2) return [];

  // تجاهل السطر الأول (العناوين)
  const data = [];

  for (let i = 1; i < lines.length; i++) {
    const values = parseSupplierCSVLine(lines[i]);
    if (values.length >= 1 && values[0].trim()) {
      data.push({
        name: values[0]?.trim() || '',
        phone: values[1]?.trim() || '',
        address: values[2]?.trim() || '',
        opening_balance: parseFloat(values[3]) || 0,
        notes: values[4]?.trim() || ''
      });
    }
  }

  return data;
}

function parseSupplierCSVLine(line) {
  const values = [];
  let current = '';
  let inQuotes = false;

  for (let char of line) {
    if (char === '"') {
      inQuotes = !inQuotes;
    } else if (char === ',' && !inQuotes) {
      values.push(current.trim());
      current = '';
    } else {
      current += char;
    }
  }
  values.push(current.trim());

  return values.map(v => v.replace(/^"|"$/g, '').replace(/""/g, '"'));
}

// ═══════════════════════════════════════════════════════════════════
// 📥 استيراد الموردين — طلب واحد بترانزاكشن واحدة (Phase 5)
// ═══════════════════════════════════════════════════════════════════
// كان **صف-بصف**: 600 مورد = 600 طلب HTTP في لوب، كل واحد بترانزاكشن
// لوحده. لو اتقطع في النص، نصف الملف اتكتب ونصه لأ ومفيش تراجع.
// والأخطر إنه كان بيعمل `balance = opening_balance` في وضع التحديث —
// يعني بيمسح أثر كل حركات المورد. السيرفر دلوقتي **بيشتق** الرصيد من
// الافتتاحي + الدفتر بدل ما ينسخه.
async function executeSuppliersImport() {
  if (supplierImportData.length === 0) {
    showToast('⚠️ لا توجد بيانات للاستيراد', 'warning');
    return;
  }

  const btn = document.getElementById('suppliersImportBtn');
  const oldTxt = btn.textContent;
  btn.disabled = true;
  btn.textContent = `جاري استيراد ${supplierImportData.length} مورد...`;

  try {
    const res = await fetch('elos-db://suppliers-bulk-import', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        mode: supplierImportMode === 'update' ? 'update' : 'add',
        rows: supplierImportData.map(s => ({
          name: s.name,
          phone: s.phone,
          address: s.address,
          notes: s.notes,
          opening_balance: Number(s.opening_balance) || 0
        }))
      })
    });
    if (!res.ok) throw new Error(await res.text());
    const r = await res.json();

    let msg = '';
    if (r.added) msg += `✅ تم إضافة ${r.added} مورد جديد. `;
    if (r.updated) msg += `🔄 تم تحديث ${r.updated} مورد. `;
    if (r.skipped) msg += `⏭️ تم تجاهل ${r.skipped} مورد موجود. `;
    if (r.errors && r.errors.length) msg += `❌ ${r.errors.length} صف بيه مشكلة.`;

    if (r.added || r.updated) {
      showToast(msg.trim(), 'success');
      closeSuppliersImportModal();
      await loadSuppliers();
      notifyWalletsChanged();   // 🔔 أرصدة الموردين اتغيّرت
    } else if (r.skipped && !(r.errors || []).length) {
      showToast('⚠️ كل الموردين موجودين بالفعل', 'warning');
    } else {
      showToast(msg.trim() || '❌ فشل الاستيراد', 'error');
    }
  } catch (e) {
    showToast('❌ فشل الاستيراد: ' + (e.message || ''), 'error');
  } finally {
    btn.textContent = oldTxt;
    btn.disabled = false;
  }
}

function downloadSuppliersTemplate() {
  const headers = ['الاسم', 'الهاتف', 'العنوان', 'الرصيد الافتتاحي', 'ملاحظات'];
  const sampleData = [
    ['شركة التقنية', '01012345678', 'القاهرة', '0', 'مورد أجهزة'],
    ['مؤسسة النور', '01098765432', 'الإسكندرية', '5000', 'مورد اكسسوارات']
  ];

  let csv = headers.join(',') + '\n';
  sampleData.forEach(row => {
    csv += row.map(v => `"${v}"`).join(',') + '\n';
  });

  const blob = new Blob(['\ufeff' + csv], { type: 'text/csv;charset=utf-8;' });
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = 'نموذج_استيراد_الموردين.csv';
  link.click();

  showToast('✅ تم تحميل النموذج', 'success');
}

// تصدير دوال الاستيراد والتصدير
window.exportSuppliersToCSV = exportSuppliersToCSV;
window.openSuppliersImportModal = openSuppliersImportModal;
window.closeSuppliersImportModal = closeSuppliersImportModal;
window.handleSuppliersImportFile = handleSuppliersImportFile;
window.executeSuppliersImport = executeSuppliersImport;
window.downloadSuppliersTemplate = downloadSuppliersTemplate;

