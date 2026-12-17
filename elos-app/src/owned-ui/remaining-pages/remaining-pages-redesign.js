'use strict';
/* إعادة تصميم الصفحات المتبقية فعليًا (الفجوة بعد دفعات 2–13) — طبقة عرض
   مملوكة تُحقن وقت التقديم فقط؛ ملفات البائع على القرص لا تُلمس.
   أعيد اشتقاق الفجوة من spa/app.js (41 مسارًا) مقابل طبقات owned-ui:
   12 مسارًا بلا تفعيل شِل/محتوى: accessories / storage-accessories /
   storage-assets / warehouses / damaged-items / sales / sales-general /
   accessory-sales / transfers / stocktake (محتوى iframe قديم بلا حقن)
   + archive / help (صفحة iframe منسّقة بـ remaining لكن الشِل حولها قديم).
   + transfer.html يتيمة بلا مسار (صفحة مستقلة) تُنسَّق احتياطًا.
   نفس المحتويات/الترتيب/الحقول/الأزرار/الصلاحيات/المعالجات/المعرّفات —
   عرض فقط: لا شبكة ولا جسور ولا تخزين ولا حذف/استبدال عقد ولا إعادة
   تسمية ولا معالج جديد (عدا DOMContentLoaded ومراقبة كلاسات تنقّل الشِل).
   الأصوات القائمة لا تُمس ولا يُضاف صوت. */
