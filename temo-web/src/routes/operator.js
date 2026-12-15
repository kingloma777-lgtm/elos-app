'use strict';
// Operator panel. Every mutating action writes an audit row inside the same
// transaction as the change, and the two destructive actions (suspend, revoke)
// need a confirmation screen plus a written reason.
const crypto = require('node:crypto');
const express = require('express');
const db = require('../db');
const config = require('../config');
const auth = require('../auth');
const audit = require('../audit');
const domain = require('../domain');
const throttle = require('../login-throttle');
const totp = require('../totp');
const licences = require('../licence');
const content = require('../content');

const router = express.Router();
const ah = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

// ---------------------------------------------------------------------------
// Session plumbing
// ---------------------------------------------------------------------------
router.use(
  ah(async (req, res, next) => {
    const session = await auth.getSession(req);
    if (session && session.actor_type === 'operator') {
      const operator = await db.one(
        'SELECT id, username, role, disabled FROM operators WHERE id = ?',
        [session.actor_id]
      );
      if (operator && !operator.disabled) {
        req.operator = operator;
        req.session = session;
        res.locals.operator = operator;
        res.locals.csrf = auth.csrfToken(session.token);
      }
    }
    next();
  })
);

function requireOperator(req, res, next) {
  if (!req.operator) return res.redirect('/op/login?next=' + encodeURIComponent(req.originalUrl));
  next();
}

// Owner-only gate: 'support' operators may look and handle leads, but money,
// licences, content publishing, releases and merchant codes are the owner's.
// Previously role was loaded and displayed but never enforced anywhere.
const requireOwner = auth.requireRole('owner');

function requireCsrf(req, res, next) {
  if (!req.session || !auth.checkCsrf(req, req.session)) {
    return res.status(400).render('message', {
      page: 'op',
      title: 'الصفحة انتهت',
      body: 'الفورم ده انتهى صلاحيته. ارجع للصفحة السابقة وحدّثها وجرّب تاني.',
    });
  }
  next();
}

router.get('/login', (req, res) => {
  if (req.operator) return res.redirect('/op');
  res.render('op/login', { page: 'op', error: null, next: req.query.next || '/op' });
});

router.post(
  '/login',
  ah(async (req, res, next) => {
    const ip = req.ip || 'unknown';
    const username = String(req.body.username || '').trim();
    const password = String(req.body.password || '');
    const nextUrl = String(req.body.next || '/op');

    // 1. The door. Both buckets are checked before a password is even compared,
    //    so a locked-out attacker learns nothing from timing or from the error.
    const gate = await throttle.gate({ username, ip });
    if (!gate.allowed) {
      res.set('Retry-After', String(gate.retryAfter));
      return res.status(429).render('op/login', {
        page: 'op',
        error: lockedMessage(gate.blockedBy, gate.retryAfter),
        retryAfter: gate.retryAfter,
        next: nextUrl,
      });
    }

    const operator = await db.one('SELECT * FROM operators WHERE username = ?', [username]);
    // Always run scrypt (against a dummy hash when unknown/disabled) so
    // timing does not reveal whether the username exists.
    const passwordOk = await auth.verifyPasswordOrDummy(
      password,
      operator && !operator.disabled ? operator.pass_hash : null
    );
    const ok = Boolean(operator && !operator.disabled && passwordOk);

    if (!ok) {
      const punished = await throttle.punish({ username, ip });
      if (punished.locked) {
        res.set('Retry-After', String(punished.retryAfter));
        return res.status(429).render('op/login', {
          page: 'op',
          error: lockedMessage('attempts', punished.retryAfter),
          retryAfter: punished.retryAfter,
          next: nextUrl,
        });
      }
      return res.status(401).render('op/login', {
        page: 'op',
        error: 'الاسم أو كلمة السر غلط.',
        next: nextUrl,
      });
    }

    // 2. The second factor, but only once it has been confirmed. An operator who
    //    started enrolment and never proved they could read a code is not locked
    //    out by their own unfinished setup.
    const factor = await db.one(
      'SELECT confirmed_at FROM operator_totp WHERE operator_id = ?',
      [operator.id]
    );
    if (factor && factor.confirmed_at) {
      auth.createPendingFactor(res, operator.id);
      return res.redirect('/op/login/2fa?next=' + encodeURIComponent(nextUrl));
    }

    await throttle.forgive({ username, ip });
    await finishLogin(req, res, operator, { ip, secondFactor: 'password', nextUrl });
  })
);

// ── تغيير كلمة سر الأوبريتور ─────────────────────────────────────────
// كانت الثغرة العملية الوحيدة في المرحلة 17: الأوبريتور لا يملك طريقًا
// يغيّر به كلمته بنفسه، فتبقى الكلمة التي ولّدها إنسان آخر هي كلمته.
//
// الشروط: الكلمة الحالية مطلوبة (وإلا فجلسة مسروقة تغيّر الكلمة وحدها)،
// والجديدة ١٢ حرفًا على الأقل، والجلسة تُدار بعد التغيير، ويُكتب صفّ تدقيق.

const PASSWORD_MIN = 12;

router.get('/password', requireOperator, (req, res) => {
  res.render('op/password', {
    page: 'op',
    error: null,
    done: false,
    min: PASSWORD_MIN,
  });
});

router.post(
  '/password',
  requireOperator,
  requireCsrf,
  ah(async (req, res) => {
    const current = String(req.body.current || '');
    const next = String(req.body.next || '');
    const confirm = String(req.body.confirm || '');

    const render = (error) =>
      res.status(400).render('op/password', { page: 'op', error, done: false, min: PASSWORD_MIN });

    const row = await db.one('SELECT id, pass_hash FROM operators WHERE id = ?', [req.operator.id]);
    if (!row) return res.redirect('/op/login');

    // ١. الكلمة الحالية — تُقارَن بنفس دالة تسجيل الدخول، لا بنسخة ثانية.
    if (!current || !(await auth.verifyPassword(current, row.pass_hash))) {
      return render('الكلمة الحالية غلط.');
    }

    // ٢. الطول، ثم التطابق.
    if (next.length < PASSWORD_MIN) {
      return render(`الكلمة الجديدة لازم ${PASSWORD_MIN} حرف على الأقل.`);
    }
    if (next !== confirm) {
      return render('الكلمتان مش متطابقتين.');
    }
    if (next === current) {
      return render('الكلمة الجديدة لازم تختلف عن الحالية.');
    }

    // ٣. التغيير.
    const hash = await auth.hashPassword(next);
    await db.q('UPDATE operators SET pass_hash = ? WHERE id = ?', [hash, row.id]);

    // ٤. تدوير الجلسات: كل جلسة قديمة تُحذف — جلسة مسروقة لا تبقى صالحة
    //    بعد تغيير الكلمة. ثم جلسة واحدة جديدة لهذا الجهاز.
    const revoked = await db.q(
      'DELETE FROM sessions WHERE actor_type = ? AND actor_id = ?',
      ['operator', row.id]
    );
    await auth.createSession(res, 'operator', row.id, req);

    await audit.log({
      actor_type: 'operator',
      actor_id: row.id,
      action: 'operator.password_changed',
      detail: { sessions_revoked: revoked.affectedRows || 0 },
    });

    res.render('op/password', {
      page: 'op',
      error: null,
      done: true,
      min: PASSWORD_MIN,
    });
  })
);

// ---------------------------------------------------------------------------
// محتوى الصفحة
//
// الحقول مسطّحة ومتكرّرة (`feature_title` ثلاث مرات مثلًا) لا متداخلة، لأن
// المحلّل المستخدم `extended: false` — الأقواس تبقى في اسم المفتاح كما هي.
// المسطّح يُقرأ بلا محلّل إضافي، وهو أقل سطحًا من تشغيل `qs`.
//
// ولا حقل HTML: كل ما يدخل يمرّ على `siteContent.normalise` التي تُنقّي على
// الخادم قبل التخزين. الصفحة نفسها لا تعرض إلا ما مرّ من هناك.
// ---------------------------------------------------------------------------

