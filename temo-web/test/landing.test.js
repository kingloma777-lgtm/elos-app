'use strict';
// Landing page unit tests: no DB, no server. Renders landing.ejs with fixture
// data shaped like routes/public.js landingVars(), prices read from
// config/prices.json (the only price source), and string-asserts the route
// and content modules for the guarantees a fixture cannot prove.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ejs = require('ejs');

const ROOT = path.join(__dirname, '..');
const prices = JSON.parse(fs.readFileSync(path.join(ROOT, 'config', 'prices.json'), 'utf8'));
const facts = require('../src/facts');
const money = (n) => Number(n).toLocaleString('en-US');

function fixtureSite() {
  const modules = [
    ['till', 'register', 'كاشير'], ['stock', 'box', 'مخزون وأجهزة IMEI'],
    ['clients', 'users', 'عملاء وأقساط'], ['repairs', 'shield', 'صيانة'],
    ['safe', 'box', 'خزينة ومصروفات'], ['branches', 'box', 'فروع'],
    ['employees', 'users', 'موظفون وصلاحيات'], ['reports', 'chart', 'تقارير'],
    ['backup', 'shield', 'نسخ احتياطي ومزامنة'],
  ].map(([key, icon, title]) => ({ key, icon, title, status: 'live', body: 'وصف ' + title }));
  return {
    topbar: { text: 'السعر لكل فرع — من غير نسبة من مبيعاتك', href: '#plans' },
    brand: { wordmark: '', wordmark_alt: 'تيمو', icon: '', icon_alt: 'تيمو', share: '', share_alt: 'تيمو — كاشير ومخزون لمحلات الموبيلات' },
    hero: {
      eyebrow: 'نسخة سطح المكتب · تعمل بدون إنترنت',
      headline: 'نظام كاشير ومخزون لمحلات الموبيلات في مصر',
      lede: 'بيشتغل على جهاز المحل، ونسختك الاحتياطية مشفّرة.',
      proof: '٩ وحدات جاهزة النهاردة — والسعر لكل فرع، من غير نسبة من مبيعاتك.',
      cta_primary: 'ابدأ تجربة ٧ أيام', cta_secondary: 'شوف الأسعار',
      note: 'من غير بطاقة بنكية.', image: '', image_alt: '',
    },
    pain: { title: 'المشكلة', intro: 'مقدمة', items: [{ title: 'الدرج مش مظبوط', body: 'نص' }] },
    sections: {
      modules_title: 'الوحدات', modules_intro: 'تسع وحدات جاهزة',
      screens_title: 'شاشات البرنامج', screens_intro: 'رسوم توضيحية',
      why_title: 'ليه تيمو', why_intro: 'أسباب',
      plans_title: 'الأسعار واضحة، لكل فرع', plans_intro: 'من غير نسبة',
      steps_title: 'الخطوات', steps_intro: 'أربع خطوات', faq_title: 'أسئلة بتتكرر',
    },
    modules,
    screens: [
      { key: 'till', title: 'الكاشير', alt: '', image: '' },
      { key: 'stock', title: 'المخزون وأجهزة IMEI', alt: '', image: '' },
      { key: 'repairs', title: 'الصيانة', alt: '', image: '' },
      { key: 'safe', title: 'الخزينة والوردية', alt: '', image: '' },
      { key: 'report', title: 'التقارير', alt: '', image: '' },
    ],
    why: [{ title: 'بياناتك على جهازك', body: 'نص' }],
    steps: [{ n: '١', title: 'ابعت طلبك', body: 'نص' }],
    faq: [{ q: 'التجربة كام يوم؟', a: 'تجربة ٧ أيام على فرع واحد.' }],
    cta: { form_title: 'سيب اسم محلك ورقمك', form_body: 'نص', form_note: 'نص', submit: 'ابعت الطلب' },
  };
}

