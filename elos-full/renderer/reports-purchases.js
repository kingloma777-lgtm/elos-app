// 🛒 PURCHASES REPORT
// ═══════════════════════════════════════════════════════════════
async function loadPurchasesReport() {
  applyReportPeriodFilter('purchases');
  const { dateFrom, dateTo } = getReportFilterDates('purchases');
  await loadPurchasesData(dateFrom, dateTo);
  const devicePurchases = reportsData.purchases || [];

  // جلب فواتير توريد الإكسسوارات
  let purchaseInvoices = [];
  try {
    const res = await fetch('elos-db://purchase-invoices');
    if (res.ok) {
      purchaseInvoices = await res.json();
    }
  } catch (e) {
    Logger.error('[PURCHASES] Error loading purchase invoices:', e);
  }

  // ✅ جلب التوريدات السريعة للإكسسوارات (من accessory_movements)
  let accessoryQuickPurchases = [];
  try {
    // الفترة على السيرفر — كانت بتتجاب كلها بلا تاريخ فبتتجمّع بلا فلتر (مراجعة Codex الجولة 2 #5)
    const qs = [dateFrom ? `from=${encodeURIComponent(dateFrom)}` : '', dateTo ? `to=${encodeURIComponent(dateTo)}` : ''].filter(Boolean).join('&');
    const res = await fetch('elos-db://accessory-purchases' + (qs ? `?${qs}` : ''));
    if (res.ok) {
      accessoryQuickPurchases = await res.json();
      Logger.log('[PURCHASES] Loaded accessory quick purchases:', accessoryQuickPurchases.length);
    }
  } catch (e) {
    Logger.error('[PURCHASES] Error loading accessory quick purchases:', e);
  }

  // حساب إجمالي مشتريات الأجهزة
  const totalDevicePurchases = devicePurchases.reduce((s, p) => s + (parseFloat(p.total_cost) || 0), 0);

  // ═══════════════════════════════════════════════════════════════
  // ⚠️ كل جنيه مرة واحدة. فاتورة التوريد بتكتب حركة شراء لكل صنف (إكسسوار
  //    'purchase' / قطعة 'in' بـreference_type='invoice') **وقيد purchase** في
  //    دفتر المورد — فجمع الفاتورة + حركاتها + قيد المورد كان بيطلّع فاتورة
  //    الـ900 بـ2,700 في «إجمالي المشتريات». **مقيس** على قاعدة اختبار.
  //    المصدر الواحد لقيمة البضاعة = حركات الشراء (فيها الفاتورة والسريع)،
  //    وقيد المورد بيتحسب بس لو مالوش مرجع (شراء مسجّل على المورد بلا أصناف).
  // ═══════════════════════════════════════════════════════════════
  // 🧾 مصدر الفاتورة الواحد = إجمالي الفاتورة نفسها (أصناف + رسوم موزعة أو لا) — مش
  //    حركاتها: الرسوم غير الموزعة مش في الحركات، وحركة الفاتورة الملغاة بتفضل
  //    موجودة (الإلغاء بيكتب حركة عكسية سالبة الراوت مش بيرجّعها). الفترة للفاتورة
  //    بتاريخها، وللتوريد السريع بتاريخ الحركة (مراجعة Codex #8 + الجولة 2 #5)
  const isInvoiceMovement = (p) => String(p.reference_type || '') === 'invoice';
  const inPeriod = (v) => { const d = String(v || '').slice(0, 10); return !!d && (!dateFrom || d >= dateFrom) && (!dateTo || d <= dateTo); };
  const activeInvoices = purchaseInvoices.filter(inv => String(inv.status || '') !== 'cancelled' && inPeriod(inv.invoice_date || inv.created_at));
  const totalInvoicePurchases = activeInvoices.reduce((s, inv) => s + (parseFloat(inv.total_amount) || 0), 0);
  const movementValue = (p) => {
    const qty = parseFloat(p.quantity) || 0;
    const cost = parseFloat(p.unit_cost) || parseFloat(p.total_price) || 0;
    return qty > 0 && cost > 0 ? qty * cost : (parseFloat(p.total_cost) || parseFloat(p.total_price) || 0);
  };
  // 🔧 تصنيف الفاتورة حسب أصنافها (مراجعة Codex الجولة 3 #2): نصيب الإكسسوارات ونصيب
  //    قطع الصيانة من حركاتها، والرسوم (فرق الإجمالي) بتتبع النوع الأكبر — الإجمالي
  //    العام من الفاتورة نفسها زي ما هو. فاتورة بلا حركات في الفترة بتتحسب إكسسوارات.
  const invoiceShares = new Map();
  const addShare = (p, kind) => { const k = String(p.reference_id || ''); if (!k) return; const e = invoiceShares.get(k) || { acc: 0, parts: 0 }; e[kind] += movementValue(p); invoiceShares.set(k, e); };
  accessoryQuickPurchases.filter(isInvoiceMovement).forEach(p => addShare(p, 'acc'));
  (reportsData.repairPartsPurchases || []).filter(isInvoiceMovement).forEach(p => addShare(p, 'parts'));
  let invoiceAccessoryTotal = 0, invoicePartsTotal = 0;
  activeInvoices.forEach(inv => {
    const total = parseFloat(inv.total_amount) || 0;
    // الأصل: أصناف الفاتورة نفسها من الراوت (مش بتتأثر بفترة الحركات) — الحركات fallback لراوت قديم
    const fromItems = { acc: parseFloat(inv.accessory_items_total) || 0, parts: parseFloat(inv.parts_items_total) || 0 };
    const sh = (fromItems.acc > 0 || fromItems.parts > 0) ? fromItems : (invoiceShares.get(String(inv.id)) || { acc: 0, parts: 0 });
    if (sh.parts > sh.acc) { invoicePartsTotal += Math.max(0, total - sh.acc); invoiceAccessoryTotal += sh.acc; }
    else { invoiceAccessoryTotal += Math.max(0, total - sh.parts); invoicePartsTotal += sh.parts; }
  });
  // التوريد السريع = حركات الشراء اللي **مش** من فاتورة (الفاتورة محسوبة بإجماليها فوق)
  const totalQuickAccessoryPurchases = accessoryQuickPurchases.filter(p => !isInvoiceMovement(p)).reduce((s, p) => s + movementValue(p), 0);
  const totalAccessoryPurchases = invoiceAccessoryTotal + totalQuickAccessoryPurchases;

  // ✅ حساب المدفوعات والمرتجعات من معاملات الموردين
  const supplierTransactions = reportsData.supplierTransactions || [];
  const totalPayments = supplierTransactions
    .filter(t => t.type === 'payment')
    .reduce((s, t) => s + Math.abs(parseFloat(t.amount) || 0), 0);
  const totalReturns = supplierTransactions
    .filter(t => t.type === 'return')
    .reduce((s, t) => s + Math.abs(parseFloat(t.amount) || 0), 0);
  // مشتريات مسجّلة على المورد مباشرة بلا أصناف (بلا مرجع) — اللي بمرجع متحسبة فوق
  const totalPurchasesFromTx = supplierTransactions
    .filter(t => t.type === 'purchase' && !t.reference_type)
    .reduce((s, t) => s + Math.abs(parseFloat(t.amount) || 0), 0);

  // ✅ حساب مشتريات قطع الصيانة
  const repairPartsPurchases = reportsData.repairPartsPurchases || [];
  // حركات قطع الغيار اللي من فاتورة توريد محسوبة في إجمالي الفاتورة فوق
  const totalRepairPartsPurchases = invoicePartsTotal + repairPartsPurchases.filter(p => !isInvoiceMovement(p)).reduce((s, p) => {
    const qty = parseFloat(p.qty) || parseFloat(p.quantity) || 0;
    const cost = parseFloat(p.unit_cost) || parseFloat(p.cost) || 0;
    return s + (qty * cost);
  }, 0);

  const totalPurchases = totalDevicePurchases + totalAccessoryPurchases + totalPurchasesFromTx + totalRepairPartsPurchases;
  const totalAccessoryPurchasesOpsCount = activeInvoices.length + accessoryQuickPurchases.filter(p => !isInvoiceMovement(p)).length;

  document.getElementById('purchasesStats').innerHTML = `
    <div class="kpi-chip cyan">
      <div class="stat-header"><span class="stat-icon">🛒</span></div>
      <div class="stat-label">إجمالي المشتريات</div>
      <div class="stat-value">${fmtMoney(totalPurchases, { abbrev: false })}</div>
      <div class="stat-desc">${devicePurchases.length + totalAccessoryPurchasesOpsCount + repairPartsPurchases.length + (totalPurchasesFromTx > 0 ? 1 : 0)} عملية</div>
    </div>
    <div class="kpi-chip blue">
      <div class="stat-header"><span class="stat-icon">📱</span></div>
      <div class="stat-label">مشتريات الأجهزة</div>
      <div class="stat-value">${fmtMoney(totalDevicePurchases, { abbrev: false })}</div>
      <div class="stat-desc">${devicePurchases.length} جهاز</div>
    </div>
    <div class="kpi-chip purple">
      <div class="stat-header"><span class="stat-icon">🧾</span></div>
      <div class="stat-label">توريدات الإكسسوارات</div>
      <div class="stat-value">${fmtMoney(totalAccessoryPurchases, { abbrev: false })}</div>
      <div class="stat-desc">${totalAccessoryPurchasesOpsCount} عملية</div>
    </div>
    ${totalPayments > 0 ? `
    <div class="kpi-chip green">
      <div class="stat-header"><span class="stat-icon">💳</span></div>
      <div class="stat-label">المدفوعات للموردين</div>
      <div class="stat-value">${fmtMoney(totalPayments, { abbrev: false })}</div>
      <div class="stat-desc">${supplierTransactions.filter(t => t.type === 'payment').length} عملية</div>
    </div>
    ` : ''}
    ${totalReturns > 0 ? `
    <div class="kpi-chip orange">
      <div class="stat-header"><span class="stat-icon">↩️</span></div>
      <div class="stat-label">مرتجعات التوريد</div>
      <div class="stat-value">${fmtMoney(totalReturns, { abbrev: false })}</div>
      <div class="stat-desc">${supplierTransactions.filter(t => t.type === 'return').length} عملية</div>
    </div>
    ` : ''}
    ${totalRepairPartsPurchases > 0 ? `
    <div class="kpi-chip red">
      <div class="stat-header"><span class="stat-icon">🔧</span></div>
      <div class="stat-label">مشتريات قطع الصيانة</div>
      <div class="stat-value">${fmtMoney(totalRepairPartsPurchases, { abbrev: false })}</div>
      <div class="stat-desc">${repairPartsPurchases.length} عملية</div>
    </div>
    ` : ''}
  `;

  // 📈 الرسمتين من نفس الأرقام اللي فوق (نفس المصادر وبدون عد مزدوج) → مجموعهم = «إجمالي المشتريات»
  const chartEntries = [];
  devicePurchases.forEach(p => chartEntries.push({ date: p.created_at, supplier: p.supplier_name || p.party_name, amount: parseFloat(p.total_cost) || 0 }));
  activeInvoices.forEach(inv => chartEntries.push({ date: inv.invoice_date || inv.created_at, supplier: inv.supplier_name, amount: parseFloat(inv.total_amount) || 0 }));
  accessoryQuickPurchases.filter(p => !isInvoiceMovement(p)).forEach(p => chartEntries.push({ date: p.created_at, supplier: p.supplier_name, amount: movementValue(p) }));
  repairPartsPurchases.filter(p => !isInvoiceMovement(p)).forEach(p => chartEntries.push({
    date: p.created_at || p.date,
    supplier: p.supplier_name || p.supplier,
    amount: (parseFloat(p.qty) || parseFloat(p.quantity) || 0) * (parseFloat(p.unit_cost) || parseFloat(p.cost) || 0)
  }));
  supplierTransactions.filter(t => t.type === 'purchase' && !t.reference_type)
    .forEach(t => chartEntries.push({ date: t.created_at, supplier: t.supplier_name, amount: Math.abs(parseFloat(t.amount) || 0) }));
  renderPurchasesCharts(chartEntries, dateFrom, dateTo);

  // ✅ عرض توريدات الإكسسوارات (فواتير + توريد سريع)
  const totalAccessoryPurchasesCount = purchaseInvoices.length + accessoryQuickPurchases.filter(p => !isInvoiceMovement(p)).length;
  document.getElementById('purchaseInvoicesCount').textContent = `${totalAccessoryPurchasesCount} عملية`;

  // دمج الفواتير والتوريدات السريعة في قائمة واحدة
  const allAccessoryPurchases = [
    // الفواتير
    ...purchaseInvoices.map(inv => ({
      type: 'invoice',
      id: inv.id,
      invoice_number: inv.invoice_number || `PUR-${String(inv.id).padStart(6, '0')}`,
      date: inv.invoice_date || inv.created_at,
      supplier_name: inv.supplier_name || '-',
      items_count: inv.items_count || '-',
      total_amount: parseFloat(inv.total_amount) || 0,
      paid_amount: parseFloat(inv.paid_amount) || 0,
      status: inv.status
    })),
    // التوريدات السريعة — حركات الفواتير برّه (الفاتورة نفسها فوق)
    ...accessoryQuickPurchases.filter(p => !isInvoiceMovement(p)).map(p => {
      const qty = parseFloat(p.quantity) || 0;
      const cost = parseFloat(p.unit_cost) || 0;
      const total = qty * cost || parseFloat(p.total_price) || parseFloat(p.total_cost) || 0;
      return {
        type: 'quick',
        id: p.id,
        invoice_number: `توريد سريع #${p.id}`,
        date: p.created_at,
        supplier_name: p.supplier_name || '-',
        items_count: 1,
        accessory_name: p.accessory_name || '-',
        quantity: qty,
        total_amount: total,
        paid_amount: total, // التوريد السريع يُعتبر مدفوع
        status: 'paid'
      };
    })
  ].sort((a, b) => new Date(b.date) - new Date(a.date));

  document.getElementById('purchaseInvoicesBody').innerHTML = allAccessoryPurchases.length ?
    allAccessoryPurchases.slice(0, 50).map((item, i) => {
      const remaining = item.total_amount - item.paid_amount;
      let statusBadge;
      if (item.status === 'cancelled') {
        statusBadge = '<span class="badge badge-danger">ملغية</span>';
      } else if (item.type === 'quick') {
        statusBadge = '<span class="badge badge-info">توريد سريع</span>';
      } else if (remaining <= 0) {
        statusBadge = '<span class="badge badge-success">مدفوعة</span>';
      } else {
        statusBadge = '<span class="badge badge-warning">جزئي</span>';
      }

      return `
        <tr>
          <td>${i + 1}</td>
          <td><strong>${item.invoice_number}</strong></td>
          <td>${formatDate(item.date)}</td>
          <td>${item.supplier_name}</td>
          <td>${item.type === 'quick' ? `${item.accessory_name} (${item.quantity})` : item.items_count}</td>
          <td><strong>${fmtMoney(item.total_amount, { abbrev: false })}</strong></td>
          <td style="color: var(--success);">${fmtMoney(item.paid_amount, { abbrev: false })}</td>
          <td style="color: ${remaining > 0 ? 'var(--danger)' : 'var(--success)'};">${fmtMoney(remaining, { abbrev: false })}</td>
          <td>${statusBadge}</td>
          <td class="wh-col-actions">
            ${item.type === 'invoice' ? `
              <span class="wh-row-actions">
                <button class="wh-row-btn" onclick="showPurchaseInvoiceDetails(${item.id})" title="عرض التفاصيل" aria-label="عرض التفاصيل"><i data-lucide="eye"></i></button>
              </span>
            ` : '-'}
          </td>
        </tr>
      `;
    }).join('') : '<tr><td colspan="10" class="empty-state">لا توجد فواتير توريد</td></tr>';

  // عرض مشتريات الأجهزة
  document.getElementById('devicePurchasesCount').textContent = `${devicePurchases.length} جهاز`;
  document.getElementById('devicePurchasesBody').innerHTML = devicePurchases.length ?
    devicePurchases.slice(0, 50).map((p, i) => {
      const deviceName = `${p.device_type || ''} ${p.device_model || ''} ${p.device_storage || ''}`.trim() || 'جهاز';
      return `
        <tr>
          <td>${i + 1}</td>
          <td>${formatDate(p.created_at)}</td>
          <td>${p.supplier_name || p.party_name || '-'}</td>
          <td><strong>${deviceName}</strong></td>
          <td><code style="font-size: 11px; direction: ltr; display: inline-block;">${escapeHtml(p.imei1 || p.imei || p.imei2 || '-')}</code></td>
          <td><strong>${fmtMoney(p.total_cost, { abbrev: false })}</strong></td>
          <td>${p.payment_method || 'نقدي'}</td>
        </tr>
      `;
    }).join('') : '<tr><td colspan="7" class="empty-state">لا توجد مشتريات أجهزة</td></tr>';

  // ✅ عرض مشتريات قطع الصيانة
  const repairPartsPurchasesEl = document.getElementById('repairPartsPurchasesCount');
  const repairPartsPurchasesBody = document.getElementById('repairPartsPurchasesBody');
  if (repairPartsPurchasesEl && repairPartsPurchasesBody) {
    repairPartsPurchasesEl.textContent = `${repairPartsPurchases.length} عملية`;
    repairPartsPurchasesBody.innerHTML = repairPartsPurchases.length ?
      repairPartsPurchases.slice(0, 50).map((p, i) => {
        const qty = parseFloat(p.qty) || parseFloat(p.quantity) || 0;
        const cost = parseFloat(p.unit_cost) || parseFloat(p.cost) || 0;
        const total = qty * cost;
        return `
          <tr>
            <td>${i + 1}</td>
            <td>${formatDate(p.created_at || p.date)}</td>
            <td>${escapeHtml(p.part_name || p.name || '-')}</td>
            <td><span class="badge badge-purple">${p.category || 'قطع صيانة'}</span></td>
            <td><strong>${qty}</strong></td>
            <td><strong>${fmtMoney(cost, { abbrev: false })}</strong></td>
            <td><strong>${fmtMoney(total, { abbrev: false })}</strong></td>
            <td>${p.supplier_name || p.supplier || '-'}</td>
          </tr>
        `;
      }).join('') : '<tr><td colspan="8" class="empty-state">لا توجد مشتريات قطع صيانة</td></tr>';
  }
}

