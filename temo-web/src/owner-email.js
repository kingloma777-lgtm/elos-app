'use strict';
// Owner-email binding: verified-only source of truth for password reset.
//
// accounts.owner_email may be used as a reset destination ONLY when
// accounts.owner_email_verified_at is set. A new or changed address is
// pending in owner_email_verifications until the owner proves control of
// that mailbox with the emailed 6-digit code (HMAC hash only at rest,
// expiry, attempt cap, request rate cap, actor/audit on every step). The
// old verified address stays active until verification succeeds; success
// cancels every outstanding reset code and notifies the old and new
// addresses. A legacy operator-typed owner_email (verified_at NULL) is not
// trusted: it must go through this same verification before reset works.
//
// Initiation is operator-owner only — that is the secure setup path for an
// account with no registered email. Branch managers and normal desktop
// users have no route here and cannot change the server binding; the
// desktop's mobile_link_email is a separate local feature and is never
// consulted for reset. Verification itself needs only the code (the owner
// may read it to the operator, or a future owner UI may post it), because
// possessing the code is the proof being checked.
const crypto = require('node:crypto');
const db = require('./db');
const config = require('./config');
const audit = require('./audit');
const mailer = require('./mailer');
const templates = require('./mail-templates');
const sendClaim = require('./send-claim');
const { normalizeEmail, emailHash, generateCode } = require('./password-reset-core');

const CODE_TTL_SECONDS = 30 * 60;
const MAX_ATTEMPTS = 5;
const MAX_REQUESTS_PER_HOUR = 3;
const REQUEST_COOLDOWN_MS = 60 * 1000;
const LIVE_STATUSES = ['pending', 'sending', 'sent', 'send_failed'];

// Bound to account + address so a hash lifted from one row cannot be
// brute-forced against another, keyed with APP_SECRET like reset codes.
function verificationCodeHash(accountId, email, code) {
  return crypto
    .createHmac('sha256', config.secret)
    .update('temo-owner-email-verify:v1:' + accountId + ':' + email + ':' + code)
    .digest('hex');
}

function hashEquals(a, b) {
  const ba = Buffer.from(String(a || ''), 'hex');
  const bb = Buffer.from(String(b || ''), 'hex');
  return ba.length === bb.length && ba.length > 0 && crypto.timingSafeEqual(ba, bb);
}

async function issueAndSend(row, { mail = mailer, now = new Date() } = {}) {
  const code = generateCode();
  const expires = new Date(now.getTime() + CODE_TTL_SECONDS * 1000);
  const claimToken = await sendClaim.claimSend({
    table: 'owner_email_verifications',
    id: row.id,
    codeHash: verificationCodeHash(row.account_id, row.pending_email, code),
    expiresAt: expires,
    now,
  });
  if (!claimToken) return { outcome: 'already_sending' };
  const message = templates.ownerEmailVerifyMail({
    code,
    shopName: row.shop_name,
    minutes: CODE_TTL_SECONDS / 60,
  });
  try {
    await mail.sendMail({ to: row.pending_email, ...message });
  } catch (err) {
    const notConfigured = err && err.code === 'EMAIL_NOT_CONFIGURED';
    await sendClaim.failSend({
      table: 'owner_email_verifications', id: row.id, claimToken, notConfigured,
    });
    return { outcome: notConfigured ? 'email_not_configured' : 'send_failed' };
  }
  const finished = await sendClaim.finishSend({
    table: 'owner_email_verifications', id: row.id, claimToken, now: new Date(),
  });
  // Superseded/cancelled while the mail was in flight: it may have arrived,
  // but its code is dead and must not be reported as a live verification.
  return finished ? { outcome: 'sent', expiresAt: expires } : { outcome: 'superseded' };
}

