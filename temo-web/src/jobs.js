'use strict';
// Everything periodic. The host gives us a five-minute cron and nothing else,
// so this runs in one short HTTP request (or one CLI invocation) and does only
// small, indexed updates. It must never approach the 25%/60s resource ceiling.
const db = require('./db');
const ratelimit = require('./ratelimit');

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

  const detail = {
    licences_expired: licences.affectedRows || 0,
    addons_expired: addons.affectedRows || 0,
    sessions_deleted: sessions.affectedRows || 0,
    codes_deleted: codes.affectedRows || 0,
    rate_buckets_deleted: rates,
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
