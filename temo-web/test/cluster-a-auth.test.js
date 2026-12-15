'use strict';
// Cluster-A security regression tests. Isolated: db/config are stubbed via
// Module._load before the modules under test are required, so no network,
// no MySQL and no production config are touched.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const Module = require('node:module');

const dbCalls = [];
const dbStub = {
  q: async (sql, params) => {
    dbCalls.push({ sql, params });
    return { affectedRows: 1 };
  },
  one: async (sql, params) => {
    dbCalls.push({ sql, params });
    return dbStub.nextRow || null;
  },
  tx: async (fn) => fn(dbStub.conn),
  conn: {
    query: async (sql, params) => {
      dbCalls.push({ sql, params });
      if (/SELECT failures/.test(sql)) return [[{ failures: 2, updated_at: new Date() }]];
      return [{ affectedRows: 1 }];
    },
  },
};
const configStub = {
  secret: 'test-secret-at-least-32-characters-long',
  cronSecret: 'test-cron-secret-24-chars',
  env: 'test',
  publicUrl: 'https://example.test',
};

const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === './db' || request === '../db') return dbStub;
  if (request === './config' || request === '../config') return configStub;
  return originalLoad.apply(this, arguments);
};
const auth = require('../src/auth');
const throttle = require('../src/login-throttle');
Module._load = originalLoad;

test('parseCookies never throws on malformed %-encoding', () => {
  const out = auth.parseCookies('temo_sid=%E0%A4%A; other=ok');
  assert.equal(out.other, 'ok');
  assert.equal(typeof out.temo_sid, 'string');
});

test('password hash/verify roundtrip and wrong password', async () => {
  const hash = await auth.hashPassword('correct horse battery');
  assert.equal(await auth.verifyPassword('correct horse battery', hash), true);
  assert.equal(await auth.verifyPassword('wrong password', hash), false);
});

test('verifyPassword rejects hostile scrypt parameters quickly', async () => {
  const salt = crypto.randomBytes(16).toString('base64');
  const hash = crypto.randomBytes(64).toString('base64');
  const hostile = ['scrypt', 2 ** 30, 8, 1, salt, hash].join('$');
  const started = Date.now();
  assert.equal(await auth.verifyPassword('whatever123', hostile), false);
  assert.ok(Date.now() - started < 1000, 'must not attempt the huge scrypt');
});

test('verifyPasswordOrDummy returns false for unknown account', async () => {
  assert.equal(await auth.verifyPasswordOrDummy('whatever123', null), false);
});

test('createSession stores only the token hash, cookie gets the raw token', async () => {
  dbCalls.length = 0;
  let cookieValue = null;
  const res = {
    cookie: (name, value) => {
      cookieValue = value;
    },
  };
  const req = { ip: '127.0.0.1', get: () => 'test-agent' };
  const token = await auth.createSession(res, 'operator', 7, req);
  assert.equal(cookieValue, token);
  const insert = dbCalls.find((c) => /INSERT INTO sessions/.test(c.sql));
  assert.ok(insert);
  assert.notEqual(insert.params[0], token, 'raw token must not be stored');
  assert.equal(insert.params[0], auth.sessionTokenHash(token));
  assert.match(insert.params[0], /^[0-9a-f]{64}$/);
});

test('getSession looks up by hash', async () => {
  dbCalls.length = 0;
  dbStub.nextRow = {
    token: 'x',
    actor_type: 'merchant',
    actor_id: 3,
    expires_at: new Date(Date.now() + 60000),
  };
  const raw = crypto.randomBytes(32).toString('base64url');
  const row = await auth.getSession({ headers: { cookie: 'temo_sid=' + raw } });
  assert.ok(row);
  assert.equal(dbCalls[0].params[0], auth.sessionTokenHash(raw));
  dbStub.nextRow = null;
});

test('requireRole blocks support, allows owner', () => {
  const gate = auth.requireRole('owner');
  let status = null;
  const res = {
    status: (code) => {
      status = code;
      return { render: () => {} };
    },
    redirect: () => {},
  };
  let nexted = false;
  gate({ operator: { role: 'support' }, originalUrl: '/op/accounts' }, res, () => {
    nexted = true;
  });
  assert.equal(status, 403);
  assert.equal(nexted, false);
  gate({ operator: { role: 'owner' }, originalUrl: '/op' }, res, () => {
    nexted = true;
  });
  assert.equal(nexted, true);
});

test('throttle.fail increments under a row lock', async () => {
  dbCalls.length = 0;
  const out = await throttle.fail('user:someone', 3);
  assert.equal(out.failures, 3);
  assert.equal(out.locked, true);
  assert.ok(dbCalls.some((c) => /FOR UPDATE/.test(c.sql)));
});

test('throttle.forgive does not clear the IP bucket', async () => {
  dbCalls.length = 0;
  await throttle.forgive({ username: 'Owner', ip: '203.0.113.9' });
  const buckets = dbCalls.map((c) => c.params && c.params[0]);
  assert.deepEqual(buckets, ['user:owner']);
});

test('config fails closed without secrets outside development/test', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'temo-config-'));
  fs.mkdirSync(path.join(tmp, 'src'));
  fs.mkdirSync(path.join(tmp, 'config'));
  fs.copyFileSync(path.join(__dirname, '..', 'src', 'config.js'), path.join(tmp, 'src', 'config.js'));
  fs.writeFileSync(path.join(tmp, 'config', 'prices.json'), '{"refund_window_days":14,"grace_days":7}');
  fs.writeFileSync(path.join(tmp, 'package.json'), '{"version":"0.0.0-test"}');
  const load = "require(process.argv[1] + '/src/config.js'); console.log('loaded')";
  // production, no secrets -> must throw
  assert.throws(() =>
    execFileSync(process.execPath, ['-e', load, tmp], {
      env: { PATH: process.env.PATH, NODE_ENV: 'production' },
      stdio: 'pipe',
    })
  );
  // unset NODE_ENV, no secrets -> must also throw (not silently dev)
  assert.throws(() =>
    execFileSync(process.execPath, ['-e', load, tmp], {
      env: { PATH: process.env.PATH },
      stdio: 'pipe',
    })
  );
  // production with real secrets + full prod env (union of A/B/C config checks) -> loads
  const ok = execFileSync(process.execPath, ['-e', load, tmp], {
    env: {
      PATH: process.env.PATH,
      NODE_ENV: 'production',
      APP_SECRET: crypto.randomBytes(32).toString('hex'),
      CRON_SECRET: crypto.randomBytes(24).toString('hex'),
      DB_USER: 'temo_app', DB_NAME: 'temo', DB_PASSWORD: 'test-only',
      PUBLIC_URL: 'https://example.test',
    },
    encoding: 'utf8',
  });
  assert.match(ok, /loaded/);
  fs.rmSync(tmp, { recursive: true, force: true });
});
