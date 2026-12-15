'use strict';
// Passwords and sessions. scrypt from node:crypto — no bcrypt, because bcrypt
// is a native addon and the host forbids anything that needs compiling.
const crypto = require('node:crypto');
const { promisify } = require('node:util');
const db = require('./db');
const config = require('./config');

const scrypt = promisify(crypto.scrypt);

const SCRYPT = { N: 16384, r: 8, p: 1, keylen: 64 };

// Format: scrypt$N$r$p$salt_b64$hash_b64 — self-describing so the parameters
// can be raised later without invalidating existing hashes.
async function hashPassword(password) {
  if (typeof password !== 'string' || password.length < 8) {
    throw new Error('password must be at least 8 characters');
  }
  const salt = crypto.randomBytes(16);
  const derived = await scrypt(password, salt, SCRYPT.keylen, {
    N: SCRYPT.N,
    r: SCRYPT.r,
    p: SCRYPT.p,
    maxmem: 64 * 1024 * 1024,
  });
  return [
    'scrypt',
    SCRYPT.N,
    SCRYPT.r,
    SCRYPT.p,
    salt.toString('base64'),
    derived.toString('base64'),
  ].join('$');
}

async function verifyPassword(password, stored) {
  if (typeof password !== 'string' || typeof stored !== 'string') return false;
  const parts = stored.split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
  const [, N, r, p, saltB64, hashB64] = parts;
  const salt = Buffer.from(saltB64, 'base64');
  const expected = Buffer.from(hashB64, 'base64');
  let derived;
  try {
    derived = await scrypt(password, salt, expected.length, {
      N: Number(N),
      r: Number(r),
      p: Number(p),
      maxmem: 64 * 1024 * 1024,
    });
  } catch {
    return false;
  }
  if (derived.length !== expected.length) return false;
  return crypto.timingSafeEqual(derived, expected);
}

// ---------------------------------------------------------------------------
// Sessions: a random token in an HttpOnly cookie, the row in MySQL. Nothing
// sensitive lives in the cookie, so a stolen backup of the cookie is useless
// once the row is deleted.
// ---------------------------------------------------------------------------
const COOKIE = 'temo_sid';
const TTL = {
  operator: 12 * 60 * 60 * 1000,
  merchant: 30 * 24 * 60 * 60 * 1000,
};

function parseCookies(header = '') {
  const out = {};
  for (const part of String(header).split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    const k = part.slice(0, i).trim();
    if (k) out[k] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

async function createSession(res, actorType, actorId, req) {
  const token = crypto.randomBytes(32).toString('base64url');
  const now = new Date();
  const expires = new Date(now.getTime() + TTL[actorType]);
  await db.q(
    'INSERT INTO sessions (token, actor_type, actor_id, created_at, expires_at, ip, user_agent) VALUES (?,?,?,?,?,?,?)',
    [
      token,
      actorType,
      actorId,
      now,
      expires,
      (req && req.ip) || null,
      ((req && req.get('user-agent')) || '').slice(0, 255),
    ]
  );
  res.cookie(COOKIE, token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: config.publicUrl.startsWith('https://'),
    maxAge: TTL[actorType],
    path: '/',
  });
  return token;
}

async function getSession(req) {
  const token = parseCookies(req.headers.cookie)[COOKIE];
  if (!token || token.length !== 43) return null;
  const row = await db.one(
    'SELECT token, actor_type, actor_id, expires_at FROM sessions WHERE token = ?',
    [token]
  );
  if (!row) return null;
  if (new Date(row.expires_at).getTime() <= Date.now()) {
    await db.q('DELETE FROM sessions WHERE token = ?', [token]);
    return null;
  }
  return row;
}

async function destroySession(req, res) {
  const token = parseCookies(req.headers.cookie)[COOKIE];
  if (token) await db.q('DELETE FROM sessions WHERE token = ?', [token]);
  res.clearCookie(COOKIE, { path: '/' });
}

// CSRF: an HMAC of the session token, so no extra storage and no cookie the
// browser sends on its own.
function csrfToken(sessionToken) {
  return crypto
    .createHmac('sha256', config.secret)
    .update('csrf:' + sessionToken)
    .digest('base64url')
    .slice(0, 32);
}

function checkCsrf(req, session) {
  const sent = (req.body && req.body._csrf) || req.get('x-csrf') || '';
  const expected = csrfToken(session.token);
  const a = Buffer.from(String(sent));
  const b = Buffer.from(expected);
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function timingSafeEqualStr(a, b) {
  const ba = Buffer.from(String(a || ''));
  const bb = Buffer.from(String(b || ''));
  if (ba.length !== bb.length) return false;
  return crypto.timingSafeEqual(ba, bb);
}

// ---------------------------------------------------------------------------
// The half-way state between a correct password and a correct second factor.
//
// The password is not kept in the page and not re-posted: instead a short-lived
// signed cookie names the operator who already proved the password. It carries
// no session and cannot be used anywhere but the second-factor form, and it
// expires in five minutes.
// ---------------------------------------------------------------------------
const PENDING_COOKIE = 'temo_2fa';
const PENDING_TTL_MS = 5 * 60 * 1000;

function signPending(operatorId, expiresAt) {
  const body = `${operatorId}.${expiresAt}`;
  const mac = crypto.createHmac('sha256', config.secret).update('2fa:' + body).digest('base64url');
  return `${body}.${mac}`;
}

function createPendingFactor(res, operatorId) {
  const expiresAt = Date.now() + PENDING_TTL_MS;
  res.cookie(PENDING_COOKIE, signPending(operatorId, expiresAt), {
    httpOnly: true,
    sameSite: 'lax',
    secure: config.publicUrl.startsWith('https://'),
    maxAge: PENDING_TTL_MS,
    path: '/op',
  });
}

function readPendingFactor(req) {
  const raw = parseCookies(req.headers.cookie)[PENDING_COOKIE];
  if (!raw) return null;
  const parts = String(raw).split('.');
  if (parts.length !== 3) return null;
  const [id, expiresAt, mac] = parts;
  const expected = crypto
    .createHmac('sha256', config.secret)
    .update('2fa:' + id + '.' + expiresAt)
    .digest('base64url');
  if (!timingSafeEqualStr(mac, expected)) return null;
  if (Number(expiresAt) <= Date.now()) return null;
  return { operatorId: Number(id) };
}

function clearPendingFactor(res) {
  res.clearCookie(PENDING_COOKIE, { path: '/op' });
}

module.exports = {
  hashPassword,
  verifyPassword,
  createSession,
  getSession,
  destroySession,
  csrfToken,
  checkCsrf,
  parseCookies,
  timingSafeEqualStr,
  createPendingFactor,
  readPendingFactor,
  clearPendingFactor,
  SCRYPT,
};
