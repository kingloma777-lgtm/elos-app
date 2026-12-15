// 💵 CASHFLOW REPORT
// ═══════════════════════════════════════════════════════════════
async function loadCashflowReport() {
  applyReportPeriodFilter('cashflow');
  const { dateFrom, dateTo } = getReportFilterDates('cashflow');
  await loadCashflowData(dateFrom, dateTo);
  const allTransactions = reportsData.cashflow || [];

  // ✅ تحميل المحافظ الفعلية
  await loadPaymentWalletsForReports();

  // Get wallet filter
  const walletFilter = document.getElementById('cashflowWalletFilter')?.value || 'all';

  // Filter transactions by wallet if needed
  const transactions = walletFilter === 'all'
    ? allTransactions
    : allTransactions.filter(t => t.wallet_type === walletFilter);

  // ✅ حساب أرصدة المحافظ المجمعة حسب النوع (cash, mobile_wallet, bank)
  // نحتاج لجلب الأرصدة من API بدلاً من حسابها من المعاملات (للدقة)
  let walletBalances = { cash: 0, mobile_wallet: 0, bank: 0 };

  // ✅ تعريف أنواع التدفقات (مطلوبة لاحقاً في الكود)
  const inflowTypes = ['deposit', 'sale', 'opening_balance'];
  const outflowTypes = ['withdraw', 'withdrawal', 'expense', 'purchase'];

  try {
    const safeRes = await fetch('elos-db://safe-balance');
    if (safeRes.ok) {
      const safeData = await safeRes.json();

      // ✅ دعم النظام الجديد: wallets array - جمع الأرصدة حسب النوع
      if (safeData.wallets && Array.isArray(safeData.wallets)) {
        // النظام الجديد: wallets as array - جمع الأرصدة حسب النوع
        safeData.wallets.forEach(w => {
          const balance = Number(w.balance || 0);
          if (w.type === 'cash') walletBalances.cash += balance;
          else if (w.type === 'mobile_wallet') walletBalances.mobile_wallet += balance;
          else if (w.type === 'bank') walletBalances.bank += balance;
        });
      }
      // ✅ دعم النظام القديم: wallets object (مجمعة حسب النوع)
      else if (safeData.wallets && typeof safeData.wallets === 'object') {
        walletBalances.cash = parseFloat(safeData.wallets.cash?.balance) || 0;
        walletBalances.mobile_wallet = parseFloat(safeData.wallets.mobile_wallet?.balance) || 0;
        walletBalances.bank = parseFloat(safeData.wallets.bank?.balance) || 0;
      }
    }
  } catch (e) {
    Logger.warn('[CASHFLOW] Could not fetch wallet balances, calculating from transactions:', e);
    // Fallback: حساب من المعاملات (للتوافق العكسي)
    allTransactions.forEach(t => {
      const wallet = t.wallet_type || 'cash';
      const amount = parseFloat(t.amount) || 0;
      // Handle internal transfers (sub_type = 'internal_transfer')
      if (t.sub_type === 'internal_transfer') {
        // Internal transfers: the type (withdrawal/deposit) already indicates the direction
        if (t.type === 'withdrawal') {
          walletBalances[wallet] = (walletBalances[wallet] || 0) - amount;
        } else if (t.type === 'deposit') {
          walletBalances[wallet] = (walletBalances[wallet] || 0) + amount;
        }
      } else if (inflowTypes.includes(t.type)) {
        walletBalances[wallet] = (walletBalances[wallet] || 0) + amount;
      } else if (outflowTypes.includes(t.type)) {
        walletBalances[wallet] = (walletBalances[wallet] || 0) - amount;
      }
    });
  }

  // Update wallet cards
  document.getElementById('cfWalletCash').textContent = fmtMoney(walletBalances.cash, { abbrev: false });
  document.getElementById('cfWalletMobile').textContent = fmtMoney(walletBalances.mobile_wallet, { abbrev: false });
  document.getElementById('cfWalletBank').textContent = fmtMoney(walletBalances.bank, { abbrev: false });
  const totalBalance = walletBalances.cash + walletBalances.mobile_wallet + walletBalances.bank;
  document.getElementById('cfWalletTotal').textContent = fmtMoney(totalBalance, { abbrev: false });

  // التدفقات الداخلة: إيداع + مبيعات + رصيد افتتاحي (استبعاد التحويلات الداخلية)
  const inflow = transactions.filter(t =>
    inflowTypes.includes(t.type) && t.sub_type !== 'internal_transfer'
  ).reduce((s, t) => s + (parseFloat(t.amount) || 0), 0);
  // التدفقات الخارجة: سحب + مصروفات + مشتريات (استبعاد التحويلات الداخلية)
  const outflow = transactions.filter(t =>
    outflowTypes.includes(t.type) && t.sub_type !== 'internal_transfer'
  ).reduce((s, t) => s + (parseFloat(t.amount) || 0), 0);
  const netFlow = inflow - outflow;

  // Get current balance based on filter
  const currentBalance = walletFilter === 'all' ? totalBalance : (walletBalances[walletFilter] || 0);

  // Calculate transfers (internal transfers have sub_type = 'internal_transfer')
  // Count only withdrawals to avoid double counting (each transfer = 1 withdraw + 1 deposit)
  const transfers = allTransactions.filter(t =>
    t.sub_type === 'internal_transfer' && t.type === 'withdrawal'
  );
  const transferCount = transfers.length;
  const transferTotal = transfers.reduce((s, t) => s + (parseFloat(t.amount) || 0), 0);

  // Stats
  document.getElementById('cashflowStats').innerHTML = `
    <div class="kpi-chip green">
      <div class="stat-header"><span class="stat-icon">📥</span></div>
      <div class="stat-label">التدفقات الداخلة</div>
      <div class="stat-value" style="color:var(--success)">${fmtMoney(inflow, { abbrev: false })}</div>
    </div>
    <div class="kpi-chip red">
      <div class="stat-header"><span class="stat-icon">📤</span></div>
      <div class="stat-label">التدفقات الخارجة</div>
      <div class="stat-value" style="color:var(--danger)">${fmtMoney(outflow, { abbrev: false })}</div>
    </div>
    <div class="kpi-chip ${netFlow >= 0 ? 'green' : 'red'}">
      <div class="stat-header"><span class="stat-icon">📊</span></div>
      <div class="stat-label">صافي التدفق</div>
      <div class="stat-value" style="color:${netFlow >= 0 ? 'var(--success)' : 'var(--danger)'}">${fmtMoney(netFlow, { abbrev: false })}</div>
    </div>
    <div class="kpi-chip cyan">
      <div class="stat-header"><span class="stat-icon">💰</span></div>
      <div class="stat-label">${walletFilter === 'all' ? 'إجمالي الرصيد' : 'رصيد المحفظة'}</div>
      <div class="stat-value">${fmtMoney(currentBalance, { abbrev: false })}</div>
    </div>
  `;

  // Summary
  document.getElementById('cashInflow').textContent = fmtMoney(inflow, { abbrev: false });
  document.getElementById('cashOutflow').textContent = fmtMoney(outflow, { abbrev: false });
  document.getElementById('netCashflow').textContent = fmtMoney(netFlow, { abbrev: false });
  document.getElementById('currentBalance').textContent = fmtMoney(currentBalance, { abbrev: false });
  document.getElementById('cfTransferCount').textContent = transferCount;
  document.getElementById('cfTransferTotal').textContent = fmtMoney(transferTotal, { abbrev: false });

  // Chart
  createCashflowChart(allTransactions, walletFilter);

  // Table
  renderCashflowTable(transactions);
}

function createCashflowChart(transactions, walletFilter = 'all') {
  const ctx = document.getElementById('cashflowTrendChart');
  if (!ctx) return;

  if (charts.cashflowTrend) charts.cashflowTrend.destroy();

  // Group transactions by date and calculate daily balances per wallet
  const dailyData = {};
  const walletBalances = { cash: 0, mobile_wallet: 0, bank: 0 };
  const inflowTypes = ['deposit', 'sale', 'opening_balance'];
  const outflowTypes = ['withdraw', 'withdrawal', 'expense', 'purchase'];

  transactions.forEach(t => {
    const date = (t.date || t.created_at || '').split(' ')[0].split('T')[0];
    if (!date) return;

    const wallet = t.wallet_type || 'cash';
    const amount = parseFloat(t.amount) || 0;

    // Handle internal transfers (sub_type = 'internal_transfer')
    if (t.sub_type === 'internal_transfer') {
      // Internal transfers: withdrawal from source, deposit to target
      // The balance change is already handled by type (withdrawal/deposit)
      if (t.type === 'withdrawal') {
        walletBalances[wallet] -= amount;
      } else if (t.type === 'deposit') {
        walletBalances[wallet] += amount;
      }
    } else if (inflowTypes.includes(t.type)) {
      walletBalances[wallet] += amount;
    } else if (outflowTypes.includes(t.type)) {
      walletBalances[wallet] -= amount;
    }

    dailyData[date] = {
      cash: walletBalances.cash,
      mobile_wallet: walletBalances.mobile_wallet,
      bank: walletBalances.bank,
      total: walletBalances.cash + walletBalances.mobile_wallet + walletBalances.bank
    };
  });

  const dates = Object.keys(dailyData).sort().slice(-30);
  const datasets = [];

  if (walletFilter === 'all') {
    // Show all wallets
    datasets.push({
      label: 'كاش سائل',
      data: dates.map(d => dailyData[d]?.cash || 0),
      borderColor: '#22c55e',
      backgroundColor: 'rgba(34,197,94,0.1)',
      tension: 0.4,
      fill: false
    });
    datasets.push({
      label: 'محفظة إلكترونية',
      data: dates.map(d => dailyData[d]?.mobile_wallet || 0),
      borderColor: '#a855f7',
      backgroundColor: 'rgba(168,85,247,0.1)',
      tension: 0.4,
      fill: false
    });
    datasets.push({
      label: 'حساب بنكي',
      data: dates.map(d => dailyData[d]?.bank || 0),
      borderColor: '#3b82f6',
      backgroundColor: 'rgba(59,130,246,0.1)',
      tension: 0.4,
      fill: false
    });
    datasets.push({
      label: 'الإجمالي',
      data: dates.map(d => dailyData[d]?.total || 0),
      borderColor: '#06b6d4',
      backgroundColor: 'rgba(6,182,212,0.1)',
      tension: 0.4,
      fill: true,
      borderDash: [5, 5]
    });
  } else {
    // Show single wallet
    const walletLabels = {
      cash: 'كاش سائل',
      mobile_wallet: 'محفظة إلكترونية',
      bank: 'حساب بنكي'
    };
    const walletColors = {
      cash: '#22c55e',
      mobile_wallet: '#a855f7',
      bank: '#3b82f6'
    };
    datasets.push({
      label: walletLabels[walletFilter] || walletFilter,
      data: dates.map(d => dailyData[d]?.[walletFilter] || 0),
      borderColor: walletColors[walletFilter] || '#3b82f6',
      backgroundColor: `${walletColors[walletFilter] || '#3b82f6'}20`,
      tension: 0.4,
      fill: true
    });
  }

  charts.cashflowTrend = new Chart(ctx, {
    type: 'line',
    data: {
      labels: dates.map(d => formatShortDate(d)),
      datasets: datasets
    },
    options: getChartOptions()
  });
}

// ✅ تحميل المحافظ الفعلية (للتقارير)
async function loadPaymentWalletsForReports() {
  if (paymentWallets.length > 0) return paymentWallets;
  try {
    const res = await fetch('elos-db://payment-wallets?active_only=true');
    if (res.ok) {
      paymentWallets = await res.json();
    }
    return paymentWallets;
  } catch (error) {
    Logger.error('Failed to load payment wallets:', error);
    return [];
  }
}

function renderCashflowTable(transactions) {
  const container = document.getElementById('cashflowTableBody');

  if (!transactions.length) {
    container.innerHTML = '<tr><td colspan="7" class="empty-state">لا توجد حركات</td></tr>';
    return;
  }

  const typeLabels = {
    deposit: 'إيداع',
    withdraw: 'سحب',
    withdrawal: 'سحب',
    sale: 'مبيعات',
    purchase: 'مشتريات',
    expense: 'مصروفات',
    transfer: 'تحويل',
    internal_transfer: 'تحويل داخلي',
    opening_balance: 'رصيد افتتاحي'
  };

  // ✅ للتوافق العكسي (عند عدم وجود wallet_id)
  const walletLabels = {
    cash: '💵 كاش سائل',
    mobile_wallet: '📱 محفظة إلكترونية',
    bank: '🏦 حساب بنكي'
  };

  const isInflow = (type) => ['deposit', 'sale', 'opening_balance'].includes(type);
  const isTransfer = (type) => ['transfer', 'internal_transfer'].includes(type);

  container.innerHTML = transactions.slice(-50).reverse().map((t, i) => {
    const walletType = t.wallet_type || 'cash';
    let walletDisplay = walletLabels[walletType] || walletType;

    // ✅ جلب اسم المحفظة الفعلية إذا كان wallet_id موجوداً
    if (t.wallet_id && paymentWallets.length > 0) {
      const wallet = paymentWallets.find(w => w.id == t.wallet_id);
      if (wallet) {
        const walletIcon = walletType === 'cash' ? '💵' : walletType === 'mobile_wallet' ? '📱' : '🏦';
        walletDisplay = `${walletIcon} ${escapeHtml(wallet.name)}`;
      }
    }

    // For transfers, show source → target
    if (isTransfer(t.type) && t.target_wallet) {
      let targetDisplay = walletLabels[t.target_wallet] || t.target_wallet;
      // ✅ جلب اسم المحفظة الهدف إذا كان target_wallet_id موجوداً
      // (ملاحظة: target_wallet_id غير متوفر حالياً في البيانات، لكن نضيف الدعم للمستقبل)
      walletDisplay = `${walletDisplay} → ${targetDisplay}`;
    }

    return `
    <tr>
      <td>${i + 1}</td>
      <td>${formatDate(t.date || t.created_at)}</td>
      <td style="font-size: 12px;">${walletDisplay}</td>
      <td><span class="badge ${isInflow(t.type) ? 'badge-success' : isTransfer(t.type) ? 'badge-info' : 'badge-danger'}">${typeLabels[t.type] || t.type}</span></td>
      <td>${escapeHtml(t.description || t.notes || '-')}</td>
      <td style="color:${isInflow(t.type) ? 'var(--success)' : isTransfer(t.type) ? 'var(--info)' : 'var(--danger)'}">
        ${isInflow(t.type) ? '+' : isTransfer(t.type) ? '↔' : '-'}${fmtMoney(t.amount, { abbrev: false })}
      </td>
      <td><strong>${fmtMoney(t.balance, { abbrev: false })}</strong></td>
    </tr>
  `;
  }).join('');
}

