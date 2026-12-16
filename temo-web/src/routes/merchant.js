'use strict';
// Merchant panel. Identity is the WhatsApp number. There is no email, and we do
// not run a WhatsApp gateway, so the first credential is a one-time code the
// operator hands over out of band; the merchant then sets a password.
//
// Isolation rule: every branch and payment lookup carries account_id in its
// WHERE clause. A miss is a 404 — never a 403 that confirms the id exists.
const crypto = require('node:crypto');
const express = require('express');
const db = require('../db');
const config = require('../config');
const auth = require('../auth');
const audit = require('../audit');
const domain = require('../domain');
const ratelimit = require('../ratelimit');
const plans = require('../plans');

const router = express.Router();
const ah = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

// Per-account throttle bucket, hashed so phone numbers are not stored as
// rate-limit keys. IP-only limits are defeated by distributed guessing
// (and were defeated outright by spoofed X-Forwarded-For before the
// trust-proxy fix); the account bucket is the one that protects the code /
// password itself.
function accountBucket(kind, whatsapp) {
  const digest = crypto.createHash('sha256').update(String(whatsapp || '')).digest('hex').slice(0, 32);
  return kind + ':' + digest;
}

router.use(
  ah(async (req, res, next) => {
    const session = await auth.getSession(req);
    if (session && session.actor_type === 'merchant') {
      const account = await db.one(
        'SELECT id, shop_name, owner_name, whatsapp, governorate, plan, status FROM accounts WHERE id = ?',
        [session.actor_id]
      );
      if (account && account.status !== 'closed') {
        req.account = account;
        req.session = session;
        res.locals.account = account;
        res.locals.csrf = auth.csrfToken(session.token);
        res.locals.hasPassword = Boolean(
          await db.one('SELECT account_id FROM merchant_credentials WHERE account_id = ?', [account.id])
        );
      }
    }
    next();
  })
);

function requireMerchant(req, res, next) {
  if (!req.account) return res.redirect('/m/login');
  if (!res.locals.hasPassword && req.path !== '/password') return res.redirect('/m/password');
  next();
}

// سقف إعلانات دفع معلّقة لكل حساب: مرجع فريد كل مرة كان يفيض قائمة مراجعة المشغّل.
async function pendingPaymentCapReached(accountId) {
  const row = await db.one(
    "SELECT COUNT(*) AS n FROM payments WHERE account_id = ? AND state = 'pending'",
    [accountId]
  );
  return row && Number(row.n) >= 5;
}

function requireCsrf(req, res, next) {
  if (!req.session || !auth.checkCsrf(req, req.session)) {
    return res.status(400).render('message', {
      page: 'm',
      title: 'الصفحة انتهت',
      body: 'الفورم ده انتهى صلاحيته. حدّث الصفحة وجرّب تاني.',
    });
  }
  next();
}

function supportHref(account) {
  const support = domain.supportWhatsapp();
  if (!support) return null;
  const text = `أهلًا، أنا ${account.shop_name} (حساب #${account.id}). محتاج مساعدة في Temo.`;
  return domain.waLink(support, text);
}

// A branch row from the DB carries the licence columns flat; branchState wants
// one object. Keeping the mapping in one place stops the renew page and the
// dashboard from disagreeing about the same branch.
function stateOf(branch) {
  if (!branch || !branch.licence_id) return 'unlicensed';
  return domain.branchState({
    status: branch.licence_status,
    plan: branch.plan,
    expires_at: branch.expires_at,
  });
}

// ---------------------------------------------------------------------------
// Sign in
// ---------------------------------------------------------------------------
router.get('/login', (req, res) => {
  if (req.account) return res.redirect('/m');
  res.render('m/login', { page: 'm', error: null, whatsapp: '' });
});

