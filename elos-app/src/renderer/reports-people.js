// 🤝 PARTNERS REPORT
// ═══════════════════════════════════════════════════════════════
async function loadPartnersReport() {
  // ⚠️ التقرير ده كان بيحسب ربح الأجهزة من المخزون **كله** (كل جهاز مباع من
  //    أول ما السيستم اشتغل — من غير أي حد زمني)، والإكسسوارات من آخر فترة
  //    صادف إن تبويب تاني حمّلها، وحصص الشركاء من الإجمالي **قبل** خصم
  //    المصاريف والرواتب — فأرقامه كانت بتخالف مودال «حساب الأرباح» في صفحة
  //    الشركاء. دلوقتي كل أرقام الربح من الراوت الكانوني
  //    `partner-calculate-profits` على **فلتر المدة العام (من/إلى)** بتاع
  //    صفحة التقارير. كان في نسخة أولانية مُختار شهر منفصل جوه التبويب —
  //    العملاء اتلخبطوا من فلترين جنب بعض وطلبوا مدة حرّة من يوم ليوم،
  //    فالتبويب رجع يمشي على الفلتر الواحد اللي فوق زي باقي التقارير.
  const from = document.getElementById('dateFrom')?.value || '';
  const to = document.getElementById('dateTo')?.value || '';
  let range;
  if (from && to) {
    range = { from, to };
  } else {
    // الفلتر متمسوح يدوي — بنرجع لأول الشهر الحالي لحد النهارده
    const now = new Date();
    const ymd = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    range = { from: ymd(new Date(now.getFullYear(), now.getMonth(), 1)), to: ymd(now) };
  }

  if (!Array.isArray(reportsData.partners)) await loadPartnersData();
  const partners = reportsData.partners?.filter(p => p.status === 'active') || [];
  const distributions = reportsData.distributions || [];

  let summary = null;
  let monthShares = [];
  try {
    const res = await fetch('elos-db://partner-calculate-profits', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(range)
    });
    if (res.ok) {
      const data = await res.json();
      // ok:false = مفيش شركاء ليهم نسب أرباح — التقرير بيتعرض بأصفار مش بيقع
      if (data.ok) { summary = data.summary; monthShares = data.distributions || []; }
    } else if (res.status === 403) {
      showToast('حساب الأرباح محتاج صلاحية قراءة الشركاء', 'error');
    } else {
      throw new Error(await res.text());
    }
  } catch (e) {
    Logger.error('Error calculating partners profit:', e);
    showToast('تعذّر حساب أرباح الفترة', 'error');
  }

  const deviceProfit = Number(summary?.devices_profit_gross) || 0;
  const accessoryProfit = Number(summary?.accessories_profit_gross) || 0;

  const totalCapital = partners.reduce((sum, p) => sum + (parseFloat(p.investment_amount) || parseFloat(p.capital) || 0), 0);
  // الحالات الفعلية pending/paid/cancelled — الفلتر القديم 'completed' كان بيطلّع صفر دايماً
  const totalDistributed = distributions.filter(d => d.status === 'paid').reduce((sum, d) => sum + (parseFloat(d.total_share) || parseFloat(d.total_amount) || 0), 0);

  // Stats
  document.getElementById('partnersStats').innerHTML = `
    <div class="kpi-chip purple">
      <div class="stat-header"><span class="stat-icon">🤝</span></div>
      <div class="stat-label">عدد الشركاء</div>
      <div class="stat-value">${partners.length}</div>
    </div>
    <div class="kpi-chip cyan">
      <div class="stat-header"><span class="stat-icon">💰</span></div>
      <div class="stat-label">رأس المال</div>
      <div class="stat-value">${fmtMoney(totalCapital, { abbrev: false })}</div>
    </div>
    <div class="kpi-chip green">
      <div class="stat-header"><span class="stat-icon">📈</span></div>
      <div class="stat-label">ربح الأجهزة (الفترة)</div>
      <div class="stat-value">${fmtMoney(deviceProfit, { abbrev: false })}</div>
    </div>
    <div class="kpi-chip orange">
      <div class="stat-header"><span class="stat-icon">🎧</span></div>
      <div class="stat-label">ربح الإكسسوارات (الفترة)</div>
      <div class="stat-value">${fmtMoney(accessoryProfit, { abbrev: false })}</div>
    </div>
    <div class="kpi-chip pink">
      <div class="stat-header"><span class="stat-icon">💵</span></div>
      <div class="stat-label">موزع على الشركاء (مدفوع)</div>
      <div class="stat-value">${fmtMoney(totalDistributed, { abbrev: false })}</div>
    </div>
  `;

  // Summary — نفس مفاتيح الراوت الكانوني (الخصم الفعلي = مصاريف + رواتب برّه الخزنة)
  document.getElementById('partnersGrossProfit').textContent = fmtMoney(Number(summary?.gross_profit) || 0, { abbrev: false });
  document.getElementById('partnersDeductions').textContent = fmtMoney(Number(summary?.total_deductions) || 0, { abbrev: false });
  document.getElementById('partnersNetProfit').textContent = fmtMoney(Number(summary?.net_profit) || 0, { abbrev: false });
  document.getElementById('partnersDistributed').textContent = fmtMoney(totalDistributed, { abbrev: false });

  // Distribution breakdown — نصيب كل شريك في الشهر المختار (بعد الخصومات)
  const distHtml = monthShares.map(d => `<div class="summary-row">
      <span class="summary-label">${d.partner_name}</span>
      <span class="summary-value positive">${fmtMoney(d.total_share || 0, { abbrev: false })}</span>
    </div>`).join('');
  document.getElementById('partnersDistribution').innerHTML = distHtml || '<div class="empty-state">لا يوجد شركاء ليهم نسب أرباح</div>';

  // Charts
  createPartnersCharts(partners, monthShares);

  // Tables
  renderPartnersTable(partners, monthShares);
  renderDistributionsTable(distributions);
}

