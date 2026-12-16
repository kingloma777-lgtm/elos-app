'use strict';
/** ربط الموبايل /mobile-link/* — بديل تيمو المحلي: بريد محل بنطاق الفرع،
 *  كلمة مرور scrypt لا تُعاد، QR توكن لمرة واحدة، دعوة موظف، عزل فروع. */
const test = require('node:test');
const assert = require('node:assert');
const { AppDatabase } = require('../src/db');
const { createAuth } = require('../src/main/auth');
const { createElosDb, isRegistered } = require('../src/main/elos-db');
const { isHostOnly } = require('../src/net/pairing');
const { scrubBrand } = require('../src/main/brand-scrub');
const mobileLink = require('../src/backend/mobile-link');
const { tempDir, dbPaths, cleanup } = require('./helpers');

function fixture() {
  const dir = tempDir('elos-mobile-link-');
  const app = new AppDatabase(dbPaths(dir));
  app.open();
  app.db.prepare("INSERT INTO branches (id, code, name, phone, is_hq, is_active) VALUES (1,'HQ','الرئيسي','0100',1,1),(2,'BR2','فرع2','0101',0,1)").run();
  app.db.prepare("INSERT INTO employees (id, name, phone, hire_date, status, branch_id) VALUES (10,'فني','01012345678','2026-01-01','active',1),(20,'فني فرع2','01087654321','2026-01-01','active',2)").run();
  const auth = createAuth({ app });
  auth.provision();
  auth.createUser({ username: 'owner', password: 'owner-pass-1', fullName: 'مالك', role: 'admin', branchId: 0 });
  auth.createUser({ username: 'cashier', password: 'cashier-123', fullName: 'كاشير', role: 'cashier', branchId: 0 });
  auth.createUser({ username: 'branchadmin', password: 'branch-123', fullName: 'مدير فرع', role: 'admin', branchId: 2 });
  const sessions = {
    admin: auth.login({ username: 'owner', password: 'owner-pass-1' }).sessionId,
    cashier: auth.login({ username: 'cashier', password: 'cashier-123' }).sessionId,
    branch: auth.login({ username: 'branchadmin', password: 'branch-123' }).sessionId,
  };
  let setupDone = true;
  const ctx = {
    app, auth,
    settings: { isSetupCompleted: () => setupDone },
    views: { useBranch() {}, currentBranch: () => 1 },
  };
  const handler = createElosDb({ backend: () => ctx, counter: () => {} });
  async function call(route, { method = 'POST', session, body } = {}) {
    const headers = { 'content-type': 'application/json' };
    if (session) headers['x-session-id'] = sessions[session] || session;
    const res = await handler(new Request(`elos-db://${route}`, {
      method, headers, body: method === 'GET' ? undefined : JSON.stringify(body || {}),
    }));
    return { status: res.status, json: await res.json().catch(() => null) };
  }
  return {
    dir, app, auth, sessions, call,
    setSetup(v) { setupDone = v; },
    close() { try { app.close(); } catch (_e) {} cleanup(dir); },
  };
}

test('mobile-link: كل المسارات السبعة مسجلة وHOST_ONLY', () => {
  for (const r of ['status', 'set-login', 'generate', 'legacy-credentials', 'invite', 'reset', 'link-by-code']) {
    assert.strictEqual(isRegistered(`mobile-link/${r}`), true, r);
    assert.strictEqual(isHostOnly(`mobile-link/${r}`), true, r);
  }
});

test('set-login: مدير فقط بعد الإعداد، بريد صحيح وكلمة قوية، ولا كلمة صريحة', async () => {
  const f = fixture();
  try {
    assert.strictEqual((await f.call('mobile-link/set-login', { body: { email: 'a@b.co', password: 'pass1234' } })).status, 403);
    assert.strictEqual((await f.call('mobile-link/set-login', { session: 'cashier', body: { email: 'a@b.co', password: 'pass1234' } })).status, 403);
    assert.strictEqual((await f.call('mobile-link/set-login', { session: 'admin', body: { email: 'bad', password: 'pass1234' } })).status, 400);
    assert.strictEqual((await f.call('mobile-link/set-login', { session: 'admin', body: { email: 'a@b.co', password: 'weak' } })).status, 400);
    const ok = await f.call('mobile-link/set-login', { session: 'admin', body: { email: ' Owner@Shop.Example ', password: 'pass1234' } });
    assert.strictEqual(ok.status, 200);
    assert.strictEqual(ok.json.success, true);
    assert.strictEqual(ok.json.email, 'owner@shop.example');
    assert.ok(!('password' in ok.json), 'كلمة المرور لا تُعاد');
    const rows = f.app.db.prepare("SELECT key, value FROM settings WHERE key LIKE 'mobile_link%'").all();
    assert.ok(!rows.some((r) => String(r.value).includes('pass1234')), 'لا نص صريح في القاعدة');
    assert.ok(rows.find((r) => r.key === 'mobile_link_password_hash').value.startsWith('scrypt:'));
  } finally { f.close(); }
});

test('set-login: علامة ضائعة مع مستخدمين قائمين لا تفتح الباب بلا جلسة', async () => {
  const f = fixture();
  try {
    f.setSetup(false);
    const denied = await f.call('mobile-link/set-login', { body: { email: 'first@shop.example', password: 'pass1234' } });
    assert.strictEqual(denied.status, 403);
  } finally { f.close(); }
});

