'use strict';
/* Adversarial DB-free probes (whole-system quality pass). */
process.env.NODE_ENV = 'test';
const test = require('node:test');
const assert = require('node:assert');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

function configWith(env) {
  const out = execFileSync(process.execPath, ['-e',
    "const c=require('./src/config');console.log(JSON.stringify({tp:c.trustProxy,port:c.port}))"],
    { cwd: path.join(__dirname, '..'), env: { ...process.env, NODE_ENV: 'test', ...env }, encoding: 'utf8' });
  return JSON.parse(out.trim());
}

test('Q web config: trust-proxy hop count capped, true refused', () => {
  assert.strictEqual(configWith({ TRUST_PROXY: '999999' }).tp, 3);
  assert.strictEqual(configWith({ TRUST_PROXY: 'true' }).tp, 'loopback');
  assert.strictEqual(configWith({ TRUST_PROXY: '2' }).tp, 2);
  assert.strictEqual(configWith({ TRUST_PROXY: 'false' }).tp, false);
  assert.strictEqual(configWith({ PORT: '99999' }).port, 3000);
});

test('Q web config: production boot fails closed without secrets', () => {
  assert.throws(() => execFileSync(process.execPath, ['-e', "require('./src/config')"],
    { cwd: path.join(__dirname, '..'), env: { PATH: process.env.PATH, NODE_ENV: 'production' }, encoding: 'utf8', stdio: 'pipe' }));
});

test('Q web uploads: extension traversal / oversize / non-buffer rejected', () => {
  process.env.UPLOADS_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'temo-up-'));
  delete require.cache[require.resolve('../src/uploads')];
  const uploads = require('../src/uploads');
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47]);
  assert.throws(() => uploads.save(png, '../../evil.php'));
  assert.throws(() => uploads.save(png, 'php'));
  assert.throws(() => uploads.save('not-a-buffer', 'png'));
  assert.throws(() => uploads.save(Buffer.alloc(uploads.MAX_BYTES + 1), 'png'));
  assert.throws(() => uploads.save(Buffer.alloc(0), 'png'));
  assert.match(uploads.save(png, 'png'), /^\/assets\/uploads\/[a-f0-9]{16}\.png$/);
});

test('Q web multipart/auth/totp hostile inputs fail closed', async () => {
  const { sniff, parse, boundaryOf } = require('../src/multipart');
  assert.strictEqual(sniff(Buffer.from('<?php evil')), null);
  assert.strictEqual(sniff(Buffer.from([0xff, 0xd8, 0xff, 0x00])), 'jpg');
  assert.strictEqual(sniff('string'), null);
  assert.strictEqual(boundaryOf('text/plain'), null);
  const auth = require('../src/auth');
  assert.strictEqual(await auth.verifyPassword('x', 'not-a-hash'), false);
  assert.strictEqual(await auth.verifyPassword('x'.repeat(100000), await auth.hashPassword('correct-1')), false);
  assert.strictEqual(auth.checkCsrf({ body: {}, get: () => '' }, { token: 'token' }), false);
  const cookies = auth.parseCookies('a=1; __proto__=polluted; a=2');
  assert.strictEqual({}.polluted, undefined);
  void cookies;
  const totp = require('../src/totp');
  const secret = totp.generateSecret();
  const code = totp.totp(secret, Date.now());
  assert.strictEqual(typeof totp.verifyTotp(secret, code, Date.now()), 'number');
  assert.strictEqual(totp.verifyTotp(secret, 'abcdef', Date.now()), null);
  assert.strictEqual(totp.verifyTotp(secret, code, Date.now() + 10 * 60 * 1000), null);
  void parse;
});
