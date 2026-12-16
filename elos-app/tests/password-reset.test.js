'use strict';
/** استعادة كلمة المرور بكود بريدي: عقد inseka.net، توكن في main فقط،
 *  تطبيق محلي يلغي الجلسات، وأخطاء صادقة بلا كشف تسجيل البريد. */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { AppDatabase } = require('../src/db');
const { createAuth } = require('../src/main/auth');
const {
  createPasswordReset, registerPasswordResetIpc, NEUTRAL_MESSAGE,
} = require('../src/main/password-reset');
const { PARENT_PATTERNS, scrubBrand, supportConfig } = require('../src/main/brand-scrub');
const { validEmail, validCode, policyError } = require('../src/owned-ui/reset/reset');
const { tempDir, dbPaths, cleanup } = require('./helpers');
const crypto = require('node:crypto');
const { kidOf } = require('../src/backend/trust');
const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
const KID = kidOf(publicKey);
const TRUST = { get: (kid) => (kid === KID ? publicKey : null) };
const BINDING = {
  accountId: 1, licenceId: 101,
  licenceKey: 'TMO-AAAA-BBBB-CCCC-DDDD-EEEE', deviceFingerprint: 'fp-owner-device-1',
};
function signedToken(email = 'owner@shop.example', accountId = 1, licenceId = 101) {
  const payload = {
    kind: 'password_reset', v: 1, account_id: accountId, licence_id: licenceId,
    email_hash: crypto.createHash('sha256').update('temo-pwreset-email:' + email).digest('hex'),
    request_id: 1, jti: crypto.randomBytes(16).toString('hex'),
    issued_at: new Date().toISOString(),
    expires_at: new Date(Date.now() + 600000).toISOString(),
  };
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const sig = crypto.sign(null, Buffer.from(body), privateKey).toString('base64url');
  return Buffer.from(JSON.stringify({ alg: 'Ed25519', kid: KID, payload: body, sig })).toString('base64url');
}
const mkSvc = (opts) => createPasswordReset({ trust: TRUST, getDeviceBinding: () => BINDING, ...opts });

const ROOT = path.join(__dirname, '..');

function fixture() {
  const dir = tempDir('elos-reset-');
  const app = new AppDatabase(dbPaths(dir));
  app.open();
  app.db.prepare(
    "INSERT INTO branches (id, code, name, phone, is_hq, is_active) VALUES (1, 'HQ', 'الرئيسي', '0100', 1, 1)"
  ).run();
  app.db.prepare("INSERT INTO settings (branch_id, key, value, category) VALUES (1,'mobile_link_email','owner@shop.example','general')").run();
  app.db.prepare("INSERT OR IGNORE INTO sync_control (id, branch_id) VALUES (1,1)").run();
  const auth = createAuth({ app });
  auth.provision();
  const owner = auth.createUser({
    username: 'owner', password: 'old-pass-1', fullName: 'مالك المحل', role: 'admin', branchId: 0,
  });
  const cashier = auth.createUser({
    username: 'cashier', password: 'cashier-1234', fullName: 'كاشير', role: 'cashier', branchId: 0,
  });
  const inactive = auth.createUser({
    username: 'oldadmin', password: 'oldadmin-1', fullName: 'مدير سابق', role: 'admin', branchId: 0,
  });
  auth.adminUpdateUser(inactive.id, { is_active: false });
  return {
    dir, app, auth, owner, cashier, inactive,
    close() { try { app.close(); } catch (_e) { /* مقبض */ } cleanup(dir); },
  };
}

/** شبكة وهمية تسجّل النداءات وترد من قائمة مبرمجة. */
function mockFetch(queue) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init, body: JSON.parse(init.body) });
    const next = queue.shift();
    if (!next) throw new Error('no mock response queued');
    if (next.throw) throw next.throw;
    return {
      status: next.status,
      headers: { get: (h) => (next.headers || {})[String(h).toLowerCase()] || null },
      text: async () => JSON.stringify(next.body || {}),
    };
  };
  return { calls, fetchImpl };
}
const okRequest = { status: 202, body: { ok: true } };
const okVerify = () => ({ status: 200, body: { reset_token: signedToken(), expires_in: 600 } });

