'use strict';

/**
 * سجل الطلبات — منع تكرار البيع على شبكة متقطعة.
 *
 * ══════════════════════════════════════════════════════════════════
 * المشكلة
 * ══════════════════════════════════════════════════════════════════
 *
 * على شبكة محل، الردّ هو ما يُفقد لا الطلب. الكاشير يضغط «بيع»، يصل الطلب
 * إلى المضيف، تُكتب البيعة، ثم ينقطع الاتصال قبل أن يصل الردّ. الشاشة
 * تقول «فشل»، والكاشير يضغط مرة أخرى — فتُكتب بيعة ثانية. هذا خصم مخزون
 * مزدوج ومال مزدوج، ولا شيء في المسار يمنعه: رقم الفاتورة يُولَّد على
 * المضيف، فالمحاولة الثانية تحمل رقمًا جديدًا.
 *
 * ══════════════════════════════════════════════════════════════════
 * الحلّ: قصد قبل التنفيذ، لا سجل بعده
 * ══════════════════════════════════════════════════════════════════
 *
 * التسجيل **بعد** النجاح يترك فجوة: لو ماتت العملية بين تنفيذ البيعة وكتابة
 * السجل، ضاعت البيعة من السجل ولم تُلغَ من القاعدة — فالمحاولة التالية
 * تُنفّذها مرة أخرى. لذلك نكتب **قصدًا** قبل التنفيذ بحالة `0`، ثم نُكمله
 * بعد الردّ:
 *
 *   1. إدخال (مفتاح، مسار، بصمة الجسم، الحالة 0)
 *      · المفتاح موجود وحالته > 0 ⇒ إعادة: نُعيد الردّ المحفوظ كما هو.
 *      · المفتاح موجود وبصمة مختلفة ⇒ 409 تعارض: نفس المفتاح لجسم آخر.
 *      · المفتاح موجود وحالته 0 ⇒ 409 نتيجة غير معروفة: **لا نُنفّذ**.
 *   2. التنفيذ.
 *   3. تحديث الصف بالحالة والردّ.
 *
 * الحالة `0` العالقة تعني «حاولنا ولا نعرف النتيجة». والاختيار هنا مقصود:
 * التنفيذ مرة أخرى قد يبيع مرتين، والرفض يُكلّف الكاشير نظرة على الفاتورة.
 * في المال، الرفض أرخص من التكرار.
 *
 * ══════════════════════════════════════════════════════════════════
 * لماذا في قاعدة الميتا
 * ══════════════════════════════════════════════════════════════════
 *
 * `elos.db` محروسة بعقد: 112 جدولًا وبصمة مخطط. أي جدول نضيفه هناك يكسر
 * العقد (نفس السبب المكتوب في `db/meta.js`). والسجل هنا لا يحتاج معاملة
 * واحدة مع البيعة — التصميم أعلاه يجعله صحيحًا بلا ذلك.
 */

const crypto = require('node:crypto');

const DDL = `
CREATE TABLE IF NOT EXISTS request_log (
  idempotency_key TEXT PRIMARY KEY,
  route           TEXT NOT NULL,
  payload_hash    TEXT NOT NULL,
  status          INTEGER NOT NULL DEFAULT 0,
  response        TEXT,
  created_at      TEXT NOT NULL,
  completed_at    TEXT,
  device_id       TEXT,
  session_hash    TEXT,
  method          TEXT,
  client_key      TEXT
);
`;

/**
 * المفتاح المحفوظ مُنطَّق: جهاز ∩ جلسة ∩ فعل ∩ مسار ∩ مفتاح العميل.
 * بلا تنطيق كان جهازٌ ثانٍ (أو مستخدم ثانٍ، أو مسار آخر) بنفس المفتاح
 * يقرأ ردّ الأول أو يصطدم به — تسريب ردّ بيعة لجهاز آخر وحجب بيعة
 * شرعية. الجلسة بصمة لا نصّ: السجل لا يحمل سرًّا صالحًا.
 * بلا نطاق (نداءات قديمة/اختبار) يبقى المفتاح كما هو.
 */
function scopedKey({ key, route, deviceId, sessionId, method }) {
  if (!deviceId && !sessionId) return String(key);
  const sessionHash = sessionId
    ? crypto.createHash('sha256').update(String(sessionId), 'utf8').digest('hex')
    : '';
  return crypto.createHash('sha256')
    .update([deviceId || '', sessionHash, String(method || 'POST').toUpperCase(),
      String(route || ''), String(key)].join('\u0000'), 'utf8')
    .digest('hex');
}

