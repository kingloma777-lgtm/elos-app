'use strict';
// Public surface: landing page, lead capture, policy pages, health and the cron
// endpoint the host calls every five minutes.
const crypto = require('node:crypto');
const express = require('express');
const db = require('../db');
const config = require('../config');
const content = require('../content');
const siteContent = require('../site-content');
const plans = require('../plans');
const facts = require('../facts');
const domain = require('../domain');
const jobs = require('../jobs');
const auth = require('../auth');
const sign = require('../sign');
const ratelimit = require('../ratelimit');

const router = express.Router();

function leadToken(id) {
  const body = sign.b64url(JSON.stringify({ id, exp: Date.now() + 30 * 60 * 1000 }));
  const sig = crypto.createHmac('sha256', config.secret).update(body).digest('base64url');
  return `${body}.${sig}`;
}

function readLeadToken(token) {
  if (typeof token !== 'string' || !token.includes('.')) return null;
  const [body, sig] = token.split('.');
  const expected = crypto.createHmac('sha256', config.secret).update(body).digest('base64url');
  if (!auth.timingSafeEqualStr(sig, expected)) return null;
  try {
    const parsed = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
    if (!parsed.exp || parsed.exp < Date.now()) return null;
    return parsed;
  } catch {
    return null;
  }
}

/**
 * رابط مطلق لصورة: وسوم المشاركة لازم تكون عناوين كاملة، لا مسارات نسبية.
 */
function absolute(url) {
  if (!url) return null;
  return /^https?:\/\//i.test(url) ? url : config.publicUrl + url;
}

/**
 * رقم الدعم الصالح للعرض فقط. الرقم المؤقت المشهور (01000000000 بصيغته
 * الدولية) وأشباهه من الأرقام المُختلقة تُعامَل كأنها غير مضبوطة: الزرّ
 * يختفي بدل أن يفتح محادثة مع رقم وهمي. الرقم الحقيقي ييجي من
 * SUPPORT_WHATSAPP في البيئة، ولا يُكتب في الكود أبدًا.
 */
const PLACEHOLDER_WA = new Set(['201000000000', '201111111111', '201234567890']);
function supportWhatsapp() {
  const n = config.supportWhatsapp || '';
  return /^20\d{10}$/.test(n) && !PLACEHOLDER_WA.has(n) ? n : '';
}

/**
 * بيانات العلامة للصفحة: صورة المشاركة وبيانات المنظّمة.
 *
 * `logo` هنا هو الشعار المربّع لأنه ما يُقرأ في نتائج البحث — ولو لم يُرفع
 * نعود للأيقونة المرسومة بدل أن نختلق رابطًا.
 */
function brandMeta(site) {
  const share = site.brand.share || site.hero.image || '';
  const logo = absolute(site.brand.icon || '/assets/favicon.svg');
  // الأسعار من config/prices.json وحده — نفس الملف الذي يبيع به الخادم —
  // فلا تعلن بيانات المنظّمة سعرًا لا يفرضه الخادم.
  const offers = ['trial', 'annual', 'lifetime']
    .filter((key) => config.prices.plans[key])
    .map((key) => ({
      '@type': 'Offer',
      name: config.prices.plans[key].label_ar,
      price: config.prices.plans[key].amount_egp,
      priceCurrency: config.prices.currency,
      url: config.publicUrl + '/#plans',
      availability: 'https://schema.org/InStock',
    }));
  const jsonLd = JSON.stringify({
    '@context': 'https://schema.org',
    '@graph': [
      {
        '@type': 'Organization',
        name: 'تيمو',
        alternateName: 'Temo',
        url: config.publicUrl + '/',
        logo,
      },
      {
        '@type': 'SoftwareApplication',
        name: 'تيمو — كاشير ومخزون لمحلات الموبيلات',
        applicationCategory: 'BusinessApplication',
        operatingSystem: 'Windows',
        inLanguage: 'ar-EG',
        url: config.publicUrl + '/',
        description:
          'نظام كاشير ومخزون وأجهزة IMEI وعملاء وأقساط وصيانة وخزينة وفروع وتقارير لمحلات الموبيلات في مصر. يعمل بدون إنترنت، مع نسخ احتياطي مشفّر ومزامنة بين الفروع. السعر لكل فرع، من غير نسبة من المبيعات.',
        offers,
      },
    ],
  }).replace(/</g, '\\u003c');
  return { ogImage: absolute(share), jsonLd, canonical: config.publicUrl + '/' };
}

