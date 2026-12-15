'use strict';

/**
 * مرساة الثقة — t192..t197
 *
 * القاعدة التي يحرسها كل اختبار هنا:
 *
 *   المفتاح محمول مع التطبيق، ويُختار بـ kid. لا شيء في الجواب يستطيع أن
 *   يقنع العميل بمفتاح.
 *
 * وثلاثة أشياء تُثبت هنا لا تُفترض:
 *   (١) بناء الشحن لا يعرف المفتاح التجريبي إطلاقًا.
 *   (٢) حمولة موقّعة بالمفتاح التجريبي يرفضها عميل الإنتاج — والرفض عن ثقة،
 *       لا عن توقيع فاسد (نُثبت ذلك بقبول نفس الحمولة حين يُضاف المفتاح).
 *   (٣) لا مفتاح خاص في شجرة الدرج يشتقّ إلى مفتاح إنتاج.
 */

const test = require('node:test');
const assert = require('node:assert');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const { loadKeySet, createKeySet, kidOf, DEFAULT_KEYS_PATH } = require('../src/backend/trust');
const { verifyEnvelope, decide, createLicenceClient } = require('../src/backend/licence-client');
const { tempDir, dbPaths, cleanup } = require('./helpers');

const ROOT = path.resolve(__dirname, '..');
const FIXTURE_KEY = path.join(__dirname, 'fixtures', 'licence-test-key.pem');

function testPrivateKey() {
  // التعليقات في أول الملف ليست جزءًا من PEM؛ تُنزع قبل التحليل.
  const raw = fs
    .readFileSync(FIXTURE_KEY, 'utf8')
    .split('\n')
    .filter((line) => !line.trimStart().startsWith('#'))
    .join('\n');
  return crypto.createPrivateKey(raw);
}

function sign(payload, privateKey) {
  const body = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto.sign(null, Buffer.from(body, 'utf8'), privateKey).toString('base64url');
  return {
    alg: 'Ed25519',
    kid: kidOf(crypto.createPublicKey(privateKey)),
    payload: body,
    sig,
  };
}

const ACTIVE = {
  v: 1,
  kind: 'licence.answer',
  status: 'active',
  licence_id: 7,
  expires_at: '2099-01-01T00:00:00.000Z',
};

// ──────────────────────────────────────────────────────────────────
// t192 — المفتاح من المورد المحمول، وبناء الشحن لا يحمل التجريبي
// ──────────────────────────────────────────────────────────────────
test('t192 — مجموعة المفاتيح تُقرأ من المورد المحمول، والافتراضي إنتاج فقط', () => {
  const testKid = kidOf(crypto.createPublicKey(testPrivateKey()));

  const shipping = loadKeySet();
  assert.strictEqual(shipping.includeTest, false, 'بناء الشحن لا يضمّ التجريبي');
  assert.strictEqual(shipping.size, 1, 'مفتاح إنتاج واحد اليوم');
  assert.strictEqual(shipping.has(testKid), false, 'المفتاح التجريبي غير موثوق في الشحن');
  assert.ok(
    path.resolve(shipping.source) === path.resolve(DEFAULT_KEYS_PATH),
    'المصدر هو الملف المحمول: ' + shipping.source
  );
  assert.ok(
    path.resolve(shipping.source).startsWith(ROOT),
    'الملف داخل التطبيق، لا خارجه'
  );

  // وفقط عند الطلب الصريح يُضمّ التجريبي — ولا شيء في البيئة يقلبه.
  const withTest = loadKeySet({ includeTest: true });
  assert.strictEqual(withTest.size, 2);
  assert.strictEqual(withTest.has(testKid), true);

  // ملف مفقود أو kid مخالف لبصمة مفتاحه: خطأ عند التحميل، لا تحقّق صامت.
  assert.throws(() => loadKeySet({ keysPath: path.join(ROOT, 'config', 'nope.json') }), /غير موجود/);

  const prodPem = JSON.parse(fs.readFileSync(DEFAULT_KEYS_PATH, 'utf8')).production[0].publicKey;
  assert.throws(
    () => createKeySet([{ kid: 'deadbeefdeadbeef', publicKey: prodPem }]),
    /لا يطابق/
  );
});

