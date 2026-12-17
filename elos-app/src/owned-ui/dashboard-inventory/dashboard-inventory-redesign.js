'use strict';
/* إعادة تصميم الرئيسية + المخزون/المنتجات — طبقة عرض مملوكة تُحقن من
   main.js وقت تقديم /app.html و/inventory.html فقط؛ ملفات البائع على
   القرص لا تُلمس (app.html + pages/home.html + inventory.html/.js).
   · في الشِل: لا تعمل إلا ومسار home أو inventory أو storage-devices
     نشط؛ عندها يتحول شريط التنقل السفلي القائم نفسه إلى شريط جانبي
     أيمن بهوية تيمو، وتُلبس الرئيسية (fragment داخل الشِل) الهوية،
     ويعود كل شيء كما كان فور مغادرة المسارات الثلاثة — POS وبقية
     الشاشات كما هي (طبقة POS المشروطة بمسارها لا تتداخل).
   · في inventory.html (المخزن الرئيسي والتخزيني بنفس الملف): تُلبس
     نفس عقد DOM الهوية — جدول/فلاتر/تحديد/مجمّع بالصنف وكل المودالات.
   لا حذف/استبدال عقد ولا إعادة تسمية معرّف ولا معالج جديد ولا شبكة
   ولا تخزين ولا مساس بصلاحية أو inline display — المخفي بالصلاحية
   أو بالحالة يبقى مخفيًا بنفس آليته. الأصوات القائمة (SoundFX في
   shared.js + playSound في inventory.html) والتنبيهات (showToast)
   لا تُمس ولا يُضاف صوت. */
