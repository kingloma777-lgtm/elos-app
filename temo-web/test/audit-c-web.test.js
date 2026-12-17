'use strict';
// Deep-audit C regressions (temo-web): each test pins a defect found by
// probing the real routes against an isolated MariaDB.
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const keyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'temo-audit-c-'));
const { privateKey } = crypto.generateKeyPairSync('ed25519');
fs.writeFileSync(path.join(keyDir, 'k.pem'), privateKey.export({ type: 'pkcs8', format: 'pem' }));
process.env.LICENCE_PRIVATE_KEY_PATH = path.join(keyDir, 'k.pem');
process.env.HUB_DATA_DIR = path.join(keyDir, 'hub');
delete process.env.MOBILE_SEAT_LIVE;

const test = require('node:test');
const assert = require('node:assert/strict');
const H = require('./helpers');
const { db, domain } = H;
const jobs = require('../src/jobs');
const plans = require('../src/plans');
const passwordReset = require('../src/password-reset');

test.before(async () => { await H.freshDb(); });
test.after(async () => { await H.close(); });

async function json(base, p, body, headers = {}) {
  const r = await fetch(base + p, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });
  const t = await r.text();
  let j = null;
  try { j = JSON.parse(t); } catch { /* html */ }
  return { status: r.status, j, t };
}
function blob(text) {
  const ct = Buffer.from(text);
  return {
    ciphertext: ct, enc: 'aes-256-gcm',
    iv: crypto.randomBytes(12).toString('base64'),
    tag: crypto.randomBytes(16).toString('base64'),
    sha256: crypto.createHash('sha256').update(ct).digest('hex'),
  };
}
async function licenceOf(accountId) {
  return db.one(
    'SELECT l.* FROM licences l JOIN branches b ON b.id = l.branch_id WHERE b.account_id = ?',
    [accountId]
  );
}

test('audit-c: cron-expired licence keeps rollup consistent, panels render', async () => {
  await H.freshDb();
  const acc = await H.seedAccount({ branches: [{ name: 'b1', plan: 'annual', expiresInDays: -1 }] });
  await jobs.tick('test');
  const roll = await domain.accountRollup(acc);
  assert.equal(domain.assertConsistent(roll), true);
  assert.equal(roll.lapsed_branches, 1);
  await H.createOperator('owner1', 'OperatorPass!1');
  await H.withServer(async (base) => {
    const c = H.client(base);
    await c.req('/op/login', { method: 'POST', form: { username: 'owner1', password: 'OperatorPass!1', next: '/op' } });
    assert.equal((await c.req('/op/accounts/' + acc)).status, 200);
    assert.equal((await c.req('/op/accounts')).status, 200);
    const flash = await c.req('/op/accounts?flash=' + encodeURIComponent('<script>alert(1)</script>'));
    assert.ok(!flash.text.includes('<script>alert(1)</script>'));
    assert.equal((await c.req('/op/leads/1/state', { method: 'POST', form: { state: 'won' } })).status, 400);
  });
});