// ──────────────────────────────────────────────────────────────────
// t193 — حمولة موقّعة بالمفتاح التجريبي يرفضها عميل الإنتاج
// ──────────────────────────────────────────────────────────────────
test('t193 — توقيع المفتاح التجريبي مرفوض في عميل الإنتاج، ومقبول حين يُضاف المفتاح', () => {
  const envelope = sign(ACTIVE, testPrivateKey());
  const now = Date.now();

  // عميل الإنتاج: لا يعرف المفتاح، فلا يصدّق الحمولة.
  const shipping = loadKeySet();
  assert.strictEqual(verifyEnvelope(envelope, shipping), null, 'لا تُصدَّق');

  const rejected = decide({ envelope, trust: shipping, lastGood: null, effectiveNow: now });
  assert.strictEqual(rejected.sell, true, 'الرفض لا يوقف بيعًا');
  assert.strictEqual(rejected.reason, 'unverifiable');
  assert.strictEqual(rejected.payload, null, 'ولا تُبنى عليها حالة');

  // ونفس الحمولة، نفس البايتات، تُقبل حين يُضمّ المفتاح: فالرفض كان عن ثقة.
  const withTest = loadKeySet({ includeTest: true });
  const accepted = decide({ envelope, trust: withTest, lastGood: null, effectiveNow: now });
  assert.strictEqual(accepted.reason, 'active', 'الحمولة سليمة في ذاتها');
  assert.strictEqual(accepted.payload.licence_id, 7);
});

// ──────────────────────────────────────────────────────────────────
// t194 — kid مجهول أو غائب أو كاذب: يُرفض قبل التوقيع
// ──────────────────────────────────────────────────────────────────
test('t194 — kid غائب أو مجهول أو كاذب يُرفض، ولو كان التوقيع سليمًا', () => {
  const priv = testPrivateKey();
  const good = sign(ACTIVE, priv);
  const trust = loadKeySet({ includeTest: true });

  // سليم، ثم نعبث بالـ kid وحده.
  assert.ok(verifyEnvelope(good, trust), 'الأصل يتحقق');

  const noKid = { ...good };
  delete noKid.kid;
  assert.strictEqual(verifyEnvelope(noKid, trust), null, 'بلا kid: مرفوض');

  assert.strictEqual(
    verifyEnvelope({ ...good, kid: '' }, trust),
    null,
    'kid فارغ: مرفوض'
  );

  assert.strictEqual(
    verifyEnvelope({ ...good, kid: 'deadbeefdeadbeef' }, trust),
    null,
    'kid ليس في المجموعة: مرفوض'
  );

  // kid يكذب: يقول إنه مفتاح الإنتاج، والتوقيع بمفتاح آخر. يُختار مفتاح
  // الإنتاج بحسب الـ kid، فيفشل التحقق — ولا يُجرَّب غيره.
  const prodKid = loadKeySet().kids[0];
  assert.strictEqual(
    verifyEnvelope({ ...good, kid: prodKid }, trust),
    null,
    'kid كاذب: مرفوض'
  );

  // والحالة التي تكشف «جرّب أي مفتاح حتى ينجح أحدها»: المفتاح الذي وقّع هو
  // **أول** مفتاح في المجموعة، والـ kid ليس فيها. من يجرّب المفاتيح كلها
  // ينجح هنا؛ والصحيح أن يُرفض، لأن الـ kid هو الإقرار بأي مفتاح وُقّع.
  const first = crypto.generateKeyPairSync('ed25519');
  const second = crypto.generateKeyPairSync('ed25519');
  const ordered = createKeySet(
    [first, second].map((pair) => ({
      kid: kidOf(pair.publicKey),
      publicKey: pair.publicKey.export({ type: 'spki', format: 'pem' }),
    }))
  );
  const byFirst = sign(ACTIVE, first.privateKey);
  assert.ok(verifyEnvelope(byFirst, ordered), 'بـ kid الصحيح: يتحقق');
  assert.strictEqual(
    verifyEnvelope({ ...byFirst, kid: 'deadbeefdeadbeef' }, ordered),
    null,
    'أول مفتاح + kid غريب: مرفوض — لا تُجرَّب المفاتيح كلها'
  );
});