// ═══════════════════════════════════════════════════════════════
// 💎 CAPITAL REPORT - تقرير رأس المال
// ═══════════════════════════════════════════════════════════════
async function loadCapitalReport() {
  Logger.log('[REPORTS] Loading capital report...');

  try {
    // مخزونات رأس المال: summaries server-side بدل نقل الجداول كاملة.
    let devicesCount = 0, devicesCost = 0;
    let accessoriesCount = 0, accessoriesCost = 0;
    let repairPartsCount = 0, repairPartsCost = 0;
    try {
      const [devicesRes, accessoriesRes, repairPartsRes] = await Promise.all([
        fetch('elos-db://inventory-stats'),
        fetch('elos-db://accessories?report_summary=true'),
        fetch('elos-db://repair-parts?capital_summary=true')
      ]);
      if (devicesRes.ok) { const data = await devicesRes.json(); devicesCount = Number(data.count) || 0; devicesCost = Number(data.totalCost) || 0; }
      if (accessoriesRes.ok) { const data = await accessoriesRes.json(); accessoriesCount = Number(data.totalQty) || 0; accessoriesCost = Number(data.capitalCost) || 0; }
      if (repairPartsRes.ok) { const data = await repairPartsRes.json(); repairPartsCount = Number(data.totalQty) || 0; repairPartsCost = Number(data.totalCost) || 0; }
    } catch (e) { Logger.warn('[CAPITAL] Could not fetch inventory summaries:', e); }
    // 2.6 تحميل بيانات المخازن التخزينية (Storage Warehouses)
    // ملاحظة: مخزن الأصول الثابتة (type='fixed_assets') is_storage_only=1 برضو،
    // فنستبعده هنا عشان مايتعدّش، ونعرضه في سطر منفصل (2.7) — والمجموع واحد.
    let storageWarehousesCount = 0;
    let storageWarehousesValue = 0;
    let fixedAssetsCount = 0;
    let fixedAssetsValue = 0;
    try {
      const warehousesRes = await fetch('elos-db://warehouses');
      if (warehousesRes.ok) {
        const warehousesData = await warehousesRes.json();
        const warehouses = warehousesData.warehouses || [];
        // مخازن التخزين (ما عدا الأصول الثابتة)
        const storageWarehouses = warehouses.filter(w => (w.is_storage_only || w.type === 'storage') && w.type !== 'fixed_assets');
        storageWarehousesCount = storageWarehouses.length;
        storageWarehousesValue = storageWarehouses.reduce((sum, w) => sum + (parseFloat(w.total_value) || 0), 0);
        Logger.log('[CAPITAL] Storage warehouses:', storageWarehousesCount, 'Value:', storageWarehousesValue);

        // 2.7 الأصول الثابتة (سطر منفصل في رأس المال)
        const fixedAssetsWarehouses = warehouses.filter(w => w.type === 'fixed_assets');
        fixedAssetsCount = fixedAssetsWarehouses.reduce((sum, w) => sum + (parseInt(w.items_count) || 0), 0);
        fixedAssetsValue = fixedAssetsWarehouses.reduce((sum, w) => sum + (parseFloat(w.total_value) || 0), 0);
        Logger.log('[CAPITAL] Fixed assets:', fixedAssetsCount, 'Value:', fixedAssetsValue);
      }
    } catch (e) {
      Logger.warn('[CAPITAL] Could not fetch storage warehouses:', e);
    }

    // 3. جلب رصيد درج الكاش
    let cashDrawerBalance = 0;
    try {
      const cashRes = await fetch('elos-db://cash-balance');
      if (cashRes.ok) {
        const cashData = await cashRes.json();
        cashDrawerBalance = parseFloat(cashData.balance) || 0;
      }
    } catch (e) {
      Logger.warn('[CAPITAL] Could not fetch cash drawer balance:', e);
    }

    // 4. جلب رصيد الخزينة بالمحافظ (الأرقام المجمعة حسب النوع)
    let safeBalance = 0;
    let walletCash = 0;
    let walletMobile = 0;
    let walletBank = 0;
    try {
      const safeRes = await fetch('elos-db://safe-balance');
      if (safeRes.ok) {
        const safeData = await safeRes.json();
        safeBalance = parseFloat(safeData.balance) || 0;

        // ✅ دعم النظام الجديد: wallets array - جمع الأرصدة حسب النوع
        if (safeData.wallets && Array.isArray(safeData.wallets)) {
          // النظام الجديد: wallets as array - جمع الأرصدة حسب النوع
          safeData.wallets.forEach(w => {
            const balance = Number(w.balance || 0);
            if (w.type === 'cash') walletCash += balance;
            else if (w.type === 'mobile_wallet') walletMobile += balance;
            else if (w.type === 'bank') walletBank += balance;
          });
        }
        // ✅ دعم النظام القديم: wallets object (مجمعة حسب النوع)
        else if (safeData.wallets && typeof safeData.wallets === 'object') {
          walletCash = parseFloat(safeData.wallets.cash?.balance) || 0;
          walletMobile = parseFloat(safeData.wallets.mobile_wallet?.balance) || 0;
          walletBank = parseFloat(safeData.wallets.bank?.balance) || 0;
        }
      }
    } catch (e) {
      Logger.warn('[CAPITAL] Could not fetch safe balance:', e);
    }

    const totalCash = cashDrawerBalance + safeBalance;

    // 5-6. الذمم من المصدر الكانوني؛ القائمتان capped إلى أعلى 50 في الراوت.
    let receivables = 0, payables = 0;
    let debtors = [], creditors = [];
    let debtorsCount = 0, creditorsCount = 0;
    try {
      const accountsRes = await fetch('elos-db://general-accounts-summary');
      if (accountsRes.ok) {
        const accounts = await accountsRes.json();
        receivables = Number(accounts.summary?.totalClientsBalance) || 0;
        payables = Number(accounts.summary?.totalSuppliersBalance) || 0;
        debtorsCount = Number(accounts.summary?.debtorsCount) || 0;
        creditorsCount = Number(accounts.summary?.creditorsCount) || 0;
        debtors = (accounts.clients || []).filter(c => (Number(c.balance) || 0) > 0);
        creditors = (accounts.suppliers || []).filter(s => (Number(s.balance) || 0) > 0);
      }
    } catch (e) { Logger.warn('[CAPITAL] Could not fetch canonical account balances:', e); }
    // 7. جلب القروض والسلف المستلمة (ديون علينا)
    // القروض = إيداعات من نوع loan_received - سداد قروض
    let loansReceived = 0;
    let loanPayments = 0;
    let loansCount = 0;
    try {
      {
        // كل الصفحات — النداء غير المرقّم بيقصّ على آخر 1000 صف
        const transactions = await fetchAllSafeTransactions();

        // القروض المستلمة (إيداعات من نوع loan_received)
        const loanDeposits = transactions.filter(t =>
          t.type === 'deposit' && t.sub_type === 'loan_received'
        );
        loansReceived = loanDeposits.reduce((sum, t) => sum + (parseFloat(t.amount) || 0), 0);
        loansCount = loanDeposits.length;

        // سداد القروض (سحوبات من نوع loan_payment)
        const loanPaymentTx = transactions.filter(t =>
          t.type === 'withdrawal' && t.sub_type === 'loan_payment'
        );
        loanPayments = loanPaymentTx.reduce((sum, t) => sum + (parseFloat(t.amount) || 0), 0);
      }
    } catch (e) {
      Logger.warn('[CAPITAL] Could not fetch loans:', e);
    }

    // صافي القروض (المستلم - المسدد)
    const netLoans = loansReceived - loanPayments;

    // حساب إجمالي الأصول (شامل المخازن التخزينية + قطع الغيار + الأصول الثابتة)
    const totalAssets = devicesCost + accessoriesCost + repairPartsCost + storageWarehousesValue + fixedAssetsValue + totalCash + receivables;

    // حساب إجمالي الالتزامات (ذمم الموردين + القروض)
    const totalLiabilities = payables + netLoans;

    // حساب رأس المال الصافي (الأصول - الالتزامات)
    const netCapital = totalAssets - totalLiabilities;

    // تحديث الواجهة
    document.getElementById('capitalTotal').textContent = fmtMoney(totalAssets, { abbrev: false });
    document.getElementById('capitalDevicesCount').textContent = devicesCount;
    document.getElementById('capitalDevicesCost').textContent = fmtMoney(devicesCost, { abbrev: false });
    document.getElementById('capitalAccessoriesCount').textContent = accessoriesCount;
    document.getElementById('capitalAccessoriesCost').textContent = fmtMoney(accessoriesCost, { abbrev: false });

    // مخزن قطع الغيار
    const rpCountEl = document.getElementById('capitalRepairPartsCount');
    const rpCostEl = document.getElementById('capitalRepairPartsCost');
    if (rpCountEl) rpCountEl.textContent = repairPartsCount;
    if (rpCostEl) rpCostEl.textContent = fmtMoney(repairPartsCost, { abbrev: false });

    // المخازن التخزينية
    const storageCountEl = document.getElementById('capitalStorageCount');
    const storageValueEl = document.getElementById('capitalStorageValue');
    if (storageCountEl) storageCountEl.textContent = storageWarehousesCount;
    if (storageValueEl) storageValueEl.textContent = fmtMoney(storageWarehousesValue, { abbrev: false });

    // 🏛️ الأصول الثابتة
    const fixedAssetsCountEl = document.getElementById('capitalFixedAssetsCount');
    const fixedAssetsValueEl = document.getElementById('capitalFixedAssetsValue');
    if (fixedAssetsCountEl) fixedAssetsCountEl.textContent = fixedAssetsCount;
    if (fixedAssetsValueEl) fixedAssetsValueEl.textContent = fmtMoney(fixedAssetsValue, { abbrev: false });

    document.getElementById('capitalCashDrawer').textContent = fmtMoney(cashDrawerBalance, { abbrev: false });

    // ✅ عرض أرصدة المحافظ المجمعة حسب النوع (cash, mobile_wallet, bank)
    // إخفاء container المحافظ الفردية (لا نحتاجه في تقرير رأس المال)
    const walletsContainer = document.getElementById('capitalWalletsContainer');
    if (walletsContainer) walletsContainer.style.display = 'none';

    // عرض المحافظ المجمعة حسب النوع
    const walletCashEl = document.getElementById('capitalWalletCash');
    const walletMobileEl = document.getElementById('capitalWalletMobile');
    const walletBankEl = document.getElementById('capitalWalletBank');
    if (walletCashEl) {
      walletCashEl.textContent = fmtMoney(walletCash, { abbrev: false });
      walletCashEl.closest('.summary-row')?.style.setProperty('display', 'flex', 'important');
    }
    if (walletMobileEl) {
      walletMobileEl.textContent = fmtMoney(walletMobile, { abbrev: false });
      walletMobileEl.closest('.summary-row')?.style.setProperty('display', 'flex', 'important');
    }
    if (walletBankEl) {
      walletBankEl.textContent = fmtMoney(walletBank, { abbrev: false });
      walletBankEl.closest('.summary-row')?.style.setProperty('display', 'flex', 'important');
    }

    document.getElementById('capitalSafeBalance').textContent = fmtMoney(safeBalance, { abbrev: false });
    document.getElementById('capitalTotalCash').textContent = fmtMoney(totalCash, { abbrev: false });
    document.getElementById('capitalDebtorsCount').textContent = debtorsCount;
    document.getElementById('capitalReceivables').textContent = fmtMoney(receivables, { abbrev: false });

    // الذمم الدائنة
    document.getElementById('capitalCreditorsCount').textContent = creditorsCount;
    document.getElementById('capitalPayables').textContent = fmtMoney(payables, { abbrev: false });

    // القروض والسلف
    const loansCountEl = document.getElementById('capitalLoansCount');
    const loansTotalEl = document.getElementById('capitalLoansTotal');
    if (loansCountEl) loansCountEl.textContent = loansCount;
    if (loansTotalEl) loansTotalEl.textContent = fmtMoney(netLoans, { abbrev: false });

    // رأس المال الصافي
    const netCapitalEl = document.getElementById('capitalNetTotal');
    if (netCapitalEl) {
      netCapitalEl.textContent = fmtMoney(netCapital, { abbrev: false });
      // تغيير اللون حسب القيمة
      if (netCapital < 0) {
        netCapitalEl.style.color = 'var(--danger)';
      } else {
        netCapitalEl.style.color = 'var(--success)';
      }
    }

    // رسم الـ Charts (شامل المخازن التخزينية + قطع الغيار)
    createCapitalCharts(devicesCost, accessoriesCost, repairPartsCost, storageWarehousesValue, totalCash, receivables, payables, netLoans);

    // عرض جدول الذمم المدينة
    renderDebtorsTable(debtors);
    const debtorsCap = document.getElementById('debtorsTableCap');
    if (debtorsCap) debtorsCap.textContent = `معروض ${debtors.length} من إجمالي ${debtorsCount}`;

    // عرض جدول الذمم الدائنة
    renderCreditorsTable(creditors);
    const creditorsCap = document.getElementById('creditorsTableCap');
    if (creditorsCap) creditorsCap.textContent = `معروض ${creditors.length} من إجمالي ${creditorsCount}`;

    Logger.log('[REPORTS] Capital report loaded successfully');

  } catch (error) {
    Logger.error('[REPORTS] Error loading capital report:', error);
    showToast('خطأ في تحميل تقرير رأس المال', 'error');
  }
}

function createCapitalCharts(devicesCost, accessoriesCost, repairPartsCost, storageValue, totalCash, receivables, payables = 0, loans = 0) {
  // Chart توزيع رأس المال (الأصول فقط)
  const distCtx = document.getElementById('capitalDistChart');
  if (distCtx) {
    if (charts.capitalDist) charts.capitalDist.destroy();

    // تضمين المخازن التخزينية + قطع الغيار في الـ Chart
    const labels = ['مخزون الأجهزة', 'مخزون الإكسسوارات', 'قطع الغيار', 'المخازن التخزينية', 'النقدية', 'الذمم المدينة'];
    const data = [devicesCost, accessoriesCost, repairPartsCost, storageValue, totalCash, receivables];
    const colors = ['#3b82f6', '#a855f7', '#f97316', '#ec4899', '#10b981', '#f59e0b'];

    charts.capitalDist = new Chart(distCtx, {
      type: 'doughnut',
      data: {
        labels: labels,
        datasets: [{
          data: data,
          backgroundColor: colors,
          borderWidth: 0
        }]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: {
          legend: { position: 'bottom', labels: { color: '#8b93a6', padding: 15 } },
          tooltip: {
            callbacks: {
              label: (ctx) => `${ctx.label}: ${fmtMoney(ctx.raw, { abbrev: false })}`
            }
          }
        }
      }
    });
  }

  // Chart مقارنة الأصول والالتزامات
  const trendCtx = document.getElementById('capitalTrendChart');
  if (trendCtx) {
    if (charts.capitalTrend) charts.capitalTrend.destroy();

    const totalAssets = devicesCost + accessoriesCost + repairPartsCost + totalCash + receivables;
    const totalLiabilities = payables + loans;
    const netCapital = totalAssets - totalLiabilities;

    charts.capitalTrend = new Chart(trendCtx, {
      type: 'bar',
      data: {
        labels: ['الأجهزة', 'الإكسسوارات', 'قطع الغيار', 'النقدية', 'الذمم المدينة', 'ذمم الموردين', 'القروض', 'رأس المال الصافي'],
        datasets: [{
          label: 'القيمة (ج.م)',
          data: [devicesCost, accessoriesCost, repairPartsCost, totalCash, receivables, -payables, -loans, netCapital],
          backgroundColor: [
            '#3b82f6', // أجهزة - أزرق
            '#a855f7', // إكسسوارات - بنفسجي
            '#f97316', // قطع غيار - برتقالي
            '#10b981', // نقدية - أخضر
            '#f59e0b', // ذمم مدينة - أصفر
            '#ef4444', // ذمم دائنة - أحمر
            '#dc2626', // قروض - أحمر غامق
            netCapital >= 0 ? '#22c55e' : '#ef4444' // رأس المال الصافي
          ],
          borderRadius: 8
        }]
      },
      options: getBarChartOptions()
    });
  }
}

