'use strict';
// Reference client for the Temo licensing API. This file is the contract in
// code: the desktop app can copy it as-is, and the tests exercise it.
//
// The rule it encodes, in one place:
//   * The last signed answer is the truth the till honours, offline, until its
//     expiry date.
//   * Silence is never a lock. A transport error, a 500, a 429, an unverifiable
//     signature — none of them stop a sale.
//   * Only a signature-verified answer from the server can stop a sale.

const crypto = require('node:crypto');

const PUBLIC_KEY_PEM = null; // set at build time in the desktop app

function verifyEnvelope(envelope, publicKeyPem) {
  if (!envelope || envelope.alg !== 'Ed25519') return null;
  if (typeof envelope.payload !== 'string' || typeof envelope.sig !== 'string') return null;
  try {
    const key = crypto.createPublicKey(publicKeyPem || PUBLIC_KEY_PEM);
    const ok = crypto.verify(
      null,
      Buffer.from(envelope.payload, 'utf8'),
      key,
      Buffer.from(envelope.sig, 'base64url')
    );
    if (!ok) return null;
    return JSON.parse(Buffer.from(envelope.payload, 'base64url').toString('utf8'));
  } catch {
    return null;
  }
}

// One call, classified into exactly one of: answer | error | transport.
// The classification is the whole point — the caller never has to look at a
// status code to know whether it is allowed to keep selling.
async function call(baseUrl, path, body, { timeoutMs = 8000 } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(baseUrl.replace(/\/+$/, '') + path, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    const text = await res.text();
    let json = null;
    try {
      json = JSON.parse(text);
    } catch {
      json = null;
    }
    if (res.status === 200 && json && json.sig) {
      return { kind: 'answer', envelope: json, http_status: res.status };
    }
    return {
      kind: 'error',
      http_status: res.status,
      code: (json && json.code) || 'UNKNOWN',
      message_ar: (json && json.message_ar) || '',
      retryable: Boolean(json && json.retryable),
      body: json,
    };
  } catch (err) {
    // DNS failure, connection refused, timeout, abort — all the same thing to
    // the till: nobody answered.
    return { kind: 'transport', error: err.name === 'AbortError' ? 'timeout' : err.message };
  } finally {
    clearTimeout(timer);
  }
}

function activate(baseUrl, { key, fingerprint, appVersion }, opts) {
  return call(
    baseUrl,
    '/api/licence/activate',
    { key, device_fingerprint: fingerprint, app_version: appVersion },
    opts
  );
}

function heartbeat(baseUrl, { key, fingerprint, appVersion }, opts) {
  return call(
    baseUrl,
    '/api/licence/heartbeat',
    { key, device_fingerprint: fingerprint, app_version: appVersion },
    opts
  );
}

// Decide whether the till may sell. `answer` is the result of activate() or
// heartbeat(); `now` is injectable so tests can move the clock.
function decide({ answer, publicKeyPem, now = new Date() }) {
  if (!answer || answer.kind === 'transport') {
    return { sell: true, reason: 'no_answer', detail: 'الشبكة مش متاحة — البيع شغّال.' };
  }
  if (answer.kind === 'error') {
    return {
      sell: true,
      reason: 'server_error',
      detail: `السيرفر رد بخطأ (${answer.code}) — البيع شغّال.`,
    };
  }

  const payload = verifyEnvelope(answer.envelope, publicKeyPem);
  if (!payload) {
    return {
      sell: true,
      reason: 'unverified_answer',
      detail: 'الرد مش موقّع صح — مفيش تعطيل بناءً على رد مش متحقق منه.',
    };
  }

  if (payload.status === 'suspended' || payload.status === 'revoked') {
    return {
      sell: false,
      reason: 'server_revoked',
      detail: 'السيرفر رد موقّع بإيقاف الترخيص.',
      payload,
    };
  }

  if (payload.expires_at) {
    const expires = new Date(payload.expires_at);
    if (expires.getTime() <= now.getTime()) {
      return { sell: false, reason: 'licence_expired', detail: 'الترخيص منتهي.', payload };
    }
  }

  return { sell: true, reason: 'active', detail: 'الترخيص ساري.', payload };
}

module.exports = { verifyEnvelope, call, activate, heartbeat, decide };