function createPartnersCharts(partners, monthShares) {
  // Share Chart
  const shareCtx = document.getElementById('partnersShareChart');
  if (shareCtx) {
    if (charts.partnersShare) charts.partnersShare.destroy();

    charts.partnersShare = new Chart(shareCtx, {
      type: 'pie',
      data: {
        labels: partners.map(p => p.name),
        datasets: [{
          data: partners.map(p => parseFloat(p.investment_amount) || parseFloat(p.capital) || 0),
          backgroundColor: ['#3b82f6', '#10b981', '#f59e0b', '#a855f7', '#ec4899', '#06b6d4'],
          borderWidth: 0
        }]
      },
      options: { responsive: true, maintainAspectRatio: false, plugins: { legend: { position: 'bottom', labels: { color: '#8b93a6' } } } }
    });
  }

  // Profit Chart — نصيب الشهر من الراوت الكانوني، بكل الفئات مش أجهزة/إكسسوار بس
  const profitCtx = document.getElementById('partnersProfitChart');
  if (profitCtx) {
    if (charts.partnersProfit) charts.partnersProfit.destroy();

    const categories = [
      ['partner_devices_share', 'أرباح الأجهزة', '#3b82f6'],
      ['partner_accessories_share', 'أرباح الإكسسوارات', '#a855f7'],
      ['partner_repair_parts_share', 'أرباح قطع الغيار', '#06b6d4'],
      ['partner_repairs_share', 'أرباح الصيانة', '#f59e0b'],
      ['partner_transfers_share', 'أرباح التحويلات', '#10b981']
    ];
    charts.partnersProfit = new Chart(profitCtx, {
      type: 'bar',
      data: {
        labels: monthShares.map(d => d.partner_name),
        datasets: categories
          .filter(([key]) => monthShares.some(d => (parseFloat(d[key]) || 0) > 0))
          .map(([key, label, color]) => ({
            label,
            data: monthShares.map(d => parseFloat(d[key]) || 0),
            backgroundColor: color,
            borderRadius: 6
          }))
      },
      options: getBarChartOptions()
    });
  }
}

function renderPartnersTable(partners, monthShares) {
  const container = document.getElementById('partnersTableBody');

  if (!partners.length) {
    container.innerHTML = '<tr><td colspan="9" class="empty-state">لا يوجد شركاء</td></tr>';
    return;
  }

  const partnershipTypes = { devices: 'أجهزة فقط', accessories: 'إكسسوارات فقط', both: 'أجهزة+إكسسوارات', repair_parts: 'قطع غيار', repairs: 'صيانة', all: 'المحل كله', transfers: 'تحويلات' };
  const shareByPartner = new Map(monthShares.map(d => [d.partner_id, d]));

  container.innerHTML = partners.map((p, i) => {
    const deviceSharePct = parseFloat(p.profit_share_devices) || 0;
    const accessorySharePct = parseFloat(p.profit_share_accessories) || 0;
    // نصيب الشهر المختار من الراوت الكانوني — مش حساب محلي من إجمالي all-time
    const totalShare = parseFloat(shareByPartner.get(p.id)?.total_share) || 0;
    const withdrawn = parseFloat(p.total_withdrawals) || parseFloat(p.withdrawn) || 0;
    const investment = parseFloat(p.investment_amount) || parseFloat(p.capital) || 0;
    const netInvestment = investment - withdrawn;

    return `
      <tr>
        <td>${i + 1}</td>
        <td><strong>${p.name}</strong></td>
        <td><span class="badge badge-purple">${partnershipTypes[p.partnership_type] || p.partnership_type || '-'}</span></td>
        <td>${fmtMoney(investment, { abbrev: false })}</td>
        <td>${deviceSharePct}%</td>
        <td>${accessorySharePct}%</td>
        <td style="color:var(--success)">${fmtMoney(totalShare, { abbrev: false })}</td>
        <td>${fmtMoney(withdrawn, { abbrev: false })}</td>
        <td style="color:${netInvestment >= 0 ? 'var(--success)' : 'var(--danger)'}; font-weight:700">${fmtMoney(netInvestment, { abbrev: false })}</td>
      </tr>
    `;
  }).join('');
}

function renderDistributionsTable(distributions) {
  const container = document.getElementById('distributionsTableBody');

  if (!distributions.length) {
    container.innerHTML = '<tr><td colspan="7" class="empty-state">لا توجد توزيعات</td></tr>';
    return;
  }

  // الحالات الفعلية في partner_profit_distributions: pending/paid/cancelled
  const statusLabels = { paid: 'مدفوع', pending: 'قيد الانتظار', cancelled: 'ملغي' };
  const statusClasses = { paid: 'badge-success', pending: 'badge-warning', cancelled: 'badge-danger' };

  container.innerHTML = distributions.slice(0, 15).map((d, i) => `
    <tr>
      <td>${i + 1}</td>
      <td><strong>${d.partner_name || '-'}</strong></td>
      <td>${d.month || d.period_start || '-'}</td>
      <td>${fmtMoney(d.devices_profit || 0, { abbrev: false })}</td>
      <td>${fmtMoney(d.accessories_profit || 0, { abbrev: false })}</td>
      <td style="color:var(--success);font-weight:700">${fmtMoney(d.total_share || d.total_amount || 0, { abbrev: false })}</td>
      <td><span class="badge ${statusClasses[d.status] || 'badge-info'}">${statusLabels[d.status] || d.status}</span></td>
    </tr>
  `).join('');
}

async function calculatePartnersProfit() {
  // كانت setTimeout وهمية بتطلّع «تم حساب الأرباح بنجاح» بعد ثانية من غير
  // ما تستنى أي حساب فعلي — دلوقتي بتحدّث الداتا وتستنى الحساب الكانوني.
  showToast('جاري حساب الأرباح...', 'info');
  await loadPartnersData();
  await loadPartnersReport();
  showToast('تم حساب الأرباح بنجاح', 'success');
}