function renderDebtorsTable(debtors) {
  const container = document.getElementById('debtorsTableBody');
  const countEl = document.getElementById('debtorsTableCount');

  if (countEl) countEl.textContent = `${debtors.length} عميل`;

  if (!debtors.length) {
    container.innerHTML = '<tr><td colspan="5" class="empty-state">لا توجد ذمم مدينة</td></tr>';
    return;
  }

  // ترتيب حسب المبلغ المستحق (الأكبر أولاً)
  debtors.sort((a, b) => (parseFloat(b.balance) || 0) - (parseFloat(a.balance) || 0));

  container.innerHTML = debtors.map((c, i) => `
    <tr>
      <td>${i + 1}</td>
      <td><strong>${escapeHtml(c.name || '-')}</strong></td>
      <td>${escapeHtml(c.phone || '-')}</td>
      <td style="color: var(--success); font-weight: 700;">${fmtMoney(c.balance, { abbrev: false })}</td>
      <td>${formatDate(c.last_transaction || c.updated_at)}</td>
    </tr>
  `).join('');
}

function renderCreditorsTable(creditors) {
  const container = document.getElementById('creditorsTableBody');
  const countEl = document.getElementById('creditorsTableCount');

  if (countEl) countEl.textContent = `${creditors.length} مورد`;

  if (!container) return;

  if (!creditors.length) {
    container.innerHTML = '<tr><td colspan="5" class="empty-state">لا توجد ذمم دائنة</td></tr>';
    return;
  }

  // ترتيب حسب المبلغ المستحق (الأكبر أولاً)
  creditors.sort((a, b) => (parseFloat(b.balance) || 0) - (parseFloat(a.balance) || 0));

  container.innerHTML = creditors.map((s, i) => `
    <tr>
      <td>${i + 1}</td>
      <td><strong>${escapeHtml(s.name || '-')}</strong></td>
      <td>${escapeHtml(s.phone || '-')}</td>
      <td style="color: var(--danger); font-weight: 700;">${fmtMoney(s.balance, { abbrev: false })}</td>
      <td>${formatDate(s.last_transaction || s.updated_at)}</td>
    </tr>
  `).join('');
}

function exportCapitalReport() {
  const devices = (reportsData.devices || []).filter(d => d.status === 'in_stock');
  const accessories = reportsData.accessories || [];

  const totalCash = parseFloat(document.getElementById('capitalTotalCash')?.textContent?.replace(/[^\d.-]/g, '') || 0);
  const receivables = parseFloat(document.getElementById('capitalReceivables')?.textContent?.replace(/[^\d.-]/g, '') || 0);
  const payables = parseFloat(document.getElementById('capitalPayables')?.textContent?.replace(/[^\d.-]/g, '') || 0);
  const devicesCost = devices.reduce((s, d) => s + (parseFloat(d.purchase_cost) || 0), 0);
  const accessoriesCost = accessories.reduce((s, a) => s + ((parseInt(a.quantity) || 0) * (parseFloat(a.purchase_price) || 0)), 0);
  const repairPartsCostVal = parseFloat(document.getElementById('capitalRepairPartsCost')?.textContent?.replace(/[^\d.-]/g, '') || 0);
  const totalAssets = devicesCost + accessoriesCost + repairPartsCostVal + totalCash + receivables;
  const netCapital = totalAssets - payables;

  const data = [
    { 'البند': '=== الأصول ===', 'العدد': '', 'القيمة': '' },
    { 'البند': 'مخزون الأجهزة', 'العدد': devices.length, 'القيمة': devicesCost },
    { 'البند': 'مخزون الإكسسوارات', 'العدد': accessories.reduce((s, a) => s + (parseInt(a.quantity) || 0), 0), 'القيمة': accessoriesCost },
    { 'البند': 'مخزن قطع الغيار', 'العدد': document.getElementById('capitalRepairPartsCount')?.textContent || 0, 'القيمة': repairPartsCostVal },
    { 'البند': 'النقدية', 'العدد': '-', 'القيمة': totalCash },
    { 'البند': 'الذمم المدينة', 'العدد': '-', 'القيمة': receivables },
    { 'البند': 'إجمالي الأصول', 'العدد': '', 'القيمة': totalAssets },
    { 'البند': '', 'العدد': '', 'القيمة': '' },
    { 'البند': '=== الالتزامات ===', 'العدد': '', 'القيمة': '' },
    { 'البند': 'الذمم الدائنة (للموردين)', 'العدد': '-', 'القيمة': payables },
    { 'البند': '', 'العدد': '', 'القيمة': '' },
    { 'البند': '=== رأس المال الصافي ===', 'العدد': '', 'القيمة': netCapital }
  ];

  exportToCSV(data, 'capital_report.csv');
}

// ═══════════════════════════════════════════════════════════════
// 📊 PROFITS REPORT - تقرير الأرباح والخسائر
// ═══════════════════════════════════════════════════════════════
// ═══════════════════════════════════════════════════════════════
// 📊 ملخص الأرباح لفترة — مستقل عن reportsData (لمقارنة الفترات)
// يعكس نفس معادلات loadProfitsReport بالضبط، لكن بجلب بياناته الخاص
// حتى لا يمسّ أرقام الفترة الحالية المعروضة. يُستخدم للفترة السابقة فقط.
// ═══════════════════════════════════════════════════════════════
// 📈 قائمة الدخل من السيرفر — **المصدر الواحد** (profit-statement = computeProfitStatement
//    في db.js، نفس الرئيسية والحسابات العامة). قبل كده كانت بتتحسب هنا في الكلاينت
//    وبتخصم تلف قطع الصيانة مرتين (repairs/kpis.parts_cost فيه damaged أصلاً).
function profitStatementRange(dateFrom, dateTo) {
  const pad = (n) => String(n).padStart(2, '0');
  const d = new Date();
  const today = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  return { from: dateFrom || '2000-01-01', to: dateTo || today };
}
async function fetchProfitStatement(dateFrom, dateTo) {
  const r = profitStatementRange(dateFrom, dateTo);
  const res = await fetch(`elos-db://profit-statement?from=${r.from}&to=${r.to}`);
  if (!res.ok) throw new Error('profit-statement ' + res.status);
  return res.json();
}

async function computeProfitSummary(dateFrom, dateTo, allDevices) {
  const ps = await fetchProfitStatement(dateFrom, dateTo);
  const c = ps.categories || {};
  const v = (k, f) => Number(c[k] && c[k][f]) || 0;
  // بنود المصروفات (للتفصيل بس — الإجمالي من السيرفر)
  let expenseRows = [];
  try {
    const getDatePart = (str) => (str || '').split('T')[0].split(' ')[0];
    const cashflow = await fetchAllSafeTransactions(dateFrom, dateTo);
    expenseRows = cashflow.filter(t => {
      const txDate = getDatePart(t.created_at);
      return (!dateFrom || txDate >= dateFrom) && (!dateTo || txDate <= dateTo) && reportIsProfitExpenseTx(t);
    }).map(t => ({ label: t.description || t.category || 'مصروف تشغيلي', value: parseFloat(t.amount) || 0, date: getDatePart(t.created_at) }));
  } catch (e) {}
  // أجهزة تالفة + إكسسوار وقطع غيار تالفة (نفس خصم السيرفر من الصافي)
  const scrappedLoss = Number(ps.damaged && ps.damaged.scrapped_devices) || 0;
  const stockItemsLoss = Number(ps.damaged && ps.damaged.stock_items) || 0;
  const totalDamagedLoss = scrappedLoss + stockItemsLoss;
  return {
    totalRevenue: ps.total_revenue, totalCOGS: ps.total_cogs, grossProfit: ps.gross_profit,
    operatingExpenses: ps.operating_expenses, totalDamagedLoss, netProfit: ps.net_profit, profitMargin: ps.margin,
    breakdown: {
      revenue: [
        { label: 'مبيعات الأجهزة', value: v('devices', 'revenue') },
        { label: 'مبيعات الإكسسوارات', value: v('accessories', 'revenue') },
        { label: 'مبيعات قطع الغيار', value: v('repair_parts', 'revenue') },
        { label: 'إيراد الصيانة', value: v('repairs', 'revenue') },
        { label: 'عمولات التحويل', value: v('transfers', 'revenue') },
        { label: 'إيرادات خارجية', value: v('other_revenue', 'revenue') },
        { label: 'أرباح يدوية', value: v('manual_profit', 'revenue') }
      ],
      cogs: [
        { label: 'تكلفة الأجهزة المباعة', value: v('devices', 'cost') },
        { label: 'تكلفة الإكسسوارات المباعة', value: v('accessories', 'cost') },
        { label: 'تكلفة قطع الغيار المباعة', value: v('repair_parts', 'cost') },
        { label: 'تكلفة قطع الصيانة', value: v('repairs', 'cost') }
      ],
      expenses: expenseRows,
      damaged: [
        { label: 'الأجهزة التالفة', value: scrappedLoss },
        { label: 'إكسسوار وقطع غيار تالفة', value: stockItemsLoss }
      ]
    },
    statement: ps
  };
}

// عرض مقارنة قائمة الدخل مع الفترة السابقة (إضافة آمنة — تختفي عند الفشل)
function renderPnLComparison(cur, prev) {
  const box = document.getElementById('pnlComparisonBox');
  if (!box) return;
  if (!cur || !prev) { box.style.display = 'none'; return; }
  const rows = [
    { label: '💰 الإيراد', c: cur.totalRevenue, p: prev.totalRevenue, pct: false },
    { label: '📈 مجمل الربح', c: cur.grossProfit, p: prev.grossProfit, pct: false },
    { label: '✅ صافي الربح', c: cur.netProfit, p: prev.netProfit, pct: false },
    { label: '📊 هامش الربح', c: cur.profitMargin, p: prev.profitMargin, pct: true }
  ];
  const fmtVal = (v, pct) => pct ? (Number(v).toFixed(1) + '%') : (fmtMoney(v, { abbrev: false }));
  const delta = (c, p, pct) => {
    if (pct) { const d = c - p; const cls = d >= 0 ? 'positive' : 'negative'; return `<span class="summary-value ${cls}">${d >= 0 ? '▲' : '▼'} ${Math.abs(d).toFixed(1)} نقطة</span>`; }
    if (Math.abs(p) < 0.005) return `<span class="summary-value" style="color:var(--text-secondary);">—</span>`;
    const r = (c - p) / Math.abs(p) * 100; const cls = r >= 0 ? 'positive' : 'negative';
    return `<span class="summary-value ${cls}">${r >= 0 ? '▲' : '▼'} ${Math.abs(r).toFixed(1)}%</span>`;
  };
  const body = document.getElementById('pnlComparisonBody');
  if (body) {
    body.innerHTML = rows.map(r => `
      <div class="summary-row">
        <span class="summary-label">${r.label}</span>
        <span class="summary-value" style="min-width:120px;text-align:left;">${fmtVal(r.c, r.pct)}</span>
        <span class="summary-value" style="min-width:120px;text-align:left;color:var(--text-secondary);">${fmtVal(r.p, r.pct)}</span>
        <span style="min-width:95px;text-align:left;">${delta(r.c, r.p, r.pct)}</span>
      </div>`).join('');
  }
  box.style.display = 'block';
}

// 🔍 Drill-down: عرض تفاصيل بند من قائمة الدخل في نافذة منبثقة
function openPnlDrill(key) {
  const store = window._pnlDrill || {};
  const meta = {
    revenue: { title: '💰 تفاصيل الإيراد' },
    cogs: { title: '📦 تكلفة البضاعة المباعة' },
    expenses: { title: '📤 المصروفات التشغيلية' },
    damaged: { title: '🔧 خسائر التلف' },
    capital: { title: '🏗️ تكاليف رأسمالية/تأسيسية' },
    owner: { title: '👤 مسحوبات المالك (خارج الربح)' }
  }[key];
  if (!meta) return;
  const modal = document.getElementById('pnlDrillModal');
  const body = document.getElementById('pnlDrillBody');
  const titleEl = document.getElementById('pnlDrillTitle');
  if (!modal || !body || !titleEl) return;
  titleEl.textContent = meta.title;
  const rows = (store[key] || []).filter(r => Math.abs(Number(r.value) || 0) > 0.005)
    .sort((a, b) => Math.abs(b.value) - Math.abs(a.value));
  if (!rows.length) {
    body.innerHTML = '<div class="empty-state" style="padding:24px;">لا توجد بنود في هذه الفترة</div>';
  } else {
    const total = rows.reduce((s, r) => s + (Number(r.value) || 0), 0);
    body.innerHTML = rows.map(r => `
      <div class="summary-row">
        <span class="summary-label">${escapeHtml(r.label)}${r.date ? ` <span style="color:var(--text-secondary); font-size:11px;">(${escapeHtml(r.date)})</span>` : ''}</span>
        <span class="summary-value">${fmtMoney(r.value, { abbrev: false })}</span>
      </div>`).join('') + `
      <div class="summary-row" style="border-top:2px solid var(--border); padding-top:10px;">
        <span class="summary-label" style="font-weight:800;">الإجمالي (${rows.length} بند)</span>
        <span class="summary-value" style="font-weight:800;">${fmtMoney(total, { abbrev: false })}</span>
      </div>`;
  }
  modal.style.display = 'flex';
}
function closePnlDrill() { const m = document.getElementById('pnlDrillModal'); if (m) m.style.display = 'none'; }