const siteContent = require('../site-content');
const uploads = require('../uploads');
const multipart = require('../multipart');
const plans = require('../plans');
const facts = require('../facts');

/** يقرأ مفتاحًا متكرّرًا كقائمة نصوص. */
function listOf(value) {
  if (value === undefined || value === null) return [];
  return Array.isArray(value) ? value : [value];
}

/**
 * يجمع صفوفًا من أعمدة متوازية إلى كائنات.
 *
 * يُرجع `undefined` لو لم تكن الأعمدة موجودة في الجسم أصلًا — وهذا فرق جوهري:
 * `undefined` معناه «الحقل مش في النموذج فخُد قيمة المسوّدة»، و`[]` معناه
 * «المستخدم مسح كل الصفوف». الخلط بينهما كان يمحو القوائم عند أي حفظ جزئي.
 */
function rowsOf(body, names) {
  const columns = names.map((n) => (body[n] === undefined ? undefined : listOf(body[n])));
  if (columns.every((c) => c === undefined)) return undefined;

  const filled = columns.map((c) => c || []);
  const length = Math.max(0, ...filled.map((c) => c.length));
  const out = [];
  for (let i = 0; i < length; i += 1) {
    const row = {};
    names.forEach((n, c) => {
      row[n] = filled[c][i];
    });
    out.push(row);
  }
  return out;
}

/** يبني صفوفًا محوّلة، ويُبقي `undefined` كما هو. */
function mapRows(body, names, build) {
  const rows = rowsOf(body, names);
  return rows === undefined ? undefined : rows.map(build);
}

/** قائمة سطور: `undefined` لو الحقل غائب، وإلا فسطر لكل ميزة. */
function linesOf(value) {
  if (value === undefined) return undefined;
  return listOf(value)
    .join('\n')
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);
}

/** يبني كائن المحتوى من جسم النموذج المسطّح، ويترك الغائب غائبًا. */
function contentFromBody(body) {
  const b = body || {};
  return {
    topbar: {
      text: b.topbar_text,
      href: b.topbar_href,
    },
    brand: {
      wordmark: b.brand_wordmark,
      wordmark_alt: b.brand_wordmark_alt,
      icon: b.brand_icon,
      icon_alt: b.brand_icon_alt,
      share: b.brand_share,
      share_alt: b.brand_share_alt,
    },
    hero: {
      eyebrow: b.hero_eyebrow,
      headline: b.hero_headline,
      lede: b.hero_lede,
      proof: b.hero_proof,
      cta_primary: b.hero_cta_primary,
      cta_secondary: b.hero_cta_secondary,
      note: b.hero_note,
      image: b.hero_image,
      image_alt: b.hero_image_alt,
    },
    pain: {
      title: b.pain_title,
      intro: b.pain_intro,
      items: mapRows(b, ['pain_item_title', 'pain_item_body'], (r) => ({
        title: r.pain_item_title,
        body: r.pain_item_body,
      })),
    },
    sections: {
      modules_title: b.sections_modules_title,
      modules_intro: b.sections_modules_intro,
      screens_title: b.sections_screens_title,
      screens_intro: b.sections_screens_intro,
      why_title: b.sections_why_title,
      why_intro: b.sections_why_intro,
      plans_title: b.sections_plans_title,
      plans_intro: b.sections_plans_intro,
      steps_title: b.sections_steps_title,
      steps_intro: b.sections_steps_intro,
      faq_title: b.sections_faq_title,
    },
    // الوحدات: المفتاح يحدّد أي وحدة، والحالة تُقرأ من `MODULES` لا من النموذج.
    modules: mapRows(b, ['module_key', 'module_title', 'module_body'], (r) => ({
      key: r.module_key,
      title: r.module_title,
      body: r.module_body,
    })),
    why: mapRows(b, ['why_point_title', 'why_point_body'], (r) => ({
      title: r.why_point_title,
      body: r.why_point_body,
    })),
    steps: mapRows(b, ['step_n', 'step_title', 'step_body'], (r) => ({
      n: r.step_n,
      title: r.step_title,
      body: r.step_body,
    })),
    screens: mapRows(b, ['screen_key', 'screen_title', 'screen_alt', 'screen_image'], (r) => ({
      key: r.screen_key,
      title: r.screen_title,
      alt: r.screen_alt,
      image: r.screen_image,
    })),
    faq: mapRows(b, ['faq_q', 'faq_a'], (r) => ({ q: r.faq_q, a: r.faq_a })),
    cta: {
      form_title: b.cta_form_title,
      form_body: b.cta_form_body,
      form_note: b.cta_form_note,
      submit: b.cta_submit,
    },
    prices: {
      trial: {
        label_ar: b.prices_trial_label_ar,
        amount_egp: b.prices_trial_amount_egp,
        per: b.prices_trial_per,
        features: linesOf(b.prices_trial_features),
      },
      annual: {
        label_ar: b.prices_annual_label_ar,
        amount_egp: b.prices_annual_amount_egp,
        per: b.prices_annual_per,
        features: linesOf(b.prices_annual_features),
      },
      lifetime: {
        label_ar: b.prices_lifetime_label_ar,
        amount_egp: b.prices_lifetime_amount_egp,
        per: b.prices_lifetime_per,
        features: linesOf(b.prices_lifetime_features),
      },
      addon: {
        label_ar: b.prices_addon_label_ar,
        amount_egp: b.prices_addon_amount_egp,
        summary_ar: b.prices_addon_summary_ar,
      },
    },
  };
}

async function renderContent(req, res, extra) {
  const draft = await siteContent.getDraft();
  const published = await siteContent.getPublished();
  const history = await siteContent.versions(15);
  res.render('op/content', {
    page: 'op',
    draft: draft.content,
    version: draft.version,
    draftAt: draft.draftAt,
    publishedAt: draft.publishedAt,
    published,
    history,
    ...extra,
  });
}

router.get(
  '/content',
  requireOperator,
  ah(async (req, res) => {
    await renderContent(req, res, { error: null, done: null, uploaded: req.query.uploaded || null });
  })
);

router.post(
  '/content',
  requireOwner,
  requireCsrf,
  ah(async (req, res) => {
    await siteContent.saveDraft(contentFromBody(req.body), req.operator.username);
    await renderContent(req, res, { error: null, done: 'اتحفظت المسوّدة. الصفحة الحيّة لسه زي ما هي لحد ما تنشر.' });
  })
);

router.post(
  '/content/publish',
  requireOwner,
  requireCsrf,
  ah(async (req, res) => {
    const before = await siteContent.getDraft();
    const result = await siteContent.publish(req.operator.username);

    // لا حذف تلقائي للصور عند النشر.
    //
    // كان النشر يحذف كل صورة لا يشير إليها المنشور الجديد. تبيّن أنه خطأ:
    // نشرُ محتوى بلا صور يمحو ملفات الصور، فإذا استرجع أحدٌ نسخة قديمة من
    // السجل ظهرت صورها مكسورة. السجل نفسه يشير إلى ملفات، فلا يجوز أن يحذفها
    // فعل آخر. الملفات صغيرة (٥٥ كيلوبايت للصورة) والتنظيف اليدوي أأمن.
    void before;

    await audit.log({
      actor_type: 'operator',
      actor_id: req.operator.id,
      action: 'site_content.published',
      detail: { version: result.version },
    });

    await renderContent(req, res, {
      error: null,
      done: `اتنشرت النسخة ${result.version}. الصفحة الحيّة بقت كده من غير نشر جديد.`,
    });
  })
);

