'use strict';

/**
 * المحدّث — اكتشاف، تنزيل، تحقق، تثبيت، تأكيد/تراجع.
 *
 * القواعد التي يفرضها هذا الملف:
 *
 *   ١. لا تحديث بلا بيان (manifest) موقّع Ed25519 بمفتاح من مجموعة الثقة
 *      المحمولة (`trust.js`) — نفس قاعدة الترخيص: مفتاح يورده الجواب
 *      لا يُقرأ. البيان يسمّي النسخة والقناة ورابط المثبّت وبصمته
 *      (sha512) وحجمه؛ أي عبث في أيٍّ منها يُرفض.
 *   ٢. لا تخفيض أبدًا: نسخة أقدم أو مساوية ليست تحديثًا، ولو وقّعها
 *      الخادم. وقناة غير قناة هذا التنصيب ليست تحديثًا له.
 *   ٣. التنزيل إلى ملف جزئي (.part) مع استئناف Range؛ الانقطاع يترك
 *      الجزئي ولا يترك «مثبّتًا جاهزًا». لا يُرقّى الجزئي إلى مُجهَّز
 *      إلا بعد مطابقة الحجم وsha512 معًا، ويُعاد التحقق قبل التثبيت.
 *   ٤. التثبيت خطوتان: تشغيل المثبّت المتحقق منه + علامة
 *      pending-confirm. الإقلاع التالي يحسم: نسخة جديدة تعمل = تأكيد؛
 *      النسخة القديمة ما زالت تعمل = التثبيت لم يقع، والتراجع هو
 *      الواقع نفسه (القديمة لم تُمسّ)، ويُعلن لا يُخفى.
 *   ٥. غياب الجواب (أوفلاين/مهلة/٥٠٠) ليس تحديثًا وليس خطأً قاتلًا:
 *      الحالة `offline` والبيع والإقلاع لا يقفان عليه.
 *
 * لا مفتاح خاص هنا ولا في العميل إطلاقًا؛ التوقيع على الخادم وحده.
 */

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');

const { verifyEnvelope } = require('./licence-client');

const STATE_FILE = 'update-state.json';
const MAX_MANIFEST_BYTES = 256 * 1024;
const MAX_INSTALLER_BYTES = 1024 * 1024 * 1024; // 1 GiB سقف صلب

/** مقارنة نسخ x.y.z (مع لاحقة -pre اختيارية: الأسبق أقدم). */
function parseVersion(v) {
  const m = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/.exec(String(v || '').trim());
  if (!m) return null;
  return { parts: [Number(m[1]), Number(m[2]), Number(m[3])], pre: m[4] || null };
}

function compareVersions(a, b) {
  const pa = parseVersion(a);
  const pb = parseVersion(b);
  if (!pa || !pb) return null;
  for (let i = 0; i < 3; i++) {
    if (pa.parts[i] !== pb.parts[i]) return pa.parts[i] < pb.parts[i] ? -1 : 1;
  }
  if (pa.pre === pb.pre) return 0;
  if (pa.pre === null) return 1; // الإصدار النهائي أحدث من التجريبي
  if (pb.pre === null) return -1;
  return pa.pre < pb.pre ? -1 : 1;
}

function assertSafeBaseUrl(baseUrl) {
  let u;
  try { u = new URL(String(baseUrl || '')); } catch (_e) {
    throw new Error('update baseUrl غير صالح');
  }
  const local = ['localhost', '127.0.0.1', '::1'].includes(u.hostname);
  if (u.protocol !== 'https:' && !local) {
    throw new Error('refusing update manifest over plain HTTP');
  }
  return u;
}

/**
 * يتحقق من حمولة بيان موقّعة ويربطها بهذا التنصيب.
 * @returns {{ok:true, manifest:object}|{ok:false, reason:string}}
 */
