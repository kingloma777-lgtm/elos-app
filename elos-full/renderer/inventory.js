// ═══════════════════════════════════════════════════════════════
// 📦 ELOS INVENTORY SYSTEM - Enhanced Version with Sorting & Details
// ═══════════════════════════════════════════════════════════════

// Fallbacks if utils.js not loaded yet
if (!window.Logger) window.Logger = { log: () => {}, warn: () => {}, error: console.error, debug: () => {}, info: () => {} };
if (!window.fmt) window.fmt = (n, decimals = 2) => Number(n || 0).toLocaleString('en-US', { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
if (!window.escapeHtml) window.escapeHtml = (text) => { if (text === null || text === undefined) return ''; const div = document.createElement('div'); div.textContent = String(text); return div.innerHTML; };
const fmt = window.fmt;
const escapeHtml = window.escapeHtml;

// ═════════════════════════════════════
// 💾 CACHING SYSTEM
// ═════════════════════════════════════
// ⚠️ الكشف بالـparam مش باسم الملف: بعد دمج storage-devices.html في
//    inventory.html بقى نفس الملف بيخدم الاتنين، والفرق هو warehouse_id.
//    لو فضل الكشف بالاسم كان هيمسح الحالة اللي الـbootstrap لسه ضابطها
//    (السكربت في أول الـHTML بيشتغل قبل الموديول ده).
const isStorageDevicesPage = !!new URLSearchParams(window.location.search).get('warehouse_id');
if (!isStorageDevicesPage) {
  // Ensure main inventory does not inherit storage filters
  localStorage.removeItem('isStorageWarehouse');
  localStorage.removeItem('currentWarehouseId');
}
const InventoryCache = {
  data: {},
  stats: {},

  getCacheKey() {
    // Create unique key based on current filters AND warehouse
    const imei = document.getElementById('qImei')?.value.trim() || '';
    const condition = document.getElementById('fCondition')?.value || '';
    const status = document.getElementById('fStatus')?.value || '';
    const warehouseId = localStorage.getItem('currentWarehouseId') || 'main';
    return `${warehouseId}_${imei}_${condition}_${status}`;
  },
  
  set(type, value) {
    const key = this.getCacheKey();
    if (!this[type]) this[type] = {};
    this[type][key] = {
      value: value,
      timestamp: Date.now()
    };
  },
  
  get(type) {
    const key = this.getCacheKey();
    if (!this[type] || !this[type][key]) {
      return null;
    }
    
    const cached = this[type][key];
    const age = Date.now() - cached.timestamp;
    const ttl = 30000; // 30 seconds
    
    if (age > ttl) {
      delete this[type][key];
      return null;
    }
    
    return cached.value;
  },
  
  clear() {
    // 🔔 أي عملية غيّرت المخزون بتصفّي الكاش — فده أضمن مكان نبعت منه
    //    الإشعار لنقطة البيع (الصفحة الوحيدة اللي بتفضل حيّة وبتعرض كميات).
    //    نداء التحميل الأول مستثنى: مجرد فتح الصفحة مش تغيير، وكان بيعمل
    //    refresh كامل للـPOS (3 عمليات بحث) على الفاضي.
    if (this._notifyArmed) {
      try { window.notifyStockChanged?.('inventory'); } catch (e) {}
    } else {
      this._notifyArmed = true;
    }
    this.data = {};
    this.stats = {};
  }
};

// Clear cache on certain events
window.addEventListener('focus', () => {
  // Refresh cache when user returns to tab
});

// Clear cache on page load to ensure fresh data
InventoryCache.clear();
console.log('[Inventory] Cache cleared on page load');
console.log('[Inventory] currentWarehouseId:', localStorage.getItem('currentWarehouseId'));
console.log('[Inventory] isStorageWarehouse:', localStorage.getItem('isStorageWarehouse'));

// ═════════════════════════════════════
// 🛠️ UTILITIES
// ═════════════════════════════════════
// fmt() is now imported from utils.js (window.fmt)

// Debounce function for search optimization
function debounce(func, delay = 300) {
  let timeoutId;
  return function (...args) {
    clearTimeout(timeoutId);
    timeoutId = setTimeout(() => func.apply(this, args), delay);
  };
}

// ═════════════════════════════════════
// 🔄 SORTING STATE
// ═════════════════════════════════════
let sortColumn = null;
let sortDirection = 'asc';

// ═════════════════════════════════════
// ✅ DEVICE MULTI-SELECT SYSTEM
// ═════════════════════════════════════
let selectedDevices = new Set();
let availableDeviceWarehouses = [];
let mainDeviceWarehouseId = null;

// Toggle select all devices
window.toggleSelectAllDevices = function(checkbox) {
  const isChecked = checkbox.checked;

  // ☑️ **الكل يعني الكل** — مش الصفحة المعروضة.
  //    الجدول بيعرض 50 صف في المرة، والدالة كانت بتمشي على
  //    `.device-row-checkbox` يعني عناصر **الـDOM الموجودة** بس. فمحل عنده
  //    300 جهاز يدوس «تحديد الكل» ويتحدّد له 50، وأي إجراء جماعي بعدها
  //    (أرشفة/حذف/تحويل) بيشتغل على 50 وهو فاكر إنه شغّال على الكل.
  //    دلوقتي بنحدّد من `filteredList` (الداتا المفلترة كلها) وبنفرد الجدول
  //    عشان اللي المستخدم شايفه يطابق اللي اتحدد فعلاً.
  const all = Array.isArray(filteredList) ? filteredList : [];

  if (isChecked) {
    all.forEach(d => selectedDevices.add(Number(d.id)));
    // نفرد الصفحات لو فيه أكتر من صفحة — من غير كده المستخدم شايف 50 صف
    // متحدّدين والعدّاد بيقول 300، وده بيبان كأنه عطل.
    if (!viewingAll && all.length > rowsPerPage) {
      viewingAll = true;
      const btn = document.getElementById('viewAllBtn');
      if (btn) { btn.textContent = 'عرض بصفحات'; btn.classList.add('active'); }
      renderTable();
      if (typeof showToast === 'function') {
        showToast(`اتحدد ${all.length} جهاز — الجدول اتفرد عشان تشوفهم كلهم`, 'info', 2500);
      }
    }
  } else {
    all.forEach(d => selectedDevices.delete(Number(d.id)));
  }

  // مزامنة الصفوف الظاهرة (سواء اتفردت أو لأ)
  document.querySelectorAll('.device-row-checkbox').forEach(cb => {
    cb.checked = isChecked;
    const row = cb.closest('tr');
    if (row) row.classList.toggle('device-selected-row', isChecked);
  });

  updateDeviceSelectionUI();
};

// Toggle single device selection
window.toggleDeviceSelection = function(checkbox, id) {
  const deviceId = parseInt(id);
  if (checkbox.checked) {
    selectedDevices.add(deviceId);
  } else {
    selectedDevices.delete(deviceId);
  }

  const row = checkbox.closest('tr');
  if (row) row.classList.toggle('device-selected-row', checkbox.checked);

  updateDeviceSelectAllCheckbox();
  updateDeviceSelectionUI();
};

function updateDeviceSelectAllCheckbox() {
  const selectAll = document.getElementById('selectAllDevices');
  if (!selectAll) return;

  // المقارنة على **القايمة المفلترة كلها** مش على صفوف الصفحة — بعد ما
  // «تحديد الكل» بقى بيحدّد الكل، مقارنة بالصفحة كانت هتخلّي المربّع يبان
  // متحدّد وإنت شايف 50 من 300.
  const all = Array.isArray(filteredList) ? filteredList : [];
  const selectedInList = all.reduce((n, d) => n + (selectedDevices.has(Number(d.id)) ? 1 : 0), 0);

  selectAll.checked = all.length > 0 && selectedInList === all.length;
  selectAll.indeterminate = selectedInList > 0 && selectedInList < all.length;
}

function updateDeviceSelectionUI() {
  const count = selectedDevices.size;
  const countEl = document.getElementById('deviceSelectionCount');
  const transferBtn = document.getElementById('btnBulkTransferDevices');
  const avgBtn = document.getElementById('btnAveragePrices');
  const printBarcodeBtn = document.getElementById('btnPrintBarcodesDevices');

  // الشريط كله بيظهر/يختفي مع التحديد — الأزرار جوّاه لها شروطها الخاصة
  // تحت (تحويل/حذف محتاجين أكتر من جهاز، والأرشفة محتاجة جهاز مباع).
  const bulkbar = document.getElementById('devBulkbar');
  if (bulkbar) bulkbar.classList.toggle('is-active', count > 0);

  if (countEl) {
    if (count > 0) {
      countEl.textContent = `${count} محدد`;
      countEl.style.display = 'inline-block';
    } else {
      countEl.style.display = 'none';
    }
  }

  // التحويل والحذف الجماعي يظهروا فقط عند تحديد أكثر من جهاز
  if (transferBtn) {
    transferBtn.style.display = count > 1 ? 'flex' : 'none';
  }

  // زر توحيد الأسعار يظهر فقط إذا كان أكثر من جهاز محدد
  if (avgBtn) {
    avgBtn.style.display = count > 1 ? 'flex' : 'none';
  }

  const skuLabelBtn = document.getElementById('btnPrintSkuLabels');
  if (skuLabelBtn) skuLabelBtn.style.display = count > 0 ? 'flex' : 'none';
  if (printBarcodeBtn) {
    printBarcodeBtn.style.display = count > 0 ? 'flex' : 'none';
  }
  const excelBtn = document.getElementById('btnExportExcelDevices');
  if (excelBtn) excelBtn.style.display = count > 0 ? 'flex' : 'none';

  // 📱 إرسال واتساب — بيظهر لو في جهاز **متاح** واحد على الأقل ضمن المحدد.
  //    (رسالة «متوفر لدينا» عن جهاز مباع أو تالف = وعد كاذب للزبون)
  const waBtn = document.getElementById('btnWhatsAppSelectedDevices');
  if (waBtn) {
    const anyAvailable = count > 0 && (currentList || []).some(d => selectedDevices.has(d.id) && d.status === 'in_stock');
    waBtn.style.display = anyAvailable ? 'flex' : 'none';
  }

  const deleteBtn = document.getElementById('btnDeleteSelectedDevices');
  if (deleteBtn) {
    deleteBtn.style.display = count > 1 ? 'flex' : 'none';
  }

  // 🗄️ الأرشفة الجماعية — بتظهر لو في جهاز **مباع** واحد على الأقل ضمن المحدد
  const archiveBtn = document.getElementById('btnArchiveSelectedDevices');
  if (archiveBtn) {
    const anySold = count > 0 && (currentList || []).some(d => selectedDevices.has(d.id) && d.status === 'sold');
    archiveBtn.style.display = anySold ? 'flex' : 'none';
  }
}

function clearDeviceSelection() {
  selectedDevices.clear();
  document.querySelectorAll('.device-row-checkbox').forEach(cb => {
    cb.checked = false;
    const row = cb.closest('tr');
    if (row) row.classList.remove('device-selected-row');
  });
  const selectAll = document.getElementById('selectAllDevices');
  if (selectAll) {
    selectAll.checked = false;
    selectAll.indeterminate = false;
  }
  updateDeviceSelectionUI();
}

// ✅ حذف جماعي للأجهزة المحددة (نفس قواعد الحذف الفردي: المباع/المحجوز ما يتحذفش)
window.deleteSelectedDevices = async function() {
  if (selectedDevices.size === 0) {
    showToast('⚠️ يرجى تحديد جهاز واحد على الأقل', 'warning');
    return;
  }

  const selected = currentList.filter(d => selectedDevices.has(d.id));
  const deletable = selected.filter(d => d.status === 'in_stock' || d.status === 'faulty' || d.status === 'scrapped');
  const blocked = selected.length - deletable.length;

  if (deletable.length === 0) {
    showToast('⚠️ الأجهزة المحددة مباعة/محجوزة ولا يمكن حذفها', 'warning');
    return;
  }

  const confirmDelete = await showConfirm(
    `⚠️ هل أنت متأكد من حذف ${deletable.length} جهاز نهائياً؟\n\n` +
    (blocked > 0 ? `⏭️ سيتم تجاهل ${blocked} جهاز (مباع/محجوز).\n\n` : '') +
    `⛔ هذا الإجراء لا يمكن التراجع عنه!\n` +
    `📝 سيتم الحفاظ على سجلات المبيعات والمشتريات المرتبطة.`,
    '🗑️ حذف نهائي',
    'إلغاء',
    'danger'
  );
  if (!confirmDelete) return;

  let ok = 0, fail = 0;
  try {
    showLoading();
    for (const d of deletable) {
      try {
        const res = await fetch('elos-db://delete-device', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ id: d.id })
        });
        if (!res.ok) throw new Error(await res.text());
        selectedDevices.delete(d.id);
        ok++;
      } catch (e) {
        Logger.error('Bulk delete error for', d.id, e);
        fail++;
      }
    }
    showToast(`✅ تم حذف ${ok} جهاز${fail ? ` (${fail} فشل)` : ''}`, ok ? 'success' : 'error');
    InventoryCache.clear();
    clearDeviceSelection();
    await render();
  } finally {
    hideLoading();
  }
};

// 🗄️ أرشفة جماعية للأجهزة المحددة — نفس قاعدة الأرشفة الفردية (المباع بس)
window.archiveSelectedDevices = async function() {
  if (selectedDevices.size === 0) {
    showToast('⚠️ يرجى تحديد جهاز واحد على الأقل', 'warning');
    return;
  }

  const selected = currentList.filter(d => selectedDevices.has(d.id));
  const archivable = selected.filter(d => d.status === 'sold');
  const skipped = selected.length - archivable.length;

  if (archivable.length === 0) {
    showToast('⚠️ الأرشفة للأجهزة المباعة فقط — مفيش جهاز مباع ضمن المحدد', 'warning');
    return;
  }

  const confirmArchive = await showConfirm(
    `أرشفة ${archivable.length} جهاز مباع؟\n\n` +
    (skipped > 0 ? `⏭️ هيتم تجاهل ${skipped} جهاز (مش مباع).\n\n` : '') +
    `🗄️ هيتشالوا من قوائم المخزون ويروحوا صفحة الأرشيف.\n` +
    `📝 المبيعات وأرقامها مش هتتأثر.`,
    '🗄️ أرشفة',
    'إلغاء',
    'warning'
  );
  if (!confirmArchive) return;

  let ok = 0, fail = 0;
  try {
    showLoading();
    for (const d of archivable) {
      try {
        const res = await fetch('elos-db://archive-device', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ id: d.id })
        });
        if (!res.ok) throw new Error(await res.text());
        selectedDevices.delete(d.id);
        ok++;
      } catch (e) {
        Logger.error('Bulk archive error for', d.id, e);
        fail++;
      }
    }
    showToast(
      `🗄️ تم أرشفة ${ok} جهاز` + (fail ? ` (${fail} فشل)` : '') + (skipped ? ` — تم تجاهل ${skipped} غير مباع` : ''),
      ok ? 'success' : 'error'
    );
    InventoryCache.clear();
    clearDeviceSelection();
    await render();
  } finally {
    hideLoading();
  }
};

// Load available warehouses for transfer
async function loadDeviceWarehouses() {
  try {
    const response = await fetch('elos-db://warehouses');
    const data = await response.json();
    availableDeviceWarehouses = (data.warehouses || data || []).filter(w => w.is_active !== 0);
    const mainWarehouse = availableDeviceWarehouses.find(w => w.type === 'devices' && !w.is_storage_only);
    mainDeviceWarehouseId = mainWarehouse ? mainWarehouse.id : null;
    console.log('[Inventory] Loaded warehouses for transfer:', availableDeviceWarehouses.length);
  } catch (error) {
    console.error('[Inventory] Failed to load warehouses:', error);
    availableDeviceWarehouses = [];
    mainDeviceWarehouseId = null;
  }
}

// Open bulk transfer modal for devices
window.openDeviceBulkTransferModal = function() {
  if (selectedDevices.size === 0) {
    showToast('⚠️ يرجى تحديد جهاز واحد على الأقل', 'warning');
    return;
  }

  const modal = document.getElementById('deviceBulkTransferModal');
  if (!modal) return;

  // Update count
  const countEl = document.getElementById('deviceTransferItemsCount');
  if (countEl) countEl.textContent = selectedDevices.size;

  // Populate target warehouse dropdown - فقط مخازن الأجهزة
  const targetSelect = document.getElementById('deviceTransferTargetWarehouse');
  if (targetSelect) {
    const currentWarehouseId = localStorage.getItem('currentWarehouseId') || '';
    // تصفية: فقط مخازن الأجهزة
    // - المخازن الأساسية: type = 'devices'
    // - المخازن التخزينية: is_storage_only = 1 AND storage_type = 'devices'
    const deviceWarehouses = availableDeviceWarehouses.filter(w => {
      if (String(w.id) === currentWarehouseId) return false;

      // مخزن أساسي للأجهزة
      if (w.type === 'devices') return true;

      // مخزن تخزيني للأجهزة
      if (w.is_storage_only === 1 && w.storage_type === 'devices') return true;

      return false;
    });

    if (deviceWarehouses.length === 0) {
      targetSelect.innerHTML = '<option value="">-- لا توجد مخازن أجهزة متاحة --</option>';
    } else {
      targetSelect.innerHTML = '<option value="">-- اختر المخزن الوجهة --</option>' +
        deviceWarehouses
          .map(w => `<option value="${w.id}">${w.icon || '📱'} ${w.name}</option>`)
          .join('');
    }
  }

  // Render selected devices list
  renderDeviceTransferList();

  // Clear notes
  const notesEl = document.getElementById('deviceTransferNotes');
  if (notesEl) notesEl.value = '';

  // Show modal
  modal.style.display = 'flex';
};

// Close transfer modal
window.closeDeviceBulkTransferModal = function() {
  const modal = document.getElementById('deviceBulkTransferModal');
  if (modal) modal.style.display = 'none';
};

/**
 * طباعة باركود للأجهزة المحددة — جهاز واحد = باركود واحد
 */
// 🏷️ ملصق الصنف للأجهزة المحددة — ملصق واحد لكل موديل (م2)
window.printSelectedSkuLabels = async function () {
  if (selectedDevices.size === 0) { showToast('حدد أجهزة أولاً', 'warning'); return; }
  try {
    const res = await fetch('elos-db://inventory-skus-of?ids=' + [...selectedDevices].join(','));
    const skus = await res.json();
    if (!res.ok) throw new Error(skus.error || 'فشل');
    if (typeof BarcodeGenerator === 'undefined' || !BarcodeGenerator.printSkuLabels) { showToast('نظام الباركود غير متاح', 'error'); return; }
    await BarcodeGenerator.printSkuLabels(skus);
  } catch (e) {
    showToast('فشل تجهيز ملصق الصنف: ' + (e.message || ''), 'error');
  }
};

window.printSelectedDevicesBarcodes = async function() {
  if (selectedDevices.size === 0) {
    showToast('حدد أجهزة أولاً', 'warning');
    return;
  }
  const selectedDevicesList = currentList.filter(d => selectedDevices.has(d.id));
  if (selectedDevicesList.length === 0) {
    showToast('لا توجد أجهزة محددة في القائمة الحالية', 'warning');
    return;
  }
  // جهاز واحد لكل سطر في مودال المعاينة — العدد الافتراضي = ملصق واحد لكل جهاز
  const itemsForBarcode = [];
  let skipped = 0;
  for (const d of selectedDevicesList) {
    const code = String(d.short_code || d.barcode || d.code || '').trim();
    if (!code) {
      skipped++;
      continue;
    }
    itemsForBarcode.push({
      ...d,
      short_code: code,
      barcode: code,
      code: code,
      model: d.model || d.type || 'جهاز',
      name: [d.model || d.type || 'جهاز', d.storage].filter(Boolean).join(' '),
      expected_price: d.expected_price,
      purchase_cost: d.purchase_cost,
      quantity: 1
    });
  }
  if (itemsForBarcode.length === 0) {
    showToast(skipped ? 'الأجهزة المحددة لا تحتوي على باركود' : 'لا يوجد ما يطبع', 'warning');
    return;
  }
  if (typeof BarcodeGenerator === 'undefined' || !BarcodeGenerator.printBarcodeLabels) {
    showToast('نظام الباركود غير متاح', 'error');
    return;
  }
  // ✅ معاينة قبل الطباعة: شكل الملصق (عادي/مقسوم) + إظهار السعر + عدد النسخ لكل جهاز
  const options = typeof BarcodeGenerator.showInvoiceBarcodeModal === 'function'
    ? await BarcodeGenerator.showInvoiceBarcodeModal(itemsForBarcode, 'device', { title: '🏷️ طباعة باركود المحدد' })
    : { labelType: 'single', showPrice: true, copies: 1 };
  if (!options) return; // المستخدم لغى

  const toPrint = [];
  itemsForBarcode.forEach((item, idx) => {
    const n = (options.counts && options.counts[idx] != null) ? options.counts[idx] : 1;
    for (let i = 0; i < n; i++) toPrint.push({ ...item });
  });
  if (toPrint.length === 0) {
    showToast('لا يوجد ما يطبع', 'warning');
    return;
  }
  BarcodeGenerator.printBarcodeLabels(toPrint, {
    type: 'device',
    labelType: options.labelType,
    copies: options.copies,
    showPrice: options.showPrice,
    skipShortCodeGeneration: true
  }).then(() => {
    showToast(`تم إرسال ${toPrint.length * (options.copies || 1)} باركود للطباعة`, 'success');
  }).catch(err => {
    console.error('[PRINT] printSelectedDevicesBarcodes error:', err);
    showToast('فشل في الطباعة', 'error');
  });
};

// 📊 تصدير الأجهزة المحددة لـExcel — نفس أعمدة «Excel» في شاشة المخازن (js/stock-excel.js).
//    التحديد دايماً أرقام أجهزة (المجمّع بالصنف بيحدد أجهزة الصنف نفسها، زي الطباعة)،
//    والترتيب = ترتيب الشاشة (التفصيلي أو المجمّع). جهاز محدد مش في الذاكرة (اتحدد
//    وبعدين فلتر الحالة/البحث اللي بيروح للسيرفر اتغيّر) بنجيبه من نفس المخزن بدل ما
//    نصدّر أقل من العدّاد في صمت.
window.exportSelectedDevicesExcel = async function () {
  const expected = selectedDevices.size;
  if (expected === 0) { showToast('حدد أجهزة أولاً', 'warning'); return; }
  if (!window.ElosStockExcel) { showToast('مكتبة Excel مش متحمّلة', 'error'); return; }
  const btn = document.getElementById('btnExportExcelDevices');
  if (btn) btn.disabled = true;
  try {
    // نفس مخزن fetchInventory: تخزيني بالرقم، والرئيسي بـnull
    const isStorage = localStorage.getItem('isStorageWarehouse') === 'true';
    const wid = localStorage.getItem('currentWarehouseId');
    const shown = invViewMode === 'groups'
      ? buildSkuGroups(filteredList || []).flatMap(g => g.units)
      : (filteredList || []);
    const out = [];
    const seen = new Set();
    const take = (d) => {
      const id = Number(d.id);
      if (selectedDevices.has(id) && !seen.has(id)) { seen.add(id); out.push(d); }
    };
    shown.forEach(take);
    (currentList || []).forEach(take);
    if (out.length < expected) {
      const res = await fetch(`elos-db://inventory?warehouse_id=${isStorage && wid ? encodeURIComponent(wid) : 'null'}&limit=100000`);
      if (!res.ok) throw new Error(await res.text());
      const data = await res.json();
      (Array.isArray(data) ? data : (data.devices || data.inventory || [])).forEach(take);
    }
    const r = window.ElosStockExcel.exportSelection('devices', out, {
      expectedCount: expected,
      warehouseName: isStorage ? (localStorage.getItem('currentWarehouseName') || '') : '',
    });
    showToast(`تم تصدير ${r.count} ${r.unit} لملف Excel`, 'success');
  } catch (err) {
    console.error('[EXCEL] exportSelectedDevicesExcel error:', err);
    showToast('فشل تصدير Excel: ' + (err.message || ''), 'error');
  } finally {
    if (btn) btn.disabled = false;
  }
};

// Render device list in transfer modal
function renderDeviceTransferList() {
  const listEl = document.getElementById('deviceTransferItemsList');
  if (!listEl) return;

  const selectedDevicesList = currentList.filter(d => selectedDevices.has(d.id));

  if (selectedDevicesList.length === 0) {
    listEl.innerHTML = '<div style="padding: 20px; text-align: center; color: var(--muted);">لا توجد أجهزة محددة</div>';
    return;
  }

  listEl.innerHTML = selectedDevicesList.map(device => `
    <div class="device-transfer-item" data-id="${device.id}">
      <div style="display: flex; align-items: center; gap: 12px; flex: 1;">
        <span style="font-size: 20px;">📱</span>
        <div>
          <div style="font-weight: 600; color: var(--ink);">${escapeHtml(device.model || device.type || 'جهاز')}</div>
          <div style="font-size: 11px; color: var(--muted);">
            IMEI: ${device.imei1 || '-'} | ${device.storage || '-'}
          </div>
        </div>
      </div>
      <button class="device-transfer-remove" onclick="removeDeviceFromTransfer(${device.id})" title="إزالة">
        ✕
      </button>
    </div>
  `).join('');
}

// Remove device from transfer list
window.removeDeviceFromTransfer = function(deviceId) {
  selectedDevices.delete(deviceId);

  const checkbox = document.querySelector(`.device-row-checkbox[data-id="${deviceId}"]`);
  if (checkbox) {
    checkbox.checked = false;
    const row = checkbox.closest('tr');
    if (row) row.classList.remove('device-selected-row');
  }

  updateDeviceSelectAllCheckbox();
  updateDeviceSelectionUI();
  renderDeviceTransferList();

  const countEl = document.getElementById('deviceTransferItemsCount');
  if (countEl) countEl.textContent = selectedDevices.size;

  if (selectedDevices.size === 0) {
    closeDeviceBulkTransferModal();
    showToast('تم إزالة جميع الأجهزة', 'info');
  }
};

// Execute bulk transfer for devices
window.executeDeviceBulkTransfer = async function() {
  const targetWarehouseId = document.getElementById('deviceTransferTargetWarehouse')?.value;
  const notes = document.getElementById('deviceTransferNotes')?.value || '';

  if (!targetWarehouseId) {
    showToast('⚠️ يرجى اختيار المخزن الوجهة', 'warning');
    return;
  }

  if (selectedDevices.size === 0) {
    showToast('⚠️ لا توجد أجهزة للتحويل', 'warning');
    return;
  }

  // Build items array
  const items = Array.from(selectedDevices).map(id => ({
    item_type: 'device',
    item_id: id,
    quantity: 1
  }));

  // تحديد المخزن المصدر
  // إذا كنا في مخزن تخزيني، نستخدم ID المحفوظ
  // إذا كنا في المخزن الرئيسي، نجد ID المخزن الرئيسي للأجهزة
  let currentWarehouseId = localStorage.getItem('currentWarehouseId');
  if (!currentWarehouseId) {
    // البحث عن المخزن الرئيسي للأجهزة (type = 'devices' وليس تخزيني)
    const mainDeviceWarehouse = availableDeviceWarehouses.find(w => w.type === 'devices' && !w.is_storage_only);
    if (mainDeviceWarehouse) {
      currentWarehouseId = mainDeviceWarehouse.id;
    } else {
      showToast('❌ لم يتم العثور على المخزن المصدر', 'error');
      return;
    }
  }

  // Disable button
  const btn = document.getElementById('btnExecuteDeviceTransfer');
  const originalText = btn?.innerHTML;
  if (btn) {
    btn.disabled = true;
    btn.innerHTML = '⏳ جاري التحويل...';
  }

  try {
    console.log('[Transfer] Starting device bulk transfer:', {
      from: currentWarehouseId,
      to: targetWarehouseId,
      devices: items.length
    });

    const response = await fetch('elos-db://warehouse-transfers/bulk', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        from_warehouse_id: parseInt(currentWarehouseId),
        to_warehouse_id: parseInt(targetWarehouseId),
        items: items,
        notes: notes
      })
    });

    const result = await response.json();

    if (!response.ok || !result.success) {
      throw new Error(result.error || 'فشل التحويل');
    }

    console.log('[Transfer] ✅ Success:', result);
    showToast(`✅ ${result.message}`, 'success');

    // Close modal and clear selection
    closeDeviceBulkTransferModal();
    clearDeviceSelection();

    // Reload data
    InventoryCache.clear();
    await render();

  } catch (error) {
    console.error('[Transfer] Error:', error);
    showToast(`❌ ${error.message}`, 'error');
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.innerHTML = originalText;
    }
  }
};

