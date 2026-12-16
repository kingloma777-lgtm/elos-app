'use strict';

/**
 * هوية الجهاز والتجربة — t198..t203
 *
 * القاعدتان المحروستان هنا:
 *
 *   (١) بصمة لا تمنع بيعة ولا تقفل شيئًا. قرارها الوحيد: هل تُربط الرخصة
 *       بهذا الجهاز، أم يحتاج إنسان أن ينظر.
 *   (٢) التجربة تُنهي **البرنامج**، ولا تمسّ **البيانات**. والفحص الحقيقي
 *       لهذا ليس كلامًا: بصمة ملف القاعدة قبل الانتهاء، وبعده.
 */

const test = require('node:test');
const assert = require('node:assert');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const { AppDatabase } = require('../src/db');
const { createClockMark } = require('../src/backend/clock');
const { createLicenceClient, decide } = require('../src/backend/licence-client');
const { createKeySet, kidOf } = require('../src/backend/trust');
const { deviceIdentity, hardware, readOrCreateInstallId, installIdPath } = require('../src/backend/device-id');
const { tempDir, dbPaths, cleanup } = require('./helpers');

const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
const KID = kidOf(publicKey);
const trust = createKeySet([{ kid: KID, publicKey: publicKey.export({ type: 'spki', format: 'pem' }) }]);

function sign(payload) {
  const body = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto.sign(null, Buffer.from(body, 'utf8'), privateKey).toString('base64url');
  return { alg: 'Ed25519', kid: KID, payload: body, sig };
}

function response(status, json, headers = {}) {
  return {
    status,
    ok: status >= 200 && status < 300,
    headers: { get: (k) => headers[String(k).toLowerCase()] ?? null },
    text: async () => (json === undefined ? '' : JSON.stringify(json)),
  };
}

function fresh() {
  const dir = tempDir('elos-device-');
  const paths = dbPaths(dir);
  const app = new AppDatabase({ dbPath: paths.dbPath, metaPath: paths.metaPath });
  app.open();
  return { dir, app, clock: createClockMark({ app }), paths };
}

const ACTIVE = {
  v: 1,
  kind: 'licence.answer',
  status: 'active',
  licence_id: 21,
  expires_at: '2099-01-01T00:00:00.000Z',
};

// ──────────────────────────────────────────────────────────────────
// t198 — رقم التنصيب: ١٢٨ بت، يُولَّد مرة، ويصمد
// ──────────────────────────────────────────────────────────────────
test('t198 — رقم التنصيب ١٢٨ بت، يُولَّد مرة واحدة، ولا يُولَّد بديل صامت لملف تالف', () => {
  const dir = tempDir('elos-install-');
  try {
    const first = readOrCreateInstallId(dir);
    assert.match(first.installId, /^[0-9a-f]{32}$/, '٣٢ حرفًا ست عشريًا = ١٢٨ بت');
    assert.strictEqual(first.created, true, 'أول مرة: أُنشئ');

    const second = readOrCreateInstallId(dir);
    assert.strictEqual(second.installId, first.installId, 'يقرأ نفسه في المرة الثانية');
    assert.strictEqual(second.created, false, 'ولا يُنشئ ثانيًا');

    // ملف تالف لا يُستبدل بصمت: الاستبدال يمحو الأثر بدل أن يُظهره.
    fs.writeFileSync(installIdPath(dir), '{ليس JSON');
    assert.throws(() => readOrCreateInstallId(dir), /تالف/, 'التالف يُرمى، لا يُستبدل');

    // ومجلدان مختلفان يعطيان رقمين مختلفين — وإلا لكان رقمًا ثابتًا في الحزمة.
    const other = tempDir('elos-install-');
    try {
      assert.notStrictEqual(readOrCreateInstallId(other).installId, first.installId);
    } finally {
      cleanup(other);
    }
  } finally {
    cleanup(dir);
  }
});

