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
