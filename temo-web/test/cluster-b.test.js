'use strict';
// Must precede any src require: config fails closed outside dev/test, and
// without this the whole file died at load and its tests silently never ran.
process.env.NODE_ENV = process.env.NODE_ENV || 'test';
/* Isolated cluster-B regression tests. No network, no real DB: mysql2 and
 * express are stubbed before any src module is required. */
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const Module = require('node:module');

// --- fake DB pool -----------------------------------------------------------
let handler = () => [[], []];
const queries = [];
const fakeConn = {
  query: async (sql, params) => { queries.push({ sql, params }); return handler(sql, params); },
  beginTransaction: async () => {}, commit: async () => {},
  rollback: async () => {}, release: () => {},
};
const fakePool = {
  query: async (sql, params) => { queries.push({ sql, params }); return handler(sql, params); },
  getConnection: async () => fakeConn,
  end: async () => {},
};
const stubDb = {
  pool: fakePool,
  q: async (sql, params) => { queries.push({ sql, params }); return handler(sql, params)[0]; },
  one: async (sql, params) => { const r = await stubDb.q(sql, params); return r[0] || null; },
  all: async (sql, params) => stubDb.q(sql, params),
  tx: async (fn) => fn(fakeConn),
  ping: async () => true,
};
const origLoad = Module._load;
Module._load = function (request, ...rest) {
  // tree/ is an overlay of patched files only; stub the unpatched neighbours.
  if (request === './db' || request === '../db') return stubDb;
  if (request === './sign' || request === '../sign') return { signPayload: () => ({}), b64url: (b) => Buffer.from(b).toString('base64url') };
  if (request === './audit' || request === '../audit') return { record: async () => {}, log: async () => {} };
  if (request === 'mysql2/promise') return { createPool: () => fakePool };
  if (request === 'express') {
    const router = () => ({ post() {}, get() {}, use() {}, all() {} });
    const fn = () => ({ use() {}, set() {}, disable() {}, locals: {} });
    fn.Router = router; fn.json = () => (req, res, next) => next();
    fn.urlencoded = fn.json; fn.raw = fn.json; fn.static = () => (req, res, next) => next();
    return fn;
  }
  return origLoad.call(this, request, ...rest);
};

const device = require('../src/device');
const domain = require('../src/domain');
const licence = require('../src/licence');
const ratelimit = require('../src/ratelimit');
const client = require('../client/licence-client');

const PARTS = ['a'.repeat(32), 'b'.repeat(32)];

// --- device binding ---------------------------------------------------------
test('device: omitted fingerprint is not "same" (heartbeat bypass)', () => {
  const v = device.evaluate({ storedFingerprint: 'fp-owner-123', fingerprint: undefined, hardware: null });
  assert.strictEqual(v.action, 'conflict');
});
test('device: arbitrary hardware cannot overwrite a legacy/trial binding', () => {
  const v = device.evaluate({
    storedFingerprint: 'fp-owner-123', storedInstallId: null, storedParts: PARTS.join(','),
    fingerprint: 'fp-attacker-9', installId: 'x'.repeat(32),
    hardware: ['c'.repeat(32), 'd'.repeat(32)],
  });
  assert.strictEqual(v.action, 'conflict');
});
test('device: legacy binding upgrades when fingerprint matches', () => {
  const v = device.evaluate({
    storedFingerprint: 'fp-owner-123', storedInstallId: null, storedParts: null,
    fingerprint: 'fp-owner-123', installId: 'x'.repeat(32), hardware: PARTS,
  });
  assert.strictEqual(v.action, 'rebind');
});
test('device: truly unbound licence still binds', () => {
  const v = device.evaluate({ fingerprint: 'fp-new-12345', hardware: PARTS });
  assert.strictEqual(v.action, 'bind');
});