// ──────────────────────────────────────────────────────────────────
// t199 — بصمة العتاد: مجزّأة، ثابتة، وتُعدّ لا تُقارن
// ──────────────────────────────────────────────────────────────────
test('t199 — بصمة العتاد مجزّأة وثابتة، وتغيير إشارة واحدة يترك اثنتين', () => {
  const a = hardware({ hostname: 'till-1', cpu: 'i5', memory: '16', platform: 'win32/x64' });
  const again = hardware({ hostname: 'till-1', cpu: 'i5', memory: '16', platform: 'win32/x64' });
  const upgraded = hardware({ hostname: 'till-1', cpu: 'i5', memory: '32', platform: 'win32/x64' });
  const other = hardware({ hostname: 'till-9', cpu: 'ryzen', memory: '8', platform: 'win32/x64' });

  assert.strictEqual(a.id, again.id, 'نفس الإشارات: نفس البصمة');
  assert.strictEqual(a.evidence.length, 3, 'ثلاث إشارات دليل');
  assert.notStrictEqual(a.id, upgraded.id, 'ترقية رام تغيّر البصمة الكاملة');

  // لكن الدليل يبقى متقاطعًا: اثنتان من ثلاث — وهو ما يسمح بإعادة الربط.
  const shared = a.evidence.filter((part) => upgraded.evidence.includes(part));
  assert.strictEqual(shared.length, 2, '٢ من ٣ بعد ترقية');
  const disjoint = a.evidence.filter((part) => other.evidence.includes(part));
  assert.strictEqual(disjoint.length, 0, 'جهاز آخر: لا شيء مشترك');

  // ولا إشارة خام تخرج: كل دليل بصمة، وليس اسمًا.
  for (const part of a.evidence) assert.match(part, /^[0-9a-f]{64}$/);
  assert.strictEqual(a.evidence.includes('till-1'), false, 'اسم الجهاز لا يُرسَل');
});

// ──────────────────────────────────────────────────────────────────
// t200 — التفعيل يرسل الهويتين، و٤٠٩ لا يوقف بيعًا
// ──────────────────────────────────────────────────────────────────
test('t200 — التفعيل يرسل رقم التنصيب والدليل، و٤٠٩ لا يوقف بيعًا ولا يطمس المحفوظ', async () => {
  const { dir, app, clock } = fresh();
  try {
    const identity = deviceIdentity({ dataDir: dir });
    let seen = null;
    let mode = 'ok';

    const transport = async (url, init) => {
      seen = { url, body: JSON.parse(init.body) };
      if (mode === 'conflict') {
        return response(409, { kind: 'error', code: 'DEVICE_CONFLICT', action: 'operator_required' });
      }
      return response(200, sign({ ...ACTIVE, licence_key: 'TMO-A', device_fingerprint: identity.fingerprint, issued_at: new Date().toISOString() }));
    };

    const client = createLicenceClient({ app, baseUrl: 'https://example.test', trust, transport, clock });

    const ok = await client.activate({
      key: 'TMO-A',
      fingerprint: identity.fingerprint,
      installId: identity.installId,
      hardware: identity.hardware,
    });
    assert.strictEqual(ok.sell, true);
    assert.strictEqual(seen.body.install_id, identity.installId, 'رقم التنصيب يُرسَل');
    assert.deepStrictEqual(seen.body.hardware, identity.hardware, 'والدليل يُرسَل');
    assert.strictEqual(seen.body.device_fingerprint, identity.fingerprint);

    // ثم ينشب تعارض: الجهاز القديم يظل يبيع، وما تحقّق سابقًا لا يُطمس.
    mode = 'conflict';
    const conflicted = await client.activate({
      key: 'TMO-A',
      fingerprint: identity.fingerprint,
      installId: identity.installId,
      hardware: identity.hardware,
    });
    assert.strictEqual(conflicted.sell, true, '٤٠٩ لا يوقف بيعة');
    assert.strictEqual(conflicted.transport, 'device-conflict');
    assert.ok(conflicted.conflict, 'والجواب يُمرَّر ليقرأه إنسان');
    assert.strictEqual(conflicted.payload.licence_id, 21, 'المحفوظ الصحيح باقٍ');
    assert.strictEqual(client.gate().allow, true, 'والشِل يبقى مفتوحًا');
  } finally {
    app.close();
    cleanup(dir);
  }
});

