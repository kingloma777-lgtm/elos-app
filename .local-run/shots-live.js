// Live captures: 390 and 1440, full page plus the hero viewport.
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('D:/temo/temo-web/node_modules/playwright-core');

const BASE = process.argv[2] || 'https://inseka.net';
const OUT = 'D:/temo/.local-run/landing/live';

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const browser = await chromium.launch({ channel: 'chrome' });
  const report = {};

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
    await page.waitForTimeout(800);

    report[vp.name] = await page.evaluate(() => ({
      overflow: document.documentElement.scrollWidth > window.innerWidth + 1,
      placeholders: document.querySelectorAll('.shot-ph').length,
      images: document.querySelectorAll('.shot-body img').length,
      jsAnim: document.documentElement.classList.contains('js-anim'),
      title: document.title,
      h1: (document.querySelector('h1') || {}).textContent,
    }));

    await page.screenshot({ path: path.join(OUT, `${vp.name}-top.png`) });
    await page.screenshot({ path: path.join(OUT, `${vp.name}-full.png`), fullPage: true });

    for (const id of ['pain', 'modules', 'screens', 'plans', 'start']) {
      const el = await page.$('#' + id);
      if (!el) continue;
      await el.screenshot({ path: path.join(OUT, `${vp.name}-${id}.png`) }).catch(() => {});
    }
    await ctx.close();
  }

  await browser.close();
  console.log(JSON.stringify(report, null, 2));
})().catch((e) => {
  console.error('FAILED', e.message);
  process.exit(1);
});