test('audit-c: hub sync push works, backup isolation, own-branch delete', async () => {
  await H.freshDb();
  const acc = await H.seedAccount({});
  const lic = await licenceOf(acc);
  const fp = 'fp-audit-c-device-1';
  await H.withServer(async (base) => {
    const a = await json(base, '/api/licence/activate', { key: lic.licence_key, device_fingerprint: fp, install_id: 'i1', hardware: [] });
    assert.equal(a.status, 200);
    const env = blob('sync-envelope-ciphertext');
    const push = await json(base, '/api/hub/sync/push', {
      key: lic.licence_key, device_fingerprint: fp,
      envelopes: [{ seq: 1, idempotency_key: 'audit-c-env-01', enc: env.enc, iv: env.iv, tag: env.tag, sha256: env.sha256, ciphertext_base64: env.ciphertext.toString('base64') }],
    });
    assert.equal(push.status, 200, push.t);
    const again = await json(base, '/api/hub/sync/push', {
      key: lic.licence_key, device_fingerprint: fp,
      envelopes: [{ seq: 1, idempotency_key: 'audit-c-env-01', enc: env.enc, iv: env.iv, tag: env.tag, sha256: env.sha256, ciphertext_base64: env.ciphertext.toString('base64') }],
    });
    assert.equal(again.status, 200);
    assert.equal(again.j.accepted[0].duplicate, true);

    const bk = blob('backup-ciphertext-xyz');
    const up = await json(base, '/api/hub/backup', {
      key: lic.licence_key, device_fingerprint: fp, enc: bk.enc, iv: bk.iv, tag: bk.tag,
      sha256: bk.sha256, ciphertext_base64: bk.ciphertext.toString('base64'), idempotency_key: 'audit-c-bk-01',
    });
    assert.equal(up.status, 201, up.t);
    const dup = await json(base, '/api/hub/backup', {
      key: lic.licence_key, device_fingerprint: fp, enc: bk.enc, iv: bk.iv, tag: bk.tag,
      sha256: bk.sha256, ciphertext_base64: bk.ciphertext.toString('base64'), idempotency_key: 'audit-c-bk-01',
    });
    assert.equal(dup.status, 200);
    assert.equal(dup.j.duplicate, true);

    const other = await H.seedAccount({});
    const lic2 = await licenceOf(other);
    await json(base, '/api/licence/activate', { key: lic2.licence_key, device_fingerprint: 'fp-audit-c-other-2', install_id: 'i2', hardware: [] });
    const dl = await fetch(base + '/api/hub/backup/' + up.j.backup.id + '/download', {
      headers: { 'x-licence-key': lic2.licence_key, 'x-device-fingerprint': 'fp-audit-c-other-2' },
    });
    assert.equal(dl.status, 404);
    const del = await fetch(base + '/api/hub/backup/' + up.j.backup.id, {
      method: 'DELETE',
      headers: { 'x-licence-key': lic2.licence_key, 'x-device-fingerprint': 'fp-audit-c-other-2' },
    });
    assert.equal(del.status, 404);
  });
});

test('audit-c: suspended/expired licence cannot be device-seized via activate', async () => {
  await H.freshDb();
  await H.withServer(async (base) => {
    for (const branch of [
      { name: 'b', plan: 'annual', expiresInDays: 200, status: 'suspended' },
      { name: 'b', plan: 'annual', expiresInDays: -5 },
    ]) {
      const acc = await H.seedAccount({ branches: [branch] });
      const lic = await licenceOf(acc);
      const a = await json(base, '/api/licence/activate', {
        key: lic.licence_key, device_fingerprint: 'fp-attacker-0001', install_id: 'atk', hardware: [],
      });
      assert.equal(a.status, 403, a.t);
      assert.equal(a.j.code, 'LICENCE_NOT_ACTIVE');
      const after = await db.one('SELECT device_fingerprint FROM licences WHERE id = ?', [lic.id]);
      assert.equal(after.device_fingerprint, null);
    }
  });
});

test('audit-c: refund of oldest payment reverses even past 50 confirmations', async () => {
  await H.freshDb();
  const acc = await H.seedAccount({});
  const lic = await licenceOf(acc);
  let firstId = null;
  await db.tx(async (conn) => {
    for (let i = 0; i < 55; i++) {
      const pid = await domain.insertPayment(conn, {
        accountId: acc, branchId: lic.branch_id, amount: 4800, method: 'instapay',
        reference: 'REF-MANY-' + i, recordedBy: 'op', state: 'pending', plan: 'annual', note: 'خطة annual',
      });
      if (i === 0) firstId = pid;
      await domain.applyPayment(conn, {
        id: pid, account_id: acc, branch_id: lic.branch_id, amount_egp: 4800, plan: 'annual', note: 'خطة annual',
      }, { actorId: null });
    }
  });
  const before = await db.one('SELECT expires_at FROM licences WHERE id = ?', [lic.id]);
  const pay = await db.one('SELECT * FROM payments WHERE id = ?', [firstId]);
  const outcome = await db.tx((conn) => domain.reversePayment(conn, pay, { actorId: null, reason: 'test' }));
  const after = await db.one('SELECT expires_at FROM licences WHERE id = ?', [lic.id]);
  assert.equal(outcome.reversed, true);
  assert.ok(new Date(after.expires_at) < new Date(before.expires_at));
});

