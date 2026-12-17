'use strict';
// Desktop password reset by emailed 6-digit code.
//
// The desktop app's local (owner) password lives on the shop PC; this server
// cannot set it and must not learn it. What the server can do is prove the
// person at the till controls the shop owner's *verified* registered email
// (accounts.owner_email with owner_email_verified_at set — see
// src/owner-email.js; an unverified/legacy address is never a destination),
// and hand back a short-lived Ed25519-signed token (same envelope as licence
// answers, src/sign.js) that the desktop verifies offline against its device
// licence/account binding before letting a new local password be set. The
// token is single-use by jti on the desktop side; server-side the code is
// burned on verify.
//
// Rules that shape everything below:
//  - Anti-enumeration: request answers identically whether the email is
//    registered+verified, unknown, unverified, or paired with a wrong
//    licence/device. EMAIL_NOT_CONFIGURED is a property of the server, not
//    of the account, so it is reported as-is — identically for all emails.
//  - Licence/device binding is checked BEFORE a code is requested or
//    burned: a presented licence key / device fingerprint must belong to
//    the same account as the email, on both request and verify. A mismatch
//    creates no row, sends no mail and consumes no verify attempt.
//  - The code is never stored, logged or shown in the operator panel: only
//    HMAC-SHA256(APP_SECRET, email + code) is kept, for 10 minutes, with at
//    most 5 verify attempts. A new request supersedes the previous code.
//  - Sending is claim/CAS (src/send-claim.js): concurrent request/resend
//    produce one mail; a crash after SMTP accept leaves a stale 'sending'
//    row whose code cannot verify until recovery parks it as send_failed.
//  - When SMTP is not configured no usable code is created. The request is
//    parked ('pending') so the operator panel shows it and can resend once
//    mail is configured, or mark it handled. Nothing claims "sent".
const crypto = require('node:crypto');
const db = require('./db');
const config = require('./config');
const audit = require('./audit');
const mailer = require('./mailer');
const templates = require('./mail-templates');
const sendClaim = require('./send-claim');
const sign = require('./sign');
const { normalizeEmail, emailHash, generateCode } = require('./password-reset-core');

const CODE_TTL_SECONDS = 10 * 60;
const TOKEN_TTL_SECONDS = 10 * 60;
const MAX_ATTEMPTS = 5;
// A code mailed seconds ago is still live: a duplicate/concurrent
// request inside this window must not supersede it and mail another
// (mirrors owner-email REQUEST_COOLDOWN_MS). Operator resend is a
// separate deliberate path and is not cooled down.
const REQUEST_COOLDOWN_MS = 60 * 1000;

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

// A presented-but-malformed key/fingerprint is a mismatch, not an absent
// one: ignoring it would let a garbage key + a known fingerprint (or a real
// key + garbage fingerprint) resolve as if only the good half was presented.
function presentedBinding({ licenceKey, deviceFingerprint } = {}) {
  const bad =
    (licenceKey !== undefined && licenceKey !== null && licenceKey !== '' && !cleanLicenceKey(licenceKey)) ||
    (deviceFingerprint !== undefined && deviceFingerprint !== null && deviceFingerprint !== '' && !cleanFingerprint(deviceFingerprint));
  return {
    bad,
    licenceKey: cleanLicenceKey(licenceKey),
    deviceFingerprint: cleanFingerprint(deviceFingerprint),
  };
}

