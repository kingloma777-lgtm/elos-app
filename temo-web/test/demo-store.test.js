'use strict';
// Demo store tests: no DB, no server. Renders demo-store.ejs with fixture
// products shaped like routes/public.js, and string-asserts the route and CSS
// for the guarantees a fixture cannot prove (no storage, no inline script,
// sample data labelled as such everywhere).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ejs = require('ejs');

const ROOT = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');

function fixtureVars(extra = {}) {
  const products = [
    {
      id: 'galaxy-a55', cat: 'phones', catLabel: 'موبيلات', brand: 'سامسونج',
      name: 'Samsung Galaxy A55', spec: '256 جيجا · رام 8 · 5G',
      priceLabel: '18,999', oldPriceLabel: '20,999', stock: 'in',
      stockLabel: 'متوفر (عيّنة)', hue: 1, priceRankAsc: 3, priceRankDesc: 1,
      demoRef: 'DEMO-GALAXY-A55',
    },
    {
      id: 'charger-25w', cat: 'accessories', catLabel: 'إكسسوارات', brand: 'إكسسوار',
      name: 'شاحن سريع 25 واط', spec: 'USB-C · كابل مضفّر متر',
      priceLabel: '499', oldPriceLabel: null, stock: 'low',
      stockLabel: 'كمية محدودة (عيّنة)', hue: 3, priceRankAsc: 1, priceRankDesc: 3,
      demoRef: 'DEMO-CHARGER-25W',
    },
    {
      id: 'honor-x9b', cat: 'phones', catLabel: 'موبيلات', brand: 'هونر',
      name: 'HONOR X9b', spec: '256 جيجا · رام 12 · 5G',
      priceLabel: '13,999', oldPriceLabel: '15,499', stock: 'out',
      stockLabel: 'غير متوفر حاليًا (عيّنة)', hue: 5, priceRankAsc: 2, priceRankDesc: 2,
      demoRef: 'DEMO-HONOR-X9B',
    },
  ];
  return {
    page: 'demo-store',
    products,
    categories: [
      { key: 'phones', label: 'موبيلات' },
      { key: 'accessories', label: 'إكسسوارات' },
      { key: 'audio', label: 'صوتيات' },
    ],
    counts: { phones: 2, accessories: 1, audio: 0 },
    total: products.length,
    catalogueTotal: 12,
    q: '',
    currency: 'ج.م',
    assetUrl: (f) => '/assets/' + f,
    ...extra,
  };
}

const render = (vars) =>
  ejs.renderFile(path.join(ROOT, 'src', 'views', 'demo-store.ejs'), vars);

test('demo store renders Arabic RTL, labelled demo everywhere, sample prices/stock', async () => {
  const html = await render(fixtureVars());
  assert.match(html, /<html lang="ar" dir="rtl">/);
  assert.ok(html.includes('/assets/demo-store.css'), 'demo stylesheet linked');
  assert.ok((html.match(/متجر تجريبي/g) || []).length >= 8, 'demo label repeated across the page');
  assert.ok(html.includes('عيّنة للعرض'), 'sample-data disclaimer');
  assert.ok(html.includes('18,999') && html.includes('ج.م'), 'EGP sample price');
  assert.ok(html.includes('سعر عيّنة'), 'price labelled sample');
  for (const badge of ['متوفر (عيّنة)', 'كمية محدودة (عيّنة)', 'غير متوفر حاليًا (عيّنة)']) {
    assert.ok(html.includes(badge), 'stock badge: ' + badge);
  }
  assert.ok(html.includes('name="robots" content="noindex, nofollow"'), 'sample prices not indexed');
});

test('search/filter/sort controls and reservation flow store and send nothing', async () => {
  const html = await render(fixtureVars());
  // Search is a stateless GET back to the same page; filters/sort are CSS radios.
  assert.ok(html.includes('method="get" action="/demo-store"'));
  for (const id of ['ds-cat-all', 'ds-cat-phones', 'ds-avail', 'ds-sort-asc', 'ds-sort-desc']) {
    assert.ok(html.includes('id="' + id + '"'), 'control: ' + id);
  }
  // Reservation: name + Egyptian mobile, clearly demo, confirmation in-page.
  assert.ok(html.includes('احجز تجريبيًا'));
  assert.ok(html.includes('pattern="01[0125][0-9]{8}"'), 'Egyptian mobile pattern');
  assert.ok(html.includes('مفيش حاجة هتتبعت أو تتخزّن'), 'nothing sent or stored, said out loud');
  assert.ok(html.includes('تم الحجز التجريبي بنجاح'), 'demo confirmation');
  assert.ok(html.includes('DEMO-GALAXY-A55'), 'sample reference, labelled DEMO');
  // No form posts anywhere and reservation inputs carry no name, so even a
  // stray submit cannot carry personal data into a URL or a server.
  assert.ok(!/method="post"/i.test(html), 'no POST form');
  assert.ok(!/<input[^>]*\bname="(?!q"|ds-cat"|ds-sort")/.test(html),
    'only search/filter controls are named; name/phone inputs are not');
  // CSP is script-src 'self': no inline script beyond the shared app.js include.
  assert.ok(!/<script(?![^>]*src=)/.test(html), 'no inline script');
  assert.ok(!/\son\w+=/.test(html), 'no inline event handlers');
  // Out-of-stock sample cannot be reserved.
  assert.ok(html.includes('غير متوفر — في العيّنة'));
});

test('empty search state keeps the demo label and a way back', async () => {
  const html = await render(fixtureVars({ products: [], total: 0, q: 'تلفزيون' }));
  assert.ok(html.includes('مفيش منتجات عيّنة مطابقة'));
  assert.ok(html.includes('«تلفزيون»'), 'query echoed (escaped by EJS)');
  assert.ok(html.includes('href="/demo-store"'), 'clear-search link');
});

test('public route: static sample catalogue, noindex, capped query, no DB write', () => {
  const src = read('src/routes/public.js');
  const start = src.indexOf("router.get('/demo-store'");
  assert.ok(start > 0, 'route exists');
  const route = src.slice(src.indexOf('const DEMO_CATEGORIES'), src.indexOf("router.get('/robots.txt'"));
  assert.ok(route.includes("'X-Robots-Tag': 'noindex, nofollow'"), 'noindex header');
  assert.ok(route.includes('Cache-Control'), 'cache header follows landing pattern');
  assert.ok(route.includes('.slice(0, 60)'), 'query length capped');
  assert.ok(route.includes('عيّنة'), 'catalogue commented as sample data');
  assert.ok(!/db\.(q|one|tx)/.test(route), 'demo route touches no database');
  assert.ok(!/router\.post\('\/demo-store'/.test(src), 'no POST endpoint to store reservations');
});

test('demo CSS: Temo identity, CSS-only filtering, reduced motion, focus', () => {
  const css = read('src/public/demo-store.css');
  for (const color of ['#0a2e2a', '#f6f2ea', '#d7a13c']) {
    assert.ok(css.includes(color), 'identity color ' + color);
  }
  assert.ok(css.includes(":has(#ds-cat-phones:checked)"), 'category filter is CSS-only');
  assert.ok(css.includes(":has(#ds-avail:checked)"), 'availability filter is CSS-only');
  assert.ok(css.includes('prefers-reduced-motion'), 'reduced motion respected');
  assert.ok(css.includes(':focus-visible'), 'visible focus states');
  assert.ok(css.includes('@media (max-width: 760px)'), 'mobile breakpoint');
});