async function loadProfitsReport() {
  await ensureReportData('devices');
  Logger.log('[REPORTS] Loading profits report...');

  try {
    applyReportPeriodFilter('profit');
    const { dateFrom, dateTo } = getReportFilterDates('profit');
    Logger.log('[PROFITS] From:', dateFrom, 'To:', dateTo);

    // تحميل بيانات الفترة (لتجنب الاعتماد على تاب آخر)
    await loadDevicesData();
    await loadAccessorySalesData(dateFrom, dateTo);
    await loadCashflowData(dateFrom, dateTo);
    await loadSalesData(dateFrom, dateTo);
    await loadPurchasesData(dateFrom, dateTo);
    await loadRepairPartsSalesData(dateFrom, dateTo);

    const getDatePart = (str) => (str || '').split('T')[0].split(' ')[0];

    // ✅ FIX: استخدام جدول sales مباشرة بدل devices لأن sell_price الحقيقي في sales
    const completedSales = (reportsData.sales || []).filter(s => {
      if (s.status !== 'completed') return false;
      const saleDate = s.created_at;
      if (!saleDate) return true;
      const date = saleDate.includes('T') ? saleDate.split('T')[0] : saleDate.split(' ')[0];
      const inRange = (!dateFrom || date >= dateFrom) && (!dateTo || date <= dateTo);
      return inRange;
    });

    // Fallback: لو مفيش sales data، نستخدم devices (backward compat)
    const soldDevices = completedSales.length > 0 ? completedSales : (reportsData.devices || []).filter(d => {
      if (d.status !== 'sold') return false;
      const saleDate = d.sale_date || d.created_at;
      if (!saleDate) return true;
      const date = saleDate.includes('T') ? saleDate.split('T')[0] : saleDate.split(' ')[0];
      return (!dateFrom || date >= dateFrom) && (!dateTo || date <= dateTo);
    });

    const usingSalesTable = completedSales.length > 0;
    Logger.log('[PROFITS] Sold devices found:', soldDevices.length, usingSalesTable ? '(from sales table)' : '(from devices table)');
    if (soldDevices.length > 0) {
      Logger.log('[PROFITS] Sample device:', soldDevices[0]);
    }

    // تصفية مبيعات الإكسسوارات حسب الفترة
    const accessorySales = (reportsData.accessorySales || []).filter(s => {
      const saleDate = s.created_at;
      if (!saleDate) return true;
      const date = saleDate.includes('T') ? saleDate.split('T')[0] : saleDate.split(' ')[0];
      return (!dateFrom || date >= dateFrom) && (!dateTo || date <= dateTo);
    });

    Logger.log('[PROFITS] Accessory sales found:', accessorySales.length, 'sales');

    // حساب إيرادات وأرباح الأجهزة
    // ✅ FIX: من جدول sales: الإيراد = sell_price - discount، التكلفة = purchase_cost
    // 💸 رسوم المرتجع (Migration 174): الجهاز المرتجع والصف المرتجع بالكامل مش في
    //    الفيدات، فرسومهم من sales-return-fees — إيراد من غير تكلفة (نفس stats.statsSelect)
    let retFees = {};
    try { const _r = await fetch(`elos-db://sales-return-fees?from=${dateFrom || ''}&to=${dateTo || ''}`); if (_r.ok) retFees = await _r.json(); } catch (e) {}
    let deviceRevenue = (Number(retFees.devices) || 0) + soldDevices.reduce((sum, d) => {
      const sellPrice = parseFloat(d.sell_price) || 0;
      const discount = parseFloat(d.discount) || 0;
      // الرسوم الإضافية جزء من الإيراد — نفس دلالة صفحة المبيعات والتلخيص
      // المشترك (EXPR.devices.revenue)؛ من غيرها الرقمين بيختلفوا لنفس الفترة
      const extraFees = parseFloat(d.extra_fees) || 0;
      // 🧾 الضريبة داخلة في sell_price — مش إيراد
      return sum + (sellPrice - discount + extraFees - (parseFloat(d.vat_amount) || 0));
    }, 0);
    // ✅ F4: نفضّل لقطة التكلفة وقت البيع (cost_at_sale) على التكلفة الحيّة من ملف الجهاز
    let deviceCost = soldDevices.reduce((sum, d) => sum + (parseFloat(d.cost_at_sale ?? d.purchase_cost) || 0), 0);
    let deviceProfit = deviceRevenue - deviceCost;

    // حساب إيرادات وأرباح الإكسسوارات
    // ✅ FIX: استخدام total_price (بعد الخصم) بدل unit_price (قبل الخصم)
    // ✅ FIX (P1/F3): خصم المرتجعات الجزئية — الصف يبقى ظاهراً مع refund_amount/returned_quantity،
    //    فنطرح الاسترداد من الإيراد ونستبعد الكمية المرتجعة من التكلفة (رجعت للمخزون).
    //    (المرتجع الكامل status='returned' مستبعد أصلاً من الـendpoint.)
    let accessoryRevenue = (Number(retFees.accessories_full) || 0) + accessorySales.reduce((sum, s) => {
      const qty = Math.abs(parseFloat(s.quantity) || 0);
      const gross = parseFloat(s.total_price) || (qty * (parseFloat(s.unit_price) || 0) - (parseFloat(s.discount) || 0));
      // ⚠️ total_price شامل الرسوم الإضافية والضريبة — الرسوم ماتتزوّدش تاني
      //    (كانت بتتعدّ مرتين). نفس دلالة EXPR.accessories.revenue
      const refund = parseFloat(s.refund_amount) || 0;
      return sum + (gross - refund - vatForRemainingQty(s));
    }, 0);

    let accessoryCost = accessorySales.reduce((sum, s) => {
      const qty = Math.abs(parseFloat(s.quantity) || 0);
      const retQty = parseFloat(s.returned_quantity) || 0;
      const netQty = Math.max(0, qty - retQty);
      const cost = parseFloat(s.cost_at_sale ?? s.purchase_price) || 0; // ✅ F4: لقطة التكلفة إن وُجدت
      return sum + (netQty * cost);
    }, 0);

    let accessoryProfit = accessoryRevenue - accessoryCost;

    // ✅ مبيعات قطع الغيار من نقطة البيع (إيراد، تكلفة، ربح)
    const repairPartsPosSales = (reportsData.repairPartsPosSales || []).filter(s => {
      const d = getDatePart(s.created_at);
      return (!dateFrom || d >= dateFrom) && (!dateTo || d <= dateTo);
    });
    // ✅ FIX (P1/F3): خصم المرتجعات الجزئية لقطع الغيار (نفس منطق الإكسسوار)
    let repairPartsPosRevenue = (Number(retFees.parts_full) || 0) + repairPartsPosSales.reduce((sum, s) => {
      const gross = parseFloat(s.total_price) || 0;
      // ⚠️ total_price شامل الرسوم والضريبة — نفس دلالة EXPR.repair_parts_pos.revenue
      const refund = parseFloat(s.refund_amount) || 0;
      return sum + (gross - refund - vatForRemainingQty(s));
    }, 0);
    let repairPartsPosCost = repairPartsPosSales.reduce((sum, s) => {
      const qty = Math.abs(parseFloat(s.quantity) || 1);
      const retQty = parseFloat(s.returned_quantity) || 0;
      const netQty = Math.max(0, qty - retQty);
      const cost = parseFloat(s.cost_price) || 0; // قطع الغيار POS تخزّن cost_price وقت البيع أصلاً
      return sum + (netQty * cost);
    }, 0);
    let repairPartsPosProfit = repairPartsPosRevenue - repairPartsPosCost;

    // ✅ المرتجعات من المبيعات
    const salesReturns = (reportsData.sales || []).filter(s => s.status === 'returned').reduce((sum, s) => sum + (parseFloat(s.refund_amount) || 0), 0);

    // ✅ مرتجعات المشتريات من supplier_transactions
    const purchaseReturns = (reportsData.supplierTransactions || [])
      .filter(t => {
        const txDate = (t.created_at || '').split(' ')[0].split('T')[0];
        const inRange = (!dateFrom || txDate >= dateFrom) && (!dateTo || txDate <= dateTo);
        return inRange && t.type === 'return';
      })
      .reduce((sum, t) => sum + Math.abs(parseFloat(t.amount) || 0), 0);

    const returns = salesReturns + purchaseReturns;

    // المصروفات الأخرى (من الخزينة) — مصروفات حقيقية فقط (لا مرتجعات ولا سحب رأس مال ولا عجز كاش)
    const expenseSubTypes = ['salary', 'operating_expense'];
    const notExpenseCategories = [
      'مرتجعات مبيعات', 'مسحوبات درج الكاش', 'سحب لدرج الكاش', 'سحب لمرتجع',
      'عجز كاش', 'تحويل لدرج الكاش', 'فائض سحب للدرج', 'زيادة كاش'
    ];
    const isNotExpenseCategory = (cat) => {
      if (!cat) return false;
      const c = String(cat).trim();
      return notExpenseCategories.includes(c) || c.includes('مرتجع') || c.includes('عجز') || c === 'سحب';
    };

    // 👤 مسحوبات المالك (سحب شخصي) **مش** مصروف تشغيلي — حقوق ملكية.
    //    كانت بتتخصم هنا وبتقلب الشهر «خاسر». بتتعرض تحت كسطر للعلم بس.
    const expenseTransactions = (reportsData.cashflow || []).filter(t => {
      const txDate = (t.created_at || '').split(' ')[0].split('T')[0];
      if ((dateFrom && txDate < dateFrom) || (dateTo && txDate > dateTo)) return false;
      return reportIsProfitExpenseTx(t);
    });
    const ownerWithdrawalTransactions = (reportsData.cashflow || []).filter(t => {
      const txDate = (t.created_at || '').split(' ')[0].split('T')[0];
      if ((dateFrom && txDate < dateFrom) || (dateTo && txDate > dateTo)) return false;
      return reportIsExpenseTx(t) && reportIsOwnerWithdrawalTx(t);
    });
    const ownerWithdrawals = ownerWithdrawalTransactions.reduce((sum, t) => sum + (parseFloat(t.amount) || 0), 0);

    // 🏗️ المصروفات الرأسمالية/التأسيسية (ماكينات/تجهيز/خلو رجل) — خارج ربح التشغيل، تُعرض للعلم فقط
    const capitalExpenseTransactions = (reportsData.cashflow || []).filter(t => {
      const txDate = (t.created_at || '').split(' ')[0].split('T')[0];
      if ((dateFrom && txDate < dateFrom) || (dateTo && txDate > dateTo)) return false;
      return t.sub_type === 'capital_expense' && (t.type === 'withdrawal' || t.type === 'expense');
    });
    const capitalExpenses = capitalExpenseTransactions.reduce((sum, t) => sum + (parseFloat(t.amount) || 0), 0);

    // Debug: طباعة المصروفات المفلترة
    Logger.log('[PROFITS DEBUG] Filtered expense transactions:', expenseTransactions.map(t => ({
      type: t.type,
      sub_type: t.sub_type,
      amount: t.amount,
      affects_profit: t.affects_profit,
      category: t.category,
      description: t.description
    })));

    let expenses = expenseTransactions.reduce((sum, t) => sum + (parseFloat(t.amount) || 0), 0);

    // ✅ الإيرادات الخارجية (إيداعات من نوع revenue تؤثر على الأرباح)
    let externalRevenue = (reportsData.cashflow || []).filter(t => {
      // تصفية حسب الفترة الزمنية
      const txDate = (t.created_at || '').split(' ')[0].split('T')[0];
      const inRange = (!dateFrom || txDate >= dateFrom) && (!dateTo || txDate <= dateTo);
      if (!inRange) return false;

      // الإيداعات التي تؤثر على الأرباح (إيرادات خارجية)
      if (t.type === 'deposit' && t.sub_type === 'revenue') return true;
      if (t.type === 'deposit' && (t.affects_profit === 1 || t.affects_profit === true)) return true;
      return false;
    }).reduce((sum, t) => sum + (parseFloat(t.amount) || 0), 0);

    // ✅ خسائر أجهزة تالفة (devices status=scrapped في الفترة)
    // الأجهزة دي رجعت من العميل لكن مش تمام، فاتسجلت تالفة (مش رجعت للمخزون)
    // تكلفتها = خسارة في رأس المال
    let scrappedDevicesLoss = 0;
    let stockItemsLoss = 0; // إكسسوار وقطع غيار تالفة (من السيرفر)
    try {
      const allDevices = reportsData.devices || [];
      const matchScrapDate = (str) => {
        if (!str) return false;
        const date = str.includes('T') ? str.split('T')[0] : str.split(' ')[0];
        return (!dateFrom || date >= dateFrom) && (!dateTo || date <= dateTo);
      };
      const scrappedInPeriod = allDevices.filter(d =>
        d.status === 'scrapped' && matchScrapDate(d.updated_at || d.created_at)
      );
      scrappedDevicesLoss = scrappedInPeriod.reduce((sum, d) => sum + (parseFloat(d.purchase_cost) || 0), 0);
    } catch (e) {
      Logger.error('[PROFITS] Error computing scrapped devices loss:', e);
    }

    // ✅ إيرادات وأرباح الصيانة (من API مع حساب تكلفة القطع)
    let repairsRevenue = 0;
    let repairsPartsCost = 0;
    let repairsProfit = 0;
    let damagedPartsLoss = 0;

    try {
      const repairKpisUrl = `elos-db://repairs/kpis?from=${dateFrom}&to=${dateTo}`;
      const repairKpisRes = await fetch(repairKpisUrl);
      if (repairKpisRes.ok) {
        const repairKpis = await repairKpisRes.json();
        repairsRevenue = parseFloat(repairKpis.revenue) || 0;
        repairsPartsCost = parseFloat(repairKpis.parts_cost) || 0;
        damagedPartsLoss = parseFloat(repairKpis.damaged_parts_loss) || 0;
        // ✅ FIX (P0): ربح الصيانة على مستوى مجمل الربح = الإيراد − تكلفة القطع (متسق مع باقي الفئات)
        // بدل net_profit من الـAPI الذي قد يخصم التلف مسبقاً فيحدث ازدواج مع totalDamagedLoss أدناه.
        repairsProfit = repairsRevenue - repairsPartsCost;
      }
    } catch (e) {
      Logger.error('[PROFITS] Error fetching repair KPIs:', e);
    }

    // ✅ عمولات التحويل من نقطة البيع (ربح صافي - بدون تكلفة)
    let transferCommissions = 0;
    try {
      let summaryUrl = 'elos-db://money-transfers-summary';
      if (dateFrom && dateTo) summaryUrl += `?from=${dateFrom}&to=${dateTo}`;
      const summaryRes = await fetch(summaryUrl);
      if (summaryRes.ok) {
        const summary = await summaryRes.json();
        transferCommissions = parseFloat(summary.total_commission) || 0;
      }
    } catch (e) {
      Logger.error('[PROFITS] Error fetching transfer commissions:', e);
    }
    Logger.log('[PROFITS] Transfer commissions:', transferCommissions);

    // ✅ إيداعات "ربح صافي" اليدوية من POS - تظهر في الأرباح بدون تكلفة
    let manualNetProfit = 0;
    try {
      let extraUrl = 'elos-db://dashboard-extra-profits';
      if (dateFrom && dateTo) extraUrl += `?from=${dateFrom}&to=${dateTo}`;
      const extraRes = await fetch(extraUrl);
      if (extraRes.ok) {
        const extra = await extraRes.json();
        manualNetProfit = parseFloat(extra.extra_profits) || 0;
      }
    } catch (e) {
      Logger.error('[PROFITS] Error fetching manual net profit:', e);
    }
    Logger.log('[PROFITS] Manual net profit (ربح صافي deposits):', manualNetProfit);

    // 📈 الأرقام من قائمة الدخل الموحّدة على السيرفر (نفس الرئيسية والحسابات العامة).
    //    الحساب المحلي فوق بيفضل للرسوم والجداول بس؛ لو السيرفر فشل بنكمّل بيه.
    try {
      const ps = await fetchProfitStatement(dateFrom, dateTo);
      const c = ps.categories || {};
      const val = (k, f) => Number(c[k] && c[k][f]) || 0;
      deviceRevenue = val('devices', 'revenue'); deviceCost = val('devices', 'cost'); deviceProfit = val('devices', 'profit');
      accessoryRevenue = val('accessories', 'revenue'); accessoryCost = val('accessories', 'cost'); accessoryProfit = val('accessories', 'profit');
      repairPartsPosRevenue = val('repair_parts', 'revenue'); repairPartsPosCost = val('repair_parts', 'cost'); repairPartsPosProfit = val('repair_parts', 'profit');
      repairsRevenue = val('repairs', 'revenue'); repairsPartsCost = val('repairs', 'cost'); repairsProfit = val('repairs', 'profit');
      damagedPartsLoss = Number(c.repairs && c.repairs.damaged_parts) || 0;
      transferCommissions = val('transfers', 'revenue');
      externalRevenue = val('other_revenue', 'revenue');
      manualNetProfit = val('manual_profit', 'revenue');
      expenses = Number(ps.operating_expenses) || 0;
      scrappedDevicesLoss = Number(ps.damaged && ps.damaged.scrapped_devices) || 0;
      stockItemsLoss = Number(ps.damaged && ps.damaged.stock_items) || 0;
    } catch (e) {
      Logger.warn('[PROFITS] profit-statement failed — local numbers:', e);
    }

    // ✅ قائمة الدخل بترتيب محاسبي سليم (P0):
    //   الإيراد − تكلفة البضاعة المباعة (COGS) = مجمل الربح
    //   مجمل الربح − المصروفات التشغيلية − خسائر التلف = صافي الربح
    //   الهامش = صافي الربح ÷ الإيراد  (وليس ÷ مجمل الربح)
    const totalRevenue = deviceRevenue + accessoryRevenue + repairPartsPosRevenue + externalRevenue + repairsRevenue + transferCommissions + manualNetProfit;
    const totalCOGS = deviceCost + accessoryCost + repairPartsPosCost + repairsPartsCost;
    // ✅ مجمل الربح الحقيقي = الإيراد − COGS (لا يخلط بنود الإيراد الصافي بلا تكلفة)
    // ملاحظة: رياضياً = مجموع أرباح الفئات + الإيرادات الصافية، لأن repairsProfit أصبح (إيراد−تكلفة قطع).
    const grossProfit = totalRevenue - totalCOGS;
    const operatingExpenses = expenses; // مصروفات تشغيلية حقيقية فقط (رواتب + مصروفات تشغيل)
    // ✅ خسائر التلف اللي بتتخصم من الصافي = الأجهزة التالفة بس. تلف قطع الصيانة
    //    **جوه** تكلفة الصيانة (repairsPartsCost) — كان بيتخصم هنا تاني (خصم مزدوج)
    const totalDamagedLoss = scrappedDevicesLoss + stockItemsLoss;
    const netProfit = grossProfit - operatingExpenses - totalDamagedLoss;
    // ✅ FIX (P0): المقام = إجمالي الإيراد (الصحيح محاسبياً) بدل مجمل الربح
    const profitMargin = totalRevenue > 0 ? (netProfit / totalRevenue * 100) : 0;

    Logger.log('[PROFITS] Period:', dateFrom, '-', dateTo);
    Logger.log('[PROFITS] Device Revenue:', deviceRevenue, '| Cost:', deviceCost, '| Profit:', deviceProfit);
    Logger.log('[PROFITS] Accessory Revenue:', accessoryRevenue, '| Cost:', accessoryCost, '| Profit:', accessoryProfit);
    Logger.log('[PROFITS] Repairs Revenue:', repairsRevenue, '| Parts Cost:', repairsPartsCost, '| Profit:', repairsProfit);
    Logger.log('[PROFITS] Repair parts POS Revenue:', repairPartsPosRevenue, '| Cost:', repairPartsPosCost, '| Profit:', repairPartsPosProfit);
    Logger.log('[PROFITS] External Revenue:', externalRevenue);
    Logger.log('[PROFITS] Transfer Commissions:', transferCommissions);
    Logger.log('[PROFITS] Damaged Parts Loss:', damagedPartsLoss, '| Scrapped Devices Loss:', scrappedDevicesLoss);
    Logger.log('[PROFITS] Operating Expenses:', operatingExpenses, '| Sales Returns:', salesReturns, '| Purchase Returns:', purchaseReturns);
    Logger.log('[PROFITS] Gross Profit:', grossProfit, '| Operating Expenses:', operatingExpenses, '| Total Damaged:', totalDamagedLoss, '| Net Profit:', netProfit);

    // تحديث واجهة المستخدم
    const periodLabels = {
      last_day: 'آخر يوم',
      last_7: 'آخر 7 أيام',
      last_month: 'آخر 30 يوم',
      this_month: 'هذا الشهر',
      last_3_months: 'آخر 3 أشهر',
      last_year: 'آخر سنة',
      custom: 'فترة مخصصة'
    };
    const periodFilter = document.getElementById('profitPeriodFilter')?.value || 'last_month';
    const periodLabelEl = document.getElementById('profitsPeriodLabel');
    if (periodLabelEl) periodLabelEl.textContent = periodLabels[periodFilter] || 'الفترة';
    document.getElementById('profitsNetProfit').textContent = fmtMoney(netProfit, { abbrev: false });
    document.getElementById('profitsNetProfit').style.color = netProfit >= 0 ? 'var(--success)' : 'var(--danger)';
    document.getElementById('profitsGrossProfit').textContent = fmtMoney(grossProfit, { abbrev: false });
    document.getElementById('profitsOperatingExpenses').textContent = fmtMoney(operatingExpenses, { abbrev: false });
    document.getElementById('profitsMargin').textContent = profitMargin.toFixed(1) + '%';

    // ✅ قائمة الدخل المتسلسلة (P0) — الإيراد → COGS → مجمل الربح → مصروفات → صافي الربح
    const setTxt = (id, val) => { const el = document.getElementById(id); if (el) el.textContent = val; };
    setTxt('profitsTotalRevenue', fmtMoney(totalRevenue, { abbrev: false }));
    setTxt('profitsTotalCOGS', fmtMoney(totalCOGS, { abbrev: false }));
    setTxt('profitsGrossProfitLine', fmtMoney(grossProfit, { abbrev: false }));
    setTxt('profitsOpexLine', fmtMoney(operatingExpenses, { abbrev: false }));
    setTxt('profitsDamagedLine', fmtMoney(totalDamagedLoss, { abbrev: false }));
    const netLineEl = document.getElementById('profitsNetProfitLine');
    if (netLineEl) { netLineEl.textContent = fmtMoney(netProfit, { abbrev: false }); netLineEl.style.color = netProfit >= 0 ? 'var(--success)' : 'var(--danger)'; }
    setTxt('profitsMarginLine', profitMargin.toFixed(1) + '%');

    // 🏗️ سطر المصروفات الرأسمالية/التأسيسية (يظهر فقط لو فيه capex في الفترة)
    const capRow = document.getElementById('profitsCapitalRow');
    if (capRow) capRow.style.display = capitalExpenses > 0.005 ? 'flex' : 'none';
    setTxt('profitsCapitalLine', fmtMoney(capitalExpenses, { abbrev: false }));

    // 👤 سطر مسحوبات المالك (يظهر فقط لو فيه سحب شخصي في الفترة) — للعلم، خارج الربح
    const ownerRow = document.getElementById('profitsOwnerRow');
    if (ownerRow) ownerRow.style.display = ownerWithdrawals > 0.005 ? 'flex' : 'none';
    setTxt('profitsOwnerLine', fmtMoney(ownerWithdrawals, { abbrev: false }));

    // 📊 مقارنة بالفترة السابقة (إضافة آمنة — لا تمسّ أرقام الفترة الحالية؛ تختفي عند الفشل)
    try {
      if (dateFrom && dateTo) {
        const pYMD = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
        const pParse = (s) => { const [y, m, dd] = String(s).split('-').map(Number); return new Date(y, m - 1, dd); };
        const dF = pParse(dateFrom), dT = pParse(dateTo);
        const lenDays = Math.max(0, Math.round((dT - dF) / 86400000));
        const pTo = new Date(dF); pTo.setDate(pTo.getDate() - 1);
        const pFrom = new Date(pTo); pFrom.setDate(pFrom.getDate() - lenDays);
        const prevSummary = await computeProfitSummary(pYMD(pFrom), pYMD(pTo), reportsData.devices || []);
        renderPnLComparison({ totalRevenue, grossProfit, netProfit, profitMargin }, prevSummary);
      } else {
        renderPnLComparison(null, null);
      }
    } catch (e) {
      Logger.warn('[PROFITS] period comparison failed:', e);
      const b = document.getElementById('pnlComparisonBox'); if (b) b.style.display = 'none';
    }

    // 🔍 تخزين تفاصيل بنود قائمة الدخل للـ drill-down (الضغط على بند يعرض مكوّناته)
    window._pnlDrill = {
      revenue: [
        { label: '📱 مبيعات الأجهزة', value: deviceRevenue },
        { label: '🎧 مبيعات الإكسسوارات', value: accessoryRevenue },
        { label: '🔩 مبيعات قطع الغيار', value: repairPartsPosRevenue },
        { label: '🔧 إيراد الصيانة', value: repairsRevenue },
        { label: '💱 عمولات التحويل', value: transferCommissions },
        { label: '💵 إيرادات خارجية', value: externalRevenue },
        { label: '➕ أرباح يدوية', value: manualNetProfit }
      ],
      cogs: [
        { label: '📱 تكلفة الأجهزة المباعة', value: deviceCost },
        { label: '🎧 تكلفة الإكسسوارات', value: accessoryCost },
        { label: '🔩 تكلفة قطع الغيار', value: repairPartsPosCost },
        { label: '🔧 تكلفة قطع الصيانة', value: repairsPartsCost }
      ],
      expenses: (expenseTransactions || []).map(t => ({
        label: (t.description || t.category || 'مصروف'),
        value: parseFloat(t.amount) || 0,
        date: (t.created_at || '').split('T')[0].split(' ')[0]
      })),
      damaged: [
        { label: '🔧 تلف قطع غيار (صيانة) — داخل تكلفة الصيانة، مش مخصوم تاني', value: damagedPartsLoss },
        { label: '📱 أجهزة تالفة', value: scrappedDevicesLoss },
        { label: '🎧 إكسسوار وقطع غيار تالفة', value: stockItemsLoss }
      ],
      capital: (capitalExpenseTransactions || []).map(t => ({
        label: (t.description || t.category || 'مصروف رأسمالي'),
        value: parseFloat(t.amount) || 0,
        date: (t.created_at || '').split('T')[0].split(' ')[0]
      })),
      owner: (ownerWithdrawalTransactions || []).map(t => ({
        label: (t.description || t.category || 'سحب شخصي'),
        value: parseFloat(t.amount) || 0,
        date: (t.created_at || '').split('T')[0].split(' ')[0]
      }))
    };

    // مؤشر الربح/الخسارة
    const indicator = document.getElementById('profitLossIndicator');
    const text = document.getElementById('profitLossText');
    const amount = document.getElementById('profitLossAmount');

    if (netProfit > 0) {
      indicator.textContent = '📈';
      text.textContent = 'أنت رابح!';
      text.style.color = 'var(--success)';
      amount.textContent = `صافي الربح: ${fmtMoney(netProfit, { abbrev: false })}`;
    } else if (netProfit < 0) {
      indicator.textContent = '📉';
      text.textContent = 'أنت خاسر!';
      text.style.color = 'var(--danger)';
      amount.textContent = `صافي الخسارة: ${fmtMoney(Math.abs(netProfit), { abbrev: false })}`;
    } else {
      indicator.textContent = '⚖️';
      text.textContent = 'متعادل';
      text.style.color = 'var(--text-secondary)';
      amount.textContent = 'لا ربح ولا خسارة';
    }

    // ✅ تفاصيل الأرباح حسب الفئة
    document.getElementById('profitsDeviceProfit').textContent = fmtMoney(deviceProfit, { abbrev: false });
    document.getElementById('profitsAccessoryProfit').textContent = fmtMoney(accessoryProfit, { abbrev: false });
    const rpProfitEl = document.getElementById('profitsRepairPartsProfit');
    if (rpProfitEl) rpProfitEl.textContent = fmtMoney(repairPartsPosProfit, { abbrev: false });
    const repairsProfitEl = document.getElementById('profitsRepairsProfit');
    if (repairsProfitEl) repairsProfitEl.textContent = fmtMoney(repairsProfit, { abbrev: false });
    const extRevenueEl = document.getElementById('profitsExternalRevenue');
    if (extRevenueEl) extRevenueEl.textContent = fmtMoney(externalRevenue, { abbrev: false });
    const transferCommissionsEl = document.getElementById('profitsTransferCommissions');
    if (transferCommissionsEl) transferCommissionsEl.textContent = fmtMoney(transferCommissions, { abbrev: false });
    document.getElementById('profitsGrossProfitTotal').textContent = fmtMoney(grossProfit, { abbrev: false });

    // ✅ تفاصيل المصروفات التشغيلية
    document.getElementById('profitsExpenses').textContent = fmtMoney(expenses, { abbrev: false });
    const damagedPartsEl = document.getElementById('profitsDamagedPartsLoss');
    // ✅ نعرض خسائر التلف الإجمالية (قطع غيار + أجهزة) في نفس البند
    if (damagedPartsEl) damagedPartsEl.textContent = fmtMoney(totalDamagedLoss, { abbrev: false });
    document.getElementById('profitsTotalExpenses').textContent = fmtMoney(operatingExpenses + totalDamagedLoss, { abbrev: false });

    // ✅ معلومات تفصيلية (للمعلومية فقط - لا تؤثر على صافي الربح)
    const devRevEl = document.getElementById('profitsDeviceRevenue');
    const devCostEl = document.getElementById('profitsDeviceCost');
    const accRevEl = document.getElementById('profitsAccessoryRevenue');
    const accCostEl = document.getElementById('profitsAccessoryCost');
    const rpRevEl = document.getElementById('profitsRepairPartsRevenue');
    const rpCostEl = document.getElementById('profitsRepairPartsCost');
    const repRevEl = document.getElementById('profitsRepairsRevenue');
    const repPartsCostEl = document.getElementById('profitsRepairsPartsCost');
    const returnsEl = document.getElementById('profitsReturns');
    if (devRevEl) devRevEl.textContent = fmtMoney(deviceRevenue, { abbrev: false });
    if (devCostEl) devCostEl.textContent = fmtMoney(deviceCost, { abbrev: false });
    if (accRevEl) accRevEl.textContent = fmtMoney(accessoryRevenue, { abbrev: false });
    if (accCostEl) accCostEl.textContent = fmtMoney(accessoryCost, { abbrev: false });
    if (rpRevEl) rpRevEl.textContent = fmtMoney(repairPartsPosRevenue, { abbrev: false });
    if (rpCostEl) rpCostEl.textContent = fmtMoney(repairPartsPosCost, { abbrev: false });
    if (repRevEl) repRevEl.textContent = fmtMoney(repairsRevenue, { abbrev: false });
    if (repPartsCostEl) repPartsCostEl.textContent = fmtMoney(repairsPartsCost, { abbrev: false });
    if (returnsEl) returnsEl.textContent = fmtMoney(returns, { abbrev: false });

    // رسم الـ Charts (شامل قطع الغيار)
    createProfitsCharts(soldDevices, accessorySales, repairPartsPosSales, deviceProfit, accessoryProfit, repairPartsPosProfit, repairsProfit, dateFrom, dateTo);

    // عرض جدول المعاملات المربحة (شامل قطع الغيار + إجمالي الصيانة)
    renderProfitTransactions(soldDevices, accessorySales, repairPartsPosSales, {
      revenue: repairsRevenue,
      cost: repairsPartsCost,
      profit: repairsProfit
    });

    // عرض ملخص شهري (بالبيانات المفلترة للفترة)
    renderMonthlyProfitSummary(soldDevices, accessorySales, repairPartsPosSales);

    Logger.log('[REPORTS] Profits report loaded successfully');

  } catch (error) {
    Logger.error('[REPORTS] Error loading profits report:', error);
    showToast('خطأ في تحميل تقرير الأرباح', 'error');
  }
}

