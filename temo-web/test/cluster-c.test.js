'use strict';
// Must precede any src require: config fails closed outside dev/test, and
// without this the whole file died at load and its tests silently never ran.
process.env.NODE_ENV = process.env.NODE_ENV || 'test';
// Cluster-C regressions: pure/unit where possible (no DB writes).
const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const path = require('node:path');
const Module = require('node:module');
// Hermetic: site-content -> db -> mysql2. Stub the driver (no DB is touched
// by these tests) so the file runs without node_modules installed.
const origLoad = Module._load;
Module._load = function (request, ...rest) {
  if (request === 'mysql2/promise') {
    return { createPool: () => ({ query: async () => [[], []], getConnection: async () => ({ query: async () => [[], []], release() {} }), end: async () => {} }) };
  }
  return origLoad.call(this, request, ...rest);
};
const siteContent = require('../src/site-content');

test('C1 applyFacts resolves {days} in every field, not a subset', () => {
  const c = siteContent.defaults();
  c.why[0].body = 'تجربة {days} أيام';
  c.faq[0].q = 'التجربة {days}؟';
  c.prices.trial.features = ['{days} أيام'];
  const out = siteContent.applyFacts(c, { days: 7, screens: 32, live: 5, arabicDigits: String });
  assert.ok(!JSON.stringify(out).includes('{days}'));
});

test('C2 editor cannot author a javascript: topbar href', () => {
  const c = siteContent.normalise({ topbar: { text: 'x', href: 'javascript:alert(1)' } });
  assert.equal(c.topbar.href, '#plans');
  const ok = siteContent.normalise({ topbar: { text: 'x', href: '#faq' } });
  assert.equal(ok.topbar.href, '#faq');
});

test('C3 production boot fails closed without real secrets', () => {
  const root = path.join(__dirname, '..');
  assert.throws(
    () => execFileSync(process.execPath, ['-e', "require('./src/config')"], {
      cwd: root,
      env: { ...process.env, NODE_ENV: 'production', APP_SECRET: '', CRON_SECRET: '', DB_PASSWORD: '', PUBLIC_URL: '' },
      stdio: 'pipe',
    }),
    /refusing to boot/
  );
});