// ──────────────────────────────────────────────────────────────────
// t195 — التدوير: مجموعة فيها الحالي والسابق تقبل الاثنين
// ──────────────────────────────────────────────────────────────────
test('t195 — التدوير: المجموعة تقبل الحالي والسابق، ومن لم يُحدَّث يرفض الجديد', () => {
  const current = crypto.generateKeyPairSync('ed25519');
  const previous = crypto.generateKeyPairSync('ed25519');

  const entry = (pair) => ({
    kid: kidOf(pair.publicKey),
    publicKey: pair.publicKey.export({ type: 'spki', format: 'pem' }),
  });

  const rotated = createKeySet([entry(current), entry(previous)], { source: 'rotation' });
  assert.strictEqual(rotated.size, 2);
  assert.strictEqual(rotated.kids[0], entry(current).kid, 'الأول هو الحالي — ترتيب الثقة');

  const now = Date.now();
  const byCurrent = sign(ACTIVE, current.privateKey);
  const byPrevious = sign(ACTIVE, previous.privateKey);

  assert.strictEqual(decide({ envelope: byCurrent, trust: rotated, lastGood: null, effectiveNow: now }).reason, 'active');
  assert.strictEqual(
    decide({ envelope: byPrevious, trust: rotated, lastGood: null, effectiveNow: now }).reason,
    'active',
    'السابق مقبول أثناء التدوير'
  );

  // ومن لم يستلم المفتاح الجديد بعد يرفضه — وهذا هو سبب القاعدة: انشر
  // المفتاح الجديد على العملاء أولًا، ثم حوّل الخادم إلى التوقيع به.
  const stale = createKeySet([entry(previous)], { source: 'stale' });
  assert.strictEqual(verifyEnvelope(byCurrent, stale), null, 'عميل قديم يرفض الجديد');

  // وبعد انتهاء التدوير يُسقط السابق: صار مرفوضًا.
  const afterRotation = createKeySet([entry(current)], { source: 'after' });
  assert.strictEqual(verifyEnvelope(byPrevious, afterRotation), null, 'السابق يُسقط بعد التدوير');
});

// ──────────────────────────────────────────────────────────────────
// t196 — لا مفتاح خاص في شجرة الدرج يشتقّ إلى مفتاح إنتاج
// ──────────────────────────────────────────────────────────────────
test('t196 — لا مفتاح خاص في الشجرة كلها يشتقّ إلى مفتاح إنتاج', () => {
  const SKIP = new Set(['node_modules', '.git', 'tmp', '.workbuddy-ai']);
  const MARK = Buffer.from('-----BEGIN PRIVATE KEY-----', 'utf8');

  const files = [];
  (function walk(dir) {
    for (const name of fs.readdirSync(dir, { withFileTypes: true })) {
      if (SKIP.has(name.name)) continue;
      const full = path.join(dir, name.name);
      if (name.isDirectory()) walk(full);
      else if (name.isFile()) files.push(full);
    }
  })(ROOT);

  assert.ok(files.length > 50, 'المسح وجد ملفات (' + files.length + ')');

  const productionKids = new Set(loadKeySet().kids);
  const withPrivate = [];

  for (const file of files) {
    let buf;
    try {
      buf = fs.readFileSync(file);
    } catch (_err) {
      continue;
    }
    if (buf.indexOf(MARK) === -1) continue;

    // العلامة وحدها ليست مفتاحًا: هذا الملف نفسه يذكرها في تعبير نمطي.
    // المفتاح هو كتلة PEM تُحلَّل فعلًا.
    const text = buf.toString('utf8');
    const blocks = text.match(/-----BEGIN PRIVATE KEY-----[\s\S]*?-----END PRIVATE KEY-----/g) || [];
    let parsed = 0;

    for (const block of blocks) {
      let kid;
      try {
        kid = kidOf(crypto.createPrivateKey(block));
      } catch (_err) {
        continue; // ليست PEM سليمة — ليست مفتاحًا يُستخدم
      }
      parsed += 1;
      assert.strictEqual(
        productionKids.has(kid),
        false,
        'مفتاح إنتاج خاص موجود في ' + path.relative(ROOT, file) + ' (kid ' + kid + ')'
      );
    }

    if (parsed > 0) withPrivate.push(file);
  }

  // والمفتاح الخاص الوحيد المسموح هو التجريبي المعلن — ملف واحد، باسمه.
  const allowed = new Set([path.resolve(FIXTURE_KEY)]);
  for (const file of withPrivate) {
    assert.ok(
      allowed.has(path.resolve(file)),
      'مفتاح خاص غير معلن: ' + path.relative(ROOT, file)
    );
  }
  assert.strictEqual(withPrivate.length, 1, 'مفتاح خاص واحد في الشجرة: التجريبي');
});

