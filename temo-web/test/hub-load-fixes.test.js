'use strict';
process.env.NODE_ENV = process.env.NODE_ENV || 'test';
/* Hub load fixes: combined rate-limit check, pool-overload mapping,
   DB_POOL ceiling. No real DB: db is stubbed before src modules load. */
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('node:crypto');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const Module = require('node:module');

const queries = [];
let rowsFor = () => [];
const stubDb = {
  pool: { query: async () => [[], []], getConnection: async () => ({}), end: async () => {} },
  q: async (sql, params) => { queries.push({ sql, params }); return rowsFor(sql, params); },
  one: async (sql, params) => { const r = await stubDb.q(sql, params); return r[0] || null; },
  all: async (sql, params) => stubDb.q(sql, params),
  tx: async (fn) => fn({ query: async () => [[], []] }),
  ping: async () => true,
};
const origLoad = Module._load;
Module._load = function (request, ...rest) {
  if (request === './db' || request === '../db') return stubDb;
  if (request === 'mysql2/promise') {
    return { createPool: () => stubDb.pool };
  }
  return origLoad.call(this, request, ...rest);
};
const ratelimit = require('../src/ratelimit');
const dbReal = require('../src/db');
Module._load = origLoad;

const hash = (s) => crypto.createHash('sha256').update(s).digest('hex');

test('ratelimit.check: ip+key is one upsert + one read, both counted', async () => {
  queries.length = 0;
  rowsFor = (sql) => (sql.startsWith('SELECT')
    ? [
      { bucket: hash('ip:api:1.2.3.4'), hits: 3, window_start: new Date() },
      { bucket: hash('key:k:TMO-X'), hits: 31, window_start: new Date() },
    ]
    : []);
  const out = await ratelimit.check({
    ip: 'api:1.2.3.4', key: 'k:TMO-X', ipLimit: 120, keyLimit: 30, windowSeconds: 60,
  });
  assert.strictEqual(queries.length, 2);
  assert.match(queries[0].sql, /VALUES \(\?, UTC_TIMESTAMP\(\), 1\), \(\?, UTC_TIMESTAMP\(\), 1\)/);
  assert.match(queries[1].sql, /WHERE bucket IN \(\?, \?\)/);
  assert.strictEqual(out.results.ip.hits, 3);
  assert.strictEqual(out.results.ip.allowed, true);
  assert.strictEqual(out.results.key.hits, 31);
  assert.strictEqual(out.allowed, false);
  assert.strictEqual(out.blockedBy, 'key');
  assert.ok(out.retryAfter > 0 && out.retryAfter <= 60);
  // Buckets are hashes, never the raw key/IP.
  const params = queries.flatMap((q) => q.params.map(String));
  assert.ok(!params.join(' ').includes('TMO-X'));
  assert.ok(!params.join(' ').includes('1.2.3.4'));
});

test('ratelimit.check: single bucket still uses hit()', async () => {
  queries.length = 0;
  rowsFor = (sql) => (sql.startsWith('SELECT') ? [{ hits: 1, window_start: new Date() }] : []);
  const out = await ratelimit.check({ ip: 'api:5.6.7.8', ipLimit: 120, windowSeconds: 60 });
  assert.strictEqual(queries.length, 2);
  assert.strictEqual(out.allowed, true);
  assert.strictEqual(out.results.key, undefined);
});

test('db.mapPoolError: queue limit becomes retryable 503 OVERLOADED', () => {
  const mapped = dbReal.mapPoolError(new Error('Queue limit reached.'));
  assert.strictEqual(mapped.status, 503);
  assert.strictEqual(mapped.code, 'OVERLOADED');
  assert.strictEqual(mapped.retryable, true);
  const other = new Error('connect ECONNREFUSED');
  assert.strictEqual(dbReal.mapPoolError(other), other);
});

test('config: DB_POOL accepts 50 for a dedicated hub, rejects absurd values', () => {
  const run = (pool) => execFileSync(process.execPath, [
    '-e',
    "console.log(require('./src/config').db.connectionLimit)",
  ], {
    cwd: path.join(__dirname, '..'),
    env: { ...process.env, NODE_ENV: 'test', DB_POOL: String(pool) },
    encoding: 'utf8',
  }).trim();
  assert.strictEqual(run(50), '50');
  assert.strictEqual(run(5000), '5'); // out of range falls back to the safe default
  assert.strictEqual(run(''), '5');
});
