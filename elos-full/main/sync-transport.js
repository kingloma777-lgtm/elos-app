// ═══════════════════════════════════════════════════════════════════════════
// main/sync-transport.js — طبقة نقل بين العميل و ELOS Sync Proxy على الـ VPS.
// ───────────────────────────────────────────────────────────────────────────
// الأمان: العميل لم يعد يحمل مفتاح Supabase service_role إطلاقاً. كل الكتابة على
// Supabase بتمرّ عبر الـ proxy (deploy/vps-sync-proxy) اللي بيحمل المفتاح السري
// على السيرفر فقط. العميل يصادق بـ sync_token لكل محل.
// ═══════════════════════════════════════════════════════════════════════════

'use strict';

// رابط الـ proxy (HTTPS) — من البيئة. لو مش متعيّن → المزامنة معطّلة (آمن).
function proxyUrl() {
  const u = process.env.ELOS_SYNC_PROXY_URL;
  return u ? u.replace(/\/+$/, '') : null;
}

// الـ sync_token الحالي (يُحمّل من إعدادات SQLite عند الإقلاع، ويُحدَّث عند الربط)
let _syncToken = process.env.ELOS_SYNC_TOKEN || null;

function setSyncToken(token) { _syncToken = token || null; }
function getSyncToken() { return _syncToken; }

// جاهز للمزامنة المصادَقة؟ (محتاج رابط proxy + token)
function isConfigured() { return !!(proxyUrl() && _syncToken); }
// جاهز للعمليات العامة (provision/link) اللي مش محتاجة token؟
function hasProxy() { return !!proxyUrl(); }

const TIMEOUT_MS = 30000;

async function _request(method, path, { body, auth, query } = {}) {
  const base = proxyUrl();
  if (!base) throw new Error('ELOS_SYNC_PROXY_URL غير معيّن — المزامنة معطّلة');

  let url = base + path;
  if (query) {
    const qs = new URLSearchParams(query).toString();
    if (qs) url += '?' + qs;
  }

  const headers = { 'Content-Type': 'application/json' };
  if (auth) {
    if (!_syncToken) throw new Error('sync_token غير متوفر');
    headers['Authorization'] = 'Bearer ' + _syncToken;
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const resp = await fetch(url, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: controller.signal,
    });

    let json = null;
    try { json = await resp.json(); } catch (_) { json = null; }

    if (!resp.ok) {
      const err = new Error((json && json.error) || `HTTP ${resp.status}`);
      err.status = resp.status;
      // الجسم بيتساب على الخطأ: طابور الموبايل محتاج nextPollMs من رد 503
      err.body = json;
      throw err;
    }
    return json || {};
  } finally {
    clearTimeout(timer);
  }
}

/**
 * رفع بايتات خام (النسخة السحابية) — مش JSON.
 *
 * ⚠️ مهلة أطول من الباقي: ده ملف بميجابايتات على خط رفع بيتي، و30 ثانية
 *    كانت هتقطع كل رفعة على نت بطيء وتسيب المحل من غير نسخة.
 * ⚠️ الفشل هنا **مايوقفش** أي حاجة في البرنامج — المنادي بيبلع الخطأ.
 */
async function postRaw(path, buffer, extraHeaders, timeoutMs) {
  const base = proxyUrl();
  if (!base) throw new Error('ELOS_SYNC_PROXY_URL غير معيّن');
  if (!_syncToken) throw new Error('sync_token غير متوفر');

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs || 5 * 60 * 1000);
  try {
    const resp = await fetch(base + path, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/octet-stream',
        'Content-Length': String(buffer.length),
        Authorization: 'Bearer ' + _syncToken,
        ...(extraHeaders || {}),
      },
      body: buffer,
      signal: controller.signal,
    });
    let json = null;
    try { json = await resp.json(); } catch (_) { json = null; }
    if (!resp.ok) {
      const err = new Error((json && json.error) || `HTTP ${resp.status}`);
      err.status = resp.status;
      err.body = json;
      throw err;
    }
    return json || {};
  } finally {
    clearTimeout(timer);
  }
}

// ───────────────────────────────────────────────────────────────────────────
// واجهة عامة
// ───────────────────────────────────────────────────────────────────────────

// ☁️ النسخة السحابية
async function backupLimits() { return _request('GET', '/api/backup-limits', { auth: true }); }
async function backupList(branchId) {
  return _request('GET', '/api/backup-list', { auth: true, query: { branchId } });
}
async function backupUpload(buffer, { fingerprint, branchId }) {
  return postRaw('/api/backup-upload', buffer, {
    'X-Backup-Fingerprint': fingerprint || '',
    'X-Backup-Branch': String(branchId || 1),
  });
}

