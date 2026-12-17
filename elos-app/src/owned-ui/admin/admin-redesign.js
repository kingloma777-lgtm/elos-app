'use strict';
/* إعادة تصميم دفعات 8–10 — التقارير/التحليلات + الموظفون/المستخدمون/
   الصلاحيات + الفروع وتحويلاتها. طبقة عرض مملوكة تُحقن من main.js وقت
   تقديم /app.html و/reports.html و/employees.html و/users.html
   و/pricing-margin-report.html فقط؛ ملفات البائع على القرص لا تُلمس.
   · في الشِل: لا تعمل إلا ومسار من مسارات الدفعات الثلاث نشط؛ عندها
     يتحول شريط التنقل القائم نفسه إلى شريط جانبي أيمن بهوية تيمو
     (نفس نمط POS)، وتُلبس شاشتا الفروع/التحويلات (أجزاء SPA داخل
     الشِل) الهوية نفسها، ويعود كل شيء كما كان فور مغادرة المسارات.
   · في صفحات الإطار: نفس عقد DOM يُلبس هوية تيمو — لا معرّف ولا
     معالج ولا حقل ولا قيمة ولا ترتيب ولا صلاحية ولا ظهور يتغيّر؛
     العناصر المخفية بالصلاحية/الحالة تبقى مخفية بنفس inline style.
   لا شبكة ولا جسور ولا تخزين ولا حذف/استبدال عقد ولا إعادة تسمية.
   لا صوت يُضاف ولا صوت قائم يُمس؛ الإشعارات القائمة تُنسَّق فقط. */
