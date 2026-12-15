// Measures real contrast ratios from computed styles in the browser: the
// foreground colour against the nearest non-transparent ancestor background.
const { chromium } = require('D:/temo/temo-web/node_modules/playwright-core');

const BASE = process.argv[2] || 'http://127.0.0.1:3100';
const TARGETS = [
  ['hero h1', '.hero h1'],
  ['hero lede', '.hero .lede'],
  ['hero proof', '.hero-proof'],
  ['hero note', '.hero-note'],
  ['eyebrow', '.hero .eyebrow'],
  ['topbar text', '.topbar a'],
  ['fact number', '.fact strong'],
  ['fact label', '.fact span'],
  ['pain body', '.pain p'],
  ['module body', '.module-card p'],
  ['module title', '.module-card h3'],
  ['badge live', '.badge-live'],
  ['badge soon', '.badge-soon'],
  ['kicker', '.kicker'],
  ['section head p (light)', '#pain .section-head p'],
  ['screen caption', '.screen figcaption'],
  ['why body', '.why p'],
  ['plan body', '.plan li'],
  ['plan price', '.plan .price'],
  ['plan per', '.plan .per'],
  ['plan tag', '.plan .tag'],
  ['step body', '.step p'],
  ['step number', '.step .n'],
  ['addon amount', '.addon-strip .amount'],
  ['addon small', '.addon-strip small'],
  ['faq answer', '.faq p'],
  ['footer text', '.site-foot'],
  ['footer link', '.site-foot a'],
  ['form hint', '.field .hint'],
  ['form label', '.field label'],
  ['primary button', '.hero .btn'],
  ['ghost button', '.hero .btn-ghost'],
  ['header button', '.site-head .btn'],
  ['wa sticky', '.wa-sticky'],
  ['alert info', '.is-ink .alert-info'],
];

function parse(css) {
  const m = /rgba?\(([^)]+)\)/.exec(css || '');
  if (!m) return null;
  const p = m[1].split(/[,/ ]+/).filter(Boolean).map(Number);
  return { r: p[0], g: p[1], b: p[2], a: p.length > 3 ? p[3] : 1 };
}

function lum({ r, g, b }) {
  const f = (v) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
}

function over(fg, bg) {
  const a = fg.a === undefined ? 1 : fg.a;
  return {
    r: fg.r * a + bg.r * (1 - a),
    g: fg.g * a + bg.g * (1 - a),
    b: fg.b * a + bg.b * (1 - a),
    a: 1,
  };
}

function ratio(a, b) {
  const l1 = lum(a);
  const l2 = lum(b);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

(async () => {
  const browser = await chromium.launch({ channel: 'chrome' });
  const page = await (await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'ar-EG' })).newPage();
  await page.goto(BASE + '/', { waitUntil: 'networkidle' });
  await page.evaluate(() => document.querySelectorAll('[data-reveal]').forEach((el) => el.classList.add('in')));

  const rows = await page.evaluate((targets) => {
    const parse = (css) => {
      const m = /rgba?\(([^)]+)\)/.exec(css || '');
      if (!m) return null;
      const p = m[1].split(/[,/ ]+/).filter(Boolean).map(Number);
      return { r: p[0], g: p[1], b: p[2], a: p.length > 3 ? p[3] : 1 };
    };
    return targets.map(([label, sel]) => {
      const el = document.querySelector(sel);
      if (!el) return { label, sel, missing: true };
      const cs = getComputedStyle(el);
      const fg = parse(cs.color);
      let node = el;
      let bg = null;
      while (node && node !== document.documentElement) {
        const b = parse(getComputedStyle(node).backgroundColor);
        if (b && b.a > 0.95) {
          bg = b;
          break;
        }
        node = node.parentElement;
      }
      if (!bg) bg = { r: 255, g: 255, b: 255, a: 1 };
      return {
        label,
        fg: `${fg.r},${fg.g},${fg.b}`,
        bg: `${bg.r},${bg.g},${bg.b}`,
        size: parseFloat(cs.fontSize),
        weight: cs.fontWeight,
        fgRaw: fg,
        bgRaw: bg,
      };
    });
  }, TARGETS);

  let worst = { ratio: 99, label: '' };
  for (const r of rows) {
    if (r.missing) {
      console.log(`MISSING  ${r.label} (${r.sel})`);
      continue;
    }
    const fg = over(r.fgRaw, r.bgRaw);
    const cr = ratio(fg, r.bgRaw);
    const large = r.size >= 24 || (r.size >= 18.66 && Number(r.weight) >= 700);
    const need = large ? 3 : 4.5;
    const pass = cr >= need ? 'PASS' : 'FAIL';
    if (cr < worst.ratio) worst = { ratio: cr, label: r.label };
    console.log(
      `${pass}  ${cr.toFixed(2).padStart(5)}:1  need ${need}  ${String(r.size).padStart(5)}px  ${r.label}  (fg ${r.fg} on ${r.bg})`
    );
  }
  console.log(`\nworst: ${worst.label} at ${worst.ratio.toFixed(2)}:1`);
  await browser.close();
})().catch((e) => {
  console.error('FAILED', e.message);
  process.exit(1);
});
