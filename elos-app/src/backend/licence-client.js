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
const STOP_STATUSES = new Set(['suspended', 'revoked']);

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
  if (payload.trial_ends_at) return { at: payload.trial_ends_at, reason: 'trial_expired' };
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
function decide({ envelope, trust, lastGood, effectiveNow }) {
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

  // نهاية واحدة، ومسار واحد.
  //
  // التجربة والترخيص ينتهيان بالطريقة نفسها: تاريخ يُقارن بالوقت الفعّال.
  // الاختلاف الوحيد هو الاسم الذي يُقال للشاشة — `trial_expired` أم `expired`.
  // ولو كُتب للتجربة فحص ثانٍ بجانب هذا، لكان أول ما يتباعد بينهما هو الحالة
  // التي ينتهي فيها الاثنان معًا، وهي بالضبط الحالة التي لا يجرّبها أحد.
  const end = endOf(payload);
  if (end) {
    const at = Date.parse(end.at);
    if (Number.isFinite(at) && at <= effectiveNow) {
      return { sell: false, reason: end.reason, payload };
    }
  }

  // البيع مسموح. `source` يقول هل جاء الحكم من جواب الآن أم من آخر ما
  // تحقّق — وهو الفرق الذي يُطبع في اختبار السمفونية بين «جواب الخادم»
  // و«غياب الجواب».
  return { sell: true, reason: source === 'answer' ? 'active' : source, payload };
}

function createLicenceClient({ app, baseUrl, trust, transport, clock, timeoutMs = 8000 }) {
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
    return {
      envelope: row.envelope ? JSON.parse(row.envelope) : null,
      payload: row.payload ? JSON.parse(row.payload) : null,
      licenceKey: row.licence_key,
      fingerprint: row.fingerprint,
      issuedAt: row.issued_at === null ? null : Number(row.issued_at),
      updatedAt: Number(row.updated_at),
    };
  }

  function saveVerified(envelope, payload, key, fingerprint) {
    provision();
    const at = Date.now();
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
      .run(JSON.stringify(envelope), JSON.stringify(payload), key || null, fingerprint || null, at, at);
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
        signal: controller.signal,
      };
      if (method !== 'GET') {
        init.headers['content-type'] = 'application/json';
        init.body = JSON.stringify(body || {});
      }
      const res = await fetchImpl(url, init);
      const text = await res.text();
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
   * يفعّل مفتاحًا، ويحفظ الحمولة إن تحقّقت، ويعيد القرار.
   * `sells` هنا يعني: هل يجوز البيع بعد هذه المحاولة.
   */
  async function activate({ key, fingerprint, installId, hardware: hardwareParts }) {
    const state = readState();
    const effectiveNow = clock ? clock.observe().effectiveNow : Date.now();
    const out = await post('/api/licence/activate', {
      key,
      ...deviceFields({ fingerprint, installId, hardware: hardwareParts }),
    });

    if (out.ok) {
      const verified = verifyEnvelope(out.envelope, trust);
      if (verified) saveVerified(out.envelope, verified, key, fingerprint);
    }

    const decision = decide({
      envelope: out.ok ? out.envelope : null,
      trust,
      lastGood: verifiedOr(state),
      effectiveNow,
    });

    return {
      ...decision,
      transport: out.ok ? 'answer' : out.kind,
      // 409 ليس منعًا: الجهاز القديم يظل يبيع حتى يقرّر إنسان.
      conflict: out.kind === 'device-conflict' ? out.body : null,
    };
  }

  /** نبضة. نفس القاعدة: لا جواب ⇒ بِع. */
  async function heartbeat({ key, fingerprint, installId, hardware: hardwareParts }) {
    const state = readState();
    const effectiveNow = clock ? clock.observe().effectiveNow : Date.now();
    const out = await post('/api/licence/heartbeat', {
      key: key || (state && state.licenceKey),
      ...deviceFields({
        fingerprint: fingerprint || (state && state.fingerprint),
        installId,
        hardware: hardwareParts,
      }),
    });

    if (out.ok) {
      const verified = verifyEnvelope(out.envelope, trust);
      if (verified) saveVerified(out.envelope, verified, key, fingerprint);
    }

    const decision = decide({
      envelope: out.ok ? out.envelope : null,
      trust,
      lastGood: verifiedOr(readState()),
      effectiveNow,
    });

    return { ...decision, transport: out.ok ? 'answer' : out.kind, conflict: out.kind === 'device-conflict' ? out.body : null };
  }

  /**
   * بدء التجربة. نفس مسار التفعيل تمامًا بعد الردّ: تحقّق، احفظ، قرّر.
   *
   * لا يوجد «مسار تجربة» منفصل في هذا الملف، ولا في القرار. الخادم يردّ
   * بظرف موقّع كأي ظرف، ونحن نتحقق منه ونحفظه ونقارن تاريخه بالوقت الفعّال.
   * لو كان للتجربة مسار ثانٍ لكان أول ما يتباعد عنه.
   */
  async function startTrial({ fingerprint, installId, hardware: hardwareParts, appVersion }) {
    const effectiveNow = clock ? clock.observe().effectiveNow : Date.now();
    const out = await post('/api/licence/start-trial', {
      ...deviceFields({ fingerprint, installId, hardware: hardwareParts }),
      app_version: appVersion || null,
    });

    let verified = null;
    if (out.ok) {
      verified = verifyEnvelope(out.envelope, trust);
      if (verified) saveVerified(out.envelope, verified, null, fingerprint);
    }

    const decision = decide({
      envelope: out.ok ? out.envelope : null,
      trust,
      lastGood: verifiedOr(readState()),
      effectiveNow,
    });

    return {
      ...decision,
      transport: out.ok ? 'answer' : out.kind,
      // الخادم يقول هل هذه تجربة جديدة أم التجربة القائمة. الشاشة تحتاج
      // تعرف، والقرار لا يتغيّر بها.
      reused: out.headers ? out.headers.get('x-temo-trial-reused') === '1' : null,
      trialEndsAt: verified ? verified.trial_ends_at || null : null,
    };
  }

  /**
   * حالة التجربة من الخادم — سياق لشاشة، لا حكم.
   *
   * لا توقيع هنا، ولا يُبنى عليها قرار بيع: من يوقف البيع هو الحمولة الموقّعة
   * وتاريخها على الوقت الفعّال. ولهذا لا تُحفظ ولا تُستبدل بالحالة المحلية.
   */
  async function trialStatus({ fingerprint, key }) {
    const params = new URLSearchParams();
    if (fingerprint) params.set('fingerprint', fingerprint);
    if (key) params.set('key', key);
    const out = await get('/api/licence/trial-status?' + params.toString());
    if (!out.ok) return { ok: false, transport: out.kind, used: null };
    return { ok: true, transport: 'answer', ...(out.envelope || {}) };
  }

  /** الحالة بلا شبكة: ما نعرفه محليًا، على الوقت الفعّال. */
  function status() {
    const state = readState();
    const effectiveNow = clock ? clock.observe().effectiveNow : Date.now();
    const decision = decide({ envelope: null, trust, lastGood: verifiedOr(state), effectiveNow });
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
  function gate() {
    const state = status();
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

module.exports = { createLicenceClient, decide, verifyEnvelope, endOf, STOP_STATUSES };
