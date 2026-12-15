'use strict';
// TOTP (RFC 6238) and its recovery codes, using node:crypto only.
//
// Why hand-rolled: the host forbids anything that compiles, and the only
// dependency-free option is the standard library. HMAC-SHA1, a thirty-second
// step, six digits and one window of drift are all fixed here rather than
// configurable, because a configurable drift window is a security bug waiting
// for someone to widen it.
//
// Base32 is implemented because that is the alphabet every authenticator app
// speaks. Secrets are 20 random bytes (160 bits), the RFC 4226 recommendation.
const crypto = require('node:crypto');

const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const STEP_SECONDS = 30;
const DIGITS = 6;
const DRIFT_WINDOWS = 1; // accept the previous and the next window, nothing more

// ---------------------------------------------------------------------------
// Base32 (RFC 4648, no padding — authenticator apps accept unpadded secrets)
// ---------------------------------------------------------------------------
function base32Encode(buf) {
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of buf) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += B32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}

function base32Decode(str) {
  const clean = String(str).toUpperCase().replace(/=+$/, '').replace(/\s+/g, '');
  let bits = 0;
  let value = 0;
  const out = [];
  for (const ch of clean) {
    const idx = B32.indexOf(ch);
    if (idx < 0) throw new Error('invalid base32 character: ' + ch);
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

// ---------------------------------------------------------------------------
// HOTP / TOTP
// ---------------------------------------------------------------------------
function counterBuffer(counter) {
  const buf = Buffer.alloc(8);
  buf.writeBigUInt64BE(BigInt(counter));
  return buf;
}

function hotp(secret, counter) {
  const key = typeof secret === 'string' ? base32Decode(secret) : secret;
  const hmac = crypto.createHmac('sha1', key).update(counterBuffer(counter)).digest();
  // Dynamic truncation, RFC 4226 §5.3.
  const offset = hmac[hmac.length - 1] & 0x0f;
  const bin =
    ((hmac[offset] & 0x7f) << 24) |
    ((hmac[offset + 1] & 0xff) << 16) |
    ((hmac[offset + 2] & 0xff) << 8) |
    (hmac[offset + 3] & 0xff);
  return String(bin % 10 ** DIGITS).padStart(DIGITS, '0');
}

function stepAt(ms = Date.now()) {
  return Math.floor(ms / 1000 / STEP_SECONDS);
}

function totp(secret, ms = Date.now()) {
  return hotp(secret, stepAt(ms));
}

/**
 * Verifies a six-digit code against the current window and one window either
 * side. Returns the matched step (so a caller can refuse a replay) or null.
 *
 * Comparison is constant-time per candidate; there are only three candidates,
 * so the loop leaks nothing useful.
 */
function verifyTotp(secret, code, ms = Date.now()) {
  const given = String(code == null ? '' : code).replace(/\s+/g, '');
  if (!/^\d{6}$/.test(given)) return null;
  const current = stepAt(ms);
  for (let delta = -DRIFT_WINDOWS; delta <= DRIFT_WINDOWS; delta += 1) {
    const step = current + delta;
    const expected = hotp(secret, step);
    const a = Buffer.from(expected);
    const b = Buffer.from(given);
    if (a.length === b.length && crypto.timingSafeEqual(a, b)) return step;
  }
  return null;
}

// ---------------------------------------------------------------------------
// Enrolment
// ---------------------------------------------------------------------------
function generateSecret() {
  return base32Encode(crypto.randomBytes(20));
}

/** The URI an authenticator app scans. `issuer` and `account` are display only. */
function otpauthUri({ secret, account, issuer = 'Temo' }) {
  const label = encodeURIComponent(issuer) + ':' + encodeURIComponent(account);
  const params = new URLSearchParams({
    secret,
    issuer,
    algorithm: 'SHA1',
    digits: String(DIGITS),
    period: String(STEP_SECONDS),
  });
  return `otpauth://totp/${label}?${params.toString()}`;
}

/** The secret in four-character groups, so a human can retype it. */
function grouped(secret) {
  return String(secret).replace(/(.{4})/g, '$1 ').trim();
}

// ---------------------------------------------------------------------------
// Recovery codes
//
// Ten codes, each 10 characters from an unambiguous alphabet (no O/0, I/1/L).
// Only the SHA-256 of a code is stored; the plaintext is shown once at
// enrolment and never again. "Single use" is enforced by `used_at`.
// ---------------------------------------------------------------------------
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

function generateRecoveryCodes(count = 10) {
  const codes = [];
  for (let i = 0; i < count; i += 1) {
    let code = '';
    for (let j = 0; j < 10; j += 1) {
      code += CODE_ALPHABET[crypto.randomInt(0, CODE_ALPHABET.length)];
    }
    codes.push(code.slice(0, 5) + '-' + code.slice(5));
  }
  return codes;
}

function hashRecoveryCode(code) {
  const normalized = String(code).toUpperCase().replace(/[^A-Z0-9]/g, '');
  return crypto.createHash('sha256').update('temo-recovery:' + normalized).digest('hex');
}

module.exports = {
  base32Encode,
  base32Decode,
  hotp,
  totp,
  verifyTotp,
  stepAt,
  generateSecret,
  otpauthUri,
  grouped,
  generateRecoveryCodes,
  hashRecoveryCode,
  STEP_SECONDS,
  DIGITS,
  DRIFT_WINDOWS,
};