// Resolve the account a request/verify is allowed to act on, or null. The
// email must be the *verified* owner email of an active account; when the
// desktop also presents a licence key and/or device fingerprint, they must
// belong to that same account — a correct email paired with someone else's
// licence is treated exactly like an unknown email.
async function resolveAccount(email, { licenceKey, deviceFingerprint } = {}) {
  const account = await db.one(
    `SELECT id, shop_name, owner_name, owner_email, owner_email_verified_at, status
       FROM accounts WHERE owner_email = ?`,
    [email]
  );
  if (!account || account.status !== 'active' || !account.owner_email_verified_at) return null;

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

// Issue (or re-issue) the code for an existing request row and try to mail
// it, under the send claim. The row reaches 'sent' only after the SMTP
// server accepted the message *and* this claim still owns the row; on
// failure it lands in 'send_failed' (or back in 'pending' when mail is not
// configured) with the hash cleared, so a code nobody received can never
// be verified against.
async function issueAndSend(row, { mail = mailer, now = new Date() } = {}) {
  // requestReset claims inside its transaction (row.preclaimed) so the
  // claim is visible the moment the account lock is released; resend /
  // cron paths claim here as before.
  const code = row.preclaimed ? row.preclaimed.code : generateCode();
  const expires = row.preclaimed
    ? row.preclaimed.expires
    : new Date(now.getTime() + CODE_TTL_SECONDS * 1000);
  const claimToken = row.preclaimed ? row.preclaimed.claimToken : await sendClaim.claimSend({
    table: 'password_reset_requests',
    id: row.id,
    codeHash: codeHash(row.email, code),
    expiresAt: expires,
    now,
  });
  if (!claimToken) return { outcome: 'already_sending' };
  try {
    await mail.sendMail({
      to: row.email,
      ...templates.passwordResetMail({ code, shopName: row.shop_name }),
    });
  } catch (err) {
    const notConfigured = err && err.code === 'EMAIL_NOT_CONFIGURED';
    await sendClaim.failSend({
      table: 'password_reset_requests', id: row.id, claimToken, notConfigured,
    });
    return { outcome: notConfigured ? 'email_not_configured' : 'send_failed' };
  }
  const finished = await sendClaim.finishSend({
    table: 'password_reset_requests', id: row.id, claimToken, now: new Date(),
  });
  return finished
    ? { outcome: 'sent', expiresAt: expires }
    : { outcome: 'superseded' };
}

// POST /api/password-reset/request core. Returns an outcome the route maps
// to the anti-enumeration response; the outcome itself is for audit/tests
// and is never sent to the client verbatim.
async function requestReset(
  { email: rawEmail, licenceKey, deviceFingerprint, ip } = {},
  deps = {}
) {
  const mail = deps.mailer || mailer;
  const now = deps.now || new Date();
  const email = normalizeEmail(rawEmail);
  if (!email) return { outcome: 'invalid_email' };

  const binding = presentedBinding({ licenceKey, deviceFingerprint });
  const resolved = binding.bad ? null : await resolveAccount(email, binding);

  if (!resolved) {
    await audit.log({
      actor_type: 'system',
      action: 'password_reset.requested',
      detail: { outcome: 'no_matching_account', email_hash: emailHash(email), ip: ip || null },
    });
    return { outcome: mail.isConfigured() ? 'no_matching_account' : 'email_not_configured' };
  }

  const { account, licenceId } = resolved;
  const row = await db.tx(async (conn) => {
    // Lock the account row first: with no live request row yet there is
    // nothing for the FOR UPDATE below to lock, so two concurrent first
    // requests could both insert and both mail a code. Serialised on the
    // account, the second sees the first row (pending/sending) instead.
    await conn.query('SELECT id FROM accounts WHERE id = ? FOR UPDATE', [account.id]);
    // One live request per account, and never two sends at once: a fresh
    // 'sending' claim blocks a concurrent request outright (no new row, no
    // second mail); a stale claim is a crashed send and is superseded.
    const [live] = await conn.query(
      `SELECT id, status, sending_started_at, sent_at FROM password_reset_requests
        WHERE account_id = ? AND status IN ('pending','sending','sent','send_failed')
        FOR UPDATE`,
      [account.id]
    );
    const freshSending = live.find((r) => r.status === 'sending'
      && r.sending_started_at
      && new Date(r.sending_started_at).getTime() > now.getTime() - sendClaim.STALE_SENDING_MS);
    if (freshSending) return { alreadySending: true, id: freshSending.id };
    // Concurrent duplicates serialise here, but the first may already
    // have finished sending (sink/fast SMTP) before the second acquires
    // the lock — that is still the same burst, not a deliberate resend.
    const freshSent = live.find((r) => r.status === 'sent'
      && r.sent_at
      && new Date(r.sent_at).getTime() > now.getTime() - REQUEST_COOLDOWN_MS);
    if (freshSent) return { alreadySending: true, id: freshSent.id };
    await conn.query(
      `UPDATE password_reset_requests
          SET status = 'superseded', code_hash = NULL, claim_token = NULL
        WHERE account_id = ? AND status IN ('pending','sending','sent','send_failed')`,
      [account.id]
    );
    const [ins] = await conn.query(
      `INSERT INTO password_reset_requests
         (account_id, email, licence_id, status, attempts, ip, created_at)
       VALUES (?, ?, ?, 'pending', 0, ?, ?)`,
      [account.id, email, licenceId, ip || null, now]
    );
    // Claim the send inside this transaction: committing a bare
    // 'pending' row left a window where a concurrent request (serialised
    // on the account lock above) superseded it and mailed a second code
    // before the first sender claimed. Now it sees fresh 'sending'.
    const code = generateCode();
    const expires = new Date(now.getTime() + CODE_TTL_SECONDS * 1000);
    const claimToken = await sendClaim.claimSendOn(conn, {
      table: 'password_reset_requests',
      id: ins.insertId,
      codeHash: codeHash(email, code),
      expiresAt: expires,
      now,
    });
    await audit.record(conn, {
      actor_type: 'system',
      account_id: account.id,
      action: 'password_reset.requested',
      detail: { request_id: ins.insertId, licence_id: licenceId, ip: ip || null },
    });
    return {
      id: ins.insertId, email, shop_name: account.shop_name, account_id: account.id,
      preclaimed: claimToken ? { code, expires, claimToken } : null,
    };
  });
  if (row.alreadySending) return { outcome: 'already_sending', requestId: row.id };

  const sendAndAudit = async () => {
    const sent = await issueAndSend(row, { mail, now });
    await audit.log({
      actor_type: 'system',
      account_id: account.id,
      action: sent.outcome === 'sent'
        ? 'password_reset.sent'
        : sent.outcome === 'email_not_configured'
          ? 'password_reset.email_not_configured'
          : 'password_reset.' + sent.outcome,
      detail: {
        request_id: row.id,
        ...(sent.expiresAt ? { expires_at: sent.expiresAt.toISOString() } : {}),
      },
    });
    return sent;
  };
  // Anti-enumeration timing: the row is already parked above, so when mail
  // is configured the SMTP exchange (seconds, or a 10s deadline on outage)
  // must not be awaited by the public route — a known email would answer
  // measurably slower than an unknown/mismatched one. The send continues
  // in-process; a crash leaves pending/sending for operator resend and
  // stale-claim recovery. Unconfigured mail stays synchronous so the
  // honest 503 needs no SMTP timing to hide.
  if (deps.deferSend && mail.isConfigured()) {
    sendAndAudit().catch((err) => {
      console.error('[password-reset] deferred send failed:', (err && err.code) || 'unknown');
    });
    return { outcome: 'queued', requestId: row.id };
  }
  const sent = await sendAndAudit();
  return { ...sent, requestId: row.id };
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
    resetToken: Buffer.from(JSON.stringify(envelope), 'utf8').toString('base64url'),
    expiresAt: expires,
  };
}