// 📈 رسمتين المشتريات: على الزمن (يومي لحد 60 يوم، شهري بعد كده) وحسب المورد (أعلى 8 + أخرى)
// entries: [{ date, supplier, amount }]
function renderPurchasesCharts(entries, dateFrom, dateTo) {
  const toYMD = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const dayOf = (v) => String(v || '').slice(0, 10);
  const valid = entries.filter(e => e.amount > 0 && dayOf(e.date));
  const css = (name, fb) => getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fb;
  const textColor = css('--chart-text', '#6c757d');

  // لما مفيش بيانات: رسالة جوه الكارت بدل كانفاس فاضي
  const setEmpty = (canvasId, empty) => {
    const canvas = document.getElementById(canvasId);
    if (!canvas) return null;
    const box = canvas.parentElement;
    let msg = box.querySelector('.chart-empty-msg');
    if (empty && !msg) {
      msg = document.createElement('div');
      msg.className = 'chart-empty-msg empty-state';
      msg.textContent = 'لا توجد مشتريات في الفترة';
      box.appendChild(msg);
    }
    if (msg) msg.style.display = empty ? '' : 'none';
    canvas.style.display = empty ? 'none' : '';
    return empty ? null : canvas;
  };

  // ── 1) المشتريات على الزمن ──
  // destroy الأول: بيرجّع الكانفاس لشكله فيمسح إخفاءه
  if (charts.monthlyPurchases) { charts.monthlyPurchases.destroy(); charts.monthlyPurchases = null; }
  const timeCanvas = setEmpty('monthlyPurchasesChart', valid.length === 0);
  const timeTitle = document.querySelector('#monthlyPurchasesChart')?.closest('.chart-card')?.querySelector('.chart-title');
  if (timeCanvas) {
    const days = valid.map(e => dayOf(e.date)).sort();
    const from = dateFrom || days[0];
    const to = dateTo || days[days.length - 1];
    const spanDays = Math.round((new Date(to + 'T00:00:00') - new Date(from + 'T00:00:00')) / 86400000) + 1;
    const daily = spanDays <= 60;
    const buckets = new Map();
    if (daily) {
      for (let d = new Date(from + 'T00:00:00'); toYMD(d) <= to; d.setDate(d.getDate() + 1)) buckets.set(toYMD(d), 0);
    }
    valid.forEach(e => {
      const k = daily ? dayOf(e.date) : dayOf(e.date).slice(0, 7);
      buckets.set(k, (buckets.get(k) || 0) + e.amount);
    });
    const keys = [...buckets.keys()].sort();
    const labels = keys.map(k => daily ? formatShortDate(k)
      : new Date(k + '-01T00:00:00').toLocaleDateString('ar-EG-u-nu-latn', { year: 'numeric', month: 'short' }));
    if (timeTitle) timeTitle.textContent = daily ? '📈 المشتريات اليومية' : '📈 المشتريات الشهرية';
    charts.monthlyPurchases = new Chart(timeCanvas, {
      type: 'bar',
      data: { labels, datasets: [{ label: 'المشتريات', data: keys.map(k => buckets.get(k)), backgroundColor: css('--ds-brand', '#00BCD4'), borderRadius: 4 }] },
      options: { ...getBarChartOptions(), plugins: { legend: { display: false } } }
    });
  } else if (timeTitle) {
    timeTitle.textContent = '📈 المشتريات الشهرية';
  }

  // ── 2) المشتريات حسب المورد ──
  if (charts.purchasesBySupplier) { charts.purchasesBySupplier.destroy(); charts.purchasesBySupplier = null; }
  const supCanvas = setEmpty('purchasesBySupplierChart', valid.length === 0);
  if (supCanvas) {
    const NONE = 'بدون مورد/من عملاء';
    const bySup = new Map();
    valid.forEach(e => {
      const name = String(e.supplier || '').trim() || NONE;
      bySup.set(name, (bySup.get(name) || 0) + e.amount);
    });
    const sorted = [...bySup.entries()].sort((a, b) => b[1] - a[1]);
    // أعلى 8 بالقيمة، والباقي يتجمع في «أخرى» (و«بدون مورد» بتتعامل كمورد عادي في الترتيب)
    let top = sorted.slice(0, 8);
    const rest = sorted.slice(8);
    if (rest.length) top = [...top, ['أخرى', rest.reduce((s, [, v]) => s + v, 0)]];
    const palette = ['#3b82f6', '#a855f7', '#f59e0b', '#22c55e', '#06b6d4', '#ec4899', '#6366f1', '#14b8a6', '#8b93a6'];
    charts.purchasesBySupplier = new Chart(supCanvas, {
      type: 'doughnut',
      data: { labels: top.map(t => t[0]), datasets: [{ data: top.map(t => t[1]), backgroundColor: top.map((_, i) => palette[i % palette.length]), borderWidth: 0 }] },
      options: { responsive: true, maintainAspectRatio: false, plugins: { legend: { position: 'bottom', labels: { color: textColor } } } }
    });
  }
}

