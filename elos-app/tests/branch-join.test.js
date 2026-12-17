'use strict';
/** ربط فرع بكود: توليد على الإدارة، معاينة بلا استهلاك، استهلاك مرة
 * واحدة على جهاز الفرع، سر مزامنة ينتقل مشفرًا، ورفض إعادة الاستخدام. */
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('node:crypto');
const { AppDatabase } = require('../src/db');
const { SettingsBackend } = require('../src/backend/settings');
const { createAuth } = require('../src/main/auth');
const { createElosDb } = require('../src/main/elos-db');
const { createHub } = require('../src/main/hub');
const { MiscOpsBackend } = require('../src/backend/misc-ops');
const { tempDir, dbPaths, cleanup } = require('./helpers');

// هب وهمي بنفس عقد الخادم: بصمة HMAC فقط، انتهاء، استهلاك ذري مرة واحدة.
function fakeHubServer() {
  const codes = new Map();
  const hash = (c) => crypto.createHmac('sha256', 'test-pepper').update(c).digest('hex');
  const fetchImpl = async (url, init) => {
    const body = JSON.parse(init.body || '{}');
    const reply = (status, obj) => ({ ok: status < 300, status, json: async () => obj });
    if (url.endsWith('/api/hub/join-code')) {
      if (!init.headers['x-licence-key']) return reply(401, { message_ar: 'غير مصرح' });
      for (const [k, v] of codes) if (v.local_branch_id === body.local_branch_id) codes.delete(k);
      codes.set(hash(body.code), { ...body, expires: Date.now() + 86400000, used: false });
      return reply(200, { expires_at: new Date(Date.now() + 86400000).toISOString() });
    }
    const row = codes.get(hash(String(body.code || '').toUpperCase().replace(/[^A-Z0-9]/g, '')));
    if (!row || row.used || row.expires < Date.now()) return reply(400, { message_ar: 'الكود غير صالح أو منتهي' });
    if (url.endsWith('/preview')) {
      return reply(200, { branch_id: row.local_branch_id, branch_name: row.branch_name, shop_name: row.shop_name });
    }
    if (url.endsWith('/redeem')) {
      row.used = true;
      return reply(200, { branch_id: row.local_branch_id, branch_name: row.branch_name, payload_ciphertext: row.payload_ciphertext });
    }
    return reply(404, {});
  };
  return { fetchImpl, codes };
}

function device(branchId, withBranch2) {
  const dir = tempDir('elos-join-');
  const { dbPath, metaPath } = dbPaths(dir);
  const app = new AppDatabase({ dbPath, metaPath }); app.open();
  const d = app.db;
  d.prepare("INSERT INTO branches (id, code, name, is_hq, is_active) VALUES (1,'HQ','الرئيسية',1,1)").run();
  if (withBranch2) d.prepare("INSERT INTO branches (id, code, name, is_hq, is_active) VALUES (2,'B2','فرع النور',0,1)").run();
  d.prepare('INSERT INTO sync_control (id, branch_id, sync_enabled, applying) VALUES (1, ?, 1, 0)').run(branchId);
  const settings = new SettingsBackend({ db: app });
  const auth = createAuth({ app }); auth.provision();
  auth.createUser({ username: 'owner', password: 'owner-1234', role: 'admin' });
  const sid = auth.login({ username: 'owner', password: 'owner-1234' }).sessionId;
  return { dir, app, d, settings, auth, sid };
}

async function fresh(fn) {
  const server = fakeHubServer();
  const hq = device(1, true);
  const branch = device(1, false); // جهاز جديد: رئيسي محليًا، بلا فرع ٢ بعد
  const mkHub = (dev) => createHub({
    backend: () => ({
      app: dev.app,
      licence: {
        baseUrl: 'https://hub.test',
        status: () => ({ licenceKey: 'TEST-KEY' }), // device-bound (exec-licence-updater)
        identity: () => ({ fingerprint: 'fp-' + dev.dir }),
      },
    }),
    dataDir: dev.dir, fetchImpl: server.fetchImpl,
  });
  const handles = {};
  for (const [name, dev] of [['hq', hq], ['branch', branch]]) {
    const ctx = { app: dev.app, settings: dev.settings, auth: dev.auth, hub: mkHub(dev), miscOps: new MiscOpsBackend({ db: dev.app, auth: dev.auth }) };
    handles[name] = createElosDb({ backend: () => ctx, counter: () => {} });
    dev.hub = ctx.hub;
  }
  const call = async (who, route, body) => {
    const dev = who === 'hq' ? hq : branch;
    const res = await handles[who]({
      url: `elos-db://${route}`, method: 'POST',
      text: async () => JSON.stringify(body || {}),
      headers: new Map([['x-session-id', dev.sid]]),
    });
    return { status: res.status, body: await res.json() };
  };
  try { return await fn({ hq, branch, call, server }); }
  finally { hq.app.close(); branch.app.close(); cleanup(hq.dir); cleanup(branch.dir); }
}

