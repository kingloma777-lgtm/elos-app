// ═══════════════════════════════════════════════════════════════
// 🔧 ELOS REPAIR PARTS INVENTORY SYSTEM
// ═══════════════════════════════════════════════════════════════

// Fallbacks if utils.js not loaded yet
if (!window.Logger) window.Logger = { log: () => {}, warn: () => {}, error: console.error, debug: () => {}, info: () => {} };
if (!window.fmt) window.fmt = (n, decimals = 2) => Number(n || 0).toLocaleString('en-US', { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
if (!window.escapeHtml) window.escapeHtml = (text) => { if (text === null || text === undefined) return ''; const div = document.createElement('div'); div.textContent = String(text); return div.innerHTML; };

// Use window globals directly to avoid redeclaration errors in SPA mode
// Access via window.fmt and window.escapeHtml throughout the file

// ═════════════════════════════════════
// 🌐 GLOBAL STATE
// ═════════════════════════════════════
let allParts = [];
let filteredParts = [];
let CURRENT_WAREHOUSE_ID = null; // معرف المخزن الحالي (إن وجد)
let CURRENT_WAREHOUSE_NAME = null; // اسم المخزن الحالي
let selectedItems = new Set(); // للتحديد والتحويل بين المخازن
let allWarehouses = []; // قائمة المخازن المتاحة

// ═════════════════════════════════════
// 📄 PAGINATION STATE
// ═════════════════════════════════════
let currentPage = 1;
const PAGE_SIZE = 200;
let searchDebounceTimer = null;

// ═════════════════════════════════════
// 🔃 SORT STATE - الترتيب الافتراضي: الأحدث أولاً
// ═════════════════════════════════════
let sortColumn = 'id';
let sortDirection = 'DESC';

// ═════════════════════════════════════
// 🗄️ DATABASE WRAPPER
// ═════════════════════════════════════
async function apiRequest(endpoint, options = {}) {
  try {
    Logger.log('[API] Request:', endpoint, options);
    const response = await fetch(`elos-db://${endpoint}`, {
      ...options,
      headers: {
        'Content-Type': 'application/json',
        ...options.headers
      }
    });
    
    if (!response.ok) {
      const errorText = await response.text();
      throw new Error(`API error: ${response.status} - ${errorText}`);
    }
    
    const data = await response.json();
    Logger.log('[API] Response:', data);
    return data;
  } catch (error) {
    Logger.error('[API] Error:', error);
    throw error;
  }
}

// ═════════════════════════════════════
// 📥 LOAD DATA
// ═════════════════════════════════════
async function loadParts() {
  try {
    // بناء الـ URL مع warehouse_id إن وجد
    let endpoint = 'repair-parts';
    if (CURRENT_WAREHOUSE_ID) {
      endpoint += `?warehouse_id=${CURRENT_WAREHOUSE_ID}`;
    }
    const parts = await apiRequest(endpoint);
    allParts = parts || [];
    // 🔔 إشعار نقطة البيع (الصفحة الوحيدة اللي بتفضل حيّة) إن المخزون اتغيّر.
    //    متعلّق على إعادة التحميل عشان يغطي كل عملية من غير ما نكرره فيها.
    //    التحميل الأول مستثنى: مجرد فتح الصفحة مش تغيير (نفس فلاج inventory.js).
    if (window.__partsNotifyArmed) {
      try { window.notifyStockChanged?.('repair_parts'); } catch (e) {}
    } else {
      window.__partsNotifyArmed = true;
    }
    populatePartFilters();   // الفئات والألوان بتتولّد من الداتا

    // 💾 استرجاع آخر فلاتر — لازم بعد populatePartFilters عشان القيمة
    //    المحفوظة تلاقي الـoption بتاعها موجود، وإلا بتتجاهل. مرة واحدة بس.
    if (!window.__partsFiltersRestored) {
      window.__partsFiltersRestored = true;
      window.bindFilterMemory?.('parts', ['searchInput', 'fCategory', 'fBrand', 'fColor', 'fStock'],
        null, window.__whPageWarehouseId);
    }

    filterParts();           // بيحترم أي فلتر متطبّق وبيرسم ويحدّث المؤشرات
  } catch (error) {
    Logger.error('Failed to load parts:', error);
    if (typeof showToast === 'function') {
      showToast('فشل في تحميل قطع الغيار', 'error');
    }
    allParts = [];
    filteredParts = [];
    renderPartsTable();
  }
}

// ═════════════════════════════════════
// 📦 LOAD WAREHOUSE INFO
// ═════════════════════════════════════
async function loadWarehouseInfo() {
  if (!CURRENT_WAREHOUSE_ID) return;

  try {
    const warehouse = await apiRequest(`warehouses/${CURRENT_WAREHOUSE_ID}`);
    if (warehouse && warehouse.warehouse) {
      CURRENT_WAREHOUSE_NAME = warehouse.warehouse.name;
      updatePageTitle();
    }
  } catch (error) {
    Logger.error('Failed to load warehouse info:', error);
  }
}

function updatePageTitle() {
  const pageTitle = document.querySelector('.page-title');
  const headerTitle = document.querySelector('.header h1, header .page-title');

  if (CURRENT_WAREHOUSE_NAME) {
    const title = `🔧 ${CURRENT_WAREHOUSE_NAME}`;

    if (pageTitle) {
      pageTitle.innerHTML = `<span>🔧</span><span>${CURRENT_WAREHOUSE_NAME}</span>`;
    }

    // تحديث عنوان الصفحة في المتصفح
    document.title = `${CURRENT_WAREHOUSE_NAME} • ElOs Accounting`;
  }
}

// ═════════════════════════════════════
// 🔍 SEARCH & FILTER
// ═════════════════════════════════════
// حالة المخزون للقطعة — مصدر واحد للفلتر وشريحة التنبيه وشارة الصف
// عشان التلاتة ما يختلفوش. min_qty صفر = المستخدم ماحددش عتبة.
function partStockState(part) {
  const qty = parseFloat(part.qty || 0);
  const min = parseFloat(part.min_qty || 0);
  if (qty <= 0) return 'out';
  if (min > 0 && qty <= min) return 'low';
  return 'in';
}
window.partStockState = partStockState;

function filterParts() {
  const searchTerm = (document.getElementById('searchInput')?.value || '').toLowerCase().trim();
  const cat   = document.getElementById('fCategory')?.value || '';
  const brand = document.getElementById('fBrand')?.value || '';
  const color = document.getElementById('fColor')?.value || '';
  const stock = document.getElementById('fStock')?.value || '';

  filteredParts = allParts.filter(part => {
    if (searchTerm) {
      const hay = [part.name, part.category, part.sku, part.barcode, part.color, part.brand, part.location]
        .map(v => (v || '').toLowerCase()).join(' ');
      if (!hay.includes(searchTerm)) return false;
    }
    if (cat && (part.category || '') !== cat) return false;
    if (brand && (part.brand || '').trim() !== brand) return false;
    if (color && (part.color || '') !== color) return false;
    if (stock && partStockState(part) !== stock) return false;
    return true;
  });

  currentPage = 1; // الرجوع للصفحة الأولى عند البحث
  renderPartsTable();
  updateStats();
}

// الفئات والألوان بتتولّد من الداتا نفسها — مفيش قائمة ثابتة تقدم
function populatePartFilters() {
  const fill = (id, values) => {
    const el = document.getElementById(id);
    if (!el) return;
    const current = el.value;
    const first = el.querySelector('option');
    el.innerHTML = '';
    if (first) el.appendChild(first);
    values.forEach(v => {
      const o = document.createElement('option');
      o.value = v; o.textContent = v;
      el.appendChild(o);
    });
    if (values.includes(current)) el.value = current;
  };
  const uniq = key => [...new Set(allParts.map(p => (p[key] || '').trim()).filter(Boolean))]
    .sort((a, b) => a.localeCompare(b, 'ar'));
  fill('fCategory', uniq('category'));
  fill('fBrand', uniq('brand'));
  fill('fColor', uniq('color'));
  // اقتراحات الماركة في الفورم (إضافة/تعديل/إضافة متعددة) من الماركات الموجودة
  const bl = document.getElementById('partBrandSuggestions');
  if (bl) {
    bl.innerHTML = '';
    uniq('brand').forEach(v => { const o = document.createElement('option'); o.value = v; bl.appendChild(o); });
  }
}
window.populatePartFilters = populatePartFilters;

// شريحة «تحت الحد الأدنى» بتفلتر الجدول بالضغط
window.filterLowStock = function () {
  const sel = document.getElementById('fStock');
  if (!sel) return;
  sel.value = sel.value === 'low' ? '' : 'low';
  filterParts();
};

window.resetPartFilters = function () {
  ['searchInput', 'fCategory', 'fBrand', 'fColor', 'fStock'].forEach(id => {
    const el = document.getElementById(id);
    if (el) el.value = '';
  });
  filterParts();
};

// ═════════════════════════════════════
// 🎨 RENDER TABLE
// ═════════════════════════════════════
function renderPartsTable() {
  const tbody = document.getElementById('partsTableBody');
  const emptyState = document.getElementById('emptyState');

  if (!tbody) return;

  if (filteredParts.length === 0) {
    tbody.innerHTML = '';
    if (emptyState) emptyState.style.display = 'block';
    renderPagination();
    return;
  }

  if (emptyState) emptyState.style.display = 'none';

  // ✅ تطبيق الترتيب
  if (sortColumn) {
    filteredParts.sort((a, b) => {
      let valA = a[sortColumn];
      let valB = b[sortColumn];

      // التعامل مع الأرقام
      const numCols = ['id', 'qty', 'min_qty', 'unit_cost', 'sell_price'];
      if (numCols.includes(sortColumn)) {
        valA = parseFloat(valA || 0);
        valB = parseFloat(valB || 0);
        return sortDirection === 'ASC' ? valA - valB : valB - valA;
      }

      // التعامل مع النصوص
      valA = (valA || '').toString().toLowerCase();
      valB = (valB || '').toString().toLowerCase();
      const cmp = valA.localeCompare(valB, 'ar');
      return sortDirection === 'ASC' ? cmp : -cmp;
    });
  }

  // حساب الصفحة الحالية
  const totalPages = Math.ceil(filteredParts.length / PAGE_SIZE);
  if (currentPage > totalPages) currentPage = totalPages;
  if (currentPage < 1) currentPage = 1;

  const startIndex = (currentPage - 1) * PAGE_SIZE;
  const endIndex = Math.min(startIndex + PAGE_SIZE, filteredParts.length);
  const pageParts = filteredParts.slice(startIndex, endIndex);

  tbody.innerHTML = pageParts.map(part => {
    const qty = parseFloat(part.qty || 0);
    const minQty = parseFloat(part.min_qty || 0);
    const unitCost = parseFloat(part.unit_cost || 0);
    const sellPrice = parseFloat(part.sell_price || 0);
    const isSelected = selectedItems.has(part.id);

    // الحالة من partStockState — نفس المصدر بتاع الفلتر وشريحة التنبيه
    const stockState = partStockState(part);
    const BADGES = {
      out: ['wh-badge--danger', 'غير متوفر'],
      low: ['wh-badge--warn', 'تحت الحد الأدنى'],
      in:  ['wh-badge--ok', 'متوفر']
    };
    const [badgeCls, badgeText] = BADGES[stockState];
    const statusBadge = `<span class="wh-badge ${badgeCls}">${badgeText}</span>`;

    return `
      <tr data-id="${part.id}" class="${isSelected ? 'selected-row' : ''}${stockState !== 'in' ? ' wh-row-attention' : ''}">
        <td class="td-checkbox">
          <input type="checkbox" class="row-checkbox part-row-checkbox" data-id="${part.id}" ${isSelected ? 'checked' : ''}>
        </td>
        <td><strong>${window.escapeHtml(part.name || '')}</strong>${part.location ? `<div style="font-size:11px;color:var(--text-secondary);margin-top:2px;">📍 ${window.escapeHtml(part.location)}</div>` : ''}</td>
        <td>${window.escapeHtml(part.category || '-')}</td>
        <td>${window.escapeHtml(part.brand || '-')}</td>
        <td>${part.color ? `<span class="badge" style="background:rgba(99,102,241,0.12);color:#6366f1;">🎨 ${window.escapeHtml(part.color)}</span>` : '-'}</td>
        <td style="font-family: monospace; color: var(--text-secondary);">${window.escapeHtml(part.sku || '-')}</td>
        <td class="number">${window.fmtMoney(unitCost, { abbrev: false })}</td>
        <td class="number">${window.fmtMoney(sellPrice, { abbrev: false })}</td>
        <td class="number">
          <strong>${Number(qty || 0).toLocaleString('en-US', { maximumFractionDigits: elosDp() })}</strong>
          ${window.stockAgeBadge?.(part.last_movement_at || part.created_at, { skip: qty <= 0 }) || ''}
        </td>
        <td class="number">${Number(minQty || 0).toLocaleString('en-US', { maximumFractionDigits: elosDp() })}</td>
        <td>
          ${statusBadge}
        </td>
        <td class="wh-col-actions">
          <span class="wh-row-actions">
            <button class="wh-row-btn" onclick="openPartDetails(${part.id})" title="تفاصيل"><i data-lucide="file-text"></i></button>
            <button class="wh-row-btn" onclick="openEditPartModal(${part.id})" title="تعديل"><i data-lucide="pencil"></i></button>
            <button class="wh-row-btn" onclick="openAdjustModal(${part.id})" title="تعديل الرصيد"><i data-lucide="calculator"></i></button>
            <span class="wh-menu" data-rowmenu="${part.id}">
              <button class="wh-row-btn" onclick="togglePartRowMenu(event, ${part.id})" title="إجراءات أخرى" aria-label="إجراءات أخرى"><i data-lucide="more-horizontal"></i></button>
              <span class="wh-menu-list">
                <button class="wh-menu-item" onclick="closePartRowMenus(); printPartBarcode(${part.id})"><i data-lucide="tag"></i><span>طباعة باركود</span></button>
                <button class="wh-menu-item" onclick="closePartRowMenus(); damagePart(${part.id})"><i data-lucide="alert-triangle"></i><span>تعليم تالف/هالك</span></button>
                <span class="wh-menu-sep"></span>
                <button class="wh-menu-item wh-menu-item--danger" onclick="closePartRowMenus(); confirmDeletePart(${part.id}, '${window.escapeHtml(part.name || '').replace(/'/g, "\'")}', ${qty})"><i data-lucide="trash-2"></i><span>حذف القطعة</span></button>
              </span>
            </span>
          </span>
        </td>
      </tr>
    `;
  }).join('');

  // تحديث حالة checkbox تحديد الكل
  updateSelectAllCheckbox();

  // عرض pagination
  renderPagination();

  // ✅ تحديث أيقونات الترتيب في الـ headers
  updateSortIcons();

  // lucide بترسم مرة واحدة عند التحميل — صفوف الجدول بتتحقن بعد كده
  try { window.lucide?.createIcons?.(); } catch (e) { /* الأيقونة مش سبب لكسر الجدول */ }
}

// ═════════════════════════════════════
// 🔃 SORTING - ترتيب الجدول
// ═════════════════════════════════════
function sortTable(column) {
  if (sortColumn === column) {
    sortDirection = sortDirection === 'ASC' ? 'DESC' : 'ASC';
  } else {
    sortColumn = column;
    sortDirection = (column === 'name' || column === 'category' || column === 'sku') ? 'ASC' : 'DESC';
  }
  currentPage = 1;
  renderPartsTable();
}

function updateSortIcons() {
  document.querySelectorAll('#partsTable thead th[data-sort]').forEach(th => {
    const col = th.dataset.sort;
    const icon = th.querySelector('.sort-icon');
    if (!icon) return;
    if (col === sortColumn) {
      icon.textContent = sortDirection === 'ASC' ? ' ▲' : ' ▼';
      icon.style.opacity = '1';
    } else {
      icon.textContent = ' ⇅';
      icon.style.opacity = '0.3';
    }
  });
}

// ═════════════════════════════════════
// 📄 PAGINATION CONTROLS
// ═════════════════════════════════════
function renderPagination() {
  let paginationDiv = document.getElementById('paginationControls');
  if (!paginationDiv) {
    // إنشاء div الترقيم لو مش موجود
    const tableContainer = document.querySelector('.table-container');
    if (!tableContainer) return;
    paginationDiv = document.createElement('div');
    paginationDiv.id = 'paginationControls';
    paginationDiv.className = 'pagination-controls';
    tableContainer.after(paginationDiv);
  }

  const totalItems = filteredParts.length;
  const totalPages = Math.ceil(totalItems / PAGE_SIZE);

  if (totalPages <= 1) {
    paginationDiv.innerHTML = totalItems > 0
      ? `<div class="pagination-info">عرض الكل: ${totalItems} صنف</div>`
      : '';
    return;
  }

  const startItem = (currentPage - 1) * PAGE_SIZE + 1;
  const endItem = Math.min(currentPage * PAGE_SIZE, totalItems);

  // بناء أزرار الصفحات
  let pageButtons = '';

  // زر السابق
  pageButtons += `<button class="pagination-btn ${currentPage === 1 ? 'disabled' : ''}"
    onclick="goToPage(${currentPage - 1})" ${currentPage === 1 ? 'disabled' : ''}>❯</button>`;

  // الصفحات
  const maxVisible = 5;
  let startPage = Math.max(1, currentPage - Math.floor(maxVisible / 2));
  let endPage = Math.min(totalPages, startPage + maxVisible - 1);
  if (endPage - startPage < maxVisible - 1) {
    startPage = Math.max(1, endPage - maxVisible + 1);
  }

  if (startPage > 1) {
    pageButtons += `<button class="pagination-btn" onclick="goToPage(1)">1</button>`;
    if (startPage > 2) pageButtons += `<span class="pagination-dots">...</span>`;
  }

  for (let i = startPage; i <= endPage; i++) {
    pageButtons += `<button class="pagination-btn ${i === currentPage ? 'active' : ''}" onclick="goToPage(${i})">${i}</button>`;
  }

  if (endPage < totalPages) {
    if (endPage < totalPages - 1) pageButtons += `<span class="pagination-dots">...</span>`;
    pageButtons += `<button class="pagination-btn" onclick="goToPage(${totalPages})">${totalPages}</button>`;
  }

  // زر التالي
  pageButtons += `<button class="pagination-btn ${currentPage === totalPages ? 'disabled' : ''}"
    onclick="goToPage(${currentPage + 1})" ${currentPage === totalPages ? 'disabled' : ''}>❮</button>`;

  paginationDiv.innerHTML = `
    <div class="pagination-info">عرض ${startItem} - ${endItem} من ${totalItems} صنف</div>
    <div class="pagination-buttons">${pageButtons}</div>
  `;
}

window.goToPage = function(page) {
  const totalPages = Math.ceil(filteredParts.length / PAGE_SIZE);
  if (page < 1 || page > totalPages) return;
  currentPage = page;
  renderPartsTable();
  // التمرير لأعلى الجدول
  const tableContainer = document.querySelector('.table-container');
  if (tableContainer) tableContainer.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

// ═════════════════════════════════════
// 📊 UPDATE STATS
// ═════════════════════════════════════
function updateStats() {
  const totalCount = allParts.length;
  const totalQty = allParts.reduce((sum, part) => sum + (parseFloat(part.qty || 0)), 0);
  const totalCost = allParts.reduce((sum, part) => {
    const qty = parseFloat(part.qty || 0);
    const unitCost = parseFloat(part.unit_cost || 0);
    return sum + qty * unitCost;
  }, 0);
  const totalSaleValue = allParts.reduce((sum, part) => {
    const qty = parseFloat(part.qty || 0);
    const sellPrice = parseFloat(part.sell_price || 0);
    return sum + qty * sellPrice;
  }, 0);

  // العملة لاحقة منفصلة في .kpi-cur — لو fmtMoney كتبتها كمان تتعرض مرتين
  const fmtFn = (n) => window.fmtMoney
    ? window.fmtMoney(n, { currency: false })
    : Number(n).toLocaleString('en-US', { maximumFractionDigits: elosDp() });
  const kpiCountEl = document.getElementById('kpiCount');
  const kpiTotalQtyEl = document.getElementById('kpiTotalQty');
  const kpiCostEl = document.getElementById('kpiCost');
  const kpiSaleEl = document.getElementById('kpiSale');
  if (kpiCountEl) kpiCountEl.textContent = totalCount.toLocaleString('ar-EG-u-nu-latn');
  if (kpiTotalQtyEl) kpiTotalQtyEl.textContent = totalQty.toLocaleString('ar-EG-u-nu-latn');
  if (kpiCostEl) kpiCostEl.textContent = fmtFn(totalCost);
  if (kpiSaleEl) kpiSaleEl.textContent = fmtFn(totalSaleValue);

  // عدّاد النتائج بعد الفلترة (غير إجمالي الأصناف)
  const resEl = document.getElementById('resCount');
  if (resEl) resEl.textContent = filteredParts.length.toLocaleString('ar-EG-u-nu-latn');

  // شريحة «تحت الحد الأدنى» — بتظهر بس لما يكون فيه قطع محتاجة تموين
  const lowCount = allParts.filter(p => {
    const st = partStockState(p);
    return st === 'low' || st === 'out';
  }).length;
  const lowEl = document.getElementById('kpiLow');
  const lowChip = document.getElementById('kpiLowChip');
  const lowSep = document.getElementById('kpiLowSep');
  if (lowEl) lowEl.textContent = lowCount.toLocaleString('ar-EG-u-nu-latn');
  if (lowChip) lowChip.classList.toggle('is-empty', lowCount === 0);
  if (lowSep) lowSep.style.display = lowCount > 0 ? '' : 'none';
}

// ═════════════════════════════════════
// ➕ ADD PART MODAL
// ═════════════════════════════════════

// دالة تبديل حقل الباركود اليدوي/التلقائي
window.togglePartBarcodeField = function() {
  const barcodeType = document.querySelector('input[name="partBarcodeType"]:checked')?.value;
  const manualField = document.getElementById('partBarcodeManualField');
  const barcodeInput = document.getElementById('partBarcode');

  if (barcodeType === 'manual') {
    if (manualField) manualField.style.display = 'block';
    if (barcodeInput) {
      barcodeInput.value = '';
      setTimeout(() => barcodeInput.focus(), 100);
    }
  } else {
    if (manualField) manualField.style.display = 'none';
    if (barcodeInput) barcodeInput.value = '';
  }
};

// 🏷️ تسعير تلقائي بنسبة ربح (js/auto-price.js): التكلفة بتقترح سعر البيع لو فاضي/صفر
function bindPartAutoPrice() {
  if (!window.ElosAutoPrice || !window.ElosAutoPrice.bind) return;
  const cost = document.getElementById('partUnitCost'), price = document.getElementById('partSellPrice');
  if (!cost || !price) return;
  window.ElosAutoPrice.bind(cost, price, 'repair_parts');
  window.ElosAutoPrice.clear(price);
}

function openAddPartModal() {
  const modal = document.getElementById('partModal');
  const form = document.getElementById('partForm');
  const title = document.getElementById('partModalTitle');

  if (!modal || !form || !title) return;

  // Reset form
  form.reset();
  document.getElementById('partId').value = '';
  document.getElementById('partInitialQty').value = '0';
  document.getElementById('partMinQty').value = '0';
  document.getElementById('partSellPrice').value = '0';
  bindPartAutoPrice();

  // إعادة ضبط خيار الباركود للتلقائي
  const autoRadio = document.querySelector('input[name="partBarcodeType"][value="auto"]');
  if (autoRadio) autoRadio.checked = true;
  const manualField = document.getElementById('partBarcodeManualField');
  if (manualField) manualField.style.display = 'none';
  const barcodeInput = document.getElementById('partBarcode');
  if (barcodeInput) barcodeInput.value = '';

  // 📇 قايمة الموردين (للعلم بس) — بتتملّى بعد الفتح عشان مانأخّرش الظهور
  const supNew = document.getElementById('partSupplierNewFields');
  if (supNew) supNew.style.display = 'none';
  fillPartSupplierSelects(['partSupplierId']);
  window.ElosItemLocation?.fill('partLocationList', 'repair_parts', CURRENT_WAREHOUSE_ID);

  // Update title
  title.innerHTML = '<span>➕</span><span>إضافة قطعة جديدة</span>';

  // Show initial qty field for new parts
  const initialQtyGroup = document.getElementById('initialQtyGroup');
  if (initialQtyGroup) initialQtyGroup.style.display = 'block';

  modal.classList.add('active');
}

function closePartModal() {
  const modal = document.getElementById('partModal');
  if (modal) modal.classList.remove('active');
}

// ═════════════════════════════════════
// ✏️ EDIT PART MODAL
// ═════════════════════════════════════
async function openEditPartModal(partId) {
  const part = allParts.find(p => p.id === partId);
  if (!part) {
    if (typeof showToast === 'function') {
      showToast('القطعة غير موجودة', 'error');
    }
    return;
  }
  
  const modal = document.getElementById('partModal');
  const form = document.getElementById('partForm');
  const title = document.getElementById('partModalTitle');
  
  if (!modal || !form || !title) return;
  
  // Fill form
  document.getElementById('partId').value = part.id;
  document.getElementById('partName').value = part.name || '';
  document.getElementById('partCategory').value = part.category || '';
  document.getElementById('partSku').value = part.sku || '';
  const partColorEl = document.getElementById('partColor');
  if (partColorEl) partColorEl.value = part.color || '';
  const partBrandEl = document.getElementById('partBrand');
  if (partBrandEl) partBrandEl.value = part.brand || '';
  document.getElementById('partUnitCost').value = part.unit_cost || 0;
  document.getElementById('partSellPrice').value = part.sell_price || 0;
  bindPartAutoPrice(); // التعديل: بيقترح بس لو السعر المتخزّن صفر
  document.getElementById('partWholesalePrice').value = part.wholesale_price || 0;
  document.getElementById('partMinQty').value = part.min_qty || 0;
  document.getElementById('partNotes').value = part.notes || '';
  document.getElementById('partLocation').value = part.location || '';
  window.ElosItemLocation?.fill('partLocationList', 'repair_parts', CURRENT_WAREHOUSE_ID);

  // 📇 المورد المحفوظ — بيتحدد بعد ما القايمة تتملّى
  const supNewEdit = document.getElementById('partSupplierNewFields');
  if (supNewEdit) supNewEdit.style.display = 'none';
  fillPartSupplierSelects(['partSupplierId']).then(() => {
    const sel = document.getElementById('partSupplierId');
    if (sel) sel.value = part.supplier_id ? String(part.supplier_id) : '';
  });

  // Hide initial qty field for editing
  const initialQtyGroup = document.getElementById('initialQtyGroup');
  if (initialQtyGroup) initialQtyGroup.style.display = 'none';
  
  // Update title
  title.innerHTML = '<span>✏️</span><span>تعديل القطعة</span>';
  
  modal.classList.add('active');
}

// ═════════════════════════════════════
// 💾 SAVE PART (CREATE/UPDATE)
// ═════════════════════════════════════
async function handlePartSubmit(event) {
  event.preventDefault();
  
  const form = document.getElementById('partForm');
  const partId = document.getElementById('partId').value;
  const name = document.getElementById('partName').value.trim();
  const category = document.getElementById('partCategory').value.trim() || null;
  const sku = document.getElementById('partSku').value.trim() || null;
  const color = document.getElementById('partColor')?.value.trim() || null;
  const brand = document.getElementById('partBrand')?.value.trim() || null;
  const unitCost = parseFloat(document.getElementById('partUnitCost').value || 0);
  const sellPrice = parseFloat(document.getElementById('partSellPrice').value || 0);
  const wholesalePrice = parseFloat(document.getElementById('partWholesalePrice').value || 0);
  const minQty = parseFloat(document.getElementById('partMinQty').value || 0);
  const notes = document.getElementById('partNotes').value.trim() || null;
  const location = document.getElementById('partLocation')?.value.trim() || null;
  
  // Validation
  if (!name) {
    if (typeof showToast === 'function') {
      showToast('اسم القطعة مطلوب', 'error');
    }
    return;
  }
  
  if (unitCost < 0) {
    if (typeof showToast === 'function') {
      showToast('سعر التكلفة يجب أن يكون أكبر من أو يساوي صفر', 'error');
    }
    return;
  }
  
  if (sellPrice < 0) {
    if (typeof showToast === 'function') {
      showToast('سعر البيع يجب أن يكون أكبر من أو يساوي صفر', 'error');
    }
    return;
  }
  
  // 🛡️ سعر بيع تحت التكلفة = خسارة مضمونة على كل قطعة تتباع
  if (typeof window.elosEnforcePricingPolicy === 'function') {
    const okPrice = await window.elosEnforcePricingPolicy({
      label: name, cost: unitCost, sell: sellPrice, wholesale: wholesalePrice
    });
    if (!okPrice) return;
  }

  try {
    if (partId) {
      // Update existing part
      const supplierIdEdit = await resolvePartSupplier('partSupplierId', 'partSupplierNewName', 'partSupplierNewPhone');

      await apiRequest(`repair-parts/${partId}`, {
        method: 'PUT',
        body: JSON.stringify({
          name,
          category,
          sku,
          color,
          brand,
          unit_cost: unitCost,
          sell_price: sellPrice,
          wholesale_price: wholesalePrice,
          min_qty: minQty,
          notes,
          location,
          supplier_id: supplierIdEdit
        })
      });
      
      if (typeof showToast === 'function') {
        showToast('تم تحديث القطعة بنجاح', 'success');
      }
    } else {
      // Create new part
      const initialQty = parseFloat(document.getElementById('partInitialQty').value || 0);

      // التحقق من نوع الباركود (يدوي/تلقائي)
      const barcodeType = document.querySelector('input[name="partBarcodeType"]:checked')?.value || 'auto';
      let barcode = null;

      if (barcodeType === 'manual') {
        barcode = document.getElementById('partBarcode')?.value?.trim() || null;
      }

      // 📇 المورد للعلم بس — بيتسجّل على الصنف، مفيش أي حركة فلوس
      const supplierId = await resolvePartSupplier('partSupplierId', 'partSupplierNewName', 'partSupplierNewPhone');

      await apiRequest('repair-parts', {
        method: 'POST',
        body: JSON.stringify({
          name,
          category,
          sku,
          color,
          brand,
          unit_cost: unitCost,
          sell_price: sellPrice,
          wholesale_price: wholesalePrice,
          qty: initialQty,
          min_qty: minQty,
          notes,
          location,
          supplier_id: supplierId,
          warehouse_id: CURRENT_WAREHOUSE_ID, // إضافة warehouse_id
          barcode: barcode // الباركود اليدوي (null إذا كان تلقائي)
        })
      });

      if (typeof showToast === 'function') {
        showToast('تم إضافة القطعة بنجاح', 'success');
      }
    }
    
    closePartModal();
    await loadParts();
    
    // Notify repairs.js to refresh parts list if it exists
    if (typeof window.refreshRepairPartsList === 'function') {
      window.refreshRepairPartsList();
    }
    
  } catch (error) {
    Logger.error('Failed to save part:', error);
    if (typeof showToast === 'function') {
      showToast(error.message || 'فشل في حفظ القطعة', 'error');
    }
  }
}

// ═════════════════════════════════════
// 🔢 ADJUST STOCK MODAL
// ═════════════════════════════════════
async function openAdjustModal(partId) {
  const part = allParts.find(p => p.id === partId);
  if (!part) {
    if (typeof showToast === 'function') {
      showToast('القطعة غير موجودة', 'error');
    }
    return;
  }
  
  const modal = document.getElementById('adjustModal');
  const form = document.getElementById('adjustForm');
  
  if (!modal || !form) return;
  
  // Fill form
  document.getElementById('adjustPartId').value = part.id;
  document.getElementById('adjustPartName').value = part.name || '';
  // قيم خام مش مفورمتة — الفواصل والأصفار العشرية بتكسر parseFloat وبتبان وحشة في input
  document.getElementById('adjustCurrentQty').value = parseFloat(part.qty || 0);

  // Reset
  document.getElementById('adjustDeltaQty').value = '';
  document.getElementById('adjustNote').value = '';
  document.getElementById('adjustNewQty').value = parseFloat(part.qty || 0);
  
  // Add change listener for delta qty
  const deltaInput = document.getElementById('adjustDeltaQty');
  const newQtyInput = document.getElementById('adjustNewQty');
  const currentQty = parseFloat(part.qty || 0);
  
  const updateNewQty = () => {
    const delta = parseFloat(deltaInput.value || 0);
    const newQty = Math.max(0, currentQty + delta);
    newQtyInput.value = newQty;
    
    // Change color based on whether it goes negative
    if (currentQty + delta < 0) {
      newQtyInput.style.color = 'var(--danger)';
    } else {
      newQtyInput.style.color = 'var(--accent)';
    }
  };
  
  // Remove old listener if exists
  deltaInput.oninput = updateNewQty;
  
  modal.classList.add('active');
}

function closeAdjustModal() {
  const modal = document.getElementById('adjustModal');
  if (modal) modal.classList.remove('active');
}

// ═════════════════════════════════════
// 💾 SAVE ADJUSTMENT
// ═════════════════════════════════════
async function handleAdjustSubmit(event) {
  event.preventDefault();
  
  const partId = document.getElementById('adjustPartId').value;
  const deltaQty = parseFloat(document.getElementById('adjustDeltaQty').value || 0);
  const note = document.getElementById('adjustNote').value.trim();
  const part = allParts.find(p => p.id === parseInt(partId));
  
  if (!part) {
    if (typeof showToast === 'function') {
      showToast('القطعة غير موجودة', 'error');
    }
    return;
  }
  
  // Validation
  if (!note) {
    if (typeof showToast === 'function') {
      showToast('ملاحظة التعديل مطلوبة', 'error');
    }
    return;
  }
  
  const currentQty = parseFloat(part.qty || 0);
  const newQty = currentQty + deltaQty;
  
  if (newQty < 0) {
    if (typeof showToast === 'function') {
      showToast('الكمية الناتجة لا يمكن أن تكون أقل من صفر', 'error');
    }
    return;
  }
  
  try {
    await apiRequest(`repair-parts/${partId}/adjust`, {
      method: 'POST',
      body: JSON.stringify({
        delta_qty: deltaQty,
        note
      })
    });
    
    if (typeof showToast === 'function') {
      showToast('تم تعديل الرصيد بنجاح', 'success');
    }
    
    closeAdjustModal();
    await loadParts();
    
    // Notify repairs.js to refresh parts list if it exists
    if (typeof window.refreshRepairPartsList === 'function') {
      window.refreshRepairPartsList();
    }
    
  } catch (error) {
    Logger.error('Failed to adjust stock:', error);
    if (typeof showToast === 'function') {
      showToast(error.message || 'فشل في تعديل الرصيد', 'error');
    }
  }
}

// ═════════════════════════════════════
// 🏷️ PRINT BARCODE
// ═════════════════════════════════════
function printPartBarcode(partId) {
  const part = allParts.find(p => p.id === parseInt(partId));
  if (!part) {
    if (typeof showToast === 'function') {
      showToast('القطعة غير موجودة', 'error');
    }
    return;
  }

  // استخدام الباركود المخزن أو توليد واحد من SKU أو ID
  const barcodeValue = part.barcode || part.sku || String(part.id).padStart(5, '0');

  if (!barcodeValue) {
    if (typeof showToast === 'function') {
      showToast('لا يوجد باركود لهذه القطعة', 'error');
    }
    return;
  }

  try {
    // استخدام BarcodeGenerator إن وجد
    if (window.BarcodeGenerator && typeof window.BarcodeGenerator.showBarcodePreviewModal === 'function') {
      // ✅ الفئة تظهر قبل الاسم في الملصق
      const categoryName = part.category || 'قطعة صيانة';
      const labelName = categoryName + ' | ' + part.name;

      const partData = {
        id: part.id,
        name: labelName,
        model: labelName,
        short_code: barcodeValue,
        barcode: barcodeValue,
        code: barcodeValue,
        category: categoryName,
        price: part.sell_price || part.unit_cost || 0,
        sell_price: part.sell_price || 0,
        quantity: part.qty ?? part.quantity   // عشان المودال يبدأ بعدد = الكمية المتاحة
      };

      window.BarcodeGenerator.showBarcodePreviewModal(partData, 'accessory');
      Logger.log('[BARCODE] Showing preview for part:', part.name, 'barcode:', barcodeValue);
    }
    // أو استخدام BarcodeService مباشرة
    else if (window.BarcodeService && typeof window.BarcodeService.printLabels === 'function') {
      // ✅ الفئة تظهر قبل الاسم في الملصق
      const catName = part.category || 'قطعة صيانة';
      const fullName = catName + ' | ' + part.name;

      window.BarcodeService.printLabels([{
        id: part.id,
        name: fullName,
        code: barcodeValue,
        short_code: barcodeValue,
        category: catName,
        price: part.sell_price || part.unit_cost || 0
      }], {
        type: 'accessory',
        labelType: 'single',
        copies: 1,
        showPrice: true,
        showShopName: true
      });

      if (typeof showToast === 'function') {
        showToast(`تم طباعة باركود "${part.name}"`, 'success');
      }
    } else {
      if (typeof showToast === 'function') {
        showToast('خدمة الباركود غير متوفرة', 'error');
      }
    }
  } catch (error) {
    Logger.error('Print barcode error:', error);
    if (typeof showToast === 'function') {
      showToast('فشل في طباعة الباركود: ' + error.message, 'error');
    }
  }
}

// ═════════════════════════════════════
// 📷 BARCODE SCANNER SUPPORT
// ═════════════════════════════════════
let barcodeBuffer = '';
let barcodeTimeout = null;
let currentDetailsPart = null; // القطعة المعروضة حالياً في موديل التفاصيل

function initBarcodeScanner() {
  document.addEventListener('keypress', (e) => {
    // تجاهل إذا كان المستخدم يكتب في حقل إدخال
    if (document.activeElement.tagName === 'INPUT' ||
        document.activeElement.tagName === 'TEXTAREA' ||
        document.activeElement.tagName === 'SELECT') {
      return;
    }

    // مسح المؤقت
    clearTimeout(barcodeTimeout);

    // إضافة الحرف للـ buffer
    if (e.key !== 'Enter') {
      barcodeBuffer += e.key;
    }

    // مؤقت لمعالجة الباركود
    barcodeTimeout = setTimeout(() => {
      // باركود قطع الصيانة: 90000-99999 (5 أرقام)
      if (barcodeBuffer.length === 5 && /^\d{5}$/.test(barcodeBuffer)) {
        processPartBarcode(barcodeBuffer);
      }
      barcodeBuffer = '';
    }, 100);

    // معالجة عند الضغط على Enter
    if (e.key === 'Enter' && barcodeBuffer.length >= 4) {
      // باركود قطع الصيانة: 90000-99999 (5 أرقام)
      if (/^\d{5}$/.test(barcodeBuffer)) {
        processPartBarcode(barcodeBuffer);
      }
      barcodeBuffer = '';
    }
  });

  Logger.log('📷 Barcode scanner initialized for repair parts');
}

async function processPartBarcode(code) {
  Logger.log('📷 Barcode scanned:', code);

  // تشغيل صوت المسح
  if (typeof SoundFX !== 'undefined' && SoundFX.play) {
    SoundFX.play('scan');
  }

  const cleanCode = String(code).trim();

  // البحث عن القطعة بالباركود
  const part = allParts.find(p => {
    const partBarcode = String(p.barcode || '').trim();
    const partSku = String(p.sku || '').trim();
    return partBarcode === cleanCode || partSku === cleanCode;
  });

  if (part) {
    showPartDetails(part);
  } else {
    if (typeof showToast === 'function') {
      showToast(`لم يتم العثور على قطعة بالباركود: ${cleanCode}`, 'warning');
    }
  }
}

function showPartDetails(part) {
  currentDetailsPart = part;

  const modal = document.getElementById('partDetailsModal');
  const body = document.getElementById('partDetailsBody');

  if (!modal || !body) return;

  // تحديد حالة المخزون
  let stockClass = '';
  let stockStatus = 'متوفر';
  if (part.qty <= 0) {
    stockClass = 'danger';
    stockStatus = 'نفذ';
  } else if (part.qty <= (part.min_qty || 0)) {
    stockClass = 'warning';
    stockStatus = 'منخفض';
  }

  body.innerHTML = `
    <div class="part-header">
      <div class="part-name">${window.escapeHtml(part.name)}</div>
      <div class="part-barcode">باركود: ${part.barcode || '-'}</div>
    </div>

    <div class="detail-row">
      <span class="detail-label">الفئة</span>
      <span class="detail-value">${window.escapeHtml(part.category || '-')}</span>
    </div>

    <div class="detail-row">
      <span class="detail-label">الماركة</span>
      <span class="detail-value">${window.escapeHtml(part.brand || '-')}</span>
    </div>

    <div class="detail-row">
      <span class="detail-label">اللون</span>
      <span class="detail-value">${part.color ? '🎨 ' + window.escapeHtml(part.color) : '-'}</span>
    </div>

    ${part.location ? `<div class="detail-row">
      <span class="detail-label">المكان في المحل</span>
      <span class="detail-value">📍 ${window.escapeHtml(part.location)}</span>
    </div>` : ''}

    <div class="detail-row">
      <span class="detail-label">SKU</span>
      <span class="detail-value">${window.escapeHtml(part.sku || '-')}</span>
    </div>

    <div class="detail-row">
      <span class="detail-label">سعر التكلفة</span>
      <span class="detail-value">${window.fmtMoney(part.unit_cost || 0, { abbrev: false })}</span>
    </div>

    <div class="detail-row">
      <span class="detail-label">سعر البيع</span>
      <span class="detail-value price">${window.fmtMoney(part.sell_price || 0, { abbrev: false })}</span>
    </div>

    <div class="detail-row">
      <span class="detail-label">الكمية المتاحة</span>
      <span class="detail-value ${stockClass}">${part.qty || 0}</span>
    </div>

    <div class="detail-row">
      <span class="detail-label">الحد الأدنى</span>
      <span class="detail-value">${part.min_qty || 0}</span>
    </div>

    <div class="detail-row">
      <span class="detail-label">الحالة</span>
      <span class="detail-value ${stockClass}">${stockStatus}</span>
    </div>

    <div class="detail-row">
      <span class="detail-label">المصدر</span>
      <span class="detail-value" id="partSourceValue" style="color:var(--text-secondary);">⏳ …</span>
    </div>

    ${part.notes ? `
    <div class="detail-row">
      <span class="detail-label">ملاحظات</span>
      <span class="detail-value">${window.escapeHtml(part.notes)}</span>
    </div>
    ` : ''}
  `;

  modal.classList.add('active');

  // 🏷️ مصدر القطعة (توريد من مورد / إضافة يدوية / استيراد / تحويل) — من سجل حركاتها
  loadPartSource(part.id);

  // إضافة event listener للإغلاق
  const closeBtn = document.getElementById('partDetailsModalClose');
  if (closeBtn) {
    closeBtn.onclick = closePartDetailsModal;
  }

  // إغلاق عند الضغط على الخلفية
  modal.onclick = (e) => {
    if (e.target === modal) closePartDetailsModal();
  };
}

function closePartDetailsModal() {
  const modal = document.getElementById('partDetailsModal');
  if (modal) {
    modal.classList.remove('active');
  }
  currentDetailsPart = null;
}

function editFromDetails() {
  // الـid قبل الإغلاق — closePartDetailsModal بتصفّر currentDetailsPart (نفس باج مودال العميل)
  const id = currentDetailsPart?.id;
  if (id) {
    closePartDetailsModal();
    openEditPartModal(id);
  }
}

function printFromDetails() {
  if (currentDetailsPart) {
    printPartBarcode(currentDetailsPart.id);
  }
}

// 🏷️ مصدر القطعة في مودال التفاصيل — أول حركة دخول في repair_parts_movements
async function loadPartSource(partId) {
  const el = document.getElementById('partSourceValue');
  if (!el) return;
  try {
    const res = await fetch(`elos-db://repair-part-history/${partId}`);
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const h = await res.json();
    const s = h.source || {};
    const labels = {
      in: '🏪 توريد من مورد', initial: '➕ إضافة يدوية للمخزن', import: '📥 استيراد من ملف',
      quick: '➕ إضافة سريعة', transfer_in: '🔄 تحويل من مخزن', adjust: '📝 تسوية رصيد'
    };
    const parts = [labels[s.type] || (s.type ? '📌 ' + s.type : '➕ إضافة للمخزن')];
    if (s.supplier_name) parts.push('المورد: ' + window.escapeHtml(s.supplier_name));
    if (s.invoice_number) parts.push('فاتورة: ' + window.escapeHtml(s.invoice_number));
    if (s.created_at) parts.push(String(s.created_at).slice(0, 10));
    el.style.color = '';
    el.textContent = '';
    el.innerHTML = parts.join(' • ');
  } catch (e) {
    el.textContent = '-';
  }
}

// فتح تفاصيل القطعة من الجدول
function openPartDetails(partId) {
  const part = allParts.find(p => p.id === parseInt(partId));
  if (part) {
    showPartDetails(part);
  } else {
    if (typeof showToast === 'function') {
      showToast('القطعة غير موجودة', 'error');
    }
  }
}

// ═════════════════════════════════════
// ✅ SELECTION SYSTEM
// ═════════════════════════════════════
function toggleSelectAll(checked) {
  filteredParts.forEach(part => {
    if (checked) {
      selectedItems.add(part.id);
    } else {
      selectedItems.delete(part.id);
    }
  });

  // Update checkboxes
  document.querySelectorAll('.part-row-checkbox').forEach(cb => {
    cb.checked = checked;
    const row = cb.closest('tr');
    if (row) row.classList.toggle('selected-row', checked);
  });

  updateSelectionUI();
  Logger.log('[SELECTION] Select all:', checked, 'Total:', selectedItems.size);
}

function toggleRowSelection(id, checked) {
  const partId = parseInt(id);
  if (checked) {
    selectedItems.add(partId);
  } else {
    selectedItems.delete(partId);
  }

  // Update row visual
  const row = document.querySelector(`tr[data-id="${partId}"]`);
  if (row) row.classList.toggle('selected-row', checked);

  updateSelectAllCheckbox();
  updateSelectionUI();
  Logger.log('[SELECTION] Row', partId, checked ? 'selected' : 'deselected', 'Total:', selectedItems.size);
}

function updateSelectAllCheckbox() {
  const selectAll = document.getElementById('selectAll');
  const checkboxes = document.querySelectorAll('.part-row-checkbox');
  const checkedCount = document.querySelectorAll('.part-row-checkbox:checked').length;

  if (selectAll) {
    selectAll.checked = checkboxes.length > 0 && checkedCount === checkboxes.length;
    selectAll.indeterminate = checkedCount > 0 && checkedCount < checkboxes.length;
  }
}

function updateSelectionUI() {
  const count = selectedItems.size;
  const countEl = document.getElementById('selectionCount');
  const actionsEl = document.getElementById('selectionActions');
  const transferBtn = document.getElementById('btnBulkTransfer');
  const avgBtn = document.getElementById('btnAveragePrices');

  if (countEl) countEl.textContent = `تم تحديد: ${count}`;
  // ⚠️ القالب الموحد (styles/warehouse.css) بيظهر الشريط بـ.is-active مش
  //    .visible — الإكسسوارات اتصلحت قبل كده وقطع الغيار اتنست، فشريط
  //    الإجراءات الجماعية كان عمره ما بيظهر رغم إن التحديد نفسه شغال
  if (actionsEl) actionsEl.classList.toggle('is-active', count > 0);
  if (transferBtn) transferBtn.disabled = count === 0;
  // زر توحيد الأسعار يظهر فقط إذا كان أكثر من صنف محدد
  if (avgBtn) avgBtn.disabled = count < 2;
  const printBarcodeBtn = document.getElementById('btnPrintBarcodesSelection');
  if (printBarcodeBtn) printBarcodeBtn.disabled = count === 0;
  const excelBtn = document.getElementById('btnExportExcelSelection');
  if (excelBtn) excelBtn.disabled = count === 0;
  const deleteSelBtn = document.getElementById('btnDeleteSelected');
  if (deleteSelBtn) deleteSelBtn.disabled = count === 0;
}

/**
 * حذف القطع المحددة دفعة واحدة (يعيد استخدام مودال التأكيد)
 */
function deleteSelectedParts() {
  if (selectedItems.size === 0) {
    if (typeof showToast === 'function') showToast('حدد قطعاً أولاً', 'warning');
    return;
  }
  const ids = Array.from(selectedItems);
  const modal = document.getElementById('deleteConfirmModal');
  const nameEl = document.getElementById('deletePartName');
  const qtyWarning = document.getElementById('deleteQtyWarning');
  const confirmBtn = document.getElementById('btnConfirmDelete');

  if (nameEl) nameEl.textContent = `${ids.length} قطعة محددة`;
  if (qtyWarning) {
    qtyWarning.innerHTML = `<span style="color: var(--danger);">⚠️ تحذير: سيتم حذف ${ids.length} قطعة نهائياً!</span>`;
    qtyWarning.style.display = 'block';
  }
  if (confirmBtn) confirmBtn.onclick = () => bulkDeleteParts(ids);
  if (modal) modal.classList.add('active');
}

async function bulkDeleteParts(ids) {
  const btn = document.getElementById('btnConfirmDelete');
  const originalHtml = btn?.innerHTML;
  if (btn) {
    btn.disabled = true;
    btn.innerHTML = '<span>⏳</span> <span>جاري الحذف...</span>';
  }
  let ok = 0, fail = 0;
  for (const id of ids) {
    try {
      await apiRequest(`repair-parts/${id}`, { method: 'DELETE' });
      selectedItems.delete(id);
      ok++;
    } catch (e) {
      fail++;
    }
  }
  closeDeleteConfirmModal();
  if (btn) { btn.disabled = false; if (originalHtml) btn.innerHTML = originalHtml; }
  showToast(`تم حذف ${ok} قطعة${fail ? ` (${fail} فشل)` : ''}`, ok ? 'success' : 'error');
  if (ok && window.SoundFX) window.SoundFX.play('success');
  clearSelection();
  await loadParts();
}

function clearSelection() {
  selectedItems.clear();

  document.querySelectorAll('.part-row-checkbox').forEach(cb => {
    cb.checked = false;
    const row = cb.closest('tr');
    if (row) row.classList.remove('selected-row');
  });

  const selectAll = document.getElementById('selectAll');
  if (selectAll) {
    selectAll.checked = false;
    selectAll.indeterminate = false;
  }

  updateSelectionUI();
  Logger.log('[SELECTION] Cleared');
}

/**
 * 📊 تصدير القطع المحددة لـExcel — نفس أعمدة «Excel» في شاشة المخازن (js/stock-excel.js).
 * الترتيب = ترتيب الجدول (filteredParts كلها مش الصفحة بس)، وبعدها أي قطعة محددة
 * مستخبّية بالبحث/الفلاتر من allParts (المخزن كله في الذاكرة). لو العدد لسه أقل من
 * العدّاد (قطعة اتمسحت) بنرفض بتوست بدل ملف ناقص.
 */
function exportSelectedPartsExcel() {
  const toast = (m, t) => { if (typeof showToast === 'function') showToast(m, t); };
  const expected = selectedItems.size;
  if (expected === 0) { toast('حدد قطعاً أولاً', 'warning'); return; }
  if (!window.ElosStockExcel) { toast('مكتبة Excel مش متحمّلة', 'error'); return; }
  try {
    const out = [];
    const seen = new Set();
    const take = (p) => {
      const id = Number(p.id);
      if (selectedItems.has(id) && !seen.has(id)) { seen.add(id); out.push(p); }
    };
    (filteredParts || []).forEach(take);
    (allParts || []).forEach(take);
    const r = window.ElosStockExcel.exportSelection('repair_parts', out, {
      expectedCount: expected,
      warehouseName: CURRENT_WAREHOUSE_NAME || '',
    });
    toast(`تم تصدير ${r.count} ${r.unit} لملف Excel`, 'success');
  } catch (err) {
    Logger.error('[EXCEL] exportSelectedPartsExcel error:', err);
    toast('فشل تصدير Excel: ' + (err.message || ''), 'error');
  }
}

/**
 * طباعة باركود للقطع المحددة — عدد النسخ = الكمية في المخزن لكل قطعة
 */
async function printSelectedPartsBarcodes() {
  if (selectedItems.size === 0) {
    if (typeof showToast === 'function') showToast('حدد قطعاً أولاً', 'warning');
    return;
  }
  const selectedParts = allParts.filter(p => selectedItems.has(p.id));
  if (selectedParts.length === 0) {
    if (typeof showToast === 'function') showToast('لا توجد قطع محددة', 'warning');
    return;
  }
  // قطعة واحدة لكل سطر في مودال المعاينة — العدد الافتراضي للملصقات = الكمية (حقل qty)
  const itemsForBarcode = [];
  let skipped = 0;
  for (const part of selectedParts) {
    const code = String(part.short_code || part.barcode || part.sku || '').trim();
    if (!code) {
      skipped++;
      continue;
    }
    itemsForBarcode.push({
      id: part.id,
      name: part.name,
      short_code: code,
      barcode: code,
      code: code,
      sku: code,
      sell_price: part.sell_price,
      sale_price: part.sell_price,
      unit_cost: part.unit_cost,
      quantity: Math.max(1, parseInt(part.qty ?? part.quantity, 10) || 1)
    });
  }
  if (itemsForBarcode.length === 0) {
    if (typeof showToast === 'function') showToast(skipped ? 'القطع المحددة لا تحتوي على باركود' : 'لا يوجد ما يطبع', 'warning');
    return;
  }
  if (typeof BarcodeGenerator === 'undefined' || !BarcodeGenerator.printBarcodeLabels) {
    if (typeof showToast === 'function') showToast('نظام الباركود غير متاح', 'error');
    return;
  }
  // ✅ معاينة قبل الطباعة: شكل الملصق (عادي/مقسوم) + إظهار السعر + عدد النسخ لكل قطعة
  const options = typeof BarcodeGenerator.showInvoiceBarcodeModal === 'function'
    ? await BarcodeGenerator.showInvoiceBarcodeModal(itemsForBarcode, 'accessory', { title: '🏷️ طباعة باركود المحدد' })
    : { labelType: 'single', showPrice: true, copies: 1 };
  if (!options) return; // المستخدم لغى

  const toPrint = [];
  itemsForBarcode.forEach((item, idx) => {
    const n = (options.counts && options.counts[idx] != null) ? options.counts[idx] : (item.quantity || 1);
    for (let i = 0; i < n; i++) toPrint.push({ ...item });
  });
  Logger.log('[PRINT-BULK] total labels:', toPrint.length, 'from', itemsForBarcode.length, 'parts');
  if (toPrint.length === 0) {
    if (typeof showToast === 'function') showToast('لا يوجد ما يطبع', 'warning');
    return;
  }
  BarcodeGenerator.printBarcodeLabels(toPrint, {
    type: 'accessory',
    labelType: options.labelType,
    copies: options.copies,
    showPrice: options.showPrice,
    skipShortCodeGeneration: true
  }).then(() => {
    if (typeof showToast === 'function') showToast(`تم إرسال ${toPrint.length * (options.copies || 1)} باركود للطباعة`, 'success');
  }).catch(err => {
    Logger.error('[PRINT] printSelectedPartsBarcodes error:', err);
    if (typeof showToast === 'function') showToast('فشل في الطباعة', 'error');
  });
}

// ═════════════════════════════════════
// 🗑️ DELETE PART SYSTEM
// ═════════════════════════════════════
function confirmDeletePart(partId, partName, qty) {
  // عرض مودال التأكيد مع تحذير
  const modal = document.getElementById('deleteConfirmModal');
  const nameEl = document.getElementById('deletePartName');
  const qtyWarning = document.getElementById('deleteQtyWarning');
  const confirmBtn = document.getElementById('btnConfirmDelete');

  if (nameEl) nameEl.textContent = partName;

  // تحذير إذا كان هناك كمية
  if (qtyWarning) {
    if (qty > 0) {
      qtyWarning.innerHTML = `<span style="color: var(--danger);">⚠️ تحذير: هذه القطعة تحتوي على كمية (${qty}) سيتم حذفها نهائياً!</span>`;
      qtyWarning.style.display = 'block';
    } else {
      qtyWarning.style.display = 'none';
    }
  }

  // حفظ معرف القطعة للحذف
  if (confirmBtn) {
    confirmBtn.onclick = () => deletePart(partId);
  }

  if (modal) modal.classList.add('active');
  Logger.log('[DELETE] Confirm modal opened for:', partId, partName);
}

function closeDeleteConfirmModal() {
  const modal = document.getElementById('deleteConfirmModal');
  if (modal) modal.classList.remove('active');
}

// 🗑️ تعليم قطعة غيار تالفة/هالكة → خصم كمية من المخزون كخسارة
function damagePart(partId) {
  const part = (allParts || []).find(p => p.id === partId);
  if (!part) return;
  if (typeof window.openDamageModal !== 'function') {
    if (window.showToast) showToast('دالة التلف غير متاحة — أعد تحميل الصفحة', 'error');
    return;
  }
  window.openDamageModal({
    itemType: 'repair_part',
    itemId: partId,
    itemName: part.name || `قطعة #${partId}`,
    maxQty: Number(part.qty || 0),
    unitCost: Number(part.unit_cost || 0),
    onDone: async () => { await loadParts(); }
  });
}
window.damagePart = damagePart;

async function deletePart(partId) {
  const btn = document.getElementById('btnConfirmDelete');
  const originalHtml = btn?.innerHTML;

  if (btn) {
    btn.disabled = true;
    btn.innerHTML = '<span>⏳</span> <span>جاري الحذف...</span>';
  }

  try {
    Logger.log('[DELETE] Deleting part:', partId);

    const response = await apiRequest(`repair-parts/${partId}`, {
      method: 'DELETE'
    });

    Logger.log('[DELETE] Success:', response);
    closeDeleteConfirmModal();
    showToast('تم حذف القطعة بنجاح', 'success');
    if (window.SoundFX) window.SoundFX.play('success');

    // إزالة من التحديد إن وجد
    selectedItems.delete(partId);
    updateSelectionUI();

    // إعادة تحميل البيانات
    await loadParts();

  } catch (error) {
    Logger.error('[DELETE] Error:', error);
    showToast('خطأ في الحذف: ' + error.message, 'error');
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.innerHTML = originalHtml;
    }
  }
}

// ═════════════════════════════════════
// 📦 BULK TRANSFER SYSTEM
// ═════════════════════════════════════
async function loadWarehouses() {
  try {
    const response = await apiRequest('warehouses');
    // الـ API بترجع { warehouses: [...] }
    allWarehouses = Array.isArray(response) ? response : (response?.warehouses || []);
    Logger.log('[WAREHOUSES] Loaded:', allWarehouses.length);
  } catch (error) {
    Logger.error('Failed to load warehouses:', error);
    allWarehouses = [];
  }
}

function openBulkTransferModal() {
  if (selectedItems.size === 0) {
    showToast('يرجى تحديد قطعة واحدة على الأقل', 'warning');
    return;
  }

  // Update count
  const countEl = document.getElementById('transferItemsCount');
  if (countEl) countEl.textContent = selectedItems.size;

  // Populate target warehouse dropdown
  const targetSelect = document.getElementById('targetWarehouse');
  if (targetSelect) {
    // Filter to only repair parts warehouses
    // storage_type يمكن يكون 'spare_parts' أو 'repair_parts'
    const repairPartsWarehouses = allWarehouses.filter(w => {
      if (w.id === parseInt(CURRENT_WAREHOUSE_ID)) return false;
      // المخزن الرئيسي لقطع الصيانة
      if (w.type === 'repair_parts') return true;
      // المخازن التخزينية (spare_parts أو repair_parts)
      if (w.is_storage_only === 1 && (w.storage_type === 'spare_parts' || w.storage_type === 'repair_parts')) return true;
      return false;
    });

    if (repairPartsWarehouses.length === 0) {
      targetSelect.innerHTML = '<option value="">-- لا توجد مخازن متاحة --</option>';
    } else {
      targetSelect.innerHTML = '<option value="">-- اختر المخزن الوجهة --</option>' +
        repairPartsWarehouses.map(w =>
          `<option value="${w.id}">${w.icon || '🔧'} ${window.escapeHtml(w.name)}</option>`
        ).join('');
    }
  }

  // Render selected items list
  renderTransferItemsList();

  // Clear notes
  const notesEl = document.getElementById('transferNotes');
  if (notesEl) notesEl.value = '';

  // Show modal
  const modal = document.getElementById('bulkTransferModal');
  if (modal) modal.classList.add('active');

  Logger.log('[TRANSFER] Modal opened with', selectedItems.size, 'items');
}

function closeBulkTransferModal() {
  const modal = document.getElementById('bulkTransferModal');
  if (modal) modal.classList.remove('active');
}

function renderTransferItemsList() {
  const listEl = document.getElementById('transferItemsList');
  if (!listEl) return;

  const selectedParts = allParts.filter(p => selectedItems.has(p.id));

  if (selectedParts.length === 0) {
    listEl.innerHTML = '<div style="padding: 20px; text-align: center; color: var(--text-secondary);">لا توجد قطع محددة</div>';
    return;
  }

  listEl.innerHTML = selectedParts.map(part => `
    <div class="transfer-item" data-id="${part.id}">
      <span class="transfer-item-icon">🔧</span>
      <div class="transfer-item-info">
        <div class="transfer-item-name">${window.escapeHtml(part.name)}</div>
        <div class="transfer-item-meta">${window.escapeHtml(part.category || '-')} | ${window.escapeHtml(part.sku || part.barcode || '-')}</div>
      </div>
      <div class="transfer-item-qty" style="display: flex; flex-direction: column; gap: 6px; min-width: 140px;">
        <span>المتاح: ${part.qty || 0}</span>
        <input
          type="number"
          class="transfer-qty-input"
          data-id="${part.id}"
          min="1"
          max="${part.qty || 1}"
          value="${Math.min(1, part.qty || 1)}"
          style="width: 100%; padding: 4px 8px; border-radius: 6px; border: 1px solid var(--border); background: var(--bg-secondary); color: var(--text-primary);"
          title="كمية التحويل"
        />
      </div>
      <button class="transfer-item-remove" onclick="removeFromTransfer(${part.id})" title="إزالة">✕</button>
    </div>
  `).join('');

  // Bind quantity validation
  listEl.querySelectorAll('.transfer-qty-input').forEach(input => {
    input.addEventListener('input', () => clampTransferQty(input));
    clampTransferQty(input);
  });
}

function clampTransferQty(input) {
  const max = Number(input.max || input.dataset.max || 1);
  let value = parseInt(input.value, 10);
  if (!Number.isFinite(value) || value < 1) value = 1;
  if (Number.isFinite(max) && max > 0 && value > max) value = max;
  input.value = value;
}

function removeFromTransfer(id) {
  const partId = parseInt(id);
  selectedItems.delete(partId);

  // Update checkbox in table
  const checkbox = document.querySelector(`.part-row-checkbox[data-id="${partId}"]`);
  if (checkbox) {
    checkbox.checked = false;
    const row = checkbox.closest('tr');
    if (row) row.classList.remove('selected-row');
  }

  updateSelectAllCheckbox();
  updateSelectionUI();

  // Update modal
  const countEl = document.getElementById('transferItemsCount');
  if (countEl) countEl.textContent = selectedItems.size;
  renderTransferItemsList();

  if (selectedItems.size === 0) {
    closeBulkTransferModal();
    showToast('تم إزالة جميع القطع', 'info');
  }

  Logger.log('[TRANSFER] Removed item:', partId, 'Remaining:', selectedItems.size);
}

async function executeBulkTransfer() {
  const targetWarehouseId = document.getElementById('targetWarehouse')?.value;
  const notes = document.getElementById('transferNotes')?.value || '';

  if (!targetWarehouseId) {
    showToast('يرجى اختيار المخزن الوجهة', 'warning');
    return;
  }

  if (selectedItems.size === 0) {
    showToast('لا توجد قطع للتحويل', 'warning');
    return;
  }

  // Build items array with selected quantity per item
  const items = [];
  for (const id of selectedItems) {
    const part = allParts.find(p => p.id === id);
    if (part && part.qty > 0) {
      const qtyInput = document.querySelector(`.transfer-qty-input[data-id="${id}"]`);
      let qty = qtyInput ? parseInt(qtyInput.value, 10) : part.qty;
      if (!Number.isFinite(qty) || qty < 1) qty = 1;
      if (qty > part.qty) qty = part.qty;
      items.push({
        item_type: 'repair_part',
        item_id: id,
        quantity: qty
      });
    }
  }

  if (items.length === 0) {
    showToast('لا توجد قطع متاحة للتحويل (الكمية = 0)', 'warning');
    return;
  }

  // Determine source warehouse
  let sourceWarehouseId = CURRENT_WAREHOUSE_ID;
  if (!sourceWarehouseId) {
    const repairPartsWarehouse = allWarehouses.find(w => w.type === 'repair_parts' && !w.is_storage_only);
    if (repairPartsWarehouse) {
      sourceWarehouseId = repairPartsWarehouse.id;
    } else {
      showToast('لم يتم العثور على المخزن المصدر', 'error');
      return;
    }
  }

  // Disable button
  const btn = document.getElementById('btnExecuteTransfer');
  const originalHtml = btn?.innerHTML;
  if (btn) {
    btn.disabled = true;
    btn.innerHTML = '<span>⏳</span> <span>جاري التحويل...</span>';
  }

  try {
    Logger.log('[TRANSFER] Starting bulk transfer:', {
      from: sourceWarehouseId,
      to: targetWarehouseId,
      items: items.length
    });

    const response = await fetch('elos-db://warehouse-transfers/bulk', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        from_warehouse_id: parseInt(sourceWarehouseId),
        to_warehouse_id: parseInt(targetWarehouseId),
        items: items,
        notes: notes
      })
    });

    const result = await response.json();

    if (!response.ok || !result.success) {
      throw new Error(result.error || 'فشل التحويل');
    }

    Logger.log('[TRANSFER] Success:', result);
    closeBulkTransferModal();
    showToast(result.message || `تم تحويل ${result.transfers?.length || items.length} قطعة بنجاح`, 'success');
    if (window.SoundFX) window.SoundFX.play('success');

    // Clear selection and reload
    clearSelection();
    await loadParts();

  } catch (error) {
    Logger.error('[TRANSFER] Error:', error);
    showToast('خطأ في التحويل: ' + error.message, 'error');
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.innerHTML = originalHtml;
    }
  }
}

