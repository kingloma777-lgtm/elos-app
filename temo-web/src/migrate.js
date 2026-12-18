'use strict';
// Schema runner. `npm run migrate` is safe to run repeatedly: every statement
// is CREATE TABLE IF NOT EXISTS.
const fs = require('node:fs');
const path = require('node:path');
const db = require('./db');

const SCHEMA_PATH = path.join(__dirname, 'schema.sql');

// Columns added after their table first shipped.
//
// `CREATE TABLE IF NOT EXISTS` does nothing to a table that already exists, so
// a live database would never see a column appended to schema.sql. These are
// applied separately, and idempotently.
//
// MariaDB accepts `ALTER TABLE … ADD COLUMN IF NOT EXISTS` and MySQL 8.0 does
// not. Writing that form would make the migration MariaDB-only, which is the
// exact class of mistake this project keeps finding late. So the existence
// check is a query against information_schema — one statement shape, both
// engines, no dialect branch.
const COLUMNS = [
  ['licences', 'device_install_id', 'VARCHAR(64) NULL AFTER device_fingerprint'],
  ['licences', 'device_parts', 'VARCHAR(512) NULL AFTER device_install_id'],
  ['payments', 'plan', 'VARCHAR(32) NULL AFTER branch_id'],
  // Shop owner's email for the desktop password-reset code. Nullable: most
  // accounts have none until the operator records it.
  ['accounts', 'owner_email', 'VARCHAR(254) NULL AFTER whatsapp'],
  // Verified-only owner binding: legacy owner_email rows keep a NULL here
  // and stop being reset destinations until re-verified (owner-email.js).
  ['accounts', 'owner_email_verified_at', 'DATETIME NULL AFTER owner_email'],
  // Send claim/CAS for reset requests (see schema.sql).
  ['password_reset_requests', 'claim_token', 'CHAR(64) NULL AFTER status'],
  ['password_reset_requests', 'sending_started_at', 'DATETIME NULL AFTER claim_token'],
  // Live-row uniqueness (see schema.sql): generated columns that are the
  // account/address while the row is live and NULL once closed.
  // live_account_id must be VIRTUAL: MySQL 8.4 refuses (ERROR 1215) a
  // STORED generated column based on an FK column with a referential
  // action; MariaDB accepts either and existing MariaDB databases keep
  // STORED (this only adds the column when missing).
  ['password_reset_requests', 'live_account_id',
    "INT UNSIGNED GENERATED ALWAYS AS (CASE WHEN status IN ('pending','sending','sent','send_failed') THEN account_id ELSE NULL END) VIRTUAL"],
  ['owner_email_verifications', 'live_pending_email',
    "VARCHAR(254) GENERATED ALWAYS AS (CASE WHEN status IN ('pending','sending','sent','send_failed') THEN pending_email ELSE NULL END) STORED"],
  // Signed update manifest fields (updater): nullable — a release without
  // them is downloadable info only, never a signed manifest.
  ['releases', 'sha512', 'CHAR(128) NULL AFTER sha256'],
  ['releases', 'size', 'BIGINT NULL AFTER sha512'],
  ['releases', 'channel', "VARCHAR(32) NOT NULL DEFAULT 'stable' AFTER size"],
  ['releases', 'file_name', 'VARCHAR(120) NULL AFTER channel'],
  // Snapshot sync cursor (hub backup): pull cursor applied at backup time,
  // adopted by a restoring branch so compacted history is never replayed.
  ['hub_backups', 'sync_cursor', 'BIGINT UNSIGNED NULL AFTER client_created_at'],
];

// Indexes added after their table first shipped, same reasoning as COLUMNS:
// CREATE TABLE IF NOT EXISTS never adds an index to an existing table.
// [table, index name, definition]. The owner_email UNIQUE is what makes
// "the email registered to the account" unambiguous for password reset;
// both engines allow any number of NULLs under a UNIQUE key, so accounts
// without an email never collide.
const INDEXES = [
  ['accounts', 'uq_accounts_owner_email', 'UNIQUE KEY `uq_accounts_owner_email` (`owner_email`)'],
  ['password_reset_requests', 'uq_pwreset_live_account',
    'UNIQUE KEY `uq_pwreset_live_account` (`live_account_id`)'],
  ['owner_email_verifications', 'uq_owner_email_live_pending',
    'UNIQUE KEY `uq_owner_email_live_pending` (`live_pending_email`)'],
  // Covering index for hub accountUsage(): SUM(size_bytes) per account runs
  // on every push/backup/list; even with consumed-envelope pruning the
  // sum must not fetch every envelope row.
  ['hub_sync_envelopes', 'ix_hub_sync_account_size',
    'KEY `ix_hub_sync_account_size` (`account_id`, `size_bytes`)'],
];

// Tables in reverse dependency order, for test resets only. New tables
// (e.g. branch_join_codes) need no COLUMNS/INDEXES entry: schema.sql's
// CREATE TABLE IF NOT EXISTS creates them on live databases too.
const TABLES = [
  'owner_email_verifications',
  'branch_join_codes',
  'password_reset_requests',
  'hub_sync_compaction',
  'hub_sync_tombstones',
  'hub_sync_branch_state',
  'hub_branch_health',
  'hub_sync_envelopes',
  'hub_backups',
  'site_content_versions',
  'site_content',
  'trial_claims',
  'operator_recovery_codes',
  'operator_totp',
  'login_throttle',
  'rate_limits',
  'cron_runs',
  'login_codes',
  'merchant_credentials',
  'audit',
  'payments',
  'addons',
  'licences',
  'branches',
  'accounts',
  'releases',
  'leads',
  'sessions',
  'operators',
];

