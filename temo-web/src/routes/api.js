'use strict';
// The contract the desktop app depends on. Three endpoints, all stateless,
// all answering inside one request.
const express = require('express');
const licences = require('../licence');
const passwordReset = require('../password-reset');
const ownerEmail = require('../owner-email');
const ratelimit = require('../ratelimit');
const sign = require('../sign');
const db = require('../db');
const config = require('../config');

const router = express.Router();

const LIMITS = {
  ip: 120, // per minute per IP
  key: 30, // per minute per key
  window: 60,
};

function clientIp(req) {
  // req.ip already honours X-Forwarded-For only from trusted proxy peers
  // (config.trustProxy, default loopback = Passenger on this host). Reading
  // the header directly let any client spoof its IP and defeat per-IP rate
  // limits and audit IPs.
  return req.ip || req.socket.remoteAddress || 'unknown';
}

function answer(res, payload) {
  const envelope = sign.signPayload(payload);
  res.set({
    'X-Temo-Answer': 'signed',
    'X-Temo-Kid': envelope.kid,
    'X-Temo-Server-Time': payload.server_time,
    'Cache-Control': 'no-store',
  });
  res.status(200).json(envelope);
}

function failure(res, err) {
  const status = err.status || 500;
  const body = {
    kind: 'error',
    code: err.code || 'INTERNAL',
    message_ar: err.message_ar || 'حصل خطأ عند السيرفر.',
    retryable: err.retryable === true,
    server_time: new Date().toISOString(),
    ...(err.extra || {}),
  };
  if (status >= 500 && err.code === 'OVERLOADED') {
    // Expected under saturation: retryable 503, no per-request log flood
    // (tens of thousands of lines during a collapse help nobody).
    body.code = 'OVERLOADED';
    body.retryable = true;
    res.set('Retry-After', '5');
  } else if (status >= 500) {
    console.error('[api]', err);
    body.code = 'INTERNAL';
    body.retryable = true;
  }
  res.status(status).set('Cache-Control', 'no-store').json(body);
}

async function guard(req, res, licenceKey) {
  const result = await ratelimit.check({
    ip: 'api:' + clientIp(req),
    key: licenceKey ? 'k:' + String(licenceKey).slice(0, 64) : null,
    ipLimit: LIMITS.ip,
    keyLimit: LIMITS.key,
    windowSeconds: LIMITS.window,
  });
  if (!result.allowed) {
    res.set('Retry-After', String(result.retryAfter));
    res.status(429).set('Cache-Control', 'no-store').json({
      kind: 'error',
      code: 'RATE_LIMITED',
      message_ar: 'محاولات كتير في وقت قصير. جرّب تاني بعد شوية.',
      retryable: true,
      blocked_by: result.blockedBy,
      retry_after_s: result.retryAfter,
      server_time: new Date().toISOString(),
    });
    return false;
  }
  return true;
}

router.post('/licence/activate', async (req, res) => {
  const {
    key,
    device_fingerprint: fingerprint,
    install_id: installId,
    hardware,
    app_version: appVersion,
  } = req.body || {};
  try {
    if (!(await guard(req, res, key))) return;
    const { payload } = await licences.activate({
      licenceKey: key,
      fingerprint,
      installId,
      hardware,
      appVersion,
      ip: clientIp(req),
    });
    answer(res, payload);
  } catch (err) {
    failure(res, err);
  }
});

router.post('/licence/heartbeat', async (req, res) => {
  const {
    key,
    device_fingerprint: fingerprint,
    install_id: installId,
    hardware,
    app_version: appVersion,
  } = req.body || {};
  try {
    if (!(await guard(req, res, key))) return;
    const { payload } = await licences.heartbeat({
      licenceKey: key,
      fingerprint,
      installId,
      hardware,
      appVersion,
      ip: clientIp(req),
    });
    answer(res, payload);
  } catch (err) {
    failure(res, err);
  }
});

// A trial is started by a device, not by a key: the merchant has no key yet.
// It returns the same signed envelope as activate, so the desktop has one code
// path for "here is your licence answer".
router.post('/licence/start-trial', async (req, res) => {
  const {
    device_fingerprint: fingerprint,
    install_id: installId,
    hardware,
    app_version: appVersion,
  } = req.body || {};
  try {
    // Per-IP ceiling plus a per-fingerprint bucket, and a daily new-trial
    // cap per IP: start-trial creates an account+branch+licence, so it is
    // the one endpoint where abuse writes rows, not just reads.
    if (!(await guard(req, res, fingerprint ? 'fp:' + String(fingerprint).slice(0, 128) : null))) return;
    const daily = await ratelimit.check({
      ip: 'trial-day:' + clientIp(req), key: null, ipLimit: 20, windowSeconds: 86400,
    });
    if (!daily.allowed) {
      res.set('Retry-After', String(daily.retryAfter));
      return res.status(429).set('Cache-Control', 'no-store').json({
        kind: 'error', code: 'RATE_LIMITED', retryable: true,
        message_ar: 'محاولات كتير في وقت قصير. جرّب تاني بعد شوية.',
        retry_after_s: daily.retryAfter, server_time: new Date().toISOString(),
      });
    }
    const { payload, reused } = await licences.startTrial({
      fingerprint,
      installId,
      hardware,
      appVersion,
      ip: clientIp(req),
    });
    res.set('X-Temo-Trial-Reused', reused ? '1' : '0');
    answer(res, payload);
  } catch (err) {
    failure(res, err);
  }
});

