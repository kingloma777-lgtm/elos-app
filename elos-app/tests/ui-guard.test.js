'use strict';
/** حارس الواجهة المملوك — عيوب الجولة الشاملة: stack/تنقّل/حقل مخفي. */
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { createClickGuard, isFocusableControl, createNavQueue, MAX_CLICK_DEPTH } =
  require('../src/owned-ui/guard/ui-guard');

const ROOT = path.join(__dirname, '..');

test('ui-guard: نقر متداخل متزامن يقف عند حد العمق ولا يفيض المكدس', () => {
  const g = createClickGuard(MAX_CLICK_DEPTH);
  let allowed = 0;
  const recurse = () => { if (g.enter()) { allowed += 1; recurse(); g.leave(); } };
  recurse();
  assert.strictEqual(allowed, MAX_CLICK_DEPTH);
  assert.strictEqual(g.depth(), 0);
});

test('ui-guard: نقر متكرر منفصل لا يُحبس بعد رجوع العمق لصفر', () => {
  const g = createClickGuard(3);
  for (let i = 0; i < 100; i += 1) { assert.ok(g.enter()); g.leave(); }
  assert.strictEqual(g.depth(), 0);
});

test('ui-guard: حقل مخفي/معطّل غير قابل للتركيز والظاهر قابل', () => {
  assert.strictEqual(isFocusableControl({ type: 'text', getClientRects: () => [] }), false);
  assert.strictEqual(isFocusableControl({ type: 'hidden', getClientRects: () => [1] }), false);
  assert.strictEqual(isFocusableControl({ type: 'text', disabled: true, getClientRects: () => [1] }), false);
  assert.strictEqual(isFocusableControl({ type: 'text', getClientRects: () => [1] }), true);
  assert.strictEqual(isFocusableControl(null), false);
});

test('ui-guard: تنقّل سريع يتجمّع لآخر هدف فقط', () => {
  const q = createNavQueue();
  assert.strictEqual(q.request(['inventory'], 0), true);
  assert.strictEqual(q.request(['repairs'], 10), false);
  assert.strictEqual(q.request(['accessories'], 20), false);
  assert.deepStrictEqual(q.done(30), ['accessories']);
  assert.strictEqual(q.done(40), null);
  assert.strictEqual(q.request(['home'], 50), true);
});

test('ui-guard: مراقب التعليق يكشف تحميلاً عالقاً ويفكّه', () => {
  const q = createNavQueue();
  q.request(['accessories'], 0);
  assert.strictEqual(q.stuck(5000, 8000), false);
  assert.strictEqual(q.stuck(9000, 8000), true);
  q.reset();
  assert.strictEqual(q.stuck(99999, 8000), false);
  assert.strictEqual(q.request(['accessories'], 100000), true);
});

test('ui-guard: main يحقن الحارس في app.html ويخدمه وأيقونة favicon', () => {
  const main = fs.readFileSync(path.join(ROOT, 'src/main/main.js'), 'utf8');
  assert.ok(main.includes("'ui-guard.js': 'guard'"));
  assert.ok(main.includes('<script src="app://elos/__owned/ui-guard.js"></script>'));
  assert.ok(main.includes("url.pathname === '/favicon.ico'"));
  const guard = fs.readFileSync(path.join(ROOT, 'src/owned-ui/guard/ui-guard.js'), 'utf8');
  assert.ok(!/\bfetch\s*\(/.test(guard), 'fetch في الحارس يكسر بوابة الشبكة');
  assert.ok(guard.includes("addEventListener('invalid'"));
  assert.ok(guard.includes('isNavigating = false'));
});

const { isSubmitText, createSubmitGuard, mirrorValues, SUBMIT_WINDOW_MS } =
  require('../src/owned-ui/guard/ui-guard');

test('ui-guard: الإرسال المزدوج على نفس زر الحفظ يُحبس داخل النافذة فقط', () => {
  const g = createSubmitGuard(SUBMIT_WINDOW_MS);
  const btn = {}; const other = {};
  assert.strictEqual(g.allow(btn, 1000), true);
  assert.strictEqual(g.allow(btn, 1100), false, 'نقرة ثانية سريعة = مزدوجة');
  assert.strictEqual(g.allow(other, 1100), true, 'زر آخر لا يُحبس');
  assert.strictEqual(g.allow(btn, 1000 + SUBMIT_WINDOW_MS + 1), true, 'بعد النافذة يمر');
  assert.strictEqual(isSubmitText('حفظ العميل'), true);
  assert.strictEqual(isSubmitText('تأكيد الدفع'), true);
  assert.strictEqual(isSubmitText('إضافة عميل'), false, 'زر فتح مودال لا يُحبس');
  assert.strictEqual(isSubmitText('بحث'), false);
});

test('ui-guard: عكس قيم المعرّفات المكررة (خزينة) على النسخ الباقية', () => {
  const els = [{ textContent: '1,911,459.00' }, { textContent: '0.00' }, { textContent: '0.00' }];
  assert.strictEqual(mirrorValues(els), 2);
  assert.deepStrictEqual(els.map((e) => e.textContent),
    ['1,911,459.00', '1,911,459.00', '1,911,459.00']);
  assert.strictEqual(mirrorValues(els), 0, 'لا تغيير عند التساوي');
  assert.strictEqual(mirrorValues([{ textContent: 'x' }]), 0);
  assert.strictEqual(mirrorValues([]), 0);
});

test('ui-guard: main يحقن الحارس في كل صفحة HTML لا الشل وحده', () => {
  const main = fs.readFileSync(path.join(ROOT, 'src/main/main.js'), 'utf8');
  const injections = main.split('__owned/ui-guard.js').length - 1;
  assert.ok(injections >= 6, `حقن الحارس ${injections} مواضع (شل/إعداد/دخول/POS-عملاء-خزنة/صيانة/عام)`);
  assert.ok(main.includes("lastIndexOf('</body>')"), 'الحقن العام قبل آخر وسم إغلاق');
});
