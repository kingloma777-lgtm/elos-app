'use strict';
// Read-only check: does the live operator panel reach every screen from its own
// sidebar? Logs in, walks the pages, and screenshots /op and /op/content.
const fs = require('node:fs');
const { chromium } = require('D:/temo/temo-web/node_modules/playwright-core');

const BASE = 'https://inseka.net';
const OUT = 'D:/temo/.local-run/landing/live';
const PASS = fs.readFileSync('D:/temo/.local-run/operator-live.pass', 'utf8').trim();

const NAV = [
  '/op',
  '/op/leads',
  '/op/content',
  '/op/releases',
  '/op/diagnostics',
  '/op/password',
  '/op/totp',
];

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const browser = await chromium.launch({ channel: 'chrome' });
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 860 }, locale: 'ar-EG' });
  const page = await ctx.newPage();

  await page.goto(BASE + '/op/login', { waitUntil: 'domcontentloaded' });
  await page.fill('input[name="username"]', 'owner');
  await page.fill('input[name="password"]', PASS);
  await Promise.all([page.waitForNavigation({ waitUntil: 'networkidle' }), page.click('button[type="submit"]')]);

  const rows = [];
  for (const path of NAV) {
    const res = await page.goto(BASE + path, { waitUntil: 'networkidle' });
    const info = await page.evaluate(() => ({
      title: document.title,
      h1: document.querySelector('h1')?.textContent?.trim() || null,
      nav: [...document.querySelectorAll('.panel-nav a')].map((a) => a.getAttribute('href')),
      active: document.querySelector('.panel-nav a.is-active')?.getAttribute('href') || null,
      css: [...document.querySelectorAll('link[rel=stylesheet]')].map((l) => l.getAttribute('href')),
    }));
    rows.push({ path, status: res.status(), ...info });
  }

  for (const [path, file] of [
    ['/op', 'op-accounts.png'],
    ['/op/content', 'op-content.png'],
  ]) {
    await page.goto(BASE + path, { waitUntil: 'networkidle' });
    await page.screenshot({ path: `${OUT}/${file}`, fullPage: false });
  }

  const expected = JSON.stringify(NAV);
  for (const r of rows) {
    const same = JSON.stringify(r.nav) === expected;
    console.log(
      `${r.status} ${r.path.padEnd(16)} active=${String(r.active).padEnd(14)} nav=${r.nav.length} ${same ? 'complete' : 'MISSING ' + JSON.stringify(r.nav)}`
    );
  }
  console.log('css:', rows[0].css.join(' '));
  await browser.close();
})().catch((e) => {
  console.error('FAILED', e.message);
  process.exit(1);
});