// Operator-owner initiation (also the unregistered-account setup path).
// The pending address does NOT touch accounts.owner_email.
async function requestVerification(
  { accountId, email: rawEmail, operatorId, ip } = {},
  deps = {}
) {
  const mail = deps.mailer || mailer;
  const now = deps.now || new Date();
  if (!operatorId) return { outcome: 'forbidden' };
  const email = normalizeEmail(rawEmail);
  if (!email) return { outcome: 'invalid_email' };
  // Every check that decides whether a code may be issued runs inside the
  // transaction under the account row lock. Checking rate/cooldown/taken
  // before the tx let two concurrent operator submits both pass, insert
  // two live pending rows and mail two codes (rate cap bypassed, either
  // code verifiable). Serialised here, the second submit sees the first
  // row and hits the cooldown / already-sending outcome instead.
  const row = await db.tx(async (conn) => {
    const [accounts] = await conn.query(
      'SELECT id, shop_name, owner_email, owner_email_verified_at, status FROM accounts WHERE id = ? FOR UPDATE',
      [accountId]
    );
    const account = accounts[0];
    if (!account) return { outcome: 'not_found' };
    if (account.owner_email === email && account.owner_email_verified_at) {
      return { outcome: 'already_verified' };
    }
    const [others] = await conn.query(
      'SELECT id FROM accounts WHERE owner_email = ? AND id <> ?',
      [email, accountId]
    );
    if (others.length) return { outcome: 'email_taken' };
    const [otherPending] = await conn.query(
      `SELECT id FROM owner_email_verifications
        WHERE pending_email = ? AND account_id <> ?
          AND status IN ('pending','sending','sent','send_failed')`,
      [email, accountId]
    );
    if (otherPending.length) return { outcome: 'email_taken' };
    const [recent] = await conn.query(
      `SELECT id, status, sending_started_at, created_at FROM owner_email_verifications
        WHERE account_id = ? AND created_at > ? ORDER BY id DESC`,
      [accountId, new Date(now.getTime() - 3600 * 1000)]
    );
    const freshSending = recent.find((r) => r.status === 'sending'
      && r.sending_started_at
      && new Date(r.sending_started_at).getTime() > now.getTime() - sendClaim.STALE_SENDING_MS);
    if (freshSending) return { outcome: 'already_sending' };
    if (recent.length >= MAX_REQUESTS_PER_HOUR) return { outcome: 'rate_limited' };
    if (recent.length
      && new Date(recent[0].created_at).getTime() > now.getTime() - REQUEST_COOLDOWN_MS) {
      return { outcome: 'rate_limited' };
    }
    // No fresh send exists (checked above under the lock), so a 'sending'
    // row here is a stale crashed claim and is superseded with the rest —
    // leaving it live would let its possibly-delivered code verify later.
    await conn.query(
      `UPDATE owner_email_verifications
          SET status = 'superseded', code_hash = NULL, claim_token = NULL
        WHERE account_id = ? AND status IN ('pending','sending','sent','send_failed')`,
      [accountId]
    );
    const [ins] = await conn.query(
      `INSERT INTO owner_email_verifications
         (account_id, pending_email, status, attempts, requested_by, ip, created_at)
       VALUES (?, ?, 'pending', 0, ?, ?, ?)`,
      [accountId, email, operatorId, ip || null, now]
    );
    await audit.record(conn, {
      actor_type: 'operator',
      actor_id: operatorId,
      account_id: accountId,
      action: 'account.owner_email_verification_requested',
      detail: {
        verification_id: ins.insertId,
        old_email_hash: account.owner_email ? emailHash(account.owner_email) : null,
        new_email_hash: emailHash(email),
        ip: ip || null,
      },
    });
    return {
      id: ins.insertId, account_id: accountId, pending_email: email, shop_name: account.shop_name,
    };
  });
  if (row.outcome) return row;

  const sent = await issueAndSend(row, { mail, now });
  await audit.log({
    actor_type: 'operator',
    actor_id: operatorId,
    account_id: accountId,
    action: sent.outcome === 'sent'
      ? 'account.owner_email_verification_sent'
      : 'account.owner_email_verification_' + sent.outcome,
    detail: { verification_id: row.id, new_email_hash: emailHash(email) },
  });
  return { ...sent, verificationId: row.id };
}