// عرض تفاصيل فاتورة التوريد
async function showPurchaseInvoiceDetails(invoiceId) {
  try {
    const res = await fetch(`elos-db://purchase-invoices/${invoiceId}`);
    if (!res.ok) {
      showToast('فشل تحميل تفاصيل الفاتورة', 'error');
      return;
    }

    const data = await res.json();
    const { invoice, items } = data;

    // عرض معلومات الفاتورة
    document.getElementById('purchaseInvoiceModalTitle').textContent =
      `تفاصيل الفاتورة: ${invoice.invoice_number || `PUR-${String(invoice.id).padStart(6, '0')}`}`;

    const remaining = (parseFloat(invoice.total_amount) || 0) - (parseFloat(invoice.paid_amount) || 0);
    document.getElementById('purchaseInvoiceInfo').innerHTML = `
      <div style="display: grid; grid-template-columns: repeat(3, 1fr); gap: 15px;">
        <div>
          <div style="color: var(--text-secondary); font-size: 12px;">المورد</div>
          <div style="font-weight: 600;">${invoice.supplier_name || '-'}</div>
        </div>
        <div>
          <div style="color: var(--text-secondary); font-size: 12px;">التاريخ</div>
          <div style="font-weight: 600;">${formatDate(invoice.invoice_date || invoice.created_at)}</div>
        </div>
        <div>
          <div style="color: var(--text-secondary); font-size: 12px;">طريقة الدفع</div>
          <div style="font-weight: 600;">${invoice.payment_method === 'cash' ? 'نقدي' : invoice.payment_method === 'credit' ? 'آجل' : (invoice.payment_method || '-')}</div>
        </div>
        <div>
          <div style="color: var(--text-secondary); font-size: 12px;">الإجمالي</div>
          <div style="font-weight: 700; color: var(--accent);">${fmtMoney(invoice.total_amount, { abbrev: false })}</div>
        </div>
        <div>
          <div style="color: var(--text-secondary); font-size: 12px;">المدفوع</div>
          <div style="font-weight: 600; color: var(--success);">${fmtMoney(invoice.paid_amount || 0, { abbrev: false })}</div>
        </div>
        <div>
          <div style="color: var(--text-secondary); font-size: 12px;">المتبقي</div>
          <div style="font-weight: 600; color: ${remaining > 0 ? 'var(--danger)' : 'var(--success)'};">${fmtMoney(remaining, { abbrev: false })}</div>
        </div>
      </div>
      ${invoice.notes ? `<div style="margin-top: 10px; padding-top: 10px; border-top: 1px solid var(--border);"><strong>ملاحظات:</strong> ${invoice.notes}</div>` : ''}
    `;

    // عرض الأصناف
    document.getElementById('purchaseInvoiceItemsBody').innerHTML = items.length ?
      items.map((item, i) => `
        <tr>
          <td>${i + 1}</td>
          <td><strong>${item.accessory_name || '-'}</strong></td>
          <td>${item.quantity}</td>
          <td>${fmtMoney(item.unit_price, { abbrev: false })}</td>
          <td><strong>${fmtMoney(item.total_price, { abbrev: false })}</strong></td>
        </tr>
      `).join('') : '<tr><td colspan="5" class="empty-state">لا توجد أصناف</td></tr>';

    document.getElementById('purchaseInvoiceTotal').textContent = `${fmtMoney(invoice.total_amount, { abbrev: false })}`;

    // فتح المودال
    document.getElementById('purchaseInvoiceModal').style.display = 'flex';

  } catch (e) {
    Logger.error('[PURCHASES] Error loading invoice details:', e);
    showToast('خطأ في تحميل تفاصيل الفاتورة', 'error');
  }
}

