'use strict';
/** إعادة تصميم الرئيسية + المخزون/المنتجات: طبقة عرض مملوكة تُحقن في
 *  /app.html (شِل مشروط بمسارات home/inventory/storage-devices،
 *  والرئيسية fragment داخله) وفي /inventory.html — تُلبس نفس عناصر
 *  البائع هوية تيمو بلا مساس بمعرّف أو معالج أو صلاحية أو مال أو
 *  IPC أو API. ملفات البائع (app.html/pages/home.html/inventory.html)
 *  على القرص لا تُلمس. */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const {
  HOME_IDS, INVENTORY_IDS, SHELL_IDS, HOME_MODAL_IDS,
  INVENTORY_MODAL_IDS, DYNAMIC_IDS, SHELL_ROUTES,
  HOME_CSS, INVENTORY_CSS, SHELL_CSS,
} = require('../src/owned-ui/dashboard-inventory/dashboard-inventory-redesign');
const idsOf = (html) => Array.from(html.matchAll(/\bid="([^"]+)"/g))
  .map((m) => m[1]).filter((id) => !id.includes('${'));

test('dashboard-inventory: الحقن في الشِل والمخزون فقط وملفها في القائمة المسموحة', () => {
  const main = read('src/main/main.js');
  assert.ok(main.includes(
    "'dashboard-inventory-redesign.js': 'dashboard-inventory'"
  ), 'allowlist');
  const tag = '<script src="app://elos/__owned/dashboard-inventory-redesign.js"></script>';
  assert.strictEqual(main.split(tag).length - 1, 2, 'وسما حقن فقط: شِل + مخزون');
  const appBlock = main.slice(
    main.indexOf("if (rel === '/app.html')"),
    main.indexOf("if (rel === '/pos.html')")
  );
  assert.ok(appBlock.includes(tag), 'الحقن داخل كتلة app.html');
  assert.ok(appBlock.includes('__owned/ui-guard.js'), 'حقن الحارس باقٍ');
  assert.ok(appBlock.includes('__owned/badge.js'), 'حقن الشارة باقٍ');
  assert.ok(appBlock.includes('__owned/pos-redesign.js'), 'حقن POS باقٍ');
  const posBlock = main.slice(
    main.indexOf("if (rel === '/pos.html')"),
    main.indexOf("if (rel === '/inventory.html')")
  );
  assert.ok(!posBlock.includes(tag), 'لا حقن رئيسية/مخزون في POS');
  assert.ok(posBlock.includes('__owned/pos-redesign.js'), 'إعادة تصميم POS باقية');
  const invBlock = main.slice(
    main.indexOf("if (rel === '/inventory.html')"),
    main.indexOf("if (rel === '/login.html')")
  );
  assert.ok(invBlock.includes(tag), 'الحقن داخل كتلة inventory.html');
  assert.ok(invBlock.includes('fixVendorRuntime(scrubBrand('),
    'تطهير الهوية وإصلاحات التشغيل باقية قبل الحقن');
  const loginBlock = main.slice(
    main.indexOf("if (rel === '/login.html')"),
    main.indexOf("if (rel === '/license.html')")
  );
  assert.ok(!loginBlock.includes(tag), 'لا حقن رئيسية/مخزون في شاشة الدخول');
  assert.ok(loginBlock.includes('__owned/login-redesign.js'),
    'إعادة تصميم الدخول باقية');
});

