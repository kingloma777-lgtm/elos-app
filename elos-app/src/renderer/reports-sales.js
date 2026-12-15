async function loadSalesReport() {
  await ensureReportData('devices');
  applySalesPeriodFilter();
  const { dateFrom: salesFrom, dateTo: salesTo } = getSalesFilterDates();
  await loadDevicesData();
  await loadAccessorySalesData(salesFrom, salesTo);
  await loadRepairPartsSalesData(salesFrom, salesTo);

  const allSold = reportsData.devices?.filter(d => d.status === 'sold') || [];
  const dateInRange = (dateStr) => {
    if (!dateStr) return false;
    const d = (dateStr.includes('T') ? dateStr.split('T')[0] : dateStr.split(' ')[0]).trim();
    return (!salesFrom || d >= salesFrom) && (!salesTo || d <= salesTo);
  };
  const devices = salesFrom && salesTo ? allSold.filter(d => dateInRange(d.sale_date)) : allSold;
  const accessorySales = reportsData.accessorySales || [];
  const repairPartsPosSales = reportsData.repairPartsPosSales || [];
  const repairPartsSales = reportsData.repairPartsSales || [];

  // ✅ F-discount: طرح الخصم من إيراد الجهاز (اتساقاً مع تقرير الأرباح)
  // 🧾 ضريبة القيمة المضافة داخلة في sell_price/total_price — مش إيراد (نفس stats.EXPR)
  const deviceRevenue = devices.reduce((sum, d) => sum + ((parseFloat(d.sell_price) || 0) - (parseFloat(d.discount) || 0) - (parseFloat(d.vat_amount) || 0)), 0);
  const deviceCost = devices.reduce((sum, d) => sum + (parseFloat(d.purchase_cost) || 0), 0);

  // إيرادات وتكلفة الإكسسوارات
  // ✅ FIX: استخدام total_price (بعد الخصم) بدل unit_price (قبل الخصم)
  // ✅ F3: خصم المرتجعات الجزئية | F4: تفضيل لقطة التكلفة cost_at_sale
  const accessoryRevenue = accessorySales.reduce((sum, s) => {
    const qty = Math.abs(parseFloat(s.quantity) || 0);
    const gross = parseFloat(s.total_price) || (qty * (parseFloat(s.unit_price) || 0) - (parseFloat(s.discount) || 0));
    // 🧾 الضريبة مش إيراد — على الكمية المتبقية (مراجعة Codex #5)
    return sum + (gross - (parseFloat(s.refund_amount) || 0) - vatForRemainingQty(s));
  }, 0);
  const accessoryCost = accessorySales.reduce((sum, s) => {
    const qty = Math.abs(parseFloat(s.quantity) || 0);
    const netQty = Math.max(0, qty - (parseFloat(s.returned_quantity) || 0));
    const unitCost = parseFloat(s.cost_at_sale ?? s.purchase_price) || 0;
    return sum + (netQty * unitCost);
  }, 0);

  // إيرادات وتكلفة قطع الغيار (نقطة البيع)
  const repairPartsPosRevenue = repairPartsPosSales.reduce((sum, s) => sum + ((parseFloat(s.total_price) || 0) - (parseFloat(s.refund_amount) || 0) - vatForRemainingQty(s)), 0);
  const repairPartsPosCost = repairPartsPosSales.reduce((sum, s) => {
    const qty = Math.abs(parseFloat(s.quantity) || 1);
    const netQty = Math.max(0, qty - (parseFloat(s.returned_quantity) || 0));
    const cost = parseFloat(s.cost_price) || 0;
    return sum + (netQty * cost);
  }, 0);
  // قطع الغيار من الصيانة (مستهلكة): إيراد = تكلفة للعرض، ربح = 0
  const repairPartsRevRevenue = repairPartsSales.reduce((sum, s) => {
    const qty = Math.abs(parseFloat(s.qty) || parseFloat(s.quantity) || 1);
    const cost = parseFloat(s.unit_cost) || 0;
    return sum + (qty * cost);
  }, 0);
  const repairPartsRevCost = repairPartsRevRevenue;
  const repairPartsTotalRevenue = repairPartsPosRevenue + repairPartsRevRevenue;
  const repairPartsTotalCost = repairPartsPosCost + repairPartsRevCost;

  const totalRevenue = deviceRevenue + accessoryRevenue + repairPartsTotalRevenue;
  const totalCost = deviceCost + accessoryCost + repairPartsTotalCost;
  const grossProfit = totalRevenue - totalCost;
  const profitMargin = totalRevenue > 0 ? (grossProfit / totalRevenue * 100) : 0;

  const totalInvoicesCount = devices.length + accessorySales.length + repairPartsPosSales.length + repairPartsSales.length;
  const repairPartsPieces = repairPartsPosSales.reduce((s, r) => s + Math.abs(parseInt(r.quantity) || 1), 0) +
    repairPartsSales.reduce((s, r) => s + Math.abs(parseInt(r.qty) || parseInt(r.quantity) || 1), 0);

  // Stats
  document.getElementById('salesStats').innerHTML = `
    <div class="kpi-chip green">
      <div class="stat-header"><span class="stat-icon">💰</span></div>
      <div class="stat-label">إجمالي المبيعات</div>
      <div class="stat-value">${fmtMoney(totalRevenue, { abbrev: false })}</div>
    </div>
    <div class="kpi-chip purple">
      <div class="stat-header"><span class="stat-icon">📈</span></div>
      <div class="stat-label">إجمالي الربح</div>
      <div class="stat-value" style="color:var(--success)">${fmtMoney(grossProfit, { abbrev: false })}</div>
      <div class="stat-desc">هامش ${profitMargin.toFixed(1)}%</div>
    </div>
    <div class="kpi-chip cyan">
      <div class="stat-header"><span class="stat-icon">📱</span></div>
      <div class="stat-label">مبيعات الأجهزة</div>
      <div class="stat-value">${fmtMoney(deviceRevenue, { abbrev: false })}</div>
      <div class="stat-desc">${devices.length} جهاز</div>
    </div>
    <div class="kpi-chip orange">
      <div class="stat-header"><span class="stat-icon">🎧</span></div>
      <div class="stat-label">مبيعات الإكسسوارات</div>
      <div class="stat-value">${fmtMoney(accessoryRevenue, { abbrev: false })}</div>
      <div class="stat-desc">${accessorySales.length} عملية</div>
    </div>
    <div class="kpi-chip" style="--card-color:#f59e0b">
      <div class="stat-header"><span class="stat-icon">🔧</span></div>
      <div class="stat-label">قطع الغيار (POS + صيانة)</div>
      <div class="stat-value">${fmtMoney(repairPartsTotalRevenue, { abbrev: false })}</div>
      <div class="stat-desc">${repairPartsPosSales.length + repairPartsSales.length} عملية (${repairPartsPieces} قطعة)</div>
    </div>
  `;

  document.getElementById('salesTotalRevenue').textContent = fmtMoney(totalRevenue, { abbrev: false });
  document.getElementById('salesCOGS').textContent = fmtMoney(totalCost, { abbrev: false });
  document.getElementById('salesGrossProfit').textContent = fmtMoney(grossProfit, { abbrev: false });
  document.getElementById('salesProfitMargin').textContent = profitMargin.toFixed(1) + '%';
  document.getElementById('salesInvoicesCount').textContent = totalInvoicesCount;
  document.getElementById('salesAvgInvoice').textContent = fmtMoney(totalRevenue / (totalInvoicesCount || 1), { abbrev: false });
  document.getElementById('salesDevicesSold').textContent = devices.length;
  document.getElementById('salesAccessoriesSold').textContent = accessorySales.reduce((s, a) => s + Math.abs(parseInt(a.quantity) || 1), 0) + (repairPartsPieces ? ` + ${repairPartsPieces} قطع غيار` : '');

  createSalesCharts(devices, accessorySales, repairPartsPosSales, repairPartsSales);
  renderSalesTable(devices, accessorySales, repairPartsPosSales, repairPartsSales);
}

function createSalesCharts(devices, accessorySales, repairPartsPosSales, repairPartsSales) {
  repairPartsPosSales = repairPartsPosSales || [];
  repairPartsSales = repairPartsSales || [];
  const getDay = (str) => (str || '').split('T')[0].split(' ')[0];

  const dailyCtx = document.getElementById('dailySalesChart');
  if (dailyCtx) {
    if (charts.dailySales) charts.dailySales.destroy();
    const last7Days = getLast7Days();
    const salesByDay = last7Days.map(day => {
      const deviceSales = devices.filter(d => getDay(d.sale_date) === day).reduce((s, d) => s + (parseFloat(d.sell_price) || 0) - (parseFloat(d.vat_amount) || 0), 0);
      const accSales = accessorySales.filter(a => getDay(a.created_at) === day).reduce((s, a) => {
        const qty = Math.abs(parseFloat(a.quantity) || 0);
        return s + (qty * (parseFloat(a.unit_price) || 0));
      }, 0);
      const posParts = repairPartsPosSales.filter(r => getDay(r.created_at) === day).reduce((s, r) => s + (parseFloat(r.total_price) || 0) - (parseFloat(r.vat_amount) || 0), 0);
      const repParts = repairPartsSales.filter(r => getDay(r.delivered_at || r.created_at) === day).reduce((s, r) => {
        const qty = Math.abs(parseFloat(r.qty) || parseFloat(r.quantity) || 1);
        return s + (qty * (parseFloat(r.unit_cost) || 0));
      }, 0);
      return deviceSales + accSales + posParts + repParts;
    });
    charts.dailySales = new Chart(dailyCtx, {
      type: 'line',
      data: {
        labels: last7Days.map(d => formatShortDate(d)),
        datasets: [{ label: 'المبيعات', data: salesByDay, borderColor: '#3b82f6', backgroundColor: 'rgba(59,130,246,0.1)', tension: 0.4, fill: true }]
      },
      options: getChartOptions()
    });
  }

  const typeCtx = document.getElementById('salesByTypeChart');
  if (typeCtx) {
    if (charts.salesByType) charts.salesByType.destroy();
    // ✅ FIX: خصم الـ discount من إيرادات الأجهزة والإكسسوارات
    const deviceRevenue = devices.reduce((s, d) => s + ((parseFloat(d.sell_price) || 0) - (parseFloat(d.discount) || 0) - (parseFloat(d.vat_amount) || 0)), 0);
    const accessoryRevenue = accessorySales.reduce((s, a) => {
      const revenue = parseFloat(a.total_price) || (Math.abs(parseFloat(a.quantity) || 0) * (parseFloat(a.unit_price) || 0) - (parseFloat(a.discount) || 0));
      return s + revenue - (parseFloat(a.vat_amount) || 0);
    }, 0);
    const repairPartsPosRevenue = repairPartsPosSales.reduce((s, r) => s + (parseFloat(r.total_price) || 0) - (parseFloat(r.vat_amount) || 0), 0);
    const repairPartsRevRevenue = repairPartsSales.reduce((s, r) => {
      const qty = Math.abs(parseFloat(r.qty) || parseFloat(r.quantity) || 1);
      return s + (qty * (parseFloat(r.unit_cost) || 0));
    }, 0);
    const repairPartsRevenue = repairPartsPosRevenue + repairPartsRevRevenue;
    const labels = repairPartsRevenue > 0 ? ['الأجهزة', 'الإكسسوارات', 'قطع الغيار'] : ['الأجهزة', 'الإكسسوارات'];
    const data = repairPartsRevenue > 0 ? [deviceRevenue, accessoryRevenue, repairPartsRevenue] : [deviceRevenue, accessoryRevenue];
    const colors = repairPartsRevenue > 0 ? ['#3b82f6', '#a855f7', '#f59e0b'] : ['#3b82f6', '#a855f7'];
    charts.salesByType = new Chart(typeCtx, {
      type: 'doughnut',
      data: {
        labels,
        datasets: [{ data, backgroundColor: colors, borderWidth: 0 }]
      },
      options: { responsive: true, maintainAspectRatio: false, plugins: { legend: { position: 'bottom', labels: { color: '#8b93a6' } } } }
    });
  }
}

