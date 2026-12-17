'use strict';
/** إعادة تصميم الإعدادات + السكانر + المتجر (دفعتا 11-12): طبقة عرض
 *  مملوكة تُحقن في /settings.html و/scanner-settings.html و__owned/
 *  store.html و/app.html، تُلبس نفس العناصر هوية تيمو — وفي الشِل لا
 *  تعمل إلا ومسار الإعدادات أو المتجر نشط. بلا مساس بمعرّف أو معالج أو
 *  صلاحية أو ترخيص أو مزامنة أو متجر أو IPC أو API. ملفات البائع
 *  والمتجر على القرص لا تُلمس. */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const {
  SETTINGS_IDS, SCANNER_IDS, STORE_IDS, SHELL_IDS,
  SETTINGS_TABS, SETTINGS_PANELS, STORE_TABS, MODAL_IDS,
  SETTINGS_CSS, SCANNER_CSS, STORE_CSS, SHELL_CSS,
} = require('../src/owned-ui/settings-store/settings-store-redesign');

const idsOf = (html) => Array.from(html.matchAll(/\bid="([^"]+)"/g)).map((m) => m[1]);
const count = (html, re) => (html.match(re) || []).length;

test('settings-store-redesign: الحقن في الإعدادات/السكانر/المتجر/الشِل فقط', () => {
  const main = read('src/main/main.js');
  assert.ok(main.includes("'settings-store-redesign.js': 'settings-store'"), 'allowlist');
  const tag = '<script src="app://elos/__owned/settings-store-redesign.js"></script>';
  assert.strictEqual(main.split(tag).length - 1, 3, 'ثلاثة وسوم حقن: متجر + شِل + إعدادات/سكانر');
  const appBlock = main.slice(
    main.indexOf("if (rel === '/app.html')"),
    main.indexOf("if (rel === '/pos.html')")
  );
  assert.ok(appBlock.includes(tag), 'الحقن داخل كتلة app.html');
  assert.ok(appBlock.indexOf(tag) < appBlock.indexOf('__owned/pos-redesign.js'),
    'قبل POS حتى يغلب شكل POS المشروط أثناء مساره');
  assert.ok(appBlock.includes('__owned/ui-guard.js'), 'حقن الحارس باقٍ');
  assert.ok(appBlock.includes('__owned/badge.js'), 'حقن شارة المتجر باقٍ');
  const settingsBlock = main.slice(
    main.indexOf("rel === '/settings.html'"),
    main.indexOf("if (rel === '/login.html')")
  );
  assert.ok(settingsBlock.includes("rel === '/scanner-settings.html'"), 'السكانر داخل نفس الكتلة');
  assert.ok(settingsBlock.includes(tag), 'الحقن داخل كتلة الإعدادات/السكانر');
  assert.ok(settingsBlock.includes('fixVendorRuntime(scrubBrand('),
    'تطهير الهوية وإصلاحات التشغيل باقية قبل الحقن');
  assert.ok(settingsBlock.includes("lastIndexOf('</body>')"),
    'الحقن قبل آخر </body> لا قالب طباعة الباركود');
  const storeBlock = main.slice(
    main.indexOf("if (name === 'store.html')"),
    main.indexOf('// الخطوط تُطلب')
  );
  assert.ok(storeBlock.includes(tag), 'الحقن داخل كتلة store.html المملوكة');
  const loginBlock = main.slice(
    main.indexOf("if (rel === '/login.html')"),
    main.indexOf("if (rel === '/license.html')")
  );
  assert.ok(!loginBlock.includes(tag), 'لا حقن إعدادات/متجر في شاشة الدخول');
  assert.ok(loginBlock.includes('__owned/login-redesign.js'), 'إعادة تصميم الدخول باقية');
  const posBlock = main.slice(
    main.indexOf("if (rel === '/pos.html')"),
    main.indexOf("rel === '/settings.html'")
  );
  assert.ok(!posBlock.includes(tag), 'لا حقن إعدادات/متجر في POS');
  assert.ok(posBlock.includes('__owned/pos-redesign.js'), 'إعادة تصميم POS باقية');
});