// POST /api/password-reset/verify core. Every failure is the same outcome:
// unknown/unverified email, licence/device mismatch, no live code, expired,
// exhausted and wrong code are indistinguishable to the caller. The binding
// is resolved before the code row is touched, so a mismatched device can
// neither burn the code nor consume an attempt.
async function verifyReset(
  { email: rawEmail, code: rawCode, licenceKey, deviceFingerprint, ip } = {},
  deps = {}
) {
  const now = deps.now || new Date();
  const email = normalizeEmail(rawEmail);
  const code = typeof rawCode === 'string' ? rawCode.trim() : '';
  if (!email || !/^\d{6}$/.test(code)) return { outcome: 'invalid' };

  const binding = presentedBinding({ licenceKey, deviceFingerprint });
  if (binding.bad) return { outcome: 'invalid' };
  const resolved = await resolveAccount(email, binding);
  if (!resolved) return { outcome: 'invalid' };
  const { account } = resolved;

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
    // The code was issued for a specific licence when one was presented at
    // request time; a different licence of the same account cannot redeem
    // it (and does not consume an attempt by trying).
    if (row.licence_id && resolved.licenceId && Number(row.licence_id) !== Number(resolved.licenceId)) {
      return { outcome: 'invalid' };
    }
    if (!row.expires_at || new Date(row.expires_at).getTime() <= now.getTime()) {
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
      [now, row.id]
    );
    await audit.record(conn, {
      actor_type: 'system',
      account_id: account.id,
      action: 'password_reset.verified',
      detail: { request_id: row.id, licence_id: row.licence_id || null, ip: ip || null },
    });
    // A code requested without a licence (licence_id NULL) but redeemed
    // with a verified binding adopts that licence into the token: minting
    // licence_id NULL burned the code for a token the bound desktop must
    // reject. The binding was already proven against this account above.
    return {
      outcome: 'verified',
      requestId: row.id,
      licenceId: row.licence_id || resolved.licenceId || null,
    };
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
// 'sending' / 'send_failed' rows are operator-visible by design.
async function listRequests(limit = 100) {
  return db.all(
    `SELECT r.id, r.account_id, r.email, r.licence_id, r.status, r.attempts,
            r.ip, r.created_at, r.sent_at, r.expires_at, r.verified_at,
            r.sending_started_at, r.handled_by, r.handled_at, a.shop_name, a.whatsapp
       FROM password_reset_requests r
       JOIN accounts a ON a.id = r.account_id
      ORDER BY r.id DESC LIMIT ?`,
    [Math.min(Math.max(Number(limit) || 100, 1), 500)]
  );
}

async function pendingCount() {
  const row = await db.one(
    `SELECT COUNT(*) AS n FROM password_reset_requests
      WHERE status IN ('pending','sending','send_failed')`
  );
  return row ? Number(row.n) : 0;
}

// Operator re-issue: same row, fresh code, fresh 10 minutes, attempts reset.
// Only for rows still awaiting a usable code (or a sent code the merchant
// lost, or a stale crashed 'sending' claim). A fresh in-flight send is
// reported, never duplicated. Verified/superseded/handled rows are closed.
async function resendRequest(id, operatorId, deps = {}) {
  const mail = deps.mailer || mailer;
  const now = deps.now || new Date();
  const row = await db.one(
    `SELECT r.id, r.account_id, r.email, r.status, r.sending_started_at,
            a.shop_name, a.status AS account_status, a.owner_email,
            a.owner_email_verified_at
       FROM password_reset_requests r JOIN accounts a ON a.id = r.account_id
      WHERE r.id = ?`,
    [id]
  );
  if (!row) return { outcome: 'not_found' };
  // Never mail a code for a suspended/closed account, or to an address that
  // is no longer the verified owner email.
  if (row.account_status !== 'active' || row.owner_email !== row.email
    || !row.owner_email_verified_at) {
    return { outcome: 'closed', status: row.status };
  }
  if (row.status === 'sending'
    && row.sending_started_at
    && new Date(row.sending_started_at).getTime() > now.getTime() - sendClaim.STALE_SENDING_MS) {
    return { outcome: 'already_sending', status: row.status };
  }
  if (!['pending', 'send_failed', 'sent', 'sending'].includes(row.status)) {
    return { outcome: 'closed', status: row.status };
  }
  const sent = await issueAndSend(row, { mail, now });
  await audit.log({
    actor_type: 'operator',
    actor_id: operatorId,
    account_id: row.account_id,
    action: sent.outcome === 'sent'
      ? 'password_reset.resent'
      : sent.outcome === 'email_not_configured'
        ? 'password_reset.email_not_configured'
        : 'password_reset.' + sent.outcome,
    detail: { request_id: row.id, via: 'operator_resend' },
  });
  return sent;
}

// Operator closes a request without a code (handled over WhatsApp, spam,
// duplicate). Cancels any live code on the row, including an in-flight
// send claim (its finish CAS then fails and the mailed code stays dead).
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
          SET status = 'handled', code_hash = NULL, claim_token = NULL,
              handled_by = ?, handled_at = ?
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

async function recoverStaleSending(now = new Date()) {
  return sendClaim.recoverStaleSending('password_reset_requests', now);
}

// Bounded crash recovery for the deferred send: a process that died after
// parking the row but before claiming it (or while mail was unconfigured
// and has since been configured) leaves a fresh 'pending' row the user is
// still waiting on. The five-minute cron re-issues those — only recent
// rows (older requests are the operator's deliberate resend, never a
// surprise code hours later), only while mail is configured, and through
// the same claim CAS, so a concurrent operator resend cannot double-mail.
const RETRY_PENDING_WINDOW_MS = 15 * 60 * 1000;
async function retryPending(deps = {}) {
  const mail = deps.mailer || mailer;
  const now = deps.now || new Date();
  const limit = Math.min(Math.max(Number(deps.limit) || 10, 1), 50);
  if (!mail.isConfigured()) return 0;
  const rows = await db.all(
    `SELECT r.id, r.account_id, r.email, a.shop_name
       FROM password_reset_requests r JOIN accounts a ON a.id = r.account_id
      WHERE r.status = 'pending' AND r.created_at > ?
        AND a.status = 'active' AND a.owner_email = r.email
        AND a.owner_email_verified_at IS NOT NULL
      ORDER BY r.id ASC LIMIT ?`,
    [new Date(now.getTime() - RETRY_PENDING_WINDOW_MS), limit]
  );
  let sent = 0;
  for (const row of rows) {
    const result = await issueAndSend(row, { mail, now });
    if (result.outcome === 'sent') sent += 1;
    await audit.log({
      actor_type: 'system',
      account_id: row.account_id,
      action: result.outcome === 'sent'
        ? 'password_reset.sent'
        : 'password_reset.' + result.outcome,
      detail: { request_id: row.id, via: 'cron_retry_pending' },
    });
  }
  return sent;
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
  recoverStaleSending,
  retryPending,
};