function renderSalesTable(devices, accessorySales, repairPartsPosSales, repairPartsSales) {
  const container = document.getElementById('salesTableBody');
  repairPartsPosSales = repairPartsPosSales || [];
  repairPartsSales = repairPartsSales || [];

  // ✅ FIX: استخدام total_price (بعد الخصم) بدل unit_price (قبل الخصم)
  const formattedAccessorySales = accessorySales.map(s => {
    const qty = Math.abs(parseFloat(s.quantity) || 1);
    const revenue = parseFloat(s.total_price) || (qty * (parseFloat(s.unit_price) || 0) - (parseFloat(s.discount) || 0));
    const purchasePrice = parseFloat(s.purchase_price) || 0;
    return {
      ...s,
      type: 'accessory',
      date: s.created_at,
      product_name: s.accessory_name,
      quantity: qty,
      revenue: revenue,
      cost: qty * purchasePrice
    };
  });

  const formattedPosParts = repairPartsPosSales.map(s => {
    const qty = Math.abs(parseFloat(s.quantity) || 1);
    const revenue = parseFloat(s.total_price) || 0;
    const cost = (parseFloat(s.cost_price) || 0) * qty;
    return {
      ...s,
      type: 'repair_part',
      date: s.created_at,
      product_name: s.part_name || s.part_category || 'قطع غيار',
      quantity: qty,
      revenue,
      cost,
      invoice_number: s.invoice_number,
      client_name: s.client_name
    };
  });

  const formattedRepParts = repairPartsSales.map(s => {
    const qty = Math.abs(parseFloat(s.qty) || parseFloat(s.quantity) || 1);
    const cost = (parseFloat(s.unit_cost) || 0) * qty;
    return {
      ...s,
      type: 'repair_part',
      date: s.delivered_at || s.created_at,
      product_name: s.part_name || s.part_category || 'قطع غيار (صيانة)',
      quantity: qty,
      revenue: cost,
      cost,
      invoice_number: s.ticket_no,
      client_name: s.customer_name
    };
  });

  const allSales = [
    ...devices.map(d => ({
      ...d,
      type: 'device',
      date: d.sale_date,
      product_name: `${d.type || ''} ${d.model || ''} ${d.storage || ''}`.trim(),
      quantity: 1,
      revenue: (parseFloat(d.sell_price) || 0) - (parseFloat(d.vat_amount) || 0),
      cost: parseFloat(d.purchase_cost) || 0
    })),
    ...formattedAccessorySales,
    ...formattedPosParts,
    ...formattedRepParts
  ].sort((a, b) => new Date(b.date) - new Date(a.date));

  if (!allSales.length) {
    container.innerHTML = '<tr><td colspan="10" class="empty-state">لا توجد مبيعات</td></tr>';
    return;
  }

  const typeBadge = (t) => t === 'device' ? 'badge-info' : t === 'accessory' ? 'badge-purple' : 'badge-warning';
  const typeLabel = (t) => t === 'device' ? 'جهاز' : t === 'accessory' ? 'إكسسوار' : 'قطع غيار';

  container.innerHTML = allSales.slice(0, 80).map((s, i) => {
    const profit = s.revenue - s.cost;
    return `
      <tr>
        <td>${i + 1}</td>
        <td>${formatDate(s.date)}</td>
        <td>${s.invoice_number || '-'}</td>
        <td>${s.client_name || s.customer_name || 'نقدي'}</td>
        <td><span class="badge ${typeBadge(s.type)}">${typeLabel(s.type)}</span></td>
        <td>${escapeHtml(s.product_name || '-')}</td>
        <td>${s.type === 'device' && s.ram ? escapeHtml(String(s.ram)) : '-'}</td>
        <td>${s.quantity || 1}</td>
        <td><strong>${fmtMoney(s.revenue, { abbrev: false })}</strong></td>
        <td style="color:${profit >= 0 ? 'var(--success)' : 'var(--danger)'}">${fmtMoney(profit, { abbrev: false })}</td>
      </tr>
    `;
  }).join('');
}

