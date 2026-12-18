'use strict';
/* Sync envelope lifecycle against MariaDB/MySQL (helpers harness):
 * ack -> consumed -> cleanup. Pins the safety rule (never delete an
 * envelope a required branch has not acked), ack clamp/monotonicity,
 * post-cleanup duplicate/tombstone + seq high-water, quota relief with
 * named blockers, history-gap signalling, cross-account isolation, and
 * a thousands-of-envelopes accumulation drain. Retention grace is set to
 * 0 here (env, before config loads) and envelopes are backdated, so
 * "aged past grace" is simulated without waiting; the grace itself is
 * pinned by the pure envelopeConsumed tests. */
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'temo-hub-cleanup-'));
process.env.HUB_DATA_DIR = path.join(tmpDir, 'hub');
process.env.HUB_SYNC_RETENTION_DAYS = '0';
process.env.HUB_TRIAL_QUOTA_BYTES = String(1024 * 1024); // 1 MiB, the config floor

const test = require('node:test');
const assert = require('node:assert/strict');
const H = require('./helpers');
const { db } = H;
const hub = require('../src/hub');
const config = require('../src/config');

test.before(async () => { await H.freshDb(); });
test.after(async () => {
  await H.close();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

const IV = crypto.randomBytes(12).toString('base64');
const TAG = crypto.randomBytes(16).toString('base64');

function envelopeInput(seq, text, key) {
  const ciphertext = Buffer.isBuffer(text) ? text : Buffer.from(text, 'utf8');
  return {
    seq,
    idempotency_key: key || 'idem-key-' + seq + '-' + crypto.randomUUID(),
    enc: 'aes-256-gcm', iv: IV, tag: TAG,
    sha256: hub.sha256Hex(ciphertext),
    ciphertext_base64: ciphertext.toString('base64'),
  };
}

async function licencesOf(accountId) {
  return db.all(
    `SELECT l.*, b.is_hq FROM licences l JOIN branches b ON b.id = l.branch_id
      WHERE b.account_id = ? ORDER BY b.id ASC`,
    [accountId]
  );
}

function authFor(accountId, lic, plan = 'annual') {
  return {
    accountId,
    branchId: lic.branch_id,
    licenceId: lic.id,
    plan,
    isTrial: plan === 'trial',
    quotaBytes: hub.quotaForPlan(plan),
    fingerprint: 'fp-cleanup-' + lic.branch_id,
    licence: { store_id: null },
  };
}

async function seedBranches(n, plan = 'annual') {
  const acc = await H.seedAccount({
    branches: Array.from({ length: n }, (_, i) => ({
      name: 'فرع ' + (i + 1), plan, expiresInDays: plan === 'trial' ? 14 : 200,
    })),
  });
  const lics = await licencesOf(acc);
  return { acc, auths: lics.map((lic) => authFor(acc, lic, plan)), lics };
}

async function backdate(accountId, days = 30) {
  await db.q(
    'UPDATE hub_sync_envelopes SET created_at = UTC_TIMESTAMP() - INTERVAL ? DAY WHERE account_id = ?',
    [days, accountId]
  );
}

async function envelopeCount(accountId) {
  const row = await db.one(
    'SELECT COUNT(*) AS n FROM hub_sync_envelopes WHERE account_id = ?', [accountId]
  );
  return Number(row.n);
}

// --- pure decisions ----------------------------------------------------------

test('sync lifecycle pure: ack is monotonic and clamped to existing envelopes', () => {
  assert.deepEqual(
    hub.ackDecision({ existingAcked: 10, requestedCursor: 999999, accountMaxEnvelopeId: 42 }),
    { ackedCursor: 42, advanced: true, clamped: true }
  );
  // Replay / stale ack never moves backwards.
  assert.deepEqual(
    hub.ackDecision({ existingAcked: 42, requestedCursor: 7, accountMaxEnvelopeId: 100 }),
    { ackedCursor: 42, advanced: false, clamped: false }
  );
  assert.equal(hub.validateAckInput({ cursor: '12' }).cursor, 12);
  assert.equal(hub.validateAckInput({ cursor: 0 }).cursor, 0);
  assert.throws(() => hub.validateAckInput({ cursor: -1 }), /INVALID_CURSOR|مؤشر/);
  assert.throws(() => hub.validateAckInput({}), (e) => e.code === 'INVALID_CURSOR');
});

test('sync lifecycle pure: consumed only when every other branch acked AND grace passed', () => {
  const now = new Date('2026-12-18T00:00:00Z');
  const old = new Date('2026-12-01T00:00:00Z');
  const fresh = new Date('2026-12-17T12:00:00Z');
  // One required branch behind: never consumed, however old.
  assert.equal(hub.envelopeConsumed({
    envelopeId: 5, createdAt: old, otherBranchAcks: [9, 4], now, retentionDays: 7,
  }), false);
  // All acked but inside the grace window: kept for join/reconnect replay.
  assert.equal(hub.envelopeConsumed({
    envelopeId: 5, createdAt: fresh, otherBranchAcks: [9, 5], now, retentionDays: 7,
  }), false);
  // All acked and aged: consumed.
  assert.equal(hub.envelopeConsumed({
    envelopeId: 5, createdAt: old, otherBranchAcks: [9, 5], now, retentionDays: 7,
  }), true);
  // Single-branch account: no required consumers, grace still applies.
  assert.equal(hub.envelopeConsumed({
    envelopeId: 5, createdAt: old, otherBranchAcks: [], now, retentionDays: 7,
  }), true);
  assert.equal(hub.envelopeConsumed({
    envelopeId: 5, createdAt: fresh, otherBranchAcks: [], now, retentionDays: 7,
  }), false);
  assert.deepEqual(
    hub.syncBlockers({
      branches: [{ branch_id: 2, acked_cursor: 3 }, { branch_id: 3, acked_cursor: 10 }],
      accountMaxEnvelopeId: 10,
    }),
    [{ branch_id: 2, acked_cursor: 3, lag_envelopes: 7 }]
  );
});

// --- ack / cleanup against the DB -------------------------------------------

test('sync cleanup: undelivered branch blocks deletion; all-acked deletes + floor + tombstones', async () => {
  await H.freshDb();
  const { acc, auths: [a, b, c] } = await seedBranches(3);
  const pushed = await hub.pushEnvelopes(a, [
    envelopeInput(1, 'change-1'), envelopeInput(2, 'change-2'), envelopeInput(3, 'change-3'),
  ]);
  const maxId = Math.max(...pushed.accepted.map((x) => x.id));
  await backdate(acc);

  // B consumes everything; C (offline) has acked nothing.
  const ackB = await hub.ackEnvelopes(b, { cursor: maxId });
  assert.equal(ackB.acked_cursor, maxId);
  assert.equal(ackB.cleanup.deleted, 0, 'C still owed the envelopes: nothing deleted');
  assert.equal(await envelopeCount(acc), 3);
  assert.deepEqual(ackB.blocking_branches.map((x) => x.branch_id), [a.branchId, c.branchId]);

  // Explicit prune also refuses while C is behind.
  const blocked = await hub.pruneConsumedEnvelopes({ accountId: acc });
  assert.equal(blocked.deleted, 0);
  assert.equal(await envelopeCount(acc), 3);

  // C reconnects, pulls (redelivery before ack is at-least-once), acks.
  const pull1 = await hub.pullEnvelopes(c, { since: 0, limit: 100 });
  assert.equal(pull1.envelopes.length, 3);
  assert.equal(pull1.historyGap, false);
  const pullAgain = await hub.pullEnvelopes(c, { since: 0, limit: 100 });
  assert.equal(pullAgain.envelopes.length, 3, 'unacked page redelivers, not lost');
  const ackC = await hub.ackEnvelopes(c, { cursor: pull1.nextCursor });
  assert.equal(ackC.cleanup.deleted, 3, 'every required branch acked: cleanup runs on ack');
  assert.equal(ackC.compacted_through, maxId);
  assert.equal(await envelopeCount(acc), 0);

  const usage = await hub.accountUsage(acc);
  assert.equal(usage.syncBytes, 0, 'quota freed by cleanup');
  assert.equal(usage.syncCount, 0);
  const tombs = await db.one(
    'SELECT COUNT(*) AS n FROM hub_sync_tombstones WHERE account_id = ?', [acc]
  );
  assert.equal(Number(tombs.n), 3);
  // Ciphertext files are gone, not just rows.
  const syncDir = path.join(config.hub.dataDir, String(acc), String(a.branchId), 'sync');
  assert.deepEqual(fs.existsSync(syncDir) ? fs.readdirSync(syncDir) : [], []);

  // A branch behind the floor gets an explicit gap, never silent loss.
  const gapPull = await hub.pullEnvelopes(c, { since: 0, limit: 100 });
  assert.equal(gapPull.historyGap, true);
  assert.equal(gapPull.compactedThrough, maxId);
  const caughtUp = await hub.pullEnvelopes(c, { since: maxId, limit: 100 });
  assert.equal(caughtUp.historyGap, false);
  assert.equal(caughtUp.envelopes.length, 0);
});

test('sync ack: clamped to account max, replay is a no-op, other account cannot ack for you', async () => {
  await H.freshDb();
  const one = await seedBranches(2);
  const two = await seedBranches(2);
  const [a, b] = one.auths;
  const pushed = await hub.pushEnvelopes(a, [envelopeInput(1, 'only-change')]);
  const maxId = pushed.accepted[0].id;
  await backdate(one.acc);

  // Acking a future/other-account id clamps to this account's max.
  const clamped = await hub.ackEnvelopes(b, { cursor: maxId + 100000 });
  assert.equal(clamped.acked_cursor, maxId);
  assert.equal(clamped.clamped, true);
  assert.equal(clamped.cleanup.deleted, 1);

  // Replay with a lower cursor: monotonic, no regression, no error.
  const replay = await hub.ackEnvelopes(b, { cursor: 0 });
  assert.equal(replay.acked_cursor, maxId);
  assert.equal(replay.advanced, false);

  // Account two's ack does not consume account one's envelopes, and its
  // pull never sees them (branch/customer isolation).
  const pushed2 = await hub.pushEnvelopes(a, [envelopeInput(2, 'second-change')]);
  await backdate(one.acc);
  await hub.ackEnvelopes(two.auths[1], { cursor: pushed2.accepted[0].id + 1000 });
  const prune = await hub.pruneConsumedEnvelopes({ accountId: one.acc });
  assert.equal(prune.deleted, 0, 'B of account one has not acked seq 2 yet');
  const crossPull = await hub.pullEnvelopes(two.auths[1], { since: 0, limit: 100 });
  assert.equal(crossPull.envelopes.length, 0);
});

test('sync cleanup: single branch, exact retry after cleanup is duplicate, seq reuse refused', async () => {
  await H.freshDb();
  const { acc, auths: [a] } = await seedBranches(1);
  const input = envelopeInput(1, 'solo-change', 'idem-solo-0001');
  const pushed = await hub.pushEnvelopes(a, [input]);
  // Exact retry before cleanup: duplicate, still one row.
  const retry = await hub.pushEnvelopes(a, [input]);
  assert.equal(retry.accepted[0].duplicate, true);
  assert.equal(await envelopeCount(acc), 1);

  await backdate(acc);
  const pruned = await hub.pruneConsumedEnvelopes({ accountId: acc });
  assert.equal(pruned.deleted, 1, 'no other branch is owed it and grace passed');
  assert.equal(await envelopeCount(acc), 0);

  // Exact retry AFTER cleanup (response was lost): tombstone proves it.
  const retryAfter = await hub.pushEnvelopes(a, [input]);
  assert.equal(retryAfter.accepted[0].duplicate, true);
  assert.equal(retryAfter.accepted[0].consumed, true);
  assert.equal(retryAfter.accepted[0].id, pushed.accepted[0].id);
  assert.equal(await envelopeCount(acc), 0, 'no resurrection row');

  // Same seq, different bytes: refused (high-water + tombstone hash).
  await assert.rejects(
    () => hub.pushEnvelopes(a, [envelopeInput(1, 'different-bytes', 'idem-solo-0002')]),
    (e) => e.code === 'SYNC_SEQ_CONFLICT'
  );
  // Tombstone expired: still refused, now as seq-already-consumed so the
  // desktop can drop exactly that queued envelope instead of jamming.
  await db.q(
    'UPDATE hub_sync_tombstones SET consumed_at = UTC_TIMESTAMP() - INTERVAL 200 DAY WHERE account_id = ?',
    [acc]
  );
  const tombPrune = await hub.pruneConsumedEnvelopes({ accountId: acc });
  assert.equal(tombPrune.tombstones_pruned, 1);
  await assert.rejects(
    () => hub.pushEnvelopes(a, [input]),
    (e) => e.code === 'SYNC_SEQ_CONFLICT' && e.extra.reason === 'seq-already-consumed'
      && e.extra.server_max_seq === 1
  );
  // The branch itself is not poisoned: next seq pushes fine.
  const next = await hub.pushEnvelopes(a, [envelopeInput(2, 'next-change')]);
  assert.equal(next.accepted[0].duplicate, false);
  assert.equal(next.serverMaxSeq, 2);
});

test('sync quota: consumed cleanup relieves quota; unacked branch named as blocker', async () => {
  await H.freshDb();
  const { acc, auths: [a, b] } = await seedBranches(2, 'trial');
  assert.equal(a.quotaBytes, 1024 * 1024);
  const big = Buffer.alloc(600 * 1024, 7);
  const first = await hub.pushEnvelopes(a, [envelopeInput(1, big)]);
  // Second 600KiB crosses the 1MiB trial quota while B has not acked:
  // refuse (never delete undelivered), naming B.
  await assert.rejects(
    () => hub.pushEnvelopes(a, [envelopeInput(2, big)]),
    (e) => e.code === 'QUOTA_EXCEEDED'
      && e.extra.blocking_branches.some((x) => x.branch_id === b.branchId)
  );
  assert.equal(await envelopeCount(acc), 1, 'refused push stored nothing');
  // B consumes + acks; envelope ages past grace. The retry push now
  // triggers opportunistic cleanup and fits.
  await hub.ackEnvelopes(b, { cursor: first.accepted[0].id });
  await backdate(acc);
  const second = await hub.pushEnvelopes(a, [envelopeInput(2, big)]);
  assert.equal(second.accepted[0].duplicate, false);
  const rows = await db.all(
    'SELECT seq FROM hub_sync_envelopes WHERE account_id = ? ORDER BY seq', [acc]
  );
  assert.deepEqual(rows.map((r) => Number(r.seq)), [2], 'consumed seq 1 compacted, seq 2 stored');
});

test('sync accumulation: 3000 envelopes push/pull/ack/drain in bounded batches', async () => {
  await H.freshDb();
  const { acc, auths: [a, b] } = await seedBranches(2);
  const TOTAL = 3000;
  const t0 = Date.now();
  for (let start = 1; start <= TOTAL; start += 100) {
    const batch = [];
    for (let seq = start; seq < Math.min(start + 100, TOTAL + 1); seq += 1) {
      batch.push(envelopeInput(seq, 'change-' + seq));
    }
    const res = await hub.pushEnvelopes(a, batch);
    assert.equal(res.accepted.length, batch.length);
  }
  assert.equal(await envelopeCount(acc), TOTAL);
  const usageBefore = await hub.accountUsage(acc);
  assert.ok(usageBefore.syncBytes > 0);

  // B drains by cursor pages, applying idempotently (dedupe by id).
  const applied = new Set();
  let cursor = 0;
  let pages = 0;
  for (;;) {
    const page = await hub.pullEnvelopes(b, { since: cursor, limit: 500 });
    pages += 1;
    for (const env of page.envelopes) applied.add(env.id);
    cursor = page.nextCursor;
    if (!page.hasMore) break;
    assert.ok(pages < 20, 'pull pagination terminates');
  }
  assert.equal(applied.size, TOTAL, 'every envelope delivered exactly once by cursor');

  const ackRes = await hub.ackEnvelopes(b, { cursor });
  await backdate(acc);
  // Ack already ran one bounded cleanup pass (retention grace is 0 here).
  let deleted = ackRes.cleanup ? ackRes.cleanup.deleted : 0;
  let passes = 0;
  for (;;) {
    const res = await hub.pruneConsumedEnvelopes({ accountId: acc, limit: 500 });
    deleted += res.deleted;
    passes += 1;
    if (res.deleted === 0) break;
    assert.ok(passes <= 10, 'cleanup drains in bounded passes');
  }
  const elapsedMs = Date.now() - t0;
  assert.equal(deleted, TOTAL);
  assert.equal(await envelopeCount(acc), 0);
  const usageAfter = await hub.accountUsage(acc);
  assert.equal(usageAfter.syncBytes, 0);
  assert.equal(usageAfter.syncCount, 0);
  const lag = await hub.syncLag(acc);
  assert.equal(lag.compacted_through, cursor);
  console.log(`# accumulation: ${TOTAL} envelopes push+pull+ack+cleanup in ${elapsedMs}ms, ${passes} cleanup passes`);
});

test('sync snapshot: backup carries sync_cursor for the restore fallback', async () => {
  await H.freshDb();
  const { acc, auths: [a] } = await seedBranches(1);
  const ciphertext = Buffer.from('snapshot-ciphertext');
  const up = await hub.uploadBackup(a, {
    ciphertext, enc: 'aes-256-gcm', iv: IV, tag: TAG,
    sha256: hub.sha256Hex(ciphertext), syncCursor: 1234,
  });
  assert.equal(up.backup.sync_cursor, 1234);
  const listed = await hub.listBackups(acc);
  assert.equal(listed[0].sync_cursor, 1234);
  await assert.rejects(
    () => hub.uploadBackup(a, {
      ciphertext, enc: 'aes-256-gcm', iv: IV, tag: TAG,
      sha256: hub.sha256Hex(ciphertext), syncCursor: 'not-a-cursor',
    }),
    (e) => e.code === 'INVALID_CURSOR'
  );
});

// --- HTTP contract ------------------------------------------------------------

async function json(base, p, body, headers = {}) {
  const r = await fetch(base + p, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const t = await r.text();
  let j = null;
  try { j = JSON.parse(t); } catch { /* html */ }
  return { status: r.status, j, t };
}

test('sync http: push/pull/ack routes, gap fields, invalid ack and branch mismatch refused', async () => {
  await H.freshDb();
  const acc = await H.seedAccount({
    branches: [
      { name: 'الرئيسي', plan: 'annual', expiresInDays: 200 },
      { name: 'فرع تاني', plan: 'annual', expiresInDays: 200 },
    ],
  });
  const [licA, licB] = await licencesOf(acc);
  await H.withServer(async (base) => {
    await json(base, '/api/licence/activate', {
      key: licA.licence_key, device_fingerprint: 'fp-http-a-0001', install_id: 'a1', hardware: [],
    });
    await json(base, '/api/licence/activate', {
      key: licB.licence_key, device_fingerprint: 'fp-http-b-0001', install_id: 'b1', hardware: [],
    });
    const authA = { key: licA.licence_key, device_fingerprint: 'fp-http-a-0001' };
    const authB = { key: licB.licence_key, device_fingerprint: 'fp-http-b-0001' };

    const push = await json(base, '/api/hub/sync/push', {
      ...authA, envelopes: [envelopeInput(1, 'http-change')],
    });
    assert.equal(push.status, 200, push.t);
    assert.equal(push.j.accepted_count, 1);

    const pull = await json(
      base, '/api/hub/sync/pull?since=0&limit=100', undefined,
      { 'x-licence-key': licB.licence_key, 'x-device-fingerprint': 'fp-http-b-0001' }
    );
    assert.equal(pull.status, 200, pull.t);
    assert.equal(pull.j.envelopes.length, 1);
    assert.equal(pull.j.history_gap, false);
    assert.equal(pull.j.compacted_through, 0);

    const ack = await json(base, '/api/hub/sync/ack', { ...authB, cursor: pull.j.next_cursor });
    assert.equal(ack.status, 200, ack.t);
    assert.equal(ack.j.kind, 'hub.sync.ack');
    assert.equal(ack.j.acked_cursor, pull.j.next_cursor);

    const badAck = await json(base, '/api/hub/sync/ack', { ...authB, cursor: -5 });
    assert.equal(badAck.status, 400);
    assert.equal(badAck.j.code, 'INVALID_CURSOR');

    const mismatch = await json(base, '/api/hub/sync/ack', {
      ...authB, cursor: 1, branch_id: licA.branch_id,
    });
    assert.equal(mismatch.status, 400);
    assert.equal(mismatch.j.code, 'BRANCH_MISMATCH');

    const unauth = await json(base, '/api/hub/sync/ack', { cursor: 1 });
    assert.ok([400, 404, 409].includes(unauth.status), unauth.t);
  });
});
