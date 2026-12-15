// ═══════════════════════════════════════════════════════════════════════════
// main/mobile-invite.js — QR v2 لربط موبايل المالك + دعوة موظف للموبايل (P3 D4)
// ───────────────────────────────────────────────────────────────────────────
// التصميم: docs/v5/P3-members-permissions-design.md §4.2 (الدعوة من الديسكتوب)
//          + §8.1 (QR v2) + القرارات 3 و4. مسارات http-server.js بتنادي دي:
//   POST /mobile-link/generate            → issueLinkQrV2  (QR {"v":2,"t","u"} — مفيش باسورد)
//   POST /mobile-link/legacy-credentials  → legacyCredentials (QR v1 ورا تأكيد — موبايل قديم بس)
//   POST /mobile-link/invite              → createInvite   (كود + كود المحل + QR elos-invite + واتساب)
//
// 🔒 الثلاثة للمدير (admin) بس — requireAdminSession بيقرا x-session-id من الطلب
//    ويتأكد من الدور من جدول users (مش من الجلسة المتخزّنة بس).
// 🔒 ممنوع تسجيل توكن أو كود أو باسورد في أي لوج.
// ═══════════════════════════════════════════════════════════════════════════
'use strict';

const INVITE_ROLES = new Set(['salesperson', 'manager']);
const DEFAULT_MAX_DISCOUNT = 5; // قرار 3

function intOrNull(v) {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isSafeInteger(n) ? n : NaN;
}

function header(req, name) {
  const h = (req && req.headers) || {};
  if (typeof h.get === 'function') return h.get(name) || '';
  return h[name] || h[name.toLowerCase()] || '';
}

/**
 * المدير بس. returns {ok:true, userId} أو {ok:false, status, error}
 * @param {object} req          طلب http (headers)
 * @param {object} db
 * @param {Map}    activeSessions  ctx.activeSessions
 */
function requireAdminSession(req, db, activeSessions) {
  const sid = String(header(req, 'x-session-id') || '');
  const session = sid && activeSessions && activeSessions.get(sid);
  if (!session) return { ok: false, status: 401, error: 'لازم تسجّل دخول الأول' };
  let row = null;
  try { row = db.prepare('SELECT id, role, is_active FROM users WHERE id = ?').get(session.userId); } catch (_) { row = null; }
  if (!row || row.is_active === 0 || row.role !== 'admin') {
    return { ok: false, status: 403, error: 'الخاصية دي للمدير بس' };
  }
  session.lastActivity = Date.now();
  return { ok: true, userId: row.id };
}

function buildLinkQrV2(token, supabaseUrl) {
  return JSON.stringify({ v: 2, t: token, u: supabaseUrl || '' });
}

function buildInviteQr(token, shopCode) {
  return `elos-invite:${token}` + (shopCode ? `?s=${shopCode}` : '');
}

function formatExpiry(expiresAt) {
  const d = expiresAt ? new Date(expiresAt) : null;
  if (!d || isNaN(d.getTime())) return '';
  const hh = d.getHours(), mm = String(d.getMinutes()).padStart(2, '0');
  const h12 = ((hh + 11) % 12) + 1;
  return `${h12}:${mm} ${hh < 12 ? 'ص' : 'م'}`;
}

function buildWhatsappText({ displayName, shopName, shopCode, code, expiresAt }) {
  const until = formatExpiry(expiresAt);
  return [
    `أهلاً ${displayName || ''} 👋`.trim(),
    `اتعملّك حساب على تطبيق ELOS للموبايل${shopName ? ` (${shopName})` : ''}.`,
    '1️⃣ نزّل تطبيق ELOS وافتح «دخول كموظف»',
    `2️⃣ اكتب كود المحل: *${shopCode || ''}*`,
    `3️⃣ واكتب كود الدعوة: *${code}*`,
    'أو امسح الـ QR من شاشة الكمبيوتر.',
    `⏳ الكود لمرة واحدة${until ? ` وصالح لحد ${until}` : ' وصالح 30 دقيقة'}.`,
  ].join('\n');
}

