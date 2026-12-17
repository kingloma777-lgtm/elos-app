'use strict';

/**
 * P2 — خادم الشبكة المحلية.
 *
 * الحادثة التي يمنعها هذا الملف: `api.js:152` يحوّل طلبات الجهاز الفرعي إلى
 * `http://<ip>:48572`، ولا خادم هناك. و`main.js:468` يلغي كل طلب ليس إلى
 * `127.0.0.1:48572`. فالتطبيق في وضع العميل يموت بلا رسالة.
 *
 * هذه الاختبارات تتكلّم HTTP حقيقيًا على منفذ حقيقي، لا على كائن وهمي:
 * المنفذ جزء من العيب، واختبار لا يفتح مقبسًا لا يثبت شيئًا عنه.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { createLanServer, routeOf, PROTOCOL, MAX_BODY } = require('../src/net/server');
const { createLan } = require('../src/net/index');

const ROOT = path.join(__dirname, '..');

// منفذ بعيد عن المستخدم: مشتق من PID حتى لا يتصادم اختباران متوازيان.
const BASE = 49000 + (process.pid % 400);

/** معالج وهمي: يسجّل ما وصله ويعيد شكل `elos-db` نفسه. */
function fakeHandle(reply) {
  const seen = [];
  const handle = async (request) => {
    const body = await request.text();
    seen.push({
      url: request.url,
      method: request.method,
      body,
      session: request.headers.get('x-session-id') || null,
    });
    return reply(request, body);
  };
  return { handle, seen };
}

const ok200 = (value) => () => new Response(JSON.stringify(value), {
  status: 200,
  headers: { 'content-type': 'application/json' },
});

async function withServer(opts, fn) {
  const server = createLanServer({ port: BASE, bind: ['127.0.0.1'], allowUnauthenticated: true, ...opts });
  const started = await server.start();
  assert.strictEqual(started.ok, true, `الخادم لم يقلع: ${JSON.stringify(started)}`);
  try {
    await fn(started);
  } finally {
    await server.stop();
  }
}

const url = (port, p) => `http://127.0.0.1:${port}${p}`;

test('P2.1 /lan/health يجيب بلا جلسة مقتضبًا: لا منفذ ولا عناوين', async () => {
  const { handle } = fakeHandle(ok200({}));
  await withServer({ handle }, async ({ port }) => {
    const res = await fetch(url(port, '/lan/health'));
    assert.strictEqual(res.status, 200);
    const body = await res.json();
    assert.strictEqual(body.ok, true);
    assert.strictEqual(body.service, 'elos-lan');
    assert.strictEqual(body.protocol, PROTOCOL);
    assert.strictEqual(body.port, undefined, 'لا منفذ لأي متصل');
    assert.strictEqual(body.addresses, undefined, 'لا طوبولوجيا لأي متصل');
    assert.strictEqual(body.uptimeMs, undefined);
    assert.ok(port > 0);
    assert.strictEqual(res.headers.get('x-elos-lan'), String(PROTOCOL));
  });
});

test('P2.2 المسار يُترجم إلى elos-db:// نفسه، والجسم والرؤوس تصل', async () => {
  const { handle, seen } = fakeHandle(ok200({ ok: true }));
  await withServer({ handle }, async ({ port }) => {
    const res = await fetch(url(port, '/lan/api/clients?limit=2'), {
      method: 'POST',
      headers: { 'x-session-id': 'sid-1', 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'أحمد' }),
    });
    assert.strictEqual(res.status, 200);
    assert.strictEqual(seen.length, 1);
    assert.strictEqual(seen[0].url, 'elos-db://api/clients?limit=2', 'نفس شكل المسار الداخلي');
    assert.strictEqual(seen[0].method, 'POST');
    assert.strictEqual(seen[0].body, '{"name":"أحمد"}', 'الجسم يصل كما أُرسل');
    assert.strictEqual(seen[0].session, 'sid-1', 'الجلسة تصل عبر الرأس');
  });
});

test('P2.3 مسار غير منفّذ عبر HTTP يفشل 501 لا 200 — لا نجاح وهمي على الشبكة', async () => {
  // نُمرّر معالج `elos-db` الحقيقي لا وهميًا: العقد نفسه.
  const { createElosDb } = require('../src/main/elos-db');
  const handle = createElosDb({
    backend: () => ({
      app: {}, views: null, slice: {}, returns: {}, devices: {}, clients: {}, inventory: {},
      auth: { userCount: () => 1, session: () => ({ userId: 1, permissions: { resources: { '*': { read: true, write: true } } } }) },
    }),
    counter: () => {},
  });

  await withServer({ handle }, async ({ port }) => {
    const res = await fetch(url(port, '/lan/api/network/no-such-route'));
    assert.strictEqual(res.status, 501, 'غير المنفّذ يفشل صراحةً على الشبكة أيضًا');
    const body = await res.json();
    assert.strictEqual(body.code, 'NOT_IMPLEMENTED');
  });
});