router.post(
  '/login',
  ah(async (req, res) => {
    const ip = req.ip || 'unknown';
    const limit = await ratelimit.hit('m-login:' + ip, 10, 300);
    if (!limit.allowed) {
      return res.status(429).render('m/login', {
        page: 'm',
        error: 'محاولات كتير. استنى خمس دقايق وجرّب تاني.',
        whatsapp: req.body.whatsapp || '',
      });
    }
    const whatsapp = domain.normalizeWhatsapp(req.body.whatsapp);
    const accountLimit = await ratelimit.hit(accountBucket('m-login-acct', whatsapp), 10, 900);
    if (!accountLimit.allowed) {
      return res.status(429).render('m/login', {
        page: 'm',
        error: 'محاولات كتير على الحساب ده. استنى شوية وجرّب تاني.',
        whatsapp: req.body.whatsapp || '',
      });
    }
    const password = String(req.body.password || '');
    const account = whatsapp
      ? await db.one('SELECT id, shop_name, status FROM accounts WHERE whatsapp = ?', [whatsapp])
      : null;
    const creds = account
      ? await db.one('SELECT * FROM merchant_credentials WHERE account_id = ?', [account.id])
      : null;

    const passwordOk = await auth.verifyPasswordOrDummy(password, creds ? creds.pass_hash : null);
    if (!account || !creds || !passwordOk) {
      return res.status(401).render('m/login', {
        page: 'm',
        error: 'الرقم أو كلمة السر غلط. لو أول مرة، استخدم الكود اللي بعتناه.',
        whatsapp: req.body.whatsapp || '',
      });
    }
    if (account.status === 'closed') {
      return res.status(403).render('m/login', {
        page: 'm',
        error: 'الحساب ده مقفول. كلّم الدعم.',
        whatsapp: req.body.whatsapp || '',
      });
    }

    await db.q('UPDATE merchant_credentials SET last_login_at = ? WHERE account_id = ?', [
      new Date(),
      account.id,
    ]);
    await auth.createSession(res, 'merchant', account.id, req);
    await audit.log({
      actor_type: 'merchant',
      actor_id: account.id,
      account_id: account.id,
      action: 'merchant.login',
      detail: { ip },
    });
    res.redirect('/m');
  })
);

// First use: number + operator-issued one-time code.
router.get('/first', (req, res) => {
  res.render('m/first', { page: 'm', error: null, whatsapp: req.query.w || '' });
});

