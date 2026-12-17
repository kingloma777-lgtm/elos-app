'use strict';

/**
 * بوابة الشبكة المحلية — من يتكلّم، وبأي حقّ، وكم مرة.
 *
 * ══════════════════════════════════════════════════════════════════
 * الخمسة التي يحملها كل طلب
 * ══════════════════════════════════════════════════════════════════
 *
 *   x-elos-protocol    «1» — نسخة البروتوكول. عميل قديم يُرفض صراحةً
 *                      بدل أن يُفسَّر طلبه خطأً.
 *   x-elos-device      معرّف الجهاز (UUID) الذي أنشأه المضيف عند الاقتران.
 *   x-elos-token       التوكن السري (32 بايت سادس عشري). المضيف يحفظ بصمته
 *                      فقط، ويقارن البصمة بزمن ثابت.
 *   x-elos-timestamp   ميلي ثانية. خارج ±120 ثانية ⇒ رفض.
 *   x-elos-nonce       عشوائي لكل طلب. تكراره ⇒ رفض (إعادة إرسال).
 *
 * ══════════════════════════════════════════════════════════════════
 * لماذا لا توقيع HMAC
 * ══════════════════════════════════════════════════════════════════
 *
 * التوقيع يحتاج المفتاح نفسه على الخادم، والخادم يحفظ **بصمة** التوكن لا
 * التوكن — وهذا مقصود: من يقرأ قاعدة الميتا لا ينتحل جهازًا. فالمصادقة
 * بالتوكن مباشرةً، ومنع الإعادة بالطابع الزمني + الـnonce. والحدّ المعروف:
 * من يلتقط الطلب على الشبكة يرى التوكن — لا TLS على شبكة محل. مكتوب لا
 * مسكوت عنه، والحلّ (شهادة محلية) خارج نطاق هذه المرحلة.
 *
 * ══════════════════════════════════════════════════════════════════
 * جهاز ∩ مستخدم
 * ══════════════════════════════════════════════════════════════════
 *
 * الجهاز يُثبت أن هذا **جهاز مقترن**، لا أن صاحبه موظف. الجلسة
 * (`x-session-id`) تُثبت المستخدم. الاثنان مطلوبان: جهاز مقترن بلا جلسة
 * لا يرى شيئًا، وجلسة صحيحة من جهاز غير مقترن لا تُقبل.
 */

const { hashToken, sameHash } = require('../lan-registry');

const HEADERS = Object.freeze({
  protocol: 'x-elos-protocol',
  device: 'x-elos-device',
  token: 'x-elos-token',
  timestamp: 'x-elos-timestamp',
  nonce: 'x-elos-nonce',
});

const PROTOCOL = '1';

/** نافذة الطابع الزمني: ±120 ثانية. */
const WINDOW_MS = 120000;

/** سقف الطلبات لكل جهاز في الثانية. */
const PER_DEVICE_PER_SEC = 20;

/** سقف طلبات الاقتران لكل عنوان في الدقيقة. */
const PAIR_PER_MINUTE = 5;

/**
 * مسارات لا يطلبها جهاز فرعي. ليست «إخفاءً» بل حدود صلاحية: من يبيع على
 * شاشة فرعية لا يُنشئ أرقام اقتران ولا يُلغي أجهزة ولا يقرأ نسخة احتياطية.
 * الردّ 403 صريح باسم الحالة، لا 404 مُضلّل.
 */