// ═══════════════════════════════════════════════════════════════
// 🧾 INVOICES REPORT (فواتير نقطة البيع)
// ═══════════════════════════════════════════════════════════════
async function loadInvoicesReport() {
  Logger.log('[REPORTS] Loading invoices report...');
  applyReportPeriodFilter('invoice');

  try {
    // جلب مبيعات الأجهزة
    const invoiceFrom = document.getElementById('invoiceDateFrom')?.value || '';
    const invoiceTo = document.getElementById('invoiceDateTo')?.value || '';
    // 🔴 `limit` صريح: السقف الافتراضي 500 كان بيقصّ الفواتير في صمت لما
    //    الفترة تضم أكتر من 500 جهاز مباع — نفس اللي بيتعمل مع قطع الغيار
    //    تحت (`limit=100000`).
    const deviceParams = new URLSearchParams({ sold_from: invoiceFrom, sold_to: invoiceTo, limit: '100000' });
    const devicesRes = await fetch(`elos-db://inventory?${deviceParams}`);
    const devicesData = await devicesRes.json();
    const soldDevices = (Array.isArray(devicesData) ? devicesData : (devicesData.devices || [])).filter(d => d.status === 'sold');

    // جلب حركات الإكسسوارات (مبيعات ومرتجعات)
    const accessorySalesRes = await fetch('elos-db://accessory-movements?type=sale');
    const accessorySalesData = await accessorySalesRes.json();
    const accessorySales = Array.isArray(accessorySalesData) ? accessorySalesData : (accessorySalesData.movements || []);

    const accessoryReturnsRes = await fetch('elos-db://accessory-movements?type=return');
    const accessoryReturnsData = await accessoryReturnsRes.json();
    let accessoryReturns = Array.isArray(accessoryReturnsData) ? accessoryReturnsData : (accessoryReturnsData.movements || []);
    // فلترة: فقط مرتجعات المبيعات (client_id موجود أو reference_type بتاع بيع)
    // استبعاد مرتجعات التوريد (purchase_return, invoice_return, quick_return)
    accessoryReturns = accessoryReturns.filter(r =>
      r.client_id ||
      r.reference_type === 'sale_return' ||
      (r.reference_type && !r.reference_type.includes('purchase') && !r.reference_type.includes('invoice_return') && !r.reference_type.includes('quick_return'))
    ).filter(r =>
      !r.notes?.includes('مرتجع توريد') &&
      !r.notes?.includes('مرتجع شراء') &&
      !r.supplier_id
    );

    // ✅ جلب مبيعات قطع الغيار من نقطة البيع — كانت ناقصة تماماً:
    //    فاتورة فيها إكسسوارات + قطع غيار كانت بتظهر في التقرير بإجمالي
    //    الإكسسوارات بس (أقل من قيمتها الحقيقية في نقطة البيع)
    let repairPartSales = [];
    try {
      const rpRes = await fetch('elos-db://repair-parts-pos-sales?include_returned=true&limit=100000');
      if (rpRes.ok) {
        const rpData = await rpRes.json();
        repairPartSales = Array.isArray(rpData) ? rpData : (rpData.sales || []);
      }
    } catch (e) { Logger.warn('[REPORTS] Failed to load repair-part POS sales for invoices:', e); }

    // جلب مرتجعات الأجهزة (من sales table)
    // كل الصفحات مش آخر 500 صف: المرتجعات القديمة كانت بتختفي من التبويب لما
    // عدد البيعات يعدّي 500 (نفس سبب fetchAllSales في تقرير الأرباح)
    const allSales = await fetchAllSales('', '');
    const deviceReturns = allSales.filter(s => s.status === 'returned');

    // ✅ FIX: تجميع الأصناف حسب رقم الفاتورة بدلاً من عرض كل صنف كفاتورة مستقلة
    // جمع كل عناصر البيع (أجهزة + إكسسوارات) في مصفوفة واحدة
    const allSaleItems = [];

    // أجهزة مباعة
    soldDevices.forEach(d => {
      allSaleItems.push({
        id: d.id,
        invoice_number: d.invoice_number || `SAL-${String(d.id).padStart(6, '0')}`,
        type: 'sale',
        category: 'device',
        date: d.sale_date || d.created_at,
        // 🚚 الطرف مورد؟ الاسم متسجّل في `customer_name` عادي، والعلامة دي
        //    بتخلّي الفاتورة تقول «المورد» بدل «العميل».
        is_supplier: !!d.buyer_supplier_id,
        client_name: d.client_name || d.customer_name || 'نقدي',
        seller_name: d.seller_name || d.username || '',
        items_count: 1,
        item_name: `${d.type || ''} ${d.model || ''} ${d.storage || ''}`.trim() || 'جهاز',
        total: (parseFloat(d.sell_price) || 0) - (parseFloat(d.discount) || 0),
        vat: parseFloat(d.vat_amount) || 0,
        discount: parseFloat(d.discount) || 0,
        paid: parseFloat(d.paid_now) || parseFloat(d.sell_price) || 0,
        payment_method: d.payment_method || 'cash',
        status: 'completed'
      });
    });

    // مبيعات إكسسوارات
    accessorySales.forEach(s => {
      const qty = Math.abs(parseFloat(s.quantity) || 1);
      allSaleItems.push({
        id: s.id,
        invoice_number: s.invoice_number || `ACC-${String(s.id).padStart(6, '0')}`,
        type: 'sale',
        category: 'accessory',
        date: s.created_at,
        client_name: s.client_name || 'نقدي',
        seller_name: s.seller_name || s.username || '',
        items_count: qty,
        item_name: s.accessory_name || 'إكسسوار',
        total: parseFloat(s.total_price) || 0,
        vat: parseFloat(s.vat_amount) || 0,
        discount: parseFloat(s.discount) || 0,
        paid: parseFloat(s.paid_amount) || parseFloat(s.total_price) || 0,
        payment_method: s.payment_method || 'cash',
        status: 'completed'
      });
    });

    // ✅ مبيعات قطع الغيار (نقطة البيع) — بتدخل في تجميع الفاتورة بنفس رقمها
    repairPartSales.filter(s => s.status !== 'returned').forEach(s => {
      const qty = Math.abs(parseFloat(s.quantity) || 1);
      allSaleItems.push({
        id: s.id,
        invoice_number: s.invoice_number || `RPS-${String(s.id).padStart(6, '0')}`,
        type: 'sale',
        category: 'repair_part',
        date: s.created_at,
        client_name: s.client_name || 'نقدي',
        seller_name: s.seller_name || s.username || '',
        items_count: qty,
        item_name: s.part_name || 'قطعة غيار',
        total: parseFloat(s.total_price) || 0,
        vat: parseFloat(s.vat_amount) || 0,
        discount: parseFloat(s.discount) || 0,
        paid: parseFloat(s.paid_amount) || parseFloat(s.total_price) || 0,
        payment_method: s.payment_method || 'cash',
        status: 'completed'
      });
    });

    // ✅ تجميع عناصر البيع حسب invoice_number
    const saleInvoicesMap = {};
    allSaleItems.forEach(item => {
      const invNum = item.invoice_number;
      if (!saleInvoicesMap[invNum]) {
        saleInvoicesMap[invNum] = {
          id: item.id,
          invoice_number: invNum,
          type: 'sale',
          category: 'mixed', // سيتم تحديثه
          date: item.date,
          is_supplier: !!item.is_supplier,
          client_name: item.client_name,
          seller_name: item.seller_name || item.username || '',
          items_count: 0,
          item_names: [],
          total: 0,
          vat: 0,
          discount: 0,
          paid: 0,
          payment_method: item.payment_method,
          status: 'completed',
          categories: new Set()
        };
      }
      const inv = saleInvoicesMap[invNum];
      inv.items_count += item.items_count;
      inv.item_names.push(item.item_name);
      inv.total += item.total;
      inv.vat += item.vat || 0;
      inv.discount += item.discount;
      inv.paid += item.paid;
      inv.categories.add(item.category);
      // أقدم تاريخ
      if (new Date(item.date) < new Date(inv.date)) inv.date = item.date;
    });

    // تحويل الـ map لـ array وتحديد الفئة
    const groupedSaleInvoices = Object.values(saleInvoicesMap).map(inv => {
      const cats = Array.from(inv.categories);
      if (cats.length === 1) inv.category = cats[0];
      else inv.category = 'mixed';

      // تحديد اسم العنصر المعروض
      if (inv.item_names.length === 1) {
        inv.item_name = inv.item_names[0];
      } else {
        inv.item_name = inv.item_names.slice(0, 2).join('، ') + (inv.item_names.length > 2 ? ` +${inv.item_names.length - 2}` : '');
      }
      delete inv.item_names;
      delete inv.categories;
      return inv;
    });

    // 🔴 رقم العرض `RET-…` **ملفّق في الواجهة** — بيتعمل باستبدال البادئة
    //    (`SAL-` → `RET-`) ومش موجود في القاعدة خالص. زراري «عرض» و«طباعة»
    //    كانوا بيبعتوه لـ`invoice/<رقم>` اللي بيدوّر في `sales.invoice_number`
    //    → 404 «خطأ في تحميل تفاصيل الفاتورة» على كل صف مرتجع.
    //    (عدّاد `RET-` الحقيقي بيتولّد في راوت `return-invoice` بس، وبيتخزّن
    //     في `return_request_keys` — مافيش عمود ليه على `sales` أصلاً.)
    //    فالصف بقى يشيل `lookup_number` = رقم الفاتورة **الحقيقي**، والعرض
    //    فاضل زي ما هو.
    // مرتجعات الأجهزة
    const deviceReturnInvoices = deviceReturns.map(r => ({
      id: r.id,
      // 🧾 رقم المرتجع الحقيقي المحفوظ (Migration 158). الاستبدال القديم
      //    (`SAL-` → `RET-`) فاضل **احتياطي للصفوف القديمة بس** — رقم عرض
      //    مالوش وجود في القاعدة، فالفتح بيرجع لرقم البيعة ساعتها.
      invoice_number: r.return_invoice_number
        || (r.invoice_number ? r.invoice_number.replace('SAL-', 'RET-') : `RET-${String(r.id).padStart(6, '0')}`),
      lookup_number: r.return_invoice_number || r.invoice_number || null,
      source_invoice_number: r.invoice_number || null,
      type: 'return',
      category: 'device',
      date: r.returned_at || r.created_at,
      client_name: r.client_name || r.customer_name || 'نقدي',
      seller_name: r.seller_name || r.username || '',
      items_count: 1,
      item_name: 'مرتجع جهاز',
      total: parseFloat(r.refund_amount) || 0,
      paid: 0,
      payment_method: 'cash',
      status: 'returned',
      return_reason: r.return_reason
    }));

    // مرتجعات الإكسسوارات
    const accessoryReturnInvoices = accessoryReturns.map(r => {
      const qty = Math.abs(parseFloat(r.quantity) || 1);
      const unitPrice = parseFloat(r.unit_price) || 0;
      return {
        id: r.id,
        invoice_number: r.invoice_number ? r.invoice_number.replace('ACC-', 'RET-') : `RET-${String(r.id).padStart(6, '0')}`,
        lookup_number: r.invoice_number || null,
        type: 'return',
        category: 'accessory',
        date: r.created_at,
        client_name: r.client_name || 'نقدي',
        seller_name: r.seller_name || r.username || '',
        items_count: qty,
        item_name: r.accessory_name || 'مرتجع إكسسوار',
        total: qty * unitPrice,
        paid: 0,
        payment_method: 'cash',
        status: 'returned'
      };
    });

    // ✅ مرتجعات قطع الغيار (صف البيع نفسه بيتعلم returned)
    const repairPartReturnInvoices = repairPartSales.filter(s => s.status === 'returned').map(r => ({
      id: r.id,
      invoice_number: r.return_invoice_number
        || (r.invoice_number ? r.invoice_number.replace('SAL-', 'RET-') : `RET-${String(r.id).padStart(6, '0')}`),
      lookup_number: r.return_invoice_number || r.invoice_number || null,
      source_invoice_number: r.invoice_number || null,
      type: 'return',
      category: 'repair_part',
      date: r.returned_at || r.created_at,
      client_name: r.client_name || 'نقدي',
      seller_name: r.seller_name || r.username || '',
      items_count: Math.abs(parseFloat(r.quantity) || 1),
      item_name: r.part_name || 'مرتجع قطعة غيار',
      total: parseFloat(r.refund_amount) || parseFloat(r.total_price) || 0,
      paid: 0,
      payment_method: 'cash',
      status: 'returned',
      return_reason: r.return_reason
    }));

    // دمج كل الفواتير المجمّعة
    const allInvoices = [
      ...groupedSaleInvoices,
      ...deviceReturnInvoices,
      ...accessoryReturnInvoices,
      ...repairPartReturnInvoices
    ].sort((a, b) => new Date(b.date) - new Date(a.date));

    // حفظ البيانات
    reportsData.invoices = allInvoices;

    // تطبيق الفلاتر (بما فيها التاريخ من فلتر الفترة) وتحديث البطاقات والجدول
    filterInvoices();

    Logger.log('[REPORTS] Invoices loaded:', allInvoices.length);

  } catch (error) {
    Logger.error('[REPORTS] Error loading invoices:', error);
    showToast('خطأ في تحميل الفواتير', 'error');
  }
}

function renderInvoicesTable(invoices) {
  const container = document.getElementById('invoicesTableBody');
  const countEl = document.getElementById('invoicesTableCount');
  const state = reportTableState.invoices;
  const start = (state.page - 1) * state.pageSize;
  const visible = invoices.slice(start, start + state.pageSize);
  if (countEl) countEl.textContent = `${invoices.length} فاتورة`;
  const cap = document.getElementById('invoicesTableCap');
  if (cap) cap.textContent = `معروض ${visible.length} من إجمالي ${invoices.length}`;
  document.getElementById('invoicesPrevPage')?.toggleAttribute('disabled', state.page <= 1);
  document.getElementById('invoicesNextPage')?.toggleAttribute('disabled', start + state.pageSize >= invoices.length);
  if (!invoices.length) { container.innerHTML = '<tr><td colspan="12" class="empty-state">لا توجد فواتير</td></tr>'; return; }
  const typeLabels = { sale: 'بيع', return: 'مرتجع' };
  const typeClasses = { sale: 'badge-success', return: 'badge-danger' };
  const categoryLabels = { device: 'جهاز', accessory: 'إكسسوار', mixed: 'متعدد', repair_part: 'قطع غيار' };
  const _cu = window.currentUser || JSON.parse(localStorage.getItem('currentUser') || '{}');
  const isAdmin = _cu.role === 'admin' || _cu.role === 'manager';
  container.innerHTML = visible.map((inv, i) => {
    const remaining = inv.total - inv.paid;
    const isPaid = remaining <= 0 || inv.type === 'return';
    const editItem = (isAdmin && inv.type === 'sale') ? `<div class="wh-menu"><button class="wh-row-btn" onclick="toggleWhRowMenu(event)" title="إجراءات أخرى" aria-label="إجراءات أخرى"><i data-lucide="more-horizontal"></i></button><div class="wh-menu-list"><button class="wh-menu-item" onclick="closeWhRowMenus(); openEditInvoiceModal('${inv.invoice_number}')"><i data-lucide="pencil"></i><span>تعديل الفاتورة</span></button></div></div>` : '';
    // 🔑 الفتح والطباعة بالرقم **الحقيقي** مش رقم العرض — صفوف المرتجعات
    //    بيتعرض عليها `RET-…` ملفّق مش موجود في القاعدة. ولو البيعة أصلاً
    //    مالهاش رقم فاتورة، بنرجع لمسار المفتاح (`viewInvoiceDetails`).
    const lookup = inv.lookup_number || (inv.type === 'return' ? null : inv.invoice_number);
    const openBtns = lookup
      ? `<button class="wh-row-btn" onclick="viewInvoiceByNumber('${lookup}')" title="عرض" aria-label="عرض"><i data-lucide="eye"></i></button><button class="wh-row-btn" onclick="printInvoiceByNumber('${lookup}')" title="طباعة" aria-label="طباعة"><i data-lucide="printer"></i></button>`
      : `<button class="wh-row-btn" onclick="viewInvoiceDetails(${Number(inv.id) || 0}, '${inv.category}')" title="عرض" aria-label="عرض"><i data-lucide="eye"></i></button>`;
    return `<tr><td>${start + i + 1}</td><td><strong style="font-family:monospace;color:var(--primary)">${inv.invoice_number}</strong></td><td><span class="badge ${typeClasses[inv.type]}">${typeLabels[inv.type]}</span><span class="badge badge-info" style="margin-right:4px">${categoryLabels[inv.category]}</span></td><td>${formatDate(inv.date)}</td><td>${inv.client_name || '-'}</td><td>${inv.seller_name || '-'}</td><td title="${inv.item_name}">${inv.items_count} عنصر (${inv.item_name.substring(0, 20)}${inv.item_name.length > 20 ? '...' : ''})</td><td style="color:${inv.type === 'return' ? 'var(--danger)' : 'var(--success)'}">${inv.type === 'return' ? '-' : ''}${fmtMoney(inv.total, { abbrev: false })}</td><td style="color:var(--text-secondary)">${inv.type === 'sale' && Number(inv.vat) > 0 ? fmtMoney(inv.vat, { abbrev: false }) : '-'}</td><td>${inv.type === 'sale' ? fmtMoney(inv.paid, { abbrev: false }) : '-'}</td><td><span class="badge ${isPaid ? 'badge-success' : 'badge-warning'}">${isPaid ? 'مدفوع' : 'متبقي ' + fmtMoney(remaining, { abbrev: false })}</span></td><td class="wh-col-actions"><span class="wh-row-actions">${openBtns}${editItem}</span></td></tr>`;
  }).join('');
}
function filterInvoices() {
  const typeFilter = document.getElementById('invoiceTypeFilter').value;
  const searchFilter = document.getElementById('invoiceSearchFilter').value.toLowerCase();
  const dateFrom = document.getElementById('invoiceDateFrom')?.value;
  const dateTo = document.getElementById('invoiceDateTo')?.value;

  let filtered = reportsData.invoices || [];

  // ✅ فلتر التاريخ (من - إلى)
  if (dateFrom) {
    const fromDate = new Date(dateFrom);
    fromDate.setHours(0, 0, 0, 0);
    filtered = filtered.filter(inv => {
      const invDate = new Date(inv.date);
      invDate.setHours(0, 0, 0, 0);
      return invDate >= fromDate;
    });
  }
  if (dateTo) {
    const toDate = new Date(dateTo);
    toDate.setHours(23, 59, 59, 999);
    filtered = filtered.filter(inv => {
      const invDate = new Date(inv.date);
      return invDate <= toDate;
    });
  }

  if (typeFilter && typeFilter !== 'all') {
    filtered = filtered.filter(inv => inv.type === typeFilter);
  }

  if (searchFilter) {
    filtered = filtered.filter(inv =>
      (inv.invoice_number && inv.invoice_number.toLowerCase().includes(searchFilter)) ||
      (inv.client_name && inv.client_name.toLowerCase().includes(searchFilter)) ||
      (inv.item_name && inv.item_name.toLowerCase().includes(searchFilter))
    );
  }

  // ✅ تحديث البطاقات بناءً على الفواتير المفلترة
  updateInvoiceStats(filtered);

  reportTableState.invoices.page = 1;
  reportTableState.invoices.rows = filtered;
  reportTableState.invoices.total = filtered.length;
  renderInvoicesTable(filtered);
}

