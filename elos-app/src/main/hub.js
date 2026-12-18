'use strict';

/**
 * خدمة الهب في العملية الرئيسية: نسخة احتياطية مشفرة + مزامنة فروع + نبض.
 *
 * القواعد:
 *  - السيرفر يرى نصًا مشفرًا فقط. مفتاح النسخة = الترخيص + سر الجهاز،
 *    ومفتاح المزامنة = سر مشترك بين فروع الحساب. لا استرجاع من الدعم:
 *    ضياع السر = ضياع النسخ، لذلك السر قابل للتصدير/الاستيراد صراحة
 *    (نسخة استرجاع عند التاجر) ولا يصل أبدًا للواجهة أو السجلات أو الهب.
 *  - لا نجاح مزيّف: كل فشل يُسجَّل في حالة الهب ويظهر، ولا يوقف البيع.
 *  - الرفع من ملف نسخة محلية مكتملة (أرشيف .temo اليومي)، لا من قاعدة حية.
 *  - المزامنة: collectPending من محرك المزامنة المحلي ← مغلّفات مشفرة
 *    للهب، والوارد يُطبَّق بـ applyRemote (idempotent بالتصميم).
 */

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const { HubClient, HubError } = require('./hub-client');
const branchJoin = require('./branch-join');
const backupArchive = require('./backup-archive');
const backupRestore = require('./backup-restore');
const syncEngine = require('../sync/engine');

const SECRET_FILE = 'hub-secret.json';
const STATE_FILE = 'hub-state.json';
const STATUS_FILE = 'hub-status.json';

/**
 * سر الهب: يُولَّد مرة واحدة ويُحفظ مشفرًا بـ safeStorage إن توفر
 * (DPAPI على ويندوز)، وإلا ملف 0600 مع علم صريح في الحالة.
 * safeStorage يُحقن من main حتى يبقى هذا الملف قابلًا للاختبار بلا Electron.
 */
function loadOrCreateSecret({ dataDir, safeStorage = null }) {
  const file = path.join(dataDir, SECRET_FILE);
  if (fs.existsSync(file)) {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (parsed.enc && safeStorage && safeStorage.isEncryptionAvailable()) {
      return { secret: safeStorage.decryptString(Buffer.from(parsed.enc, 'base64')), encryptedAtRest: true, created: false };
    }
    if (parsed.plain) return { secret: parsed.plain, encryptedAtRest: false, created: false };
    throw new HubError('validation', 'hub secret file exists but cannot be decrypted on this machine; import the recovery secret');
  }
  const secret = crypto.randomBytes(32).toString('base64url');
  fs.mkdirSync(dataDir, { recursive: true });
  let stored;
  let encryptedAtRest = false;
  if (safeStorage && safeStorage.isEncryptionAvailable()) {
    stored = { v: 1, enc: safeStorage.encryptString(secret).toString('base64') };
    encryptedAtRest = true;
  } else {
    stored = { v: 1, plain: secret };
  }
  fs.writeFileSync(file, JSON.stringify(stored), { mode: 0o600 });
  return { secret, encryptedAtRest, created: true };
}

function importSecret({ dataDir, safeStorage = null, secret }) {
  if (!secret || typeof secret !== 'string' || secret.length < 32) {
    throw new HubError('validation', 'recovery secret looks too short');
  }
  const file = path.join(dataDir, SECRET_FILE);
  fs.mkdirSync(dataDir, { recursive: true });
  let stored;
  if (safeStorage && safeStorage.isEncryptionAvailable()) {
    stored = { v: 1, enc: safeStorage.encryptString(secret).toString('base64') };
  } else {
    stored = { v: 1, plain: secret };
  }
  fs.writeFileSync(file, JSON.stringify(stored), { mode: 0o600 });
  return { imported: true };
}

/**
 * @param {{backend:Function, dataDir:string, safeStorage?:object,
 *          appVersion?:string, fetchImpl?:Function}} deps
 * backend() يعيد { app, licence } كما في main.js.
 */