function createProfitsCharts(soldDevices, accessorySales, repairPartsPosSales, deviceProfit, accessoryProfit, repairPartsPosProfit, repairsProfit, dateFrom, dateTo) {
  repairPartsPosSales = repairPartsPosSales || [];
  const getDay = (str) => (str || '').split('T')[0].split(' ')[0];

  const dailyCtx = document.getElementById('dailyProfitChart');
  if (dailyCtx) {
    if (charts.dailyProfit) charts.dailyProfit.destroy();
    const dailyProfits = {};

    soldDevices.forEach(d => {
      const date = getDay(d.sale_date || d.created_at);
      if (!date) return;
      if (!dailyProfits[date]) dailyProfits[date] = 0;
      dailyProfits[date] += (parseFloat(d.sell_price) || 0) - (parseFloat(d.discount) || 0) - (parseFloat(d.purchase_cost) || 0) - (parseFloat(d.vat_amount) || 0);
    });
    accessorySales.forEach(s => {
      const date = getDay(s.created_at);
      if (!date) return;
      if (!dailyProfits[date]) dailyProfits[date] = 0;
      const qty = Math.abs(parseFloat(s.quantity) || 0);
      // ✅ نفس حساب الملخص: الإيراد بعد ردّ المرتجع الجزئي، التكلفة على الكمية المتبقية،
      //    وضريبة الكمية المتبقية (مراجعة Codex الجولة 2 #4)
      const gross = parseFloat(s.total_price) || (qty * (parseFloat(s.unit_price) || 0) - (parseFloat(s.discount) || 0));
      const netQty = Math.max(0, qty - (parseFloat(s.returned_quantity) || 0));
      const unitCost = parseFloat(s.cost_at_sale ?? s.purchase_price) || 0;
      // ⚠️ total_price شامل الرسوم الإضافية — ماتتزوّدش تاني (EXPR.accessories.revenue)
      dailyProfits[date] += gross - (parseFloat(s.refund_amount) || 0) - vatForRemainingQty(s) - (netQty * unitCost);
    });
    repairPartsPosSales.forEach(s => {
      const date = getDay(s.created_at);
      if (!date) return;
      if (!dailyProfits[date]) dailyProfits[date] = 0;
      // ⚠️ total_price شامل الرسوم الإضافية — ماتتزوّدش تاني (EXPR.repair_parts_pos.revenue)
      const rev = (parseFloat(s.total_price) || 0) - (parseFloat(s.refund_amount) || 0);
      const qty = Math.abs(parseFloat(s.quantity) || 1);
      const netQty = Math.max(0, qty - (parseFloat(s.returned_quantity) || 0));
      const cost = (parseFloat(s.cost_price) || 0) * netQty;
      dailyProfits[date] += rev - cost - vatForRemainingQty(s);
    });

    const sortedDates = Object.keys(dailyProfits).sort();
    const last14Days = sortedDates.slice(-14);

    charts.dailyProfit = new Chart(dailyCtx, {
      type: 'line',
      data: {
        labels: last14Days.map(d => formatShortDate(d)),
        datasets: [{
          label: 'الربح اليومي',
          data: last14Days.map(d => dailyProfits[d] || 0),
          borderColor: '#10b981',
          backgroundColor: 'rgba(16, 185, 129, 0.1)',
          tension: 0.4,
          fill: true
        }]
      },
      options: getChartOptions()
    });
  }

  const sourcesCtx = document.getElementById('profitSourcesChart');
  if (sourcesCtx) {
    if (charts.profitSources) charts.profitSources.destroy();
    const labels = ['أرباح الأجهزة', 'أرباح الإكسسوارات', 'أرباح قطع الغيار (POS)', 'أرباح الصيانة'];
    const data = [
      Math.max(0, deviceProfit),
      Math.max(0, accessoryProfit),
      Math.max(0, repairPartsPosProfit),
      Math.max(0, repairsProfit || 0)
    ];
    const colors = ['#3b82f6', '#a855f7', '#f59e0b', '#10b981'];
    const hasRepairParts = repairPartsPosProfit > 0;
    const hasRepairs = (repairsProfit || 0) > 0;
    const finalLabels = [labels[0], labels[1]].concat(hasRepairParts ? [labels[2]] : []).concat(hasRepairs ? [labels[3]] : []);
    const finalData = [data[0], data[1]].concat(hasRepairParts ? [data[2]] : []).concat(hasRepairs ? [data[3]] : []);
    const finalColors = [colors[0], colors[1]].concat(hasRepairParts ? [colors[2]] : []).concat(hasRepairs ? [colors[3]] : []);

    charts.profitSources = new Chart(sourcesCtx, {
      type: 'doughnut',
      data: {
        labels: finalLabels,
        datasets: [{ data: finalData, backgroundColor: finalColors, borderWidth: 0 }]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: {
          legend: { position: 'bottom', labels: { color: '#8b93a6', padding: 15 } },
          tooltip: { callbacks: { label: (ctx) => `${ctx.label}: ${fmtMoney(ctx.raw, { abbrev: false })}` } }
        }
      }
    });
  }
}