function fixtureVars(extra = {}) {
  const site = fixtureSite();
  const jsonLd = JSON.stringify({
    '@context': 'https://schema.org',
    '@type': 'SoftwareApplication',
    offers: ['annual', 'lifetime'].map((k) => ({
      '@type': 'Offer', price: prices.plans[k].amount_egp, priceCurrency: prices.currency,
    })),
  });
  return {
    page: 'landing',
    metaTitle: 'كاشير ومخزون وصيانة لمحلات الموبيلات',
    site,
    brand: site.brand,
    canonical: 'https://example.test/',
    ogImage: 'https://example.test/assets/uploads/share.webp',
    ogImageAlt: site.brand.share_alt,
    jsonLd,
    supportWhatsapp: '',
    stats: [
      { value: '٩', label: 'وحدات جاهزة الآن' },
      { value: '٧', label: 'أيام تجربة' },
      { value: '٠٪', label: 'نسبة من مبيعاتك' },
      { value: 'بدون نت', label: 'الكاشير بيبيع ويطبع' },
    ],
    plans: ['trial', 'annual', 'lifetime'].map((key) => ({
      key,
      label_ar: prices.plans[key].label_ar,
      amount: money(prices.plans[key].amount_egp),
      is_free: prices.plans[key].amount_egp === 0,
      per: prices.plans[key].per,
      features: prices.plans[key].features_ar,
    })),
    addon: null,
    governorates: ['القاهرة'],
    currency: prices.currency_label_ar,
    submitted: false,
    assetUrl: (f) => '/assets/' + f,
    ...extra,
  };
}

const render = (vars) =>
  ejs.renderFile(path.join(ROOT, 'src', 'views', 'landing.ejs'), vars);

test('landing renders Arabic RTL with prices from prices.json and no placeholder WhatsApp', async () => {
  const html = await render(fixtureVars({ supportWhatsapp: '201000000000' }));
  assert.match(html, /<html lang="ar" dir="rtl">/);
  assert.ok(!html.includes('201000000000'), 'placeholder number must never render');
  assert.ok(!html.includes('wa-sticky'), 'WhatsApp button hidden for placeholder/unset number');
  assert.ok(html.includes(money(prices.plans.annual.amount_egp)), 'annual price from prices.json');
  assert.ok(html.includes(money(prices.plans.lifetime.amount_egp)), 'lifetime price from prices.json');
  assert.ok(html.includes(prices.currency_label_ar));
});

test('WhatsApp button appears only with a real configured number', async () => {
  const html = await render(fixtureVars({ supportWhatsapp: '201012345678' }));
  assert.ok(html.includes('https://wa.me/201012345678'));
  const unset = await render(fixtureVars({ supportWhatsapp: '' }));
  assert.ok(!unset.includes('wa.me/'), 'no fake number when unset');
});

test('SEO: canonical, OG/Twitter and JSON-LD render in head', async () => {
  const html = await render(fixtureVars());
  assert.ok(html.includes('<link rel="canonical" href="https://example.test/" />'));
  for (const tag of ['og:type', 'og:title', 'og:description', 'og:url', 'og:image', 'og:image:alt',
    'twitter:card', 'twitter:title', 'twitter:description', 'twitter:image']) {
    assert.ok(html.includes(tag), 'missing ' + tag);
  }
  assert.ok(html.includes('application/ld+json'));
  assert.ok(html.includes('SoftwareApplication'));
  assert.ok(html.includes('"price":' + prices.plans.annual.amount_egp), 'JSON-LD price from prices.json');
  assert.ok(html.includes('name="robots" content="index, follow"'));
});

