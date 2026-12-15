'use strict';

/**
 * 🧾 المرتجعات القديمة بلا `user_id` — `db.js:31751` (الإصلاح) و`db.js:31830` (العرض).
 *
 * خلفية المشكلة: المرتجعات كانت تُكتب في `cash_ledger` بلا `user_id`، فدفتر
 * الدرج لا يعرف من صرف. الشاشتان هنا تعرضان المتأثر وتُصلحانه.
 *
 * ⚠️ **قائمة المستخدمين من `auth_users` لا `users`.** الأصل يقرأ
 *    `users.full_name`، وجدول `users` باقٍ في مخططنا لكنه **فارغ بالتصميم**
 *    (الحسابات في `auth_users`، والدور عبر `auth_roles.name`). قراءته كانت
 *    ستردّ `users: []` دائمًا — أي شاشة إصلاح بلا خيار. الشكل الخارجي نفسه
 *    (`{id, username, full_name, role}`) فلا تتغيّر الشاشة.
 *
 * والنطاق **فرع الجهاز** (`ownBranchOnly` عندهم) في القراءة والكتابة معًا:
 * الإصلاح يكتب على دفتر فرعنا، وعرض مرتجعات فرع آخر بلا صلاحية كتابة عليها
 * تشويش لا معلومة.
 */

const { posInt, reqStr } = require('./text');
const { BackendError } = require('./errors');
const { withTransaction } = require('./tx');

/** المرتجعات المعنيّة — نفس تعريفهم: `ref` أحد الاثنين. */
const RETURN_REFS = "ref IN ('return', 'accessory_return')";

/**
 * GET /old-returns-status — db.js:31830.
 *
 * @param {{prepare:Function}} conn
 * @param {number} branchId فرع **الجهاز**
 */
function oldReturnsStatus(conn, branchId) {
  const me = Number(branchId) || 1;

  const oldReturns = conn.prepare(`
    SELECT id, ref, amount, note, wallet_type, wallet_id, kind, created_at
    FROM cash_ledger
    WHERE branch_id = ? AND ${RETURN_REFS} AND user_id IS NULL
    ORDER BY created_at DESC
  `).all(me);

  const fixedReturns = conn.prepare(`
    SELECT id, ref, amount, note, wallet_type, user_id, username, created_at
    FROM cash_ledger
    WHERE branch_id = ? AND ${RETURN_REFS} AND user_id IS NOT NULL
    ORDER BY created_at DESC
    LIMIT 20
  `).all(me);

  const users = conn.prepare(`
    SELECT u.id, u.username, u.full_name, r.name AS role
    FROM auth_users u
    LEFT JOIN auth_roles r ON r.id = u.role_id
    WHERE u.is_active = 1
    ORDER BY u.username
  `).all();

  return {
    needs_fix: oldReturns.length,
    old_returns: oldReturns,
    recent_fixed: fixedReturns,
    users,
  };
}

/**
 * POST /fix-old-returns — db.js:31751 · إسناد المرتجعات القديمة لمستخدم.
 *
 * `user_id` إلزامي (400 بدونه) — والاسم يُكتب معه كما عندهم: `username` في
 * الدفتر هو **نصّ اللحظة**، فلو غُيّر اسم الحساب لاحقًا بقي الدفتر صادقًا
 * عمّا كان وقت الإصلاح.
 *
 * والكتابة في معاملة واحدة: إصلاح نصف المرتجعات يترك دفترًا مختلطًا يصعب
 * تمييز ما تمّ منه عمّا لم يتم.
 *
 * @param {{prepare:Function}} conn
 * @param {object} payload `{user_id, username}`
 * @param {{userId?:number}} actor
 * @param {number} branchId فرع الجهاز
 */
function fixOldReturns(conn, payload, actor = {}, branchId) {
  const p = payload || {};
  const me = Number(branchId) || 1;

  const targetUserId = p.user_id === undefined || p.user_id === null || String(p.user_id).trim() === ''
    ? null
    : posInt(p.user_id, 'رقم المستخدم غير صحيح', 'user_id');
  if (!targetUserId) {
    throw new BackendError('E_INVALID_INPUT', 'يجب تحديد user_id للمستخدم', { status: 400 });
  }
  const targetUsername = p.username ? reqStr(p.username, 'اسم المستخدم غير صحيح', 'username') : null;

  const oldReturns = conn.prepare(`
    SELECT id, ref, amount, note, wallet_type, wallet_id, created_at
    FROM cash_ledger
    WHERE branch_id = ? AND ${RETURN_REFS} AND user_id IS NULL
  `).all(me);

  if (oldReturns.length === 0) {
    return { ok: true, message: 'لا توجد مرتجعات قديمة بحاجة للتصحيح', fixed: 0 };
  }

  withTransaction(conn, () => {
    const upd = conn.prepare('UPDATE cash_ledger SET user_id = ?, username = ? WHERE id = ?');
    for (const r of oldReturns) upd.run(targetUserId, targetUsername, r.id);
  });

  return {
    ok: true,
    message: `تم تصحيح ${oldReturns.length} مرتجع قديم`,
    fixed: oldReturns.length,
    details: oldReturns.map((r) => ({
      id: r.id,
      ref: r.ref,
      amount: r.amount,
      date: r.created_at,
    })),
  };
}

module.exports = { oldReturnsStatus, fixOldReturns, RETURN_REFS };
