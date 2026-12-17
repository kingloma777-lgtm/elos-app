'use strict';
/* إعادة تصميم batches 4-5 — طبقة عرض مملوكة تُحقن من main.js وقت تقديم
   clients/installments/suppliers/purchases/purchases-general/item-purchases
   و/app.html (الشِل) فقط؛ ملفات البائع على القرص لا تُلمس.
   · Batch 4: العملاء + الأقساط + التحصيل (مودال تحصيل العملاء، طابور/دفع
     الأقساط، وشاشة المديونيات fragment داخل الشِل).
   · Batch 5: الموردين + المشتريات (أجهزة/عامة/إكسسوارات/قطع غيار) +
     المرتجعات (تبويبات ومودالات مرتجع التوريد).
   · في الشِل لا يعمل الشكل إلا ومسار من مسارات الدفعتين نشط، ويزول فور
     مغادرته (نفس نمط pos-redesign) — بقية الشاشات كما هي.
   لا شبكة ولا جسور ولا تخزين ولا حذف/استبدال عقد ولا إعادة تسمية معرّف
   ولا معالج جديد ولا مساس بصلاحية/قيمة/ترتيب عملية. الأصوات القائمة
   (SoundFX في shared/suppliers + showToast) لا تُمس ولا يُضاف صوت. */
