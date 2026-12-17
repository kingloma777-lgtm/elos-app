'use strict';

/**
 * Track A parity (auth/settings/branches recheck 2026-12-17) — D1..D5
 * + api/lock wiring. Reference shapes: ELOS 4.3.1 db.js owner-login
 * 2727, transfer-info 2466, check-user-limit 2948, network/configure
 * 3362 (deprecated, no write), lock 3611-3695, setup 23080-23135.
 * Intentional divergences asserted here: owner-login verifies the
 * local admin account (email + local password, never shop email, no
 * external success invented), needsPick only after password proof,
 * setup/create-admin keeps the userCount guard, license/transfer is
 * an honest failure (issuer-side transfer not available).
 */

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const { AppDatabase } = require('../src/db');
const { SliceBackend } = require('../src/backend/slice');
const { SettingsBackend } = require('../src/backend/settings');
const { createViews } = require('../src/main/db-views');
const { createAuth } = require('../src/main/auth');
const { createElosDb } = require('../src/main/elos-db');
const { bootDecision } = require('../src/main/licence');
const { scrubBrand } = require('../src/main/brand-scrub');
const { tempDir, dbPaths, cleanup } = require('./helpers');

async function fresh(fn, { licence = null } = {}) {
  const dir = tempDir('elos-tracka-');
  const { dbPath, metaPath } = dbPaths(dir);
  const app = new AppDatabase({ dbPath, metaPath });
  app.open();
  const d = app.db;
  d.prepare("INSERT INTO branches (id, code, name, is_hq, is_active) VALUES (1,'HQ','الرئيسية',1,1)").run();
  d.prepare("INSERT INTO branches (id, code, name, is_hq, is_active) VALUES (2,'BR2','فرع ثانٍ',0,1)").run();
  d.prepare('UPDATE sync_control SET branch_id = 1 WHERE id = 1').run();

  const slice = new SliceBackend({ db: app });
  slice.provision();
  const settings = new SettingsBackend({ db: app });
  const views = createViews({ app });
  const auth = createAuth({ app });
  auth.provision();

  const ctx = { app, slice, settings, views, auth, licence };
  const handle = createElosDb({ backend: () => ctx, counter: () => {} });
  const call = async (route, method = 'GET', body = null, as = null, extraHeaders = {}) => {
    const headers = new Map(Object.entries(extraHeaders));
    if (as) headers.set('x-session-id', as);
    const res = await handle({
      url: `elos-db://${route}`,
      method,
      text: async () => (body === null ? '' : JSON.stringify(body)),
      headers,
    });
    const text = await res.text();
    let parsed = null;
    try { parsed = JSON.parse(text); } catch (_e) { parsed = text; }
    return { status: res.status, body: parsed };
  };
  const login = async (username, password) => {
    const r = await call('login', 'POST', { username, password });
    assert.strictEqual(r.status, 200, JSON.stringify(r.body));
    return r.body.sessionId;
  };
  try {
    return await fn({ app, d, ctx, auth, call, login, dir });
  } finally {
    app.close();
    cleanup(dir);
  }
}

const licenceStub = (gate) => ({
  gate: () => gate,
  identity: () => ({ fingerprint: 'device-b', installId: 'install-b', hardware: {} }),
});

