'use strict';
/** إعادة تصميم الصيانة والخزنة/الحسابات (دفعتا 6-7): طبقة عرض مملوكة
 *  تُحقن في صفحاتها الست والشِل، تُلبس نفس عناصر البائع هوية تيمو —
 *  وفي الشِل لا تعمل إلا ومسار إحدى الست نشط. بلا مساس بمعرّف أو
 *  معالج أو صلاحية أو مال أو IPC أو API. ملفات البائع لا تُلمس. */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const {
  ROUTES, PAGE_IDS, MODAL_IDS, CSS, SHELL_CSS,
} = require('../src/owned-ui/maintenance-finance/maintenance-finance-redesign');

const COUNTS = {
  repairs: { ids: 442, button: 121, input: 59, select: 19, textarea: 10, onclick: 53, onchange: 7, oninput: 7 },
  'repair-parts': { ids: 127, button: 42, input: 33, select: 7, textarea: 3, onclick: 36, onchange: 5, oninput: 0 },
  'repair-parts-sales': { ids: 41, button: 12, input: 3, select: 4, textarea: 0, onclick: 6, onchange: 0, oninput: 0 },
  safe: { ids: 205, button: 84, input: 27, select: 21, textarea: 6, onclick: 89, onchange: 22, oninput: 1 },
  expenses: { ids: 43, button: 16, input: 12, select: 9, textarea: 1, onclick: 17, onchange: 8, oninput: 1 },
  'general-accounts': { ids: 39, button: 6, input: 0, select: 0, textarea: 0, onclick: 6, onchange: 0, oninput: 0 },
};

test('mf-redesign: الحقن في الصفحات الست والشِل فقط وملفها في القائمة المسموحة', () => {
  const main = read('src/main/main.js');
  assert.ok(main.includes(
    "'maintenance-finance-redesign.js': 'maintenance-finance'"), 'allowlist');
  const tag = '<script src="app://elos/__owned/maintenance-finance-redesign.js"></script>';
  assert.strictEqual(main.split(tag).length - 1, 2, 'وسما حقن فقط: شِل + صفحات');
  const appBlock = main.slice(
    main.indexOf("if (rel === '/app.html')"),
    main.indexOf("if (rel === '/pos.html')")
  );
  assert.ok(appBlock.includes(tag), 'الحقن داخل كتلة app.html');
  assert.ok(appBlock.includes('__owned/pos-redesign.js'), 'حقن POS باقٍ');
  const mfBlock = main.slice(
    main.indexOf("'/repairs.html'"),
    main.indexOf("if (rel === '/license.html')")
  );
  for (const page of ROUTES) {
    assert.ok(mfBlock.includes(`'/${page}.html'`), `صفحة بلا حقن: ${page}`);
  }
  assert.ok(mfBlock.includes(tag), 'وسم الحقن داخل كتلة الصفحات الست');
  assert.ok(mfBlock.includes('fixVendorRuntime(scrubBrand('),
    'تطهير الهوية وإصلاحات التشغيل باقية قبل الحقن');
  const loginBlock = main.slice(
    main.indexOf("if (rel === '/login.html')"),
    main.indexOf("'/repairs.html'")
  );
  assert.ok(!loginBlock.includes(tag), 'لا حقن صيانة/خزنة في شاشة الدخول');
  assert.ok(loginBlock.includes('__owned/login-redesign.js'), 'إعادة تصميم الدخول باقية');
});

test('mf-redesign: تكافؤ العناصر — 897 معرّفًا بنفس الترتيب والأعداد', () => {
  let total = 0;
  for (const page of ROUTES) {
    const html = read(`src/renderer/${page}.html`);
    const ids = Array.from(html.matchAll(/\bid="([^"]+)"/g)).map((m) => m[1]);
    assert.deepStrictEqual(ids, PAGE_IDS[page], `معرّفات ${page}`);
    total += ids.length;
    const c = COUNTS[page];
    assert.strictEqual(ids.length, c.ids, `${page} ids`);
    for (const kind of ['button', 'input', 'select', 'textarea']) {
      assert.strictEqual(
        (html.match(new RegExp(`<${kind}`, 'g')) || []).length,
        c[kind], `${page} <${kind}>`);
    }
    for (const handler of ['onclick', 'onchange', 'oninput']) {
      assert.strictEqual(
        (html.match(new RegExp(`${handler}=`, 'g')) || []).length,
        c[handler], `${page} ${handler}`);
    }
    for (const modal of MODAL_IDS[page]) {
      assert.ok(ids.includes(modal), `مودال مفقود ${page}: ${modal}`);
    }
  }
  assert.strictEqual(total, 897);
  assert.deepStrictEqual(
    Object.fromEntries(ROUTES.map((p) => [p, MODAL_IDS[p].length])),
    {
      repairs: 11, 'repair-parts': 8, 'repair-parts-sales': 3,
      safe: 23, expenses: 3, 'general-accounts': 0,
    });
});

