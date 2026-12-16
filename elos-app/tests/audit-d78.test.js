'use strict';
/** Audit-D78 (modules 7-8): branches/sync/hub/backup, auth/licence/reset/mobile/users. */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { AppDatabase } = require('../src/db');
const { createAuth } = require('../src/main/auth');
const { createElosDb } = require('../src/main/elos-db');
const { SettingsBackend } = require('../src/backend/settings');
const engine = require('../src/sync/engine');
const mobile = require('../src/backend/mobile-link');
const { BranchBackend, BranchRequestBackend } = require('../src/backend/branches');
const { BranchTransferBackend } = require('../src/backend/branch-transfers');
const archive = require('../src/main/backup-archive');
const schedule = require('../src/main/backup-schedule');
const { decide } = require('../src/backend/licence-client');
const { HubClient } = require('../src/main/hub-client');
const { createPasswordReset, registerPasswordResetIpc } = require('../src/main/password-reset');
const { tempDir, dbPaths, cleanup } = require('./helpers');

function freshDb(branch = 1) {
  const dir = tempDir('elos-d78-');
  const { dbPath, metaPath } = dbPaths(dir);
  const app = new AppDatabase({ dbPath, metaPath });
  app.open();
  const d = app.db;
  d.prepare("INSERT INTO branches(id,code,name,is_hq,is_active)VALUES(1,'HQ','HQ',1,1),(2,'B2','B2',0,1),(3,'B3','B3',0,1)").run();
  d.prepare('INSERT INTO sync_control(id,branch_id,sync_enabled,applying)VALUES(1,?,1,0) ON CONFLICT(id) DO UPDATE SET branch_id=excluded.branch_id,sync_enabled=1').run(branch);
  return { dir, app, d, close() { try { app.close(); } catch {} cleanup(dir); } };
}

test('d78 auth: audit has no session id; adminUpdate guards; password trim', () => {
  const f = freshDb(); const auth = createAuth({ app: f.app }); auth.provision();
  const owner = auth.adminCreateUser({ username: 'OWNER', password: 'owner1234', role: 'admin', actor: { branchId: 0 } });
  const cash = auth.adminCreateUser({ username: 'CASH', password: 'cash1234', role: 'cashier', workBranchId: 2, actor: { branchId: 0 } });
  const login = auth.login({ username: 'OWNER', password: 'owner1234' });
  const audit = f.d.prepare("SELECT details FROM audit_log WHERE action='LOGIN_SUCCESS'").get();
  assert.ok(audit && !audit.details.includes(login.sessionId));
  assert.strictEqual(auth.adminUpdateUser(owner.id, { password: 'x' }).ok, false);
  assert.strictEqual(auth.adminUpdateUser(cash.id, { work_branch_id: 999 }).ok, false);
  assert.strictEqual(auth.adminUpdateUser(owner.id, { is_active: 0 }).ok, false);
  assert.strictEqual(auth.adminUpdateUser(owner.id, { role: 'cashier' }).ok, false);
  assert.strictEqual(auth.adminUpdateUser(owner.id, { password: 'newpass123' }, { branchId: 2 }).status, 403);
  auth.adminCreateUser({ username: 'SPACE', password: '  pass1234  ', role: 'cashier', actor: { branchId: 0 } });
  assert.strictEqual(auth.login({ username: 'SPACE', password: 'pass1234' }).ok, true);
  f.close();
});

test('d78 mobile-link: invite validation/replace and code brute-force lock', () => {
  const f = freshDb(); const d = f.d;
  d.prepare("INSERT INTO employees(id,name,branch_id,status,hire_date)VALUES(11,'E1',1,'active','2026-01-01')").run();
  assert.strictEqual(mobile.setLogin(d, { email: 'a'.repeat(300) + '@b.co', password: 'pass1234' }, { branchId: 1 }).status, 400);
  mobile.setLogin(d, { email: 'a@b.co', password: 'pass1234' }, { branchId: 1 });
  assert.strictEqual(mobile.invite(d, { employeeId: 11, role: 'admin', maxDiscountPercent: 9999 }, { branchId: 1 }).status, 400);
  for (let i = 0; i < 8; i++) mobile.invite(d, { employeeId: 11, role: 'cashier', maxDiscountPercent: 10 }, { branchId: 1 });
  const invites = JSON.parse(d.prepare("SELECT value FROM settings WHERE branch_id=1 AND key='mobile_link_invites'").get().value);
  assert.strictEqual(invites.length, 1);
  let locked = 0;
  for (let i = 0; i < 8; i++) if (mobile.linkByCode(d, { code: '000000' }, { branchId: 1 }).status === 429) locked++;
  assert.ok(locked > 0);
  f.close();
});