test('trackA setup: status/create-admin shapes, boundaries, second call 403', () => fresh(async ({ call, d, login }) => {
  let r = await call('setup/status');
  assert.strictEqual(r.status, 200);
  assert.deepStrictEqual(r.body, { needsSetup: true, hasUsers: false });

  r = await call('setup/create-admin', 'POST', { username: 'ab', password: 'secret1' });
  assert.strictEqual(r.status, 400);
  assert.match(r.body.error, /3 أحرف/);
  r = await call('setup/create-admin', 'POST', { username: 'admin1', password: '12345' });
  assert.strictEqual(r.status, 400);
  assert.match(r.body.error, /6 أحرف/);
  r = await call('setup/create-admin', 'POST', {});
  assert.strictEqual(r.status, 400);
  assert.strictEqual(d.prepare('SELECT COUNT(*) AS c FROM auth_users').get().c, 0);

  // Arabic username/display at the reference minimums.
  r = await call('setup/create-admin', 'POST', {
    username: 'مدير', password: 'سر-123456', display_name: 'صاحب المحل', email: 'Owner@Example.com',
  });
  assert.strictEqual(r.status, 200, JSON.stringify(r.body));
  assert.strictEqual(r.body.success, true);
  assert.strictEqual(r.body.message, 'تم إنشاء مستخدم الإدارة بنجاح');
  assert.strictEqual(r.body.user.username, 'مدير');
  assert.strictEqual(r.body.user.display_name, 'صاحب المحل');
  assert.strictEqual(r.body.user.role, 'admin');
  assert.strictEqual(
    d.prepare('SELECT owner_email FROM auth_users WHERE id = ?').get(r.body.user.id).owner_email,
    'owner@example.com', 'email stored normalized');

  r = await call('setup/status');
  assert.deepStrictEqual(r.body, { needsSetup: false, hasUsers: true });

  // Second call (double-submit after the fact) is refused, one admin only.
  r = await call('setup/create-admin', 'POST', { username: 'admin2', password: 'secret2' });
  assert.strictEqual(r.status, 403);
  assert.match(r.body.error, /تم إعداده مسبقاً/);
  assert.strictEqual(d.prepare('SELECT COUNT(*) AS c FROM auth_users').get().c, 1);

  const sid = await login('مدير', 'سر-123456');
  assert.ok(sid);
}));

test('trackA setup: concurrent create-admin creates exactly one admin', () => fresh(async ({ call, d }) => {
  const [a, b] = await Promise.all([
    call('setup/create-admin', 'POST', { username: 'first1', password: 'secret1' }),
    call('setup/create-admin', 'POST', { username: 'second1', password: 'secret2' }),
  ]);
  assert.deepStrictEqual([a.status, b.status].sort(), [200, 403]);
  assert.strictEqual(d.prepare('SELECT COUNT(*) AS c FROM auth_users').get().c, 1);
}));

