// 📱 DEVICES REPORT
// ═══════════════════════════════════════════════════════════════
async function loadDevicesReport() {
  const [summaryRes] = await Promise.all([
    fetch('elos-db://inventory?report_summary=true'),
    loadDevicesReportPage()
  ]);
  const summary = summaryRes.ok ? await summaryRes.json() : { total: 0, statusCounts: {}, brandCounts: {} };
  const statusCounts = summary.statusCounts || {};
  const stockValue = Number(summary.stockValue) || 0;
  const soldValue = Number(summary.soldValue) || 0;
  const soldCost = Number(summary.soldCost) || 0;
  const profit = soldValue - soldCost;

  document.getElementById('devicesStats').innerHTML = `
    <div class="kpi-chip cyan"><div class="stat-header"><span class="stat-icon">📱</span></div><div class="stat-label">إجمالي الأجهزة</div><div class="stat-value">${summary.total || 0}</div></div>
    <div class="kpi-chip green"><div class="stat-header"><span class="stat-icon">✅</span></div><div class="stat-label">متاح للبيع</div><div class="stat-value">${statusCounts.in_stock || 0}</div><div class="stat-desc">${fmtMoney(stockValue, { abbrev: false })}</div></div>
    <div class="kpi-chip purple"><div class="stat-header"><span class="stat-icon">💰</span></div><div class="stat-label">مباع</div><div class="stat-value">${statusCounts.sold || 0}</div><div class="stat-desc">${fmtMoney(soldValue, { abbrev: false })}</div></div>
    <div class="kpi-chip orange"><div class="stat-header"><span class="stat-icon">🔧</span></div><div class="stat-label">صيانة</div><div class="stat-value">${statusCounts.maintenance || 0}</div></div>
    <div class="kpi-chip ${profit >= 0 ? 'green' : 'red'}"><div class="stat-header"><span class="stat-icon">📈</span></div><div class="stat-label">الربح من الأجهزة</div><div class="stat-value" style="color:${profit >= 0 ? 'var(--success)' : 'var(--danger)'}">${fmtMoney(profit, { abbrev: false })}</div></div>
  `;

  const brandCounts = summary.brandCounts || {};
  const brandFilter = document.getElementById('deviceBrandFilter');
  const selectedBrand = brandFilter.value;
  brandFilter.innerHTML = '<option value="">الكل</option>' + Object.keys(brandCounts).map(b => `<option value="${escapeHtml(b)}">${escapeHtml(b)}</option>`).join('');
  brandFilter.value = selectedBrand;
  createDevicesCharts(statusCounts, brandCounts);
}

async function loadDevicesReportPage() {
  const state = reportTableState.devices;
  const params = new URLSearchParams({ page: state.page, pageSize: REPORT_TABLE_PAGE_SIZE });
  const status = document.getElementById('deviceStatusFilter')?.value;
  const brand = document.getElementById('deviceBrandFilter')?.value;
  const search = document.getElementById('deviceSearch')?.value.trim();
  if (status) params.set('status', status);
  if (brand) params.set('type', brand);
  if (search) params.set('imei', search);
  const response = await fetch(`elos-db://inventory?${params}`);
  const data = response.ok ? await response.json() : {};
  state.rows = data.data || [];
  state.total = Number(data.pagination?.total) || 0;
  state.page = Number(data.pagination?.page) || 1;
  renderDevicesTable(state.rows, state.total, state.page);
}

function createDevicesCharts(statusCounts, brandCounts) {
  const statusCtx = document.getElementById('devicesStatusChart');
  if (statusCtx) {
    if (charts.devicesStatus) charts.devicesStatus.destroy();
    charts.devicesStatus = new Chart(statusCtx, { type: 'doughnut', data: { labels: ['متاح', 'مباع', 'صيانة', 'محجوز'], datasets: [{ data: [statusCounts.in_stock || 0, statusCounts.sold || 0, statusCounts.maintenance || 0, statusCounts.reserved || 0], backgroundColor: ['#10b981', '#3b82f6', '#f59e0b', '#a855f7'], borderWidth: 0 }] }, options: { responsive: true, maintainAspectRatio: false, plugins: { legend: { position: 'bottom', labels: { color: '#8b93a6' } } } } });
  }
  const brandCtx = document.getElementById('devicesBrandChart');
  if (brandCtx) {
    if (charts.devicesBrand) charts.devicesBrand.destroy();
    charts.devicesBrand = new Chart(brandCtx, { type: 'bar', data: { labels: Object.keys(brandCounts), datasets: [{ label: 'عدد الأجهزة', data: Object.values(brandCounts), backgroundColor: '#3b82f6', borderRadius: 6 }] }, options: getBarChartOptions() });
  }
}

function renderDevicesTable(devices, total = devices.length, page = 1) {
  const container = document.getElementById('devicesTableBody');
  document.getElementById('devicesCount').textContent = `${total} جهاز`;
  const cap = document.getElementById('devicesTableCap');
  if (cap) cap.textContent = `معروض ${devices.length} من إجمالي ${total}`;
  document.getElementById('devicesPrevPage')?.toggleAttribute('disabled', page <= 1);
  document.getElementById('devicesNextPage')?.toggleAttribute('disabled', page * REPORT_TABLE_PAGE_SIZE >= total);
  if (!devices.length) { container.innerHTML = '<tr><td colspan="9" class="empty-state">لا توجد أجهزة</td></tr>'; return; }
  const offset = (page - 1) * REPORT_TABLE_PAGE_SIZE;
  container.innerHTML = devices.map((d, i) => {
    const profit = (parseFloat(d.sell_price) || 0) - (parseFloat(d.discount) || 0) - (parseFloat(d.purchase_cost) || 0);
    const imei = d.imei1 || d.imei2 || d.imei || '-';
    const brand = d.type || d.brand || '';
    const warehouseName = d.warehouse_display_name || d.warehouse_name || 'مخزن الأجهزة الرئيسي';
    return `<tr><td>${offset + i + 1}</td><td><strong>${brand} ${d.model || ''}</strong></td><td style="direction:ltr;text-align:right">${imei}</td><td><span class="badge badge-info">${escapeHtml(warehouseName)}</span></td><td><span class="badge ${getStatusBadge(d.status)}">${getStatusLabel(d.status)}</span></td><td>${costCell(d.purchase_cost)}</td><td>${d.status === 'sold' ? fmtMoney(d.sell_price, { abbrev: false }) : '-'}</td><td style="color:${profit >= 0 ? 'var(--success)' : 'var(--danger)'}">${d.status === 'sold' ? fmtMoney(profit, { abbrev: false }) : '-'}</td><td>${formatDate(d.purchase_date || d.created_at)}</td></tr>`;
  }).join('');
}

async function filterDevicesReport() {
  reportTableState.devices.page = 1;
  await loadDevicesReportPage();
}

async function changeDevicesReportPage(delta) {
  const state = reportTableState.devices;
  const next = state.page + delta;
  if (next < 1 || (next - 1) * REPORT_TABLE_PAGE_SIZE >= state.total) return;
  state.page = next;
  await loadDevicesReportPage();
}
// ═══════════════════════════════════════════════════════════════
// 🎧 ACCESSORIES REPORT
// ═══════════════════════════════════════════════════════════════
async function loadAccessoriesReport() {
  const stockThreshold = parseInt((JSON.parse(localStorage.getItem('appSettings') || '{}')).stockThreshold, 10) || 5;
  const [summaryRes] = await Promise.all([
    fetch(`elos-db://accessories?report_summary=true&threshold=${stockThreshold}`),
    loadAccessoriesReportPage()
  ]);
  const summary = summaryRes.ok ? await summaryRes.json() : { total: 0, totalQty: 0, stockValue: 0, lowStock: 0, categoryQty: {} };
  const accessorySales = reportsData.accessorySales || [];
  const totalSales = accessorySales.reduce((sum, s) => {
    const qty = Math.abs(parseFloat(s.quantity) || 0);
    const price = parseFloat(s.unit_price) || parseFloat(s.total_price) / qty || 0;
    return sum + (qty * price);
  }, 0);
  const totalCost = accessorySales.reduce((sum, s) => {
    const qty = Math.abs(parseFloat(s.quantity) || 0);
    return sum + (qty * (parseFloat(s.purchase_price) || 0));
  }, 0);
  const profit = totalSales - totalCost;

  document.getElementById('accessoriesStats').innerHTML = `
    <div class="kpi-chip cyan"><div class="stat-header"><span class="stat-icon">🎧</span></div><div class="stat-label">أنواع الإكسسوارات</div><div class="stat-value">${summary.total || 0}</div></div>
    <div class="kpi-chip green"><div class="stat-header"><span class="stat-icon">📦</span></div><div class="stat-label">إجمالي الكميات</div><div class="stat-value">${summary.totalQty || 0}</div><div class="stat-desc">${fmtMoney(summary.stockValue || 0, { abbrev: false })} قيمة</div></div>
    <div class="kpi-chip purple"><div class="stat-header"><span class="stat-icon">💰</span></div><div class="stat-label">إجمالي المبيعات</div><div class="stat-value">${fmtMoney(totalSales, { abbrev: false })}</div></div>
    <div class="kpi-chip ${profit >= 0 ? 'green' : 'red'}"><div class="stat-header"><span class="stat-icon">📈</span></div><div class="stat-label">الربح</div><div class="stat-value" style="color:${profit >= 0 ? 'var(--success)' : 'var(--danger)'}">${fmtMoney(profit, { abbrev: false })}</div></div>
    <div class="kpi-chip ${(summary.lowStock || 0) > 0 ? 'red' : 'green'}"><div class="stat-header"><span class="stat-icon">⚠️</span></div><div class="stat-label">مخزون منخفض</div><div class="stat-value">${summary.lowStock || 0}</div></div>
  `;
  createAccessoriesCharts(summary.categoryQty || {}, accessorySales);
}