function closePurchaseInvoiceModal() {
  document.getElementById('purchaseInvoiceModal').style.display = 'none';
}

// إغلاق المودال بالضغط خارجه
document.getElementById('purchaseInvoiceModal')?.addEventListener('click', function(e) {
  if (e.target === this) closePurchaseInvoiceModal();
});

// ═══════════════════════════════════════════════════════════════
// ↩️ PURCHASE RETURNS REPORT
// تقرير مرتجعات المشتريات
// ═══════════════════════════════════════════════════════════════
let purchaseReturnsData = [];

async function loadPurchaseReturnsReport() {
  try {
    applyReportPeriodFilter('purchaseReturns');
    const { dateFrom, dateTo } = getReportFilterDates('purchaseReturns');
    const typeFilter = document.getElementById('purchaseReturnsType')?.value || '';
    const supplierFilter = document.getElementById('purchaseReturnsSupplier')?.value || '';

    // Fetch purchase returns from API
    let allReturns = [];
    try {
      // 🔴 الفترة بتتبعت للسيرفر: من غيرها الراوت بيرجّع أحدث 200 بس
      //    والتقرير بيفلتر منهم — فمحل عنده مرتجعات كتير مايشوفش القديم.
      const prQS = (dateFrom && dateTo)
        ? `?from=${encodeURIComponent(dateFrom)}&to=${encodeURIComponent(dateTo)}`
        : '';
      const response = await fetch('elos-db://purchase-returns' + prQS);
      if (response.ok) {
        const data = await response.json();
        allReturns = Array.isArray(data) ? data : (data.returns || []);
        Logger.log('[PURCHASE-RETURNS] Loaded:', allReturns.length, 'returns');
      }
    } catch (e) {
      Logger.error('[PURCHASE-RETURNS] Error loading returns:', e);
    }

    // ✅ جلب مرتجعات قطع الصيانة
    let repairPartsReturns = [];
    try {
      let repairPartsReturnsUrl = 'elos-db://repair-parts-purchase-returns';
      if (dateFrom && dateTo) repairPartsReturnsUrl += `?from=${dateFrom}&to=${dateTo}`;
      const repairPartsRes = await fetch(repairPartsReturnsUrl);
      if (repairPartsRes.ok) {
        const repairPartsData = await repairPartsRes.json();
        repairPartsReturns = Array.isArray(repairPartsData)
          ? repairPartsData
          : (repairPartsData.data || repairPartsData.returns || repairPartsData.movements || []);
        Logger.log('[PURCHASE-RETURNS] Loaded repair parts returns:', repairPartsReturns.length);

        // ✅ تحويل مرتجعات قطع الصيانة إلى نفس الشكل
        const formattedRepairPartsReturns = repairPartsReturns.map(r => ({
          ...r,
          item_type: 'repair_part',
          return_reason: r.reason || r.note || 'مرتجع قطع صيانة',
          refund_amount: (parseFloat(r.qty) || parseFloat(r.quantity) || 0) * (parseFloat(r.unit_cost) || parseFloat(r.cost) || 0),
          part_name: r.part_name || r.name || 'قطعة صيانة'
        }));

        // ✅ دمج مرتجعات قطع الصيانة مع المرتجعات الأخرى
        allReturns = [...allReturns, ...formattedRepairPartsReturns];
      }
    } catch (e) {
      Logger.warn('[PURCHASE-RETURNS] Could not load repair parts returns:', e);
    }

    // Filter by date
    if (dateFrom && dateTo) {
      allReturns = allReturns.filter(r => {
        // 🔴 القاعدة بتخزّن '2026-08-31 21:03:39' بمسافة **مش** بـ`T`،
        //    فـ`.split('T')[0]` مابيشلش الوقت. والمقارنة النصية
        //    '2026-08-31 21:03:39' <= '2026-08-31' بترجع **false** —
        //    يعني أي مرتجع في **آخر يوم من الفترة** بيختفي. والفترات كلها
        //    بتنتهي بالنهارده، فمرتجع النهاردة عمره ما كان يظهر.
        //    (نفس العطل اتصلّح في مرتجعات المبيعات قبل كده.)
        const returnDate = (r.created_at || '').split('T')[0].split(' ')[0];
        return returnDate >= dateFrom && returnDate <= dateTo;
      });
      Logger.log('[PURCHASE-RETURNS] After date filter:', allReturns.length, 'returns');
    }

    // Filter by type
    if (typeFilter) {
      allReturns = allReturns.filter(r => r.item_type === typeFilter);
    }

    // Filter by supplier
    if (supplierFilter) {
      allReturns = allReturns.filter(r => r.supplier_id == supplierFilter);
    }

    // Store data
    purchaseReturnsData = allReturns;

    // Populate supplier filter
    await populatePurchaseReturnsSupplierFilter();

    // ✅ Calculate stats (شاملة مرتجعات قطع الصيانة)
    const deviceReturns = allReturns.filter(r => r.item_type === 'device');
    const accessoryReturns = allReturns.filter(r => r.item_type === 'accessory');
    const repairPartsReturnsFiltered = allReturns.filter(r => r.item_type === 'repair_part');

    const totalDeviceRefunds = deviceReturns.reduce((sum, r) => sum + (parseFloat(r.refund_amount) || 0), 0);
    const totalAccessoryRefunds = accessoryReturns.reduce((sum, r) => sum + (parseFloat(r.refund_amount) || 0), 0);
    const totalRepairPartsRefunds = repairPartsReturnsFiltered.reduce((sum, r) => sum + (parseFloat(r.refund_amount) || 0), 0);
    const totalRefunds = totalDeviceRefunds + totalAccessoryRefunds + totalRepairPartsRefunds;
    const totalCount = allReturns.length;

    // ✅ Render stats (شاملة مرتجعات قطع الصيانة)
    const purchaseReturnsTotalEl = document.getElementById('purchaseReturnsTotal');
    const purchaseReturnsCountEl = document.getElementById('purchaseReturnsCount');
    const purchaseReturnsDevicesEl = document.getElementById('purchaseReturnsDevices');
    const purchaseReturnsAccessoriesEl = document.getElementById('purchaseReturnsAccessories');
    const purchaseReturnsRepairPartsEl = document.getElementById('purchaseReturnsRepairParts');

    if (purchaseReturnsTotalEl) purchaseReturnsTotalEl.textContent = fmtMoney(totalRefunds, { abbrev: false });
    if (purchaseReturnsCountEl) purchaseReturnsCountEl.textContent = totalCount;
    if (purchaseReturnsDevicesEl) purchaseReturnsDevicesEl.textContent = deviceReturns.length;
    if (purchaseReturnsAccessoriesEl) purchaseReturnsAccessoriesEl.textContent = accessoryReturns.length;
    if (purchaseReturnsRepairPartsEl) purchaseReturnsRepairPartsEl.textContent = repairPartsReturnsFiltered.length;

    // Financial summary
    const avgRefund = totalCount > 0 ? totalRefunds / totalCount : 0;
    const maxRefund = allReturns.length > 0
      ? Math.max(...allReturns.map(r => parseFloat(r.refund_amount) || 0))
      : 0;

    const purchaseReturnsTotalRefundEl = document.getElementById('purchaseReturnsTotalRefund');
    const purchaseReturnsAvgRefundEl = document.getElementById('purchaseReturnsAvgRefund');
    const purchaseReturnsMaxRefundEl = document.getElementById('purchaseReturnsMaxRefund');

    if (purchaseReturnsTotalRefundEl) purchaseReturnsTotalRefundEl.textContent = fmtMoney(totalRefunds, { abbrev: false });
    if (purchaseReturnsAvgRefundEl) purchaseReturnsAvgRefundEl.textContent = fmtMoney(avgRefund, { abbrev: false });
    if (purchaseReturnsMaxRefundEl) purchaseReturnsMaxRefundEl.textContent = fmtMoney(maxRefund, { abbrev: false });

    // Calculate return reasons
    const reasonStats = {};
    allReturns.forEach(r => {
      const reason = r.return_reason || 'غير محدد';
      reasonStats[reason] = (reasonStats[reason] || 0) + 1;
    });

    const topReasons = Object.entries(reasonStats)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 5);

    const purchaseReturnsReasonsEl = document.getElementById('purchaseReturnsReasons');
    if (purchaseReturnsReasonsEl) {
      purchaseReturnsReasonsEl.innerHTML = topReasons.length > 0
        ? topReasons.map(([reason, count]) => `
            <div class="summary-row">
              <span class="summary-label">${reason}</span>
              <span class="summary-value">${count} مرة</span>
            </div>
          `).join('')
        : '<div class="summary-row"><span class="summary-label">لا توجد بيانات</span></div>';
    }

    // Render charts
    renderPurchaseReturnsCharts(allReturns);

    // Render tables
    renderPurchaseReturnsTable(allReturns);
    renderPurchaseReturnsMonthlyTable(allReturns);

  } catch (error) {
    Logger.error('[PURCHASE-RETURNS] Error loading report:', error);
    showToast('خطأ في تحميل تقرير المرتجعات', 'error');
  }
}

