'use strict';
/* Branch join-code tests — runnable WITHOUT MariaDB (like hub.test.js and
 * password-reset.test.js). Pure logic is tested directly; the DB
 * operations run against an in-memory fake matched on the SQL
 * src/join-code.js issues, including transaction rollback and the
 * conditional-update claim, so invalidation / one-time redeem / uniform
 * errors are exercised end to end at the module level.
 *
 * Real-DB + HTTP coverage lives in test/join-code-db.test.js (helpers
 * harness, needs MariaDB/MySQL). */
process.env.NODE_ENV = 'test';
process.env.APP_SECRET = 'test-only-join-code-secret-0123456789abcdef';
process.env.CRON_SECRET = 'test-only-join-code-cron-0123456789abcdef';
process.env.PUBLIC_URL = 'http://127.0.0.1:3000';

const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');

// --- in-memory fake DB -------------------------------------------------------
const store = {
  branches: [
    { id: 10, account_id: 1, is_hq: 1 },
    { id: 11, account_id: 1, is_hq: 0 },
    { id: 20, account_id: 2, is_hq: 1 },
  ],
  codes: [],
  audit: [],
  nextCodeId: 1,
};

function runQuery(sql, params = []) {
  const s = sql.replace(/\s+/g, ' ').trim();
  if (s.startsWith('INSERT INTO audit')) {
    store.audit.push({
      actor_type: params[0], actor_id: params[1], account_id: params[2],
      action: params[3], detail: params[4] ? JSON.parse(params[4]) : null,
    });
    return { insertId: store.audit.length, affectedRows: 1 };
  }
  if (s.includes('FROM branches WHERE id = ? AND account_id = ?')) {
    const row = store.branches.find((b) => b.id === params[0] && b.account_id === params[1]);
    return row ? [{ ...row }] : [];
  }
  if (s.startsWith('UPDATE branch_join_codes') && s.includes('invalidated_at = ?')) {
    let affectedRows = 0;
    for (const r of store.codes) {
      if (r.account_id === params[1] && r.local_branch_id === params[2]
          && !r.used_at && !r.invalidated_at) {
        r.invalidated_at = params[0];
        r.payload_ciphertext = null;
        affectedRows += 1;
      }
    }
    return { affectedRows };
  }
  if (s.startsWith('INSERT INTO branch_join_codes')) {
    if (store.codes.some((r) => r.code_hash === params[6])) {
      throw Object.assign(new Error('duplicate'), { code: 'ER_DUP_ENTRY' });
    }
    const row = {
      id: store.nextCodeId++,
      account_id: params[0], hq_branch_id: params[1], licence_id: params[2],
      local_branch_id: params[3], branch_name: params[4], shop_name: params[5],
      code_hash: params[6], payload_ciphertext: params[7],
      created_at: params[8], expires_at: params[9],
      used_at: null, invalidated_at: null,
      created_ip: params[10], redeemed_ip: null, store_id: params[11],
    };
    store.codes.push(row);
    return { insertId: row.id, affectedRows: 1 };
  }
  if (s.includes('FROM branch_join_codes WHERE code_hash = ?')) {
    const row = store.codes.find((r) => r.code_hash === params[0]);
    return row ? [{ ...row }] : [];
  }
  if (s.startsWith('UPDATE branch_join_codes') && s.includes('used_at = ?')) {
    const row = store.codes.find((r) => r.id === params[2]);
    if (row && !row.used_at && !row.invalidated_at
        && new Date(row.expires_at).getTime() > new Date(params[3]).getTime()) {
      row.used_at = params[0];
      row.redeemed_ip = params[1];
      row.payload_ciphertext = null;
      return { affectedRows: 1 };
    }
    return { affectedRows: 0 };
  }
  throw new Error('fake db: unhandled SQL: ' + s);
}

const fakeDb = {
  pool: { query: async (sql, params) => [runQuery(sql, params)] },
  q: async (sql, params) => runQuery(sql, params),
  one: async (sql, params) => runQuery(sql, params)[0] || null,
  all: async (sql, params) => runQuery(sql, params),
  tx: async (fn) => {
    const snapshot = structuredClone(store);
    try {
      return await fn({ query: async (sql, params) => [runQuery(sql, params)] });
    } catch (err) {
      store.branches = snapshot.branches;
      store.codes = snapshot.codes;
      store.audit = snapshot.audit;
      store.nextCodeId = snapshot.nextCodeId;
      throw err;
    }
  },
};