// --- domain -----------------------------------------------------------------
test('domain: dated plan with NULL expiry is expired, not lifetime', () => {
  assert.strictEqual(domain.branchState({ status: 'active', plan: 'annual', expires_at: null }), 'expired');
  assert.strictEqual(domain.branchState({ status: 'active', plan: 'lifetime', expires_at: null }), 'lifetime');
});
test('domain: prototype keys are not plans', () => {
  assert.throws(() => domain.planDays('constructor'));
  assert.throws(() => domain.amountFor('__proto__'));
});
test('domain: pairing code is 8 chars', () => {
  assert.strictEqual(domain.newPairingCode().length, 8);
});
test('domain: extend refuses lifetime and stopped licences', async () => {
  const conn = { query: async () => [{ affectedRows: 1 }] };
  await assert.rejects(() => domain.extendLicence(conn, { id: 1, plan: 'lifetime', status: 'active', expires_at: null }, 365));
  await assert.rejects(() => domain.extendLicence(conn, { id: 1, plan: 'annual', status: 'revoked', expires_at: new Date() }, 365));
  await assert.rejects(() => domain.extendLicence(conn, { id: 1, plan: 'annual', status: 'suspended', expires_at: new Date() }, 365));
});

// --- licence core with fake DB ----------------------------------------------
function licenceRow(over = {}) {
  return {
    id: 7, branch_id: 3, plan: 'annual', started_at: new Date(),
    expires_at: new Date(Date.now() + 86400000), update_entitlement_until: null,
    status: 'active', licence_key: 'TMO-AAAA-BBBB-CCCC-DDDD-EEEE',
    activated_at: new Date(), device_fingerprint: 'fp-owner-123',
    device_install_id: null, device_parts: null,
    account_id: 1, branch_name: 'HQ', store_id: null,
    shop_name: 'Shop', account_status: 'active', account_plan: 'annual', ...over,
  };
}
function installHandler(row, updateAffected = 1) {
  queries.length = 0;
  handler = (sql) => {
    if (sql.includes('FROM licences l')) return [[row], []];
    if (sql.includes('FROM addons')) return [[], []];
    if (sql.includes('FROM trial_claims')) return [[], []];
    if (sql.startsWith('UPDATE licences')) return [{ affectedRows: updateAffected }, []];
    return [{ affectedRows: 1, insertId: 1 }, []];
  };
}
test('licence: heartbeat without fingerprint is 400, no payload', async () => {
  installHandler(licenceRow());
  await assert.rejects(
    () => licence.heartbeat({ licenceKey: 'TMO-AAAA-BBBB-CCCC-DDDD-EEEE' }),
    (e) => e.status === 400
  );
});
test('licence: non-string fingerprint is 400, not a 500 TypeError', async () => {
  installHandler(licenceRow());
  await assert.rejects(
    () => licence.activate({ licenceKey: 'TMO-AAAA', fingerprint: { x: 1 } }),
    (e) => e.status === 400
  );
});
test('licence: attacker hardware cannot steal a legacy-bound licence', async () => {
  installHandler(licenceRow());
  await assert.rejects(
    () => licence.activate({
      licenceKey: 'TMO-AAAA-BBBB-CCCC-DDDD-EEEE', fingerprint: 'fp-attacker-9',
      installId: 'x'.repeat(32), hardware: ['c'.repeat(32), 'd'.repeat(32)],
    }),
    (e) => e.status === 409
  );
});
test('licence: concurrent bind loser gets 409 (CAS affectedRows=0)', async () => {
  installHandler(licenceRow({ device_fingerprint: null, activated_at: null }), 0);
  await assert.rejects(
    () => licence.activate({
      licenceKey: 'TMO-AAAA-BBBB-CCCC-DDDD-EEEE', fingerprint: 'fp-new-12345', hardware: PARTS,
    }),
    (e) => e.status === 409
  );
});
test('licence: payload carries licence_key so a trial device can heartbeat', async () => {
  installHandler(licenceRow());
  const { payload } = await licence.heartbeat({
    licenceKey: 'TMO-AAAA-BBBB-CCCC-DDDD-EEEE', fingerprint: 'fp-owner-123',
  });
  assert.strictEqual(payload.licence_key, 'TMO-AAAA-BBBB-CCCC-DDDD-EEEE');
  assert.strictEqual(payload.status, 'active');
});
test('licence: effectiveStatus fails closed on NULL expiry', () => {
  assert.strictEqual(
    licence.effectiveStatus({ account_status: 'active', status: 'active', plan: 'trial', expires_at: null }),
    'expired'
  );
});