async function loadAccessoriesReportPage() {
  const state = reportTableState.accessories;
  const threshold = parseInt((JSON.parse(localStorage.getItem('appSettings') || '{}')).stockThreshold, 10) || 5;
  const params = new URLSearchParams({ page: state.page, pageSize: REPORT_TABLE_PAGE_SIZE, threshold });
  const category = document.getElementById('accessoryCategoryFilter')?.value;
  const stock = document.getElementById('accessoryStockFilter')?.value;
  const search = document.getElementById('accessorySearch')?.value.trim();
  if (category) params.set('category', category);
  if (stock) params.set('stock', stock);
  if (search) params.set('search', search);
  const response = await fetch(`elos-db://accessories?${params}`);
  const data = response.ok ? await response.json() : {};
  state.rows = data.rows || [];
  state.total = Number(data.total) || 0;
  state.page = Number(data.page) || 1;
  await renderAccessoriesTable(state.rows, state.total, state.page);
}

function createAccessoriesCharts(categoryCounts, sales) {
  const catCtx = document.getElementById('accessoriesCategoryChart');
  if (catCtx) {
    if (charts.accessoriesCategory) charts.accessoriesCategory.destroy();
    const catLabels = { case: 'جرابات', charger: 'شواحن', headphone: 'سماعات', cable: 'كابلات', screen: 'واقي شاشة', other: 'أخرى' };
    charts.accessoriesCategory = new Chart(catCtx, { type: 'doughnut', data: { labels: Object.keys(categoryCounts).map(k => catLabels[k] || k), datasets: [{ data: Object.values(categoryCounts), backgroundColor: ['#3b82f6', '#10b981', '#f59e0b', '#a855f7', '#ec4899', '#6b7280'], borderWidth: 0 }] }, options: { responsive: true, maintainAspectRatio: false, plugins: { legend: { position: 'bottom', labels: { color: '#8b93a6' } } } } });
  }
  const salesCtx = document.getElementById('accessoriesSalesChart');
  if (salesCtx) {
    if (charts.accessoriesSales) charts.accessoriesSales.destroy();
    const last7Days = getLast7Days();
    // ⚠️ حركات الإكسسوار فيها created_at وtotal_price — مش sale_date/total
    const salesByDay = last7Days.map(day => sales.filter(s => String(s.sale_date || s.created_at || '').startsWith(day)).reduce((sum, s) => sum + (parseFloat(s.total) || Math.abs(parseFloat(s.total_price)) || 0), 0));
    charts.accessoriesSales = new Chart(salesCtx, { type: 'bar', data: { labels: last7Days.map(d => formatShortDate(d)), datasets: [{ label: 'المبيعات', data: salesByDay, backgroundColor: '#a855f7', borderRadius: 6 }] }, options: getBarChartOptions() });
  }
}

async function renderAccessoriesTable(accessories, total = accessories.length, page = 1) {
  const container = document.getElementById('accessoriesTableBody');
  document.getElementById('accessoriesCount').textContent = `${total} منتج`;
  const cap = document.getElementById('accessoriesTableCap');
  if (cap) cap.textContent = `معروض ${accessories.length} من إجمالي ${total}`;
  document.getElementById('accessoriesPrevPage')?.toggleAttribute('disabled', page <= 1);
  document.getElementById('accessoriesNextPage')?.toggleAttribute('disabled', page * REPORT_TABLE_PAGE_SIZE >= total);
  if (!accessories.length) { container.innerHTML = '<tr><td colspan="9" class="empty-state">لا توجد إكسسوارات</td></tr>'; return; }
  const catLabels = { case: 'جرابات', charger: 'شواحن', headphone: 'سماعات', cable: 'كابلات', screen: 'واقي شاشة', other: 'أخرى' };
  let warehousesMap = {};
  try {
    const warehousesRes = await fetch('elos-db://warehouses');
    if (warehousesRes.ok) {
      const warehousesData = await warehousesRes.json();
      (Array.isArray(warehousesData) ? warehousesData : (warehousesData.warehouses || [])).forEach(w => { warehousesMap[w.id] = w.name; });
    }
  } catch (e) { Logger.warn('[REPORTS] Could not load warehouses for accessories:', e); }
  const offset = (page - 1) * REPORT_TABLE_PAGE_SIZE;
  container.innerHTML = accessories.map((a, i) => {
    const qty = parseInt(a.quantity) || 0;
    const minStock = parseInt(a.min_stock) || 5;
    const purchasePrice = parseFloat(a.purchase_price ?? a.cost_price) || 0;
    const sellPrice = parseFloat(a.sell_price ?? a.sale_price) || 0;
    const soldQty = parseInt(a.sold_qty ?? a.sales_count) || 0;
    const profit = (sellPrice - purchasePrice) * soldQty;
    const warehouseName = a.warehouse_name || (a.warehouse_id ? warehousesMap[a.warehouse_id] : null) || 'مخزن الإكسسوارات الرئيسي';
    return `<tr><td>${offset + i + 1}</td><td><strong>${a.name || '-'}</strong></td><td><span class="badge badge-purple">${catLabels[a.category] || a.category || '-'}</span></td><td><span class="badge badge-info">${escapeHtml(warehouseName)}</span></td><td><span style="color:${qty <= minStock ? 'var(--danger)' : 'var(--success)'}; font-weight:700">${qty}</span></td><td>${costCell(purchasePrice)}</td><td>${fmtMoney(sellPrice, { abbrev: false })}</td><td>${soldQty}</td><td style="color:${profit >= 0 ? 'var(--success)' : 'var(--danger)'}">${fmtMoney(profit, { abbrev: false })}</td></tr>`;
  }).join('');
}

async function filterAccessoriesReport() {
  reportTableState.accessories.page = 1;
  await loadAccessoriesReportPage();
}

async function changeAccessoriesReportPage(delta) {
  const state = reportTableState.accessories;
  const next = state.page + delta;
  if (next < 1 || (next - 1) * REPORT_TABLE_PAGE_SIZE >= state.total) return;
  state.page = next;
  await loadAccessoriesReportPage();
}
// ═══════════════════════════════════════════════════════════════
// 🔩 REPAIR PARTS REPORT
// ═══════════════════════════════════════════════════════════════
async function loadRepairPartsReport() {
  await ensureReportData('repairParts');
  const parts = reportsData.repairParts || [];
  const posSales = reportsData.repairPartsPosSales || [];
  const maintenanceSales = reportsData.repairPartsSales || [];

  const totalQty = parts.reduce((sum, p) => sum + (parseFloat(p.qty) || 0), 0);
  const stockValue = parts.reduce((sum, p) => sum + (parseFloat(p.unit_cost) || 0) * (parseFloat(p.qty) || 0), 0);

  // حساب إجمالي مبيعات POS
  const totalPosSales = posSales.reduce((sum, s) => sum + (parseFloat(s.total_price) || 0), 0);
  // حساب إجمالي مبيعات الصيانة
  const totalMaintenanceSales = maintenanceSales.reduce((sum, s) => {
    const qty = Math.abs(parseFloat(s.qty) || 0);
    const price = parseFloat(s.unit_price) || 0;
    return sum + (qty * price);
  }, 0);
  const totalSales = totalPosSales + totalMaintenanceSales;

  // حساب التكلفة
  const totalPosCost = posSales.reduce((sum, s) => sum + (parseFloat(s.cost_price) || 0) * (parseFloat(s.quantity) || 0), 0);
  const totalMaintenanceCost = maintenanceSales.reduce((sum, s) => {
    const qty = Math.abs(parseFloat(s.qty) || 0);
    const cost = parseFloat(s.unit_cost) || 0;
    return sum + (qty * cost);
  }, 0);
  const profit = totalSales - (totalPosCost + totalMaintenanceCost);

  const stockThreshold = parseInt((JSON.parse(localStorage.getItem('appSettings') || '{}')).stockThreshold, 10) || 5;
  const lowStock = parts.filter(p => (parseFloat(p.qty) || 0) <= (parseFloat(p.min_qty) || stockThreshold) && (parseFloat(p.qty) || 0) > 0).length;
  const outOfStock = parts.filter(p => (parseFloat(p.qty) || 0) <= 0).length;

  // Stats
  document.getElementById('repairPartsStats').innerHTML = `
    <div class="kpi-chip cyan">
      <div class="stat-header"><span class="stat-icon">🔩</span></div>
      <div class="stat-label">أنواع القطع</div>
      <div class="stat-value">${parts.length}</div>
    </div>
    <div class="kpi-chip green">
      <div class="stat-header"><span class="stat-icon">📦</span></div>
      <div class="stat-label">إجمالي الكميات</div>
      <div class="stat-value">${totalQty}</div>
      <div class="stat-desc">${fmtMoney(stockValue, { abbrev: false })} قيمة</div>
    </div>
    <div class="kpi-chip purple">
      <div class="stat-header"><span class="stat-icon">💰</span></div>
      <div class="stat-label">إجمالي المبيعات</div>
      <div class="stat-value">${fmtMoney(totalSales, { abbrev: false })}</div>
    </div>
    <div class="kpi-chip ${profit >= 0 ? 'green' : 'red'}">
      <div class="stat-header"><span class="stat-icon">📈</span></div>
      <div class="stat-label">الربح</div>
      <div class="stat-value" style="color:${profit >= 0 ? 'var(--success)' : 'var(--danger)'}">${fmtMoney(profit, { abbrev: false })}</div>
    </div>
    <div class="kpi-chip ${lowStock > 0 ? 'red' : 'green'}">
      <div class="stat-header"><span class="stat-icon">⚠️</span></div>
      <div class="stat-label">مخزون منخفض</div>
      <div class="stat-value">${lowStock}</div>
      <div class="stat-desc">${outOfStock} نفذ</div>
    </div>
  `;

  // ملء فلتر التصنيفات ديناميكياً
  const categories = [...new Set(parts.map(p => p.category).filter(Boolean))].sort();
  const catFilter = document.getElementById('repairPartCategoryFilter');
  const currentCat = catFilter.value;
  catFilter.innerHTML = '<option value="">الكل</option>' + categories.map(c => `<option value="${c}">${escapeHtml(c)}</option>`).join('');
  catFilter.value = currentCat;

  // Charts
  createRepairPartsCharts(parts, posSales);

  // Table
  await renderRepairPartsTable(parts);
}