function statements() {
  const raw = fs.readFileSync(SCHEMA_PATH, 'utf8');
  return raw
    .split(/;\s*(?:\r?\n|$)/)
    .map((chunk) => chunk.trim())
    .filter((chunk) => {
      if (!chunk) return false;
      // Drop chunks that contain nothing but comment lines.
      const meaningful = chunk
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter((l) => l && !l.startsWith('--'));
      return meaningful.length > 0;
    });
}

async function ensureColumn(table, column, definition) {
  const rows = await db.q(
    `SELECT COLUMN_NAME FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?`,
    [table, column]
  );
  if (rows.length > 0) return false;
  await db.q(`ALTER TABLE \`${table}\` ADD COLUMN \`${column}\` ${definition}`);
  return true;
}

// sessions.token widened CHAR(43) -> CHAR(64) when token hashing landed.
// CREATE TABLE IF NOT EXISTS cannot widen an existing column, so check the
// live length and ALTER only when needed (idempotent, both engines).
async function ensureIndex(table, index, definition) {
  const rows = await db.q(
    `SELECT INDEX_NAME FROM information_schema.STATISTICS
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND INDEX_NAME = ?`,
    [table, index]
  );
  if (rows.length > 0) return false;
  await db.q(`ALTER TABLE \`${table}\` ADD ${definition}`);
  return true;
}

async function widenSessionToken() {
  const rows = await db.q(
    `SELECT CHARACTER_MAXIMUM_LENGTH AS len FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'sessions' AND COLUMN_NAME = 'token'`
  );
  if (rows.length && Number(rows[0].len) < 64) {
    await db.q('ALTER TABLE `sessions` MODIFY COLUMN `token` CHAR(64) NOT NULL');
    // Pre-hash rows are plaintext tokens: they can never match a hashed
    // lookup again, and keeping them keeps live credentials at rest.
    await db.q('DELETE FROM sessions');
    return true;
  }
  return false;
}

// password_reset_requests.status gained 'sending' (the send-claim state).
// CREATE TABLE IF NOT EXISTS cannot widen an existing ENUM, so check the
// live definition and ALTER only when the value is missing.
async function widenResetStatusEnum() {
  const rows = await db.q(
    `SELECT COLUMN_TYPE AS t FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'password_reset_requests'
        AND COLUMN_NAME = 'status'`
  );
  if (!rows.length || String(rows[0].t).includes("'sending'")) return false;
  await db.q(
    `ALTER TABLE \`password_reset_requests\` MODIFY COLUMN \`status\`
     ENUM('pending','sending','sent','send_failed','verified','exhausted','superseded','cancelled','handled')
     NOT NULL DEFAULT 'pending'`
  );
  return true;
}

// Before the live-row UNIQUE indexes can be added to a database that
// already holds duplicate live rows (the cross-account pending race the
// indexes now close), supersede every live row that has a newer live
// sibling for the same account/address. The newest code stays live; the
// older codes are burned, never silently kept. No-op once the indexes
// exist, because duplicates are then impossible.
async function dedupeLiveRows() {
  const rows = await db.q(
    `SELECT INDEX_NAME FROM information_schema.STATISTICS
      WHERE TABLE_SCHEMA = DATABASE()
        AND INDEX_NAME IN ('uq_pwreset_live_account', 'uq_owner_email_live_pending')`
  );
  if (rows.length >= 2) return 0;
  const live = "('pending','sending','sent','send_failed')";
  const a = await db.q(
    `UPDATE password_reset_requests r
       JOIN password_reset_requests newer
         ON newer.account_id = r.account_id AND newer.id > r.id
        AND newer.status IN ${live}
        SET r.status = 'superseded', r.code_hash = NULL, r.claim_token = NULL
      WHERE r.status IN ${live}`
  );
  const b = await db.q(
    `UPDATE owner_email_verifications r
       JOIN owner_email_verifications newer
         ON newer.pending_email = r.pending_email AND newer.id > r.id
        AND newer.status IN ${live}
        SET r.status = 'superseded', r.code_hash = NULL, r.claim_token = NULL
      WHERE r.status IN ${live}`
  );
  return Number(a.affectedRows || 0) + Number(b.affectedRows || 0);
}

async function migrate({ quiet = false } = {}) {
  const list = statements();
  for (const sql of list) {
    await db.q(sql);
  }

  await widenSessionToken();
  await widenResetStatusEnum();
  const added = [];
  for (const [table, column, definition] of COLUMNS) {
    if (await ensureColumn(table, column, definition)) added.push(`${table}.${column}`);
  }
  await dedupeLiveRows();
  for (const [table, index, definition] of INDEXES) {
    if (await ensureIndex(table, index, definition)) added.push(`${table}.${index}`);
  }

  if (!quiet) {
    console.log(`schema: ${list.length} statements applied to ${require('./config').db.database}`);
    if (added.length) console.log(`columns: ${added.length} added (${added.join(', ')})`);
    else console.log(`columns: ${COLUMNS.length} present`);
  }
  return list.length;
}

async function reset() {
  // Destructive: refuse unless this is unmistakably a test database.
  const cfg = require('./config');
  if (cfg.env !== 'test' || !/_test$/.test(cfg.db.database)) {
    throw new Error('reset() refused: requires NODE_ENV=test and a *_test database');
  }
  await db.q('SET FOREIGN_KEY_CHECKS = 0');
  for (const table of TABLES) {
    await db.q(`DROP TABLE IF EXISTS \`${table}\``);
  }
  await db.q('SET FOREIGN_KEY_CHECKS = 1');
  return migrate({ quiet: true });
}

if (require.main === module) {
  migrate()
    .then(() => db.pool.end())
    .then(() => process.exit(0))
    .catch((err) => {
      console.error('migrate failed:', err.message);
      process.exit(1);
    });
}

module.exports = { migrate, reset, statements, TABLES };
