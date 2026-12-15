'use strict';

/**
 * `GET api/network/local-ips` — تعداد واجهات محلي خالص (الأصل db.js:3310).
 *
 * يثبت: الشكل `{ips:[{name,address}]}` بلا success، التصفية الدقيقة
 * (IPv4 غير داخلي فقط، أي نطاق، ترتيب نظام التشغيل)، صفر اتصالات
 * خارجية/مستمعات، العمومية المحلية بـGET وحده (اكتشاف قبل الدخول)،
 * فعل خاطئ ← 404 Route not found، منع جهاز فرعي عبر LAN (HOST_ONLY)،
 * وعقد ريندرر QR الاقتران (`d.ips` + pickPrimaryIP).
 *
 * ذاتي الاحتواء: لا قاعدة بيانات (backend بديل)، لا شبكة حقيقية
 * (`os.networkInterfaces` مبدَّلة). يُشغَّل منفردًا:
 * `node --test tests/local-ips.test.js`.
 */
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const os = require('node:os');
const http = require('node:http');
const https = require('node:https');
const net = require('node:net');
const dns = require('node:dns');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const { createElosDb, isRegistered, PUBLIC_METHOD } = require(
  path.join(ROOT, 'src', 'main', 'elos-db'));
const { createLanGuard, isHostOnly, HOST_ONLY } = require(
  path.join(ROOT, 'src', 'net', 'pairing'));

const ROUTE = 'api/network/local-ips';
const ADMIN = {
  userId: 1, username: 'admin', role: 'admin', branchId: 0,
  permissions: { resources: { '*': { read: true, write: true, delete: true } } },
};
const ctx = {
  app: { db: { prepare: () => ({ run() {}, get: () => ({ m: 0 }) }) } },
  auth: { session: (sid) => (sid === 'admin-session' ? ADMIN : null) },
  settings: { isSetupCompleted: () => true },
  views: { useBranch() {} },
};
const handler = createElosDb({ backend: () => ctx, counter: () => {} });

async function call(route, { method = 'GET', session } = {}) {
  const headers = {};
  if (session) headers['x-session-id'] = session;
  const res = await handler(new Request(`elos-db://${route}`, { method, headers }));
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch (_e) { json = { __raw: text }; }
  return { status: res.status, json };
}

// واجهات وهمية تغطّي كل فروع التصفية عند الأصل حرفيًا.
const FAKE = {
  'Loopback Pseudo-Interface 1': [
    { family: 'IPv4', internal: true, address: '127.0.0.1' },
    { family: 'IPv6', internal: true, address: '::1' },
  ],
  'Wi-Fi': [
    { family: 'IPv6', internal: false, address: 'fe80::1' },
    { family: 'IPv4', internal: false, address: '192.168.1.20' },
  ],
  Ethernet: [
    { family: 'IPv4', internal: false, address: '192.168.1.10' },
    // family رقمية ليست 'IPv4' — الأصل يقارن نصيًا فيستبعدها.
    { family: 4, internal: false, address: '192.168.1.11' },
  ],
  Tailscale: [{ family: 'IPv4', internal: false, address: '100.64.0.5' }],
  'vEthernet (WSL)': [{ family: 'IPv4', internal: false, address: '172.28.0.1' }],
  'LinkLocal': [{ family: 'IPv4', internal: false, address: '169.254.9.9' }],
  'Public': [{ family: 'IPv4', internal: false, address: '203.0.113.7' }],
  'Empty': [],
};
const EXPECTED = [
  { name: 'Wi-Fi', address: '192.168.1.20' },
  { name: 'Ethernet', address: '192.168.1.10' },
  { name: 'Tailscale', address: '100.64.0.5' },
  { name: 'vEthernet (WSL)', address: '172.28.0.1' },
  { name: 'LinkLocal', address: '169.254.9.9' },
  { name: 'Public', address: '203.0.113.7' },
];

const realInterfaces = os.networkInterfaces;
before(() => { os.networkInterfaces = () => FAKE; });
after(() => { os.networkInterfaces = realInterfaces; });

test('shape + exact reference enumeration (order, any range, no extra fields)', async () => {
  const { status, json } = await call(ROUTE);
  assert.equal(status, 200);
  assert.deepEqual(Object.keys(json), ['ips'], 'no success field, ips only');
  assert.deepEqual(json.ips, EXPECTED);
  for (const ip of json.ips) assert.deepEqual(Object.keys(ip).sort(), ['address', 'name']);
  assert.equal(isRegistered(ROUTE), true);
});

test('public locally by GET only (pre-login discovery, no session)', async () => {
  assert.equal(PUBLIC_METHOD.get(ROUTE), 'GET');
  const { status, json } = await call(ROUTE); // بلا جلسة
  assert.equal(status, 200);
  assert.deepEqual(json.ips, EXPECTED);
});

test('empty interface table -> {ips:[]}, not an error', async () => {
  os.networkInterfaces = () => ({ lo: [{ family: 'IPv4', internal: true, address: '127.0.0.1' }] });
  try {
    const { status, json } = await call(ROUTE);
    assert.equal(status, 200);
    assert.deepEqual(json, { ips: [] });
  } finally { os.networkInterfaces = () => FAKE; }
});

test('enumeration throw -> 500 {error:message} like the reference', async () => {
  os.networkInterfaces = () => { throw new Error('boom-interfaces'); };
  try {
    const { status, json } = await call(ROUTE);
    assert.equal(status, 500);
    assert.deepEqual(json, { error: 'boom-interfaces' });
  } finally { os.networkInterfaces = () => FAKE; }
});

