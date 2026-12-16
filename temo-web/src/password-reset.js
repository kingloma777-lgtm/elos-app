'use strict';
// Desktop password reset by emailed 6-digit code.
//
// The desktop app's local (owner) password lives on the shop PC; this server
// cannot set it and must not learn it. What the server can do is prove the
// person at the till controls the shop owner's registered email, and hand
// back a short-lived Ed25519-signed token (same envelope as licence answers,
// src/sign.js) that the desktop verifies offline with its embedded public
// key before letting a new local password be set. The token is single-use
// by jti on the desktop side; server-side the code is burned on verify.
//
// Rules that shape everything below:
//  - Only the email registered on the account (accounts.owner_email, set by
//    the operator) can receive a code. WhatsApp remains the primary
//    identity; there is no self-service email registration here, because an
//    unverified email field would be a reset backdoor.
//  - Anti-enumeration: request answers identically whether the email is
//    registered, unknown, or paired with a wrong licence/device. The one
//    honest exception is EMAIL_NOT_CONFIGURED / send failure, which is a
//    property of the server, not of the account, so it is reported as-is —
//    identically for registered and unregistered emails.
//  - The code is never stored, logged or shown in the operator panel: only
//    HMAC-SHA256(APP_SECRET, email + code) is kept, for 10 minutes, with at
//    most 5 verify attempts. A new request supersedes the previous code.
//  - When SMTP is not configured no usable code is created. The request is
//    parked ('pending') so the operator panel shows it and can resend once
//    mail is configured, or mark it handled. Nothing claims "sent".
const crypto = require('node:crypto');
const db = require('./db');
const config = require('./config');
const audit = require('./audit');
const mailer = require('./mailer');
const sign = require('./sign');

const CODE_TTL_SECONDS = 10 * 60;
const TOKEN_TTL_SECONDS = 10 * 60;
const MAX_ATTEMPTS = 5;