test('reset request: مضيف مثبّت ورد محايد وتهدئة محلية بعد النجاح', async () => {
  const f = fixture();
  try {
    const { calls, fetchImpl } = mockFetch([okRequest]);
    let t = 1000000;
    const svc = mkSvc({ getAuth: () => f.auth, fetchImpl, clock: () => t });
    const bad = await svc.request('not-an-email');
    assert.strictEqual(bad.code, 'BAD_EMAIL');
    assert.strictEqual(calls.length, 0, 'بريد فاسد لا يخرج للشبكة');
    const res = await svc.request('  Owner@Shop.Example ');
    assert.strictEqual(res.ok, true);
    assert.strictEqual(res.message, NEUTRAL_MESSAGE);
    assert.strictEqual(calls[0].url, 'https://inseka.net/api/password-reset/request');
    assert.deepStrictEqual(calls[0].body, {
      email: 'owner@shop.example', licence_key: BINDING.licenceKey,
      device_fingerprint: BINDING.deviceFingerprint,
    });
    assert.strictEqual(calls[0].init.redirect, 'error');
    const again = await svc.request('owner@shop.example');
    assert.strictEqual(again.code, 'RATE_LIMITED');
    assert.ok(again.retryAfterSec > 0 && again.retryAfterSec <= 30);
    assert.strictEqual(calls.length, 1, 'التهدئة المحلية تمنع إغراق البريد');
    t += 31000;
    const { fetchImpl: fetch2 } = mockFetch([okRequest]);
    const svc2 = mkSvc({ getAuth: () => f.auth, fetchImpl: fetch2, clock: () => t });
    assert.strictEqual((await svc2.request('owner@shop.example')).ok, true);
  } finally { f.close(); }
});

test('reset request: 503 بريد غير مهيأ و429 وأوفلاين و500 — أخطاء صادقة', async () => {
  const f = fixture();
  try {
    const mk = (q) => mkSvc({ getAuth: () => f.auth, fetchImpl: mockFetch(q).fetchImpl });
    const notConfigured = await mk([{ status: 503, body: { code: 'EMAIL_NOT_CONFIGURED' } }])
      .request('owner@shop.example');
    assert.strictEqual(notConfigured.ok, false);
    assert.strictEqual(notConfigured.code, 'EMAIL_NOT_CONFIGURED');
    assert.ok(notConfigured.error.includes('غير مهيأة'));
    const limited = await mk([{ status: 429, body: {}, headers: { 'retry-after': '90' } }])
      .request('owner@shop.example');
    assert.strictEqual(limited.code, 'RATE_LIMITED');
    assert.strictEqual(limited.retryAfterSec, 90);
    assert.ok(limited.error.includes('90'));
    const offline = await mk([{ throw: new Error('getaddrinfo ENOTFOUND') }])
      .request('owner@shop.example');
    assert.strictEqual(offline.code, 'OFFLINE');
    assert.ok(offline.error.includes('الدخول بالاسم'));
    const server = await mk([{ status: 500, body: {} }]).request('owner@shop.example');
    assert.strictEqual(server.code, 'SERVER_ERROR');
    for (const r of [notConfigured, limited, offline, server]) {
      assert.ok(!/مسجّل عندنا|غير مسجّل/.test(r.error), 'لا كشف لتسجيل البريد');
    }
  } finally { f.close(); }
});