test('audit-c: merchant addon not sold while not live; session rotates on first password', async () => {
  await H.freshDb();
  assert.equal(plans.addonLive(), false);
  assert.ok(!plans.paymentOptions().some((o) => o.key.startsWith('addon:')));
  assert.ok(plans.paymentOptions({ includeAddons: true }).some((o) => o.key.startsWith('addon:')));
  const acc = await H.seedAccount({ whatsapp: '01099998888' });
  await H.createOperator('owner2', 'OperatorPass!1');
  await H.withServer(async (base) => {
    const c = H.client(base);
    await c.req('/op/login', { method: 'POST', form: { username: 'owner2', password: 'OperatorPass!1', next: '/op' } });
    let r = await c.req('/op/accounts/' + acc);
    r = await c.req('/op/accounts/' + acc + '/code', { method: 'POST', form: { _csrf: c.csrf(r.text) } });
    const code = /كود دخول للتاجر:<\/strong> <span class="mono">([A-F0-9]{12})<\/span>/.exec(r.text)[1];
    const cm = H.client(base);
    r = await cm.req('/m/first', { method: 'POST', form: { whatsapp: '01099998888', code } });
    assert.equal(r.status, 302);
    const cookieBefore = cm.jar.get('temo_sid');
    r = await cm.req('/m/password');
    r = await cm.req('/m/password', { method: 'POST', form: { _csrf: cm.csrf(r.text), password: 'MerchantPass!1', confirm: 'MerchantPass!1' } });
    assert.equal(r.status, 302);
    assert.notEqual(cm.jar.get('temo_sid'), cookieBefore);
    r = await cm.req('/m/renew');
    assert.ok(!r.text.includes('action="/m/addon"'));
    r = await cm.req('/m/addon', { method: 'POST', form: { _csrf: cm.csrf(r.text), kind: 'mobile_seat', method: 'instapay', reference: 'REF-ADDON-1' } });
    const n = await db.one("SELECT COUNT(*) AS n FROM payments WHERE account_id = ? AND plan LIKE 'addon:%'", [acc]);
    assert.equal(Number(n.n), 0);
    // expired merchant home renders
    await db.q("UPDATE licences SET status = 'expired', expires_at = DATE_SUB(UTC_TIMESTAMP(), INTERVAL 1 DAY) WHERE branch_id IN (SELECT id FROM branches WHERE account_id = ?)", [acc]);
    assert.equal((await cm.req('/m')).status, 200);
  });
});

test('audit-c: release duplicate is 409 not 500; support role matrix', async () => {
  await H.freshDb();
  await H.createOperator('owner3', 'OperatorPass!1');
  const hash = await H.auth.hashPassword('SupportPass!1');
  await db.q("INSERT INTO operators (username, pass_hash, role, created_at) VALUES ('sup1', ?, 'support', ?)", [hash, new Date()]);
  await H.withServer(async (base) => {
    const c = H.client(base);
    await c.req('/op/login', { method: 'POST', form: { username: 'owner3', password: 'OperatorPass!1', next: '/op' } });
    let r = await c.req('/op/releases');
    const form = { _csrf: c.csrf(r.text), version: '1.0.0', min_supported: '1.0.0', url: 'https://example.com/temo.exe', sha256: 'a'.repeat(64), notes: 'x' };
    assert.equal((await c.req('/op/releases', { method: 'POST', form })).status, 302);
    assert.equal((await c.req('/op/releases', { method: 'POST', form })).status, 409);
    const bad = { ...form, version: '1.0.1', min_supported: '2.0.0' };
    assert.equal((await c.req('/op/releases', { method: 'POST', form: bad })).status, 422);

    const cs = H.client(base);
    await cs.req('/op/login', { method: 'POST', form: { username: 'sup1', password: 'SupportPass!1', next: '/op' } });
    assert.equal((await cs.req('/op/payments')).status, 200);
    const leads = await cs.req('/op/leads');
    const csrf = cs.csrf(leads.text);
    assert.equal((await cs.req('/op/payments/1/confirm', { method: 'POST', form: { _csrf: csrf } })).status, 403);
    assert.equal((await cs.req('/op/diagnostics')).status, 403);
    assert.equal((await cs.req('/op/audit')).status, 403);
    assert.equal((await cs.req('/op/operators')).status, 403);
  });
});

