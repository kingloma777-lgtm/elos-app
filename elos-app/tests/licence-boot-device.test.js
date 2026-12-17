'use strict';

/**
 * بوابة الإقلاع وربط الجهاز — السياسة المعزولة ونسخ القاعدة.
 *
 * عيبٌ أُصلح هنا: `client.gate()` بلا بصمة كان يقارن الحمولة المحفوظة
 * ببصمتها هي، فنسخ قاعدة البيانات إلى جهاز آخر يبيع أوفلاين للأبد.
 * مستدعو الإنتاج يمرّون الآن بـ`licence.gate()` المقاسة على بصمة
 * الجهاز الحالي، وسياسة الإقلاع (`log-only` الموثقة افتراضيًا /
 * `enforce` بقرار مالك) تحسمها دالة واحدة.
 */

const test = require('node:test');
const assert = require('node:assert');
const crypto = require('node:crypto');

const { AppDatabase } = require('../src/db');
const { createLicence, resolveBootGate, bootDecision } = require('../src/main/licence');
const { createKeySet, kidOf } = require('../src/backend/trust');
const { tempDir, dbPaths, cleanup } = require('./helpers');

const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
const KID = kidOf(publicKey);
const trust = createKeySet([
  { kid: KID, publicKey: publicKey.export({ type: 'spki', format: 'pem' }) },
]);

function envelope(payload) {
  const body = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  return {
    alg: 'Ed25519', kid: KID, payload: body,
    sig: crypto.sign(null, Buffer.from(body, 'utf8'), privateKey).toString('base64url'),
  };
}

function answer(payload) {
  return async () => ({
    ok: true, status: 200,
    headers: { get: () => null },
    text: async () => JSON.stringify(envelope(payload)),
  });
}

function licenceOn(app, dir, fingerprint, payload, config) {
  return createLicence({
    app, dataDir: dir, trust,
    transport: answer(payload),
    identity: () => ({ fingerprint, installId: 'i-' + fingerprint, hardware: [] }),
    config,
  });
}

const ACTIVE = {
  v: 1, kind: 'licence.answer', status: 'active', licence_id: 7,
  licence_key: 'TEMO-TEST-KEY', device_fingerprint: 'device-a',
  expires_at: '2099-01-01T00:00:00.000Z',
  issued_at: new Date().toISOString(),
};

test('licence boot: سياسة log-only افتراضية وenforce لا تُخفَّف بالبيئة', () => {
  assert.strictEqual(resolveBootGate(undefined, undefined), 'log-only');
  assert.strictEqual(resolveBootGate('log-only', undefined), 'log-only');
  assert.strictEqual(resolveBootGate('log-only', 'enforce'), 'enforce', 'البيئة تصعّد فقط');
  assert.strictEqual(resolveBootGate('enforce', 'log-only'), 'enforce', 'ولا تخفّف أبدًا');
  assert.strictEqual(resolveBootGate('enforce', undefined), 'enforce');

  assert.strictEqual(bootDecision('log-only', { allow: false, reason: 'expired' }).entry, 'work',
    'الموثّق: يفتح على العمل ويُسجَّل');
  assert.strictEqual(bootDecision('enforce', { allow: false, reason: 'expired' }).entry, 'license');
  assert.strictEqual(bootDecision('enforce', { allow: true, reason: 'active' }).entry, 'work');
});

test('licence boot: نسخ القاعدة لجهاز آخر لا يبيع أوفلاين، والجهاز نفسه يبيع', async () => {
  const dir = tempDir('elos-bootdev-');
  const paths = dbPaths(dir);
  const app = new AppDatabase({ dbPath: paths.dbPath, metaPath: paths.metaPath });
  app.open();
  try {
    const owner = licenceOn(app, dir, 'device-a', ACTIVE, { bootGate: 'log-only' });
    const activated = await owner.client.activate({ key: 'TEMO-TEST-KEY', fingerprint: 'device-a' });
    assert.strictEqual(activated.accepted, true, JSON.stringify(activated));
    assert.strictEqual(owner.gate().allow, true);
    assert.strictEqual(owner.boot().entry, 'work');

    // نفس القاعدة، جهاز آخر (نسخ/نقل): البوابة المقاسة على البصمة
    // الحالية ترفض — هذا هو العيب الذي كان يبيع للأبد.
    const copied = licenceOn(app, dir, 'device-b', ACTIVE, { bootGate: 'log-only' });
    const gate = copied.gate();
    assert.strictEqual(gate.allow, false);
    assert.strictEqual(gate.reason, 'device-mismatch');
    assert.strictEqual(copied.status().sell, false);
    // log-only: الإقلاع يفتح على العمل رغم الرفض (سياسة موثقة)،
    // وenforce يهبط باختلاف الجهاز على شاشة نقل التفعيل كما الأصل —
    // نفس البوابة، قرار مالك واحد.
    assert.strictEqual(copied.boot().entry, 'work');
    const enforced = licenceOn(app, dir, 'device-b', ACTIVE, { bootGate: 'enforce' });
    assert.strictEqual(enforced.boot().entry, 'transfer');
    assert.strictEqual(enforced.boot().policy, 'enforce');
  } finally { cleanup(dir); }
});

test('licence boot: تجديد بالنبضة يمدّ، وإيقاف موقّع يقيّد، وغياب الجواب يبقي', async () => {
  const dir = tempDir('elos-bootdev-');
  const paths = dbPaths(dir);
  const app = new AppDatabase({ dbPath: paths.dbPath, metaPath: paths.metaPath });
  app.open();
  try {
    const soon = {
      ...ACTIVE,
      expires_at: new Date(Date.now() + 60 * 1000).toISOString(),
      issued_at: new Date(Date.now() - 1000).toISOString(),
    };
    const lic = licenceOn(app, dir, 'device-a', soon, { bootGate: 'enforce' });
    await lic.client.activate({ key: 'TEMO-TEST-KEY', fingerprint: 'device-a' });
    assert.strictEqual(lic.gate().allow, true);

    // تجديد: نبضة بحمولة أحدث وانتهاء أبعد تحلّ محلّ المحفوظة.
    const renewed = {
      ...ACTIVE, issued_at: new Date().toISOString(),
    };
    const lic2 = licenceOn(app, dir, 'device-a', renewed, { bootGate: 'enforce' });
    const beat = await lic2.client.heartbeat({ fingerprint: 'device-a' });
    assert.strictEqual(beat.accepted, true, JSON.stringify(beat));
    assert.strictEqual(lic2.gate().allow, true);
    assert.strictEqual(lic2.gate().payload.expires_at, ACTIVE.expires_at);

    // إيقاف موقّع مربوط بالنبضة: البوابة تقيّد فورًا ولو أوفلاين بعدها.
    const suspended = {
      ...ACTIVE, status: 'suspended',
      issued_at: new Date(Date.now() + 1000).toISOString(),
    };
    const lic3 = licenceOn(app, dir, 'device-a', suspended, { bootGate: 'enforce' });
    const stop = await lic3.client.heartbeat({ fingerprint: 'device-a' });
    assert.strictEqual(stop.accepted, true);
    assert.strictEqual(stop.sell, false);
    assert.strictEqual(lic3.gate().allow, false);
    assert.strictEqual(lic3.boot().entry, 'license');
  } finally { cleanup(dir); }
});
