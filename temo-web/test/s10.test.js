'use strict';
// S10 — the machine id, decided in one place.
//
// Three paths, and the rule behind all three: a fingerprint never refuses a
// sale and never locks anything. It decides only whether this answer may bind
// the licence to this machine, or whether a human has to look.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const h = require('./helpers');

test.before(async () => {
  await h.freshDb();
});
test.after(async () => {
  await h.close();
});

async function keyFor(accountId, index = 0) {
  const rows = await h.db.all(
    `SELECT l.licence_key FROM licences l JOIN branches b ON b.id = l.branch_id
     WHERE b.account_id = ? ORDER BY l.id`,
    [accountId]
  );
  return rows[index].licence_key;
}

async function post(base, path, body) {
  const res = await fetch(base + path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  return { status: res.status, headers: res.headers, body: await res.json() };
}

const part = (label) => crypto.createHash('sha256').update('test-device:' + label).digest('hex');

// Three signals. `hostname` and `cpu` match across a RAM upgrade; that is the
// "closely enough" case the rebind path exists for.
const MACHINE_A = [part('hostname-a'), part('cpu-x'), part('memory-16')];
const MACHINE_A_UPGRADED = [part('hostname-a'), part('cpu-x'), part('memory-32')];
const MACHINE_B = [part('hostname-b'), part('cpu-y'), part('memory-8')];

async function boundLicence(name) {
  const accountId = await h.seedAccount({
    shopName: name,
    branches: [{ name: 'أ', expiresInDays: 365 }],
  });
  return { accountId, key: await keyFor(accountId) };
}

// Read the audit rows for one licence. `detail` is JSON; `db.js` parses known
// JSON columns on read, so it arrives as an object — but a row written before
// that normalisation, or by another path, could still be a string.
async function auditFor(licenceId, action) {
  const rows = await h.db.all('SELECT action, detail FROM audit WHERE action = ? ORDER BY id', [action]);
  return rows
    .map((row) => ({
      action: row.action,
      detail: typeof row.detail === 'string' ? JSON.parse(row.detail) : row.detail,
    }))
    .filter((row) => row.detail && row.detail.licence_id === licenceId);
}

test('S10.1 — the same install id and the same hardware: no rebind, no audit row', async () => {
  const { key } = await boundLicence('هوية أ');
  const installId = crypto.randomBytes(16).toString('hex');

  await h.withServer(async (base) => {
    const first = await post(base, '/api/licence/activate', {
      key,
      device_fingerprint: 'fp-install-a',
      install_id: installId,
      hardware: MACHINE_A,
    });
    assert.equal(first.status, 200, 'first activate binds');

    const row = await h.db.one(
      'SELECT device_install_id, device_parts, activated_at FROM licences WHERE licence_key = ?',
      [key]
    );
    assert.equal(row.device_install_id, installId, 'install id recorded');
    assert.equal(row.device_parts, MACHINE_A.join(','), 'signal hashes recorded, not the signals');
    const boundAt = String(row.activated_at);

    // Second call: identical identity. Nothing moves.
    const second = await post(base, '/api/licence/activate', {
      key,
      device_fingerprint: 'fp-install-a',
      install_id: installId,
      hardware: MACHINE_A,
    });
    assert.equal(second.status, 200);

    const after = await h.db.one(
      'SELECT device_install_id, activated_at FROM licences WHERE licence_key = ?',
      [key]
    );
    assert.equal(after.device_install_id, installId);
    assert.equal(String(after.activated_at), boundAt, 'activated_at did not move');

    const licenceId = JSON.parse(Buffer.from(first.body.payload, 'base64url').toString('utf8')).licence_id;
    assert.equal((await auditFor(licenceId, 'licence.rebound')).length, 0, 'no rebind was recorded');
  });
});

test('S10.2 — the install id is gone but the machine still matches: rebind, and audit it', async () => {
  const { key } = await boundLicence('هوية ب');
  const installId = crypto.randomBytes(16).toString('hex');
  const newInstallId = crypto.randomBytes(16).toString('hex');

  await h.withServer(async (base) => {
    const first = await post(base, '/api/licence/activate', {
      key,
      device_fingerprint: 'fp-original',
      install_id: installId,
      hardware: MACHINE_A,
    });
    assert.equal(first.status, 200);
    const licenceId = JSON.parse(
      Buffer.from(first.body.payload, 'base64url').toString('utf8')
    ).licence_id;

    // App data wiped (or a restore onto the same PC): a new install id, and one
    // signal changed because the RAM was upgraded. Two of three still match.
    const second = await post(base, '/api/licence/activate', {
      key,
      device_fingerprint: 'fp-original',
      install_id: newInstallId,
      hardware: MACHINE_A_UPGRADED,
    });
    assert.equal(second.status, 200, 'a move is allowed, not refused');

    const row = await h.db.one(
      'SELECT device_install_id, device_parts FROM licences WHERE licence_key = ?',
      [key]
    );
    assert.equal(row.device_install_id, newInstallId, 'the licence follows the machine');
    assert.equal(row.device_parts, MACHINE_A_UPGRADED.join(','));

    const rebinds = await auditFor(licenceId, 'licence.rebound');
    assert.equal(rebinds.length, 1, 'the rebind left exactly one row');
    const detail = rebinds[0].detail;
    assert.equal(detail.old_install_id, installId);
    assert.equal(detail.new_install_id, newInstallId);
    assert.equal(detail.matched, 2);
    assert.equal(detail.needed, 2);
  });
});

test('S10.3 — a genuinely different machine: 409 for a human, and nothing changes', async () => {
  const { key } = await boundLicence('هوية ج');
  const installId = crypto.randomBytes(16).toString('hex');

  await h.withServer(async (base) => {
    await post(base, '/api/licence/activate', {
      key,
      device_fingerprint: 'fp-c-000001',
      install_id: installId,
      hardware: MACHINE_A,
    });

    const res = await post(base, '/api/licence/activate', {
      key,
      device_fingerprint: 'fp-c-other',
      install_id: crypto.randomBytes(16).toString('hex'),
      hardware: MACHINE_B,
    });

    assert.equal(res.status, 409, 'a different machine is a conflict');
    assert.equal(res.body.code, 'DEVICE_CONFLICT');
    assert.equal(res.body.action, 'operator_required', 'a human is asked, not a lock');
    assert.equal(res.body.payload, undefined, 'no payload, so nothing to trust');
    assert.equal(res.body.matched, 0);
    assert.equal(res.body.needed, 2);

    const row = await h.db.one(
      'SELECT device_install_id, device_parts FROM licences WHERE licence_key = ?',
      [key]
    );
    assert.equal(row.device_install_id, installId, 'the binding did not move');
    assert.equal(row.device_parts, MACHINE_A.join(','), 'and neither did the evidence');
  });
});

test('S10.4 — the same install id on different hardware is a copy, not a move: 409', async () => {
  const { key } = await boundLicence('هوية د');
  const installId = crypto.randomBytes(16).toString('hex');

  await h.withServer(async (base) => {
    await post(base, '/api/licence/activate', {
      key,
      device_fingerprint: 'fp-d-000001',
      install_id: installId,
      hardware: MACHINE_A,
    });

    // Someone copied the app data folder to another PC. The install id travels
    // with it; the hardware does not.
    const res = await post(base, '/api/licence/activate', {
      key,
      device_fingerprint: 'fp-d-000001',
      install_id: installId,
      hardware: MACHINE_B,
    });

    assert.equal(res.status, 409, 'a copied data folder is refused');
    assert.equal(res.body.reason, 'hardware');

    const row = await h.db.one('SELECT device_parts FROM licences WHERE licence_key = ?', [key]);
    assert.equal(row.device_parts, MACHINE_A.join(','));
  });
});

test('S10.5 — an old client that sends only a fingerprint still binds, and still conflicts', async () => {
  const { key } = await boundLicence('هوية ه');

  await h.withServer(async (base) => {
    const first = await post(base, '/api/licence/activate', {
      key,
      device_fingerprint: 'fp-legacy',
    });
    assert.equal(first.status, 200, 'a client from before install ids can still activate');

    const row = await h.db.one('SELECT device_fingerprint FROM licences WHERE licence_key = ?', [key]);
    assert.equal(row.device_fingerprint, 'fp-legacy');

    const other = await post(base, '/api/licence/activate', {
      key,
      device_fingerprint: 'fp-legacy-other',
    });
    assert.equal(other.status, 409, 'and the old strict rule still applies without evidence');
  });
});