// ═════════════════════════════════════
// 📊 AVERAGE PRICES - توحيد الأسعار
// ═════════════════════════════════════
function openAveragePricesModal() {
  Logger.log('[AVG_PRICES] Opening modal, selectedItems:', selectedItems.size);

  if (selectedItems.size < 2) {
    showToast('يرجى تحديد قطعتين على الأقل لتوحيد الأسعار', 'warning');
    return;
  }

  const modal = document.getElementById('averagePricesModal');
  Logger.log('[AVG_PRICES] Modal element:', modal);
  if (!modal) {
    Logger.error('[AVG_PRICES] Modal not found!');
    showToast('خطأ: لم يتم العثور على نافذة توحيد الأسعار', 'error');
    return;
  }

  // Get selected parts data
  const selectedParts = allParts.filter(p => selectedItems.has(p.id));

  if (selectedParts.length < 2) {
    showToast('يرجى تحديد قطعتين على الأقل', 'warning');
    return;
  }

  // Update count
  document.getElementById('avgPartsCount').textContent = selectedParts.length;

  // Render parts list
  const listEl = document.getElementById('avgPartsList');
  listEl.innerHTML = selectedParts.map(p => `
    <div style="display: flex; align-items: center; gap: 12px; padding: 10px 14px; border-bottom: 1px solid var(--border-color);">
      <span style="font-size: 18px;">🔧</span>
      <div style="flex: 1;">
        <div style="font-weight: 600; color: var(--text-primary); font-size: 13px;">${escapeHtml(p.name)}</div>
        <div style="font-size: 11px; color: var(--text-secondary);">${p.category || '-'} | الكمية: ${p.quantity}</div>
      </div>
      <div style="text-align: left; font-size: 12px;">
        <div style="color: var(--danger);">شراء: ${window.fmtMoney(p.unit_cost || 0, { abbrev: false, currency: false })}</div>
        <div style="color: var(--success);">بيع: ${window.fmtMoney(p.sell_price || 0, { abbrev: false, currency: false })}</div>
      </div>
    </div>
  `).join('');

  // Calculate statistics - في قطع الغيار اسم الـ field هو unit_cost وليس purchase_price
  const purchasePrices = selectedParts.map(p => Number(p.unit_cost || 0));
  const salePrices = selectedParts.map(p => Number(p.sell_price || 0));

  const avgPurchase = Math.round(purchasePrices.reduce((a, b) => a + b, 0) / purchasePrices.length);
  const avgSale = Math.round(salePrices.reduce((a, b) => a + b, 0) / salePrices.length);
  const minPurchase = Math.min(...purchasePrices);
  const maxPurchase = Math.max(...purchasePrices);
  const minSale = Math.min(...salePrices);
  const maxSale = Math.max(...salePrices);

  // Update UI
  document.getElementById('avgPartMinPurchase').textContent = window.fmtMoney(minPurchase, { abbrev: false });
  document.getElementById('avgPartMaxPurchase').textContent = window.fmtMoney(maxPurchase, { abbrev: false });
  document.getElementById('avgPartAvgPurchase').textContent = window.fmtMoney(avgPurchase, { abbrev: false });

  document.getElementById('avgPartMinSale').textContent = window.fmtMoney(minSale, { abbrev: false });
  document.getElementById('avgPartMaxSale').textContent = window.fmtMoney(maxSale, { abbrev: false });
  document.getElementById('avgPartAvgSale').textContent = window.fmtMoney(avgSale, { abbrev: false });

  const expectedProfit = avgSale - avgPurchase;
  document.getElementById('avgPartExpectedProfit').textContent = window.fmtMoney(expectedProfit, { abbrev: false });
  document.getElementById('avgPartExpectedProfit').style.color = expectedProfit >= 0 ? 'var(--success)' : 'var(--danger)';

  // Store calculated values
  modal.dataset.avgPurchase = avgPurchase;
  modal.dataset.avgSale = avgSale;
  modal.dataset.itemIds = JSON.stringify(Array.from(selectedItems));

  modal.classList.add('active');
  Logger.log('[AVG_PRICES] Modal opened successfully');
}