test('trackA owner-login: email+local password, needsPick after proof, throttle, no shop email', () => fresh(async ({ call, d, auth }) => {
  const src = { 'x-forwarded-for': '10.9.0.1' };
  let r = await call('users/setup-admin', 'POST', {
    username: 'owner', password: 'owner-1234', fullName: 'المالك', email: 'Owner@Example.com',
  });
  assert.strictEqual(r.status, 200, JSON.stringify(r.body));

  // Missing fields: reference shape, success:false at 200.
  r = await call('auth/owner-login', 'POST', { email: 'owner@example.com' }, null, src);
  assert.strictEqual(r.status, 200);
  assert.deepStrictEqual(r.body, { success: false, error: 'البريد وكلمة المرور مطلوبين' });

  // Wrong password and unknown email are indistinguishable.
  r = await call('auth/owner-login', 'POST',
    { email: 'owner@example.com', password: 'wrong-1234' }, null, src);
  assert.strictEqual(r.body.success, false);
  assert.strictEqual(r.body.code, 'bad_credentials');
  r = await call('auth/owner-login', 'POST',
    { email: 'nobody@example.com', password: 'owner-1234' }, null, src);
  assert.strictEqual(r.body.success, false);
  assert.strictEqual(r.body.code, 'bad_credentials');

  // Shop email is never substituted for the owner email.
  d.prepare(`INSERT INTO settings (branch_id, key, value, category)
             VALUES (0, 'mobile_link_email', 'shop@example.com', 'mobile_link')`).run();
  r = await call('auth/owner-login', 'POST',
    { email: 'shop@example.com', password: 'owner-1234' }, null, src);
  assert.strictEqual(r.body.success, false, 'shop email must not open a session');

  // Valid credentials (case-insensitive email) open a real session.
  r = await call('auth/owner-login', 'POST',
    { email: 'OWNER@example.com', password: 'owner-1234' }, null, src);
  assert.strictEqual(r.status, 200, JSON.stringify(r.body));
  assert.strictEqual(r.body.success, true);
  assert.ok(r.body.sessionId);
  assert.strictEqual(r.body.user.username, 'owner');
  assert.strictEqual(r.body.user.role, 'admin');
  assert.ok(r.body.user.permissions);
  const role = await call('current-user-role', 'GET', null, r.body.sessionId);
  assert.strictEqual(role.status, 200);
  assert.strictEqual(role.body.username, 'owner');

  // Second admin, same email + same password: pick only after proof.
  const second = auth.adminCreateUser({
    username: 'owner2', password: 'owner-1234', displayName: 'مالك ثانٍ',
    role: 'admin', email: 'owner@example.com',
  });
  assert.strictEqual(second.ok, true, JSON.stringify(second));
  r = await call('auth/owner-login', 'POST',
    { email: 'owner@example.com', password: 'wrong-1234' }, null, src);
  assert.strictEqual(r.body.needsPick, undefined, 'no admin list before password proof');
  r = await call('auth/owner-login', 'POST',
    { email: 'owner@example.com', password: 'owner-1234' }, null, src);
  assert.strictEqual(r.body.success, false);
  assert.strictEqual(r.body.needsPick, true);
  assert.strictEqual(r.body.admins.length, 2);
  r = await call('auth/owner-login', 'POST',
    { email: 'owner@example.com', password: 'owner-1234', userId: 99999 }, null, src);
  assert.strictEqual(r.body.success, false);
  assert.match(r.body.error, /مش مدير نشط/);
  r = await call('auth/owner-login', 'POST',
    { email: 'owner@example.com', password: 'owner-1234', userId: second.id }, null, src);
  assert.strictEqual(r.body.success, true);
  assert.strictEqual(r.body.user.id, second.id);

  // Locked account: owner-login is the recovery path and clears the lock.
  d.prepare('UPDATE auth_users SET failed_attempts = 5, locked_until = ? WHERE username = ?')
    .run(Date.now() + 30 * 60 * 1000, 'owner');
  const locked = await call('login', 'POST', { username: 'owner', password: 'owner-1234' });
  assert.strictEqual(locked.status, 403);
  // Single-admin pick again would needPick; pick owner explicitly.
  const ownerId = d.prepare("SELECT id FROM auth_users WHERE username = 'owner'").get().id;
  r = await call('auth/owner-login', 'POST',
    { email: 'owner@example.com', password: 'owner-1234', userId: ownerId }, null, src);
  assert.strictEqual(r.body.success, true, JSON.stringify(r.body));
  const row = d.prepare('SELECT failed_attempts, locked_until FROM auth_users WHERE id = ?').get(ownerId);
  assert.strictEqual(row.failed_attempts, 0);
  assert.strictEqual(row.locked_until, null);

  // Branch-bound admin email does not open a session on another branch device.
  const bound = auth.adminCreateUser({
    username: 'branchboss', password: 'branch-1234', displayName: 'مدير فرع',
    role: 'admin', workBranchId: 2, email: 'branch@example.com',
  });
  assert.strictEqual(bound.ok, true, JSON.stringify(bound));
  r = await call('auth/owner-login', 'POST',
    { email: 'branch@example.com', password: 'branch-1234' }, null, src);
  assert.strictEqual(r.body.success, false, 'branch isolation preserved');

  // Throttle: 5 failures from one source lock that source for 15 min.
  const hot = { 'x-forwarded-for': '10.9.0.99' };
  for (let i = 0; i < 5; i += 1) {
    r = await call('auth/owner-login', 'POST',
      { email: 'owner@example.com', password: 'wrong-1234' }, null, hot);
    assert.strictEqual(r.body.success, false);
  }
  r = await call('auth/owner-login', 'POST',
    { email: 'owner@example.com', password: 'owner-1234', userId: ownerId }, null, hot);
  assert.strictEqual(r.body.success, false);
  assert.strictEqual(r.body.rateLimited, true);
  assert.match(r.body.error, /محاولات كتير/);
}));