function createRepairPartsCharts(parts, sales) {
  // Category Chart
  const catCtx = document.getElementById('repairPartsCategoryChart');
  if (catCtx) {
    if (charts.repairPartsCategory) charts.repairPartsCategory.destroy();

    const catCounts = {};
    parts.forEach(p => {
      const cat = p.category || 'بدون تصنيف';
      catCounts[cat] = (catCounts[cat] || 0) + (parseFloat(p.qty) || 0);
    });

    // ترتيب التصنيفات حسب الكمية (أكبر أولاً) وعرض أول 10
    const sorted = Object.entries(catCounts).sort((a, b) => b[1] - a[1]);
    const topCategories = sorted.slice(0, 10);
    if (sorted.length > 10) {
      const othersQty = sorted.slice(10).reduce((s, [, v]) => s + v, 0);
      topCategories.push(['أخرى', othersQty]);
    }

    const colors = ['#3b82f6', '#10b981', '#f59e0b', '#a855f7', '#ec4899', '#6b7280', '#ef4444', '#14b8a6', '#f97316', '#8b5cf6', '#64748b'];

    charts.repairPartsCategory = new Chart(catCtx, {
      type: 'doughnut',
      data: {
        labels: topCategories.map(([k]) => k),
        datasets: [{
          data: topCategories.map(([, v]) => v),
          backgroundColor: colors.slice(0, topCategories.length),
          borderWidth: 0
        }]
      },
      options: { responsive: true, maintainAspectRatio: false, plugins: { legend: { position: 'bottom', labels: { color: '#8b93a6' } } } }
    });
  }

  // Sales Chart
  const salesCtx = document.getElementById('repairPartsSalesChart');
  if (salesCtx) {
    if (charts.repairPartsSales) charts.repairPartsSales.destroy();

    const last7Days = getLast7Days();
    const salesByDay = last7Days.map(day => {
      return sales.filter(s => s.created_at?.startsWith(day)).reduce((sum, s) => sum + (parseFloat(s.total_price) || 0), 0);
    });

    charts.repairPartsSales = new Chart(salesCtx, {
      type: 'bar',
      data: {
        labels: last7Days.map(d => formatShortDate(d)),
        datasets: [{
          label: 'المبيعات',
          data: salesByDay,
          backgroundColor: '#3b82f6',
          borderRadius: 6
        }]
      },
      options: getBarChartOptions()
    });
  }
}

async function renderRepairPartsTable(parts) {
  const container = document.getElementById('repairPartsTableBody');
  document.getElementById('repairPartsCount').textContent = `${parts.length} قطعة`;

  if (!parts.length) {
    container.innerHTML = '<tr><td colspan="9" class="empty-state">لا توجد قطع غيار</td></tr>';
    return;
  }

  // جلب قائمة المخازن لربط warehouse_id بأسماء المخازن
  let warehousesMap = {};
  try {
    const warehousesRes = await fetch('elos-db://warehouses');
    if (warehousesRes.ok) {
      const warehousesData = await warehousesRes.json();
      const warehouses = Array.isArray(warehousesData) ? warehousesData : (warehousesData.warehouses || []);
      warehouses.forEach(w => {
        warehousesMap[w.id] = w.name;
      });
    }
  } catch (e) {
    Logger.warn('[REPORTS] Could not load warehouses for repair parts:', e);
  }

  // حساب المبيعات لكل قطعة من بيانات POS + الصيانة
  const posSales = reportsData.repairPartsPosSales || [];
  const maintenanceSales = reportsData.repairPartsSales || [];
  const salesByPartId = {};
  posSales.forEach(s => {
    const partId = s.part_id;
    if (!salesByPartId[partId]) salesByPartId[partId] = { qty: 0, revenue: 0, cost: 0 };
    salesByPartId[partId].qty += (parseFloat(s.quantity) || 0);
    salesByPartId[partId].revenue += (parseFloat(s.total_price) || 0);
    salesByPartId[partId].cost += (parseFloat(s.cost_price) || 0) * (parseFloat(s.quantity) || 0);
  });
  // ✅ إضافة مبيعات الصيانة (repair_ticket_parts)
  maintenanceSales.forEach(s => {
    const partId = s.part_id;
    if (!salesByPartId[partId]) salesByPartId[partId] = { qty: 0, revenue: 0, cost: 0 };
    const qty = Math.abs(parseFloat(s.qty) || 0);
    salesByPartId[partId].qty += qty;
    salesByPartId[partId].revenue += qty * (parseFloat(s.unit_price) || 0);
    salesByPartId[partId].cost += qty * (parseFloat(s.unit_cost) || 0);
  });

  container.innerHTML = parts.map((p, i) => {
    const qty = parseFloat(p.qty) || 0;
    const minQty = parseFloat(p.min_qty) || 5;
    const isLow = qty <= minQty && qty > 0;
    const isOut = qty <= 0;
    const unitCost = parseFloat(p.unit_cost) || 0;
    const sellPrice = parseFloat(p.sell_price) || 0;
    const warehouseName = p.warehouse_name || (p.warehouse_id ? warehousesMap[p.warehouse_id] : null) || 'مخزن قطع الغيار الرئيسي';

    const partSales = salesByPartId[p.id] || { qty: 0, revenue: 0, cost: 0 };
    const profit = partSales.revenue - partSales.cost;

    return `
      <tr>
        <td>${i + 1}</td>
        <td><strong>${escapeHtml(p.name || '-')}</strong></td>
        <td><span class="badge badge-purple">${escapeHtml(p.category || '-')}</span></td>
        <td><span class="badge badge-info">${escapeHtml(warehouseName)}</span></td>
        <td><span style="color:${isOut ? 'var(--danger)' : isLow ? '#f59e0b' : 'var(--success)'}; font-weight:700">${qty}</span></td>
        <td>${costCell(unitCost)}</td>
        <td>${fmtMoney(sellPrice, { abbrev: false })}</td>
        <td>${partSales.qty}</td>
        <td style="color:${profit >= 0 ? 'var(--success)' : 'var(--danger)'}">${fmtMoney(profit, { abbrev: false })}</td>
      </tr>
    `;
  }).join('');
}

async function filterRepairPartsReport() {
  const category = document.getElementById('repairPartCategoryFilter').value;
  const stock = document.getElementById('repairPartStockFilter').value;
  const search = document.getElementById('repairPartSearch').value.toLowerCase();

  let filtered = reportsData.repairParts || [];

  if (category) filtered = filtered.filter(p => p.category === category);
  if (stock === 'low') filtered = filtered.filter(p => (parseFloat(p.qty) || 0) <= (parseFloat(p.min_qty) || 5) && (parseFloat(p.qty) || 0) > 0);
  if (stock === 'out') filtered = filtered.filter(p => (parseFloat(p.qty) || 0) <= 0);
  if (stock === 'available') filtered = filtered.filter(p => (parseFloat(p.qty) || 0) > (parseFloat(p.min_qty) || 5));
  if (search) filtered = filtered.filter(p => p.name?.toLowerCase().includes(search) || p.category?.toLowerCase().includes(search) || p.sku?.toLowerCase().includes(search));

  await renderRepairPartsTable(filtered);
}

