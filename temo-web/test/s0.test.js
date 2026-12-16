'use strict';
// S0 — the stack is proven before any feature is built.
const test = require('node:test');
const assert = require('node:assert/strict');
const h = require('./helpers');
const jobs = require('../src/jobs');
const config = require('../src/config');

test.before(async () => {
  await h.freshDb();
});
test.after(async () => {
  await h.close();
});

test('S0.1 /health answers ok with a version and a real database query', async () => {
  await h.withServer(async (base) => {
    const res = await fetch(base + '/health');
    const body = await res.json();
    assert.equal(res.status, 200);
    assert.equal(body.ok, true);
    assert.equal(body.db, true);
    assert.equal(body.version, config.version);
    assert.match(body.time, /^\d{4}-\d{2}-\d{2}T/);
    assert.ok(body.query_ms >= 0);
  });
});

test('S0.2 /health reports db:false (503) when the database is unreachable', async () => {
  // Point the pool at a closed port for the length of one request.
  const original = h.db.one;
  h.db.one = async () => {
    throw new Error('connect ECONNREFUSED');
  };
  try {
    await h.withServer(async (base) => {
      const res = await fetch(base + '/health');
      const body = await res.json();
      assert.equal(res.status, 503);
      assert.equal(body.ok, false);
      assert.equal(body.db, false);
      assert.equal(body.error, 'db_unavailable'); // sanitised: never leak DB error text
    });
  } finally {
    h.db.one = original;
  }
});

test('S0.3 operator passwords are scrypt hashes, never plaintext', async () => {
  const op = await h.createOperator('hash-check', 'PlainTextNever!9');
  const row = await h.db.one('SELECT pass_hash FROM operators WHERE id = ?', [op.id]);

  assert.match(row.pass_hash, /^scrypt\$16384\$8\$1\$[A-Za-z0-9+/=]+\$[A-Za-z0-9+/=]+$/);
  assert.ok(!row.pass_hash.includes('PlainTextNever!9'), 'hash must not contain the password');

  assert.equal(await h.auth.verifyPassword('PlainTextNever!9', row.pass_hash), true);
  assert.equal(await h.auth.verifyPassword('PlainTextNever!8', row.pass_hash), false);

  // Two hashes of the same password differ: the salt is doing its job.
  const second = await h.auth.hashPassword('PlainTextNever!9');
  assert.notEqual(second, row.pass_hash);
});

test('S0.4 the cron tick writes a row, which is the proof cron works', async () => {
  const before = await h.db.one('SELECT COUNT(*) AS n FROM cron_runs');
  const result = await jobs.tick('test');

  assert.ok(result.run_id > 0);
  const after = await h.db.one('SELECT COUNT(*) AS n FROM cron_runs');
  assert.equal(Number(after.n), Number(before.n) + 1);

  const row = await h.db.one('SELECT job, ran_at, detail FROM cron_runs WHERE id = ?', [result.run_id]);
  assert.equal(row.job, 'tick');
  assert.ok(new Date(row.ran_at) <= new Date());
  assert.equal(row.detail.source, 'test');
});

test('S0.5 the cron tick expires lapsed licences without touching valid ones', async () => {
  const accountId = await h.seedAccount({
    shopName: 'كرون',
    branches: [
      { name: 'منتهي', expiresInDays: -1 },
      { name: 'ساري', expiresInDays: 30 },
    ],
  });
  const before = await h.db.all(
    'SELECT b.name, l.status FROM licences l JOIN branches b ON b.id = l.branch_id WHERE b.account_id = ? ORDER BY b.id',
    [accountId]
  );
  assert.deepEqual(
    before.map((r) => r.status),
    ['active', 'active']
  );

  await jobs.tick('test');

  const after = await h.db.all(
    'SELECT b.name, l.status FROM licences l JOIN branches b ON b.id = l.branch_id WHERE b.account_id = ? ORDER BY b.id',
    [accountId]
  );
  assert.deepEqual(
    after.map((r) => r.status),
    ['expired', 'active']
  );
});

test('S0.6 the cron endpoint refuses a wrong secret and accepts the right one', async () => {
  await h.withServer(async (base) => {
    const denied = await fetch(base + '/cron/tick', { method: 'POST', headers: { 'x-cron-secret': 'wrong' } });
    assert.equal(denied.status, 403);
    const getTick = await fetch(base + '/cron/tick', { headers: { 'x-cron-secret': config.cronSecret } });
    assert.equal(getTick.status, 404, 'cron tick is POST-only; no secret in URLs/logs');

    const ok = await fetch(base + '/cron/tick', {
      method: 'POST',
      headers: { 'x-cron-secret': config.cronSecret },
    });
    const body = await ok.json();
    assert.equal(ok.status, 200);
    assert.equal(body.ok, true);
    assert.ok(body.run_id > 0);
  });
});