// إنشاء/إعادة ربط محل وإصدار sync_token جديد
//   returns: { shopId, email, password, syncToken, supabaseUrl, relinked }
async function provision(machineId, shopName) {
  const r = await _request('POST', '/api/provision', { body: { machineId, shopName } });
  if (r.syncToken) setSyncToken(r.syncToken);
  return r;
}

// 📱 حساب موبايل **لفرع** تحت نفس المحل — بيستخدم التوكن المشترك للمصادقة
//    و**مابيرجّعش توكن جديد** بقصد: التوكن ده هو بوابة مزامنة الفروع،
//    ولو الفرع كتب واحد جديد، الفرعين يشتغلوا على حسابين و`branch_changes`
//    تروح لمحلين = مزامنة الفروع تنقسم.
async function createBranchMobileAccount(machineId, shopName, branchId) {
  return _request('POST', '/api/mobile-account', {
    auth: true, body: { machineId, shopName, branchId },
  });
}

// ربط الديسكتوب بحساب موبايل عبر كود من 6 أحرف
async function linkByCode(code, machineId) {
  const r = await _request('POST', '/api/link-by-code', { body: { code, machineId } });
  if (r.syncToken) setSyncToken(r.syncToken);
  return r;
}

// ربط بريد + كلمة مرور من اختيار المستخدم بحساب المحل (نفس الـ shop_id)
//   returns: { success, email, shopId }
//
// 🔴 `targetShopId` **لازم** على أجهزة الفروع: التوكن مشترك بين كل الفروع،
//    فالـproxy من غيره بيعدّل حساب **الإدارة** — يعني بريد المالك وكلمة
//    مروره بيتدهسوا من جهاز فرع. بنبعت حساب الجهاز نفسه
//    (`mobile_link_shop_id`) والـproxy بيتأكد إنه تابع لنا.
async function setLogin(email, password, machineId, targetShopId) {
  return _request('POST', '/api/set-login', {
    auth: true, body: { email, password, machineId, targetShopId },
  });
}

// upsert دفعة صفوف (الـ proxy يفرض shop_id من الـ token)
// 🔴 P1 (F10): بيرجّع { count, skipped } — البروكسي بيعزل الصف المسموم ويرد 200 مع
//    `skipped: [{local_id, error, code?}]`. قبل كده كنا بنرجّع count بس فالصف بيضيع في صمت.
async function upsert(table, rows, onConflict) {
  const r = await _request('POST', '/api/sync', { auth: true, body: { table, rows, onConflict } });
  return { count: Number(r.count) || 0, skipped: Array.isArray(r.skipped) ? r.skipped : [] };
}

// 👻 P1 (3.11): صفوف السحابة لجدول (تصاعدي بالـlocal_id، > after) — عشان الديسكتوب
//    يلاقي الصفوف الشبح (اتمسحت محليًا قبل الشواهد). الـendpoint بيرجّع صفوف **المحل كله**
//    (من غير فلتر فرع — قيد Micro)؛ كل صف {local_id, branch_id, ts} والفلترة محلية.
//    returns: { rows: [{local_id, branch_id, ts}], tsColumn, legacy }
//    legacy = بروكسي T2 القديم (ids بس من غير branch_id/وقت) → المحرك مابيمسحش بيه.
//    404/400 بيترموا بـ err.status (بروكسي أقدم من الـendpoint / جدول مش مسموح).
async function syncIds(table, after, limit) {
  const r = await _request('GET', '/api/sync-ids', {
    auth: true, query: { table, after: String(Number(after) || 0), limit: String(Math.min(Number(limit) || 2000, 2000)) },
  });
  if (Array.isArray(r.rows)) {
    const rows = r.rows
      .map(x => ({
        local_id: Number(x && x.local_id),
        branch_id: x && x.branch_id != null && Number.isFinite(Number(x.branch_id)) ? Number(x.branch_id) : null,
        ts: x && x.ts != null ? String(x.ts) : null,
      }))
      .filter(x => Number.isFinite(x.local_id));
    return { rows, tsColumn: r.ts_column || null, legacy: false };
  }
  const ids = Array.isArray(r.ids) ? r.ids : (Array.isArray(r.local_ids) ? r.local_ids : []);
  return {
    rows: ids.map(Number).filter(Number.isFinite).map(local_id => ({ local_id, branch_id: null, ts: null })),
    tsColumn: null, legacy: true,
  };
}

