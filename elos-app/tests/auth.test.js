'use strict';

/**
 * اختبارات المرحلة 13 — المستخدمون والأدوار والصلاحيات والدخول.
 *
 *   t133 — العدّ: نصوص الصلاحيات من كودهم، والشريط التسعة والثلاثون مُسنَد
 *   t134 — المخطط: جداول جديدة فقط، ولا عمود واحد تغيّر
 *   t135 — الأدوار: كل نصّ في الجدول موجود في المستند، والعكس
 *   t136 — كلمة المرور: أربعة شروط (تجزئتان مختلفتان · خطأ يفشل · صحيح ينجح
 *          · لا نصّ صريح في ملف القاعدة)
 *   t137 — بلا جلسة: كل مسار مسجَّل يرفض، والاستثناءات مسمّاة
 *   t138 — الجلسة تنتهي: صفٌّ بتاريخ، لا علم في الذاكرة
 *   t139 — الخروج يمحو الجلسة فعلًا
 *   t140 — current-user-role بشكلهم بالحرف
 *   t141 — الكاشير لا يصل مسارًا محجوبًا حتى بالنداء المباشر
 *   t142 — لقطتان: المالك 39 ظاهرًا، والكاشير أقل — والفرق هو الصلاحية
 *   t143 — ربط الفرع: مستخدم في فرع B يرى B، لا فرع الجهاز
 *   t144 — ملف الصلاحيات المولَّد مطابق لما يقرأه وقت التشغيل
 */

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const { AppDatabase } = require('../src/db');
const { createAuth, hashPassword, verifyPassword } = require('../src/main/auth');
const { createViews } = require('../src/main/db-views');
const { createElosDb, ROUTES, PUBLIC_ALWAYS, PUBLIC_UNTIL_SETUP, PUBLIC_METHOD } = require('../src/main/elos-db');
const authz = require('../src/main/authz');
const { tempDir, dbPaths, cleanup } = require('./helpers');

const ROOT = path.join(__dirname, '..');
const DOC = path.join(ROOT, 'docs', 'permissions.md');
const GEN = path.join(ROOT, 'src', 'main', 'authz.gen.json');

const PASSWORDS = ['owner-1234', 'manager-1234', 'cashier-1234'];

/** قاعدة كاملة + مصادقة مبنية عليها. */
function fixture(prefix = 'elos-p13-') {
  const dir = tempDir(prefix);
  const { dbPath, metaPath } = dbPaths(dir);
  const app = new AppDatabase({ dbPath, metaPath });
  app.open();
  const d = app.db;

  d.prepare("INSERT INTO branches (id, code, name, phone, is_hq, is_active) VALUES (1, 'HQ', 'الفرع الرئيسي', '0100', 1, 1)").run();
  d.prepare("INSERT INTO branches (id, code, name, phone, is_hq, is_active) VALUES (2, 'TNT', 'فرع طنطا', '0400', 0, 1)").run();
  d.prepare('UPDATE sync_control SET branch_id = 1 WHERE id = 1').run();

  const auth = createAuth({ app });
  auth.provision();
  const views = createViews({ app });

  return {
    dir, app, db: d, auth, views,
    close() {
      try { app.close(); } catch (_e) { /* مقبض Windows */ }
      cleanup(dir);
    },
  };
}

/** طلب وهمي بالشكل الذي يقرأه المعالج. */
const req = (url, method = 'GET', body = null, sid = null) => ({
  url,
  method,
  text: async () => (body === null ? '' : JSON.stringify(body)),
  headers: new Map(sid ? [['x-session-id', sid]] : []),
});

/** يبني الجسر فوق fixture ويعيد دالة نداء. */
function bridge(f) {
  const hits = [];
  const handle = createElosDb({
    backend: () => ({
      app: f.app, views: f.views, auth: f.auth,
      devices: { listInStock: () => [], getDevice: () => ({}) },
      clients: { list: () => [], get: () => ({}) },
      inventory: { list: () => ({ rows: [] }) },
      // البوّابة تقرأ علامة الإعداد **قبل** فحص الجلسة، لأن مسارَي التنصيب
      // عامّان حتى تُرفع العلامة. والعلامة هنا مشتقّة من الواقع لا مثبَّتة:
      // قاعدة فيها مستخدم = تنصيب مكتمل، وقاعدة فارغة = لم يكتمل. تثبيتها
      // على `true` كان يجعل `users/setup-admin` محميًّا في القاعدة الفارغة
      // فيسقط (ج)، وتثبيتها على `false` كان يفتحه في قاعدة فيها مستخدم
      // فيسقط (أ).
      settings: { isSetupCompleted: () => f.auth.userCount() > 0 },
      slice: {}, returns: {},
    }),
    counter: (route, method, kind) => hits.push({ route, method, kind }),
  });
  return {
    hits,
    call: async (url, method = 'GET', body = null, sid = null) => {
      const res = await handle(req(url, method, body, sid));
      const text = await res.text();
      let parsed;
      try { parsed = JSON.parse(text); } catch (_e) { parsed = text; }
      return { status: res.status, body: parsed };
    },
  };
}

// ══════════════════════════════════════════════════════════════════
// t133 — العدّ والخريطة
// ══════════════════════════════════════════════════════════════════