// ═══════════════════════════════════════════════════════════════
// 🏭 WAREHOUSES REPORT
// ═══════════════════════════════════════════════════════════════
async function loadWarehousesReport() {
  await ensureReportData('devices','accessories','repairParts');
  try {
    // ✅ جلب قائمة المخازن الفعلية من API
    const warehousesRes = await fetch('elos-db://warehouses');
    if (!warehousesRes.ok) {
      throw new Error('Failed to load warehouses');
    }

    const warehousesData = await warehousesRes.json();
    const warehouses = Array.isArray(warehousesData) ? warehousesData : (warehousesData.warehouses || []);

    // ✅ جلب الأجهزة والإكسسوارات و warehouse_items
    const devices = reportsData.devices || [];
    const accessories = reportsData.accessories || [];

    // ✅ جلب warehouse_items (المنتجات المخصصة) - cache في reportsData
    if (!reportsData.warehouseItems) {
      try {
        const itemsRes = await fetch('elos-db://warehouse-items');
        if (itemsRes.ok) {
          const itemsData = await itemsRes.json();
          reportsData.warehouseItems = Array.isArray(itemsData) ? itemsData : (itemsData.items || []);
        } else {
          reportsData.warehouseItems = [];
        }
      } catch (e) {
        Logger.warn('[REPORTS] Could not load warehouse items:', e);
        reportsData.warehouseItems = [];
      }
    }
    const warehouseItems = reportsData.warehouseItems;

    // ✅ جلب قطع غيار الصيانة - استخدام البيانات المحملة مسبقاً
    const repairParts = reportsData.repairParts || [];

    // ✅ تجميع البيانات لكل مخزن
    const warehousesWithData = warehouses.map(wh => {
      const whId = wh.id;
      const isStorageOnly = wh.is_storage_only === 1;
      const isRepairPartsMain = (wh.type === 'repair_parts' || wh.type === 'spare_parts') && !isStorageOnly;
      const isRepairPartsStorage = isStorageOnly && (wh.storage_type === 'spare_parts' || wh.storage_type === 'repair_parts');

      // تجميع الأجهزة
      const whDevices = devices.filter(d => {
        if (d.status !== 'in_stock') return false;
        if (isStorageOnly) {
          return d.warehouse_id === whId;
        } else {
          // المخزن الرئيسي: warehouse_id = whId أو NULL
          return d.warehouse_id === whId || (d.warehouse_id === null && wh.type === 'devices');
        }
      });

      // تجميع الإكسسوارات
      const whAccessories = accessories.filter(a => {
        if (isStorageOnly) {
          return a.warehouse_id === whId;
        } else {
          // المخزن الرئيسي: warehouse_id = whId أو NULL
          return a.warehouse_id === whId || (a.warehouse_id === null && wh.type === 'accessories');
        }
      });

      // تجميع warehouse_items (للمخازن المخصصة)
      const whItems = warehouseItems.filter(item => item.warehouse_id === whId);

      // ✅ تجميع قطع غيار الصيانة (مخزن رئيسي: warehouse_id = whId أو NULL؛ تخزيني: warehouse_id = whId فقط)
      let whRepairParts = [];
      if (isRepairPartsMain || isRepairPartsStorage) {
        whRepairParts = repairParts.filter(p => {
          const pWhId = p.warehouse_id == null ? null : p.warehouse_id;
          if (isRepairPartsStorage) return pWhId === whId;
          return pWhId === whId || pWhId === null;
        });
      }

      return {
        ...wh,
        devices: whDevices,
        accessories: whAccessories,
        warehouse_items: whItems,
        repair_parts: whRepairParts
      };
    });

    // ✅ حساب الإحصائيات (شامل قطع الغيار)
    const warehousesStats = warehousesWithData.map(wh => {
      const deviceValue = wh.devices.reduce((s, d) => s + (parseFloat(d.purchase_cost) || 0), 0);
      const accessoryValue = wh.accessories.reduce((s, a) => {
        const qty = parseInt(a.quantity) || 0;
        const cost = parseFloat(a.cost_price) || parseFloat(a.purchase_price) || 0;
        return s + (qty * cost);
      }, 0);
      const itemsValue = wh.warehouse_items.reduce((s, item) => {
        const qty = parseInt(item.quantity) || 0;
        const cost = parseFloat(item.purchase_price) || 0;
        return s + (qty * cost);
      }, 0);
      const repairPartsValue = (wh.repair_parts || []).reduce((s, p) => {
        const qty = parseFloat(p.qty) || 0;
        const cost = parseFloat(p.unit_cost) || 0;
        return s + (qty * cost);
      }, 0);

      const totalValue = deviceValue + accessoryValue + itemsValue + repairPartsValue;
      const totalItems = wh.devices.length + wh.accessories.length + wh.warehouse_items.length + (wh.repair_parts || []).length;
      const totalQuantity = wh.devices.length +
        wh.accessories.reduce((s, a) => s + (parseInt(a.quantity) || 0), 0) +
        wh.warehouse_items.reduce((s, item) => s + (parseInt(item.quantity) || 0), 0) +
        (wh.repair_parts || []).reduce((s, p) => s + (parseFloat(p.qty) || 0), 0);

      return {
        ...wh,
        deviceValue,
        accessoryValue,
        itemsValue,
        repairPartsValue,
        totalValue,
        totalItems,
        totalQuantity
      };
    });

    // ✅ عرض الإحصائيات
    document.getElementById('warehousesStats').innerHTML = warehousesStats.length > 0 ? warehousesStats.map(wh => {
      const typeLabels = {
        'devices': 'الأجهزة',
        'accessories': 'الإكسسوارات',
        'custom': 'مخصص',
        'repair_parts': 'قطع الصيانة'
      };
      const typeLabel = typeLabels[wh.type] || wh.type;
      const isStorage = wh.is_storage_only === 1;

      return `
        <div class="kpi-chip cyan">
          <div class="stat-header"><span class="stat-icon">${wh.icon || '🏭'}</span></div>
          <div class="stat-label">${escapeHtml(wh.name)}</div>
          <div class="stat-value">${fmtMoney(wh.totalValue, { abbrev: false })}</div>
          <div class="stat-desc">
            ${wh.devices.length} جهاز،
            ${wh.accessories.reduce((s, a) => s + (parseInt(a.quantity) || 0), 0)} إكسسوار
            ${(wh.repair_parts || []).length > 0 ? `، ${(wh.repair_parts || []).length} قطع غيار` : ''}
            ${wh.warehouse_items.length > 0 ? `، ${wh.warehouse_items.length} منتج مخصص` : ''}
            ${isStorage ? ' (تخزيني)' : ''}
          </div>
        </div>
      `;
    }).join('') : '<div class="kpi-chip"><div class="stat-label">لا توجد مخازن</div></div>';

    // Charts
    createWarehousesCharts(warehousesStats);

    // Tables
    renderWarehousesTables(warehousesStats);

    Logger.log('[REPORTS] Warehouses report loaded:', warehousesStats.length, 'warehouses');
  } catch (error) {
    Logger.error('[REPORTS] Error loading warehouses report:', error);
    showToast('خطأ في تحميل تقرير المخازن', 'error');
  }
}

function createWarehousesCharts(warehouses) {
  const distCtx = document.getElementById('warehousesDistChart');
  if (distCtx) {
    if (charts.warehousesDist) charts.warehousesDist.destroy();

    charts.warehousesDist = new Chart(distCtx, {
      type: 'bar',
      data: {
        labels: warehouses.map(w => w.name),
        datasets: [
          {
            label: 'الأجهزة',
            data: warehouses.map(w => w.devices.length),
            backgroundColor: '#3b82f6',
            borderRadius: 6
          },
          {
            label: 'الإكسسوارات',
            data: warehouses.map(w => w.accessories.reduce((s, a) => s + (parseInt(a.quantity) || 0), 0)),
            backgroundColor: '#a855f7',
            borderRadius: 6
          },
          {
            label: 'قطع الغيار',
            data: warehouses.map(w => (w.repair_parts || []).reduce((s, p) => s + (parseFloat(p.qty) || 0), 0)),
            backgroundColor: '#f59e0b',
            borderRadius: 6
          },
          {
            label: 'منتجات مخصصة',
            data: warehouses.map(w => w.warehouse_items.reduce((s, item) => s + (parseInt(item.quantity) || 0), 0)),
            backgroundColor: '#10b981',
            borderRadius: 6
          }
        ]
      },
      options: getBarChartOptions()
    });
  }

  const valueCtx = document.getElementById('warehousesValueChart');
  if (valueCtx) {
    if (charts.warehousesValue) charts.warehousesValue.destroy();

    charts.warehousesValue = new Chart(valueCtx, {
      type: 'doughnut',
      data: {
        labels: warehouses.map(w => w.name),
        datasets: [{
          data: warehouses.map(w => w.totalValue || 0),
          backgroundColor: ['#3b82f6', '#10b981', '#f59e0b', '#a855f7', '#ef4444', '#8b5cf6', '#ec4899'],
          borderWidth: 0
        }]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: {
          legend: { position: 'bottom', labels: { color: '#8b93a6' } },
          tooltip: {
            callbacks: {
              label: (ctx) => `${ctx.label}: ${fmtMoney(ctx.raw, { abbrev: false })}`
            }
          }
        }
      }
    });
  }
}