test('settings-store-redesign: تكافؤ الإعدادات — 264 معرّفًا و9 تبويبات و16 لوحة', () => {
  const html = read('src/renderer/settings.html');
  assert.deepStrictEqual(idsOf(html), SETTINGS_IDS);
  assert.strictEqual(new Set(SETTINGS_IDS).size, 264);
  assert.strictEqual(count(html, /<button/g), 57, 'أزرار الإعدادات');
  assert.strictEqual(count(html, /<input/g), 87, 'حقول الإعدادات');
  assert.strictEqual(count(html, /<select/g), 37, 'قوائم الإعدادات');
  assert.strictEqual(count(html, /<textarea/g), 7, 'مناطق نص الإعدادات');
  assert.strictEqual(count(html, /<form/g), 2, 'نماذج الإعدادات');
  const types = {};
  for (const m of html.matchAll(/<input[^>]*type="([^"]+)"/g)) {
    types[m[1]] = (types[m[1]] || 0) + 1;
  }
  assert.deepStrictEqual(types, {
    text: 20, file: 1, hidden: 4, range: 1, checkbox: 30,
    number: 27, tel: 1, email: 1, password: 2,
  });
  assert.deepStrictEqual(
    Array.from(html.matchAll(/data-tab="([^"]+)"/g)).map((m) => m[1]),
    SETTINGS_TABS
  );
  assert.deepStrictEqual(
    Array.from(html.matchAll(/id="(\w+Panel)"/g)).map((m) => m[1]),
    SETTINGS_PANELS
  );
  for (const id of MODAL_IDS) assert.ok(SETTINGS_IDS.includes(id), `مودال مفقود: ${id}`);
  assert.strictEqual(MODAL_IDS.length, 2);
  // أسطح خارجية/حساسة باقية بمعرّفاتها: ترخيص/واتساب/شبكة/موبايل/نسخ
  for (const id of ['newLicenseKey', 'activateLicenseBtn', 'machineIdValue',
    'waEnabled', 'waPairBtn', 'waQrImg', 'waQueueTable', 'waLogTable',
    'generate-link-btn', 'qr-container', 'link-code-input',
    'cloud-cleanup-btn', 'settingsSearch', 'companyLogoFile']) {
    assert.ok(SETTINGS_IDS.includes(id), `سطح خارجي مفقود: ${id}`);
  }
});

