'use strict';

/**
 * وضع الجهاز — القرار الواحد الذي يحدّد ما يفعله هذا التنصيب.
 *
 * ══════════════════════════════════════════════════════════════════
 * لماذا ملف مستقل، ولماذا لا يُقرأ من الريندرر
 * ══════════════════════════════════════════════════════════════════
 *
 * الوضع اليوم يعيش في `localStorage` وحده — `api.js:29` و`first-setup-screen.js:11`
 * و`license-screen.js:1367`. أي أن **الريندرر** هو من يقرّر إن كان هذا الجهاز
 * عميلًا، وmain لا يعرف شيئًا. ولهذا:
 *
 *   · `api.js:152` يحوّل كل طلب إلى `http://<ip>:48572` في وضع العميل،
 *     و`main.js:468` يلغي كل طلب ليس إلى `127.0.0.1:48572` — فالتطبيق يموت
 *     في وضع العميل، ولا شيء في main يستطيع أن يعرف أنه في وضع عميل أصلًا.
 *   · مسح `localStorage` (أو تحديث يفرّغه) يعيد الجهاز «مستقلًا» بلا قرار.
 *   · لا يوجد مكان واحد يُسأل: «هل هذا الجهاز مضيف أم عميل؟».
 *
 * فالوضع هنا: ملف على القرص، في مجلد البيانات، يقرأه main وحده ويكتبه وحده،
 * والريندرر يسأل عبر الجسر. الريندرر لا يقرّر.
 *
 * ══════════════════════════════════════════════════════════════════
 * لماذا حالة لا نصّ
 * ══════════════════════════════════════════════════════════════════
 *
 * `'client'` كنصّ يُكتب في أي مكان. أما هنا فلكل انتقال شرط، وبعض الانتقالات
 * **ممنوعة** لأنها تفقد بيانات:
 *
 *   · `host → client`: المضيف يحمل القاعدة المرجعية. صيرورته عميلًا تفصل
 *     قاعدة عن شاشة — البيانات تبقى على القرص ولا يراها أحد. لا تُسمح إلا
 *     بـ`force` صريح وسبب مكتوب، ويُسجَّل الانتقال في السجل.
 *   · `client → host`: العميل لا يحمل بيانات تشغيلية. صيرورته مضيفًا تعرض
 *     قاعدة فارغة كأنها «كل البيانات» — أسوأ من المنع.
 *
 * `standalone` (مستقل) هو الوضع الطبيعي لجهاز واحد: قاعدة محلية، بلا شبكة.
 * `host` يضيف خدمة الشبكة المحلية فوق نفس القاعدة. `client` لا قاعدة له.
 *
 * ══════════════════════════════════════════════════════════════════
 * الترخيص (N-1)
 * ══════════════════════════════════════════════════════════════════
 *
 * جهاز العميل **لا يحتاج ترخيصًا خاصًا به**: هو امتداد لشاشة المضيف،
 * والترخيص على المضيف. هذا ما تعنيه `needsOwnLicence()`، وهي القرار الوحيد
 * الذي تقرأه بوابة الإقلاع. بقية الأوضاع تحتاج ترخيصًا كاملًا كما اليوم.
 *
 * الملف بلا Electron عن قصد: `require` له لا يشغّل التطبيق، فيُختبَر وحده.
 */

const fs = require('node:fs');
const path = require('node:path');

/** الأوضاع الثلاثة. لا رابع، ولا مرادفات. */
const MODES = Object.freeze(['standalone', 'host', 'client']);

/** الوضع قبل أي قرار. ليس وضعًا يُختار — هو غياب القرار. */
const UNCONFIGURED = 'unconfigured';

/** اسم الملف داخل مجلد البيانات. منفصل عن `device.json` (هوية الترخيص). */
const STATE_FILE = 'device-mode.json';

/**
 * منفذ الشبكة المحلية. الرقم ليس تخمينًا: هو نفسه في `api.js:40`،
 * و`first-setup-screen.js:13`، و`main.js:468`. يُعرَّف هنا **مرة واحدة**
 * ليستورده خادم P2 بدل أن يكرّره رقمًا رابعًا.
 */
const DEFAULT_PORT = 48572;

/**
 * الانتقالات المسموحة بلا `force`. ما ليس هنا ممنوع.
 * الانتقال إلى الوضع نفسه مسموح دائمًا (idempotent) ويُعالَج قبل الجدول.
 */
const ALLOWED = Object.freeze({
  [UNCONFIGURED]: Object.freeze(['standalone', 'host', 'client']),
  standalone: Object.freeze(['host', 'client']),
  host: Object.freeze(['standalone']),
  client: Object.freeze(['standalone']),
});

/** ما يحتاج `force` وسببًا مكتوبًا — لأن الانتقال يفقد وصولًا إلى بيانات. */
const NEEDS_FORCE = Object.freeze({
  host: Object.freeze(['client']),
  client: Object.freeze(['host']),
});