// ═══════════════════════════════════════════════════════════════
// 👥 CLIENTS REPORT
// ═══════════════════════════════════════════════════════════════
async function loadClientsReport() {
  // العدّادان من نفس المصدر الكانوني للحسابات العامة، وتجميع مبيعات الأجهزة
  // من inventory-stats؛ لا حاجة لنقل جداول العملاء/الموردين/الأجهزة كاملة.
  const [accountsRes, devicesRes] = await Promise.all([
    fetch('elos-db://general-accounts-summary'),
    fetch('elos-db://inventory-stats?report_summary=true')
  ]);
  const accounts = accountsRes.ok ? await accountsRes.json() : {};
  const deviceSummary = devicesRes.ok ? await devicesRes.json() : {};
  const clientsCount = Number(accounts.summary?.clientsCount) || 0;
  const suppliersCount = Number(accounts.summary?.suppliersCount) || 0;

  document.getElementById('clientsStats').innerHTML = `
    <div class="kpi-chip cyan">
      <div class="stat-header"><span class="stat-icon">👥</span></div>
      <div class="stat-label">إجمالي العملاء</div>
      <div class="stat-value">${clientsCount}</div>
    </div>
    <div class="kpi-chip purple">
      <div class="stat-header"><span class="stat-icon">🏪</span></div>
      <div class="stat-label">إجمالي الموردين</div>
      <div class="stat-value">${suppliersCount}</div>
    </div>
  `;

  // Top Clients
  const clientSales = {};
  reportsData.sales?.forEach(s => {
    const name = s.client_name || 'نقدي';
    // ⚠️ صفوف /sales فيها created_at وsell_price — مش sale_date/total
    const saleDate = s.sale_date || s.created_at || '';
    if (!clientSales[name]) clientSales[name] = { name, count: 0, total: 0, lastDate: saleDate };
    clientSales[name].count++;
    clientSales[name].total += parseFloat(s.total) || parseFloat(s.sell_price) || 0;
    if (saleDate > clientSales[name].lastDate) clientSales[name].lastDate = saleDate;
  });

  (deviceSummary.clients || []).forEach(client => {
    const name = client.name || 'نقدي';
    if (!clientSales[name]) clientSales[name] = { name, count: 0, total: 0, lastDate: client.lastDate };
    clientSales[name].count += Number(client.count) || 0;
    clientSales[name].total += Number(client.total) || 0;
    if (client.lastDate > clientSales[name].lastDate) clientSales[name].lastDate = client.lastDate;
  });

  const topClients = Object.values(clientSales).sort((a, b) => b.total - a.total).slice(0, 10);

  document.getElementById('topClientsTableBody').innerHTML = topClients.length ? topClients.map((c, i) => `
    <tr>
      <td>${i + 1}</td>
      <td><strong>${escapeHtml(c.name)}</strong></td>
      <td>${c.count}</td>
      <td>${fmtMoney(c.total, { abbrev: false })}</td>
      <td>${formatDate(c.lastDate)}</td>
    </tr>
  `).join('') : '<tr><td colspan="5" class="empty-state">لا توجد بيانات</td></tr>';

  // Top Suppliers
  const supplierPurchases = {};
  reportsData.purchases?.forEach(p => {
    const name = p.supplier_name || 'غير محدد';
    const purchaseDate = p.purchase_date || p.created_at || '';
    if (!supplierPurchases[name]) supplierPurchases[name] = { name, count: 0, total: 0, lastDate: purchaseDate };
    supplierPurchases[name].count++;
    supplierPurchases[name].total += parseFloat(p.total_cost) || 0;
    if (purchaseDate && purchaseDate > supplierPurchases[name].lastDate) supplierPurchases[name].lastDate = purchaseDate;
  });

  const topSuppliers = Object.values(supplierPurchases).sort((a, b) => b.total - a.total).slice(0, 10);

  document.getElementById('topSuppliersTableBody').innerHTML = topSuppliers.length ? topSuppliers.map((s, i) => `
    <tr>
      <td>${i + 1}</td>
      <td><strong>${escapeHtml(s.name)}</strong></td>
      <td>${s.count}</td>
      <td>${fmtMoney(s.total, { abbrev: false })}</td>
      <td>${formatDate(s.lastDate)}</td>
    </tr>
  `).join('') : '<tr><td colspan="5" class="empty-state">لا توجد بيانات</td></tr>';
}

// ═══════════════════════════════════════════════════════════════
// 🔧 REPAIRS REPORT - تقارير الصيانة
// ═══════════════════════════════════════════════════════════════

// Endpoint discovery strategy (يدعم from/to للفلترة من السيرفر)
async function fetchRepairsDataset(dateFrom, dateTo) {
  // المحاولة الأولى: elos-db://repairs يدعم from, to, limit
  const params = new URLSearchParams();
  if (dateFrom) params.set('from', dateFrom);
  if (dateTo) params.set('to', dateTo);
  // 📅 التذاكر اللي اتسلّمت في الفترة تدخل التقرير حتى لو اتفتحت قبلها
  params.set('date_mode', 'activity');
  params.set('limit', '5000');
  const repairsUrl = 'elos-db://repairs?' + params.toString();

  try {
    const response = await fetch(repairsUrl);
    if (response.ok) {
      const data = await response.json();
      Logger.log('[REPORTS] Repairs loaded:', Array.isArray(data) ? data.length : (data?.tickets?.length ?? data?.repairs?.length ?? 0));
      return { data, endpoint: 'elos-db://repairs' };
    }
  } catch (error) {
    Logger.warn('[REPORTS] elos-db://repairs failed:', error.message);
  }

  // Fallback: تجربة endpoints أخرى بدون فلتر تاريخ
  const endpoints = ['elos-db://repairs', 'elos-db://repair_tickets', 'elos-db://repairTickets', 'elos-db://maintenance'];
  for (const endpoint of endpoints) {
    try {
      const response = await fetch(endpoint);
      if (response.ok) {
        const data = await response.json();
        Logger.log('[REPORTS] Repairs endpoint found:', endpoint);
        return { data, endpoint };
      }
    } catch (error) {
      Logger.warn(`[REPORTS] Endpoint ${endpoint} failed:`, error.message);
      continue;
    }
  }

  throw new Error('تعذر العثور على endpoint بيانات الصيانة');
}

