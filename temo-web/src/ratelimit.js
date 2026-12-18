'use strict';
// Rate limiting without Redis: one row per bucket, an atomic upsert, a read.
// The composite ip+key check is ONE multi-row upsert + ONE read (one write
// transaction, not two): under hub load every request pays this, and commit
// latency — not CPU — is the ceiling on shared hosting. No background
// sweeper — expired buckets are pruned by the five-minute cron.
const crypto = require('node:crypto');
const db = require('./db');

// Bucket names arrive containing licence keys and IPs. Store only a hash:
// a rate_limits dump must not be a list of live licence keys.
function bucketName(bucket) {
  return crypto.createHash('sha256').update(String(bucket)).digest('hex');
}

async function hit(rawBucket, limit, windowSeconds) {
  const bucket = bucketName(rawBucket);
  await db.q(
    `INSERT INTO rate_limits (bucket, window_start, hits) VALUES (?, UTC_TIMESTAMP(), 1)
     ON DUPLICATE KEY UPDATE
       hits = IF(window_start <= UTC_TIMESTAMP() - INTERVAL ? SECOND, 1, hits + 1),
       window_start = IF(window_start <= UTC_TIMESTAMP() - INTERVAL ? SECOND, UTC_TIMESTAMP(), window_start)`,
    [bucket, windowSeconds, windowSeconds]
  );
  const row = await db.one('SELECT hits, window_start FROM rate_limits WHERE bucket = ?', [bucket]);
  return verdict(row, limit, windowSeconds);
}

function verdict(row, limit, windowSeconds) {
  const hits = row ? Number(row.hits) : 1;
  const resetIn =
    row && row.window_start
      ? Math.max(
          0,
          Math.ceil(
            (new Date(row.window_start).getTime() + windowSeconds * 1000 - Date.now()) / 1000
          )
        )
      : windowSeconds;
  return { allowed: hits <= limit, hits, limit, resetIn };
}

// The composite check the licensing API uses: a per-IP ceiling and a per-key
// ceiling, both counted, both reported. Both buckets are upserted in one
// statement (ip row first, always — a consistent lock order, so concurrent
// checks cannot deadlock each other) and read back in one query. Semantics
// are identical to two hit() calls; the cost is one write transaction and
// two round trips instead of two transactions and four.
async function check({ ip, key, ipLimit = 120, keyLimit = 30, windowSeconds = 60 }) {
  const results = {};
  if (ip && key) {
    const ipBucket = bucketName(`ip:${ip}`);
    const keyBucket = bucketName(`key:${key}`);
    await db.q(
      `INSERT INTO rate_limits (bucket, window_start, hits)
       VALUES (?, UTC_TIMESTAMP(), 1), (?, UTC_TIMESTAMP(), 1)
       ON DUPLICATE KEY UPDATE
         hits = IF(window_start <= UTC_TIMESTAMP() - INTERVAL ? SECOND, 1, hits + 1),
         window_start = IF(window_start <= UTC_TIMESTAMP() - INTERVAL ? SECOND, UTC_TIMESTAMP(), window_start)`,
      [ipBucket, keyBucket, windowSeconds, windowSeconds]
    );
    const rows = await db.q(
      'SELECT bucket, hits, window_start FROM rate_limits WHERE bucket IN (?, ?)',
      [ipBucket, keyBucket]
    );
    const byBucket = new Map((rows || []).map((r) => [r.bucket, r]));
    results.ip = verdict(byBucket.get(ipBucket), ipLimit, windowSeconds);
    results.key = verdict(byBucket.get(keyBucket), keyLimit, windowSeconds);
  } else if (ip) {
    results.ip = await hit(`ip:${ip}`, ipLimit, windowSeconds);
  } else if (key) {
    results.key = await hit(`key:${key}`, keyLimit, windowSeconds);
  }
  const blocked = Object.entries(results).find(([, r]) => !r.allowed);
  return {
    allowed: !blocked,
    blockedBy: blocked ? blocked[0] : null,
    retryAfter: blocked ? blocked[1].resetIn : 0,
    results,
  };
}

async function prune() {
  // Keep buckets past the longest window in use (24h: trial-day, lead-num).
  // Pruning at 1 hour silently reset those daily caps every hour.
  const res = await db.q(
    'DELETE FROM rate_limits WHERE window_start < UTC_TIMESTAMP() - INTERVAL 25 HOUR'
  );
  return res.affectedRows || 0;
}

module.exports = { hit, check, prune };
