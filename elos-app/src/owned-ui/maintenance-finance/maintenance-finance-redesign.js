'use strict';
/* إعادة تصميم الصيانة والخزنة/الحسابات (دفعتا 6-7) — طبقة عرض مملوكة
   تُحقن من main.js وقت تقديم صفحاتها الست و/app.html فقط؛ ملفات البائع
   على القرص لا تُلمس.
   · في الصفحات: تُلبس نفس عقد DOM هوية تيمو (هيدر أخضر، كريم، نحاسي)
     بلا مساس بمعرّف أو معالج أو حقل أو قيمة أو ترتيب عملية أو صلاحية.
   · في app.html (الشِل): لا تعمل إلا حين يكون مسار إحدى الصفحات الست
     نشطًا؛ عندها يتحول شريط التنقل القائم نفسه إلى شريط جانبي أيمن،
     ويعود كما كان فور المغادرة. لا رابط جديد، والمخفي بالصلاحية يبقى
     مخفيًا بنفس inline style.
   لا شبكة ولا جسور ولا تخزين ولا حذف/استبدال عقد ولا إعادة تسمية.
   الأصوات القائمة (SoundFX/playSound) لا تُمس ولا يُضاف صوت. */
(function () {
  const ROUTES = ["repairs", "repair-parts", "repair-parts-sales", "safe", "expenses", "general-accounts"];
  /* جرد معرّفات الصفحات الست كاملًا بترتيبها — عقد التكافؤ. */
  const PAGE_IDS = {
    'repairs': [
    'headerTime', 'userAvatar', 'userName', 'userRole',
    'repairsKpiStrip', 'kpiToggleBtn', 'openTicketsCount', 'readyCount',
    'todayCollections', 'todayRevenue', 'financialKPIsRow', 'todayPartsCost',
    'todayNetProfit', 'adjustmentsFilter', 'btnReceiveClientRepair', 'btnShiftExpense',
    'btnShiftSupplierPay', 'btnPayTechCommission', 'btnShiftDetails', 'btnRepairDayReport',
    'btnClosingDay', 'btnNewTicket', 'repairsQuickSearch', 'repairsQuickSearchClear',
    'statusFilter', 'technicianFilter', 'repairsSearchCounter', 'btnTableView',
    'btnKanbanView', 'repairsShortcutsBtn', 'kanbanView', 'kanbanBoard',
    'kanbanTitle-received', 'kanbanCountReceived', 'kanbanReceived', 'kanbanTitle-diagnosing',
    'kanbanCountDiagnosing', 'kanbanDiagnosing', 'kanbanTitle-waiting_approval', 'kanbanCountWaiting',
    'kanbanWaiting', 'kanbanTitle-in_repair', 'kanbanCountInRepair', 'kanbanInRepair',
    'kanbanTitle-ready', 'kanbanCountReady', 'kanbanReady', 'kanbanTitle-cancel_ready',
    'kanbanCountCancelReady', 'kanbanCancelReady', 'kanbanTitle-delivered', 'kanbanCountDelivered',
    'kanbanDelivered', 'kanbanBoardLoading', 'kanbanBoardEmpty', 'kanbanClosedStrip',
    'kanbanClosedToggle', 'kanbanClosedLabel', 'kanbanClosedBody', 'kanbanCancelDropzone',
    'tableView', 'ticketsTable', 'ticketsBody', 'emptyState',
    'repairsPagination', 'repairsPageFooter', 'repairsFooterCount', 'repairReceiveClientModal',
    'repairReceiveClientSearch', 'repairReceiveClientSuggestions', 'repairReceiveClientId', 'repairReceiveClientHint',
    'repairClientBalanceBox', 'repairClientBalanceValue', 'repairClientTicketsSection', 'repairClientTicketsList',
    'repairReceiveAmountSection', 'repairReceiveTicketRemaining', 'repairReceiveAmount', 'repairReceiveAfterHint',
    'repairReceivePaymentSection', 'repairReceiveMethod', 'repairReceiveWalletGroup', 'repairReceiveWalletSelect',
    'repairReceiveNotes', 'btnConfirmRepairReceive', 'intakeModal', 'intakeModalClose',
    'intakeForm', 'intakeBatchBar', 'intakeBatchList', 'btnEditQuickTemplates',
    'quickTemplatesGrid', 'customerName', 'selectedClientId', 'clientSuggestionsDropdown',
    'saveNewClientRow', 'saveAsNewClient', 'customerPhone', 'customerPhoneSuggestions',
    'intakeLedgerTimingRow', 'intakeLedgerNow', 'intakeBrandSelect', 'intakeBrandCustom',
    'repairBrandSuggestions', 'deviceCategory', 'deviceName', 'repairModelSuggestions',
    'imeiOrSerial', 'intakeWarrantyBanner', 'intakeWarrantyParentId', 'issueDescription',
    'intakeTechnicianSelect', 'intakeReceiverName', 'receiverSuggestions', 'intakeDepositAmount',
    'intakeExpectedCost', 'intakeWarrantyDays', 'intakeWarrantyDaysHint', 'intakeEstimatedCost',
    'intakeDepositPaymentRow', 'intakeDepositWallet', 'intakeDepositWalletSelectGroup', 'intakeDepositWalletSelect',
    'toggleExtraDetails', 'extraDetailsIcon', 'extraDetailsText', 'extraDetailsContent',
    'btnPasscodePin', 'btnPasscodePattern', 'passcodeInputPin', 'devicePasscode',
    'togglePasscode', 'passcodeInputPattern', 'patternCanvas', 'patternSequenceDisplay',
    'devicePasscodePattern', 'accessoryInput', 'repairAccessorySuggestions', 'btnAddAccessory',
    'accessoriesList', 'accessoriesReceived', 'intakeNotes', 'intakePhotosDrop',
    'intakePhotosInput', 'intakePhotosList', 'btnCancelIntake', 'btnIntakeAddDevice',
    'btnSubmitIntake', 'detailsModal', 'detailsTicketNo', 'adjustmentBadge',
    'btnOpenOriginalTicket', 'detailsModalClose', 'detailsContent', 'ticketHead',
    'summaryCustomerName', 'summaryCustomerPhone', 'summaryStatus', 'summaryDevice',
    'summaryTechnician', 'summaryReceiverSep', 'summaryReceiverWrap', 'summaryReceiver',
    'theadMoney', 'headExpectedBox', 'headExpected', 'headTotal',
    'headPaid', 'theadRemainingBox', 'headRemaining', 'btnTicketNextAction',
    'btnTicketNextIcon', 'btnTicketNextLabel', 'ticketStepper', 'detailsTabs',
    'tabDotFinancial', 'tabDotParts', 'tabBtnRefund', 'lockedBanner',
    'lockedCloseDate', 'lockedCloseId', 'lockedCloseByContainer', 'lockedCloseBy',
    'lockedStatusReason', 'adjustmentHint', 'btnCreateAdjustment', 'tabInfo',
    'linkedAdjustmentsSection', 'linkedAdjustmentsList', 'groupDevicesSection', 'groupDevicesNo',
    'groupDevicesList', 'btnEditCustomerInfo', 'detailCustomerName', 'clientLinkedBadge',
    'editCustomerName', 'detailCustomerPhone', 'editCustomerPhone', 'clientLinkRow',
    'btnLinkClient', 'customerEditActions', 'btnSaveCustomerInfo', 'btnCancelCustomerInfo',
    'btnEditDeviceInfo', 'detailDeviceCategory', 'editDeviceCategory', 'detailDeviceBrandModel',
    'editDeviceBrand', 'editDeviceModel', 'detailImei', 'editImei',
    'detailDevicePasscode', 'editDevicePasscode', 'detailStatus', 'detailTechnicianDisplay',
    'detailTechnicianSelect', 'btnEditTechnician', 'btnSaveTechnician', 'btnCancelTechnician',
    'detailReceivedBy', 'detailWarrantyItem', 'detailWarranty', 'deviceEditActions',
    'btnSaveDeviceInfo', 'btnCancelDeviceInfo', 'ticketAttachmentsCount', 'btnAddTicketPhoto',
    'ticketAttachmentsGrid', 'ticketPhotoInput', 'ticketBarcodeContainer', 'ticketBarcodeSVG',
    'ticketBarcodeNumber', 'printRepairBarcodeBtn', 'btnEditIssue', 'detailIssue',
    'editIssueDescription', 'issueEditActions', 'btnSaveIssue', 'btnCancelIssue',
    'btnEditNotes', 'detailNotes', 'editRepairNotes', 'notesEditActions',
    'btnSaveNotes', 'btnCancelNotes', 'detailExpectedCostSection', 'detailExpectedCost',
    'detailExpectedCostDiff', 'detailAccessoriesSection', 'detailAccessoriesList', 'tabStatus',
    'changeStatusSection', 'repairResultGroup', 'repairResultSelect', 'repairResultReasonWrap',
    'repairResultReasonLabel', 'repairResultReasonInput', 'repairResultHint', 'repairHoldPanel',
    'quickStatusSection', 'quickStatusButtons', 'quickHoldBtn', 'changeStatusSelect',
    'changeStatusNote', 'btnChangeStatus', 'statusChangeMessage', 'tabRefund',
    'refundSection', 'refundInfoBox', 'refundPartsSection', 'refundPartsList',
    'refundReason', 'refundAmountInput', 'refundAmountHint', 'refundWalletTypeSelect',
    'refundWalletIdGroup', 'refundWalletIdSelect', 'btnConfirmRefund', 'tabFinancial',
    'adjustmentPricePanel', 'adjOriginalTotal', 'adjNewFinalTotal', 'adjDeltaDisplay',
    'repairPartsTotal', 'repairServiceFeeLabel', 'repairServiceFee', 'repairDiscountType',
    'repairDiscountValueWrapper', 'repairDiscountValue', 'repairDiscountUnit', 'repairDiscountAmountDisplay',
    'repairExpectedCostRow', 'repairExpectedCostValue', 'repairExpectedCostDiff', 'repairTotalLabel',
    'repairTotalCostDisplay', 'repairTotalCost', 'repairPaidTotal', 'repairRemaining',
    'aggregatedTotalsSection', 'aggOriginalTotal', 'aggAdjustmentsDelta', 'aggFinalTotal',
    'aggFinalPaid', 'aggFinalRemaining', 'repairPayAmount', 'repairPayAfterHint',
    'repairLoyaltyBlock', 'repairLoyaltyBalance', 'repairLoyaltyPoints', 'btnRepairLoyaltyRedeem',
    'repairLoyaltyHint', 'repairPayMethod', 'repairDeferredHint', 'repairDeferredHintText',
    'repairWalletSelectGroup', 'repairWalletSelect', 'repairPayNote', 'btnRepairPay',
    'repairPayError', 'repairPaymentsList', 'tabParts', 'repairPartSearch',
    'repairPartSelect', 'repairPartDropdown', 'btnAddNewPart', 'repairPartQty',
    'btnReservePart', 'btnBuyPartFromSupplier', 'repairPartError', 'repairPartsTable',
    'repairPartsList', 'repairPartsEmpty', 'tabHistory', 'detailHistoryList',
    'btnPrintIntake', 'btnPrintLabel', 'btnPrintTicketBarcode', 'btnPrintInvoiceOps',
    'btnInvoicePdf', 'btnCopyTicketNo', 'btnCopyPhone', 'btnSendWhatsApp',
    'footerDeleteDivider', 'btnDeleteTicket', 'btnGenerateInvoice', 'btnCloseDetails',
    'dayClosingModal', 'closingPeriodInfo', 'closingPeriodLabel', 'closeDayClosingModal',
    'closingLoading', 'closingPreview', 'closingNewTickets', 'closingDelivered',
    'closingCancelled', 'closingOpen', 'closingRevenue', 'closingCollections',
    'closingDeferredRow', 'closingDeferredCountLabel', 'closingDeferredValue', 'closingAdjustmentsBreakdown',
    'closingOriginalRevenue', 'closingAdjustmentsRevenue', 'closingFinalRevenue', 'closingKindBreakdown',
    'closingKindItems', 'closingCash', 'closingMobile', 'closingBank',
    'closingPayoutsSection', 'closingPayoutsList', 'closingPayoutsTotal', 'closingNetCashRow',
    'closingNetCash', 'closingAdminKpis', 'closingPartsCost', 'closingDamagedLossItem',
    'closingDamagedLoss', 'closingNetProfit', 'closingNotes', 'closingAlreadyClosed',
    'closingClosedBy', 'closingClosedAt', 'closingError', 'btnCancelClosing',
    'btnReopenDay', 'btnPrintClosingReport', 'btnConfirmClosing', 'btnLoadClosingPreview',
    'reopenDayModal', 'reopenDayDateLabel', 'reopenDayClosedBy', 'reopenDayReason',
    'reopenReasonCount', 'reopenDayErr', 'btnConfirmReopenDay', 'shiftDetailsModal',
    'sdPeriodLabel', 'closeShiftDetailsModal', 'sdLoading', 'sdError',
    'sdErrorMsg', 'sdMain', 'sdSummary', 'sdTabs',
    'sdTabBody', 'btnCloseShiftDetails', 'btnRefreshShiftDetails', 'btnPrintShiftDetails',
    'repairDayReportModal', 'rrPrevDay', 'rrDayInput', 'rrNextDay',
    'rrToday', 'closeRepairDayReport', 'rrLoading', 'rrError',
    'rrErrorMsg', 'rrMain', 'rrSummary', 'rrTabs',
    'rrTabBody', 'btnCloseRepairDayReport', 'btnRefreshRepairDayReport', 'btnPrintRepairDayReport',
    'customConfirmOverlay', 'confirmIcon', 'confirmTitle', 'confirmMessage',
    'confirmCancelBtn', 'confirmOkBtn', 'adjustmentReasonModal', 'adjustmentReasonModalClose',
    'adjustmentReason', 'adjustmentReasonError', 'btnConfirmAdjustment', 'btnCancelAdjustment',
    'shortcutsModal', 'shortcutsModalClose',
    ],
    'repair-parts': [
    'whPageName', 'whStorageTag', 'whPageSub', 'btnRpBulkAdd',
    'btnAddPart', 'partsToolsMenu', 'kpiCost', 'kpiSale',
    'kpiCount', 'kpiTotalQty', 'kpiLowSep', 'kpiLowChip',
    'kpiLow', 'searchInput', 'fCategory', 'fBrand',
    'fColor', 'fStock', 'btnResetFilters', 'resCount',
    'selectionActions', 'selectionCount', 'btnBulkTransfer', 'btnAveragePrices',
    'btnPrintBarcodesSelection', 'btnExportExcelSelection', 'btnDeleteSelected', 'btnClearSelection',
    'partsTable', 'selectAll', 'partsTableBody', 'emptyState',
    'rpBulkModal', 'rpbCategory', 'rpbSupplierId', 'rpbBrand',
    'rpbColor', 'rpbMinQty', 'rpbSupplierNewFields', 'rpbSupplierNewName',
    'rpbSupplierNewPhone', 'rpbChip', 'rpbMsg', 'rpbList',
    'rpbEmpty', 'rpbCount', 'rpbTotal', 'rpbSaveCount',
    'partModal', 'partModalTitle', 'partModalClose', 'partForm',
    'partId', 'partName', 'partCategory', 'partSku',
    'partBrand', 'partBrandSuggestions', 'partColor', 'partColorSuggestions',
    'partBarcodeManualField', 'partBarcode', 'partUnitCost', 'partSellPrice',
    'initialQtyGroup', 'partInitialQty', 'partWholesalePrice', 'partMinQty',
    'partSupplierId', 'partSupplierNewFields', 'partSupplierNewName', 'partSupplierNewPhone',
    'partLocation', 'partLocationList', 'partNotes', 'btnCancelPart',
    'btnSavePart', 'adjustModal', 'adjustModalClose', 'adjustForm',
    'adjustPartId', 'adjustPartName', 'adjustCurrentQty', 'adjustDeltaQty',
    'adjustNewQty', 'adjustNote', 'btnCancelAdjust', 'btnSaveAdjust',
    'repairPartsImportModal', 'repairPartsDropZone', 'repairPartsFileInput', 'repairPartsSelectedFileInfo',
    'repairPartsSelectedFileName', 'repairPartsImportProgress', 'repairPartsProgressLabel', 'repairPartsProgressPercent',
    'repairPartsProgressBar', 'repairPartsProgressDetails', 'executeRepairPartsImportBtn', 'partDetailsModal',
    'partDetailsModalClose', 'partDetailsBody', 'btnEditFromDetails', 'btnPrintFromDetails',
    'bulkTransferModal', 'transferItemsCount', 'targetWarehouse', 'transferItemsList',
    'transferNotes', 'btnExecuteTransfer', 'averagePricesModal', 'avgPartsCount',
    'avgPartsList', 'avgPartMinPurchase', 'avgPartMaxPurchase', 'avgPartAvgPurchase',
    'avgPartMinSale', 'avgPartMaxSale', 'avgPartAvgSale', 'avgPartApplyPurchase',
    'avgPartApplySale', 'avgPartExpectedProfit', 'btnApplyPartAveragePrices', 'deleteConfirmModal',
    'deletePartName', 'deleteQtyWarning', 'btnConfirmDelete',
    ],
    'repair-parts-sales': [
    'pageSub', 'btnRefresh', 'kpiCountChip', 'kCount',
    'kpiTotalChip', 'kTotal', 'kpiProfitChip', 'kProfit',
    'kpiQtyChip', 'kQty', 'q', 'fPeriod',
    'from', 'to', 'fSource', 'fCategory',
    'btnResetFilters', 'resCount', 'salesTable', 'tbody',
    'empty', 'pager', 'pagerInfo', 'pagerPrev',
    'pagerPage', 'pagerNext', 'pagerSize', 'bestSellersFold',
    'bestSellers', 'saleModal', 'modalTitle', 'modalSubtitle',
    'modalStatusBadge', 'btnCloseX', 'saleDetails', 'btnPrintSaleInvoice',
    'btnClose', 'kpiBreakdownModal', 'kpiBreakdownTitle', 'kpiBreakdownBody',
    'contextMenu',
    ],
    'safe': [
    'headerBalance', 'headerTodayCount', 'headerShiftsCount', 'cashInShopTotal',
    'totalBalance', 'drawerBalance', 'drawerHint', 'predictedBalance',
    'tabWalletsCount', 'tabClosingsCount', 'depositTrend', 'todayDeposits',
    'todayWithdrawals', 'expenseTrend', 'todayExpenses', 'todayShiftTotal',
    'predictedBalance', 'recentTransactionsList', 'flowChart', 'expensesChart',
    'walletsTabs', 'walletsGrid', 'totalBalance', 'totalCash',
    'totalMobile', 'totalBank', 'transfersPositionCard', 'transfersWalletsGrid',
    'twPosTotalBalance', 'twPosCommToday', 'twPosAmountToday', 'twPosCountToday',
    'twSweepBtn', 'posClosingsCount', 'repairClosingsCount', 'safeMonthClosingsCount',
    'posClosingsTab', 'shiftClosingsList', 'safeMonthClosingsTab', 'safeMonthLockLine',
    'safeMonthCloseBox', 'safeMonthPick', 'safeMonthPreview', 'safeMonthClosingsList',
    'repairsClosingsTab', 'repairClosingsList', 'depositModal', 'depositWallet',
    'depositWalletSelectGroup', 'depositWalletSelect', 'depositType', 'depositTypeHint',
    'clientSelectGroup', 'depositClient', 'clientBalanceHint', 'depositAmount',
    'depositDescription', 'withdrawModal', 'withdrawModalTitle', 'withdrawWallet',
    'withdrawWalletSelectGroup', 'withdrawWalletSelect', 'withdrawType', 'withdrawTypeHint',
    'supplierSelectGroup', 'withdrawSupplier', 'supplierBalanceHint', 'loanSelectGroup',
    'withdrawLoan', 'loanBalanceHint', 'withdrawAmount', 'withdrawDescription',
    'expenseModal', 'expenseTemplateSelect', 'expenseAmount', 'expenseCategory',
    'expenseWalletGroup', 'expenseWallet', 'expenseDescription', 'transfersSweepModal',
    'twSweepWallet', 'twSweepAmount', 'twSweepConfirm', 'transferModal',
    'transferFrom', 'transferFromWalletSelectGroup', 'transferFromWalletId', 'fromWalletBalance',
    'transferTo', 'transferToWalletSelectGroup', 'transferToWalletId', 'toWalletBalance',
    'transferAmount', 'transferDescription', 'transferSummary', 'transferFromName',
    'transferToName', 'walletHistoryModal', 'walletHistoryIcon', 'walletHistoryName',
    'walletHistoryList', 'transactionsModal', 'searchFilter', 'typeFilter',
    'dateFromFilter', 'dateToFilter', 'txnBulkBar', 'txnBulkCount',
    'txnBulkDeleteBtn', 'txnSelectAll', 'transactionsTableBody', 'txnModalTotal',
    'txnLoadMoreBtn', 'deleteConfirmModal', 'deleteConfirmDetails', 'shiftClosingsModal',
    'shiftClosingsTableBody', 'shiftDetailsModal', 'shiftDetailsInvoicesWrap', 'shiftDetailsInvoices',
    'shiftDetailsGrid', 'repairClosingsModal', 'repairClosingsTableBody', 'repairClosingDetailsModal',
    'rcDetailHeader', 'rcStatsRow', 'rcFinancialBox', 'rcPaymentsList',
    'rcDeliveredSection', 'rcDeliveredList', 'dailyReportModal', 'dailyReportDate',
    'dailyDepositsTotal', 'dailyExpensesTotal', 'dailyWithdrawalsTotal', 'dailyPurchasesTotal',
    'dailyNetTotal', 'dailyTxCount', 'dailyOutflowBreakdown', 'dailyTransactionsList',
    'dailyCurrentBalance', 'monthlyReportModal', 'monthlyReportDate', 'monthlyDepositsTotal',
    'monthlyExpensesTotal', 'monthlyWithdrawalsTotal', 'monthlyPurchasesTotal', 'monthlyNetTotal',
    'monthlyTxCount', 'monthlyTopCategories', 'monthlyCurrentBalance', 'periodComparisonModal',
    'periodComparisonBody', 'shiftReportModal', 'shiftReportCount', 'shiftReportSales',
    'shiftReportDeposits', 'shiftReportWithdraws', 'shiftDiffSummary', 'shiftReportList',
    'shiftReportNet', 'toast', 'editTransactionModal', 'editTxnId',
    'editTxnMeta', 'editTxnAmount', 'editTxnCategory', 'editTxnDescription',
    'reconciliationModal', 'reconciliationBody', 'walletFormModal', 'walletFormTitle',
    'walletForm', 'walletFormId', 'walletFormName', 'walletFormType',
    'walletFormCashHint', 'walletFormProvider', 'walletFormAccount', 'walletFormDefault',
    'walletFormNotes', 'bankAccountFormModal', 'bankFormTitle', 'bankAccountForm',
    'bankFormId', 'bankFormName', 'bankFormAccountNumber', 'bankFormAccountName',
    'bankFormBranch', 'bankFormIban', 'bankFormDefault', 'manageWalletsModal',
    'walletsListInSafe', 'bankAccountsListInSafe', 'moneyTransfersModal', 'safeTransfersDateFrom',
    'safeTransfersDateTo', 'safeTransfersTypeFilter', 'safeTransfersDirFilter', 'safeTransfersCount',
    'safeTransfersTotalAmount', 'safeTransfersTotalCommission', 'safeTransfersTypeBreakdown', 'safeTransfersTableCount',
    'safeTransfersTableBody',
    ],
    'expenses': [
    'expensesSubtitle', 'dueBanner', 'dueBannerText', 'expensesKpi',
    'sumTotal', 'sumOperating', 'sumSalary', 'sumOwner',
    'sumCount', 'fromDate', 'toDate', 'filterCategory',
    'filterKind', 'searchInput', 'expensesRows', 'emptyState',
    'categoryChart', 'expenseModal', 'expenseModalTitle', 'expenseId',
    'expenseAmount', 'expenseCategory', 'employeeGroup', 'expenseEmployee',
    'expenseSalaryPeriod', 'expenseSalaryMonth', 'expenseSalaryYear', 'expenseSalaryWeekGroup',
    'expenseSalaryWeek', 'expenseSalaryHint', 'walletGroup', 'expenseWallet',
    'expenseDescription', 'categoriesModal', 'newCategoryName', 'newCategoryKind',
    'categoriesList', 'recurringModal', 'recName', 'recAmount',
    'recCategory', 'recDay', 'recurringList',
    ],
    'general-accounts': [
    'gaSubtitle', 'summaryGrid', 'totalClientsBalance', 'clientsCreditHint',
    'clientsCount', 'totalSuppliersBalance', 'suppliersCount', 'totalSafeBalance',
    'safeCashHint', 'safeWalletsCount', 'totalPartnersBalance', 'partnersCount',
    'positionSection', 'positionAt', 'posAssetsTotal', 'posAssets',
    'posLiabsTotal', 'posLiabs', 'posNet', 'posFormula',
    'posNetValue', 'posChips', 'posReval', 'pnlBox',
    'pnlPeriods', 'pnlLines', 'pnlResult', 'breakdownSection',
    'clientsBreakdownGrid', 'breakdownRecon', 'clientsBreakdownChart', 'agingSection',
    'agingGrid', 'agingChart', 'clientsTableContainer', 'suppliersTableContainer',
    'walletsGrid', 'walletsDistChart', 'partnersTableContainer',
    ],
  };
  const MODAL_IDS = {
    'repairs': ["repairReceiveClientModal", "intakeModal", "detailsModal", "dayClosingModal", "closeDayClosingModal", "reopenDayModal", "shiftDetailsModal", "closeShiftDetailsModal", "repairDayReportModal", "adjustmentReasonModal", "shortcutsModal"],
    'repair-parts': ["rpBulkModal", "partModal", "adjustModal", "repairPartsImportModal", "partDetailsModal", "bulkTransferModal", "averagePricesModal", "deleteConfirmModal"],
    'repair-parts-sales': ["saleModal", "modalStatusBadge", "kpiBreakdownModal"],
    'safe': ["depositModal", "withdrawModal", "expenseModal", "transfersSweepModal", "transferModal", "walletHistoryModal", "transactionsModal", "txnModalTotal", "deleteConfirmModal", "shiftClosingsModal", "shiftDetailsModal", "repairClosingsModal", "repairClosingDetailsModal", "dailyReportModal", "monthlyReportModal", "periodComparisonModal", "shiftReportModal", "editTransactionModal", "reconciliationModal", "walletFormModal", "bankAccountFormModal", "manageWalletsModal", "moneyTransfersModal"],
    'expenses': ["expenseModal", "categoriesModal", "recurringModal"],
    'general-accounts': [],
  };

  const FONT_FACES = [400, 500, 700, 800, 900].map((w) =>
    '@font-face{font-family:\'Tajawal\';font-style:normal;font-weight:' + w
    + ';font-display:swap;src:url(\'app://elos/assets/fonts/tajawal-arabic-'
    + w + '.woff2\') format(\'woff2\');}'
    + '@font-face{font-family:\'Tajawal\';font-style:normal;font-weight:' + w
    + ';font-display:swap;src:url(\'app://elos/assets/fonts/tajawal-latin-'
    + w + '.woff2\') format(\'woff2\');unicode-range:U+0000-00FF,U+2000-206F;}'
  ).join('\n');

  const TOKENS = `
html.temo-mf-redesign, html.temo-mf-shell{
  --tmf-green:#0a2e2a; --tmf-green-2:#0e3d37; --tmf-green-3:#14524a;
  --tmf-cream:#f6f2ea; --tmf-gold:#d7a13c; --tmf-gold-soft:#f3e3bd;
  --tmf-bg:#f6f2ea; --tmf-card:#ffffff; --tmf-card-2:#fbf8f1;
  --tmf-text:#17302b; --tmf-muted:#687a72; --tmf-line:#e4ddd0;
  --tmf-field:#fdfbf7; --tmf-danger:#9b2c24; --tmf-danger-bg:#fdf0ee;
  --tmf-danger-line:#ecc3bd; --tmf-ok:#176b4d; --tmf-ok-bg:#eaf5ef;
  --tmf-ok-line:#bfe0cf; --tmf-shadow:0 14px 34px rgba(10,46,42,.13),0 2px 8px rgba(10,46,42,.07);
  --tmf-body:'Tajawal','Segoe UI',system-ui,sans-serif;
  --tmf-head:'Noto Kufi Arabic','Tajawal','Segoe UI',system-ui,sans-serif;
}
html.temo-mf-redesign[data-theme="dark"], html.temo-mf-shell[data-theme="dark"]{
  --tmf-bg:#071512; --tmf-card:#10241f; --tmf-card-2:#0c1d19;
  --tmf-text:#f1ead9; --tmf-muted:#a7b8ae; --tmf-line:#29463e;
  --tmf-field:#0a1a16; --tmf-danger:#f0b3ab; --tmf-danger-bg:#3a1d1a;
  --tmf-danger-line:#6b3730; --tmf-ok:#9fd8bb; --tmf-ok-bg:#143327;
  --tmf-ok-line:#2c5c46; --tmf-shadow:0 14px 34px rgba(0,0,0,.45),0 2px 8px rgba(0,0,0,.3);
}
`;

  const SHELL_CSS = FONT_FACES + TOKENS + `
html.temo-mf-shell body{font-family:var(--tmf-body);background:var(--tmf-bg);color:var(--tmf-text)}
html.temo-mf-shell body::before{display:none}
html.temo-mf-shell .custom-titlebar{
  background:var(--tmf-green);color:var(--tmf-cream);
  border-bottom:2px solid var(--tmf-gold);font-family:var(--tmf-head);
}
html.temo-mf-shell .titlebar-company,html.temo-mf-shell .titlebar-page-title{color:var(--tmf-cream)}
html.temo-mf-shell .titlebar-btn{color:var(--tmf-cream);border-radius:8px}
html.temo-mf-shell .titlebar-btn:hover{background:rgba(246,242,234,.14)}
html.temo-mf-shell .titlebar-btn.close:hover{background:#b3402f;color:#fff}
html.temo-mf-shell .main-content{margin-right:218px;background:var(--tmf-bg)}
html.temo-mf-shell body.fullscreen-mode .main-content{margin-right:0}
html.temo-mf-shell body.fullscreen-mode .bottom-dock{display:none !important}

/* الشريط الجانبي الأيمن: نفس عقد #app-dock، موضع وشكل جديدان فقط */
html.temo-mf-shell .bottom-dock{
  position:fixed;top:44px;right:0;bottom:0;width:218px;z-index:400;
  display:flex;flex-direction:column;align-items:stretch;justify-content:flex-start;
  gap:0;padding:14px 12px 12px;overflow-y:auto;overflow-x:hidden;
  background:linear-gradient(180deg,var(--tmf-green) 0%,#082420 100%);
  border-top:0;border-left:1px solid rgba(215,161,60,.35);
  box-shadow:-8px 0 26px rgba(10,46,42,.22);color:var(--tmf-cream);
  scrollbar-width:thin;scrollbar-color:rgba(215,161,60,.55) transparent;
}
html.temo-mf-shell .bottom-dock::before{
  order:-2;content:"ت  تيمو";display:flex;align-items:center;justify-content:center;
  margin:2px 4px 4px;padding:12px 8px;border-radius:16px;
  border:1px solid rgba(215,161,60,.55);background:rgba(246,242,234,.06);
  color:var(--tmf-cream);font-family:var(--tmf-head);font-size:1.25rem;font-weight:800;
  letter-spacing:.02em;box-shadow:inset 0 0 0 3px rgba(215,161,60,.10);
}
html.temo-mf-shell .bottom-dock::after{
  order:-1;content:"تيمو";display:block;text-align:center;margin:0 0 12px;
  color:var(--tmf-gold);font-family:var(--tmf-head);font-size:.78rem;font-weight:700;
  letter-spacing:.14em;
}
html.temo-mf-shell .dock-nav{
  flex:1 1 auto;display:flex;flex-direction:column;align-items:stretch;
  justify-content:flex-start;gap:3px;min-width:0;overflow:visible;
}
html.temo-mf-shell .dock-sep{width:auto;height:1px;margin:8px 6px;background:rgba(246,242,234,.16)}
html.temo-mf-shell .bottom-dock .nav-item,
html.temo-mf-shell .bottom-dock .nav-dropdown-toggle{
  flex-direction:row;align-items:center;justify-content:flex-start;gap:11px;
  width:100%;min-width:0;padding:10px 12px;border-radius:13px;
  color:rgba(246,242,234,.82) !important;border:1px solid transparent;
  background:transparent !important;
  font-family:var(--tmf-head);font-size:.92rem;font-weight:700;text-align:right;
  transition:background .14s,color .14s,border-color .14s;
}
html.temo-mf-shell .bottom-dock .nav-item:hover,
html.temo-mf-shell .bottom-dock .nav-dropdown-toggle:hover{
  background:rgba(246,242,234,.09) !important;color:var(--tmf-cream) !important;
  border-color:rgba(215,161,60,.35) !important;
}
html.temo-mf-shell .bottom-dock .nav-item.active{
  background:var(--tmf-cream) !important;color:var(--tmf-green) !important;
  border-color:var(--tmf-gold) !important;
  box-shadow:inset -4px 0 0 var(--tmf-gold),0 8px 18px rgba(0,0,0,.22);
}
html.temo-mf-shell .bottom-dock .nav-dropdown.open > .nav-dropdown-toggle,
html.temo-mf-shell .bottom-dock .nav-dropdown:has(.nav-item.active) > .nav-dropdown-toggle{
  background:rgba(215,161,60,.16);color:var(--tmf-gold);border-color:rgba(215,161,60,.45);
}
html.temo-mf-shell .bottom-dock .nav-icon{width:22px;height:22px;flex:none;font-size:20px}
html.temo-mf-shell .bottom-dock .nav-icon svg{width:22px;height:22px}
html.temo-mf-shell .bottom-dock .nav-text{flex:1;font-size:.92rem;line-height:1.35;white-space:normal}
html.temo-mf-shell .bottom-dock .nav-caret{
  position:static;width:14px;height:14px;flex:none;opacity:.65;
  transform:rotate(90deg);transition:transform .16s,opacity .16s;
}
html.temo-mf-shell .bottom-dock .nav-dropdown.open .nav-caret{opacity:1;color:var(--tmf-gold);transform:rotate(-90deg)}
html.temo-mf-shell .bottom-dock .nav-dropdown{position:relative;margin:0}
/* قوائم الأقسام: تنسدل داخل الشريط تحت عنوانها (تبويبات فرعية) */
html.temo-mf-shell .bottom-dock .nav-dropdown-menu{
  position:static;transform:none;min-width:0;width:100%;margin:3px 0 6px;
  padding:6px;background:rgba(246,242,234,.06);
  border:1px solid rgba(215,161,60,.28);border-radius:14px;box-shadow:none;
  flex-direction:column;gap:2px;
}
html.temo-mf-shell .bottom-dock .nav-dropdown-menu::after{display:none}
html.temo-mf-shell .bottom-dock .nav-dropdown-menu .nav-item{
  padding:8px 10px;font-size:.86rem;border-radius:10px;
}
html.temo-mf-shell .bottom-dock .nav-dropdown-menu .nav-icon{width:18px;height:18px}
html.temo-mf-shell .bottom-dock .nav-dropdown-menu .nav-icon svg{width:18px;height:18px}
html.temo-mf-shell .bottom-dock .nav-dropdown-menu .nav-text{font-size:.86rem}
html.temo-mf-shell .bottom-dock .nav-subflyout-menu{
  position:static;display:flex;min-width:0;margin:2px 0 4px;padding:4px 14px 4px 4px;
  background:transparent;border:0;box-shadow:none;flex-direction:column;gap:2px;
}
html.temo-mf-shell .bottom-dock .nav-sub-caret{display:none}
/* المستخدم + الخروج أسفل الشريط */
html.temo-mf-shell .dock-user{
  position:static;transform:none;flex:none;display:flex;flex-direction:column;
  align-items:stretch;gap:8px;margin-top:14px;padding-top:12px;
  border-top:1px solid rgba(246,242,234,.16);
}
html.temo-mf-shell .dock-user-card{
  padding:9px 11px;background:rgba(246,242,234,.07);
  border:1px solid rgba(215,161,60,.35);border-radius:14px;
}
html.temo-mf-shell .dock-user .user-avatar{
  width:38px;height:38px;border-radius:12px;background:var(--tmf-gold);color:var(--tmf-green);
  font-family:var(--tmf-head);font-weight:800;
}
html.temo-mf-shell .dock-user .user-info{display:flex}
html.temo-mf-shell .dock-user .user-name{color:var(--tmf-cream);font-family:var(--tmf-head)}
html.temo-mf-shell .dock-user .user-role{color:var(--tmf-gold)}
html.temo-mf-shell .dock-logout{
  height:42px;border-radius:13px;background:rgba(179,64,47,.16);
  border:1px solid rgba(240,179,171,.4);color:#f3c1ba !important;
  font-family:var(--tmf-head);font-weight:800;
}
html.temo-mf-shell .dock-logout:hover{background:rgba(179,64,47,.3);color:#fff !important;transform:none}
html.temo-mf-shell .dock-logout-text{display:inline}

/* هيدر الشِل أثناء POS: شعار/محل/فرع + عنوان + بحث قائم + إجراءات */
html.temo-mf-shell .top-header{
  background:var(--tmf-card) !important;border-bottom:1px solid var(--tmf-line) !important;
  box-shadow:0 4px 16px rgba(10,46,42,.06);padding:6px 14px;gap:10px;
  height:auto;min-height:var(--header-height,64px);flex-wrap:wrap;
}
html.temo-mf-shell .header-brand-group{flex:none;gap:9px}
html.temo-mf-shell .header-brand-text{max-width:150px}
html.temo-mf-shell .header-brand-text span{display:none}
html.temo-mf-shell .header-brand-group .page-title{white-space:nowrap}
html.temo-mf-shell .header-actions{flex-wrap:wrap;justify-content:flex-end;row-gap:6px}
html.temo-mf-shell .pos-actions{flex-wrap:wrap}
html.temo-mf-shell .pos-btn,html.temo-mf-shell .header-btn{
  padding:6px 8px;font-size:.82rem;white-space:nowrap;
}
html.temo-mf-shell .time-display .time-date{display:none}
html.temo-mf-shell .header-btn kbd{display:none}
html.temo-mf-shell .header-logo{width:38px;height:38px}
html.temo-mf-shell .header-logo{
  width:44px;height:44px;border-radius:14px;background:var(--tmf-green);
  border:1px solid rgba(215,161,60,.6);
}
html.temo-mf-shell .header-brand-text h1{
  color:var(--tmf-text);font-family:var(--tmf-head);font-size:1.05rem;
}
html.temo-mf-shell .header-brand-text span{color:#9a6a14;font-weight:700}
html.temo-mf-shell[data-theme="dark"] .header-brand-text span{color:var(--tmf-gold)}
html.temo-mf-shell .header-brand-sep{background:var(--tmf-line)}
html.temo-mf-shell .header-brand-group .page-title h1{
  color:var(--tmf-green);font-family:var(--tmf-head);font-size:1.15rem;font-weight:800;
}
html.temo-mf-shell[data-theme="dark"] .header-brand-group .page-title h1{color:var(--tmf-cream)}
html.temo-mf-shell .page-title-icon{color:var(--tmf-gold)}
html.temo-mf-shell #branchScopeSelect{
  background:var(--tmf-field);color:var(--tmf-text);border:1.5px solid var(--tmf-line);
  border-radius:11px;padding:7px 10px;font-family:var(--tmf-body);font-weight:700;
}
html.temo-mf-shell .branch-sync-btn{
  background:var(--tmf-card-2);color:var(--tmf-green);border:1.5px solid var(--tmf-line);
  border-radius:11px;
}
html.temo-mf-shell[data-theme="dark"] .branch-sync-btn{color:var(--tmf-gold)}
html.temo-mf-shell .header-actions{gap:8px}
html.temo-mf-shell .pos-actions{gap:7px}
html.temo-mf-shell .pos-btn,html.temo-mf-shell .header-btn{
  background:var(--tmf-card-2);color:var(--tmf-text);
  border:1.5px solid var(--tmf-line);border-radius:12px;
  font-family:var(--tmf-head);font-weight:700;
  transition:border-color .14s,background .14s,color .14s;
}
html.temo-mf-shell .pos-btn:hover,html.temo-mf-shell .header-btn:hover{
  border-color:var(--tmf-gold);background:var(--tmf-gold-soft);color:var(--tmf-green);
}
html.temo-mf-shell[data-theme="dark"] .pos-btn:hover,
html.temo-mf-shell[data-theme="dark"] .header-btn:hover{background:rgba(215,161,60,.16);color:var(--tmf-gold)}
html.temo-mf-shell .pos-btn.fullscreen.active{
  background:var(--tmf-green);border-color:var(--tmf-green);color:var(--tmf-cream);
}
html.temo-mf-shell .header-btn.danger{color:var(--tmf-danger);border-color:var(--tmf-danger-line)}
html.temo-mf-shell .pos-btn:disabled,html.temo-mf-shell .header-btn:disabled{
  opacity:.5;cursor:not-allowed;
}
html.temo-mf-shell .time-display{color:var(--tmf-muted);font-weight:700}
html.temo-mf-shell .time-icon{color:#9a6a14}
html.temo-mf-shell #page-container{background:var(--tmf-bg)}
html.temo-mf-shell .app-footer{
  background:var(--tmf-card);border-top:1px solid var(--tmf-line);color:var(--tmf-muted);
}
html.temo-mf-shell button:focus-visible,html.temo-mf-shell a:focus-visible,
html.temo-mf-shell select:focus-visible{
  outline:3px solid rgba(215,161,60,.65);outline-offset:2px;
}
@media (max-width:1100px){
  html.temo-mf-shell .main-content{margin-right:76px}
  html.temo-mf-shell .bottom-dock{width:76px;padding:12px 8px}
  html.temo-mf-shell .bottom-dock::before{content:"ت";font-size:1.3rem;padding:10px 4px}
  html.temo-mf-shell .bottom-dock::after{display:none}
  html.temo-mf-shell .bottom-dock .nav-item,
  html.temo-mf-shell .bottom-dock .nav-dropdown-toggle{justify-content:center;padding:10px 4px}
  html.temo-mf-shell .bottom-dock .nav-text{display:none}
  html.temo-mf-shell .bottom-dock .nav-caret{display:none}
  html.temo-mf-shell .bottom-dock .nav-dropdown-menu{padding:4px}
  html.temo-mf-shell .dock-user .user-info{display:none}
  html.temo-mf-shell .dock-logout-text{display:none}
  html.temo-mf-shell .dock-user-card{justify-content:center;padding:6px}
}
@media (prefers-reduced-motion:reduce){
  html.temo-mf-shell *,html.temo-mf-shell *::before,html.temo-mf-shell *::after{
    animation-duration:.01ms !important;animation-iteration-count:1 !important;
    transition-duration:.01ms !important;scroll-behavior:auto !important;
  }
}

html.temo-mf-shell[data-tmf-route="repairs"] .bottom-dock::after{content:"الصيانة"}
html.temo-mf-shell[data-tmf-route="repair-parts"] .bottom-dock::after{content:"قطع الغيار"}
html.temo-mf-shell[data-tmf-route="repair-parts-sales"] .bottom-dock::after{content:"مبيعات القطع"}
html.temo-mf-shell[data-tmf-route="safe"] .bottom-dock::after{content:"الخزينة"}
html.temo-mf-shell[data-tmf-route="expenses"] .bottom-dock::after{content:"المصروفات"}
html.temo-mf-shell[data-tmf-route="general-accounts"] .bottom-dock::after{content:"الحسابات العامة"}
`;

  const CSS = FONT_FACES + TOKENS + `
html.temo-mf-redesign body{font-family:var(--tmf-body);background:var(--tmf-bg) !important;color:var(--tmf-text)}
html.temo-mf-redesign h1,html.temo-mf-redesign h2,html.temo-mf-redesign h3,
html.temo-mf-redesign h4,html.temo-mf-redesign button{font-family:var(--tmf-head)}
html.temo-mf-redesign input,html.temo-mf-redesign select,html.temo-mf-redesign textarea{font-family:var(--tmf-body)}
html.temo-mf-redesign button:focus-visible,html.temo-mf-redesign a:focus-visible,
html.temo-mf-redesign input:focus-visible,html.temo-mf-redesign select:focus-visible,
html.temo-mf-redesign textarea:focus-visible,html.temo-mf-redesign [tabindex]:focus-visible{
  outline:3px solid rgba(215,161,60,.65);outline-offset:2px}
html.temo-mf-redesign ::-webkit-scrollbar{width:9px;height:9px}
html.temo-mf-redesign ::-webkit-scrollbar-thumb{background:rgba(215,161,60,.5);border-radius:99px}
html.temo-mf-redesign ::-webkit-scrollbar-track{background:transparent}
html.temo-mf-redesign ::selection{background:var(--tmf-gold-soft);color:var(--tmf-green)}

/* ── الهيدرات: شريط أخضر داكن بهوية تيمو ── */
html.temo-mf-redesign .hdr,html.temo-mf-redesign .header{
  background:linear-gradient(120deg,var(--tmf-green),var(--tmf-green-2)) !important;
  border-bottom:2px solid var(--tmf-gold) !important;box-shadow:0 8px 22px rgba(10,46,42,.22);
  color:var(--tmf-cream);padding:12px 20px;gap:12px}
html.temo-mf-redesign .hdr .logo,html.temo-mf-redesign .header .logo{display:none}
html.temo-mf-redesign .brand{color:var(--tmf-cream);font-family:var(--tmf-head);font-weight:800}
html.temo-mf-redesign .welcome-msg,html.temo-mf-redesign .page-subtitle{color:var(--tmf-gold);font-weight:700}
html.temo-mf-redesign .page-title-main,.page-title-main .title-text{color:var(--tmf-cream) !important;background:none !important;-webkit-text-fill-color:var(--tmf-cream);font-family:var(--tmf-head);font-weight:800}
html.temo-mf-redesign .title-icon{color:var(--tmf-gold)}
html.temo-mf-redesign .dev-signature{color:rgba(246,242,234,.75)}
html.temo-mf-redesign .user-card,html.temo-mf-redesign .time-card{
  background:rgba(246,242,234,.08);border:1px solid rgba(215,161,60,.4);
  border-radius:14px;color:var(--tmf-cream);padding:6px 12px}
html.temo-mf-redesign .user-avatar{background:var(--tmf-gold);color:var(--tmf-green);font-family:var(--tmf-head);font-weight:800}
html.temo-mf-redesign .user-name,html.temo-mf-redesign .time-value{color:var(--tmf-cream);font-weight:800}
html.temo-mf-redesign .user-role,html.temo-mf-redesign .time-icon{color:var(--tmf-gold)}
html.temo-mf-redesign .btn-back{
  background:rgba(246,242,234,.08);color:var(--tmf-cream);
  border:1px solid rgba(246,242,234,.28);border-radius:12px;
  font-family:var(--tmf-head);font-weight:700;padding:9px 14px}
html.temo-mf-redesign .btn-back:hover{background:rgba(215,161,60,.2);border-color:var(--tmf-gold)}
html.temo-mf-redesign .header-card{
  background:rgba(246,242,234,.08) !important;border:1px solid rgba(215,161,60,.4) !important;
  border-radius:14px !important;color:var(--tmf-cream);box-shadow:none}
html.temo-mf-redesign .header-card-value{color:var(--tmf-cream);font-family:var(--tmf-head);font-weight:800}
html.temo-mf-redesign .header-card-label{color:var(--tmf-gold);font-weight:700}
html.temo-mf-redesign .header-card-icon{color:var(--tmf-gold)}
html.temo-mf-redesign .header-card-icon svg{width:20px;height:20px}

/* هيدر الصفحات الموحّد wh-head: لوحة خضراء */
html.temo-mf-redesign .wh-head{
  background:linear-gradient(120deg,var(--tmf-green),var(--tmf-green-2));
  border:1px solid rgba(215,161,60,.45);border-bottom:3px solid var(--tmf-gold);
  border-radius:18px;color:var(--tmf-cream);padding:16px 20px;
  box-shadow:var(--tmf-shadow);margin-bottom:14px}
html.temo-mf-redesign .wh-title{color:var(--tmf-cream);font-family:var(--tmf-head);font-weight:800}
html.temo-mf-redesign .wh-sub{color:rgba(246,242,234,.82)}
html.temo-mf-redesign .wh-ico{color:var(--tmf-gold)}
html.temo-mf-redesign .wh-kind{background:var(--tmf-gold);color:var(--tmf-green);border-radius:999px;
  padding:2px 10px;font-family:var(--tmf-head);font-weight:800}
html.temo-mf-redesign .wh-head .btn-secondary,html.temo-mf-redesign .wh-head .btn-ghost{
  background:rgba(246,242,234,.08);color:var(--tmf-cream);border-color:rgba(246,242,234,.3)}
html.temo-mf-redesign .wh-head .btn-secondary:hover,html.temo-mf-redesign .wh-head .btn-ghost:hover{
  background:rgba(215,161,60,.2);border-color:var(--tmf-gold);color:#fff}
html.temo-mf-redesign .wh-head .btn-primary{
  background:linear-gradient(120deg,var(--tmf-gold),#c48f2e);color:var(--tmf-green);
  border-color:var(--tmf-gold);box-shadow:0 10px 22px rgba(215,161,60,.3)}
html.temo-mf-redesign .wh-row-btn{background:rgba(246,242,234,.08);color:var(--tmf-cream);
  border:1px solid rgba(246,242,234,.3);border-radius:12px}
html.temo-mf-redesign .wh-menu-list,html.temo-mf-redesign .context-menu{
  background:var(--tmf-card);border:1px solid var(--tmf-line);border-radius:14px;
  box-shadow:var(--tmf-shadow);color:var(--tmf-text);padding:6px}
html.temo-mf-redesign .wh-menu-item,html.temo-mf-redesign .context-menu-item{
  border-radius:10px;color:var(--tmf-text);font-family:var(--tmf-head);font-weight:700}
html.temo-mf-redesign .wh-menu-item:hover,html.temo-mf-redesign .context-menu-item:hover{
  background:var(--tmf-gold-soft);color:var(--tmf-green)}
html.temo-mf-redesign[data-theme="dark"] .wh-menu-item:hover,
html.temo-mf-redesign[data-theme="dark"] .context-menu-item:hover{background:rgba(215,161,60,.16);color:var(--tmf-gold)}
html.temo-mf-redesign .wh-menu-sep{background:var(--tmf-line)}

/* ── شريط المؤشرات ── */
html.temo-mf-redesign .kpi-strip{
  background:var(--tmf-card);border:1px solid var(--tmf-line);border-radius:16px;
  box-shadow:0 3px 12px rgba(10,46,42,.05);padding:10px 16px;color:var(--tmf-text)}
html.temo-mf-redesign .kpi-chip{color:var(--tmf-muted);font-weight:700}
html.temo-mf-redesign .kpi-chip b,html.temo-mf-redesign .kpi-chip strong{color:var(--tmf-text);font-weight:800}
html.temo-mf-redesign .kpi-sep{background:var(--tmf-line)}
html.temo-mf-redesign .kpi-cur{color:#9a6a14;font-weight:800}
html.temo-mf-redesign[data-theme="dark"] .kpi-cur{color:var(--tmf-gold)}
html.temo-mf-redesign button.kpi-chip{cursor:pointer;border-radius:999px;border:1.5px solid transparent}
html.temo-mf-redesign button.kpi-chip:hover{border-color:var(--tmf-gold)}
html.temo-mf-redesign .kpi-chip--alert{color:var(--tmf-danger)}
html.temo-mf-redesign .kpi-toggle{color:var(--tmf-muted);border-radius:10px}
html.temo-mf-redesign .kpi-toggle:hover{color:var(--tmf-gold)}

/* ── الأزرار ── */
html.temo-mf-redesign .btn{
  border-radius:13px;font-family:var(--tmf-head);font-weight:800;cursor:pointer;
  transition:filter .14s,transform .14s,border-color .14s,background .14s}
html.temo-mf-redesign .btn-primary{
  background:linear-gradient(120deg,var(--tmf-green-2),var(--tmf-green)) !important;
  color:var(--tmf-cream) !important;border:1.5px solid var(--tmf-green) !important;
  box-shadow:inset 0 -3px 0 rgba(215,161,60,.85)}
html.temo-mf-redesign .btn-primary:hover:not(:disabled){filter:brightness(1.14);transform:translateY(-1px)}
html.temo-mf-redesign .btn-secondary{
  background:var(--tmf-card) !important;color:var(--tmf-text) !important;border:1.5px solid var(--tmf-line) !important}
html.temo-mf-redesign .btn-secondary:hover:not(:disabled){border-color:var(--tmf-gold);background:var(--tmf-card-2)}
html.temo-mf-redesign .btn-success{
  background:linear-gradient(120deg,#1d7a55,var(--tmf-ok)) !important;color:#fff !important;
  border:1.5px solid var(--tmf-ok) !important;box-shadow:inset 0 -3px 0 rgba(215,161,60,.7)}
html.temo-mf-redesign .btn-danger{
  background:var(--tmf-danger-bg);color:var(--tmf-danger);border:1.5px solid var(--tmf-danger-line)}
html.temo-mf-redesign .btn-danger:hover:not(:disabled){border-color:var(--tmf-danger)}
html.temo-mf-redesign .btn-warning{
  background:var(--tmf-gold-soft);color:#6d4c0d;border:1.5px solid var(--tmf-gold)}
html.temo-mf-redesign[data-theme="dark"] .btn-warning{background:rgba(215,161,60,.15);color:var(--tmf-gold)}
html.temo-mf-redesign .btn-ghost{background:transparent;color:var(--tmf-muted);border:1.5px solid transparent}
html.temo-mf-redesign .btn-ghost:hover:not(:disabled){color:var(--tmf-text);border-color:var(--tmf-line)}
html.temo-mf-redesign .btn:disabled,html.temo-mf-redesign button:disabled{opacity:.5;cursor:not-allowed}
html.temo-mf-redesign .btn-sm{border-radius:10px}
html.temo-mf-redesign kbd{background:var(--tmf-green);color:var(--tmf-gold);border-radius:7px;
  padding:2px 8px;font-family:var(--tmf-head);font-weight:800}

/* ── الحقول ── */
html.temo-mf-redesign .form-control,html.temo-mf-redesign .form-input,
html.temo-mf-redesign .form-textarea,html.temo-mf-redesign select,
html.temo-mf-redesign input[type="text"],html.temo-mf-redesign input[type="number"],
html.temo-mf-redesign input[type="tel"],html.temo-mf-redesign input[type="date"],
html.temo-mf-redesign input[type="password"],html.temo-mf-redesign input[type="email"],
html.temo-mf-redesign input[type="search"],html.temo-mf-redesign textarea{
  background:var(--tmf-field);color:var(--tmf-text);
  border:1.5px solid var(--tmf-line);border-radius:12px;padding:10px 13px}
html.temo-mf-redesign .form-control:focus,html.temo-mf-redesign .form-input:focus,
html.temo-mf-redesign select:focus,html.temo-mf-redesign input:focus,
html.temo-mf-redesign textarea:focus{
  border-color:var(--tmf-gold);box-shadow:0 0 0 3px rgba(215,161,60,.25);outline:none}
html.temo-mf-redesign input::placeholder,html.temo-mf-redesign textarea::placeholder{color:var(--tmf-muted)}
html.temo-mf-redesign input[type="checkbox"],html.temo-mf-redesign input[type="radio"]{
  accent-color:var(--tmf-green);width:17px;height:17px}
html.temo-mf-redesign .form-label{color:var(--tmf-text);font-family:var(--tmf-head);font-weight:700}
html.temo-mf-redesign .form-label .required,html.temo-mf-redesign .required{color:var(--tmf-danger)}
html.temo-mf-redesign .wh-search{background:var(--tmf-field);border:1.5px solid var(--tmf-line);
  border-radius:13px;color:var(--tmf-text)}
html.temo-mf-redesign .wh-search:focus-within{border-color:var(--tmf-gold);
  box-shadow:0 0 0 3px rgba(215,161,60,.25)}
html.temo-mf-redesign .wh-search input{background:transparent;border:0;box-shadow:none;color:var(--tmf-text)}
html.temo-mf-redesign .wh-search-ico{color:#9a6a14}
html.temo-mf-redesign[data-theme="dark"] .wh-search-ico{color:var(--tmf-gold)}
html.temo-mf-redesign .wh-count{color:var(--tmf-muted);font-weight:700}
html.temo-mf-redesign .wh-toolbar,html.temo-mf-redesign .filters{
  background:var(--tmf-card);border:1px solid var(--tmf-line);border-radius:16px;
  padding:12px 14px;box-shadow:0 3px 12px rgba(10,46,42,.05)}
html.temo-mf-redesign .filter-group label{color:var(--tmf-muted);font-weight:700}
html.temo-mf-redesign .wh-bulkbar{
  background:var(--tmf-green);color:var(--tmf-cream);border:1px solid rgba(215,161,60,.5);
  border-radius:14px;padding:10px 14px}
html.temo-mf-redesign .wh-bulk-count{font-family:var(--tmf-head);font-weight:800;color:var(--tmf-gold)}

/* تبويبات وفلاتر سريعة */
html.temo-mf-redesign .safe-tab,html.temo-mf-redesign .details-tab,
html.temo-mf-redesign .quick-status-btn,html.temo-mf-redesign .filter-btn,
html.temo-mf-redesign .quick-btns button,html.temo-mf-redesign .rp-quick-btn{
  background:var(--tmf-card);color:var(--tmf-text);border:1.5px solid var(--tmf-line);
  border-radius:999px;font-family:var(--tmf-head);font-weight:700;cursor:pointer;
  padding:8px 16px;transition:border-color .14s,background .14s,color .14s}
html.temo-mf-redesign .safe-tab:hover,html.temo-mf-redesign .details-tab:hover,
html.temo-mf-redesign .quick-status-btn:hover,html.temo-mf-redesign .filter-btn:hover,
html.temo-mf-redesign .quick-btns button:hover,html.temo-mf-redesign .rp-quick-btn:hover{
  border-color:var(--tmf-gold)}
html.temo-mf-redesign .safe-tab.active,html.temo-mf-redesign .details-tab.active,
html.temo-mf-redesign .quick-status-btn.active,html.temo-mf-redesign .filter-btn.active,
html.temo-mf-redesign .quick-btns button.active,html.temo-mf-redesign .rp-quick-btn.active{
  background:var(--tmf-green) !important;color:var(--tmf-cream) !important;
  border-color:var(--tmf-green) !important;box-shadow:inset 0 -3px 0 rgba(215,161,60,.85)}
html.temo-mf-redesign .tab-dot{background:var(--tmf-gold)}

/* ── الكروت والأقسام ── */
html.temo-mf-redesign .card,html.temo-mf-redesign .section-card,
html.temo-mf-redesign .stat-card,html.temo-mf-redesign .summary-card,
html.temo-mf-redesign .report-card,html.temo-mf-redesign .dc-stat-card,
html.temo-mf-redesign .section{
  background:var(--tmf-card);border:1px solid var(--tmf-line);border-radius:18px;
  box-shadow:0 4px 16px rgba(10,46,42,.06);color:var(--tmf-text)}
html.temo-mf-redesign .stat-card:hover,html.temo-mf-redesign .summary-card:hover,
html.temo-mf-redesign .report-card:hover{border-color:var(--tmf-gold)}
html.temo-mf-redesign .stat-card-value,html.temo-mf-redesign .summary-card-value,
html.temo-mf-redesign .report-summary-value{
  color:var(--tmf-green);font-family:var(--tmf-head);font-weight:800}
html.temo-mf-redesign[data-theme="dark"] .stat-card-value,
html.temo-mf-redesign[data-theme="dark"] .summary-card-value,
html.temo-mf-redesign[data-theme="dark"] .report-summary-value{color:var(--tmf-gold)}
html.temo-mf-redesign .stat-card-label,html.temo-mf-redesign .summary-card-title,
html.temo-mf-redesign .report-title,html.temo-mf-redesign .section-title{
  color:var(--tmf-text);font-family:var(--tmf-head);font-weight:800}
html.temo-mf-redesign .stat-card-hint,html.temo-mf-redesign .summary-card-hint,
html.temo-mf-redesign .summary-card-count,html.temo-mf-redesign .report-desc{color:var(--tmf-muted)}
html.temo-mf-redesign .stat-card-icon,html.temo-mf-redesign .summary-card-icon,
html.temo-mf-redesign .section-icon,html.temo-mf-redesign .report-summary-icon{
  background:var(--tmf-gold-soft);color:#9a6a14;border-radius:13px}
html.temo-mf-redesign[data-theme="dark"] .stat-card-icon,
html.temo-mf-redesign[data-theme="dark"] .summary-card-icon,
html.temo-mf-redesign[data-theme="dark"] .section-icon,
html.temo-mf-redesign[data-theme="dark"] .report-summary-icon{
  background:rgba(215,161,60,.16);color:var(--tmf-gold)}
html.temo-mf-redesign .summary-card-link{color:#9a6a14 !important;font-family:var(--tmf-head);font-weight:800}
html.temo-mf-redesign[data-theme="dark"] .summary-card-link{color:var(--tmf-gold)}
html.temo-mf-redesign .section-header{border-bottom:1px solid var(--tmf-line)}
html.temo-mf-redesign .summary-item{background:var(--tmf-card-2);border:1px solid var(--tmf-line);
  border-radius:14px;padding:11px 14px}
html.temo-mf-redesign .summary-label{color:var(--tmf-muted);font-weight:700}
html.temo-mf-redesign .summary-value{color:var(--tmf-text);font-family:var(--tmf-head);font-weight:800}
html.temo-mf-redesign .report-summary-card{background:var(--tmf-card-2);
  border:1px solid var(--tmf-line);border-radius:15px}
html.temo-mf-redesign .report-summary-label{color:var(--tmf-muted);font-weight:700}
html.temo-mf-redesign .report-section{background:var(--tmf-card);border:1px solid var(--tmf-line);
  border-radius:16px}
html.temo-mf-redesign .report-section-title{color:var(--tmf-text);font-family:var(--tmf-head);font-weight:800}

/* هرم الكاش في الخزينة: اللوحة الرئيسية خضراء */
html.temo-mf-redesign .cash-pyramid{
  background:linear-gradient(120deg,var(--tmf-green),var(--tmf-green-3));
  border:1px solid rgba(215,161,60,.5);border-radius:20px;color:var(--tmf-cream);
  box-shadow:var(--tmf-shadow);padding:18px 20px}
html.temo-mf-redesign .cash-pyramid-label{color:var(--tmf-gold);font-family:var(--tmf-head);font-weight:800}
html.temo-mf-redesign .cash-pyramid-value{color:var(--tmf-cream);font-family:var(--tmf-head);font-weight:800}
html.temo-mf-redesign .cash-part{
  background:rgba(246,242,234,.08);border:1px solid rgba(246,242,234,.22);
  border-radius:15px;color:var(--tmf-cream);padding:12px 14px}
html.temo-mf-redesign .cash-part.drawer{border-color:var(--tmf-gold)}
html.temo-mf-redesign .cash-part-label{color:rgba(246,242,234,.85);font-weight:700}
html.temo-mf-redesign .cash-part-value{color:var(--tmf-cream);font-family:var(--tmf-head);font-weight:800}
html.temo-mf-redesign .cash-part-hint{color:var(--tmf-gold)}
html.temo-mf-redesign .safe-actionbar{gap:9px}
html.temo-mf-redesign .safe-act{
  background:var(--tmf-card);color:var(--tmf-text);border:1.5px solid var(--tmf-line);
  border-radius:14px;font-family:var(--tmf-head);font-weight:800;cursor:pointer;padding:12px 16px;
  transition:border-color .14s,background .14s}
html.temo-mf-redesign .safe-act:hover{border-color:var(--tmf-gold);background:var(--tmf-gold-soft)}
html.temo-mf-redesign[data-theme="dark"] .safe-act:hover{background:rgba(215,161,60,.15)}
html.temo-mf-redesign .safe-panel{background:transparent;color:var(--tmf-text)}

/* مركز مالي عام */
html.temo-mf-redesign .pos-net{
  background:linear-gradient(120deg,var(--tmf-gold),#c48f2e);color:var(--tmf-green);
  border-radius:18px;box-shadow:0 13px 28px rgba(215,161,60,.3)}
html.temo-mf-redesign .pos-net-title,html.temo-mf-redesign .pos-net-value{
  font-family:var(--tmf-head);font-weight:800;color:var(--tmf-green)}
html.temo-mf-redesign .pos-col{background:var(--tmf-card-2);border:1px solid var(--tmf-line);border-radius:15px}
html.temo-mf-redesign .pos-col-head{font-family:var(--tmf-head);font-weight:800;color:var(--tmf-text)}
html.temo-mf-redesign .pnl{background:var(--tmf-card);border:1px solid var(--tmf-line);border-radius:18px}
html.temo-mf-redesign .pnl-periods button{border-radius:999px;font-family:var(--tmf-head);font-weight:700;
  background:var(--tmf-card-2);color:var(--tmf-text);border:1.5px solid var(--tmf-line);cursor:pointer}
html.temo-mf-redesign .pnl-periods button.on{background:var(--tmf-green);color:var(--tmf-cream);
  border-color:var(--tmf-green)}
html.temo-mf-redesign .due-banner{
  background:var(--tmf-gold-soft);border:1.5px solid var(--tmf-gold);border-radius:15px;
  color:#6d4c0d;padding:12px 16px;font-weight:700}
html.temo-mf-redesign[data-theme="dark"] .due-banner{background:rgba(215,161,60,.14);color:var(--tmf-gold)}
html.temo-mf-redesign .due-banner-cta{font-family:var(--tmf-head);font-weight:800;cursor:pointer}

/* ── الجداول ── */
html.temo-mf-redesign .wh-table-wrap,html.temo-mf-redesign .table-container,
html.temo-mf-redesign .table-scroll{
  background:var(--tmf-card);border:1px solid var(--tmf-line);border-radius:16px;
  box-shadow:0 3px 12px rgba(10,46,42,.05)}
html.temo-mf-redesign table{border-collapse:separate;border-spacing:0;color:var(--tmf-text)}
html.temo-mf-redesign thead th{
  background:var(--tmf-green) !important;color:var(--tmf-cream) !important;font-family:var(--tmf-head);
  font-weight:800;padding:12px 13px;border-bottom:2px solid var(--tmf-gold) !important}
html.temo-mf-redesign tbody td{padding:11px 13px;border-bottom:1px solid var(--tmf-line)}
html.temo-mf-redesign tbody tr{transition:background .12s}
html.temo-mf-redesign tbody tr:hover{background:var(--tmf-card-2)}
html.temo-mf-redesign .sort-icon{color:var(--tmf-gold)}
html.temo-mf-redesign .num{font-variant-numeric:tabular-nums;font-weight:700}
html.temo-mf-redesign .led-pager{color:var(--tmf-muted);font-weight:700}
html.temo-mf-redesign .led-pager-controls button{
  background:var(--tmf-card);color:var(--tmf-text);border:1.5px solid var(--tmf-line);
  border-radius:11px;font-family:var(--tmf-head);font-weight:800;cursor:pointer;padding:7px 13px}
html.temo-mf-redesign .led-pager-controls button:hover:not(:disabled){border-color:var(--tmf-gold)}
html.temo-mf-redesign .led-fold{background:var(--tmf-card);border:1px solid var(--tmf-line);border-radius:16px}
html.temo-mf-redesign .led-rank-name{font-weight:700;color:var(--tmf-text)}

/* ── كانبان الصيانة ── */
html.temo-mf-redesign .kanban-column{
  background:var(--tmf-card-2);border:1px solid var(--tmf-line);border-radius:17px}
html.temo-mf-redesign .kanban-column-header{
  background:var(--tmf-green);color:var(--tmf-cream);border-radius:16px 16px 0 0;
  border-bottom:2px solid var(--tmf-gold);padding:11px 13px}
html.temo-mf-redesign .kanban-column-title{font-family:var(--tmf-head);font-weight:800;color:var(--tmf-cream)}
html.temo-mf-redesign .kanban-column-icon{color:var(--tmf-gold)}
html.temo-mf-redesign .kanban-column-count{
  background:var(--tmf-gold);color:var(--tmf-green);border-radius:999px;
  font-family:var(--tmf-head);font-weight:800;padding:1px 9px}
html.temo-mf-redesign .kanban-card{
  background:var(--tmf-card);border:1.5px solid var(--tmf-line);border-radius:15px;
  box-shadow:0 3px 10px rgba(10,46,42,.05);color:var(--tmf-text);
  transition:border-color .14s,transform .14s}
html.temo-mf-redesign .kanban-card:hover{border-color:var(--tmf-gold);transform:translateY(-1px)}
html.temo-mf-redesign .kanban-card.is-closed{opacity:.72}
html.temo-mf-redesign .kanban-card-ticket{font-family:var(--tmf-head);font-weight:800;color:var(--tmf-green)}
html.temo-mf-redesign[data-theme="dark"] .kanban-card-ticket{color:var(--tmf-gold)}
html.temo-mf-redesign .kanban-card-date,html.temo-mf-redesign .kanban-card-tech,
html.temo-mf-redesign .kanban-card-issue{color:var(--tmf-muted)}
html.temo-mf-redesign .kanban-card-customer{font-weight:800;color:var(--tmf-text)}
html.temo-mf-redesign .kanban-card-menu-btn{background:var(--tmf-card-2);color:var(--tmf-muted);
  border:1px solid var(--tmf-line);border-radius:9px;cursor:pointer}
html.temo-mf-redesign .status-badge{border-radius:999px;font-family:var(--tmf-head);font-weight:800}
html.temo-mf-redesign .tmoney{background:var(--tmf-card-2);border:1px solid var(--tmf-line);border-radius:13px}
html.temo-mf-redesign .tmoney-label{color:var(--tmf-muted);font-weight:700}
html.temo-mf-redesign .tmoney-val{color:var(--tmf-text);font-family:var(--tmf-head);font-weight:800}

/* تفاصيل */
html.temo-mf-redesign .detail-section{background:var(--tmf-card-2);
  border:1px solid var(--tmf-line);border-radius:15px;padding:13px 15px}
html.temo-mf-redesign .detail-section-title{color:var(--tmf-text);
  font-family:var(--tmf-head);font-weight:800}
html.temo-mf-redesign .detail-item .label{color:var(--tmf-muted);font-weight:700}
html.temo-mf-redesign .detail-item .value{color:var(--tmf-text);font-weight:700}
html.temo-mf-redesign .accessory-quick-check{background:var(--tmf-field);
  border:1.5px solid var(--tmf-line);border-radius:12px;color:var(--tmf-text)}
html.temo-mf-redesign .accessory-quick-check:hover{border-color:var(--tmf-gold)}

/* ── المودالات ── */
html.temo-mf-redesign .modal,html.temo-mf-redesign .modal-overlay{
  background:rgba(7,26,23,.55);backdrop-filter:blur(3px)}
html.temo-mf-redesign .modal-content,html.temo-mf-redesign .repairs-modal,
html.temo-mf-redesign .report-modal-content{
  background:var(--tmf-card);border:1px solid var(--tmf-line);border-radius:20px;
  box-shadow:0 28px 70px rgba(7,26,23,.4);color:var(--tmf-text);overflow:hidden}
html.temo-mf-redesign .modal-header,html.temo-mf-redesign .modal-header-enhanced{
  background:linear-gradient(120deg,var(--tmf-green),var(--tmf-green-2)) !important;
  color:var(--tmf-cream);border-bottom:2px solid var(--tmf-gold) !important;padding:15px 19px}
html.temo-mf-redesign .modal-title,html.temo-mf-redesign .modal-header-title{
  color:var(--tmf-cream) !important;-webkit-text-fill-color:var(--tmf-cream);font-family:var(--tmf-head);font-weight:800}
html.temo-mf-redesign .modal-subtitle{color:var(--tmf-gold)}
html.temo-mf-redesign .modal-header h2,html.temo-mf-redesign .modal-header h3,
html.temo-mf-redesign .modal-header-enhanced h2,html.temo-mf-redesign .modal-header-enhanced h3{
  color:var(--tmf-cream) !important;background:none !important;-webkit-text-fill-color:var(--tmf-cream)}
html.temo-mf-redesign .modal-close,html.temo-mf-redesign .close-btn{
  background:rgba(246,242,234,.1);color:var(--tmf-cream);
  border:1px solid rgba(246,242,234,.3);border-radius:11px;cursor:pointer;
  width:36px;height:36px;font-size:1rem;transition:background .14s,border-color .14s}
html.temo-mf-redesign .modal-close:hover,html.temo-mf-redesign .close-btn:hover{
  background:rgba(215,161,60,.25);border-color:var(--tmf-gold)}
html.temo-mf-redesign .modal-body{background:var(--tmf-bg);color:var(--tmf-text);padding:18px 19px}
html.temo-mf-redesign .modal-footer{background:var(--tmf-card);
  border-top:1px solid var(--tmf-line);padding:14px 19px;gap:9px}

/* حالات: فارغ/تحميل/تنبيه/نجاح/خطأ */
html.temo-mf-redesign .empty,html.temo-mf-redesign .empty-state,html.temo-mf-redesign .wh-empty{
  color:var(--tmf-muted);text-align:center;padding:34px 20px}
html.temo-mf-redesign .empty-state-icon,html.temo-mf-redesign .wh-empty-ico{color:var(--tmf-gold)}
html.temo-mf-redesign .empty-state-icon svg,html.temo-mf-redesign .wh-empty-ico svg{
  width:44px;height:44px}
html.temo-mf-redesign .wh-empty-title{color:var(--tmf-text);
  font-family:var(--tmf-head);font-weight:800}
html.temo-mf-redesign .wh-empty-hint{color:var(--tmf-muted)}
html.temo-mf-redesign .loading{color:var(--tmf-muted);font-weight:700}
html.temo-mf-redesign .spinner{border-color:var(--tmf-line);border-top-color:var(--tmf-gold)}
html.temo-mf-redesign .skl,html.temo-mf-redesign .skl-row{
  background:linear-gradient(90deg,var(--tmf-card-2),var(--tmf-gold-soft),var(--tmf-card-2));
  border-radius:12px}
html.temo-mf-redesign[data-theme="dark"] .skl,html.temo-mf-redesign[data-theme="dark"] .skl-row{
  background:linear-gradient(90deg,var(--tmf-card-2),rgba(215,161,60,.18),var(--tmf-card-2))}
html.temo-mf-redesign #toast-container > div > div,html.temo-mf-redesign .toast{
  background:var(--tmf-green) !important;color:var(--tmf-cream) !important;
  border:1px solid rgba(215,161,60,.55) !important;border-radius:15px !important;
  box-shadow:0 16px 36px rgba(7,26,23,.35) !important;
  font-family:var(--tmf-body);font-weight:700}
html.temo-mf-redesign .alert-success,html.temo-mf-redesign .success-msg{
  background:var(--tmf-ok-bg);border:1px solid var(--tmf-ok-line);
  color:var(--tmf-ok);border-radius:13px;padding:11px 14px;font-weight:700}
html.temo-mf-redesign .alert-error,html.temo-mf-redesign .error-msg{
  background:var(--tmf-danger-bg);border:1px solid var(--tmf-danger-line);
  color:var(--tmf-danger);border-radius:13px;padding:11px 14px;font-weight:700}
html.temo-mf-redesign .tmf-btn-icon{display:inline-flex;flex:none}
html.temo-mf-redesign .tmf-btn-icon svg{width:20px;height:20px}

@media (max-width:1100px){
  html.temo-mf-redesign .wh-head{padding:13px 15px;border-radius:15px}
  html.temo-mf-redesign .modal-content,html.temo-mf-redesign .repairs-modal{border-radius:16px}
}
html.temo-mf-redesign .wh-head .btn-secondary,html.temo-mf-redesign .wh-head .btn-ghost{
  background:rgba(246,242,234,.08) !important;color:var(--tmf-cream) !important;
  border-color:rgba(246,242,234,.3) !important}
html.temo-mf-redesign .wh-head .btn-primary{
  background:linear-gradient(120deg,var(--tmf-gold),#c48f2e) !important;
  color:var(--tmf-green) !important;border-color:var(--tmf-gold) !important}
html.temo-mf-redesign .filters,html.temo-mf-redesign .wh-toolbar{
  background:var(--tmf-card) !important}
html.temo-mf-redesign .summary-card::before{background:var(--tmf-gold) !important}
html.temo-mf-redesign .brand{background:none !important;-webkit-text-fill-color:var(--tmf-cream)}
@media (prefers-reduced-motion:reduce){
  html.temo-mf-redesign *,html.temo-mf-redesign *::before,html.temo-mf-redesign *::after{
    animation-duration:.01ms !important;animation-iteration-count:1 !important;
    transition-duration:.01ms !important;scroll-behavior:auto !important}
}
@media print{
  html.temo-mf-redesign *{box-shadow:none !important}
}
`;

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = { ROUTES, PAGE_IDS, MODAL_IDS, CSS, SHELL_CSS };
    return;
  }

  /* أيقونات SVG جديدة مرسومة لنا — مكان إيموجي العرض الثابت وحده. */
  const ICONS = {
    wrench: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M14.7 6.3a4.2 4.2 0 0 1 5.6-4L17.6 5l2.4 2.4 2.7-2.7a4.2 4.2 0 0 1-5.6 5.6L8 19.4a2.1 2.1 0 0 1-3-3l9.1-9.1Z" transform="scale(.92) translate(1 1)"/></svg>',
    vault: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect x="3.5" y="4" width="17" height="16" rx="2.5"/><circle cx="12" cy="12" r="3.6"/><path d="M12 8.4v1.8M12 13.8v1.8M8.4 12h1.8M13.8 12h1.8M6.5 20v1.5M17.5 20v1.5"/></svg>',
    receipt: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M6 3.5h12V20l-2-1.4-2 1.4-2-1.4-2 1.4-2-1.4L6 20Z"/><path d="M9 8h6M9 11.5h6M9 15h4"/></svg>',
    chart: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M4 4v16h16"/><path d="M8 16v-5M12 16V8M16 16v-8"/></svg>',
    box: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="m12 3 8 4.5v9L12 21l-8-4.5v-9Z"/><path d="m4 7.5 8 4.5 8-4.5M12 12v9"/></svg>',
  };
  const PAGE_ICON = {
    repairs: 'wrench', 'repair-parts': 'box', 'repair-parts-sales': 'receipt',
    safe: 'vault', expenses: 'receipt', 'general-accounts': 'chart',
  };

  function iconSpan(name) {
    const span = document.createElement('span');
    span.className = 'tmf-btn-icon';
    span.setAttribute('aria-hidden', 'true');
    span.innerHTML = ICONS[name];
    return span;
  }

  function injectStyle(css, cls) {
    const style = document.createElement('style');
    style.className = cls;
    style.textContent = css;
    document.head.appendChild(style);
  }

  function pageName() {
    const base = (window.location.pathname || '').split('/').pop() || '';
    return base.replace(/\.html$/, '');
  }

  /* صفحة من الست: تنسيق + أيقونات مكان إيموجي ثابت قصير بلا SVG قائم.
     النصوص والمعالجات والقيم باقية؛ لا عقدة تُحذف أو تُستبدل. */
  function applyPage(page) {
    if (document.documentElement.classList.contains('temo-mf-redesign')) return;
    injectStyle(CSS, 'tmf-style');
    document.documentElement.classList.add('temo-mf-redesign');
    document.documentElement.setAttribute('data-tmf-page', page);
    const icon = PAGE_ICON[page] || 'chart';
    document.querySelectorAll(
      '.empty-state-icon,.wh-empty-ico,.header-card-icon,.stat-card-icon,'
      + '.summary-card-icon,.section-icon,.report-summary-icon'
    ).forEach((node) => {
      if (node.querySelector('svg')) return;
      const text = node.textContent.trim();
      if (!text || text.length > 4) return;
      node.textContent = '';
      node.appendChild(iconSpan(icon));
    });
  }

  /* الشِل: الشكل الجديد يعمل فقط ومسار إحدى الست نشط، ويزول فور
     مغادرته. المراقبة على كلاسات التنقل وحدها — لا منطق جديد. */
  function applyShell() {
    if (document.documentElement.classList.contains('temo-mf-shell-ready')) return;
    document.documentElement.classList.add('temo-mf-shell-ready');
    injectStyle(SHELL_CSS, 'tmf-shell-style');
    const sync = () => {
      const active = document.querySelector('#app-dock .nav-item.active');
      const route = active ? active.getAttribute('data-route') : null;
      const on = ROUTES.indexOf(route) >= 0;
      document.documentElement.classList.toggle('temo-mf-shell', on);
      if (on) document.documentElement.setAttribute('data-tmf-route', route);
      else document.documentElement.removeAttribute('data-tmf-route');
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
    const page = pageName();
    if (ROUTES.indexOf(page) >= 0) applyPage(page);
    else if (document.getElementById('app-dock')) applyShell();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', apply);
  } else {
    apply();
  }
})();