function renderWarehousesTables(warehouses) {
  const container = document.getElementById('warehousesTables');

  if (!warehouses || warehouses.length === 0) {
    container.innerHTML = '<div class="table-card"><div class="empty-state">لا توجد مخازن</div></div>';
    return;
  }

  const MAX_ROWS = 50; // عرض أول 50 منتج فقط لكل مخزن

  // helper: بناء صفوف مخزن واحد
  function buildWarehouseRows(wh) {
    const rows = [];
    wh.devices.forEach(d => {
      const brand = d.type || d.brand || '';
      const model = d.model || '';
      rows.push(`<tr><td><span class="badge badge-info">جهاز</span></td><td><strong>${escapeHtml(brand)} ${escapeHtml(model)}</strong></td><td>1</td><td>${fmtMoney(d.purchase_cost, { abbrev: false })}</td></tr>`);
    });
    wh.accessories.forEach(a => {
      const qty = parseInt(a.quantity) || 0;
      const cost = parseFloat(a.cost_price) || parseFloat(a.purchase_price) || 0;
      rows.push(`<tr><td><span class="badge badge-purple">إكسسوار</span></td><td><strong>${escapeHtml(a.name || '-')}</strong></td><td>${qty}</td><td>${fmtMoney(qty * cost, { abbrev: false })}</td></tr>`);
    });
    (wh.repair_parts || []).forEach(p => {
      const qty = parseFloat(p.qty) || 0;
      const cost = parseFloat(p.unit_cost) || 0;
      rows.push(`<tr><td><span class="badge badge-orange">قطع غيار</span></td><td><strong>${escapeHtml(p.name || '-')}</strong></td><td>${qty}</td><td>${fmtMoney(qty * cost, { abbrev: false })}</td></tr>`);
    });
    wh.warehouse_items.forEach(item => {
      const qty = parseInt(item.quantity) || 0;
      const cost = parseFloat(item.purchase_price) || 0;
      rows.push(`<tr><td><span class="badge badge-orange">منتج مخصص</span></td><td><strong>${escapeHtml(item.name || '-')}</strong></td><td>${qty}</td><td>${fmtMoney(qty * cost, { abbrev: false })}</td></tr>`);
    });
    return rows;
  }

  // بناء الصفوف مرة واحدة لكل مخزن
  const allWarehouseRows = warehouses.map(wh => buildWarehouseRows(wh));

  container.innerHTML = warehouses.map((wh, whIdx) => {
    const totalProducts = wh.devices.length + wh.accessories.length + wh.warehouse_items.length + (wh.repair_parts || []).length;
    const typeLabels = {
      'devices': 'الأجهزة',
      'accessories': 'الإكسسوارات',
      'custom': 'مخصص',
      'repair_parts': 'قطع الصيانة',
      'spare_parts': 'قطع الصيانة'
    };
    const typeLabel = typeLabels[wh.type] || wh.type;
    const isStorage = wh.is_storage_only === 1;

    const allRows = allWarehouseRows[whIdx];
    const visibleRows = allRows.slice(0, MAX_ROWS);
    const hiddenCount = allRows.length - MAX_ROWS;

    return `
      <div class="table-card" style="margin-bottom:20px">
        <div class="table-header">
          <h3 class="table-title">${wh.icon || '🏭'} ${escapeHtml(wh.name)}</h3>
          <div style="display:flex;gap:8px;align-items:center">
            <span class="badge badge-info">${typeLabel}</span>
            ${isStorage ? '<span class="badge badge-warning">تخزيني</span>' : ''}
            <span class="badge badge-success">${totalProducts} منتج</span>
          </div>
        </div>
        <div class="table-container">
          <table class="wh-table">
            <thead>
              <tr>
                <th>النوع</th>
                <th>المنتج</th>
                <th>الكمية</th>
                <th>القيمة</th>
              </tr>
            </thead>
            <tbody id="whTableBody_${whIdx}">
              ${visibleRows.join('')}
              ${totalProducts === 0 ? '<tr><td colspan="4" class="empty-state">لا توجد منتجات في هذا المخزن</td></tr>' : ''}
            </tbody>
          </table>
          ${hiddenCount > 0 ? `
            <div id="whShowMore_${whIdx}" style="text-align:center;padding:12px">
              <button class="btn btn-secondary btn-sm" onclick="showMoreWarehouseItems(${whIdx})">
                عرض ${hiddenCount} منتج إضافي
              </button>
            </div>
          ` : ''}
        </div>
      </div>
    `;
  }).join('');

  // تخزين البيانات الكاملة لاستخدامها في "عرض المزيد"
  window._warehousesAllRows = allWarehouseRows;
}

function showMoreWarehouseItems(whIdx) {
  const tbody = document.getElementById(`whTableBody_${whIdx}`);
  const allRows = window._warehousesAllRows?.[whIdx] || [];
  if (tbody && allRows.length > 0) {
    tbody.innerHTML = allRows.join('');
  }
  // إخفاء زرار "عرض المزيد"
  const moreDiv = document.getElementById(`whShowMore_${whIdx}`);
  if (moreDiv) moreDiv.remove();
}

// ═══════════════════════════════════════════════════════════════
// 📦 LOW STOCK REPORT
// ═══════════════════════════════════════════════════════════════
async function loadLowStockReport() {
  const tbody = document.getElementById('lowStockTableBody');
  if (!tbody) return;
  tbody.innerHTML = '<tr><td colspan="7" style="text-align:center;padding:30px;color:var(--text-secondary);">جاري التحميل...</td></tr>';

  try {
    // ✅ FIX: جلب الإكسسوارات + قطع الغيار معاً
    const [accRes, partsRes] = await Promise.all([
      fetch('elos-db://accessories?low_stock=true'),
      fetch('elos-db://repair-parts?low_stock=true').catch(() => null)
    ]);

    const accessories = accRes.ok ? await accRes.json() : [];
    const accList = (Array.isArray(accessories) ? accessories : accessories.data || [])
      .filter(a => a.status !== 'inactive')
      .map(a => ({ ...a, _source: 'accessory', quantity: Number(a.quantity || 0), min_stock: Number(a.min_stock || 5) }));

    let partsList = [];
    if (partsRes && partsRes.ok) {
      const parts = await partsRes.json();
      partsList = (Array.isArray(parts) ? parts : parts.data || [])
        .filter(p => p.status !== 'inactive')
        .map(p => ({
          name: p.name || '-',
          barcode: p.sku || p.barcode || '-',
          category: p.category || 'قطع غيار',
          quantity: Number(p.qty || p.quantity || 0),
          min_stock: Number(p.min_qty || p.min_stock || 0),
          purchase_price: Number(p.unit_cost || p.cost_price || p.purchase_price || 0),
          _source: 'repair_part'
        }));
    }

    const allItems = [...accList, ...partsList];
    const lowItems = allItems
      .filter(a => a.min_stock > 0 && a.quantity <= a.min_stock)
      .sort((a, b) => a.quantity - b.quantity);

    const outOfStock = lowItems.filter(a => a.quantity <= 0).length;
    const lowStock = lowItems.filter(a => a.quantity > 0).length;
    const totalValue = lowItems.reduce((sum, a) => {
      const shortage = Math.max(0, (a.min_stock || 5) - a.quantity);
      const unitPrice = Number(a.purchase_price || a.unit_cost || a.cost_price || a.sell_price || 0);
      return sum + (shortage * unitPrice);
    }, 0);

    document.getElementById('lsOutOfStock').textContent = outOfStock;
    document.getElementById('lsLowStock').textContent = lowStock;
    document.getElementById('lsTotalValue').textContent = fmtMoney(totalValue, { abbrev: false });

    if (lowItems.length === 0) {
      tbody.innerHTML = '<tr><td colspan="7" style="text-align:center;padding:40px;color:var(--success);font-weight:700;">🎉 كل الأصناف مخزونها كافي!</td></tr>';
      return;
    }

    tbody.innerHTML = lowItems.map(a => {
      const shortage = Math.max(0, (a.min_stock || 5) - a.quantity);
      const status = a.quantity <= 0
        ? '<span style="background:rgba(239,68,68,0.15);color:#ef4444;padding:4px 10px;border-radius:6px;font-size:12px;font-weight:700;">نفد</span>'
        : '<span style="background:rgba(245,158,11,0.15);color:#f59e0b;padding:4px 10px;border-radius:6px;font-size:12px;font-weight:700;">منخفض</span>';
      const sourceTag = a._source === 'repair_part'
        ? '<span style="background:rgba(139,92,246,0.15);color:#8b5cf6;padding:2px 6px;border-radius:4px;font-size:10px;margin-right:4px;">قطع غيار</span>'
        : '<span style="background:rgba(59,130,246,0.15);color:#3b82f6;padding:2px 6px;border-radius:4px;font-size:10px;margin-right:4px;">إكسسوار</span>';
      return `<tr style="border-bottom:1px solid var(--border);">
        <td style="padding:12px 16px;font-weight:600;">${sourceTag} ${a.name || '-'}</td>
        <td style="padding:12px 16px;text-align:center;font-family:monospace;">${a.barcode || a.short_code || '-'}</td>
        <td style="padding:12px 16px;text-align:center;">${a.category || '-'}</td>
        <td style="padding:12px 16px;text-align:center;font-weight:800;color:${a.quantity <= 0 ? 'var(--danger)' : 'var(--warning)'};">${a.quantity}</td>
        <td style="padding:12px 16px;text-align:center;">${a.min_stock || 5}</td>
        <td style="padding:12px 16px;text-align:center;font-weight:700;color:var(--danger);">${shortage}</td>
        <td style="padding:12px 16px;text-align:center;">${status}</td>
      </tr>`;
    }).join('');

  } catch (e) {
    tbody.innerHTML = `<tr><td colspan="7" style="text-align:center;padding:30px;color:var(--danger);">خطأ: ${e.message}</td></tr>`;
  }
}