// Public and cheap. `used` is the question; `active` and `days_left` are the
// context a screen needs to decide what to draw.
async function trialStatusHandler(req, res) {
  const src = req.method === 'POST' ? (req.body || {}) : req.query;
  try {
    if (!(await guard(req, res, src.key ? String(src.key) : null))) return;
    const status = await licences.trialStatus({
      fingerprint: src.fingerprint || src.device_fingerprint,
      licenceKey: src.key,
    });
    res.set('Cache-Control', 'no-store').json(status);
  } catch (err) {
    failure(res, err);
  }
}
router.get('/licence/trial-status', trialStatusHandler);
// POST form: key/fingerprint in the body instead of a query string that
// lands in proxy/host logs. GET stays for existing clients.
router.post('/licence/trial-status', trialStatusHandler);

// Public and cheap: the client checks entitlement locally against released_at.
router.get('/releases/latest', async (req, res, next) => {
  try {
    if (!(await guard(req, res, null))) return;
    const release = await licences.latestRelease(req.query.current);
    if (!release) {
      return res.status(404).set('Cache-Control', 'no-store').json({
        kind: 'error',
        code: 'NO_RELEASE',
        message_ar: 'مفيش نسخة منشورة لحد دلوقتي.',
        retryable: true,
      });
    }
    res.set('Cache-Control', 'public, max-age=300');
    res.json(release);
  } catch (err) {
    next(err);
  }
});

// Signed update manifest (desktop updater discovery). 404 = nothing
// signable published on this channel; never an unsigned manifest.
router.get('/update/manifest', async (req, res, next) => {
  try {
    if (!(await guard(req, res, null))) return;
    const manifest = await licences.updateManifest(req.query.channel, req.query.current);
    if (!manifest) {
      return res.status(404).set('Cache-Control', 'no-store').json({
        kind: 'error',
        code: 'NO_RELEASE',
        message_ar: 'مفيش تحديث منشور لحد دلوقتي.',
        retryable: true,
      });
    }
    answer(res, manifest);
  } catch (err) {
    next(err);
  }
});

// ---------------------------------------------------------------------------
// Desktop password reset (src/password-reset.js).
//
// Anti-enumeration is the contract: /request answers the identical 202 body
// for a registered email, an unknown email, a mismatched licence/device and
// a failed send (parked for the operator, never leaked as a distinguishing
// error), and the identical 503 when mail is not configured at all (a server
// property, reported honestly, never a faked "sent"). /verify answers
// the identical 401 for every failure. Rate limits are per IP and per email
// hash, counted for registered and unregistered addresses alike.
// ---------------------------------------------------------------------------
async function resetGuard(req, res, email, { action, ipLimit, emailLimit }) {
  const ipHit = await ratelimit.hit(
    'pwreset-' + action + '-ip:' + clientIp(req), ipLimit, 3600
  );
  const emailHit = email
    ? await ratelimit.hit('pwreset-' + action + '-email:' + passwordReset.emailHash(email), emailLimit, 3600)
    : { allowed: true, resetIn: 0 };
  if (ipHit.allowed && emailHit.allowed) return true;
  const retryAfter = Math.max(ipHit.allowed ? 0 : ipHit.resetIn, emailHit.allowed ? 0 : emailHit.resetIn);
  res.set('Retry-After', String(retryAfter));
  res.status(429).set('Cache-Control', 'no-store').json({
    kind: 'error',
    code: 'RATE_LIMITED',
    message_ar: 'محاولات كتير في وقت قصير. جرّب تاني بعد شوية.',
    retryable: true,
    retry_after: retryAfter,
    retry_after_s: retryAfter,
    server_time: new Date().toISOString(),
  });
  return false;
}