// ═════════════════════════════════════
// 📊 AVERAGE PRICES SYSTEM - توحيد الأسعار
// ═════════════════════════════════════

// Open average prices modal
window.openAveragePricesModal = function() {
  if (selectedDevices.size < 2) {
    showToast('⚠️ يرجى تحديد جهازين على الأقل لتوحيد الأسعار', 'warning');
    return;
  }

  const modal = document.getElementById('averagePricesModal');
  if (!modal) return;

  // Get selected devices data
  const selectedDevicesList = currentList.filter(d => selectedDevices.has(d.id) && d.status === 'in_stock');

  if (selectedDevicesList.length < 2) {
    showToast('⚠️ يرجى تحديد جهازين متاحين على الأقل', 'warning');
    return;
  }

  // Update count
  document.getElementById('avgDevicesCount').textContent = selectedDevicesList.length;

  // Render devices list
  const listEl = document.getElementById('avgDevicesList');
  listEl.innerHTML = selectedDevicesList.map(d => `
    <div style="display: flex; align-items: center; gap: 12px; padding: 10px 14px; border-bottom: 1px solid var(--line);">
      <span style="font-size: 18px;">📱</span>
      <div style="flex: 1;">
        <div style="font-weight: 600; color: var(--ink); font-size: 13px;">${escapeHtml(d.model || 'جهاز')}</div>
        <div style="font-size: 11px; color: var(--muted);">${d.storage || '-'} | ${d.imei1 || '-'}</div>
      </div>
      <div style="text-align: left; font-size: 12px;">
        <div style="color: var(--danger);">تكلفة: ${window.fmtMoney(d.purchase_cost, { abbrev: false, currency: false })}</div>
        <div style="color: var(--success);">بيع: ${window.fmtMoney(d.expected_price, { abbrev: false, currency: false })}</div>
      </div>
    </div>
  `).join('');

  // Calculate statistics
  const costs = selectedDevicesList.map(d => Number(d.purchase_cost || 0));
  const prices = selectedDevicesList.map(d => Number(d.expected_price || 0));

  const totalCost = costs.reduce((a, b) => a + b, 0);
  const totalPrice = prices.reduce((a, b) => a + b, 0);
  const avgCost = Math.round(totalCost / costs.length);
  const avgPrice = Math.round(totalPrice / prices.length);
  const minCost = Math.min(...costs);
  const maxCost = Math.max(...costs);
  const minPrice = Math.min(...prices);
  const maxPrice = Math.max(...prices);

  // Update UI
  document.getElementById('avgTotalCost').textContent = window.fmtMoney(totalCost, { abbrev: false });
  document.getElementById('avgMinCost').textContent = window.fmtMoney(minCost, { abbrev: false });
  document.getElementById('avgMaxCost').textContent = window.fmtMoney(maxCost, { abbrev: false });
  document.getElementById('avgAvgCost').textContent = window.fmtMoney(avgCost, { abbrev: false });

  document.getElementById('avgTotalPrice').textContent = window.fmtMoney(totalPrice, { abbrev: false });
  document.getElementById('avgMinPrice').textContent = window.fmtMoney(minPrice, { abbrev: false });
  document.getElementById('avgMaxPrice').textContent = window.fmtMoney(maxPrice, { abbrev: false });
  document.getElementById('avgAvgPrice').textContent = window.fmtMoney(avgPrice, { abbrev: false });

  const expectedProfit = avgPrice - avgCost;
  document.getElementById('avgExpectedProfit').textContent = window.fmtMoney(expectedProfit, { abbrev: false });
  document.getElementById('avgExpectedProfit').style.color = expectedProfit >= 0 ? 'var(--success)' : 'var(--danger)';

  // Store calculated values for later
  modal.dataset.avgCost = avgCost;
  modal.dataset.avgPrice = avgPrice;
  modal.dataset.deviceIds = JSON.stringify(Array.from(selectedDevices));

  // Show modal
  modal.style.display = 'flex';
};

// Close average prices modal
window.closeAveragePricesModal = function() {
  const modal = document.getElementById('averagePricesModal');
  if (modal) modal.style.display = 'none';
};

// Apply average prices
window.applyAveragePrices = async function() {
  const modal = document.getElementById('averagePricesModal');
  const applyCost = document.getElementById('avgApplyCost')?.checked;
  const applyPrice = document.getElementById('avgApplyPrice')?.checked;

  if (!applyCost && !applyPrice) {
    showToast('⚠️ يرجى اختيار خيار واحد على الأقل للتوحيد', 'warning');
    return;
  }

  const avgCost = Number(modal.dataset.avgCost || 0);
  const avgPrice = Number(modal.dataset.avgPrice || 0);
  const deviceIds = JSON.parse(modal.dataset.deviceIds || '[]');

  if (deviceIds.length < 2) {
    showToast('⚠️ لا توجد أجهزة كافية', 'warning');
    return;
  }

  // Confirmation
  const confirmMsg = `هل أنت متأكد من توحيد أسعار ${deviceIds.length} جهاز؟\n\n` +
    (applyCost ? `✓ التكلفة الجديدة: ${window.fmtMoney(avgCost, { abbrev: false })}\n` : '') +
    (applyPrice ? `✓ سعر البيع الجديد: ${window.fmtMoney(avgPrice, { abbrev: false })}` : '');

  // ✅ FIX: confirm() الأصلي في Electron بيجمّد خانات الكتابة بعد إغلاقه
  const okAvg = typeof showConfirm === 'function' ? await showConfirm(confirmMsg, 'توحيد', 'إلغاء', 'warning') : true;
  if (!okAvg) return;

  // Disable button
  const btn = document.getElementById('btnApplyAveragePrices');
  const originalText = btn?.innerHTML;
  if (btn) {
    btn.disabled = true;
    btn.innerHTML = '⏳ جاري التطبيق...';
  }

  try {
    const response = await fetch('elos-db://devices/average-prices', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        device_ids: deviceIds,
        avg_cost: applyCost ? avgCost : null,
        avg_price: applyPrice ? avgPrice : null
      })
    });

    const result = await response.json();

    if (!response.ok || !result.success) {
      throw new Error(result.error || 'فشل تطبيق المتوسط');
    }

    showToast(`✅ تم توحيد أسعار ${result.updated} جهاز بنجاح`, 'success');

    // Close modal and clear selection
    closeAveragePricesModal();
    clearDeviceSelection();

    // Reload data
    InventoryCache.clear();
    await render();

  } catch (error) {
    console.error('[AveragePrices] Error:', error);
    showToast(`❌ ${error.message}`, 'error');
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.innerHTML = originalText;
    }
  }
};

// ═════════════════════════════════════
// ✅ EVENT DELEGATION SYSTEM (منع تسريب الذاكرة)
// ═════════════════════════════════════
let eventDelegationInitialized = false;

function initEventDelegation() {
  if (eventDelegationInitialized) return;
  eventDelegationInitialized = true;

  const tbody = document.getElementById("rows");
  if (!tbody) return;

  // ✅ Event delegation للـ tbody - listener واحد فقط لكل الأحداث
  tbody.addEventListener('click', handleTableClick);
  tbody.addEventListener('dblclick', handleTableDblClick);

  Logger.log('[Inventory] Event delegation initialized');
}

// ═════════════════════════════════════
// قائمة «⋯» في صف الجدول
// ═════════════════════════════════════
// ⚠️ القائمة بتتنقل لـ<body> وقت الفتح، مش بتفضل مكانها في الصف. سببين:
//   1. .table-container عنده overflow:auto فقائمة absolute بتتقص عند حدوده.
//   2. .table-container كمان عنده backdrop-filter (من inventory-enhancements)
//      — وده بيخليه containing block لأي position:fixed جوّه، فالإحداثيات
//      المحسوبة بالنسبة للشاشة كانت بتوديها مكان غلط بره النظر تمامًا
//      (الزرار كان "مش شغال" وهو فاتح بس مش باين).
//   النقل لـbody بيحل الاتنين مرة واحدة.
let openRowMenuHome = null;   // فين كانت القائمة قبل ما تتنقل

function closeAllRowMenus() {
  document.querySelectorAll('.wh-menu.is-open').forEach(m => m.classList.remove('is-open'));
  document.querySelectorAll('body > .wh-menu-list.wh-menu-floating').forEach(l => {
    l.classList.remove('wh-menu-floating');
    l.removeAttribute('style');
    if (openRowMenuHome) openRowMenuHome.appendChild(l);
  });
  openRowMenuHome = null;
}

window.closeAllRowMenus = closeAllRowMenus;

window.toggleRowMenu = function (event, id) {
  event.stopPropagation();
  const wrap = event.currentTarget.closest('.wh-menu');
  if (!wrap) return;
  const wasOpen = wrap.classList.contains('is-open');
  closeAllRowMenus();
  if (wasOpen) return;

  const list = wrap.querySelector('.wh-menu-list');
  if (!list) return;
  const r = event.currentTarget.getBoundingClientRect();
  wrap.classList.add('is-open');

  // النقل لـbody: بيهرب من الـoverflow والـbackdrop-filter مع بعض
  openRowMenuHome = wrap;
  list.classList.add('wh-menu-floating');
  document.body.appendChild(list);

  list.style.position = 'fixed';
  list.style.display = 'block';
  list.style.insetInlineEnd = 'auto';
  list.style.top = '0px';
  list.style.left = '0px';

  const lw = list.offsetWidth, lh = list.offsetHeight;
  // تفتح لتحت لو في مكان، وإلا لفوق
  const top = (window.innerHeight - r.bottom > lh + 12) ? r.bottom + 6 : r.top - lh - 6;
  const left = Math.min(Math.max(8, r.right - lw), window.innerWidth - lw - 8);
  list.style.top = Math.max(8, top) + 'px';
  list.style.left = left + 'px';
};

// القائمة بقت في <body> فمابقتش بتوصل لـtbody delegation — بنمسك
// كليكاتها هنا ونمرّرها لنفس الهاندلر بتاع الجدول.
document.addEventListener('click', (e) => {
  const inFloating = e.target.closest('body > .wh-menu-list.wh-menu-floating');
  if (inFloating) {
    const btn = e.target.closest('button');
    if (btn) { handleTableClick(e); closeAllRowMenus(); }
    return;
  }
  closeAllRowMenus();
});
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeAllRowMenus(); });
// السكرول بيحرّك الصف والقائمة الـfixed بتفضل مكانها معلّقة
window.addEventListener('scroll', closeAllRowMenus, true);
window.addEventListener('resize', closeAllRowMenus);

// ✅ Handler للـ click events
function handleTableClick(e) {
  const btn = e.target.closest('button');
  if (!btn) return;


  const deviceId = Number(btn.dataset.details || btn.dataset.sell || btn.dataset.edit || btn.dataset.archive || btn.dataset.delete || btn.dataset.whatsapp || btn.dataset.scrap);
  if (!deviceId) return;

  if (btn.dataset.details) {
    showDeviceDetails(deviceId);
  } else if (btn.dataset.whatsapp) {
    handleWhatsAppClick(deviceId);
  } else if (btn.dataset.sell) {
    handleSellClick(deviceId);
  } else if (btn.dataset.edit) {
    handleEditClick(deviceId);
  } else if (btn.dataset.archive) {
    handleArchiveClick(deviceId);
  } else if (btn.dataset.delete) {
    handleDeleteClick(deviceId);
  } else if (btn.dataset.scrap) {
    handleScrapClick(deviceId);
  }
}

// 🗑️ تعليم الجهاز تالف/هالك → إخراجه من المخزون كخسارة
function handleScrapClick(deviceId) {
  const device = currentList.find(d => d.id === deviceId);
  if (!device) return;
  if (typeof window.openDamageModal !== 'function') {
    showToast('دالة التلف غير متاحة — أعد تحميل الصفحة', 'error');
    return;
  }
  window.openDamageModal({
    itemType: 'device',
    itemId: deviceId,
    itemName: [device.type, device.model, device.storage].filter(Boolean).join(' ') || `جهاز #${deviceId}`,
    unitCost: device.purchase_cost,
    onDone: async () => { try { InventoryCache.clear(); } catch (e) {} await render(); }
  });
}

// ✅ Handler للـ double-click events
function handleTableDblClick(e) {
  if (e.target.closest('button')) return;

  const row = e.target.closest('tr');
  if (!row) return;

  const detailsBtn = row.querySelector('button[data-details]');
  if (detailsBtn) {
    const deviceId = Number(detailsBtn.dataset.details);
    showDeviceDetails(deviceId);
  }
}

// ✅ Handler للـ sell button
function handleSellClick(deviceId) {
  const device = currentList.find(d => d.id === deviceId);
  if (!device) return;

  showSellOptionsModal(device, deviceId);
}

// ✅ عرض modal خيارات البيع
// ═════════════════════════════════════
// 📱 إرسال تفاصيل جهاز على واتساب لزبون
// ═════════════════════════════════════
function handleWhatsAppClick(deviceId) {
  const device = currentList.find(d => d.id === deviceId);
  if (!device) return;
  showDeviceWhatsAppModal(device);
}

function invShopInfo() {
  let s = {};
  try { s = JSON.parse(localStorage.getItem('appSettings') || '{}'); } catch (e) {}
  return { name: s.companyName || ElosBrand.fallback(), phone: s.companyPhone || '' };
}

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
// تطبيع رقم الموبايل لصيغة wa.me (E.164 بدون +) — كود الدولة موحّد في window.waFormatPhone
function invFormatPhoneWa(raw) {
  return window.waFormatPhone(raw);
}

// ═════════════════════════════════════
// 📱 نص عرض الأجهزة — جهاز واحد أو دفعة
// ─────────────────────────────────────
// الدفعة بتطلع بصيغتين: تفصيلية (سطر لكل خاصية) ومختصرة (سطرين لكل
// جهاز). المختصرة مش رفاهية: عشر أجهزة بالتفصيل بيطلعوا رسالة طولها
// آلاف الحروف، وده بيتبعت في URL في مسار wa.me.
// ═════════════════════════════════════
function invDeviceBits(device) {
  const bits = [];
  if (device.storage) bits.push(`💾 ${device.storage}`);
  if (device.color) bits.push(`🎨 ${device.color}`);
  if (device.condition) bits.push(`✨ ${getConditionLabel(device.condition)}`);
  if (device.battery_health) bits.push(`🔋 ${device.battery_health}%`);
  if (Number(device.battery_cycles) > 0) bits.push(`🔁 ${Number(device.battery_cycles)} دورة`);
  if (device.has_box) bits.push('📦 بالعلبة');
  return bits;
}

function invDevicesCountLabel(n) {
  if (n === 1) return 'جهاز';
  if (n === 2) return 'جهازين';
  return n <= 10 ? `${n} أجهزة` : `${n} جهاز`;
}

function buildDeviceWhatsAppText(devices, compact) {
  const list = Array.isArray(devices) ? devices : [devices];
  const shop = invShopInfo();
  const money = (v) => window.fmtMoney(v, { abbrev: false });
  const SEP = '━━━━━━━━━━━━━━';

  // جهاز واحد → نفس الصيغة القديمة بالحرف
  if (list.length === 1) {
    const device = list[0];
    let msg = `📱 *${shop.name}*\nمتوفر لدينا:\n`;
    msg += `*${device.model || device.type || 'جهاز'}*\n${SEP}\n`;
    if (device.storage) msg += `💾 التخزين: ${device.storage}\n`;
    if (device.color) msg += `🎨 اللون: ${device.color}\n`;
    if (device.condition) msg += `✨ الحالة: ${getConditionLabel(device.condition)}\n`;
    if (device.battery_health) msg += `🔋 البطارية: ${device.battery_health}%\n`;
    if (Number(device.battery_cycles) > 0) msg += `🔁 دورات الشحن: ${Number(device.battery_cycles)}\n`;
    if (device.has_box) msg += `📦 بالعلبة والملحقات\n`;
    msg += `${SEP}\n💰 السعر: *${money(device.expected_price)}*`;
    if (shop.phone) msg += `\n\n📞 للتواصل والحجز: ${shop.phone}`;
    return msg;
  }

  let msg = `📱 *${shop.name}*\nمتوفر لدينا ${invDevicesCountLabel(list.length)}:\n${SEP}\n`;
  list.forEach((d, i) => {
    const title = d.model || d.type || 'جهاز';
    const bits = invDeviceBits(d);
    if (compact) {
      msg += `*${i + 1}) ${title}*\n`;
      if (bits.length) msg += `${bits.join(' · ')}\n`;
      msg += `💰 ${money(d.expected_price)}\n\n`;
    } else {
      msg += `*${i + 1}) ${title}*\n`;
      bits.forEach(b => { msg += `${b}\n`; });
      msg += `💰 السعر: *${money(d.expected_price)}*\n${SEP}\n`;
    }
  });
  if (compact) msg += `${SEP}\n`;
  if (shop.phone) msg += `\n📞 للتواصل والحجز: ${shop.phone}`;
  return msg;
}

// ═════════════════════════════════════
// 📱 مودال الإرسال — بيخدم الجهاز الواحد والدفعة
// ═════════════════════════════════════
function showDeviceWhatsAppModal(devices) {
  const list = Array.isArray(devices) ? devices : [devices];
  if (!list.length) return;

  const existing = document.getElementById('waShareModalContainer');
  if (existing) existing.remove();

  const many = list.length > 1;
  // أكتر من ٤ أجهزة بالتفصيل = رسالة مرهقة للقراءة وطويلة على الرابط
  let compact = list.length > 4;

  const money = (v) => window.fmtMoney(v, { abbrev: false });
  const total = list.reduce((s, d) => s + (Number(d.expected_price) || 0), 0);
  const names = list.slice(0, 3).map(d => escapeHtml(d.model || d.type || 'جهاز')).join('، ')
    + (list.length > 3 ? ` و${list.length - 3} غيرهم` : '');

  const summary = many
    ? `<div style="font-weight:700;">المحدد: ${escapeHtml(invDevicesCountLabel(list.length))}</div>
       <div style="color:var(--text-secondary);font-size:13px;margin-top:3px;">${names}</div>
       <div style="color:var(--text-secondary);font-size:13px;margin-top:3px;">إجمالي الأسعار: ${money(total)}</div>`
    : `<div style="font-weight:700;">${escapeHtml(list[0].model || list[0].type || 'الجهاز')}</div>
       <div style="color:var(--text-secondary);font-size:13px;">السعر: ${money(list[0].expected_price)}</div>`;

  const html = `
    <div style="position:fixed;inset:0;background:rgba(0,0,0,0.7);backdrop-filter:blur(4px);z-index:9999;display:flex;align-items:center;justify-content:center;padding:20px;animation:fadeIn 0.2s ease;" id="waShareModal">
      <div style="background:var(--bg-secondary);border:1px solid var(--border);border-radius:16px;padding:24px;max-width:480px;width:100%;max-height:92vh;overflow-y:auto;box-shadow:0 20px 60px rgba(0,0,0,0.5);animation:slideUp 0.3s ease;">
        <h3 style="font-size:19px;font-weight:800;margin:0 0 16px;color:#25D366;display:flex;align-items:center;gap:10px;"><span>📱</span><span>إرسال على واتساب</span></h3>
        <div style="background:var(--bg-tertiary);border-radius:10px;padding:12px 14px;margin-bottom:14px;">${summary}</div>

        <div style="margin-bottom:12px;position:relative;">
          <label style="display:block;font-size:13px;color:var(--text-secondary);margin-bottom:5px;font-weight:600;">العميل (اختياري — اكتب حرفين للبحث)</label>
          <input type="text" id="waShareClient" autocomplete="off" placeholder="اسم العميل" style="width:100%;padding:11px 12px;background:var(--bg-tertiary);border:1px solid var(--border);border-radius:9px;color:var(--text-primary);font-size:14px;font-family:inherit;">
          <div id="waShareSuggest" style="display:none;position:absolute;top:100%;inset-inline:0;z-index:5;background:var(--bg-secondary);border:1px solid var(--border);border-radius:9px;margin-top:4px;max-height:210px;overflow-y:auto;box-shadow:0 10px 30px rgba(0,0,0,0.45);"></div>
        </div>

        <div style="margin-bottom:12px;">
          <label style="display:block;font-size:13px;color:var(--text-secondary);margin-bottom:5px;font-weight:600;">رقم الزبون (اختياري)</label>
          <input type="text" id="waSharePhone" placeholder="01xxxxxxxxx — سيبه فاضي وتختار العميل من واتساب" style="width:100%;padding:11px 12px;background:var(--bg-tertiary);border:1px solid var(--border);border-radius:9px;color:var(--text-primary);font-size:14px;font-family:inherit;">
        </div>

        ${many ? `
        <label style="display:flex;align-items:center;gap:8px;margin-bottom:12px;font-size:13px;color:var(--text-secondary);cursor:pointer;font-weight:600;">
          <input type="checkbox" id="waShareCompact" ${compact ? 'checked' : ''} style="width:17px;height:17px;accent-color:#25D366;cursor:pointer;">
          <span>صيغة مختصرة (أنسب لعدد كبير)</span>
        </label>` : ''}

        <div style="margin-bottom:16px;">
          <label style="display:flex;justify-content:space-between;align-items:center;font-size:13px;color:var(--text-secondary);margin-bottom:5px;font-weight:600;">
            <span>نص الرسالة (تقدر تعدّلها)</span>
            <span id="waShareLen" style="font-weight:700;"></span>
          </label>
          <textarea id="waShareMsg" rows="${many ? 12 : 9}" style="width:100%;padding:11px 12px;background:var(--bg-tertiary);border:1px solid var(--border);border-radius:9px;color:var(--text-primary);font-size:13px;font-family:inherit;line-height:1.7;resize:vertical;"></textarea>
        </div>

        <div style="display:flex;gap:10px;">
          <button id="waShareCancel" style="flex:1;background:transparent;color:var(--text-secondary);border:1px solid var(--border);border-radius:9px;padding:12px;font-size:14px;font-weight:700;cursor:pointer;">إلغاء</button>
          <button id="waShareSend" style="flex:2;background:#25D366;color:#fff;border:none;border-radius:9px;padding:12px;font-size:14px;font-weight:800;cursor:pointer;display:flex;align-items:center;justify-content:center;gap:8px;"><span>📱</span> فتح واتساب</button>
        </div>
      </div>
    </div>`;

  const wrap = document.createElement('div');
  wrap.id = 'waShareModalContainer';
  wrap.innerHTML = html;
  document.body.appendChild(wrap);

  const msgEl = document.getElementById('waShareMsg');
  const lenEl = document.getElementById('waShareLen');
  const clientEl = document.getElementById('waShareClient');
  const phoneEl = document.getElementById('waSharePhone');
  const suggestEl = document.getElementById('waShareSuggest');

  // الرابط في مسار wa.me بيتشال في URL — الرسالة الطويلة ممكن تتقص
  const refreshLen = () => {
    const n = (msgEl.value || '').length;
    lenEl.textContent = n > 3500 ? `${n} حرف — طويلة` : `${n} حرف`;
    lenEl.style.color = n > 3500 ? 'var(--warning, #f59e0b)' : 'var(--text-secondary)';
  };
  const rebuild = () => { msgEl.value = buildDeviceWhatsAppText(list, compact); refreshLen(); };
  rebuild();
  msgEl.addEventListener('input', refreshLen);

  const compactEl = document.getElementById('waShareCompact');
  if (compactEl) compactEl.onchange = () => { compact = compactEl.checked; rebuild(); };

  // 🔍 بحث العملاء — نفس راوت صفحة الصيانة (بحث على السيرفر، مش أول 500)
  let searchTimer = null;
  const hideSuggest = () => { suggestEl.style.display = 'none'; suggestEl.innerHTML = ''; };
  clientEl.addEventListener('input', () => {
    clearTimeout(searchTimer);
    const q = clientEl.value.trim();
    if (q.length < 2) { hideSuggest(); return; }
    searchTimer = setTimeout(async () => {
      try {
        const res = await fetch(`elos-db://clients?q=${encodeURIComponent(q)}`);
        const data = res.ok ? await res.json() : [];
        const arr = (Array.isArray(data) ? data : (data.data || [])).slice(0, 8);
        if (!arr.length) { hideSuggest(); return; }
        suggestEl.innerHTML = arr.map(c => `
          <div class="wa-sug" data-phone="${escapeHtml(c.phone || '')}" data-name="${escapeHtml(c.name || '')}"
               style="padding:10px 12px;cursor:pointer;border-bottom:1px solid var(--border);">
            <div style="font-weight:700;font-size:13.5px;">${escapeHtml(c.name || '')}</div>
            <div style="color:var(--text-secondary);font-size:12px;">${escapeHtml(c.phone || 'بدون رقم')}</div>
          </div>`).join('');
        suggestEl.style.display = 'block';
        suggestEl.querySelectorAll('.wa-sug').forEach(el => {
          el.onmouseenter = () => { el.style.background = 'var(--bg-tertiary)'; };
          el.onmouseleave = () => { el.style.background = 'transparent'; };
          el.onclick = () => {
            clientEl.value = el.dataset.name || '';
            phoneEl.value = el.dataset.phone || '';
            hideSuggest();
            if (!el.dataset.phone) showToast('العميل ده مالوش رقم مسجّل — اكتب الرقم يدوي', 'warning');
          };
        });
      } catch (e) { hideSuggest(); }
    }, 250);
  });
  clientEl.addEventListener('blur', () => setTimeout(hideSuggest, 180));

  const close = () => wrap.remove();
  document.getElementById('waShareModal').onclick = (e) => { if (e.target.id === 'waShareModal') close(); };
  document.getElementById('waShareCancel').onclick = close;
  document.getElementById('waShareSend').onclick = () => {
    const phone = phoneEl.value || '';
    let msg = msgEl.value || '';
    try { var _curMsg = (JSON.parse(localStorage.getItem('appSettings') || '{}').currency || '').trim(); if (_curMsg && _curMsg !== 'ج.م') msg = msg.replace(/ج\.م/g, _curMsg); } catch (e) {}
    // إرسال موحّد: خدمة Baileys أو wa.me (الرقم ممكن يكون فاضي → wa.me يفتح لاختيار جهة)
    window.elosSendWhatsApp({ phone: phone, text: msg, customerName: clientEl.value.trim() || null });
    close();
  };
}

// 📱 إرسال تفاصيل كل الأجهزة المحددة دفعة واحدة
window.whatsappSelectedDevices = function () {
  if (selectedDevices.size === 0) {
    showToast('⚠️ يرجى تحديد جهاز واحد على الأقل', 'warning');
    return;
  }
  const selected = (currentList || []).filter(d => selectedDevices.has(d.id));
  const available = selected.filter(d => d.status === 'in_stock');
  const skipped = selected.length - available.length;

  if (!available.length) {
    showToast('مفيش جهاز متاح في المحدد — المباع/المحجوز/التالف مايتعرضش للزبون', 'warning', 5000);
    return;
  }
  if (skipped > 0) {
    showToast(`${skipped} جهاز مش متاح اتشالوا من الرسالة (مباع/محجوز/تالف)`, 'info', 4500);
  }
  showDeviceWhatsAppModal(available);
};

