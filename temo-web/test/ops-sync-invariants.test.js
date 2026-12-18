'use strict';
/* Operational invariants probe (final-blockers ops): disconnect/retry
 * duplicates, ack monotonicity, multi-branch prune/tombstone/history-gap,
 * concurrent upload/delete/prune deadlock hunt. Runs against whichever
 * isolated engine DB_PORT points at. */
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'temo-ops-inv-'));
process.env.HUB_DATA_DIR = path.join(tmpDir, 'hub');
process.env.DB_POOL = '20';

const test = require('node:test');
const assert = require('node:assert/strict');
const H = require('./helpers');
const { db } = H;
const hub = require('../src/hub');

test.before(async () => { await H.freshDb(); });
test.after(async () => { await H.close(); fs.rmSync(tmpDir, { recursive: true, force: true }); });

const IV = crypto.randomBytes(12).toString('base64');
const TAG = crypto.randomBytes(16).toString('base64');
let seqKey = 0;
function env(seq, text, key) {
  const ct = Buffer.from(text, 'utf8');
  return {
    seq, idempotency_key: key || ('idem-ops-' + (++seqKey) + '-' + crypto.randomUUID()),
    enc: 'aes-256-gcm', iv: IV, tag: TAG,
    sha256: hub.sha256Hex(ct), ciphertext_base64: ct.toString('base64'),
  };
}
async function authsOf(accountId) {
  const lics = await db.all(
    `SELECT l.* FROM licences l JOIN branches b ON b.id = l.branch_id
      WHERE b.account_id = ? ORDER BY b.id ASC`, [accountId]);
  return lics.map((lic) => ({
    accountId, branchId: lic.branch_id, licenceId: lic.id, plan: 'annual',
    isTrial: false, quotaBytes: hub.quotaForPlan('annual'),
    fingerprint: 'fp-ops-' + lic.branch_id, licence: { store_id: null },
  }));
}
const branchSpec = (n) => Array.from({ length: n }, (_, i) => ({
  name: 'فرع ' + (i + 1), plan: 'annual', expiresInDays: 200,
}));

test('ops: concurrent duplicate push (same key+seq x20) lands exactly once', async () => {
  const [auth] = await authsOf(await H.seedAccount({}));
  const e = env(1, 'dup-push');
  const rs = await Promise.all(Array.from({ length: 20 }, () =>
    hub.pushEnvelopes(auth, [e], '127.0.0.1')));
  const fresh = rs.filter((r) => r.accepted[0].duplicate === false);
  const dups = rs.filter((r) => r.accepted[0].duplicate === true);
  assert.equal(fresh.length, 1);
  assert.equal(dups.length, 19);
  assert.ok(rs.every((r) => r.accepted[0].id === fresh[0].accepted[0].id));
  const rows = await db.all('SELECT id FROM hub_sync_envelopes WHERE account_id = ?', [auth.accountId]);
  assert.equal(rows.length, 1);
  // Disconnect-after-commit retry (response lost) = same duplicate answer.
  const retry = await hub.pushEnvelopes(auth, [e], '127.0.0.1');
  assert.equal(retry.accepted[0].duplicate, true);
  assert.equal(retry.accepted[0].id, fresh[0].accepted[0].id);
  // Same seq, different bytes/key = conflict, never overwrite.
  await assert.rejects(hub.pushEnvelopes(auth, [env(1, 'other-bytes')], '127.0.0.1'),
    (err) => err.code === 'SYNC_SEQ_CONFLICT');
  // Same key, different seq = conflict.
  await assert.rejects(hub.pushEnvelopes(auth, [env(2, 'dup-push', e.idempotency_key)], '127.0.0.1'),
    (err) => err.code === 'SYNC_SEQ_CONFLICT');
});

