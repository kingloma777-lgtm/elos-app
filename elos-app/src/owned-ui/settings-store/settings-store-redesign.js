'use strict';
/* إعادة تصميم الإعدادات + السكانر + المتجر (دفعتا 11-12) — طبقة عرض
   مملوكة تُحقن من main.js وقت تقديم /settings.html و/scanner-settings.html
   و/app.html و__owned/store.html فقط؛ ملفات البائع والمتجر على القرص
   لا تُلمس.
   · في الإعدادات: شريط أقسام أخضر داكن يمينًا (نفس 9 مداخل وبحثها)،
     رأس محتوى أخضر، وبطاقات أقسام بيضاء مجمّعة — نفس 16 لوحة و264
     معرّفًا ومعالجات وحقول وترتيب وصلاحيات (ترخيص/واتساب/شبكة/بيانات
     كما هي، لا عملية خارجية جديدة).
   · في السكانر: نفس 11 معرّفًا وحقول النطاق والمعاينة.
   · في المتجر: نفس 4 تبويبات و45 معرّفًا ونماذج الحجز/التتبع/الإعدادات.
   · في app.html (الشِل): لا تعمل إلا ومسار الإعدادات أو المتجر نشط؛
     عندها يتحول شريط التنقل السفلي القائم نفسه إلى شريط جانبي أيمن
     بهوية تيمو، ويعود كما كان فور مغادرتهما. لا رابط جديد، ولا
     إظهار/إخفاء صلاحية يتغيّر — المخفي بالصلاحية يبقى مخفيًا.
   لا شبكة ولا جسور ولا تخزين ولا حذف/استبدال عقد ولا إعادة تسمية.
   الأصوات القائمة (shared.js + صوت طلبات المتجر في badge.js) لا تُمس
   ولا يُضاف صوت. */
