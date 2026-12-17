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

// حمولة مربوطة كما يصدرها الخادم فعلًا: المفتاح والبصمة وزمن الإصدار
// داخل التوقيع. الافتراضية مربوطة بنداء t190 (TMO-X على fp-1).
function activeFor(key, fingerprint, extra = {}) {
  return {
    v: 1,
    kind: 'licence.answer',
    status: 'active',
    licence_id: 12,
    licence_key: key,
    device_fingerprint: fingerprint,
    issued_at: new Date().toISOString(),
    expires_at: '2099-01-01T00:00:00.000Z',
    ...extra,
  };
}

const ACTIVE = activeFor('TMO-X', 'fp-1');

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
      transport: async () => response(200, envelopeFor(activeFor('TMO-AAAA', 'fp-9'))),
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

// ──────────────────────────────────────────────────────────────────
// Audit F2/F3 — ربط المغلّف قبل الحفظ، ونبضة تُنادى فعلًا
// ──────────────────────────────────────────────────────────────────

function clientWith(app, clock, transport) {
  return createLicenceClient({ app, baseUrl: 'https://example.test', trust, transport, clock });
}

test('F3 — مغلّف موقّع لجهاز آخر أو مفتاح آخر لا يُحفظ ولا يسمّم الحالة', async () => {
  const { dir, app, clock } = fresh();
  try {
    let payload = activeFor('TMO-X', 'fp-1');
    const client = clientWith(app, clock, async () => response(200, envelopeFor(payload)));

    const good = await client.activate({ key: 'TMO-X', fingerprint: 'fp-1' });
    assert.strictEqual(good.outcome, 'accepted');
    assert.strictEqual(good.accepted, true);

    // إيقاف موقّع صحيح — لكن لجهاز غيرنا. توقيعه لا يجعله جوابنا.
    payload = activeFor('TMO-X', 'fp-other', { status: 'revoked' });
    const wrongDevice = await client.activate({ key: 'TMO-X', fingerprint: 'fp-1' });
    assert.strictEqual(wrongDevice.outcome, 'rejected-binding');
    assert.strictEqual(wrongDevice.rejected, 'device-mismatch');
    assert.strictEqual(wrongDevice.accepted, false);
    assert.strictEqual(wrongDevice.sell, true, 'الحكم لآخر ما تحقّق، لا لمغلّف غيرنا');
    assert.strictEqual(client.readState().payload.status, 'active', 'الحالة لم تُسمّم');
    assert.strictEqual(client.status().sell, true);

    // ومغلّف لمفتاح آخر غير المرسل.
    payload = activeFor('TMO-OTHER', 'fp-1', { status: 'suspended' });
    const wrongKey = await client.activate({ key: 'TMO-X', fingerprint: 'fp-1' });
    assert.strictEqual(wrongKey.outcome, 'rejected-binding');
    assert.strictEqual(wrongKey.rejected, 'key-mismatch');
    assert.strictEqual(client.readState().licenceKey, 'TMO-X');
    assert.strictEqual(client.readState().payload.status, 'active');
  } finally {
    app.close();
    cleanup(dir);
  }
});

test('F3 — حمولة ناقصة الربط أو مجهولة الحالة أو فاسدة النهاية لا تُحفظ أصلًا', async () => {
  const cases = [
    ['بلا بصمة', { device_fingerprint: null }, 'device-mismatch'],
    ['بلا مفتاح', { licence_key: null }, 'key-mismatch'],
    ['بلا issued_at', { issued_at: null }, 'invalid-issued-at'],
    ['issued_at فاسد', { issued_at: 'ليس تاريخًا' }, 'invalid-issued-at'],
    ['حالة مجهولة', { status: 'weird' }, 'status:unknown'],
    ['نهاية فاسدة', { expires_at: 'ليس تاريخًا' }, 'invalid-expiry'],
    ['active بلا نهاية وليس مدى الحياة', { expires_at: null }, 'invalid-expiry'],
    ['نوع غريب', { kind: 'something.else' }, 'kind-mismatch'],
  ];
  for (const [name, extra, reason] of cases) {
    const { dir, app, clock } = fresh();
    try {
      const payload = activeFor('TMO-X', 'fp-1', extra);
      const client = clientWith(app, clock, async () => response(200, envelopeFor(payload)));
      const out = await client.activate({ key: 'TMO-X', fingerprint: 'fp-1' });
      assert.strictEqual(out.outcome, 'rejected-binding', name);
      assert.strictEqual(out.rejected, reason, name);
      assert.strictEqual(out.accepted, false, name);
      assert.strictEqual(client.readState(), null, `${name}: لا شيء يُحفظ`);
    } finally {
      app.close();
      cleanup(dir);
    }
  }
});

