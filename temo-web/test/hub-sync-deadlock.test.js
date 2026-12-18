'use strict';
/* Regression: concurrent FIRST sync pushes/acks deadlocked with
 * ER_LOCK_DEADLOCK at the hub_sync_branch_state upsert (release
 * certification load, worker B: 97 deadlocks, 0.1-2.1% of pushes in a
 * fleet onboarding/reconnect wave). Root cause was SELECT ... FOR UPDATE
 * on a not-yet-existing state row taking a gap lock, then the INSERT
 * colliding with a concurrent transaction's gap lock. Different accounts
 * are used here on purpose: same-account traffic is serialised by the
 * account row lock and never reproduced it. The fix INSERT IGNOREs the
 * state row before the FOR UPDATE select and bounds-retries the whole
 * idempotent operation on ER_LOCK_DEADLOCK / ER_LOCK_WAIT_TIMEOUT. */
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'temo-hub-deadlock-'));
process.env.HUB_DATA_DIR = path.join(tmpDir, 'hub');
process.env.DB_POOL = '20'; // enough connections for real concurrency

const test = require('node:test');
const assert = require('node:assert/strict');
const H = require('./helpers');
const { db } = H;
const hub = require('../src/hub');

test.before(async () => { await H.freshDb(); });
test.after(async () => {
  await H.close();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

const IV = crypto.randomBytes(12).toString('base64');
const TAG = crypto.randomBytes(16).toString('base64');

function envelopeInput(seq, text) {
  const ciphertext = Buffer.from(text, 'utf8');
  return {
    seq,
    idempotency_key: 'idem-deadlock-' + seq + '-' + crypto.randomUUID(),
    enc: 'aes-256-gcm', iv: IV, tag: TAG,
    sha256: hub.sha256Hex(ciphertext),
    ciphertext_base64: ciphertext.toString('base64'),
  };
}

async function authsOf(accountId) {
  const lics = await db.all(
    `SELECT l.* FROM licences l JOIN branches b ON b.id = l.branch_id
      WHERE b.account_id = ? ORDER BY b.id ASC`,
    [accountId]
  );
  return lics.map((lic) => ({
    accountId,
    branchId: lic.branch_id,
    licenceId: lic.id,
    plan: 'annual',
    isTrial: false,
    quotaBytes: hub.quotaForPlan('annual'),
    fingerprint: 'fp-deadlock-' + lic.branch_id,
    licence: { store_id: null },
  }));
}

async function seedAccounts(n) {
  const out = [];
  for (let i = 0; i < n; i++) {
    const acc = await H.seedAccount({});
    out.push((await authsOf(acc))[0]);
  }
  return out;
}

function deadlockError() {
  const err = new Error('Deadlock found when trying to get lock; try restarting transaction');
  err.code = 'ER_LOCK_DEADLOCK';
  err.errno = 1213;
  return err;
}

// --- pure retry policy -------------------------------------------------------

test('deadlock retry: simulated ER_LOCK_DEADLOCK is retried, bounded, others are not', async () => {
  let calls = 0;
  const ok = await hub.withDeadlockRetry(async () => {
    calls += 1;
    if (calls < 3) throw deadlockError();
    return 'landed';
  }, { baseDelayMs: 1 });
  assert.equal(ok, 'landed');
  assert.equal(calls, 3);

  // Lock-wait timeout is the other transient lock error.
  calls = 0;
  const ok2 = await hub.withDeadlockRetry(async () => {
    calls += 1;
    if (calls < 2) {
      const err = new Error('Lock wait timeout exceeded');
      err.code = 'ER_LOCK_WAIT_TIMEOUT';
      err.errno = 1205;
      throw err;
    }
    return 'landed-2';
  }, { baseDelayMs: 1 });
  assert.equal(ok2, 'landed-2');
  assert.equal(calls, 2);

  // Bounded: persistent deadlock surfaces after exactly `attempts` tries.
  calls = 0;
  await assert.rejects(
    hub.withDeadlockRetry(async () => { calls += 1; throw deadlockError(); }, { baseDelayMs: 1 }),
    (err) => err.code === 'ER_LOCK_DEADLOCK'
  );
  assert.equal(calls, 3);

  // Non-lock errors (conflict/quota/validation) are never retried.
  calls = 0;
  await assert.rejects(
    hub.withDeadlockRetry(async () => {
      calls += 1;
      const err = new Error('conflict');
      err.code = 'SYNC_SEQ_CONFLICT';
      throw err;
    }, { baseDelayMs: 1 }),
    (err) => err.code === 'SYNC_SEQ_CONFLICT'
  );
  assert.equal(calls, 1);
  assert.equal(hub.isDeadlockError(deadlockError()), true);
  assert.equal(hub.isDeadlockError(new Error('x')), false);
  assert.equal(hub.isDeadlockError(null), false);
});

// --- concurrent first pushes, different accounts (the load pattern) ---------

test('deadlock regression: 48 concurrent first pushes from different accounts, no 500s', async () => {
  for (let round = 0; round < 3; round++) {
    const auths = await seedAccounts(48);
    // No hub_sync_branch_state rows exist yet for any of these branches:
    // this is exactly the first-push gap-lock pattern from the load run.
    const results = await Promise.all(
      auths.map((auth) => hub.pushEnvelopes(auth, [envelopeInput(1, 'first-' + round)], '127.0.0.1'))
    );
    for (const res of results) {
      assert.equal(res.accepted.length, 1);
      assert.equal(res.accepted[0].duplicate, false);
      assert.equal(res.serverMaxSeq, 1);
    }
    const states = await db.all(
      `SELECT branch_id, pushed_max_seq FROM hub_sync_branch_state
        WHERE branch_id IN (${auths.map(() => '?').join(',')})`,
      auths.map((a) => a.branchId)
    );
    assert.equal(states.length, 48);
    assert.ok(states.every((s) => Number(s.pushed_max_seq) === 1));

    // Second wave on now-existing rows, still fully concurrent.
    const second = await Promise.all(
      auths.map((auth) => hub.pushEnvelopes(auth, [envelopeInput(2, 'second-' + round)], '127.0.0.1'))
    );
    assert.ok(second.every((r) => r.accepted[0].duplicate === false && r.serverMaxSeq === 2));
  }
});

test('deadlock regression: concurrent first acks from different accounts', async () => {
  const auths = await seedAccounts(32);
  await Promise.all(
    auths.map((auth) => hub.pushEnvelopes(auth, [envelopeInput(1, 'ack-me')], '127.0.0.1'))
  );
  // Wipe state rows so the ack is again a first-write upsert per branch.
  await db.q(
    `DELETE FROM hub_sync_branch_state WHERE branch_id IN (${auths.map(() => '?').join(',')})`,
    auths.map((a) => a.branchId)
  );
  const maxRow = await db.one('SELECT COALESCE(MAX(id),0) AS m FROM hub_sync_envelopes');
  const acks = await Promise.all(
    auths.map((auth) => hub.ackEnvelopes(auth, { cursor: Number(maxRow.m) }, '127.0.0.1'))
  );
  assert.ok(acks.every((a) => a.acked_cursor > 0));
});

test('deadlock regression: concurrent first pushes from branches of one account', async () => {
  const acc = await H.seedAccount({
    branches: Array.from({ length: 8 }, (_, i) => ({
      name: 'فرع ' + (i + 1), plan: 'annual', expiresInDays: 200,
    })),
  });
  const auths = await authsOf(acc);
  const results = await Promise.all(
    auths.map((auth) => hub.pushEnvelopes(auth, [envelopeInput(1, 'same-account')], '127.0.0.1'))
  );
  assert.ok(results.every((r) => r.accepted[0].duplicate === false));
  const pulled = await hub.pullEnvelopes(auths[0], { since: 0, limit: 100 }, '127.0.0.1');
  assert.equal(pulled.envelopes.length, 7); // the other branches', own filtered
});