router.post(
  '/content/restore',
  requireOwner,
  requireCsrf,
  ah(async (req, res) => {
    const versionId = Number(req.body.version_id);
    try {
      const back = await siteContent.restore(versionId, req.operator.username);
      await renderContent(req, res, {
        error: null,
        done: `رجعت النسخة ${back.version} للمسوّدة. راجعها وانشر عشان تظهر.`,
      });
    } catch (err) {
      await renderContent(req, res, { error: err.message, done: null });
    }
  })
);

/**
 * يفكّ جسم `multipart` ويضع حقوله في `req.body` قبل فحص CSRF.
 *
 * السبب: `express.raw` يسلّم الجسم كما هو، و`_csrf` في نموذج الرفع حقل نصّي
 * داخل نفس الجسم. بدون هذه الخطوة يصل الفحص بلا رمز فيرفض كل رفع — وهو ما
 * حدث فعلًا أول مرة.
 */
function readUpload(req, res, next) {
  try {
    const parsed = multipart.parse(req.body, req.headers['content-type']);
    req.body = parsed.fields;
    req.file = parsed.file;
  } catch (err) {
    // جسم غير صالح: نكمل بحقول فارغة، فيرفضه فحص CSRF أو المعالج برسالة واضحة.
    req.body = {};
    req.file = null;
    req.uploadError = err.message;
  }
  next();
}

router.post(
  '/content/image',
  requireOwner,
  express.raw({ type: 'multipart/form-data', limit: uploads.MAX_BYTES + 65536 }),
  readUpload,
  requireCsrf,
  ah(async (req, res) => {
    const fail = async (error) => renderContent(req, res, { error, done: null });

    if (req.uploadError) return fail(req.uploadError);
    if (!req.file) return fail('مفيش صورة في الطلب.');

    const data = req.file.data;
    if (!data || data.length === 0) return fail('الصورة وصلت فاضية. جرّب تاني.');
    if (data.length > uploads.MAX_BYTES) return fail('الصورة أكبر من ٢ ميجابايت. صغّرها وجرّب تاني.');

    // النوع من البايتات لا من الاسم ولا من ترويسة المتصفح.
    const ext = multipart.sniff(data);
    if (!ext) return fail('الملف مش صورة مقبولة. المسموح: WebP أو PNG أو JPG.');

    const url = uploads.save(data, ext);

    // تُحفظ في المسوّدة فقط. المنشور يبقى على صورته القديمة حتى النشر.
    const draft = await siteContent.getDraft();
    const content = draft.content;
    const target = String(req.query.key || '').trim();

    if (target === 'hero') {
      content.hero.image = url;
    } else if (target === 'brand-wordmark' || target === 'brand-icon' || target === 'brand-share') {
      // مفاتيح الهوية الثلاثة: اسم الحقل في المحتوى هو آخر مقطع من المفتاح.
      content.brand[target.slice('brand-'.length)] = url;
    } else {
      const screen = content.screens.find((s) => s.key === target);
      if (!screen) return fail('الشاشة المطلوبة مش موجودة.');
      screen.image = url;
    }
    await siteContent.saveDraft(content, req.operator.username);
    return res.redirect(303, '/op/content?uploaded=' + encodeURIComponent(url));
  })
);

// معاينة: المسوّدة كما ستظهر، خلف تسجيل الدخول، وممنوعة من الفهرسة.
router.get(
  '/content/preview',
  requireOperator,
  ah(async (req, res) => {
    const draft = await siteContent.getDraft();
    // نفس الحقائق التي تُحقن للزائر: المعاينة تعرض المسوّدة، لا أرقامًا أخرى.
    const site = siteContent.applyFacts(draft.content, {
      days: config.prices.plans.trial.days,
      screens: facts.screens,
      live: facts.liveModules(draft.content),
      arabicDigits: domain.arabicDigits,
    });
    res.set('X-Robots-Tag', 'noindex, nofollow');
    res.render('landing', {
      page: 'landing',
      site,
      plans: plans.cards(site),
      addon: plans.addon(site),
      supportWhatsapp: config.supportWhatsapp,
      stats: [
        { value: domain.arabicDigits(facts.screens), label: 'شاشة في البرنامج' },
        { value: domain.arabicDigits(facts.liveModules(draft.content)), label: 'وحدات جاهزة الآن' },
        { value: domain.arabicDigits(config.prices.plans.trial.days), label: 'أيام تجربة' },
        { value: '٠', label: 'صف مبيعات على السيرفر' },
      ],
      governorates: content.governorates,
      currency: config.prices.currency_label_ar,
      submitted: false,
      preview: true,
    });
  })
);

router.get(
  '/login/2fa',
  ah(async (req, res) => {
    const pending = auth.readPendingFactor(req);
    if (!pending) return res.redirect('/op/login');
    const operator = await db.one('SELECT id, username, disabled FROM operators WHERE id = ?', [
      pending.operatorId,
    ]);
    if (!operator || operator.disabled) return res.redirect('/op/login');
    res.render('op/login', {
      page: 'op',
      needsCode: true,
      username: operator.username,
      next: req.query.next || '/op',
      error: null,
    });
  })
);

router.post(
  '/login/2fa',
  ah(async (req, res) => {
    const pending = auth.readPendingFactor(req);
    if (!pending) return res.redirect('/op/login');

    const operator = await db.one('SELECT * FROM operators WHERE id = ?', [pending.operatorId]);
    if (!operator || operator.disabled) return res.redirect('/op/login');

    const ip = req.ip || 'unknown';
    const gate = await throttle.gate({ username: operator.username, ip });
    if (!gate.allowed) {
      res.set('Retry-After', String(gate.retryAfter));
      return res.status(429).render('op/login', {
        page: 'op',
        needsCode: true,
        username: operator.username,
        error: lockedMessage(gate.blockedBy, gate.retryAfter),
        retryAfter: gate.retryAfter,
        next: req.body.next || '/op',
      });
    }

    const factor = await db.one(
      'SELECT secret_b32, confirmed_at, last_step FROM operator_totp WHERE operator_id = ?',
      [operator.id]
    );
    if (!factor || !factor.confirmed_at) {
      // The factor was removed between the two steps; treat the password as enough.
      auth.clearPendingFactor(res);
      return finishLogin(req, res, operator, { ip, secondFactor: 'password', nextUrl: req.body.next || '/op' });
    }

    const code = String(req.body.code || '').trim();
    if (!(await consumeSecondFactor(operator.id, factor, code))) {
      const punished = await throttle.punish({ username: operator.username, ip });
      if (punished.locked) {
        res.set('Retry-After', String(punished.retryAfter));
        return res.status(429).render('op/login', {
          page: 'op',
          needsCode: true,
          username: operator.username,
          error: lockedMessage('attempts', punished.retryAfter),
          retryAfter: punished.retryAfter,
          next: req.body.next || '/op',
        });
      }
      return res.status(401).render('op/login', {
        page: 'op',
        needsCode: true,
        username: operator.username,
        error: 'الرمز غلط أو استُخدم قبل كده.',
        next: req.body.next || '/op',
      });
    }

    await throttle.forgive({ username: operator.username, ip });
    auth.clearPendingFactor(res);
    await finishLogin(req, res, operator, { ip, secondFactor: 'totp', nextUrl: req.body.next || '/op' });
  })
);

async function finishLogin(req, res, operator, { ip, secondFactor, nextUrl }) {
  await db.q('UPDATE operators SET last_login_at = ? WHERE id = ?', [new Date(), operator.id]);
  await auth.createSession(res, 'operator', operator.id, req);
  await audit.log({
    actor_type: 'operator',
    actor_id: operator.id,
    action: 'operator.login',
    detail: { ip, second_factor: secondFactor },
  });
  res.redirect(String(nextUrl).startsWith('/op') ? nextUrl : '/op');
}

