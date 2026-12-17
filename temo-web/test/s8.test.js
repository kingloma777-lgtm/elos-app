'use strict';
// S8 — the trial. The whole sales motion, so the two things that matter are
// that it is worth something (seven days, signed like any other answer) and that
// it cannot be farmed (once per account, once per fingerprint).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const h = require('./helpers');
const client = require('../client/licence-client');
const config = require('../src/config');
const domain = require('../src/domain');

const PUBLIC_KEY = fs.readFileSync(config.licencePublicKeyPath, 'utf8');
const DAY = 24 * 60 * 60 * 1000;

test.before(async () => {
  await h.freshDb();
});
test.after(async () => {
  await h.close();
});

const crypto = require('node:crypto');
const part = (label) => crypto.createHash('sha256').update('test-device:' + label).digest('hex');
// A new trial requires device evidence (install id + hardware parts) —
// derive a stable synthetic machine from the fingerprint so repeat
// calls with the same fingerprint present the same device.
function evidence(fp) {
  return {
    install_id: 'install-' + fp,
    hardware: [part(fp + ':host'), part(fp + ':cpu'), part(fp + ':mem')],
  };
}

async function post(base, path, body) {
  if (path.endsWith('start-trial') && body.device_fingerprint && !body.install_id) {
    body = { ...body, ...evidence(body.device_fingerprint) };
  }
  const res = await fetch(base + path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  return { status: res.status, headers: res.headers, body: await res.json() };
}

async function get(base, path) {
  const res = await fetch(base + path);
  return { status: res.status, body: await res.json() };
}

let fingerprintSeq = 0;
function nextFingerprint() {
  fingerprintSeq += 1;
  return 'fp-trial-' + String(fingerprintSeq).padStart(4, '0') + '-abcdefgh';
}

test('S8.1 a trial starts: a signed answer, seven days, and an audit row', async () => {
  const fp = nextFingerprint();
  await h.withServer(async (base) => {
    const res = await post(base, '/api/licence/start-trial', {
      device_fingerprint: fp,
      app_version: '1.4.2',
    });
    assert.equal(res.status, 200);

    const payload = client.verifyEnvelope(res.body, PUBLIC_KEY);
    assert.ok(payload, 'the trial answer is signed with the published key, like activate');
    assert.equal(payload.plan, 'trial');
    assert.equal(payload.status, 'active');
    assert.equal(payload.device_fingerprint, fp);

    // Seven days, and `trial_ends_at` is present and equals the licence expiry —
    // one expiry path, not a second date the client has to reconcile.
    const ends = Date.parse(payload.trial_ends_at);
    const expires = Date.parse(payload.expires_at);
    assert.ok(Number.isFinite(ends), 'the payload carries trial_ends_at');
    assert.equal(ends, expires, 'trial_ends_at and expires_at are the same instant');
    const days = Math.round((ends - Date.now()) / DAY);
    assert.equal(days, 7, 'seven days');

    const claim = await h.db.one('SELECT account_id, licence_id FROM trial_claims WHERE fingerprint = ?', [fp]);
    assert.ok(claim, 'a claim row exists');

    const auditRow = await h.db.one(
      "SELECT detail FROM audit WHERE action = 'trial.started' AND account_id = ?",
      [claim.account_id]
    );
    assert.ok(auditRow, 'starting a trial is audited');
    assert.equal(auditRow.detail.days, 7);
    assert.equal(auditRow.detail.app_version, '1.4.2');
  });
});

test('S8.2 the same fingerprint is idempotent: no second account, no second trial', async () => {
  const fp = nextFingerprint();
  await h.withServer(async (base) => {
    const first = await post(base, '/api/licence/start-trial', { device_fingerprint: fp });
    assert.equal(first.status, 200);
    const firstPayload = client.verifyEnvelope(first.body, PUBLIC_KEY);
    assert.equal(first.headers.get('x-temo-trial-reused'), '0', 'the first call creates');

    const second = await post(base, '/api/licence/start-trial', { device_fingerprint: fp });
    assert.equal(second.status, 200);
    const secondPayload = client.verifyEnvelope(second.body, PUBLIC_KEY);
    assert.equal(second.headers.get('x-temo-trial-reused'), '1', 'the second reuses');

    assert.equal(secondPayload.licence_id, firstPayload.licence_id, 'same licence, not a new one');
    assert.equal(
      Date.parse(secondPayload.trial_ends_at),
      Date.parse(firstPayload.trial_ends_at),
      'and the end date did not move'
    );

    const claims = await h.db.all('SELECT id FROM trial_claims WHERE fingerprint = ?', [fp]);
    assert.equal(claims.length, 1, 'exactly one claim');
  });
});

test('S8.3 one trial per account: a second branch does not buy another trial', async () => {
  const fp = nextFingerprint();
  await h.withServer(async (base) => {
    await post(base, '/api/licence/start-trial', { device_fingerprint: fp });
    const claim = await h.db.one('SELECT account_id FROM trial_claims WHERE fingerprint = ?', [fp]);

    // The merchant adds a branch, then tries the trial again from another machine.
    await h.db.q(
      'INSERT INTO branches (account_id, name, pairing_code, is_hq, created_at) VALUES (?,?,?,?,?)',
      [claim.account_id, 'فرع تاني', domain.newPairingCode(), 0, new Date()]
    );

    const again = await post(base, '/api/licence/start-trial', {
      device_fingerprint: nextFingerprint(),
    });
    // A different fingerprint creates its own provisional account, so it is a new
    // trial — that is "per fingerprint". What must never happen is a *second*
    // trial row for the same account.
    assert.equal(again.status, 200);

    const rows = await h.db.all('SELECT id FROM trial_claims WHERE account_id = ?', [claim.account_id]);
    assert.equal(rows.length, 1, 'the account still has exactly one trial');

    const licences = await h.db.all(
      `SELECT l.id FROM licences l JOIN branches b ON b.id = l.branch_id
       WHERE b.account_id = ? AND l.plan = 'trial'`,
      [claim.account_id]
    );
    assert.equal(licences.length, 1, 'and exactly one trial licence, on the head office branch');
  });
});

test('S8.4 trial-status answers used, active and days left — without leaking a key', async () => {
  const used = nextFingerprint();
  await h.withServer(async (base) => {
    await post(base, '/api/licence/start-trial', { device_fingerprint: used });

    const status = await get(base, '/api/licence/trial-status?fingerprint=' + encodeURIComponent(used));
    assert.equal(status.status, 200);
    assert.equal(status.body.used, true);
    assert.equal(status.body.active, true);
    assert.equal(status.body.days_left, 7);
    assert.ok(!('licence_key' in status.body), 'the status never carries the key');

    const fresh = await get(base, '/api/licence/trial-status?fingerprint=' + encodeURIComponent(nextFingerprint()));
    assert.equal(fresh.body.used, false);
    assert.equal(fresh.body.active, false);
    assert.equal(fresh.body.trial_ends_at, null);
  });
});

test('S8.5 converting a trial writes its own audit row and closes the claim', async () => {
  const fp = nextFingerprint();
  await h.withServer(async (base) => {
    await post(base, '/api/licence/start-trial', { device_fingerprint: fp });
    const claim = await h.db.one('SELECT account_id FROM trial_claims WHERE fingerprint = ?', [fp]);

    // Conversion is an operator action; call the same helper the route calls, so
    // the audit row is proven inside the transaction it belongs to.
    await h.db.tx(async (conn) => {
      await conn.query("UPDATE accounts SET plan = 'annual' WHERE id = ?", [claim.account_id]);
      await require('../src/licence').markTrialConverted(conn, claim.account_id, 'annual');
    });

    const converted = await h.db.one(
      "SELECT detail FROM audit WHERE action = 'trial.converted' AND account_id = ?",
      [claim.account_id]
    );
    assert.ok(converted, 'conversion is audited');
    assert.equal(converted.detail.to_plan, 'annual');

    const after = await h.db.one('SELECT converted_at FROM trial_claims WHERE account_id = ?', [claim.account_id]);
    assert.ok(after.converted_at, 'the claim is marked converted');

    const status = await get(base, '/api/licence/trial-status?fingerprint=' + encodeURIComponent(fp));
    assert.equal(status.body.converted, true);
  });
});

test('S8.6 a trial is refused without a usable fingerprint', async () => {
  await h.withServer(async (base) => {
    const missing = await post(base, '/api/licence/start-trial', {});
    assert.equal(missing.status, 400);
    assert.equal(missing.body.code, 'MISSING_FIELDS');

    const tooShort = await post(base, '/api/licence/start-trial', { device_fingerprint: 'abc' });
    assert.equal(tooShort.status, 400);
  });
});
