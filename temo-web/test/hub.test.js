'use strict';
// Hub unit tests — runnable WITHOUT MariaDB.
//
// These cover the pure logic in src/hub.js (quota, retention selection,
// path safety, envelope/header validation, seq decisions, auth policy,
// isolation scoping). Importing src/hub.js creates the mysql pool object but
// never connects, so no database is needed; NODE_ENV=test must be set before
// config loads, exactly as test/helpers.js does for the DB suites.
//
// DB-backed behaviour that still needs a MariaDB test run (documented here so
// it is not mistaken for covered):
//   - authenticate() against real licences rows (bound/unbound/conflict,
//     suspended/expired/trial) through the HTTP routes;
//   - uploadBackup quota + retention prune end to end (rows and files),
//     including two concurrent uploads racing the account row lock;
//   - cross-account download/delete answering 404, list/pull scoping;
//   - push idempotency (same key/seq retry = duplicate, different bytes =
//     409), pull cursor advancing past own-branch envelopes, has_more loop;
//   - heartbeat upsert, hubStats()/branchHealth() shapes;
//   - audit rows for upload/download/delete/push/pull;
//   - migrate creating hub_backups/hub_sync_envelopes/hub_branch_health on
//     MariaDB 11.4 and MySQL 8.4 (and adding them to migrate.js TABLES so
//     test resets drop them — migrate.js is outside this change's file set).
process.env.NODE_ENV = 'test';
process.env.HUB_DATA_DIR = require('node:path').join(__dirname, '.tmp', 'hub');

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const hub = require('../src/hub');
const config = require('../src/config');

const IV = crypto.randomBytes(12).toString('base64');
const TAG = crypto.randomBytes(16).toString('base64');

function blobOf(text) {
  const ciphertext = Buffer.from(text, 'utf8');
  return {
    enc: 'aes-256-gcm', iv: IV, tag: TAG,
    sha256: hub.sha256Hex(ciphertext), ciphertext,
  };
}

function envelopeInput(seq, text, key) {
  const b = blobOf(text);
  return {
    seq, idempotency_key: key || 'idem-key-' + seq,
    enc: b.enc, iv: b.iv, tag: b.tag, sha256: b.sha256,
    ciphertext_base64: b.ciphertext.toString('base64'),
  };
}

// --- quota ------------------------------------------------------------------

test('hub quota: trial gets the smaller ceiling, paid plans the full one', () => {
  assert.equal(hub.quotaForPlan('trial'), Math.min(config.hub.quotaBytes, config.hub.trialQuotaBytes));
  assert.equal(hub.quotaForPlan('annual'), config.hub.quotaBytes);
  assert.equal(hub.quotaForPlan('lifetime'), config.hub.quotaBytes);
  assert.ok(config.hub.trialQuotaBytes < config.hub.quotaBytes);
});

test('hub quota: decision allows up to the ceiling and refuses past it', () => {
  const ok = hub.quotaDecision({ usedBytes: 900, incomingBytes: 100, quotaBytes: 1000 });
  assert.equal(ok.allowed, true);
  assert.equal(ok.remainingBytes, 0);
  const over = hub.quotaDecision({ usedBytes: 900, incomingBytes: 101, quotaBytes: 1000 });
  assert.equal(over.allowed, false);
  assert.equal(over.projectedBytes, 1001);
});

test('hub quota: retention prune bytes make room for a rotating backup', () => {
  // At quota, but the upload pushes the oldest backup out: allowed.
  const d = hub.quotaDecision({
    usedBytes: 1000, incomingBytes: 200, quotaBytes: 1000, pruneBytes: 250,
  });
  assert.equal(d.allowed, true);
  assert.equal(d.projectedBytes, 950);
});

// --- retention ---------------------------------------------------------------

test('hub retention: keeps newest N by (created_at, id), prunes the rest', () => {
  const rows = [
    { id: 1, size_bytes: 10, created_at: '2026-12-01T00:00:00Z' },
    { id: 2, size_bytes: 20, created_at: '2026-12-03T00:00:00Z' },
    { id: 3, size_bytes: 30, created_at: '2026-12-03T00:00:00Z' }, // same second as 2
    { id: 4, size_bytes: 40, created_at: '2026-12-02T00:00:00Z' },
  ];
  const pruned = hub.selectRetentionPrune(rows, 2);
  assert.deepEqual(pruned.map((r) => r.id).sort(), [1, 4]); // 3 and 2 are newest
  assert.deepEqual(hub.selectRetentionPrune(rows, 14), []);
  assert.equal(hub.selectRetentionPrune(rows, 0).length, 4);
});

