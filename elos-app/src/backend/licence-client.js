'use strict';

/**
 * عميل الترخيص — الجسر الوحيد بين الدرج والخادم.
 *
 * القاعدة التي يفرضها هذا الملف، وهي حرفية من `API.md`:
 *
 *   قفلٌ لا يتبع إلا **جوابًا من الخادم**، ولا يتبع غياب جواب أبدًا.
 *
 * فحالات «الخادم غير موجود، انتهت المهلة، ٥٠٠، ٤٢٩، توقيع لا يتحقق» كلها
 * تعني: بِع، وأعِد المحاولة لاحقًا. والشيء الوحيد الذي يوقف بيعة هو حمولة
 * **تحقّقت** بمفتاح Ed25519 المنشور، وكانت حالتها `suspended` أو `revoked`،
 * أو كان `expires_at` فيها قد مضى.
 *
 * ولا يقرأ هذا الملف الساعة مباشرة: يأخذ `effectiveNow` من بصمة الساعة
 * (`clock.js`)، لأن التراجع الزمني لا يجوز أن يمدّ ترخيصًا.
 *
 * ولا يأخذ المفتاح من الجواب: يأخذه من مجموعة محمولة (`trust.js`)، ويختار
 * منها بـ `kid`. مفتاحٌ يورده الخادم لا يُقرأ ولا يُنظر إليه.
 */

