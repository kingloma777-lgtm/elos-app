'use strict';
// Audit is append-only and written inside the same transaction as the change it
// describes, so an action without a row is impossible rather than unlikely.
const db = require('./db');

async function record(conn, entry) {
  const {
    actor_type = 'system',
    actor_id = null,
    account_id = null,
    action,
    detail = null,
    reason = null,
    store_id = null,
  } = entry;
  const sql =
    'INSERT INTO audit (actor_type, actor_id, account_id, action, detail, reason, `at`, store_id) VALUES (?,?,?,?,?,?,?,?)';
  const params = [
    actor_type,
    actor_id,
    account_id,
    action,
    detail === null ? null : JSON.stringify(detail),
    reason,
    new Date(),
    store_id,
  ];
  const target = conn || db.pool;
  try {
    await target.query(sql, params);
  } catch (err) {
    // Pool queue-limit must surface as 503 OVERLOADED here too, not a 500:
    // this path bypasses db.q().
    throw db.mapPoolError ? db.mapPoolError(err) : err;
  }
}

// Convenience for code paths that are not already inside a transaction.
async function log(entry) {
  return record(null, entry);
}

async function forAccount(accountId, limit = 100) {
  return db.all(
    'SELECT id, actor_type, actor_id, action, detail, reason, `at` FROM audit WHERE account_id = ? ORDER BY id DESC LIMIT ?',
    [accountId, Number(limit)]
  );
}

async function recent(limit = 60) {
  return db.all(
    'SELECT a.id, a.actor_type, a.actor_id, a.account_id, a.action, a.reason, a.`at`, acc.shop_name FROM audit a LEFT JOIN accounts acc ON acc.id = a.account_id ORDER BY a.id DESC LIMIT ?',
    [Number(limit)]
  );
}

module.exports = { record, log, forAccount, recent };
