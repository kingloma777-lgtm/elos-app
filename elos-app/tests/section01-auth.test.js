'use strict';
/**
 * Section 01 — مصادقة: انحدار C1/C2/H3/H7 + تحقق المدخلات.
 * كل اختبار يثبت سلوكًا كان مفتوحًا: ترقية ذاتية بدور مخصّص، إعداد
 * عام بعلامة ضائعة، verify-admin بلا قفل/ربط فرع، ومسح/إعدادات
 * حساسة بيد غير أهلها.
 */
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('node:crypto');

const { AppDatabase } = require('../src/db');
const { SliceBackend } = require('../src/backend/slice');
const { SettingsBackend } = require('../src/backend/settings');
const { MiscOpsBackend } = require('../src/backend/misc-ops');
const { EmployeeBackend } = require('../src/backend/employees');
const { DrawerBackend } = require('../src/backend/drawer');
const { createViews } = require('../src/main/db-views');
const { createAuth } = require('../src/main/auth');
const { createElosDb } = require('../src/main/elos-db');
const { createPasswordReset, passwordPolicyError } = require('../src/main/password-reset');
const { tempDir, dbPaths, cleanup } = require('./helpers');

function fixture({ seedUsers = true, branches = true } = {}) {
  const dir = tempDir('elos-s01-');
  const app = new AppDatabase(dbPaths(dir));
  app.open();
  const d = app.db;
  if (branches) {
    d.prepare("INSERT INTO branches (id, code, name, is_hq, is_active) VALUES (1,'HQ','الرئيسية',1,1),(2,'BR2','فرع2',0,1),(3,'BR3','فرع3',0,1)").run();
  }
  d.prepare('INSERT OR IGNORE INTO sync_control (id, branch_id) VALUES (1, 1)').run();
  d.prepare("INSERT INTO employees (id, name, phone, hire_date, status, branch_id) VALUES (10,'موظف','0100','2026-01-01','active',1)").run();
  const slice = new SliceBackend({ db: app });
  slice.provision();
  const settings = new SettingsBackend({ db: app });
  const views = createViews({ app });
  const auth = createAuth({ app });
  auth.provision();
  const miscOps = new MiscOpsBackend({ db: app, views, auth });
  const employees = new EmployeeBackend({ db: app, views });
  const drawer = new DrawerBackend({ db: app, auth });
  const ctx = { app, slice, settings, views, auth, miscOps, employees, drawer };
  const handle = createElosDb({ backend: () => ctx, counter: () => {} });
  const call = async (route, method = 'GET', body = null, as = null) => {
    const res = await handle({
      url: `elos-db://${route}`,
      method,
      text: async () => (body === null ? '' : JSON.stringify(body)),
      headers: new Map(as ? [['x-session-id', as]] : []),
    });
    return { status: res.status, body: await res.json().catch(() => null) };
  };
  const ids = {};
  const sessions = {};
  if (seedUsers) {
    // دور مخصّص بصلاحيات مدير كاملة لكن base_role ليس admin.
    d.prepare("INSERT INTO auth_roles (name, permissions, is_system) VALUES ('userwriter', ?, 0)")
      .run(JSON.stringify(auth.roleByName('admin').permissions));
    ids.owner = auth.createUser({ username: 'owner', password: 'owner-1234', role: 'admin', branchId: 0 }).id;
    ids.branchAdmin = auth.createUser({ username: 'branchadmin', password: 'branch-1234', role: 'admin', branchId: 2 }).id;
    ids.manager = auth.createUser({ username: 'manager', password: 'manager-1234', role: 'manager', branchId: 0 }).id;
    ids.cashier = auth.createUser({ username: 'cashier', password: 'cashier-1234', role: 'cashier', branchId: 2 }).id;
    ids.otherCashier = auth.createUser({ username: 'other', password: 'other-1234', role: 'cashier', branchId: 3 }).id;
    ids.custom = auth.createUser({ username: 'custom', password: 'custom-1234', role: 'userwriter', branchId: 0 }).id;
    sessions.owner = auth.login({ username: 'owner', password: 'owner-1234' }).sessionId;
    sessions.manager = auth.login({ username: 'manager', password: 'manager-1234' }).sessionId;
    sessions.custom = auth.login({ username: 'custom', password: 'custom-1234' }).sessionId;
    // مدير الفرع يدخل من جهاز فرعه؛ هنا جلسة مباشرة لمحاكاة فاعله.
    sessions.branchAdmin = auth.createSession(ids.branchAdmin).id;
  }
  return {
    dir, app, d, auth, settings, views, miscOps, employees, drawer, call, ids, sessions,
    close() { try { app.close(); } catch (_e) {} cleanup(dir); },
  };
}