/**
 * ما يراه الزائر: المحتوى المنشور فقط، لا المسوّدة.
 * الأرقام تُحقن هنا لا في المحرّر: مدة التجربة من `config/prices.json` — نفس
 * الملف الذي يمنح به الخادم التجربة — وعدد الشاشات والوحدات من `facts.js`.
 */
function landingVars(published, extra) {
  const site = siteContent.applyFacts(published, {
    days: config.prices.plans.trial.days,
    screens: facts.screens,
    live: facts.liveModules(published),
    arabicDigits: domain.arabicDigits,
  });

  const days = config.prices.plans.trial.days;
  const live = facts.liveModules(published);

  return {
    page: 'landing',
    metaTitle: 'كاشير ومخزون وصيانة لمحلات الموبيلات',
    site,
    brand: site.brand,
    ...brandMeta(site),
    // شريط الأرقام: كل قيمة هنا مقيسة أو مقروءة من مصدرها، ولا واحدة منها
    // تقدير. لا عدد عملاء ولا نسبة رضا — مفيش عملاء مسجّلين بعد.
    supportWhatsapp: supportWhatsapp(),
    stats: [
      { value: domain.arabicDigits(live), label: 'وحدات جاهزة الآن' },
      { value: domain.arabicDigits(days), label: 'أيام تجربة' },
      { value: '٠٪', label: 'نسبة من مبيعاتك' },
      { value: 'بدون نت', label: 'الكاشير بيبيع ويطبع' },
    ],
    plans: plans.cards(site),
    // Mobile-seat/LAN pairing is not connected end-to-end yet: do not sell
    // the add-on on the landing page until it works (see cluster-c NOTES).
    addon: process.env.MOBILE_SEAT_LIVE === '1' ? plans.addon(site) : null,
    governorates: content.governorates,
    currency: config.prices.currency_label_ar,
    ...extra,
  };
}

router.get('/', (req, res, next) => {
  siteContent
    .getPublished()
    .then((site) => {
      res.set('Cache-Control', 'public, max-age=60, stale-while-revalidate=300');
      res.render('landing', landingVars(site, { submitted: req.query.sent === '1' }));
    })
    .catch(next);
});

// ---------------------------------------------------------------------------
// المتجر التجريبي (/demo-store): مثال حيّ على واجهة متجر العميل، بكتالوج
// عيّنة ثابت في الكود. مفيش قاعدة بيانات، مفيش تاجر حقيقي، مفيش حجز بيتبعت
// أو يتخزّن — الصفحة نفسها مكتوب عليها «متجر تجريبي» في كل مكان، وnoindex
// عشان أسعار العيّنة ما تتفهرسش كأنها أسعار محل حقيقي. البحث GET بلا حالة:
// يفلتر العيّنة ويرجع، ولا يكتب شيئًا في أي مكان.
// ---------------------------------------------------------------------------
const DEMO_CATEGORIES = [
  { key: 'phones', label: 'موبيلات' },
  { key: 'accessories', label: 'إكسسوارات' },
  { key: 'audio', label: 'صوتيات' },
];