function createHub({ backend, dataDir, safeStorage = null, appVersion = null, fetchImpl = null }) {
  let status = { lastBackup: null, lastSync: null, lastHeartbeat: null, lastError: null, secretEncryptedAtRest: null };
  try {
    status = { ...status, ...JSON.parse(fs.readFileSync(path.join(dataDir, STATUS_FILE), 'utf8')) };
  } catch (_err) { /* أول تشغيل */ }

  function saveStatus(patch) {
    status = { ...status, ...patch };
    try {
      fs.mkdirSync(dataDir, { recursive: true });
      fs.writeFileSync(path.join(dataDir, STATUS_FILE), JSON.stringify(status, null, 2), { mode: 0o600 });
    } catch (_err) { /* الحالة عرض، ليست شرط بيع */ }
    return status;
  }

  function client() {
    const ctx = backend();
    const gate = ctx.licence.status();
    const identity = ctx.licence.identity();
    if (!gate.licenceKey) {
      throw new HubError('validation', 'no licence key yet: activate or start a trial before using the hub');
    }
    const { secret, encryptedAtRest } = loadOrCreateSecret({ dataDir, safeStorage });
    saveStatus({ secretEncryptedAtRest: encryptedAtRest });
    return new HubClient({
      baseUrl: ctx.licence.baseUrl,
      licenceKey: gate.licenceKey,
      deviceFingerprint: identity.fingerprint,
      deviceSecret: secret,
      syncSecret: secret,
      appVersion,
      statePath: path.join(dataDir, STATE_FILE),
      fetchImpl: fetchImpl || undefined,
    });
  }

  /**
   * رفع ملف نسخة محلية مكتملة. الفشل يظهر في الحالة ولا يُخفى.
   * مؤشر snapshot المُرسَل هو مؤشر الأرشيف نفسه (مُلتقَط قبل لقطته)،
   * لا المؤشر الحالي وقت الرفع: مظاريف طُبّقت بعد اللقطة وقبل الرفع
   * كان فرع مسترجع سيخطّاها. أرشيف قديم بلا مؤشر = لا يُرسَل مؤشر
   * (غير معروف بصدق). ملف غير أرشيف = السلوك القديم (الحالي).
   */
  async function uploadBackupFile(file, { label = null } = {}) {
    try {
      const hub = client();
      let syncCursor = hub.cursor;
      try {
        const header = backupArchive.readHeader(file);
        syncCursor = Number.isInteger(header.sync_cursor) ? header.sync_cursor : null;
      } catch (_err) { /* ليس أرشيف .temo: لقطة عامة بالمؤشر الحالي */ }
      const out = await hub.uploadBackup(file, { label, syncCursor });
      saveStatus({ lastBackup: { at: new Date().toISOString(), id: out.id, sha256: out.ciphertext_sha256, ok: true }, lastError: null });
      return out;
    } catch (err) {
      saveStatus({ lastBackup: { at: new Date().toISOString(), ok: false, error: err.code || err.kind || 'error' }, lastError: err.message });
      throw err;
    }
  }

  async function listBackups() { return client().listBackups(); }
  async function deleteBackup(id) { return client().deleteBackup(id); }

  /** استرجاع لملف مرحلي فقط؛ الاستبدال الفعلي قرار المستدعي بعد إغلاق القاعدة. */
  async function downloadBackup(id, destPath, opts) { return client().downloadBackup(id, destPath, opts); }

  /**
   * استرجاع نسخة من الهب: تنزيل متحقق + تجهيز مرحلي، والتبنّي عند
   * إقلاع التطبيق بعد تطبيق الاسترجاع (backup-restore). عزل الحساب:
   * المعرّف لا بد أن يظهر في قائمة نسخ هذا الحساب، والمؤشر يؤخذ من
   * قائمة السيرفر/ترويسة الأرشيف حصرًا — لا من مستدعٍ أو واجهة.
   * أي فشل: لا علامة تجهيز، لا مساس بالمؤشر أو القاعدة الحيّة.
   */
  async function restoreBackupFromHub(id, { actor = null } = {}) {
    const hub = client();
    const backups = await hub.listBackups();
    const listed = backups.find(
      (b) => b && String(b.id !== undefined && b.id !== null ? b.id : b.backup_id) === String(id)
    );
    if (!listed) {
      throw new HubError('validation', 'backup not found for this account');
    }
    const backupId = listed.id !== undefined && listed.id !== null ? listed.id : listed.backup_id;
    const dir = path.join(dataDir, 'backups');
    fs.mkdirSync(dir, { recursive: true });
    const tmp = path.join(dir, `.hub-restore-${crypto.randomBytes(6).toString('hex')}.temo`);
    try {
      await hub.downloadBackup(backupId, tmp, {
        expectedCiphertextSha256: listed.sha256 || listed.ciphertext_sha256 || null,
      });
      const staged = backupRestore.stageRestore({
        archiveFile: tmp,
        dataDir,
        actor,
        syncCursor: listed.sync_cursor === undefined ? null : listed.sync_cursor,
      });
      saveStatus({
        lastRestore: { at: new Date().toISOString(), id: backupId, sync_cursor: staged.syncCursor, ok: true },
        lastError: null,
      });
      return staged;
    } catch (err) {
      saveStatus({
        lastRestore: { at: new Date().toISOString(), id: backupId, ok: false, error: err.code || err.kind || 'error' },
        lastError: err.message,
      });
      throw err;
    } finally {
      try { fs.unlinkSync(tmp); } catch (_err) { /* المجهَّز نسخة مستخرجة مستقلة */ }
    }
  }

  /** إعادة محاولة تبنّي يدوية بعد فشل كتابة المؤشر عند الإقلاع. */
  function adoptSnapshotCursor(cursor) { return client().adoptSnapshotCursor(cursor); }

  /**
   * مزامنة واحدة: ادفع المعلّق من صندوق الصادر، ثم اسحب وطبّق.
   * التعليم sent_at بعد تأكيد الهب فقط؛ الفشل يبقي القيود معلّقة.
   */
  let syncInFlight = null;
  async function syncOnce() {
    if (syncInFlight) return syncInFlight;
    syncInFlight = syncOnceInner().finally(() => { syncInFlight = null; });
    return syncInFlight;
  }
  async function syncOnceInner() {
    const ctx = backend();
    const db = ctx.app.db;
    const hub = client();
    try {
      const pending = syncEngine.collectPending(db);
      if (pending.dropped && pending.dropped.length) syncEngine.markDropped(db, pending.dropped);
      let pushed = 0;
      let droppedConsumed = [];
      if (pending.changes.length) {
        hub.enqueueEnvelopes([{ type: 'sync.changes', payload: { branchId: pending.branchId, changes: pending.changes } }]);
        const flush = await hub.flushQueue();
        droppedConsumed = flush.dropped || [];
        if (flush.error) throw flush.error;
        syncEngine.markSent(db, pending.marks);
        pushed = pending.changes.length;
      } else {
        const flush = await hub.flushQueue();
        droppedConsumed = flush.dropped || [];
        if (flush.error) throw flush.error;
      }
      let applied = 0;
      let skipped = 0;
      let quarantined = 0;
      // صفحات حتى تنتهي؛ المؤشر لا يتقدم إلا بعد تطبيق الصفحة كلها.
      // Audit-D78: استمر ما دام has_more حتى لو الصفحة كلها مظاريفنا/محجورة،
      // والمرسل من صف الهب (branch_id) لا من ادعاء الحمولة.
      for (;;) {
        const page = await hub.pullAndApply(async (env) => {
          if (env.type === 'sync.changes' && env.payload && Array.isArray(env.payload.changes)) {
            const senderBranch = Number(env.branch_id) || 0;
            const r = syncEngine.applyRemote(db, env.payload.changes, { senderBranch });
            applied += r.applied + r.deleted;
            skipped += r.skipped.length;
            return r;
          }
          return null;
        }, { limit: 100 });
        quarantined += (page.quarantined || []).length;
        if (!page.has_more) break;
      }
      // احتفاظ: pruneSent/pruneInbox/pruneSyncTouch كانت بلا مستدعٍ فتنمو
      // جداول المزامنة أبدًا وتبطئ كل دورة. أفضل جهد: فشل التقليم لا
      // يُفشل مزامنة ناجحة.
      try { syncEngine.pruneSent(db, 7); } catch (_e) { /* الدورة التالية */ }
      try { require('../sync/inbox').pruneInbox(db, 30); } catch (_e) { /* الدورة التالية */ }
      try { require('../sync/touch').pruneSyncTouch(db); } catch (_e) { /* الدورة التالية */ }
      saveStatus({
        lastSync: {
          at: new Date().toISOString(), pushed, applied, skipped, quarantined,
          dropped_consumed: droppedConsumed.length, acked_cursor: hub.ackedCursor, ok: true,
        },
        lastError: null,
      });
      return {
        pushed, applied, skipped, quarantined, droppedConsumed,
        queued: hub.queuedCount, cursor: hub.cursor, ackedCursor: hub.ackedCursor,
      };
    } catch (err) {
      saveStatus({ lastSync: { at: new Date().toISOString(), ok: false, error: err.code || err.kind || 'error' }, lastError: err.message });
      throw err;
    }
  }

  async function joinFetch(pathName, body, authed) {
    const ctx = backend();
    const base = String(ctx.licence.baseUrl || '').replace(/\/+$/, '');
    if (!base) throw new HubError('validation', 'خدمة الربط غير مهيأة على هذا الجهاز');
    const headers = { 'Content-Type': 'application/json' };
    if (authed) {
      const gate = ctx.licence.status();
      if (!gate.licenceKey) throw new HubError('validation', 'فعّل الترخيص أو ابدأ التجربة قبل توليد كود ربط فرع');
      headers['x-licence-key'] = gate.licenceKey;
      headers['x-device-fingerprint'] = ctx.licence.identity().fingerprint;
    }
    const doFetch = fetchImpl || fetch;
    let res;
    try {
      res = await doFetch(base + pathName, { method: 'POST', headers, body: JSON.stringify(body) });
    } catch (e) {
      throw new HubError('network', 'مش قادر يوصل لخدمة الربط — اتأكد إن النت شغّال وجرّب تاني');
    }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new HubError(data.code || 'hub', data.message_ar || data.error || 'فشلت عملية ربط الفرع');
    return data;
  }

  /** توليد كود ربط فرع (جهاز الإدارة): الحمولة مشفرة بالكود نفسه. */
  async function createJoinCode({ branchId, branchName, shopName }) {
    const { secret } = loadOrCreateSecret({ dataDir, safeStorage });
    const code = branchJoin.generateCode();
    const payload = branchJoin.encryptPayload(code, {
      v: 1, syncSecret: secret, branchId, branchName, shopName,
    });
    const out = await joinFetch('/api/hub/join-code', {
      code, local_branch_id: branchId, branch_name: branchName,
      shop_name: shopName, payload_ciphertext: payload,
    }, true);
    return { code, expiresAt: out.expires_at || out.expiresAt || null };
  }

  async function previewJoinCode(code) {
    return joinFetch('/api/hub/join-code/preview', { code: branchJoin.normalizeCode(code) }, false);
  }

  /** استهلاك الكود مرة واحدة وفك الحمولة محليًا. */
  async function redeemJoinCode(code) {
    const out = await joinFetch('/api/hub/join-code/redeem', { code: branchJoin.normalizeCode(code) }, false);
    let payload;
    try { payload = branchJoin.decryptPayload(code, out.payload_ciphertext); }
    catch (_e) { throw new HubError('validation', 'الكود اتستهلك لكن حمولته ما اتفكتش — اطلب كود جديد من جهاز الإدارة'); }
    return { ...out, payload };
  }

  async function heartbeat() {
    const ctx = backend();
    try {
      const out = await client().heartbeat({
        last_sync_seq: syncEngine.pendingCount(ctx.app.db),
      });
      saveStatus({ lastHeartbeat: { at: new Date().toISOString(), ok: true } });
      return out;
    } catch (err) {
      saveStatus({ lastHeartbeat: { at: new Date().toISOString(), ok: false, error: err.code || err.kind || 'error' } });
      throw err;
    }
  }

  function getStatus() {
    let queued = null;
    let cursor = null;
    try {
      const hub = client();
      queued = hub.queuedCount;
      cursor = hub.cursor;
    } catch (_err) { /* بلا ترخيص بعد */ }
    return {
      ...status, queued, cursor,
      // Audit-D78: سر المزامنة مولّد لكل جهاز؛ الفروع الأخرى لا تفك
      // المظاريف إلا باستيراد نفس سر الاسترجاع. يُعلَن لا يُخفى.
      syncSecretSharing: 'manual-recovery-secret-import-required',
    };
  }

  /** تصدير سر الاسترجاع — نداء صريح من العملية الرئيسية فقط، لا IPC عام. */
  function exportRecoverySecret() {
    return loadOrCreateSecret({ dataDir, safeStorage }).secret;
  }

  function startTimers({ syncMs = 5 * 60 * 1000, heartbeatMs = 15 * 60 * 1000 } = {}) {
    const run = (fn, label) => () => { fn().catch((err) => console.error(`[hub] ${label}:`, err.message)); };
    // Jitter: آلاف الفروع تقلع في أوقات متقاربة فتصطف على نفس الدقيقة
    // وتضرب الهب دفعة واحدة كل ٥ دقائق. إزاحة أولية عشوائية حتى دقيقة
    // تفك الاصطفاف بلا تغيير الإيقاع.
    const jitter = () => Math.floor(Math.random() * 60000);
    const t1 = setInterval(run(syncOnce, 'sync'), syncMs + jitter());
    const t2 = setInterval(run(heartbeat, 'heartbeat'), heartbeatMs + jitter());
    if (t1.unref) t1.unref();
    if (t2.unref) t2.unref();
    return { stop() { clearInterval(t1); clearInterval(t2); } };
  }

  return {
    uploadBackupFile, listBackups, deleteBackup, downloadBackup, restoreBackupFromHub,
    adoptSnapshotCursor,
    syncOnce, heartbeat, getStatus, exportRecoverySecret, startTimers,
    createJoinCode, previewJoinCode, redeemJoinCode,
    importRecoverySecret: (secret) => importSecret({ dataDir, safeStorage, secret }),
  };
}

module.exports = { createHub, loadOrCreateSecret, importSecret, SECRET_FILE, STATE_FILE, STATUS_FILE };