test('d78 branches: validation, bound scope, LIKE escape, orphan delete, sync-token confirm', () => {
  const f = freshDb(1); const d = f.d; const br = new BranchBackend({ db: f.app });
  assert.throws(() => br.update({ id: 2, name: '', code: 'X'.repeat(100), is_active: 7 }, { branchId: 2 }));
  assert.throws(() => br.add({ name: 'N'.repeat(500), code: 'NEW' }, { branchId: 2 }));
  assert.throws(() => br.update({ id: 1, name: 'Hacked' }, { branchId: 2 }));
  d.prepare("INSERT INTO accessories(id,name,quantity,branch_id,warehouse_id)VALUES(50,'%secret%',5,2,NULL)").run();
  assert.strictEqual(br.search({ q: '%%' }, { role: 'cashier', branchId: 1 }).items.length, 0);
  br.setSyncToken({ token: 'a'.repeat(32) }, { branchId: 0 });
  assert.throws(() => br.setSyncToken({ token: 'b'.repeat(32) }, { branchId: 0 }));
  assert.strictEqual(br.setSyncToken({ token: 'b'.repeat(32), confirm_replace: true }, { branchId: 0 }).success, true);
  const auth = createAuth({ app: f.app }); auth.provision();
  auth.adminCreateUser({ username: 'B3U', password: 'pass1234', role: 'cashier', workBranchId: 3, actor: { branchId: 0 } });
  assert.throws(() => br.remove({ id: 3 }, { branchId: 0 }));
  f.close();
});

test('d78 branch requests/transfers: actor branch wins, integer qty, warehouse ownership', () => {
  const f = freshDb(1); const d = f.d;
  d.prepare("INSERT INTO accessories(id,name,quantity,branch_id,warehouse_id)VALUES(50,'A2',5,2,NULL)").run();
  const req = new BranchRequestBackend({ db: f.app });
  assert.throws(() => req.create({ item_type: 'accessory', item_id: 50, quantity: 1.5 }, { branchId: 3, username: 'b3' }));
  assert.strictEqual(req.create({ item_type: 'accessory', item_id: 50, quantity: 1 }, { branchId: 3, username: 'b3' }).success, true);
  assert.strictEqual(d.prepare('SELECT from_branch_id FROM branch_item_requests').get().from_branch_id, 3);
  d.prepare("INSERT INTO warehouses(id,name,type,branch_id,is_active)VALUES(901,'W1','accessories',1,1),(902,'W1b','accessories',1,1)").run();
  d.prepare("INSERT INTO accessories(id,name,quantity,branch_id,warehouse_id)VALUES(51,'A1',10,1,901)").run();
  const tr = new BranchTransferBackend({ db: f.app });
  assert.throws(() => tr.send({ from_warehouse_id: 901, to_branch_id: 2, item_type: 'accessory', item_id: 51, quantity: 1.5 }, { branchId: 1 }));
  assert.throws(() => tr.send({ from_warehouse_id: 902, to_branch_id: 2, item_type: 'accessory', item_id: 51, quantity: 1 }, { branchId: 1 }));
  assert.throws(() => tr.send({ from_warehouse_id: 901, to_branch_id: 3, item_type: 'accessory', item_id: 51, quantity: 1 }, { branchId: 2 }));
  f.close();
});