async function changeInvoicesReportPage(delta) {
  const state = reportTableState.invoices;
  const next = state.page + delta;
  if (next < 1 || (next - 1) * state.pageSize >= state.rows.length) return;
  state.page = next;
  renderInvoicesTable(state.rows);
}

// ✅ دالة تحديث بطاقات الإحصائيات
function updateInvoiceStats(invoices) {
  const salesInvoices = invoices.filter(i => i.type === 'sale');
  const returnInvoices = invoices.filter(i => i.type === 'return');

  const totalSalesAmount = salesInvoices.reduce((sum, i) => sum + i.total, 0);
  const totalReturnsAmount = returnInvoices.reduce((sum, i) => sum + i.total, 0);

  document.getElementById('invoicesTotalCount').textContent = salesInvoices.length;
  document.getElementById('invoicesTotalAmount').textContent = fmtMoney(totalSalesAmount, { abbrev: false });
  document.getElementById('invoicesReturnsCount').textContent = returnInvoices.length;
  document.getElementById('invoicesReturnsAmount').textContent = fmtMoney(totalReturnsAmount, { abbrev: false });
}

function resetInvoiceFilters() {
  document.getElementById('invoiceTypeFilter').value = 'all';
  document.getElementById('invoiceSearchFilter').value = '';
  const periodEl = document.getElementById('invoicePeriodFilter');
  if (periodEl) {
    periodEl.value = 'last_month';
    applyReportPeriodFilter('invoice');
  }
  filterInvoices();
}

// متغير لحفظ الفاتورة الحالية المعروضة
let currentViewedInvoice = null;

async function viewInvoiceDetails(id, category) {
  Logger.log('[REPORTS] Viewing invoice details:', id, category);

  try {
    let invoiceData = null;

    if (category === 'device') {
      // البحث في البيانات المحملة مسبقاً
      const device = (reportsData.devices || []).find(d => d.id === id);

      if (device) {
        invoiceData = {
          id: device.id,
          invoice_number: device.invoice_number || `SAL-${String(device.id).padStart(6, '0')}`,
          type: device.status === 'returned' ? 'return' : 'sale',
          category: 'device',
          date: device.sale_date || device.created_at,
          client_name: device.client_name || device.customer_name || 'نقدي',
          client_phone: device.client_phone || device.customer_phone || '',
          items: [{
            name: `${device.type || ''} ${device.model || ''}`.trim(),
            brand: device.type,
            model: device.model,
            storage: device.storage,
            ram: device.ram,
            color: device.color,
            condition: device.condition,
            imei1: device.imei1,
            imei2: device.imei2,
            battery_health: device.battery_health,
            battery_cycles: device.battery_cycles, // 🔁 M187 — سطر المواصفات
            price: parseFloat(device.sell_price) || 0
          }],
          subtotal: parseFloat(device.sell_price) || 0,
          discount: parseFloat(device.discount) || 0,
          total: (parseFloat(device.sell_price) || 0) - (parseFloat(device.discount) || 0),
          paid: parseFloat(device.paid_now) || parseFloat(device.sell_price) || 0,
          payment_method: device.payment_method || 'cash',
          return_reason: device.return_reason
        };
      }
    } else if (category === 'accessory') {
      // البحث في حركات الإكسسوارات المحملة
      const movement = (reportsData.accessorySales || []).find(m => m.id === id);

      if (movement) {
        const qty = Math.abs(parseFloat(movement.quantity) || 1);
        const unitPrice = parseFloat(movement.unit_price) || 0;

        invoiceData = {
          id: movement.id,
          invoice_number: movement.invoice_number || `ACC-${String(movement.id).padStart(6, '0')}`,
          type: movement.type === 'return' ? 'return' : 'sale',
          category: 'accessory',
          date: movement.created_at,
          client_name: movement.client_name || 'نقدي',
          client_phone: movement.client_phone || '',
          items: [{
            name: movement.accessory_name || 'إكسسوار',
            category: movement.category,
            barcode: movement.barcode,
            quantity: qty,
            unit_price: unitPrice,
            price: qty * unitPrice
          }],
          subtotal: qty * unitPrice,
          discount: 0,
          total: qty * unitPrice,
          paid: parseFloat(movement.paid_amount) || (qty * unitPrice),
          payment_method: movement.payment_method || 'cash'
        };
      }
    }

    if (!invoiceData) {
      // إذا لم نجد البيانات من API، نبحث في البيانات المحفوظة
      const cachedInvoice = (reportsData.invoices || []).find(inv => inv.id === id && inv.category === category);
      if (cachedInvoice) {
        invoiceData = {
          ...cachedInvoice,
          items: [{
            name: cachedInvoice.item_name,
            quantity: cachedInvoice.items_count,
            price: cachedInvoice.total
          }],
          subtotal: cachedInvoice.total,
          discount: 0
        };
      }
    }

    if (!invoiceData) {
      showToast('لم يتم العثور على الفاتورة', 'error');
      return;
    }

    // حفظ الفاتورة الحالية
    currentViewedInvoice = invoiceData;

    // عرض التفاصيل في Modal
    renderInvoiceDetailsModal(invoiceData);

  } catch (error) {
    Logger.error('[REPORTS] Error loading invoice details:', error);
    showToast('خطأ في تحميل تفاصيل الفاتورة', 'error');
  }
}

// ✅ FIX: View invoice by invoice_number (uses the grouped invoice API)
async function viewInvoiceByNumber(invoiceNumber) {
  Logger.log('[REPORTS] Viewing invoice by number:', invoiceNumber);
  try {
    const response = await fetch(`elos-db://invoice/${invoiceNumber}`);
    if (!response.ok) throw new Error('فشل تحميل الفاتورة');
    const invoice = await response.json();

    const invoiceData = {
      id: invoice.items?.[0]?.sale_id || 0,
      invoice_number: invoice.invoice_number,
      type: invoice.is_return || invoice.status === 'returned' ? 'return' : 'sale',
      category: 'mixed',
      // 🧾 مستند المرتجع تاريخه تاريخ **الإرجاع**، وبيشاور على فاتورته الأصلية
      is_return: !!invoice.is_return,
      source_invoice_number: invoice.source_invoice_number || null,
      sold_at: invoice.sold_at || null,
      return_reason: invoice.return_reason || null,
      // 📝 ملاحظة الفاتورة (Migration 186) — بتتطبع على فاتورة البيع بس
      invoice_note: invoice.invoice_note || '',
      date: invoice.created_at,
      client_name: invoice.customer_name || invoice.client_name || 'نقدي',
      client_phone: invoice.customer_phone || '',
      items: (invoice.items || []).map(item => ({
        name: item.item_name || 'منتج',
        item_type: item.item_type,
        brand: item.type,
        model: item.model,
        storage: item.storage,
        ram: item.ram,
        color: item.color,
        condition: item.condition,
        imei1: item.imei1,
        imei2: item.imei2,
        battery_health: item.battery_health,
        battery_cycles: item.battery_cycles, // 🔁 M187 — سطر المواصفات
        category: item.type,
        quantity: item.quantity || 1,
        unit_price: item.unit_price || item.price,
        price: item.price || 0,
        cost: item.cost || 0,
        discount: item.discount || 0,
        paid_now: item.paid_now || 0,
        status: item.status
      })),
      subtotal: invoice.total_amount || 0,
      discount: invoice.total_discount || 0,
      total: (invoice.total_amount || 0) - (invoice.total_discount || 0),
      paid: invoice.total_paid || 0,
      payment_method: invoice.payment_method || 'cash'
    };

    // ↩️ فاتورة بيع فيها أصناف اتردّت جزئياً: الراوت بيرجّع كل الصفوف (المباعة
    //    والمرتجعة) وبيجمع إجماليها كله، فالشاشة كانت تقول 164,850 لفاتورة
    //    القايمة بتقول عليها 76,350 (3 أجهزة اتردّوا واتباعوا تاني في فاتورة
    //    تانية). الأصناف كلها بتتعرض (المرتجع بعلامته) والإجماليات على الحي بس.
    if (invoiceData.type !== 'return') {
      const live = invoiceData.items.filter(i => i.status !== 'returned');
      const returned = invoiceData.items.filter(i => i.status === 'returned');
      if (returned.length) {
        const sum = (arr, k) => arr.reduce((a, i) => a + (Number(i[k]) || 0), 0);
        invoiceData.subtotal = sum(live, 'price');
        invoiceData.discount = sum(live, 'discount');
        invoiceData.total = invoiceData.subtotal - invoiceData.discount;
        invoiceData.paid = sum(live, 'paid_now');
        invoiceData.returned_count = returned.length;
        invoiceData.returned_value = sum(returned, 'price');
      }
    }

    currentViewedInvoice = invoiceData;
    renderInvoiceDetailsModal(invoiceData);

  } catch (error) {
    Logger.error('[REPORTS] Error loading invoice:', error);
    showToast('خطأ في تحميل تفاصيل الفاتورة', 'error');
  }
}

