'use strict';

/**
 * سيكل تسجيل الحساب — من قاعدة فارغة إلى حساب ظاهر في لوحة التحكم.
 *
 * المرجع: `D:\elos-full\db.js`
 *   3695  GET  settings/check-setup   — بوّابة الإقلاع نحو شاشة التنصيب
 *   4034  POST settings/first-setup   — إعدادات التنصيب + علامة setupCompleted
 *   4087  POST users/setup-admin      — أول مالك
 *
 * ما تحرسه هذه المجموعة — **الترتيب** لا الشكل:
 *   الشاشة تنادي setup-admin **قبل** first-setup (first-setup-screen.js:284)
 *   لأن رفع العلامة يغلق المسار على غير المصادق. فلو رُفعت العلامة أولًا،
 *   سقط إنشاء الحساب وبدت الشاشة «نجحت» بلا حساب.
 *
 * والتحقق الأخير هو المطلوب فعلًا: الحساب **يظهر** في قائمة لوحة التحكم
 * (`GET /users`) بعد الدخول، لا مجرد نجاح ردّ.
 */

const test = require('node:test');
const assert = require('node:assert');

const { AppDatabase } = require('../src/db');
const { SliceBackend } = require('../src/backend/slice');
const { SettingsBackend } = require('../src/backend/settings');
const { createViews } = require('../src/main/db-views');
const { createAuth } = require('../src/main/auth');
const { createElosDb } = require('../src/main/elos-db');
const { tempDir, dbPaths, cleanup } = require('./helpers');

/** قاعدة **فارغة تمامًا**: لا مستخدم، ولا علامة إعداد — نقطة التسجيل. */
async function fresh(fn) {
  const dir = tempDir('elos-setup-');
  const { dbPath, metaPath } = dbPaths(dir);
  const app = new AppDatabase({ dbPath, metaPath });
  app.open();
  const d = app.db;

  d.prepare("INSERT INTO branches (id, code, name, is_hq, is_active) VALUES (1,'HQ','الرئيسية',1,1)").run();
  d.prepare('UPDATE sync_control SET branch_id = 1 WHERE id = 1').run();
  d.prepare("INSERT INTO settings (branch_id, key, value, category) VALUES (0,'currency','EGP','general')").run();

  const slice = new SliceBackend({ db: app });
  slice.provision();
  const settings = new SettingsBackend({ db: app });
  const views = createViews({ app });
  const auth = createAuth({ app });
  auth.provision();

  const ctx = { app, slice, settings, views, auth };
  const handle = createElosDb({ backend: () => ctx, counter: () => {} });

  const call = async (route, method = 'GET', body = null, as = null) => {
    const res = await handle({
      url: `elos-db://${route}`,
      method,
      text: async () => (body === null ? '' : JSON.stringify(body)),
      headers: new Map(as ? [['x-session-id', as]] : []),
    });
    return { status: res.status, body: await res.json() };
  };

  try {
    return await fn({ app, d, ctx, auth, call, dir });
  } finally {
    app.close();
    cleanup(dir);
  }
}

test('t-CYC-1 من قاعدة فارغة: البوّابة تقول «لم يكتمل الإعداد»', () => fresh(async ({ call, d }) => {
  const r = await call('settings/check-setup');
  assert.strictEqual(r.status, 200, JSON.stringify(r.body));
  assert.strictEqual(r.body.setupCompleted, false);
  assert.strictEqual(r.body.redirectTo, './first-setup.html', 'الإقلاع يتوجّه إلى شاشة التسجيل');

  assert.strictEqual(d.prepare('SELECT COUNT(*) AS c FROM auth_users').get().c, 0, 'لا حساب بعد');
}));