test('hub retention: prune bytes for one more upload', () => {
  const rows = [
    { id: 1, size_bytes: 10, created_at: '2026-12-01T00:00:00Z' },
    { id: 2, size_bytes: 20, created_at: '2026-12-02T00:00:00Z' },
    { id: 3, size_bytes: 30, created_at: '2026-12-03T00:00:00Z' },
  ];
  // keep 3, adding one => oldest (10) falls out.
  assert.equal(hub.retentionPruneBytes(rows, 3), 10);
  // Under the limit nothing falls out.
  assert.equal(hub.retentionPruneBytes(rows, 14), 0);
  // keep 1 => everything existing falls out.
  assert.equal(hub.retentionPruneBytes(rows, 1), 60);
});

// --- encryption header / blob validation -------------------------------------

test('hub header: aes-256-gcm with 12-byte iv and 16-byte tag passes, canonicalised', () => {
  const out = hub.validateEncHeader({ enc: 'aes-256-gcm', iv: IV, tag: TAG });
  assert.equal(out.enc, 'aes-256-gcm');
  assert.equal(Buffer.from(out.iv, 'base64').length, 12);
  assert.equal(Buffer.from(out.tag, 'base64').length, 16);
  // base64url input is accepted and stored as canonical base64.
  const url = hub.validateEncHeader({
    enc: 'aes-256-gcm',
    iv: Buffer.from(IV, 'base64').toString('base64url'),
    tag: Buffer.from(TAG, 'base64').toString('base64url'),
  });
  assert.equal(url.iv, IV);
});

test('hub header: wrong algorithm, iv or tag lengths are refused', () => {
  const bad = [
    { enc: 'aes-128-gcm', iv: IV, tag: TAG },
    { enc: 'none', iv: IV, tag: TAG },
    { enc: undefined, iv: IV, tag: TAG },
    { enc: 'aes-256-gcm', iv: crypto.randomBytes(16).toString('base64'), tag: TAG },
    { enc: 'aes-256-gcm', iv: crypto.randomBytes(8).toString('base64'), tag: TAG },
    { enc: 'aes-256-gcm', iv: IV, tag: crypto.randomBytes(12).toString('base64') },
    { enc: 'aes-256-gcm', iv: 'not!!base64', tag: TAG },
    { enc: 'aes-256-gcm', iv: IV, tag: '' },
  ];
  for (const input of bad) {
    assert.throws(() => hub.validateEncHeader(input), (err) => err.code === 'INVALID_ENCRYPTION_HEADER');
  }
});

test('hub blob: hash is verified over ciphertext, size ceiling enforced', () => {
  const b = blobOf('ciphertext-bytes');
  const out = hub.validateBlob(b, b.ciphertext, 1024);
  assert.equal(out.sha256, b.sha256);
  assert.equal(out.sizeBytes, b.ciphertext.length);
  assert.throws(
    () => hub.validateBlob({ ...b, sha256: '0'.repeat(64) }, b.ciphertext, 1024),
    (err) => err.code === 'SHA256_MISMATCH' && err.status === 400
  );
  assert.throws(
    () => hub.validateBlob(b, Buffer.alloc(2048), 1024),
    (err) => err.code === 'BLOB_TOO_LARGE' && err.status === 413
  );
  assert.throws(
    () => hub.validateBlob(b, Buffer.alloc(0), 1024),
    (err) => err.code === 'EMPTY_BLOB'
  );
});

test('hub base64: strict decode refuses junk Buffer.from would skip', () => {
  assert.deepEqual(hub.decodeBase64Strict('aGVsbG8=', 'x'), Buffer.from('hello'));
  assert.throws(() => hub.decodeBase64Strict('aGVs bG8=', 'x'));
  assert.throws(() => hub.decodeBase64Strict('aGVsbG8===', 'x'));
  assert.throws(() => hub.decodeBase64Strict('', 'x'));
  assert.throws(() => hub.decodeBase64Strict(42, 'x'));
});

// --- envelope validation + seq decisions -------------------------------------

test('hub envelope: valid input is normalised with its hash and size', () => {
  const env = hub.validateEnvelopeInput(envelopeInput(7, 'change-set'));
  assert.equal(env.seq, 7);
  assert.equal(env.idempotencyKey, 'idem-key-7');
  assert.equal(env.sizeBytes, Buffer.byteLength('change-set'));
  assert.equal(env.sha256, hub.sha256Hex(Buffer.from('change-set')));
});