// --- rate limit bucket privacy ----------------------------------------------
test('ratelimit: bucket stored as hash, never the raw licence key', async () => {
  queries.length = 0;
  handler = (sql) => sql.startsWith('INSERT')
    ? [{ affectedRows: 1 }, []]
    : [[{ hits: 1, window_start: new Date() }], []];
  await ratelimit.check({ ip: 'api:1.2.3.4', key: 'k:TMO-SECRET-KEY' });
  const stored = queries.map((q) => String(q.params[0]));
  assert.ok(stored.every((b) => /^[0-9a-f]{64}$/.test(b)), stored.join(','));
  assert.ok(!stored.join(' ').includes('TMO-SECRET'));
});

// --- reference client decide -------------------------------------------------
const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
const pubPem = publicKey.export({ type: 'spki', format: 'pem' });
function envelope(payload) {
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const sig = crypto.sign(null, Buffer.from(body, 'utf8'), privateKey).toString('base64url');
  return { alg: 'Ed25519', kid: 'x', payload: body, sig };
}
const base = {
  v: 1, kind: 'licence.answer', status: 'active', licence_id: 7,
  device_fingerprint: 'fp-owner-123',
  expires_at: new Date(Date.now() + 86400000).toISOString(), trial_ends_at: null,
};
const answer = (p) => ({ kind: 'answer', envelope: envelope(p) });
test('client: status expired stops selling even with future expires_at', () => {
  assert.strictEqual(client.decide({ answer: answer({ ...base, status: 'expired' }), publicKeyPem: pubPem }).sell, false);
});
test('client: passed trial_ends_at stops selling', () => {
  const p = { ...base, trial_ends_at: new Date(Date.now() - 1000).toISOString() };
  const d = client.decide({ answer: answer(p), publicKeyPem: pubPem });
  assert.strictEqual(d.sell, false); assert.strictEqual(d.reason, 'trial_expired');
});
test('client: unparseable expiry does not fall through to active', () => {
  assert.strictEqual(client.decide({ answer: answer({ ...base, expires_at: 'not-a-date' }), publicKeyPem: pubPem }).sell, false);
});
test('client: payload bound to another device stops this till', () => {
  const d = client.decide({ answer: answer(base), publicKeyPem: pubPem, expectedFingerprint: 'fp-other-999' });
  assert.strictEqual(d.sell, false); assert.strictEqual(d.reason, 'device_mismatch');
});
test('client: valid active payload sells; silence still sells', () => {
  assert.strictEqual(client.decide({ answer: answer(base), publicKeyPem: pubPem, expectedFingerprint: 'fp-owner-123' }).sell, true);
  assert.strictEqual(client.decide({ answer: { kind: 'transport' }, publicKeyPem: pubPem }).sell, true);
});
test('client: refuses plain-http base URL (key is the credential)', async () => {
  const r = await client.call('http://example.com', '/api/licence/heartbeat', { key: 'x' });
  assert.strictEqual(r.kind, 'transport'); assert.strictEqual(r.error, 'insecure_base_url');
});