test('P2.4 الجسم فوق 256KB يُرفض 413 ولا يُخزَّن', async () => {
  const { handle, seen } = fakeHandle(ok200({ ok: true }));
  await withServer({ handle }, async ({ port }) => {
    const big = 'x'.repeat(MAX_BODY + 1024);
    const res = await fetch(url(port, '/lan/api/clients'), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: big,
    }).catch((err) => ({ status: 0, err }));

    // إما 413 نظيف، وإما قطع — ولا ثالث: لا يجب أن يصل الجسم للمعالج.
    if (res.status === 0) {
      assert.ok(res.err, 'القطع سبب واضح');
    } else {
      assert.strictEqual(res.status, 413);
      const body = await res.json();
      assert.strictEqual(body.code, 'PAYLOAD_TOO_LARGE');
    }
    assert.strictEqual(seen.length, 0, 'الجسم الكبير لم يصل إلى منطق الأعمال');
  });
});

test('P2.5 أفعال الأعمال الخمسة تمرّ، وغيرها 405 مع allow', async () => {
  // exec-lan: مسارات ديناميكية PUT/PATCH/DELETE (users/:id...) كانت
  // تموت على العميل بحصر GET/POST. المسموح أفعال الأعمال وحدها.
  const { handle } = fakeHandle(ok200({}));
  await withServer({ handle }, async ({ port }) => {
    for (const method of ['PUT', 'PATCH', 'DELETE']) {
      const ok = await fetch(url(port, '/lan/users/1'), { method });
      assert.strictEqual(ok.status, 200, method);
    }
    const res = await fetch(url(port, '/lan/api/clients'), { method: 'OPTIONS' });
    assert.strictEqual(res.status, 405);
    assert.strictEqual(res.headers.get('allow'), 'GET, POST, PUT, PATCH, DELETE');
  });
});

test('P2.6 مسار خارج /lan/ أو محارف مشفَّرة غريبة يُرفض 404', async () => {
  const { handle } = fakeHandle(ok200({}));
  await withServer({ handle }, async ({ port }) => {
    // `..` العادي يُطبَّعه `new URL` **داخل** البادئة فيبقى داخل `/lan/` —
    // وهذا سلوك صحيح لا ثغرة: لا يخرج أحد عن البادئة.
    const inside = await fetch(url(port, '/lan/api/../x'));
    assert.strictEqual(inside.status, 200, 'التطبيع يبقى داخل البادئة');

    // أما ما يحاول الخروج فعلًا — أو محارف لا تصلح لمسار — فيُرفض.
    for (const p of ['/', '/api/clients', '/lan/', '/lan/../secret', '/lan/%2e%2e/secret', '/lan/a%20b']) {
      const res = await fetch(url(port, p));
      assert.strictEqual(res.status, 404, `${p} يجب أن يُرفض`);
    }
  });
});

test('P2.7 سقف التزامن: الزائد 503 BUSY صريح لا انتظار', async () => {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const handle = async () => { await gate; return new Response('{"ok":true}', { status: 200 }); };

  const server = createLanServer({ handle, port: BASE + 20, bind: ['127.0.0.1'], maxConcurrent: 1, allowUnauthenticated: true });
  const started = await server.start();
  assert.strictEqual(started.ok, true);
  try {
    const first = fetch(url(started.port, '/lan/slow'));
    // ننتظر حتى يشغل الأول مكانه
    for (let i = 0; i < 50 && server.status().active === 0; i += 1) {
      await new Promise((r) => setTimeout(r, 10));
    }
    const second = await fetch(url(started.port, '/lan/slow'));
    assert.strictEqual(second.status, 503);
    const body = await second.json();
    assert.strictEqual(body.code, 'BUSY');
    assert.strictEqual(second.headers.get('retry-after'), '1');

    release();
    const done = await first;
    assert.strictEqual(done.status, 200, 'الطلب الأول لم يتأثر بالرفض');
  } finally {
    release();
    await server.stop();
  }
});

test('P2.8 الإيقاف يغلق المنفذ فعلًا', async () => {
  const { handle } = fakeHandle(ok200({}));
  const server = createLanServer({ handle, port: BASE + 40, bind: ['127.0.0.1'], allowUnauthenticated: true });
  const started = await server.start();
  assert.strictEqual(started.ok, true);
  assert.strictEqual(server.status().running, true);

  await server.stop();
  assert.strictEqual(server.status().running, false);
  await assert.rejects(
    fetch(url(started.port, '/lan/health')),
    'المنفذ ما زال يقبل بعد الإيقاف',
  );
});

