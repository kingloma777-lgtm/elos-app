'use strict';

/**
 * المصادقة — مستخدمون وأدوار وجلسات، كلها عندنا.
 *
 * لماذا جداول جديدة لا تعديل `users`:
 * جدول `users` في مخططهم (المستنسخ في `src/db/schema/elos-schema.sql:4`)
 * قائم، وعمود `role` فيه `CHECK(role IN ('admin','cashier','viewer'))`،
 * ولا عمود `password_salt` فيه أصلًا. تعديله = لمس جدول قائم، وهو ممنوع
 * بقيد المرحلة. فالجداول الثلاثة هنا **جديدة بالكامل**، ولا سطر واحد في
 * المخطط تغيّر. الفرق بينهما موثَّق في `PHASE-13-REPORT.md`.
 *
 * كلمات المرور: `scrypt` من `node:crypto` — لا حزمة، لا `pbkdf2`.
 * ملح عشوائي 16 بايت لكل مستخدم، ومقارنة بزمن ثابت (`timingSafeEqual`).
 * لا نصّ صريح ولا صيغة عكوسة في أي عمود.
 *
 * الجلسة صفٌّ في `auth_sessions` بانتهاء صريح (`expires_at` بالمللي ثانية)،
 * لا علم منطقي في الذاكرة: إعادة تشغيل التطبيق لا تمدّها، والقراءة ترفض
 * المنتهية وتحذفها.
 */

const crypto = require('crypto');

// ── معاملات scrypt ────────────────────────────────────────────────
// N=16384, r=8, p=1 هي القيم الموصى بها لتفاعلي (OWASP) وحجم الذاكرة
// 16 MiB — تُبقي تسجيل الدخول تحت 100ms على جهاز المحل.
const SCRYPT = Object.freeze({ N: 16384, r: 8, p: 1, keylen: 64 });
const SALT_BYTES = 16;

// ── الجلسة ────────────────────────────────────────────────────────
// نفس أرقامهم (`middleware.js:12`): أسبوع سقفًا، و12 ساعة خمول.
const MAX_SESSION_AGE = 7 * 24 * 60 * 60 * 1000;
const SESSION_IDLE = 12 * 60 * 60 * 1000;

// ── القفل ─────────────────────────────────────────────────────────
const MAX_FAILED = 5;
const LOCK_MS = 30 * 60 * 1000;

// ══════════════════════════════════════════════════════════════════
// كلمات المرور
// ══════════════════════════════════════════════════════════════════

/** ملح عشوائي — جديد في كل استدعاء، ولهذا تتكرّر نفس الكلمة بتجزئة مختلفة. */
function newSalt() {
  return crypto.randomBytes(SALT_BYTES).toString('hex');
}

function scryptHash(password, salt) {
  return crypto.scryptSync(String(password), Buffer.from(salt, 'hex'), SCRYPT.keylen, {
    N: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p,
    // scrypt يحتاج ذاكرة 128*N*r بايت؛ الافتراضي في Node أقل من اللازم لـN=16384.
    maxmem: 64 * 1024 * 1024,
  }).toString('hex');
}

/** يرجّع `{hash, salt}` — الاثنان يُخزَّنان، ولا أحدهما يكفي. */
function hashPassword(password, salt = newSalt()) {
  return { hash: scryptHash(password, salt), salt };
}

/**
 * مقارنة بزمن ثابت. طولان مختلفان يُرفضان قبل `timingSafeEqual` لأنها
 * ترمي عند اختلاف الطول — والرمي نفسه يسرّب معلومة.
 */
function verifyPassword(password, storedHash, storedSalt) {
  // Bounded stored format: a corrupt/hostile row must not turn one login
  // into a scrypt DoS (huge salt) or a non-string coercion.
  if (typeof password !== 'string' || password.length > 256) return false;
  if (typeof storedHash !== 'string' || !/^[0-9a-f]{128}$/i.test(storedHash)) return false;
  if (typeof storedSalt !== 'string' || !/^[0-9a-f]{32}$/i.test(storedSalt)) return false;
  let candidate;
  try {
    candidate = Buffer.from(scryptHash(password, storedSalt), 'hex');
  } catch (_err) {
    return false;
  }
  const stored = Buffer.from(String(storedHash), 'hex');
  if (stored.length !== candidate.length) return false;
  return crypto.timingSafeEqual(stored, candidate);
}

function newSessionId() {
  return crypto.randomBytes(32).toString('hex');
}

/**
 * مرجع جلسة غير حسّاس للعرض والإنهاء: بصمة SHA-256 للمعرّف، لا
 * المعرّف نفسه. قائمة الجلسات كانت تعرض bearer كاملًا لأي مدير في
 * النطاق فيُسرق ويُعاد استخدامه؛ البصمة تكفي للإنهاء ولا تصلح للدخول.
 */
function sessionRef(id) {
  return crypto.createHash('sha256').update(String(id)).digest('hex');
}

/** كلمة مرور صالحة للكتابة: نصّ فقط، تُقصّ أولًا ثم 4..256 (أو min أعلى). */
function validPasswordValue(password, min = 4) {
  if (typeof password !== 'string') return null;
  const pass = password.trim();
  return pass.length >= min && pass.length <= 256 ? pass : null;
}

/**
 * Identity fields are rendered by the vendor login screen via innerHTML
 * (users/active -> user cards, reset admin list). The vendor tree must
 * not be edited, so markup/control characters are refused at every
 * write path instead of being stored and executed pre-login.
 */