// أسعار ومخزون عيّنة للعرض فقط — ليست أسعار سوق ولا مخزون أي محل.
const DEMO_PRODUCTS = [
  { id: 'galaxy-a55', cat: 'phones', brand: 'سامسونج', name: 'Samsung Galaxy A55', spec: '256 جيجا · رام 8 · 5G', price: 18999, oldPrice: 20999, stock: 'in', hue: 1 },
  { id: 'iphone-13', cat: 'phones', brand: 'آيفون', name: 'iPhone 13', spec: '128 جيجا · شاشة 6.1 بوصة', price: 32499, oldPrice: null, stock: 'low', hue: 2 },
  { id: 'redmi-note-13', cat: 'phones', brand: 'شاومي', name: 'Xiaomi Redmi Note 13', spec: '256 جيجا · رام 8 · كاميرا 108MP', price: 10499, oldPrice: 11499, stock: 'in', hue: 3 },
  { id: 'oppo-a58', cat: 'phones', brand: 'أوبو', name: 'OPPO A58', spec: '128 جيجا · رام 6 · شحن سريع', price: 7499, oldPrice: null, stock: 'in', hue: 4 },
  { id: 'honor-x9b', cat: 'phones', brand: 'هونر', name: 'HONOR X9b', spec: '256 جيجا · رام 12 · 5G', price: 13999, oldPrice: 15499, stock: 'out', hue: 5 },
  { id: 'realme-c67', cat: 'phones', brand: 'ريلمي', name: 'realme C67', spec: '128 جيجا · رام 8', price: 6799, oldPrice: null, stock: 'low', hue: 6 },
  { id: 'case-magsafe', cat: 'accessories', brand: 'إكسسوار', name: 'جراب مغناطيسي شفاف', spec: 'حماية كاميرا · متوافق مع MagSafe', price: 349, oldPrice: 449, stock: 'in', hue: 3 },
  { id: 'charger-25w', cat: 'accessories', brand: 'إكسسوار', name: 'شاحن سريع 25 واط', spec: 'USB-C · كابل مضفّر متر', price: 499, oldPrice: null, stock: 'in', hue: 1 },
  { id: 'screen-guard', cat: 'accessories', brand: 'إكسسوار', name: 'اسكرينة زجاج مقوّى', spec: 'تركيب مجاني في المحل (مثال)', price: 199, oldPrice: 249, stock: 'in', hue: 4 },
  { id: 'powerbank-20k', cat: 'accessories', brand: 'إكسسوار', name: 'باور بانك 20000 مللي أمبير', spec: 'شحن سريع 22.5 واط · منفذين', price: 899, oldPrice: null, stock: 'out', hue: 6 },
  { id: 'buds-pro', cat: 'audio', brand: 'صوتيات', name: 'سماعات أذن لاسلكية Pro', spec: 'عزل ضوضاء · بطارية 30 ساعة', price: 1599, oldPrice: 1999, stock: 'in', hue: 2 },
  { id: 'speaker-mini', cat: 'audio', brand: 'صوتيات', name: 'سماعة بلوتوث محمولة', spec: 'مقاومة للماء IPX7 · 12 ساعة تشغيل', price: 1199, oldPrice: null, stock: 'low', hue: 5 },
];

const DEMO_STOCK_LABEL = {
  in: 'متوفر (عيّنة)',
  low: 'كمية محدودة (عيّنة)',
  out: 'غير متوفر حاليًا (عيّنة)',
};

// تطبيع بسيط للبحث العربي: تشكيل وتطويل وهمزات، عشان «ايفون» تلاقي «آيفون».
function demoNormalize(text) {
  return String(text || '')
    .toLowerCase()
    .replace(/[ً-ٰٟـ]/g, '')
    .replace(/[آأإ]/g, 'ا')
    .replace(/ى/g, 'ي')
    .replace(/ة/g, 'ه')
    .trim();
}

router.get('/demo-store', (req, res) => {
  const q = String(req.query.q || '')
    .replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, ' ')
    .trim().slice(0, 60);
  const needle = demoNormalize(q);
  const catLabel = Object.fromEntries(DEMO_CATEGORIES.map((c) => [c.key, c.label]));
  const matched = DEMO_PRODUCTS.filter((p) => {
    if (!needle) return true;
    const hay = demoNormalize([p.name, p.brand, p.spec, catLabel[p.cat]].join(' '));
    return needle.split(/\s+/).every((word) => hay.includes(word));
  });
  // رتب السعر للفرز بـCSS وحده (السياسة تمنع السكربت المضمّن): القالب يطبع
  // pr-<رتبة تصاعدية> وpd-<رتبة تنازلية>، والملف demo-store.css يرتّب بها.
  const asc = [...matched].sort((a, b) => a.price - b.price);
  const products = matched.map((p) => ({
    ...p,
    catLabel: catLabel[p.cat],
    stockLabel: DEMO_STOCK_LABEL[p.stock],
    priceLabel: domain.money(p.price),
    oldPriceLabel: p.oldPrice ? domain.money(p.oldPrice) : null,
    priceRankAsc: asc.indexOf(p) + 1,
    priceRankDesc: matched.length - asc.indexOf(p),
    demoRef: 'DEMO-' + p.id.toUpperCase().replace(/[^A-Z0-9]+/g, '-'),
  }));
  const counts = Object.fromEntries(
    DEMO_CATEGORIES.map((c) => [c.key, matched.filter((p) => p.cat === c.key).length])
  );
  res.set({
    'Cache-Control': 'public, max-age=60, stale-while-revalidate=300',
    // أسعار عيّنة: لا تُفهرس كأنها متجر حقيقي.
    'X-Robots-Tag': 'noindex, nofollow',
  });
  res.render('demo-store', {
    page: 'demo-store',
    products,
    categories: DEMO_CATEGORIES,
    counts,
    total: matched.length,
    catalogueTotal: DEMO_PRODUCTS.length,
    q,
    currency: config.prices.currency_label_ar,
  });
});