test('hub envelope: bad seq, idempotency key or ciphertext are refused', () => {
  const good = envelopeInput(1, 'x');
  for (const mutate of [
    (e) => { e.seq = 0; },
    (e) => { e.seq = -3; },
    (e) => { e.seq = 1.5; },
    (e) => { e.seq = 'abc'; },
    (e) => { e.idempotency_key = 'short'; },
    (e) => { e.idempotency_key = 'has spaces in it'; },
    (e) => { e.ciphertext_base64 = '%%%'; },
    (e) => { e.enc = 'aes-256-cbc'; },
  ]) {
    const input = { ...good };
    mutate(input);
    assert.throws(() => hub.validateEnvelopeInput(input), (err) => err.status === 400);
  }
});

test('hub seq: accept above max, duplicate on exact retry, conflict otherwise', () => {
  const incoming = hub.validateEnvelopeInput(envelopeInput(5, 'payload'));
  const stored = { id: 9, seq: 5, sha256: incoming.sha256, size_bytes: incoming.sizeBytes };

  assert.equal(hub.seqDecision({ maxSeq: 4, incoming }).action, 'accept');
  // Gaps are fine: monotonic, not consecutive.
  assert.equal(hub.seqDecision({ maxSeq: 1, incoming }).action, 'accept');
  // Exact retry by idempotency key and by seq.
  assert.equal(hub.seqDecision({ existingByKey: stored, maxSeq: 5, incoming }).action, 'duplicate');
  assert.equal(hub.seqDecision({ existingBySeq: stored, maxSeq: 5, incoming }).action, 'duplicate');
  // Same seq, different bytes.
  const other = hub.validateEnvelopeInput(envelopeInput(5, 'different'));
  assert.equal(
    hub.seqDecision({ existingBySeq: stored, maxSeq: 5, incoming: other }).action,
    'conflict'
  );
  // Same key, different seq.
  const moved = hub.validateEnvelopeInput(envelopeInput(6, 'payload', 'idem-key-5'));
  assert.equal(
    hub.seqDecision({ existingByKey: stored, maxSeq: 5, incoming: moved }).action,
    'conflict'
  );
  // Backwards seq with no stored row (already passed).
  const old = hub.validateEnvelopeInput(envelopeInput(3, 'old'));
  assert.equal(hub.seqDecision({ maxSeq: 5, incoming: old }).action, 'conflict');
});

// --- auth policy ---------------------------------------------------------------

function licenceRow(overrides = {}) {
  return {
    id: 1, branch_id: 2, account_id: 3, plan: 'annual', status: 'active',
    account_status: 'active', expires_at: new Date(Date.now() + 86400000),
    ...overrides,
  };
}

test('hub auth: bound device + active licence is allowed; trial is allowed', () => {
  const paid = hub.authDecision({ licence: licenceRow(), verdict: { action: 'same' } });
  assert.equal(paid.ok, true);
  assert.equal(paid.isTrial, false);
  const trial = hub.authDecision({
    licence: licenceRow({ plan: 'trial' }), verdict: { action: 'same' },
  });
  assert.equal(trial.ok, true);
  assert.equal(trial.isTrial, true);
});

test('hub auth: unbound device must activate first, conflict needs operator', () => {
  for (const action of ['bind', 'rebind']) {
    const d = hub.authDecision({ licence: licenceRow(), verdict: { action, reason: 'x' } });
    assert.equal(d.ok, false);
    assert.equal(d.code, 'DEVICE_NOT_BOUND');
    assert.equal(d.status, 409);
  }
  const conflict = hub.authDecision({
    licence: licenceRow(), verdict: { action: 'conflict', reason: 'hardware' },
  });
  assert.equal(conflict.code, 'DEVICE_CONFLICT');
});

test('hub auth: suspended, revoked and expired are refused', () => {
  const cases = [
    [licenceRow({ account_status: 'suspended' }), 'LICENCE_SUSPENDED'],
    [licenceRow({ status: 'suspended' }), 'LICENCE_SUSPENDED'],
    [licenceRow({ account_status: 'closed' }), 'LICENCE_REVOKED'],
    [licenceRow({ status: 'revoked' }), 'LICENCE_REVOKED'],
    [licenceRow({ expires_at: new Date(Date.now() - 1000) }), 'LICENCE_EXPIRED'],
    [licenceRow({ plan: 'trial', expires_at: new Date(Date.now() - 1000) }), 'LICENCE_EXPIRED'],
  ];
  for (const [licence, code] of cases) {
    const d = hub.authDecision({ licence, verdict: { action: 'same' } });
    assert.equal(d.ok, false, code);
    assert.equal(d.code, code);
    assert.equal(d.status, 403);
  }
  assert.equal(hub.authDecision({ licence: null, verdict: { action: 'same' } }).code,
    'LICENCE_NOT_FOUND');
});