function closeAveragePricesModal() {
  const modal = document.getElementById('averagePricesModal');
  if (modal) modal.classList.remove('active');
}

async function applyPartAveragePrices() {
  const modal = document.getElementById('averagePricesModal');
  const applyPurchase = document.getElementById('avgPartApplyPurchase')?.checked;
  const applySale = document.getElementById('avgPartApplySale')?.checked;

  if (!applyPurchase && !applySale) {
    showToast('يرجى اختيار خيار واحد على الأقل للتوحيد', 'warning');
    return;
  }

  const avgPurchase = Number(modal.dataset.avgPurchase || 0);
  const avgSale = Number(modal.dataset.avgSale || 0);
  const itemIds = JSON.parse(modal.dataset.itemIds || '[]');

  if (itemIds.length < 2) {
    showToast('لا توجد قطع كافية', 'warning');
    return;
  }

  // Confirmation
  const confirmMsg = `هل أنت متأكد من توحيد أسعار ${itemIds.length} قطعة؟\n\n` +
    (applyPurchase ? `✓ سعر الشراء الجديد: ${fmt(avgPurchase)} ج.م\n` : '') +
    (applySale ? `✓ سعر البيع الجديد: ${fmt(avgSale)} ج.م` : '');

  // ✅ FIX: confirm() الأصلي في Electron بيجمّد خانات الكتابة بعد إغلاقه
  const okAvg = typeof showConfirm === 'function' ? await showConfirm(confirmMsg, 'توحيد', 'إلغاء', 'warning') : true;
  if (!okAvg) return;

  // Disable button
  const btn = document.getElementById('btnApplyPartAveragePrices');
  const originalHtml = btn?.innerHTML;
  if (btn) {
    btn.disabled = true;
    btn.innerHTML = '<span>⏳</span><span>جاري التطبيق...</span>';
  }

  try {
    const response = await fetch('elos-db://repair-parts/average-prices', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        item_ids: itemIds,
        avg_purchase_price: applyPurchase ? avgPurchase : null,
        avg_sale_price: applySale ? avgSale : null
      })
    });

    const result = await response.json();

    if (!response.ok || !result.success) {
      throw new Error(result.error || 'فشل تطبيق المتوسط');
    }

    showToast(`✅ تم توحيد أسعار ${result.updated} قطعة بنجاح`, 'success');
    if (window.SoundFX) window.SoundFX.play('success');

    closeAveragePricesModal();
    clearSelection();
    await loadParts();

  } catch (error) {
    Logger.error('[AVERAGE_PRICES] Error:', error);
    showToast('خطأ: ' + error.message, 'error');
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.innerHTML = originalHtml;
    }
  }
}