(function () {
  /* جرد معرّفات كل شاشة بترتيب ملف البائع — عقد التكافؤ الذي يحرسه الاختبار. */
  const PAGE_IDS = {
    'clients': [
      'clientsSubtitle', 'navHomeBtn', 'clientsKpi', 'statTotal',
      'statDebt', 'statDebtCount', 'statTodayPayments', 'statHighestDebt',
      'statHighestDebtName', 'statNewMonth', 'statAvgBalance', 'alertSep',
      'alertHighDebt', 'alertNoPhone', 'searchBox', 'loyaltyOverviewBtn',
      'clientsBulkBar', 'clientsBulkCount', 'clientsSelectAll', 'clientsTable',
      'paginationContainer', 'paginationInfo', 'btnFirst', 'btnPrev',
      'pageNumbers', 'btnNext', 'btnLast', 'floatingNav',
      'floatingPageInfo', 'clientModal', 'modalTitle', 'clientForm',
      'clientId', 'clientName', 'clientPhone', 'clientBalance',
      'clientCategory', 'clientCreditLimit', 'clientType', 'clientAddress',
      'clientNotes', 'paymentModal', 'paymentForm', 'paymentClientId',
      'paymentClientName', 'paymentCurrentBalance', 'paymentAmount', 'paymentWalletType',
      'clientPaymentWalletSelectGroup', 'clientPaymentWalletSelect', 'clientPaymentWalletBalance', 'paymentNotes',
      'payoutModal', 'payoutForm', 'payoutClientId', 'payoutClientName',
      'payoutCurrentBalance', 'payoutAmount', 'payoutWalletType', 'payoutWalletSelectGroup',
      'payoutWalletSelect', 'payoutWalletBalance', 'payoutNotes', 'loyaltyOverviewModal',
      'lovTotalPoints', 'lovTotalValue', 'lovClientsCount', 'lovTopClient',
      'lovTopClientPoints', 'lovDisabledNote', 'loyaltyOverviewTable', 'detailsModal',
      'detailAvatar', 'detailName', 'detailPhone', 'loyaltyTabBtn',
      'tabInfo', 'detailAddress', 'detailBalance', 'detailCreated',
      'detailInvoices', 'detailNotes', 'tabTransactions', 'transactionList',
      'tabLoyalty', 'loyaltyPointsBalance', 'loyaltyPointsValue', 'loyaltyAdjustBtn',
      'loyaltyTransactionList', 'tabStats', 'detailTotalPurchases', 'detailTotalPayments',
      'detailAvgInvoice', 'detailLastActivity', 'btnPayFromDetails', 'statementModal',
      'statementHeader', 'statementClientName', 'statementClientPhone', 'statementTotalSales',
      'statementTotalPayments', 'statementReturnsItem', 'statementTotalReturns', 'statementBalance',
      'statementBalanceStatus', 'statementDateFrom', 'statementDateTo', 'statementFilterInfo',
      'statementTableBody', 'installmentPlansSection', 'installmentPlansList', 'manualEntryModal',
      'manualEntryForm', 'manualEntryClientName', 'manualEntryIncreaseLabel', 'manualEntryDecreaseLabel',
      'manualEntryAmount', 'manualEntryDescription', 'cashEntryModal', 'cashEntryIcon',
      'cashEntryTitle', 'cashEntryForm', 'cashEntryClientName', 'cashEntryHint',
      'cashEntryAmount', 'cashEntryWallet', 'cashEntryNotes', 'cashEntrySubmitBtn',
      'toastContainer',
    ],
    'installments': [
      'stOverdue', 'stOverdueN', 'stDueToday', 'stDueTodayN',
      'stCollected', 'stCollectedN', 'stOutstanding', 'stOutstandingN',
      'stInterest', 'stActive', 'tabDue', 'tabDueBadge',
      'tabList', 'tabNew', 'paneDue', 'dueScopes',
      'scOverdue', 'scToday', 'scWeek', 'scMonth',
      'scAll', 'dueSearch', 'dueSummary', 'dueList',
      'paneNew', 'devPick', 'fDeviceSearch', 'fDeviceClear',
      'fDeviceList', 'fDevice', 'fDevicePicked', 'cliPick',
      'fClientSearch', 'fClientClear', 'fClientList', 'fClient',
      'fClientPicked', 'fPrice', 'fDiscount', 'fDown',
      'fMonths', 'fMonthsCustom', 'fRate', 'fAdmin',
      'fMonthly', 'fMonthlyHint', 'fStart', 'fLateFee',
      'fDownMethod', 'fDownWallet', 'fClientNid', 'fGuarName',
      'fGuarPhone', 'fGuarNid', 'fDocs', 'docsDrop',
      'docsPreview', 'fNotes', 'pvFinanced', 'pvInterest',
      'pvAdmin', 'pvMonthly', 'pvGrand', 'pvSchedule',
      'btnCreate', 'paneList', 'contractSearch', 'contractsList',
      'contractsMore', 'shortcutsModal', 'newClientModal', 'ncName',
      'ncPhone', 'ncAddress', 'ncSave', 'breakdownModal',
      'bdTitle', 'bdBody', 'detailsModal', 'dmTitle',
      'dmBody', 'editModal', 'emSchedule', 'emPayable',
      'emScheduleLock', 'emStart', 'emMonths', 'emMonthly',
      'emPreview', 'emLateFee', 'emNationalId', 'emGuarantorName',
      'emGuarantorPhone', 'emGuarantorNid', 'emNotes', 'emSave',
      'payModal', 'pmInfo', 'pmAmount', 'pmQuick',
      'pmHint', 'pmCarryWrap', 'pmCarry', 'pmCarryLabel',
      'pmCarryHint', 'pmLateWrap', 'pmWaive', 'pmMethod',
      'pmWallet', 'pmTotal', 'pmPrint', 'pmWhatsappLabel',
      'pmWhatsapp', 'pmWhatsappNote', 'pmConfirm', 'settleModal',
      'smInfo', 'smMethod', 'smWallet', 'smConfirm',
    ],
    'suppliers': [
      'suppliersSubtitle', 'suppliersKpi', 'statTotalSuppliers', 'statTotalDebt',
      'statTotalCredit', 'statPaidToday', 'searchInput', 'suppliersCount',
      'suppliersTableBody', 'suppliersPager', 'supplierModal', 'modalTitle',
      'supplierForm', 'supplierId', 'supplierName', 'supplierPhone',
      'balanceGroup', 'supplierBalance', 'supplierAddress', 'supplierNotes',
      'paymentModal', 'paymentForm', 'paymentSupplierId', 'paymentSupplierName',
      'paymentCurrentBalance', 'paymentAmount', 'paymentMethod', 'supplierPaymentWalletSelectGroup',
      'supplierPaymentWalletSelect', 'paymentWalletBalance', 'remainingAfterPayment', 'remainingAmount',
      'paymentNotes', 'historyModal', 'historyTitle', 'historyDateFrom',
      'historyDateTo', 'historyFilterInfo', 'historyList', 'historyReceiptBtn',
      'historyDisburseBtn', 'historyManualEntryBtn', 'supplierCashEntryModal', 'supCashIcon',
      'supCashTitle', 'supplierCashEntryForm', 'supCashName', 'supCashHint',
      'supCashAmount', 'supCashWallet', 'supCashNotes', 'supCashSubmitBtn',
      'supplierManualEntryModal', 'supplierManualEntryForm', 'supplierManualEntryName', 'supplierManualIncreaseLabel',
      'supplierManualDecreaseLabel', 'supplierManualAmount', 'supplierManualDescription', 'supplierSalesReportModal',
      'salesReportTitle', 'salesReportDateFrom', 'salesReportDateTo', 'salesReportBody',
      'toastContainer',
    ],
    'purchases': [
      'pageSub', 'btnRefresh', 'kpiCountChip', 'totalPurchases',
      'kpiDevicesChip', 'purchasedDevices', 'kpiCostChip', 'totalCost',
      'kpiMonthChip', 'monthCost', 'devicesInStock', 'viewTabs',
      'returnsTabBtn', 'returnsCount', 'searchPurchases', 'fPeriod',
      'filterDateFrom', 'filterDateTo', 'filterSupplier', 'filterSourceType',
      'resCount', 'allTab', 'allTableBody', 'paginationAll',
      'quickTab', 'quickTableBody', 'paginationQuick', 'bulkTab',
      'bulkTableBody', 'paginationBulk', 'returnsTab', 'returnsTotal',
      'returnsTableBody', 'paginationReturns', 'empty', 'kpiBreakdownModal',
      'kpiBreakdownTitle', 'kpiBreakdownBody',
    ],
    'purchases-general': [
      'refreshBtn', 'kCount', 'kQty', 'kTotal',
      'kPaid', 'kpiRemainingChip', 'kRemaining', 'searchInput',
      'fPeriod', 'from', 'to', 'typeFilter',
      'resCount', 'purchasesBody', 'pager', 'paginationInfo',
      'prevPage', 'pageNumbers', 'nextPage', 'empty',
      'kpiBreakdownModal', 'kpiBreakdownTitle', 'kpiBreakdownBody',
    ],
    'item-purchases': [
      'pageIcon', 'pageTitle', 'pageSub', 'totalPurchases',
      'totalInvoices', 'totalCost', 'monthCost', 'returnsAmount',
      'viewTabs', 'returnsCount', 'searchAll', 'fPeriod',
      'filterDateFrom', 'filterDateTo', 'filterSupplier', 'resCount',
      'allTab', 'allTableBody', 'paginationAll', 'invoicesTab',
      'invoicesTableBody', 'paginationInvoices', 'quickTab', 'quickTableBody',
      'paginationQuick', 'returnsTab', 'returnsTotal', 'returnsTableBody',
      'paginationReturns', 'empty', 'kpiBreakdownModal', 'kpiBreakdownTitle',
      'kpiBreakdownBody', 'quickPurchaseModal', 'quickPurchaseForm', 'quickItemSelect',
      'quickItemSearch', 'quickItemId', 'quickItemDropdown', 'quickItemInfo',
      'quickCurrentStock', 'quickLastPrice', 'quickSalePrice', 'quickCategory',
      'quickExtra1Label', 'quickExtra1', 'quickExtra2Label', 'quickExtra2',
      'quickQuantity', 'quickUnitPrice', 'quickNewSellPrice', 'quickNewWholesalePrice',
      'quickTotalDisplay', 'quickAdditionalFees', 'quickFeesOptionsRow', 'quickGrandTotal',
      'quickFeePerUnit', 'quickWeightedAvgRow', 'quickUseWeightedAvg', 'quickWeightedAvgPreview',
      'quickWeightedAvgText', 'quickPriceWarning', 'quickPriceWarningText', 'quickWarehouseId',
      'quickLocation', 'quickLocationList', 'quickSupplierId', 'quickNewSupplierRow',
      'quickNewSupplierName', 'quickNewSupplierPhone', 'quickSupplierBalanceRow', 'quickSupplierBalance',
      'quickPaidAmount', 'quickPaymentMethod', 'quickWalletSelectGroup', 'quickWalletSelect',
      'quickRemainingRow', 'quickRemainingAmount', 'quickNotes', 'quickSummaryBox',
      'summaryName', 'summaryCategory', 'summaryQuantity', 'summaryNewStock',
      'summaryTotal', 'invoiceModal', 'invoiceModalTitle', 'invoiceForm',
      'invoiceNumber', 'invoiceDate', 'invoiceSupplierId', 'supplierBalanceInfo',
      'supplierBalanceAmount', 'invoiceNewSupplierRow', 'invoiceNewSupplierName', 'invoiceNewSupplierPhone',
      'invoiceWarehouseId', 'invoiceItemsList', 'invoiceLocationList', 'invoiceAdditionalFees',
      'invoiceFeesOptionsRow', 'invoiceFeesGrandTotal', 'invoiceUseWeightedAvg', 'invoiceNotes',
      'invoicePaidAmount', 'invoicePaymentMethod', 'invoiceWalletSelectGroup', 'invoiceWalletSelect',
      'invoiceRemainingRow', 'invoiceRemainingAmount', 'settlementBox', 'settlementInvoicePay',
      'settlementOldDebt', 'settlementTotalPay', 'settlementRemainingBalance', 'invoiceItemsCount',
      'invoiceTotalQuantity', 'invoiceGrandTotal', 'addItemFromPurchaseModal', 'addItemFromPurchaseForm',
      'addItemName', 'addItemCategory', 'addItemCategorySuggestions', 'addItemExtraLabel',
      'addItemExtra', 'addItemCost', 'addItemSell', 'addItemWholesale',
      'addItemMin', 'addItemBarcode', 'addItemLocation', 'addItemLocationList',
      'returnModal', 'returnSearchSection', 'returnSearchInput', 'returnPurchasesList',
      'returnDetailsSection', 'returnPurchaseInfo', 'selectAllReturnItems', 'returnItemsList',
      'returnSummary', 'selectedItemsCount', 'selectedItemsQuantity', 'returnTotalAmount',
      'returnReason', 'returnDebtOnlySection', 'debtOnlyPaid', 'debtOnlyUnpaid',
      'debtOnlyOffset', 'balanceSettlementSection', 'settlePaid', 'settleDebtPart',
      'settleCashPart', 'settlementWalletSelectGroup', 'settlementWalletSelect', 'normalRefundSection',
      'refundToWallet', 'walletSelectionSection', 'refundWalletSelectGroup', 'refundWalletSelect',
      'returnNotes', 'confirmReturnBtn',
    ],
    'debts': [
      'dbtBanner', 'dbtSumCount', 'dbtSumDebt', 'dbtSumNoPhone',
      'dbtSumCool', 'dbtSumPending', 'dbtCamp', 'dbtSearch',
      'dbtSort', 'dbtSelCount', 'dbtAllBtn', 'dbtBulkBtn',
      'dbtSendNote', 'dbtHeadCheck', 'dbtBody', 'dbtEmpty',
      'dbtPager', 'dbtPrev', 'dbtPageInfo', 'dbtNext',
      'dbtModal', 'dbtModalBox', 'dbtAttach', 'dbtForce',
      'dbtGo',
    ],
  };
  const MODAL_IDS = {"clients": ["clientModal", "paymentModal", "payoutModal", "loyaltyOverviewModal", "detailsModal", "statementModal", "manualEntryModal", "cashEntryModal"], "installments": ["shortcutsModal", "newClientModal", "breakdownModal", "detailsModal", "editModal", "payModal", "settleModal"], "suppliers": ["supplierModal", "paymentModal", "historyModal", "supplierCashEntryModal", "supplierManualEntryModal", "supplierSalesReportModal"], "purchases": ["kpiBreakdownModal"], "purchases-general": ["kpiBreakdownModal"], "item-purchases": ["kpiBreakdownModal", "quickPurchaseModal", "invoiceModal", "addItemFromPurchaseModal", "returnModal"], "debts": ["dbtModal"]};
  const DYNAMIC_MODAL_IDS = {"clients": ["clientsImportModal"], "installments": [], "suppliers": ["suppliersImportModal"], "purchases": ["bulkPurchaseFastModal", "bulkPurchaseModal", "detailsModal", "purchaseModal", "purchaseReturnModal", "quickPurchaseModal", "returnSelectionModal"], "purchases-general": ["pgDetailsModal"], "item-purchases": ["detailsModal"], "debts": []};
  const SHELL_ROUTES = [
    'clients', 'installments', 'debts', 'suppliers', 'purchases',
    'purchases-general', 'accessory-purchases', 'repair-parts-purchases',
  ];
  const PAGE_FILES = [
    'clients.html', 'installments.html', 'suppliers.html', 'purchases.html',
    'purchases-general.html', 'item-purchases.html',
  ];

  const SHELL_CSS = `@font-face{font-family:'Tajawal';font-style:normal;font-weight:400;font-display:swap;src:url('app://elos/assets/fonts/tajawal-arabic-400.woff2') format('woff2');}@font-face{font-family:'Tajawal';font-style:normal;font-weight:400;font-display:swap;src:url('app://elos/assets/fonts/tajawal-latin-400.woff2') format('woff2');unicode-range:U+0000-00FF,U+2000-206F;}
@font-face{font-family:'Tajawal';font-style:normal;font-weight:500;font-display:swap;src:url('app://elos/assets/fonts/tajawal-arabic-500.woff2') format('woff2');}@font-face{font-family:'Tajawal';font-style:normal;font-weight:500;font-display:swap;src:url('app://elos/assets/fonts/tajawal-latin-500.woff2') format('woff2');unicode-range:U+0000-00FF,U+2000-206F;}
@font-face{font-family:'Tajawal';font-style:normal;font-weight:700;font-display:swap;src:url('app://elos/assets/fonts/tajawal-arabic-700.woff2') format('woff2');}@font-face{font-family:'Tajawal';font-style:normal;font-weight:700;font-display:swap;src:url('app://elos/assets/fonts/tajawal-latin-700.woff2') format('woff2');unicode-range:U+0000-00FF,U+2000-206F;}
@font-face{font-family:'Tajawal';font-style:normal;font-weight:800;font-display:swap;src:url('app://elos/assets/fonts/tajawal-arabic-800.woff2') format('woff2');}@font-face{font-family:'Tajawal';font-style:normal;font-weight:800;font-display:swap;src:url('app://elos/assets/fonts/tajawal-latin-800.woff2') format('woff2');unicode-range:U+0000-00FF,U+2000-206F;}
@font-face{font-family:'Tajawal';font-style:normal;font-weight:900;font-display:swap;src:url('app://elos/assets/fonts/tajawal-arabic-900.woff2') format('woff2');}@font-face{font-family:'Tajawal';font-style:normal;font-weight:900;font-display:swap;src:url('app://elos/assets/fonts/tajawal-latin-900.woff2') format('woff2');unicode-range:U+0000-00FF,U+2000-206F;}
html.temo-parties-redesign, html.temo-parties-shell{
  --tp-green:#0a2e2a; --tp-green-2:#0e3d37; --tp-green-3:#14524a;
  --tp-cream:#f6f2ea; --tp-gold:#d7a13c; --tp-gold-soft:#f3e3bd;
  --tp-bg:#f6f2ea; --tp-card:#ffffff; --tp-card-2:#fbf8f1;
  --tp-text:#17302b; --tp-muted:#687a72; --tp-line:#e4ddd0;
  --tp-field:#fdfbf7; --tp-danger:#9b2c24; --tp-danger-bg:#fdf0ee;
  --tp-danger-line:#ecc3bd; --tp-ok:#176b4d; --tp-ok-bg:#eaf5ef;
  --tp-ok-line:#bfe0cf; --tp-shadow:0 14px 34px rgba(10,46,42,.13),0 2px 8px rgba(10,46,42,.07);
  --tp-body:'Tajawal','Segoe UI',system-ui,sans-serif;
  --tp-head:'Noto Kufi Arabic','Tajawal','Segoe UI',system-ui,sans-serif;
}
html.temo-parties-redesign[data-theme="dark"], html.temo-parties-shell[data-theme="dark"]{
  --tp-bg:#071512; --tp-card:#10241f; --tp-card-2:#0c1d19;
  --tp-text:#f1ead9; --tp-muted:#a7b8ae; --tp-line:#29463e;
  --tp-field:#0a1a16; --tp-danger:#f0b3ab; --tp-danger-bg:#3a1d1a;
  --tp-danger-line:#6b3730; --tp-ok:#9fd8bb; --tp-ok-bg:#143327;
  --tp-ok-line:#2c5c46; --tp-shadow:0 14px 34px rgba(0,0,0,.45),0 2px 8px rgba(0,0,0,.3);
}

html.temo-parties-shell body{font-family:var(--tp-body);background:var(--tp-bg);color:var(--tp-text)}
html.temo-parties-shell body::before{display:none}
html.temo-parties-shell .custom-titlebar{
  background:var(--tp-green);color:var(--tp-cream);
  border-bottom:2px solid var(--tp-gold);font-family:var(--tp-head);
}
html.temo-parties-shell .titlebar-company,html.temo-parties-shell .titlebar-page-title{color:var(--tp-cream)}
html.temo-parties-shell .titlebar-btn{color:var(--tp-cream);border-radius:8px}
html.temo-parties-shell .titlebar-btn:hover{background:rgba(246,242,234,.14)}
html.temo-parties-shell .titlebar-btn.close:hover{background:#b3402f;color:#fff}
html.temo-parties-shell .main-content{margin-right:218px;background:var(--tp-bg)}
html.temo-parties-shell body.fullscreen-mode .main-content{margin-right:0}
html.temo-parties-shell body.fullscreen-mode .bottom-dock{display:none !important}

/* الشريط الجانبي الأيمن: نفس عقد #app-dock، موضع وشكل جديدان فقط */
html.temo-parties-shell .bottom-dock{
  position:fixed;top:44px;right:0;bottom:0;width:218px;z-index:400;
  display:flex;flex-direction:column;align-items:stretch;justify-content:flex-start;
  gap:0;padding:14px 12px 12px;overflow-y:auto;overflow-x:hidden;
  background:linear-gradient(180deg,var(--tp-green) 0%,#082420 100%);
  border-top:0;border-left:1px solid rgba(215,161,60,.35);
  box-shadow:-8px 0 26px rgba(10,46,42,.22);color:var(--tp-cream);
  scrollbar-width:thin;scrollbar-color:rgba(215,161,60,.55) transparent;
}
html.temo-parties-shell .bottom-dock::before{
  order:-2;content:"ت  تيمو";display:flex;align-items:center;justify-content:center;
  margin:2px 4px 4px;padding:12px 8px;border-radius:16px;
  border:1px solid rgba(215,161,60,.55);background:rgba(246,242,234,.06);
  color:var(--tp-cream);font-family:var(--tp-head);font-size:1.25rem;font-weight:800;
  letter-spacing:.02em;box-shadow:inset 0 0 0 3px rgba(215,161,60,.10);
}
html.temo-parties-shell .bottom-dock::after{
  order:-1;content:"الحسابات والمشتريات";display:block;text-align:center;margin:0 0 12px;
  color:var(--tp-gold);font-family:var(--tp-head);font-size:.78rem;font-weight:700;
  letter-spacing:.14em;
}
html.temo-parties-shell .dock-nav{
  flex:1 1 auto;display:flex;flex-direction:column;align-items:stretch;
  justify-content:flex-start;gap:3px;min-width:0;overflow:visible;
}
html.temo-parties-shell .dock-sep{width:auto;height:1px;margin:8px 6px;background:rgba(246,242,234,.16)}
html.temo-parties-shell .bottom-dock .nav-item,
html.temo-parties-shell .bottom-dock .nav-dropdown-toggle{
  flex-direction:row;align-items:center;justify-content:flex-start;gap:11px;
  width:100%;min-width:0;padding:10px 12px;border-radius:13px;
  color:rgba(246,242,234,.82) !important;border:1px solid transparent;
  background:transparent !important;
  font-family:var(--tp-head);font-size:.92rem;font-weight:700;text-align:right;
  transition:background .14s,color .14s,border-color .14s;
}
html.temo-parties-shell .bottom-dock .nav-item:hover,
html.temo-parties-shell .bottom-dock .nav-dropdown-toggle:hover{
  background:rgba(246,242,234,.09) !important;color:var(--tp-cream) !important;
  border-color:rgba(215,161,60,.35) !important;
}
html.temo-parties-shell .bottom-dock .nav-item.active{
  background:var(--tp-cream) !important;color:var(--tp-green) !important;
  border-color:var(--tp-gold) !important;
  box-shadow:inset -4px 0 0 var(--tp-gold),0 8px 18px rgba(0,0,0,.22);
}
html.temo-parties-shell .bottom-dock .nav-dropdown.open > .nav-dropdown-toggle,
html.temo-parties-shell .bottom-dock .nav-dropdown:has(.nav-item.active) > .nav-dropdown-toggle{
  background:rgba(215,161,60,.16);color:var(--tp-gold);border-color:rgba(215,161,60,.45);
}
html.temo-parties-shell .bottom-dock .nav-icon{width:22px;height:22px;flex:none;font-size:20px}
html.temo-parties-shell .bottom-dock .nav-icon svg{width:22px;height:22px}
html.temo-parties-shell .bottom-dock .nav-text{flex:1;font-size:.92rem;line-height:1.35;white-space:normal}
html.temo-parties-shell .bottom-dock .nav-caret{
  position:static;width:14px;height:14px;flex:none;opacity:.65;
  transform:rotate(90deg);transition:transform .16s,opacity .16s;
}
html.temo-parties-shell .bottom-dock .nav-dropdown.open .nav-caret{opacity:1;color:var(--tp-gold);transform:rotate(-90deg)}
html.temo-parties-shell .bottom-dock .nav-dropdown{position:relative;margin:0}
/* قوائم الأقسام: تنسدل داخل الشريط تحت عنوانها (تبويبات فرعية) */
html.temo-parties-shell .bottom-dock .nav-dropdown-menu{
  position:static;transform:none;min-width:0;width:100%;margin:3px 0 6px;
  padding:6px;background:rgba(246,242,234,.06);
  border:1px solid rgba(215,161,60,.28);border-radius:14px;box-shadow:none;
  flex-direction:column;gap:2px;
}
html.temo-parties-shell .bottom-dock .nav-dropdown-menu::after{display:none}
html.temo-parties-shell .bottom-dock .nav-dropdown-menu .nav-item{
  padding:8px 10px;font-size:.86rem;border-radius:10px;
}
html.temo-parties-shell .bottom-dock .nav-dropdown-menu .nav-icon{width:18px;height:18px}
html.temo-parties-shell .bottom-dock .nav-dropdown-menu .nav-icon svg{width:18px;height:18px}
html.temo-parties-shell .bottom-dock .nav-dropdown-menu .nav-text{font-size:.86rem}
html.temo-parties-shell .bottom-dock .nav-subflyout-menu{
  position:static;display:flex;min-width:0;margin:2px 0 4px;padding:4px 14px 4px 4px;
  background:transparent;border:0;box-shadow:none;flex-direction:column;gap:2px;
}
html.temo-parties-shell .bottom-dock .nav-sub-caret{display:none}
/* المستخدم + الخروج أسفل الشريط */
html.temo-parties-shell .dock-user{
  position:static;transform:none;flex:none;display:flex;flex-direction:column;
  align-items:stretch;gap:8px;margin-top:14px;padding-top:12px;
  border-top:1px solid rgba(246,242,234,.16);
}
html.temo-parties-shell .dock-user-card{
  padding:9px 11px;background:rgba(246,242,234,.07);
  border:1px solid rgba(215,161,60,.35);border-radius:14px;
}
html.temo-parties-shell .dock-user .user-avatar{
  width:38px;height:38px;border-radius:12px;background:var(--tp-gold);color:var(--tp-green);
  font-family:var(--tp-head);font-weight:800;
}
html.temo-parties-shell .dock-user .user-info{display:flex}
html.temo-parties-shell .dock-user .user-name{color:var(--tp-cream);font-family:var(--tp-head)}
html.temo-parties-shell .dock-user .user-role{color:var(--tp-gold)}
html.temo-parties-shell .dock-logout{
  height:42px;border-radius:13px;background:rgba(179,64,47,.16);
  border:1px solid rgba(240,179,171,.4);color:#f3c1ba !important;
  font-family:var(--tp-head);font-weight:800;
}
html.temo-parties-shell .dock-logout:hover{background:rgba(179,64,47,.3);color:#fff !important;transform:none}
html.temo-parties-shell .dock-logout-text{display:inline}

/* هيدر الشِل أثناء POS: شعار/محل/فرع + عنوان + بحث قائم + إجراءات */
html.temo-parties-shell .top-header{
  background:var(--tp-card) !important;border-bottom:1px solid var(--tp-line) !important;
  box-shadow:0 4px 16px rgba(10,46,42,.06);padding:6px 14px;gap:10px;
  height:auto;min-height:var(--header-height,64px);flex-wrap:wrap;
}
html.temo-parties-shell .header-brand-group{flex:none;gap:9px}
html.temo-parties-shell .header-brand-text{max-width:150px}
html.temo-parties-shell .header-brand-text span{display:none}
html.temo-parties-shell .header-brand-group .page-title{white-space:nowrap}
html.temo-parties-shell .header-actions{flex-wrap:wrap;justify-content:flex-end;row-gap:6px}
html.temo-parties-shell .pos-actions{flex-wrap:wrap}
html.temo-parties-shell .pos-btn,html.temo-parties-shell .header-btn{
  padding:6px 8px;font-size:.82rem;white-space:nowrap;
}
html.temo-parties-shell .time-display .time-date{display:none}
html.temo-parties-shell .header-btn kbd{display:none}
html.temo-parties-shell .header-logo{width:38px;height:38px}
html.temo-parties-shell .header-logo{
  width:44px;height:44px;border-radius:14px;background:var(--tp-green);
  border:1px solid rgba(215,161,60,.6);
}
html.temo-parties-shell .header-brand-text h1{
  color:var(--tp-text);font-family:var(--tp-head);font-size:1.05rem;
}
html.temo-parties-shell .header-brand-text span{color:#9a6a14;font-weight:700}
html.temo-parties-shell[data-theme="dark"] .header-brand-text span{color:var(--tp-gold)}
html.temo-parties-shell .header-brand-sep{background:var(--tp-line)}
html.temo-parties-shell .header-brand-group .page-title h1{
  color:var(--tp-green);font-family:var(--tp-head);font-size:1.15rem;font-weight:800;
}
html.temo-parties-shell[data-theme="dark"] .header-brand-group .page-title h1{color:var(--tp-cream)}
html.temo-parties-shell .page-title-icon{color:var(--tp-gold)}
html.temo-parties-shell #branchScopeSelect{
  background:var(--tp-field);color:var(--tp-text);border:1.5px solid var(--tp-line);
  border-radius:11px;padding:7px 10px;font-family:var(--tp-body);font-weight:700;
}
html.temo-parties-shell .branch-sync-btn{
  background:var(--tp-card-2);color:var(--tp-green);border:1.5px solid var(--tp-line);
  border-radius:11px;
}
html.temo-parties-shell[data-theme="dark"] .branch-sync-btn{color:var(--tp-gold)}
html.temo-parties-shell .header-actions{gap:8px}
html.temo-parties-shell .pos-actions{gap:7px}
html.temo-parties-shell .pos-btn,html.temo-parties-shell .header-btn{
  background:var(--tp-card-2);color:var(--tp-text);
  border:1.5px solid var(--tp-line);border-radius:12px;
  font-family:var(--tp-head);font-weight:700;
  transition:border-color .14s,background .14s,color .14s;
}
html.temo-parties-shell .pos-btn:hover,html.temo-parties-shell .header-btn:hover{
  border-color:var(--tp-gold);background:var(--tp-gold-soft);color:var(--tp-green);
}
html.temo-parties-shell[data-theme="dark"] .pos-btn:hover,
html.temo-parties-shell[data-theme="dark"] .header-btn:hover{background:rgba(215,161,60,.16);color:var(--tp-gold)}
html.temo-parties-shell .pos-btn.fullscreen.active{
  background:var(--tp-green);border-color:var(--tp-green);color:var(--tp-cream);
}
html.temo-parties-shell .header-btn.danger{color:var(--tp-danger);border-color:var(--tp-danger-line)}
html.temo-parties-shell .pos-btn:disabled,html.temo-parties-shell .header-btn:disabled{
  opacity:.5;cursor:not-allowed;
}
html.temo-parties-shell .time-display{color:var(--tp-muted);font-weight:700}
html.temo-parties-shell .time-icon{color:#9a6a14}
html.temo-parties-shell #page-container{background:var(--tp-bg)}
html.temo-parties-shell .app-footer{
  background:var(--tp-card);border-top:1px solid var(--tp-line);color:var(--tp-muted);
}
html.temo-parties-shell button:focus-visible,html.temo-parties-shell a:focus-visible,
html.temo-parties-shell select:focus-visible{
  outline:3px solid rgba(215,161,60,.65);outline-offset:2px;
}
@media (max-width:1100px){
  html.temo-parties-shell .main-content{margin-right:76px}
  html.temo-parties-shell .bottom-dock{width:76px;padding:12px 8px}
  html.temo-parties-shell .bottom-dock::before{content:"ت";font-size:1.3rem;padding:10px 4px}
  html.temo-parties-shell .bottom-dock::after{display:none}
  html.temo-parties-shell .bottom-dock .nav-item,
  html.temo-parties-shell .bottom-dock .nav-dropdown-toggle{justify-content:center;padding:10px 4px}
  html.temo-parties-shell .bottom-dock .nav-text{display:none}
  html.temo-parties-shell .bottom-dock .nav-caret{display:none}
  html.temo-parties-shell .bottom-dock .nav-dropdown-menu{padding:4px}
  html.temo-parties-shell .dock-user .user-info{display:none}
  html.temo-parties-shell .dock-logout-text{display:none}
  html.temo-parties-shell .dock-user-card{justify-content:center;padding:6px}
}
@media (prefers-reduced-motion:reduce){
  html.temo-parties-shell *,html.temo-parties-shell *::before,html.temo-parties-shell *::after{
    animation-duration:.01ms !important;animation-iteration-count:1 !important;
    transition-duration:.01ms !important;scroll-behavior:auto !important;
  }
}

html.temo-parties-shell[data-tp-route="clients"] .bottom-dock::after{content:"العملاء"}
html.temo-parties-shell[data-tp-route="installments"] .bottom-dock::after{content:"الأقساط والتحصيل"}
html.temo-parties-shell[data-tp-route="debts"] .bottom-dock::after{content:"المديونيات والتحصيل"}
html.temo-parties-shell[data-tp-route="suppliers"] .bottom-dock::after{content:"الموردين"}
html.temo-parties-shell[data-tp-route="purchases"] .bottom-dock::after{content:"مشتريات الأجهزة"}
html.temo-parties-shell[data-tp-route="purchases-general"] .bottom-dock::after{content:"المشتريات العامة"}
html.temo-parties-shell[data-tp-route="accessory-purchases"] .bottom-dock::after{content:"مشتريات الإكسسوارات"}
html.temo-parties-shell[data-tp-route="repair-parts-purchases"] .bottom-dock::after{content:"مشتريات قطع الغيار"}
/* ── المديونيات/التحصيل (fragment داخل الشِل) ── */
html.temo-parties-shell .dbt-container{padding:20px 22px;font-family:var(--tp-body)}
html.temo-parties-shell .dbt-title{color:var(--tp-green);font-family:var(--tp-head);font-size:1.35rem;font-weight:800}
html.temo-parties-shell[data-theme="dark"] .dbt-title{color:var(--tp-cream)}
html.temo-parties-shell .dbt-banner{border-radius:15px;border:1px solid var(--tp-line);background:var(--tp-card);color:var(--tp-text)}
html.temo-parties-shell .dbt-banner.ok{background:var(--tp-ok-bg);color:var(--tp-ok);border-color:var(--tp-ok-line)}
html.temo-parties-shell .dbt-banner.warn{background:var(--tp-gold-soft);color:#6d4c0d;border-color:var(--tp-gold)}
html.temo-parties-shell .dbt-banner.off{background:var(--tp-danger-bg);color:var(--tp-danger);border-color:var(--tp-danger-line)}
html.temo-parties-shell .dbt-card{background:var(--tp-card);border:1px solid var(--tp-line);border-radius:17px;box-shadow:0 3px 12px rgba(10,46,42,.06);padding:15px}
html.temo-parties-shell .dbt-card .l{color:var(--tp-muted);font-weight:700}
html.temo-parties-shell .dbt-card .v{color:var(--tp-green);font-family:var(--tp-head);font-weight:800}
html.temo-parties-shell[data-theme="dark"] .dbt-card .v{color:var(--tp-gold)}
html.temo-parties-shell .dbt-card.debt .v{color:var(--tp-danger)}
html.temo-parties-shell .dbt-camp,html.temo-parties-shell .dbt-table-wrap{background:var(--tp-card);border:1px solid var(--tp-line);border-radius:17px;box-shadow:var(--tp-shadow)}
html.temo-parties-shell .dbt-container table th{background:var(--tp-green) !important;color:var(--tp-cream) !important;font-family:var(--tp-head);padding:11px 12px}
html.temo-parties-shell .dbt-container table td{padding:10px 12px;border-bottom:1px solid var(--tp-line);color:var(--tp-text)}
html.temo-parties-shell .dbt-container input,html.temo-parties-shell .dbt-container select{background:var(--tp-field);color:var(--tp-text);border:1.5px solid var(--tp-line);border-radius:12px;padding:9px 12px;font-family:var(--tp-body)}
html.temo-parties-shell .dbt-container button{font-family:var(--tp-head);font-weight:800;border-radius:12px;border:1.5px solid var(--tp-line);background:var(--tp-card-2);color:var(--tp-text);padding:9px 15px;cursor:pointer}
html.temo-parties-shell .dbt-container button:hover{border-color:var(--tp-gold)}
html.temo-parties-shell .dbt-container button:disabled{opacity:.5;cursor:not-allowed}
html.temo-parties-shell #dbtModal{background:rgba(7,26,23,.55)}
html.temo-parties-shell #dbtModalBox{background:var(--tp-card);color:var(--tp-text);border:1px solid var(--tp-line);border-radius:20px;box-shadow:0 28px 70px rgba(7,26,23,.4)}
html.temo-parties-shell .dbt-empty{color:var(--tp-muted);text-align:center;padding:34px}
`;
  const CSS = `@font-face{font-family:'Tajawal';font-style:normal;font-weight:400;font-display:swap;src:url('app://elos/assets/fonts/tajawal-arabic-400.woff2') format('woff2');}@font-face{font-family:'Tajawal';font-style:normal;font-weight:400;font-display:swap;src:url('app://elos/assets/fonts/tajawal-latin-400.woff2') format('woff2');unicode-range:U+0000-00FF,U+2000-206F;}
@font-face{font-family:'Tajawal';font-style:normal;font-weight:500;font-display:swap;src:url('app://elos/assets/fonts/tajawal-arabic-500.woff2') format('woff2');}@font-face{font-family:'Tajawal';font-style:normal;font-weight:500;font-display:swap;src:url('app://elos/assets/fonts/tajawal-latin-500.woff2') format('woff2');unicode-range:U+0000-00FF,U+2000-206F;}
@font-face{font-family:'Tajawal';font-style:normal;font-weight:700;font-display:swap;src:url('app://elos/assets/fonts/tajawal-arabic-700.woff2') format('woff2');}@font-face{font-family:'Tajawal';font-style:normal;font-weight:700;font-display:swap;src:url('app://elos/assets/fonts/tajawal-latin-700.woff2') format('woff2');unicode-range:U+0000-00FF,U+2000-206F;}
@font-face{font-family:'Tajawal';font-style:normal;font-weight:800;font-display:swap;src:url('app://elos/assets/fonts/tajawal-arabic-800.woff2') format('woff2');}@font-face{font-family:'Tajawal';font-style:normal;font-weight:800;font-display:swap;src:url('app://elos/assets/fonts/tajawal-latin-800.woff2') format('woff2');unicode-range:U+0000-00FF,U+2000-206F;}
@font-face{font-family:'Tajawal';font-style:normal;font-weight:900;font-display:swap;src:url('app://elos/assets/fonts/tajawal-arabic-900.woff2') format('woff2');}@font-face{font-family:'Tajawal';font-style:normal;font-weight:900;font-display:swap;src:url('app://elos/assets/fonts/tajawal-latin-900.woff2') format('woff2');unicode-range:U+0000-00FF,U+2000-206F;}
html.temo-parties-redesign, html.temo-parties-shell{
  --tp-green:#0a2e2a; --tp-green-2:#0e3d37; --tp-green-3:#14524a;
  --tp-cream:#f6f2ea; --tp-gold:#d7a13c; --tp-gold-soft:#f3e3bd;
  --tp-bg:#f6f2ea; --tp-card:#ffffff; --tp-card-2:#fbf8f1;
  --tp-text:#17302b; --tp-muted:#687a72; --tp-line:#e4ddd0;
  --tp-field:#fdfbf7; --tp-danger:#9b2c24; --tp-danger-bg:#fdf0ee;
  --tp-danger-line:#ecc3bd; --tp-ok:#176b4d; --tp-ok-bg:#eaf5ef;
  --tp-ok-line:#bfe0cf; --tp-shadow:0 14px 34px rgba(10,46,42,.13),0 2px 8px rgba(10,46,42,.07);
  --tp-body:'Tajawal','Segoe UI',system-ui,sans-serif;
  --tp-head:'Noto Kufi Arabic','Tajawal','Segoe UI',system-ui,sans-serif;
}
html.temo-parties-redesign[data-theme="dark"], html.temo-parties-shell[data-theme="dark"]{
  --tp-bg:#071512; --tp-card:#10241f; --tp-card-2:#0c1d19;
  --tp-text:#f1ead9; --tp-muted:#a7b8ae; --tp-line:#29463e;
  --tp-field:#0a1a16; --tp-danger:#f0b3ab; --tp-danger-bg:#3a1d1a;
  --tp-danger-line:#6b3730; --tp-ok:#9fd8bb; --tp-ok-bg:#143327;
  --tp-ok-line:#2c5c46; --tp-shadow:0 14px 34px rgba(0,0,0,.45),0 2px 8px rgba(0,0,0,.3);
}


/* ── أساس الصفحة ── */
html.temo-parties-redesign body{font-family:var(--tp-body);background:var(--tp-bg) !important;color:var(--tp-text)}
html.temo-parties-redesign h1,html.temo-parties-redesign h2,html.temo-parties-redesign h3,
html.temo-parties-redesign button{font-family:var(--tp-head)}
html.temo-parties-redesign input,html.temo-parties-redesign select,html.temo-parties-redesign textarea{font-family:var(--tp-body)}
html.temo-parties-redesign button:focus-visible,html.temo-parties-redesign a:focus-visible,
html.temo-parties-redesign input:focus-visible,html.temo-parties-redesign select:focus-visible,
html.temo-parties-redesign textarea:focus-visible{outline:3px solid rgba(215,161,60,.65);outline-offset:2px}
html.temo-parties-redesign ::-webkit-scrollbar{width:9px;height:9px}
html.temo-parties-redesign ::-webkit-scrollbar-thumb{background:rgba(215,161,60,.5);border-radius:99px}
html.temo-parties-redesign ::-webkit-scrollbar-track{background:transparent}
html.temo-parties-redesign .container,html.temo-parties-redesign .main-content,
html.temo-parties-redesign .wh-wrap,html.temo-parties-redesign .inst-wrap{padding:16px 20px 26px}
html.temo-parties-redesign .tp-title-icon{display:inline-flex;align-items:center;justify-content:center;width:42px;height:42px;flex:none;border-radius:14px;background:linear-gradient(140deg,var(--tp-green-2),var(--tp-green));color:var(--tp-gold);border:1px solid rgba(215,161,60,.6);box-shadow:inset 0 -3px 0 rgba(215,161,60,.85)}
html.temo-parties-redesign .tp-title-icon svg{width:22px;height:22px}

/* ── هيدر الشاشة: عنوان + إجراءات (بحث/أساسي داخل الشاشة كما هو) ── */
html.temo-parties-redesign .wh-head,html.temo-parties-redesign .inst-head{
  display:flex;align-items:center;justify-content:space-between;gap:14px;flex-wrap:wrap;
  background:var(--tp-card);border:1px solid var(--tp-line);border-radius:19px;
  box-shadow:0 4px 16px rgba(10,46,42,.06);padding:14px 18px;margin:14px 20px 14px}
html.temo-parties-redesign .container .wh-head,html.temo-parties-redesign .main-content .wh-head,
html.temo-parties-redesign .wh-wrap .wh-head,html.temo-parties-redesign .inst-wrap .inst-head{margin:0 0 14px}
html.temo-parties-redesign .wh-title,html.temo-parties-redesign .inst-title{
  display:flex;align-items:center;gap:11px;color:var(--tp-green);
  font-family:var(--tp-head);font-size:1.35rem;font-weight:800;line-height:1.3}
html.temo-parties-redesign[data-theme="dark"] .wh-title,html.temo-parties-redesign[data-theme="dark"] .inst-title{color:var(--tp-cream)}
html.temo-parties-redesign .wh-sub{color:var(--tp-muted);font-weight:700;font-size:.86rem;margin-top:2px}
html.temo-parties-redesign .wh-head-actions{display:flex;gap:8px;flex-wrap:wrap;align-items:center}
html.temo-parties-redesign .wh-ico,html.temo-parties-redesign .inst-title .ico{color:var(--tp-gold);display:inline-flex}

/* ── أزرار ── */
html.temo-parties-redesign .btn,html.temo-parties-redesign .btn-modal,html.temo-parties-redesign .inst-submit{
  display:inline-flex;align-items:center;justify-content:center;gap:7px;cursor:pointer;
  padding:10px 16px;border-radius:13px;border:1.5px solid var(--tp-line);
  background:var(--tp-card);color:var(--tp-text);font-family:var(--tp-head);font-weight:800;font-size:.9rem;
  text-decoration:none;transition:border-color .14s,background .14s,filter .14s}
html.temo-parties-redesign .btn:hover,html.temo-parties-redesign .btn-modal:hover{border-color:var(--tp-gold)}
html.temo-parties-redesign .btn-primary,html.temo-parties-redesign .btn-success,html.temo-parties-redesign .btn-submit,
html.temo-parties-redesign .inst-submit,html.temo-parties-redesign .inst-modal-actions .primary{
  background:linear-gradient(120deg,var(--tp-green-2),var(--tp-green)) !important;color:var(--tp-cream) !important;
  border-color:var(--tp-green) !important;box-shadow:inset 0 -3px 0 rgba(215,161,60,.85)}
html.temo-parties-redesign .btn-primary:hover,html.temo-parties-redesign .btn-success:hover,
html.temo-parties-redesign .btn-submit:hover{filter:brightness(1.14)}
html.temo-parties-redesign .btn-secondary,html.temo-parties-redesign .btn-ghost,html.temo-parties-redesign .btn-cancel{
  background:var(--tp-card-2);color:var(--tp-text)}
html.temo-parties-redesign .btn-danger{background:var(--tp-danger-bg) !important;color:var(--tp-danger) !important;border-color:var(--tp-danger-line) !important}
html.temo-parties-redesign .btn-sm{padding:7px 12px;font-size:.82rem;border-radius:11px}
html.temo-parties-redesign .btn:disabled,html.temo-parties-redesign button:disabled{opacity:.5;cursor:not-allowed}
html.temo-parties-redesign .nav-btn-sm{background:var(--tp-card-2);border:1.5px solid var(--tp-line);border-radius:11px;color:var(--tp-text);font-family:var(--tp-head);font-weight:700;padding:7px 12px;cursor:pointer}
html.temo-parties-redesign .wh-row-btn{background:var(--tp-card-2);border:1.5px solid var(--tp-line);border-radius:10px;color:var(--tp-text);cursor:pointer;padding:6px 9px}
html.temo-parties-redesign .wh-row-btn:hover{border-color:var(--tp-gold);color:var(--tp-green)}
html.temo-parties-redesign .wh-menu{background:var(--tp-card);border:1px solid var(--tp-line);border-radius:15px;box-shadow:var(--tp-shadow);padding:6px}
html.temo-parties-redesign .wh-menu-item{display:flex;align-items:center;gap:8px;width:100%;text-align:right;background:transparent;border:0;border-radius:10px;padding:9px 11px;color:var(--tp-text);font-family:var(--tp-head);font-weight:700;cursor:pointer}
html.temo-parties-redesign .wh-menu-item:hover{background:var(--tp-gold-soft);color:var(--tp-green)}
html.temo-parties-redesign[data-theme="dark"] .wh-menu-item:hover{background:rgba(215,161,60,.15);color:var(--tp-gold)}

/* ── شريط المؤشرات ── */
html.temo-parties-redesign .kpi-strip{
  display:flex;align-items:center;gap:8px;flex-wrap:wrap;background:var(--tp-card);
  border:1px solid var(--tp-line);border-radius:17px;box-shadow:0 3px 12px rgba(10,46,42,.05);
  padding:11px 14px;margin-bottom:14px}
html.temo-parties-redesign .kpi-chip{
  display:inline-flex;align-items:center;gap:7px;background:var(--tp-card-2);
  border:1.5px solid var(--tp-line);border-radius:999px;padding:7px 13px;
  color:var(--tp-muted);font-weight:700;font-size:.86rem;font-family:var(--tp-body)}
html.temo-parties-redesign button.kpi-chip{cursor:pointer}
html.temo-parties-redesign button.kpi-chip:hover{border-color:var(--tp-gold)}
html.temo-parties-redesign .kpi-chip strong{color:var(--tp-green);font-family:var(--tp-head);font-weight:800;font-size:1rem}
html.temo-parties-redesign[data-theme="dark"] .kpi-chip strong{color:var(--tp-gold)}
html.temo-parties-redesign .kpi-chip svg{color:#9a6a14}
html.temo-parties-redesign[data-theme="dark"] .kpi-chip svg{color:var(--tp-gold)}
html.temo-parties-redesign .kpi-sep{width:1px;height:22px;background:var(--tp-line)}
html.temo-parties-redesign .kpi-chip--alert,html.temo-parties-redesign .kpi-chip--overdue{background:var(--tp-danger-bg);border-color:var(--tp-danger-line);color:var(--tp-danger)}
html.temo-parties-redesign .kpi-chip--alert strong,html.temo-parties-redesign .kpi-chip--overdue strong{color:var(--tp-danger)}
html.temo-parties-redesign .kpi-chip--collections,html.temo-parties-redesign .kpi-chip--collected,
html.temo-parties-redesign .kpi-chip--revenue{background:var(--tp-ok-bg);border-color:var(--tp-ok-line);color:var(--tp-ok)}
html.temo-parties-redesign .kpi-chip--collections strong,html.temo-parties-redesign .kpi-chip--collected strong,
html.temo-parties-redesign .kpi-chip--revenue strong{color:var(--tp-ok)}
html.temo-parties-redesign .kpi-cur{color:var(--tp-muted);font-size:.78rem;font-weight:700}
html.temo-parties-redesign .kpi-n{background:var(--tp-gold-soft);color:#6d4c0d;border-radius:999px;padding:1px 8px;font-weight:800;font-size:.78rem}

/* ── بحث/فلاتر/تبويبات/أدوات ── */
html.temo-parties-redesign .actions-bar,html.temo-parties-redesign .action-bar,html.temo-parties-redesign .wh-toolbar,
html.temo-parties-redesign .inst-filters,html.temo-parties-redesign .date-filter-bar,html.temo-parties-redesign .clients-bulk-bar{
  display:flex;align-items:center;gap:9px;flex-wrap:wrap;background:var(--tp-card);
  border:1px solid var(--tp-line);border-radius:17px;padding:11px 14px;margin-bottom:14px}
html.temo-parties-redesign .search-box,html.temo-parties-redesign .wh-search{position:relative;flex:1 1 260px;min-width:200px}
html.temo-parties-redesign .filter-group,html.temo-parties-redesign .category-filters,
html.temo-parties-redesign .supplier-filter-group{display:flex;gap:7px;flex-wrap:wrap;align-items:center}
html.temo-parties-redesign .filter-btn,html.temo-parties-redesign .category-btn,html.temo-parties-redesign .led-tab,
html.temo-parties-redesign .detail-tab,html.temo-parties-redesign .inst-tabs button{
  padding:8px 15px;cursor:pointer;background:var(--tp-card-2);color:var(--tp-text);
  border:1.5px solid var(--tp-line);border-radius:999px;font-family:var(--tp-head);font-weight:700;font-size:.87rem;
  transition:border-color .14s,background .14s,color .14s}
html.temo-parties-redesign .filter-btn:hover,html.temo-parties-redesign .category-btn:hover,
html.temo-parties-redesign .led-tab:hover,html.temo-parties-redesign .detail-tab:hover{border-color:var(--tp-gold)}
html.temo-parties-redesign .filter-btn.active,html.temo-parties-redesign .category-btn.active,
html.temo-parties-redesign .led-tab.is-active,html.temo-parties-redesign .led-tab.active,
html.temo-parties-redesign .detail-tab.active,html.temo-parties-redesign .inst-tabs button.active{
  background:var(--tp-green) !important;color:var(--tp-cream) !important;border-color:var(--tp-green) !important;
  box-shadow:inset 0 -3px 0 rgba(215,161,60,.85)}
html.temo-parties-redesign .led-tabs,html.temo-parties-redesign .inst-tabs{display:flex;gap:7px;flex-wrap:wrap;margin-bottom:12px}
html.temo-parties-redesign .led-tab-count,html.temo-parties-redesign .inst-tab-badge{background:var(--tp-gold-soft);color:#6d4c0d;border-radius:999px;padding:1px 8px;font-weight:800;font-size:.78rem}
html.temo-parties-redesign .wh-count{color:var(--tp-muted);font-weight:800;font-family:var(--tp-head)}

/* ── حقول ── */
html.temo-parties-redesign .form-control,html.temo-parties-redesign .form-input,html.temo-parties-redesign .form-select,
html.temo-parties-redesign .search-input,html.temo-parties-redesign .inst-field input,html.temo-parties-redesign .inst-field select,
html.temo-parties-redesign .inst-field textarea,html.temo-parties-redesign .search-box input,html.temo-parties-redesign .wh-search input{
  background:var(--tp-field);color:var(--tp-text);border:1.5px solid var(--tp-line);
  border-radius:12px;padding:10px 13px;font-size:.93rem;width:100%}
html.temo-parties-redesign .form-control:focus,html.temo-parties-redesign .form-input:focus,
html.temo-parties-redesign .form-select:focus{border-color:var(--tp-gold);outline:none;box-shadow:0 0 0 3px rgba(215,161,60,.25)}
html.temo-parties-redesign input[type="checkbox"],html.temo-parties-redesign input[type="radio"]{accent-color:var(--tp-green-3);width:17px;height:17px}
html.temo-parties-redesign .form-group{margin-bottom:13px}
html.temo-parties-redesign .form-label,html.temo-parties-redesign .inst-field label{
  display:block;color:var(--tp-text);font-family:var(--tp-head);font-weight:800;font-size:.87rem;margin-bottom:6px}
html.temo-parties-redesign .form-row,html.temo-parties-redesign .inst-row2,html.temo-parties-redesign .inst-row3{
  display:grid;gap:12px}
html.temo-parties-redesign .form-row{grid-template-columns:repeat(auto-fit,minmax(180px,1fr))}
html.temo-parties-redesign .inst-row2{grid-template-columns:repeat(auto-fit,minmax(200px,1fr))}
html.temo-parties-redesign .inst-row3{grid-template-columns:repeat(auto-fit,minmax(150px,1fr))}
html.temo-parties-redesign .required{color:var(--tp-danger)}
html.temo-parties-redesign .ip-hint,html.temo-parties-redesign .inst-hint,html.temo-parties-redesign .pm-hint{color:var(--tp-muted);font-size:.82rem;font-weight:600}
html.temo-parties-redesign .radio-group{display:flex;gap:9px;flex-wrap:wrap}
html.temo-parties-redesign .radio-option{display:flex;align-items:center;gap:7px;background:var(--tp-card-2);border:1.5px solid var(--tp-line);border-radius:12px;padding:9px 13px;cursor:pointer;font-weight:700}
html.temo-parties-redesign .radio-option:has(input:checked){border-color:var(--tp-gold);background:var(--tp-gold-soft);color:var(--tp-green)}
html.temo-parties-redesign[data-theme="dark"] .radio-option:has(input:checked){background:rgba(215,161,60,.15);color:var(--tp-gold)}
html.temo-parties-redesign .searchable-dropdown,html.temo-parties-redesign .pick-list,html.temo-parties-redesign .inst-drop{
  background:var(--tp-card);border:1px solid var(--tp-line);border-radius:15px;box-shadow:var(--tp-shadow)}
html.temo-parties-redesign .searchable-dropdown-item,html.temo-parties-redesign .pick{padding:10px 13px;border-radius:11px;cursor:pointer;color:var(--tp-text)}
html.temo-parties-redesign .searchable-dropdown-item:hover,html.temo-parties-redesign .pick:hover{background:var(--tp-gold-soft)}
html.temo-parties-redesign .searchable-dropdown-empty,html.temo-parties-redesign .pick-note{color:var(--tp-muted);padding:14px;text-align:center}

/* ── جداول ── */
html.temo-parties-redesign .wh-table-wrap,html.temo-parties-redesign .table-container,html.temo-parties-redesign .table-wrapper{
  background:var(--tp-card);border:1px solid var(--tp-line);border-radius:18px;
  box-shadow:0 4px 16px rgba(10,46,42,.06);overflow:auto;margin-bottom:14px}
html.temo-parties-redesign table{border-collapse:collapse;width:100%}
html.temo-parties-redesign table th,html.temo-parties-redesign .wh-table th,html.temo-parties-redesign .table-container th,
html.temo-parties-redesign .inst-table th,html.temo-parties-redesign .bd-table th,
html.temo-parties-redesign .transactions-table th,html.temo-parties-redesign .sales-report-table th{
  background:var(--tp-green) !important;color:var(--tp-cream) !important;font-family:var(--tp-head);font-weight:800;
  font-size:.87rem;padding:12px;text-align:right;white-space:nowrap}
html.temo-parties-redesign .wh-table td,html.temo-parties-redesign .table-container td,
html.temo-parties-redesign .inst-table td,html.temo-parties-redesign .bd-table td,
html.temo-parties-redesign .transactions-table td,html.temo-parties-redesign .sales-report-table td{
  padding:11px 12px;border-bottom:1px solid var(--tp-line);color:var(--tp-text);font-size:.92rem;vertical-align:middle}
html.temo-parties-redesign tbody tr{transition:background .12s}
html.temo-parties-redesign tbody tr:hover{background:var(--tp-card-2)}
html.temo-parties-redesign .sortable{cursor:pointer}
html.temo-parties-redesign .table-header{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:13px 16px;border-bottom:1px solid var(--tp-line)}
html.temo-parties-redesign .table-title{font-family:var(--tp-head);font-weight:800;color:var(--tp-green)}
html.temo-parties-redesign[data-theme="dark"] .table-title{color:var(--tp-cream)}
html.temo-parties-redesign .table-count{color:var(--tp-muted);font-weight:700}
html.temo-parties-redesign .num,html.temo-parties-redesign .mono{font-variant-numeric:tabular-nums;font-weight:700}
html.temo-parties-redesign .wh-badge,html.temo-parties-redesign .type-badge,html.temo-parties-redesign .balance-badge,
html.temo-parties-redesign .inst-badge,html.temo-parties-redesign .part-badge,html.temo-parties-redesign .led-state{
  display:inline-flex;align-items:center;gap:5px;border-radius:999px;padding:3px 11px;
  background:var(--tp-gold-soft);color:#6d4c0d;border:1px solid var(--tp-gold);font-weight:800;font-size:.79rem}
html.temo-parties-redesign .led-state--returned{background:var(--tp-danger-bg);color:var(--tp-danger);border-color:var(--tp-danger-line)}
html.temo-parties-redesign .led-state--done{background:var(--tp-ok-bg);color:var(--tp-ok);border-color:var(--tp-ok-line)}
html.temo-parties-redesign .supplier-avatar,html.temo-parties-redesign #detailAvatar{
  background:linear-gradient(140deg,var(--tp-green-2),var(--tp-green));color:var(--tp-gold);
  border-radius:13px;font-family:var(--tp-head);font-weight:800}
html.temo-parties-redesign .led-ref{font-family:var(--tp-head);font-weight:800;color:var(--tp-green)}
html.temo-parties-redesign[data-theme="dark"] .led-ref{color:var(--tp-gold)}
html.temo-parties-redesign .led-sub,html.temo-parties-redesign .pg-row-title{color:var(--tp-muted);font-size:.83rem}
html.temo-parties-redesign .highlight{background:rgba(215,161,60,.28);border-radius:5px;padding:0 3px}

/* ── ترقيم ── */
html.temo-parties-redesign .pagination-container,html.temo-parties-redesign .led-pager{
  display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;
  background:var(--tp-card);border:1px solid var(--tp-line);border-radius:15px;padding:10px 14px;margin-bottom:14px}
html.temo-parties-redesign .pagination-controls,html.temo-parties-redesign .led-pager-controls,
html.temo-parties-redesign .pagination-buttons{display:flex;gap:6px;align-items:center;flex-wrap:wrap}
html.temo-parties-redesign .page-btn,html.temo-parties-redesign .led-pager button{
  min-width:38px;padding:8px 12px;cursor:pointer;background:var(--tp-card-2);color:var(--tp-text);
  border:1.5px solid var(--tp-line);border-radius:11px;font-family:var(--tp-head);font-weight:800}
html.temo-parties-redesign .page-btn:hover,html.temo-parties-redesign .led-pager button:hover{border-color:var(--tp-gold)}
html.temo-parties-redesign .page-btn.active,html.temo-parties-redesign .page-btn.current{
  background:var(--tp-green) !important;color:var(--tp-cream) !important;border-color:var(--tp-green) !important}
html.temo-parties-redesign .pagination-info,html.temo-parties-redesign .led-pager-info{color:var(--tp-muted);font-weight:700;font-size:.86rem}

/* ── كروت/ملخصات/تفاصيل ── */
html.temo-parties-redesign .stat-card,html.temo-parties-redesign .summary-card,html.temo-parties-redesign .inst-card,
html.temo-parties-redesign .summary-box,html.temo-parties-redesign .detail-box,html.temo-parties-redesign .info-item{
  background:var(--tp-card);border:1px solid var(--tp-line);border-radius:17px;
  box-shadow:0 3px 12px rgba(10,46,42,.05);padding:15px}
html.temo-parties-redesign .stat-label,html.temo-parties-redesign .summary-label,html.temo-parties-redesign .info-label,
html.temo-parties-redesign .detail-label{color:var(--tp-muted);font-weight:700;font-size:.85rem}
html.temo-parties-redesign .stat-value,html.temo-parties-redesign .summary-value,html.temo-parties-redesign .info-value,
html.temo-parties-redesign .detail-value{color:var(--tp-green);font-family:var(--tp-head);font-weight:800}
html.temo-parties-redesign[data-theme="dark"] .stat-value,html.temo-parties-redesign[data-theme="dark"] .summary-value,
html.temo-parties-redesign[data-theme="dark"] .info-value,html.temo-parties-redesign[data-theme="dark"] .detail-value{color:var(--tp-gold)}
html.temo-parties-redesign .stat-icon{color:var(--tp-gold)}
html.temo-parties-redesign .info-grid,html.temo-parties-redesign .details-grid,html.temo-parties-redesign .summary-grid{
  display:grid;grid-template-columns:repeat(auto-fit,minmax(190px,1fr));gap:11px}
html.temo-parties-redesign .summary-item,html.temo-parties-redesign .summary-row,html.temo-parties-redesign .inst-summary-row,
html.temo-parties-redesign .detail-row,html.temo-parties-redesign .info-row{
  display:flex;align-items:center;justify-content:space-between;gap:12px;padding:8px 2px;border-bottom:1px dashed var(--tp-line)}
html.temo-parties-redesign .summary-total,html.temo-parties-redesign .summary-row.total{
  background:linear-gradient(120deg,var(--tp-green-2),var(--tp-green));color:var(--tp-cream);
  border-radius:14px;padding:13px 16px;border-bottom:0;font-family:var(--tp-head);font-weight:800}
html.temo-parties-redesign .summary-total-value{color:var(--tp-gold);font-family:var(--tp-head);font-weight:800;font-size:1.15rem}
html.temo-parties-redesign .section-title,html.temo-parties-redesign .details-header,html.temo-parties-redesign .inst-card-title,
html.temo-parties-redesign .summary-header{color:var(--tp-green);font-family:var(--tp-head);font-weight:800;font-size:1.02rem}
html.temo-parties-redesign[data-theme="dark"] .section-title,html.temo-parties-redesign[data-theme="dark"] .details-header,
html.temo-parties-redesign[data-theme="dark"] .inst-card-title,html.temo-parties-redesign[data-theme="dark"] .summary-header{color:var(--tp-cream)}
html.temo-parties-redesign .form-section,html.temo-parties-redesign .details-section,html.temo-parties-redesign .inst-sec{
  background:var(--tp-card-2);border:1px solid var(--tp-line);border-radius:16px;padding:15px;margin-bottom:13px}
html.temo-parties-redesign .settlement-alert,html.temo-parties-redesign .success-box{
  border-radius:15px;padding:13px 15px;border:1px solid var(--tp-ok-line);background:var(--tp-ok-bg);color:var(--tp-text)}
html.temo-parties-redesign .alert-title{font-family:var(--tp-head);font-weight:800}
html.temo-parties-redesign .text-success{color:var(--tp-ok) !important;font-weight:800}
html.temo-parties-redesign .ip-qty-warn,html.temo-parties-redesign .warn{color:var(--tp-danger);font-weight:800}

/* ── مودالات (ثابتة وديناميكية) — لا display هنا: الإظهار للبائع ── */
html.temo-parties-redesign .modal,html.temo-parties-redesign .modal-overlay,
html.temo-parties-redesign .inst-modal,html.temo-parties-redesign .pg-modal-overlay{
  background:rgba(7,26,23,.55) !important;backdrop-filter:blur(2px)}
html.temo-parties-redesign .modal-content,html.temo-parties-redesign .inst-modal-box,html.temo-parties-redesign .pg-modal{
  background:var(--tp-card);color:var(--tp-text);border:1px solid var(--tp-line);
  border-radius:21px;box-shadow:0 28px 70px rgba(7,26,23,.42);overflow:hidden}
html.temo-parties-redesign .modal-header,html.temo-parties-redesign .inst-modal-head,html.temo-parties-redesign .pg-modal-header{
  display:flex;align-items:center;justify-content:space-between;gap:12px;
  background:linear-gradient(120deg,var(--tp-green-2),var(--tp-green)) !important;color:var(--tp-cream) !important;
  border-bottom:2px solid var(--tp-gold);padding:15px 19px}
html.temo-parties-redesign .modal-title,html.temo-parties-redesign .pg-modal-title{
  color:var(--tp-cream) !important;font-family:var(--tp-head);font-weight:800;font-size:1.12rem}
html.temo-parties-redesign .modal-subtitle{color:rgba(246,242,234,.78);font-size:.85rem;font-weight:600}
html.temo-parties-redesign .modal-close,html.temo-parties-redesign .pg-modal-close{
  background:rgba(246,242,234,.12);color:var(--tp-cream);border:1px solid rgba(215,161,60,.55);
  border-radius:11px;width:38px;height:38px;cursor:pointer;font-size:1.05rem;flex:none}
html.temo-parties-redesign .modal-close:hover,html.temo-parties-redesign .pg-modal-close:hover{background:rgba(179,64,47,.75);color:#fff}
html.temo-parties-redesign .modal-body,html.temo-parties-redesign .inst-modal-body,html.temo-parties-redesign .pg-modal-body{
  background:var(--tp-bg);color:var(--tp-text);padding:18px 19px}
html.temo-parties-redesign .modal-footer,html.temo-parties-redesign .inst-modal-actions{
  display:flex;gap:9px;flex-wrap:wrap;align-items:center;background:var(--tp-card);
  border-top:1px solid var(--tp-line);padding:14px 19px}
html.temo-parties-redesign .history-list,html.temo-parties-redesign .transaction-list{
  background:var(--tp-card);border:1px solid var(--tp-line);border-radius:15px}
html.temo-parties-redesign .bulk-device-card,html.temo-parties-redesign .invoice-item-row,
html.temo-parties-redesign .return-item,html.temo-parties-redesign .return-purchase-item,
html.temo-parties-redesign .device-row,html.temo-parties-redesign .detail-item-row{
  background:var(--tp-card);border:1.5px solid var(--tp-line);border-radius:15px;padding:13px;margin-bottom:10px}
html.temo-parties-redesign .bulk-device-card:hover,html.temo-parties-redesign .return-item:hover{border-color:var(--tp-gold)}
html.temo-parties-redesign .btn-remove-device,html.temo-parties-redesign .btn-remove-item{
  background:var(--tp-danger-bg);color:var(--tp-danger);border:1.5px solid var(--tp-danger-line);
  border-radius:11px;padding:8px 13px;cursor:pointer;font-family:var(--tp-head);font-weight:800}
html.temo-parties-redesign .btn-add-device{background:var(--tp-gold-soft);color:#6d4c0d;border:1.5px dashed var(--tp-gold);border-radius:13px;padding:11px 16px;cursor:pointer;font-family:var(--tp-head);font-weight:800}
html.temo-parties-redesign[data-theme="dark"] .btn-add-device{background:rgba(215,161,60,.13);color:var(--tp-gold)}
html.temo-parties-redesign .ip-add-new{background:var(--tp-card-2);border:1.5px dashed var(--tp-gold);border-radius:15px;padding:14px}
html.temo-parties-redesign .led-bd{background:var(--tp-card);border:1px solid var(--tp-line);border-radius:15px;padding:14px}
html.temo-parties-redesign .led-bd-note{color:var(--tp-muted);font-size:.85rem;font-weight:600}
html.temo-parties-redesign .pg-detail-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:11px}
html.temo-parties-redesign .pg-detail{background:var(--tp-card);border:1px solid var(--tp-line);border-radius:14px;padding:12px}
html.temo-parties-redesign .pg-detail-label{color:var(--tp-muted);font-weight:700;font-size:.83rem}
html.temo-parties-redesign .pg-detail-value{color:var(--tp-green);font-family:var(--tp-head);font-weight:800}
html.temo-parties-redesign[data-theme="dark"] .pg-detail-value{color:var(--tp-gold)}

/* ── أقساط/تحصيل ── */
html.temo-parties-redesign .inst-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(320px,1fr));gap:14px}
html.temo-parties-redesign .inst-due-bar,html.temo-parties-redesign .inst-due-sum{display:flex;gap:8px;flex-wrap:wrap;align-items:center}
html.temo-parties-redesign .inst-due-list,html.temo-parties-redesign .inst-contracts{display:flex;flex-direction:column;gap:10px}
html.temo-parties-redesign .due-row,html.temo-parties-redesign .inst-contract{
  background:var(--tp-card);border:1.5px solid var(--tp-line);border-radius:16px;padding:14px 16px;
  box-shadow:0 3px 10px rgba(10,46,42,.05)}
html.temo-parties-redesign .due-row:hover,html.temo-parties-redesign .inst-contract:hover{border-color:var(--tp-gold)}
html.temo-parties-redesign .c-name,html.temo-parties-redesign .d-who{font-family:var(--tp-head);font-weight:800;color:var(--tp-green)}
html.temo-parties-redesign[data-theme="dark"] .c-name,html.temo-parties-redesign[data-theme="dark"] .d-who{color:var(--tp-cream)}
html.temo-parties-redesign .c-meta,html.temo-parties-redesign .c-dev,html.temo-parties-redesign .d-dev,
html.temo-parties-redesign .d-when{color:var(--tp-muted);font-size:.85rem;font-weight:600}
html.temo-parties-redesign .d-amt{font-family:var(--tp-head);font-weight:800;color:var(--tp-green)}
html.temo-parties-redesign[data-theme="dark"] .d-amt{color:var(--tp-gold)}
html.temo-parties-redesign .c-late,html.temo-parties-redesign .bad{color:var(--tp-danger);font-weight:800}
html.temo-parties-redesign .inst-progress{height:9px;border-radius:99px;background:var(--tp-line);overflow:hidden}
html.temo-parties-redesign .inst-progress-fill{height:100%;background:linear-gradient(90deg,var(--tp-green-3),var(--tp-gold));border-radius:99px}
html.temo-parties-redesign .pay-btn,html.temo-parties-redesign .d-acts .collect{
  background:linear-gradient(120deg,var(--tp-green-2),var(--tp-green));color:var(--tp-cream);
  border:1px solid var(--tp-green);border-radius:12px;padding:9px 16px;cursor:pointer;
  font-family:var(--tp-head);font-weight:800;box-shadow:inset 0 -3px 0 rgba(215,161,60,.85)}
html.temo-parties-redesign .inst-kv{display:flex;justify-content:space-between;gap:12px;padding:7px 2px;border-bottom:1px dashed var(--tp-line)}
html.temo-parties-redesign .inst-summary{background:var(--tp-card-2);border:1px solid var(--tp-line);border-radius:15px;padding:13px 15px}
html.temo-parties-redesign .inst-quick button{background:var(--tp-gold-soft);color:#6d4c0d;border:1.5px solid var(--tp-gold);border-radius:999px;padding:7px 14px;cursor:pointer;font-family:var(--tp-head);font-weight:800}
html.temo-parties-redesign[data-theme="dark"] .inst-quick button{background:rgba(215,161,60,.14);color:var(--tp-gold)}
html.temo-parties-redesign .inst-link{color:#9a6a14;font-weight:800}
html.temo-parties-redesign[data-theme="dark"] .inst-link{color:var(--tp-gold)}
html.temo-parties-redesign .kbd-hint,html.temo-parties-redesign kbd{background:var(--tp-green);color:var(--tp-gold);border-radius:7px;padding:2px 8px;font-family:var(--tp-head);font-weight:800;font-size:.78rem}
html.temo-parties-redesign .inst-help-btn,html.temo-parties-redesign .inst-icon-btn,html.temo-parties-redesign .btn-clear{
  background:var(--tp-card-2);border:1.5px solid var(--tp-line);border-radius:11px;color:var(--tp-text);
  padding:8px 12px;cursor:pointer;font-family:var(--tp-head);font-weight:800}
html.temo-parties-redesign .inst-load-more{background:var(--tp-card);border:1.5px dashed var(--tp-gold);border-radius:13px;color:var(--tp-green);padding:11px 18px;cursor:pointer;font-family:var(--tp-head);font-weight:800}
html.temo-parties-redesign .sc-list .sc-row,html.temo-parties-redesign .sc-row{display:flex;justify-content:space-between;gap:12px;padding:8px 2px;border-bottom:1px dashed var(--tp-line)}
html.temo-parties-redesign .sc-note{color:var(--tp-muted);font-size:.85rem;font-weight:600}
html.temo-parties-redesign .inst-doc{background:#fff;color:#17302b;border:1px solid var(--tp-line);border-radius:14px}

/* ── حالات فارغة/تحميل/تنبيهات ── */
html.temo-parties-redesign .empty-state,html.temo-parties-redesign .wh-empty,html.temo-parties-redesign .inst-empty,
html.temo-parties-redesign .empty-devices{
  text-align:center;color:var(--tp-muted);background:var(--tp-card-2);
  border:1.5px dashed var(--tp-line);border-radius:17px;padding:36px 20px;font-weight:700}
html.temo-parties-redesign .empty-state-icon,html.temo-parties-redesign .wh-empty-ico{color:var(--tp-gold);font-size:2rem}
html.temo-parties-redesign .wh-empty-title{font-family:var(--tp-head);font-weight:800;color:var(--tp-green);font-size:1.05rem}
html.temo-parties-redesign[data-theme="dark"] .wh-empty-title{color:var(--tp-cream)}
html.temo-parties-redesign .wh-empty-hint,html.temo-parties-redesign .empty-state-text{color:var(--tp-muted);font-size:.88rem}
html.temo-parties-redesign .toast,html.temo-parties-redesign #toast-container > div > div{
  background:var(--tp-green) !important;color:var(--tp-cream) !important;border:1px solid rgba(215,161,60,.55) !important;
  border-radius:15px !important;box-shadow:0 16px 36px rgba(7,26,23,.35) !important;font-family:var(--tp-body);font-weight:700}
html.temo-parties-redesign .toast-success{border-color:var(--tp-ok-line) !important}
html.temo-parties-redesign .toast-error{background:#5c1f1a !important;border-color:var(--tp-danger-line) !important}
html.temo-parties-redesign .footer{color:var(--tp-muted);font-size:.85rem;text-align:center;padding:14px}
@media (max-width:1100px){
  html.temo-parties-redesign .wh-head,html.temo-parties-redesign .inst-head{margin:10px 12px}
  html.temo-parties-redesign .container,html.temo-parties-redesign .main-content,
  html.temo-parties-redesign .wh-wrap,html.temo-parties-redesign .inst-wrap{padding:12px}
}
@media (prefers-reduced-motion:reduce){
  html.temo-parties-redesign *,html.temo-parties-redesign *::before,html.temo-parties-redesign *::after{
    animation-duration:.01ms !important;animation-iteration-count:1 !important;
    transition-duration:.01ms !important;scroll-behavior:auto !important}
}
`;

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
      PAGE_IDS, MODAL_IDS, DYNAMIC_MODAL_IDS, SHELL_ROUTES, PAGE_FILES, CSS, SHELL_CSS,
    };
    return;
  }

  /* أيقونات SVG خاصة بنا (لا أيقونات النظام الأصلي) لشارة عنوان الشاشة. */
  const ICONS = {
    users: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><circle cx="9" cy="8" r="3.5"/><path d="M3 20c.8-3.2 3-5 6-5s5.2 1.8 6 5"/><path d="M16 5.2a3.5 3.5 0 0 1 0 5.9M18.5 15.4c1.6.7 2.6 2.2 3 4.6"/></svg>',
    calendar: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect x="3.5" y="5" width="17" height="16" rx="2.5"/><path d="M3.5 10h17M8 3v4M16 3v4"/><path d="m9 16 2 2 4-4.5"/></svg>',
    truck: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M2.5 6h12v11h-12zM14.5 10h4l3 3.5V17h-7"/><circle cx="6.5" cy="17.5" r="2"/><circle cx="17.5" cy="17.5" r="2"/></svg>',
    box: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="m12 3 8.5 4.5v9L12 21l-8.5-4.5v-9Z"/><path d="m3.5 7.5 8.5 4.5 8.5-4.5M12 12v9"/></svg>',
    layers: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="m12 3 9 5-9 5-9-5Z"/><path d="m3.5 13 8.5 4.7L20.5 13"/></svg>',
  };

  function injectStyle(css, cls) {
    const style = document.createElement('style');
    style.className = cls;
    style.textContent = css;
    document.head.appendChild(style);
  }

  /* صفحة الشاشة (iframe): تنسيق + شارة أيقونة خاصة قبل العنوان القائم.
     لا عقدة تُحذف أو تُستبدل، ولا نص/معالج/قيمة تتغيّر. */
  function applyPage() {
    if (document.documentElement.classList.contains('temo-parties-redesign')) return;
    injectStyle(CSS, 'tp-style');
    document.documentElement.classList.add('temo-parties-redesign');
    const file = (location.pathname.split('/').pop() || '').toLowerCase();
    const icon = {
      'clients.html': 'users', 'installments.html': 'calendar',
      'suppliers.html': 'truck', 'purchases.html': 'box',
      'purchases-general.html': 'layers', 'item-purchases.html': 'box',
    }[file];
    const title = document.querySelector('.wh-title, .inst-title');
    if (icon && title && !title.querySelector('.tp-title-icon')) {
      const span = document.createElement('span');
      span.className = 'tp-title-icon';
      span.setAttribute('aria-hidden', 'true');
      span.innerHTML = ICONS[icon];
      title.insertBefore(span, title.firstChild);
    }
  }

  /* الشِل: الشكل الجديد يعمل فقط ومسار من الدفعتين نشط، ويزول فور
     مغادرته. المراقبة على كلاسات التنقل وحدها — لا حدث نقر ولا منطق. */
  function applyShell() {
    if (document.documentElement.classList.contains('temo-parties-shell-ready')) return;
    document.documentElement.classList.add('temo-parties-shell-ready');
    injectStyle(SHELL_CSS, 'tp-shell-style');
    const sync = () => {
      const active = document.querySelector('#app-dock .nav-item.active');
      const route = active && active.getAttribute('data-route');
      const on = SHELL_ROUTES.includes(route);
      document.documentElement.classList.toggle('temo-parties-shell', on);
      if (on) document.documentElement.setAttribute('data-tp-route', route);
      else document.documentElement.removeAttribute('data-tp-route');
    };
    sync();
    if (typeof MutationObserver !== 'undefined') {
      const dock = document.getElementById('app-dock');
      if (dock) {
        new MutationObserver(sync).observe(dock, {
          attributes: true, attributeFilter: ['class'], subtree: true,
        });
      }
    }
  }

  function apply() {
    const file = (location.pathname.split('/').pop() || '').toLowerCase();
    if (PAGE_FILES.includes(file)) applyPage();
    else if (document.getElementById('app-dock')) applyShell();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', apply);
  } else {
    apply();
  }
})();
