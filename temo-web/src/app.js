'use strict';
// The Express app. No listen() here: tests require this file directly, and the
// Passenger entry point (app.js at the repo root) owns the socket.
const path = require('node:path');
const express = require('express');
const config = require('./config');
const domain = require('./domain');
const assets = require('./assets');

const app = express();

app.disable('x-powered-by');
// Never `true`: that trusts a client-supplied X-Forwarded-For from anyone,
// defeating IP rate limits and login throttling. Default trusts only the
// loopback Passenger/Apache hop (see config.trustProxy, which also refuses
// a literal TRUST_PROXY=true).
app.set('trust proxy', config.trustProxy);
app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, 'views'));

// كل قالب يقدر يكتب `<%= assetUrl('app.css') %>` فيأخذ رابطًا ببصمة الملف.
app.locals.assetUrl = assets.url;

// قائمة اللوحة الجانبية من مكان واحد، فأي صفحة جديدة تظهر في كل الصفحات.
const nav = require('./nav');
app.locals.navOp = nav.op;
app.locals.navMerchant = nav.merchant;
app.set('etag', true);

// Security headers. The site ships no third-party script and no inline script,
// so the policy can stay tight.
app.use((req, res, next) => {
  if (config.env === 'production' || config.publicUrl.startsWith('https://')) {
    res.set('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  }
  // Authenticated panels render licence keys, one-time codes and TOTP
  // secrets: never let a browser or shared proxy cache them.
  if (req.path.startsWith('/op') || req.path.startsWith('/m')) {
    res.set('Cache-Control', 'no-store');
  }
  res.set({
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'same-origin',
    'Content-Security-Policy':
      "default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'; object-src 'none'",
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=()',
    'Cross-Origin-Opener-Policy': 'same-origin',
  });
  next();
});

// Hub paths get their own body limits, and only hub paths: a raw encrypted
// backup may be config.hub.maxBlobBytes, a hub JSON body (sync batch, small
// JSON backup) config.hub.jsonBodyLimitBytes. Everything else keeps 64kb.
// These parsers run first; body-parser marks the request parsed, so the
// global parsers below skip hub requests they already handled.
app.use(
  '/api/hub/backup',
  express.raw({ type: 'application/octet-stream', limit: config.hub.maxBlobBytes })
);
app.use('/api/hub', express.json({ limit: config.hub.jsonBodyLimitBytes }));
// An over-limit hub body is a 413 with the hub error shape, not the generic
// page/BAD_REQUEST the final handler would produce.
app.use((err, req, res, next) => {
  if (err && err.type === 'entity.too.large' && req.path.startsWith('/api/hub')) {
    return res.status(413).set('Cache-Control', 'no-store').json({
      kind: 'error',
      code: 'PAYLOAD_TOO_LARGE',
      message_ar: 'البيانات أكبر من الحد المسموح.',
      retryable: false,
      server_time: new Date().toISOString(),
    });
  }
  return next(err);
});

app.use(express.urlencoded({ extended: false, limit: '64kb' }));
app.use(express.json({ limit: '64kb' }));

const staticOpts = {
  maxAge: '7d',
  index: false,
  dotfiles: 'deny',
  setHeaders(res, _file, stat) {
    // Fingerprinted URLs (?v=hash) may be cached forever; plain ones may not.
    if (res.req && /[?&]v=[a-f0-9]{10}\b/.test(res.req.originalUrl || '')) {
      res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    }
  },
};
app.use('/assets', express.static(path.join(__dirname, 'public'), staticOpts));
// صور اللوحة قد تكون خارج `public` (الاختبارات توجّهها لمجلد مؤقت)، فتُخدم من
// مكانها الحقيقي. في الإنتاج المساران يشيران لنفس المجلد ولا ضرر.
app.use('/assets/uploads', express.static(require('./uploads').DIR, staticOpts));


// View helpers. Everything a template needs is injected once, so no template
// has to compute money or dates itself.
app.use((req, res, next) => {
  res.locals.helpers = {
    money: domain.money,
    dateOnly: domain.dateOnly,
    dateTime: domain.dateTime,
    stateLabelAr: domain.stateLabelAr,
    waLink: domain.waLink,
  };
  // Templates get only what they may print — never secrets or DB settings.
  res.locals.config = {
    env: config.env,
    version: config.version,
    publicUrl: config.publicUrl,
    supportWhatsapp: config.supportWhatsapp,
    refundWindowDays: config.refundWindowDays,
    graceDays: config.graceDays,
    paymentTargets: config.paymentTargets, // shown to merchants by design
  };
  res.locals.prices = config.prices;
  res.locals.currentPath = req.path;
  res.locals.csrf = res.locals.csrf || '';
  res.locals.operator = res.locals.operator || null;
  res.locals.account = res.locals.account || null;
  next();
});

app.use('/', require('./routes/public'));
app.use('/api/hub', require('./routes/hub'));
app.use('/api', require('./routes/api'));
app.use('/op', require('./routes/operator'));
app.use('/m', require('./routes/merchant'));

// 404. For /api paths the answer is JSON, because a desktop app cannot read an
// HTML page; everywhere else it is the same small Arabic page.
app.use((req, res) => {
  if (req.path.startsWith('/api/')) {
    return res.status(404).json({
      kind: 'error',
      code: 'NOT_FOUND',
      message_ar: 'المسار ده مش موجود.',
      retryable: false,
    });
  }
  res.status(404).render('message', {
    page: 'error',
    title: 'الصفحة مش موجودة',
    body: 'الرابط اللي فتحته مش موجود. ارجع للصفحة الرئيسية.',
  });
});

// Errors: never leak a stack trace to the browser, always log it.
app.use((err, req, res, next) => {
  if (res.headersSent) return next(err);
  // Log the path only: query strings can carry tokens/secrets.
  console.error('[error]', req.method, req.path, err && err.message);
  const status = Number(err && (err.status || err.statusCode)) || 500;
  if (status >= 400 && status < 500) {
    if (req.path.startsWith('/api/')) {
      return res.status(status).json({ kind: 'error', code: 'BAD_REQUEST', message_ar: 'الطلب مش مظبوط.', retryable: false });
    }
    return res.status(status).render('message', { page: 'error', title: 'طلب مش مظبوط', body: 'راجع البيانات وجرّب تاني.' });
  }
  if (err && err.code === 'OVERLOADED') {
    res.set('Retry-After', '5');
    if (req.path.startsWith('/api/')) {
      return res.status(503).json({
        kind: 'error',
        code: 'OVERLOADED',
        message_ar: 'الخدمة مشغولة دلوقتي. جرّب تاني بعد شوية.',
        retryable: true,
      });
    }
    return res.status(503).render('message', {
      page: 'error',
      title: 'الخدمة مشغولة',
      body: 'في ضغط مؤقت عندنا. جرّب تحدّث الصفحة بعد شوية.',
    });
  }
  if (req.path.startsWith('/api/')) {
    return res.status(500).json({
      kind: 'error',
      code: 'INTERNAL',
      message_ar: 'حصل خطأ عند السيرفر.',
      retryable: true,
    });
  }
  res.status(500).render('message', {
    page: 'error',
    title: 'حصل خطأ',
    body: 'في مشكلة مؤقتة عندنا. جرّب تحدّث الصفحة بعد شوية.',
  });
});

module.exports = app;
