'use strict';
/* إعادة تصميم نقطة البيع — طبقة عرض مملوكة تُحقن من main.js وقت تقديم
   /pos.html و/app.html فقط؛ ملفا البائع على القرص لا يُلمسان.
   · في pos.html: تُلبس نفس عقد DOM هوية تيمو (فاتورة ثابتة داكنة يمينًا،
     منتجات يسارًا) بلا مساس بمعرّف أو معالج أو حقل أو قيمة أو ترتيب عملية.
   · في app.html (الشِل): لا تعمل إلا حين يكون مسار POS هو النشط؛ عندها
     يتحول شريط التنقل السفلي القائم نفسه إلى شريط جانبي أيمن بهوية تيمو،
     ويعود كما كان فور مغادرة POS. لا رابط جديد، ولا إظهار/إخفاء صلاحية
     يتغيّر — العناصر المخفية بالصلاحية تبقى مخفية بنفس inline style.
   لا شبكة ولا جسور ولا تخزين ولا حذف/استبدال عقد ولا إعادة تسمية.
   الأصوات القائمة (SoundFX في pos.js + زر الكتم) لا تُمس ولا يُضاف صوت. */
(function () {
  /* جرد معرّفات pos.html كاملًا — عقد التكافؤ الذي يحرسه الاختبار. */
  const ELEMENT_IDS = [
    'navHomeBtn', 'btnPurchase', 'btnTradeIn', 'btnReturn',
    'btnReceiveClient', 'btnPrintBarcode', 'userCard', 'userAvatar',
    'userName', 'userRole', 'timeCard', 'currentTime',
    'exitAppBtn', 'soundToggleBtn', 'soundOnIcon', 'soundOffIcon',
    'themeToggleBtn', 'shiftWarningBanner', 'shiftWarningText', 'inventoryTabs',
    'tabDevices', 'devicesCount', 'tabAccessories', 'accessoriesCount',
    'tabRepairParts', 'repairPartsCount', 'posBranchSearchHost', 'priceModeToggle',
    'kAvail', 'kCartCount', 'kCartTotal', 'q',
    'cond', 'accCategory', 'repairPartCategory', 'cards',
    'empty', 'mainCartPanel', 'cartCount', 'btnProfitToggle',
    'profitToggleIco', 'cartDevicesCount', 'cartAccessoriesCount', 'btnHold',
    'btnLoadHeld', 'heldBadge', 'btnQuickReturn', 'btnHelp',
    'btnClear', 'cartPreview', 'cartEmpty', 'cartItemsMini',
    'sSubtotal', 'discountRow', 'sDiscount', 'vatRow',
    'sVatRate', 'sVat', 'profitRow', 'sProfit',
    'sTotal', 'btnOpenCart', 'checkoutAmount', 'posTargetBar',
    'posTargetText', 'posTargetFill', 'btnOpenCashDrawer', 'todaySalesCount',
    'todayTotalPreview', 'btnOpenPosInvoices', 'adminAuthModal', 'adminAuthUsername',
    'adminAuthPassword', 'adminAuthError', 'adminAuthSubmitBtn', 'checkoutModal',
    'checkoutItemsCount', 'unifiedHeaderTotal', 'cartItemsCount', 'unifiedCartItems',
    'posPartyTitle', 'posPartyToggle', 'posPartyOptClient', 'posPartyOptSupplier',
    'clientSearchInput', 'checkoutClientSuggestions', 'checkoutClientSelect', 'posSupplierWrapper',
    'supplierSearchInput', 'checkoutSupplierSuggestions', 'checkoutSupplierBalance', 'checkoutSupplierBalanceLabel',
    'checkoutSupplierBalanceValue', 'posSupplierHint', 'clientInputsSection', 'checkoutName',
    'checkoutPhone', 'saveNewClientOption', 'saveNewClientCheckbox', 'checkoutClientBalance',
    'checkoutClientBalanceValue', 'loyaltyRedeemBlock', 'loyaltyBalanceLabel', 'loyaltyRedeemPoints',
    'loyaltyMaxBtn', 'loyaltyRedeemHint', 'posSellerBlock', 'checkoutSellerSelect',
    'walletSelectGroup', 'checkoutWalletSelect', 'splitPaymentSection', 'splitCash',
    'splitCashWalletSelect', 'splitCard', 'splitCardWalletSelect', 'splitTransfer',
    'splitTransferWalletSelect', 'splitTotalStatus', 'paymentDetailsBlock', 'deferredPaymentSection',
    'checkoutPaidNow', 'checkoutRemainingLabel', 'deferredRemainingDisplay', 'deferredPaymentMethodSection',
    'deferredWalletSelect', 'checkoutClientRequired', 'installmentSection', 'installmentDownPayment',
    'installmentCount', 'installmentFrequency', 'installmentStartDate', 'installmentPreview',
    'installmentRemainingPreview', 'installmentAmountPreview', 'installmentFreqLabel', 'installmentClientRequired',
    'posInvoiceNoteBlock', 'checkoutInvoiceNote', 'tradeinToggleCheckbox', 'tradeinContent',
    'tradeinDeviceType', 'tradeinTypesList', 'tradeinDeviceModel', 'tradeinDeviceImei',
    'tradeinDeviceStorage', 'tradeinRamField', 'tradeinDeviceRam', 'tradeinDeviceColor',
    'tradeinDeviceCondition', 'tradeinBatteryField', 'tradeinDeviceBattery', 'tradeinCyclesField',
    'tradeinDeviceCycles', 'tradeinDeviceValue', 'tradeinExpectedPrice', 'tradeinNotes',
    'tradeinPhotosBox', 'checkoutDiscPct', 'checkoutDiscVal', 'checkoutExtraFeesAmount',
    'checkoutExtraFeesLabel', 'invoiceSubtotalRow', 'invoiceSubtotal', 'invoiceDiscountRow',
    'invoiceDiscount', 'invoiceLoyaltyRow', 'invoiceLoyaltyPoints', 'invoiceLoyaltyValue',
    'invoiceExtraFeesRow', 'invoiceExtraFeesLabel', 'invoiceExtraFeesAmount', 'invoiceVatRow',
    'invoiceVatLabel', 'invoiceVatAmount', 'invoiceTradeinRow', 'invoiceTradeinValue',
    'checkoutGrandTotal', 'invoiceProfitRow', 'invoiceProfit', 'confirmCheckoutBtn',
    'confirmBtnAmount', 'cashDrawerModal', 'drawerCurrentUser', 'drawerCurrentDate',
    'btnFinalClose', 'btnKickPhysicalDrawer', 'drawerGrandTotal', 'closeCashDrawerModal',
    'drawerWalletsSection', 'drawerSalesCount', 'drawerDepositsTotal', 'drawerWithdrawsTotal',
    'profitCard', 'drawerProfitTotal', 'btnDrawerPosInvoices', 'transactionsSection',
    'transactionsCollapseIcon', 'transactionsTabs', 'drawerTransactionsList', 'closeCashSection',
    'closingCollapseIcon', 'closingWalletsContainer', 'closingGrandTotal', 'verifyExpectedCash',
    'verifyActualCash', 'verifyDifferenceBox', 'verifyDifferenceLabel', 'verifyDifferenceValue',
    'verifyReasonGroup', 'verifyReason', 'verifyHint', 'closeCashNotes',
    'closingFinalDesc', 'btnPrintCashReport', 'btnExecuteShiftClose', 'salesHistoryModal',
    'salesHistoryCount', 'btnCloseSalesHistory', 'salesHistoryDate', 'btnSearchSalesHistory',
    'btnTodaySales', 'btnYesterdaySales', 'btnWeekSales', 'salesHistoryList',
    'salesHistorySummary', 'salesHistoryTotal', 'btnCloseSalesHistoryFooter', 'saleDetailsModal',
    'saleDetailsNumber', 'saleDetailsContent', 'cashDepositModal', 'depositAmount',
    'depositCategory', 'depositDescription', 'cashWithdrawModal', 'withdrawAmount',
    'withdrawCategory', 'withdrawEmployeeGroup', 'withdrawEmployee', 'withdrawDescription',
    'walletTransactionModal', 'walletTxHeader', 'walletTxIcon', 'walletTxTitle',
    'walletTxBanner', 'walletTxBannerIcon', 'walletTxBannerText', 'walletIndicator',
    'walletIndicatorIcon', 'walletIndicatorName', 'walletIndicatorBalance', 'walletTxAmount',
    'walletTxAllBtn', 'walletTxAfterHint', 'walletTxCategory', 'walletTxEmployeeGroup',
    'walletTxEmployee', 'walletTxDescription', 'walletTxConfirmBtn', 'walletTxConfirmText',
    'walletTransferModal', 'transferFromWallet', 'transferFromBalance', 'transferToWallet',
    'transferToBalance', 'transferAmount', 'transferAfterHint', 'transferReason',
    'safeToDrawerModal', 'safeToDrawerSafeBalance', 'safeToDrawerWallet', 'safeToDrawerAmount',
    'safeToDrawerReason', 'safeToDrawerAdminAuth', 'safeToDrawerAdminPassword', 'drawerHistoryModal',
    'drawerHistorySummary', 'histSummaryIn', 'histSummaryOut', 'histSummaryNet',
    'histSummaryCount', 'drawerHistoryList', 'paySupplierModal', 'paySupplierSelect',
    'supplierBalanceGroup', 'supplierBalanceDisplay', 'paySupplierAmount', 'paySupplierMethod',
    'paySupplierWalletGroup', 'paySupplierWalletSelect', 'paySupplierNotes', 'receiveClientModal',
    'receiveClientSearch', 'receiveClientSuggestions', 'receiveClientId', 'receiveClientHint',
    'clientBalanceGroup', 'clientBalanceDisplay', 'receiveClientPayAllBtn', 'receiveClientAmount',
    'receiveClientAfterHint', 'receiveClientMethod', 'receiveClientWalletGroup', 'receiveClientWalletSelect',
    'receiveClientNotes', 'returnModal', 'returnInvoiceSearch', 'returnBarcodeInput',
    'returnBarcodeMsg', 'returnInvoicesList', 'returnInvoiceDetails', 'returnInvoiceInfo',
    'returnSelectAll', 'returnInvoiceItems', 'returnSummary', 'returnTotalAmount',
    'returnItemsCount', 'returnRefundEditRow', 'returnRefundCustom', 'returnFeeLine',
    'returnFeeAmount', 'returnReason', 'returnRestockBox', 'returnRestockList',
    'returnDeferredNotice', 'returnWalletSection', 'returnWalletType', 'posReturnWalletSelectGroup',
    'posReturnWalletSelect', 'confirmReturnBtn', 'purchaseModal', 'purchaseLinkedClientInfo',
    'purchaseLinkedClientName', 'purchaseClientId', 'purchaseCustomerName', 'purchaseClientSuggestions',
    'purchaseCustomerPhone', 'purchaseSaveAsClientOption', 'purchaseSaveAsClient', 'purchaseDeviceType',
    'purchaseCustomTypeField', 'purchaseCustomType', 'purchaseDeviceModel', 'purchaseDeviceStorage',
    'purchaseRamField', 'purchaseDeviceRam', 'purchaseDeviceColor', 'purchaseDeviceCondition',
    'purchaseBatteryField', 'purchaseDeviceBattery', 'purchaseCyclesField', 'purchaseDeviceCycles',
    'purchaseDeviceBox', 'purchaseDeviceImei', 'purchaseDeviceImei2', 'purchaseDeviceCost',
    'purchaseDevicePrice', 'purchaseDeviceWholesale', 'purchaseNtraTax', 'purchasePaymentMethod',
    'posPurchaseWalletSelectGroup', 'posPurchaseWalletSelect', 'purchaseDrawerInfo', 'purchaseDrawerBalance',
    'purchaseDrawerWarning', 'purchaseNotes', 'purchasePhotosBox', 'drawerWithdrawalModal',
    'withdrawalWarningTitle', 'withdrawalRequiredAmount', 'withdrawalDrawerBalanceLabel', 'withdrawalDrawerBalance',
    'withdrawalShortage', 'withdrawalAmount', 'withdrawalSafeBalanceLabel', 'withdrawalSafeBalance',
    'withdrawalAdminAuth', 'withdrawalAdminPassword', 'printPreviewModal', 'printPreviewContent',
    'barcodePrintModal', 'bprintStep1', 'bprintTypeDevice', 'bprintTypeAccessory',
    'bprintTypeRepairPart', 'bprintStep2', 'bprintSearchInput', 'bprintResults',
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
  /* مودالات pos.html الثابتة (19) والديناميكية التي يبنيها pos.js/pos-held.js. */
  const MODAL_IDS = [
    'adminAuthModal', 'checkoutModal', 'cashDrawerModal', 'closeCashDrawerModal',
    'salesHistoryModal', 'saleDetailsModal', 'cashDepositModal', 'cashWithdrawModal',
    'walletTransactionModal', 'walletTransferModal', 'safeToDrawerModal',
    'drawerHistoryModal', 'paySupplierModal', 'receiveClientModal', 'returnModal',
    'purchaseModal', 'drawerWithdrawalModal', 'printPreviewModal', 'barcodePrintModal',
  ];
  const DYNAMIC_MODAL_IDS = [
    'help-modal', 'drawerWalletGroupModal', 'deviceGroupPicker', 'deviceQtyPicker',
    'holdNameModal', 'dynamicPrintModal', 'partialSaleModal', 'postSalePrintModal',
    'postPurchasePrintModal', 'posSellerEditModal', 'walletHistoryModal',
    'shiftConfirmModal', 'shiftReportModal', 'tradeinRefundModal',
    'postReturnPrintModal', 'cashVerificationModal',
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
html.temo-pos-redesign, html.temo-pos-shell{
  --tpr-green:#0a2e2a; --tpr-green-2:#0e3d37; --tpr-green-3:#14524a;
  --tpr-cream:#f6f2ea; --tpr-gold:#d7a13c; --tpr-gold-soft:#f3e3bd;
  --tpr-bg:#f6f2ea; --tpr-card:#ffffff; --tpr-card-2:#fbf8f1;
  --tpr-text:#17302b; --tpr-muted:#687a72; --tpr-line:#e4ddd0;
  --tpr-field:#fdfbf7; --tpr-danger:#9b2c24; --tpr-danger-bg:#fdf0ee;
  --tpr-danger-line:#ecc3bd; --tpr-ok:#176b4d; --tpr-ok-bg:#eaf5ef;
  --tpr-ok-line:#bfe0cf; --tpr-shadow:0 14px 34px rgba(10,46,42,.13),0 2px 8px rgba(10,46,42,.07);
  --tpr-body:'Tajawal','Segoe UI',system-ui,sans-serif;
  --tpr-head:'Noto Kufi Arabic','Tajawal','Segoe UI',system-ui,sans-serif;
}
html.temo-pos-redesign[data-theme="dark"], html.temo-pos-shell[data-theme="dark"]{
  --tpr-bg:#071512; --tpr-card:#10241f; --tpr-card-2:#0c1d19;
  --tpr-text:#f1ead9; --tpr-muted:#a7b8ae; --tpr-line:#29463e;
  --tpr-field:#0a1a16; --tpr-danger:#f0b3ab; --tpr-danger-bg:#3a1d1a;
  --tpr-danger-line:#6b3730; --tpr-ok:#9fd8bb; --tpr-ok-bg:#143327;
  --tpr-ok-line:#2c5c46; --tpr-shadow:0 14px 34px rgba(0,0,0,.45),0 2px 8px rgba(0,0,0,.3);
}
`;

  /* ── الشِل أثناء POS فقط: الشريط السفلي القائم يصير شريطًا جانبيًا أيمن ── */
  const SHELL_CSS = FONT_FACES + TOKENS + `
html.temo-pos-shell body{font-family:var(--tpr-body);background:var(--tpr-bg);color:var(--tpr-text)}
html.temo-pos-shell body::before{display:none}
html.temo-pos-shell .custom-titlebar{
  background:var(--tpr-green);color:var(--tpr-cream);
  border-bottom:2px solid var(--tpr-gold);font-family:var(--tpr-head);
}
html.temo-pos-shell .titlebar-company,html.temo-pos-shell .titlebar-page-title{color:var(--tpr-cream)}
html.temo-pos-shell .titlebar-btn{color:var(--tpr-cream);border-radius:8px}
html.temo-pos-shell .titlebar-btn:hover{background:rgba(246,242,234,.14)}
html.temo-pos-shell .titlebar-btn.close:hover{background:#b3402f;color:#fff}
html.temo-pos-shell .main-content{margin-right:218px;background:var(--tpr-bg)}
html.temo-pos-shell body.fullscreen-mode .main-content{margin-right:0}
html.temo-pos-shell body.fullscreen-mode .bottom-dock{display:none !important}

/* الشريط الجانبي الأيمن: نفس عقد #app-dock، موضع وشكل جديدان فقط */
html.temo-pos-shell .bottom-dock{
  position:fixed;top:44px;right:0;bottom:0;width:218px;z-index:400;
  display:flex;flex-direction:column;align-items:stretch;justify-content:flex-start;
  gap:0;padding:14px 12px 12px;overflow-y:auto;overflow-x:hidden;
  background:linear-gradient(180deg,var(--tpr-green) 0%,#082420 100%);
  border-top:0;border-left:1px solid rgba(215,161,60,.35);
  box-shadow:-8px 0 26px rgba(10,46,42,.22);color:var(--tpr-cream);
  scrollbar-width:thin;scrollbar-color:rgba(215,161,60,.55) transparent;
}
html.temo-pos-shell .bottom-dock::before{
  order:-2;content:"ت  تيمو";display:flex;align-items:center;justify-content:center;
  margin:2px 4px 4px;padding:12px 8px;border-radius:16px;
  border:1px solid rgba(215,161,60,.55);background:rgba(246,242,234,.06);
  color:var(--tpr-cream);font-family:var(--tpr-head);font-size:1.25rem;font-weight:800;
  letter-spacing:.02em;box-shadow:inset 0 0 0 3px rgba(215,161,60,.10);
}
html.temo-pos-shell .bottom-dock::after{
  order:-1;content:"نقطة البيع";display:block;text-align:center;margin:0 0 12px;
  color:var(--tpr-gold);font-family:var(--tpr-head);font-size:.78rem;font-weight:700;
  letter-spacing:.14em;
}
html.temo-pos-shell .dock-nav{
  flex:1 1 auto;display:flex;flex-direction:column;align-items:stretch;
  justify-content:flex-start;gap:3px;min-width:0;overflow:visible;
}
html.temo-pos-shell .dock-sep{width:auto;height:1px;margin:8px 6px;background:rgba(246,242,234,.16)}
html.temo-pos-shell .bottom-dock .nav-item,
html.temo-pos-shell .bottom-dock .nav-dropdown-toggle{
  flex-direction:row;align-items:center;justify-content:flex-start;gap:11px;
  width:100%;min-width:0;padding:10px 12px;border-radius:13px;
  color:rgba(246,242,234,.82) !important;border:1px solid transparent;
  background:transparent !important;
  font-family:var(--tpr-head);font-size:.92rem;font-weight:700;text-align:right;
  transition:background .14s,color .14s,border-color .14s;
}
html.temo-pos-shell .bottom-dock .nav-item:hover,
html.temo-pos-shell .bottom-dock .nav-dropdown-toggle:hover{
  background:rgba(246,242,234,.09) !important;color:var(--tpr-cream) !important;
  border-color:rgba(215,161,60,.35) !important;
}
html.temo-pos-shell .bottom-dock .nav-item.active{
  background:var(--tpr-cream) !important;color:var(--tpr-green) !important;
  border-color:var(--tpr-gold) !important;
  box-shadow:inset -4px 0 0 var(--tpr-gold),0 8px 18px rgba(0,0,0,.22);
}
html.temo-pos-shell .bottom-dock .nav-dropdown.open > .nav-dropdown-toggle,
html.temo-pos-shell .bottom-dock .nav-dropdown:has(.nav-item.active) > .nav-dropdown-toggle{
  background:rgba(215,161,60,.16);color:var(--tpr-gold);border-color:rgba(215,161,60,.45);
}
html.temo-pos-shell .bottom-dock .nav-icon{width:22px;height:22px;flex:none;font-size:20px}
html.temo-pos-shell .bottom-dock .nav-icon svg{width:22px;height:22px}
html.temo-pos-shell .bottom-dock .nav-text{flex:1;font-size:.92rem;line-height:1.35;white-space:normal}
html.temo-pos-shell .bottom-dock .nav-caret{
  position:static;width:14px;height:14px;flex:none;opacity:.65;
  transform:rotate(90deg);transition:transform .16s,opacity .16s;
}
html.temo-pos-shell .bottom-dock .nav-dropdown.open .nav-caret{opacity:1;color:var(--tpr-gold);transform:rotate(-90deg)}
html.temo-pos-shell .bottom-dock .nav-dropdown{position:relative;margin:0}
/* قوائم الأقسام: تنسدل داخل الشريط تحت عنوانها (تبويبات فرعية) */
html.temo-pos-shell .bottom-dock .nav-dropdown-menu{
  position:static;transform:none;min-width:0;width:100%;margin:3px 0 6px;
  padding:6px;background:rgba(246,242,234,.06);
  border:1px solid rgba(215,161,60,.28);border-radius:14px;box-shadow:none;
  flex-direction:column;gap:2px;
}
html.temo-pos-shell .bottom-dock .nav-dropdown-menu::after{display:none}
html.temo-pos-shell .bottom-dock .nav-dropdown-menu .nav-item{
  padding:8px 10px;font-size:.86rem;border-radius:10px;
}
html.temo-pos-shell .bottom-dock .nav-dropdown-menu .nav-icon{width:18px;height:18px}
html.temo-pos-shell .bottom-dock .nav-dropdown-menu .nav-icon svg{width:18px;height:18px}
html.temo-pos-shell .bottom-dock .nav-dropdown-menu .nav-text{font-size:.86rem}
html.temo-pos-shell .bottom-dock .nav-subflyout-menu{
  position:static;display:flex;min-width:0;margin:2px 0 4px;padding:4px 14px 4px 4px;
  background:transparent;border:0;box-shadow:none;flex-direction:column;gap:2px;
}
html.temo-pos-shell .bottom-dock .nav-sub-caret{display:none}
/* المستخدم + الخروج أسفل الشريط */
html.temo-pos-shell .dock-user{
  position:static;transform:none;flex:none;display:flex;flex-direction:column;
  align-items:stretch;gap:8px;margin-top:14px;padding-top:12px;
  border-top:1px solid rgba(246,242,234,.16);
}
html.temo-pos-shell .dock-user-card{
  padding:9px 11px;background:rgba(246,242,234,.07);
  border:1px solid rgba(215,161,60,.35);border-radius:14px;
}
html.temo-pos-shell .dock-user .user-avatar{
  width:38px;height:38px;border-radius:12px;background:var(--tpr-gold);color:var(--tpr-green);
  font-family:var(--tpr-head);font-weight:800;
}
html.temo-pos-shell .dock-user .user-info{display:flex}
html.temo-pos-shell .dock-user .user-name{color:var(--tpr-cream);font-family:var(--tpr-head)}
html.temo-pos-shell .dock-user .user-role{color:var(--tpr-gold)}
html.temo-pos-shell .dock-logout{
  height:42px;border-radius:13px;background:rgba(179,64,47,.16);
  border:1px solid rgba(240,179,171,.4);color:#f3c1ba !important;
  font-family:var(--tpr-head);font-weight:800;
}
html.temo-pos-shell .dock-logout:hover{background:rgba(179,64,47,.3);color:#fff !important;transform:none}
html.temo-pos-shell .dock-logout-text{display:inline}

/* هيدر الشِل أثناء POS: شعار/محل/فرع + عنوان + بحث قائم + إجراءات */
html.temo-pos-shell .top-header{
  background:var(--tpr-card) !important;border-bottom:1px solid var(--tpr-line) !important;
  box-shadow:0 4px 16px rgba(10,46,42,.06);padding:6px 14px;gap:10px;
  height:auto;min-height:var(--header-height,64px);flex-wrap:wrap;
}
html.temo-pos-shell .header-brand-group{flex:none;gap:9px}
html.temo-pos-shell .header-brand-text{max-width:150px}
html.temo-pos-shell .header-brand-text span{display:none}
html.temo-pos-shell .header-brand-group .page-title{white-space:nowrap}
html.temo-pos-shell .header-actions{flex-wrap:wrap;justify-content:flex-end;row-gap:6px}
html.temo-pos-shell .pos-actions{flex-wrap:wrap}
html.temo-pos-shell .pos-btn,html.temo-pos-shell .header-btn{
  padding:6px 8px;font-size:.82rem;white-space:nowrap;
}
html.temo-pos-shell .time-display .time-date{display:none}
html.temo-pos-shell .header-btn kbd{display:none}
html.temo-pos-shell .header-logo{width:38px;height:38px}
html.temo-pos-shell .header-logo{
  width:44px;height:44px;border-radius:14px;background:var(--tpr-green);
  border:1px solid rgba(215,161,60,.6);
}
html.temo-pos-shell .header-brand-text h1{
  color:var(--tpr-text);font-family:var(--tpr-head);font-size:1.05rem;
}
html.temo-pos-shell .header-brand-text span{color:#9a6a14;font-weight:700}
html.temo-pos-shell[data-theme="dark"] .header-brand-text span{color:var(--tpr-gold)}
html.temo-pos-shell .header-brand-sep{background:var(--tpr-line)}
html.temo-pos-shell .header-brand-group .page-title h1{
  color:var(--tpr-green);font-family:var(--tpr-head);font-size:1.15rem;font-weight:800;
}
html.temo-pos-shell[data-theme="dark"] .header-brand-group .page-title h1{color:var(--tpr-cream)}
html.temo-pos-shell .page-title-icon{color:var(--tpr-gold)}
html.temo-pos-shell #branchScopeSelect{
  background:var(--tpr-field);color:var(--tpr-text);border:1.5px solid var(--tpr-line);
  border-radius:11px;padding:7px 10px;font-family:var(--tpr-body);font-weight:700;
}
html.temo-pos-shell .branch-sync-btn{
  background:var(--tpr-card-2);color:var(--tpr-green);border:1.5px solid var(--tpr-line);
  border-radius:11px;
}
html.temo-pos-shell[data-theme="dark"] .branch-sync-btn{color:var(--tpr-gold)}
html.temo-pos-shell .header-actions{gap:8px}
html.temo-pos-shell .pos-actions{gap:7px}
html.temo-pos-shell .pos-btn,html.temo-pos-shell .header-btn{
  background:var(--tpr-card-2);color:var(--tpr-text);
  border:1.5px solid var(--tpr-line);border-radius:12px;
  font-family:var(--tpr-head);font-weight:700;
  transition:border-color .14s,background .14s,color .14s;
}
html.temo-pos-shell .pos-btn:hover,html.temo-pos-shell .header-btn:hover{
  border-color:var(--tpr-gold);background:var(--tpr-gold-soft);color:var(--tpr-green);
}
html.temo-pos-shell[data-theme="dark"] .pos-btn:hover,
html.temo-pos-shell[data-theme="dark"] .header-btn:hover{background:rgba(215,161,60,.16);color:var(--tpr-gold)}
html.temo-pos-shell .pos-btn.fullscreen.active{
  background:var(--tpr-green);border-color:var(--tpr-green);color:var(--tpr-cream);
}
html.temo-pos-shell .header-btn.danger{color:var(--tpr-danger);border-color:var(--tpr-danger-line)}
html.temo-pos-shell .pos-btn:disabled,html.temo-pos-shell .header-btn:disabled{
  opacity:.5;cursor:not-allowed;
}
html.temo-pos-shell .time-display{color:var(--tpr-muted);font-weight:700}
html.temo-pos-shell .time-icon{color:#9a6a14}
html.temo-pos-shell #page-container{background:var(--tpr-bg)}
html.temo-pos-shell .app-footer{
  background:var(--tpr-card);border-top:1px solid var(--tpr-line);color:var(--tpr-muted);
}
html.temo-pos-shell button:focus-visible,html.temo-pos-shell a:focus-visible,
html.temo-pos-shell select:focus-visible{
  outline:3px solid rgba(215,161,60,.65);outline-offset:2px;
}
@media (max-width:1100px){
  html.temo-pos-shell .main-content{margin-right:76px}
  html.temo-pos-shell .bottom-dock{width:76px;padding:12px 8px}
  html.temo-pos-shell .bottom-dock::before{content:"ت";font-size:1.3rem;padding:10px 4px}
  html.temo-pos-shell .bottom-dock::after{display:none}
  html.temo-pos-shell .bottom-dock .nav-item,
  html.temo-pos-shell .bottom-dock .nav-dropdown-toggle{justify-content:center;padding:10px 4px}
  html.temo-pos-shell .bottom-dock .nav-text{display:none}
  html.temo-pos-shell .bottom-dock .nav-caret{display:none}
  html.temo-pos-shell .bottom-dock .nav-dropdown-menu{padding:4px}
  html.temo-pos-shell .dock-user .user-info{display:none}
  html.temo-pos-shell .dock-logout-text{display:none}
  html.temo-pos-shell .dock-user-card{justify-content:center;padding:6px}
}
@media (prefers-reduced-motion:reduce){
  html.temo-pos-shell *,html.temo-pos-shell *::before,html.temo-pos-shell *::after{
    animation-duration:.01ms !important;animation-iteration-count:1 !important;
    transition-duration:.01ms !important;scroll-behavior:auto !important;
  }
}
`;

  /* ── صفحة POS نفسها ── */
  const CSS = FONT_FACES + TOKENS + `
html.temo-pos-redesign body{
  font-family:var(--tpr-body);background:var(--tpr-bg);color:var(--tpr-text);
}
html.temo-pos-redesign h1,html.temo-pos-redesign h2,html.temo-pos-redesign h3,
html.temo-pos-redesign button{font-family:var(--tpr-head)}
html.temo-pos-redesign input,html.temo-pos-redesign select,html.temo-pos-redesign textarea{
  font-family:var(--tpr-body);
}
html.temo-pos-redesign button:focus-visible,html.temo-pos-redesign a:focus-visible,
html.temo-pos-redesign input:focus-visible,html.temo-pos-redesign select:focus-visible,
html.temo-pos-redesign textarea:focus-visible{
  outline:3px solid rgba(215,161,60,.65);outline-offset:2px;
}
html.temo-pos-redesign ::-webkit-scrollbar{width:9px;height:9px}
html.temo-pos-redesign ::-webkit-scrollbar-thumb{background:rgba(215,161,60,.5);border-radius:99px}
html.temo-pos-redesign ::-webkit-scrollbar-track{background:transparent}

/* هيدر POS المستقل (يختفي داخل SPA بقاعدة البائع نفسها) */
html.temo-pos-redesign .hdr{
  background:linear-gradient(120deg,var(--tpr-green),var(--tpr-green-2));
  border-bottom:2px solid var(--tpr-gold);box-shadow:0 8px 22px rgba(10,46,42,.22);
  color:var(--tpr-cream);padding:10px 18px;gap:12px;
}
html.temo-pos-redesign .hdr .logo{display:none}
html.temo-pos-redesign .brand-container{display:flex;flex-direction:column;gap:0}
html.temo-pos-redesign .brand{
  color:var(--tpr-cream);font-family:var(--tpr-head);font-weight:800;font-size:1.3rem;line-height:1.2;
}
html.temo-pos-redesign .welcome-msg{color:var(--tpr-gold);font-weight:700;font-size:.8rem}
html.temo-pos-redesign .nav-buttons{display:flex;gap:7px;flex-wrap:wrap}
html.temo-pos-redesign .nav-btn{
  background:rgba(246,242,234,.08);color:var(--tpr-cream);
  border:1px solid rgba(246,242,234,.28);border-radius:12px;
  font-family:var(--tpr-head);font-weight:700;padding:9px 14px;cursor:pointer;
  transition:background .14s,border-color .14s,color .14s;
}
html.temo-pos-redesign .nav-btn:hover{background:rgba(215,161,60,.2);border-color:var(--tpr-gold);color:#fff}
html.temo-pos-redesign .user-card,html.temo-pos-redesign .time-card{
  background:rgba(246,242,234,.08);border:1px solid rgba(215,161,60,.4);
  border-radius:14px;color:var(--tpr-cream);padding:6px 12px;
}
html.temo-pos-redesign .user-avatar{
  background:var(--tpr-gold);color:var(--tpr-green);border-radius:11px;
  font-family:var(--tpr-head);font-weight:800;
}
html.temo-pos-redesign .user-name{color:var(--tpr-cream);font-family:var(--tpr-head);font-weight:800}
html.temo-pos-redesign .user-role{color:var(--tpr-gold);font-weight:700}
html.temo-pos-redesign .time-value{color:var(--tpr-cream);font-weight:800}
html.temo-pos-redesign .exit-btn{
  background:rgba(179,64,47,.22);color:#f3c1ba;border:1px solid rgba(240,179,171,.45);
  border-radius:12px;font-family:var(--tpr-head);font-weight:800;padding:9px 14px;cursor:pointer;
}
html.temo-pos-redesign .theme-toggle-btn{
  background:rgba(246,242,234,.08);color:var(--tpr-gold);
  border:1px solid rgba(246,242,234,.28);border-radius:12px;cursor:pointer;
}

/* التخطيط: فاتورة ثابتة يمينًا (عمود أول في RTL) ومنتجات يسارًا */
html.temo-pos-redesign .wrap{
  display:grid;grid-template-columns:minmax(350px,400px) minmax(0,1fr);
  gap:14px;padding:14px;max-width:none;margin:0;align-items:stretch;
}
html.temo-pos-redesign body.spa-mode .wrap{
  height:100% !important;max-height:100% !important;padding:14px !important;
}
html.temo-pos-redesign .wrap > .panel:not(.cart-panel){grid-column:2;grid-row:1}
html.temo-pos-redesign .wrap > .panel.cart-panel{grid-column:1;grid-row:1}
html.temo-pos-redesign .panel{
  background:var(--tpr-card);border:1px solid var(--tpr-line);border-radius:20px;
  box-shadow:var(--tpr-shadow);color:var(--tpr-text);
}
html.temo-pos-redesign .wrap > .panel:not(.cart-panel){padding:16px}

/* تبويبات المخزون + التسعير */
html.temo-pos-redesign .inventory-tabs{
  display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin-bottom:12px;
  background:transparent;border:0;padding:0;
}
html.temo-pos-redesign .inventory-tab{
  display:inline-flex;align-items:center;gap:8px;padding:11px 18px;cursor:pointer;
  background:var(--tpr-card-2);color:var(--tpr-text);
  border:1.5px solid var(--tpr-line);border-radius:14px;
  font-family:var(--tpr-head);font-weight:800;font-size:.98rem;
  transition:border-color .14s,background .14s,color .14s;
}
html.temo-pos-redesign .inventory-tab:hover{border-color:var(--tpr-gold)}
html.temo-pos-redesign .inventory-tab.active{
  background:var(--tpr-green) !important;color:var(--tpr-cream) !important;
  border-color:var(--tpr-green) !important;
  box-shadow:inset 0 -3px 0 var(--tpr-gold),0 8px 18px rgba(10,46,42,.22);
}
html.temo-pos-redesign .tab-count{
  background:rgba(215,161,60,.22);color:inherit;border-radius:999px;
  padding:1px 9px;font-size:.8rem;font-weight:800;
}
html.temo-pos-redesign .inventory-tab.active .tab-count{background:var(--tpr-gold);color:var(--tpr-green)}
html.temo-pos-redesign .price-mode-toggle{
  display:inline-flex;align-items:center;gap:7px;padding:10px 15px;cursor:pointer;
  background:var(--tpr-gold-soft);color:#6d4c0d;border:1.5px solid var(--tpr-gold);
  border-radius:14px;font-family:var(--tpr-head);font-weight:800;
}
html.temo-pos-redesign[data-theme="dark"] .price-mode-toggle{background:rgba(215,161,60,.16);color:var(--tpr-gold)}
html.temo-pos-redesign .price-mode-label{color:var(--tpr-green)}
html.temo-pos-redesign[data-theme="dark"] .price-mode-label{color:var(--tpr-cream)}

/* شريط المؤشرات */
html.temo-pos-redesign .kpis,html.temo-pos-redesign .kpi-strip{
  display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:12px;
  background:var(--tpr-card-2);border:1px solid var(--tpr-line);border-radius:14px;padding:9px 14px;
}
html.temo-pos-redesign .kpi-chip{color:var(--tpr-muted);font-weight:700;font-size:.88rem}
html.temo-pos-redesign .kpi-chip strong{color:var(--tpr-green);font-size:1.02rem}
html.temo-pos-redesign[data-theme="dark"] .kpi-chip strong{color:var(--tpr-gold)}
html.temo-pos-redesign .kpi-sep{background:var(--tpr-line)}

/* البحث والفلاتر */
html.temo-pos-redesign .search-container{margin-bottom:12px}
html.temo-pos-redesign .search{display:flex;gap:9px}
html.temo-pos-redesign #q{
  flex:1;min-width:0;height:54px;padding:0 16px;
  background:var(--tpr-field);color:var(--tpr-text);
  border:1.5px solid var(--tpr-line);border-radius:15px;font-size:1.02rem;font-weight:600;
  transition:border-color .14s,box-shadow .14s;
}
html.temo-pos-redesign #q:hover{border-color:var(--tpr-gold)}
html.temo-pos-redesign #q:focus{
  outline:0;border-color:var(--tpr-green);box-shadow:0 0 0 4px rgba(215,161,60,.25);
}
html.temo-pos-redesign[data-theme="dark"] #q:focus{border-color:var(--tpr-gold)}
html.temo-pos-redesign #q::placeholder{color:var(--tpr-muted)}
html.temo-pos-redesign .search select{
  height:54px;padding:0 12px;background:var(--tpr-field);color:var(--tpr-text);
  border:1.5px solid var(--tpr-line);border-radius:15px;font-weight:700;cursor:pointer;
}
html.temo-pos-redesign .quick-filters{display:flex;gap:7px;flex-wrap:wrap;margin-top:10px}
html.temo-pos-redesign .filter-btn{
  padding:8px 16px;cursor:pointer;background:var(--tpr-card);color:var(--tpr-text);
  border:1.5px solid var(--tpr-line);border-radius:999px;
  font-family:var(--tpr-head);font-weight:700;font-size:.88rem;
  transition:border-color .14s,background .14s,color .14s;
}
html.temo-pos-redesign .filter-btn:hover{border-color:var(--tpr-gold)}
html.temo-pos-redesign .filter-btn.active{
  background:var(--tpr-green) !important;color:var(--tpr-cream) !important;
  border-color:var(--tpr-green) !important;
  box-shadow:inset 0 -2px 0 var(--tpr-gold);
}

/* كروت المنتجات */
html.temo-pos-redesign .cards-grid{
  display:grid;grid-template-columns:repeat(auto-fill,minmax(215px,1fr));
  gap:12px;overflow-y:auto;padding:2px;align-content:start;
}
html.temo-pos-redesign .card{
  background:var(--tpr-card);border:1.5px solid var(--tpr-line);border-radius:17px;
  padding:15px;cursor:pointer;color:var(--tpr-text);position:relative;overflow:hidden;
  box-shadow:0 3px 10px rgba(10,46,42,.05);
  transition:border-color .14s,transform .14s,box-shadow .14s;
}
html.temo-pos-redesign .card::before{
  content:"";position:absolute;top:0;right:0;left:0;height:4px;
  background:linear-gradient(90deg,transparent,var(--tpr-gold),transparent);opacity:0;
  transition:opacity .14s;
}
html.temo-pos-redesign .card:hover{
  border-color:var(--tpr-gold);transform:translateY(-2px);
  box-shadow:0 12px 24px rgba(10,46,42,.13);
}
html.temo-pos-redesign .card:hover::before{opacity:1}
html.temo-pos-redesign .card:active{transform:translateY(0) scale(.995)}
html.temo-pos-redesign .card-title{
  font-family:var(--tpr-head);font-weight:800;font-size:1rem;color:var(--tpr-text);line-height:1.45;
}
html.temo-pos-redesign .card-price{
  color:var(--tpr-green) !important;font-family:var(--tpr-head);
  font-weight:800;font-size:1.18rem;
}
html.temo-pos-redesign[data-theme="dark"] .card-price{color:var(--tpr-gold)}
html.temo-pos-redesign .card-detail,html.temo-pos-redesign .card-details{color:var(--tpr-muted);font-size:.85rem}
html.temo-pos-redesign .card-badge{
  border-radius:999px;padding:2px 10px;font-size:.74rem;font-weight:800;
  background:var(--tpr-ok-bg);color:var(--tpr-ok);border:1px solid var(--tpr-ok-line);
}
html.temo-pos-redesign .badge-used,html.temo-pos-redesign .badge-like_new{
  background:var(--tpr-gold-soft);color:#6d4c0d;border-color:var(--tpr-gold);
}
html.temo-pos-redesign[data-theme="dark"] .badge-used,
html.temo-pos-redesign[data-theme="dark"] .badge-like_new{background:rgba(215,161,60,.16);color:var(--tpr-gold)}
html.temo-pos-redesign .badge-faulty{
  background:var(--tpr-danger-bg);color:var(--tpr-danger);border-color:var(--tpr-danger-line);
}
html.temo-pos-redesign .empty-state{
  text-align:center;padding:56px 20px;color:var(--tpr-muted);
  background:var(--tpr-card-2);border:1.5px dashed var(--tpr-line);border-radius:18px;
}
html.temo-pos-redesign .empty-text{font-family:var(--tpr-head);font-weight:800;color:var(--tpr-text)}
html.temo-pos-redesign .fade-in{animation:tpr-fade .18s ease both}
@keyframes tpr-fade{from{opacity:0}to{opacity:1}}

/* الفاتورة الثابتة الداكنة */
html.temo-pos-redesign .wrap > .panel.cart-panel{
  background:linear-gradient(180deg,var(--tpr-green) 0%,#082420 100%) !important;
  border:1px solid rgba(215,161,60,.45) !important;border-radius:20px;
  color:var(--tpr-cream) !important;
  box-shadow:0 18px 40px rgba(10,46,42,.3);padding:16px;
  display:flex;flex-direction:column;overflow:hidden;
}
html.temo-pos-redesign .cart-header{
  display:flex;align-items:center;justify-content:space-between;gap:10px;
  padding-bottom:12px;border-bottom:1px solid rgba(246,242,234,.16);
}
html.temo-pos-redesign[data-theme] .cart-panel .cart-title,
html.temo-pos-redesign[data-theme] .cart-panel .cart-title span{
  color:var(--tpr-cream) !important;
}
html.temo-pos-redesign .cart-title{
  display:flex;align-items:center;gap:9px;margin:0;color:var(--tpr-cream) !important;
  font-family:var(--tpr-head);font-weight:800;font-size:1.15rem;
}
html.temo-pos-redesign .cart-title-icon{color:var(--tpr-gold) !important}
html.temo-pos-redesign .cart-count{
  background:var(--tpr-gold) !important;color:var(--tpr-green) !important;
  border-radius:999px;
  padding:1px 11px;font-weight:800;
}
html.temo-pos-redesign .cart-header-stats{display:flex;align-items:center;gap:7px}
html.temo-pos-redesign .profit-toggle-btn{
  display:inline-flex;align-items:center;gap:6px;padding:7px 12px;cursor:pointer;
  background:rgba(246,242,234,.08) !important;color:var(--tpr-cream) !important;
  border:1px solid rgba(246,242,234,.28) !important;border-radius:999px;
  font-family:var(--tpr-head);font-weight:700;font-size:.82rem;
}
html.temo-pos-redesign .profit-toggle-btn:hover{border-color:var(--tpr-gold);color:var(--tpr-gold)}
html.temo-pos-redesign .cart-stat-badge{
  background:rgba(246,242,234,.08);color:var(--tpr-cream);
  border:1px solid rgba(246,242,234,.22);border-radius:999px;padding:5px 10px;
  font-size:.8rem;font-weight:800;
}
html.temo-pos-redesign .quick-actions{
  display:grid;grid-template-columns:repeat(5,1fr);gap:7px;margin:13px 0;
}
html.temo-pos-redesign .quick-btn{
  position:relative;display:flex;flex-direction:column;align-items:center;gap:4px;
  padding:10px 4px;cursor:pointer;background:rgba(246,242,234,.07) !important;
  color:var(--tpr-cream) !important;border:1px solid rgba(246,242,234,.22) !important;
  border-radius:14px;
  font-family:var(--tpr-head);font-weight:700;font-size:.84rem;
  transition:background .14s,border-color .14s,color .14s;
}
html.temo-pos-redesign .quick-btn:hover{background:rgba(215,161,60,.18);border-color:var(--tpr-gold);color:#fff}
html.temo-pos-redesign .quick-btn--danger{color:#f3c1ba;border-color:rgba(240,179,171,.4)}
html.temo-pos-redesign .quick-btn--danger:hover{background:rgba(179,64,47,.3);border-color:#e08a7d;color:#fff}
html.temo-pos-redesign .held-badge{
  position:absolute;top:-7px;inset-inline-start:-5px;background:var(--tpr-gold);
  color:var(--tpr-green);border-radius:999px;padding:0 8px;font-size:.74rem;font-weight:800;
}
html.temo-pos-redesign .cart-preview{
  flex:1;min-height:0;overflow-y:auto;background:rgba(246,242,234,.05);
  border:1px solid rgba(246,242,234,.14);border-radius:16px;padding:12px;
}
html.temo-pos-redesign .cart-empty{text-align:center;padding:42px 14px;color:rgba(246,242,234,.75)}
html.temo-pos-redesign .cart-empty-title{
  font-family:var(--tpr-head);font-weight:800;color:var(--tpr-cream) !important;margin-top:10px;
}
html.temo-pos-redesign .cart-empty-subtitle{color:rgba(246,242,234,.65) !important;font-size:.9rem}
html.temo-pos-redesign .cart-items-mini{display:flex;flex-direction:column;gap:9px}
html.temo-pos-redesign .cart-items-mini > *{
  background:rgba(246,242,234,.07);border:1px solid rgba(246,242,234,.16);
  border-radius:14px;color:var(--tpr-cream);
}
html.temo-pos-redesign .cart-preview button{
  font-family:var(--tpr-head);font-weight:800;cursor:pointer;border-radius:10px;
}
html.temo-pos-redesign .cart-preview input{
  background:rgba(7,21,18,.55);color:var(--tpr-cream);
  border:1px solid rgba(215,161,60,.45);border-radius:10px;text-align:center;font-weight:800;
}
html.temo-pos-redesign .summary-section{
  margin-top:13px;background:rgba(246,242,234,.06) !important;
  border:1px solid rgba(246,242,234,.15);border-radius:16px;padding:13px 15px;
}
html.temo-pos-redesign .summary-row{
  display:flex;align-items:center;justify-content:space-between;gap:12px;
  padding:5px 0;color:rgba(246,242,234,.85);font-weight:600;
}
html.temo-pos-redesign .cart-panel .summary-label{color:rgba(246,242,234,.85) !important}
html.temo-pos-redesign .summary-value{color:var(--tpr-cream) !important;font-weight:800}
html.temo-pos-redesign .summary-row.discount .summary-value{color:#f3c1ba}
html.temo-pos-redesign .summary-row.total{
  margin-top:8px;padding:12px 13px;border-radius:13px;
  background:linear-gradient(120deg,var(--tpr-gold),#c48f2e) !important;
  color:var(--tpr-green) !important;
  font-family:var(--tpr-head);font-weight:800;
}
html.temo-pos-redesign .summary-row.total .summary-label,
html.temo-pos-redesign .summary-row.total .summary-value{color:var(--tpr-green) !important}
html.temo-pos-redesign .action-buttons-new{margin-top:13px}
html.temo-pos-redesign .btn-checkout-main{
  display:flex;align-items:center;justify-content:center;gap:12px;width:100%;
  min-height:60px;padding:13px 18px;cursor:pointer;border:0;border-radius:16px;
  background:linear-gradient(120deg,var(--tpr-gold),#c48f2e) !important;
  color:var(--tpr-green) !important;
  font-family:var(--tpr-head);font-size:1.14rem;font-weight:800;
  box-shadow:0 14px 28px rgba(215,161,60,.32),inset 0 -3px 0 rgba(10,46,42,.35);
  transition:filter .14s,transform .14s,opacity .14s;
}
html.temo-pos-redesign .btn-checkout-main:hover:not(:disabled){filter:brightness(1.06);transform:translateY(-1px)}
html.temo-pos-redesign .btn-checkout-main:active:not(:disabled){transform:translateY(0)}
html.temo-pos-redesign .btn-checkout-main:disabled{
  background:linear-gradient(120deg,var(--tpr-gold),#c48f2e) !important;
  color:var(--tpr-green) !important;opacity:.42;cursor:not-allowed;
  box-shadow:none;filter:saturate(.55);
}
html.temo-pos-redesign .btn-checkout-amount{font-weight:800}
html.temo-pos-redesign #posTargetBar{
  background:rgba(215,161,60,.12) !important;border:1px solid rgba(215,161,60,.45) !important;
  border-radius:13px !important;color:var(--tpr-cream);
}
html.temo-pos-redesign #posTargetFill{background:linear-gradient(90deg,var(--tpr-gold),#3ecf8e) !important}
html.temo-pos-redesign .cart-footer-btns{display:grid;grid-template-columns:1fr 1fr;gap:9px;margin-top:12px}
html.temo-pos-redesign .cart-footer-btn{
  display:flex;align-items:center;gap:10px;padding:12px 13px;cursor:pointer;text-align:right;
  background:rgba(246,242,234,.07) !important;color:var(--tpr-cream) !important;
  border:1px solid rgba(246,242,234,.24) !important;border-radius:15px;
  font-family:var(--tpr-head);transition:border-color .14s,background .14s;
}
html.temo-pos-redesign .cart-footer-btn:hover{border-color:var(--tpr-gold);background:rgba(215,161,60,.15)}
html.temo-pos-redesign .footer-btn-title{color:var(--tpr-cream) !important;font-weight:800}
html.temo-pos-redesign .footer-btn-sub{color:rgba(246,242,234,.68) !important;font-size:.8rem;font-weight:600}
html.temo-pos-redesign #shiftWarningBanner > div{
  background:linear-gradient(120deg,#8f2a20,#b3402f) !important;
  border-bottom:2px solid var(--tpr-gold) !important;font-family:var(--tpr-body);
}
`;

  /* ── المودالات كلها: إتمام بيع/درج/مرتجع/شراء/فواتير/طباعة/باركود/نقدي ── */
  const MODAL_CSS = `
html.temo-pos-redesign .unified-checkout-modal,
html.temo-pos-redesign .drawer-modal-overlay,
html.temo-pos-redesign .cash-tx-modal,
html.temo-pos-redesign .modal-overlay,
html.temo-pos-redesign .ph-modal-overlay,
html.temo-pos-redesign .ph-drawer-overlay,
html.temo-pos-redesign .elos-modal-overlay,
html.temo-pos-redesign .shift-confirm-overlay{
  background:rgba(7,26,23,.62) !important;backdrop-filter:blur(5px);
  -webkit-backdrop-filter:blur(5px);
}
html.temo-pos-redesign .unified-checkout-container,
html.temo-pos-redesign .drawer-modal-container,
html.temo-pos-redesign .cash-tx-content,
html.temo-pos-redesign .ph-modal,
html.temo-pos-redesign .ph-drawer,
html.temo-pos-redesign .elos-modal-box,
html.temo-pos-redesign .shift-confirm-box{
  background:var(--tpr-card) !important;color:var(--tpr-text);
  border:1px solid var(--tpr-line) !important;border-radius:22px !important;
  box-shadow:0 28px 70px rgba(7,26,23,.4) !important;overflow:hidden;
  animation:tpr-modal-in .18s ease both;
}
@keyframes tpr-modal-in{from{opacity:0;transform:translateY(10px) scale(.99)}to{opacity:1;transform:none}}
html.temo-pos-redesign .unified-checkout-header,
html.temo-pos-redesign .drawer-modal-header,
html.temo-pos-redesign .cash-tx-header,
html.temo-pos-redesign .modal-header,
html.temo-pos-redesign .ph-modal-head,
html.temo-pos-redesign .ph-drawer-head,
html.temo-pos-redesign .sc-header{
  background:linear-gradient(120deg,var(--tpr-green),var(--tpr-green-2)) !important;
  color:var(--tpr-cream) !important;border-bottom:3px solid var(--tpr-gold) !important;
  font-family:var(--tpr-head);
}
html.temo-pos-redesign .unified-checkout-header h2,
html.temo-pos-redesign .drawer-modal-header h2,
html.temo-pos-redesign .cash-tx-title,
html.temo-pos-redesign .ph-modal-head *,
html.temo-pos-redesign .sc-header-title{color:var(--tpr-cream) !important;font-family:var(--tpr-head);font-weight:800}
html.temo-pos-redesign .unified-header-icon,html.temo-pos-redesign .drawer-header-icon{
  background:rgba(215,161,60,.18);border:1px solid rgba(215,161,60,.55);
  color:var(--tpr-gold);border-radius:13px;
  display:inline-flex;align-items:center;justify-content:center;
}
html.temo-pos-redesign .unified-header-total,html.temo-pos-redesign .drawer-header-balance .balance-amount{
  color:var(--tpr-gold) !important;font-family:var(--tpr-head);font-weight:800;
}
html.temo-pos-redesign .unified-header-total{
  background:rgba(215,161,60,.16) !important;border:1px solid rgba(215,161,60,.55);
  border-radius:13px;padding:7px 14px;
}
html.temo-pos-redesign .unified-close-btn,html.temo-pos-redesign .drawer-close-btn,
html.temo-pos-redesign .cash-tx-close{
  background:rgba(246,242,234,.1) !important;color:var(--tpr-cream) !important;
  border:1px solid rgba(246,242,234,.35) !important;border-radius:11px !important;cursor:pointer;
  transition:background .14s,transform .14s;
}
html.temo-pos-redesign .unified-close-btn:hover,html.temo-pos-redesign .drawer-close-btn:hover,
html.temo-pos-redesign .cash-tx-close:hover{background:#b3402f !important;color:#fff !important}
html.temo-pos-redesign .unified-checkout-body{background:var(--tpr-bg)}
html.temo-pos-redesign .unified-cart-section,html.temo-pos-redesign .unified-payment-section{
  background:transparent;color:var(--tpr-text);
}
html.temo-pos-redesign .unified-section-header,html.temo-pos-redesign .unified-block-header{
  color:var(--tpr-text);font-family:var(--tpr-head);font-weight:800;
}
html.temo-pos-redesign .section-icon,html.temo-pos-redesign .block-icon{
  background:var(--tpr-gold-soft);color:#8a5f10;border-radius:11px;
  display:inline-flex;align-items:center;justify-content:center;
}
html.temo-pos-redesign[data-theme="dark"] .section-icon,
html.temo-pos-redesign[data-theme="dark"] .block-icon{background:rgba(215,161,60,.16);color:var(--tpr-gold)}
html.temo-pos-redesign .section-count{
  background:var(--tpr-green);color:var(--tpr-cream);border-radius:999px;padding:1px 10px;font-weight:800;
}
html.temo-pos-redesign .unified-block{
  background:var(--tpr-card);border:1px solid var(--tpr-line);border-radius:17px;
  padding:15px;margin-bottom:12px;box-shadow:0 3px 10px rgba(10,46,42,.05);
}
html.temo-pos-redesign .unified-cart-items > *{
  background:var(--tpr-card);border:1px solid var(--tpr-line);border-radius:14px;color:var(--tpr-text);
}
html.temo-pos-redesign .unified-input,html.temo-pos-redesign .unified-select,
html.temo-pos-redesign .form-select,html.temo-pos-redesign .cash-tx-input,
html.temo-pos-redesign .cash-tx-select,html.temo-pos-redesign .cash-tx-textarea,
html.temo-pos-redesign .ph-input,html.temo-pos-redesign .unified-block textarea{
  background:var(--tpr-field) !important;color:var(--tpr-text) !important;
  border:1.5px solid var(--tpr-line) !important;border-radius:13px !important;
  padding:11px 13px;font-weight:600;transition:border-color .14s,box-shadow .14s;
}
html.temo-pos-redesign .unified-input:hover,html.temo-pos-redesign .cash-tx-input:hover,
html.temo-pos-redesign .cash-tx-select:hover{border-color:var(--tpr-gold) !important}
html.temo-pos-redesign .unified-input:focus,html.temo-pos-redesign .unified-select:focus,
html.temo-pos-redesign .form-select:focus,html.temo-pos-redesign .cash-tx-input:focus,
html.temo-pos-redesign .cash-tx-select:focus,html.temo-pos-redesign .cash-tx-textarea:focus,
html.temo-pos-redesign .ph-input:focus,html.temo-pos-redesign .unified-block textarea:focus{
  outline:0;border-color:var(--tpr-green) !important;box-shadow:0 0 0 4px rgba(215,161,60,.25) !important;
}
html.temo-pos-redesign[data-theme="dark"] .unified-input:focus,
html.temo-pos-redesign[data-theme="dark"] .cash-tx-input:focus{border-color:var(--tpr-gold) !important}
html.temo-pos-redesign .unified-input::placeholder,html.temo-pos-redesign .cash-tx-input::placeholder{
  color:var(--tpr-muted);
}
html.temo-pos-redesign .client-suggestions-dropdown{
  background:var(--tpr-card) !important;border:1.5px solid var(--tpr-gold) !important;
  border-radius:14px !important;box-shadow:var(--tpr-shadow);color:var(--tpr-text);overflow:hidden;
}
html.temo-pos-redesign .pos-party-toggle{display:flex;gap:8px;margin-bottom:11px}
html.temo-pos-redesign .pos-party-opt{
  flex:1;display:flex;align-items:center;justify-content:center;gap:8px;padding:11px;cursor:pointer;
  background:var(--tpr-card-2);color:var(--tpr-text);border:1.5px solid var(--tpr-line);
  border-radius:13px;font-family:var(--tpr-head);font-weight:800;
}
html.temo-pos-redesign .pos-party-opt.is-active{
  background:var(--tpr-green) !important;color:var(--tpr-cream) !important;
  border-color:var(--tpr-green) !important;
  box-shadow:inset 0 -3px 0 var(--tpr-gold);
}
html.temo-pos-redesign .pos-party-opt input{accent-color:var(--tpr-gold)}
html.temo-pos-redesign .unified-client-balance{
  background:var(--tpr-ok-bg) !important;border:1px solid var(--tpr-ok-line) !important;
  border-radius:13px !important;color:var(--tpr-text) !important;padding:11px 13px;
}
html.temo-pos-redesign .balance-value{color:var(--tpr-ok) !important;font-weight:800}
html.temo-pos-redesign .supplier-sale-hint{color:var(--tpr-muted);line-height:1.8}
html.temo-pos-redesign .save-client-checkbox{color:var(--tpr-text);font-weight:700;cursor:pointer}
html.temo-pos-redesign .save-client-checkbox input{accent-color:var(--tpr-green)}
html.temo-pos-redesign #loyaltyRedeemBlock{
  background:var(--tpr-gold-soft) !important;border:1px solid var(--tpr-gold) !important;
  border-radius:14px !important;
}
html.temo-pos-redesign[data-theme="dark"] #loyaltyRedeemBlock{background:rgba(215,161,60,.13) !important}
html.temo-pos-redesign #loyaltyMaxBtn{
  background:var(--tpr-green) !important;color:var(--tpr-cream) !important;
  border:0 !important;border-radius:11px !important;font-family:var(--tpr-head);
}

/* طرق الدفع: كاش/محفظة/بنك/آجل/تقسيم */
html.temo-pos-redesign .unified-payment-methods{
  display:grid;grid-template-columns:repeat(auto-fit,minmax(118px,1fr));gap:8px;
}
html.temo-pos-redesign .payment-method-btn{
  display:flex;align-items:center;justify-content:center;gap:8px;padding:13px 9px;cursor:pointer;
  background:var(--tpr-card-2);color:var(--tpr-text);border:1.5px solid var(--tpr-line);
  border-radius:14px;font-family:var(--tpr-head);font-weight:800;font-size:.92rem;
  transition:border-color .14s,background .14s,color .14s;
}
html.temo-pos-redesign .payment-method-btn:hover{border-color:var(--tpr-gold)}
html.temo-pos-redesign .payment-method-btn.active{
  background:var(--tpr-green) !important;color:var(--tpr-cream) !important;
  border-color:var(--tpr-green) !important;
  box-shadow:inset 0 -3px 0 var(--tpr-gold),0 9px 19px rgba(10,46,42,.22);
}
html.temo-pos-redesign .payment-method-btn .tpr-btn-icon{display:inline-flex}
html.temo-pos-redesign .payment-method-btn .tpr-btn-icon svg{width:19px;height:19px}
html.temo-pos-redesign .unified-split-section,html.temo-pos-redesign #deferredPaymentSection,
html.temo-pos-redesign #installmentSection{
  background:var(--tpr-card-2) !important;border:1.5px dashed var(--tpr-gold) !important;
  border-radius:15px !important;padding:14px !important;color:var(--tpr-text);
}
html.temo-pos-redesign .split-input-group label{color:var(--tpr-text);font-weight:800;font-family:var(--tpr-head)}
html.temo-pos-redesign .split-status{font-weight:800;color:var(--tpr-ok)}
html.temo-pos-redesign #deferredRemainingDisplay,html.temo-pos-redesign #installmentPreview{
  background:var(--tpr-card) !important;border:1px solid var(--tpr-line) !important;
  border-radius:12px !important;color:var(--tpr-danger) !important;
}
html.temo-pos-redesign #checkoutClientRequired,html.temo-pos-redesign #installmentClientRequired{
  background:var(--tpr-danger-bg) !important;border:1px solid var(--tpr-danger-line) !important;
  color:var(--tpr-danger) !important;border-radius:11px !important;font-weight:700;
}
html.temo-pos-redesign .unified-tradein-header{cursor:pointer;color:var(--tpr-text)}
html.temo-pos-redesign .tradein-title{font-family:var(--tpr-head);font-weight:800}
html.temo-pos-redesign .tradein-icon{color:#9a6a14}
html.temo-pos-redesign[data-theme="dark"] .tradein-icon{color:var(--tpr-gold)}
html.temo-pos-redesign .unified-toggle input{accent-color:var(--tpr-green)}
html.temo-pos-redesign .toggle-slider{background:var(--tpr-line)}
html.temo-pos-redesign .unified-discount-row{display:flex;gap:9px}
html.temo-pos-redesign .quick-disc-chips{display:flex;gap:7px;margin-top:10px;flex-wrap:wrap}
html.temo-pos-redesign .disc-chip{
  padding:8px 16px;cursor:pointer;background:var(--tpr-gold-soft);color:#6d4c0d;
  border:1.5px solid var(--tpr-gold);border-radius:999px;font-family:var(--tpr-head);font-weight:800;
}
html.temo-pos-redesign[data-theme="dark"] .disc-chip{background:rgba(215,161,60,.15);color:var(--tpr-gold)}
html.temo-pos-redesign .disc-chip:hover{background:var(--tpr-gold);color:var(--tpr-green)}
html.temo-pos-redesign .disc-chip--clear{background:var(--tpr-card);color:var(--tpr-muted);border-color:var(--tpr-line)}

/* فوتر إتمام البيع */
html.temo-pos-redesign .unified-checkout-footer{
  background:var(--tpr-card);border-top:1px solid var(--tpr-line);padding:15px 18px;
}
html.temo-pos-redesign .unified-summary .summary-row{color:var(--tpr-muted)}
html.temo-pos-redesign .unified-summary .summary-row span:last-child{color:var(--tpr-text);font-weight:800}
html.temo-pos-redesign .unified-summary .summary-row.discount span:last-child{color:var(--tpr-danger)}
html.temo-pos-redesign .unified-summary .summary-row.total{
  background:linear-gradient(120deg,var(--tpr-gold),#c48f2e);color:var(--tpr-green);
}
html.temo-pos-redesign .unified-summary .summary-row.total span{color:var(--tpr-green) !important}
html.temo-pos-redesign .unified-actions{display:flex;gap:10px}
html.temo-pos-redesign .unified-btn{
  display:inline-flex;align-items:center;justify-content:center;gap:9px;
  min-height:54px;padding:12px 22px;cursor:pointer;border-radius:15px;
  font-family:var(--tpr-head);font-weight:800;font-size:1rem;
  transition:filter .14s,transform .14s,border-color .14s,background .14s;
}
html.temo-pos-redesign .unified-btn-secondary{
  background:var(--tpr-card);color:var(--tpr-text);border:1.5px solid var(--tpr-line);
}
html.temo-pos-redesign .unified-btn-secondary:hover{border-color:var(--tpr-danger-line);color:var(--tpr-danger)}
html.temo-pos-redesign .unified-btn-print{
  background:var(--tpr-card-2);color:var(--tpr-green);border:1.5px solid var(--tpr-green);
}
html.temo-pos-redesign[data-theme="dark"] .unified-btn-print{color:var(--tpr-gold);border-color:var(--tpr-gold)}
html.temo-pos-redesign .unified-btn-confirm{
  flex:1;background:linear-gradient(120deg,var(--tpr-gold),#c48f2e) !important;
  color:var(--tpr-green) !important;
  border:0;box-shadow:0 13px 26px rgba(215,161,60,.32),inset 0 -3px 0 rgba(10,46,42,.35);
}
html.temo-pos-redesign .unified-btn-confirm:hover:not(:disabled){filter:brightness(1.06);transform:translateY(-1px)}
html.temo-pos-redesign .unified-btn:disabled{opacity:.5;cursor:not-allowed}

/* درج الكاش */
html.temo-pos-redesign .drawer-modal-body{background:var(--tpr-bg);color:var(--tpr-text)}
html.temo-pos-redesign .drawer-shift-close-btn{
  background:rgba(215,161,60,.2) !important;color:var(--tpr-gold) !important;
  border:1px solid rgba(215,161,60,.6) !important;border-radius:12px !important;
  font-family:var(--tpr-head);font-weight:800;cursor:pointer;padding:9px 15px;
}
html.temo-pos-redesign .drawer-shift-close-btn:hover{background:var(--tpr-gold) !important;color:var(--tpr-green) !important}
html.temo-pos-redesign .drawer-wallet-card{
  background:var(--tpr-card) !important;border:1.5px solid var(--tpr-line) !important;
  border-radius:17px !important;color:var(--tpr-text);box-shadow:0 3px 10px rgba(10,46,42,.05);
}
html.temo-pos-redesign .drawer-wallet-card:hover{border-color:var(--tpr-gold) !important}
html.temo-pos-redesign .wallet-card-balance{color:var(--tpr-green);font-family:var(--tpr-head);font-weight:800}
html.temo-pos-redesign[data-theme="dark"] .wallet-card-balance{color:var(--tpr-gold)}
html.temo-pos-redesign .drawer-stats-bar{
  background:var(--tpr-card);border:1px solid var(--tpr-line);border-radius:15px;padding:11px 14px;
}
html.temo-pos-redesign .stat-chip{color:var(--tpr-muted);font-weight:700}
html.temo-pos-redesign .chip-value{color:var(--tpr-text);font-weight:800}
html.temo-pos-redesign .drawer-quick-actions{display:flex;gap:8px;flex-wrap:wrap}
html.temo-pos-redesign .drawer-quick-btn{
  padding:11px 16px;cursor:pointer;background:var(--tpr-card);color:var(--tpr-text);
  border:1.5px solid var(--tpr-line);border-radius:13px;
  font-family:var(--tpr-head);font-weight:800;transition:border-color .14s,background .14s;
}
html.temo-pos-redesign .drawer-quick-btn:hover{border-color:var(--tpr-gold);background:var(--tpr-gold-soft)}
html.temo-pos-redesign[data-theme="dark"] .drawer-quick-btn:hover{background:rgba(215,161,60,.15)}
html.temo-pos-redesign .drawer-quick-btn.expense{color:var(--tpr-danger);border-color:var(--tpr-danger-line)}
html.temo-pos-redesign .transactions-header{color:var(--tpr-text);font-family:var(--tpr-head);font-weight:800}
html.temo-pos-redesign .drawer-tab-btn,html.temo-pos-redesign .history-tab{
  padding:8px 15px;cursor:pointer;background:var(--tpr-card-2);color:var(--tpr-text);
  border:1.5px solid var(--tpr-line);border-radius:999px;font-family:var(--tpr-head);font-weight:700;
}
html.temo-pos-redesign .drawer-tab-btn.active,html.temo-pos-redesign .history-tab.active{
  background:var(--tpr-green) !important;color:var(--tpr-cream) !important;
  border-color:var(--tpr-green) !important;
}
html.temo-pos-redesign .transactions-list{background:var(--tpr-card);border:1px solid var(--tpr-line);border-radius:15px}

/* مودالات نقدية/مرتجع/شراء/فواتير/تفاصيل/طباعة/باركود */
html.temo-pos-redesign .cash-tx-body{background:var(--tpr-bg);color:var(--tpr-text)}
html.temo-pos-redesign .cash-tx-label{color:var(--tpr-text);font-weight:800;font-family:var(--tpr-head)}
html.temo-pos-redesign .cash-tx-info-banner{
  background:var(--tpr-ok-bg) !important;border:1px solid var(--tpr-ok-line) !important;
  border-radius:14px !important;color:var(--tpr-text) !important;
}
html.temo-pos-redesign .cash-tx-footer{background:var(--tpr-card);border-top:1px solid var(--tpr-line)}
html.temo-pos-redesign .cash-tx-btn{
  min-height:50px;padding:11px 22px;cursor:pointer;border-radius:14px;
  font-family:var(--tpr-head);font-weight:800;border:1.5px solid var(--tpr-line);
  background:var(--tpr-card);color:var(--tpr-text);transition:filter .14s,border-color .14s;
}
html.temo-pos-redesign .cash-tx-btn:hover{border-color:var(--tpr-gold)}
html.temo-pos-redesign .cash-tx-btn:not(.cancel){
  background:linear-gradient(120deg,var(--tpr-green-2),var(--tpr-green));color:var(--tpr-cream);
  border-color:var(--tpr-green);box-shadow:inset 0 -3px 0 rgba(215,161,60,.85);
}
html.temo-pos-redesign .cash-tx-btn:not(.cancel):hover{filter:brightness(1.12)}
html.temo-pos-redesign .quick-amount-buttons{display:flex;gap:7px;flex-wrap:wrap}
html.temo-pos-redesign .quick-amount-btn{
  padding:8px 14px;cursor:pointer;background:var(--tpr-gold-soft);color:#6d4c0d;
  border:1.5px solid var(--tpr-gold);border-radius:999px;font-family:var(--tpr-head);font-weight:800;
}
html.temo-pos-redesign[data-theme="dark"] .quick-amount-btn{background:rgba(215,161,60,.15);color:var(--tpr-gold)}
html.temo-pos-redesign .quick-amount-btn:hover{background:var(--tpr-gold);color:var(--tpr-green)}
html.temo-pos-redesign .sh-invoice-card{
  background:var(--tpr-card) !important;border:1.5px solid var(--tpr-line) !important;
  border-radius:16px !important;color:var(--tpr-text);
}
html.temo-pos-redesign .sh-invoice-card:hover{border-color:var(--tpr-gold) !important}
html.temo-pos-redesign .sh-invoice-card.returned{border-color:var(--tpr-danger-line) !important}
html.temo-pos-redesign .bprint-empty{color:var(--tpr-muted);text-align:center;padding:26px}
html.temo-pos-redesign #adminAuthModal > div{
  background:var(--tpr-card) !important;border:1px solid var(--tpr-line) !important;
  border-radius:20px !important;box-shadow:0 28px 70px rgba(7,26,23,.4) !important;color:var(--tpr-text);
}
html.temo-pos-redesign #adminAuthModal h3{color:var(--tpr-text) !important;font-family:var(--tpr-head)}
html.temo-pos-redesign #adminAuthModal input{
  background:var(--tpr-field) !important;color:var(--tpr-text) !important;
  border:1.5px solid var(--tpr-line) !important;border-radius:13px !important;
}
html.temo-pos-redesign #adminAuthSubmitBtn{
  background:linear-gradient(120deg,var(--tpr-green-2),var(--tpr-green)) !important;
  color:var(--tpr-cream) !important;border-radius:13px !important;font-family:var(--tpr-head);
  box-shadow:inset 0 -3px 0 rgba(215,161,60,.85);
}
html.temo-pos-redesign #adminAuthError{color:var(--tpr-danger) !important;font-weight:700}

/* معلّقة/مساعدة/شفت/ديناميكية/تنبيهات */
html.temo-pos-redesign .ph-drawer{
  animation:none !important;border-radius:0 20px 20px 0 !important;
}
html.temo-pos-redesign .ph-card{
  background:var(--tpr-card) !important;border:1.5px solid var(--tpr-line) !important;
  border-radius:16px !important;color:var(--tpr-text);
}
html.temo-pos-redesign .ph-card:hover{border-color:var(--tpr-gold) !important}
html.temo-pos-redesign .ph-btn{
  border-radius:12px !important;font-family:var(--tpr-head);font-weight:800;cursor:pointer;
  background:var(--tpr-card-2);color:var(--tpr-text);border:1.5px solid var(--tpr-line);
}
html.temo-pos-redesign .ph-btn:hover{border-color:var(--tpr-gold)}
html.temo-pos-redesign .ph-danger{color:var(--tpr-danger) !important}
html.temo-pos-redesign .ph-empty{color:var(--tpr-muted);text-align:center;padding:30px}
html.temo-pos-redesign .ph-chip{
  background:var(--tpr-gold-soft);color:#6d4c0d;border:1px solid var(--tpr-gold);border-radius:999px;
}
html.temo-pos-redesign[data-theme="dark"] .ph-chip{background:rgba(215,161,60,.15);color:var(--tpr-gold)}
html.temo-pos-redesign .sc-body{background:var(--tpr-bg);color:var(--tpr-text)}
html.temo-pos-redesign .sc-block{
  background:var(--tpr-card);border:1px solid var(--tpr-line);border-radius:15px;padding:13px 15px;
}
html.temo-pos-redesign .sc-total{
  background:linear-gradient(120deg,var(--tpr-gold),#c48f2e);color:var(--tpr-green);
  border-radius:15px;padding:14px 16px;font-family:var(--tpr-head);font-weight:800;
}
html.temo-pos-redesign .sc-pos{color:var(--tpr-ok);font-weight:800}
html.temo-pos-redesign .sc-neg{color:var(--tpr-danger);font-weight:800}
html.temo-pos-redesign #help-modal > div{
  background:var(--tpr-card) !important;color:var(--tpr-text) !important;
  border:1px solid var(--tpr-line) !important;border-radius:20px !important;
  box-shadow:0 28px 70px rgba(7,26,23,.4) !important;font-family:var(--tpr-body);
}
html.temo-pos-redesign #help-modal kbd{
  background:var(--tpr-green);color:var(--tpr-gold);border-radius:7px;
  padding:2px 8px;font-family:var(--tpr-head);font-weight:800;
}
html.temo-pos-redesign #toast-container > div > div{
  background:var(--tpr-green) !important;color:var(--tpr-cream) !important;
  border-radius:15px !important;box-shadow:0 16px 36px rgba(7,26,23,.35) !important;
  font-family:var(--tpr-body);font-weight:700;
}
html.temo-pos-redesign .undo-toast{
  background:var(--tpr-green) !important;color:var(--tpr-cream) !important;
  border:1px solid rgba(215,161,60,.55) !important;border-radius:15px !important;
  box-shadow:0 16px 36px rgba(7,26,23,.35) !important;font-family:var(--tpr-body);
}
html.temo-pos-redesign .tpr-btn-icon{display:inline-flex;flex:none}
html.temo-pos-redesign .tpr-btn-icon svg{width:18px;height:18px}
@media (max-width:1200px){
  html.temo-pos-redesign .wrap{grid-template-columns:minmax(320px,360px) minmax(0,1fr)}
  html.temo-pos-redesign .cards-grid{grid-template-columns:repeat(auto-fill,minmax(185px,1fr))}
}
@media (prefers-reduced-motion:reduce){
  html.temo-pos-redesign *,html.temo-pos-redesign *::before,html.temo-pos-redesign *::after{
    animation-duration:.01ms !important;animation-iteration-count:1 !important;
    transition-duration:.01ms !important;scroll-behavior:auto !important;
  }
}
`;

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
      ELEMENT_IDS, SHELL_IDS, MODAL_IDS, DYNAMIC_MODAL_IDS,
      CSS: CSS + MODAL_CSS, SHELL_CSS,
    };
    return;
  }

  const ICONS = {
    cash: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect x="2.5" y="6" width="19" height="12" rx="2.5"/><circle cx="12" cy="12" r="2.8"/><path d="M6 9.5h.01M18 14.5h.01"/></svg>',
    wallet: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect x="7" y="2.5" width="10" height="19" rx="2.5"/><path d="M11 18.5h2"/></svg>',
    bank: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="m3 9 9-5.5L21 9"/><path d="M4.5 9v9M9.5 9v9M14.5 9v9M19.5 9v9M3 20.5h18"/></svg>',
    clock: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3.5 2"/></svg>',
    split: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M5 4v5a3 3 0 0 0 3 3h11M5 20v-5a3 3 0 0 1 3-3"/><path d="m15.5 8.5 3.5 3.5-3.5 3.5"/></svg>',
    tag: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M12.6 3.5H20a.5.5 0 0 1 .5.5v7.4a2 2 0 0 1-.6 1.4l-8.2 8.2a2 2 0 0 1-2.8 0L3.7 15.8a2 2 0 0 1 0-2.8l8.2-8.2a2 2 0 0 1 1.4-.6Z" transform="rotate(90 12 12)"/><circle cx="16.5" cy="7.5" r="1.4"/></svg>',
    print: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M7 8V3.5h10V8"/><rect x="3.5" y="8" width="17" height="8" rx="2"/><path d="M7 13h10v7.5H7Z"/></svg>',
    check: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="m4.5 12.5 5 5 10-11"/></svg>',
    back: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 9h11a5 5 0 0 1 0 10h-3"/><path d="m8 5-4 4 4 4"/></svg>',
    drawer: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M3.5 9.5h17M5 4.5h14a1.5 1.5 0 0 1 1.5 1.5v11A2.5 2.5 0 0 1 18 19.5H6A2.5 2.5 0 0 1 3.5 17V6A1.5 1.5 0 0 1 5 4.5Z"/><path d="M9.5 14h5"/></svg>',
  };

  function iconSpan(name) {
    const span = document.createElement('span');
    span.className = 'tpr-btn-icon';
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

  /* صفحة POS: تنسيق + أيقونات SVG جديدة مكان إيموجي العرض الثابت وحده.
     النصوص والمعالجات والقيم باقية؛ لا عقدة تُحذف أو تُستبدل. */
  function applyPos() {
    if (document.documentElement.classList.contains('temo-pos-redesign')) return;
    injectStyle(CSS + MODAL_CSS, 'tpr-style');
    document.documentElement.classList.add('temo-pos-redesign');

    const paymentIcons = {
      cash: 'cash', mobile_wallet: 'wallet', bank: 'bank',
      deferred: 'clock', split: 'split',
    };
    document.querySelectorAll('.payment-method-btn[data-method]').forEach((btn) => {
      const name = paymentIcons[btn.getAttribute('data-method')];
      const first = btn.querySelector('span');
      if (name && first && !first.querySelector('svg')) {
        first.textContent = '';
        first.appendChild(iconSpan(name));
      }
    });
    document.querySelectorAll('.block-icon, .section-icon, .drawer-header-icon')
      .forEach((node) => {
        if (node.querySelector('svg')) return;
        const text = node.textContent.trim();
        if (!text) return;
        node.textContent = '';
        node.appendChild(iconSpan(
          node.classList.contains('drawer-header-icon') ? 'drawer' : 'tag'
        ));
      });
    const actionIcons = [
      ['.unified-btn-secondary', 'back'],
      ['.unified-btn-print', 'print'],
      ['.unified-btn-confirm', 'check'],
    ];
    actionIcons.forEach(([sel, name]) => {
      const btn = document.querySelector(sel);
      const first = btn && btn.querySelector('span');
      if (first && !first.querySelector('svg') && first.textContent.trim().length <= 2) {
        first.textContent = '';
        first.appendChild(iconSpan(name));
      }
    });
  }

  /* الشِل: الشكل الجديد يعمل فقط ومسار POS نشط، ويزول فور مغادرته.
     المراقبة على كلاسات التنقل وحدها — لا حدث نقر ولا منطق جديد. */
  function applyShell() {
    if (document.documentElement.classList.contains('temo-pos-shell-ready')) return;
    document.documentElement.classList.add('temo-pos-shell-ready');
    injectStyle(SHELL_CSS, 'tpr-shell-style');
    const sync = () => {
      const active = document.querySelector('#app-dock .nav-item.active');
      const onPos = !!(active && active.getAttribute('data-route') === 'pos');
      document.documentElement.classList.toggle('temo-pos-shell', onPos);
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
    if (document.querySelector('.wrap .cart-panel')) applyPos();
    else if (document.getElementById('app-dock')) applyShell();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', apply);
  } else {
    apply();
  }
})();
