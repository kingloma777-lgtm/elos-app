'use strict';

/**
 * P3 — الاقتران والمصادقة والسجل.
 *
 * الحادثة التي يمنعها هذا الملف: `license-screen.js:1367` يكتب
 * `localStorage.setItem('elos_mode','client')` و`preload.js` يعرّض
 * `saveClientConfig` كبديل يردّ `Promise.resolve(null)` — فالشاشة تقول
 * «تم الاتصال» ولا يوجد توكن ولا سجل ولا جهاز. أي طلب لاحق كان سيُقبل من
 * أي أحد على الشبكة، أو لا يُقبل من أحد.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const { tempDir, cleanup } = require('./helpers');
const { openMeta } = require('../src/db/meta');
const {
  createLanRegistry, hashToken, EPOCH_FILE,
} = require('../src/lan-registry');
const { createLanGuard, HEADERS, PROTOCOL } = require('../src/net/pairing');
const { createLanServer } = require('../src/net/server');

const BASE = 49500 + (process.pid % 300);

function registryFixture(now) {
  const dir = tempDir('elos-p3-');
  const meta = openMeta(path.join(dir, 'elos.meta.db'));
  const registry = createLanRegistry({
    meta,
    dataDir: dir,
    now: now || (() => Date.UTC(2026, 0, 1, 12, 0, 0)),
  });
  registry.provision();
  return {
    dir, meta, registry,
    done: () => { try { meta.close(); } catch (_e) { /* مغلق */ } cleanup(dir); },
  };
}

/** أجهزة مُقترنة عبر المسار الحقيقي: طلب + استبدال. */
function pairDevice(registry, name = 'كاشير 1') {
  const req = registry.createPairRequest({ ip: '192.168.1.20' });
  const res = registry.redeemPairRequest({ requestId: req.requestId, pin: req.pin, name, platform: 'win32' });
  assert.strictEqual(res.ok, true, JSON.stringify(res));
  return res;
}

test('P3.1 الاقتران ينشئ جهازًا وتوكنًا 32 بايت، ويحفظ البصمة لا التوكن', () => {
  const f = registryFixture();
  try {
    const { deviceId, token } = pairDevice(f.registry);
    assert.match(token, /^[0-9a-f]{64}$/, '32 بايت = 64 محرفًا سادس عشريًا');
    assert.match(deviceId, /^[0-9a-f-]{36}$/);

    const row = f.meta.prepare('SELECT token_hash FROM lan_devices WHERE id = ?').get(deviceId);
    assert.strictEqual(row.token_hash, hashToken(token), 'المحفوظ بصمة');
    assert.ok(!row.token_hash.includes(token), 'التوكن نفسه ليس في القاعدة');
    assert.notStrictEqual(row.token_hash, token);
  } finally { f.done(); }
});

test('P3.2 الرقم السري يُستهلك مرة واحدة، والخطأ يعدّ محاولة', () => {
  const f = registryFixture();
  try {
    const req = f.registry.createPairRequest({ ip: '10.0.0.5' });
    const bad = f.registry.redeemPairRequest({ requestId: req.requestId, pin: '000000', name: 'x' });
    assert.strictEqual(bad.ok, false);
    assert.strictEqual(bad.code, 'BAD_PIN');

    const attempts = f.meta.prepare('SELECT attempts FROM lan_pair_requests WHERE id = ?').get(req.requestId);
    assert.strictEqual(Number(attempts.attempts), 1, 'المحاولة الخاطئة تُعدّ');

    const good = f.registry.redeemPairRequest({ requestId: req.requestId, pin: req.pin, name: 'كاشير' });
    assert.strictEqual(good.ok, true);

    const again = f.registry.redeemPairRequest({ requestId: req.requestId, pin: req.pin, name: 'كاشير 2' });
    assert.strictEqual(again.ok, false, 'الطلب المستهلَك لا يُقترن مرتين');
  } finally { f.done(); }
});

test('P3.3 الرقم السري منتهي الصلاحية لا يعمل', () => {
  let t = Date.UTC(2026, 0, 1, 12, 0, 0);
  const f = registryFixture(() => t);
  try {
    const req = f.registry.createPairRequest({ ip: '10.0.0.6', ttlMs: 120000 });
    t += 121000; // بعد دقيقتين وثانية
    const res = f.registry.redeemPairRequest({ requestId: req.requestId, pin: req.pin, name: 'متأخر' });
    assert.strictEqual(res.ok, false);
    assert.strictEqual(res.code, 'BAD_PIN');
  } finally { f.done(); }
});