// ═════════════════════════════════════
// 🌐 MAKE FUNCTIONS GLOBAL
// ═════════════════════════════════════
window.openEditPartModal = openEditPartModal;
window.openAdjustModal = openAdjustModal;
window.printPartBarcode = printPartBarcode;
window.closePartDetailsModal = closePartDetailsModal;
window.editFromDetails = editFromDetails;
window.printFromDetails = printFromDetails;
window.openPartDetails = openPartDetails;
window.toggleSelectAll = toggleSelectAll;
window.toggleRowSelection = toggleRowSelection;
window.clearSelection = clearSelection;
window.openBulkTransferModal = openBulkTransferModal;
window.closeBulkTransferModal = closeBulkTransferModal;
window.removeFromTransfer = removeFromTransfer;
window.executeBulkTransfer = executeBulkTransfer;
window.confirmDeletePart = confirmDeletePart;
window.closeDeleteConfirmModal = closeDeleteConfirmModal;
window.deletePart = deletePart;
window.openAveragePricesModal = openAveragePricesModal;
window.closeAveragePricesModal = closeAveragePricesModal;
window.applyPartAveragePrices = applyPartAveragePrices;

// ═════════════════════════════════════
// 🚀 INITIALIZATION
// ═════════════════════════════════════
document.addEventListener('DOMContentLoaded', () => {
  Logger.log('🔧 Repair Parts page initialized');

  // استخراج warehouse_id و warehouse_name من URL أو SPA params
  const urlParams = new URLSearchParams(window.location.search);
  CURRENT_WAREHOUSE_ID = urlParams.get('warehouse_id') ||
                         (window.__SPA_PARAMS__ && window.__SPA_PARAMS__.warehouse_id) ||
                         null;
  CURRENT_WAREHOUSE_NAME = urlParams.get('warehouse_name') ||
                           (window.__SPA_PARAMS__ && window.__SPA_PARAMS__.warehouse_name) ||
                           null;

  // مخزن الصفحة — الأدوات المشتركة (الجرد/الفلاتر) بتاخده صراحة (شوف wh-stocktake.js)
  window.__whPageWarehouseId = CURRENT_WAREHOUSE_ID ? parseInt(CURRENT_WAREHOUSE_ID) : null;

  if (CURRENT_WAREHOUSE_ID) {
    Logger.log('📦 Filtering by warehouse_id:', CURRENT_WAREHOUSE_ID);
    // جلب اسم المخزن إذا لم يكن موجوداً
    loadWarehouseInfo();
  }

  // Initialize barcode scanner
  initBarcodeScanner();
  Logger.log('📷 Barcode scanner ready');

  // Load data
  loadParts();
  loadWarehouses(); // تحميل المخازن للتحويل
  
  // Event listeners
  const searchInput = document.getElementById('searchInput');
  if (searchInput) {
    searchInput.addEventListener('input', () => {
      clearTimeout(searchDebounceTimer);
      searchDebounceTimer = setTimeout(() => {
        filterParts();
      }, 300);
    });
  }
  
  // الفلاتر الجديدة (الفئة/اللون/حالة المخزون) — الصفحة ماكانش فيها ولا فلتر
  ['fCategory', 'fBrand', 'fColor', 'fStock'].forEach(id => {
    document.getElementById(id)?.addEventListener('change', filterParts);
  });
  document.getElementById('btnResetFilters')?.addEventListener('click', () => {
    window.clearFilterMemory?.('parts', window.__whPageWarehouseId);
    window.resetPartFilters();
  });


  const btnAddPart = document.getElementById('btnAddPart');
  if (btnAddPart) {
    btnAddPart.addEventListener('click', openAddPartModal);
  }
  
  const partModalClose = document.getElementById('partModalClose');
  const btnCancelPart = document.getElementById('btnCancelPart');
  if (partModalClose) partModalClose.addEventListener('click', closePartModal);
  if (btnCancelPart) btnCancelPart.addEventListener('click', closePartModal);
  
  const partForm = document.getElementById('partForm');
  if (partForm) {
    partForm.addEventListener('submit', handlePartSubmit);
  }
  
  const adjustModalClose = document.getElementById('adjustModalClose');
  const btnCancelAdjust = document.getElementById('btnCancelAdjust');
  if (adjustModalClose) adjustModalClose.addEventListener('click', closeAdjustModal);
  if (btnCancelAdjust) btnCancelAdjust.addEventListener('click', closeAdjustModal);
  
  const adjustForm = document.getElementById('adjustForm');
  if (adjustForm) {
    adjustForm.addEventListener('submit', handleAdjustSubmit);
  }
  
  // Close modals on overlay click
  const partModal = document.getElementById('partModal');
  const adjustModal = document.getElementById('adjustModal');
  const bulkTransferModal = document.getElementById('bulkTransferModal');

  if (partModal) {
    partModal.addEventListener('click', (e) => {
      if (e.target === partModal) closePartModal();
    });
  }

  if (adjustModal) {
    adjustModal.addEventListener('click', (e) => {
      if (e.target === adjustModal) closeAdjustModal();
    });
  }

  if (bulkTransferModal) {
    bulkTransferModal.addEventListener('click', (e) => {
      if (e.target === bulkTransferModal) closeBulkTransferModal();
    });
  }

  const deleteConfirmModal = document.getElementById('deleteConfirmModal');
  if (deleteConfirmModal) {
    deleteConfirmModal.addEventListener('click', (e) => {
      if (e.target === deleteConfirmModal) closeDeleteConfirmModal();
    });
  }

  // ═════════════════════════════════════
  // ✅ SELECTION EVENT LISTENERS
  // ═════════════════════════════════════
  // Select All checkbox
  const selectAll = document.getElementById('selectAll');
  if (selectAll) {
    selectAll.addEventListener('change', (e) => {
      toggleSelectAll(e.target.checked);
    });
  }

  // Row checkboxes - Event Delegation
  const partsTableBody = document.getElementById('partsTableBody');
  if (partsTableBody) {
    partsTableBody.addEventListener('change', (e) => {
      if (e.target.matches('.part-row-checkbox')) {
        toggleRowSelection(e.target.dataset.id, e.target.checked);
      }
    });
  }

  // Clear Selection button
  const btnClearSelection = document.getElementById('btnClearSelection');
  if (btnClearSelection) {
    btnClearSelection.addEventListener('click', clearSelection);
  }

  // Bulk Transfer button
  const btnBulkTransfer = document.getElementById('btnBulkTransfer');
  if (btnBulkTransfer) {
    btnBulkTransfer.addEventListener('click', openBulkTransferModal);
  }

  // Average Prices button
  const btnAveragePrices = document.getElementById('btnAveragePrices');
  if (btnAveragePrices) {
    btnAveragePrices.addEventListener('click', openAveragePricesModal);
  }
  const btnDeleteSelected = document.getElementById('btnDeleteSelected');
  if (btnDeleteSelected) {
    btnDeleteSelected.addEventListener('click', deleteSelectedParts);
  }

  const btnPrintBarcodesSelection = document.getElementById('btnPrintBarcodesSelection');
  if (btnPrintBarcodesSelection) {
    btnPrintBarcodesSelection.addEventListener('click', printSelectedPartsBarcodes);
  }
  const btnExportExcelSelection = document.getElementById('btnExportExcelSelection');
  if (btnExportExcelSelection) {
    btnExportExcelSelection.addEventListener('click', exportSelectedPartsExcel);
  }

  Logger.log('✅ Selection system initialized');
});