function lockedMessage(kind, seconds) {
  const where = kind === 'username' ? 'على الاسم ده' : kind === 'ip' ? 'من الجهاز ده' : '';
  return `محاولات دخول كتير ${where}. استنى ${throttle.humanizeSeconds(seconds)} وجرّب تاني.`;
}

/**
 * Accepts either a TOTP code or a recovery code. Returns true when one of them
 * is valid *and* has not been used before.
 *
 * A TOTP code is refused if its step is not newer than the last accepted one, so
 * a code shoulder-surfed inside its thirty seconds cannot be replayed.
 */
async function consumeSecondFactor(operatorId, factor, code) {
  if (!code) return false;
  const step = totp.verifyTotp(factor.secret_b32, code);
  if (step !== null) {
    const last = factor.last_step === null || factor.last_step === undefined ? -1 : Number(factor.last_step);
    if (step <= last) return false;
    const res = await db.q(
      'UPDATE operator_totp SET last_step = ? WHERE operator_id = ? AND (last_step IS NULL OR last_step < ?)',
      [step, operatorId, step]
    );
    return (res.affectedRows || 0) > 0;
  }

  // Recovery codes are single use: the UPDATE is the claim, so two simultaneous
  // attempts cannot both win.
  const hash = totp.hashRecoveryCode(code);
  const res = await db.q(
    `UPDATE operator_recovery_codes SET used_at = ?
     WHERE operator_id = ? AND code_hash = ? AND used_at IS NULL`,
    [new Date(), operatorId, hash]
  );
  if ((res.affectedRows || 0) > 0) {
    await audit.log({
      actor_type: 'operator',
      actor_id: operatorId,
      action: 'operator.recovery_code_used',
      detail: {},
    });
    return true;
  }
  return false;
}

router.post(
  '/logout',
  requireOperator,
  requireCsrf,
  ah(async (req, res) => {
    await audit.log({
      actor_type: 'operator',
      actor_id: req.operator.id,
      action: 'operator.logout',
      detail: {},
    });
    await auth.destroySession(req, res);
    res.redirect('/op/login');
  })
);

// ---------------------------------------------------------------------------
// Two-factor enrolment
//
// The secret is shown once, with an otpauth URI the operator can scan, and is
// not enforced until a code proves the authenticator actually holds it. Ten
// recovery codes are generated at that moment and shown once; only their hashes
// are stored.
// ---------------------------------------------------------------------------
async function totpState(operatorId) {
  const factor = await db.one(
    'SELECT secret_b32, confirmed_at FROM operator_totp WHERE operator_id = ?',
    [operatorId]
  );
  const remaining = factor && factor.confirmed_at
    ? await db.one(
        'SELECT COUNT(*) AS left_codes FROM operator_recovery_codes WHERE operator_id = ? AND used_at IS NULL',
        [operatorId]
      )
    : null;
  return { factor, remainingCodes: remaining ? Number(remaining.left_codes) : 0 };
}

router.get(
  '/totp',
  requireOperator,
  ah(async (req, res) => {
    const state = await totpState(req.operator.id);
    res.render('op/totp', {
      page: 'op',
      factor: state.factor,
      remainingCodes: state.remainingCodes,
      secretGrouped: state.factor && !state.factor.confirmed_at ? totp.grouped(state.factor.secret_b32) : null,
      uri:
        state.factor && !state.factor.confirmed_at
          ? totp.otpauthUri({ secret: state.factor.secret_b32, account: req.operator.username })
          : null,
      newCodes: null,
      error: null,
    });
  })
);

router.post(
  '/totp/start',
  requireOperator,
  requireCsrf,
  ah(async (req, res) => {
    const row = await db.one('SELECT pass_hash FROM operators WHERE id = ?', [req.operator.id]);
    if (!row || !(await auth.verifyPassword(String(req.body.password || ''), row.pass_hash))) {
      return res.status(403).render('message', {
        page: 'op',
        title: 'مش مسموح',
        body: 'كلمة السر غلط، فالتفعيل مابدأش.',
      });
    }
    const existing = await db.one(
      'SELECT confirmed_at FROM operator_totp WHERE operator_id = ?',
      [req.operator.id]
    );
    if (existing && existing.confirmed_at) {
      return res.redirect('/op/totp?flash=' + encodeURIComponent('التحقق بخطوتين مفعّل بالفعل.'));
    }
    const secret = totp.generateSecret();
    await db.q(
      `INSERT INTO operator_totp (operator_id, secret_b32, confirmed_at, last_step, created_at)
       VALUES (?,?,NULL,NULL,?)
       ON DUPLICATE KEY UPDATE secret_b32 = ?, confirmed_at = NULL, last_step = NULL, created_at = ?`,
      [req.operator.id, secret, new Date(), secret, new Date()]
    );
    res.redirect('/op/totp');
  })
);

router.post(
  '/totp/confirm',
  requireOperator,
  requireCsrf,
  ah(async (req, res) => {
    const factor = await db.one(
      'SELECT secret_b32, confirmed_at FROM operator_totp WHERE operator_id = ?',
      [req.operator.id]
    );
    const code = String(req.body.code || '').trim();

    if (!factor || factor.confirmed_at) {
      return res.redirect('/op/totp');
    }
    const step = totp.verifyTotp(factor.secret_b32, code);
    if (step === null) {
      return res.status(422).render('op/totp', {
        page: 'op',
        factor,
        remainingCodes: 0,
        secretGrouped: totp.grouped(factor.secret_b32),
        uri: totp.otpauthUri({ secret: factor.secret_b32, account: req.operator.username }),
        newCodes: null,
        error: 'الرمز غلط. اتأكد إن ساعة الجهاز مظبوطة وجرّب الرمز اللي ظاهر دلوقتي.',
      });
    }

    const codes = totp.generateRecoveryCodes(10);
    await db.tx(async (conn) => {
      await conn.query(
        'UPDATE operator_totp SET confirmed_at = ?, last_step = ? WHERE operator_id = ?',
        [new Date(), step, req.operator.id]
      );
      await conn.query('DELETE FROM operator_recovery_codes WHERE operator_id = ?', [req.operator.id]);
      for (const code of codes) {
        await conn.query(
          'INSERT INTO operator_recovery_codes (operator_id, code_hash, used_at, created_at) VALUES (?,?,NULL,?)',
          [req.operator.id, totp.hashRecoveryCode(code), new Date()]
        );
      }
      await audit.record(conn, {
        actor_type: 'operator',
        actor_id: req.operator.id,
        action: 'operator.totp_enrolled',
        detail: { recovery_codes: codes.length },
      });
    });

    res.render('op/totp', {
      page: 'op',
      factor: { secret_b32: factor.secret_b32, confirmed_at: new Date() },
      remainingCodes: codes.length,
      secretGrouped: null,
      uri: null,
      newCodes: codes,
      error: null,
    });
  })
);

router.post(
  '/totp/disable',
  requireOperator,
  requireCsrf,
  ah(async (req, res) => {
    const password = String(req.body.password || '');
    const row = await db.one('SELECT pass_hash FROM operators WHERE id = ?', [req.operator.id]);
    if (!row || !(await auth.verifyPassword(password, row.pass_hash))) {
      return res.status(403).render('message', {
        page: 'op',
        title: 'مش مسموح',
        body: 'كلمة السر غلط، فالتحقق بخطوتين فضل زي ما هو.',
      });
    }
    await db.tx(async (conn) => {
      await conn.query('DELETE FROM operator_recovery_codes WHERE operator_id = ?', [req.operator.id]);
      await conn.query('DELETE FROM operator_totp WHERE operator_id = ?', [req.operator.id]);
      await audit.record(conn, {
        actor_type: 'operator',
        actor_id: req.operator.id,
        action: 'operator.totp_disabled',
        detail: {},
      });
    });
    res.redirect('/op/totp?flash=' + encodeURIComponent('اتشال التحقق بخطوتين.'));
  })
);