// Normalize repairs data
function normalizeRepairsData(data) {
  const tickets = Array.isArray(data) ? data : (data.tickets || data.repairs || data.items || []);
  return tickets.map(ticket => {
    // Financial fields mapping with fallbacks
    // 💰 الإجمالي **بعد الخصم** — التذكرة ممكن يكون عليها خصم (نسبة أو مبلغ)
    const rawTotal = parseFloat(ticket.total_cost || ticket.total || ticket.total_amount || ticket.amount || ticket.grand_total || 0);
    const total = (ticket.total_cost != null || ticket.package_price != null)
      ? repairNetTotal(ticket)
      : rawTotal;
    const paid = parseFloat(ticket.paid || ticket.paid_now || ticket.paid_amount ||
      (ticket.total_paid !== undefined ? ticket.total_paid : 0));
    const remaining = ticket.remaining !== undefined ? parseFloat(ticket.remaining) : Math.max(0, total - paid);

    // Status mapping
    const status = ticket.status || ticket.state || 'unknown';

    // Date mapping
    const created_at = ticket.created_at || ticket.date || ticket.createdAt || '';
    const delivered_at = ticket.delivered_at || ticket.deliveredAt || '';

    // Customer mapping
    const customer = ticket.customer_name || ticket.client_name || ticket.customer || '-';

    // Device/Model mapping
    const device = ticket.device_model || ticket.model || ticket.device || '-';
    const deviceBrand = ticket.device_brand || ticket.brand || '';
    const deviceModel = ticket.device_model || ticket.model || '';
    const deviceDisplay = [deviceBrand, deviceModel].filter(Boolean).join(' ') || device;

    // Financial lock check
    const isFinanciallyClosed = ticket.is_financially_closed === 1 ||
                                ticket.is_financially_closed === true ||
                                ticket.financially_closed === 1 ||
                                ticket.financially_closed === true ||
                                !!ticket.close_id;

    // Payment method
    const paymentMethod = ticket.payment_method || ticket.method || '-';

    // Is adjustment
    const isAdjustment = ticket.is_adjustment === 1 || ticket.is_adjustment === true;

    // 💰 تقسيم إجمالي التذكرة: أجرة صيانة + قطع غيار.
    //    `parts_revenue` من السيرفر = اللي **اتحمّل على العميل** (سعر البيع)،
    //    فالباقي هو أجرة الصيانة. الحد الأدنى صفر: تذكرة عليها خصم ممكن
    //    إجماليها ينزل تحت قيمة قطعها، ورقم سالب في الكشف بيلخبط أكتر ما يفيد.
    const partsRevenue = Math.max(0, parseFloat(ticket.parts_revenue) || 0);
    const serviceRevenue = Math.max(0, total - partsRevenue);

    return {
      ...ticket,
      total,
      paid,
      remaining,
      status,
      created_at,
      delivered_at,
      customer,
      device: deviceDisplay,
      parts_revenue: partsRevenue,
      service_revenue: serviceRevenue,
      is_financially_closed: isFinanciallyClosed,
      payment_method: paymentMethod,
      is_adjustment: isAdjustment
    };
  });
}

// Get status label in Arabic
// Clear repairs filters
function clearRepairsFilters() {
  const periodEl = document.getElementById('repairsPeriodFilter');
  const statusFilter = document.getElementById('repairsStatusFilter');
  if (periodEl) { periodEl.value = 'last_month'; applyReportPeriodFilter('repairs'); }
  if (statusFilter) statusFilter.value = '';
  loadRepairsReport();
}

// 💹 صافي ربح الصيانة في الفترة (repairs/kpis)
async function loadRepairsNetProfit(dateFrom, dateTo) {
  const valEl = document.getElementById('repairsNetProfit');
  const chip = document.getElementById('repairsNetProfitChip');
  if (!valEl) return;
  try {
    const today = new Date().toISOString().slice(0, 10);
    const qs = `from=${encodeURIComponent(dateFrom || '2000-01-01')}&to=${encodeURIComponent(dateTo || today)}`;
    const res = await fetch(`elos-db://repairs/kpis?${qs}`);
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const k = await res.json();
    const collected = Number(k.revenue) || 0;
    const parts = Number(k.parts_cost) || 0;
    const expenses = Number(k.repair_expenses) || 0;
    const net = k.net_after_expenses != null ? Number(k.net_after_expenses) : collected - parts - expenses;
    const m = (v) => fmtMoney(v, { abbrev: false });
    valEl.textContent = m(net);
    valEl.style.color = net < 0 ? 'var(--danger)' : '';
    if (chip) chip.title = `التحصيلات ${m(collected)}\n− تكلفة قطع الغيار ${m(parts)}\n− مصروفات وعمولات الصيانة ${m(expenses)}\n= ${m(net)}`;
  } catch (e) {
    Logger.warn('[REPORTS] repairs net profit:', e);
    valEl.textContent = '—';
  }
}