(function () {
  /* جرد المعرّفات — عقد التكافؤ الذي يحرسه الاختبار (نفس الترتيب). */
  const INVENTORY = {
  "ACCESSORIES_IDS": [
    "warehouseName",
    "whStorageTag",
    "whPageSub",
    "btnAccBulkAdd",
    "btnAddAccessory2",
    "btnAddQuantity2",
    "accToolsMenu",
    "btnMovements2",
    "btnExport2",
    "btnExportPdf2",
    "btnImport2",
    "btnRefresh",
    "kpiCost",
    "kpiSale",
    "kpiCount",
    "kpiTotalQty",
    "qSearch",
    "fCategory",
    "fCondition",
    "fQuantity",
    "btnClearSearch",
    "resCount",
    "selectionActions",
    "selectionCount",
    "btnBulkTransfer",
    "btnAveragePrices",
    "btnPrintBarcodesSelection",
    "btnExportExcelSelection",
    "btnDeleteSelected",
    "btnClearSelection",
    "tableContainer",
    "accessoriesTable",
    "tableHead",
    "selectAll",
    "accessoriesTableBody",
    "loadingOverlay",
    "paginationBar",
    "paginationInfo",
    "btnPrevPage",
    "currentPageDisplay",
    "totalPagesDisplay",
    "btnNextPage",
    "rowsPerPage",
    "viewDetailsModal",
    "viewDetailsContent",
    "editModal",
    "editModalTitle",
    "editForm",
    "editId",
    "editName",
    "editCategory",
    "categoryList",
    "editBarcode",
    "editPurchasePrice",
    "editSalePrice",
    "editWholesalePrice",
    "editQuantity",
    "editMinStock",
    "editCondition",
    "editSupplier",
    "editLocation",
    "editLocationList",
    "editNotes",
    "btnSaveEdit",
    "deleteModal",
    "deleteItemName",
    "btnConfirmDelete",
    "bulkTransferModal",
    "transferItemsCount",
    "targetWarehouse",
    "transferItemsList",
    "transferNotes",
    "btnExecuteTransfer",
    "averagePricesModal",
    "avgAccessoriesCount",
    "avgAccessoriesList",
    "avgAccMinPurchase",
    "avgAccMaxPurchase",
    "avgAccAvgPurchase",
    "avgAccMinSale",
    "avgAccMaxSale",
    "avgAccAvgSale",
    "avgAccApplyPurchase",
    "avgAccApplySale",
    "avgAccExpectedProfit",
    "btnApplyAccAveragePrices",
    "accBulkModal",
    "acbCategory",
    "acbBrand",
    "acbCondition",
    "acbSupplierId",
    "acbMinStock",
    "acbSupplierNewFields",
    "acbSupplierNewName",
    "acbSupplierNewPhone",
    "btnAcbAddRow",
    "acbChip",
    "acbMsg",
    "acbList",
    "acbEmpty",
    "acbCount",
    "acbTotal",
    "btnSaveAccBulk",
    "acbSaveCount",
    "addModal",
    "addForm",
    "addName",
    "addCategory",
    "addCategoryList",
    "addBarcodeManualField",
    "addBarcode",
    "addPurchasePrice",
    "addSalePrice",
    "addWholesalePrice",
    "addQuantity",
    "addMinStock",
    "addCondition",
    "addSupplier",
    "addSupplierNewFields",
    "addSupplierNewName",
    "addSupplierNewPhone",
    "addLocation",
    "addLocationList",
    "addNotes",
    "btnSaveAdd",
    "printBarcodeModal",
    "printAccessoryName",
    "printBarcodeValue",
    "printPriceValue",
    "labelPreviewContainer",
    "printCopies",
    "printShowPrice",
    "btnRefreshPreview",
    "btnDoPrint",
    "addQuantityModal",
    "addQuantityForm",
    "aqAccessory",
    "aqSelectedInfo",
    "aqItemName",
    "aqCurrentQty",
    "aqQuantity",
    "aqPurchasePrice",
    "aqSupplier",
    "aqNotes",
    "btnSaveAddQuantity",
    "movementsModal",
    "mvFilterType",
    "mvFilterDateFrom",
    "mvFilterDateTo",
    "btnFilterMovements",
    "movementsTable",
    "movementsTableBody",
    "importModal",
    "importDropZone",
    "importFile",
    "btnSelectFile",
    "btnDownloadTemplate",
    "importPreview",
    "importPreviewContent",
    "btnExecuteImport"
  ],
  "ASSETS_IDS": [
    "faWhName",
    "faAddBtn",
    "faToolsMenu",
    "faExportBtn",
    "faImportBtn",
    "faImportFile",
    "faTotalValue",
    "faCount",
    "faSearch",
    "faFilterCategory",
    "faResetFilters",
    "faResCount",
    "faTable",
    "faBody",
    "faEmpty",
    "faModal",
    "faModalTitle",
    "faEditId",
    "faName",
    "faCategory",
    "faCategoryList",
    "faValue",
    "faQuantity",
    "faAcquisitionField",
    "faAcquisition",
    "faWalletField",
    "faWallet",
    "faWalletHint",
    "faNotes",
    "faSave",
    "faDeleteModal",
    "faDeleteName",
    "faConfirmDelete"
  ],
  "WAREHOUSES_IDS": [
    "whSubtitle",
    "whKpiStrip",
    "kpiTotalValue",
    "kpiTotalItems",
    "kpiTotalQty",
    "kpiWarehouses",
    "kpiAlertSep",
    "kpiAlertChip",
    "kpiAlerts",
    "warehousesGrid",
    "kpiBreakdownModal",
    "kpiBreakdownTitle",
    "kpiBreakdownBody",
    "addWarehouseModal",
    "addWarehouseForm",
    "colorPreview",
    "colorInput",
    "colorText",
    "editWarehouseModal",
    "editWarehouseForm",
    "editWarehouseId",
    "editWarehouseName",
    "editWarehouseIcon",
    "editWarehouseDescription",
    "editColorPreview",
    "editColorInput",
    "editColorText",
    "importExcelModal",
    "importModalBody",
    "importTargetWarehouse",
    "importWarehouseId",
    "importWarehouseType",
    "importFileInput",
    "selectedFileInfo",
    "selectedFileName",
    "executeImportBtn",
    "' + warehouse.id + '",
    "whMenu' + warehouse.id + '",
    "whConfirmCancel",
    "whConfirmOk",
    "transferModal",
    "transferModalTitle",
    "transferForm",
    "targetWarehouse",
    "itemSearchInput",
    "transferItem",
    "transferQuantityGroup",
    "transferQuantity",
    "maxQuantityHint",
    "transferNotes"
  ],
  "DAMAGED_IDS": [
    "dmgToolsMenu",
    "cardTotal",
    "cardDevice",
    "cardAccessory",
    "cardPart",
    "fromDate",
    "toDate",
    "typeFilter",
    "resCount",
    "damagedTable",
    "tbody",
    "tfoot",
    "footQty",
    "footLoss",
    "emptyState"
  ],
  "SALES_IDS": [
    "pageSub",
    "btnRefresh",
    "kpiCountChip",
    "kCount",
    "kpiTotalChip",
    "kTotal",
    "kpiProfitChip",
    "kProfit",
    "kpiAvgChip",
    "kAvg",
    "kpiReturnsSep",
    "kpiReturnsChip",
    "kReturns",
    "q",
    "fPeriod",
    "from",
    "to",
    "fType",
    "fStatus",
    "btnResetFilters",
    "resCount",
    "salesTable",
    "rows",
    "empty",
    "pager",
    "pagerInfo",
    "pagerPrev",
    "pagerPage",
    "pagerNext",
    "pagerSize",
    "bestSellersFold",
    "bestSellers",
    "saleModal",
    "printArea",
    "btnClose",
    "saleFields",
    "saleModalActions",
    "btnPrint",
    "kpiBreakdownModal",
    "kpiBreakdownTitle",
    "kpiBreakdownBody",
    "contextMenu"
  ],
  "SALES_GENERAL_IDS": [
    "pageSub",
    "btnRefresh",
    "kpiCountChip",
    "kCount",
    "kpiTotalChip",
    "kTotal",
    "kpiProfitChip",
    "kProfit",
    "kpiAvgChip",
    "kAvg",
    "kpiReturnsSep",
    "kpiReturnsChip",
    "kReturns",
    "q",
    "fPeriod",
    "from",
    "to",
    "typeFilter",
    "fStatus",
    "btnResetFilters",
    "resCount",
    "salesTable",
    "rows",
    "empty",
    "pager",
    "pagerInfo",
    "pagerPrev",
    "pagerPage",
    "pagerNext",
    "pagerSize",
    "kpiBreakdownModal",
    "kpiBreakdownTitle",
    "kpiBreakdownBody"
  ],
  "ACCESSORY_SALES_IDS": [
    "pageSub",
    "btnRefresh",
    "kpiCountChip",
    "kCount",
    "kpiTotalChip",
    "kTotal",
    "kpiProfitChip",
    "kProfit",
    "kpiQtyChip",
    "kQty",
    "kpiReturnsSep",
    "kpiReturnsChip",
    "kReturns",
    "q",
    "fPeriod",
    "from",
    "to",
    "fCategory",
    "typeFilter",
    "btnResetFilters",
    "resCount",
    "movementsTable",
    "tbody",
    "empty",
    "pager",
    "pagerInfo",
    "pagerPrev",
    "pagerPage",
    "pagerNext",
    "pagerSize",
    "bestSellersFold",
    "bestSellers",
    "saleModal",
    "btnCloseX",
    "saleDetails",
    "btnPrintSaleInvoice",
    "btnClose",
    "kpiBreakdownModal",
    "kpiBreakdownTitle",
    "kpiBreakdownBody",
    "contextMenu"
  ],
  "TRANSFERS_IDS": [
    "twTotalBalance",
    "twCommToday",
    "twDepToday",
    "twWdToday",
    "twCountToday",
    "twDefBtn",
    "twDefBadge",
    "twRepBtn",
    "twCloseBtn",
    "twWallets",
    "twSmsCard",
    "twSmsBadge",
    "twSmsList",
    "dirDeposit",
    "dirWithdraw",
    "twDirHint",
    "twServiceWallet",
    "twType",
    "twAmount",
    "twCommHint",
    "twCommission",
    "twCommModeLabel",
    "twCommFromAmount",
    "twCommModeNote",
    "twCustName",
    "twCustPhone",
    "twDeferredWrap",
    "twDeferredLabel",
    "twDeferred",
    "twDeferredHint",
    "twClientField",
    "twCliPick",
    "twClientSearch",
    "twClientClear",
    "twClientList",
    "twClient",
    "twClientPicked",
    "twNotes",
    "twSumAmount",
    "twSumComm",
    "twNet",
    "twLimitWarn",
    "twSubmit",
    "lgSearch",
    "lgType",
    "lgDir",
    "lgFrom",
    "lgTo",
    "lgpToday",
    "lgpYest",
    "lgpWeek",
    "lgpMonth",
    "lgChips",
    "lgList",
    "twShortcutsModal",
    "twBreakdownModal",
    "twBdTitle",
    "twBdBody",
    "floatModal",
    "floatTitle",
    "floatWalletName",
    "floatSourceField",
    "floatSourceLabel",
    "floatSource",
    "floatSourceOptExternal",
    "floatSourceOptSafe",
    "floatSourceHint",
    "floatAmount",
    "floatNote",
    "floatConfirm",
    "walletModal",
    "wmId",
    "wmName",
    "wmType",
    "wmLimit",
    "voidModal",
    "voidInfo",
    "voidReason",
    "voidConfirm",
    "smsCreateModal",
    "smsCreateRaw",
    "smsCreateId",
    "smsCreateAmount",
    "smsCreateDir",
    "smsCreateFromWallet",
    "smsCreateToWallet",
    "smsCreateComm",
    "twDefModal",
    "twDefBody",
    "twDefSave",
    "twRepModal",
    "twRepTabs",
    "twRepDate",
    "twRepClosingsBox",
    "twRepBody",
    "twRepScope",
    "twRepFormat",
    "twRepPrintBtn",
    "twCloseModal",
    "twCloseBody",
    "twCloseConfirm",
    "twRepPrevModal",
    "twRepPrevFrame"
  ],
  "TRANSFER_IDS": [
    "customerName",
    "machineId",
    "remainingLine",
    "remainingVal",
    "transferBtn",
    "status",
    "support"
  ],
  "STOCKTAKE_IDS": [
    "loadingOverlay",
    "stSpaWrapper",
    "listView",
    "btnNewStocktake",
    "btnRefresh",
    "statInProgress",
    "statCompleted",
    "searchInput",
    "filterStatus",
    "filterWarehouse",
    "stocktakeTable",
    "stocktakeTableBody",
    "emptyState",
    "btnNewStocktakeEmpty",
    "countingView",
    "btnBackToList",
    "countingTitle",
    "countingStocktakeNo",
    "btnCancelStocktake",
    "btnCommitCounted",
    "btnCompleteCounting",
    "progressFill",
    "progressText",
    "progressPct",
    "barcodeInput",
    "saveIndicator",
    "filterCount",
    "countSearchInput",
    "cardsGrid",
    "floatSummary",
    "floatCounted",
    "floatSurplus",
    "floatDeficit",
    "floatVarianceValue",
    "newStocktakeModal",
    "newWarehouse",
    "btnCreateStocktake",
    "confirmModal",
    "confirmTitle",
    "confirmMessage",
    "btnConfirmAction",
    "commitCountedModal",
    "commitCountedModalBody",
    "btnConfirmCommitCounted",
    "completeModal",
    "completeModalBody",
    "btnConfirmComplete"
  ]
};
  const ROUTES = [
    'accessories', 'storage-accessories', 'storage-assets', 'warehouses',
    'damaged-items', 'sales', 'sales-general', 'accessory-sales',
    'transfers', 'stocktake', 'archive', 'help',
  ];
  const PAGE_FILES = [
    'warehouse-accessories.html', 'warehouse-assets.html', 'warehouses.html',
    'damaged-items.html', 'sales.html', 'sales-general.html',
    'accessory-sales.html', 'transfers.html', 'transfer.html', 'stocktake.html',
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
html.temo-rp-page, html.temo-rp-shell{
  --trp-green:#0a2e2a; --trp-green-2:#0e3d37; --trp-green-3:#14524a;
  --trp-cream:#f6f2ea; --trp-gold:#d7a13c; --trp-gold-soft:#f3e3bd;
  --trp-bg:#f6f2ea; --trp-card:#ffffff; --trp-card-2:#fbf8f1;
  --trp-text:#17302b; --trp-muted:#687a72; --trp-line:#e4ddd0;
  --trp-field:#fdfbf7; --trp-danger:#9b2c24; --trp-danger-bg:#fdf0ee;
  --trp-danger-line:#eec4bd; --trp-ok:#1d6b4f; --trp-ok-bg:#e9f4ee;
  --trp-warn:#8a5a08; --trp-warn-bg:#fdf3dd;
  --trp-head:'Noto Kufi Arabic','Tajawal',sans-serif;
  --trp-body:'Tajawal',sans-serif;
  --trp-shadow:0 10px 30px rgba(10,46,42,.10);
  --trp-shadow-sm:0 3px 12px rgba(10,46,42,.08);
}
html.temo-rp-page[data-theme="dark"], html.temo-rp-shell[data-theme="dark"]{
  --trp-bg:#0a1215; --trp-card:#12211f; --trp-card-2:#162824;
  --trp-text:#f0ead9; --trp-muted:#a7b5ab; --trp-line:#27403a;
  --trp-field:#0f1d1a; --trp-gold-soft:rgba(215,161,60,.18);
  --trp-danger:#f0a49b; --trp-danger-bg:rgba(155,44,36,.22); --trp-danger-line:#6e3530;
  --trp-ok:#7fd0a8; --trp-ok-bg:rgba(29,107,79,.25);
  --trp-warn:#eec27a; --trp-warn-bg:rgba(215,161,60,.16);
  --trp-shadow:0 10px 30px rgba(0,0,0,.45); --trp-shadow-sm:0 3px 12px rgba(0,0,0,.35);
}
@keyframes temo-rp-rise{from{opacity:0;transform:translateY(8px)}to{opacity:1;transform:none}}
@keyframes temo-rp-shimmer{from{background-position:200% 0}to{background-position:-200% 0}}
@keyframes temo-rp-spin{to{transform:rotate(360deg)}}
html.temo-rp-page body, html.temo-rp-shell body{font-family:var(--trp-body);color:var(--trp-text)}
html.temo-rp-page button:focus-visible,html.temo-rp-page a:focus-visible,
html.temo-rp-page input:focus-visible,html.temo-rp-page select:focus-visible,
html.temo-rp-page textarea:focus-visible,html.temo-rp-shell button:focus-visible,
html.temo-rp-shell a:focus-visible,html.temo-rp-shell input:focus-visible,
html.temo-rp-shell select:focus-visible,html.temo-rp-shell textarea:focus-visible{
  outline:3px solid rgba(215,161,60,.65);outline-offset:2px}
@media (prefers-reduced-motion:reduce){
  html.temo-rp-page *,html.temo-rp-page *::before,html.temo-rp-page *::after,
  html.temo-rp-shell *,html.temo-rp-shell *::before,html.temo-rp-shell *::after{
    animation-duration:.01ms !important;animation-iteration-count:1 !important;
    transition-duration:.01ms !important;scroll-behavior:auto !important}
}
`;

  /* الشِل: نفس أسطمبة remaining (شريط أيمن + هيدر) مقيدة بمساراتنا —
     تُحقن بعدها فتغلب عند التعادل أثناء مسارات الفجوة فقط وتزول بعدها. */
  const SHELL_CSS = `
html.temo-rp-shell body{background:var(--trp-bg)}
html.temo-rp-shell body::before{display:none}
html.temo-rp-shell .custom-titlebar{
  background:var(--trp-green);color:var(--trp-cream);
  border-bottom:2px solid var(--trp-gold);font-family:var(--trp-head)}
html.temo-rp-shell .titlebar-company,html.temo-rp-shell .titlebar-page-title{color:var(--trp-cream)}
html.temo-rp-shell .titlebar-btn{color:var(--trp-cream);border-radius:8px}
html.temo-rp-shell .titlebar-btn:hover{background:rgba(246,242,234,.14)}
html.temo-rp-shell .titlebar-btn.close:hover{background:#b3402f;color:#fff}
html.temo-rp-shell .main-content{margin-right:218px;background:var(--trp-bg)}
html.temo-rp-shell body.fullscreen-mode .main-content{margin-right:0}
html.temo-rp-shell body.fullscreen-mode .bottom-dock{display:none !important}
html.temo-rp-shell .bottom-dock{
  position:fixed;top:44px;right:0;bottom:0;width:218px;z-index:400;
  display:flex;flex-direction:column;align-items:stretch;justify-content:flex-start;
  gap:0;padding:14px 12px 12px;overflow-y:auto;overflow-x:hidden;
  background:linear-gradient(180deg,var(--trp-green) 0%,#082420 100%);
  border-top:0;border-left:1px solid rgba(215,161,60,.35);
  box-shadow:-8px 0 26px rgba(10,46,42,.22);color:var(--trp-cream);
  scrollbar-width:thin;scrollbar-color:rgba(215,161,60,.55) transparent}
html.temo-rp-shell .bottom-dock::before{
  order:-2;content:"ت  تيمو";display:flex;align-items:center;justify-content:center;
  margin:2px 4px 4px;padding:12px 8px;border-radius:16px;
  border:1px solid rgba(215,161,60,.55);background:rgba(246,242,234,.06);
  color:var(--trp-cream);font-family:var(--trp-head);font-size:1.25rem;font-weight:800}
html.temo-rp-shell .bottom-dock::after{
  order:-1;content:"نظام المحل";display:block;text-align:center;margin:0 0 12px;
  color:var(--trp-gold);font-family:var(--trp-head);font-size:.78rem;font-weight:700;letter-spacing:.14em}
html.temo-rp-shell .dock-nav{
  flex:1 1 auto;display:flex;flex-direction:column;align-items:stretch;
  justify-content:flex-start;gap:3px;min-width:0;overflow:visible}
html.temo-rp-shell .dock-sep{width:auto;height:1px;margin:8px 6px;background:rgba(246,242,234,.16)}
html.temo-rp-shell .bottom-dock .nav-item,
html.temo-rp-shell .bottom-dock .nav-dropdown-toggle{
  flex-direction:row;align-items:center;justify-content:flex-start;gap:11px;
  width:100%;min-width:0;padding:10px 12px;border-radius:13px;
  color:rgba(246,242,234,.82) !important;border:1px solid transparent;
  background:transparent !important;font-family:var(--trp-head);
  font-size:.92rem;font-weight:700;text-align:right;
  transition:background .14s,color .14s,border-color .14s}
html.temo-rp-shell .bottom-dock .nav-item:hover,
html.temo-rp-shell .bottom-dock .nav-dropdown-toggle:hover{
  background:rgba(246,242,234,.09) !important;color:var(--trp-cream) !important;
  border-color:rgba(215,161,60,.35) !important}
html.temo-rp-shell .bottom-dock .nav-item.active{
  background:var(--trp-cream) !important;color:var(--trp-green) !important;
  border-color:var(--trp-gold) !important;
  box-shadow:inset -4px 0 0 var(--trp-gold),0 8px 18px rgba(0,0,0,.22)}
html.temo-rp-shell .bottom-dock .nav-dropdown.open > .nav-dropdown-toggle,
html.temo-rp-shell .bottom-dock .nav-dropdown:has(.nav-item.active) > .nav-dropdown-toggle{
  background:rgba(215,161,60,.16);color:var(--trp-gold);border-color:rgba(215,161,60,.45)}
html.temo-rp-shell .bottom-dock .nav-icon{width:22px;height:22px;flex:none;font-size:20px}
html.temo-rp-shell .bottom-dock .nav-icon svg{width:22px;height:22px}
html.temo-rp-shell .bottom-dock .nav-text{flex:1;font-size:.92rem;line-height:1.35;white-space:normal}
html.temo-rp-shell .bottom-dock .nav-caret{
  position:static;width:14px;height:14px;flex:none;opacity:.65;
  transform:rotate(90deg);transition:transform .16s,opacity .16s}
html.temo-rp-shell .bottom-dock .nav-dropdown.open .nav-caret{opacity:1;color:var(--trp-gold);transform:rotate(-90deg)}
html.temo-rp-shell .bottom-dock .nav-dropdown{position:relative;margin:0}
html.temo-rp-shell .bottom-dock .nav-dropdown-menu{
  position:static;transform:none;min-width:0;width:100%;margin:3px 0 6px;
  padding:6px;background:rgba(246,242,234,.06);
  border:1px solid rgba(215,161,60,.28);border-radius:14px;box-shadow:none;
  flex-direction:column;gap:2px}
html.temo-rp-shell .bottom-dock .nav-dropdown-menu::after{display:none}
html.temo-rp-shell .bottom-dock .nav-dropdown-menu .nav-item{padding:8px 10px;font-size:.86rem;border-radius:10px}
html.temo-rp-shell .bottom-dock .nav-dropdown-menu .nav-icon{width:18px;height:18px}
html.temo-rp-shell .bottom-dock .nav-dropdown-menu .nav-icon svg{width:18px;height:18px}
html.temo-rp-shell .bottom-dock .nav-dropdown-menu .nav-text{font-size:.86rem}
html.temo-rp-shell .bottom-dock .nav-subflyout-menu{
  position:static;display:flex;min-width:0;margin:2px 0 4px;padding:4px 14px 4px 4px;
  background:transparent;border:0;box-shadow:none;flex-direction:column;gap:2px}
html.temo-rp-shell .bottom-dock .nav-sub-caret{display:none}
html.temo-rp-shell .dock-user{
  position:static;transform:none;flex:none;display:flex;flex-direction:column;
  align-items:stretch;gap:8px;margin-top:14px;padding-top:12px;
  border-top:1px solid rgba(246,242,234,.16)}
html.temo-rp-shell .dock-user-card{
  padding:9px 11px;background:rgba(246,242,234,.07);
  border:1px solid rgba(215,161,60,.35);border-radius:14px}
html.temo-rp-shell .dock-user .user-avatar{
  width:38px;height:38px;border-radius:12px;background:var(--trp-gold);color:var(--trp-green);
  font-family:var(--trp-head);font-weight:800}
html.temo-rp-shell .dock-user .user-info{display:flex}
html.temo-rp-shell .dock-user .user-name{color:var(--trp-cream);font-family:var(--trp-head)}
html.temo-rp-shell .dock-user .user-role{color:var(--trp-gold)}
html.temo-rp-shell .dock-logout{
  height:42px;border-radius:13px;background:rgba(179,64,47,.16) !important;
  border:1px solid rgba(240,179,171,.4);color:#f3c1ba !important;
  font-family:var(--trp-head);font-weight:800}
html.temo-rp-shell .dock-logout:hover{background:rgba(179,64,47,.3);color:#fff !important;transform:none}
html.temo-rp-shell .dock-logout-text{display:inline}
html.temo-rp-shell .top-header{
  background:var(--trp-card) !important;border-bottom:1px solid var(--trp-line) !important;
  box-shadow:0 4px 16px rgba(10,46,42,.06);padding:6px 14px;gap:10px;
  height:auto;min-height:var(--header-height,64px);flex-wrap:wrap}
html.temo-rp-shell .header-brand-group{flex:none;gap:9px}
html.temo-rp-shell .header-brand-text{max-width:150px}
html.temo-rp-shell .header-brand-text span{display:none}
html.temo-rp-shell .header-brand-group .page-title{white-space:nowrap}
html.temo-rp-shell .header-actions{flex-wrap:wrap;justify-content:flex-end;row-gap:6px;gap:8px}
html.temo-rp-shell .pos-actions{flex-wrap:wrap;gap:7px}
html.temo-rp-shell .pos-btn,html.temo-rp-shell .header-btn{
  padding:6px 8px;font-size:.82rem;white-space:nowrap;
  background:var(--trp-card-2);color:var(--trp-text);
  border:1.5px solid var(--trp-line);border-radius:12px;
  font-family:var(--trp-head);font-weight:700;
  transition:border-color .14s,background .14s,color .14s}
html.temo-rp-shell .pos-btn:hover,html.temo-rp-shell .header-btn:hover{
  border-color:var(--trp-gold);background:var(--trp-gold-soft);color:var(--trp-green)}
html.temo-rp-shell[data-theme="dark"] .pos-btn:hover,
html.temo-rp-shell[data-theme="dark"] .header-btn:hover{background:rgba(215,161,60,.16);color:var(--trp-gold)}
html.temo-rp-shell .pos-btn.fullscreen.active{
  background:var(--trp-green);border-color:var(--trp-green);color:var(--trp-cream)}
html.temo-rp-shell .header-btn.danger{color:var(--trp-danger);border-color:var(--trp-danger-line)}
html.temo-rp-shell .pos-btn:disabled,html.temo-rp-shell .header-btn:disabled{opacity:.5;cursor:not-allowed}
html.temo-rp-shell .time-display .time-date{display:none}
html.temo-rp-shell .header-btn kbd{display:none}
html.temo-rp-shell .header-logo{
  width:44px;height:44px;border-radius:14px;background:var(--trp-green);
  border:1px solid rgba(215,161,60,.6)}
html.temo-rp-shell .header-brand-text h1{color:var(--trp-text);font-family:var(--trp-head);font-size:1.05rem}
html.temo-rp-shell .header-brand-sep{background:var(--trp-line)}
html.temo-rp-shell .header-brand-group .page-title h1{
  color:var(--trp-green);font-family:var(--trp-head);font-size:1.15rem;font-weight:800}
html.temo-rp-shell[data-theme="dark"] .header-brand-group .page-title h1{color:var(--trp-cream)}
html.temo-rp-shell .page-title-icon{color:var(--trp-gold)}
html.temo-rp-shell #branchScopeSelect{
  background:var(--trp-field);color:var(--trp-text);border:1.5px solid var(--trp-line);
  border-radius:11px;padding:7px 10px;font-family:var(--trp-body);font-weight:700}
html.temo-rp-shell .branch-sync-btn{
  background:var(--trp-card-2);color:var(--trp-green);border:1.5px solid var(--trp-line);border-radius:11px}
html.temo-rp-shell[data-theme="dark"] .branch-sync-btn{color:var(--trp-gold)}
html.temo-rp-shell .time-display{color:var(--trp-muted);font-weight:700}
html.temo-rp-shell .time-icon{color:#9a6a14}
html.temo-rp-shell #page-container{background:var(--trp-bg)}
html.temo-rp-shell .app-footer{
  margin-right:218px;background:var(--trp-card);border-top:1px solid var(--trp-line);color:var(--trp-muted)}
html.temo-rp-shell body.fullscreen-mode .app-footer{margin-right:0}
html.temo-rp-shell .status-dot{background:var(--trp-ok)}
html.temo-rp-shell .page-loader{background:rgba(246,242,234,.72);backdrop-filter:blur(3px)}
html.temo-rp-shell[data-theme="dark"] .page-loader{background:rgba(10,18,21,.72)}
html.temo-rp-shell .loader-spinner{
  border-color:var(--trp-line);border-top-color:var(--trp-gold);animation:temo-rp-spin .8s linear infinite}
html.temo-rp-shell .progress-bar{background:linear-gradient(90deg,var(--trp-green-3),var(--trp-gold))}
/* مودال الخروج */
html.temo-rp-shell .logout-modal-overlay{background:rgba(10,46,42,.55);backdrop-filter:blur(3px);}
html.temo-rp-shell .logout-modal{
  background:var(--trp-card);color:var(--trp-text);border:1px solid var(--trp-line);
  border-radius:22px;box-shadow:var(--trp-shadow);}
html.temo-rp-shell .logout-modal-icon{background:var(--trp-gold-soft);color:#9a6a14;border-radius:16px}
html.temo-rp-shell .logout-modal-title{font-family:var(--trp-head);color:var(--trp-green)}
html.temo-rp-shell[data-theme="dark"] .logout-modal-title{color:var(--trp-cream)}
html.temo-rp-shell .logout-modal-text{color:var(--trp-muted)}
html.temo-rp-shell .logout-modal-user{background:var(--trp-card-2);border:1px solid var(--trp-line);border-radius:14px}
html.temo-rp-shell .logout-user-avatar{background:var(--trp-gold);color:var(--trp-green);font-family:var(--trp-head);font-weight:800}
html.temo-rp-shell .logout-modal-btn{border-radius:12px;font-family:var(--trp-head);font-weight:800;padding:11px 18px}
html.temo-rp-shell .logout-modal-btn.cancel{background:var(--trp-card-2);color:var(--trp-text);border:1.5px solid var(--trp-line)}
html.temo-rp-shell .logout-modal-btn.confirm{background:var(--trp-danger);color:#fff;border:1.5px solid var(--trp-danger)}
@media (max-width:1100px){
  html.temo-rp-shell .main-content{margin-right:76px}
  html.temo-rp-shell .app-footer{margin-right:76px}
  html.temo-rp-shell .bottom-dock{width:76px;padding:12px 8px}
  html.temo-rp-shell .bottom-dock::before{content:"ت";font-size:1.3rem;padding:10px 4px}
  html.temo-rp-shell .bottom-dock::after{display:none}
  html.temo-rp-shell .bottom-dock .nav-item,
  html.temo-rp-shell .bottom-dock .nav-dropdown-toggle{justify-content:center;padding:10px 4px}
  html.temo-rp-shell .bottom-dock .nav-text{display:none}
  html.temo-rp-shell .bottom-dock .nav-caret{display:none}
  html.temo-rp-shell .bottom-dock .nav-dropdown-menu{padding:4px}
  html.temo-rp-shell .dock-user .user-info{display:none}
  html.temo-rp-shell .dock-logout-text{display:none}
  html.temo-rp-shell .dock-user-card{justify-content:center;padding:6px}
}
`;

  /* محتوى الصفحات: § = نطاق مساراتنا/صفحاتنا فقط */
  const PAGE_CSS = `
§{background:var(--trp-bg) !important;color:var(--trp-text);font-family:var(--trp-body)}
§ .wh-wrap,§ .tw-wrap,§ .st-spa-wrapper{max-width:1560px;margin-inline:auto;padding:18px 20px 28px}
§ h1,§ h2,§ h3,§ .wh-title,§ .tw-title,§ .st-title,§ .page-title,§ .section-title{
  font-family:var(--trp-head);color:var(--trp-green)}
§ .wh-head,§ .tw-head,§ .st-header{
  background:linear-gradient(135deg,var(--trp-green) 0%,var(--trp-green-2) 100%);
  color:var(--trp-cream);border:1px solid rgba(215,161,60,.5);border-radius:22px;
  box-shadow:var(--trp-shadow);padding:18px 22px;margin-bottom:16px}
§ .wh-head .wh-title,§ .tw-head .tw-title,§ .st-header .st-title{color:var(--trp-cream)}
§ .wh-sub,§ .tw-dir-hint,§ .st-badge{color:var(--trp-gold)}
§ .wh-ico,§ .tw-head .ico,§ .icon-wrap{
  background:rgba(215,161,60,.18);color:var(--trp-gold);border:1px solid rgba(215,161,60,.55);
  border-radius:16px;display:inline-flex;align-items:center;justify-content:center}
§ .wh-kind{background:var(--trp-gold);color:var(--trp-green);border-radius:999px;
  font-family:var(--trp-head);font-weight:800;padding:2px 12px}
§ .kpi-strip{display:flex;flex-wrap:wrap;gap:12px;margin-bottom:16px}
§ .kpi-chip,§ .wh-kpi,§ .tw-kpi{
  background:var(--trp-card);border:1px solid var(--trp-line);border-top:3px solid var(--trp-gold);
  border-radius:18px;box-shadow:var(--trp-shadow-sm);padding:14px 18px;color:var(--trp-text)}
§ .kpi-chip .v,§ .wh-kpi .v,§ .tw-kpi .v,§ .kpi-cur{
  font-family:var(--trp-head);font-weight:800;color:var(--trp-green)}
§ .kpi-chip .l,§ .wh-kpi .l,§ .tw-kpi .l{color:var(--trp-muted);font-weight:700}
§ .kpi-chip--alert{border-top-color:var(--trp-danger)}
§ .kpi-chip--revenue,§ .kpi-chip--ready,§ .kpi-chip--bal{border-top-color:var(--trp-ok)}
§ .kpi-chip--profit,§ .kpi-chip--comm{border-top-color:var(--trp-gold)}
§ .kpi-sep{display:none}
§ .wh-toolbar,§ .tw-card,§ .wh-card,§ .card,§ .panel{
  background:var(--trp-card);border:1px solid var(--trp-line);border-radius:20px;
  box-shadow:var(--trp-shadow-sm)}
§ .wh-toolbar{padding:14px 16px;margin-bottom:14px;display:flex;flex-wrap:wrap;gap:10px;align-items:center}
§ .tw-card,§ .wh-card{padding:18px;margin-bottom:16px}
§ .tw-card-title,§ .wh-card .v{font-family:var(--trp-head);font-weight:800;color:var(--trp-green)}
§ .wh-card-stat{color:var(--trp-muted)}
§ .wh-search,§ .wh-date-fld{position:relative}
§ .wh-search-ico{color:#9a6a14}
§ input,§ select,§ textarea,§ .form-input,§ .form-select,§ .form-textarea,
§ .elos-acc-filter-input,§ .elos-acc-filter-select,§ .wh-search input{
  background:var(--trp-field) !important;color:var(--trp-text) !important;
  border:1.5px solid var(--trp-line);border-radius:12px;font-family:var(--trp-body)}
§ input:focus,§ select:focus,§ textarea:focus{
  border-color:var(--trp-gold);outline:none;box-shadow:0 0 0 3px rgba(215,161,60,.25)}
§ input:disabled,§ select:disabled,§ textarea:disabled,§ button:disabled{
  opacity:.5;cursor:not-allowed;transform:none}
§ label,§ .form-label,§ .elos-acc-form-group label,§ .tw-field label,§ .fa-field label{
  font-family:var(--trp-head);font-weight:700;color:var(--trp-text)}
§ .required{color:var(--trp-danger)}
§ .hint,§ .fa-hint,§ .tw-defer-hint,§ .wh-count{color:var(--trp-muted)}
§ .btn,§ .elos-acc-btn,§ .fa-btn,§ .st-btn,§ .tw-top-btn,§ .tw-card-btns button,§ .win-btn{
  border-radius:12px;font-family:var(--trp-head);font-weight:700;
  transition:background .14s,border-color .14s,color .14s,transform .14s}
§ .btn:hover,§ .elos-acc-btn:hover,§ .fa-btn:hover,§ .st-btn:hover,§ .tw-top-btn:hover{transform:translateY(-1px)}
§ .btn-primary,§ .elos-acc-btn-primary,§ .fa-btn-primary,§ .st-btn-success,§ .primary{
  background:var(--trp-green) !important;color:var(--trp-cream) !important;border:1.5px solid var(--trp-green)}
§ .btn-primary:hover,§ .elos-acc-btn-primary:hover,§ .fa-btn-primary:hover{background:var(--trp-green-2) !important}
§ .btn-secondary,§ .elos-acc-btn-secondary,§ .fa-btn-secondary,§ .btn-sm{
  background:var(--trp-card);color:var(--trp-text);border:1.5px solid var(--trp-line)}
§ .btn-secondary:hover,§ .elos-acc-btn-secondary:hover,§ .fa-btn-secondary:hover{
  border-color:var(--trp-gold);background:var(--trp-gold-soft)}
§ .btn-success,§ .elos-acc-btn-success{background:var(--trp-ok) !important;color:#fff !important;border:1.5px solid var(--trp-ok)}
§ .btn-danger,§ .fa-btn-danger,§ .st-btn-danger{
  background:var(--trp-danger-bg);color:var(--trp-danger);border:1.5px solid var(--trp-danger-line)}
§ .st-back-btn,§ .st-filter-toggle{
  background:rgba(246,242,234,.1);color:var(--trp-cream);border:1.5px solid rgba(215,161,60,.5);
  border-radius:12px;font-family:var(--trp-head);font-weight:700}
§ .st-filter-toggle.active,§ .tw-dir .active,§ .rp-tabs .active{
  background:var(--trp-gold);color:var(--trp-green);border-color:var(--trp-gold)}
§ .rp-tabs{display:flex;gap:8px;flex-wrap:wrap}
§ .rp-tabs button{border-radius:12px;font-family:var(--trp-head);font-weight:700;
  background:var(--trp-card);color:var(--trp-muted);border:1.5px solid var(--trp-line);padding:9px 16px}
§ table,§ .wh-table,§ .elos-acc-table,§ .st-table{
  background:var(--trp-card);border:1px solid var(--trp-line);border-radius:16px;
  overflow:hidden;box-shadow:var(--trp-shadow-sm);border-collapse:separate;border-spacing:0}
§ thead th,§ .elos-acc-th{
  background:var(--trp-green) !important;color:var(--trp-cream) !important;
  font-family:var(--trp-head);font-weight:700;padding:12px 14px}
§ .elos-acc-th.sortable{cursor:pointer}
§ .elos-acc-th.sortable:hover{color:var(--trp-gold) !important}
§ tbody tr{transition:background .12s}
§ tbody tr:hover{background:var(--trp-card-2)}
§ td,§ th{border-color:var(--trp-line);padding:10px 14px}
§ .num,§ .loss{font-variant-numeric:tabular-nums;font-weight:700}
§ .loss{color:var(--trp-danger)}
§ .wh-table-wrap,§ .st-table-wrap,§ .elos-acc-table-container,§ .elos-acc-table-wrapper,
§ .elos-acc-movements-table-container,§ .table-container{
  background:var(--trp-card);border:1px solid var(--trp-line);border-radius:18px;
  box-shadow:var(--trp-shadow-sm);overflow:auto}
§ .wh-empty,§ .fa-empty,§ .tw-empty,§ .rp-empty,§ .empty-state{
  background:var(--trp-card-2);border:1.5px dashed var(--trp-line);border-radius:18px;
  color:var(--trp-muted);padding:34px 20px;text-align:center}
§ .wh-empty-ico{color:var(--trp-gold);font-size:2rem}
§ .wh-empty-title{font-family:var(--trp-head);font-weight:800;color:var(--trp-green)}
§ .wh-empty-hint{color:var(--trp-muted)}
§ .wh-skeleton,§ .skeleton{
  background:linear-gradient(100deg,var(--trp-line) 40%,var(--trp-card-2) 50%,var(--trp-line) 60%);
  background-size:200% 100%;animation:temo-rp-shimmer 1.4s linear infinite;border-radius:12px}
§ .st-loading,§ .loading{color:var(--trp-muted);font-family:var(--trp-head);font-weight:700}
§ .st-spinner,§ .spinner,§ .spin{
  border-color:var(--trp-line);border-top-color:var(--trp-gold);animation:temo-rp-spin .8s linear infinite}
§ .badge,§ .st-badge,§ .tw-def-badge,§ .branch-chip,§ .tw-log-chips span{
  background:var(--trp-gold-soft);color:#9a6a14;border-radius:999px;font-weight:800;padding:2px 11px}
§ .st-badge-progress{background:var(--trp-warn-bg);color:var(--trp-warn)}
§ .modal,§ .elos-acc-modal-overlay,§ .fa-overlay,§ .tw-modal,§ .st-modal-overlay{
  background:rgba(10,46,42,.55);backdrop-filter:blur(3px)}
§ .modal-content,§ .elos-acc-modal,§ .fa-modal,§ .tw-modal-box,§ .st-modal,§ .wh-modal .modal-content{
  background:var(--trp-card);color:var(--trp-text);border:1px solid var(--trp-line);
  border-radius:22px;box-shadow:var(--trp-shadow)}
§ .modal-header,§ .elos-acc-modal-header,§ .fa-modal-head,§ .tw-modal-head,§ .st-modal-header{
  border-bottom:1px solid var(--trp-line);background:transparent !important}
§ .modal-title,§ .elos-acc-modal-header h2,§ .fa-modal-head h2,§ .tw-modal-head h2,§ .st-modal-header h2{
  font-family:var(--trp-head);font-weight:800;color:var(--trp-green)}
§ .modal-body,§ .elos-acc-modal-body,§ .fa-modal-body,§ .tw-modal-body,§ .st-modal-body{color:var(--trp-text)}
§ .modal-footer,§ .elos-acc-modal-footer,§ .fa-modal-foot,§ .tw-modal-actions,§ .st-modal-footer,§ .modal-actions{
  border-top:1px solid var(--trp-line);background:transparent !important}
§ .close-btn,§ .elos-acc-modal-close,§ .fa-modal-close,§ .st-modal-close,§ .tw-modal .close{
  color:var(--trp-muted);border-radius:9px;background:transparent;border:0}
§ .close-btn:hover,§ .elos-acc-modal-close:hover,§ .fa-modal-close:hover,§ .st-modal-close:hover{
  background:var(--trp-danger-bg);color:var(--trp-danger)}
§ .form-group,§ .elos-acc-form-group,§ .tw-field,§ .fa-field{margin-bottom:14px}
§ .elos-acc-form-row,§ .tw-row2,§ .fa-row{display:flex;gap:14px;flex-wrap:wrap}
§ .elos-acc-barcode-info-row{
  background:var(--trp-card-2);border:1px solid var(--trp-line);border-radius:13px;padding:10px 14px}
§ .elos-acc-barcode-info-label{color:var(--trp-muted);font-weight:700}
§ .elos-acc-barcode-info-value{font-family:var(--trp-head);font-weight:800;color:var(--trp-green)}
§ .color-picker-wrapper{border:1.5px solid var(--trp-line);border-radius:12px;background:var(--trp-field)}
§ .color-preview{border-radius:9px;border:1px solid var(--trp-line)}
§ .wh-menu-list,§ .context-menu{
  background:var(--trp-card);border:1px solid var(--trp-line);border-radius:14px;box-shadow:var(--trp-shadow)}
§ .wh-menu-item,§ .context-menu-item,§ .wh-row-btn{border-radius:10px;color:var(--trp-text)}
§ .wh-menu-item:hover,§ .context-menu-item:hover,§ .wh-row-btn:hover{background:var(--trp-card-2)}
§ .wh-menu-item.danger,§ .context-menu-item.danger{color:var(--trp-danger)}
§ .wh-menu-sep{background:var(--trp-line);height:1px;margin:5px 8px}
§ .led-pager{display:flex;align-items:center;gap:12px;flex-wrap:wrap;margin-top:14px}
§ .led-pager-controls button,§ .elos-acc-page-btn{
  background:var(--trp-card);color:var(--trp-text);border:1.5px solid var(--trp-line);
  border-radius:11px;font-family:var(--trp-head);font-weight:700;padding:7px 14px}
§ .led-pager-controls button:hover:not(:disabled),§ .elos-acc-page-btn:hover{border-color:var(--trp-gold);background:var(--trp-gold-soft)}
§ .led-pager-info{color:var(--trp-muted);font-weight:700}
§ .led-fold{border:1px solid var(--trp-line);border-radius:16px;background:var(--trp-card-2)}
§ .led-fold-body{border-top:1px solid var(--trp-line)}
§ .led-rank{background:var(--trp-gold-soft);color:#9a6a14;border-radius:999px;font-weight:800}
§ .led-rank-name{font-family:var(--trp-head);font-weight:700}
§ .tw-wallets,§ .tw-grid{display:grid;gap:14px}
§ .tw-quick button,§ .tw-comm-mode button,§ .tw-presets button,§ .tw-help-btn{
  border-radius:11px;font-family:var(--trp-head);font-weight:700;
  background:var(--trp-card-2);color:var(--trp-text);border:1.5px solid var(--trp-line)}
§ .tw-quick button.active,§ .tw-comm-mode button.active,§ .tw-presets button.active{
  background:var(--trp-green);color:var(--trp-cream);border-color:var(--trp-gold)}
§ .tw-dir-hint{background:var(--trp-gold-soft) !important;border:1px solid var(--trp-gold);
  border-radius:14px;padding:11px 14px;color:var(--trp-text)}
§ .kbd-hint{background:var(--trp-card);color:var(--trp-green);border:1px solid var(--trp-line);
  border-bottom-width:2px;border-radius:7px;font-weight:700;padding:1px 7px}
§ .tw-log{color:var(--trp-text)}
§ .sc-sec{border:1px solid var(--trp-line);border-radius:16px;background:var(--trp-card-2);padding:14px}
§ .sc-row{display:flex;justify-content:space-between;gap:12px;padding:7px 0;border-bottom:1px dashed var(--trp-line)}
§ .sc-row:last-child{border-bottom:0}
§ .rp-foot{border-top:1px solid var(--trp-line);color:var(--trp-muted)}
§ .st-float-item{
  background:var(--trp-green);color:var(--trp-cream);border:1px solid rgba(215,161,60,.55);
  border-radius:16px;box-shadow:var(--trp-shadow);padding:12px 16px}
§ .st-float-value{font-family:var(--trp-head);font-weight:800;color:var(--trp-gold)}
§ .st-float-label{color:rgba(246,242,234,.8);font-weight:700}
§ .counting-view,§ .list-view{animation:temo-rp-rise .3s ease both}
§ .titlebar{background:var(--trp-green);color:var(--trp-cream);border-bottom:2px solid var(--trp-gold);
  font-family:var(--trp-head)}
§ .titlebar .close{color:var(--trp-cream);border-radius:8px}
§ .titlebar .close:hover{background:#b3402f;color:#fff}
§ .lead{font-family:var(--trp-head);font-weight:800;color:var(--trp-green)}
§ .info .row,§ .warn,§ .remaining,§ .status,§ .support,§ .note{color:var(--trp-muted)}
§ .warn{background:var(--trp-warn-bg);border:1px solid var(--trp-gold);border-radius:14px;padding:12px 16px;color:var(--trp-warn)}
§ .info .k{color:var(--trp-muted);font-weight:700}
§ .info .v{font-family:var(--trp-head);font-weight:800;color:var(--trp-text)}
§ .toast{background:var(--trp-card);color:var(--trp-text);border:1px solid var(--trp-line);
  border-inline-start:5px solid var(--trp-green-3);border-radius:16px;box-shadow:var(--trp-shadow)}
§ .toast.success{border-inline-start-color:var(--trp-ok)}
§ .toast.error{border-inline-start-color:var(--trp-danger)}
§ .toast.warning{border-inline-start-color:var(--trp-gold)}
@media (max-width:900px){
  § .wh-wrap,§ .tw-wrap,§ .st-spa-wrapper{padding:12px 10px 22px}
  § .wh-head,§ .tw-head,§ .st-header{padding:14px;border-radius:18px}
  § .kpi-chip,§ .wh-kpi,§ .tw-kpi{flex:1 1 140px}
}
`;
  const PAGE_SCOPES = [':is(html.temo-rp-page body,'
    + 'html.temo-rp-shell.temo-rp-route-on #page-container)'];
  const DARK_HEADINGS = `
§ h1,§ h2,§ h3,§ .wh-title,§ .tw-title,§ .st-title,§ .page-title,
§ .modal-title,§ .wh-empty-title,§ .tw-card-title,§ .lead,
§ .kpi-chip .v,§ .wh-kpi .v,§ .tw-kpi .v,§ .elos-acc-barcode-info-value{color:var(--trp-cream)}
§ .wh-head .wh-title,§ .tw-head .tw-title,§ .st-header .st-title{color:var(--trp-cream)}
§ .badge,§ .st-badge,§ .tw-def-badge,§ .branch-chip{color:var(--trp-gold)}
`;
  const DARK_SCOPES = [':is(html.temo-rp-page[data-theme="dark"] body,'
    + 'html.temo-rp-shell.temo-rp-route-on[data-theme="dark"] #page-container)'];
  const PAGE_ALL = PAGE_CSS.split('§').join(PAGE_SCOPES.join(','))
    + DARK_HEADINGS.split('§').join(DARK_SCOPES.join(','));
  const CSS = FONT_FACES + TOKENS + PAGE_ALL;
  const FULL_SHELL_CSS = FONT_FACES + TOKENS + SHELL_CSS + PAGE_ALL;

  /* أيقونات SVG خاصة بنا مكان إيموجي العرض الثابت فقط */
  const ICONS = {
    box: '<path d="M12 3l9 5v8l-9 5-9-5V8l9-5z"/><path d="M3 8l9 5 9-5M12 13v8"/>',
    chart: '<path d="M4 20V10M10 20V4M16 20v-8M22 20H2"/>',
    swap: '<path d="M7 4L3 8l4 4M3 8h14M17 12l4 4-4 4M21 16H7"/>',
    clip: '<rect x="5" y="4" width="14" height="17" rx="2"/><path d="M9 4a3 3 0 0 1 6 0M9 12l2 2 4-4"/>',
    trash: '<path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v6M14 11v6"/>',
    tag: '<path d="M3 12V4a1 1 0 0 1 1-1h8l9 9-8 8-9-9z"/><circle cx="8" cy="8" r="1.6"/>',
    warn: '<path d="M12 3L2.5 20h19L12 3z"/><path d="M12 10v4.5M12 17.5v.5"/>',
    archive: '<rect x="3" y="4" width="18" height="5" rx="1.5"/><path d="M5 9v10a1.5 1.5 0 0 0 1.5 1.5h11A1.5 1.5 0 0 0 19 19V9M10 13h4"/>',
  };
  function iconSpan(name) {
    const span = document.createElement('span');
    span.setAttribute('aria-hidden', 'true');
    span.style.cssText = 'display:inline-flex;align-items:center;justify-content:center';
    span.innerHTML = '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" '
      + 'stroke="currentColor" stroke-width="1.8" stroke-linecap="round" '
      + 'stroke-linejoin="round">' + (ICONS[name] || ICONS.tag) + '</svg>';
    return span;
  }
  function swapIcons(root) {
    const map = [
      ['.wh-ico', 'box'], ['.tw-head .ico', 'swap'], ['.icon-wrap', 'warn'],
      ['.wh-empty-ico', 'archive'],
    ];
    map.forEach(([sel, name]) => {
      root.querySelectorAll(sel).forEach((node) => {
        if (node.querySelector('svg')) return;
        const text = node.textContent.trim();
        if (!text || text.length > 3) return;
        node.textContent = '';
        node.appendChild(iconSpan(name));
      });
    });
  }

  function injectStyle(css, id) {
    if (document.querySelector('style.' + id)) return;
    const style = document.createElement('style');
    style.className = id;
    style.textContent = css;
    (document.head || document.documentElement).appendChild(style);
  }

  function applyPage() {
    document.documentElement.classList.add('temo-rp-page');
    injectStyle(CSS, 'trp-remaining-pages-style');
    swapIcons(document);
  }

  /* الشِل: الشكل يعمل فقط ومسار من مسارات الفجوة نشط، ويزول فور مغادرته.
     المراقبة على كلاسات التنقل وحدها — لا حدث نقر ولا منطق جديد. */
  function applyShell() {
    injectStyle(FULL_SHELL_CSS, 'trp-remaining-pages-style');
    const sync = () => {
      const actives = Array.from(
        document.querySelectorAll('#app-dock .nav-item.active[data-route]'));
      const active = actives.filter((el) => el.getAttribute('data-route') !== 'home').pop()
        || actives[0];
      const hash = (window.location.hash || '').replace(/^#\/?/, '').split(/[/?]/)[0];
      const route = hash || (active ? active.getAttribute('data-route') : '');
      const on = ROUTES.includes(route);
      document.documentElement.classList.toggle('temo-rp-shell', on);
      document.documentElement.classList.toggle('temo-rp-route-on', on);
      if (on) document.documentElement.setAttribute('data-temo-rp-route', route);
    };
    sync();
    if (typeof MutationObserver !== 'undefined') {
      const dock = document.getElementById('app-dock');
      if (dock) {
        new MutationObserver(sync).observe(dock, {
          attributes: true, attributeFilter: ['class'], subtree: true,
        });
      }
      const pc = document.getElementById('page-container');
      if (pc) new MutationObserver(sync).observe(pc, { childList: true });
    }
  }

  function apply() {
    if (document.getElementById('app-dock')) applyShell();
    else applyPage();
  }

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = { INVENTORY, ROUTES, PAGE_FILES, CSS, FULL_SHELL_CSS, SHELL_CSS };
  }
  if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', apply);
    } else {
      apply();
    }
  }
})();