// --- config fail-closed -------------------------------------------------------
test('config: production boot fails without strong secrets', () => {
  const root = path.join(__dirname, '..');
  assert.throws(() => execFileSync(process.execPath,
    ['-e', "require('./src/config')"],
    { cwd: root, env: { ...process.env, NODE_ENV: 'production', APP_SECRET: '', CRON_SECRET: '', DB_PASSWORD: '' }, stdio: 'pipe' }));
  const out = execFileSync(process.execPath,
    ['-e', "console.log(require('./src/config').trustProxy)"],
    { cwd: root, env: { ...process.env, NODE_ENV: 'production',
        APP_SECRET: 'a'.repeat(40), CRON_SECRET: 'b'.repeat(40), DB_PASSWORD: 'x', DB_USER: 'temo_app', DB_NAME: 'temo',
        PUBLIC_URL: 'https://example.test', TRUST_PROXY: '' }, stdio: 'pipe' });
  assert.strictEqual(String(out).trim(), 'loopback');
});

// --- static regression guards for route files (express stubbed, not run) -----
test('routes: rekey clears install id + parts; key not in redirect URL; cron header-only', () => {
  const op = fs.readFileSync(path.join(__dirname, '../src/routes/operator.js'), 'utf8');
  const pub = fs.readFileSync(path.join(__dirname, '../src/routes/public.js'), 'utf8');
  const api = fs.readFileSync(path.join(__dirname, '../src/routes/api.js'), 'utf8');
  assert.ok(op.includes('device_install_id = NULL'));
  assert.ok(!op.includes("?issued=' + encodeURIComponent(created.licence.licence_key)"));
  assert.ok(op.includes("state = 'pending'"));
  assert.ok(!pub.includes('req.query.secret'));
  assert.ok(pub.includes("router.post('/cron/tick'"));
  assert.ok(!api.includes("req.get('x-forwarded-for')"));
});

// --- audit-b regressions ------------------------------------------------------
test('licence: heartbeat on an unbound licence is 409 DEVICE_NOT_BOUND, no payload', async () => {
  installHandler(licenceRow({ device_fingerprint: null, device_install_id: null, device_parts: null, activated_at: null }));
  await assert.rejects(
    () => licence.heartbeat({
      licenceKey: 'TMO-AAAA-BBBB-CCCC-DDDD-EEEE', fingerprint: 'fp-anyone-123',
      installId: 'x'.repeat(32), hardware: PARTS,
    }),
    (e) => e.status === 409 && e.code === 'DEVICE_NOT_BOUND'
  );
});
test('domain: waLink refuses a trial synthetic whatsapp, accepts a real mobile', () => {
  assert.strictEqual(domain.waLink('T0123456789abcdef0123', 'hi'), null);
  assert.strictEqual(domain.waLink('01000000000', 'hi'), 'https://wa.me/201000000000?text=hi');
  assert.strictEqual(domain.waLink('+20 101 234 5678'), 'https://wa.me/201012345678');
  assert.strictEqual(domain.waLink(''), null);
});
test('ratelimit: prune keeps buckets past the 24h windows', async () => {
  queries.length = 0;
  handler = () => [{ affectedRows: 0 }, []];
  await ratelimit.prune();
  assert.match(queries[0].sql, /INTERVAL 25 HOUR/);
});
test('config: placeholder SUPPORT_WHATSAPP is not configured anywhere', () => {
  const out = execFileSync(process.execPath, ['-e',
    "process.env.NODE_ENV='test';process.env.SUPPORT_WHATSAPP='01000000000';" +
    "console.log(JSON.stringify(require('./src/config').supportWhatsapp))"],
    { cwd: path.join(__dirname, '..'), encoding: 'utf8' });
  assert.strictEqual(JSON.parse(out.trim()), '');
  const real = execFileSync(process.execPath, ['-e',
    "process.env.NODE_ENV='test';process.env.SUPPORT_WHATSAPP='01012345678';" +
    "console.log(JSON.stringify(require('./src/config').supportWhatsapp))"],
    { cwd: path.join(__dirname, '..'), encoding: 'utf8' });
  assert.strictEqual(JSON.parse(real.trim()), '201012345678');
});