test('t-CYC-2 السيكل كاملًا: إنشاء المالك ← الإعدادات ← الدخول ← الحساب في اللوحة', () => fresh(async ({ call, d }) => {
  // ── ١. إنشاء المالك (قبل رفع العلامة — ترتيب الشاشة) ────────────
  const admin = await call('users/setup-admin', 'POST', {
    username: 'owner', password: 'owner-1234', fullName: 'أسامة',
  });
  assert.strictEqual(admin.status, 200, JSON.stringify(admin.body));
  assert.strictEqual(admin.body.success, true);
  // 4.3.1: الردّ {success,message} فقط — لا جلسة ولا user؛ الدخول خطوة تالية.
  assert.strictEqual(admin.body.sessionId, undefined);
  assert.strictEqual(admin.body.user, undefined);
  assert.match(admin.body.message, /تم إنشاء حساب المدير/);
  const adminId = d.prepare("SELECT id FROM auth_users WHERE username = 'owner'").get().id;

  const row = d.prepare('SELECT username, full_name, is_active FROM auth_users WHERE id = ?').get(adminId);
  assert.strictEqual(row.username, 'owner');
  assert.strictEqual(row.full_name, 'أسامة');
  assert.strictEqual(row.is_active, 1);
  assert.strictEqual(d.prepare("SELECT COUNT(*) AS c FROM auth_roles WHERE name = 'admin'").get().c, 1);
  assert.strictEqual(
    d.prepare('SELECT r.name FROM auth_users u JOIN auth_roles r ON r.id = u.role_id WHERE u.id = ?')
      .get(adminId).name,
    'admin', 'الدور مدير — وإلا دخل صاحب المحل بلا صلاحيات'
  );

  // ── ٢. إعدادات التنصيب ──────────────────────────────────────────
  const setup = await call('settings/first-setup', 'POST', {
    companyName: 'متجر النور', shopPhone: '01000000000', country: 'EG', currency: 'EGP',
  });
  assert.strictEqual(setup.status, 200, JSON.stringify(setup.body));
  assert.strictEqual(setup.body.setupCompleted, true);

  assert.strictEqual(
    d.prepare("SELECT value FROM settings WHERE key = 'setupCompleted' AND branch_id = 0").get().value,
    'true'
  );
  assert.ok(d.prepare("SELECT value FROM settings WHERE key = 'setupDate' AND branch_id = 0").get().value);
  assert.strictEqual(
    d.prepare("SELECT value FROM settings WHERE key = 'companyName' AND branch_id = 0").get().value,
    'متجر النور'
  );
  assert.strictEqual(
    d.prepare('SELECT name FROM branches WHERE id = 1').get().name, 'متجر النور',
    'الفرع الرئيسي يتسمى باسم الشركة (refreshHqBranchName)'
  );
  const hq = d.prepare('SELECT * FROM branches WHERE id = 1').get();
  assert.strictEqual(hq.is_hq, 1, 'الفرع الرئيسي — وإلا فلا فرع تُسنَد إليه البيانات');
  assert.strictEqual(d.prepare('SELECT COUNT(*) AS c FROM branches').get().c, 1,
    'لا فرع ثانٍ: الموجود يُعاد تسميته، والغائب يُزرع مرة واحدة');
  assert.strictEqual(
    d.prepare('SELECT branch_id FROM sync_control WHERE id = 1').get().branch_id, 1,
    'هوية الجهاز على الفرع 1'
  );

  // ── ٣. البوّابة تنقلب ───────────────────────────────────────────
  const gate = await call('settings/check-setup');
  assert.strictEqual(gate.body.setupCompleted, true);
  assert.strictEqual(gate.body.redirectTo, null, 'لا إعادة توجيه إلى التسجيل');

  // ── ٤. الدخول بالحساب الجديد ────────────────────────────────────
  const login = await call('auth/login', 'POST', { username: 'owner', password: 'owner-1234' });
  assert.strictEqual(login.status, 200, JSON.stringify(login.body));
  assert.strictEqual(login.body.user.username, 'owner');
  assert.strictEqual(login.body.user.role, 'admin');
  assert.ok(login.body.sessionId);
  const sid = login.body.sessionId;

  // ── ٥. الحساب **يظهر** في لوحة التحكم ──────────────────────────
  const users = await call('users', 'GET', null, sid);
  assert.strictEqual(users.status, 200, JSON.stringify(users.body));
  assert.strictEqual(users.body.length, 1, 'حساب واحد — الذي أنشأناه');
  const u = users.body[0];
  assert.strictEqual(u.username, 'owner');
  assert.strictEqual(u.display_name, 'أسامة');
  assert.strictEqual(u.role, 'admin');
  assert.strictEqual(u.is_active, 1);
  assert.strictEqual(u.password_hash, undefined, 'الهاش لا يخرج في الردّ');
  assert.ok(u.last_login, 'الدخول سُجِّل على الحساب');

  // ── ٦. الحارس: لا مالك ثانٍ ────────────────────────────────────
  const again = await call('users/setup-admin', 'POST', {
    username: 'intruder', password: 'intruder-1234',
  });
  // بعد رفع العلامة خرج المسار من `PUBLIC_UNTIL_SETUP` ⇒ البوابة تطلب جلسة
  // أولًا (401)، ولو جاءت جلسة غير مدير لكان الردّ 403. المهمّ: لا حساب.
  assert.strictEqual(again.status, 401, 'بلا جلسة بعد الإعداد ⇒ 401 لا استيلاء');
  assert.strictEqual(d.prepare("SELECT COUNT(*) AS c FROM auth_users WHERE username = 'intruder'").get().c, 0);

  // المدير يعيد ضبط حساب المدير الأول نفسه (4.3.1) — لا حساب ثانٍ يُنشأ.
  const asAdmin = await call('users/setup-admin', 'POST', { username: 'intruder', password: 'x1234' }, sid);
  assert.strictEqual(asAdmin.status, 200, JSON.stringify(asAdmin.body));
  assert.strictEqual(asAdmin.body.success, true);
  assert.strictEqual(d.prepare('SELECT COUNT(*) AS c FROM auth_users').get().c, 1, 'حساب واحد فقط');
  assert.strictEqual(d.prepare('SELECT username FROM auth_users').get().username, 'intruder',
    'أُعيد ضبط الأول نفسه لا أُنشئ ثانٍ');
}));

