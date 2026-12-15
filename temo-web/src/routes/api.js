'use strict';
// The contract the desktop app depends on. Three endpoints, all stateless,
// all answering inside one request.
const express = require('express');
const licences = require('../licence');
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
  if (status >= 500) {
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
router.get('/licence/trial-status', async (req, res) => {
  try {
    if (!(await guard(req, res, req.query.key ? String(req.query.key) : null))) return;
    const status = await licences.trialStatus({
      fingerprint: req.query.fingerprint || req.query.device_fingerprint,
      licenceKey: req.query.key,
    });
    res.set('Cache-Control', 'no-store').json(status);
  } catch (err) {
    failure(res, err);
  }
});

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

module.exports = router;
module.exports.clientIp = clientIp;