function showSellOptionsModal(device, deviceId) {
  // إزالة أي modal سابق
  const existingModal = document.getElementById('sellOptionsModalContainer');
  if (existingModal) existingModal.remove();

  const quickSellHTML = `
    <div style="
      position: fixed;
      top: 0;
      left: 0;
      right: 0;
      bottom: 0;
      background: rgba(0,0,0,0.7);
      backdrop-filter: blur(4px);
      z-index: 9999;
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 20px;
      animation: fadeIn 0.2s ease;
    " id="sellOptionsModal">
      <div style="
        background: var(--bg-secondary);
        border: 1px solid var(--border);
        border-radius: 16px;
        padding: 28px;
        max-width: 450px;
        width: 100%;
        box-shadow: 0 20px 60px rgba(0,0,0,0.5);
        animation: slideUp 0.3s ease;
      ">
        <h3 style="
          font-size: 20px;
          font-weight: 800;
          margin-bottom: 20px;
          color: var(--accent);
          display: flex;
          align-items: center;
          gap: 10px;
        ">
          <span>💰</span>
          <span>خيارات البيع</span>
        </h3>

        <div style="
          background: var(--bg-tertiary);
          border-radius: 10px;
          padding: 16px;
          margin-bottom: 20px;
        ">
          <div style="font-weight: 700; margin-bottom: 4px;">${escapeHtml(device.model || 'الجهاز')}</div>
          <div style="color: var(--text-secondary); font-size: 13px;">السعر المتوقع: ${window.fmtMoney(device.expected_price, { abbrev: false })}</div>
        </div>

        <div style="display: grid; gap: 12px; margin-bottom: 20px;">
          <button id="addToCartBtn" style="
            background: linear-gradient(135deg, rgba(59,130,246,0.1) 0%, rgba(59,130,246,0.05) 100%);
            color: var(--accent);
            border: 1px solid rgba(59,130,246,0.3);
            border-radius: 10px;
            padding: 14px;
            font-size: 14px;
            font-weight: 700;
            cursor: pointer;
          ">
            <span>🛒</span>
            <span>إضافة لعربة التسوق (POS)</span>
          </button>
        </div>

        <button id="cancelSellBtn" style="
          background: transparent;
          color: var(--text-secondary);
          border: 1px solid var(--border);
          border-radius: 8px;
          padding: 10px;
          font-size: 13px;
          font-weight: 600;
          cursor: pointer;
          width: 100%;
        ">
          إلغاء
        </button>
      </div>
    </div>
  `;

  const modalDiv = document.createElement('div');
  modalDiv.id = 'sellOptionsModalContainer';
  modalDiv.innerHTML = quickSellHTML;
  document.body.appendChild(modalDiv);

  // ✅ استخدام onclick بدلاً من addEventListener لتجنب التراكم
  const closeModal = () => modalDiv.remove();

  document.getElementById('addToCartBtn').onclick = () => {
    const brandIcons = {
      'Apple': '🍎', 'Samsung': '📱', 'Oppo': '📲', 'Realme': '⚡',
      'Vivo': '🌟', 'Xiaomi': '🎯', 'Nokia': '📞', 'Huawei': '🔷'
    };

    // ✅ استخدام type مباشرة كاسم الشركة
    let brand = device.type || 'أخرى';
    const brands = Object.keys(brandIcons);
    // لو الـ type مش موجود في brandIcons، ندور في الموديل
    if (!brandIcons[brand]) {
      for (const b of brands) {
        if (device.model && device.model.toLowerCase().includes(b.toLowerCase())) {
          brand = b;
          break;
        }
      }
    }

    const cartItem = {
      id: device.id,
      label: `${device.model || 'جهاز'} ${device.storage || ''}`.trim(),
      model: device.model,
      storage: device.storage,
      color: device.color,
      condition: device.condition,
      imei1: device.imei1,
      imei2: device.imei2,
      brand: brand,
      brandIcon: brandIcons[brand] || '📱',
      ask: Number(device.expected_price || 0),
      price: Number(device.expected_price || 0),
      cost: Number(device.purchase_cost || 0),
      discount: 0,
      discountReason: '',
      notes: '',
      accessories: []
    };

    let posCart = [];
    try {
      const saved = localStorage.getItem('elos-pos-cart');
      if (saved) posCart = JSON.parse(saved);
    } catch (e) {}

    if (posCart.some(c => c.id === device.id)) {
      showToast('⚠️ الجهاز موجود بالفعل في عربة التسوق', 'warning');
      closeModal();
      return;
    }

    posCart.push(cartItem);
    localStorage.setItem('elos-pos-cart', JSON.stringify(posCart));
    showToast('✅ تمت إضافة الجهاز لعربة التسوق', 'success');
    closeModal();

    // ✅ استخدام showConfirm بدلاً من confirm لتجنب تجمد الـ inputs
    setTimeout(async () => {
      const goToPOS = await showConfirm('تم إضافة الجهاز للعربة.\n\nهل تريد الانتقال لصفحة نقطة البيع الآن؟', 'انتقال', 'بقاء هنا', 'info');
      if (goToPOS) {
        // 🧭 نقطة البيع بتتفتح جوّه **نفس الإطار** عن قصد — هي بتقرا سلة
        //    التسليم عند التحميل، والراوتر بيعرض إطارها المحفوظ من غير
        //    تحميل فالجهاز مايوصلش السلة. بنزامن الشل بس (التحديد +
        //    العنوان + حالة الراوتر) عشان القايمة ماتفضلش على «المخزون».
        if (typeof window.elosSyncShellRoute === 'function') window.elosSyncShellRoute('pos');
        window.location.href = './pos.html';
      }
    }, 500);
  };

  document.getElementById('cancelSellBtn').onclick = closeModal;

  document.getElementById('sellOptionsModal').onclick = (e) => {
    if (e.target.id === 'sellOptionsModal') closeModal();
  };

  // ESC handler - يُزال تلقائياً عند إغلاق الـ modal
  const escHandler = (e) => {
    if (e.key === 'Escape') {
      closeModal();
      document.removeEventListener('keydown', escHandler);
    }
  };
  document.addEventListener('keydown', escHandler);
}

// ✅ Handler للـ edit button
function handleEditClick(deviceId) {
  const device = currentList.find(d => d.id === deviceId);
  if (!device) return;

  document.getElementById("editDeviceId").value = device.id;

  // ✅ التأكد من وجود الـ type في الـ select options
  const editTypeSelect = document.getElementById("editType");
  const deviceType = device.type || "";

  if (deviceType) {
    // تحقق إذا كان الـ type موجود في الـ options
    const optionExists = Array.from(editTypeSelect.options).some(opt => opt.value === deviceType);

    if (!optionExists) {
      // أضف option جديدة للـ type المخصص
      const newOption = document.createElement("option");
      newOption.value = deviceType;
      newOption.textContent = deviceType;
      editTypeSelect.appendChild(newOption);
    }
  }

  editTypeSelect.value = deviceType;

  // Helper function to safely set element value
  const setElementValue = (id, value) => {
    const el = document.getElementById(id);
    if (el) el.value = value;
  };

  setElementValue("editModel", device.model || "");
  // 💾 السعة select — القيمة القديمة اللي مش في القائمة بتتضاف كخيار مؤقت
  setStorageSelectValue("editStorage", device.storage || "");
  setElementValue("editRam", device.ram || "");
  setElementValue("editColor", device.color || "");
  setElementValue("editCondition", device.condition || "used");
  setElementValue("editBattery", device.battery_health || "");
  setElementValue("editCycles", device.battery_cycles ?? "");
  setElementValue("editBox", device.has_box ? "with_box" : "without_box");
  setElementValue("editImei1", device.imei1 || "");
  setElementValue("editImei2", device.imei2 || "");
  // 🧵 خانات الماكينة (مابتعملش حاجة في الموبايل)
  if (window.ELOS_INDUSTRY) ELOS_INDUSTRY.writeMachineFields('edit', device);
  // 📊 الباركود: يبدأ على «الحالي» للقراءة فقط (زي مخزن الإكسسوارات)
  const keepRadio = document.querySelector('input[name="editBarcodeType"][value="keep"]');
  if (keepRadio) keepRadio.checked = true;
  setElementValue("editBarcode", device.short_code || "");
  if (typeof window.toggleEditBarcodeField === 'function') window.toggleEditBarcodeField(device.short_code || "");
  // 🏷️ جهاز جديد في المودال → انسى اقتراح الجهاز اللي قبله
  if (window.ElosAutoPrice) window.ElosAutoPrice.clear(document.getElementById("editPrice"));
  setElementValue("editCost", device.purchase_cost || "");
  setElementValue("editNtraTax", device.ntra_tax || "");
  setElementValue("editPrice", device.expected_price || "");
  setElementValue("editWholesale", device.wholesale_price || "");
  setElementValue("editNotes", device.notes || "");
  setElementValue("editLocation", device.location || "");
  window.ElosItemLocation?.fill('editLocationList', 'devices');
  // 🏷️ المصدر: النوع في القايمة والاسم في الخانة. الأجهزة القديمة اللي
  //    الاسم فيها متخزّن في source نفسه (قبل Migration 130) بيتعرض اسمها
  //    في خانة الاسم والنوع «إضافة يدوية».
  (function () {
    var known = window.DEVICE_SOURCE_CODES || [];
    var raw = String(device.source || '').trim();
    var isCode = raw && known.indexOf(raw.toLowerCase()) !== -1;
    setElementValue("editSourceType", isCode ? raw.toLowerCase() : (raw ? 'manual' : ''));
    setElementValue("editSource", device.source_name || (isCode ? '' : raw));
  })();

  // Apple: Show battery, Hide RAM | Others: Show RAM, Hide battery
  const batteryField = document.getElementById("editBatteryField");
  const ramField = document.getElementById("editRamField");
  if (device.type === "Apple") {
    if (batteryField) batteryField.style.display = "block";
    if (ramField) ramField.style.display = "none";
  } else {
    if (batteryField) batteryField.style.display = "none";
    if (ramField) ramField.style.display = "block";
  }
  invSyncCyclesField("editType", "editCondition", "editCyclesField", "editCycles");

  document.getElementById("editModal").style.display = "flex";
}

// ✅ Handler للـ archive button
async function handleArchiveClick(deviceId) {
  const device = currentList.find(d => d.id === deviceId);
  if (!device) return;

  if (device.status !== 'sold') {
    showToast('⚠️ لا يمكن أرشفة إلا الأجهزة المباعة فقط!', 'warning');
    return;
  }

  // ✅ استخدام showConfirm بدلاً من confirm لتجنب تجمد الـ inputs
  const confirmArchive = await showConfirm(`هل أنت متأكد من أرشفة الجهاز "${device.model}"?\n\nسيتم نقله للأرشيف.`, 'أرشفة', 'إلغاء', 'warning');
  if (!confirmArchive) {
    return;
  }

  try {
    showLoading();
    const res = await fetch(`elos-db://archive-device`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id: deviceId })
    });

    if (!res.ok) throw new Error('Failed to archive');

    showToast('✅ تم نقل الجهاز للأرشيف', 'success');
    InventoryCache.clear();
    await render();
  } catch (error) {
    Logger.error('Archive error:', error);
    showToast('حدث خطأ أثناء الأرشفة', 'error');
  } finally {
    hideLoading();
  }
}

// ✅ Handler للـ delete button - حذف الجهاز نهائياً
async function handleDeleteClick(deviceId) {
  const device = currentList.find(d => d.id === deviceId);
  if (!device) return;

  // التحقق من إمكانية الحذف
  if (device.status === 'sold') {
    showToast('⚠️ لا يمكن حذف جهاز مباع! استخدم الأرشفة بدلاً من ذلك.', 'warning');
    return;
  }

  if (device.status === 'reserved') {
    showToast('⚠️ لا يمكن حذف جهاز محجوز!', 'warning');
    return;
  }

  // تأكيد الحذف
  const confirmDelete = await showConfirm(
    `⚠️ هل أنت متأكد من حذف الجهاز نهائياً؟\n\n` +
    `📱 ${device.model}\n` +
    `🔢 IMEI: ${device.imei1 || '—'}\n\n` +
    `⛔ هذا الإجراء لا يمكن التراجع عنه!\n` +
    `📝 سيتم الحفاظ على سجلات المبيعات والمشتريات المرتبطة.`,
    '🗑️ حذف نهائي',
    'إلغاء',
    'danger'
  );

  if (!confirmDelete) {
    return;
  }

  try {
    showLoading();
    const res = await fetch(`elos-db://delete-device`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id: deviceId })
    });

    if (!res.ok) {
      const errorText = await res.text();
      throw new Error(errorText || 'Failed to delete');
    }

    // 🗄️ جهاز عليه حركة بيع/مرتجع → السيرفر بيأرشفه بدل الحذف (السجلات المالية بتفضل سليمة)
    const out = await res.json().catch(() => ({}));
    if (out.archived) {
      showToast('🗄️ الجهاز عليه حركة بيع/مرتجع مسجلة — اتأرشف بدل الحذف النهائي (اختفى من المخزون وتاريخه محفوظ في الأرشيف)', 'info', 5000);
    } else {
      showToast('✅ تم حذف الجهاز نهائياً', 'success');
    }
    InventoryCache.clear();
    await render();
  } catch (error) {
    Logger.error('Delete error:', error);
    showToast('حدث خطأ أثناء الحذف: ' + error.message, 'error');
  } finally {
    hideLoading();
  }
}

// ═════════════════════════════════════
// 📄 PAGINATION STATE
// ═════════════════════════════════════
let currentPage = 1;
let rowsPerPage = 50;
let viewingAll = false;
let totalDevices = 0;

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

// Track active toasts to prevent duplicates
let activeToasts = new Map();
const MAX_TOASTS = 3;

function showToast(message, type = 'info', duration = 3000) {
  createToastContainer();
  
  // Prevent duplicate toasts with same message
  if (activeToasts.has(message)) {
    return;
  }
  
  const container = document.getElementById('toast-container');
  
  // Limit max toasts - remove oldest if exceeded
  if (container.children.length >= MAX_TOASTS) {
    const oldest = container.firstChild;
    if (oldest) {
      oldest.remove();
      // Clean up from activeToasts
      for (let [key, value] of activeToasts) {
        if (value === oldest) {
          activeToasts.delete(key);
          break;
        }
      }
    }
  }
  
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
      animation: toastSlideIn 0.5s cubic-bezier(0.34, 1.56, 0.64, 1);
      font-family: system-ui, 'Cairo', sans-serif;
      font-size: 14px;
      font-weight: 500;
      backdrop-filter: blur(10px);
    ">
      <span style="font-size: 20px; animation: iconBounce 0.6s cubic-bezier(0.34, 1.56, 0.64, 1);">${icons[type]}</span>
      <span style="flex: 1;">${escapeHtml(message)}</span>
    </div>
  `;
  
  // Add animation keyframes if not exists
  if (!document.getElementById('toast-animations')) {
    const style = document.createElement('style');
    style.id = 'toast-animations';
    style.textContent = `
      @keyframes toastSlideIn {
        from { 
          opacity: 0; 
          transform: translateX(100px) scale(0.8);
        }
        to { 
          opacity: 1; 
          transform: translateX(0) scale(1);
        }
      }
      @keyframes toastSlideOut {
        from { 
          opacity: 1; 
          transform: translateX(0) scale(1);
        }
        to { 
          opacity: 0; 
          transform: translateX(100px) scale(0.8);
        }
      }
      @keyframes iconBounce {
        0%, 100% {
          transform: scale(1);
        }
        50% {
          transform: scale(1.3) rotate(10deg);
        }
      }
    `;
    document.head.appendChild(style);
  }
  
  container.appendChild(toast);
  activeToasts.set(message, toast);
  
  // Auto remove with smooth animation
  setTimeout(() => {
    const toastContent = toast.querySelector('div');
    if (toastContent) {
      toastContent.style.animation = 'toastSlideOut 0.4s cubic-bezier(0.4, 0, 0.2, 1)';
      toastContent.style.animationFillMode = 'forwards';
    }
    setTimeout(() => {
      if (toast.parentNode) {
        toast.remove();
      }
      activeToasts.delete(message);
    }, 400);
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
  
  // Add spin animation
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
  const spinner = document.getElementById('loading-spinner');
  spinner.style.display = 'block';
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
async function fetchInventory(useCache = true) {
  // Check cache first
  if (useCache) {
    const cached = InventoryCache.get('data');
    if (cached) {
      setTimeout(() => {
        showToast('📦 تم التحميل من الذاكرة المؤقتة', 'info', 1500);
      }, 8000);
      return cached;
    }
  }
  
  const params = new URLSearchParams();
  const imei = qImei.value.trim();
  const condition = fCondition.value;
  const status = fStatus.value;

  if (imei) params.set("imei", imei);
  if (condition) params.set("condition", condition);
  if (status) params.set("status", status);

  // إضافة warehouse_id للفلترة على مستوى الـ API
  const warehouseId = localStorage.getItem('currentWarehouseId');
  const isStorageWarehouse = localStorage.getItem('isStorageWarehouse') === 'true';
  console.log('[Inventory] fetchInventory - warehouseId:', warehouseId, 'isStorageWarehouse:', isStorageWarehouse);
  if (warehouseId && isStorageWarehouse) {
    // في مخزن تخزيني: اعرض فقط الأجهزة في هذا المخزن
    params.set("warehouse_id", warehouseId);
  } else {
    // في المخزن الرئيسي: اعرض فقط الأجهزة في المخزن الرئيسي فقط (warehouse_id IS NULL)
    params.set("warehouse_id", "null");
  }

  params.set('limit', '100000'); // ⚠️ limit صريح: الراوت من غيره بيقصّ عند 500 بصمت (م0 — docs/device-qty-plan.md)
  console.log('[Inventory] Fetching inventory with params:', params.toString());
  const res = await fetch("elos-db://inventory?" + params.toString());
  if (!res.ok) throw new Error(await res.text());

  const data = await res.json();

  // Cache the result
  InventoryCache.set('data', data);

  return data;
}

async function fetchInventoryStats(useCache = true) {
  // Check cache first
  if (useCache) {
    const cached = InventoryCache.get('stats');
    if (cached) {
      return cached;
    }
  }

  const params = new URLSearchParams();
  const imei = qImei.value.trim();
  const condition = fCondition.value;
  const status = fStatus.value;

  if (imei) params.set("imei", imei);
  if (condition) params.set("condition", condition);
  if (status) params.set("status", status);

  // إضافة warehouse_id للفلترة على مستوى الـ API
  const warehouseId = localStorage.getItem('currentWarehouseId');
  const isStorageWarehouse = localStorage.getItem('isStorageWarehouse') === 'true';
  if (warehouseId && isStorageWarehouse) {
    // في مخزن تخزيني: اعرض فقط الأجهزة في هذا المخزن
    params.set("warehouse_id", warehouseId);
  } else {
    // في المخزن الرئيسي: اعرض فقط الأجهزة في المخزن الرئيسي فقط (warehouse_id IS NULL)
    params.set("warehouse_id", "null");
  }

  const res = await fetch("elos-db://inventory-stats?" + params.toString());
  if (!res.ok) throw new Error(await res.text());

  const stats = await res.json();

  // Cache the result
  InventoryCache.set('stats', stats);

  return stats;
}

async function addDevice(payload) {
  const res = await fetch("elos-db://quick-add", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!res.ok) throw new Error(await res.text());
  return await res.json();
}

// 📊 تبديل خانة الباركود في مودال التعديل (الحالي / تلقائي جديد / يدوي)
//    «تلقائي جديد» بيتولّد على السيرفر عند الحفظ (نفس عدّاد الإضافة) عشان
//    ميتكررش مع جهاز اتضاف من جهاز تاني في نفس اللحظة.
window.toggleEditBarcodeField = function(currentCode) {
  const barcodeType = document.querySelector('input[name="editBarcodeType"]:checked')?.value || 'keep';
  const input = document.getElementById('editBarcode');
  const hint = document.getElementById('editBarcodeHint');
  if (!input) return;
  if (typeof currentCode === 'string') input.dataset.current = currentCode;
  const current = input.dataset.current || '';

  if (barcodeType === 'manual') {
    input.readOnly = false;
    input.style.background = '';
    input.style.cursor = '';
    input.value = '';
    input.placeholder = 'امسح الباركود أو أدخله يدوياً...';
    if (hint) hint.textContent = 'استخدم قارئ الباركود أو أدخل الرقم الموجود على الجهاز';
    setTimeout(() => input.focus(), 100);
  } else if (barcodeType === 'auto') {
    input.readOnly = true;
    input.style.background = 'var(--bg-tertiary)';
    input.style.cursor = 'not-allowed';
    input.value = '';
    input.placeholder = 'هيتولّد كود جديد عند الحفظ';
    if (hint) hint.textContent = 'الكود القديم ' + (current || '—') + ' هيتستبدل بكود رقمي جديد عند الحفظ';
  } else {
    input.readOnly = true;
    input.style.background = 'var(--bg-tertiary)';
    input.style.cursor = 'not-allowed';
    input.value = current;
    input.placeholder = 'بدون باركود';
    if (hint) hint.textContent = 'الباركود الحالي للجهاز — اختر «تلقائي جديد» أو «يدوي/سكان» لتغييره';
  }
};

// 📊 دالة تبديل حقل الباركود (تلقائي/يدوي)
window.toggleAddBarcodeField = function() {
  const barcodeType = document.querySelector('input[name="addBarcodeType"]:checked')?.value;
  const manualField = document.getElementById('addBarcodeManualField');
  const barcodeInput = document.getElementById('addBarcode');

  if (barcodeType === 'manual') {
    manualField.style.display = 'block';
    // التركيز على حقل الباركود للسماح بالمسح مباشرة
    setTimeout(() => barcodeInput?.focus(), 100);
  } else {
    manualField.style.display = 'none';
    if (barcodeInput) barcodeInput.value = '';
  }
};

async function sellDevice(id, price, name, phone) {
  const res = await fetch("elos-db://sell", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ id, price, name, phone })
  });
  if (!res.ok) {
    const reason = await res.text();
    throw new Error(reason || `HTTP ${res.status}`);
  }
  return await res.json();
}

async function updateDevice(id, payload) {
  const res = await fetch("elos-db://update-device", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ id, ...payload })
  });
  if (!res.ok) {
    let reason = await res.text();
    // السيرفر بيرجّع أحياناً {"error": "..."} — نعرض النص مش الـJSON
    try { const j = JSON.parse(reason); if (j && j.error) reason = j.error; } catch (_) {}
    throw new Error(reason || `HTTP ${res.status}`);
  }
  return await res.json();
}

// ═════════════════════════════════════
// 🎨 RENDERING FUNCTIONS
// ═════════════════════════════════════

// ═════════════════════════════════════
// 📜 تاريخ الجهاز — مصدر الشراء والمورد والبيع والتحويلات
// ═════════════════════════════════════

// ترجمة قيمة المصدر الداخلية لنص مفهوم — من js/device-source.js عشان
// الصفحة دي ونقطة البيع ما يختلفوش في تسمية نفس القيمة (كانوا مختلفين فعلاً:
// purchase هنا «فاتورة مشتريات» وهناك «شراء من زبون»)
function translateDeviceSource(src) {
  if (typeof window.deviceSourceLabel === 'function') {
    return window.deviceSourceLabel(src, { icon: true }) || '—';
  }
  return String(src || '').trim() || '—';
}

const _fmtHistDate = (d) => {
  if (!d) return '—';
  try {
    return new Date(String(d).replace(' ', 'T')).toLocaleDateString('ar-EG-u-nu-latn',
      { year: 'numeric', month: 'long', day: 'numeric' });
  } catch (e) { return String(d).slice(0, 10); }
};

async function loadDeviceHistory(deviceId) {
  const box = document.getElementById('deviceHistoryBody');
  if (!box) return;
  try {
    const res = await fetch(`elos-db://device-history/${deviceId}`);
    if (!res.ok) throw new Error(await res.text());
    const h = await res.json();
    box.innerHTML = renderDeviceHistory(h);
  } catch (e) {
    Logger.error('[Inventory] device history failed:', e);
    box.innerHTML = '<span style="color:var(--text-secondary)">تعذّر تحميل تاريخ الجهاز</span>';
  }
}

// window: مودال تتبع الجهاز في inventory.html بيستخدم نفس العارض ده عشان
// التتبع وصفحة التفاصيل ما يعرضوش تاريخين مختلفين لنفس الجهاز
function renderDeviceHistory(h) {
  const esc = window.escapeHtml || (s => String(s == null ? '' : s));
  const money = (n) => window.fmtMoney(n, { abbrev: false });
  const payLabels = { cash: 'كاش', card: 'محفظة إلكترونية', transfer: 'تحويل بنكي', bank: 'بنك', credit: 'آجل' };
  const rows = [];

  // 🏪 المصدر — بيظهر حتى لو مفيش سجل شراء (إضافة يدوية / شراء سريع قديم)،
  //    وبيربط بالمورد المسجّل لو الوحدة متربطة بيه
  const srcLabel = typeof window.deviceSourceLabel === 'function'
    ? window.deviceSourceLabel(h.source, { icon: true, name: h.source_name })
    : (h.source_name || h.source || '');
  if ((srcLabel || h.supplier) && !h.purchase) {
    rows.push(`
      <div class="hist-card">
        <div class="hist-head">🏪 المصدر</div>
        ${srcLabel ? `<div class="hist-line"><span>دخل المخزن عن طريق</span><b>${esc(srcLabel)}</b></div>` : ''}
        ${h.supplier ? `<div class="hist-line"><span>المورد</span><b>${esc(h.supplier.name)}${h.supplier.phone ? ` <span style="opacity:.7;font-size:11px" dir="ltr">${esc(h.supplier.phone)}</span>` : ''}</b></div>` : ''}
        ${!h.supplier ? `<div class="hist-note">مفيش معاملة شراء مسجّلة للوحدة دي</div>` : ''}
      </div>`);
  }

  // 🛒 الشراء
  const p = h.purchase;
  if (p) {
    const who = p.supplier_name || h.supplier?.name || p.party_name || '—';
    const whoLabel = p.supplier_name ? 'المورد' : (p.source_type === 'customer' ? 'مشترى من' : 'الطرف');
    const phone = p.supplier_phone || p.party_phone || '';
    const remaining = Math.max(0, (Number(p.total_cost) || 0) - (Number(p.paid_now) || 0));
    rows.push(`
      <div class="hist-card">
        <div class="hist-head">🛒 الشراء <span>${_fmtHistDate(p.created_at)}</span></div>
        <div class="hist-line"><span>${whoLabel}</span><b>${esc(who)}${phone ? ` <span style="opacity:.7;font-size:11px" dir="ltr">${esc(phone)}</span>` : ''}</b></div>
        <div class="hist-line"><span>تكلفة الشراء</span><b>${money(p.total_cost)}</b></div>
        ${Number(p.ntra_tax) > 0 ? `<div class="hist-line"><span>رسوم الجهاز</span><b>${money(p.ntra_tax)}</b></div>` : ''}
        <div class="hist-line"><span>طريقة الدفع</span><b>${payLabels[p.payment_method] || esc(p.payment_method || '—')}</b></div>
        ${remaining > 0
          ? `<div class="hist-line"><span>متبقي للمورد</span><b style="color:var(--danger,#ef4444)">${money(remaining)}</b></div>`
          : `<div class="hist-line"><span>الحالة</span><b style="color:var(--green,#10b981)">مدفوعة بالكامل</b></div>`}
        ${p.notes ? `<div class="hist-note">${esc(p.notes)}</div>` : ''}
        ${Number(p.attachments_count) > 0 && Number(p.id) > 0 ? `<div class="hist-line"><span>📎 صور مرفقة (بطاقة البائع)</span><b><button type="button" class="btn btn-secondary" style="padding:3px 10px;font-size:12px;" onclick="ElosPurchasePhotos.openViewer({purchaseId:${Number(p.id)},canEdit:false,title:'صور مرفقة بالشراء'})">عرض ${Number(p.attachments_count)}</button></b></div>` : ''}
      </div>`);
  }

  // 🔄 تحويلات المخازن
  (h.transfers || []).forEach(t => {
    rows.push(`
      <div class="hist-card">
        <div class="hist-head">🔄 تحويل مخزن <span>${_fmtHistDate(t.created_at)}</span></div>
        <div class="hist-line"><span>من</span><b>${esc(t.from_warehouse || '—')}</b></div>
        <div class="hist-line"><span>إلى</span><b>${esc(t.to_warehouse || '—')}</b></div>
        ${t.created_by ? `<div class="hist-line"><span>بواسطة</span><b>${esc(t.created_by)}</b></div>` : ''}
      </div>`);
  });

  // 💰 البيع / المرتجع
  const s = h.sale;
  if (s) {
    const net = (Number(s.sell_price) || 0) - (Number(s.discount) || 0);
    const buyer = s.client_name || s.customer_name || '—';
    rows.push(`
      <div class="hist-card">
        <div class="hist-head">💰 البيع <span>${_fmtHistDate(s.created_at)}</span></div>
        <div class="hist-line"><span>العميل</span><b>${esc(buyer)}${s.customer_phone ? ` <span style="opacity:.7;font-size:11px" dir="ltr">${esc(s.customer_phone)}</span>` : ''}</b></div>
        <div class="hist-line"><span>سعر البيع</span><b style="color:var(--green,#10b981)">${money(net)}</b></div>
        ${Number(s.discount) > 0 ? `<div class="hist-line"><span>الخصم</span><b>${money(s.discount)}</b></div>` : ''}
        ${s.invoice_number ? `<div class="hist-line"><span>رقم الفاتورة</span><b dir="ltr">${esc(s.invoice_number)}</b></div>` : ''}
        ${s.username ? `<div class="hist-line"><span>البائع</span><b>${esc(s.username)}</b></div>` : ''}
      </div>`);
    if (s.status === 'returned') {
      rows.push(`
        <div class="hist-card" style="border-right-color:var(--danger,#ef4444)">
          <div class="hist-head">↩️ مرتجع <span>${_fmtHistDate(s.returned_at)}</span></div>
          <div class="hist-line"><span>المبلغ المسترد</span><b>${money(s.refund_amount)}</b></div>
          ${s.return_reason ? `<div class="hist-note">${esc(s.return_reason)}</div>` : ''}
        </div>`);
    }
  }

  // ⚠️ التلف
  if (h.damaged) {
    rows.push(`
      <div class="hist-card" style="border-right-color:var(--warning,#f59e0b)">
        <div class="hist-head">⚠️ تالف / هالك <span>${_fmtHistDate(h.damaged.created_at)}</span></div>
        <div class="hist-line"><span>قيمة الخسارة</span><b>${money(h.damaged.total_loss)}</b></div>
        ${h.damaged.reason ? `<div class="hist-note">${esc(h.damaged.reason)}</div>` : ''}
      </div>`);
  }

  if (!rows.length) {
    return '<span style="color:var(--text-secondary)">مفيش تاريخ مسجّل للجهاز ده (اتضاف يدوي أو من استيراد).</span>';
  }

  return `
    <style>
      .hist-card { background: var(--bg-secondary, rgba(255,255,255,.03)); border: 1px solid var(--border); border-right: 3px solid var(--cyan, #06b6d4); border-radius: 8px; padding: 10px 12px; margin-bottom: 10px; }
      .hist-head { display: flex; justify-content: space-between; align-items: center; font-weight: 700; font-size: 13px; margin-bottom: 6px; color: var(--text-primary); }
      .hist-head span { font-size: 11.5px; font-weight: 600; color: var(--text-secondary); }
      .hist-line { display: flex; justify-content: space-between; gap: 10px; padding: 3px 0; font-size: 12.5px; }
      .hist-line span { color: var(--text-secondary); }
      .hist-line b { color: var(--text-primary); font-weight: 700; text-align: left; }
      .hist-note { margin-top: 6px; font-size: 11.5px; color: var(--text-secondary); background: rgba(255,255,255,.04); border-radius: 6px; padding: 5px 8px; line-height: 1.6; }
    </style>
    ${rows.join('')}
    ${h.warehouse_name ? `<div style="font-size:12px;color:var(--text-secondary);margin-top:2px">🏬 المخزن الحالي: <b style="color:var(--text-primary)">${esc(h.warehouse_name)}</b></div>` : ''}
  `;
}
window.renderDeviceHistory = renderDeviceHistory;