test('reset verify+apply: توكن لا يخرج، كلمة جديدة، جلسات تُلغى وقفل يُفك', async () => {
  const f = fixture();
  try {
    const login = f.auth.login({ username: 'owner', password: 'old-pass-1' });
    assert.strictEqual(login.ok, true);
    f.app.db.prepare('UPDATE auth_users SET failed_attempts = 5, locked_until = ? WHERE id = ?')
      .run(Date.now() + 30 * 60 * 1000, f.owner.id);
    const { calls, fetchImpl } = mockFetch([okRequest, okVerify()]);
    const svc = mkSvc({ getAuth: () => f.auth, fetchImpl });
    await svc.request('owner@shop.example');
    const verified = await svc.verify('owner@shop.example', '123456');
    assert.strictEqual(verified.ok, true);
    assert.strictEqual(calls[1].url, 'https://inseka.net/api/password-reset/verify');
    assert.deepStrictEqual(calls[1].body, {
      email: 'owner@shop.example', code: '123456', licence_key: BINDING.licenceKey,
      device_fingerprint: BINDING.deviceFingerprint,
    });
    assert.ok(!JSON.stringify(verified).includes('reset_token'), 'التوكن لا يصل للريندرر');
    assert.deepStrictEqual(verified.admins.map((a) => a.username), ['owner'],
      'مديرون نشطون فقط — لا كاشير ولا معطّل');
    const weak = await svc.apply({ userId: f.owner.id, newPassword: 'short' });
    assert.strictEqual(weak.code, 'WEAK_PASSWORD');
    const applied = await svc.apply({ userId: f.owner.id, newPassword: 'new-pass-9' });
    assert.strictEqual(applied.ok, true, 'خطأ السياسة لا يستهلك التوكن');
    assert.strictEqual(applied.username, 'owner');
    assert.ok(applied.sessionsKilled >= 1);
    assert.strictEqual(f.auth.session(login.sessionId), null, 'جلسة الكلمة القديمة أُلغيت');
    assert.strictEqual(f.auth.login({ username: 'owner', password: 'old-pass-1' }).ok, false);
    assert.strictEqual(f.auth.login({ username: 'owner', password: 'new-pass-9' }).ok, true,
      'القفل فُكّ والكلمة الجديدة تعمل');
    const reuse = await svc.apply({ userId: f.owner.id, newPassword: 'another-9' });
    assert.strictEqual(reuse.code, 'NO_VERIFIED_TOKEN', 'التوكن استعمال واحد');
  } finally { f.close(); }
});

test('reset apply: بلا تحقق أو بعد انتهاء السقف المحلي أو لهدف غير مدير يُرفض', async () => {
  const f = fixture();
  try {
    const { fetchImpl } = mockFetch([okVerify(), okVerify()]);
    let t = 5000000;
    const svc = mkSvc({ getAuth: () => f.auth, fetchImpl, clock: () => t });
    const noToken = await svc.apply({ userId: f.owner.id, newPassword: 'new-pass-9' });
    assert.strictEqual(noToken.code, 'NO_VERIFIED_TOKEN');
    await svc.verify('owner@shop.example', '123456');
    const cashierTarget = await svc.apply({ userId: f.cashier.id, newPassword: 'new-pass-9' });
    assert.strictEqual(cashierTarget.code, 'TARGET_UNAVAILABLE');
    assert.strictEqual(f.auth.login({ username: 'cashier', password: 'cashier-1234' }).ok, true,
      'كلمة الكاشير لم تُمس');
    t += 11 * 60 * 1000; // فوق سقف ١٠ دقائق المحلي
    const expired = await svc.apply({ userId: f.owner.id, newPassword: 'new-pass-9' });
    assert.strictEqual(expired.code, 'NO_VERIFIED_TOKEN');
    assert.strictEqual(f.auth.login({ username: 'owner', password: 'old-pass-1' }).ok, true);
  } finally { f.close(); }
});

test('reset verify: كود فاسد لا يخرج، وخمس محاولات غلط تقفل التحقق', async () => {
  const f = fixture();
  try {
    const wrong = { status: 401, body: { code: 'INVALID_CODE', attempts_left: 2 } };
    const { calls, fetchImpl } = mockFetch([wrong, wrong, wrong, wrong, wrong]);
    const svc = mkSvc({ getAuth: () => f.auth, fetchImpl });
    assert.strictEqual((await svc.verify('owner@shop.example', '12ab')).code, 'BAD_CODE');
    assert.strictEqual(calls.length, 0);
    for (let i = 0; i < 5; i += 1) {
      const r = await svc.verify('owner@shop.example', '000000');
      assert.strictEqual(r.code, 'BAD_CODE');
      assert.strictEqual(r.attemptsLeft, 2);
    }
    const sixth = await svc.verify('owner@shop.example', '000000');
    assert.strictEqual(sixth.code, 'TOO_MANY_ATTEMPTS');
    assert.strictEqual(calls.length, 5, 'السادسة لا تخرج للشبكة');
  } finally { f.close(); }
});