router.post('/password-reset/request', async (req, res) => {
  const body = req.body || {};
  try {
    const email = passwordReset.normalizeEmail(body.email);
    if (!(await resetGuard(req, res, email, { action: 'request', ipLimit: 10, emailLimit: 5 }))) return;
    if (!email) {
      return res.status(400).set('Cache-Control', 'no-store').json({
        kind: 'error',
        code: 'INVALID_EMAIL',
        message_ar: 'اكتب بريد إلكتروني صحيح.',
        retryable: false,
        server_time: new Date().toISOString(),
      });
    }
    const result = await passwordReset.requestReset({
      email,
      licenceKey: body.licence_key || body.key,
      deviceFingerprint: body.device_fingerprint || body.fingerprint,
      ip: clientIp(req),
    }, { deferSend: true });
    if (result.outcome === 'email_not_configured') {
      return res.status(503).set('Cache-Control', 'no-store').json({
        kind: 'error',
        code: 'EMAIL_NOT_CONFIGURED',
        message_ar: 'خدمة البريد مش مفعّلة دلوقتي، فمش هنقدر نبعت كود. طلبك وصلنا وهيظهر للدعم، أو كلّمنا واتساب.',
        retryable: true,
        server_time: new Date().toISOString(),
      });
    }
    // Identical for sent / send_failed / unknown email / mismatched licence
    // or device. A send failure only happens for a registered email, so
    // answering it differently (the old 503 EMAIL_SEND_FAILED) enumerated
    // registered addresses whenever SMTP was broken. The failure is parked
    // as send_failed in the operator panel instead of leaked here.
    return res.status(202).set('Cache-Control', 'no-store').json({
      kind: 'password_reset_requested',
      message_ar: 'لو البريد ده مسجل عندنا، هيوصلك كود من ٦ أرقام خلال دقائق. الكود صالح ١٠ دقائق.',
      expires_in: passwordReset.CODE_TTL_SECONDS,
      expires_in_s: passwordReset.CODE_TTL_SECONDS,
      server_time: new Date().toISOString(),
    });
  } catch (err) {
    failure(res, err);
  }
});

router.post('/password-reset/verify', async (req, res) => {
  const body = req.body || {};
  try {
    const email = passwordReset.normalizeEmail(body.email);
    if (!(await resetGuard(req, res, email, { action: 'verify', ipLimit: 30, emailLimit: 15 }))) return;
    const result = await passwordReset.verifyReset({
      email: body.email,
      code: body.code,
      // Binding is checked server-side before the code is burned: a code
      // paired with another account's licence/device neither verifies nor
      // consumes an attempt.
      licenceKey: body.licence_key || body.key,
      deviceFingerprint: body.device_fingerprint || body.fingerprint,
      ip: clientIp(req),
    });
    if (result.outcome !== 'verified') {
      return res.status(401).set('Cache-Control', 'no-store').json({
        kind: 'error',
        code: 'INVALID_CODE',
        message_ar: 'الكود غلط أو انتهت صلاحيته. اطلب كود جديد وجرّب تاني.',
        retryable: false,
        server_time: new Date().toISOString(),
      });
    }
    return res.status(200).set('Cache-Control', 'no-store').json({
      kind: 'password_reset_verified',
      message_ar: 'الكود صح. حدّد كلمة سر جديدة دلوقتي.',
      reset_token: result.resetToken,
      envelope: result.envelope,
      expires_at: result.expiresAt.toISOString(),
      expires_in: passwordReset.TOKEN_TTL_SECONDS,
      expires_in_s: passwordReset.TOKEN_TTL_SECONDS,
      server_time: new Date().toISOString(),
    });
  } catch (err) {
    failure(res, err);
  }
});

// Owner-email verification code (src/owner-email.js). Initiation is
// operator-owner only in the panel; this endpoint only proves mailbox
// control with the emailed code. Anti-enumeration: every failure is the
// identical 401, whether the address is pending, unknown or the code wrong.
router.post('/owner-email/verify', async (req, res) => {
  const body = req.body || {};
  try {
    const email = passwordReset.normalizeEmail(body.email);
    if (!(await resetGuard(req, res, email, { action: 'owner-email-verify', ipLimit: 30, emailLimit: 15 }))) return;
    const result = await ownerEmail.verifyVerification({
      email: body.email,
      code: body.code,
      ip: clientIp(req),
    });
    if (result.outcome !== 'verified') {
      return res.status(401).set('Cache-Control', 'no-store').json({
        kind: 'error',
        code: 'INVALID_CODE',
        message_ar: 'الكود غلط أو انتهت صلاحيته. اطلب كود تأكيد جديد من الدعم.',
        retryable: false,
        server_time: new Date().toISOString(),
      });
    }
    return res.status(200).set('Cache-Control', 'no-store').json({
      kind: 'owner_email_verified',
      message_ar: 'اتأكد بريد صاحب المحل وبقى هو بريد استرجاع كلمة السر.',
      server_time: new Date().toISOString(),
    });
  } catch (err) {
    failure(res, err);
  }
});

module.exports = router;
module.exports.clientIp = clientIp;