test('dashboard-inventory: تكافؤ العناصر — 52 رئيسية و189 مخزون و51 شِل بنفس الترتيب', () => {
  const home = read('src/renderer/pages/home.html');
  assert.deepStrictEqual(idsOf(home), HOME_IDS);
  assert.strictEqual(new Set(HOME_IDS).size, 52);
  const inv = read('src/renderer/inventory.html');
  assert.deepStrictEqual(idsOf(inv), INVENTORY_IDS);
  assert.strictEqual(new Set(INVENTORY_IDS).size, 189);
  const shell = read('src/renderer/app.html');
  assert.deepStrictEqual(idsOf(shell), SHELL_IDS);
  assert.strictEqual(new Set(SHELL_IDS).size, 51);
  // أعداد العناصر كما هي — لا زر/حقل أُضيف أو حُذف
  assert.strictEqual((home.match(/<button/g) || []).length, 22, 'أزرار الرئيسية');
  assert.strictEqual((home.match(/<input/g) || []).length, 0, 'حقول الرئيسية');
  assert.strictEqual((inv.match(/<button/g) || []).length, 59, 'أزرار المخزون');
  assert.strictEqual((inv.match(/<input/g) || []).length, 59, 'حقول المخزون');
  assert.strictEqual((inv.match(/<select/g) || []).length, 26, 'قوائم المخزون');
  assert.strictEqual((inv.match(/<textarea/g) || []).length, 3, 'مناطق نص المخزون');
  const types = {};
  for (const m of inv.matchAll(/<input[^>]*type="([^"]+)"/g)) {
    types[m[1]] = (types[m[1]] || 0) + 1;
  }
  assert.deepStrictEqual(types, {
    number: 20, text: 7, radio: 5, checkbox: 4, hidden: 1, file: 1,
  });
  // أسماء الحقول كما هي (باركود تلقائي/يدوي في الإضافة والتعديل)
  const names = {};
  for (const m of inv.matchAll(/\bname="([^"]+)"/g)) {
    names[m[1]] = (names[m[1]] || 0) + 1;
  }
  assert.deepStrictEqual(names, {
    viewport: 1, addBarcodeType: 2, editBarcodeType: 3,
  });
  // مودالات ثابتة: تفكيك الرقم + تسعة مخزون، وديناميكية مجرودة
  assert.deepStrictEqual(HOME_MODAL_IDS, ['bdOverlay']);
  for (const id of HOME_MODAL_IDS) assert.ok(HOME_IDS.includes(id), id);
  assert.strictEqual(INVENTORY_MODAL_IDS.length, 9);
  for (const id of INVENTORY_MODAL_IDS) {
    assert.ok(INVENTORY_IDS.includes(id), `مودال مخزون مفقود: ${id}`);
  }
  assert.strictEqual(DYNAMIC_IDS.length, 16);
  const invJs = read('src/renderer/inventory.js');
  for (const id of ['sellOptionsModalContainer', 'waShareModalContainer',
    'toast-container', 'loading-spinner']) {
    assert.ok(invJs.includes(id), `ديناميكي مفقود من inventory.js: ${id}`);
  }
  assert.ok(inv.includes('deviceImportReport'), 'تقرير الاستيراد الديناميكي');
  // ترتيب الفترات/التبويبات/الإجراءات السريعة/العرض/الفرز كما هو
  assert.deepStrictEqual(
    Array.from(home.matchAll(/filter-btn[^>]*data-period="([^"]+)"/g))
      .map((m) => m[1]).filter((v) => !v.includes('${')),
    ['today', 'week', 'month']
  );
  assert.deepStrictEqual(
    Array.from(home.matchAll(/tab-btn[^>]*data-tab="([^"]+)"/g)).map((m) => m[1]),
    ['sales', 'purchases', 'repairs', 'transfers', 'transactions']
  );
  assert.deepStrictEqual(
    Array.from(home.matchAll(/class="qa-btn[^"]*" data-action="([^"]+)"/g))
      .map((m) => m[1]),
    ['new-sale', 'new-repair', 'quick-search', 'new-client']
  );
  assert.deepStrictEqual(
    Array.from(inv.matchAll(/data-view="([^"]+)"/g)).map((m) => m[1]),
    ['units', 'groups']
  );
  assert.deepStrictEqual(
    Array.from(inv.matchAll(/data-sort="([^"]+)"/g)).map((m) => m[1]),
    ['id', 'type', 'model', 'storage', 'ram', 'color', 'short_code',
      'imei1', 'condition', 'purchase_cost', 'expected_price', 'status']
  );
  // صلاحيات الشِل كما هي — الطبقة لا تظهر ولا تخفي
  const perms = {};
  for (const m of shell.matchAll(/data-permission="([^"]+)"/g)) {
    perms[m[1]] = (perms[m[1]] || 0) + 1;
  }
  assert.deepStrictEqual(perms, {
    search: 1, inventory: 1, sales: 1, purchases: 1,
    admin: 3, safe: 2, suppliers: 1, archive: 1,
  });
  assert.deepStrictEqual(SHELL_ROUTES, ['home', 'inventory', 'storage-devices']);
});