router.post(
  '/first',
  ah(async (req, res) => {
    const ip = req.ip || 'unknown';
    const limit = await ratelimit.hit('m-code:' + ip, 10, 300);
    if (!limit.allowed) {
      return res.status(429).render('m/first', {
        page: 'm',
        error: 'محاولات كتير. استنى خمس دقايق.',
        whatsapp: req.body.whatsapp || '',
      });
    }
    const whatsapp = domain.normalizeWhatsapp(req.body.whatsapp);
    const accountLimit = await ratelimit.hit(accountBucket('m-code-acct', whatsapp), 5, 900);
    if (!accountLimit.allowed) {
      return res.status(429).render('m/first', {
        page: 'm',
        error: 'محاولات كتير على الحساب ده. استنى شوية وجرّب تاني.',
        whatsapp: req.body.whatsapp || '',
      });
    }
    const code = String(req.body.code || '').trim().toUpperCase();
    if (!whatsapp || !/^[A-F0-9]{8,12}$/.test(code)) {
      return res.status(422).render('m/first', {
        page: 'm',
        error: 'اكتب رقم الواتساب والكود زي ما وصلك.',
        whatsapp: req.body.whatsapp || '',
      });
    }

    const account = await db.one(
      'SELECT id, shop_name, status FROM accounts WHERE whatsapp = ?',
      [whatsapp]
    );
    if (!account || account.status === 'closed') {
      // Same answer as a wrong code: do not confirm whether a number is
      // registered (or closed) to an unauthenticated caller.
      return res.status(401).render('m/first', {
        page: 'm',
        error: 'الرقم أو الكود غلط أو الكود انتهت صلاحيته. كلّم الدعم يبعتلك كود جديد.',
        whatsapp: req.body.whatsapp || '',
      });
    }

    const hash = crypto.createHash('sha256').update(code).digest('hex');
    const row = await db.one(
      `SELECT id FROM login_codes
       WHERE account_id = ? AND code_hash = ? AND used_at IS NULL AND expires_at > UTC_TIMESTAMP()
       ORDER BY id DESC LIMIT 1`,
      [account.id, hash]
    );
    if (!row) {
      return res.status(401).render('m/first', {
        page: 'm',
        error: 'الكود غلط أو انتهت صلاحيته. كلّم الدعم يبعتلك كود جديد.',
        whatsapp: req.body.whatsapp || '',
      });
    }

    let claimed = false;
    await db.tx(async (conn) => {
      // Atomic claim: the conditional UPDATE is the single-use guarantee.
      // The previous unconditional update let concurrent replays of the
      // same code each mint a session.
      const [upd] = await conn.query(
        'UPDATE login_codes SET used_at = ? WHERE id = ? AND used_at IS NULL AND expires_at > UTC_TIMESTAMP()',
        [new Date(), row.id]
      );
      claimed = upd.affectedRows > 0;
      if (!claimed) return;
      await audit.record(conn, {
        actor_type: 'merchant',
        actor_id: account.id,
        account_id: account.id,
        action: 'merchant.code_used',
        detail: { code_id: row.id, ip },
      });
    });

    if (!claimed) {
      return res.status(401).render('m/first', {
        page: 'm',
        error: 'الكود غلط أو انتهت صلاحيته. كلّم الدعم يبعتلك كود جديد.',
        whatsapp: req.body.whatsapp || '',
      });
    }
    await auth.createSession(res, 'merchant', account.id, req);
    res.redirect('/m/password');
  })
);

router.get('/password', requireMerchant, (req, res) => {
  res.render('m/password', { page: 'm', error: null });
});

router.post(
  '/password',
  requireMerchant,
  requireCsrf,
  ah(async (req, res) => {
    const password = String(req.body.password || '');
    const confirm = String(req.body.confirm || '');
    // Changing an existing password requires the current one: otherwise a
    // stolen 30-day session silently locks the real merchant out.
    const pwHit = await ratelimit.hit('m-pwcheck:' + req.account.id, 20, 900);
    if (!pwHit.allowed) {
      res.set('Retry-After', String(pwHit.resetIn));
      return res.status(429).render('m/password', { page: 'm', error: 'محاولات كتير. استنى شوية وجرّب تاني.' });
    }
    const existing = await db.one(
      'SELECT pass_hash FROM merchant_credentials WHERE account_id = ?',
      [req.account.id]
    );
    if (existing) {
      const currentOk = await auth.verifyPassword(
        String(req.body.current || ''),
        existing.pass_hash
      );
      if (!currentOk) {
        return res.status(403).render('m/password', {
          page: 'm',
          error: 'كلمة السر الحالية غلط.',
        });
      }
    }
    if (password.length < 8 || password.length > 256) {
      return res.status(422).render('m/password', {
        page: 'm',
        error: 'كلمة السر لازم ٨ حروف على الأقل و٢٥٦ على الأكثر.',
      });
    }
    if (password !== confirm) {
      return res.status(422).render('m/password', { page: 'm', error: 'الكلمتين مش زي بعض.' });
    }
    const hash = await auth.hashPassword(password);
    const now = new Date();
    await db.tx(async (conn) => {
      // No VALUES() here: it is deprecated on MySQL 8.0.20+ and its behaviour
      // under aliasing has already changed once. Passing the values twice costs
      // nothing and means the same statement on both engines.
      await conn.query(
        `INSERT INTO merchant_credentials (account_id, pass_hash, set_at) VALUES (?,?,?)
         ON DUPLICATE KEY UPDATE pass_hash = ?, set_at = ?`,
        [req.account.id, hash, now, hash, now]
      );
      await audit.record(conn, {
        actor_type: 'merchant',
        actor_id: req.account.id,
        account_id: req.account.id,
        action: 'merchant.password_set',
        detail: {},
      });
    });
    // Always revoke + rotate, including first set: the session minted by the
    // one-time code must not survive as the long-lived credential session.
    await db.q('DELETE FROM sessions WHERE actor_type = ? AND actor_id = ?', [
      'merchant',
      req.account.id,
    ]);
    await auth.createSession(res, 'merchant', req.account.id, req);
    res.redirect('/m');
  })
);