const HOST_ONLY = Object.freeze([
  // عناوين المضيف نفسها: الأصل قصد حصرها بالـloopback (`isLoopbackRequest`)
  // لكن فحصه ميّت على مسار HTTP (لا `socket` في كائن الطلب ⇒ عنوان فارغ
  // يُسمح له)، فأي جهاز LAN كان يقرأ طوبولوجيا المضيف. هنا تُحفظ النية
  // لا الثغرة: المسار عام محليًا عبر `elos-db://` (اكتشاف قبل الدخول)،
  // وممنوع على جهاز فرعي مقترن عبر LAN — انحراف أمني متعمّد موثّق.
  'api/network/local-ips',
  'api/network/pairing',
  'api/network/revoke',
  'api/network/block-client',
  'api/network/connected-clients',
  'api/network/rename-client',
  'api/network/remove-client',
  'api/network/discover',
  'api/network/test-connection',
  'api/network/client-heartbeat',
  'api/backup',
  'api/licence',
  // إعداد أول وإعداد شبكة: أفعال مضيف — جهاز فرعي مقترن لا ينشئ أول
  // مدير على المضيف. (أقفال السجلات api/lock/* ليست هنا عمدًا:
  // غرضها التنسيق بين الأجهزة، وlicense/transfer ردّه فشل بلا كتابة.)
  'setup',
  'api/network/configure',
  'mobile-link',
  // التحديث فعل مضيف: جهاز فرعي لا يفحص ولا ينزّل ولا يثبّت.
  'update',
]);

function isHostOnly(route) {
  if (!route) return false;
  return HOST_ONLY.some((p) => {
    if (route === p) return true;
    // الحدّ التالي قد يكون `/` أو `-` أو `_` أو نهاية. الفحص بـ`${p}/`
    // وحده كان يترك `api/network/pairing-pin` يمرّ لأن ما بعده `-` لا `/`
    // — أي أن أخطر مسار (إنشاء رقم اقتران) كان مفتوحًا لجهاز فرعي.
    if (!route.startsWith(p)) return false;
    const next = route.charAt(p.length);
    return next === '' || next === '/' || next === '-' || next === '_';
  });
}

/** مسارات عامة: قبل المصادقة بالتوكن، لأنها هي التي تُنشئها. */
const PUBLIC = Object.freeze(['health', 'pair']);

/**
 * @param {object} deps
 * @param {object} deps.registry   سجل الأجهزة
 * @param {() => number} [deps.now]
 * @param {number} [deps.windowMs]
 * @param {number} [deps.perDevicePerSec]
 * @param {number} [deps.pairPerMinute]
 * @param {number} [deps.maxNonces]
 */