function normalizeEmail(value) {
  if (typeof value !== 'string') return null;
  const email = value.trim().toLowerCase();
  if (!email || email.length > 254) return null;
  if (!/^[a-z0-9.!#$%&'*+/=?^_`{|}~-]{1,64}@[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/.test(email)) return null;
  return email;
}

// For audit rows about unknown emails: enough to correlate abuse, not a
// stored copy of an address that was never registered.
function emailHash(email) {
  return crypto.createHash('sha256').update('temo-pwreset-email:' + email).digest('hex');
}

function generateCode() {
  return String(crypto.randomInt(0, 1000000)).padStart(6, '0');
}

// Bound to the email so a hash lifted from one account's row cannot be
// brute-forced against another's, and keyed with APP_SECRET so a database
// leak alone does not make the 6-digit space searchable offline.
function codeHash(email, code) {
  return crypto
    .createHmac('sha256', config.secret)
    .update('temo-password-reset:v1:' + email + ':' + code)
    .digest('hex');
}

function hashEquals(a, b) {
  const ba = Buffer.from(String(a || ''), 'hex');
  const bb = Buffer.from(String(b || ''), 'hex');
  return ba.length === bb.length && ba.length > 0 && crypto.timingSafeEqual(ba, bb);
}

function cleanLicenceKey(value) {
  if (typeof value !== 'string') return null;
  const key = value.trim().toUpperCase();
  return /^[A-Z0-9-]{8,40}$/.test(key) ? key : null;
}

function cleanFingerprint(value) {
  if (typeof value !== 'string') return null;
  const fp = value.trim();
  return fp.length >= 8 && fp.length <= 128 ? fp : null;
}

// Resolve the account a request is allowed to act on, or null. The email
// must be the registered owner email of an active account; when the desktop
// also presents a licence key and/or device fingerprint, they must belong
// to that same account — a correct email paired with someone else's licence
// is treated exactly like an unknown email.
async function resolveAccount(email, { licenceKey, deviceFingerprint } = {}) {
  const account = await db.one(
    'SELECT id, shop_name, owner_name, owner_email, status FROM accounts WHERE owner_email = ?',
    [email]
  );
  if (!account || account.status !== 'active') return null;

  let licenceId = null;
  if (licenceKey || deviceFingerprint) {
    // Evaluate in JS over the account's licences (a handful of branches):
    // a presented key must match a licence of this account, and a presented
    // fingerprint must match that licence's bound device — or, with no key,
    // any licence of the account. An unbound licence (never activated) does
    // not contradict a fingerprint, but a fingerprint alone never matches
    // an unbound licence: that would prove nothing about the device.
    const licences = await db.all(
      `SELECT l.id, l.licence_key, l.device_fingerprint
         FROM licences l JOIN branches b ON b.id = l.branch_id
        WHERE b.account_id = ? ORDER BY l.id ASC`,
      [account.id]
    );
    const match = licences.find((l) => {
      if (licenceKey && l.licence_key !== licenceKey) return false;
      if (deviceFingerprint) {
        if (l.device_fingerprint) return l.device_fingerprint === deviceFingerprint;
        return Boolean(licenceKey);
      }
      return true;
    });
    if (!match) return null;
    licenceId = match.id;
  }
  return { account, licenceId };
}

function resetEmailText(code, shopName) {
  return [
    'أهلًا' + (shopName ? ' — ' + shopName : '') + '،',
    '',
    'كود استرجاع كلمة سر برنامج تيمو هو:',
    '',
    code,
    '',
    'الكود صالح لمدة ١٠ دقائق ولمرة واحدة. اكتبه في شاشة «نسيت كلمة السر» في البرنامج، وبعدها حدّد كلمة سر جديدة.',
    'لو أنت مطلبتش الكود ده، تجاهل الرسالة — كلمة السر الحالية مش هتتغير.',
    '',
    'تيمو',
  ].join('\n');
}

// Issue (or re-issue) the code for an existing request row and try to mail
// it. The row is updated to 'sent' only after the SMTP server accepted the
// message; on failure it lands in 'send_failed' with the hash cleared, so a
// code nobody received can never be verified against.
async function issueAndSend(row, { mail = mailer } = {}) {
  const code = generateCode();
  const now = new Date();
  const expires = new Date(now.getTime() + CODE_TTL_SECONDS * 1000);
  await db.q(
    `UPDATE password_reset_requests
        SET code_hash = ?, status = 'pending', attempts = 0,
            expires_at = ?, sent_at = NULL, verified_at = NULL
      WHERE id = ?`,
    [codeHash(row.email, code), expires, row.id]
  );
  try {
    await mail.sendMail({
      to: row.email,
      subject: 'كود استرجاع كلمة سر تيمو',
      text: resetEmailText(code, row.shop_name),
    });
  } catch (err) {
    await db.q(
      `UPDATE password_reset_requests
          SET code_hash = NULL, status = ?, expires_at = NULL
        WHERE id = ?`,
      [err && err.code === 'EMAIL_NOT_CONFIGURED' ? 'pending' : 'send_failed', row.id]
    );
    throw err;
  }
  await db.q(
    `UPDATE password_reset_requests SET status = 'sent', sent_at = ? WHERE id = ?`,
    [new Date(), row.id]
  );
  return { expiresAt: expires };
}

// POST /api/password-reset/request core. Returns an outcome the route maps
// to the anti-enumeration response; the outcome itself is for audit/tests
// and is never sent to the client verbatim.
async function requestReset({ email: rawEmail, licenceKey, deviceFingerprint, ip } = {}, deps = {}) {
  const mail = deps.mailer || mailer;
  const email = normalizeEmail(rawEmail);
  if (!email) return { outcome: 'invalid_email' };

  // A presented-but-malformed key/fingerprint is a mismatch, not an absent
  // one: ignoring it let a garbage key + a known fingerprint (or a real key
  // + garbage fingerprint) resolve as if only the good half was presented.
  const presentedBad =
    (licenceKey !== undefined && licenceKey !== null && licenceKey !== '' && !cleanLicenceKey(licenceKey)) ||
    (deviceFingerprint !== undefined && deviceFingerprint !== null && deviceFingerprint !== '' && !cleanFingerprint(deviceFingerprint));
  const resolved = presentedBad ? null : await resolveAccount(email, {
    licenceKey: cleanLicenceKey(licenceKey),
    deviceFingerprint: cleanFingerprint(deviceFingerprint),
  });

  if (!resolved) {
    await audit.log({
      actor_type: 'system',
      action: 'password_reset.requested',
      detail: { outcome: 'no_matching_account', email_hash: emailHash(email), ip: ip || null },
    });
    // Same server-side honesty as the matched path: if mail is not
    // configured, say so — it reveals nothing about this email.
    return { outcome: mail.isConfigured() ? 'no_matching_account' : 'email_not_configured' };
  }

  const { account, licenceId } = resolved;
  const row = await db.tx(async (conn) => {
    // One live request per account: a new request supersedes any earlier
    // pending/sent one, so only the newest code can ever verify.
    await conn.query(
      `UPDATE password_reset_requests SET status = 'superseded', code_hash = NULL
        WHERE account_id = ? AND status IN ('pending','sent','send_failed')`,
      [account.id]
    );
    const [ins] = await conn.query(
      `INSERT INTO password_reset_requests
         (account_id, email, licence_id, status, attempts, ip, created_at)
       VALUES (?, ?, ?, 'pending', 0, ?, ?)`,
      [account.id, email, licenceId, ip || null, new Date()]
    );
    await audit.record(conn, {
      actor_type: 'system',
      account_id: account.id,
      action: 'password_reset.requested',
      detail: { request_id: ins.insertId, licence_id: licenceId, ip: ip || null },
    });
    return { id: ins.insertId, email, shop_name: account.shop_name, account_id: account.id };
  });

  try {
    const { expiresAt } = await issueAndSend(row, { mail });
    await audit.log({
      actor_type: 'system',
      account_id: account.id,
      action: 'password_reset.sent',
      detail: { request_id: row.id, expires_at: expiresAt.toISOString() },
    });
    return { outcome: 'sent', requestId: row.id, expiresAt };
  } catch (err) {
    const notConfigured = err && err.code === 'EMAIL_NOT_CONFIGURED';
    await audit.log({
      actor_type: 'system',
      account_id: account.id,
      action: notConfigured ? 'password_reset.email_not_configured' : 'password_reset.send_failed',
      detail: { request_id: row.id },
    });
    return { outcome: notConfigured ? 'email_not_configured' : 'send_failed', requestId: row.id };
  }
}

function issueResetToken({ accountId, licenceId, email, requestId }) {
  const now = new Date();
  const expires = new Date(now.getTime() + TOKEN_TTL_SECONDS * 1000);
  const payload = {
    kind: 'password_reset',
    v: 1,
    account_id: accountId,
    licence_id: licenceId || null,
    email_hash: emailHash(email),
    request_id: requestId,
    jti: crypto.randomBytes(16).toString('hex'),
    issued_at: now.toISOString(),
    expires_at: expires.toISOString(),
    server_time: now.toISOString(),
  };
  const envelope = sign.signPayload(payload);
  return {
    envelope,
    // One opaque string the desktop can store/pass around; it is the signed
    // envelope JSON, base64url — verifiable offline, contains no code.
    resetToken: Buffer.from(JSON.stringify(envelope), 'utf8').toString('base64url'),
    expiresAt: expires,
  };
}

// POST /api/password-reset/verify core. Every failure is the same outcome:
// unknown email, no live code, expired, exhausted and wrong code are
// indistinguishable to the caller.
async function verifyReset({ email: rawEmail, code: rawCode, ip } = {}) {
  const email = normalizeEmail(rawEmail);
  const code = typeof rawCode === 'string' ? rawCode.trim() : '';
  if (!email || !/^\d{6}$/.test(code)) return { outcome: 'invalid' };

  const account = await db.one(
    'SELECT id, status FROM accounts WHERE owner_email = ?',
    [email]
  );
  if (!account || account.status !== 'active') return { outcome: 'invalid' };

  const result = await db.tx(async (conn) => {
    const [rows] = await conn.query(
      `SELECT id, licence_id, code_hash, attempts, expires_at
         FROM password_reset_requests
        WHERE account_id = ? AND status = 'sent' AND code_hash IS NOT NULL
        ORDER BY id DESC LIMIT 1 FOR UPDATE`,
      [account.id]
    );
    const row = rows[0];
    if (!row) return { outcome: 'invalid' };
    if (!row.expires_at || new Date(row.expires_at).getTime() <= Date.now()) {
      await conn.query(
        `UPDATE password_reset_requests SET status = 'superseded', code_hash = NULL WHERE id = ?`,
        [row.id]
      );
      return { outcome: 'invalid' };
    }
    if (Number(row.attempts) >= MAX_ATTEMPTS) {
      await conn.query(
        `UPDATE password_reset_requests SET status = 'exhausted', code_hash = NULL WHERE id = ?`,
        [row.id]
      );
      return { outcome: 'invalid' };
    }
    if (!hashEquals(codeHash(email, code), row.code_hash)) {
      const attempts = Number(row.attempts) + 1;
      const exhausted = attempts >= MAX_ATTEMPTS;
      await conn.query(
        `UPDATE password_reset_requests
            SET attempts = ?, status = ?, code_hash = ?
          WHERE id = ?`,
        [attempts, exhausted ? 'exhausted' : 'sent', exhausted ? null : row.code_hash, row.id]
      );
      await audit.record(conn, {
        actor_type: 'system',
        account_id: account.id,
        action: 'password_reset.verify_failed',
        detail: { request_id: row.id, attempts, exhausted, ip: ip || null },
      });
      return { outcome: 'invalid' };
    }
    // Burn the code in the same transaction that mints the token.
    await conn.query(
      `UPDATE password_reset_requests
          SET status = 'verified', code_hash = NULL, verified_at = ?
        WHERE id = ?`,
      [new Date(), row.id]
    );
    await audit.record(conn, {
      actor_type: 'system',
      account_id: account.id,
      action: 'password_reset.verified',
      detail: { request_id: row.id, licence_id: row.licence_id || null, ip: ip || null },
    });
    return { outcome: 'verified', requestId: row.id, licenceId: row.licence_id || null };
  });

  if (result.outcome !== 'verified') return result;
  const token = issueResetToken({
    accountId: account.id,
    licenceId: result.licenceId,
    email,
    requestId: result.requestId,
  });
  return { outcome: 'verified', requestId: result.requestId, ...token };
}

// ---------------------------------------------------------------------------
// Operator panel
// ---------------------------------------------------------------------------

// Latest requests first, with the shop name for context. No code material
// exists to select: code_hash is deliberately not in the column list.
async function listRequests(limit = 100) {
  return db.all(
    `SELECT r.id, r.account_id, r.email, r.licence_id, r.status, r.attempts,
            r.ip, r.created_at, r.sent_at, r.expires_at, r.verified_at,
            r.handled_by, r.handled_at, a.shop_name, a.whatsapp
       FROM password_reset_requests r
       JOIN accounts a ON a.id = r.account_id
      ORDER BY r.id DESC LIMIT ?`,
    [Math.min(Math.max(Number(limit) || 100, 1), 500)]
  );
}

async function pendingCount() {
  const row = await db.one(
    `SELECT COUNT(*) AS n FROM password_reset_requests
      WHERE status IN ('pending','send_failed')`
  );
  return row ? Number(row.n) : 0;
}

// Operator re-issue: same row, fresh code, fresh 10 minutes, attempts reset.
// Only for rows still awaiting a usable code (or a sent code the merchant
// lost). Verified/superseded/handled rows are closed history.
async function resendRequest(id, operatorId, deps = {}) {
  const mail = deps.mailer || mailer;
  const row = await db.one(
    `SELECT r.id, r.account_id, r.email, r.status, a.shop_name, a.status AS account_status, a.owner_email
       FROM password_reset_requests r JOIN accounts a ON a.id = r.account_id
      WHERE r.id = ?`,
    [id]
  );
  if (!row) return { outcome: 'not_found' };
  // Never mail a code for a suspended/closed account, or to an address that
  // is no longer the registered owner email.
  if (row.account_status !== 'active' || row.owner_email !== row.email) {
    return { outcome: 'closed', status: row.status };
  }
  if (!['pending', 'send_failed', 'sent'].includes(row.status)) {
    return { outcome: 'closed', status: row.status };
  }
  try {
    await issueAndSend(row, { mail });
  } catch (err) {
    const notConfigured = err && err.code === 'EMAIL_NOT_CONFIGURED';
    await audit.log({
      actor_type: 'operator',
      actor_id: operatorId,
      account_id: row.account_id,
      action: notConfigured ? 'password_reset.email_not_configured' : 'password_reset.send_failed',
      detail: { request_id: row.id, via: 'operator_resend' },
    });
    return { outcome: notConfigured ? 'email_not_configured' : 'send_failed' };
  }
  await audit.log({
    actor_type: 'operator',
    actor_id: operatorId,
    account_id: row.account_id,
    action: 'password_reset.resent',
    detail: { request_id: row.id },
  });
  return { outcome: 'sent' };
}

// Operator closes a request without a code (handled over WhatsApp, spam,
// duplicate). Cancels any live code on the row.
async function markHandled(id, operatorId) {
  const row = await db.one(
    'SELECT id, account_id, status FROM password_reset_requests WHERE id = ?',
    [id]
  );
  if (!row) return { outcome: 'not_found' };
  if (['verified', 'handled', 'cancelled'].includes(row.status)) {
    return { outcome: 'closed', status: row.status };
  }
  await db.tx(async (conn) => {
    await conn.query(
      `UPDATE password_reset_requests
          SET status = 'handled', code_hash = NULL, handled_by = ?, handled_at = ?
        WHERE id = ?`,
      [operatorId, new Date(), id]
    );
    await audit.record(conn, {
      actor_type: 'operator',
      actor_id: operatorId,
      account_id: row.account_id,
      action: 'password_reset.handled',
      detail: { request_id: row.id, previous_status: row.status },
    });
  });
  return { outcome: 'handled' };
}

module.exports = {
  CODE_TTL_SECONDS,
  TOKEN_TTL_SECONDS,
  MAX_ATTEMPTS,
  normalizeEmail,
  emailHash,
  generateCode,
  codeHash,
  requestReset,
  verifyReset,
  listRequests,
  pendingCount,
  resendRequest,
  markHandled,
};