// Load repairs report
async function loadRepairsReport() {
  try {
    applyReportPeriodFilter('repairs');
    const { dateFrom, dateTo } = getReportFilterDates('repairs');
    const statusFilterEl = document.getElementById('repairsStatusFilter');
    const statusFilter = statusFilterEl?.value || '';

    // Fetch data (مع فلتر الفترة من السيرفر إن أمكن)
    let rawData;
    try {
      const result = await fetchRepairsDataset(dateFrom, dateTo);
      rawData = result.data;
      reportsData.repairs = normalizeRepairsData(rawData);
    } catch (error) {
      Logger.error('[REPORTS] Failed to fetch repairs data:', error);
      showToast('تعذر تحميل بيانات الصيانة', 'error');
      reportsData.repairs = [];

      // Show empty state
      document.getElementById('repairsTableBody').innerHTML =
        '<tr><td colspan="14" class="empty-state"><div class="empty-state-icon">🔧</div><div>لا توجد بيانات متاحة</div><div style="font-size:11px; margin-top:8px; color:var(--text-muted);">تعذر الاتصال بخادم بيانات الصيانة</div></td></tr>';
      return;
    }

    // Filter data
    let filtered = reportsData.repairs || [];

    // استخراج التاريخ فقط (يدعم YYYY-MM-DD و YYYY-MM-DD HH:MM:SS و ISO)
    const onlyDate = (raw) => {
      raw = (raw || '').trim();
      if (!raw) return '';
      const part = raw.split('T')[0].split(' ')[0];
      return part || raw.substring(0, 10);
    };
    // 📅 التذكرة تدخل الفترة لو **اتفتحت** فيها أو **اتسلّمت** فيها — الجهاز اللي
    //    اتستلم شهر واتسلّم اللي بعده لازم يظهر في تقرير شهر التسليم (إيراده اتحقق فيه).
    const inRange = (t) => {
      const c = onlyDate(t.created_at);
      const d = onlyDate(t.delivered_at);
      const hit = (x) => x && (!dateFrom || x >= dateFrom) && (!dateTo || x <= dateTo);
      if (!c && !d) return true; // تذكرة بدون تواريخ — نعرضها بدل ما تضيع
      return hit(c) || hit(d);
    };
    if (dateFrom || dateTo) filtered = filtered.filter(inRange);

    // Status filter
    if (statusFilter) {
      if (statusFilter === 'open') {
        filtered = filtered.filter(t =>
          t.status && !['delivered', 'cancelled', 'canceled'].includes(t.status)
        );
      } else if (statusFilter === 'delivered') {
        filtered = filtered.filter(t => t.status === 'delivered');
      } else if (statusFilter === 'financially_closed') {
        filtered = filtered.filter(t => t.is_financially_closed);
      } else if (statusFilter === 'adjustment') {
        filtered = filtered.filter(t => t.is_adjustment);
      }
    }

    // Calculate KPIs
    const totalTickets = filtered.length;
    const totalRevenue = filtered.reduce((sum, t) => sum + (t.total || 0), 0);
    const totalCollections = filtered.reduce((sum, t) => sum + (t.paid || 0), 0);
    const avgTicket = totalTickets > 0 ? totalRevenue / totalTickets : 0;
    const openTickets = filtered.filter(t =>
      t.status && !['delivered', 'cancelled', 'canceled'].includes(t.status)
    ).length;
    const closedTickets = filtered.filter(t => t.is_financially_closed).length;

    // Update KPI cards
    document.getElementById('repairsTotalTickets').textContent = totalTickets;
    document.getElementById('repairsTotalRevenue').textContent = `${fmtMoney(totalRevenue, { abbrev: false })}`;
    document.getElementById('repairsTotalCollections').textContent = `${fmtMoney(totalCollections, { abbrev: false })}`;
    document.getElementById('repairsAvgTicket').textContent = `${fmtMoney(avgTicket, { abbrev: false })}`;
    document.getElementById('repairsOpenTickets').textContent = openTickets;
    document.getElementById('repairsClosedTickets').textContent = closedTickets;

    // 💹 صافي ربح الصيانة — من السيرفر بنفس تعريف تقرير الأرباح (بالتحصيل في
    //    الفترة، مش بإجمالي التذاكر اللي فوق)، وتفصيله في التلميح
    loadRepairsNetProfit(dateFrom, dateTo);

    // Create charts
    createRepairsCharts(filtered);

    // Render table
    renderRepairsTable(filtered);

    // تذاكر حسب الفني
    renderRepairsByTechnician(filtered);

    // Update table count
    document.getElementById('repairsTableCount').textContent = `${totalTickets} تذكرة`;

  } catch (error) {
    Logger.error('[REPORTS] Error loading repairs report:', error);
    showToast('خطأ في تحميل تقرير الصيانة', 'error');
  }
}

// Create repairs charts
function createRepairsCharts(tickets) {
  // Status Distribution Chart
  const statusCtx = document.getElementById('repairsStatusChart');
  if (statusCtx) {
    if (charts.repairsStatus) charts.repairsStatus.destroy();

    const statusCounts = {};
    tickets.forEach(t => {
      const status = t.status || 'unknown';
      statusCounts[status] = (statusCounts[status] || 0) + 1;
    });

    const statusLabels = {
      'received': 'مستلم',
      'diagnosing': 'قيد الفحص',
      'waiting_approval': 'في انتظار الموافقة',
      'in_repair': 'تحت الصيانة',
      'ready': 'جاهز للتسليم',
      'delivered': 'تم التسليم',
      'cancelled': 'ملغي',
      'canceled': 'ملغي',
      'open': 'مفتوحة',
      'closed': 'مقفولة',
      'unknown': 'غير معروف'
    };

    charts.repairsStatus = new Chart(statusCtx, {
      type: 'doughnut',
      data: {
        labels: Object.keys(statusCounts).map(k => statusLabels[k] || k),
        datasets: [{
          data: Object.values(statusCounts),
          backgroundColor: ['#3b82f6', '#10b981', '#f59e0b', '#a855f7', '#ec4899', '#6b7280', '#ef4444'],
          borderWidth: 0
        }]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: {
          legend: { position: 'bottom', labels: { color: '#8b93a6' } }
        }
      }
    });
  }

  // Revenue Trend Chart
  const revenueCtx = document.getElementById('repairsRevenueChart');
  if (revenueCtx) {
    if (charts.repairsRevenue) charts.repairsRevenue.destroy();

    // Group by date
    const revenueByDate = {};
    tickets.forEach(t => {
      // 🔴 نفس القصّ المكسور: من غير `.split(' ')[0]` كل تذكرة بتاخد
      //    «يوم» خاص بيها بالثانية، فالتجميع باليوم مابيحصلش.
      const date = (t.created_at || '').split('T')[0].split(' ')[0];
      if (!date) return;
      if (!revenueByDate[date]) revenueByDate[date] = 0;
      revenueByDate[date] += (t.total || 0);
    });

    const sortedDates = Object.keys(revenueByDate).sort();
    const lastDates = sortedDates.slice(-14); // Last 14 days

    charts.repairsRevenue = new Chart(revenueCtx, {
      type: 'line',
      data: {
        labels: lastDates.map(d => formatShortDate(d)),
        datasets: [{
          label: 'الإيراد',
          data: lastDates.map(d => revenueByDate[d] || 0),
          borderColor: '#3b82f6',
          backgroundColor: 'rgba(59,130,246,0.1)',
          tension: 0.4,
          fill: true
        }]
      },
      options: getChartOptions()
    });
  }
}

