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
 * بيانات العلامة للصفحة: صورة المشاركة وبيانات المنظّمة.
 *
 * `logo` هنا هو الشعار المربّع لأنه ما يُقرأ في نتائج البحث — ولو لم يُرفع
 * نعود للأيقونة المرسومة بدل أن نختلق رابطًا.
 */
function brandMeta(site) {
  const share = site.brand.share || site.hero.image || '';
  const logo = absolute(site.brand.icon || '/assets/favicon.svg');
  const jsonLd = JSON.stringify({
    '@context': 'https://schema.org',
    '@type': 'Organization',
    name: 'تيمو',
    alternateName: 'Temo',
    url: config.publicUrl + '/',
    logo,
  }).replace(/</g, '\\u003c');
  return { ogImage: absolute(share), jsonLd };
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
    site,
    brand: site.brand,
    ...brandMeta(site),
    // شريط الأرقام: كل قيمة هنا مقيسة أو مقروءة من مصدرها، ولا واحدة منها
    // تقدير. لا عدد عملاء ولا نسبة رضا — مفيش عملاء مسجّلين بعد.
    supportWhatsapp: config.supportWhatsapp,
    stats: [
      { value: domain.arabicDigits(facts.screens), label: 'شاشة في البرنامج' },
      { value: domain.arabicDigits(live), label: 'وحدات جاهزة الآن' },
      { value: domain.arabicDigits(days), label: 'أيام تجربة' },
      { value: '٠', label: 'صف مبيعات على السيرفر' },
    ],
    plans: plans.cards(site),
    addon: plans.addon(site),
    governorates: content.governorates,
    currency: config.prices.currency_label_ar,
    ...extra,
  };
}

router.get('/', (req, res, next) => {
  siteContent
    .getPublished()
    .then((site) => res.render('landing', landingVars(site, { submitted: req.query.sent === '1' })))
    .catch(next);
});

// The lead is written before anything else happens. WhatsApp is a convenience
// on the next screen, never the storage mechanism.
router.post('/lead', async (req, res, next) => {
  try {
    const shopName = String(req.body.shop_name || '').trim().slice(0, 160);
    const whatsappRaw = String(req.body.whatsapp || '').trim();
    const governorate = String(req.body.governorate || '').trim().slice(0, 64) || null;
    const whatsapp = domain.normalizeWhatsapp(whatsappRaw);

    if (shopName.length < 2 || !whatsapp) {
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

    const result = await db.q(
      'INSERT INTO leads (shop_name, whatsapp, governorate, source, created_at, state) VALUES (?,?,?,?,?,?)',
      [shopName, whatsapp, governorate, 'landing', new Date(), 'new']
    );

    res.redirect(303, '/lead/thanks?t=' + encodeURIComponent(leadToken(result.insertId)));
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
    res.render('lead-thanks', {
      page: 'lead',
      lead,
      waHref: domain.waLink(lead.whatsapp, text),
      supportHref: domain.waLink(config.supportWhatsapp || lead.whatsapp, ''),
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
      const target = (site.brand && site.brand.icon) || '/assets/favicon.svg';
      res.set('Cache-Control', 'public, max-age=300');
      res.redirect(302, target);
    })
    .catch(next);
});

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
  const body = {
    ok: dbOk,
    version: config.version,
    db: dbOk,
    time: new Date().toISOString(),
    uptime_s: Math.round(process.uptime()),
    query_ms: Date.now() - started,
    node: process.version,
    cron_last_run: last ? new Date(last.ran_at).toISOString() : null,
  };
  if (error) body.error = error;
  res.status(dbOk ? 200 : 503).json(body);
});

// The host's five-minute cron calls this. `node cron.js` does the same thing
// without HTTP, which is handy when curl is unavailable.
router.all('/cron/tick', async (req, res, next) => {
  try {
    const provided = req.get('x-cron-secret') || req.query.secret || (req.body && req.body.secret);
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