test('s01 C1: دور مخصّص users/write لا يرقّي ولا يحذف ولا يقرأ صلاحيات', async () => {
  const f = fixture();
  try {
    const put = await f.call(`users/${f.ids.custom}`, 'PUT', { role: 'admin' }, f.sessions.custom);
    assert.strictEqual(put.status, 403, JSON.stringify(put.body));
    const del = await f.call(`users/${f.ids.cashier}`, 'DELETE', null, f.sessions.custom);
    assert.strictEqual(del.status, 403);
    const perms = await f.call(`users/${f.ids.owner}/permissions`, 'GET', null, f.sessions.custom);
    assert.strictEqual(perms.status, 403);
    assert.strictEqual(f.auth.userById(f.ids.custom).base_role, 'cashier', 'لا ترقية ذاتية');
    assert.ok(f.auth.userById(f.ids.cashier), 'لا حذف');
  } finally { f.close(); }
});

test('s01 C1: manager لا يقرأ صلاحيات مستخدم، والمدير يقرأها', async () => {
  const f = fixture();
  try {
    assert.strictEqual(
      (await f.call(`users/${f.ids.cashier}/permissions`, 'GET', null, f.sessions.manager)).status, 403);
    const ok = await f.call(`users/${f.ids.cashier}/permissions`, 'GET', null, f.sessions.owner);
    assert.strictEqual(ok.status, 200, JSON.stringify(ok.body));
    assert.strictEqual(ok.body.success, true);
  } finally { f.close(); }
});

test('s01 C1: مدير مربوط بفرع لا يمسّ حساب شركة/فرع آخر ويمسّ فرعه', async () => {
  const f = fixture();
  try {
    const sid = f.sessions.branchAdmin;
    assert.strictEqual((await f.call(`users/${f.ids.owner}`, 'PUT', { display_name: 'x' }, sid)).status, 403);
    assert.strictEqual((await f.call(`users/${f.ids.otherCashier}`, 'PUT', { display_name: 'x' }, sid)).status, 403);
    assert.strictEqual((await f.call(`users/${f.ids.owner}`, 'DELETE', null, sid)).status, 403);
    assert.strictEqual((await f.call(`users/${f.ids.owner}/permissions`, 'GET', null, sid)).status, 403);
    const own = await f.call(`users/${f.ids.cashier}`, 'PUT', { display_name: 'كاشير الفرع' }, sid);
    assert.strictEqual(own.status, 200, JSON.stringify(own.body));
    assert.ok(f.auth.userById(f.ids.owner), 'حساب الشركة باقٍ');
  } finally { f.close(); }
});

test('s01 C2: علامة ضائعة + مستخدمون قائمون — first-setup وset-login ليسا عامَّين', async () => {
  const f = fixture();
  try {
    assert.strictEqual(f.settings.isSetupCompleted(), false);
    const setup = await f.call('settings/first-setup', 'POST', { companyName: 'مخترق' });
    assert.strictEqual(setup.status, 401, JSON.stringify(setup.body));
    const link = await f.call('mobile-link/set-login', 'POST',
      { email: 'evil@shop.example', password: 'pass1234' });
    assert.strictEqual(link.status, 403);
    assert.strictEqual(f.d.prepare("SELECT value FROM settings WHERE key='companyName'").get(), undefined);
    assert.strictEqual(f.d.prepare("SELECT value FROM settings WHERE key='mobile_link_email'").get(), undefined);
    // المدير بجلسة يقدر يكمل الإعداد.
    const asAdmin = await f.call('settings/first-setup', 'POST', { companyName: 'محلنا' }, f.sessions.owner);
    assert.strictEqual(asAdmin.status, 200, JSON.stringify(asAdmin.body));
  } finally { f.close(); }
});