(function () {
  /* جرد معرّفات pages/home.html كاملًا بترتيب DOM — عقد التكافؤ. */
  const HOME_IDS = [
    'heroStrip', 'refreshBtn', 'salesStatLabel', 'todaySales',
    'salesDelta', 'salesMeta', 'profitStatLabel', 'todayProfit',
    'profitDelta', 'safeBalance', 'todayNetFlow', 'netFlowDelta',
    'netFlowMeta', 'bdOverlay', 'bdTitle', 'bdPeriod',
    'bdBody', 'bdTotal', 'priorityAlertsZone', 'priorityAlertsList',
    'homeFollowZone', 'kpiDebts', 'kpiShortages', 'repairsKpiZone',
    'kpiRepairsToday', 'kpiRepairsReady', 'kpiRepairsOverdue', 'topClientsCard',
    'topClientsList', 'chartCardSales', 'chartBodySales', 'salesChart',
    'chartCardCashflow', 'chartBodyCashflow', 'cashflowChart', 'tab-sales',
    'recentSales', 'tab-purchases', 'recentPurchases', 'tab-repairs',
    'recentRepairs', 'tab-transfers', 'recentTransfers', 'tab-transactions',
    'recentTransactions', 'totalDevices', 'totalAccessories', 'totalRepairParts',
    'totalClients', 'pendingPayments', 'todayPurchases', 'purchasesStatLabel',
  ];
  /* جرد معرّفات inventory.html الثابتة بترتيب DOM (189) — عقد التكافؤ.
     dirOk/dirCsv داخل قالب تقرير الاستيراد الديناميكي في نفس الملف. */
  const INVENTORY_IDS = [
    'whPageName', 'whStorageTag', 'whPageSub', 'openAddModal',
    'invBranchSearchHost', 'invToolsMenu', 'kCost', 'kAsk',
    'kCount', 'qText', 'qImei', 'fType',
    'fRam', 'fCondition', 'fStatus', 'btnFilter',
    'btnReset', 'btnShowAll', 'resCount', 'devBulkbar',
    'deviceSelectionCount', 'btnBulkTransferDevices', 'btnAveragePrices', 'btnPrintBarcodesDevices',
    'btnExportExcelDevices', 'btnPrintSkuLabels', 'btnWhatsAppSelectedDevices', 'btnArchiveSelectedDevices',
    'btnDeleteSelectedDevices', 'invViewToggle', 'skuGroupsView', 'devicesTableContainer',
    'selectAllDevices', 'rows', 'paginationControls', 'prevPage',
    'pageInfo', 'pageNumbers', 'nextPage', 'pageJump',
    'viewAllBtn', 'empty', 'trackModal', 'trackImei',
    'btnTrack', 'trackResult', 'addModal', 'addType',
    'customTypeField', 'addCustomType', 'addModel', 'modelSuggestions',
    'addStorage', 'addStorageCustom', 'addRamField', 'addRam',
    'addColor', 'addCondition', 'addBatteryField', 'addBattery',
    'addCyclesField', 'addCycles', 'addBox', 'addSourceType',
    'customerSourceField', 'addCustomerSource', 'supplierSourceField', 'addSupplierSource',
    'customSourceField', 'addCustomSource', 'addImei1', 'addImei2',
    'addBarcodeManualField', 'addBarcode', 'addCost', 'addPrice',
    'addWholesale', 'addNtraTax', 'addLocation', 'addLocationList',
    'addNotes', 'btnConfirmAdd', 'btnCancelAdd', 'sellModal',
    'sellPrice', 'sellName', 'sellPhone', 'btnConfirmSell',
    'btnCancelSell', 'editModal', 'editDeviceId', 'editType',
    'editModel', 'editStorage', 'editStorageCustom', 'editRamField',
    'editRam', 'editColor', 'editColorList', 'editCondition',
    'editBatteryField', 'editBattery', 'editCyclesField', 'editCycles',
    'editBox', 'editSourceType', 'editSource', 'editImei1',
    'editImei2', 'editBarcode', 'editBarcodeHint', 'editCost',
    'editNtraTax', 'editPrice', 'editWholesale', 'editLocation',
    'editLocationList', 'editNotes', 'btnConfirmEdit', 'btnCancelEdit',
    'detailModal', 'btnCloseDetail', 'detailContent', 'contextMenu',
    'dirOk', 'dirCsv', 'deviceBulkTransferModal', 'deviceTransferFromWarehouse',
    'deviceTransferItemsCount', 'deviceTransferTargetWarehouse', 'deviceTransferItemsList', 'deviceTransferNotes',
    'btnExecuteDeviceTransfer', 'averagePricesModal', 'avgDevicesCount', 'avgDevicesList',
    'avgTotalCost', 'avgMinCost', 'avgMaxCost', 'avgAvgCost',
    'avgTotalPrice', 'avgMinPrice', 'avgMaxPrice', 'avgAvgPrice',
    'avgApplyCost', 'avgApplyPrice', 'avgExpectedProfit', 'btnApplyAveragePrices',
    'deviceImportModal', 'deviceImportFile', 'deviceSelectedFileInfo', 'deviceSelectedFileName',
    'executeDeviceImportBtn', 'bulkAddModal', 'bulkSharedHint', 'bulkSharedToggle',
    'bulkType', 'bulkCustomTypeField', 'bulkCustomType', 'bulkModel',
    'bulkStorage', 'bulkRamField', 'bulkRam', 'bulkBatteryField',
    'bulkBattery', 'bulkCyclesField', 'bulkCycles', 'bulkCondition',
    'bulkBox', 'bulkCost', 'bulkPrice', 'bulkWholesale',
    'bulkLocation', 'bulkLocationList', 'bulkQtyNoImei', 'bulkWarehouse',
    'bulkSource', 'bulkCustomSourceField', 'bulkCustomSource', 'bulkQuickInput',
    'bulkMixedMode', 'bulkApplyColor', 'bulkListChip', 'bulkDevicesBody',
    'bulkListEmpty', 'bulkColorList', 'bulkDeviceCount', 'bulkTotalCost',
    'bulkSaveCount',
  ];
  /* جرد معرّفات app.html (الشِل) — لا يُبدَّل منها شيء. */
  const SHELL_IDS = [
    'titlebarCompanyName', 'titlebarPageTitle', 'titlebarMinimize', 'titlebarMaximize',
    'titlebarClose', 'logoutModal', 'logoutUserAvatar', 'logoutUserName',
    'sidebarLogo', 'companyLogoImg', 'companyLogoFallback', 'companyNameDisplay',
    'greetingMessage', 'pageIcon', 'pageTitle', 'branchScopeWrap',
    'branchScopeSelect', 'branchSyncNowBtn', 'posActions', 'btnPosFullscreen',
    'fullscreenIcon', 'fullscreenText', 'btnPosPurchase', 'btnPosTradeIn',
    'btnPosReturn', 'btnPosReceive', 'btnPosBarcode', 'currentDate',
    'currentTime', 'themeToggleBtn', 'themeIcon', 'themeText',
    'page-container', 'app-dock', 'inventoryDropdown', 'salesDropdown',
    'purchasesDropdown', 'accountsDropdown', 'adminDropdown', 'toolsDropdown',
    'userAvatar', 'userName', 'userRole', 'connectionStatus',
    'connectionText', 'dbStatus', 'appVersion', 'footerDate',
    'footerUser', 'pageLoader', 'progressBar',
  ];
  const HOME_MODAL_IDS = ['bdOverlay'];
  const INVENTORY_MODAL_IDS = [
    'trackModal', 'addModal', 'sellModal', 'editModal', 'detailModal',
    'deviceBulkTransferModal', 'averagePricesModal', 'deviceImportModal',
    'bulkAddModal',
  ];
  /* أسطح ديناميكية يبنيها inventory.js/shared.js/branch-search وقت التشغيل. */
  const DYNAMIC_IDS = [
    'contextMenu', 'sellOptionsModalContainer', 'sellOptionsModal',
    'addToCartBtn', 'cancelSellBtn', 'waShareModalContainer',
    'waShareClient', 'waSharePhone', 'waShareSuggest', 'waShareMsg',
    'waShareLen', 'waShareCancel', 'waShareSend', 'deviceImportReport',
    'toast-container', 'loading-spinner',
  ];
  const SHELL_ROUTES = ['home', 'inventory', 'storage-devices'];

  const FONT_FACES = [400, 500, 700, 800, 900].map((w) =>
    '@font-face{font-family:\'Tajawal\';font-style:normal;font-weight:' + w
    + ';font-display:swap;src:url(\'app://elos/assets/fonts/tajawal-arabic-'
    + w + '.woff2\') format(\'woff2\');}'
    + '@font-face{font-family:\'Tajawal\';font-style:normal;font-weight:' + w
    + ';font-display:swap;src:url(\'app://elos/assets/fonts/tajawal-latin-'
    + w + '.woff2\') format(\'woff2\');unicode-range:U+0000-00FF,U+2000-206F;}'
  ).join('\n');

  const TOKENS = `
html.temo-di-shell, html.temo-inv-redesign{
  --tdi-green:#0a2e2a; --tdi-green-2:#0e3d37; --tdi-green-3:#14524a;
  --tdi-cream:#f6f2ea; --tdi-gold:#d7a13c; --tdi-gold-soft:#f3e3bd;
  --tdi-bg:#f6f2ea; --tdi-card:#ffffff; --tdi-card-2:#fbf8f1;
  --tdi-text:#17302b; --tdi-muted:#687a72; --tdi-line:#e4ddd0;
  --tdi-field:#fdfbf7; --tdi-danger:#9b2c24; --tdi-danger-bg:#fdf0ee;
  --tdi-danger-line:#ecc3bd; --tdi-ok:#176b4d; --tdi-ok-bg:#eaf5ef;
  --tdi-ok-line:#bfe0cf; --tdi-shadow:0 14px 34px rgba(10,46,42,.13),0 2px 8px rgba(10,46,42,.07);
  --tdi-body:'Tajawal','Segoe UI',system-ui,sans-serif;
  --tdi-head:'Noto Kufi Arabic','Tajawal','Segoe UI',system-ui,sans-serif;
}
html.temo-di-shell[data-theme="dark"], html.temo-inv-redesign[data-theme="dark"]{
  --tdi-bg:#071512; --tdi-card:#10241f; --tdi-card-2:#0c1d19;
  --tdi-text:#f1ead9; --tdi-muted:#a7b8ae; --tdi-line:#29463e;
  --tdi-field:#0a1a16; --tdi-danger:#f0b3ab; --tdi-danger-bg:#3a1d1a;
  --tdi-danger-line:#6b3730; --tdi-ok:#9fd8bb; --tdi-ok-bg:#143327;
  --tdi-ok-line:#2c5c46; --tdi-shadow:0 14px 34px rgba(0,0,0,.45),0 2px 8px rgba(0,0,0,.3);
}
`;

  /* ── الشِل أثناء الرئيسية/المخزون فقط: الشريط السفلي القائم يصير أيمن ── */
  const SHELL_CSS = FONT_FACES + TOKENS + `
html.temo-di-shell body{font-family:var(--tdi-body);background:var(--tdi-bg);color:var(--tdi-text)}
html.temo-di-shell body::before{display:none}
html.temo-di-shell .custom-titlebar{
  background:var(--tdi-green);color:var(--tdi-cream);
  border-bottom:2px solid var(--tdi-gold);font-family:var(--tdi-head);
}
html.temo-di-shell .titlebar-company,html.temo-di-shell .titlebar-page-title{color:var(--tdi-cream)}
html.temo-di-shell .titlebar-btn{color:var(--tdi-cream);border-radius:8px}
html.temo-di-shell .titlebar-btn:hover{background:rgba(246,242,234,.14)}
html.temo-di-shell .titlebar-btn.close:hover{background:#b3402f;color:#fff}
html.temo-di-shell .main-content{margin-right:218px;background:var(--tdi-bg)}
html.temo-di-shell body.fullscreen-mode .main-content{margin-right:0}
html.temo-di-shell body.fullscreen-mode .bottom-dock{display:none !important}

/* الشريط الجانبي الأيمن: نفس عقد #app-dock، موضع وشكل جديدان فقط */
html.temo-di-shell .bottom-dock{
  position:fixed;top:44px;right:0;bottom:0;width:218px;z-index:400;
  display:flex;flex-direction:column;align-items:stretch;justify-content:flex-start;
  gap:0;padding:14px 12px 12px;overflow-y:auto;overflow-x:hidden;
  background:linear-gradient(180deg,var(--tdi-green) 0%,#082420 100%);
  border-top:0;border-left:1px solid rgba(215,161,60,.35);
  box-shadow:-8px 0 26px rgba(10,46,42,.22);color:var(--tdi-cream);
  scrollbar-width:thin;scrollbar-color:rgba(215,161,60,.55) transparent;
}
html.temo-di-shell .bottom-dock::before{
  order:-2;content:"ت  تيمو";display:flex;align-items:center;justify-content:center;
  margin:2px 4px 4px;padding:12px 8px;border-radius:16px;
  border:1px solid rgba(215,161,60,.55);background:rgba(246,242,234,.06);
  color:var(--tdi-cream);font-family:var(--tdi-head);font-size:1.25rem;font-weight:800;
  letter-spacing:.02em;box-shadow:inset 0 0 0 3px rgba(215,161,60,.10);
}
html.temo-di-shell .bottom-dock::after{
  order:-1;content:"الرئيسية";display:block;text-align:center;margin:0 0 12px;
  color:var(--tdi-gold);font-family:var(--tdi-head);font-size:.78rem;font-weight:700;
  letter-spacing:.14em;
}
html.temo-di-shell .dock-nav{
  flex:1 1 auto;display:flex;flex-direction:column;align-items:stretch;
  justify-content:flex-start;gap:3px;min-width:0;overflow:visible;
}
html.temo-di-shell .dock-sep{width:auto;height:1px;margin:8px 6px;background:rgba(246,242,234,.16)}
html.temo-di-shell .bottom-dock .nav-item,
html.temo-di-shell .bottom-dock .nav-dropdown-toggle{
  flex-direction:row;align-items:center;justify-content:flex-start;gap:11px;
  width:100%;min-width:0;padding:10px 12px;border-radius:13px;
  color:rgba(246,242,234,.82) !important;border:1px solid transparent;
  background:transparent !important;
  font-family:var(--tdi-head);font-size:.92rem;font-weight:700;text-align:right;
  transition:background .14s,color .14s,border-color .14s;
}
html.temo-di-shell .bottom-dock .nav-item:hover,
html.temo-di-shell .bottom-dock .nav-dropdown-toggle:hover{
  background:rgba(246,242,234,.09) !important;color:var(--tdi-cream) !important;
  border-color:rgba(215,161,60,.35) !important;
}
html.temo-di-shell .bottom-dock .nav-item.active{
  background:var(--tdi-cream) !important;color:var(--tdi-green) !important;
  border-color:var(--tdi-gold) !important;
  box-shadow:inset -4px 0 0 var(--tdi-gold),0 8px 18px rgba(0,0,0,.22);
}
html.temo-di-shell .bottom-dock .nav-dropdown.open > .nav-dropdown-toggle,
html.temo-di-shell .bottom-dock .nav-dropdown:has(.nav-item.active) > .nav-dropdown-toggle{
  background:rgba(215,161,60,.16);color:var(--tdi-gold);border-color:rgba(215,161,60,.45);
}
html.temo-di-shell .bottom-dock .nav-icon{width:22px;height:22px;flex:none;font-size:20px}
html.temo-di-shell .bottom-dock .nav-icon svg{width:22px;height:22px}
html.temo-di-shell .bottom-dock .nav-text{flex:1;font-size:.92rem;line-height:1.35;white-space:normal}
html.temo-di-shell .bottom-dock .nav-caret{
  position:static;width:14px;height:14px;flex:none;opacity:.65;
  transform:rotate(90deg);transition:transform .16s,opacity .16s;
}
html.temo-di-shell .bottom-dock .nav-dropdown.open .nav-caret{opacity:1;color:var(--tdi-gold);transform:rotate(-90deg)}
html.temo-di-shell .bottom-dock .nav-dropdown{position:relative;margin:0}
/* قوائم الأقسام: تنسدل داخل الشريط تحت عنوانها (تبويبات فرعية) */
html.temo-di-shell .bottom-dock .nav-dropdown-menu{
  position:static;transform:none;min-width:0;width:100%;margin:3px 0 6px;
  padding:6px;background:rgba(246,242,234,.06);
  border:1px solid rgba(215,161,60,.28);border-radius:14px;box-shadow:none;
  flex-direction:column;gap:2px;
}
html.temo-di-shell .bottom-dock .nav-dropdown-menu::after{display:none}
html.temo-di-shell .bottom-dock .nav-dropdown-menu .nav-item{
  padding:8px 10px;font-size:.86rem;border-radius:10px;
}
html.temo-di-shell .bottom-dock .nav-dropdown-menu .nav-icon{width:18px;height:18px}
html.temo-di-shell .bottom-dock .nav-dropdown-menu .nav-icon svg{width:18px;height:18px}
html.temo-di-shell .bottom-dock .nav-dropdown-menu .nav-text{font-size:.86rem}
html.temo-di-shell .bottom-dock .nav-subflyout-menu{
  position:static;display:flex;min-width:0;margin:2px 0 4px;padding:4px 14px 4px 4px;
  background:transparent;border:0;box-shadow:none;flex-direction:column;gap:2px;
}
html.temo-di-shell .bottom-dock .nav-sub-caret{display:none}
/* المستخدم + الخروج أسفل الشريط */
html.temo-di-shell .dock-user{
  position:static;transform:none;flex:none;display:flex;flex-direction:column;
  align-items:stretch;gap:8px;margin-top:14px;padding-top:12px;
  border-top:1px solid rgba(246,242,234,.16);
}
html.temo-di-shell .dock-user-card{
  padding:9px 11px;background:rgba(246,242,234,.07);
  border:1px solid rgba(215,161,60,.35);border-radius:14px;
}
html.temo-di-shell .dock-user .user-avatar{
  width:38px;height:38px;border-radius:12px;background:var(--tdi-gold);color:var(--tdi-green);
  font-family:var(--tdi-head);font-weight:800;
}
html.temo-di-shell .dock-user .user-info{display:flex}
html.temo-di-shell .dock-user .user-name{color:var(--tdi-cream);font-family:var(--tdi-head)}
html.temo-di-shell .dock-user .user-role{color:var(--tdi-gold)}
html.temo-di-shell .dock-logout{
  height:42px;border-radius:13px;background:rgba(179,64,47,.16);
  border:1px solid rgba(240,179,171,.4);color:#f3c1ba !important;
  font-family:var(--tdi-head);font-weight:800;
}
html.temo-di-shell .dock-logout:hover{background:rgba(179,64,47,.3);color:#fff !important;transform:none}
html.temo-di-shell .dock-logout-text{display:inline}

/* هيدر الشِل أثناء POS: شعار/محل/فرع + عنوان + بحث قائم + إجراءات */
html.temo-di-shell .top-header{
  background:var(--tdi-card) !important;border-bottom:1px solid var(--tdi-line) !important;
  box-shadow:0 4px 16px rgba(10,46,42,.06);padding:6px 14px;gap:10px;
  height:auto;min-height:var(--header-height,64px);flex-wrap:wrap;
}
html.temo-di-shell .header-brand-group{flex:none;gap:9px}
html.temo-di-shell .header-brand-text{max-width:150px}
html.temo-di-shell .header-brand-text span{display:none}
html.temo-di-shell .header-brand-group .page-title{white-space:nowrap}
html.temo-di-shell .header-actions{flex-wrap:wrap;justify-content:flex-end;row-gap:6px}
html.temo-di-shell .pos-actions{flex-wrap:wrap}
html.temo-di-shell .pos-btn,html.temo-di-shell .header-btn{
  padding:6px 8px;font-size:.82rem;white-space:nowrap;
}
html.temo-di-shell .time-display .time-date{display:none}
html.temo-di-shell .header-btn kbd{display:none}
html.temo-di-shell .header-logo{width:38px;height:38px}
html.temo-di-shell .header-logo{
  width:44px;height:44px;border-radius:14px;background:var(--tdi-green);
  border:1px solid rgba(215,161,60,.6);
}
html.temo-di-shell .header-brand-text h1{
  color:var(--tdi-text);font-family:var(--tdi-head);font-size:1.05rem;
}
html.temo-di-shell .header-brand-text span{color:#9a6a14;font-weight:700}
html.temo-di-shell[data-theme="dark"] .header-brand-text span{color:var(--tdi-gold)}
html.temo-di-shell .header-brand-sep{background:var(--tdi-line)}
html.temo-di-shell .header-brand-group .page-title h1{
  color:var(--tdi-green);font-family:var(--tdi-head);font-size:1.15rem;font-weight:800;
}
html.temo-di-shell[data-theme="dark"] .header-brand-group .page-title h1{color:var(--tdi-cream)}
html.temo-di-shell .page-title-icon{color:var(--tdi-gold)}
html.temo-di-shell #branchScopeSelect{
  background:var(--tdi-field);color:var(--tdi-text);border:1.5px solid var(--tdi-line);
  border-radius:11px;padding:7px 10px;font-family:var(--tdi-body);font-weight:700;
}
html.temo-di-shell .branch-sync-btn{
  background:var(--tdi-card-2);color:var(--tdi-green);border:1.5px solid var(--tdi-line);
  border-radius:11px;
}
html.temo-di-shell[data-theme="dark"] .branch-sync-btn{color:var(--tdi-gold)}
html.temo-di-shell .header-actions{gap:8px}
html.temo-di-shell .pos-actions{gap:7px}
html.temo-di-shell .pos-btn,html.temo-di-shell .header-btn{
  background:var(--tdi-card-2);color:var(--tdi-text);
  border:1.5px solid var(--tdi-line);border-radius:12px;
  font-family:var(--tdi-head);font-weight:700;
  transition:border-color .14s,background .14s,color .14s;
}
html.temo-di-shell .pos-btn:hover,html.temo-di-shell .header-btn:hover{
  border-color:var(--tdi-gold);background:var(--tdi-gold-soft);color:var(--tdi-green);
}
html.temo-di-shell[data-theme="dark"] .pos-btn:hover,
html.temo-di-shell[data-theme="dark"] .header-btn:hover{background:rgba(215,161,60,.16);color:var(--tdi-gold)}
html.temo-di-shell .pos-btn.fullscreen.active{
  background:var(--tdi-green);border-color:var(--tdi-green);color:var(--tdi-cream);
}
html.temo-di-shell .header-btn.danger{color:var(--tdi-danger);border-color:var(--tdi-danger-line)}
html.temo-di-shell .pos-btn:disabled,html.temo-di-shell .header-btn:disabled{
  opacity:.5;cursor:not-allowed;
}
html.temo-di-shell .time-display{color:var(--tdi-muted);font-weight:700}
html.temo-di-shell .time-icon{color:#9a6a14}
html.temo-di-shell #page-container{background:var(--tdi-bg)}
html.temo-di-shell .app-footer{
  background:var(--tdi-card);border-top:1px solid var(--tdi-line);color:var(--tdi-muted);
}
html.temo-di-shell button:focus-visible,html.temo-di-shell a:focus-visible,
html.temo-di-shell select:focus-visible{
  outline:3px solid rgba(215,161,60,.65);outline-offset:2px;
}
@media (max-width:1100px){
  html.temo-di-shell .main-content{margin-right:76px}
  html.temo-di-shell .bottom-dock{width:76px;padding:12px 8px}
  html.temo-di-shell .bottom-dock::before{content:"ت";font-size:1.3rem;padding:10px 4px}
  html.temo-di-shell .bottom-dock::after{display:none}
  html.temo-di-shell .bottom-dock .nav-item,
  html.temo-di-shell .bottom-dock .nav-dropdown-toggle{justify-content:center;padding:10px 4px}
  html.temo-di-shell .bottom-dock .nav-text{display:none}
  html.temo-di-shell .bottom-dock .nav-caret{display:none}
  html.temo-di-shell .bottom-dock .nav-dropdown-menu{padding:4px}
  html.temo-di-shell .dock-user .user-info{display:none}
  html.temo-di-shell .dock-logout-text{display:none}
  html.temo-di-shell .dock-user-card{justify-content:center;padding:6px}
}
@media (prefers-reduced-motion:reduce){
  html.temo-di-shell *,html.temo-di-shell *::before,html.temo-di-shell *::after{
    animation-duration:.01ms !important;animation-iteration-count:1 !important;
    transition-duration:.01ms !important;scroll-behavior:auto !important;
  }
}

html.temo-di-shell-inventory .bottom-dock::after{content:"المخزون والمنتجات"}
html.temo-di-shell .logout-modal-overlay{background:rgba(7,26,23,.62);backdrop-filter:blur(3px)}
html.temo-di-shell .logout-modal{
  background:var(--tdi-card);color:var(--tdi-text);border:1px solid var(--tdi-line);
  border-radius:20px;box-shadow:0 28px 70px rgba(7,26,23,.4);font-family:var(--tdi-body);
}
html.temo-di-shell .logout-modal-title{color:var(--tdi-text);font-family:var(--tdi-head)}
html.temo-di-shell .logout-modal-text{color:var(--tdi-muted)}
html.temo-di-shell .logout-modal-user{background:var(--tdi-card-2);border:1px solid var(--tdi-line);border-radius:14px}
html.temo-di-shell .logout-user-avatar{background:var(--tdi-gold);color:var(--tdi-green);font-family:var(--tdi-head);font-weight:800}
html.temo-di-shell .logout-modal-btn{border-radius:13px;font-family:var(--tdi-head);font-weight:800;cursor:pointer}
html.temo-di-shell .logout-modal-btn.cancel{background:var(--tdi-card);color:var(--tdi-text);border:1.5px solid var(--tdi-line)}
html.temo-di-shell .logout-modal-btn.confirm{background:var(--tdi-danger-bg);color:var(--tdi-danger);border:1.5px solid var(--tdi-danger-line)}
html.temo-di-shell #toast-container > div > div{
  background:var(--tdi-green) !important;color:var(--tdi-cream) !important;
  border:1px solid rgba(215,161,60,.55) !important;border-radius:15px !important;
  box-shadow:0 16px 36px rgba(7,26,23,.35) !important;font-family:var(--tdi-body);font-weight:700;
}
`;

  /* ── الرئيسية (fragment داخل الشِل، مسار home فقط) ── */
  const HOME_CSS = FONT_FACES + TOKENS + `
html.temo-di-shell-home #page-container:has(.home-page){
  background:var(--tdi-bg);padding:16px !important;
}
html.temo-di-shell-home .home-page{
  font-family:var(--tdi-body);color:var(--tdi-text);gap:14px !important;
}
html.temo-di-shell-home .home-page h1,html.temo-di-shell-home .home-page h2,
html.temo-di-shell-home .home-page h3,html.temo-di-shell-home .home-page button{
  font-family:var(--tdi-head);
}
html.temo-di-shell-home .home-page button:focus-visible,
html.temo-di-shell-home .home-page [tabindex]:focus-visible{
  outline:3px solid rgba(215,161,60,.65);outline-offset:2px;
}
html.temo-di-shell-home .home-page ::-webkit-scrollbar{width:9px;height:9px}
html.temo-di-shell-home .home-page ::-webkit-scrollbar-thumb{background:rgba(215,161,60,.5);border-radius:99px}
html.temo-di-shell-home .home-page ::-webkit-scrollbar-track{background:transparent}

/* أرقام الفترة: لوحة خضراء داكنة وكروت كريمية */
html.temo-di-shell-home .hero-zone{
  background:linear-gradient(135deg,var(--tdi-green) 0%,var(--tdi-green-2) 70%,var(--tdi-green-3) 100%);
  border:1px solid rgba(215,161,60,.45);border-radius:22px;
  box-shadow:0 18px 40px rgba(10,46,42,.28);padding:16px 18px 18px;color:var(--tdi-cream);
}
html.temo-di-shell-home .hero-header{display:flex;align-items:center;gap:12px;flex-wrap:wrap;margin-bottom:14px}
html.temo-di-shell-home .hero-header__title{
  display:inline-flex;align-items:center;gap:9px;color:var(--tdi-cream);
  font-family:var(--tdi-head);font-weight:800;font-size:1.12rem;
}
html.temo-di-shell-home .hero-header__title svg{color:var(--tdi-gold);width:22px;height:22px}
html.temo-di-shell-home .quick-filters{
  display:inline-flex;gap:4px;padding:4px;margin-inline-start:auto;
  background:rgba(246,242,234,.08);border:1px solid rgba(246,242,234,.2);border-radius:999px;
}
html.temo-di-shell-home .hero-zone .filter-btn{
  padding:8px 20px;cursor:pointer;background:transparent !important;color:rgba(246,242,234,.88) !important;
  border:1px solid transparent;border-radius:999px;font-weight:800;font-size:.92rem;
  transition:background .14s,color .14s,border-color .14s;
}
html.temo-di-shell-home .hero-zone .filter-btn:hover{color:#fff !important;border-color:rgba(215,161,60,.55)}
html.temo-di-shell-home .hero-zone .filter-btn.active{
  background:linear-gradient(120deg,var(--tdi-gold),#c48f2e) !important;
  color:var(--tdi-green) !important;border-color:var(--tdi-gold) !important;
  box-shadow:0 8px 18px rgba(215,161,60,.3);
}
html.temo-di-shell-home .refresh-btn{
  display:inline-flex;align-items:center;gap:8px;padding:9px 18px;cursor:pointer;
  background:rgba(246,242,234,.08) !important;color:var(--tdi-cream) !important;
  border:1px solid rgba(246,242,234,.3);border-radius:999px;font-weight:800;
  transition:background .14s,border-color .14s,color .14s;
}
html.temo-di-shell-home .refresh-btn:hover{background:rgba(215,161,60,.2) !important;border-color:var(--tdi-gold);color:#fff !important}
html.temo-di-shell-home .refresh-btn svg{width:17px;height:17px;color:var(--tdi-gold)}
html.temo-di-shell-home .hero-strip{display:grid;grid-template-columns:repeat(4,1fr);gap:12px}
html.temo-di-shell-home .hero-card{
  background:var(--tdi-card);color:var(--tdi-text);border:1.5px solid transparent;
  border-radius:17px;padding:16px 18px;position:relative;overflow:hidden;
  box-shadow:0 6px 18px rgba(0,0,0,.18);
  transition:border-color .14s,transform .14s,box-shadow .14s;
}
html.temo-di-shell-home .hero-card::before{
  content:"";position:absolute;top:0;right:0;left:0;height:4px;
  background:linear-gradient(90deg,transparent,var(--tdi-gold),transparent);opacity:0;transition:opacity .14s;
}
html.temo-di-shell-home .hero-card--clickable{cursor:pointer}
html.temo-di-shell-home .hero-card--clickable:hover{
  border-color:var(--tdi-gold);transform:translateY(-2px);box-shadow:0 14px 28px rgba(0,0,0,.24);
}
html.temo-di-shell-home .hero-card--clickable:hover::before{opacity:1}
html.temo-di-shell-home .hero-label{
  display:flex;align-items:center;gap:6px;color:var(--tdi-muted);
  font-family:var(--tdi-head);font-weight:700;font-size:.92rem;margin-bottom:8px;
}
html.temo-di-shell-home .hero-go{width:16px;height:16px;color:#9a6a14}
html.temo-di-shell-home[data-theme="dark"] .hero-go{color:var(--tdi-gold)}
html.temo-di-shell-home .hero-value{
  color:var(--tdi-green);font-family:var(--tdi-head);font-weight:800;
  font-size:1.85rem;line-height:1.25;
}
html.temo-di-shell-home[data-theme="dark"] .hero-value{color:var(--tdi-cream)}
html.temo-di-shell-home .hero-value--success{color:var(--tdi-ok)}
html.temo-di-shell-home .hero-delta{color:var(--tdi-muted);font-weight:700;font-size:.86rem;margin-top:6px}
html.temo-di-shell-home .hero-meta{color:var(--tdi-muted);font-size:.82rem;margin-top:2px}
html.temo-di-shell-home .hero-delta__arrow{color:#9a6a14;font-weight:800}
html.temo-di-shell-home[data-theme="dark"] .hero-delta__arrow{color:var(--tdi-gold)}

/* التنبيهات ذات الأولوية */
html.temo-di-shell-home .priority-alerts-zone{
  background:var(--tdi-card);border:1px solid var(--tdi-line);border-radius:18px;
  box-shadow:var(--tdi-shadow);padding:14px 16px;
}
html.temo-di-shell-home .priority-alerts-header__title{
  display:inline-flex;align-items:center;gap:9px;color:var(--tdi-green);
  font-family:var(--tdi-head);font-weight:800;font-size:1.02rem;
}
html.temo-di-shell-home[data-theme="dark"] .priority-alerts-header__title{color:var(--tdi-cream)}
html.temo-di-shell-home .priority-alerts-header__title svg{color:#9a6a14;width:20px;height:20px}
html.temo-di-shell-home[data-theme="dark"] .priority-alerts-header__title svg{color:var(--tdi-gold)}
html.temo-di-shell-home .priority-alerts-list{display:flex;flex-direction:column;gap:9px;margin-top:12px}
html.temo-di-shell-home .priority-alert{
  display:flex;align-items:center;gap:12px;padding:12px 14px;border-radius:14px;
  background:var(--tdi-card-2);border:1px solid var(--tdi-line);color:var(--tdi-text);
  transition:border-color .14s;
}
html.temo-di-shell-home .priority-alert:hover{border-color:var(--tdi-gold)}
html.temo-di-shell-home .priority-alert--urgent,html.temo-di-shell-home .priority-alert.urgent{
  background:var(--tdi-danger-bg);border-color:var(--tdi-danger-line);
}
html.temo-di-shell-home .priority-alert--warning,html.temo-di-shell-home .priority-alert.warning{
  background:var(--tdi-gold-soft);border-color:var(--tdi-gold);
}
html.temo-di-shell-home[data-theme="dark"] .priority-alert--warning,
html.temo-di-shell-home[data-theme="dark"] .priority-alert.warning{background:rgba(215,161,60,.14)}
html.temo-di-shell-home .priority-alert--info,html.temo-di-shell-home .priority-alert.info{
  background:var(--tdi-ok-bg);border-color:var(--tdi-ok-line);
}
html.temo-di-shell-home .priority-alert__icon,html.temo-di-shell-home .priority-alert-icon{
  flex:none;width:38px;height:38px;display:flex;align-items:center;justify-content:center;
  border-radius:12px;background:var(--tdi-card);border:1px solid var(--tdi-line);color:#9a6a14;
}
html.temo-di-shell-home[data-theme="dark"] .priority-alert__icon,
html.temo-di-shell-home[data-theme="dark"] .priority-alert-icon{color:var(--tdi-gold)}
html.temo-di-shell-home .priority-alert__title,html.temo-di-shell-home .priority-alert-title{
  font-family:var(--tdi-head);font-weight:800;color:var(--tdi-text);
}
html.temo-di-shell-home .priority-alert__desc,html.temo-di-shell-home .priority-alert-message{
  color:var(--tdi-muted);font-size:.88rem;
}
html.temo-di-shell-home .priority-alert__actions{display:flex;gap:8px;flex:none}
html.temo-di-shell-home .priority-alerts-more{color:var(--tdi-muted);font-weight:700;text-align:center;padding:6px}
html.temo-di-shell-home .priority-alert__actions .btn{
  background:linear-gradient(120deg,var(--tdi-gold),#c48f2e) !important;
  color:var(--tdi-green) !important;border:1px solid var(--tdi-gold) !important;
  border-radius:11px;padding:9px 18px;font-weight:800;cursor:pointer;
}
html.temo-di-shell-home .priority-alert__actions .btn:hover{filter:brightness(1.05)}
html.temo-di-shell-home .priority-alert__actions .btn-ghost{
  background:var(--tdi-card) !important;color:var(--tdi-text) !important;
  border:1.5px solid var(--tdi-line) !important;
}
html.temo-di-shell-home .priority-alert--urgent .priority-alert__actions .btn:not(.btn-ghost){
  background:var(--tdi-danger) !important;color:#fff !important;border-color:var(--tdi-danger) !important;
}

/* مؤشرات المتابعة والصيانة */
html.temo-di-shell-home .kpi-zone{
  background:var(--tdi-card);border:1px solid var(--tdi-line);border-radius:18px;
  box-shadow:var(--tdi-shadow);padding:14px 16px;
}
html.temo-di-shell-home .kpi-zone-header{display:flex;align-items:center;justify-content:space-between;gap:10px;margin-bottom:12px}
html.temo-di-shell-home .kpi-zone-header__title{
  display:inline-flex;align-items:center;gap:9px;color:var(--tdi-green);
  font-family:var(--tdi-head);font-weight:800;font-size:1.02rem;
}
html.temo-di-shell-home[data-theme="dark"] .kpi-zone-header__title{color:var(--tdi-cream)}
html.temo-di-shell-home .kpi-zone-header__title svg{color:#9a6a14;width:20px;height:20px}
html.temo-di-shell-home[data-theme="dark"] .kpi-zone-header__title svg{color:var(--tdi-gold)}
html.temo-di-shell-home .kpi-grid{display:grid;grid-template-columns:repeat(3,1fr);gap:12px}
html.temo-di-shell-home .kpi-grid--2{grid-template-columns:repeat(2,1fr)}
html.temo-di-shell-home .kpi-card{
  background:var(--tdi-card-2);border:1.5px solid var(--tdi-line);border-radius:16px;
  padding:16px 18px;text-align:center;color:var(--tdi-text);
  transition:border-color .14s,transform .14s;
}
html.temo-di-shell-home .kpi-card[role="button"],html.temo-di-shell-home .kpi-card[data-filter]{cursor:pointer}
html.temo-di-shell-home .kpi-card:hover{border-color:var(--tdi-gold);transform:translateY(-1px)}
html.temo-di-shell-home #kpiDebts{border-color:var(--tdi-danger-line);background:var(--tdi-danger-bg)}
html.temo-di-shell-home #kpiShortages{border-color:var(--tdi-gold)}
html.temo-di-shell-home .kpi-label{color:var(--tdi-muted);font-family:var(--tdi-head);font-weight:700;font-size:.92rem}
html.temo-di-shell-home #kpiDebts .kpi-label{color:var(--tdi-danger)}
html.temo-di-shell-home .kpi-value{
  color:var(--tdi-green);font-family:var(--tdi-head);font-weight:800;font-size:1.9rem;line-height:1.3;margin:4px 0;
}
html.temo-di-shell-home[data-theme="dark"] .kpi-value{color:var(--tdi-cream)}
html.temo-di-shell-home #kpiDebts .kpi-value{color:var(--tdi-danger)}
html.temo-di-shell-home #kpiRepairsReady .kpi-value{color:var(--tdi-ok)}
html.temo-di-shell-home #kpiRepairsOverdue .kpi-value{color:var(--tdi-danger)}
html.temo-di-shell-home .kpi-meta{color:var(--tdi-muted);font-size:.85rem;font-weight:600}

/* إجراءات سريعة */
html.temo-di-shell-home .quick-actions-zone{
  background:var(--tdi-card);border:1px solid var(--tdi-line);border-radius:18px;
  box-shadow:var(--tdi-shadow);padding:12px 14px;
}
html.temo-di-shell-home .quick-actions-bar{display:flex;gap:10px;flex-wrap:wrap}
html.temo-di-shell-home .qa-btn{
  display:inline-flex;align-items:center;gap:9px;padding:12px 20px;cursor:pointer;
  background:var(--tdi-card-2);color:var(--tdi-text);border:1.5px solid var(--tdi-line);
  border-radius:14px;font-weight:800;font-size:.98rem;
  transition:border-color .14s,background .14s,transform .14s;
}
html.temo-di-shell-home .qa-btn:hover{border-color:var(--tdi-gold);background:var(--tdi-gold-soft);transform:translateY(-1px)}
html.temo-di-shell-home[data-theme="dark"] .qa-btn:hover{background:rgba(215,161,60,.15)}
html.temo-di-shell-home .qa-btn--primary{
  background:linear-gradient(120deg,var(--tdi-gold),#c48f2e) !important;
  color:var(--tdi-green) !important;border-color:var(--tdi-gold) !important;
  box-shadow:0 12px 24px rgba(215,161,60,.3),inset 0 -3px 0 rgba(10,46,42,.3);
}
html.temo-di-shell-home .qa-btn--primary:hover{filter:brightness(1.05)}
html.temo-di-shell-home .qa-ico{display:inline-flex;color:#9a6a14}
html.temo-di-shell-home[data-theme="dark"] .qa-ico{color:var(--tdi-gold)}
html.temo-di-shell-home .qa-btn--primary .qa-ico{color:var(--tdi-green)}
html.temo-di-shell-home .qa-ico svg{width:20px;height:20px}
html.temo-di-shell-home .qa-kbd{
  background:var(--tdi-green);color:var(--tdi-gold);border-radius:7px;
  padding:2px 8px;font-family:var(--tdi-head);font-weight:800;font-size:.75rem;
}

/* رسوم + أفضل عملاء + نشاط */
html.temo-di-shell-home .chart-card,html.temo-di-shell-home .tabs-container{
  background:var(--tdi-card);border:1px solid var(--tdi-line);border-radius:18px;
  box-shadow:var(--tdi-shadow);color:var(--tdi-text);overflow:hidden;
}
html.temo-di-shell-home .chart-header{
  display:flex;align-items:center;justify-content:space-between;gap:10px;
  padding:14px 16px;border-bottom:1px solid var(--tdi-line);background:var(--tdi-card-2);
}
html.temo-di-shell-home .chart-toggle{cursor:pointer}
html.temo-di-shell-home .chart-title{
  display:inline-flex;align-items:center;gap:9px;color:var(--tdi-green);
  font-family:var(--tdi-head);font-weight:800;font-size:1rem;
}
html.temo-di-shell-home[data-theme="dark"] .chart-title{color:var(--tdi-cream)}
html.temo-di-shell-home .chart-title svg{color:#9a6a14;width:20px;height:20px}
html.temo-di-shell-home[data-theme="dark"] .chart-title svg{color:var(--tdi-gold)}
html.temo-di-shell-home .chart-caret{display:inline-flex;color:var(--tdi-muted);transition:transform .16s}
html.temo-di-shell-home .chart-card.is-collapsed .chart-caret{transform:rotate(0deg)}
html.temo-di-shell-home .chart-card:not(.is-collapsed) .chart-caret{transform:rotate(-90deg)}
html.temo-di-shell-home .chart-action-btn{
  display:inline-flex;align-items:center;justify-content:center;width:38px;height:38px;cursor:pointer;
  background:var(--tdi-card);color:var(--tdi-text);border:1.5px solid var(--tdi-line);border-radius:12px;
  transition:border-color .14s,background .14s;
}
html.temo-di-shell-home .chart-action-btn:hover{border-color:var(--tdi-gold);background:var(--tdi-gold-soft)}
html.temo-di-shell-home[data-theme="dark"] .chart-action-btn:hover{background:rgba(215,161,60,.15)}
html.temo-di-shell-home .chart-container{padding:14px 16px;background:var(--tdi-card)}
html.temo-di-shell-home .top-clients-list{display:flex;flex-direction:column}
html.temo-di-shell-home .top-clients-list > *{border-bottom:1px solid var(--tdi-line)}
html.temo-di-shell-home .top-clients-list > *:last-child{border-bottom:0}
html.temo-di-shell-home .top-client-rank{
  flex:none;width:34px;height:34px;display:inline-flex;align-items:center;justify-content:center;
  border-radius:50%;background:var(--tdi-gold-soft);border:1.5px solid var(--tdi-gold);
  color:#6d4c0d;font-family:var(--tdi-head);font-weight:800;
}
html.temo-di-shell-home[data-theme="dark"] .top-client-rank{background:rgba(215,161,60,.16);color:var(--tdi-gold)}
html.temo-di-shell-home .top-client-name{font-family:var(--tdi-head);font-weight:800;color:var(--tdi-text)}
html.temo-di-shell-home .top-client-sub{color:var(--tdi-muted);font-size:.84rem}
html.temo-di-shell-home .top-client-total{color:var(--tdi-ok);font-family:var(--tdi-head);font-weight:800;white-space:nowrap}
html.temo-di-shell-home .top-client-debt{color:var(--tdi-danger);font-weight:700;font-size:.84rem;white-space:nowrap}
html.temo-di-shell-home .tabs-header{
  display:flex;gap:6px;flex-wrap:wrap;padding:12px 14px;
  border-bottom:1px solid var(--tdi-line);background:var(--tdi-card-2);
}
html.temo-di-shell-home .tab-btn{
  padding:9px 18px;cursor:pointer;background:var(--tdi-card);color:var(--tdi-text);
  border:1.5px solid var(--tdi-line);border-radius:999px;font-weight:800;font-size:.92rem;
  transition:border-color .14s,background .14s,color .14s;
}
html.temo-di-shell-home .tab-btn:hover{border-color:var(--tdi-gold)}
html.temo-di-shell-home .tab-btn.active{
  background:var(--tdi-green) !important;color:var(--tdi-cream) !important;
  border-color:var(--tdi-green) !important;box-shadow:inset 0 -3px 0 var(--tdi-gold);
}
html.temo-di-shell-home .tab-content{background:var(--tdi-card)}
html.temo-di-shell-home .recent-list{display:flex;flex-direction:column}
html.temo-di-shell-home .recent-item{
  display:flex;align-items:center;gap:12px;padding:12px 16px;
  border-bottom:1px solid var(--tdi-line);color:var(--tdi-text);transition:background .14s;
}
html.temo-di-shell-home .recent-item:last-child{border-bottom:0}
html.temo-di-shell-home .recent-item:hover{background:var(--tdi-card-2)}
html.temo-di-shell-home .recent-item .icon{
  flex:none;width:38px;height:38px;display:flex;align-items:center;justify-content:center;
  border-radius:12px;background:var(--tdi-gold-soft);border:1px solid var(--tdi-gold);color:#6d4c0d;
}
html.temo-di-shell-home[data-theme="dark"] .recent-item .icon{background:rgba(215,161,60,.15);color:var(--tdi-gold)}
html.temo-di-shell-home .recent-item .title{font-family:var(--tdi-head);font-weight:800;color:var(--tdi-text)}
html.temo-di-shell-home .recent-item .meta{color:var(--tdi-muted);font-size:.85rem}
html.temo-di-shell-home .recent-item .amount{
  margin-inline-start:auto;color:var(--tdi-green);font-family:var(--tdi-head);font-weight:800;white-space:nowrap;
}
html.temo-di-shell-home[data-theme="dark"] .recent-item .amount{color:var(--tdi-gold)}
html.temo-di-shell-home .home-page .empty-state{
  text-align:center;padding:36px 18px;color:var(--tdi-muted);
  background:var(--tdi-card-2);border:1.5px dashed var(--tdi-line);border-radius:16px;margin:14px;
  font-family:var(--tdi-head);font-weight:700;
}
html.temo-di-shell-home .home-page .empty-state .icon{color:#9a6a14}
html.temo-di-shell-home[data-theme="dark"] .home-page .empty-state .icon{color:var(--tdi-gold)}
html.temo-di-shell-home .skeleton-loader,html.temo-di-shell-home .skeleton-stat{
  background:linear-gradient(90deg,var(--tdi-card-2),var(--tdi-gold-soft),var(--tdi-card-2));
  border-radius:12px;
}

/* أرقام مرجعية */
html.temo-di-shell-home .secondary-stats{display:grid;grid-template-columns:repeat(6,1fr);gap:12px}
html.temo-di-shell-home .mini-stat{
  background:var(--tdi-card);border:1.5px solid var(--tdi-line);border-radius:16px;
  padding:16px 12px;text-align:center;cursor:pointer;color:var(--tdi-text);
  box-shadow:0 3px 10px rgba(10,46,42,.05);
  transition:border-color .14s,transform .14s;
}
html.temo-di-shell-home .mini-stat:hover{border-color:var(--tdi-gold);transform:translateY(-1px)}
html.temo-di-shell-home .mini-stat .value{
  color:var(--tdi-green);font-family:var(--tdi-head);font-weight:800;font-size:1.55rem;line-height:1.3;
}
html.temo-di-shell-home[data-theme="dark"] .mini-stat .value{color:var(--tdi-cream)}
html.temo-di-shell-home .mini-stat.warning{border-color:var(--tdi-danger-line);background:var(--tdi-danger-bg)}
html.temo-di-shell-home .mini-stat.warning .value{color:var(--tdi-danger)}
html.temo-di-shell-home .mini-stat .label{color:var(--tdi-muted);font-weight:700;font-size:.88rem;margin-top:4px}

/* أزرار عامة داخل الرئيسية */
html.temo-di-shell-home .home-page .btn{
  display:inline-flex;align-items:center;gap:8px;padding:9px 18px;cursor:pointer;
  background:var(--tdi-card);color:var(--tdi-text);border:1.5px solid var(--tdi-line);
  border-radius:12px;font-weight:800;transition:border-color .14s,background .14s,color .14s;
}
html.temo-di-shell-home .home-page .btn:hover{border-color:var(--tdi-gold);background:var(--tdi-gold-soft);color:var(--tdi-green)}
html.temo-di-shell-home[data-theme="dark"] .home-page .btn:hover{background:rgba(215,161,60,.15);color:var(--tdi-gold)}
html.temo-di-shell-home .home-page .btn:disabled{opacity:.5;cursor:not-allowed}

/* مودال تفكيك الرقم */
html.temo-di-shell-home .bd-overlay{background:rgba(7,26,23,.62);backdrop-filter:blur(3px)}
html.temo-di-shell-home .bd-box{
  background:var(--tdi-card);color:var(--tdi-text);border:1px solid var(--tdi-line);
  border-radius:20px;box-shadow:0 28px 70px rgba(7,26,23,.4);overflow:hidden;font-family:var(--tdi-body);
}
html.temo-di-shell-home .bd-head{
  display:flex;align-items:center;gap:12px;padding:16px 20px;
  background:linear-gradient(120deg,var(--tdi-green),var(--tdi-green-2));
  border-bottom:2px solid var(--tdi-gold);color:var(--tdi-cream);
}
html.temo-di-shell-home .bd-head h3{color:var(--tdi-cream);font-family:var(--tdi-head);font-weight:800;margin:0}
html.temo-di-shell-home .bd-period{
  background:rgba(215,161,60,.2);color:var(--tdi-gold);border:1px solid rgba(215,161,60,.55);
  border-radius:999px;padding:2px 12px;font-weight:800;font-size:.84rem;
}
html.temo-di-shell-home .bd-close{
  margin-inline-start:auto;width:38px;height:38px;cursor:pointer;border-radius:12px;
  background:rgba(246,242,234,.08);color:var(--tdi-cream);border:1px solid rgba(246,242,234,.3);
  font-size:1.25rem;line-height:1;transition:background .14s,border-color .14s;
}
html.temo-di-shell-home .bd-close:hover{background:rgba(179,64,47,.3);border-color:#e08a7d;color:#fff}
html.temo-di-shell-home .bd-body{background:var(--tdi-bg);color:var(--tdi-text);padding:16px 20px}
html.temo-di-shell-home .bd-group__head{
  color:var(--tdi-green);font-family:var(--tdi-head);font-weight:800;margin:12px 0 8px;
}
html.temo-di-shell-home[data-theme="dark"] .bd-group__head{color:var(--tdi-cream)}
html.temo-di-shell-home .bd-group__count{
  background:var(--tdi-gold-soft);color:#6d4c0d;border:1px solid var(--tdi-gold);
  border-radius:999px;padding:0 10px;font-size:.8rem;font-weight:800;
}
html.temo-di-shell-home[data-theme="dark"] .bd-group__count{background:rgba(215,161,60,.16);color:var(--tdi-gold)}
html.temo-di-shell-home .bd-table{width:100%;border-collapse:collapse;background:var(--tdi-card);border:1px solid var(--tdi-line);border-radius:14px;overflow:hidden}
html.temo-di-shell-home .bd-table th{
  background:var(--tdi-green) !important;color:var(--tdi-cream) !important;font-family:var(--tdi-head);
  font-weight:800;padding:10px 12px;text-align:right;
}
html.temo-di-shell-home .bd-table td{padding:10px 12px;border-bottom:1px solid var(--tdi-line);color:var(--tdi-text)}
html.temo-di-shell-home .bd-num{font-weight:800;color:var(--tdi-text);white-space:nowrap}
html.temo-di-shell-home .bd-muted{color:var(--tdi-muted)}
html.temo-di-shell-home .bd-pos{color:var(--tdi-ok);font-weight:800}
html.temo-di-shell-home .bd-neg{color:var(--tdi-danger);font-weight:800}
html.temo-di-shell-home .bd-note{color:var(--tdi-muted);font-size:.88rem;margin-top:10px}
html.temo-di-shell-home .bd-empty{
  text-align:center;padding:34px 18px;color:var(--tdi-muted);background:var(--tdi-card);
  border:1.5px dashed var(--tdi-line);border-radius:16px;font-family:var(--tdi-head);font-weight:700;
}
html.temo-di-shell-home .bd-foot{
  display:flex;align-items:center;justify-content:space-between;gap:12px;
  padding:14px 20px;background:var(--tdi-card);border-top:1px solid var(--tdi-line);
}
html.temo-di-shell-home .bd-total{
  background:linear-gradient(120deg,var(--tdi-gold),#c48f2e);color:var(--tdi-green);
  border-radius:13px;padding:10px 18px;font-family:var(--tdi-head);font-weight:800;
}
html.temo-di-shell-home .bd-btn{
  padding:11px 24px;cursor:pointer;background:var(--tdi-card);color:var(--tdi-text);
  border:1.5px solid var(--tdi-line);border-radius:13px;font-weight:800;
  transition:border-color .14s,color .14s;
}
html.temo-di-shell-home .bd-btn:hover{border-color:var(--tdi-danger-line);color:var(--tdi-danger)}

@media (max-width:1200px){
  html.temo-di-shell-home .hero-strip{grid-template-columns:repeat(2,1fr)}
  html.temo-di-shell-home .secondary-stats{grid-template-columns:repeat(3,1fr)}
}
@media (max-width:800px){
  html.temo-di-shell-home .kpi-grid,html.temo-di-shell-home .kpi-grid--2{grid-template-columns:1fr}
  html.temo-di-shell-home .secondary-stats{grid-template-columns:repeat(2,1fr)}
}
@media (prefers-reduced-motion:reduce){
  html.temo-di-shell-home .home-page *,html.temo-di-shell-home .home-page *::before,
  html.temo-di-shell-home .home-page *::after,html.temo-di-shell-home .bd-box *{
    animation-duration:.01ms !important;animation-iteration-count:1 !important;
    transition-duration:.01ms !important;scroll-behavior:auto !important;
  }
}
`;

  /* ── المخزون/المنتجات (inventory.html: رئيسي + تخزيني) ── */
  const INVENTORY_CSS = FONT_FACES + TOKENS + `
html.temo-inv-redesign body{
  font-family:var(--tdi-body);background:var(--tdi-bg);color:var(--tdi-text);
}
html.temo-inv-redesign h1,html.temo-inv-redesign h2,html.temo-inv-redesign h3,
html.temo-inv-redesign button{font-family:var(--tdi-head)}
html.temo-inv-redesign input,html.temo-inv-redesign select,html.temo-inv-redesign textarea{
  font-family:var(--tdi-body);
}
html.temo-inv-redesign button:focus-visible,html.temo-inv-redesign a:focus-visible,
html.temo-inv-redesign input:focus-visible,html.temo-inv-redesign select:focus-visible,
html.temo-inv-redesign textarea:focus-visible{
  outline:3px solid rgba(215,161,60,.65);outline-offset:2px;
}
html.temo-inv-redesign ::-webkit-scrollbar{width:9px;height:9px}
html.temo-inv-redesign ::-webkit-scrollbar-thumb{background:rgba(215,161,60,.5);border-radius:99px}
html.temo-inv-redesign ::-webkit-scrollbar-track{background:transparent}
html.temo-inv-redesign .footer{
  background:var(--tdi-card);border-top:1px solid var(--tdi-line);color:var(--tdi-muted);
  font-family:var(--tdi-body);padding:10px 18px;
}
html.temo-inv-redesign .tdi-btn-icon{display:inline-flex;flex:none}
html.temo-inv-redesign .tdi-btn-icon svg{width:19px;height:19px}

/* رأس الصفحة + الإجراء الأساسي */
html.temo-inv-redesign .wh-wrap{padding:16px 18px 20px;max-width:none;margin:0;background:var(--tdi-bg)}
html.temo-inv-redesign .wh-head{
  display:flex;align-items:flex-start;justify-content:space-between;gap:14px;flex-wrap:wrap;margin-bottom:14px;
}
html.temo-inv-redesign .wh-title{
  display:flex;align-items:center;gap:12px;margin:0;color:var(--tdi-green);
  font-family:var(--tdi-head);font-weight:800;font-size:1.65rem;line-height:1.3;
}
html.temo-inv-redesign[data-theme="dark"] .wh-title{color:var(--tdi-cream)}
html.temo-inv-redesign .wh-ico{
  flex:none;width:48px;height:48px;display:inline-flex;align-items:center;justify-content:center;
  border-radius:15px;background:linear-gradient(135deg,var(--tdi-green),var(--tdi-green-3));
  border:1px solid rgba(215,161,60,.6);color:var(--tdi-gold);
  box-shadow:0 10px 22px rgba(10,46,42,.25);
}
html.temo-inv-redesign .wh-ico svg{width:25px;height:25px}
html.temo-inv-redesign .wh-kind{
  background:var(--tdi-gold-soft);color:#6d4c0d;border:1px solid var(--tdi-gold);
  border-radius:999px;padding:2px 13px;font-size:.8rem;font-weight:800;
}
html.temo-inv-redesign[data-theme="dark"] .wh-kind{background:rgba(215,161,60,.16);color:var(--tdi-gold)}
html.temo-inv-redesign .wh-sub{color:var(--tdi-muted);font-weight:600;margin-top:5px}
html.temo-inv-redesign .wh-head-actions{display:flex;align-items:center;gap:9px;flex-wrap:wrap}

/* أزرار المخزون */
html.temo-inv-redesign .btn{
  display:inline-flex;align-items:center;justify-content:center;gap:8px;
  min-height:46px;padding:11px 20px;cursor:pointer;border-radius:14px;
  background:var(--tdi-card);color:var(--tdi-text);border:1.5px solid var(--tdi-line);
  font-weight:800;font-size:.98rem;
  transition:filter .14s,transform .14s,border-color .14s,background .14s,color .14s;
}
html.temo-inv-redesign .btn:hover{border-color:var(--tdi-gold);transform:translateY(-1px)}
html.temo-inv-redesign .btn:active{transform:translateY(0)}
html.temo-inv-redesign .btn svg{width:19px;height:19px}
html.temo-inv-redesign .btn-primary{
  background:linear-gradient(120deg,var(--tdi-gold),#c48f2e) !important;
  color:var(--tdi-green) !important;border-color:var(--tdi-gold) !important;
  box-shadow:0 12px 24px rgba(215,161,60,.3),inset 0 -3px 0 rgba(10,46,42,.3);
}
html.temo-inv-redesign .btn-primary:hover{filter:brightness(1.05)}
html.temo-inv-redesign .btn-secondary{background:var(--tdi-card);color:var(--tdi-text);border-color:var(--tdi-line)}
html.temo-inv-redesign .btn-secondary:hover{background:var(--tdi-gold-soft);color:var(--tdi-green)}
html.temo-inv-redesign[data-theme="dark"] .btn-secondary:hover{background:rgba(215,161,60,.15);color:var(--tdi-gold)}
html.temo-inv-redesign .btn-success{
  background:linear-gradient(120deg,var(--tdi-green-2),var(--tdi-green)) !important;
  color:var(--tdi-cream) !important;border-color:var(--tdi-green) !important;
  box-shadow:inset 0 -3px 0 rgba(215,161,60,.85);
}
html.temo-inv-redesign .btn-success:hover{filter:brightness(1.12)}
html.temo-inv-redesign .btn-warning{
  background:var(--tdi-gold-soft);color:#6d4c0d;border-color:var(--tdi-gold);
}
html.temo-inv-redesign[data-theme="dark"] .btn-warning{background:rgba(215,161,60,.16);color:var(--tdi-gold)}
html.temo-inv-redesign .btn-danger{background:var(--tdi-danger-bg);color:var(--tdi-danger);border-color:var(--tdi-danger-line)}
html.temo-inv-redesign .btn-danger:hover{background:var(--tdi-danger);color:#fff;border-color:var(--tdi-danger)}
html.temo-inv-redesign .btn-ghost{
  display:inline-flex;align-items:center;justify-content:center;gap:8px;min-height:46px;
  padding:11px 22px;cursor:pointer;background:var(--tdi-card) !important;color:var(--tdi-text) !important;
  border:1.5px solid var(--tdi-line);border-radius:14px;font-weight:800;
  transition:border-color .14s,color .14s;
}
html.temo-inv-redesign .btn-ghost:hover{border-color:var(--tdi-danger-line);color:var(--tdi-danger) !important}
html.temo-inv-redesign .btn-sm{min-height:40px;padding:8px 15px;font-size:.9rem;border-radius:12px}
html.temo-inv-redesign .btn:disabled,html.temo-inv-redesign .btn-ghost:disabled{
  opacity:.5;cursor:not-allowed;transform:none;
}
html.temo-inv-redesign .wh-row-btn{
  display:inline-flex;align-items:center;justify-content:center;min-width:42px;height:42px;
  padding:0 10px;cursor:pointer;background:var(--tdi-card);color:var(--tdi-text);
  border:1.5px solid var(--tdi-line);border-radius:12px;font-weight:800;
  transition:border-color .14s,background .14s,color .14s;
}
html.temo-inv-redesign .wh-row-btn:hover{border-color:var(--tdi-gold);background:var(--tdi-gold-soft);color:var(--tdi-green)}
html.temo-inv-redesign[data-theme="dark"] .wh-row-btn:hover{background:rgba(215,161,60,.15);color:var(--tdi-gold)}
html.temo-inv-redesign .wh-row-btn svg{width:19px;height:19px}

/* قائمة الأدوات وقوائم الصفوف */
html.temo-inv-redesign .wh-menu{position:relative}
html.temo-inv-redesign .wh-menu-list{
  background:var(--tdi-card);border:1px solid var(--tdi-line);border-radius:16px;
  box-shadow:0 22px 48px rgba(10,46,42,.22);padding:7px;min-width:230px;color:var(--tdi-text);
}
html.temo-inv-redesign .wh-menu-item{
  display:flex;align-items:center;gap:10px;width:100%;padding:10px 12px;cursor:pointer;
  background:transparent;color:var(--tdi-text);border:0;border-radius:11px;
  font-weight:700;font-size:.94rem;text-align:right;
  transition:background .14s,color .14s;
}
html.temo-inv-redesign .wh-menu-item:hover{background:var(--tdi-gold-soft);color:var(--tdi-green)}
html.temo-inv-redesign[data-theme="dark"] .wh-menu-item:hover{background:rgba(215,161,60,.15);color:var(--tdi-gold)}
html.temo-inv-redesign .wh-menu-item svg{width:18px;height:18px;color:#9a6a14;flex:none}
html.temo-inv-redesign[data-theme="dark"] .wh-menu-item svg{color:var(--tdi-gold)}
html.temo-inv-redesign .wh-menu-item--danger{color:var(--tdi-danger)}
html.temo-inv-redesign .wh-menu-item--danger:hover{background:var(--tdi-danger-bg);color:var(--tdi-danger)}
html.temo-inv-redesign .wh-menu-sep{height:1px;background:var(--tdi-line);margin:6px 8px}

/* شريط المؤشرات */
html.temo-inv-redesign .kpi-strip{
  display:flex;align-items:center;gap:14px;flex-wrap:wrap;margin-bottom:14px;
  background:linear-gradient(120deg,var(--tdi-green),var(--tdi-green-2));
  border:1px solid rgba(215,161,60,.45);border-radius:16px;padding:13px 18px;
  color:var(--tdi-cream);box-shadow:0 12px 28px rgba(10,46,42,.22);
}
html.temo-inv-redesign .kpi-chip{
  display:inline-flex;align-items:center;gap:8px;color:rgba(246,242,234,.85);font-weight:700;
}
html.temo-inv-redesign .kpi-chip svg{width:19px;height:19px;color:var(--tdi-gold)}
html.temo-inv-redesign .kpi-chip strong{
  color:var(--tdi-gold);font-family:var(--tdi-head);font-weight:800;font-size:1.12rem;
}
html.temo-inv-redesign .kpi-cur{color:rgba(246,242,234,.65);font-size:.84rem;font-weight:700}
html.temo-inv-redesign .kpi-sep{width:1px;height:24px;background:rgba(246,242,234,.2)}

/* فلاتر وبحث */
html.temo-inv-redesign .wh-toolbar{
  display:flex;align-items:center;gap:9px;flex-wrap:wrap;margin-bottom:12px;
  background:var(--tdi-card);border:1px solid var(--tdi-line);border-radius:17px;
  box-shadow:var(--tdi-shadow);padding:13px 14px;
}
html.temo-inv-redesign .wh-search{position:relative;flex:1 1 300px;min-width:220px}
html.temo-inv-redesign .wh-search-ico{
  position:absolute;inset-inline-start:14px;top:50%;transform:translateY(-50%);
  display:inline-flex;color:#9a6a14;pointer-events:none;
}
html.temo-inv-redesign[data-theme="dark"] .wh-search-ico{color:var(--tdi-gold)}
html.temo-inv-redesign .wh-search-ico svg{width:19px;height:19px}
html.temo-inv-redesign #qText{
  width:100%;height:50px;padding:0 44px 0 16px;box-sizing:border-box;
  background:var(--tdi-field);color:var(--tdi-text);
  border:1.5px solid var(--tdi-line);border-radius:14px;font-size:1rem;font-weight:600;
  transition:border-color .14s,box-shadow .14s;
}
html.temo-inv-redesign .wh-toolbar input:not(#qText),html.temo-inv-redesign .wh-toolbar select{
  height:50px;padding:0 13px;background:var(--tdi-field);color:var(--tdi-text);
  border:1.5px solid var(--tdi-line);border-radius:14px;font-weight:700;font-size:.94rem;
  transition:border-color .14s,box-shadow .14s;
}
html.temo-inv-redesign .wh-toolbar select{cursor:pointer}
html.temo-inv-redesign #qText:hover,html.temo-inv-redesign .wh-toolbar input:hover,
html.temo-inv-redesign .wh-toolbar select:hover{border-color:var(--tdi-gold)}
html.temo-inv-redesign #qText:focus,html.temo-inv-redesign .wh-toolbar input:focus,
html.temo-inv-redesign .wh-toolbar select:focus{
  outline:0;border-color:var(--tdi-green);box-shadow:0 0 0 4px rgba(215,161,60,.25);
}
html.temo-inv-redesign[data-theme="dark"] #qText:focus,
html.temo-inv-redesign[data-theme="dark"] .wh-toolbar input:focus,
html.temo-inv-redesign[data-theme="dark"] .wh-toolbar select:focus{border-color:var(--tdi-gold)}
html.temo-inv-redesign #qText::placeholder,html.temo-inv-redesign .wh-toolbar input::placeholder{color:var(--tdi-muted)}
html.temo-inv-redesign .wh-count{color:var(--tdi-muted);font-weight:700;margin-inline-start:auto}
html.temo-inv-redesign .wh-count strong{color:var(--tdi-green);font-family:var(--tdi-head);font-weight:800}
html.temo-inv-redesign[data-theme="dark"] .wh-count strong{color:var(--tdi-gold)}

/* شريط إجراءات التحديد */
html.temo-inv-redesign .wh-bulkbar{
  align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:12px;
  background:var(--tdi-gold-soft);border:1.5px solid var(--tdi-gold);border-radius:16px;padding:11px 14px;
}
html.temo-inv-redesign .wh-bulkbar.is-active{display:flex}
html.temo-inv-redesign[data-theme="dark"] .wh-bulkbar{background:rgba(215,161,60,.13)}
html.temo-inv-redesign .wh-bulk-count{
  background:var(--tdi-green);color:var(--tdi-gold);border-radius:999px;
  padding:5px 16px;font-family:var(--tdi-head);font-weight:800;
}
html.temo-inv-redesign .wh-bulkbar .btn{background:var(--tdi-card)}

/* تبديل العرض: تفصيلي / مجمّع بالصنف */
html.temo-inv-redesign .inv-view-toggle{
  display:inline-flex;gap:5px;padding:5px;margin:0 0 12px;
  background:var(--tdi-card);border:1.5px solid var(--tdi-line);border-radius:15px;
  box-shadow:0 3px 10px rgba(10,46,42,.05);
}
html.temo-inv-redesign .inv-view-toggle button{
  display:inline-flex;align-items:center;gap:8px;padding:10px 20px;cursor:pointer;
  background:transparent;color:var(--tdi-text);border:1px solid transparent;border-radius:11px;
  font-weight:800;font-size:.96rem;transition:background .14s,color .14s,border-color .14s;
}
html.temo-inv-redesign .inv-view-toggle button:hover{border-color:var(--tdi-gold)}
html.temo-inv-redesign .inv-view-toggle button.active{
  background:var(--tdi-green) !important;color:var(--tdi-cream) !important;
  border-color:var(--tdi-green) !important;box-shadow:inset 0 -3px 0 var(--tdi-gold);
}
html.temo-inv-redesign .sku-groups{
  background:var(--tdi-card);border:1px solid var(--tdi-line);border-radius:18px;
  box-shadow:var(--tdi-shadow);overflow:auto;color:var(--tdi-text);
}
html.temo-inv-redesign .sku-groups table{width:100%;border-collapse:collapse}
html.temo-inv-redesign .sku-groups th{
  background:var(--tdi-green) !important;color:var(--tdi-cream) !important;font-family:var(--tdi-head);
  font-weight:800;padding:12px;text-align:right;white-space:nowrap;
  border-bottom:2px solid var(--tdi-gold) !important;
}
html.temo-inv-redesign .sku-groups td{padding:11px 12px;border-bottom:1px solid var(--tdi-line);color:var(--tdi-text)}
html.temo-inv-redesign .sku-groups tr.sku-row:hover{background:var(--tdi-card-2)}
html.temo-inv-redesign .sku-groups .sku-name{font-family:var(--tdi-head);font-weight:800;color:var(--tdi-text)}
html.temo-inv-redesign .sku-groups .sku-sub{color:var(--tdi-muted);font-size:.84rem;margin-top:2px}
html.temo-inv-redesign .sku-groups .sku-count{
  color:var(--tdi-green);font-family:var(--tdi-head);font-weight:800;font-size:1.15rem;
}
html.temo-inv-redesign[data-theme="dark"] .sku-groups .sku-count{color:var(--tdi-gold)}
html.temo-inv-redesign .sku-groups .sku-min{
  display:inline-block;margin-inline-start:7px;padding:1px 10px;border-radius:999px;
  font-size:.76rem;font-weight:800;vertical-align:middle;
}
html.temo-inv-redesign .sku-groups .sku-min.ok{background:var(--tdi-ok-bg);color:var(--tdi-ok);border:1px solid var(--tdi-ok-line)}
html.temo-inv-redesign .sku-groups .sku-min.low{background:var(--tdi-danger-bg);color:var(--tdi-danger);border:1px solid var(--tdi-danger-line)}
html.temo-inv-redesign .sku-groups .sku-actions{display:flex;gap:7px;justify-content:flex-end;flex-wrap:wrap}
html.temo-inv-redesign .sku-groups .sku-actions button{
  padding:7px 13px;cursor:pointer;background:var(--tdi-card);color:var(--tdi-text);
  border:1.5px solid var(--tdi-line);border-radius:10px;font-weight:700;font-size:.86rem;
  transition:border-color .14s,background .14s,color .14s;
}
html.temo-inv-redesign .sku-groups .sku-actions button:hover{border-color:var(--tdi-gold);background:var(--tdi-gold-soft)}
html.temo-inv-redesign[data-theme="dark"] .sku-groups .sku-actions button:hover{background:rgba(215,161,60,.15)}
html.temo-inv-redesign .sku-groups .sku-actions button.on{
  background:var(--tdi-green);color:var(--tdi-cream);border-color:var(--tdi-green);
}
html.temo-inv-redesign .sku-groups tr.sku-units > td{background:var(--tdi-card-2)}
html.temo-inv-redesign .sku-empty{
  text-align:center;padding:44px 20px;color:var(--tdi-muted);
  font-family:var(--tdi-head);font-weight:700;
}

/* جدول المنتجات */
html.temo-inv-redesign .table-container{
  background:var(--tdi-card);border:1px solid var(--tdi-line);border-radius:18px;
  box-shadow:var(--tdi-shadow);overflow:hidden;
}
html.temo-inv-redesign .table-wrapper{overflow:auto}
html.temo-inv-redesign .tbl{width:100%;border-collapse:collapse;color:var(--tdi-text)}
html.temo-inv-redesign .tbl thead th{
  background:var(--tdi-green) !important;color:var(--tdi-cream) !important;font-family:var(--tdi-head);
  font-weight:800;padding:13px 12px;text-align:right;white-space:nowrap;
  border-bottom:2px solid var(--tdi-gold) !important;position:sticky;top:0;z-index:2;
}
html.temo-inv-redesign .tbl th.sortable{cursor:pointer;transition:color .14s}
html.temo-inv-redesign .tbl th.sortable:hover{color:var(--tdi-gold)}
html.temo-inv-redesign .tbl tbody td{
  padding:11px 12px;border-bottom:1px solid var(--tdi-line);color:var(--tdi-text);vertical-align:middle;
}
html.temo-inv-redesign .tbl tbody tr{transition:background .14s}
html.temo-inv-redesign .tbl tbody tr:hover{background:var(--tdi-card-2)}
html.temo-inv-redesign .tbl tbody tr.device-selected-row{background:var(--tdi-gold-soft)}
html.temo-inv-redesign[data-theme="dark"] .tbl tbody tr.device-selected-row{background:rgba(215,161,60,.16)}
html.temo-inv-redesign .tbl input[type="checkbox"]{
  width:19px;height:19px;cursor:pointer;accent-color:var(--tdi-green);
}
html.temo-inv-redesign[data-theme="dark"] .tbl input[type="checkbox"]{accent-color:var(--tdi-gold)}
html.temo-inv-redesign .row-num{color:var(--tdi-muted);font-weight:800}
html.temo-inv-redesign .wh-badge,html.temo-inv-redesign .badge{
  display:inline-block;border-radius:999px;padding:2px 12px;font-size:.8rem;font-weight:800;
  background:var(--tdi-ok-bg);color:var(--tdi-ok);border:1px solid var(--tdi-ok-line);white-space:nowrap;
}
html.temo-inv-redesign .status-cell{white-space:nowrap}
html.temo-inv-redesign .wh-row-actions{display:flex;align-items:center;gap:6px}
html.temo-inv-redesign .action-btn,html.temo-inv-redesign .sell-btn,html.temo-inv-redesign .edit-btn,
html.temo-inv-redesign .details-btn,html.temo-inv-redesign .whatsapp-btn,
html.temo-inv-redesign .archive-btn,html.temo-inv-redesign .delete-btn,html.temo-inv-redesign .scrap-btn{
  display:inline-flex;align-items:center;justify-content:center;min-width:38px;height:38px;
  padding:0 9px;cursor:pointer;background:var(--tdi-card);color:var(--tdi-text);
  border:1.5px solid var(--tdi-line);border-radius:11px;font-weight:800;
  transition:border-color .14s,background .14s,color .14s;
}
html.temo-inv-redesign .action-btn:hover,html.temo-inv-redesign .sell-btn:hover,
html.temo-inv-redesign .edit-btn:hover,html.temo-inv-redesign .details-btn:hover,
html.temo-inv-redesign .whatsapp-btn:hover,html.temo-inv-redesign .archive-btn:hover{
  border-color:var(--tdi-gold);background:var(--tdi-gold-soft);color:var(--tdi-green);
}
html.temo-inv-redesign[data-theme="dark"] .action-btn:hover,
html.temo-inv-redesign[data-theme="dark"] .sell-btn:hover,
html.temo-inv-redesign[data-theme="dark"] .edit-btn:hover,
html.temo-inv-redesign[data-theme="dark"] .details-btn:hover,
html.temo-inv-redesign[data-theme="dark"] .whatsapp-btn:hover,
html.temo-inv-redesign[data-theme="dark"] .archive-btn:hover{background:rgba(215,161,60,.15);color:var(--tdi-gold)}
html.temo-inv-redesign .delete-btn,html.temo-inv-redesign .scrap-btn{color:var(--tdi-danger);border-color:var(--tdi-danger-line)}
html.temo-inv-redesign .delete-btn:hover,html.temo-inv-redesign .scrap-btn:hover{
  background:var(--tdi-danger);color:#fff;border-color:var(--tdi-danger);
}
html.temo-inv-redesign .skeleton-text,html.temo-inv-redesign .skeleton-badge,
html.temo-inv-redesign .skeleton-actions{
  background:linear-gradient(90deg,var(--tdi-card-2),var(--tdi-gold-soft),var(--tdi-card-2));
  border-radius:8px;min-height:16px;
}

/* ترقيم الصفحات */
html.temo-inv-redesign .pagination-controls{
  display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;
  padding:12px 14px;background:var(--tdi-card-2);border-top:1px solid var(--tdi-line);
}
html.temo-inv-redesign #prevPage,html.temo-inv-redesign #nextPage{
  background:var(--tdi-green) !important;color:var(--tdi-cream) !important;
  border:1px solid var(--tdi-green) !important;border-radius:12px !important;
  padding:10px 20px !important;font-family:var(--tdi-head);font-weight:800;cursor:pointer;
  box-shadow:inset 0 -3px 0 rgba(215,161,60,.85);
}
html.temo-inv-redesign #prevPage:hover,html.temo-inv-redesign #nextPage:hover{filter:brightness(1.15)}
html.temo-inv-redesign #prevPage:disabled,html.temo-inv-redesign #nextPage:disabled{
  opacity:.45;cursor:not-allowed;filter:none;
}
html.temo-inv-redesign #pageInfo{color:var(--tdi-muted) !important;font-weight:700;text-align:center}
html.temo-inv-redesign .page-numbers{display:inline-flex;gap:5px;align-items:center}
html.temo-inv-redesign .page-numbers button{
  min-width:38px;height:38px;padding:0 10px;cursor:pointer;background:var(--tdi-card);
  color:var(--tdi-text);border:1.5px solid var(--tdi-line);border-radius:11px;font-weight:800;
  transition:border-color .14s,background .14s,color .14s;
}
html.temo-inv-redesign .page-numbers button:hover{border-color:var(--tdi-gold)}
html.temo-inv-redesign .page-numbers button.current{
  background:var(--tdi-green);color:var(--tdi-gold);border-color:var(--tdi-green);
}
html.temo-inv-redesign .page-gap{color:var(--tdi-muted);font-weight:800}
html.temo-inv-redesign #pageJump{
  width:64px;height:40px;padding:0 8px;background:var(--tdi-field) !important;
  color:var(--tdi-text) !important;border:1.5px solid var(--tdi-line) !important;
  border-radius:11px !important;text-align:center;font-weight:800;
}
html.temo-inv-redesign #viewAllBtn{
  background:var(--tdi-gold-soft) !important;color:#6d4c0d !important;
  border:1.5px solid var(--tdi-gold) !important;border-radius:11px !important;
  padding:9px 16px !important;font-family:var(--tdi-head);font-weight:800;cursor:pointer;
}
html.temo-inv-redesign[data-theme="dark"] #viewAllBtn{background:rgba(215,161,60,.16) !important;color:var(--tdi-gold) !important}

/* حالة فارغة */
html.temo-inv-redesign .wh-empty{
  text-align:center;padding:58px 22px;margin-top:14px;color:var(--tdi-muted);
  background:var(--tdi-card);border:1.5px dashed var(--tdi-line);border-radius:18px;
}
html.temo-inv-redesign .wh-empty-ico{color:#9a6a14;display:flex;justify-content:center;margin-bottom:12px}
html.temo-inv-redesign[data-theme="dark"] .wh-empty-ico{color:var(--tdi-gold)}
html.temo-inv-redesign .wh-empty-ico svg{width:52px;height:52px}
html.temo-inv-redesign .wh-empty-title{
  color:var(--tdi-text);font-family:var(--tdi-head);font-weight:800;font-size:1.15rem;margin-bottom:6px;
}
html.temo-inv-redesign .wh-empty-hint{color:var(--tdi-muted);font-weight:600}

/* مودالات المخزون */
html.temo-inv-redesign .modal,html.temo-inv-redesign .device-transfer-overlay,
html.temo-inv-redesign #deviceImportModal,html.temo-inv-redesign #bulkAddModal{
  background:rgba(7,26,23,.62) !important;backdrop-filter:blur(3px);
}
html.temo-inv-redesign .modal-content,html.temo-inv-redesign .bulk-modal-content{
  background:var(--tdi-card) !important;color:var(--tdi-text);
  border:1px solid var(--tdi-line) !important;border-radius:20px !important;
  box-shadow:0 28px 70px rgba(7,26,23,.4) !important;overflow:hidden;
  font-family:var(--tdi-body);
}
html.temo-inv-redesign .modal-header,html.temo-inv-redesign .bulk-modal-header{
  display:flex;align-items:center;gap:12px;padding:16px 20px !important;
  background:linear-gradient(120deg,var(--tdi-green),var(--tdi-green-2)) !important;
  border-bottom:2px solid var(--tdi-gold) !important;color:var(--tdi-cream);
}
html.temo-inv-redesign .modal-title,html.temo-inv-redesign .modal-header h2,
html.temo-inv-redesign .bulk-modal-header h3,html.temo-inv-redesign .modal-header-title{
  color:var(--tdi-cream) !important;font-family:var(--tdi-head);font-weight:800;margin:0;
}
html.temo-inv-redesign .modal-header-title *{color:var(--tdi-cream) !important}
html.temo-inv-redesign .modal-close,html.temo-inv-redesign .bulk-modal-header button,
html.temo-inv-redesign .modal-header > button{
  flex:none;width:40px;height:40px;cursor:pointer;border-radius:12px;
  background:rgba(246,242,234,.08) !important;color:var(--tdi-cream) !important;
  border:1px solid rgba(246,242,234,.3) !important;font-size:1.3rem;line-height:1;
  transition:background .14s,border-color .14s;
}
html.temo-inv-redesign .modal-close:hover,html.temo-inv-redesign .bulk-modal-header button:hover,
html.temo-inv-redesign .modal-header > button:hover{
  background:rgba(179,64,47,.3) !important;border-color:#e08a7d !important;color:#fff !important;
}
html.temo-inv-redesign .modal-body,html.temo-inv-redesign .bulk-modal-body{
  background:var(--tdi-bg);color:var(--tdi-text);padding:18px 20px !important;
}
html.temo-inv-redesign .modal-actions,html.temo-inv-redesign .modal-footer,
html.temo-inv-redesign .bulk-modal-footer{
  display:flex;align-items:center;justify-content:flex-end;gap:10px;flex-wrap:wrap;
  padding:14px 20px !important;background:var(--tdi-card) !important;
  border-top:1px solid var(--tdi-line) !important;
}
html.temo-inv-redesign .bulk-modal-footer button{
  min-height:48px;padding:12px 24px;cursor:pointer;border-radius:14px;
  font-family:var(--tdi-head);font-weight:800;font-size:.98rem;
  transition:filter .14s,border-color .14s,color .14s;
}
html.temo-inv-redesign .bulk-modal-footer button:first-child{
  background:var(--tdi-card) !important;color:var(--tdi-text) !important;
  border:1.5px solid var(--tdi-line) !important;
}
html.temo-inv-redesign .bulk-modal-footer button:first-child:hover{
  border-color:var(--tdi-danger-line) !important;color:var(--tdi-danger) !important;
}
html.temo-inv-redesign .bulk-modal-footer button:last-child{
  background:linear-gradient(120deg,var(--tdi-gold),#c48f2e) !important;
  color:var(--tdi-green) !important;border:1px solid var(--tdi-gold) !important;
  box-shadow:0 12px 24px rgba(215,161,60,.3),inset 0 -3px 0 rgba(10,46,42,.3);
}
html.temo-inv-redesign .bulk-modal-footer button:last-child:hover{filter:brightness(1.05)}
html.temo-inv-redesign .modal-footer button{
  min-height:46px;padding:11px 22px;cursor:pointer;border-radius:13px;
  font-family:var(--tdi-head);font-weight:800;
  background:var(--tdi-card) !important;color:var(--tdi-text) !important;
  border:1.5px solid var(--tdi-line) !important;
  transition:filter .14s,border-color .14s,color .14s;
}
html.temo-inv-redesign .modal-footer button:hover{border-color:var(--tdi-gold) !important}
html.temo-inv-redesign #btnExecuteDeviceTransfer,html.temo-inv-redesign #btnApplyAveragePrices{
  background:linear-gradient(120deg,var(--tdi-gold),#c48f2e) !important;
  color:var(--tdi-green) !important;border-color:var(--tdi-gold) !important;
  box-shadow:0 12px 24px rgba(215,161,60,.3),inset 0 -3px 0 rgba(10,46,42,.3);
}
html.temo-inv-redesign #btnConfirmEdit{
  background:linear-gradient(120deg,var(--tdi-green-2),var(--tdi-green)) !important;
  color:var(--tdi-cream) !important;border-color:var(--tdi-green) !important;
  box-shadow:inset 0 -3px 0 rgba(215,161,60,.85);
}

/* حقول النماذج المجمّعة */
html.temo-inv-redesign .form-group,html.temo-inv-redesign .bulk-form-group{margin-bottom:13px}
html.temo-inv-redesign .form-label,html.temo-inv-redesign .bulk-form-group label{
  display:block;color:var(--tdi-green) !important;font-family:var(--tdi-head);
  font-weight:700;font-size:.92rem;margin-bottom:7px;
}
html.temo-inv-redesign[data-theme="dark"] .form-label,
html.temo-inv-redesign[data-theme="dark"] .bulk-form-group label{color:var(--tdi-cream) !important}
html.temo-inv-redesign .input,html.temo-inv-redesign .select,
html.temo-inv-redesign .modal-body input:not([type="checkbox"]):not([type="radio"]):not([type="file"]),
html.temo-inv-redesign .modal-body select,html.temo-inv-redesign .modal-body textarea,
html.temo-inv-redesign .bulk-modal-body input:not([type="checkbox"]):not([type="radio"]),
html.temo-inv-redesign .bulk-modal-body select,html.temo-inv-redesign .bulk-modal-body textarea{
  width:100%;box-sizing:border-box;min-height:48px;padding:11px 14px;
  background:var(--tdi-field) !important;color:var(--tdi-text) !important;
  border:1.5px solid var(--tdi-line) !important;border-radius:13px !important;
  font-size:.98rem;font-weight:600;
  transition:border-color .14s,box-shadow .14s;
}
html.temo-inv-redesign .modal-body textarea,html.temo-inv-redesign .bulk-modal-body textarea{
  min-height:76px;resize:vertical;line-height:1.7;
}
html.temo-inv-redesign .input:hover,html.temo-inv-redesign .select:hover,
html.temo-inv-redesign .modal-body input:hover,html.temo-inv-redesign .modal-body select:hover,
html.temo-inv-redesign .modal-body textarea:hover,
html.temo-inv-redesign .bulk-modal-body input:hover,html.temo-inv-redesign .bulk-modal-body select:hover{
  border-color:var(--tdi-gold) !important;
}
html.temo-inv-redesign .input:focus,html.temo-inv-redesign .select:focus,
html.temo-inv-redesign .modal-body input:focus,html.temo-inv-redesign .modal-body select:focus,
html.temo-inv-redesign .modal-body textarea:focus,
html.temo-inv-redesign .bulk-modal-body input:focus,html.temo-inv-redesign .bulk-modal-body select:focus{
  outline:0;border-color:var(--tdi-green) !important;box-shadow:0 0 0 4px rgba(215,161,60,.25);
}
html.temo-inv-redesign[data-theme="dark"] .input:focus,html.temo-inv-redesign[data-theme="dark"] .select:focus,
html.temo-inv-redesign[data-theme="dark"] .modal-body input:focus,
html.temo-inv-redesign[data-theme="dark"] .modal-body select:focus,
html.temo-inv-redesign[data-theme="dark"] .modal-body textarea:focus,
html.temo-inv-redesign[data-theme="dark"] .bulk-modal-body input:focus,
html.temo-inv-redesign[data-theme="dark"] .bulk-modal-body select:focus{border-color:var(--tdi-gold) !important}
html.temo-inv-redesign .input::placeholder,html.temo-inv-redesign .modal-body input::placeholder,
html.temo-inv-redesign .modal-body textarea::placeholder,
html.temo-inv-redesign .bulk-modal-body input::placeholder{color:var(--tdi-muted)}
html.temo-inv-redesign .modal-body input[type="checkbox"],html.temo-inv-redesign .modal-body input[type="radio"],
html.temo-inv-redesign .bulk-modal-body input[type="checkbox"]{
  width:19px;height:19px;cursor:pointer;accent-color:var(--tdi-green);vertical-align:middle;
}
html.temo-inv-redesign[data-theme="dark"] .modal-body input[type="checkbox"],
html.temo-inv-redesign[data-theme="dark"] .modal-body input[type="radio"],
html.temo-inv-redesign[data-theme="dark"] .bulk-modal-body input[type="checkbox"]{accent-color:var(--tdi-gold)}
html.temo-inv-redesign .modal-body input:disabled,html.temo-inv-redesign .modal-body select:disabled,
html.temo-inv-redesign .bulk-modal-body input:disabled,html.temo-inv-redesign .bulk-modal-body select:disabled{
  opacity:.55;cursor:not-allowed;
}
html.temo-inv-redesign .wh-field-hint{color:var(--tdi-muted);font-size:.84rem;font-weight:600}
html.temo-inv-redesign .wh-field-code{
  background:var(--tdi-gold-soft);color:#6d4c0d;border:1px solid var(--tdi-gold);
  border-radius:9px;padding:1px 9px;font-weight:800;
}
html.temo-inv-redesign[data-theme="dark"] .wh-field-code{background:rgba(215,161,60,.16);color:var(--tdi-gold)}

/* تتبّع جهاز */
html.temo-inv-redesign .track-msg{
  border-radius:14px;padding:13px 15px;margin-top:12px;font-weight:700;
  background:var(--tdi-ok-bg);color:var(--tdi-text);border:1px solid var(--tdi-ok-line);
}
html.temo-inv-redesign .track-msg--warn{background:var(--tdi-gold-soft);border-color:var(--tdi-gold)}
html.temo-inv-redesign[data-theme="dark"] .track-msg--warn{background:rgba(215,161,60,.14)}
html.temo-inv-redesign .track-msg--err{background:var(--tdi-danger-bg);border-color:var(--tdi-danger-line);color:var(--tdi-danger)}
html.temo-inv-redesign .track-picks{display:flex;flex-direction:column;gap:8px;margin-top:10px}
html.temo-inv-redesign .track-pick{
  display:flex;align-items:center;gap:10px;padding:11px 13px;cursor:pointer;
  background:var(--tdi-card);border:1.5px solid var(--tdi-line);border-radius:13px;color:var(--tdi-text);
  transition:border-color .14s,background .14s;
}
html.temo-inv-redesign .track-pick:hover{border-color:var(--tdi-gold);background:var(--tdi-gold-soft)}
html.temo-inv-redesign[data-theme="dark"] .track-pick:hover{background:rgba(215,161,60,.15)}

/* تفاصيل الجهاز وسجلّه */
html.temo-inv-redesign .detail-section{
  background:var(--tdi-card);border:1px solid var(--tdi-line);border-radius:16px;
  padding:15px 17px;margin-bottom:13px;color:var(--tdi-text);
}
html.temo-inv-redesign .detail-section-title{
  color:var(--tdi-green);font-family:var(--tdi-head);font-weight:800;font-size:1.02rem;
  padding-bottom:10px;margin-bottom:12px;border-bottom:2px solid var(--tdi-gold-soft);
}
html.temo-inv-redesign[data-theme="dark"] .detail-section-title{color:var(--tdi-cream);border-bottom-color:rgba(215,161,60,.3)}
html.temo-inv-redesign .info-row{
  display:flex;align-items:center;justify-content:space-between;gap:14px;
  padding:9px 13px;margin-bottom:7px;border:1px solid var(--tdi-line);
  border-radius:12px;background:var(--tdi-card-2) !important;
}
html.temo-inv-redesign .info-row:last-child{border-bottom:0}
html.temo-inv-redesign .info-label{color:var(--tdi-muted);font-weight:700}
html.temo-inv-redesign .info-value{color:var(--tdi-text);font-weight:800;text-align:left}
html.temo-inv-redesign .hist-card{
  background:var(--tdi-card-2);border:1px solid var(--tdi-line);border-radius:14px;
  padding:13px 15px;margin-bottom:10px;color:var(--tdi-text);
}
html.temo-inv-redesign .hist-head{
  display:flex;align-items:center;justify-content:space-between;gap:10px;
  font-family:var(--tdi-head);font-weight:800;color:var(--tdi-green);margin-bottom:8px;
}
html.temo-inv-redesign[data-theme="dark"] .hist-head{color:var(--tdi-cream)}
html.temo-inv-redesign .hist-line{
  display:flex;justify-content:space-between;gap:12px;padding:5px 0;
  border-bottom:1px dashed var(--tdi-line);color:var(--tdi-text);
}
html.temo-inv-redesign .hist-line:last-child{border-bottom:0}
html.temo-inv-redesign .hist-line .num{font-weight:800;color:var(--tdi-green)}
html.temo-inv-redesign[data-theme="dark"] .hist-line .num{color:var(--tdi-gold)}
html.temo-inv-redesign .hist-note{color:var(--tdi-muted);font-size:.88rem;margin-top:8px}

/* تحويل جماعي + توحيد أسعار */
html.temo-inv-redesign .device-transfer-item{
  display:flex;align-items:center;gap:10px;padding:10px 13px;
  border-bottom:1px solid var(--tdi-line);color:var(--tdi-text);background:var(--tdi-card);
}
html.temo-inv-redesign .device-transfer-item:last-child{border-bottom:0}
html.temo-inv-redesign .device-transfer-remove{
  margin-inline-start:auto;cursor:pointer;background:var(--tdi-danger-bg);color:var(--tdi-danger);
  border:1px solid var(--tdi-danger-line);border-radius:10px;padding:6px 12px;font-weight:800;
  transition:background .14s,color .14s;
}
html.temo-inv-redesign .device-transfer-remove:hover{background:var(--tdi-danger);color:#fff}
html.temo-inv-redesign #deviceTransferItemsList,html.temo-inv-redesign #avgDevicesList{
  background:var(--tdi-card) !important;border:1px solid var(--tdi-line) !important;border-radius:14px !important;
}
html.temo-inv-redesign #avgTotalCost,html.temo-inv-redesign #avgMinCost,html.temo-inv-redesign #avgMaxCost,
html.temo-inv-redesign #avgAvgCost,html.temo-inv-redesign #avgTotalPrice,html.temo-inv-redesign #avgMinPrice,
html.temo-inv-redesign #avgMaxPrice,html.temo-inv-redesign #avgAvgPrice,html.temo-inv-redesign #avgExpectedProfit{
  color:var(--tdi-green);font-family:var(--tdi-head);font-weight:800;
}
html.temo-inv-redesign[data-theme="dark"] #avgTotalCost,html.temo-inv-redesign[data-theme="dark"] #avgAvgCost,
html.temo-inv-redesign[data-theme="dark"] #avgTotalPrice,html.temo-inv-redesign[data-theme="dark"] #avgAvgPrice,
html.temo-inv-redesign[data-theme="dark"] #avgExpectedProfit{color:var(--tdi-gold)}

/* استيراد Excel */
html.temo-inv-redesign #deviceImportModal > div{
  background:var(--tdi-card) !important;color:var(--tdi-text);
  border:1px solid var(--tdi-line) !important;border-radius:20px !important;
  box-shadow:0 28px 70px rgba(7,26,23,.4) !important;font-family:var(--tdi-body);
}
html.temo-inv-redesign #deviceImportModal h3{color:var(--tdi-green) !important;font-family:var(--tdi-head);font-weight:800}
html.temo-inv-redesign[data-theme="dark"] #deviceImportModal h3{color:var(--tdi-cream) !important}
html.temo-inv-redesign #deviceImportModal > div > div:nth-child(2) > div{
  background:var(--tdi-card-2) !important;color:var(--tdi-muted) !important;
  border:2px dashed var(--tdi-gold) !important;border-radius:16px !important;font-weight:700;
  transition:background .14s;
}
html.temo-inv-redesign #deviceImportModal > div > div:nth-child(2) > div:hover{background:var(--tdi-gold-soft) !important}
html.temo-inv-redesign[data-theme="dark"] #deviceImportModal > div > div:nth-child(2) > div:hover{background:rgba(215,161,60,.15) !important}
html.temo-inv-redesign #deviceSelectedFileInfo{
  background:var(--tdi-ok-bg) !important;border:1px solid var(--tdi-ok-line) !important;border-radius:13px !important;
}
html.temo-inv-redesign #deviceSelectedFileName{color:var(--tdi-text) !important;font-weight:800}
html.temo-inv-redesign #executeDeviceImportBtn{
  background:linear-gradient(120deg,var(--tdi-gold),#c48f2e) !important;
  color:var(--tdi-green) !important;border:1px solid var(--tdi-gold) !important;
  border-radius:13px !important;font-family:var(--tdi-head);font-weight:800;
  box-shadow:0 12px 24px rgba(215,161,60,.3),inset 0 -3px 0 rgba(10,46,42,.3);
}
html.temo-inv-redesign #executeDeviceImportBtn:disabled{opacity:.45 !important;cursor:not-allowed;box-shadow:none}
html.temo-inv-redesign #dirOk{
  background:linear-gradient(120deg,var(--tdi-gold),#c48f2e) !important;color:var(--tdi-green) !important;
  border:1px solid var(--tdi-gold) !important;border-radius:12px !important;
  font-family:var(--tdi-head);font-weight:800;cursor:pointer;
}
html.temo-inv-redesign #dirCsv{
  background:var(--tdi-card) !important;color:var(--tdi-text) !important;
  border:1.5px solid var(--tdi-line) !important;border-radius:12px !important;
  font-family:var(--tdi-head);font-weight:800;cursor:pointer;
}

/* إضافة متعددة */
html.temo-inv-redesign #bulkAddModal .bulk-modal-header{
  background:linear-gradient(120deg,var(--tdi-green),var(--tdi-green-2)) !important;
  border-bottom:2px solid var(--tdi-gold) !important;padding:16px 20px !important;
}
html.temo-inv-redesign #bulkAddModal .bulk-modal-header h3{color:var(--tdi-cream) !important}
html.temo-inv-redesign #bulkAddModal .bulk-modal-header > button{
  background:rgba(246,242,234,.08) !important;color:var(--tdi-cream) !important;
  border:1px solid rgba(246,242,234,.3) !important;border-radius:12px !important;
  width:40px !important;height:40px !important;
}
html.temo-inv-redesign #bulkAddModal .bulk-modal-header > button:hover{
  background:rgba(179,64,47,.3) !important;border-color:#e08a7d !important;color:#fff !important;
}
html.temo-inv-redesign #bulkAddModal .bulk-modal-body{background:var(--tdi-bg) !important}
html.temo-inv-redesign #bulkAddModal .bulk-modal-footer{background:var(--tdi-card) !important}
html.temo-inv-redesign .bulk-section{
  background:var(--tdi-card) !important;border:1px solid var(--tdi-line) !important;
  border-radius:16px !important;padding:16px !important;margin-bottom:14px !important;color:var(--tdi-text);
}
html.temo-inv-redesign .bulk-section-title{
  display:flex;align-items:center;gap:9px;color:var(--tdi-green) !important;
  font-family:var(--tdi-head);font-weight:800;font-size:1rem;margin-bottom:13px;
}
html.temo-inv-redesign[data-theme="dark"] .bulk-section-title{color:var(--tdi-cream) !important}
html.temo-inv-redesign .bulk-shared-toggle{
  margin-inline-start:auto;padding:7px 15px;cursor:pointer;background:var(--tdi-card-2);
  color:var(--tdi-text);border:1.5px solid var(--tdi-line);border-radius:999px;font-weight:800;font-size:.86rem;
  transition:border-color .14s,background .14s;
}
html.temo-inv-redesign .bulk-shared-toggle:hover{border-color:var(--tdi-gold);background:var(--tdi-gold-soft)}
html.temo-inv-redesign[data-theme="dark"] .bulk-shared-toggle:hover{background:rgba(215,161,60,.15)}
html.temo-inv-redesign .bd-toolbar{display:flex;align-items:center;gap:9px;flex-wrap:wrap;margin-bottom:11px}
html.temo-inv-redesign .bd-scan{position:relative;flex:1 1 320px;min-width:220px}
html.temo-inv-redesign .bd-scan-icon{
  position:absolute;inset-inline-start:14px;top:50%;transform:translateY(-50%);
  display:inline-flex;color:#9a6a14;pointer-events:none;
}
html.temo-inv-redesign[data-theme="dark"] .bd-scan-icon{color:var(--tdi-gold)}
html.temo-inv-redesign #bulkQuickInput{padding-inline-start:44px !important}
html.temo-inv-redesign .bd-btn{
  min-height:48px;padding:11px 19px;cursor:pointer;background:var(--tdi-card);
  color:var(--tdi-text);border:1.5px solid var(--tdi-line);border-radius:13px;font-weight:800;
  transition:border-color .14s,background .14s,filter .14s;
}
html.temo-inv-redesign .bd-btn:hover{border-color:var(--tdi-gold);background:var(--tdi-gold-soft)}
html.temo-inv-redesign[data-theme="dark"] .bd-btn:hover{background:rgba(215,161,60,.15)}
html.temo-inv-redesign .bd-btn-add{
  background:linear-gradient(120deg,var(--tdi-green-2),var(--tdi-green)) !important;color:var(--tdi-cream) !important;
  border-color:var(--tdi-green);box-shadow:inset 0 -3px 0 rgba(215,161,60,.85);
}
html.temo-inv-redesign .bd-btn-add:hover{background:var(--tdi-green-2);filter:brightness(1.12)}
html.temo-inv-redesign .bulk-mixed-toggle{
  display:inline-flex;align-items:center;gap:9px;cursor:pointer;font-weight:800;color:var(--tdi-text);
  background:var(--tdi-card-2);border:1.5px solid var(--tdi-line);border-radius:999px;padding:9px 16px;
}
html.temo-inv-redesign .bd-color-all{display:inline-flex;align-items:center;gap:8px;font-weight:800;color:var(--tdi-text)}
html.temo-inv-redesign .bd-color-all input{width:130px !important}
html.temo-inv-redesign .bd-color-all button{
  min-height:48px;padding:11px 18px;cursor:pointer;background:var(--tdi-card);color:var(--tdi-text);
  border:1.5px solid var(--tdi-line);border-radius:13px;font-weight:800;
  transition:border-color .14s,background .14s;
}
html.temo-inv-redesign .bd-color-all button:hover{border-color:var(--tdi-gold);background:var(--tdi-gold-soft)}
html.temo-inv-redesign[data-theme="dark"] .bd-color-all button:hover{background:rgba(215,161,60,.15)}
html.temo-inv-redesign .bd-count-chip{
  background:var(--tdi-green);color:var(--tdi-gold);border-radius:999px;
  padding:6px 16px;font-family:var(--tdi-head);font-weight:800;margin-inline-start:auto;
}
html.temo-inv-redesign .bd-list{display:flex;flex-direction:column;gap:9px}
html.temo-inv-redesign .bd-line{
  background:var(--tdi-card-2);border:1px solid var(--tdi-line);border-radius:14px;
  padding:11px 13px;color:var(--tdi-text);
}
html.temo-inv-redesign .bd-line-mixed{border-color:var(--tdi-gold)}
html.temo-inv-redesign .bd-mixed-tag{
  background:var(--tdi-gold-soft);color:#6d4c0d;border:1px solid var(--tdi-gold);
  border-radius:999px;padding:1px 11px;font-size:.78rem;font-weight:800;
}
html.temo-inv-redesign[data-theme="dark"] .bd-mixed-tag{background:rgba(215,161,60,.16);color:var(--tdi-gold)}
html.temo-inv-redesign .bd-state{font-weight:800;color:var(--tdi-muted)}
html.temo-inv-redesign .delete-row-btn{
  cursor:pointer;background:var(--tdi-danger-bg);color:var(--tdi-danger);
  border:1px solid var(--tdi-danger-line);border-radius:10px;padding:7px 13px;font-weight:800;
  transition:background .14s,color .14s;
}
html.temo-inv-redesign .delete-row-btn:hover{background:var(--tdi-danger);color:#fff}
html.temo-inv-redesign .bd-empty{
  text-align:center;padding:38px 20px;color:var(--tdi-muted);background:var(--tdi-card-2);
  border:1.5px dashed var(--tdi-line);border-radius:16px;font-family:var(--tdi-head);font-weight:700;
}
html.temo-inv-redesign .bulk-summary{
  display:flex;gap:12px;flex-wrap:wrap;margin-top:14px;
  background:linear-gradient(120deg,var(--tdi-green),var(--tdi-green-2));
  border:1px solid rgba(215,161,60,.45);border-radius:16px;padding:14px 18px;color:var(--tdi-cream);
}
html.temo-inv-redesign .bulk-summary-item{font-weight:700;color:rgba(246,242,234,.88)}
html.temo-inv-redesign .bulk-summary-value{
  color:var(--tdi-gold);font-family:var(--tdi-head);font-weight:800;font-size:1.12rem;
}

/* قائمة سياق + ديناميكية: بيع سريع/واتساب/تأكيد/تنبيه/تحميل */
html.temo-inv-redesign .context-menu{
  background:var(--tdi-card);border:1px solid var(--tdi-line);border-radius:15px;
  box-shadow:0 22px 48px rgba(10,46,42,.24);padding:6px;color:var(--tdi-text);min-width:190px;
}
html.temo-inv-redesign .context-menu-item{
  display:flex;align-items:center;gap:10px;padding:10px 12px;cursor:pointer;border-radius:10px;
  font-weight:700;color:var(--tdi-text);transition:background .14s,color .14s;
}
html.temo-inv-redesign .context-menu-item:hover{background:var(--tdi-gold-soft);color:var(--tdi-green)}
html.temo-inv-redesign[data-theme="dark"] .context-menu-item:hover{background:rgba(215,161,60,.15);color:var(--tdi-gold)}
html.temo-inv-redesign .context-menu-item .icon{display:inline-flex;color:#9a6a14}
html.temo-inv-redesign[data-theme="dark"] .context-menu-item .icon{color:var(--tdi-gold)}
html.temo-inv-redesign #sellOptionsModal,html.temo-inv-redesign #waShareModalContainer > div > div{
  font-family:var(--tdi-body);color:var(--tdi-text);
}
html.temo-inv-redesign #addToCartBtn,html.temo-inv-redesign #waShareSend{
  background:linear-gradient(120deg,var(--tdi-gold),#c48f2e) !important;
  color:var(--tdi-green) !important;border:1px solid var(--tdi-gold) !important;
  border-radius:13px !important;font-family:var(--tdi-head);font-weight:800;cursor:pointer;
  box-shadow:0 12px 24px rgba(215,161,60,.3),inset 0 -3px 0 rgba(10,46,42,.3);
}
html.temo-inv-redesign #cancelSellBtn,html.temo-inv-redesign #waShareCancel{
  background:var(--tdi-card) !important;color:var(--tdi-text) !important;
  border:1.5px solid var(--tdi-line) !important;border-radius:13px !important;
  font-family:var(--tdi-head);font-weight:800;cursor:pointer;
}
html.temo-inv-redesign .wa-sug{
  background:var(--tdi-card);border:1px solid var(--tdi-line);border-radius:13px;
  box-shadow:0 16px 36px rgba(10,46,42,.18);color:var(--tdi-text);
}
html.temo-inv-redesign .confirm-dialog-content{
  background:var(--tdi-card) !important;color:var(--tdi-text) !important;
  border:1px solid var(--tdi-line) !important;border-radius:20px !important;
  box-shadow:0 28px 70px rgba(7,26,23,.4) !important;font-family:var(--tdi-body);
}
html.temo-inv-redesign #toast-container > div > div{
  background:var(--tdi-green) !important;color:var(--tdi-cream) !important;
  border:1px solid rgba(215,161,60,.55) !important;border-radius:15px !important;
  box-shadow:0 16px 36px rgba(7,26,23,.35) !important;font-family:var(--tdi-body);font-weight:700;
}
html.temo-inv-redesign #loading-spinner{color:var(--tdi-gold);font-family:var(--tdi-head);font-weight:800}

@media (max-width:1200px){
  html.temo-inv-redesign .wh-toolbar .wh-search{flex-basis:240px}
}
@media (prefers-reduced-motion:reduce){
  html.temo-inv-redesign *,html.temo-inv-redesign *::before,html.temo-inv-redesign *::after{
    animation-duration:.01ms !important;animation-iteration-count:1 !important;
    transition-duration:.01ms !important;scroll-behavior:auto !important;
  }
}
`;

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
      HOME_IDS, INVENTORY_IDS, SHELL_IDS, HOME_MODAL_IDS,
      INVENTORY_MODAL_IDS, DYNAMIC_IDS, SHELL_ROUTES,
      HOME_CSS, INVENTORY_CSS, SHELL_CSS,
    };
    return;
  }

  const ICONS = {
    box: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="m12 2.8 8.5 4.7v9L12 21.2l-8.5-4.7v-9Z"/><path d="m3.5 7.5 8.5 4.7 8.5-4.7M12 12.2v9"/></svg>',
    list: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M8.5 6h12M8.5 12h12M8.5 18h12"/><path d="M3.8 6h.01M3.8 12h.01M3.8 18h.01"/></svg>',
    grid: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect x="3.5" y="3.5" width="7" height="7" rx="1.8"/><rect x="13.5" y="3.5" width="7" height="7" rx="1.8"/><rect x="3.5" y="13.5" width="7" height="7" rx="1.8"/><rect x="13.5" y="13.5" width="7" height="7" rx="1.8"/></svg>',
    copy: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>',
    cut: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><circle cx="6" cy="6" r="2.8"/><circle cx="6" cy="18" r="2.8"/><path d="M8.2 7.8 20 19M8.2 16.2 20 5"/></svg>',
    paste: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect x="5" y="4.5" width="14" height="17" rx="2"/><path d="M9 4.5V3h6v1.5M9 11h6M9 15h4"/></svg>',
    scan: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M4 8V5.5A1.5 1.5 0 0 1 5.5 4H8M16 4h2.5A1.5 1.5 0 0 1 20 5.5V8M20 16v2.5a1.5 1.5 0 0 1-1.5 1.5H16M8 20H5.5A1.5 1.5 0 0 1 4 18.5V16M4 12h16"/></svg>',
  };

  function iconSpan(name) {
    const span = document.createElement('span');
    span.className = 'tdi-btn-icon';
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

  /* صفحة المخزون: تنسيق + أيقونات SVG جديدة مكان إيموجي العرض الثابت
     وحده (رأس الصفحة/تبديل العرض/قائمة السياق/مسح الإضافة المتعددة).
     النصوص والمعالجات والقيم باقية؛ لا عقدة تُحذف أو تُستبدل. */
  function applyInventory() {
    if (document.documentElement.classList.contains('temo-inv-redesign')) return;
    injectStyle(INVENTORY_CSS, 'tdi-inv-style');
    document.documentElement.classList.add('temo-inv-redesign');

    const headIcon = document.querySelector('.wh-ico');
    if (headIcon && !headIcon.querySelector('.tdi-btn-icon')) {
      headIcon.textContent = '';
      headIcon.appendChild(iconSpan('box'));
    }
    document.querySelectorAll('#invViewToggle button[data-view]').forEach((btn) => {
      if (btn.querySelector('.tdi-btn-icon')) return;
      const first = btn.firstChild;
      if (first && first.nodeType === 3) {
        first.textContent = first.textContent.replace(/^[^\u0600-\u06FFA-Za-z0-9]+/, '');
      }
      btn.insertBefore(
        iconSpan(btn.getAttribute('data-view') === 'groups' ? 'grid' : 'list'),
        btn.firstChild
      );
    });
    document.querySelectorAll('#contextMenu .context-menu-item').forEach((item) => {
      const icon = item.querySelector('.icon');
      const name = item.getAttribute('data-action');
      if (!icon || !ICONS[name] || icon.querySelector('.tdi-btn-icon')) return;
      icon.textContent = '';
      icon.appendChild(iconSpan(name));
    });
    const scanIcon = document.querySelector('.bd-scan-icon');
    if (scanIcon && !scanIcon.querySelector('.tdi-btn-icon')) {
      scanIcon.textContent = '';
      scanIcon.appendChild(iconSpan('scan'));
    }
  }

  /* الشِل: الشكل الجديد يعمل فقط ومسار الرئيسية/المخزون نشط، ويزول
     فور مغادرته. المراقبة على كلاسات التنقل وحدها — لا حدث نقر ولا
     منطق جديد. الرئيسية fragment داخل الشِل فتُنسَّق من هنا. */
  function applyShell() {
    if (document.documentElement.classList.contains('temo-di-shell-ready')) return;
    document.documentElement.classList.add('temo-di-shell-ready');
    injectStyle(SHELL_CSS + HOME_CSS, 'tdi-shell-style');
    const sync = () => {
      const active = document.querySelector('#app-dock .nav-item.active');
      const route = active ? active.getAttribute('data-route') : null;
      const on = SHELL_ROUTES.indexOf(route) >= 0;
      document.documentElement.classList.toggle('temo-di-shell', on);
      document.documentElement.classList.toggle('temo-di-shell-home', route === 'home');
      document.documentElement.classList.toggle(
        'temo-di-shell-inventory',
        route === 'inventory' || route === 'storage-devices'
      );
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
    if (document.getElementById('openAddModal')
      && document.querySelector('.wh-wrap')) applyInventory();
    else if (document.getElementById('app-dock')) applyShell();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', apply);
  } else {
    apply();
  }
})();