test('trackA licence: transfer-info/check-user-limit/transfer honest shapes', async () => {
  // No licence manager at all: reference 500, not a fabricated shape.
  await fresh(async ({ call }) => {
    let r = await call('license/transfer-info');
    assert.strictEqual(r.status, 500);
    r = await call('license/check-user-limit');
    assert.strictEqual(r.status, 500);
    r = await call('license/transfer', 'POST', {});
    assert.strictEqual(r.status, 500);
  });

  const gate = { allow: false, reason: 'no-payload', payload: null };
  await fresh(async ({ call, auth }) => {
    auth.createUser({ username: 'owner', password: 'owner-1234', role: 'admin' });
    let r = await call('license/transfer-info');
    assert.strictEqual(r.status, 200);
    assert.deepStrictEqual(r.body, {
      hasMismatch: false, machineId: 'device-b',
      savedMachineId: null, customerName: null, expiryDate: null,
    });
    r = await call('license/check-user-limit');
    assert.strictEqual(r.body.allowed, false);
    assert.strictEqual(r.body.currentUsers, 1);

    // Device mismatch from a verified payload bound elsewhere.
    gate.reason = 'device-mismatch';
    gate.payload = {
      status: 'active', device_fingerprint: 'device-a',
      customer_name: 'محل النور', expires_at: '2099-01-01T00:00:00.000Z',
      max_users: 5, plan: 'annual',
    };
    r = await call('license/transfer-info');
    assert.deepStrictEqual(r.body, {
      hasMismatch: true, machineId: 'device-b', savedMachineId: 'device-a',
      customerName: 'محل النور', expiryDate: '2099-01-01',
    });

    // Valid licence under/over the user limit.
    gate.allow = true; gate.reason = 'active';
    gate.payload = { ...gate.payload, device_fingerprint: 'device-b' };
    r = await call('license/check-user-limit');
    assert.deepStrictEqual(r.body, { allowed: true, remaining: 4, currentUsers: 1 });
    gate.payload = { ...gate.payload, max_users: 1 };
    r = await call('license/check-user-limit');
    assert.strictEqual(r.body.allowed, false);
    assert.strictEqual(r.body.maxUsers, 1);
    assert.strictEqual(r.body.currentUsers, 1);
    assert.ok(r.body.error.includes('للحد الأقصى') && r.body.error.includes('1'), r.body.error);

    // Transfer itself stays honestly unavailable, in the screen shape.
    r = await call('license/transfer', 'POST', {});
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.body.success, false);
    assert.strictEqual(r.body.code, 'TRANSFER_NOT_AVAILABLE');
    assert.match(r.body.error, /دعم تيمو/);
  }, { licence: licenceStub(gate) });
});

test('trackA network/configure: deprecated reference response, writes nothing', () => fresh(async ({ call, d }) => {
  const before = d.prepare('SELECT COUNT(*) AS c FROM settings').get().c;
  const r = await call('api/network/configure', 'POST', { mode: 'server', serverIP: '10.0.0.2' });
  assert.strictEqual(r.status, 200);
  assert.deepStrictEqual(r.body, {
    success: false,
    deprecated: true,
    error: 'هذا المسار لم يعد مستخدماً. يتم حفظ إعدادات الشبكة عبر التطبيق مباشرة.',
  });
  assert.strictEqual(d.prepare('SELECT COUNT(*) AS c FROM settings').get().c, before);
}));

