'use strict';
/** إعادة تصميم نقطة البيع: طبقة عرض مملوكة تُحقن في /pos.html و/app.html،
 *  تُلبس نفس عناصر البائع هوية تيمو — وفي الشِل لا تعمل إلا ومسار POS
 *  نشط. بلا مساس بمعرّف أو معالج أو صلاحية أو مال أو IPC أو API.
 *  ملفا البائع (pos.html/app.html) على القرص لا يُلمسان. */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const {
  ELEMENT_IDS, SHELL_IDS, MODAL_IDS, DYNAMIC_MODAL_IDS, CSS, SHELL_CSS,
} = require('../src/owned-ui/pos/pos-redesign');

test('pos-redesign: الحقن في pos.html والشِل فقط وملفها في القائمة المسموحة', () => {
  const main = read('src/main/main.js');
  assert.ok(main.includes("'pos-redesign.js': 'pos'"), 'allowlist');
  const tag = '<script src="app://elos/__owned/pos-redesign.js"></script>';
  assert.strictEqual(main.split(tag).length - 1, 2, 'وسما حقن فقط: شِل + POS');
  const appBlock = main.slice(
    main.indexOf("if (rel === '/app.html')"),
    main.indexOf("if (rel === '/pos.html')")
  );
  assert.ok(appBlock.includes(tag), 'الحقن داخل كتلة app.html');
  assert.ok(appBlock.includes('__owned/ui-guard.js'), 'حقن الحارس باقٍ');
  assert.ok(appBlock.includes('__owned/badge.js'), 'حقن الشارة باقٍ');
  const posBlock = main.slice(
    main.indexOf("if (rel === '/pos.html')"),
    main.indexOf("if (rel === '/login.html')")
  );
  assert.ok(posBlock.includes(tag), 'الحقن داخل كتلة pos.html');
  assert.ok(posBlock.includes('fixVendorRuntime(scrubBrand('),
    'تطهير الهوية وإصلاحات التشغيل باقية قبل الحقن');
  const loginBlock = main.slice(
    main.indexOf("if (rel === '/login.html')"),
    main.indexOf("if (rel === '/license.html')")
  );
  assert.ok(!loginBlock.includes(tag), 'لا حقن POS في شاشة الدخول');
  assert.ok(loginBlock.includes('__owned/login-redesign.js'), 'إعادة تصميم الدخول باقية');
});

test('pos-redesign: تكافؤ العناصر — 388 معرّف POS و51 معرّف شِل بنفس الترتيب', () => {
  const pos = read('src/renderer/pos.html');
  const ids = Array.from(pos.matchAll(/\bid="([^"]+)"/g)).map((m) => m[1]);
  assert.deepStrictEqual(ids, ELEMENT_IDS);
  assert.strictEqual(new Set(ids).size, 388);
  const shell = read('src/renderer/app.html');
  const shellIds = Array.from(shell.matchAll(/\bid="([^"]+)"/g)).map((m) => m[1]);
  assert.deepStrictEqual(shellIds, SHELL_IDS);
  assert.strictEqual(new Set(shellIds).size, 51);
  // أعداد العناصر كما هي — لا زر/حقل أُضيف أو حُذف
  assert.strictEqual((pos.match(/<button/g) || []).length, 157, 'أزرار POS');
  assert.strictEqual((pos.match(/<input/g) || []).length, 68, 'حقول POS');
  assert.strictEqual((pos.match(/<select/g) || []).length, 36, 'قوائم POS');
  assert.strictEqual((pos.match(/<textarea/g) || []).length, 10, 'مناطق نص POS');
  const types = {};
  for (const m of pos.matchAll(/<input[^>]*type="([^"]+)"/g)) {
    types[m[1]] = (types[m[1]] || 0) + 1;
  }
  assert.deepStrictEqual(types, {
    number: 30, text: 24, checkbox: 4, password: 3,
    radio: 2, date: 2, hidden: 2, tel: 1,
  });
  // المودالات الثابتة التسعة عشر كلها حاضرة بمعرّفاتها
  for (const id of MODAL_IDS) assert.ok(ids.includes(id), `مودال مفقود: ${id}`);
  assert.strictEqual(MODAL_IDS.length, 19);
  assert.strictEqual(DYNAMIC_MODAL_IDS.length, 16);
  // طرق الدفع الخمس بنفس الترتيب والقيم
  assert.deepStrictEqual(
    Array.from(pos.matchAll(/payment-method-btn[^>]*data-method="([^"]+)"/g))
      .map((m) => m[1]),
    ['cash', 'mobile_wallet', 'bank', 'deferred', 'split']
  );
  // تبويبات المخزون الثلاثة واختصارات الأزرار السريعة كما هي
  assert.deepStrictEqual(
    Array.from(pos.matchAll(/inventory-tab[^>]*data-store="([^"]+)"/g)).map((m) => m[1]),
    ['devices', 'accessories', 'repair_parts']
  );
  for (const sc of ['F4', 'F5', 'F3', 'Ctrl+/', 'Ctrl+Enter']) {
    assert.ok(pos.includes(sc), `اختصار مفقود من الواجهة: ${sc}`);
  }
});