async function exportLowStockPDF() {
  let companyName = ElosBrand.fallback(), companyPhone = '', companyAddress = '';
  try {
    const s = await (await fetch('elos-db://settings')).json();
    companyName = s.company_name || ElosBrand.fallback();
    companyPhone = s.company_phone || '';
    companyAddress = s.company_address || '';
  } catch (_) {}

  const tableHTML = document.getElementById('lowStockTableBody')?.closest('table')?.outerHTML || '';
  const outOfStock = document.getElementById('lsOutOfStock')?.textContent || '0';
  const lowStock = document.getElementById('lsLowStock')?.textContent || '0';
  const totalValue = document.getElementById('lsTotalValue')?.textContent || '0';
  const now = new Date().toLocaleString('ar-EG-u-nu-latn');

  const html = `
    <div style="font-family:Arial,Tahoma,sans-serif;color:#1f2937;direction:rtl;">
      <div style="text-align:center;padding-bottom:16px;border-bottom:3px solid #ef4444;margin-bottom:20px;">
        <div style="font-size:26px;font-weight:900;color:#0D47A1;">${companyName}</div>
        ${companyPhone ? `<div style="font-size:12px;color:#666;margin-top:4px;">📞 ${companyPhone}</div>` : ''}
        ${companyAddress ? `<div style="font-size:12px;color:#666;">📍 ${companyAddress}</div>` : ''}
        <div style="margin-top:12px;font-size:18px;font-weight:800;color:#ef4444;">📦 تقرير المخزون المنخفض والنواقص</div>
        <div style="font-size:13px;color:#555;margin-top:4px;">${now}</div>
      </div>
      <div style="display:flex;gap:12px;justify-content:center;margin-bottom:20px;">
        <div style="text-align:center;padding:12px 24px;border:2px solid #ef4444;border-radius:10px;background:#fef2f2;">
          <div style="font-size:10px;color:#666;">🚫 نفد</div><div style="font-size:18px;font-weight:900;color:#ef4444;">${outOfStock}</div>
        </div>
        <div style="text-align:center;padding:12px 24px;border:2px solid #f59e0b;border-radius:10px;background:#fffbeb;">
          <div style="font-size:10px;color:#666;">⚠️ منخفض</div><div style="font-size:18px;font-weight:900;color:#f59e0b;">${lowStock}</div>
        </div>
        <div style="text-align:center;padding:12px 24px;border:2px solid #10b981;border-radius:10px;background:#f0fdf4;">
          <div style="font-size:10px;color:#666;">💰 قيمة النواقص</div><div style="font-size:16px;font-weight:900;color:#10b981;">${totalValue}</div>
        </div>
      </div>
      ${tableHTML}
      <div style="text-align:center;padding-top:16px;border-top:2px solid #e5e7eb;margin-top:20px;">
        ${ElosBrand.html('<div style="font-size:11px;color:#9ca3af;">ELOS Accounting System V4</div>')}
      </div>
    </div>
  `;

  const tempDiv = document.createElement('div');
  tempDiv.innerHTML = html;
  tempDiv.style.cssText = 'position:absolute;left:-9999px;width:800px;background:white;';
  tempDiv.querySelectorAll('table').forEach(t => {
    t.style.cssText = 'width:100%;border-collapse:collapse;font-size:11px;';
    t.querySelectorAll('th').forEach(th => { th.style.cssText = 'padding:6px 8px;text-align:right;background:#f8fafc;border:1px solid #e5e7eb;font-weight:700;font-size:10px;'; });
    t.querySelectorAll('td').forEach(td => { td.style.cssText = 'padding:5px 8px;text-align:right;border:1px solid #e5e7eb;font-size:10px;'; });
  });
  document.body.appendChild(tempDiv);

  try {
    await html2pdf().set({
      margin: [8, 10, 8, 10],
      filename: `المخزون_المنخفض_${new Date().toISOString().split('T')[0]}.pdf`,
      image: { type: 'jpeg', quality: 0.95 },
      html2canvas: { scale: 2, useCORS: true },
      jsPDF: { unit: 'mm', format: 'a4', orientation: 'portrait' }
    }).from(tempDiv.firstElementChild).save();
    showToast('تم تصدير التقرير ✅', 'success');
  } catch (e) {
    showToast('خطأ: ' + e.message, 'error');
  } finally {
    document.body.removeChild(tempDiv);
  }
}

function printLowStock() {
  const tableHTML = document.getElementById('lowStockTableBody')?.closest('table')?.outerHTML || '';
  const w = window.open('', '_blank', 'width=900,height=700');
  if (!w) return;
  w.document.write(`<!DOCTYPE html><html dir="rtl"><head><meta charset="UTF-8"><title>المخزون المنخفض</title>
    <style>*{margin:0;padding:0;box-sizing:border-box;}body{font-family:Arial,sans-serif;padding:20px;font-size:12px;}
    h1{text-align:center;font-size:18px;margin-bottom:16px;}
    table{width:100%;border-collapse:collapse;}th,td{border:1px solid #ddd;padding:6px 8px;text-align:right;}
    th{background:#f5f5f5;font-weight:700;}@page{size:A4;margin:10mm;}</style></head><body>
    <h1>📦 تقرير المخزون المنخفض والنواقص</h1>${tableHTML}</body></html>`);
  w.document.close();
  setTimeout(() => { w.print(); }, 500);
}

// Add lowStock to tab loader
const _origLoadTabData = loadTabData;
async function loadTabDataExtended(tabName) {
  if (tabName === 'lowStock') { await loadLowStockReport(); return; }
  return _origLoadTabData(tabName);
}
loadTabData = loadTabDataExtended;

// ═══════════════════════════════════════════════════════════════
// Report Cards Navigation
// ═══════════════════════════════════════════════════════════════
// ═══════════════════════════════════════════════════════════════
// 📜 PRODUCT HISTORY — تاريخ منتج (جهاز أو إكسسوار): رحلته كاملة
// ═══════════════════════════════════════════════════════════════
let _phSearchTimer = null;
const _phItems = {}; // كاش نتائج البحث — لعرض بيانات المنتج في هيدر الرحلة

const PH_DEVICE_STATUS = {
  in_stock: { label: 'في المخزون', color: '#10b981' },
  sold: { label: 'مباع', color: '#3b82f6' },
  reserved: { label: 'محجوز', color: '#f59e0b' },
  returned: { label: 'مرتجع', color: '#ef4444' },
  scrapped: { label: 'تالف/هالك', color: '#ef4444' },
  archived: { label: 'مؤرشف', color: '#6b7280' }
};

function searchProductHistory() {
  clearTimeout(_phSearchTimer);
  _phSearchTimer = setTimeout(_doProductSearch, 300);
}

