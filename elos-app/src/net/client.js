'use strict';

/**
 * عميل الشبكة المحلية — الجهاز الفرعي يسأل المضيف، من العملية الرئيسية.
 *
 * ══════════════════════════════════════════════════════════════════
 * لماذا لا يتصل الريندرر مباشرة
 * ══════════════════════════════════════════════════════════════════
 *
 * `api.js:152` يحوّل كل طلب إلى `http://<ip>:48572` من داخل الريندرر،
 * و`main.js:468` يلغي كل طلب في الريندرر ليس إلى `127.0.0.1:48572` —
 * فالوضع العميل كان يموت بلا رسالة. الحلّ ليس فتح البوابة، بل نقل الطلب:
 * الريندرر يبقى على `elos-db://` كما هو (لا نلمس شجرتهم)، وmain هو من
 * يخرج إلى الشبكة، من `src/net/` — المكان الوحيد المسموح له.
 *
 * فالفائدة مزدوجة: الشجرة المنسوخة لا تُعدَّل بايتًا، والبوابة تبقى مغلقة
 * على الريندرر. والخروج الوحيد من العملية الرئيسية، وهو مرئي في مكان واحد.
 *
 * ══════════════════════════════════════════════════════════════════
 * الحالات
 * ══════════════════════════════════════════════════════════════════
 *
 *   disconnected  لا عنوان أو لا توكن — لم نحاول
 *   connecting    محاولة جارية
 *   connected     آخر طلب نجح
 *   degraded      فشل متكرّر، ونحن ننتظر قبل المحاولة التالية (backoff)
 *   unauthorized  المضيف رفض التوكن (401) — يحتاج اقترانًا جديدًا
 *
 * والفرق بين `degraded` و`unauthorized` جوهري: الأولى تنتظر، والثانية لا
 * تتحسّن بالانتظار. شاشة تقول «جارٍ الاتصال» في الحالتين تكذب على الكاشير.
 */

const { lanFetch } = require('./http-fetch');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const { HEADERS, PROTOCOL } = require('./pairing');

/** ملف اعتماد العميل — في مجلد البيانات، لا في مجلد التثبيت. */
const CREDENTIALS_FILE = 'lan-device.json';

const STATES = Object.freeze({
  disconnected: 'disconnected',
  connecting: 'connecting',
  connected: 'connected',
  degraded: 'degraded',
  unauthorized: 'unauthorized',
});

/** تأخير متزايد: 1s، 2s، 4s، 8s، ثم 15s سقفًا. */
function backoffMs(attempt) {
  return Math.min(15000, 1000 * (2 ** Math.max(0, attempt - 1)));
}

/**
 * @param {object} deps
 * @param {string} deps.dataDir
 * @param {() => number} [deps.now]
 * @param {Function} [deps.fetchImpl]  للاختبار
 * @param {number} [deps.timeoutMs]
 */