/** خطأ البروكسي → {status, json} برسالة عربي واضحة */
function inviteErrorResponse(e) {
  const code = String((e && e.message) || '');
  const st = e && e.status;
  if (st === 409 || code === 'seats_full') {
    return { status: 409, json: { success: false, seatsFull: true, error: 'seats_full',
      message: 'كل مقاعد الموبايل مستخدمة (المالك + الموظفين اللي اتفعّلوا أو عندهم دعوة مفتوحة). اشتري مقعد إضافي عشان تفعّل موظف جديد.' } };
  }
  if (code === 'employee_not_found') {
    return { status: 400, json: { success: false, error: code,
      message: 'الموظف ده لسه ماوصلش السحابة. استنى دقيقة لحد ما المزامنة تخلص وجرّب تاني.' } };
  }
  if (code === 'role_not_allowed') {
    return { status: 400, json: { success: false, error: code, message: 'الدور ده مش مسموح للدعوة.' } };
  }
  if (st === 404) {
    return { status: 502, json: { success: false, error: 'proxy_outdated',
      message: 'سيرفر المزامنة لسه ماتحدّثش لخاصية الأعضاء. جرّب بعدين.' } };
  }
  if (st === 401 || st === 403) {
    return { status: 502, json: { success: false, error: 'not_registered',
      message: 'الجهاز ده مش متسجّل على خدمة المزامنة. اتأكد إن النت شغّال وإن ربط الموبايل متفعّل.' } };
  }
  return { status: 502, json: { success: false, error: 'invite_failed',
    message: 'مقدرناش نعمل الدعوة دلوقتي. اتأكد من النت وجرّب تاني.' } };
}

/** يحمّل sync_token من الإعدادات لو الـ transport لسه مالوش */
function ensureToken(db, ctx, transport) {
  if (transport.getSyncToken && transport.getSyncToken()) return true;
  const tok = ctx.readSetting('mobile_link_sync_token', db);
  if (tok && transport.setSyncToken) { transport.setSyncToken(tok); return true; }
  return false;
}

/**
 * QR v2 للمالك. الحساب لازم يكون اتعمل قبلها (http-server بيعمله).
 * returns { v2: true, qr, token, expiresAt } أو { v2: false, reason }
 */
async function issueLinkQrV2({ db, ctx, transport, supabaseUrl }) {
  if (!transport.hasProxy || !transport.hasProxy()) return { v2: false, reason: 'no_proxy' };
  if (!ensureToken(db, ctx, transport)) return { v2: false, reason: 'no_token' };
  const mobileShopId = ctx.readSetting('mobile_link_shop_id', db) || null;
  try {
    const r = await transport.createLinkToken(mobileShopId);
    if (!r || !r.token) return { v2: false, reason: 'token_failed' };
    return { v2: true, qr: buildLinkQrV2(r.token, supabaseUrl), expiresAt: r.expiresAt };
  } catch (e) {
    return { v2: false, reason: e && e.status === 404 ? 'proxy_outdated' : 'token_failed' };
  }
}

/** QR v1 القديم {u,e,p} — لموبايل قديم بس، ورا تأكيد في الشاشة (قرار 4) */
function legacyCredentials({ db, ctx, supabaseUrl }) {
  const email = ctx.readSetting('mobile_link_email', db);
  if (!email) return { status: 404, json: { success: false, error: 'الموبايل لسه مش مربوط' } };
  const password = ctx.readSetting('mobile_link_password', db) || '';
  return { status: 200, json: { success: true, email, password, supabaseUrl: supabaseUrl || '',
    qr: JSON.stringify({ u: supabaseUrl || '', e: email, p: password }) } };
}

/**
 * يتحقق من طلب الدعوة محلياً ويبني جسم البروكسي.
 * body: { employeeId, role, maxDiscountPercent?, mode: 'shadow'|'existing', desktopUserId?, displayName? }
 * returns { payload, employee } أو { status, json }
 */