const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === './db') return fakeDb;
  return originalLoad.call(this, request, parent, isMain);
};
const joinCode = require('../src/join-code');
Module._load = originalLoad;

const HQ = { accountId: 1, branchId: 10, licenceId: 100, licence: { store_id: null } };
const NON_HQ = { accountId: 1, branchId: 11, licenceId: 101, licence: { store_id: null } };
const OTHER_HQ = { accountId: 2, branchId: 20, licenceId: 200, licence: { store_id: null } };

function resetStore() {
  store.codes = [];
  store.audit = [];
  store.nextCodeId = 1;
}
function body(overrides = {}) {
  return {
    code: 'ABCD-EFGH',
    local_branch_id: 2,
    branch_name: 'فرع طنطا',
    shop_name: 'محل تجريبي',
    payload_ciphertext: 'ciphertext-blob-xyz',
    ...overrides,
  };
}
async function uniformFailure(promise) {
  const err = await promise.then(() => null, (e) => e);
  assert.ok(err, 'expected failure');
  return { status: err.status, code: err.code, message_ar: err.message_ar };
}

// --- pure logic --------------------------------------------------------------

test('join-code pure: normalisation is case/hyphen/space-insensitive', () => {
  assert.equal(joinCode.normalizeCode('ABCD-EFGH'), 'ABCDEFGH');
  assert.equal(joinCode.normalizeCode(' abcd efgh '), 'ABCDEFGH');
  assert.equal(joinCode.normalizeCode('abcdefgh'), 'ABCDEFGH');
  assert.equal(joinCode.normalizeCode('A1B2C3D4E5F6'), 'A1B2C3D4E5F6');
  for (const bad of ['', 'ABC', 'ABCD-EFG!', 'abcd_efgh', 12345678, null, undefined, {}, 'A'.repeat(65)]) {
    assert.equal(joinCode.normalizeCode(bad), null, JSON.stringify(bad));
  }
});

test('join-code pure: hash is HMAC of normalised code, never the code', () => {
  const hash = joinCode.codeHash('ABCDEFGH');
  assert.match(hash, /^[0-9a-f]{64}$/);
  assert.equal(hash, joinCode.lookupHash('abcd-efgh').hash);
  assert.notEqual(hash, joinCode.codeHash('ABCDEFGI'));
  assert.ok(!hash.includes('ABCDEFGH'));
  assert.equal(joinCode.lookupHash('!!').wellFormed, false);
  assert.match(joinCode.lookupHash('!!').hash, /^[0-9a-f]{64}$/);
  assert.equal(joinCode.JOIN_CODE_TTL_SECONDS, 24 * 60 * 60);
});

test('join-code pure: create input validation', () => {
  const ok = joinCode.validateCreateInput(body({ branch_name: '  فرع\nطنطا ' }));
  assert.equal(ok.code, 'ABCDEFGH');
  assert.equal(ok.localBranchId, 2);
  assert.equal(ok.branchName, 'فرع طنطا');
  assert.equal(joinCode.validateCreateInput(body({ local_branch_id: '3' })).localBranchId, 3);
  const bad = [
    body({ code: 'short' }),
    body({ code: undefined }),
    body({ local_branch_id: 0 }),
    body({ local_branch_id: -2 }),
    body({ local_branch_id: 1.5 }),
    body({ local_branch_id: '2; DROP' }),
    body({ branch_name: '   ' }),
    body({ shop_name: null }),
    body({ payload_ciphertext: '' }),
    body({ payload_ciphertext: 42 }),
    body({ payload_ciphertext: 'a\0b' }),
    null,
    'nope',
  ];
  for (const input of bad) {
    assert.throws(() => joinCode.validateCreateInput(input), (e) => e.status === 400);
  }
  assert.throws(
    () => joinCode.validateCreateInput(body({
      payload_ciphertext: 'x'.repeat(joinCode.MAX_PAYLOAD_CIPHERTEXT_CHARS + 1),
    })),
    (e) => e.status === 413 && e.code === 'PAYLOAD_TOO_LARGE'
  );
});

test('join-code pure: isLive covers used/invalidated/expired/no-payload', () => {
  const now = new Date();
  const live = {
    used_at: null, invalidated_at: null, payload_ciphertext: 'x',
    expires_at: new Date(now.getTime() + 1000),
  };
  assert.equal(joinCode.isLive(live, now), true);
  assert.equal(joinCode.isLive({ ...live, used_at: now }, now), false);
  assert.equal(joinCode.isLive({ ...live, invalidated_at: now }, now), false);
  assert.equal(joinCode.isLive({ ...live, expires_at: now }, now), false);
  assert.equal(joinCode.isLive({ ...live, payload_ciphertext: null }, now), false);
  assert.equal(joinCode.isLive(null, now), false);
});