// Render repairs table
function renderRepairsTable(tickets) {
  const container = document.getElementById('repairsTableBody');
  if (!container) return;

  if (!tickets || tickets.length === 0) {
    container.innerHTML = '<tr><td colspan="14" class="empty-state"><div class="empty-state-icon">🔧</div><div>لا توجد تذاكر صيانة</div></td></tr>';
    return;
  }

  container.innerHTML = tickets.map((ticket, i) => {
    const statusLabel = getRepairStatusLabel(ticket.status);
    const statusBadgeClass = ticket.status === 'delivered' ? 'badge-success' :
                            ticket.status === 'cancelled' || ticket.status === 'canceled' ? 'badge-danger' :
                            'badge-info';
    const isLocked = ticket.is_financially_closed ? '🔒 نعم' : '🔓 لا';
    const ticketNo = ticket.ticket_no || `#${ticket.id}`;
    const adjBadge = ticket.is_adjustment ? ' <span class="badge badge-warning" style="font-size:9px;">ADJ</span>' : '';
    // 🧾 شارة «عليها تعديلات» — من غيرها اللي بيبص على التذكرة الأصلية
    //    مايعرفش إنها اتصحّحت بعد التقفيل، والصورة تبقى موزّعة على صفين
    //    من غير رابط ظاهر بينهم.
    const adjCount = Number(ticket.adjustments_count) || 0;
    const adjSum = Number(ticket.adjustments_total) || 0;
    const adjLinkBadge = (!ticket.is_adjustment && adjCount > 0)
      ? ` <span class="badge badge-info" style="font-size:9px" title="التذكرة دي عليها ${adjCount} تذكرة تعديل بإجمالي ${fmtMoney(adjSum, { abbrev: false })}">+${adjCount} تعديل</span>`
      : '';

    return `
      <tr>
        <td>${i + 1}</td>
        <td><strong>${escapeHtml(ticketNo)}${adjBadge}${adjLinkBadge}</strong></td>
        <td>${escapeHtml(ticket.customer)}</td>
        <td>${escapeHtml(ticket.device)}</td>
        <td><span class="badge ${statusBadgeClass}">${statusLabel}</span></td>
        <td>${fmtMoney(ticket.total, { abbrev: false })}</td>
        <td style="color:var(--primary);">${fmtMoney(ticket.service_revenue || 0, { abbrev: false })}</td>
        <td>${(ticket.parts_revenue || 0) > 0 ? fmtMoney(ticket.parts_revenue, { abbrev: false }) : '<span style="color:var(--text-muted)">—</span>'}</td>
        <td style="color:var(--success);">${fmtMoney(ticket.paid, { abbrev: false })}</td>
        <td style="color:${ticket.remaining > 0 ? 'var(--warning)' : 'var(--success)'};">${fmtMoney(ticket.remaining, { abbrev: false })}</td>
        <td>${escapeHtml(ticket.payment_method)}</td>
        <td>${isLocked}</td>
        <td>${formatDate(ticket.created_at)}${ticket.delivered_at ? `<div style="font-size:10px;color:var(--success);margin-top:2px;">🚚 تسليم: ${formatDate(ticket.delivered_at)}</div>` : ''}</td>
        <td class="wh-col-actions">
          <span class="wh-row-actions">
            <button class="wh-row-btn" onclick="viewRepairTicket(${ticket.id})" title="عرض التذكرة" aria-label="عرض التذكرة"><i data-lucide="eye"></i></button>
            <button class="wh-row-btn" onclick="openRepairCostEdit(${ticket.id})" title="تعديل التكلفة" aria-label="تعديل التكلفة"><i data-lucide="pencil"></i></button>
            ${ticket.is_adjustment ? '' : `<button class="wh-row-btn" onclick="openAdjustmentModal(${ticket.id})" title="تذكرة تعديل (للتصحيح بعد التقفيل)" aria-label="تذكرة تعديل"><i data-lucide="file-plus"></i></button>`}
          </span>
        </td>
      </tr>
    `;
  }).join('');
}

// تذاكر حسب الفني - تجميع وإظهار عدد التذاكر وإجمالي الإيراد لكل فني
function renderRepairsByTechnician(tickets) {
  const container = document.getElementById('repairsByTechnicianBody');
  if (!container) return;

  if (!tickets || tickets.length === 0) {
    container.innerHTML = '<tr><td colspan="3" class="empty-state"><div class="empty-state-icon">👤</div><div>لا توجد تذاكر في الفترة المحددة</div></td></tr>';
    return;
  }

  const byTech = {};
  tickets.forEach(t => {
    const name = (t.assigned_tech_name || '').trim() || '— بدون فني —';
    if (!byTech[name]) {
      byTech[name] = { count: 0, revenue: 0 };
    }
    byTech[name].count += 1;
    byTech[name].revenue += parseFloat(t.total || t.total_cost || 0) || 0;
  });

  const rows = Object.entries(byTech)
    .sort((a, b) => b[1].count - a[1].count)
    .map(([name, data]) => `
      <tr>
        <td>${escapeHtml(name)}</td>
        <td><strong>${data.count}</strong></td>
        <td>${fmtMoney(data.revenue, { abbrev: false })}</td>
      </tr>
    `)
    .join('');

  container.innerHTML = rows;
}

// View repair ticket (opens repairs page if available)
function viewRepairTicket(ticketId) {
  try {
    // Try to navigate to repairs page
    if (window.location && window.location.pathname) {
      const basePath = window.location.pathname.replace(/\/reports\.html$/, '');
      window.location.href = `${basePath}/repairs.html#ticket-${ticketId}`;
    } else {
      showToast('غير متاح من التقارير حالياً', 'info');
    }
  } catch (error) {
    Logger.error('[REPORTS] Error opening repair ticket:', error);
    showToast('غير متاح من التقارير حالياً', 'info');
  }
}

// ═══════════════════════════════════════════════════════════════
// 🔧 تعديل تكلفة تذكرة الصيانة من التقرير
// ───────────────────────────────────────────────────────────────
// بيستخدم الراوت الموجود `PUT repairs/<id>/total_cost` — بحرّاسه:
// قفل اليوم، والحالة النهائية (مُسلَّمة/مرتجعة/ملغية = أدمن بس)،
// والإجمالي ماينزلش تحت المحصّل من العميل.
//
// **الدفعات مش هنا بقصد**: تغيير المدفوع مش تعديل رقم، ده تحصيل أو
// استرداد لازم يكتب قيده في الدفتر ويطلّع الفلوس من محفظة — وده مساره
// في صفحة الصيانة.
// ═══════════════════════════════════════════════════════════════
let _repairCostTicket = null;