// ✅ FIX: Print invoice by invoice_number
async function printInvoiceByNumber(invoiceNumber) {
  Logger.log('[REPORTS] Printing invoice:', invoiceNumber);
  try {
    // Try using the POS invoice print if available
    const response = await fetch(`elos-db://invoice/${invoiceNumber}`);
    if (!response.ok) throw new Error('فشل تحميل الفاتورة');
    const invoice = await response.json();

    // Use viewInvoiceByNumber first to load, then trigger print
    await viewInvoiceByNumber(invoiceNumber);
    // Trigger print from the modal if it has a print button
    setTimeout(() => {
      const printBtn = document.querySelector('#invoiceDetailsModal .btn-print, #invoiceDetailsModal [onclick*="print"]');
      if (printBtn) printBtn.click();
      else if (typeof printCurrentInvoice === 'function') printCurrentInvoice();
      else window.print();
    }, 500);

  } catch (error) {
    Logger.error('[REPORTS] Error printing invoice:', error);
    showToast('خطأ في طباعة الفاتورة', 'error');
  }
}

function renderInvoiceDetailsModal(invoice) {
  const container = document.getElementById('invoiceDetailsContent');
  const modal = document.getElementById('invoiceDetailsModal');

  const typeLabels = { sale: 'فاتورة بيع', return: 'فاتورة مرتجع' };
  const paymentLabels = { cash: 'نقدي', card: 'بطاقة', transfer: 'تحويل' };
  const remaining = invoice.total - invoice.paid;

  let itemsHTML = '';
  invoice.items.forEach(item => {
    // ↩️ صنف اتردّ من فاتورة بيع — كان بيظهر زي المباع بالظبط، فالجهاز
    //    اللي اتردّ واتباع تاني كان شكله «مباع في فاتورتين»
    const isReturnedItem = invoice.type !== 'return' && item.status === 'returned';
    itemsHTML += `
      <div class="invoice-item"${isReturnedItem ? ' style="opacity:.6;border-right:3px solid var(--danger)"' : ''}>
        <div class="invoice-item-name">${item.name || 'منتج'}${isReturnedItem ? ' <span class="badge badge-danger" style="margin-right:6px;font-size:11px">↩ مرتجع</span>' : ''}</div>
        <div class="invoice-item-details">
          ${item.brand ? `<div>الماركة: ${item.brand}</div>` : ''}
          ${item.ram ? `<div>الرام: ${item.ram}</div>` : ''}
          ${item.storage ? `<div>السعة: ${item.storage}</div>` : ''}
          ${item.color ? `<div>اللون: ${item.color}</div>` : ''}
          ${item.condition ? `<div>الحالة: ${item.condition}</div>` : ''}
          ${item.imei1 ? `<div style="font-family:monospace">IMEI1: ${item.imei1}</div>` : ''}
          ${item.imei2 ? `<div style="font-family:monospace">IMEI2: ${item.imei2}</div>` : ''}
          ${item.battery_health ? `<div>صحة البطارية: ${item.battery_health}%</div>` : ''}
          ${Number(item.battery_cycles) > 0 ? `<div>دورات الشحن: ${Number(item.battery_cycles)}</div>` : ''}
          ${item.category ? `<div>الصنف: ${item.category}</div>` : ''}
          ${item.quantity > 1 ? `<div>الكمية: ${item.quantity}</div>` : ''}
          ${item.unit_price ? `<div>سعر الوحدة: ${fmtMoney(item.unit_price, { abbrev: false })}</div>` : ''}
          <div style="font-weight:700;margin-top:5px;color:${isReturnedItem ? 'var(--danger)' : 'var(--success)'}${isReturnedItem ? ';text-decoration:line-through' : ''}">السعر: ${fmtMoney(item.price, { abbrev: false })}</div>
        </div>
      </div>
    `;
  });
  const liveCount = invoice.items.length - (invoice.returned_count || 0);
  const itemsTitle = `📦 الأصناف (${liveCount})` + (invoice.returned_count ? ` <span style="color:var(--danger);font-weight:400;font-size:12px">— ومرتجع ${invoice.returned_count} بقيمة ${fmtMoney(invoice.returned_value || 0, { abbrev: false })}</span>` : '');

  container.innerHTML = `
    <div class="invoice-detail-card">
      <div class="invoice-detail-header">
        <div class="invoice-number-big">${invoice.invoice_number}</div>
        <div class="invoice-type-badge ${invoice.type}">${typeLabels[invoice.type]}</div>
      </div>

      ${invoice.is_return && invoice.source_invoice_number ? `
        <div class="invoice-info-row">
          <span class="invoice-info-label">🧾 مرتجع من فاتورة</span>
          <span class="invoice-info-value" style="font-family:monospace">${invoice.source_invoice_number}</span>
        </div>
      ` : ''}
      <div class="invoice-info-row">
        <span class="invoice-info-label">${invoice.is_return ? '↩️ تاريخ الإرجاع' : '📅 التاريخ'}</span>
        <span class="invoice-info-value">${formatDate(invoice.date)}</span>
      </div>
      ${invoice.is_return && invoice.sold_at ? `
        <div class="invoice-info-row">
          <span class="invoice-info-label">📅 تاريخ البيع الأصلي</span>
          <span class="invoice-info-value">${formatDate(invoice.sold_at)}</span>
        </div>
      ` : ''}
      <!-- 🚚 الطرف مورد؟ اللافتة تقول «المورد» — اسم مورد تحت لافتة
           «العميل» بيخلّي الكاشير يشك إنه باع للطرف الغلط. -->
      <div class="invoice-info-row">
        <span class="invoice-info-label">${invoice.is_supplier ? '🚚 المورد' : '👤 العميل'}</span>
        <span class="invoice-info-value">${invoice.client_name || invoice.customer_name || (invoice.is_supplier ? 'مورد' : 'نقدي')}</span>
      </div>
      ${invoice.client_phone ? `
        <div class="invoice-info-row">
          <span class="invoice-info-label">📞 الهاتف</span>
          <span class="invoice-info-value">${invoice.client_phone}</span>
        </div>
      ` : ''}
      <div class="invoice-info-row">
        <span class="invoice-info-label">💳 طريقة الدفع</span>
        <span class="invoice-info-value">${paymentLabels[invoice.payment_method] || invoice.payment_method}</span>
      </div>
      ${invoice.return_reason ? `
        <div class="invoice-info-row">
          <span class="invoice-info-label">📝 سبب الإرجاع</span>
          <span class="invoice-info-value" style="color:var(--danger)">${invoice.return_reason}</span>
        </div>
      ` : ''}
    </div>

    <div class="invoice-items-section">
      <div class="invoice-items-title">${itemsTitle}</div>
      ${itemsHTML}
    </div>

    <div class="invoice-detail-card" style="margin-top:15px">
      ${invoice.discount > 0 ? `
        <div class="invoice-info-row">
          <span class="invoice-info-label">المجموع الفرعي</span>
          <span class="invoice-info-value">${fmtMoney(invoice.subtotal, { abbrev: false })}</span>
        </div>
        <div class="invoice-info-row">
          <span class="invoice-info-label">الخصم</span>
          <span class="invoice-info-value" style="color:var(--danger)">-${fmtMoney(invoice.discount, { abbrev: false })}</span>
        </div>
      ` : ''}
      <div class="invoice-info-row">
        <span class="invoice-info-label">المدفوع</span>
        <span class="invoice-info-value" style="color:var(--success)">${fmtMoney(invoice.paid, { abbrev: false })}</span>
      </div>
      ${remaining > 0 ? `
        <div class="invoice-info-row">
          <span class="invoice-info-label">المتبقي</span>
          <span class="invoice-info-value" style="color:var(--warning)">${fmtMoney(remaining, { abbrev: false })}</span>
        </div>
      ` : ''}
    </div>

    <div class="invoice-total-section">
      <div class="invoice-total-label">${invoice.type === 'return' ? 'قيمة المرتجع' : 'الإجمالي'}</div>
      <div class="invoice-total-value">${fmtMoney(invoice.total, { abbrev: false })}</div>
    </div>

    ${(() => {
      // الربح على الأصناف الحية بس — المرتجع خرج من الفاتورة
      const totalCost = invoice.items.filter(i => !(invoice.type !== 'return' && i.status === 'returned')).reduce((sum, item) => sum + (Number(item.cost || 0) * (item.quantity || 1)), 0);
      if (totalCost > 0 && invoice.type !== 'return') {
        const profit = invoice.total - totalCost;
        const profitPercent = invoice.total > 0 ? ((profit / invoice.total) * 100).toFixed(1) : 0;
        const profitColor = profit >= 0 ? 'var(--success)' : 'var(--danger)';
        return '<div class="invoice-detail-card" style="margin-top:15px;border:1px solid ' + (profit >= 0 ? 'rgba(16,185,129,0.3)' : 'rgba(239,68,68,0.3)') + ';background:' + (profit >= 0 ? 'rgba(16,185,129,0.05)' : 'rgba(239,68,68,0.05)') + '">' +
          '<div class="invoice-info-row"><span class="invoice-info-label">💰 تكلفة الشراء</span><span class="invoice-info-value">' + fmtMoney(totalCost, { abbrev: false }) + '</span></div>' +
          '<div class="invoice-info-row"><span class="invoice-info-label">📊 صافي الربح</span><span class="invoice-info-value" style="font-weight:900;font-size:18px;color:' + profitColor + '">' + (profit >= 0 ? '+' : '') + fmtMoney(profit, { abbrev: false }) + '</span></div>' +
          '<div class="invoice-info-row"><span class="invoice-info-label">📈 نسبة الربح</span><span class="invoice-info-value" style="color:' + profitColor + '">' + profitPercent + '%</span></div>' +
        '</div>';
      }
      return '';
    })()}
  `;

  modal.style.display = 'flex';
}

function closeInvoiceModal() {
  const modal = document.getElementById('invoiceDetailsModal');
  modal.style.display = 'none';
  currentViewedInvoice = null;
}

