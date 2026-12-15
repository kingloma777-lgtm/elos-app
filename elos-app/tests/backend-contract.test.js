'use strict';

const test = require('node:test');
const assert = require('node:assert');

const { OPERATIONS, BY_ROUTE, IMPLEMENTED, DISABLED, DECISIONS } = require('../src/backend/contract');

test('العقد: 37 عملية شبكة، بلا تكرار ولا مسار مجهول', () => {
  assert.strictEqual(OPERATIONS.length, 37, 'عدد عمليات الشبكة في الأصل');
  const routes = OPERATIONS.map((o) => o.route);
  assert.strictEqual(new Set(routes).size, routes.length, 'لا مسارات مكررة');
  assert.strictEqual(BY_ROUTE.size, 37);

  for (const op of OPERATIONS) {
    assert.ok(typeof op.route === 'string' && op.route.length > 0, 'مسار غير فارغ');
    assert.ok(['GET', 'POST'].includes(op.method), `طريقة غير معروفة: ${op.route}`);
    assert.ok(op.feature && op.feature.length > 0, `ميزة غير محددة: ${op.route}`);
  }
});

test('العقد: كل قرار واحد من ثلاثة فقط، ولا صف بلا حكم', () => {
  for (const op of OPERATIONS) {
    assert.ok(['A', 'B', 'C'].includes(op.decision), `قرار غير صالح في ${op.route}: ${op.decision}`);
    assert.ok(DECISIONS[op.decision], 'لكل قرار تسمية');
  }
  const a = OPERATIONS.filter((o) => o.decision === 'A').length;
  const b = OPERATIONS.filter((o) => o.decision === 'B').length;
  const c = OPERATIONS.filter((o) => o.decision === 'C').length;
  assert.strictEqual(a + b + c, 37);
  assert.strictEqual(a, IMPLEMENTED.length);
  assert.strictEqual(b, DISABLED.length);
});

test('العقد: كل عملية معطّلة (ب) لها سبب مكتوب ودليل من الكود', () => {
  for (const op of DISABLED) {
    assert.ok(typeof op.reason === 'string' && op.reason.trim().length >= 20,
      `سبب ناقص أو مبهم في ${op.route}`);
    assert.ok(!/غير معروف|unknown|TODO/i.test(op.reason), `سبب غير حاسم في ${op.route}`);
    assert.ok(typeof op.evidence === 'string' && /:\d+/.test(op.evidence),
      `دليل بلا ملف:سطر في ${op.route}`);
  }
});

test('العقد: كل عملية منفّذة (أ) لها تنفيذ ومدخلات ومخرجات موثقة', () => {
  for (const op of IMPLEMENTED) {
    assert.ok(typeof op.impl === 'string' && op.impl.includes('.'),
      `تنفيذ غير محدد في ${op.route}`);
    assert.ok(op.input && typeof op.input === 'object', `مدخلات غير موثقة في ${op.route}`);
    assert.ok(typeof op.output === 'string' && op.output.length > 0, `مخرجات غير موثقة في ${op.route}`);
    assert.ok(typeof op.evidence === 'string' && /:\d+/.test(op.evidence),
      `دليل بلا ملف:سطر في ${op.route}`);
  }
});

test('العقد: كل مسار له دليل من الكود الأصلي', () => {
  for (const op of OPERATIONS) {
    assert.ok(typeof op.evidence === 'string' && op.evidence.length > 0, `بلا دليل: ${op.route}`);
    assert.ok(/db\.js:\d+/.test(op.evidence), `الدليل لا يشير إلى db.js:سطر في ${op.route}`);
  }
});

test('العقد: العمليات المركزية ليست منفّذة محليًا', () => {
  // الترخيص وتسجيل الشركة والمزامنة والنسخ السحابي — ممنوع أن تكون (أ)
  const central = [
    'license/activate', 'license/transfer', 'license/start-trial', 'license/status',
    'cloud-backup/upload-now', 'restore/download', 'restore/claim',
    'branch-sync/now', 'api/sync/check', 'auth/owner-reset/request',
  ];
  for (const route of central) {
    const op = BY_ROUTE.get(route);
    assert.ok(op, `مسار مركزي مفقود من العقد: ${route}`);
    assert.notStrictEqual(op.decision, 'A', `${route} عملية مركزية — لا بديل محلي مخترع`);
  }
});