test('P2.9 منفذ مشغول ⇒ ينتقل إلى التالي داخل المدى', async () => {
  const { handle } = fakeHandle(ok200({}));
  const blocker = createLanServer({ handle, port: BASE + 60, bind: ['127.0.0.1'], allowUnauthenticated: true });
  const a = await blocker.start();
  assert.strictEqual(a.ok, true);
  try {
    const second = createLanServer({ handle, port: BASE + 60, bind: ['127.0.0.1'], allowUnauthenticated: true });
    const b = await second.start();
    try {
      assert.strictEqual(b.ok, true);
      assert.strictEqual(b.port, BASE + 61, 'المنفذ التالي، لا فشل ولا 0.0.0.0');
    } finally { await second.stop(); }
  } finally { await blocker.stop(); }
});

test('P2.10 لا عنوان شامل في الشيفرة — التعليق ليس استماعًا', async () => {
  const raw = fs.readFileSync(path.join(ROOT, 'src', 'net', 'server.js'), 'utf8');
  // نُزيل التعليقات قبل الفحص: «0.0.0.0» مذكورة في تعليق يشرح رفضها،
  // والفحص الساذج كان يعاقب التوثيق على ذكره.
  const code = raw
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/.*$/gm, '$1');

  assert.ok(!/0\.0\.0\.0/.test(code), 'لا عنوان شامل في الشيفرة — كل استماع على عنوان محدّد');
  assert.ok(!/['"`]::['"`]/.test(code), 'لا IPv6 شامل');
  // والاستماع يمرّر عنوانًا دائمًا
  assert.match(code, /server\.listen\(\{ port: tryPort, address, exclusive: true \}\)/);
});

test('P2.11 الخادم لا يقلع على وضع غير المضيف', async () => {
  const lan = createLan({
    handle: ok200({}),
    deviceMode: { current: () => ({ mode: 'client' }) },
  });
  const res = await lan.start();
  assert.strictEqual(res.ok, false);
  assert.strictEqual(res.code, 'NOT_HOST');
  assert.strictEqual(lan.status().running, false, 'لم يُفتح منفذ');

  const standalone = createLan({ handle: ok200({}), deviceMode: { current: () => ({ mode: 'standalone' }) } });
  assert.strictEqual((await standalone.start()).code, 'NOT_HOST');
});

test('P2.12 المضيف يقلع عبر الواجهة، والوضع يُعلَن في الصحة', async () => {
  const lan = createLan({
    handle: ok200({}),
    deviceMode: { current: () => ({ mode: 'host' }) },
    port: BASE + 80,
    bind: ['127.0.0.1'], // آلة البناء قد لا تحمل عنوان محل
    allowUnauthenticated: true,
  });
  const started = await lan.start();
  try {
    assert.strictEqual(started.ok, true, JSON.stringify(started));
    assert.strictEqual(lan.status().running, true);
    const body = await (await fetch(url(started.port, '/lan/health'))).json();
    assert.strictEqual(body.mode, 'host');
    assert.strictEqual(body.protocol, PROTOCOL);
    assert.strictEqual(lan.protocol, PROTOCOL);
  } finally { await lan.stop(); }
  assert.strictEqual(lan.status().running, false);
});

test('P2.13 routeOf: الترجمة والرفض', async () => {
  assert.strictEqual(routeOf('/lan/health'), 'health');
  assert.strictEqual(routeOf('/lan/api/clients/'), 'api/clients');
  assert.strictEqual(routeOf('/lan/api/clients'), 'api/clients');
  assert.strictEqual(routeOf('/lan/'), null);
  assert.strictEqual(routeOf('/other/x'), null);
  assert.strictEqual(routeOf('/lan/../etc'), null);
  assert.strictEqual(routeOf('/lan/a b'), null);
});

test('P2.14 الافتراض الآمن: لا خادم بلا مُصادِق — ولا منفذ يُفتح', async () => {
  // الرفض قبل فتح أي مقبس، فلا نافذة زمنية يكون فيها الخادم مفتوحًا.
  const { handle } = fakeHandle(ok200({}));
  const server = createLanServer({ handle, port: BASE + 100, bind: ['127.0.0.1'] });
  const res = await server.start();
  assert.strictEqual(res.ok, false);
  assert.strictEqual(res.code, 'NO_GUARD');
  assert.strictEqual(server.status().running, false, 'لم يُفتح منفذ');

  await assert.rejects(fetch(url(BASE + 100, '/lan/health')), 'لا شيء يستمع');

  // والاستثناء الصريح يعمل — للاختبار وحده
  const open = createLanServer({ handle, port: BASE + 100, bind: ['127.0.0.1'], allowUnauthenticated: true });
  const started = await open.start();
  assert.strictEqual(started.ok, true);
  await open.stop();
});