// ──────────────────────────────────────────────────────────────────
// t201 — التجربة تمشي على نفس مسار الترخيص
// ──────────────────────────────────────────────────────────────────
test('t201 — start-trial يتحقق ويحفظ كأي ظرف، ويقرأ «مُعادة» من الرأس', async () => {
  const { dir, app, clock } = fresh();
  try {
    const identity = deviceIdentity({ dataDir: dir });
    const trialPayload = {
      ...ACTIVE,
      licence_key: 'TMO-TRIAL',
      device_fingerprint: identity.fingerprint,
      issued_at: new Date().toISOString(),
      plan: 'trial',
      trial_ends_at: new Date(Date.now() + 7 * 86400000).toISOString(),
      expires_at: new Date(Date.now() + 7 * 86400000).toISOString(),
    };

    let called = null;
    const client = createLicenceClient({
      app,
      baseUrl: 'https://example.test',
      trust,
      clock,
      transport: async (url, init) => {
        called = { url, body: JSON.parse(init.body) };
        return response(200, sign(trialPayload), { 'x-temo-trial-reused': '1' });
      },
    });

    const out = await client.startTrial({
      fingerprint: identity.fingerprint,
      installId: identity.installId,
      hardware: identity.hardware,
      appVersion: '0.1.0',
    });

    assert.ok(called.url.endsWith('/api/licence/start-trial'));
    assert.strictEqual(called.body.install_id, identity.installId);
    assert.strictEqual(out.sell, true, 'التجربة تبيع');
    assert.strictEqual(out.reason, 'active');
    assert.strictEqual(out.reused, true, 'الرأس يُقرأ');
    assert.strictEqual(out.trialEndsAt, trialPayload.trial_ends_at);

    // ومحفوظة كما يُحفظ أي ظرف: `status()` بلا شبكة يعرفها.
    const offline = client.status();
    assert.strictEqual(offline.payload.plan, 'trial');
    assert.strictEqual(offline.payload.trial_ends_at, trialPayload.trial_ends_at);
  } finally {
    app.close();
    cleanup(dir);
  }
});

// ──────────────────────────────────────────────────────────────────
// t202 — الانتهاء: مسار واحد، واسمان
// ──────────────────────────────────────────────────────────────────
test('t202 — التجربة تنتهي بنفس كود الترخيص، والاسم وحده يختلف', () => {
  const now = Date.now();
  const past = new Date(now - 60_000).toISOString();
  const future = new Date(now + 60_000).toISOString();

  // تجربة منتهية.
  const trial = decide({
    envelope: sign({ ...ACTIVE, plan: 'trial', trial_ends_at: past, expires_at: past }),
    trust,
    lastGood: null,
    effectiveNow: now,
  });
  assert.strictEqual(trial.sell, false);
  assert.strictEqual(trial.reason, 'trial_expired', 'التجربة تُسمّى تجربة');

  // ترخيص منتهٍ: نفس الفحص، اسم آخر.
  const licence = decide({
    envelope: sign({ ...ACTIVE, expires_at: past }),
    trust,
    lastGood: null,
    effectiveNow: now,
  });
  assert.strictEqual(licence.sell, false);
  assert.strictEqual(licence.reason, 'expired');

  // وتجربة لم تنته بعد تبيع.
  const running = decide({
    envelope: sign({ ...ACTIVE, plan: 'trial', trial_ends_at: future, expires_at: future }),
    trust,
    lastGood: null,
    effectiveNow: now,
  });
  assert.strictEqual(running.sell, true);

  // وترخيص مدى الحياة لا ينتهي: لا تاريخ، فلا فحص.
  const lifetime = decide({
    envelope: sign({ ...ACTIVE, expires_at: null, trial_ends_at: null }),
    trust,
    lastGood: null,
    effectiveNow: now,
  });
  assert.strictEqual(lifetime.sell, true);
});