function getConditionLabel(condition) {
  const labels = {
    new: 'جديد',
    like_new: 'كالجديد',
    used: 'مستعمل',
    faulty: 'عاطل'
  };
  return labels[condition] || condition;
}

function getStatusLabel(status) {
  const labels = {
    in_stock: 'متاح',
    sold: 'مباع',
    reserved: 'محجوز',
    returned: 'مرتجع',
    scrapped: 'هالك',
    archived: 'أرشيف'
  };
  return labels[status] || status;
}

// ✅ شارة عمر المخزون: عدد أيام بقاء الجهاز المتوفر في المخزن (أخضر/أصفر/أحمر)
// بيستخدم stockAgeBadge المشتركة (js/wh-sync.js) عشان التلات صفحات
// تقول نفس الكلام بنفس العتبات — قبل كده الأجهزة كانت الوحيدة اللي
// عندها المؤشر ده، ومنطقه متكرر جواها.
function deviceAgingBadge(d) {
  return window.stockAgeBadge?.(d.purchase_date || d.created_at, {
    skip: d.status !== 'in_stock',
    source: 'purchase'
  }) || '';
}

function rowHtml(d, i) {
  const canSell = d.status === "in_stock";
  const canArchive = d.status === "sold"; // Can only archive SOLD devices
  const canDelete = d.status === "in_stock" || d.status === "faulty" || d.status === "scrapped"; // يمكن حذف الأجهزة المتاحة أو العاطلة أو الهالكة

  // إجراءات الصف: التلاتة الأكتر استخدامًا ظاهرة، والباقي في قائمة ⋯.
  // (كانت 7 أيقونات إيموجي بلا لابل في كل صف — صف مزدحم ومعناه مبهم.)
  const sellBtn = canSell
    ? `<button class="action-btn wh-row-btn sell-btn" data-sell="${d.id}" data-ask="${d.expected_price || ''}" title="بيع الجهاز"><i data-lucide="shopping-cart"></i></button>`
    : ``;

  const editBtn = `<button class="action-btn wh-row-btn edit-btn" data-edit="${d.id}" title="تعديل الجهاز"><i data-lucide="pencil"></i></button>`;

  const archiveBtn = canArchive
    ? `<button class="wh-menu-item archive-btn" data-archive="${d.id}"><i data-lucide="archive"></i><span>أرشفة الجهاز</span></button>`
    : ``;

  const deleteBtn = canDelete
    ? `<button class="wh-menu-item wh-menu-item--danger delete-btn" data-delete="${d.id}"><i data-lucide="trash-2"></i><span>حذف نهائي</span></button>`
    : ``;

  // تعليم تالف/هالك — للأجهزة المتاحة فقط
  const scrapBtn = d.status === "in_stock"
    ? `<button class="wh-menu-item scrap-btn" data-scrap="${d.id}"><i data-lucide="alert-triangle"></i><span>تعليم تالف/هالك</span></button>`
    : ``;
  
  // Extract brand from model if it starts with a known brand
  let displayType = d.type || "—";
  let displayModel = d.model || "—";
  
  const brands = ['Apple', 'Samsung', 'Oppo', 'Realme', 'Vivo', 'Xiaomi', 'Nokia'];
  for (const brand of brands) {
    if (displayModel.startsWith(brand + ' ')) {
      displayType = brand;
      break;
    }
  }
  
  // ✅ استخدام type مباشرة لو موجود
  if (d.type && !displayType) {
    displayType = d.type;
  }
    
  const isDeviceSelected = selectedDevices.has(d.id);
  // الباركود القصير (6 أرقام)
  const shortCode = d.short_code || '';
  
  return `<tr class="row-${d.status} ${isDeviceSelected ? 'device-selected-row' : ''}" data-device-id="${d.id}" style="animation: fadeIn 0.3s ease-out ${i * 0.02}s both;">
    <td style="text-align: center;">
      <input type="checkbox" class="device-row-checkbox" data-id="${d.id}" data-model="${escapeHtml(displayModel)}" data-imei="${d.imei1 || ''}" ${isDeviceSelected ? 'checked' : ''} onchange="toggleDeviceSelection(this, ${d.id})" onclick="event.stopPropagation()">
    </td>
    <td><strong>${d.id}</strong></td>
    <td>${displayType}</td>
    <td><strong>${displayModel}</strong>${d.location ? `<div style="font-size:11px;color:var(--text-secondary);margin-top:2px;">📍 ${escapeHtml(d.location)}</div>` : ''}</td>
    ${window.ELOS_INDUSTRY && ELOS_INDUSTRY.has('machineCategory')
      ? `<td>${escapeHtml(d.machine_category || "") || "—"}</td>
    <td>${d.thread_count || "—"}</td>`
      : `<td>${d.storage || "—"}</td>
    <td>${d.ram || "—"}</td>`}
    <td>${escapeHtml(d.color || "") || "—"}</td>
    <td class="num" style="font-family: monospace; color: var(--accent, #6366f1);" title="الباركود القصير">${shortCode || "—"}</td>
    <td class="num">${d.imei1 || "—"}</td>
    <td><span class="badge b-${d.condition}">${getConditionLabel(d.condition)}</span></td>
    <td class="num">${window.fmtMoney(d.purchase_cost, { abbrev: false })}</td>
    <td class="num"><strong style="color: #10b981;">${window.fmtMoney(d.expected_price, { abbrev: false })}</strong></td>
    <td><div class="status-cell"><span class="badge b-${d.status}">${getStatusLabel(d.status)}</span>${deviceAgingBadge(d)}</div></td>
    <td class="actions wh-col-actions">
      <span class="wh-row-actions">
        <button class="action-btn wh-row-btn details-btn" data-details="${d.id}" title="عرض التفاصيل"><i data-lucide="file-text"></i></button>
        ${editBtn}
        ${sellBtn}
        <span class="wh-menu" data-rowmenu="${d.id}">
          <button class="wh-row-btn" onclick="toggleRowMenu(event, ${d.id})" title="إجراءات أخرى" aria-label="إجراءات أخرى"><i data-lucide="more-horizontal"></i></button>
          <span class="wh-menu-list">
            <button class="wh-menu-item whatsapp-btn" data-whatsapp="${d.id}"><i data-lucide="message-circle"></i><span>إرسال على واتساب</span></button>
            ${scrapBtn}
            ${archiveBtn}
            ${deleteBtn ? '<span class="wh-menu-sep"></span>' + deleteBtn : ''}
          </span>
        </span>
      </span>
    </td>
  </tr>`;
}

// ═════════════════════════════════════
// 📊 UPDATE KPIs
// ═════════════════════════════════════

// 🔴 أرقام الهيدر كانت بتتكتب من **تلات أماكن** بنفس الكود متكرر
//    (updateKPIs + مسار الرسم + الاحتياطي لما إحصائيات السيرفر تفشل).
//    تصليح واحد منهم بس ماكانش بيبان لأن اللي بعده بيكتب فوقه — فاتوحّدوا
//    هنا عشان الصيغة تفضل واحدة ومايحصلش انحراف تاني.
//
// 💰 بالجنيه كامل مش مختصر: `fmtMoney` بتختصر فوق 100 ألف تلقائياً
//    (1,505,000 → «1.5M»)، وصاحب المحل عايز قيمة مخزنه بالضبط — التقريب
//    بيخبّي عشرات الآلاف جوّه رقم واحد.
function setInventoryKpis(count, totalCost, totalAsk) {
  const kCount = document.getElementById('kCount');
  const kCost = document.getElementById('kCost');
  const kAsk = document.getElementById('kAsk');
  if (!kCount || !kCost || !kAsk) return;

  [kCount, kCost, kAsk].forEach(el => el.classList.remove('loading'));

  kCount.textContent = Number(count || 0).toLocaleString();
  kCost.textContent = window.fmtMoney(totalCost, { currency: false, abbrev: false });
  kAsk.textContent = window.fmtMoney(totalAsk, { currency: false, abbrev: false });

  [kCount, kCost, kAsk].forEach(el => el.classList.add('loaded'));
}

async function updateKPIs() {
  const kCount = document.getElementById('kCount');
  const kCost = document.getElementById('kCost');
  const kAsk = document.getElementById('kAsk');

  // Show loading state
  kCount.classList.add('loading');
  kCost.classList.add('loading');
  kAsk.classList.add('loading');
  kCount.classList.remove('loaded');
  kCost.classList.remove('loaded');
  kAsk.classList.remove('loaded');

  kCount.textContent = '...';
  kCost.textContent = '...';
  kAsk.textContent = '...';

  try {
    // Fetch stats from backend
    const stats = await fetchInventoryStats();

    setInventoryKpis(stats.count, stats.totalCost, stats.totalExpectedPrice);
  } catch (error) {
    Logger.error('Error fetching stats:', error);

    kCount.classList.remove('loading');
    kCost.classList.remove('loading');
    kAsk.classList.remove('loading');

    kCount.textContent = '—';
    kCost.textContent = '—';
    kAsk.textContent = '—';

    showToast('خطأ في تحميل الإحصائيات', 'error', 2000);
  }
}

// ═════════════════════════════════════
// 🔍 FILTERING & SEARCH
// ═════════════════════════════════════
let currentList = [];
let filteredList = [];

// 💾 ملء فلتر الرام من قيم الأجهزة المحملة (مع الحفاظ على الاختيار الحالي)
function populateRamFilter() {
  const select = document.getElementById('fRam');
  if (!select) return;
  const prev = select.value;
  const rams = [...new Set(currentList.map(d => String(d.ram || '').trim()).filter(Boolean))];
  // ترتيب رقمي (4GB قبل 8GB قبل 12GB) مع fallback أبجدي
  rams.sort((a, b) => ((parseFloat(a) || 0) - (parseFloat(b) || 0)) || a.localeCompare(b, 'ar'));
  select.innerHTML = '<option value="">عرض الكل</option>' +
    rams.map(r => `<option value="${r.replace(/"/g, '&quot;')}"${r === prev ? ' selected' : ''}>${r}</option>`).join('');
}

// Infer brand (company) from device record (type + model)
function inferBrandFromDevice(item) {
  let displayType = item.type || "";
  let displayModel = item.model || "";

  const brands = ['Apple', 'Samsung', 'Oppo', 'Realme', 'Vivo', 'Huawei', 'Xiaomi', 'Nokia'];
  for (const brand of brands) {
    if (displayModel && displayModel.toLowerCase().startsWith((brand + ' ').toLowerCase())) {
      displayType = brand;
      break;
    }
  }

  // ✅ استخدام type مباشرة لو موجود ومش محدد من الموديل
  if (item.type && !displayType) {
    displayType = item.type;
  }

  return (displayType || '').trim();
}

// حركات عربي + تطويل + علامات خفية (نفس db/device-sku.js) — بتتشال من البحث
const INV_SEARCH_MARKS = /[ؐ-ًؚ-ٰٟۖ-ۭـ​-‏‪-‮⁦-⁩﻿]/g;

function applyFilters() {
  const searchInput = document.getElementById('qText');
  const brandSelect = document.getElementById('fType');
  const ramSelect = document.getElementById('fRam');
  const searchTerm = searchInput ? searchInput.value.toLowerCase().trim() : '';
  const brandFilter = brandSelect ? brandSelect.value : '';
  const ramFilter = ramSelect ? ramSelect.value.trim() : '';

  // Show searching indicator
  if (searchTerm.length > 0) {
    const existingIndicator = searchInput.parentElement.querySelector('.search-indicator');
    if (!existingIndicator) {
      const indicator = document.createElement('span');
      indicator.className = 'search-indicator';
      indicator.innerHTML = '🔍';
      indicator.style.cssText = `
        position: absolute;
        left: 12px;
        top: 50%;
        transform: translateY(-50%);
        font-size: 16px;
        animation: pulse 1s ease-in-out infinite;
      `;
      searchInput.parentElement.style.position = 'relative';
      searchInput.parentElement.appendChild(indicator);
      
      // Add pulse animation if not exists
      if (!document.getElementById('search-indicator-animation')) {
        const style = document.createElement('style');
        style.id = 'search-indicator-animation';
        style.textContent = `
          @keyframes pulse {
            0%, 100% { opacity: 1; transform: translateY(-50%) scale(1); }
            50% { opacity: 0.5; transform: translateY(-50%) scale(0.95); }
          }
        `;
        document.head.appendChild(style);
      }
    }
  }

  // 📦 الحالة المطلوبة صراحةً من الفلتر — '' يعني «كل الحالات»
  const explicitStatus = document.getElementById('fStatus')?.value || '';

  filteredList = currentList.filter(item => {
    // 📦 **المباع والمؤرشف بيخشوا الأرشيف، مش بيفضلوا في المخزن.**
    //    المؤرشف كان مخفي من زمان؛ والمباع كان بيفضل ظاهر لحد ما المستخدم
    //    يأرشفه بإيده — ومحل باع 900 جهاز بيفضل شايفهم في مخزنه. وأسوأ:
    //    الفلتر محفوظ لكل مستخدم (`bindFilterMemory`)، فاللي داس «عرض الكل»
    //    مرة واحدة بيفضل شايف المباع **للأبد**.
    //    دلوقتي «كل الحالات» = كل اللي **في المخزن فعلاً** (متاح/محجوز/مرتجع/
    //    هالك). المباع والمؤرشف ليهم صفحة الأرشيف، وبيبانوا هنا لو اخترتهم
    //    من فلتر الحالة صراحةً.
    //    ⚠️ **الحالة في القاعدة ما اتغيّرتش** — لسه `sold`. تغييرها كان هيكسر
    //    13 مكان بيفلتروا `status === 'sold'` (تقارير المبيعات والأرباح
    //    وفحص تكرار الـIMEI) من غير أي رسالة خطأ.
    if (!explicitStatus && (item.status === 'archived' || item.status === 'sold')) return false;
    if (explicitStatus !== 'archived' && item.status === 'archived') return false;

    // Warehouse filter (إذا كان warehouse_id موجود في localStorage)
    const warehouseId = localStorage.getItem('currentWarehouseId');
    const isStorageWarehouse = localStorage.getItem('isStorageWarehouse') === 'true';

    if (warehouseId && isStorageWarehouse) {
      // في المخزن التخزيني: اعرض فقط الأجهزة اللي ليها نفس الـ warehouse_id
      if (!item.warehouse_id || item.warehouse_id != warehouseId) {
        return false;
      }
    } else if (!isStorageWarehouse) {
      // في المخزن الرئيسي: اعرض الأجهزة بدون warehouse_id أو المرتبطة بمخزن الأجهزة الرئيسي
      if (item.warehouse_id && (!mainDeviceWarehouseId || String(item.warehouse_id) !== String(mainDeviceWarehouseId))) {
        return false;
      }
    }

    // Brand filter (company)
    if (brandFilter) {
      const b = inferBrandFromDevice(item).toLowerCase();
      if (b !== brandFilter.toLowerCase()) return false;
    }

    // 💾 RAM filter
    if (ramFilter) {
      const r = String(item.ram || '').trim().toLowerCase();
      if (r !== ramFilter.toLowerCase()) return false;
    }

    // Text search
    if (!searchTerm) return true;

    const model = (item.model || '').toLowerCase();
    const storage = (item.storage || '').toLowerCase();
    const imei1 = (item.imei1 || '').toLowerCase();
    const imei2 = (item.imei2 || '').toLowerCase();
    const type = (item.type || '').toLowerCase();
    const brandName = inferBrandFromDevice(item).toLowerCase();
    // البحث بالمصدر: الكود + اسم المورد/الزبون + الترجمة العربية
    //    عشان البحث بكلمة «مورد» أو باسم المحل الاتنين يشتغلوا
    const source = [
      item.source || '',
      item.source_name || '',
      (typeof window.deviceSourceLabel === 'function' ? window.deviceSourceLabel(item.source) : '')
    ].join(' ').toLowerCase();
    const notes = (item.notes || '').toLowerCase();
    // 🏷️ الباركود — المستخدم ساعات بيعمل سكان والفوكس واقف في البحث السريع،
    //    فالسكان لازم يلاقي الجهاز من هنا برضه (includes بتغطي كتابة الكود
    //    من غير الأصفار البادئة: «13» بتلاقي «000013»)
    const shortCode = String(item.short_code || '').toLowerCase();
    const barcode = String(item.barcode || '').toLowerCase();

    // 🔎 البحث بالكلمات: كل كلمة لازم تكون في أي خانة. كان بيدوّر على الجملة كلها
    //    في كل خانة لوحدها، فـ«Oppo A6 Pro 5G» (اسم الصنف) مابيلاقيش حاجة — الشركة
    //    في خانة والموديل في خانة. + مقارنة من غير مسافات («a6pro» = «A6 Pro»)،
    //    والحركات العربي اللي بتتكتب بالغلط بتتشال.
    const skuCode = (item.sku_key && skuMetaCache.get(item.sku_key)?.code) || '';
    const hay = [type, brandName, model, String(item.sku_model || '').toLowerCase(), storage,
      String(item.ram || '').toLowerCase(), String(item.color || '').toLowerCase(),
      imei1, imei2, source, notes, shortCode, barcode, skuCode, String(item.location || '').toLowerCase()]
      .join(' ').replace(INV_SEARCH_MARKS, '');
    const term = searchTerm.replace(INV_SEARCH_MARKS, '');
    const words = term.split(/\s+/).filter(Boolean);
    if (words.length && words.every(w => hay.includes(w))) return true;
    const squash = (v) => v.replace(/[\s\-_.\/]+/g, '');
    return squash(term).length >= 3 && squash(hay).includes(squash(term));
  });

  // Remove search indicator after filtering
  const indicator = document.querySelector('.search-indicator');
  if (indicator) {
    setTimeout(() => indicator.remove(), 100);
  }

  applySorting();
  renderCurrentView();
  
  // Note: We don't call updateKPIs here anymore because filters affect both
  // backend query AND frontend filtering. The KPIs should reflect backend data only.
}
// ═════════════════════════════════════
// 🔄 SORTING FUNCTION
// ═════════════════════════════════════
function applySorting() {
  // Default sort: in_stock first, then by ID descending
  filteredList.sort((a, b) => {
    // If no custom sort, prioritize in_stock status
    if (!sortColumn) {
      // in_stock items come first
      if (a.status === 'in_stock' && b.status !== 'in_stock') return -1;
      if (a.status !== 'in_stock' && b.status === 'in_stock') return 1;
      // Then sort by ID descending (newest first)
      return b.id - a.id;
    }
    
    // Custom sorting
    let valA = a[sortColumn];
    let valB = b[sortColumn];
    
    // Handle numeric fields
    if (sortColumn === 'id' || sortColumn === 'purchase_cost' || sortColumn === 'expected_price') {
      valA = Number(valA) || 0;
      valB = Number(valB) || 0;
    } else {
      // Convert to string for text comparison
      valA = String(valA || '').toLowerCase();
      valB = String(valB || '').toLowerCase();
    }
    
    if (sortDirection === 'asc') {
      return valA > valB ? 1 : valA < valB ? -1 : 0;
    } else {
      return valA < valB ? 1 : valA > valB ? -1 : 0;
    }
  });
  
  // Update header indicators - use cached selector for better performance
  const sortableHeaders = document.querySelectorAll('.tbl th[data-sort]');
  sortableHeaders.forEach(th => {
    th.classList.remove('sorted-asc', 'sorted-desc');
    if (th.getAttribute('data-sort') === sortColumn) {
      th.classList.add(sortDirection === 'asc' ? 'sorted-asc' : 'sorted-desc');
    }
  });
}

function initSortHandlers() {
  document.querySelectorAll('.tbl th[data-sort]').forEach(th => {
    th.addEventListener('click', () => {
      const column = th.getAttribute('data-sort');
      
      if (sortColumn === column) {
        // Toggle direction
        sortDirection = sortDirection === 'asc' ? 'desc' : 'asc';
      } else {
        // New column
        sortColumn = column;
        sortDirection = 'asc';
      }
      
      applySorting();
      renderTable();
      
      showToast(`تم الترتيب حسب ${th.textContent.trim()} ${sortDirection === 'asc' ? '↑' : '↓'}`, 'info', 2000);
    });
  });
}

// ═══════════════════════════════════════════════════════════════
// 📦 العرض المجمّع بالصنف (docs/device-qty-plan.md م3)
//    الصنف = الشركة + الموديل + المساحة + الرام + الحالة (sku_key من السيرفر).
//    بيتبني من filteredList — نفس الفلاتر والبحث بتوع التفصيلي بالظبط.
// ═══════════════════════════════════════════════════════════════
let invViewMode = (() => { try { return localStorage.getItem('invViewMode') === 'groups' ? 'groups' : 'units'; } catch (_) { return 'units'; } })();
const skuMetaCache = new Map();   // sku_key → { code, type, model, storage, ram, condition }
const skuExpanded = new Set();

window.setInventoryView = function (mode) {
  invViewMode = mode === 'groups' ? 'groups' : 'units';
  try { localStorage.setItem('invViewMode', invViewMode); } catch (_) {}
  renderCurrentView();
};

function renderCurrentView() {
  document.querySelectorAll('#invViewToggle button').forEach(b => b.classList.toggle('active', b.dataset.view === invViewMode));
  const table = document.getElementById('devicesTableContainer');
  const groups = document.getElementById('skuGroupsView');
  if (invViewMode === 'groups' && groups) {
    if (table) table.style.display = 'none';
    groups.style.display = '';
    renderSkuGroups();
  } else {
    if (table) table.style.display = '';
    if (groups) groups.style.display = 'none';
    renderTable();
  }
}

// مفتاح احتياطي لو السيرفر قديم مابيرجّعش sku_key
function deviceSkuKey(d) {
  return d.sku_key || [d.type, d.model, d.storage, d.ram, d.condition].map(x => String(x || '').trim().toLowerCase()).join('|');
}

function buildSkuGroups(list) {
  const map = new Map();
  for (const d of list) {
    const k = deviceSkuKey(d);
    let g = map.get(k);
    if (!g) { g = { key: k, units: [], imei: 0, cost: 0, minCost: Infinity, maxCost: -Infinity, latest: null, oldest: null }; map.set(k, g); }
    g.units.push(d);
    if (String(d.imei1 || '').trim()) g.imei++;
    const c = Number(d.purchase_cost) || 0;
    g.cost += c; g.minCost = Math.min(g.minCost, c); g.maxCost = Math.max(g.maxCost, c);
    if (!g.latest || Number(d.id) > Number(g.latest.id)) g.latest = d;
    if (!g.oldest || String(d.created_at || '') < String(g.oldest.created_at || '')) g.oldest = d;
  }
  const groups = [...map.values()];
  // أجهزة الصنف بالأقدم دخولاً (FIFO — نفس ترتيب البيع في م4)
  groups.forEach(g => g.units.sort((a, b) => String(a.created_at || '').localeCompare(String(b.created_at || '')) || (a.id - b.id)));
  return groups.sort((a, b) => b.units.length - a.units.length || String(a.latest.model || '').localeCompare(String(b.latest.model || '')));
}

// الاسم الموحّد وكود الملصق من السيرفر — مرة واحدة لكل صنف (جهاز عيّنة منه)
async function ensureSkuMeta(groups) {
  const missing = groups.filter(g => g.key && !skuMetaCache.has(g.key) && g.units[0] && g.units[0].sku_key);
  if (!missing.length) return;
  try {
    const res = await fetch('elos-db://inventory-skus-of?ids=' + missing.map(g => g.latest.id).join(','));
    if (!res.ok) return;
    (await res.json()).forEach(s => skuMetaCache.set(s.sku_key, s));
  } catch (_) {}
}

const SKU_CONDITION_LABEL = { new: 'جديد', like_new: 'كالجديد', used: 'مستعمل', faulty: 'عاطل' };

// 🔔 الحد الأدنى لكل صنف (inventory-min-stock) — العدد المقارن هو مخزون الفرع كله
//    من السيرفر، مش العدد اللي ظاهر بفلاتر الشاشة (فلتر مخزن واحد كان هيدّي إنذار كاذب).
let deviceMinStatus = new Map(); // sku_key → { count, min, state }
async function loadDeviceMinStock() {
  try {
    const res = await fetch('elos-db://inventory-min-stock');
    if (!res.ok) return;
    const d = await res.json();
    deviceMinStatus = new Map(((d.status && d.status.items) || []).map(i => [i.sku_key, i]));
  } catch (_) {}
}

// مودال «الحد الأدنى» — بيرجّع الرقم (0 = من غير حد) أو null لو اتلغى
function askDeviceMinStock(name, current, have) {
  return new Promise((resolve) => {
    const ov = document.createElement('div');
    ov.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,.55);display:flex;align-items:center;justify-content:center;z-index:10050;';
    const esc = (v) => (typeof escapeHtml === 'function' ? escapeHtml(String(v)) : String(v));
    ov.innerHTML = `<div style="background:var(--bg-secondary);border:1px solid var(--border);border-radius:12px;padding:18px;width:320px;">
      <div style="font-weight:800;margin-bottom:6px;">🔔 الحد الأدنى للصنف</div>
      <div style="font-size:12px;color:var(--text-secondary);margin-bottom:10px;">${esc(name)} — عندك دلوقتي ${have}.<br>لما العدد يوصل للرقم ده أو أقل هيطلع تنبيه في الرئيسية. (0 = من غير تنبيه)</div>
      <input type="number" min="0" value="${current || ''}" placeholder="مثلاً 2" style="width:100%;font-size:18px;font-weight:800;text-align:center;padding:8px;border-radius:8px;border:1px solid var(--border);background:var(--bg-primary, var(--bg-secondary));color:var(--text-primary);">
      <div style="display:flex;gap:8px;margin-top:12px;justify-content:flex-end;">
        <button type="button" data-x="cancel" class="btn btn-secondary btn-sm">إلغاء</button>
        <button type="button" data-x="ok" class="btn btn-primary btn-sm">حفظ</button>
      </div></div>`;
    document.body.appendChild(ov);
    const input = ov.querySelector('input');
    const done = (v) => { ov.remove(); resolve(v); };
    const ok = () => done(Math.max(0, parseInt(input.value, 10) || 0));
    ov.querySelector('[data-x="ok"]').addEventListener('click', ok);
    ov.querySelector('[data-x="cancel"]').addEventListener('click', () => done(null));
    ov.addEventListener('click', (e) => { if (e.target === ov) done(null); });
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') ok(); else if (e.key === 'Escape') done(null); });
    setTimeout(() => { input.focus(); input.select(); }, 30);
  });
}