test('pos-redesign: المعالجات باقية والطبقة لا تمس منطقًا أو صلاحية أو صوتًا', () => {
  const pos = read('src/renderer/pos.html');
  assert.strictEqual((pos.match(/onclick=/g) || []).length, 131, 'onclick');
  assert.strictEqual((pos.match(/onchange=/g) || []).length, 16, 'onchange');
  assert.strictEqual((pos.match(/oninput=/g) || []).length, 21, 'oninput');
  assert.strictEqual((pos.match(/onkeydown=/g) || []).length, 1, 'onkeydown');
  for (const fn of [
    'confirmCheckout()', 'closeCheckoutModal()', 'printCheckoutInvoice()',
    "selectPaymentMethod('cash')", "selectPaymentMethod('split')",
    'openSalesHistoryModal()', 'openReceiveClientModal()',
    'openBarcodePrintModal()', 'toggleAppSound()', 'togglePriceMode()',
    'verifyAdminAuth()', 'confirmInvoiceReturn()',
    'confirmPurchaseFromCustomer()', 'executePrint()',
  ]) {
    assert.ok(pos.includes(fn), `معالج مفقود: ${fn}`);
  }
  const overlay = read('src/owned-ui/pos/pos-redesign.js');
  for (const banned of [
    'fetch(', 'XMLHttpRequest', 'ipcRenderer', 'authBridge', 'printBridge',
    'localStorage', 'sessionStorage', 'removeChild', 'replaceChild',
    'replaceWith', 'outerHTML', ".id =", "setAttribute('id'",
    'data-permission', 'style.display', 'SoundFX.play', 'SoundFX.toggle',
    'AudioContext',
    'new Audio', '.mp3', '.wav', 'window.confirmCheckout',
    'window.selectPaymentMethod', 'window.toggleAppSound',
  ]) {
    assert.ok(!overlay.includes(banned), `ممنوع في طبقة العرض: ${banned}`);
  }
  // المستمع الوحيد المضاف هو جاهزية المستند — لا معالج نقر/مفاتيح جديد
  const listeners = Array.from(
    overlay.matchAll(/addEventListener\('([^']+)'/g)
  ).map((m) => m[1]);
  assert.deepStrictEqual(listeners, ['DOMContentLoaded']);
  // الشِل: التفعيل مشروط بمسار POS وحده ويزول عند مغادرته
  assert.ok(overlay.includes("getAttribute('data-route') === 'pos'"),
    'شرط تفعيل الشِل هو مسار POS');
  assert.ok(overlay.includes("classList.toggle('temo-pos-shell', onPos)"),
    'كلاس الشِل يُرفع عند مغادرة POS');
});

test('pos-redesign: هوية تيمو وخطوط محلية وحركة مخفّضة بلا شبكة', () => {
  for (const token of ['#0a2e2a', '#f6f2ea', '#d7a13c', 'Noto Kufi Arabic',
    'prefers-reduced-motion', ':focus-visible', ':disabled',
    'app://elos/assets/fonts/tajawal-arabic-']) {
    assert.ok(CSS.includes(token), `توكن تصميم مفقود: ${token}`);
    assert.ok(SHELL_CSS.includes(token), `توكن شِل مفقود: ${token}`);
  }
  assert.ok(!/url\(\s*['"]?https?:/.test(CSS + SHELL_CSS), 'لا أصول من الشبكة');
  // أسطح POS: هيدر/تبويبات/بحث/فلاتر/كروت/فاتورة/إتمام/درج/نقدي/معلقة/تنبيه
  for (const sel of ['.hdr', '.inventory-tab.active', '#q', '.filter-btn.active',
    '.cards-grid', '.card:hover', '.cart-panel', '.quick-btn', '.summary-row.total',
    '.btn-checkout-main:disabled', '.unified-checkout-container',
    '.payment-method-btn.active', '.unified-btn-confirm', '.drawer-modal-container',
    '.drawer-wallet-card', '.cash-tx-content', '.sh-invoice-card',
    '#adminAuthModal', '.ph-modal', '.sc-total', '#help-modal', '#toast-container',
    '.disc-chip', '#loyaltyRedeemBlock', '.pos-party-opt.is-active']) {
    assert.ok(CSS.includes(sel), `سطح POS بلا تنسيق: ${sel}`);
  }
  // الشِل: شريط أيمن/أقسام منسدلة/نشط/مستخدم/هيدر/ملء شاشة محفوظ
  for (const sel of ['html.temo-pos-shell .bottom-dock',
    'html.temo-pos-shell .main-content',
    '.nav-dropdown-menu', '.nav-item.active', '.dock-user',
    '.top-header', '.pos-btn', 'body.fullscreen-mode .bottom-dock']) {
    assert.ok(SHELL_CSS.includes(sel), `سطح شِل بلا تنسيق: ${sel}`);
  }
  // كل قواعد الشِل مقيدة بكلاس POS — لا تسرّب لبقية الشاشات
  const shellRules = SHELL_CSS.split('}').filter((r) => r.includes('{'));
  for (const rule of shellRules) {
    const head = rule.split('{')[0];
    if (head.includes('@font-face') || head.includes('@media')
      || head.includes('@keyframes')) continue;
    assert.ok(head.includes('temo-pos-shell'),
      `قاعدة شِل غير مقيدة: ${head.trim().slice(0, 80)}`);
  }
});
