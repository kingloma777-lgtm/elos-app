// ═══════════════════════════════════════════════════════════════════════════
// main/members-sync.js — مزامنة الأعضاء والصلاحيات (P3 D1)
// ───────────────────────────────────────────────────────────────────────────
// التصميم: docs/v5/P3-members-permissions-design.md §4.2 + §7.1 + §7.2 + القرار 3
//          + «تسوية مع P4» بند 7. الخطة: docs/v5/P3P4-implementation-plan.md (D1).
//
// بيتنادى سطر واحد من runSync في supabase-sync.js بعد Phase D (المايسترو بيضيفه):
//   await safeSync(require('./main/members-sync').run, 'members', db, SHOP_ID);
//
// كل دورة بيعمل 3 حاجات بالترتيب:
//   1. سحب `GET /api/members` → جدول محلي `cloud_members` — كل 10 دورات (أول دورة
//      بتسحب)، أو الدورة الجاية على طول بعد `requestPull()` (طلب موبايل من عضو مش
//      معروف — D2). عضو اختفى من السحابة = `revoked` محلياً (مفيش DELETE).
//   2. (جهاز الإدارة بس) يوزر ديسكتوب ظلّي `mobile:<employee_id>` لكل بائع نشط مش
//      مربوط ومفيش يوزر بنفس الموظف: cashier + قالب الكاشير + `maxDiscountPercent`
//      و`canEditPrices` من الدعوة (0/غايب → 5 — قرار 3). مرة واحدة (username فريد).
//   3. (جهاز الإدارة بس) رفع `users` + `user_permissions` → `sync_member_permissions`
//      **من غير password_hash** — بس الصفوف اللي اتغيّرت عن آخر رفع ناجح (hash لكل
//      صف في `member_permissions_uploaded`)، فالدورة العادية = صفر طلبات.
//
// 🚦 قيود Supabase (PLAN-mobile-v5-big-update.md §2.5): ≤ صفوف المحل (≤ 5 عادةً) على
//    التغيير بس؛ فشل الرفع/السحب = backoff بالدورات (مفيش خبط كل دقيقة على بروكسي قديم
//    مالوش الـ endpoint أو WRITE_TABLES ناقصها sync_member_permissions).
// ═══════════════════════════════════════════════════════════════════════════
'use strict';

const crypto = require('crypto');

const PULL_EVERY_CYCLES = 10;
const UPLOAD_BATCH_MAX = 50;
const FAIL_BACKOFF_CYCLES = 10;       // فشل شبكة/5xx
const MISSING_BACKOFF_CYCLES = 60;    // 404/400 = بروكسي أقدم من P3 (≈ ساعة على دورة 60 ث)
const SALESPERSON_DEFAULT_DISCOUNT = 5; // قرار 3
const MEMBER_ROLES = new Set(['owner', 'manager', 'salesperson', 'viewer']);
const MEMBER_STATUSES = new Set(['active', 'suspended', 'revoked']);
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SHADOW_PREFIX = 'mobile:';
const REQUESTED_PULL_MIN_GAP_MS = 5 * 60 * 1000; // سحب «عضو مش معروف» ≤ مرة/5 دقايق
const UPLOAD_TABLE = 'sync_member_permissions';
const PULL_GATE = 'api/members';

