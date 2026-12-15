'use strict';

/**
 * عميل الترخيص — t185..t191
 *
 * القاعدة التي يحرسها كل اختبار هنا:
 *
 *   لا قفل إلا بجواب من الخادم. وغياب الجواب — أيًّا كان سببه — بيعٌ.
 *
 * والمفتاح في الاختبارات حقيقي: زوج Ed25519 يُولَّد في الذاكرة، لأن اختبار
 * التوقيع بمفتاح مزيّف لا يختبر شيئًا.
 */

const test = require('node:test');
const assert = require('node:assert');
const crypto = require('node:crypto');

const { AppDatabase } = require('../src/db');
const { createClockMark } = require('../src/backend/clock');
const { createLicenceClient, decide, verifyEnvelope } = require('../src/backend/licence-client');
const { createKeySet, kidOf } = require('../src/backend/trust');
const { tempDir, dbPaths, cleanup } = require('./helpers');

const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');

// بصمة المفتاح تُحسب، لا تُكتب بيد. وهي نفس المعادلة على الخادم، فالاختبار
// لا يمرّ بـ kid مختلف عن الذي يوقّع به الخادم فعلًا.
const TEST_KID = kidOf(publicKey);

// مجموعة ثقة بمدخل واحد، بنفس شكل ما يُحمَّل من الملف المحمول — حتى يمشي
// الاختبار على الطريق الحقيقي (اختيار بـ kid) لا على طريق أقصر منه.
const trust = createKeySet([
  { kid: TEST_KID, publicKey: publicKey.export({ type: 'spki', format: 'pem' }) },
]);

function envelopeFor(payload, key = privateKey) {
  const body = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto.sign(null, Buffer.from(body, 'utf8'), key).toString('base64url');
  const kid = key === privateKey ? TEST_KID : kidOf(crypto.createPublicKey(key));
  return { alg: 'Ed25519', kid, payload: body, sig };
}

function response(status, json, headers = {}) {
  return {
    status,
    ok: status >= 200 && status < 300,
    headers: { get: (k) => headers[String(k).toLowerCase()] || null },
    text: async () => (json === undefined ? '' : JSON.stringify(json)),
  };
}

function fresh() {
  const dir = tempDir('elos-licence-');
  const paths = dbPaths(dir);
  const app = new AppDatabase({ dbPath: paths.dbPath, metaPath: paths.metaPath });
  app.open();
  const clock = createClockMark({ app });
  return { dir, app, clock };
}

const ACTIVE = {
  v: 1,
  kind: 'licence.answer',
  status: 'active',
  licence_id: 12,
  expires_at: '2099-01-01T00:00:00.000Z',
};

test('t185 — حمولة سليمة حالتها active: البيع مسموح', () => {
  const decision = decide({
    envelope: envelopeFor(ACTIVE),
    trust,
    lastGood: null,
    effectiveNow: Date.now(),
  });
  assert.strictEqual(decision.sell, true);
  assert.strictEqual(decision.reason, 'active');
  assert.strictEqual(decision.payload.licence_id, 12);
});

test('t186 — كل أنواع غياب الجواب تعني بِع: انقطاع، مهلة، ٥٠٠، ٤٢٩', async () => {
  const cases = [
    { name: 'انقطاع', transport: async () => { throw Object.assign(new Error('offline'), { code: 'ECONNREFUSED' }); }, expect: 'unreachable' },
    { name: 'مهلة', transport: async () => { throw Object.assign(new Error('aborted'), { name: 'AbortError' }); }, expect: 'timeout' },
    { name: '٥٠٠', transport: async () => response(500, { kind: 'error' }), expect: 'server-error' },
    { name: '٤٢٩', transport: async () => response(429, { kind: 'error' }, { 'retry-after': '30' }), expect: 'rate-limited' },
  ];

  for (const c of cases) {
    const { dir, app, clock } = fresh();
    try {
      const client = createLicenceClient({
        app, baseUrl: 'https://example.test', trust, transport: c.transport, clock,
      });
      const out = await client.activate({ key: 'TMO-X', fingerprint: 'fp-1' });
      assert.strictEqual(out.sell, true, `${c.name}: لا يجوز أن يوقف البيع`);
      assert.strictEqual(out.transport, c.expect, `${c.name}: نوع الفشل يُسمّى`);
    } finally {
      app.close();
      cleanup(dir);
    }
  }
});

