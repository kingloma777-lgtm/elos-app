'use strict';

/**
 * سجل أجهزة الشبكة المحلية — من يحقّ له أن يسأل، وبأي توكن.
 *
 * ══════════════════════════════════════════════════════════════════
 * لماذا في قاعدة الميتا لا في قاعدة المرجع
 * ══════════════════════════════════════════════════════════════════
 *
 * قاعدة المرجع مطابقة لـ`baseline.ref` بالضبط: 112 جدولًا، وبصمتها محروسة
 * ببوابة. أي جدول نضيفه هناك يرفع العدد ويُفشل البوابة — أي أننا نكسر عقدًا
 * وافقنا عليه. و`elos.meta.db` وُجدت لهذا بالضبط (انظر `db/meta.js`)، وهي
 * مشمولة في النسخ الاحتياطي (`backup-archive.js:95`). فالسجل هنا.
 *
 * ══════════════════════════════════════════════════════════════════
 * التوكنات
 * ══════════════════════════════════════════════════════════════════
 *
 * 32 بايت عشوائية تُعطى للعميل مرة واحدة، ويُحفظ **بصمتها** (sha256) لا هي.
 * من يقرأ قاعدة الميتا لا يستطيع انتحال جهاز: البصمة لا تُشتق منها القيمة.
 * والمقارنة بزمن ثابت، لأن مقارنة نصّية عادية تُسرّب البايتات المتطابقة.
 *
 * ══════════════════════════════════════════════════════════════════
 * استعادة ميتاداتا قديمة (الخطر الحقيقي)
 * ══════════════════════════════════════════════════════════════════
 *
 * لو استعاد المستخدم نسخة احتياطية قديمة من `elos.meta.db`، عاد جهاز
 * **مُلغى** إلى الحياة صالحًا — الإلغاء كان صفًّا في نفس الملف الذي رُدّ.
 * لذلك عدّاد جيل (epoch) في السجل، ونسخة منه في ملف **خارج** مجلد القواعد
 * (`<dataDir>/lan-epoch.json`). إن كان الملف أعلى من السجل فالميتاداتا رُدَّت
 * إلى الوراء: نُبطل كل الأجهزة ونطلب إعادة اقتران. الحدّ المعروف: من يردّ
 * الملفين معًا يردّ الحاجز أيضًا — وهذا مكتوب لا مسكوت عنه.
 */

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const EPOCH_FILE = 'lan-epoch.json';

const DDL = `
CREATE TABLE IF NOT EXISTS lan_devices (
  id             TEXT PRIMARY KEY,
  name           TEXT NOT NULL,
  token_hash     TEXT NOT NULL,
  scope          TEXT NOT NULL DEFAULT 'client',
  platform       TEXT,
  app_version    TEXT,
  generation     INTEGER NOT NULL DEFAULT 1,
  paired_at      TEXT NOT NULL,
  last_seen_at   TEXT,
  revoked_at     TEXT,
  revoked_reason TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS lan_devices_token ON lan_devices(token_hash);

CREATE TABLE IF NOT EXISTS lan_pair_requests (
  id         TEXT PRIMARY KEY,
  pin_hash   TEXT NOT NULL,
  ip         TEXT,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  used_at    TEXT,
  attempts   INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS lan_registry (
  id         INTEGER PRIMARY KEY CHECK (id = 1),
  epoch      INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT NOT NULL
);
`;

/** توكن 32 بايت → نصّ سادس عشري. */
function newToken() {
  return crypto.randomBytes(32).toString('hex');
}

function hashToken(token) {
  return crypto.createHash('sha256').update(String(token), 'utf8').digest('hex');
}

/** مقارنة بزمن ثابت بين نصّين سادس عشريين. */
function sameHash(a, b) {
  const x = Buffer.from(String(a), 'hex');
  const y = Buffer.from(String(b), 'hex');
  if (x.length !== y.length || x.length === 0) return false;
  return crypto.timingSafeEqual(x, y);
}

/**
 * @param {object} deps
 * @param {object} deps.meta      قاعدة الميتا (node:sqlite DatabaseSync)
 * @param {string} deps.dataDir   مجلد البيانات — لملف الجيل
 * @param {() => number} [deps.now]
 */