test('F2/F3 — نبضة: الأقدم يُرفض، وإيقاف أحدث موقّع يحلّ محلّ الحالة، والانقطاع يبقيها', async () => {
  const { dir, app, clock } = fresh();
  try {
    const t0 = Date.now();
    let payload = activeFor('TMO-X', 'fp-1', { issued_at: new Date(t0).toISOString() });
    let offline = false;
    const client = clientWith(app, clock, async () => {
      if (offline) throw Object.assign(new Error('offline'), { code: 'ECONNREFUSED' });
      return response(200, envelopeFor(payload));
    });

    const good = await client.activate({ key: 'TMO-X', fingerprint: 'fp-1' });
    assert.strictEqual(good.outcome, 'accepted');
    assert.strictEqual(client.readState().issuedAt, t0, 'عمود issued_at زمن الخادم لا زمن الحفظ');

    // إعادة تشغيل جواب أقدم (ولو كان إيقافًا): لا يمحو الأحدث.
    payload = activeFor('TMO-X', 'fp-1', {
      status: 'revoked', issued_at: new Date(t0 - 60_000).toISOString(),
    });
    const stale = await client.heartbeat({ fingerprint: 'fp-1' });
    assert.strictEqual(stale.outcome, 'rejected-binding');
    assert.strictEqual(stale.rejected, 'stale-envelope');
    assert.strictEqual(stale.sell, true);
    assert.strictEqual(client.readState().payload.status, 'active');

    // إيقاف أحدث موقّع مربوط: يحلّ محلّ الحالة ويوقف.
    payload = activeFor('TMO-X', 'fp-1', {
      status: 'revoked', issued_at: new Date(t0 + 60_000).toISOString(),
    });
    const revoked = await client.heartbeat({ fingerprint: 'fp-1' });
    assert.strictEqual(revoked.outcome, 'accepted');
    assert.strictEqual(revoked.sell, false);
    assert.strictEqual(revoked.reason, 'status:revoked');
    assert.strictEqual(client.readState().payload.status, 'revoked');
    assert.strictEqual(client.gate().allow, false);

    // ثم ينقطع النقل: آخر حالة متحققة تبقى — لا تُفتح ولا تُمحى.
    offline = true;
    const kept = await client.heartbeat({ fingerprint: 'fp-1' });
    assert.strictEqual(kept.outcome, 'fallback-last-good');
    assert.strictEqual(kept.accepted, false);
    assert.strictEqual(kept.sell, false, 'الإيقاف المحفوظ لا يلغيه انقطاع');
    assert.strictEqual(client.readState().payload.status, 'revoked');
  } finally {
    app.close();
    cleanup(dir);
  }
});