function prepareInvite(db, ctx, body) {
  const b = body || {};
  const bad = (message) => ({ status: 400, json: { success: false, error: 'bad_request', message } });
  const role = String(b.role || 'salesperson');
  if (!INVITE_ROLES.has(role)) return bad('الدور لازم يكون بائع أو مدير');
  const employeeId = intOrNull(b.employeeId);
  if (!(employeeId > 0)) return bad('اختار الموظف');
  const emp = db.prepare('SELECT id, name, phone, status FROM employees WHERE id = ?').get(employeeId);
  if (!emp) return bad('الموظف مش موجود');
  if (emp.status && emp.status !== 'active') return bad('الموظف مش نشط');

  let maxDiscount = DEFAULT_MAX_DISCOUNT;
  if (b.maxDiscountPercent !== undefined && b.maxDiscountPercent !== null && b.maxDiscountPercent !== '') {
    maxDiscount = Number(b.maxDiscountPercent);
    if (!Number.isFinite(maxDiscount) || maxDiscount < 0 || maxDiscount > 100) return bad('حد الخصم لازم يكون من 0 لـ 100%');
  }
  // قرار 3: بائع عمره ما يطلع بخصم مفتوح (0 على الديسكتوب = بلا حد)
  if (role === 'salesperson' && !(maxDiscount > 0)) maxDiscount = DEFAULT_MAX_DISCOUNT;

  let desktopUserLocalId = null;
  const mode = b.mode === 'existing' ? 'existing' : 'shadow';
  if (mode === 'existing') {
    const uid = intOrNull(b.desktopUserId);
    if (!(uid > 0)) return bad('اختار اليوزر الموجود');
    const u = db.prepare('SELECT id, role, is_active, employee_id FROM users WHERE id = ?').get(uid);
    if (!u || u.is_active === 0) return bad('اليوزر مش موجود أو موقوف');
    if (u.role === 'admin') return bad('مينفعش تربط حساب المدير بموظف موبايل');
    if (u.employee_id && Number(u.employee_id) !== employeeId) return bad('اليوزر ده مربوط بموظف تاني');
    desktopUserLocalId = uid;
  }
  // mode = shadow → desktopUserLocalId = null: members-sync (D1) بيعمل يوزر `mobile:<employee>`
  // بعد ما الموظف يفعّل (بالحدود دي)، أو بيربط يوزر موجود لنفس الموظف.

  const displayName = String(b.displayName || emp.name || '').trim().slice(0, 120) || null;
  return {
    employee: emp,
    payload: {
      role,
      employeeLocalId: employeeId,
      branchId: ctx.currentBranchId(db),
      displayName,
      desktopUserLocalId,
      permissions: { capabilities: { maxDiscountPercent: maxDiscount } },
    },
  };
}

/** returns {status, json} */
async function createInvite({ db, ctx, transport, body }) {
  const prep = prepareInvite(db, ctx, body);
  if (!prep.payload) return prep;
  if (!transport.hasProxy || !transport.hasProxy()) {
    return { status: 500, json: { success: false, error: 'no_proxy', message: 'سيرفر المزامنة غير مهيأ (ELOS_SYNC_PROXY_URL).' } };
  }
  if (!ensureToken(db, ctx, transport)) {
    return { status: 400, json: { success: false, error: 'not_registered',
      message: 'الجهاز ده لسه ما سجّلش على خدمة المزامنة. فعّل ربط الموبايل من الإعدادات الأول.' } };
  }
  let r;
  try {
    r = await transport.createMemberInvite(prep.payload);
  } catch (e) {
    return inviteErrorResponse(e);
  }
  if (!r || !r.code || !r.token) return inviteErrorResponse(new Error('invite_failed'));
  let shopName = null;
  try { shopName = ctx.readSetting('companyName', db); } catch (_) { shopName = null; }
  const whatsappText = buildWhatsappText({
    displayName: prep.payload.displayName, shopName, shopCode: r.shopCode, code: r.code, expiresAt: r.expiresAt,
  });
  return { status: 200, json: {
    success: true,
    code: r.code,
    shopCode: r.shopCode,
    expiresAt: r.expiresAt,
    qr: buildInviteQr(r.token, r.shopCode),
    role: prep.payload.role,
    maxDiscountPercent: prep.payload.permissions.capabilities.maxDiscountPercent,
    employeePhone: prep.employee.phone || null,
    whatsappText,
  } };
}

module.exports = {
  requireAdminSession, buildLinkQrV2, buildInviteQr, buildWhatsappText, inviteErrorResponse,
  issueLinkQrV2, legacyCredentials, prepareInvite, createInvite,
  DEFAULT_MAX_DISCOUNT, INVITE_ROLES,
};