// ---------------------------------------------------------------------------
// Shared page loader
// ---------------------------------------------------------------------------
async function loadAccountPage(accountId, extra = {}) {
  const account = await domain.accountRollup(accountId);
  if (!account) return null;
  domain.assertConsistent(account);
  const branches = await domain.branchesOf(accountId);
  const payments = await db.all(
    'SELECT id, amount_egp, method, reference, received_at, recorded_by, state, note FROM payments WHERE account_id = ? ORDER BY id DESC LIMIT 50',
    [accountId]
  );
  const addons = await db.all(
    'SELECT id, kind, seats, expires_at, status FROM addons WHERE account_id = ? ORDER BY id DESC',
    [accountId]
  );
  const trail = await audit.forAccount(accountId, 80);
  const codes = await db.all(
    'SELECT id, expires_at, used_at, created_at FROM login_codes WHERE account_id = ? ORDER BY id DESC LIMIT 5',
    [accountId]
  );
  const hasPassword = await db.one(
    'SELECT account_id, set_at FROM merchant_credentials WHERE account_id = ?',
    [accountId]
  );
  return {
    account,
    branches,
    payments,
    addons,
    trail,
    codes,
    hasPassword,
    prices: config.prices,
    ...extra,
  };
}

// ---------------------------------------------------------------------------
// Accounts
// ---------------------------------------------------------------------------
router.get(
  '/',
  requireOperator,
  ah(async (req, res) => {
    const search = String(req.query.q || '').trim();
    const status = String(req.query.status || '').trim();
    const accounts = await domain.accountList({ search, status, limit: 200 });
    accounts.forEach(domain.assertConsistent);
    const counts = await db.one(
      `SELECT COUNT(*) AS total,
              SUM(status = 'suspended') AS suspended
       FROM accounts`
    );
    res.render('op/accounts', {
      page: 'op',
      accounts,
      search,
      status,
      counts,
    });
  })
);

router.get('/accounts/new', requireOwner, (req, res) => {
  res.render('op/new-account', {
    page: 'op',
    governorates: content.governorates,
    prices: config.prices,
    error: null,
    form: {},
  });
});

router.post(
  '/accounts',
  requireOwner,
  requireCsrf,
  ah(async (req, res, next) => {
    const shopName = String(req.body.shop_name || '').trim().slice(0, 160);
    const ownerName = String(req.body.owner_name || '').trim().slice(0, 160);
    const whatsapp = domain.normalizeWhatsapp(req.body.whatsapp);
    const governorate = String(req.body.governorate || '').trim().slice(0, 64) || null;
    const plan = String(req.body.plan || 'trial');
    const branchName = String(req.body.branch_name || 'الفرع الرئيسي').trim().slice(0, 160);

    if (shopName.length < 2 || ownerName.length < 2 || !whatsapp) {
      return res.status(422).render('op/new-account', {
        page: 'op',
        governorates: content.governorates,
        prices: config.prices,
        error: 'اسم المحل، اسم المالك، ورقم واتساب صحيح — كلهم مطلوبين.',
        form: req.body,
      });
    }
    if (!Object.prototype.hasOwnProperty.call(config.prices.plans, plan)) {
      return res.status(422).render('op/new-account', {
        page: 'op',
        governorates: content.governorates,
        prices: config.prices,
        error: 'الخطة غير معروفة.',
        form: req.body,
      });
    }

    const existing = await db.one('SELECT id FROM accounts WHERE whatsapp = ?', [whatsapp]);
    if (existing) {
      return res.status(409).render('op/new-account', {
        page: 'op',
        governorates: content.governorates,
        prices: config.prices,
        error: `الرقم ده مسجل بالفعل على حساب #${existing.id}.`,
        form: req.body,
      });
    }

    const created = await db.tx(async (conn) => {
      const [acc] = await conn.query(
        'INSERT INTO accounts (shop_name, owner_name, whatsapp, governorate, plan, status, created_at) VALUES (?,?,?,?,?,?,?)',
        [shopName, ownerName, whatsapp, governorate, plan, 'active', new Date()]
      );
      const accountId = acc.insertId;
      const [br] = await conn.query(
        'INSERT INTO branches (account_id, name, pairing_code, is_hq, created_at) VALUES (?,?,?,?,?)',
        [accountId, branchName, domain.newPairingCode(), 1, new Date()]
      );
      const licence = await domain.issueLicence(conn, {
        branchId: br.insertId,
        plan,
        actor: req.operator.id,
      });
      await conn.query('UPDATE branches SET licence_id = ? WHERE id = ?', [
        licence.id,
        br.insertId,
      ]);
      await audit.record(conn, {
        actor_type: 'operator',
        actor_id: req.operator.id,
        account_id: accountId,
        action: 'account.created',
        detail: { shop_name: shopName, whatsapp, plan, branch_id: br.insertId },
      });
      await audit.record(conn, {
        actor_type: 'operator',
        actor_id: req.operator.id,
        account_id: accountId,
        action: 'licence.issued',
        detail: {
          licence_id: licence.id,
          branch_id: br.insertId,
          plan,
          expires_at: domain.iso(licence.expires_at),
        },
      });
      return { accountId, licence };
    });

    // Never put the licence key in a URL (logs, history, Referer): render
    // the account page directly, like the merchant-code issuance does.
    const page = await loadAccountPage(created.accountId, {
      issuedKey: created.licence.licence_key,
      issuedCode: null,
      flash: null,

    });
    res.render('op/account', { page: 'op', ...page });
  })
);

router.get(
  '/accounts/:id(\\d+)',
  requireOperator,
  ah(async (req, res, next) => {
    const page = await loadAccountPage(Number(req.params.id), {
      issuedKey: null,
      issuedCode: null,
      flash: req.query.flash || null,
    });
    if (!page) return next();
    res.render('op/account', { page: 'op', ...page });
  })
);

router.post(
  '/accounts/:id(\\d+)/branches',
  requireOwner,
  requireCsrf,
  ah(async (req, res, next) => {
    const accountId = Number(req.params.id);
    const account = await db.one('SELECT id, shop_name FROM accounts WHERE id = ?', [accountId]);
    if (!account) return next();
    const name = String(req.body.name || '').trim().slice(0, 160);
    if (name.length < 2) return res.redirect('/op/accounts/' + accountId + '?flash=اسم+الفرع+قصير');

    const branchId = await db.tx(async (conn) => {
      const [br] = await conn.query(
        'INSERT INTO branches (account_id, name, pairing_code, is_hq, created_at) VALUES (?,?,?,?,?)',
        [accountId, name, domain.newPairingCode(), 0, new Date()]
      );
      await audit.record(conn, {
        actor_type: 'operator',
        actor_id: req.operator.id,
        account_id: accountId,
        action: 'branch.created',
        detail: { branch_id: br.insertId, name },
      });
      return br.insertId;
    });
    res.redirect('/op/accounts/' + accountId + '?flash=' + encodeURIComponent('تم إضافة الفرع #' + branchId));
  })
);

// ---------------------------------------------------------------------------
// Licences
// ---------------------------------------------------------------------------
router.post(
  '/branches/:id(\\d+)/licence',
  requireOwner,
  requireCsrf,
  ah(async (req, res, next) => {
    const branchId = Number(req.params.id);
    const branch = await db.one(
      'SELECT b.id, b.account_id, b.name, l.id AS licence_id FROM branches b LEFT JOIN licences l ON l.branch_id = b.id WHERE b.id = ?',
      [branchId]
    );
    if (!branch) return next();
    if (branch.licence_id) {
      return res.redirect(
        '/op/accounts/' + branch.account_id + '?flash=' + encodeURIComponent('الفرع عنده ترخيص بالفعل — استخدم «تمديد».')
      );
    }
    const plan = String(req.body.plan || 'annual');
    if (!Object.prototype.hasOwnProperty.call(config.prices.plans, plan) || plan === 'trial') return next();
    await db.tx(async (conn) => {
      const licence = await domain.issueLicence(conn, {
        branchId,
        plan,
        actor: req.operator.id,
      });
      await audit.record(conn, {
        actor_type: 'operator',
        actor_id: req.operator.id,
        account_id: branch.account_id,
        action: 'licence.issued',
        detail: {
          licence_id: licence.id,
          branch_id: branchId,
          plan,
          expires_at: domain.iso(licence.expires_at),
        },
      });
    });
    res.redirect('/op/accounts/' + branch.account_id);
  })
);