function printCurrentInvoice() {
  if (!currentViewedInvoice) {
    showToast('لا توجد فاتورة للطباعة', 'warning');
    return;
  }
  printSingleInvoice(currentViewedInvoice.id, currentViewedInvoice.category);
}

function printSingleInvoice(id, category) {
  // البحث عن الفاتورة
  let invoice = currentViewedInvoice;
  if (!invoice || invoice.id !== id) {
    invoice = (reportsData.invoices || []).find(inv => inv.id === id && inv.category === category);
  }

  if (!invoice) {
    showToast('لم يتم العثور على الفاتورة', 'error');
    return;
  }

  // ✅ استخدام التصميم المشترك من POS
  if (typeof buildReceiptHTML === 'function') {
    const invoiceDate = invoice.date ? new Date(invoice.date) : new Date();
    const items = (invoice.items || []).map(item => ({
      name: item.name || 'صنف',
      price: item.price || 0,
      qty: item.quantity || 1,
      // 📱 نفس سطر المواصفات بتاع نقطة البيع — النسخة القديمة هنا كانت
      //    `[storage, color, condition]` بلا رام ولا بطارية، وبتطبع `new`
      //    بدل «جديد». فالفاتورة المطبوعة من التقارير كانت أفقر من نفس
      //    الفاتورة مطبوعة من نقطة البيع.
      details: (typeof deviceSpecLine === 'function')
        ? deviceSpecLine(item)
        : [item.storage, item.ram, item.color, item.condition].filter(Boolean).join('·'),
      imei: item.imei1 || '',
      discount: 0
    }));

    // ↩️ المرتجع بياخد **وضع الاسترداد** في نفس القالب المشترك: شارة
    //    «إيصال استرداد»، مرجع الفاتورة الأصلية، سبب الإرجاع، وخانة توقيع
    //    الاستلام. جوه `buildReceiptHTML` بقصد عشان يورث A4/الحراري
    //    والترجمة — نفس المسار اللي نقطة البيع بتطبع بيه بالظبط.
    const remaining = (invoice.total || 0) - (invoice.paid || 0);
    const isRet = !!invoice.is_return;
    const soldAt = invoice.sold_at ? new Date(invoice.sold_at) : null;
    const receiptHTML = buildReceiptHTML({
      docType: isRet ? 'return' : 'sale',
      returnReason: isRet && invoice.return_reason ? `سبب المرتجع: ${invoice.return_reason}` : '',
      sourceInvoice: isRet ? (invoice.source_invoice_number || '') : '',
      soldDateStr: isRet && soldAt ? soldAt.toLocaleDateString('ar-EG-u-nu-latn') : '',
      invoiceNumber: invoice.invoice_number || '',
      invoiceNote: invoice.invoice_note || '',
      sellerName: (typeof window.elosCurrentSellerName === 'function') ? window.elosCurrentSellerName() : '',
      dateStr: invoiceDate.toLocaleDateString('ar-EG-u-nu-latn'),
      timeStr: invoiceDate.toLocaleTimeString('ar-EG-u-nu-latn', { hour: '2-digit', minute: '2-digit' }),
      customerName: invoice.client_name || '',
      customerPhone: invoice.client_phone || '',
      items: items,
      subtotal: invoice.subtotal || invoice.total || 0,
      totalDiscount: invoice.discount || 0,
      total: invoice.total || 0,
      paymentMethod: invoice.payment_method || 'cash',
      splitMethods: invoice.payment_methods || null,
      remaining: isRet ? 0 : (remaining > 0 ? remaining : 0),
      paidAmount: isRet ? (invoice.total || 0) : (invoice.paid || invoice.total || 0)
    });

    // ✅ مسار الطباعة الموحّد (حراري أو A4 حسب الإعدادات) — receipt-builder.js
    printReceiptHTML(receiptHTML, isRet ? '🖨️ تم إرسال إيصال الاسترداد للطابعة' : '🖨️ تم إرسال الفاتورة للطابعة');
  } else {
    showToast('دالة الطباعة غير متوفرة', 'error');
  }
}

// ═══════════════════════════════════════════════════════════════
// 📥 EXPORT FUNCTIONS
// ═══════════════════════════════════════════════════════════════
function exportAccessoriesReport() { exportToCSV(reportsData.accessories, 'accessories_report.csv'); }
function exportRepairPartsReport() { exportToCSV(reportsData.repairParts, 'repair_parts_report.csv'); }
function exportSalesReport() { exportToCSV([...reportsData.devices.filter(d => d.status === 'sold'), ...reportsData.sales], 'sales_report.csv'); }
function exportPurchasesReport() { exportToCSV(reportsData.purchases, 'purchases_report.csv'); }
function exportPartnersReport() { exportToCSV(reportsData.partners, 'partners_report.csv'); }
function exportInvoicesReport() {
  const invoices = reportsData.invoices || [];
  if (!invoices.length) {
    showToast('لا توجد فواتير للتصدير', 'warning');
    return;
  }

  const exportData = invoices.map(inv => ({
    'رقم الفاتورة': inv.invoice_number,
    'النوع': inv.type === 'sale' ? 'بيع' : 'مرتجع',
    'الصنف': ({ device: 'جهاز', accessory: 'إكسسوار', repair_part: 'قطع غيار', mixed: 'متعدد' })[inv.category] || 'إكسسوار',
    'التاريخ': formatDate(inv.date),
    'العميل': inv.client_name,
    'المنتج': inv.item_name,
    'الكمية': inv.items_count,
    'الإجمالي': inv.total,
    'المدفوع': inv.paid,
    'الحالة': inv.type === 'return' ? 'مرتجع' : (inv.total <= inv.paid ? 'مدفوع' : 'متبقي')
  }));

  exportToCSV(exportData, 'invoices_report.csv');
}
function exportWarehousesReport() { showToast('جاري تصدير تقرير المخازن...', 'info'); }
function exportCashflowReport() { exportToCSV(reportsData.cashflow, 'cashflow_report.csv'); }

function printInvoicesReport() {
  const invoices = reportsData.invoices || [];
  if (!invoices.length) {
    showToast('لا توجد فواتير للطباعة', 'warning');
    return;
  }

  const salesInvoices = invoices.filter(i => i.type === 'sale');
  const returnInvoices = invoices.filter(i => i.type === 'return');
  const totalSales = salesInvoices.reduce((sum, i) => sum + i.total, 0);
  const totalReturns = returnInvoices.reduce((sum, i) => sum + i.total, 0);

  const printWindow = window.open('', '_blank');
  printWindow.document.write(`
    <!DOCTYPE html>
    <html dir="rtl" lang="ar">
    <head>
      <meta charset="UTF-8">
      <title>تقرير الفواتير - ELOS System</title>
      <style>
        body { font-family: 'Cairo', Arial, sans-serif; padding: 20px; direction: rtl; }
        h1 { text-align: center; color: #3b82f6; margin-bottom: 10px; }
        .date { text-align: center; color: #666; margin-bottom: 20px; }
        .stats { display: flex; justify-content: space-around; margin-bottom: 20px; padding: 15px; background: #f5f5f5; border-radius: 8px; }
        .stat { text-align: center; }
        .stat-value { font-size: 24px; font-weight: bold; color: #3b82f6; }
        .stat-label { font-size: 12px; color: #666; }
        table { width: 100%; border-collapse: collapse; margin-top: 20px; }
        th, td { border: 1px solid #ddd; padding: 8px; text-align: right; font-size: 12px; }
        th { background: #3b82f6; color: white; }
        tr:nth-child(even) { background: #f9f9f9; }
        .badge { padding: 2px 8px; border-radius: 4px; font-size: 10px; }
        .badge-success { background: #10b981; color: white; }
        .badge-danger { background: #ef4444; color: white; }
        .footer { text-align: center; margin-top: 30px; color: #999; font-size: 10px; }
        @media print { body { padding: 10px; } }
      </style>
    </head>
    <body>
      <h1>🧾 تقرير الفواتير</h1>
      <div class="date">التاريخ: ${new Date().toLocaleDateString('ar-EG-u-nu-latn')} | ELOS System</div>

      <div class="stats">
        <div class="stat">
          <div class="stat-value">${invoices.length}</div>
          <div class="stat-label">إجمالي الفواتير</div>
        </div>
        <div class="stat">
          <div class="stat-value">${fmtMoney(totalSales, { abbrev: false })}</div>
          <div class="stat-label">إجمالي المبيعات (ج.م)</div>
        </div>
        <div class="stat">
          <div class="stat-value">${returnInvoices.length}</div>
          <div class="stat-label">المرتجعات</div>
        </div>
        <div class="stat">
          <div class="stat-value">${fmtMoney(totalReturns, { abbrev: false })}</div>
          <div class="stat-label">قيمة المرتجعات (ج.م)</div>
        </div>
      </div>

      <table class="wh-table">
        <thead>
          <tr>
            <th>#</th>
            <th>رقم الفاتورة</th>
            <th>النوع</th>
            <th>التاريخ</th>
            <th>العميل</th>
            <th>المنتج</th>
            <th>الإجمالي</th>
            <th>الحالة</th>
          </tr>
        </thead>
        <tbody>
          ${invoices.slice(0, 100).map((inv, i) => `
            <tr>
              <td>${i + 1}</td>
              <td>${inv.invoice_number}</td>
              <td><span class="badge ${inv.type === 'sale' ? 'badge-success' : 'badge-danger'}">${inv.type === 'sale' ? 'بيع' : 'مرتجع'}</span></td>
              <td>${formatDate(inv.date)}</td>
              <td>${inv.client_name}</td>
              <td>${inv.item_name}</td>
              <td>${fmtMoney(inv.total, { abbrev: false })}</td>
              <td>${inv.total <= inv.paid || inv.type === 'return' ? 'مكتمل' : 'متبقي'}</td>
            </tr>
          `).join('')}
        </tbody>
      </table>

      <div class="footer">
        تم إنشاء هذا التقرير بواسطة ELOS ERP System - ${new Date().toLocaleString('ar-EG-u-nu-latn')}
      </div>

      <script>setTimeout(() => window.print(), 500);<\/script>
    </body>
    </html>
  `);
  printWindow.document.close();
}

// ═══════════════════════════════════════════════════════════════
// 📥 Server-side CSV Export (V3 - more reliable, handles large data)
// ═══════════════════════════════════════════════════════════════
async function exportTableCSV(table, filename, from, to) {
  try {
    let url = `elos-db://export-csv?table=${table}`;
    if (from) url += `&from=${from}`;
    if (to) url += `&to=${to}`;

    const res = await fetch(url);
    if (!res.ok) {
      const errText = await res.text();
      showToast(errText || 'فشل التصدير', 'error');
      return;
    }

    const data = await res.json();
    if (!data.csv || data.count === 0) {
      showToast('لا توجد بيانات للتصدير', 'warning');
      return;
    }

    const blob = new Blob([data.csv], { type: 'text/csv;charset=utf-8' });
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    link.download = filename || `${table}_export.csv`;
    link.click();
    URL.revokeObjectURL(link.href);

    showToast(`تم تصدير ${data.count} سجل بنجاح`, 'success');
  } catch (e) {
    showToast('خطأ في التصدير: ' + e.message, 'error');
  }
}