function renderProfitTransactions(soldDevices, accessorySales, repairPartsPosSales, repairsSummary) {
  const container = document.getElementById('profitTransactionsBody');
  const countEl = document.getElementById('profitTransactionsCount');
  repairPartsPosSales = repairPartsPosSales || [];
  repairsSummary = repairsSummary || {};
  const transactions = [];

  soldDevices.forEach(d => {
    const discount = parseFloat(d.discount) || 0;
    const profit = (parseFloat(d.sell_price) || 0) - discount - (parseFloat(d.purchase_cost) || 0) - (parseFloat(d.vat_amount) || 0);
    transactions.push({
      date: d.sale_date || d.created_at,
      type: 'جهاز',
      product: `${d.type || ''} ${d.model || ''}`.trim() || 'جهاز',
      quantity: 1,
      sellPrice: (parseFloat(d.sell_price) || 0) - discount - (parseFloat(d.vat_amount) || 0),
      cost: parseFloat(d.purchase_cost) || 0,
      profit: profit
    });
  });
  // ✅ FIX: استخدام total_price (بعد الخصم) بدل unit_price
  accessorySales.forEach(s => {
    const qty = Math.abs(parseFloat(s.quantity) || 0);
    const revenue = parseFloat(s.total_price) || (qty * (parseFloat(s.unit_price) || 0) - (parseFloat(s.discount) || 0));
    const cost = qty * (parseFloat(s.purchase_price) || 0);
    transactions.push({
      date: s.created_at,
      type: 'إكسسوار',
      product: s.accessory_name || 'إكسسوار',
      quantity: qty,
      sellPrice: revenue,
      cost: cost,
      profit: revenue - cost
    });
  });
  repairPartsPosSales.forEach(s => {
    const qty = Math.abs(parseFloat(s.quantity) || 1);
    const sellPrice = parseFloat(s.total_price) || 0;
    const cost = (parseFloat(s.cost_price) || 0) * qty;
    transactions.push({
      date: s.created_at,
      type: 'قطع غيار',
      product: s.part_name || s.part_category || 'قطع غيار',
      quantity: qty,
      sellPrice: sellPrice,
      cost: cost,
      profit: sellPrice - cost
    });
  });

  // إجمالي الصيانة (تذاكر مُسلّمة في الفترة) — يظهر كصف واحد لتفادي التشتت وليطابق ملخص الإيرادات
  const rev = parseFloat(repairsSummary.revenue) || 0;
  const costRep = parseFloat(repairsSummary.cost) || 0;
  const profitRep = parseFloat(repairsSummary.profit) || 0;
  if (rev > 0 || profitRep !== 0) {
    transactions.push({
      date: null,
      type: 'صيانة',
      product: 'إيرادات الصيانة (إجمالي الفترة)',
      quantity: 1,
      sellPrice: rev,
      cost: costRep,
      profit: profitRep
    });
  }

  transactions.sort((a, b) => {
    if (!a.date) return 1;
    if (!b.date) return -1;
    return new Date(b.date) - new Date(a.date);
  });

  if (countEl) countEl.textContent = `${transactions.length} معاملة`;

  if (!transactions.length) {
    container.innerHTML = '<tr><td colspan="8" class="empty-state">لا توجد معاملات في هذه الفترة</td></tr>';
    return;
  }

  const badgeClass = (t) => {
    if (t.type === 'جهاز') return 'badge-info';
    if (t.type === 'إكسسوار') return 'badge-purple';
    if (t.type === 'قطع غيار') return 'badge-warning';
    if (t.type === 'صيانة') return 'badge-success';
    return 'badge-secondary';
  };
  container.innerHTML = transactions.slice(0, 100).map((t, i) => `
    <tr>
      <td>${i + 1}</td>
      <td>${t.date ? formatDate(t.date) : '—'}</td>
      <td><span class="badge ${badgeClass(t)}">${t.type}</span></td>
      <td>${escapeHtml(t.product)}</td>
      <td>${t.quantity}</td>
      <td>${fmtMoney(t.sellPrice, { abbrev: false })}</td>
      <td>${fmtMoney(t.cost, { abbrev: false })}</td>
      <td style="color: ${t.profit >= 0 ? 'var(--success)' : 'var(--danger)'}; font-weight: 700;">
        ${t.profit >= 0 ? '+' : ''}${fmtMoney(t.profit, { abbrev: false })}
      </td>
    </tr>
  `).join('');
}

function renderMonthlyProfitSummary(soldDevices, accessorySales, repairPartsPosSales) {
  const container = document.getElementById('monthlyProfitBody');
  soldDevices = soldDevices || [];
  accessorySales = accessorySales || [];
  repairPartsPosSales = repairPartsPosSales || [];
  const monthlyData = {};
  const monthKeyOf = (str) => (str || '').substring(0, 7);

  soldDevices.forEach(d => {
    const monthKey = monthKeyOf(d.sale_date || d.created_at);
    if (!monthKey) return;
    if (!monthlyData[monthKey]) monthlyData[monthKey] = { revenue: 0, cost: 0, profit: 0 };
    const revenue = (parseFloat(d.sell_price) || 0) - (parseFloat(d.vat_amount) || 0);
    const cost = parseFloat(d.purchase_cost) || 0;
    monthlyData[monthKey].revenue += revenue;
    monthlyData[monthKey].cost += cost;
    monthlyData[monthKey].profit += revenue - cost;
  });
  // ✅ FIX: استخدام total_price (بعد الخصم) بدل unit_price
  accessorySales.forEach(s => {
    const monthKey = monthKeyOf(s.created_at);
    if (!monthKey) return;
    if (!monthlyData[monthKey]) monthlyData[monthKey] = { revenue: 0, cost: 0, profit: 0 };
    const qty = Math.abs(parseFloat(s.quantity) || 0);
    const revenue = parseFloat(s.total_price) || (qty * (parseFloat(s.unit_price) || 0) - (parseFloat(s.discount) || 0));
    const cost = qty * (parseFloat(s.purchase_price) || 0);
    monthlyData[monthKey].revenue += revenue;
    monthlyData[monthKey].cost += cost;
    monthlyData[monthKey].profit += revenue - cost;
  });
  repairPartsPosSales.forEach(s => {
    const monthKey = monthKeyOf(s.created_at);
    if (!monthKey) return;
    if (!monthlyData[monthKey]) monthlyData[monthKey] = { revenue: 0, cost: 0, profit: 0 };
    const revenue = parseFloat(s.total_price) || 0;
    const qty = Math.abs(parseFloat(s.quantity) || 1);
    const cost = (parseFloat(s.cost_price) || 0) * qty;
    monthlyData[monthKey].revenue += revenue;
    monthlyData[monthKey].cost += cost;
    monthlyData[monthKey].profit += revenue - cost;
  });

  const months = Object.keys(monthlyData).sort().reverse();

  if (!months.length) {
    container.innerHTML = '<tr><td colspan="6" class="empty-state">لا توجد بيانات شهرية</td></tr>';
    return;
  }

  const monthNames = ['يناير', 'فبراير', 'مارس', 'أبريل', 'مايو', 'يونيو', 'يوليو', 'أغسطس', 'سبتمبر', 'أكتوبر', 'نوفمبر', 'ديسمبر'];

  container.innerHTML = months.slice(0, 12).map(monthKey => {
    const [year, month] = monthKey.split('-');
    const data = monthlyData[monthKey];
    const margin = data.revenue > 0 ? (data.profit / data.revenue * 100) : 0;
    const isProfit = data.profit >= 0;

    return `
      <tr>
        <td><strong>${monthNames[parseInt(month) - 1]} ${year}</strong></td>
        <td>${fmtMoney(data.revenue, { abbrev: false })}</td>
        <td>${fmtMoney(data.cost, { abbrev: false })}</td>
        <td style="color: ${isProfit ? 'var(--success)' : 'var(--danger)'}; font-weight: 700;">
          ${isProfit ? '+' : ''}${fmtMoney(data.profit, { abbrev: false })}
        </td>
        <td>${margin.toFixed(1)}%</td>
        <td>
          <span class="badge ${isProfit ? 'badge-success' : 'badge-danger'}">
            ${isProfit ? '📈 رابح' : '📉 خاسر'}
          </span>
        </td>
      </tr>
    `;
  }).join('');
}

function exportProfitsReport() {
  const soldDevices = (reportsData.devices || []).filter(d => d.status === 'sold');
  const accessorySales = reportsData.accessorySales || [];
  const repairPartsPosSales = reportsData.repairPartsPosSales || [];
  const data = [];

  soldDevices.forEach(d => {
    data.push({
      'التاريخ': d.sale_date || d.created_at,
      'النوع': 'جهاز',
      'المنتج': `${d.type || ''} ${d.model || ''}`.trim(),
      'الكمية': 1,
      'سعر البيع': (parseFloat(d.sell_price) || 0) - (parseFloat(d.discount) || 0) - (parseFloat(d.vat_amount) || 0),
      'التكلفة': parseFloat(d.purchase_cost) || 0,
      'الربح': (parseFloat(d.sell_price) || 0) - (parseFloat(d.discount) || 0) - (parseFloat(d.purchase_cost) || 0) - (parseFloat(d.vat_amount) || 0)
    });
  });
  // ✅ FIX: استخدام total_price (بعد الخصم) بدل unit_price
  accessorySales.forEach(s => {
    const qty = Math.abs(parseFloat(s.quantity) || 0);
    const revenue = parseFloat(s.total_price) || (qty * (parseFloat(s.unit_price) || 0) - (parseFloat(s.discount) || 0));
    const cost = qty * (parseFloat(s.purchase_price) || 0);
    data.push({
      'التاريخ': s.created_at,
      'النوع': 'إكسسوار',
      'المنتج': s.accessory_name || 'إكسسوار',
      'الكمية': qty,
      'سعر البيع': revenue,
      'التكلفة': cost,
      'الربح': revenue - cost
    });
  });
  repairPartsPosSales.forEach(s => {
    const qty = Math.abs(parseFloat(s.quantity) || 1);
    const revenue = parseFloat(s.total_price) || 0;
    const cost = (parseFloat(s.cost_price) || 0) * qty;
    data.push({
      'التاريخ': s.created_at,
      'النوع': 'قطع غيار',
      'المنتج': s.part_name || s.part_category || 'قطع غيار',
      'الكمية': qty,
      'سعر البيع': revenue,
      'التكلفة': cost,
      'الربح': revenue - cost
    });
  });

  exportToCSV(data, 'profits_report.csv');
}

// ═══════════════════════════════════════════════════════════════
// 🧾 EXPENSES REPORT - تقرير المصروفات
// ═══════════════════════════════════════════════════════════════
let expensesCategoryChart = null;
let expensesTrendChart = null;