// ═════════════════════════════════════
// 🔽 القوائم المنسدلة (أدوات الصفحة + إجراءات الصف)
// ═════════════════════════════════════
// ⚠️ قائمة الصف بتتنقل لـ<body> وقت الفتح. السبب اتوثّق في
//    docs/warehouses-ux-plan.md (فخ رقم 7): .table-container عنده
//    overflow:auto، وأي أب بـbackdrop-filter بيبقى containing block
//    لأي position:fixed جوّه فالقائمة بتروح بره النظر.
let partsMenuHome = null;

function closePartRowMenus() {
  document.querySelectorAll('.wh-menu.is-open').forEach(m => m.classList.remove('is-open'));
  document.querySelectorAll('body > .wh-menu-list.wh-menu-floating').forEach(l => {
    l.classList.remove('wh-menu-floating');
    l.removeAttribute('style');
    if (partsMenuHome) partsMenuHome.appendChild(l);
  });
  partsMenuHome = null;
}
window.closePartRowMenus = closePartRowMenus;

window.togglePartRowMenu = function (event, id) {
  event.stopPropagation();
  const wrap = event.currentTarget.closest('.wh-menu');
  if (!wrap) return;
  const wasOpen = wrap.classList.contains('is-open');
  closePartRowMenus();
  if (wasOpen) return;

  const list = wrap.querySelector('.wh-menu-list');
  if (!list) return;
  const r = event.currentTarget.getBoundingClientRect();
  wrap.classList.add('is-open');

  partsMenuHome = wrap;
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
};

