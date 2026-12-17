'use strict';

/**
 * فحص تحديث التطبيق — مانيفست JSON على inseka.net.
 *
 * شكل المستهلك (`login-update-check.js`): `{current, latest,
 * updateAvailable, forceUpdate, downloadUrl, notes, offline}`.
 * الفشل (لا شبكة/لا مانيفست/شكل فاسد) ⇒ `offline:true` صريح —
 * الشاشة تخفي الشارة، ولا ادّعاء «آخر إصدار».
 * `forceUpdate` لا يُختلق: فقط إن أعلن المانيفست `minVersion` أعلى
 * من الحالي. ورابط التحميل لا يُقبل إلا https على inseka.net.
 */

const DEFAULT_URL = 'https://inseka.net/version.json';

function parseVersion(v) {
  const m = /^v?(\d+)\.(\d+)\.(\d+)$/.exec(String(v || '').trim());
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

function compareVersions(a, b) {
  const x = parseVersion(a);
  const y = parseVersion(b);
  if (!x || !y) return null;
  for (let i = 0; i < 3; i += 1) {
    if (x[i] !== y[i]) return x[i] > y[i] ? 1 : -1;
  }
  return 0;
}

function safeDownloadUrl(value) {
  try {
    const url = new URL(String(value || ''));
    if (url.protocol !== 'https:') return null;
    if (url.hostname !== 'inseka.net' && !url.hostname.endsWith('.inseka.net')) return null;
    return url.toString();
  } catch (_e) {
    return null;
  }
}

async function checkAppUpdate({ current, fetchImpl, url, timeoutMs = 6000 } = {}) {
  const offline = {
    current: current || null, latest: null, updateAvailable: false,
    forceUpdate: false, downloadUrl: null, notes: null, offline: true,
  };
  const target = url || process.env.TEMO_UPDATE_URL || DEFAULT_URL;
  let parsedUrl;
  try { parsedUrl = new URL(target); } catch (_e) { return offline; }
  if (parsedUrl.protocol !== 'https:'
    || (parsedUrl.hostname !== 'inseka.net' && !parsedUrl.hostname.endsWith('.inseka.net'))) {
    return offline;
  }
  const doFetch = typeof fetchImpl === 'function' ? fetchImpl : fetch;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await doFetch(target, { signal: controller.signal, redirect: 'error' });
    if (!res.ok) return offline;
    const manifest = await res.json();
    const latest = manifest && (manifest.latest || manifest.version);
    if (!parseVersion(latest) || !parseVersion(current)) return offline;
    const cmp = compareVersions(latest, current);
    const minCmp = manifest.minVersion ? compareVersions(manifest.minVersion, current) : null;
    return {
      current,
      latest: String(latest).replace(/^v/, ''),
      updateAvailable: cmp > 0,
      forceUpdate: minCmp !== null && minCmp > 0,
      downloadUrl: safeDownloadUrl(manifest.downloadUrl),
      notes: typeof manifest.notes === 'string' ? manifest.notes.slice(0, 2000) : null,
      offline: false,
    };
  } catch (_err) {
    return offline;
  } finally {
    clearTimeout(timer);
  }
}

module.exports = { checkAppUpdate, compareVersions, parseVersion, DEFAULT_URL };