function verifyManifest(payload, { currentVersion, channel }) {
  if (!payload || typeof payload !== 'object') return { ok: false, reason: 'unverifiable' };
  if (payload.kind !== 'update.manifest') return { ok: false, reason: 'kind-mismatch' };
  if (!parseVersion(payload.version)) return { ok: false, reason: 'invalid-version' };
  if (String(payload.channel || '') !== String(channel)) return { ok: false, reason: 'channel-mismatch' };
  const cmp = compareVersions(payload.version, currentVersion);
  if (cmp === null) return { ok: false, reason: 'invalid-version' };
  if (cmp <= 0) return { ok: false, reason: cmp === 0 ? 'already-current' : 'downgrade-refused' };
  let url;
  try { url = new URL(String(payload.url || '')); } catch (_e) {
    return { ok: false, reason: 'invalid-url' };
  }
  const local = ['localhost', '127.0.0.1', '::1'].includes(url.hostname);
  if (url.protocol !== 'https:' && !local) return { ok: false, reason: 'invalid-url' };
  if (typeof payload.sha512 !== 'string' || !/^[0-9a-f]{128}$/i.test(payload.sha512)) {
    return { ok: false, reason: 'invalid-sha512' };
  }
  const size = Number(payload.size);
  if (!Number.isSafeInteger(size) || size <= 0 || size > MAX_INSTALLER_BYTES) {
    return { ok: false, reason: 'invalid-size' };
  }
  return {
    ok: true,
    manifest: {
      version: String(payload.version),
      channel: String(payload.channel),
      url: url.toString(),
      sha512: payload.sha512.toLowerCase(),
      size,
      notes: typeof payload.notes === 'string' ? payload.notes.slice(0, 4000) : null,
      force: payload.force === true,
      publishedAt: typeof payload.published_at === 'string' ? payload.published_at : null,
      fileName: safeFileName(payload.file_name, payload.version),
    },
  };
}

function safeFileName(name, version) {
  const base = path.basename(String(name || ''));
  if (/^[A-Za-z0-9._-]{1,120}$/.test(base) && /\.(exe|msi|dmg|pkg|appimage|deb|rpm|zip)$/i.test(base)) {
    return base;
  }
  return `Temo-Setup-${version}.exe`;
}

function sha512File(file) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha512');
    const stream = fs.createReadStream(file);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('error', reject);
    stream.on('end', () => resolve(hash.digest('hex')));
  });
}