// --- isolation scoping + path safety -------------------------------------------

test('hub isolation: a row belongs to exactly its own account', () => {
  assert.equal(hub.ownsRow({ account_id: 3 }, 3), true);
  assert.equal(hub.ownsRow({ account_id: 3 }, 4), false);
  assert.equal(hub.ownsRow(null, 3), false);
  assert.equal(hub.parsePositiveInt('12'), 12);
  assert.equal(hub.parsePositiveInt('12; DROP TABLE'), null);
  assert.equal(hub.parsePositiveInt('../12'), null);
  assert.equal(hub.parsePositiveInt(0), null);
  assert.equal(hub.parseCursor(undefined), 0);
  assert.equal(hub.parseCursor('0'), 0);
  assert.equal(hub.parseCursor('-1'), null);
  assert.equal(hub.parseLimit('99999', 100, 500), 500);
  assert.equal(hub.parseLimit('junk', 100, 500), 100);
});

test('hub paths: built only from validated ids, fixed kind, uuid basename', () => {
  const name = crypto.randomUUID() + '.bin';
  const full = hub.blobPath({
    baseDir: '/tmp/hub-test', accountId: 3, branchId: 2, kind: 'backup', storageName: name,
  });
  assert.equal(full, '/tmp/hub-test/3/2/backup/' + name);
  const attacks = [
    { accountId: '../etc', branchId: 2, kind: 'backup', storageName: name },
    { accountId: 3, branchId: '2/../../x', kind: 'backup', storageName: name },
    { accountId: 3, branchId: 2, kind: '../backup', storageName: name },
    { accountId: 3, branchId: 2, kind: 'backup', storageName: '../../etc/passwd' },
    { accountId: 3, branchId: 2, kind: 'backup', storageName: name + '/../../x' },
    { accountId: 3, branchId: 2, kind: 'backup', storageName: 'evil.bin' },
    { accountId: 0, branchId: 2, kind: 'sync', storageName: name },
    { accountId: 3.5, branchId: 2, kind: 'sync', storageName: name },
  ];
  for (const attack of attacks) {
    assert.throws(() => hub.blobPath({ baseDir: '/tmp/hub-test', ...attack }));
  }
  assert.equal(hub.isSafeStorageName(name), true);
  assert.equal(hub.isSafeStorageName('../' + name), false);
});

// --- labels, dates, heartbeat --------------------------------------------------

test('hub label/date/heartbeat validation', () => {
  assert.equal(hub.cleanBranchLabel('  الفرع الرئيسي  '), 'الفرع الرئيسي');
  assert.equal(hub.cleanBranchLabel('a\u0000b\nc'), 'a b c');
  assert.equal(hub.cleanBranchLabel(''), null);
  assert.equal(hub.cleanBranchLabel(42), null);
  assert.equal(hub.cleanBranchLabel('x'.repeat(200)).length, 80);

  assert.equal(hub.cleanClientDate(undefined, 'x'), null);
  assert.ok(hub.cleanClientDate('2026-12-01T00:00:00Z', 'x') instanceof Date);
  assert.throws(() => hub.cleanClientDate('not-a-date', 'x'));
  assert.throws(() => hub.cleanClientDate(new Date(Date.now() + 7 * 86400000).toISOString(), 'x'));

  const health = hub.validateHeartbeatInput({
    app_version: '1.4.2', db_size_bytes: 12345, last_sync_seq: 9,
    last_sync_at: '2026-12-15T00:00:00Z', branch_label: 'الفرع',
  });
  assert.equal(health.appVersion, '1.4.2');
  assert.equal(health.dbSizeBytes, 12345);
  assert.equal(health.lastSyncSeq, 9);
  assert.equal(hub.validateHeartbeatInput({ last_sync_seq: 0 }).lastSyncSeq, 0);
  assert.throws(() => hub.validateHeartbeatInput({ db_size_bytes: -1 }));
  assert.throws(() => hub.validateHeartbeatInput({ db_size_bytes: 1.5 }));
  assert.throws(() => hub.validateHeartbeatInput({ last_sync_seq: -2 }));
});