// مودال صغير «كام جهاز؟» (prompt الأصلي مش شغال في Electron) — بيرجّع العدد أو null
function askSkuTransferCount(max) {
  return new Promise((resolve) => {
    const ov = document.createElement('div');
    ov.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,.55);display:flex;align-items:center;justify-content:center;z-index:10050;';
    ov.innerHTML = `<div style="background:var(--bg-secondary);border:1px solid var(--border);border-radius:12px;padding:18px;width:300px;">
      <div style="font-weight:800;margin-bottom:10px;">🔁 تحويل كام جهاز؟</div>
      <div style="font-size:12px;color:var(--text-secondary);margin-bottom:8px;">متاح ${max} — الأقدم دخولاً بيتحوّل الأول</div>
      <input type="number" min="1" max="${max}" value="${max}" style="width:100%;font-size:18px;font-weight:800;text-align:center;padding:8px;border-radius:8px;border:1px solid var(--border);background:var(--bg-primary, var(--bg-secondary));color:var(--text-primary);">
      <div style="display:flex;gap:8px;margin-top:12px;justify-content:flex-end;">
        <button type="button" data-x="cancel" class="btn btn-secondary btn-sm">إلغاء</button>
        <button type="button" data-x="ok" class="btn btn-primary btn-sm">متابعة</button>
      </div></div>`;
    document.body.appendChild(ov);
    const input = ov.querySelector('input');
    const done = (v) => { ov.remove(); resolve(v); };
    const ok = () => { const n = Math.max(1, Math.min(max, parseInt(input.value, 10) || 0)); done(n); };
    ov.querySelector('[data-x="ok"]').addEventListener('click', ok);
    ov.querySelector('[data-x="cancel"]').addEventListener('click', () => done(null));
    ov.addEventListener('click', (e) => { if (e.target === ov) done(null); });
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') ok(); else if (e.key === 'Escape') done(null); });
    setTimeout(() => { input.focus(); input.select(); }, 30);
  });
}

async function renderSkuGroups() {
  const box = document.getElementById('skuGroupsView');
  if (!box) return;
  const groups = buildSkuGroups(filteredList || []);
  await Promise.all([ensureSkuMeta(groups), loadDeviceMinStock()]);
  const esc = (v) => (typeof escapeHtml === 'function' ? escapeHtml(String(v == null ? '' : v)) : String(v == null ? '' : v));
  const money = (v) => (typeof fmt === 'function' ? fmt(v, 0) : String(v));
  const dateOnly = (v) => String(v || '').slice(0, 10);

  if (!groups.length) {
    box.innerHTML = '<div class="sku-empty">لا توجد أجهزة بالفلاتر الحالية</div>';
    return;
  }
  const totalUnits = groups.reduce((s, g) => s + g.units.length, 0);
  let h = `<table><thead><tr>
      <th>الصنف</th><th>الحالة</th><th>العدد</th><th>منهم IMEI</th>
      <th>سعر البيع</th><th>الجملة</th><th>التكلفة</th><th>إجمالي التكلفة</th><th>أقدم دخول</th><th></th>
    </tr></thead><tbody>`;
  for (const g of groups) {
    const m = skuMetaCache.get(g.key) || {};
    const d = g.latest;
    const name = [m.type || d.type, m.model || d.model].filter(Boolean).join(' ');
    const spec = [m.storage || d.storage, m.ram || d.ram].filter(Boolean).join(' / ');
    const cond = SKU_CONDITION_LABEL[m.condition || d.condition] || (m.condition || d.condition || '');
    const costTxt = g.minCost === g.maxCost ? money(g.minCost) : `${money(g.minCost)} – ${money(g.maxCost)}`;
    const allSelected = g.units.every(u => selectedDevices.has(u.id));
    const open = skuExpanded.has(g.key);
    const kAttr = esc(g.key);
    h += `<tr class="sku-row">
      <td><div class="sku-name">${esc(name)}</div><div class="sku-sub">${esc(spec)}${m.code ? ` · 🏷️ <span dir="ltr">${esc(m.code)}</span>` : ''}</div></td>
      <td>${esc(cond)}</td>
      <td><span class="sku-count">${g.units.length}</span>${(() => {
        const st = deviceMinStatus.get(g.key);
        if (!st) return '';
        const cls = st.state === 'ok' ? 'ok' : 'low';
        const tip = st.state === 'ok' ? `الحد الأدنى ${st.min} — عندك ${st.count} في الفرع` : `وصل للحد الأدنى (${st.min}) — فاضل ${st.count} في الفرع`;
        return ` <span class="sku-min ${cls}" title="${esc(tip)}">${st.state === 'ok' ? '' : '⚠ '}حد ${st.min}</span>`;
      })()}</td>
      <td>${g.imei === g.units.length ? 'الكل' : g.imei === 0 ? '—' : g.imei}</td>
      <td>${money(d.expected_price || 0)}</td>
      <td>${Number(d.wholesale_price) > 0 ? money(d.wholesale_price) : '—'}</td>
      <td>${costTxt}</td>
      <td>${money(g.cost)}</td>
      <td>${esc(dateOnly(g.oldest && g.oldest.created_at))}</td>
      <td><div class="sku-actions">
        <button type="button" class="${allSelected ? 'on' : ''}" data-sku-select="${kAttr}" title="تحديد أجهزة الصنف — بعدها تقدر تحوّل أو تطبع أو تحذف من الشريط">✔ ${allSelected ? 'محدد' : 'تحديد'}</button>
        ${m.code ? `<button type="button" data-sku-label="${kAttr}" title="ملصق واحد للصنف">🏷️ ملصق</button>` : ''}
        ${typeof openDeviceBulkTransferModal === 'function' ? `<button type="button" data-sku-transfer="${kAttr}" title="تحويل عدد من الصنف لمخزن تاني — الأقدم دخولاً الأول">🔁 تحويل</button>` : ''}
        <button type="button" data-sku-min="${kAttr}" title="تنبيه لما العدد يوصل لحد معيّن">🔔 حد أدنى</button>
        <button type="button" data-sku-toggle="${kAttr}">${open ? '▴ إخفاء' : '▾ الأجهزة'}</button>
      </div></td>
    </tr>`;
    if (open) {
      h += `<tr class="sku-units"><td colspan="10"><table class="units"><thead><tr>
          <th>#</th><th>IMEI</th><th>اللون</th><th>المكان</th><th>الباركود</th><th>التكلفة</th><th>سعر البيع</th><th>دخل في</th>
        </tr></thead><tbody>${g.units.map((u, i) => `<tr>
          <td>${i + 1}</td>
          <td dir="ltr" style="text-align:right">${esc(u.imei1 || '—')}</td>
          <td>${esc(u.color || '')}</td>
          <td>${esc(u.location || '')}</td>
          <td dir="ltr" style="text-align:right">${esc(u.short_code || '')}</td>
          <td>${money(u.purchase_cost || 0)}</td>
          <td>${money(u.expected_price || 0)}</td>
          <td>${esc(dateOnly(u.created_at))}</td>
        </tr>`).join('')}</tbody></table></td></tr>`;
    }
  }
  h += `</tbody></table><div class="sku-sub" style="padding:8px 12px;">${groups.length} صنف · ${totalUnits} جهاز</div>`;
  box.innerHTML = h;

  const byKey = new Map(groups.map(g => [g.key, g]));
  box.querySelectorAll('[data-sku-toggle]').forEach(b => b.addEventListener('click', () => {
    const k = b.getAttribute('data-sku-toggle');
    if (skuExpanded.has(k)) skuExpanded.delete(k); else skuExpanded.add(k);
    renderSkuGroups();
  }));
  box.querySelectorAll('[data-sku-select]').forEach(b => b.addEventListener('click', () => {
    const g = byKey.get(b.getAttribute('data-sku-select'));
    if (!g) return;
    const all = g.units.every(u => selectedDevices.has(u.id));
    g.units.forEach(u => { if (all) selectedDevices.delete(u.id); else selectedDevices.add(u.id); });
    if (typeof updateDeviceSelectionUI === 'function') updateDeviceSelectionUI();
    renderSkuGroups();
  }));
  // 🔁 تحويل عدد من الصنف (م6): الأقدم دخولاً (g.units مترتبة FIFO) → نفس مودال التحويل
  box.querySelectorAll('[data-sku-transfer]').forEach(b => b.addEventListener('click', async () => {
    const g = byKey.get(b.getAttribute('data-sku-transfer'));
    if (!g) return;
    const n = await askSkuTransferCount(g.units.length);
    if (!n) return;
    selectedDevices.clear();
    g.units.slice(0, n).forEach(u => selectedDevices.add(u.id));
    if (typeof updateDeviceSelectionUI === 'function') updateDeviceSelectionUI();
    renderSkuGroups();
    if (typeof openDeviceBulkTransferModal === 'function') openDeviceBulkTransferModal();
  }));
  box.querySelectorAll('[data-sku-min]').forEach(b => b.addEventListener('click', async () => {
    const g = byKey.get(b.getAttribute('data-sku-min'));
    if (!g) return;
    const m = skuMetaCache.get(g.key) || {};
    const name = [m.type || g.latest.type, m.model || g.latest.model, m.storage || g.latest.storage].filter(Boolean).join(' ');
    const st = deviceMinStatus.get(g.key);
    const n = await askDeviceMinStock(name, st ? st.min : 0, st ? st.count : g.units.length);
    if (n === null) return;
    try {
      const res = await fetch('elos-db://inventory-min-stock', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sku_key: g.key, min_qty: n })
      });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(d.error || 'تعذّر الحفظ');
      if (typeof showToast === 'function') showToast(n > 0 ? `🔔 هيطلع تنبيه لما ${name} يوصل ${n} أو أقل` : `اتشال الحد الأدنى من ${name}`, 'success');
      renderSkuGroups();
    } catch (e) {
      if (typeof showToast === 'function') showToast(e.message, 'error');
    }
  }));
  box.querySelectorAll('[data-sku-label]').forEach(b => b.addEventListener('click', async () => {
    const g = byKey.get(b.getAttribute('data-sku-label'));
    const m = g && skuMetaCache.get(g.key);
    if (!m || typeof BarcodeGenerator === 'undefined' || !BarcodeGenerator.printSkuLabels) return;
    await BarcodeGenerator.printSkuLabels([{ ...m, count: g.units.length, price: Number(g.latest.expected_price) || 0 }]);
  }));
}

function renderTable() {
  const tbody = document.getElementById("rows");
  const empty = document.getElementById("empty");
  const resCount = document.getElementById("resCount");
  
  // Add fade-in animation CSS if not exists
  if (!document.getElementById('table-animations')) {
    const style = document.createElement('style');
    style.id = 'table-animations';
    style.textContent = `
      @keyframes fadeIn {
        from { opacity: 0; transform: translateY(10px); }
        to { opacity: 1; transform: translateY(0); }
      }
    `;
    document.head.appendChild(style);
  }
  
  if (filteredList.length === 0) {
    tbody.innerHTML = '';
    empty.style.display = 'flex';
    updatePaginationUI(0);
  } else {
    empty.style.display = 'none';
    
    // Apply pagination
    totalDevices = filteredList.length;
    let devicesToShow = filteredList;
    
    if (!viewingAll) {
      const start = (currentPage - 1) * rowsPerPage;
      const end = start + rowsPerPage;
      devicesToShow = filteredList.slice(start, end);
    }
    
    tbody.innerHTML = devicesToShow.map((row, i) => rowHtml(row, i)).join("");

    // Update pagination UI
    updatePaginationUI(totalDevices);

    // ✅ تهيئة Event Delegation مرة واحدة فقط (بدلاً من إضافة listeners في كل render)
    initEventDelegation();

    // ✅ إضافة cursor pointer للصفوف (CSS فقط، بدون listeners)
    tbody.querySelectorAll("tr").forEach((row) => {
      row.style.cursor = 'pointer';
    });

    // lucide بترسم الأيقونات مرة واحدة عند التحميل — أي <i data-lucide>
    // بيتحقن بعد كده لازم يتعمله render تاني وإلا يفضل عنصر فاضي.
    try { window.lucide?.createIcons?.(); } catch (e) { /* الأيقونة مش سبب لكسر الجدول */ }
  }

  resCount.textContent = filteredList.length.toLocaleString();
}

// ═════════════════════════════════════

// 📋 DEVICE DETAILS MODAL
// ═════════════════════════════════════

function openInventoryDeviceModal(device) {
  if (!device) {
    showToast('لم يتم العثور على الجهاز', 'error');
    return;
  }

  const detailContent = document.getElementById('detailContent');

  // Extract brand from model
  let displayType = device.type || "—";
  let displayModel = device.model || "—";

  const brands = ['Apple', 'Samsung', 'Oppo', 'Realme', 'Vivo', 'Xiaomi', 'Nokia'];
  for (const brand of brands) {
    if (displayModel && displayModel.startsWith(brand + ' ')) {
      displayType = brand;
      break;
    }
  }

  // ✅ استخدام type مباشرة لو موجود ومش محدد من الموديل
  if (device.type && !displayType) {
    displayType = device.type;
  }

  // Status text and colors
  const statusText = {
    'in_stock': '✅ متوفر في المخزن',
    'sold': '🔴 مباع',
    'reserved': '🟡 محجوز',
    'returned': '🔄 مرتجع',
    'scrapped': '❌ خردة'
  };
  
  const statusColors = {
    'in_stock': 'var(--success)',
    'sold': 'var(--danger)',
    'reserved': 'var(--warning)',
    'returned': 'var(--cyan)',
    'scrapped': 'var(--text-secondary)'
  };

  // Build battery info from device field directly (only for Apple devices)
  let batteryHTML = '';
  const batteryValue = device.battery_health;
  const isAppleDevice = displayType === 'Apple' || device.type === 'Apple';
  
  if (isAppleDevice && batteryValue !== null && batteryValue !== undefined && batteryValue !== '') {
    const batteryNum = Number(batteryValue);
    if (!isNaN(batteryNum) && batteryNum > 0) {
      let color = '#ef4444';
      if (batteryNum >= 80) color = '#10b981';
      else if (batteryNum >= 60) color = '#f59e0b';

      batteryHTML = `
        <div class="info-row">
          <span class="info-label">🔋 صحة البطارية:</span>
          <span class="info-value" style="color: ${color};">${batteryNum}%</span>
        </div>
      `;
    }
  }
  // 🔁 دورات الشحن (M187) — صف جنب البطارية (أبل المستعمل بس)
  const cyclesNum = (device.battery_cycles === null || device.battery_cycles === undefined || device.battery_cycles === '') ? NaN : Number(device.battery_cycles);
  if (isAppleDevice && Number.isFinite(cyclesNum) && cyclesNum > 0) {
    batteryHTML += `
        <div class="info-row">
          <span class="info-label">🔁 دورات الشحن:</span>
          <span class="info-value">${Math.round(cyclesNum)}</span>
        </div>
      `;
  }

  // Build box info from device field directly
  let hasBox = false;
  if (typeof device.has_box === 'boolean') {
    hasBox = device.has_box;
  } else if (typeof device.has_box === 'number') {
    hasBox = device.has_box === 1;
  } else if (typeof device.has_box === 'string') {
    hasBox = device.has_box === 'true' || device.has_box === '1';
  }

  const boxStatus = hasBox ? '✓ مع كرتونة' : '✗ بدون كرتونة';
  const boxColor = hasBox ? '#10b981' : '#8b93a6';

  // المصدر: الكود + اسم المورد/الزبون (translateDeviceSource بيلمّهم)
  const sourceName = device.source || device.source_name || '—';
  const sourceDisplay = (typeof window.deviceSourceLabel === 'function'
    ? window.deviceSourceLabel(device.source, { icon: true, name: device.source_name })
    : sourceName) || '—';

  // Storage
  const storage = device.storage || device.capacity || '—';

  // Notes - clean user notes
  const notes = device.notes || '';

  // Purchase / created date
  let dateDisplay = '—';
  if (device.purchase_date) {
    try {
      dateDisplay = new Date(device.purchase_date).toLocaleDateString('ar-EG-u-nu-latn', {
        year: 'numeric',
        month: 'long',
        day: 'numeric'
      });
    } catch (e) {
      dateDisplay = device.purchase_date;
    }
  } else if (device.created_at) {
    try {
      dateDisplay = new Date(device.created_at).toLocaleDateString('ar-EG-u-nu-latn', {
        year: 'numeric',
        month: 'long',
        day: 'numeric'
      });
    } catch (e) {
      dateDisplay = device.created_at;
    }
  }

  const cost = Number(device.purchase_cost || device.cost || 0);
  const expected = Number(device.expected_price || device.price || 0);
  const ntraTax = Number(device.ntra_tax || 0);
  const margin = expected - cost; // الهامش من غير الضريبة
  const marginPct = cost > 0 ? ((margin / cost) * 100).toFixed(1) : 0;

  // Build NTRA tax HTML (only show if tax exists)
  let ntraTaxHTML = '';
  if (ntraTax > 0) {
    ntraTaxHTML = `
      <div class="info-row">
        <span class="info-label">🏛️ ضريبة NTRA:</span>
        <span class="info-value" style="color: var(--warning);">${window.fmtMoney(ntraTax, { abbrev: false })}</span>
      </div>
    `;
  }

  // تحديد اسم المخزن
  let warehouseDisplayName = 'مخزن الأجهزة الرئيسي';
  let warehouseIcon = '📦';
  if (device.warehouse_display_name) {
    warehouseDisplayName = device.warehouse_display_name;
    warehouseIcon = device.warehouse_icon || '📦';
  } else if (device.warehouse_name) {
    warehouseDisplayName = device.warehouse_name;
    warehouseIcon = device.warehouse_icon || '📦';
  } else if (device.warehouse_id) {
    warehouseDisplayName = 'مخزن تخزيني';
  }

  // 🧵 نشاط الخياطة: مسلسل بدل IMEI، وخانات الماكينة بدل السعة/الرام
  const _mach = window.ELOS_INDUSTRY && ELOS_INDUSTRY.has('machineCategory');
  const _machRow = (label, v) => v ? `
      <div class="info-row">
        <span class="info-label">${label}</span>
        <span class="info-value">${escapeHtml(String(v))}</span>
      </div>` : '';
  const machineSpecsHTML = _mach
    ? (window.ELOS_INDUSTRY.MACHINE_FIELDS || []).map(f => _machRow(f.label + ':', device[f.key])).join('')
    : '';

  detailContent.innerHTML = `
    <div class="detail-section">
      <div class="detail-section-title">${_mach ? '🧵 معلومات الماكينة' : '📱 معلومات الجهاز'}</div>

      <div class="info-row">
        <span class="info-label">رقم التعريف:</span>
        <span class="info-value" style="color: var(--accent);">#${device.id}</span>
      </div>

      <div class="info-row">
        <span class="info-label">${_mach ? 'رقم المسلسل:' : 'IMEI 1:'}</span>
        <span class="info-value" style="font-family: monospace; color: var(--cyan);">${device.imei1 || device.imei_1 || '—'}</span>
      </div>

      <div class="info-row">
        <span class="info-label">${_mach ? 'مسلسل 2:' : 'IMEI 2:'}</span>
        <span class="info-value" style="font-family: monospace; color: var(--cyan);">${device.imei2 || device.imei_2 || '—'}</span>
      </div>

      <div class="info-row">
        <span class="info-label">الحالة:</span>
        <span class="info-value" style="color: ${statusColors[device.status]};">${statusText[device.status] || device.status}</span>
      </div>

      <div class="info-row">
        <span class="info-label">📍 المخزن:</span>
        <span class="info-value" style="color: var(--purple); font-weight: 600;">${warehouseIcon} ${warehouseDisplayName}</span>
      </div>

      ${device.location ? `<div class="info-row">
        <span class="info-label">🗂️ المكان في المحل:</span>
        <span class="info-value">${escapeHtml(device.location)}</span>
      </div>` : ''}
    </div>
    
    <div class="detail-section">
      <div class="detail-section-title">📋 المواصفات</div>
      
      <div class="info-row">
        <span class="info-label">النوع:</span>
        <span class="info-value">${displayType}</span>
      </div>
      
      <div class="info-row">
        <span class="info-label">الموديل:</span>
        <span class="info-value">${displayModel}</span>
      </div>
      
 ${_mach ? machineSpecsHTML : `
      <div class="info-row">
        <span class="info-label">السعة:</span>
        <span class="info-value">${storage}</span>
      </div>`}
      
      <div class="info-row">
        <span class="info-label">اللون:</span>
        <span class="info-value">${escapeHtml(device.color || 'غير محدد')}</span>
      </div>

      ${!isAppleDevice && device.ram ? `
      <div class="info-row">
        <span class="info-label">💾 الرام:</span>
        <span class="info-value" style="color: var(--purple);">${escapeHtml(device.ram)}</span>
      </div>
      ` : ''}

      <div class="info-row">
        <span class="info-label">الحالة العامة:</span>
        <span class="info-value">${getConditionLabel(device.condition)}</span>
      </div>

      ${batteryHTML}
      
      <div class="info-row">
        <span class="info-label">الكرتونة:</span>
        <span class="info-value" style="color: ${boxColor};">${boxStatus}</span>
      </div>
    </div>
    
    <div class="detail-section">
      <div class="detail-section-title">💰 الأسعار والتكلفة</div>
      
      <div class="info-row">
        <span class="info-label">التكلفة:</span>
        <span class="info-value" style="color: var(--danger);">${window.fmtMoney(cost, { abbrev: false })}</span>
      </div>
      
      ${ntraTaxHTML}
      
      <div class="info-row">
        <span class="info-label">السعر المتوقع:</span>
        <span class="info-value" style="color: var(--success);">${window.fmtMoney(expected, { abbrev: false })}</span>
      </div>
      
      <div class="info-row">
        <span class="info-label">الهامش:</span>
        <span class="info-value" style="color: ${margin >= 0 ? 'var(--success)' : 'var(--danger)'};">
          ${window.fmtMoney(margin, { abbrev: false })} (${marginPct}%)
        </span>
      </div>
    </div>
    
    <div class="detail-section">
      <div class="detail-section-title">ℹ️ معلومات إضافية</div>
      
      <div class="info-row">
        <span class="info-label">المصدر:</span>
        <span class="info-value" style="color: var(--cyan);">${sourceDisplay}</span>
      </div>

      <div class="info-row">
        <span class="info-label">تاريخ الإضافة:</span>
        <span class="info-value">${dateDisplay}</span>
      </div>

      ${notes ? `
      <div class="info-row" style="margin-top: 12px; padding-top: 12px; border-top: 1px solid var(--border); flex-direction: column; align-items: flex-start;">
        <span class="info-label" style="margin-bottom: 8px;">ملاحظات:</span>
        <span class="info-value" style="color: var(--text-secondary); font-size: 13px; line-height: 1.6; white-space: pre-wrap;">
          ${notes}
        </span>
      </div>
      ` : ''}
    </div>

    <!-- 📜 تاريخ الجهاز — بيتحمّل من السيرفر بعد فتح المودال -->
    <div class="detail-section" id="deviceHistorySection">
      <div class="detail-section-title">📜 تاريخ الجهاز</div>
      <div id="deviceHistoryBody" style="color: var(--text-secondary); font-size: 13px; padding: 6px 0;">
        ⏳ جاري تحميل تاريخ الجهاز…
      </div>
    </div>

    <!-- Barcode Print Button -->
    <div style="margin-top: 20px; padding-top: 15px; border-top: 1px solid var(--border); text-align: center;">
      <button id="btnPrintDeviceBarcode" style="
        display: inline-flex;
        align-items: center;
        gap: 8px;
        padding: 12px 24px;
        background: linear-gradient(135deg, #8b5cf6, #7c3aed);
        color: white;
        border: none;
        border-radius: 8px;
        font-size: 15px;
        font-weight: 600;
        cursor: pointer;
        font-family: 'Cairo', sans-serif;
        transition: all 0.2s ease;
      " onmouseover="this.style.background='linear-gradient(135deg, #7c3aed, #6d28d9)'; this.style.transform='translateY(-2px)';"
         onmouseout="this.style.background='linear-gradient(135deg, #8b5cf6, #7c3aed)'; this.style.transform='translateY(0)';">
        🏷️ طباعة باركود
      </button>
    </div>
  `;

  document.getElementById('detailModal').style.display = 'flex';

  // 📜 تحميل تاريخ الجهاز (شراء/بيع/تحويلات/تلف) بعد ما المودال يفتح
  loadDeviceHistory(device.id);

  // Add barcode print button event
  document.getElementById('btnPrintDeviceBarcode').onclick = () => {
    // ✅ استخدام modal المعاينة أولاً - يعرض الخيارات قبل الطباعة
    // Priority 1: BarcodeGenerator.showBarcodePreviewModal (من barcode-generator.js)
    // ✅ التحقق من وجود BarcodeGenerator.showBarcodePreviewModal
    Logger.log('[PRINT] Checking BarcodeGenerator:', typeof window.BarcodeGenerator);
    Logger.log('[PRINT] showBarcodePreviewModal:', typeof (window.BarcodeGenerator?.showBarcodePreviewModal));
    
    if (window.BarcodeGenerator && typeof window.BarcodeGenerator.showBarcodePreviewModal === 'function') {
      try {
        // ✅ استخدام barcode أو code أولاً (لضمان استخدام القيمة الكاملة مثل 10277)
        // ثم نستخدم short_code فقط إذا لم يكن barcode أو code موجودين
        const barcodeCode = device.barcode || device.code || device.short_code;
        // ✅ V24.15: أولوية لـ short_code (4 أرقام) للقراءة السريعة بالاسكانر
        const deviceData = {
          ...device,
          short_code: device.short_code || device.barcode || device.code,
          barcode: device.short_code || device.barcode || device.code, // استخدام short_code أولاً
          code: device.short_code || device.code || device.barcode
        };
        
        Logger.log('[PRINT] ✅ Calling showBarcodePreviewModal with device:', device.id, device.model);
        Logger.log('[PRINT] Device barcode fields:', { 
          barcode: device.barcode, 
          code: device.code, 
          short_code: device.short_code,
          final_barcode: deviceData.barcode 
        });
        
        // ✅ استدعاء modal المعاينة الذي يسمح باختيار:
        // - نوع الملصق (عادي/مقسوم)
        // - إظهار السعر أم لا
        // - عدد النسخ
        // ثم يطبع بعد اختيار الإعدادات
        window.BarcodeGenerator.showBarcodePreviewModal(deviceData, 'device');
        Logger.log('[PRINT] ✅ showBarcodePreviewModal called successfully');
        return;
      } catch (error) {
        Logger.error('[PRINT] ❌ Error opening preview modal:', error);
        Logger.error('[PRINT] Error stack:', error.stack);
        showToast('خطأ في فتح نافذة المعاينة: ' + error.message, 'error');
      }
    } else {
      Logger.warn('[PRINT] ⚠️ BarcodeGenerator.showBarcodePreviewModal not available');
      Logger.warn('[PRINT] BarcodeGenerator type:', typeof window.BarcodeGenerator);
      if (window.BarcodeGenerator) {
        Logger.warn('[PRINT] Available methods:', Object.keys(window.BarcodeGenerator));
      }
    }
    
    // Fallback: استخدام BarcodeService.printBarcodes مباشرة (ليس مفضل)
    if (typeof BarcodeService !== 'undefined') {
      Logger.warn('[PRINT] ⚠️ Using BarcodeService.printBarcodes directly (preview modal not available)');
      BarcodeService.printBarcodes(device, {
        type: 'device',
        labelType: 'single',
        copies: 1,
        showPrice: true
      });
    } else {
      showToast('مكتبة الباركود غير متاحة', 'error');
    }
  };
}

function showDeviceDetails(deviceId) {
  const device = currentList.find(d => d.id === deviceId);
  if (!device) {
    showToast('لم يتم العثور على الجهاز', 'error');
    return;
  }
  openInventoryDeviceModal(device);
}

document.getElementById('btnCloseDetail').addEventListener('click', () => {
  document.getElementById('detailModal').style.display = 'none';
});

window.openInventoryDeviceModal = openInventoryDeviceModal;

// ═════════════════════════════════════
// 🔄 MAIN RENDER FUNCTION
// ═════════════════════════════════════
async function render() {

  try {
    showLoading();
    
    currentList = await fetchInventory();
    filteredList = [...currentList];

    // 💾 تحديث خيارات فلتر الرام من القيم الموجودة فعلاً
    populateRamFilter();

    // استرجاع آخر فلاتر — بعد populateRamFilter عشان القيمة المحفوظة
    // تلاقي الـoption بتاعها. مرة واحدة في الجلسة، وبنعيد الفلترة بعدها.
    if (!window.__devFiltersRestored) {
      window.__devFiltersRestored = true;
      const restored = window.bindFilterMemory?.('devices',
        ['qText', 'qImei', 'fType', 'fRam', 'fCondition', 'fStatus'],
        null, window.__whPageWarehouseId);
      if (restored) applyFilters();
    }

    // Calculate KPIs from loaded data (fallback if backend stats fail)
    try {
      const stats = await fetchInventoryStats();

      setInventoryKpis(stats.count, stats.totalCost, stats.totalExpectedPrice);
    } catch (statsError) {
      Logger.warn('[RENDER] Backend stats failed, using frontend calculation:', statsError);

      // Fallback: calculate from current data
      const count = currentList.length;
      const totalCost = currentList.reduce((sum, item) => sum + Number(item.purchase_cost || 0), 0);
      const totalAsk = currentList.reduce((sum, item) => sum + Number(item.expected_price || 0), 0);

      setInventoryKpis(count, totalCost, totalAsk);
    }

    applyFilters();

    // Use count from backend stats (more accurate)
    const kCount = document.getElementById('kCount');
    const displayCount = kCount ? parseInt(kCount.textContent.replace(/,/g, '')) : filteredList.length;

    // إظهار Toast فوراً بدون تأخير - في SPA mode نستخدم toast أخف
    if (!window.isSpaMode) {
      if (displayCount === 0) {
        showToast('لا توجد أجهزة في المخزون', 'info', 2000);
      } else {
        showToast(`📦 ${displayCount.toLocaleString()} جهاز`, 'success', 1500);
      }
    }
  } catch (error) {
    Logger.error('Render error:', error);
    showToast('حدث خطأ أثناء تحميل البيانات: ' + error.message, 'error');
    currentList = [];
    filteredList = [];
    renderTable();
  } finally {
    hideLoading();
  }
}