// حذف صف (tombstone)
async function del(table, localId) {
  return _request('POST', '/api/delete', { auth: true, body: { table, localId } });
}

// ☁️ تصفير بيانات الفرع في السحابة بعد «حذف جميع البيانات» — بيرجّع { done, deleted, tables }.
//    done:false = السقف خلص ولسه فيه صفوف → نادي تاني. بروكسي قديم بيرد 404.
async function resetBranchData(branchId, includeUnbranched) {
  return _request('POST', '/api/reset-branch-data', {
    auth: true, body: { branchId, includeUnbranched: !!includeUnbranched, confirm: 'RESET_BRANCH_DATA' },
  });
}

// إشعار (منع التكرار يتم على السيرفر)
async function notify(title, message, type) {
  return _request('POST', '/api/notify', { auth: true, body: { title, message, type } });
}

// تليمتري check-in — التوكن اختياري: الأجهزة المتبروجنة بتبعته (ويتسجّل shop_id)، وغير
// المتبروجنة (تجربة/مدفوع بدون مزامنة) بتبلّغ حالتها للـCRM بالـmachineId من غير توكن.
async function checkin(data) {
  return _request('POST', '/api/checkin', { auth: !!_syncToken, body: data });
}

// سحب طلبات الموبايل المعلّقة (إضافة جهاز/فاتورة توريد/...) — يرجّع مصفوفة طلبات
// 📱 `mobileShopId` = حساب الموبايل بتاع **الفرع ده** (إعداد بنطاق الفرع).
//    من غيره الـproxy بيرجّع طلبات حساب المحل — وده اللي كان بيخلّي
//    أي فرعين شغالين يسحبوا نفس الرسالة وكل واحد يسجّلها بفرعه.
// 🌿 WP3: `targetBranchId` (+ `includeUntargeted`) = توجيه طلبات حساب المحل
//    الموحّد بالفرع — كل جهاز يسحب طلبات فرعه بس، وجهاز الإدارة يلتقط كمان
//    الطلبات غير المختومة (موبايلات قديمة). غيابهم = السلوك القديم بالظبط.
async function pullMobileRequests(limit, mobileShopId, targetBranchId, includeUntargeted) {
  const r = await _request('POST', '/api/mobile-requests/pull', {
    auth: true, body: {
      limit: limit || 20,
      mobileShopId: mobileShopId || undefined,
      targetBranchId: targetBranchId == null ? undefined : Number(targetBranchId),
      includeUntargeted: includeUntargeted ? true : undefined,
    },
  });
  return Array.isArray(r.requests) ? r.requests : [];
}

// تعليم طلب موبايل كمُطبَّق أو مرفوض بعد محاولة تطبيقه محليًا
async function completeMobileRequest(id, status, localResult, error, mobileShopId) {
  return _request('POST', '/api/mobile-requests/complete', {
    auth: true, body: { id, status, localResult, error, mobileShopId: mobileShopId || undefined },
  });
}

// ───────────────────────────────────────────────────────────────────────────
// 📥 طابور الموبايل الآمن (P0 — docs/v5/P0-safe-queue-design.md 4.8)
//   claim = حجز ذرّي بـ lease (جهازين مايخدوش نفس الطلب)، complete-v2 idempotent.
//   البروكسي القديم بيرجّع 404 على /claim → main/mobile-inbox.js بيرجع للقديمين فوق.
// ───────────────────────────────────────────────────────────────────────────

// returns: { requests: [...], leaseUntil, nextPollMs }
async function claimMobileRequests(opts) {
  const o = opts || {};
  const r = await _request('POST', '/api/mobile-requests/claim', {
    auth: true, body: {
      limit: o.limit || 20,
      mobileShopId: o.mobileShopId || undefined,
      targetBranchId: o.targetBranchId == null ? undefined : Number(o.targetBranchId),
      includeUntargeted: o.includeUntargeted ? true : undefined,
      claimedBy: o.claimedBy,
      leaseSeconds: o.leaseSeconds || 90,
      supportedTypes: o.supportedTypes,
    },
  });
  return {
    requests: Array.isArray(r.requests) ? r.requests : [],
    leaseUntil: r.leaseUntil || null,
    nextPollMs: Number(r.nextPollMs) || null,
  };
}

