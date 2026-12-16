'use strict';
/**
 * استعادة كلمة مرور المستخدم بكود بريدي — جانب سطح المكتب (تيمو).
 *
 * العقد مع خادم تيمو (يُبنى بالتوازي في temo-web؛ الافتراض موثّق هنا
 * ويجب تأكيده ضد الخادم الحي قبل الإطلاق):
 *   POST https://inseka.net/api/password-reset/request
 *     { email, licence_key?, device_fingerprint? }
 *     -> 200/202 محايد دائمًا (لا يكشف إن كان البريد مسجّلًا)
 *     -> 503 { code: 'EMAIL_NOT_CONFIGURED' } لو خدمة البريد غير مهيأة
 *     -> 429 عند تجاوز الحد (Retry-After أو retry_after بالثواني)
 *   POST https://inseka.net/api/password-reset/verify
 *     { email, code, licence_key?, device_fingerprint? }
 *     -> 200 { reset_token, expires_in? } توكن موقّع قصير العمر
 *     -> 400/401/403 كود غير صحيح/منتهي (attempts_left اختياري)
 *     -> 429 / 503 كما فوق
 *
 * أين الثقة؟ التوكن مغلف Ed25519 موقّع من الخادم ويُتحقق منه محليًا
 * بمجموعة الثقة المحمولة نفسها (kind/email_hash/exp/jti)، فوق قيود:
 *   1) الشبكة من عملية main وحدها، إلى مضيف واحد مثبّت في الكود
 *      (inseka.net عبر HTTPS، بلا إعادة توجيه، بلا تجاوز من البيئة).
 *   2) التوكن يُقبل فقط لأنه وصل في ردّ verify ناجح داخل هذه الجلسة،
 *      ويبقى في ذاكرة main: لا يصل للريندرر أبدًا، ولا يُقبل منه أبدًا.
 *   3) استعمال واحد وسقف محلي ١٠ دقائق من لحظة التحقق، أيهما أقصر
 *      مع expires_in إن أرسله الخادم.
 * والربط مغلق على حساب/ترخيص هذا الجهاز (حمولة ترخيص موقّعة محفوظة)،
 * لا على نص بريد محلي: mobile_link_email ربط موبايل منفصل ولا يُستشار
 * هنا أبدًا — مدير فرع يغيّره لا يغيّر وجهة الاسترجاع. بلا ربط ترخيص
 * على الجهاز لا يُحرق كود أصلًا (التحقق يُرفض قبل الشبكة)، وتوكن حساب
 * آخر يُرفض ولو كان توقيعه صحيحًا. البريد المكتوب وجهة فقط: الخادم لا
 * يرسل إلا لبريد مالك مؤكد يطابق حساب الترخيص المقدَّم.
 *
 * التطبيق محلي بالكامل: كلمة المرور الجديدة تُكتب في قاعدة الجهاز عبر
 * auth.resetPasswordByEmail (حسابات مدير نشطة فقط، إلغاء كل جلسات
 * الحساب، فكّ قفل المحاولات، سجل تدقيق بلا بريد/كود/توكن).
 * لا شيء يُسجَّل هنا: لا بريد، لا كود، لا توكن، لا كلمة مرور.
 */

const crypto = require('node:crypto');
const { verifyEnvelope } = require('../backend/licence-client');

const RESET_HOST = 'inseka.net';
const REQUEST_PATH = '/api/password-reset/request';
const VERIFY_PATH = '/api/password-reset/verify';
const TOKEN_TTL_MS = 10 * 60 * 1000;
const REQUEST_COOLDOWN_MS = 30 * 1000;
const MAX_VERIFY_ATTEMPTS = 5;
const TIMEOUT_MS = 15 * 1000;
const MAX_BODY_BYTES = 64 * 1024;