async function loadExpensesReport() {
  try {
    applyReportPeriodFilter('expense');
    const { dateFrom, dateTo } = getReportFilterDates('expense');

    // Fetch expenses from safe_transactions — كل الصفحات في الفترة (النداء غير
    // المرقّم بيقصّ على آخر 1000 صف فمصروفات أول الفترة كانت بتختفي)
    const allTransactions = await fetchAllSafeTransactions(dateFrom, dateTo);

    // فلتر المصروفات الحقيقية فقط (لا مرتجعات ولا سحب من رأس المال ولا عجز كاش)
    // ⚠️ المرتجعات = استرداد فلوس للعميل، ليست مصروفاً
    // ⚠️ السحب العادي = حركة من الخزينة لرأس المال، ليست مصروفاً
    // ⚠️ عجز كاش = تسوية نقص في العد، ليست مصروف تشغيل
    const expenseSubTypes = ['salary', 'operating_expense'];
    const notExpenseCategories = [
      'مرتجعات مبيعات',
      'مسحوبات درج الكاش',
      'سحب لدرج الكاش',
      'سحب لمرتجع',
      'عجز كاش',
      'تحويل لدرج الكاش',
      'فائض سحب للدرج',
      'زيادة كاش'
    ];
    const isNotExpenseCategory = (cat) => {
      if (!cat) return false;
      const c = String(cat).trim();
      return notExpenseCategories.includes(c) ||
        c.includes('مرتجع') ||
        c.includes('عجز') ||
        c === 'سحب';
    };

    const expenses = allTransactions.filter(t => {
      const txDate = (t.created_at || '').split(' ')[0].split('T')[0];
      if (txDate < dateFrom || txDate > dateTo) return false;
      return reportIsExpenseTx(t);
    });

    Logger.log('[EXPENSES] Found expenses:', expenses.length, expenses);

    // Apply category filter - use sub_type or category
    const categoryFilter = document.getElementById('expenseCategoryFilter')?.value;
    const filteredExpenses = categoryFilter
      ? expenses.filter(e => (e.category === categoryFilter) || (e.sub_type === categoryFilter))
      : expenses;

    // Populate category filter options
    populateExpenseCategoryFilter(expenses);

    // Calculate stats
    const totalAmount = filteredExpenses.reduce((sum, e) => sum + (parseFloat(e.amount) || 0), 0);
    const count = filteredExpenses.length;
    const average = count > 0 ? totalAmount / count : 0;

    // Group by category (use sub_type labels where applicable)
    const subTypeLabels = {
      salary: 'رواتب',
      operating_expense: 'مصروفات تشغيلية'
    };
    const categoryTotals = {};
    filteredExpenses.forEach(e => {
      // Prefer sub_type label, then category, then default
      let cat;
      if (e.sub_type && subTypeLabels[e.sub_type]) {
        cat = subTypeLabels[e.sub_type];
      } else {
        cat = e.category || 'أخرى';
      }
      categoryTotals[cat] = (categoryTotals[cat] || 0) + (parseFloat(e.amount) || 0);
    });

    // Find top category
    let topCategory = '-';
    let topCategoryAmount = 0;
    Object.entries(categoryTotals).forEach(([cat, amount]) => {
      if (amount > topCategoryAmount) {
        topCategory = cat;
        topCategoryAmount = amount;
      }
    });

    // Update stats
    document.getElementById('expensesTotalAmount').textContent = fmtMoney(totalAmount, { abbrev: false });
    document.getElementById('expensesCount').textContent = count;
    document.getElementById('expensesAverage').textContent = fmtMoney(average, { abbrev: false });
    document.getElementById('expensesTopCategory').textContent = topCategory;
    document.getElementById('expensesTopCategoryAmount').textContent = fmtMoney(topCategoryAmount, { abbrev: false });
    document.getElementById('expensesTableCount').textContent = count + ' مصروف';

    // Render category breakdown
    renderExpensesCategoryBreakdown(categoryTotals, totalAmount);

    // Render charts
    renderExpensesCategoryChart(categoryTotals);
    renderExpensesTrendChart(filteredExpenses, dateFrom, dateTo);

    // Render table
    renderExpensesTable(filteredExpenses);

    // الملخص الشهري بنفس منطق استبعاد المرتجعات والسحب والعجز
    const allExpenses = allTransactions.filter(t => {
      const txDate = (t.created_at || '').split(' ')[0].split('T')[0];
      if (txDate < dateFrom || txDate > dateTo) return false;
      return reportIsExpenseTx(t);
    });
    renderExpensesMonthlyTable(allExpenses);

  } catch (error) {
    Logger.error('Error loading expenses report:', error);
    showToast('خطأ في تحميل تقرير المصروفات', 'error');
  }
}

function getExpenseDateRange() {
  const period = document.getElementById('expensePeriodFilter')?.value || 'month';
  const today = new Date();
  // ✅ F6: تنسيق تاريخ محلي — toISOString يستخدم UTC فيزحلق اليوم في مصر (UTC+2/+3)
  // (بداية الشهر كانت تطلع آخر يوم في الشهر السابق دائماً، و"اليوم" يغلط قرب منتصف الليل)
  const getYMD = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  let from, to, label;

  switch (period) {
    case 'today':
      from = to = getYMD(today);
      label = 'اليوم';
      break;
    case 'week':
      const weekStart = new Date(today);
      weekStart.setDate(today.getDate() - today.getDay());
      from = getYMD(weekStart);
      to = getYMD(today);
      label = 'هذا الأسبوع';
      break;
    case 'month':
      from = getYMD(new Date(today.getFullYear(), today.getMonth(), 1));
      to = getYMD(today);
      label = 'هذا الشهر';
      break;
    case 'year':
      from = getYMD(new Date(today.getFullYear(), 0, 1));
      to = getYMD(today);
      label = 'هذه السنة';
      break;
    case 'custom':
      from = document.getElementById('expenseDateFrom')?.value || getYMD(today);
      to = document.getElementById('expenseDateTo')?.value || getYMD(today);
      label = 'فترة مخصصة';
      break;
    default:
      from = getYMD(new Date(today.getFullYear(), today.getMonth(), 1));
      to = getYMD(today);
      label = 'هذا الشهر';
  }

  return { from, to, label };
}

function populateExpenseCategoryFilter(expenses) {
  const select = document.getElementById('expenseCategoryFilter');
  if (!select) return;

  const currentValue = select.value;

  // Get unique categories from both category and sub_type
  const subTypeLabels = {
    salary: 'رواتب',
    operating_expense: 'مصروفات تشغيلية'
  };

  const categories = [...new Set(expenses.map(e => {
    // Prefer sub_type label, then category, then default
    if (e.sub_type && subTypeLabels[e.sub_type]) return subTypeLabels[e.sub_type];
    return e.category || 'أخرى';
  }))].sort();

  select.innerHTML = '<option value="">الكل</option>' +
    categories.map(cat => `<option value="${cat}">${cat}</option>`).join('');

  if (currentValue) select.value = currentValue;
}

function renderExpensesCategoryBreakdown(categoryTotals, total) {
  const container = document.getElementById('expensesCategoryBreakdown');
  if (!container) return;

  const sortedCategories = Object.entries(categoryTotals)
    .sort((a, b) => b[1] - a[1]);

  if (sortedCategories.length === 0) {
    container.innerHTML = '<div class="empty-state" style="padding: 20px;">لا توجد مصروفات</div>';
    return;
  }

  container.innerHTML = sortedCategories.map(([cat, amount]) => {
    const percent = total > 0 ? ((amount / total) * 100).toFixed(1) : 0;
    return `
      <div class="summary-row">
        <span class="summary-label">${cat}</span>
        <span class="summary-value negative">${fmtMoney(amount, { abbrev: false })} (${percent}%)</span>
      </div>
    `;
  }).join('');
}