router.get('/robots.txt', (req, res) => {
  res.type('text/plain').set('Cache-Control', 'public, max-age=3600').send(
    'User-agent: *\nAllow: /\nDisallow: /op/\nDisallow: /m/\nDisallow: /api/\nDisallow: /lead/\nSitemap: ' +
      config.publicUrl + '/sitemap.xml\n'
  );
});

router.get('/sitemap.xml', (req, res) => {
  const urls = ['/', '/terms', '/refund']
    .map((u) => `  <url><loc>${config.publicUrl}${u}</loc></url>`)
    .join('\n');
  res.type('application/xml').set('Cache-Control', 'public, max-age=3600')
    .send(`<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls}\n</urlset>\n`);
});

// The lead is written before anything else happens. WhatsApp is a convenience
// on the next screen, never the storage mechanism.
router.post('/lead', async (req, res, next) => {
  try {
    // Honeypot: humans never see/fill this field. Pretend success, store nothing.
    if (String(req.body.website || '').trim()) return res.redirect(303, '/?sent=1#start');
    // Spam ceiling per IP and per number, using the existing rate_limits table.
    const ipHit = await ratelimit.hit(`lead-ip:${req.ip || 'unknown'}`, 10, 3600);
    if (!ipHit.allowed) {
      res.set('Retry-After', String(ipHit.resetIn));
      return res.status(429).render('message', { page: 'lead', title: 'طلبات كتير', body: 'استنى شوية وجرّب تاني.' });
    }
    const shopName = String(req.body.shop_name || '')
      .replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, ' ')
      .trim().slice(0, 160);
    const whatsappRaw = String(req.body.whatsapp || '').trim().slice(0, 24);
    const govRaw = String(req.body.governorate || '').trim();
    const governorate = content.governorates.includes(govRaw) ? govRaw : null;
    const whatsapp = domain.normalizeWhatsapp(whatsappRaw);
    // WhatsApp identity = Egyptian mobile only (010/011/012/015 + 8 digits).
    const isMobile = whatsapp && /^01[0125]\d{8}$/.test(whatsapp);

    if (shopName.length < 2 || !isMobile) {
      const site = await siteContent.getPublished();
      return res.status(422).render(
        'landing',
        landingVars(site, {
          submitted: false,
          error: 'اكتب اسم المحل ورقم واتساب صحيح (مثال: 01012345678).',
          form: { shop_name: shopName, whatsapp: whatsappRaw, governorate },
        })
      );
    }
    const numHit = await ratelimit.hit(`lead-num:${whatsapp}`, 3, 86400);
    if (!numHit.allowed) {
      res.set('Retry-After', String(numHit.resetIn));
      return res.status(429).render('message', { page: 'lead', title: 'طلبات كتير', body: 'الرقم ده اتسجل قبل كده. هنكلمك على واتساب.' });
    }
    // Dedupe: a repeat submission within a day reuses the existing lead.
    const existing = await db.one(
      "SELECT id FROM leads WHERE whatsapp = ? AND created_at > NOW() - INTERVAL 1 DAY ORDER BY id DESC LIMIT 1",
      [whatsapp]
    );
    let leadId = existing && existing.id;
    if (!leadId) {
      const result = await db.q(
        'INSERT INTO leads (shop_name, whatsapp, governorate, source, created_at, state) VALUES (?,?,?,?,?,?)',
        [shopName, whatsapp, governorate, 'landing', new Date(), 'new']
      );
      leadId = result.insertId;
    }
    res.set('Cache-Control', 'no-store');
    res.redirect(303, '/lead/thanks?t=' + encodeURIComponent(leadToken(leadId)));
  } catch (err) {
    next(err);
  }
});

