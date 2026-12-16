'use strict';
/**
 * ربط الموبايل وبريد المحل — بديل تيمو المحلي لمسارات `/mobile-link/*`.
 *
 * الأصل كان يربط الحساب بخدمة الشركة الأم ويخزّن كلمة المرور نصًا صريحًا
 * ويعيدها في QR قديم. هنا لا خدمة خارجية ولا كلمة مرور صريحة:
 * البريد وكلمة المرور (scrypt) ونطاق الفرع في إعدادات الفرع نفسه،
 * وQR بتوكن لمرة واحدة قصير العمر يُخزَّن مجزّأً فقط.
 */
const crypto = require('node:crypto');
const { currentBranchId } = require('./settings');
const { withTransaction } = require('./tx');

const KEYS = [
  'mobile_link_email', 'mobile_link_password', 'mobile_link_password_hash',
  'mobile_link_shop_id', 'mobile_link_qr_token_hash', 'mobile_link_qr_expires_at',
  'mobile_link_invites', 'mobile_link_code_guard',
];
const EMAIL_RE = /^[A-Za-z0-9.!#$%&*+/=?^_{|}~-]+@[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?)+$/;
const RESERVED = /@(elos-mobile\.app|temo-mobile\.app)$/i;

function branchOf(db, actor = {}) {
  const bound = Number(actor.branchId) || 0;
  return bound > 0 ? bound : currentBranchId(db);
}
function read(db, branchId, key) {
  const r = db.prepare('SELECT value FROM settings WHERE branch_id = ? AND key = ?').get(branchId, key);
  return r ? r.value : null;
}
function write(db, branchId, key, value) {
  db.prepare(`INSERT INTO settings (branch_id, key, value, category, updated_at)
    VALUES (?, ?, ?, 'mobile_link', datetime('now','localtime'))
    ON CONFLICT(branch_id, key) DO UPDATE SET value = excluded.value,
      category = 'mobile_link', updated_at = datetime('now','localtime')`)
    .run(branchId, key, value);
}
function del(db, branchId, key) {
  db.prepare('DELETE FROM settings WHERE branch_id = ? AND key = ?').run(branchId, key);
}
const sha = (v) => crypto.createHash('sha256').update(String(v)).digest('hex');
function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, salt, 64).toString('hex');
  return `scrypt:${salt}:${hash}`;
}
function isGenerated(email) {
  return !!email && /@elos-mobile\.app$/i.test(String(email).trim());
}
function status(db, actor = {}) {
  const branchId = branchOf(db, actor);
  const email = read(db, branchId, 'mobile_link_email');
  const generated = isGenerated(email);
  return {
    linked: !!email,
    email: email || null,
    shopId: read(db, branchId, 'mobile_link_shop_id'),
    branchId,
    isGenerated: generated,
    recoveryReady: !!email && !generated && EMAIL_RE.test(email),
  };
}
const plainBody = (b) => (b && typeof b === 'object' && !Array.isArray(b) ? b : null);
function setLogin(db, body = {}, actor = {}) {
  body = plainBody(body);
  if (!body || typeof body.email !== 'string' || typeof body.password !== 'string') {
    return { status: 400, json: { success: false, error: 'صيغة البريد الإلكتروني غير صحيحة' } };
  }
  const email = body.email.trim().toLowerCase();
  const password = body.password;
  if (email.length > 254 || password.length > 256) return { status: 400, json: { success: false, error: 'البريد أو كلمة المرور طويل جدًا' } };
  if (!EMAIL_RE.test(email)) return { status: 400, json: { success: false, error: 'صيغة البريد الإلكتروني غير صحيحة' } };
  if (RESERVED.test(email)) return { status: 400, json: { success: false, error: 'هذا النطاق محجوز للحسابات المولّدة تلقائياً' } };
  if (password.length < 8 || !/[a-zA-Z]/.test(password) || !/[0-9]/.test(password)) {
    return { status: 400, json: { success: false, error: 'كلمة المرور: 8 أحرف على الأقل وتحتوي حرفاً ورقماً على الأقل' } };
  }
  const branchId = branchOf(db, actor);
  // بريد واحد لفرع واحد داخل نفس القاعدة: لا يدوس فرع على بريد فرع آخر.
  const taken = db.prepare(
    "SELECT branch_id FROM settings WHERE key = 'mobile_link_email' AND lower(value) = ? AND branch_id <> ?"
  ).get(email, branchId);
  if (taken) return { status: 409, json: { success: false, error: 'هذا البريد مسجّل بالفعل لحساب آخر — استخدم بريداً مختلفاً' } };
  withTransaction(db, () => {
    write(db, branchId, 'mobile_link_email', email);
    write(db, branchId, 'mobile_link_password_hash', hashPassword(password));
    del(db, branchId, 'mobile_link_password'); // لا نص صريح أبدًا
    if (!read(db, branchId, 'mobile_link_shop_id')) write(db, branchId, 'mobile_link_shop_id', String(branchId));
    if (!read(db, branchId, 'mobile_machine_id')) {
      write(db, branchId, 'mobile_machine_id', crypto.randomBytes(8).toString('hex'));
    }
  });
  // لا نعيد كلمة المرور (الأصل كان يعيدها) — الشاشة تحتاج success/email فقط.
  return { status: 200, json: { success: true, email, shopId: read(db, branchId, 'mobile_link_shop_id'), branchId } };
}
function reset(db, actor = {}) {
  const branchId = branchOf(db, actor);
  withTransaction(db, () => { for (const k of KEYS) del(db, branchId, k); });
  // mobile_machine_id يبقى كما الأصل
  return { status: 200, json: { success: true, message: 'Mobile link reset' } };
}
function generate(db, actor = {}, now = Date.now()) {
  const st = status(db, actor);
  if (!st.recoveryReady) {
    return { status: 400, json: { success: false, error: 'سجّل بريد المحل الأول من «البيانات ← بريد المحل»', reason: 'no_email' } };
  }
  const token = crypto.randomBytes(32).toString('base64url');
  const expiresAt = new Date(now + 5 * 60 * 1000).toISOString();
  write(db, st.branchId, 'mobile_link_qr_token_hash', sha(token));
  write(db, st.branchId, 'mobile_link_qr_expires_at', expiresAt);
  const qr = JSON.stringify({ v: 2, t: token, u: st.email, branchId: st.branchId, app: 'temo' });
  return { status: 200, json: { success: true, already_linked: true, email: st.email, shopId: st.shopId, v2: true, qr, expiresAt } };
}
function legacyCredentials() {
  // انحراف أمني مقصود: لا كلمة مرور صريحة محفوظة أصلًا فلا شيء يُعاد.
  return { status: 400, json: { success: false, error: 'بيانات الدخول القديمة غير متاحة في تيمو لأسباب أمنية — استخدم كود QR الجديد' } };
}
function readInvites(db, branchId) {
  // Corrupt invites setting must fail closed as empty, never throw
  // (.filter/.find on a parsed object/string) and never resurrect codes.
  try {
    const parsed = JSON.parse(read(db, branchId, 'mobile_link_invites') || '[]');
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((i) => i && typeof i === 'object' && !Array.isArray(i)
      && typeof i.codeHash === 'string' && i.codeHash.length === 64);
  } catch (_e) { return []; }
}
function invite(db, body = {}, actor = {}, now = Date.now()) {
  body = plainBody(body);
  if (!body) return { status: 400, json: { success: false, error: 'اختر الموظف' } };
  const branchId = branchOf(db, actor);
  const employeeId = Number(body.employeeId || body.employee_id);
  if (!Number.isInteger(employeeId) || employeeId <= 0) {
    return { status: 400, json: { success: false, error: 'اختر الموظف' } };
  }
  const emp = db.prepare('SELECT id, name, phone, branch_id, status FROM employees WHERE id = ?').get(employeeId);
  if (!emp || Number(emp.branch_id) !== branchId) {
    return { status: 404, json: { success: false, error: 'الموظف غير موجود في هذا الفرع' } };
  }
  if (emp.status && emp.status !== 'active') {
    return { status: 400, json: { success: false, error: 'الموظف غير نشط' } };
  }
  const ROLES = ['cashier', 'manager', 'admin', 'accountant', 'technician'];
  const role = body.role == null || body.role === '' ? null : String(body.role);
  if (role && !ROLES.includes(role)) return { status: 400, json: { success: false, error: 'دور غير معروف' } };
  let maxDiscountPercent = body.maxDiscountPercent ?? null;
  if (maxDiscountPercent !== null) {
    maxDiscountPercent = Number(maxDiscountPercent);
    if (!Number.isFinite(maxDiscountPercent) || maxDiscountPercent < 0 || maxDiscountPercent > 100) {
      return { status: 400, json: { success: false, error: 'أقصى خصم: من 0 إلى 100' } };
    }
  }
  let desktopUserId = null;
  if (body.desktopUserId != null && body.desktopUserId !== '') {
    desktopUserId = Number(body.desktopUserId);
    const du = Number.isInteger(desktopUserId)
      ? db.prepare('SELECT id, branch_id, work_branch_id FROM users WHERE id = ?').get(desktopUserId) : null;
    const duBranch = du ? Number(du.work_branch_id ?? du.branch_id ?? 0) : -1;
    if (!du || (duBranch !== 0 && duBranch !== branchId)) {
      return { status: 400, json: { success: false, error: 'مستخدم سطح المكتب غير موجود في هذا الفرع' } };
    }
  }
  const code = String(crypto.randomInt(100000, 1000000));
  const expiresAt = new Date(now + 30 * 60 * 1000).toISOString();
  // Audit-D78: دعوة جديدة لنفس الموظف تلغي القديمة، وسقف إجمالي — وإلا
  // تراكمت أكواد 6 أرقام صالحة وسهل التخمين.
  let invites = readInvites(db, branchId)
    .filter((i) => !i.usedAt && Date.parse(i.expiresAt) > now && Number(i.employeeId) !== employeeId);
  if (invites.length >= 20) invites = invites.slice(-19);
  invites.push({
    codeHash: sha(code), employeeId, branchId, desktopUserId, role, maxDiscountPercent,
    expiresAt, usedAt: null,
  });
  write(db, branchId, 'mobile_link_invites', JSON.stringify(invites));
  const shopCode = String(branchId).padStart(4, '0');
  const qr = JSON.stringify({ app: 'temo-invite', shopCode, code, branchId });
  return {
    status: 200,
    json: {
      success: true, code, shopCode, qr, expiresAt, employeePhone: emp.phone || '',
      whatsappText: `كود تفعيل تيمو: ${shopCode} · ${code} (صالح 30 دقيقة)`,
    },
  };
}
function linkByCode(db, body = {}, actor = {}, now = Date.now()) {
  body = plainBody(body);
  const code = body && typeof body.code === 'string' ? body.code.trim().toUpperCase() : '';
  if (!code || code.length < 6 || code.length > 32) {
    return { status: 400, json: { success: false, error: 'كود غير صالح. يجب أن يكون 6 أحرف.' } };
  }
  const branchId = branchOf(db, actor);
  let guard = { fails: 0, lockedUntil: 0 };
  try {
    const parsed = JSON.parse(read(db, branchId, 'mobile_link_code_guard') || '{}');
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      guard = { fails: Number(parsed.fails) || 0, lockedUntil: Number(parsed.lockedUntil) || 0 };
    }
  } catch (_e) {}
  if (Number(guard.lockedUntil) > now) {
    return { status: 429, json: { success: false, error: 'محاولات كتير غلط. استنى 15 دقيقة وحاول تاني.' } };
  }
  const invites = readInvites(db, branchId);
  const found = invites.find((i) => i.codeHash === sha(code));
  if (!found || found.usedAt || Date.parse(found.expiresAt) <= now) {
    guard.fails = (Number(guard.fails) || 0) + 1;
    if (guard.fails >= 5) { guard.lockedUntil = now + 15 * 60 * 1000; guard.fails = 0; }
    write(db, branchId, 'mobile_link_code_guard', JSON.stringify(guard));
    return { status: 404, json: { success: false, error: 'الكود غير موجود أو منتهي. تأكد من إدخاله بشكل صحيح.' } };
  }
  del(db, branchId, 'mobile_link_code_guard');
  found.usedAt = new Date(now).toISOString();
  write(db, branchId, 'mobile_link_invites', JSON.stringify(invites));
  const st = status(db, actor);
  return {
    status: 200,
    json: { success: true, email: st.email, shopId: st.shopId, employeeId: found.employeeId, message: 'تم الربط بنجاح!' },
  };
}
module.exports = { status, setLogin, reset, generate, legacyCredentials, invite, linkByCode, isGenerated };