// قائمة «أدوات» في رأس الصفحة — عادية، مش محتاجة نقل
window.closePartsTools = function () {
  document.getElementById('partsToolsMenu')?.classList.remove('is-open');
};
window.togglePartsTools = function (event) {
  event.stopPropagation();
  document.getElementById('partsToolsMenu')?.classList.toggle('is-open');
};

document.addEventListener('click', () => { closePartRowMenus(); window.closePartsTools(); });
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') { closePartRowMenus(); window.closePartsTools(); }
});
window.addEventListener('scroll', closePartRowMenus, true);
window.addEventListener('resize', closePartRowMenus);


// ═══════════════════════════════════════════════════════════════
// 📦 إضافة أصناف متعددة + المورد المرجعي
// ───────────────────────────────────────────────────────────────
// ⚠️ المورد هنا **للعلم بس**: الإضافة من المخزن رصيد افتتاحي مابيحركش
//    فلوس (مفيش خزينة ولا دين على المحل). الشراء الفعلي من مورد له
//    مساره في المشتريات وبيسجّل في `supplier_transactions`.
// ═══════════════════════════════════════════════════════════════

// تحميل قايمة الموردين في أي عدد من الـselects (بيستخدم الأداة المشتركة)
async function fillPartSupplierSelects(ids) {
  try {
    if (!window.SupplierPicker) return;
    await window.SupplierPicker.load();
    window.SupplierPicker.fill(ids, { newOptionValue: '__new__', newOptionLabel: '➕ مورد جديد…' });
    ids.forEach(id => {
      const sel = document.getElementById(id);
      if (!sel) return;
      // خيار «بدون مورد» — المورد اختياري بالكامل
      if (!sel.querySelector('option[value=""]')) {
        const none = document.createElement('option');
        none.value = ''; none.textContent = '— بدون مورد —';
        sel.insertBefore(none, sel.firstChild);
      }
      sel.value = '';
    });
  } catch (e) { Logger.warn('[RP] supplier list failed:', e?.message); }
}

