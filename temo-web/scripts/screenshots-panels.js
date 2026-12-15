#!/usr/bin/env node
'use strict';
// Screenshots of the two panels, signed in for real. Development tool.
//   node scripts/seed-demo.js && node scripts/screenshots-panels.js
const path = require('node:path');
const { chromium } = require('playwright-core');
const db = require('../src/db');
const { startServer, createClient, csrfFrom } = require('./lib/session');
const { ensureOperator } = require('./lib/seed');

(async () => {
  const out = path.join(__dirname, '..', 'docs', 'screenshots');
  const operator = await ensureOperator();
  const account = await db.one("SELECT id, whatsapp FROM accounts WHERE shop_name = 'كافيه النخلة' ORDER BY id LIMIT 1");
  if (!account) throw new Error('run scripts/seed-demo.js first');

  await db.q('DELETE FROM rate_limits'); // the login limiter is 10/5min per IP
  const { url, close } = await startServer();

  const c = createClient(url);
  await c.request('/op/login', {
    method: 'POST',
    form: { username: operator.username, password: operator.password },
  });
  const opCookie = c.jar.get('temo_sid');
  const csrf = csrfFrom((await c.request('/op/accounts/new')).text);

  const code = /class="mono">([A-F0-9]{8})</.exec(
    (await c.request(`/op/accounts/${account.id}/code`, { method: 'POST', form: { _csrf: csrf } })).text
  )[1];

  const m = createClient(url);
  await m.request('/m/first', { method: 'POST', form: { whatsapp: account.whatsapp, code } });
  const pwCsrf = csrfFrom((await m.request('/m/password')).text);
  await m.request('/m/password', {
    method: 'POST',
    form: { _csrf: pwCsrf, password: 'MerchantPass!2026', confirm: 'MerchantPass!2026' },
  });
  const mCookie = m.jar.get('temo_sid');

  const browser = await chromium.launch({ channel: 'chrome' });
  try {
    const shot = async (cookie, route, file) => {
      const ctx = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
      await ctx.addCookies([{ name: 'temo_sid', value: cookie, domain: '127.0.0.1', path: '/' }]);
      const page = await ctx.newPage();
      await page.goto(url + route, { waitUntil: 'networkidle' });
      await page.screenshot({ path: path.join(out, file), fullPage: true });
      await ctx.close();
      console.log('wrote', file);
    };
    await shot(opCookie, '/op', 'op-accounts.png');
    await shot(opCookie, `/op/accounts/${account.id}`, 'op-account.png');
    await shot(mCookie, '/m', 'merchant-home.png');
  } finally {
    await browser.close();
    await close();
    await db.pool.end();
  }
})().catch(async (err) => {
  console.error('panel screenshots failed:', err.message);
  process.exit(1);
});