test('ops: ack duplicates/regression/clamp are monotonic no-ops', async () => {
  const auths = await authsOf(await H.seedAccount({ branches: branchSpec(2) }));
  await hub.pushEnvelopes(auths[0], [env(1, 'a1'), env(2, 'a2')], '127.0.0.1');
  const pulled = await hub.pullEnvelopes(auths[1], { since: 0, limit: 100 }, '127.0.0.1');
  assert.equal(pulled.envelopes.length, 2);
  const cursor = pulled.nextCursor;
  const acks = await Promise.all(Array.from({ length: 16 }, () =>
    hub.ackEnvelopes(auths[1], { cursor }, '127.0.0.1')));
  assert.ok(acks.every((a) => a.acked_cursor === cursor));
  assert.equal(acks.filter((a) => a.advanced).length, 1);
  // Regression ack never moves backwards; absurd ack clamps to ceiling.
  const back = await hub.ackEnvelopes(auths[1], { cursor: 0 }, '127.0.0.1');
  assert.equal(back.acked_cursor, cursor);
  assert.equal(back.advanced, false);
  const huge = await hub.ackEnvelopes(auths[1], { cursor: 999999999 }, '127.0.0.1');
  assert.equal(huge.acked_cursor, cursor);
  assert.equal(huge.clamped, true);
  // Replay pull from old cursor redelivers (at-least-once); from cursor = empty.
  const replay = await hub.pullEnvelopes(auths[1], { since: 0, limit: 100 }, '127.0.0.1');
  assert.equal(replay.envelopes.length, 2);
  const none = await hub.pullEnvelopes(auths[1], { since: cursor, limit: 100 }, '127.0.0.1');
  assert.equal(none.envelopes.length, 0);
  assert.equal(none.nextCursor, cursor);
});

test('ops: multi-branch prune -> tombstone duplicate, seq reuse refused, history gap', async () => {
  const auths = await authsOf(await H.seedAccount({ branches: branchSpec(3) }));
  const e1 = env(1, 'mb-1');
  await hub.pushEnvelopes(auths[0], [e1], '127.0.0.1');
  await hub.pushEnvelopes(auths[1], [env(1, 'mb-2')], '127.0.0.1');
  // Branch 3 acks everything; branch 2 has not acked branch 1's envelope,
  // branch 1 has not acked branch 2's: nothing is consumed yet.
  const all = await hub.pullEnvelopes(auths[2], { since: 0, limit: 100 }, '127.0.0.1');
  await hub.ackEnvelopes(auths[2], { cursor: all.nextCursor }, '127.0.0.1');
  await db.q('UPDATE hub_sync_envelopes SET created_at = DATE_SUB(NOW(), INTERVAL 90 DAY) WHERE account_id = ?',
    [auths[0].accountId]);
  let pruned = await hub.pruneConsumedEnvelopes({ accountId: auths[0].accountId });
  assert.equal(pruned.deleted, 0, 'unacked by a peer branch => never pruned');
  // Peers ack; now both envelopes are consumed by every other branch.
  const p0 = await hub.pullEnvelopes(auths[0], { since: 0, limit: 100 }, '127.0.0.1');
  const p1 = await hub.pullEnvelopes(auths[1], { since: 0, limit: 100 }, '127.0.0.1');
  const ack0 = await hub.ackEnvelopes(auths[0], { cursor: p0.nextCursor }, '127.0.0.1');
  const ack1 = await hub.ackEnvelopes(auths[1], { cursor: p1.nextCursor }, '127.0.0.1');
  pruned = await hub.pruneConsumedEnvelopes({ accountId: auths[0].accountId });
  // The last ack's own cleanup pass may already have pruned both
  // envelopes (ack triggers a bounded prune); count every path.
  const totalPruned = (ack0.cleanup ? ack0.cleanup.deleted : 0)
    + (ack1.cleanup ? ack1.cleanup.deleted : 0) + pruned.deleted;
  assert.equal(totalPruned, 2);
  const remaining = await db.all(
    'SELECT id FROM hub_sync_envelopes WHERE account_id = ?', [auths[0].accountId]);
  assert.equal(remaining.length, 0);
  assert.ok(pruned.accounts[0].compacted_through >= all.nextCursor);
  // Exact retry after cleanup: tombstone proves duplicate (consumed).
  const retry = await hub.pushEnvelopes(auths[0], [e1], '127.0.0.1');
  assert.equal(retry.accepted[0].duplicate, true);
  assert.equal(retry.accepted[0].consumed, true);
  // Seq reuse with different bytes after cleanup: refused, named reason.
  await assert.rejects(hub.pushEnvelopes(auths[0], [env(1, 'mb-1-CHANGED')], '127.0.0.1'),
    (err) => err.code === 'SYNC_SEQ_CONFLICT');
  // A branch behind the compaction floor sees an explicit history gap.
  const behind = await hub.pullEnvelopes(auths[2], { since: 0, limit: 100 }, '127.0.0.1');
  assert.equal(behind.historyGap, true);
  assert.ok(behind.compactedThrough >= all.nextCursor);
  // Next seq still accepted (high-water survived cleanup).
  const next = await hub.pushEnvelopes(auths[0], [env(2, 'mb-3')], '127.0.0.1');
  assert.equal(next.accepted[0].duplicate, false);
  assert.equal(next.serverMaxSeq, 2);
});