test('P3.4 الإلغاء يوقف التوكن فورًا، والجهاز يبقى في السجل', () => {
  const f = registryFixture();
  try {
    const { deviceId, token } = pairDevice(f.registry);
    assert.strictEqual(f.registry.authenticate({ deviceId, token }).ok, true);

    const rev = f.registry.revoke(deviceId, 'stolen');
    assert.strictEqual(rev.ok, true);

    const after = f.registry.authenticate({ deviceId, token });
    assert.strictEqual(after.ok, false);
    assert.strictEqual(after.code, 'REVOKED');

    const listed = f.registry.get(deviceId);
    assert.ok(listed, 'الصف باقٍ للتدقيق');
    assert.strictEqual(listed.revokedReason, 'stolen');
  } finally { f.done(); }
});

test('P3.5 توكن خاطئ أو جهاز مجهول يُرفض بسبب مكتوب', () => {
  const f = registryFixture();
  try {
    const { deviceId, token } = pairDevice(f.registry);
    assert.strictEqual(f.registry.authenticate({ deviceId, token: 'x'.repeat(64) }).code, 'BAD_TOKEN');
    assert.strictEqual(f.registry.authenticate({ deviceId: crypto.randomUUID(), token }).code, 'UNKNOWN_DEVICE');
    assert.strictEqual(f.registry.authenticate({}).code, 'NO_CREDENTIALS');
  } finally { f.done(); }
});

test('P3.6 استعادة ميتاداتا قديمة لا تُحيي جهازًا مُلغى', () => {
  const f = registryFixture();
  try {
    const { deviceId, token } = pairDevice(f.registry);
    f.registry.revoke(deviceId, 'revoked-before-backup');

    // نسخة احتياطية «قديمة»: سجل صفوفه قبل الإلغاء + عدّاد جيل أقدم.
    const snapshot = f.meta.prepare('SELECT * FROM lan_devices').all();
    const oldEpoch = f.registry.epoch();

    // المستخدم يستعيد الملف: الصف يعود بلا إلغاء، والجيل يعود أقدم من الملف.
    f.meta.prepare('UPDATE lan_devices SET revoked_at = NULL, revoked_reason = NULL WHERE id = ?').run(deviceId);
    f.meta.prepare('UPDATE lan_registry SET epoch = ? WHERE id = 1').run(oldEpoch - 1);
    // ملف الجيل خارج مجلد القواعد ما زال يحمل الرقم الأعلى
    fs.writeFileSync(path.join(f.dir, EPOCH_FILE), JSON.stringify({ epoch: oldEpoch + 5 }));

    const out = f.registry.provision();
    assert.strictEqual(out.restored, true, 'الاستعادة اكتُشفت');
    assert.ok(out.revoked >= 1, 'الأجهزة أُعيد إلغاؤها');

    const auth = f.registry.authenticate({ deviceId, token });
    assert.strictEqual(auth.ok, false, 'الجهاز المُلغى لم يُحيا');
    assert.strictEqual(auth.code, 'REVOKED');
    assert.strictEqual(f.registry.get(deviceId).revokedReason, 'restored-metadata');
    assert.deepStrictEqual(snapshot.length, 1);
  } finally { f.done(); }
});