// Code verification. Every failure is the same outcome; attempts/expiry are
// enforced on the row. On success the binding flips atomically, outstanding
// reset codes are cancelled in the same transaction, and old/new addresses
// are notified afterwards (best-effort, audited by hash — a notification
// failure never un-verifies the binding).
async function verifyVerification({ email: rawEmail, code: rawCode, operatorId, ip } = {}, deps = {}) {
  const mail = deps.mailer || mailer;
  const now = deps.now || new Date();
  const email = normalizeEmail(rawEmail);
  const code = typeof rawCode === 'string' ? rawCode.trim() : '';
  if (!email || !/^\d{6}$/.test(code)) return { outcome: 'invalid' };

  const result = await db.tx(async (conn) => {
    const [rows] = await conn.query(
      `SELECT id, account_id, code_hash, attempts, expires_at
         FROM owner_email_verifications
        WHERE pending_email = ? AND status = 'sent' AND code_hash IS NOT NULL
        ORDER BY id DESC LIMIT 1 FOR UPDATE`,
      [email]
    );
    const row = rows[0];
    if (!row) return { outcome: 'invalid' };
    if (!row.expires_at || new Date(row.expires_at).getTime() <= now.getTime()) {
      await conn.query(
        `UPDATE owner_email_verifications SET status = 'superseded', code_hash = NULL WHERE id = ?`,
        [row.id]
      );
      return { outcome: 'invalid' };
    }
    if (Number(row.attempts) >= MAX_ATTEMPTS
      || !hashEquals(verificationCodeHash(row.account_id, email, code), row.code_hash)) {
      const attempts = Number(row.attempts) + 1;
      const exhausted = attempts >= MAX_ATTEMPTS;
      await conn.query(
        `UPDATE owner_email_verifications
            SET attempts = ?, status = ?, code_hash = ?
          WHERE id = ?`,
        [attempts, exhausted ? 'exhausted' : 'sent', exhausted ? null : row.code_hash, row.id]
      );
      await audit.record(conn, {
        actor_type: operatorId ? 'operator' : 'system',
        actor_id: operatorId || null,
        account_id: row.account_id,
        action: 'account.owner_email_verification_failed',
        detail: { verification_id: row.id, attempts, exhausted, ip: ip || null },
      });
      return { outcome: 'invalid' };
    }

    const [accounts] = await conn.query(
      'SELECT id, shop_name, owner_email FROM accounts WHERE id = ? FOR UPDATE',
      [row.account_id]
    );
    const account = accounts[0];
    if (!account) return { outcome: 'invalid' };
    const [taken] = await conn.query(
      'SELECT id FROM accounts WHERE owner_email = ? AND id <> ?',
      [email, row.account_id]
    );
    if (taken.length) {
      // Another account verified this address first (concurrent pending):
      // burn this row so its code cannot become live if that binding is
      // later cleared inside this code's TTL.
      await conn.query(
        `UPDATE owner_email_verifications SET status = 'superseded', code_hash = NULL WHERE id = ?`,
        [row.id]
      );
      return { outcome: 'invalid' };
    }

    const oldEmail = account.owner_email || null;
    await conn.query(
      'UPDATE accounts SET owner_email = ?, owner_email_verified_at = ? WHERE id = ?',
      [email, now, row.account_id]
    );
    await conn.query(
      `UPDATE owner_email_verifications
          SET status = 'verified', code_hash = NULL, verified_at = ?, claim_token = NULL
        WHERE id = ?`,
      [now, row.id]
    );
    await conn.query(
      `UPDATE owner_email_verifications
          SET status = 'superseded', code_hash = NULL, claim_token = NULL
        WHERE account_id = ? AND id <> ?
          AND status IN ('pending','sending','sent','send_failed')`,
      [row.account_id, row.id]
    );
    // Codes mailed to the old address (or issued under the old binding)
    // must not survive the flip.
    await conn.query(
      `UPDATE password_reset_requests
          SET status = 'superseded', code_hash = NULL, claim_token = NULL
        WHERE account_id = ? AND status IN ('pending','sending','sent','send_failed')`,
      [row.account_id]
    );
    await audit.record(conn, {
      actor_type: operatorId ? 'operator' : 'system',
      actor_id: operatorId || null,
      account_id: row.account_id,
      action: 'account.owner_email_verified',
      detail: {
        verification_id: row.id,
        old_email_hash: oldEmail ? emailHash(oldEmail) : null,
        new_email_hash: emailHash(email),
        ip: ip || null,
      },
    });
    return {
      outcome: 'verified',
      accountId: row.account_id,
      shopName: account.shop_name,
      oldEmail,
      newEmail: email,
    };
  });

  if (result.outcome !== 'verified') return result;
  const notified = { old: false, new: false };
  const targets = [];
  if (result.oldEmail && result.oldEmail !== result.newEmail) {
    targets.push({ key: 'old', to: result.oldEmail, isNewAddress: false });
  }
  targets.push({ key: 'new', to: result.newEmail, isNewAddress: true });
  for (const target of targets) {
    try {
      await mail.sendMail({
        to: target.to,
        ...templates.ownerEmailChangedMail({
          shopName: result.shopName, isNewAddress: target.isNewAddress,
        }),
      });
      notified[target.key] = true;
    } catch {
      notified[target.key] = false;
    }
    await audit.log({
      actor_type: 'system',
      account_id: result.accountId,
      action: 'account.owner_email_change_notified',
      detail: {
        target: target.key,
        email_hash: emailHash(target.to),
        delivered: notified[target.key],
      },
    });
  }
  return { outcome: 'verified', accountId: result.accountId, notified };
}