/** سبب المنع، مقروءًا لمن يسأل «لماذا رُفضت؟». */
const REFUSAL = Object.freeze({
  'host>client': 'المضيف يحمل القاعدة المرجعية؛ صيرورته عميلًا تفصلها عن الشاشة',
  'client>host': 'العميل بلا بيانات تشغيلية؛ صيرورته مضيفًا تعرض قاعدة فارغة كأنها كل البيانات',
});

class DeviceModeError extends Error {
  constructor(code, message, details) {
    super(message);
    this.name = 'DeviceModeError';
    this.code = code;
    this.details = details;
  }
}

/**
 * عنوان مضيف صالح: IPv4 حرفي أو اسم مضيف. لا مخطَّط، ولا شرطة مائلة،
 * ولا مسافة. الرفض هنا أفضل من فشل اتصال لاحق لا يعرف سببه.
 */
function normaliseHost(value) {
  if (value === null || value === undefined) return null;
  if (typeof value === 'object') {
    const address = normaliseHost(value.address);
    if (!address) return null;
    const port = value.port === undefined || value.port === null ? DEFAULT_PORT : Number(value.port);
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      throw new DeviceModeError('INVALID_PORT', `منفذ غير صالح: ${value.port}`, { port: value.port });
    }
    return { address, port };
  }

  const raw = String(value).trim();
  if (!raw) return null;
  if (/[:/\\\s]/.test(raw)) {
    throw new DeviceModeError(
      'INVALID_ADDRESS',
      `عنوان المضيف لا يحمل مخطَّطًا ولا منفذًا ولا مسافة: «${raw}»`,
      { address: raw },
    );
  }
  // IPv4 حرفي، أو اسم مضيف بأحرف آمنة.
  const ipv4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(raw);
  if (ipv4) {
    const parts = ipv4.slice(1).map(Number);
    if (parts.some((n) => n > 255)) {
      throw new DeviceModeError('INVALID_ADDRESS', `عنوان IPv4 غير صالح: «${raw}»`, { address: raw });
    }
    return { address: raw, port: DEFAULT_PORT };
  }
  if (!/^[a-zA-Z0-9]([a-zA-Z0-9-]*[a-zA-Z0-9])?(\.[a-zA-Z0-9]([a-zA-Z0-9-]*[a-zA-Z0-9])?)*$/.test(raw)) {
    throw new DeviceModeError('INVALID_ADDRESS', `اسم مضيف غير صالح: «${raw}»`, { address: raw });
  }
  // عنوان رقمي منقّص (`192.168.1`) يمرّ كاسم مضيف، لكنه في الواقع عنوان
  // كتبه المستخدم ناقصًا. قبوله يعني فشل اتصال لاحقًا بلا سبب مفهوم —
  // والخطأ هنا أرخص من خطأ في الميدان.
  if (/^\d+(\.\d+)*$/.test(raw)) {
    throw new DeviceModeError(
      'INVALID_ADDRESS',
      `عنوان IPv4 ناقص: «${raw}» — الأربعة أجزاء مطلوبة`,
      { address: raw },
    );
  }
  return { address: raw, port: DEFAULT_PORT };
}

/**
 * @param {{dataDir: string, now?: () => number, maxHistory?: number}} deps
 */