test('audit-c: password-reset malformed presented key/fingerprint does not resolve', async () => {
  await H.freshDb();
  const acc = await H.seedAccount({});
  await db.q("UPDATE accounts SET owner_email = 'owner@example.com', owner_email_verified_at = UTC_TIMESTAMP() WHERE id = ?", [acc]);
  const lic = await licenceOf(acc);
  await db.q('UPDATE licences SET device_fingerprint = ? WHERE id = ?', ['fp-reset-device-1', lic.id]);
  const bad = await passwordReset.requestReset({
    email: 'owner@example.com', licenceKey: '!!bad!!', deviceFingerprint: 'fp-reset-device-1', ip: '127.0.0.1',
  });
  assert.ok(['no_matching_account', 'email_not_configured'].includes(bad.outcome));
  const n = await db.one('SELECT COUNT(*) AS n FROM password_reset_requests WHERE account_id = ?', [acc]);
  assert.equal(Number(n.n), 0);
  assert.equal(passwordReset.normalizeEmail('a@b..com'), null);
  assert.equal(passwordReset.normalizeEmail('<x>@example.com'), null);
  assert.equal(passwordReset.normalizeEmail('Owner+shop@Example.com'), 'owner+shop@example.com');
});

test('audit-c: lead XSS escaped in thanks and operator list; trial idempotent', async () => {
  await H.freshDb();
  await H.createOperator('owner4', 'OperatorPass!1');
  await H.withServer(async (base) => {
    const form = new URLSearchParams({
      shop_name: '<script>alert(2)</script>', whatsapp: '01012345678', governorate: 'القاهرة', website: '',
    });
    const lr = await fetch(base + '/lead', {
      method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: form, redirect: 'manual',
    });
    assert.equal(lr.status, 303);
    const thanks = await (await fetch(base + lr.headers.get('location'))).text();
    assert.ok(!thanks.includes('<script>alert(2)</script>'));
    const c = H.client(base);
    await c.req('/op/login', { method: 'POST', form: { username: 'owner4', password: 'OperatorPass!1', next: '/op' } });
    const leads = await c.req('/op/leads');
    assert.ok(!leads.text.includes('<script>alert(2)</script>'));

    const crypto = require('node:crypto');
    const part = (label) => crypto.createHash('sha256').update('test-device:' + label).digest('hex');
    const trialBody = {
      device_fingerprint: 'fp-trial-audit-c-1',
      install_id: 'install-fp-trial-audit-c-1',
      hardware: [part('audit-c:host'), part('audit-c:cpu'), part('audit-c:mem')],
    };
    const t1 = await json(base, '/api/licence/start-trial', trialBody);
    const t2 = await json(base, '/api/licence/start-trial', trialBody);
    assert.equal(t1.status, 200);
    assert.equal(t2.status, 200);
    const claims = await db.one("SELECT COUNT(*) AS n FROM trial_claims WHERE fingerprint = 'fp-trial-audit-c-1'");
    assert.equal(Number(claims.n), 1);
    // POST trial-status (no key in URL)
    const st = await json(base, '/api/licence/trial-status', { device_fingerprint: 'fp-trial-audit-c-1' });
    assert.equal(st.status, 200);
    assert.equal(st.j.used, true);
  });
});
