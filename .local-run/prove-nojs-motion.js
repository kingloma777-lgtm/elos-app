// Proves the two promises made in landing.css: the page is complete with
// JavaScript off, and reduced-motion gets a still, finished page.
const { chromium } = require('D:/temo/temo-web/node_modules/playwright-core');

const BASE = process.argv[2] || 'http://127.0.0.1:3100';
const OUT = 'D:/temo/.local-run/landing';

async function audit(page) {
  return page.evaluate(() => {
      const all = Array.from(document.querySelectorAll('[data-reveal]'));
      const hidden = all.filter((el) => {
        const cs = getComputedStyle(el);
        return parseFloat(cs.opacity) < 0.99 || cs.visibility === 'hidden';
      });
      const heroKids = Array.from(document.querySelectorAll('.hero-copy > *'));
      const heroHidden = heroKids.filter((el) => parseFloat(getComputedStyle(el).opacity) < 0.99);
      const frame = document.querySelector('.hero-frame');
      return {
        reveals: all.length,
        hiddenReveals: hidden.length,
        hiddenSelectors: hidden.slice(0, 5).map((el) => el.className || el.tagName),
        heroKids: heroKids.length,
        heroHidden: heroHidden.length,
        frameOpacity: frame ? getComputedStyle(frame).opacity : null,
        frameTransform: frame ? getComputedStyle(frame).transform : null,
        jsAnim: document.documentElement.classList.contains('js-anim'),
        scrollWidth: document.documentElement.scrollWidth,
        innerWidth: window.innerWidth,
      };
  });
}

(async () => {
  const browser = await chromium.launch({ channel: 'chrome' });
  const report = {};

  // 1. JavaScript off.
  {
    const ctx = await browser.newContext({
      viewport: { width: 390, height: 844 },
      deviceScaleFactor: 2,
      javaScriptEnabled: false,
      locale: 'ar-EG',
    });
    const page = await ctx.newPage();
    await page.goto(BASE + '/', { waitUntil: 'load' });
    await page.waitForTimeout(1800); // let the CSS-only entrance finish
    report.noJs = await audit(page);
    await page.screenshot({ path: `${OUT}/nojs-mobile-top.png` });
    await page.screenshot({ path: `${OUT}/nojs-mobile-full.png`, fullPage: true });
    await ctx.close();
  }

  // 2. Reduced motion, JavaScript on.
  {
    const ctx = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      reducedMotion: 'reduce',
      locale: 'ar-EG',
    });
    const page = await ctx.newPage();
    await page.goto(BASE + '/', { waitUntil: 'networkidle' });
    await page.waitForTimeout(400);
    report.reducedMotion = await audit(page);
    await page.screenshot({ path: `${OUT}/reduced-motion-desktop.png` });
    await ctx.close();
  }

  // 3. Normal load, first paint state (animations running).
  {
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'ar-EG' });
    const page = await ctx.newPage();
    await page.goto(BASE + '/', { waitUntil: 'networkidle' });
    report.normal = await audit(page);
    await ctx.close();
  }

  await browser.close();
  console.log(JSON.stringify(report, null, 2));
})().catch((e) => {
  console.error('FAILED', e.message);
  process.exit(1);
});
