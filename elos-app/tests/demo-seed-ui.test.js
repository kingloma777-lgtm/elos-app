'use strict';
/** بيانات نوفمبر التجريبية — واجهة مملوكة فقط: زر في الإعداد الأول
 *  وبانر/تصفير في الشِل، على عقد demo/status|seed|reset عبر قناة
 *  storeBridge/IPC القائمة (بوابة الشبكة تمنع النداء المباشر في
 *  الكود المملوك)، وmain يحوّل sessionId إلى x-session-id.
 *  ملفات البائع والباك إند لا تُلمس من هذه الطبقة. */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const demo = require('../src/owned-ui/demo/demo-seed');
const ui = read('src/owned-ui/demo/demo-seed.js');
const main = read('src/main/main.js');

test('demo-seed: الحقن في first-setup وapp فقط والملف في القائمة المسموحة', () => {
  assert.ok(main.includes("'demo-seed.js': 'demo'"), 'allowlist الملف المملوك');
  const tag = '<script src="app://elos/__owned/demo-seed.js"></script>';
  // وسم في الشِل + وسم مشروط بالإعداد الأول داخل كتلة الصفحات المتبقية
  assert.strictEqual(main.split(tag).length - 1, 2, 'وسما حقن فقط');
  const appBlock = main.slice(
    main.indexOf("if (rel === '/app.html')"),
    main.indexOf("if (rel === '/pos.html')")
  );
  assert.ok(appBlock.includes(tag), 'الحقن داخل كتلة app.html');
  assert.ok(appBlock.includes('__owned/admin-redesign.js'), 'حقن الشِل القائم باقٍ');
  assert.ok(main.includes("rel === '/first-setup.html'\n            ? '" + tag + "'"),
    'حقن الإعداد الأول مشروط بصفحته وحدها');
  const loginBlock = main.slice(
    main.indexOf("if (rel === '/login.html')"),
    main.indexOf("if (rel === '/license.html')")
  );
  assert.ok(!loginBlock.includes(tag), 'لا حقن في شاشة الدخول');
  // وسم remaining يبقى ثلاثة كما يحرسه اختباره (شِل + license + مستقلة)
  const remaining = '<script src="app://elos/__owned/remaining-redesign.js"></script>';
  assert.strictEqual(main.split(remaining).length - 1, 3, 'حقن remaining لم يتضاعف');
});

test('demo-seed: مسارات العقد الثلاثة في قائمة store:api وحدها', () => {
  const routesBlock = main.slice(
    main.indexOf('const STORE_API_ROUTES'),
    main.indexOf("ipcMain.handle('store:api'")
  );
  for (const route of ['demo/status', 'demo/seed', 'demo/reset']) {
    assert.ok(routesBlock.includes(`'${route}'`), `مسار مفقود من القائمة: ${route}`);
    assert.ok(ui.includes(`'${route}'`), `الواجهة لا تنادي: ${route}`);
  }
  assert.deepStrictEqual(demo.ROUTES, {
    status: 'demo/status', seed: 'demo/seed', reset: 'demo/reset',
  });
  // main القائم يحوّل sessionId إلى رأس x-session-id لنفس معالج elos-db
  assert.ok(main.includes("headers['x-session-id'] = String(payload.sessionId)"));
  assert.ok(main.includes('new Request(`elos-db://${raw}`'));
});