test('ops: backup upload duplicates concurrent, restore isolation, sync_cursor', async () => {
  const auths = await authsOf(await H.seedAccount({ branches: branchSpec(2) }));
  const [other] = await authsOf(await H.seedAccount({}));
  const ct = Buffer.from('snapshot-bytes', 'utf8');
  const input = {
    ciphertext: ct, enc: 'aes-256-gcm', iv: IV, tag: TAG,
    sha256: hub.sha256Hex(ct), branchLabel: 'main', clientCreatedAt: new Date().toISOString(),
    idempotencyKey: 'idem-backup-' + crypto.randomUUID(), ip: '127.0.0.1', syncCursor: 4242,
  };
  const rs = await Promise.all(Array.from({ length: 16 }, () => hub.uploadBackup(auths[0], input)));
  const ids = new Set(rs.map((r) => r.backup.id));
  assert.equal(ids.size, 1, 'concurrent same-key uploads => one backup');
  assert.equal(rs.filter((r) => !r.duplicate).length, 1);
  assert.equal(rs[0].backup.sync_cursor, 4242);
  const rows = await db.all('SELECT id FROM hub_backups WHERE account_id = ?', [auths[0].accountId]);
  assert.equal(rows.length, 1);
  const backupId = rs[0].backup.id;
  // Same account, other branch: restore download allowed, delete refused.
  const dl = await hub.getBackupForDownload(auths[1], backupId, '127.0.0.1');
  assert.equal(dl.backup.sync_cursor, 4242);
  assert.equal(fs.readFileSync(dl.filePath, 'utf8'), 'snapshot-bytes');
  await assert.rejects(hub.deleteBackup(auths[1], backupId, '127.0.0.1'),
    (err) => err.code === 'BACKUP_NOT_FOUND');
  // Cross-account: download/delete/list all blind.
  await assert.rejects(hub.getBackupForDownload(other, backupId, '127.0.0.1'),
    (err) => err.code === 'BACKUP_NOT_FOUND');
  await assert.rejects(hub.deleteBackup(other, backupId, '127.0.0.1'),
    (err) => err.code === 'BACKUP_NOT_FOUND');
  assert.equal((await hub.listBackups(other.accountId)).length, 0);
  // Malformed sync_cursor refused, not guessed.
  await assert.rejects(hub.uploadBackup(auths[0], { ...input, idempotencyKey: 'idem-backup-' + crypto.randomUUID(), syncCursor: 'x' }),
    (err) => err.code === 'INVALID_CURSOR');
});

test('ops: deadlock hunt - concurrent push/ack/prune/upload across 24 accounts', async () => {
  const auths = [];
  for (let i = 0; i < 24; i++) auths.push((await authsOf(await H.seedAccount({ branches: branchSpec(2) }))));
  const jobs = [];
  for (const pair of auths) {
    jobs.push(hub.pushEnvelopes(pair[0], [env(1, 'hunt')], '127.0.0.1'));
    jobs.push(hub.pushEnvelopes(pair[1], [env(1, 'hunt')], '127.0.0.1'));
    jobs.push(hub.ackEnvelopes(pair[0], { cursor: 1 }, '127.0.0.1'));
    jobs.push(hub.pruneConsumedEnvelopes({ accountId: pair[0].accountId }));
    const ct = Buffer.from('hunt-backup', 'utf8');
    jobs.push(hub.uploadBackup(pair[0], {
      ciphertext: ct, enc: 'aes-256-gcm', iv: IV, tag: TAG, sha256: hub.sha256Hex(ct),
      idempotencyKey: 'idem-hunt-' + crypto.randomUUID(), ip: '127.0.0.1', syncCursor: 0,
    }));
  }
  const settled = await Promise.allSettled(jobs);
  const failed = settled.filter((s) => s.status === 'rejected');
  assert.deepEqual(failed.map((f) => String(f.reason && (f.reason.code || f.reason.message))), []);
});

test('ops: concurrent first uploads across 32 accounts (no state row pattern)', async () => {
  const auths = [];
  for (let i = 0; i < 32; i++) auths.push((await authsOf(await H.seedAccount({})))[0]);
  const rs = await Promise.all(auths.map((auth) => {
    const ct = Buffer.from('first-backup-' + auth.branchId, 'utf8');
    return hub.uploadBackup(auth, {
      ciphertext: ct, enc: 'aes-256-gcm', iv: IV, tag: TAG, sha256: hub.sha256Hex(ct),
      idempotencyKey: 'idem-first-' + crypto.randomUUID(), ip: '127.0.0.1',
    });
  }));
  assert.ok(rs.every((r) => r.duplicate === false));
});
