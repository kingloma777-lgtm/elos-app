'use strict';
/** إعادة تصميم شاشة الدخول: طبقة عرض مملوكة تُحقن في /login.html وحدها،
 *  تعيد ترتيب نفس عناصر البائع بهوية تيمو — بلا مساس بمعرّف أو معالج
 *  أو مصادقة أو IPC أو API. ملف البائع على القرص لا يُلمس. */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const { ELEMENT_IDS, CSS } = require('../src/owned-ui/login/login-redesign');

test('login-redesign: الحقن في login.html وحدها وملفها في القائمة المسموحة', () => {
  const main = read('src/main/main.js');
  assert.ok(main.includes("'login-redesign.js': 'login'"), 'allowlist');
  const tag = '<script src="app://elos/__owned/login-redesign.js"></script>';
  assert.strictEqual(main.split(tag).length - 1, 1, 'وسم حقن واحد فقط');
  const loginBlock = main.slice(
    main.indexOf("if (rel === '/login.html')"),
    main.indexOf("if (rel === '/license.html')")
  );
  assert.ok(loginBlock.includes(tag), 'الحقن داخل كتلة login.html');
  assert.ok(loginBlock.includes('__owned/reset.js'), 'حقن الاستعادة باقٍ كما هو');
  const appBlock = main.slice(
    main.indexOf("if (rel === '/app.html')"),
    main.indexOf("if (rel === '/login.html')")
  );
  assert.ok(!appBlock.includes(tag), 'لا حقن في الشِل ولا غيره');
});

test('login-redesign: تكافؤ العناصر — 66 معرّفًا بنفس الترتيب بلا تكرار', () => {
  const html = read('src/renderer/login.html');
  const ids = Array.from(html.matchAll(/\bid="([^"]+)"/g)).map((m) => m[1]);
  assert.deepStrictEqual(ids, ELEMENT_IDS);
  assert.strictEqual(new Set(ids).size, 66);
  // النموذجان وأنواع الحقول كما هي — لا حقل أُعيدت تسميته أو نوعه
  assert.deepStrictEqual(
    Array.from(html.matchAll(/<form id="([^"]+)"/g)).map((m) => m[1]),
    ['usernameForm', 'form']
  );
  const inputs = {};
  for (const m of html.matchAll(/<input type="([^"]+)" id="([^"]+)"/g)) inputs[m[2]] = m[1];
  assert.deepStrictEqual(inputs, {
    usernameField: 'text', passwordField: 'password', remember2: 'checkbox',
    password: 'password', remember: 'checkbox', ownerEmail: 'email',
    ownerPass: 'password', username: 'hidden', resetEmail: 'email',
    resetCode: 'text', resetPass: 'password', resetPass2: 'password',
  });
  assert.ok(html.includes('<select id="resetUser"'), 'قائمة مستخدم الاستعادة باقية');
  assert.strictEqual((html.match(/<button/g) || []).length, 20, 'عدد الأزرار كما هو');
});

test('login-redesign: المعالجات المضمّنة باقية والطبقة لا تمس منطقًا', () => {
  const html = read('src/renderer/login.html');
  const onclick = Array.from(html.matchAll(/onclick="([^"]+)"/g)).map((m) => m[1]);
  assert.deepStrictEqual(onclick, [
    'event.preventDefault(); showUserPicker();',
    'toggleOwnerLogin()',
    'doOwnerLogin()',
    'ownerResetRequest()',
    'ownerResetVerify()',
    'ownerResetApply()',
    "openExternalLink('mailto:ossama3abss@gmail.com')",
    "openExternalLink('https://wa.me/201550320914')",
    "openExternalLink('https://wa.me/201550320914')",
  ]);
  const overlay = read('src/owned-ui/login/login-redesign.js');
  // عرض فقط: لا شبكة، لا جسور، لا تخزين، لا حذف/استبدال عقد، لا إعادة تسمية
  for (const banned of [
    'fetch(', 'XMLHttpRequest', 'authBridge', 'resetBridge', 'ipcRenderer',
    'localStorage', 'sessionStorage', 'removeChild', 'replaceChild',
    'replaceWith', 'outerHTML', ".id =", "setAttribute('id'",
    'window.ownerReset', 'window.doOwnerLogin', 'window.toggleOwnerLogin',
    'new Audio', '.mp3', '.wav',
  ]) {
    assert.ok(!overlay.includes(banned), `ممنوع في طبقة العرض: ${banned}`);
  }
  // المستمع الوحيد المضاف هو جاهزية المستند — لا معالج نقر/إرسال جديد
  const listeners = Array.from(overlay.matchAll(/addEventListener\('([^']+)'/g)).map((m) => m[1]);
  assert.deepStrictEqual(listeners, ['DOMContentLoaded']);
});

test('login-redesign: هوية تيمو وخطوط محلية وحركة مخفّضة بلا شبكة', () => {
  for (const token of ['#0a2e2a', '#f6f2ea', '#d7a13c', 'Noto Kufi Arabic',
    'prefers-reduced-motion', ':focus-visible', ':disabled', '.loading-spinner',
    'app://elos/assets/fonts/tajawal-arabic-']) {
    assert.ok(CSS.includes(token), `توكن تصميم مفقود: ${token}`);
  }
  assert.ok(!/url\(\s*['"]?https?:/.test(CSS), 'لا خطوط أو أصول من الشبكة');
  // كل سطح عرضي له قاعدة: بطاقة/منتقي/لوحة أرقام/مالك/مودال/تحديث/رسائل
  for (const sel of ['.auth-panel', '.brand-panel', '.brand-bottom', '.user-card',
    '.keypad', '.owner-box', '#forgotModal .auth-modal', '.update-overlay-card',
    '.error-message.show', '.success-message.show', '.rate-limit-warning.show',
    '.win-controls', '.field-box:focus-within']) {
    assert.ok(CSS.includes(sel), `سطح بلا تنسيق: ${sel}`);
  }
});
