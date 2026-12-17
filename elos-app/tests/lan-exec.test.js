'use strict';
/**
 * exec-lan — مضيف حقيقي + عميلان على HTTP محلي وقاعدة معزولة.
 *
 * يثبت المسار الذي كانت الشاشات تناديه ويموت: اقتران بـPIN، مصادقة
 * جهاز∩مستخدم، عمل تجاري عبر الوكيل، منع تكرار مُنطَّق، حظر/إلغاء،
 * إعادة اتصال وإعادة تشغيل مضيف بلا ازدواج، وجسر preload كامل.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const { AppDatabase } = require('../src/db');
const { SliceBackend } = require('../src/backend/slice');
const { SettingsBackend } = require('../src/backend/settings');
const { ClientBackend } = require('../src/backend/clients');
const { createViews } = require('../src/main/db-views');
const { createAuth } = require('../src/main/auth');
const { createElosDb } = require('../src/main/elos-db');
const { createDeviceMode } = require('../src/device-mode');
const { createLanService } = require('../src/net/service');
const { createLanGuard, HEADERS, PROTOCOL } = require('../src/net/pairing');
const { tempDir, dbPaths, cleanup, fakeIpc } = require('./helpers');

const BASE = 51000 + (process.pid % 400);

async function hostFixture(portOffset = 0) {
  const dir = tempDir('elos-lanx-host-');
  const app = new AppDatabase(dbPaths(dir));
  app.open();
  const d = app.db;
  d.prepare("INSERT INTO branches (id, code, name, is_hq, is_active) VALUES (1,'HQ','الرئيسية',1,1),(2,'BR2','فرع2',0,1)").run();
  d.prepare('INSERT OR IGNORE INTO sync_control (id, branch_id) VALUES (1, 1)').run();
  const slice = new SliceBackend({ db: app });
  slice.provision();
  const settings = new SettingsBackend({ db: app });
  const views = createViews({ app });
  const auth = createAuth({ app });
  auth.provision();
  const ctx = {
    app, slice, settings, views, auth,
    clients: new ClientBackend({ db: app }),
  };
  const deviceMode = createDeviceMode({ dataDir: dir });
  deviceMode.set('host');
  let service = null;
  const handle = createElosDb({
    backend: () => ctx,
    lan: () => service,
    counter: () => {},
  });
  service = createLanService({
    dataDir: dir,
    deviceMode,
    getMeta: () => app.meta,
    getHandle: () => handle,
    getLicenceInfo: () => ({ activated: true, companyName: 'محل الاختبار' }),
    bind: ['127.0.0.1'],
    port: BASE + portOffset,
  });
  const started = await service.startHost();
  assert.strictEqual(started.ok, true, JSON.stringify(started));
  const ownerId = auth.createUser({ username: 'owner', password: 'owner-1234', role: 'admin', branchId: 0 }).id;
  const cashierId = auth.createUser({ username: 'cashier', password: 'cashier-1234', role: 'cashier', branchId: 2 }).id;
  const sessions = {
    owner: auth.login({ username: 'owner', password: 'owner-1234' }).sessionId,
    cashier: auth.createSession(cashierId).id,
  };
  const call = async (route, method = 'GET', body = null, sid = sessions.owner) => {
    const res = await handle({
      url: `elos-db://${route}`,
      method,
      text: async () => (body === null ? '' : JSON.stringify(body)),
      headers: new Map(sid ? [['x-session-id', sid]] : []),
    });
    return { status: res.status, body: await res.json().catch(() => null) };
  };
  return {
    dir, app, d, auth, ctx, service, handle, call, sessions, ownerId,
    port: started.port,
    async close() {
      await service.stopHost();
      try { app.close(); } catch (_e) {}
      cleanup(dir);
    },
  };
}

function clientFixture() {
  const dir = tempDir('elos-lanx-client-');
  const deviceMode = createDeviceMode({ dataDir: dir });
  const service = createLanService({
    dataDir: dir,
    deviceMode,
    getMeta: () => { throw new Error('عميل بلا ميتا مضيف'); },
    getHandle: () => { throw new Error('عميل لا يخدم محليًّا'); },
  });
  return { dir, deviceMode, service, close() { cleanup(dir); } };
}

async function pairClient(host, client, name) {
  const pin = host.service.pairingPin({ regenerate: true });
  assert.strictEqual(pin.success, true, JSON.stringify(pin));
  const out = await client.service.registerClient({
    ip: '127.0.0.1', port: host.port, pin: pin.pin, clientName: name,
  });
  assert.strictEqual(out.success, true, JSON.stringify(out));
  return out;
}

function proxyCall(client, route, { method = 'GET', body = null, sid, idem } = {}) {
  const headers = new Map();
  if (sid) headers.set('x-session-id', sid);
  if (idem) headers.set('x-elos-idempotency-key', idem);
  return client.service.client.proxy({
    url: `elos-db://${route}`,
    method,
    headers,
    text: async () => (body === null ? '' : JSON.stringify(body)),
  }).then(async (res) => ({ status: res.status, body: await res.json().catch(() => null) }));
}

test('exec-lan: مضيف+عميلان — اقتران، عمل، منع تكرار مُنطَّق، تعارض', async () => {
  const host = await hostFixture(0);
  const c1 = clientFixture();
  const c2 = clientFixture();
  try {
    await pairClient(host, c1, 'كاشير 1');
    await pairClient(host, c2, 'كاشير 2');
    assert.strictEqual(c1.deviceMode.current().mode, 'client');
    // التوكن لا يظهر في إعداد العميل المعروض
    assert.strictEqual(c1.service.getClientConfig().config.token, undefined);

    // عمل تجاري حقيقي عبر الوكيل بجلسة كاشير فرع
    const body = { name: 'عميل الشبكة', phone: '01007770001' };
    const first = await proxyCall(c1, 'clients-add', {
      method: 'POST', body, sid: host.sessions.cashier, idem: 'sale-key-1',
    });
    assert.ok(first.status < 300, JSON.stringify(first));
    const rows = () => host.d.prepare(
      "SELECT COUNT(*) AS c FROM clients WHERE phone = '01007770001'").get().c;
    assert.strictEqual(rows(), 1);

    // إعادة بنفس المفتاح/الجسم/الجهاز/الجلسة: ردّ محفوظ، لا صف ثانٍ
    const replay = await proxyCall(c1, 'clients-add', {
      method: 'POST', body, sid: host.sessions.cashier, idem: 'sale-key-1',
    });
    assert.strictEqual(replay.status, first.status);
    assert.strictEqual(rows(), 1, 'لا ازدواج عند إعادة المحاولة');

    // نفس المفتاح بجسم مختلف على نفس الجهاز: تعارض صريح
    const conflict = await proxyCall(c1, 'clients-add', {
      method: 'POST', body: { name: 'آخر', phone: '01007770002' },
      sid: host.sessions.cashier, idem: 'sale-key-1',
    });
    assert.strictEqual(conflict.status, 409);
    assert.strictEqual(conflict.body.code, 'IDEMPOTENCY_CONFLICT');

    // نفس المفتاح على جهاز ثانٍ: نطاق مختلف، تنفيذ مستقل لا قراءة ردّ الأول
    const other = await proxyCall(c2, 'clients-add', {
      method: 'POST', body: { name: 'عميل ثانٍ', phone: '01007770003' },
      sid: host.sessions.owner, idem: 'sale-key-1',
    });
    assert.ok(other.status < 300, JSON.stringify(other));

    // تعارض عمل متزامن: نفس الهاتف من العميلين — واحد ينجح وواحد يُرفض
    const race = await Promise.all([
      proxyCall(c1, 'clients-add', {
        method: 'POST', body: { name: 'سباق', phone: '01007770009' }, sid: host.sessions.cashier,
      }),
      proxyCall(c2, 'clients-add', {
        method: 'POST', body: { name: 'سباق', phone: '01007770009' }, sid: host.sessions.owner,
      }),
    ]);
    assert.strictEqual(race.filter((r) => r.status < 300).length, 1, JSON.stringify(race));
    assert.strictEqual(
      host.d.prepare("SELECT COUNT(*) AS c FROM clients WHERE phone = '01007770009'").get().c, 1);

    // قائمة الأجهزة بشكل الشاشة + تدقيق بلا أسرار
    const list = await host.call('api/network/connected-clients');
    assert.strictEqual(list.status, 200);
    assert.strictEqual(list.body.count, 2);
    assert.ok(list.body.clients.every((c) => c.machineId && c.clientName && 'online' in c));
    const audit = host.service.registry.auditLog(50);
    assert.ok(audit.some((a) => a.action === 'pair.success'));
    const auditText = JSON.stringify(audit);
    const creds = c1.service.client.load();
    assert.ok(!auditText.includes(creds.token), 'لا توكن في التدقيق');
  } finally {
    c1.close(); c2.close();
    await host.close();
  }
});

test('exec-lan: غير مصرَّح — بلا توكن/توكن خاطئ/بلا جلسة/HOST_ONLY/حظر/إلغاء', async () => {
  const host = await hostFixture(20);
  const c1 = clientFixture();
  try {
    const paired = await pairClient(host, c1, 'كاشير');
    // بلا جلسة مستخدم: جهاز مقترن وحده لا يكفي
    const noSession = await proxyCall(c1, 'clients');
    assert.strictEqual(noSession.status, 401);
    // مسار مضيف من جهاز فرعي: 403 OUT_OF_SCOPE
    const hostOnly = await proxyCall(c1, 'api/network/connected-clients', { sid: host.sessions.owner });
    assert.strictEqual(hostOnly.status, 403);
    assert.strictEqual(hostOnly.body.code, 'OUT_OF_SCOPE');
    // طلب خام بلا رؤوس جهاز
    const raw = await fetch(`http://127.0.0.1:${host.port}/lan/clients`, {
      headers: { 'x-session-id': host.sessions.owner },
    });
    assert.strictEqual(raw.status, 400);
    // health مقتضب
    const health = await (await fetch(`http://127.0.0.1:${host.port}/lan/health`)).json();
    assert.strictEqual(health.ok, true);
    assert.strictEqual(health.addresses, undefined);
    assert.strictEqual(health.port, undefined);
    // alias البائع ping/client-info
    const ping = await (await fetch(`http://127.0.0.1:${host.port}/api/network/ping`)).json();
    assert.strictEqual(ping.success, true);
    const info = await (await fetch(`http://127.0.0.1:${host.port}/api/network/client-info`)).json();
    assert.strictEqual(info.serverActivated, true);
    assert.strictEqual(info.license.maxUsers, null, 'لا عدّ مستخدمين لأي متصل');

    // حظر ثم فكّ ثم إلغاء نهائي عبر مسارات الشاشة
    const machineId = paired.deviceId;
    const renamed = await host.call('api/network/rename-client', 'POST',
      { machineId, clientName: 'كاشير الباب' });
    assert.strictEqual(renamed.body.success, true);
    assert.strictEqual(renamed.body.clients[0].clientName, 'كاشير الباب');
    await host.call('api/network/block-client', 'POST', { machineId, blocked: true });
    const blocked = await proxyCall(c1, 'clients', { sid: host.sessions.owner });
    assert.strictEqual(blocked.status, 403);
    assert.strictEqual(blocked.body.code, 'BLOCKED');
    await host.call('api/network/block-client', 'POST', { machineId, blocked: false });
    const unblocked = await proxyCall(c1, 'clients', { sid: host.sessions.owner });
    assert.ok(unblocked.status < 300, JSON.stringify(unblocked));
    await host.call('api/network/remove-client', 'POST', { machineId });
    const revoked = await proxyCall(c1, 'clients', { sid: host.sessions.owner });
    assert.strictEqual(revoked.status, 401);
    assert.strictEqual(revoked.body.code, 'REVOKED');
    // كاشير لا يدير الشبكة
    const cashierAdmin = await host.call('api/network/connected-clients', 'GET', null, host.sessions.cashier);
    assert.strictEqual(cashierAdmin.status, 403);
  } finally {
    c1.close();
    await host.close();
  }
});

test('exec-lan: PIN خاطئ لا يحرق الكل، والتوليد يُبطل السابق، وnonce لا يُحرق قبل المصادقة', async () => {
  const host = await hostFixture(40);
  try {
    const reg = host.service.ensureRegistry();
    const first = reg.createPairRequest({});
    const second = reg.createPairRequest({});
    // السابق أُبطل بالتوليد، والخاطئ يعدّ على الحيّ وحده
    const bad = reg.redeemPairRequest({ pin: '000000', name: 'x' });
    if (second.pin !== '000000') assert.strictEqual(bad.ok, false);
    const attempts = host.app.meta.prepare(
      'SELECT id, attempts, used_at FROM lan_pair_requests').all();
    const firstRow = attempts.find((r) => r.id === first.requestId);
    assert.ok(firstRow.used_at, 'الطلب السابق مبطل');
    assert.strictEqual(Number(firstRow.attempts), 0, 'لم تُحرق محاولاته');
    const good = reg.redeemPairRequest({ pin: second.pin, name: 'جهاز' });
    assert.strictEqual(good.ok, true);

    // nonce: محاولة بتوكن خاطئ لا تستهلكه، والصحيحة بعده تمرّ، ثم الإعادة تُرفض
    const guard = createLanGuard({ registry: reg });
    const nonce = crypto.randomBytes(8).toString('hex');
    const mk = (token) => new Map([
      [HEADERS.protocol, PROTOCOL],
      [HEADERS.device, good.deviceId],
      [HEADERS.token, token],
      [HEADERS.timestamp, String(Date.now())],
      [HEADERS.nonce, nonce],
      ['x-session-id', 'sid'],
    ]);
    assert.strictEqual(guard.verify(mk('f'.repeat(64)), { route: 'clients' }).code, 'BAD_TOKEN');
    assert.strictEqual(guard.verify(mk(good.token), { route: 'clients' }).ok, true,
      'الـnonce لم يُحرق قبل المصادقة');
    assert.strictEqual(guard.verify(mk(good.token), { route: 'clients' }).code, 'REPLAY');
  } finally {
    await host.close();
  }
});

test('exec-lan: اكتشاف/اختبار/تسجيل عبر مسارات elos-db، وانقطاع وإعادة تشغيل بلا ازدواج', async () => {
  const host = await hostFixture(60);
  const c1 = clientFixture();
  try {
    // test-connection من جهة العميل (خدمة محلية بلا جلسة مضيف)
    const tested = await c1.service.testConnection({ ip: '127.0.0.1', port: host.port });
    assert.strictEqual(tested.success, true, JSON.stringify(tested));
    const badTarget = await c1.service.testConnection({ ip: '8.8.8.8', port: 48572 });
    assert.strictEqual(badTarget.success, false, 'لا فحص لعنوان عام');
    // discover على واجهة loopback المحقونة
    const { discoverServers } = require('../src/net/discover');
    const found = await discoverServers({
      port: host.port, timeoutMs: 800,
      interfaces: [{ name: 'lo-test', address: '127.0.0.2' }],
    });
    assert.ok(found.servers.some((s) => s.ip === '127.0.0.1'), JSON.stringify(found));

    await pairClient(host, c1, 'كاشير');
    const body = { name: 'قبل الانقطاع', phone: '01007770021' };
    const first = await proxyCall(c1, 'clients-add', {
      method: 'POST', body, sid: host.sessions.owner, idem: 'restart-key',
    });
    assert.ok(first.status < 300, JSON.stringify(first));

    // انقطاع: إيقاف المضيف — العميل يعلن degraded/unauthorized لا نجاح
    await host.service.stopHost();
    const down = await proxyCall(c1, 'clients', { sid: host.sessions.owner });
    assert.ok(down.status >= 500, JSON.stringify(down));
    // إعادة تشغيل المضيف على نفس المنفذ/القاعدة
    const restarted = await host.service.startHost();
    assert.strictEqual(restarted.ok, true);
    // backoff العميل قد يحجب لحظة — انتظر انتهاءه
    await new Promise((r) => setTimeout(r, 1200));
    const replay = await proxyCall(c1, 'clients-add', {
      method: 'POST', body, sid: host.sessions.owner, idem: 'restart-key',
    });
    assert.strictEqual(replay.status, first.status, 'ردّ محفوظ بعد إعادة التشغيل');
    assert.strictEqual(
      host.d.prepare("SELECT COUNT(*) AS c FROM clients WHERE phone = '01007770021'").get().c,
      1, 'لا ازدواج بعد الانقطاع وإعادة التشغيل');
  } finally {
    c1.close();
    await host.close();
  }
});

test('exec-lan: استثناء المعالج يحرّر حجز التكرار، وPUT يمرّ عبر LAN', async () => {
  const { createLanServer } = require('../src/net/server');
  const { createRequestLog } = require('../src/request-log');
  const { openMeta } = require('../src/db/meta');
  const dir = tempDir('elos-lanx-exc-');
  const meta = openMeta(path.join(dir, 'elos.meta.db'));
  const requestLog = createRequestLog({ meta });
  requestLog.provision();
  let calls = 0;
  const server = createLanServer({
    bind: ['127.0.0.1'],
    port: BASE + 80,
    allowUnauthenticated: true,
    requestLog,
    handle: async (req) => {
      calls += 1;
      if (calls === 1) throw new Error('boom');
      return new Response(JSON.stringify({ ok: true, method: req.method }), {
        status: 200, headers: { 'content-type': 'application/json' },
      });
    },
  });
  try {
    const started = await server.start();
    assert.strictEqual(started.ok, true);
    const url = `http://127.0.0.1:${started.port}/lan/users/7`;
    const headers = { 'x-elos-idempotency-key': 'k1', 'content-type': 'application/json' };
    const first = await fetch(url, { method: 'PUT', headers, body: '{}' });
    assert.strictEqual(first.status, 500);
    const second = await fetch(url, { method: 'PUT', headers, body: '{}' });
    assert.strictEqual(second.status, 200, 'الحجز حُرّر فأُعيد التنفيذ لا inflight');
    assert.strictEqual((await second.json()).method, 'PUT');
  } finally {
    await server.stop();
    try { meta.close(); } catch (_e) {}
    cleanup(dir);
  }
});

test('exec-lan: جسر preload/IPC — شبكة، تحديث، كاش، حوارات، استعادة، درج، PDF، لوحة', async () => {
  const host = await hostFixture(100);
  const c1 = clientFixture();
  try {
    const { registerBridgeIpc, BRIDGE_CHANNELS } = require('../src/main/bridge-ipc');
    const ipc = fakeIpc();
    let cacheSize = 5000;
    let relaunched = false;
    registerBridgeIpc({
      ipcMain: ipc,
      lan: c1.service,
      dialog: {
        showSaveDialog: async () => ({ canceled: false, filePath: path.join(c1.dir, 'out.temo') }),
        showOpenDialog: async () => ({ canceled: true, filePaths: [] }),
      },
      getWindow: () => null,
      session: {
        getCacheSize: async () => cacheSize,
        clearCache: async () => { cacheSize = 0; },
        clearCodeCaches: async () => {},
      },
      getVersion: () => '1.0.0',
      dataDir: c1.dir,
      relaunch: () => { relaunched = true; },
      heldWarm: () => 3,
      fetchImpl: async () => ({
        ok: true,
        json: async () => ({
          latest: '1.1.0', downloadUrl: 'https://inseka.net/temo.exe', notes: 'جديد',
        }),
      }),
    });
    // حفظ إعداد بلا PIN وبلا اعتماد: رفض صريح لا نجاح صامت
    const noPin = await ipc.invoke(BRIDGE_CHANNELS.saveClientConfig,
      { mode: 'client', serverIP: '127.0.0.1', serverPort: host.port });
    assert.strictEqual(noPin.success, false);
    assert.strictEqual(noPin.code, 'PAIRING_REQUIRED');
    // بـPIN: اقتران حقيقي عبر الجسر
    const pin = host.service.pairingPin({ regenerate: true });
    const saved = await ipc.invoke(BRIDGE_CHANNELS.saveClientConfig, {
      mode: 'client', serverIP: '127.0.0.1', serverPort: host.port, pin: pin.pin,
    });
    assert.strictEqual(saved.success, true, JSON.stringify(saved));
    const state = await ipc.invoke(BRIDGE_CHANNELS.getNetworkState);
    assert.strictEqual(state.state.mode, 'client');
    const cfg = await ipc.invoke(BRIDGE_CHANNELS.getClientConfig);
    assert.strictEqual(cfg.config.serverIP, '127.0.0.1');
    assert.strictEqual(cfg.config.token, undefined);
    const checkin = await ipc.invoke(BRIDGE_CHANNELS.deviceCheckin);
    assert.strictEqual(checkin.ok, true);
    assert.strictEqual(checkin.hostReachable, true);
    const update = await ipc.invoke(BRIDGE_CHANNELS.checkAppUpdate);
    assert.strictEqual(update.updateAvailable, true);
    assert.strictEqual(update.forceUpdate, false);
    const cache = await ipc.invoke(BRIDGE_CHANNELS.clearAppCache);
    assert.deepStrictEqual(cache, { ok: true, freed: 5000 });
    const saveDialog = await ipc.invoke(BRIDGE_CHANNELS.showBackupSaveDialog);
    assert.strictEqual(saveDialog.canceled, false);
    const restoreDialog = await ipc.invoke(BRIDGE_CHANNELS.showRestoreBackupDialog);
    assert.strictEqual(restoreDialog.canceled, true);
    assert.strictEqual(relaunched, false);
    const panel = await ipc.invoke(BRIDGE_CHANNELS.panelOpen);
    assert.strictEqual(panel.ok, true);
    assert.strictEqual(panel.warmed, 3);
    const cleared = await ipc.invoke(BRIDGE_CHANNELS.clearClientConfig);
    assert.strictEqual(cleared.success, true);
    assert.strictEqual(c1.service.client.load(), null);

    // درج: بايتات ESC/POS والتحقق من المخصص
    const { drawerCommandBytes, registerPrintIpc, PRINT_CHANNELS } = require('../src/main/print');
    assert.deepStrictEqual([...drawerCommandBytes('pin2')], [0x1b, 0x70, 0, 25, 250]);
    assert.deepStrictEqual([...drawerCommandBytes('custom', '27,112,0,25,250')],
      [0x1b, 0x70, 0, 25, 250]);
    assert.throws(() => drawerCommandBytes('custom', '999'));
    // PDF: نافذة وهمية + حوار حفظ
    const printIpc = fakeIpc();
    const pdfPath = path.join(c1.dir, 'invoice.pdf');
    class FakeWindow {
      constructor() {
        this.webContents = {
          printToPDF: async () => Buffer.from('%PDF-fake'),
          getPrintersAsync: async () => [],
          setWindowOpenHandler: () => {},
          on: () => {},
          print: (_opts, cb) => cb(true, undefined),
          executeJavaScript: async () => 100,
        };
      }
      async loadFile() {}
      isDestroyed() { return false; }
      close() {}
      static fromWebContents() { return null; }
    }
    registerPrintIpc({
      ipcMain: { handle: printIpc.handle.bind(printIpc), on: () => {} },
      BrowserWindow: FakeWindow,
      app: { getPath: () => c1.dir },
      dialog: { showSaveDialog: async () => ({ canceled: false, filePath: pdfPath }) },
      settleMs: 1,
      log: { log: () => {}, warn: () => {}, error: () => {} },
    });
    const pdf = await printIpc.invoke(PRINT_CHANNELS.exportPdf,
      { html: '<p>فاتورة</p>', fileName: 'invoice.pdf' });
    assert.strictEqual(pdf.success, true, JSON.stringify(pdf));
    assert.ok(fs.readFileSync(pdfPath, 'utf8').startsWith('%PDF'));
    const drawer = await printIpc.invoke(PRINT_CHANNELS.openCashDrawer,
      { command: 'both', deviceName: 'POS-80' });
    assert.strictEqual(drawer.success, true, JSON.stringify(drawer));
    assert.strictEqual(drawer.printerName, 'POS-80');
  } finally {
    c1.close();
    await host.close();
  }
});

test('exec-lan: استعادة معلّقة — تجهيز موثّق وتطبيق عند الإقلاع مع حفظ السابق', async () => {
  const host = await hostFixture(120);
  const target = tempDir('elos-lanx-restore-');
  try {
    const archive = require('../src/main/backup-archive');
    const { stageRestore, applyPendingRestore } = require('../src/main/restore-pending');
    host.d.prepare("INSERT INTO clients (name, phone) VALUES ('عميل النسخة', '01007770031')").run();
    const file = path.join(host.dir, 'backup.temo');
    archive.writeArchive({ db: host.app.db, destPath: file, dataDir: host.dir, appVersion: '1.0.0' });
    // هدف فيه قاعدة حالية مختلفة
    fs.mkdirSync(path.join(target, 'db'), { recursive: true });
    fs.writeFileSync(path.join(target, 'db', 'elos.db'), 'current-db');
    const staged = stageRestore({ file, dataDir: target });
    assert.strictEqual(staged.success, true, JSON.stringify(staged));
    const applied = applyPendingRestore({ dataDir: target });
    assert.strictEqual(applied.applied, true, JSON.stringify(applied));
    assert.ok(fs.existsSync(path.join(applied.backupDir, 'db', 'elos.db')),
      'السابق محفوظ لا محذوف');
    assert.notStrictEqual(
      fs.readFileSync(path.join(target, 'db', 'elos.db'), 'utf8'), 'current-db');
    // ملف فاسد يُرفض عند التجهيز
    const badFile = path.join(target, 'bad.temo');
    fs.writeFileSync(badFile, 'not an archive');
    assert.strictEqual(stageRestore({ file: badFile, dataDir: target }).success, false);
  } finally {
    cleanup(target);
    await host.close();
  }
});