(function () {
  /* جرد المعرّفات كاملًا بترتيب DOM — عقد التكافؤ الذي يحرسه الاختبار. */
  const SETTINGS_IDS = [
    'settingsSidebar', 'settingsSearch', 'settingsNav', 'navEmpty',
    'contentHeadIcon', 'contentHeadTitle', 'contentHeadDesc', 'generalPanel',
    'companyName', 'country', 'currency', 'dateFormat',
    'industry', 'industryLockedHint', 'businessType', 'branchMode',
    'wholesaleEnabled', 'posGroupDevices', 'posSellerPick', 'deviceQtyMode',
    'logoPreview', 'companyLogoFile', 'companyLogo', 'appearancePanel',
    'themeBtnDark', 'themeBtnLight', 'fontScaleDecrease', 'fontScaleDisplay',
    'fontScaleSlider', 'fontScaleLabel', 'fontScaleIncrease', 'fontScaleReset',
    'printingPanel', 'printerSilentMode', 'printerDeviceGroup', 'printerDeviceName',
    'printerPaperWidth', 'printerFontSize', 'printerSilentBodyWidth', 'printerAutoCut',
    'cashDrawerPrinter', 'cashDrawerCommand', 'cashDrawerCustomGroup', 'cashDrawerCustom',
    'cashDrawerTestResult', 'posInvoicePaper', 'posReceiptTemplate', 'posReceiptLanguage',
    'invoiceDigits', 'repairInvoicePaper', 'repairReceiptTemplate', 'repairReceiptLanguage',
    'repairReceiptNote', 'repairWarrantyDays', 'repairWarrantyTerms', 'repairInvoiceFooter',
    'repairTrackEnabled', 'repairTrackShowCostGroup', 'repairTrackShowCost', 'a4OptionsGroup',
    'a4ColorMode', 'a4AccentColorGroup', 'a4AccentColor', 'a4PrinterDeviceName',
    'a4InvoiceTerms', 'a4HideSignature', 'a4HideHeaderTax', 'companyPhone',
    'companyAddress', 'extraPhonesList', 'extraAddressesList', 'printerFooterMessage',
    'printerShowDetails', 'printerShowSeller', 'printerShowClientBalance', 'barcodePrinterSilentMode',
    'barcodePrinterDeviceGroup', 'barcodePrinterDeviceName', 'repairLabelSize', 'repairLabelStyle',
    'repairLabelOffsetMm', 'labelDesignerRoot', 'notificationsPanel', 'notifications',
    'sounds', 'reminderNotif', 'salesNotif', 'stockNotif',
    'inventoryPanel', 'lowStockAlert', 'stockThreshold', 'preventNegativeStock',
    'lossSalePolicy', 'autoPricingEnabled', 'autoPricingFields', 'autoPricingDevices',
    'autoPricingAccessories', 'autoPricingRepairParts', 'autoPricingRound', 'loyaltyEnabled',
    'loyaltyEgpPerPointDevices', 'loyaltyEgpPerPointAccessories', 'loyaltyEgpPerPointRepairs', 'loyaltyPointValueEgp',
    'loyaltyRateHint', 'loyaltyMaxRedeemPercent', 'loyaltyMinRedeemPoints', 'repairsPanel',
    'repairCommissionTiming', 'payrollWeekStart', 'backupPanel', 'shop-email-status',
    'shop-email-linked-actions', 'shop-email-change-btn', 'shop-email-form', 'personal-email-input',
    'personal-pass-input', 'personal-pass2-input', 'personal-login-btn', 'shop-email-cancel-btn',
    'personal-login-result', 'cloudBackupBox', 'cloudBackupStatus', 'cloudBackupBtn',
    'cloudBackupResult', 'cloudRestoreListBtn', 'cloudRestoreList', 'cloudRestoreMsg',
    'lastBackupDate', 'dbSize', 'autoBackup', 'createBackupBtn',
    'backupResultBox', 'backupResultPath', 'copyBackupPathBtn', 'backupHistoryList',
    'walletsPanel', 'defaultWalletsList', 'walletsList', 'bankAccountsList',
    'safeNegativePolicy', 'transferCommissionType', 'transferRate_vodafone_cash', 'transferRate_etisalat_cash',
    'transferRate_orange_cash', 'transferRate_we_pay', 'transferRate_instapay', 'transferRate_other',
    'invoicesPanel', 'vatEnabled', 'vatFieldsGroup', 'vatRate',
    'vatNumber', 'invoiceCountersList', 'invoicePreviewList', 'messagingPanel',
    'waTemplateVars', 'waRepairTemplate', 'waTemplatePreview', 'networkPanel',
    'networkStatus', 'pairingSection', 'pairingAddress', 'pairingCopyBtn',
    'pairingPinValue', 'pinCopyBtn', 'pinRegenBtn', 'firewallRow',
    'pairingQR', 'localIPsList', 'connectedClientsList', 'dangerPanel',
    'aboutPanel', 'aboutVersion', 'licenseType', 'licensePanel',
    'licenseKey', 'licenseName', 'licenseActivation', 'licenseExpiry',
    'licenseStatus', 'machineIdValue', 'copyMachineIdBtn', 'newLicenseKey',
    'activateLicenseBtn', 'activateLicenseMsg', 'mobilePanel', 'mobile-link-status',
    'mobile-link-error', 'mobile-link-error-toggle', 'mobile-link-error-details', 'generate-link-btn',
    'qr-container', 'qr-canvas', 'link-credentials', 'link-code-input',
    'link-code-result', 'cloud-accuracy-box', 'cloud-cleanup-btn', 'cloud-cleanup-result',
    'sync-stale-branches-warning', 'sync-upload-branches', 'sync-upload-branches-list', 'whatsappPanel',
    'waRiskBox', 'waRiskAccepted', 'waStatusLine', 'waPairBtn',
    'waPauseBtn', 'waLogoutBtn', 'waQrBox', 'waQrImg',
    'waEnabled', 'waMode', 'waKeyword', 'waDailyCap',
    'waCapHint', 'waWarmup', 'waMinDelay', 'waWindowStart',
    'waWindowEnd', 'waNoReplyLimit', 'waAutoSendRow', 'waAutoSend',
    'waInvoiceFormat', 'waFooterText', 'debtTemplate', 'debtCooldown',
    'debtDailyLimit', 'debtAttach', 'debtSavedMsg', 'waSettingsSavedMsg',
    'waQueueCount', 'waQueueTable', 'waLogTable', 'walletModal',
    'walletModalTitle', 'walletForm', 'walletId', 'walletType',
    'walletName', 'walletProviderGroup', 'walletProvider', 'walletPhoneGroup',
    'walletPhone', 'bankNameGroup', 'bankName', 'accountNumberGroup',
    'accountNumber', 'walletNotes', 'walletIsDefault', 'walletIsActive',
    'bankAccountModal', 'bankAccountModalTitle', 'bankAccountForm', 'bankAccountId',
    'bankAccountBankName', 'bankAccountNumber', 'bankAccountName', 'bankAccountBranch',
    'bankAccountIban', 'bankAccountNotes', 'bankAccountIsDefault', 'bankAccountIsActive',
  ];
  const SCANNER_IDS = [
    'presetButtons', 'quietZoneValue', 'quietZone', 'minBarWidthValue',
    'minBarWidth', 'contrastValue', 'contrast', 'minLength',
    'timeout', 'soundFeedback', 'testBarcode',
  ];
  const STORE_IDS = [
    'linkBanner', 'tabs', 'reqBadge', 'cartBadge',
    'tab-products', 'summaryCards', 'section', 'search',
    'published', 'bulkPublish', 'bulkHide', 'items',
    'prevPage', 'pageInfo', 'nextPage', 'tab-requests',
    'statusTabs', 'requests', 'tab-settings', 'settingsForm',
    'slugPreview', 'settingsMsg', 'tab-storefront', 'sfShop',
    'sfSearch', 'sfSection', 'sfSort', 'sfRefresh',
    'sfItems', 'sfPrev', 'sfPageInfo', 'sfNext',
    'sfCart', 'sfCartTotal', 'sfCheckout', 'sfSubmit',
    'sfMsg', 'sfTrackCode', 'sfTrack', 'sfTrackOut',
    'sfOrders', 'modal', 'modalClose', 'modalBody',
    'toast',
  ];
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
  const SETTINGS_TABS = [
    'general', 'printing', 'invoices', 'wallets', 'operations',
    'whatsapp', 'connection', 'data', 'license',
  ];
  const SETTINGS_PANELS = [
    'generalPanel', 'appearancePanel', 'printingPanel', 'notificationsPanel',
    'inventoryPanel', 'repairsPanel', 'backupPanel', 'walletsPanel',
    'invoicesPanel', 'messagingPanel', 'networkPanel', 'dangerPanel',
    'aboutPanel', 'licensePanel', 'mobilePanel', 'whatsappPanel',
  ];
  const STORE_TABS = ['products', 'requests', 'settings', 'storefront'];
  const MODAL_IDS = ['walletModal', 'bankAccountModal'];

  const FONT_FACES = [400, 500, 700, 800, 900].map((w) =>
    '@font-face{font-family:\'Tajawal\';font-style:normal;font-weight:' + w
    + ';font-display:swap;src:url(\'app://elos/assets/fonts/tajawal-arabic-'
    + w + '.woff2\') format(\'woff2\');}'
    + '@font-face{font-family:\'Tajawal\';font-style:normal;font-weight:' + w
    + ';font-display:swap;src:url(\'app://elos/assets/fonts/tajawal-latin-'
    + w + '.woff2\') format(\'woff2\');unicode-range:U+0000-00FF,U+2000-206F;}'
  ).join('\n');

  const TOKENS = `
html.temo-ss-settings, html.temo-ss-scanner, html.temo-ss-store, html.temo-ss-shell{
  --tss-green:#0a2e2a; --tss-green-2:#0e3d37; --tss-green-3:#14524a;
  --tss-cream:#f6f2ea; --tss-gold:#d7a13c; --tss-gold-soft:#f3e3bd;
  --tss-bg:#f6f2ea; --tss-card:#ffffff; --tss-card-2:#fbf8f1;
  --tss-text:#17302b; --tss-muted:#687a72; --tss-line:#e4ddd0;
  --tss-field:#fdfbf7; --tss-danger:#9b2c24; --tss-danger-bg:#fdf0ee;
  --tss-danger-line:#ecc3bd; --tss-ok:#176b4d; --tss-ok-bg:#eaf5ef;
  --tss-ok-line:#bfe0cf; --tss-warn:#8a5a0b; --tss-warn-bg:#fdf6e0;
  --tss-warn-line:#ecd9a8;
  --tss-shadow:0 14px 34px rgba(10,46,42,.13),0 2px 8px rgba(10,46,42,.07);
  --tss-body:'Tajawal','Segoe UI',system-ui,sans-serif;
  --tss-head:'Noto Kufi Arabic','Tajawal','Segoe UI',system-ui,sans-serif;
}
html.temo-ss-settings[data-theme="dark"], html.temo-ss-scanner[data-theme="dark"],
html.temo-ss-store[data-theme="dark"], html.temo-ss-shell[data-theme="dark"]{
  --tss-bg:#071512; --tss-card:#10241f; --tss-card-2:#0c1d19;
  --tss-text:#f1ead9; --tss-muted:#a7b8ae; --tss-line:#29463e;
  --tss-field:#0a1a16; --tss-danger:#f0b3ab; --tss-danger-bg:#3a1d1a;
  --tss-danger-line:#6b3730; --tss-ok:#9fd8bb; --tss-ok-bg:#143327;
  --tss-ok-line:#2c5c46; --tss-warn:#ecca8a; --tss-warn-bg:#33270e;
  --tss-warn-line:#6b551f; --tss-shadow:0 14px 34px rgba(0,0,0,.45),0 2px 8px rgba(0,0,0,.3);
}
`;

  /* ── الشِل أثناء الإعدادات/المتجر فقط: الشريط السفلي يصير أيمن ── */
  const SHELL_CSS = FONT_FACES + TOKENS + `
html.temo-ss-shell body{font-family:var(--tss-body);background:var(--tss-bg);color:var(--tss-text)}
html.temo-ss-shell body::before{display:none}
html.temo-ss-shell .custom-titlebar{
  background:var(--tss-green);color:var(--tss-cream);
  border-bottom:2px solid var(--tss-gold);font-family:var(--tss-head);
}
html.temo-ss-shell .titlebar-company,html.temo-ss-shell .titlebar-page-title{color:var(--tss-cream)}
html.temo-ss-shell .titlebar-btn{color:var(--tss-cream);border-radius:8px}
html.temo-ss-shell .titlebar-btn:hover{background:rgba(246,242,234,.14)}
html.temo-ss-shell .titlebar-btn.close:hover{background:#b3402f;color:#fff}
html.temo-ss-shell .main-content{margin-right:218px;background:var(--tss-bg)}
html.temo-ss-shell body.fullscreen-mode .main-content{margin-right:0}
html.temo-ss-shell body.fullscreen-mode .bottom-dock{display:none !important}
html.temo-ss-shell .bottom-dock{
  position:fixed;top:44px;right:0;bottom:0;width:218px;z-index:400;
  display:flex;flex-direction:column;align-items:stretch;justify-content:flex-start;
  gap:0;padding:14px 12px 12px;overflow-y:auto;overflow-x:hidden;
  background:linear-gradient(180deg,var(--tss-green) 0%,#082420 100%);
  border-top:0;border-left:1px solid rgba(215,161,60,.35);
  box-shadow:-8px 0 26px rgba(10,46,42,.22);color:var(--tss-cream);
  scrollbar-width:thin;scrollbar-color:rgba(215,161,60,.55) transparent;
}
html.temo-ss-shell .bottom-dock::before{
  order:-2;content:"ت  تيمو";display:flex;align-items:center;justify-content:center;
  margin:2px 4px 4px;padding:12px 8px;border-radius:16px;
  border:1px solid rgba(215,161,60,.55);background:rgba(246,242,234,.06);
  color:var(--tss-cream);font-family:var(--tss-head);font-size:1.25rem;font-weight:800;
  letter-spacing:.02em;box-shadow:inset 0 0 0 3px rgba(215,161,60,.10);
}
html.temo-ss-shell .bottom-dock::after{
  order:-1;content:"الإعدادات";display:block;text-align:center;margin:0 0 12px;
  color:var(--tss-gold);font-family:var(--tss-head);font-size:.78rem;font-weight:700;
  letter-spacing:.14em;
}
html.temo-ss-shell.temo-ss-store-on .bottom-dock::after{content:"متجر المحل"}
html.temo-ss-shell .dock-nav{
  flex:1 1 auto;display:flex;flex-direction:column;align-items:stretch;
  justify-content:flex-start;gap:3px;min-width:0;overflow:visible;
}
html.temo-ss-shell .dock-sep{width:auto;height:1px;margin:8px 6px;background:rgba(246,242,234,.16)}
html.temo-ss-shell .bottom-dock .nav-item,
html.temo-ss-shell .bottom-dock .nav-dropdown-toggle{
  flex-direction:row;align-items:center;justify-content:flex-start;gap:11px;
  width:100%;min-width:0;padding:10px 12px;border-radius:13px;
  color:rgba(246,242,234,.82) !important;border:1px solid transparent;
  background:transparent !important;
  font-family:var(--tss-head);font-size:.92rem;font-weight:700;text-align:right;
  transition:background .14s,color .14s,border-color .14s;
}
html.temo-ss-shell .bottom-dock .nav-item:hover,
html.temo-ss-shell .bottom-dock .nav-dropdown-toggle:hover{
  background:rgba(246,242,234,.09) !important;color:var(--tss-cream) !important;
  border-color:rgba(215,161,60,.35) !important;
}
html.temo-ss-shell .bottom-dock .nav-item.active{
  background:var(--tss-cream) !important;color:var(--tss-green) !important;
  border-color:var(--tss-gold) !important;
  box-shadow:inset -4px 0 0 var(--tss-gold),0 8px 18px rgba(0,0,0,.22);
}
html.temo-ss-shell .bottom-dock .nav-dropdown.open > .nav-dropdown-toggle,
html.temo-ss-shell .bottom-dock .nav-dropdown:has(.nav-item.active) > .nav-dropdown-toggle{
  background:rgba(215,161,60,.16);color:var(--tss-gold);border-color:rgba(215,161,60,.45);
}
html.temo-ss-shell .bottom-dock .nav-icon{width:22px;height:22px;flex:none;font-size:20px}
html.temo-ss-shell .bottom-dock .nav-icon svg{width:22px;height:22px}
html.temo-ss-shell .bottom-dock .nav-text{flex:1;font-size:.92rem;line-height:1.35;white-space:normal}
html.temo-ss-shell .bottom-dock .nav-badge{
  background:#b3402f;color:#fff;border-radius:999px;padding:1px 8px;
  font-size:.72rem;font-weight:800;
}
html.temo-ss-shell .bottom-dock .nav-caret{
  position:static;width:14px;height:14px;flex:none;opacity:.65;
  transform:rotate(90deg);transition:transform .16s,opacity .16s;
}
html.temo-ss-shell .bottom-dock .nav-dropdown.open .nav-caret{opacity:1;color:var(--tss-gold);transform:rotate(-90deg)}
html.temo-ss-shell .bottom-dock .nav-dropdown{position:relative;margin:0}
html.temo-ss-shell .bottom-dock .nav-dropdown-menu{
  position:static;transform:none;min-width:0;width:100%;margin:3px 0 6px;
  padding:6px;background:rgba(246,242,234,.06);
  border:1px solid rgba(215,161,60,.28);border-radius:14px;box-shadow:none;
  flex-direction:column;gap:2px;
}
html.temo-ss-shell .bottom-dock .nav-dropdown-menu::after{display:none}
html.temo-ss-shell .bottom-dock .nav-dropdown-menu .nav-item{padding:8px 10px;font-size:.86rem;border-radius:10px}
html.temo-ss-shell .bottom-dock .nav-dropdown-menu .nav-icon{width:18px;height:18px}
html.temo-ss-shell .bottom-dock .nav-dropdown-menu .nav-icon svg{width:18px;height:18px}
html.temo-ss-shell .bottom-dock .nav-dropdown-menu .nav-text{font-size:.86rem}
html.temo-ss-shell .bottom-dock .nav-subflyout-menu{
  position:static;display:flex;min-width:0;margin:2px 0 4px;padding:4px 14px 4px 4px;
  background:transparent;border:0;box-shadow:none;flex-direction:column;gap:2px;
}
html.temo-ss-shell .bottom-dock .nav-sub-caret{display:none}
html.temo-ss-shell .dock-user{
  position:static;transform:none;flex:none;display:flex;flex-direction:column;
  align-items:stretch;gap:8px;margin-top:14px;padding-top:12px;
  border-top:1px solid rgba(246,242,234,.16);
}
html.temo-ss-shell .dock-user-card{
  padding:9px 11px;background:rgba(246,242,234,.07);
  border:1px solid rgba(215,161,60,.35);border-radius:14px;
}
html.temo-ss-shell .dock-user .user-avatar{
  width:38px;height:38px;border-radius:12px;background:var(--tss-gold);color:var(--tss-green);
  font-family:var(--tss-head);font-weight:800;
}
html.temo-ss-shell .dock-user .user-info{display:flex}
html.temo-ss-shell .dock-user .user-name{color:var(--tss-cream);font-family:var(--tss-head)}
html.temo-ss-shell .dock-user .user-role{color:var(--tss-gold)}
html.temo-ss-shell .dock-logout{
  height:42px;border-radius:13px;background:rgba(179,64,47,.16);
  border:1px solid rgba(240,179,171,.4);color:#f3c1ba !important;
  font-family:var(--tss-head);font-weight:800;
}
html.temo-ss-shell .dock-logout:hover{background:rgba(179,64,47,.3);color:#fff !important;transform:none}
html.temo-ss-shell .dock-logout-text{display:inline}
html.temo-ss-shell .top-header{
  background:var(--tss-card) !important;border-bottom:1px solid var(--tss-line) !important;
  box-shadow:0 4px 16px rgba(10,46,42,.06);padding:6px 14px;gap:10px;
  height:auto;min-height:var(--header-height,64px);flex-wrap:wrap;
}
html.temo-ss-shell .header-brand-group{flex:none;gap:9px}
html.temo-ss-shell .header-brand-text{max-width:150px}
html.temo-ss-shell .header-brand-text span{display:none}
html.temo-ss-shell .header-brand-group .page-title{white-space:nowrap}
html.temo-ss-shell .header-actions{flex-wrap:wrap;justify-content:flex-end;row-gap:6px}
html.temo-ss-shell .time-display .time-date{display:none}
html.temo-ss-shell .header-btn kbd{display:none}
html.temo-ss-shell .header-logo{
  width:44px;height:44px;border-radius:14px;background:var(--tss-green);
  border:1px solid rgba(215,161,60,.6);
}
html.temo-ss-shell .header-brand-text h1{color:var(--tss-text);font-family:var(--tss-head);font-size:1.05rem}
html.temo-ss-shell .header-brand-sep{background:var(--tss-line)}
html.temo-ss-shell .header-brand-group .page-title h1{
  color:var(--tss-green);font-family:var(--tss-head);font-size:1.15rem;font-weight:800;
}
html.temo-ss-shell[data-theme="dark"] .header-brand-group .page-title h1{color:var(--tss-cream)}
html.temo-ss-shell .page-title-icon{color:var(--tss-gold)}
html.temo-ss-shell #branchScopeSelect{
  background:var(--tss-field);color:var(--tss-text);border:1.5px solid var(--tss-line);
  border-radius:11px;padding:7px 10px;font-family:var(--tss-body);font-weight:700;
}
html.temo-ss-shell .branch-sync-btn{
  background:var(--tss-card-2);color:var(--tss-green);border:1.5px solid var(--tss-line);border-radius:11px;
}
html.temo-ss-shell[data-theme="dark"] .branch-sync-btn{color:var(--tss-gold)}
html.temo-ss-shell .header-actions{gap:8px}
html.temo-ss-shell .header-btn{
  background:var(--tss-card-2);color:var(--tss-text);
  border:1.5px solid var(--tss-line);border-radius:12px;
  font-family:var(--tss-head);font-weight:700;padding:6px 8px;font-size:.82rem;white-space:nowrap;
  transition:border-color .14s,background .14s,color .14s;
}
html.temo-ss-shell .header-btn:hover{border-color:var(--tss-gold);background:var(--tss-gold-soft);color:var(--tss-green)}
html.temo-ss-shell[data-theme="dark"] .header-btn:hover{background:rgba(215,161,60,.16);color:var(--tss-gold)}
html.temo-ss-shell .header-btn.danger{color:var(--tss-danger);border-color:var(--tss-danger-line)}
html.temo-ss-shell .header-btn:disabled{opacity:.5;cursor:not-allowed}
html.temo-ss-shell .time-display{color:var(--tss-muted);font-weight:700}
html.temo-ss-shell .time-icon{color:#9a6a14}
html.temo-ss-shell #page-container{background:var(--tss-bg)}
html.temo-ss-shell .app-footer{background:var(--tss-card);border-top:1px solid var(--tss-line);color:var(--tss-muted)}
html.temo-ss-shell button:focus-visible,html.temo-ss-shell a:focus-visible,
html.temo-ss-shell select:focus-visible{outline:3px solid rgba(215,161,60,.65);outline-offset:2px}
@media (max-width:1100px){
  html.temo-ss-shell .main-content{margin-right:76px}
  html.temo-ss-shell .bottom-dock{width:76px;padding:12px 8px}
  html.temo-ss-shell .bottom-dock::before{content:"ت";font-size:1.3rem;padding:10px 4px}
  html.temo-ss-shell .bottom-dock::after{display:none}
  html.temo-ss-shell .bottom-dock .nav-item,
  html.temo-ss-shell .bottom-dock .nav-dropdown-toggle{justify-content:center;padding:10px 4px}
  html.temo-ss-shell .bottom-dock .nav-text{display:none}
  html.temo-ss-shell .bottom-dock .nav-caret{display:none}
  html.temo-ss-shell .bottom-dock .nav-dropdown-menu{padding:4px}
  html.temo-ss-shell .dock-user .user-info{display:none}
  html.temo-ss-shell .dock-logout-text{display:none}
  html.temo-ss-shell .dock-user-card{justify-content:center;padding:6px}
}
@media (prefers-reduced-motion:reduce){
  html.temo-ss-shell *,html.temo-ss-shell *::before,html.temo-ss-shell *::after{
    animation-duration:.01ms !important;animation-iteration-count:1 !important;
    transition-duration:.01ms !important;scroll-behavior:auto !important;
  }
}
`;

  /* ── صفحة الإعدادات نفسها ── */
  const SETTINGS_CSS = FONT_FACES + TOKENS + `
html.temo-ss-settings body{
  font-family:var(--tss-body);background:var(--tss-bg);color:var(--tss-text);
  padding-bottom:28px;scrollbar-width:thin;scrollbar-color:rgba(215,161,60,.55) transparent;
}
html.temo-ss-settings h1,html.temo-ss-settings h2,html.temo-ss-settings h3,
html.temo-ss-settings button{font-family:var(--tss-head)}
html.temo-ss-settings input,html.temo-ss-settings select,html.temo-ss-settings textarea{
  font-family:var(--tss-body);accent-color:var(--tss-green-3);
}
html.temo-ss-settings button:focus-visible,html.temo-ss-settings a:focus-visible,
html.temo-ss-settings input:focus-visible,html.temo-ss-settings select:focus-visible,
html.temo-ss-settings textarea:focus-visible,html.temo-ss-settings .nav-item:focus-visible{
  outline:3px solid rgba(215,161,60,.65);outline-offset:2px;
}
html.temo-ss-settings .container{max-width:1500px;padding:16px 18px}
html.temo-ss-settings .settings-layout{gap:16px}

/* شريط أقسام الإعدادات: أخضر داكن، بحث + مجموعات + مداخل */
html.temo-ss-settings .settings-sidebar{
  width:262px;top:16px;max-height:calc(100vh - 32px);padding:14px 12px;
  background:linear-gradient(180deg,var(--tss-green) 0%,#082420 100%);
  border:1px solid rgba(215,161,60,.35);border-radius:20px;
  box-shadow:var(--tss-shadow);color:var(--tss-cream);
  scrollbar-width:thin;scrollbar-color:rgba(215,161,60,.55) transparent;
}
html.temo-ss-settings .settings-search-wrap{margin-bottom:12px}
html.temo-ss-settings .settings-sidebar input.settings-search{
  padding:11px 38px 11px 12px;background:rgba(246,242,234,.08) !important;
  border:1.5px solid rgba(215,161,60,.4) !important;border-radius:13px;
  color:var(--tss-cream) !important;font-size:.9rem;font-weight:600;
}
html.temo-ss-settings .settings-sidebar input.settings-search::placeholder{color:rgba(246,242,234,.55)}
html.temo-ss-settings .settings-sidebar input.settings-search:focus{
  outline:none;border-color:var(--tss-gold);box-shadow:0 0 0 3px rgba(215,161,60,.3);
  background:rgba(246,242,234,.13);
}
html.temo-ss-settings .settings-search-icon{
  font-size:0;width:18px;height:18px;opacity:.85;right:12px;
  background:center/contain no-repeat url("data:image/svg+xml,%3Csvg xmlns='http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg' viewBox='0 0 24 24' fill='none' stroke='%23d7a13c' stroke-width='2.2' stroke-linecap='round'%3E%3Ccircle cx='11' cy='11' r='7'/%3E%3Cpath d='m20 20-3.8-3.8'/%3E%3C/svg%3E");
}
html.temo-ss-settings .nav-group{margin-bottom:10px}
html.temo-ss-settings .nav-group-title{
  color:var(--tss-gold);font-family:var(--tss-head);font-size:.72rem;font-weight:800;
  letter-spacing:.12em;padding:8px 12px 5px;opacity:1;
}
html.temo-ss-settings .nav-item{
  gap:11px;padding:10px 12px;border-radius:13px;color:rgba(246,242,234,.85);
  font-family:var(--tss-head);font-size:.92rem;font-weight:700;
  border:1px solid transparent;transition:background .14s,color .14s,border-color .14s;
}
html.temo-ss-settings .nav-item:hover{
  background:rgba(246,242,234,.09);color:var(--tss-cream);border-color:rgba(215,161,60,.35);
}
html.temo-ss-settings .nav-item.active{
  background:var(--tss-cream);color:var(--tss-green);border-color:var(--tss-gold);
  box-shadow:inset -4px 0 0 var(--tss-gold),0 8px 18px rgba(0,0,0,.22);
}
html.temo-ss-settings .nav-item.active::before{display:none}
html.temo-ss-settings .nav-item-icon{
  width:24px;height:24px;flex:none;display:inline-flex;align-items:center;justify-content:center;
}
html.temo-ss-settings .nav-item-icon svg{width:21px;height:21px}
html.temo-ss-settings .nav-empty{color:rgba(246,242,234,.7);font-weight:700;padding:16px 12px}

/* رأس المحتوى + اللوحات */
html.temo-ss-settings .settings-content{
  background:transparent;border:0;box-shadow:none;padding:0;min-height:0;
}
html.temo-ss-settings .content-head{
  display:flex;align-items:center;gap:14px;margin-bottom:16px;padding:18px 20px;
  background:linear-gradient(120deg,var(--tss-green-2),var(--tss-green));
  border:1px solid rgba(215,161,60,.45);border-radius:20px;color:var(--tss-cream);
  box-shadow:var(--tss-shadow);
}
html.temo-ss-settings .content-head-icon{
  width:52px;height:52px;flex:none;display:flex;align-items:center;justify-content:center;
  font-size:0;border-radius:16px;background:rgba(215,161,60,.16);
  border:1px solid rgba(215,161,60,.6);
  background-image:url("data:image/svg+xml,%3Csvg xmlns='http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg' viewBox='0 0 24 24' fill='none' stroke='%23d7a13c' stroke-width='1.9' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M4 7h9M17 7h3M4 12h3M11 12h9M4 17h11M19 17h1'/%3E%3Ccircle cx='15' cy='7' r='2.2'/%3E%3Ccircle cx='9' cy='12' r='2.2'/%3E%3Ccircle cx='17' cy='17' r='2.2'/%3E%3C/svg%3E");
  background-repeat:no-repeat;background-position:center;background-size:28px;
}
html.temo-ss-settings .content-head-title{
  font-family:var(--tss-head);font-size:1.35rem;font-weight:800;color:var(--tss-cream);
}
html.temo-ss-settings .content-head-desc{color:rgba(246,242,234,.75);font-weight:600;margin-top:2px}
html.temo-ss-settings .panel{animation:none}
html.temo-ss-settings .settings-grid{gap:16px}
html.temo-ss-settings .settings-section{
  background:var(--tss-card);border:1px solid var(--tss-line);border-radius:19px;
  padding:20px;box-shadow:0 3px 12px rgba(10,46,42,.05);margin-bottom:16px;
}
html.temo-ss-settings .section-header{
  display:flex;align-items:center;gap:12px;padding-bottom:13px;margin-bottom:16px;
  border-bottom:1.5px solid var(--tss-line);
}
html.temo-ss-settings .section-icon{
  width:42px;height:42px;flex:none;display:flex;align-items:center;justify-content:center;
  border-radius:13px;background:var(--tss-ok-bg);border:1px solid var(--tss-ok-line);
  color:var(--tss-green-3);font-size:19px;
}
html.temo-ss-settings[data-theme="dark"] .section-icon{color:var(--tss-gold)}
html.temo-ss-settings .section-icon svg{width:21px;height:21px}
html.temo-ss-settings .section-title{
  font-family:var(--tss-head);font-size:1.05rem;font-weight:800;color:var(--tss-green);
}
html.temo-ss-settings[data-theme="dark"] .section-title{color:var(--tss-cream)}
html.temo-ss-settings .section-desc{color:var(--tss-muted);font-size:.85rem;font-weight:600;margin-top:2px}
html.temo-ss-settings .panel > .section-title{margin:4px 2px 14px;font-size:1.15rem}

/* نماذج مجمّعة */
html.temo-ss-settings .form-group{margin-bottom:14px}
html.temo-ss-settings .form-label{
  display:block;margin-bottom:6px;color:var(--tss-text);
  font-size:.86rem;font-weight:800;font-family:var(--tss-head);
}
html.temo-ss-settings .settings-content input.form-input,
html.temo-ss-settings .settings-content select.form-select,
html.temo-ss-settings .settings-content select.form-input,
html.temo-ss-settings .settings-content textarea.form-textarea,
html.temo-ss-settings .settings-content textarea.form-input,
html.temo-ss-settings .modal-body input.form-input,
html.temo-ss-settings .modal-body select.form-input,
html.temo-ss-settings .modal-body textarea.form-input{
  width:100%;max-width:520px;padding:10px 13px;background:var(--tss-field) !important;
  color:var(--tss-text) !important;border:1.5px solid var(--tss-line) !important;border-radius:12px;
  font-size:.93rem;font-weight:600;transition:border-color .14s,box-shadow .14s;
}
html.temo-ss-settings .settings-content input.form-input:focus,
html.temo-ss-settings .settings-content select:focus,
html.temo-ss-settings .settings-content textarea:focus,
html.temo-ss-settings .modal-body input.form-input:focus{
  outline:none;border-color:var(--tss-gold);box-shadow:0 0 0 3px rgba(215,161,60,.28);
}
html.temo-ss-settings .form-input:disabled,html.temo-ss-settings .form-select:disabled,
html.temo-ss-settings input:disabled,html.temo-ss-settings select:disabled,
html.temo-ss-settings textarea:disabled{opacity:.55;cursor:not-allowed}
html.temo-ss-settings .form-hint,html.temo-ss-settings small{color:var(--tss-muted);font-weight:600}
html.temo-ss-settings input[type="checkbox"],html.temo-ss-settings input[type="radio"]{
  width:18px;height:18px;flex:none;cursor:pointer;
}
html.temo-ss-settings input[type="range"]{accent-color:var(--tss-gold);cursor:pointer}
html.temo-ss-settings input[type="color"]{
  width:64px;height:42px;padding:4px;background:var(--tss-field);
  border:1.5px solid var(--tss-line);border-radius:12px;cursor:pointer;
}
html.temo-ss-settings code{
  background:var(--tss-card-2);border:1px solid var(--tss-line);border-radius:9px;
  padding:2px 8px;color:var(--tss-text);
}
html.temo-ss-settings .extra-contact-row{display:flex;gap:8px;align-items:center;margin-bottom:8px;flex-wrap:wrap}

/* أزرار */
html.temo-ss-settings .btn{
  display:inline-flex;align-items:center;justify-content:center;gap:8px;
  padding:10px 18px;border-radius:13px;border:1.5px solid var(--tss-line);
  background:var(--tss-card);color:var(--tss-text);cursor:pointer;
  font-size:.9rem;font-weight:800;transition:border-color .14s,background .14s,filter .14s;
}
html.temo-ss-settings .btn:hover{border-color:var(--tss-gold);transform:none;box-shadow:none}
html.temo-ss-settings .btn-primary{
  background:linear-gradient(120deg,var(--tss-green-2),var(--tss-green));
  color:var(--tss-cream);border-color:var(--tss-green);
  box-shadow:inset 0 -3px 0 rgba(215,161,60,.85);
}
html.temo-ss-settings .btn-primary:hover{filter:brightness(1.14)}
html.temo-ss-settings .btn-success{
  background:linear-gradient(120deg,#1d7a55,var(--tss-ok));color:#fff;border-color:var(--tss-ok);
}
html.temo-ss-settings[data-theme="dark"] .btn-success{color:#071512}
html.temo-ss-settings .btn-danger{
  background:linear-gradient(120deg,#b3402f,var(--tss-danger));color:#fff;border-color:var(--tss-danger);
}
html.temo-ss-settings[data-theme="dark"] .btn-danger{color:#2a100d}
html.temo-ss-settings .btn-warning{
  background:linear-gradient(120deg,var(--tss-gold),#c48f2e);color:var(--tss-green);border-color:var(--tss-gold);
}
html.temo-ss-settings .btn-secondary,html.temo-ss-settings .btn-outline{
  background:var(--tss-card-2);color:var(--tss-text);
}
html.temo-ss-settings .btn-sm{padding:7px 13px;font-size:.82rem;border-radius:11px}
html.temo-ss-settings .btn-full{width:100%}
html.temo-ss-settings .btn:disabled{opacity:.5;cursor:not-allowed;filter:none}
html.temo-ss-settings .action-buttons{display:flex;gap:10px;flex-wrap:wrap;margin-top:16px}

/* مفاتيح تبديل + صفوف */
html.temo-ss-settings .toggle-group,html.temo-ss-settings .form-group.toggle-row{
  display:flex;align-items:center;justify-content:space-between;gap:14px;
  padding:13px 15px;margin-bottom:10px;background:var(--tss-card-2);
  border:1.5px solid var(--tss-line);border-radius:15px;
}
html.temo-ss-settings .toggle-group:hover{border-color:var(--tss-gold);background:var(--tss-card-2)}
html.temo-ss-settings .toggle-label{font-weight:800;font-family:var(--tss-head);color:var(--tss-text)}
html.temo-ss-settings .toggle-desc{color:var(--tss-muted);font-size:.83rem;font-weight:600;margin-top:2px}
html.temo-ss-settings .toggle-switch{width:50px;height:27px;flex:none}
html.temo-ss-settings .toggle-slider{
  background:var(--tss-line);border-radius:999px;transition:background .16s;
}
html.temo-ss-settings .toggle-slider:before{
  height:21px;width:21px;left:3px;bottom:3px;background:#fff;
  box-shadow:0 2px 6px rgba(10,46,42,.3);transition:transform .16s;
}
html.temo-ss-settings input:checked + .toggle-slider{background:var(--tss-green-3)}
html.temo-ss-settings input:checked + .toggle-slider:before{transform:translateX(23px)}
html.temo-ss-settings input:focus-visible + .toggle-slider{
  outline:3px solid rgba(215,161,60,.65);outline-offset:2px;
}

/* صناديق معلومات/تنبيه/خطر + ملاحظات */
html.temo-ss-settings .info-box{
  background:var(--tss-ok-bg);border:1.5px solid var(--tss-ok-line);
  border-radius:15px;padding:14px 16px;margin-bottom:14px;
}
html.temo-ss-settings .info-box.warning{background:var(--tss-warn-bg);border-color:var(--tss-warn-line)}
html.temo-ss-settings .info-box.danger{background:var(--tss-danger-bg);border-color:var(--tss-danger-line)}
html.temo-ss-settings .info-box-title{
  font-family:var(--tss-head);font-weight:800;color:var(--tss-green);margin-bottom:4px;
}
html.temo-ss-settings[data-theme="dark"] .info-box-title{color:var(--tss-cream)}
html.temo-ss-settings .info-box.warning .info-box-title{color:var(--tss-warn)}
html.temo-ss-settings .info-box.danger .info-box-title{color:var(--tss-danger)}
html.temo-ss-settings .info-box-text{color:var(--tss-muted);font-weight:600;line-height:1.7}
html.temo-ss-settings .settings-note{
  background:var(--tss-warn-bg);border:1.5px solid var(--tss-warn-line);
  border-inline-start:4px solid var(--tss-gold);border-radius:13px;
  padding:11px 14px;color:var(--tss-text);font-weight:600;line-height:1.7;
}
html.temo-ss-settings #dangerPanel .settings-section{border-color:var(--tss-danger-line)}
html.temo-ss-settings #dangerPanel .section-title{color:var(--tss-danger)}

/* ثيم + حجم خط + شعار + إحصائيات */
html.temo-ss-settings .theme-segmented{
  background:var(--tss-card-2);border:1.5px solid var(--tss-line);border-radius:14px;padding:4px;gap:4px;
}
html.temo-ss-settings .theme-segmented .theme-choice{
  border-radius:11px;color:var(--tss-muted);font-family:var(--tss-head);font-weight:800;
}
html.temo-ss-settings .theme-segmented .theme-choice:hover{background:rgba(215,161,60,.14)}
html.temo-ss-settings .theme-segmented .theme-choice.active{
  background:var(--tss-green);color:var(--tss-cream);box-shadow:inset 0 -3px 0 rgba(215,161,60,.85);
}
html.temo-ss-settings .font-scale-step{
  background:var(--tss-card-2);border:1.5px solid var(--tss-line);border-radius:12px;color:var(--tss-text);
}
html.temo-ss-settings .font-scale-step:hover{border-color:var(--tss-gold)}
html.temo-ss-settings .font-scale-value{color:var(--tss-green);font-family:var(--tss-head)}
html.temo-ss-settings[data-theme="dark"] .font-scale-value{color:var(--tss-gold)}
html.temo-ss-settings .font-scale-reset{color:var(--tss-muted);font-weight:700}
html.temo-ss-settings .logo-upload-box{
  background:var(--tss-card-2);border:1.5px solid var(--tss-line);border-radius:16px;padding:14px;
}
html.temo-ss-settings .logo-preview{
  border:2px dashed var(--tss-gold);border-radius:14px;background:var(--tss-field);color:var(--tss-muted);
}
html.temo-ss-settings .stats-row{gap:12px}
html.temo-ss-settings .stat-item{
  background:var(--tss-card-2);border:1.5px solid var(--tss-line);border-radius:16px;padding:14px;
}
html.temo-ss-settings .stat-icon{
  background:var(--tss-gold-soft);border:1px solid var(--tss-gold);border-radius:13px;color:#6d4c0d;
}
html.temo-ss-settings[data-theme="dark"] .stat-icon{background:rgba(215,161,60,.15);color:var(--tss-gold)}
html.temo-ss-settings .stat-label{color:var(--tss-muted);font-weight:700}
html.temo-ss-settings .stat-value{color:var(--tss-text);font-family:var(--tss-head);font-weight:800}
html.temo-ss-settings .spinner{
  border-color:var(--tss-line);border-top-color:var(--tss-gold);
}
html.temo-ss-settings .elos-version-mm{color:var(--tss-muted);font-weight:700}

/* جداول ديناميكية (طابور/سجل واتساب، محافظ، نسخ، أجهزة) */
html.temo-ss-settings table{width:100%;border-collapse:separate;border-spacing:0;font-size:.88rem}
html.temo-ss-settings th{
  background:var(--tss-green);color:var(--tss-cream);font-family:var(--tss-head);
  font-weight:800;padding:10px 12px;text-align:right;
}
html.temo-ss-settings th:first-child{border-radius:0 12px 0 0}
html.temo-ss-settings th:last-child{border-radius:12px 0 0 0}
html.temo-ss-settings td{
  padding:9px 12px;border-bottom:1px solid var(--tss-line);color:var(--tss-text);font-weight:600;
}
html.temo-ss-settings tr:hover td{background:var(--tss-card-2)}
html.temo-ss-settings #waQueueTable,html.temo-ss-settings #waLogTable{
  border:1.5px solid var(--tss-line);border-radius:14px;overflow:auto;background:var(--tss-card);
}

/* مودالات المحفظة/البنك + حوارات elos + تنبيهات */
html.temo-ss-settings .modal{background:rgba(7,26,23,.55);backdrop-filter:blur(2px)}
html.temo-ss-settings .modal-content{
  background:var(--tss-card) !important;color:var(--tss-text);border:1px solid var(--tss-line);
  border-radius:21px !important;box-shadow:0 28px 70px rgba(7,26,23,.4);overflow:hidden;
}
html.temo-ss-settings .modal-header{
  display:flex;align-items:center;justify-content:space-between;gap:12px;
  padding:16px 20px !important;background:linear-gradient(120deg,var(--tss-green-2),var(--tss-green)) !important;
  color:var(--tss-cream);border-bottom:2px solid var(--tss-gold) !important;
}
html.temo-ss-settings .modal-header h3{color:var(--tss-cream) !important;font-size:1.05rem}
html.temo-ss-settings .modal-close{
  width:34px;height:34px;border-radius:11px;border:1px solid rgba(215,161,60,.55);
  background:rgba(246,242,234,.08);color:var(--tss-cream);cursor:pointer;font-size:18px;
}
html.temo-ss-settings .modal-close:hover{background:rgba(179,64,47,.35)}
html.temo-ss-settings .modal-body{padding:20px;background:var(--tss-card)}
html.temo-ss-settings .elos-modal-box,html.temo-ss-settings .elos-modal{
  background:var(--tss-card) !important;color:var(--tss-text) !important;
  border:1px solid var(--tss-line) !important;border-radius:20px !important;
  box-shadow:0 28px 70px rgba(7,26,23,.4) !important;font-family:var(--tss-body);
}
html.temo-ss-settings .elos-modal-header{
  font-family:var(--tss-head);font-weight:800;color:var(--tss-green);
}
html.temo-ss-settings[data-theme="dark"] .elos-modal-header{color:var(--tss-cream)}
html.temo-ss-settings .elos-modal-body{color:var(--tss-muted);font-weight:600;line-height:1.7}
html.temo-ss-settings .elos-modal-input{
  background:var(--tss-field) !important;color:var(--tss-text) !important;
  border:1.5px solid var(--tss-line) !important;border-radius:12px !important;
}
html.temo-ss-settings .elos-modal-btn{
  border-radius:12px !important;font-family:var(--tss-head);font-weight:800;cursor:pointer;
  padding:10px 18px;border:1.5px solid var(--tss-line);background:var(--tss-card-2);color:var(--tss-text);
}
html.temo-ss-settings .elos-modal-btn-primary{
  background:linear-gradient(120deg,var(--tss-green-2),var(--tss-green)) !important;
  color:var(--tss-cream) !important;border-color:var(--tss-green) !important;
  box-shadow:inset 0 -3px 0 rgba(215,161,60,.85);
}
html.temo-ss-settings .elos-modal-btn-danger{
  background:linear-gradient(120deg,#b3402f,var(--tss-danger)) !important;
  color:#fff !important;border-color:var(--tss-danger) !important;
}
html.temo-ss-settings #toast-container > div > div,html.temo-ss-settings #toast-container > div{
  background:var(--tss-green) !important;color:var(--tss-cream) !important;
  border:1px solid rgba(215,161,60,.55) !important;border-radius:15px !important;
  box-shadow:0 16px 36px rgba(7,26,23,.35) !important;font-family:var(--tss-body);font-weight:700;
}
html.temo-ss-settings .tss-btn-icon{display:inline-flex;flex:none}
html.temo-ss-settings .tss-btn-icon svg{width:18px;height:18px}
@media (max-width:900px){
  html.temo-ss-settings .settings-layout{flex-direction:column}
  html.temo-ss-settings .settings-sidebar{width:100%;position:static;max-height:none}
  html.temo-ss-settings .form-input,html.temo-ss-settings .form-select{max-width:100%}
}
@media (prefers-reduced-motion:reduce){
  html.temo-ss-settings *,html.temo-ss-settings *::before,html.temo-ss-settings *::after{
    animation-duration:.01ms !important;animation-iteration-count:1 !important;
    transition-duration:.01ms !important;scroll-behavior:auto !important;
  }
}
`;

  /* ── صفحة إعدادات السكانر ── */
  const SCANNER_CSS = FONT_FACES + TOKENS + `
html.temo-ss-scanner body{
  font-family:var(--tss-body);background:var(--tss-bg);color:var(--tss-text);padding:22px;
}
html.temo-ss-scanner h1,html.temo-ss-scanner button{font-family:var(--tss-head)}
html.temo-ss-scanner button:focus-visible,html.temo-ss-scanner input:focus-visible{
  outline:3px solid rgba(215,161,60,.65);outline-offset:2px;
}
html.temo-ss-scanner .container{
  max-width:860px;background:var(--tss-card);border:1px solid var(--tss-line);
  border-radius:22px;padding:26px;box-shadow:var(--tss-shadow);
}
html.temo-ss-scanner .container > h1{
  margin:-26px -26px 22px;padding:20px 24px;border-radius:22px 22px 0 0;
  background:linear-gradient(120deg,var(--tss-green-2),var(--tss-green));
  color:var(--tss-cream);border-bottom:2px solid var(--tss-gold);font-size:1.4rem;
}
html.temo-ss-scanner .section{
  background:var(--tss-card-2);border:1.5px solid var(--tss-line);
  border-radius:18px;padding:20px;margin-bottom:16px;
}
html.temo-ss-scanner .section-title{
  font-family:var(--tss-head);font-size:1.05rem;font-weight:800;
  color:var(--tss-green);margin-bottom:14px;
}
html.temo-ss-scanner[data-theme="dark"] .section-title{color:var(--tss-cream)}
html.temo-ss-scanner label{color:var(--tss-text);font-weight:700;margin-bottom:7px}
html.temo-ss-scanner select,html.temo-ss-scanner input[type="number"]{
  padding:10px 13px;background:var(--tss-field);color:var(--tss-text);
  border:1.5px solid var(--tss-line);border-radius:12px;font-family:var(--tss-body);font-weight:600;
}
html.temo-ss-scanner select:focus,html.temo-ss-scanner input[type="number"]:focus{
  outline:none;border-color:var(--tss-gold);box-shadow:0 0 0 3px rgba(215,161,60,.28);
}
html.temo-ss-scanner input[type="range"]{accent-color:var(--tss-gold);cursor:pointer}
html.temo-ss-scanner input[type="checkbox"]{width:18px;height:18px;accent-color:var(--tss-green-3);cursor:pointer}
html.temo-ss-scanner .range-value{
  color:#6d4c0d;background:var(--tss-gold-soft);border:1px solid var(--tss-gold);
  border-radius:999px;padding:1px 12px;font-family:var(--tss-head);font-weight:800;
}
html.temo-ss-scanner[data-theme="dark"] .range-value{background:rgba(215,161,60,.15);color:var(--tss-gold)}
html.temo-ss-scanner .preset-buttons{gap:10px}
html.temo-ss-scanner .preset-btn{
  padding:13px;background:var(--tss-card);color:var(--tss-text);
  border:1.5px solid var(--tss-line);border-radius:14px;cursor:pointer;
  font-weight:800;transition:border-color .14s,background .14s;
}
html.temo-ss-scanner .preset-btn:hover{border-color:var(--tss-gold);background:var(--tss-gold-soft)}
html.temo-ss-scanner[data-theme="dark"] .preset-btn:hover{background:rgba(215,161,60,.15)}
html.temo-ss-scanner .preset-btn.active{
  background:var(--tss-green);border-color:var(--tss-gold);color:var(--tss-cream);
  box-shadow:inset 0 -3px 0 rgba(215,161,60,.85);
}
html.temo-ss-scanner .btn{
  padding:13px 24px;border-radius:14px;cursor:pointer;font-size:1rem;font-weight:800;
  background:linear-gradient(120deg,var(--tss-green-2),var(--tss-green));
  color:var(--tss-cream);border:1.5px solid var(--tss-green);
  box-shadow:inset 0 -3px 0 rgba(215,161,60,.85);transition:filter .14s;
}
html.temo-ss-scanner .btn:hover{filter:brightness(1.14);background:linear-gradient(120deg,var(--tss-green-2),var(--tss-green))}
html.temo-ss-scanner .btn:disabled{opacity:.5;cursor:not-allowed}
html.temo-ss-scanner .info-box{
  background:var(--tss-warn-bg);border:1.5px solid var(--tss-warn-line);
  border-radius:13px;padding:11px 14px;color:var(--tss-text);
  font-size:.85rem;font-weight:600;line-height:1.7;
}
html.temo-ss-scanner .test-section{
  background:var(--tss-card-2);border:2px dashed var(--tss-gold);
  border-radius:18px;padding:20px;text-align:center;
}
html.temo-ss-scanner .test-section p{color:var(--tss-muted) !important;font-weight:600}
html.temo-ss-scanner .test-barcode{
  background:#fff;border:1.5px solid var(--tss-line);border-radius:14px;padding:20px;
}
@media (prefers-reduced-motion:reduce){
  html.temo-ss-scanner *,html.temo-ss-scanner *::before,html.temo-ss-scanner *::after{
    animation-duration:.01ms !important;animation-iteration-count:1 !important;
    transition-duration:.01ms !important;scroll-behavior:auto !important;
  }
}
`;

  /* ── صفحة متجر المحل ── */
  const STORE_CSS = FONT_FACES + TOKENS + `
html.temo-ss-store body{
  font-family:var(--tss-body);background:var(--tss-bg);color:var(--tss-text);
  margin:0;padding:18px 20px 28px;
}
html.temo-ss-store h1,html.temo-ss-store h3,html.temo-ss-store h4,
html.temo-ss-store button{font-family:var(--tss-head)}
html.temo-ss-store input,html.temo-ss-store select,html.temo-ss-store textarea{
  font-family:var(--tss-body);accent-color:var(--tss-green-3);
}
html.temo-ss-store button:focus-visible,html.temo-ss-store input:focus-visible,
html.temo-ss-store select:focus-visible,html.temo-ss-store textarea:focus-visible{
  outline:3px solid rgba(215,161,60,.65);outline-offset:2px;
}
html.temo-ss-store .top{
  background:linear-gradient(120deg,var(--tss-green-2),var(--tss-green));
  border:1px solid rgba(215,161,60,.45);border-radius:20px;
  padding:18px 20px;margin-bottom:14px;box-shadow:var(--tss-shadow);color:var(--tss-cream);
}
html.temo-ss-store .top h1{
  display:flex;align-items:center;gap:11px;margin:0;color:var(--tss-cream);
  font-size:1.45rem;font-weight:800;
}
html.temo-ss-store .tss-title-icon{
  width:46px;height:46px;flex:none;display:inline-flex;align-items:center;justify-content:center;
  border-radius:14px;background:rgba(215,161,60,.16);border:1px solid rgba(215,161,60,.6);color:var(--tss-gold);
}
html.temo-ss-store .tss-title-icon svg{width:25px;height:25px}
html.temo-ss-store .banner{
  background:var(--tss-warn-bg);border:1.5px solid var(--tss-warn-line);color:var(--tss-text);
  border-radius:14px;padding:11px 15px;font-weight:700;line-height:1.7;
}
html.temo-ss-store .top .banner{margin:12px 0 0}
html.temo-ss-store .tabs{
  display:flex;gap:8px;flex-wrap:wrap;margin-bottom:16px;padding:6px;
  background:var(--tss-card);border:1.5px solid var(--tss-line);border-radius:17px;
  box-shadow:0 3px 12px rgba(10,46,42,.05);
}
html.temo-ss-store .tab,html.temo-ss-store .chip{
  border:1.5px solid transparent;background:transparent;color:var(--tss-muted);
  padding:10px 19px;border-radius:13px;cursor:pointer;font-weight:800;font-size:.93rem;
  transition:background .14s,color .14s,border-color .14s;
}
html.temo-ss-store .tab:hover,html.temo-ss-store .chip:hover{
  background:rgba(215,161,60,.14);color:var(--tss-green);border-color:rgba(215,161,60,.45);
}
html.temo-ss-store[data-theme="dark"] .tab:hover,html.temo-ss-store[data-theme="dark"] .chip:hover{color:var(--tss-gold)}
html.temo-ss-store .tab.active,html.temo-ss-store .chip.active{
  background:var(--tss-green);color:var(--tss-cream);border-color:var(--tss-gold);
  box-shadow:inset 0 -3px 0 rgba(215,161,60,.85);
}
html.temo-ss-store .badge{
  background:#b3402f;color:#fff;border-radius:999px;padding:1px 9px;
  font-size:.75rem;font-weight:800;
}
html.temo-ss-store .cards{gap:13px;margin-bottom:16px}
html.temo-ss-store .card{
  background:var(--tss-card);border:1.5px solid var(--tss-line);border-radius:18px;
  padding:18px;box-shadow:0 3px 12px rgba(10,46,42,.05);
  border-top:4px solid var(--tss-gold);
}
html.temo-ss-store .card b{
  font-family:var(--tss-head);font-size:1.9rem;font-weight:800;color:var(--tss-green);
}
html.temo-ss-store[data-theme="dark"] .card b{color:var(--tss-gold)}
html.temo-ss-store .card span{color:var(--tss-muted);font-weight:700}
html.temo-ss-store .card h3{color:var(--tss-green);margin:0 0 12px;font-size:1.05rem}
html.temo-ss-store[data-theme="dark"] .card h3{color:var(--tss-cream)}
html.temo-ss-store .row{gap:10px;margin-bottom:14px}
html.temo-ss-store select,html.temo-ss-store input,html.temo-ss-store textarea{
  padding:10px 13px;border:1.5px solid var(--tss-line);border-radius:12px;
  background:var(--tss-field);color:var(--tss-text);font-weight:600;
}
html.temo-ss-store select:focus,html.temo-ss-store input:focus,html.temo-ss-store textarea:focus{
  outline:none;border-color:var(--tss-gold);box-shadow:0 0 0 3px rgba(215,161,60,.28);
}
html.temo-ss-store input[type="checkbox"]{width:18px;height:18px;cursor:pointer}
html.temo-ss-store input[type="color"]{width:64px;height:42px;padding:4px;cursor:pointer}
html.temo-ss-store input:disabled,html.temo-ss-store select:disabled{opacity:.55;cursor:not-allowed}
html.temo-ss-store button{
  padding:10px 17px;border:1.5px solid var(--tss-line);border-radius:12px;
  background:var(--tss-card);color:var(--tss-text);cursor:pointer;font-weight:800;
  transition:border-color .14s,background .14s,filter .14s;
}
html.temo-ss-store button:hover{border-color:var(--tss-gold)}
html.temo-ss-store button.primary{
  background:linear-gradient(120deg,var(--tss-green-2),var(--tss-green));
  border-color:var(--tss-green);color:var(--tss-cream);
  box-shadow:inset 0 -3px 0 rgba(215,161,60,.85);
}
html.temo-ss-store button.primary:hover{filter:brightness(1.14)}
html.temo-ss-store button:disabled{opacity:.5;cursor:not-allowed;filter:none}
html.temo-ss-store .item,html.temo-ss-store .req{
  background:var(--tss-card);border:1.5px solid var(--tss-line);border-radius:17px;
  padding:15px 17px;margin-bottom:11px;box-shadow:0 3px 10px rgba(10,46,42,.05);
}
html.temo-ss-store .item:hover,html.temo-ss-store .req:hover{border-color:var(--tss-gold)}
html.temo-ss-store .muted{color:var(--tss-muted);font-weight:600}
html.temo-ss-store .price,html.temo-ss-store .store-price{
  color:var(--tss-green);font-family:var(--tss-head);font-weight:800;
}
html.temo-ss-store[data-theme="dark"] .price,html.temo-ss-store[data-theme="dark"] .store-price{color:var(--tss-gold)}
html.temo-ss-store form{gap:13px;max-width:720px}
html.temo-ss-store #settingsForm{
  background:var(--tss-card);border:1.5px solid var(--tss-line);border-radius:19px;
  padding:20px;box-shadow:0 3px 12px rgba(10,46,42,.05);
}
html.temo-ss-store label{font-weight:800;font-family:var(--tss-head);color:var(--tss-text);gap:7px}
html.temo-ss-store fieldset{
  border:1.5px solid var(--tss-line);border-radius:16px;background:var(--tss-card-2);
  padding:16px;gap:13px;
}
html.temo-ss-store legend{
  font-family:var(--tss-head);font-weight:800;color:var(--tss-green);
  background:var(--tss-gold-soft);border:1px solid var(--tss-gold);
  border-radius:999px;padding:3px 14px;
}
html.temo-ss-store[data-theme="dark"] legend{background:rgba(215,161,60,.15);color:var(--tss-gold)}
html.temo-ss-store .hint{color:var(--tss-muted);font-weight:600;line-height:1.7}
html.temo-ss-store .pager{align-items:center}
html.temo-ss-store .pager span{font-weight:800;color:var(--tss-muted)}
html.temo-ss-store .modal{background:rgba(7,26,23,.55);backdrop-filter:blur(2px);z-index:50}
html.temo-ss-store .modal-box{
  background:var(--tss-card);color:var(--tss-text);border:1px solid var(--tss-line);
  border-radius:21px;padding:24px;box-shadow:0 28px 70px rgba(7,26,23,.4);
}
html.temo-ss-store .modal-box h3{color:var(--tss-green)}
html.temo-ss-store[data-theme="dark"] .modal-box h3{color:var(--tss-cream)}
html.temo-ss-store .x{
  width:34px;height:34px;border-radius:11px;border:1.5px solid var(--tss-line);
  background:var(--tss-card-2);color:var(--tss-text);font-size:19px;padding:0;
}
html.temo-ss-store .x:hover{background:var(--tss-danger-bg);border-color:var(--tss-danger-line);color:var(--tss-danger)}
html.temo-ss-store .toast{
  background:var(--tss-green);color:var(--tss-cream);
  border:1px solid rgba(215,161,60,.55);border-radius:15px;
  box-shadow:0 16px 36px rgba(7,26,23,.35);font-weight:700;z-index:60;
}
html.temo-ss-store .thumbs img,html.temo-ss-store .photos img{
  border-radius:12px;border:1.5px solid var(--tss-line);
}
html.temo-ss-store .sf-grid{gap:13px}
html.temo-ss-store .sf-card{
  background:var(--tss-card);border:1.5px solid var(--tss-line);border-radius:17px;
  padding:16px;gap:7px;box-shadow:0 3px 10px rgba(10,46,42,.05);
}
html.temo-ss-store .sf-card:hover{border-color:var(--tss-gold)}
html.temo-ss-store .sf-card h4{color:var(--tss-text);font-size:1rem}
html.temo-ss-store .sf-out{opacity:.55}
html.temo-ss-store .sf-cols{gap:15px}
html.temo-ss-store .sf-line{border-bottom:1.5px dashed var(--tss-line);padding:8px 0;font-weight:600}
html.temo-ss-store .sf-qty button{padding:3px 11px;border-radius:9px}
html.temo-ss-store #sfCartTotal{font-size:1.15rem;margin:10px 0}
html.temo-ss-store .accept,html.temo-ss-store .sf-accept{
  background:linear-gradient(120deg,#1d7a55,var(--tss-ok));color:#fff;border-color:var(--tss-ok);
}
html.temo-ss-store[data-theme="dark"] .accept,html.temo-ss-store[data-theme="dark"] .sf-accept{color:#071512}
html.temo-ss-store .reject,html.temo-ss-store .sf-reject{
  background:var(--tss-danger-bg);color:var(--tss-danger);border-color:var(--tss-danger-line);
}
html.temo-ss-store .wa{
  background:var(--tss-ok-bg);color:var(--tss-ok);border-color:var(--tss-ok-line);
}
@media (max-width:720px){
  html.temo-ss-store body{padding:12px}
  html.temo-ss-store .tabs{overflow-x:auto;flex-wrap:nowrap}
  html.temo-ss-store .sf-cols{grid-template-columns:1fr}
}
@media (prefers-reduced-motion:reduce){
  html.temo-ss-store *,html.temo-ss-store *::before,html.temo-ss-store *::after{
    animation-duration:.01ms !important;animation-iteration-count:1 !important;
    transition-duration:.01ms !important;scroll-behavior:auto !important;
  }
}
`;

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
      SETTINGS_IDS, SCANNER_IDS, STORE_IDS, SHELL_IDS,
      SETTINGS_TABS, SETTINGS_PANELS, STORE_TABS, MODAL_IDS,
      SETTINGS_CSS, SCANNER_CSS, STORE_CSS, SHELL_CSS,
    };
    return;
  }

  const ICONS = {
    building: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect x="5" y="3.5" width="14" height="17" rx="2"/><path d="M9 7.5h2M13 7.5h2M9 11h2M13 11h2M9 14.5h2M13 14.5h2M10.5 20.5v-3h3v3"/></svg>',
    print: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M7 8V3.5h10V8"/><rect x="3.5" y="8" width="17" height="8" rx="2"/><path d="M7 13h10v7.5H7Z"/></svg>',
    receipt: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M6 3.5h12V20l-2-1.4L14 20l-2-1.4L10 20l-2-1.4L6 20Z"/><path d="M9 8h6M9 11.5h6"/></svg>',
    wallet: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="6" width="18" height="13" rx="3"/><path d="M3 10h18M16.5 15h.01"/></svg>',
    sliders: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M4 7h9M17 7h3M4 12h3M11 12h9M4 17h11M19 17h1"/><circle cx="15" cy="7" r="2.2"/><circle cx="9" cy="12" r="2.2"/><circle cx="17" cy="17" r="2.2"/></svg>',
    chat: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M20 12a8 8 0 0 1-11.6 7.1L4 20l1-4.2A8 8 0 1 1 20 12Z"/><path d="M8.5 10.5h7M8.5 13.5h4.5"/></svg>',
    globe: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c2.5 2.6 3.8 5.7 3.8 9S14.5 18.4 12 21c-2.5-2.6-3.8-5.7-3.8-9S9.5 5.6 12 3Z"/></svg>',
    database: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><ellipse cx="12" cy="5.5" rx="8" ry="3"/><path d="M4 5.5v13c0 1.7 3.6 3 8 3s8-1.3 8-3v-13"/><path d="M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3"/></svg>',
    key: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><circle cx="8" cy="15.5" r="4.5"/><path d="m11.2 12.3 8.3-8.3M16.5 7l3 3M13.8 9.7l2.2 2.2"/></svg>',
    store: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M4.5 9.5 6 4h12l1.5 5.5a3.2 3.2 0 0 1-6.3 1 3.2 3.2 0 0 1-6.4 0 3.2 3.2 0 0 1-2.3-1Z"/><path d="M5.5 13v7h13v-7M9.5 20v-4.5h5V20"/></svg>',
  };

  function iconSpan(name, cls) {
    const span = document.createElement('span');
    span.className = cls || 'tss-btn-icon';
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

  /* الإعدادات: تنسيق + أيقونات SVG جديدة مكان إيموجي العرض الثابت وحده.
     النصوص والمعالجات والقيم باقية؛ لا عقدة تُحذف أو تُستبدل. */
  function applySettings() {
    if (document.documentElement.classList.contains('temo-ss-settings')) return;
    injectStyle(SETTINGS_CSS, 'tss-settings-style');
    document.documentElement.classList.add('temo-ss-settings');
    const tabIcons = {
      general: 'building', printing: 'print', invoices: 'receipt',
      wallets: 'wallet', operations: 'sliders', whatsapp: 'chat',
      connection: 'globe', data: 'database', license: 'key',
    };
    document.querySelectorAll('#settingsNav .nav-item[data-tab]').forEach((item) => {
      const icon = item.querySelector('.nav-item-icon');
      const name = tabIcons[item.getAttribute('data-tab')];
      if (icon && name && !icon.querySelector('svg')) {
        icon.textContent = '';
        icon.appendChild(iconSpan(name));
      }
    });
    document.querySelectorAll('.section-icon').forEach((node) => {
      if (node.querySelector('svg') || !node.textContent.trim()) return;
      node.textContent = '';
      node.appendChild(iconSpan('sliders'));
    });
  }

  function applyScanner() {
    if (document.documentElement.classList.contains('temo-ss-scanner')) return;
    injectStyle(SCANNER_CSS, 'tss-scanner-style');
    document.documentElement.classList.add('temo-ss-scanner');
  }

  /* المتجر: تنسيق + أيقونة عنوان SVG مكان إيموجي العنوان وحده. */
  function applyStore() {
    if (document.documentElement.classList.contains('temo-ss-store')) return;
    injectStyle(STORE_CSS, 'tss-store-style');
    document.documentElement.classList.add('temo-ss-store');
    const h1 = document.querySelector('.top h1');
    if (h1 && !h1.querySelector('svg')) {
      const label = h1.textContent.replace(/^[^\p{L}\p{N}]+/u, '').trim();
      h1.textContent = '';
      h1.appendChild(iconSpan('store', 'tss-title-icon'));
      h1.appendChild(document.createTextNode(label));
    }
  }

  /* الشِل: الشكل الجديد يعمل فقط ومسار الإعدادات أو المتجر نشط، ويزول
     فور مغادرتهما. المراقبة على كلاسات التنقل وإطار المتجر وحدهما —
     لا حدث نقر ولا منطق جديد. */
  function applyShell() {
    if (document.documentElement.classList.contains('temo-ss-shell-ready')) return;
    document.documentElement.classList.add('temo-ss-shell-ready');
    injectStyle(SHELL_CSS, 'tss-shell-style');
    const sync = () => {
      const active = document.querySelector('#app-dock .nav-item.active');
      const route = active && active.getAttribute('data-route');
      const owned = active && active.getAttribute('data-owned-route');
      const frame = document.getElementById('owned-store-frame');
      const frameOn = !!(frame && frame.style.display !== 'none'
        && (owned === 'store' || owned === 'store-requests'));
      const onSettings = route === 'settings';
      const onStore = frameOn;
      document.documentElement.classList.toggle('temo-ss-shell', onSettings || onStore);
      document.documentElement.classList.toggle('temo-ss-store-on', onStore);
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
        new MutationObserver(sync).observe(container, { childList: true });
      }
    }
  }

  function apply() {
    if (document.getElementById('settingsNav')) applySettings();
    else if (document.getElementById('presetButtons')) applyScanner();
    else if (document.getElementById('summaryCards')) applyStore();
    else if (document.getElementById('app-dock')) applyShell();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', apply);
  } else {
    apply();
  }
})();