const crypto = require('node:crypto');

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS licence_state (
     id          INTEGER PRIMARY KEY CHECK (id = 1),
     envelope    TEXT,
     payload     TEXT,
     licence_key TEXT,
     fingerprint TEXT,
     issued_at   INTEGER,
     updated_at  INTEGER NOT NULL
   )`,
];

// لماذا هذان الاثنان فقط: هما الحالتان اللتان تعنيان «الشركة أوقفتك».
// `expired` ليست هنا لأنها تُحسم من `expires_at` على الوقت الفعّال، لا من
// نصّ الحالة — خادمٌ لم يعمل الكرون عنده قد يترك `active` على ترخيص ميت.
const STOP_STATUSES = new Set(['suspended', 'revoked', 'expired']);
const KNOWN_STATUSES = new Set(['active', 'trial', 'suspended', 'revoked', 'expired']);

/** `issued_at` كما يرسله الخادم (ISO) أو رقمًا: ميلي ثانية، وإلا null. */
function parseIssuedAt(payload) {
  const v = payload && payload.issued_at;
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string' && v) {
    const t = Date.parse(v);
    return Number.isFinite(t) ? t : null;
  }
  return null;
}

/**
 * ربط المغلّف بهذا النداء — قبل الحفظ، لا بعده (Audit F3).
 *
 * التوقيع وحده لا يكفي: مغلّف صحيح التوقيع لجهاز آخر أو لمفتاح آخر، أو
 * مغلّف قديم أُعيد تشغيله، كان يُحفظ فوق آخر حالة صالحة فيسمّمها — إيقاف
 * جهاز غيرنا يقفل درجنا، أو جواب «active» قديم يمحو إيقافًا أحدث. فلا يُحفظ
 * إلا مغلّف يثبت أنه جواب عن **هذا** النداء:
 *
 *   · `device_fingerprint` في الحمولة = بصمة هذا الجهاز المرسلة؛
 *   · `licence_key` في الحمولة = المفتاح المرسل (وفي التجربة، حيث لا مفتاح
 *     مرسلًا، يجب أن تحمل الحمولة مفتاحًا — به تنبض لاحقًا)؛
 *   · `status` حالة معروفة، ونهاية صالحة التاريخ حيث تلزم نهاية؛
 *   · `issued_at` صالح ولا يسبق آخر مغلّف محفوظ لنفس المفتاح (monotonic:
 *     إعادة تشغيل جواب أقدم لا تمحو جوابًا أحدث؛ مفتاح مختلف صراحةً من
 *     المستخدم يبدأ خطًّا جديدًا، فلا يُحبس بزمن مفتاح غيره).
 *
 * وحالات الإيقاف (suspended/revoked/expired) لا تُرفض لفساد تاريخ نهاية:
 * جواب الإيقاف الموقّع المربوط يجب أن يصل ويُحفظ، لا أن يُردّ فيبقى البيع.
 *
 * @returns {{ok:true, issuedAt:number}|{ok:false, reason:string}}
 */
function verifyBinding(payload, { fingerprint = null, licenceKey = null, lastGood = null, storedKey = null } = {}) {
  if (!payload || typeof payload !== 'object') return { ok: false, reason: 'unverifiable' };
  if (payload.kind !== 'licence.answer') return { ok: false, reason: 'kind-mismatch' };
  if (!KNOWN_STATUSES.has(String(payload.status))) return { ok: false, reason: 'status:unknown' };
  if (!fingerprint || !payload.device_fingerprint
    || String(payload.device_fingerprint) !== String(fingerprint)) {
    return { ok: false, reason: 'device-mismatch' };
  }
  if (!payload.licence_key || typeof payload.licence_key !== 'string') {
    return { ok: false, reason: 'key-mismatch' };
  }
  if (licenceKey && String(payload.licence_key) !== String(licenceKey)) {
    return { ok: false, reason: 'key-mismatch' };
  }

  if (!STOP_STATUSES.has(String(payload.status))) {
    for (const field of ['trial_ends_at', 'expires_at']) {
      const v = payload[field];
      if (v !== null && v !== undefined && v !== '' && !Number.isFinite(Date.parse(v))) {
        return { ok: false, reason: 'invalid-expiry' };
      }
    }
    const end = endOf(payload);
    if (!end && !(payload.status === 'active' && payload.plan === 'lifetime')) {
      // «active» بلا نهاية وليس مدى الحياة، أو تجربة بلا نهاية: حمولة لا
      // يصدرها الخادم (هو يسمّيها expired)، فلا تُحفظ بيعًا أبديًا.
      return { ok: false, reason: 'invalid-expiry' };
    }
  }

  const issuedAt = parseIssuedAt(payload);
  if (issuedAt === null) return { ok: false, reason: 'invalid-issued-at' };
  const prevKey = (lastGood && lastGood.licence_key) || storedKey || null;
  const prevIssuedAt = parseIssuedAt(lastGood);
  if (prevIssuedAt !== null && prevKey
    && String(prevKey) === String(payload.licence_key) && issuedAt < prevIssuedAt) {
    return { ok: false, reason: 'stale-envelope' };
  }
  return { ok: true, issuedAt };
}

/**
 * متى ينتهي هذا الترخيص، وبأي اسم يُقال ذلك.
 *
 * `trial_ends_at` يسبق `expires_at` في الفحص: ترخيص التجربة يحمل الاثنين،
 * ونريد للتجربة أن تُسمّى تجربةً. وترخيص مدى الحياة لا يحمل أيًّا منهما،
 * فلا ينتهي.
 *
 * @returns {{at:string, reason:string}|null}
 */
function endOf(payload) {
  if (!payload || typeof payload !== 'object') return null;
  // Perpetual means perpetual: a lifetime payload never ends, even if a
  // stale expires_at/trial_ends_at rides along (trial conversion keeps the
  // trial_claims row, and older servers echoed its end date forever —
  // a converted lifetime licence then read trial_expired and stopped).
  if (payload.plan === 'lifetime') return null;
  // trial_ends_at governs only an actual trial. A converted annual licence
  // ends at expires_at, not at the trial it already outgrew.
  const isTrial = payload.status === 'trial' || payload.plan === 'trial';
  if (isTrial && payload.trial_ends_at) return { at: payload.trial_ends_at, reason: 'trial_expired' };
  if (payload.expires_at) return { at: payload.expires_at, reason: 'expired' };
  return null;
}

/**
 * يفكّ المغلّف ويتحقق من التوقيع على **البايتات المنقولة**، لا على إعادة
 * تسلسل. هذا ما يمنع هجومًا يعيد ترتيب الحقول ثم يوقّع من جديد.
 *
 * والمفتاح يُختار بـ `kid` من المجموعة المحمولة. مغلّف بلا `kid`، أو بـ `kid`
 * ليس في المجموعة، يُرفض قبل أن يُلمس التوقيع — حتى لو كان التوقيع سليمًا
 * بمفتاح آخر، لأن ذاك المفتاح ليس مفتاحنا.
 *
 * @param {object} envelope
 * @param {{get:(kid:string)=>object|null}} trust مجموعة الثقة المحمولة
 * @returns {object|null} الحمولة إن صحّ التوقيع، وإلا null
 */
function verifyEnvelope(envelope, trust) {
  if (!envelope || typeof envelope !== 'object') return null;
  const { payload, sig, alg, kid } = envelope;
  if (typeof payload !== 'string' || typeof sig !== 'string') return null;
  if (alg && alg !== 'Ed25519') return null;
  if (!trust || typeof trust.get !== 'function') return null;
  if (typeof kid !== 'string' || !kid) return null;

  const publicKey = trust.get(kid);
  if (!publicKey) return null;

  let ok = false;
  try {
    ok = crypto.verify(
      null,
      Buffer.from(payload, 'utf8'),
      publicKey,
      Buffer.from(sig, 'base64url')
    );
  } catch (_err) {
    return null;
  }
  if (!ok) return null;

  try {
    return JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
  } catch (_err) {
    return null;
  }
}

/**
 * القرار — دالة واحدة، بلا شبكة وبلا قاعدة، حتى تُختبر وحدها.
 *
 * @param {object}  o
 * @param {object} [o.envelope]    ما وصل من الشبكة، إن وصل شيء
 * @param {object}  o.trust        مجموعة المفاتيح المحمولة
 * @param {object} [o.lastGood]    آخر حمولة تحقّقت، محفوظة محليًا
 * @param {number}  o.effectiveNow الوقت الفعّال من بصمة الساعة
 * @returns {{sell:boolean, reason:string, payload:object|null}}
 */
function decide({ envelope, trust, lastGood, effectiveNow, fingerprint = null, licenceKey = null }) {
  let payload = null;
  let source = 'none';

  if (envelope) {
    const verified = verifyEnvelope(envelope, trust);
    if (verified) {
      payload = verified;
      source = 'answer';
    } else {
      // توقيع لا يتحقق: لا يُصدَّق ولا يُبنى عليه شيء. نرجع إلى ما تحقّق
      // سابقًا، وهو الحقيقة الوحيدة التي نملكها.
      payload = lastGood || null;
      source = 'unverifiable';
    }
  } else {
    // لا جواب أصلًا: انقطاع، مهلة، ٥٠٠، ٤٢٩ — كلها سواء.
    payload = lastGood || null;
    source = 'no-answer';
  }

  if (!payload) {
    // لم يُفعَّل بعد: التجربة تحكم، لا الترخيص. والدرج يبيع.
    //
    // لكن السبب لا يُطمس: «وصل ردّ لم نتحقق منه» ليس «لم يصل ردّ». الأول
    // قد يكون عبثًا، والثاني انقطاع شبكة، وهما لا يُشتبه بهما سواء عند
    // قراءة سجلّ جهاز تاجر. البيع في الحالتين، والتمييز للعين لا للقرار.
    return {
      sell: true,
      reason: source === 'unverifiable' ? 'unverifiable' : 'no-payload',
      payload: null,
    };
  }

  if (STOP_STATUSES.has(String(payload.status))) {
    return { sell: false, reason: 'status:' + payload.status, payload };
  }
  // Audit-D78: حمولة موقعة/محفوظة بحالة مجهولة أو تاريخ نهاية فاسد أو
  // مربوطة بجهاز/مفتاح آخر لا تبيع للأبد (هذا جواب، لا غياب جواب).
  if (!KNOWN_STATUSES.has(String(payload.status))) {
    return { sell: false, reason: 'status:unknown', payload };
  }
  if (fingerprint && payload.device_fingerprint && String(payload.device_fingerprint) !== String(fingerprint)) {
    return { sell: false, reason: 'device-mismatch', payload };
  }
  if (licenceKey && payload.licence_key && String(payload.licence_key) !== String(licenceKey)) {
    return { sell: false, reason: 'key-mismatch', payload };
  }

  // نهاية واحدة، ومسار واحد.
  //
  // التجربة والترخيص ينتهيان بالطريقة نفسها: تاريخ يُقارن بالوقت الفعّال.
  // الاختلاف الوحيد هو الاسم الذي يُقال للشاشة — `trial_expired` أم `expired`.
  // ولو كُتب للتجربة فحص ثانٍ بجانب هذا، لكان أول ما يتباعد بينهما هو الحالة
  // التي ينتهي فيها الاثنان معًا، وهي بالضبط الحالة التي لا يجرّبها أحد.
  const end = endOf(payload);
  if (end) {
    const at = Date.parse(end.at);
    if (!Number.isFinite(at)) return { sell: false, reason: 'invalid-expiry', payload };
    if (at <= effectiveNow) return { sell: false, reason: end.reason, payload };
  } else if (payload.plan === 'annual' || payload.plan === 'trial'
    || String(payload.status) === 'trial') {
    // Fail closed for explicitly dated plans with no end (verifyBinding
    // already refuses to save these). Plan-less no-date payloads are the
    // legacy lifetime shape and keep selling.
    return { sell: false, reason: 'invalid-expiry', payload };
  }

  // البيع مسموح. `source` يقول هل جاء الحكم من جواب الآن أم من آخر ما
  // تحقّق — وهو الفرق الذي يُطبع في اختبار السمفونية بين «جواب الخادم»
  // و«غياب الجواب».
  return { sell: true, reason: source === 'answer' ? 'active' : source, payload };
}

function createLicenceClient({ app, baseUrl, trust, transport, clock, timeoutMs = 8000 }) {
  try {
    const u = new URL(String(baseUrl || ''));
    const local = ['localhost', '127.0.0.1', '::1'].includes(u.hostname);
    if (u.protocol !== 'https:' && !local) throw new Error('refusing licence key over plain HTTP');
  } catch (e) {
    if (/plain HTTP/.test(e.message)) throw e;
    throw new Error('licence baseUrl غير صالح');
  }
  const conn = app.db.conn || app.db;
  const fetchImpl = transport || globalThis.fetch;
  let provisioned = false;

  if (!trust || typeof trust.get !== 'function') {
    throw new Error('عميل الترخيص يحتاج مجموعة ثقة محمولة (trust.js)');
  }

  function provision() {
    if (provisioned) return;
    for (const sql of SCHEMA) conn.prepare(sql).run();
    provisioned = true;
  }

  function readState() {
    provision();
    const row = conn
      .prepare('SELECT envelope, payload, licence_key, fingerprint, issued_at, updated_at FROM licence_state WHERE id = 1')
      .get();
    if (!row) return null;
    const parse = (v) => { try { return v ? JSON.parse(v) : null; } catch (_e) { return null; } };
    return {
      envelope: parse(row.envelope),
      payload: parse(row.payload),
      licenceKey: row.licence_key,
      fingerprint: row.fingerprint,
      issuedAt: row.issued_at === null ? null : Number(row.issued_at),
      updatedAt: Number(row.updated_at),
    };
  }

  function saveVerified(envelope, payload, key, fingerprint, issuedAt) {
    provision();
    const at = Date.now();
    // عمود issued_at هو زمن إصدار الخادم من الحمولة المربوطة، لا زمن الحفظ
    // المحلي: عليه يقوم فحص الرتابة، وزمن الحفظ يكذب عند إعادة التشغيل.
    const issued = Number.isFinite(issuedAt) ? issuedAt : (parseIssuedAt(payload) ?? at);
    conn
      .prepare(
        `INSERT INTO licence_state (id, envelope, payload, licence_key, fingerprint, issued_at, updated_at)
         VALUES (1,?,?,?,?,?,?)
         ON CONFLICT(id) DO UPDATE SET
           envelope    = excluded.envelope,
           payload     = excluded.payload,
           licence_key = COALESCE(excluded.licence_key, licence_state.licence_key),
           fingerprint = COALESCE(excluded.fingerprint, licence_state.fingerprint),
           issued_at   = excluded.issued_at,
           updated_at  = excluded.updated_at`
      )
      .run(
        JSON.stringify(envelope), JSON.stringify(payload),
        (payload && payload.licence_key) || key || null,
        (payload && payload.device_fingerprint) || fingerprint || null,
        issued, at
      );
  }

  /**
   * نداء واحد. لا يرمي أبدًا: كل فشل يتحوّل إلى `{ok:false, kind}`، لأن
   * مستدعيَه يجب أن يبيع في كل الحالات.
   */
  async function request(method, path, body) {
    const url = String(baseUrl || '').replace(/\/+$/, '') + path;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const init = {
        method,
        headers: { accept: 'application/json' },
        redirect: 'error',
        signal: controller.signal,
      };
      if (method !== 'GET') {
        init.headers['content-type'] = 'application/json';
        init.body = JSON.stringify(body || {});
      }
      const res = await fetchImpl(url, init);
      const text = await res.text();
      if (text && text.length > 1024 * 1024) return { ok: false, kind: 'server-error', status: res.status };
      let json = null;
      try { json = text ? JSON.parse(text) : null; } catch (_err) { json = null; }

      if (res.status === 429) return { ok: false, kind: 'rate-limited', retryAfter: res.headers.get('retry-after') };
      if (res.status === 409) return { ok: false, kind: 'device-conflict', body: json };
      if (res.status === 404) return { ok: false, kind: 'not-found', body: json };
      if (!res.ok) return { ok: false, kind: 'server-error', status: res.status };
      return { ok: true, envelope: json, headers: res.headers };
    } catch (err) {
      const aborted = err && (err.name === 'AbortError' || err.code === 'ABORT_ERR');
      return { ok: false, kind: aborted ? 'timeout' : 'unreachable' };
    } finally {
      clearTimeout(timer);
    }
  }

  const post = (path, body) => request('POST', path, body);
  const get = (path) => request('GET', path);

  /**
   * ما يُرسَل مع كل نداء: البصمة، ورقم التنصيب، ودليل العتاد.
   *
   * `device` يأتي من `deviceIdentity()` في `device-id.js`. ولو غاب، يبقى
   * الحقل القديم وحده — وهذا كل ما تستطيعه نسخة لم تُحدَّث بعد.
   */
  function deviceFields({ fingerprint, installId, hardware: hardwareParts }) {
    const body = {};
    if (fingerprint) body.device_fingerprint = fingerprint;
    if (installId) body.install_id = installId;
    if (Array.isArray(hardwareParts) && hardwareParts.length) body.hardware = hardwareParts;
    return body;
  }

  /**
   * حسم جواب نداء واحد (تفعيل/نبضة/تجربة) — Audit F2/F3.
   *
   * لا يُحفظ إلا مغلّف تحقّق توقيعه **وربطه** بهذا النداء (`verifyBinding`):
   * بصمة هذا الجهاز، المفتاح المرسل، حالة معروفة، نهاية صالحة، و`issued_at`
   * لا يسبق المحفوظ لنفس المفتاح. مغلّف جهاز/مفتاح آخر أو أقدم يُرفض ولا
   * يسمّم الحالة، وجواب إيقاف موقّع مربوط (suspended/revoked) يحلّ محلّ
   * الحالة كما يجب.
   *
   * والنتيجة مميّزة دائمًا بـ `outcome`/`accepted` حتى لا يُقرأ الرجوع إلى
   * آخر حالة صالحة نجاحًا لهذا النداء: `sell`/`payload` يصفان حكم الدرج
   * (قد يبيع على آخر ما تحقّق)، و`accepted:true` وحدها تعني أن جواب هذا
   * النداء قُبل وحُفظ. Outcomes: accepted | fallback-last-good | no-answer
   * | rejected-binding | rejected-unverifiable | device-conflict.
   */
  function settle(out, { expectedKey = null, fingerprint = null, effectiveNow }) {
    const state = readState();
    const lastGood = verifiedOr(state);
    // حكم الرجوع يُقاس على المفتاح المحفوظ لا المرسل: تجربة مفتاح خاطئ
    // بلا شبكة لا توقف بيع ترخيص قائم صالح.
    const fallback = {
      trust,
      lastGood,
      effectiveNow,
      fingerprint: fingerprint || (state && state.fingerprint) || null,
      licenceKey: (state && state.licenceKey) || null,
    };

    if (!out.ok) {
      // غياب الجواب (انقطاع/مهلة/٥٠٠/٤٢٩/٤٠٩): الحالة المحفوظة كما هي.
      return {
        ...decide({ envelope: null, ...fallback }),
        transport: out.kind,
        accepted: false,
        outcome: out.kind === 'device-conflict'
          ? 'device-conflict'
          : (lastGood ? 'fallback-last-good' : 'no-answer'),
        rejected: null,
        // 409 ليس منعًا: الجهاز القديم يظل يبيع حتى يقرّر إنسان.
        conflict: out.kind === 'device-conflict' ? out.body : null,
      };
    }

    const verified = verifyEnvelope(out.envelope, trust);
    if (!verified) {
      return {
        ...decide({ envelope: out.envelope, ...fallback }),
        transport: 'answer',
        accepted: false,
        outcome: lastGood ? 'fallback-last-good' : 'rejected-unverifiable',
        rejected: 'unverifiable',
        conflict: null,
      };
    }

    const binding = verifyBinding(verified, {
      fingerprint,
      licenceKey: expectedKey,
      lastGood,
      storedKey: state && state.licenceKey,
    });
    if (!binding.ok) {
      // موقّع لكنه ليس جواب هذا النداء: لا يُحفظ، ولا يحكم — الحكم لآخر
      // ما تحقّق، والسبب المُعلن سبب الرفض حتى لا يبدو نجاحًا.
      return {
        ...decide({ envelope: null, ...fallback }),
        reason: binding.reason,
        transport: 'answer',
        accepted: false,
        outcome: 'rejected-binding',
        rejected: binding.reason,
        conflict: null,
      };
    }

    saveVerified(out.envelope, verified, verified.licence_key, fingerprint, binding.issuedAt);
    return {
      ...decide({
        envelope: out.envelope,
        trust,
        lastGood,
        effectiveNow,
        fingerprint,
        licenceKey: verified.licence_key,
      }),
      payload: verified,
      transport: 'answer',
      accepted: true,
      outcome: 'accepted',
      rejected: null,
      conflict: null,
    };
  }

  /**
   * يفعّل مفتاحًا، ويحفظ الحمولة إن تحقّقت وارتبطت بالمفتاح والجهاز.
   * `sell` يعني: هل يجوز البيع بعد هذه المحاولة؛ و`accepted` وحدها تعني
   * أن هذا المفتاح فُعّل فعلًا الآن.
   */
  async function activate({ key, fingerprint, installId, hardware: hardwareParts }) {
    const effectiveNow = clock ? clock.observe().effectiveNow : Date.now();
    const out = await post('/api/licence/activate', {
      key,
      ...deviceFields({ fingerprint, installId, hardware: hardwareParts }),
    });
    return settle(out, { expectedKey: key || null, fingerprint: fingerprint || null, effectiveNow });
  }

  /**
   * نبضة. نفس القاعدة: لا جواب ⇒ الحالة المحفوظة كما هي (بيعٌ إن كانت
   * تبيع، وإيقافٌ إن كانت موقوفة)، وجواب إيقاف موقّع مربوط يحلّ محلّها.
   * بلا مفتاح محفوظ لا نداء أصلًا: النبضة لا تربط جهازًا ولا تُنشئ ترخيصًا.
   */
  async function heartbeat({ key, fingerprint, installId, hardware: hardwareParts } = {}) {
    const state = readState();
    const effectiveKey = key || (state && state.licenceKey) || null;
    const effectiveFingerprint = fingerprint || (state && state.fingerprint) || null;
    const effectiveNow = clock ? clock.observe().effectiveNow : Date.now();
    if (!effectiveKey) {
      return {
        ...decide({
          envelope: null, trust, lastGood: verifiedOr(state), effectiveNow,
          fingerprint: effectiveFingerprint,
        }),
        transport: 'skipped',
        accepted: false,
        outcome: 'skipped-no-key',
        rejected: null,
        conflict: null,
      };
    }
    const out = await post('/api/licence/heartbeat', {
      key: effectiveKey,
      ...deviceFields({ fingerprint: effectiveFingerprint, installId, hardware: hardwareParts }),
    });
    return settle(out, { expectedKey: effectiveKey, fingerprint: effectiveFingerprint, effectiveNow });
  }

  /**
   * بدء التجربة. نفس مسار التفعيل تمامًا بعد الردّ: تحقّق، اربط، احفظ، قرّر.
   *
   * لا يوجد «مسار تجربة» منفصل في هذا الملف، ولا في القرار. الخادم يردّ
   * بظرف موقّع كأي ظرف، ونحن نتحقق منه ونحفظه ونقارن تاريخه بالوقت الفعّال.
   * لو كان للتجربة مسار ثانٍ لكان أول ما يتباعد عنه. ولا مفتاح مرسلًا هنا،
   * فالربط يطلب مفتاحًا داخل الحمولة وبصمة هذا الجهاز.
   */
  async function startTrial({ fingerprint, installId, hardware: hardwareParts, appVersion }) {
    const effectiveNow = clock ? clock.observe().effectiveNow : Date.now();
    const out = await post('/api/licence/start-trial', {
      ...deviceFields({ fingerprint, installId, hardware: hardwareParts }),
      app_version: appVersion || null,
    });
    const result = settle(out, { expectedKey: null, fingerprint: fingerprint || null, effectiveNow });
    return {
      ...result,
      // الخادم يقول هل هذه تجربة جديدة أم التجربة القائمة. الشاشة تحتاج
      // تعرف، والقرار لا يتغيّر بها — ولا تُقال إلا عن جواب قُبل فعلًا.
      reused: result.accepted && out.headers
        ? out.headers.get('x-temo-trial-reused') === '1'
        : null,
      trialEndsAt: result.accepted && result.payload
        ? result.payload.trial_ends_at || null
        : null,
    };
  }

  /**
   * حالة التجربة من الخادم — سياق لشاشة، لا حكم.
   *
   * لا توقيع هنا، ولا يُبنى عليها قرار بيع: من يوقف البيع هو الحمولة الموقّعة
   * وتاريخها على الوقت الفعّال. ولهذا لا تُحفظ ولا تُستبدل بالحالة المحلية.
   */
  async function trialStatus({ fingerprint, key }) {
    const out = await post('/api/licence/trial-status', {
      fingerprint: fingerprint || null, key: key || null,
    });
    if (!out.ok) return { ok: false, transport: out.kind, used: null };
    return { ok: true, transport: 'answer', ...(out.envelope || {}) };
  }

  /** الحالة بلا شبكة: ما نعرفه محليًا، على الوقت الفعّال. */
  function status({ fingerprint = null } = {}) {
    const state = readState();
    const effectiveNow = clock ? clock.observe().effectiveNow : Date.now();
    const decision = decide({
      envelope: null, trust, lastGood: verifiedOr(state), effectiveNow,
      fingerprint: fingerprint || (state && state.fingerprint) || null,
      licenceKey: state && state.licenceKey,
    });
    return {
      ...decision,
      activated: Boolean(state && state.licenceKey),
      licenceKey: state ? state.licenceKey : null,
      fingerprint: state ? state.fingerprint : null,
      issuedAt: state ? state.issuedAt : null,
      offline: true,
    };
  }

  /**
   * البوابة: هل يُفتح الشِل؟
   *
   * سؤال واحد، وجواب واحد، من نفس `status()` — لا فحص ثانٍ ولا نسخة ثانية
   * من قاعدة الانتهاء.
   *
   * والفرق بينها وبين `sell` مقصود: `sell` يعني «لا تمنع بيعة جارية»، وهي
   * تُجيب بنعم حتى بلا جواب من الخادم. أما «هل يُفتح الشِل من أوله» فسؤال
   * آخر: لا يُفتح على لا شيء. فحمولة متحقَّقة محفوظة تفتحه ولو كانت الشبكة
   * مقطوعة، وما لا حمولة له يهبط على شاشة الترخيص.
   */
  function gate(opts = {}) {
    const state = status(opts);
    return {
      allow: state.sell === true && Boolean(state.payload),
      reason: state.reason,
      payload: state.payload,
    };
  }

  function verifiedOr(state) {
    if (!state || !state.envelope) return null;
    // نعيد التحقق عند القراءة: حمولة محفوظة لم تُوقَّع لا تُصدَّق لمجرد أنها
    // على القرص.
    return verifyEnvelope(state.envelope, trust);
  }

  return {
    provision,
    readState,
    activate,
    heartbeat,
    startTrial,
    trialStatus,
    status,
    gate,
    decide,
    verifyEnvelope,
  };
}

module.exports = { createLicenceClient, decide, verifyEnvelope, verifyBinding, endOf, STOP_STATUSES };