function createUpdater({
  dataDir,
  currentVersion,
  trust,
  baseUrl,
  channel = 'stable',
  manifestPath = '/api/update/manifest',
  transport,
  timeoutMs = 15000,
  spawnImpl,
  platform = process.platform,
  now = () => Date.now(),
}) {
  assertSafeBaseUrl(baseUrl);
  if (!parseVersion(currentVersion)) throw new Error('currentVersion غير صالح: ' + currentVersion);
  if (!trust || typeof trust.get !== 'function') throw new Error('المحدّث يحتاج مجموعة ثقة محمولة');
  const fetchImpl = transport || globalThis.fetch;
  const dir = path.join(dataDir, 'updates');
  const statePath = path.join(dir, STATE_FILE);
  let inFlight = null;

  function readState() {
    try {
      const parsed = JSON.parse(fs.readFileSync(statePath, 'utf8'));
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch (_e) { return {}; }
  }

  function writeState(patch) {
    fs.mkdirSync(dir, { recursive: true });
    const next = { ...readState(), ...patch, updatedAt: new Date(now()).toISOString() };
    const tmp = statePath + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(next, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, statePath);
    return next;
  }

  function status() {
    const s = readState();
    return {
      current: currentVersion,
      channel,
      latest: s.latest || null,
      updateAvailable: Boolean(s.latest && compareVersions(s.latest, currentVersion) > 0),
      forceUpdate: s.force === true && Boolean(s.latest),
      // لا رابط تنزيل مباشر للواجهة: التنزيل يمرّ بالتحقق هنا، لا بمتصفح.
      downloadUrl: null,
      notes: s.notes || null,
      offline: s.offline === true,
      state: s.state || 'idle',
      stagedVersion: s.stagedVersion || null,
      pendingVersion: s.pending ? s.pending.to : null,
      previousVersion: s.previousVersion || null,
      lastCheckAt: s.lastCheckAt || null,
      lastError: s.lastError || null,
    };
  }


  /**
   * Re-derive the manifest from the stored signed envelope, every time.
   * State on disk is not trusted: only a payload that still verifies
   * against the shipped key set (and still passes version/channel/url
   * rules for this install) may be downloaded or installed.
   */
  function verifiedManifest(state) {
    if (!state || !state.envelope) return null;
    const payload = verifyEnvelope(state.envelope, trust);
    if (!payload) return null;
    const verdict = verifyManifest(payload, { currentVersion, channel });
    return verdict.ok ? verdict.manifest : null;
  }

  async function request(url, init = {}) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      return await fetchImpl(url, { redirect: 'error', signal: controller.signal, ...init });
    } finally {
      clearTimeout(timer);
    }
  }

  /** اكتشاف: بيان موقّع أو لا شيء. لا يرمي. */
  async function check() {
    const url = String(baseUrl).replace(/\/+$/, '')
      + manifestPath + '?channel=' + encodeURIComponent(channel)
      + '&current=' + encodeURIComponent(currentVersion);
    let res;
    try {
      res = await request(url, { headers: { accept: 'application/json' } });
    } catch (err) {
      const kind = err && err.name === 'AbortError' ? 'timeout' : 'unreachable';
      writeState({ offline: true, state: 'offline', lastError: kind, lastCheckAt: new Date(now()).toISOString() });
      return { ok: false, outcome: 'offline', reason: kind, ...status() };
    }
    if (res.status === 404) {
      // لا بيان منشور بعد: صادق، لا «أحدث نسخة» مختلقة.
      writeState({ offline: false, state: 'no-manifest', latest: null, lastError: null, lastCheckAt: new Date(now()).toISOString() });
      return { ok: true, outcome: 'no-manifest', ...status() };
    }
    if (!res.ok) {
      writeState({ offline: true, state: 'offline', lastError: 'http-' + res.status, lastCheckAt: new Date(now()).toISOString() });
      return { ok: false, outcome: 'offline', reason: 'http-' + res.status, ...status() };
    }
    const text = await res.text();
    if (!text || text.length > MAX_MANIFEST_BYTES) {
      writeState({ state: 'rejected', lastError: 'manifest-too-large', lastCheckAt: new Date(now()).toISOString() });
      return { ok: false, outcome: 'rejected', reason: 'manifest-too-large', ...status() };
    }
    let envelope = null;
    try { envelope = JSON.parse(text); } catch (_e) { envelope = null; }
    const payload = envelope ? verifyEnvelope(envelope, trust) : null;
    if (!payload) {
      writeState({ state: 'rejected', lastError: 'unverifiable', lastCheckAt: new Date(now()).toISOString() });
      return { ok: false, outcome: 'rejected', reason: 'unverifiable', ...status() };
    }
    const verdict = verifyManifest(payload, { currentVersion, channel });
    if (!verdict.ok) {
      const benign = verdict.reason === 'already-current';
      writeState({
        offline: false,
        state: benign ? 'up-to-date' : 'rejected',
        latest: benign ? currentVersion : (readState().latest || null),
        lastError: benign ? null : verdict.reason,
        lastCheckAt: new Date(now()).toISOString(),
      });
      return { ok: benign, outcome: benign ? 'up-to-date' : 'rejected', reason: verdict.reason, ...status() };
    }
    writeState({
      offline: false,
      state: 'available',
      latest: verdict.manifest.version,
      force: verdict.manifest.force,
      notes: verdict.manifest.notes,
      manifest: verdict.manifest,
      // The signed envelope is the authority at download/install time;
      // the plain manifest copy in state is display data only. A tampered
      // update-state.json must not be able to swap url/sha512/fileName.
      envelope,
      lastError: null,
      lastCheckAt: new Date(now()).toISOString(),
    });
    return { ok: true, outcome: 'available', manifest: verdict.manifest, ...status() };
  }

  /**
   * تنزيل المثبّت المُعلن في آخر بيان متحقّق، مع استئناف وتحقق كامل.
   * الانقطاع يترك .part قابلًا للاستئناف؛ فساد البصمة يحذف الجزئي.
   */
  async function download() {
    if (inFlight) return inFlight;
    inFlight = (async () => {
      const s = readState();
      const manifest = verifiedManifest(s);
      if (!manifest) {
        return {
          ok: false, outcome: 'no-manifest',
          reason: s.manifest ? 'manifest-unverifiable' : 'check-first',
          ...status(),
        };
      }
      fs.mkdirSync(dir, { recursive: true });
      const finalPath = path.join(dir, manifest.fileName);
      const partPath = finalPath + '.part';
      let existing = 0;
      try { existing = fs.statSync(partPath).size; } catch (_e) { existing = 0; }
      if (existing > manifest.size) { fs.rmSync(partPath, { force: true }); existing = 0; }

      const headers = {};
      if (existing > 0) headers.range = `bytes=${existing}-`;
      let res;
      try {
        res = await request(manifest.url, { headers });
      } catch (err) {
        writeState({ state: 'download-interrupted', lastError: err && err.name === 'AbortError' ? 'timeout' : 'unreachable' });
        return { ok: false, outcome: 'interrupted', bytes: existing, ...status() };
      }
      if (existing > 0 && res.status === 200) existing = 0; // الخادم تجاهل Range: ابدأ من الصفر
      if (!res.ok && res.status !== 206) {
        writeState({ state: 'download-interrupted', lastError: 'http-' + res.status });
        return { ok: false, outcome: 'interrupted', reason: 'http-' + res.status, bytes: existing, ...status() };
      }
      if (!res.body) {
        writeState({ state: 'download-interrupted', lastError: 'empty-body' });
        return { ok: false, outcome: 'interrupted', reason: 'empty-body', bytes: existing, ...status() };
      }
      let written = existing;
      const out = fs.createWriteStream(partPath, { flags: existing > 0 ? 'a' : 'w' });
      try {
        for await (const chunk of res.body) {
          written += chunk.length;
          if (written > manifest.size) throw new Error('oversize');
          if (!out.write(chunk)) await new Promise((r) => out.once('drain', r));
        }
        await new Promise((resolve, reject) => out.end((e) => (e ? reject(e) : resolve())));
      } catch (err) {
        // أفرغ ما وصل فعلًا إلى القرص قبل الإعلان: الجزئي هو أساس
        // الاستئناف، وdestroy() كان يرمي المخزن المؤقت فيضيع.
        await new Promise((resolve) => out.end(() => resolve()));
        const reason = err && err.message === 'oversize' ? 'oversize' : 'interrupted';
        if (reason === 'oversize') fs.rmSync(partPath, { force: true });
        writeState({ state: 'download-interrupted', lastError: reason });
        return { ok: false, outcome: 'interrupted', reason, bytes: reason === 'oversize' ? 0 : written, ...status() };
      }
      if (written !== manifest.size) {
        writeState({ state: 'download-interrupted', lastError: 'short-body' });
        return { ok: false, outcome: 'interrupted', reason: 'short-body', bytes: written, ...status() };
      }
      const digest = await sha512File(partPath);
      if (digest !== manifest.sha512) {
        fs.rmSync(partPath, { force: true });
        writeState({ state: 'rejected', lastError: 'sha512-mismatch', stagedVersion: null, stagedPath: null });
        return { ok: false, outcome: 'rejected', reason: 'sha512-mismatch', ...status() };
      }
      fs.renameSync(partPath, finalPath);
      writeState({ state: 'staged', stagedVersion: manifest.version, stagedPath: finalPath, lastError: null });
      return { ok: true, outcome: 'staged', path: finalPath, ...status() };
    })();
    try { return await inFlight; } finally { inFlight = null; }
  }

  /**
   * تثبيت المُجهَّز بعد إعادة تحقق كاملة. يشغّل المثبّت منفصلًا ويترك
   * علامة تأكيد؛ على المستدعي إغلاق التطبيق بعدها. لا يثبّت ما لم
   * يتحقق الآن، ولو تحقق وقت التنزيل.
   */
  async function install() {
    const s = readState();
    const manifest = verifiedManifest(s);
    if (!manifest || !s.stagedPath || s.stagedVersion !== manifest.version) {
      return { ok: false, outcome: 'not-staged', ...status() };
    }
    // The staged file is the one download() verified, in our directory,
    // under the signed file name — never a path state alone nominates.
    if (s.stagedPath !== path.join(dir, manifest.fileName)) {
      return { ok: false, outcome: 'rejected', reason: 'staged-path-untrusted', ...status() };
    }
    let size = -1;
    try { size = fs.statSync(s.stagedPath).size; } catch (_e) { size = -1; }
    if (size !== manifest.size || (await sha512File(s.stagedPath)) !== manifest.sha512) {
      fs.rmSync(s.stagedPath, { force: true });
      writeState({ state: 'rejected', lastError: 'staged-tampered', stagedVersion: null, stagedPath: null });
      return { ok: false, outcome: 'rejected', reason: 'staged-tampered', ...status() };
    }
    const args = platform === 'win32' ? ['/S'] : [];
    const spawnFn = spawnImpl || spawn;
    const child = spawnFn(s.stagedPath, args, { detached: true, stdio: 'ignore' });
    if (child && typeof child.unref === 'function') child.unref();
    writeState({
      state: 'installing',
      pending: { from: currentVersion, to: manifest.version, at: new Date(now()).toISOString() },
      previousVersion: currentVersion,
      lastError: null,
    });
    return { ok: true, outcome: 'installing', version: manifest.version, ...status() };
  }

  /**
   * حسم الإقلاع بعد تثبيت: النسخة الجديدة تعمل = تأكيد؛ القديمة تعمل
   * = التثبيت لم يقع والتراجع قائم بذاته. يُستدعى مرة عند الإقلاع.
   */
  function confirmOnBoot() {
    const s = readState();
    if (!s.pending) return { outcome: 'none', ...status() };
    const { from, to } = s.pending;
    if (compareVersions(currentVersion, to) >= 0) {
      writeState({
        state: 'confirmed', pending: null, previousVersion: from,
        stagedVersion: null, stagedPath: null, latest: currentVersion,
        manifest: null, envelope: null, lastError: null,
      });
      return { outcome: 'confirmed', from, to, ...status() };
    }
    writeState({
      state: 'install-failed-rollback', pending: null,
      lastError: 'installer-did-not-apply',
    });
    return { outcome: 'rollback', from, to, ...status() };
  }

  return { check, download, install, confirmOnBoot, status, readState };
}

module.exports = {
  createUpdater,
  compareVersions,
  parseVersion,
  verifyManifest,
  STATE_FILE,
};
