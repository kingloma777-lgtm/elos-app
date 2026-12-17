'use strict';
/* إعادة تصميم الشاشات المتبقية + الشِل المشترك — طبقة عرض مملوكة تُحقن
   وقت التقديم فقط؛ ملفات البائع على القرص لا تُلمس.
   النطاق: first-setup / license / network-setup / help / archive /
   already-running (صفحات مستقلة) + مسارات الشِل blacklist / reminders /
   partners / debts / marketing / shortages + الشِل المشترك (شريط أيمن،
   هيدر، فوتر، خروج، loader، toast، مودالات عامة، بحث شامل، skeleton،
   اختصارات، تنقّل سريع). لا dashboard/inventory/clients/suppliers/
   repairs/safe/reports/employees/branches/settings/store — تلك batches
   أخرى؛ قواعد محتوى الصفحة مقيدة بمساراتنا وحدها عبر data-temo-route.
   لا شبكة ولا جسور ولا تخزين ولا حذف/استبدال عقد ولا إعادة تسمية ولا
   معالج جديد (عدا DOMContentLoaded ومراقبة كلاسات تنقّل الشِل).
   الأصوات القائمة (shared.js/pos.js الصوت + كتم) لا تُمس ولا يُضاف صوت. */
(function () {
  /* جرد المعرّفات — عقد التكافؤ الذي يحرسه الاختبار (نفس الترتيب). */
  const INVENTORY = {
  "FIRST_SETUP_IDS": [
    "particles",
    "progressFill",
    "companyName",
    "companyPhone",
    "companyAddress",
    "logoPreview",
    "logoInput",
    "companyLogo",
    "logoRemoveBtn",
    "dateFormat",
    "adminUsername",
    "adminFullName",
    "adminPassword",
    "adminPasswordConfirm",
    "adminEmail",
    "adminPhone",
    "shopEmail",
    "shopEmailPassword",
    "shopEmailNote",
    "summaryCompanyName",
    "summaryPhone",
    "summaryAddress",
    "summaryLogo",
    "summaryCurrency",
    "summaryDateFormat",
    "summaryBusinessType",
    "summaryBranchMode",
    "summaryWholesale",
    "summaryPaper",
    "summaryAdmin",
    "summaryShopEmail",
    "setupMailWarn",
    "setupMailWarnText",
    "setupMailContinue",
    "wizardFooter",
    "stepCounter",
    "prevBtn",
    "nextBtn"
  ],
  "LICENSE_IDS": [
    "pageTitle",
    "modeSelection",
    "serverModeCard",
    "trialBadge",
    "serverPathSub",
    "clientModeCard",
    "restoreModeCard",
    "trialNote",
    "clientModeSection",
    "discoverBtn",
    "manualBtn",
    "serversList",
    "serversContainer",
    "manualInput",
    "serverIP",
    "serverPort",
    "clientPairingPin",
    "connectionResult",
    "connectionSuccess",
    "connectedServerName",
    "connectedCompanyName",
    "serverLicenseInfo",
    "serverLicenseType",
    "serverLicenseExpiry",
    "serverLicenseUsers",
    "serverModeSection",
    "trialInline",
    "trialPhone",
    "trialPhoneHint",
    "trialPhoneError",
    "trialBtn",
    "trialUsedNote",
    "step1",
    "connector1",
    "step2",
    "licenseKey",
    "licenseError",
    "licenseErrorText",
    "licenseSuccess",
    "viewDetailsBtn",
    "machineId",
    "restoreModeSection",
    "restoreSection",
    "restoreForm",
    "restoreEmail",
    "restorePass",
    "restoreBtn",
    "restoreMsg",
    "forgotBox",
    "forgotEmail",
    "forgotSendBtn",
    "forgotStep2",
    "forgotCode",
    "forgotPass",
    "forgotPass2",
    "forgotConfirmBtn",
    "forgotMsg",
    "restorePick",
    "restoreShopName",
    "restoreTransfers",
    "restoreList",
    "restorePickMsg",
    "restoreDone",
    "restoreDoneSize",
    "reassuranceText",
    "serverActionBar",
    "activateBtn",
    "clientActionBar",
    "connectBtn",
    "detailsModal",
    "detailsModalHeader",
    "detailsModalTitle",
    "detailsModalSubtitle",
    "detailsModalContent",
    "detailsStatus",
    "detailsLicenseTypeRow",
    "detailsLicenseType",
    "detailsExpiryRow",
    "detailsExpiry",
    "detailsDaysRow",
    "detailsDaysRemaining",
    "detailsMachineId",
    "copyBtn",
    "copyText",
    "detailsDateTime",
    "detailsVersionRow",
    "detailsVersion",
    "detailsModalCloseBtn",
    "toast",
    "toastIcon",
    "toastText"
  ],
  "NETWORK_IDS": [
    "serverConfig",
    "serverPort",
    "ipList",
    "clientConfig",
    "serverIP",
    "clientPort",
    "pairingPin",
    "discoverBtn",
    "discoveredServers",
    "serversList",
    "testResult",
    "standaloneConfig",
    "statusMessage",
    "saveBtn",
    "nsVersion"
  ],
  "HELP_IDS": [
    "helpSearch",
    "getting-started",
    "pos",
    "inventory",
    "clients",
    "repairs",
    "wallets",
    "warehouses",
    "salaries",
    "incentives",
    "partners",
    "transfers",
    "installments",
    "loyalty",
    "stocktake",
    "whatsapp",
    "policies",
    "shortcuts",
    "faq"
  ],
  "ARCHIVE_IDS": [
    "archiveStats",
    "statCount",
    "statCost",
    "statSales",
    "searchInput",
    "archiveContent",
    "emptyState",
    "archiveDetailBackdrop",
    "archiveDetailContent",
    "contextMenu"
  ],
  "ALREADY_IDS": [
    "btnOk"
  ],
  "BLACKLIST_IDS": [
    "totalCount",
    "activeCount",
    "searchInput",
    "blacklistTable",
    "blacklistCap",
    "emptyState",
    "addModal",
    "blacklistForm",
    "editId",
    "imei",
    "deviceName",
    "ownerName",
    "ownerPhone",
    "reason",
    "reportedDate",
    "notes"
  ],
  "REMINDERS_IDS": [
    "statTotal",
    "statPending",
    "statToday",
    "statUrgent",
    "statCompleted",
    "tabAll",
    "tabPending",
    "tabToday",
    "tabUrgent",
    "tabOverdue",
    "tabCompleted",
    "remindersPanel",
    "panelTitle",
    "searchReminder",
    "filterCategory",
    "filterPriority",
    "remindersCap",
    "remindersList",
    "calendarPanel",
    "calendarTitle",
    "calendarGrid",
    "selectedDateReminders",
    "reminderModal",
    "reminderModalTitle",
    "reminderForm",
    "reminderId",
    "reminderTitle",
    "reminderDescription",
    "reminderDate",
    "reminderTime",
    "reminderCategory",
    "reminderPriority",
    "reminderNotes"
  ],
  "PARTNERS_IDS": [
    "partnersKpi",
    "totalPartners",
    "totalInvestments",
    "totalWithdrawals",
    "netBalance",
    "dueDrawsBar",
    "partnersBody",
    "partnerModal",
    "modalTitle",
    "partnerForm",
    "partnerId",
    "name",
    "phone",
    "email",
    "partnershipType",
    "profitSharesRow",
    "allShareGroup",
    "profitShareAll",
    "devicesShareGroup",
    "profitShareDevices",
    "accessoriesShareGroup",
    "profitShareAccessories",
    "repairPartsShareGroup",
    "profitShareRepairParts",
    "repairsShareGroup",
    "profitShareRepairs",
    "transfersShareGroup",
    "profitShareTransfers",
    "otherShareGroup",
    "profitShareOther",
    "investmentAmount",
    "agreementStartDate",
    "agreementEndDate",
    "monthlyDrawEnabled",
    "monthlyDrawFields",
    "monthlyDrawAmount",
    "monthlyDrawDay",
    "agreementTerms",
    "notes",
    "transactionsModal",
    "transPartnerName",
    "transactionsBody",
    "addTransactionModal",
    "transactionForm",
    "transPartnerId",
    "transType",
    "transAmount",
    "transDescription",
    "drawPayModal",
    "drawPayTitle",
    "drawPayPartnerId",
    "drawPayMonth",
    "drawPayAmount",
    "drawPayWallet",
    "drawPayNotes",
    "drawPayGo",
    "profitModal",
    "profitMonth",
    "profitSummarySection",
    "devicesProfitValue",
    "devicesSalesCount",
    "accessoriesProfitValue",
    "accessoriesSalesCount",
    "repairPartsProfitValue",
    "repairPartsSalesCount",
    "repairsProfitValue",
    "repairsCount",
    "otherProfitValue",
    "otherRevenueCount",
    "grossProfitValue",
    "totalExpensesValue",
    "totalSalariesValue",
    "netProfitValue",
    "distributionList",
    "statementModal",
    "stPartnerName",
    "stFrom",
    "stTo",
    "stSummary",
    "stPendingNote",
    "stTable",
    "stBody",
    "distributionsModal",
    "distributionsBody",
    "notification"
  ],
  "DEBTS_IDS": [
    "dbtBanner",
    "dbtSumCount",
    "dbtSumDebt",
    "dbtSumNoPhone",
    "dbtSumCool",
    "dbtSumPending",
    "dbtCamp",
    "dbtSearch",
    "dbtSort",
    "dbtSelCount",
    "dbtAllBtn",
    "dbtBulkBtn",
    "dbtSendNote",
    "dbtHeadCheck",
    "dbtBody",
    "dbtEmpty",
    "dbtPager",
    "dbtPrev",
    "dbtPageInfo",
    "dbtNext",
    "dbtModal",
    "dbtModalBox",
    "dbtAttach",
    "dbtForce",
    "dbtGo"
  ],
  "MARKETING_IDS": [
    "mkWaBanner",
    "mkTabAudienceBtn",
    "mkTabCampaignsBtn",
    "mkTabAudience",
    "mkSearch",
    "mkSourceFilter",
    "mkSelectAllBtn",
    "mkSelCount",
    "mkCreateBtn",
    "mkHeadCheck",
    "mkAudienceBody",
    "mkMoreRow",
    "mkAudienceEmpty",
    "mkTabCampaigns",
    "mkCampaignsList",
    "mkCampaignsEmpty",
    "mkCreateModal",
    "mkModalCount",
    "mkCampName",
    "mkCampMsg",
    "mkPreview",
    "mkCampLimit",
    "mkPacingHint",
    "mkCampSubmit"
  ],
  "SHORTAGES_IDS": [
    "shTabNeedBtn",
    "shTabOrdersBtn",
    "shNeed",
    "shCards",
    "shSearch",
    "shKind",
    "shSelCount",
    "shHeadCheck",
    "shCostTh",
    "shBody",
    "shEmpty",
    "shPricesRow",
    "shShowPrices",
    "shMakeBtn",
    "shMakeHint",
    "shOrders",
    "shStatus",
    "shOrdersBody",
    "shOrdersEmpty",
    "shOrdersPager",
    "shOPrev",
    "shOInfo",
    "shONext",
    "shModal",
    "shModalBox",
    "shCatQ",
    "shCatRes",
    "shFreeName",
    "shFreeQty",
    "shFrame",
    "shPrintBtn",
    "shPrevClose",
    "shEdSup",
    "shEdNotes"
  ],
  "SHELL_IDS": [
    "titlebarCompanyName",
    "titlebarPageTitle",
    "titlebarMinimize",
    "titlebarMaximize",
    "titlebarClose",
    "logoutModal",
    "logoutUserAvatar",
    "logoutUserName",
    "sidebarLogo",
    "companyLogoImg",
    "companyLogoFallback",
    "companyNameDisplay",
    "greetingMessage",
    "pageIcon",
    "pageTitle",
    "branchScopeWrap",
    "branchScopeSelect",
    "branchSyncNowBtn",
    "posActions",
    "btnPosFullscreen",
    "fullscreenIcon",
    "fullscreenText",
    "btnPosPurchase",
    "btnPosTradeIn",
    "btnPosReturn",
    "btnPosReceive",
    "btnPosBarcode",
    "currentDate",
    "currentTime",
    "themeToggleBtn",
    "themeIcon",
    "themeText",
    "page-container",
    "app-dock",
    "inventoryDropdown",
    "salesDropdown",
    "purchasesDropdown",
    "accountsDropdown",
    "adminDropdown",
    "toolsDropdown",
    "userAvatar",
    "userName",
    "userRole",
    "connectionStatus",
    "connectionText",
    "dbStatus",
    "appVersion",
    "footerDate",
    "footerUser",
    "pageLoader",
    "progressBar"
  ]
};
  const ROUTES = ['blacklist', 'reminders', 'partners', 'debts', 'marketing', 'shortages'];

  const FONT_FACES = [400, 500, 700, 800, 900].map((w) =>
    '@font-face{font-family:\'Tajawal\';font-style:normal;font-weight:' + w
    + ';font-display:swap;src:url(\'app://elos/assets/fonts/tajawal-arabic-'
    + w + '.woff2\') format(\'woff2\');}'
    + '@font-face{font-family:\'Tajawal\';font-style:normal;font-weight:' + w
    + ';font-display:swap;src:url(\'app://elos/assets/fonts/tajawal-latin-'
    + w + '.woff2\') format(\'woff2\');unicode-range:U+0000-00FF,U+2000-206F;}'
  ).join('\n');

  const TOKENS = `
html.temo-remaining{
  --tr-green:#0a2e2a; --tr-green-2:#0e3d37; --tr-green-3:#14524a;
  --tr-cream:#f6f2ea; --tr-gold:#d7a13c; --tr-gold-soft:#f3e3bd;
  --tr-bg:#f6f2ea; --tr-card:#ffffff; --tr-card-2:#fbf8f1;
  --tr-text:#17302b; --tr-muted:#687a72; --tr-line:#e4ddd0;
  --tr-field:#fdfbf7; --tr-danger:#9b2c24; --tr-danger-bg:#fdf0ee;
  --tr-danger-line:#eec4bd; --tr-ok:#1d6b4f; --tr-ok-bg:#e9f4ee;
  --tr-warn:#8a5a08; --tr-warn-bg:#fdf3dd;
  --tr-head:'Noto Kufi Arabic','Tajawal',sans-serif;
  --tr-body:'Tajawal',sans-serif;
  --tr-shadow:0 10px 30px rgba(10,46,42,.10);
  --tr-shadow-sm:0 3px 12px rgba(10,46,42,.08);
}
html.temo-remaining[data-theme="dark"]{
  --tr-bg:#0a1215; --tr-card:#12211f; --tr-card-2:#162824;
  --tr-text:#f0ead9; --tr-muted:#a7b5ab; --tr-line:#27403a;
  --tr-field:#0f1d1a; --tr-gold-soft:rgba(215,161,60,.18);
  --tr-danger:#f0a49b; --tr-danger-bg:rgba(155,44,36,.22); --tr-danger-line:#6e3530;
  --tr-ok:#7fd0a8; --tr-ok-bg:rgba(29,107,79,.25);
  --tr-warn:#eec27a; --tr-warn-bg:rgba(215,161,60,.16);
  --tr-shadow:0 10px 30px rgba(0,0,0,.45); --tr-shadow-sm:0 3px 12px rgba(0,0,0,.35);
}
@keyframes temo-rise{from{opacity:0;transform:translateY(8px)}to{opacity:1;transform:none}}
@keyframes temo-fade{from{opacity:0}to{opacity:1}}
@keyframes temo-toast-in{from{opacity:0;transform:translateY(10px) scale(.98)}to{opacity:1;transform:none}}
@keyframes temo-shimmer{from{background-position:200% 0}to{background-position:-200% 0}}
@keyframes temo-spin{to{transform:rotate(360deg)}}
html.temo-remaining body{font-family:var(--tr-body);color:var(--tr-text)}
html.temo-remaining button:focus-visible,html.temo-remaining a:focus-visible,
html.temo-remaining input:focus-visible,html.temo-remaining select:focus-visible,
html.temo-remaining textarea:focus-visible{
  outline:3px solid rgba(215,161,60,.65);outline-offset:2px}
@media (prefers-reduced-motion:reduce){
  html.temo-remaining *,html.temo-remaining *::before,html.temo-remaining *::after{
    animation-duration:.01ms !important;animation-iteration-count:1 !important;
    transition-duration:.01ms !important;scroll-behavior:auto !important}
}
`;

  /* ── الشِل المشترك: شريط أيمن + هيدر + فوتر + خروج + loader ── */
  const SHELL_CSS = `
html.temo-remaining body{background:var(--tr-bg)}
html.temo-remaining body::before{display:none}
html.temo-remaining .custom-titlebar{
  background:var(--tr-green);color:var(--tr-cream);
  border-bottom:2px solid var(--tr-gold);font-family:var(--tr-head)}
html.temo-remaining .titlebar-company,html.temo-remaining .titlebar-page-title{color:var(--tr-cream)}
html.temo-remaining .titlebar-btn{color:var(--tr-cream);border-radius:8px}
html.temo-remaining .titlebar-btn:hover{background:rgba(246,242,234,.14)}
html.temo-remaining .titlebar-btn.close:hover{background:#b3402f;color:#fff}
html.temo-remaining .main-content{margin-right:218px;background:var(--tr-bg)}
html.temo-remaining body.fullscreen-mode .main-content{margin-right:0}
html.temo-remaining body.fullscreen-mode .bottom-dock{display:none !important}
html.temo-remaining .bottom-dock{
  position:fixed;top:44px;right:0;bottom:0;width:218px;z-index:400;
  display:flex;flex-direction:column;align-items:stretch;justify-content:flex-start;
  gap:0;padding:14px 12px 12px;overflow-y:auto;overflow-x:hidden;
  background:linear-gradient(180deg,var(--tr-green) 0%,#082420 100%);
  border-top:0;border-left:1px solid rgba(215,161,60,.35);
  box-shadow:-8px 0 26px rgba(10,46,42,.22);color:var(--tr-cream);
  scrollbar-width:thin;scrollbar-color:rgba(215,161,60,.55) transparent}
html.temo-remaining .bottom-dock::before{
  order:-2;content:"ت  تيمو";display:flex;align-items:center;justify-content:center;
  margin:2px 4px 4px;padding:12px 8px;border-radius:16px;
  border:1px solid rgba(215,161,60,.55);background:rgba(246,242,234,.06);
  color:var(--tr-cream);font-family:var(--tr-head);font-size:1.25rem;font-weight:800}
html.temo-remaining .bottom-dock::after{
  order:-1;content:"نظام المحل";display:block;text-align:center;margin:0 0 12px;
  color:var(--tr-gold);font-family:var(--tr-head);font-size:.78rem;font-weight:700;letter-spacing:.14em}
html.temo-remaining .dock-nav{
  flex:1 1 auto;display:flex;flex-direction:column;align-items:stretch;
  justify-content:flex-start;gap:3px;min-width:0;overflow:visible}
html.temo-remaining .dock-sep{width:auto;height:1px;margin:8px 6px;background:rgba(246,242,234,.16)}
html.temo-remaining .bottom-dock .nav-item,
html.temo-remaining .bottom-dock .nav-dropdown-toggle{
  flex-direction:row;align-items:center;justify-content:flex-start;gap:11px;
  width:100%;min-width:0;padding:10px 12px;border-radius:13px;
  color:rgba(246,242,234,.82) !important;border:1px solid transparent;
  background:transparent !important;font-family:var(--tr-head);
  font-size:.92rem;font-weight:700;text-align:right;
  transition:background .14s,color .14s,border-color .14s}
html.temo-remaining .bottom-dock .nav-item:hover,
html.temo-remaining .bottom-dock .nav-dropdown-toggle:hover{
  background:rgba(246,242,234,.09) !important;color:var(--tr-cream) !important;
  border-color:rgba(215,161,60,.35) !important}
html.temo-remaining .bottom-dock .nav-item.active{
  background:var(--tr-cream) !important;color:var(--tr-green) !important;
  border-color:var(--tr-gold) !important;
  box-shadow:inset -4px 0 0 var(--tr-gold),0 8px 18px rgba(0,0,0,.22)}
html.temo-remaining .bottom-dock .nav-dropdown.open > .nav-dropdown-toggle,
html.temo-remaining .bottom-dock .nav-dropdown:has(.nav-item.active) > .nav-dropdown-toggle{
  background:rgba(215,161,60,.16);color:var(--tr-gold);border-color:rgba(215,161,60,.45)}
html.temo-remaining .bottom-dock .nav-icon{width:22px;height:22px;flex:none;font-size:20px}
html.temo-remaining .bottom-dock .nav-icon svg{width:22px;height:22px}
html.temo-remaining .bottom-dock .nav-text{flex:1;font-size:.92rem;line-height:1.35;white-space:normal}
html.temo-remaining .bottom-dock .nav-caret{
  position:static;width:14px;height:14px;flex:none;opacity:.65;
  transform:rotate(90deg);transition:transform .16s,opacity .16s}
html.temo-remaining .bottom-dock .nav-dropdown.open .nav-caret{opacity:1;color:var(--tr-gold);transform:rotate(-90deg)}
html.temo-remaining .bottom-dock .nav-dropdown{position:relative;margin:0}
html.temo-remaining .bottom-dock .nav-dropdown-menu{
  position:static;transform:none;min-width:0;width:100%;margin:3px 0 6px;
  padding:6px;background:rgba(246,242,234,.06);
  border:1px solid rgba(215,161,60,.28);border-radius:14px;box-shadow:none;
  flex-direction:column;gap:2px}
html.temo-remaining .bottom-dock .nav-dropdown-menu::after{display:none}
html.temo-remaining .bottom-dock .nav-dropdown-menu .nav-item{padding:8px 10px;font-size:.86rem;border-radius:10px}
html.temo-remaining .bottom-dock .nav-dropdown-menu .nav-icon{width:18px;height:18px}
html.temo-remaining .bottom-dock .nav-dropdown-menu .nav-icon svg{width:18px;height:18px}
html.temo-remaining .bottom-dock .nav-dropdown-menu .nav-text{font-size:.86rem}
html.temo-remaining .bottom-dock .nav-subflyout-menu{
  position:static;display:flex;min-width:0;margin:2px 0 4px;padding:4px 14px 4px 4px;
  background:transparent;border:0;box-shadow:none;flex-direction:column;gap:2px}
html.temo-remaining .bottom-dock .nav-sub-caret{display:none}
html.temo-remaining .dock-user{
  position:static;transform:none;flex:none;display:flex;flex-direction:column;
  align-items:stretch;gap:8px;margin-top:14px;padding-top:12px;
  border-top:1px solid rgba(246,242,234,.16)}
html.temo-remaining .dock-user-card{
  padding:9px 11px;background:rgba(246,242,234,.07);
  border:1px solid rgba(215,161,60,.35);border-radius:14px}
html.temo-remaining .dock-user .user-avatar{
  width:38px;height:38px;border-radius:12px;background:var(--tr-gold);color:var(--tr-green);
  font-family:var(--tr-head);font-weight:800}
html.temo-remaining .dock-user .user-info{display:flex}
html.temo-remaining .dock-user .user-name{color:var(--tr-cream);font-family:var(--tr-head)}
html.temo-remaining .dock-user .user-role{color:var(--tr-gold)}
html.temo-remaining .dock-logout{
  height:42px;border-radius:13px;background:rgba(179,64,47,.16) !important;
  border:1px solid rgba(240,179,171,.4);color:#f3c1ba !important;
  font-family:var(--tr-head);font-weight:800}
html.temo-remaining .dock-logout:hover{background:rgba(179,64,47,.3);color:#fff !important;transform:none}
html.temo-remaining .dock-logout-text{display:inline}
html.temo-remaining .top-header{
  background:var(--tr-card) !important;border-bottom:1px solid var(--tr-line) !important;
  box-shadow:0 4px 16px rgba(10,46,42,.06);padding:6px 14px;gap:10px;
  height:auto;min-height:var(--header-height,64px);flex-wrap:wrap}
html.temo-remaining .header-brand-group{flex:none;gap:9px}
html.temo-remaining .header-brand-text{max-width:150px}
html.temo-remaining .header-brand-text span{display:none}
html.temo-remaining .header-brand-group .page-title{white-space:nowrap}
html.temo-remaining .header-actions{flex-wrap:wrap;justify-content:flex-end;row-gap:6px;gap:8px}
html.temo-remaining .pos-actions{flex-wrap:wrap;gap:7px}
html.temo-remaining .pos-btn,html.temo-remaining .header-btn{
  padding:6px 8px;font-size:.82rem;white-space:nowrap;
  background:var(--tr-card-2);color:var(--tr-text);
  border:1.5px solid var(--tr-line);border-radius:12px;
  font-family:var(--tr-head);font-weight:700;
  transition:border-color .14s,background .14s,color .14s}
html.temo-remaining .pos-btn:hover,html.temo-remaining .header-btn:hover{
  border-color:var(--tr-gold);background:var(--tr-gold-soft);color:var(--tr-green)}
html.temo-remaining[data-theme="dark"] .pos-btn:hover,
html.temo-remaining[data-theme="dark"] .header-btn:hover{background:rgba(215,161,60,.16);color:var(--tr-gold)}
html.temo-remaining .pos-btn.fullscreen.active{
  background:var(--tr-green);border-color:var(--tr-green);color:var(--tr-cream)}
html.temo-remaining .header-btn.danger{color:var(--tr-danger);border-color:var(--tr-danger-line)}
html.temo-remaining .pos-btn:disabled,html.temo-remaining .header-btn:disabled{opacity:.5;cursor:not-allowed}
html.temo-remaining .time-display .time-date{display:none}
html.temo-remaining .header-btn kbd{display:none}
html.temo-remaining .header-logo{
  width:44px;height:44px;border-radius:14px;background:var(--tr-green);
  border:1px solid rgba(215,161,60,.6)}
html.temo-remaining .header-brand-text h1{color:var(--tr-text);font-family:var(--tr-head);font-size:1.05rem}
html.temo-remaining .header-brand-sep{background:var(--tr-line)}
html.temo-remaining .header-brand-group .page-title h1{
  color:var(--tr-green);font-family:var(--tr-head);font-size:1.15rem;font-weight:800}
html.temo-remaining[data-theme="dark"] .header-brand-group .page-title h1{color:var(--tr-cream)}
html.temo-remaining .page-title-icon{color:var(--tr-gold)}
html.temo-remaining #branchScopeSelect{
  background:var(--tr-field);color:var(--tr-text);border:1.5px solid var(--tr-line);
  border-radius:11px;padding:7px 10px;font-family:var(--tr-body);font-weight:700}
html.temo-remaining .branch-sync-btn{
  background:var(--tr-card-2);color:var(--tr-green);border:1.5px solid var(--tr-line);border-radius:11px}
html.temo-remaining[data-theme="dark"] .branch-sync-btn{color:var(--tr-gold)}
html.temo-remaining .time-display{color:var(--tr-muted);font-weight:700}
html.temo-remaining .time-icon{color:#9a6a14}
html.temo-remaining #page-container{background:var(--tr-bg)}
html.temo-remaining .app-footer{
  margin-right:218px;background:var(--tr-card);border-top:1px solid var(--tr-line);color:var(--tr-muted)}
html.temo-remaining body.fullscreen-mode .app-footer{margin-right:0}
html.temo-remaining .status-dot{background:var(--tr-ok)}
html.temo-remaining .page-loader{background:rgba(246,242,234,.72);backdrop-filter:blur(3px)}
html.temo-remaining[data-theme="dark"] .page-loader{background:rgba(10,18,21,.72)}
html.temo-remaining .loader-spinner{
  border-color:var(--tr-line);border-top-color:var(--tr-gold);animation:temo-spin .8s linear infinite}
html.temo-remaining .progress-bar{background:linear-gradient(90deg,var(--tr-green-3),var(--tr-gold))}
/* مودال الخروج */
html.temo-remaining .logout-modal-overlay{background:rgba(10,46,42,.55);backdrop-filter:blur(3px);}
html.temo-remaining .logout-modal{
  background:var(--tr-card);color:var(--tr-text);border:1px solid var(--tr-line);
  border-radius:22px;box-shadow:var(--tr-shadow);}
html.temo-remaining .logout-modal-icon{background:var(--tr-gold-soft);color:#9a6a14;border-radius:16px}
html.temo-remaining .logout-modal-title{font-family:var(--tr-head);color:var(--tr-green)}
html.temo-remaining[data-theme="dark"] .logout-modal-title{color:var(--tr-cream)}
html.temo-remaining .logout-modal-text{color:var(--tr-muted)}
html.temo-remaining .logout-modal-user{background:var(--tr-card-2);border:1px solid var(--tr-line);border-radius:14px}
html.temo-remaining .logout-user-avatar{background:var(--tr-gold);color:var(--tr-green);font-family:var(--tr-head);font-weight:800}
html.temo-remaining .logout-modal-btn{border-radius:12px;font-family:var(--tr-head);font-weight:800;padding:11px 18px}
html.temo-remaining .logout-modal-btn.cancel{background:var(--tr-card-2);color:var(--tr-text);border:1.5px solid var(--tr-line)}
html.temo-remaining .logout-modal-btn.confirm{background:var(--tr-danger);color:#fff;border:1.5px solid var(--tr-danger)}
@media (max-width:1100px){
  html.temo-remaining .main-content{margin-right:76px}
  html.temo-remaining .app-footer{margin-right:76px}
  html.temo-remaining .bottom-dock{width:76px;padding:12px 8px}
  html.temo-remaining .bottom-dock::before{content:"ت";font-size:1.3rem;padding:10px 4px}
  html.temo-remaining .bottom-dock::after{display:none}
  html.temo-remaining .bottom-dock .nav-item,
  html.temo-remaining .bottom-dock .nav-dropdown-toggle{justify-content:center;padding:10px 4px}
  html.temo-remaining .bottom-dock .nav-text{display:none}
  html.temo-remaining .bottom-dock .nav-caret{display:none}
  html.temo-remaining .bottom-dock .nav-dropdown-menu{padding:4px}
  html.temo-remaining .dock-user .user-info{display:none}
  html.temo-remaining .dock-logout-text{display:none}
  html.temo-remaining .dock-user-card{justify-content:center;padding:6px}
}
`;

  /* ── مكوّنات مشتركة: toast / مودال عام / بحث / تنقّل سريع / اختصارات /
        skeleton / حالات — تعمل في الشِل والصفحات المستقلة معًا ── */
  const SHARED_CSS = `
html.temo-remaining .toast-container,html.temo-remaining #toast-container{z-index:9999}
html.temo-remaining .toast{
  background:var(--tr-card);color:var(--tr-text);border:1px solid var(--tr-line);
  border-inline-start:5px solid var(--tr-green-3);border-radius:16px;
  box-shadow:var(--tr-shadow);font-family:var(--tr-body);}
html.temo-remaining .toast.success{border-inline-start-color:var(--tr-ok)}
html.temo-remaining .toast.error{border-inline-start-color:var(--tr-danger)}
html.temo-remaining .toast.warning{border-inline-start-color:var(--tr-gold)}
html.temo-remaining .toast.info{border-inline-start-color:var(--tr-green-3)}
html.temo-remaining .toast-title{font-family:var(--tr-head);font-weight:800;color:var(--tr-green)}
html.temo-remaining[data-theme="dark"] .toast-title{color:var(--tr-cream)}
html.temo-remaining .toast-message{color:var(--tr-muted)}
html.temo-remaining .toast-close{color:var(--tr-muted);border-radius:8px}
html.temo-remaining .toast-close:hover{background:var(--tr-card-2);color:var(--tr-danger)}
html.temo-remaining .toast-progress{background:var(--tr-gold)}
html.temo-remaining .elos-modal-overlay{background:rgba(10,46,42,.55);backdrop-filter:blur(3px);}
html.temo-remaining .elos-modal-box{
  background:var(--tr-card);color:var(--tr-text);border:1px solid var(--tr-line);
  border-radius:22px;box-shadow:var(--tr-shadow);}
html.temo-remaining .elos-modal-header{font-family:var(--tr-head);font-weight:800;color:var(--tr-green)}
html.temo-remaining[data-theme="dark"] .elos-modal-header{color:var(--tr-cream)}
html.temo-remaining .elos-modal-body{color:var(--tr-muted)}
html.temo-remaining .elos-modal-input{
  background:var(--tr-field);color:var(--tr-text);border:1.5px solid var(--tr-line);
  border-radius:12px;padding:11px 14px;font-family:var(--tr-body);width:100%}
html.temo-remaining .elos-modal-input:focus{border-color:var(--tr-gold);outline:none;box-shadow:0 0 0 3px rgba(215,161,60,.25)}
html.temo-remaining .elos-modal-btn{border-radius:12px;font-family:var(--tr-head);font-weight:800;padding:11px 20px}
html.temo-remaining .elos-modal-btn-primary{background:var(--tr-green);color:var(--tr-cream);border:1.5px solid var(--tr-green)}
html.temo-remaining .elos-modal-btn-primary:hover{background:var(--tr-green-2)}
html.temo-remaining .elos-modal-btn-secondary{background:var(--tr-card-2);color:var(--tr-text);border:1.5px solid var(--tr-line)}
html.temo-remaining .elos-modal-btn-danger{background:var(--tr-danger);color:#fff;border:1.5px solid var(--tr-danger)}
html.temo-remaining .search-container,html.temo-remaining .qn-modal,html.temo-remaining .shortcuts-container{
  background:var(--tr-card);color:var(--tr-text);border:1px solid var(--tr-line);
  border-radius:22px;box-shadow:var(--tr-shadow);overflow:hidden}
html.temo-remaining .search-header,html.temo-remaining .qn-header,html.temo-remaining .shortcuts-header{
  background:var(--tr-card-2);border-bottom:1px solid var(--tr-line)}
html.temo-remaining .search-input,html.temo-remaining .qn-search{
  background:var(--tr-field);color:var(--tr-text);border:1.5px solid var(--tr-line);
  border-radius:13px;font-family:var(--tr-body)}
html.temo-remaining .search-input:focus,html.temo-remaining .qn-search:focus{
  border-color:var(--tr-gold);outline:none;box-shadow:0 0 0 3px rgba(215,161,60,.25)}
html.temo-remaining .search-category,html.temo-remaining .category-title{
  font-family:var(--tr-head);font-weight:800;color:#9a6a14}
html.temo-remaining[data-theme="dark"] .search-category,
html.temo-remaining[data-theme="dark"] .category-title{color:var(--tr-gold)}
html.temo-remaining .search-result-item,html.temo-remaining .qn-item{border-radius:13px;color:var(--tr-text)}
html.temo-remaining .search-result-item:hover,html.temo-remaining .qn-item:hover{background:var(--tr-card-2)}
html.temo-remaining .search-result-item.selected,html.temo-remaining .qn-item.selected{
  background:var(--tr-gold-soft);box-shadow:inset -3px 0 0 var(--tr-gold)}
html.temo-remaining .search-result-icon,html.temo-remaining .qn-icon{
  background:var(--tr-ok-bg);color:var(--tr-green-3);border-radius:11px}
html.temo-remaining .search-result-title,html.temo-remaining .qn-title{font-family:var(--tr-head);font-weight:700}
html.temo-remaining .search-result-subtitle{color:var(--tr-muted)}
html.temo-remaining .search-result-badge{background:var(--tr-gold-soft);color:#9a6a14;border-radius:999px}
html.temo-remaining .search-empty,html.temo-remaining .search-loading{color:var(--tr-muted)}
html.temo-remaining .search-footer,html.temo-remaining .qn-footer,html.temo-remaining .shortcuts-footer{
  background:var(--tr-card-2);border-top:1px solid var(--tr-line);color:var(--tr-muted)}
html.temo-remaining kbd,html.temo-remaining .shortcut-key{
  background:var(--tr-card);color:var(--tr-green);border:1px solid var(--tr-line);
  border-bottom-width:2px;border-radius:7px;font-family:var(--tr-body);font-weight:700;padding:1px 7px}
html.temo-remaining[data-theme="dark"] kbd,html.temo-remaining[data-theme="dark"] .shortcut-key{color:var(--tr-gold)}
html.temo-remaining .qn-overlay{background:rgba(10,46,42,.55);backdrop-filter:blur(3px)}
html.temo-remaining .shortcuts-title{font-family:var(--tr-head);font-weight:800;color:var(--tr-green)}
html.temo-remaining[data-theme="dark"] .shortcuts-title{color:var(--tr-cream)}
html.temo-remaining .shortcut-item{border-radius:13px}
html.temo-remaining .shortcut-item:hover{background:var(--tr-card-2)}
html.temo-remaining .shortcut-name{font-weight:700}
html.temo-remaining .shortcut-desc{color:var(--tr-muted)}
html.temo-remaining .shortcuts-close{color:var(--tr-muted);border-radius:9px}
html.temo-remaining .shortcuts-close:hover{background:var(--tr-danger-bg);color:var(--tr-danger)}
html.temo-remaining .skeleton{
  background:linear-gradient(100deg,var(--tr-line) 40%,var(--tr-card-2) 50%,var(--tr-line) 60%);
  background-size:200% 100%;animation:temo-shimmer 1.4s linear infinite;border-radius:10px}
html.temo-remaining .skeleton-card,html.temo-remaining .skeleton-stat-card,
html.temo-remaining .skeleton-chart{
  background:var(--tr-card);border:1px solid var(--tr-line);border-radius:18px;box-shadow:var(--tr-shadow-sm)}
html.temo-remaining .onboarding-tooltip{
  background:var(--tr-green);color:var(--tr-cream);border:1px solid var(--tr-gold);
  border-radius:18px;box-shadow:var(--tr-shadow)}
html.temo-remaining .tooltip-title{font-family:var(--tr-head);font-weight:800;color:var(--tr-gold)}
html.temo-remaining .tooltip-message{color:rgba(246,242,234,.88)}
html.temo-remaining .tooltip-btn{border-radius:11px;font-family:var(--tr-head);font-weight:800}
html.temo-remaining .tooltip-btn.next{background:var(--tr-gold);color:var(--tr-green);border:1.5px solid var(--tr-gold)}
html.temo-remaining .tooltip-btn.skip{background:transparent;color:var(--tr-cream);border:1.5px solid rgba(246,242,234,.4)}
html.temo-remaining .tooltip-close{color:rgba(246,242,234,.7);border-radius:8px}
html.temo-remaining .tooltip-close:hover{color:#fff}
html.temo-remaining .spinner{
  border-color:var(--tr-line);border-top-color:var(--tr-gold);animation:temo-spin .8s linear infinite}
`;

  /* ── محتوى الصفحات: § = نطاق مساراتنا/صفحاتنا فقط ── */
  const PAGE_CSS = `
§{background:var(--tr-bg) !important;color:var(--tr-text);font-family:var(--tr-body)}
§ h1,§ h2,§ h3,§ .page-title,§ .dbt-title,§ .sh-title,§ .wh-title,
§ .section-title,§ .panel-title{font-family:var(--tr-head);color:var(--tr-green)}
§ .btn,§ .dbt-btn,§ .mk-btn,§ .sh-btn{
  border-radius:12px;font-family:var(--tr-head);font-weight:700;
  transition:background .14s,border-color .14s,color .14s,transform .14s}
§ .btn:hover,§ .dbt-btn:hover,§ .mk-btn:hover,§ .sh-btn:hover{transform:translateY(-1px)}
§ .btn:disabled,§ .dbt-btn:disabled,§ .mk-btn:disabled,§ .sh-btn:disabled{
  opacity:.5;cursor:not-allowed;transform:none}
§ .btn-primary,§ .mk-btn-primary,§ .sh-btn-primary{
  background:var(--tr-green) !important;color:var(--tr-cream) !important;border:1.5px solid var(--tr-green)}
§ .btn-primary:hover,§ .mk-btn-primary:hover,§ .sh-btn-primary:hover{background:var(--tr-green-2)}
§ .btn-secondary,§ .dbt-btn-ghost,§ .mk-btn-ghost,§ .sh-btn-ghost{
  background:var(--tr-card);color:var(--tr-text);border:1.5px solid var(--tr-line)}
§ .btn-secondary:hover,§ .dbt-btn-ghost:hover,§ .mk-btn-ghost:hover,§ .sh-btn-ghost:hover{
  border-color:var(--tr-gold);background:var(--tr-gold-soft)}
§ .btn-success,§ .dbt-btn-success,§ .mk-btn-success,§ .sh-btn-success{
  background:var(--tr-ok) !important;color:#fff !important;border:1.5px solid var(--tr-ok)}
§ .btn-danger,§ .dbt-btn-danger,§ .mk-btn-danger,§ .sh-btn-danger{
  background:var(--tr-danger-bg);color:var(--tr-danger);border:1.5px solid var(--tr-danger-line)}
§ .dbt-btn-warn,§ .mk-btn-warning{background:var(--tr-warn-bg);color:var(--tr-warn);border:1.5px solid var(--tr-gold)}
§ .btn-purple{background:var(--tr-green-3) !important;color:var(--tr-cream) !important;border:1.5px solid var(--tr-green-3)}
§ input,§ select,§ textarea,§ .form-input,§ .form-select,§ .form-textarea,
§ .search-input,§ .mk-field input,§ .mk-field select,§ .mk-field textarea{
  background:var(--tr-field) !important;color:var(--tr-text) !important;border:1.5px solid var(--tr-line);
  border-radius:12px;font-family:var(--tr-body)}
§ input:focus,§ select:focus,§ textarea:focus{
  border-color:var(--tr-gold);outline:none;box-shadow:0 0 0 3px rgba(215,161,60,.25)}
§ input:disabled,§ select:disabled,§ textarea:disabled{opacity:.55;cursor:not-allowed}
§ .form-label,§ label{font-family:var(--tr-head);font-weight:700;color:var(--tr-text)}
§ .required{color:var(--tr-danger)}
§ .form-hint,§ .hint,§ .mk-hint,§ .dbt-note{color:var(--tr-muted)}
§ table,§ .wh-table,§ .dbt-table,§ .mk-table,§ .sh-table{
  background:var(--tr-card);border:1px solid var(--tr-line);border-radius:16px;
  overflow:hidden;box-shadow:var(--tr-shadow-sm)}
§ thead th{background:var(--tr-green) !important;color:var(--tr-cream) !important;font-family:var(--tr-head);font-weight:700}
§ tbody tr{transition:background .12s}
§ tbody tr:hover{background:var(--tr-card-2)}
§ td,§ th{border-color:var(--tr-line)}
§ .table-container,§ .wh-table-wrap,§ .mk-table-wrap,§ .dbt-wrap,§ .sh-wrap{
  background:var(--tr-card);border:1px solid var(--tr-line);border-radius:18px;
  box-shadow:var(--tr-shadow-sm);overflow:auto}
§ .stat-card,§ .header-card,§ .dbt-card,§ .sh-card,§ .kpi-chip,§ .profit-summary-card{
  background:var(--tr-card);border:1px solid var(--tr-line);border-radius:18px;
  box-shadow:var(--tr-shadow-sm)}
§ .stat-card .value,§ .header-card-value,§ .dbt-card .v,§ .sh-card .v,
§ .profit-summary-value{font-family:var(--tr-head);font-weight:800;color:var(--tr-green)}
§ .stat-card .label,§ .header-card-label,§ .dbt-card .l,§ .sh-card .l,
§ .profit-summary-label{color:var(--tr-muted)}
§ .header-card-icon,§ .profit-summary-icon,§ .reminder-icon{
  background:var(--tr-gold-soft);color:#9a6a14;border-radius:14px;
  width:52px;height:52px;display:flex;align-items:center;justify-content:center;margin-inline:auto}
§ .search-box,§ .actions-bar,§ .dbt-toolbar,§ .mk-toolbar,§ .sh-toolbar{
  background:var(--tr-card);border:1px solid var(--tr-line);border-radius:16px;
  box-shadow:var(--tr-shadow-sm)}
§ .empty-state,§ .dbt-empty,§ .mk-empty,§ .sh-empty{
  background:var(--tr-card-2);border:1.5px dashed var(--tr-line);border-radius:18px;color:var(--tr-muted)}
§ .empty-state-icon,§ .empty-icon{color:var(--tr-gold)}
§ .tab,§ .mk-tab,§ .sh-tab{
  border-radius:12px;font-family:var(--tr-head);font-weight:700;color:var(--tr-muted);
  border:1.5px solid transparent;transition:background .14s,color .14s}
§ .tab.active,§ .mk-tab.active,§ .sh-tab.active{
  background:var(--tr-green);color:var(--tr-cream);border-color:var(--tr-gold)}
§ .badge,§ .badge-count,§ .dbt-pill,§ .mk-count-pill,§ .sh-pill,§ .tools-cap{
  background:var(--tr-gold-soft);color:#9a6a14;border-radius:999px;font-weight:800}
§ .status-badge,§ .dbt-tag,§ .mk-badge,§ .sh-tag{border-radius:999px;font-weight:700}
§ .status-active{background:var(--tr-danger-bg);color:var(--tr-danger)}
§ .status-recovered{background:var(--tr-ok-bg);color:var(--tr-ok)}
§ .modal,§ .bl-modal,§ .dbt-overlay,§ .mk-modal-overlay,§ .sh-overlay{
  background:rgba(10,46,42,.55);backdrop-filter:blur(3px);}
§ .modal-content,§ .dbt-modal,§ .mk-modal,§ .sh-modal{
  background:var(--tr-card);color:var(--tr-text);border:1px solid var(--tr-line);
  border-radius:22px;box-shadow:var(--tr-shadow);}
§ .modal-header{border-bottom:1px solid var(--tr-line);background:transparent !important}
§ .modal-title{font-family:var(--tr-head);font-weight:800;color:var(--tr-green)}
§ .modal-footer{border-top:1px solid var(--tr-line);background:transparent !important}
§ .modal-close,§ .close-btn{color:var(--tr-muted);border-radius:9px}
§ .modal-close:hover,§ .close-btn:hover{background:var(--tr-danger-bg);color:var(--tr-danger)}
§ .wh-menu-list{background:var(--tr-card);border:1px solid var(--tr-line);border-radius:14px;box-shadow:var(--tr-shadow)}
§ .wh-menu-item,§ .wh-row-btn{border-radius:10px;color:var(--tr-text)}
§ .wh-menu-item:hover,§ .wh-row-btn:hover{background:var(--tr-card-2)}
§ .wh-menu-item.danger{color:var(--tr-danger)}
§ .panel,§ .reminder-card,§ .mk-camp-card{
  background:var(--tr-card);border:1px solid var(--tr-line);border-radius:18px;box-shadow:var(--tr-shadow-sm)}
§ .reminder-title,§ .mk-camp-title{font-family:var(--tr-head);font-weight:800}
§ .reminder-meta,§ .mk-camp-meta,§ .dbt-sub,§ .sh-sub{color:var(--tr-muted)}
§ .calendar-day{border-radius:12px;border:1px solid var(--tr-line);background:var(--tr-card-2)}
§ .calendar-day:hover{border-color:var(--tr-gold)}
§ .calendar-day.today{background:var(--tr-gold-soft);border-color:var(--tr-gold);font-weight:800}
§ .calendar-day.selected{background:var(--tr-green);color:var(--tr-cream)}
§ .calendar-day.other-month{opacity:.45}
§ .dbt-banner,§ .mk-wa-banner{
  background:var(--tr-warn-bg);color:var(--tr-warn);border:1px solid var(--tr-gold);border-radius:16px}
§ .dbt-camp,§ .dbt-track,§ .mk-progress-track{background:var(--tr-card-2);border:1px solid var(--tr-line);border-radius:14px}
§ .dbt-fill,§ .mk-progress-fill{background:linear-gradient(90deg,var(--tr-green-3),var(--tr-gold));border-radius:999px}
§ .mk-preview{background:var(--tr-ok-bg);border:1px solid var(--tr-line);border-radius:16px;color:var(--tr-text)}
§ .mk-chip{background:var(--tr-gold-soft);color:#9a6a14;border-radius:999px;font-weight:700}
§ .partnership-type-btn{
  background:var(--tr-card-2);border:1.5px solid var(--tr-line);border-radius:16px;color:var(--tr-text);
  transition:border-color .14s,background .14s}
§ .partnership-type-btn:hover{border-color:var(--tr-gold)}
§ .partnership-type-btn.active{background:var(--tr-green);color:var(--tr-cream);border-color:var(--tr-gold)}
§ .kpi-strip{background:var(--tr-card);border:1px solid var(--tr-line);border-radius:18px;box-shadow:var(--tr-shadow-sm)}
§ .dbt-pager,§ .sh-bar{color:var(--tr-muted);font-weight:700}
§ .imei-cell{font-variant-numeric:tabular-nums;font-weight:700}

`;

  /* ── صفحات مستقلة ── */
  const STANDALONE_CSS = `
html.temo-remaining-page body{background:var(--tr-bg) !important}
/* first-setup */
html.temo-remaining-page .setup-titlebar,html.temo-remaining-page .titlebar{
  background:var(--tr-green);color:var(--tr-cream);border-bottom:2px solid var(--tr-gold);
  font-family:var(--tr-head)}
html.temo-remaining-page .setup-titlebar-center,html.temo-remaining-page .titlebar-center,
html.temo-remaining-page .setup-titlebar-brand,html.temo-remaining-page .titlebar-brand{
  color:var(--tr-cream)}
html.temo-remaining-page .setup-titlebar-btn,html.temo-remaining-page .titlebar-btn{
  color:var(--tr-cream);border-radius:8px}
html.temo-remaining-page .setup-titlebar-btn:hover,html.temo-remaining-page .titlebar-btn:hover{
  background:rgba(246,242,234,.14)}
html.temo-remaining-page .titlebar-btn.close:hover{background:#b3402f;color:#fff}
html.temo-remaining-page .bg-animation,html.temo-remaining-page .bg-gradient{
  background:radial-gradient(900px 500px at 85% -10%,rgba(215,161,60,.20),transparent 60%),
    radial-gradient(800px 600px at 0% 110%,rgba(20,82,74,.25),transparent 60%),var(--tr-bg)}
html.temo-remaining-page .particles{opacity:.35}
html.temo-remaining-page .wizard-card{
  background:var(--tr-card);color:var(--tr-text);border:1px solid var(--tr-line);
  border-radius:26px;box-shadow:var(--tr-shadow);}
html.temo-remaining-page .wizard-header{
  background:linear-gradient(135deg,var(--tr-green),var(--tr-green-2));
  border-bottom:2px solid var(--tr-gold);border-radius:26px 26px 0 0;color:var(--tr-cream)}
html.temo-remaining-page .wizard-title{font-family:var(--tr-head);color:var(--tr-cream) !important}
html.temo-remaining-page .progress-section{background:var(--tr-card-2) !important;border-bottom:1px solid var(--tr-line)}
html.temo-remaining-page .logo-preview,html.temo-remaining-page .logo-upload-area{
  background:var(--tr-card-2) !important;border:1.5px dashed var(--tr-line);border-radius:18px;color:var(--tr-muted)}
html.temo-remaining-page .logo-upload-btn{
  background:var(--tr-green) !important;color:var(--tr-cream) !important;border:1.5px solid var(--tr-green);
  border-radius:13px;font-family:var(--tr-head);font-weight:800}
html.temo-remaining-page .logo-placeholder-text,html.temo-remaining-page .logo-upload-hint{color:var(--tr-muted)}
html.temo-remaining-page .wizard-subtitle{color:rgba(246,242,234,.82)}
html.temo-remaining-page .wizard-logo{background:rgba(246,242,234,.08);border:1px solid rgba(215,161,60,.55);border-radius:18px}
html.temo-remaining-page .step-circle{
  background:var(--tr-card-2);border:2px solid var(--tr-line);color:var(--tr-muted);
  font-family:var(--tr-head);font-weight:800}
html.temo-remaining-page .step-item.active .step-circle{
  background:var(--tr-gold) !important;border-color:var(--tr-gold);color:var(--tr-green) !important;
  box-shadow:0 0 0 5px rgba(215,161,60,.22)}
html.temo-remaining-page .step-item.completed .step-circle{
  background:var(--tr-green);border-color:var(--tr-green);color:var(--tr-cream)}
html.temo-remaining-page .step-label{color:var(--tr-muted);font-family:var(--tr-head);font-weight:700}
html.temo-remaining-page .step-item.active .step-label{color:var(--tr-green)}
html.temo-remaining-page[data-theme="dark"] .step-item.active .step-label{color:var(--tr-gold)}
html.temo-remaining-page .progress-line{background:var(--tr-line)}
html.temo-remaining-page .progress-fill{background:linear-gradient(90deg,var(--tr-gold),var(--tr-green-3))}
html.temo-remaining-page .step-title{font-family:var(--tr-head);color:var(--tr-green)}
html.temo-remaining-page[data-theme="dark"] .step-title{color:var(--tr-cream)}
html.temo-remaining-page .step-title-icon{background:var(--tr-gold-soft);color:#9a6a14;border-radius:14px}
html.temo-remaining-page .step-description{color:var(--tr-muted)}
html.temo-remaining-page .option-card{
  background:var(--tr-card-2);border:1.5px solid var(--tr-line);border-radius:18px;color:var(--tr-text);
  transition:border-color .14s,background .14s,transform .14s}
html.temo-remaining-page .option-card:hover{border-color:var(--tr-gold);transform:translateY(-1px)}
html.temo-remaining-page .option-card.selected,html.temo-remaining-page .option-card.active{
  background:var(--tr-gold-soft);border-color:var(--tr-gold);
  box-shadow:inset -4px 0 0 var(--tr-gold)}
html.temo-remaining-page .option-icon{background:var(--tr-ok-bg);color:var(--tr-green-3);border-radius:14px}
html.temo-remaining-page .option-title{font-family:var(--tr-head);font-weight:800}
html.temo-remaining-page .option-desc{color:var(--tr-muted)}
html.temo-remaining-page .summary-card{
  background:var(--tr-card-2);border:1px solid var(--tr-line);border-radius:16px}
html.temo-remaining-page .summary-icon{background:var(--tr-gold-soft);color:#9a6a14;border-radius:12px}
html.temo-remaining-page .summary-label{color:var(--tr-muted)}
html.temo-remaining-page .summary-value{font-family:var(--tr-head);font-weight:800}
html.temo-remaining-page .summary-title{font-family:var(--tr-head);color:var(--tr-green)}
html.temo-remaining-page[data-theme="dark"] .summary-title{color:var(--tr-cream)}
html.temo-remaining-page .wizard-footer{border-top:1px solid var(--tr-line);background:var(--tr-card-2);
  border-radius:0 0 26px 26px}
html.temo-remaining-page .btn-start{
  background:var(--tr-gold);color:var(--tr-green);border:1.5px solid var(--tr-gold);
  border-radius:14px;font-family:var(--tr-head);font-weight:800}
html.temo-remaining-page .btn-start:hover{background:#e3b355}
html.temo-remaining-page .success-feature-icon{background:var(--tr-ok-bg);color:var(--tr-ok);border-radius:12px}
/* license */
html.temo-remaining-page .app-container{background:transparent}
html.temo-remaining-page .path-card{
  background:var(--tr-card);border:1.5px solid var(--tr-line);border-radius:20px;
  box-shadow:var(--tr-shadow-sm);transition:border-color .14s,transform .14s}
html.temo-remaining-page .path-card:hover{border-color:var(--tr-gold);transform:translateY(-1px)}
html.temo-remaining-page .path-icon{background:var(--tr-gold-soft);color:#9a6a14;border-radius:16px}
html.temo-remaining-page .path-title{font-family:var(--tr-head);font-weight:800;color:var(--tr-green)}
html.temo-remaining-page[data-theme="dark"] .path-title{color:var(--tr-cream)}
html.temo-remaining-page .path-sub{color:var(--tr-muted)}
html.temo-remaining-page .path-arrow{color:var(--tr-gold)}
html.temo-remaining-page .section{
  background:var(--tr-card);border:1px solid var(--tr-line);border-radius:22px;box-shadow:var(--tr-shadow-sm)}
html.temo-remaining-page .section-label{font-family:var(--tr-head);font-weight:800;color:#9a6a14}
html.temo-remaining-page[data-theme="dark"] .section-label{color:var(--tr-gold)}
html.temo-remaining-page .step-icon{background:var(--tr-green);color:var(--tr-cream);font-family:var(--tr-head);font-weight:800}
html.temo-remaining-page .license-row,html.temo-remaining-page .detail-row{
  background:var(--tr-card-2);border:1px solid var(--tr-line);border-radius:14px}
html.temo-remaining-page .license-label,html.temo-remaining-page .detail-label{color:var(--tr-muted)}
html.temo-remaining-page .license-value,html.temo-remaining-page .detail-value{font-weight:800}
html.temo-remaining-page .detail-icon{background:var(--tr-gold-soft);color:#9a6a14;border-radius:11px}
html.temo-remaining-page .back-btn,html.temo-remaining-page .search-btn{
  background:var(--tr-card);color:var(--tr-text);border:1.5px solid var(--tr-line);
  border-radius:12px;font-family:var(--tr-head);font-weight:700}
html.temo-remaining-page .back-btn:hover,html.temo-remaining-page .search-btn:hover{
  border-color:var(--tr-gold);background:var(--tr-gold-soft)}
html.temo-remaining-page .action-btn,html.temo-remaining-page .restore-ok{
  background:var(--tr-green);color:var(--tr-cream);border:1.5px solid var(--tr-green);
  border-radius:14px;font-family:var(--tr-head);font-weight:800}
html.temo-remaining-page .action-btn:hover,html.temo-remaining-page .restore-ok:hover{background:var(--tr-green-2)}
html.temo-remaining-page .action-btn:disabled{opacity:.5;cursor:not-allowed}
html.temo-remaining-page .restore-btn{
  background:var(--tr-card-2);color:var(--tr-text);border:1.5px solid var(--tr-line);
  border-radius:13px;font-family:var(--tr-head);font-weight:700}
html.temo-remaining-page .restore-cancel{
  background:transparent;color:var(--tr-muted);border:1.5px solid var(--tr-line);border-radius:13px}
html.temo-remaining-page .restore-input,html.temo-remaining-page .input-group input{
  background:var(--tr-field);color:var(--tr-text);border:1.5px solid var(--tr-line);border-radius:12px}
html.temo-remaining-page .restore-msg{border-radius:13px}
html.temo-remaining-page .modal-btn{border-radius:13px;font-family:var(--tr-head);font-weight:800}
html.temo-remaining-page #trialBadge{background:var(--tr-ok);color:#fff;border-radius:999px;font-weight:800}
/* network-setup */
html.temo-remaining-page .setup-header h1,html.temo-remaining-page .setup-header h2{
  font-family:var(--tr-head);color:var(--tr-green)}
html.temo-remaining-page[data-theme="dark"] .setup-header h1,
html.temo-remaining-page[data-theme="dark"] .setup-header h2{color:var(--tr-cream)}
html.temo-remaining-page .mode-card{
  background:var(--tr-card);border:1.5px solid var(--tr-line);border-radius:20px;
  box-shadow:var(--tr-shadow-sm);transition:border-color .14s,transform .14s}
html.temo-remaining-page .mode-card:hover{border-color:var(--tr-gold);transform:translateY(-1px)}
html.temo-remaining-page .mode-card.selected,html.temo-remaining-page .mode-card.active{
  background:var(--tr-gold-soft);border-color:var(--tr-gold);box-shadow:inset -4px 0 0 var(--tr-gold)}
html.temo-remaining-page .mode-icon{background:var(--tr-gold-soft);color:#9a6a14;border-radius:16px}
html.temo-remaining-page .mode-title{font-family:var(--tr-head);font-weight:800;color:var(--tr-text) !important}
html.temo-remaining-page .mode-card.selected .mode-title,
html.temo-remaining-page .mode-card.active .mode-title{color:var(--tr-green) !important}
html.temo-remaining-page .mode-card.selected .mode-features,
html.temo-remaining-page .mode-card.active .mode-features{color:var(--tr-muted) !important}
html.temo-remaining-page .setup-header p{color:var(--tr-muted) !important}
html.temo-remaining-page .mode-card.selected li,
html.temo-remaining-page .mode-card.active li{color:var(--tr-muted) !important}
html.temo-remaining-page .mode-subtitle,html.temo-remaining-page .mode-description,
html.temo-remaining-page .mode-features{color:var(--tr-muted)}
html.temo-remaining-page .config-panel{
  background:var(--tr-card);border:1px solid var(--tr-line);border-radius:22px;box-shadow:var(--tr-shadow-sm)}
html.temo-remaining-page .config-title{font-family:var(--tr-head);font-weight:800;color:var(--tr-green)}
html.temo-remaining-page[data-theme="dark"] .config-title{color:var(--tr-cream)}
html.temo-remaining-page .config-label{font-family:var(--tr-head);font-weight:700}
html.temo-remaining-page .config-input,html.temo-remaining-page .pin-input{
  background:var(--tr-field);color:var(--tr-text);border:1.5px solid var(--tr-line);border-radius:12px}
html.temo-remaining-page .config-hint,html.temo-remaining-page .pin-block-hint{color:var(--tr-muted)}
html.temo-remaining-page .pin-block{background:var(--tr-card-2);border:1.5px dashed var(--tr-gold);border-radius:18px}
html.temo-remaining-page .server-item{
  background:var(--tr-card-2);border:1px solid var(--tr-line);border-radius:16px}
html.temo-remaining-page .server-item:hover{border-color:var(--tr-gold)}
html.temo-remaining-page .server-item-icon{background:var(--tr-ok-bg);color:var(--tr-green-3);border-radius:13px}
html.temo-remaining-page .status-message,html.temo-remaining-page .test-result{border-radius:14px}
html.temo-remaining-page .discovery-btn,html.temo-remaining-page .copy-btn{
  background:var(--tr-card);color:var(--tr-text);border:1.5px solid var(--tr-line);
  border-radius:12px;font-family:var(--tr-head);font-weight:700}
html.temo-remaining-page .discovery-btn:hover,html.temo-remaining-page .copy-btn:hover{
  border-color:var(--tr-gold);background:var(--tr-gold-soft)}
/* help */
html.temo-remaining-page .help-header{
  background:linear-gradient(135deg,var(--tr-green),var(--tr-green-2));
  border-bottom:2px solid var(--tr-gold);color:var(--tr-cream);border-radius:0 0 26px 26px}
html.temo-remaining-page .help-title{font-family:var(--tr-head);color:var(--tr-cream) !important}
html.temo-remaining-page .help-subtitle{color:rgba(246,242,234,.82)}
html.temo-remaining-page .help-search .search-input{
  background:var(--tr-cream);color:var(--tr-green);border:1.5px solid var(--tr-gold);border-radius:14px}
html.temo-remaining-page .help-nav{background:var(--tr-card);border:1px solid var(--tr-line);
  border-radius:18px;box-shadow:var(--tr-shadow-sm)}
html.temo-remaining-page .nav-btn{
  border-radius:12px;font-family:var(--tr-head);font-weight:700;color:var(--tr-muted);
  border:1.5px solid transparent;transition:background .14s,color .14s}
html.temo-remaining-page .nav-btn:hover{background:var(--tr-card-2);color:var(--tr-text)}
html.temo-remaining-page .nav-btn.active{background:var(--tr-green);color:var(--tr-cream);border-color:var(--tr-gold)}
html.temo-remaining-page .help-section{
  background:var(--tr-card);border:1px solid var(--tr-line);border-radius:22px;
  box-shadow:var(--tr-shadow-sm);}
html.temo-remaining-page .section-icon{background:var(--tr-gold-soft);color:#9a6a14;border-radius:15px}
html.temo-remaining-page .section-title{font-family:var(--tr-head);font-weight:800;color:var(--tr-green)}
html.temo-remaining-page[data-theme="dark"] .section-title{color:var(--tr-cream)}
html.temo-remaining-page .help-card{
  background:var(--tr-card-2);border:1px solid var(--tr-line);border-radius:18px;
  transition:border-color .14s,transform .14s}
html.temo-remaining-page .help-card:hover{border-color:var(--tr-gold);transform:translateY(-1px)}
html.temo-remaining-page .card-icon{background:var(--tr-ok-bg);color:var(--tr-green-3);border-radius:14px;
  width:52px;height:52px;display:flex;align-items:center;justify-content:center;margin-inline:auto}
html.temo-remaining-page .section-icon{display:inline-flex;align-items:center;justify-content:center}
html.temo-remaining-page .card-title{font-family:var(--tr-head);font-weight:800}
html.temo-remaining-page .card-desc,html.temo-remaining-page .step-desc{color:var(--tr-muted)}
html.temo-remaining-page .step-number{
  background:var(--tr-green);color:var(--tr-cream);font-family:var(--tr-head);font-weight:800}
html.temo-remaining-page .step-title{font-family:var(--tr-head);font-weight:700}
html.temo-remaining-page .tip-box{background:var(--tr-ok-bg);border:1px solid var(--tr-line);border-radius:15px}
html.temo-remaining-page .warning-box{background:var(--tr-warn-bg);border:1px solid var(--tr-gold);border-radius:15px}
html.temo-remaining-page .tip-icon{color:#9a6a14}
html.temo-remaining-page .faq-item{background:var(--tr-card-2);border:1px solid var(--tr-line);border-radius:16px}
html.temo-remaining-page .faq-question{font-family:var(--tr-head);font-weight:700}
html.temo-remaining-page .faq-arrow{color:var(--tr-gold);transition:transform .16s}
html.temo-remaining-page .faq-answer{color:var(--tr-muted)}
html.temo-remaining-page .shortcuts-table{background:var(--tr-card);border-radius:16px;overflow:hidden}
html.temo-remaining-page .help-footer{color:var(--tr-muted)}
/* archive */
html.temo-remaining-page .header{
  background:var(--tr-card);border-bottom:1px solid var(--tr-line);box-shadow:var(--tr-shadow-sm)}
html.temo-remaining-page .page-title{font-family:var(--tr-head);font-weight:800;color:var(--tr-green) !important}
html.temo-remaining-page .header{background:var(--tr-card) !important}
html.temo-remaining-page .back-btn,html.temo-remaining-page .btn-action{
  background:var(--tr-card-2) !important;color:var(--tr-green) !important;
  border:1.5px solid var(--tr-line);border-radius:12px;font-family:var(--tr-head);font-weight:700}
html.temo-remaining-page .logo{color:var(--tr-green)}
html.temo-remaining-page[data-theme="dark"] .page-title{color:var(--tr-cream)}
html.temo-remaining-page .kpi-strip{background:var(--tr-card);border:1px solid var(--tr-line);
  border-radius:18px;box-shadow:var(--tr-shadow-sm)}
html.temo-remaining-page .kpi-chip{background:var(--tr-card-2);border:1px solid var(--tr-line);border-radius:14px}
html.temo-remaining-page .stat-value{font-family:var(--tr-head);font-weight:800;color:var(--tr-green)}
html.temo-remaining-page[data-theme="dark"] .stat-value{color:var(--tr-gold)}
html.temo-remaining-page .search-bar{background:var(--tr-card);border:1px solid var(--tr-line);
  border-radius:16px;box-shadow:var(--tr-shadow-sm)}
html.temo-remaining-page .device-card{
  background:var(--tr-card);border:1px solid var(--tr-line);border-radius:18px;
  box-shadow:var(--tr-shadow-sm);transition:border-color .14s,transform .14s}
html.temo-remaining-page .device-card:hover{border-color:var(--tr-gold);transform:translateY(-1px)}
html.temo-remaining-page .device-model{font-family:var(--tr-head);font-weight:800}
html.temo-remaining-page .device-id,html.temo-remaining-page .device-info{color:var(--tr-muted)}
html.temo-remaining-page .btn-details{background:var(--tr-green);color:var(--tr-cream);
  border:1.5px solid var(--tr-green);border-radius:11px;font-family:var(--tr-head);font-weight:700}
html.temo-remaining-page .btn-restore{background:var(--tr-ok-bg);color:var(--tr-ok);
  border:1.5px solid var(--tr-line);border-radius:11px;font-family:var(--tr-head);font-weight:700}
html.temo-remaining-page .btn-delete{background:var(--tr-danger-bg);color:var(--tr-danger);
  border:1.5px solid var(--tr-danger-line);border-radius:11px;font-family:var(--tr-head);font-weight:700}
html.temo-remaining-page .archive-modal-backdrop{background:rgba(10,46,42,.55);backdrop-filter:blur(3px)}
html.temo-remaining-page .archive-modal{
  background:var(--tr-card);color:var(--tr-text);border:1px solid var(--tr-line);
  border-radius:22px;box-shadow:var(--tr-shadow);}
html.temo-remaining-page .archive-modal-title{font-family:var(--tr-head);font-weight:800;color:var(--tr-green)}
html.temo-remaining-page[data-theme="dark"] .archive-modal-title{color:var(--tr-cream)}
html.temo-remaining-page .archive-modal-close{color:var(--tr-muted);border-radius:9px}
html.temo-remaining-page .archive-modal-close:hover{background:var(--tr-danger-bg);color:var(--tr-danger)}
html.temo-remaining-page .archive-modal-section-title{
  font-family:var(--tr-head);font-weight:800;color:#9a6a14}
html.temo-remaining-page[data-theme="dark"] .archive-modal-section-title{color:var(--tr-gold)}
html.temo-remaining-page .archive-modal-label{color:var(--tr-muted)}
html.temo-remaining-page .archive-modal-value{font-weight:700}
html.temo-remaining-page .context-menu{
  background:var(--tr-card);border:1px solid var(--tr-line);border-radius:14px;box-shadow:var(--tr-shadow)}
html.temo-remaining-page .context-menu-item{border-radius:10px;color:var(--tr-text)}
html.temo-remaining-page .context-menu-item:hover{background:var(--tr-card-2)}
/* already-running */
html.temo-remaining-page .dialog{
  background:var(--tr-card);color:var(--tr-text);border:1px solid var(--tr-line);
  border-radius:24px;box-shadow:var(--tr-shadow);}
html.temo-remaining-page .icon-circle{background:var(--tr-gold-soft);color:#9a6a14}
html.temo-remaining-page .dialog h1,html.temo-remaining-page .dialog h2{
  font-family:var(--tr-head);color:var(--tr-green)}
html.temo-remaining-page[data-theme="dark"] .dialog h1,
html.temo-remaining-page[data-theme="dark"] .dialog h2{color:var(--tr-cream)}
html.temo-remaining-page .dialog .hint{color:var(--tr-muted)}
html.temo-remaining-page .dialog-footer .btn{
  background:var(--tr-green);color:var(--tr-cream);border:1.5px solid var(--tr-green);
  border-radius:13px;font-family:var(--tr-head);font-weight:800;padding:11px 26px}
html.temo-remaining-page .dialog-footer .btn:hover{background:var(--tr-green-2)}
`;

  const PAGE_SCOPES = [':is(html.temo-remaining-page body,'
    + 'html.temo-remaining.temo-route-on #page-container)'];
  const DARK_HEADINGS = `
§ h1,§ h2,§ h3,§ .page-title,§ .dbt-title,§ .sh-title,§ .wh-title,
§ .modal-title,§ .stat-card .value,§ .header-card-value,§ .dbt-card .v,
§ .sh-card .v,§ .profit-summary-value{color:var(--tr-cream)}
§ .header-card-icon,§ .profit-summary-icon,§ .reminder-icon{color:var(--tr-gold)}
§ .badge,§ .badge-count,§ .dbt-pill,§ .mk-count-pill,§ .sh-pill{color:var(--tr-gold)}
`;
  const DARK_SCOPES = [':is(html.temo-remaining-page[data-theme="dark"] body,'
    + 'html.temo-remaining.temo-route-on[data-theme="dark"] #page-container)'];
  const PAGE_ALL = PAGE_CSS.split('§').join(PAGE_SCOPES.join(','))
    + DARK_HEADINGS.split('§').join(DARK_SCOPES.join(','));
  const CSS = FONT_FACES + TOKENS + SHARED_CSS + STANDALONE_CSS + PAGE_ALL;
  const FULL_SHELL_CSS = FONT_FACES + TOKENS + SHELL_CSS + SHARED_CSS + PAGE_ALL;

  /* أيقونات SVG خاصة بنا مكان إيموجي العرض الثابت فقط */
  const ICONS = {
    shield: '<path d="M12 3l7 3v5c0 4.5-3 8.5-7 10-4-1.5-7-5.5-7-10V6l7-3z"/><path d="M9 12l2 2 4-4"/>',
    monitor: '<rect x="3" y="4" width="18" height="12" rx="2"/><path d="M8 20h8M12 16v4"/>',
    link: '<path d="M10 14a5 5 0 0 0 7 0l3-3a5 5 0 0 0-7-7l-1.5 1.5"/><path d="M14 10a5 5 0 0 0-7 0l-3 3a5 5 0 0 0 7 7L12.5 18.5"/>',
    wrench: '<path d="M14.7 6.3a4.5 4.5 0 0 0-6 6L3 18l3 3 5.7-5.7a4.5 4.5 0 0 0 6-6L14 13l-3-3 3.7-3.7z"/>',
    ban: '<circle cx="12" cy="12" r="9"/><path d="M5.5 5.5l13 13"/>',
    bell: '<path d="M18 9a6 6 0 1 0-12 0c0 6-2.5 7-2.5 7h17S18 15 18 9"/><path d="M10 20a2.2 2.2 0 0 0 4 0"/>',
    users: '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20c.8-3.4 3.4-5 6.5-5s5.7 1.6 6.5 5"/><circle cx="17.5" cy="9" r="2.8"/><path d="M16 15.2c2.6.3 4.7 1.8 5.4 4.8"/>',
    book: '<path d="M4 4a2 2 0 0 1 2-2h13v18H6a2 2 0 0 0-2 2V4z"/><path d="M4 20a2 2 0 0 1 2-2h13"/>',
    archive: '<rect x="3" y="4" width="18" height="5" rx="1.5"/><path d="M5 9v10a1.5 1.5 0 0 0 1.5 1.5h11A1.5 1.5 0 0 0 19 19V9M10 13h4"/>',
    shop: '<path d="M4 10l1.5-6h13L20 10"/><path d="M4 10a2.8 2.8 0 0 0 5.3 0 2.8 2.8 0 0 0 5.4 0 2.8 2.8 0 0 0 5.3 0"/><path d="M5.5 12.5V20h13v-7.5M9.5 20v-5h5v5"/>',
    tag: '<path d="M3 12V4a1 1 0 0 1 1-1h8l9 9-8 8-9-9z"/><circle cx="8" cy="8" r="1.6"/>',
    check: '<path d="M4 12.5l5 5L20 6.5"/>',
    warn: '<path d="M12 3L2.5 20h19L12 3z"/><path d="M12 10v4.5M12 17.5v.5"/>',
    box: '<path d="M12 3l9 5v8l-9 5-9-5V8l9-5z"/><path d="M3 8l9 5 9-5M12 13v8"/>',
    msg: '<path d="M21 12a8 8 0 0 1-8 8H4l-1 1V12a8 8 0 0 1 8-8h2a8 8 0 0 1 8 8z"/><path d="M8.5 11h.5M12 11h.5M15.5 11h.5"/>',
    wallet: '<path d="M3 7a2 2 0 0 1 2-2h13a1 1 0 0 1 1 1v2"/><path d="M3 7v11a2 2 0 0 0 2 2h15a1 1 0 0 0 1-1v-8a1 1 0 0 0-1-1H5a2 2 0 0 1-2-2z"/><circle cx="16.5" cy="14.5" r="1.2"/>',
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
      ['.path-icon', 'monitor'], ['.mode-icon', 'link'], ['.section-icon', 'book'],
      ['.card-icon', 'tag'], ['.option-icon', 'shop'], ['.step-title-icon', 'shop'],
      ['.summary-icon', 'check'], ['.success-feature-icon', 'check'],
      ['.empty-icon', 'archive'], ['.empty-state-icon', 'ban'],
      ['.header-card-icon', 'bell'], ['.reminder-icon', 'bell'],
      ['.profit-summary-icon', 'wallet'], ['.detail-icon', 'shield'],
      ['.icon-circle', 'warn'], ['.tip-icon', 'check'],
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
    document.documentElement.classList.add('temo-remaining', 'temo-remaining-page');
    injectStyle(CSS, 'tr-remaining-style');
    swapIcons(document);
  }

  /* الشِل: الشكل المشترك دائم، ومحتوى الصفحة لمساراتنا فقط.
     المراقبة على كلاسات التنقل وحدها — لا حدث نقر ولا منطق جديد. */
  function applyShell() {
    document.documentElement.classList.add('temo-remaining');
    injectStyle(FULL_SHELL_CSS, 'tr-remaining-style');
    const sync = () => {
      const actives = Array.from(
        document.querySelectorAll('#app-dock .nav-item.active[data-route]'));
      const active = actives.filter((el) => el.getAttribute('data-route') !== 'home').pop()
        || actives[0];
      const hash = (window.location.hash || '').replace(/^#\/?/, '').split(/[/?]/)[0];
      const route = hash || (active ? active.getAttribute('data-route') : '');
      if (route) document.documentElement.setAttribute('data-temo-route', route);
      document.documentElement.classList.toggle('temo-route-on', ROUTES.includes(route));
      if (ROUTES.includes(route)) {
        const pc = document.getElementById('page-container');
        if (pc) swapIcons(pc);
      }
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
    module.exports = { INVENTORY, ROUTES, CSS, FULL_SHELL_CSS, SHELL_CSS, SHARED_CSS };
  }
  if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', apply);
    } else {
      apply();
    }
  }
})();