const IDENTITY_BAD = /[<>"'`&\u0000-\u001f\u007f]/;
function validIdentity(value, max) {
  if (typeof value !== 'string') return null;
  const v = value.trim();
  return v && v.length <= max && !IDENTITY_BAD.test(v) ? v : null;
}
/**
 * بريد دخول المالك (`auth/owner-login`): بريد حساب المدير المحلي كما
 * كتبه في الإعداد الأول (`adminEmail`)، يُخزَّن مُطبَّعًا (قصّ + حروف
 * صغيرة) في `auth_users.owner_email`. ليس بريد المحل
 * (`mobile_link_email`) ولا يُستبدل به أبدًا، وليس ادّعاء تحقق خارجي:
 * الدخول به يشترط كلمة مرور الحساب المحلية نفسها، فهو اسم دخول بديل
 * للمدير لا باب ثانٍ أضعف. غيابه/فراغه = لا بريد (null)؛ وحاضر فاسد
 * الشكل يُرفض عند الكتابة بدل تخزينه ميتًا.
 */
const OWNER_EMAIL_RE = /^[^\s@<>"'`&]+@[^\s@<>"'`&]+\.[^\s@<>"'`&]{2,}$/;
function validOwnerEmail(value) {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') return false;
  const v = value.trim().toLowerCase();
  if (!v) return null;
  return v.length <= 254 && OWNER_EMAIL_RE.test(v) ? v : false;
}

// خنق دخول المالك كما الأصل (db.js:89-115): 5 محاولات فاشلة من نفس
// المصدر ← قفل 15 دقيقة، في ذاكرة العملية. المفتاح مصدر الطلب كما
// يمرّره الجسر (جهاز LAN المقترن أو عنوانه)، لا البريد — تدوير البريد
// لا يفتح عدّادًا جديدًا.
const OWNER_LOGIN_MAX = 5;
const OWNER_LOGIN_LOCK_MS = 15 * 60 * 1000;
const ownerLoginThrottle = new Map();
function ownerLoginLockRemainingMs(key, at) {
  const e = ownerLoginThrottle.get(key);
  if (!e || e.count < OWNER_LOGIN_MAX) return 0;
  const rem = e.until - at;
  return rem > 0 ? rem : 0;
}
function noteOwnerLoginFail(key, at) {
  const e = ownerLoginThrottle.get(key) || { count: 0, until: 0 };
  e.count += 1;
  if (e.count >= OWNER_LOGIN_MAX) e.until = at + OWNER_LOGIN_LOCK_MS;
  ownerLoginThrottle.set(key, e);
  if (ownerLoginThrottle.size > 512) {
    for (const [k, v] of ownerLoginThrottle.entries()) {
      if (at > v.until && v.count < OWNER_LOGIN_MAX) ownerLoginThrottle.delete(k);
    }
  }
}

// Fixed dummy credential: unknown-user login pays the same scrypt cost
// as a wrong password, so timing does not enumerate accounts.
const DUMMY_SALT = '0'.repeat(32);
const DUMMY_HASH = '0'.repeat(128);

function deviceBranchOfConn(conn) {
  try {
    const r = conn.prepare('SELECT branch_id FROM sync_control WHERE id = 1').get();
    return r && r.branch_id ? Number(r.branch_id) : 1;
  } catch (_e) { return 1; }
}

function auditOnConn(conn, action, details, userId) {
  try {
    const uid = Number.isInteger(Number(userId)) && Number(userId) > 0 ? Number(userId) : null;
    if (uid) {
      const u = conn.prepare('SELECT username, base_role FROM auth_users WHERE id = ?').get(uid);
      if (u) {
        conn.prepare(
          `INSERT OR IGNORE INTO users (id, username, password_hash, role, is_active)
           VALUES (?, ?, '!', ?, 1)`
        ).run(uid, String(u.username),
          ['admin', 'cashier', 'viewer'].includes(u.base_role) ? u.base_role : 'cashier');
      }
    }
    conn.prepare('INSERT INTO audit_log(action, details, user_id) VALUES (?, ?, ?)')
      .run(action, JSON.stringify(details), uid);
  } catch (_e) { /* السجل لا يغيّر العملية */ }
}

const ADMIN_USER_SQL = `
  SELECT u.id, u.username, u.password_hash, u.password_salt, u.is_active,
         u.branch_id, u.failed_attempts, u.locked_until,
         COALESCE(u.base_role, r.name) AS base_role, r.name AS role_name
  FROM auth_users u JOIN auth_roles r ON r.id = u.role_id`;

/**
 * تحقق مدير واحد موحّد لكل الأسطح (verify-admin/تجاوز موظف/درج/تعديل
 * فاتورة): نفس حماية الدخول — قصّ، مطابقة UPPER، base_role=admin حصرًا
 * (لا manager ولا قالب مخصّص)، نشط، قفل المحاولات نفسه
 * (failed_attempts/locked_until)، ومدير مربوط بفرع لا يعتمد من جهاز
 * فرع آخر. كل محاولة تُدقَّق. بلا username = بحث بكلمة المرور وحدها
 * بين مديرين مؤهلين لهذا الجهاز؛ الفشل حينها لا يُنسب لحساب بعينه
 * فلا يزيد عدّاد أحد (القفل على الجلسة عند المستدعي إن وُجد)، لكن
 * كلمة مدير مقفل/مربوط بفرع آخر لا تُقبل.
 * @returns {{ok:true,user:object}|{ok:false,reason:string,locked?:boolean}}
 */
function verifyAdminOnConn(conn, { username, password, now = Date.now(), source = 'verify-admin' } = {}) {
  const pass = typeof password === 'string' ? password.trim() : '';
  const name = typeof username === 'string' ? username.trim() : '';
  const auditName = name ? name.slice(0, 64).toUpperCase() : null;
  const fail = (reason, user, extra = {}) => {
    auditOnConn(conn, 'ADMIN_VERIFY_FAILED',
      { username: auditName || (user && String(user.username).toUpperCase()) || null, reason, source, ...extra },
      user && user.id);
    return { ok: false, reason, ...extra };
  };
  if (!pass || pass.length > 256 || name.length > 64
    || (username !== undefined && !name)) return fail('missing_credentials', null);
  let rows;
  try {
    rows = name
      ? conn.prepare(`${ADMIN_USER_SQL} WHERE UPPER(u.username) = UPPER(?)`).all(name)
      : conn.prepare(`${ADMIN_USER_SQL} WHERE COALESCE(u.base_role, r.name) = 'admin' ORDER BY u.id`).all();
  } catch (_e) { return fail('unavailable', null); }
  const deviceBranch = deviceBranchOfConn(conn);
  const eligible = (u) => u && Number(u.is_active) === 1 && u.base_role === 'admin'
    && !(Number(u.branch_id) > 0 && Number(u.branch_id) !== deviceBranch)
    && !(u.locked_until && now < Number(u.locked_until));

  if (name) {
    const user = rows[0] || null;
    if (!user) { verifyPassword(pass, DUMMY_HASH, DUMMY_SALT); return fail('user_not_found', null); }
    if (!user.is_active) return fail('account_inactive', user);
    if (user.base_role !== 'admin') return fail('not_admin', user);
    if (user.locked_until && now < Number(user.locked_until)) {
      return fail('account_locked', user, { locked: true });
    }
    if (!verifyPassword(pass, user.password_hash, user.password_salt)) {
      const attempts = Number(user.failed_attempts || 0) + 1;
      try {
        if (attempts >= MAX_FAILED) {
          conn.prepare('UPDATE auth_users SET failed_attempts = ?, locked_until = ? WHERE id = ?')
            .run(attempts, now + LOCK_MS, user.id);
          auditOnConn(conn, 'ACCOUNT_LOCKED',
            { username: auditName, failedAttempts: attempts, source }, user.id);
          return fail('wrong_password', user, { locked: true, failedAttempts: attempts });
        }
        conn.prepare('UPDATE auth_users SET failed_attempts = ? WHERE id = ?').run(attempts, user.id);
      } catch (_e) { /* العدّاد لا يحوّل الرفض إلى قبول */ }
      return fail('wrong_password', user, { failedAttempts: attempts });
    }
    if (Number(user.branch_id) > 0 && Number(user.branch_id) !== deviceBranch) {
      return fail('wrong_branch', user);
    }
    try {
      conn.prepare('UPDATE auth_users SET failed_attempts = 0, locked_until = NULL WHERE id = ?').run(user.id);
    } catch (_e) { /* نجاح موثّق لا يُلغى */ }
    auditOnConn(conn, 'ADMIN_VERIFY_SUCCESS', { username: auditName, source }, user.id);
    return { ok: true, user: { id: user.id, username: user.username, role: 'admin', branchId: Number(user.branch_id) || 0 } };
  }

  for (const user of rows) {
    if (!eligible(user)) continue;
    if (verifyPassword(pass, user.password_hash, user.password_salt)) {
      try {
        conn.prepare('UPDATE auth_users SET failed_attempts = 0, locked_until = NULL WHERE id = ?').run(user.id);
      } catch (_e) { /* كما فوق */ }
      auditOnConn(conn, 'ADMIN_VERIFY_SUCCESS',
        { username: String(user.username).toUpperCase(), source }, user.id);
      return { ok: true, user: { id: user.id, username: user.username, role: 'admin', branchId: Number(user.branch_id) || 0 } };
    }
  }
  return fail('wrong_password', null);
}

// ══════════════════════════════════════════════════════════════════
// المخطط — جداول جديدة فقط
// ══════════════════════════════════════════════════════════════════

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS auth_roles (
     id           INTEGER PRIMARY KEY AUTOINCREMENT,
     name         TEXT NOT NULL UNIQUE,
     permissions  TEXT NOT NULL,
     is_system    INTEGER NOT NULL DEFAULT 0,
     created_at   TEXT NOT NULL DEFAULT (datetime('now','localtime'))
   )`,
  `CREATE TABLE IF NOT EXISTS auth_users (
     id              INTEGER PRIMARY KEY AUTOINCREMENT,
     username        TEXT NOT NULL UNIQUE,
     password_hash   TEXT NOT NULL,
     password_salt   TEXT NOT NULL,
     full_name       TEXT,
     role_id         INTEGER NOT NULL REFERENCES auth_roles(id),
     branch_id       INTEGER NOT NULL DEFAULT 0,
     employee_id     INTEGER,
     is_active       INTEGER NOT NULL DEFAULT 1,
     failed_attempts INTEGER NOT NULL DEFAULT 0,
     locked_until    INTEGER,
     created_at      TEXT NOT NULL DEFAULT (datetime('now','localtime')),
     last_login_at   TEXT
   )`,
  `CREATE TABLE IF NOT EXISTS auth_sessions (
     id           TEXT PRIMARY KEY,
     user_id      INTEGER NOT NULL REFERENCES auth_users(id) ON DELETE CASCADE,
     created_at   INTEGER NOT NULL,
     last_seen_at INTEGER NOT NULL,
     expires_at   INTEGER NOT NULL
   )`,
  `CREATE INDEX IF NOT EXISTS idx_auth_sessions_user ON auth_sessions(user_id)`,
  `CREATE INDEX IF NOT EXISTS idx_auth_sessions_exp ON auth_sessions(expires_at)`,
];

// ══════════════════════════════════════════════════════════════════
// الأدوار — من قوالبهم
// ══════════════════════════════════════════════════════════════════
/**
 * الأسماء والمحتوى — والمحتوى من `DEFAULT_ROLE_TEMPLATES` في
 * `db/middleware.js:185`، أو مكوَّن من نصوص S1 حصرًا:
 *
 *   admin   ← قالب `admin` حرفيًا (`resources['*']`، `pages: ['*']`)
 *             وهذا هو **المالك**: اسمه عندهم `admin`، وواجهتهم تكتب
 *             «مدير النظام» (`spa/app.js:490`).
 *   manager ← كل الموارد الخمسة والعشرين **قراءةً فقط** + كل مفاتيح
 *             الصفحات الستة عشر. لا كتابة ولا حذف. مبنيّ من قائمة S1
 *             نفسها، لا من مصفوفة نخترعها.
 *   cashier ← قالب `cashier` حرفيًا.
 *
 * لماذا «المالك» اسمه `admin` لا `owner`: كودهم يقارن الاسم نصًّا في خمسة
 * مواضع — `router.js:348` و`:364`، `spa/app.js:309` و`:356` و`:623` — وكلها
 * تعني «صاحب المحل». بدونه: `applySidebarPermissions` لا يستثنيه فيمرّ على
 * فحص الصفحات، و`spa/app.js:309` يضبط له البداية على `#pos` لا الرئيسية.
 * أي أن دورًا اسمه `owner` يخالف كودهم لا يخالفنا. فاسم الدور من كودهم،
 * والوصف «مالك المحل» منّا (`full_name`).
 *
 * لماذا manager ليس `viewer`: قالب `viewer` عندهم صفحاته اثنتان فقط
 * (`inventory.html`, `reports.html`)، وقاعدة `applySidebarPermissions`
 * (`spa/app.js:636`) تُخفي الشريط كله لمن صفحاته ≤ ٢ — فمديرٌ لا يرى
 * الشريط ليس مديرًا. ومحتوى `viewer` نفسه (قراءة على كل مورد) هو ما
 * أخذناه، فلم يُضَف نصّ صلاحية واحد غير موجود عندهم.
 */
function roleTemplates(gen) {
  const strings = gen.resources.slice().sort();
  const pages = gen.pages.slice().sort();

  const readOnly = {};
  for (const r of strings) readOnly[r] = { read: true, write: false, delete: false };

  const managerPerms = {
    homePage: 'inventory.html',
    pages,
    resources: readOnly,
    capabilities: {
      canManageUsers: false, canViewReports: true, canEditSettings: false,
      canDeleteRecords: false, canViewCash: false, canExport: true,
      canViewCashDrawer: true, canViewPosInvoices: true, canEditPrices: false,
      maxDiscountPercent: 0,
    },
  };

  const out = [
    { name: 'admin', isSystem: 1, permissions: gen.templates.admin },
    { name: 'manager', isSystem: 1, permissions: managerPerms },
    { name: 'cashier', isSystem: 1, permissions: gen.templates.cashier },
  ];
  // قالب viewer عندهم قائم في authz.gen — بلا بذره كان إنشاء مستخدم
  // viewer يفشل «دور غير معروف» رغم أنه دور أساسي معلن.
  if (gen.templates.viewer) out.push({ name: 'viewer', isSystem: 1, permissions: gen.templates.viewer });
  return out;
}

// ══════════════════════════════════════════════════════════════════
// الواجهة
// ══════════════════════════════════════════════════════════════════

/**
 * @param {{app: object, gen?: object, clock?: () => number}} deps
 *   app   — AppDatabase مفتوحة
 *   gen   — محتوى `authz.gen.json` (يُقرأ افتراضيًا)
 *   clock — ساعة قابلة للاستبدال، لاختبار الانتهاء بلا انتظار
 */
function createAuth({ app, gen, clock }) {
  const conn = app.db.conn || app.db;
  const now = clock || (() => Date.now());
  const catalogue = gen || require('./authz').load();

  let provisioned = false;

  /** ينشئ الجداول (idempotent) ويبذر الأدوار النظامية إن غابت. */
  function provision() {
    if (provisioned) return;
    for (const sql of SCHEMA) conn.prepare(sql).run();

    // قاعدة أُنشئت في المرحلة 13 ليس فيها `employee_id`. العمود يُضاف ولا
    // يُعاد بناء الجدول: `ALTER TABLE ADD COLUMN` لا يمسّ صفًّا قائمًا.
    const cols = conn.prepare('PRAGMA table_info(auth_users)').all().map((c) => c.name);
    if (!cols.includes('employee_id')) {
      conn.prepare('ALTER TABLE auth_users ADD COLUMN employee_id INTEGER').run();
    }
    // بريد دخول المالك (auth/owner-login) — عمود جديد، والصفوف القائمة
    // بلا بريد (NULL) فلا يدخل أصحابها بالبريد حتى يُضبط لهم صراحةً.
    if (!cols.includes('owner_email')) {
      conn.prepare('ALTER TABLE auth_users ADD COLUMN owner_email TEXT').run();
    }
    // Batch16 session lifecycle: الدور الأساسي (admin/cashier/viewer) منفصل
    // عن دور الصلاحيات المخصّص — الأصل `users.role` + `user_permissions`،
    // وردود login/verify/sessions تحمل الدور الأساسي لا اسم دور الصلاحيات.
    if (!cols.includes('base_role')) {
      conn.prepare('ALTER TABLE auth_users ADD COLUMN base_role TEXT').run();
      conn.prepare(`UPDATE auth_users SET base_role =
        (SELECT name FROM auth_roles WHERE auth_roles.id = auth_users.role_id)
        WHERE base_role IS NULL`).run();
    }
    // لقطة الجلسة كما في Map الأصل: username/displayName/role وقت الدخول
    // (قائمة sessions تقرأ اللقطة، وverify يقرأ الطازج من القاعدة).
    const scols = conn.prepare('PRAGMA table_info(auth_sessions)').all().map((c) => c.name);
    for (const [col] of [['username'], ['display_name'], ['base_role']]) {
      if (!scols.includes(col)) {
        conn.prepare(`ALTER TABLE auth_sessions ADD COLUMN ${col} TEXT`).run();
      }
    }

    const insert = conn.prepare(
      'INSERT INTO auth_roles(name, permissions, is_system) VALUES (?, ?, ?)'
    );
    for (const t of roleTemplates(catalogue)) {
      const existing = conn.prepare('SELECT id FROM auth_roles WHERE name = ?').get(t.name);
      if (existing) continue;
      insert.run(t.name, JSON.stringify(t.permissions), t.isSystem);
    }
    provisioned = true;
  }

  // ── أدوار ───────────────────────────────────────────────────────
  // Corrupt permissions JSON fails closed (empty set), never 500s a
  // session and never grants anything.
  function parsePermissions(raw) {
    try {
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
    } catch (_e) { return null; }
  }
  function roles() {
    provision();
    return conn.prepare('SELECT id, name, permissions, is_system FROM auth_roles ORDER BY id').all()
      .map((r) => ({
        id: r.id,
        name: r.name,
        permissions: parsePermissions(r.permissions) || { pages: [], resources: {}, capabilities: {} },
        isSystem: Boolean(r.is_system),
      }));
  }

  function roleByName(name) {
    provision();
    const row = conn.prepare('SELECT id, name, permissions FROM auth_roles WHERE name = ?').get(String(name));
    if (!row) return null;
    const permissions = parsePermissions(row.permissions);
    return permissions ? { id: row.id, name: row.name, permissions } : null;
  }

  // ── مستخدمون ────────────────────────────────────────────────────
  function userCount() {
    provision();
    const row = conn.prepare('SELECT COUNT(*) AS n FROM auth_users').get();
    return row ? Number(row.n) : 0;
  }

  function createUser({ username, password, fullName, role, baseRole, branchId = 0, email }) {
    provision();
    const name = validIdentity(username, 64);
    if (!name) throw new Error('اسم المستخدم مطلوب وبلا رموز ترميز');
    const display = fullName == null || fullName === '' ? name : validIdentity(fullName, 200);
    if (!display) throw new Error('الاسم المعروض غير صحيح');
    const ownerEmail = validOwnerEmail(email);
    if (ownerEmail === false) throw new Error('البريد غير صحيح');
    const pass = validPasswordValue(password);
    if (!pass) throw new Error('كلمة المرور: 4 أحرف على الأقل و256 على الأكثر');
    if (conn.prepare('SELECT id FROM auth_users WHERE UPPER(username) = UPPER(?)').get(name)) {
      throw new Error('اسم المستخدم موجود بالفعل');
    }

    const roleRow = roleByName(role || 'cashier');
    if (!roleRow) throw new Error(`دور غير معروف: ${role}`);

    const { hash, salt } = hashPassword(pass);
    const base = BASE_ROLES.includes(baseRole) ? baseRole
      : (BASE_ROLES.includes(roleRow.name) ? roleRow.name : 'cashier');
    const info = conn.prepare(`
      INSERT INTO auth_users(username, password_hash, password_salt, full_name, role_id, branch_id, is_active, base_role, owner_email)
      VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)
    `).run(name, hash, salt, display, roleRow.id, Number(branchId) || 0, base, ownerEmail);

    return { id: Number(info.lastInsertRowid), username: name, role: roleRow.name, branchId: Number(branchId) || 0 };
  }

  function findUser(username) {
    provision();
    return conn.prepare(`
      SELECT u.*, r.name AS role_name, r.permissions AS role_permissions, r.is_system AS role_is_system
      FROM auth_users u JOIN auth_roles r ON r.id = u.role_id
      WHERE UPPER(u.username) = UPPER(?)
    `).get(String(username || '').trim()) || null;
  }

  function userById(id) {
    provision();
    return conn.prepare(`
      SELECT u.*, r.name AS role_name, r.permissions AS role_permissions, r.is_system AS role_is_system
      FROM auth_users u JOIN auth_roles r ON r.id = u.role_id
      WHERE u.id = ?
    `).get(Number(id)) || null;
  }

  /**
   * الصلاحيات الفعلية — **بنفس شكل** `getUserPermissions` عندهم:
   * `{homePage, pages, resources, capabilities}` ولا حقل زائد.
   * فرع المستخدم لا يدخل هنا: الجلسة تحمله، و`branch-scopes` يقرأه منها.
   */
  function customPermissions(userId) {
    provision();
    try {
      const row = conn.prepare(
        'SELECT permissions_json FROM user_permissions WHERE user_id = ?'
      ).get(Number(userId));
      if (!row) return null;
      const parsed = JSON.parse(row.permissions_json);
      return parsed && typeof parsed === 'object' ? parsed : null;
    } catch (_e) { return null; }
  }

  function permissionsFor(user) {
    if (!user) return null;
    // استثناء فردي (user_permissions كما في 4.3.1) يتقدّم على قالب
    // الدور، عدا admin الذي يتجاوز كل شيء أصلًا.
    const custom = baseRoleOf(user) === 'admin' ? null : customPermissions(user.id);
    const perms = custom || parsePermissions(user.role_permissions)
      || { homePage: 'pos.html', pages: [], resources: {}, capabilities: {} };
    // Batch16: `upgradePermissions` عندهم (db/middleware.js:895) — الصلاحيات
    // المخصصة تُرقّى عند القراءة: schemaVersion=2 وقراءة فقط لمورد كل صفحة
    // ممنوحة. قوالب الأدوار النظامية لا تُلمس (لا schemaVersion عندهم فيها).
    // قوالب مسمّاة (admin/cashier/viewer/manager) لا تُرقّى حتى لو غاب
    // علم is_system في قاعدة قديمة/مبذورة — الترقية للصلاحيات المخصصة فقط.
    if ((custom || (!user.role_is_system && !['admin', 'cashier', 'viewer', 'manager'].includes(user.role_name)))
        && perms && perms.pages && perms.resources && perms.capabilities
        && !perms.resources['*']) {
      const pagePrimary = catalogue.pagePrimary || {};
      perms.resources = { ...perms.resources };
      for (const page of perms.pages) {
        const res = pagePrimary[page];
        if (!res || perms.resources[res]) continue;
        perms.resources[res] = { read: true, write: false, delete: false };
      }
      perms.schemaVersion = 2;
    }
    return perms;
  }

  /** فرع الجهاز — `sync_control.branch_id` (هوية الجهاز عندهم db.js:198). */
  function deviceBranchId() {
    try {
      const row = conn.prepare('SELECT branch_id FROM sync_control WHERE id = 1').get();
      return row && row.branch_id ? Number(row.branch_id) : 1;
    } catch (_e) { return 1; }
  }

  const BASE_ROLES = ['admin', 'cashier', 'viewer', 'manager'];
  const baseRoleOf = (user) => (user && (user.base_role || user.role_name)) || 'cashier';

  function deviceBranch() {
    try {
      const r = conn.prepare('SELECT branch_id FROM sync_control WHERE id = 1').get();
      return r && r.branch_id ? Number(r.branch_id) : 1;
    } catch (_e) { return 1; }
  }
  function isHqDevice() {
    try {
      const r = conn.prepare('SELECT is_hq FROM branches WHERE id = ?').get(deviceBranch());
      return Boolean(r && r.is_hq);
    } catch (_e) { return false; }
  }
  /**
   * نطاق جلسات الإدارة (Batch16 security): الأصل يعرض كل الجلسات بمفاتيحها
   * الكاملة لأي admin — بما فيه admin مربوط بفرع أو على جهاز فرع — فيسرّب
   * مفتاح جلسة المالك ويتيح إنهاء أي جلسة. عندنا: المربوط بفرع يرى جلسات
   * مستخدمي فرعه، وجهاز الفرع يرى جلسات مستخدمي فرعه، وجهاز HQ بلا ربط
   * يرى الكل (إشراف). جلسة الفاعل نفسه دائمًا في النطاق.
   * يرجّع 0 = الكل، أو رقم الفرع المسموح.
   */
  function sessionScopeBranch(actor) {
    if (actor && Number(actor.branchId)) return Number(actor.branchId);
    if (isHqDevice()) return 0;
    return deviceBranch();
  }
  const sessionInScope = (scopeBranch, targetBranchId, isOwn) =>
    isOwn || scopeBranch === 0 || Number(targetBranchId || 0) === scopeBranch;

  /** تدقيق كما `logAudit` عندهم (middleware.js:937) — لا يوقف العملية أبدًا. */
  function logAudit(action, details, userId = null) {
    try {
      const uid = Number.isInteger(Number(userId)) && Number(userId) > 0 ? Number(userId) : null;
      if (uid) {
        const u = userById(uid);
        if (u) {
          conn.prepare(
            `INSERT OR IGNORE INTO users (id, username, password_hash, role, is_active)
             VALUES (?, ?, '!', ?, 1)`
          ).run(uid, String(u.username), ['admin', 'cashier', 'viewer'].includes(baseRoleOf(u)) ? baseRoleOf(u) : 'cashier');
        }
      }
      conn.prepare('INSERT INTO audit_log(action, details, user_id) VALUES (?, ?, ?)')
        .run(action, JSON.stringify(details), uid);
    } catch (_e) { /* السجل لا يغيّر العملية */ }
  }

  // ── جلسات ───────────────────────────────────────────────────────
  function createSession(userId) {
    provision();
    const id = newSessionId();
    const at = now();
    const expires = at + SESSION_IDLE;
    const u = userById(userId);
    conn.prepare(`
      INSERT INTO auth_sessions(id, user_id, created_at, last_seen_at, expires_at, username, display_name, base_role)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(id, Number(userId), at, at, expires,
      u ? u.username : null, u ? (u.full_name || u.username) : null, u ? baseRoleOf(u) : null);
    return { id, createdAt: at, expiresAt: expires };
  }

  /**
   * سبب رفض متوقّع بلا حذف: 'inactive' لو الجلسة موجودة ومستخدمها معطّل/
   * محذوف — بوابة الأصل (`requireAuth`) تردّ 403 لا 401 في هذه الحالة.
   */
  function peekReject(id) {
    provision();
    if (!id) return null;
    const row = conn.prepare('SELECT user_id FROM auth_sessions WHERE id = ?').get(String(id));
    if (!row) return null;
    const user = userById(row.user_id);
    return (!user || !user.is_active) ? 'inactive' : null;
  }

  /**
   * جلسة صالحة أو `null`. المنتهية تُحذف عند القراءة — لا تبقى صفوفًا
   * ميتة، ولا تُقبل مرة أخرى.
   *
   * F8: سقف مطلق صريح — `created_at + MAX_SESSION_AGE` حدٌّ قائم بذاته
   * لا نتيجة جانبية لقصّ التجديد: صفٌّ `expires_at` فيه أبعد من السقف
   * (قديم/معدَّل/ساعة انحرفت) يُرفض ويُحذف متى بلغ السقف، ولا يُقبل
   * لأن انتهاء الخمول لم يحن بعد.
   *
   * `touch:false` (keepalive): تحقق فقط بلا كتابة — نبضة الواجهة
   * الدورية ليست نشاط مستخدم، فلا تُزلّق انتهاء الخمول ولا
   * `last_seen_at`؛ وإلا بقيت جلسة مهجورة حيّة حتى السقف المطلق.
   */
  function session(id, opts) {
    provision();
    if (!id) return null;
    const row = conn.prepare('SELECT * FROM auth_sessions WHERE id = ?').get(String(id));
    if (!row) return null;

    const at = now();
    const absoluteExpiry = Number(row.created_at) + MAX_SESSION_AGE;
    if (at >= Number(row.expires_at) || at >= absoluteExpiry) {
      conn.prepare('DELETE FROM auth_sessions WHERE id = ?').run(String(id));
      return null;
    }

    const user = userById(row.user_id);
    if (!user || !user.is_active) {
      conn.prepare('DELETE FROM auth_sessions WHERE id = ?').run(String(id));
      return null;
    }

    const touch = !opts || opts.touch !== false;
    const nextExpiry = touch
      ? Math.min(absoluteExpiry, at + SESSION_IDLE)
      : Math.min(absoluteExpiry, Number(row.expires_at));
    if (touch) {
      conn.prepare('UPDATE auth_sessions SET last_seen_at = ?, expires_at = ? WHERE id = ?')
        .run(at, nextExpiry, String(id));
    }

    return {
      id: String(id),
      userId: Number(user.id),
      username: user.username,
      snapshotUsername: row.username || user.username,
      displayName: user.full_name || user.username,
      role: baseRoleOf(user),
      branchId: Number(user.branch_id) || 0,
      permissions: permissionsFor(user),
      createdAt: Number(row.created_at),
      lastSeenAt: touch ? at : Number(row.last_seen_at),
      expiresAt: nextExpiry,
    };
  }

  function destroySession(id) {
    provision();
    const info = conn.prepare('DELETE FROM auth_sessions WHERE id = ?').run(String(id));
    return Number(info.changes) > 0;
  }

  /**
   * الساعات الباقية من سقف الجلسة — `remainingHours` في ردّ keepalive عندهم
   * (`db.js:4426`). زمن لا مال، ومكانه هنا لأن الجلسة هنا؛ الجسر ينقل رقمًا
   * جاهزًا ولا يحسب.
   */
  function remainingHours(sess) {
    if (!sess) return 0;
    const left = Number(sess.createdAt) + MAX_SESSION_AGE - now();
    return left > 0 ? Math.floor(left / 3600000) : 0;
  }

  function destroyUserSessions(userId) {
    provision();
    return Number(conn.prepare('DELETE FROM auth_sessions WHERE user_id = ?').run(Number(userId)).changes);
  }

  // ── الدخول ──────────────────────────────────────────────────────
  /**
   * الشكل كما عندهم (`db.js:4212`): نجاح → `{success, sessionId, user}`،
   * فشل → `{error}` بحالة 401/403. والقفل بعد خمس محاولات، 30 دقيقة.
   */
  function login({ username, password, deviceBranchId: deviceBranch }) {
    provision();
    // `reqStr` عندهم (db.js:4231): قصّ الطرفين للنصّين، ورفض خام 400 لكلٍّ وحده.
    const name = typeof username === 'string' ? username.trim() : '';
    const pass = typeof password === 'string' ? password.trim() : '';
    if (!name) return { ok: false, status: 400, error: 'اسم المستخدم مطلوب', raw: true };
    if (!pass) return { ok: false, status: 400, error: 'كلمة المرور مطلوبة', raw: true };
    if (name.length > 64 || pass.length > 256) {
      return { ok: false, status: 401, error: 'اسم المستخدم أو كلمة المرور غير صحيحة' };
    }
    const auditName = name.toUpperCase();

    const user = findUser(name);
    if (!user) {
      verifyPassword(pass, DUMMY_HASH, DUMMY_SALT); // timing parity, no enumeration
      // نفس رسالة كلمة المرور الخاطئة: لا نكشف أي الأسماء موجود.
      logAudit('LOGIN_FAILED', { username: auditName, reason: 'user_not_found' });
      return { ok: false, status: 401, error: 'اسم المستخدم أو كلمة المرور غير صحيحة' };
    }

    if (!user.is_active) {
      logAudit('LOGIN_FAILED', { username: auditName, reason: 'account_inactive' }, user.id);
      return { ok: false, status: 403, error: 'الحساب غير نشط' };
    }

    const at = now();
    if (user.locked_until && at < Number(user.locked_until)) {
      const mins = Math.max(1, Math.ceil((Number(user.locked_until) - at) / 60000));
      return { ok: false, status: 403, error: `الحساب مقفل مؤقتاً. حاول بعد ${mins} دقيقة` };
    }

    if (!verifyPassword(pass, user.password_hash, user.password_salt)) {
      const attempts = Number(user.failed_attempts || 0) + 1;
      if (attempts >= MAX_FAILED) {
        conn.prepare('UPDATE auth_users SET failed_attempts = ?, locked_until = ? WHERE id = ?')
          .run(attempts, at + LOCK_MS, user.id);
        logAudit('ACCOUNT_LOCKED', { username: auditName, failedAttempts: attempts }, user.id);
        return { ok: false, status: 403, error: 'تم قفل الحساب لمدة 30 دقيقة بسبب المحاولات الفاشلة' };
      }
      conn.prepare('UPDATE auth_users SET failed_attempts = ? WHERE id = ?').run(attempts, user.id);
      logAudit('LOGIN_FAILED', { username: auditName, reason: 'wrong_password', failedAttempts: attempts }, user.id);
      return { ok: false, status: 401, error: 'اسم المستخدم أو كلمة المرور غير صحيحة', attempts };
    }

    // 🔒 بوابة فرع الجهاز (db.js:4252): الحساب المربوط بفرع يدخل من جهاز
    // فرعه فقط؛ `branch_id = 0` = كل الفروع. عندهم الفحص **قبل** كلمة
    // المرور فيسرّب اسم فرع الحساب لمن يعرف اسم المستخدم فقط — هنا بعد
    // التحقق منها: نفس الرفض 403 ونفس الرسالة لمن أثبت كلمته، ولا تسريب
    // قبلها. عزل المستخدم المربوط (useBranch) لا يُمسّ: هذه بوابة إضافية.
    const boundBranch = Number(user.branch_id) || 0;
    const devBranch = deviceBranch == null ? deviceBranchId() : Number(deviceBranch);
    if (boundBranch !== 0 && boundBranch !== devBranch) {
      let branchName = boundBranch;
      try {
        const bn = conn.prepare('SELECT name FROM branches WHERE id = ?').get(boundBranch);
        if (bn && bn.name) branchName = bn.name;
      } catch (_e) { /* الاسم للعرض فقط */ }
      logAudit('LOGIN_BLOCKED_WRONG_BRANCH',
        { username: auditName, userBranch: boundBranch, deviceBranch: devBranch });
      return {
        ok: false, status: 403,
        error: `الحساب ده تابع لفرع «${branchName}» — مايقدرش يدخل من الجهاز ده.`,
      };
    }

    conn.prepare(`
      UPDATE auth_users
      SET failed_attempts = 0, locked_until = NULL, last_login_at = datetime('now','localtime')
      WHERE id = ?
    `).run(user.id);

    const sess = createSession(user.id);
    logAudit('LOGIN_SUCCESS', { username: auditName }, user.id); // Audit-D78: لا مفتاح جلسة في سجل يُقرأ
    const fresh = userById(user.id);
    return {
      ok: true,
      sessionId: sess.id,
      user: {
        id: fresh.id,
        username: fresh.username,
        displayName: fresh.full_name || fresh.username,
        role: baseRoleOf(fresh),
        permissions: permissionsFor(fresh),
        last_login: fresh.last_login_at,
      },
    };
  }

  /** عدد المستخدمين النشطين — لفحص حدّ الترخيص (`license/check-user-limit`). */
  function activeUserCount() {
    provision();
    const row = conn.prepare('SELECT COUNT(*) AS n FROM auth_users WHERE is_active = 1').get();
    return row ? Number(row.n) : 0;
  }

  /**
   * دخول المالك بالبريد (`auth/owner-login`، db.js:2727 عندهم).
   *
   * عندهم التحقق من البريد وكلمته على خادم الشركة الأم، والجلسة تُفتح
   * لمدير الجهاز المختار. تيمو لا يملك حساب مالك خارجيًا يتحقق منه،
   * ولا يخترع نجاحًا: البريد هنا بريد حساب المدير المحلي المضبوط عند
   * الإعداد (`owner_email`)، وكلمته كلمة الحساب المحلية نفسها بنفس
   * قفل المحاولات — فلا باب أضعف من الدخول بالاسم، وبريد المحل
   * (`mobile_link_email`) لا يُستشار ولا يُستبدل به.
   *
   * الشكل كما عندهم: نجاح `{success, sessionId, user}`، وتعدّد مديرين
   * بنفس البريد وكلمة مطابقة `{success:false, needsPick, admins}` —
   * لكن الاختيار عندنا **بعد** التحقق من الكلمة لا قبله، فلا تُسرَّب
   * أسماء المديرين لمن لم يثبت شيئًا (تشديد معلن). النجاح يفكّ قفل
   * الحساب المؤقت كما عندهم (مسار استرجاع)، والفشل يُخنق بالمصدر
   * 5 ← 15 دقيقة فوق عدّاد الحساب نفسه. التدقيق بلا بريد.
   */
  function ownerLogin({ email, password, userId, source } = {}) {
    provision();
    const at = now();
    const throttleKey = typeof source === 'string' && source ? source.slice(0, 128) : 'local';
    const lockMs = ownerLoginLockRemainingMs(throttleKey, at);
    if (lockMs > 0) {
      logAudit('LOGIN_FAILED_OWNER_EMAIL', { reason: 'rate_limited' });
      return {
        ok: false, rateLimited: true,
        error: `محاولات كتير. حاول بعد ${Math.ceil(lockMs / 60000)} دقيقة`,
      };
    }
    const cleanEmail = typeof email === 'string' ? email.trim().toLowerCase() : '';
    const pass = typeof password === 'string' ? password.trim() : '';
    if (!cleanEmail || !pass) {
      return { ok: false, error: 'البريد وكلمة المرور مطلوبين' };
    }
    if (cleanEmail.length > 254 || pass.length > 256 || !OWNER_EMAIL_RE.test(cleanEmail)) {
      noteOwnerLoginFail(throttleKey, at);
      logAudit('LOGIN_FAILED_OWNER_EMAIL', { reason: 'bad_credentials' });
      return { ok: false, error: 'البريد أو كلمة المرور غلط.', code: 'bad_credentials' };
    }

    // مديرو هذا الجهاز وحدهم (فرع 0 أو فرع الجهاز) كما `_deviceAdmins`
    // عندهم — بريد مدير فرع آخر لا يفتح جلسة من هنا.
    const admins = conn.prepare(`
      SELECT u.*, COALESCE(u.base_role, r.name) AS base_role_eff
      FROM auth_users u JOIN auth_roles r ON r.id = u.role_id
      WHERE COALESCE(u.base_role, r.name) = 'admin' AND u.is_active = 1
        AND (COALESCE(u.branch_id, 0) = 0 OR u.branch_id = ?)
      ORDER BY u.id ASC
    `).all(deviceBranchId());
    if (!admins.length) {
      return { ok: false, error: 'مافيش حساب مدير نشط على الجهاز ده.' };
    }
    const byEmail = admins.filter(
      (u) => typeof u.owner_email === 'string' && u.owner_email.toLowerCase() === cleanEmail);
    if (!byEmail.length) {
      verifyPassword(pass, DUMMY_HASH, DUMMY_SALT); // timing parity
      noteOwnerLoginFail(throttleKey, at);
      logAudit('LOGIN_FAILED_OWNER_EMAIL', { reason: 'not_owner' });
      return { ok: false, error: 'البريد أو كلمة المرور غلط.', code: 'bad_credentials' };
    }

    const matched = byEmail.filter(
      (u) => verifyPassword(pass, u.password_hash, u.password_salt));
    if (!matched.length) {
      // عدّاد الحساب نفسه كما الدخول بالاسم: الفشل يُنسب لحساب البريد
      // الأول، وقفله لا يمنع مسار الاسترجاع هذا من المحاولة الصحيحة.
      const target = byEmail[0];
      const attempts = Number(target.failed_attempts || 0) + 1;
      try {
        if (attempts >= MAX_FAILED) {
          conn.prepare('UPDATE auth_users SET failed_attempts = ?, locked_until = ? WHERE id = ?')
            .run(attempts, at + LOCK_MS, target.id);
          logAudit('ACCOUNT_LOCKED',
            { username: String(target.username).toUpperCase(), failedAttempts: attempts }, target.id);
        } else {
          conn.prepare('UPDATE auth_users SET failed_attempts = ? WHERE id = ?')
            .run(attempts, target.id);
        }
      } catch (_e) { /* العدّاد لا يحوّل الرفض إلى قبول */ }
      noteOwnerLoginFail(throttleKey, at);
      logAudit('LOGIN_FAILED_OWNER_EMAIL', { reason: 'bad_credentials' }, target.id);
      return { ok: false, error: 'البريد أو كلمة المرور غلط.', code: 'bad_credentials' };
    }

    let target = matched[0];
    if (matched.length > 1) {
      if (userId === undefined || userId === null || userId === '') {
        return {
          ok: false, needsPick: true,
          admins: matched.map((a) => ({
            id: Number(a.id), username: a.username, displayName: a.full_name || a.username,
          })),
        };
      }
      target = matched.find((a) => Number(a.id) === Number(userId)) || null;
      if (!target) {
        return { ok: false, error: 'المستخدم المختار مش مدير نشط على الجهاز ده.' };
      }
    } else if (userId !== undefined && userId !== null && userId !== ''
        && Number(userId) !== Number(target.id)) {
      return { ok: false, error: 'المستخدم المختار مش مدير نشط على الجهاز ده.' };
    }

    conn.prepare(`
      UPDATE auth_users
      SET failed_attempts = 0, locked_until = NULL, last_login_at = datetime('now','localtime')
      WHERE id = ?
    `).run(target.id);
    ownerLoginThrottle.delete(throttleKey);
    const sess = createSession(target.id);
    const fresh = userById(target.id);
    logAudit('LOGIN_SUCCESS_OWNER_EMAIL',
      { username: String(target.username).toUpperCase() }, target.id);
    return {
      ok: true,
      sessionId: sess.id,
      user: {
        id: Number(fresh.id),
        username: fresh.username,
        displayName: fresh.full_name || fresh.username,
        role: baseRoleOf(fresh),
        permissions: permissionsFor(fresh),
      },
    };
  }

  /** أول مالك — للتنصيب. يرفض إن وُجد أي مستخدم، فلا يُنشئ مالكًا ثانيًا. */
  function createFirstOwner({ username, password, fullName, branchId = 0, email }) {
    provision();
    if (userCount() > 0) return { ok: false, status: 409, error: 'الإعداد مكتمل بالفعل' };
    const created = createUser({ username, password, fullName, role: 'admin', branchId, email });
    const sess = createSession(created.id);
    return { ok: true, sessionId: sess.id, user: { id: created.id, username: created.username, role: 'admin' } };
  }

  /**
   * `users/setup-admin` بعد التنصيب — مدير قائم يعيد ضبط حساب المدير الأول
   * (اسم/كلمة/اسم عرض)، كما عندهم (`UPDATE … WHERE id = 1 OR username =
   * 'admin'` db.js:4113). فروق مقصودة أشدّ: الهدف أول **مدير** فقط (لا
   * حساب كاشير صادف id=1 ولا صفّان معًا)، كلمة ≥4، اسم مكرر 400 نظيف لا
   * 500 من قيد UNIQUE، وجلسات الهدف تُلغى عند تغيير الكلمة (عندهم تبقى).
   * حارس «مدير فقط/فرع الشركة» في المعالج قبل النداء.
   */
  function setupAdmin({ username, password, fullName, actor, email } = {}) {
    provision();
    const name = validIdentity(username, 64);
    if (!name) {
      return { ok: false, status: 400, error: 'اسم المستخدم وكلمة المرور مطلوبان وبلا رموز ترميز' };
    }
    // بريد حاضر يُضبط (أو يُمسح بفراغ صريح)، وغائب لا يمسّ المضبوط.
    const ownerEmail = email === undefined ? undefined : validOwnerEmail(email);
    if (ownerEmail === false) return { ok: false, status: 400, error: 'البريد غير صحيح' };
    const pass = validPasswordValue(password);
    if (!pass) return { ok: false, status: 400, error: 'كلمة المرور: 4 أحرف على الأقل و256 على الأكثر' };
    const display = fullName == null || fullName === '' ? 'المدير' : validIdentity(fullName, 200);
    if (!display) return { ok: false, status: 400, error: 'الاسم المعروض غير صحيح' };
    const target = conn.prepare(`
      SELECT u.id, u.username FROM auth_users u JOIN auth_roles r ON r.id = u.role_id
      WHERE COALESCE(u.base_role, r.name) = 'admin' ORDER BY u.id ASC LIMIT 1`).get();
    if (!target) return { ok: false, status: 404, error: 'المستخدم غير موجود' };
    const dupe = conn.prepare(
      'SELECT id FROM auth_users WHERE UPPER(username) = UPPER(?) AND id != ?').get(name, target.id);
    if (dupe) return { ok: false, status: 400, error: 'اسم المستخدم موجود بالفعل' };
    const { hash, salt } = hashPassword(pass);
    // إعادة ضبط بيد مدير قائم تُحيي الحساب: تفعيل + فكّ قفل وتصفير
    // المحاولات — وإلا بقي «أُعيد ضبطه» وهو معطّل/مقفل لا يدخل.
    conn.prepare(`
      UPDATE auth_users SET username = ?, password_hash = ?, password_salt = ?, full_name = ?,
        is_active = 1, failed_attempts = 0, locked_until = NULL
        ${ownerEmail === undefined ? '' : ', owner_email = ?'}
      WHERE id = ?`).run(
      ...(ownerEmail === undefined
        ? [name, hash, salt, display, target.id]
        : [name, hash, salt, display, ownerEmail, target.id]));
    destroyUserSessions(target.id);
    logAudit('SETUP_ADMIN_RESET',
      { username: name.toUpperCase(), by: actor && actor.username ? String(actor.username).toUpperCase() : null },
      actor && actor.userId ? actor.userId : target.id);
    return { ok: true, id: Number(target.id) };
  }

  // ══════════════════════════════════════════════════════════════════
  // شاشة المستخدمين — القراءة والكتابة على `auth_users`
  // ══════════════════════════════════════════════════════════════════
  /**
   * صفّ المستخدم بشكلهم — **بلا `password_hash`**.
   *
   * الأعمدة من `db.js:23176` (GET /users) حرفًا: id · username ·
   * display_name · role · is_active · last_login · created_at ·
   * employee_id · employee_name · work_branch_id · work_branch_name.
   * العمودان `employee_name` و`work_branch_name` يُحسبان من جدوليهم
   * (`employees` و`branches`) كما عندهم، لا يُخزّنان هنا.
   */
  const USER_ROW = `
    SELECT u.id, u.username, u.full_name AS display_name, COALESCE(u.base_role, r.name) AS role,
           u.is_active, u.last_login_at AS last_login, u.created_at,
           u.employee_id, e.name AS employee_name,
           COALESCE(u.branch_id, 0) AS work_branch_id,
           (SELECT b.name FROM branches b WHERE b.id = u.branch_id) AS work_branch_name
    FROM auth_users u
    JOIN auth_roles r ON r.id = u.role_id
    LEFT JOIN employees e ON e.id = u.employee_id
  `;

  /**
   * Batch19 cluster C — نطاق قائمة المستخدمين كما `usersVisibleCond`
   * (db.js:1695) مع تشديد أمني معلن: جهاز غير رئيسي = فرع الجهاز فقط
   * (كما الأصل)، وجهاز رئيسي بلا ربط = `IN (0, target)` أو الكل مع
   * `branch_scope=all` (كما الأصل حرفًا، إشراف HQ). أما المدير المربوط
   * بفرع فالأصل يعامله بفرع الجهاز فيرى حسابات الشركة/الرئيسي — عندنا
   * فرعه وحده فقط (PARTIAL-security معلن)، ولا يوسّعه `branch_scope`.
   */
  function listUsers(actor = {}, url = null) {
    provision();
    // كما الأصل (db.js:23224): من لا last_login له يُملأ من created_at.
    conn.prepare('UPDATE auth_users SET last_login_at = created_at WHERE last_login_at IS NULL').run();
    const bound = Number(actor && actor.branchId) || 0;
    if (bound > 0) {
      return conn.prepare(`${USER_ROW} WHERE COALESCE(u.branch_id, 0) = ? ORDER BY u.id`).all(bound);
    }
    const me = deviceBranch();
    if (!isHqDevice()) {
      return conn.prepare(`${USER_ROW} WHERE COALESCE(u.branch_id, 0) = ? ORDER BY u.id`).all(me);
    }
    const raw = String(
      (url && url.searchParams && url.searchParams.get('branch_scope'))
      || (url && url.__scope) || ''
    );
    if (raw === 'all') return conn.prepare(`${USER_ROW} ORDER BY u.id`).all();
    const target = /^\d+$/.test(raw) ? Number(raw) : me;
    return conn.prepare(
      `${USER_ROW} WHERE COALESCE(u.branch_id, 0) IN (0, ?) ORDER BY u.id`
    ).all(target);
  }

  /** إنشاء من شاشة المستخدمين — الدور يُحلّ من `auth_roles` لا من قائمة هنا. */
  function adminCreateUser({ username, password, displayName, role, employeeId, workBranchId, actor, email }) {
    provision();
    // كما الأصل (db.js:23257): الاسم يُخزَّن بحروف كبيرة.
    const rawName = validIdentity(username, 64);
    const name = rawName ? rawName.toUpperCase() : '';
    if (!name) return { ok: false, status: 400, error: 'اسم المستخدم مطلوب وبلا رموز ترميز' };
    const pass = validPasswordValue(password);
    if (!pass) {
      return { ok: false, status: 400, error: 'كلمة المرور مطلوبة (4 أحرف على الأقل و256 على الأكثر)' };
    }
    if (employeeId !== undefined && employeeId !== null && employeeId !== '') {
      if (!Number.isInteger(employeeId) || employeeId <= 0
          || !conn.prepare('SELECT id FROM employees WHERE id = ?').get(employeeId)) {
        return { ok: false, status: 400, error: 'الموظف غير موجود' };
      }
    }
    if (workBranchId !== undefined && workBranchId !== null && workBranchId !== ''
        && (!Number.isInteger(workBranchId) || workBranchId < 0)) {
      return { ok: false, status: 400, error: 'فرع العمل غير صحيح' };
    }
    const roleRow = roleByName(role || 'cashier');
    if (!roleRow) return { ok: false, status: 400, error: `دور غير معروف: ${role}` };

    // Audit-B: اسم عرض ضخم وفرع غير موجود كانا يُقبلان (حساب يتيم لا يدخل).
    const display = displayName == null || displayName === '' ? name : validIdentity(displayName, 200);
    if (!display) return { ok: false, status: 400, error: 'الاسم المعروض غير صحيح' };
    const dupe = conn.prepare('SELECT id FROM auth_users WHERE UPPER(username) = UPPER(?)').get(name);
    if (dupe) return { ok: false, status: 400, error: 'اسم المستخدم موجود بالفعل' };
    const ownerEmail = validOwnerEmail(email);
    if (ownerEmail === false) return { ok: false, status: 400, error: 'البريد غير صحيح' };

    // فرع العمل كما الأصل (db.js:23267): صريح إن حُدّد، وإلا الأدمن =
    // كل الفروع (0) وغيره = فرع الجهاز (على HQ = 1)؛ وجهاز الفرع يفرض
    // فرعه دائمًا. تشديد معلن (PARTIAL-security): المدير المربوط بفرع
    // يُفرض فرعه هو مهما طلب — لا حساب «كل الفروع» ولا فرع آخر منه،
    // حتى وهو على جهاز HQ (الأصل يسمح له بذلك من جهاز HQ).
    const newRole = role || 'cashier';
    let workBranch = workBranchId !== undefined && workBranchId !== null && workBranchId !== ''
      ? workBranchId
      : (newRole === 'admin' ? 0 : deviceBranch());
    if (!isHqDevice()) workBranch = deviceBranch();
    const bound = Number(actor && actor.branchId) || 0;
    if (bound > 0) workBranch = bound;
    if (workBranch > 0 && !conn.prepare('SELECT id FROM branches WHERE id = ?').get(workBranch)) {
      return { ok: false, status: 400, error: 'فرع العمل غير موجود' };
    }

    const { hash, salt } = hashPassword(pass);
    const linkedEmployeeId = employeeId === undefined || employeeId === null || employeeId === ''
      ? null : employeeId;
    const info = conn.prepare(`
      INSERT INTO auth_users(username, password_hash, password_salt, full_name, role_id, branch_id, employee_id, is_active, base_role, owner_email)
      VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?)
    `).run(
      name, hash, salt, display, roleRow.id,
      workBranch,
      linkedEmployeeId,
      BASE_ROLES.includes(roleRow.name) ? roleRow.name : 'cashier',
      ownerEmail
    );
    // كما الأصل (db.js:23281): USER_CREATED بفاعل الإنشاء.
    logAudit('USER_CREATED', { username: name, role: newRole, employee_id: linkedEmployeeId },
      actor && actor.userId);
    return { ok: true, id: Number(info.lastInsertRowid), role: roleRow.name };
  }

  /**
   * تعديل — كل حقل يُحدَّث وحده، وكلمة المرور تمرّ بنفس مسار الدخول
   * (`hashPassword`)، لا بمسار ثانٍ.
   */
  function adminUpdateUser(id, patch, actor = {}) {
    provision();
    const userId = Number(id);
    const current = conn.prepare(`
      SELECT u.*, COALESCE(u.base_role, r.name) AS base_role_eff
      FROM auth_users u JOIN auth_roles r ON r.id = u.role_id WHERE u.id = ?`).get(userId);
    if (!current) return { ok: false, status: 404, error: 'المستخدم غير موجود' };
    patch = patch && typeof patch === 'object' ? patch : {};
    // Audit-D78: مدير مربوط بفرع يعدّل مستخدمي فرعه فقط، ولا يمنح admin
    // ولا ينقل حسابًا لفرع آخر/لكل الفروع. بلا actor (نداء داخلي) لا قيد فرع.
    const bound = Number(actor && actor.branchId) || 0;
    if (bound > 0 && Number(current.branch_id) !== bound) {
      return { ok: false, status: 403, error: 'المستخدم ده مش تابع لفرعك' };
    }
    const activeAdmins = () => Number(conn.prepare(`
      SELECT COUNT(*) AS c FROM auth_users u JOIN auth_roles r ON r.id = u.role_id
      WHERE COALESCE(u.base_role, r.name) = 'admin' AND u.is_active = 1`).get().c);
    const activeCompanyAdmins = () => Number(conn.prepare(`
      SELECT COUNT(*) AS c FROM auth_users u JOIN auth_roles r ON r.id = u.role_id
      WHERE COALESCE(u.base_role, r.name) = 'admin' AND u.is_active = 1
        AND COALESCE(u.branch_id, 0) = 0`).get().c);
    const sets = [];
    const args = [];
    let killSessions = false;

    if (patch.username !== undefined && patch.username !== null && patch.username !== '') {
      const name = validIdentity(patch.username, 64);
      if (!name) return { ok: false, status: 400, error: 'اسم المستخدم غير صحيح' };
      const dupe = conn.prepare('SELECT id FROM auth_users WHERE UPPER(username) = UPPER(?) AND id != ?').get(name, userId);
      if (dupe) return { ok: false, status: 400, error: 'اسم المستخدم موجود بالفعل' };
      sets.push('username = ?'); args.push(name);
    }
    if (patch.display_name !== undefined) {
      const display = patch.display_name === null ? null : validIdentity(patch.display_name, 200);
      if (patch.display_name !== null && !display) {
        return { ok: false, status: 400, error: 'الاسم المعروض غير صحيح' };
      }
      sets.push('full_name = ?'); args.push(display);
    }
    let nextBaseRole = current.base_role_eff;
    if (patch.role !== undefined) {
      const roleRow = roleByName(patch.role);
      if (!roleRow) return { ok: false, status: 400, error: `دور غير معروف: ${patch.role}` };
      if (bound > 0 && roleRow.name === 'admin' && current.base_role_eff !== 'admin') {
        return { ok: false, status: 403, error: 'مدير الفرع لا يمنح صلاحية مدير نظام' };
      }
      sets.push('role_id = ?'); args.push(roleRow.id);
      if (BASE_ROLES.includes(roleRow.name)) {
        sets.push('base_role = ?'); args.push(roleRow.name); nextBaseRole = roleRow.name;
      }
    }
    let nextActive = Number(current.is_active) ? 1 : 0;
    if (patch.is_active !== undefined) {
      if (!(patch.is_active === true || patch.is_active === false
          || patch.is_active === 0 || patch.is_active === 1)) {
        return { ok: false, status: 400, error: 'حالة التفعيل غير صحيحة' };
      }
      nextActive = patch.is_active === true || patch.is_active === 1 ? 1 : 0;
      sets.push('is_active = ?'); args.push(nextActive);
      if (!nextActive) killSessions = true;
    }
    // آخر مدير نشط لا يُنزَّل ولا يُعطَّل — وإلا قُفلت الشركة بره نظامها.
    // وآخر مدير شركة (غير مربوط) كذلك ولو بقي مديرو فروع: تنزيله يترك
    // الشركة بلا إدارة عابرة للفروع.
    if (current.base_role_eff === 'admin' && Number(current.is_active) === 1
        && (nextBaseRole !== 'admin' || nextActive === 0)) {
      if (activeAdmins() <= 1) {
        return { ok: false, status: 400, error: 'لا يمكن تنزيل أو تعطيل آخر مدير نشط' };
      }
      if (Number(current.branch_id) === 0 && activeCompanyAdmins() <= 1) {
        return { ok: false, status: 400, error: 'لا يمكن تنزيل أو تعطيل آخر مدير على مستوى الشركة' };
      }
    }
    if (patch.employee_id !== undefined) {
      const empId = patch.employee_id === null || patch.employee_id === '' ? null : patch.employee_id;
      if (empId !== null && (!Number.isInteger(empId) || empId <= 0
          || !conn.prepare('SELECT id FROM employees WHERE id = ?').get(empId))) {
        return { ok: false, status: 400, error: 'الموظف غير موجود' };
      }
      sets.push('employee_id = ?'); args.push(empId);
    }
    if (patch.work_branch_id !== undefined) {
      const wb = patch.work_branch_id;
      if (!Number.isInteger(wb) || wb < 0) return { ok: false, status: 400, error: 'فرع العمل غير صحيح' };
      if (wb > 0 && Number(current.branch_id) === 0 && current.base_role_eff === 'admin'
          && Number(current.is_active) === 1 && nextBaseRole === 'admin' && nextActive === 1
          && activeCompanyAdmins() <= 1) {
        return { ok: false, status: 400, error: 'لا يمكن ربط آخر مدير على مستوى الشركة بفرع' };
      }
      if (bound > 0 && wb !== bound) return { ok: false, status: 403, error: 'مدير الفرع لا ينقل حسابًا لفرع آخر' };
      if (wb > 0 && !conn.prepare('SELECT id FROM branches WHERE id = ?').get(wb)) {
        return { ok: false, status: 400, error: 'فرع العمل غير موجود' };
      }
      sets.push('branch_id = ?'); args.push(wb);
      // F9: نقل الحساب لفرع آخر (أو فكّ ربطه/ربطه) يُلغي جلساته
      // القائمة — جلسة أُنشئت بنطاق فرع لا تعيش بعد نقل صاحبها منه.
      // نفس الفرع صراحةً لا يمسّ الجلسات.
      if (wb !== Number(current.branch_id)) killSessions = true;
    }
    if (patch.email !== undefined) {
      const ownerEmail = validOwnerEmail(patch.email);
      if (ownerEmail === false) return { ok: false, status: 400, error: 'البريد غير صحيح' };
      sets.push('owner_email = ?'); args.push(ownerEmail);
    }
    if (patch.password !== undefined && patch.password !== '') {
      const pw = validPasswordValue(patch.password);
      if (!pw) {
        return { ok: false, status: 400, error: 'كلمة المرور: 4 أحرف على الأقل و256 على الأكثر' };
      }
      const { hash, salt } = hashPassword(pw);
      sets.push('password_hash = ?', 'password_salt = ?');
      args.push(hash, salt);
      killSessions = true;
    }

    if (!sets.length) return { ok: true, changed: 0 };
    args.push(userId);
    conn.prepare(`UPDATE auth_users SET ${sets.join(', ')} WHERE id = ?`).run(...args);
    if (killSessions) destroyUserSessions(userId);
    return { ok: true, changed: sets.length };
  }

  /** حذف — يرفض حذف النفس، ويرفض حذف آخر مدير نشط، ومدير الفرع لفرعه فقط. */
  function adminDeleteUser(id, actorId, actor = {}) {
    provision();
    const userId = Number(id);
    if (userId === Number(actorId)) {
      return { ok: false, status: 400, error: 'لا يمكنك حذف حسابك الخاص' };
    }
    const target = conn.prepare(`
      SELECT u.id, u.branch_id, COALESCE(u.base_role, r.name) AS role FROM auth_users u JOIN auth_roles r ON r.id = u.role_id WHERE u.id = ?
    `).get(userId);
    if (!target) return { ok: false, status: 404, error: 'المستخدم غير موجود' };
    const bound = Number(actor && actor.branchId) || 0;
    if (bound > 0 && Number(target.branch_id) !== bound) {
      return { ok: false, status: 403, error: 'المستخدم ده مش تابع لفرعك' };
    }

    if (target.role === 'admin') {
      const admins = conn.prepare(`
        SELECT COUNT(*) AS c FROM auth_users u JOIN auth_roles r ON r.id = u.role_id
        WHERE COALESCE(u.base_role, r.name) = 'admin' AND u.is_active = 1
      `).get();
      if (Number(admins.c) <= 1) {
        return { ok: false, status: 400, error: 'لا يمكن حذف آخر مدير على مستوى الشركة' };
      }
      if (Number(target.branch_id) === 0) {
        const company = conn.prepare(`
          SELECT COUNT(*) AS c FROM auth_users u JOIN auth_roles r ON r.id = u.role_id
          WHERE COALESCE(u.base_role, r.name) = 'admin' AND u.is_active = 1
            AND COALESCE(u.branch_id, 0) = 0
        `).get();
        if (Number(company.c) <= 1) {
          return { ok: false, status: 400, error: 'لا يمكن حذف آخر مدير على مستوى الشركة' };
        }
      }
    }

    destroyUserSessions(userId);
    conn.prepare('DELETE FROM auth_users WHERE id = ?').run(userId);
    return { ok: true };
  }

  /** `users/update-login` — يكتب `last_login_at` للمستخدم الحالي وحده. */
  function touchLastLogin(userId, value) {
    provision();
    if (!value) return { ok: true, changed: 0 };
    // القيمة كما هي (ربط sqlite عندهم): الرقم يُخزَّن نصًّا بألفة العمود،
    // والكائن يرمي — لا تحويل صامت إلى '[object Object]'.
    conn.prepare('UPDATE auth_users SET last_login_at = ? WHERE id = ?')
      .run(value, Number(userId));
    return { ok: true, changed: 1 };
  }

  // ══════════════════════════════════════════════════════════════════
  // شاشة المستخدمين — تبويبا «الجلسات» و«سجل التدقيق»، وقراءة حساب واحد.
  // كلها من جداولنا، بنفس أسماء الحقول التي تقرأها `users-manager.js`.
  // ══════════════════════════════════════════════════════════════════

  /**
   * صلاحيات مخصّصة لكل مستخدم — كما 4.3.1 (`user_permissions`) وكما
   * تعرض الواجهة. كانت تُردّ 409 والواجهة تبتلع الخطأ وتُظهر نجاحًا،
   * فالمدير يظن أنه منح صلاحية ولم يُمنح شيء. التحقق صارم ضد التصعيد:
   * لا `*`، لا مورد/صفحة/قدرة مجهولة، وموارد إدارة المستخدمين
   * والإعدادات وقدراتهما لمدير الشركة وحده لا لمدير فرع.
   */
  function setUserPermissions(userId, input, actor) {
    provision();
    const user = userById(userId);
    if (!user) return { ok: false, status: 404, error: 'المستخدم غير موجود' };
    const bound = Number(actor && actor.branchId) || 0;
    if (bound > 0 && Number(user.branch_id) !== bound) {
      return { ok: false, status: 403, error: 'المستخدم ده مش تابع لفرعك' };
    }
    if (baseRoleOf(user) === 'admin') {
      return { ok: false, status: 400, error: 'المدير صلاحياته كاملة — لا استثناء فردي له' };
    }
    const p = input && typeof input === 'object' ? input : null;
    if (!p || !Array.isArray(p.pages) || !p.resources || typeof p.resources !== 'object'
        || !p.capabilities || typeof p.capabilities !== 'object') {
      return { ok: false, status: 400, error: 'شكل الصلاحيات غير صحيح' };
    }
    const knownPages = new Set(catalogue.pages || []);
    const knownRes = new Set(catalogue.resources || []);
    const knownCaps = new Set(catalogue.capabilities || []);
    const pages = [...new Set(p.pages.map(String))];
    if (pages.some((x) => !knownPages.has(x))) {
      return { ok: false, status: 400, error: 'صفحة صلاحية غير معروفة' };
    }
    const homePage = String(p.homePage || pages[0] || 'pos.html');
    if (!knownPages.has(homePage)) {
      return { ok: false, status: 400, error: 'الصفحة الرئيسية غير معروفة' };
    }
    const resources = {};
    for (const [res, acts] of Object.entries(p.resources)) {
      if (!knownRes.has(res) || !acts || typeof acts !== 'object') {
        return { ok: false, status: 400, error: `مورد صلاحية غير معروف: ${res}` };
      }
      resources[res] = {
        read: acts.read === true, write: acts.write === true, delete: acts.delete === true,
      };
    }
    const capabilities = {};
    for (const [cap, val] of Object.entries(p.capabilities)) {
      if (cap === 'maxDiscountPercent') {
        const n = Number(val);
        if (!Number.isFinite(n) || n < 0 || n > 100) {
          return { ok: false, status: 400, error: 'نسبة الخصم غير صحيحة' };
        }
        capabilities[cap] = n;
        continue;
      }
      if (!knownCaps.has(cap)) {
        return { ok: false, status: 400, error: `قدرة غير معروفة: ${cap}` };
      }
      capabilities[cap] = val === true;
    }
    if (bound > 0) {
      const sensitive = (resources.users && (resources.users.read || resources.users.write || resources.users.delete))
        || (resources.settings && resources.settings.write)
        || capabilities.canManageUsers || capabilities.canEditSettings;
      if (sensitive) {
        return { ok: false, status: 403, error: 'منح صلاحيات الإدارة لمدير الشركة فقط' };
      }
    }
    const clean = { homePage, pages, resources, capabilities };
    // صف مرآة في users لمفتاح user_permissions الخارجي
    try {
      conn.prepare(`INSERT OR IGNORE INTO users (id, username, password_hash, role, is_active)
                    VALUES (?, ?, '!', ?, 1)`)
        .run(Number(user.id), String(user.username),
          ['admin', 'cashier', 'viewer'].includes(baseRoleOf(user)) ? baseRoleOf(user) : 'cashier');
    } catch (_e) { /* المرآة قد توجد */ }
    conn.prepare(`INSERT INTO user_permissions(user_id, permissions_json, updated_at)
                  VALUES (?, ?, datetime('now','localtime'))
                  ON CONFLICT(user_id) DO UPDATE SET
                    permissions_json = excluded.permissions_json,
                    updated_at = excluded.updated_at`)
      .run(Number(user.id), JSON.stringify(clean));
    logAudit('USER_PERMISSIONS_SET', { username: user.username, by: actor && actor.username },
      actor && actor.userId);
    return { ok: true, permissions: clean, isCustom: true };
  }

  function resetUserPermissions(userId, actor) {
    provision();
    const user = userById(userId);
    if (!user) return { ok: false, status: 404, error: 'المستخدم غير موجود' };
    const bound = Number(actor && actor.branchId) || 0;
    if (bound > 0 && Number(user.branch_id) !== bound) {
      return { ok: false, status: 403, error: 'المستخدم ده مش تابع لفرعك' };
    }
    const info = conn.prepare('DELETE FROM user_permissions WHERE user_id = ?').run(Number(user.id));
    logAudit('USER_PERMISSIONS_RESET', { username: user.username, by: actor && actor.username },
      actor && actor.userId);
    return { ok: true, removed: Number(info.changes) > 0, isCustom: false };
  }

  /**
   * GET /sessions — db.js:4454. ردّهم `{sessions:[…]}`. انحراف أمني
   * مقصود: `sessionKey` عندهم المعرّف الكامل (bearer قابل لإعادة
   * الاستخدام)؛ عندنا بصمته غير الحسّاسة، و`sessionId` أول ٨ منها.
   *
   * عندهم الجلسات `Map` في الذاكرة؛ عندنا جدول `auth_sessions`. نفس الحقول،
   * والمدة تُحسب في SQL لا في JS.
   */
  function listSessions(currentSid, actor) {
    provision();
    const at = now();
    const scopeBranch = sessionScopeBranch(actor);
    const rows = conn.prepare(`
      SELECT s.id, s.user_id, s.created_at, s.last_seen_at, s.expires_at,
             COALESCE(s.username, u.username) AS username,
             COALESCE(s.display_name, u.full_name) AS full_name,
             COALESCE(s.base_role, u.base_role, r.name) AS role,
             u.branch_id AS target_branch_id,
             CAST((? - s.created_at) AS INTEGER) AS duration
      FROM auth_sessions s
      JOIN auth_users u ON u.id = s.user_id
      JOIN auth_roles r ON r.id = u.role_id
      WHERE s.expires_at > ? AND s.created_at + ? > ? AND u.is_active = 1
      ORDER BY s.created_at ASC, s.rowid ASC
    `).all(at, at, MAX_SESSION_AGE, at);

    return rows
      .filter((r) => sessionInScope(scopeBranch, r.target_branch_id,
        String(r.id) === String(currentSid || '')))
      .map((r) => ({
        sessionId: `${sessionRef(r.id).slice(0, 8)}...`,
        sessionKey: sessionRef(r.id),
        userId: Number(r.user_id),
        username: r.username,
        displayName: r.full_name || r.username,
        role: r.role,
        loginTime: Number(r.created_at),
        lastActivity: Number(r.last_seen_at),
        duration: Number(r.duration) || 0,
        isCurrent: String(r.id) === String(currentSid || ''),
      }));
  }

  /**
   * POST /session-terminate — db.js:4502.
   * `{session_key}` أو `{user_id}` أو `{all:true}`؛ و«الكل» يستثني جلستي
   * (الأدمن ما يطردش نفسه بالغلط). التحقق والأخطاء حرفيًا كما الأصل:
   * بلا محدّد 400، مفتاح/مستخدم بلا جلسة 404، `user_id` غير صالح
   * `posInt` خام 400. النطاق كما `listSessions` (security): خارج النطاق
   * يبدو غير موجود 404 بلا كشف.
   */
  function terminateSessions(body, currentSid, actor) {
    provision();
    const p = body; // null يرمي TypeError كما الأصل (db.js:4512) ← 500
    const scopeBranch = sessionScopeBranch(actor);
    const rows = conn.prepare(`
      SELECT s.id, s.user_id, u.branch_id AS target_branch_id
      FROM auth_sessions s JOIN auth_users u ON u.id = s.user_id
    `).all();
    const inScope = (r) => sessionInScope(scopeBranch, r.target_branch_id,
      String(r.id) === String(currentSid || ''));
    let killed = 0;
    let skippedSelf = 0;

    if (p.all === true) {
      for (const r of rows) {
        if (String(r.id) === String(currentSid || '')) { skippedSelf += 1; continue; }
        if (!inScope(r)) continue;
        conn.prepare('DELETE FROM auth_sessions WHERE id = ?').run(String(r.id));
        killed += 1;
      }
    } else if (p.session_key) {
      // session_key بصمة غير حسّاسة من قائمة الجلسات، لا bearer نفسه.
      const target = rows.find((r) => sessionRef(r.id) === String(p.session_key));
      if (!target || !inScope(target)) {
        return { ok: false, status: 404, error: 'الجلسة مش موجودة أو انتهت خلاص' };
      }
      conn.prepare('DELETE FROM auth_sessions WHERE id = ?').run(String(target.id));
      killed = 1;
    } else if (p.user_id != null) {
      const uid = parseInt(p.user_id, 10);
      if (!Number.isFinite(uid) || uid <= 0) {
        return { ok: false, status: 400, error: 'invalid_user_id', raw: true };
      }
      for (const r of rows.filter((x) => Number(x.user_id) === uid && inScope(x))) {
        conn.prepare('DELETE FROM auth_sessions WHERE id = ?').run(String(r.id));
        killed += 1;
      }
      if (killed === 0) return { ok: false, status: 404, error: 'المستخدم ده مالوش جلسة نشطة' };
    } else {
      return { ok: false, status: 400, error: 'لازم تحدد الجلسة (session_key أو user_id أو all)' };
    }

    if (actor) {
      logAudit('SESSION_TERMINATED',
        { killed, by: actor.username, target: p.session_key ? 'session' : (p.user_id || 'all') }, actor.userId);
    }
    // Remaining is scoped like the list: a branch admin must not learn
    // the company-wide session count.
    const remaining = conn.prepare(`
      SELECT s.id, u.branch_id AS target_branch_id
      FROM auth_sessions s JOIN auth_users u ON u.id = s.user_id`).all()
      .filter((r) => inScope(r)).length;
    return { ok: true, killed, skippedSelf, remaining };
  }

  /**
   * GET /audit-log — db.js:23300. `{rows, total, limit, offset}`.
   *
   * ⚠️ انحراف مسمًّى: عندهم الجدول يُربط بـ`users` (`db.js:23328`)؛ وعندنا
   * المستخدمون في `auth_users` (المرحلة 13)، فالربط بها. و`audit_log` نفسه
   * جدول مخططهم كما هو — لا عمود زدنا ولا نقصنا.
   */
  function auditLog(query, actorBranchId = 0) {
    provision();
    const q = query || {};
    // صيغتهم حرفًا (db.js:23360): parseInt||100 ثم قصّ 1..500 — السالب 1 لا 100.
    const limit = Math.min(Math.max(parseInt(q.limit, 10) || 100, 1), 500);
    const offset = Math.max(parseInt(q.offset, 10) || 0, 0);

    let where = ' WHERE 1=1';
    // مدير مربوط بفرع: صفوف فاعلي فرعه فقط. عندهم لا فلتر فرع أصلًا فيقرأ
    // مدير الفرع سجل الشركة كله — تسريب عابر للفروع لا يُنسخ.
    let boundActor = Number(actorBranchId) || 0;
    // المربوط بالرئيسي نفسه مدير إدارة: إشرافه على الكل كالأصل.
    if (boundActor > 0) {
      try {
        const hq = conn.prepare('SELECT is_hq FROM branches WHERE id = ?').get(boundActor);
        if (hq && hq.is_hq) boundActor = 0;
      } catch (_e) { /* بلا جدول فروع يبقى الفلتر */ }
    }
    if (boundActor > 0) {
      where += ' AND a.user_id IN (SELECT id FROM auth_users WHERE branch_id = @actorBranch)';
    }
    // معاملات الشرط وحدها — `limit`/`offset` لا تظهران في استعلام العدّ،
    // و`node:sqlite` يرفض معاملًا مسمّى زائدًا («Unknown named parameter»).
    const whereArgs = {};
    if (boundActor > 0) whereArgs.actorBranch = boundActor;
    if (q.user_id) {
      // `posInt` عندهم يرمي Response خام 400 — المعالج يترجم العلامة.
      const uid = parseInt(q.user_id, 10);
      if (!Number.isFinite(uid) || uid <= 0) {
        const e = new Error('invalid_user_id'); e.rawStatus = 400; throw e;
      }
      where += ' AND a.user_id = @userId'; whereArgs.userId = uid;
    }
    if (q.action) {
      where += " AND LOWER(a.action) LIKE @action ESCAPE '\\'";
      whereArgs.action = `%${String(q.action).slice(0, 100).toLowerCase().replace(/[\\%_]/g, (c) => '\\' + c)}%`;
    }
    if (q.from) { where += ' AND date(a.created_at) >= date(@from)'; whereArgs.from = String(q.from); }
    if (q.to) { where += ' AND date(a.created_at) <= date(@to)'; whereArgs.to = String(q.to); }

    const total = conn.prepare(`SELECT COUNT(*) AS c FROM audit_log a${where}`).get(whereArgs).c || 0;
    const rows = conn.prepare(`
      SELECT a.id, a.user_id, a.action, a.details, a.created_at,
             u.username, u.full_name
      FROM audit_log a
      LEFT JOIN auth_users u ON u.id = a.user_id
      ${where}
      ORDER BY a.created_at DESC, a.id DESC
      LIMIT @limit OFFSET @offset
    `).all({ ...whereArgs, limit, offset });

    return {
      rows: rows.map((a) => ({
        id: a.id,
        user_id: a.user_id,
        action: a.action,
        timestamp: a.created_at,
        details: a.details,
        username: a.username || 'النظام',
        display_name: a.full_name || 'النظام',
      })),
      total, limit, offset,
    };
  }

  /**
   * استعادة بكود بريدي (تيمو) — الحسابات القابلة لإعادة التعيين:
   * مديرون نشطون فقط، بنفس شكل قائمة البائع (`admins`). تُعرض بعد
   * تحقق بريدي ناجح في main فقط، لا قبل الدخول بلا تحقق.
   */
  function resetAdmins() {
    provision();
    return conn.prepare(`
      SELECT u.id, u.username, u.full_name
      FROM auth_users u JOIN auth_roles r ON r.id = u.role_id
      WHERE COALESCE(u.base_role, r.name) = 'admin' AND u.is_active = 1
        AND (COALESCE(u.branch_id, 0) = 0 OR u.branch_id = ?)
      ORDER BY u.id ASC
    `).all(deviceBranchId()).map((r) => ({
      id: Number(r.id),
      username: r.username,
      displayName: r.full_name || r.username,
    }));
  }

  /**
   * تطبيق الاستعادة البريدية محليًا: كلمة جديدة لحساب مدير نشط،
   * فكّ قفل المحاولات، وإلغاء كل جلسات الحساب (من دخل بالكلمة
   * القديمة يخرج). التحقق من الكود/التوكن مسؤولية main/password-reset
   * قبل النداء؛ هنا لا يُقبل هدف غير مدير ولا حساب معطّل، والسياسة
   * (٨+ وحرف ورقم) تُفرض ثانية دفاعًا في العمق. التدقيق بلا بريد/كود.
   */
  function resetPasswordByEmail(userId, newPassword) {
    provision();
    const pass = validPasswordValue(newPassword, 8);
    if (!pass || !/[a-zA-Z]/.test(pass) || !/[0-9]/.test(pass)) {
      return { ok: false, status: 400, error: 'كلمة المرور: 8 أحرف على الأقل (بحد أقصى 256) وفيها حرف ورقم' };
    }
    const target = conn.prepare(`
      SELECT u.id, u.username, u.is_active, u.branch_id,
             COALESCE(u.base_role, r.name) AS role
      FROM auth_users u JOIN auth_roles r ON r.id = u.role_id
      WHERE u.id = ?
    `).get(Number(userId));
    const deviceBranch = deviceBranchId();
    if (!target || !target.is_active || target.role !== 'admin'
        || !(Number(target.branch_id || 0) === 0 || Number(target.branch_id) === deviceBranch)) {
      return { ok: false, status: 404, error: 'الحساب ده غير متاح للاستعادة على الجهاز ده.' };
    }
    const { hash, salt } = hashPassword(pass);
    conn.prepare(`
      UPDATE auth_users
      SET password_hash = ?, password_salt = ?, failed_attempts = 0, locked_until = NULL
      WHERE id = ?
    `).run(hash, salt, Number(target.id));
    const sessionsKilled = destroyUserSessions(Number(target.id));
    logAudit('PASSWORD_RESET_EMAIL', { username: target.username, sessionsKilled }, target.id);
    return { ok: true, username: target.username, sessionsKilled };
  }

  function verifyAdmin(credentials, source) {
    provision();
    return verifyAdminOnConn(conn, { ...(credentials || {}), now: now(), source });
  }

  return {
    provision,
    roles, roleByName,
    userCount, createUser, findUser, userById, permissionsFor,
    createSession, session, destroySession, destroyUserSessions, remainingHours,
    login, ownerLogin, activeUserCount, createFirstOwner, setupAdmin, deviceBranchId,
    listUsers, adminCreateUser, adminUpdateUser, adminDeleteUser, touchLastLogin,
    listSessions, terminateSessions, customPermissions, setUserPermissions, resetUserPermissions, auditLog, logAudit, peekReject,
    resetAdmins, resetPasswordByEmail, verifyAdmin,
    // للاختبارات
    _hashPassword: hashPassword,
    _verifyPassword: verifyPassword,
    _consts: { SCRYPT, MAX_SESSION_AGE, SESSION_IDLE, MAX_FAILED, LOCK_MS },
  };
}

/**
 * الحسابات التجريبية الثلاثة — للعرض والاختبار، لا للتنصيب.
 *
 * التنصيب الحقيقي يمرّ بشاشة `first-setup.html` عندهم ثم `users/setup-admin`
 * (`createFirstOwner`)، وهذا هو المسار الذي يخلق أول مالك على جهاز جديد.
 * أمّا هنا فبذرٌ صريح لثلاثة أدوار، يُنادى من حَمالة اللقطات وأداة البذر.
 */
const DEMO_USERS = Object.freeze([
  { username: 'owner', password: 'owner-1234', fullName: 'مالك المحل', role: 'admin', branchId: 0 },
  { username: 'manager', password: 'manager-1234', fullName: 'مدير الفرع', role: 'manager', branchId: 0 },
  { username: 'cashier', password: 'cashier-1234', fullName: 'كاشير', role: 'cashier', branchId: 0 },
]);

/** يبذر الحسابات التجريبية إن غابت — لا يلمس موجودًا، ولا يعيد تعيين كلمة. */
function seedDemoUsers(auth) {
  const made = [];
  for (const u of DEMO_USERS) {
    if (auth.findUser(u.username)) continue;
    auth.createUser(u);
    made.push(u.username);
  }
  return made;
}

module.exports = {
  createAuth, hashPassword, verifyPassword, newSalt, newSessionId,
  validPasswordValue, validOwnerEmail, verifyAdminOnConn,
  roleTemplates, SCHEMA, DEMO_USERS, seedDemoUsers,
  MAX_SESSION_AGE, SESSION_IDLE, MAX_FAILED, LOCK_MS,
};