function printReport(type) {
  window.print();
}

// ═══════════════════════════════════════════════════════════════
// ↩️ SALES RETURNS REPORT
// تقرير مرتجعات المبيعات
// ═══════════════════════════════════════════════════════════════
let salesReturnsData = { devices: [], accessories: [] };

async function loadSalesReturnsReport() {
  try {
    applyReportPeriodFilter('salesReturns');
    let { dateFrom, dateTo } = getReportFilterDates('salesReturns');
    if (!dateFrom || !dateTo) {
      const today = new Date();
      const first = new Date(today.getFullYear(), today.getMonth() - 1, 1);
      const last = new Date(today.getFullYear(), today.getMonth(), 0);
      // ✅ F6: تنسيق محلي بدل toISOString (UTC يزحلق اليوم في مصر)
      const getYMD = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
      dateFrom = getYMD(first);
      dateTo = getYMD(last);
    }
    const typeFilter = document.getElementById('salesReturnsType')?.value || '';

    // ═══════════════════════════════════════════════════════════════
    // 🔴 الفلترة من السيرفر بتاريخ **الإرجاع** — عطلين كانوا هنا:
    //
    //  ١. **سقف 500**: الراوت بيرجّع أحدث 500 بيعة بكل الحالات، والتقرير
    //     بيفلتر المرتجعات منها في المتصفح. محل عنده 973 بيعة و35 مرتجع
    //     كان التقرير يشوف **5** منهم بس — الباقي بره الشباك للأبد.
    //
    //  ٢. **`.split('T')[0]` على تاريخ SQLite**: القاعدة بتخزّن
    //     `'2026-08-30 20:32:41'` بمسافة مش بـ`T`، فالقص مابيشيلش الوقت.
    //     والمقارنة النصية `'2026-08-30 20:32:41' <= '2026-08-30'` بترجع
    //     **false** — يعني أي مرتجع في **آخر يوم من الفترة** بيختفي.
    //     مرتجع النهاردة عمره ما كان يظهر. (باقي الملف بيستخدم النمط
    //     الدفاعي `.split('T')[0].split(' ')[0]` — السطور دي بس فاتت.)
    //
    // العلاج: `returned_from`/`returned_to` بيفلتروا `returned_at` في SQL
    // بـ`date()` — بلا سقف وبلا مقارنة نصوص.
    // ═══════════════════════════════════════════════════════════════
    const dateQS = (dateFrom && dateTo)
      ? `&returned_from=${encodeURIComponent(dateFrom)}&returned_to=${encodeURIComponent(dateTo)}`
      : '';

    // Fetch returned device sales
    let deviceReturns = [];
    try {
      const deviceResponse = await fetch(`elos-db://sales?include_returned=true&status=returned${dateQS}`);
      if (deviceResponse.ok) {
        const deviceData = await deviceResponse.json();
        const allSales = Array.isArray(deviceData) ? deviceData : (deviceData.sales || []);
        deviceReturns = allSales.filter(s => s.status === 'returned');
      }
    } catch (e) {
      Logger.error('[SALES-RETURNS] Error loading device returns:', e);
    }

    // Fetch returned accessory sales
    let accessoryReturns = [];
    try {
      // 🔴 `include_returned=true` **إجباري**: الراوت بيستبعد المرتجعات من
      //    `type=sale` افتراضياً، فالطلب القديم (`type=sale` وبس) كان بيرجّع
      //    المبيعات السليمة بس والتقرير يفلتر منها `status === 'returned'` —
      //    شرط **مستحيل يتحقق**. يعني مرتجعات الإكسسوارات عمرها ما ظهرت.
      const accResponse = await fetch(
        `elos-db://accessory-movements?type=sale&include_returned=true&status=returned${dateQS}`);
      if (accResponse.ok) {
        const accData = await accResponse.json();
        const allMovements = Array.isArray(accData) ? accData : (accData.movements || []);
        accessoryReturns = allMovements.filter(m => m.status === 'returned');
      }
    } catch (e) {
      Logger.error('[SALES-RETURNS] Error loading accessory returns:', e);
    }

    // 🔴 **مرتجعات قطع الغيار كانت غايبة عن التقرير بالكامل.** المرتجع
    //    بيتسجّل صح في القاعدة (`status='returned'` + `refund_amount` +
    //    `returned_at`) — التقرير كان بيجيب مصدرين بس: أجهزة وإكسسوار.
    //    فالموظف بيعمل مرتجع لقطعة غيار ومايلاقيهوش في أي تقرير.
    let repairPartReturns = [];
    try {
      const rpResponse = await fetch(
        `elos-db://repair-parts-pos-sales?include_returned=true&limit=100000${dateQS}`);
      if (rpResponse.ok) {
        const rpData = await rpResponse.json();
        const allRp = Array.isArray(rpData) ? rpData : (rpData.sales || []);
        repairPartReturns = allRp.filter(r => r.status === 'returned' || Number(r.returned_quantity) > 0);
      }
    } catch (e) {
      Logger.error('[SALES-RETURNS] Error loading repair-part returns:', e);
    }

    // Store data
    salesReturnsData = { devices: deviceReturns, accessories: accessoryReturns, repairParts: repairPartReturns };

    // Apply type filter
    let filteredDevices = typeFilter === 'accessory' || typeFilter === 'repair_part' ? [] : deviceReturns;
    let filteredAccessories = typeFilter === 'device' || typeFilter === 'repair_part' ? [] : accessoryReturns;
    let filteredRepairParts = typeFilter === 'device' || typeFilter === 'accessory' ? [] : repairPartReturns;

    // Calculate stats
    const totalDeviceRefunds = filteredDevices.reduce((sum, d) => sum + (parseFloat(d.refund_amount) || 0), 0);
    const totalAccessoryRefunds = filteredAccessories.reduce((sum, a) => sum + (parseFloat(a.refund_amount) || 0), 0);
    const totalRepairPartRefunds = filteredRepairParts.reduce((sum, r) => sum + (parseFloat(r.refund_amount) || 0), 0);
    const totalRefunds = totalDeviceRefunds + totalAccessoryRefunds + totalRepairPartRefunds;
    const totalCount = filteredDevices.length + filteredAccessories.length + filteredRepairParts.length;

    // Render stats - update the stat values in HTML
    const salesReturnsTotalEl = document.getElementById('salesReturnsTotal');
    const salesReturnsCountEl = document.getElementById('salesReturnsCount');
    const salesReturnsDevicesEl = document.getElementById('salesReturnsDevices');
    const salesReturnsAccessoriesEl = document.getElementById('salesReturnsAccessories');

    if (salesReturnsTotalEl) salesReturnsTotalEl.textContent = fmtMoney(totalRefunds, { abbrev: false });
    if (salesReturnsCountEl) salesReturnsCountEl.textContent = totalCount;
    if (salesReturnsDevicesEl) salesReturnsDevicesEl.textContent = filteredDevices.length;
    if (salesReturnsAccessoriesEl) salesReturnsAccessoriesEl.textContent = filteredAccessories.length;

    // Calculate financial summary
    const originalDeviceSales = filteredDevices.reduce((sum, d) => sum + (parseFloat(d.sell_price) || 0), 0);
    const originalAccessorySales = filteredAccessories.reduce((sum, a) => {
      const qty = Math.abs(parseFloat(a.quantity) || 1);
      const price = parseFloat(a.unit_price) || 0;
      return sum + (qty * price);
    }, 0);
    const originalRepairPartSales = filteredRepairParts.reduce((sum, r) => sum + (parseFloat(r.total_price) || 0), 0);
    const originalTotal = originalDeviceSales + originalAccessorySales + originalRepairPartSales;
    const returnRate = originalTotal > 0 ? (totalRefunds / originalTotal * 100) : 0;

    // Financial summary
    const avgRefund = totalCount > 0 ? totalRefunds / totalCount : 0;
    const maxRefund = Math.max(
      ...filteredDevices.map(d => parseFloat(d.refund_amount) || 0),
      ...filteredAccessories.map(a => parseFloat(a.refund_amount) || 0),
      ...filteredRepairParts.map(r => parseFloat(r.refund_amount) || 0),
      0
    );

    const salesReturnsTotalRefundEl = document.getElementById('salesReturnsTotalRefund');
    const salesReturnsAvgRefundEl = document.getElementById('salesReturnsAvgRefund');
    const salesReturnsMaxRefundEl = document.getElementById('salesReturnsMaxRefund');

    if (salesReturnsTotalRefundEl) salesReturnsTotalRefundEl.textContent = fmtMoney(totalRefunds, { abbrev: false });
    if (salesReturnsAvgRefundEl) salesReturnsAvgRefundEl.textContent = fmtMoney(avgRefund, { abbrev: false });
    if (salesReturnsMaxRefundEl) salesReturnsMaxRefundEl.textContent = fmtMoney(maxRefund, { abbrev: false });

    // Calculate return reasons
    const reasonStats = {};
    filteredDevices.forEach(d => {
      const reason = d.return_reason || 'غير محدد';
      reasonStats[reason] = (reasonStats[reason] || 0) + 1;
    });
    filteredAccessories.forEach(a => {
      const reason = a.return_reason || 'غير محدد';
      reasonStats[reason] = (reasonStats[reason] || 0) + 1;
    });

    const topReasons = Object.entries(reasonStats)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 5);

    const salesReturnsReasonsEl = document.getElementById('salesReturnsReasons');
    if (salesReturnsReasonsEl) {
      salesReturnsReasonsEl.innerHTML = topReasons.length > 0
        ? topReasons.map(([reason, count]) => `
            <div class="summary-row">
              <span class="summary-label">${reason}</span>
              <span class="summary-value">${count} مرة</span>
            </div>
          `).join('')
        : '<div class="summary-row"><span class="summary-label">لا توجد بيانات</span></div>';
    }

    // Render charts
    filteredRepairParts.forEach(r => {
      const reason = r.return_reason || 'غير محدد';
      reasonStats[reason] = (reasonStats[reason] || 0) + 1;
    });

    renderSalesReturnsCharts(filteredDevices, filteredAccessories, dateFrom, dateTo);

    // Render tables
    renderSalesReturnsTable(filteredDevices, filteredAccessories, filteredRepairParts);
    renderSalesReturnsMonthlyTable(deviceReturns, accessoryReturns);

  } catch (error) {
    Logger.error('[SALES-RETURNS] Error loading report:', error);
    showToast('خطأ في تحميل تقرير المرتجعات', 'error');
  }
}