test('mf-redesign: المعالجات باقية والطبقة لا تمس منطقًا أو صلاحية أو صوتًا', () => {
  const safe = read('src/renderer/safe.html');
  for (const fn of ['openDepositModal()', 'confirmDeposit()']) {
    assert.ok(safe.includes(fn), `معالج خزنة مفقود: ${fn}`);
  }
  const repairs = read('src/renderer/repairs.html');
  assert.ok(repairs.includes('id="btnSubmitIntake"'), 'زر إرسال الاستلام باقٍ');
  assert.ok(repairs.includes('id="intakeForm"'), 'نموذج الاستلام باقٍ');
  const overlay = read(
    'src/owned-ui/maintenance-finance/maintenance-finance-redesign.js');
  for (const banned of [
    'fetch(', 'XMLHttpRequest', 'ipcRenderer', 'authBridge', 'printBridge',
    'localStorage', 'sessionStorage', 'removeChild', 'replaceChild',
    'replaceWith', 'outerHTML', '.id =', "setAttribute('id'",
    'data-permission', 'style.display', 'SoundFX.play', 'SoundFX.toggle',
    'playSound(', 'AudioContext', 'new Audio', '.mp3', '.wav',
    'window.openDepositModal', 'window.confirmDeposit',
  ]) {
    assert.ok(!overlay.includes(banned), `ممنوع في طبقة العرض: ${banned}`);
  }
  const listeners = Array.from(
    overlay.matchAll(/addEventListener\('([^']+)'/g)
  ).map((m) => m[1]);
  assert.deepStrictEqual(listeners, ['DOMContentLoaded']);
  // الشِل: التفعيل مشروط بمسارات الست وحدها ويزول عند مغادرتها
  assert.ok(overlay.includes('ROUTES.indexOf(route) >= 0'),
    'شرط تفعيل الشِل هو مسارات الست');
  assert.ok(overlay.includes("classList.toggle('temo-mf-shell', on)"),
    'كلاس الشِل يُرفع عند مغادرة الست');
  assert.ok(overlay.includes("ROUTES.indexOf(page) >= 0"),
    'تفعيل الصفحة مقيد بالست');
});

test('mf-redesign: هوية تيمو وخطوط محلية وحركة مخفّضة بلا شبكة', () => {
  for (const token of ['#0a2e2a', '#f6f2ea', '#d7a13c', 'Noto Kufi Arabic',
    'prefers-reduced-motion', ':focus-visible', ':disabled',
    'app://elos/assets/fonts/tajawal-arabic-']) {
    assert.ok(CSS.includes(token), `توكن تصميم مفقود: ${token}`);
    assert.ok(SHELL_CSS.includes(token), `توكن شِل مفقود: ${token}`);
  }
  assert.ok(!/url\(\s*['"]?https?:/.test(CSS + SHELL_CSS), 'لا أصول من الشبكة');
  // أسطح الصفحات: هيدر/مؤشرات/أزرار/حقول/تبويبات/كروت/جداول/كانبان/مودال/حالات
  for (const sel of ['.hdr', '.header', '.wh-head', '.kpi-strip', '.btn-primary',
    '.btn-secondary', '.btn-danger', '.form-control', '.wh-search',
    '.safe-tab.active', '.details-tab.active', '.stat-card', '.summary-card',
    '.cash-pyramid', '.safe-act', '.pos-net', 'thead th', '.kanban-column',
    '.kanban-card:hover', '.detail-section', '.modal-content', '.modal-header',
    '.modal-close', '.empty-state', '.wh-empty', '.spinner', '#toast-container',
    '.due-banner', '.wh-bulkbar', '.led-pager-controls button']) {
    assert.ok(CSS.includes(sel), `سطح بلا تنسيق: ${sel}`);
  }
  // الشِل: شريط أيمن/أقسام منسدلة/نشط/مستخدم/هيدر + عناوين المسارات الست
  for (const sel of ['html.temo-mf-shell .bottom-dock',
    'html.temo-mf-shell .main-content', '.nav-dropdown-menu',
    '.nav-item.active', '.dock-user', '.top-header',
    'body.fullscreen-mode .bottom-dock']) {
    assert.ok(SHELL_CSS.includes(sel), `سطح شِل بلا تنسيق: ${sel}`);
  }
  for (const page of ROUTES) {
    assert.ok(SHELL_CSS.includes(`data-tmf-route="${page}"`),
      `عنوان شريط جانبي مفقود: ${page}`);
  }
  // كل قواعد الصفحات مقيدة بكلاس الطبقة — لا تسرّب لغير الست
  for (const rule of CSS.split('}').filter((r) => r.includes('{'))) {
    const head = rule.split('{')[0];
    if (head.includes('@font-face') || head.includes('@media')
      || head.includes('@keyframes')) continue;
    assert.ok(head.includes('temo-mf-redesign'),
      `قاعدة صفحة غير مقيدة: ${head.trim().slice(0, 80)}`);
  }
  for (const rule of SHELL_CSS.split('}').filter((r) => r.includes('{'))) {
    const head = rule.split('{')[0];
    if (head.includes('@font-face') || head.includes('@media')
      || head.includes('@keyframes')) continue;
    assert.ok(head.includes('temo-mf-shell'),
      `قاعدة شِل غير مقيدة: ${head.trim().slice(0, 80)}`);
  }
});