test('s01 C2: سيكل التنصيب الحقيقي بلا جلسة ثم يُغلق الباب', async () => {
  const f = fixture({ seedUsers: false });
  try {
    const admin = await f.call('users/setup-admin', 'POST',
      { username: 'owner', password: 'owner-1234', fullName: 'المالك' });
    assert.strictEqual(admin.status, 200, JSON.stringify(admin.body));
    const setup = await f.call('settings/first-setup', 'POST',
      { companyName: 'محل جديد', country: 'EG', currency: 'ج.م' });
    assert.strictEqual(setup.status, 200, JSON.stringify(setup.body));
    const link = await f.call('mobile-link/set-login', 'POST',
      { email: 'shop@shop.example', password: 'pass1234' });
    assert.strictEqual(link.status, 200, JSON.stringify(link.body));
    // بعد الربط/إغلاق النافذة: لا إعادة بلا جلسة.
    assert.strictEqual((await f.call('settings/first-setup', 'POST', { companyName: 'x' })).status, 401);
    assert.strictEqual((await f.call('mobile-link/set-login', 'POST',
      { email: 'evil@shop.example', password: 'pass1234' })).status, 403);
  } finally { f.close(); }
});

test('s01 C2: firstSetup يرفض قيمًا فاسدة ومفاتيح حساسة بلا كتابة ولا علامة', () => {
  const f = fixture({ seedUsers: false });
  try {
    const bad = [
      { taxRate: '-5' }, { taxRate: '999' }, { country: 'XX' }, { country: 'EGYPT' },
      { companyName: { x: 1 } }, { companyName: ['x'] },
      { companyName: 'x'.repeat(50001) },
      { network_pairing_pin: '1234' }, { cashDrawerCommand: 'raw-bytes' },
      { mobile_link_email: 'a@b.co' }, { mobile_link_password_hash: 'x' },
      { syncToken: 'x' }, { license_key: 'x' },
    ];
    for (const payload of bad) {
      assert.throws(() => f.settings.firstSetup(payload, { public: true }),
        undefined, JSON.stringify(Object.keys(payload)));
    }
    assert.strictEqual(f.settings.isSetupCompleted(), false);
    assert.strictEqual(
      f.d.prepare("SELECT COUNT(*) AS c FROM settings WHERE key IN ('taxRate','network_pairing_pin','cashDrawerCommand','mobile_link_email')").get().c, 0);
  } finally { f.close(); }
});

test('s01 C2: فشل إنشاء الفرع يلغي الإعداد كله (لا علامة بلا فرع)', () => {
  const f = fixture({ seedUsers: false, branches: false });
  try {
    f.d.exec(`CREATE TRIGGER boom_branch BEFORE INSERT ON branches
      BEGIN SELECT RAISE(ABORT, 'boom'); END;`);
    assert.throws(() => f.settings.firstSetup(
      { companyName: 'محل', country: 'EG' }, { public: true }));
    assert.strictEqual(f.settings.isSetupCompleted(), false);
    assert.strictEqual(f.d.prepare("SELECT value FROM settings WHERE key='companyName'").get(), undefined);
  } finally { f.close(); }
});

test('s01 H3: verify-admin قصّ/UPPER، وmanager/معطّل/مربوط بفرع آخر مرفوضون', async () => {
  const f = fixture();
  try {
    const ok = await f.call('auth/verify-admin', 'POST',
      { username: '  OWNER ', password: '  owner-1234 ' }, f.sessions.manager);
    assert.strictEqual(ok.status, 200, JSON.stringify(ok.body));
    assert.strictEqual((await f.call('auth/verify-admin', 'POST',
      { username: 'manager', password: 'manager-1234' }, f.sessions.manager)).status, 401);
    assert.strictEqual((await f.call('auth/verify-admin', 'POST',
      { username: 'branchadmin', password: 'branch-1234' }, f.sessions.manager)).status, 401,
    'مدير فرع2 لا يعتمد من جهاز الرئيسي');
    f.d.prepare('UPDATE auth_users SET is_active = 0 WHERE id = ?').run(f.ids.owner);
    assert.strictEqual((await f.call('auth/verify-admin', 'POST',
      { username: 'owner', password: 'owner-1234' }, f.sessions.manager)).status, 401);
  } finally { f.close(); }
});