(function () {
  /* مسارات الدفعات 8–10 في الشِل — شرط تفعيل الشكل وحده. */
  const ROUTES = ['reports', 'employees', 'users', 'branches', 'branch-transfers'];
  /* تبويبات التقارير الاثنان والعشرون بترتيب الشريط الجانبي القائم. */
  const REPORT_TABS = [
    'dailyReport', 'monthlyReport', 'dashboard', 'devices', 'accessories',
    'repairParts', 'lowStock', 'productHistory', 'sales', 'salesReturns',
    'purchases', 'purchaseReturns', 'invoices', 'repairs', 'profits',
    'taxEstimate', 'capital', 'cashflow', 'expenses', 'moneyTransfers',
    'clients', 'partners',
  ];
  const EMPLOYEE_TABS = ['employees', 'salaries', 'advances', 'vacations', 'attendance', 'reports'];
  const USER_TABS = ['users', 'permissions', 'activity', 'sessions'];

  /* جرد معرّفات reports.html كاملًا — عقد التكافؤ الذي يحرسه الاختبار. */
  const REPORT_IDS = [
    'reportsSearch', 'reportsSearchEmpty', 'globalDateFilters', 'dateFrom',
    'dateTo', 'productHistoryPanel', 'productHistorySearch', 'productSearchResults',
    'productHistoryTimeline', 'dailyReportPanel', 'dailyReportDate', 'dailyReportBody',
    'dailyReportDayLabel', 'dailyReportStats', 'drTotalSales', 'drSalesCount',
    'drTotalProfit', 'drProfitMargin', 'drTotalPurchases', 'drPurchasesCount',
    'drRepairsRevenue', 'drRepairsCount', 'drTotalExpenses', 'drExpensesCount',
    'drNetCashflow', 'drCashflowDesc', 'drDamagedLoss', 'drDamagedCount',
    'dailyReportContent', 'drSalesBadge', 'drSalesTableBody', 'drPurchasesBadge',
    'drPurchasesTableBody', 'drRepairsBadge', 'drRepairsTableBody', 'drDamagedBadge',
    'drDamagedTableBody', 'drExpensesBadge', 'drExpensesTableBody', 'drCashflowBadge',
    'drCashflowTableBody', 'monthlyReportPanel', 'monthlyReportMonth', 'monthlyReportBody',
    'dashboardPanel', 'reconBadge', 'mainStats', 'salesTrendChart',
    'revenueDistChart', 'dashTotalSales', 'dashDeviceSales', 'dashAccessorySales',
    'dashNetProfit', 'dashDevicesStock', 'dashAccessoriesStock', 'dashStockValue',
    'dashLowStock', 'dashPartnersCount', 'dashPartnersCapital', 'dashPartnersProfit',
    'dashPendingDist', 'topProductsBody', 'topClientsBody', 'devicesPanel',
    'devicesStats', 'deviceStatusFilter', 'deviceBrandFilter', 'deviceSearch',
    'devicesStatusChart', 'devicesBrandChart', 'devicesCount', 'devicesTableBody',
    'devicesPrevPage', 'devicesTableCap', 'devicesNextPage', 'accessoriesPanel',
    'accessoriesStats', 'accessoryCategoryFilter', 'accessoryStockFilter', 'accessorySearch',
    'accessoriesCategoryChart', 'accessoriesSalesChart', 'accessoriesCount', 'accessoriesTableBody',
    'accessoriesPrevPage', 'accessoriesTableCap', 'accessoriesNextPage', 'repairPartsPanel',
    'repairPartsStats', 'repairPartCategoryFilter', 'repairPartStockFilter', 'repairPartSearch',
    'repairPartsCategoryChart', 'repairPartsSalesChart', 'repairPartsCount', 'repairPartsTableBody',
    'salesPanel', 'salesPeriodFilter', 'salesCustomDatesGroup', 'salesDateFrom',
    'salesDateTo', 'salesStats', 'salesTotalRevenue', 'salesCOGS',
    'salesGrossProfit', 'salesProfitMargin', 'salesInvoicesCount', 'salesAvgInvoice',
    'salesDevicesSold', 'salesAccessoriesSold', 'dailySalesChart', 'salesByTypeChart',
    'salesTableBody', 'repairsPanel', 'repairsPeriodFilter', 'repairsCustomDatesGroup',
    'repairsDateFrom', 'repairsDateTo', 'repairsStatusFilter', 'repairsStats',
    'repairsTotalTickets', 'repairsTotalRevenue', 'repairsTotalCollections', 'repairsNetProfitChip',
    'repairsNetProfit', 'repairsAvgTicket', 'repairsOpenTickets', 'repairsClosedTickets',
    'repairsStatusChart', 'repairsRevenueChart', 'repairsByTechnicianBody', 'repairsTableCount',
    'repairsTableBody', 'salesReturnsPanel', 'salesReturnsPeriodFilter', 'salesReturnsCustomDatesGroup',
    'salesReturnsDateFrom', 'salesReturnsDateTo', 'salesReturnsType', 'salesReturnsTotal',
    'salesReturnsCount', 'salesReturnsDevices', 'salesReturnsAccessories', 'salesReturnsTotalRefund',
    'salesReturnsAvgRefund', 'salesReturnsMaxRefund', 'salesReturnsReasons', 'dailySalesReturnsChart',
    'salesReturnsByReasonChart', 'salesReturnsTableCount', 'salesReturnsTableBody', 'salesReturnsMonthlyBody',
    'purchasesPanel', 'purchasesPeriodFilter', 'purchasesCustomDatesGroup', 'purchasesDateFrom',
    'purchasesDateTo', 'purchasesStats', 'monthlyPurchasesChart', 'purchasesBySupplierChart',
    'purchaseInvoicesCount', 'purchaseInvoicesBody', 'devicePurchasesCount', 'devicePurchasesBody',
    'repairPartsPurchasesCount', 'repairPartsPurchasesBody', 'purchaseInvoiceModal', 'purchaseInvoiceModalTitle',
    'purchaseInvoiceInfo', 'purchaseInvoiceItemsBody', 'purchaseInvoiceTotal', 'purchaseReturnsPanel',
    'purchaseReturnsPeriodFilter', 'purchaseReturnsCustomDatesGroup', 'purchaseReturnsDateFrom', 'purchaseReturnsDateTo',
    'purchaseReturnsType', 'purchaseReturnsSupplier', 'purchaseReturnsTotal', 'purchaseReturnsCount',
    'purchaseReturnsDevices', 'purchaseReturnsAccessories', 'purchaseReturnsRepairParts', 'purchaseReturnsTotalRefund',
    'purchaseReturnsAvgRefund', 'purchaseReturnsMaxRefund', 'purchaseReturnsReasons', 'dailyPurchaseReturnsChart',
    'purchaseReturnsByReasonChart', 'purchaseReturnsTableCount', 'purchaseReturnsTableBody', 'purchaseReturnsMonthlyBody',
    'invoicesPanel', 'invoicesStats', 'invoicesTotalCount', 'invoicesTotalAmount',
    'invoicesReturnsCount', 'invoicesReturnsAmount', 'invoicePeriodFilter', 'invoiceCustomDatesGroup',
    'invoiceDateFrom', 'invoiceDateTo', 'invoiceTypeFilter', 'invoiceSearchFilter',
    'invoicesTableCount', 'invoicesTableBody', 'invoicesPrevPage', 'invoicesTableCap',
    'invoicesNextPage', 'partnersPanel', 'partnersStats', 'partnersGrossProfit',
    'partnersDeductions', 'partnersNetProfit', 'partnersDistributed', 'partnersDistribution',
    'partnersShareChart', 'partnersProfitChart', 'partnersTableBody', 'distributionsTableBody',
    'cashflowPanel', 'cashflowWalletFilter', 'cashflowPeriodFilter', 'cashflowCustomDatesGroup',
    'cashflowDateFrom', 'cashflowDateTo', 'cashflowStats', 'cashflowWalletCards',
    'cfWalletCash', 'cfWalletMobile', 'cfWalletBank', 'cfWalletTotal',
    'cashInflow', 'cashOutflow', 'netCashflow', 'currentBalance',
    'cfTransferCount', 'cfTransferTotal', 'cashflowTrendChart', 'cashflowTableBody',
    'clientsPanel', 'clientsStats', 'topClientsTableBody', 'topSuppliersTableBody',
    'capitalPanel', 'capitalTotal', 'capitalDevicesCount', 'capitalDevicesCost',
    'capitalAccessoriesCount', 'capitalAccessoriesCost', 'capitalRepairPartsCount', 'capitalRepairPartsCost',
    'capitalStorageCount', 'capitalStorageValue', 'capitalFixedAssetsCount', 'capitalFixedAssetsValue',
    'capitalCashDrawer', 'capitalWalletsContainer', 'capitalWalletCash', 'capitalWalletMobile',
    'capitalWalletBank', 'capitalSafeBalance', 'capitalTotalCash', 'capitalDebtorsCount',
    'capitalReceivables', 'capitalCreditorsCount', 'capitalPayables', 'capitalLoansCount',
    'capitalLoansTotal', 'capitalNetTotal', 'capitalDistChart', 'capitalTrendChart',
    'debtorsTableCount', 'debtorsTableCap', 'debtorsTableBody', 'creditorsTableCount',
    'creditorsTableCap', 'creditorsTableBody', 'profitsPanel', 'profitPeriodFilter',
    'profitCustomDatesGroup', 'profitDateFrom', 'profitDateTo', 'profitTrend',
    'profitsNetProfit', 'profitsPeriodLabel', 'profitsGrossProfit', 'profitsOperatingExpenses',
    'profitsMargin', 'incomeStatementBox', 'profitsTotalRevenue', 'profitsTotalCOGS',
    'profitsGrossProfitLine', 'profitsOpexLine', 'profitsDamagedLine', 'profitsNetProfitLine',
    'profitsMarginLine', 'profitsCapitalRow', 'profitsCapitalLine', 'profitsOwnerRow',
    'profitsOwnerLine', 'pnlDrillModal', 'pnlDrillTitle', 'pnlDrillBody',
    'pnlComparisonBox', 'pnlComparisonBody', 'profitLossIndicator', 'profitLossText',
    'profitLossAmount', 'profitsDeviceProfit', 'profitsAccessoryProfit', 'profitsRepairPartsProfit',
    'profitsRepairsProfit', 'profitsExternalRevenue', 'profitsTransferCommissions', 'profitsGrossProfitTotal',
    'profitsExpenses', 'profitsDamagedPartsLoss', 'profitsTotalExpenses', 'profitsDeviceRevenue',
    'profitsDeviceCost', 'profitsAccessoryRevenue', 'profitsAccessoryCost', 'profitsRepairPartsRevenue',
    'profitsRepairPartsCost', 'profitsRepairsRevenue', 'profitsRepairsPartsCost', 'profitsReturns',
    'dailyProfitChart', 'profitSourcesChart', 'profitTransactionsCount', 'profitTransactionsBody',
    'monthlyProfitBody', 'taxEstimatePanel', 'vatReportMonth', 'vatReportNote',
    'vatReportStatus', 'vatKpiInvoices', 'vatKpiTaxable', 'vatKpiReturned',
    'vatKpiRate', 'vatKpiDue', 'vatReportBody', 'taxEstimateCountry',
    'taxEstimateYear', 'taxManualRateLabel', 'taxManualRate', 'taxAdjustmentGroup',
    'taxBaseAdjustment', 'taxEstimateStatus', 'taxSourceLabel', 'taxSourceValue',
    'taxSourceDesc', 'taxNetProfitValue', 'taxRateLabel', 'taxRateValue',
    'taxRateDesc', 'taxRecordedLabel', 'taxRecordedValue', 'taxProjectedBaseLabel',
    'taxProjectedBaseValue', 'taxProjectedValue', 'taxProjectionNote', 'taxFormulaText',
    'zakatBusinessSection', 'zakatCashValue', 'zakatInventoryValue', 'zakatReceivablesValue',
    'zakatPayablesValue', 'zakatGoldPrice', 'zakatHaulType', 'zakatDoubtfulReceivables',
    'zakatOtherAssets', 'zakatOtherLiabilities', 'zakatBusinessBase', 'zakatBusinessNisab',
    'zakatBusinessAmount', 'zakatBusinessStatus', 'taxDrillModal', 'taxDrillTitle',
    'taxDrillBody', 'expensesPanel', 'expensePeriodFilter', 'expenseCustomDatesGroup',
    'expenseDateFrom', 'expenseDateTo', 'expenseCategoryFilter', 'expensesTotalAmount',
    'expensesPeriodLabel', 'expensesCount', 'expensesAverage', 'expensesTopCategory',
    'expensesTopCategoryAmount', 'expensesCategoryBreakdown', 'expensesCategoryChart', 'expensesTrendChart',
    'expensesTableCount', 'expensesTableBody', 'expensesMonthlyBody', 'moneyTransfersPanel',
    'moneyTransfersPeriodFilter', 'moneyTransfersCustomDatesGroup', 'moneyTransfersDateFrom', 'moneyTransfersDateTo',
    'mtReportTypeFilter', 'mtReportDirFilter', 'mtReportCount', 'mtReportPeriodLabel',
    'mtReportTotalAmount', 'mtReportTotalCommission', 'mtReportAvgCommission', 'mtReportTypeBreakdown',
    'mtReportTypeChart', 'mtReportDirBreakdown', 'mtReportDirChart', 'mtReportTrendChart',
    'mtReportTableCount', 'mtReportTableBody', 'mtReportMonthlyBody', 'lowStockPanel',
    'lowStockStats', 'lsOutOfStock', 'lsLowStock', 'lsTotalValue',
    'lowStockTableBody', 'repairCostModal', 'repairCostTicketInfo', 'repairCostClosedNote',
    'repairCostTotal', 'repairCostDiscountType', 'repairCostDiscountValue', 'repairCostPreview',
    'repairCostWarn', 'repairCostSaveBtn', 'adjustmentModal', 'adjustmentTicketInfo',
    'adjustmentReason', 'adjustmentReasonCount', 'adjustmentErr', 'adjustmentSaveBtn',
    'invoiceDetailsModal', 'invoiceDetailsContent',
  ];
  /* جرد معرّفات employees.html كاملًا. */
  const EMPLOYEE_IDS = [
    'employeesKpi', 'statEmployees', 'statSalaries', 'statSalariesPaid',
    'statAdvances', 'statVacations', 'statAttendance', 'employeesModeToggle',
    'employeesModeLabel', 'salaryDriftAlert', 'employeesPanel', 'searchEmployee',
    'filterDepartment', 'filterStatus', 'employeesBody', 'salariesPanel',
    'searchSalaryEmployee', 'filterSalaryEmployee', 'filterSalaryMonth', 'filterSalaryYear',
    'salariesBody', 'salariesCap', 'salariesPrev', 'salariesNext',
    'advancesPanel', 'totalActiveAdvances', 'totalAdvancesAmount', 'totalPaidAdvances',
    'totalRemainingAdvances', 'searchAdvanceEmployee', 'filterAdvanceEmployee', 'filterAdvanceStatus',
    'advancesBody', 'advancesCap', 'advancesPrev', 'advancesNext',
    'deductionsBody', 'bonusesBody', 'vacationsPanel', 'filterVacationEmployee',
    'filterVacationType', 'filterVacationStatus', 'vacationsBody', 'attendancePanel',
    'searchAttendanceEmployee', 'filterAttendanceEmployee', 'filterAttendanceFrom', 'filterAttendanceTo',
    'filterAttendanceStatus', 'attendanceBody', 'attendanceCap', 'attendancePrev',
    'attendanceNext', 'reportsPanel', 'reportContent', 'employeeModal',
    'employeeModalTitle', 'employeeForm', 'employeeId', 'employeeName',
    'employeeNationalId', 'employeePhone', 'employeeEmail', 'employeeJobTitle',
    'employeeDepartment', 'departmentsList', 'employeeSalaryType', 'employeePayCycle',
    'monthlySalaryGroup', 'employeeSalaryLabel', 'employeeSalary', 'hourlyRateGroup',
    'employeeHourlyRate', 'employeePayCycleHint', 'employeeAllowancesLabel', 'employeeAllowances',
    'employeeCommissionPct', 'employeeShiftStart', 'employeeShiftEnd', 'employeeLateGrace',
    'employeeLateMode', 'employeeLateValueGroup', 'employeeLateValueLabel', 'employeeLateValue',
    'repairCommissionTimingHint', 'employeeRepairIncentiveMode', 'repairTargetFields', 'employeeRepairTargetCount',
    'employeeRepairTargetReward', 'employeeRepairOverType', 'employeeRepairOverValue', 'employeeSalesPct',
    'employeeLinkedUser', 'employeeLinkedUserHint', 'employeeMonthlyTarget', 'employeeTargetScope',
    'employeeTargetReward', 'employeeOverTargetPct', 'employeeVacationBalance', 'employeeHireDate',
    'employeeStatus', 'employeeAddress', 'employeeNotes', 'salaryModal',
    'salaryModalTitle', 'salaryForm', 'salaryId', 'salaryEmployeeId',
    'salaryMonthGroup', 'salaryMonth', 'salaryYear', 'salaryWeekGroup',
    'salaryWeekLabel', 'salaryWeekStatus', 'salaryWeekStart', 'salaryMidMonthWarn',
    'salaryHoursInfo', 'salaryBaseSalary', 'salaryRepairCommission', 'salarySalesCommission',
    'salaryAdvanceDeduction', 'salaryTargetInfo', 'salaryAllowances', 'salaryBonus',
    'salaryOvertime', 'salaryAbsenceDeduction', 'salaryDeductions', 'salaryInsurance',
    'totalEarnings', 'totalDeductions', 'netSalaryDisplay', 'salaryNetSalary',
    'salaryNotes', 'advanceModal', 'advanceModalTitle', 'advanceForm',
    'advanceId', 'advanceEmployeeId', 'advanceAmount', 'advanceInstallments',
    'advanceInstallmentLabel', 'advanceInstallmentAmount', 'advanceStartDate', 'advanceReason',
    'deductionModal', 'deductionForm', 'deductionEmployeeId', 'deductionAmount',
    'deductionReason', 'payslipReportModal', 'payslipReportForm', 'payslipEmployeeId',
    'payslipHint', 'payslipMonth', 'payslipYear', 'bonusModal',
    'bonusForm', 'bonusEmployeeId', 'bonusAmount', 'bonusReason',
    'vacationModal', 'vacationModalTitle', 'vacationForm', 'vacationId',
    'vacationEmployeeId', 'vacationBalance', 'vacationType', 'vacationFromDate',
    'vacationToDate', 'vacationDays', 'vacationReason', 'attendanceModal',
    'attendanceForm', 'attendanceId', 'attendanceEmployeeId', 'attendanceDate',
    'attendanceSessionsContainer', 'legacyTimeRow', 'attendanceCheckIn', 'attendanceCheckOut',
    'attendanceStatus', 'attendanceNotes', 'empStatementModal', 'esName',
    'esFrom', 'esTo', 'esSummary', 'esNote',
    'esTable', 'esBody', 'profileModal', 'profileMonth',
    'profileContent',
  ];
  /* جرد معرّفات users.html كاملًا. */
  const USER_IDS = [
    'usersKpi', 'statTotal', 'statActive', 'statAdmins',
    'statCashiers', 'statOnline', 'usersPanel', 'searchUser',
    'filterRole', 'filterStatus', 'usersBody', 'permissionsPanel',
    'permissionsTableBody', 'activityPanel', 'filterActivityUser', 'filterActivityType',
    'filterActivityFrom', 'filterActivityTo', 'activityCap', 'activityList',
    'sessionsPanel', 'sessionsBody', 'userModal', 'userModalTitle',
    'userForm', 'userId', 'username', 'displayName',
    'passwordLabel', 'password', 'passwordHint', 'role',
    'workBranchGroup', 'workBranch', 'userStatus', 'linkedEmployee',
    'permissionsSection', 'permHomePage', 'permPages', 'permResourcesBox',
    'permResources', 'permCapabilities', 'deleteModal', 'deleteUserId',
    'resetPasswordModal', 'newPasswordInput', 'resetEyeIcon', 'confirmPasswordInput',
    'resetUserId', 'resetPasswordBtn',
  ];
  /* معرّفات جزأي الفروع الثابتة (قوالب الصفوف الديناميكية مستثناة). */
  const BRANCH_IDS = [
    'branchesPage', 'joinBranchBtn', 'newBranchBtn', 'branchesPageError',
    'currentBranchName', 'syncCard', 'syncNowBtn', 'syncBody',
    'branchesTableBody', 'branchesNotice', 'branchFormModal', 'branchModalTitle',
    'closeBranchModalBtn', 'branchForm', 'branchId', 'branchFormError',
    'branchName', 'branchCode', 'branchPhone', 'branchAddress',
    'branchNotes', 'cancelBranchBtn', 'saveBranchBtn', 'joinCodeModal',
    'joinCodeBranch', 'joinCodeErr', 'joinCodeValue', 'joinCodeExpiry',
    'joinCodeCopy', 'joinCodeClose', 'joinTokenModal', 'tokenValue',
    'tokenCopy', 'tokenClose', 'joinBranchModal', 'joinErr',
    'joinCodeInput', 'joinPreview', 'joinPreviewName', 'joinPreviewShop',
    'joinDataWarn', 'joinDataList', 'joinCheck', 'joinGo',
    'joinCancel', 'joinBranchNo', 'joinToken', 'joinBranchName',
    'joinManualGo', 'showTokenBtn', 'branchConfirmModal', 'branchConfirmTitle',
    'closeConfirmBtn', 'branchConfirmText', 'branchConfirmError', 'cancelConfirmBtn',
    'acceptConfirmBtn',
  ];
  const TRANSFER_IDS = [
    'bxfPage', 'bxfSendBtn', 'bxfErr', 'bxfInCount',
    'bxfRecvAll', 'bxfIn', 'bxfOutCount', 'bxfOut',
    'bxfReqInCount', 'bxfReqIn', 'bxfReqSearchBtn', 'bxfReqOutCount',
    'bxfReqOut', 'bxfDeclineModal', 'bxfDeclineDesc', 'bxfDeclineErr',
    'bxfDeclineReason', 'bxfDeclineGo', 'bxfDeclineCancel', 'bxfSendModal',
    'bxfSendErr', 'bxfReqId', 'bxfReqDescField', 'bxfReqDesc',
    'bxfWh', 'bxfType', 'bxfItemSearch', 'bxfItemCount',
    'bxfItem', 'bxfQty', 'bxfBranch', 'bxfNotes',
    'bxfSendGo', 'bxfSendCancel', 'bxfRecvModal', 'bxfRecvDesc',
    'bxfRecvErr', 'bxfRecvWh', 'bxfRecvGo', 'bxfRecvCancel',
    'bxfNote',
  ];
  const PRICING_IDS = [
    'fromDate', 'toDate', 'content',
  ];
  /* المودالات الثابتة في كل شاشة + الديناميكية التي تبنيها سكربتاتهم. */
  const MODAL_IDS = [
    'purchaseInvoiceModal', 'pnlDrillModal', 'taxDrillModal', 'repairCostModal',
    'adjustmentModal', 'invoiceDetailsModal',
    'employeeModal', 'salaryModal', 'advanceModal', 'deductionModal',
    'payslipReportModal', 'bonusModal', 'vacationModal', 'attendanceModal',
    'empStatementModal', 'profileModal',
    'userModal', 'deleteModal', 'resetPasswordModal',
    'branchFormModal', 'joinCodeModal', 'joinTokenModal', 'joinBranchModal',
    'branchConfirmModal', 'bxfDeclineModal', 'bxfSendModal', 'bxfRecvModal',
  ];
  const DYNAMIC_MODAL_IDS = [
    'adminAuthOverlay', 'commReportOverlay', 'salesCommRepOverlay',
    'paySalaryOverlay', 'deductionsOverlay', 'daySummaryModal',
    'mobileInviteModal',
  ];

  const FONT_FACES = [400, 500, 700, 800, 900].map((w) =>
    '@font-face{font-family:\'Tajawal\';font-style:normal;font-weight:' + w
    + ';font-display:swap;src:url(\'app://elos/assets/fonts/tajawal-arabic-'
    + w + '.woff2\') format(\'woff2\');}'
    + '@font-face{font-family:\'Tajawal\';font-style:normal;font-weight:' + w
    + ';font-display:swap;src:url(\'app://elos/assets/fonts/tajawal-latin-'
    + w + '.woff2\') format(\'woff2\');unicode-range:U+0000-00FF,U+2000-206F;}'
  ).join('\n');

  const TOKENS = `
html.temo-admin-redesign, html.temo-admin-shell{
  --tar-green:#0a2e2a; --tar-green-2:#0e3d37; --tar-green-3:#14524a;
  --tar-cream:#f6f2ea; --tar-gold:#d7a13c; --tar-gold-soft:#f3e3bd;
  --tar-bg:#f6f2ea; --tar-card:#ffffff; --tar-card-2:#fbf8f1;
  --tar-text:#17302b; --tar-muted:#687a72; --tar-line:#e4ddd0;
  --tar-field:#fdfbf7; --tar-danger:#9b2c24; --tar-danger-bg:#fdf0ee;
  --tar-danger-line:#ecc3bd; --tar-ok:#176b4d; --tar-ok-bg:#eaf5ef;
  --tar-ok-line:#bfe0cf; --tar-warn:#8a5f10; --tar-warn-bg:#fdf6e0;
  --tar-warn-line:#ecd9a3;
  --tar-shadow:0 14px 34px rgba(10,46,42,.13),0 2px 8px rgba(10,46,42,.07);
  --tar-body:'Tajawal','Segoe UI',system-ui,sans-serif;
  --tar-head:'Noto Kufi Arabic','Tajawal','Segoe UI',system-ui,sans-serif;
}
html.temo-admin-redesign[data-theme="dark"], html.temo-admin-shell[data-theme="dark"]{
  --tar-bg:#071512; --tar-card:#10241f; --tar-card-2:#0c1d19;
  --tar-text:#f1ead9; --tar-muted:#a7b8ae; --tar-line:#29463e;
  --tar-field:#0a1a16; --tar-danger:#f0b3ab; --tar-danger-bg:#3a1d1a;
  --tar-danger-line:#6b3730; --tar-ok:#9fd8bb; --tar-ok-bg:#143327;
  --tar-ok-line:#2c5c46; --tar-warn:#ecc97e; --tar-warn-bg:#33290f;
  --tar-warn-line:#6b571f; --tar-gold-soft:rgba(215,161,60,.16);
  --tar-shadow:0 14px 34px rgba(0,0,0,.45),0 2px 8px rgba(0,0,0,.3);
}
`;

  /* ── الشِل أثناء مسارات الدفعات 8–10 فقط: شريط جانبي أيمن + هيدر ── */
  const SHELL_CSS = FONT_FACES + TOKENS + `
html.temo-admin-shell body{font-family:var(--tar-body);background:var(--tar-bg);color:var(--tar-text)}
html.temo-admin-shell body::before{display:none}
html.temo-admin-shell .custom-titlebar{
  background:var(--tar-green);color:var(--tar-cream);
  border-bottom:2px solid var(--tar-gold);font-family:var(--tar-head);
}
html.temo-admin-shell .titlebar-company,html.temo-admin-shell .titlebar-page-title{color:var(--tar-cream)}
html.temo-admin-shell .titlebar-btn{color:var(--tar-cream);border-radius:8px}
html.temo-admin-shell .titlebar-btn:hover{background:rgba(246,242,234,.14)}
html.temo-admin-shell .titlebar-btn.close:hover{background:#b3402f;color:#fff}
html.temo-admin-shell .main-content{margin-right:218px;background:var(--tar-bg)}
html.temo-admin-shell body.fullscreen-mode .main-content{margin-right:0}
html.temo-admin-shell body.fullscreen-mode .bottom-dock{display:none !important}
html.temo-admin-shell .bottom-dock{
  position:fixed;top:44px;right:0;bottom:0;width:218px;z-index:400;
  display:flex;flex-direction:column;align-items:stretch;justify-content:flex-start;
  gap:0;padding:14px 12px 12px;overflow-y:auto;overflow-x:hidden;
  background:linear-gradient(180deg,var(--tar-green) 0%,#082420 100%);
  border-top:0;border-left:1px solid rgba(215,161,60,.35);
  box-shadow:-8px 0 26px rgba(10,46,42,.22);color:var(--tar-cream);
  scrollbar-width:thin;scrollbar-color:rgba(215,161,60,.55) transparent;
}
html.temo-admin-shell .bottom-dock::before{
  order:-2;content:"ت  تيمو";display:flex;align-items:center;justify-content:center;
  margin:2px 4px 4px;padding:12px 8px;border-radius:16px;
  border:1px solid rgba(215,161,60,.55);background:rgba(246,242,234,.06);
  color:var(--tar-cream);font-family:var(--tar-head);font-size:1.25rem;font-weight:800;
  letter-spacing:.02em;box-shadow:inset 0 0 0 3px rgba(215,161,60,.10);
}
html.temo-admin-shell .bottom-dock::after{
  order:-1;content:"التقارير والإدارة";display:block;text-align:center;margin:0 0 12px;
  color:var(--tar-gold);font-family:var(--tar-head);font-size:.78rem;font-weight:700;
  letter-spacing:.14em;
}
html.temo-admin-shell .dock-nav{
  flex:1 1 auto;display:flex;flex-direction:column;align-items:stretch;
  justify-content:flex-start;gap:3px;min-width:0;overflow:visible;
}
html.temo-admin-shell .dock-sep{width:auto;height:1px;margin:8px 6px;background:rgba(246,242,234,.16)}
html.temo-admin-shell .bottom-dock .nav-item,
html.temo-admin-shell .bottom-dock .nav-dropdown-toggle{
  flex-direction:row;align-items:center;justify-content:flex-start;gap:11px;
  width:100%;min-width:0;padding:10px 12px;border-radius:13px;
  color:rgba(246,242,234,.82) !important;border:1px solid transparent;
  background:transparent !important;
  font-family:var(--tar-head);font-size:.92rem;font-weight:700;text-align:right;
  transition:background .14s,color .14s,border-color .14s;
}
html.temo-admin-shell .bottom-dock .nav-item:hover,
html.temo-admin-shell .bottom-dock .nav-dropdown-toggle:hover{
  background:rgba(246,242,234,.09) !important;color:var(--tar-cream) !important;
  border-color:rgba(215,161,60,.35) !important;
}
html.temo-admin-shell .bottom-dock .nav-item.active{
  background:var(--tar-cream) !important;color:var(--tar-green) !important;
  border-color:var(--tar-gold) !important;
  box-shadow:inset -4px 0 0 var(--tar-gold),0 8px 18px rgba(0,0,0,.22);
}
html.temo-admin-shell .bottom-dock .nav-dropdown.open > .nav-dropdown-toggle,
html.temo-admin-shell .bottom-dock .nav-dropdown:has(.nav-item.active) > .nav-dropdown-toggle{
  background:rgba(215,161,60,.16);color:var(--tar-gold);border-color:rgba(215,161,60,.45);
}
html.temo-admin-shell .bottom-dock .nav-icon{width:22px;height:22px;flex:none;font-size:20px}
html.temo-admin-shell .bottom-dock .nav-icon svg{width:22px;height:22px}
html.temo-admin-shell .bottom-dock .nav-text{flex:1;font-size:.92rem;line-height:1.35;white-space:normal}
html.temo-admin-shell .bottom-dock .nav-caret{
  position:static;width:14px;height:14px;flex:none;opacity:.65;
  transform:rotate(90deg);transition:transform .16s,opacity .16s;
}
html.temo-admin-shell .bottom-dock .nav-dropdown.open .nav-caret{opacity:1;color:var(--tar-gold);transform:rotate(-90deg)}
html.temo-admin-shell .bottom-dock .nav-dropdown{position:relative;margin:0}
html.temo-admin-shell .bottom-dock .nav-dropdown-menu{
  position:static;transform:none;min-width:0;width:100%;margin:3px 0 6px;
  padding:6px;background:rgba(246,242,234,.06);
  border:1px solid rgba(215,161,60,.28);border-radius:14px;box-shadow:none;
  flex-direction:column;gap:2px;
}
html.temo-admin-shell .bottom-dock .nav-dropdown-menu::after{display:none}
html.temo-admin-shell .bottom-dock .nav-dropdown-menu .nav-item{padding:8px 10px;font-size:.86rem;border-radius:10px}
html.temo-admin-shell .bottom-dock .nav-dropdown-menu .nav-icon{width:18px;height:18px}
html.temo-admin-shell .bottom-dock .nav-dropdown-menu .nav-icon svg{width:18px;height:18px}
html.temo-admin-shell .bottom-dock .nav-dropdown-menu .nav-text{font-size:.86rem}
html.temo-admin-shell .bottom-dock .nav-subflyout-menu{
  position:static;display:flex;min-width:0;margin:2px 0 4px;padding:4px 14px 4px 4px;
  background:transparent;border:0;box-shadow:none;flex-direction:column;gap:2px;
}
html.temo-admin-shell .bottom-dock .nav-sub-caret{display:none}
html.temo-admin-shell .dock-user{
  position:static;transform:none;flex:none;display:flex;flex-direction:column;
  align-items:stretch;gap:8px;margin-top:14px;padding-top:12px;
  border-top:1px solid rgba(246,242,234,.16);
}
html.temo-admin-shell .dock-user-card{
  padding:9px 11px;background:rgba(246,242,234,.07);
  border:1px solid rgba(215,161,60,.35);border-radius:14px;
}
html.temo-admin-shell .dock-user .user-avatar{
  width:38px;height:38px;border-radius:12px;background:var(--tar-gold);color:var(--tar-green);
  font-family:var(--tar-head);font-weight:800;
}
html.temo-admin-shell .dock-user .user-info{display:flex}
html.temo-admin-shell .dock-user .user-name{color:var(--tar-cream);font-family:var(--tar-head)}
html.temo-admin-shell .dock-user .user-role{color:var(--tar-gold)}
html.temo-admin-shell .dock-logout{
  height:42px;border-radius:13px;background:rgba(179,64,47,.16);
  border:1px solid rgba(240,179,171,.4);color:#f3c1ba !important;
  font-family:var(--tar-head);font-weight:800;
}
html.temo-admin-shell .dock-logout:hover{background:rgba(179,64,47,.3);color:#fff !important;transform:none}
html.temo-admin-shell .dock-logout-text{display:inline}
html.temo-admin-shell .top-header{
  background:var(--tar-card) !important;border-bottom:1px solid var(--tar-line) !important;
  box-shadow:0 4px 16px rgba(10,46,42,.06);padding:6px 14px;gap:10px;
  height:auto;min-height:var(--header-height,64px);flex-wrap:wrap;
}
html.temo-admin-shell .header-brand-group{flex:none;gap:9px}
html.temo-admin-shell .header-brand-text{max-width:150px}
html.temo-admin-shell .header-brand-text span{display:none}
html.temo-admin-shell .header-brand-group .page-title{white-space:nowrap}
html.temo-admin-shell .header-actions{flex-wrap:wrap;justify-content:flex-end;row-gap:6px;gap:8px}
html.temo-admin-shell .pos-actions{flex-wrap:wrap;gap:7px}
html.temo-admin-shell .pos-btn,html.temo-admin-shell .header-btn{
  padding:6px 8px;font-size:.82rem;white-space:nowrap;
  background:var(--tar-card-2);color:var(--tar-text);
  border:1.5px solid var(--tar-line);border-radius:12px;
  font-family:var(--tar-head);font-weight:700;
  transition:border-color .14s,background .14s,color .14s;
}
html.temo-admin-shell .pos-btn:hover,html.temo-admin-shell .header-btn:hover{
  border-color:var(--tar-gold);background:var(--tar-gold-soft);color:var(--tar-green);
}
html.temo-admin-shell[data-theme="dark"] .pos-btn:hover,
html.temo-admin-shell[data-theme="dark"] .header-btn:hover{background:rgba(215,161,60,.16);color:var(--tar-gold)}
html.temo-admin-shell .header-btn.danger{color:var(--tar-danger);border-color:var(--tar-danger-line)}
html.temo-admin-shell .pos-btn:disabled,html.temo-admin-shell .header-btn:disabled{opacity:.5;cursor:not-allowed}
html.temo-admin-shell .time-display .time-date{display:none}
html.temo-admin-shell .header-btn kbd{display:none}
html.temo-admin-shell .time-display{color:var(--tar-muted);font-weight:700}
html.temo-admin-shell .time-icon{color:#9a6a14}
html.temo-admin-shell .header-logo{
  width:44px;height:44px;border-radius:14px;background:var(--tar-green);
  border:1px solid rgba(215,161,60,.6);
}
html.temo-admin-shell .header-brand-text h1{color:var(--tar-text);font-family:var(--tar-head);font-size:1.05rem}
html.temo-admin-shell .header-brand-sep{background:var(--tar-line)}
html.temo-admin-shell .header-brand-group .page-title h1{
  color:var(--tar-green);font-family:var(--tar-head);font-size:1.15rem;font-weight:800;
}
html.temo-admin-shell[data-theme="dark"] .header-brand-group .page-title h1{color:var(--tar-cream)}
html.temo-admin-shell .page-title-icon{color:var(--tar-gold)}
html.temo-admin-shell #branchScopeSelect{
  background:var(--tar-field);color:var(--tar-text);border:1.5px solid var(--tar-line);
  border-radius:11px;padding:7px 10px;font-family:var(--tar-body);font-weight:700;
}
html.temo-admin-shell .branch-sync-btn{
  background:var(--tar-card-2);color:var(--tar-green);border:1.5px solid var(--tar-line);border-radius:11px;
}
html.temo-admin-shell[data-theme="dark"] .branch-sync-btn{color:var(--tar-gold)}
html.temo-admin-shell #page-container{background:var(--tar-bg)}
html.temo-admin-shell .app-footer{
  background:var(--tar-card);border-top:1px solid var(--tar-line);color:var(--tar-muted);
}
html.temo-admin-shell button:focus-visible,html.temo-admin-shell a:focus-visible,
html.temo-admin-shell select:focus-visible,html.temo-admin-shell input:focus-visible{
  outline:3px solid rgba(215,161,60,.65);outline-offset:2px;
}
/* إشعارات/بحث عام/خروج داخل الشِل أثناء هذه المسارات — تنسيق فقط */
html.temo-admin-shell #toast-container > div{
  background:var(--tar-green) !important;color:var(--tar-cream) !important;
  border:1px solid rgba(215,161,60,.55) !important;border-radius:15px !important;
  box-shadow:0 16px 36px rgba(7,26,23,.35) !important;font-family:var(--tar-body);font-weight:700;
}
html.temo-admin-shell .logout-modal{
  background:var(--tar-card) !important;color:var(--tar-text);
  border:1px solid var(--tar-line) !important;border-radius:22px !important;
  box-shadow:0 28px 70px rgba(7,26,23,.4) !important;font-family:var(--tar-body);
}
html.temo-admin-shell .logout-modal-title{font-family:var(--tar-head);font-weight:800;color:var(--tar-text)}
html.temo-admin-shell .logout-modal-btn{border-radius:13px;font-family:var(--tar-head);font-weight:800;cursor:pointer}
html.temo-admin-shell .logout-modal-btn.confirm{
  background:linear-gradient(120deg,var(--tar-green-2),var(--tar-green));color:var(--tar-cream);
  box-shadow:inset 0 -3px 0 rgba(215,161,60,.85);
}
html.temo-admin-shell .logout-modal-btn.cancel{
  background:var(--tar-card-2);color:var(--tar-text);border:1.5px solid var(--tar-line);
}
@media (max-width:1100px){
  html.temo-admin-shell .main-content{margin-right:76px}
  html.temo-admin-shell .bottom-dock{width:76px;padding:12px 8px}
  html.temo-admin-shell .bottom-dock::before{content:"ت";font-size:1.3rem;padding:10px 4px}
  html.temo-admin-shell .bottom-dock::after{display:none}
  html.temo-admin-shell .bottom-dock .nav-item,
  html.temo-admin-shell .bottom-dock .nav-dropdown-toggle{justify-content:center;padding:10px 4px}
  html.temo-admin-shell .bottom-dock .nav-text{display:none}
  html.temo-admin-shell .bottom-dock .nav-caret{display:none}
  html.temo-admin-shell .bottom-dock .nav-dropdown-menu{padding:4px}
  html.temo-admin-shell .dock-user .user-info{display:none}
  html.temo-admin-shell .dock-logout-text{display:none}
  html.temo-admin-shell .dock-user-card{justify-content:center;padding:6px}
}
@media (prefers-reduced-motion:reduce){
  html.temo-admin-shell *,html.temo-admin-shell *::before,html.temo-admin-shell *::after{
    animation-duration:.01ms !important;animation-iteration-count:1 !important;
    transition-duration:.01ms !important;scroll-behavior:auto !important;
  }
}
`;
  /* ── الفروع وتحويلاتها: أجزاء SPA داخل الشِل ── */
  const BRANCH_CSS = `
html.temo-admin-shell .branches-page-container,
html.temo-admin-shell .bxf-page{
  padding:22px 24px 30px;color:var(--tar-text);font-family:var(--tar-body);
  background:var(--tar-bg);direction:rtl;
}
html.temo-admin-shell .branches-header,html.temo-admin-shell .bxf-head{
  display:flex;align-items:center;justify-content:space-between;gap:16px;flex-wrap:wrap;
  margin-bottom:18px;padding:20px 22px;border-radius:20px;color:var(--tar-cream);
  background:linear-gradient(120deg,var(--tar-green),var(--tar-green-2));
  border:1px solid rgba(215,161,60,.5);border-bottom:3px solid var(--tar-gold);
  box-shadow:var(--tar-shadow);
}
html.temo-admin-shell .branches-title,html.temo-admin-shell .bxf-title{
  margin:0;color:var(--tar-cream);font-family:var(--tar-head);
  font-size:1.55rem;font-weight:800;line-height:1.35;
}
html.temo-admin-shell .branches-subtitle,html.temo-admin-shell .bxf-sub{
  margin:5px 0 0;color:rgba(246,242,234,.78);font-size:.92rem;font-weight:600;
}
html.temo-admin-shell .branch-btn,html.temo-admin-shell .bxf-btn{
  display:inline-flex;align-items:center;justify-content:center;gap:7px;
  padding:10px 16px;cursor:pointer;border-radius:13px;
  font-family:var(--tar-head);font-size:.9rem;font-weight:800;
  border:1.5px solid var(--tar-line);background:var(--tar-card-2);color:var(--tar-text) !important;
  transition:border-color .14s,background .14s,color .14s,filter .14s,transform .14s;
}
html.temo-admin-shell .branch-btn:hover:not(:disabled),
html.temo-admin-shell .bxf-btn:hover:not(:disabled){
  border-color:var(--tar-gold);transform:translateY(-1px);
}
html.temo-admin-shell .branch-btn:active:not(:disabled),
html.temo-admin-shell .bxf-btn:active:not(:disabled){transform:translateY(0)}
html.temo-admin-shell .branch-btn:disabled,html.temo-admin-shell .bxf-btn:disabled{
  opacity:.45;cursor:not-allowed;filter:saturate(.55);
}
html.temo-admin-shell .branch-btn-primary,html.temo-admin-shell .bxf-btn-primary{
  background:linear-gradient(120deg,var(--tar-gold),#c48f2e) !important;
  color:var(--tar-green) !important;border-color:var(--tar-gold) !important;
  box-shadow:0 10px 22px rgba(215,161,60,.3),inset 0 -3px 0 rgba(10,46,42,.35);
}
html.temo-admin-shell .branches-header .branch-btn-secondary,
html.temo-admin-shell .bxf-head .bxf-btn-secondary{
  background:rgba(246,242,234,.09) !important;color:var(--tar-cream) !important;border-color:rgba(246,242,234,.35) !important;
}
html.temo-admin-shell .branch-btn-secondary,html.temo-admin-shell .bxf-btn-secondary{
  background:var(--tar-card) !important;color:var(--tar-text) !important;
}
html.temo-admin-shell .branch-btn-success,html.temo-admin-shell .bxf-btn-success{
  background:linear-gradient(120deg,var(--tar-green-3),var(--tar-green-2)) !important;
  color:var(--tar-cream) !important;border-color:var(--tar-green-2) !important;
  box-shadow:inset 0 -3px 0 rgba(215,161,60,.85);
}
html.temo-admin-shell .branch-btn-danger,html.temo-admin-shell .bxf-btn-danger{
  background:var(--tar-danger-bg) !important;color:var(--tar-danger) !important;
  border-color:var(--tar-danger-line) !important;
}
html.temo-admin-shell .branch-btn-danger:hover:not(:disabled),
html.temo-admin-shell .bxf-btn-danger:hover:not(:disabled){background:#b3402f !important;color:#fff !important}
html.temo-admin-shell .branch-btn-warning{
  background:var(--tar-warn-bg) !important;color:var(--tar-warn) !important;
  border-color:var(--tar-warn-line) !important;
}
html.temo-admin-shell .branch-btn-sm,html.temo-admin-shell .bxf-btn-sm{
  padding:7px 11px;font-size:.8rem;border-radius:11px;
}
html.temo-admin-shell .tar-btn-icon{display:inline-flex;flex:none}
html.temo-admin-shell .tar-btn-icon svg{width:17px;height:17px}
html.temo-admin-shell .current-branch-card{
  display:flex;align-items:center;gap:17px;margin-bottom:16px;padding:20px 22px;
  background:linear-gradient(120deg,var(--tar-green),var(--tar-green-2));
  border:1px solid rgba(215,161,60,.5);border-radius:20px;color:var(--tar-cream);
  box-shadow:var(--tar-shadow);
}
html.temo-admin-shell .current-icon{
  width:56px;height:56px;flex:0 0 56px;display:grid;place-items:center;border-radius:16px;
  background:rgba(215,161,60,.18);border:1px solid rgba(215,161,60,.55);color:var(--tar-gold);
  font-size:0;
}
html.temo-admin-shell .current-label{color:var(--tar-gold);font-size:.82rem;font-weight:800}
html.temo-admin-shell .current-name{
  margin-top:4px;color:var(--tar-cream);font-family:var(--tar-head);
  font-size:1.3rem;font-weight:800;
}
html.temo-admin-shell .current-code{color:var(--tar-gold);font-weight:800}
html.temo-admin-shell .sync-card,html.temo-admin-shell .branches-panel,
html.temo-admin-shell .bxf-panel{
  margin-bottom:16px;background:var(--tar-card);border:1px solid var(--tar-line);
  border-radius:20px;box-shadow:var(--tar-shadow);overflow:hidden;color:var(--tar-text);
}
html.temo-admin-shell .sync-card{padding:18px 20px}
html.temo-admin-shell .sync-head{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap}
html.temo-admin-shell .sync-title,html.temo-admin-shell .branches-panel .panel-head,
html.temo-admin-shell .bxf-panel-head{
  font-family:var(--tar-head);font-weight:800;color:var(--tar-text);font-size:1.02rem;
}
html.temo-admin-shell .branches-panel .panel-head,html.temo-admin-shell .bxf-panel-head{
  display:flex;align-items:center;gap:10px;padding:16px 20px;
  background:var(--tar-card-2);border-bottom:1px solid var(--tar-line);
}
html.temo-admin-shell .sync-body{
  margin-top:13px;display:flex;flex-wrap:wrap;gap:10px 22px;align-items:center;
  font-size:.92rem;color:var(--tar-text);
}
html.temo-admin-shell .sync-stat{display:flex;align-items:baseline;gap:6px}
html.temo-admin-shell .sync-stat b{color:var(--tar-green);font-size:1.05rem;font-weight:800}
html.temo-admin-shell[data-theme="dark"] .sync-stat b{color:var(--tar-gold)}
html.temo-admin-shell .sync-label{color:var(--tar-muted);font-weight:600}
html.temo-admin-shell .sync-pill,html.temo-admin-shell .branch-badge,
html.temo-admin-shell .bxf-pill,html.temo-admin-shell .bxf-count{
  display:inline-flex;align-items:center;padding:3px 11px;border-radius:999px;
  font-size:.78rem;font-weight:800;white-space:nowrap;
  background:var(--tar-card-2);color:var(--tar-muted);border:1px solid var(--tar-line);
}
html.temo-admin-shell .sync-pill.on,html.temo-admin-shell .badge-active,
html.temo-admin-shell .bxf-pill.received{
  background:var(--tar-ok-bg);color:var(--tar-ok);border-color:var(--tar-ok-line);
}
html.temo-admin-shell .sync-pill.warn,html.temo-admin-shell .badge-hq,
html.temo-admin-shell .bxf-pill.open,html.temo-admin-shell .bxf-count.warn{
  background:var(--tar-warn-bg);color:var(--tar-warn);border-color:var(--tar-warn-line);
}
html.temo-admin-shell .sync-pill.bad,html.temo-admin-shell .badge-inactive,
html.temo-admin-shell .bxf-pill.declined,html.temo-admin-shell .bxf-pill.unavailable{
  background:var(--tar-danger-bg);color:var(--tar-danger);border-color:var(--tar-danger-line);
}
html.temo-admin-shell .badge-device,html.temo-admin-shell .bxf-pill.sent{
  background:var(--tar-gold-soft);color:#6d4c0d;border-color:var(--tar-gold);
}
html.temo-admin-shell[data-theme="dark"] .badge-device,
html.temo-admin-shell[data-theme="dark"] .bxf-pill.sent{color:var(--tar-gold)}
html.temo-admin-shell .sync-err{flex-basis:100%;color:var(--tar-danger);font-weight:700;font-size:.86rem}
html.temo-admin-shell .branches-page-container .table-wrap{overflow-x:auto}
html.temo-admin-shell .branches-page-container table{
  width:100%;border-collapse:collapse;min-width:850px;background:var(--tar-card);
}
html.temo-admin-shell[data-theme] .branches-page-container table thead th{
  padding:13px 16px;text-align:right;background:var(--tar-green) !important;color:var(--tar-cream) !important;
  font-family:var(--tar-head);font-size:.84rem;font-weight:800;white-space:nowrap;
  border-bottom:2px solid var(--tar-gold);
}
html.temo-admin-shell .branches-page-container td{
  padding:13px 16px;text-align:right;border-bottom:1px solid var(--tar-line);
  vertical-align:middle;color:var(--tar-text);
}
html.temo-admin-shell .branches-page-container tbody tr{transition:background .12s}
html.temo-admin-shell .branches-page-container tbody tr:hover{background:var(--tar-card-2)}
html.temo-admin-shell .branches-page-container tbody tr:last-child td{border-bottom:0}
html.temo-admin-shell .code-cell{font-weight:800;color:var(--tar-green)}
html.temo-admin-shell[data-theme="dark"] .code-cell{color:var(--tar-gold)}
html.temo-admin-shell .branches-page-container .actions{display:flex;flex-wrap:wrap;gap:6px}
html.temo-admin-shell .empty-row,html.temo-admin-shell .bxf-empty{
  padding:48px 20px;text-align:center;color:var(--tar-muted);font-weight:700;
  background:var(--tar-card-2);
}
html.temo-admin-shell .branches-error,html.temo-admin-shell .bxf-err,
html.temo-admin-shell .branches-modal .modal-error{
  margin-bottom:14px;padding:12px 15px;border-radius:14px;font-weight:700;
  color:var(--tar-danger) !important;background:var(--tar-danger-bg) !important;
  border:1px solid var(--tar-danger-line) !important;
}
html.temo-admin-shell .branches-notice,html.temo-admin-shell .bxf-note{
  position:fixed;z-index:2100;left:24px;bottom:24px;max-width:min(420px,calc(100vw - 48px));
  padding:14px 18px;border-radius:15px;color:var(--tar-cream);
  background:var(--tar-green);border:1px solid rgba(215,161,60,.55);
  box-shadow:0 16px 36px rgba(7,26,23,.35);font-family:var(--tar-body);font-weight:700;
  opacity:0;transform:translateY(15px);pointer-events:none;transition:.22s ease;
}
html.temo-admin-shell .branches-notice.show,html.temo-admin-shell .bxf-note.show{
  opacity:1;transform:translateY(0);
}
html.temo-admin-shell .branches-notice.success,html.temo-admin-shell .bxf-note.success{
  background:linear-gradient(120deg,var(--tar-green-2),var(--tar-green));
}
html.temo-admin-shell .branches-notice.error,html.temo-admin-shell .bxf-note.error{background:#8f2a20}
html.temo-admin-shell .bxf-note.warning{background:#8a5f10}
html.temo-admin-shell .bxf-grid{display:grid;grid-template-columns:1fr 1fr;gap:16px}
html.temo-admin-shell .bxf-grid + .bxf-grid{margin-top:16px}
html.temo-admin-shell .bxf-list{max-height:460px;overflow-y:auto}
html.temo-admin-shell .bxf-item{
  display:flex;align-items:center;justify-content:space-between;gap:12px;
  padding:14px 18px;border-bottom:1px solid var(--tar-line);color:var(--tar-text);
  transition:background .12s;
}
html.temo-admin-shell .bxf-item:last-child{border-bottom:0}
html.temo-admin-shell .bxf-item:hover{background:var(--tar-card-2)}
html.temo-admin-shell .bxf-item-name{font-weight:800;color:var(--tar-text)}
html.temo-admin-shell .bxf-item-meta{margin-top:3px;color:var(--tar-muted);font-size:.83rem;font-weight:600}
html.temo-admin-shell .bxf-row-actions{display:flex;gap:6px;flex-wrap:wrap;justify-content:flex-end}
/* مودالات الفروع والتحويلات */
html.temo-admin-shell .branches-modal,html.temo-admin-shell .bxf-modal{
  background:rgba(7,26,23,.62) !important;backdrop-filter:blur(5px);
  -webkit-backdrop-filter:blur(5px);font-family:var(--tar-body);direction:rtl;
}
html.temo-admin-shell .branches-modal-card,html.temo-admin-shell .bxf-card{
  background:var(--tar-card) !important;color:var(--tar-text);
  border:1px solid var(--tar-line) !important;border-radius:22px !important;
  box-shadow:0 28px 70px rgba(7,26,23,.4) !important;overflow-y:auto;
  animation:tar-modal-in .18s ease both;
}
@keyframes tar-modal-in{from{opacity:0;transform:translateY(10px) scale(.99)}to{opacity:1;transform:none}}
html.temo-admin-shell .branches-modal .modal-head{
  display:flex;align-items:center;justify-content:space-between;gap:12px;
  padding:18px 22px;color:var(--tar-cream);
  background:linear-gradient(120deg,var(--tar-green),var(--tar-green-2));
  border-bottom:3px solid var(--tar-gold);
}
html.temo-admin-shell .branches-modal .modal-head h3{
  margin:0;color:var(--tar-cream);font-family:var(--tar-head);font-size:1.12rem;font-weight:800;
}
html.temo-admin-shell .branches-modal .modal-close{
  width:36px;height:36px;border-radius:11px;cursor:pointer;font-size:20px;
  background:rgba(246,242,234,.1);color:var(--tar-cream);
  border:1px solid rgba(246,242,234,.35);transition:background .14s;
}
html.temo-admin-shell .branches-modal .modal-close:hover{background:#b3402f;color:#fff}
html.temo-admin-shell .branches-modal .modal-body{padding:22px}
html.temo-admin-shell .bxf-card{padding:24px}
html.temo-admin-shell .bxf-card h2,html.temo-admin-shell .branches-modal .modal-body h2,
html.temo-admin-shell .branches-modal .modal-body h3{
  color:var(--tar-text);font-family:var(--tar-head);font-weight:800;
}
html.temo-admin-shell .branches-modal label,html.temo-admin-shell .bxf-field label{
  display:block;margin-bottom:7px;color:var(--tar-text);
  font-size:.86rem;font-weight:800;font-family:var(--tar-head);
}
html.temo-admin-shell .branches-modal label.required::after{content:' *';color:var(--tar-danger)}
html.temo-admin-shell .branches-modal input,html.temo-admin-shell .branches-modal textarea,
html.temo-admin-shell .bxf-field select,html.temo-admin-shell .bxf-field input{
  width:100%;padding:11px 13px;background:var(--tar-field) !important;
  color:var(--tar-text) !important;border:1.5px solid var(--tar-line) !important;
  border-radius:13px !important;font-family:var(--tar-body);font-weight:600;
  transition:border-color .14s,box-shadow .14s;
}
html.temo-admin-shell .branches-modal input:hover,html.temo-admin-shell .bxf-field input:hover,
html.temo-admin-shell .bxf-field select:hover{border-color:var(--tar-gold) !important}
html.temo-admin-shell .branches-modal input:focus,html.temo-admin-shell .branches-modal textarea:focus,
html.temo-admin-shell .bxf-field select:focus,html.temo-admin-shell .bxf-field input:focus{
  outline:0;border-color:var(--tar-green) !important;
  box-shadow:0 0 0 4px rgba(215,161,60,.25) !important;
}
html.temo-admin-shell[data-theme="dark"] .branches-modal input:focus,
html.temo-admin-shell[data-theme="dark"] .bxf-field input:focus{border-color:var(--tar-gold) !important}
html.temo-admin-shell .branches-modal input::placeholder,
html.temo-admin-shell .bxf-field input::placeholder{color:var(--tar-muted)}
html.temo-admin-shell .branches-modal .form-row{display:grid;grid-template-columns:1fr 1fr;gap:15px}
html.temo-admin-shell .branches-modal .form-group,
html.temo-admin-shell .branches-modal .branch-field,
html.temo-admin-shell .bxf-field{margin-bottom:15px}
html.temo-admin-shell .branches-modal details{
  background:var(--tar-card-2);border:1px solid var(--tar-line);
  border-radius:15px;padding:13px 15px;
}
html.temo-admin-shell .branches-modal summary{
  cursor:pointer;color:var(--tar-text);font-family:var(--tar-head);font-weight:800;
}
html.temo-admin-shell #joinCodeValue{
  background:var(--tar-gold-soft) !important;border:1.5px dashed var(--tar-gold) !important;
  border-radius:16px !important;color:var(--tar-green);
}
html.temo-admin-shell[data-theme="dark"] #joinCodeValue{color:var(--tar-gold)}
html.temo-admin-shell #joinPreview{
  background:var(--tar-ok-bg) !important;border:1px solid var(--tar-ok-line) !important;
  border-radius:15px !important;color:var(--tar-text);
}
html.temo-admin-shell #joinDataWarn{
  background:var(--tar-warn-bg) !important;border:1px solid var(--tar-warn-line) !important;
  border-radius:13px !important;color:var(--tar-text);
}
html.temo-admin-shell .branch-modal-actions,html.temo-admin-shell .branches-modal .modal-actions,
html.temo-admin-shell .bxf-actions{
  display:flex;flex-wrap:wrap;justify-content:flex-end;gap:9px;
  padding-top:16px;border-top:1px solid var(--tar-line);
}
html.temo-admin-shell .branches-modal .confirm-text{
  line-height:1.9;white-space:pre-line;color:var(--tar-text);font-weight:600;
}
html.temo-admin-shell .bxf-search{position:relative}
html.temo-admin-shell .bxf-search span{color:var(--tar-muted);font-weight:800}
/* قفل إعادة التشغيل بعد الربط */
html.temo-admin-shell .branches-restart-lock{
  background:rgba(7,21,18,.96);font-family:var(--tar-body);
}
html.temo-admin-shell .branches-restart-lock .lock-card{
  border:1px solid rgba(215,161,60,.55);border-radius:22px;
  background:linear-gradient(160deg,var(--tar-green),#082420);
  box-shadow:0 25px 80px rgba(0,0,0,.5);color:var(--tar-cream);
}
html.temo-admin-shell .branches-restart-lock h2{
  color:var(--tar-gold);font-family:var(--tar-head);font-weight:800;
}
@media (max-width:1100px){
  html.temo-admin-shell .bxf-grid{grid-template-columns:1fr}
}
@media (max-width:700px){
  html.temo-admin-shell .branches-page-container,html.temo-admin-shell .bxf-page{padding:14px}
  html.temo-admin-shell .branches-modal .form-row{grid-template-columns:1fr;gap:0}
}
`;
  /* ── صفحات الإطار: تقارير/موظفون/مستخدمون/هامش ── */
  const CSS = FONT_FACES + TOKENS + `
html.temo-admin-redesign body{
  font-family:var(--tar-body);background:var(--tar-bg) !important;color:var(--tar-text);
}
html.temo-admin-redesign h1,html.temo-admin-redesign h2,html.temo-admin-redesign h3,
html.temo-admin-redesign h4,html.temo-admin-redesign button{font-family:var(--tar-head)}
html.temo-admin-redesign input,html.temo-admin-redesign select,
html.temo-admin-redesign textarea{font-family:var(--tar-body)}
html.temo-admin-redesign button:focus-visible,html.temo-admin-redesign a:focus-visible,
html.temo-admin-redesign input:focus-visible,html.temo-admin-redesign select:focus-visible,
html.temo-admin-redesign textarea:focus-visible,html.temo-admin-redesign .tab:focus-visible{
  outline:3px solid rgba(215,161,60,.65);outline-offset:2px;
}
html.temo-admin-redesign ::-webkit-scrollbar{width:9px;height:9px}
html.temo-admin-redesign ::-webkit-scrollbar-thumb{background:rgba(215,161,60,.5);border-radius:99px}
html.temo-admin-redesign ::-webkit-scrollbar-track{background:transparent}
html.temo-admin-redesign .tar-btn-icon{display:inline-flex;flex:none;vertical-align:-3px}
html.temo-admin-redesign .tar-btn-icon svg{width:18px;height:18px}
html.temo-admin-redesign .container.wh-wrap{
  max-width:none;margin:0;padding:20px 22px 30px;background:var(--tar-bg);
}
/* ترويسة الشاشة: بطاقة خضراء داكنة بعنوان كوفي وإجراء أساسي ذهبي */
html.temo-admin-redesign .wh-head{
  display:flex;align-items:center;justify-content:space-between;gap:16px;flex-wrap:wrap;
  margin-bottom:16px;padding:20px 22px;border-radius:20px;color:var(--tar-cream);
  background:linear-gradient(120deg,var(--tar-green),var(--tar-green-2)) !important;
  border:1px solid rgba(215,161,60,.5);border-bottom:3px solid var(--tar-gold);
  box-shadow:var(--tar-shadow);
}
html.temo-admin-redesign .wh-head h1,html.temo-admin-redesign .wh-title{
  margin:0;color:var(--tar-cream) !important;font-family:var(--tar-head);
  font-size:1.55rem;font-weight:800;line-height:1.35;
  display:flex;align-items:center;gap:10px;
}
html.temo-admin-redesign .wh-head h1 svg,html.temo-admin-redesign .wh-title svg{color:var(--tar-gold)}
html.temo-admin-redesign .wh-head p,html.temo-admin-redesign .wh-sub{
  margin:5px 0 0;color:rgba(246,242,234,.78) !important;font-size:.92rem;font-weight:600;
}
html.temo-admin-redesign .wh-head-actions{display:flex;gap:9px;flex-wrap:wrap}
/* أزرار */
html.temo-admin-redesign .btn,html.temo-admin-redesign .btn-filter{
  display:inline-flex;align-items:center;justify-content:center;gap:7px;
  padding:10px 17px;cursor:pointer;border-radius:13px;
  font-family:var(--tar-head);font-size:.92rem;font-weight:800;
  border:1.5px solid var(--tar-line);background:var(--tar-card);color:var(--tar-text);
  transition:border-color .14s,background .14s,color .14s,filter .14s,transform .14s;
}
html.temo-admin-redesign .btn:hover:not(:disabled),
html.temo-admin-redesign .btn-filter:hover:not(:disabled){
  border-color:var(--tar-gold);transform:translateY(-1px);
}
html.temo-admin-redesign .btn:active:not(:disabled){transform:translateY(0)}
html.temo-admin-redesign .btn:disabled,html.temo-admin-redesign .btn-filter:disabled{
  opacity:.45;cursor:not-allowed;filter:saturate(.55);
}
html.temo-admin-redesign .btn-primary,html.temo-admin-redesign .btn-filter{
  background:linear-gradient(120deg,var(--tar-gold),#c48f2e) !important;
  color:var(--tar-green) !important;border-color:var(--tar-gold) !important;
  box-shadow:0 10px 22px rgba(215,161,60,.3),inset 0 -3px 0 rgba(10,46,42,.35);
}
html.temo-admin-redesign .wh-head .btn-secondary{
  background:rgba(246,242,234,.09) !important;color:var(--tar-cream) !important;
  border-color:rgba(246,242,234,.35) !important;box-shadow:none;
}
html.temo-admin-redesign .btn-secondary{
  background:var(--tar-card) !important;color:var(--tar-text) !important;
}
html.temo-admin-redesign .btn-success,html.temo-admin-redesign .btn-purple{
  background:linear-gradient(120deg,var(--tar-green-3),var(--tar-green-2)) !important;
  color:var(--tar-cream) !important;border-color:var(--tar-green-2) !important;
  box-shadow:inset 0 -3px 0 rgba(215,161,60,.85);
}
html.temo-admin-redesign .btn-danger{
  background:var(--tar-danger-bg) !important;color:var(--tar-danger) !important;
  border-color:var(--tar-danger-line) !important;
}
html.temo-admin-redesign .btn-danger:hover:not(:disabled){
  background:#b3402f !important;color:#fff !important;
}
html.temo-admin-redesign .btn-warning{
  background:var(--tar-warn-bg) !important;color:var(--tar-warn) !important;
  border-color:var(--tar-warn-line) !important;
}
html.temo-admin-redesign .btn-sm{padding:7px 12px;font-size:.83rem;border-radius:11px}
/* مؤشرات KPI: كروت بيضاء */
html.temo-admin-redesign .kpi-strip{
  display:flex;gap:10px;flex-wrap:wrap;align-items:stretch;
  margin-bottom:14px;padding:2px;background:transparent;border:0;box-shadow:none;overflow:visible;
}
html.temo-admin-redesign .kpi-sep{display:none}
html.temo-admin-redesign .kpi-chip{
  flex:1 1 150px;display:flex;align-items:center;gap:8px;padding:13px 15px;
  background:var(--tar-card);border:1px solid var(--tar-line);border-radius:16px;
  box-shadow:0 3px 10px rgba(10,46,42,.05);color:var(--tar-muted);
  font-weight:700;font-size:.88rem;
}
html.temo-admin-redesign .kpi-chip svg{color:#9a6a14;flex:none}
html.temo-admin-redesign[data-theme="dark"] .kpi-chip svg{color:var(--tar-gold)}
html.temo-admin-redesign .kpi-chip strong{
  margin-inline-start:auto;color:var(--tar-green);font-family:var(--tar-head);
  font-size:1.12rem;font-weight:800;
}
html.temo-admin-redesign[data-theme="dark"] .kpi-chip strong{color:var(--tar-gold)}
html.temo-admin-redesign .kpi-cur{color:var(--tar-muted);font-size:.78rem;font-weight:700}
/* تبويبات الموظفين/المستخدمين */
html.temo-admin-redesign .tabs{
  display:flex;gap:8px;flex-wrap:wrap;align-items:center;
  margin-bottom:14px;padding:8px;background:var(--tar-card);
  border:1px solid var(--tar-line);border-radius:17px;box-shadow:0 3px 10px rgba(10,46,42,.05);
}
html.temo-admin-redesign .tab{
  display:inline-flex;align-items:center;gap:8px;padding:10px 17px;cursor:pointer;
  background:var(--tar-card-2);color:var(--tar-text);
  border:1.5px solid var(--tar-line);border-radius:13px;
  font-family:var(--tar-head);font-weight:800;font-size:.93rem;
  transition:border-color .14s,background .14s,color .14s;
}
html.temo-admin-redesign .tab:hover{border-color:var(--tar-gold)}
html.temo-admin-redesign[data-theme] body .tabs .tab.active{
  background:var(--tar-green) !important;color:var(--tar-cream) !important;
  border-color:var(--tar-green) !important;
  box-shadow:inset 0 -3px 0 var(--tar-gold),0 8px 18px rgba(10,46,42,.22);
}
html.temo-admin-redesign #salaryDriftAlert{
  background:var(--tar-warn-bg) !important;border:1px solid var(--tar-warn-line) !important;
  border-radius:14px !important;color:var(--tar-warn);padding:12px 15px !important;
}
/* لوحات وأقسام */
html.temo-admin-redesign .panel{
  background:transparent;border:0;box-shadow:none;padding:0;margin-bottom:16px;
}
html.temo-admin-redesign .section-header{
  display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;
  margin-bottom:12px;padding:16px 19px;background:var(--tar-card);
  border:1px solid var(--tar-line);border-radius:18px;box-shadow:0 3px 10px rgba(10,46,42,.05);
}
html.temo-admin-redesign .section-title{
  margin:0;color:var(--tar-text);font-family:var(--tar-head);
  font-size:1.14rem;font-weight:800;display:flex;align-items:center;gap:9px;
}
html.temo-admin-redesign .section-title .tar-btn-icon{color:#9a6a14}
html.temo-admin-redesign[data-theme="dark"] .section-title .tar-btn-icon{color:var(--tar-gold)}
html.temo-admin-redesign .section-actions{display:flex;gap:8px;flex-wrap:wrap}
html.temo-admin-redesign .filters,html.temo-admin-redesign .filter-bar,
html.temo-admin-redesign .filters-bar,html.temo-admin-redesign .date-filters,
html.temo-admin-redesign .report-period-filter-bar{
  display:flex;gap:12px;flex-wrap:wrap;align-items:flex-end;
  margin-bottom:14px;padding:15px 17px;background:var(--tar-card);
  border:1px solid var(--tar-line);border-radius:17px;box-shadow:0 3px 10px rgba(10,46,42,.05);
}
html.temo-admin-redesign .filter-group{display:flex;flex-direction:column;gap:6px;flex:1 1 170px;min-width:150px}
html.temo-admin-redesign .filter-group label,html.temo-admin-redesign .date-label{
  color:var(--tar-text);font-size:.84rem;font-weight:800;font-family:var(--tar-head);
}
html.temo-admin-redesign .date-group{display:flex;align-items:center;gap:8px}
/* حقول */
html.temo-admin-redesign .form-input,html.temo-admin-redesign .form-select,
html.temo-admin-redesign .form-textarea,html.temo-admin-redesign .filter-input,
html.temo-admin-redesign .date-input,html.temo-admin-redesign .reports-search,
html.temo-admin-redesign .filter-group input,html.temo-admin-redesign .filter-group select{
  width:100%;box-sizing:border-box;padding:11px 13px;background:var(--tar-field) !important;color:var(--tar-text) !important;
  border:1.5px solid var(--tar-line) !important;border-radius:13px !important;
  font-weight:600;transition:border-color .14s,box-shadow .14s;
}
html.temo-admin-redesign .form-input:hover,html.temo-admin-redesign .form-select:hover,
html.temo-admin-redesign .filter-input:hover,html.temo-admin-redesign .date-input:hover{
  border-color:var(--tar-gold) !important;
}
html.temo-admin-redesign .form-input:focus,html.temo-admin-redesign .form-select:focus,
html.temo-admin-redesign .form-textarea:focus,html.temo-admin-redesign .filter-input:focus,
html.temo-admin-redesign .date-input:focus,html.temo-admin-redesign .reports-search:focus,
html.temo-admin-redesign .filter-group input:focus,html.temo-admin-redesign .filter-group select:focus{
  outline:0;border-color:var(--tar-green) !important;
  box-shadow:0 0 0 4px rgba(215,161,60,.25) !important;
}
html.temo-admin-redesign[data-theme="dark"] .form-input:focus,
html.temo-admin-redesign[data-theme="dark"] .date-input:focus{border-color:var(--tar-gold) !important}
html.temo-admin-redesign input::placeholder,html.temo-admin-redesign textarea::placeholder{
  color:var(--tar-muted);
}
html.temo-admin-redesign input:disabled,html.temo-admin-redesign select:disabled,
html.temo-admin-redesign textarea:disabled{opacity:.55;cursor:not-allowed}
html.temo-admin-redesign input[type="checkbox"],html.temo-admin-redesign input[type="radio"]{
  accent-color:var(--tar-green);width:17px;height:17px;cursor:pointer;
}
html.temo-admin-redesign .form-group{margin-bottom:14px}
html.temo-admin-redesign .form-label{
  display:block;margin-bottom:7px;color:var(--tar-text);
  font-size:.88rem;font-weight:800;font-family:var(--tar-head);
}
html.temo-admin-redesign .form-label.required::after,
html.temo-admin-redesign .required .form-label::after{color:var(--tar-danger)}
html.temo-admin-redesign .form-hint{color:var(--tar-muted);font-size:.8rem;font-weight:600;line-height:1.7}
html.temo-admin-redesign .form-row{display:grid;grid-template-columns:1fr 1fr;gap:14px}
html.temo-admin-redesign .form-row-3{display:grid;grid-template-columns:repeat(3,1fr);gap:14px}
html.temo-admin-redesign .form-row-4{display:grid;grid-template-columns:repeat(4,1fr);gap:14px}
html.temo-admin-redesign .form-section-title{
  margin:18px 0 12px;padding:11px 15px;border-radius:13px;
  background:var(--tar-gold-soft);border:1px solid var(--tar-gold);
  color:var(--tar-text);font-family:var(--tar-head);font-weight:800;
}
/* جداول */
html.temo-admin-redesign .table-wrapper,html.temo-admin-redesign .wh-table-wrap,
html.temo-admin-redesign .table-container,html.temo-admin-redesign .table-card{
  background:var(--tar-card);border:1px solid var(--tar-line);border-radius:18px;
  box-shadow:0 3px 10px rgba(10,46,42,.05);overflow:hidden;margin-bottom:14px;
}
html.temo-admin-redesign .table-scroll{overflow:auto}
html.temo-admin-redesign .wh-table{width:100%;border-collapse:collapse;background:var(--tar-card)}
html.temo-admin-redesign[data-theme] body .wh-table thead th{
  padding:12px 13px;text-align:right;background:var(--tar-green) !important;
  color:var(--tar-cream) !important;font-family:var(--tar-head);
  font-size:.85rem;font-weight:800;white-space:nowrap;
  border-bottom:2px solid var(--tar-gold);
}
html.temo-admin-redesign .wh-table td{
  padding:10px 13px;border-bottom:1px solid var(--tar-line);
  color:var(--tar-text);vertical-align:middle;
}
html.temo-admin-redesign .wh-table tbody tr{transition:background .12s}
html.temo-admin-redesign .wh-table tbody tr:hover{background:var(--tar-card-2)}
html.temo-admin-redesign .wh-table tbody tr:last-child td{border-bottom:0}
html.temo-admin-redesign .table-header,html.temo-admin-redesign .table-title{
  font-family:var(--tar-head);font-weight:800;color:var(--tar-text);
}
html.temo-admin-redesign .table-actions{display:flex;gap:7px;flex-wrap:wrap}
html.temo-admin-redesign .actions-cell,html.temo-admin-redesign .wh-row-actions{
  display:flex;gap:5px;flex-wrap:wrap;align-items:center;
}
html.temo-admin-redesign .wh-row-btn{
  display:inline-flex;align-items:center;justify-content:center;gap:5px;
  padding:7px 10px;cursor:pointer;border-radius:10px;
  background:var(--tar-card-2);color:var(--tar-text);
  border:1.5px solid var(--tar-line);font-family:var(--tar-head);
  font-size:.8rem;font-weight:800;transition:border-color .14s,background .14s;
}
html.temo-admin-redesign .wh-row-btn:hover{border-color:var(--tar-gold);background:var(--tar-gold-soft)}
html.temo-admin-redesign .wh-menu,html.temo-admin-redesign .wh-menu-list{
  background:var(--tar-card) !important;border:1.5px solid var(--tar-gold) !important;
  border-radius:15px !important;box-shadow:var(--tar-shadow);color:var(--tar-text);
  overflow:hidden;padding:6px;
}
html.temo-admin-redesign .wh-menu-item{
  display:flex;align-items:center;gap:8px;width:100%;padding:9px 12px;cursor:pointer;
  background:transparent;border:0;border-radius:10px;color:var(--tar-text);
  font-family:var(--tar-head);font-weight:700;text-align:right;
}
html.temo-admin-redesign .wh-menu-item:hover{background:var(--tar-gold-soft)}
html.temo-admin-redesign .wh-menu-item--danger{color:var(--tar-danger)}
html.temo-admin-redesign .employees-pager{
  display:flex;gap:7px;align-items:center;justify-content:center;
  padding:13px;color:var(--tar-muted);font-weight:700;
}
html.temo-admin-redesign .employees-pager button{
  padding:8px 14px;cursor:pointer;border-radius:11px;background:var(--tar-card);
  color:var(--tar-text);border:1.5px solid var(--tar-line);
  font-family:var(--tar-head);font-weight:800;
}
html.temo-admin-redesign .employees-pager button:hover:not(:disabled){border-color:var(--tar-gold)}
html.temo-admin-redesign .employees-pager button:disabled{opacity:.45;cursor:not-allowed}
/* شارات وحالات */
html.temo-admin-redesign .badge{
  display:inline-flex;align-items:center;gap:5px;padding:3px 11px;border-radius:999px;
  font-size:.78rem;font-weight:800;white-space:nowrap;
  background:var(--tar-card-2);color:var(--tar-muted);border:1px solid var(--tar-line);
}
html.temo-admin-redesign .badge-success,html.temo-admin-redesign .badge-approved,
html.temo-admin-redesign .badge-online{
  background:var(--tar-ok-bg);color:var(--tar-ok);border-color:var(--tar-ok-line);
}
html.temo-admin-redesign .badge-danger{
  background:var(--tar-danger-bg);color:var(--tar-danger);border-color:var(--tar-danger-line);
}
html.temo-admin-redesign .badge-warning,html.temo-admin-redesign .badge-pending,
html.temo-admin-redesign .badge-orange{
  background:var(--tar-warn-bg);color:var(--tar-warn);border-color:var(--tar-warn-line);
}
html.temo-admin-redesign .badge-info,html.temo-admin-redesign .badge-purple,
html.temo-admin-redesign .badge-admin,html.temo-admin-redesign .badge-cashier,
html.temo-admin-redesign .badge-viewer,html.temo-admin-redesign .badge-secondary{
  background:var(--tar-gold-soft);color:#6d4c0d;border-color:var(--tar-gold);
}
html.temo-admin-redesign[data-theme="dark"] .badge-info,
html.temo-admin-redesign[data-theme="dark"] .badge-admin{color:var(--tar-gold)}
html.temo-admin-redesign .positive,html.temo-admin-redesign .pos{color:var(--tar-ok);font-weight:800}
html.temo-admin-redesign .negative{color:var(--tar-danger);font-weight:800}
html.temo-admin-redesign .empty-state{
  text-align:center;padding:48px 20px;color:var(--tar-muted);font-weight:700;
  background:var(--tar-card-2);border:1.5px dashed var(--tar-line);border-radius:18px;
}
html.temo-admin-redesign td.empty-state{border:0;border-radius:0}
html.temo-admin-redesign .empty-state-icon{font-size:2rem;margin-bottom:10px;opacity:.75}
/* كروت إحصاء/ملخص/رسوم */
html.temo-admin-redesign .info-cards,html.temo-admin-redesign .summary-grid,
html.temo-admin-redesign .charts-grid{
  display:grid;grid-template-columns:repeat(auto-fit,minmax(230px,1fr));
  gap:13px;margin-bottom:14px;
}
html.temo-admin-redesign .info-card,html.temo-admin-redesign .summary-box,
html.temo-admin-redesign .chart-card,html.temo-admin-redesign .summary-card,
html.temo-admin-redesign .status-card{
  background:var(--tar-card);border:1px solid var(--tar-line);border-radius:18px;
  padding:17px;box-shadow:0 3px 10px rgba(10,46,42,.05);color:var(--tar-text);
  position:relative;overflow:hidden;
}
html.temo-admin-redesign .info-card::before,html.temo-admin-redesign .summary-box::before,
html.temo-admin-redesign .chart-card::before{
  content:"";position:absolute;top:0;right:0;left:0;height:4px;
  background:linear-gradient(90deg,transparent,var(--tar-gold),transparent);
}
html.temo-admin-redesign .info-card-icon,html.temo-admin-redesign .stat-icon{
  display:inline-flex;align-items:center;justify-content:center;
  width:42px;height:42px;border-radius:13px;flex:none;
  background:var(--tar-gold-soft);border:1px solid var(--tar-gold);
  color:#8a5f10;font-size:1.15rem;
}
html.temo-admin-redesign[data-theme="dark"] .info-card-icon,
html.temo-admin-redesign[data-theme="dark"] .stat-icon{color:var(--tar-gold)}
html.temo-admin-redesign .info-card-label,html.temo-admin-redesign .stat-label,
html.temo-admin-redesign .summary-label,html.temo-admin-redesign .kpi-label{
  color:var(--tar-muted);font-size:.85rem;font-weight:700;
}
html.temo-admin-redesign .info-card-value,html.temo-admin-redesign .stat-value,
html.temo-admin-redesign .summary-value,html.temo-admin-redesign .kpi-value{
  color:var(--tar-green);font-family:var(--tar-head);font-weight:800;font-size:1.22rem;
}
html.temo-admin-redesign[data-theme="dark"] .info-card-value,
html.temo-admin-redesign[data-theme="dark"] .stat-value,
html.temo-admin-redesign[data-theme="dark"] .summary-value{color:var(--tar-gold)}
html.temo-admin-redesign .stat-desc,html.temo-admin-redesign .summary-subtitle{
  color:var(--tar-muted);font-size:.82rem;font-weight:600;line-height:1.7;
}
html.temo-admin-redesign .stat-header,html.temo-admin-redesign .summary-title,
html.temo-admin-redesign .chart-title{
  font-family:var(--tar-head);font-weight:800;color:var(--tar-text);
  display:flex;align-items:center;gap:9px;
}
html.temo-admin-redesign .summary-row{
  display:flex;align-items:center;justify-content:space-between;gap:12px;
  padding:7px 0;border-bottom:1px dashed var(--tar-line);
}
html.temo-admin-redesign .summary-row:last-child{border-bottom:0}
html.temo-admin-redesign .chart-container{min-height:220px}
html.temo-admin-redesign .fade-in{animation:tar-fade .18s ease both}
@keyframes tar-fade{from{opacity:0}to{opacity:1}}
`;
  const PAGE_CSS = `
/* ── التقارير: شريط جانبي داكن بمجموعات ── */
html.temo-admin-redesign .reports-shell{
  display:grid;grid-template-columns:248px minmax(0,1fr);gap:16px;align-items:start;
}
html.temo-admin-redesign .reports-sidebar{
  position:sticky;top:14px;max-height:calc(100vh - 28px);overflow-y:auto;
  padding:14px;border-radius:20px;color:var(--tar-cream);
  background:linear-gradient(180deg,var(--tar-green) 0%,#082420 100%);
  border:1px solid rgba(215,161,60,.45);box-shadow:var(--tar-shadow);
  scrollbar-width:thin;scrollbar-color:rgba(215,161,60,.55) transparent;
}
html.temo-admin-redesign .reports-search{
  width:100%;margin-bottom:13px;background:rgba(246,242,234,.08) !important;
  color:var(--tar-cream) !important;border:1.5px solid rgba(246,242,234,.28) !important;
}
html.temo-admin-redesign .reports-search::placeholder{color:rgba(246,242,234,.6)}
html.temo-admin-redesign .reports-search:focus{
  border-color:var(--tar-gold) !important;box-shadow:0 0 0 4px rgba(215,161,60,.22) !important;
}
html.temo-admin-redesign .reports-nav-group + .reports-nav-group{margin-top:14px}
html.temo-admin-redesign .reports-nav-title{
  margin:0 8px 7px;color:var(--tar-gold);font-family:var(--tar-head);
  font-size:.78rem;font-weight:800;letter-spacing:.1em;
}
html.temo-admin-redesign .reports-nav-item{
  width:100%;min-height:38px;display:flex;align-items:center;gap:9px;
  padding:9px 11px;cursor:pointer;text-align:right;border-radius:12px;
  background:transparent;color:rgba(246,242,234,.88) !important;
  border:1px solid transparent;font-family:var(--tar-head);
  font-size:.9rem;font-weight:700;
  transition:background .14s,color .14s,border-color .14s;
}
html.temo-admin-redesign .reports-nav-item:hover{
  background:rgba(246,242,234,.09);color:var(--tar-cream) !important;
  border-color:rgba(215,161,60,.35);
}
html.temo-admin-redesign .reports-nav-item.active{
  background:var(--tar-cream) !important;color:var(--tar-green) !important;
  border-color:var(--tar-gold) !important;
  box-shadow:inset -4px 0 0 var(--tar-gold),0 8px 18px rgba(0,0,0,.22);
}
html.temo-admin-redesign .reports-nav-icon{width:19px;height:19px;flex:0 0 19px}
html.temo-admin-redesign .reports-search-empty{
  padding:18px 10px;text-align:center;color:rgba(246,242,234,.7);font-weight:700;
}
html.temo-admin-redesign .reports-content{min-width:0}
html.temo-admin-redesign .tax-drill-value{color:var(--tar-green);font-weight:800}
html.temo-admin-redesign[data-theme="dark"] .tax-drill-value{color:var(--tar-gold)}
html.temo-admin-redesign .invoice-detail-card,html.temo-admin-redesign .invoice-info-row{
  background:var(--tar-card-2);border:1px solid var(--tar-line);
  border-radius:15px;color:var(--tar-text);
}
html.temo-admin-redesign .invoice-info-label{color:var(--tar-muted);font-weight:700}
html.temo-admin-redesign .invoice-info-value{color:var(--tar-text);font-weight:800}
html.temo-admin-redesign .invoice-number-big{
  color:var(--tar-green);font-family:var(--tar-head);font-weight:800;
}
html.temo-admin-redesign[data-theme="dark"] .invoice-number-big{color:var(--tar-gold)}
/* ── الموظفون: بطاقة/ملف/راتب ── */
html.temo-admin-redesign .employee-profile{
  display:grid;grid-template-columns:250px minmax(0,1fr);gap:16px;
}
html.temo-admin-redesign .profile-sidebar{
  padding:20px;text-align:center;border-radius:19px;color:var(--tar-cream);
  background:linear-gradient(180deg,var(--tar-green),#082420);
  border:1px solid rgba(215,161,60,.5);
}
html.temo-admin-redesign .profile-avatar{
  width:76px;height:76px;margin:0 auto 12px;display:grid;place-items:center;
  border-radius:22px;background:var(--tar-gold);color:var(--tar-green);
  font-family:var(--tar-head);font-size:1.7rem;font-weight:800;
}
html.temo-admin-redesign .profile-name{
  color:var(--tar-cream);font-family:var(--tar-head);font-weight:800;font-size:1.15rem;
}
html.temo-admin-redesign .profile-job{color:var(--tar-gold);font-weight:700}
html.temo-admin-redesign .profile-stats{
  display:grid;grid-template-columns:repeat(auto-fit,minmax(140px,1fr));gap:11px;
}
html.temo-admin-redesign .profile-stat{
  padding:14px;background:var(--tar-card-2);border:1px solid var(--tar-line);
  border-radius:15px;text-align:center;
}
html.temo-admin-redesign .profile-stat-value{
  color:var(--tar-green);font-family:var(--tar-head);font-weight:800;font-size:1.1rem;
}
html.temo-admin-redesign[data-theme="dark"] .profile-stat-value{color:var(--tar-gold)}
html.temo-admin-redesign .profile-stat-label{color:var(--tar-muted);font-size:.82rem;font-weight:700}
html.temo-admin-redesign .salary-row{
  display:flex;align-items:center;justify-content:space-between;gap:12px;
  padding:11px 14px;background:var(--tar-card-2);
  border:1px solid var(--tar-line);border-radius:14px;margin-bottom:9px;
}
html.temo-admin-redesign .session-row{
  display:flex;gap:10px;align-items:center;flex-wrap:wrap;
  padding:10px 13px;background:var(--tar-card-2);
  border:1px solid var(--tar-line);border-radius:13px;margin-bottom:8px;
}
/* ── المستخدمون والصلاحيات ── */
html.temo-admin-redesign .user-avatar{
  display:inline-grid;place-items:center;width:38px;height:38px;border-radius:12px;
  background:var(--tar-green);color:var(--tar-gold);
  font-family:var(--tar-head);font-weight:800;flex:none;
}
html.temo-admin-redesign #permissionsSection,html.temo-admin-redesign #permResourcesBox{
  background:var(--tar-card-2);border:1px solid var(--tar-line);
  border-radius:16px;padding:15px;margin-top:13px;
}
html.temo-admin-redesign #permPages label,html.temo-admin-redesign #permCapabilities label{
  display:inline-flex;align-items:center;gap:7px;margin:4px;padding:8px 12px;cursor:pointer;
  background:var(--tar-card);border:1.5px solid var(--tar-line);border-radius:999px;
  color:var(--tar-text);font-weight:700;font-size:.86rem;
  transition:border-color .14s,background .14s;
}
html.temo-admin-redesign #permPages label:hover,
html.temo-admin-redesign #permCapabilities label:hover{border-color:var(--tar-gold)}
html.temo-admin-redesign #permPages label:has(input:checked),
html.temo-admin-redesign #permCapabilities label:has(input:checked){
  background:var(--tar-gold-soft);border-color:var(--tar-gold);color:var(--tar-text);
}
html.temo-admin-redesign #permResources table{width:100%;border-collapse:collapse}
html.temo-admin-redesign #permResources th{
  padding:10px 12px;background:var(--tar-green);color:var(--tar-cream);
  font-family:var(--tar-head);font-size:.83rem;font-weight:800;text-align:right;
}
html.temo-admin-redesign #permResources td{
  padding:9px 12px;border-bottom:1px solid var(--tar-line);color:var(--tar-text);
}
html.temo-admin-redesign #permResources tr:hover td{background:var(--tar-card)}
html.temo-admin-redesign .perm-map-missing{
  padding:12px 15px;border-radius:14px;font-weight:700;
  background:var(--tar-warn-bg);border:1px solid var(--tar-warn-line);color:var(--tar-warn);
}
html.temo-admin-redesign .activity-item{
  display:flex;gap:13px;align-items:flex-start;padding:14px 16px;
  border-bottom:1px solid var(--tar-line);color:var(--tar-text);
}
html.temo-admin-redesign .activity-item:last-child{border-bottom:0}
html.temo-admin-redesign .activity-item:hover{background:var(--tar-card-2)}
html.temo-admin-redesign .activity-icon{
  display:grid;place-items:center;width:40px;height:40px;border-radius:13px;flex:none;
  background:var(--tar-gold-soft);border:1px solid var(--tar-gold);color:#8a5f10;
}
html.temo-admin-redesign[data-theme="dark"] .activity-icon{color:var(--tar-gold)}
html.temo-admin-redesign .activity-icon.login{
  background:var(--tar-ok-bg);border-color:var(--tar-ok-line);color:var(--tar-ok);
}
html.temo-admin-redesign .activity-icon.logout,html.temo-admin-redesign .activity-icon.error{
  background:var(--tar-danger-bg);border-color:var(--tar-danger-line);color:var(--tar-danger);
}
html.temo-admin-redesign .activity-content{flex:1;min-width:0}
html.temo-admin-redesign .activity-text{color:var(--tar-text);font-weight:600;line-height:1.7}
html.temo-admin-redesign .activity-time{color:var(--tar-muted);font-size:.8rem;font-weight:700}
html.temo-admin-redesign #activityCap{color:var(--tar-warn);font-weight:700}
/* ── مودالات الصفحات كلها ── */
html.temo-admin-redesign .modal,html.temo-admin-redesign .modal-overlay{
  background:rgba(7,26,23,.62) !important;backdrop-filter:blur(5px);
  -webkit-backdrop-filter:blur(5px);
}
html.temo-admin-redesign .modal-content,html.temo-admin-redesign .modal-container{
  background:var(--tar-card) !important;color:var(--tar-text);
  border:1px solid var(--tar-line) !important;border-radius:22px !important;
  box-shadow:0 28px 70px rgba(7,26,23,.4) !important;overflow:hidden;
  animation:tar-modal-in .18s ease both;
}
html.temo-admin-redesign .modal-header{
  display:flex;align-items:center;justify-content:space-between;gap:12px;
  padding:18px 22px;color:var(--tar-cream);
  background:linear-gradient(120deg,var(--tar-green),var(--tar-green-2)) !important;
  border-bottom:3px solid var(--tar-gold) !important;
}
html.temo-admin-redesign .modal-title{
  margin:0;color:var(--tar-cream) !important;font-family:var(--tar-head);
  font-size:1.14rem;font-weight:800;display:flex;align-items:center;gap:9px;
}
html.temo-admin-redesign .modal-title .tar-btn-icon{color:var(--tar-gold)}
html.temo-admin-redesign .close-btn,html.temo-admin-redesign .modal-close{
  width:36px;height:36px;flex:none;border-radius:11px;cursor:pointer;font-size:19px;
  background:rgba(246,242,234,.1) !important;color:var(--tar-cream) !important;
  border:1px solid rgba(246,242,234,.35) !important;transition:background .14s;
}
html.temo-admin-redesign .close-btn:hover,html.temo-admin-redesign .modal-close:hover{
  background:#b3402f !important;color:#fff !important;
}
html.temo-admin-redesign .modal-body{padding:22px;background:var(--tar-card);color:var(--tar-text)}
html.temo-admin-redesign .modal-footer{
  display:flex;flex-wrap:wrap;justify-content:flex-end;gap:9px;
  padding:16px 22px;background:var(--tar-card-2);
  border-top:1px solid var(--tar-line);
}
/* مودالات ديناميكية يبنيها employees.js */
html.temo-admin-redesign #adminAuthOverlay,html.temo-admin-redesign #commReportOverlay,
html.temo-admin-redesign #salesCommRepOverlay,html.temo-admin-redesign #paySalaryOverlay,
html.temo-admin-redesign #deductionsOverlay{
  background:rgba(7,26,23,.62) !important;backdrop-filter:blur(5px);
  -webkit-backdrop-filter:blur(5px);font-family:var(--tar-body);
}
html.temo-admin-redesign #adminAuthOverlay > div,html.temo-admin-redesign #commReportOverlay > div,
html.temo-admin-redesign #salesCommRepOverlay > div,html.temo-admin-redesign #paySalaryOverlay > div,
html.temo-admin-redesign #deductionsOverlay > div{
  background:var(--tar-card) !important;color:var(--tar-text) !important;
  border:1px solid var(--tar-line) !important;border-radius:22px !important;
  box-shadow:0 28px 70px rgba(7,26,23,.4) !important;
  animation:tar-modal-in .18s ease both;
}
html.temo-admin-redesign #adminAuthOverlay input,html.temo-admin-redesign #commReportOverlay select,
html.temo-admin-redesign #salesCommRepOverlay select,html.temo-admin-redesign #paySalaryOverlay select,
html.temo-admin-redesign #deductionsOverlay input{
  background:var(--tar-field) !important;color:var(--tar-text) !important;
  border:1.5px solid var(--tar-line) !important;border-radius:12px !important;
  padding:10px 12px;font-weight:600;
}
html.temo-admin-redesign #daySummaryModal,html.temo-admin-redesign #mobileInviteModal{
  font-family:var(--tar-body);
}
/* إشعارات */
html.temo-admin-redesign .toast,html.temo-admin-redesign #toast-container > div,
html.temo-admin-redesign #toast-container > div > div{
  background:var(--tar-green) !important;color:var(--tar-cream) !important;
  border:1px solid rgba(215,161,60,.55) !important;border-radius:15px !important;
  box-shadow:0 16px 36px rgba(7,26,23,.35) !important;
  font-family:var(--tar-body);font-weight:700;padding:14px 18px;
}
html.temo-admin-redesign .toast.success{
  background:linear-gradient(120deg,var(--tar-green-2),var(--tar-green)) !important;
}
html.temo-admin-redesign .toast.error{background:#8f2a20 !important}
html.temo-admin-redesign .toast.warning{background:#8a5f10 !important}
/* ── تقرير هامش جملة/قطاعي ── */
html.temo-admin-pricing body{padding:22px}
html.temo-admin-pricing .wrap{max-width:1080px;margin:0 auto}
html.temo-admin-pricing .head{
  display:flex;align-items:center;justify-content:space-between;gap:16px;flex-wrap:wrap;
  margin-bottom:16px;padding:20px 22px;border-radius:20px;color:var(--tar-cream);
  background:linear-gradient(120deg,var(--tar-green),var(--tar-green-2));
  border:1px solid rgba(215,161,60,.5);border-bottom:3px solid var(--tar-gold);
  box-shadow:var(--tar-shadow);
}
html.temo-admin-pricing .head h1{
  margin:0;color:var(--tar-cream);font-family:var(--tar-head);
  font-size:1.45rem;font-weight:800;display:flex;align-items:center;gap:10px;
}
html.temo-admin-pricing .back{
  padding:10px 16px;cursor:pointer;border-radius:13px;
  background:rgba(246,242,234,.09);color:var(--tar-cream);
  border:1.5px solid rgba(246,242,234,.35);
  font-family:var(--tar-head);font-weight:800;
}
html.temo-admin-pricing .back:hover{border-color:var(--tar-gold)}
html.temo-admin-pricing .filters{
  display:flex;gap:12px;flex-wrap:wrap;align-items:flex-end;
  margin-bottom:16px;padding:16px 18px;background:var(--tar-card);
  border:1px solid var(--tar-line);border-radius:18px;box-shadow:0 3px 10px rgba(10,46,42,.05);
}
html.temo-admin-pricing .fg{display:flex;flex-direction:column;gap:6px}
html.temo-admin-pricing .fg label{
  color:var(--tar-text);font-size:.84rem;font-weight:800;font-family:var(--tar-head);
}
html.temo-admin-pricing .fg input,html.temo-admin-pricing .fg select{
  padding:11px 13px;background:var(--tar-field);color:var(--tar-text);
  border:1.5px solid var(--tar-line);border-radius:13px;font-weight:600;
}
html.temo-admin-pricing .fg input:focus{outline:0;border-color:var(--tar-green);
  box-shadow:0 0 0 4px rgba(215,161,60,.25)}
html.temo-admin-pricing .btn{
  padding:11px 20px;cursor:pointer;border-radius:13px;border:1.5px solid var(--tar-gold);
  background:linear-gradient(120deg,var(--tar-gold),#c48f2e);color:var(--tar-green);
  font-family:var(--tar-head);font-weight:800;
  box-shadow:inset 0 -3px 0 rgba(10,46,42,.35);
}
html.temo-admin-pricing .quick{display:flex;gap:7px;flex-wrap:wrap}
html.temo-admin-pricing .quick button{
  padding:9px 14px;cursor:pointer;border-radius:999px;background:var(--tar-card-2);
  color:var(--tar-text);border:1.5px solid var(--tar-line);
  font-family:var(--tar-head);font-weight:800;font-size:.85rem;
}
html.temo-admin-pricing .quick button:hover{border-color:var(--tar-gold);background:var(--tar-gold-soft)}
html.temo-admin-pricing .summary{
  display:grid;grid-template-columns:1fr 1fr;gap:14px;margin-bottom:16px;
}
html.temo-admin-pricing .sumcard{
  background:var(--tar-card);border:1px solid var(--tar-line);border-radius:19px;
  padding:19px;position:relative;overflow:hidden;color:var(--tar-text);
  box-shadow:0 3px 10px rgba(10,46,42,.05);
}
html.temo-admin-pricing .sumcard::before{
  content:"";position:absolute;top:0;right:0;left:0;height:4px;
  background:linear-gradient(90deg,transparent,var(--tar-gold),transparent);
}
html.temo-admin-pricing .sumcard h3{
  margin:0 0 14px;color:var(--tar-text);font-family:var(--tar-head);font-weight:800;
  display:flex;align-items:center;gap:8px;
}
html.temo-admin-pricing .dot.retail{background:var(--tar-green-3)}
html.temo-admin-pricing .dot.wholesale{background:var(--tar-gold)}
html.temo-admin-pricing .metric{
  display:flex;justify-content:space-between;gap:12px;padding:8px 0;
  border-bottom:1px dashed var(--tar-line);color:var(--tar-text);
}
html.temo-admin-pricing .metric:last-child{border-bottom:0}
html.temo-admin-pricing .metric .v{font-weight:800}
html.temo-admin-pricing .profit .v{color:var(--tar-ok)}
html.temo-admin-pricing .margin .v{color:#9a6a14}
html.temo-admin-pricing[data-theme="dark"] .margin .v{color:var(--tar-gold)}
html.temo-admin-pricing table{
  width:100%;border-collapse:collapse;background:var(--tar-card);
  border:1px solid var(--tar-line);border-radius:18px;overflow:hidden;
}
html.temo-admin-pricing th{
  padding:13px 15px;background:var(--tar-green);color:var(--tar-cream);
  font-family:var(--tar-head);font-size:.86rem;font-weight:800;
  border-bottom:2px solid var(--tar-gold);
}
html.temo-admin-pricing td{
  padding:12px 15px;border-bottom:1px solid var(--tar-line);color:var(--tar-text);
}
html.temo-admin-pricing td.name{text-align:right;font-weight:800}
html.temo-admin-pricing tbody tr:hover{background:var(--tar-card-2)}
html.temo-admin-pricing .tag{
  font-size:.74rem;padding:3px 10px;border-radius:999px;font-weight:800;
  background:var(--tar-gold-soft);color:#6d4c0d;border:1px solid var(--tar-gold);
}
html.temo-admin-pricing .loading,html.temo-admin-pricing .empty{
  text-align:center;padding:48px 20px;color:var(--tar-muted);font-weight:700;
  background:var(--tar-card-2);border:1.5px dashed var(--tar-line);border-radius:18px;
}
html.temo-admin-pricing .section-title{
  margin:22px 0 11px;color:var(--tar-text);font-family:var(--tar-head);font-weight:800;
}
html.temo-admin-pricing .muted{color:var(--tar-muted)}
@media (max-width:900px){
  html.temo-admin-redesign .reports-shell{grid-template-columns:1fr}
  html.temo-admin-redesign .reports-sidebar{position:static;max-height:none}
  html.temo-admin-redesign .reports-nav-groups{
    display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:10px;
  }
  html.temo-admin-redesign .reports-nav-group + .reports-nav-group{margin-top:0}
  html.temo-admin-redesign .employee-profile{grid-template-columns:1fr}
  html.temo-admin-pricing .summary{grid-template-columns:1fr}
}
@media (max-width:700px){
  html.temo-admin-redesign .container.wh-wrap{padding:14px}
  html.temo-admin-redesign .form-row,html.temo-admin-redesign .form-row-3,
  html.temo-admin-redesign .form-row-4{grid-template-columns:1fr}
}
@media (prefers-reduced-motion:reduce){
  html.temo-admin-redesign *,html.temo-admin-redesign *::before,
  html.temo-admin-redesign *::after{
    animation-duration:.01ms !important;animation-iteration-count:1 !important;
    transition-duration:.01ms !important;scroll-behavior:auto !important;
  }
}
@media print{
  html.temo-admin-redesign body{background:#fff !important}
  html.temo-admin-redesign .reports-sidebar,html.temo-admin-redesign .tabs,
  html.temo-admin-redesign .wh-head{box-shadow:none}
}
`;
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
      ROUTES, REPORT_TABS, EMPLOYEE_TABS, USER_TABS,
      REPORT_IDS, EMPLOYEE_IDS, USER_IDS, BRANCH_IDS, TRANSFER_IDS, PRICING_IDS,
      MODAL_IDS, DYNAMIC_MODAL_IDS,
      CSS: CSS + PAGE_CSS, SHELL_CSS: SHELL_CSS + BRANCH_CSS,
    };
    return;
  }

  /* أيقونات SVG جديدة مرسومة لنا — تحل محل إيموجي العرض الثابت وحده،
     والنص والمعالج والقيمة باقية كما هي. */
  const ICONS = {
    chart: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M4 20V10M10 20V4M16 20v-8M22 20H2"/></svg>',
    users: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><circle cx="9" cy="8" r="3.5"/><path d="M3 20c.8-3.2 3-5 6-5s5.2 1.8 6 5"/><path d="M16 5.2a3.5 3.5 0 0 1 0 5.9M17.8 15.4c1.7.7 2.8 2.2 3.2 4.6"/></svg>',
    user: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="8" r="4"/><path d="M4.5 20.5c1-3.8 3.9-5.7 7.5-5.7s6.5 1.9 7.5 5.7"/></svg>',
    shield: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3 5 5.8v5.4c0 4.5 3 7.7 7 9.3 4-1.6 7-4.8 7-9.3V5.8Z"/><path d="m9 11.8 2.2 2.2L15.4 9.8"/></svg>',
    building: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect x="5" y="3.5" width="14" height="17" rx="1.5"/><path d="M9 7.5h2M13 7.5h2M9 11h2M13 11h2M9 14.5h2M13 14.5h2M10.5 20.5v-3h3v3"/></svg>',
    truck: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M3 7h11v9H3zM14 10h4l3 3v3h-7"/><circle cx="7" cy="18" r="1.8"/><circle cx="17" cy="18" r="1.8"/></svg>',
    money: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect x="2.5" y="6" width="19" height="12" rx="2.5"/><circle cx="12" cy="12" r="2.8"/><path d="M6 9.5h.01M18 14.5h.01"/></svg>',
    card: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="5.5" width="18" height="13" rx="2.5"/><path d="M3 10h18M7 15h4"/></svg>',
    calendar: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect x="3.5" y="5" width="17" height="15.5" rx="2.5"/><path d="M3.5 10h17M8 3v4M16 3v4"/></svg>',
    clock: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3.5 2"/></svg>',
    list: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M9 6h11M9 12h11M9 18h11"/><path d="M4.5 6h.01M4.5 12h.01M4.5 18h.01"/></svg>',
    key: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><circle cx="8" cy="15.5" r="4.5"/><path d="m11.2 12.3 8.3-8.3M16 7.5l3 3M13.5 10l2.2 2.2"/></svg>',
    link: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M10 14a4.5 4.5 0 0 0 6.4 0l3-3a4.5 4.5 0 1 0-6.4-6.4l-1.5 1.5"/><path d="M14 10a4.5 4.5 0 0 0-6.4 0l-3 3a4.5 4.5 0 1 0 6.4 6.4l1.5-1.5"/></svg>',
    plus: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg>',
    refresh: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M20 12a8 8 0 1 1-2.3-5.6M20 3.5v4h-4"/></svg>',
    trash: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M4 7h16M9.5 7V4h5v3M6.5 7l1 13h9l1-13M10 11v5M14 11v5"/></svg>',
    copy: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" transform="translate(2 2)"/></svg>',
    search: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"><circle cx="11" cy="11" r="6.5"/><path d="m20 20-3.8-3.8"/></svg>',
    tag: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M3.5 12.5v-9h9L21 12l-8.5 8.5Z"/><circle cx="8" cy="8" r="1.5"/></svg>',
    gift: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect x="3.5" y="8" width="17" height="4"/><path d="M5.5 12v8h13v-8M12 8v12M12 8a3 3 0 1 1 3-3c0 2-3 3-3 3Zm0 0a3 3 0 1 0-3-3c0 2 3 3 3 3Z"/></svg>',
    minus: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round"><circle cx="12" cy="12" r="9"/><path d="M8 12h8"/></svg>',
    doc: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M7 3.5h7L19 8v12.5H7Z"/><path d="M14 3.5V8h5M10 13h5M10 16.5h5"/></svg>',
    eye: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12Z"/><circle cx="12" cy="12" r="3"/></svg>',
    screen: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4.5" width="18" height="12" rx="2"/><path d="M9 20.5h6M12 16.5v4"/></svg>',
    back: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M20 12H5M10 6l-6 6 6 6"/></svg>',
    gear: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3.2"/><path d="M12 3v3M12 18v3M3 12h3M18 12h3M5.6 5.6l2.1 2.1M16.3 16.3l2.1 2.1M18.4 5.6l-2.1 2.1M7.7 16.3l-2.1 2.1"/></svg>',
  };
  const TAB_ICONS = {
    employees: 'users', salaries: 'money', advances: 'card', vacations: 'calendar',
    attendance: 'clock', reports: 'chart', users: 'users', permissions: 'shield',
    activity: 'list', sessions: 'screen',
  };

  function iconSpan(name) {
    const span = document.createElement('span');
    span.className = 'tar-btn-icon';
    span.setAttribute('aria-hidden', 'true');
    span.innerHTML = ICONS[name] || ICONS.tag;
    return span;
  }

  /* إزالة إيموجي العرض من أول عقدة نصية وإحلال أيقونة SVG مكانه.
     بقية النص كما هي حرفيًا؛ لا عقدة تُحذف ولا معالج يُمس. */
  const EMOJI_HEAD = /^[\s\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{2B00}-\u{2BFF}\u{FE0F}\u{200D}➕＋←→✓✔]+/u;
  function iconify(el, name) {
    if (!el || el.querySelector(':scope > .tar-btn-icon')) return;
    for (const node of el.childNodes) {
      if (node.nodeType !== 3) continue;
      const text = node.textContent;
      if (!text.trim()) continue;
      if (!EMOJI_HEAD.test(text) || !/[^\s\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}\u{200D}]/u.test(text.replace(EMOJI_HEAD, ''))) {
        if (!EMOJI_HEAD.test(text)) return;
      }
      node.textContent = text.replace(EMOJI_HEAD, '');
      el.insertBefore(iconSpan(name), node);
      return;
    }
  }

  function injectStyle(css, cls) {
    const style = document.createElement('style');
    style.className = cls;
    style.textContent = css;
    document.head.appendChild(style);
  }

  function pageKind() {
    if (document.querySelector('.reports-page')) return 'reports';
    if (document.querySelector('.employees-page')) return 'employees';
    if (document.querySelector('.users-page')) return 'users';
    if (document.querySelector('.wrap .head') && document.getElementById('content')
      && document.getElementById('fromDate')) return 'pricing';
    return null;
  }

  function applyPage(kind) {
    if (document.documentElement.classList.contains('temo-admin-redesign')) return;
    injectStyle(CSS + PAGE_CSS, 'tar-style');
    document.documentElement.classList.add('temo-admin-redesign', 'temo-admin-' + kind);

    document.querySelectorAll('.tab[data-tab]').forEach((tab) => {
      iconify(tab, TAB_ICONS[tab.getAttribute('data-tab')] || 'tag');
    });
    iconify(document.getElementById('employeesModeToggle'), 'gear');
    document.querySelectorAll('.section-title, .modal-title').forEach((title) => {
      iconify(title, kind === 'users' ? 'shield' : kind === 'reports' ? 'chart' : 'users');
    });
    document.querySelectorAll('.btn, .btn-filter').forEach((btn) => {
      const text = btn.textContent || '';
      iconify(btn, /حذف/.test(text) ? 'trash' : /تحديث|إعادة/.test(text) ? 'refresh'
        : /إضافة|جديد/.test(text) ? 'plus' : 'tag');
    });
    if (kind === 'pricing') {
      iconify(document.querySelector('.head h1'), 'tag');
      iconify(document.querySelector('.back'), 'back');
    }
  }

  /* الشِل: الشكل الجديد يعمل فقط ومسار من مسارات الدفعات نشط، ويزول
     فور مغادرته. المراقبة على كلاسات التنقل وحدها — لا منطق جديد.
     أيقونات أزرار الفروع/التحويلات تُركَّب عند ظهور الجزء في الحاوية. */
  function applyShell() {
    if (document.documentElement.classList.contains('temo-admin-shell-ready')) return;
    document.documentElement.classList.add('temo-admin-shell-ready');
    injectStyle(SHELL_CSS + BRANCH_CSS, 'tar-shell-style');
    const iconifyBranches = () => {
      document.querySelectorAll(
        '.branches-page-container .branch-btn, .branches-modal .branch-btn,'
        + ' .bxf-page .bxf-btn, .bxf-modal .bxf-btn'
      ).forEach((btn) => {
        const text = btn.textContent || '';
        iconify(btn, /حذف/.test(text) ? 'trash' : /نسخ/.test(text) ? 'copy'
          : /زامن|تحديث/.test(text) ? 'refresh' : /ابحث/.test(text) ? 'search'
            : /كود|توكن/.test(text) ? 'key' : /اربط|ربط/.test(text) ? 'link'
              : /جديد|إرسال|ابعت/.test(text) ? 'plus' : 'building');
      });
      const current = document.querySelector('.current-icon');
      if (current && !current.querySelector('.tar-btn-icon')) {
        current.textContent = '';
        current.appendChild(iconSpan('building'));
      }
    };
    const sync = () => {
      const active = document.querySelector('#app-dock .nav-item.active');
      const route = active && active.getAttribute('data-route');
      const onAdmin = ROUTES.indexOf(route) !== -1;
      document.documentElement.classList.toggle('temo-admin-shell', onAdmin);
      if (onAdmin) iconifyBranches();
    };
    sync();
    if (typeof MutationObserver !== 'undefined') {
      const dock = document.getElementById('app-dock');
      if (dock) {
        new MutationObserver(sync).observe(dock, {
          attributes: true, attributeFilter: ['class'], subtree: true,
        });
      }
      const container = document.getElementById('page-container');
      if (container) {
        new MutationObserver(() => {
          if (document.documentElement.classList.contains('temo-admin-shell')) {
            iconifyBranches();
          }
        }).observe(container, { childList: true, subtree: false });
      }
    }
  }

  function apply() {
    const kind = pageKind();
    if (kind) applyPage(kind);
    else if (document.getElementById('app-dock')) applyShell();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', apply);
  } else {
    apply();
  }
})();