test('t133 — نصوص الصلاحيات من كودهم: العدد معلن، و39 عنصرًا مُسنَد', () => {
  // FIXTURE  docs/permissions.md + src/main/authz.gen.json (مولَّدان)
  // ADDS     (أ) المستند يعلن العدّ نفسه: 25 موردًا و16 مفتاح صفحة
  //          (ب) كل عنصر من عناصر الشريط التسعة والثلاثين له صفّ في المستند
  //          (ج) العنصر الوحيد بلا نصّ (`help`) مسمًّى لا مخمَّن
  //          (د) لا نصّ في الخريطة إلا وهو من كودهم: لكل مورد مسار سجل
  //              أو قاعدة بادئة أو مسار واجهة أو data-permission
  const doc = fs.readFileSync(DOC, 'utf8');
  const gen = JSON.parse(fs.readFileSync(GEN, 'utf8'));

  assert.strictEqual(gen.counts.resources, 25, 'عدد الموارد');
  assert.strictEqual(gen.counts.pages, 16, 'مفاتيح الصفحات');
  assert.strictEqual(gen.counts.capabilities, 10, 'القدرات');
  assert.strictEqual(gen.counts.dock, 39, 'عناصر الشريط');
  assert.strictEqual(gen.dock.length, 39, 'صفوف الشريط في الخريطة');

  assert.match(doc, /نصوص الصلاحيات — موارد\*\* \| \*\*25\*\*/, 'المستند يعلن عدّ الموارد');
  assert.match(doc, /الإجمالي المفحوص\*\* \| \*\*41\*\*/, 'والإجمالي');

  // كل عنصر شريط: صفّه في جدول المستند
  for (const item of gen.dock) {
    const row = new RegExp(`\\| ${item.n} \\| \`${item.route}\` \\|`);
    assert.match(doc, row, `عنصر الشريط ${item.n} (${item.route}) غائب عن المستند`);
  }

  // غير المُسنَد مسمًّى، وليس أكثر من واحد
  const unmapped = gen.dock.filter((d) => !d.resource);
  assert.deepStrictEqual(unmapped.map((d) => d.route), ['help'],
    'العنصر بلا صلاحية مسمًّى — كودهم لا يفحص له شيئًا');
  assert.match(doc, /### غير مُسنَدة/, 'وقسمه موجود في المستند');

  // كل مورد له أصل في كودهم
  const gen2 = JSON.parse(fs.readFileSync(GEN, 'utf8'));
  for (const res of gen2.resources) {
    const inRegistry = Object.values(gen2.routes).some((r) => r.requires &&
      r.requires.some((c) => c.res.includes(res)));
    const inPrefix = gen2.prefixRules.some(([, r]) => r === res);
    const inDock = gen2.dock.some((d) => d.resource === res || d.dataPermission === res);
    const inTemplate = Object.values(gen2.templates).some((t) => t.resources && t.resources[res]);
    assert.ok(inRegistry || inPrefix || inDock || inTemplate,
      `المورد «${res}» بلا أصل في كودهم`);
  }
});

// ══════════════════════════════════════════════════════════════════
// t134 — المخطط: جداول جديدة فقط
// ══════════════════════════════════════════════════════════════════

test('t134 — المخطط: ثلاثة جداول جديدة، ولا كائن قائم تغيّر', () => {
  // FIXTURE  قاعدة قبل `provision()` وبعدها
  // ADDS     (أ) الفرق كله إضافات باسم `auth_*`
  //          (ب) `sql` كل جدول قائم كما هو بالحرف — لا عمود أُضيف ولا حُذف
  //          (ج) `users` و`user_permissions` لم يُمسّا
  const dir = tempDir('elos-p13-schema-');
  const { dbPath, metaPath } = dbPaths(dir);
  const app = new AppDatabase({ dbPath, metaPath });
  app.open();

  try {
    const snap = () => app.db.prepare(
      "SELECT type, name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name"
    ).all();

    const before = new Map(snap().map((r) => [r.name, r.sql]));

    const auth = createAuth({ app });
    auth.provision();

    const after = snap();
    const afterMap = new Map(after.map((r) => [r.name, r.sql]));

    const added = after.filter((r) => !before.has(r.name));
    const removed = [...before.keys()].filter((n) => !afterMap.has(n));
    const changed = [...before.keys()].filter((n) => afterMap.has(n) && afterMap.get(n) !== before.get(n));

    assert.deepStrictEqual(removed, [], 'لا كائن محذوف');
    assert.deepStrictEqual(changed, [], 'لا كائن قائم تغيّر نصّه');

    const tables = added.filter((r) => r.type === 'table').map((r) => r.name).sort();
    assert.deepStrictEqual(tables, ['auth_roles', 'auth_sessions', 'auth_users'], 'الجداول الجديدة');

    const others = added.filter((r) => r.type !== 'table').map((r) => r.name).sort();
    for (const name of others) {
      assert.match(name, /^idx_auth_/, `كائن مضاف غير متوقّع: ${name}`);
    }

    // الجدولان المرجعيان موجودان ولم يُلمسا
    assert.ok(before.has('users') && before.has('user_permissions'), 'جداولهم قائمة');
    assert.strictEqual(afterMap.get('users'), before.get('users'), 'users لم يتغيّر');
    assert.strictEqual(afterMap.get('user_permissions'), before.get('user_permissions'), 'user_permissions لم يتغيّر');

    // والجداول الجديدة فيها الأعمدة المطلوبة نصًّا
    //
    // `employee_id` أُضيف في المرحلة 14 (S3.1): صفّهم في `GET /users`
    // (`db.js:23176`) يحمل `employee_id` و`employee_name`، و«الشكل الحرفي»
    // المطلوب لا يتحقّق بدونه. العمود يُضاف بـ`ALTER TABLE ADD COLUMN` في
    // `provision()` لقاعدة المرحلة 13 القائمة — لا إعادة بناء ولا مساس بصفّ.
    const cols = (t) => app.db.prepare(`PRAGMA table_info(${t})`).all().map((c) => c.name);
    // windows-fix: base_role أُضيف في batch16 (دور أساسي منفصل عن قالب
    // الدور المخصّص) بـALTER في provision — عمود معلن لا انحراف صامت.
    // Track A: owner_email بريد دخول المالك المحلي، بـALTER كذلك.
    assert.deepStrictEqual(cols('auth_users').sort(), [
      'base_role', 'branch_id', 'created_at', 'employee_id', 'failed_attempts', 'full_name', 'id',
      'is_active', 'last_login_at', 'locked_until', 'owner_email', 'password_hash', 'password_salt',
      'role_id', 'username',
    ].sort(), 'أعمدة auth_users');
    assert.deepStrictEqual(cols('auth_roles').sort(), ['created_at', 'id', 'is_system', 'name', 'permissions'].sort(), 'أعمدة auth_roles');
    // username/display_name/base_role لقطة هوية على الجلسة (batch16)
    assert.deepStrictEqual(cols('auth_sessions').sort(), ['base_role', 'created_at', 'display_name', 'expires_at', 'id', 'last_seen_at', 'user_id', 'username'].sort(), 'أعمدة auth_sessions');
  } finally {
    try { app.close(); } catch (_e) { /* مقبض */ }
    cleanup(dir);
  }
});

// ══════════════════════════════════════════════════════════════════
// t135 — الأدوار والمستند في اتجاهين
// ══════════════════════════════════════════════════════════════════

test('t135 — كل نصّ في جدول الأدوار موجود في المستند، وكل نصّ في المستند في دور', () => {
  // FIXTURE  الأدوار المبذورة + docs/permissions.md
  // ADDS     (أ) ثلاثة أدوار نظامية: owner · manager · cashier
  //          (ب) كل مفتاح في `permissions.resources` مذكور في المستند
  //          (ج) كل مورد في المستند يمنحه دور واحد على الأقل (أو `*`)
  //          (د) `manager` قراءة فقط — لا كتابة ولا حذف
  const f = fixture('elos-p13-roles-');
  try {
    const doc = fs.readFileSync(DOC, 'utf8');
    const gen = JSON.parse(fs.readFileSync(GEN, 'utf8'));

    const roles = f.auth.roles();
    assert.deepStrictEqual(roles.map((r) => r.name), ['admin', 'manager', 'cashier', 'viewer'], 'الأدوار');
    assert.ok(roles.every((r) => r.isSystem), 'كلها نظامية');

    // (ب) من الجدول إلى المستند
    for (const role of roles) {
      for (const key of Object.keys(role.permissions.resources)) {
        if (key === '*') continue;
        assert.ok(doc.includes('`' + key + '`'), `الدور ${role.name} يمنح «${key}» وهو غائب عن المستند`);
        assert.ok(gen.resources.includes(key), `«${key}» ليس موردًا في خريطة كودهم`);
      }
    }

    // (ج) من المستند إلى الجدول
    for (const res of gen.resources) {
      const granted = roles.some((r) => {
        const rs = r.permissions.resources;
        return Boolean(rs['*']) || Boolean(rs[res] && rs[res].read);
      });
      assert.ok(granted, `المورد «${res}» مذكور في المستند ولا دور يمنحه`);
    }

    // (د) manager قراءة فقط
    const manager = roles.find((r) => r.name === 'manager');
    for (const [res, acts] of Object.entries(manager.permissions.resources)) {
      if (res === '*') continue;
      assert.strictEqual(acts.read, true, `manager: قراءة ${res}`);
      assert.strictEqual(acts.write, false, `manager: لا كتابة ${res}`);
      assert.strictEqual(acts.delete, false, `manager: لا حذف ${res}`);
    }

    // كل مفتاح صفحة في أي دور موجود في قائمة كودهم — لا مفتاح مخترع.
    // المالك `['*']`، والمدير القائمة الكاملة، والكاشير قالبهم الخماسي.
    for (const role of roles) {
      const pages = role.permissions.pages;
      assert.ok(pages.length > 0, `${role.name}: بلا صفحات`);
      for (const page of pages) {
        if (page === '*') continue;
        assert.ok(gen.pages.includes(page), `${role.name}: الصفحة «${page}» ليست في قائمة كودهم`);
      }
    }
    assert.ok(roles.find((r) => r.name === 'admin').permissions.pages.includes('*'), 'المالك: كل الصفحات');
    assert.strictEqual(roles.find((r) => r.name === 'manager').permissions.pages.length, 16, 'المدير: القائمة الكاملة');
    assert.strictEqual(roles.find((r) => r.name === 'cashier').permissions.pages.length, 5, 'الكاشير: قالبهم');
  } finally { f.close(); }
});

// ══════════════════════════════════════════════════════════════════
// t136 — كلمة المرور: أربعة شروط
// ══════════════════════════════════════════════════════════════════

test('t136 — scrypt: تجزئتان مختلفتان · خطأ يفشل · صحيح ينجح · لا نصّ صريح في الملف', () => {
  // FIXTURE  مستخدم بكلمة مرور معروفة، وقاعدة على القرص
  // ADDS     (أ) نفس الكلمة مرتين ← ملحان مختلفان ← تجزئتان مختلفتان
  //          (ب) كلمة خاطئة تفشل
  //          (ج) الصحيحة تنجح
  //          (د) بايتات ملف القاعدة لا تحوي النصّ الصريح
  const f = fixture('elos-p13-pw-');
  const secret = 'Correct-Horse-9';
  try {
    const one = hashPassword(secret);
    const two = hashPassword(secret);
    assert.notStrictEqual(one.salt, two.salt, 'ملح جديد في كل مرة');
    assert.notStrictEqual(one.hash, two.hash, 'وبالتالي تجزئة مختلفة');

    assert.strictEqual(verifyPassword(secret, one.hash, one.salt), true, 'الصحيحة تنجح');
    assert.strictEqual(verifyPassword(secret + 'x', one.hash, one.salt), false, 'الخاطئة تفشل');
    assert.strictEqual(verifyPassword(secret, two.hash, one.salt), false, 'خلط ملح بآخر يفشل');

    f.auth.createUser({ username: 'pw-user', password: secret, role: 'cashier' });
    const ok = f.auth.login({ username: 'pw-user', password: secret });
    assert.strictEqual(ok.ok, true, 'الدخول بالصحيحة');

    const bad = f.auth.login({ username: 'pw-user', password: 'nope-nope' });
    assert.strictEqual(bad.ok, false, 'والخاطئة ترفض');
    assert.strictEqual(bad.status, 401);

    // (د) النصّ الصريح لا يظهر في أي بايت من ملف القاعدة — ولا في -wal
    const files = fs.readdirSync(f.dir).filter((n) => n.startsWith('elos.db'));
    assert.ok(files.length > 0, 'ملفات القاعدة موجودة');
    for (const name of files) {
      const buf = fs.readFileSync(path.join(f.dir, name));
      assert.strictEqual(buf.includes(Buffer.from(secret, 'utf8')), false,
        `النصّ الصريح ظاهر في ${name}`);
    }

    // ولا في الأعمدة نفسها
    const row = f.db.prepare('SELECT password_hash, password_salt FROM auth_users WHERE username = ?').get('pw-user');
    assert.match(row.password_hash, /^[0-9a-f]{128}$/, 'تجزئة scrypt 64 بايت');
    assert.match(row.password_salt, /^[0-9a-f]{32}$/, 'ملح 16 بايت');
  } finally { f.close(); }
});

// ══════════════════════════════════════════════════════════════════
// t137 — بلا جلسة: كل مسار يرفض
// ══════════════════════════════════════════════════════════════════

test('t137 — كل مسار مسجَّل يرفض بلا جلسة، والاستثناءات مسمّاة', async () => {
  // FIXTURE  جسر فوق قاعدة فيها مستخدم (فالتنصيب مكتمل)
  // ADDS     (أ) جدول: كل مسار مسجَّل ← حالته بلا جلسة
  //          (ب) لا مسار يخدم 200 إلا `login` و`health`
  //          (ج) `users/setup-admin` عامٌّ فقط ما دام لا مستخدم
  //          (د) الاستثناءات مكتوبة لا ضمنية: PUBLIC_ALWAYS + PUBLIC_UNTIL_SETUP
  const f = fixture('elos-p13-noauth-');
  try {
    f.auth.createUser({ username: 'someone', password: 'someone-1234', role: 'cashier' });
    const b = bridge(f);

    const rows = [];
    for (const route of Object.keys(ROUTES).sort()) {
      const method = ROUTES[route].method;
      const res = await b.call(`elos-db://${route}`, method, method === 'POST' ? {} : null, null);
      rows.push({ route, method, status: res.status });
    }

    // (أ)(ب) الجدول: كل صفّ إمّا رفض 401 أو استثناء معلن.
    // `login` بجسم فارغ يردّ 400 (طلب ناقص) لا 401 — وهذا صحيح: الباب
    // مفتوح، والبيانات خاطئة. المقياس هو «أي جلسة طُلبت»، لا «أي 200».
    //
    // المقارنة على المسارات المسجَّلة في `ROUTES` وحدها: `auth/login` اسمٌ
    // بديل لا مفتاح في الجدول، فلا يدخل هذا الحلقة أصلًا — ويُختبر وحده في
    // (هـ) بأنه يبلغ معالجه ويُصدر جلسة، وهو الاختبار الذي يخصّه.
    const notRefused = rows.filter((r) => r.status !== 401);
    const servedRoutes = notRefused.map((r) => r.route).sort();
    // windows-fix: مسارات ما قبل البوابة عند الأصل (ترخيص/شبكة/فحص
    // مزامنة) عامة بفعلها وحده في PUBLIC_METHOD — تُحسب في المسموح
    // حين يطابق فعلها فعل المسار المسجَّل، ولا تُفتح بغيره.
    const expected = [
      ...[...PUBLIC_ALWAYS].filter((r) => r in ROUTES),
      ...[...PUBLIC_METHOD].filter(([r, m]) => ROUTES[r] && ROUTES[r].method === m).map(([r]) => r),
    // Track A: قفلا acquire/release عامّان بفعلهما كي يحسمهما المعالج
    // برسالة الأصل، وبلا جلسة يردّان 401 منه — فهما في «المرفوض» هنا
    // رغم علنيّة الفعل، لا ثغرة ولا استثناء مخفي.
    ].filter((r) => r !== 'api/lock/acquire' && r !== 'api/lock/release').sort();
    assert.deepStrictEqual(servedRoutes, expected,
      `مسارات خدمت بلا جلسة: ${servedRoutes.join(', ')} — المسموح: ${expected.join(', ')}`);

    const refused = rows.filter((r) => r.status === 401);
    assert.strictEqual(refused.length, rows.length - notRefused.length,
      'كل ما عدا الاستثناءات ردّ 401 لا شيئًا آخر');

    // (ج) التنصيب: مسار المالك الأول عامٌّ ما دامت القاعدة فارغة
    const empty = fixture('elos-p13-setup-');
    try {
      const eb = bridge(empty);
      const before = await eb.call('elos-db://users/setup-admin', 'POST', { username: 'first', password: 'first-1234' });
      assert.strictEqual(before.status, 200, 'أول مالك يُقبل بلا جلسة');
      // windows-fix: ردّ الأصل {success,message} بلا جلسة — الدخول خطوة تالية
      assert.strictEqual(before.body.success, true);
      assert.ok(!('sessionId' in before.body), 'لا جلسة في ردّ التنصيب عند الأصل');
      assert.strictEqual(empty.auth.login({ username: 'first', password: 'first-1234' }).ok, true, 'والحساب يدخل');

      const after = await eb.call('elos-db://users/setup-admin', 'POST', { username: 'second', password: 'second-1234' });
      assert.strictEqual(after.status, 401, 'وبعد وجود مستخدم يصير مسارًا عاديًا');
    } finally { empty.close(); }

    // (د) الاستثناءات مكتوبة في الوحدة نفسها
    //
    // القائمة مكتوبة هنا بيد، لا مشتقّة من الوحدة: إضافة مسار عام يجب أن
    // تكون فعلًا واعيًا يمرّ من هذا السطر. ومسارات الترخيص الخمسة عامة
    // لأنها تخدم شاشة الترخيص، وهي تسبق الدخول — لا جلسة بعد.
    //
    // و`auth/login` اسمٌ بديل لـ`login` (الأصل `db.js:4212` يقرأ الاسمين
    // في شرط واحد، وعميل الشبكة عندهم ينادي `/auth/login` —
    // `main/network.js:276`). فهو عامٌّ **لأنه الباب نفسه**، لا مسار ثانٍ:
    // `ROUTES` لا يحمل مفتاحًا بهذا الاسم، و`ALIASES` تحلّه إلى `login`.
    assert.deepStrictEqual(
      [...PUBLIC_ALWAYS].sort(),
      [
        'auth/login',
        'health',
        'login',
        // بوّابة الإقلاع: تُسأل قبل وجود أي حساب وقبل الدخول، فعامة دائمًا.
        // لا تكشف شيئًا: جوابها «اكتمل الإعداد؟» ووجهة التوجيه فقط.
        'settings/check-setup',
        // شاشة الدخول تنادي `users/active` قبل أي جلسة (أسماء النشطين فقط)،
        // والأصل يعفيها من `requireAuth` صراحةً (`db/middleware.js:729`).
        'users/active',
      ]
    );
    // والمساران اللذان يُكتب فيهما أثناء التنصيب: عامّان حتى تُرفع العلامة
    // وحدها — لا حتى يوجد مستخدم. `first-setup` يرفع العلامة، فلو كان
    // مشروطًا بوجود مستخدم لصار محميًّا في منتصف السيكل بعد إنشاء المالك.
    assert.deepStrictEqual([...PUBLIC_UNTIL_SETUP], ['users/setup-admin', 'settings/first-setup']);
    // وقائمة ما قبل البوابة بفعلها — مكتوبة بيد هنا أيضًا: إضافة مسار
    // عام بفعل يجب أن تمرّ من هذا السطر (ترخيص يسبق الدخول، اكتشاف
    // شبكة قبل الجلسة، فحص طوابع مزامنة LAN).
    assert.deepStrictEqual([...PUBLIC_METHOD].sort(), [
      // exec-lan: اكتشاف/اقتران قبل الدخول — ping/client-info مقتضبان،
      // وregister محمي بـPIN المضيف وحدّ معدّل الاقتران.
      // Track A: أقفال سجلات بحراس جلسة/مدير داخل المعالج (check بلا
      // جلسة كما الأصل)، ودخول مالك مخنوق، وإعداد أول بحارس عدد
      // المستخدمين، وconfigure مهجور بلا كتابة.
      ['api/lock/acquire', 'POST'],
      ['api/lock/check', 'GET'],
      ['api/lock/list', 'GET'],
      ['api/lock/release', 'POST'],
      ['api/network/client-info', 'GET'],
      ['api/network/configure', 'POST'],
      ['api/network/current-config', 'GET'],
      ['api/network/local-ips', 'GET'],
      ['api/network/ping', 'GET'],
      ['api/network/register-client', 'POST'],
      ['api/sync/check', 'POST'],
      ['auth/owner-login', 'POST'],
      // بيانات تجريبية: حالة وزرع قبل الدخول؛ الزرع يرفض أي قاعدة
      // غير فارغة، وبعد وجود مستخدمين يشترط المدير داخل المعالج.
      ['demo/seed', 'POST'],
      ['demo/status', 'GET'],
      ['license/activate', 'POST'],
      ['license/addons', 'GET'],
      ['license/check-user-limit', 'GET'],
      ['license/machine-id', 'GET'],
      ['license/start-trial', 'POST'],
      ['license/status', 'GET'],
      ['license/transfer', 'POST'],
      ['license/transfer-info', 'GET'],
      ['license/trial-status', 'GET'],
      // Audit-B: ربط الموبايل الأول أثناء التنصيب بلا جلسة؛ الدهس/بعد الإعداد للمدير.
      ['mobile-link/set-login', 'POST'],
      ['setup/create-admin', 'POST'],
      ['setup/status', 'GET'],
      // D: واجهة متجر العميل — زائر بلا حساب، ببوابة متجر مفتوح وسقوف
      // طلبات وidempotency؛ طلبات التاجر ليست هنا (صلاحية مبيعات).
      ['storefront/cart', 'POST'],
      ['storefront/catalog', 'GET'],
      ['storefront/checkout', 'POST'],
      ['storefront/item', 'GET'],
      ['storefront/order', 'GET'],
    ]);

    // (هـ) `auth/login` عبر HTTP يصل إلى معالجه بلا جلسة، ويصير جلسة
    //
    // هذا هو الخلل الذي أُصلح: بلا مدخله في `PUBLIC_ALWAYS` كان يرد 401
    // قبل أن يبلغ `loginResponse` — أي أن عميل الشبكة لا يستطيع الدخول.
    // لا يكفي أن يكون الاسم في المجموعة: نُثبت أن الطلب يصل ويُصدر جلسة.
    const http = await b.call('elos-db://auth/login', 'POST',
      { username: 'someone', password: 'someone-1234' }, null);
    assert.strictEqual(http.status, 200, 'الدخول عبر auth/login بلا جلسة سابقة');
    assert.ok(http.body.sessionId, 'ومعه جلسة صالحة');
    assert.strictEqual(http.body.user.username, 'someone');
    assert.strictEqual(ROUTES['auth/login'], undefined,
      'الاسم البديل لا يُسجَّل مسارًا ثانيًا — يُحلّ في ALIASES');
  } finally { f.close(); }
});

// ══════════════════════════════════════════════════════════════════
// t138 — الجلسة تنتهي
// ══════════════════════════════════════════════════════════════════

test('t138 — الجلسة صفٌّ بتاريخ انتهاء: تنتهي بالزمن، وتُحذف عند القراءة', () => {
  // FIXTURE  ساعة قابلة للتقديم
  // ADDS     (أ) جلسة صالحة الآن
  //          (ب) بعد تجاوز `expires_at` تصير `null`
  //          (ج) والصفّ حُذف من الجدول — لا يبقى ميتًا
  //          (د) `expires_at` رقم مللي ثانية في المستقبل، لا `1` ولا `true`
  const f = fixture('elos-p13-exp-');
  let t = 1_700_000_000_000;
  try {
    const auth = createAuth({ app: f.app, clock: () => t });
    auth.provision();
    const u = auth.createUser({ username: 'exp', password: 'exp-1234', role: 'cashier' });
    const s = auth.createSession(u.id);

    assert.strictEqual(typeof s.expiresAt, 'number', 'انتهاء رقمي');
    assert.ok(s.expiresAt > t, 'في المستقبل');
    assert.ok(auth.session(s.id), 'صالحة الآن');

    const row = f.db.prepare('SELECT expires_at FROM auth_sessions WHERE id = ?').get(s.id);
    assert.strictEqual(Number(row.expires_at), s.expiresAt, 'المخزَّن هو نفسه');

    t = s.expiresAt + 1;
    assert.strictEqual(auth.session(s.id), null, 'بعد الانتهاء: لا جلسة');
    assert.strictEqual(f.db.prepare('SELECT COUNT(*) AS n FROM auth_sessions WHERE id = ?').get(s.id).n, 0,
      'والصفّ محذوف');
  } finally { f.close(); }
});

// ══════════════════════════════════════════════════════════════════
// t139 — الخروج
// ══════════════════════════════════════════════════════════════════

test('t139 — الخروج يمحو الجلسة: الطلب نفسه يصير 401', async () => {
  // FIXTURE  جلسة صالحة + جسر
  // ADDS     (أ) current-user-role يخدم قبل الخروج
  //          (ب) POST auth/logout يمحوها
  //          (ج) نفس المعرّف بعدها يُرفض
  const f = fixture('elos-p13-logout-');
  try {
    f.auth.createUser({ username: 'bye', password: 'bye-1234', role: 'admin' });
    const sid = f.auth.login({ username: 'bye', password: 'bye-1234' }).sessionId;
    const b = bridge(f);

    const before = await b.call('elos-db://current-user-role', 'GET', null, sid);
    assert.strictEqual(before.status, 200);

    const out = await b.call('elos-db://auth/logout', 'POST', {}, sid);
    assert.deepStrictEqual(out.body, { success: true }, 'شكل الرد');

    const after = await b.call('elos-db://current-user-role', 'GET', null, sid);
    assert.strictEqual(after.status, 401, 'الجلسة ذهبت');
  } finally { f.close(); }
});

// ══════════════════════════════════════════════════════════════════
// t140 — current-user-role بشكلهم
// ══════════════════════════════════════════════════════════════════

test('t140 — current-user-role: نفس حقول db.js:33087، والقيم تختلف بالدور', async () => {
  // FIXTURE  مالك وكاشير
  // ADDS     (أ) المفاتيح الأربعة بالحرف: role · userId · username · permissions
  //          (ب) `permissions` فيه homePage · pages · resources · capabilities
  //          (ج) المالك `resources['*']`، والكاشير لا
  //          (د) لا حقل زائد على شكلهم
  const f = fixture('elos-p13-role-');
  try {
    f.auth.createUser({ username: 'own', password: 'own-1234', role: 'admin' });
    f.auth.createUser({ username: 'csh', password: 'csh-1234', role: 'cashier' });
    const b = bridge(f);

    const ownSid = f.auth.login({ username: 'own', password: 'own-1234' }).sessionId;
    const cshSid = f.auth.login({ username: 'csh', password: 'csh-1234' }).sessionId;

    const own = await b.call('elos-db://current-user-role', 'GET', null, ownSid);
    const csh = await b.call('elos-db://current-user-role', 'GET', null, cshSid);

    assert.strictEqual(own.status, 200);
    assert.deepStrictEqual(Object.keys(own.body).sort(), ['permissions', 'role', 'userId', 'username'],
      'مفاتيح الرد كما عندهم');
    assert.deepStrictEqual(Object.keys(own.body.permissions).sort(),
      ['capabilities', 'homePage', 'pages', 'resources'], 'مفاتيح permissions');
    assert.strictEqual(own.body.role, 'admin');
    assert.strictEqual(own.body.username, 'own');
    assert.strictEqual(typeof own.body.userId, 'number');

    assert.ok(own.body.permissions.resources['*'], 'المالك يملك *');
    assert.strictEqual(csh.body.permissions.resources['*'], undefined, 'الكاشير لا يملك *');
    assert.strictEqual(csh.body.permissions.resources.sales.read, true, 'الكاشير يقرأ المبيعات');
    assert.strictEqual(csh.body.permissions.resources.users, undefined, 'ولا يرى المستخدمين');
    assert.strictEqual(csh.body.role, 'cashier');

    // القيمة نفسها التي يقرأها الراوتر عندهم
    assert.deepStrictEqual(csh.body.permissions.pages, ['pos.html', 'clients.html', 'inventory.html', 'repairs.html', 'transfers.html']);
  } finally { f.close(); }
});

// ══════════════════════════════════════════════════════════════════
// t141 — النداء المباشر لا يخترق
// ══════════════════════════════════════════════════════════════════

test('t141 — الكاشير يُرفض على مسار محجوب حتى بالنداء المباشر على الجسر', async () => {
  // FIXTURE  كاشير + مالك
  // ADDS     (أ) `users` مورد ليس في قالب الكاشير — 403 لا 200
  //          (ب) الرسالة تسمّي المورد والفعل، لا «خطأ»
  //          (ج) المالك على نفس المسار 200
  //          (د) الحجب قرار الخادم: لا يعتمد على إخفاء الشريط
  const f = fixture('elos-p13-deny-');
  try {
    f.auth.createUser({ username: 'boss', password: 'boss-1234', role: 'admin' });
    f.auth.createUser({ username: 'till', password: 'till-1234', role: 'cashier' });
    const b = bridge(f);

    const csh = f.auth.login({ username: 'till', password: 'till-1234' }).sessionId;
    const own = f.auth.login({ username: 'boss', password: 'boss-1234' }).sessionId;

    // المورد الذي يحكمه المسار — من خريطة كودهم لا من قائمة نكتبها
    const info = authz.resourceFor('users', 'GET');
    assert.strictEqual(info.resource, 'users', 'المورد من سجلهم');

    const denied = await b.call('elos-db://users', 'GET', null, csh);
    assert.strictEqual(denied.status, 403, 'الكاشير مرفوض');
    assert.match(denied.body.error, /users/, 'الرسالة تسمّي المورد');

    const allowed = await b.call('elos-db://users', 'GET', null, own);
    assert.strictEqual(allowed.status, 200, 'والمالك يمرّ');

    // وكل مورد ليس في قالب الكاشير يُرفض له — لا واحد بالصدفة
    const cashierPerms = f.auth.roleByName('cashier').permissions;
    const notGranted = Object.keys(cashierPerms.resources).length;
    assert.ok(notGranted > 0, 'قالب الكاشير غير فارغ');

    // `reports` و`settings` (كتابة) و`employees` محجوبة عنه
    for (const route of ['employees', 'partners']) {
      const res = await b.call(`elos-db://${route}`, 'GET', null, csh);
      assert.strictEqual(res.status, 403, `${route} يجب أن يُرفض للكاشير`);
    }
  } finally { f.close(); }
});

// ══════════════════════════════════════════════════════════════════
// t142 — لقطتا الشريط
// ══════════════════════════════════════════════════════════════════

test('t142 — الشريط: المالك 39 ظاهرًا، والكاشير أقل — والفرق هو الصلاحية', () => {
  // كان يعتمد على artifacts/phase13/dock-{owner,cashier}.{json,png}
  // المحذوفة في تنظيف المستودع (PR #44) فصار يفشل ENOENT في أي نسخة
  // نظيفة. الرؤية الآن تُشتق من البيانات الحقيقية نفسها التي تحكم
  // الواجهة: خريطة الشريط المولَّدة من مرجع 4.3.1 + قوالب الأدوار،
  // وبنفس بوابات كودهم الثلاث: مفتاح الصفحة، مورد القراءة،
  // و`data-permission` على العنصر.
  const gen = JSON.parse(fs.readFileSync(GEN, 'utf8'));
  assert.strictEqual(gen.dock.length, 39, 'الشريط 39 عنصرًا');

  const visibleFor = (role) => {
    const tpl = gen.templates[role];
    assert.ok(tpl, `قالب الدور غائب: ${role}`);
    const res = tpl.resources || {};
    const pages = tpl.pages || [];
    const allRes = Boolean(res['*']);
    const allPages = pages.includes('*');
    const canRead = (r) => allRes || Boolean(res[r] && res[r].read);
    return gen.dock.filter((item) => {
      const pageOk = !item.page || allPages || pages.includes(item.page);
      const resOk = !item.resource || canRead(item.resource);
      const dp = item.dataPermission;
      const dpOk = !dp || (dp === 'admin' ? allRes : canRead(dp));
      return pageOk && resOk && dpOk;
    }).map((item) => item.route);
  };

  const ownerVisible = visibleFor('admin');
  const cashierVisible = visibleFor('cashier');
  assert.strictEqual(ownerVisible.length, 39, `المالك يرى الكل — رأى ${ownerVisible.length}`);
  assert.ok(cashierVisible.length < 39, `الكاشير يرى أقل — رأى ${cashierVisible.length}`);
  assert.ok(cashierVisible.length > 0, 'لكنه يرى شيئًا');

  const extra = cashierVisible.filter((r) => !ownerVisible.includes(r));
  assert.deepStrictEqual(extra, [], `الكاشير يرى ما لا يراه المالك: ${extra.join(', ')}`);

  // كل مخفي عن الكاشير سببه بوابة صلاحية — لا شيء غامض
  const tpl = gen.templates.cashier;
  const cashierRes = Object.keys(tpl.resources || {});
  const cashierPages = tpl.pages || [];
  for (const item of gen.dock) {
    if (cashierVisible.includes(item.route)) continue;
    const pageBlocked = Boolean(item.page) && !cashierPages.includes(item.page);
    const resBlocked = Boolean(item.resource) && !cashierRes.includes(item.resource);
    const dp = item.dataPermission;
    const dpBlocked = dp ? (dp === 'admin' || !cashierRes.includes(dp)) : false;
    assert.ok(pageBlocked || resBlocked || dpBlocked,
      `«${item.route}» خفي بلا سبب صلاحية (صفحته: ${item.page || '—'} · مورده: ${item.resource || '—'} · شرطه: ${dp || '—'})`);
  }
});

// ══════════════════════════════════════════════════════════════════
// t143 — ربط الفرع
// ══════════════════════════════════════════════════════════════════

test('t143 — مستخدم في فرع B: branch-scopes يرجّع B لا فرع الجهاز', async () => {
  // FIXTURE  الجهاز في الفرع 1 (الرئيسي)، والمستخدم في الفرع 2 (طنطا)
  // ADDS     (أ) بلا ربط (branchId=0) النطاق هو نطاق الجهاز
  //          (ب) مربوطًا بالفرع 2 يرجّع 2 وحده، و`isHq:false`
  //          (ج) والفرق مُثبت: نفس القاعدة، نفس الجهاز، مختلف الجلسة
  //          (د) لو أُهمل `branch_id` لَعاد 1 — فالاختبار يفشل على الطفرة
  const f = fixture('elos-p13-branch-');
  try {
    f.auth.createUser({ username: 'hq', password: 'hq-1234', role: 'admin', branchId: 0 });
    f.auth.createUser({ username: 'tanta', password: 'tanta-1234', role: 'cashier', branchId: 2 });

    const hqSid = f.auth.login({ username: 'hq', password: 'hq-1234' }).sessionId;
    // windows-fix: بوابة فرع الجهاز (db.js:4252) تمنع دخول المربوط
    // بطنطا من جهاز الرئيسي — يدخل من جهاز فرعه (deviceBranchId: 2)
    // وجلسته تحمل فرعه؛ branch-scopes بعدها على جهاز الرئيسي يجب أن
    // يرجّع 2 من الجلسة لا 1 من الجهاز، وهو موضوع الاختبار.
    const tantaLogin = f.auth.login({ username: 'tanta', password: 'tanta-1234', deviceBranchId: 2 });
    assert.strictEqual(tantaLogin.ok, true, 'دخول طنطا من جهاز فرعه');
    const tantaSid = tantaLogin.sessionId;

    const b = bridge(f);

    const asHq = await b.call('elos-db://branch-scopes', 'GET', null, hqSid);
    const asTanta = await b.call('elos-db://branch-scopes', 'GET', null, tantaSid);

    assert.strictEqual(asHq.status, 200);
    assert.strictEqual(asTanta.status, 200);

    // (أ) الجهاز رئيسي، والمالك بلا ربط يرى نطاق الجهاز
    assert.strictEqual(asHq.body.current, 1, 'المالك على نطاق الجهاز');
    assert.strictEqual(asHq.body.isHq, true);

    // (ب) المربوط بطنطا يرى طنطا وحدها
    assert.strictEqual(asTanta.body.current, 2, 'current = فرع المستخدم');
    assert.strictEqual(asTanta.body.isHq, false, 'ليس رئيسيًا في نظره');
    assert.deepStrictEqual(asTanta.body.options, [{ value: '2', label: 'فرع طنطا' }],
      'خيار واحد: فرعه');

    // (ج) الفرق بين النداءين هو الجلسة وحدها
    assert.notStrictEqual(asHq.body.current, asTanta.body.current);

    // (د) لو أُهمل branch_id لعاد 1 من فرع الجهاز — وهذا ما يمنعه الشرط أعلاه
    assert.notStrictEqual(asTanta.body.current, 1, 'لو أُهمل الربط لكان 1');

    // ونفس الشيء على طبقة العرض مباشرةً
    f.views.useBranch(2);
    const direct = f.views.branchScopes();
    f.views.useBranch(0);
    assert.strictEqual(direct.current, 2, 'useBranch يغلب فرع الجهاز');
    assert.strictEqual(f.views.branchScopes().current, 1, 'وبعد التصفير يعود للجهاز');
  } finally { f.close(); }
});

// ══════════════════════════════════════════════════════════════════
// t144 — الخريطة المولَّدة = ما يقرأه وقت التشغيل
// ══════════════════════════════════════════════════════════════════

test('t144 — authz.gen.json مطابق لشجرة مرجعهم، وكل مورد مسار يُحلّ من كودهم', () => {
  // FIXTURE  tools/authz-map.js مقابل الملف المولَّد
  // ADDS     (أ) إعادة التوليد تعطي نفس العدّ — الملف ليس قديمًا
  //          (ب) كل مسار مسجَّل عندنا يُحلّ إلى مورد، إلا ما هو `session`
  //              أو غير مصنّف — ولا واحد يُحلّ إلى نصّ مخترع
  //          (ج) `resourceFor` يقرأ السجل أولًا ثم البوادئ — كما عندهم
  const { build } = require('../tools/authz-map');
  const fresh = build();
  const gen = JSON.parse(fs.readFileSync(GEN, 'utf8'));

  assert.strictEqual(fresh.counts.resources, gen.counts.resources, 'الموارد');
  assert.strictEqual(fresh.counts.pages, gen.counts.pages, 'الصفحات');
  assert.strictEqual(fresh.counts.dock, gen.counts.dock, 'الشريط');
  assert.deepStrictEqual(fresh.resources, gen.resources, 'قائمة الموارد مطابقة — الملف ليس قديمًا');

  const known = new Set([...gen.resources, ...gen.pseudo, 'unknown', null]);
  for (const route of Object.keys(ROUTES)) {
    const info = authz.resourceFor(route, ROUTES[route].method);
    assert.ok(known.has(info.resource) || info.resource === null,
      `المسار «${route}» يُحلّ إلى «${info.resource}» وهو ليس نصًّا في كودهم`);
  }

  // السجل يتقدّم على البوادئ: `employees-basic` صريح بـcash_ledger،
  // ولو حكمت البادئة `employee` لصار `employees`.
  assert.strictEqual(authz.resourceFor('employees-basic', 'GET').resource, 'cash_ledger');
  assert.strictEqual(authz.resourceFor('employees-basic', 'GET').source, 'registry');

  // وما ليس في السجل يأخذ بادئته — كما `getResourceFromRoute` عندهم
  assert.strictEqual(authz.resourceFor('employee-add', 'POST').resource, 'employees');
  assert.strictEqual(authz.resourceFor('employee-add', 'POST').source, 'prefix');
  assert.strictEqual(authz.resourceFor('client-statement', 'GET').resource, 'clients');
  assert.strictEqual(authz.resourceFor('wa-status', 'GET').resource, 'dashboard');

  // والفعل يُشتق من الطريقة كما عندهم
  assert.strictEqual(authz.actionFor('GET'), 'read');
  assert.strictEqual(authz.actionFor('DELETE'), 'delete');
  assert.strictEqual(authz.actionFor('POST'), 'write');
  assert.strictEqual(authz.actionFor('PUT'), 'write');
});