function renderExpensesCategoryChart(categoryTotals) {
  const ctx = document.getElementById('expensesCategoryChart')?.getContext('2d');
  if (!ctx) return;

  if (expensesCategoryChart) expensesCategoryChart.destroy();

  const labels = Object.keys(categoryTotals);
  const data = Object.values(categoryTotals);
  const colors = [
    '#ef4444', '#f97316', '#f59e0b', '#eab308',
    '#84cc16', '#22c55e', '#14b8a6', '#06b6d4',
    '#3b82f6', '#6366f1', '#8b5cf6', '#a855f7'
  ];

  expensesCategoryChart = new Chart(ctx, {
    type: 'doughnut',
    data: {
      labels: labels.length > 0 ? labels : ['لا توجد مصروفات'],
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

function renderExpensesTrendChart(expenses, from, to) {
  const ctx = document.getElementById('expensesTrendChart')?.getContext('2d');
  if (!ctx) return;

  if (expensesTrendChart) expensesTrendChart.destroy();

  // Group by date
  const dailyTotals = {};
  expenses.forEach(e => {
    // 🔴 القاعدة بتخزّن '2026-08-31 21:03:39' بمسافة مش بـT، فالقصّ
    //    مابيشلش الوقت والمفتاح بيبقى وقت كامل. والرسم تحت بيولّد
    //    'YYYY-MM-DD' ويدوّر عليه — فكل يوم بيطلع **صفر**، والتقرير
    //    شكله «مفيش مصاريف» وهي موجودة.
    const date = (e.created_at || '').split('T')[0].split(' ')[0];
    if (!date) return;
    dailyTotals[date] = (dailyTotals[date] || 0) + (parseFloat(e.amount) || 0);
  });

  // Generate all dates in range
  const dates = [];
  const values = [];
  const startDate = new Date(from);
  const endDate = new Date(to);

  for (let d = new Date(startDate); d <= endDate; d.setDate(d.getDate() + 1)) {
    const dateStr = d.toISOString().split('T')[0];
    dates.push(d.toLocaleDateString('ar-EG-u-nu-latn', { month: 'short', day: 'numeric' }));
    values.push(dailyTotals[dateStr] || 0);
  }

  expensesTrendChart = new Chart(ctx, {
    type: 'line',
    data: {
      labels: dates,
      datasets: [{
        label: 'المصروفات',
        data: values,
        borderColor: '#ef4444',
        backgroundColor: 'rgba(239, 68, 68, 0.1)',
        fill: true,
        tension: 0.4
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
          ticks: { color: '#9ca3af', maxTicksLimit: 10 }
        },
        y: {
          grid: { color: 'rgba(255,255,255,0.05)' },
          ticks: { color: '#9ca3af' }
        }
      }
    }
  });
}

function renderExpensesTable(expenses) {
  const tbody = document.getElementById('expensesTableBody');
  if (!tbody) return;

  if (expenses.length === 0) {
    tbody.innerHTML = '<tr><td colspan="7" class="empty-state">لا توجد مصروفات في هذه الفترة</td></tr>';
    return;
  }

  // Sort by date descending
  const sorted = [...expenses].sort((a, b) =>
    new Date(b.created_at) - new Date(a.created_at)
  );

  // Map sub_type to readable labels
  const subTypeLabels = {
    salary: '💵 رواتب',
    operating_expense: '🧾 مصروفات تشغيلية',
    expense: '📝 مصروف عام'
  };

  // Map wallet_type to readable labels
  const walletLabels = {
    cash: '💵 كاش',
    mobile_wallet: '📱 محفظة',
    bank: '🏦 بنك'
  };

  tbody.innerHTML = sorted.map((e, i) => {
    const date = new Date(e.created_at);
    const dateStr = date.toLocaleDateString('ar-EG-u-nu-latn', { year: 'numeric', month: 'short', day: 'numeric' });
    const timeStr = date.toLocaleTimeString('ar-EG-u-nu-latn', { hour: '2-digit', minute: '2-digit' });
    const expenseType = subTypeLabels[e.sub_type] || e.category || 'مصروف';
    const wallet = walletLabels[e.wallet_type] || '💵 كاش';

    return `
      <tr>
        <td>${i + 1}</td>
        <td>${dateStr}</td>
        <td>${timeStr}</td>
        <td><span class="badge badge-danger">${expenseType}</span></td>
        <td>${e.description || '-'}</td>
        <td>${wallet}</td>
        <td style="color: var(--danger); font-weight: 700;">${fmtMoney(e.amount, { abbrev: false })}</td>
      </tr>
    `;
  }).join('');
}

function renderExpensesMonthlyTable(allExpenses) {
  const tbody = document.getElementById('expensesMonthlyBody');
  if (!tbody) return;

  // Group by month
  const monthlyData = {};
  allExpenses.forEach(e => {
    const date = new Date(e.created_at);
    const monthKey = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;

    if (!monthlyData[monthKey]) {
      monthlyData[monthKey] = { total: 0, count: 0, max: 0 };
    }

    const amount = parseFloat(e.amount) || 0;
    monthlyData[monthKey].total += amount;
    monthlyData[monthKey].count++;
    monthlyData[monthKey].max = Math.max(monthlyData[monthKey].max, amount);
  });

  const sortedMonths = Object.keys(monthlyData).sort().reverse().slice(0, 12);

  if (sortedMonths.length === 0) {
    tbody.innerHTML = '<tr><td colspan="5" class="empty-state">لا توجد بيانات</td></tr>';
    return;
  }

  tbody.innerHTML = sortedMonths.map(month => {
    const data = monthlyData[month];
    const [year, m] = month.split('-');
    const monthName = new Date(year, parseInt(m) - 1, 1).toLocaleDateString('ar-EG-u-nu-latn', { year: 'numeric', month: 'long' });
    const daysInMonth = new Date(year, m, 0).getDate();
    const dailyAvg = data.total / daysInMonth;

    return `
      <tr>
        <td>${monthName}</td>
        <td>${data.count}</td>
        <td style="color: var(--danger); font-weight: 700;">${fmtMoney(data.total, { abbrev: false })}</td>
        <td>${fmtMoney(dailyAvg, { abbrev: false })}</td>
        <td>${fmtMoney(data.max, { abbrev: false })}</td>
      </tr>
    `;
  }).join('');
}

function exportExpensesReport() {
  const { dateFrom, dateTo } = getReportFilterDates('expense');
  const notExpenseCategories = [
    'مرتجعات مبيعات', 'مسحوبات درج الكاش', 'سحب لدرج الكاش', 'سحب لمرتجع',
    'عجز كاش', 'تحويل لدرج الكاش', 'فائض سحب للدرج', 'زيادة كاش'
  ];
  const isNotExpenseCategory = (cat) => {
    if (!cat) return false;
    const c = String(cat).trim();
    return notExpenseCategories.includes(c) || c.includes('مرتجع') || c.includes('عجز') || c === 'سحب';
  };

  fetchAllSafeTransactions(dateFrom, dateTo)
    .then(transactions => {
      const expenses = transactions.filter(t => {
        const txDate = (t.created_at || '').split('T')[0].split(' ')[0];
        if (txDate < dateFrom || txDate > dateTo) return false;
        return reportIsExpenseTx(t);
      });

      const data = expenses.map(e => ({
        'التاريخ': e.created_at,
        'التصنيف': e.category || 'أخرى',
        'الوصف': e.description || '',
        'طريقة الدفع': e.payment_method || 'cash',
        'المبلغ': parseFloat(e.amount) || 0
      }));

      exportToCSV(data, 'expenses_report.csv');
      showToast('تم تصدير التقرير بنجاح', 'success');
    })
    .catch(err => {
      Logger.error(err);
      showToast('خطأ في تصدير التقرير', 'error');
    });
}

// ═══════════════════════════════════════════════════════════════
// 💱 MONEY TRANSFERS REPORT
// ═══════════════════════════════════════════════════════════════

const MT_TYPE_NAMES = {
  vodafone_cash: 'فودافون كاش', etisalat_cash: 'اتصالات كاش', orange_cash: 'اورنج كاش',
  we_pay: 'وي باي', instapay: 'انستاباي', other: 'أخرى'
};
const MT_TYPE_COLORS = {
  vodafone_cash: '#ef4444', etisalat_cash: '#22c55e', orange_cash: '#f97316',
  we_pay: '#8b5cf6', instapay: '#3b82f6', other: '#64748b'
};
const MT_DIR_LABELS = { deposit: '📥 إيداع', withdraw: '📤 سحب', deferred: '⏳ آجل' };
const MT_DIR_COLORS = { deposit: '#10b981', withdraw: '#f59e0b', deferred: '#a78bfa' };

async function loadMoneyTransfersReport() {
  try {
    applyReportPeriodFilter('moneyTransfers');
    const { dateFrom, dateTo } = getReportFilterDates('moneyTransfers');
    const typeFilter = document.getElementById('mtReportTypeFilter')?.value || '';
    const dirFilter = document.getElementById('mtReportDirFilter')?.value || '';

    let url = `elos-db://money-transfers?from=${dateFrom}&to=${dateTo}`;
    if (typeFilter) url += `&transfer_type=${typeFilter}`;

    const res = await fetch(url);
    if (!res.ok) throw new Error(await res.text());
    let transfers = await res.json();

    // Client-side direction filter
    if (dirFilter) {
      if (dirFilter === 'deferred') {
        transfers = transfers.filter(t => !!t.client_id);
      } else {
        transfers = transfers.filter(t => !t.client_id && t.direction === dirFilter);
      }
    }

    // Stats
    const count = transfers.length;
    let totalAmount = 0, totalCommission = 0;
    transfers.forEach(t => {
      totalAmount += Number(t.transfer_amount || 0);
      totalCommission += Number(t.commission || 0);
    });
    const avgCommission = count > 0 ? totalCommission / count : 0;

    document.getElementById('mtReportCount').textContent = count;
    document.getElementById('mtReportTotalAmount').textContent = fmtMoney(totalAmount, { abbrev: false });
    document.getElementById('mtReportTotalCommission').textContent = fmtMoney(totalCommission, { abbrev: false });
    document.getElementById('mtReportAvgCommission').textContent = fmtMoney(avgCommission, { abbrev: false });
    document.getElementById('mtReportTableCount').textContent = count + ' تحويل';

    // Period label
    const periodLabels = { last_day: 'اليوم', last_7: 'آخر 7 أيام', last_month: 'آخر 30 يوم', this_month: 'هذا الشهر', last_3_months: 'آخر 3 أشهر', last_year: 'آخر سنة', custom: 'فترة مخصصة' };
    const period = document.getElementById('moneyTransfersPeriodFilter')?.value || 'last_month';
    document.getElementById('mtReportPeriodLabel').textContent = periodLabels[period] || '';

    // Group by type
    const typeGroups = {};
    transfers.forEach(t => {
      const type = t.transfer_type || 'other';
      if (!typeGroups[type]) typeGroups[type] = { count: 0, amount: 0, commission: 0 };
      typeGroups[type].count++;
      typeGroups[type].amount += Number(t.transfer_amount || 0);
      typeGroups[type].commission += Number(t.commission || 0);
    });

    // Group by direction
    const dirGroups = {};
    transfers.forEach(t => {
      const dir = t.client_id ? 'deferred' : t.direction;
      if (!dirGroups[dir]) dirGroups[dir] = { count: 0, amount: 0, commission: 0 };
      dirGroups[dir].count++;
      dirGroups[dir].amount += Number(t.transfer_amount || 0);
      dirGroups[dir].commission += Number(t.commission || 0);
    });

    renderMTTypeBreakdown(typeGroups, totalAmount);
    renderMTTypeChart(typeGroups);
    renderMTDirBreakdown(dirGroups, totalAmount);
    renderMTDirChart(dirGroups);
    renderMTTrendChart(transfers, dateFrom, dateTo);
    renderMTDetailTable(transfers);
    renderMTMonthlyTable(transfers);

  } catch (error) {
    Logger.error('Error loading money transfers report:', error);
    showToast('خطأ في تحميل تقرير التحويلات', 'error');
  }
}

function renderMTTypeBreakdown(typeGroups, totalAmount) {
  const container = document.getElementById('mtReportTypeBreakdown');
  if (!container) return;

  const entries = Object.entries(typeGroups).sort((a, b) => b[1].amount - a[1].amount);
  if (entries.length === 0) {
    container.innerHTML = '<div class="empty-state" style="padding:20px;">لا توجد تحويلات</div>';
    return;
  }

  container.innerHTML = entries.map(([type, data]) => {
    const name = MT_TYPE_NAMES[type] || type;
    const color = MT_TYPE_COLORS[type] || '#64748b';
    const pct = totalAmount > 0 ? (data.amount / totalAmount * 100) : 0;
    return `
      <div style="margin-bottom:12px;">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:4px;">
          <span style="font-weight:600;font-size:13px;color:var(--text-primary);">${name}</span>
          <span style="font-size:12px;color:var(--text-muted);">${data.count} تحويل - ${fmtMoney(data.amount, { abbrev: false })}</span>
        </div>
        <div style="background:var(--bg-tertiary);border-radius:6px;height:8px;overflow:hidden;">
          <div style="background:${color};height:100%;width:${pct}%;border-radius:6px;transition:width 0.5s;"></div>
        </div>
        <div style="font-size:11px;color:#10b981;margin-top:2px;">عمولة: ${fmtMoney(data.commission, { abbrev: false })} (${pct.toFixed(1)}%)</div>
      </div>
    `;
  }).join('');
}

function renderMTDirBreakdown(dirGroups, totalAmount) {
  const container = document.getElementById('mtReportDirBreakdown');
  if (!container) return;

  const entries = Object.entries(dirGroups).sort((a, b) => b[1].amount - a[1].amount);
  if (entries.length === 0) {
    container.innerHTML = '<div class="empty-state" style="padding:20px;">لا توجد تحويلات</div>';
    return;
  }

  container.innerHTML = entries.map(([dir, data]) => {
    const label = MT_DIR_LABELS[dir] || dir;
    const color = MT_DIR_COLORS[dir] || '#64748b';
    const pct = totalAmount > 0 ? (data.amount / totalAmount * 100) : 0;
    return `
      <div style="margin-bottom:12px;">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:4px;">
          <span style="font-weight:600;font-size:13px;color:var(--text-primary);">${label}</span>
          <span style="font-size:12px;color:var(--text-muted);">${data.count} تحويل - ${fmtMoney(data.amount, { abbrev: false })}</span>
        </div>
        <div style="background:var(--bg-tertiary);border-radius:6px;height:8px;overflow:hidden;">
          <div style="background:${color};height:100%;width:${pct}%;border-radius:6px;transition:width 0.5s;"></div>
        </div>
        <div style="font-size:11px;color:#10b981;margin-top:2px;">عمولة: ${fmtMoney(data.commission, { abbrev: false })} (${pct.toFixed(1)}%)</div>
      </div>
    `;
  }).join('');
}

function renderMTTypeChart(typeGroups) {
  const ctx = document.getElementById('mtReportTypeChart');
  if (!ctx) return;
  if (charts.mtType) charts.mtType.destroy();

  const entries = Object.entries(typeGroups);
  if (entries.length === 0) return;

  charts.mtType = new Chart(ctx, {
    type: 'doughnut',
    data: {
      labels: entries.map(([t]) => MT_TYPE_NAMES[t] || t),
      datasets: [{
        data: entries.map(([, d]) => d.amount),
        backgroundColor: entries.map(([t]) => MT_TYPE_COLORS[t] || '#64748b'),
        borderWidth: 0
      }]
    },
    options: {
      responsive: true,
      maintainAspectRatio: true,
      plugins: {
        legend: { position: 'bottom', labels: { color: '#94a3b8', font: { size: 12 } } },
        tooltip: {
          callbacks: {
            label: function(context) {
              const total = context.dataset.data.reduce((a, b) => a + b, 0);
              const pct = total > 0 ? (context.raw / total * 100).toFixed(1) : 0;
              return `${context.label}: ${fmtMoney(context.raw, { abbrev: false })} (${pct}%)`;
            }
          }
        }
      }
    }
  });
}

function renderMTDirChart(dirGroups) {
  const ctx = document.getElementById('mtReportDirChart');
  if (!ctx) return;
  if (charts.mtDir) charts.mtDir.destroy();

  const entries = Object.entries(dirGroups);
  if (entries.length === 0) return;

  charts.mtDir = new Chart(ctx, {
    type: 'doughnut',
    data: {
      labels: entries.map(([d]) => (MT_DIR_LABELS[d] || d).replace(/📥|📤|⏳/g, '').trim()),
      datasets: [{
        data: entries.map(([, d]) => d.amount),
        backgroundColor: entries.map(([d]) => MT_DIR_COLORS[d] || '#64748b'),
        borderWidth: 0
      }]
    },
    options: {
      responsive: true,
      maintainAspectRatio: true,
      plugins: {
        legend: { position: 'bottom', labels: { color: '#94a3b8', font: { size: 12 } } },
        tooltip: {
          callbacks: {
            label: function(context) {
              const total = context.dataset.data.reduce((a, b) => a + b, 0);
              const pct = total > 0 ? (context.raw / total * 100).toFixed(1) : 0;
              return `${context.label}: ${fmtMoney(context.raw, { abbrev: false })} (${pct}%)`;
            }
          }
        }
      }
    }
  });
}

function renderMTTrendChart(transfers, dateFrom, dateTo) {
  const ctx = document.getElementById('mtReportTrendChart');
  if (!ctx) return;
  if (charts.mtTrend) charts.mtTrend.destroy();

  if (!transfers || transfers.length === 0) return;

  // Group by date
  const dailyData = {};
  transfers.forEach(t => {
    const date = (t.created_at || '').split(' ')[0].split('T')[0];
    if (!dailyData[date]) dailyData[date] = { commission: 0, amount: 0, count: 0 };
    dailyData[date].commission += Number(t.commission || 0);
    dailyData[date].amount += Number(t.transfer_amount || 0);
    dailyData[date].count++;
  });

  const sortedDates = Object.keys(dailyData).sort();
  const labels = sortedDates.map(d => {
    const date = new Date(d);
    return date.toLocaleDateString('ar-EG-u-nu-latn', { month: 'short', day: 'numeric' });
  });

  charts.mtTrend = new Chart(ctx, {
    type: 'line',
    data: {
      labels: labels,
      datasets: [
        {
          label: 'العمولات',
          data: sortedDates.map(d => dailyData[d].commission),
          borderColor: '#10b981',
          backgroundColor: 'rgba(16, 185, 129, 0.1)',
          fill: true,
          tension: 0.4,
          pointRadius: 4
        },
        {
          label: 'المبالغ',
          data: sortedDates.map(d => dailyData[d].amount),
          borderColor: '#8b5cf6',
          backgroundColor: 'rgba(139, 92, 246, 0.1)',
          fill: true,
          tension: 0.4,
          pointRadius: 4
        }
      ]
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      plugins: {
        legend: { labels: { color: '#94a3b8' } },
        tooltip: { callbacks: { label: (ctx) => `${ctx.dataset.label}: ${fmtMoney(ctx.raw, { abbrev: false })}` } }
      },
      scales: {
        x: { ticks: { color: '#64748b' }, grid: { color: 'rgba(255,255,255,0.05)' } },
        y: { ticks: { color: '#64748b', callback: v => fmtMoney(v, { abbrev: false, currency: false }) }, grid: { color: 'rgba(255,255,255,0.05)' } }
      }
    }
  });
}

function renderMTDetailTable(transfers) {
  const tbody = document.getElementById('mtReportTableBody');
  if (!tbody) return;

  if (!transfers || transfers.length === 0) {
    tbody.innerHTML = '<tr><td colspan="13" class="empty-state">لا توجد تحويلات في هذه الفترة</td></tr>';
    return;
  }

  const sorted = [...transfers].sort((a, b) => new Date(b.created_at) - new Date(a.created_at));

  tbody.innerHTML = sorted.map((t, i) => {
    const date = t.created_at ? new Date(t.created_at) : new Date();
    const dateStr = date.toLocaleDateString('ar-EG-u-nu-latn', { year: 'numeric', month: 'short', day: 'numeric' });
    const timeStr = date.toLocaleTimeString('ar-EG-u-nu-latn', { hour: '2-digit', minute: '2-digit' });
    const typeName = MT_TYPE_NAMES[t.transfer_type] || t.transfer_type;
    const typeColor = MT_TYPE_COLORS[t.transfer_type] || '#64748b';
    const isDeferred = !!t.client_id;
    const dirText = isDeferred ? 'آجل' : (t.direction === 'deposit' ? 'إيداع' : 'سحب');
    const dirColor = isDeferred ? '#a78bfa' : (t.direction === 'deposit' ? '#10b981' : '#f59e0b');
    const customerName = isDeferred ? escapeHtml(t.client_name || '-') : escapeHtml(t.customer_name || '-');
    const customerPhone = escapeHtml(t.customer_phone || '-');

    return `
      <tr>
        <td>${i + 1}</td>
        <td>${dateStr}</td>
        <td>${timeStr}</td>
        <td><span class="badge" style="background:${typeColor}20;color:${typeColor};padding:2px 8px;border-radius:6px;font-size:11px;">${typeName}</span></td>
        <td><span style="color:${dirColor};font-weight:700;">${dirText}</span></td>
        <td style="font-weight:800;">${fmtMoney(t.transfer_amount, { abbrev: false })}</td>
        <td style="color:var(--success);font-weight:700;">${fmtMoney(t.commission, { abbrev: false })}</td>
        <td>${customerName}</td>
        <td style="font-size:12px;">${customerPhone}</td>
        <td style="font-size:12px;">${escapeHtml(t.from_wallet_name || '-')}</td>
        <td style="font-size:12px;">${isDeferred ? 'حساب العميل' : escapeHtml(t.to_wallet_name || '-')}</td>
        <td style="font-size:12px;color:var(--text-muted);">${escapeHtml(t.username || '-')}</td>
        <td style="font-size:12px;color:var(--text-muted);">${escapeHtml(t.notes || '-')}</td>
      </tr>
    `;
  }).join('');
}

function renderMTMonthlyTable(transfers) {
  const tbody = document.getElementById('mtReportMonthlyBody');
  if (!tbody) return;

  if (!transfers || transfers.length === 0) {
    tbody.innerHTML = '<tr><td colspan="6" class="empty-state">لا توجد تحويلات</td></tr>';
    return;
  }

  // Group by month
  const monthly = {};
  transfers.forEach(t => {
    const date = (t.created_at || '').split(' ')[0].split('T')[0];
    const month = date.substring(0, 7); // YYYY-MM
    if (!monthly[month]) monthly[month] = { count: 0, amount: 0, commission: 0, maxAmount: 0 };
    monthly[month].count++;
    monthly[month].amount += Number(t.transfer_amount || 0);
    monthly[month].commission += Number(t.commission || 0);
    if (Number(t.transfer_amount || 0) > monthly[month].maxAmount) {
      monthly[month].maxAmount = Number(t.transfer_amount || 0);
    }
  });

  const sortedMonths = Object.keys(monthly).sort().reverse();

  const monthNames = ['يناير', 'فبراير', 'مارس', 'أبريل', 'مايو', 'يونيو', 'يوليو', 'أغسطس', 'سبتمبر', 'أكتوبر', 'نوفمبر', 'ديسمبر'];

  tbody.innerHTML = sortedMonths.map(month => {
    const data = monthly[month];
    const [year, m] = month.split('-');
    const monthName = monthNames[parseInt(m) - 1] + ' ' + year;
    const avg = data.count > 0 ? data.commission / data.count : 0;

    return `
      <tr>
        <td style="font-weight:700;">${monthName}</td>
        <td>${data.count}</td>
        <td style="font-weight:700;">${fmtMoney(data.amount, { abbrev: false })}</td>
        <td style="color:var(--success);font-weight:700;">${fmtMoney(data.commission, { abbrev: false })}</td>
        <td>${fmtMoney(avg, { abbrev: false })}</td>
        <td>${fmtMoney(data.maxAmount, { abbrev: false })}</td>
      </tr>
    `;
  }).join('');
}

function exportMoneyTransfersReport() {
  const { dateFrom, dateTo } = getReportFilterDates('moneyTransfers');
  const typeFilter = document.getElementById('mtReportTypeFilter')?.value || '';

  let url = `elos-db://money-transfers?from=${dateFrom}&to=${dateTo}`;
  if (typeFilter) url += `&transfer_type=${typeFilter}`;

  fetch(url)
    .then(r => r.json())
    .then(transfers => {
      const data = transfers.map(t => ({
        'التاريخ': (t.created_at || '').split(' ')[0],
        'الوقت': (t.created_at || '').split(' ')[1] || '',
        'النوع': MT_TYPE_NAMES[t.transfer_type] || t.transfer_type,
        'الاتجاه': t.client_id ? 'آجل' : (t.direction === 'deposit' ? 'إيداع' : 'سحب'),
        'المبلغ': Number(t.transfer_amount || 0),
        'العمولة': Number(t.commission || 0),
        'العميل': t.client_name || t.customer_name || '',
        'الهاتف': t.customer_phone || '',
        'من محفظة': t.from_wallet_name || '',
        'إلى محفظة': t.to_wallet_name || '',
        'المستخدم': t.username || '',
        'ملاحظات': t.notes || ''
      }));

      exportToCSV(data, `تحويلات_الاموال_${dateFrom}_${dateTo}.csv`);
      showToast('تم تصدير التقرير بنجاح', 'success');
    })
    .catch(err => {
      Logger.error('Error exporting transfers report:', err);
      showToast('خطأ في تصدير التقرير', 'error');
    });
}

// ═══════════════════════════════════════════════════════════════