test('join-code: توليد من الإدارة ومعاينة واستهلاك مرة واحدة على جهاز الفرع', () => fresh(async ({ hq, branch, call }) => {
  const gen = await call('hq', 'branches/join-code', { branch_id: 2 });
  assert.strictEqual(gen.status, 200, JSON.stringify(gen.body));
  assert.match(gen.body.code, /^[A-Z0-9]{8}$/);
  assert.ok(gen.body.expiresAt);
  const prev = await call('branch', 'branches/join-preview', { code: gen.body.code });
  assert.strictEqual(prev.status, 200, JSON.stringify(prev.body));
  assert.strictEqual(prev.body.branchId, 2);
  assert.strictEqual(prev.body.branchName, 'فرع النور');
  assert.ok(prev.body.localData && typeof prev.body.localData.hasData === 'boolean');
  const join = await call('branch', 'branches/join-by-code', { code: gen.body.code });
  assert.strictEqual(join.status, 200, JSON.stringify(join.body));
  assert.strictEqual(join.body.requiresRestart, true);
  assert.strictEqual(branch.d.prepare('SELECT branch_id FROM sync_control WHERE id=1').get().branch_id, 2);
  assert.strictEqual(branch.d.prepare('SELECT name FROM branches WHERE id=2').get().name, 'فرع النور');
  // سر المزامنة انتقل: نفس سر الإدارة
  assert.strictEqual(branch.hub.exportRecoverySecret(), hq.hub.exportRecoverySecret());
  // إعادة الاستخدام مرفوضة
  const again = await call('branch', 'branches/join-by-code', { code: gen.body.code });
  assert.notStrictEqual(again.status, 200);
}));

test('join-code: كود جديد يلغي القديم، وغلط الكود خطأ صريح', () => fresh(async ({ call }) => {
  const first = await call('hq', 'branches/join-code', { branch_id: 2 });
  const second = await call('hq', 'branches/join-code', { branch_id: 2 });
  const stale = await call('branch', 'branches/join-preview', { code: first.body.code });
  assert.notStrictEqual(stale.status, 200);
  const ok = await call('branch', 'branches/join-preview', { code: second.body.code });
  assert.strictEqual(ok.status, 200);
  const bad = await call('branch', 'branches/join-preview', { code: 'ZZZZZZZZ' });
  assert.notStrictEqual(bad.status, 200);
  assert.ok(bad.body.error);
}));

test('join-code: التوليد من جهاز فرع مرفوض، والفرع الوهمي 404', () => fresh(async ({ branch, call }) => {
  branch.d.prepare('UPDATE sync_control SET branch_id = 2 WHERE id = 1').run();
  const r = await call('branch', 'branches/join-code', { branch_id: 2 });
  assert.strictEqual(r.status, 403);
  const missing = await call('hq', 'branches/join-code', { branch_id: 99 });
  assert.strictEqual(missing.status, 404);
}));

test('branches/join اليدوي يربط برقم فرع جديد', () => fresh(async ({ branch, call }) => {
  const r = await call('branch', 'branches/join', { branch_id: 3, name: 'فرع يدوي' });
  assert.strictEqual(r.status, 200, JSON.stringify(r.body));
  assert.strictEqual(branch.d.prepare('SELECT branch_id FROM sync_control WHERE id=1').get().branch_id, 3);
  assert.strictEqual(branch.d.prepare('SELECT name FROM branches WHERE id=3').get().name, 'فرع يدوي');
}));