test('P3.7 البوابة: الرؤوس الخمسة، النافذة الزمنية، والإعادة', () => {
  let t = 1_800_000_000_000;
  const f = registryFixture(() => t);
  try {
    const { deviceId, token } = pairDevice(f.registry);
    const guard = createLanGuard({ registry: f.registry, now: () => t });

    const okHeaders = () => new Map([
      [HEADERS.protocol, PROTOCOL],
      [HEADERS.device, deviceId],
      [HEADERS.token, token],
      [HEADERS.timestamp, String(t)],
      [HEADERS.nonce, crypto.randomBytes(8).toString('hex')],
      ['x-session-id', 'sid'],
    ]);

    // (أ) سليم
    const good = guard.verify(okHeaders(), { method: 'GET', route: 'api/clients' });
    assert.strictEqual(good.ok, true, JSON.stringify(good));

    // (ب) بلا بروتوكول
    const noProto = okHeaders(); noProto.delete(HEADERS.protocol);
    assert.strictEqual(guard.verify(noProto, { route: 'api/clients' }).code, 'PROTOCOL_REQUIRED');

    // (ج) بروتوكول مختلف
    const badProto = okHeaders(); badProto.set(HEADERS.protocol, '9');
    assert.strictEqual(guard.verify(badProto, { route: 'api/clients' }).code, 'PROTOCOL_MISMATCH');

    // (د) خارج النافذة ±120 ثانية
    const stale = okHeaders(); stale.set(HEADERS.timestamp, String(t - 121000));
    assert.strictEqual(guard.verify(stale, { route: 'api/clients' }).code, 'STALE_REQUEST');
    const fresh = okHeaders(); fresh.set(HEADERS.timestamp, String(t - 119000));
    assert.strictEqual(guard.verify(fresh, { route: 'api/clients' }).ok, true, 'داخل النافذة مقبول');

    // (هـ) إعادة إرسال نفس الـnonce
    const reused = okHeaders();
    const first = guard.verify(reused, { route: 'api/clients' });
    assert.strictEqual(first.ok, true);
    const second = guard.verify(reused, { route: 'api/clients' });
    assert.strictEqual(second.code, 'REPLAY');

    // (و) توكن خاطئ
    const badToken = okHeaders(); badToken.set(HEADERS.token, 'f'.repeat(64));
    assert.strictEqual(guard.verify(badToken, { route: 'api/clients' }).code, 'BAD_TOKEN');

    // (ز) جهاز ∩ مستخدم: بلا جلسة لا يمرّ
    const noSession = okHeaders(); noSession.delete('x-session-id');
    assert.strictEqual(guard.verify(noSession, { route: 'api/clients' }).code, 'NO_SESSION');
  } finally { f.done(); }
});

test('P3.8 الحدود: 20 طلبًا/ثانية للجهاز، و5 اقترانات/دقيقة للعنوان', () => {
  let t = 1_800_000_000_000;
  const f = registryFixture(() => t);
  try {
    const { deviceId, token } = pairDevice(f.registry);
    const guard = createLanGuard({ registry: f.registry, now: () => t });
    const mk = () => new Map([
      [HEADERS.protocol, PROTOCOL],
      [HEADERS.device, deviceId],
      [HEADERS.token, token],
      [HEADERS.timestamp, String(t)],
      [HEADERS.nonce, crypto.randomBytes(8).toString('hex')],
      ['x-session-id', 'sid'],
    ]);

    for (let i = 0; i < 20; i += 1) {
      assert.strictEqual(guard.verify(mk(), { route: 'api/clients' }).ok, true, `الطلب ${i + 1}`);
    }
    const over = guard.verify(mk(), { route: 'api/clients' });
    assert.strictEqual(over.ok, false);
    assert.strictEqual(over.code, 'RATE_LIMITED');
    assert.strictEqual(over.status, 429);

    // ثانية أخرى ⇒ العدّاد يعود
    t += 1001;
    assert.strictEqual(guard.verify(mk(), { route: 'api/clients' }).ok, true);

    for (let i = 0; i < 5; i += 1) {
      assert.strictEqual(guard.pairAllowed('192.168.1.30', t), true, `الاقتران ${i + 1}`);
    }
    assert.strictEqual(guard.pairAllowed('192.168.1.30', t), false, 'السادس في الدقيقة مرفوض');
    assert.strictEqual(guard.pairAllowed('192.168.1.31', t), true, 'عنوان آخر له عدّاده');
  } finally { f.done(); }
});

test('P3.9 جهاز فرعي لا يطلب مسارات المضيف: 403 OUT_OF_SCOPE', () => {
  const t = 1_800_000_000_000;
  const f = registryFixture(() => t);
  try {
    const { deviceId, token } = pairDevice(f.registry);
    const guard = createLanGuard({ registry: f.registry, now: () => t });
    const mk = () => new Map([
      [HEADERS.protocol, PROTOCOL],
      [HEADERS.device, deviceId],
      [HEADERS.token, token],
      [HEADERS.timestamp, String(t)],
      [HEADERS.nonce, crypto.randomBytes(8).toString('hex')],
      ['x-session-id', 'sid'],
    ]);

    for (const route of ['api/network/pairing-pin', 'api/network/revoke', 'api/backup/export']) {
      const v = guard.verify(mk(), { route });
      assert.strictEqual(v.ok, false, route);
      assert.strictEqual(v.code, 'OUT_OF_SCOPE', route);
      assert.strictEqual(v.status, 403, route);
    }
    // ومسارات البيع تمرّ
    assert.strictEqual(guard.verify(mk(), { route: 'sale' }).ok, true);
  } finally { f.done(); }
});

