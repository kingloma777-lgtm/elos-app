'use strict';
// S2 — the licensing API, including the distinction the whole offline rule
// depends on: an answer from the server versus silence from the network.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const h = require('./helpers');
const client = require('../client/licence-client');
const config = require('../src/config');

const PUBLIC_KEY = fs.readFileSync(config.licencePublicKeyPath, 'utf8');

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

test('S2.1 activate returns a payload the client can verify offline', async () => {
  const accountId = await h.seedAccount({ shopName: 'تفعيل', branches: [{ name: 'أ', expiresInDays: 365 }] });
  const key = await keyFor(accountId);

  await h.withServer(async (base) => {
    const res = await post(base, '/api/licence/activate', {
      key,
      device_fingerprint: 'fp-alpha',
      app_version: '1.2.0',
    });

    assert.equal(res.status, 200);
    assert.equal(res.headers.get('x-temo-answer'), 'signed');
    assert.equal(res.body.alg, 'Ed25519');

    // Verify with nothing but the public key — no server call.
    const payload = client.verifyEnvelope(res.body, PUBLIC_KEY);
    assert.ok(payload, 'signature must verify against the published public key');
    assert.equal(payload.status, 'active');
    assert.equal(payload.kind, 'licence.answer');

    const row = await h.db.one(
      'SELECT id, branch_id, expires_at FROM licences WHERE licence_key = ?',
      [key]
    );
    assert.equal(payload.licence_id, row.id);
    assert.equal(payload.branch_id, row.branch_id);
    assert.equal(new Date(payload.expires_at).toISOString(), new Date(row.expires_at).toISOString());
    assert.equal(payload.plan, 'annual');
    assert.equal(payload.device_fingerprint, 'fp-alpha');
    assert.ok(payload.expires_at);
    assert.ok(payload.update_entitlement_until);
    assert.deepEqual(payload.addons, []);

    // The signature covers the exact bytes transmitted.
    const tampered = { ...res.body, sig: res.body.sig.replace(/^./, (c) => (c === 'A' ? 'B' : 'A')) };
    assert.equal(client.verifyEnvelope(tampered, PUBLIC_KEY), null);
  });
});

test('S2.2 activation is idempotent for the same fingerprint', async () => {
  const accountId = await h.seedAccount({ shopName: 'تكرار', branches: [{ name: 'أ', expiresInDays: 30 }] });
  const key = await keyFor(accountId);

  await h.withServer(async (base) => {
    const first = await post(base, '/api/licence/activate', { key, device_fingerprint: 'fp-one-0001' });
    const bound = await h.db.one('SELECT activated_at, device_fingerprint FROM licences WHERE licence_key = ?', [key]);

    const second = await post(base, '/api/licence/activate', { key, device_fingerprint: 'fp-one-0001' });
    const again = await h.db.one('SELECT activated_at, device_fingerprint FROM licences WHERE licence_key = ?', [key]);

    assert.equal(first.status, 200);
    assert.equal(second.status, 200);
    assert.equal(
      new Date(bound.activated_at).toISOString(),
      new Date(again.activated_at).toISOString(),
      'a repeat activation must not move activated_at'
    );
    assert.equal(again.device_fingerprint, 'fp-one-0001');
  });
});

test('S2.3 a different fingerprint on an active key is a conflict, not a silent re-key', async () => {
  const accountId = await h.seedAccount({ shopName: 'تعارض', branches: [{ name: 'أ', expiresInDays: 30 }] });
  const key = await keyFor(accountId);

  await h.withServer(async (base) => {
    await post(base, '/api/licence/activate', { key, device_fingerprint: 'fp-old-0001' });
    const res = await post(base, '/api/licence/activate', { key, device_fingerprint: 'fp-new-0001' });

    assert.equal(res.status, 409);
    assert.equal(res.body.code, 'DEVICE_CONFLICT');
    assert.equal(res.body.kind, 'error');
    assert.equal(res.body.action, 'operator_required');
    assert.equal(res.body.retryable, false);
    assert.equal(res.body.sig, undefined, 'a conflict must not carry a signed payload');

    // The key still belongs to the old machine.
    const row = await h.db.one('SELECT device_fingerprint FROM licences WHERE licence_key = ?', [key]);
    assert.equal(row.device_fingerprint, 'fp-old-0001');

    // And the client keeps selling: the answer is an error, not a revocation.
    const decision = client.decide({ answer: { kind: 'error', http_status: 409, code: 'DEVICE_CONFLICT' }, publicKeyPem: PUBLIC_KEY });
    assert.equal(decision.sell, true);
  });
});

test('S2.4 heartbeat refreshes the payload for the bound device', async () => {
  const accountId = await h.seedAccount({ shopName: 'نبض', branches: [{ name: 'أ', expiresInDays: 90 }] });
  const key = await keyFor(accountId);

  await h.withServer(async (base) => {
    const act = await post(base, '/api/licence/activate', { key, device_fingerprint: 'fp-hb-00001' });
    const first = client.verifyEnvelope(act.body, PUBLIC_KEY);

    await new Promise((r) => setTimeout(r, 15));
    const hb = await post(base, '/api/licence/heartbeat', { key, device_fingerprint: 'fp-hb-00001' });
    const second = client.verifyEnvelope(hb.body, PUBLIC_KEY);

    assert.equal(hb.status, 200);
    assert.equal(second.licence_id, first.licence_id);
    assert.equal(second.status, 'active');
    assert.notEqual(second.nonce, first.nonce);
    assert.ok(new Date(second.issued_at) >= new Date(first.issued_at));
  });
});

