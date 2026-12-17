'use strict';
/** إعادة تصميم batches 4-5: طبقة عرض مملوكة تُحقن في شاشات
 *  العملاء/الأقساط/الموردين/المشتريات (ومرتجعاتها/تحصيلها) وفي الشِل
 *  حيث لا تعمل إلا ومسار منها نشط. بلا مساس بمعرّف أو معالج أو صلاحية
 *  أو مال أو IPC أو API. ملفات البائع على القرص لا تُلمس. */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const {
  PAGE_IDS, MODAL_IDS, DYNAMIC_MODAL_IDS, SHELL_ROUTES, PAGE_FILES, CSS, SHELL_CSS,
} = require('../src/owned-ui/parties/parties-redesign');

const PAGES = {
  clients: 'src/renderer/clients.html',
  installments: 'src/renderer/installments.html',
  suppliers: 'src/renderer/suppliers.html',
  purchases: 'src/renderer/purchases.html',
  'purchases-general': 'src/renderer/purchases-general.html',
  'item-purchases': 'src/renderer/item-purchases.html',
  debts: 'src/renderer/pages/debts.html',
};
const idsOf = (html) => Array.from(html.matchAll(/\bid="([^"]+)"/g))
  .map((m) => m[1]).filter((id) => !id.includes('${'));

test('parties-redesign: الحقن في الشاشات الست والشِل فقط وملفها في القائمة المسموحة', () => {
  const main = read('src/main/main.js');
  assert.ok(main.includes("'parties-redesign.js': 'parties'"), 'allowlist');
  const tag = '<script src="app://elos/__owned/parties-redesign.js"></script>';
  assert.strictEqual(main.split(tag).length - 1, 2, 'وسما حقن فقط: شِل + شاشات');
  const appBlock = main.slice(
    main.indexOf("if (rel === '/app.html')"),
    main.indexOf("if (rel === '/pos.html')")
  );
  assert.ok(appBlock.includes(tag), 'الحقن داخل كتلة app.html');
  assert.ok(appBlock.includes('__owned/pos-redesign.js'), 'حقن POS باقٍ');
  assert.ok(appBlock.includes('__owned/ui-guard.js'), 'حقن الحارس باقٍ');
  const pageBlock = main.slice(
    main.indexOf("'/clients.html', '/installments.html'"),
    main.indexOf("if (rel === '/license.html')")
  );
  for (const f of PAGE_FILES) assert.ok(pageBlock.includes(`'/${f}'`), `صفحة مفقودة من الحقن: ${f}`);
  assert.ok(pageBlock.includes(tag), 'وسم الحقن داخل كتلة الشاشات');
  assert.ok(pageBlock.includes('fixVendorRuntime(scrubBrand('),
    'تطهير الهوية وإصلاحات التشغيل باقية قبل الحقن');
  assert.ok(pageBlock.includes("lastIndexOf('</body>')"),
    'الحقن قبل آخر </body> — clients.html فيه </body> داخل قالب طباعة');
  for (const other of ['login', 'pos']) {
    const block = main.slice(
      main.indexOf(`if (rel === '/${other}.html')`),
      main.indexOf("if (rel === '/license.html')")
    );
    assert.ok(!block.slice(0, block.indexOf('return new Response')).includes(tag),
      `لا حقن parties في ${other}`);
  }
});

test('parties-redesign: تكافؤ المعرّفات — 537 شاشة + 25 مديونيات بنفس الترتيب', () => {
  let total = 0;
  for (const [page, rel] of Object.entries(PAGES)) {
    const ids = idsOf(read(rel));
    assert.deepStrictEqual(ids, PAGE_IDS[page], `معرّفات ${page}`);
    assert.strictEqual(new Set(ids).size, ids.length, `تكرار معرّف في ${page}`);
    total += ids.length;
  }
  assert.strictEqual(total, 562);
  assert.deepStrictEqual(
    Object.fromEntries(Object.entries(PAGE_IDS).map(([k, v]) => [k, v.length])),
    {
      clients: 129, installments: 120, suppliers: 65, purchases: 38,
      'purchases-general': 23, 'item-purchases': 162, debts: 25,
    }
  );
  // المودالات الثابتة والديناميكية كلها مجرودة
  for (const [page, modals] of Object.entries(MODAL_IDS)) {
    for (const id of modals) assert.ok(PAGE_IDS[page].includes(id), `مودال مفقود ${page}:${id}`);
  }
  assert.strictEqual(Object.values(MODAL_IDS).flat().length, 29);
  assert.strictEqual(Object.values(DYNAMIC_MODAL_IDS).flat().length, 11);
  // مسارات الشِل الثمانية كما هي في راوتر البائع
  assert.deepStrictEqual(SHELL_ROUTES, [
    'clients', 'installments', 'debts', 'suppliers', 'purchases',
    'purchases-general', 'accessory-purchases', 'repair-parts-purchases',
  ]);
  const app = read('src/renderer/spa/app.js');
  for (const route of SHELL_ROUTES) {
    assert.ok(app.includes(`'${route}': {`), `مسار غير موجود عند البائع: ${route}`);
  }
});

