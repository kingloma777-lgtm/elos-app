'use strict';
/** إعادة تصميم دفعات 8–10: طبقة عرض مملوكة تُحقن في الشِل (مشروطة
 *  بمسارات التقارير/الموظفين/المستخدمين/الفروع/تحويلاتها) وفي صفحات
 *  reports/employees/users/pricing-margin، تلبس نفس عناصر البائع هوية
 *  تيمو. بلا مساس بمعرّف أو معالج أو صلاحية أو مال أو IPC أو API.
 *  ملفات البائع على القرص لا تُلمس. */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const {
  ROUTES, REPORT_TABS, EMPLOYEE_TABS, USER_TABS,
  REPORT_IDS, EMPLOYEE_IDS, USER_IDS, BRANCH_IDS, TRANSFER_IDS, PRICING_IDS,
  MODAL_IDS, DYNAMIC_MODAL_IDS, CSS, SHELL_CSS,
} = require('../src/owned-ui/admin/admin-redesign');

const idsOf = (rel) => Array.from(
  read(rel).matchAll(/\bid="([^"]+)"/g)
).map((m) => m[1]);
const count = (s, re) => (s.match(re) || []).length;

test('admin-redesign: الحقن في الشِل وصفحات الدفعات الأربع فقط', () => {
  const main = read('src/main/main.js');
  assert.ok(main.includes("'admin-redesign.js': 'admin'"), 'allowlist');
  const tag = '<script src="app://elos/__owned/admin-redesign.js"></script>';
  assert.strictEqual(main.split(tag).length - 1, 2, 'وسما حقن فقط: شِل + صفحات');
  const appBlock = main.slice(
    main.indexOf("if (rel === '/app.html')"),
    main.indexOf("if (rel === '/pos.html')")
  );
  assert.ok(appBlock.includes(tag), 'الحقن داخل كتلة app.html');
  assert.ok(appBlock.includes('__owned/pos-redesign.js'), 'حقن POS باقٍ');
  assert.ok(appBlock.includes('__owned/ui-guard.js'), 'حقن الحارس باقٍ');
  const pagesBlock = main.slice(main.indexOf("rel === '/reports.html'"));
  for (const rel of ['/reports.html', '/employees.html', '/users.html',
    '/pricing-margin-report.html']) {
    assert.ok(pagesBlock.includes(`'${rel}'`), `صفحة بلا حقن: ${rel}`);
  }
  assert.ok(pagesBlock.includes(tag), 'وسم الصفحات داخل كتلتها');
  assert.ok(pagesBlock.includes('fixVendorRuntime(scrubBrand('),
    'تطهير الهوية وإصلاحات التشغيل باقية قبل الحقن');
  const loginBlock = main.slice(
    main.indexOf("if (rel === '/login.html')"),
    main.indexOf("if (rel === '/license.html')")
  );
  assert.ok(!loginBlock.includes(tag), 'لا حقن إداري في شاشة الدخول');
  const posBlock = main.slice(
    main.indexOf("if (rel === '/pos.html')"),
    main.indexOf("if (rel === '/login.html')")
  );
  assert.ok(!posBlock.includes(tag), 'لا حقن إداري في نقطة البيع');
  assert.deepStrictEqual(ROUTES,
    ['reports', 'employees', 'users', 'branches', 'branch-transfers']);
});

test('admin-redesign: تكافؤ التقارير — 442 معرّفًا و22 تبويبًا بنفس الترتيب', () => {
  const html = read('src/renderer/reports.html');
  assert.deepStrictEqual(idsOf('src/renderer/reports.html'), REPORT_IDS);
  assert.strictEqual(new Set(REPORT_IDS).size, 442);
  assert.deepStrictEqual(
    Array.from(html.matchAll(/data-tab="([^"]+)"/g)).map((m) => m[1]),
    REPORT_TABS
  );
  assert.strictEqual(REPORT_TABS.length, 22);
  assert.strictEqual(count(html, /<button/g), 99, 'أزرار التقارير');
  assert.strictEqual(count(html, /<input/g), 39, 'حقول التقارير');
  assert.strictEqual(count(html, /<select/g), 29, 'قوائم التقارير');
  assert.strictEqual(count(html, /<textarea/g), 1, 'مناطق نص التقارير');
  assert.strictEqual(count(html, /<table/g), 37, 'جداول التقارير');
  const types = {};
  for (const m of html.matchAll(/<input[^>]*type="([^"]+)"/g)) {
    types[m[1]] = (types[m[1]] || 0) + 1;
  }
  assert.deepStrictEqual(types,
    { search: 1, date: 23, text: 5, month: 2, number: 8 });
  assert.deepStrictEqual(idsOf('src/renderer/pricing-margin-report.html'),
    PRICING_IDS);
  assert.strictEqual(count(read('src/renderer/pricing-margin-report.html'),
    /<button/g), 6, 'أزرار الهامش');
});