test('no external calls and no listener opened', async () => {
  const touched = [];
  const bomb = (label) => () => { touched.push(label); throw new Error(`external call: ${label}`); };
  const saved = {
    fetch: globalThis.fetch,
    httpRequest: http.request, httpGet: http.get,
    httpsRequest: https.request, httpsGet: https.get,
    netConnect: net.connect, netCreateConnection: net.createConnection,
    netCreateServer: net.createServer,
    dnsLookup: dns.lookup,
  };
  globalThis.fetch = bomb('fetch');
  http.request = bomb('http.request'); http.get = bomb('http.get');
  https.request = bomb('https.request'); https.get = bomb('https.get');
  net.connect = bomb('net.connect'); net.createConnection = bomb('net.createConnection');
  net.createServer = bomb('net.createServer');
  dns.lookup = bomb('dns.lookup');
  try {
    const { status, json } = await call(ROUTE);
    assert.equal(status, 200);
    assert.deepEqual(json.ips, EXPECTED);
  } finally {
    globalThis.fetch = saved.fetch;
    http.request = saved.httpRequest; http.get = saved.httpGet;
    https.request = saved.httpsRequest; https.get = saved.httpsGet;
    net.connect = saved.netConnect; net.createConnection = saved.netCreateConnection;
    net.createServer = saved.netCreateServer;
    dns.lookup = saved.dnsLookup;
  }
  assert.deepEqual(touched, []);
});

test('wrong method -> 404 Route not found (admin session), not 501', async () => {
  for (const method of ['POST', 'PUT', 'DELETE', 'PATCH']) {
    const { status, json } = await call(ROUTE, { method, session: 'admin-session' });
    assert.equal(status, 404, method);
    assert.deepEqual(json, { error: `Route not found: ${ROUTE}` }, method);
  }
  // مقطع زائد بنفس العائلة يسقط 404 أيضًا.
  const extra = await call(`${ROUTE}/x`, { session: 'admin-session' });
  assert.equal(extra.status, 404);
  assert.deepEqual(extra.json, { error: `Route not found: ${ROUTE}/x` });
  // بلا جلسة الفعل الخاطئ يمرّ ببوابة الجلسة أولًا (401) كما الأصل:
  // معالجه قبل البوابة بشرط GET وحده، وغيره يسقط إلى requireAuth.
  const anon = await call(ROUTE, { method: 'POST' });
  assert.equal(anon.status, 401);
});

test('HOST_ONLY: paired sub-device cannot enumerate host topology over LAN', () => {
  assert.ok(HOST_ONLY.includes(ROUTE));
  assert.equal(isHostOnly(ROUTE), true);

  const guardFor = (scope) => createLanGuard({
    registry: {
      authenticate: () => ({ ok: true, device: { scope } }),
      touch() {},
    },
  });
  const headers = (nonce) => ({
    'x-elos-protocol': '1',
    'x-elos-device': 'dev-1',
    'x-elos-token': 'token',
    'x-elos-timestamp': String(Date.now()),
    'x-elos-nonce': nonce,
    'x-session-id': 'admin-session',
  });

  const denied = guardFor('device').verify(headers('n1'), { method: 'GET', route: ROUTE });
  assert.equal(denied.ok, false);
  assert.equal(denied.status, 403);
  assert.equal(denied.code, 'OUT_OF_SCOPE');

  // جهاز بنطاق admin يمرّ، ومسار غير HOST_ONLY يمرّ لجهاز فرعي (ضابط).
  assert.equal(guardFor('admin').verify(headers('n2'), { method: 'GET', route: ROUTE }).ok, true);
  assert.equal(guardFor('device').verify(headers('n3'), { method: 'GET', route: 'clients' }).ok, true);
});

test('pairing QR renderer contract: d.ips + pickPrimaryIP -> address/QR payload', async () => {
  // نسخ منطق الريندرر المورّد (settings.js:2925-2975) كما هو موثّق:
  // ips = d.ips || []، تفضيل اسم واجهة ethernet/en0/eth، وإلا الأول؛
  // النص `<ip>:<port>` وحمولة QR هي `http://<ip>:<port>` وإلا «—».
  const pickPrimaryIP = (ips) =>
    ips.find((i) => /ethernet|إيثرنت|en0|eth/i.test(i.name)) || ips[0] || null;
  const render = (d, port = 48572) => {
    const primary = pickPrimaryIP(d.ips || []);
    return primary
      ? { address: `${primary.address}:${port}`, qr: `http://${primary.address}:${port}` }
      : { address: '—', qr: '—' };
  };

  const { status, json } = await call(ROUTE);
  assert.equal(status, 200);
  // Ethernet تُفضَّل على Wi-Fi رغم ترتيبها الثاني.
  assert.deepEqual(render(json), {
    address: '192.168.1.10:48572',
    qr: 'http://192.168.1.10:48572',
  });
  // بلا واجهة مفضّلة: الأول. واسم عربي «إيثرنت» يُفضَّل أيضًا.
  assert.equal(render({ ips: [{ name: 'Wi-Fi', address: '10.0.0.2' }] }).qr,
    'http://10.0.0.2:48572');
  assert.equal(render({
    ips: [{ name: 'Wi-Fi', address: '10.0.0.2' }, { name: 'إيثرنت', address: '10.0.0.3' }],
  }).address, '10.0.0.3:48572');
  // فارغ/غياب ips هو عرض «—» نفسه الذي كان يظهر مع 501.
  assert.deepEqual(render({ ips: [] }), { address: '—', qr: '—' });
  assert.deepEqual(render({}), { address: '—', qr: '—' });
});