router.post(
  '/logout',
  requireMerchant,
  requireCsrf,
  ah(async (req, res) => {
    await auth.destroySession(req, res);
    res.redirect('/m/login');
  })
);

// ---------------------------------------------------------------------------
// Dashboard
// ---------------------------------------------------------------------------
router.get(
  '/',
  requireMerchant,
  ah(async (req, res) => {
    const account = await domain.accountRollup(req.account.id);
    const branches = await domain.branchesOf(req.account.id);
    const addons = await db.all(
      'SELECT id, kind, seats, expires_at, status FROM addons WHERE account_id = ? ORDER BY id DESC',
      [req.account.id]
    );
    const pending = await db.one(
      "SELECT COUNT(*) AS n FROM payments WHERE account_id = ? AND state = 'pending'",
      [req.account.id]
    );
    const backups = await domain.hubBackupsFor(req.account.id, 5);
    res.render('m/home', {
      page: 'm',
      account,
      branches,
      addons,
      pendingCount: pending ? Number(pending.n) : 0,
      backups,
      daysLeft: domain.daysLeft,
      flash: req.query.flash || null,
      support: supportHref(req.account),
      addonPrice: Object.entries(config.prices.addons)[0]
        ? {
            kind: Object.entries(config.prices.addons)[0][0],
            ...Object.entries(config.prices.addons)[0][1],
            amount: domain.money(Object.entries(config.prices.addons)[0][1].amount_egp),
          }
        : null,
      currency: config.prices.currency_label_ar,
    });
  })
);

// ---------------------------------------------------------------------------
// Renew — amounts come from config, never from a template
// ---------------------------------------------------------------------------
router.get(
  '/renew/:branchId(\\d+)',
  requireMerchant,
  ah(async (req, res, next) => {
    const branch = await db.one(
      `SELECT b.id, b.name, b.is_hq, l.id AS licence_id, l.plan, l.expires_at, l.status AS licence_status
       FROM branches b LEFT JOIN licences l ON l.branch_id = b.id
       WHERE b.id = ? AND b.account_id = ?`,
      [Number(req.params.branchId), req.account.id]
    );
    if (!branch) return next(); // 404, not 403: nothing confirms the id exists

    const options = Object.entries(config.prices.plans)
      .filter(([key]) => key !== 'trial')
      .map(([key, plan]) => ({
        key,
        label_ar: plan.label_ar,
        amount: domain.money(plan.amount_egp),
        per: plan.per,
        days: plan.days,
      }));

    res.render('m/renew', {
      page: 'm',
      branch,
      state: stateOf(branch),
      options,
      methods: config.prices.payment_methods,
      targets: config.paymentTargets,
      currency: config.prices.currency_label_ar,
      error: null,
      form: {},
    });
  })
);