// إظهار خانتي «مورد جديد» في مودال القطعة الواحدة
window.onPartSupplierChange = function () {
  const sel = document.getElementById('partSupplierId');
  const box = document.getElementById('partSupplierNewFields');
  if (box) box.style.display = (sel && sel.value === '__new__') ? 'grid' : 'none';
};

// بيرجّع supplier_id النهائي (وبيسجّل المورد الجديد لو اتطلب)
async function resolvePartSupplier(selectId, nameId, phoneId) {
  const sel = document.getElementById(selectId);
  const val = sel ? sel.value : '';
  if (!val) return null;
  if (val !== '__new__') return parseInt(val, 10) || null;
  if (!window.SupplierPicker) return null;
  const id = await window.SupplierPicker.ensure(
    (document.getElementById(nameId) || {}).value || '',
    (document.getElementById(phoneId) || {}).value || '',
    {
      notes: 'تم تسجيله من مخزن قطع الغيار',
      refillSelects: [selectId],
      fillOpts: { newOptionValue: '__new__', newOptionLabel: '➕ مورد جديد…' }
    }
  );
  return id ? (parseInt(id, 10) || null) : null;
}

// إظهار خانتي «مورد جديد» في المودال الجماعي
window.onRpbSupplierChange = function () {
  const sel = document.getElementById('rpbSupplierId');
  const box = document.getElementById('rpbSupplierNewFields');
  if (box) box.style.display = (sel && sel.value === '__new__') ? 'grid' : 'none';
};