async function _doProductSearch() {
  const q = (document.getElementById('productHistorySearch')?.value || '').trim();
  const resultsEl = document.getElementById('productSearchResults');
  const timelineEl = document.getElementById('productHistoryTimeline');
  if (!resultsEl) return;
  if (q.length < 2) { resultsEl.innerHTML = ''; return; }

  try {
    const res = await fetch(`elos-db://product-search?q=${encodeURIComponent(q)}`);
    if (!res.ok) throw new Error(await res.text());
    const data = await res.json();
    const devices = data.devices || [];
    const accessories = data.accessories || [];
    const repairParts = data.repair_parts || [];

    if (!devices.length && !accessories.length && !repairParts.length) {
      resultsEl.innerHTML = `<div style="padding:20px;text-align:center;color:var(--text-secondary);background:var(--bg-secondary);border:1px solid var(--border);border-radius:12px;">لا توجد نتائج لـ «${escapeHtml(q)}»</div>`;
      if (timelineEl) timelineEl.innerHTML = '';
      return;
    }

    const rowStyle = 'display:flex;align-items:center;gap:12px;padding:10px 14px;background:var(--bg-secondary);border:1px solid var(--border);border-radius:10px;cursor:pointer;transition:border-color .15s;';
    let html = '<div style="display:flex;flex-direction:column;gap:8px;">';

    devices.forEach(d => {
      _phItems['device_' + d.id] = d;
      const st = PH_DEVICE_STATUS[d.status] || { label: d.status, color: '#6b7280' };
      const name = [d.type, d.model, d.storage, d.color].filter(Boolean).join(' ');
      html += `<div style="${rowStyle}" onmouseover="this.style.borderColor='var(--accent)'" onmouseout="this.style.borderColor='var(--border)'" onclick="showProductHistory('device', ${d.id})">
        <span style="font-size:20px;">📱</span>
        <div style="flex:1;min-width:0;">
          <div style="font-weight:700;color:var(--text-primary);">${escapeHtml(name)}</div>
          <div style="font-size:11px;color:var(--text-secondary);direction:ltr;text-align:right;">${d.imei1 ? 'IMEI: ' + escapeHtml(d.imei1) : (d.short_code ? 'كود: ' + escapeHtml(d.short_code) : '#' + d.id)}</div>
        </div>
        <span style="font-size:11px;font-weight:700;color:${st.color};white-space:nowrap;">${st.label}</span>
      </div>`;
    });

    accessories.forEach(a => {
      _phItems['accessory_' + a.id] = a;
      html += `<div style="${rowStyle}" onmouseover="this.style.borderColor='var(--accent)'" onmouseout="this.style.borderColor='var(--border)'" onclick="showProductHistory('accessory', ${a.id})">
        <span style="font-size:20px;">🎧</span>
        <div style="flex:1;min-width:0;">
          <div style="font-weight:700;color:var(--text-primary);">${escapeHtml(a.name || '')}${a.brand ? ' — ' + escapeHtml(a.brand) : ''}</div>
          <div style="font-size:11px;color:var(--text-secondary);">${a.barcode ? 'باركود: ' + escapeHtml(a.barcode) : (a.short_code ? 'كود: ' + escapeHtml(a.short_code) : '#' + a.id)}</div>
        </div>
        <span style="font-size:11px;font-weight:700;color:${(a.quantity || 0) > 0 ? '#10b981' : '#ef4444'};white-space:nowrap;">الكمية: ${a.quantity || 0}</span>
      </div>`;
    });

    // 🔧 قطع الغيار — كانت مش بتظهر في البحث خالص
    repairParts.forEach(r => {
      _phItems['repair_part_' + r.id] = r;
      html += `<div style="${rowStyle}" onmouseover="this.style.borderColor='var(--accent)'" onmouseout="this.style.borderColor='var(--border)'" onclick="showProductHistory('repair_part', ${r.id})">
        <span style="font-size:20px;">🔧</span>
        <div style="flex:1;min-width:0;">
          <div style="font-weight:700;color:var(--text-primary);">${escapeHtml(r.name || '')}${r.category ? ' — ' + escapeHtml(r.category) : ''}${r.color ? ' • ' + escapeHtml(r.color) : ''}</div>
          <div style="font-size:11px;color:var(--text-secondary);">قطعة غيار${r.barcode ? ' • باركود: ' + escapeHtml(r.barcode) : ''}${r.sku ? ' • SKU: ' + escapeHtml(r.sku) : ''}</div>
        </div>
        <span style="font-size:11px;font-weight:700;color:${(r.qty || 0) > 0 ? '#10b981' : '#ef4444'};white-space:nowrap;">الكمية: ${r.qty || 0}</span>
      </div>`;
    });

    html += '</div>';
    resultsEl.innerHTML = html;
  } catch (e) {
    console.error('[PRODUCT-HISTORY] Search error:', e);
    resultsEl.innerHTML = `<div style="padding:20px;text-align:center;color:var(--danger);">فشل البحث</div>`;
  }
}