router.post(
  '/licences/:id(\\d+)/extend',
  requireOwner,
  requireCsrf,
  ah(async (req, res, next) => {
    const licenceId = Number(req.params.id);
    const licence = await db.one(
      'SELECT l.*, b.account_id FROM licences l JOIN branches b ON b.id = l.branch_id WHERE l.id = ?',
      [licenceId]
    );
    if (!licence) return next();
    if (licence.status === 'suspended' || licence.status === 'revoked') {
      return res.redirect(
        '/op/accounts/' + licence.account_id + '?flash=' + encodeURIComponent('الترخيص موقوف/ملغي — التمديد مش هيشغّله. استخدم إعادة التفعيل الأول لو ده المقصود.')
      );
    }
    const days = Number(req.body.days);
    if (![7, 30, 90, 180, 365].includes(days)) {
      return res.redirect(
        '/op/accounts/' + licence.account_id + '?flash=' + encodeURIComponent('عدد أيام غير مسموح.')
      );
    }
    let result;
    try {
      result = await db.tx(async (conn) => {
      const out = await domain.extendLicence(conn, licence, days);
      await audit.record(conn, {
        actor_type: 'operator',
        actor_id: req.operator.id,
        account_id: licence.account_id,
        action: 'licence.extended',
        detail: {
          licence_id: licenceId,
          days,
          from: domain.iso(out.from),
          to: domain.iso(out.expires),
        },
      });
      return out;
      });
    } catch (err) {
      return res.redirect('/op/accounts/' + licence.account_id +
        '?flash=' + encodeURIComponent('التمديد مرفوض: ' + err.message));
    }
    res.redirect(
      '/op/accounts/' +
        licence.account_id +
        '?flash=' +
        encodeURIComponent('تم التمديد لحد ' + domain.dateOnly(result.expires))
    );
  })
);

// Destructive: confirmation screen first, then a POST that demands a reason.
router.get(
  '/licences/:id(\\d+)/stop',
  requireOwner,
  ah(async (req, res, next) => {
    const licence = await db.one(
      `SELECT l.*, b.account_id, b.name AS branch_name, a.shop_name
       FROM licences l JOIN branches b ON b.id = l.branch_id JOIN accounts a ON a.id = b.account_id
       WHERE l.id = ?`,
      [Number(req.params.id)]
    );
    if (!licence) return next();
    res.render('op/stop-licence', {
      page: 'op',
      licence,
      mode: req.query.mode === 'revoke' ? 'revoke' : 'suspend',
      error: null,
      reason: '',
    });
  })
);

router.post(
  '/licences/:id(\\d+)/stop',
  requireOwner,
  requireCsrf,
  ah(async (req, res, next) => {
    const licence = await db.one(
      `SELECT l.*, b.account_id, b.name AS branch_name, a.shop_name
       FROM licences l JOIN branches b ON b.id = l.branch_id JOIN accounts a ON a.id = b.account_id
       WHERE l.id = ?`,
      [Number(req.params.id)]
    );
    if (!licence) return next();

    const mode = req.body.mode === 'revoke' ? 'revoke' : 'suspend';
    const reason = String(req.body.reason || '').trim();
    const confirmed = req.body.confirm === 'yes';

    if (!confirmed || reason.length < 5) {
      return res.status(422).render('op/stop-licence', {
        page: 'op',
        licence,
        mode,
        error: 'لازم تأكيد الإجراء وكتابة سبب واضح (٥ حروف على الأقل).',
        reason,
      });
    }

    await db.tx(async (conn) => {
      await conn.query('UPDATE licences SET status = ? WHERE id = ?', [
        mode === 'revoke' ? 'revoked' : 'suspended',
        licence.id,
      ]);
      await audit.record(conn, {
        actor_type: 'operator',
        actor_id: req.operator.id,
        account_id: licence.account_id,
        action: mode === 'revoke' ? 'licence.revoked' : 'licence.suspended',
        detail: { licence_id: licence.id, branch_id: licence.branch_id },
        reason,
      });
    });
    res.redirect(
      '/op/accounts/' +
        licence.account_id +
        '?flash=' +
        encodeURIComponent(mode === 'revoke' ? 'تم إلغاء الترخيص.' : 'تم إيقاف الترخيص.')
    );
  })
);

router.post(
  '/licences/:id(\\d+)/reactivate',
  requireOwner,
  requireCsrf,
  ah(async (req, res, next) => {
    const licence = await db.one(
      'SELECT l.*, b.account_id FROM licences l JOIN branches b ON b.id = l.branch_id WHERE l.id = ?',
      [Number(req.params.id)]
    );
    if (!licence) return next();
    if (licence.status === 'revoked') {
      return res.redirect('/op/accounts/' + licence.account_id +
        '?flash=' + encodeURIComponent('الترخيص الملغي نهائي — اصدر ترخيص جديد.'));
    }
    await db.tx(async (conn) => {
      const expired =
        licence.expires_at && new Date(licence.expires_at).getTime() <= Date.now();
      await conn.query('UPDATE licences SET status = ? WHERE id = ?', [
        expired ? 'expired' : 'active',
        licence.id,
      ]);
      await audit.record(conn, {
        actor_type: 'operator',
        actor_id: req.operator.id,
        account_id: licence.account_id,
        action: 'licence.reactivated',
        detail: { licence_id: licence.id, resulting_status: expired ? 'expired' : 'active' },
      });
    });
    res.redirect(
      '/op/accounts/' +
        licence.account_id +
        '?flash=' +
        encodeURIComponent(
          'تم إرجاع الترخيص. ' +
            (licence.expires_at && new Date(licence.expires_at).getTime() <= Date.now()
              ? 'بس تاريخه فات، فمحتاج تمديد.'
              : '')
        )
    );
  })
);

// Re-key: a replaced PC. Clearing the fingerprint is the whole operation; the
// next activation binds the new machine. It is logged with the old fingerprint.
router.get(
  '/licences/:id(\\d+)/rekey',
  requireOwner,
  ah(async (req, res, next) => {
    const licence = await db.one(
      `SELECT l.*, b.account_id, b.name AS branch_name, a.shop_name
       FROM licences l JOIN branches b ON b.id = l.branch_id JOIN accounts a ON a.id = b.account_id
       WHERE l.id = ?`,
      [Number(req.params.id)]
    );
    if (!licence) return next();
    res.render('op/rekey-licence', { page: 'op', licence, error: null, reason: '' });
  })
);