// --- TMOHUB1 chunked blobs -----------------------------------------------------
// Frames here carry dummy bytes: the server validates structure only and
// cannot (must not) tell real ciphertext from dummy — that is the design.

function chunkedBlob(plaintextSize, chunkSize = 1024, headerOverrides = {}) {
  const header = Buffer.from(JSON.stringify({
    v: 1,
    alg: 'AES-256-GCM',
    kdf: { name: 'scrypt', N: 16384, r: 8, p: 1, salt: crypto.randomBytes(16).toString('base64') },
    base_nonce: crypto.randomBytes(12).toString('base64'),
    chunk_size: chunkSize,
    plaintext_size: plaintextSize,
    plaintext_sha256: 'a'.repeat(64),
    created_at: new Date().toISOString(),
    ...headerOverrides,
  }), 'utf8');
  const parts = [Buffer.from('TMOHUB1\0', 'latin1')];
  const len = Buffer.alloc(4);
  len.writeUInt32BE(header.length, 0);
  parts.push(len, header);
  let remaining = plaintextSize;
  do {
    const take = Math.min(chunkSize, remaining);
    const frame = Buffer.alloc(4 + take + 16, 7);
    frame.writeUInt32BE(take + 16, 0);
    parts.push(frame);
    remaining -= take;
  } while (remaining > 0);
  return Buffer.concat(parts);
}

test('hub chunked: TMOHUB1 blob validates by magic/header/frames, no iv/tag needed', () => {
  const blob = chunkedBlob(2500); // 1024 + 1024 + 452
  const out = hub.validateBlob({ sha256: hub.sha256Hex(blob) }, blob, 1024 * 1024);
  assert.equal(out.enc, 'aes-256-gcm-chunked-v1');
  assert.equal(Buffer.from(out.iv, 'base64').length, 12);
  assert.equal(out.tag, null);
  assert.equal(out.sizeBytes, blob.length);
  // Empty plaintext is one tag-only frame.
  assert.equal(hub.validateChunkedBlob(chunkedBlob(0)).enc, 'aes-256-gcm-chunked-v1');
  // Explicit enc name also routes to chunked validation.
  assert.equal(hub.validateBlob({ enc: 'aes-256-gcm-chunked-v1' }, blob, 999999).enc,
    'aes-256-gcm-chunked-v1');
});

test('hub chunked: truncated, padded or lying-header blobs are refused', () => {
  const blob = chunkedBlob(2500);
  const bad = [
    blob.subarray(0, blob.length - 10), // truncated final frame
    Buffer.concat([blob, Buffer.from('extra')]), // trailing bytes
    chunkedBlob(2500, 1024, { alg: 'AES-128-GCM' }),
    chunkedBlob(2500, 1024, { v: 2 }),
    chunkedBlob(2500, 1024, { plaintext_size: 9999 }), // header lies about size
    chunkedBlob(2500, 1024, { base_nonce: crypto.randomBytes(8).toString('base64') }),
    chunkedBlob(2500, 1024, {
      kdf: { name: 'scrypt', N: 1000, r: 8, p: 1, salt: crypto.randomBytes(16).toString('base64') },
    }), // N not a power of two
    Buffer.from('TMOHUB1\0garbagegarbage'),
    Buffer.from('not a hub blob at all........'),
  ];
  for (const input of bad) {
    assert.throws(() => hub.validateBlob({}, input, 1024 * 1024),
      (err) => err.code === 'INVALID_ENCRYPTION_HEADER');
  }
});

test('hub envelope: payload.enc TMOHUB1 wrapping and client_id alias accepted', () => {
  const blob = chunkedBlob(64);
  const env = hub.validateEnvelopeInput({
    seq: 3,
    client_id: 'client-env-0003',
    payload: { enc: blob.toString('base64') },
    payload_encrypted: true,
  });
  assert.equal(env.seq, 3);
  assert.equal(env.idempotencyKey, 'client-env-0003');
  assert.equal(env.enc, 'aes-256-gcm-chunked-v1');
  assert.equal(env.sizeBytes, blob.length);
  // Plaintext payloads are never accepted as envelopes.
  assert.throws(() => hub.validateEnvelopeInput({
    seq: 4, client_id: 'client-env-0004', payload: { sale_total: 100 },
  }), (err) => err.status === 400);
});
