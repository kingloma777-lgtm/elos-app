'use strict';

/**
 * P5 — منع تكرار البيع على شبكة متقطعة.
 *
 * الحادثة التي يمنعها هذا الملف: الكاشير يضغط «بيع»، يصل الطلب، تُكتب
 * البيعة، ينقطع الاتصال قبل الردّ. الشاشة تقول «فشل»، فيضغط مرة أخرى —
 * فتُكتب بيعة ثانية. رقم الفاتورة يُولَّد على المضيف، فالمحاولة الثانية
 * تحمل رقمًا جديدًا ولا شيء يمنعها.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const { tempDir, cleanup } = require('./helpers');
const { openMeta } = require('../src/db/meta');
const { createRequestLog, payloadHash } = require('../src/request-log');
const { createLanServer } = require('../src/net/server');

const BASE = 49300 + (process.pid % 90);

function logFixture() {
  const dir = tempDir('elos-p5-');
  const meta = openMeta(path.join(dir, 'elos.meta.db'));
  const log = createRequestLog({ meta, now: () => Date.UTC(2026, 0, 1, 10, 0, 0) });
  log.provision();
  return {
    dir, meta, log,
    done: () => { try { meta.close(); } catch (_e) { /* مغلق */ } cleanup(dir); },
  };
}

test('P5.1 مفتاح جديد ⇒ new، ونفس المفتاح بعد الإكمال ⇒ replay بالردّ نفسه', () => {
  const f = logFixture();
  try {
    const first = f.log.begin({ key: 'k1', route: 'sale', body: '{"q":1}' });
    assert.strictEqual(first.state, 'new');

    f.log.complete({ key: 'k1', status: 200, response: '{"ok":true,"invoice":42}' });

    const again = f.log.begin({ key: 'k1', route: 'sale', body: '{"q":1}' });
    assert.strictEqual(again.state, 'replay');
    assert.strictEqual(again.status, 200);
    assert.strictEqual(again.response, '{"ok":true,"invoice":42}', 'نفس الردّ لا تنفيذ ثانٍ');
  } finally { f.done(); }
});

test('P5.2 نفس المفتاح بجسم مختلف ⇒ conflict، لا تنفيذ', () => {
  const f = logFixture();
  try {
    f.log.begin({ key: 'k2', route: 'sale', body: '{"q":1}' });
    f.log.complete({ key: 'k2', status: 200, response: '{}' });

    const other = f.log.begin({ key: 'k2', route: 'sale', body: '{"q":2}' });
    assert.strictEqual(other.state, 'conflict', 'مفتاح واحد لا يخدم عمليتين مختلفتين');
  } finally { f.done(); }
});

test('P5.3 انقطاع بين القصد والنتيجة ⇒ inflight، ولا تنفيذ ثانٍ', () => {
  const f = logFixture();
  try {
    // العملية ماتت بعد كتابة القصد وقبل الردّ: الصف باقٍ بحالة 0.
    assert.strictEqual(f.log.begin({ key: 'k3', route: 'sale', body: '{"q":1}' }).state, 'new');

    const retry = f.log.begin({ key: 'k3', route: 'sale', body: '{"q":1}' });
    assert.strictEqual(retry.state, 'inflight', 'النتيجة غير معروفة — لا نُنفّذ');
    assert.strictEqual(f.log.get('k3').status, 0);
  } finally { f.done(); }
});

test('P5.4 abandon يحرّر الحجز بعد فشل لا أثر له', () => {
  const f = logFixture();
  try {
    f.log.begin({ key: 'k4', route: 'sale', body: '{}' });
    f.log.abandon('k4');
    assert.strictEqual(f.log.get('k4'), null, 'الصف أُزيل');
    assert.strictEqual(f.log.begin({ key: 'k4', route: 'sale', body: '{}' }).state, 'new', 'المفتاح صار حرًّا');
  } finally { f.done(); }
});