async function populatePurchaseReturnsSupplierFilter(loadAll = false) {
  const select = document.getElementById('purchaseReturnsSupplier');
  if (!select) return;
  const currentValue = select.value;
  if (!select.dataset.lazyPagesBound) {
    select.dataset.lazyPagesBound = '1';
    select.addEventListener('focus', () => populatePurchaseReturnsSupplierFilter(true), { once: true });
  }

  try {
    let page = 1;
    let suppliers = [];
    do {
      const response = await fetch(`elos-db://suppliers?page=${page}&pageSize=200`);
      if (!response.ok) break;
      const data = await response.json();
      const rows = Array.isArray(data) ? data : (data.data || data.suppliers || []);
      suppliers.push(...rows);
      if (!loadAll || !data.pagination?.hasNext) break;
      page += 1;
    } while (true);

    select.innerHTML = '<option value="">الكل</option>';
    suppliers.forEach(s => {
      const option = document.createElement('option');
      option.value = s.id;
      option.textContent = s.name;
      if (s.id == currentValue) option.selected = true;
      select.appendChild(option);
    });
  } catch (e) {
    Logger.error('[PURCHASE-RETURNS] Error loading suppliers:', e);
  }
}
function renderPurchaseReturnsCharts(returns) {
  // Daily Returns Chart
  const dailyCtx = document.getElementById('dailyPurchaseReturnsChart')?.getContext('2d');
  if (dailyCtx) {
    if (charts.dailyPurchaseReturns) charts.dailyPurchaseReturns.destroy();

    // Group by date
    const dailyTotals = {};
    returns.forEach(r => {
      // 🔴 نفس القص المكسور: من غير `.split(' ')[0]` كل مرتجع بياخد
      //    «يوم» خاص بيه بالثانية، فالرسم البياني بيطلع 14 عمود كلهم
      //    قيمة واحدة بدل تجميع باليوم.
      const date = (r.created_at || '').split('T')[0].split(' ')[0];
      if (date) dailyTotals[date] = (dailyTotals[date] || 0) + (parseFloat(r.refund_amount) || 0);
    });

    const sortedDates = Object.keys(dailyTotals).sort().slice(-14);
    const labels = sortedDates.map(d => {
      const date = new Date(d);
      return date.toLocaleDateString('ar-EG-u-nu-latn', { month: 'short', day: 'numeric' });
    });
    const data = sortedDates.map(d => dailyTotals[d]);

    charts.dailyPurchaseReturns = new Chart(dailyCtx, {
      type: 'bar',
      data: {
        labels: labels.length > 0 ? labels : ['لا توجد بيانات'],
        datasets: [{
          label: 'المرتجعات',
          data: data.length > 0 ? data : [0],
          backgroundColor: 'rgba(34, 197, 94, 0.7)',
          borderColor: '#22c55e',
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
  const reasonCtx = document.getElementById('purchaseReturnsByReasonChart')?.getContext('2d');
  if (reasonCtx) {
    if (charts.purchaseReturnsByReason) charts.purchaseReturnsByReason.destroy();

    const reasonStats = {};
    returns.forEach(r => {
      const reason = r.return_reason || 'غير محدد';
      reasonStats[reason] = (reasonStats[reason] || 0) + (parseFloat(r.refund_amount) || 0);
    });

    const labels = Object.keys(reasonStats);
    const data = Object.values(reasonStats);
    const colors = ['#22c55e', '#14b8a6', '#06b6d4', '#3b82f6', '#6366f1', '#8b5cf6', '#a855f7', '#ec4899'];

    charts.purchaseReturnsByReason = new Chart(reasonCtx, {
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

function renderPurchaseReturnsTable(returns) {
  const tbody = document.getElementById('purchaseReturnsTableBody');
  if (!tbody) return;

  // Update table count
  const tableCountEl = document.getElementById('purchaseReturnsTableCount');
  if (tableCountEl) tableCountEl.textContent = returns.length + ' عملية';

  if (returns.length === 0) {
    tbody.innerHTML = '<tr><td colspan="8" class="empty-state">لا توجد مرتجعات في هذه الفترة</td></tr>';
    return;
  }

  // Sort by date descending
  const sorted = [...returns].sort((a, b) => new Date(b.created_at) - new Date(a.created_at));

  tbody.innerHTML = sorted.map((r, i) => {
    const date = new Date(r.created_at);
    const dateStr = date.toLocaleDateString('ar-EG-u-nu-latn', { year: 'numeric', month: 'short', day: 'numeric' });

    // ✅ دعم أنواع المرتجعات (device, accessory, repair_part)
    const typeIcon = r.item_type === 'device' ? '📱' : r.item_type === 'repair_part' ? '🔧' : '🎧';
    const typeName = r.item_type === 'device' ? 'جهاز' : r.item_type === 'repair_part' ? 'قطع صيانة' : 'إكسسوار';
    const typeBadge = r.item_type === 'device' ? 'badge-info' : r.item_type === 'repair_part' ? 'badge-danger' : 'badge-warning';

    // ✅ Build product name (يشمل قطع الصيانة)
    let productName = '-';
    if (r.item_type === 'device') {
      productName = `${r.device_type || ''} ${r.device_model || ''} ${r.storage || ''}`.trim() || 'جهاز';
    } else if (r.item_type === 'repair_part') {
      productName = r.part_name || r.name || 'قطعة صيانة';
    } else {
      productName = r.accessory_name || 'إكسسوار';
    }

    return `
      <tr>
        <td>${i + 1}</td>
        <td>${dateStr}</td>
        <td>${r.supplier_name || r.supplier || '-'}</td>
        <td><span class="badge ${typeBadge}">${typeIcon} ${typeName}</span></td>
        <td><strong>${escapeHtml(productName)}</strong></td>
        <td>${escapeHtml(r.return_reason || r.reason || '-')}</td>
        <td style="color: var(--success); font-weight: 700;">${fmtMoney(r.refund_amount || 0, { abbrev: false })}</td>
        <td><span class="badge badge-success">${r.status || 'مكتمل'}</span></td>
      </tr>
    `;
  }).join('');
}

function renderPurchaseReturnsMonthlyTable(returns) {
  const tbody = document.getElementById('purchaseReturnsMonthlyBody');
  if (!tbody) return;

  // Group by month
  const monthlyData = {};

  returns.forEach(r => {
    const date = new Date(r.created_at);
    const monthKey = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;

    if (!monthlyData[monthKey]) {
      monthlyData[monthKey] = { count: 0, devices: 0, accessories: 0, repairParts: 0, totalAmount: 0 };
    }
    monthlyData[monthKey].count++;
    if (r.item_type === 'device') {
      monthlyData[monthKey].devices++;
    } else if (r.item_type === 'repair_part') {
      monthlyData[monthKey].repairParts++;
    } else {
      monthlyData[monthKey].accessories++;
    }
    monthlyData[monthKey].totalAmount += parseFloat(r.refund_amount) || 0;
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

    return `
      <tr>
        <td>${monthName}</td>
        <td>${data.count}</td>
        <td>${data.devices}</td>
        <td>${data.accessories}</td>
        <td>${data.repairParts || 0}</td>
        <td style="color: var(--success); font-weight: 700;">${fmtMoney(data.totalAmount, { abbrev: false })}</td>
      </tr>
    `;
  }).join('');
}

function clearPurchaseReturnsFilters() {
  const today = new Date();
  const firstDay = new Date(today.getFullYear(), today.getMonth(), 1);

  const dateFrom = document.getElementById('purchaseReturnsDateFrom');
  const dateTo = document.getElementById('purchaseReturnsDateTo');
  const typeFilter = document.getElementById('purchaseReturnsType');
  const supplierFilter = document.getElementById('purchaseReturnsSupplier');

  // ⚠️ valueAsDate بيفسّر التاريخ UTC — بدري الصبح كان بيرجع يوم أمس
  const localYMD = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  if (dateFrom) dateFrom.value = localYMD(firstDay);
  if (dateTo) dateTo.value = localYMD(today);
  if (typeFilter) typeFilter.value = '';
  if (supplierFilter) supplierFilter.value = '';

  loadPurchaseReturnsReport();
}

function exportPurchaseReturnsReport() {
  const data = purchaseReturnsData.map(r => {
    let productName = '-';
    if (r.item_type === 'device') {
      productName = `${r.device_type || ''} ${r.device_model || ''} ${r.storage || ''}`.trim();
    } else {
      productName = r.accessory_name || '';
    }

    return {
      'التاريخ': r.created_at,
      'المورد': r.supplier_name || '',
      // 🔴 كان ثنائي فقطع الغيار بتتصدّر «إكسسوار» — نفس عيب شارة جدول
      //    مرتجعات المبيعات. (العرض فوق بيعالج التلاتة صح، التصدير بس فاته.)
      'النوع': r.item_type === 'device' ? 'جهاز'
        : r.item_type === 'repair_part' ? 'قطع صيانة' : 'إكسسوار',
      'المنتج': productName,
      'سبب الإرجاع': r.return_reason || '',
      'المبلغ المسترد': parseFloat(r.refund_amount) || 0,
      'الحالة': r.status || 'مكتمل'
    };
  });

  exportToCSV(data, 'purchase_returns_report.csv');
  showToast('تم تصدير التقرير بنجاح', 'success');
}

// ═══════════════════════════════════════════════════════════════

