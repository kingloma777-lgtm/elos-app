'use strict';

/**
 * تركيب عميل الترخيص مرة واحدة، وربطه بما يحتاجه.
 *
 * ثلاثة أشياء تُقرَّر هنا، ولا تُقرَّر في مكان آخر:
 *
 *   ١. من أين يُسأل: `config/licence.json`، ويُتجاوز بـ ELOS_LICENCE_URL.
 *      العنوان إعداد لا كود، حتى يشير نفس البناء إلى نسخة محلية أثناء
 *      التطوير وإلى المضيف المنشور في الميدان.
 *
 *   ٢. بمن يثق: `loadKeySet()` بلا وسائط — أي الإنتاج وحده. لا شيء هنا
 *      يقرأ المفتاح من البيئة ولا من الشبكة.
 *
 *   ٣. أي ساعة: بصمة الساعة، لا ساعة النظام، حتى لا يمدّ التراجع الزمني
 *      ترخيصًا.
 *
 * ونبضة الترخيص تُجدوَل هنا أيضًا (Audit F2): عند الإقلاع وكل بضع ساعات،
 * ما دام مفتاح محفوظ. كانت `heartbeat()` موجودة ولا يناديها أحد، فإيقاف
 * الخادم لا يصل إلى جهاز يعمل أبدًا. النبضة لا تمنع إقلاعًا ولا بيعًا:
 * فشل النقل يبقي آخر حالة متحققة، وجواب إيقاف موقّع مربوط يحلّ محلّها
 * في الحالة المحفوظة (سياسة بوابة الإقلاع قرار منفصل لم يُمسّ).
 */

const fs = require('node:fs');
const path = require('node:path');

const { createLicenceClient } = require('../backend/licence-client');
const { createClockMark } = require('../backend/clock');
const { loadKeySet } = require('../backend/trust');
const { deviceIdentity } = require('../backend/device-id');

const CONFIG_PATH = path.join(__dirname, '..', '..', 'config', 'licence.json');

// الخادم يتوقع نبضة كل بضع ساعات (temo-web/API.md)؛ ست ساعات توازن بين
// وصول الإيقاف وحمل الخادم، وقابلة للضبط من config/licence.json.
const DEFAULT_HEARTBEAT_MS = 6 * 60 * 60 * 1000;

function readConfig() {
  let file = {};
  try {
    file = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
  } catch (_err) {
    file = {};
  }
  return {
    baseUrl: process.env.ELOS_LICENCE_URL || file.baseUrl || 'https://inseka.net',
    timeoutMs: Number(file.timeoutMs) > 0 ? Number(file.timeoutMs) : 8000,
    heartbeatMs: Number(file.heartbeatMs) > 0 ? Number(file.heartbeatMs) : DEFAULT_HEARTBEAT_MS,
    bootGate: resolveBootGate(file.bootGate, process.env.ELOS_LICENCE_BOOT_GATE),
  };
}

/**
 * سياسة بوابة الإقلاع — قرار المالك، معزول في مكان واحد.
 *
 * الموثّق والقائم: `log-only` — التطبيق يفتح على التنصيب/الدخول،
 * والترخيص يُسأل ويُسجَّل ولا يمنع الإقلاع. البديل `enforce` يهبط
 * بمن لا تسمح له البوابة على شاشة الترخيص.
 *
 * البيئة تستطيع التصعيد فقط (`enforce`) ولا تستطيع التخفيف: بناءٌ
 * مضبوط `enforce` في ملفه لا يفتحه متغيّر بيئة على جهاز عميل.
 */
function resolveBootGate(fileValue, envValue) {
  if (fileValue === 'enforce' || envValue === 'enforce') return 'enforce';
  return 'log-only';
}

/**
 * حسم الإقلاع من سياسة وبوابة — دالة نقية تُختبر وحدها.
 * اختلاف الجهاز وحده (`device-mismatch`: حمولة موقَّعة مربوطة بجهاز
 * آخر) يهبط تحت `enforce` على شاشة نقل التفعيل كما عندهم
 * (`main/windows.js` يفتح transfer.html عند عدم تطابق الجهاز) بدل
 * شاشة الترخيص العامة؛ و`log-only` لا يتغيّر: يفتح على العمل.
 * @returns {{policy:string, allow:boolean, entry:'work'|'license'|'transfer', reason:string}}
 */
function bootDecision(policy, gate) {
  const allow = Boolean(gate && gate.allow);
  const resolved = policy === 'enforce' ? 'enforce' : 'log-only';
  const reason = (gate && gate.reason) || '-';
  return {
    policy: resolved,
    allow,
    entry: resolved !== 'enforce' || allow
      ? 'work'
      : (reason === 'device-mismatch' ? 'transfer' : 'license'),
    reason,
  };
}

/**
 * جدولة نبضة الترخيص: نداء فوري غير حاجب عند البدء، ثم دوريًا.
 *
 * بلا مفتاح محفوظ لا نداء (النبضة لا تربط ولا تُنشئ). النداءات لا تتراكب:
 * نبضة بطيئة تُسقط التي بعدها لا تُضاعفها. ولا ترمي أبدًا — كل فشل يُسلَّم
 * إلى `onResult`/`onError` ويُنسى حتى الموعد التالي، لأن غياب الجواب
 * يعني: بِع على آخر ما تحقّق.
 *
 * @param {{client:object, identity:Function, intervalMs?:number,
 *          onResult?:Function, onError?:Function,
 *          setIntervalImpl?:Function, clearIntervalImpl?:Function}} deps
 * @returns {{tick:Function, stop:Function}}
 */
