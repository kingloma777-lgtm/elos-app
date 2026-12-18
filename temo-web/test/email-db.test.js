'use strict';
/* Owner-email / password-reset against the real MariaDB/MySQL (helpers
 * harness). The fake-DB suites (email-readiness, password-reset) prove the
 * logic anywhere; this file pins what only a real engine can prove: the
 * live-row UNIQUE constraints, the cross-account pending race, concurrent
 * first reset requests under real row locks, cron retry of fresh pending
 * rows, and migrate idempotence. Mail is the in-process sink
 * (NODE_ENV=test) — nothing leaves the machine. */
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const keyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'temo-email-db-'));
const { privateKey } = crypto.generateKeyPairSync('ed25519');
fs.writeFileSync(
  path.join(keyDir, 'k.pem'),
  privateKey.export({ type: 'pkcs8', format: 'pem' })
);
process.env.LICENCE_PRIVATE_KEY_PATH = path.join(keyDir, 'k.pem');
delete process.env.MAIL_MODE;
delete process.env.SMTP_HOST;

const test = require('node:test');
const assert = require('node:assert/strict');
const H = require('./helpers');
const { db } = H;
const config = require('../src/config');
const mailer = require('../src/mailer');
const migrate = require('../src/migrate');
const ownerEmail = require('../src/owner-email');
const passwordReset = require('../src/password-reset');

function sinkMode() {
  Object.assign(config.smtp, {
    mode: 'sink', production: false, environment: 'test', host: '', port: 587,
    user: '', pass: '', from: 'no-reply@temo.example', fromName: 'Temo',
    replyTo: '', secure: false, allowInsecure: false, tlsServername: '',
    recipientAllowlist: [], timeoutMs: 5000,
  });
  mailer.clearSink();
}

async function verifiedAccount(email) {
  const id = await H.seedAccount({});
  await db.q(
    'UPDATE accounts SET owner_email = ?, owner_email_verified_at = UTC_TIMESTAMP() WHERE id = ?',
    [email, id]
  );
  return id;
}

test.before(async () => { await H.freshDb(); });
test.after(async () => {
  await H.close();
  fs.rmSync(keyDir, { recursive: true, force: true });
});

test('email db: migrate is idempotent and live-row unique indexes exist', async () => {
  await migrate.migrate({ quiet: true });
  await migrate.migrate({ quiet: true });
  const rows = await db.all(
    `SELECT INDEX_NAME, NON_UNIQUE FROM information_schema.STATISTICS
      WHERE TABLE_SCHEMA = DATABASE()
        AND INDEX_NAME IN ('uq_pwreset_live_account', 'uq_owner_email_live_pending')`
  );
  assert.equal(rows.length, 2);
  assert.ok(rows.every((r) => Number(r.NON_UNIQUE) === 0));
  // Regression (MySQL 8.4, ERROR 1215): live_account_id is a generated
  // column based on the FK column account_id (ON DELETE CASCADE), so it
  // must be VIRTUAL on a fresh MySQL database — STORED made the whole
  // migration fail there while MariaDB accepted it. Either flavour is
  // fine where it already exists (live MariaDB keeps STORED); what this
  // pins is that migrate from empty succeeds and the column is generated.
  const cols = await db.all(
    `SELECT TABLE_NAME, COLUMN_NAME, EXTRA FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = DATABASE()
        AND ((TABLE_NAME = 'password_reset_requests' AND COLUMN_NAME = 'live_account_id')
          OR (TABLE_NAME = 'owner_email_verifications' AND COLUMN_NAME = 'live_pending_email'))`
  );
  assert.equal(cols.length, 2);
  assert.ok(cols.every((c) => /GENERATED/i.test(String(c.EXTRA))));
});

test('email db: database enforces one live pending per address and per account', async () => {
  await H.freshDb();
  sinkMode();
  const a = await verifiedAccount('a-owner@example.com');
  const b = await verifiedAccount('b-owner@example.com');

  await db.q(
    `INSERT INTO owner_email_verifications
       (account_id, pending_email, status, attempts, created_at)
     VALUES (?, 'shared@example.com', 'pending', 0, UTC_TIMESTAMP())`,
    [a]
  );
  await assert.rejects(
    () => db.q(
      `INSERT INTO owner_email_verifications
         (account_id, pending_email, status, attempts, created_at)
       VALUES (?, 'SHARED@example.com', 'sent', 0, UTC_TIMESTAMP())`,
      [b]
    ),
    (err) => err.code === 'ER_DUP_ENTRY',
    'second live pending for the same address (any case) is refused by the DB'
  );
  // A closed row for the same address is history, not a conflict.
  await db.q(
    `INSERT INTO owner_email_verifications
       (account_id, pending_email, status, attempts, created_at)
     VALUES (?, 'shared@example.com', 'superseded', 0, UTC_TIMESTAMP())`,
    [b]
  );

  await db.q(
    `INSERT INTO password_reset_requests
       (account_id, email, status, attempts, created_at)
     VALUES (?, 'a-owner@example.com', 'pending', 0, UTC_TIMESTAMP())`,
    [a]
  );
  await assert.rejects(
    () => db.q(
      `INSERT INTO password_reset_requests
         (account_id, email, status, attempts, created_at)
       VALUES (?, 'a-owner@example.com', 'sent', 0, UTC_TIMESTAMP())`,
      [a]
    ),
    (err) => err.code === 'ER_DUP_ENTRY',
    'second live reset request for the same account is refused by the DB'
  );
});