test('t-CYC-3 المدخلات الناقصة في التسجيل تُرفض بلا حساب', () => fresh(async ({ call, d }) => {
  const noPass = await call('users/setup-admin', 'POST', { username: 'owner' });
  assert.strictEqual(noPass.status, 400);
  assert.match(noPass.body.error, /كلمة المرور/);

  const noUser = await call('users/setup-admin', 'POST', { password: 'x1234' });
  assert.strictEqual(noUser.status, 400);

  const emptySetup = await call('settings/first-setup', 'POST', {});
  assert.strictEqual(emptySetup.status, 400);
  assert.match(emptySetup.body.error, /لا توجد بيانات/);

  assert.strictEqual(d.prepare('SELECT COUNT(*) AS c FROM auth_users').get().c, 0, 'ولا حساب دخل');
  const gate = await call('settings/check-setup');
  assert.strictEqual(gate.body.setupCompleted, false, 'ولا علامة إعداد رُفعت');
}));

test('t-CYC-4 إشارتان للإكمال: وجود حساب يكفي ولو ضاعت العلامة', () => fresh(async ({ call, d }) => {
  await call('users/setup-admin', 'POST', { username: 'owner', password: 'owner-1234' });
  // علامة الإعداد لم تُرفع (تنصيب توقّف في منتصفه / استعادة نسخة قديمة).
  assert.strictEqual(
    d.prepare("SELECT value FROM settings WHERE key = 'setupCompleted'").get(), undefined
  );

  const gate = await call('settings/check-setup');
  assert.strictEqual(gate.body.setupCompleted, true,
    'قاعدة فيها مالك لا تعود إلى شاشة التسجيل — وإلا ظهرت الشاشة لمحلّ يعمل');
}));