test('d78 sync apply: pk mismatch, own-branch spoof/delete, HQ policy', () => {
  const f = freshDb(1); const d = f.d;
  d.prepare("INSERT INTO devices(id,type,model,condition,status,branch_id)VALUES(1,'Apple','mine','used','in_stock',1)").run();
  let r = engine.applyRemote(d, [{ tbl: 'devices', row_id: 999999, op: 'U', data: { id: 1, type: 'Apple', model: 'PWNED', condition: 'used', status: 'in_stock', branch_id: 1 } }]);
  assert.strictEqual(r.applied, 0);
  assert.strictEqual(d.prepare('SELECT model FROM devices WHERE id=1').get().model, 'mine');
  r = engine.applyRemote(d, [{ tbl: 'devices', row_id: 1, op: 'D', data: null }]);
  assert.strictEqual(r.deleted, 0);
  r = engine.applyRemote(d, [{ tbl: 'devices', row_id: 777001, op: 'U', data: { id: 777001, type: 'X', model: 'spoof', condition: 'used', status: 'in_stock', branch_id: 1 } }]);
  assert.strictEqual(r.applied, 0);
  r = engine.applyRemote(d, [{ tbl: 'branches', row_id: 1, op: 'D', data: null }]);
  assert.strictEqual(r.deleted, 0);
  r = engine.applyRemote(d, [{ tbl: 'users', row_id: 777002, op: 'U', data: { id: 777002, username: 'evil', role: 'admin', is_active: 1, work_branch_id: 2 } }], { senderBranch: 2 });
  assert.strictEqual(r.applied, 0);
  r = engine.applyRemote(d, [{ tbl: 'devices', row_id: 777003, op: 'U', data: { id: 777003, type: 'X', model: 'ok', condition: 'used', status: 'in_stock', branch_id: 2 } }], { senderBranch: 2 });
  assert.strictEqual(r.applied, 1);
  assert.ok(engine.collectPending(d, -5).changes.length <= 5000);
  f.close();
});

test('d78 backup archive: traversal/duplicate/bad size rejected; prune safe', () => {
  const dir = tempDir('elos-d78-bk-');
  const payload = Buffer.from('evil');
  const mk = (entries) => {
    const header = { format: 1, tables: [], entries };
    const hb = Buffer.from(JSON.stringify(header));
    const len = Buffer.alloc(4); len.writeUInt32BE(hb.length);
    const file = path.join(dir, 'x.temo');
    fs.writeFileSync(file, Buffer.concat([Buffer.from('TEMOBK01'), len, hb, payload]));
    return file;
  };
  const sha = crypto.createHash('sha256').update(payload).digest('hex');
  assert.throws(() => archive.extractArchive(mk([{ name: '../escape.txt', size: 4, sha256: sha }]), path.join(dir, 'out')));
  assert.strictEqual(fs.existsSync(path.join(dir, 'escape.txt')), false);
  assert.throws(() => archive.readArchive(mk([
    { name: 'device.json', size: 2, sha256: sha }, { name: 'device.json', size: 2, sha256: sha },
  ])));
  assert.throws(() => archive.readArchive(mk([{ name: 'device.json', size: -1, sha256: sha }])));
  assert.doesNotThrow(() => archive.pruneRolling(dir, -1));
  cleanup(dir);
});

test('d78 backup schedule: corrupt/future newest does not block daily backup', () => {
  const f = freshDb();
  const dir = schedule.backupsDir(f.dir);
  fs.mkdirSync(dir, { recursive: true });
  const bad = path.join(dir, 'backup-bad.temo');
  fs.writeFileSync(bad, 'garbage');
  const future = new Date(Date.now() + 86400000);
  fs.utimesSync(bad, future, future);
  const out = schedule.runOnce({ backend: () => ({ app: f.app }), dataDir: f.dir });
  assert.strictEqual(out.created, true);
  f.close();
});

test('d78 licence decide: malformed/unknown/expired/device mismatch do not sell', () => {
  const trust = { get: () => null };
  assert.strictEqual(decide({ trust, lastGood: { status: 'active', expires_at: 'not-a-date' }, effectiveNow: Date.now() }).sell, false);
  assert.strictEqual(decide({ trust, lastGood: { status: 'weird' }, effectiveNow: Date.now() }).sell, false);
  assert.strictEqual(decide({ trust, lastGood: { status: 'expired' }, effectiveNow: Date.now() }).sell, false);
  assert.strictEqual(decide({ trust, lastGood: { status: 'active', expires_at: null, device_fingerprint: 'other' }, effectiveNow: Date.now(), fingerprint: 'mine' }).sell, false);
  assert.strictEqual(decide({ trust, lastGood: { status: 'active', expires_at: null }, effectiveNow: Date.now() }).sell, true);
});