test('s01 H3: verify-admin يعدّ الفشل ويقفل الحساب ويُدقَّق', async () => {
  const f = fixture();
  try {
    const victim = f.auth.createUser(
      { username: 'victim', password: 'victim-1234', role: 'admin', branchId: 0 }).id;
    for (let i = 0; i < 5; i++) {
      const r = await f.call('auth/verify-admin', 'POST',
        { username: 'victim', password: 'wrong' }, f.sessions.manager);
      assert.ok([401, 403].includes(r.status), `محاولة ${i + 1}: ${r.status}`);
    }
    const row = f.d.prepare('SELECT failed_attempts, locked_until FROM auth_users WHERE id = ?').get(victim);
    assert.ok(row.failed_attempts >= 5);
    assert.ok(row.locked_until > Date.now(), 'قفل فعلي');
    const correct = await f.call('auth/verify-admin', 'POST',
      { username: 'victim', password: 'victim-1234' }, f.sessions.manager);
    assert.strictEqual(correct.status, 403, 'الصحيحة أثناء القفل مرفوضة');
    const audits = f.d.prepare(
      "SELECT COUNT(*) AS c FROM audit_log WHERE action IN ('ADMIN_VERIFY_FAILED','ACCOUNT_LOCKED')").get().c;
    assert.ok(audits >= 5, 'تدقيق المحاولات');
  } finally { f.close(); }
});

test('s01 H3: employees/drawer/db-views — manager وlegacy ومربوط ومقفل مرفوضون', () => {
  const f = fixture();
  try {
    assert.ok(f.employees._verifyAdmin(' OWNER ', ' owner-1234 '));
    assert.strictEqual(f.employees._verifyAdmin('manager', 'manager-1234'), null);
    assert.strictEqual(f.employees._verifyAdmin('branchadmin', 'branch-1234'), null);
    assert.strictEqual(f.drawer._adminPasswordOk('manager-1234'), false);
    assert.strictEqual(f.drawer._adminPasswordOk('branch-1234'), false);
    assert.strictEqual(f.drawer._adminPasswordOk('owner-1234'), true);
    assert.strictEqual(f.views.adminPasswordOk('manager-1234'), false);
    assert.strictEqual(f.views.adminPasswordOk('owner-1234'), true);
    // تجزئة users القديمة PBKDF2 لا تُقبل في الدرج.
    const salt = 'oldsalt';
    const hash = crypto.pbkdf2Sync('legacy-1234', salt, 10000, 64, 'sha512').toString('hex');
    f.d.prepare("INSERT INTO users (id, username, password_hash, role, is_active) VALUES (99,'legacy',?,'admin',1)")
      .run(`${salt}:${hash}`);
    assert.strictEqual(f.drawer._adminPasswordOk('legacy-1234'), false);
    // مقفل: كلمته الصحيحة لا تعتمد.
    f.d.prepare('UPDATE auth_users SET locked_until = ? WHERE id = ?')
      .run(Date.now() + 60000, f.ids.owner);
    assert.strictEqual(f.drawer._adminPasswordOk('owner-1234'), false);
    assert.strictEqual(f.views.adminPasswordOk('owner-1234'), false);
    assert.strictEqual(f.employees._verifyAdmin('owner', 'owner-1234'), null);
  } finally { f.close(); }
});

test('s01 H7: clear-all لمدير فرع 403، وGET settings يحجب الحسّاس، وstatus للمدير', async () => {
  const f = fixture();
  try {
    const clear = await f.call('clear-all-data', 'POST',
      { confirm: 'حذف جميع البيانات' }, f.sessions.branchAdmin);
    assert.strictEqual(clear.status, 403, JSON.stringify(clear.body));
    const put = (branch, key, value) => f.d.prepare(
      'INSERT INTO settings (branch_id, key, value, category) VALUES (?, ?, ?, ?)')
      .run(branch, key, value, 'general');
    put(0, 'companyName', 'محلنا');
    put(1, 'network_pairing_pin', '9876');
    put(1, 'mobile_link_email', 'shop@shop.example');
    put(0, 'license_key', 'SECRET-KEY');
    put(0, 'drawer_pin', '5555');
    const got = await f.call('settings', 'GET', null, f.sessions.manager);
    assert.strictEqual(got.status, 200, JSON.stringify(got.body));
    assert.strictEqual(got.body.companyName, 'محلنا');
    for (const k of ['network_pairing_pin', 'mobile_link_email', 'license_key', 'drawer_pin']) {
      assert.strictEqual(got.body[k], undefined, `${k} محجوب`);
    }
    const one = await f.call('settings?key=network_pairing_pin', 'GET', null, f.sessions.owner);
    assert.strictEqual(one.body.network_pairing_pin, null);
    assert.strictEqual((await f.call('mobile-link/status', 'GET', null, f.sessions.manager)).status, 403);
    assert.strictEqual((await f.call('mobile-link/status', 'GET', null, f.sessions.owner)).status, 200);
  } finally { f.close(); }
});