function createDeviceMode({ dataDir, now, maxHistory = 20 } = {}) {
  if (!dataDir) throw new DeviceModeError('NO_DATA_DIR', 'مجلد البيانات مطلوب');
  const clock = typeof now === 'function' ? now : () => Date.now();
  const file = path.join(dataDir, STATE_FILE);

  const iso = () => new Date(clock()).toISOString();

  /**
   * القراءة. لا تُنشئ ملفًا: غياب الملف يعني «لم يُقرَّر بعد»، وهو غير
   * `standalone` — الفرق مهم، لأن `standalone` قرار اتُّخذ و`unconfigured`
   * قرار لم يُتخذ. الخلط بينهما يجعل «لم يبدأ بعد» يبدو «مضبوطًا».
   */
  function read() {
    let text;
    try {
      text = fs.readFileSync(file, 'utf8');
    } catch (err) {
      if (err.code === 'ENOENT') {
        return { mode: UNCONFIGURED, host: null, updatedAt: null, history: [], corrupt: false };
      }
      throw err;
    }

    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch (_err) {
      // ملف تالف لا يصير «مستقلًا» صامتًا: نعلن التلف، ونمنع الترقية إلى
      // وضع يفتح قاعدة، ونبقي الترخيص مطلوبًا (فشل مغلق).
      return { mode: UNCONFIGURED, host: null, updatedAt: null, history: [], corrupt: true };
    }

    const mode = MODES.includes(parsed.mode) ? parsed.mode : UNCONFIGURED;
    return {
      mode,
      host: mode === 'client' && parsed.host ? parsed.host : null,
      updatedAt: parsed.updatedAt || null,
      history: Array.isArray(parsed.history) ? parsed.history : [],
      corrupt: !MODES.includes(parsed.mode),
    };
  }

  /** كتابة ذرّية: ملف مؤقت ثم `rename`. القارئ يرى قديمًا أو جديدًا، لا نصفًا. */
  function write(state) {
    fs.mkdirSync(dataDir, { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    const body = JSON.stringify(state, null, 2);
    fs.writeFileSync(tmp, body, { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(tmp, file);
    // `mode` في `writeFileSync` لا يُطبَّق على ملف موجود — نُثبّته بعد الكتابة.
    try { fs.chmodSync(file, 0o600); } catch (_err) { /* ويندوز لا يعنيه */ }
    return state;
  }

  /** هل الانتقال مسموح؟ جواب بلا أثر جانبي — تسأله الواجهة قبل أن تعرض زرًّا. */
  function canTransition(to) {
    if (!MODES.includes(to)) {
      return { ok: false, code: 'INVALID_MODE', reason: `وضع غير معروف: «${to}»` };
    }
    const from = read().mode;
    if (from === to) return { ok: true, code: 'NOOP', from, to };

    const allowed = ALLOWED[from] || [];
    if (allowed.includes(to)) return { ok: true, code: 'ALLOWED', from, to };

    const needs = (NEEDS_FORCE[from] || []).includes(to);
    return {
      ok: false,
      code: needs ? 'NEEDS_FORCE' : 'UNSAFE_TRANSITION',
      from,
      to,
      reason: REFUSAL[`${from}>${to}`] || `لا انتقال من «${from}» إلى «${to}»`,
      needsForce: needs,
    };
  }

  /**
   * الانتقال. يرمي `DeviceModeError` عند الرفض — الرفض ليس حالة تُهمَل.
   *
   * @param {'standalone'|'host'|'client'} to
   * @param {{host?: string|object, force?: boolean, reason?: string}} [opts]
   */
  function set(to, opts = {}) {
    const verdict = canTransition(to);
    if (!verdict.ok) {
      if (verdict.needsForce && opts.force === true) {
        // `force` بلا سبب مكتوب ليس قرارًا، بل ضغطة زر. نطلب السبب.
        if (!opts.reason || !String(opts.reason).trim()) {
          throw new DeviceModeError(
            'FORCE_WITHOUT_REASON',
            `الانتقال من «${verdict.from}» إلى «${verdict.to}» يفقد وصولًا إلى بيانات — يحتاج سببًا مكتوبًا`,
            verdict,
          );
        }
      } else {
        throw new DeviceModeError(
          verdict.code,
          verdict.reason || 'انتقال غير مسموح',
          verdict,
        );
      }
    }

    const previous = read();

    let host = null;
    if (to === 'client') {
      host = normaliseHost(opts.host !== undefined ? opts.host : previous.host);
      if (!host) {
        throw new DeviceModeError('MISSING_HOST', 'وضع العميل يحتاج عنوان المضيف', { to });
      }
    } else if (to === 'host') {
      // المضيف قد يحمل عنوانه للعرض فقط؛ لا يُشترط.
      host = opts.host ? normaliseHost(opts.host) : previous.host;
    }

    if (verdict.code === 'NOOP') {
      // لا نكتب ملفًا لانتقال لا غيّر شيئًا، لكن عنوان المضيف الجديد يُحفظ:
      // إعادة التوجيه إلى مضيف آخر قرار حقيقي ولو بقي الوضع `client`.
      const sameHost = JSON.stringify(host) === JSON.stringify(previous.host);
      if (sameHost) return { ok: true, mode: previous.mode, host: previous.host, changed: false };
    }

    const at = iso();
    const entry = { at, from: previous.mode, to, forced: opts.force === true && !verdict.ok };
    if (entry.forced) entry.reason = String(opts.reason).trim();

    const state = {
      version: 1,
      mode: to,
      host,
      updatedAt: at,
      history: [...previous.history, entry].slice(-maxHistory),
    };
    write(state);
    return { ok: true, mode: to, host, changed: true };
  }

  /** الحالة كما تُعرض: بلا تاريخ. */
  function current() {
    const s = read();
    return { mode: s.mode, host: s.host, updatedAt: s.updatedAt, corrupt: s.corrupt };
  }

  /**
   * هل يحتاج هذا الجهاز ترخيصًا خاصًا به؟ (N-1)
   * العميل لا: ترخيصه هو ترخيص المضيف. وملف تالف يُبقي الترخيص مطلوبًا.
   */
  function needsOwnLicence() {
    const s = read();
    if (s.corrupt) return true;
    return s.mode !== 'client';
  }

  function is(mode) {
    return read().mode === mode;
  }

  /** مسح القرار — للاختبارات ولإعادة الضبط الصريحة، لا لمسار عادي. */
  function reset() {
    try { fs.unlinkSync(file); } catch (err) { if (err.code !== 'ENOENT') throw err; }
    return current();
  }

  return {
    path: file,
    current,
    read,
    set,
    canTransition,
    needsOwnLicence,
    is,
    reset,
  };
}

module.exports = {
  createDeviceMode,
  DeviceModeError,
  MODES,
  UNCONFIGURED,
  STATE_FILE,
  DEFAULT_PORT,
  ALLOWED,
  NEEDS_FORCE,
  normaliseHost,
};