// ── مودال الأصناف المتعددة ──
let rpbRowIndex = 0;

window.openRpBulk = async function () {
  rpbRowIndex = 0;
  document.getElementById('rpbList').innerHTML = '';
  rpbShowMsg([]);
  bindRpbList();
  ['rpbCategory', 'rpbBrand', 'rpbColor', 'rpbSupplierNewName', 'rpbSupplierNewPhone'].forEach(id => { const e = document.getElementById(id); if (e) e.value = ''; });
  const rpbNew = document.getElementById('rpbSupplierNewFields');
  if (rpbNew) rpbNew.style.display = 'none';
  const mq = document.getElementById('rpbMinQty'); if (mq) mq.value = '0';
  // ⚠️ الصفحة دي بتكشف المودالات بكلاس `active` (شوف .modal-overlay.active
  //    في الـCSS) مش `show` — الخلط بينهم بيفتح مودال مخفي من غير أي خطأ.
  document.getElementById('rpBulkModal')?.classList.add('active');
  await fillPartSupplierSelects(['rpbSupplierId']);
  addRpbRow();
  document.querySelector('#rpbList .rpb-name')?.focus();
};

window.closeRpBulk = function () {
  document.getElementById('rpBulkModal')?.classList.remove('active');
};

window.addRpbRow = function () {
  const list = document.getElementById('rpbList');
  if (!list) return;
  rpbRowIndex++;
  const i = rpbRowIndex;
  const row = document.createElement('div');
  row.className = 'rpb-row';
  row.id = `rpbRow_${i}`;
  row.innerHTML = `
    <span class="rpb-num">${i}</span>
    <input type="text"   class="rpb-name" id="rpbName_${i}"  placeholder="اسم الصنف" oninput="updateRpbSummary()">
    <input type="text"   class="rpb-code" id="rpbCode_${i}"  placeholder="تلقائي" autocomplete="off" title="سيبه فاضي والباركود يتولّد تلقائي، أو اكتبه/امسحه بالسكانر">
    <input type="number" class="rpb-qty"  id="rpbQty_${i}"   placeholder="الكمية" min="0" step="0.01" value="1" oninput="updateRpbSummary()">
    <input type="number" class="rpb-cost" id="rpbCost_${i}"  placeholder="التكلفة" min="0" step="0.01" oninput="updateRpbSummary()">
    <input type="number" class="rpb-sell" id="rpbSell_${i}"  placeholder="سعر البيع" min="0" step="0.01">
    <input type="number" class="rpb-whol" id="rpbWhol_${i}"  placeholder="جملة" min="0" step="0.01">
    <button type="button" class="rpb-del" onclick="removeRpbRow(${i})" title="حذف">×</button>`;
  list.appendChild(row);
  // 🏷️ تسعير تلقائي للصف — من غير سطر التلميح عشان الصف flex مضغوط
  if (window.ElosAutoPrice && window.ElosAutoPrice.bind) {
    window.ElosAutoPrice.bind(row.querySelector('.rpb-cost'), row.querySelector('.rpb-sell'), 'repair_parts', { hint: false });
  }
  updateRpbSummary();
  document.getElementById(`rpbName_${i}`)?.focus();
};

// ربط مرة واحدة (تعيين مباشر مش addEventListener): تنضيف علامة الخطأ + Enter من السكانر
function bindRpbList() {
  const list = document.getElementById('rpbList');
  if (!list) return;
  list.oninput = (e) => {
    if (e.target.classList && e.target.classList.contains('rpb-bad')) {
      e.target.classList.remove('rpb-bad');
      if (!document.querySelector('#rpbList .rpb-bad')) rpbShowMsg([]);
    }
  };
  // 📟 السكانر بيبعت Enter بعد الباركود — ننقل للكمية ومانسيبش الـEnter يعدّي لأي حاجة تانية
  list.onkeydown = (e) => {
    if (e.key !== 'Enter' || !e.target.classList || !e.target.classList.contains('rpb-code')) return;
    e.preventDefault();
    e.stopPropagation();
    e.target.closest('.rpb-row')?.querySelector('.rpb-qty')?.focus();
  };
}

// رسالة الأخطاء فوق الصفوف — كل سطر متهرّب منه
function rpbShowMsg(lines) {
  const box = document.getElementById('rpbMsg');
  if (!box) return;
  if (!lines || !lines.length) { box.style.display = 'none'; box.innerHTML = ''; return; }
  box.innerHTML = lines.map(l => `<div>${window.escapeHtml(l)}</div>`).join('');
  box.style.display = 'block';
}

window.removeRpbRow = function (i) {
  document.getElementById(`rpbRow_${i}`)?.remove();
  // إعادة الترقيم حسب الترتيب مش حسب الفهرس الداخلي
  document.querySelectorAll('#rpbList .rpb-num').forEach((el, k) => { el.textContent = k + 1; });
  updateRpbSummary();
};

window.updateRpbSummary = function () {
  const rows = document.querySelectorAll('#rpbList .rpb-row');
  let ready = 0, total = 0, missingCost = 0;
  rows.forEach(row => {
    const id = row.id.replace('rpbRow_', '');
    const name = (document.getElementById(`rpbName_${id}`)?.value || '').trim();
    if (!name) return;
    ready++;
    const qty = parseFloat(document.getElementById(`rpbQty_${id}`)?.value) || 0;
    const cost = parseFloat(document.getElementById(`rpbCost_${id}`)?.value) || 0;
    if (!cost) missingCost++;
    total += qty * cost;
  });

  const empty = document.getElementById('rpbEmpty');
  if (empty) empty.style.display = rows.length ? 'none' : '';

  const chip = document.getElementById('rpbChip');
  if (chip) {
    chip.classList.toggle('has-warn', missingCost > 0);
    if (!rows.length) chip.textContent = 'مفيش أصناف لسه';
    else {
      let t = `${ready} صنف`;
      if (rows.length > ready) t += ` · ${rows.length - ready} صف فاضي`;
      if (missingCost) t += ` · ⚠ ${missingCost} من غير تكلفة`;
      chip.textContent = t;
    }
  }
  const set = (id, v) => { const e = document.getElementById(id); if (e) e.textContent = v; };
  set('rpbCount', ready);
  set('rpbSaveCount', ready);
  set('rpbTotal', (typeof fmt === 'function') ? fmt(total, 2) : total.toFixed(elosDp()));
};

window.submitRpBulk = async function () {
  const rows = document.querySelectorAll('#rpbList .rpb-row');

  // 🔁 نفس الباركود في صفين جوه المودال → نعلّم الخانتين ونمنع الحفظ (قبل أي تسجيل مورد)
  document.querySelectorAll('#rpbList .rpb-code').forEach(el => el.classList.remove('rpb-bad'));
  const seenCodes = new Map();
  rows.forEach((row, k) => {
    if (!(row.querySelector('.rpb-name')?.value || '').trim()) return;
    const code = (row.querySelector('.rpb-code')?.value || '').trim();
    if (!code) return;
    if (!seenCodes.has(code)) seenCodes.set(code, []);
    seenCodes.get(code).push(k + 1);
  });
  const dupLines = [];
  seenCodes.forEach((nums, code) => {
    if (nums.length < 2) return;
    dupLines.push(`الباركود ${code} مكتوب في الصفوف ${nums.join(' و ')} — غيّر واحد منهم أو سيبه فاضي عشان يتولّد تلقائي`);
    nums.forEach(n => rows[n - 1].querySelector('.rpb-code')?.classList.add('rpb-bad'));
  });
  if (dupLines.length) {
    rpbShowMsg(dupLines);
    showToast('فيه باركود مكرر في المودال — راجع الخانات الحمرا', 'warning');
    document.querySelector('#rpbList .rpb-bad')?.focus();
    return;
  }
  rpbShowMsg([]);
  const shared = {
    category: (document.getElementById('rpbCategory')?.value || '').trim() || null,
    brand: (document.getElementById('rpbBrand')?.value || '').trim() || null,
    color: (document.getElementById('rpbColor')?.value || '').trim() || null,
    min_qty: parseFloat(document.getElementById('rpbMinQty')?.value) || 0
  };
  const supplierId = await resolvePartSupplier('rpbSupplierId', 'rpbSupplierNewName', 'rpbSupplierNewPhone');

  const items = [];
  rows.forEach(row => {
    const id = row.id.replace('rpbRow_', '');
    const v = (p) => (document.getElementById(`${p}_${id}`)?.value || '').trim();
    const name = v('rpbName');
    if (!name) return;
    const code = v('rpbCode');
    items.push({
      _row: row,
      name,
      // الباركود اختياري: فاضي = السيرفر يولّده، ومكتوب = يتبعت
      ...(code ? { barcode: code } : {}),
      category: shared.category,
      brand: shared.brand,
      color: shared.color,
      min_qty: shared.min_qty,
      supplier_id: supplierId,
      qty: parseFloat(v('rpbQty')) || 0,
      unit_cost: parseFloat(v('rpbCost')) || 0,
      sell_price: parseFloat(v('rpbSell')) || 0,
      wholesale_price: parseFloat(v('rpbWhol')) || 0
    });
  });

  if (!items.length) { showToast('اكتب اسم صنف واحد على الأقل', 'warning'); return; }

  // 🛡️ حارس التسعير على كل صف
  if (typeof window.elosEnforcePricingPolicy === 'function') {
    const okPrice = await window.elosEnforcePricingPolicy(items.map(it => ({
      label: it.name, cost: it.unit_cost, sell: it.sell_price, wholesale: it.wholesale_price
    })));
    if (!okPrice) return;
  }

  try {
    const res = await apiRequest('repair-parts-bulk-import', {
      method: 'POST',
      body: JSON.stringify({
        items: items.map(({ _row, ...it }) => it),
        warehouse_id: CURRENT_WAREHOUSE_ID,
        movement_type: 'initial',      // رصيد افتتاحي — مش استيراد إكسل
        movement_note: 'إضافة أولية (دفعة)'
      })
    });
    const errs = (res && res.errors) || [];
    const okCount = typeof res.added === 'number' ? res.added : items.length - errs.length;
    showToast(`تم إضافة ${okCount} صنف` + (errs.length ? ` · ${errs.length} فشلوا` : ''), errs.length ? 'warning' : 'success');
    if (errs.length) {
      Logger.warn('[RP] bulk errors:', errs);
      // اللي اتحفظ يتشال من المودال، واللي اترفض يفضل بخاناته ومتعلّم
      const badRows = new Map();
      errs.forEach(er => { const it = items[er.index]; if (it && it._row) badRows.set(it._row, er); });
      items.forEach(it => { if (!badRows.has(it._row)) it._row.remove(); });
      document.querySelectorAll('#rpbList .rpb-num').forEach((el, k) => { el.textContent = k + 1; });
      updateRpbSummary();
      const lines = [];
      badRows.forEach((er, row) => {
        row.querySelector('.rpb-code')?.classList.add('rpb-bad');
        const n = Array.from(document.querySelectorAll('#rpbList .rpb-row')).indexOf(row) + 1;
        lines.push(`الصف ${n}${er.name ? ' (' + er.name + ')' : ''}: ${er.error || 'فشل الحفظ'} — غيّر الباركود أو سيبه فاضي عشان يتولّد تلقائي`);
      });
      rpbShowMsg(lines);
      await loadParts();
      if (typeof window.refreshRepairPartsList === 'function') window.refreshRepairPartsList();
      document.querySelector('#rpbList .rpb-bad')?.focus();
      return;
    }
    closeRpBulk();
    await loadParts();
    if (typeof window.refreshRepairPartsList === 'function') window.refreshRepairPartsList();
  } catch (e) {
    Logger.error('[RP] bulk add failed:', e);
    showToast(e.message || 'فشل حفظ الأصناف', 'error');
  }
};