test('t187 — توقيع لا يتحقق: يُهمَل، والبيع يستمر، ولا يطمس ما تحقّق قبلًا', () => {
  const forgedKey = crypto.generateKeyPairSync('ed25519').privateKey;
  const forged = envelopeFor({ ...ACTIVE, status: 'suspended' }, forgedKey);

  // توقيع مزيّف لا يُصدَّق أصلًا.
  assert.strictEqual(verifyEnvelope(forged, trust), null);

  // ولا يوقف البيع، ولا يغلب حمولة صحيحة محفوظة.
  const decision = decide({
    envelope: forged,
    trust,
    lastGood: ACTIVE,
    effectiveNow: Date.now(),
  });
  assert.strictEqual(decision.sell, true);
  assert.strictEqual(decision.reason, 'unverifiable');
  assert.strictEqual(decision.payload.status, 'active', 'المحفوظ الصحيح يغلب المزيّف');
});

test('t188 — حمولة سليمة حالتها suspended: توقف، والسبب مذكور', () => {
  const decision = decide({
    envelope: envelopeFor({ ...ACTIVE, status: 'suspended' }),
    trust,
    lastGood: ACTIVE,
    effectiveNow: Date.now(),
  });
  assert.strictEqual(decision.sell, false);
  assert.strictEqual(decision.reason, 'status:suspended');
});

test('t189 — حمولة سليمة منتهية: توقف', () => {
  const now = Date.now();
  const decision = decide({
    envelope: envelopeFor({ ...ACTIVE, expires_at: new Date(now - 60_000).toISOString() }),
    trust,
    lastGood: null,
    effectiveNow: now,
  });
  assert.strictEqual(decision.sell, false);
  assert.strictEqual(decision.reason, 'expired');

  // وترخيص مدى الحياة (`expires_at: null`) لا ينتهي أبدًا.
  const lifetime = decide({
    envelope: envelopeFor({ ...ACTIVE, expires_at: null }),
    trust,
    lastGood: null,
    effectiveNow: now,
  });
  assert.strictEqual(lifetime.sell, true);
});

test('t190 — الإيقاف المحفوظ يصمد أمام نبضة بلا جواب', async () => {
  const { dir, app, clock } = fresh();
  try {
    // أولًا: جواب حقيقي يقول suspended — يُحفظ.
    let mode = 'suspend';
    const transport = async () =>
      mode === 'suspend'
        ? response(200, envelopeFor({ ...ACTIVE, status: 'suspended' }))
        : (() => { throw new Error('offline'); })();

    const client = createLicenceClient({
      app, baseUrl: 'https://example.test', trust, transport, clock,
    });

    const first = await client.activate({ key: 'TMO-X', fingerprint: 'fp-1' });
    assert.strictEqual(first.sell, false, 'الجواب الموقّع يوقف');

    // ثانيًا: الشبكة تسقط. الحكم المحفوظ هو آخر ما تحقّق، فيبقى قائمًا —
    // غياب الجواب لا يفتح ما أغلقه جواب.
    mode = 'offline';
    const offline = await client.heartbeat({});
    assert.strictEqual(offline.sell, false, 'الإيقاف المحفوظ لا يُلغيه انقطاع');
    assert.strictEqual(offline.reason, 'status:suspended');
  } finally {
    app.close();
    cleanup(dir);
  }
});

test('t191 — التفعيل يحفظ الحمولة، وstatus يجيب بلا شبكة', async () => {
  const { dir, app, clock } = fresh();
  try {
    const client = createLicenceClient({
      app,
      baseUrl: 'https://example.test',
      trust,
      transport: async () => response(200, envelopeFor(ACTIVE)),
      clock,
    });

    const out = await client.activate({ key: 'TMO-AAAA', fingerprint: 'fp-9' });
    assert.strictEqual(out.sell, true);

    const state = client.readState();
    assert.strictEqual(state.licenceKey, 'TMO-AAAA');
    assert.strictEqual(state.fingerprint, 'fp-9');

    // بلا شبكة إطلاقًا: الحالة تُقرأ من القرص، وتُحقَّق مرة أخرى عند القراءة.
    const offline = client.status();
    assert.strictEqual(offline.sell, true);
    assert.strictEqual(offline.activated, true);
    assert.strictEqual(offline.payload.licence_id, 12);
  } finally {
    app.close();
    cleanup(dir);
  }
});
