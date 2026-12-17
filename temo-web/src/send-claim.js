'use strict';
// Send claim/CAS shared by password-reset and owner-email verification.
//
// Exactly one sender may move a row into 'sending' (the claim UPDATE only
// matches claimable states, or a 'sending' row whose claim is stale), and
// only that claim token may move it on to 'sent' / 'send_failed' /
// 'pending'. Two concurrent request/resend calls therefore produce one
// mail, never two codes racing each other. A crash after the SMTP server
// accepted the message but before the 'sent' CAS leaves a stale 'sending'
// row whose code hash can never verify (verify requires 'sent'); recovery
// parks it as send_failed with the hash cleared and a fresh code is issued
// on resend — a possibly-delivered code is never silently live.
const crypto = require('node:crypto');
const db = require('./db');

// A live send is bounded by the mailer deadline (<=60s); two minutes of
// 'sending' is unambiguously a crashed/abandoned claim.
const STALE_SENDING_MS = 2 * 60 * 1000;
const TABLES = new Set(['password_reset_requests', 'owner_email_verifications']);

function table(name) {
  if (!TABLES.has(name)) throw new Error('send-claim: unknown table');
  return name;
}

async function claimSend(args) {
  return claimSendOn(db, args);
}

// Same claim on a transaction connection: the caller inserts the row and
// claims it before commit, so a concurrent request serialised on the
// account lock always sees a fresh 'sending' row — never a 'pending'
// row it would supersede while the first sender is about to mail.
async function claimSendOn(conn, { table: name, id, codeHash, expiresAt, now = new Date() }) {
  const t = table(name);
  const claimToken = crypto.randomBytes(32).toString('hex');
  const staleBefore = new Date(now.getTime() - STALE_SENDING_MS);
  const query = conn === db ? db.q : async (sql, params) => (await conn.query(sql, params))[0];
  const result = await query(
    `UPDATE ${t}
        SET code_hash = ?, status = 'sending', attempts = 0,
            expires_at = ?, sent_at = NULL, verified_at = NULL, claim_token = ?,
            sending_started_at = ?
      WHERE id = ?
        AND (status IN ('pending','send_failed','sent')
             OR (status = 'sending' AND sending_started_at < ?))`,
    [codeHash, expiresAt, claimToken, now, id, staleBefore]
  );
  return result && result.affectedRows > 0 ? claimToken : null;
}

async function finishSend({ table: name, id, claimToken, now = new Date() }) {
  const t = table(name);
  const result = await db.q(
    `UPDATE ${t} SET status = 'sent', sent_at = ?, claim_token = NULL
      WHERE id = ? AND status = 'sending' AND claim_token = ?`,
    [now, id, claimToken]
  );
  return Boolean(result && result.affectedRows > 0);
}

// notConfigured parks the row back in 'pending' (operator can resend once
// mail is configured); any other failure is 'send_failed'. Either way the
// code hash is cleared: a code nobody provably received must not verify.
async function failSend({ table: name, id, claimToken, notConfigured }) {
  const t = table(name);
  const result = await db.q(
    `UPDATE ${t}
        SET code_hash = NULL, status = ?, expires_at = NULL, claim_token = NULL
      WHERE id = ? AND status = 'sending' AND claim_token = ?`,
    [notConfigured ? 'pending' : 'send_failed', id, claimToken]
  );
  return Boolean(result && result.affectedRows > 0);
}

async function recoverStaleSending(name, now = new Date()) {
  const t = table(name);
  const staleBefore = new Date(now.getTime() - STALE_SENDING_MS);
  const result = await db.q(
    `UPDATE ${t}
        SET status = 'send_failed', code_hash = NULL, claim_token = NULL,
            expires_at = NULL
      WHERE status = 'sending' AND sending_started_at < ?`,
    [staleBefore]
  );
  return result ? Number(result.affectedRows || 0) : 0;
}

module.exports = { claimSend, claimSendOn, finishSend, failSend, recoverStaleSending, STALE_SENDING_MS };