test('parties-redesign: أعداد العناصر والمعالجات والصلاحيات كما هي', () => {
  const counts = {
    clients: { button: 76, input: 29, select: 7, textarea: 1, onclick: 82, onchange: 5, oninput: 0, onsubmit: 2, permission: 3 },
    installments: { button: 47, input: 37, select: 8, textarea: 1, onclick: 40, onchange: 9, oninput: 13, onsubmit: 0, permission: 0 },
    suppliers: { button: 36, input: 23, select: 3, textarea: 1, onclick: 38, onchange: 4, oninput: 2, onsubmit: 4, permission: 0 },
    purchases: { button: 15, input: 3, select: 3, textarea: 0, onclick: 15, onchange: 0, oninput: 0, onsubmit: 0, permission: 0 },
    'purchases-general': { button: 9, input: 3, select: 2, textarea: 0, onclick: 7, onchange: 0, oninput: 0, onsubmit: 0, permission: 0 },
    'item-purchases': { button: 30, input: 52, select: 13, textarea: 0, onclick: 28, onchange: 18, oninput: 8, onsubmit: 3, permission: 0 },
  };
  for (const [page, c] of Object.entries(counts)) {
    const html = read(PAGES[page]);
    const n = (re) => (html.match(re) || []).length;
    assert.strictEqual(n(/<button/g), c.button, `${page} أزرار`);
    assert.strictEqual(n(/<input/g), c.input, `${page} حقول`);
    assert.strictEqual(n(/<select/g), c.select, `${page} قوائم`);
    assert.strictEqual(n(/<textarea/g), c.textarea, `${page} مناطق نص`);
    assert.strictEqual(n(/onclick=/g), c.onclick, `${page} onclick`);
    assert.strictEqual(n(/onchange=/g), c.onchange, `${page} onchange`);
    assert.strictEqual(n(/oninput=/g), c.oninput, `${page} oninput`);
    assert.strictEqual(n(/onsubmit=/g), c.onsubmit, `${page} onsubmit`);
    assert.strictEqual(n(/data-permission=/g), c.permission, `${page} صلاحيات`);
  }
  // معالجات التحصيل/المرتجع/الدفع الجوهرية باقية بأسمائها
  const clients = read(PAGES.clients);
  for (const fn of ['openAddModal()', 'openPaymentModal(', 'closePayoutModal()',
    'openStatementModal(', 'openManualEntryModal()', "openCashEntryModal('receipt')",
    'openClientsImportModal()']) {
    assert.ok(clients.includes(fn), `معالج عملاء مفقود: ${fn}`);
  }
  const inst = read(PAGES.installments);
  for (const fn of ["switchTab('due')", "switchTab('new')", 'submitContract()',
    'confirmPay()', 'confirmSettle()', 'saveNewClient()', 'saveEditContract()']) {
    assert.ok(inst.includes(fn), `معالج أقساط مفقود: ${fn}`);
  }
  const sup = read(PAGES.suppliers);
  for (const fn of ['openAddModal()', 'saveSupplier(event)', 'openSuppliersImportModal()',
    "openSupplierCashEntryModal('receipt')", 'openSupplierManualEntryModal()']) {
    assert.ok(sup.includes(fn), `معالج موردين مفقود: ${fn}`);
  }
  assert.ok(read(PAGES.purchases).includes('openReturnSelectionModal()'), 'مرتجع أجهزة');
  assert.ok(read(PAGES['item-purchases']).includes('openReturnModal()'), 'مرتجع أصناف');
  assert.ok(read(PAGES['item-purchases']).includes('openInvoiceModal()'), 'فاتورة توريد');
});