// --- operations against the fake DB ------------------------------------------

test('join-code ops: HQ creates, preview does not consume, redeem once', async () => {
  resetStore();
  const created = await joinCode.createJoinCode(HQ, body(), '203.0.113.1');
  assert.equal(created.branchId, 2);
  assert.equal(created.branch_id, 2);
  assert.equal(created.branchName, 'فرع طنطا');
  assert.equal(created.shopName, 'محل تجريبي');
  assert.equal(created.expires_in_s, 86400);
  const ttlMs = new Date(created.expiresAt).getTime() - Date.now();
  assert.ok(ttlMs > 23.9 * 3600e3 && ttlMs <= 24 * 3600e3, '24h expiry');

  // Stored row: HMAC only, no code anywhere; audit: no code, no payload.
  assert.equal(store.codes.length, 1);
  assert.equal(store.codes[0].code_hash, joinCode.codeHash('ABCDEFGH'));
  assert.ok(!JSON.stringify(store.codes[0]).includes('ABCDEFGH'));
  assert.ok(!JSON.stringify(store.audit).includes('ABCDEFGH'));
  assert.ok(!JSON.stringify(store.audit).includes('ciphertext-blob-xyz'));

  const preview = await joinCode.previewJoinCode('abcd efgh', '203.0.113.2');
  assert.deepEqual(
    { b: preview.branchId, bn: preview.branchName, sn: preview.shopName },
    { b: 2, bn: 'فرع طنطا', sn: 'محل تجريبي' }
  );
  assert.equal(preview.expiresAt, created.expiresAt);
  // Preview again: still live, not consumed.
  await joinCode.previewJoinCode('ABCD-EFGH', '203.0.113.2');
  assert.equal(store.codes[0].used_at, null);

  const redeemed = await joinCode.redeemJoinCode('ABCDEFGH', '203.0.113.2');
  assert.equal(redeemed.payload_ciphertext, 'ciphertext-blob-xyz');
  assert.equal(redeemed.branchId, 2);
  assert.equal(redeemed.branchName, 'فرع طنطا');
  assert.ok(store.codes[0].used_at);
  assert.equal(store.codes[0].payload_ciphertext, null, 'ciphertext cleared on redeem');
  assert.equal(store.codes[0].redeemed_ip, '203.0.113.2');

  assert.deepEqual(
    store.audit.map((a) => a.action),
    ['hub.join_code.created', 'hub.join_code.previewed',
     'hub.join_code.previewed', 'hub.join_code.redeemed']
  );
});

test('join-code ops: non-HQ licence cannot issue a code', async () => {
  resetStore();
  await assert.rejects(
    joinCode.createJoinCode(NON_HQ, body(), '203.0.113.1'),
    (e) => e.status === 403 && e.code === 'HQ_ONLY'
  );
  assert.equal(store.codes.length, 0);
});

test('join-code ops: re-issue invalidates prior unused code for same branch only', async () => {
  resetStore();
  await joinCode.createJoinCode(HQ, body({ code: 'AAAA1111' }), null);
  await joinCode.createJoinCode(HQ, body({ code: 'BBBB2222', local_branch_id: 3 }), null);
  await joinCode.createJoinCode(OTHER_HQ, body({ code: 'CCCC3333' }), null);
  const again = await joinCode.createJoinCode(HQ, body({ code: 'DDDD4444' }), null);
  assert.equal(again.invalidated_count, 1);

  const byCode = (c) => store.codes.find((r) => r.code_hash === joinCode.codeHash(c));
  assert.ok(byCode('AAAA1111').invalidated_at);
  assert.equal(byCode('AAAA1111').payload_ciphertext, null);
  assert.equal(byCode('BBBB2222').invalidated_at, null, 'other local branch untouched');
  assert.equal(byCode('CCCC3333').invalidated_at, null, 'other account untouched');
  assert.equal(byCode('DDDD4444').invalidated_at, null);

  const dead = await uniformFailure(joinCode.previewJoinCode('AAAA1111', null));
  assert.equal(dead.code, 'JOIN_CODE_INVALID');
  assert.equal((await joinCode.previewJoinCode('DDDD4444', null)).branchId, 2);
});