function openRepairCostEdit(ticketId) {
  const t = (reportsData.repairs || []).find(x => Number(x.id) === Number(ticketId));
  if (!t) { showToast('التذكرة مش موجودة في الفترة المعروضة', 'warning'); return; }
  _repairCostTicket = t;

  const info = document.getElementById('repairCostTicketInfo');
  if (info) {
    info.innerHTML =
      `<div><b>${escapeHtml(t.ticket_no || ('#' + t.id))}</b> — ${escapeHtml(t.customer || '-')}</div>` +
      `<div style="color:var(--text-secondary)">${escapeHtml(t.device || '-')}</div>` +
      `<div style="margin-top:4px">المحصّل من العميل: <b>${fmtMoney(t.paid || 0, { abbrev: false })}</b></div>`;
  }
  // القيمة **قبل** الخصم — الحقل بيعدّل `total_cost` الخام
  const el = (id) => document.getElementById(id);
  if (el('repairCostTotal')) el('repairCostTotal').value = Number(t.total_cost || t.total || 0);
  if (el('repairCostDiscountType')) el('repairCostDiscountType').value = t.discount_type || '';
  if (el('repairCostDiscountValue')) el('repairCostDiscountValue').value = Number(t.discount_value || 0);
  // ⚠️ تنبيه استباقي: التذكرة في يوم مقفول ماليًا — الأدمن بيعدّي عليها
  //    (القفل مابينطبقش عليه) بس اللقطة المحفوظة مش هتتغيّر.
  const closedNote = el('repairCostClosedNote');
  if (closedNote) {
    if (t.is_financially_closed) {
      closedNote.style.display = '';
      closedNote.innerHTML =
        '🔒 التذكرة دي في <b>يوم مقفول ماليًا</b>. التعديل هيغيّر التذكرة بس ' +
        '<b>مش هيغيّر أرقام التقفيلة المحفوظة</b> — فالتقارير اللي بتقرا منها هتخالفها. ' +
        'للتصحيح بعد التقفيل الأنضف: اقفل ده واعمل <b>«تذكرة تعديل»</b> من زرار 📄 في نفس الصف.';
    } else {
      closedNote.style.display = 'none';
    }
  }
  updateRepairCostPreview();
  const modal = el('repairCostModal');
  if (modal) modal.style.display = 'flex';
}

function closeRepairCostModal() {
  const m = document.getElementById('repairCostModal');
  if (m) m.style.display = 'none';
  _repairCostTicket = null;
}

/** نفس معادلة السيرفر بالحرف — عشان المعاينة ما تخالفش النتيجة */
function repairCostFinal() {
  const total = parseFloat(document.getElementById('repairCostTotal')?.value) || 0;
  const type = document.getElementById('repairCostDiscountType')?.value || '';
  const val = parseFloat(document.getElementById('repairCostDiscountValue')?.value) || 0;
  let discount = 0;
  if (type === 'percentage' && val > 0) discount = total * Math.min(val, 100) / 100;
  else if (type === 'fixed' && val > 0) discount = Math.min(val, total);
  return { total, discount, final: Math.max(0, total - discount) };
}

function updateRepairCostPreview() {
  const { total, discount, final } = repairCostFinal();
  const paid = Number(_repairCostTicket?.paid || 0);
  const prev = document.getElementById('repairCostPreview');
  if (prev) {
    prev.innerHTML =
      `الإجمالي بعد الخصم: <span style="color:var(--primary)">${fmtMoney(final, { abbrev: false })}</span>` +
      (discount > 0 ? ` <span style="font-weight:600;color:var(--text-secondary)">(خصم ${fmtMoney(discount, { abbrev: false })})</span>` : '') +
      `<div style="font-weight:600;color:var(--text-secondary);margin-top:3px">المتبقي على العميل: ${fmtMoney(Math.max(0, final - paid), { abbrev: false })}</div>`;
  }
  // 🔴 نفس حارس السيرفر — بنقوله للمستخدم **قبل** ما يدوس حفظ
  const warn = document.getElementById('repairCostWarn');
  const btn = document.getElementById('repairCostSaveBtn');
  const below = final < paid - 0.005;
  if (warn) {
    warn.style.display = below ? '' : 'none';
    if (below) {
      warn.innerHTML =
        `الإجمالي الجديد أقل من المحصّل من العميل بـ<b>${fmtMoney(paid - final, { abbrev: false })}</b>. ` +
        'الفرق ده مستحق للعميل — سجّل <b>استرداد</b> من التذكرة في صفحة الصيانة بدل ما تنزّل الإجمالي، ' +
        'عشان الفلوس تخرج من المحفظة ويتسجّل ليها قيد.';
    }
  }
  if (btn) btn.disabled = below;
  return !below;
}

async function saveRepairCost() {
  if (!_repairCostTicket) return;
  if (!updateRepairCostPreview()) return;
  const { total } = repairCostFinal();
  const type = document.getElementById('repairCostDiscountType')?.value || null;
  const val = parseFloat(document.getElementById('repairCostDiscountValue')?.value) || 0;
  const btn = document.getElementById('repairCostSaveBtn');
  if (btn) btn.disabled = true;
  try {
    const res = await fetch(`elos-db://repairs/${_repairCostTicket.id}/total_cost`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ total_cost: total, discount_type: type || null, discount_value: type ? val : 0 }),
    });
    if (!res.ok) {
      // رسايل الحرّاس (قفل يوم · حالة نهائية · أقل من المحصّل) بتيجي مفهومة من السيرفر
      let msg = 'فشل حفظ التعديل';
      try { const e = await res.json(); msg = e.error || msg; } catch (_) {}
      showToast(msg, 'error');
      return;
    }
    let out = null; try { out = await res.json(); } catch (_) {}
    closeRepairCostModal();
    if (out && out.warning) {
      // ⚠️ الأدمن عدّل تذكرة في يوم مقفول — التعديل عدّى بس اللقطة المحفوظة
      //    مش هتتغيّر. لازم يعرف، مش يكتشف بعدين إن التقارير مختلفة.
      showToast(out.warning, 'warning', 9000);
    } else {
      showToast('تم تعديل تكلفة التذكرة', 'success');
    }
    await loadRepairsReport();
  } catch (e) {
    Logger.error('[REPORTS] Repair cost edit failed:', e);
    showToast('فشل حفظ التعديل: ' + e.message, 'error');
  } finally {
    if (btn) btn.disabled = false;
  }
}

// ═══════════════════════════════════════════════════════════════
// 🧾 تذكرة تعديل من التقرير — التصحيح بعد تقفيل اليوم
// ───────────────────────────────────────────────────────────────
// التقفيل بيجمّد لقطة أرقام اليوم (إيراد · تحصيل · صافي ربح)، فتعديل
// تذكرة جواه بيخلّي التذكرة تخالف اللقطة وكل تقرير بيقرا منها يبقى بيكدب.
// القاعدة: ماتعدّلش فترة مقفولة — سجّل التصحيح في الفترة المفتوحة.
//
// الراوت `POST repairs/<id>/create-adjustment` موجود (أدمن + سبب إلزامي)
// وبيعمل تذكرة `R-…-تN` مربوطة بالأصلية وبتشيل **الفرق** بس. كان موصول من
// صفحة الصيانة بس، والموظف اللي بيبص على التقرير كان بيقف على رسالة القفل.
// ═══════════════════════════════════════════════════════════════
const ADJUSTMENT_MIN_REASON = 20;
let _adjustmentTicket = null;