function renderSalesReturnsCharts(devices, accessories, dateFrom, dateTo) {
  // Daily Returns Chart
  const dailyCtx = document.getElementById('dailySalesReturnsChart')?.getContext('2d');
  if (dailyCtx) {
    if (charts.dailyReturns) charts.dailyReturns.destroy();

    // Group by date
    const dailyTotals = {};
    // 🔴 تاريخ SQLite بمسافة مش بـ`T` — القص بـ`split('T')` لوحده بيسيب
    //    الوقت، فكل مرتجع كان بيبقى عمود لوحده في الرسم بدل ما يتجمّع
    //    مع باقي مرتجعات اليوم. نفس النمط الدفاعي المستخدم في باقي الملف.
    const dayOf = (v) => String(v || '').split('T')[0].split(' ')[0];
    devices.forEach(d => {
      const date = dayOf(d.returned_at || d.created_at);
      if (date) dailyTotals[date] = (dailyTotals[date] || 0) + (parseFloat(d.refund_amount) || 0);
    });
    accessories.forEach(a => {
      const date = dayOf(a.returned_at || a.created_at);
      if (date) dailyTotals[date] = (dailyTotals[date] || 0) + (parseFloat(a.refund_amount) || 0);
    });

    const sortedDates = Object.keys(dailyTotals).sort().slice(-14);
    const labels = sortedDates.map(d => {
      const date = new Date(d);
      return date.toLocaleDateString('ar-EG-u-nu-latn', { month: 'short', day: 'numeric' });
    });
    const data = sortedDates.map(d => dailyTotals[d]);

    charts.dailyReturns = new Chart(dailyCtx, {
      type: 'bar',
      data: {
        labels: labels.length > 0 ? labels : ['لا توجد بيانات'],
        datasets: [{
          label: 'المرتجعات',
          data: data.length > 0 ? data : [0],
          backgroundColor: 'rgba(239, 68, 68, 0.7)',
          borderColor: '#ef4444',
          borderWidth: 1
        }]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: {
          legend: { display: false }
        },
        scales: {
          x: {
            grid: { color: 'rgba(255,255,255,0.05)' },
            ticks: { color: '#9ca3af' }
          },
          y: {
            grid: { color: 'rgba(255,255,255,0.05)' },
            ticks: { color: '#9ca3af' }
          }
        }
      }
    });
  }

  // Returns by Reason Chart
  const reasonCtx = document.getElementById('salesReturnsByReasonChart')?.getContext('2d');
  if (reasonCtx) {
    if (charts.returnsByReason) charts.returnsByReason.destroy();

    const reasonStats = {};
    devices.forEach(d => {
      const reason = d.return_reason || 'غير محدد';
      reasonStats[reason] = (reasonStats[reason] || 0) + (parseFloat(d.refund_amount) || 0);
    });
    accessories.forEach(a => {
      const reason = a.return_reason || 'غير محدد';
      reasonStats[reason] = (reasonStats[reason] || 0) + (parseFloat(a.refund_amount) || 0);
    });

    const labels = Object.keys(reasonStats);
    const data = Object.values(reasonStats);
    const colors = ['#ef4444', '#f97316', '#f59e0b', '#eab308', '#84cc16', '#22c55e', '#14b8a6', '#06b6d4'];

    charts.returnsByReason = new Chart(reasonCtx, {
      type: 'doughnut',
      data: {
        labels: labels.length > 0 ? labels : ['لا توجد بيانات'],
        datasets: [{
          data: data.length > 0 ? data : [1],
          backgroundColor: colors.slice(0, labels.length || 1),
          borderWidth: 0
        }]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: {
          legend: {
            position: 'bottom',
            labels: { color: '#9ca3af', font: { size: 11 } }
          }
        }
      }
    });
  }
}

function renderSalesReturnsTable(devices, accessories, repairParts) {
  const tbody = document.getElementById('salesReturnsTableBody');
  if (!tbody) return;

  // Combine and sort all returns
  const allReturns = [
    ...devices.map(d => ({
      type: 'device',
      date: d.returned_at || d.created_at,
      invoiceNum: d.invoice_number || d.id || '-',
      name: `${d.type || ''} ${d.model || ''} ${d.storage || ''}`.trim() || 'جهاز',
      client: d.client_name || d.customer_name || '-',
      reason: d.return_reason || '-',
      amount: parseFloat(d.refund_amount) || 0,
      status: 'مكتمل'
    })),
    ...accessories.map(a => ({
      type: 'accessory',
      date: a.returned_at || a.created_at,
      invoiceNum: a.invoice_number || a.id || '-',
      name: a.accessory_name || 'إكسسوار',
      client: a.client_name || '-',
      reason: a.return_reason || '-',
      amount: parseFloat(a.refund_amount) || 0,
      status: 'مكتمل'
    })),
    // 🔧 قطع الغيار — المصدر التالت اللي كان غايب
    ...(repairParts || []).map(r => {
      const qty = Math.abs(parseFloat(r.quantity) || 1);
      const back = parseFloat(r.returned_quantity) || 0;
      return {
        type: 'repair_part',
        date: r.returned_at || r.created_at,
        invoiceNum: r.invoice_number || r.id || '-',
        name: (r.part_name || 'قطعة غيار') + (back > 0 && back < qty ? ` (${back} من ${qty})` : ''),
        client: r.client_name || '-',
        reason: r.return_reason || '-',
        amount: parseFloat(r.refund_amount) || 0,
        status: back > 0 && back < qty ? 'جزئي' : 'مكتمل'
      };
    })
  ].sort((a, b) => new Date(b.date) - new Date(a.date));

  // Update table count
  const tableCountEl = document.getElementById('salesReturnsTableCount');
  if (tableCountEl) tableCountEl.textContent = allReturns.length + ' عملية';

  if (allReturns.length === 0) {
    tbody.innerHTML = '<tr><td colspan="9" class="empty-state">لا توجد مرتجعات في هذه الفترة</td></tr>';
    return;
  }

  tbody.innerHTML = allReturns.map((r, i) => {
    const date = new Date(r.date);
    const dateStr = date.toLocaleDateString('ar-EG-u-nu-latn', { year: 'numeric', month: 'short', day: 'numeric' });
    // 🔴 كان ثنائي: أي حاجة مش جهاز بتتكتب «إكسسوار». لما اتضافت
    //    قطع الغيار للتقرير بقت بتظهر باسم غلط — الموظف بيشوف «إكسسوار»
    //    على قطعة غيار. الخريطة دي بتغطي التلاتة، والافتراضي بقى النوع
    //    نفسه مش تخمين.
    const TYPE_META = {
      device:      { icon: '📱', name: 'جهاز',      cls: 'badge-info' },
      accessory:   { icon: '🎧', name: 'إكسسوار',   cls: 'badge-warning' },
      repair_part: { icon: '🔧', name: 'قطعة غيار', cls: 'badge-primary' },
    };
    const meta = TYPE_META[r.type] || { icon: '📦', name: r.type || '—', cls: 'badge-secondary' };
    const typeIcon = meta.icon;
    const typeName = meta.name;

    return `
      <tr>
        <td>${i + 1}</td>
        <td>${dateStr}</td>
        <td>${r.invoiceNum}</td>
        <td>${r.client}</td>
        <td><span class="badge ${meta.cls}">${typeIcon} ${typeName}</span></td>
        <td>${r.name}</td>
        <td>${r.reason}</td>
        <td style="color: var(--danger); font-weight: 700;">${fmtMoney(r.amount, { abbrev: false })}</td>
        <td><span class="badge badge-success">${r.status}</span></td>
      </tr>
    `;
  }).join('');
}

function renderSalesReturnsMonthlyTable(devices, accessories) {
  const tbody = document.getElementById('salesReturnsMonthlyBody');
  if (!tbody) return;

  // Group by month
  const monthlyData = {};

  devices.forEach(d => {
    const date = new Date(d.returned_at || d.created_at);
    const monthKey = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;

    if (!monthlyData[monthKey]) {
      monthlyData[monthKey] = { count: 0, devices: 0, accessories: 0, totalAmount: 0 };
    }
    monthlyData[monthKey].count++;
    monthlyData[monthKey].devices++;
    monthlyData[monthKey].totalAmount += parseFloat(d.refund_amount) || 0;
  });

  accessories.forEach(a => {
    const date = new Date(a.returned_at || a.created_at);
    const monthKey = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;

    if (!monthlyData[monthKey]) {
      monthlyData[monthKey] = { count: 0, devices: 0, accessories: 0, totalAmount: 0 };
    }
    monthlyData[monthKey].count++;
    monthlyData[monthKey].accessories++;
    monthlyData[monthKey].totalAmount += parseFloat(a.refund_amount) || 0;
  });

  const sortedMonths = Object.keys(monthlyData).sort().reverse().slice(0, 12);

  if (sortedMonths.length === 0) {
    tbody.innerHTML = '<tr><td colspan="6" class="empty-state">لا توجد بيانات</td></tr>';
    return;
  }

  tbody.innerHTML = sortedMonths.map(month => {
    const data = monthlyData[month];
    const [year, m] = month.split('-');
    const monthName = new Date(year, parseInt(m) - 1, 1).toLocaleDateString('ar-EG-u-nu-latn', { year: 'numeric', month: 'long' });
    // Calculate return rate (placeholder - would need total sales data)
    const returnRate = '-';

    return `
      <tr>
        <td>${monthName}</td>
        <td>${data.count}</td>
        <td>${data.devices}</td>
        <td>${data.accessories}</td>
        <td style="color: var(--danger); font-weight: 700;">${fmtMoney(data.totalAmount, { abbrev: false })}</td>
        <td>${returnRate}</td>
      </tr>
    `;
  }).join('');
}

function clearSalesReturnsFilters() {
  const periodEl = document.getElementById('salesReturnsPeriodFilter');
  const typeFilter = document.getElementById('salesReturnsType');
  if (periodEl) { periodEl.value = 'last_month'; applyReportPeriodFilter('salesReturns'); }
  if (typeFilter) typeFilter.value = '';

  loadSalesReturnsReport();
}

function exportSalesReturnsReport() {
  const { devices, accessories } = salesReturnsData;

  const data = [
    ...devices.map(d => ({
      'التاريخ': d.returned_at || d.created_at,
      'النوع': 'جهاز',
      'الاسم': `${d.type || ''} ${d.model || ''} ${d.storage || ''}`.trim(),
      'IMEI': d.imei1 || d.imei2 || '',
      'العميل': d.client_name || d.customer_name || '',
      'سبب الإرجاع': d.return_reason || '',
      'المبلغ المسترد': parseFloat(d.refund_amount) || 0
    })),
    ...accessories.map(a => ({
      'التاريخ': a.returned_at || a.created_at,
      'النوع': 'إكسسوار',
      'الاسم': a.accessory_name || '',
      'IMEI': '',
      'العميل': a.client_name || '',
      'سبب الإرجاع': a.return_reason || '',
      'المبلغ المسترد': parseFloat(a.refund_amount) || 0
    }))
  ];

  exportToCSV(data, 'sales_returns_report.csv');
  showToast('تم تصدير التقرير بنجاح', 'success');
}

// ═══════════════════════════════════════════════════════════════

