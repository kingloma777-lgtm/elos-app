// ═══════════════════════════════════════════════════════════════════════════
// main/held-notify.js — إشعارات الفاتورة المعلّقة للموبايل (P4 — التصميم §10 / A7)
// ───────────────────────────────────────────────────────────────────────────
// المكان الوحيد اللي بيبعت إشعارات held_*: POST /api/notify الحالي + الحقلين الجداد
// { targetUserId, data } (البروكسي X3 بيمرّرهم لـ notifications.target_user_id / data).
// بروكسي قديم بيتجاهلهم → إشعار عام (مقبول — التصميم §20).
// منع التكرار على السيرفر (title + message خلال 5 د)، والتحذير بيتعلّم قبل الإرسال عند المنادي.
// ═══════════════════════════════════════════════════════════════════════════
'use strict';

const TIMEOUT_MS = 15000;

/**
 * deps: { transport ({isConfigured, proxyUrl, getSyncToken}), fetch?, log? }
 */
function createNotifier(deps) {
  const transport = deps.transport;
  const fetchImpl = deps.fetch || ((...a) => fetch(...a));
  const log = deps.log || (() => {});

  async function send(body) {
    if (!transport || !transport.isConfigured || !transport.isConfigured()) return { skipped: 'not_configured' };
    const base = transport.proxyUrl && transport.proxyUrl();
    const token = transport.getSyncToken && transport.getSyncToken();
    if (!base || !token) return { skipped: 'not_configured' };
    const controller = typeof AbortController === 'function' ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), TIMEOUT_MS) : null;
    try {
      const resp = await fetchImpl(base + '/api/notify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
        body: JSON.stringify(body),
        signal: controller ? controller.signal : undefined,
      });
      if (!resp || !resp.ok) throw new Error('notify HTTP ' + (resp && resp.status));
      return { ok: true };
    } catch (e) {
      log(`[HELD-NOTIFY] فشل الإرسال: ${(e && e.message) || e}`);
      return { error: (e && e.message) || String(e) };
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  /** إشعار موجّه لعضو واحد (البائع) */
  function notifyMember(userId, title, message, data) {
    if (!userId) return Promise.resolve({ skipped: 'no_user' });
    return send({ title, message: message || '', type: 'info', targetUserId: String(userId), data: data || null });
  }

  /** إشعار للمالك/المدير — عام (المالك بيشوف كل إشعارات المحل)، data.audience = owners */
  function notifyOwners(title, message, data) {
    return send({ title, message: message || '', type: 'info', targetUserId: null, data: Object.assign({ audience: 'owners' }, data || {}) });
  }

  return { notifyMember, notifyOwners, send };
}

let _default = null;
function defaultNotifier() {
  if (!_default) _default = createNotifier({ transport: require('./sync-transport') });
  return _default;
}

module.exports = {
  createNotifier,
  notifyMember: (...a) => defaultNotifier().notifyMember(...a),
  notifyOwners: (...a) => defaultNotifier().notifyOwners(...a),
};