router.post(
  '/renew/:branchId(\\d+)',
  requireMerchant,
  requireCsrf,
  ah(async (req, res, next) => {
    const branch = await db.one(
      `SELECT b.id, b.name, b.is_hq, l.id AS licence_id, l.plan, l.expires_at, l.status AS licence_status
       FROM branches b LEFT JOIN licences l ON l.branch_id = b.id
       WHERE b.id = ? AND b.account_id = ?`,
      [Number(req.params.branchId), req.account.id]
    );
    if (!branch) return next();

    const plan = String(req.body.plan || '');
    const method = String(req.body.method || '');
    const reference = String(req.body.reference || '').trim().slice(0, 120);
    const options = Object.entries(config.prices.plans)
      .filter(([key]) => key !== 'trial')
      .map(([key, p]) => ({
        key,
        label_ar: p.label_ar,
        amount: domain.money(p.amount_egp),
        per: p.per,
        days: p.days,
      }));

    if (!Object.prototype.hasOwnProperty.call(config.prices.plans, plan) || plan === 'trial') {
      return res.status(422).render('m/renew', {
        page: 'm',
        branch,
        state: stateOf(branch),
        options,
        methods: config.prices.payment_methods,
        targets: config.paymentTargets,
        currency: config.prices.currency_label_ar,
        error: 'اختار خطة.',
        form: req.body,
      });
    }
    if (!Object.prototype.hasOwnProperty.call(config.prices.payment_methods, method)) {
      return res.status(422).render('m/renew', {
        page: 'm',
        branch,
        state: stateOf(branch),
        options,
        methods: config.prices.payment_methods,
        targets: config.paymentTargets,
        currency: config.prices.currency_label_ar,
        error: 'اختار طريقة الدفع.',
        form: req.body,
      });
    }
    if (reference.length < 3) {
      return res.status(422).render('m/renew', {
        page: 'm',
        branch,
        state: stateOf(branch),
        options,
        methods: config.prices.payment_methods,
        targets: config.paymentTargets,
        currency: config.prices.currency_label_ar,
        error: 'اكتب رقم عملية الدفع (الريفيرنس) زي ما ظاهر في التطبيق.',
        form: req.body,
      });
    }

    if (!branch.licence_id) {
      return res.status(422).render('m/renew', {
        page: 'm', branch, state: stateOf(branch), options,
        methods: config.prices.payment_methods, targets: config.paymentTargets,
        currency: config.prices.currency_label_ar,
        error: 'الفرع ده لسه من غير ترخيص — كلّم الدعم يفعّله الأول.', form: req.body,
      });
    }
    if (req.account.status !== 'active') {
      return res.status(403).render('m/renew', {
        page: 'm', branch, state: stateOf(branch), options,
        methods: config.prices.payment_methods, targets: config.paymentTargets,
        currency: config.prices.currency_label_ar,
        error: 'الحساب موقوف دلوقتي — كلّم الدعم قبل ما تدفع.', form: req.body,
      });
    }
    if (branch.plan === 'lifetime') {
      return res.status(422).render('m/renew', {
        page: 'm', branch, state: stateOf(branch), options,
        methods: config.prices.payment_methods, targets: config.paymentTargets,
        currency: config.prices.currency_label_ar,
        error: 'الفرع ده مدى الحياة — مفيش تجديد.', form: req.body,
      });
    }
    // One pending declaration per payment reference: re-submitting (or a
    // second account claiming the same transfer) must not queue a second
    // renewal for the operator to confirm.
    const duplicate = await db.one(
      `SELECT id FROM payments WHERE method = ? AND reference = ?
         AND state IN ('pending','confirmed') LIMIT 1`,
      [method, reference]
    );
    if (duplicate) {
      return res.status(409).render('m/renew', {
        page: 'm', branch, state: stateOf(branch), options,
        methods: config.prices.payment_methods, targets: config.paymentTargets,
        currency: config.prices.currency_label_ar,
        error: 'رقم العملية ده مسجل بالفعل. لو ده خطأ كلّم الدعم.', form: req.body,

      });
    }
    if (await pendingPaymentCapReached(req.account.id)) {
      return res.status(429).render('m/renew', {
        page: 'm', branch, state: stateOf(branch), options,
        methods: config.prices.payment_methods, targets: config.paymentTargets,
        currency: config.prices.currency_label_ar,
        error: 'عندك إعلانات دفع معلّقة كتير قيد المراجعة. استنى تأكيدها أو كلّم الدعم.', form: req.body,
      });
    }
    const amount = domain.amountFor(plan);
    let paymentId;
    try {
    paymentId = await db.tx(async (conn) => {
      const insertedId = await domain.insertPayment(conn, {
        accountId: req.account.id,
        branchId: branch.id,
        amount,
        method,
        reference,
        recordedBy: 'merchant:' + req.account.id,
        state: 'pending',
        plan,
        note: `خطة ${plan} لفرع ${branch.name}`,
      });
      const pay = { insertId: insertedId };
      await audit.record(conn, {
        actor_type: 'merchant',
        actor_id: req.account.id,
        account_id: req.account.id,
        action: 'payment.declared',
        detail: {
          payment_id: pay.insertId,
          branch_id: branch.id,
          plan,
          amount_egp: amount,
          method,
          reference,
        },
      });
      return pay.insertId;
    });
    } catch (err) {
      // UNIQUE(method, reference) race: same friendly refusal as the
      // pre-check, not a 500.
      if (err && (err.code === 'ER_DUP_ENTRY' || err.errno === 1062)) {
        return res.status(409).render('m/renew', {
          page: 'm', branch, state: stateOf(branch), options,
          methods: config.prices.payment_methods, targets: config.paymentTargets,
          currency: config.prices.currency_label_ar,
          error: 'رقم العملية ده مسجل بالفعل. لو ده خطأ كلّم الدعم.', form: req.body,
        });
      }
      throw err;
    }

    res.redirect('/m/renewals/' + paymentId);
  })
);