test('P5.5 البصمة من الجسم: نفس النصّ نفس البصمة، واختلافه يختلف', () => {
  assert.strictEqual(payloadHash('{"a":1}'), payloadHash('{"a":1}'));
  assert.notStrictEqual(payloadHash('{"a":1}'), payloadHash('{"a":2}'));
  assert.strictEqual(payloadHash(''), payloadHash(undefined));
});

test('P5.6 عبر HTTP: إعادة الطلب تُعيد الردّ المحفوظ ولا تنفّذ مرتين', async () => {
  const f = logFixture();
  let executed = 0;
  const handle = async () => {
    executed += 1;
    return new Response(JSON.stringify({ ok: true, saleId: 77 }), {
      status: 200, headers: { 'content-type': 'application/json' },
    });
  };

  const server = createLanServer({
    handle,
    requestLog: f.log,
    port: BASE,
    bind: ['127.0.0.1'],
    allowUnauthenticated: true, // المُصادِق مُختبَر في P3؛ هنا السجل وحده
  });
  const started = await server.start();
  assert.strictEqual(started.ok, true, JSON.stringify(started));
  const url = `http://127.0.0.1:${started.port}/lan/sale`;
  const send = () => fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-elos-idempotency-key': 'sale-1' },
    body: JSON.stringify({ accessory_id: 1, quantity: 1 }),
  });

  try {
    const first = await send();
    assert.strictEqual(first.status, 200);
    assert.deepStrictEqual(await first.json(), { ok: true, saleId: 77 });
    assert.strictEqual(executed, 1);

    const second = await send();
    assert.strictEqual(second.status, 200);
    assert.deepStrictEqual(await second.json(), { ok: true, saleId: 77 }, 'نفس الردّ');
    assert.strictEqual(second.headers.get('x-elos-idempotent'), 'replay');
    assert.strictEqual(executed, 1, 'لم يُنفَّذ مرتين — لا خصم مزدوج');

    // جسم مختلف بنفس المفتاح ⇒ 409
    const conflict = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-elos-idempotency-key': 'sale-1' },
      body: JSON.stringify({ accessory_id: 1, quantity: 5 }),
    });
    assert.strictEqual(conflict.status, 409);
    assert.strictEqual((await conflict.json()).code, 'IDEMPOTENCY_CONFLICT');
    assert.strictEqual(executed, 1);
  } finally {
    await server.stop();
    f.done();
  }
});

test('P5.7 بلا مفتاح تكرار لا سجل ولا تغيير في السلوك', async () => {
  const f = logFixture();
  let executed = 0;
  const server = createLanServer({
    handle: async () => { executed += 1; return new Response('{"ok":true}', { status: 200 }); },
    requestLog: f.log,
    port: BASE + 3,
    bind: ['127.0.0.1'],
    allowUnauthenticated: true,
  });
  const started = await server.start();
  try {
    for (let i = 0; i < 3; i += 1) {
      const res = await fetch(`http://127.0.0.1:${started.port}/lan/sale`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{}',
      });
      assert.strictEqual(res.status, 200);
    }
    assert.strictEqual(executed, 3, 'ثلاث بيعات مقصودة تُنفَّذ ثلاثًا');
  } finally {
    await server.stop();
    f.done();
  }
});

test('P5.8 5xx لا يُسجَّل: لا شيء وقع فليُعَد', async () => {
  const f = logFixture();
  let executed = 0;
  const server = createLanServer({
    handle: async () => {
      executed += 1;
      return new Response('{"error":"boom"}', { status: 500 });
    },
    requestLog: f.log,
    port: BASE + 6,
    bind: ['127.0.0.1'],
    allowUnauthenticated: true,
  });
  const started = await server.start();
  const send = () => fetch(`http://127.0.0.1:${started.port}/lan/sale`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-elos-idempotency-key': 'boom-1' },
    body: '{}',
  });
  try {
    assert.strictEqual((await send()).status, 500);
    assert.strictEqual((await send()).status, 500);
    assert.strictEqual(executed, 2, 'الفشل يُعاد لا يُحفظ');
    assert.strictEqual(f.log.get('boom-1'), null, 'لا صف باقٍ');
  } finally {
    await server.stop();
    f.done();
  }
});