// returns: مصفوفة الـ ids اللي اتجدّدت (الناقص = حد تاني خده)
async function renewMobileRequests(ids, claimedBy, leaseSeconds, mobileShopId) {
  const r = await _request('POST', '/api/mobile-requests/renew', {
    auth: true, body: { ids, claimedBy, leaseSeconds: leaseSeconds || 90, mobileShopId: mobileShopId || undefined },
  });
  return Array.isArray(r.renewed) ? r.renewed : [];
}

// body: { id, claimedBy, status, localResult?, warnings?, error?, errorCode?, mobileShopId? }
// returns: { success, outcome: updated|already|conflict|not_found, current }
async function completeMobileRequestV2(body) {
  const b = Object.assign({}, body || {});
  if (!b.mobileShopId) delete b.mobileShopId;
  return _request('POST', '/api/mobile-requests/complete-v2', { auth: true, body: b });
}

async function releaseMobileRequests(ids, claimedBy, mobileShopId) {
  const r = await _request('POST', '/api/mobile-requests/release', {
    auth: true, body: { ids, claimedBy, mobileShopId: mobileShopId || undefined },
  });
  return Array.isArray(r.released) ? r.released : [];
}

// فحص الإيقاف عن بُعد. يرجّع: true (موقوف) / false (شغّال) / null (أوفلاين/خطأ → grace)
async function checkRevoked(machineId) {
  try {
    // محتاج رابط الـproxy بس (مش token): عشان أجهزة التجربة/غير المتبروجنة تتقفل بالإيقاف كمان.
    if (!hasProxy()) return null;
    // نبعت الـtoken لو موجود (للأجهزة المتبروجنة) لكنه مش شرط — الـmachineId هو المفتاح.
    const r = await _request('GET', '/api/revoked', { auth: !!_syncToken, query: { machineId } });
    return r.revoked === true;
  } catch (e) {
    // 403 = الـ token نفسه اتلغى → اعتبره موقوف. أي خطأ تاني → grace (null)
    if (e && e.status === 403) return true;
    return null;
  }
}

// ───────────────────────────────────────────────────────────────────────────
// 👥 P3 (D4): QR v2 + دعوة الأعضاء — البروكسي X1 (members.js + link-tokens.js)
// ───────────────────────────────────────────────────────────────────────────

// توكن ربط موبايل المالك (5 دقايق، مرة واحدة) — QR v2 بدل الإيميل والباسورد.
// `mobileShopId` = حساب موبايل الفرع (لو غير حساب المحل؛ البروكسي بيتأكد من النسب).
// returns: { token, expiresAt }
async function createLinkToken(mobileShopId) {
  const r = await _request('POST', '/api/mobile-link/token', {
    auth: true, body: { mobileShopId: mobileShopId || undefined },
  });
  return { token: r.token, expiresAt: r.expiresAt || null };
}

// دعوة عضو (بائع/مدير) — كود 6 أرقام + كود المحل + توكن للـ QR، 30 دقيقة.
// payload: { role, employeeLocalId, branchId, displayName, desktopUserLocalId, permissions }
// returns: { id, code, token, expiresAt, shopCode }   (409 seats_full → err.status/err.message)
async function createMemberInvite(payload) {
  const p = payload || {};
  const r = await _request('POST', '/api/members/invite', {
    auth: true, body: {
      role: p.role,
      employeeLocalId: p.employeeLocalId == null ? null : Number(p.employeeLocalId),
      branchId: p.branchId == null ? null : Number(p.branchId),
      displayName: p.displayName || null,
      desktopUserLocalId: p.desktopUserLocalId == null ? null : Number(p.desktopUserLocalId),
      permissions: p.permissions || {},
    },
  });
  return { id: r.id, code: r.code, token: r.token, expiresAt: r.expiresAt || null, shopCode: r.shopCode || null };
}

// أعضاء المحل (من غير pin_hash) — D1 (members-sync) بيستخدمها لو موجودة
async function listMembers() {
  const r = await _request('GET', '/api/members', { auth: true });
  return Array.isArray(r.members) ? r.members : null;
}

module.exports = {
  proxyUrl, hasProxy, isConfigured,
  setSyncToken, getSyncToken,
  provision, linkByCode, setLogin, upsert, syncIds, del, resetBranchData, notify, checkin, checkRevoked,
  pullMobileRequests, completeMobileRequest, createBranchMobileAccount,
  claimMobileRequests, renewMobileRequests, completeMobileRequestV2, releaseMobileRequests,
  backupLimits, backupList, backupUpload,
  createLinkToken, createMemberInvite, listMembers,
};

