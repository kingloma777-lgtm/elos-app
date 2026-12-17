'use strict';

/**
 * خدمة الشبكة المحلية — نقطة الوصل الواحدة بين main والريندرر والمضيف.
 *
 * قبلها: محرّك LAN موجود (server/pairing/client/registry) لكن لا
 * شاشة تصل إليه: مسارات `api/network/*` غير مسجّلة، ودوال الجسر
 * (`getNetworkState`...) غير معرّضة، و`saveClientConfig` بديل صامت.
 * هذه الوحدة تملك الحالة كلها في مكان واحد: السجل، البوابة، الخادم،
 * العميل، رقم الاقتران الحيّ، وقائمة الأجهزة — وتقدّمها بشكل
 * الشاشات (`machineId/clientName/pin/state.mode`) بلا تعديل بائع.
 *
 * التوكن لا يخرج منها إلى الريندرر أبدًا: الاقتران يحدث هنا
 * (`registerClient`/`saveClientConfig` بـPIN) ويُحفظ في ملف العميل
 * 0600، والشاشة ترى نجاحًا واسم سيرفر فقط.
 */

const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

const { createLanRegistry } = require('../lan-registry');
const { createRequestLog } = require('../request-log');
const { createLanGuard } = require('./pairing');
const { createLan } = require('./index');
const { createLanClient } = require('./client');
const { privateAddresses } = require('./server');
const discover = require('./discover');
const { createFirewall } = require('./firewall');

const VERSION = (() => {
  try { return require('../../package.json').version || ''; } catch (_err) { return ''; }
})();

const ONLINE_MS = 90000;