test('dashboard-inventory: المعالجات باقية والطبقة لا تمس منطقًا أو صلاحية أو صوتًا', () => {
  const home = read('src/renderer/pages/home.html');
  assert.strictEqual((home.match(/onclick=/g) || []).length, 19, 'onclick رئيسية');
  assert.strictEqual((home.match(/onkeydown=/g) || []).length, 2, 'onkeydown رئيسية');
  for (const fn of [
    "openBreakdown('sales')", "openBreakdown('profit')",
    "openBreakdown('safe')", "openBreakdown('flow')", 'closeBreakdown()',
    "toggleHomeChart('sales')", "toggleHomeChart('cashflow')",
    "router?.navigate('inventory')", "router?.navigate('clients')",
  ]) {
    assert.ok(home.includes(fn), `معالج رئيسية مفقود: ${fn}`);
  }
  const inv = read('src/renderer/inventory.html');
  assert.strictEqual((inv.match(/onclick=/g) || []).length, 46, 'onclick مخزون');
  assert.strictEqual((inv.match(/onchange=/g) || []).length, 15, 'onchange مخزون');
  assert.strictEqual((inv.match(/oninput=/g) || []).length, 1, 'oninput مخزون');
  for (const fn of [
    'openBulkAddModal()', 'toggleInvTools(event)', 'openTrackModal()',
    'exportDevicesToExcel()', 'exportDevicesToPdf()',
    'openDeviceImportModal()', "startWarehouseStocktake('devices'",
    'openDeviceBulkTransferModal()', 'openAveragePricesModal()',
    'printSelectedDevicesBarcodes()', 'whatsappSelectedDevices()',
    'archiveSelectedDevices()', 'deleteSelectedDevices()',
    "setInventoryView('units')", "setInventoryView('groups')",
    'toggleSelectAllDevices(this)', 'changePage(-1)', 'changePage(1)',
    'jumpToPage()', 'toggleViewAll()', "closeModal('addModal')",
    "closeModal('editModal')", 'executeDeviceBulkTransfer()',
    'applyAveragePrices()', 'executeDeviceImport()',
    'downloadDeviceTemplate()', 'toggleBulkShared()',
    'pasteIMEIsFromClipboard()', 'addBulkDeviceRow()',
    'applyColorToAll()', 'submitBulkAdd()', 'closeBulkAddModal()',
  ]) {
    assert.ok(inv.includes(fn), `معالج مخزون مفقود: ${fn}`);
  }
  const overlay = read(
    'src/owned-ui/dashboard-inventory/dashboard-inventory-redesign.js'
  );
  for (const banned of [
    'fetch(', 'XMLHttpRequest', 'ipcRenderer', 'authBridge', 'printBridge',
    'localStorage', 'sessionStorage', 'removeChild', 'replaceChild',
    'replaceWith', 'outerHTML', '.id =', "setAttribute('id'",
    'data-permission', 'style.display', 'SoundFX.', 'playSound(',
    'AudioContext', 'new Audio', '.mp3', '.wav', 'showToast(',
    'window.openBreakdown', 'window.closeModal', 'window.submitBulkAdd',
  ]) {
    assert.ok(!overlay.includes(banned), `ممنوع في طبقة العرض: ${banned}`);
  }
  // المستمع الوحيد المضاف هو جاهزية المستند — لا معالج نقر/مفاتيح جديد
  const listeners = Array.from(
    overlay.matchAll(/addEventListener\('([^']+)'/g)
  ).map((m) => m[1]);
  assert.deepStrictEqual(listeners, ['DOMContentLoaded']);
  // الشِل: التفعيل مشروط بمسارات الرئيسية/المخزون ويزول عند مغادرتها
  assert.ok(overlay.includes("SHELL_ROUTES.indexOf(route) >= 0"),
    'شرط تفعيل الشِل هو مسارات الرئيسية/المخزون');
  assert.ok(overlay.includes("classList.toggle('temo-di-shell', on)"),
    'كلاس الشِل يُرفع عند مغادرة المسارات');
  assert.ok(overlay.includes("classList.toggle('temo-di-shell-home', route === 'home')"),
    'كلاس الرئيسية مشروط بمسارها');
});