test('s01 validation: كلمات مرور/أسماء/موظف — قصّ ثم طول، ونوع صارم', () => {
  const f = fixture();
  try {
    assert.throws(() => f.auth.createUser({ username: 'a1', password: 123456, role: 'cashier' }));
    assert.throws(() => f.auth.createUser({ username: 'a2', password: '  ab  ', role: 'cashier' }));
    assert.throws(() => f.auth.createUser({ username: 'a3', password: 'x'.repeat(257), role: 'cashier' }));
    assert.throws(() => f.auth.createUser({ username: 'OWNER', password: 'pass1234', role: 'cashier' }),
      /موجود/, 'تكرار بحالة أحرف مختلفة');
    assert.throws(() => f.auth.createUser({ username: 'u'.repeat(65), password: 'pass1234', role: 'cashier' }));
    const badCreate = [
      { username: 'b1', password: 123456, role: 'cashier' },
      { username: 'b2', password: '  ab ', role: 'cashier' },
      { username: 'b3', password: 'x'.repeat(300), role: 'cashier' },
      { username: 'b4', password: 'pass1234', role: 'cashier', employeeId: 999 },
      { username: 'b5', password: 'pass1234', role: 'cashier', employeeId: 1.5 },
      { username: 'b6', password: 'pass1234', role: 'cashier', employeeId: '10' },
      { username: 'b7', password: 'pass1234', role: 'cashier', workBranchId: '2' },
    ];
    for (const body of badCreate) {
      assert.strictEqual(f.auth.adminCreateUser({ ...body, actor: { branchId: 0 } }).ok, false,
        JSON.stringify(body.username));
    }
    assert.strictEqual(f.auth.adminCreateUser({
      username: 'good', password: ' pass1234 ', role: 'cashier', employeeId: 10,
      workBranchId: 1, actor: { branchId: 0 },
    }).ok, true);
    assert.strictEqual(f.auth.setupAdmin({ username: 'owner', password: ' ab ' }).ok, false);
    assert.strictEqual(f.auth.setupAdmin({ username: 'owner', password: 123456 }).ok, false);
    assert.strictEqual(f.auth.adminUpdateUser(f.ids.cashier, { password: 123456 }).ok, false);
    assert.strictEqual(f.auth.adminUpdateUser(f.ids.cashier, { password: ' ab ' }).ok, false);
    assert.ok(passwordPolicyError(12345678));
    assert.ok(passwordPolicyError('  abc123  '), 'القصّ قبل قياس الطول');
    assert.strictEqual(passwordPolicyError(` abc12345${'x'.repeat(240)} `), null);
    assert.strictEqual(f.auth.resetPasswordByEmail(f.ids.owner, 12345678).ok, false);
  } finally { f.close(); }
});

test('s01 validation: viewer مبذور، وis_active/work_branch_id صارمان', () => {
  const f = fixture();
  try {
    assert.ok(f.auth.roleByName('viewer'), 'قالب viewer مبذور');
    const viewer = f.auth.createUser({ username: 'viewer1', password: 'viewer-1234', role: 'viewer' });
    assert.strictEqual(f.auth.userById(viewer.id).base_role, 'viewer');
    for (const patch of [
      { is_active: '1' }, { is_active: 2 }, { is_active: 'yes' },
      { work_branch_id: '2' }, { work_branch_id: 1.5 }, { work_branch_id: true },
      { employee_id: '10' },
    ]) {
      assert.strictEqual(f.auth.adminUpdateUser(f.ids.cashier, patch).ok, false, JSON.stringify(patch));
    }
    assert.strictEqual(f.auth.adminUpdateUser(f.ids.cashier, { is_active: false }).ok, true);
    assert.strictEqual(f.auth.adminUpdateUser(f.ids.cashier, { is_active: 1 }).ok, true);
    assert.strictEqual(f.auth.adminUpdateUser(f.ids.cashier, { work_branch_id: 1 }).ok, true);
  } finally { f.close(); }
});