router.post(
  '/licences/:id(\\d+)/rekey',
  requireOwner,
  requireCsrf,
  ah(async (req, res, next) => {
    const licence = await db.one(
      `SELECT l.*, b.account_id, b.name AS branch_name, a.shop_name
       FROM licences l JOIN branches b ON b.id = l.branch_id JOIN accounts a ON a.id = b.account_id
       WHERE l.id = ?`,
      [Number(req.params.id)]
    );
    if (!licence) return next();
    const reason = String(req.body.reason || '').trim();
    if (reason.length < 5) {
      return res.status(422).render('op/rekey-licence', {
        page: 'op',
        licence,
        error: 'اكتب سبب إعادة الربط (٥ حروف على الأقل).',
        reason,
      });
    }
    await db.tx(async (conn) => {
      // Clear the WHOLE binding. Clearing only the fingerprint left
      // device_install_id/device_parts behind, so a modern client on the
      // replacement PC still conflicted and rekey silently did nothing.
      await conn.query(
        `UPDATE licences SET device_fingerprint = NULL, device_install_id = NULL,
                device_parts = NULL, activated_at = NULL WHERE id = ?`,
        [licence.id]
      );
      await audit.record(conn, {
        actor_type: 'operator',
        actor_id: req.operator.id,
        account_id: licence.account_id,
        action: 'licence.rekeyed',
        detail: {
          licence_id: licence.id,
          old_fingerprint: licence.device_fingerprint,
          old_install_id: licence.device_install_id || null,
        },
        reason,
      });
    });
    res.redirect(
      '/op/accounts/' +
        licence.account_id +
        '?flash=' +
        encodeURIComponent('تم فك ربط الجهاز. المفتاح هيتربط بأول جهاز يفعّله.')
    );
  })
);

// ---------------------------------------------------------------------------
// Payments, refunds, conversion, merchant codes
// ---------------------------------------------------------------------------
router.post(
  '/accounts/:id(\\d+)/payments',
  requireOwner,
  requireCsrf,
  ah(async (req, res, next) => {
    const accountId = Number(req.params.id);
    const account = await db.one('SELECT id FROM accounts WHERE id = ?', [accountId]);
    if (!account) return next();
    const amount = Number(req.body.amount_egp);
    const method = String(req.body.method || '');
    const reference = String(req.body.reference || '').trim().slice(0, 120);
    const state = req.body.state === 'pending' ? 'pending' : 'confirmed';

    if (!(amount > 0) || amount > 10000000 ||
        !Object.prototype.hasOwnProperty.call(config.prices.payment_methods, method) ||
        reference.length < 2) {
      return res.redirect(
        '/op/accounts/' + accountId + '?flash=' + encodeURIComponent('بيانات الدفعة ناقصة.')
      );
    }

    const duplicate = await db.one(
      "SELECT id FROM payments WHERE account_id = ? AND reference = ? AND state IN ('pending','confirmed') LIMIT 1",
      [accountId, reference]
    );
    if (duplicate) {
      return res.redirect(
        '/op/accounts/' + accountId + '?flash=' + encodeURIComponent('الريفيرنس ده مسجل قبل كده على الحساب ده.')
      );
    }
    try {
    await db.tx(async (conn) => {
      const [pay] = await conn.query(
        'INSERT INTO payments (account_id, amount_egp, method, reference, received_at, recorded_by, state) VALUES (?,?,?,?,?,?,?)',
        [accountId, amount, method, reference, new Date(), 'operator:' + req.operator.username, state]
      );
      await audit.record(conn, {
        actor_type: 'operator',
        actor_id: req.operator.id,
        account_id: accountId,
        action: 'payment.recorded',
        detail: { payment_id: pay.insertId, amount_egp: amount, method, reference, state },
      });
    });
    } catch (err) {
      // UNIQUE(method, reference) race / cross-account duplicate: friendly
      // flash, not a 500 (schema key is wider than the pre-check above).
      if (err && (err.code === 'ER_DUP_ENTRY' || err.errno === 1062)) {
        return res.redirect(
          '/op/accounts/' + accountId + '?flash=' + encodeURIComponent('الريفيرنس ده مسجل قبل كده.')
        );
      }
      throw err;
    }
    res.redirect(
      '/op/accounts/' + accountId + '?flash=' + encodeURIComponent('تم تسجيل الدفعة ' + domain.money(amount) + ' ج.م')
    );
  })
);

router.post(
  '/payments/:id(\\d+)/confirm',
  requireOwner,
  requireCsrf,
  ah(async (req, res, next) => {
    const payment = await db.one('SELECT * FROM payments WHERE id = ?', [Number(req.params.id)]);
    if (!payment) return next();
    await db.tx(async (conn) => {
      // Only pending -> confirmed. Confirming a refunded payment used to
      // resurrect it; double-confirm wrote duplicate audit rows. The CAS
      // makes a double submit a no-op. NOTE: confirming still does not
      // extend/convert the licence — that remains a separate operator act
      // (see NOTES.md); do not let the UI imply otherwise.
      const [upd] = await conn.query(
        "UPDATE payments SET state = 'confirmed' WHERE id = ? AND state = 'pending'",
        [payment.id]
      );
      if (!res.affectedRows) return;

      await audit.record(conn, {
        actor_type: 'operator',
        actor_id: req.operator.id,
        account_id: payment.account_id,
        action: 'payment.confirmed',
        detail: { payment_id: payment.id, amount_egp: Number(payment.amount_egp) },
      });
    });
    res.redirect('/op/accounts/' + payment.account_id);
  })
);

router.get(
  '/payments/:id(\\d+)/refund',
  requireOwner,
  ah(async (req, res, next) => {
    const payment = await db.one(
      `SELECT p.*, a.shop_name FROM payments p JOIN accounts a ON a.id = p.account_id WHERE p.id = ?`,
      [Number(req.params.id)]
    );
    if (!payment) return next();
    const ageDays = Math.floor((Date.now() - new Date(payment.received_at).getTime()) / 86400000);
    res.render('op/refund-payment', {
      page: 'op',
      payment,
      ageDays,
      windowDays: config.refundWindowDays,
      eligible: ageDays >= 0 && ageDays <= config.refundWindowDays && payment.state === 'confirmed',
      error: null,
      reason: '',
    });
  })
);

router.post(
  '/payments/:id(\\d+)/refund',
  requireOwner,
  requireCsrf,
  ah(async (req, res, next) => {
    const payment = await db.one(
      `SELECT p.*, a.shop_name FROM payments p JOIN accounts a ON a.id = p.account_id WHERE p.id = ?`,
      [Number(req.params.id)]
    );
    if (!payment) return next();
    const ageDays = Math.floor((Date.now() - new Date(payment.received_at).getTime()) / 86400000);
    const reason = String(req.body.reason || '').trim();
    const eligible = ageDays >= 0 && ageDays <= config.refundWindowDays && payment.state === 'confirmed';

    if (!eligible || reason.length < 5 || req.body.confirm !== 'yes') {
      return res.status(422).render('op/refund-payment', {
        page: 'op',
        payment,
        ageDays,
        windowDays: config.refundWindowDays,
        eligible,
        error: !eligible
          ? `الاسترداد متاح خلال ${config.refundWindowDays} يوم من الاستلام. الدفعة عمرها ${ageDays} يوم.`
          : 'لازم تأكيد وسبب مكتوب (٥ حروف على الأقل).',
        reason,
      });
    }

    await db.tx(async (conn) => {
      const [res] = await conn.query(
        "UPDATE payments SET state = 'refunded' WHERE id = ? AND state = 'confirmed'",
        [payment.id]
      );
      if (!res.affectedRows) throw new Error('payment state changed; refund aborted');

      await audit.record(conn, {
        actor_type: 'operator',
        actor_id: req.operator.id,
        account_id: payment.account_id,
        action: 'payment.refunded',
        detail: { payment_id: payment.id, amount_egp: Number(payment.amount_egp), age_days: ageDays },
        reason,
      });
    });
    res.redirect('/op/accounts/' + payment.account_id);
  })
);

