'use strict';

/**
 * اكتشاف المضيف واختبار الاتصال — من العملية الرئيسية وحدها (net/).
 *
 * الريندرر لا يخرج إلى الشبكة (بوابة main تلغي http لغير loopback):
 * شاشات الإعداد تنادي `elos-db://api/network/discover|test-connection`
 * فيُسأل هذا الملف، وهو يفحص عناوين خاصة فقط — لا مسح لإنترنت ولا
 * لعناوين عامة (SSRF من شاشة إعداد أسوأ من لا اكتشاف).
 *
 * الاكتشاف فحص `/lan/health` على /24 لكل واجهة خاصة (حدّ واجهتين)،
 * تزامن محدود ومهلة قصيرة. المضيف على منفذ بديل (48573..) يُكتشف
 * بفحص المنفذ الأساسي أولًا ثم البدائل للعنوان نفسه عند الحاجة؟
 * لا — مسح 254×10 بمهلة يجعل الزر يعلّق؛ الأساسي وحده، واليدوي
 * (test-connection) يقبل أي منفذ. موثّق لا مسكوت.
 */

const { lanFetch } = require('./http-fetch');
const { privateAddresses } = require('./server');

function isPrivateIpv4(address) {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(String(address || '').trim());
  if (!m) return false;
  const [a, b] = [Number(m[1]), Number(m[2])];
  if ([a, b, Number(m[3]), Number(m[4])].some((n) => n > 255)) return false;
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)
    || (a === 127);
}

function validPort(port) {
  const n = Number(port === undefined || port === null || port === '' ? 48572 : port);
  return Number.isInteger(n) && n >= 1 && n <= 65535 ? n : null;
}

async function probe({ address, port = 48572, fetchImpl, timeoutMs = 600, path: probePath = '/lan/health' }) {
  const doFetch = typeof fetchImpl === 'function' ? fetchImpl : lanFetch;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await doFetch(`http://${address}:${port}${probePath}`, { signal: controller.signal });
    const text = await res.text();
    let body = null;
    try { body = JSON.parse(text); } catch (_e) { /* ليس JSON */ }
    return { ok: res.ok, status: res.status, body };
  } catch (err) {
    return { ok: false, status: 0, body: null, error: err && err.name === 'AbortError' ? 'TIMEOUT' : String(err && err.message || err) };
  } finally {
    clearTimeout(timer);
  }
}

/** اختبار اتصال بمضيف بعينه: health ثم ping لاسم السيرفر. */
async function testConnection({ ip, port, fetchImpl, timeoutMs = 4000 } = {}) {
  const address = String(ip || '').trim();
  const p = validPort(port);
  if (!isPrivateIpv4(address)) {
    return { success: false, error: 'العنوان يجب أن يكون IPv4 خاصًّا على شبكة المحل', code: 'BAD_ADDRESS' };
  }
  if (!p) return { success: false, error: 'منفذ غير صالح', code: 'BAD_PORT' };
  const health = await probe({ address, port: p, fetchImpl, timeoutMs });
  if (!health.ok || !health.body || health.body.service !== 'elos-lan') {
    return { success: false, error: 'لا يستجيب مضيف تيمو على هذا العنوان', code: 'UNREACHABLE', ip: address, port: p };
  }
  const ping = await probe({ address, port: p, fetchImpl, timeoutMs, path: '/api/network/ping' });
  return {
    success: true,
    serverName: (ping.body && ping.body.serverName) || 'Temo',
    version: health.body.version || null,
    mode: health.body.mode || null,
    ip: address,
    port: p,
  };
}

/** معلومات المضيف قبل الاقتران (شكل شاشة الترخيص، مقتضب من المضيف). */
async function fetchClientInfo({ ip, port, fetchImpl, timeoutMs = 6000 } = {}) {
  const address = String(ip || '').trim();
  const p = validPort(port);
  if (!isPrivateIpv4(address) || !p) {
    return { success: false, error: 'عنوان أو منفذ غير صالح', code: 'BAD_ADDRESS' };
  }
  const out = await probe({ address, port: p, fetchImpl, timeoutMs, path: '/api/network/client-info' });
  if (!out.ok || !out.body) {
    return { success: false, error: 'تعذّر جلب معلومات السيرفر', code: 'UNREACHABLE' };
  }
  return out.body;
}

/**
 * مسح /24 للواجهات الخاصة. `interfaces` و`fetchImpl` للحقن في الاختبار.
 * @returns {Promise<{servers: Array<{ip,port,name,version}>}>}
 */
async function discoverServers({ port = 48572, fetchImpl, timeoutMs = 350, concurrency = 32, interfaces } = {}) {
  const p = validPort(port) || 48572;
  const ifaces = (interfaces || privateAddresses()).slice(0, 2);
  const own = new Set(ifaces.map((i) => i.address));
  const candidates = [];
  for (const iface of ifaces) {
    const parts = String(iface.address).split('.');
    if (parts.length !== 4) continue;
    for (let host = 1; host <= 254; host += 1) {
      const ip = `${parts[0]}.${parts[1]}.${parts[2]}.${host}`;
      if (!own.has(ip)) candidates.push(ip);
    }
  }
  const servers = [];
  let idx = 0;
  async function worker() {
    while (idx < candidates.length) {
      const ip = candidates[idx];
      idx += 1;
      const out = await probe({ address: ip, port: p, fetchImpl, timeoutMs });
      if (out.ok && out.body && out.body.service === 'elos-lan' && out.body.mode === 'host') {
        servers.push({ ip, port: p, name: 'Temo', version: out.body.version || null });
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, candidates.length || 1) }, worker));
  servers.sort((a, b) => a.ip.localeCompare(b.ip, undefined, { numeric: true }));
  return { servers };
}

module.exports = { isPrivateIpv4, validPort, probe, testConnection, fetchClientInfo, discoverServers };
