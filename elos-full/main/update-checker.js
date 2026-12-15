// main/update-checker.js
// فحص إصدار التطبيق مقابل مانيفست عام (version.json) — تنبيه + قفل إجباري للإصدارات الحرجة.
const https = require('https');
const http = require('http');
const crypto = require('crypto');
const config = require('../config');

// 🔐 نفس مفتاح Ed25519 العام بتاع التراخيص (المفتاح الخاص على جهاز الإصدار/الـVPS).
//    المانيفست لازم يبقى موقّعًا؛ من غير توقيع صالح بنتعامل معاه كأوفلاين (fail-safe) —
//    فمهاجم MITM مايقدرش يزوّر مانيفست ولا يفرض تحديث خبيث. توقيع المانيفست بـ
//    tools/sign-manifest.js قبل النشر.
const ELOS_PUBLIC_KEY_PEM =
`-----BEGIN PUBLIC KEY-----
MCowBQYDK2VwAyEAdz+c4f/P1aWZ3X+6iwLQrgJyR3j6Z9qQMyoiKacc3L4=
-----END PUBLIC KEY-----`;

// تسلسل ثابت للحقول (بدون sig، مفاتيح مرتّبة) — لازم يطابق sign-manifest.js بالحرف.
function canonicalManifest(obj) {
  const out = {};
  Object.keys(obj).filter(k => k !== 'sig').sort().forEach(k => { out[k] = obj[k]; });
  return JSON.stringify(out);
}

function verifyManifestSignature(m) {
  try {
    if (!m || typeof m.sig !== 'string' || !m.sig) return false;
    const payload = Buffer.from(canonicalManifest(m), 'utf8');
    return crypto.verify(null, payload, ELOS_PUBLIC_KEY_PEM, Buffer.from(m.sig, 'base64'));
  } catch (_) { return false; }
}

// تحويل "3.1.0" → [3,1,0]
function parseVersion(v) {
  return String(v || '0').replace(/[^0-9.]/g, '').split('.').map(n => parseInt(n, 10) || 0);
}

// يرجّع -1 لو a<b ، 0 لو متساويين ، 1 لو a>b
function compareVersions(a, b) {
  const pa = parseVersion(a);
  const pb = parseVersion(b);
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i++) {
    const x = pa[i] || 0;
    const y = pb[i] || 0;
    if (x < y) return -1;
    if (x > y) return 1;
  }
  return 0;
}

// جلب JSON مع مهلة (بدون اعتماد على fetch العام — يشتغل على كل إصدارات Electron)
function fetchJson(url, timeoutMs, redirectsLeft) {
  if (redirectsLeft == null) redirectsLeft = 2;
  return new Promise((resolve, reject) => {
    try {
      // 🛡️ HTTPS إلزامي — يمنع MITM من تقديم مانيفست http:// أو تخفيض عبر redirect.
      //    الفحص هنا (بداية الدالة) بيطبّق على الـURL الأصلي **وكل redirect** لأن الـredirect
      //    بيعيد نداء fetchJson. من غيره كان مانيفست http أو 302→http بيمرّ بصمت.
      if (!/^https:\/\//i.test(String(url || ''))) {
        return reject(new Error('insecure_url_rejected'));
      }
      const lib = https;
      const req = lib.get(url, {
        timeout: timeoutMs || 6000,
        headers: { 'User-Agent': 'ELOS-Updater', 'Cache-Control': 'no-cache' }
      }, (res) => {
        const code = res.statusCode || 0;
        if (code >= 300 && code < 400 && res.headers.location && redirectsLeft > 0) {
          res.resume();
          return resolve(fetchJson(res.headers.location, timeoutMs, redirectsLeft - 1));
        }
        if (code !== 200) { res.resume(); return reject(new Error('HTTP ' + code)); }
        let data = '';
        res.setEncoding('utf8');
        res.on('data', (c) => { data += c; if (data.length > 1e6) req.destroy(); });
        res.on('end', () => {
          try { resolve(JSON.parse(data)); } catch (e) { reject(e); }
        });
      });
      req.on('timeout', () => req.destroy(new Error('timeout')));
      req.on('error', reject);
    } catch (e) { reject(e); }
  });
}

// الفحص الرئيسي — يرجّع كائن حالة دايماً (مايرميش)
async function checkForAppUpdate(currentVersion) {
  const result = {
    current: currentVersion || '0.0.0',
    latest: null,
    updateAvailable: false,
    forceUpdate: false,
    downloadUrl: null,
    notes: null,
    offline: false
  };

  const url = config.update && config.update.manifestUrl;
  if (!url) { result.offline = true; return result; }

  try {
    const m = await fetchJson(url, 6000);

    // 🔐 لازم توقيع صالح قبل ما نثق في أي حقل. توقيع غايب/غلط → أوفلاين (fail-safe):
    //    مفيش تحديث ولا قفل إجباري من مانيفست مش موثوق.
    if (!verifyManifestSignature(m)) {
      result.offline = true;
      return result;
    }

    result.latest = m.latest || null;
    result.downloadUrl = m.downloadUrl || null;
    result.notes = m.notes || null;

    if (m.latest && compareVersions(result.current, m.latest) < 0) {
      result.updateAvailable = true;
    }
    // قفل إجباري لو النسخة أقدم من الحد الأدنى المدعوم
    if (m.minSupported && compareVersions(result.current, m.minSupported) < 0) {
      result.forceUpdate = true;
      result.updateAvailable = true;
    }
    return result;
  } catch (e) {
    // أي فشل (نت/مهلة/JSON) → نعتبره أوفلاين ومانقفلش العميل
    result.offline = true;
    return result;
  }
}

module.exports = { checkForAppUpdate, compareVersions };