function createLanRegistry({ meta, dataDir, now } = {}) {
  if (!meta) throw new TypeError('createLanRegistry يحتاج قاعدة الميتا');
  if (!dataDir) throw new TypeError('createLanRegistry يحتاج مجلد البيانات');

  const clock = typeof now === 'function' ? now : () => Date.now();
  const iso = (t) => new Date(t === undefined ? clock() : t).toISOString();
  const epochPath = path.join(dataDir, EPOCH_FILE);

  function readEpochFile() {
    try {
      const parsed = JSON.parse(fs.readFileSync(epochPath, 'utf8'));
      return Number.isInteger(parsed.epoch) ? parsed.epoch : 0;
    } catch (_err) {
      return 0;
    }
  }

  function writeEpochFile(epoch) {
    fs.mkdirSync(dataDir, { recursive: true });
    const tmp = `${epochPath}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ epoch }), { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(tmp, epochPath);
    try { fs.chmodSync(epochPath, 0o600); } catch (_err) { /* ويندوز */ }
  }

  function metaEpoch() {
    const row = meta.prepare('SELECT epoch FROM lan_registry WHERE id = 1').get();
    return row ? Number(row.epoch) : 0;
  }

  /**
   * الإنشاء + فحص الاستعادة. يُنادى عند الإقلاع قبل أي مصادقة.
   * @returns {{epoch: number, restored: boolean, revoked: number}}
   */
  function provision() {
    meta.exec(DDL);
    const at = iso();
    meta.prepare(`
      INSERT INTO lan_registry (id, epoch, updated_at) VALUES (1, 1, ?)
      ON CONFLICT(id) DO NOTHING
    `).run(at);

    const inDb = metaEpoch();
    const onDisk = readEpochFile();

    // السجل أقدم من الملف ⇒ رُدَّت ميتاداتا قديمة. نُبطل كل ما فيها ونصعد.
    if (onDisk > inDb) {
      const revokedAt = iso();
      const res = meta.prepare(`
        UPDATE lan_devices SET revoked_at = ?, revoked_reason = 'restored-metadata'
        WHERE revoked_at IS NULL
      `).run(revokedAt);
      meta.prepare('UPDATE lan_registry SET epoch = ?, updated_at = ? WHERE id = 1').run(onDisk, revokedAt);
      return { epoch: onDisk, restored: true, revoked: Number(res.changes) || 0 };
    }

    // السجل أحدث (أو مساوٍ) ⇒ الملف يتبعه.
    if (onDisk !== inDb) writeEpochFile(inDb);
    return { epoch: inDb, restored: false, revoked: 0 };
  }

  /** يرفع الجيل — يُنادى عند إلغاء جهاز، فتصير أي نسخة قديمة من السجل قديمةً. */
  function bumpEpoch() {
    const next = metaEpoch() + 1;
    meta.prepare('UPDATE lan_registry SET epoch = ?, updated_at = ? WHERE id = 1').run(next, iso());
    writeEpochFile(next);
    return next;
  }

  /**
   * طلب اقتران جديد: رقم سري قصير العمر يعرضه المضيف على شاشته.
   * @param {{ip?: string, ttlMs?: number}} [opts]
   */
  function createPairRequest({ ip = null, ttlMs = 120000 } = {}) {
    const id = crypto.randomUUID();
    // 6 أرقام: يُقرأ بصوت عالٍ ويُكتب على شاشة. 900 ألف احتمال، وصلاحية
    // دقيقتين، وسقف محاولات — فالتخمين العملي غير مجدٍ على شبكة محل.
    const pin = String(crypto.randomInt(0, 1000000)).padStart(6, '0');
    const created = clock();
    meta.prepare(`
      INSERT INTO lan_pair_requests (id, pin_hash, ip, created_at, expires_at, used_at, attempts)
      VALUES (?, ?, ?, ?, ?, NULL, 0)
    `).run(id, hashToken(`${id}:${pin}`), ip, iso(created), iso(created + ttlMs));

    // تنظيف الطلبات المنتهية — لا تتراكم في الميتا.
    meta.prepare('DELETE FROM lan_pair_requests WHERE expires_at < ?').run(iso());
    return { requestId: id, pin, expiresAt: iso(created + ttlMs) };
  }

  /**
   * استبدال طلب الاقتران بجهاز. يفشل بسبب مكتوب، ولا يستهلك الطلب عند
   * الخطأ إلا بعد عدّ محاولة.
   *
   * @param {{requestId?: string, pin: string, name: string, platform?: string, appVersion?: string}} input
   * @returns {{ok: true, deviceId: string, token: string, generation: number}
   *          | {ok: false, code: string, message: string}}
   */
  function redeemPairRequest({ requestId, pin, name, platform, appVersion } = {}) {
    const cleanPin = String(pin === undefined || pin === null ? '' : pin).trim();
    if (!/^\d{6}$/.test(cleanPin)) {
      return { ok: false, code: 'BAD_PIN', message: 'الرقم السري ستة أرقام' };
    }
    if (!name || !String(name).trim()) {
      return { ok: false, code: 'BAD_NAME', message: 'اسم الجهاز مطلوب' };
    }

    const rows = requestId
      ? meta.prepare('SELECT * FROM lan_pair_requests WHERE id = ?').all(requestId)
      : meta.prepare('SELECT * FROM lan_pair_requests WHERE used_at IS NULL').all();

    const at = clock();
    for (const row of rows) {
      if (row.used_at) continue;
      if (Date.parse(row.expires_at) <= at) continue;
      if (Number(row.attempts) >= 5) continue;
      if (!sameHash(hashToken(`${row.id}:${cleanPin}`), row.pin_hash)) {
        meta.prepare('UPDATE lan_pair_requests SET attempts = attempts + 1 WHERE id = ?').run(row.id);
        continue;
      }

      // مطابقة: نستهلك الطلب ونُنشئ الجهاز في معاملة واحدة — لا جهاز بلا
      // طلب مستهلك، ولا طلب مستهلك بلا جهاز.
      const deviceId = crypto.randomUUID();
      const token = newToken();
      meta.exec('BEGIN IMMEDIATE');
      try {
        meta.prepare('UPDATE lan_pair_requests SET used_at = ? WHERE id = ?').run(iso(at), row.id);
        meta.prepare(`
          INSERT INTO lan_devices (id, name, token_hash, scope, platform, app_version,
                                   generation, paired_at, last_seen_at, revoked_at, revoked_reason)
          VALUES (?, ?, ?, 'client', ?, ?, 1, ?, NULL, NULL, NULL)
        `).run(deviceId, String(name).trim(), hashToken(token), platform || null,
          appVersion || null, iso(at));
        meta.exec('COMMIT');
      } catch (err) {
        try { meta.exec('ROLLBACK'); } catch (_e) { /* لا معاملة */ }
        throw err;
      }
      return { ok: true, deviceId, token, generation: 1 };
    }

    return { ok: false, code: 'BAD_PIN', message: 'الرقم السري غير صالح أو منتهٍ' };
  }

  /**
   * المصادقة: بصمة التوكن ← جهاز غير مُلغى.
   * @returns {{ok: true, device: object} | {ok: false, code: string}}
   */
  function authenticate({ deviceId, token } = {}) {
    if (!deviceId || !token) return { ok: false, code: 'NO_CREDENTIALS' };
    const row = meta.prepare('SELECT * FROM lan_devices WHERE id = ?').get(String(deviceId));
    if (!row) return { ok: false, code: 'UNKNOWN_DEVICE' };
    if (row.revoked_at) return { ok: false, code: 'REVOKED' };
    if (!sameHash(hashToken(token), row.token_hash)) return { ok: false, code: 'BAD_TOKEN' };
    return {
      ok: true,
      device: {
        deviceId: row.id,
        name: row.name,
        scope: row.scope,
        generation: Number(row.generation),
        pairedAt: row.paired_at,
      },
    };
  }

  function touch(deviceId) {
    meta.prepare('UPDATE lan_devices SET last_seen_at = ? WHERE id = ?').run(iso(), String(deviceId));
  }

  /**
   * الإلغاء: الجهاز يبقى في السجل (سجل تدقيق)، والتوكن يتوقّف فورًا.
   * ونرفع الجيل، فنسخة قديمة من الميتا لا تُحييه.
   */
  function revoke(deviceId, reason = 'revoked') {
    const res = meta.prepare(`
      UPDATE lan_devices SET revoked_at = ?, revoked_reason = ?
      WHERE id = ? AND revoked_at IS NULL
    `).run(iso(), String(reason), String(deviceId));
    if (Number(res.changes) > 0) bumpEpoch();
    return { ok: Number(res.changes) > 0, changed: Number(res.changes) };
  }

  function list() {
    return meta.prepare(`
      SELECT id, name, scope, platform, app_version, generation, paired_at, last_seen_at,
             revoked_at, revoked_reason
      FROM lan_devices ORDER BY paired_at DESC
    `).all().map((r) => ({
      deviceId: r.id,
      name: r.name,
      scope: r.scope,
      platform: r.platform,
      appVersion: r.app_version,
      generation: Number(r.generation),
      pairedAt: r.paired_at,
      lastSeenAt: r.last_seen_at,
      revokedAt: r.revoked_at,
      revokedReason: r.revoked_reason,
    }));
  }

  function get(deviceId) {
    return list().find((d) => d.deviceId === String(deviceId)) || null;
  }

  return {
    provision,
    createPairRequest,
    redeemPairRequest,
    authenticate,
    touch,
    revoke,
    list,
    get,
    epoch: metaEpoch,
    bumpEpoch,
    epochPath,
  };
}

module.exports = {
  createLanRegistry,
  newToken,
  hashToken,
  sameHash,
  EPOCH_FILE,
  DDL,
};