// ═════════════════════════════════════
// ➕ ADD DEVICE MODAL - Enhanced Logic
// ═════════════════════════════════════

// Handle Type Selection (show custom type field if "Other" is selected)
// Toggle RAM/Battery fields based on device type
window.toggleAddDeviceFields = function() {
  const typeValue = document.getElementById("addType").value;
  const customTypeField = document.getElementById("customTypeField");
  const batteryField = document.getElementById("addBatteryField");
  const ramField = document.getElementById("addRamField");
  const customTypeInput = document.getElementById("addCustomType");
  const batteryInput = document.getElementById("addBattery");
  const ramInput = document.getElementById("addRam");

  // Optional "Other" type handling – only if the extra field exists
  if (customTypeField) {
    if (typeValue === "Other") {
      customTypeField.style.display = "block";
    } else {
      customTypeField.style.display = "none";
      if (customTypeInput) customTypeInput.value = "";
    }
  }

  // Apple: Show battery, Hide RAM — توافق: أيفون/أبل = بطارية 100% افتراضياً
  if (typeValue === "Apple") {
    if (batteryField) batteryField.style.display = "block";
    if (ramField) ramField.style.display = "none";
    if (ramInput) ramInput.value = "";
    if (batteryInput) batteryInput.value = "100";
  } else {
    if (batteryField) {
      batteryField.style.display = "none";
      if (batteryInput) batteryInput.value = "";
    }
    if (ramField) ramField.style.display = "block";
  }
  invSyncCyclesField("addType", "addCondition", "addCyclesField", "addCycles");
};

// 🔁 دورات الشحن (M187) — الخانة بتظهر لأبل + حالة غير «جديد» بس، ولو اتخفت
//    بتتمسح. مالهاش افتراضي ولا إجبارية (نفس قاعدة السيرفر في db/battery-cycles.js).
//    منفصلة عن toggle*DeviceFields عشان تغيير الحالة مايرجّعش البطارية 100.
function invSyncCyclesField(typeId, condId, fieldId, inputId) {
  const type = document.getElementById(typeId)?.value || '';
  const cond = document.getElementById(condId)?.value || 'used';
  const show = type === 'Apple' && cond !== 'new';
  const field = document.getElementById(fieldId);
  const input = document.getElementById(inputId);
  if (field) field.style.display = show ? (field.classList.contains('bulk-form-group') ? '' : 'block') : 'none';
  if (!show && input) input.value = '';
  return show;
}
window.invSyncCyclesField = invSyncCyclesField;
document.getElementById("addCondition")?.addEventListener("change", () =>
  invSyncCyclesField("addType", "addCondition", "addCyclesField", "addCycles"));

document.getElementById("addType").addEventListener("change", window.toggleAddDeviceFields);

// توافق: عند اختيار "جديد" → مع كرتونة افتراضياً
const addConditionEl = document.getElementById("addCondition");
if (addConditionEl) {
  addConditionEl.addEventListener("change", function() {
    const addBox = document.getElementById("addBox");
    if (addBox && this.value === "new") addBox.value = "with_box";
  });
}

// Handle Source Type Selection
document.getElementById("addSourceType").addEventListener("change", async (e) => {
  const customerField = document.getElementById("customerSourceField");
  const supplierField = document.getElementById("supplierSourceField");
  const customField = document.getElementById("customSourceField");
  
  // Hide all fields first
  customerField.style.display = "none";
  supplierField.style.display = "none";
  customField.style.display = "none";
  
  if (e.target.value === "customer") {
    customerField.style.display = "block";
    await loadCustomers();
  } else if (e.target.value === "supplier") {
    supplierField.style.display = "block";
    await loadSuppliers();
  } else if (e.target.value === "custom") {
    customField.style.display = "block";
  }
});

// Load Customers List
async function loadCustomers() {
  const select = document.getElementById("addCustomerSource");
  select.innerHTML = '<option value="">-- جاري التحميل... --</option>';
  
  try {
    const res = await fetch("elos-db://clients"); // تغيير من customers إلى clients
    if (!res.ok) {
      // If clients endpoint doesn't exist, show custom input
      select.innerHTML = '<option value="">غير متوفر - استخدم الكتابة اليدوية</option>';
      showToast("قائمة العملاء غير متوفرة حالياً. استخدم الكتابة اليدوية بدلاً من ذلك", "info", 4000);
      
      // Auto switch to custom input
      setTimeout(() => {
        document.getElementById("addSourceType").value = "custom";
        document.getElementById("customerSourceField").style.display = "none";
        document.getElementById("customSourceField").style.display = "block";
      }, 500);
      return;
    }
    
    const customers = await res.json();
    select.innerHTML = '<option value="">-- اختر عميل --</option>';
    
    if (!customers || customers.length === 0) {
      select.innerHTML += '<option value="">لا يوجد عملاء</option>';
      return;
    }
    
    customers.forEach(customer => {
      const option = document.createElement("option");
      option.value = customer.name;
      option.textContent = `${customer.name} ${customer.phone ? '(' + customer.phone + ')' : ''}`;
      select.appendChild(option);
    });
  } catch (error) {
    Logger.error("Error loading customers:", error);
    select.innerHTML = '<option value="">غير متوفر - استخدم الكتابة اليدوية</option>';
    
    // Auto switch to custom input
    setTimeout(() => {
      document.getElementById("addSourceType").value = "custom";
      document.getElementById("customerSourceField").style.display = "none";
      document.getElementById("customSourceField").style.display = "block";
    }, 500);
  }
}

// Load Suppliers List
async function loadSuppliers() {
  const select = document.getElementById("addSupplierSource");
  select.innerHTML = '<option value="">-- جاري التحميل... --</option>';
  
  try {
    const res = await fetch("elos-db://suppliers");
    if (!res.ok) {
      // If suppliers endpoint doesn't exist, show custom input
      select.innerHTML = '<option value="">غير متوفر - استخدم الكتابة اليدوية</option>';
      showToast("قائمة الموردين غير متوفرة حالياً. استخدم الكتابة اليدوية بدلاً من ذلك", "info", 4000);
      
      // Auto switch to custom input
      setTimeout(() => {
        document.getElementById("addSourceType").value = "custom";
        document.getElementById("supplierSourceField").style.display = "none";
        document.getElementById("customSourceField").style.display = "block";
      }, 500);
      return;
    }
    
    const suppliers = await res.json();
    select.innerHTML = '<option value="">-- اختر مورد --</option>';
    
    if (!suppliers || suppliers.length === 0) {
      select.innerHTML += '<option value="">لا يوجد موردين</option>';
      return;
    }
    
    suppliers.forEach(supplier => {
      const option = document.createElement("option");
      option.value = supplier.name;
      // 🔗 الـID في data-id عشان نربط الجهاز بالمورد نفسه (القيمة فضلت الاسم
      //    عشان الكود القديم اللي بيقرا .value ما يتكسرش)
      option.dataset.id = supplier.id;
      option.textContent = `${supplier.name} ${supplier.contact ? '(' + supplier.contact + ')' : ''}`;
      select.appendChild(option);
    });
  } catch (error) {
    Logger.error("Error loading suppliers:", error);
    select.innerHTML = '<option value="">غير متوفر - استخدم الكتابة اليدوية</option>';
    
    // Auto switch to custom input
    setTimeout(() => {
      document.getElementById("addSourceType").value = "custom";
      document.getElementById("supplierSourceField").style.display = "none";
      document.getElementById("customSourceField").style.display = "block";
    }, 500);
  }
}

document.getElementById("openAddModal").addEventListener("click", () => {
  // Reset form safely (handle optional fields)
  const addType = document.getElementById("addType");
  const customTypeField = document.getElementById("customTypeField");
  const customTypeInput = document.getElementById("addCustomType");
  const batteryField = document.getElementById("addBatteryField");
  const ramField = document.getElementById("addRamField");

  if (addType) addType.value = "";

  if (customTypeField) customTypeField.style.display = "none";
  if (customTypeInput) customTypeInput.value = "";

  const addSourceType = document.getElementById("addSourceType");
  if (addSourceType) addSourceType.value = "";

  const customerSourceField = document.getElementById("customerSourceField");
  const supplierSourceField = document.getElementById("supplierSourceField");
  const customSourceField = document.getElementById("customSourceField");

  if (customerSourceField) customerSourceField.style.display = "none";
  if (supplierSourceField) supplierSourceField.style.display = "none";
  if (customSourceField) customSourceField.style.display = "none";

  const addModel = document.getElementById("addModel");
  const addStorage = document.getElementById("addStorage");
  const addCondition = document.getElementById("addCondition");

  if (addModel) addModel.value = "";
  if (addStorage) addStorage.value = "";
  // 💾 إخفاء وتنضيف خانة السعة اليدوية («أخرى...»)
  const addStorageCustom = document.getElementById("addStorageCustom");
  if (addStorageCustom) { addStorageCustom.value = ""; addStorageCustom.style.display = "none"; }
  if (addCondition) addCondition.value = "used";

  // Reset RAM & Battery fields - both hidden initially
  if (batteryField) batteryField.style.display = "none";
  if (ramField) ramField.style.display = "block"; // RAM visible by default (non-Apple)
  const addBattery = document.getElementById("addBattery");
  const addRam = document.getElementById("addRam");
  if (addBattery) addBattery.value = "";
  if (addRam) addRam.value = "";
  invSyncCyclesField("addType", "addCondition", "addCyclesField", "addCycles");

  const addBox = document.getElementById("addBox");
  if (addBox) addBox.value = "with_box";

  const addImei1 = document.getElementById("addImei1");
  const addImei2 = document.getElementById("addImei2");
  const addCost = document.getElementById("addCost");
  const addPrice = document.getElementById("addPrice");
  const addWholesale = document.getElementById("addWholesale");
  const addNotes = document.getElementById("addNotes");
  const addNtraTax = document.getElementById("addNtraTax");
  const addColor = document.getElementById("addColor");

  if (addImei1) addImei1.value = "";
  if (addImei2) addImei2.value = "";
  if (addCost) addCost.value = "";
  if (addPrice) addPrice.value = "";
  if (addPrice && window.ElosAutoPrice) window.ElosAutoPrice.clear(addPrice);
  if (addWholesale) addWholesale.value = "";
  if (addNotes) addNotes.value = "";
  const addLocation = document.getElementById("addLocation");
  if (addLocation) addLocation.value = "";
  window.ElosItemLocation?.fill('addLocationList', 'devices');
  if (addNtraTax) addNtraTax.value = "";
  if (addColor) addColor.value = "";

  // 📊 إعادة تعيين حقل الباركود
  const barcodeAutoRadio = document.querySelector('input[name="addBarcodeType"][value="auto"]');
  if (barcodeAutoRadio) barcodeAutoRadio.checked = true;
  const addBarcodeManualField = document.getElementById('addBarcodeManualField');
  if (addBarcodeManualField) addBarcodeManualField.style.display = 'none';
  const addBarcode = document.getElementById('addBarcode');
  if (addBarcode) addBarcode.value = '';

  const addModal = document.getElementById("addModal");
  if (addModal) {
    addModal.style.display = "flex";
  }

  // Focus on type selection (if available)
  if (addType) {
    setTimeout(() => {
      addType.focus();
    }, 100);
  }
});

document.getElementById("btnCancelAdd").addEventListener("click", () => {
  document.getElementById("addModal").style.display = "none";
});

// Close modal on outside click
window.addEventListener("click", (e) => {
  const addModal = document.getElementById("addModal");
  const detailModal = document.getElementById("detailModal");
  
  if (e.target === addModal) {
    addModal.style.display = "none";
  }
  if (e.target === detailModal) {
    detailModal.style.display = "none";
  }
});

// متغير لمنع الضغط المتكرر على زر الإضافة
let isAddingDevice = false;

document.getElementById("btnConfirmAdd").addEventListener("click", async () => {
  // حماية ضد الضغط المتكرر
  if (isLoading || isAddingDevice) return;
  isAddingDevice = true;

  // Disable the button immediately
  const addBtn = document.getElementById("btnConfirmAdd");
  if (addBtn) addBtn.disabled = true;

  try {
    await handleAddDevice();
  } finally {
    isAddingDevice = false;
    if (addBtn) addBtn.disabled = false;
  }
});

async function handleAddDevice() {
  // Get device type
  let deviceType = document.getElementById("addType").value;
  let deviceBrand = deviceType; // Store original brand

  console.log('[ADD] Device type selected:', deviceType);

  if (deviceType === "Other") {
    const customTypeEl = document.getElementById("addCustomType");
    deviceBrand = customTypeEl ? customTypeEl.value.trim() : '';
    console.log('[ADD] Custom type value:', deviceBrand);
  }

  // ✅ استخدام اسم الشركة مباشرة (Apple, Samsung, etc.)
  let dbType = deviceBrand || deviceType;
  console.log('[ADD] Final dbType:', dbType);

  // 🏷️ المصدر: كود ثابت (source) + اسم المورد/الزبون (source_name) منفصلين.
  //    قبل كده الاسم كان بيتحفظ في source نفسه فمكانش ينفع تفرّق بين جهاز
  //    اتضاف يدوي وجهاز جه بفاتورة مشتريات.
  let sourceName = "";
  let sourceCode = "manual";
  let supplierId = null;
  const sourceType = document.getElementById("addSourceType").value;
  if (sourceType === "customer") {
    sourceName = document.getElementById("addCustomerSource").value;
    sourceCode = "customer";
  } else if (sourceType === "supplier") {
    const supSel = document.getElementById("addSupplierSource");
    sourceName = supSel.value; // القيمة هي اسم المورد
    sourceCode = "supplier";
    // 🔗 الـID من data-id — الربط الفعلي بالمورد
    const opt = supSel.options[supSel.selectedIndex];
    const rawId = (opt && opt.dataset && opt.dataset.id) || '';
    if (/^\d+$/.test(String(rawId))) supplierId = Number(rawId);
  } else if (sourceType === "custom") {
    sourceName = document.getElementById("addCustomSource").value.trim();
    sourceCode = "manual";
  }
  
  // Build model with brand prefix if needed
  let modelValue = document.getElementById("addModel").value.trim();
  
  // If not Apple, prepend brand to model for clarity
  if (deviceType !== "Apple" && deviceType !== "Other" && deviceBrand && !modelValue.toLowerCase().includes(deviceBrand.toLowerCase())) {
    modelValue = `${deviceBrand} ${modelValue}`;
  } else if (deviceType === "Other" && deviceBrand) {
    modelValue = `${deviceBrand} ${modelValue}`;
  }
  
  // Get battery health for Apple devices
  let batteryHealth = null;
  const batteryInput = document.getElementById("addBattery");
  if (deviceType === "Apple") {
    const batteryVal = batteryInput ? batteryInput.value.trim() : "";
    if (!batteryVal) {
      showToast('رجاء إدخال نسبة البطارية لأجهزة Apple', 'warning');
      if (batteryInput) batteryInput.focus();
      return;
    }
    const batteryNum = Number(batteryVal);
    if (isNaN(batteryNum) || batteryNum <= 0 || batteryNum > 100) {
      showToast('قيمة البطارية يجب أن تكون بين 1 و 100', 'warning');
      if (batteryInput) batteryInput.focus();
      return;
    }
    batteryHealth = batteryNum;
  }

  // Get user notes (just the notes, no metadata)
  const userNotes = document.getElementById("addNotes").value.trim();

  // Build payload - send clean data to DB
  // Check if we're in a storage warehouse context
  const currentWarehouseId = localStorage.getItem('currentWarehouseId');
  const isStorageWarehouse = localStorage.getItem('isStorageWarehouse') === 'true';
  
  // Only set warehouse_id if we're in a storage warehouse context
  let warehouseIdValue = null;
  if (isStorageWarehouse && currentWarehouseId) {
    warehouseIdValue = parseInt(currentWarehouseId);
    console.log('[ADD] ✅ Adding device to storage warehouse:', warehouseIdValue);
  } else {
    console.log('[ADD] ℹ️ Not in storage warehouse context. warehouse_id will be null');
  }

  // 📊 تحديد الباركود (تلقائي أو يدوي)
  const barcodeType = document.querySelector('input[name="addBarcodeType"]:checked')?.value || 'auto';
  const manualBarcode = document.getElementById("addBarcode")?.value.trim() || '';

  const payload = {
    type: dbType, // Use iPhone or Android for DB
    source: sourceCode,        // كود المصدر (manual / customer / supplier)
    source_name: sourceName,   // اسم المورد أو الزبون
    supplier_id: supplierId,   // ربط فعلي بالمورد لو اتاختار من القايمة
    model: modelValue, // Model now includes brand
    storage: getStorageValue("addStorage", "addStorageCustom"),
    ram: document.getElementById("addRam").value.trim(),
    color: document.getElementById("addColor").value.trim(),
    condition: document.getElementById("addCondition").value,
    battery_health: batteryHealth, // Will be saved in DB
    // 🔁 دورات الشحن (M187) — اختيارية؛ السيرفر بيخزّن NULL لغير أبل المستعمل
    battery_cycles: document.getElementById("addCycles")?.value.trim() || null,
    has_box: document.getElementById("addBox").value === "with_box", // Will be saved in DB
    imei1: document.getElementById("addImei1").value.trim(),
    imei2: document.getElementById("addImei2").value.trim(),
    purchase_cost: Number(document.getElementById("addCost").value || 0),
    expected_price: Number(document.getElementById("addPrice").value || 0),
    wholesale_price: Number(document.getElementById("addWholesale")?.value || 0),
    ntra_tax: Number(document.getElementById("addNtraTax").value || 0), // NTRA customs tax
    notes: userNotes, // Clean user notes only
    location: document.getElementById("addLocation")?.value.trim() || '',
    warehouse_id: warehouseIdValue, // Link to storage warehouse (only if in storage context)
    // 📊 الباركود اليدوي (إذا تم اختياره)
    short_code: barcodeType === 'manual' && manualBarcode ? manualBarcode : null,
    // 🧵 خانات الماكينة — {} في الموبايل فالبايلود زي النهارده بالظبط
    ...(window.ELOS_INDUSTRY ? ELOS_INDUSTRY.readMachineFields('add') : {}),
  };

  // 🛡️ سعر بيع تحت التكلفة = خسارة مضمونة على كل قطعة — الغالب غلطة كتابة
  if (typeof window.elosEnforcePricingPolicy === 'function') {
    const okPrice = await window.elosEnforcePricingPolicy({
      label: payload.model || '',
      cost: payload.purchase_cost,
      sell: payload.expected_price,
      wholesale: payload.wholesale_price
    });
    if (!okPrice) return;
  }

  console.log('[ADD] Payload to send:', JSON.stringify(payload, null, 2));
  console.log('[ADD] Warehouse context:', { currentWarehouseId, isStorageWarehouse, warehouseIdValue });
  
  // Validation
  if (!deviceBrand) {
    showToast('رجاء اختيار الشركة', 'warning');
    document.getElementById("addType").focus();
    return;
  }
  
  if (deviceType === "Other" && document.getElementById("addCustomType") && !document.getElementById("addCustomType").value.trim()) {
    showToast('رجاء إدخال اسم النوع', 'warning');
    document.getElementById("addCustomType").focus();
    return;
  }
  
  if (!document.getElementById("addModel").value.trim()) {
    showToast('رجاء إدخال الموديل', 'warning');
    document.getElementById("addModel").focus();
    return;
  }

  // ═══════════════════════════════════════════════════════════════
  // 🚫 IMEI CHECK - التحقق من IMEI قبل الإضافة
  // ═══════════════════════════════════════════════════════════════
  const imei1 = payload.imei1;
  const imei2 = payload.imei2;

  if (imei1 && imei1.length >= 10) {
    try {
      const checkRes = await fetch(`elos-db://check-imei/${imei1}`);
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
          showToast('تم إلغاء الإضافة', 'info');
          return;
        }
      }
    } catch (e) {
      Logger.warn('[IMEI CHECK] Error checking IMEI1:', e);
    }
  }

  if (imei2 && imei2.length >= 10 && imei2 !== imei1) {
    try {
      const checkRes = await fetch(`elos-db://check-imei/${imei2}`);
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
          showToast('تم إلغاء الإضافة', 'info');
          return;
        }
      }
    } catch (e) {
      Logger.warn('[IMEI CHECK] Error checking IMEI2:', e);
    }
  }

  try {
    showLoading();
    const result = await addDevice(payload);

    showToast(`تمت الإضافة بنجاح (ID: ${result.id}) ✅`, 'success');
    document.getElementById("addModal").style.display = "none";

    // 🏷️ لو الجهاز اتسجل بشركة جديدة (تحت «أخرى») — تبقى اختيار أساسي فوراً
    if (deviceType === "Other" && deviceBrand) {
      rememberInvCustomBrand(deviceBrand);
    }

    // 📝 حفظ الموديل في هيستوري الاقتراحات
    rememberModelName(modelValue);

    // Clear cache and reload data to show the new device
    InventoryCache.clear();
    hideLoading();
    await render();

  } catch (e) {
    Logger.error('Add device error:', e);
    showToast('خطأ أثناء الإضافة: ' + e.message, 'error');
  } finally {
    hideLoading();
  }
}

// ═════════════════════════════════════
// 💰 SELL DEVICE MODAL
// ═════════════════════════════════════
let sellCurrentId = null;
const sellModal = document.getElementById("sellModal");
const sellCancel = document.getElementById("btnCancelSell");
const sellConfirm = document.getElementById("btnConfirmSell");

sellCancel.addEventListener("click", () => {
  sellModal.style.display = "none";
  sellCurrentId = null;
});

// Close modal on outside click
window.addEventListener("click", (e) => {
  if (e.target === sellModal) {
    sellModal.style.display = "none";
    sellCurrentId = null;
  }
});

sellConfirm.addEventListener("click", async () => {
  if (isLoading) return;
  
  const price = Number(document.getElementById("sellPrice").value || 0);
  const name = document.getElementById("sellName").value.trim();
  const phone = document.getElementById("sellPhone").value.trim();

  // Validation
  if (!sellCurrentId) {
    showToast('لا يوجد جهاز محدد', 'error');
    return;
  }
  
  if (!(price > 0)) {
    showToast('أدخل سعر صالح', 'warning');
    document.getElementById("sellPrice").focus();
    return;
  }

  // ⚠️ سياسة البيع بأقل من التكلفة (من الإعدادات): تحذير (افتراضي) / بدون تحذير / منع نهائي
  const sellDev = currentList.find(d => d.id === sellCurrentId);
  const sellCost = Number(sellDev?.purchase_cost || 0);
  if (sellCost > 0 && price < sellCost) {
    const lossPolicy = (JSON.parse(localStorage.getItem('appSettings') || '{}')).lossSalePolicy || 'allow_warn';
    if (lossPolicy === 'block') {
      showToast(`⛔ البيع بالخسارة غير مسموح في الإعدادات — التكلفة ${window.fmtMoney(sellCost, { abbrev: false })}`, 'error');
      return;
    }
    if (lossPolicy !== 'allow_silent') {
      const okLoss = await showConfirm(
        `⚠️ بيع بأقل من سعر التكلفة!\n\nالتكلفة: ${window.fmtMoney(sellCost, { abbrev: false })} ← سعر البيع: ${window.fmtMoney(price, { abbrev: false })}\nالخسارة: ${window.fmtMoney(sellCost - price, { abbrev: false })}`,
        'متابعة', 'إلغاء', 'danger'
      );
      if (!okLoss) return;
    }
  }

  try {
    showLoading();
    await sellDevice(sellCurrentId, price, name, phone);
    
    showToast('تم تسجيل البيع بنجاح ✅', 'success');
    sellModal.style.display = "none";
    sellCurrentId = null;
    
    // Clear cache and reload
    InventoryCache.clear();
    await render();
  } catch (err) {
    Logger.error('Sell error:', err);
    showToast('خطأ أثناء البيع: ' + err.message, 'error');
  } finally {
    hideLoading();
  }
});

// ═════════════════════════════════════
// ✏️ EDIT DEVICE MODAL
// ═════════════════════════════════════
const editModal = document.getElementById("editModal");
const editCancel = document.getElementById("btnCancelEdit");
const editConfirm = document.getElementById("btnConfirmEdit");

if (editCancel) {
  editCancel.addEventListener("click", () => {
    editModal.style.display = "none";
  });
}

// Close modal on outside click
window.addEventListener("click", (e) => {
  if (e.target === editModal) {
    editModal.style.display = "none";
  }
});

// Show/hide RAM & battery fields based on brand selection
function toggleEditDeviceFields() {
  const typeValue = document.getElementById("editType").value;
  const batteryField = document.getElementById("editBatteryField");
  const ramField = document.getElementById("editRamField");
  const batteryInput = document.getElementById("editBattery");
  const ramInput = document.getElementById("editRam");

  // Apple: Show battery, Hide RAM — توافق: أيفون = بطارية 100% إذا الحقل فارغ
  if (typeValue === "Apple") {
    if (batteryField) batteryField.style.display = "block";
    if (ramField) ramField.style.display = "none";
    if (ramInput) ramInput.value = "";
    if (batteryInput && !batteryInput.value.trim()) batteryInput.value = "100";
  } else {
    if (batteryField) {
      batteryField.style.display = "none";
      if (batteryInput) batteryInput.value = "";
    }
    if (ramField) ramField.style.display = "block";
  }
  invSyncCyclesField("editType", "editCondition", "editCyclesField", "editCycles");
}

const editTypeSelect = document.getElementById("editType");
if (editTypeSelect) editTypeSelect.addEventListener("change", toggleEditDeviceFields);

// توافق: عند اختيار "جديد" في التعديل → مع كرتونة
const editConditionEl = document.getElementById("editCondition");
if (editConditionEl) {
  editConditionEl.addEventListener("change", function() {
    const editBox = document.getElementById("editBox");
    if (editBox && this.value === "new") editBox.value = "with_box";
    invSyncCyclesField("editType", "editCondition", "editCyclesField", "editCycles");
  });
}

if (editConfirm) {
  editConfirm.addEventListener("click", async () => {
    if (isLoading) return;
    
    const deviceId = Number(document.getElementById("editDeviceId").value);
    
    const payload = {
      type: document.getElementById("editType").value.trim(),
      model: document.getElementById("editModel").value.trim(),
      storage: getStorageValue("editStorage", "editStorageCustom"),
      ram: document.getElementById("editRam").value.trim(),
      color: (document.getElementById("editColor")?.value || "").trim(),
      condition: document.getElementById("editCondition").value,
      battery_health: document.getElementById("editBattery").value ? Number(document.getElementById("editBattery").value) : null,
      // 🔁 دورات الشحن (M187) — فاضية = تتمسح؛ السيرفر بيطبّق قاعدة أبل المستعمل
      battery_cycles: (document.getElementById("editCycles")?.value || "").trim() || null,
      // 🐛 كان بيتبعت box_status والسيرفر بيتجاهله — العمود اسمه has_box
      has_box: document.getElementById("editBox").value === "with_box" ? 1 : 0,
      imei1: document.getElementById("editImei1").value.trim(),
      imei2: document.getElementById("editImei2").value.trim(),
      purchase_cost: Number(document.getElementById("editCost").value || 0),
      ntra_tax: Number(document.getElementById("editNtraTax").value || 0),
      expected_price: Number(document.getElementById("editPrice").value || 0),
      wholesale_price: Number(document.getElementById("editWholesale")?.value || 0),
      notes: document.getElementById("editNotes").value.trim(),
      // المكان بيتبعت دايمًا (حتى فاضي) عشان المسح يشتغل
      location: (document.getElementById("editLocation")?.value || "").trim(),
      // كود المصدر واسمه منفصلين (Migration 130)
      source: document.getElementById("editSourceType")?.value || '',
      source_name: document.getElementById("editSource").value.trim(),
      // 🧵 خانات الماكينة — {} في الموبايل
      ...(window.ELOS_INDUSTRY ? ELOS_INDUSTRY.readMachineFields('edit') : {})
    };

    // 📊 الباركود: «الحالي» = مش بيتبعت خالص (السيرفر مايلمسوش)
    const editBarcodeType = document.querySelector('input[name="editBarcodeType"]:checked')?.value || 'keep';
    if (editBarcodeType === 'auto') {
      payload.regenerate_short_code = true;
    } else if (editBarcodeType === 'manual') {
      const manual = (document.getElementById("editBarcode")?.value || '').trim();
      if (!manual) {
        showToast('اكتب الباركود أو امسحه، أو ارجع لخيار «الحالي»', 'warning');
        document.getElementById("editBarcode")?.focus();
        return;
      }
      payload.short_code = manual;
    }

    // Validation
    if (!payload.model) {
      showToast('الموديل مطلوب', 'warning');
      document.getElementById("editModel").focus();
      return;
    }

    try {
      showLoading();
      await updateDevice(deviceId, payload);
      
      showToast('تم تحديث الجهاز بنجاح ✅', 'success');
      editModal.style.display = "none";

      // 📝 حفظ الموديل في هيستوري الاقتراحات
      rememberModelName(payload.model);

      // Clear cache and reload
      InventoryCache.clear();
      await render();
    } catch (err) {
      Logger.error('Edit error:', err);
      showToast('خطأ أثناء التحديث: ' + err.message, 'error');
    } finally {
      hideLoading();
    }
  });
}

