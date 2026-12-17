'use strict';
/** إعادة تصميم صفحات الفجوة بعد دفعات 2–13: طبقة عرض مملوكة تُحقن في
 *  app.html (مشروطة بمسارات الفجوة الـ12) وصفحاتها العشر فقط، تُلبس نفس
 *  عناصر البائع هوية تيمو. archive/help صفحتاهما بـ remaining وشِلّهما هنا.
 *  بلا مساس بمعرّف أو معالج أو صلاحية أو مال أو IPC أو API أو صوت.
 *  ملفات البائع على القرص لا تُلمس. */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const { INVENTORY, ROUTES, PAGE_FILES, CSS, FULL_SHELL_CSS } =
  require('../src/owned-ui/remaining-pages/remaining-pages-redesign');

const FILES = {
  ACCESSORIES_IDS: 'src/renderer/warehouse-accessories.html',
  ASSETS_IDS: 'src/renderer/warehouse-assets.html',
  WAREHOUSES_IDS: 'src/renderer/warehouses.html',
  DAMAGED_IDS: 'src/renderer/damaged-items.html',
  SALES_IDS: 'src/renderer/sales.html',
  SALES_GENERAL_IDS: 'src/renderer/sales-general.html',
  ACCESSORY_SALES_IDS: 'src/renderer/accessory-sales.html',
  TRANSFERS_IDS: 'src/renderer/transfers.html',
  TRANSFER_IDS: 'src/renderer/transfer.html',
  STOCKTAKE_IDS: 'src/renderer/stocktake.html',
};
// أزرار/حقول/قوائم/نصوص/onclick كما في ملفات البائع — لا أُضيف ولا حُذف
const COUNTS = {
  ACCESSORIES_IDS: [55, 41, 15, 4, 2], ASSETS_IDS: [14, 7, 3, 1, 2],
  WAREHOUSES_IDS: [34, 17, 3, 3, 28], DAMAGED_IDS: [6, 2, 1, 0, 6],
  SALES_IDS: [12, 3, 4, 0, 7], SALES_GENERAL_IDS: [10, 3, 4, 0, 7],
  ACCESSORY_SALES_IDS: [13, 3, 4, 0, 7], TRANSFERS_IDS: [54, 23, 12, 0, 48],
  TRANSFER_IDS: [3, 0, 0, 0, 3], STOCKTAKE_IDS: [24, 3, 3, 0, 1],
};