test('join-code ops: duplicate code conflicts and rolls back invalidation', async () => {
  resetStore();
  await joinCode.createJoinCode(HQ, body({ code: 'AAAA1111' }), null);
  // Same code, even from another account / branch: 409, and the live
  // code for branch 2 must NOT have been invalidated by the failed try.
  await assert.rejects(
    joinCode.createJoinCode(OTHER_HQ, body({ code: 'aaaa-1111' }), null),
    (e) => e.status === 409 && e.code === 'JOIN_CODE_CONFLICT'
  );
  await assert.rejects(
    joinCode.createJoinCode(HQ, body({ code: 'AAAA1111', local_branch_id: 9 }), null),
    (e) => e.status === 409
  );
  assert.equal(store.codes.length, 1);
  assert.equal(store.codes[0].invalidated_at, null);
  assert.equal((await joinCode.previewJoinCode('AAAA1111', null)).branchId, 2);
});

test('join-code ops: unknown/malformed/expired/used/invalidated are one uniform error', async () => {
  resetStore();
  await joinCode.createJoinCode(HQ, body({ code: 'AAAA1111' }), null);
  await joinCode.createJoinCode(HQ, body({ code: 'BBBB2222', local_branch_id: 3 }), null);
  await joinCode.createJoinCode(HQ, body({ code: 'CCCC3333', local_branch_id: 4 }), null);
  await joinCode.redeemJoinCode('BBBB2222', null); // used
  store.codes.find((r) => r.code_hash === joinCode.codeHash('CCCC3333'))
    .expires_at = new Date(Date.now() - 1000); // expired
  await joinCode.createJoinCode(HQ, body({ code: 'DDDD4444' }), null); // invalidates AAAA1111

  const failures = [];
  for (const code of ['ZZZZ9999', '!!', '', null, 'BBBB2222', 'CCCC3333', 'AAAA1111']) {
    failures.push(await uniformFailure(joinCode.previewJoinCode(code, '203.0.113.9')));
    failures.push(await uniformFailure(joinCode.redeemJoinCode(code, '203.0.113.9')));
  }
  for (const f of failures) assert.deepEqual(f, failures[0]);
  assert.equal(failures[0].status, 404);
  assert.equal(failures[0].code, 'JOIN_CODE_INVALID');
  // Failures are audited without the attempted code.
  const failed = store.audit.filter((a) => a.action.endsWith('_failed'));
  assert.equal(failed.length, failures.length);
  assert.ok(!JSON.stringify(failed).includes('ZZZZ9999'));
});

test('join-code schema/migrate wiring: table, unique hash, reset list', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const schema = fs.readFileSync(path.join(__dirname, '..', 'src', 'schema.sql'), 'utf8');
  assert.match(schema, /CREATE TABLE IF NOT EXISTS branch_join_codes/);
  assert.match(schema, /code_hash\s+CHAR\(64\)\s+NOT NULL/);
  assert.match(schema, /UNIQUE KEY uq_branch_join_codes_hash \(code_hash\)/);
  assert.match(schema, /payload_ciphertext MEDIUMTEXT/);
  const migrate = fs.readFileSync(path.join(__dirname, '..', 'src', 'migrate.js'), 'utf8');
  assert.match(migrate, /'branch_join_codes',/);
  const routes = fs.readFileSync(path.join(__dirname, '..', 'src', 'routes', 'hub.js'), 'utf8');
  assert.match(routes, /router\.post\('\/join-code'/);
  assert.match(routes, /router\.post\('\/join-code\/preview'/);
  assert.match(routes, /router\.post\('\/join-code\/redeem'/);
});

test('join-code ops: concurrent redeems — exactly one wins the payload', async () => {
  resetStore();
  await joinCode.createJoinCode(HQ, body(), null);
  const results = await Promise.allSettled([
    joinCode.redeemJoinCode('ABCD-EFGH', '203.0.113.1'),
    joinCode.redeemJoinCode('ABCDEFGH', '203.0.113.2'),
    joinCode.redeemJoinCode('abcd efgh', '203.0.113.3'),
  ]);
  const won = results.filter((r) => r.status === 'fulfilled');
  const lost = results.filter((r) => r.status === 'rejected');
  assert.equal(won.length, 1);
  assert.equal(won[0].value.payload_ciphertext, 'ciphertext-blob-xyz');
  assert.equal(lost.length, 2);
  for (const r of lost) assert.equal(r.reason.code, 'JOIN_CODE_INVALID');
  assert.equal(
    store.audit.filter((a) => a.action === 'hub.join_code.redeemed').length, 1
  );
});
