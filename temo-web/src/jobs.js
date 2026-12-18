'use strict';
// Everything periodic. The host gives us a five-minute cron and nothing else,
// so this runs in one short HTTP request (or one CLI invocation) and does only
// small, indexed updates. It must never approach the 25%/60s resource ceiling.
const db = require('./db');
const ratelimit = require('./ratelimit');
const passwordReset = require('./password-reset');
const ownerEmail = require('./owner-email');
const hub = require('./hub');

async function tick(source = 'cron') {
  // DATETIME has no fractional seconds, and MySQL rounds rather than truncates,
  // so a timestamp taken "now" can land half a second in the future. Floor it:
  // a run that has not finished cannot have happened at a time after now.
  const startedAt = new Date(Math.floor(Date.now() / 1000) * 1000);
  const t0 = Date.now();

  // Expiry is a fact of the clock, but the status column is what the operator
  // list filters on, so keep it true. effectiveStatus() recomputes anyway, so a
  // missed cron run can never sell a dead licence.
  const licences = await db.q(
    "UPDATE licences SET status = 'expired' WHERE status = 'active' AND expires_at IS NOT NULL AND expires_at <= UTC_TIMESTAMP()"
  );
  const addons = await db.q(
    "UPDATE addons SET status = 'expired' WHERE status = 'active' AND expires_at IS NOT NULL AND expires_at <= UTC_TIMESTAMP()"
  );
  const sessions = await db.q('DELETE FROM sessions WHERE expires_at <= UTC_TIMESTAMP()');
  const codes = await db.q(
    'DELETE FROM login_codes WHERE expires_at <= UTC_TIMESTAMP() - INTERVAL 1 DAY'
  );
  const rates = await ratelimit.prune();
  // Unbounded-growth tables: login_throttle gets a row per guessed username,
  // cron_runs a row every five minutes forever, reset requests are history.
  const throttlePruned = await db.q(
    'DELETE FROM login_throttle WHERE updated_at < UTC_TIMESTAMP() - INTERVAL 7 DAY AND (locked_until IS NULL OR locked_until <= UTC_TIMESTAMP())'
  );
  const cronPruned = await db.q(
    'DELETE FROM cron_runs WHERE ran_at < UTC_TIMESTAMP() - INTERVAL 30 DAY'
  );
  await db.q(
    `DELETE FROM owner_email_verifications
      WHERE created_at < UTC_TIMESTAMP() - INTERVAL 90 DAY
        AND status IN ('verified','superseded','exhausted','cancelled')`
  );
  const resetsPruned = await db.q(
    `DELETE FROM password_reset_requests
      WHERE created_at < UTC_TIMESTAMP() - INTERVAL 90 DAY
        AND status IN ('verified','handled','superseded','exhausted','cancelled')`
  );

  // Crash-after-accept recovery: a send claim older than the stale window
  // is parked as send_failed with its code hash cleared (the possibly
  // delivered code can never verify; resend issues a fresh one).
  const staleResetSends = await passwordReset.recoverStaleSending();
  const staleOwnerEmailSends = await ownerEmail.recoverStaleSending();
  // Fresh 'pending' rows whose deferred/initiated send never claimed
  // (crash before claim, or mail configured since) are re-issued inside
  // a short window; older rows stay for the operator's deliberate resend.
  // Two per type per tick: each send is bounded by the SMTP deadline, and
  // the tick must stay far under the host's request ceiling — the next
  // five-minute tick drains the rest.
  const resetPendingRetried = await passwordReset.retryPending({ limit: 2 });
  const ownerEmailPendingRetried = await ownerEmail.retryPending({ limit: 2 });

  // Sync envelope cleanup: bounded pass deleting only envelopes every
  // other branch has acked past the retention grace (hub.js). Best
  // effort — a housekeeping failure must not fail the whole tick; the
  // next tick (and ack/push-triggered passes) retry.
  let syncCompacted = { deleted: 0, bytes: 0, tombstones_pruned: 0 };
  let syncCompactError = null;
  try {
    syncCompacted = await hub.pruneConsumedEnvelopes({});
  } catch (err) {
    syncCompactError = err.code || err.message || 'cleanup_failed';
  }

  const detail = {
    sync_envelopes_compacted: syncCompacted.deleted,
    sync_bytes_compacted: syncCompacted.bytes,
    sync_tombstones_pruned: syncCompacted.tombstones_pruned,
    ...(syncCompactError ? { sync_compact_error: syncCompactError } : {}),
    licences_expired: licences.affectedRows || 0,
    addons_expired: addons.affectedRows || 0,
    sessions_deleted: sessions.affectedRows || 0,
    codes_deleted: codes.affectedRows || 0,
    rate_buckets_deleted: rates,
    throttle_deleted: throttlePruned.affectedRows || 0,
    cron_runs_deleted: cronPruned.affectedRows || 0,
    reset_requests_deleted: resetsPruned.affectedRows || 0,
    stale_reset_sends_recovered: staleResetSends,
    stale_owner_email_sends_recovered: staleOwnerEmailSends,
    reset_pending_retried: resetPendingRetried,
    owner_email_pending_retried: ownerEmailPendingRetried,
    ms: Date.now() - t0,
    source,
  };

  const [res] = await db.pool.query(
    'INSERT INTO cron_runs (job, ran_at, detail) VALUES (?,?,?)',
    ['tick', startedAt, JSON.stringify(detail)]
  );

  return { run_id: res.insertId, ran_at: startedAt.toISOString(), ...detail };
}

async function lastRun() {
  return db.one('SELECT id, job, ran_at, detail FROM cron_runs ORDER BY id DESC LIMIT 1');
}

module.exports = { tick, lastRun };