test('remaining-pages: الفجوة كاملة — 41 مسارًا كلها مغطاة بطبقة ما', () => {
  const spa = read('src/renderer/spa/app.js');
  const registered = Array.from(
    spa.matchAll(/^ {4}'([a-z-]+)': \{/gm)).map((m) => m[1]);
  assert.strictEqual(registered.length, 41, 'مسارات SPA المسجلة');
  const covered = new Set([
    'home', 'inventory', 'storage-devices', // dashboard-inventory
    'pos', // pos
    'clients', 'installments', 'debts', 'suppliers', 'purchases',
    'purchases-general', 'accessory-purchases', 'repair-parts-purchases',
    // parties (debts أيضًا remaining)
    'repairs', 'repair-parts', 'repair-parts-sales', 'safe', 'expenses',
    'general-accounts', // maintenance-finance
    'reports', 'employees', 'users', 'branches', 'branch-transfers', // admin
    'settings', // settings-store (+ store/store-requests مملوكة)
    'blacklist', 'reminders', 'partners', 'marketing', 'shortages', // remaining
    ...ROUTES,
  ]);
  assert.deepStrictEqual(registered.filter((r) => !covered.has(r)), [],
    'لا مسار بلا طبقة إعادة تصميم');
  assert.deepStrictEqual(ROUTES, [
    'accessories', 'storage-accessories', 'storage-assets', 'warehouses',
    'damaged-items', 'sales', 'sales-general', 'accessory-sales',
    'transfers', 'stocktake', 'archive', 'help',
  ]);
});

test('remaining-pages: الحقن في الشِل وصفحات الفجوة العشر فقط', () => {
  const main = read('src/main/main.js');
  assert.ok(main.includes(
    "'remaining-pages-redesign.js': 'remaining-pages'"), 'allowlist');
  const tag = '<script src="app://elos/__owned/remaining-pages-redesign.js"></script>';
  // شِل + كتلة الصفحات العشر (وسم واحد لقائمتها)
  assert.strictEqual(main.split(tag).length - 1, 2, 'وسما حقن');
  const appBlock = main.slice(
    main.indexOf("if (rel === '/app.html')"),
    main.indexOf("if (rel === '/pos.html')"));
  assert.ok(appBlock.includes(tag), 'الحقن داخل كتلة app.html');
  assert.ok(appBlock.indexOf('remaining-redesign.js')
    < appBlock.indexOf('remaining-pages-redesign.js'),
  'بعد remaining حتى يغلب عند التعادل في مساراته');
  assert.ok(appBlock.indexOf('remaining-pages-redesign.js')
    < appBlock.indexOf('pos-redesign.js'),
  'قبل POS حتى يغلب شكل POS المشروط أثناء مساره');
  for (const page of PAGE_FILES) {
    assert.ok(main.includes(`'/${page}'`), `صفحة فجوة مفقودة: ${page}`);
  }
  // لا حقن مزدوج في archive/help (صفحتاهما بـ remaining) ولا دفعات أخرى
  for (const page of ['/archive.html', '/help.html', '/settings.html',
    '/inventory.html', '/clients.html', '/repairs.html', '/safe.html',
    '/reports.html', '/login.html', '/license.html', '/first-setup.html']) {
    const at = main.indexOf(`'${page}'`);
    assert.ok(at >= 0, `صفحة أخرى مفقودة: ${page}`);
    const block = main.slice(at, main.indexOf('return new Response', at));
    assert.ok(!block.includes(tag), `حقن متداخل ممنوع: ${page}`);
  }
});

test('remaining-pages: تكافؤ العناصر — 531 معرّفًا بنفس الترتيب', () => {
  let total = 0;
  for (const [key, file] of Object.entries(FILES)) {
    const html = read(file);
    const ids = Array.from(html.matchAll(/\bid="([^"]+)"/g))
      .map((m) => m[1]).filter((i) => !i.includes('${'));
    assert.deepStrictEqual(ids, INVENTORY[key], `معرّفات ${file}`);
    assert.strictEqual(new Set(ids).size, ids.length, `تكرار في ${file}`);
    total += ids.length;
    const [btn, input, select, ta, onclick] = COUNTS[key];
    assert.strictEqual((html.match(/<button/g) || []).length, btn, `أزرار ${file}`);
    assert.strictEqual((html.match(/<input/g) || []).length, input, `حقول ${file}`);
    assert.strictEqual((html.match(/<select/g) || []).length, select, `قوائم ${file}`);
    assert.strictEqual((html.match(/<textarea/g) || []).length, ta, `نصوص ${file}`);
    assert.strictEqual((html.match(/onclick=/g) || []).length, onclick, `onclick ${file}`);
  }
  assert.strictEqual(total, 531);
});

test('remaining-pages: الطبقة لا تمس منطقًا أو صلاحية أو صوتًا أو شبكة', () => {
  const overlay = read('src/owned-ui/remaining-pages/remaining-pages-redesign.js');
  for (const banned of [
    'fetch(', 'XMLHttpRequest', 'ipcRenderer', 'authBridge', 'printBridge',
    'localStorage', 'sessionStorage', 'removeChild', 'replaceChild',
    'replaceWith', 'outerHTML', '.id =', "setAttribute('id'",
    'data-permission', 'style.display', 'SoundFX', 'AudioContext',
    'new Audio', '.mp3', '.wav', 'preventDefault',
  ]) {
    assert.ok(!overlay.includes(banned), `ممنوع في طبقة العرض: ${banned}`);
  }
  const listeners = Array.from(
    overlay.matchAll(/addEventListener\('([^']+)'/g)).map((m) => m[1]);
  assert.deepStrictEqual(listeners, ['DOMContentLoaded'],
    'المستمع الوحيد جاهزية المستند');
  assert.ok(overlay.includes('MutationObserver'), 'مراقبة تنقّل الشِل فقط');
  assert.ok(overlay.includes(
    "classList.toggle('temo-rp-route-on', on)"),
  'محتوى الصفحة لمساراتنا فقط');
  assert.ok(!/url\(\s*['"]?https?:/.test(CSS + FULL_SHELL_CSS),
    'لا أصول من الشبكة');
});

test('remaining-pages: هوية تيمو وخطوط محلية وحركة مخفّضة', () => {
  for (const token of ['#0a2e2a', '#f6f2ea', '#d7a13c', 'Noto Kufi Arabic',
    'prefers-reduced-motion', ':focus-visible', ':disabled',
    'app://elos/assets/fonts/tajawal-arabic-', '[data-theme="dark"]']) {
    assert.ok(CSS.includes(token), `توكن مفقود: ${token}`);
    assert.ok(FULL_SHELL_CSS.includes(token), `توكن شِل مفقود: ${token}`);
  }
});

test('remaining-pages: أسطح الشِل والصفحات والمودالات والحالات كلها منسّقة', () => {
  for (const sel of ['.bottom-dock', '.nav-dropdown-menu', '.nav-item.active',
    '.dock-user', '.top-header', '.app-footer', '.logout-modal',
    '.page-loader', '.loader-spinner', 'body.fullscreen-mode .bottom-dock']) {
    assert.ok(FULL_SHELL_CSS.includes(sel), `سطح شِل بلا تنسيق: ${sel}`);
  }
  for (const sel of ['.wh-head', '.wh-title', '.kpi-chip', '.kpi-chip--alert',
    '.wh-toolbar', '.wh-search', '.wh-table', 'thead th', '.wh-empty',
    '.wh-menu-list', '.context-menu', '.led-pager', '.led-fold',
    '.elos-acc-modal', '.elos-acc-form-group', '.elos-acc-th.sortable',
    '.fa-modal', '.fa-field', '.wh-card', '.color-picker-wrapper',
    '.tw-card', '.tw-modal-box', '.tw-field', '.sc-row', '.rp-tabs',
    '.st-table', '.st-modal', '.st-float-item', '.st-badge-progress',
    '.counting-view', '.titlebar', '.toast.success', '.toast.error',
    '.wh-skeleton', '.st-spinner']) {
    assert.ok(CSS.includes(sel), `سطح صفحة بلا تنسيق: ${sel}`);
  }
  assert.ok(FULL_SHELL_CSS.includes('temo-rp-route-on #page-container'),
    'تقييد محتوى الصفحة بمساراتنا');
});