test('screenshot slots use designed SVG mockups; uploaded image wins', async () => {
  const html = await render(fixtureVars());
  for (const f of ['mock-pos.svg', 'mock-stock.svg', 'mock-repairs.svg', 'mock-safe.svg', 'mock-reports.svg']) {
    assert.ok(html.includes('/assets/' + f), 'missing mockup ' + f);
    const svg = fs.readFileSync(path.join(ROOT, 'src', 'public', f), 'utf8');
    assert.match(svg, /^<svg /);
    assert.ok(svg.includes('#0a1215') && svg.includes('#d7a13c'), f + ' uses Temo identity');
    assert.ok(svg.includes('رسم توضيحي'), f + ' is labelled illustrative, not a fake screenshot');
  }
  assert.ok(!html.includes('مكان الصورة'), 'no empty placeholder slots');
  assert.match(html, /alt="رسم توضيحي لشاشة الكاشير/);

  const vars = fixtureVars();
  vars.site.hero.image = '/assets/uploads/realshot.webp';
  vars.site.hero.image_alt = 'لقطة حقيقية لشاشة الكاشير';
  const withUpload = await render(vars);
  assert.ok(withUpload.includes('/assets/uploads/realshot.webp'), 'operator upload takes priority');
  assert.ok(withUpload.includes('لقطة حقيقية لشاشة الكاشير'));
});

test('a11y basics: skip link, main landmark, labelled form hint', async () => {
  const html = await render(fixtureVars());
  assert.ok(html.includes('class="skip-link" href="#main"'));
  assert.ok(html.includes('<main id="main">'));
  assert.ok(html.includes('aria-describedby="whatsapp-hint"'));
  const css = fs.readFileSync(path.join(ROOT, 'src', 'public', 'landing.css'), 'utf8');
  assert.ok(css.includes(':focus-visible'), 'visible focus states');
  assert.ok(css.includes('@media (max-width: 760px)'), 'mobile breakpoint');
  assert.ok(css.includes('prefers-reduced-motion'));
});

test('content claims only shipped modules (no store, nothing "soon")', () => {
  const src = fs.readFileSync(path.join(ROOT, 'src', 'site-content.js'), 'utf8');
  assert.equal((src.match(/status: 'live'/g) || []).length, 9, 'nine shipped modules');
  assert.ok(!src.includes("status: 'soon'"), 'no module left marked soon');
  for (const title of ['كاشير', 'مخزون وأجهزة IMEI', 'عملاء وأقساط', 'صيانة', 'خزينة ومصروفات',
    'فروع', 'موظفون وصلاحيات', 'تقارير', 'نسخ احتياطي ومزامنة']) {
    assert.ok(src.includes(title), 'module claimed: ' + title);
  }
  assert.ok(!/متجر إلكتروني.*live|store.*'live'/.test(src), 'store UI not claimed live');
  assert.equal(facts.liveModules(fixtureSite()), 9);
});

test('public route: config-driven WhatsApp, JSON-LD prices, robots/sitemap, lead-thanks noindex', () => {
  const src = fs.readFileSync(path.join(ROOT, 'src', 'routes', 'public.js'), 'utf8');
  assert.ok(src.includes('domain.supportWhatsapp()'), 'number comes from config/env via domain');
  assert.ok(fs.readFileSync(path.join(ROOT, 'src', 'domain.js'), 'utf8').includes('PLACEHOLDER_WA'), 'placeholder treated as unset');
  assert.ok(src.includes("'SoftwareApplication'"));
  assert.ok(src.includes('config.prices.plans[key].amount_egp'), 'JSON-LD offers from prices.json');
  assert.ok(src.includes("'/robots.txt'") && src.includes("'/sitemap.xml'"));
  assert.ok(src.includes('Disallow: /lead/'));
  assert.ok(src.includes("'X-Robots-Tag': 'noindex, nofollow'"), 'lead-thanks noindex header');
  const thanks = fs.readFileSync(path.join(ROOT, 'src', 'views', 'lead-thanks.ejs'), 'utf8');
  assert.ok(thanks.includes('noindex: true'), 'lead-thanks noindex meta');
  // No price literals in the landing surface.
  for (const f of ['src/views/landing.ejs', 'src/site-content.js', 'src/facts.js', 'src/routes/public.js']) {
    const text = fs.readFileSync(path.join(ROOT, f), 'utf8');
    for (const amount of [prices.plans.annual.amount_egp, prices.plans.lifetime.amount_egp]) {
      assert.ok(!text.includes(String(amount)) && !text.includes(money(amount)),
        f + ' must not hardcode ' + amount);
    }
  }
});