function createLanGuard({
  registry,
  now,
  windowMs = WINDOW_MS,
  perDevicePerSec = PER_DEVICE_PER_SEC,
  pairPerMinute = PAIR_PER_MINUTE,
  maxNonces = 4096,
} = {}) {
  if (!registry) throw new TypeError('createLanGuard يحتاج سجل الأجهزة');
  const clock = typeof now === 'function' ? now : () => Date.now();

  /** nonce → وقت انتهاء صلاحيته. محدود الحجم: لا ينمو بلا سقف. */
  const nonces = new Map();
  /** deviceId → [طوابع آخر ثانية] */
  const deviceHits = new Map();
  /** ip → [طوابع آخر دقيقة] */
  const pairHits = new Map();

  function purgeNonces(at) {
    for (const [nonce, exp] of nonces) {
      if (exp <= at) nonces.delete(nonce);
      else break;
    }
    // سقف صريح: لو امتلأ قبل انتهاء الصلاحية نُسقط الأقدم.
    while (nonces.size > maxNonces) {
      const oldest = nonces.keys().next().value;
      nonces.delete(oldest);
    }
  }

  function rateOk(deviceId, at) {
    const list = (deviceHits.get(deviceId) || []).filter((t) => at - t < 1000);
    if (list.length >= perDevicePerSec) {
      deviceHits.set(deviceId, list);
      return false;
    }
    list.push(at);
    deviceHits.set(deviceId, list);
    return true;
  }

  function pairAllowed(ip, at) {
    const list = (pairHits.get(ip) || []).filter((t) => at - t < 60000);
    if (list.length >= pairPerMinute) {
      pairHits.set(ip, list);
      return false;
    }
    list.push(at);
    pairHits.set(ip, list);
    return true;
  }

  const deny = (status, code, message) => ({ ok: false, status, code, message });

  /**
   * تحقّق طلب موثَّق.
   * @param {Map<string,string>|object} headers
   * @param {{method?: string, route: string}} target
   */
  function verify(headers, target = {}, ip) {
    const get = (name) => {
      if (!headers) return null;
      if (typeof headers.get === 'function') return headers.get(name);
      const key = Object.keys(headers).find((k) => k.toLowerCase() === name);
      return key ? headers[key] : null;
    };

    const protocol = get(HEADERS.protocol);
    if (!protocol) return deny(400, 'PROTOCOL_REQUIRED', 'رأس البروتوكول مطلوب');
    if (String(protocol) !== PROTOCOL) {
      return deny(426, 'PROTOCOL_MISMATCH', `البروتوكول المطلوب ${PROTOCOL}، وصل ${protocol}`);
    }

    const deviceId = get(HEADERS.device);
    const token = get(HEADERS.token);
    if (!deviceId || !token) return deny(401, 'NO_CREDENTIALS', 'معرّف الجهاز والتوكن مطلوبان');

    const at = clock();
    const stamp = Number(get(HEADERS.timestamp));
    if (!Number.isFinite(stamp)) return deny(401, 'NO_TIMESTAMP', 'الطابع الزمني مطلوب');
    if (Math.abs(at - stamp) > windowMs) {
      return deny(401, 'STALE_REQUEST', `الطابع الزمني خارج النافذة (±${Math.round(windowMs / 1000)} ثانية)`);
    }

    const nonce = get(HEADERS.nonce);
    if (!nonce) return deny(401, 'NO_NONCE', 'الـnonce مطلوب');
    purgeNonces(at);
    if (nonces.has(nonce)) return deny(401, 'REPLAY', 'الطلب مُعاد إرساله');
    // لا يُستهلك الـnonce قبل المصادقة: مهاجم بلا توكن كان يحرق
    // nonce شرعيًّا ملتقطًا فيُرفض صاحبه REPLAY. الاستهلاك عند النجاح
    // وحده (قبل الإرجاع) — وإعادة الإرسال بعد نجاح تُرفض كما يجب.

    const auth = registry.authenticate({ deviceId, token });
    if (!auth.ok) {
      const code = auth.code;
      if (code === 'REVOKED') return deny(401, 'REVOKED', 'الجهاز مُلغى — أعد الاقتران');
      if (code === 'BLOCKED') return deny(403, 'BLOCKED', 'الجهاز محظور من الجهاز الرئيسي');
      if (code === 'UNKNOWN_DEVICE') return deny(401, 'UNKNOWN_DEVICE', 'جهاز غير معروف');
      return deny(401, 'BAD_TOKEN', 'توكن غير صحيح');
    }

    if (!rateOk(deviceId, at)) {
      return deny(429, 'RATE_LIMITED', `أكثر من ${perDevicePerSec} طلبًا في الثانية`, { 'retry-after': '1' });
    }

    if (target.route && isHostOnly(target.route) && auth.device.scope !== 'admin') {
      return deny(403, 'OUT_OF_SCOPE', `المسار «${target.route}» خارج صلاحية جهاز فرعي`);
    }

    // جهاز ∩ مستخدم: التوكن يثبت الجهاز، والجلسة تُثبت المستخدم.
    const session = get('x-session-id');
    if (target.route && !PUBLIC.includes(target.route) && !session) {
      return deny(401, 'NO_SESSION', 'جلسة المستخدم مطلوبة فوق توكن الجهاز');
    }

    nonces.set(nonce, at + windowMs);
    registry.touch(deviceId, ip);
    return { ok: true, device: auth.device };
  }

  return {
    verify,
    pairAllowed,
    isPublic: (route) => PUBLIC.includes(route),
    isHostOnly,
    HEADERS,
    PROTOCOL,
    // للتشخيص والاختبار
    _nonces: nonces,
    _hash: hashToken,
    _same: sameHash,
  };
}

module.exports = {
  createLanGuard,
  HEADERS,
  PROTOCOL,
  WINDOW_MS,
  PER_DEVICE_PER_SEC,
  PAIR_PER_MINUTE,
  HOST_ONLY,
  PUBLIC,
  isHostOnly,
};
