'use strict';
// S9 — the signing key and the kid that names it.
//
// One property, and it is the one rotation depends on: the kid in an envelope
// is derived from the key that actually signed it, never from whichever public
// key happens to be configured. If these two drift apart during a rotation, the
// server emits envelopes stamped with a kid whose key did not sign them — and
// every client rejects them, on a merchant's machine, at the till.
require('./helpers'); // env + synthetic keypair before config loads
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('node:crypto');
const fs = require('node:fs');

const { signPayload, signWith, verifyEnvelope, keyId, keyIdFor } = require('../src/sign');

const PAYLOAD = {
  v: 1,
  kind: 'licence.answer',
  status: 'active',
  licence_id: 3,
  expires_at: '2099-01-01T00:00:00.000Z',
};

function pem(publicKey) {
  return publicKey.export({ type: 'spki', format: 'pem' });
}

test('S9.1 — the kid names the key that signed, not the configured one', () => {
  // The configured key signs, and its kid is the configured kid.
  const current = signPayload(PAYLOAD);
  assert.strictEqual(current.kid, keyId(), 'current key: kid matches the configuration');
  assert.deepStrictEqual(verifyEnvelope(current, null), PAYLOAD);

  // A previous key signs during rotation. Its kid must follow *it*.
  const previous = crypto.generateKeyPairSync('ed25519');
  const rotated = signWith(PAYLOAD, previous.privateKey);

  assert.strictEqual(rotated.kid, keyIdFor(previous.publicKey), 'kid follows the signing key');
  assert.notStrictEqual(rotated.kid, keyId(), 'and is not the configured kid');

  // The envelope verifies under the previous key and under nothing else.
  assert.deepStrictEqual(verifyEnvelope(rotated, pem(previous.publicKey)), PAYLOAD);
  assert.strictEqual(
    verifyEnvelope(rotated, pem(crypto.generateKeyPairSync('ed25519').publicKey)),
    null,
    'a third key does not verify it'
  );

  // And the payload bytes are identical whichever key signed: only kid and sig
  // move. That is what lets a client keep a cached payload across a rotation.
  assert.strictEqual(rotated.payload, current.payload, 'same payload bytes');
});

test('S9.2 — the packaged key set names the key the server signs with', () => {
  // Guards against the quiet failure where the server rotates but the desktop's
  // config/licence-keys.json still lists only the old kid.
  // The configured public key (config/licence-public.pem in production;
  // the synthetic test pair under helpers) must be the signing key's pair.
  const manifestPath = require('../src/config').licencePublicKeyPath;
  const publicKey = crypto.createPublicKey(fs.readFileSync(manifestPath));
  assert.strictEqual(keyIdFor(publicKey), keyId(), 'configured public key is the signing key');
  assert.strictEqual(signPayload(PAYLOAD).kid, keyIdFor(publicKey));
});
