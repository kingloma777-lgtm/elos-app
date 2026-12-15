'use strict';
// Login throttling, in the database because the host has no Redis and Passenger
// may run more than one process.
//
// Two independent buckets per attempt: one per username, one per IP. Either can
// lock the door on its own, and the lockout grows: the first lock is thirty
// seconds, then sixty, then two minutes, doubling to a fifteen-minute ceiling.
// A fixed delay is trivially waited out; a growing one makes guessing cost more
// than the password is worth, while a typo costs half a minute.
//
// A bucket decays: an hour after the last failure the count starts again, so a
// user who mistyped three times in March is not locked in April.
const db = require('./db');

const BASE_LOCK_SECONDS = 30;
const MAX_LOCK_SECONDS = 15 * 60;
const DECAY_MS = 60 * 60 * 1000;

// Thresholds: a username is cheap to guess at, so it locks at three. An IP is
// shared by everyone behind one router, so it gets a looser ten before locking —
// otherwise one customer's fat fingers lock out a whole shop.
const USERNAME_THRESHOLD = 3;
const IP_THRESHOLD = 10;

/** Seconds to lock after `failures` failures. Zero below the threshold. */
function lockSecondsFor(failures, threshold) {
  if (failures < threshold) return 0;
  const doublings = failures - threshold;
  return Math.min(MAX_LOCK_SECONDS, BASE_LOCK_SECONDS * 2 ** doublings);
}

async function read(bucket) {
  const row = await db.one(
    'SELECT failures, locked_until, updated_at FROM login_throttle WHERE bucket = ?',
    [bucket]
  );
  return row || { failures: 0, locked_until: null, updated_at: null };
}

/**
 * Is this bucket locked right now? Returns seconds remaining, rounded up, so a
 * caller can put an honest number in front of a human.
 */
async function status(bucket) {
  const row = await read(bucket);
  const failures = Number(row.failures) || 0;
  if (!row.locked_until) return { locked: false, retryAfter: 0, failures };
  const remaining = Math.ceil((new Date(row.locked_until).getTime() - Date.now()) / 1000);
  if (remaining <= 0) return { locked: false, retryAfter: 0, failures };
  return { locked: true, retryAfter: remaining, failures };
}

/** Records one failure and returns the bucket's new state. */
async function fail(bucket, threshold) {
  // Serialised per bucket with SELECT ... FOR UPDATE: the previous
  // read-modify-write let N parallel guesses all read the same count and
  // write back count+1, so the lockout never engaged under concurrency.
  return db.tx(async (conn) => {
    const now = Date.now();
    await conn.query(
      'INSERT IGNORE INTO login_throttle (bucket, failures, locked_until, updated_at) VALUES (?,0,NULL,?)',
      [bucket, new Date(now)]
    );
    const [rows] = await conn.query(
      'SELECT failures, locked_until, updated_at FROM login_throttle WHERE bucket = ? FOR UPDATE',
      [bucket]
    );
    const row = rows[0] || { failures: 0, updated_at: null };
    const lastAt = row.updated_at ? new Date(row.updated_at).getTime() : 0;
    const decayed = !lastAt || now - lastAt > DECAY_MS;
    const failures = (decayed ? 0 : Number(row.failures) || 0) + 1;
    const lockSeconds = lockSecondsFor(failures, threshold);
    const lockedUntil = lockSeconds > 0 ? new Date(now + lockSeconds * 1000) : null;
    await conn.query(
      'UPDATE login_throttle SET failures = ?, locked_until = ?, updated_at = ? WHERE bucket = ?',
      [failures, lockedUntil, new Date(now), bucket]
    );
    return { failures, locked: lockSeconds > 0, retryAfter: lockSeconds, threshold };
  });
}

/** Forgets a bucket. Called on a successful login. */
async function clear(bucket) {
  await db.q('DELETE FROM login_throttle WHERE bucket = ?', [bucket]);
}

/**
 * The whole door check for one attempt: both buckets, the worst one wins.
 * `username` is lowercased so `Owner` and `owner` cannot be guessed separately.
 */
async function gate({ username, ip }) {
  const buckets = [];
  if (username) buckets.push({ bucket: 'user:' + String(username).toLowerCase(), kind: 'username' });
  if (ip) buckets.push({ bucket: 'ip:' + ip, kind: 'ip' });

  let worst = null;
  for (const entry of buckets) {
    const state = await status(entry.bucket);
    if (state.locked && (!worst || state.retryAfter > worst.retryAfter)) {
      worst = { ...state, ...entry };
    }
  }
  return { allowed: !worst, blockedBy: worst ? worst.kind : null, retryAfter: worst ? worst.retryAfter : 0 };
}

/** Records a failure on both buckets and reports the longest resulting lock. */
async function punish({ username, ip }) {
  const out = { username: null, ip: null };
  if (username) out.username = await fail('user:' + String(username).toLowerCase(), USERNAME_THRESHOLD);
  if (ip) out.ip = await fail('ip:' + ip, IP_THRESHOLD);

  const locked = [out.username, out.ip].filter((r) => r && r.locked);
  const worst = locked.sort((a, b) => b.retryAfter - a.retryAfter)[0] || null;
  return {
    locked: Boolean(worst),
    retryAfter: worst ? worst.retryAfter : 0,
    username: out.username,
    ip: out.ip,
  };
}

/** Forgets both buckets for a successful sign-in. */
async function forgive({ username }) {
  // Only the username bucket is forgiven. Clearing the IP bucket on any
  // successful login let an attacker with one valid account reset the
  // per-IP lockout at will between guessing runs against other accounts.
  if (username) await clear('user:' + String(username).toLowerCase());
}

/** "45 ثانية" / "3 دقايق" — for the message a locked-out human actually reads. */
function humanizeSeconds(seconds) {
  const s = Math.max(1, Math.ceil(Number(seconds) || 0));
  if (s < 60) return `${s} ثانية`;
  const minutes = Math.floor(s / 60);
  const rest = s % 60;
  const word = minutes === 1 ? 'دقيقة' : minutes === 2 ? 'دقيقتين' : `${minutes} دقايق`;
  return rest ? `${word} و${rest} ثانية` : word;
}

module.exports = {
  status,
  fail,
  clear,
  gate,
  punish,
  forgive,
  humanizeSeconds,
  lockSecondsFor,
  USERNAME_THRESHOLD,
  IP_THRESHOLD,
  BASE_LOCK_SECONDS,
  MAX_LOCK_SECONDS,
};