// Operator-owner removal of the binding (empty form field). Cancels pending
// verifications and reset codes; notifies the removed address.
async function clearOwnerEmail({ accountId, operatorId } = {}, deps = {}) {
  const mail = deps.mailer || mailer;
  if (!operatorId) return { outcome: 'forbidden' };
  const account = await db.one(
    'SELECT id, shop_name, owner_email FROM accounts WHERE id = ?',
    [accountId]
  );
  if (!account) return { outcome: 'not_found' };
  const oldEmail = account.owner_email || null;
  await db.tx(async (conn) => {
    await conn.query(
      'UPDATE accounts SET owner_email = NULL, owner_email_verified_at = NULL WHERE id = ?',
      [accountId]
    );
    await conn.query(
      `UPDATE owner_email_verifications
          SET status = 'cancelled', code_hash = NULL, claim_token = NULL
        WHERE account_id = ? AND status IN ('pending','sending','sent','send_failed')`,
      [accountId]
    );
    await conn.query(
      `UPDATE password_reset_requests
          SET status = 'superseded', code_hash = NULL, claim_token = NULL
        WHERE account_id = ? AND status IN ('pending','sending','sent','send_failed')`,
      [accountId]
    );
    await audit.record(conn, {
      actor_type: 'operator',
      actor_id: operatorId,
      account_id: accountId,
      action: 'account.owner_email_cleared',
      detail: { old_email_hash: oldEmail ? emailHash(oldEmail) : null, new_email_hash: null },
    });
  });
  let notified = false;
  if (oldEmail) {
    try {
      await mail.sendMail({
        to: oldEmail,
        ...templates.ownerEmailChangedMail({ shopName: account.shop_name, isNewAddress: false }),
      });
      notified = true;
    } catch { notified = false; }
  }
  return { outcome: 'cleared', notified };
}

async function cancelPending({ accountId, operatorId } = {}) {
  if (!operatorId) return { outcome: 'forbidden' };
  const result = await db.q(
    `UPDATE owner_email_verifications
        SET status = 'cancelled', code_hash = NULL, claim_token = NULL
      WHERE account_id = ? AND status IN ('pending','sending','sent','send_failed')`,
    [accountId]
  );
  await audit.log({
    actor_type: 'operator',
    actor_id: operatorId,
    account_id: accountId,
    action: 'account.owner_email_verification_cancelled',
    detail: { cancelled: result ? Number(result.affectedRows || 0) : 0 },
  });
  return { outcome: 'cancelled' };
}

// Latest live pending verification for the operator account page. No code
// material exists in the column list.
async function pendingForAccount(accountId) {
  return db.one(
    `SELECT id, pending_email, status, attempts, created_at, sent_at, expires_at, requested_by
       FROM owner_email_verifications
      WHERE account_id = ? AND status IN ('pending','sending','sent','send_failed')
      ORDER BY id DESC LIMIT 1`,
    [accountId]
  );
}

async function recoverStaleSending(now = new Date()) {
  return sendClaim.recoverStaleSending('owner_email_verifications', now);
}

module.exports = {
  CODE_TTL_SECONDS,
  MAX_ATTEMPTS,
  MAX_REQUESTS_PER_HOUR,
  LIVE_STATUSES,
  verificationCodeHash,
  requestVerification,
  verifyVerification,
  clearOwnerEmail,
  cancelPending,
  pendingForAccount,
  recoverStaleSending,
};