test('P3.10 المسار الكامل عبر HTTP: اقتران ثم بيع، ورفض بلا توكن', async () => {
  const f = registryFixture();
  const guard = createLanGuard({ registry: f.registry });
  const seen = [];
  const handle = async (request) => {
    seen.push(request.url);
    return new Response(JSON.stringify({ ok: true }), {
      status: 200, headers: { 'content-type': 'application/json' },
    });
  };

  const server = createLanServer({
    handle,
    guard,
    pair: (body, ip) => {
      let input = {};
      try { input = JSON.parse(body || '{}'); } catch (_e) { return { status: 400, value: { code: 'BAD_JSON' } }; }
      const res = f.registry.redeemPairRequest({ ...input, name: input.name || ip });
      if (!res.ok) return { status: 401, value: res };
      return { status: 200, value: res };
    },
    port: BASE,
    bind: ['127.0.0.1'],
  });

  const started = await server.start();
  assert.strictEqual(started.ok, true, JSON.stringify(started));
  const port = started.port;
  const url = (p) => `http://127.0.0.1:${port}${p}`;

  try {
    // (أ) بلا رؤوس ⇒ رفض قبل أي منطق أعمال. البوابة تفحص البروتوكول أولًا،
    // ثم الاعتماد. الاختبار يثبت الاثنين بالترتيب لا واحدًا مخمَّنًا.
    const bare = await fetch(url('/lan/api/clients'));
    assert.strictEqual(bare.status, 400);
    assert.strictEqual((await bare.json()).code, 'PROTOCOL_REQUIRED');

    const noToken = await fetch(url('/lan/api/clients'), {
      headers: { [HEADERS.protocol]: PROTOCOL },
    });
    assert.strictEqual(noToken.status, 401);
    assert.strictEqual((await noToken.json()).code, 'NO_CREDENTIALS');
    assert.strictEqual(seen.length, 0, 'لم يصل شيء إلى منطق الأعمال');

    // (ب) الصحة تبقى عامة
    assert.strictEqual((await fetch(url('/lan/health'))).status, 200);

    // (ج) اقتران
    const req = f.registry.createPairRequest({ ip: '127.0.0.1' });
    const paired = await fetch(url('/lan/pair'), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ requestId: req.requestId, pin: req.pin, name: 'كاشير الفرع' }),
    });
    // نصّ واحد يُقرأ مرة: قراءته في رسالة الفشل ثم `.json()` تُهلك الجسم.
    const pairedText = await paired.text();
    assert.strictEqual(paired.status, 200, pairedText);
    const creds = JSON.parse(pairedText);
    assert.ok(creds.token && creds.deviceId);

    // (د) بيع بتوكن صحيح
    const sale = await fetch(url('/lan/sale'), {
      method: 'POST',
      headers: {
        [HEADERS.protocol]: PROTOCOL,
        [HEADERS.device]: creds.deviceId,
        [HEADERS.token]: creds.token,
        [HEADERS.timestamp]: String(Date.now()),
        [HEADERS.nonce]: crypto.randomBytes(8).toString('hex'),
        'x-session-id': 'sid-1',
        'content-type': 'application/json',
      },
      body: JSON.stringify({ accessory_id: 1, quantity: 1 }),
    });
    assert.strictEqual(sale.status, 200);
    assert.deepStrictEqual(seen, ['elos-db://sale'], 'وصل إلى نفس معالج elos-db');

    // (هـ) نفس الطلب بعد إلغاء الجهاز ⇒ 401 REVOKED
    f.registry.revoke(creds.deviceId, 'test');
    const after = await fetch(url('/lan/sale'), {
      method: 'POST',
      headers: {
        [HEADERS.protocol]: PROTOCOL,
        [HEADERS.device]: creds.deviceId,
        [HEADERS.token]: creds.token,
        [HEADERS.timestamp]: String(Date.now()),
        [HEADERS.nonce]: crypto.randomBytes(8).toString('hex'),
        'x-session-id': 'sid-1',
      },
      body: '{}',
    });
    assert.strictEqual(after.status, 401);
    assert.strictEqual((await after.json()).code, 'REVOKED');
  } finally {
    await server.stop();
    f.done();
  }
});

test('P3.11 لا توكن في السجل نصًّا، ولا توكن في الردود', () => {
  const f = registryFixture();
  try {
    const { deviceId, token } = pairDevice(f.registry);
    const dump = JSON.stringify(f.meta.prepare('SELECT * FROM lan_devices').all());
    assert.ok(!dump.includes(token), 'التوكن ليس في أي عمود');

    const listed = f.registry.list();
    assert.ok(!JSON.stringify(listed).includes(token), 'القائمة لا تُعيد التوكن');
    assert.ok(listed.some((d) => d.deviceId === deviceId));
  } finally { f.done(); }
});