test('demo-seed: لا نداء شبكة مباشر والجلسة من مفاتيح التطبيق', () => {
  assert.ok(!/\bfetch\s*\(/.test(ui), 'نداء مباشر يكسر بوابة الشبكة');
  assert.ok(!ui.includes('XMLHttpRequest') && !ui.includes('ipcRenderer'));
  assert.ok(ui.includes('window.storeBridge.api'), 'القناة المملوكة القائمة');
  assert.ok(ui.includes("localStorage.getItem('sessionId')"), 'مفتاح الجلسة');
  assert.ok(ui.includes("localStorage.getItem('currentUser')"), 'مفتاح المستخدم');
  assert.ok(ui.includes("body: { confirm: true }"), 'تأكيد صريح في الزرع والتصفير');
  assert.strictEqual(ui.split('body: { confirm: true }').length - 1, 2);
  assert.ok(ui.includes("method: 'POST'"), 'الزرع والتصفير POST');
});

test('demo-seed: منطق الظهور — زرع مسموح أو مزروع، وبانر عند demoMode فقط', () => {
  assert.strictEqual(demo.shouldShowSeed(
    { ok: true, demoMode: false, seeded: false, empty: true, canSeed: true }), true);
  assert.strictEqual(demo.shouldShowSeed(
    { ok: true, demoMode: true, seeded: true, empty: false, canSeed: false }), true);
  assert.strictEqual(demo.shouldShowSeed(
    { ok: true, demoMode: false, seeded: false, empty: false, canSeed: false }), false,
  'لا زر فوق بيانات حقيقية قائمة');
  assert.strictEqual(demo.shouldShowSeed({ ok: false, canSeed: true }), false);
  assert.strictEqual(demo.shouldShowSeed(null), false);
  assert.strictEqual(demo.shouldShowBanner({ ok: true, demoMode: true }), true);
  assert.strictEqual(demo.shouldShowBanner({ ok: true, demoMode: false }), false);
  assert.strictEqual(demo.shouldShowBanner(null), false);
  assert.strictEqual(demo.pageKind('/first-setup.html'), 'first-setup');
  assert.strictEqual(demo.pageKind('/app.html'), 'app');
  assert.strictEqual(demo.pageKind('/login.html'), null);
  assert.strictEqual(demo.pageKind('/pos.html'), null);
});

test('demo-seed: التصفير للأدمن فقط وعرض الحسابات والأعداد بأمان', () => {
  assert.strictEqual(demo.isAdminUser({ role: 'admin' }), true);
  assert.strictEqual(demo.isAdminUser({ role: 'cashier' }), false);
  assert.strictEqual(demo.isAdminUser(null), false);
  assert.ok(ui.includes('if (isAdminUser(currentUser()))'), 'زر التصفير مشروط بالأدمن');
  assert.strictEqual(demo.roleLabel('admin'), 'مدير النظام');
  assert.strictEqual(demo.roleLabel('cashier'), 'كاشير');
  assert.deepStrictEqual(
    demo.countEntries({ products: 40, clients: '12', junk: 'x', sales: 0 }),
    [
      { key: 'products', label: 'منتجات', value: 40 },
      { key: 'clients', label: 'عملاء', value: 12 },
      { key: 'sales', label: 'فواتير بيع', value: 0 },
    ]);
  assert.deepStrictEqual(demo.countEntries(null), []);
  // بيانات الخادم تُعرض بـ textContent لا innerHTML
  assert.ok(!ui.includes('innerHTML'), 'لا حقن HTML من بيانات الخادم');
  assert.ok(ui.includes('account.username') && ui.includes('account.password')
    && ui.includes('account.role'), 'الحسابات المرجعة تُعرض كاملة');
  assert.ok(ui.includes('data.alreadySeeded'), 'حالة الزرع السابق معلنة');
});

test('demo-seed: النصوص المطلوبة والتوجيهات وحالات التقدم والخطأ', () => {
  for (const text of [
    'جرّب السيستم ببيانات تجريبية',
    'وضع تجريبي — بيانات نوفمبر',
    'بيانات شهر نوفمبر',
    'حسابات تجريبية جاهزة بأدوارها',
    'جاري تجهيز بيانات نوفمبر التجريبية',
    'الذهاب لتسجيل الدخول',
    'تصفير الوضع التجريبي',
    'جاري تصفير البيانات التجريبية',
  ]) {
    assert.ok(ui.includes(text), `نص مفقود: ${text}`);
  }
  assert.ok(ui.includes("window.location.href = 'login.html'"), 'نجاح الزرع إلى الدخول');
  assert.ok(ui.includes("window.location.href = 'first-setup.html'"),
    'نجاح التصفير إلى الإعداد الأول');
  assert.ok(ui.includes("localStorage.removeItem('sessionId')")
    && ui.includes("localStorage.removeItem('currentUser')"),
  'جلسة الحساب التجريبي الممسوح لا تبقى بعد التصفير');
  assert.ok(ui.includes("setAttribute('role', 'dialog')")
    && ui.includes("setAttribute('aria-modal', 'true')"), 'مودال ميسّر');
  assert.ok(ui.includes("e.key === 'Escape'"), 'إغلاق بلوحة المفاتيح');
});

test('demo-seed: هوية تيمو وحقن idempotent بلا قواعد عامة', () => {
  for (const token of ['#0a2e2a', '#f6f2ea', '#d7a13c', 'Noto Kufi Arabic',
    'direction:rtl', 'prefers-reduced-motion', ':focus-visible',
    'position:fixed']) {
    assert.ok(demo.CSS.includes(token), `توكن تصميم مفقود: ${token}`);
  }
  assert.ok(!/url\(\s*['"]?https?:/.test(demo.CSS), 'لا أصول من الشبكة');
  // كل محدّد في الورقة مسبوق بنطاق temo-demo (عدا html[data-theme] الحاوي)
  for (const line of demo.CSS.split('\n')) {
    const sel = line.trim();
    if (!sel || sel.startsWith('@') || sel.startsWith('--')
      || sel.startsWith('from') || sel.startsWith('to')) continue;
    if (/^[.#a-z]/.test(sel) && sel.includes('{')) {
      assert.ok(sel.includes('temo-demo'), `محدّد عام ممنوع: ${sel}`);
    }
  }
  assert.ok(ui.includes('window.__temoDemoSeedInjected'), 'حارس حقن مكرر');
  assert.ok(ui.includes("document.getElementById('temo-demo-seed-card')"));
  assert.ok(ui.includes("document.getElementById('temo-demo-banner')"));
  assert.ok(ui.includes("document.getElementById('temo-demo-seed-style')"));
});