test('admin-redesign: تكافؤ الموظفين والمستخدمين — معرّفات وتبويبات وعناصر', () => {
  const emp = read('src/renderer/employees.html');
  assert.deepStrictEqual(idsOf('src/renderer/employees.html'), EMPLOYEE_IDS);
  assert.strictEqual(new Set(EMPLOYEE_IDS).size, 193);
  assert.deepStrictEqual(
    Array.from(emp.matchAll(/data-tab="([^"]+)"/g)).map((m) => m[1]),
    EMPLOYEE_TABS
  );
  assert.strictEqual(count(emp, /<button/g), 50, 'أزرار الموظفين');
  assert.strictEqual(count(emp, /<input/g), 67, 'حقول الموظفين');
  assert.strictEqual(count(emp, /<select/g), 31, 'قوائم الموظفين');
  assert.strictEqual(count(emp, /<textarea/g), 7, 'مناطق نص الموظفين');
  assert.strictEqual(count(emp, /<form/g), 8, 'نماذج الموظفين');

  const users = read('src/renderer/users.html');
  assert.deepStrictEqual(idsOf('src/renderer/users.html'), USER_IDS);
  assert.strictEqual(new Set(USER_IDS).size, 50);
  assert.deepStrictEqual(
    Array.from(users.matchAll(/data-tab="([^"]+)"/g)).map((m) => m[1]),
    USER_TABS
  );
  assert.strictEqual(count(users, /<button/g), 18, 'أزرار المستخدمين');
  assert.strictEqual(count(users, /<input/g), 11, 'حقول المستخدمين');
  assert.strictEqual(count(users, /<select/g), 9, 'قوائم المستخدمين');
  // أسطح الصلاحيات كما هي: صفحات/موارد/قدرات/قوالب/نشاط/جلسات
  for (const id of ['permPages', 'permResources', 'permCapabilities',
    'permHomePage', 'permissionsTableBody', 'activityList', 'sessionsBody',
    'workBranch', 'linkedEmployee']) {
    assert.ok(USER_IDS.includes(id), `سطح صلاحيات مفقود: ${id}`);
  }
});

test('admin-redesign: تكافؤ الفروع والتحويلات — معرّفات ومودالات وعناصر', () => {
  const branches = read('src/renderer/pages/branches.html');
  const staticBranchIds = idsOf('src/renderer/pages/branches.html')
    .filter((id) => !id.includes('${'));
  assert.deepStrictEqual(staticBranchIds, BRANCH_IDS);
  assert.strictEqual(BRANCH_IDS.length, 57);
  assert.strictEqual(count(branches, /<button/g), 23, 'أزرار الفروع');
  assert.strictEqual(count(branches, /<input/g), 10, 'حقول الفروع');
  assert.strictEqual(count(branches, /<textarea/g), 1, 'مناطق نص الفروع');
  assert.strictEqual(count(branches, /admin-only/g) > 0, true,
    'بوابات admin-only باقية');

  const transfers = read('src/renderer/pages/branch-transfers.html');
  assert.deepStrictEqual(idsOf('src/renderer/pages/branch-transfers.html'),
    TRANSFER_IDS);
  assert.strictEqual(TRANSFER_IDS.length, 41);
  assert.strictEqual(count(transfers, /<button/g), 13, 'أزرار التحويلات');
  assert.strictEqual(count(transfers, /<input/g), 5, 'حقول التحويلات');
  assert.strictEqual(count(transfers, /<select/g), 5, 'قوائم التحويلات');

  const all = new Set([...REPORT_IDS, ...EMPLOYEE_IDS, ...USER_IDS,
    ...BRANCH_IDS, ...TRANSFER_IDS]);
  for (const id of MODAL_IDS) assert.ok(all.has(id), `مودال مفقود: ${id}`);
  assert.strictEqual(MODAL_IDS.length, 27);
  assert.strictEqual(DYNAMIC_MODAL_IDS.length, 7);
  const empJs = read('src/renderer/employees.js');
  for (const id of DYNAMIC_MODAL_IDS) {
    assert.ok(empJs.includes(id), `مودال ديناميكي مفقود من مصدره: ${id}`);
  }
});