// ──────────────────────────────────────────────────────────────────
// t203 — التجربة تُنهي البرنامج، ولا تمسّ البيانات
// ──────────────────────────────────────────────────────────────────
test('t203 — التجربة تنتهي: الشِل يُغلق، وبصمة ملف القاعدة لا تتغيّر', async () => {
  const { dir, app, clock, paths } = fresh();
  try {
    const identity = deviceIdentity({ dataDir: dir });

    // بضاعة وبيعة حقيقية، حتى يكون للملف شيء يستحق الحفظ.
    app.db
      .prepare('INSERT INTO accessories (name, sale_price, quantity) VALUES (?,?,?)')
      .run('شاحن', 500, 40);
    const before = fs.readFileSync(paths.dbPath);
    const hashBefore = crypto.createHash('sha256').update(before).digest('hex');

    // ترخيص تجربة ينتهي بعد ساعة من الآن.
    const endsAt = new Date(Date.now() + 3600_000).toISOString();
    const client = createLicenceClient({
      app,
      baseUrl: 'https://example.test',
      trust,
      clock,
      transport: async () =>
        response(200, sign({ ...ACTIVE, licence_key: 'TMO-TRIAL', device_fingerprint: identity.fingerprint, issued_at: new Date().toISOString(), plan: 'trial', trial_ends_at: endsAt, expires_at: endsAt })),
    });

    const started = await client.startTrial({
      fingerprint: identity.fingerprint,
      installId: identity.installId,
      hardware: identity.hardware,
    });
    assert.strictEqual(started.sell, true, 'قبل الانتهاء: يبيع');
    assert.strictEqual(client.gate().allow, true, 'والشِل مفتوح');

    // ثم يمضي الوقت. بصمة الساعة تُقدَّم بيد، لا بساعة النظام — الاختبار
    // لا يعبث بساعة الجهاز ولا ينتظر ساعة.
    const after = createClockMark({ app, now: () => Date.parse(endsAt) + 1000 });
    after.observe();

    const late = createLicenceClient({
      app,
      baseUrl: 'https://example.test',
      trust,
      clock: after,
      transport: async () => {
        throw Object.assign(new Error('offline'), { code: 'ECONNREFUSED' });
      },
    });

    const gate = late.gate();
    assert.strictEqual(gate.allow, false, 'بعد الانتهاء: الشِل مغلق');
    assert.strictEqual(gate.reason, 'trial_expired', 'والسبب مذكور');

    // وهنا العهد: البيانات كما هي، بايتًا بايتًا.
    const hashAfter = crypto
      .createHash('sha256')
      .update(fs.readFileSync(paths.dbPath))
      .digest('hex');
    assert.strictEqual(hashAfter, hashBefore, 'ملف القاعدة لم يتغيّر بحرف');

    // والبضاعة لا تزال هناك، تُقرأ بعد الإغلاق.
    const row = app.db.prepare('SELECT name, quantity FROM accessories WHERE name = ?').get('شاحن');
    assert.strictEqual(row.quantity, 40, 'الجرد سليم');
  } finally {
    app.close();
    cleanup(dir);
  }
});

// ──────────────────────────────────────────────────────────────────
// t204 — شجرة شاشتهم بايتًا بايتًا، والسياسة تكسب كلمة واحدة
// ──────────────────────────────────────────────────────────────────
test('t204 — license.html على القرص لم يُمسّ، والنسخة المخدومة تكسب elos-db: وحدها', () => {
  const { allowLocalScheme, LOCAL_SCHEME } = require('../src/main/licence-page');
  const file = path.join(__dirname, '..', 'src', 'renderer', 'license.html');
  const raw = fs.readFileSync(file);
  const html = raw.toString('utf8');

  // البايتات هي الحكم: بصمة الملف كما نُقلت من شجرتهم.
  assert.strictEqual(
    crypto.createHash('sha256').update(raw).digest('hex'),
    'b136425d897d0a64b92bfea10104ad34046e514538abde165cf06e3c8797a1da',
    'شجرة شاشتهم تغيّرت'
  );
  assert.strictEqual(raw.length, 30950, 'الحجم بالبايت تغيّر');
  assert.strictEqual(html.includes(LOCAL_SCHEME), false, 'الملف نفسه لا يذكر بروتوكولنا');

  // المخدوم يختلف بكلمة واحدة، ولا شيء غيرها.
  const served = allowLocalScheme(html);
  assert.notStrictEqual(served, html, 'النسخة المخدومة تسمح بالبروتوكول');
  assert.ok(served.includes(`connect-src 'self' http://127.0.0.1:* http://*:48572 ${LOCAL_SCHEME}`));
  assert.strictEqual(
    served.replace(` ${LOCAL_SCHEME}`, ''),
    html,
    'الفرق كلمة واحدة لا أكثر'
  );

  // والخدمة مرتين لا تضيف مرتين.
  assert.strictEqual(allowLocalScheme(served), served, 'idempotent');

  // ودالة نقية: القرص لم يتغيّر بعد التحويل.
  assert.strictEqual(
    crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex'),
    'b136425d897d0a64b92bfea10104ad34046e514538abde165cf06e3c8797a1da'
  );
});