test('s01: آخر مدير شركة لا يُنزَّل/يُعطَّل/يُحذف/يُربط بفرع ولو بقي مدير فرع', () => {
  const f = fixture();
  try {
    assert.strictEqual(f.auth.adminUpdateUser(f.ids.owner, { role: 'cashier' }).ok, false);
    assert.strictEqual(f.auth.adminUpdateUser(f.ids.owner, { is_active: 0 }).ok, false);
    assert.strictEqual(f.auth.adminUpdateUser(f.ids.owner, { work_branch_id: 1 }).ok, false);
    assert.strictEqual(
      f.auth.adminDeleteUser(f.ids.owner, f.ids.branchAdmin, { branchId: 0 }).ok, false);
    assert.ok(f.auth.userById(f.ids.owner));
    // بمدير شركة ثانٍ يصير التنزيل ممكنًا.
    f.auth.createUser({ username: 'owner2', password: 'owner2-1234', role: 'admin', branchId: 0 });
    assert.strictEqual(f.auth.adminUpdateUser(f.ids.owner, { role: 'cashier' }).ok, true);
  } finally { f.close(); }
});

test('s01: setupAdmin يعيد التفعيل ويفكّ القفل ويُدقَّق', () => {
  const f = fixture();
  try {
    f.d.prepare('UPDATE auth_users SET is_active = 0, failed_attempts = 5, locked_until = ? WHERE id = ?')
      .run(Date.now() + 60000, f.ids.owner);
    const r = f.auth.setupAdmin({
      username: 'owner-new', password: 'newpass123', fullName: 'المالك',
      actor: { userId: f.ids.branchAdmin, username: 'branchadmin' },
    });
    assert.strictEqual(r.ok, true, JSON.stringify(r));
    const row = f.d.prepare(
      'SELECT username, is_active, failed_attempts, locked_until FROM auth_users WHERE id = ?')
      .get(f.ids.owner);
    assert.deepStrictEqual(
      { ...row }, { username: 'owner-new', is_active: 1, failed_attempts: 0, locked_until: null });
    assert.strictEqual(f.auth.login({ username: 'owner-new', password: 'newpass123' }).ok, true);
    assert.ok(f.d.prepare("SELECT id FROM audit_log WHERE action = 'SETUP_ADMIN_RESET'").get());
  } finally { f.close(); }
});

test('s01 H4: استعادة البريد مربوطة بحساب/ترخيص الجهاز لا ببريد الموبايل', async () => {
  const f = fixture();
  try {
    const crypto = require('node:crypto');
    const { kidOf } = require('../src/backend/trust');
    const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
    const kid = kidOf(publicKey);
    const signed = (accountId, licenceId) => {
      const payload = { kind: 'password_reset', v: 1, account_id: accountId, licence_id: licenceId,
        email_hash: crypto.createHash('sha256').update('temo-pwreset-email:owner@shop.example').digest('hex'),
        request_id: 1, jti: crypto.randomBytes(16).toString('hex'),
        issued_at: new Date().toISOString(), expires_at: new Date(Date.now() + 600000).toISOString() };
      const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
      const sig = crypto.sign(null, Buffer.from(body), privateKey).toString('base64url');
      return Buffer.from(JSON.stringify({ alg: 'Ed25519', kid, payload: body, sig })).toString('base64url');
    };
    let tokenAccount = 1;
    let fetchCalls = 0;
    const fetchImpl = async () => {
      fetchCalls += 1;
      return {
        status: 200,
        headers: { get: () => null },
        text: async () => JSON.stringify({ reset_token: signed(tokenAccount, tokenAccount === 1 ? 101 : 201), expires_in: 600 }),
      };
    };
    const binding = {
      accountId: 1, licenceId: 101,
      licenceKey: 'TMO-AAAA-BBBB-CCCC-DDDD-EEEE', deviceFingerprint: 'fp-owner-device-1',
    };
    // بلا ربط ترخيص: مغلق قبل الشبكة، الكود لا يُحرق.
    const unboundSvc = createPasswordReset({
      getAuth: () => f.auth, fetchImpl, getDeviceBinding: () => null,
      trust: { get: (k) => (k === kid ? publicKey : null) },
    });
    const unbound = await unboundSvc.verify('owner@shop.example', '123456');
    assert.strictEqual(unbound.code, 'DEVICE_NOT_BOUND');
    assert.strictEqual(fetchCalls, 0);
    const svc = createPasswordReset({
      getAuth: () => f.auth, fetchImpl, getDeviceBinding: () => binding,
      trust: { get: (k) => (k === kid ? publicKey : null) },
    });
    // mobile_link_email لشخص آخر لا يغيّر شيئًا.
    f.d.prepare("INSERT INTO settings (branch_id, key, value, category) VALUES (1,'mobile_link_email','other@shop.example','mobile_link')").run();
    tokenAccount = 2;
    const other = await svc.verify('owner@shop.example', '123456');
    assert.strictEqual(other.ok, false, 'توكن حساب آخر يُرفض');
    tokenAccount = 1;
    const bound = await svc.verify(' Owner@Shop.Example ', '123456');
    assert.strictEqual(bound.ok, true, JSON.stringify(bound));
    const applied = await svc.apply({ userId: f.ids.owner, newPassword: 'newpass123' });
    assert.strictEqual(applied.ok, true, JSON.stringify(applied));
  } finally { f.close(); }
});