test('settings-store-redesign: تكافؤ السكانر والمتجر والشِل بنفس الترتيب', () => {
  const scanner = read('src/renderer/scanner-settings.html');
  assert.deepStrictEqual(idsOf(scanner), SCANNER_IDS);
  assert.strictEqual(new Set(SCANNER_IDS).size, 11);
  assert.strictEqual(count(scanner, /<button/g), 2, 'أزرار السكانر');
  assert.strictEqual(count(scanner, /<input/g), 6, 'حقول السكانر');
  const store = read('src/owned-ui/store/store.html');
  assert.deepStrictEqual(idsOf(store), STORE_IDS);
  assert.strictEqual(new Set(STORE_IDS).size, 45);
  assert.strictEqual(count(store, /<button/g), 20, 'أزرار المتجر');
  assert.strictEqual(count(store, /<input/g), 19, 'حقول المتجر');
  assert.strictEqual(count(store, /<select/g), 4, 'قوائم المتجر');
  assert.strictEqual(count(store, /<textarea/g), 1, 'مناطق نص المتجر');
  assert.strictEqual(count(store, /<form/g), 2, 'نماذج المتجر');
  assert.deepStrictEqual(
    Array.from(store.matchAll(/data-tab="([^"]+)"/g)).map((m) => m[1]),
    STORE_TABS
  );
  // حقول إعدادات المتجر الخارجية بأسمائها وترتيبها
  assert.deepStrictEqual(
    Array.from(store.matchAll(/<form id="settingsForm">([\s\S]*?)<\/form>/g))
      .flatMap((m) => Array.from(m[1].matchAll(/name="([^"]+)"/g)).map((x) => x[1])),
    ['enabled', 'slug', 'name', 'color', 'whatsapp', 'about', 'facebook',
      'instagram', 'hide_prices', 'branch_visible', 'branch_address',
      'branch_hours', 'branch_whatsapp', 'branch_map_url']
  );
  const shell = read('src/renderer/app.html');
  assert.deepStrictEqual(idsOf(shell), SHELL_IDS);
  assert.strictEqual(new Set(SHELL_IDS).size, 51);
});

test('settings-store-redesign: المعالجات باقية والطبقة لا تمس منطقًا أو صلاحية أو صوتًا', () => {
  const html = read('src/renderer/settings.html');
  assert.strictEqual(count(html, /onclick=/g), 57, 'onclick إعدادات');
  assert.strictEqual(count(html, /onchange=/g), 89, 'onchange إعدادات');
  assert.strictEqual(count(html, /oninput=/g), 1, 'oninput إعدادات');
  for (const fn of [
    "switchTab('general')", "switchTab('whatsapp')", "switchTab('license')",
    'filterSettingsNav(this.value)', 'openWalletModal()', 'closeWalletModal()',
    'openBankAccountModal()', 'activateNewLicense()', 'copyMachineId()',
    'generateMobileLink()', 'linkByCode()', 'waStartPairing()',
    'saveWaSettings()', 'saveDebtSettings()',
  ]) {
    assert.ok(html.includes(fn), `معالج إعدادات مفقود: ${fn}`);
  }
  const scanner = read('src/renderer/scanner-settings.html');
  assert.strictEqual(count(scanner, /onclick=/g), 2, 'onclick سكانر');
  assert.ok(scanner.includes('printTestBarcode()') && scanner.includes('saveSettings()'));
  const overlay = read('src/owned-ui/settings-store/settings-store-redesign.js');
  for (const banned of [
    'fetch(', 'XMLHttpRequest', 'ipcRenderer', 'authBridge', 'storeBridge',
    'printBridge', 'localStorage', 'sessionStorage', 'removeChild',
    'replaceChild', 'replaceWith', 'outerHTML', ".id =", "setAttribute('id'",
    'data-permission', 'style.display =', 'SoundFX', 'AudioContext',
    'new Audio', '.mp3', '.wav', 'window.switchTab', 'window.saveWaSettings',
    'window.activateNewLicense',
  ]) {
    assert.ok(!overlay.includes(banned), `ممنوع في طبقة العرض: ${banned}`);
  }
  const listeners = Array.from(
    overlay.matchAll(/addEventListener\('([^']+)'/g)
  ).map((m) => m[1]);
  assert.deepStrictEqual(listeners, ['DOMContentLoaded']);
  // الشِل: التفعيل مشروط بمسار الإعدادات أو المتجر وحدهما ويزول بعدهما
  assert.ok(overlay.includes("route === 'settings'"), 'شرط تفعيل الشِل: الإعدادات');
  assert.ok(overlay.includes("owned === 'store'"), 'شرط تفعيل الشِل: المتجر');
  assert.ok(overlay.includes("classList.toggle('temo-ss-shell', onSettings || onStore)"),
    'كلاس الشِل يُرفع عند مغادرة الإعدادات/المتجر');
});

test('settings-store-redesign: هوية تيمو وخطوط محلية وحركة مخفّضة بلا شبكة', () => {
  for (const token of ['#0a2e2a', '#f6f2ea', '#d7a13c', 'Noto Kufi Arabic',
    'prefers-reduced-motion', ':focus-visible', ':disabled',
    'app://elos/assets/fonts/tajawal-arabic-']) {
    for (const [name, css] of [['settings', SETTINGS_CSS], ['scanner', SCANNER_CSS],
      ['store', STORE_CSS], ['shell', SHELL_CSS]]) {
      assert.ok(css.includes(token), `توكن ${name} مفقود: ${token}`);
    }
  }
  assert.ok(!/url\(\s*['"]?https?:/.test(SETTINGS_CSS + SCANNER_CSS + STORE_CSS + SHELL_CSS),
    'لا أصول من الشبكة');
  for (const sel of ['.settings-sidebar', '.settings-search', '.nav-item.active',
    '.content-head', '.settings-section', '.section-icon', '.form-input',
    '.btn-primary', '.btn-danger', '.toggle-slider', '.info-box.warning',
    '.theme-segmented .theme-choice.active', '.font-scale-value',
    '.logo-preview', '.stat-item', '#waQueueTable', '.modal-content',
    '.modal-header', '.elos-modal-btn-primary', '#toast-container',
    '#dangerPanel']) {
    assert.ok(SETTINGS_CSS.includes(sel), `سطح إعدادات بلا تنسيق: ${sel}`);
  }
  for (const sel of ['.container > h1', '.section', '.preset-btn.active',
    '.range-value', '.info-box', '.test-section', '.test-barcode', '.btn']) {
    assert.ok(SCANNER_CSS.includes(sel), `سطح سكانر بلا تنسيق: ${sel}`);
  }
  for (const sel of ['.top', '.tabs', '.tab.active', '.chip.active', '.badge',
    '.cards', '.item', '.req', '#settingsForm', 'fieldset', 'legend',
    '.sf-grid', '.sf-card', '.sf-line', '.modal-box', '.toast',
    '.accept', '.reject', '.wa', '.pager']) {
    assert.ok(STORE_CSS.includes(sel), `سطح متجر بلا تنسيق: ${sel}`);
  }
  for (const sel of ['html.temo-ss-shell .bottom-dock',
    'html.temo-ss-shell .main-content', '.nav-dropdown-menu',
    '.nav-item.active', '.nav-badge', '.dock-user', '.top-header',
    'body.fullscreen-mode .bottom-dock', 'temo-ss-store-on']) {
    assert.ok(SHELL_CSS.includes(sel), `سطح شِل بلا تنسيق: ${sel}`);
  }
  // كل قواعد الشِل مقيدة بكلاس الإعدادات/المتجر — لا تسرّب لبقية الشاشات
  for (const rule of SHELL_CSS.split('}').filter((r) => r.includes('{'))) {
    const head = rule.split('{')[0];
    if (head.includes('@font-face') || head.includes('@media')
      || head.includes('@keyframes')) continue;
    assert.ok(head.includes('temo-ss-shell'),
      `قاعدة شِل غير مقيدة: ${head.trim().slice(0, 80)}`);
  }
});