test('F3 — فشل النقل رجوعٌ مميّز لا نجاح كاذب، بلا حالة وبها', async () => {
  const { dir, app, clock } = fresh();
  try {
    let offline = true;
    const client = clientWith(app, clock, async () => {
      if (offline) throw Object.assign(new Error('offline'), { code: 'ECONNREFUSED' });
      return response(200, envelopeFor(activeFor('TMO-X', 'fp-1')));
    });

    const noAnswer = await client.activate({ key: 'TMO-X', fingerprint: 'fp-1' });
    assert.strictEqual(noAnswer.outcome, 'no-answer');
    assert.strictEqual(noAnswer.accepted, false);
    assert.strictEqual(noAnswer.sell, true, 'غياب الجواب لا يوقف بيعًا');

    offline = false;
    assert.strictEqual((await client.activate({ key: 'TMO-X', fingerprint: 'fp-1' })).outcome, 'accepted');

    // مفتاح جديد بلا شبكة: الدرج يبيع على القديم، لكن هذا النداء لم ينجح.
    offline = true;
    const fallback = await client.activate({ key: 'TMO-NEW', fingerprint: 'fp-1' });
    assert.strictEqual(fallback.outcome, 'fallback-last-good');
    assert.strictEqual(fallback.accepted, false, 'لا نجاح كاذب على حساب حالة قديمة');
    assert.strictEqual(fallback.sell, true);
    assert.strictEqual(fallback.payload.licence_key, 'TMO-X');
    assert.strictEqual(client.readState().licenceKey, 'TMO-X', 'المفتاح الجديد لم يُحفظ');
  } finally {
    app.close();
    cleanup(dir);
  }
});

test('F3 — التجربة مربوطة بالجهاز وتحمل مفتاحها، وإلا رُفضت بلا حفظ', async () => {
  const { dir, app, clock } = fresh();
  try {
    const ends = new Date(Date.now() + 7 * 86400000).toISOString();
    let payload = activeFor('TMO-TRIAL', 'fp-other', {
      status: 'trial', plan: 'trial', trial_ends_at: ends, expires_at: ends,
    });
    const client = clientWith(app, clock, async () =>
      response(200, envelopeFor(payload), { 'x-temo-trial-reused': '1' }));

    const wrongDevice = await client.startTrial({ fingerprint: 'fp-1' });
    assert.strictEqual(wrongDevice.outcome, 'rejected-binding');
    assert.strictEqual(wrongDevice.rejected, 'device-mismatch');
    assert.strictEqual(wrongDevice.trialEndsAt, null, 'لا نهاية تُقال عن جواب مرفوض');
    assert.strictEqual(wrongDevice.reused, null);
    assert.strictEqual(client.readState(), null);

    payload = { ...payload, device_fingerprint: 'fp-1', licence_key: null };
    const noKey = await client.startTrial({ fingerprint: 'fp-1' });
    assert.strictEqual(noKey.outcome, 'rejected-binding');
    assert.strictEqual(noKey.rejected, 'key-mismatch');
    assert.strictEqual(client.readState(), null);

    payload = { ...payload, licence_key: 'TMO-TRIAL' };
    const good = await client.startTrial({ fingerprint: 'fp-1' });
    assert.strictEqual(good.outcome, 'accepted');
    assert.strictEqual(good.trialEndsAt, ends);
    assert.strictEqual(good.reused, true);
    assert.strictEqual(client.readState().licenceKey, 'TMO-TRIAL', 'مفتاح التجربة محفوظ للنبض');
  } finally {
    app.close();
    cleanup(dir);
  }
});

test('F2 — نبضة بلا مفتاح لا تنادي الشبكة أصلًا', async () => {
  const { dir, app, clock } = fresh();
  try {
    let calls = 0;
    const client = clientWith(app, clock, async () => { calls += 1; return response(200, {}); });
    const out = await client.heartbeat({ fingerprint: 'fp-1' });
    assert.strictEqual(out.outcome, 'skipped-no-key');
    assert.strictEqual(out.accepted, false);
    assert.strictEqual(calls, 0);
  } finally {
    app.close();
    cleanup(dir);
  }
});

