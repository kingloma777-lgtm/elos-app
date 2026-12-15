#!/usr/bin/env node
'use strict';
// Screenshots the landing page in a real browser, to prove the Arabic RTL
// rendering rather than assert it. Run with `npm run shot`.
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright-core');
const { startServer } = require('./lib/session');
const db = require('../src/db');

(async () => {
  const outDir = path.join(__dirname, '..', 'docs', 'screenshots');
  fs.mkdirSync(outDir, { recursive: true });

  const { url, close } = await startServer();
  const browser = await chromium.launch({ channel: 'chrome' });
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    await page.goto(url + '/', { waitUntil: 'networkidle' });

    const meta = await page.evaluate(() => ({
      dir: document.documentElement.getAttribute('dir'),
      lang: document.documentElement.getAttribute('lang'),
      title: document.title,
      h1: document.querySelector('h1')?.textContent?.trim(),
      width: document.documentElement.scrollWidth,
      overflow: document.documentElement.scrollWidth > window.innerWidth + 1,
      plans: document.querySelectorAll('.plan').length,
      rtlDirection: getComputedStyle(document.body).direction,
      headingAlign: getComputedStyle(document.querySelector('h1')).textAlign,
    }));

    console.log(JSON.stringify(meta, null, 2));
    if (meta.dir !== 'rtl' || meta.rtlDirection !== 'rtl') throw new Error('page is not RTL');
    if (meta.overflow) throw new Error('horizontal overflow at 1280px');

    await page.screenshot({
      path: path.join(outDir, 'landing-rtl.png'),
      fullPage: true,
    });
    console.log('wrote docs/screenshots/landing-rtl.png');

    const mobile = await browser.newPage({ viewport: { width: 390, height: 844 } });
    await mobile.goto(url + '/', { waitUntil: 'networkidle' });
    const mobileOverflow = await mobile.evaluate(
      () => document.documentElement.scrollWidth > window.innerWidth + 1
    );
    await mobile.screenshot({ path: path.join(outDir, 'landing-rtl-mobile.png'), fullPage: true });
    console.log('mobile overflow:', mobileOverflow);
    console.log('wrote docs/screenshots/landing-rtl-mobile.png');
  } finally {
    await browser.close();
    await close();
    await db.pool.end();
  }
})().catch(async (err) => {
  console.error('screenshot failed:', err.message);
  process.exit(1);
});