test('email db: concurrent same-address initiation for two accounts mails once', async () => {
  await H.freshDb();
  sinkMode();
  const a = await verifiedAccount('a-owner@example.com');
  const b = await verifiedAccount('b-owner@example.com');
  const results = await Promise.all([
    ownerEmail.requestVerification({ accountId: a, email: 'shared@example.com', operatorId: 9 }),
    ownerEmail.requestVerification({ accountId: b, email: 'shared@example.com', operatorId: 9 }),
  ]);
  assert.deepEqual(results.map((r) => r.outcome).sort(), ['email_taken', 'sent']);
  assert.equal(mailer.sinkMessages().length, 1, 'exactly one code mailed');
  const live = await db.all(
    `SELECT account_id FROM owner_email_verifications
      WHERE pending_email = 'shared@example.com'
        AND status IN ('pending','sending','sent','send_failed')`
  );
  assert.equal(live.length, 1, 'exactly one live pending row');
});

test('email db: concurrent first reset requests mail once; code verifies once', async () => {
  await H.freshDb();
  sinkMode();
  await verifiedAccount('owner@example.com');
  const results = await Promise.all([
    passwordReset.requestReset({ email: 'owner@example.com' }),
    passwordReset.requestReset({ email: 'owner@example.com' }),
    passwordReset.requestReset({ email: 'owner@example.com' }),
  ]);
  assert.equal(mailer.sinkMessages().length, 1, 'one mail for concurrent requests');
  assert.ok(results.some((r) => r.outcome === 'sent'));
  const code = /\b(\d{6})\b/.exec(mailer.sinkMessages()[0].text)[1];
  assert.equal(
    (await passwordReset.verifyReset({ email: 'owner@example.com', code })).outcome,
    'verified'
  );
  assert.equal(
    (await passwordReset.verifyReset({ email: 'owner@example.com', code })).outcome,
    'invalid',
    'code is one-time'
  );
});

test('email db: cron retry sends fresh pending rows only, once', async () => {
  await H.freshDb();
  sinkMode();
  const fresh = await verifiedAccount('fresh@example.com');
  const stale = await verifiedAccount('stale@example.com');
  // Fresh pending: deferred send crashed before claiming.
  await db.q(
    `INSERT INTO password_reset_requests
       (account_id, email, status, attempts, created_at)
     VALUES (?, 'fresh@example.com', 'pending', 0, UTC_TIMESTAMP())`,
    [fresh]
  );
  // Stale pending: an hour old — operator's deliberate resend, no surprise.
  await db.q(
    `INSERT INTO password_reset_requests
       (account_id, email, status, attempts, created_at)
     VALUES (?, 'stale@example.com', 'pending', 0, UTC_TIMESTAMP() - INTERVAL 1 HOUR)`,
    [stale]
  );
  assert.equal(await passwordReset.retryPending(), 1);
  assert.equal(mailer.sinkMessages().length, 1);
  assert.equal(mailer.sinkMessages()[0].to, 'fresh@example.com');
  const rows = await db.all(
    'SELECT account_id, status FROM password_reset_requests ORDER BY account_id ASC'
  );
  assert.equal(rows.find((r) => Number(r.account_id) === fresh).status, 'sent');
  assert.equal(rows.find((r) => Number(r.account_id) === stale).status, 'pending');
  // Second tick: nothing fresh pending left, no duplicate mail.
  assert.equal(await passwordReset.retryPending(), 0);
  assert.equal(mailer.sinkMessages().length, 1);
  // The retried code is a real, verifiable code.
  const code = /\b(\d{6})\b/.exec(mailer.sinkMessages()[0].text)[1];
  assert.equal(
    (await passwordReset.verifyReset({ email: 'fresh@example.com', code })).outcome,
    'verified'
  );

  // Owner-email pending retry, same discipline.
  const c = await verifiedAccount('c-owner@example.com');
  await db.q(
    `INSERT INTO owner_email_verifications
       (account_id, pending_email, status, attempts, created_at)
     VALUES (?, 'c-new@example.com', 'pending', 0, UTC_TIMESTAMP())`,
    [c]
  );
  assert.equal(await ownerEmail.retryPending(), 1);
  const verifyCode = /\b(\d{6})\b/.exec(mailer.sinkMessages().at(-1).text)[1];
  assert.equal(
    (await ownerEmail.verifyVerification({ email: 'c-new@example.com', code: verifyCode })).outcome,
    'verified'
  );
  const account = await db.one('SELECT owner_email FROM accounts WHERE id = ?', [c]);
  assert.equal(account.owner_email, 'c-new@example.com');
});