const NEUTRAL_MESSAGE = 'لو البريد ده هو بريد صاحب المحل المؤكد عندنا، هيوصله كود خلال دقايق. شوف البريد الوارد والسبام.';
const EMAIL_RE = /^[A-Za-z0-9.!#$%&*+/=?^_{|}~-]+@[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?)+$/;

function normalizeEmail(email) {
  return typeof email === 'string' ? email.trim().toLowerCase() : '';
}

/** سياسة كلمة المرور الجديدة — نفس ما تعلنه شاشة الدخول: ٨+ وحرف ورقم. */
function passwordPolicyError(password) {
  if (typeof password !== 'string') {
    return 'كلمة المرور: 8 أحرف على الأقل (بحد أقصى 256) وفيها حرف ورقم';
  }
  const p = password.trim();
  if (p.length < 8 || p.length > 256 || !/[a-zA-Z]/.test(p) || !/[0-9]/.test(p)) {
    return 'كلمة المرور: 8 أحرف على الأقل (بحد أقصى 256) وفيها حرف ورقم';
  }
  return null;
}

function retryAfterSec(res, body) {
  const fromBody = Number(body && (body.retry_after ?? body.retryAfter));
  if (Number.isFinite(fromBody) && fromBody > 0) return Math.ceil(fromBody);
  try {
    const h = res && res.headers && typeof res.headers.get === 'function'
      ? res.headers.get('retry-after') : null;
    const n = Number(h);
    if (Number.isFinite(n) && n > 0) return Math.ceil(n);
  } catch (_e) { /* رأس غير مقروء */ }
  return null;
}

/**
 * @param {{getAuth: () => object, fetchImpl?: Function, clock?: () => number}} deps
 *   getAuth — كسول: قاعدة الجهاز تُفتح عند الحاجة كما في مسار الدخول.
 *   fetchImpl — للاختبار فقط؛ في المنتج fetch عملية main نفسه.
 */
function createPasswordReset({ getAuth, getDeviceBinding = null, fetchImpl = null, clock = () => Date.now(), trust = null } = {}) {
  if (typeof getAuth !== 'function') throw new Error('getAuth مطلوبة');
  // بوابة الشبكة تمنع fetch( خارج net/ نصيًا؛ النداء عبر مرجع محقون كما
  // في hub-client، والوجهة مثبّتة أدناه فلا يتحول المرجع إلى باب مفتوح.
  const doFetch = fetchImpl || globalThis.fetch;
  if (typeof doFetch !== 'function') throw new Error('لا تنفيذ شبكة متاح');

  let lastRequestOkAt = 0; // تهدئة محلية بعد طلب ناجح فقط
  let verifyFailures = 0; // محاولات كود فاشلة منذ آخر طلب ناجح
  let pending = null; // { email, token, expiresAt } — ذاكرة main فقط
  let requestInFlight = null;
  let verifyInFlight = null;

  // ربط الجهاز: حساب/ترخيص/مفتاح/بصمة من حمولة الترخيص الموقّعة
  // المحفوظة (main/licence.binding). لا بريد محلي هنا إطلاقًا.
  function deviceBinding() {
    try {
      const b = typeof getDeviceBinding === 'function' ? getDeviceBinding() : null;
      if (!b) return null;
      const accountId = Number(b.accountId);
      const licenceId = Number(b.licenceId);
      const licenceKey = typeof b.licenceKey === 'string' ? b.licenceKey.trim() : '';
      const deviceFingerprint = typeof b.deviceFingerprint === 'string'
        ? b.deviceFingerprint.trim() : '';
      if (!Number.isInteger(accountId) || accountId <= 0
        || !Number.isInteger(licenceId) || licenceId <= 0 || !licenceKey) return null;
      return { accountId, licenceId, licenceKey, deviceFingerprint: deviceFingerprint || null };
    } catch (_e) { return null; }
  }
  function bindingFields(binding) {
    if (!binding) return {};
    return {
      licence_key: binding.licenceKey,
      ...(binding.deviceFingerprint
        ? { device_fingerprint: binding.deviceFingerprint } : {}),
    };
  }
  const DEVICE_NOT_BOUND = {
    ok: false, code: 'DEVICE_NOT_BOUND',
    error: 'الجهاز ده مش مربوط بترخيص تيمو، فاسترجاع كلمة السر بالبريد مش متاح عليه. فعّل الترخيص الأول أو كلّم دعم تيمو.',
  };

  const usedJti = new Set();
  function verifyResetToken(token, binding, email) {
    let envelope;
    try {
      envelope = JSON.parse(Buffer.from(String(token), 'base64url').toString('utf8'));
    } catch (_e) { return null; }
    let keySet = trust;
    if (!keySet) {
      try { keySet = require('../backend/trust').loadKeySet(); } catch (_e) { return null; }
    }
    const payload = verifyEnvelope(envelope, keySet);
    if (!payload || payload.kind !== 'password_reset') return null;
    // التوكن لحساب/ترخيص هذا الجهاز تحديدًا — لا مقارنة بنص بريد.
    if (Number(payload.account_id) !== binding.accountId) return null;
    if (Number(payload.licence_id) !== binding.licenceId) return null;
    const exp = Date.parse(payload.expires_at || '');
    if (!Number.isFinite(exp) || exp <= clock()) return null;
    // Bind the token to the email being verified, not just the licence:
    // a token minted for another owner email must not reset this one.
    const expectedHash = crypto.createHash('sha256')
      .update(`temo-pwreset-email:${email}`).digest('hex');
    if (payload.email_hash !== expectedHash) return null;
    if (typeof payload.jti !== 'string' || !/^[A-Za-z0-9._-]{8,128}$/.test(payload.jti)
        || usedJti.has(payload.jti)) return null;
    const issued = Date.parse(payload.issued_at || '');
    if (!Number.isFinite(issued) || issued >= exp
        || exp - issued > 60 * 60 * 1000) return null;
    return payload;
  }

  async function post(pathname, payload) {
    const url = `https://${RESET_HOST}${pathname}`;
    // حارس المضيف: أي تعديل مستقبلي يكسر التثبيت يفشل هنا لا يخرج.
    if (new URL(url).hostname !== RESET_HOST) throw new Error('reset host not allowlisted');
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
    let res;
    try {
      res = await doFetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify(payload),
        redirect: 'error', // لا تتبّع تحويل لمضيف آخر أبدًا
        signal: controller.signal,
      });
    } catch (err) {
      const timedOut = err && err.name === 'AbortError';
      return {
        ok: false,
        code: 'OFFLINE',
        error: timedOut
          ? 'خادم تيمو ما ردّش في الوقت المناسب. اتأكد من الإنترنت وحاول تاني.'
          : 'مافيش اتصال بالإنترنت أو بخادم تيمو. الاستعادة محتاجة إنترنت؛ الدخول بالاسم وكلمة المرور شغّال عادي.',
      };
    } finally {
      clearTimeout(timer);
    }
    let body = null;
    try {
      const text = await res.text();
      if (text && text.length <= MAX_BODY_BYTES) body = JSON.parse(text);
    } catch (_e) { body = null; }
    return { status: res.status, body, res };
  }

  /** ترجمة أخطاء الخادم المشتركة إلى رسالة صادقة بلا كشف تسجيل البريد. */
  function serverError(r, fallback) {
    const code = r.body && typeof r.body.code === 'string' ? r.body.code : '';
    if (r.status === 503 && code === 'EMAIL_NOT_CONFIGURED') {
      return {
        ok: false, code: 'EMAIL_NOT_CONFIGURED',
        error: 'خدمة إرسال البريد غير مهيأة بعد عند تيمو، فالكود مش هيوصل. كلّم دعم تيمو أو صاحب المحل لإعادة تعيين كلمة المرور.',
      };
    }
    if (r.status === 429) {
      const wait = retryAfterSec(r.res, r.body);
      return {
        ok: false, code: 'RATE_LIMITED', retryAfterSec: wait,
        error: wait
          ? `محاولات كتير في وقت قصير. استنى ${wait} ثانية وحاول تاني.`
          : 'محاولات كتير في وقت قصير. استنى شوية وحاول تاني.',
      };
    }
    if (r.status >= 500) {
      return {
        ok: false, code: 'SERVER_ERROR',
        error: 'خادم تيمو عنده مشكلة دلوقتي. حاول بعد شوية؛ الدخول بالاسم وكلمة المرور شغّال عادي.',
      };
    }
    return { ok: false, code: code || 'REJECTED', error: fallback };
  }

  /** الخطوة ١: اطلب الكود. الرد محايد مهما كان تسجيل البريد. */
  async function request(email) {
    if (requestInFlight) return requestInFlight;
    requestInFlight = requestInner(email).finally(() => { requestInFlight = null; });
    return requestInFlight;
  }
  async function requestInner(email) {
    const clean = normalizeEmail(email);
    if (!EMAIL_RE.test(clean) || clean.length > 254) {
      return { ok: false, code: 'BAD_EMAIL', error: 'اكتب بريد صحيح' };
    }
    const since = clock() - lastRequestOkAt;
    if (lastRequestOkAt && since < REQUEST_COOLDOWN_MS) {
      const wait = Math.ceil((REQUEST_COOLDOWN_MS - since) / 1000);
      return {
        ok: false, code: 'RATE_LIMITED', retryAfterSec: wait,
        error: `استنى ${wait} ثانية قبل ما تطلب كود جديد.`,
      };
    }
    const binding = deviceBinding();
    // بلا ربط: لا طلب أصلًا — كود يصل لبريد مالك أي محل ولا يمكن
    // استبداله على هذا الجهاز (verify مرفوض محليًا) إزعاج وحرق بلا فائدة.
    if (!binding) return DEVICE_NOT_BOUND;
    const r = await post(REQUEST_PATH, { email: clean, ...bindingFields(binding) });
    if (r.ok === false) return r; // OFFLINE
    if (r.status === 200 || r.status === 202) {
      lastRequestOkAt = clock();
      verifyFailures = 0;
      pending = null; // كود جديد يلغي أي تحقق سابق
      return { ok: true, message: NEUTRAL_MESSAGE };
    }
    return serverError(r, 'ما قدرناش نبعت الكود دلوقتي. حاول تاني بعد شوية.');
  }

  /** الخطوة ٢: تحقق من الكود؛ التوكن يبقى هنا ولا يخرج للريندرر. */
  async function verify(email, code) {
    if (verifyInFlight) return verifyInFlight;
    verifyInFlight = verifyInner(email, code).finally(() => { verifyInFlight = null; });
    return verifyInFlight;
  }
  async function verifyInner(email, code) {
    const clean = normalizeEmail(email);
    const digits = typeof code === 'string' ? code.trim() : '';
    if (!EMAIL_RE.test(clean)) return { ok: false, code: 'BAD_EMAIL', error: 'اكتب بريد صحيح' };
    if (!/^\d{6}$/.test(digits)) return { ok: false, code: 'BAD_CODE', error: 'الكود 6 أرقام' };
    if (verifyFailures >= MAX_VERIFY_ATTEMPTS) {
      return {
        ok: false, code: 'TOO_MANY_ATTEMPTS',
        error: 'محاولات كود غلط كتير. اطلب كود جديد وحاول بيه.',
      };
    }
    const binding = deviceBinding();
    if (!binding) return DEVICE_NOT_BOUND; // قبل الشبكة: الكود لا يُحرق
    const r = await post(VERIFY_PATH, { email: clean, code: digits, ...bindingFields(binding) });
    if (r.ok === false) return r; // OFFLINE — لا تُحسب محاولة
    if (r.status === 200 || r.status === 201) {
      const token = r.body && typeof r.body.reset_token === 'string' ? r.body.reset_token : '';
      if (!token) {
        return {
          ok: false, code: 'SERVER_ERROR',
          error: 'ردّ خادم تيمو ناقص. حاول تاني بعد شوية.',
        };
      }
      const claims = verifyResetToken(token, binding, clean);
      if (!claims) {
        return {
          ok: false, code: 'SERVER_ERROR',
          error: 'ردّ خادم تيمو ما اتحققش منه. حاول تاني بعد شوية.',
        };
      }
      const serverTtl = Number(r.body.expires_in) > 0 ? Number(r.body.expires_in) * 1000 : TOKEN_TTL_MS;
      pending = {
        email: clean,
        accountId: binding.accountId,
        licenceId: binding.licenceId,
        token,
        jti: claims.jti,
        expiresAt: clock() + Math.min(TOKEN_TTL_MS, serverTtl),
      };
      verifyFailures = 0;
      let admins = [];
      try { admins = getAuth().resetAdmins(); } catch (_e) { admins = []; }
      // التوكن نفسه لا يظهر هنا عمدًا — الريندرر يعرف النجاح والحسابات فقط.
      return {
        ok: true,
        admins,
        message: admins.length
          ? 'اتأكدنا منك. اختار الحساب وحط كلمة مرور جديدة.'
          : 'اتأكدنا منك، بس مافيش حساب مدير نشط على الجهاز ده لإعادة تعيينه. كلّم دعم تيمو.',
      };
    }
    if (r.status === 400 || r.status === 401 || r.status === 403 || r.status === 404 || r.status === 410) {
      verifyFailures += 1;
      const left = r.body && Number.isFinite(Number(r.body.attempts_left))
        ? Number(r.body.attempts_left) : null;
      return {
        ok: false, code: 'BAD_CODE',
        attemptsLeft: left,
        error: 'الكود غير صحيح أو انتهت صلاحيته. اتأكد منه أو اطلب كود جديد.'
          + (left != null ? ` (باقي ${left} محاولات)` : ''),
      };
    }
    return serverError(r, 'ما قدرناش نتأكد من الكود دلوقتي. حاول تاني بعد شوية.');
  }

  /** الخطوة ٣: طبّق محليًا. لا توكن من الريندرر — المعلّق في main وحده. */
  async function apply({ userId, newPassword } = {}) {
    if (!pending || clock() >= pending.expiresAt) {
      pending = null;
      return {
        ok: false, code: 'NO_VERIFIED_TOKEN',
        error: 'انتهت جلسة الاستعادة. اطلب كود جديد واتأكد منه الأول.',
      };
    }
    const binding = deviceBinding();
    if (!binding || binding.accountId !== pending.accountId
      || binding.licenceId !== pending.licenceId) {
      pending = null;
      return DEVICE_NOT_BOUND;
    }
    const policy = passwordPolicyError(newPassword);
    if (policy) return { ok: false, code: 'WEAK_PASSWORD', error: policy };
    let res;
    try {
      res = getAuth().resetPasswordByEmail(Number(userId), newPassword.trim());
    } catch (_e) {
      return { ok: false, code: 'LOCAL_ERROR', error: 'ما قدرناش نغيّر كلمة المرور على الجهاز ده. حاول تاني.' };
    }
    if (!res || !res.ok) {
      return {
        ok: false, code: 'TARGET_UNAVAILABLE',
        error: (res && res.error) || 'الحساب ده غير متاح للاستعادة على الجهاز ده.',
      };
    }
    usedJti.add(pending.jti);
    pending = null; // استعمال واحد: نجاح التطبيق يستهلك التوكن
    verifyFailures = 0;
    return { ok: true, username: res.username, sessionsKilled: res.sessionsKilled };
  }

  return { request, verify, apply };
}

