'use strict';

/**
 * P4 — عميل الشبكة المحلية.
 *
 * الحادثة التي يمنعها هذا الملف: في وضع العميل كان `api.js:152` يحوّل
 * الطلبات إلى `http://<ip>:48572` من داخل الريندرر، و`main.js:468` يلغي
 * كل طلب ريندرر ليس إلى `127.0.0.1:48572`. فالتطبيق يموت بلا رسالة، ولا
 * شيء يميّز «لا شبكة» عن «توكن مرفوض» عن «المضيف لا يجيب».
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { tempDir, cleanup } = require('./helpers');
const { createLanClient, backoffMs, CREDENTIALS_FILE, STATES } = require('../src/net/client');
const { createLanRegistry } = require('../src/lan-registry');
const { createLanGuard, HEADERS, PROTOCOL } = require('../src/net/pairing');
const { createLanServer } = require('../src/net/server');
const { openMeta } = require('../src/db/meta');

const BASE = 49900 + (process.pid % 90);

function clientFixture(now) {
  const dir = tempDir('elos-p4-');
  const client = createLanClient({ dataDir: dir, now: now || (() => Date.UTC(2026, 0, 1, 9, 0, 0)) });
  return { dir, client, done: () => cleanup(dir) };
}

const CREDS = {
  deviceId: '11111111-2222-3333-4444-555555555555',
  token: 'a'.repeat(64),
  host: { address: '192.168.1.10', port: 48572 },
  pairedAt: '2026-01-01T09:00:00.000Z',
};

test('P4.1 بلا اقتران: لا محاولة، وحالة صريحة لا «جارٍ الاتصال»', async () => {
  const f = clientFixture();
  try {
    assert.strictEqual(f.client.status().state, STATES.disconnected);
    const res = await f.client.request({ route: 'api/clients' });
    assert.strictEqual(res.ok, false);
    assert.strictEqual(res.code, 'NOT_PAIRED');
    const h = await f.client.health();
    assert.strictEqual(h.code, 'NOT_PAIRED');
  } finally { f.done(); }
});

test('P4.2 الاعتماد يُحفظ 0600 ويُقرأ، والمسح يزيله', () => {
  const f = clientFixture();
  try {
    f.client.save(CREDS);
    const onDisk = path.join(f.dir, CREDENTIALS_FILE);
    assert.ok(fs.existsSync(onDisk));
    if (process.platform !== 'win32') {
      assert.strictEqual(fs.statSync(onDisk).mode & 0o777, 0o600, 'ملف التوكن ليس للقراءة العامة');
    }
    assert.strictEqual(f.client.load().deviceId, CREDS.deviceId);

    f.client.clear();
    assert.strictEqual(f.client.load(), null);
    assert.strictEqual(f.client.status().state, STATES.disconnected);
  } finally { f.done(); }
});

test('P4.3 كل طلب يحمل الرؤوس الخمسة، وnonce جديد في كل مرة', async () => {
  const f = clientFixture();
  try {
    f.client.save(CREDS);
    const seen = [];
    const fakeFetch = async (url, opts) => {
      seen.push({ url, headers: opts.headers });
      return new Response('{"ok":true}', { status: 200 });
    };
    const client = createLanClient({ dataDir: f.dir, fetchImpl: fakeFetch, now: () => 1000 });

    await client.request({ route: 'api/clients', sessionId: 'sid-9' });
    await client.request({ route: 'api/clients', sessionId: 'sid-9' });

    assert.strictEqual(seen[0].url, 'http://192.168.1.10:48572/lan/api/clients');
    for (const key of [HEADERS.protocol, HEADERS.device, HEADERS.token, HEADERS.timestamp, HEADERS.nonce]) {
      assert.ok(seen[0].headers[key], `الرأس ${key} مطلوب`);
    }
    assert.strictEqual(seen[0].headers[HEADERS.protocol], PROTOCOL);
    assert.strictEqual(seen[0].headers['x-session-id'], 'sid-9');
    assert.notStrictEqual(
      seen[0].headers[HEADERS.nonce], seen[1].headers[HEADERS.nonce],
      'nonce مكرّر ⇒ المضيف يرفض الطلب الثاني كإعادة',
    );
  } finally { f.done(); }
});

test('P4.4 401 ⇒ unauthorized، ولا إعادة محاولة صامتة', async () => {
  const f = clientFixture();
  try {
    f.client.save(CREDS);
    const fakeFetch = async () => new Response('{"code":"REVOKED"}', { status: 401 });
    const client = createLanClient({ dataDir: f.dir, fetchImpl: fakeFetch, now: () => 5000 });

    const res = await client.request({ route: 'sale', method: 'POST', body: '{}' });
    assert.strictEqual(res.ok, false);
    assert.strictEqual(res.code, 'REVOKED');
    assert.strictEqual(res.state, STATES.unauthorized);
    assert.strictEqual(client.status().nextRetryAt, null, 'الانتظار لا يصلح توكنًا مرفوضًا');
  } finally { f.done(); }
});

test('P4.5 500 ⇒ degraded مع backoff متزايد، ثم نجاح يعيد connected', async () => {
  let t = 10000;
  const f = clientFixture(() => t);
  try {
    f.client.save(CREDS);
    let mode = 'fail';
    const fakeFetch = async () => (mode === 'fail'
      ? new Response('{"code":"BOOM"}', { status: 500 })
      : new Response('{"ok":true}', { status: 200 }));
    const client = createLanClient({ dataDir: f.dir, fetchImpl: fakeFetch, now: () => t });

    const first = await client.request({ route: 'api/clients' });
    assert.strictEqual(first.code, 'RETRYABLE');
    assert.strictEqual(first.retryAt, t + backoffMs(1));

    // أثناء الانتظار: لا محاولة، وسببها مكتوب
    const blocked = await client.request({ route: 'api/clients' });
    assert.strictEqual(blocked.code, 'BACKOFF');

    t += backoffMs(1);
    const second = await client.request({ route: 'api/clients' });
    assert.strictEqual(second.code, 'RETRYABLE');
    assert.ok(second.retryAt - t >= backoffMs(2), 'التأخير يتزايد');

    t += backoffMs(2);
    mode = 'ok';
    const third = await client.request({ route: 'api/clients' });
    assert.strictEqual(third.ok, true);
    assert.strictEqual(client.status().state, STATES.connected);
    assert.strictEqual(client.status().failures, 0, 'النجاح يصفّر العدّاد');
  } finally { f.done(); }
});

test('P4.6 انقطاع الشبكة ⇒ UNREACHABLE لا استثناء يُسقِط النداء', async () => {
  const f = clientFixture();
  try {
    f.client.save(CREDS);
    const fakeFetch = async () => { throw new Error('ECONNREFUSED'); };
    const client = createLanClient({ dataDir: f.dir, fetchImpl: fakeFetch });
    const res = await client.request({ route: 'api/clients' });
    assert.strictEqual(res.ok, false);
    assert.strictEqual(res.code, 'UNREACHABLE');
    assert.strictEqual(client.status().state, STATES.degraded);
  } finally { f.done(); }
});

test('P4.7 proxy: الفشل يعود حالةً صريحة لا قيمة محايدة', async () => {
  const f = clientFixture();
  try {
    f.client.save(CREDS);
    const fakeFetch = async () => { throw new Error('EHOSTUNREACH'); };
    const client = createLanClient({ dataDir: f.dir, fetchImpl: fakeFetch });

    const res = await client.proxy({
      url: 'elos-db://api/clients',
      method: 'GET',
      headers: new Map([['x-session-id', 'sid']]),
      text: async () => '',
    });
    assert.strictEqual(res.status, 503, 'لا 200 ولا [] — فشل صريح');
    const body = await res.json();
    assert.strictEqual(body.lan, true);
    assert.ok(body.code, 'الرمز يسمّي السبب');
    assert.ok(!Array.isArray(body), 'ليست قائمة فارغة تُقرأ «لا عملاء»');
  } finally { f.done(); }
});

test('P4.8 المسار الكامل: اقتران حقيقي ثم بيع عبر proxy', async () => {
  const dir = tempDir('elos-p4e2e-');
  const meta = openMeta(path.join(dir, 'elos.meta.db'));
  const registry = createLanRegistry({ meta, dataDir: dir });
  registry.provision();
  const guard = createLanGuard({ registry });

  const seen = [];
  const server = createLanServer({
    handle: async (req) => {
      seen.push(req.url);
      return new Response('{"ok":true,"sold":1}', { status: 200 });
    },
    guard,
    pair: (body, ip) => {
      const input = JSON.parse(body || '{}');
      const res = registry.redeemPairRequest({ ...input, name: input.name || ip });
      return res.ok ? { status: 200, value: res } : { status: 401, value: res };
    },
    port: BASE,
    bind: ['127.0.0.1'],
  });

  const started = await server.start();
  assert.strictEqual(started.ok, true, JSON.stringify(started));

  const clientDir = tempDir('elos-p4cli-');
  try {
    const client = createLanClient({ dataDir: clientDir });

    // (أ) اقتران برقم خاطئ يُرفض
    const bad = await client.pair({ address: '127.0.0.1', port: started.port, pin: '000000', name: 'كاشير' });
    assert.strictEqual(bad.ok, false);

    // (ب) اقتران صحيح
    const req = registry.createPairRequest({ ip: '127.0.0.1' });
    const paired = await client.pair({
      address: '127.0.0.1', port: started.port, pin: req.pin, name: 'كاشير الفرع', requestId: req.requestId,
    });
    assert.strictEqual(paired.ok, true, JSON.stringify(paired));
    assert.strictEqual(client.status().state, STATES.connected);

    // (ج) بيع عبر proxy — يصل إلى نفس معالج elos-db
    const res = await client.proxy({
      url: 'elos-db://sale',
      method: 'POST',
      headers: new Map([['x-session-id', 'sid-1']]),
      text: async () => JSON.stringify({ accessory_id: 1, quantity: 1 }),
    });
    assert.strictEqual(res.status, 200);
    assert.deepStrictEqual(await res.json(), { ok: true, sold: 1 });
    assert.deepStrictEqual(seen, ['elos-db://sale']);

    // (د) إلغاء الجهاز ⇒ الطلب التالي 401، والحالة تعلنها
    registry.revoke(paired.deviceId, 'e2e');
    const after = await client.proxy({
      url: 'elos-db://sale',
      method: 'POST',
      headers: new Map([['x-session-id', 'sid-1']]),
      text: async () => '{}',
    });
    assert.strictEqual(after.status, 401);
    assert.strictEqual(client.status().state, STATES.unauthorized);
  } finally {
    await server.stop();
    try { meta.close(); } catch (_e) { /* مغلق */ }
    cleanup(dir);
    cleanup(clientDir);
  }
});

test('P4.9 العميل لا يستمع ولا يفتح منفذًا — هو يسأل فقط', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'net', 'client.js'), 'utf8');
  assert.ok(!/\.listen\(/.test(src), 'لا استماع في العميل');
  assert.ok(!/createServer/.test(src), 'لا خادم في العميل');
});