test('s01 F6: نطاق الفرع لكل طلب — طلبان متداخلان بفرعين لا يتشاركان', async () => {
  const f = fixture();
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  try {
    // نمط الموزّع الحالي: useBranch قبل التنفيذ، ثم await داخل المعالج.
    // بالمتغيّر العام القديم كان الأبطأ يقرأ فرع الأسرع بعد استيقاظه.
    const flow = async (branch, ms) => {
      f.views.useBranch(branch);
      await sleep(ms);
      return {
        bound: f.views.boundBranch(),
        current: f.views.branchScopes().current,
        scope: f.views.scope('x', new URL('http://x/s?branch_scope=all')),
      };
    };
    const [slow2, fast3] = await Promise.all([flow(2, 40), flow(3, 5)]);
    assert.deepStrictEqual(slow2, { bound: 2, current: 2, scope: 'x.branch_id = 2' });
    assert.deepStrictEqual(fast3, { bound: 3, current: 3, scope: 'x.branch_id = 3' });

    // runWithBranch: سياق محصور يُستعاد بعده، والتداخل الداخلي لا يسرّب.
    const nested = await f.views.runWithBranch(2, async () => {
      await sleep(5);
      const inner = await f.views.runWithBranch(3, async () => {
        await sleep(1);
        return f.views.boundBranch();
      });
      return { inner, outer: f.views.boundBranch() };
    });
    assert.deepStrictEqual(nested, { inner: 3, outer: 2 });

    // توافق المنادين المتزامنين القائمين: ضبط ثم قراءة ثم تصفير.
    f.views.useBranch(2);
    assert.strictEqual(f.views.branchScopes().current, 2);
    f.views.useBranch(0);
    assert.strictEqual(f.views.branchScopes().current, 1, 'بعد التصفير يعود لفرع الجهاز');

    // وعبر الجسر نفسه: جلستا فرعين بالتوازي، كلٌّ ترى فرعها.
    const sid3 = f.auth.createSession(f.ids.otherCashier).id;
    const [as2, as3] = await Promise.all([
      f.call('branch-scopes', 'GET', null, f.sessions.branchAdmin),
      f.call('branch-scopes', 'GET', null, sid3),
    ]);
    assert.strictEqual(as2.body.current, 2);
    assert.strictEqual(as3.body.current, 3);
  } finally {
    f.views.useBranch(0);
    f.close();
  }
});