// ──────────────────────────────────────────────────────────────────
// t197 — الردّ لا يستطيع أن يورّد مفتاحًا
// ──────────────────────────────────────────────────────────────────
test('t197 — ردٌّ يحمل مفتاحه الخاص لا يُقنع العميل', async () => {
  const attacker = crypto.generateKeyPairSync('ed25519');
  const shipping = loadKeySet();
  const prodKid = shipping.kids[0];

  // المهاجم يوقّع بمفتاحه، ويكذب في kid، ويُرفق مفتاحه العام في الردّ
  // ليقول: «تحقّق بهذا». العميل لا ينظر إلى الحقل أصلًا.
  const body = Buffer.from(JSON.stringify(ACTIVE), 'utf8').toString('base64url');
  const sig = crypto
    .sign(null, Buffer.from(body, 'utf8'), attacker.privateKey)
    .toString('base64url');
  const hostile = {
    alg: 'Ed25519',
    kid: prodKid,
    payload: body,
    sig,
    public_key: attacker.publicKey.export({ type: 'spki', format: 'pem' }),
    publicKey: attacker.publicKey.export({ type: 'spki', format: 'pem' }),
    keys: { [prodKid]: attacker.publicKey.export({ type: 'spki', format: 'pem' }) },
  };

  assert.strictEqual(verifyEnvelope(hostile, shipping), null, 'المفتاح المورّد لا يُقرأ');

  // ونفس الهجوم بلا kid أصلًا: بعض العملاء الساذجين يقبلون حمولة بلا kid
  // إذا وجدوا مفتاحًا في الردّ. هذا العميل يرفض قبل أن ينظر إلى التوقيع.
  const noKid = { ...hostile };
  delete noKid.kid;
  assert.strictEqual(
    verifyEnvelope(noKid, shipping),
    null,
    'بلا kid ومع مفتاح مورّد: مرفوض'
  );

  const dir = tempDir('elos-trust-');
  const app = new (require('../src/db').AppDatabase)({ ...dbPaths(dir) });
  app.open();
  try {
    const client = createLicenceClient({
      app,
      baseUrl: 'https://example.test',
      trust: shipping,
      transport: async () => ({
        status: 200,
        ok: true,
        headers: { get: () => null },
        text: async () => JSON.stringify(hostile),
      }),
    });

    const out = await client.activate({ key: 'TMO-X', fingerprint: 'fp-1' });
    assert.strictEqual(out.reason, 'unverifiable', 'الردّ العدائي لا يُصدَّق');
    assert.strictEqual(out.sell, true, 'ولا يوقف بيعًا');
    assert.strictEqual(client.readState(), null, 'ولا يُحفظ منه شيء');
  } finally {
    app.close();
    cleanup(dir);
  }
});