test('d78 hub client: flush mutex, poison quarantine, limit validation', async () => {
  let calls = 0;
  const c = new HubClient({
    baseUrl: 'https://example.test', licenceKey: 'K', deviceFingerprint: 'fp',
    syncSecret: 's'.repeat(32), maxRetries: 0,
    fetchImpl: async (url, init) => {
      calls++; await new Promise((r) => setTimeout(r, 20));
      const body = JSON.parse(init.body);
      return { status: 200, text: async () => JSON.stringify({ accepted_count: body.envelopes.length }) };
    },
  });
  c.enqueueEnvelopes([{ type: 'a', payload: { n: 1 } }]);
  c.enqueueEnvelopes([{ type: 'a', payload: { n: 2 } }]);
  const [r1, r2] = await Promise.all([c.flushQueue({ batchSize: 1 }), c.flushQueue({ batchSize: 1 })]);
  assert.strictEqual(r1, r2);
  assert.strictEqual(c.queuedCount, 0);
  assert.strictEqual(calls, 2);
  const poison = new HubClient({
    baseUrl: 'https://example.test', licenceKey: 'K', deviceFingerprint: 'fp',
    syncSecret: 's'.repeat(32), maxRetries: 0,
    fetchImpl: async () => ({ status: 200, text: async () => JSON.stringify({ envelopes: [{ id: 1, seq: 1, payload: { enc: Buffer.from('garbage').toString('base64') } }], next_cursor: 1 }) }),
  });
  const pulled = await poison.pullAndApply(async () => {});
  assert.strictEqual(pulled.quarantined.length, 1);
  assert.strictEqual(poison.cursor, 1);
  await assert.rejects(() => poison.pullEnvelopes({ limit: -5 }), /limit/);
});

test('d78 password reset: verify concurrency capped; IPC guard exact', async () => {
  let calls = 0;
  const svc = createPasswordReset({
    getAuth: () => ({ resetAdmins: () => [], resetPasswordByEmail: () => ({ ok: true }) }),
    getDeviceBinding: () => ({
      accountId: 1, licenceId: 101,
      licenceKey: 'TMO-AAAA-BBBB-CCCC-DDDD-EEEE', deviceFingerprint: 'fp-owner-device-1',
    }),
    fetchImpl: async () => {
      calls++; await new Promise((r) => setTimeout(r, 20));
      return { status: 401, headers: { get: () => null }, text: async () => '{}' };
    },
  });
  await Promise.all(Array.from({ length: 20 }, () => svc.verify('a@b.co', '123456')));
  assert.strictEqual(calls, 1);
  const handlers = {};
  registerPasswordResetIpc({ handle: (n, fn) => { handlers[n] = fn; } }, svc);
  const bad = await handlers['password-reset:request'](
    { senderFrame: { url: 'app://elos/login.html.evil' } }, { email: 'a@b.co' });
  assert.strictEqual(bad.code, 'FORBIDDEN');
});

test('d78 routes: branch-sync/status and users-update are admin-only', async () => {
  const f = freshDb(1);
  const auth = createAuth({ app: f.app }); auth.provision();
  auth.createUser({ username: 'owner', password: 'owner-1234', role: 'admin' });
  auth.createUser({ username: 'cashier', password: 'cashier-1234', role: 'cashier' });
  const ctx = {
    app: f.app, settings: new SettingsBackend({ db: f.app }), auth,
    hub: { getStatus: () => ({ queued: 0, cursor: 0 }) },
  };
  const handle = createElosDb({ backend: () => ctx, counter: () => {} });
  const cashSid = auth.login({ username: 'cashier', password: 'cashier-1234' }).sessionId;
  const adminSid = auth.login({ username: 'owner', password: 'owner-1234' }).sessionId;
  const call = async (route, method, sid, body = {}) => {
    const res = await handle({
      url: `elos-db://${route}`, method,
      text: async () => JSON.stringify(body),
      headers: new Map([['x-session-id', sid]]),
    });
    return res.status;
  };
  assert.strictEqual(await call('branch-sync/status', 'GET', cashSid), 403);
  assert.strictEqual(await call('branch-sync/status', 'GET', adminSid), 200);
  assert.strictEqual(await call('users/1', 'PUT', cashSid, { password: 'hacked123' }), 403);
  f.close();
});

test('d78 fuzz: branch/request/transfer numeric edges never write partial rows', () => {
  const f = freshDb(1); const d = f.d;
  d.prepare("INSERT INTO accessories(id,name,quantity,branch_id,warehouse_id)VALUES(50,'A2',5,2,NULL)").run();
  const req = new BranchRequestBackend({ db: f.app });
  for (const q of [0, -1, 1.5, NaN, Infinity, 'x', {}, []]) {
    assert.throws(() => req.create({ item_type: 'accessory', item_id: 50, quantity: q }, { branchId: 1, username: 'u' }));
  }
  assert.strictEqual(d.prepare('SELECT COUNT(*) n FROM branch_item_requests').get().n, 0);
  f.close();
});