test('status + عزل فروع: بريد فرع لا يظهر لفرع آخر ولا يُسرق', async () => {
  const f = fixture();
  try {
    await f.call('mobile-link/set-login', { session: 'admin', body: { email: 'hq@shop.example', password: 'pass1234' } });
    const hq = await f.call('mobile-link/status', { method: 'GET', session: 'admin' });
    assert.strictEqual(hq.json.linked, true);
    assert.strictEqual(hq.json.recoveryReady, true);
    // مدير فرع2 لا يدخل على جهاز الرئيسي أصلًا (بوابة فرع الجهاز)،
    // فعزل النطاق يُختبر على الوحدة بفاعل مربوط بفرع2.
    const brActor = { userId: 3, role: 'admin', branchId: 2 };
    const br = mobileLink.status(f.app.db, brActor);
    assert.strictEqual(br.linked, false, 'فرع2 لا يرى بريد الرئيسي');
    assert.strictEqual(br.email, null);
    const steal = mobileLink.setLogin(f.app.db, { email: 'hq@shop.example', password: 'pass1234' }, brActor);
    assert.strictEqual(steal.status, 409);
    const own = mobileLink.setLogin(f.app.db, { email: 'br2@shop.example', password: 'pass1234' }, brActor);
    assert.strictEqual(own.status, 200);
    assert.strictEqual((await f.call('mobile-link/status', { method: 'GET', session: 'admin' })).json.email, 'hq@shop.example');
  } finally { f.close(); }
});

test('generate: QR v2 بتوكن مجزّأ، وlegacy يرفض النص الصريح', async () => {
  const f = fixture();
  try {
    assert.strictEqual((await f.call('mobile-link/generate', { session: 'admin' })).status, 400);
    await f.call('mobile-link/set-login', { session: 'admin', body: { email: 'hq@shop.example', password: 'pass1234' } });
    assert.strictEqual((await f.call('mobile-link/generate', { session: 'cashier' })).status, 403);
    const gen = await f.call('mobile-link/generate', { session: 'admin' });
    assert.strictEqual(gen.status, 200);
    assert.strictEqual(gen.json.v2, true);
    const qr = JSON.parse(gen.json.qr);
    assert.strictEqual(qr.app, 'temo');
    assert.ok(qr.t && !gen.json.qr.includes('pass1234'));
    const stored = f.app.db.prepare("SELECT value FROM settings WHERE key='mobile_link_qr_token_hash'").get().value;
    assert.notStrictEqual(stored, qr.t, 'التوكن يُخزن مجزّأً');
    const legacy = await f.call('mobile-link/legacy-credentials', { session: 'admin' });
    assert.strictEqual(legacy.status, 400);
    assert.ok(!JSON.stringify(legacy.json).includes('pass1234'));
  } finally { f.close(); }
});

test('invite + link-by-code: موظف الفرع فقط، كود لمرة واحدة', async () => {
  const f = fixture();
  try {
    assert.strictEqual((await f.call('mobile-link/invite', { session: 'cashier', body: { employeeId: 10 } })).status, 403);
    assert.strictEqual((await f.call('mobile-link/invite', { session: 'admin', body: { employeeId: 20 } })).status, 404, 'موظف فرع آخر');
    const inv = await f.call('mobile-link/invite', { session: 'admin', body: { employeeId: 10 } });
    assert.strictEqual(inv.status, 200);
    assert.match(inv.json.code, /^\d{6}$/);
    assert.ok(inv.json.qr.includes('temo-invite'));
    const wrong = await f.call('mobile-link/link-by-code', { session: 'admin', body: { code: '000000' } });
    assert.strictEqual(wrong.status, 404);
    const ok = await f.call('mobile-link/link-by-code', { session: 'admin', body: { code: inv.json.code } });
    assert.strictEqual(ok.status, 200);
    assert.strictEqual(ok.json.employeeId, 10);
    assert.strictEqual((await f.call('mobile-link/link-by-code', { session: 'admin', body: { code: inv.json.code } })).status, 404, 'لمرة واحدة');
  } finally { f.close(); }
});

test('reset: مدير فقط، يمسح الربط ويبقي معرّف الجهاز', async () => {
  const f = fixture();
  try {
    await f.call('mobile-link/set-login', { session: 'admin', body: { email: 'hq@shop.example', password: 'pass1234' } });
    assert.strictEqual((await f.call('mobile-link/reset', { session: 'cashier' })).status, 403);
    assert.strictEqual((await f.call('mobile-link/reset', { session: 'admin' })).status, 200);
    const st = await f.call('mobile-link/status', { method: 'GET', session: 'admin' });
    assert.strictEqual(st.json.linked, false);
    assert.ok(f.app.db.prepare("SELECT value FROM settings WHERE key='mobile_machine_id'").get());
  } finally { f.close(); }
});

test('تحويل الهوية يضيف جلسة لطلبات ربط الموبايل', () => {
  const src = "headers: { 'Content-Type': 'application/json', 'X-Elos-Local': window.ELOS_LOCAL_TOKEN || localStorage.getItem('ELOS_LOCAL_TOKEN') || '' }";
  const out = scrubBrand(src);
  assert.ok(out.includes("'x-session-id': localStorage.getItem('sessionId')"));
});
