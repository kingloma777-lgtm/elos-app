'use strict';
/** إعادة تصميم الشاشات المتبقية + الشِل المشترك: طبقة عرض مملوكة تُحقن
 *  في app.html والصفحات المستقلة المتبقية فقط، تُلبس نفس عناصر البائع
 *  هوية تيمو. محتوى الصفحة مقيد بمسارات blacklist/reminders/partners/
 *  debts/marketing/shortages — لا dashboard/inventory/clients/suppliers/
 *  repairs/safe/reports/employees/branches/settings/store.
 *  بلا مساس بمعرّف أو معالج أو صلاحية أو مال أو IPC أو API أو صوت.
 *  ملفات البائع على القرص لا تُلمس. */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const { INVENTORY, ROUTES, CSS, FULL_SHELL_CSS } =
  require('../src/owned-ui/remaining/remaining-redesign');

const FILES = {
  FIRST_SETUP_IDS: 'src/renderer/first-setup.html',
  LICENSE_IDS: 'src/renderer/license.html',
  NETWORK_IDS: 'src/renderer/network-setup.html',
  HELP_IDS: 'src/renderer/help.html',
  ARCHIVE_IDS: 'src/renderer/archive.html',
  ALREADY_IDS: 'src/renderer/already-running.html',
  BLACKLIST_IDS: 'src/renderer/pages/blacklist.html',
  REMINDERS_IDS: 'src/renderer/pages/reminders.html',
  PARTNERS_IDS: 'src/renderer/pages/partners.html',
  DEBTS_IDS: 'src/renderer/pages/debts.html',
  MARKETING_IDS: 'src/renderer/pages/marketing.html',
  SHORTAGES_IDS: 'src/renderer/pages/shortages.html',
  SHELL_IDS: 'src/renderer/app.html',
};
// أزرار/حقول/قوائم/نصوص/onclick كما في ملفات البائع — لا أُضيف ولا حُذف
const COUNTS = {
  FIRST_SETUP_IDS: [7, 28, 1, 0, 6], LICENSE_IDS: [28, 10, 0, 1, 31],
  NETWORK_IDS: [5, 4, 0, 0, 10], HELP_IDS: [18, 1, 0, 0, 7],
  ARCHIVE_IDS: [4, 1, 0, 0, 6], ALREADY_IDS: [1, 0, 0, 0, 0],
  BLACKLIST_IDS: [8, 7, 1, 1, 7], REMINDERS_IDS: [16, 5, 4, 2, 28],
  PARTNERS_IDS: [31, 27, 2, 3, 37], DEBTS_IDS: [10, 5, 1, 0, 12],
  MARKETING_IDS: [12, 5, 1, 1, 14], SHORTAGES_IDS: [22, 9, 5, 1, 20],
  SHELL_IDS: [19, 0, 1, 0, 16],
};

test('remaining-redesign: الحقن في الشِل والصفحات المتبقية فقط', () => {
  const main = read('src/main/main.js');
  assert.ok(main.includes("'remaining-redesign.js': 'remaining'"), 'allowlist');
  const tag = '<script src="app://elos/__owned/remaining-redesign.js"></script>';
  // شِل + license + كتلة الصفحات المستقلة (وسم واحد لقائمتها)
  assert.strictEqual(main.split(tag).length - 1, 3, 'ثلاثة وسوم حقن');
  const appBlock = main.slice(
    main.indexOf("if (rel === '/app.html')"),
    main.indexOf("if (rel === '/pos.html')")
  );
  assert.ok(appBlock.includes(tag), 'الحقن داخل كتلة app.html');
  assert.ok(appBlock.indexOf(tag) < appBlock.indexOf('pos-redesign.js'),
    'قبل POS حتى يغلب شكله المشروط أثناء مساره');
  assert.ok(appBlock.includes('__owned/ui-guard.js'), 'حقن الحارس باقٍ');
  assert.ok(appBlock.includes('__owned/badge.js'), 'حقن الشارة باقٍ');
  const loginBlock = main.slice(
    main.indexOf("if (rel === '/login.html')"),
    main.indexOf("if (rel === '/license.html')")
  );
  assert.ok(!loginBlock.includes(tag), 'لا حقن في شاشة الدخول');
  const licenseBlock = main.slice(
    main.indexOf("if (rel === '/license.html')"),
    main.indexOf("'/first-setup.html'")
  );
  assert.ok(licenseBlock.includes(tag), 'الحقن داخل كتلة license');
  assert.ok(licenseBlock.includes('allowLocalScheme'), 'سياسة الترخيص باقية');
  for (const page of ['/first-setup.html', '/network-setup.html', '/help.html',
    '/archive.html', '/already-running.html', '/blacklist.html']) {
    assert.ok(main.includes(`'${page}'`), `صفحة مستقلة مفقودة: ${page}`);
  }
  // لا حقن في شاشات batches أخرى: صفحاتها موجودة في main بعد دمج
  // الدفعات، لكن وسم remaining لا يظهر إلا في مواضعه الثلاثة أعلاه
  // (شِل + license + كتلة الصفحات المستقلة) — العدد ٣ هو البرهان.
  for (const page of ['/settings.html', '/inventory.html', '/clients.html',
    '/suppliers.html', '/repairs.html', '/safe.html', '/reports.html',
    '/employees.html', '/users.html', '/scanner-settings.html']) {
    const at = main.indexOf(`'${page}'`);
    assert.ok(at >= 0, `صفحة دفعة أخرى مفقودة: ${page}`);
    const block = main.slice(at, main.indexOf('return new Response', at));
    assert.ok(!block.includes(tag), `حقن متداخل ممنوع: ${page}`);
  }
});