test('reset verify: رد ناجح بلا reset_token لا يُعامل كنجاح', async () => {
  const f = fixture();
  try {
    const { fetchImpl } = mockFetch([{ status: 200, body: { ok: true } }]);
    const svc = mkSvc({ getAuth: () => f.auth, fetchImpl });
    const r = await svc.verify('owner@shop.example', '123456');
    assert.strictEqual(r.ok, false);
    assert.strictEqual(r.code, 'SERVER_ERROR');
    const applied = await svc.apply({ userId: f.owner.id, newPassword: 'new-pass-9' });
    assert.strictEqual(applied.code, 'NO_VERIFIED_TOKEN');
  } finally { f.close(); }
});

test('reset IPC: من شاشة الدخول فقط، وأي إطار آخر مرفوض', async () => {
  const f = fixture();
  try {
    const { fetchImpl } = mockFetch([okRequest]);
    const svc = mkSvc({ getAuth: () => f.auth, fetchImpl });
    const handlers = new Map();
    registerPasswordResetIpc({ handle: (ch, fn) => handlers.set(ch, fn) }, svc);
    assert.deepStrictEqual([...handlers.keys()].sort(), [
      'password-reset:apply', 'password-reset:request', 'password-reset:verify',
    ]);
    const denied = await handlers.get('password-reset:request')(
      { senderFrame: { url: 'app://elos/app.html' } }, { email: 'owner@shop.example' });
    assert.strictEqual(denied.code, 'FORBIDDEN');
    const noFrame = await handlers.get('password-reset:apply')({}, { userId: 1, newPassword: 'x-1234567' });
    assert.strictEqual(noFrame.code, 'FORBIDDEN');
    const allowed = await handlers.get('password-reset:request')(
      { senderFrame: { url: 'app://elos/login.html' } }, { email: 'owner@shop.example' });
    assert.strictEqual(allowed.ok, true);
  } finally { f.close(); }
});

test('reset auth مباشرة: سياسة وهدف مدير نشط فقط وإلغاء جلسات', () => {
  const f = fixture();
  try {
    assert.strictEqual(f.auth.resetPasswordByEmail(f.owner.id, 'nodigit').ok, false);
    assert.strictEqual(f.auth.resetPasswordByEmail(f.owner.id, '12345678').ok, false);
    assert.strictEqual(f.auth.resetPasswordByEmail(f.cashier.id, 'new-pass-9').ok, false);
    assert.strictEqual(f.auth.resetPasswordByEmail(f.inactive.id, 'new-pass-9').ok, false);
    assert.strictEqual(f.auth.resetPasswordByEmail(9999, 'new-pass-9').ok, false);
    const login = f.auth.login({ username: 'owner', password: 'old-pass-1' });
    const res = f.auth.resetPasswordByEmail(f.owner.id, 'new-pass-9');
    assert.strictEqual(res.ok, true);
    assert.strictEqual(f.auth.session(login.sessionId), null);
    assert.deepStrictEqual(f.auth.resetAdmins().map((a) => a.username), ['owner']);
  } finally { f.close(); }
});

test('reset واجهة مملوكة: تحقق محلي بنفس سياسة الشاشة', () => {
  assert.ok(validEmail('owner@shop.example') && !validEmail('owner@shop'));
  assert.ok(validCode('123456') && !validCode('12345') && !validCode('12345a'));
  assert.ok(policyError('short1') && policyError('onlyletters') && policyError('12345678'));
  assert.strictEqual(policyError('new-pass-9'), null);
});