test('trackA locks: wired in elos-db with session/admin guards', () => fresh(async ({ call, auth, login }) => {
  auth.createUser({ username: 'owner', password: 'owner-1234', role: 'admin' });
  auth.createUser({ username: 'cashier1', password: 'cashier-1234', role: 'cashier' });
  const adminSid = await login('owner', 'owner-1234');
  const cashierSid = await login('cashier1', 'cashier-1234');

  let r = await call('api/lock/acquire', 'POST', { resourceType: 'device', resourceId: 7 });
  assert.strictEqual(r.status, 401);
  r = await call('api/lock/check?type=device&id=7');
  assert.deepStrictEqual(r.body, { locked: false });
  r = await call('api/lock/check');
  assert.strictEqual(r.status, 400);

  r = await call('api/lock/acquire', 'POST', { type: 'device', id: 7 }, adminSid);
  assert.strictEqual(r.status, 200, JSON.stringify(r.body));
  assert.strictEqual(r.body.acquired, true);
  r = await call('api/lock/check?type=device&id=7');
  assert.strictEqual(r.body.locked, true);
  assert.strictEqual(r.body.lockedBy, 'owner');

  // Another session cannot take or release it; cashier can still try
  // (no central permission resource blocks the lock surface itself).
  r = await call('api/lock/acquire', 'POST', { resourceType: 'device', resourceId: 7 }, cashierSid);
  assert.strictEqual(r.body.acquired, false);
  assert.strictEqual(r.body.lockedBy, 'owner');
  r = await call('api/lock/release', 'POST', { resourceType: 'device', resourceId: 7 }, cashierSid);
  assert.strictEqual(r.body.released, false);

  r = await call('api/lock/list', 'GET', null, cashierSid);
  assert.strictEqual(r.status, 403);
  r = await call('api/lock/list');
  assert.strictEqual(r.status, 403);
  r = await call('api/lock/list', 'GET', null, adminSid);
  assert.strictEqual(r.body.count, 1);
  assert.strictEqual(r.body.locks[0].resourceType, 'device');

  r = await call('api/lock/release', 'POST', { resourceType: 'device', resourceId: 7 }, adminSid);
  assert.strictEqual(r.body.released, true);
  r = await call('api/lock/check?type=device&id=7');
  assert.deepStrictEqual(r.body, { locked: false });
  // Idempotent release of an unlocked record, as the reference.
  r = await call('api/lock/release', 'POST', { resourceType: 'device', resourceId: 7 }, adminSid);
  assert.strictEqual(r.body.released, true);
}));

test('trackA wrong methods fall to 404, not 501', () => fresh(async ({ call, auth, login }) => {
  auth.createUser({ username: 'owner', password: 'owner-1234', role: 'admin' });
  const sid = await login('owner', 'owner-1234');
  for (const [route, method] of [
    ['auth/owner-login', 'GET'],
    ['setup/status', 'POST'],
    ['setup/create-admin', 'GET'],
    ['license/transfer-info', 'POST'],
    ['license/check-user-limit', 'POST'],
    ['license/transfer', 'GET'],
    ['api/network/configure', 'GET'],
    ['api/lock/acquire', 'GET'],
    ['api/lock/check', 'POST'],
    ['api/lock/list', 'POST'],
  ]) {
    const r = await call(route, method, method === 'GET' ? null : {}, sid);
    assert.strictEqual(r.status, 404, `${method} ${route} -> ${r.status} ${JSON.stringify(r.body)}`);
    assert.match(String(r.body.error), /Route not found/);
  }
}));

test('trackA route-reconcile sees ownerPost; transfer screen served scrubbed; boot entry', () => {
  const { build } = require('../tools/route-reconcile');
  const { rows } = build();
  const byRoute = new Map(rows.map((r) => [r.route, r]));
  assert.strictEqual(byRoute.get('auth/owner-login').registered, true,
    'ownerPost detector must see the login-screen call');
  assert.strictEqual(byRoute.get('api/network/configure').registered, true);
  assert.strictEqual(byRoute.get('license/transfer-info').registered, true);
  assert.strictEqual(byRoute.get('license/transfer').registered, true);
  for (const route of ['auth/owner-reset/request', 'auth/owner-reset/verify', 'auth/owner-reset/apply']) {
    assert.strictEqual(byRoute.get(route).reason.code, 'not-a-route', route);
  }
  assert.deepStrictEqual(
    rows.filter((r) => !r.registered && r.reason.code === 'later'), [],
    'no unimplemented renderer-called route remains');

  const transfer = fs.readFileSync(
    path.join(__dirname, '..', 'src', 'renderer', 'transfer.html'), 'utf8');
  const served = scrubBrand(transfer);
  assert.match(served, /نقل التفعيل — تيمو/);
  assert.ok(!/(?<![\w-])ELOS(?![\w-])/.test(served), 'no vendor name in served transfer screen');
  assert.ok(!served.includes('201550320914'), 'no vendor WhatsApp in served transfer screen');

  assert.strictEqual(bootDecision('enforce', { allow: false, reason: 'device-mismatch' }).entry, 'transfer');
  assert.strictEqual(bootDecision('log-only', { allow: false, reason: 'device-mismatch' }).entry, 'work');
  assert.strictEqual(bootDecision('enforce', { allow: false, reason: 'expired' }).entry, 'license');
});
