// Viewport screenshots (not element shots) so the sticky header is shown as a
// visitor sees it. Mobile 390 and desktop 1440.
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('D:/temo/temo-web/node_modules/playwright-core');

const BASE = process.argv[2] || 'http://127.0.0.1:3100';
const OUT = 'D:/temo/.local-run/landing/viewport';
const STOPS = [
  ['01-top', 0],
  ['02-facts', '#facts'],
  ['03-pain', '#pain'],
  ['04-modules', '#modules'],
  ['05-screens', '#screens'],
  ['06-why', '#why'],
  ['07-plans', '#plans'],
  ['08-how', '#how'],
  ['09-start', '#start'],
  ['10-faq', '#faq'],
];

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const browser = await chromium.launch({ channel: 'chrome' });
  for (const vp of [
    { name: 'm', width: 390, height: 844, scale: 2 },
    { name: 'd', width: 1440, height: 900, scale: 1 },
  ]) {
    const ctx = await browser.newContext({
      viewport: { width: vp.width, height: vp.height },
      deviceScaleFactor: vp.scale,
      locale: 'ar-EG',
    });
    const page = await ctx.newPage();
    await page.goto(BASE + '/', { waitUntil: 'networkidle' });
    await page.evaluate(() => {
      document.querySelectorAll('[data-reveal]').forEach((el) => el.classList.add('in'));
    });
    for (const [label, target] of STOPS) {
      if (target === 0) {
        await page.evaluate(() => window.scrollTo(0, 0));
      } else {
        await page.evaluate((sel) => {
          const el = document.querySelector(sel);
          const top = el.getBoundingClientRect().top + window.scrollY - 80;
          window.scrollTo(0, top);
        }, target);
      }
      await page.waitForTimeout(350);
      await page.screenshot({ path: path.join(OUT, `${vp.name}-${label}.png`) });
    }
    await ctx.close();
  }
  await browser.close();
  console.log('done');
})().catch((e) => {
  console.error('FAILED', e.message);
  process.exit(1);
});