function createLanService({
  dataDir,
  deviceMode,
  getMeta,
  getHandle,
  getLicenceInfo,
  log,
  bind,
  port,
  fetchImpl,
  firewall,
} = {}) {
  if (!dataDir) throw new TypeError('createLanService يحتاج مجلد البيانات');
  if (!deviceMode) throw new TypeError('createLanService يحتاج deviceMode');
  const say = typeof log === 'function' ? log : () => {};
  const client = createLanClient({ dataDir, fetchImpl });
  const fw = firewall || createFirewall({ port: port || 48572 });

  let registry = null;
  let guard = null;
  let requestLog = null;
  let lan = null;
  let currentPin = null; // {pin, requestId, expiresAt}

  function ensureRegistry() {
    if (registry) return registry;
    const meta = typeof getMeta === 'function' ? getMeta() : null;
    if (!meta) throw new Error('قاعدة الميتا غير متاحة بعد');
    registry = createLanRegistry({ meta, dataDir });
    const provisioned = registry.provision();
    if (provisioned.restored) {
      say(`[lan] ميتاداتا قديمة استُعيدت — أُعيد إلغاء ${provisioned.revoked} جهازًا`);
    }
    guard = createLanGuard({ registry });
    requestLog = createRequestLog({ meta });
    requestLog.provision();
    return registry;
  }

  function serverName() {
    const info = typeof getLicenceInfo === 'function' ? getLicenceInfo() : null;
    return (info && info.serverName) || os.hostname() || 'Temo';
  }

  function pairHandler(body, ip) {
    let input;
    try { input = JSON.parse(body || '{}'); } catch (_err) {
      return { status: 400, value: { success: false, ok: false, code: 'BAD_JSON', error: 'جسم غير صالح' } };
    }
    const res = ensureRegistry().redeemPairRequest({
      requestId: input.requestId,
      pin: input.pin,
      name: input.name || input.clientName || `جهاز ${ip}`,
      platform: input.platform,
      appVersion: input.appVersion,
    });
    if (!res.ok) {
      return { status: 401, value: { success: false, ok: false, code: res.code, error: res.message } };
    }
    currentPin = null; // استُهلك — طلب واحد حيّ في كل مرة
    return {
      status: 200,
      value: {
        success: true, ok: true,
        deviceId: res.deviceId, token: res.token, generation: res.generation,
        serverName: serverName(),
      },
    };
  }

  async function startHost() {
    ensureRegistry();
    if (!lan) {
      lan = createLan({
        handle: (req) => getHandle()(req),
        deviceMode,
        guard,
        pair: pairHandler,
        requestLog,
        log: say,
        bind,
        port,
      });
    }
    return lan.start();
  }

  async function stopHost() {
    if (lan) await lan.stop();
    return { ok: true };
  }

  /** حالة الشبكة بشكل الشاشات: server/client/standalone. */
  function networkState() {
    const mode = deviceMode.current().mode;
    const creds = client.load();
    const hostStatus = lan ? lan.status() : null;
    const state = {
      mode: mode === 'host' ? 'server' : mode === 'client' ? 'client' : 'standalone',
      deviceMode: mode,
      port: (hostStatus && hostStatus.port) || port || 48572,
      hostRunning: Boolean(hostStatus && hostStatus.running),
      addresses: privateAddresses().map((a) => a.address),
      serverIP: creds ? creds.host.address : null,
      serverPort: creds ? creds.host.port : null,
      serverName: creds ? creds.serverName || null : null,
      deviceId: creds ? creds.deviceId : null,
      paired: Boolean(creds),
      clientState: client.status().state,
    };
    return { success: true, state };
  }

  async function setNetworkRole(role, opts = {}) {
    const map = { server: 'host', host: 'host', standalone: 'standalone', client: 'client' };
    const to = map[String(role || '').trim()];
    if (!to) return { success: false, error: `وضع شبكة غير معروف: ${role}`, code: 'INVALID_MODE' };
    try {
      if (to === 'client') {
        const host = opts.host || (opts.serverIP
          ? { address: opts.serverIP, port: opts.serverPort || 48572 } : undefined);
        deviceMode.set('client', { host, force: opts.force, reason: opts.reason });
        await stopHost();
      } else if (to === 'host') {
        deviceMode.set('host', { force: opts.force, reason: opts.reason });
        const started = await startHost();
        if (!started.ok) {
          return { success: false, error: started.message || 'تعذّر بدء خادم الشبكة', code: started.code, state: networkState().state };
        }
      } else {
        deviceMode.set('standalone', { force: opts.force, reason: opts.reason });
        await stopHost();
      }
    } catch (err) {
      return { success: false, error: err.message, code: err.code || 'MODE_ERROR' };
    }
    return { success: true, state: networkState().state };
  }

  /**
   * حفظ إعداد العميل. بلا PIN وبلا اعتماد محفوظ مطابق: رفض صريح —
   * الحفظ الصامت بلا توكن هو العطل الأصلي (شاشة تقول «تم الاتصال»).
   */
  async function saveClientConfig(cfg = {}) {
    const serverIP = String(cfg.serverIP || cfg.address || '').trim();
    const serverPort = Number(cfg.serverPort || cfg.port) || 48572;
    if (!serverIP) return { success: false, error: 'عنوان السيرفر مطلوب', code: 'MISSING_HOST' };
    if (!discover.isPrivateIpv4(serverIP)) {
      return { success: false, error: 'العنوان يجب أن يكون IPv4 خاصًّا على شبكة المحل', code: 'BAD_ADDRESS' };
    }
    const creds = client.load();
    const matches = creds && creds.host.address === serverIP && Number(creds.host.port) === serverPort;
    if (!matches) {
      if (!cfg.pin) {
        return {
          success: false, code: 'PAIRING_REQUIRED',
          error: 'لا اعتماد مقترن لهذا السيرفر — أدخل رمز الإقران من الجهاز الرئيسي',
        };
      }
      const paired = await client.pair({
        address: serverIP, port: serverPort, pin: cfg.pin,
        name: cfg.clientName || cfg.name || os.hostname() || 'جهاز فرعي',
      });
      if (!paired.ok) {
        return { success: false, code: paired.code, error: paired.message || 'فشل الاقتران بالسيرفر' };
      }
    }
    // اسم السيرفر للعرض فقط — يُحفظ بجانب الاعتماد بلا مسّ التوكن.
    const saved = client.load();
    if (saved && cfg.serverName && saved.serverName !== cfg.serverName) {
      client.save({ ...saved, serverName: String(cfg.serverName) });
    }
    try {
      deviceMode.set('client', {
        host: { address: serverIP, port: serverPort },
        force: cfg.force, reason: cfg.reason,
      });
    } catch (err) {
      return { success: false, error: err.message, code: err.code || 'MODE_ERROR' };
    }
    await stopHost();
    return { success: true, state: networkState().state };
  }

  function getClientConfig() {
    const creds = client.load();
    if (!creds) return { success: true, config: null };
    return {
      success: true,
      config: {
        mode: 'client',
        serverIP: creds.host.address,
        serverPort: creds.host.port,
        serverName: creds.serverName || null,
        deviceId: creds.deviceId,
        pairedAt: creds.pairedAt || null,
      },
    };
  }

  async function clearClientConfig() {
    client.clear();
    if (deviceMode.current().mode === 'client') {
      try { deviceMode.set('standalone'); } catch (_e) { /* يبقى القرار */ }
    }
    return { success: true, state: networkState().state };
  }

  function pairingPin({ regenerate = false } = {}) {
    if (deviceMode.current().mode !== 'host') {
      return {
        success: false, code: 'NOT_HOST',
        error: 'رمز الإقران من الجهاز الرئيسي بعد تفعيل وضع السيرفر',
      };
    }
    ensureRegistry();
    const now = Date.now();
    if (!regenerate && currentPin && Date.parse(currentPin.expiresAt) > now) {
      return { success: true, pin: currentPin.pin, expiresAt: currentPin.expiresAt };
    }
    const req = registry.createPairRequest({});
    currentPin = { pin: req.pin, requestId: req.requestId, expiresAt: req.expiresAt };
    registry.audit(regenerate ? 'pair.pin.regenerate' : 'pair.pin.create', { actor: 'host' });
    return { success: true, pin: req.pin, expiresAt: req.expiresAt };
  }

  function connectedClients() {
    ensureRegistry();
    const now = Date.now();
    const clients = registry.list()
      .filter((d) => !d.revokedAt)
      .map((d) => ({
        machineId: d.deviceId,
        clientName: d.name,
        online: Boolean(d.lastSeenAt && now - Date.parse(d.lastSeenAt) < ONLINE_MS && !d.blockedAt),
        blocked: Boolean(d.blockedAt),
        lastConnected: d.lastSeenAt,
        lastIP: d.lastIp,
        pairedAt: d.pairedAt,
        scope: d.scope,
      }));
    return { success: true, clients, count: clients.length };
  }

  function clientAction(action, { machineId, clientName, blocked } = {}, actor) {
    ensureRegistry();
    const id = String(machineId || '').trim();
    if (!id || !registry.get(id)) {
      return { success: false, error: 'جهاز غير معروف', code: 'UNKNOWN_DEVICE' };
    }
    let out;
    if (action === 'rename') out = registry.rename(id, clientName, actor);
    else if (action === 'block') out = registry.setBlocked(id, blocked !== false, actor);
    else if (action === 'remove') out = registry.remove(id, actor);
    else return { success: false, error: 'إجراء غير معروف', code: 'BAD_ACTION' };
    return out.ok
      ? { success: true, ...connectedClients() }
      : { success: false, error: out.message || 'فشل تنفيذ العملية', code: out.code || 'FAILED' };
  }

  function pingLocal() {
    return {
      success: true,
      serverName: serverName(),
      version: VERSION,
      timestamp: new Date().toISOString(),
      mode: networkState().state.mode,
    };
  }

  function clientInfoLocal() {
    const info = typeof getLicenceInfo === 'function' ? getLicenceInfo() : null;
    const activated = Boolean(info && info.activated);
    return {
      success: true,
      serverActivated: activated,
      serverName: serverName(),
      companyName: (info && info.companyName) || null,
      // مقتضب عمدًا: لا انتهاء ولا عدّ مستخدمين لأي متصل بالشبكة.
      license: { type: activated ? 'commercial' : null, isLifetime: null, expiryDate: null, currentUsers: null, maxUsers: null },
      version: VERSION,
      mode: networkState().state.mode,
    };
  }

  /**
   * تسجيل هذا الجهاز كعميل على مضيف بعيد — الاقتران هنا، والتوكن
   * لا يعود للشاشة. (اسم البائع: register-client بـPIN.)
   */
  async function registerClient({ ip, port: targetPort, pin, clientName } = {}) {
    const address = String(ip || '').trim();
    const p = Number(targetPort) || 48572;
    if (!discover.isPrivateIpv4(address)) {
      return { success: false, error: 'العنوان يجب أن يكون IPv4 خاصًّا على شبكة المحل', code: 'BAD_ADDRESS' };
    }
    if (deviceMode.current().mode === 'host') {
      return {
        success: false, code: 'NEEDS_FORCE',
        error: 'هذا الجهاز رئيسي ويحمل القاعدة — حوّله لمستقل أولًا قبل ربطه كفرعي',
      };
    }
    const paired = await client.pair({
      address, port: p, pin, name: clientName || os.hostname() || 'جهاز فرعي',
    });
    if (!paired.ok) {
      return { success: false, code: paired.code, error: paired.message || 'فشل تسجيل الجهاز على السيرفر الرئيسي' };
    }
    const info = await discover.fetchClientInfo({ ip: address, port: p, fetchImpl });
    const saved = client.load();
    if (saved && info && info.serverName) client.save({ ...saved, serverName: info.serverName });
    try {
      deviceMode.set('client', { host: { address, port: p } });
    } catch (err) {
      return { success: false, error: err.message, code: err.code || 'MODE_ERROR' };
    }
    return {
      success: true,
      deviceId: paired.deviceId,
      serverName: (info && info.serverName) || null,
      state: networkState().state,
    };
  }

  /** إبلاغ بعد الدخول: محليًّا سجلّ، وعميلًا نبضة للمضيف. لا ادّعاء سيرفر مركزي. */
  async function checkin() {
    const mode = deviceMode.current().mode;
    let hostReachable = null;
    if (mode === 'client') {
      const health = await client.health();
      hostReachable = Boolean(health.ok);
    }
    const record = { at: new Date().toISOString(), mode, version: VERSION, hostReachable };
    try {
      fs.mkdirSync(dataDir, { recursive: true });
      const file = path.join(dataDir, 'lan-checkin.json');
      const tmp = `${file}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(record, null, 2), { encoding: 'utf8', mode: 0o600 });
      fs.renameSync(tmp, file);
    } catch (_e) { /* السجل لا يعطّل الدخول */ }
    return { ok: true, success: true, ...record };
  }

  return {
    ensureRegistry,
    startHost,
    stopHost,
    networkState,
    setNetworkRole,
    saveClientConfig,
    getClientConfig,
    clearClientConfig,
    pairingPin,
    connectedClients,
    clientAction,
    pingLocal,
    clientInfoLocal,
    registerClient,
    checkin,
    discover: (opts) => discover.discoverServers({ fetchImpl, ...opts }),
    testConnection: (opts) => discover.testConnection({ fetchImpl, ...opts }),
    fetchClientInfo: (opts) => discover.fetchClientInfo({ fetchImpl, ...opts }),
    firewallStatus: () => fw.status(),
    openFirewallPort: () => fw.open(),
    client,
    get registry() { return registry; },
    get lan() { return lan; },
  };
}

module.exports = { createLanService, ONLINE_MS };