// A declared payment is a renewal request until a human confirms the money
// arrived. The route, the view and the heading all say "renewal", and the word
// receipt is kept for the confirmed state only — see src/views/m/renewal.ejs.
router.get(
  '/renewals/:id(\\d+)',
  requireMerchant,
  ah(async (req, res, next) => {
    const payment = await db.one(
      `SELECT p.*, b.name AS branch_name FROM payments p
       LEFT JOIN branches b ON b.id = p.branch_id AND b.account_id = p.account_id
       WHERE p.id = ? AND p.account_id = ?`,
      [Number(req.params.id), req.account.id]
    );
    if (!payment) return next();
    payment.plan = domain.parsePaymentPlan(payment);
    res.render('m/renewal', {
      page: 'm',
      payment,
      planLabel: plans.planLabelAr(payment.plan),
      method: config.prices.payment_methods[payment.method],
      targets: config.paymentTargets,
      currency: config.prices.currency_label_ar,
      support: supportHref(req.account),
    });
  })
);

router.get(
  '/history',
  requireMerchant,
  ah(async (req, res) => {
    const state = ['pending', 'confirmed', 'refunded'].includes(String(req.query.state))
      ? String(req.query.state) : '';
    const payments = (await db.all(
      'SELECT * FROM payments WHERE account_id = ?' + (state ? ' AND state = ?' : '') +
        ' ORDER BY id DESC LIMIT 100',
      state ? [req.account.id, state] : [req.account.id]
    )).map((p) => ({ ...p, plan: domain.parsePaymentPlan(p) }));
    res.render('m/history', {
      page: 'm',
      payments,
      state,
      planLabel: plans.planLabelAr,
      methods: config.prices.payment_methods,
      currency: config.prices.currency_label_ar,
      support: supportHref(req.account),
    });
  })
);

router.get(
  '/downloads',
  requireMerchant,
  ah(async (req, res) => {
    const releases = await db.all(
      'SELECT version, released_at, url, sha256, notes, min_supported, forced FROM releases ORDER BY released_at DESC, id DESC LIMIT 5'
    );
    res.render('m/downloads', {
      page: 'm',
      release: releases[0] || null,
      releases,
      support: supportHref(req.account),
    });
  })
);