test('parties-redesign: الطبقة لا تمس منطقًا أو صلاحية أو صوتًا أو تخزينًا', () => {
  const overlay = read('src/owned-ui/parties/parties-redesign.js');
  for (const banned of [
    'fetch(', 'XMLHttpRequest', 'ipcRenderer', 'authBridge', 'printBridge',
    'localStorage', 'sessionStorage', 'removeChild', 'replaceChild',
    'replaceWith', 'outerHTML', ".id =", "setAttribute('id'",
    'data-permission', 'style.display', 'SoundFX.', 'showToast(',
    'AudioContext', 'new Audio', '.mp3', '.wav',
    'window.openAddModal', 'window.confirmPay', 'window.openReturnModal',
  ]) {
    assert.ok(!overlay.includes(banned), `ممنوع في طبقة العرض: ${banned}`);
  }
  const listeners = Array.from(
    overlay.matchAll(/addEventListener\('([^']+)'/g)
  ).map((m) => m[1]);
  assert.deepStrictEqual(listeners, ['DOMContentLoaded']);
  assert.ok(overlay.includes("SHELL_ROUTES.includes(route)"),
    'شرط تفعيل الشِل هو مسارات الدفعتين');
  assert.ok(overlay.includes("classList.toggle('temo-parties-shell', on)"),
    'كلاس الشِل يُرفع عند مغادرة المسارات');
  // لا قاعدة display على حاويات المودال/التبويبات — الإظهار والإخفاء للبائع
  for (const sel of ['.modal{', '.modal-overlay{', '.inst-modal{', '.tab-content{']) {
    const rule = CSS.split(sel)[1] || '';
    assert.ok(!rule.slice(0, rule.indexOf('}')).includes('display'),
      `قاعدة display خطرة على ${sel}`);
  }
});

test('parties-redesign: هوية تيمو وخطوط محلية وحركة مخفّضة بلا شبكة', () => {
  for (const token of ['#0a2e2a', '#f6f2ea', '#d7a13c', 'Noto Kufi Arabic',
    'prefers-reduced-motion', ':focus-visible', ':disabled',
    'app://elos/assets/fonts/tajawal-arabic-']) {
    assert.ok(CSS.includes(token), `توكن تصميم مفقود: ${token}`);
    assert.ok(SHELL_CSS.includes(token), `توكن شِل مفقود: ${token}`);
  }
  assert.ok(!/url\(\s*['"]?https?:/.test(CSS + SHELL_CSS), 'لا أصول من الشبكة');
  // أسطح الدفعتين: هيدر/KPI/بحث/فلاتر/جدول/ترقيم/مودال/تحصيل/مرتجع/فارغ/تنبيه
  for (const sel of ['.wh-head', '.inst-head', '.tp-title-icon', '.btn-primary',
    '.kpi-strip', '.kpi-chip--overdue', '.actions-bar', '.wh-toolbar',
    '.filter-btn.active', '.led-tab.is-active', '.form-control', '.wh-table th',
    '.page-btn.active', '.modal-content', '.inst-modal-box', '.pg-modal',
    '.modal-header', '.due-row', '.pay-btn', '.inst-progress-fill',
    '.return-item', '.bulk-device-card', '.empty-state', '.toast',
    '.summary-total', '.radio-option:has(input:checked)']) {
    assert.ok(CSS.includes(sel), `سطح بلا تنسيق: ${sel}`);
  }
  // الشِل: شريط أيمن/أقسام منسدلة/نشط/مستخدم/هيدر/مديونيات
  for (const sel of ['html.temo-parties-shell .bottom-dock',
    'html.temo-parties-shell .main-content', '.nav-dropdown-menu',
    '.nav-item.active', '.dock-user', '.top-header',
    'html.temo-parties-shell .dbt-card', '#dbtModalBox',
    '[data-tp-route="clients"]', '[data-tp-route="suppliers"]']) {
    assert.ok(SHELL_CSS.includes(sel), `سطح شِل بلا تنسيق: ${sel}`);
  }
  // كل قواعد الشِل مقيدة بكلاس الدفعتين — لا تسرّب لبقية الشاشات
  const shellRules = SHELL_CSS.split('}').filter((r) => r.includes('{'));
  for (const rule of shellRules) {
    const head = rule.split('{')[0];
    if (head.includes('@font-face') || head.includes('@media')
      || head.includes('@keyframes')) continue;
    assert.ok(head.includes('temo-parties'),
      `قاعدة شِل غير مقيدة: ${head.trim().slice(0, 80)}`);
  }
  const pageRules = CSS.split('}').filter((r) => r.includes('{'));
  for (const rule of pageRules) {
    const head = rule.split('{')[0];
    if (head.includes('@font-face') || head.includes('@media')
      || head.includes('@keyframes')) continue;
    assert.ok(head.includes('temo-parties-redesign'),
      `قاعدة صفحة غير مقيدة: ${head.trim().slice(0, 80)}`);
  }
});