// ───────────────────────────────────────────────────────────────────────────
// الجداول المحلية (Migration 184 في db/schema.js بتنادي دي)
// ───────────────────────────────────────────────────────────────────────────
function ensureCloudMembersTable(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS cloud_members (
      user_id             TEXT PRIMARY KEY,
      role                TEXT NOT NULL,
      status              TEXT NOT NULL DEFAULT 'active',
      employee_id         INTEGER,
      desktop_user_id     INTEGER,
      display_name        TEXT,
      branch_id           INTEGER,
      permissions_json    TEXT NOT NULL DEFAULT '{}',
      permissions_version INTEGER NOT NULL DEFAULT 0,
      synced_at           TEXT NOT NULL DEFAULT (datetime('now','localtime'))
    );
    CREATE INDEX IF NOT EXISTS idx_cloud_members_employee ON cloud_members(employee_id);
    CREATE INDEX IF NOT EXISTS idx_cloud_members_desktop_user ON cloud_members(desktop_user_id);
    CREATE TABLE IF NOT EXISTS member_permissions_uploaded (
      local_id    INTEGER PRIMARY KEY,
      row_hash    TEXT NOT NULL,
      uploaded_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
    );
  `);
  return true;
}

function hasTable(db, name) {
  try { return !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name); } catch (_) { return false; }
}
function columnsOf(db, table) {
  try { return db.prepare(`PRAGMA table_info(${table})`).all().map(c => c.name); } catch (_) { return []; }
}

function isHqDevice(db) {
  let me = 1;
  try { me = Number((db.prepare('SELECT branch_id FROM sync_control WHERE id = 1').get() || {}).branch_id) || 1; } catch (_) { me = 1; }
  try {
    const b = db.prepare('SELECT is_hq FROM branches WHERE id = ?').get(me);
    return b ? !!b.is_hq : me === 1;
  } catch (_) { return me === 1; }
}

function parseJson(s, fallback) {
  if (s && typeof s === 'object') return s;
  try { const v = JSON.parse(s); return v && typeof v === 'object' ? v : fallback; } catch (_) { return fallback; }
}

function intOrNull(v) {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isSafeInteger(n) ? n : null;
}

/** حد الخصم من صلاحيات العضو في السحابة — شكل الدعوة {capabilities} أو المشتق (10.1) */
function memberCaps(perms) {
  const p = perms && typeof perms === 'object' ? perms : {};
  const caps = p.capabilities && typeof p.capabilities === 'object' ? p.capabilities : {};
  const maxRaw = caps.maxDiscountPercent !== undefined ? caps.maxDiscountPercent : p.maxDiscountPercent;
  const editRaw = caps.canEditPrices !== undefined ? caps.canEditPrices : p.canEditPrices;
  const max = Number(maxRaw);
  return {
    maxDiscountPercent: Number.isFinite(max) && max > 0 ? Math.min(max, 100) : null,
    canEditPrices: typeof editRaw === 'boolean' ? editRaw : null,
  };
}

// ───────────────────────────────────────────────────────────────────────────
// النقل — `_request` في sync-transport مش مُصدَّر، فالـ GET هنا بنفس الشكل
// (proxyUrl + Bearer sync_token). الرفع بيستخدم `transport.upsert` الموجود.
// المايسترو لو وحّد `listMembers` في sync-transport (D4) يبدّل `defaultListMembers`.
// ───────────────────────────────────────────────────────────────────────────
function defaultTransport() { return require('./sync-transport'); }

async function defaultListMembers(transport) {
  if (typeof transport.listMembers === 'function') return transport.listMembers();
  const base = transport.proxyUrl && transport.proxyUrl();
  const token = transport.getSyncToken && transport.getSyncToken();
  if (!base || !token) { const e = new Error('sync not configured'); e.status = 0; throw e; }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 30000);
  try {
    const resp = await fetch(base + '/api/members', {
      method: 'GET',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
      signal: controller.signal,
    });
    let json = null;
    try { json = await resp.json(); } catch (_) { json = null; }
    if (!resp.ok) {
      const err = new Error((json && json.error) || `HTTP ${resp.status}`);
      err.status = resp.status;
      throw err;
    }
    return Array.isArray(json && json.members) ? json.members : null;
  } finally {
    clearTimeout(timer);
  }
}

async function defaultUpsertMemberPermissions(transport, rows) {
  if (typeof transport.upsertMemberPermissions === 'function') return transport.upsertMemberPermissions(rows);
  return transport.upsert(UPLOAD_TABLE, rows, 'shop_id,local_id');
}

// ───────────────────────────────────────────────────────────────────────────
// المصنع (التستات بتحقن db/transport/الصلاحيات)
// ───────────────────────────────────────────────────────────────────────────
/**
 * deps (كلها اختيارية):
 *   transport            { upsert, proxyUrl, getSyncToken, listMembers?, upsertMemberPermissions? }
 *   listMembers()        → Promise<members[]>
 *   upsertRows(rows)     → Promise<{count, skipped}>
 *   getUserPermissions(userId, role)
 *   roleTemplate(role)   → {pages, resources, capabilities}
 *   hashPassword(pw)
 *   log(msg), recordError(ctx, e)
 */
function createMembersSync(deps) {
  deps = deps || {};
  const log = deps.log || ((m) => { try { console.log('[MEMBERS-SYNC]', m); } catch (_) { /* ignore */ } });
  const recordError = deps.recordError || ((c, e) => log(`${c}: ${(e && e.message) || e}`));
  const transport = () => deps.transport || defaultTransport();
  const listMembers = deps.listMembers || (() => defaultListMembers(transport()));
  const upsertRows = deps.upsertRows || ((rows) => defaultUpsertMemberPermissions(transport(), rows));
  const getUserPermissions = deps.getUserPermissions || ((id, role) => require('../db/middleware').getUserPermissions(id, role));
  const roleTemplate = deps.roleTemplate || ((role) => require('../db/middleware').DEFAULT_ROLE_TEMPLATES[role]);
  const hashPassword = deps.hashPassword || ((pw) => require('../db/context').hashPassword(pw));
  // MEDIUM-1: نفس gate بتاع held-sync/supabase-sync (ساعة، لوج مرة، من غير recordError)
  const notDeployed = deps.notDeployed || require('./cloud-not-deployed').gate;

  const state = {
    cycle: 0,
    pullRequested: false,
    pullBlockedUntil: 0,   // رقم دورة
    uploadBlockedUntil: 0,
    lastPullAt: null,
  };

  const now = deps.now || Date.now;
  // طلب موبايل من عضو مش معروف (D2) → سحب الدورة الجاية، بس مش أكتر من مرة/5 دقايق
  function requestPull() {
    if (state.lastPullAt != null && now() - state.lastPullAt < REQUESTED_PULL_MIN_GAP_MS) return false;
    state.pullRequested = true;
    return true;
  }

  // ── 1) السحب ────────────────────────────────────────────────────────────
  function storeMembers(db, members) {
    ensureCloudMembersTable(db);
    const up = db.prepare(`
      INSERT INTO cloud_members (user_id, role, status, employee_id, desktop_user_id, display_name, branch_id,
                                 permissions_json, permissions_version, synced_at)
      VALUES (@user_id, @role, @status, @employee_id, @desktop_user_id, @display_name, @branch_id,
              @permissions_json, @permissions_version, datetime('now','localtime'))
      ON CONFLICT(user_id) DO UPDATE SET
        role = excluded.role, status = excluded.status, employee_id = excluded.employee_id,
        desktop_user_id = excluded.desktop_user_id, display_name = excluded.display_name,
        branch_id = excluded.branch_id, permissions_json = excluded.permissions_json,
        permissions_version = excluded.permissions_version, synced_at = excluded.synced_at`);
    const seen = [];
    const tx = db.transaction(() => {
      for (const m of members) {
        if (!m || !UUID_RE.test(String(m.user_id || ''))) continue;
        const role = String(m.role || '');
        if (!MEMBER_ROLES.has(role)) continue;
        const status = MEMBER_STATUSES.has(String(m.status)) ? String(m.status) : 'suspended';
        const uid = String(m.user_id).toLowerCase();
        seen.push(uid);
        up.run({
          user_id: uid, role, status,
          employee_id: intOrNull(m.employee_local_id),
          desktop_user_id: intOrNull(m.desktop_user_local_id),
          display_name: m.display_name == null ? null : String(m.display_name).slice(0, 200),
          branch_id: intOrNull(m.branch_id),
          permissions_json: JSON.stringify(m.permissions && typeof m.permissions === 'object' ? m.permissions : {}),
          permissions_version: intOrNull(m.permissions_version) || 0,
        });
      }
      // عضو اختفى من السحابة (اتمسح) = revoked محلياً — مفيش DELETE (قاعدة الشواهد)
      db.prepare(`UPDATE cloud_members SET status = 'revoked', synced_at = datetime('now','localtime')
                   WHERE status <> 'revoked' AND user_id NOT IN (SELECT value FROM json_each(?))`)
        .run(JSON.stringify(seen));
    });
    tx();
    return seen.length;
  }

  async function pull(db) {
    const members = await listMembers();
    if (!Array.isArray(members)) throw Object.assign(new Error('bad members response'), { status: 502 });
    const n = storeMembers(db, members);
    state.lastPullAt = now();
    return n;
  }

  // ── 2) اليوزر الظلّي ───────────────────────────────────────────────────
  function shadowPermissions(member) {
    const tpl = roleTemplate('cashier') || {};
    const perms = JSON.parse(JSON.stringify(tpl));
    perms.capabilities = perms.capabilities || {};
    const caps = memberCaps(parseJson(member.permissions_json, {}));
    // قرار 3: بائع موبايل عمره ما يطلع بخصم مفتوح (0 على الديسكتوب = بلا حد)
    perms.capabilities.maxDiscountPercent = caps.maxDiscountPercent || SALESPERSON_DEFAULT_DISCOUNT;
    if (caps.canEditPrices !== null) perms.capabilities.canEditPrices = caps.canEditPrices;
    return perms;
  }

  function ensureShadowUsers(db) {
    if (!hasTable(db, 'cloud_members') || !hasTable(db, 'users')) return 0;
    const userCols = columnsOf(db, 'users');
    if (!userCols.includes('employee_id')) return 0;
    const candidates = db.prepare(`
      SELECT * FROM cloud_members
       WHERE status = 'active' AND role = 'salesperson' AND desktop_user_id IS NULL AND employee_id IS NOT NULL`).all();
    if (!candidates.length) return 0;
    const hasEmployees = hasTable(db, 'employees');
    const hasPerms = hasTable(db, 'user_permissions');
    const hasAudit = hasTable(db, 'audit_log');
    let made = 0;
    for (const m of candidates) {
      try {
        const emp = Number(m.employee_id);
        // يوزر موجود لنفس الموظف → الرفع بيربطه (trigger 5.10: employee_local_id) — مفيش ظلّي
        if (db.prepare('SELECT 1 FROM users WHERE employee_id = ? LIMIT 1').get(emp)) continue;
        const username = SHADOW_PREFIX + emp;
        if (db.prepare('SELECT 1 FROM users WHERE username = ?').get(username)) continue;
        let empName = null;
        if (hasEmployees) {
          const e = db.prepare('SELECT id, name FROM employees WHERE id = ?').get(emp);
          if (!e) continue; // الموظف لسه ماوصلش الجهاز ده — الدورة الجاية
          empName = e.name || null;
        }
        const perms = shadowPermissions(m);
        const cols = ['username', 'password_hash', 'display_name', 'role', 'is_active', 'employee_id'];
        const vals = [username, hashPassword(crypto.randomBytes(24).toString('hex')),
          m.display_name || empName || username, 'cashier', 1, emp];
        if (userCols.includes('work_branch_id')) { cols.push('work_branch_id'); vals.push(intOrNull(m.branch_id) || 0); }
        if (userCols.includes('updated_at')) { cols.push('updated_at'); vals.push(null); }
        db.transaction(() => {
          const sql = `INSERT INTO users (${cols.join(', ')}) VALUES (${cols.map(c => c === 'updated_at' ? "datetime('now','localtime')" : '?').join(', ')})`;
          const info = db.prepare(sql).run(...vals.filter((_, i) => cols[i] !== 'updated_at'));
          const uid = Number(info.lastInsertRowid);
          if (hasPerms) {
            db.prepare(`INSERT INTO user_permissions (user_id, permissions_json, updated_at)
                        VALUES (?, ?, datetime('now','localtime'))
                        ON CONFLICT(user_id) DO UPDATE SET permissions_json = excluded.permissions_json, updated_at = excluded.updated_at`)
              .run(uid, JSON.stringify(perms));
          }
          if (hasAudit) {
            db.prepare('INSERT INTO audit_log (action, details, user_id) VALUES (?, ?, NULL)')
              .run('MOBILE_SHADOW_USER_CREATED', JSON.stringify({ username, employee_id: emp, member: String(m.user_id).slice(0, 8),
                maxDiscountPercent: perms.capabilities.maxDiscountPercent }));
          }
        })();
        made++;
        log(`shadow user ${username} created (employee ${emp})`);
      } catch (e) {
        recordError('membersSync.shadow', e);
      }
    }
    return made;
  }

  // ── 3) الرفع ───────────────────────────────────────────────────────────
  /** يوزرز مربوطين ببائع موبايل (نسخة cloud_members) → 0 بيترفع 5 (تسوية P4 بند 7) */
  function salespersonUserIds(db) {
    const ids = new Set();
    if (!hasTable(db, 'cloud_members')) return ids;
    try {
      const rows = db.prepare(`SELECT desktop_user_id, employee_id FROM cloud_members WHERE role = 'salesperson' AND status <> 'revoked'`).all();
      const hasEmp = columnsOf(db, 'users').includes('employee_id');
      for (const r of rows) {
        if (r.desktop_user_id != null) ids.add(Number(r.desktop_user_id));
        else if (hasEmp && r.employee_id != null) {
          for (const u of db.prepare('SELECT id FROM users WHERE employee_id = ?').all(r.employee_id)) ids.add(Number(u.id));
        }
      }
    } catch (_) { /* ignore */ }
    return ids;
  }

  function buildRows(db, shopId) {
    const cols = columnsOf(db, 'users');
    if (!cols.length) return [];
    const hasPerms = hasTable(db, 'user_permissions');
    // ⚠️ أعمدة صريحة — password_hash/failed_attempts/locked_until/last_login عمرهم ما بيتقروا هنا
    const sel = ['u.id', 'u.username', 'u.display_name', 'u.role', 'u.is_active',
      cols.includes('employee_id') ? 'u.employee_id' : 'NULL AS employee_id',
      cols.includes('updated_at') ? 'u.updated_at' : 'NULL AS updated_at',
      cols.includes('created_at') ? 'u.created_at' : 'NULL AS created_at',
      hasPerms ? 'p.updated_at AS perm_updated_at' : 'NULL AS perm_updated_at'];
    const users = db.prepare(`SELECT ${sel.join(', ')} FROM users u ${hasPerms ? 'LEFT JOIN user_permissions p ON p.user_id = u.id' : ''} ORDER BY u.id`).all();
    const sales = salespersonUserIds(db);
    return users.map((u) => {
      let permissions = getUserPermissions(u.id, u.role) || {};
      if (sales.has(Number(u.id)) && u.role !== 'admin') {
        const caps = permissions.capabilities || {};
        if (!(Number(caps.maxDiscountPercent) > 0)) {
          permissions = Object.assign({}, permissions, { capabilities: Object.assign({}, caps, { maxDiscountPercent: SALESPERSON_DEFAULT_DISCOUNT }) });
        }
      }
      const stamps = [u.updated_at, u.perm_updated_at, u.created_at].filter(Boolean).sort();
      return {
        shop_id: shopId,
        local_id: Number(u.id),
        username: u.username,
        display_name: u.display_name || null,
        role: u.role,
        employee_local_id: u.employee_id == null ? null : Number(u.employee_id),
        is_active: Number(u.is_active) === 1,
        permissions,
        updated_at: stamps.length ? stamps[stamps.length - 1] : null,
      };
    });
  }

  function rowHash(r) {
    const { shop_id, local_id, username, display_name, role, employee_local_id, is_active, permissions } = r;
    return crypto.createHash('sha1')
      .update(JSON.stringify({ shop_id, local_id, username, display_name, role, employee_local_id, is_active, permissions }))
      .digest('hex');
  }

  async function upload(db, shopId) {
    ensureCloudMembersTable(db);
    const prev = new Map(db.prepare('SELECT local_id, row_hash FROM member_permissions_uploaded').all().map(r => [Number(r.local_id), r.row_hash]));
    const changed = [];
    for (const r of buildRows(db, shopId)) {
      const h = rowHash(r);
      if (prev.get(r.local_id) === h) continue;
      // يوزر موقوف عمره ما اترفع → مفيش داعي (مفيش عضو ممكن يكون مربوط بيه في السحابة)
      if (!r.is_active && !prev.has(r.local_id)) continue;
      changed.push({ row: r, hash: h });
    }
    if (!changed.length) return 0;
    const batch = changed.slice(0, UPLOAD_BATCH_MAX);
    const res = await upsertRows(batch.map(c => c.row));
    const skipped = new Set(((res && res.skipped) || []).map(s => Number(s && s.local_id)));
    const mark = db.prepare(`INSERT INTO member_permissions_uploaded (local_id, row_hash, uploaded_at)
      VALUES (?, ?, datetime('now','localtime'))
      ON CONFLICT(local_id) DO UPDATE SET row_hash = excluded.row_hash, uploaded_at = excluded.uploaded_at`);
    let n = 0;
    db.transaction(() => {
      for (const c of batch) {
        if (skipped.has(c.row.local_id)) continue;
        mark.run(c.row.local_id, c.hash);
        n++;
      }
    })();
    if (skipped.size) log(`upload: ${skipped.size} row(s) skipped by proxy`);
    return n;
  }

  function backoffFor(e) {
    const s = e && e.status;
    return (s === 404 || s === 400 || s === 403) ? MISSING_BACKOFF_CYCLES : FAIL_BACKOFF_CYCLES;
  }

  /**
   * دورة واحدة. عمرها ما بترمي (safeSync/withRetry مايعيدهاش).
   * returns: { pulled, shadows, uploaded, skipped? }
   */
  async function run(db, shopId) {
    state.cycle++;
    const out = { pulled: null, shadows: 0, uploaded: 0 };
    if (!db) return out;
    try { ensureCloudMembersTable(db); } catch (e) { recordError('membersSync.ensure', e); return out; }

    const due = state.pullRequested || ((state.cycle - 1) % PULL_EVERY_CYCLES === 0);
    if (due && state.cycle >= state.pullBlockedUntil && !notDeployed.blocked(PULL_GATE, now())) {
      try {
        out.pulled = await pull(db);
        state.pullRequested = false;
        notDeployed.clear(PULL_GATE);
      } catch (e) {
        state.pullBlockedUntil = state.cycle + backoffFor(e);
        if (!notDeployed.note(PULL_GATE, e, now())) recordError('membersSync.pull', e);
      }
    }

    const hq = isHqDevice(db);
    if (!hq) return out;

    try { out.shadows = ensureShadowUsers(db); } catch (e) { recordError('membersSync.shadow', e); }

    if (state.cycle >= state.uploadBlockedUntil && !notDeployed.blocked(UPLOAD_TABLE, now())) {
      try {
        out.uploaded = await upload(db, shopId);
        notDeployed.clear(UPLOAD_TABLE);
      } catch (e) {
        state.uploadBlockedUntil = state.cycle + backoffFor(e);
        if (!notDeployed.note(UPLOAD_TABLE, e, now())) recordError('membersSync.upload', e);
      }
    }
    return out;
  }

  return {
    run, requestPull, pull, upload, ensureShadowUsers, buildRows, storeMembers,
    _state: state,
  };
}

// ───────────────────────────────────────────────────────────────────────────
// النسخة الافتراضية (supabase-sync.js + D2 في mobile-request-handlers.js)
// ───────────────────────────────────────────────────────────────────────────
let _default = null;
function instance() {
  if (!_default) _default = createMembersSync();
  return _default;
}

module.exports = {
  run: (db, shopId) => instance().run(db, shopId),
  requestPull: () => instance().requestPull(),
  createMembersSync, ensureCloudMembersTable, memberCaps, isHqDevice,
  CONSTS: Object.freeze({ PULL_EVERY_CYCLES, FAIL_BACKOFF_CYCLES, MISSING_BACKOFF_CYCLES, SALESPERSON_DEFAULT_DISCOUNT, UPLOAD_BATCH_MAX }),
};