test('F2 — المجدوِل: نبضة إقلاع فورية، دورية، بلا مفتاح لا نداء، بلا تراكب، ولا يرمي', async () => {
  const { startLicenceHeartbeat } = require('../src/main/licence');
  const identity = () => ({ fingerprint: 'fp-1', installId: 'i1', hardware: ['h'] });
  let intervalFn = null;
  let cleared = null;
  const timers = {
    setIntervalImpl: (fn) => { intervalFn = fn; return { unref() {} }; },
    clearIntervalImpl: (t) => { cleared = t; },
  };

  // بمفتاح: نبضة الإقلاع تنادي فورًا دون انتظار، والدورية تنادي ثانية.
  let beats = 0;
  const results = [];
  const withKey = startLicenceHeartbeat({
    client: {
      readState: () => ({ licenceKey: 'TMO-X' }),
      heartbeat: async (args) => { beats += 1; assert.strictEqual(args.key, 'TMO-X'); return { outcome: 'accepted' }; },
    },
    identity,
    intervalMs: 1000,
    onResult: (out) => results.push(out.outcome),
    ...timers,
  });
  await withKey.tick();
  assert.strictEqual(beats, 1, 'نبضة الإقلاع حدثت');
  intervalFn();
  await withKey.tick();
  assert.strictEqual(beats, 2, 'النبضة الدورية حدثت');
  assert.deepStrictEqual(results, ['accepted', 'accepted']);
  withKey.stop();
  assert.ok(cleared, 'stop يلغي المؤقّت');

  // بلا مفتاح: لا نداء شبكة.
  let noKeyBeats = 0;
  const noKey = startLicenceHeartbeat({
    client: {
      readState: () => null,
      heartbeat: async () => { noKeyBeats += 1; },
    },
    identity,
    ...timers,
  });
  await noKey.tick();
  intervalFn();
  await noKey.tick();
  assert.strictEqual(noKeyBeats, 0);
  noKey.stop();

  // تراكب: نبضة بطيئة تُسقط المتزامنة معها، والفشل يُبتلع إلى onError.
  let slowBeats = 0;
  let release;
  const errors = [];
  const slow = startLicenceHeartbeat({
    client: {
      readState: () => ({ licenceKey: 'TMO-X' }),
      heartbeat: async () => {
        slowBeats += 1;
        await new Promise((r) => { release = r; });
        throw new Error('boom');
      },
    },
    identity,
    onError: (err) => errors.push(err.message),
    ...timers,
  });
  const first = slow.tick();
  const second = slow.tick();
  assert.strictEqual(first, second, 'نفس النبضة الجارية، لا ثانية فوقها');
  release();
  await first;
  assert.strictEqual(slowBeats, 1);
  assert.deepStrictEqual(errors, ['boom'], 'الفشل يُعلَن ولا يرمي');
  slow.stop();
});

test('converted trial: stale trial_ends_at never stops a paid licence', () => {
  const now = Date.now();
  const past = new Date(now - 86400000).toISOString();
  const future = new Date(now + 365 * 86400000).toISOString();
  const base = {
    kind: 'licence.answer', status: 'active',
    licence_key: 'TMO-X', device_fingerprint: 'fp-1',
  };
  const decidePayload = (payload) => decide({
    envelope: null, trust, lastGood: payload, effectiveNow: now,
    fingerprint: 'fp-1', licenceKey: 'TMO-X',
  });
  // Trial converted to lifetime: perpetual, trial date is history.
  assert.strictEqual(decidePayload({
    ...base, plan: 'lifetime', expires_at: null, trial_ends_at: past,
  }).sell, true);
  // Trial converted to annual: ends at expires_at, not the old trial.
  assert.strictEqual(decidePayload({
    ...base, plan: 'annual', expires_at: future, trial_ends_at: past,
  }).sell, true);
  // A real trial still ends, and a dated plan with no end fails closed.
  assert.strictEqual(decidePayload({
    ...base, status: 'trial', plan: 'trial', expires_at: past, trial_ends_at: past,
  }).reason, 'trial_expired');
  assert.strictEqual(decidePayload({
    ...base, plan: 'annual', expires_at: null, trial_ends_at: null,
  }).reason, 'invalid-expiry');
});