test('reset ربط جهاز: mobile_link_email لا يؤثر، وتوكن حساب آخر يُرفض، وبلا ترخيص لا يُحرق كود', async () => {
  const f = fixture();
  try {
    // بريد موبايل مختلف تمامًا: الاسترجاع لا يستشيره.
    f.app.db.prepare("UPDATE settings SET value = 'someone-else@shop.example' WHERE key = 'mobile_link_email'").run();
    const okFetch = mockFetch([okRequest, okVerify()]);
    const svc = mkSvc({ getAuth: () => f.auth, fetchImpl: okFetch.fetchImpl });
    assert.strictEqual((await svc.request('owner@shop.example')).ok, true);
    assert.strictEqual((await svc.verify('owner@shop.example', '123456')).ok, true,
      'اختلاف mobile_link_email لا يمنع توكن حساب/ترخيص الجهاز');

    // توكن موقّع صحيح لكن لحساب آخر: يُرفض محليًا.
    const otherFetch = mockFetch([
      { status: 200, body: { reset_token: signedToken('owner@shop.example', 2, 201), expires_in: 600 } },
    ]);
    const svc2 = mkSvc({ getAuth: () => f.auth, fetchImpl: otherFetch.fetchImpl });
    const other = await svc2.verify('owner@shop.example', '123456');
    assert.strictEqual(other.ok, false);
    assert.strictEqual(other.code, 'SERVER_ERROR');
    assert.strictEqual((await svc2.apply({ userId: f.owner.id, newPassword: 'new-pass-9' })).code,
      'NO_VERIFIED_TOKEN');

    // بلا ربط ترخيص: verify يُرفض قبل الشبكة فلا يُحرق الكود على الخادم.
    const noBindFetch = mockFetch([]);
    const svc3 = mkSvc({
      getAuth: () => f.auth, fetchImpl: noBindFetch.fetchImpl, getDeviceBinding: () => null,
    });
    const unbound = await svc3.verify('owner@shop.example', '123456');
    assert.strictEqual(unbound.code, 'DEVICE_NOT_BOUND');
    assert.strictEqual(noBindFetch.calls.length, 0, 'لا نداء شبكة = لا حرق كود');
    // بلا ربط: الطلب نفسه مرفوض قبل الشبكة — لا كود يصل لبريد مالك
    // محل ولا يمكن استبداله على هذا الجهاز.
    const reqFetch = mockFetch([]);
    const svc4 = mkSvc({
      getAuth: () => f.auth, fetchImpl: reqFetch.fetchImpl, getDeviceBinding: () => null,
    });
    assert.strictEqual((await svc4.request('owner@shop.example')).code, 'DEVICE_NOT_BOUND');
    assert.strictEqual(reqFetch.calls.length, 0);
  } finally { f.close(); }
});

test('reset أمان ثابت: لا بيانات أم ولا نقاطها، وحقن login وشبكة main فقط', () => {
  const svc = fs.readFileSync(path.join(ROOT, 'src/main/password-reset.js'), 'utf8');
  const ui = fs.readFileSync(path.join(ROOT, 'src/owned-ui/reset/reset.js'), 'utf8');
  const preload = fs.readFileSync(path.join(ROOT, 'src/preload/preload.js'), 'utf8');
  const main = fs.readFileSync(path.join(ROOT, 'src/main/main.js'), 'utf8');
  for (const [name, src] of [['password-reset', svc], ['reset-ui', ui], ['preload', preload]]) {
    for (const re of PARENT_PATTERNS) assert.ok(!re.test(src), `${name}: بقي نمط أم ${re}`);
    assert.ok(!src.includes('owner-reset'), `${name}: نقطة استعادة الأم`);
    assert.ok(!src.includes('48572'), `${name}: خادم الأم المحلي`);
  }
  assert.ok(!/\bfetch\s*\(/.test(ui), 'الواجهة المملوكة بلا شبكة — IPC فقط');
  assert.ok(ui.includes('window.resetBridge.request')
    && ui.includes('window.resetBridge.verify')
    && ui.includes('window.resetBridge.apply'));
  assert.ok(svc.includes("const RESET_HOST = 'inseka.net'"));
  assert.ok(svc.includes('/api/password-reset/request') && svc.includes('/api/password-reset/verify'));
  assert.ok(!svc.includes('shopLinkEmail'), 'الاسترجاع لا يستشير بريد ربط الموبايل');
  assert.ok(ui.includes('بريد صاحب المحل المؤكد'), 'نص overlay يقول بريد صاحب المحل المؤكد');
  assert.ok(!/https:\/\/(?!inseka\.net|\$\{RESET_HOST\})/.test(svc), 'لا مضيف خارجي غير inseka.net');
  assert.ok(preload.includes("exposeInMainWorld('resetBridge'"));
  assert.ok(main.includes('<script src="app://elos/__owned/reset.js"></script>'));
  assert.ok(main.includes("'reset.js': 'reset'"));
  assert.ok(main.includes('registerPasswordResetIpc'));
  const lead = scrubBrand(
    'هنبعت كود على <b>بريد المحل</b>، وبيه تغيّر كلمة مرور المستخدم على الجهاز ده. <b>محتاج إنترنت</b>.',
    supportConfig({}));
  assert.ok(lead.includes('هنبعت كود') && !lead.includes('غير متاحة'),
    'نص الشاشة صادق الآن: الاستعادة عبر خادم تيمو');
});