/** بصمة الجسم: نفس المدخل ⇒ نفس المفتاح ⇒ إعادة، لا تنفيذ ثانٍ. */
function payloadHash(body) {
  return crypto.createHash('sha256').update(String(body === undefined || body === null ? '' : body), 'utf8').digest('hex');
}

/**
 * @param {object} deps
 * @param {object} deps.meta  قاعدة الميتا
 * @param {() => number} [deps.now]
 * @param {number} [deps.ttlDays]
 */
function createRequestLog({ meta, now, ttlDays = 30 } = {}) {
  if (!meta) throw new TypeError('createRequestLog يحتاج قاعدة الميتا');
  const clock = typeof now === 'function' ? now : () => Date.now();
  const iso = (t) => new Date(t === undefined ? clock() : t).toISOString();

  function provision() {
    meta.exec(DDL);
    // ترقية قواعد قائمة: أعمدة النطاق تُضاف إن غابت (لا إعادة بناء جدول).
    const cols = new Set(meta.prepare('PRAGMA table_info(request_log)').all().map((c) => c.name));
    for (const [name, type] of [['device_id', 'TEXT'], ['session_hash', 'TEXT'],
      ['method', 'TEXT'], ['client_key', 'TEXT']]) {
      if (!cols.has(name)) meta.exec(`ALTER TABLE request_log ADD COLUMN ${name} ${type}`);
    }
    // تنظيف الأقدم من TTL — السجل ينمو بلا سقف لولا هذا.
    const cutoff = iso(clock() - ttlDays * 86400000);
    meta.prepare('DELETE FROM request_log WHERE created_at < ? AND status > 0').run(cutoff);
    return { ok: true };
  }

  /**
   * يحجز المفتاح أو يخبرنا بما حدث سابقًا.
   * @returns {{state:'new'}|{state:'replay',status:number,response:string}
   *          |{state:'conflict'}|{state:'inflight'}}
   */
  function begin({ key, route, body, deviceId, sessionId, method }) {
    const hash = payloadHash(body);
    const at = iso();
    const scoped = scopedKey({ key, route, deviceId, sessionId, method });
    const sessionHash = sessionId
      ? crypto.createHash('sha256').update(String(sessionId), 'utf8').digest('hex')
      : null;

    const insert = meta.prepare(`
      INSERT INTO request_log (idempotency_key, route, payload_hash, status, response,
                               created_at, completed_at, device_id, session_hash, method, client_key)
      VALUES (?, ?, ?, 0, NULL, ?, NULL, ?, ?, ?, ?)
      ON CONFLICT(idempotency_key) DO NOTHING
    `).run(scoped, String(route), hash, at, deviceId || null, sessionHash,
      String(method || 'POST').toUpperCase(), String(key));

    if (Number(insert.changes) === 1) return { state: 'new', scopedKey: scoped };

    const row = meta.prepare('SELECT * FROM request_log WHERE idempotency_key = ?').get(scoped);
    if (!row) return { state: 'new', scopedKey: scoped }; // حُذف بين القراءتين

    if (row.payload_hash !== hash) return { state: 'conflict', scopedKey: scoped };
    if (Number(row.status) === 0) return { state: 'inflight', scopedKey: scoped };
    return { state: 'replay', status: Number(row.status), response: row.response || '', scopedKey: scoped };
  }

  /** يُكمل الصف بعد الردّ. */
  function complete({ key, status, response }) {
    meta.prepare(`
      UPDATE request_log SET status = ?, response = ?, completed_at = ?
      WHERE idempotency_key = ?
    `).run(Number(status), String(response === undefined || response === null ? '' : response), iso(), String(key));
    return { ok: true };
  }

  /** يُلغي الحجز حين يفشل التنفيذ فشلًا لا يُبقي أثرًا (خطأ قبل أي كتابة). */
  function abandon(key) {
    meta.prepare('DELETE FROM request_log WHERE idempotency_key = ? AND status = 0').run(String(key));
    return { ok: true };
  }

  function get(key) {
    const row = meta.prepare('SELECT * FROM request_log WHERE idempotency_key = ?').get(String(key));
    if (!row) return null;
    return {
      key: row.idempotency_key,
      route: row.route,
      payloadHash: row.payload_hash,
      status: Number(row.status),
      response: row.response,
      createdAt: row.created_at,
      completedAt: row.completed_at,
      deviceId: row.device_id || null,
      method: row.method || null,
      clientKey: row.client_key || null,
    };
  }

  return { provision, begin, complete, abandon, get, payloadHash, DDL };
}

module.exports = { createRequestLog, payloadHash, scopedKey, DDL };