router.post(
  '/accounts/:id(\\d+)/convert',
  requireOwner,
  requireCsrf,
  ah(async (req, res, next) => {
    const accountId = Number(req.params.id);
    const plan = String(req.body.plan || '');
    if (!['annual', 'lifetime'].includes(plan)) return next();
    const account = await db.one('SELECT id FROM accounts WHERE id = ?', [accountId]);
    if (!account) return next();

    await db.tx(async (conn) => {
      await conn.query('UPDATE accounts SET plan = ? WHERE id = ?', [plan, accountId]);
      const [licences] = await conn.query(
        `SELECT l.id, l.plan FROM licences l JOIN branches b ON b.id = l.branch_id
         WHERE b.account_id = ? AND l.plan = 'trial'
           AND l.status IN ('active','expired') FOR UPDATE`,

        [accountId]
      );
      for (const l of licences) {
        const started = new Date();
        const days = domain.planDays(plan);
        const expires = days === null ? null : domain.addDays(started, days);
        await conn.query(
          `UPDATE licences SET plan = ?, started_at = ?, expires_at = ?,
                  update_entitlement_until = ?, status = ?
            WHERE id = ? AND plan = 'trial' AND status IN ('active','expired')`,
          [plan, started, expires, domain.entitlementFor(plan, started, expires), 'active', l.id]
        );
      }
      await audit.record(conn, {
        actor_type: 'operator',
        actor_id: req.operator.id,
        account_id: accountId,
        action: 'account.converted',
        detail: { to_plan: plan, converted_licences: licences.map((l) => l.id) },
      });
      // If this account began life as a trial, close the trial out with its own
      // row, so the funnel has a start and an end and not just a start.
      await licences.markTrialConverted(conn, accountId, plan);
    });
    res.redirect('/op/accounts/' + accountId + '?flash=' + encodeURIComponent('تم التحويل لخطة ' + plan));
  })
);

router.post(
  '/accounts/:id(\\d+)/code',
  requireOwner,
  requireCsrf,
  ah(async (req, res, next) => {
    const accountId = Number(req.params.id);
    const account = await db.one('SELECT id, whatsapp FROM accounts WHERE id = ?', [accountId]);
    if (!account) return next();

    const code = crypto.randomBytes(6).toString('hex').toUpperCase(); // 12 hex chars (48 bits), was 8 (32 bits)
    const hash = crypto.createHash('sha256').update(code).digest('hex');
    const expires = new Date(Date.now() + 24 * 60 * 60 * 1000);
    await db.tx(async (conn) => {
      // One live code per account: issuing a new one kills every older
      // unused code instead of leaving several valid doors open.
      await conn.query(
        'UPDATE login_codes SET used_at = ? WHERE account_id = ? AND used_at IS NULL',
        [new Date(), accountId]
      );
      await conn.query(
        'INSERT INTO login_codes (account_id, code_hash, expires_at, issued_by, created_at) VALUES (?,?,?,?,?)',
        [accountId, hash, expires, req.operator.id, new Date()]
      );
      await audit.record(conn, {
        actor_type: 'operator',
        actor_id: req.operator.id,
        account_id: accountId,
        action: 'merchant.code_issued',
        detail: { expires_at: domain.iso(expires) },
      });
    });

    const page = await loadAccountPage(accountId, {
      issuedKey: null,
      issuedCode: code,
      flash: null,
    });
    res.render('op/account', { page: 'op', ...page });
  })
);

// ---------------------------------------------------------------------------
// Releases
// ---------------------------------------------------------------------------
router.get(
  '/releases',
  requireOperator,
  ah(async (req, res) => {
    const releases = await db.all(
      'SELECT id, version, released_at, min_supported, forced, url, sha256, notes FROM releases ORDER BY released_at DESC, id DESC'
    );
    res.render('op/releases', { page: 'op', releases, error: null, form: {} });
  })
);

router.post(
  '/releases',
  requireOwner,
  requireCsrf,
  ah(async (req, res) => {
    const version = String(req.body.version || '').trim().slice(0, 32);
    const minSupported = String(req.body.min_supported || '').trim().slice(0, 32);
    const url = String(req.body.url || '').trim().slice(0, 255);
    const sha256 = String(req.body.sha256 || '').trim().toLowerCase();
    const forced = req.body.forced === 'on' || req.body.forced === '1';
    const notes = String(req.body.notes || '').trim().slice(0, 500) || null;

    const problems = [];
    if (!/^\d+\.\d+\.\d+$/.test(version)) problems.push('رقم النسخة لازم يكون 1.2.3');
    if (!/^\d+\.\d+\.\d+$/.test(minSupported)) problems.push('أقل نسخة مدعومة لازم تكون 1.2.3');
    if (!/^https:\/\/\S+$/.test(url)) problems.push('رابط التحميل لازم يبدأ بـ https://');
    if (!/^[0-9a-f]{64}$/.test(sha256)) problems.push('sha256 لازم يكون 64 حرف hex');

    if (problems.length) {
      const releases = await db.all(
        'SELECT id, version, released_at, min_supported, forced, url, sha256, notes FROM releases ORDER BY released_at DESC, id DESC'
      );
      return res.status(422).render('op/releases', {
        page: 'op',
        releases,
        error: problems.join(' · '),
        form: req.body,
      });
    }

    await db.tx(async (conn) => {
      const [rel] = await conn.query(
        'INSERT INTO releases (version, released_at, min_supported, forced, url, sha256, notes, created_at) VALUES (?,?,?,?,?,?,?,?)',
        [version, new Date(), minSupported, forced ? 1 : 0, url, sha256, notes, new Date()]
      );
      await audit.record(conn, {
        actor_type: 'operator',
        actor_id: req.operator.id,
        action: 'release.published',
        detail: { release_id: rel.insertId, version, min_supported: minSupported, forced },
      });
    });
    res.redirect('/op/releases');
  })
);

// ---------------------------------------------------------------------------
// Leads
// ---------------------------------------------------------------------------
router.get(
  '/leads',
  requireOperator,
  ah(async (req, res) => {
    const leads = await db.all(
      'SELECT id, shop_name, whatsapp, governorate, source, created_at, state, note FROM leads ORDER BY id DESC LIMIT 200'
    );
    res.render('op/leads', { page: 'op', leads });
  })
);

router.post(
  '/leads/:id(\\d+)/state',
  requireOperator,
  requireCsrf,
  ah(async (req, res, next) => {
    const id = Number(req.params.id);
    const state = String(req.body.state || '');
    if (!['new', 'contacted', 'won', 'dropped'].includes(state)) return next();
    const lead = await db.one('SELECT id, shop_name FROM leads WHERE id = ?', [id]);
    if (!lead) return next();
    await db.tx(async (conn) => {
      await conn.query('UPDATE leads SET state = ? WHERE id = ?', [state, id]);
      await audit.record(conn, {
        actor_type: 'operator',
        actor_id: req.operator.id,
        action: 'lead.state_changed',
        detail: { lead_id: id, state, shop_name: lead.shop_name },
      });
    });
    res.redirect('/op/leads');
  })
);

// ---------------------------------------------------------------------------
// Diagnostics
// ---------------------------------------------------------------------------
router.get(
  '/diagnostics',
  requireOwner,
  ah(async (req, res) => {
    const last = await db.one('SELECT id, job, ran_at, detail FROM cron_runs ORDER BY id DESC LIMIT 1');
    const counts = await db.one(
      `SELECT (SELECT COUNT(*) FROM accounts) AS accounts,
              (SELECT COUNT(*) FROM branches) AS branches,
              (SELECT COUNT(*) FROM licences) AS licences,
              (SELECT COUNT(*) FROM payments) AS payments,
              (SELECT COUNT(*) FROM leads) AS leads,
              (SELECT COUNT(*) FROM audit) AS audit_rows`
    );
    const trail = await audit.recent(30);
    const recentCron = await db.all('SELECT id, ran_at, detail FROM cron_runs ORDER BY id DESC LIMIT 12');
    res.render('op/diagnostics', {
      page: 'op',
      last,
      counts,
      trail,
      recentCron,
      version: config.version,
      node: process.version,
      uptime: Math.round(process.uptime()),
      dbName: config.db.database,
    });
  })
);

module.exports = router;