// ═════════════════════════════════════
// 🔍 FILTERS & SEARCH
// ═════════════════════════════════════
document.getElementById("btnFilter").addEventListener("click", () => {
  InventoryCache.clear(); // Clear cache on filter change
  render();
});

document.getElementById("btnReset").addEventListener("click", () => {
  document.getElementById("qImei").value = "";
  document.getElementById("fType").value = "";
  const fRamReset = document.getElementById("fRam");
  if (fRamReset) fRamReset.value = "";
  document.getElementById("fCondition").value = "";
  document.getElementById("fStatus").value = "in_stock";
  document.getElementById("qText").value = "";
  sortColumn = null;
  sortDirection = 'asc';
  
  const btnShowAll = document.getElementById("btnShowAll");
  if (btnShowAll) {
    btnShowAll.innerHTML = '<span>📊</span><span>عرض الكل</span>';
    btnShowAll.style.background = "var(--purple)";
  }
  
  window.clearFilterMemory?.('devices', window.__whPageWarehouseId);
  InventoryCache.clear(); // Clear cache on reset
  render();
});

// 💾 حفظ/استرجاع الفلاتر — خيارات الرام بتتولّد من الداتا، فالاسترجاع
//    بيحصل بعد ما القائمة تتملي (تحت في render). هنا بنربط الحفظ بس.
window.bindFilterMemory?.('devices',
  ['qText', 'qImei', 'fType', 'fRam', 'fCondition', 'fStatus'],
  null, window.__whPageWarehouseId);

// Real-time local search with debouncing (200ms delay)
const debouncedSearch = debounce(applyFilters, 200);
document.getElementById("qText").addEventListener("input", debouncedSearch);
document.getElementById("fType").addEventListener("change", applyFilters);
document.getElementById("fRam")?.addEventListener("change", applyFilters);

// Enter key support for IMEI search
document.getElementById("qImei").addEventListener("keydown", (e) => {
  if (e.key === "Enter") {
    InventoryCache.clear(); // Clear cache on IMEI search
    render();
  }
});

// ═════════════════════════════════════
// 📊 SHOW ALL BUTTON
// ═════════════════════════════════════
document.getElementById("btnShowAll")?.addEventListener("click", () => {
  const fStatus = document.getElementById("fStatus");
  const btnShowAll = document.getElementById("btnShowAll");
  
  if (fStatus.value === "") {
    fStatus.value = "in_stock";
    btnShowAll.innerHTML = '<span>📊</span><span>عرض الكل</span>';
    btnShowAll.style.background = "var(--purple)";
    showToast('عرض الأجهزة المتوفرة فقط', 'info', 2000);
  } else {
    fStatus.value = "";
    btnShowAll.innerHTML = '<span>✅</span><span>عرض المتوفر فقط</span>';
    btnShowAll.style.background = "var(--success)";
    // 📦 «الكل» = كل اللي في المخزن (متاح/محجوز/مرتجع/هالك) — المباع
    //    والمؤرشف مكانهم صفحة الأرشيف. الرسالة بتقول ده صراحةً عشان
    //    المستخدم مايدوّرش على جهاز باعه ويفتكر إنه ضاع.
    showToast('عرض كل اللي في المخزن — المباع في صفحة الأرشيف', 'info', 3000);
  }
  
  // CRITICAL: Clear cache when changing filter
  InventoryCache.clear();
  render();
});

// ═════════════════════════════════════
// 📄 PAGINATION FUNCTIONS
// ═════════════════════════════════════
function updatePaginationUI(total) {
  const totalPages = Math.ceil(total / rowsPerPage);
  const paginationControls = document.getElementById('paginationControls');
  const pageInfo = document.getElementById('pageInfo');
  const prevBtn = document.getElementById('prevPage');
  const nextBtn = document.getElementById('nextPage');
  const pageJump = document.getElementById('pageJump');
  
  if (!paginationControls) return;
  
  // Hide pagination if:
  // 1. No data
  // 2. Viewing all records
  // 3. Total records fit in one page (≤ rowsPerPage)
  if (total === 0 || viewingAll || total <= rowsPerPage) {
    paginationControls.style.display = 'none';
    return;
  }
  
  paginationControls.style.display = 'flex';
  pageInfo.textContent = `صفحة ${currentPage} من ${totalPages} (${total} جهاز)`;
  renderPageNumbers(totalPages);
  
  if (pageJump) {
    pageJump.max = totalPages;
  }
  
  if (prevBtn) {
    prevBtn.disabled = currentPage === 1;
    prevBtn.style.opacity = currentPage === 1 ? '0.5' : '1';
    prevBtn.style.cursor = currentPage === 1 ? 'not-allowed' : 'pointer';
  }
  
  if (nextBtn) {
    nextBtn.disabled = currentPage === totalPages || totalPages === 0;
    nextBtn.style.opacity = (currentPage === totalPages || totalPages === 0) ? '0.5' : '1';
    nextBtn.style.cursor = (currentPage === totalPages || totalPages === 0) ? 'not-allowed' : 'pointer';
  }
}

// بعد تغيير الصفحة: أول الجدول. اللي بيسكرول في البرنامج هو الصفحة كلها (.wh-wrap)
// مش .table-wrapper — فتصفير الجدول بس كان بيسيبك واقف في آخر الصفحة الجديدة
function scrollToTableTop() {
  const tableWrapper = document.querySelector('.table-wrapper');
  if (tableWrapper) tableWrapper.scrollTop = 0;
  const container = document.getElementById('devicesTableContainer');
  const page = document.querySelector('.wh-wrap');
  if (container && page) {
    const top = container.getBoundingClientRect().top - page.getBoundingClientRect().top + page.scrollTop;
    page.scrollTop = Math.max(0, top - 12);
  } else if (container) {
    container.scrollIntoView({ block: 'start' });
  }
}

// أرقام الصفحات: الأولى والأخيرة دايماً + اتنين حوالين الحالية، والباقي «…»
function renderPageNumbers(totalPages) {
  const box = document.getElementById('pageNumbers');
  if (!box) return;
  const pages = new Set([1, totalPages]);
  for (let p = currentPage - 2; p <= currentPage + 2; p++) if (p >= 1 && p <= totalPages) pages.add(p);
  const sorted = [...pages].sort((a, b) => a - b);
  let h = '', prev = 0;
  for (const p of sorted) {
    if (p - prev > 1) h += '<span class="page-gap">…</span>';
    h += p === currentPage
      ? `<button type="button" class="current" aria-current="page">${p}</button>`
      : `<button type="button" onclick="goToPage(${p})">${p}</button>`;
    prev = p;
  }
  box.innerHTML = h;
}

window.goToPage = function(pageNum) {
  const totalPages = Math.ceil(totalDevices / rowsPerPage);
  currentPage = Math.min(Math.max(1, pageNum), Math.max(1, totalPages));
  renderTable();
  scrollToTableTop();
};

window.changePage = function(direction) {
  const totalPages = Math.ceil(totalDevices / rowsPerPage);
  currentPage += direction;
  
  if (currentPage < 1) currentPage = 1;
  if (currentPage > totalPages) currentPage = totalPages;
  
  renderTable();
  
  scrollToTableTop();
};

document.getElementById('pageJump')?.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') { e.preventDefault(); window.jumpToPage(); }
});

window.jumpToPage = function() {
  const input = document.getElementById('pageJump');
  const pageNum = parseInt(input.value);
  const totalPages = Math.ceil(totalDevices / rowsPerPage);
  
  if (pageNum >= 1 && pageNum <= totalPages) {
    currentPage = pageNum;
    renderTable();
    input.value = '';
    
    scrollToTableTop();
    
    showToast(`انتقلت إلى الصفحة ${pageNum}`, 'success', 2000);
  } else {
    showToast(`الرجاء إدخال رقم صفحة بين 1 و ${totalPages}`, 'warning');
  }
};

window.toggleViewAll = function() {
  viewingAll = !viewingAll;
  const btn = document.getElementById('viewAllBtn');
  
  if (viewingAll) {
    btn.textContent = 'عرض بصفحات';
    btn.classList.add('active');
    showToast(`يتم عرض ${totalDevices} جهاز`, 'info', 2000);
  } else {
    btn.textContent = 'عرض الكل';
    btn.classList.remove('active');
    currentPage = 1;
    showToast('تم تفعيل نظام الصفحات (50 جهاز/صفحة)', 'info', 2000);
  }
  
  renderTable();
};

// Reset to page 1 when filters change
const originalBtnReset = document.getElementById("btnReset");
if (originalBtnReset) {
  originalBtnReset.addEventListener("click", () => {
    currentPage = 1;
    viewingAll = false;
    const btn = document.getElementById('viewAllBtn');
    if (btn) {
      btn.textContent = 'عرض الكل';
      btn.classList.remove('active');
    }
  });
}

// ═════════════════════════════════════
// ⌨️ KEYBOARD SHORTCUTS
// ═════════════════════════════════════
document.addEventListener('keydown', (e) => {
  // Ctrl/Cmd + F = Focus search
  if ((e.ctrlKey || e.metaKey) && shortcutKey(e) === 'f') {
    e.preventDefault();
    document.getElementById('qText').focus();
  }
  
  // Ctrl/Cmd + N = New device
  if ((e.ctrlKey || e.metaKey) && shortcutKey(e) === 'n') {
    e.preventDefault();
    document.getElementById('openAddModal').click();
  }
  
  // Ctrl/Cmd + S = Save in modals
  if ((e.ctrlKey || e.metaKey) && shortcutKey(e) === 's') {
    e.preventDefault();
    
    // Check which modal is open and click its save button
    const addModal = document.getElementById('addModal');
    const editModal = document.getElementById('editModal');
    const sellModal = document.getElementById('sellModal');
    
    if (addModal && addModal.style.display !== 'none') {
      const saveBtn = addModal.querySelector('button[type="submit"], .btn-success, .btn');
      if (saveBtn) saveBtn.click();
    } else if (editModal && editModal.style.display !== 'none') {
      const saveBtn = editModal.querySelector('button[type="submit"], .btn-success, .btn');
      if (saveBtn) saveBtn.click();
    } else if (sellModal && sellModal.style.display !== 'none') {
      const saveBtn = sellModal.querySelector('button[type="submit"], .btn-success, .btn');
      if (saveBtn) saveBtn.click();
    }
  }
  
  // Escape = Close modals
  if (e.key === 'Escape') {
    document.getElementById('addModal').style.display = 'none';
    document.getElementById('sellModal').style.display = 'none';
    document.getElementById('detailModal').style.display = 'none';
    const editModal = document.getElementById('editModal');
    if (editModal) editModal.style.display = 'none';
  }
});

// ═════════════════════════════════════
// 📦 BULK ADD SYSTEM - إضافة متعددة
// ═════════════════════════════════════

let bulkDeviceRowIndex = 0;

// فتح موديل الإضافة المتعددة
window.openBulkAddModal = async function() {
  const modal = document.getElementById('bulkAddModal');
  if (modal) {
    modal.classList.add('show');

    // إعادة تعيين الحقول
    resetBulkAddForm();

    // تحميل المخازن + الموردين (مصدر الإضافة)
    await Promise.all([loadBulkWarehouses(), loadBulkSuppliers()]);

    // صف واحد جاهز بس. الخمسة القدام كانوا منطقيين مع الجدول القديم،
    // بس دلوقتي المسح واللصق بيولّدوا صفوفهم لوحدهم، والصفوف الفاضية
    // بتطلع في العدّاد («5 صف فاضي») وتشوّش على الرقم الحقيقي.
    addBulkDeviceRow({ silent: true });
    onBulkRowsChanged();

    // التركيز على خانة المسح — هي المدخل الأساسي دلوقتي
    document.getElementById('bulkQuickInput')?.focus();
  }
};

// إغلاق موديل الإضافة المتعددة
window.closeBulkAddModal = function() {
  const modal = document.getElementById('bulkAddModal');
  if (modal) {
    modal.classList.remove('show');
  }
};

// { source, source_name, supplier_id } من خانة «مصدر الإضافة»
function bulkSourceFields() {
  const sel = document.getElementById('bulkSource');
  const v = sel ? sel.value : '';
  if (v === 'custom') {
    const name = (document.getElementById('bulkCustomSource')?.value || '').trim();
    return { source: 'manual', source_name: name || null };
  }
  if (/^\d+$/.test(v)) {
    const opt = sel.options[sel.selectedIndex];
    return { source: 'supplier', source_name: opt ? opt.textContent.trim() : null, supplier_id: Number(v) };
  }
  return { source: 'manual' };
}

// إعادة تعيين النموذج
function resetBulkAddForm() {
  bulkDeviceRowIndex = 0;
  document.getElementById('bulkDevicesBody')?.classList.remove('is-apple');
  window.ElosItemLocation?.fill('bulkLocationList', 'devices');

  // إعادة تعيين الحقول المشتركة
  const fields = ['bulkType', 'bulkModel', 'bulkStorage', 'bulkRam', 'bulkBattery', 'bulkCycles',
                  'bulkCondition', 'bulkBox', 'bulkCost', 'bulkPrice', 'bulkWholesale', 'bulkLocation', 'bulkQtyNoImei', 'bulkWarehouse',
                  'bulkCustomType', 'bulkSource', 'bulkCustomSource'];
  fields.forEach(id => {
    const el = document.getElementById(id);
    if (el) {
      if (el.tagName === 'SELECT') {
        el.selectedIndex = 0;
      } else {
        el.value = '';
      }
    }
  });

  if (window.ElosAutoPrice) window.ElosAutoPrice.clear(document.getElementById('bulkPrice'));

  // تعيين الحالة الافتراضية
  const conditionEl = document.getElementById('bulkCondition');
  if (conditionEl) conditionEl.value = 'used';

  const boxEl = document.getElementById('bulkBox');
  if (boxEl) boxEl.value = 'without_box';

  // مسح قائمة الأجهزة — لازم تحديث الشريحة وحالة الفراغ معاها، وإلا
  // المودال بيتفتح فاضي والعدّاد فوق لسه بيقول أرقام الدفعة اللي فاتت
  const tbody = document.getElementById('bulkDevicesBody');
  if (tbody) tbody.innerHTML = '';
  if (typeof onBulkRowsChanged === 'function') onBulkRowsChanged();

  // إعادة تعيين حقل تطبيق اللون
  const colorField = document.getElementById('bulkApplyColor');
  if (colorField) colorField.value = '';

  // إظهار/إخفاء الرام والبطارية
  toggleBulkRamBattery();
}

// 🏷️ مصدر الإضافة — الموردين + «كتابة يدوية». الـvalue = id المورد (أو 'custom')
async function loadBulkSuppliers() {
  const select = document.getElementById('bulkSource');
  if (!select) return;
  const keep = select.value;
  let opts = '<option value="">-- بدون --</option>';
  try {
    const res = await fetch('elos-db://suppliers');
    const data = res.ok ? await res.json() : [];
    const list = (Array.isArray(data) ? data : (data && (data.suppliers || data.data)) || [])
      .filter(s => s && s.id && s.name && s.is_active !== 0);
    const esc = (v) => (typeof escapeHtml === 'function' ? escapeHtml(String(v)) : String(v));
    if (list.length) {
      opts += '<optgroup label="الموردين">' + list.map(s => `<option value="${esc(s.id)}">${esc(s.name)}</option>`).join('') + '</optgroup>';
    }
  } catch (_) { /* القايمة فاضية → الكتابة اليدوية متاحة */ }
  opts += '<option value="custom">✍️ كتابة يدوية…</option>';
  select.innerHTML = opts;
  if ([...select.options].some(o => o.value === keep)) select.value = keep;
  toggleBulkCustomSource();
}

window.toggleBulkCustomSource = function () {
  const f = document.getElementById('bulkCustomSourceField');
  if (f) f.style.display = document.getElementById('bulkSource')?.value === 'custom' ? '' : 'none';
};

// تحميل المخازن للإضافة المتعددة
async function loadBulkWarehouses() {
  const select = document.getElementById('bulkWarehouse');
  if (!select) return;

  try {
    const res = await fetch('elos-db://warehouses');
    if (res.ok) {
      const data = await res.json();
      const warehouses = (data.warehouses || []).filter(w => w.is_active !== 0);
      const deviceWarehouses = warehouses.filter(w => {
        if (w.type === 'devices' && !w.is_storage_only) return true;
        if (w.is_storage_only === 1 && w.storage_type === 'devices') return true;
        return false;
      });
      const mainWarehouse = deviceWarehouses.find(w => w.type === 'devices' && !w.is_storage_only);
      mainDeviceWarehouseId = mainWarehouse ? mainWarehouse.id : mainDeviceWarehouseId;
      const currentWarehouseId = localStorage.getItem('currentWarehouseId');
      const isStorageWarehouse = localStorage.getItem('isStorageWarehouse') === 'true';
      const defaultOptionLabel = isStorageWarehouse ? '-- اختر المخزن --' : 'المخزن الرئيسي';
      select.innerHTML = `<option value="">${defaultOptionLabel}</option>`;
      if (isStorageWarehouse) {
        // Allow choosing main warehouse explicitly from storage context
        select.innerHTML += '<option value="">المخزن الرئيسي</option>';
      }
      deviceWarehouses.forEach(wh => {
        // Skip main warehouse entry to avoid mapping it to a non-null id
        if (mainDeviceWarehouseId && String(wh.id) === String(mainDeviceWarehouseId)) return;
        const opt = document.createElement('option');
        opt.value = wh.id;
        opt.textContent = wh.name;
        if (isStorageWarehouse && currentWarehouseId && String(wh.id) === String(currentWarehouseId)) {
          opt.selected = true;
        }
        select.appendChild(opt);
      });
      if (!isStorageWarehouse) {
        select.value = '';
      }
    }
  } catch (error) {
    Logger.error('Error loading warehouses for bulk add:', error);
    select.innerHTML = '<option value="">خطأ في التحميل</option>';
  }
}

// تبديل إظهار الرام/البطارية — توافق: أبل = بطارية 100%
window.toggleBulkRamBattery = function() {
  const typeValue = document.getElementById('bulkType')?.value || '';
  // 🏷️ «أخرى» بتفتح خانة اسم الشركة
  const customField = document.getElementById('bulkCustomTypeField');
  if (customField) customField.style.display = typeValue === 'Other' ? '' : 'none';
  const ramField = document.getElementById('bulkRamField');
  const batteryField = document.getElementById('bulkBatteryField');
  const ramInput = document.getElementById('bulkRam');
  const batteryInput = document.getElementById('bulkBattery');

  // ⚠️ الإظهار بـ'' مش 'block': الخانة flex عمودي، و'block' كان بيحط
  //    عنوان الرام جنب القايمة بدل فوقها (الخانة كانت باينة مكسورة)
  if (typeValue === 'Apple') {
    if (ramField) ramField.style.display = 'none';
    if (batteryField) batteryField.style.display = '';
    if (ramInput) ramInput.value = '';
    if (batteryInput) batteryInput.value = '100';
  } else {
    if (ramField) ramField.style.display = '';
    if (batteryField) batteryField.style.display = 'none';
    if (batteryInput) batteryInput.value = '';
  }
  // 🔋 خانة البطارية في كل صف بتظهر مع أبل (كل جهاز نسبته مختلفة) — وفي وضع
  //    «موديلات مختلفة» دايماً لأن أي صف ممكن يكون أبل (2026-09-21).
  document.getElementById('bulkDevicesBody')?.classList.toggle('is-apple', typeValue === 'Apple');
  invSyncBulkCycles();
};

// 🔁 دورات الشحن (M187) في الإضافة المتعددة: المشتركة لأبل المستعمل، وخانة الصف
//    بتتخفي لو الحالة المشتركة «جديد» (الحالة مشتركة للدفعة كلها)
function invSyncBulkCycles() {
  invSyncCyclesField('bulkType', 'bulkCondition', 'bulkCyclesField', 'bulkCycles');
  const isNew = (document.getElementById('bulkCondition')?.value || 'used') === 'new';
  document.getElementById('bulkDevicesBody')?.classList.toggle('is-new', isNew);
}

// توافق إضافة متعددة: عند اختيار "جديد" → مع كرتونة
const bulkConditionEl = document.getElementById('bulkCondition');
if (bulkConditionEl) {
  bulkConditionEl.addEventListener('change', function() {
    const bulkBox = document.getElementById('bulkBox');
    if (bulkBox && this.value === 'new') bulkBox.value = 'with_box';
    invSyncBulkCycles();
  });
}

// إضافة صف جديد للجهاز
// نفس قوائم القسم المشترك — عشان صفوف الوضع المختلط تعرض نفس الخيارات
const BULK_BRANDS = ['Apple', 'Samsung', 'Oppo', 'Realme', 'Vivo', 'Huawei', 'Xiaomi', 'Nokia', 'Other'];
const BULK_STORAGES = ['16GB', '32GB', '64GB', '128GB', '256GB', '512GB', '1TB'];

// وضع «موديلات مختلفة» — بيفتح أعمدة الشركة/الموديل/السعة/الأسعار لكل صف
window.toggleBulkMixedMode = function () {
  const on = document.getElementById('bulkMixedMode')?.checked;
  document.getElementById('bulkDevicesBody')?.classList.toggle('is-mixed', !!on);
  const hint = document.getElementById('bulkSharedHint');
  if (hint) hint.textContent = on ? '— بتتطبّق على أي صف سايب خانته فاضية' : '';
  updateBulkSummary();
};

// ═══════════════════════════════════════════════════════════════
// 📦 بنّاء الصف — **مصدر واحد** لكل طرق الإضافة
// ───────────────────────────────────────────────────────────────
// 🔴 قبل كده كان فيه بنّاءين: واحد لزرار «إضافة صف» وواحد جوّه اللصق،
//    واللي في اللصق **ناقصه خانات الشركة/الموديل/السعر**. النتيجة إن
//    أي جهاز اتلزق ماكانش ينفع يتحدد موديله في وضع «موديلات مختلفة»،
//    وكان بيترفض عند الحفظ بحجة «ناقصه الشركة أو الموديل».
// ═══════════════════════════════════════════════════════════════
function buildBulkRowHTML(i, opts) {
  opts = opts || {};
  const imei = opts.imei || '';
  const color = opts.color != null ? opts.color : 'أسود';
  // 🧵 نشاط تاني غير الموبايل: المسلسل بدل IMEI، ماركاته، ومن غير بطارية/سعة
  const _ind = window.ELOS_INDUSTRY && ELOS_INDUSTRY.current() !== 'phones' ? ELOS_INDUSTRY : null;
  const _brands = _ind ? _ind.brands() : BULK_BRANDS;
  return `
    <div class="bd-line">
      <span class="row-num">${i}</span>
      <span class="bd-state" id="bulkState_${i}"></span>
      <input type="text" id="bulkImei1_${i}" class="bd-f-imei" placeholder="${_ind ? 'رقم المسلسل' : 'IMEI 1'}" maxlength="20"
             value="${escapeHtml(imei)}" oninput="onBulkRowsChanged()">
      <input type="text" id="bulkImei2_${i}" class="bd-f-imei" placeholder="${_ind ? 'مسلسل 2 (اختياري)' : 'IMEI 2 (اختياري)'}" maxlength="20">
      <input type="text" id="bulkColor_${i}" placeholder="اللون" value="${escapeHtml(color)}" list="bulkColorList">
      <input type="number" id="bulkBattery_${i}" class="bd-f-batt" data-industry-only="phones" placeholder="🔋 %" min="0" max="100" title="نسبة البطارية لهذا الجهاز — فاضية = المشتركة">
      <input type="number" id="bulkCycles_${i}" class="bd-f-cyc" data-industry-only="phones" placeholder="🔁 دورات" min="0" max="9999" step="1" title="عدد دورات الشحن لهذا الجهاز (أبل المستعمل) — فاضية = المشتركة">
      <input type="text" id="bulkBarcode_${i}" placeholder="باركود (اختياري)">
      <button type="button" class="delete-row-btn" onclick="removeBulkDeviceRow(${i})" title="حذف">×</button>
    </div>
    <div class="bd-line bd-line-mixed">
      <span class="bd-mixed-tag">خاص<br>${_ind ? 'بالماكينة' : 'بالجهاز'}</span>
      <select id="bulkRowType_${i}">
        <option value="">— المشترك —</option>
        ${_brands.map(b => `<option value="${b}">${b}</option>`).join('')}
      </select>
      <input type="text" id="bulkRowModel_${i}" placeholder="الموديل — زي المشترك" list="modelSuggestions" autocomplete="off">
      <select id="bulkRowStorage_${i}" data-industry-only="phones">
        <option value="">— السعة —</option>
        ${BULK_STORAGES.map(v => `<option value="${v}">${v}</option>`).join('')}
      </select>
      <input type="number" id="bulkRowCost_${i}" placeholder="تكلفة" min="0" step="0.01" oninput="updateBulkSummary()">
      <input type="number" id="bulkRowPrice_${i}" placeholder="بيع" min="0" step="0.01">
      <select id="bulkRowRam_${i}" data-industry-only="phones" title="الرام — جزء من الصنف">
        <option value="">— الرام —</option>
        ${['2GB', '3GB', '4GB', '6GB', '8GB', '12GB', '16GB'].map(v => `<option value="${v}">${v}</option>`).join('')}
      </select>
    </div>`;
}

// كل تغيير في الصفوف: تحقق + ملخّص (oninput مش onchange — العداد كان
// مابيتحركش غير لما المستخدم يسيب الخانة)
window.onBulkRowsChanged = function () {
  // الترقيم بيتحسب من الترتيب مش من فهرس الصف الداخلي — من غير كده الصف
  // الجديد بيبان برقم الفهرس الخام (11، 12...) بدل ترتيبه في القايمة
  updateRowNumbers();
  validateBulkRows();
  updateBulkSummary();
};

// 🔎 تحقق فوري: رقم قصير أو مكرر بيتعلّم بعلامة جنبه بدل ما يتكشف عند الحفظ
function validateBulkRows() {
  const list = document.getElementById('bulkDevicesBody');
  if (!list) return { valid: 0, dupes: 0, short: 0 };

  const rows = list.querySelectorAll('.bd-row');
  const seen = new Map();
  let valid = 0, dupes = 0, short = 0;

  rows.forEach(row => {
    const id = row.id.replace('bulkRow_', '');
    const imei = (document.getElementById(`bulkImei1_${id}`)?.value || '').trim();
    const badge = document.getElementById(`bulkState_${id}`);
    row.classList.remove('is-dupe');
    if (!badge) return;

    if (!imei) { badge.className = 'bd-state'; badge.textContent = ''; badge.title = ''; return; }

    valid++;
    if (seen.has(imei)) {
      dupes++;
      row.classList.add('is-dupe');
      badge.className = 'bd-state warn';
      badge.textContent = '⚠';
      badge.title = `مكرر مع الصف ${seen.get(imei)}`;
    } else if (imei.length < 10) {
      short++;
      badge.className = 'bd-state warn';
      badge.textContent = '⚠';
      badge.title = 'الرقم قصير — أقل من 10 خانات';
    } else {
      badge.className = 'bd-state ok';
      badge.textContent = '✓';
      badge.title = '';
    }
    if (!seen.has(imei)) seen.set(imei, row.querySelector('.row-num')?.textContent || id);
  });

  return { valid, dupes, short };
}