function createLanClient({ dataDir, now, fetchImpl, timeoutMs = 8000 } = {}) {
  if (!dataDir) throw new TypeError('createLanClient يحتاج مجلد البيانات');
  const clock = typeof now === 'function' ? now : () => Date.now();
  const doFetch = typeof fetchImpl === 'function' ? fetchImpl : lanFetch;
  const file = path.join(dataDir, CREDENTIALS_FILE);

  let state = STATES.disconnected;
  let failures = 0;
  let nextRetryAt = 0;
  let lastError = null;
  let lastOkAt = null;

  function load() {
    try {
      const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (!parsed || !parsed.deviceId || !parsed.token || !parsed.host) return null;
      return parsed;
    } catch (_err) {
      return null;
    }
  }

  /** الكتابة ذرّية وبصلاحية 0600: التوكن سرّ هذا الجهاز. */
  function save(credentials) {
    fs.mkdirSync(dataDir, { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(credentials, null, 2), { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(tmp, file);
    try { fs.chmodSync(file, 0o600); } catch (_err) { /* ويندوز */ }
    return credentials;
  }

  /**
   * مسح الاعتماد: يُفرَّغ الملف ولا يُحذف.
   *
   * الحذف كان يبدو أنظف، لكنه أسوأ هنا لسببين: على ويندوز يفشل حذف ملف
   * مفتوح بمقبض، وملف فارغ يُقرأ `null` في `load()` — أي أن التوكن زال
   * فعلًا. ولا يبقى أثر لجلسة نصف ممسوحة: إما توكن صالح أو لا شيء.
   */
  function clear() {
    try {
      fs.writeFileSync(file, '', { encoding: 'utf8', mode: 0o600 });
      try { fs.chmodSync(file, 0o600); } catch (_err) { /* ويندوز */ }
    } catch (err) {
      if (err.code !== 'ENOENT') throw err;
    }
    state = STATES.disconnected;
    failures = 0;
    nextRetryAt = 0;
    return { ok: true };
  }

  function status() {
    const creds = load();
    return {
      state: creds ? state : STATES.disconnected,
      host: creds ? creds.host : null,
      deviceId: creds ? creds.deviceId : null,
      pairedAt: creds ? creds.pairedAt || null : null,
      failures,
      nextRetryAt: nextRetryAt || null,
      lastError,
      lastOkAt,
      protocol: PROTOCOL,
    };
  }

  const baseUrl = (host) => `http://${host.address}:${host.port}`;

  /** يبني الرؤوس الخمسة لطلب واحد — nonce جديد كل مرة. */
  function authHeaders(creds, sessionId) {
    const headers = {
      [HEADERS.protocol]: PROTOCOL,
      [HEADERS.device]: creds.deviceId,
      [HEADERS.token]: creds.token,
      [HEADERS.timestamp]: String(clock()),
      [HEADERS.nonce]: crypto.randomBytes(12).toString('hex'),
    };
    if (sessionId) headers['x-session-id'] = sessionId;
    return headers;
  }

  async function withTimeout(fn) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      return await fn(controller.signal);
    } finally {
      clearTimeout(timer);
    }
  }

  /** الفحص الصحي — بلا توكن، وقبل أي محاولة عمل. */
  async function health() {
    const creds = load();
    if (!creds) return { ok: false, code: 'NOT_PAIRED', state: STATES.disconnected };
    try {
      const res = await withTimeout((signal) => doFetch(`${baseUrl(creds.host)}/lan/health`, { signal }));
      if (!res.ok) return { ok: false, code: 'UNHEALTHY', status: res.status };
      const body = await res.json();
      return { ok: true, ...body };
    } catch (err) {
      return { ok: false, code: 'UNREACHABLE', message: err && err.message ? err.message : String(err) };
    }
  }

  /**
   * طلب واحد إلى المضيف.
   * @param {{route: string, method?: string, body?: string, sessionId?: string}} input
   * @returns {Promise<{ok: true, status: number, body: string}
   *                  | {ok: false, code: string, status?: number, message?: string, retryAt?: number}>}
   */
  async function request({ route, method = 'GET', body = '', sessionId, idempotencyKey } = {}) {
    const creds = load();
    if (!creds) return { ok: false, code: 'NOT_PAIRED', state: STATES.disconnected };

    const at = clock();
    if (nextRetryAt && at < nextRetryAt) {
      return { ok: false, code: 'BACKOFF', retryAt: nextRetryAt, state: state };
    }

    state = STATES.connecting;
    try {
      const res = await withTimeout((signal) => doFetch(`${baseUrl(creds.host)}/lan/${route}`, {
        method,
        headers: {
          ...authHeaders(creds, sessionId),
          // مفتاح التكرار يمرّ كما وصل — ولا نُختلقه: مفتاح مُخمَّن قد يجمع
          // بيعتين متشابهتين مقصودتين في واحدة، وهو أسوأ من تكرارهما.
          ...(idempotencyKey ? { 'x-elos-idempotency-key': String(idempotencyKey) } : {}),
          ...(method !== 'GET' && method !== 'HEAD' ? { 'content-type': 'application/json' } : {}),
        },
        // PUT/PATCH/DELETE تحمل جسمًا كـPOST — حصر الجسم بـPOST كان
        // يفرّغ تعديلات العميل صامتًا.
        body: method !== 'GET' && method !== 'HEAD' ? (body || '') : undefined,
        signal,
      }));

      const text = await res.text();

      if (res.status === 401) {
        // التوكن مرفوض: لا يتحسّن بالانتظار، ولا يُعاد المحاولة صامتًا.
        state = STATES.unauthorized;
        failures = 0;
        nextRetryAt = 0;
        let code = 'UNAUTHORIZED';
        try { code = JSON.parse(text).code || code; } catch (_e) { /* نصّ غير JSON */ }
        lastError = code;
        return { ok: false, code, status: 401, state };
      }

      if (res.status === 429 || res.status >= 500) {
        failures += 1;
        state = STATES.degraded;
        nextRetryAt = clock() + backoffMs(failures);
        lastError = `HTTP ${res.status}`;
        return { ok: false, code: 'RETRYABLE', status: res.status, retryAt: nextRetryAt, state };
      }

      failures = 0;
      nextRetryAt = 0;
      state = STATES.connected;
      lastOkAt = new Date(clock()).toISOString();
      lastError = null;
      return { ok: true, status: res.status, body: text };
    } catch (err) {
      failures += 1;
      state = STATES.degraded;
      nextRetryAt = clock() + backoffMs(failures);
      lastError = err && err.name === 'AbortError' ? 'TIMEOUT' : (err && err.message ? err.message : String(err));
      return { ok: false, code: 'UNREACHABLE', message: lastError, retryAt: nextRetryAt, state };
    }
  }

  /**
   * يقترن بمضيف: يطلب رقمًا سريًا من شاشته، ويحفظ الاعتماد.
   * @param {{address: string, port?: number, pin: string, name: string, requestId?: string}} input
   */
  async function pair({ address, port = 48572, pin, name, requestId } = {}) {
    const host = { address: String(address || '').trim(), port: Number(port) || 48572 };
    if (!host.address) return { ok: false, code: 'MISSING_HOST' };
    if (!/^\d{6}$/.test(String(pin || ''))) return { ok: false, code: 'BAD_PIN' };

    try {
      const res = await withTimeout((signal) => doFetch(`${baseUrl(host)}/lan/pair`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ pin: String(pin), name: String(name || '').trim(), requestId }),
        signal,
      }));
      const text = await res.text();
      let parsed = {};
      try { parsed = JSON.parse(text); } catch (_e) { /* ردّ غير JSON */ }
      if (!res.ok || !parsed.token) {
        return { ok: false, code: parsed.code || 'PAIR_REJECTED', status: res.status, message: parsed.message };
      }
      save({
        deviceId: parsed.deviceId,
        token: parsed.token,
        generation: parsed.generation || 1,
        host,
        pairedAt: new Date(clock()).toISOString(),
      });
      state = STATES.connected;
      failures = 0;
      nextRetryAt = 0;
      return { ok: true, deviceId: parsed.deviceId, host };
    } catch (err) {
      return { ok: false, code: 'UNREACHABLE', message: err && err.message ? err.message : String(err) };
    }
  }

  /**
   * يحوّل طلب `elos-db://` إلى طلب مضيف — بنفس الشكل الذي يتوقّعه المعالج.
   * هذه هي نقطة الوصل التي تجعل الريندرر لا يعرف أنه على جهاز فرعي.
   */
  async function proxy(request_) {
    // `elos-db://` مخطَّط غير قياسي: `new URL('elos-db://sale')` يجعل `sale`
    // **مضيفًا** وpathname فارغًا، فيُطلب `/lan/` ويأتي 404. نقتطع البادئة
    // نصًّا — نفس ما يفعله معالج elos-db المحلي.
    const raw = String(request_.url || '');
    const route = raw.replace(/^elos-db:\/\//, '').replace(/^\/+/, '');
    const body = typeof request_.text === 'function' ? await request_.text() : '';
    const sessionId = request_.headers && typeof request_.headers.get === 'function'
      ? request_.headers.get('x-session-id')
      : null;

    const idempotencyKey = request_.headers && typeof request_.headers.get === 'function'
      ? request_.headers.get('x-elos-idempotency-key')
      : null;

    const out = await request({ route, method: request_.method, body, sessionId, idempotencyKey });

    if (!out.ok) {
      // فشل الشبكة ليس فشل عمل: نعلنه بحالة صريحة، ولا نُعيد قيمة محايدة
      // تُقرأ «نجاحًا» — نفس قاعدة P0 مطبَّقة على المسار البعيد.
      const status = out.status === 401 ? 401 : (out.code === 'BACKOFF' ? 503 : 503);
      return new Response(JSON.stringify({
        error: out.message || out.code,
        code: out.code,
        lan: true,
        state: out.state || state,
        retryAt: out.retryAt || null,
      }), { status, headers: { 'content-type': 'application/json; charset=utf-8' } });
    }

    return new Response(out.body, {
      status: out.status,
      headers: { 'content-type': 'application/json; charset=utf-8' },
    });
  }

  return {
    load, save, clear, status, health, request, pair, proxy,
    path: file,
    STATES,
  };
}

module.exports = {
  createLanClient,
  CREDENTIALS_FILE,
  STATES,
  backoffMs,
};
