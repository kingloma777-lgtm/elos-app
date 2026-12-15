// Captures the rebuilt landing page at 390 and 1440, per section, and reports
// measured facts (overflow, reveal counts, computed styles). No secrets.
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('D:/temo/temo-web/node_modules/playwright-core');

const BASE = process.argv[2] || 'http://127.0.0.1:3100';
const OUT = process.env.SHOTS_OUT || 'D:/temo/.local-run/landing';
const VIEWPORTS = [
  { name: 'mobile', width: 390, height: 844, scale: 2 },
  { name: 'desktop', width: 1440, height: 900, scale: 1 },
];
const SECTIONS = ['hero', 'facts', 'pain', 'modules', 'screens', 'why', 'plans', 'how', 'start', 'faq'];

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const browser = await chromium.launch({ channel: 'chrome' });
  const report = {};

  for (const vp of VIEWPORTS) {
    const ctx = await browser.newContext({
      viewport: { width: vp.width, height: vp.height },
      deviceScaleFactor: vp.scale,
      locale: 'ar-EG',
    });
    const page = await ctx.newPage();
    await page.goto(BASE + '/', { waitUntil: 'networkidle' });

    // Reveal everything so no capture catches a half-animated section.
    await page.evaluate(() => {
      document.querySelectorAll('[data-reveal]').forEach((el) => el.classList.add('in'));
    });
    await page.waitForTimeout(900);

    report[vp.name] = await page.evaluate(() => {
      const cs = (sel, prop) => {
        const el = document.querySelector(sel);
        return el ? getComputedStyle(el).getPropertyValue(prop).trim() : null;
      };
      return {
        scrollWidth: document.documentElement.scrollWidth,
        innerWidth: window.innerWidth,
        overflow: document.documentElement.scrollWidth > window.innerWidth + 1,
        jsAnim: document.documentElement.classList.contains('js-anim'),
        reveals: document.querySelectorAll('[data-reveal]').length,
        placeholders: document.querySelectorAll('.shot-ph').length,
        realImages: document.querySelectorAll('.shot-body img').length,
        heroH1: cs('.hero h1', 'font-size'),
        heroBg: cs('.hero', 'background-color'),
        h1Color: cs('.hero h1', 'color'),
        bodyBg: cs('body', 'background-color'),
        docHeight: document.documentElement.scrollHeight,
      };
    });

    await page.screenshot({ path: path.join(OUT, `${vp.name}-full.png`), fullPage: true });

    for (const id of SECTIONS) {
      const el = await page.$('#' + id);
      if (!el) continue;
      await el.screenshot({ path: path.join(OUT, `${vp.name}-${id}.png`) });
    }
    await ctx.close();
  }

  await browser.close();
  console.log(JSON.stringify(report, null, 2));
})().catch((e) => {
  console.error('FAILED', e.message);
  process.exit(1);
});