// طي البيانات المشتركة — بتاخد نص الشاشة وإنت بتدخل 50 جهاز
window.toggleBulkShared = function () {
  const sec = document.getElementById('bulkSharedToggle')?.closest('.bulk-section');
  const btn = document.getElementById('bulkSharedToggle');
  if (!sec || !btn) return;
  const collapsed = sec.classList.toggle('is-collapsed');
  btn.textContent = collapsed ? 'إظهار ▼' : 'إخفاء ▲';
};

// ── شريط الإدخال الموحّد: مسح بالسكانر أو لصق قائمة ──
function bulkQuickAdd(raw) {
  const parts = String(raw || '').split(/[\s,،;\n\r\t]+/).map(x => x.trim()).filter(Boolean);
  if (!parts.length) return 0;
  parts.forEach(p => addBulkDeviceRow({ imei: p, silent: true }));
  onBulkRowsChanged();
  return parts.length;
}

document.addEventListener('DOMContentLoaded', () => {
  const q = document.getElementById('bulkQuickInput');
  if (!q) return;
  // السكانر بيبعت Enter بعد الكود
  q.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    const n = bulkQuickAdd(q.value);
    q.value = '';
    if (n > 1) showToast(`تمت إضافة ${n} جهاز`, 'success');
  });
  // لصق قائمة كاملة
  q.addEventListener('paste', (e) => {
    const text = (e.clipboardData || window.clipboardData)?.getData('text') || '';
    if (!/[\s,،;]/.test(text.trim())) return;   // رقم واحد → سيبه للسلوك العادي
    e.preventDefault();
    const n = bulkQuickAdd(text);
    q.value = '';
    if (n) showToast(`تمت إضافة ${n} جهاز من اللصق`, 'success');
  });
});

window.addBulkDeviceRow = function(opts) {
  opts = opts || {};
  const tbody = document.getElementById('bulkDevicesBody');
  if (!tbody) return;

  bulkDeviceRowIndex++;
  const row = document.createElement('div');
  row.className = 'bd-row';
  row.id = `bulkRow_${bulkDeviceRowIndex}`;
  // خانات الموديل/السعر بتفضل في الـDOM دايمًا بس مخفية بالـCSS لحد ما
  // وضع «موديلات مختلفة» يتفعّل — كده التبديل مابيضيّعش اللي المستخدم كتبه.
  // الفاضي معناه «استخدم القيمة المشتركة فوق».
  const i = bulkDeviceRowIndex;
  row.innerHTML = buildBulkRowHTML(i, { imei: opts.imei, color: opts.color });
  tbody.appendChild(row);

  if (!opts.silent) {
    onBulkRowsChanged();
    // التركيز على حقل IMEI1 الجديد (الصف اليدوي بس — اللصق مش بيسرق التركيز)
    document.getElementById(`bulkImei1_${i}`)?.focus();
  }
};

// حذف صف جهاز
window.removeBulkDeviceRow = function(index) {
  const row = document.getElementById(`bulkRow_${index}`);
  if (row) {
    row.remove();
    updateRowNumbers();
    updateBulkSummary();
  }
};

// تحديث أرقام الصفوف
function updateRowNumbers() {
  const tbody = document.getElementById('bulkDevicesBody');
  if (!tbody) return;

  const rows = tbody.querySelectorAll('.bd-row');
  rows.forEach((row, i) => {
    const numCell = row.querySelector('.row-num');
    if (numCell) numCell.textContent = i + 1;
  });
}

// لصق IMEIs من الحافظة
window.pasteIMEIsFromClipboard = async function() {
  try {
    const text = await navigator.clipboard.readText();
    if (!text) {
      showToast('الحافظة فارغة', 'warning');
      return;
    }

    // تقسيم النص إلى أسطر (يدعم فواصل مختلفة)
    const lines = text.split(/[\n\r\t,;]+/).map(l => l.trim()).filter(l => l.length > 0);

    if (lines.length === 0) {
      showToast('لم يتم العثور على بيانات صالحة', 'warning');
      return;
    }

    // مسح الصفوف الفارغة الحالية
    const tbody = document.getElementById('bulkDevicesBody');
    const existingRows = tbody.querySelectorAll('.bd-row');

    existingRows.forEach(row => {
      const imei1Input = row.querySelector('input[id^="bulkImei1_"]');
      if (imei1Input && !imei1Input.value.trim()) row.remove();
    });

    // ✅ نفس بنّاء الصف بتاع الإضافة اليدوية — الماركب المنفصل القديم كان
    //    ناقصه خانات الشركة/الموديل/السعر، فالمتلزوق ماكانش ينفع في وضع
    //    «موديلات مختلفة» وكان بيترفض عند الحفظ.
    const defaultColor = document.getElementById('bulkApplyColor')?.value || 'أسود';
    lines.forEach(imei => addBulkDeviceRow({ imei, color: defaultColor, silent: true }));

    updateRowNumbers();
    onBulkRowsChanged();

    showToast(`✅ تم لصق ${lines.length} IMEI بنجاح`, 'success');
  } catch (error) {
    Logger.error('Error pasting IMEIs:', error);
    showToast('خطأ في قراءة الحافظة - تأكد من السماح بالوصول', 'error');
  }
};

// تطبيق اللون على كل الصفوف
window.applyColorToAll = function() {
  const color = document.getElementById('bulkApplyColor')?.value?.trim();
  if (!color) {
    showToast('يرجى إدخال اللون أولاً', 'warning');
    return;
  }

  const tbody = document.getElementById('bulkDevicesBody');
  if (!tbody) return;

  const colorInputs = tbody.querySelectorAll('input[id^="bulkColor_"]');
  colorInputs.forEach(input => {
    input.value = color;
  });

  // الأجهزة اللي من غير IMEI بتاخد اللون ده وقت الحفظ (common.color)
  const qty = Math.max(0, parseInt(document.getElementById('bulkQtyNoImei')?.value || '0', 10) || 0);
  const filled = Array.from(colorInputs).filter(i => {
    const id = i.id.replace('bulkColor_', '');
    return document.getElementById(`bulkImei1_${id}`)?.value?.trim();
  }).length;
  showToast(`✅ تم تطبيق اللون "${color}" على ${filled + qty} جهاز`, 'success');
};

// تحديث الملخص
window.updateBulkSummary = function() {
  const tbody = document.getElementById('bulkDevicesBody');
  const costInput = document.getElementById('bulkCost');
  const countEl = document.getElementById('bulkDeviceCount');
  const totalEl = document.getElementById('bulkTotalCost');
  const saveCountEl = document.getElementById('bulkSaveCount');

  if (!tbody) return;

  // عد الأجهزة التي لها IMEI1
  // ⚠️ الإجمالي بيجمع تكلفة كل صف على حدة مش (عدد × تكلفة مشتركة): في وضع
  //    «موديلات مختلفة» كل صف ممكن يكون ليه تكلفته، والحساب القديم كان
  //    هيطلّع رقم غلط تمامًا للدفعات المختلطة.
  const sharedCost = parseFloat(costInput?.value) || 0;
  let deviceCount = 0;
  let total = 0;
  const rows = tbody.querySelectorAll('.bd-row');
  rows.forEach(row => {
    const imei1 = row.querySelector('input[id^="bulkImei1_"]')?.value?.trim();
    if (!imei1) return;
    deviceCount++;
    const rowCost = row.querySelector('input[id^="bulkRowCost_"]')?.value?.trim();
    total += (rowCost !== '' && rowCost != null) ? (parseFloat(rowCost) || 0) : sharedCost;
  });

  // 🔢 العدد من غير IMEI (م2) — بالتكلفة المشتركة
  const qtyNoImei = Math.max(0, Math.min(500, parseInt(document.getElementById('bulkQtyNoImei')?.value || '0', 10) || 0));
  deviceCount += qtyNoImei;
  total += qtyNoImei * sharedCost;

  if (countEl) countEl.textContent = deviceCount;
  if (totalEl) totalEl.textContent = fmt(total, 0);
  if (saveCountEl) saveCountEl.textContent = deviceCount;

  // شريحة العدّاد فوق القايمة + حالة الفراغ.
  // العدّاد بيقول «كام صف مكتوب» مش «كام صف موجود» — الفرق ده كان بيخلي
  // الزرار يقول (0) والمستخدم شايف 5 صفوف فاضية قدامه.
  const chip = document.getElementById('bulkListChip');
  const empty = document.getElementById('bulkListEmpty');
  const rowCount = rows.length;
  if (empty) empty.style.display = rowCount ? 'none' : '';
  if (chip) {
    const v = (typeof validateBulkRows === 'function') ? validateBulkRows() : { dupes: 0, short: 0 };
    const warn = (v.dupes || 0) + (v.short || 0);
    chip.classList.toggle('has-warn', warn > 0);
    if (!rowCount) chip.textContent = 'مفيش أجهزة لسه';
    else {
      let t = `${deviceCount} جهاز`;
      if (rowCount > deviceCount) t += ` · ${rowCount - deviceCount} صف فاضي`;
      if (v.dupes) t += ` · ⚠ ${v.dupes} مكرر`;
      if (v.short) t += ` · ⚠ ${v.short} رقم قصير`;
      chip.textContent = t;
    }
  }
};

// حفظ جميع الأجهزة
window.submitBulkAdd = async function() {
  const mixed = !!document.getElementById('bulkMixedMode')?.checked;
  let type = document.getElementById('bulkType')?.value?.trim();
  // 🏷️ «أخرى» = اسم الشركة المكتوب، مش كلمة Other
  const customBrand = document.getElementById('bulkCustomType')?.value?.trim() || '';
  if (type === 'Other') {
    if (!customBrand) {
      showToast('اكتب اسم الشركة', 'error');
      document.getElementById('bulkCustomType')?.focus();
      return;
    }
    type = customBrand;
  }
  const model = document.getElementById('bulkModel')?.value?.trim();

  // في الوضع العادي الشركة والموديل المشتركين إجباريين. في وضع «موديلات
  // مختلفة» ممكن يفضلوا فاضيين طالما كل صف حدّد بتاعه — والتحقق بيبقى
  // على مستوى الصف تحت.
  if (!mixed && !type) {
    showToast('يرجى اختيار الشركة', 'error');
    return;
  }

  if (!mixed && !model) {
    showToast('يرجى إدخال الموديل', 'error');
    return;
  }

  // جمع الأجهزة
  const tbody = document.getElementById('bulkDevicesBody');
  const rows = tbody.querySelectorAll('.bd-row');
  const devices = [];
  const incomplete = [];

  rows.forEach(row => {
    const rowId = row.id.replace('bulkRow_', '');
    const val = (prefix) => document.getElementById(`${prefix}_${rowId}`)?.value?.trim() || '';
    const imei1 = val('bulkImei1');
    if (!imei1) return;

    const imei2 = val('bulkImei2');
    const color = val('bulkColor') || 'أسود';
    const barcode = val('bulkBarcode');
    const dev = { imei1, imei2, color, short_code: barcode || null };
    // 🔋 نسبة البطارية لكل جهاز — الفاضية معناها «استخدم المشتركة»
    const rBattery = val('bulkBattery');
    if (rBattery !== '') dev.battery_health = Math.max(0, Math.min(100, parseFloat(rBattery) || 0));
    // 🔁 دورات الشحن لكل جهاز — الفاضية = المشتركة (السيرفر بيطبّق قاعدة أبل المستعمل)
    const rCycles = val('bulkCycles');
    if (rCycles !== '') dev.battery_cycles = rCycles;

    if (mixed) {
      // قيمة الصف بتغلب المشتركة، والفاضية معناها «استخدم المشتركة»
      let rType      = val('bulkRowType')    || type;
      // «أخرى» في الصف بتاخد اسم الشركة المكتوب فوق
      if (rType === 'Other') rType = customBrand;
      const rModel   = val('bulkRowModel')   || model;
      const rStorage = val('bulkRowStorage');
      const rCost    = val('bulkRowCost');
      const rPrice   = val('bulkRowPrice');
      const rRam     = val('bulkRowRam');

      if (!rType || !rModel) {
        incomplete.push(document.querySelector(`#bulkRow_${rowId} .row-num`)?.textContent || rowId);
        return;
      }
      dev.type = rType;
      dev.model = rModel;
      if (rStorage) dev.storage = rStorage;
      if (rRam) dev.ram = rRam;
      if (rCost !== '') dev.purchase_cost = parseFloat(rCost) || 0;
      if (rPrice !== '') dev.expected_price = parseFloat(rPrice) || 0;
    }

    devices.push(dev);
  });

  if (incomplete.length) {
    showToast(`الصفوف دي ناقصها الشركة أو الموديل: ${incomplete.join('، ')}`, 'error');
    return;
  }

  // 🛡️ حارس التسعير — القيمة المشتركة فوق أو قيمة الصف لو محدّدة
  if (typeof window.elosEnforcePricingPolicy === 'function') {
    const sharedCost = parseFloat(document.getElementById('bulkCost')?.value) || 0;
    const sharedSell = parseFloat(document.getElementById('bulkPrice')?.value) || 0;
    const sharedWholesale = parseFloat(document.getElementById('bulkWholesale')?.value) || 0;
    const okPrice = await window.elosEnforcePricingPolicy(devices.map(d => ({
      label: `${d.model || model || 'جهاز'}${d.imei1 ? ' · ' + d.imei1 : ''}`,
      cost: d.purchase_cost != null ? d.purchase_cost : sharedCost,
      sell: d.expected_price != null ? d.expected_price : sharedSell,
      wholesale: sharedWholesale
    })));
    if (!okPrice) return;
  }

  // 🔢 العدد من غير IMEI (م2) — بياخد الشركة والموديل المشتركين
  const qtyNoImei = Math.max(0, parseInt(document.getElementById('bulkQtyNoImei')?.value || '0', 10) || 0);
  if (qtyNoImei > 500) { showToast('أقصى عدد من غير IMEI في المرة 500 جهاز', 'error'); return; }
  if (qtyNoImei > 0 && (!type || !model)) {
    showToast('العدد من غير IMEI بياخد الشركة والموديل المشتركين — اختارهم فوق', 'error');
    return;
  }

  if (devices.length === 0 && qtyNoImei === 0) {
    showToast('امسح IMEI، أو اكتب «عدد من غير IMEI» لو مش محتاجه', 'error');
    return;
  }

  // التحقق من التكرار في القائمة نفسها
  const imeis = devices.map(d => d.imei1);
  const duplicates = imeis.filter((item, index) => imeis.indexOf(item) !== index);

  if (duplicates.length > 0) {
    showToast(`⚠️ IMEIs مكررة: ${duplicates.join(', ')}`, 'error');
    return;
  }

  // تجميع البيانات المشتركة
  const isStorageWarehouse = localStorage.getItem('isStorageWarehouse') === 'true';
  const currentWarehouseId = localStorage.getItem('currentWarehouseId');
  const selectedWarehouseId = document.getElementById('bulkWarehouse')?.value || '';
  // ⚠️ let مش const: السطر اللي تحت بيصفّره لو اتختار المخزن الرئيسي صراحةً —
  //    الـconst كان بيرمي TypeError فالإضافة كانت بتفشل في الحالة دي.
  let effectiveWarehouseId = (isStorageWarehouse && currentWarehouseId) ? currentWarehouseId : selectedWarehouseId;

  if (mainDeviceWarehouseId && String(effectiveWarehouseId) === String(mainDeviceWarehouseId)) {
    // Treat main devices warehouse as NULL (main inventory)
    effectiveWarehouseId = '';
  }

  const common = {
    type: type,
    model: model,
    storage: document.getElementById('bulkStorage')?.value || '',
    ram: document.getElementById('bulkRam')?.value || '',
    battery_health: document.getElementById('bulkBattery')?.value || '',
    battery_cycles: document.getElementById('bulkCycles')?.value || '', // 🔁 M187
    condition: document.getElementById('bulkCondition')?.value || 'used',
    has_box: document.getElementById('bulkBox')?.value || 'without_box',
    purchase_cost: parseFloat(document.getElementById('bulkCost')?.value) || 0,
    expected_price: parseFloat(document.getElementById('bulkPrice')?.value) || 0,
    wholesale_price: parseFloat(document.getElementById('bulkWholesale')?.value) || 0,
    location: document.getElementById('bulkLocation')?.value?.trim() || '',
    warehouse_id: effectiveWarehouseId || '',
    // 🏷️ إضافة متعددة من المخزن = إضافة يدوية (مش فاتورة مشتريات). «مصدر
    //    الإضافة» بيكتب اسم المورد وربطه على الأجهزة بس — زي «إضافة جهاز»
    //    الفردية (source=supplier) — ومن غير سجل شراء (skip_purchase_record تحت)
    //    فمفيش دين على المورد ولا تضخيم لتقارير المشتريات.
    ...bulkSourceFields(),
    quantity: qtyNoImei,
    // 🎨 لون الأجهزة اللي من غير IMEI = «لون الكل»
    color: document.getElementById('bulkApplyColor')?.value?.trim() || '',
    // 🧵 خانات الماكينة المشتركة — {} في الموبايل
    ...(window.ELOS_INDUSTRY ? ELOS_INDUSTRY.readMachineFields('bulk') : {})
  };

  // إرسال الطلب
  try {
    showToast('⏳ جاري إضافة الأجهزة...', 'info', 2000);

    const res = await fetch('elos-db://inventory-bulk-add', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ common, devices, skip_purchase_record: true })
    });

    const result = await res.json();

    if (res.ok && result.success) {
      showToast(`✅ تم إضافة ${result.added} جهاز بنجاح!`, 'success', 5000);

      // 📝 حفظ الموديل في هيستوري الاقتراحات
      rememberModelName(model);
      if (customBrand) rememberInvCustomBrand(customBrand);

      // إغلاق الموديل وتحديث القائمة
      closeBulkAddModal();
      InventoryCache.clear();
      await render();

      // 🏷️ ملصق الصنف (م2): ملصق واحد للموديل بدل ملصق لكل جهاز — مفيد
      //    خصوصاً للأجهزة اللي من غير IMEI (مالهاش حاجة تتمسح غيره)
      if (Array.isArray(result.skus) && result.skus.length && typeof BarcodeGenerator !== 'undefined' && BarcodeGenerator.printSkuLabels) {
        const names = result.skus.map(s => `${s.model} ${s.storage || ''}${s.ram ? ' / ' + s.ram : ''} (${s.count})`).join('، ');
        const want = typeof showConfirm === 'function'
          ? await showConfirm(`تطبع ملصق الصنف؟\n${names}`, '🏷️ طباعة', 'لأ', 'info')
          : false;
        if (want) await BarcodeGenerator.printSkuLabels(result.skus);
      }

      // عرض تفاصيل الأخطاء إن وجدت
      if (result.errors && result.errors.length > 0) {
        setTimeout(() => {
          showToast(`⚠️ ${result.errors.length} جهاز فشل في الإضافة - راجع السجل`, 'warning', 5000);
          Logger.warn('Bulk add errors:', result.errors);
        }, 1000);
      }
    } else {
      showToast(result.error || 'خطأ في الإضافة', 'error');
    }
  } catch (error) {
    Logger.error('Error in bulk add:', error);
    showToast('خطأ في الاتصال بالسيرفر', 'error');
  }
};

// ═════════════════════════════════════
// 🏷️ الشركات المخصصة — الشركة اللي اتكتبت مرة تحت «أخرى» بتبقى
//    اختيار أساسي في قوائم الإضافة/التعديل/الفلتر (نفس نمط purchases.js)
// ═════════════════════════════════════
const INV_BUILTIN_BRANDS = ['Apple', 'Samsung', 'Oppo', 'Realme', 'Vivo', 'Huawei', 'Xiaomi', 'Nokia', 'Other'];
let invCustomBrands = [];

async function loadInvCustomBrands() {
  try {
    const res = await fetch('elos-db://device-brands');
    if (!res.ok) return invCustomBrands;
    const list = await res.json();
    const builtin = new Set(INV_BUILTIN_BRANDS.map(b => b.toLowerCase()));
    invCustomBrands = (Array.isArray(list) ? list : [])
      .map(b => String(b).trim())
      .filter(b => b && b !== 'أخرى' && !builtin.has(b.toLowerCase()));
  } catch (e) {
    Logger.warn('[BRANDS] Load error:', e);
  }
  return invCustomBrands;
}

// حقن الشركات المخصصة قبل خيار «أخرى» (مع منع التكرار case-insensitive)
function injectInvCustomBrandOptions(selectEl) {
  if (!selectEl) return;
  const existing = new Set(Array.from(selectEl.options).map(o => o.value.toLowerCase()));
  const otherOption = Array.from(selectEl.options).find(o => o.value === 'Other');
  invCustomBrands.forEach(brand => {
    if (existing.has(brand.toLowerCase())) return;
    const opt = document.createElement('option');
    opt.value = brand;
    opt.textContent = brand;
    opt.dataset.customBrand = '1';
    selectEl.insertBefore(opt, otherOption || null);
  });
}

function refreshInvBrandSelects() {
  injectInvCustomBrandOptions(document.getElementById('addType'));
  injectInvCustomBrandOptions(document.getElementById('editType'));
  injectInvCustomBrandOptions(document.getElementById('fType'));
  injectInvCustomBrandOptions(document.getElementById('bulkType'));
}

// بعد حفظ جهاز بشركة جديدة — تبقى اختيار أساسي فوراً من غير refetch
function rememberInvCustomBrand(name) {
  const clean = String(name || '').trim();
  if (!clean) return;
  const builtin = new Set(INV_BUILTIN_BRANDS.map(b => b.toLowerCase()));
  if (builtin.has(clean.toLowerCase())) return;
  if (invCustomBrands.some(b => b.toLowerCase() === clean.toLowerCase())) return;
  invCustomBrands.push(clean);
  refreshInvBrandSelects();
}

// ═════════════════════════════════════
// 📝 اقتراحات الموديلات — الموديل اللي اتكتب مرة بيتقترح تلقائياً
//    المصدر: localStorage (كل اللي اتكتب قبل كده حتى لو الجهاز اتباع)
//    + موديلات المخزون المحمّل حالياً
// ═════════════════════════════════════
const MODEL_HISTORY_KEY = 'elos_device_model_history';
const MODEL_HISTORY_MAX = 300;

function loadModelHistory() {
  try {
    const raw = JSON.parse(localStorage.getItem(MODEL_HISTORY_KEY) || '[]');
    return Array.isArray(raw) ? raw.filter(m => typeof m === 'string' && m.trim()) : [];
  } catch (e) { return []; }
}

// حفظ موديل في الهيستوري — الأحدث الأول، من غير تكرار (case-insensitive)
function rememberModelName(model) {
  const clean = String(model || '').trim();
  if (clean.length < 2) return;
  try {
    const history = loadModelHistory();
    const filtered = history.filter(m => m.toLowerCase() !== clean.toLowerCase());
    filtered.unshift(clean);
    localStorage.setItem(MODEL_HISTORY_KEY, JSON.stringify(filtered.slice(0, MODEL_HISTORY_MAX)));
  } catch (e) { /* localStorage ممكن يكون ممتلي — مش مشكلة حرجة */ }
  populateModelSuggestions();
}

// ملء الـ datalist: الهيستوري الأول (الأحدث فالأقدم) + موديلات المخزون الحالي
function populateModelSuggestions() {
  const datalist = document.getElementById('modelSuggestions');
  if (!datalist) return;

  const seen = new Set();
  const suggestions = [];
  const push = (m) => {
    const clean = String(m || '').trim();
    if (clean.length < 2) return;
    const key = clean.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    suggestions.push(clean);
  };

  loadModelHistory().forEach(push);
  (currentList || []).forEach(d => push(d.model));

  datalist.innerHTML = suggestions
    .slice(0, MODEL_HISTORY_MAX)
    .map(m => `<option value="${m.replace(/"/g, '&quot;')}"></option>`)
    .join('');
}

// ═════════════════════════════════════
// 💾 السعة — قائمة اختيار + «أخرى» للقيم النادرة
// ═════════════════════════════════════
window.toggleAddStorageCustom = function() {
  const sel = document.getElementById('addStorage');
  const custom = document.getElementById('addStorageCustom');
  if (!sel || !custom) return;
  const isCustom = sel.value === '__custom__';
  custom.style.display = isCustom ? 'block' : 'none';
  if (isCustom) custom.focus(); else custom.value = '';
};

window.toggleEditStorageCustom = function() {
  const sel = document.getElementById('editStorage');
  const custom = document.getElementById('editStorageCustom');
  if (!sel || !custom) return;
  const isCustom = sel.value === '__custom__';
  custom.style.display = isCustom ? 'block' : 'none';
  if (isCustom) custom.focus(); else custom.value = '';
};

// قراءة قيمة السعة من (select + خانة أخرى)
function getStorageValue(selectId, customId) {
  const sel = document.getElementById(selectId);
  if (!sel) return '';
  if (sel.value === '__custom__') {
    return (document.getElementById(customId)?.value || '').trim();
  }
  return sel.value.trim();
}

// تعبئة select السعة بقيمة محفوظة — لو مش في القائمة تتضاف كخيار مؤقت
function setStorageSelectValue(selectId, value) {
  const sel = document.getElementById(selectId);
  if (!sel) return;
  const clean = String(value || '').trim();
  // نضّف الخيارات المؤقتة من فتحة سابقة
  sel.querySelectorAll('option[data-temp="1"]').forEach(o => o.remove());
  if (!clean) { sel.value = ''; }
  else if (Array.from(sel.options).some(o => o.value === clean)) {
    sel.value = clean;
  } else {
    const opt = document.createElement('option');
    opt.value = clean;
    opt.textContent = clean;
    opt.dataset.temp = '1';
    const customOption = Array.from(sel.options).find(o => o.value === '__custom__');
    sel.insertBefore(opt, customOption || null);
    sel.value = clean;
  }
  // إخفاء خانة «أخرى» لو كانت ظاهرة
  if (selectId === 'addStorage') window.toggleAddStorageCustom();
  else if (selectId === 'editStorage') window.toggleEditStorageCustom();
}

// ═════════════════════════════════════
// 🚀 INITIALIZATION
// ═════════════════════════════════════
(async function init() {
  Logger.log('📦 ElOs Inventory System - Enhanced Version');
  Logger.log('✨ Loading...');

  try {
    initSortHandlers();
    // Load warehouses first so main warehouse mapping is ready
    await loadDeviceWarehouses();
    await render();

    // 🏷️ الشركات المخصصة في قوائم الإضافة/التعديل/الفلتر
    // (مش بنستنى التحميل — مش شرط لعرض الأجهزة)
    loadInvCustomBrands().then(refreshInvBrandSelects);

    // 📝 اقتراحات الموديلات (هيستوري + المخزون المحمّل)
    populateModelSuggestions();

    
    // 🗑️ تنبيه «يوجد N جهاز مباع — يُنصح بأرشفتها» اتشال.
    //    كان بينط بعد 40 ثانية من فتح الصفحة عشان المباع كان بيفضل ظاهر في
    //    المخزن لحد ما المستخدم يأرشفه بإيده. دلوقتي المباع بيروح الأرشيف
    //    لوحده (مخفي من «كل الحالات»)، فالتنبيه بقى بينصح بشغل مابقاش
    //    ليه لازمة — ونطّة كل 40 ثانية بلا فعل مطلوب دي إزعاج.
    
    Logger.log('✅ Inventory ready!');
    Logger.log('⌨️ Keyboard shortcuts:');
    Logger.log('  - Ctrl/Cmd + F: Focus search');
    Logger.log('  - Ctrl/Cmd + N: Add new device');
    Logger.log('  - Escape: Close modals');
    Logger.log('  - Click column headers to sort');
  } catch (error) {
    Logger.error('❌ Init error:', error);
    showToast('حدث خطأ أثناء تحميل النظام', 'error');
  }
})();
// ═══════════════════════════════════════
// 🏷️ تسعير تلقائي بنسبة ربح (js/auto-price.js) — اقتراح في خانة سعر البيع
//    من التكلفة؛ أي سعر المستخدم كتبه بإيده مابيتلمسش، والتعديل بيملا الفاضي بس
// ═══════════════════════════════════════
(function bindDeviceAutoPrice() {
  const AP = window.ElosAutoPrice;
  if (!AP) return;
  const $ = (id) => document.getElementById(id);
  AP.bind($('addCost'), $('addPrice'), 'devices');
  AP.bind($('editCost'), $('editPrice'), 'devices');
  AP.bind($('bulkCost'), $('bulkPrice'), 'devices');
  // صفوف «موديلات مختلفة»: تكلفة الصف ← سعر الصف
  AP.delegate($('bulkDevicesBody'), 'input[id^="bulkRowCost_"]', 'input[id^="bulkRowPrice_"]', 'devices', { row: '.bd-row' });
})();