test('dashboard-inventory: هوية تيمو وخطوط محلية وحركة مخفّضة بلا شبكة', () => {
  for (const token of ['#0a2e2a', '#f6f2ea', '#d7a13c', 'Noto Kufi Arabic',
    'prefers-reduced-motion', ':focus-visible',
    'app://elos/assets/fonts/tajawal-arabic-']) {
    assert.ok(HOME_CSS.includes(token), `توكن رئيسية مفقود: ${token}`);
    assert.ok(INVENTORY_CSS.includes(token), `توكن مخزون مفقود: ${token}`);
    assert.ok(SHELL_CSS.includes(token), `توكن شِل مفقود: ${token}`);
  }
  assert.ok(INVENTORY_CSS.includes(':disabled'), 'حالة معطّل في المخزون');
  assert.ok(!/url\(\s*['"]?https?:/.test(HOME_CSS + INVENTORY_CSS + SHELL_CSS),
    'لا أصول من الشبكة');
  // أسطح الرئيسية: فترة/تنبيهات/مؤشرات/سريعة/رسوم/نشاط/مرجعية/تفكيك
  for (const sel of ['.hero-zone', '.hero-card--clickable:hover',
    '.filter-btn.active', '.refresh-btn', '.priority-alert--urgent',
    '.priority-alert--warning', '#kpiDebts', '#kpiRepairsReady',
    '.qa-btn--primary', '.chart-card', '.top-client-rank', '.tab-btn.active',
    '.recent-item', '.mini-stat.warning', '.bd-overlay', '.bd-box',
    '.bd-total', '.empty-state', '.skeleton-stat']) {
    assert.ok(HOME_CSS.includes(sel), `سطح رئيسية بلا تنسيق: ${sel}`);
  }
  // أسطح المخزون: رأس/مؤشرات/فلاتر/تحديد/عرض/جدول/ترقيم/فارغ/مودالات
  for (const sel of ['.wh-head', '.wh-ico', '#openAddModal', '.kpi-strip',
    '.wh-toolbar', '#qText', '.wh-bulkbar', '.inv-view-toggle button.active',
    '.sku-groups', '.table-container', '.tbl thead th',
    'tr.device-selected-row', '.pagination-controls', '#prevPage:disabled',
    '.wh-empty', '.modal-content', '.modal-header', '.form-label',
    '.track-msg--err', '.detail-section', '.hist-card',
    '#btnExecuteDeviceTransfer', '#deviceImportModal', '.bulk-modal-content',
    '.bd-toolbar', '.bulk-summary', '.context-menu',
    '#sellOptionsModal', '#waShareSend', '.confirm-dialog-content',
    '#toast-container', '#loading-spinner', '.wh-menu-list']) {
    // #openAddModal زر أساسي: تنسيقه عبر .btn-primary العامة في الطبقة
    if (sel === '#openAddModal') {
      assert.ok(INVENTORY_IDS.includes('openAddModal')
        && INVENTORY_CSS.includes('.btn-primary'), 'زر الإضافة الأساسي');
      continue;
    }
    assert.ok(INVENTORY_CSS.includes(sel), `سطح مخزون بلا تنسيق: ${sel}`);
  }
  // الشِل: شريط أيمن/أقسام منسدلة/نشط/مستخدم/هيدر/خروج/تنبيه
  for (const sel of ['html.temo-di-shell .bottom-dock',
    'html.temo-di-shell .main-content',
    '.nav-dropdown-menu', '.nav-item.active', '.dock-user',
    '.top-header', '.header-btn', '.logout-modal', '#toast-container',
    'html.temo-di-shell-inventory .bottom-dock::after']) {
    assert.ok(SHELL_CSS.includes(sel), `سطح شِل بلا تنسيق: ${sel}`);
  }
  // كل قواعد الشِل مقيدة بكلاس المسارات — لا تسرّب لبقية الشاشات
  for (const rule of SHELL_CSS.split('}').filter((r) => r.includes('{'))) {
    const head = rule.split('{')[0];
    if (head.includes('@font-face') || head.includes('@media')
      || head.includes('@keyframes')) continue;
    assert.ok(head.includes('temo-di-shell'),
      `قاعدة شِل غير مقيدة: ${head.trim().slice(0, 80)}`);
  }
  // قواعد الرئيسية مقيدة بمسار home وقواعد المخزون بصفحته
  for (const rule of HOME_CSS.split('}').filter((r) => r.includes('{'))) {
    const head = rule.split('{')[0];
    if (head.includes('@font-face') || head.includes('@media')
      || head.includes('@keyframes')) continue;
    assert.ok(head.includes('temo-di-shell-home') || head.trim().startsWith('html.temo-di-shell'),
      `قاعدة رئيسية غير مقيدة: ${head.trim().slice(0, 80)}`);
  }
  for (const rule of INVENTORY_CSS.split('}').filter((r) => r.includes('{'))) {
    const head = rule.split('{')[0];
    if (head.includes('@font-face') || head.includes('@media')
      || head.includes('@keyframes')) continue;
    assert.ok(head.includes('temo-inv-redesign'),
      `قاعدة مخزون غير مقيدة: ${head.trim().slice(0, 80)}`);
  }
});