function _phDate(dt) {
  if (!dt) return '-';
  try {
    return new Date(String(dt).replace(' ', 'T')).toLocaleString('ar-EG-u-nu-latn', { year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
  } catch (e) { return dt; }
}

function _phEventHTML(icon, title, dateStr, lines, color) {
  return `<div style="display:flex;gap:14px;padding:14px 0;border-bottom:1px dashed var(--border);">
    <div style="width:42px;height:42px;border-radius:12px;background:${color}18;display:flex;align-items:center;justify-content:center;font-size:20px;flex-shrink:0;">${icon}</div>
    <div style="flex:1;min-width:0;">
      <div style="display:flex;justify-content:space-between;gap:10px;flex-wrap:wrap;">
        <span style="font-weight:800;color:${color};">${title}</span>
        <span style="font-size:11px;color:var(--text-secondary);white-space:nowrap;">${dateStr}</span>
      </div>
      ${(lines || []).filter(Boolean).map(l => `<div style="font-size:12px;color:var(--text-secondary);margin-top:3px;">${l}</div>`).join('')}
    </div>
  </div>`;
}

async function showProductHistory(kind, id) {
  const timelineEl = document.getElementById('productHistoryTimeline');
  if (!timelineEl) return;
  timelineEl.innerHTML = '<div style="text-align:center;padding:30px;color:var(--text-secondary);">⏳ جاري تحميل التاريخ...</div>';

  try {
    const events = [];
    let headerHTML = '';
    const cached = _phItems[kind + '_' + id] || {};

    if (kind === 'device') {
      const res = await fetch(`elos-db://device-history/${id}`);
      if (!res.ok) throw new Error(await res.text());
      const h = await res.json();
      const st = PH_DEVICE_STATUS[cached.status] || { label: cached.status || '', color: '#6b7280' };
      const name = [cached.type, cached.model, cached.storage, cached.color].filter(Boolean).join(' ') || `جهاز #${id}`;

      headerHTML = `<div style="display:flex;justify-content:space-between;gap:10px;flex-wrap:wrap;align-items:center;">
        <div>
          <div style="font-size:16px;font-weight:800;color:var(--text-primary);">📱 ${escapeHtml(name)}</div>
          <div style="font-size:12px;color:var(--text-secondary);margin-top:3px;direction:ltr;text-align:right;">${cached.imei1 ? 'IMEI: ' + escapeHtml(cached.imei1) : ''}${cached.imei2 ? ' / ' + escapeHtml(cached.imei2) : ''}</div>
        </div>
        <div style="text-align:left;">
          <span style="font-size:13px;font-weight:800;color:${st.color};">● ${st.label}</span>
          ${h.warehouse_name ? `<div style="font-size:11px;color:var(--text-secondary);margin-top:2px;">🏬 ${escapeHtml(h.warehouse_name)}</div>` : ''}
        </div>
      </div>`;

      // 📥 دخل السيستم (الشراء/التوريد)
      if (h.purchase) {
        const from = h.purchase.supplier_name || h.purchase.party_name || '';
        events.push(_phEventHTML('📥', 'دخل السيستم — توريد/شراء', _phDate(h.purchase.created_at), [
          from ? `من: ${escapeHtml(from)}` : null,
          `التكلفة: ${fmtMoney(h.purchase.total_cost || 0, { abbrev: false })}${h.purchase.paid_now != null ? ` — المدفوع وقتها: ${fmtMoney(h.purchase.paid_now || 0, { abbrev: false })}` : ''}`
        ], '#3b82f6'));
      } else if (cached.created_at) {
        events.push(_phEventHTML('📥', 'دخل السيستم', _phDate(cached.created_at), [], '#3b82f6'));
      }

      // 🔄 تحويلات المخازن
      (h.transfers || []).forEach(t => {
        events.push(_phEventHTML('🔄', 'تحويل مخزن', _phDate(t.created_at), [
          `${escapeHtml(t.from_warehouse || '-')} ← ${escapeHtml(t.to_warehouse || '-')}`,
          t.created_by ? `بواسطة: ${escapeHtml(t.created_by)}` : null
        ], '#8b5cf6'));
      });

      // 💰 البيع
      if (h.sale) {
        const buyer = h.sale.client_name || h.sale.customer_name || 'عميل نقدي';
        events.push(_phEventHTML('💰', 'اتباع', _phDate(h.sale.created_at), [
          `للعميل: ${escapeHtml(buyer)}${h.sale.customer_phone ? ' — ' + escapeHtml(h.sale.customer_phone) : ''}`,
          `السعر: ${fmtMoney(h.sale.sell_price || 0, { abbrev: false })}${(h.sale.discount || 0) > 0 ? ` (خصم ${fmtMoney(h.sale.discount, { abbrev: false })})` : ''}`,
          h.sale.invoice_number ? `فاتورة: ${escapeHtml(h.sale.invoice_number)}` : null,
          h.sale.username ? `البائع: ${escapeHtml(h.sale.username)}` : null
        ], '#10b981'));

        // ↩️ المرتجع (لو رجع)
        if (h.sale.status === 'returned' || h.sale.returned_at) {
          events.push(_phEventHTML('↩️', 'رجع — مرتجع بيع', _phDate(h.sale.returned_at), [
            h.sale.return_reason ? `السبب: ${escapeHtml(h.sale.return_reason)}` : null,
            h.sale.refund_amount != null ? `المبلغ المسترد: ${fmtMoney(h.sale.refund_amount || 0, { abbrev: false })}` : null
          ], '#ef4444'));
        }
      }

      // 🗑️ التلف
      if (h.damaged) {
        events.push(_phEventHTML('🗑️', 'اتعلّم تالف/هالك', _phDate(h.damaged.created_at), [
          h.damaged.reason ? `السبب: ${escapeHtml(h.damaged.reason)}` : null,
          `الخسارة: ${fmtMoney(h.damaged.total_loss || 0, { abbrev: false })}`,
          h.damaged.created_by ? `بواسطة: ${escapeHtml(h.damaged.created_by)}` : null
        ], '#ef4444'));
      }

    } else if (kind === 'repair_part') {
      // ═══ قطعة غيار ═══
      const res = await fetch(`elos-db://repair-part-history/${id}`);
      if (!res.ok) throw new Error(await res.text());
      const h = await res.json();
      const part = h.part || {};

      headerHTML = `<div style="display:flex;justify-content:space-between;gap:10px;flex-wrap:wrap;align-items:center;">
        <div>
          <div style="font-size:16px;font-weight:800;color:var(--text-primary);">🔧 ${escapeHtml(part.name || '')}${part.category ? ' — ' + escapeHtml(part.category) : ''}${part.color ? ' • ' + escapeHtml(part.color) : ''}</div>
          <div style="font-size:12px;color:var(--text-secondary);margin-top:3px;">${part.barcode ? 'باركود: ' + escapeHtml(part.barcode) : ''}${part.sku ? ' • SKU: ' + escapeHtml(part.sku) : ''}</div>
        </div>
        <div style="text-align:left;">
          <span style="font-size:13px;font-weight:800;color:${(part.qty || 0) > 0 ? '#10b981' : '#ef4444'};">الكمية الحالية: ${part.qty || 0}</span>
          ${h.warehouse_name ? `<div style="font-size:11px;color:var(--text-secondary);margin-top:2px;">🏬 ${escapeHtml(h.warehouse_name)}</div>` : ''}
        </div>
      </div>`;

      events.push(_phEventHTML('📥', 'دخل السيستم', _phDate(part.created_at), [
        h.source && h.source.supplier_name ? `المورد: ${escapeHtml(h.source.supplier_name)}` : null
      ], '#3b82f6'));

      const partTypeMap = {
        initial:        { icon: '➕', label: 'إضافة يدوية للمخزن', color: '#3b82f6' },
        import:         { icon: '📥', label: 'استيراد من ملف', color: '#3b82f6' },
        in:             { icon: '📥', label: 'توريد من مورد', color: '#3b82f6' },
        out:            { icon: '↩️', label: 'مرتجع توريد للمورد', color: '#ef4444' },
        quick:          { icon: '➕', label: 'إضافة سريعة', color: '#3b82f6' },
        adjust:         { icon: '📝', label: 'تسوية رصيد', color: '#f59e0b' },
        pos_sale:       { icon: '💰', label: 'بيع من نقطة البيع', color: '#10b981' },
        return:         { icon: '↩️', label: 'مرتجع بيع', color: '#ef4444' },
        restore:        { icon: '↩️', label: 'رجوع للمخزن', color: '#f59e0b' },
        reserve:        { icon: '📌', label: 'حجز لتذكرة صيانة', color: '#f59e0b' },
        release:        { icon: '📌', label: 'فك حجز', color: '#f59e0b' },
        cancel_reserve: { icon: '📌', label: 'إلغاء حجز', color: '#f59e0b' },
        consume:        { icon: '🔩', label: 'استخدام في صيانة', color: '#8b5cf6' },
        deduct:         { icon: '🔩', label: 'خصم لتذكرة صيانة', color: '#8b5cf6' },
        cancelled:      { icon: '🚫', label: 'إلغاء استخدام', color: '#6b7280' },
        canceled:       { icon: '🚫', label: 'إلغاء استخدام', color: '#6b7280' },
        damaged:        { icon: '🗑️', label: 'تالف', color: '#ef4444' },
        loss:           { icon: '🗑️', label: 'هالك/فقد', color: '#ef4444' },
        transfer_in:    { icon: '🔄', label: 'تحويل وارد', color: '#8b5cf6' },
        transfer_out:   { icon: '🔄', label: 'تحويل صادر', color: '#8b5cf6' }
      };

      (h.movements || []).forEach(m => {
        const t = partTypeMap[m.type] || { icon: '📌', label: m.type, color: '#6b7280' };
        const qty = Math.abs(Number(m.qty) || 0);
        events.push(_phEventHTML(t.icon, `${t.label}${qty ? ` — ${qty} قطعة` : ''}`, _phDate(m.created_at), [
          m.supplier_name ? `المورد: ${escapeHtml(m.supplier_name)}` : null,
          m.invoice_number ? `فاتورة توريد: ${escapeHtml(m.invoice_number)}` : null,
          m.ticket_no ? `تذكرة صيانة: ${escapeHtml(m.ticket_no)}` : null,
          (m.unit_cost || 0) > 0 ? `تكلفة الوحدة: ${fmtMoney(m.unit_cost, { abbrev: false })}` : null,
          m.note ? escapeHtml(m.note) : null
        ], t.color));
      });
    } else {
      // ═══ إكسسوار ═══
      const res = await fetch(`elos-db://accessory-history/${id}`);
      if (!res.ok) throw new Error(await res.text());
      const h = await res.json();
      const acc = h.accessory || {};

      headerHTML = `<div style="display:flex;justify-content:space-between;gap:10px;flex-wrap:wrap;align-items:center;">
        <div>
          <div style="font-size:16px;font-weight:800;color:var(--text-primary);">🎧 ${escapeHtml(acc.name || '')}${acc.brand ? ' — ' + escapeHtml(acc.brand) : ''}</div>
          <div style="font-size:12px;color:var(--text-secondary);margin-top:3px;">${acc.barcode ? 'باركود: ' + escapeHtml(acc.barcode) : ''}${acc.sku ? ' • SKU: ' + escapeHtml(acc.sku) : ''}</div>
        </div>
        <div style="text-align:left;">
          <span style="font-size:13px;font-weight:800;color:${(acc.quantity || 0) > 0 ? '#10b981' : '#ef4444'};">الكمية الحالية: ${acc.quantity || 0}</span>
          ${h.warehouse_name ? `<div style="font-size:11px;color:var(--text-secondary);margin-top:2px;">🏬 ${escapeHtml(h.warehouse_name)}</div>` : ''}
        </div>
      </div>`;

      // 📥 دخل السيستم
      events.push(_phEventHTML('📥', 'دخل السيستم', _phDate(acc.created_at), [], '#3b82f6'));

      const typeMap = {
        sale:         { icon: '💰', label: 'بيع', color: '#10b981' },
        return:       { icon: '↩️', label: 'مرتجع', color: '#ef4444' },
        purchase:     { icon: '📥', label: 'توريد/شراء', color: '#3b82f6' },
        supply:       { icon: '📥', label: 'توريد', color: '#3b82f6' },
        damaged:      { icon: '🗑️', label: 'تالف/هالك', color: '#ef4444' },
        transfer_in:  { icon: '🔄', label: 'تحويل وارد', color: '#8b5cf6' },
        transfer_out: { icon: '🔄', label: 'تحويل صادر', color: '#8b5cf6' },
        adjustment:   { icon: '📝', label: 'تسوية/إضافة رصيد', color: '#f59e0b' }
      };

      (h.movements || []).forEach(m => {
        const t = typeMap[m.type] || { icon: '📌', label: m.type, color: '#6b7280' };
        const qty = Math.abs(Number(m.quantity) || 0);
        const who = m.client_full_name || m.client_name || m.supplier_name || '';
        events.push(_phEventHTML(t.icon, `${t.label}${qty ? ` — ${qty} قطعة` : ''}`, _phDate(m.created_at), [
          who ? `${m.supplier_name ? 'المورد' : 'العميل'}: ${escapeHtml(who)}` : null,
          (m.total_price || 0) > 0 ? `القيمة: ${fmtMoney(m.total_price, { abbrev: false })}` : null,
          m.invoice_number ? `فاتورة: ${escapeHtml(m.invoice_number)}` : null,
          `الرصيد: ${m.quantity_before ?? '-'} ← ${m.quantity_after ?? '-'}`,
          (m.reason || m.notes) ? escapeHtml(m.reason || m.notes) : null,
          m.username ? `بواسطة: ${escapeHtml(m.username)}` : null
        ], t.color));
      });
    }

    timelineEl.innerHTML = `
      <div style="background:var(--bg-secondary);border:1px solid var(--border);border-radius:14px;padding:18px 20px;">
        ${headerHTML}
        <div style="margin-top:14px;border-top:2px solid var(--border);">
          ${events.length ? events.join('') : '<div style="text-align:center;padding:24px;color:var(--text-secondary);">لا توجد حركات مسجلة</div>'}
        </div>
      </div>`;
    timelineEl.scrollIntoView({ behavior: 'smooth', block: 'start' });
  } catch (e) {
    console.error('[PRODUCT-HISTORY] Error:', e);
    let msg = 'فشل تحميل تاريخ المنتج';
    try { const p = JSON.parse(e.message); if (p.error) msg = p.error; } catch (_) {}
    timelineEl.innerHTML = `<div style="text-align:center;padding:30px;color:var(--danger);">🚫 ${escapeHtml(msg)}</div>`;
  }
}
window.searchProductHistory = searchProductHistory;
window.showProductHistory = showProductHistory;