router.get('/lead/thanks', async (req, res, next) => {
  try {
    const parsed = readLeadToken(String(req.query.t || ''));
    if (!parsed) return res.status(410).render('message', {
      page: 'lead',
      title: 'الرابط انتهى',
      body: 'رابط صفحة الشكر انتهى صلاحيته. لو محتاج تكلمنا، ابعتلنا على واتساب.',
    });
    const lead = await db.one('SELECT id, shop_name, whatsapp, governorate FROM leads WHERE id = ?', [
      parsed.id,
    ]);
    if (!lead) return res.status(404).render('message', {
      page: 'lead',
      title: 'مش موجود',
      body: 'الطلب ده مش موجود.',
    });

    const text =
      `أهلًا، أنا ${lead.shop_name}` +
      (lead.governorate ? ` من ${lead.governorate}` : '') +
      `. سجلت طلب تجربة Temo على الموقع.`;
    res.set({ 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex, nofollow', 'Referrer-Policy': 'no-referrer' });
    res.render('lead-thanks', {
      page: 'lead',
      lead,
      // The button must open a chat with SUPPORT, not with the lead's own
      // number. No support number configured -> no button, never a self-chat.
      waHref: supportWhatsapp() ? domain.waLink(supportWhatsapp(), text) : null,
    });
  } catch (err) {
    next(err);
  }
});

/**
 * أيقونة المتصفح: مسار ثابت واحد في كل الصفحات — الصفحة الرئيسية واللوحة
 * وسياسة الاسترداد — يحوّل إلى الشعار المنشور. تغييره من اللوحة يغيّر التبويب
 * في كل مكان بعد خمس دقايق (مدة الكاش)، بلا نشر ملفات ولا إعادة تشغيل.
 */
router.get('/brand/icon', (req, res, next) => {
  siteContent
    .getPublished()
    .then((site) => {
      const raw = (site.brand && site.brand.icon) || '';
      const target = /^\/assets\/uploads\/[A-Za-z0-9_-]{1,64}\.(?:webp|png|jpg)$/.test(raw)
        ? raw
        : '/assets/favicon.svg';
      res.set('Cache-Control', 'public, max-age=300');
      res.redirect(302, target);
    })
    .catch(next);
});

// Browsers and crawlers ask for /favicon.ico whatever the <link> says.
router.get('/favicon.ico', (req, res) => res.redirect(302, '/brand/icon'));

router.get('/terms', async (req, res, next) => {
  try {
    const site = await siteContent.getPublished();
    res.render('terms', { page: 'terms', brand: site.brand });
  } catch (err) {
    next(err);
  }
});

router.get('/refund', async (req, res, next) => {
  try {
    const site = await siteContent.getPublished();
    res.render('refund', {
      page: 'refund',
      brand: site.brand,
      windowDays: config.refundWindowDays,
      plans: plans.cards(site),
      currency: config.prices.currency_label_ar,
    });
  } catch (err) {
    next(err);
  }
});

// S0 acceptance: one real query, then `db: true`.
router.get('/health', async (req, res) => {
  const started = Date.now();
  let dbOk = false;
  let error = null;
  try {
    const row = await db.one('SELECT 1 AS ok');
    dbOk = row && row.ok === 1;
  } catch (err) {
    error = err.message;
  }
  const last = dbOk ? await jobs.lastRun().catch(() => null) : null;
  const body = { ok: dbOk, db: dbOk, time: new Date().toISOString() };
  if (config.exposeDiagnostics) {
    Object.assign(body, {
      version: config.version,
      uptime_s: Math.round(process.uptime()),
      query_ms: Date.now() - started,
      node: process.version,
      cron_last_run: last ? new Date(last.ran_at).toISOString() : null,
    });
    if (error) body.error = 'db_unavailable'; // never leak DB error text
  }
  res.set('Cache-Control', 'no-store');
  res.status(dbOk ? 200 : 503).json(body);
});

// The host's five-minute cron calls this. `node cron.js` does the same thing
// without HTTP, which is handy when curl is unavailable.
router.post('/cron/tick', async (req, res, next) => {
  try {
    const cronHit = await ratelimit.hit(`cron-ip:${req.ip || 'unknown'}`, 120, 3600);
    if (!cronHit.allowed) {
      res.set('Retry-After', String(cronHit.resetIn));
      return res.status(429).json({ ok: false, error: 'rate_limited' });
    }
    // Header only: a secret in the query string (or body) lands in logs.
    const provided = req.get('x-cron-secret');
    if (!auth.timingSafeEqualStr(provided, config.cronSecret)) {
      return res.status(403).json({ ok: false, error: 'forbidden' });
    }
    const result = await jobs.tick('http');
    res.json({ ok: true, ...result });
  } catch (err) {
    next(err);
  }
});

module.exports = router;
