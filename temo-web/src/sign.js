'use strict';
// Signed licence payloads. Ed25519 from node:crypto: 64-byte signature, fast to
// verify offline, and the private key never leaves the server.
//
// The signature covers the base64url payload string exactly as transmitted, so
// the client verifies the bytes it received rather than a re-serialisation of
// them. That removes any canonical-JSON ambiguity.
const crypto = require('node:crypto');
const fs = require('node:fs');
const config = require('./config');

let cachedPrivate = null;
let cachedPublic = null;
let cachedKid = null;

function loadPrivateKey() {
  if (cachedPrivate) return cachedPrivate;
  if (!fs.existsSync(config.licencePrivateKeyPath)) {
    throw new Error(
      'licence private key missing at ' +
        config.licencePrivateKeyPath +
        ' — run `npm run keys`'
    );
  }
  cachedPrivate = crypto.createPrivateKey(fs.readFileSync(config.licencePrivateKeyPath));
  return cachedPrivate;
}

function loadPublicKey() {
  if (cachedPublic) return cachedPublic;
  if (!fs.existsSync(config.licencePublicKeyPath)) {
    throw new Error('licence public key missing at ' + config.licencePublicKeyPath);
  }
  cachedPublic = crypto.createPublicKey(fs.readFileSync(config.licencePublicKeyPath));
  return cachedPublic;
}

function keyIdFor(key) {
  const publicKey = key && key.type === 'public' ? key : crypto.createPublicKey(key);
  return crypto
    .createHash('sha256')
    .update(publicKey.export({ type: 'spki', format: 'der' }))
    .digest('hex')
    .slice(0, 16);
}

function keyId() {
  if (cachedKid) return cachedKid;
  cachedKid = keyIdFor(loadPublicKey());
  return cachedKid;
}

function b64url(buf) {
  return Buffer.from(buf).toString('base64url');
}

// Deterministic key order: identical payloads produce identical bytes, which
// makes stored envelopes comparable and tests readable.
function stableStringify(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map(stableStringify).join(',') + ']';
  const keys = Object.keys(value).sort();
  return (
    '{' + keys.map((k) => JSON.stringify(k) + ':' + stableStringify(value[k])).join(',') + '}'
  );
}

// The kid is derived from the key that actually signs, never from whatever
// public key happens to be configured. During a rotation the two differ for a
// while; stamping the configured kid onto a payload signed with the previous
// key would produce an envelope no client can verify, and the failure would
// only show up on a merchant's machine.
function signWith(payload, privateKey) {
  const body = b64url(stableStringify(payload));
  const sig = crypto.sign(null, Buffer.from(body, 'utf8'), privateKey);
  return { alg: 'Ed25519', kid: keyIdFor(privateKey), payload: body, sig: b64url(sig) };
}

function signPayload(payload) {
  return signWith(payload, loadPrivateKey());
}

function verifyEnvelope(envelope, publicKeyPem) {
  if (!envelope || typeof envelope !== 'object') return null;
  if (envelope.alg !== 'Ed25519') return null;
  if (typeof envelope.payload !== 'string' || typeof envelope.sig !== 'string') return null;
  try {
    const key = publicKeyPem
      ? crypto.createPublicKey(publicKeyPem)
      : loadPublicKey();
    const ok = crypto.verify(
      null,
      Buffer.from(envelope.payload, 'utf8'),
      key,
      Buffer.from(envelope.sig, 'base64url')
    );
    if (!ok) return null;
    return JSON.parse(Buffer.from(envelope.payload, 'base64url').toString('utf8'));
  } catch {
    return null;
  }
}

module.exports = {
  signPayload,
  signWith,
  verifyEnvelope,
  stableStringify,
  keyId,
  keyIdFor,
  loadPublicKey,
  b64url,
};