test('admin-redesign: المعالجات باقية والطبقة لا تمس منطقًا أو صلاحية أو صوتًا', () => {
  const reports = read('src/renderer/reports.html');
  assert.strictEqual(count(reports, /onclick=/g), 123, 'onclick تقارير');
  assert.strictEqual(count(reports, /onchange=/g), 53, 'onchange تقارير');
  assert.strictEqual(count(reports, /oninput=/g), 12, 'oninput تقارير');
  const emp = read('src/renderer/employees.html');
  assert.strictEqual(count(emp, /onclick=/g), 55, 'onclick موظفون');
  assert.strictEqual(count(emp, /onsubmit=/g), 8, 'onsubmit موظفون');
  const users = read('src/renderer/users.html');
  assert.strictEqual(count(users, /onclick=/g), 21, 'onclick مستخدمون');
  for (const fn of [
    "switchTab('dashboard')", 'loadAllReports()', 'exportSalesReport()',
    'openEmployeeModal()', 'handleEmployeeSubmit(event)', 'openSalaryModal()',
    'openUserModal()', "switchTab('permissions')", 'confirmDelete()',
    'confirmResetPassword()', 'terminateAllSessions()',
  ]) {
    assert.ok((reports + emp + users).includes(fn), `معالج مفقود: ${fn}`);
  }
  const branches = read('src/renderer/pages/branches.html');
  const transfers = read('src/renderer/pages/branch-transfers.html');
  assert.ok(branches.includes('window.init_branches'), 'مبادر الفروع باقٍ');
  assert.ok(transfers.includes("window['init_branch-transfers']"),
    'مبادر التحويلات باقٍ');

  const overlay = read('src/owned-ui/admin/admin-redesign.js');
  for (const banned of [
    'fetch(', 'XMLHttpRequest', 'ipcRenderer', 'authBridge', 'printBridge',
    'localStorage', 'sessionStorage', 'removeChild', 'replaceChild',
    'replaceWith', 'outerHTML', '.id =', "setAttribute('id'",
    'data-permission', 'style.display', 'SoundFX', 'AudioContext',
    'new Audio', '.mp3', '.wav', 'window.switchTab', 'window.openEmployeeModal',
    'window.openUserModal', 'currentUser', 'elos-db://',
  ]) {
    assert.ok(!overlay.includes(banned), `ممنوع في طبقة العرض: ${banned}`);
  }
  const listeners = Array.from(
    overlay.matchAll(/addEventListener\('([^']+)'/g)
  ).map((m) => m[1]);
  assert.deepStrictEqual(listeners, ['DOMContentLoaded']);
  assert.ok(overlay.includes('ROUTES.indexOf(route) !== -1'),
    'شرط تفعيل الشِل هو مسارات الدفعات');
  assert.ok(overlay.includes("classList.toggle('temo-admin-shell', onAdmin)"),
    'كلاس الشِل يُرفع عند مغادرة المسارات');
});

test('admin-redesign: هوية تيمو وخطوط محلية وحركة مخفّضة بلا شبكة', () => {
  for (const token of ['#0a2e2a', '#f6f2ea', '#d7a13c', 'Noto Kufi Arabic',
    'prefers-reduced-motion', ':focus-visible', ':disabled',
    'app://elos/assets/fonts/tajawal-arabic-']) {
    assert.ok(CSS.includes(token), `توكن تصميم مفقود: ${token}`);
    assert.ok(SHELL_CSS.includes(token), `توكن شِل مفقود: ${token}`);
  }
  assert.ok(!/url\(\s*['"]?https?:/.test(CSS + SHELL_CSS), 'لا أصول من الشبكة');
  // أسطح الصفحات: ترويسة/مؤشرات/تبويبات/فلاتر/جداول/كروت/مودالات/إشعارات
  for (const sel of ['.wh-head', '.kpi-chip', '.tab.active', '.section-header',
    '.filters', '.wh-table th', '.btn-primary', '.badge-success',
    '.empty-state', '.info-card', '.chart-card', '.summary-box',
    '.reports-sidebar', '.reports-nav-item.active', '.reports-search',
    '.employee-profile', '.profile-sidebar', '#permPages label',
    '#permResources th', '.activity-item', '.modal-content', '.modal-header',
    '#adminAuthOverlay', '.toast', '.wh-menu-item--danger',
    '.employees-pager', 'html.temo-admin-pricing .sumcard']) {
    assert.ok(CSS.includes(sel), `سطح صفحة بلا تنسيق: ${sel}`);
  }
  // الشِل والفروع: شريط أيمن/أقسام منسدلة/نشط/مستخدم/هيدر/فروع/تحويلات
  for (const sel of ['html.temo-admin-shell .bottom-dock',
    'html.temo-admin-shell .main-content', '.nav-dropdown-menu',
    '.nav-item.active', '.dock-user', '.top-header',
    '.branches-header', '.current-branch-card', '.sync-card',
    '.branches-panel', '.branches-modal-card', '#joinCodeValue',
    '.branches-notice', '.branches-restart-lock', '.bxf-panel',
    '.bxf-item', '.bxf-card', '.bxf-note', 'body.fullscreen-mode .bottom-dock']) {
    assert.ok(SHELL_CSS.includes(sel), `سطح شِل/فروع بلا تنسيق: ${sel}`);
  }
  // كل قواعد الشِل مقيدة بكلاس الدفعات — لا تسرّب لبقية الشاشات
  for (const rule of SHELL_CSS.split('}').filter((r) => r.includes('{'))) {
    const head = rule.split('{')[0];
    if (head.includes('@font-face') || head.includes('@media')
      || head.includes('@keyframes') || /^\s*(from|to)\s*$/.test(head)) continue;
    assert.ok(head.includes('temo-admin-shell'),
      `قاعدة شِل غير مقيدة: ${head.trim().slice(0, 80)}`);
  }
  for (const rule of CSS.split('}').filter((r) => r.includes('{'))) {
    const head = rule.split('{')[0];
    if (head.includes('@font-face') || head.includes('@media')
      || head.includes('@keyframes') || /^\s*(from|to)\s*$/.test(head)) continue;
    assert.ok(head.includes('temo-admin-'),
      `قاعدة صفحة غير مقيدة: ${head.trim().slice(0, 80)}`);
  }
});