function openAdjustmentModal(ticketId) {
  const t = (reportsData.repairs || []).find(x => Number(x.id) === Number(ticketId));
  if (!t) { showToast('التذكرة مش موجودة في الفترة المعروضة', 'warning'); return; }
  if (t.is_adjustment) { showToast('دي تذكرة تعديل أصلاً — اعمل التعديل على التذكرة الأصلية', 'warning'); return; }
  _adjustmentTicket = t;

  const info = document.getElementById('adjustmentTicketInfo');
  if (info) {
    info.innerHTML =
      `<div><b>${escapeHtml(t.ticket_no || ('#' + t.id))}</b> — ${escapeHtml(t.customer || '-')}</div>` +
      `<div style="color:var(--text-secondary)">${escapeHtml(t.device || '-')}</div>` +
      `<div style="margin-top:4px">إجمالي الأصلية: <b>${fmtMoney(t.total || 0, { abbrev: false })}</b>` +
      (Number(t.adjustments_count) > 0
        ? ` · عليها ${t.adjustments_count} تعديل بـ${fmtMoney(t.adjustments_total || 0, { abbrev: false })}`
        : '') + '</div>';
  }
  const ta = document.getElementById('adjustmentReason');
  if (ta) ta.value = '';
  const errEl = document.getElementById('adjustmentErr');
  if (errEl) errEl.style.display = 'none';
  updateAdjustmentReasonCount();
  const m = document.getElementById('adjustmentModal');
  if (m) m.style.display = 'flex';
}

function closeAdjustmentModal() {
  const m = document.getElementById('adjustmentModal');
  if (m) m.style.display = 'none';
  _adjustmentTicket = null;
}

function updateAdjustmentReasonCount() {
  const len = (document.getElementById('adjustmentReason')?.value || '').trim().length;
  const el = document.getElementById('adjustmentReasonCount');
  const btn = document.getElementById('adjustmentSaveBtn');
  const okLen = len >= ADJUSTMENT_MIN_REASON;
  if (el) {
    el.textContent = okLen ? `${len} حرف` : `${len} / ${ADJUSTMENT_MIN_REASON} حرف`;
    el.style.color = okLen ? 'var(--success)' : 'var(--text-secondary)';
  }
  if (btn) btn.disabled = !okLen;
  return okLen;
}

async function createRepairAdjustment() {
  if (!_adjustmentTicket) return;
  if (!updateAdjustmentReasonCount()) return;
  const reason = (document.getElementById('adjustmentReason')?.value || '').trim();
  const btn = document.getElementById('adjustmentSaveBtn');
  const errEl = document.getElementById('adjustmentErr');
  if (btn) btn.disabled = true;
  try {
    const res = await fetch(`elos-db://repairs/${_adjustmentTicket.id}/create-adjustment`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ reason }),
    });
    if (!res.ok) {
      let msg = 'فشل إنشاء تذكرة التعديل';
      try { const e = await res.json(); msg = e.error || msg; } catch (_) {}
      if (errEl) { errEl.textContent = msg; errEl.style.display = ''; }
      return;
    }
    const out = await res.json();
    closeAdjustmentModal();
    showToast(`اتعملت تذكرة تعديل ${out.ticket_no || ''} — حدّد تكلفتها من الزرار ✏️`, 'success', 5000);
    await loadRepairsReport();
  } catch (e) {
    Logger.error('[REPORTS] Adjustment creation failed:', e);
    if (errEl) { errEl.textContent = 'فشل الإنشاء: ' + e.message; errEl.style.display = ''; }
  } finally {
    if (btn) btn.disabled = false;
  }
}

// Export repairs report
function exportRepairsReport() {
  try {
    const tickets = reportsData.repairs || [];
    if (tickets.length === 0) {
      showToast('لا توجد بيانات للتصدير', 'warning');
      return;
    }

    // Create CSV content
    // نفس أعمدة الجدول — التصدير اللي بيطلّع أرقام أقل من الشاشة بيخلّي
    // اللي بيراجع على إكسل يحسب بإيده تاني.
    const headers = ['رقم التذكرة', 'العميل', 'الجهاز', 'الحالة', 'الإجمالي',
                     'أجرة الصيانة', 'قطع الغيار', 'المدفوع', 'المتبقي', 'تاريخ الإنشاء'];
    const rows = tickets.map(t => [
      t.ticket_no || `#${t.id}`,
      t.customer || '-',
      t.device || '-',
      getRepairStatusLabel(t.status),
      t.total || 0,
      t.service_revenue || 0,
      t.parts_revenue || 0,
      t.paid || 0,
      t.remaining || 0,
      formatDate(t.created_at)
    ]);

    const csv = [headers.join(','), ...rows.map(r => r.join(','))].join('\n');
    const blob = new Blob(['\ufeff' + csv], { type: 'text/csv;charset=utf-8;' });
    const link = document.createElement('a');
    const url = URL.createObjectURL(blob);
    link.setAttribute('href', url);
    link.setAttribute('download', `repairs_report_${new Date().toISOString().split('T')[0]}.csv`);
    link.style.visibility = 'hidden';
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);

    showToast('تم تصدير التقرير بنجاح', 'success');
  } catch (error) {
    Logger.error('[REPORTS] Error exporting repairs report:', error);
    showToast('خطأ في تصدير التقرير', 'error');
  }
}

// ═══════════════════════════════════════════════════════════════
// 🛠️ UTILITY FUNCTIONS
// ═══════════════════════════════════════════════════════════════
function getStatusLabel(status) {
  const labels = { in_stock: 'متاح', sold: 'مباع', maintenance: 'صيانة', reserved: 'محجوز' };
  return labels[status] || status;
}

function getStatusBadge(status) {
  const badges = { in_stock: 'badge-success', sold: 'badge-info', maintenance: 'badge-warning', reserved: 'badge-purple' };
  return badges[status] || 'badge-info';
}

// ═══════════════════════════════════════════════════════════════