test('s01 F8: سقف مطلق صريح في session/listSessions، وkeepalive لا يزلّق الخمول', async () => {
  const f = fixture();
  try {
    const { MAX_SESSION_AGE, SESSION_IDLE } = f.auth._consts;
    const now = Date.now();
    const row = (sid) => f.d.prepare(
      'SELECT created_at, last_seen_at, expires_at FROM auth_sessions WHERE id = ?').get(sid);

    // صفٌّ تجاوز السقف المطلق لكن expires_at في المستقبل: يُرفض ويُحذف.
    const old = f.auth.createSession(f.ids.cashier).id;
    f.d.prepare('UPDATE auth_sessions SET created_at = ?, expires_at = ? WHERE id = ?')
      .run(now - MAX_SESSION_AGE - 1000, now + SESSION_IDLE, old);
    assert.strictEqual(f.auth.session(old), null, 'السقف المطلق يرفض ولو الخمول لم ينتهِ');
    assert.strictEqual(row(old), undefined, 'ويُحذف عند القراءة');

    // وقائمة الجلسات لا تعرضه أصلًا (قبل أي قراءة تحذفه).
    const oldListed = f.auth.createSession(f.ids.otherCashier).id;
    f.d.prepare('UPDATE auth_sessions SET created_at = ?, expires_at = ? WHERE id = ?')
      .run(now - MAX_SESSION_AGE - 1000, now + SESSION_IDLE, oldListed);
    const listed = f.auth.listSessions(f.sessions.owner, { branchId: 0 });
    assert.ok(!listed.some((s) => s.userId === f.ids.otherCashier),
      'listSessions تستبعد متجاوز السقف المطلق');
    assert.ok(listed.some((s) => s.userId === f.ids.owner), 'والحيّة باقية');

    // قرب السقف: التجديد يُقصّ عنده لا يتجاوزه.
    const near = f.auth.createSession(f.ids.manager).id;
    const created = now - MAX_SESSION_AGE + 3600000;
    f.d.prepare('UPDATE auth_sessions SET created_at = ?, expires_at = ? WHERE id = ?')
      .run(created, now + SESSION_IDLE, near);
    const nearSess = f.auth.session(near);
    assert.strictEqual(nearSess.expiresAt, created + MAX_SESSION_AGE);

    // keepalive: تحقق بلا إزلاق — لا expires_at ولا last_seen_at يتغيّر.
    const sid = f.auth.createSession(f.ids.cashier).id;
    const idleExpiry = now + 30 * 60000;
    const lastSeen = now - SESSION_IDLE + 30 * 60000;
    f.d.prepare('UPDATE auth_sessions SET last_seen_at = ?, expires_at = ? WHERE id = ?')
      .run(lastSeen, idleExpiry, sid);
    const ka = await f.call('session/keepalive', 'POST', {}, sid);
    assert.strictEqual(ka.status, 200, JSON.stringify(ka.body));
    assert.strictEqual(row(sid).expires_at, idleExpiry, 'keepalive لا يمدّ الخمول');
    assert.strictEqual(row(sid).last_seen_at, lastSeen, 'ولا يدّعي نشاطًا');
    const peeked = f.auth.session(sid, { touch: false });
    assert.strictEqual(peeked.expiresAt, idleExpiry);
    assert.strictEqual(peeked.lastSeenAt, lastSeen);
    // والنشاط الحقيقي (session بلا خيار) ما زال يزلّق كما كان.
    const touched = f.auth.session(sid);
    assert.ok(touched.expiresAt > idleExpiry, 'اللمس العادي يجدّد الخمول');
  } finally { f.close(); }
});

test('s01 F9: تغيير فرع الحساب يُلغي جلساته، ونفس الفرع لا يمسّها', () => {
  const f = fixture();
  try {
    const sid = f.auth.createSession(f.ids.cashier).id; // فرع 2
    assert.ok(f.auth.session(sid));
    // نفس الفرع صراحةً: لا إلغاء.
    assert.strictEqual(
      f.auth.adminUpdateUser(f.ids.cashier, { work_branch_id: 2 }).ok, true);
    assert.ok(f.auth.session(sid), 'نفس الفرع لا يُلغي الجلسة');
    // نقل لفرع آخر: إلغاء فوري.
    assert.strictEqual(
      f.auth.adminUpdateUser(f.ids.cashier, { work_branch_id: 3 }).ok, true);
    assert.strictEqual(f.auth.session(sid), null, 'الجلسة القديمة ماتت بالنقل');
    // وفكّ الربط (إلى 0) نقلٌ أيضًا.
    const sid2 = f.auth.createSession(f.ids.cashier).id;
    assert.strictEqual(
      f.auth.adminUpdateUser(f.ids.cashier, { work_branch_id: 0 }).ok, true);
    assert.strictEqual(f.auth.session(sid2), null, 'فكّ الربط يُلغي كذلك');
    // جلسة مستخدم آخر لم تُمسّ.
    assert.ok(f.auth.session(f.sessions.owner));
  } finally { f.close(); }
});