test('remaining-redesign: تكافؤ العناصر — 442 معرّفًا بنفس الترتيب', () => {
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
  assert.strictEqual(total, 442);
  assert.deepStrictEqual(ROUTES,
    ['blacklist', 'reminders', 'partners', 'debts', 'marketing', 'shortages']);
});

test('remaining-redesign: الطبقة لا تمس منطقًا أو صلاحية أو صوتًا أو شبكة', () => {
  const overlay = read('src/owned-ui/remaining/remaining-redesign.js');
  for (const banned of [
    'fetch(', 'XMLHttpRequest', 'ipcRenderer', 'authBridge', 'printBridge',
    'localStorage', 'sessionStorage', 'removeChild', 'replaceChild',
    'replaceWith', 'outerHTML', ".id =", "setAttribute('id'",
    'data-permission', 'style.display', 'SoundFX', 'AudioContext',
    'new Audio', '.mp3', '.wav', 'window.openAddModal', 'preventDefault',
  ]) {
    assert.ok(!overlay.includes(banned), `ممنوع في طبقة العرض: ${banned}`);
  }
  const listeners = Array.from(
    overlay.matchAll(/addEventListener\('([^']+)'/g)
  ).map((m) => m[1]);
  assert.deepStrictEqual(listeners, ['DOMContentLoaded'],
    'المستمع الوحيد جاهزية المستند');
  assert.ok(overlay.includes('MutationObserver'), 'مراقبة تنقّل الشِل فقط');
  assert.ok(overlay.includes("classList.toggle('temo-route-on', ROUTES.includes(route))"),
    'محتوى الصفحة لمساراتنا فقط');
  assert.ok(!/url\(\s*['"]?https?:/.test(CSS + FULL_SHELL_CSS), 'لا أصول من الشبكة');
});

test('remaining-redesign: هوية تيمو وخطوط محلية وحركة مخفّضة', () => {
  for (const token of ['#0a2e2a', '#f6f2ea', '#d7a13c', 'Noto Kufi Arabic',
    'prefers-reduced-motion', ':focus-visible', ':disabled',
    'app://elos/assets/fonts/tajawal-arabic-', '[data-theme="dark"]']) {
    assert.ok(CSS.includes(token), `توكن مفقود: ${token}`);
    assert.ok(FULL_SHELL_CSS.includes(token), `توكن شِل مفقود: ${token}`);
  }
});

test('remaining-redesign: أسطح الشِل والمشترك والصفحات كلها منسّقة', () => {
  for (const sel of ['.bottom-dock', '.nav-dropdown-menu', '.nav-item.active',
    '.dock-user', '.top-header', '.app-footer', '.logout-modal',
    '.page-loader', '.loader-spinner', 'body.fullscreen-mode .bottom-dock']) {
    assert.ok(FULL_SHELL_CSS.includes(sel), `سطح شِل بلا تنسيق: ${sel}`);
  }
  for (const sel of ['.toast.success', '.toast.error', '.toast.warning',
    '.toast-progress', '.elos-modal-box', '.elos-modal-btn-danger',
    '.search-container', '.search-result-item.selected', '.qn-modal',
    '.shortcuts-container', '.skeleton', '.spinner', 'kbd', '.onboarding-tooltip']) {
    assert.ok(CSS.includes(sel), `مكوّن مشترك بلا تنسيق: ${sel}`);
    assert.ok(FULL_SHELL_CSS.includes(sel), `مكوّن مشترك بلا تنسيق في الشِل: ${sel}`);
  }
  for (const sel of ['.wizard-card', '.option-card.selected', '.step-item.active',
    '.summary-card', '.path-card', '.mode-card.selected', '.pin-block',
    '.help-section', '.faq-item', '.device-card', '.archive-modal',
    '.context-menu', '.dialog', '.stat-card', '.header-card',
    '.calendar-day.today', '.partnership-type-btn.active', '.dbt-banner',
    '.mk-wa-banner', '.mk-preview', '.sh-tab.active', '.empty-state',
    '.modal-content', 'thead th', '.status-active', '.wh-menu-list']) {
    assert.ok(CSS.includes(sel), `سطح صفحة بلا تنسيق: ${sel}`);
  }
  // قواعد محتوى الصفحة في الشِل مقيدة بمساراتنا عبر temo-route-on
  assert.ok(FULL_SHELL_CSS.includes('temo-route-on #page-container'),
    'تقييد محتوى الصفحة بمساراتنا');
});