// ---------------------------------------------------------------------------
// Renew index: pick a branch (nav target), plus addon purchase declaration.
// ---------------------------------------------------------------------------
router.get(
  '/renew',
  requireMerchant,
  ah(async (req, res) => {
    const branches = await domain.branchesOf(req.account.id);
    res.render('m/renew-index', {
      page: 'm',
      branches,
      daysLeft: domain.daysLeft,
      paymentOptions: plans.paymentOptions(),
      methods: config.prices.payment_methods,
      targets: config.paymentTargets,
      currency: config.prices.currency_label_ar,
      support: supportHref(req.account),
      flash: req.query.flash || null,
      error: null,
    });
  })
);

// Declare an addon payment (e.g. mobile seat). Same pending -> operator
// confirm -> applied flow as renewals; plan = 'addon:<kind>'.
router.post(
  '/addon',
  requireMerchant,
  requireCsrf,
  ah(async (req, res) => {
    const kind = String(req.body.kind || '');
    const plan = 'addon:' + kind;
    const method = String(req.body.method || '');
    const reference = String(req.body.reference || '').trim().slice(0, 120);
    const fail = (status, error) => res.status(status).render('message', {
      page: 'm', title: 'طلب الإضافة', body: error,
    });
    if (!plans.addonLive()) return fail(422, 'الإضافة دي لسه مش متاحة للشراء.');
    if (req.account.status !== 'active') return fail(403, 'الحساب موقوف دلوقتي — كلّم الدعم قبل ما تدفع.');
    if (!domain.isPaymentPlan(plan)) return fail(422, 'الإضافة دي مش معروفة.');
    if (!Object.prototype.hasOwnProperty.call(config.prices.payment_methods, method)) {
      return fail(422, 'اختار طريقة الدفع.');
    }
    if (reference.length < 3) return fail(422, 'اكتب رقم عملية الدفع (الريفيرنس).');
    const duplicate = await db.one(
      `SELECT id FROM payments WHERE method = ? AND reference = ?
         AND state IN ('pending','confirmed') LIMIT 1`,
      [method, reference]
    );
    if (duplicate) return fail(409, 'رقم العملية ده مسجل بالفعل. لو ده خطأ كلّم الدعم.');
    if (await pendingPaymentCapReached(req.account.id)) {
      return fail(429, 'عندك إعلانات دفع معلّقة كتير قيد المراجعة. استنى تأكيدها أو كلّم الدعم.');
    }
    const amount = domain.paymentPlanAmount(plan);
    try {
      const paymentId = await db.tx(async (conn) => {
        const id = await domain.insertPayment(conn, {
          accountId: req.account.id, branchId: null, amount, method, reference,
          recordedBy: 'merchant:' + req.account.id, state: 'pending', plan,
          note: 'خطة ' + plan,
        });
        await audit.record(conn, {
          actor_type: 'merchant', actor_id: req.account.id, account_id: req.account.id,
          action: 'payment.declared',
          detail: { payment_id: id, plan, amount_egp: amount, method, reference },
        });
        return id;
      });
      return res.redirect('/m/renewals/' + paymentId);
    } catch (err) {
      if (err && (err.code === 'ER_DUP_ENTRY' || err.errno === 1062)) {
        return fail(409, 'رقم العملية ده مسجل بالفعل. لو ده خطأ كلّم الدعم.');
      }
      throw err;
    }
  })
);

// Own cloud-backup metadata, when the hub exists. Metadata only — the backup
// itself never renders here. Hub absent -> honest explanation, not an error.
router.get(
  '/backups',
  requireMerchant,
  ah(async (req, res) => {
    const backups = await domain.hubBackupsFor(req.account.id, 30);
    const branches = await domain.branchesOf(req.account.id);
    res.render('m/backups', {
      page: 'm',
      backups,
      branches,
      support: supportHref(req.account),
    });
  })
);

router.get(
  '/support',
  requireMerchant,
  ah(async (req, res) => {
    const account = await domain.accountRollup(req.account.id);
    res.render('m/support', {
      page: 'm',
      account,
      support: supportHref(req.account),
      supportNumber: domain.supportWhatsapp() || null,
    });
  })
);

module.exports = router;