function startLicenceHeartbeat({
  client,
  identity,
  intervalMs = DEFAULT_HEARTBEAT_MS,
  onResult = null,
  onError = null,
  setIntervalImpl = setInterval,
  clearIntervalImpl = clearInterval,
}) {
  let inFlight = null;
  let stopped = false;

  function tick() {
    if (stopped) return Promise.resolve(null);
    if (inFlight) return inFlight;
    inFlight = (async () => {
      try {
        const state = client.readState();
        if (!state || !state.licenceKey) return null;
        const id = identity();
        const out = await client.heartbeat({
          key: state.licenceKey,
          fingerprint: id.fingerprint,
          installId: id.installId,
          hardware: id.hardware,
        });
        if (onResult) onResult(out);
        return out;
      } catch (err) {
        if (onError) onError(err);
        return null;
      } finally {
        inFlight = null;
      }
    })();
    return inFlight;
  }

  // نبضة الإقلاع: تُطلق ولا تُنتظر — الإقلاع لا يقف على شبكة.
  tick();
  const timer = setIntervalImpl(() => { tick(); }, intervalMs);
  if (timer && typeof timer.unref === 'function') timer.unref();

  return {
    tick,
    stop() {
      stopped = true;
      clearIntervalImpl(timer);
    },
  };
}

/**
 * @param {{app: object, dataDir: string, transport?: Function,
 *          identity?: Function, trust?: object, config?: object}} deps
 * `identity`/`trust`/`config` حقنٌ للاختبار الصناعي وحده؛ الإنتاج
 * يستدعي بلا أيٍّ منها فيأخذ هوية الجهاز ومفاتيح الإنتاج والملف.
 */
function createLicence({ app, dataDir, transport, identity: identityImpl, trust: trustImpl, config }) {
  const cfg = { ...readConfig(), ...(config || {}) };
  if (config && config.bootGate) {
    cfg.bootGate = resolveBootGate(config.bootGate, process.env.ELOS_LICENCE_BOOT_GATE);
  }
  const clock = createClockMark({ app });

  // مجموعة الثقة تُحمَّل مرة واحدة عند الإقلاع. لو كان الملف مفقودًا فهذا
  // عيب بناء، ويُرمى — لكنه لا يوقف البيع: العميل بلا مفاتيح لا يتحقق من
  // شيء، فيرجع إلى `no-payload`، والدرج يفتح.
  const trust = trustImpl || loadKeySet();

  const client = createLicenceClient({
    app,
    baseUrl: cfg.baseUrl,
    trust,
    clock,
    transport,
    timeoutMs: cfg.timeoutMs,
  });

  /** الهوية الحالية: رقم التنصيب، والبصمة، والدليل. */
  function identity() {
    return identityImpl ? identityImpl() : deviceIdentity({ dataDir });
  }

  /**
   * حالة/بوابة هذا الجهاز تحديدًا — لا بصمة محفوظة.
   *
   * `client.status()` بلا بصمة يقارن الحمولة ببصمتها هي، فنسخ قاعدة
   * البيانات إلى جهاز آخر كان يبيع أوفلاين للأبد. كل مستدعي إنتاج
   * يمرّ من هنا، فتُقاس الحمولة على بصمة الجهاز الحالي دائمًا.
   */
  function status() {
    return client.status({ fingerprint: identity().fingerprint });
  }

  function gate() {
    return client.gate({ fingerprint: identity().fingerprint });
  }

  /** حسم إقلاع هذا الجهاز بسياسة المالك المعزولة أعلاه. */
  function boot() {
    return bootDecision(cfg.bootGate, gate());
  }

  /** نبضة الإقلاع والدورية لهذا العميل بهوية هذا الجهاز. */
  function startHeartbeat(opts = {}) {
    return startLicenceHeartbeat({
      client,
      identity,
      intervalMs: cfg.heartbeatMs,
      ...opts,
    });
  }

  /**
   * ربط هذا الجهاز بحساب/ترخيص تيمو — لاسترجاع كلمة السر بالبريد.
   * من حمولة موقّعة محفوظة أعيد التحقق منها (client.status)، وبصمة
   * الجهاز الحالية يجب أن تطابق بصمة الحمولة. بلا حمولة = لا ربط.
   */
  function binding() {
    try {
      const id = identity();
      const state = client.status({ fingerprint: id.fingerprint });
      const payload = state && state.payload;
      if (!payload || !payload.account_id || !payload.licence_id || !payload.licence_key) return null;
      if (payload.device_fingerprint
        && String(payload.device_fingerprint) !== String(id.fingerprint)) return null;
      return {
        accountId: Number(payload.account_id),
        licenceId: Number(payload.licence_id),
        licenceKey: String(payload.licence_key),
        deviceFingerprint: id.fingerprint,
      };
    } catch (_e) { return null; }
  }

  return {
    client, clock, trust, identity, binding, startHeartbeat,
    status, gate, boot, bootGate: cfg.bootGate, baseUrl: cfg.baseUrl,
  };
}

module.exports = {
  createLicence, startLicenceHeartbeat, resolveBootGate, bootDecision,
  DEFAULT_HEARTBEAT_MS, CONFIG_PATH,
};
