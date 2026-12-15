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
  if (!storedHash || !storedSalt) return false;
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

  return [
    { name: 'admin', isSystem: 1, permissions: gen.templates.admin },
    { name: 'manager', isSystem: 1, permissions: managerPerms },
    { name: 'cashier', isSystem: 1, permissions: gen.templates.cashier },
  ];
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
  function roles() {
    provision();
    return conn.prepare('SELECT id, name, permissions, is_system FROM auth_roles ORDER BY id').all()
      .map((r) => ({
        id: r.id,
        name: r.name,
        permissions: JSON.parse(r.permissions),
        isSystem: Boolean(r.is_system),
      }));
  }

  function roleByName(name) {
    provision();
    const row = conn.prepare('SELECT id, name, permissions FROM auth_roles WHERE name = ?').get(String(name));
    if (!row) return null;
    return { id: row.id, name: row.name, permissions: JSON.parse(row.permissions) };
  }

  // ── مستخدمون ────────────────────────────────────────────────────
  function userCount() {
    provision();
    const row = conn.prepare('SELECT COUNT(*) AS n FROM auth_users').get();
    return row ? Number(row.n) : 0;
  }

  function createUser({ username, password, fullName, role, branchId = 0 }) {
    provision();
    const name = String(username || '').trim();
    if (!name) throw new Error('اسم المستخدم مطلوب');
    if (!password || String(password).length < 4) throw new Error('كلمة المرور قصيرة');

    const roleRow = roleByName(role || 'cashier');
    if (!roleRow) throw new Error(`دور غير معروف: ${role}`);

    const { hash, salt } = hashPassword(password);
    const info = conn.prepare(`
      INSERT INTO auth_users(username, password_hash, password_salt, full_name, role_id, branch_id, is_active)
      VALUES (?, ?, ?, ?, ?, ?, 1)
    `).run(name, hash, salt, fullName || name, roleRow.id, Number(branchId) || 0);

    return { id: Number(info.lastInsertRowid), username: name, role: roleRow.name, branchId: Number(branchId) || 0 };
  }

  function findUser(username) {
    provision();
    return conn.prepare(`
      SELECT u.*, r.name AS role_name, r.permissions AS role_permissions
      FROM auth_users u JOIN auth_roles r ON r.id = u.role_id
      WHERE UPPER(u.username) = UPPER(?)
    `).get(String(username || '').trim()) || null;
  }

  function userById(id) {
    provision();
    return conn.prepare(`
      SELECT u.*, r.name AS role_name, r.permissions AS role_permissions
      FROM auth_users u JOIN auth_roles r ON r.id = u.role_id
      WHERE u.id = ?
    `).get(Number(id)) || null;
  }

  /**
   * الصلاحيات الفعلية — **بنفس شكل** `getUserPermissions` عندهم:
   * `{homePage, pages, resources, capabilities}` ولا حقل زائد.
   * فرع المستخدم لا يدخل هنا: الجلسة تحمله، و`branch-scopes` يقرأه منها.
   */
  function permissionsFor(user) {
    if (!user) return null;
    return JSON.parse(user.role_permissions);
  }

  // ── جلسات ───────────────────────────────────────────────────────
  function createSession(userId) {
    provision();
    const id = newSessionId();
    const at = now();
    const expires = at + SESSION_IDLE;
    conn.prepare(`
      INSERT INTO auth_sessions(id, user_id, created_at, last_seen_at, expires_at)
      VALUES (?, ?, ?, ?, ?)
    `).run(id, Number(userId), at, at, expires);
    return { id, createdAt: at, expiresAt: expires };
  }

  /**
   * جلسة صالحة أو `null`. المنتهية تُحذف عند القراءة — لا تبقى صفوفًا
   * ميتة، ولا تُقبل مرة أخرى.
   */
  function session(id) {
    provision();
    if (!id) return null;
    const row = conn.prepare('SELECT * FROM auth_sessions WHERE id = ?').get(String(id));
    if (!row) return null;

    const at = now();
    if (at >= Number(row.expires_at)) {
      conn.prepare('DELETE FROM auth_sessions WHERE id = ?').run(String(id));
      return null;
    }

    const user = userById(row.user_id);
    if (!user || !user.is_active) {
      conn.prepare('DELETE FROM auth_sessions WHERE id = ?').run(String(id));
      return null;
    }

    const maxExpiry = Number(row.created_at) + MAX_SESSION_AGE;
    const nextExpiry = Math.min(maxExpiry, at + SESSION_IDLE);
    conn.prepare('UPDATE auth_sessions SET last_seen_at = ?, expires_at = ? WHERE id = ?')
      .run(at, nextExpiry, String(id));

    return {
      id: String(id),
      userId: Number(user.id),
      username: user.username,
      displayName: user.full_name || user.username,
      role: user.role_name,
      branchId: Number(user.branch_id) || 0,
      permissions: permissionsFor(user),
      createdAt: Number(row.created_at),
      lastSeenAt: at,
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
  function login({ username, password }) {
    provision();
    const name = String(username || '').trim();
    const pass = String(password == null ? '' : password);

    if (!name || !pass) return { ok: false, status: 400, error: 'اسم المستخدم وكلمة المرور مطلوبان' };

    const user = findUser(name);
    if (!user) {
      // نفس رسالة كلمة المرور الخاطئة: لا نكشف أي الأسماء موجود.
      return { ok: false, status: 401, error: 'اسم المستخدم أو كلمة المرور غير صحيحة' };
    }

    if (!user.is_active) return { ok: false, status: 403, error: 'الحساب غير نشط' };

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
        return { ok: false, status: 403, error: 'تم قفل الحساب لمدة 30 دقيقة بسبب المحاولات الفاشلة' };
      }
      conn.prepare('UPDATE auth_users SET failed_attempts = ? WHERE id = ?').run(attempts, user.id);
      return { ok: false, status: 401, error: 'اسم المستخدم أو كلمة المرور غير صحيحة', attempts };
    }

    conn.prepare(`
      UPDATE auth_users
      SET failed_attempts = 0, locked_until = NULL, last_login_at = datetime('now','localtime')
      WHERE id = ?
    `).run(user.id);

    const sess = createSession(user.id);
    const fresh = userById(user.id);
    return {
      ok: true,
      sessionId: sess.id,
      user: {
        id: fresh.id,
        username: fresh.username,
        displayName: fresh.full_name || fresh.username,
        role: fresh.role_name,
        permissions: permissionsFor(fresh),
        last_login: fresh.last_login_at,
      },
    };
  }

  /** أول مالك — للتنصيب. يرفض إن وُجد أي مستخدم، فلا يُنشئ مالكًا ثانيًا. */
  function createFirstOwner({ username, password, fullName, branchId = 0 }) {
    provision();
    if (userCount() > 0) return { ok: false, status: 409, error: 'الإعداد مكتمل بالفعل' };
    const created = createUser({ username, password, fullName, role: 'admin', branchId });
    const sess = createSession(created.id);
    return { ok: true, sessionId: sess.id, user: { id: created.id, username: created.username, role: 'admin' } };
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
    SELECT u.id, u.username, u.full_name AS display_name, r.name AS role,
           u.is_active, u.last_login_at AS last_login, u.created_at,
           u.employee_id, e.name AS employee_name,
           COALESCE(u.branch_id, 0) AS work_branch_id,
           (SELECT b.name FROM branches b WHERE b.id = u.branch_id) AS work_branch_name
    FROM auth_users u
    JOIN auth_roles r ON r.id = u.role_id
    LEFT JOIN employees e ON e.id = u.employee_id
  `;

  function listUsers() {
    provision();
    return conn.prepare(`${USER_ROW} ORDER BY u.id`).all();
  }

  /** إنشاء من شاشة المستخدمين — الدور يُحلّ من `auth_roles` لا من قائمة هنا. */
  function adminCreateUser({ username, password, displayName, role, employeeId, workBranchId }) {
    provision();
    const name = String(username || '').trim();
    if (!name) return { ok: false, status: 400, error: 'اسم المستخدم مطلوب' };
    if (!password || String(password).length < 4) {
      return { ok: false, status: 400, error: 'كلمة المرور مطلوبة (4 أحرف على الأقل)' };
    }
    const roleRow = roleByName(role || 'cashier');
    if (!roleRow) return { ok: false, status: 400, error: `دور غير معروف: ${role}` };

    const dupe = conn.prepare('SELECT id FROM auth_users WHERE UPPER(username) = UPPER(?)').get(name);
    if (dupe) return { ok: false, status: 400, error: 'اسم المستخدم موجود بالفعل' };

    const { hash, salt } = hashPassword(password);
    const info = conn.prepare(`
      INSERT INTO auth_users(username, password_hash, password_salt, full_name, role_id, branch_id, employee_id, is_active)
      VALUES (?, ?, ?, ?, ?, ?, ?, 1)
    `).run(
      name, hash, salt, displayName || name, roleRow.id,
      Number(workBranchId) || 0,
      employeeId === undefined || employeeId === null || employeeId === '' ? null : Number(employeeId)
    );
    return { ok: true, id: Number(info.lastInsertRowid), role: roleRow.name };
  }

  /**
   * تعديل — كل حقل يُحدَّث وحده، وكلمة المرور تمرّ بنفس مسار الدخول
   * (`hashPassword`)، لا بمسار ثانٍ.
   */
  function adminUpdateUser(id, patch) {
    provision();
    const userId = Number(id);
    const current = conn.prepare('SELECT * FROM auth_users WHERE id = ?').get(userId);
    if (!current) return { ok: false, status: 404, error: 'المستخدم غير موجود' };

    const sets = [];
    const args = [];

    if (patch.username !== undefined && String(patch.username).trim()) {
      const name = String(patch.username).trim();
      const dupe = conn.prepare('SELECT id FROM auth_users WHERE UPPER(username) = UPPER(?) AND id != ?').get(name, userId);
      if (dupe) return { ok: false, status: 400, error: 'اسم المستخدم موجود بالفعل' };
      sets.push('username = ?'); args.push(name);
    }
    if (patch.display_name !== undefined) { sets.push('full_name = ?'); args.push(patch.display_name); }
    if (patch.role !== undefined) {
      const roleRow = roleByName(patch.role);
      if (!roleRow) return { ok: false, status: 400, error: `دور غير معروف: ${patch.role}` };
      sets.push('role_id = ?'); args.push(roleRow.id);
    }
    if (patch.is_active !== undefined) {
      sets.push('is_active = ?'); args.push(patch.is_active ? 1 : 0);
      // تعطيل الحساب يُسقط جلساته في الحال — وإلا بقي داخلًا بجلسة سارية.
      if (!patch.is_active) destroyUserSessions(userId);
    }
    if (patch.employee_id !== undefined) {
      sets.push('employee_id = ?');
      args.push(patch.employee_id === null || patch.employee_id === '' ? null : Number(patch.employee_id));
    }
    if (patch.work_branch_id !== undefined) {
      sets.push('branch_id = ?'); args.push(Number(patch.work_branch_id) || 0);
    }
    if (patch.password !== undefined && String(patch.password).trim()) {
      const { hash, salt } = hashPassword(String(patch.password).trim());
      sets.push('password_hash = ?', 'password_salt = ?');
      args.push(hash, salt);
      // تغيير كلمة المرور يُسقط الجلسات: من كان داخلًا بكلمة قديمة يخرج.
      destroyUserSessions(userId);
    }

    if (!sets.length) return { ok: true, changed: 0 };
    args.push(userId);
    conn.prepare(`UPDATE auth_users SET ${sets.join(', ')} WHERE id = ?`).run(...args);
    return { ok: true, changed: sets.length };
  }

  /** حذف — يرفض حذف النفس، ويرفض حذف آخر مدير نشط. */
  function adminDeleteUser(id, actorId) {
    provision();
    const userId = Number(id);
    if (userId === Number(actorId)) {
      return { ok: false, status: 400, error: 'لا يمكنك حذف حسابك الخاص' };
    }
    const target = conn.prepare(`
      SELECT u.id, r.name AS role FROM auth_users u JOIN auth_roles r ON r.id = u.role_id WHERE u.id = ?
    `).get(userId);
    if (!target) return { ok: false, status: 404, error: 'المستخدم غير موجود' };

    if (target.role === 'admin') {
      const admins = conn.prepare(`
        SELECT COUNT(*) AS c FROM auth_users u JOIN auth_roles r ON r.id = u.role_id
        WHERE r.name = 'admin' AND u.is_active = 1
      `).get();
      if (Number(admins.c) <= 1) {
        return { ok: false, status: 400, error: 'لا يمكن حذف آخر مدير على مستوى الشركة' };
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
    conn.prepare('UPDATE auth_users SET last_login_at = ? WHERE id = ?')
      .run(String(value), Number(userId));
    return { ok: true, changed: 1 };
  }

  // ══════════════════════════════════════════════════════════════════
  // شاشة المستخدمين — تبويبا «الجلسات» و«سجل التدقيق»، وقراءة حساب واحد.
  // كلها من جداولنا، بنفس أسماء الحقول التي تقرأها `users-manager.js`.
  // ══════════════════════════════════════════════════════════════════

  /**
   * GET /sessions — db.js:4454. ردّهم `{sessions:[…]}`، وفيه `sessionKey`
   * (المعرّف الكامل، مفتاح الطرد) و`sessionId` (أول ٨ أحرف للعرض فقط).
   *
   * عندهم الجلسات `Map` في الذاكرة؛ عندنا جدول `auth_sessions`. نفس الحقول،
   * والمدة تُحسب في SQL لا في JS.
   */
  function listSessions(currentSid) {
    provision();
    const at = now();
    const rows = conn.prepare(`
      SELECT s.id, s.user_id, s.created_at, s.last_seen_at, s.expires_at,
             u.username, u.full_name, r.name AS role,
             CAST((? - s.created_at) AS INTEGER) AS duration
      FROM auth_sessions s
      JOIN auth_users u ON u.id = s.user_id
      JOIN auth_roles r ON r.id = u.role_id
      WHERE s.expires_at > ? AND u.is_active = 1
      ORDER BY s.last_seen_at DESC
    `).all(at, at);

    return rows.map((r) => ({
      sessionId: `${String(r.id).slice(0, 8)}...`,
      sessionKey: String(r.id),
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
   * POST /session-terminate — db.js:4487.
   * `{session_key}` أو `{user_id}` أو `{all:true}`؛ و«الكل» يستثني جلستي
   * (الأدمن ما يطردش نفسه بالغلط).
   */
  function terminateSessions(body, currentSid) {
    provision();
    const p = body || {};
    let killed = 0;
    let skippedSelf = 0;

    if (p.all === true) {
      const rows = conn.prepare('SELECT id FROM auth_sessions').all();
      for (const r of rows) {
        if (String(r.id) === String(currentSid || '')) { skippedSelf += 1; continue; }
        conn.prepare('DELETE FROM auth_sessions WHERE id = ?').run(String(r.id));
        killed += 1;
      }
    } else if (p.session_key) {
      const info = conn.prepare('DELETE FROM auth_sessions WHERE id = ?').run(String(p.session_key));
      if (!Number(info.changes)) return { ok: false, status: 404, error: 'الجلسة مش موجودة أو انتهت خلاص' };
      killed = 1;
    } else if (p.user_id != null) {
      killed = destroyUserSessions(Number(p.user_id));
    }

    return { ok: true, killed, skippedSelf };
  }

  /**
   * GET /audit-log — db.js:23300. `{rows, total, limit, offset}`.
   *
   * ⚠️ انحراف مسمًّى: عندهم الجدول يُربط بـ`users` (`db.js:23328`)؛ وعندنا
   * المستخدمون في `auth_users` (المرحلة 13)، فالربط بها. و`audit_log` نفسه
   * جدول مخططهم كما هو — لا عمود زدنا ولا نقصنا.
   */
  function auditLog(query) {
    provision();
    const q = query || {};
    const rawLimit = parseInt(q.limit, 10);
    const limit = Math.min(Math.max(rawLimit > 0 ? rawLimit : 100, 1), 500);
    const rawOffset = parseInt(q.offset, 10);
    const offset = rawOffset > 0 ? rawOffset : 0;

    let where = ' WHERE 1=1';
    // معاملات الشرط وحدها — `limit`/`offset` لا تظهران في استعلام العدّ،
    // و`node:sqlite` يرفض معاملًا مسمّى زائدًا («Unknown named parameter»).
    const whereArgs = {};
    if (q.user_id) { where += ' AND a.user_id = @userId'; whereArgs.userId = Number(q.user_id); }
    if (q.action) { where += ' AND LOWER(a.action) LIKE @action'; whereArgs.action = `%${String(q.action).toLowerCase()}%`; }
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

  return {
    provision,
    roles, roleByName,
    userCount, createUser, findUser, userById, permissionsFor,
    createSession, session, destroySession, destroyUserSessions, remainingHours,
    login, createFirstOwner,
    listUsers, adminCreateUser, adminUpdateUser, adminDeleteUser, touchLastLogin,
    listSessions, terminateSessions, auditLog,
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
  roleTemplates, SCHEMA, DEMO_USERS, seedDemoUsers,
  MAX_SESSION_AGE, SESSION_IDLE, MAX_FAILED, LOCK_MS,
};