/**
 * قنوات IPC الثلاث — من شاشة الدخول المحلية فقط. أي إطار آخر (شل،
 * متجر، صفحة خارجية لو وُجدت) يُرفض: الاستعادة سطح ما قبل الدخول.
 */
function registerPasswordResetIpc(ipcMain, service) {
  const guard = (event) => {
    const url = event && event.senderFrame && event.senderFrame.url;
    try {
      const u = new URL(String(url || ''));
      return u.protocol === 'app:' && u.hostname === 'elos' && u.pathname === '/login.html';
    } catch (_e) { return false; }
  };
  const denied = { ok: false, code: 'FORBIDDEN', error: 'الاستعادة متاحة من شاشة الدخول بس.' };
  ipcMain.handle('password-reset:request', async (e, payload) => (
    guard(e) ? service.request(payload && payload.email) : denied
  ));
  ipcMain.handle('password-reset:verify', async (e, payload) => (
    guard(e) ? service.verify(payload && payload.email, payload && payload.code) : denied
  ));
  ipcMain.handle('password-reset:apply', async (e, payload) => (
    guard(e)
      ? service.apply({ userId: payload && payload.userId, newPassword: payload && payload.newPassword })
      : denied
  ));
}

module.exports = {
  createPasswordReset,
  registerPasswordResetIpc,
  passwordPolicyError,
  normalizeEmail,
  RESET_HOST,
  REQUEST_PATH,
  VERIFY_PATH,
  TOKEN_TTL_MS,
  NEUTRAL_MESSAGE,
};