test('S2.5 rate limit per key returns 429 with Retry-After', async () => {
  const accountId = await h.seedAccount({ shopName: 'حد المعدل', branches: [{ name: 'أ', expiresInDays: 30 }] });
  const key = await keyFor(accountId);

  await h.withServer(async (base) => {
    let blocked = null;
    for (let i = 0; i < 31; i += 1) {
      const res = await post(base, '/api/licence/activate', { key, device_fingerprint: 'fp-rate-001' });
      if (res.status === 429) {
        blocked = res;
        break;
      }
      assert.equal(res.status, 200);
    }
    assert.ok(blocked, 'the 31st request inside the window must be refused');
    assert.equal(blocked.body.code, 'RATE_LIMITED');
    assert.equal(blocked.body.retryable, true);
    assert.equal(blocked.body.blocked_by, 'key');
    assert.ok(Number(blocked.headers.get('retry-after')) > 0);
  });
});

test('S2.6 a suspension is a signed answer; silence is not', async () => {
  const accountId = await h.seedAccount({ shopName: 'إيقاف', branches: [{ name: 'أ', expiresInDays: 30 }] });
  const key = await keyFor(accountId);
  const licence = await h.db.one('SELECT id FROM licences WHERE licence_key = ?', [key]);

  await h.withServer(async (base) => {
    await post(base, '/api/licence/activate', { key, device_fingerprint: 'fp-rev-0001' });
    await h.db.q("UPDATE licences SET status = 'suspended' WHERE id = ?", [licence.id]);

    const hb = await post(base, '/api/licence/heartbeat', { key, device_fingerprint: 'fp-rev-0001' });

    // 200 + signed payload: the server answered, and the answer is "stopped".
    assert.equal(hb.status, 200);
    const payload = client.verifyEnvelope(hb.body, PUBLIC_KEY);
    assert.equal(payload.status, 'suspended');

    const revoked = client.decide({
      answer: { kind: 'answer', envelope: hb.body, http_status: 200 },
      publicKeyPem: PUBLIC_KEY,
    });
    assert.equal(revoked.sell, false);
    assert.equal(revoked.reason, 'server_revoked');
  });

  // The other half of the test: with the server unreachable, the same client
  // keeps selling. This is the difference the API is built to make legible.
  const offline = await client.heartbeat('http://127.0.0.1:9', {
    key,
    fingerprint: 'fp-rev-0001',
  });
  assert.equal(offline.kind, 'transport');
  assert.equal(offline.envelope, undefined);

  const decision = client.decide({ answer: offline, publicKeyPem: PUBLIC_KEY });
  assert.equal(decision.sell, true);
  assert.equal(decision.reason, 'no_answer');
});

test('S2.7 a server error never locks the till, and neither does a forged payload', async () => {
  const errorDecision = client.decide({
    answer: { kind: 'error', http_status: 503, code: 'INTERNAL', retryable: true },
    publicKeyPem: PUBLIC_KEY,
  });
  assert.equal(errorDecision.sell, true);
  assert.equal(errorDecision.reason, 'server_error');

  const forged = client.decide({
    answer: {
      kind: 'answer',
      envelope: {
        alg: 'Ed25519',
        kid: 'deadbeef',
        payload: Buffer.from(JSON.stringify({ status: 'revoked' })).toString('base64url'),
        sig: 'AAAA',
      },
      http_status: 200,
    },
    publicKeyPem: PUBLIC_KEY,
  });
  assert.equal(forged.sell, true, 'an unverifiable payload must not stop sales');
  assert.equal(forged.reason, 'unverified_answer');
});

test('S2.8 an unknown key is a 404 and the client treats it as an error, not a lock', async () => {
  await h.withServer(async (base) => {
    const res = await post(base, '/api/licence/activate', {
      key: 'TMO-0000-0000-0000-0000-0000',
      device_fingerprint: 'fp-unknown1',
    });
    assert.equal(res.status, 404);
    assert.equal(res.body.code, 'LICENCE_NOT_FOUND');
    assert.equal(res.body.retryable, false);
  });
});

test('S2.9 releases/latest publishes version, min_supported, url, sha256 and computed forced', async () => {
  await h.withServer(async (base) => {
    const none = await fetch(base + '/api/releases/latest');
    assert.equal(none.status, 404);

    await h.db.q(
      'INSERT INTO releases (version, released_at, min_supported, forced, url, sha256, created_at) VALUES (?,?,?,?,?,?,?)',
      [
        '1.4.2',
        new Date('2026-11-01T00:00:00Z'),
        '1.3.0',
        0,
        'https://downloads.example.com/temo-1.4.2.exe',
        'a'.repeat(64),
        new Date(),
      ]
    );

    const res = await fetch(base + '/api/releases/latest?current=1.2.0');
    const body = await res.json();
    assert.equal(res.status, 200);
    assert.equal(body.version, '1.4.2');
    assert.equal(body.min_supported, '1.3.0');
    assert.equal(body.sha256, 'a'.repeat(64));
    assert.equal(body.forced, true, '1.2.0 is below min_supported 1.3.0');

    const current = await (await fetch(base + '/api/releases/latest?current=1.4.2')).json();
    assert.equal(current.forced, false);
  });
});

test('S2.10 the API is JSON, including its 404s', async () => {
  await h.withServer(async (base) => {
    const res = await fetch(base + '/api/nope');
    assert.equal(res.status, 404);
    assert.match(res.headers.get('content-type'), /application\/json/);
    const body = await res.json();
    assert.equal(body.kind, 'error');
  });
});
