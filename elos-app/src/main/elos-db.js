'use strict';

/**
 * جسر البيانات — `elos-db://` كما يناديه ريندررهم، إلى شريحتنا الخلفية.
 *
 * ريندررهم لا يتكلّم IPC في البيانات: `pos.js:756` و`api.js:291` يبنيان
 * `fetch('elos-db://<route>', {method, body})` وينتظران JSON. لذلك سطحهم
 * الحقيقي طبقتان:
 *
 *   ١. `contextBridge` — 22 دالة (نافذة، طباعة، لوحة معلّقة). في preload.js.
 *   ٢. `elos-db://` — المسارات التجارية. هنا.
 *
 * هذه الوحدة تُسجَّل كبروتوكول `elos-db` في main.js، فتمرّ كل طلباتهم من
 * القرص إلى دوالنا بلا شبكة ولا تعديل في ملفاتهم.
 *
 * قاعدتان تحكمان الملف:
 *   · **لا حساب على المال.** كل رقم نقدّمه إمّا عاد من الـbackend محسوبًا،
 *     أو صفرٌ بالبناء (شريحتنا تبيع كاش كاملًا فلا باقي). لا جمع ولا طرح هنا.
 *   · **لا اختراع شكل.** أسماء الحقول والوسائط مأخوذة من `db.js` مرجعهم
 *     (`sell` 7309، `accessory-sale` 27072، `return-sale` 9707،
 *     `return-invoice` 8496، `clients` 12692، `clients-add` 12926،
 *     `inventory` 4625، `devices` 5586). ما لا نملكه لا نُلفّقه: يُحذف.
 */

const { BackendError, ValidationError } = require('../backend/errors');
const authz = require('./authz');
const { summarize } = require('../backend/inventory-revaluation');
const { listLocations, KIND_TABLE } = require('../backend/item-location');
const { svg: qrSvg, clampText: qrText } = require('../backend/qr');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const backupArchive = require('./backup-archive');
const viewScope = require('../backend/view-scope');
const { clientStatementData, dateRangeSargable } = require('../backend/client-statement');
const { runIntegrityCheck } = require('../backend/wallets');
const { moneyDp } = require('../backend/money');
const { shortageItems, stripCosts, SHORTAGE_KINDS } = require('../backend/shortages');
const { fixOldReturns } = require('../backend/old-returns');
const { currentBranchId } = require('../backend/settings');
const { HeldInvoicesBackend, errorResponse: heldErrorResponse } = require('../backend/held-invoices');
const { HeldPurchasesBackend } = require('../backend/held-purchases');
const { StoreBackend } = require('../backend/store');
const { StoreRequestsBackend } = require('../backend/store-requests');
const { StorefrontBackend } = require('../backend/storefront');
const scanner = require('../backend/scanner');
const { WhatsAppQueue } = require('../backend/whatsapp-queue');
const mobileLink = require('../backend/mobile-link');
const repairActions = require('../backend/repair-ticket-actions');
const { DemoSeedBackend } = require('../backend/demo-seed');

const APP_VERSION = (() => {
  try { return require('../../package.json').version; } catch (_err) { return null; }
})();

const JSON_HEADERS = {
  'content-type': 'application/json; charset=utf-8',
  'cache-control': 'no-store',
  // الطلب من `app://elos` إلى `elos-db://…` أصلٌ آخر، وريندررهم يرسل
  // `x-session-id` و`content-type: application/json` — فالطلب ليس بسيطًا
  // ويحتاج فحصًا مسبقًا. هذه الرؤوس تجعل كل ردّ صالحًا لأي أصل محلي.
  'access-control-allow-origin': '*',
  'access-control-allow-headers': '*',
  'access-control-allow-methods': 'GET, POST, PUT, DELETE, OPTIONS',
  'access-control-expose-headers': '*',
};

const json = (value, status = 200) =>
  new Response(JSON.stringify(value === undefined ? null : value), { status, headers: JSON_HEADERS });

/** شكل خطئهم: `{error: '<message>'}` وحالة HTTP — نفس `err()` في db.js. */
const fail = (message, status = 400, headers) => new Response(
  JSON.stringify({ error: String(message) }),
  { status, headers: { ...JSON_HEADERS, ...(headers || {}) } }
);

/**
 * الفاتورة المعلّقة (`db/held-invoices.js`): أخطاؤها `HeldError` بشكل
 * `{error, error_code, details}` وبحالتها (400/403/404/409) — تُترجَم هنا
 * كما يفعل `errorResponse` عندهم، لا عبر `asResponse` (الذي يعيد 409 فقط
 * لـBackendError بأسماء أخرى).
 */
const heldOf = (ctx) => ctx.held || (ctx.held = new HeldInvoicesBackend({ db: ctx.app, views: ctx.views }));
const heldPurchasesOf = (ctx) => ctx.heldPurchases
  || (ctx.heldPurchases = new HeldPurchasesBackend({ db: ctx.app, views: ctx.views, held: heldOf(ctx) }));
const heldJson = (fn) => {
  try {
    return json(fn());
  } catch (e) {
    if (e && e.name === 'HeldError') {
      const r = heldErrorResponse(e);
      return json(r.body, r.status);
    }
    throw e;
  }
};
const heldJsonAsync = async (fn) => {
  try {
    return json(await fn());
  } catch (e) {
    if (e && e.name === 'HeldError') {
      const r = heldErrorResponse(e);
      return json(r.body, r.status);
    }
    throw e;
  }
};

/**
 * ستور المحل (db/store.js:772-810 عندهم): أخطاؤه StoreError بشكل
 * `{error}` وبحالتها (400/403/404/409) — نفس `ctx.err` عندهم.
 * البناء كسول كما heldOf: لا اعتماد على ترتيب إقلاع main.
 */
const storeOf = (ctx) => ctx.store || (ctx.store = new StoreBackend({ db: ctx.app }));
const storeJson = (fn) => {
  try { return json(fn()); } catch (e) {
    if (e && e.name === 'Error' && Number.isInteger(e.status)) return fail(e.message, e.status);
    throw e;
  }
};
const storeJsonAsync = async (fn) => {
  try { return json(await fn()); } catch (e) {
    if (e && e.name === 'Error' && Number.isInteger(e.status)) return fail(e.message, e.status);
    throw e;
  }
};


/**
 * طلبات حجز الستور S3 (db/store-requests.js handle:469-498 عندهم):
 * أخطاؤها StoreRequestError بشكل `{error, error_code, ...details}`
 * (التفاصيل علوية لا مدفونة) وبحالتها؛ وأخطاء الفاتورة المعلّقة
 * HeldError بشكلها المعتاد `{error, error_code, details}`.
 * البناء كسول كما storeOf، ويشارك heldOf نفسه.
 */
const storeRequestsOf = (ctx) => ctx.storeRequests
  || (ctx.storeRequests = new StoreRequestsBackend({ db: ctx.app, held: heldOf(ctx) }));
const storefrontOf = (ctx) => ctx.storefront
  || (ctx.storefront = new StorefrontBackend({ db: ctx.app, held: heldOf(ctx) }));
const waQueueOf = (ctx) => ctx.waQueue || (ctx.waQueue = new WhatsAppQueue({ db: ctx.app }));
const demoOf = (ctx) => ctx.demoSeed || (ctx.demoSeed = new DemoSeedBackend({ db: ctx.app, auth: ctx.auth, settings: ctx.settings }));
const demoJson = (fn) => { try { return json(fn()); } catch (e) { if (e instanceof BackendError) return fail(e.message, /CONFLICT/.test(e.code) ? 409 : /FORBIDDEN/.test(e.code) ? 403 : /UNAUTHORIZED/.test(e.code) ? 401 : 400); throw e; } };
const ownedJson = (fn) => {
  try { return json(fn()); } catch (e) {
    if (e && ['StorefrontError', 'ScannerError', 'WhatsAppQueueError'].includes(e.name)) {
      return json(Object.assign({ ok: false, error: e.message, error_code: e.code }, e.details || {}), e.status || 400);
    }
    if (e && e.name === 'HeldError') {
      const r = heldErrorResponse(e);
      return json(r.body, r.status);
    }
    throw e;
  }
};
/**
 * طلبات الفروع (db.js:16051-16146): أخطاؤهم `{error}` فقط بحالتها،
 * وposInt يرمي نصًّا خامًا 400 — لا code/details.
 */
const branchReqJson = (fn) => {
  try { return json(fn()); } catch (e) {
    if (e && e.name === 'BranchRequestError') {
      return e.raw ? new Response(e.message, { status: e.status || 400 })
        : json({ error: e.message }, e.status || 400);
    }
    throw e;
  }
};

const storeReqJson = (fn) => {
  try { return json(fn()); } catch (e) {
    if (e && e.name === 'StoreRequestError') {
      return json(Object.assign({ error: e.message, error_code: e.code }, e.details || {}), e.status || 409);
    }
    if (e && e.name === 'HeldError') {
      const r = heldErrorResponse(e);
      return json(r.body, r.status);
    }
    throw e;
  }
};

/**
 * `requireAdmin` عندهم (db/middleware.js:835): **الدور لا الصلاحية**.
 *
 * بعض المسارات تُفحص مرتين عندهم: الصلاحية في البوابة، ثم الدور في المعالج.
 * الفرق ليس شكليًّا — دور مخصّص يملك `settings/write` كاملًا وليس `admin`
 * يُرفض من مسار الإدارة: كتابة إعداد ليست إدارة فرع.
 *
 * @returns {Response|null} ردّ الرفض، أو null للمتابعة
 */
const adminOnly = (ctx) => (
  ctx.session && String(ctx.session.role) === 'admin'
    ? null
    : fail('هذه العملية مخصصة للمديرين فقط', 403)
);

/** أخطاء الإعدادات بشكل الأصل: {error} فقط (err() عندهم، بلا code/details). */
const settingsJson = (fn) => {
  try { return json(fn()); } catch (e) {
    if (e instanceof BackendError) {
      const status = /NOT_FOUND/.test(e.code) ? 404
        : /FORBIDDEN/.test(e.code) ? 403
          : /UNAUTHORIZED/.test(e.code) ? 401 : 400;
      return fail(e.message, status);
    }
    throw e;
  }
};

/**
 * النسخة الاحتياطية قاعدة الشركة كلها: مدير غير مربوط أو مربوط بالرئيسي
 * فقط — مدير فرع لا يُخرج بيانات بقية الفروع في ملف (الأصل يسمح لأي مدير).
 */
const backupGuard = (ctx) => {
  const no = adminOnly(ctx); if (no) return no;
  const bound = Number(ctx.session && ctx.session.branchId) || 0;
  if (bound > 0 && bound !== 1) return fail('النسخ الاحتياطي للفرع الرئيسي فقط', 403);
  return null;
};
/** خدمة LAN المحقونة من main (deps.lan) — غيابها خطأ صريح لا بديل. */
const lanOf = (ctx) => (ctx && ctx.lan ? ctx.lan : null);
const lanMissing = () => fail('خدمة الشبكة المحلية غير مهيّأة', 503);
/** هدف بعيد من ?__target=ip:port (تحويل blockNetwork) أو ?ip=&port=. */
const lanTarget = (url) => {
  const t = url && url.searchParams ? url.searchParams.get('__target') : null;
  if (t) {
    const [ip, port] = String(t).split(':');
    return { ip, port: Number(port) || 48572 };
  }
  const ip = url && url.searchParams ? url.searchParams.get('ip') : null;
  return ip ? { ip, port: Number(url.searchParams.get('port')) || 48572 } : null;
};
const actorOfSettings = (ctx, extra = {}) => ({
  userId: ctx.session ? ctx.session.userId : null,
  role: ctx.session ? ctx.session.role : null,
  branchId: ctx.session ? ctx.session.branchId : 0,
  ...extra,
});

/**
 * الفاعل كما تحتاجه وحدات الـBackend: `{userId, username, branchId, role}`.
 * لا شيء غير موجود في الجلسة يُختلق — الجلسة بلا مستخدم تعطي `null`.
 */
/** أخطاء الفروع بشكل الأصل: {error} فقط، وposInt نصّ خام 400 (context.js:99). */
const branchJson = (fn) => {
  try { return json(fn()); } catch (e) {
    if (e instanceof BackendError) {
      if (e.details && e.details.raw) return new Response(e.message, { status: 400 });
      const status = /NOT_FOUND/.test(e.code) ? 404
        : /CONFLICT/.test(e.code) ? 409
          : /FORBIDDEN/.test(e.code) ? 403 : 400;
      return fail(e.message, status);
    }
    return fail(e && e.message ? e.message : String(e), 500);
  }
};

/**
 * Batch 13 branch-transfers: original errors are bare `{error}` (err()),
 * posInt throws a raw-text 400 Response, held-guard 409 is
 * `{error,error_code,details}`. Translate BackendError accordingly for
 * this family only; other families keep asResponse envelope.
 */
const branchTransferJson = (fn) => {
  try {
    return json(fn());
  } catch (e) {
    if (e instanceof BackendError) {
      if (e.details && e.details.route === 'input') return new Response(e.message, { status: 400 });
      if (e.details && e.details.error_code) return json(e.details, 409);
      const status = /NOT_FOUND/.test(e.code) ? 404
        : /CONFLICT/.test(e.code) ? 409
          : /FORBIDDEN/.test(e.code) ? 403 : 400;
      return fail(e.message, status);
    }
    throw e;
  }
};

/** Batch14 partners: original errors bare {error}; input helpers raw-text 400. */
const partnerJson = (fn) => {
  try { return json(fn()); } catch (e) {
    if (e instanceof BackendError) {
      if (e.details && e.details.route === 'input') return new Response(e.message, { status: 400 });
      const status = /NOT_FOUND/.test(e.code) ? 404
        : /CONFLICT/.test(e.code) ? 409
          : /FORBIDDEN/.test(e.code) ? 403 : 400;
      return fail(e.message, status);
    }
    return fail(e && e.message ? e.message : String(e), 500);
  }
};
const partnerDistJson = partnerJson;
/**
 * Batch 14 cluster C partner monthly draws: as partnerJson, but
 * non-Backend errors (null-body TypeError 500) keep generic path.
 */
const partnerDrawJson = (fn) => {
  try {
    return json(fn());
  } catch (e) {
    if (e instanceof BackendError) {
      if (e.details && e.details.route === 'input') return new Response(e.message, { status: 400 });
      const status = /NOT_FOUND/.test(e.code) ? 404
        : /CONFLICT/.test(e.code) ? 409
          : /FORBIDDEN/.test(e.code) ? 403 : 400;
      return fail(e.message, status);
    }
    throw e;
  }
};

/** Batch15 employees (master/vacations + attendance + payroll + advances):
 *  bare {error}; input helpers raw-text 400; salary-add period-overlap
 *  confirm is 409 {ok:false,code,...}. advanceJson: non-Backend
 *  (null-body TypeError, CHECK/trigger 500) keeps generic path. */
const employeeJson = (fn) => {
  try {
    const out = fn();
    if (out && out.confirm) return json(out.confirm, 409);
    return json(out);
  } catch (e) {
    if (e instanceof BackendError) {
      if (e.details && e.details.route === 'input') return new Response(e.message, { status: 400 });
      const status = /NOT_FOUND/.test(e.code) ? 404
        : /CONFLICT/.test(e.code) ? 409
          : /FORBIDDEN/.test(e.code) ? 403 : 400;
      return fail(e.message, status);
    }
    return fail(e && e.message ? e.message : String(e), 500);
  }
};
const advanceJson = (fn) => {
  try { return json(fn()); } catch (e) {
    if (e instanceof BackendError) {
      if (e.details && e.details.route === 'input') return new Response(e.message, { status: 400 });
      const status = /NOT_FOUND/.test(e.code) ? 404
        : /CONFLICT/.test(e.code) ? 409
          : /FORBIDDEN/.test(e.code) ? 403 : 400;
      return fail(e.message, status);
    }
    throw e;
  }
};
const employeeJsonAsync = async (fn) => {
  try { return json(await fn()); } catch (e) {
    if (e instanceof BackendError) {
      if (e.details && e.details.route === 'input') return new Response(e.message, { status: 400 });
      const status = /NOT_FOUND/.test(e.code) ? 404
        : /CONFLICT/.test(e.code) ? 409
          : /FORBIDDEN/.test(e.code) ? 403 : 400;
      return fail(e.message, status);
    }
    return fail(e && e.message ? e.message : String(e), 500);
  }
};
/** posInt للمقطع الثاني كما الأصل: parseInt، وغير الصالح نص خام 400. */
const employeeIdParam = (ctx) => {
  const n = parseInt(ctx.params.id, 10);
  if (!Number.isFinite(n) || n <= 0) {
    const e = new BackendError('E_INVALID_INPUT', 'invalid_id', { route: 'input', field: 'value' });
    throw e;
  }
  return n;
};

const actorOf = (ctx) => ({
  userId: ctx.session ? ctx.session.userId : null,
  username: ctx.session ? ctx.session.username : null,
  branchId: ctx.session ? ctx.session.branchId : 0,
  role: ctx.session ? ctx.session.role : null,
});

/** صاحب الطلب مع صلاحياته — للفحوص الإضافية داخل المعالج (نوع الصنف في `item-ledger`). */
const ledgerActor = (ctx) => ({
  ...actorOf(ctx),
  permissions: ctx.session ? ctx.session.permissions : null,
});

/**
 * كشف حساب العميل — db.js:13859 بلا شرط طريقة: أي فعل يصل للمعالج نفسه
 * (الصلاحية المركزية تشتق الفعل من الطريقة: POST = clients/write).
 * البيانات من `backend/client-statement.js` (منقول بالحرف).
 */
const clientStatementRun = async (ctx, _request, url) => {
  const r = clientStatementData(ctx.app.db, url.searchParams.get('id'), {
    from: url.searchParams.get('from'),
    to: url.searchParams.get('to'),
  }, {
    clientBalanceSQL: ctx.views.clientBalanceSQL,
    dateRangeSargable,
  });
  if (r.error) return fail(r.error, r.status);
  return json(r);
};

/**
 * `requireAccountPermission` عندهم (db/middleware.js:820): البوابة المركزية
 * تقبل `clients` أو `suppliers` لأنها لا ترى جسم الطلب؛ بعد قراءة
 * `account_type` يُفحص مورد الطرف نفسه. نوع غير صالح يُترك للمعالج
 * ليردّ «نوع الحساب غير صحيح» كما عندهم (الفحص بعد التطهير لا قبله).
 * الرفض هنا لا يُسجَّل PERMISSION_DENIED — عندهم التسجيل في البوابة فقط.
 */
const accountTypeDenied = (ctx, payload, action) => {
  const raw = payload && payload.account_type;
  const accountType = raw ? String(raw).trim().toLowerCase() : '';
  if (accountType !== 'client' && accountType !== 'supplier') return null;
  const resource = accountType === 'supplier' ? 'suppliers' : 'clients';
  const permissions = ctx.session ? ctx.session.permissions : null;
  if (authz.hasPermission(permissions, resource, action)) return null;
  const label = action === 'delete' ? 'الحذف' : 'التعديل';
  return fail(`ليس لديك صلاحية ${label} لـ ${resource}`, 403);
};

/**
 * مسار محجوب على خدمة لا نملكها: 503 مع اسم الخدمة.
 * ليس `[]` وليس `{ok:true}`: قيمة محايدة تُقرأ «صفر»، وهذه تُقرأ «غير متاح».
 */
const blocked = (service, message) =>
  json({ error: message, code: 'EXTERNAL_SERVICE', service }, 503);

/** يقرأ الجسم: JSON object، وفارغ يعني `{}`. Invalid or non-object JSON
 * is a 400 — silently treating it as {} executed default-action routes,
 * and null/array bodies 500'd handlers that read p.<field>. */
async function readBody(request) {
  const text = await request.text();
  if (!text) return {};
  let parsed;
  try { parsed = JSON.parse(text); } catch (_err) {
    throw new ValidationError('input', 'body', 'جسم الطلب غير صحيح');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new ValidationError('input', 'body', 'جسم الطلب غير صحيح');
  }
  return parsed;
}

const num = (v, dflt = 0) => (v === undefined || v === null || v === '' ? dflt : Number(v));
const int = (v) => (v === undefined || v === null || v === '' ? null : Number(v));

// ── الترخيص ────────────────────────────────────────────────────────
// التحويل من حمولتنا إلى حقول شاشتهم يعيش في `licence-shapes.js` لا هنا:
// هذا الملف جسرٌ ينقل ولا يحسب (t54)، والحساب فيه مرفوض ولو كان على تواريخ.
const {
  detailOf, daysLeft, messageFor, dateOnly, statusOf, trialStatusOf, addonsOf,
  transferInfoOf, checkUserLimitOf, parseTrialPhone,
} = require('./licence-shapes');
const licenceOf = (ctx) => (ctx && ctx.licence ? ctx.licence : null);
// غياب مدير الترخيص عندهم 500 بنصّه (db.js:2436) — لا 503 مخترعة.
const licenceMissing = () => fail('License manager not initialized', 500);

// فحص تحديثات LAN وحالة واتساب المحلية: حسابهما في الـbackend، والجسر ينقل.
const { createSyncCheck } = require('../backend/sync-check');
const { waStatus } = require('../backend/wa-status');
// الطوابع حالة عملية واحدة كما عندهم (middleware.js tableLastModified)؛
// تُعلّق على كائن التطبيق لأن backend() قد يبني ctx جديدًا كل طلب.
const syncCheckOf = (ctx) => (ctx && ctx.app
  ? (ctx.app.__syncCheck || (ctx.app.__syncCheck = createSyncCheck()))
  : createSyncCheck());

// أقفال السجلات (`api/lock/*`): منطقها في `backend/local.js` (عقد A)
// وسجلّها حالة عملية واحدة كما عندهم (`db/locking.js` Map في الذاكرة)
// — تُعلَّق على كائن التطبيق كي يراها كل طلب، محليًا وعبر LAN (نفس
// المعالج)، لا نسخة لكل طلب تضيع بين acquire وcheck.
const { LocalBackend } = require('../backend/local');
const localBackendOf = (ctx) => (ctx && ctx.app
  ? (ctx.app.__localBackend || (ctx.app.__localBackend = new LocalBackend({ db: ctx.app })))
  : new LocalBackend({}));

// حالة التحديث من المحدّث الحقيقي (backend/updater.js): بيان موقّع
// Ed25519، لا ادّعاء تحديث بلا تحقق. بلا محدّث في السياق (اختبارات
// قديمة) الجواب الصادق شكل «أوفلاين» عندهم.
function updateStatusOf(ctx) {
  if (ctx && ctx.updater) return ctx.updater.status();
  return {
    current: APP_VERSION || '0.0.0', latest: null, updateAvailable: false,
    forceUpdate: false, downloadUrl: null, notes: null, offline: true,
    state: 'unavailable',
  };
}

/**
 * جسم الدخول — مشترك بين `/login` و`/auth/login`، وعبره يمرّ IPC
 * `auth:login-attempt` أيضًا (شاشة دخولهم تنادي الجسر لا `fetch`).
 * لا نسختين من منطق الدخول: نسخة واحدة تنجرف مرتين.
 */
async function loginResponse(ctx, request) {
  const p = await readBody(request);
  const res = ctx.auth.login({ username: p.username, password: p.password });
  // `reqStr` عندهم يرمي Response نصًّا خامًا 400 (context.js:99) — لا غلاف.
  if (!res.ok && res.raw) return new Response(res.error, { status: res.status || 400 });
  if (!res.ok) return fail(res.error, res.status);
  return json({ success: true, sessionId: res.sessionId, user: res.user });
}

/**
 * خريطة العميل: صفّنا (camelCase) إلى صفّهم (snake_case) كما تقرأه
 * `clients.js` في شاشتهم: `c.name`, `c.phone`, `c.address`, `c.balance`.
 */
function clientRow(c) {
  return {
    id: c.clientId,
    name: c.name,
    phone: c.phone,
    address: c.address,
    balance: c.balance,
    category: c.category,
    client_type: c.clientType,
    visit_count: c.visitCount,
    created_at: c.createdAt,
    last_visit: c.lastActivity,
    is_active: 1,
    invoice_count: c.invoiceCount,
  };
}

/**
 * صفّ المخزون: أسماؤهم في `inventory` أعمدة جدول `devices` و`accessories`
 * الخام. ما نملكه يُنقل باسمهم؛ وما لا نملكه (imei2، condition…) يُترك
 * غائبًا بدل اختراعه — الصفحة تعرضه فارغًا، وهذا مسجَّل في BLOCKERS.
 */
function inventoryRow(r) {
  if (r.kind === 'device') {
    return {
      kind: 'device',
      id: r.id,
      type: r.label,
      model: null,
      storage: null,
      color: null,
      imei1: r.imei1,
      sell_price: r.price,
      status: r.deviceStatus,
      quantity: r.quantity,
      created_at: r.createdAt,
    };
  }
  return {
    kind: 'accessory',
    id: r.id,
    name: r.label,
    category: r.detail,
    barcode: r.imei1,
    sell_price: r.price,
    quantity: r.quantity,
    created_at: r.createdAt,
  };
}

/**
 * صفّ الجهاز كما يعيده `SELECT * FROM devices` عندهم (db.js:5619).
 *
 * المصدر هو `DeviceBackend.getDevice` لا استعلامًا هنا: هو المكان الوحيد
 * الذي يقرأ صفّ الجهاز في شريحتنا، وقراءة ثانية كانت ستكون نسخة تنجرف.
 * الأسماء snake_case لأن شاشتهم تقرأ `d.model` و`d.expected_price`…
 */
function deviceRow(d) {
  return {
    id: d.deviceId,
    type: d.type,
    model: d.model,
    storage: d.storage,
    color: d.color,
    imei1: d.imei1,
    imei2: d.imei2,
    status: d.status,
    quantity: d.quantity,
    expected_price: d.expectedPrice,
    purchase_cost: d.purchaseCost,
    condition: d.condition,
    ram: d.ram,
    battery_health: d.batteryHealth,
    warehouse_id: d.warehouseId,
    created_at: d.createdAt,
    label: d.label,
  };
}

/** يقرأ أجهزة المعرّفات المعطاة عبر الـbackend — لا استعلام في هذا الملف. */
function readDevices(ctx, ids) {
  return ids.map((id) => deviceRow(ctx.devices.getDevice(id)));
}

/**
 * عائلات قسم الصيانة/المالية/الموظفين/التقارير: أخطاء الأصل فيها
 * `{error}` وحده (err()) أو نص خام من posInt/reqStr — لا code/details.
 * خارج القسم يبقى المغلف كما هو (عقود أخرى تقرأه).
 */
const SECTION_ERROR_ROUTE = /^(repairs?([/-]|$)|repair-parts?([/-]|$)|repair-day-closings([/-]|$)|safe([/-]|$)|transfer|wallet-sms|bank-account|check-wallet-balance$|expenses?([/-]|$)|partners?([/-]|$)|employees?([/-]|$)|attendance-session|user-shift\/|shift-close$|dashboard-|reports?([/-]|$)|general-accounts|archive-device$)/;

/** يترجم خطأ شريحتنا إلى استجابة HTTP بشكلهم — لا رسالة عامة. */
function asResponse(err, route) {
  if (err instanceof BackendError) {
    // الحالة من الكود لا من الرسالة. و`FORBIDDEN` كانت تسقط إلى 400 فتُقرأ
    // «إدخال خاطئ» وهي رفض صلاحية — والشاشة تتعامل مع 403 وحدها (تعرض
    // «ليس لديك صلاحية» وتُخفي الزر). وكذلك `UNAUTHORIZED` ← 401.
    const status = /NOT_FOUND/.test(err.code) ? 404
      : /CONFLICT|STALE|DUPLICATE/.test(err.code) ? 409
        : /FORBIDDEN/.test(err.code) ? 403
          : /UNAUTHORIZED/.test(err.code) ? 401
            : 400;
    const section = typeof route === 'string' && SECTION_ERROR_ROUTE.test(route);
    // posInt/reqStr/posNum عند الأصل يرمون Response نصيًا خامًا 400.
    if (section && ((err.details && err.details.route === 'input')
      || err.message === 'invalid_amount' || err.message === 'type_required')) {
      return new Response(err.message, { status: 400 });
    }
    const body = section
      ? { error: err.message }
      : { error: err.message, code: err.code, details: err.details };
    // عقد التكرار عندهم حقول علوية ({ok:false,duplicate,existing_id,
    // existing_time,error}) تقرأها الشاشة مباشرة — لا تُدفن في details.
    if (err.details && err.details.archived_part_id !== undefined) {
      // M205 archived-barcode 409: fields are top-level in the original.
      body.archived_part_id = err.details.archived_part_id;
      body.archived_part_name = err.details.archived_part_name;
    }
    if (err.details && err.details.duplicate) {
      body.ok = false;
      body.duplicate = true;
      body.existing_id = err.details.existing_id;
      body.existing_time = err.details.existing_time;
    }
    // أخطاء الحجز عندهم {error,error_code,details} — الكود علوي
    // والتفاصيل بلا error_code داخلها.
    if (section && err.details && err.details.error_code) {
      const { error_code, ...rest } = err.details;
      body.error_code = error_code;
      if (Object.keys(rest).length) body.details = rest;
    }
    return json(body, status);
  }
  // Violent-audit: أخطاء قاعدة متوقعة من إدخال المستخدم كانت تردّ 500
  // خامًا: زناد عزل الفروع (403)، مفتاح خارجي لسجل مرتبط/مجهول (409)،
  // وقيد CHECK/UNIQUE على قيمة مرسلة (400/409). لا تسريب لرسالة المحرك.
  const msg = err && err.message ? String(err.message) : '';
  if (/يخص فرعاً آخر|يخص فرعًا آخر/.test(msg)) {
    return json({ error: 'هذا السجل يخص فرعًا آخر — العملية غير مسموحة' }, 403);
  }
  if (/FOREIGN KEY constraint failed/.test(msg)) {
    return json({ error: 'السجل مرتبط ببيانات أخرى أو المرجع غير موجود' }, 409);
  }
  if (/UNIQUE constraint failed/.test(msg)) {
    return json({ error: 'القيمة مكررة وموجودة مسبقًا' }, 409);
  }
  if (/CHECK constraint failed|NOT NULL constraint failed/.test(msg)) {
    return json({ error: 'قيمة غير صالحة' }, 400);
  }
  return json({ error: err && err.message ? err.message : String(err) }, 500);
}

/**
 * كل مسار منفّذ: (ctx, request, url) → Response.
 * `ctx` = { app, slice, returns, devices, clients, inventory }
 */
const ROUTES = {
  // ══════════════════════════════════════════════════════════════════
  // المصادقة — المرحلة 13. الشكل من `db.js` مرجعهم، لا من تصميمنا.
  // ══════════════════════════════════════════════════════════════════

  // GET /health — db.js: لا معالج له عندهم (يخدمه خادمهم). شاشتهم
  // (`app.html:2089`) تسأل عنه وتكتفي بـ`res.ok`، فأصغر جواب صادق يكفي.
  // عامٌّ بلا جلسة: هو فحص حياة، لا يقرأ بيانات.
  'health': {
    method: 'GET',
    async run() { return json({ status: 'ok', timestamp: Date.now() }); },
  },

  // POST /login — db.js:4212.
  // الرد عندهم: {success, sessionId, user:{id, username, displayName,
  // role, permissions, last_login}}، والفشل {error} بحالة 401/403.
  'login': {
    method: 'POST',
    async run(ctx, request) { return loginResponse(ctx, request); },
  },

  // POST /auth/owner-login — db.js:2727 · دخول بالبريد من شاشة الدخول
  // (`ownerPost('/auth/owner-login')` يمرّ بتحويل 127.0.0.1:48572 إلى
  // هنا). عام بـPOST وحده (PUBLIC_METHOD) كما PRE_GATE عندهم، والخنق
  // والتحقق في auth.ownerLogin: بريد حساب المدير المحلي + كلمته، لا
  // بريد المحل ولا نجاح خارجي مخترع. الشكل عندهم `{success, …}` حتى
  // في الفشل (200)، لا غلاف خطأ.
  'auth/owner-login': {
    method: 'POST',
    async run(ctx, request) {
      const p = await readBody(request);
      const forwarded = request.headers.get('x-forwarded-for');
      const source = request.headers.get('x-elos-device')
        || (forwarded ? String(forwarded).split(',')[0].trim() : '')
        || 'local';
      const r = ctx.auth.ownerLogin({
        email: p.email, password: p.password, userId: p.userId, source,
      });
      if (r.ok) return json({ success: true, sessionId: r.sessionId, user: r.user });
      const out = { success: false, error: r.error };
      if (r.needsPick) { out.needsPick = true; out.admins = r.admins; delete out.error; }
      if (r.rateLimited) out.rateLimited = true;
      if (r.code) out.code = r.code;
      return json(out);
    },
  },

  // POST /auth/login — **اسم بديل** لا مسار ثانٍ. الأصل نفسه يقرأ
  // `db.js:4212`: `if ((route === 'login' || route === 'auth/login') && POST)`
  // — معالج واحد لكليهما. عندنا يُحلّ الاسم إلى `login` في `ALIASES`، فلا
  // يدخل `ROUTES` نسخةً ثانية: مسارٌ في الجدول لا تناديه الشجرة كودٌ ميت
  // (t74 يرفضه)، والحقيقة أن المستهلك هو عميل الشبكة عندهم
  // (`main/network.js:276` يبني `http://<ip>:48572/auth/login`) لا الشاشة.
  // وهو في `PUBLIC_ALWAYS` لأن طلب الدخول لا جلسة معه بعد.
  // POST /auth/logout — db.js:4327 · الرد {success:true} في كل الأحوال
  'auth/logout': {
    method: 'POST',
    async run(ctx, request) {
      const sid = request.headers.get('x-session-id');
      if (sid && ctx.auth.destroySession(sid) && ctx.session) {
        ctx.auth.logAudit('LOGOUT',
          { username: ctx.session.snapshotUsername || ctx.session.username },
          ctx.session.userId);
      }
      return json({ success: true });
    },
  },

  // POST /session/keepalive — db.js:4413 · يتحقق ويرجّع الساعات الباقية.
  // F8: نبضة دورية لا نشاط مستخدم — `touch:false` فلا تُزلّق انتهاء
  // الخمول (وإلا عاشت جلسة مهجورة حتى السقف المطلق).
  'session/keepalive': {
    method: 'POST',
    async run(ctx, request) {
      const s = ctx.auth.session(request.headers.get('x-session-id'), { touch: false });
      if (!s) return fail('Session expired', 401);
      return json({
        success: true,
        message: 'Session refreshed',
        remainingHours: ctx.auth.remainingHours(s),
        user: s.snapshotUsername || s.username,
      });
    },
  },

  // POST /auth/verify — db.js:4355 · يجدّد النشاط أو 401
  'auth/verify': {
    method: 'POST',
    async run(ctx, request) {
      const sid = request.headers.get('x-session-id');
      const s = ctx.auth.session(sid);
      if (!s) return fail('Session expired or invalid', 401);
      // الشكل حرفيًا db.js:4389: display_name + صلاحيات طازجة + sessionId.
      return json({ success: true, user: {
        id: s.userId, username: s.username, display_name: s.displayName,
        role: s.role, permissions: s.permissions, sessionId: sid,
      } });
    },
  },

  // GET /current-user-role — db.js:33087.
  // الشكل **حرفيًا**: {role, userId, username, permissions}.
  // `spa/app.js:457` يقرأه ويدمجه فوق localStorage، فغياب أي حقل يعني
  // صلاحيات ناقصة في الشريط.
  'current-user-role': {
    method: 'GET',
    async run(ctx, request) {
      const s = ctx.auth.session(request.headers.get('x-session-id'));
      if (!s) return fail('غير مصرح - يرجى تسجيل الدخول', 401);
      return json({
        role: s.role,
        userId: s.userId,
        username: s.username,
        permissions: s.permissions,
      });
    },
  },


  // GET /setup/status — db.js:23080 · حالة الإعداد الأول. عام بـGET
  // وحده كما إعفاؤهم (middleware.js:750)، ويكشف وجود مستخدمين فقط.
  'setup/status': {
    method: 'GET',
    async run(ctx) {
      const hasUsers = ctx.auth.userCount() > 0;
      return json({ needsSetup: !hasUsers, hasUsers });
    },
  },

  // POST /setup/create-admin — db.js:23089 · أول مدير. عام بـPOST وحده
  // لكن الحارس داخل المعالج كما عندهم: مستخدم واحد قائم ← 403، فلا
  // يصير باب استيلاء بعد التنصيب ولو ضاعت علامة الإعداد. حدودهم
  // (اسم ≥3، كلمة ≥6) فوق قواعد الهوية/الكلمة عندنا الأشدّ في الرموز.
  // الإنشاء نفسه `createFirstOwner` — نفس كاتب أول مالك، بلا نسخة.
  'setup/create-admin': {
    method: 'POST',
    async run(ctx, request) {
      if (ctx.auth.userCount() > 0) return fail('النظام تم إعداده مسبقاً', 403);
      const p = await readBody(request);
      const username = typeof p.username === 'string' ? p.username.trim() : '';
      const password = typeof p.password === 'string' ? p.password.trim() : '';
      const displayName = typeof p.display_name === 'string' ? p.display_name.trim() : '';
      if (!username || username.length < 3) {
        return fail('اسم المستخدم يجب أن يكون 3 أحرف على الأقل', 400);
      }
      if (!password || password.length < 6) {
        return fail('كلمة المرور يجب أن تكون 6 أحرف على الأقل', 400);
      }
      let r;
      try {
        r = ctx.auth.createFirstOwner({
          username, password, fullName: displayName || username, email: p.email,
        });
      } catch (e) {
        return fail(e && e.message ? e.message : String(e), 400);
      }
      if (!r.ok) return fail('النظام تم إعداده مسبقاً', 403);
      try {
        ctx.auth.logAudit('INITIAL_ADMIN_CREATED',
          { user_id: r.user.id, username }, r.user.id);
      } catch (_e) { /* السجل لا يغيّر النتيجة */ }
      return json({
        success: true,
        message: 'تم إنشاء مستخدم الإدارة بنجاح',
        user: {
          id: r.user.id, username, display_name: displayName || username, role: 'admin',
        },
      });
    },
  },

  // ── ربط الموبايل وبريد المحل: /mobile-link/* (بديل تيمو المحلي) ──
  // الأصل خدمة خارجية للشركة الأم؛ هنا محلي بنطاق الفرع، كلمة المرور
  // scrypt ولا تُعاد أبدًا، وQR توكن لمرة واحدة. الحراس داخل كل معالج:
  // set-login للإعداد الأول أو المدير، والباقي للمدير (status لأي جلسة).
  'mobile-link/status': {
    method: 'GET',
    async run(ctx) {
      // شاشة إعدادات المدير وحدها تناديه، وفيه بريد المحل — مدير فقط.
      const no = adminOnly(ctx); if (no) return json({ success: false, error: 'هذه العملية مخصصة للمديرين فقط' }, 403);
      return json(mobileLink.status(ctx.app.db, actorOf(ctx)));
    },
  },
  'mobile-link/set-login': {
    method: 'POST',
    async run(ctx, request) {
      const setupDone = ctx.settings && ctx.settings.isSetupCompleted();
      // بلا جلسة في نافذة التنصيب الحقيقية فقط: لا مستخدم بعد، أو
      // نافذة قصيرة فتحها إنشاء أول مالك في هذه العملية (شاشة
      // التنصيب تنادي set-login بعد first-setup بلا جلسة). علامة
      // ضائعة مع مستخدمين قائمين لا تفتح الباب.
      const alreadyLinked = mobileLink.status(ctx.app.db, actorOf(ctx)).linked;
      let users = 1;
      try { users = ctx.auth.userCount(); } catch (_e) { users = 1; }
      const publicWindow = Boolean(ctx.setupWindow) || (!setupDone && users === 0);
      if (alreadyLinked || !publicWindow) { const no = adminOnly(ctx); if (no) return json({ success: false, error: 'هذه العملية مخصصة للمديرين فقط' }, 403); }
      const out = mobileLink.setLogin(ctx.app.db, await readBody(request), actorOf(ctx));
      return json(out.json, out.status);
    },
  },
  'mobile-link/generate': {
    method: 'POST',
    async run(ctx) {
      const no = adminOnly(ctx); if (no) return json({ success: false, error: 'هذه العملية مخصصة للمديرين فقط' }, 403);
      const out = mobileLink.generate(ctx.app.db, actorOf(ctx));
      return json(out.json, out.status);
    },
  },
  'mobile-link/legacy-credentials': {
    method: 'POST',
    async run(ctx) {
      const no = adminOnly(ctx); if (no) return json({ success: false, error: 'هذه العملية مخصصة للمديرين فقط' }, 403);
      const out = mobileLink.legacyCredentials();
      return json(out.json, out.status);
    },
  },
  'mobile-link/invite': {
    method: 'POST',
    async run(ctx, request) {
      const no = adminOnly(ctx); if (no) return json({ success: false, error: 'هذه العملية مخصصة للمديرين فقط' }, 403);
      const out = mobileLink.invite(ctx.app.db, await readBody(request), actorOf(ctx));
      return json(out.json, out.status);
    },
  },
  'mobile-link/reset': {
    method: 'POST',
    async run(ctx) {
      const no = adminOnly(ctx); if (no) return json({ success: false, error: 'هذه العملية مخصصة للمديرين فقط' }, 403);
      const out = mobileLink.reset(ctx.app.db, actorOf(ctx));
      return json(out.json, out.status);
    },
  },
  'mobile-link/link-by-code': {
    method: 'POST',
    async run(ctx, request) {
      const no = adminOnly(ctx); if (no) return json({ success: false, error: 'هذه العملية مخصصة للمديرين فقط' }, 403);
      const out = mobileLink.linkByCode(ctx.app.db, await readBody(request), actorOf(ctx));
      return json(out.json, out.status);
    },
  },

  // ── مزامنة الفروع: /branch-sync/* عبر هب تيمو المشفر ──
  // الأصل دورة عبر خدمة الشركة الأم؛ هنا نفس المعنى عبر هب inseka.net:
  // دفع المعلّق من صندوق الصادر وسحب الوارد وتطبيقه بمحرك المزامنة
  // المحلي، بمظاريف مشفرة لا يقرأها الخادم. بلا ترخيص/هب: خطأ صريح
  // في result.error كما يقرأه زر الواجهة، لا نجاح مزيف. المدير فقط
  // (requireAdmin عندهم) فوق صلاحية settings المركزية.
  'branch-sync/status': {
    method: 'GET',
    async run(ctx) {
      const no = adminOnly(ctx); if (no) return no;
      if (!ctx.hub) return json({ configured: false, error: 'خدمة المزامنة غير مهيأة على هذا الجهاز' });
      try {
        const s = ctx.hub.getStatus();
        return json({ configured: true, ...s, pending: s.queued });
      } catch (e) {
        return json({ configured: false, error: e.message });
      }
    },
  },
  'branch-sync/now': {
    method: 'POST',
    async run(ctx) {
      const no = adminOnly(ctx); if (no) return no;
      if (!ctx.hub) {
        return json({ success: false, result: { error: 'خدمة المزامنة غير مهيأة على هذا الجهاز' }, status: { configured: false } });
      }
      try {
        const r = await ctx.hub.syncOnce();
        return json({
          success: true,
          result: { pushed: r.pushed || 0, applied: r.applied || 0, queued: r.queued ?? null, cursor: r.cursor ?? null },
          status: { configured: true, ...ctx.hub.getStatus() },
        });
      } catch (e) {
        return json({
          success: false,
          result: { error: e.message || 'فشلت المزامنة' },
          status: { configured: true, ...ctx.hub.getStatus() },
        });
      }
    },
  },

  // ── ربط فرع بكود: توليد على الإدارة، معاينة واستهلاك على جهاز الفرع ──
  'branches/join-code': {
    method: 'POST',
    async run(ctx, request) {
      const no = adminOnly(ctx); if (no) return no;
      if (!ctx.hub || !ctx.hub.createJoinCode) return fail('خدمة الربط غير مهيأة على هذا الجهاز', 503);
      const body = (await readBody(request)) || {};
      const branchId = Number(body.branch_id);
      if (!Number.isInteger(branchId) || branchId < 2) return fail('معرف الفرع غير صحيح', 400);
      const db = ctx.app.db;
      const me = db.prepare('SELECT branch_id FROM sync_control WHERE id = 1').get();
      if (!me || Number(me.branch_id) !== 1) return fail('كود الربط يتولّد من جهاز الإدارة الرئيسي بس', 403);
      const branch = db.prepare('SELECT * FROM branches WHERE id = ?').get(branchId);
      if (!branch) return fail('الفرع غير موجود', 404);
      if (!branch.is_active) return fail('لا يمكن ربط جهاز بفرع موقوف', 400);
      const shop = db.prepare("SELECT value FROM settings WHERE key IN ('companyName','company_name','shopName') AND TRIM(COALESCE(value,'')) <> '' LIMIT 1").get();
      try {
        const out = await ctx.hub.createJoinCode({ branchId, branchName: branch.name, shopName: shop ? String(shop.value).trim() : null });
        return json({ success: true, code: out.code, expiresAt: out.expiresAt, branchId, branchName: branch.name });
      } catch (e) { return fail(e.message || 'فشل توليد كود الربط', 502); }
    },
  },
  'branches/join-preview': {
    method: 'POST',
    async run(ctx, request) {
      const no = adminOnly(ctx); if (no) return no;
      if (!ctx.hub || !ctx.hub.previewJoinCode) return fail('خدمة الربط غير مهيأة على هذا الجهاز', 503);
      const body = (await readBody(request)) || {};
      if (!String(body.code || '').trim()) return fail('اكتب كود الربط', 400);
      try {
        const out = await ctx.hub.previewJoinCode(body.code);
        return json({
          success: true,
          branchId: out.branch_id ?? out.branchId,
          branchName: out.branch_name ?? out.branchName,
          shopName: out.shop_name ?? out.shopName,
          expiresAt: out.expires_at ?? out.expiresAt,
          localData: ctx.miscOps._deviceDataSummary(),
        });
      } catch (e) { return fail(e.message || 'الكود غير صالح أو منتهي', 400); }
    },
  },
  'branches/join-by-code': {
    method: 'POST',
    async run(ctx, request) {
      const no = adminOnly(ctx); if (no) return no;
      if (!ctx.hub || !ctx.hub.redeemJoinCode) return fail('خدمة الربط غير مهيأة على هذا الجهاز', 503);
      const body = (await readBody(request)) || {};
      if (!String(body.code || '').trim()) return fail('اكتب كود الربط', 400);
      const db = ctx.app.db;
      try {
        const preview = await ctx.hub.previewJoinCode(body.code);
        const branchId = Number(preview.branch_id ?? preview.branchId);
        const me = db.prepare('SELECT branch_id FROM sync_control WHERE id = 1').get();
        if (me && Number(me.branch_id) === branchId) {
          return json({ success: true, changed: false, branchId, message: 'الجهاز مربوط بالفرع ده أصلاً' });
        }
        const out = await ctx.hub.redeemJoinCode(body.code);
        const payload = out.payload || {};
        if (Number(payload.branchId) !== branchId || !payload.syncSecret) {
          return fail('الكود اتستهلك لكن بياناته غير مكتملة — اطلب كود جديد من جهاز الإدارة', 502);
        }
        if (!db.prepare('SELECT id FROM branches WHERE id = ?').get(branchId)) {
          db.prepare('INSERT INTO branches (id, code, name, is_hq, is_active) VALUES (?, ?, ?, 0, 1)')
            .run(branchId, 'B' + branchId, payload.branchName || preview.branch_name || ('فرع ' + branchId));
        }
        ctx.hub.importRecoverySecret(payload.syncSecret);
        const applied = ctx.miscOps.setDeviceBranch({ branch_id: branchId }, actorOf(ctx));
        return json({ ...applied, success: true, branchId });
      } catch (e) { return fail(e.message || 'فشل ربط الجهاز بالفرع', e.status || 400); }
    },
  },
  // انضمام يدوي (دعم فني): رقم فرع + اسم اختياري، بلا كود.
  'branches/join': {
    method: 'POST',
    async run(ctx, request) {
      const no = adminOnly(ctx); if (no) return no;
      const body = (await readBody(request)) || {};
      const branchId = Number(body.branch_id);
      if (!Number.isInteger(branchId) || branchId < 2) return fail('معرف الفرع غير صحيح', 400);
      const db = ctx.app.db;
      try {
        if (!db.prepare('SELECT id FROM branches WHERE id = ?').get(branchId)) {
          db.prepare('INSERT INTO branches (id, code, name, is_hq, is_active) VALUES (?, ?, ?, 0, 1)')
            .run(branchId, 'B' + branchId, String(body.name || '').trim() || ('فرع ' + branchId));
        }
        return json(ctx.miscOps.setDeviceBranch({ branch_id: branchId }, actorOf(ctx)));
      } catch (e) { return fail(e.message || 'فشل ربط الجهاز بالفرع', e.status || 400); }
    },
  },

  // ⚠️ `users/setup-admin` ليس هنا: مسجَّل في `ROUTES_METHOD` بفعله
  //    (`POST users/setup-admin`). نسخةٌ هنا بنفس الفعل تبقى ميتة —
  //    الموجّه يقرأ `ROUTES_METHOD` أولًا فتفوز بصمت، والقياس يعدّ
  //    المسار مسجَّلًا مرتين بلا أن يشتكي أحد. حرسها: t-SAFE-11.

  // ── بيع الجهاز: POST /sell — db.js:7309، الرد {ok, saleId} ──────────
  'sell': {
    method: 'POST',
    async run(ctx, request) {
      const p = await readBody(request);
      return json(ctx.devices.sellRoute(p, actorOf(ctx)));
    },
  },

  // ── بيع الإكسسوار: POST /accessory-sale — db.js:27072 ───────────────
  // ردّهم: {ok, sale_id, accessory_name, quantity, total_price,
  //         paid_amount, remaining, profit}
  // `remaining` صفرٌ بالبناء: شريحتنا تبيع كاش كاملًا (لا آجل)، فلا باقي
  // — وليس طرحًا هنا. `profit` لا نملكه: لا يُرسل بدل أن يُختلق.
  'accessory-sale': {
    method: 'POST',
    async run(ctx, request) {
      // db.js:27073: فحص ثانٍ داخل المعالج — accessories/write فوق
      // بوابة sales/write المركزية.
      const denied = authz.check(ctx.session ? ctx.session.permissions : null, 'accessories', 'POST');
      if (denied) return fail(denied.error, denied.status);
      const p = await readBody(request);
      return json(ctx.slice.accessorySaleRoute(p, actorOf(ctx)));
    },
  },

  // ── مرتجع الجهاز: POST /return-sale — db.js:9707 ────────────────────
  // الجسم كاملًا إلى backend/returns.js:returnSale (restock/آجل/محفظة/
  // قصّ+رسوم/سحب خزنة) مع فاعل الجلسة لختم القيود.
  'return-sale': {
    method: 'POST',
    async run(ctx, request) {
      const p = await readBody(request);
      return json(ctx.returns.returnSale(p, actorOf(ctx)));
    },
  },

  // ── مرتجع الفاتورة: POST /return-invoice — db.js:8496 ───────────────
  // الجسم كاملًا إلى backend/returns.js:returnInvoice (متعدد الأصناف/
  // return_all/مفتاح تكرار/restock لكل بند/آجل/محفظة) مع فاعل الجلسة.
  'return-invoice': {
    method: 'POST',
    async run(ctx, request) {
      const p = await readBody(request);
      return json(ctx.returns.returnInvoice(p, actorOf(ctx)));
    },
  },

  // ── العملاء: GET /clients?id= · /clients?q= · /clients?all=1 ────────
  // db.js:12692 — ردّهم مصفوفة صفوف، أو صف واحد عند `id`.
  'clients': {
    // Original has no method check (db.js:12723): any method lists/stats/id.
    method: '*',
    async run(ctx, request, url) {
      if (ctx.views && typeof ctx.views.clientsRoute === 'function') {
        return json(ctx.views.clientsRoute(url));
      }
      const id = url.searchParams.get('id');
      if (id) {
        const one = ctx.clients.get(int(id));
        return json(clientRow(one));
      }
      const rows = ctx.clients.list({
        q: url.searchParams.get('q') || '',
        limit: url.searchParams.get('all') === '1' ? 100000 : 500,
      });
      return json(rows.map(clientRow));
    },
  },

  // ── إنشاء عميل: POST /clients-add — db.js:12926، الرد {ok, id} ──────
  'clients-add': {
    method: 'POST',
    async run(ctx, request) {
      const p = await readBody(request);
      try {
        return json(ctx.clients.addRoute(p, actorOf(ctx)));
      } catch (e) {
        // شكل الأصل حرفًا (db.js:12938): code + existing_client في الأعلى.
        if (e && e.code === 'PHONE_EXISTS') {
          return json({ error: e.message, code: 'PHONE_EXISTS', existing_client: e.details.existing_client }, 400);
        }
        throw e;
      }
    },
  },

  // ── المخزون: GET /inventory — db.js:4625 ────────────────────────────
  // مسارهم هذا يُرجع **أجهزة فقط** (`SELECT … FROM devices`)، والإكسسوارات
  // لها مسارها `/accessories`. لذلك نُرشّح ما تعطيه شريحتنا إلى الأجهزة،
  // ونُسقط الباقي — بدل أن نُرسل إكسسوارًا فيُعرض بطاقةَ جهاز كما حدث
  // أول مرة (سبعة صفوف، سبع بطاقات «جهاز»).
  'inventory': {
    // db.js:4642 has no method check — POST/PUT/DELETE return the list too.
    method: '*',
    async run(ctx, request, url) {
      if (ctx.views && typeof ctx.views.inventoryList === 'function') {
        return json(ctx.views.inventoryList(url));
      }
      const report = ctx.views && typeof ctx.views.inventoryReport === 'function'
        ? ctx.views.inventoryReport(url)
        : null;
      if (report) return json(report);
      const listed = ctx.inventory.list({
        kind: 'device',
        q: url.searchParams.get('q') || '',
        inStockOnly: url.searchParams.get('status') === 'in_stock',
      });
      return json(readDevices(ctx, listed.rows.map((r) => r.id)));
    },
  },

  // ── أصناف الأجهزة — db.js:4917 · 4963 · 4979 · 5001 · 5007 ───────────
  // المفتاح يُحسب في SQLite (`elos_sku_key`) لا في JavaScript، فكل فرع يخرج
  // نفس الصنف من نفس الجهاز بلا مزامنة.
  'inventory-groups': {
    method: 'GET',
    async run(ctx, _request, url) {
      return json(ctx.sku.groups(Object.fromEntries(url.searchParams.entries()), url));
    },
  },

  'inventory-group-units': {
    method: 'GET',
    async run(ctx, _request, url) {
      return json(ctx.sku.groupUnits(Object.fromEntries(url.searchParams.entries()), url));
    },
  },

  'inventory-skus-of': {
    method: 'GET',
    async run(ctx, _request, url) {
      return json(ctx.sku.skusOf(url.searchParams.get('ids')));
    },
  },

  'inventory-sku-by-code': {
    method: 'GET',
    async run(ctx, _request, url) {
      return json(ctx.sku.skuByCode(url.searchParams.get('code')));
    },
  },

  'inventory-min-stock': {
    method: 'GET',
    async run(ctx, _request, url) { return json(ctx.sku.minStockGet(url)); },
  },

  // ── الأجهزة: GET /devices — db.js:5586، مصفوفة صفوف ─────────────────
  // شاشتهم تنادي هذا المسار لقائمة الأجهزة المتاحة في نقطة البيع.
  'devices': {
    method: 'GET',
    async run(ctx, _request, url) {
      // db.js:5606 — full rows id DESC + short_code/getLastShortCode,
      // branch-scoped in views (bound session clamped to own branch).
      return json(ctx.views.devicesList(url));
    },
  },

  // POST /inventory-add — db.js:10413 · إضافة جهاز من شاشة المخزن.
  // عقد مختلف عن `createDevice` الداخلي: باركود ومسلسل، وIMEI مكرر ⇒ 409،
  // ودورات شحن أبل المستعمل، ومخزن فرع الجهاز. الصلاحية من قاعدة البادئة
  // (`inventory:write`) لا من مدخل صريح — وهذا ما يفعله ميدلويرهم أيضًا.
  'inventory-add': {
    method: 'POST',
    async run(ctx, request) {
      const p = await readBody(request);
      return json(ctx.devices.addFromInventoryForm(p, { userId: ctx.session ? ctx.session.userId : null }));
    },
  },

  // POST /inventory-bulk-add — db.js:10524 · دفعة أجهزة: صفوف مفصّلة + عدد
  // بلا IMEI، وقيمة الصف تغلب المشتركة. `atomic:true` يُلغي الدفعة كلها عند
  // أول خطأ (409)، وإلا يُضاف ما نجح ويُعاد المرفوض في `errors`.
  'inventory-bulk-add': {
    method: 'POST',
    async run(ctx, request) {
      const p = await readBody(request);
      return json(ctx.devices.bulkAddFromInventoryForm(p, { userId: ctx.session ? ctx.session.userId : null }));
    },
  },

  // POST /archive-device — db.js:10000 · أرشفة جهاز مباع: يختفي من المخزون
  // ويبقى تاريخه المالي. الشرط الوحيد `status === 'sold'`، ورسالتا الرفض
  // حرفيتان من الأصل (`device_not_found` · `only_sold_can_be_archived`).
  //
  // هنا لا في `DYNAMIC_ROUTES`: المسار ثابت بلا معرّف في العنوان، والمعرّف
  // في الجسم. ومفتاحه عارٍ بفعله `POST`، وليس `'POST archive-device'` —
  // ذاك الشكل لفعلٍ **ثانٍ** على مسار مسجَّل، ولا فعل آخر هنا.
  'archive-device': {
    method: 'POST',
    async run(ctx, request) {
      const p = await readBody(request);
      return json(ctx.devices.archiveDevice(p.id));
    },
  },

  // POST /update-device — db.js:10977 · التعديل العام (مخزون/استعادة أرشيف)
  'update-device': {
    method: 'POST',
    async run(ctx, request) {
      const p = await readBody(request);
      return json(ctx.devices.updateDevice(p, actorOf(ctx)));
    },
  },

  // ══════════════════════════════════════════════════════════════════
  // المرحلة 10 — القراءة من قاعدتنا بشكلهم. كل مسار هنا يستدعي
  // `db-views.js`، والمرجع (سطر db.js) مكتوب عنده. الجسر لا يستعلم.
  // ══════════════════════════════════════════════════════════════════

  // GET /settings — db.js:23945 · خريطة {key: value}
  'settings': {
    method: 'GET',
    async run(ctx, _request, url) { return json(ctx.views.settings(url)); },
  },

  // 🛍️ ستور المحل S1 — db/store.js:772-810 (4.3.1). الصلاحيات في
  // authz.gen.json (middleware.js:467-475 + بادئة store/ ‏:560)؛
  // حفظ الإعدادات POST/PUT في ROUTES_METHOD + canEditSettings داخليًا.
  'store/settings': {
    method: 'GET',
    async run(ctx) { return storeJson(() => ({ ok: true, ...storeOf(ctx).getSettings() })); },
  },
  'store/summary': {
    method: 'GET',
    async run(ctx) { return storeJson(() => ({ ok: true, ...storeOf(ctx).summary() })); },
  },
  'store/items': {
    method: 'GET',
    async run(ctx, _request, url) {
      return storeJson(() => ({ ok: true, ...storeOf(ctx).listItems(Object.fromEntries(url.searchParams.entries())) }));
    },
  },
  'store/listing': {
    method: 'POST',
    async run(ctx, request) {
      const p = await readBody(request);
      return storeJson(() => storeOf(ctx).setListing(p, ctx.session));
    },
  },
  'store/listings-bulk': {
    method: 'POST',
    async run(ctx, request) {
      const p = await readBody(request);
      return storeJson(() => storeOf(ctx).bulkPublish(p, ctx.session));
    },
  },
  'store/photos': {
    method: 'GET',
    async run(ctx, _request, url) {
      return storeJson(() => ({
        ok: true,
        ...storeOf(ctx).getPhotos(String(url.searchParams.get('kind') || ''), url.searchParams.get('key')),
      }));
    },
  },

  // 🛍️ طلبات حجز الستور S3 — db/store-requests.js:469-498 (4.3.1).
  // الصلاحيات في authz.gen.json (middleware.js:478-482: قراية sales.read
  // فيها اسم ورقم الزائر، قبول/رفض sales.write؛ بادئة store-requests/
  // :561 تفرض sales بفعل الطريقة على أي مسار فرعي غير مسجّل).
  // القبول فاتورة معلّقة 24 ساعة؛ القرار يُعلَّم push_pending فقط —
  // الرفع للـproxy مع مزامن S4، لا نجاح كاذب للزائر.
  'store-requests': {
    method: 'GET',
    async run(ctx, _request, url) {
      return storeReqJson(() => ({ ok: true, ...storeRequestsOf(ctx).list(Object.fromEntries(url.searchParams.entries())) }));
    },
  },
  'store-requests/count': {
    method: 'GET',
    async run(ctx) { return storeReqJson(() => storeRequestsOf(ctx).count()); },
  },
  'store-requests/candidates': {
    method: 'GET',
    async run(ctx, _request, url) {
      return storeReqJson(() => storeRequestsOf(ctx).candidates(url.searchParams.get('id')));
    },
  },
  'store-requests/accept': {
    method: 'POST',
    async run(ctx, request) {
      const p = await readBody(request);
      return storeReqJson(() => storeRequestsOf(ctx).accept(p, ctx.session));
    },
  },
  'store-requests/reject': {
    method: 'POST',
    async run(ctx, request) {
      const p = await readBody(request);
      return storeReqJson(() => storeRequestsOf(ctx).reject(p, ctx.session));
    },
  },

  // 🛍️ واجهة متجر العميل المحلية (storefront.js — كود مملوك): كتالوج/
  // تفاصيل/سلة/checkout/تتبّع عامة بلا حساب عميل (PUBLIC_METHOD)،
  // ومقفولة تمامًا حين المتجر مقفول. طلبات التاجر وقبولها بصلاحية
  // المبيعات (طبقة OWNED في authz.js). النشر العام خارجي منفصل.
  'storefront/catalog': {
    method: 'GET',
    async run(ctx, _request, url) {
      return ownedJson(() => storefrontOf(ctx).catalog(Object.fromEntries(url.searchParams.entries())));
    },
  },
  'storefront/item': {
    method: 'GET',
    async run(ctx, _request, url) {
      return ownedJson(() => storefrontOf(ctx).item(
        String(url.searchParams.get('kind') || ''), url.searchParams.get('key')));
    },
  },
  'storefront/cart': {
    method: 'POST',
    async run(ctx, request) {
      const p = await readBody(request);
      return ownedJson(() => ({ ok: true, ...storefrontOf(ctx).validateCart(p.cart) }));
    },
  },
  'storefront/checkout': {
    method: 'POST',
    async run(ctx, request) {
      const p = await readBody(request);
      return ownedJson(() => storefrontOf(ctx).checkout(p));
    },
  },
  'storefront/order': {
    method: 'GET',
    async run(ctx, _request, url) {
      return ownedJson(() => storefrontOf(ctx).track(url.searchParams.get('code')));
    },
  },
  'storefront/orders': {
    method: 'GET',
    async run(ctx, _request, url) {
      return ownedJson(() => storefrontOf(ctx).listOrders(Object.fromEntries(url.searchParams.entries())));
    },
  },
  'storefront/orders/accept': {
    method: 'POST',
    async run(ctx, request) {
      const p = await readBody(request);
      return ownedJson(() => storefrontOf(ctx).accept(p, ctx.session));
    },
  },
  'storefront/orders/reject': {
    method: 'POST',
    async run(ctx, request) {
      const p = await readBody(request);
      return ownedJson(() => storefrontOf(ctx).reject(p, ctx.session));
    },
  },
  // 📟 بحث كود ممسوح (scanner.js) — صلاحية مبيعات قراءة.
  'scanner/lookup': {
    method: 'POST',
    async run(ctx, request) {
      const p = await readBody(request);
      return ownedJson(() => scanner.lookup(ctx.app.db, p.code));
    },
  },
  // 💬 طابور واتساب (whatsapp-queue.js): إدخال صادق بلا ادّعاء إرسال.
  'wa-queue/enqueue': {
    method: 'POST',
    async run(ctx, request) {
      const p = await readBody(request);
      return ownedJson(() => waQueueOf(ctx).enqueue(p));
    },
  },
  'wa-queue/status': {
    method: 'GET',
    async run(ctx) { return ownedJson(() => ({ ok: true, ...waQueueOf(ctx).status() })); },
  },

  // GET /expense-categories — db.js:19133 · النشط افتراضيًا، `all=1` للكل
  'expense-categories': {
    method: 'GET',
    async run(ctx, _request, url) {
      return json(ctx.settings.listExpenseCategories(Object.fromEntries(url.searchParams.entries())));
    },
  },

  // GET /settings/check-setup — db.js:3695 · بوّابة الإقلاع نحو first-setup.
  // عامة عمدًا: تُسأل قبل وجود أي حساب.
  'settings/check-setup': {
    method: 'GET',
    async run(ctx) { return json(ctx.settings.checkSetup()); },
  },

  // GET /branches — db.js:14928 · صفوف أو صفّ واحد عند ?id=
  'branches': {
    method: 'GET',
    async run(ctx, _request, url) { return json(ctx.views.branches(url)); },
  },

  // GET /branch-scopes — db.js:16132 · {isHq, current, options[]}
  'branch-scopes': {
    method: 'GET',
    async run(ctx) { return json(ctx.views.branchScopes()); },
  },

  // ── نطاق العرض لكل جلسة — db.js:16118 · 16126 ────────────────────
  // يُخزَّن على الجلسة لا على المتصفح (انظر `backend/view-scope.js`).
  // الفعل الثاني (POST) في `ROUTES_METHOD` تحت المفتاح `POST branch-scope`:
  // المسار واحد والفعل يختلف، وهو ما يحمله ذلك السجل.
  'branch-scope': {
    method: 'GET',
    async run(ctx, request) {
      const sid = request.headers.get('x-session-id');
      return json({ scope: viewScope.get(sid), branchId: ctx.views.currentBranch() });
    },
  },

  // ── الشحنات بين الفروع — db.js:15743 · 15775 · 15841 · 15790 · 16166 · 16181 ──
  'branch-transfers/items': {
    method: 'GET',
    async run(ctx, _request, url) {
      return json(ctx.branchTransfers.items(Object.fromEntries(url.searchParams.entries())));
    },
  },

  'branch-transfers/my-warehouses': {
    method: 'GET',
    async run(ctx) { return json(ctx.branchTransfers.myWarehouses()); },
  },

  'branch-transfers/incoming': {
    method: 'GET',
    async run(ctx) { return branchTransferJson(() => ctx.branchTransfers.incoming()); },
  },

  'branch-transfers/in-transit': {
    method: 'GET',
    async run(ctx) { return branchTransferJson(() => ctx.branchTransfers.inTransit()); },
  },

  'branch-transfers/send': {
    method: 'POST',
    async run(ctx, request) {
      const no = adminOnly(ctx); if (no) return no;
      const p = await readBody(request); return branchTransferJson(() => ctx.branchTransfers.send(p, actorOf(ctx)));
    },
  },

  'branch-transfers/send-sku': {
    method: 'POST',
    async run(ctx, request) {
      const no = adminOnly(ctx); if (no) return no;
      const p = await readBody(request); return branchTransferJson(() => ctx.branchTransfers.sendSku(p, actorOf(ctx)));
    },
  },

  // ── قراءات الموردين والإكسسوارات — db.js:14729 · 14761 · 26997 · 10197 ──
  // كلها قراءة: النطاق من `views.scope` (فرع الجهاز/الجلسة) كما في الأصل.
  'supplier-payments': {
    method: 'GET',
    async run(ctx, _request, url) {
      return json(ctx.suppliers.supplierPayments(Object.fromEntries(url.searchParams.entries()), url));
    },
  },

  'supplier-sales-report': {
    method: 'GET',
    async run(ctx, _request, url) {
      return json(ctx.suppliers.supplierSalesReport(Object.fromEntries(url.searchParams.entries()), url));
    },
  },

  'accessory-sales': {
    method: 'GET',
    async run(ctx, _request, url) {
      return json(ctx.accessories.sales(Object.fromEntries(url.searchParams.entries()), url));
    },
  },

  'accessory-purchase-returns': {
    method: 'GET',
    async run(ctx, _request, url) {
      return json(ctx.accessories.purchaseReturns(url));
    },
  },

  // GET /payment-wallets — db.js:41253 · pw.* + bank_name
  'payment-wallets': {
    method: 'GET',
    async run(ctx, _request, url) { return json(ctx.views.paymentWallets(url)); },
  },

  // GET /accessories — db.js:5643 · كل الأوضاع في db-views (POST في
  // ROUTES_METHOD، وفعل خاطئ آخر يسقط لـ404 Route not found لا 501).
  'accessories': {
    method: 'GET',
    async run(ctx, _request, url) { return json(ctx.views.accessories(url)); },
  },

  // POST /accessories-bulk-import — db.js:26591
  'accessories-bulk-import': {
    method: 'POST',
    async run(ctx, request) {
      const p = await readBody(request);
      const r = ctx.accessories.bulkImport(p, {
        userId: ctx.session ? ctx.session.userId : null,
        username: ctx.session ? ctx.session.username : null,
        branchId: ctx.session ? ctx.session.branchId : 1,
      });
      return json(r);
    },
  },

  // POST /accessories/average-prices — db.js:26736 · توحيد سعر صنفين فأكثر.
  //
  // ملاحظة على الترتيب: هذا المسار **أخصّ** من `accessories/:id`، وهو مسار
  // ثابت لا بمعرّف — و`resolve()` يفحص الثابت قبل الديناميكي، فلا يلتقطه
  // نمط `accessories/(\d+)` أصلًا لأن `average-prices` ليست رقمًا.
  'accessories/average-prices': {
    method: 'POST',
    async run(ctx, request) {
      const p = await readBody(request);
      const r = ctx.accessories.averagePrices(p, {
        userId: ctx.session ? ctx.session.userId : null,
        username: ctx.session ? ctx.session.username : null,
        branchId: ctx.session ? ctx.session.branchId : 1,
      });
      return json(r);
    },
  },

  // POST /repair-parts-bulk-import — db.js:39646 · صفّ فاشل لا يُسقط الدفعة،
  // وملف بترميز خطأ يُرفض كله قبل أي كتابة.
  'repair-parts-bulk-import': {
    method: 'POST',
    async run(ctx, request) {
      const p = await readBody(request);
      return json(ctx.repairParts.bulkImport(p, {
        userId: ctx.session ? ctx.session.userId : null,
        branchId: currentBranchId(ctx.app.db),
      }));
    },
  },

  // POST /repair-parts/average-prices — db.js:39775 · توحيد الأسعار.
  // مسار ثابت لا بمعرّف: `resolve()` يفحص الثابت قبل الديناميكي، و
  // `average-prices` ليست رقمًا فلا يلتقطه `repair-parts/(\d+)`.
  'repair-parts/average-prices': {
    method: 'POST',
    async run(ctx, request) {
      const p = await readBody(request);
      try {
        return json(ctx.repairParts.averagePrices(p, {
          userId: ctx.session ? ctx.session.userId : null,
          username: ctx.session ? ctx.session.username : null,
          branchId: currentBranchId(ctx.app.db),
        }));
      } catch (e) {
        // Original quirk: json({success:false,error}, 400) — second arg is
        // modifiedTable there, so validation errors return HTTP 200.
        if (e instanceof BackendError) return json({ success: false, error: e.message });
        return fail(e && e.message ? e.message : String(e), 500);
      }
    },
  },

  // ── فحص IMEI والبلاك ليست — db.js:23655 · 23725 · 23754 ───────────

  // GET /blacklist — db.js:23725 · `{blacklist, count}` مع `?status=` و`?search=`
  'blacklist': {
    method: 'GET',
    async run(ctx, _request, url) { return json(ctx.guard.list(url)); },
  },

  // GET /barcode-config — db.js:35213 · مصفوفة إعدادات الفرع (و`[]` بلا جدول)
  'barcode-config': {
    method: 'GET',
    async run(ctx) {
      return json(ctx.guard.barcodeConfig(ctx.session ? ctx.session.branchId : 1));
    },
  },

  // GET /repair-parts — db.js:39358 · قائمة أعمدة صريحة + محسوبات ثلاثة
  'repair-parts': {
    method: 'GET',
    async run(ctx, _request, url) { return json(ctx.views.repairParts(url)); },
  },

  // /sales — db.js:5943 · بلا فحص فعل عندهم: أي فعل يردّ القائمة
  // (الصلاحية في البوابة حسب الفعل: POST = sales/write).
  'sales': {
    method: '*',
    async run(ctx, _request, url) { return json(ctx.views.sales(url)); },
  },

  // GET /accessory-movements — db.js:29797 · am.* + أسماء الوصلات
  'accessory-movements': {
    method: 'GET',
    async run(ctx, _request, url) {
      const r = ctx.views.accessoryMovements(url);
      if (r && r.__status) return fail(r.error, r.__status);
      return json(r);
    },
  },

  // GET /warehouses — db.js:25068 · {warehouses:[…]}
  'warehouses': {
    method: 'GET',
    async run(ctx, _request, url) { return json(ctx.views.warehouses(url)); },
  },

  // GET /warehouse-transfers — db.js:25527 · آخر ٥٠٠ تحويل بأسماء المخزنين
  'warehouse-transfers': {
    method: 'GET',
    async run(ctx, _request, url) { return json(ctx.warehouses.listTransfers(url)); },
  },

  // GET /device-brands — db.js:5575 · مصفوفة نصوص
  'device-brands': {
    method: 'GET',
    async run(ctx, _request, url) { return json(ctx.views.deviceBrands(url)); },
  },

  // GET /inventory-stats — db.js:5035 · {count, totalCost, totalExpectedPrice}
  'inventory-stats': {
    // الأصل بلا شرط طريقة (db.js:5052): أي فعل يردّ الإحصائيات.
    method: '*',
    async run(ctx, _request, url) { return json(ctx.views.inventoryStats(url)); },
  },

  // GET /main-safe-balance — db.js:32274 · {balance}
  'main-safe-balance': {
    method: 'GET',
    async run(ctx, _request, url) { return json(ctx.views.safeBalance(url)); },
  },

  // GET /safe-transactions — db.js:18335 · صفوف أو {transactions, pagination}
  'safe-transactions': {
    method: 'GET',
    async run(ctx, _request, url) { return json(ctx.views.safeTransactions(url)); },
  },

  // GET /dashboard-timeseries — db.js:17903 · {days, sales[], profit[], cash_in[], cash_out[]}
  'dashboard-timeseries': {
    method: 'GET',
    async run(ctx, _request, url) { return json(ctx.views.dashboardTimeseries(url)); },
  },

  // GET /dashboard-kpis — db.js:17718 · {totals, sales, accessories, …}
  'dashboard-kpis': {
    method: 'GET',
    async run(ctx, _request, url) { return json(ctx.views.dashboardKpis(url)); },
  },

  // ══════════════════════════════════════════════════════════════════
  // المرحلة 14 — المسارات الأحد عشر التي كانت غائبة، والثلاثة التي
  // كانت تُفوَّض إلى مساعد. الشكل من معالجهم، والسطر مكتوب عند كل واحد.
  // ══════════════════════════════════════════════════════════════════

  // GET /repair-parts-pos-sales — db.js:27816
  'repair-parts-pos-sales': {
    method: 'GET',
    async run(ctx, _request, url) {
      const r = ctx.views.repairPartsPosSales(url);
      if (r && r.__status) return fail(r.error, r.__status);
      return json(r);
    },
  },

  // GET /repairs — db.js:34405 (والفرع الخفيف `?action=changestamp`)
  'repairs': {
    method: 'GET',
    async run(ctx, _request, url) { return json(ctx.views.repairs(url)); },
  },

  // /purchases — db.js:10327 · بلا فحص فعل عندهم: أي فعل يردّ القائمة.
  'purchases': {
    method: '*',
    async run(ctx, _request, url) { return json(ctx.views.purchases(url)); },
  },

  // GET /shift-closings — db.js:19766 (بلا فحص فعل عندهم: أي فعل يردّ القائمة)
  'shift-closings': {
    method: '*',
    async run(ctx, _request, url) { return json(ctx.views.shiftClosings(url)); },
  },

  // GET /dashboard-alerts — db.js:18037 · {alerts, totals, checked_at}
  'dashboard-alerts': {
    method: 'GET',
    async run(ctx, _request, url) { return json(ctx.views.dashboardAlerts(url, ctx.session)); },
  },

  // GET /drawer-wallets-balance — db.js:31876 · أرصدة الدرج من `cash_ledger`
  'drawer-wallets-balance': {
    method: 'GET',
    async run(ctx, _request, url) { return json(ctx.views.drawerWalletsBalance(url)); },
  },

  // GET /loyalty-summary — db.js:13329
  'loyalty-summary': {
    method: 'GET',
    async run(ctx, _request, url) { return json(ctx.views.loyaltySummary(url)); },
  },

  // GET /money-transfers — db.js:28114
  'money-transfers': {
    method: 'GET',
    async run(ctx, _request, url) { return json(ctx.views.moneyTransfers(url)); },
  },

  // GET /my-sales-target — db.js:22943 · هدف البائع من `employees`
  'my-sales-target': {
    method: 'GET',
    async run(ctx, _request) { return json(ctx.views.mySalesTarget(ctx.session ? ctx.session.userId : 0, ctx.session)); },
  },

  // GET /reminders — db.js:18293: بلا فحص فعل عندهم، أي فعل يردّ القائمة
  // (الصلاحية المركزية تشتق الفعل: POST = reminders/write).
  'reminders': {
    method: '*',
    async run(ctx, _request, url) { return json(ctx.views.reminders(url)); },
  },

  // ── المسارات المتنوعة (الدفعة ١٢) — `src/backend/misc-ops.js` ─────────
  // GET /system-info — db.js:3716 · حجم القاعدة وآخر نسخة وإحصاءات
  'system-info': {
    method: 'GET',
    async run(ctx) { return json(ctx.miscOps.systemInfo()); },
  },
  // GET /global-device-search — db.js:4562 · بحث IMEI/موديل في كل الأجهزة
  'global-device-search': {
    method: 'GET',
    async run(ctx, _request, url) { return json(ctx.miscOps.globalDeviceSearch(url)); },
  },
  // GET /sales-general-feed — db.js:6237 · فيد «المبيعات العامة» بأربعة مصادر
  'sales-general-feed': {
    method: 'GET',
    async run(ctx, _request, url) { return json(ctx.miscOps.salesGeneralFeed(url)); },
  },
  // GET /cash-ledger — db.js:13965 · دفتر الدرج (أو دفعات عميل)
  'cash-ledger': {
    method: 'GET',
    async run(ctx, _request, url) { return json(ctx.miscOps.cashLedgerGet(url, actorOf(ctx))); },
  },
  // GET /users/active — db.js:23163 · أسماء النشطين لشاشة الدخول (عام)
  'users/active': {
    method: 'GET',
    async run(ctx) { return json(ctx.miscOps.usersActive()); },
  },
  // GET /invoice-counters — db.js:23610 · عدّادات الفواتير لفرع الجهاز
  'invoice-counters': {
    method: 'GET',
    async run(ctx) { return json(ctx.miscOps.invoiceCounters()); },
  },
  // GET /marketing-audience — db.js:29050 · قاعدة عملاء الواتساب
  'marketing-audience': {
    method: 'GET',
    async run(ctx, _request, url) { return json(ctx.miscOps.marketingAudience(url)); },
  },

  // GET /repair-parts-purchases — db.js:39883
  'repair-parts-purchases': {
    method: 'GET',
    async run(ctx, _request, url) { return json(ctx.views.repairPartsPurchases(url)); },
  },

  // GET /repair-parts-movements — db.js:39843 · كل الحركات، والمدفوع مشتق
  // من دفتر المورد (توريد بلا مورد = نقدي كامل).
  'repair-parts-movements': {
    method: 'GET',
    async run(ctx, _request, url) {
      return json(ctx.repairParts.listMovements(currentBranchId(ctx.app.db), url));
    },
  },

  // GET /repair-parts-sales-feed — db.js:6102 · اتحاد نقطة البيع والتذاكر
  // بأسماء حقول الصفحة نفسها، والترقيم server-side.
  'repair-parts-sales-feed': {
    method: 'GET',
    async run(ctx, _request, url) {
      return json(ctx.repairParts.salesFeed(
        Object.fromEntries(url.searchParams.entries()),
        ctx.session ? ctx.session.branchId : 1,
        (alias) => ctx.views.scope(alias, url)
      ));
    },
  },

  // GET /inventory-cost-changes — db.js:32733 · «تغيير أسعار المخزون» للفترة.
  // معلوماتي جنب الموقف المالي: خارج الأصول وخارج الربح.
  'inventory-cost-changes': {
    method: 'GET',
    async run(ctx, _request, url) {
      const db = ctx.app.db;
      const today = db.prepare("SELECT date('now','localtime') AS d").get().d;
      // Batch18 (db.js:32781 + context.js dateParam): invalid shape is
      // a 400, datetime is accepted; scope is branchScope (HQ may view
      // all/one branch, bound/non-HQ stays on its branch) — not the
      // session branch alone.
      const dateParam = (v) => {
        if (v === null || v === undefined) return null;
        const t = String(v).trim();
        if (!t) return null;
        if (!/^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2})?)?$/.test(t)) return undefined;
        return t;
      };
      const fromRaw = dateParam(url.searchParams.get('from'));
      const toRaw = dateParam(url.searchParams.get('to'));
      if (fromRaw === undefined || toRaw === undefined)
        return fail('صيغة التاريخ غير صحيحة (المتوقع YYYY-MM-DD)', 400);
      const from = fromRaw || `${today.slice(0, 8)}01`;
      const to = toRaw || today;
      return json({
        success: true,
        ...summarize(db, { from, to, scopeSql: ctx.views.scope('', url) }),
      });
    },
  },

  // GET /inventory-locations — db.js:5019 · الأماكن المكتوبة قبل كده (M196).
  // `kind` محدود بجدول معروف (KIND_TABLE) فلا حقن في اسم الجدول.
  'inventory-locations': {
    method: 'GET',
    async run(ctx, _request, url) {
      const kind = String(url.searchParams.get('kind') || '').trim();
      if (!KIND_TABLE[kind]) {
        return fail('نوع المخزن غير صحيح (devices / accessories / repair_parts)', 400);
      }
      const whRaw = url.searchParams.get('warehouse_id');
      let warehouseId = null;
      if (whRaw !== null && whRaw !== '') {
        warehouseId = parseInt(whRaw, 10);
        if (!Number.isInteger(warehouseId) || warehouseId < 1) return fail('رقم المخزن غير صحيح', 400);
      }
      const branch = Number(ctx.session ? ctx.session.branchId : 1) || 1;
      const locations = listLocations(ctx.app.db, kind, {
        scopeSql: `branch_id = ${branch}`,
        warehouseId,
        limit: url.searchParams.get('limit'),
      });
      return json({ kind, locations });
    },
  },

  // GET /meta/accessories-columns — db.js:26138 · تعريف أعمدة جدول الإكسسوار.
  // قائمة ثابتة في الأصل (لا تُشتق من PRAGMA فعليًا)، فتُنقل كما هي: الشاشة
  // ترسم بها، وأي ترتيب مختلف يغيّر الجدول.
  'meta/accessories-columns': {
    method: 'GET',
    async run() {
      return json({
        columns: [
          { key: 'name', label: 'الاسم', type: 'text', align: 'right', minWidth: 200, direction: 'rtl' },
          { key: 'category', label: 'الفئة', type: 'badge', align: 'center', width: 120, direction: 'rtl' },
          { key: 'short_code', label: '🏷️ الباركود', type: 'mono', align: 'center', width: 100, direction: 'ltr' },
          { key: 'purchase_price', label: 'سعر الشراء', type: 'currency', align: 'center', width: 120, direction: 'ltr' },
          { key: 'sale_price', label: 'سعر البيع', type: 'currency', align: 'center', width: 120, direction: 'ltr' },
        ],
      });
    },
  },

  // GET /qr?text&size — db.js:23901 · QR كـSVG.
  // الواجهة معزولة (contextIsolation) فمالهاش وصول للمكتبة؛ إيصال الاستلام
  // يجلبه من هنا ويضعه inline. بلا حالة ولا كتابة. القصّ والحصر في
  // `backend/qr.js` — الجسر ينقل ولا يحسب (t54).
  qr: {
    method: 'GET',
    async run(_ctx, _request, url) {
      const text = qrText(url.searchParams.get('text'));
      if (!text) return fail('text مطلوب', 400);
      try {
        const body = await qrSvg(text, url.searchParams.get('size'));
        return new Response(body, {
          status: 200,
          headers: { 'content-type': 'application/json, image/svg+xml; charset=utf-8', 'cache-control': 'no-store' },
        });
      } catch (e) {
        return fail(`فشل توليد QR: ${e.message || e}`, 500);
      }
    },
  },

  // GET /held-invoices — db/held-invoices.js:listHeld (يُنادى من db.js:4203)
  'held-invoices': {
    method: 'GET',
    async run(ctx, _request, url) {
      return heldJson(() => heldOf(ctx).listHeld(Object.fromEntries(url.searchParams.entries()), ctx.session));
    },
  },

  // GET /held-invoices/:id — db/held-invoices.js:getHeldDetail
  'held-invoices/detail': {
    method: 'GET',
    async run(ctx) {
      return heldJson(() => heldOf(ctx).getHeldDetail(ctx.params.id));
    },
  },

  // GET /held-settings — db/held-invoices.js:getHeldSettings
  'held-settings': {
    method: 'GET',
    async run(ctx) { return json(Object.assign({ ok: true }, heldOf(ctx).getHeldSettings())); },
  },

  // GET /held-purchases — db/held-purchases.js:handle (kind=purchase)
  'held-purchases': {
    method: 'GET',
    async run(ctx, _request, url) {
      return heldJson(() => heldPurchasesOf(ctx).listPurchases(Object.fromEntries(url.searchParams.entries()), ctx.session));
    },
  },

  // GET /held-purchases/:id — db/held-purchases.js:handle (التفاصيل)
  'held-purchases/detail': {
    method: 'GET',
    async run(ctx) {
      return heldJson(() => heldPurchasesOf(ctx).getPurchaseDetail(ctx.params.id));
    },
  },

  // GET /shortages — db.js:29460 · {items, suppliers, counts, can_see_cost}
  'shortages': {
    method: 'GET',
    async run(ctx, _request, url) {
      const kind = url.searchParams.get('kind') || 'all';
      if (!SHORTAGE_KINDS.includes(kind)) return fail('نوع غير معروف', 400);
      const canCost = authz.check(ctx.session ? ctx.session.permissions : null, 'purchases', 'GET') === null;
      return json(ctx.views.shortages(url, canCost));
    },
  },

  // POST /fix-old-returns — db.js:31751 · إسناد المرتجعات القديمة لمستخدم.
  // المدير وحده (كما `requireAdmin` عندهم)، والكتابة في معاملة واحدة.
  'fix-old-returns': {
    method: 'POST',
    async run(ctx, request) {
      const no = adminOnly(ctx); if (no) return no;
      try {
        const p = await readBody(request);
        return json(fixOldReturns(ctx.app.db, p, actorOf(ctx), currentBranchId(ctx.app.db)));
      } catch (e) {
        if (e instanceof BackendError) throw e;
        return fail('فشل تصحيح المرتجعات: ' + (e && e.message ? e.message : String(e)), 500);
      }
    },
  },

  // GET /old-returns-status — db.js:31830 · تشخيص المرتجعات القديمة بلا user_id.
  // النطاق فرع الجهاز، وقائمة المستخدمين من `auth_users` (جدول `users` فارغ
  // بالتصميم — التفصيل في تعليق `backend/old-returns.js`).
  'old-returns-status': {
    method: 'GET',
    async run(ctx, _request, url) {
      try {
        return json(ctx.views.oldReturnsStatus(url));
      } catch (e) {
        return fail('فشل جلب حالة المرتجعات', 500);
      }
    },
  },

  // GET /shortages/summary — db.js:2028 · كارت الرئيسية
  'shortages/summary': {
    method: 'GET',
    async run(ctx) { return json(ctx.views.shortageSummary()); },
  },

  // GET /shortages/catalog-search — db.js:29477 · بحث في الكتالوج لبناء طلب توريد.
  //
  // نفس `shortageItems` لكن `search:true`: لا يُشترط أن يكون البند ناقصًا
  // (المستخدم يطلب صنفًا موجودًا)، والحدّ 30 لكل نوع لا 500.
  // `q` حرفان على الأقل — حرف واحد يعيد الكتالوج كله بلا فائدة.
  // ومن لا يملك `purchases:read` تُحجب عنه التكلفة والمورد (stripCosts).
  'shortages/catalog-search': {
    method: 'GET',
    async run(ctx, _request, url) {
      const q = String(url.searchParams.get('q') || '').trim();
      if (q.length < 2) return fail('اكتب حرفين على الأقل', 400);
      const kind = url.searchParams.get('kind') || 'all';
      if (!SHORTAGE_KINDS.includes(kind)) return fail('نوع غير معروف', 400);

      try {
        let items = shortageItems(ctx.app.db, { kind, q, search: true });
        const canCost = authz.check(ctx.session ? ctx.session.permissions : null, 'purchases', 'GET') === null;
        if (!canCost) items = stripCosts(items);
        return json({ items });
      } catch (e) {
        // 500 صريح: فشل البحث ليس خطأ إدخال — لا نُوهم المستخدم أن طلبه رُفض.
        return fail('فشل البحث: ' + (e && e.message ? e.message : String(e)), 500);
      }
    },
  },

  // ── ثلاثة مسارات صغيرة كانت تُردّ فارغة، وكلها استعلام ──────────────
  // GET /loyalty-transactions — db.js:13354 · دفتر النقاط والرصيد من الدفتر
  'loyalty-transactions': {
    method: 'GET',
    async run(ctx, _request, url) {
      return json(ctx.clients.loyaltyTransactions(Object.fromEntries(url.searchParams.entries()), ctx.views.scope('', url)));
    },
  },

  // GET /loans-outstanding — db.js:18537 · السلف القائمة: المسحوب ناقص المسدَّد
  'loans-outstanding': {
    method: 'GET',
    async run(ctx, _request, url) {
      return json(ctx.views.loansOutstanding(url));
    },
  },

  // GET /client-recent — db.js:13870 · بطاقة العميل السريعة في نقطة البيع
  'client-recent': {
    method: 'GET',
    async run(ctx, _request, url) {
      return json(ctx.clients.recent(Object.fromEntries(url.searchParams.entries())));
    },
  },

  // GET /client-statement — db.js:13859 · كشف حساب العميل.
  // البيانات من `backend/client-statement.js` (منقول بالحرف) — نفس المصدر
  // الذي يبني منه تذكير المديونية الكشف عندهم، فالرقم واحد في الشاشتين.
  'client-statement': {
    method: 'GET',
    run: clientStatementRun,
  },

  // GET /account-adjustments — db.js:13774 · القيود اليدوية على حساب عميل/مورد
  'account-adjustments': {
    method: 'GET',
    async run(ctx, _request, url) {
      return json(ctx.clients.adjustments(Object.fromEntries(url.searchParams.entries())));
    },
  },

  // GET /debtors — db.js:29277 · المديونيات + حالة التذكير، بفرز وترقيم وملخّص
  'debtors': {
    method: 'GET',
    async run(ctx, _request, url) {
      return json(ctx.debtors.list(Object.fromEntries(url.searchParams.entries()), url, ctx.session));
    },
  },

  // GET /safe-transaction-templates — db.js:19109 · قوالب حركات الخزنة بالاسم
  'safe-transaction-templates': {
    method: 'GET',
    async run(ctx) { return json(ctx.safe.templates()); },
  },

  // GET /payment-wallets — db.js:41253 · محافظ الفرع + اسم البنك المرتبط.
  // `?type=mobile` مرادف لـ`mobile_wallet` (41301) — التطبيع في الشريحة.
  'payment-wallets': {
    method: 'GET',
    async run(ctx, _request, url) {
      return json(ctx.paymentWallets.listWallets(Object.fromEntries(url.searchParams.entries())));
    },
  },

  // GET /bank-accounts — db.js:41497 · حسابات الشركة (بلا `branch_id` أصلًا)
  'bank-accounts': {
    method: 'GET',
    async run(ctx, _request, url) {
      return json(ctx.paymentWallets.listBankAccounts(Object.fromEntries(url.searchParams.entries())));
    },
  },

  // GET /safe-report — db.js:19396 · تجميعات الخزنة بـGROUP BY (بلا سقف صفوف)
  'safe-report': {
    method: 'GET',
    async run(ctx, _request, url) { return json(ctx.safeReport.report(url)); },
  },

  // GET /safe-reconciliation — db.js:19283 · تدقيق سلامة الخزنة (قراءة فقط)
  'safe-reconciliation': {
    method: 'GET',
    async run(ctx, _request, url) { return json(ctx.safeReport.reconciliation(url)); },
  },

  // GET /safe-month-closings — db.js:32456 · القائمة أو معاينة شهر قبل التقفيل
  'safe-month-closings': {
    method: 'GET',
    async run(ctx, _request, url) { return json(ctx.safeReport.monthClosings(url)); },
  },

  // GET /cash-drawer-balance — db.js:31621 · مبيعات نقدية + دفتر الدرج
  'cash-drawer-balance': {
    method: 'GET',
    async run(ctx, _request, url) { return json(ctx.drawer.cashDrawerBalance(url)); },
  },

  // GET /branch-requests/outgoing — db.js:16061 · طلبات فرعي الصادرة
  'branch-requests/outgoing': {
    method: 'GET',
    async run(ctx) { return branchReqJson(() => ctx.branchRequests.outgoing()); },
  },

  // GET /branch-requests/incoming — db.js:16067 · `?all=1` يشمل المردود عليه
  'branch-requests/incoming': {
    method: 'GET',
    async run(ctx, _request, url) {
      return branchReqJson(() => ctx.branchRequests.incoming(Object.fromEntries(url.searchParams.entries())));
    },
  },

  // GET /branch-requests/incoming-count — db.js:16074 · شارة العدّ
  'branch-requests/incoming-count': {
    method: 'GET',
    async run(ctx) { return branchReqJson(() => ctx.branchRequests.incomingCount()); },
  },

  // GET /branch-search — db.js:15957 · بحث في بضاعة الفروع التانية.
  // `role` يُمرَّر لأن التكلفة تُحجب عن غير المدير/المدير التنفيذي.
  'branch-search': {
    method: 'GET',
    async run(ctx, _request, url) {
      return json(ctx.branches.search(Object.fromEntries(url.searchParams.entries()), {
        role: ctx.session ? ctx.session.role : null,
        branchId: ctx.session ? ctx.session.branchId : 0,
      }));
    },
  },

  // GET /branches/join-token — db.js:15028 · توكن المحل الطويل (مدير فقط)
  'branches/join-token': {
    method: 'GET',
    async run(ctx) {
      const no = adminOnly(ctx); if (no) return no;
      // خطأ الأصل `{error}` وحده (db.js:15075) — بلا غلاف code/details.
      return branchJson(() => ctx.branches.joinToken());
    },
  },

  // GET /branches/current — db.js:14936 · {branchId, branch}
  'branches/current': {
    method: 'GET',
    async run(ctx) { return json(ctx.views.currentBranchInfo()); },
  },

  // GET /clients/top — db.js:12640 · {clients:[…]}
  'clients/top': {
    method: 'GET',
    async run(ctx, _request, url) { return json(ctx.views.topClients(url)); },
  },

  // GET /repairs/kpis — db.js:34054
  'repairs/kpis': {
    method: 'GET',
    async run(ctx, _request, url) {
      const r = ctx.views.repairsKpis(url);
      if (r && r.__status) return fail(r.error, r.__status);
      return json(r);
    },
  },

  // PUT /users/update-login — db.js:23251 · يكتب `last_login` للمستخدم الحالي
  'users/update-login': {
    method: 'PUT',
    async run(ctx, request) {
      const p = await readBody(request);
      ctx.auth.touchLastLogin(ctx.session ? ctx.session.userId : 0, p.last_login);
      return json({ success: true });
    },
  },

  // ── شاشة المستخدمين — db.js:23176 · تُخدَم من `auth_users` ─────────
  // الشكل: مصفوفة صفوف بأعمدة `db.js:23176` نفسها، **بلا `password_hash`**.
  // الأفعال الأخرى على نفس المسار (`POST` و`PUT`) في `ROUTES_METHOD` أدناه،
  // لأن مفتاح `ROUTES` هو المسار وحده وفعله الافتراضي واحد.
  'users': {
    method: 'GET',
    async run(ctx, _request, url) {
      const no = adminOnly(ctx); if (no) return no;
      return json(ctx.auth.listUsers(actorOf(ctx), url));
    },
  },

  // GET /sessions — db.js:4454 · تبويب «الجلسات» في شاشة المستخدمين.
  // الشكل `{sessions:[{sessionId, sessionKey, userId, username, displayName,
  // role, loginTime, lastActivity, duration, isCurrent}]}` — نفس أسماء
  // `users-manager.js:104`، والمدة محسوبة في SQL.
  'sessions': {
    method: 'GET',
    async run(ctx, request) {
      // فوق users/read المركزي: requireAdmin بالدور (db.js:4472) — صاحب
      // صلاحية users مخصّصة بلا دور admin لا يرى مفاتيح الجلسات.
      const no = adminOnly(ctx); if (no) return no;
      const sid = request.headers.get('x-session-id');
      return json({ sessions: ctx.auth.listSessions(sid, actorOf(ctx)) });
    },
  },

  // POST /session-terminate — db.js:4487 · `{session_key}` أو `{user_id}` أو `{all:true}`
  'session-terminate': {
    method: 'POST',
    async run(ctx, request) {
      const no = adminOnly(ctx); if (no) return no;
      const p = await readBody(request);
      const actor = actorOf(ctx);
      actor.username = ctx.session.snapshotUsername || ctx.session.username;
      const r = ctx.auth.terminateSessions(p, request.headers.get('x-session-id'), actor);
      if (!r.ok && r.raw) return new Response(r.error, { status: r.status });
      if (!r.ok) return fail(r.error, r.status);
      // الشكل حرفيًا db.js:4531: {ok, killed, skipped_self, remaining}
      return json({ ok: true, killed: r.killed, skipped_self: r.skippedSelf, remaining: r.remaining });
    },
  },

  // GET /audit-log — db.js:23300 · `{rows, total, limit, offset}`
  'audit-log': {
    method: 'GET',
    async run(ctx, _request, url) {
      // فحصان عندهم: بوابة users/read ثم requireAdmin داخل المعالج
      // (db.js:23340) — صاحب users/read أو دور manager لا يقرأ السجل.
      const no = adminOnly(ctx); if (no) return no;
      const q = Object.fromEntries(url.searchParams);
      try {
        return json(ctx.auth.auditLog(q, ctx.session ? ctx.session.branchId : 0));
      } catch (e) {
        if (e && e.rawStatus) return new Response(e.message, { status: e.rawStatus });
        throw e;
      }
    },
  },

  // ══════════════════════════════════════════════════════════════════
  // المرحلة 15 — S1: مسارات شاشة التقارير.
  //
  // كل واحد منها كان يسقط على البديل (`[]`) فتُقرأ الشاشة «لا بيانات».
  // الشكل من معالجهم بالسطر المذكور فوق كل مدخل، والحساب كله في SQL.
  // ══════════════════════════════════════════════════════════════════

  // safe-balance — db.js:19498 (بلا فحص فعل عندهم)
  'safe-balance': {
    method: '*',
    async run(ctx, _request, url) { return json(ctx.views.safeBalanceFull(url)); },
  },

  // cash-balance — db.js:19575 · `{balance, scope, user_id?}` (بلا فحص فعل عندهم)
  'cash-balance': {
    method: '*',
    async run(ctx, _request, url) { return json(ctx.views.cashBalance(url, ctx.session)); },
  },

  // GET /integrity-check — db.js:5133 · فحص سلامة دفتر النقد.
  //
  // المدير وحده (`requireAdmin` عندهم)، والفحص على **فرع الجهاز** لا على
  // نطاق الرؤية — `runIntegrityCheck` يقرأ الفرع بنفسه ولا يقبل باراميتر.
  // الحالة 200 دائمًا حتى مع وجود مشاكل: `ok:false` في الجسم، لأن الفحص
  // تقرير لا عملية.
  'integrity-check': {
    method: 'GET',
    async run(ctx) {
      const no = adminOnly(ctx); if (no) return no;
      const dp = moneyDp(ctx.app.db);
      return json(runIntegrityCheck(ctx.app.db, dp));
    },
  },

  // GET /sales-return-fees — db.js:6385
  'sales-return-fees': {
    method: 'GET',
    async run(ctx, _request, url) { return json(ctx.views.salesReturnFees(url)); },
  },

  // GET /money-transfers-summary — db.js:28157
  'money-transfers-summary': {
    method: 'GET',
    async run(ctx, _request, url) { return json(ctx.views.moneyTransfersSummary(url)); },
  },

  // ══════════════════════════════════════════════════════════════════
  // التحويلات والمحافظ — db.js:28196-28920 · 29580-29780 · 18385
  // ══════════════════════════════════════════════════════════════════
  // GET /transfer-wallets — db.js:28196
  'transfer-wallets': {
    method: 'GET',
    async run(ctx, _request, url) { return json(ctx.transfers.walletList(url)); },
  },
  // GET /transfers-list — db.js:28625
  'transfers-list': {
    method: 'GET',
    async run(ctx, _request, url) { return json(ctx.transfers.list(url)); },
  },
  // GET /transfer-breakdown — db.js:28696
  'transfer-breakdown': {
    method: 'GET',
    async run(ctx, _request, url) { return json(ctx.transfers.breakdown(url)); },
  },
  // GET /transfers-report — db.js:28806 · ملخص (يومي/فترة)
  'transfers-report': {
    method: 'GET',
    async run(ctx, _request, url) { return json(ctx.transfers.report(url)); },
  },
  // GET /transfers-daily-report — db.js:28795
  'transfers-daily-report': {
    method: 'GET',
    async run(ctx, _request, url) {
      try { return json(ctx.transfers.dailyReport(url)); }
      catch (e) {
        // tcFail عند الأصل (db.js:28833): TcError بحالتها، وغيرها 500 — والجسم {error} بس
        return json({ error: e && e.message ? e.message : String(e) }, (e && e.status) || 500);
      }
    },
  },
  // GET /transfers-closing-preview — db.js:28808
  'transfers-closing-preview': {
    method: 'GET',
    async run(ctx) { return json(ctx.transfers.closingPreview()); },
  },
  // GET /transfers-closings — db.js:28840
  'transfers-closings': {
    method: 'GET',
    async run(ctx, _request, url) { return json(ctx.transfers.closings(url)); },
  },
  // GET /transfers-closing — db.js:28852
  'transfers-closing': {
    method: 'GET',
    async run(ctx, _request, url) { return json(ctx.transfers.closing(url)); },
  },
  // GET /transfers-deferred-debtors — db.js:28869
  'transfers-deferred-debtors': {
    method: 'GET',
    async run(ctx, _request, url) { return json(ctx.transfers.deferredDebtors(url)); },
  },
  // GET /wallet-sms-list — db.js:29580
  'wallet-sms-list': {
    method: 'GET',
    async run(ctx, _request, url) { return json(ctx.transfers.smsList(url)); },
  },
  // GET /wallet-transactions — db.js:18385
  'wallet-transactions': {
    method: 'GET',
    async run(ctx, _request, url) { return json(ctx.transfers.walletTransactions(url)); },
  },

  // GET /dashboard-extra-profits — db.js:32243
  'dashboard-extra-profits': {
    method: 'GET',
    async run(ctx, _request, url) { return json(ctx.views.dashboardExtraProfits(url)); },
  },

  // suppliers — db.js:14135 بلا فحص فعل: أي طريقة ترجع القائمة/التفصيل.
  'suppliers': {
    method: '*',
    async run(ctx, _request, url) { return json(ctx.views.suppliers(url)); },
  },

  // GET /supplier-transactions — db.js:14608
  'supplier-transactions': {
    method: 'GET',
    async run(ctx, _request, url) {
      const r = ctx.views.supplierTransactions(url);
      if (r && r.__status) return fail(r.error, r.__status);
      return json(r);
    },
  },

  // GET /product-search — db.js:10748 · `{devices, accessories, repair_parts}`
  'product-search': {
    method: 'GET',
    async run(ctx, _request, url) { return json(ctx.views.productSearch(url)); },
  },

  // GET /damaged-items — db.js:5545
  'damaged-items': {
    method: 'GET',
    async run(ctx, _request, url) { return json(ctx.views.damagedItems(url)); },
  },

  // GET /warehouse-items — db.js:30302 · `{items}`
  'warehouse-items': {
    method: 'GET',
    async run(ctx, _request, url) {
      // الأصل يفحص inventory:read داخل المعالج فوق بوابة warehouses
      // العامة (db.js:30355) — الصلاحيتان معًا مطلوبتان فعليًا.
      const denial = authz.check(ctx.session ? ctx.session.permissions : null, 'inventory', 'GET');
      if (denial) return fail(denial.error, denial.status);
      return json(ctx.views.warehouseItems(url));
    },
  },

  // GET /accessory-purchases — db.js:29748
  'accessory-purchases': {
    method: 'GET',
    async run(ctx, _request, url) { return json(ctx.views.accessoryPurchases(url)); },
  },

  // GET /purchase-returns — db.js:10109
  'purchase-returns': {
    method: 'GET',
    async run(ctx, _request, url) { return json(ctx.views.purchaseReturns(url)); },
  },

  // GET /repair-parts-purchase-returns — db.js:10241 · `{success, data}`
  'repair-parts-purchase-returns': {
    method: 'GET',
    async run(ctx) { return json(ctx.views.repairPartsPurchaseReturns()); },
  },

  // GET /purchase-invoices — db.js:30430 (4.3.1) · التفصيل `purchase-invoices/<id>` في DYNAMIC
  // البوابة المركزية تقبل purchases|accessories، والمعالج نفسه يطلب
  // accessories/read صراحةً (db.js:30434) — فالمحصلة accessories وحدها.
  'purchase-invoices': {
    method: 'GET',
    async run(ctx, _request, url) {
      const denial = authz.check(ctx.session ? ctx.session.permissions : null, 'accessories', 'GET');
      if (denial) return fail(denial.error, denial.status);
      return json(ctx.views.purchaseInvoices(url));
    },
  },

  // GET /partners — db.js:16417 · مصفوفة، أو صفًّا واحدًا مع `?id=`
  'partners': {
    method: '*',
    async run(ctx, _request, url) { return json(ctx.views.partners(url)); },
  },

  // ── الأقساط — db.js:24106-25060 ──────────────────────────────────
  // GET /installment-plans — db.js:24187 (وفعله POST في ROUTES_METHOD)
  'installment-plans': {
    method: 'GET',
    async run(ctx, _request, url) { return json(ctx.installments.listPlans(url)); },
  },
  // POST /installment-create — db.js:24664 · عقد تقسيط كامل
  'installment-create': {
    method: 'POST',
    async run(ctx, request) {
      const p = await readBody(request);
      return json(ctx.installments.createContract(p, actorOf(ctx)));
    },
  },
  // GET /installment-stats — db.js:24885
  'installment-stats': {
    method: 'GET',
    async run(ctx, _request, url) { return json(ctx.installments.stats(url)); },
  },
  // GET /installment-due — db.js:24925 · طابور التحصيل
  'installment-due': {
    method: 'GET',
    async run(ctx, _request, url) { return json(ctx.installments.due(url)); },
  },
  // GET /installment-breakdown — db.js:24988 · «الرقم ده جه منين»
  'installment-breakdown': {
    method: 'GET',
    async run(ctx, _request, url) { return json(ctx.installments.breakdown(url)); },
  },

  // ── المصروفات — db.js:19057-19300 ────────────────────────────────
  // GET /expenses-list — db.js:19223 · العرض الموحّد (تشغيلي + رواتب + مسحوبات)
  'expenses-list': {
    method: 'GET',
    async run(ctx, _request, url) { return json(ctx.expenses.list(url)); },
  },
  // GET /expenses-summary — db.js:19247 · الكروت والدوناتس من السيرفر
  'expenses-summary': {
    method: 'GET',
    async run(ctx, _request, url) { return json(ctx.expenses.summary(url)); },
  },
  // GET /expense-recurring — db.js:19057 · القوالب المتكررة وحالة استحقاقها
  'expense-recurring': {
    method: 'GET',
    async run(ctx) { return json(ctx.expenses.recurringList()); },
  },

  // GET /purchases-feed — db.js:6506 · سجل المشتريات الموحّد (اتحاد ثلاثي)
  'purchases-feed': {
    method: 'GET',
    async run(ctx, _request, url) { return json(ctx.purchases.feed(url)); },
  },
  // GET /purchases-feed-details — db.js:6653 · تفاصيل صف من السجل
  'purchases-feed-details': {
    method: 'GET',
    async run(ctx, _request, url) { return json(ctx.purchases.feedDetails(url)); },
  },

  // GET /purchase-attachments — db.js:11148 · صور شراء الأجهزة (بطاقة البائع)
  'purchase-attachments': {
    method: 'GET',
    async run(ctx, _request, url) { return json(ctx.purchases.attachmentsGet(url)); },
  },

  // GET /purchase-orders — db.js:29494 · طلبات التوريد (?id= لطلب واحد)
  'purchase-orders': {
    method: 'GET',
    async run(ctx, _request, url) {
      const canCost = authz.check(ctx.session ? ctx.session.permissions : null, 'purchases', 'GET') === null;
      return json(ctx.purchases.ordersList(url, canCost));
    },
  },

  // GET /partner-distributions — db.js:17480
  'partner-distributions': {
    method: '*',
    async run(ctx, _request, url) { return json(ctx.views.partnerDistributions(url)); },
  },

  // POST /partner-calculate-profits — db.js:16855
  // الفترة إمّا `{month:'YYYY-MM'}` أو `{from,to}` — والتقرير يبعت الحرّة.
  'partner-calculate-profits': {
    method: 'POST',
    async run(ctx, request) {
      const r = ctx.views.partnerCalculateProfits(await readBody(request));
      if (r && r.__status) return fail(r.error, r.__status);
      return json(r);
    },
  },

  // ── الشركاء: الكشف والمسحوبات والمعاملات — db.js:16447 · 16442 · 17364 · 16712
  'partner-draws': {
    method: 'GET',
    async run(ctx, _request, url) { return json(ctx.partners.draws(url)); },
  },
  'partner-draws-due': {
    method: 'GET',
    async run(ctx) { return partnerDrawJson(() => ctx.partners.drawsDue()); },
  },
  'partner-statement': {
    method: 'GET',
    async run(ctx, _request, url) { return partnerJson(() => ctx.partners.statement(url)); },
  },
  'partner-transactions': {
    method: '*',
    async run(ctx, _request, url) { return partnerJson(() => ctx.partners.transactions(url)); },
  },

  // GET /sales-general-stats — db.js:6399 · تلخيص أربعة مصادر بشظايا `statsSelect`
  'sales-general-stats': {
    method: 'GET',
    async run(ctx, _request, url) { return json(ctx.views.salesGeneralStats(url)); },
  },

  // GET /profit-statement — db.js:17709 · البيان من `statement.js` نفسه
  'profit-statement': {
    method: 'GET',
    async run(ctx, _request, url) { return json(ctx.views.profitStatement(url)); },
  },

  // GET /repair-parts-sales — db.js:40533 · مصفوفة صفوف
  'repair-parts-sales': {
    method: 'GET',
    async run(ctx, _request, url) {
      const r = ctx.views.repairPartsSales(url);
      if (r && r.__status) return fail(r.error, r.__status);
      return json(r);
    },
  },

  // GET /repairs/damaged-parts — db.js:34216
  'repairs/damaged-parts': {
    method: 'GET',
    async run(ctx, _request, url) {
      const r = ctx.views.repairsDamagedParts(url);
      if (r && r.__status) return fail(r.error, r.__status);
      return json(r);
    },
  },

  // GET /general-accounts-summary — db.js:32743
  'general-accounts-summary': {
    method: 'GET',
    async run(ctx, _request, url) { return json(ctx.views.generalAccountsSummary(url)); },
  },

  // GET /export-csv — db.js:17613 · `{csv, count, table}`
  //
  // الحارس المركزي فحص «التقارير»؛ وهذا فحص **الجدول المطلوب** بعينه:
  // «التقارير» وحدها لا تكفي لتصدير كشف عملاء أو حركة خزينة.
  'export-csv': {
    method: 'GET',
    async run(ctx, _request, url) {
      const TABLE_RESOURCE = {
        sales: 'sales', clients: 'clients', suppliers: 'suppliers',
        accessories: 'accessories', repair_tickets: 'repairs',
        cash_ledger: 'cash_ledger', purchases: 'purchases', employees: 'employees',
      };
      const table = String(Object.fromEntries(url.searchParams.entries()).table || '');
      const resource = TABLE_RESOURCE[table];
      if (resource) {
        const denial = authz.check(ctx.session ? ctx.session.permissions : null, resource, 'GET');
        if (denial) return fail(denial.error, denial.status);
      }
      const r = ctx.views.exportCsv(url);
      if (r && r.__status) return fail(r.error, r.__status);
      return json(r);
    },
  },

  // GET /vat-report — db.js:32371 · إقرار الضريبة للفترة
  'vat-report': {
    method: 'GET',
    async run(ctx, _request, url) { return json(ctx.views.vatReport(url)); },
  },

  // GET /zakat-business-snapshot — db.js:32598 · لقطة وعاء الزكاة
  'zakat-business-snapshot': {
    method: 'GET',
    async run(ctx, _request, url) { return json(ctx.views.zakatBusinessSnapshot(url)); },
  },

  // PUT /edit-invoice-item — db.js:9234 · تعديل بند فاتورة (admin فقط)
  // كل البوابات داخل `editInvoiceItem` بترتيب الأصل: دور admin، ثم
  // الحقول والمبالغ، ثم كلمة مرور المدير مع قفل المحاولات. الموزِّع
  // يقرأ الجسم كما `body(req)` عندهم (JSON فاسد = {}) ويمرّر فقط.
  'edit-invoice-item': {
    method: 'PUT',
    async run(ctx, request) {
      const body = await readBody(request);
      const r = ctx.views.editInvoiceItem(body, ctx.session);
      if (r && r.__status) return fail(r.error, r.__status);
      return json(r);
    },
  },

  // ══════════════════════════════════════════════════════════════════
  // شاشة الترخيص — ستة مسارات، وكلها قبل الدخول (db.js:2434-2955).
  //
  // شجرة `license.html` و`js/license-screen.js` عندهم لا تتغيّر بحرف. هي
  // تسأل بأشكالها، وواجبنا أن نردّ بالأشكال التي تقرأها:
  //
  //   GET  license/status       → { valid, type, key, businessName, … }
  //   GET  license/machine-id   → { machineId }
  //   POST license/activate     → { success, valid, typeName, expiryDate,
  //                                daysRemaining, isLifetime } | { valid:false, error }
  //   POST license/start-trial  → { success, daysRemaining, expiryDate } |
  //                                { success:false, field:'phone', error }
  //   GET  license/trial-status → { exists, used, active, daysRemaining, expiryDate }
  //   GET  license/addons       → { addons: [] }
  //
  // والتحويل كله في `licence-shapes.js`: من حمولتنا الموقّعة إلى حقولهم.
  // لا سطر في شجرتهم يعرف شيئًا عن `sell` ولا عن `trial_ends_at`.
  // ══════════════════════════════════════════════════════════════════
  'license/status': {
    method: 'GET',
    async run(ctx) {
      const l = licenceOf(ctx);
      if (!l) return licenceMissing();
      return json(statusOf(l.gate()));
    },
  },

  'license/machine-id': {
    method: 'GET',
    async run(ctx) {
      const l = licenceOf(ctx);
      if (!l) return licenceMissing();
      // البصمة لا رقم التنصيب: هذا ما يُقرأ للدعم على الهاتف، ويجب أن يبقى
      // صالحًا بعد إعادة التثبيت.
      return json({ machineId: l.identity().fingerprint });
    },
  },

  'license/activate': {
    method: 'POST',
    async run(ctx, request) {
      const l = licenceOf(ctx);
      if (!l) return licenceMissing();
      const body = await readBody(request);
      // عندهم `licenseKey` وحده (db.js:2455): غيابه 400، وغير النصّي أو
      // الفارغ بعد التقليم مفتاح غير صالح محليًا بلا نداء خادم.
      if (!body.licenseKey) return fail('مفتاح الترخيص مطلوب', 400);
      if (typeof body.licenseKey !== 'string' || !body.licenseKey.trim()) {
        return json({ valid: false, error: 'مفتاح الترخيص غير صالح' });
      }
      const key = body.licenseKey.trim();

      const id = l.identity();
      const out = await l.client.activate({
        key,
        fingerprint: id.fingerprint,
        installId: id.installId,
        hardware: id.hardware,
      });

      if (out.conflict) {
        // ٤٠٩ يعني «كلّم الدعم»، لا «توقف». الشاشة تعرض الرسالة، والدرج
        // على الجهاز القديم يظل يبيع.
        return json({
          success: false,
          valid: false,
          operatorRequired: true,
          error: 'المفتاح مربوط بجهاز تاني. كلّم الدعم لإعادة الربط.',
        });
      }

      // نجاح التفعيل يعني رد هذا المفتاح قُبل وحُفظ — لا ترخيصًا قديمًا
      // صالحًا بقينا عليه بعد فشل النداء.
      if (out.accepted && out.sell && out.payload) {
        return json({ success: true, valid: true, ...detailOf(out.payload) });
      }

      return json({ valid: false, error: messageFor(out.reason, out.transport) });
    },
  },

  'license/start-trial': {
    method: 'POST',
    async run(ctx, request) {
      const l = licenceOf(ctx);
      if (!l) return licenceMissing();
      // ترخيص مدفوع صالح يمنع التجربة عندهم قبل فحص الرقم (db.js:2866).
      const gate = l.gate();
      if (gate.allow && gate.payload && !gate.payload.trial_ends_at) {
        return json({ success: false, error: 'يوجد ترخيص مفعّل بالفعل على هذا الجهاز.' });
      }
      const body = (await readBody(request)) || {};
      const contact = parseTrialPhone(body.phone);
      if (!contact.ok) {
        return json({ success: false, field: 'phone', error: contact.error });
      }

      const id = l.identity();
      const out = await l.client.startTrial({
        fingerprint: id.fingerprint,
        installId: id.installId,
        hardware: id.hardware,
      });

      if (out.accepted && out.sell && out.payload) {
        const endsAt = out.trialEndsAt || out.payload.trial_ends_at || out.payload.expires_at;
        return json({
          success: true,
          ...(out.reused === true ? { alreadyActive: true } : {}),
          daysRemaining: daysLeft(endsAt),
          expiryDate: dateOnly(endsAt),
        });
      }

      return json({ success: false, error: messageFor(out.reason, out.transport) });
    },
  },

  'license/trial-status': {
    method: 'GET',
    async run(ctx) {
      const l = licenceOf(ctx);
      if (!l) return licenceMissing();
      // الحمولة المحلية المتحقَّقة تحسم التجربة الجارية/المنتهية على
      // الوقت الفعّال — نفس ما تحكم به البوابة — والخادم يُسأل فقط
      // حين لا حمولة تجربة عندنا (هل استُخدمت على جهاز آخر؟).
      const gate = l.gate();
      if (gate.payload && gate.payload.trial_ends_at) {
        return json(trialStatusOf(gate, null));
      }
      const st = await l.client.trialStatus({ fingerprint: l.identity().fingerprint });
      return json(trialStatusOf(gate, st));
    },
  },

  // GET license/addons — db.js:2942 · قبل الدخول، وبلا مدير ترخيص [].
  'license/addons': {
    method: 'GET',
    async run(ctx) {
      const l = licenceOf(ctx);
      return json({ addons: l ? addonsOf(l.gate()) : [] });
    },
  },

  // GET license/transfer-info — db.js:2466 · شاشة نقل التفعيل تسأله
  // عند الفتح. من الحمولة الموقَّعة المحفوظة وبصمة هذا الجهاز وحدهما.
  'license/transfer-info': {
    method: 'GET',
    async run(ctx) {
      const l = licenceOf(ctx);
      if (!l) return licenceMissing();
      return json(transferInfoOf(l.gate(), l.identity().fingerprint));
    },
  },

  // GET license/check-user-limit — db.js:2948 · حدّ الحمولة الصالحة
  // مقابل المستخدمين النشطين، و`currentUsers` دائمًا في الرد.
  'license/check-user-limit': {
    method: 'GET',
    async run(ctx) {
      const l = licenceOf(ctx);
      if (!l) return licenceMissing();
      const currentUsers = ctx.auth.activeUserCount();
      return json({ ...checkUserLimitOf(l.gate(), currentUsers), currentUsers });
    },
  },

  // POST license/transfer — db.js:2485 عندهم ينقل عبر خادم الشركة
  // الأم. تيمو لا يملك نقل مقعد من جهة المُصدِر بعد: الرد فشل صريح
  // بشكلهم `{success:false,error}` تعرضه شاشة النقل، لا نجاح مخترع
  // ولا 501 يقرأه الزرّ عطل شبكة. إعادة الربط عبر دعم تيمو.
  'license/transfer': {
    method: 'POST',
    async run(ctx) {
      const l = licenceOf(ctx);
      if (!l) return licenceMissing();
      return json({
        success: false,
        code: 'TRANSFER_NOT_AVAILABLE',
        error: 'نقل التفعيل من داخل التطبيق غير متاح بعد. كلّم دعم تيمو لإعادة ربط الترخيص بهذا الجهاز.',
      });
    },
  },

  // ══════════════════════════════════════════════════════════════════
  // حالة الخدمات المحلية — الجزء المحلي من مسارات تبدو خارجية.
  //
  // `wa-status`: عميل واتساب غائب، فالحالة `disconnected` صادقة مع
  // إعدادات/طابور الجهاز (backend/wa-status.js). `api/sync/check`:
  // فحص طوابع LAN محلي (backend/sync-check.js). `update-status`: شكل
  // الأوفلاين عندهم بلا ادّعاء تحديث. `api/network/current-config`:
  // قراءة إعداد الشبكة من البيئة كما `config.js:182` عندهم.
  // ══════════════════════════════════════════════════════════════════
  // GET /wa-campaigns — حملات واتساب المحلية (الإرسال خارجي محجوب)
  'wa-campaigns': {
    method: 'GET',
    async run(ctx) { return json(ctx.debtors.campaignsList()); },
  },

  'wa-status': {
    method: 'GET',
    async run(ctx) {
      try {
        return json(waStatus(ctx.app.db));
      } catch (error) {
        return fail('فشل جلب حالة واتساب: ' + error.message, 500);
      }
    },
  },
  'api/sync/check': {
    method: 'POST',
    async run(ctx, request) {
      try {
        const body = await readBody(request);
        return json(syncCheckOf(ctx).check(body));
      } catch (error) {
        return json({ hasUpdates: false, error: error.message });
      }
    },
  },
  'update-status': {
    method: 'GET',
    async run(ctx) { return json(updateStatusOf(ctx)); },
  },
  // أفعال المحدّث: مدير فقط، وجلسة مطلوبة (ليست في PUBLIC_METHOD).
  'update/check': {
    method: 'POST',
    async run(ctx) {
      const no = adminOnly(ctx); if (no) return no;
      if (!ctx.updater) return fail('المحدّث غير مهيأ', 503);
      return json(await ctx.updater.check());
    },
  },
  'update/download': {
    method: 'POST',
    async run(ctx) {
      const no = adminOnly(ctx); if (no) return no;
      if (!ctx.updater) return fail('المحدّث غير مهيأ', 503);
      return json(await ctx.updater.download());
    },
  },
  'update/install': {
    method: 'POST',
    async run(ctx) {
      const no = adminOnly(ctx); if (no) return no;
      if (!ctx.updater) return fail('المحدّث غير مهيأ', 503);
      return json(await ctx.updater.install());
    },
  },
  'api/network/current-config': {
    method: 'GET',
    async run(ctx) {
      // الحالة الحقيقية من خدمة LAN (وضع الجهاز على القرص)، لا بيئة.
      const lan = lanOf(ctx);
      if (lan) {
        const { state } = lan.networkState();
        return json({
          mode: state.mode,
          port: state.port,
          serverIP: state.serverIP,
          serverPort: state.serverPort,
          clientMode: state.mode === 'client',
          isNetworkMode: state.mode !== 'standalone',
          hostRunning: state.hostRunning,
          paired: state.paired,
        });
      }
      return json({
        mode: process.env.ELOS_SERVER_MODE || 'local',
        port: parseInt(process.env.ELOS_SERVER_PORT, 10) || 48572,
        serverIP: process.env.ELOS_SERVER_IP || null,
        clientMode: process.env.ELOS_CLIENT_MODE === 'true',
        isNetworkMode: process.env.ELOS_SERVER_MODE === 'network',
      });
    },
  },
  // `api/network/local-ips` (الأصل db.js:3310-3333): تعداد محلي خالص
  // بـ`os.networkInterfaces()` — كل IPv4 غير داخلي بأي نطاق (LAN/VPN/
  // link-local/عام)، بترتيب نظام التشغيل، بلا netmask وبلا تصفية RFC1918
  // (لا يُعاد استخدام `privateAddresses()` في net/server.js: تصفيتها
  // وفرزها يغيّران هدف QR الاقتران على جهاز متعدد الواجهات). الرد
  // `{ips:[{name,address}]}` بلا حقل success كما الأصل حرفيًا.
  //
  // انحراف أمني متعمّد عن حارس الـloopback عندهم: الأصل يقصد حصر كشف
  // الطوبولوجيا بالجهاز نفسه (`isLoopbackRequest` وإلا 403)، لكن فحصه
  // ميّت على مسار HTTP — كائن الطلب يُبنى بلا `socket` فيكون العنوان
  // فارغًا، والفارغ مسموح صراحةً، فأي متصل LAN بجهاز server يقرأ
  // واجهاته. لا نكرّر الثغرة: هنا لا مستمع HTTP على loopback أصلًا،
  // والمسار يُخدم عبر `elos-db://` محليًا فقط (عام بـGET في
  // PUBLIC_METHOD لاكتشاف ما قبل الدخول كما PRE_GATE عندهم)، ومدرج في
  // HOST_ONLY (net/pairing.js) فلا يصل إليه جهاز فرعي مقترن عبر LAN.
  // النية محفوظة، والفحص الميّت لا يُنسخ.
  'api/network/local-ips': {
    method: 'GET',
    async run() {
      try {
        const interfaces = os.networkInterfaces();
        const ips = [];
        for (const name of Object.keys(interfaces)) {
          for (const iface of interfaces[name]) {
            if (iface.family === 'IPv4' && !iface.internal) {
              ips.push({ name, address: iface.address });
            }
          }
        }
        return json({ ips });
      } catch (error) {
        return fail(error.message, 500);
      }
    },
  },

  // ══════════════════════════════════════════════════════════════════
  // الشبكة المحلية — مسارات الشاشات (settings/network-setup/license).
  // التنفيذ في src/net/service.js؛ هنا نقل وشكل وحرّاس فقط.
  // الإدارة (قائمة/PIN/حظر/إزالة) للمدير، وHOST_ONLY على LAN.
  // ══════════════════════════════════════════════════════════════════
  'api/network/ping': {
    method: 'GET',
    async run(ctx, _request, url) {
      const lan = lanOf(ctx); if (!lan) return lanMissing();
      const target = lanTarget(url);
      if (target) {
        const out = await lan.testConnection(target);
        return json(out, out.success ? 200 : 502);
      }
      return json(lan.pingLocal());
    },
  },
  'api/network/client-info': {
    method: 'GET',
    async run(ctx, _request, url) {
      const lan = lanOf(ctx); if (!lan) return lanMissing();
      const target = lanTarget(url);
      if (target) {
        const out = await lan.fetchClientInfo(target);
        return json(out, out.success ? 200 : 502);
      }
      return json(lan.clientInfoLocal());
    },
  },
  'api/network/connected-clients': {
    method: 'GET',
    async run(ctx) {
      const no = adminOnly(ctx); if (no) return no;
      const lan = lanOf(ctx); if (!lan) return lanMissing();
      return json(lan.connectedClients());
    },
  },
  'api/network/pairing-pin': {
    method: 'GET',
    async run(ctx) {
      const no = adminOnly(ctx); if (no) return no;
      const lan = lanOf(ctx); if (!lan) return lanMissing();
      const out = lan.pairingPin();
      return json(out, out.success ? 200 : 409);
    },
  },
  'api/network/pairing-pin/regenerate': {
    method: 'POST',
    async run(ctx) {
      const no = adminOnly(ctx); if (no) return no;
      const lan = lanOf(ctx); if (!lan) return lanMissing();
      const out = lan.pairingPin({ regenerate: true });
      return json(out, out.success ? 200 : 409);
    },
  },
  'api/network/rename-client': {
    method: 'POST',
    async run(ctx, request) {
      const no = adminOnly(ctx); if (no) return no;
      const lan = lanOf(ctx); if (!lan) return lanMissing();
      const body = await readBody(request);
      const out = lan.clientAction('rename', body, ctx.session && ctx.session.username);
      return json(out, out.success ? 200 : 400);
    },
  },
  'api/network/block-client': {
    method: 'POST',
    async run(ctx, request) {
      const no = adminOnly(ctx); if (no) return no;
      const lan = lanOf(ctx); if (!lan) return lanMissing();
      const body = await readBody(request);
      const out = lan.clientAction('block', body, ctx.session && ctx.session.username);
      return json(out, out.success ? 200 : 400);
    },
  },
  'api/network/remove-client': {
    method: 'POST',
    async run(ctx, request) {
      const no = adminOnly(ctx); if (no) return no;
      const lan = lanOf(ctx); if (!lan) return lanMissing();
      const body = await readBody(request);
      const out = lan.clientAction('remove', body, ctx.session && ctx.session.username);
      return json(out, out.success ? 200 : 400);
    },
  },
  'api/network/discover': {
    method: 'GET',
    async run(ctx) {
      const lan = lanOf(ctx); if (!lan) return lanMissing();
      return json(await lan.discover());
    },
  },
  'api/network/test-connection': {
    method: 'GET',
    async run(ctx, _request, url) {
      const lan = lanOf(ctx); if (!lan) return lanMissing();
      const target = lanTarget(url);
      if (!target) return json({ success: false, error: 'الرجاء إدخال عنوان السيرفر' }, 400);
      const out = await lan.testConnection(target);
      return json(out, out.success ? 200 : 502);
    },
  },
  'api/network/register-client': {
    method: 'POST',
    async run(ctx, request, url) {
      const lan = lanOf(ctx); if (!lan) return lanMissing();
      const body = await readBody(request);
      const target = lanTarget(url) || {};
      const out = await lan.registerClient({
        ip: body.serverIP || body.ip || target.ip,
        port: body.serverPort || body.port || target.port,
        pin: body.pin,
        clientName: body.clientName || body.name,
      });
      return json(out, out.success ? 200 : 400);
    },
  },
  'api/network/client-heartbeat': {
    method: 'POST',
    async run(ctx) {
      const lan = lanOf(ctx); if (!lan) return lanMissing();
      return json({ success: true, timestamp: new Date().toISOString() });
    },
  },

  // POST api/network/configure — db.js:3362: مهجور عندهم أنفسهم، يردّ
  // بلا أي كتابة لأن الإعداد يمرّ عبر IPC/main. نفس الرد حرفًا هنا:
  // لا حفظ مخترع ولا 501، و`NetworkDiscovery.saveConfig` في شجرتهم
  // يقرأ فشلًا صريحًا بدل وهم نجاح.
  'api/network/configure': {
    method: 'POST',
    async run() {
      return json({
        success: false,
        deprecated: true,
        error: 'هذا المسار لم يعد مستخدماً. يتم حفظ إعدادات الشبكة عبر التطبيق مباشرة.',
      });
    },
  },

  // ── أقفال السجلات api/lock/* — db.js:3611-3695 ──────────────────
  // المنطق في backend/local.js (عقد A)؛ هنا الحراس والشكل فقط، بنفس
  // تقسيمهم: acquire/release بجلسة، check بلا جلسة، list للمدير.
  // عامة بأفعالها في PUBLIC_METHOD كما PRE_GATE عندهم، والجلسة تُقرأ
  // رغم ذلك (انظر بوابة الجلسة) فيحسمها المعالج برسائلهم.
  'api/lock/acquire': {
    method: 'POST',
    async run(ctx, request) {
      if (!ctx.session) return fail('غير مصرح', 401);
      const p = await readBody(request);
      const resourceType = p.resourceType || p.type;
      const resourceId = p.resourceId || p.id;
      if (!resourceType || !resourceId) return fail('نوع المورد ومعرفه مطلوبان', 400);
      return json(localBackendOf(ctx).locks.acquire({
        resourceType, resourceId,
        session: {
          sessionId: request.headers.get('x-session-id'),
          userId: ctx.session.userId,
          username: ctx.session.username,
          role: ctx.session.role,
        },
      }));
    },
  },
  'api/lock/release': {
    method: 'POST',
    async run(ctx, request) {
      if (!ctx.session) return fail('غير مصرح', 401);
      const p = await readBody(request);
      const resourceType = p.resourceType || p.type;
      const resourceId = p.resourceId || p.id;
      if (!resourceType || !resourceId) return fail('نوع المورد ومعرفه مطلوبان', 400);
      return json(localBackendOf(ctx).locks.release({
        resourceType, resourceId,
        session: {
          sessionId: request.headers.get('x-session-id'),
          userId: ctx.session.userId,
          username: ctx.session.username,
          role: ctx.session.role,
        },
      }));
    },
  },
  'api/lock/check': {
    method: 'GET',
    async run(ctx, _request, url) {
      const resourceType = url.searchParams.get('type');
      const resourceId = url.searchParams.get('id');
      if (!resourceType || !resourceId) return fail('نوع المورد ومعرفه مطلوبان', 400);
      return json(localBackendOf(ctx).locks.check({ resourceType, resourceId }));
    },
  },
  'api/lock/list': {
    method: 'GET',
    async run(ctx) {
      if (!ctx.session || String(ctx.session.role) !== 'admin') {
        return fail('غير مصرح - للمسؤولين فقط', 403);
      }
      return json(localBackendOf(ctx).locks.list({
        session: {
          userId: ctx.session.userId,
          username: ctx.session.username,
          role: ctx.session.role,
        },
      }));
    },
  },

  // ══════════════════════════════════════════════════════════════════
  // المرحلة 19 — S1: النسخة الاحتياطية.
  //
  // بيانات التاجر كانت بلا نسخة في أي مكان: `create-backup` غير مسجَّل،
  // و`restore/*` مسارات ملفات لا استرجاع، والسحابة محجوبة على خدمتهم.
  // هنا: ملف واحد يختاره التاجر، ترويسته تحمل بصمة كل جدول، واسترجاع
  // يرفض الملف المقطوع **قبل** أن يكتب حرفًا واحدًا.
  // ══════════════════════════════════════════════════════════════════

  // POST /create-backup — settings.js:1326 · `{customPath}` → `{success, file, pathForDisplay}`
  'create-backup': {
    method: 'POST',
    async run(ctx, request) {
      const no = backupGuard(ctx); if (no) return no;
      const body = await readBody(request);
      const dataDir = path.dirname(path.dirname(ctx.app.dbPath));
      const dir = path.join(dataDir, 'backups');

      // customPath نصّي فقط (الأصل يتجاهل غير النصّي)؛ النسبي يُحسم داخل
      // مجلد البيانات لا مجلد عمل العملية.
      let wanted = body && typeof body.customPath === 'string' ? body.customPath.trim() : '';
      if (wanted && !path.isAbsolute(wanted)) wanted = path.join(dataDir, wanted);
      if (wanted) {
        // وجهة النسخة ملف .temo جديد — لا كتابة فوق قاعدة حيّة أو هوية
        // جهاز أو أي ملف داخل مجلد القاعدة، مهما طلب العميل.
        const resolved = path.resolve(wanted);
        const live = [ctx.app.dbPath, ctx.app.metaPath, path.join(dataDir, 'device.json'),
          `${ctx.app.dbPath}-wal`, `${ctx.app.dbPath}-shm`]
          .filter(Boolean).map((p) => path.resolve(p));
        if (!/\.temo$/i.test(resolved) || live.includes(resolved)) {
          return json({ success: false, error: 'مسار النسخة يجب أن يكون ملف .temo لا يطابق ملفات البيانات الحيّة' });
        }
        wanted = resolved;
      }
      let dest = wanted;
      if (!dest) {
        dest = path.join(dir, backupArchive.dailyName());
        // اسم الثانية الواحدة يتصادم (نسختان متتاليتان/متزامنتان): لاحقة
        // ترتيبية بدل فشل — ولا كتابة فوق نسخة موجودة أبدًا.
        for (let i = 2; fs.existsSync(dest); i += 1) {
          dest = path.join(dir, backupArchive.dailyName().replace(/\.temo$/, `-${i}.temo`));
        }
      }

      let result;
      try {
        result = backupArchive.writeArchive({
          db: ctx.app.db,
          destPath: dest,
          dataDir,
          appVersion: APP_VERSION,
        });
      } catch (err) {
        try {
          ctx.app.db.prepare('INSERT INTO audit_log(action, details, user_id) VALUES (?, ?, ?)')
            .run('BACKUP_FAILED', JSON.stringify({ type: 'manual', error: String(err.message || err).split(dest).join(path.basename(dest)) }),
              ctx.session ? ctx.session.userId : null);
        } catch (_e) { /* السجل لا يغيّر الرد */ }
        const clean = String(err.message || err)
          .replace(/[^\s]*\.snapshot-[^\s]*/g, '<snapshot>')
          .split(dest).join(path.basename(dest));
        return json({ success: false, error: clean });
      }

      // سجل النسخ — ملف JSON بجوار الملفات، لا جدول جديد في القاعدة.
      try {
        backupArchive.appendIndex(dir, {
          file: result.path,
          date: new Date().toISOString(),
          bytes: result.bytes,
          sha256: result.sha256,
          user: ctx.session ? ctx.session.username || null : null,
        });
      } catch (_err) { /* السجل ليس شرطًا لصلاحية النسخة */ }
      try {
        ctx.app.db.prepare('INSERT INTO audit_log(action, details, user_id) VALUES (?, ?, ?)')
          .run('BACKUP_CREATED', JSON.stringify({ type: 'manual', file: result.path }),
            ctx.session ? ctx.session.userId : null);
      } catch (_e) { /* السجل لا يغيّر الرد */ }

      return json({
        success: true,
        file: result.path,
        pathForDisplay: result.path,
      });
    },
  },

  // GET /backup-history — settings.js:1385 · `{success, history:[{date,username,file}]}`
  'backup-history': {
    method: 'GET',
    async run(ctx) {
      const no = backupGuard(ctx); if (no) return no;
      // المصدر audit_log كما الأصل (db.js:3867): آخر 20 BACKUP_CREATED.
      const rows = ctx.app.db.prepare(`
        SELECT a.details, a.created_at, u.username
        FROM audit_log a
        LEFT JOIN users u ON u.id = a.user_id
        WHERE a.action = 'BACKUP_CREATED'
        ORDER BY a.created_at DESC, a.id DESC
        LIMIT 20
      `).all();
      const history = rows.map((r) => {
        let details = {};
        try { details = JSON.parse(r.details || '{}'); } catch (_e) { details = {}; }
        return { date: r.created_at, username: r.username || 'نظام', file: details.file || '' };
      });
      return json({ success: true, history });
    },
  },

  // ══════════════════════════════════════════════════════════════════
  // 👥 الموظفون — db.js:21204-23120. الشريحة في `src/backend/employees.js`
  // والمساعدات في `src/backend/lateness.js`. هذا الملف جسر: يقرأ الطلب،
  // يمرّر الفاعل من الجلسة، ويعيد الشكل الذي تتوقعه الشاشة حرفًا.
  // ══════════════════════════════════════════════════════════════════

  /** GET /employees-basic — db.js:21204 · أسماء النشطين لمودال سلفة الدرج. */
  'employees-basic': {
    method: '*',
    async run(ctx, _request, url) { return employeeJson(() => ctx.employees.basic(url)); },
  },

  /** employees — db.js:21248 بلا فحص فعل: أي طريقة ترجع القائمة/التفصيل. */
  'employees': {
    method: '*',
    async run(ctx, request, url) { return json(ctx.employees.list(url)); },
  },

  /** GET /employee-statement — db.js:21250 · كاش خارج ومستحق، لا رقم واحد. */
  'employee-statement': {
    method: 'GET',
    async run(ctx, request, url) { return employeeJson(() => ctx.employees.statement(url)); },
  },

  /** GET /employee-salaries — db.js:21383 · `?page=` يُرقّم، وإلا مصفوفة. */
  'employee-salaries': {
    method: '*',
    async run(ctx, request, url) { return employeeJson(() => ctx.employees.salaries(url)); },
  },

  /** GET /employee-salary-deductions — db.js:21740 · خصومات مسمّاة على راتب. */
  'employee-salary-deductions': {
    method: 'GET',
    async run(ctx, request, url) { return employeeJson(() => ctx.employees.salaryDeductions(url)); },
  },

  /** GET /employee-attendance — db.js:21813 · `include_sessions=true` يضمّ الفترات. */
  'employee-attendance': {
    method: '*',
    async run(ctx, request, url) { return employeeJson(() => ctx.employees.attendance(url)); },
  },

  /** GET /employees-stats — db.js:22028 · الالتزام الشهري + انحراف الرواتب عن الخزينة. */
  'employees-stats': {
    method: '*',
    async run(ctx, request, url) { return employeeJson(() => ctx.employees.stats(url)); },
  },

  /** GET /employee-advances — db.js:22107. */
  'employee-advances': {
    method: '*', // db.js:22146 no method check; authz derives action
    async run(ctx, request, url) { return json(ctx.employees.advances(url)); },
  },

  /** GET /employee-availability — db.js:22137 · كاب المسحوبات. */
  'employee-availability': {
    method: 'GET',
    async run(ctx, request, url) { return employeeJson(() => ctx.employees.availabilityRoute(url)); },
  },

  /** GET /employee-deductions — db.js:22367 · `available=1` = معلّق وغير محجوز. */
  'employee-deductions': {
    method: '*',
    async run(ctx, request, url) {
      if (request.method === 'POST') return fail('Route not found: employee-deductions', 404);
      return employeeJson(() => ctx.employees.deductions(url));
    },
  },

  /** GET /employee-bonuses — db.js:22425. */
  'employee-bonuses': {
    method: '*',
    async run(ctx, request, url) {
      if (request.method === 'POST') return fail('Route not found: employee-bonuses', 404);
      return employeeJson(() => ctx.employees.bonuses(url));
    },
  },

  /** GET /employee-vacations — db.js:22485. */
  'employee-vacations': {
    method: '*',
    async run(ctx, request, url) { return employeeJson(() => ctx.employees.vacations(url)); },
  },

  /** GET /employee-day-summary — db.js:22815 · تذاكر اليوم وعمولة كل تذكرة. */
  'employee-day-summary': {
    method: 'GET',
    async run(ctx, request, url) { return employeeJson(() => ctx.employees.daySummary(url)); },
  },

  /** GET /employee-sales-summary — db.js:22900 · التارجت والمبيعات. */
  'employee-sales-summary': {
    method: 'GET',
    async run(ctx, request, url) { return employeeJson(() => ctx.employees.salesSummary(url)); },
  },

  /** POST /employee-add — db.js:22988. */
  'employee-add': {
    method: 'POST',
    async run(ctx, request) {
      return employeeJsonAsync(async () => ctx.employees.add(await readBody(request), actorOf(ctx)));
    },
  },

  /** POST /employee-salary-add — db.js:21417 · تداخل الفترات = 409 بكود تأكيد. */
  'employee-salary-add': {
    method: 'POST',
    async run(ctx, request) {
      const p = await readBody(request);
      return employeeJson(() => ctx.employees.salaryAdd(p, actorOf(ctx)));
    },
  },

  /** POST /employee-salary-deduction-add — db.js:21750. */
  'employee-salary-deduction-add': {
    method: 'POST',
    async run(ctx, request) {
      const p = await readBody(request);
      return employeeJson(() => ctx.employees.salaryDeductionAdd(p, actorOf(ctx)));
    },
  },

  /** POST /employee-clock — db.js:21867 · حضور/انصراف بتوقيت جهاز السيرفر. */
  'employee-clock': {
    method: 'POST',
    async run(ctx, request) {
      const p = await readBody(request);
      return employeeJson(() => ctx.employees.clock(p, actorOf(ctx)));
    },
  },

  /** POST /employee-attendance-add — db.js:21903. */
  'employee-attendance-add': {
    method: 'POST',
    async run(ctx, request) {
      const p = await readBody(request);
      return employeeJson(() => ctx.employees.attendanceAdd(p, actorOf(ctx)));
    },
  },

  /** GET /attendance-sessions — db.js:21991 · فترات الحضور (عميل خارجي). */
  'attendance-sessions': {
    method: 'GET',
    async run(ctx, request, url) { return employeeJson(() => ctx.employees.attendanceSessions(url)); },
  },

  /** POST /attendance-session-add — db.js:22006. */
  'attendance-session-add': {
    method: 'POST',
    async run(ctx, request) {
      const p = await readBody(request);
      return employeeJson(() => ctx.employees.attendanceSessionAdd(p));
    },
  },

  /** POST /user-shift/open — db.js:19670 · شفت مستخدم (عميل خارجي). */
  'user-shift/open': {
    method: 'POST',
    async run(ctx, request) {
      const p = await readBody(request);
      try {
        return json(ctx.shiftClose.openUserShift(p, ctx.session));
      } catch (e) {
        if (e && e.name === 'ShiftCloseError') return json({ error: e.message }, e.status);
        throw e;
      }
    },
  },

  /** GET /user-shift/current — db.js:19706. */
  'user-shift/current': {
    method: 'GET',
    async run(ctx) {
      try {
        return json(ctx.shiftClose.currentUserShift(ctx.session));
      } catch (e) {
        if (e && e.name === 'ShiftCloseError') return json({ error: e.message }, e.status);
        throw e;
      }
    },
  },

  /** GET /user-shift/ledger — db.js:19742. */
  'user-shift/ledger': {
    method: 'GET',
    async run(ctx) {
      try {
        return json(ctx.shiftClose.userShiftLedger(ctx.session));
      } catch (e) {
        if (e && e.name === 'ShiftCloseError') return json({ error: e.message }, e.status);
        throw e;
      }
    },
  },

  /** POST /employee-advance-add — db.js:22146 · `active` = صرف فوري بكاب. */
  'employee-advance-add': {
    method: 'POST',
    async run(ctx, request) {
      const p = await readBody(request);
      return advanceJson(() => ctx.employees.advanceAdd(p, actorOf(ctx)));
    },
  },

  /** POST /drawer-employee-advance — db.js:22220 · من درج الكاش إلى `cash_ledger`. */
  'drawer-employee-advance': {
    method: 'POST',
    async run(ctx, request) {
      const p = await readBody(request);
      return advanceJson(() => ctx.employees.drawerAdvance(p, actorOf(ctx)));
    },
  },

  /** POST /employee-deduction-add — db.js:22383. */
  'employee-deduction-add': {
    method: 'POST',
    async run(ctx, request) {
      const p = await readBody(request);
      return employeeJson(() => ctx.employees.deductionAdd(p, actorOf(ctx)));
    },
  },

  /** POST /employee-bonus-add — db.js:22441. */
  'employee-bonus-add': {
    method: 'POST',
    async run(ctx, request) {
      const p = await readBody(request);
      return employeeJson(() => ctx.employees.bonusAdd(p, actorOf(ctx)));
    },
  },

  /** POST /employee-deductions-apply — db.js:22469. */
  'employee-deductions-apply': {
    method: 'POST',
    async run(ctx, request) {
      const p = await readBody(request);
      return json(ctx.employees.deductionsApply(p));
    },
  },

  /** POST /employee-vacation-add — db.js:22506. */
  'employee-vacation-add': {
    method: 'POST',
    async run(ctx, request) {
      return employeeJsonAsync(async () => ctx.employees.vacationAdd(await readBody(request)));
    },
  },

  // ══════════════════════════════════════════════════════════════════
  // 🛠️ الصيانة — db.js:33664-39234. الشريحة في `src/backend/repairs.js`.
  // ══════════════════════════════════════════════════════════════════

  /** GET /repairs/stats — db.js:33664 · تحصيلات وإيراد الشفت. */
  'repairs/stats': {
    method: 'GET',
    async run(ctx) { return json(ctx.repairs.stats()); },
  },

  /** GET /repairs/shift-details — db.js:33731 · تفاصيل الشفت الحالي. */
  'repairs/shift-details': {
    method: 'GET',
    async run(ctx) { return json(ctx.repairs.shiftDetails(actorOf(ctx))); },
  },

  /** GET /repairs/summary — db.js:34134 · ملخّص لوحة الصيانة. */
  'repairs/summary': {
    method: 'GET',
    async run(ctx, _request, url) { return json(ctx.repairs.summary(url)); },
  },

  /** GET /repairs/day-report — db.js:34306 · تقرير الصيانة اليومي. */
  'repairs/day-report': {
    method: 'GET',
    async run(ctx, _request, url) { return json(ctx.repairs.dayReport(url)); },
  },

  /** GET /repairs-customer-suggest — db.js:35067. */
  'repairs-customer-suggest': {
    method: 'GET',
    async run(ctx, _request, url) { return json(ctx.repairs.customerSuggest(url)); },
  },

  /** GET /repairs-warranty-check — db.js:35857. */
  'repairs-warranty-check': {
    method: 'GET',
    async run(ctx, _request, url) { return json(ctx.repairs.warrantyCheck(url)); },
  },

  /** GET /repairs/invoice-number — db.js:37494. */
  'repairs/invoice-number': {
    method: 'GET',
    async run(ctx) { return json(ctx.repairs.invoiceNumber()); },
  },

  /** GET /repairs/invoices — db.js:37698. */
  'repairs/invoices': {
    method: 'GET',
    async run(ctx, _request, url) { return json(ctx.repairs.invoices(url)); },
  },

  /** GET /repairs/shift/preview — db.js:37788. */
  'repairs/shift/preview': {
    method: 'GET',
    async run(ctx, _request, url) { return json(ctx.repairs.shiftPreview(url)); },
  },

  /** GET /repairs/shift/closings — db.js:37921. */
  'repairs/shift/closings': {
    method: 'GET',
    async run(ctx, _request, url) { return json(ctx.repairs.shiftClosings(url)); },
  },

  /** GET /repairs/shift-cash — db.js:38034. */
  'repairs/shift-cash': {
    method: 'GET',
    async run(ctx) { return json(ctx.repairs.shiftCash()); },
  },

  /** GET /repairs/shift-suppliers — db.js:38135. */
  'repairs/shift-suppliers': {
    method: 'GET',
    async run(ctx) { return json(ctx.repairs.shiftSuppliers()); },
  },

  /** GET /repairs/pending-commissions — db.js:38191. */
  'repairs/pending-commissions': {
    method: 'GET',
    async run(ctx) { return json(ctx.repairs.pendingCommissions()); },
  },

  /** GET /repairs/close-day — db.js:38275 · معاينة التقفيل. */
  'repairs/close-day': {
    method: 'GET',
    async run(ctx) { return json(ctx.repairs.closeDayPreview(actorOf(ctx))); },
  },

  /** GET /repair-day-closings — db.js:39212. */
  'repair-day-closings': {
    method: 'GET',
    async run(ctx, _request, url) { return json(ctx.repairs.dayClosings(url)); },
  },

  // ══════════════════════════════════════════════════════════════════
  // 📋 الجرد — db.js:41777 · 41862. الشريحة في `src/backend/stocktakes.js`
  // والمنطق المشترك (الكمية الحية والعدّ) في `src/backend/stocktake-live.js`.
  // ══════════════════════════════════════════════════════════════════

  /** GET /stocktakes — db.js:41777 · قائمة الجلسات مع اسم المخزن. */
  'stocktakes': {
    method: 'GET',
    async run(ctx, request, url) { return json(ctx.stocktakes.list(url)); },
  },

  /** POST /stocktakes — db.js:41862 · إنشاء جرد (مدير) — في ROUTES_METHOD لأن
   *  `stocktakes` مسجَّل بفعل GET. */

  // ══════════════════════════════════════════════════════════════════
  // 🧾 عمليات المبيعات — db.js:5112 · 19492. الشريحة في `src/backend/sales-ops.js`
  // ══════════════════════════════════════════════════════════════════

  /** GET /check-wallet-balance — db.js:5112 · رصيد محفظة بفرع الجهاز (+ user_id اختياري). */
  'check-wallet-balance': {
    method: 'GET',
    async run(ctx, _request, url) { return json(ctx.salesOps.checkWalletBalance(url)); },
  },

  // GET /check-cash-balance — db.js:5164 · كفاية درج محفظة لمبلغ
  'check-cash-balance': {
    method: 'GET',
    async run(ctx, _request, url) { return json(ctx.salesOps.checkCashBalance(url)); },
  },

  // GET /drawer-guard-balance — db.js:32204 · درج + خزنة نفس المحفظة
  'drawer-guard-balance': {
    method: 'GET',
    async run(ctx, _request, url) { return json(ctx.salesOps.drawerGuardBalance(url)); },
  },

  // GET /wallet-balance — db.js:32224 · صافي دفتر اليوم لمحفظة
  'wallet-balance': {
    method: 'GET',
    async run(ctx, _request, url) { return json(ctx.salesOps.walletBalanceToday(url)); },
  },

  // GET /summary — db.js:4543 · مخزون/خزنة/إكسسوارات (dashboard/read)
  'summary': {
    method: '*',
    async run(ctx) { return json(ctx.salesOps.summary()); },
  },

  // GET /session — db.js:4421 · جلسة الطالب نفسه (لا قائمة الجلسات)
  'session': {
    method: 'GET',
    async run(ctx) {
      if (!ctx.session) return fail('غير مصرح', 401);
      return json({
        user: {
          id: ctx.session.userId,
          username: ctx.session.username,
          displayName: ctx.session.displayName,
          role: ctx.session.role,
        },
        loginTime: ctx.session.createdAt,
        lastActivity: ctx.session.lastSeenAt,
      });
    },
  },

  /** GET /client-returnable-items — 4.3.1 db.js:8154 · مرتجع مجمّع، قراءة بس (sales/read). */
  'client-returnable-items': {
    method: 'GET',
    async run(ctx, _request, url) {
      try {
        return json(ctx.salesOps.clientReturnableItems(url));
      } catch (e) {
        // شكل خطأ الأصل حرفًا: {error} + حالة (400 معرّف غلط · 404 عميل مجهول).
        if (e instanceof BackendError) {
          return fail(e.message, /NOT_FOUND/.test(e.code) ? 404 : 400);
        }
        throw e;
      }
    },
  },

  /** GET /cash-in-shop — db.js:19492 · الكاش في المحل = خزنة + درج بعد آخر تقفيلة. */
  'cash-in-shop': {
    method: 'GET',
    async run(ctx, _request, url) { return json(ctx.views.cashInShopView(url)); },
  },

  /** GET /technician-commissions — db.js:22762 · عمولات الفنيين بفلاترها ومجاميعها. */
  'technician-commissions': {
    method: 'GET',
    async run(ctx, _request, url) { return json(ctx.salesOps.technicianCommissions(url)); },
  },

  /** GET /sales-commissions — db.js:22879 · عمولات البائعين + صنف كل صف. */
  'sales-commissions': {
    method: 'GET',
    async run(ctx, _request, url) { return json(ctx.salesOps.salesCommissions(url)); },
  },
  // ══════════════════════════════════════════════════════════════════
  // 📊 تقارير التشغيل — db.js:6726 · 7242. الشريحة في `src/backend/reports-ops.js`
  // ══════════════════════════════════════════════════════════════════

  /** GET /reports-pricing-margin — db.js:7242 · هامش التجزئة والجملة بالنوع. */
  'reports-pricing-margin': {
    method: 'GET',
    async run(ctx, _request, url) { return json(ctx.reportsOps.pricingMargin(url)); },
  },

  /** GET /item-purchases-stats — db.js:6726 · تلخيص التوريدات (سريع + فواتير + مرتجعات). */
  'item-purchases-stats': {
    method: 'GET',
    async run(ctx, _request, url) { return json(ctx.reportsOps.itemPurchasesStats(url)); },
  },

  // ══════════════════════════════════════════════════════════════════
  // 📊 سجل الصنف والفواتير — db.js:6861 · 7949. الشريحة في `src/backend/sales-ledger.js`
  // ══════════════════════════════════════════════════════════════════

  /** GET /item-ledger — db.js:6861 · سجل الصنف (أجهزة/إكسسوارات/قطع × مبيعات/مشتريات). */
  'item-ledger': {
    method: 'GET',
    async run(ctx, _request, url) {
      try {
        return json(ctx.salesLedger.itemLedger(url, ledgerActor(ctx)));
      } catch (e) {
        // خطأ صريح `{error}` بحالته — كما `err(msg, status)` في الأصل (400/501).
        if (e && e.httpStatus) return json({ error: e.message }, e.httpStatus);
        throw e;
      }
    },
  },

  /** GET /invoices — db.js:7949 · الفواتير المجمّعة (أجهزة · إكسسوارات · قطع غيار). */
  'invoices': {
    method: 'GET',
    async run(ctx, _request, url) { return json(ctx.salesLedger.invoices(url)); },
  },
  // بيانات تجريبية نوفمبر: حالة عامة، زرع على قاعدة فارغة فقط،
  // وإعادة ضبط للمدير وحده داخل المعالج (AUTHZ_SKIP).
  'demo/status': {
    method: 'GET',
    async run(ctx) { return demoJson(() => demoOf(ctx).status()); },
  },
  'demo/seed': {
    method: 'POST',
    async run(ctx, request) {
      const p = await readBody(request);
      return demoJson(() => demoOf(ctx).seed(p || {}, ctx.session || {}));
    },
  },
};

/**
 * مسار غير مسجَّل: 501 صريح، لا قيمة محايدة.
 *
 * كان هنا `neutral()`: مصفوفة فارغة لـGET و`{ok:true}` للكتابة. وكلتاهما
 * تُقرأ في الواجهة «نجاح»: قائمة أجهزة فارغة تعني «لا أجهزة»، و`ok:true`
 * بعد حظر جهاز تعني «تم الحظر». لم يكن أيٌّ منهما قد حدث. القيمة المحايدة
 * ليست جوابًا ناقصًا — هي جواب كاذب، وفرقها عن الخطأ أن الخطأ يُصلَح.
 *
 * الآن: 501 ومعها اسم المسار، فالشاشة تعرف أنها أمام ميزة غير موجودة لا
 * أمام صفر حقيقي.
 */
const notImplemented = (route) =>
  json({ error: `المسار غير منفّذ: ${route}`, code: 'NOT_IMPLEMENTED', route }, 501);

/**
 * أفعال إضافية على مسار مسجَّل. `ROUTES` مفتاحه المسار وفعله الافتراضي واحد،
 * وهذه الأفعال تُطابق أولًا بمفتاح `'METHOD route'`.
 *
 * `users` عندهم ثلاثة أفعال على نفس المسار: GET (قائمة) · POST (إنشاء) ·
 * PUT (`last_login`). ولا يجوز حشرها في `ROUTES` بمفتاح مختلف، لأن المفتاح
 * هو المسار في كل مكان آخر (العدّاد، الصلاحيات، خريطة المسارات).
 */
const ROUTES_METHOD = {
  // client-returnable-items GET فقط عندهم (4.3.1 db.js:8154) — غيرها يسقط
  // لآخر معالجهم فيردّ 404 `Route not found` لا 501.
  'POST client-returnable-items': {
    method: 'POST',
    async run() { return fail('Route not found: client-returnable-items', 404); },
  },
  'PUT client-returnable-items': {
    method: 'PUT',
    async run() { return fail('Route not found: client-returnable-items', 404); },
  },
  'DELETE client-returnable-items': {
    method: 'DELETE',
    async run() { return fail('Route not found: client-returnable-items', 404); },
  },
  'PATCH client-returnable-items': {
    method: 'PATCH',
    async run() { return fail('Route not found: client-returnable-items', 404); },
  },
  // purchase-returns بلا فحص طريقة عندهم (db.js:10140) — أي فعل يصل نفس
  // المعالج القرائي. البوابة المركزية تفرض purchases/read لأي فعل (بند
  // السجل يحمل الفعل صراحةً)، فلا كتابة ولا حذف فعلي هنا.
  'POST purchase-returns': {
    method: 'POST',
    async run(ctx, _request, url) { return json(ctx.views.purchaseReturns(url)); },
  },
  'PUT purchase-returns': {
    method: 'PUT',
    async run(ctx, _request, url) { return json(ctx.views.purchaseReturns(url)); },
  },
  'DELETE purchase-returns': {
    method: 'DELETE',
    async run(ctx, _request, url) { return json(ctx.views.purchaseReturns(url)); },
  },
  'PATCH purchase-returns': {
    method: 'PATCH',
    async run(ctx, _request, url) { return json(ctx.views.purchaseReturns(url)); },
  },
  // repair-parts-purchase-returns بلا فحص فعل عندهم (db.js:10272): أي فعل
  // يردّ القائمة نفسها. البوابة المركزية تفرض repairs بفعل الطلب أولًا
  // (DELETE يحتاج delete) فلا قدرة كتابة تُمنح من هنا.
  'POST repair-parts-purchase-returns': {
    method: 'POST',
    async run(ctx) { return json(ctx.views.repairPartsPurchaseReturns()); },
  },
  'PUT repair-parts-purchase-returns': {
    method: 'PUT',
    async run(ctx) { return json(ctx.views.repairPartsPurchaseReturns()); },
  },
  'DELETE repair-parts-purchase-returns': {
    method: 'DELETE',
    async run(ctx) { return json(ctx.views.repairPartsPurchaseReturns()); },
  },
  'PATCH repair-parts-purchase-returns': {
    method: 'PATCH',
    async run(ctx) { return json(ctx.views.repairPartsPurchaseReturns()); },
  },
  // POST /stocktakes — db.js:41862 · إنشاء جرد (مدير). هنا لا في `ROUTES` لأن
  // `stocktakes` مسجَّل بفعل GET (قائمة)، وهذا فعل ثانٍ على المسار نفسه.
  'POST stocktakes': {
    method: 'POST',
    async run(ctx, request, url) {
      const p = await readBody(request);
      return json(ctx.stocktakes.create(p, actorOf(ctx), url));
    },
  },
  // POST /branch-scope — db.js:16118 · ضبط نطاق العرض للجلسة.
  // المدير وحده: تغيير النطاق يغيّر ما يراه الجهاز، لا ما يملكه.
  'POST branch-scope': {
    method: 'POST',
    async run(ctx, request) {
      const no = adminOnly(ctx); if (no) return no;
      const p = await readBody(request);
      const applied = viewScope.set(p.scope, request.headers.get('x-session-id'));
      return json({ success: true, scope: applied });
    },
  },

  // POST /accessories — db.js:26277 · إضافة إكسسوار.
  //
  // هنا لا في `ROUTES`: `accessories` مسجَّل بفعل GET (قائمة)، وهذا فعلٌ
  // ثانٍ على المسار نفسه — وهو ما يحمله `ROUTES_METHOD` (`<method> <route>`).
  // تسجيله في `ROUTES` بمفتاح `'POST accessories'` كان يجعله مسارًا اسمه
  // «POST accessories» فلا يطابق شيئًا ويردّ 501.
  //
  // البوابة تضمن `accessories` بفعل `write` قبل الوصول (قاعدة البادئة
  // `accessories` في `authz.gen.json`) — نفس ما يفعله الأصل نصًّا:
  // `requirePermission(session, route, 'POST')` ← `accessories.write`.
  // الحقول والقواعد في `AccessoryBackend.create` لا هنا: هذا الملف جسر.
  // client-recent بلا فحص طريقة عندهم (db.js:13870) — POST/PUT/DELETE تصل نفس المعالج.
  'POST client-recent': {
    method: 'POST',
    async run(ctx, _request, url) { return json(ctx.clients.recent(Object.fromEntries(url.searchParams.entries()))); },
  },
  'PUT client-recent': {
    method: 'PUT',
    async run(ctx, _request, url) { return json(ctx.clients.recent(Object.fromEntries(url.searchParams.entries()))); },
  },
  'DELETE client-recent': {
    method: 'DELETE',
    async run(ctx, _request, url) { return json(ctx.clients.recent(Object.fromEntries(url.searchParams.entries()))); },
  },

  // POST /blacklist — db.js:23754 · 409 إن كان الـIMEI نشطًا في القائمة.
  // في `ROUTES_METHOD` لأن `blacklist` مسجَّل بفعل GET (قائمة).
  'POST blacklist': {
    method: 'POST',
    async run(ctx, request) {
      const p = await readBody(request);
      return json(ctx.guard.add(p, {
        userId: ctx.session ? ctx.session.userId : null,
        username: ctx.session ? ctx.session.username : null,
      }));
    },
  },

  // POST /repair-parts — db.js:39559 · إضافة قطعة صيانة.
  // في `ROUTES_METHOD` لأن `repair-parts` مسجَّل بفعل GET (قائمة).
  'POST repair-parts': {
    method: 'POST',
    async run(ctx, request) {
      const p = await readBody(request);
      return json(ctx.repairParts.create(p, {
        userId: ctx.session ? ctx.session.userId : null,
        branchId: currentBranchId(ctx.app.db),
      }));
    },
  },

  // POST /repair-parts-movements — db.js:39941 · التوريد السريع
  // (مخزون + خزنة + دين مورد في معاملة واحدة).
  'POST repair-parts-movements': {
    method: 'POST',
    async run(ctx, request) {
      const p = await readBody(request);
      return json(ctx.repairParts.createMovement(p, {
        userId: ctx.session ? ctx.session.userId : null,
        username: ctx.session ? ctx.session.username : null,
        role: ctx.session ? ctx.session.role : null,
        branchId: currentBranchId(ctx.app.db),
      }));
    },
  },

  'POST accessories': {
    method: 'POST',
    async run(ctx, request) {
      const p = await readBody(request);
      try {
        const r = ctx.accessories.create(p, {
          userId: ctx.session ? ctx.session.userId : null,
          username: ctx.session ? ctx.session.username : null,
          branchId: ctx.session ? ctx.session.branchId : 0,
        });
        return json(r);
      } catch (e) {
        // db.js:26322 catch: err(error.message, 500) — واسم مفقود يرمي
        // Response بلا message فيخرج {} بحالة 500 كما الأصل حرفًا.
        // تكرار الباركود وحده 400 {error} عندهم.
        if (e instanceof BackendError) return fail(e.message, 400);
        return json({ error: e && e.message }, 500);
      }
    },
  },

  // POST /inventory-min-stock — db.js:4966 · `{ sku_key, min_qty }`، و0 يشيل الحد.
  'POST inventory-min-stock': {
    method: 'POST',
    async run(ctx, request, url) {
      const p = await readBody(request);
      return json(ctx.sku.minStockSet(p, url, {
        userId: ctx.session ? ctx.session.userId : null,
      }));
    },
  },

  // ── المخازن: الإضافة والتحويلات — db.js:25325 · 25555 · 25819 ──
  // `GET warehouses` · `GET warehouse-transfers` · `GET warehouse-items` في
  // `ROUTES` (المفتاح المجرّد مكانه هناك لا هنا — وإلا ردّ 501).
  'POST warehouses': {
    method: 'POST',
    async run(ctx, request) {
      const p = await readBody(request);
      return json(ctx.warehouses.create(p, {
        userId: ctx.session ? ctx.session.userId : null,
        branchId: ctx.session ? ctx.session.branchId : null,
      }));
    },
  },

  'POST warehouse-transfers': {
    method: 'POST',
    async run(ctx, request) {
      const p = await readBody(request);
      return json(ctx.warehouses.transfer(p, {
        userId: ctx.session ? ctx.session.userId : null,
        username: ctx.session ? ctx.session.username : null,
        branchId: ctx.session ? ctx.session.branchId : null,
      }));
    },
  },

  // التحويل المتعدد: كل صنف يُجرَّب وحده، والفاشل يدخل `errors` والناجح
  // `transfers` — الدفعة لا تفشل كلها لصنف واحد (قرار الأصل).
  'POST warehouse-transfers/bulk': {
    method: 'POST',
    async run(ctx, request) {
      const p = await readBody(request);
      try {
        return json(ctx.warehouses.bulkTransfer(p, {
          userId: ctx.session ? ctx.session.userId : null,
          username: ctx.session ? ctx.session.username : null,
          branchId: ctx.session ? ctx.session.branchId : null,
        }));
      } catch (e) {
        // سلوك الأصل: posInt يرمي Response فيبتلعه catch المعالج
        // ويردّ 500 بجسم فارغ (db.js:25868+26239) — مُبلَّغ ومُطابَق.
        const field = e && e.details && e.details.field;
        if ((field === 'from_warehouse_id' || field === 'to_warehouse_id')
          && e.details.route === 'input') return json({}, 500);
        throw e;
      }
    },
  },

  // GET warehouse-transfers/bulk عندهم يطابق warehouse-transfers/:id
  // فيرمي posInt('bulk') داخل catch فيردّ 500 فارغًا (db.js:26196).
  'GET warehouse-transfers/bulk': {
    method: 'GET',
    async run() { return json({}, 500); },
  },

  // POST /accessory-purchase-return — db.js:12080 · شكلان: `movement_id`
  // (حركة شراء واحدة، منطق التسوية القديم حرفًا) و`type`+`items` (متعدد
  // الأصناف عبر `supplier-return`). الفصل بالحضور كما في الأصل.
  'POST accessory-purchase-return': {
    method: 'POST',
    async run(ctx, request) {
      const p = await readBody(request);
      return json(ctx.purchaseReturns.accessoryPurchaseReturn(p, {
        userId: ctx.session ? ctx.session.userId : null,
        username: ctx.session ? ctx.session.username : null,
      }));
    },
  },

  // POST /repair-parts-purchase-return — db.js:12446 · نفس تسوية `supplier-return`
  // لكن على `repair_parts_movements` (النوع 'out' بكمية سالبة).
  'POST repair-parts-purchase-return': {
    method: 'POST',
    async run(ctx, request) {
      const p = await readBody(request);
      return json(ctx.purchaseReturns.repairPartsPurchaseReturn(p, {
        userId: ctx.session ? ctx.session.userId : null,
        username: ctx.session ? ctx.session.username : null,
      }));
    },
  },

  // POST /devices/average-prices — db.js:11068 · توحيد تكلفة/سعر مجموعة أجهزة
  // متاحة. التعديل جماعي وذرّي، وتغيير التكلفة يُسجَّل في
  // `inventory_cost_changes` عبر `trackCostChange` (لا كتابة مباشرة).
  'POST devices/average-prices': {
    method: 'POST',
    async run(ctx, request) {
      const p = await readBody(request);
      return json(ctx.devices.averagePrices(p, {
        userId: ctx.session ? ctx.session.userId : null,
        username: ctx.session ? ctx.session.username : null,
        branchId: ctx.session ? ctx.session.branchId : null,
      }));
    },
  },

  // POST /accessory-return — db.js:27333 · إرجاع إكسسوار مباع (مرتجع كامل
  // لحركة `type='sale'` واحدة). المال يخرج من درج المحفظة، ويُقيَّد في
  // `safe_transactions` كـ`withdrawal`، مع عكس العمولة والنقاط ودفتر المورد.
  'POST accessory-return': {
    method: 'POST',
    async run(ctx, request) {
      const p = await readBody(request);
      return json(ctx.accessoryReturn.returnSoldAccessory(p, {
        userId: ctx.session ? ctx.session.userId : null,
        username: ctx.session ? ctx.session.username : null,
        branchId: ctx.session ? ctx.session.branchId : null,
      }));
    },
  },

  // POST /users — db.js:23202 · الدور يُحلّ من `auth_roles` لا من قائمة هنا
  // POST /expense-category-add — db.js:19141 · تكرار الاسم مرفوض، والترتيب 10 خطوات
  'POST expense-category-add': {
    method: 'POST',
    async run(ctx, request) {
      const p = await readBody(request);
      return json(ctx.settings.addExpenseCategory(p, {
        userId: ctx.session ? ctx.session.userId : null,
      }));
    },
  },

  // POST /expense-category-toggle — db.js:19152 · تبديل الحالة
  'POST expense-category-toggle': {
    method: 'POST',
    async run(ctx, request) {
      const p = await readBody(request);
      return json(ctx.settings.toggleExpenseCategory(p, {
        userId: ctx.session ? ctx.session.userId : null,
      }));
    },
  },

  // POST /suppliers-add — db.js:14206 · مورد جديد برصيد افتتاحي مشتق
  'POST suppliers-add': {
    method: 'POST',
    async run(ctx, request) {
      const p = await readBody(request);
      return json(ctx.suppliers.add(p, actorOf(ctx)));
    },
  },

  // POST /suppliers-update — db.js:14312 · إزاحة المخزّن بفرق الافتتاحي
  'POST suppliers-update': {
    method: 'POST',
    async run(ctx, request) {
      const p = await readBody(request);
      return json(ctx.suppliers.update(p, actorOf(ctx)));
    },
  },

  // POST /suppliers-delete — db.js:14359 · رصيد غير صفري يمنع، وتاريخ مالي يُنعّم
  'POST suppliers-delete': {
    method: 'POST',
    async run(ctx, request) {
      const p = await readBody(request);
      return json(ctx.suppliers.remove(p, actorOf(ctx)));
    },
  },

  // POST /suppliers-bulk-import — db.js:14247 · معاملة واحدة، والرصيد يُشتق
  'POST suppliers-bulk-import': {
    method: 'POST',
    async run(ctx, request) {
      const p = await readBody(request);
      return json(ctx.suppliers.bulkImport(p, actorOf(ctx)));
    },
  },

  // POST /clients-update — db.js:13047 · تعديل عميل بتزامن تفاؤلي على `rev`
  'POST clients-update': {
    method: 'POST',
    async run(ctx, request) {
      const p = await readBody(request);
      return json(ctx.clients.update(p, { userId: ctx.session ? ctx.session.userId : null }));
    },
  },

  // POST /clients-delete — db.js:13125 · ناعم إن كانت له مبيعات، فعلي إن لم تكن
  'POST clients-delete': {
    method: 'POST',
    async run(ctx, request) {
      const p = await readBody(request);
      return json(ctx.clients.remove(p, actorOf(ctx)));
    },
  },

  // POST /clients-bulk-import — db.js:12978 · استيراد سطرًا سطرًا بلا إفشال الملف
  'POST clients-bulk-import': {
    method: 'POST',
    async run(ctx, request) {
      const p = await readBody(request);
      return json(ctx.clients.bulkImport(p, actorOf(ctx)));
    },
  },

  // client-statement بأي طريقة — db.js:13859 بلا شرط طريقة (انظر clientStatementRun)
  'POST client-statement': { method: 'POST', run: clientStatementRun },
  'PUT client-statement': { method: 'PUT', run: clientStatementRun },
  'PATCH client-statement': { method: 'PATCH', run: clientStatementRun },
  'DELETE client-statement': { method: 'DELETE', run: clientStatementRun },

  // POST /clients-payment — db.js:13185 · تحصيل من عميل (خزنة أو درج POS)
  'POST clients-payment': {
    method: 'POST',
    async run(ctx, request) {
      const p = await readBody(request);
      return json(ctx.clients.payment(p, actorOf(ctx)));
    },
  },

  // POST /clients-payout — db.js:13483 · دفع لعميل برصيد دائن
  'POST clients-payout': {
    method: 'POST',
    async run(ctx, request) {
      const p = await readBody(request);
      return json(ctx.clients.payout(p, actorOf(ctx)));
    },
  },

  // POST /loyalty-redeem — db.js:13366 · استبدال نقاط كخصم على فاتورة
  'POST loyalty-redeem': {
    method: 'POST',
    async run(ctx, request) {
      const p = await readBody(request);
      return json(ctx.clients.loyaltyRedeem(p, actorOf(ctx)));
    },
  },

  // POST /loyalty-adjust — db.js:13455 · تسوية يدوية للنقاط
  'POST loyalty-adjust': {
    method: 'POST',
    async run(ctx, request) {
      const p = await readBody(request);
      return json(ctx.clients.loyaltyAdjust(p, actorOf(ctx)));
    },
  },

  // POST /account-adjustment-add — db.js:13717 · قيد يدوي على حساب عميل/مورد
  'POST account-adjustment-add': {
    method: 'POST',
    async run(ctx, request) {
      const p = await readBody(request);
      // db.js:13731 — صلاحية الطرف نفسه فوق بوابة clients|suppliers
      const denied = accountTypeDenied(ctx, p, 'write');
      if (denied) return denied;
      return json(ctx.clients.adjustmentAdd(p, actorOf(ctx)));
    },
  },

  // POST /account-receipt · /account-disbursement — db.js:13607 · قبض/صرف حساب
  // كانا زرّين ميّتين (مسار بمتغيّر لا يراه الكاشف الحرفي)؛ authz يفرض
  // clients|suppliers write + cash_ledger write، وهنا صلاحية الطرف نفسه.
  'POST account-receipt': {
    method: 'POST',
    async run(ctx, request) {
      const p = await readBody(request);
      const denied = accountTypeDenied(ctx, p, 'write');
      if (denied) return denied;
      return json(ctx.clients.accountCashEntry('receipt', p, actorOf(ctx)));
    },
  },

  'POST account-disbursement': {
    method: 'POST',
    async run(ctx, request) {
      const p = await readBody(request);
      const denied = accountTypeDenied(ctx, p, 'write');
      if (denied) return denied;
      return json(ctx.clients.accountCashEntry('disbursement', p, actorOf(ctx)));
    },
  },

  // POST /account-adjustment-delete — db.js:13812 · حذف ناعم للعميل وعكس للمورد
  'POST account-adjustment-delete': {
    method: 'POST',
    async run(ctx, request) {
      const p = await readBody(request);
      // db.js:13827 — حذف قيد = delete على مورد الطرف نفسه
      const denied = accountTypeDenied(ctx, p, 'delete');
      if (denied) return denied;
      return json(ctx.clients.adjustmentDelete(p, actorOf(ctx)));
    },
  },

  // POST /suppliers-payment — db.js:14449 · سداد مورد (خزنة أو درج POS)
  'POST suppliers-payment': {
    method: 'POST',
    async run(ctx, request) {
      const p = await readBody(request);
      return json(ctx.suppliers.payment(p, actorOf(ctx)));
    },
  },

  // POST /wa-campaign-add · /wa-campaign-action — CRUD محلي صادق
  'POST wa-campaign-add': {
    method: 'POST',
    async run(ctx, request) {
      const p = await readBody(request);
      return json(ctx.debtors.campaignAdd(p, actorOf(ctx)));
    },
  },

  'POST wa-campaign-action': {
    method: 'POST',
    async run(ctx, request) {
      const p = await readBody(request);
      return json(ctx.debtors.campaignAction(p, actorOf(ctx)));
    },
  },

  // POST /wa-enqueue — بلا ناقل متصل: رفض صريح 503، لا صف طابور وهمي
  'POST wa-enqueue': {
    method: 'POST',
    async run() {
      return json({
        ok: false, code: 'wa_not_connected',
        error: 'واتساب غير متصل — لم تُضف الرسالة للطابور ولن تُرسل',
      }, 503);
    },
  },

  // POST /debtors/remind — db.js:29318 · تذكير مديونية لعميل أو حملة
  // الرد يحمل `{__status, body}`: الرفض هنا يحمل `code` ترجمته الشاشة، فلا
  // يصحّ تحويله إلى `{error}` مجرّد بلا كود.
  'POST debtors/remind': {
    method: 'POST',
    async run(ctx, request, url) {
      const p = await readBody(request);
      const r = ctx.debtors.remind(p, url, ctx.session);
      return json(r.body, r.__status || 200);
    },
  },

  // ══════════════════════════════════════════════════════════════════
  // الخزنة — db.js:18559-19128
  // ══════════════════════════════════════════════════════════════════

  // POST /safe-transaction-add — db.js:18559 · حركة يدوية بتكرار وكشف رصيد
  'POST safe-transaction-add': {
    method: 'POST',
    async run(ctx, request) {
      const p = await readBody(request);
      return json(ctx.safe.transactionAdd(p, actorOf(ctx)));
    },
  },

  // POST /safe-transfer-add — db.js:18773 · تحويل داخلي ذرّي (رجلان مربوطان)
  'POST safe-transfer-add': {
    method: 'POST',
    async run(ctx, request) {
      const p = await readBody(request);
      return json(ctx.safe.transferAdd(p, actorOf(ctx)));
    },
  },

  // POST /safe-transaction-delete — db.js:18834 · أدمن، ويعكس دفتر المورد
  'POST safe-transaction-delete': {
    method: 'POST',
    async run(ctx, request) {
      const p = await readBody(request);
      return json(ctx.safe.transactionDelete(p, actorOf(ctx)));
    },
  },

  // POST /safe-transaction-edit — db.js:18906 · أدمن، مع لقطة قبل/بعد
  'POST safe-transaction-edit': {
    method: 'POST',
    async run(ctx, request) {
      const p = await readBody(request);
      return json(ctx.safe.transactionEdit(p, actorOf(ctx)));
    },
  },

  // POST /safe-transactions-bulk-delete — db.js:18979 · أدمن، بكاسكيد التوائم
  'POST safe-transactions-bulk-delete': {
    method: 'POST',
    async run(ctx, request) {
      const p = await readBody(request);
      return json(ctx.safe.transactionsBulkDelete(p, actorOf(ctx)));
    },
  },

  // GET /safe-transaction-templates — db.js:19109 · انظر `ROUTES` أعلاه
  // (مفتاح بلا فعل لا يُطابقه الموجّه: المفتاح هنا لازم يحمل الفعل، والمفتاح
  //  العاري يذهب إلى `ROUTES`.)

  // POST /safe-transaction-templates — db.js:19113
  'POST safe-transaction-templates': {
    method: 'POST',
    async run(ctx, request) {
      const p = await readBody(request);
      return json(ctx.safe.templateAdd(p, actorOf(ctx)));
    },
  },

  // POST /payment-wallets — db.js:41314 · إنشاء محفظة (مدير).
  'POST payment-wallets': {
    method: 'POST',
    async run(ctx, request) {
      const p = await readBody(request);
      return json(ctx.paymentWallets.createWallet(p, actorOf(ctx)));
    },
  },

  // POST /bank-accounts — db.js:41525 · الحساب ومحفظته في معاملة واحدة (مدير).
  'POST bank-accounts': {
    method: 'POST',
    async run(ctx, request) {
      const p = await readBody(request);
      return json(ctx.paymentWallets.createBankAccount(p, actorOf(ctx)));
    },
  },

  // POST /bank-accounts/sync-wallets — db.js:41597 · محفظة لكل حساب بلا محفظة
  'POST bank-accounts/sync-wallets': {
    method: 'POST',
    async run(ctx) {
      return json(ctx.paymentWallets.syncBankWallets(actorOf(ctx)));
    },
  },

  // POST /safe-month-close — db.js:32496 · تقفيل شهر خلص (مدير)
  'POST safe-month-close': {
    method: 'POST',
    async run(ctx, request) {
      const p = await readBody(request);
      return json(ctx.safeReport.monthClose(p, actorOf(ctx)));
    },
  },

  // POST /safe-month-reopen — db.js:32559 · فتح شهر مقفول بسبب (مدير)
  'POST safe-month-reopen': {
    method: 'POST',
    async run(ctx, request) {
      const p = await readBody(request);
      return json(ctx.safeReport.monthReopen(p, actorOf(ctx)));
    },
  },

  // POST /pos-checkout — db.js:7666-7945 · الدفع الذرّي للسلة (أجهزة/إكسسوار/قطع):
  // بيع + مخزون + درج + عمولة + ولاء + ضريبة + مورد + معلّقة (held) في معاملة واحدة.
  'POST pos-checkout': {
    method: 'POST',
    async run(ctx, request) {
      const p = await readBody(request);
      try {
        return json(ctx.posCheckout.checkout(p, ctx.session));
      } catch (e) {
        if (e && e.name === 'PosCheckoutError') return json(e.body || { error: e.message }, e.status);
        if (e && e.name === 'PosCheckoutRaw') return new Response(e.message, { status: e.status });
        throw e;
      }
    },
  },

  // POST /shift-close — db.js:20004-21200 · تقفيل الشفت الكبير:
  // صف shift_closings + ختم الدرج + إيداعات/سحوبات الخزنة لكل محفظة + فرق الكاش.
  'POST shift-close': {
    method: 'POST',
    async run(ctx, request) {
      const p = await readBody(request);
      try {
        return json(ctx.shiftClose.close(p, ctx.session));
      } catch (e) {
        if (e && e.name === 'ShiftCloseError') return json({ error: e.message }, e.status);
        throw e;
      }
    },
  },

  // POST /safe-to-drawer-transfer — db.js:33438 · بإذن مدير أو باسورده
  'POST safe-to-drawer-transfer': {
    method: 'POST',
    async run(ctx, request) {
      const p = await readBody(request);
      return json(ctx.drawer.safeToDrawer(p, actorOf(ctx)));
    },
  },

  // POST /transfer-to-cash-drawer — db.js:18461 · الهوية من الجلسة لا الجسم،
  // والسياسة داخل الشريحة: مدير أو باسورد المدير (كـsafe-to-drawer-transfer).
  'POST transfer-to-cash-drawer': {
    method: 'POST',
    async run(ctx, request) {
      const p = await readBody(request);
      return json(ctx.drawer.transferToDrawer(p, actorOf(ctx)));
    },
  },

  // ── الشركاء: الكتابة — db.js:16519 · 16610 · 16662 · 16740 · 17223 ·
  //    17505 · 17583 · 16427 · 16462 · 16503 ────────────────────────────
  'POST partners-add': {
    method: 'POST',
    async run(ctx, request) {
      const p = await readBody(request);
      return partnerJson(() => ctx.partners.add(p, actorOf(ctx)));
    },
  },
  'POST partners-update': {
    method: 'POST',
    async run(ctx, request) {
      const p = await readBody(request);
      return partnerJson(() => ctx.partners.update(p));
    },
  },
  'POST partners-delete': {
    method: 'POST',
    async run(ctx, request) {
      const p = await readBody(request);
      return partnerJson(() => ctx.partners.remove(p, actorOf(ctx)));
    },
  },
  'POST partner-transaction-add': {
    method: 'POST',
    async run(ctx, request) {
      const p = await readBody(request);
      return partnerJson(() => ctx.partners.transactionAdd(p, actorOf(ctx)));
    },
  },
  'POST partner-confirm-distribution': {
    method: 'POST',
    async run(ctx, request) {
      const p = await readBody(request);
      return partnerDistJson(() => ctx.partners.confirmDistribution(p));
    },
  },
  'POST partner-distribution-pay': {
    method: 'POST',
    async run(ctx, request) {
      const p = await readBody(request);
      return partnerDistJson(() => ctx.partners.distributionPay(p, actorOf(ctx)));
    },
  },
  'POST partner-distribution-cancel': {
    method: 'POST',
    async run(ctx, request) {
      const p = await readBody(request);
      return partnerDistJson(() => ctx.partners.distributionCancel(p));
    },
  },
  'POST partner-monthly-draw-set': {
    method: 'POST',
    async run(ctx, request) {
      const p = await readBody(request);
      return partnerDrawJson(() => ctx.partners.monthlyDrawSet(p));
    },
  },
  'POST partner-draw-pay': {
    method: 'POST',
    async run(ctx, request) {
      const p = await readBody(request);
      return partnerDrawJson(() => ctx.partners.drawPay(p, actorOf(ctx)));
    },
  },
  'POST partner-draw-cancel': {
    method: 'POST',
    async run(ctx, request) {
      const p = await readBody(request);
      return json(ctx.partners.drawCancel(p, actorOf(ctx)));
    },
  },

  // POST /branch-requests/create — db.js:16020 · طلب صنف من فرع تاني
  'POST branch-requests/create': {
    method: 'POST',
    async run(ctx, request) {
      const p = await readBody(request);
      return branchReqJson(() => ctx.branchRequests.create(p, {
        userId: ctx.session ? ctx.session.userId : null,
        username: ctx.session ? ctx.session.username : null,
      }));
    },
  },

  // POST /branches-add — db.js:14942 · فرع جديد + عدّاداته ومخازنه (مدير)
  'POST branches-add': {
    method: 'POST',
    async run(ctx, request) {
      const no = adminOnly(ctx); if (no) return no;
      const p = await readBody(request);
      return json(ctx.branches.add(p, { userId: ctx.session ? ctx.session.userId : null }));
    },
  },

  // POST /branches-update — db.js:14978 · تعديل الفرع (مدير)
  'POST branches-update': {
    method: 'POST',
    async run(ctx, request) {
      const no = adminOnly(ctx); if (no) return no;
      const p = await readBody(request);
      return branchJson(() => ctx.branches.update(p, {
        userId: ctx.session ? ctx.session.userId : null,
        branchId: ctx.session ? ctx.session.branchId : 0,
      }));
    },
  },

  // POST /branches-delete — db.js:15202 · حذف الفرع الفاضي وحده (مدير)
  'POST branches-delete': {
    method: 'POST',
    async run(ctx, request) {
      const no = adminOnly(ctx); if (no) return no;
      const p = await readBody(request);
      return branchJson(() => ctx.branches.remove(p, {
        userId: ctx.session ? ctx.session.userId : null,
        branchId: ctx.session ? ctx.session.branchId : 0,
      }));
    },
  },

  // POST /branches/set-sync-token — db.js:15046 · كود انضمام الفروع (مدير)
  'POST branches/set-sync-token': {
    method: 'POST',
    async run(ctx, request) {
      const no = adminOnly(ctx); if (no) return no;
      const p = await readBody(request);
      return branchJson(() => ctx.branches.setSyncToken(p, { userId: ctx.session ? ctx.session.userId : null }));
    },
  },

  // POST /settings — db.js:23987 · دفعة مفاتيح، كل مفتاح في نطاقه.
  // الصلاحية `settings/write` (authz.js prefix)، ومفاتيح `sync*` للمدير وحده
  // داخل المعالج — نفس ترتيب الأصل: الصلاحية أولًا ثم الدور.
  // POST/PUT store/settings — db/store.js:780-792: settings/write في
  // البوابة + canEditSettings (أدمن أو قدرة) داخل المعالج، والربط
  // السحابي صادق offline (لا provisioning مُلفّق).
  'POST store/settings': {
    method: 'POST',
    async run(ctx, request) {
      const p = await readBody(request);
      return storeJsonAsync(async () => ({ ok: true, ...(await storeOf(ctx).saveSettings(p, ctx.session)) }));
    },
  },
  'PUT store/settings': {
    method: 'PUT',
    async run(ctx, request) {
      const p = await readBody(request);
      return storeJsonAsync(async () => ({ ok: true, ...(await storeOf(ctx).saveSettings(p, ctx.session)) }));
    },
  },
  'POST store/photos': {
    method: 'POST',
    async run(ctx, request) {
      const p = await readBody(request);
      return storeJson(() => storeOf(ctx).setPhotos(p, ctx.session));
    },
  },

  'POST settings': {
    method: 'POST',
    async run(ctx, request) {
      let p;
      try { p = await readBody(request); } catch (_e) {
        return fail('لا توجد بيانات للحفظ', 400);
      }
      return settingsJson(() => ctx.settings.saveBatch(p, actorOfSettings(ctx)));
    },
  },


  'POST demo/reset': {
    method: 'POST',
    async run(ctx, request) {
      const p = await readBody(request);
      return demoJson(() => demoOf(ctx).reset(p || {}, ctx.session || {}));
    },
  },

  // POST /settings/first-setup — db.js:4034 · إعدادات التنصيب + علامة الإكمال.
  // عامة حتى رفع العلامة (PUBLIC_UNTIL_SETUP)، وبعدها تصير للمدير وحده.
  'POST settings/first-setup': {
    method: 'POST',
    async run(ctx, request) {
      // بعد اكتمال الإعداد: مدير فقط برسائل الأصل حرفًا (db.js:4043) —
      // لا settings/write. قبلها: نافذة التنصيب العامة بقيود backend.
      let users = 1;
      try { users = ctx.auth.userCount(); } catch (_e) { users = 1; }
      // العلامة وحدها لا تكفي: مستخدمون قائمون + علامة ضائعة = إعداد
      // مكتمل فعليًا، إلا داخل نافذة التنصيب التي فتحها إنشاء أول
      // مالك للتوّ (السيكل الحقيقي: setup-admin ثم first-setup بلا جلسة).
      const done = ctx.settings.isSetupCompleted()
        || (users > 0 && !ctx.setupWindow);
      if (done) {
        if (!ctx.session) {
          return fail('الإعداد مكتمل بالفعل. هذه العملية تتطلب صلاحية المدير.', 401);
        }
        const no = adminOnly(ctx); if (no) return no;
        const bound = Number(ctx.session.branchId) || 0;
        if (bound > 0 && bound !== 1) return fail('إعدادات الشركة للفرع الرئيسي فقط', 403);
      }
      const p = await readBody(request);
      return settingsJson(() => ctx.settings.firstSetup(p,
        actorOfSettings(ctx, { public: !done })));
    },
  },

  // POST /users/setup-admin — db.js:4087 · أول مالك.
  // المسار الوحيد في `PUBLIC_UNTIL_SETUP`: بلا جلسة أثناء التنصيب فقط،
  // وبعد وجود مستخدم واحد يصير للمدير — وإلا صار استيلاءً على الحساب من الشبكة.
  'POST users/setup-admin': {
    method: 'POST',
    async run(ctx, request) {
      // الحارس قبل الجسم عندهم (db.js:4097): بعد وجود أي مستخدم لا عامّ —
      // ولو ضاعت علامة الإعداد أو بقيت كلمة المدير الافتراضية (عندهم
      // يعيد فتح الباب في الحالتين؛ هنا يبقى مغلقًا — أشدّ، لا أضعف).
      if (ctx.auth.userCount() > 0) {
        if (!ctx.session) {
          return fail('الإعداد مكتمل بالفعل. هذه العملية تتطلب صلاحية المدير.', 401);
        }
        if (String(ctx.session.role) !== 'admin') {
          return fail('هذه العملية مخصصة للمديرين فقط', 403);
        }
        if (Number(ctx.session.branchId) > 0) {
          // مدير فرع لا يعيد ضبط حساب مدير الشركة (عندهم يقدر — استيلاء
          // عابر للفروع؛ canManageUser عندهم يمنع مثله في users/:id).
          return fail('الحساب ده على مستوى الشركة — يتعدّل من جهاز الإدارة بس.', 403);
        }
      }
      const p = await readBody(request);
      if (!p || typeof p.username !== 'string' || !p.username.trim()
          || typeof p.password !== 'string' || !p.password.trim()) {
        return fail('اسم المستخدم وكلمة المرور مطلوبان', 400);
      }
      if (p.username.trim().length > 64) return fail('اسم المستخدم طويل جدًا', 400);
      if (p.password.trim().length < 4 || p.password.trim().length > 256) {
        return fail('كلمة المرور: 4 أحرف على الأقل و256 على الأكثر', 400);
      }
      const fullName = p.fullName || 'المدير';
      if (ctx.auth.userCount() === 0) {
        let r;
        try {
          r = ctx.auth.createFirstOwner({
            username: String(p.username).trim(), email: p.email,
            password: p.password,
            fullName,
          });
        } catch (e) {
          return fail(e && e.message ? e.message : String(e), 400);
        }
        if (!r.ok) return fail(r.error, r.status || 400);
        return json({ success: true, message: 'تم إنشاء حساب المدير بنجاح' });
      }
      const r = ctx.auth.setupAdmin({
        username: p.username, password: p.password, fullName, actor: actorOf(ctx), email: p.email,
      });
      if (!r.ok) return fail(r.error, r.status || 400);
      return json({ success: true, message: 'تم إنشاء حساب المدير بنجاح' });
    },
  },
  'POST users': {
    method: 'POST',
    async run(ctx, request) {
      const no = adminOnly(ctx); if (no) return no;
      const p = await readBody(request);
      const r = ctx.auth.adminCreateUser({
        username: p.username,
        password: p.password,
        displayName: p.display_name || p.displayName,
        role: p.role,
        employeeId: p.employee_id,
        workBranchId: p.work_branch_id,
        actor: actorOf(ctx), email: p.email,
      });
      if (!r.ok) return fail(r.error, r.status);
      return json({ success: true, id: r.id });
    },
  },

  // PUT /users — db.js:23273 · `last_login` فقط، للمستخدم الحالي
  'PUT users': {
    method: 'PUT',
    async run(ctx, request) {
      const p = await readBody(request);
      ctx.auth.touchLastLogin(ctx.session ? ctx.session.userId : 0, p.last_login);
      return json({ success: true });
    },
  },

  // POST /accessory-movements — db.js:30030 · تسجيل حركة إكسسوار بكل
  // أنواعها (purchase بأثره المالي، sale بدرجه وخزنته، وغيرها كمية فقط).
  // البوابة تضمن قبل الوصول: جلسة + `accessories/write` كما في الأصل.
  'POST accessory-movements': {
    method: 'POST',
    async run(ctx, request) {
      const p = await readBody(request);
      try {
        return json(ctx.accessories.movementCreate(p, {
        userId: ctx.session ? ctx.session.userId : null,
        username: ctx.session ? ctx.session.username : null,
          branchId: ctx.session && ctx.session.branchId ? ctx.session.branchId : 1,
        }));
      } catch (err) {
        // posInt/reqStr عندهم يرميان Response يلتقطه catch المعالج فيردّ
        // 500 بجسم فارغ — نفس الشكل هنا.
        if (err && err.message === '') return json({}, 500);
        throw err;
      }
    },
  },

  // ══════════════════════════════════════════════════════════════════
  // ✍️ كتابة الصيانة — db.js:34635-39234. الشريحة في `src/backend/repairs.js`.
  //    الثابتة أولًا، ثم البمعرّف في `DYNAMIC` أسفل الملف.
  // ══════════════════════════════════════════════════════════════════

  /** POST /repairs — db.js:34635 · استلام تذكرة (باركود + عربون + أحداث). */
  'POST repairs': {
    method: 'POST',
    async run(ctx, request) {
      const p = await readBody(request);
      return json(ctx.repairs.create(p, actorOf(ctx)));
    },
  },

  /** POST /repairs/attachments — db.js:34614 */
  'POST repairs/attachments': {
    method: 'POST',
    async run(ctx, request) {
      const p = await readBody(request);
      return json(ctx.repairs.setAttachments(p, actorOf(ctx)));
    },
  },

  /** POST /repairs-batch — db.js:34851 */
  'POST repairs-batch': {
    method: 'POST',
    async run(ctx, request) {
      const p = await readBody(request);
      return json(ctx.repairs.createBatch(p, actorOf(ctx)));
    },
  },

  /** POST /repairs/client-batch-payment — db.js:37073 */
  'POST repairs/client-batch-payment': {
    method: 'POST',
    async run(ctx, request) {
      const p = await readBody(request);
      return json(ctx.repairs.clientBatchPayment(p, actorOf(ctx)));
    },
  },

  /** POST /repairs/close-day — db.js:38557 · تقفيل يومية الصيانة وترحيلها للخزنة. */
  'POST repairs/close-day': {
    method: 'POST',
    async run(ctx, request) {
      const p = await readBody(request);
      return json(ctx.repairs.closeDay(p, actorOf(ctx)));
    },
  },

  /** POST /repairs/open-day — db.js:38774 · إعادة فتح تقفيلة (مدير). */
  'POST repairs/open-day': {
    method: 'POST',
    async run(ctx, request) {
      const p = await readBody(request);
      return json(ctx.repairs.openDay(p, actorOf(ctx)));
    },
  },

  /** POST /repairs/shift/close — db.js:37858 */
  'POST repairs/shift/close': {
    method: 'POST',
    async run(ctx, request) {
      const p = await readBody(request);
      return json(ctx.repairs.shiftClose(p, actorOf(ctx)));
    },
  },

  /** POST /repairs/shift-fund — db.js:38058 · تمويل درج الصيانة من الخزنة. */
  'POST repairs/shift-fund': {
    method: 'POST',
    async run(ctx, request) {
      const p = await readBody(request);
      return json(ctx.repairs.shiftFund(p, actorOf(ctx)));
    },
  },

  /** POST /repairs/shift-expense — db.js:38089 */
  'POST repairs/shift-expense': {
    method: 'POST',
    async run(ctx, request) {
      const p = await readBody(request);
      return json(ctx.repairs.shiftExpense(p, actorOf(ctx)));
    },
  },

  /** POST /repairs/shift-supplier-payment — db.js:38160 */
  'POST repairs/shift-supplier-payment': {
    method: 'POST',
    async run(ctx, request) {
      const p = await readBody(request);
      return json(ctx.repairs.shiftSupplierPayment(p, actorOf(ctx)));
    },
  },

  /** POST /repairs/pay-tech-commission — db.js:38213 */
  'POST repairs/pay-tech-commission': {
    method: 'POST',
    async run(ctx, request) {
      const p = await readBody(request);
      return json(ctx.repairs.payTechCommission(p, actorOf(ctx)));
    },
  },

  /** POST /repair-part-sale — db.js:27525 · بيع قطعة غيار من نقطة البيع. */
  'POST repair-part-sale': {
    method: 'POST',
    async run(ctx, request) {
      const p = await readBody(request);
      try {
        return json(ctx.repairs.partSale(p, actorOf(ctx)));
      } catch (e) {
        // المورد غير الموجود: الأصل يرمي `Response` نصّي 404 (لا JSON).
        if (e && e.name === 'SupplierNotFoundError') return new Response(e.message, { status: e.status || 404 });
        // بقية أخطاء المسار: `{error}` بحالتها كما يفعل `err()` في الأصل.
        if (e && e.name === 'PartSaleError') return json({ error: e.message }, e.status || 400);
        throw e;
      }
    },
  },

  // ── الأقساط — db.js:24106-25060 ──────────────────────────────────
  // POST /installment-plans — db.js:24107 · خطة أقساط مبسّطة.
  // هنا لا في `ROUTES` لأن `installment-plans` مسجَّل بفعل GET (قائمة).
  'POST installment-plans': {
    method: 'POST',
    async run(ctx, request) {
      const p = await readBody(request);
      return json(ctx.installments.createPlan(p));
    },
  },

  // POST /expense-recurring-update — db.js:19074 · إعدادات التكرار لقالب
  'POST expense-recurring-update': {
    method: 'POST',
    async run(ctx, request) {
      const p = await readBody(request);
      return json(ctx.expenses.recurringUpdate(p));
    },
  },
  // POST /expense-recurring-generate — db.js:19086 · توليد مصروف متكرر مستحق
  'POST expense-recurring-generate': {
    method: 'POST',
    async run(ctx, request) {
      const p = await readBody(request);
      return json(ctx.expenses.recurringGenerate(p, actorOf(ctx)));
    },
  },

  // ── المشتريات — db.js:11192-12078 · 29494-29560 ──────────────────
  // POST /purchase-add — db.js:11192 · تسجيل توريد جهاز (صف + خزنة + دفتر مورد + صور)
  'POST purchase-add': {
    method: 'POST',
    async run(ctx, request) {
      const p = await readBody(request);
      return json(ctx.purchases.add(p, actorOf(ctx)));
    },
  },
  // POST /purchase-edit — db.js:11467 · تعديل توريد أجهزة في مكانه (أدمن فقط)
  'POST purchase-edit': {
    method: 'POST',
    async run(ctx, request) {
      const no = adminOnly(ctx); if (no) return no;
      const p = await readBody(request);
      return json(ctx.purchases.edit(p, actorOf(ctx)));
    },
  },
  // POST /pos-purchase — db.js:5275 · شراء جهاز من نقطة البيع (درج/خزنة)
  'POST pos-purchase': {
    method: 'POST',
    async run(ctx, request) {
      const p = (await readBody(request)) || {};
      return json(ctx.purchases.posPurchase(p, actorOf(ctx)));
    },
  },
  // POST /bulk-purchase-reverse — db.js:11835 · عكس فاتورة جملة (مدير فقط)
  'POST bulk-purchase-reverse': {
    method: 'POST',
    async run(ctx, request) {
      const no = adminOnly(ctx); if (no) return no;
      const p = (await readBody(request)) || {};
      return json(ctx.purchases.bulkReverse(p, actorOf(ctx)));
    },
  },
  // POST /purchase-return — db.js:11873 · مرتجع مشتريات الأجهزة (تسوية ذكية)
  'POST purchase-return': {
    method: 'POST',
    async run(ctx, request) {
      const p = await readBody(request);
      return json(ctx.purchases.returnPurchase(p, actorOf(ctx)));
    },
  },
  // POST /purchase-attachments — db.js:11165 · استبدال كامل لصور عملية الشراء
  'POST purchase-attachments': {
    method: 'POST',
    async run(ctx, request) {
      const p = await readBody(request);
      return json(ctx.purchases.attachmentsSave(p, actorOf(ctx)));
    },
  },
  // POST /purchase-orders-save — db.js:29515
  'POST purchase-orders-save': {
    method: 'POST',
    async run(ctx, request) {
      const canCost = authz.check(ctx.session ? ctx.session.permissions : null, 'purchases', 'GET') === null;
      const p = (await readBody(request)) || {};
      return json(ctx.purchases.ordersSave(p, actorOf(ctx), canCost));
    },
  },
  // POST /purchase-orders-mark-sent — db.js:29535
  'POST purchase-orders-mark-sent': {
    method: 'POST',
    async run(ctx, request) {
      const canCost = authz.check(ctx.session ? ctx.session.permissions : null, 'purchases', 'GET') === null;
      const p = (await readBody(request)) || {};
      return json(ctx.purchases.ordersMarkSent(p, actorOf(ctx), canCost));
    },
  },
  // POST /purchase-orders-delete — db.js:29552 · المسودة تتمسح والمبعوت يتلغي
  'POST purchase-orders-delete': {
    method: 'POST',
    async run(ctx, request) {
      const p = (await readBody(request)) || {};
      return json(ctx.purchases.ordersDelete(p, actorOf(ctx)));
    },
  },
  // POST /purchase-invoices — db.js:31338 · فاتورة توريد إكسسوارات/قطع
  // (GET على نفس المسار في ROUTES؛ التعديل/الحذف بمعرّف في DYNAMIC)
  'POST purchase-invoices': {
    method: 'POST',
    async run(ctx, request) {
      const p = await readBody(request);
      return json(ctx.purchases.createInvoice(p, actorOf(ctx)));
    },
  },

  // ══════════════════════════════════════════════════════════════════
  // التحويلات والمحافظ — الكتابات (db.js:28294-28905 · 29648)
  // ══════════════════════════════════════════════════════════════════
  // POST /money-transfer — db.js:27995 · تحويل على محافظ الخزنة/الدرج
  'POST money-transfer': {
    method: 'POST',
    async run(ctx, request) {
      const p = (await readBody(request)) || {};
      return json(ctx.transfers.moneyTransfer(p));
    },
  },
  // POST /transfer-wallet — db.js:28294
  'POST transfer-wallet': {
    method: 'POST',
    async run(ctx, request) {
      const p = (await readBody(request)) || {};
      return json(ctx.transfers.walletSave(p));
    },
  },
  // POST /transfer-wallet-adjust — db.js:28326
  'POST transfer-wallet-adjust': {
    method: 'POST',
    async run(ctx, request) {
      const p = (await readBody(request)) || {};
      return json(ctx.transfers.walletAdjust(p));
    },
  },
  // POST /transfer-create — db.js:28401
  'POST transfer-create': {
    method: 'POST',
    async run(ctx, request) {
      const p = (await readBody(request)) || {};
      return json(ctx.transfers.create(p));
    },
  },
  // POST /transfer-delete — db.js:28526
  'POST transfer-delete': {
    method: 'POST',
    async run(ctx, request) {
      const p = (await readBody(request)) || {};
      return json(ctx.transfers.remove(p, actorOf(ctx)));
    },
  },
  // POST /transfer-wallet-delete — db.js:28590
  'POST transfer-wallet-delete': {
    method: 'POST',
    async run(ctx, request) {
      const p = (await readBody(request)) || {};
      return json(ctx.transfers.walletDelete(p));
    },
  },
  // POST /transfers-close-shift — db.js:28826
  'POST transfers-close-shift': {
    method: 'POST',
    async run(ctx, request) {
      const p = (await readBody(request)) || {};
      return json(ctx.transfers.closeShift(p, actorOf(ctx)));
    },
  },
  // POST /transfers-deferred-repay — db.js:28882
  'POST transfers-deferred-repay': {
    method: 'POST',
    async run(ctx, request) {
      const p = (await readBody(request)) || {};
      return json(ctx.transfers.deferredRepay(p, actorOf(ctx)));
    },
  },
  // POST /transfers-deferred-repay-void — db.js:28900
  'POST transfers-deferred-repay-void': {
    method: 'POST',
    async run(ctx, request) {
      const p = (await readBody(request)) || {};
      return json(ctx.transfers.deferredRepayVoid(p, actorOf(ctx)));
    },
  },
  // POST /wallet-sms-resolve — db.js:29648
  'POST wallet-sms-resolve': {
    method: 'POST',
    async run(ctx, request) {
      const p = (await readBody(request)) || {};
      return json(ctx.transfers.smsResolve(p, actorOf(ctx)));
    },
  },
  // POST /invoice-seller — db.js:7603 · نقل بائع الفاتورة (مدير/مشرف)
  'POST invoice-seller': {
    method: 'POST',
    async run(ctx, request) {
      const p = (await readBody(request)) || {};
      return json(ctx.salesOps.changeInvoiceSeller(p, actorOf(ctx)));
    },
  },
  // POST /cancel-sale — db.js:9881 · إلغاء بيعة (sales/delete في authz)
  'POST cancel-sale': {
    method: 'POST',
    async run(ctx, request) {
      const p = (await readBody(request)) || {};
      return json(ctx.salesOps.cancelSale(p, actorOf(ctx)));
    },
  },

  // POST /delete-sale — db.js:9921 · حذف بيعة نهائيًا + شواهد سحابة
  'POST delete-sale': {
    method: 'POST',
    async run(ctx, request) {
      const p = (await readBody(request)) || {};
      return json(ctx.salesOps.deleteSale(p, actorOf(ctx)));
    },
  },

  // ── المسارات المتنوعة (الدفعة ١٢) — `src/backend/misc-ops.js` ─────────
  // POST /clear-all-data — db.js:3906 · مسح كل البيانات (مدير + نسخة إجبارية)
  'POST clear-all-data': {
    method: 'POST',
    async run(ctx, request) {
      const no = adminOnly(ctx); if (no) return no;
      const p = (await readBody(request)) || {};
      return json(ctx.miscOps.clearAllData(p, actorOf(ctx)));
    },
  },
  // POST /auth/verify-admin — db.js:4386 · تأكيد بيانات مدير (الكاشير يناديه)
  'POST auth/verify-admin': {
    method: 'POST',
    async run(ctx, request) {
      const p = (await readBody(request)) || {};
      return json(ctx.miscOps.verifyAdmin(p, actorOf(ctx)));
    },
  },
  // POST /quick-add — db.js:5810 · إضافة جهاز سريعة من المخزون
  'POST quick-add': {
    method: 'POST',
    async run(ctx, request) {
      const p = (await readBody(request)) || {};
      return json(ctx.miscOps.quickAdd(p, actorOf(ctx)));
    },
  },
  // POST /delete-device — db.js:10020 · حذف جهاز (أرشفة إن كان عليه بيع)
  'POST delete-device': {
    method: 'POST',
    async run(ctx, request) {
      const p = (await readBody(request)) || {};
      return json(ctx.miscOps.deleteDevice(p, actorOf(ctx)));
    },
  },
  // POST /cash-ledger — db.js:14042 · قيد يدوي في دفتر الدرج
  'POST cash-ledger': {
    method: 'POST',
    async run(ctx, request) {
      const p = (await readBody(request)) || {};
      return json(ctx.miscOps.cashLedgerPost(p, actorOf(ctx)));
    },
  },
  // POST /branches/set-device — db.js:15658 · ربط الجهاز بفرع (نقل البيانات)
  'POST branches/set-device': {
    method: 'POST',
    async run(ctx, request) {
      const p = (await readBody(request)) || {};
      return json(ctx.miscOps.setDeviceBranch(p, actorOf(ctx)));
    },
  },
  // POST /shop-email/snooze — db.js:18253 · تأجيل تنبيه بريد المحل ١٤ يومًا
  'POST shop-email/snooze': {
    method: 'POST',
    async run(ctx) { return json(ctx.miscOps.shopEmailSnooze(actorOf(ctx))); },
  },
  // POST /reminders-add · update · complete · delete — db.js:18275-18326
  'POST reminders-add': {
    method: 'POST',
    async run(ctx, request) {
      const p = (await readBody(request)) || {};
      return json(ctx.miscOps.reminderAdd(p));
    },
  },
  'POST reminders-update': {
    method: 'POST',
    async run(ctx, request) {
      const p = (await readBody(request)) || {};
      return json(ctx.miscOps.reminderUpdate(p));
    },
  },
  'POST reminders-complete': {
    method: 'POST',
    async run(ctx, request) {
      const p = (await readBody(request)) || {};
      return json(ctx.miscOps.reminderComplete(p));
    },
  },
  'POST reminders-delete': {
    method: 'POST',
    async run(ctx, request) {
      const p = (await readBody(request)) || {};
      return json(ctx.miscOps.reminderDelete(p));
    },
  },
  // POST /repair-track/enable — db.js:23921 · تفعيل متابعة الصيانة (مدير)
  'POST repair-track/enable': {
    method: 'POST',
    async run(ctx) { return json(ctx.miscOps.repairTrackEnable(actorOf(ctx))); },
  },
  // POST /assets-add — db.js:26457 · إضافة أصل ثابت (مخزن أصول)
  'POST assets-add': {
    method: 'POST',
    async run(ctx, request) {
      const p = (await readBody(request)) || {};
      return json(ctx.miscOps.assetsAdd(p, actorOf(ctx)));
    },
  },
  // POST /buy-device-from-customer — db.js:33109 · شراء جهاز من زبون
  'POST buy-device-from-customer': {
    method: 'POST',
    async run(ctx, request) {
      const p = (await readBody(request)) || {};
      return json(ctx.miscOps.buyDeviceFromCustomer(p, actorOf(ctx)));
    },
  },
  // POST /trade-in-device — db.js:33313 · جهاز استبدال (Trade-in)
  'POST trade-in-device': {
    method: 'POST',
    async run(ctx, request) {
      const p = (await readBody(request)) || {};
      return json(ctx.miscOps.tradeInDevice(p, actorOf(ctx)));
    },
  },

  // ── الفاتورة المعلّقة — db/held-invoices.js:handle (db.js:4203) ─────
  // POST /held-invoices — إنشاء فاتورة معلّقة (desktop أو mobile)
  'POST held-invoices': {
    method: 'POST',
    async run(ctx, request) {
      return heldJsonAsync(async () => {
        const p = (await readBody(request)) || {};
        return heldOf(ctx).createHeld(p, ctx.session);
      });
    },
  },
  // PUT/POST /held-settings — تعديل الإعدادات (صلاحية capabilities.canEditSettings)
  'PUT held-settings': {
    method: 'PUT',
    async run(ctx, request) {
      return heldJsonAsync(async () => {
        const p = (await readBody(request)) || {};
        return heldOf(ctx).updateHeldSettings(p, ctx.session);
      });
    },
  },
  'POST held-settings': {
    method: 'POST',
    async run(ctx, request) {
      return heldJsonAsync(async () => {
        const p = (await readBody(request)) || {};
        return heldOf(ctx).updateHeldSettings(p, ctx.session);
      });
    },
  },
  // POST /held-invoices/mark-paid-manually — إغلاق معلّقة برقم فاتورة بيع قائم
  'POST held-invoices/mark-paid-manually': {
    method: 'POST',
    async run(ctx, request) {
      return heldJsonAsync(async () => {
        const p = (await readBody(request)) || {};
        return heldOf(ctx).markPaidManually(p, ctx.session);
      });
    },
  },
  // POST /held-invoices/legacy-import — استيراد معلّقات localStorage القديمة
  'POST held-invoices/legacy-import': {
    method: 'POST',
    async run(ctx, request) {
      return heldJsonAsync(async () => {
        const p = (await readBody(request)) || {};
        return heldOf(ctx).legacyImport(p, ctx.session);
      });
    },
  },

  // ── الشراء من البائع — db/held-purchases.js:handle ──────────────────
  // POST /held-purchases — إنشاء طلب شراء (HP-…)
  'POST held-purchases': {
    method: 'POST',
    async run(ctx, request) {
      return heldJsonAsync(async () => {
        const p = (await readBody(request)) || {};
        return heldPurchasesOf(ctx).createPurchase(p, ctx.session);
      });
    },
  },
};

/**
 * مسارات بمعرّف في آخرها — شكلهم `users/12` و`held-invoices/12`.
 * `{ id }` يُمرَّر إلى المعالج في `ctx.params`.
 */
const DYNAMIC = [
  { re: /^users\/(\d+)$/, method: 'PUT', key: 'users-update' },
  { re: /^users\/(\d+)$/, method: 'DELETE', key: 'users-delete' },
  { re: /^users\/(\d+)\/permissions$/, method: 'GET', key: 'users-permissions' },
  { re: /^users\/(\d+)\/permissions$/, method: 'PUT', key: 'users-permissions-write' },
  { re: /^users\/(\d+)\/permissions$/, method: 'DELETE', key: 'users-permissions-reset' },
  // db.js:19124 — حذف قالب حركة خزنة بالمعرّف (حذف فعلي: جدول قوالب لا دفتر)
  { re: /^safe-transaction-templates\/(\d+)(?:\/.*)?$/, method: 'DELETE', key: 'safe-transaction-templates/delete' },
  // ── المحافظ والحسابات البنكية بمعرّف — db.js:41376 · 41402 · 41449 ·
  //    41643 · 41669 · 41718 ─────────────────────────────────────────
  { re: /^payment-wallets\/(\d+)$/, method: 'GET', key: 'payment-wallet-detail' },
  { re: /^payment-wallets\/(\d+)$/, method: 'PUT', key: 'payment-wallet-update' },
  { re: /^payment-wallets\/(\d+)$/, method: 'DELETE', key: 'payment-wallet-delete' },
  { re: /^bank-accounts\/(\d+)$/, method: 'GET', key: 'bank-account-detail' },
  { re: /^bank-accounts\/(\d+)$/, method: 'PUT', key: 'bank-account-update' },
  { re: /^bank-accounts\/(\d+)$/, method: 'DELETE', key: 'bank-account-delete' },
  // ── الفاتورة المعلّقة — db/held-invoices.js:handle ───────────────────
  // الأصل يفكّ المسار بـ`split('/')` فكًّا رخوًا: المعرّف `Number(parts[1])`
  // (غير الرقمي ← NaN، وcancel/extend يرجعان لـ`client_request_id` في الجسم)،
  // ومقاطع زائدة بعد الفعل تُتجاهل، والمسار كله يُصغَّر قبل المطابقة فالفعل
  // غير حسّاس لحالة الحروف. `lines` وحدها مضبوطة بعدد المقاطع: ٣ للإضافة
  // و٤ للتعديل (ورقم السطر `Number(parts[3])` أيضًا).
  { re: /^held-invoices\/([^/]+)$/, method: 'GET', key: 'held-invoices/detail' },
  { re: /^held-invoices\/([^/]+)\/claim(?:\/.*)?$/i, method: 'POST', key: 'held-claim' },
  { re: /^held-invoices\/([^/]+)\/takeover(?:\/.*)?$/i, method: 'POST', key: 'held-takeover' },
  { re: /^held-invoices\/([^/]+)\/unclaim(?:\/.*)?$/i, method: 'POST', key: 'held-unclaim' },
  { re: /^held-invoices\/([^/]+)\/cancel(?:\/.*)?$/i, method: 'POST', key: 'held-cancel' },
  { re: /^held-invoices\/([^/]+)\/extend(?:\/.*)?$/i, method: 'POST', key: 'held-extend' },
  { re: /^held-invoices\/([^/]+)\/reprice(?:\/.*)?$/i, method: 'POST', key: 'held-reprice' },
  { re: /^held-invoices\/([^/]+)\/convert(?:\/.*)?$/i, method: 'POST', key: 'held-convert' },
  { re: /^held-invoices\/([^/]+)\/lines$/i, method: 'POST', key: 'held-add-line' },
  { re: /^held-invoices\/([^/]+)\/lines\/([^/]+)$/i, method: 'PATCH', key: 'held-patch-line', second: 'lineNo' },
  { re: /^held-invoices\/([^/]+)\/lines\/([^/]+)$/i, method: 'POST', key: 'held-patch-line', second: 'lineNo' },
  { re: /^held-invoices\/([^/]+)\/lines\/([^/]+)$/i, method: 'PUT', key: 'held-patch-line', second: 'lineNo' },
  // ── الشراء من البائع: أفعال بمعرّف — db/held-purchases.js:handle ────
  { re: /^held-purchases\/(\d+)$/, method: 'GET', key: 'held-purchases/detail' },
  { re: /^held-purchases\/(\d+)\/context$/, method: 'GET', key: 'held-purchase-context' },
  { re: /^held-purchases\/(\d+)\/pay$/, method: 'POST', key: 'held-purchase-pay' },
  { re: /^held-purchases\/(\d+)\/cancel$/, method: 'POST', key: 'held-purchase-cancel' },
  // المرحلة 15 — S1: مسارات بمعرّف. `invoice` معرّفه **نصّ** (رقم فاتورة أو
  // `RET-…`)، فالقبض يبقى كما هو بلا تحويل رقمي — `raw: true`.
  // GET /invoice-number/:type — db.js:23576 · توليد رقم فاتورة من العدّاد (نصّ النوع)
  // الأصل: `route.split('/')[1]` على مسار مُصغَّر — مقاطع زائدة تُتجاهل
  // والنوع يُصغَّر (`SALE` يعمل)؛ `lower` يفعل الثاني هنا.
  { re: /^invoice-number\/([^/]+)(?:\/.*)?$/, method: 'GET', key: 'invoice-number', raw: true, lower: true },
  { re: /^purchase-invoices\/(\d+)$/, method: 'GET', key: 'purchase-invoices/detail' },
  { re: /^purchase-invoices\/(\d+)$/, method: 'PUT', key: 'purchase-invoices/edit' },
  { re: /^purchase-invoices\/(\d+)$/, method: 'DELETE', key: 'purchase-invoices/delete' },
  { re: /^purchase-invoices\/(\d+)\/cancel$/, method: 'PUT', key: 'purchase-invoices/cancel' },
  { re: /^purchases\/(\d+)$/, method: 'DELETE', key: 'purchase-delete' },
  { re: /^accessory-history\/([^/]+)$/, method: 'GET', key: 'accessory-history', raw: true },
  { re: /^accessory-movements\/(\d+)$/, method: 'DELETE', key: 'accessory-movement-delete' },
  { re: /^device-history\/([^/]+)$/, method: 'GET', key: 'device-history', raw: true },
  { re: /^repair-part-history\/([^/]+)$/, method: 'GET', key: 'repair-part-history', raw: true },
  { re: /^invoice\/([^/]+)(?:\/.*)?$/, method: 'GET', key: 'invoice', raw: true },
  // ── الإكسسوارات بمعرّف — db.js:26245 · 26802 · 26865 · 26931 ──────
  // `GET /accessories/:id` **يستثني** `/movements` عندهم صراحةً
  // (`!route.includes('/movements')`) لأن له معالجه المستقل؛ والنمط هنا
  // `(\d+)$` فلا يطابق `/movements` أصلًا — نفس النتيجة بلا شرط نصّي.
  { re: /^accessories\/(\d+)$/, method: 'GET', key: 'accessory-detail' },
  { re: /^accessories\/(\d+)$/, method: 'PUT', key: 'accessory-update' },
  { re: /^accessories\/(\d+)$/, method: 'PATCH', key: 'accessory-update' }, // barcode-generator short_code
  { re: /^accessories\/(\d+)$/, method: 'DELETE', key: 'accessory-delete' },
  { re: /^accessories\/(\d+)\/add-quantity$/, method: 'POST', key: 'accessory-add-quantity' },
  { re: /^accessories\/(\d+)\/damage$/, method: 'POST', key: 'accessory-damage' },
  // ── الأجهزة المسروقة وإعداد الباركود — db.js:23655 · 23792 · 23821 · 35223 ──
  // `check-imei` بلا معرّف مرفوض في المعالج نفسه (طول < 10)، فلا نمط بلا
  // معرّف — والأصل كذلك: شرطه `route.startsWith('check-imei/')`.
  { re: /^check-imei\/([^/]+)$/, method: 'GET', key: 'check-imei', raw: true },
  { re: /^blacklist\/(.*)$/, method: 'PUT', key: 'blacklist-update', raw: true },
  { re: /^blacklist\/(.*)$/, method: 'DELETE', key: 'blacklist-delete', raw: true },
  // ── الجهاز بمعرّف — db.js:5420 · 5430 ──────────────────────────────
  // الأصل يقرأ `route.match(/^devices\/\d+$/)` للفعلين، فالنمط واحد والمفتاح
  // يختلف بالفعل. و`/scrap` لا يطابق `(\d+)$` فلا يتعارض معه.
  // POST /branch-requests/:id/cancel · /decline — db.js:16084 · 16097.
  // الأصل يقرأ `route.split('/')[1]` بعد `endsWith('/cancel')`، فالنمط هنا
  // يحمل المقطع نفسه ولا يقبل `/cancel` بلا معرّف.
  // الأصل startsWith/endsWith ويقرأ split('/')[1] (db.js:16115/16128):
  // مقطع غير رقمي أو زائد لا يمنع الوصول، وposInt يحسم (parseInt).
  { re: /^branch-requests\/(.+)\/cancel$/, method: 'POST', key: 'branch-request-cancel', raw: true },
  { re: /^branch-requests\/(.+)\/decline$/, method: 'POST', key: 'branch-request-decline', raw: true },
  { re: /^branch-requests\/(cancel)$/, method: 'POST', key: 'branch-request-cancel', raw: true },
  { re: /^branch-requests\/(decline)$/, method: 'POST', key: 'branch-request-decline', raw: true },
  // POST /branch-transfers/:id/receive — db.js:16195 · الأصل يقرأ
  // `route.split('/')[1]` بعد `endsWith('/receive')`، فالنمط يحمل المقطع
  // نفسه ولا يقبل `/receive` بلا معرّف.
  { re: /^branch-transfers\/([^/]+)(?:\/[^/]+)*\/receive$/, method: 'POST', key: 'branch-transfer-receive', raw: true },
  { re: /^devices\/(\d+)$/, method: 'GET', key: 'device-detail' },
  { re: /^devices\/(\d+)$/, method: 'PATCH', key: 'device-short-code' },
  // POST /devices/:id/scrap — db.js:5457 · تعليم تالف: خصم مخزون وسجل هالك،
  // بلا حركة خزينة (التلف ليس نقدًا خرج).
  { re: /^devices\/(\d+)\/scrap$/, method: 'POST', key: 'device-scrap' },
  { re: /^barcode-config\/([a-z]+)$/, method: 'PUT', key: 'barcode-config-update', raw: true },
  // PUT /settings/:key — `raw: true` **ضروري**: المفتاح حساس لحالة الحروف
  // (`companyName` ≠ `companyname`)، والتطبيع كان يكتب مفتاحًا لا يقرأه أحد
  // ويرجّع 200 كأنه نجح (db.js:24062).
  { re: /^settings\/([^/]+)(?:\/.*)?$/, method: 'PUT', key: 'settings-update', raw: true },
  { re: /^invoice-counters\/([a-z_]+)$/, method: 'PUT', key: 'invoice-counter-update', raw: true },
  // ── قطع الصيانة بمعرّف — db.js:40300 · 40382 · 40440 ──────────────
  { re: /^repair-parts\/(\d+)$/, method: 'GET', key: 'repair-part-detail' },
  { re: /^repair-parts\/(\d+)\/restore$/, method: 'POST', key: 'repair-part-restore' },
  { re: /^repair-parts\/([^/]+)$/, method: 'PUT', key: 'repair-part-update', raw: true },
  { re: /^repair-parts\/([^/]+)$/, method: 'DELETE', key: 'repair-part-delete', raw: true },
  { re: /^repair-parts\/(\d+)\/adjust$/, method: 'POST', key: 'repair-part-adjust' },
  { re: /^repair-parts\/(\d+)\/damage$/, method: 'POST', key: 'repair-part-damage' },
  { re: /^repair-parts-movements\/(\d+)$/, method: 'DELETE', key: 'repair-part-movement-delete' },
  // ── المخازن بمعرّف والتحويلات — db.js:25299 · 25431 · 25473 · 26106 · 30337 ──
  // `warehouse-transfers/bulk` مفتاح ثابت (ROUTES_METHOD) فلا يطابق `(\d+)$`.
  { re: /^warehouses\/(\d+)$/, method: 'GET', key: 'warehouse-detail' },
  { re: /^warehouses\/(\d+)$/, method: 'PUT', key: 'warehouse-update' },
  { re: /^warehouses\/(\d+)$/, method: 'DELETE', key: 'warehouse-delete' },
  { re: /^warehouse-transfers\/(\d+)$/, method: 'GET', key: 'warehouse-transfer-detail' },
  { re: /^warehouse-items\/([^/]+)(?:\/.*)?$/, method: 'GET', key: 'warehouse-items-detail', raw: true },
  // ── الموظفون بمعرّف — db.js:21716 · 21785 · 22014 · 22306 · 22312 · 22318
  //    · 22340 · 22399 · 22457 · 22523 · 22542 · 22548 · 22557 · 22656 · 22962 ──
  //    كلها POST بمعرّف في المقطع الثاني، فالاسم هو ما يميّزها لا الفعل.
  { re: /^employee-update\/([^/]+)(?:\/.*)?$/, method: 'POST', key: 'employee-update', raw: true },
  { re: /^employee-delete\/([^/]+)(?:\/.*)?$/, method: 'POST', key: 'employee-delete', raw: true },
  { re: /^employee-salary-delete\/([^/]+)(?:\/.*)?$/, method: 'POST', key: 'employee-salary-delete', raw: true },
  { re: /^employee-salary-deduction-delete\/([^/]+)(?:\/.*)?$/, method: 'POST', key: 'employee-salary-deduction-delete', raw: true },
  { re: /^employee-salary-pay\/([^/]+)(?:\/.*)?$/, method: 'POST', key: 'employee-salary-pay', raw: true },
  { re: /^employee-attendance-delete\/(.+)$/, method: 'POST', key: 'employee-attendance-delete', raw: true },
  { re: /^attendance-session-update\/([^/]+)(?:\/.*)?$/, method: 'POST', key: 'attendance-session-update', raw: true },
  { re: /^attendance-session-delete\/([^/]+)(?:\/.*)?$/, method: 'POST', key: 'attendance-session-delete', raw: true },
  { re: /^employee-advance-approve\/([^/]+)(?:\/.*)?$/, method: 'POST', key: 'employee-advance-approve', raw: true }, // Batch15: prefix+posInt
  { re: /^employee-advance-reject\/([^/]+)(?:\/.*)?$/, method: 'POST', key: 'employee-advance-reject', raw: true }, // Batch15: prefix+posInt
  { re: /^employee-advance-pay\/([^/]+)(?:\/.*)?$/, method: 'POST', key: 'employee-advance-pay', raw: true }, // Batch15: prefix+posInt
  { re: /^employee-advance-delete\/([^/]+)(?:\/.*)?$/, method: 'POST', key: 'employee-advance-delete', raw: true }, // Batch15: prefix+posInt
  { re: /^employee-deduction-delete\/(.+)$/, method: 'POST', key: 'employee-deduction-delete', raw: true },
  { re: /^employee-bonus-delete\/(.+)$/, method: 'POST', key: 'employee-bonus-delete', raw: true },
  { re: /^employee-vacation-approve\/([^/]+)(?:\/.*)?$/, method: 'POST', key: 'employee-vacation-approve', raw: true },
  { re: /^employee-vacation-reject\/([^/]+)(?:\/.*)?$/, method: 'POST', key: 'employee-vacation-reject', raw: true },
  { re: /^employee-vacation-delete\/([^/]+)(?:\/.*)?$/, method: 'POST', key: 'employee-vacation-delete', raw: true },
  // ── الجرد — db.js:41834-42691 ──────────────────────────────────────
  // `items/:itemId` تحمل معرّفين، فالثاني يُسمّى `itemId` صراحةً.
  { re: /^stocktakes\/(\d+)$/, method: 'GET', key: 'stocktake-detail' },
  { re: /^stocktakes\/(\d+)$/, method: 'DELETE', key: 'stocktake-delete' },
  { re: /^stocktakes\/(\d+)\/items$/, method: 'GET', key: 'stocktake-items' },
  { re: /^stocktakes\/(\d+)\/items\/(\d+)$/, method: 'PUT', key: 'stocktake-item-update', second: 'itemId' },
  { re: /^stocktakes\/(\d+)\/count$/, method: 'POST', key: 'stocktake-count' },
  { re: /^stocktakes\/(\d+)\/count-batch$/, method: 'POST', key: 'stocktake-count-batch' },
  { re: /^stocktakes\/(\d+)\/status$/, method: 'PUT', key: 'stocktake-status' },
  { re: /^stocktakes\/(\d+)\/zero-uncounted$/, method: 'POST', key: 'stocktake-zero-uncounted' },
  { re: /^stocktakes\/(\d+)\/commit-counted$/, method: 'POST', key: 'stocktake-commit-counted' },
  { re: /^stocktakes\/(\d+)\/complete$/, method: 'POST', key: 'stocktake-complete' },
  { re: /^stocktakes\/(\d+)\/variance-report$/, method: 'GET', key: 'stocktake-variance-report' },
  // ── الصيانة بمعرّف — db.js:35067 · 35114 · 35262 · 35336 · 35365 · 35559
  //    · 36855 · 38963 · 39234 · 40474. الأنماط الأكثر تحديدًا أولًا.
  //  ✍️ الأفعال على التذكرة: PUT/DELETE + الأجزاء الخاصة (status, payments,
  //     events, total_cost). كلها في `DYNAMIC_ROUTES` أسفل الملف.
  { re: /^repairs\/(\d+)\/status$/, method: 'PUT', key: 'repair-status' },
  { re: /^repairs\/(\d+)\/warranty$/, method: 'PUT', key: 'repair-warranty' },
  { re: /^repairs\/(\d+)\/payments$/, method: 'POST', key: 'repair-payment-add' },
  { re: /^repairs\/(\d+)\/events$/, method: 'POST', key: 'repair-event-add' },
  { re: /^repairs\/(\d+)\/total_cost$/, method: 'PUT', key: 'repair-total-cost' },
  { re: /^repairs\/(\d+)$/, method: 'PUT', key: 'repair-update' },
  { re: /^repairs\/(\d+)$/, method: 'DELETE', key: 'repair-delete' },
  { re: /^repairs\/by-barcode(?:\/(.*))?$/, method: 'GET', key: 'repair-by-barcode', raw: true },
  { re: /^repairs\/day-locked\/([^/]+)$/, method: 'GET', key: 'repair-day-locked', raw: true },
  { re: /^repairs\/invoices\/([^/]+)$/, method: 'GET', key: 'repair-invoice-detail', raw: true },
  { re: /^repairs\/(\d+)\/adjustments$/, method: 'GET', key: 'repair-adjustments' },
  { re: /^repairs\/(\d+)\/aggregates$/, method: 'GET', key: 'repair-aggregates' },
  { re: /^repairs\/(\d+)\/events$/, method: 'GET', key: 'repair-events' },
  { re: /^repairs\/(\d+)\/payments$/, method: 'GET', key: 'repair-payments' },
  { re: /^repairs\/(\d+)\/parts$/, method: 'GET', key: 'repair-parts-list' },
  // POST /repairs/:id/parts/reserve — db.js:40840 (`raw`: posInt يردّ نصًّا خامًا)
  { re: /^repairs\/([^/]+)\/parts\/reserve$/, method: 'POST', key: 'repair-part-reserve', raw: true },
  // ── أفعال التذكرة التسعة — backend/repair-ticket-actions.js ─────────
  { re: /^repairs\/(\d+)\/create-adjustment$/, method: 'POST', key: 'repair-create-adjustment' },
  { re: /^repairs\/(\d+)\/generate-invoice$/, method: 'POST', key: 'repair-generate-invoice' },
  { re: /^repairs\/(\d+)\/parts\/cancel$/, method: 'POST', key: 'repair-part-cancel' },
  { re: /^repairs\/(\d+)\/parts\/price$/, method: 'POST', key: 'repair-part-price' },
  { re: /^repairs\/(\d+)\/parts\/damaged$/, method: 'POST', key: 'repair-part-damaged' },
  { re: /^repairs\/(\d+)\/parts\/damage-charge$/, method: 'POST', key: 'repair-part-damage-charge' },
  { re: /^repairs\/(\d+)\/redeem-loyalty$/, method: 'POST', key: 'repair-redeem-loyalty' },
  { re: /^repairs\/(\d+)\/refund$/, method: 'POST', key: 'repair-refund' },
  { re: /^repairs\/(\d+)\/payments\/(\d+)$/, method: 'PUT', key: 'repair-payment-edit', second: 'paymentId' },
  // shift-closings/:id/details — db.js:19786: أي فعل، المعرّف parseInt
  // (غير الرقمي 400 داخل المعالج)، والمقاطع الزائدة تُتجاهل.
  { re: /^shift-closings\/([^/]+)(?:\/.*)?$/, method: 'GET', key: 'shift-closing-details', raw: true },
  { re: /^shift-closings\/([^/]+)(?:\/.*)?$/, method: 'POST', key: 'shift-closing-details', raw: true },
  { re: /^shift-closings\/([^/]+)(?:\/.*)?$/, method: 'PUT', key: 'shift-closing-details', raw: true },
  { re: /^shift-closings\/([^/]+)(?:\/.*)?$/, method: 'PATCH', key: 'shift-closing-details', raw: true },
  { re: /^shift-closings\/([^/]+)(?:\/.*)?$/, method: 'DELETE', key: 'shift-closing-details', raw: true },
  { re: /^repair-day-closings\/(\d+)\/details$/, method: 'GET', key: 'repair-day-closing-details' },
  { re: /^repairs\/(\d+)$/, method: 'GET', key: 'repair-detail' },
  // ── الأقساط بمعرّف — db.js:24244 · 24265 · 24482 · 24594 · 24813 ──
  { re: /^installment-plans\/(\d+)$/, method: 'GET', key: 'installment-plan-detail' },
  { re: /^installment-pay\/(\d+)$/, method: 'POST', key: 'installment-pay' },
  { re: /^installment-update\/(\d+)$/, method: 'POST', key: 'installment-update' },
  { re: /^installment-delete\/(\d+)$/, method: 'POST', key: 'installment-delete' },
  { re: /^installment-settle\/(\d+)$/, method: 'POST', key: 'installment-settle' },
  // ── عمليات المبيعات — db.js:8143 · 8192 (`raw`: الكود نصّ قد يبدأ بصفر) ──
  // الأصل يقرأ الكود من المقطع الثاني في المسار الأصلي الحالة ويتجاهل ما
  // بعده — فالكود يحتفظ بحالته (يُردّ كما هو في رسائل الخطأ) والمقاطع
  // الزائدة لا تُسقط المسار.
  { re: /^return-lookup\/([^/]+)(?:\/.*)?$/, method: 'GET', key: 'return-lookup', raw: true },
  { re: /^invoice-by-code\/([^/]+)(?:\/.*)?$/, method: 'GET', key: 'invoice-by-code', raw: true },
  // ── حذف جهاز مؤرشف — db.js:10068 · `device/:id` (مفرد، غير `devices/:id`) ──
  { re: /^device\/([^/]+)(?:\/.*)?$/, method: 'DELETE', key: 'device-delete', raw: true },
];

/** أفعال المسارات الديناميكية — تُسجَّل في نفس خريطة المسارات. */
const DYNAMIC_ROUTES = {
  // ── الشراء من البائع: أفعال بمعرّف — db/held-purchases.js:handle ────
  'held-purchase-context': {
    method: 'GET',
    async run(ctx) { return heldJson(() => heldPurchasesOf(ctx).purchaseContext(ctx.params.id, ctx.session)); },
  },
  'held-purchase-pay': {
    method: 'POST',
    async run(ctx, request) {
      return heldJsonAsync(async () => {
        const p = (await readBody(request)) || {};
        return heldPurchasesOf(ctx).payPurchase(ctx.params.id, p, ctx.session);
      });
    },
  },
  'held-purchase-cancel': {
    method: 'POST',
    async run(ctx, request) {
      return heldJsonAsync(async () => {
        const p = (await readBody(request)) || {};
        return heldPurchasesOf(ctx).cancelPurchase(ctx.params.id, p, ctx.session);
      });
    },
  },

  // ── الفاتورة المعلّقة: أفعال بمعرّف — db/held-invoices.js:handle ────
  'held-claim': {
    method: 'POST',
    async run(ctx) { return heldJson(() => heldOf(ctx).claimHeld(ctx.params.id, ctx.session)); },
  },
  'held-takeover': {
    method: 'POST',
    async run(ctx) { return heldJson(() => heldOf(ctx).claimHeld(ctx.params.id, ctx.session, { takeover: true })); },
  },
  'held-unclaim': {
    method: 'POST',
    async run(ctx) { return heldJson(() => heldOf(ctx).unclaimHeld(ctx.params.id, ctx.session)); },
  },
  'held-cancel': {
    method: 'POST',
    async run(ctx, request) {
      return heldJsonAsync(async () => {
        const p = (await readBody(request)) || {};
        return heldOf(ctx).cancelHeld(ctx.params.id, p, ctx.session);
      });
    },
  },
  'held-extend': {
    method: 'POST',
    async run(ctx, request) {
      return heldJsonAsync(async () => {
        const p = (await readBody(request)) || {};
        return heldOf(ctx).extendHeld(ctx.params.id, p, ctx.session);
      });
    },
  },
  'held-reprice': {
    method: 'POST',
    async run(ctx) { return heldJson(() => heldOf(ctx).repriceHeld(ctx.params.id, ctx.session)); },
  },
  'held-convert': {
    method: 'POST',
    async run(ctx) { return heldJson(() => heldOf(ctx).convertToCart(ctx.params.id, ctx.session)); },
  },
  'held-add-line': {
    method: 'POST',
    async run(ctx, request) {
      return heldJsonAsync(async () => {
        const p = (await readBody(request)) || {};
        return heldOf(ctx).addLine(ctx.params.id, p, ctx.session);
      });
    },
  },
  'held-patch-line': {
    method: 'PATCH',
    async run(ctx, request) {
      return heldJsonAsync(async () => {
        const p = (await readBody(request)) || {};
        return heldOf(ctx).patchLine(ctx.params.id, ctx.params.lineNo, p, ctx.session);
      });
    },
  },

  // DELETE /safe-transaction-templates/:id — db.js:19124
  'safe-transaction-templates/delete': {
    method: 'DELETE',
    async run(ctx) { return json(ctx.safe.templateDelete(ctx.params.id)); },
  },

  // ── المحافظ بمعرّف — db.js:41376 · 41402 · 41449 ──────────────────
  'payment-wallet-detail': {
    method: 'GET',
    async run(ctx) { return json(ctx.paymentWallets.getWallet(ctx.params.id)); },
  },
  'payment-wallet-update': {
    method: 'PUT',
    async run(ctx, request) {
      const p = await readBody(request);
      return json(ctx.paymentWallets.updateWallet(ctx.params.id, p, actorOf(ctx)));
    },
  },
  'payment-wallet-delete': {
    method: 'DELETE',
    async run(ctx) { return json(ctx.paymentWallets.removeWallet(ctx.params.id, actorOf(ctx))); },
  },

  // ── الحسابات البنكية بمعرّف — db.js:41643 · 41669 · 41718 ─────────
  'bank-account-detail': {
    method: 'GET',
    async run(ctx) { return json(ctx.paymentWallets.getBankAccount(ctx.params.id)); },
  },
  'bank-account-update': {
    method: 'PUT',
    async run(ctx, request) {
      const p = await readBody(request);
      return json(ctx.paymentWallets.updateBankAccount(ctx.params.id, p, actorOf(ctx)));
    },
  },
  'bank-account-delete': {
    method: 'DELETE',
    async run(ctx) { return json(ctx.paymentWallets.removeBankAccount(ctx.params.id, actorOf(ctx))); },
  },

  // POST /branch-requests/:id/cancel — db.js:16084 · الطالب وحده يلغي
  'branch-request-cancel': {
    method: 'POST',
    async run(ctx) {
      return branchReqJson(() => ctx.branchRequests.cancel(ctx.params.id, {
        userId: ctx.session ? ctx.session.userId : null,
      }));
    },
  },

  // POST /branch-requests/:id/decline — db.js:16097 · الفرع المطلوب منه وحده
  'branch-request-decline': {
    method: 'POST',
    async run(ctx, request) {
      const p = await readBody(request);
      return branchReqJson(() => ctx.branchRequests.decline(ctx.params.id, p, {
        userId: ctx.session ? ctx.session.userId : null,
        username: ctx.session ? ctx.session.username : null,
      }));
    },
  },

  // POST /branch-transfers/:id/receive — db.js:16195 · استلام شحنة بين فرعين.
  // المدير وحده (كما `requireAdmin` عندهم): الاستلام يدخل بضاعة مخزنًا.
  'branch-transfer-receive': {
    method: 'POST',
    async run(ctx, request) {
      const no = adminOnly(ctx); if (no) return no;
      const p = await readBody(request);
      return branchTransferJson(() => ctx.branchTransfers.receive(ctx.params.id, p, actorOf(ctx)));
    },
  },

  // PUT /users/:id — db.js:23373 · تعديل حساب، وكلمة المرور بنفس مسار الدخول
  'users-update': {
    method: 'PUT',
    async run(ctx, request) {
      // دور admin حصرًا فوق صلاحية users/write المركزية: دور مخصّص
      // بصلاحية كتابة لا يرقّي نفسه/غيره ولا يحذف. والفاعل يمرّ
      // ليُحبس مدير الفرع في فرعه (لا شركة ولا فرع آخر).
      const no = adminOnly(ctx); if (no) return no;
      const p = await readBody(request);
      const r = ctx.auth.adminUpdateUser(ctx.params.id, p, actorOf(ctx));
      if (!r.ok) return fail(r.error, r.status);
      return json({ success: true, changed: r.changed });
    },
  },

  // GET /users/:id/permissions — db.js:23449 · تبويب «الصلاحيات».
  //
  // عندهم: `{success, permissions, isCustom, roleTemplate, availableTemplates}`
  // — و`permissions` تُقرأ من `user_permissions` إن وُجد صفّ، وإلا قالب الدور.
  // الاستثناء الفردي في `user_permissions` يتقدّم على قالب الدور،
  // و`isCustom` تقول الحقيقة في الحالتين.
  'users-permissions': {
    method: 'GET',
    async run(ctx) {
      const no = adminOnly(ctx); if (no) return no;
      const user = ctx.auth.userById(ctx.params.id);
      if (!user) return fail('المستخدم غير موجود', 404);
      const bound = Number(ctx.session && ctx.session.branchId) || 0;
      if (bound > 0 && Number(user.branch_id) !== bound) {
        return fail('المستخدم ده مش تابع لفرعك', 403);
      }
      const templates = {};
      for (const r of ctx.auth.roles()) templates[r.name] = r.permissions;
      return json({
        success: true,
        permissions: ctx.auth.permissionsFor(user),
        isCustom: Boolean(ctx.auth.customPermissions && ctx.auth.customPermissions(user.id)),
        roleTemplate: user.role_name,
        availableTemplates: templates,
      });
    },
  },

  // PUT /users/:id/permissions — db.js:23472 · استثناءات فردية في
  // `user_permissions` بتحقق صارم ضد التصعيد (auth.setUserPermissions).
  'users-permissions-write': {
    method: 'PUT',
    async run(ctx, request) {
      const no = adminOnly(ctx); if (no) return no;
      const p = await readBody(request);
      const r = ctx.auth.setUserPermissions(
        ctx.params.id, p && p.permissions, actorOf(ctx));
      if (!r.ok) return fail(r.error, r.status);
      return json({ success: true, permissions: r.permissions, isCustom: true });
    },
  },

  // DELETE /users/:id/permissions — db.js:23505 · إرجاع لقالب الدور.
  'users-permissions-reset': {
    method: 'DELETE',
    async run(ctx) {
      const no = adminOnly(ctx); if (no) return no;
      const r = ctx.auth.resetUserPermissions(ctx.params.id, actorOf(ctx));
      if (!r.ok) return fail(r.error, r.status);
      return json({ success: true, isCustom: false });
    },
  },

  // DELETE /users/:id — db.js:23520 · يرفض حذف النفس وآخر مدير
  'users-delete': {
    method: 'DELETE',
    async run(ctx) {
      const no = adminOnly(ctx); if (no) return no;
      const r = ctx.auth.adminDeleteUser(
        ctx.params.id, ctx.session ? ctx.session.userId : 0, actorOf(ctx));
      if (!r.ok) return fail(r.error, r.status);
      return json({ success: true });
    },
  },

  // ══════════════════════════════════════════════════════════════════
  // المرحلة 15 — S1: مسارات التقارير بمعرّف.
  // ══════════════════════════════════════════════════════════════════

  // GET /purchase-invoices/:id — db.js:30509 (4.3.1) · `{invoice, items}`
  // `url` لنطاق أصناف العرض كما الأصل؛ عزل الترويسة لغير الرئيسي في db-views.
  'purchase-invoices/detail': {
    method: 'GET',
    async run(ctx, _request, url) {
      const r = ctx.views.purchaseInvoice(ctx.params.id, url);
      if (r && r.__status) return fail(r.error, r.__status);
      return json(r);
    },
  },

  // PUT /purchase-invoices/:id — db.js:31357 · تعديل فاتورة توريد (مدير فقط)
  'purchase-invoices/edit': {
    method: 'PUT',
    async run(ctx, request) {
      const no = adminOnly(ctx); if (no) return no;
      const p = await readBody(request);
      return json(ctx.purchases.editInvoice(ctx.params.id, p, actorOf(ctx)));
    },
  },

  // PUT /purchase-invoices/:id/cancel — db.js:31380 · إلغاء (accessories/write)
  'purchase-invoices/cancel': {
    method: 'PUT',
    async run(ctx) {
      const denial = authz.check(ctx.session ? ctx.session.permissions : null, 'accessories', 'PUT');
      if (denial) return fail(denial.error, denial.status);
      return json(ctx.purchases.cancelInvoice(ctx.params.id, actorOf(ctx)));
    },
  },

  // DELETE /purchase-invoices/:id — db.js:31466 · حذف بعكس كامل (مدير فقط)
  'purchase-invoices/delete': {
    method: 'DELETE',
    async run(ctx) {
      const no = adminOnly(ctx); if (no) return no;
      return json(ctx.purchases.deleteInvoice(ctx.params.id, actorOf(ctx)));
    },
  },

  // DELETE /purchases/:id — db.js:11738 · حذف توريد جهاز بعكس كامل (مدير فقط)
  'purchase-delete': {
    method: 'DELETE',
    async run(ctx) {
      const no = adminOnly(ctx); if (no) return no;
      return json(ctx.purchases.deletePurchase(ctx.params.id, actorOf(ctx)));
    },
  },

  // GET /accessory-history/:id — db.js:10828
  'accessory-history': {
    method: 'GET',
    async run(ctx) {
      const r = ctx.views.accessoryHistory(ctx.params.id);
      if (r && r.__status) return fail(r.error, r.__status);
      return json(r);
    },
  },

  // DELETE /accessory-movements/:id — db.js:31576 · حذف توريد سريع بعكس
  // كامل، للمديرين فقط (البوابة: accessories/delete، والداخل: admin).
  'accessory-movement-delete': {
    method: 'DELETE',
    async run(ctx) {
      const r = ctx.accessories.movementDelete(ctx.params.id, {
        userId: ctx.session ? ctx.session.userId : null,
        username: ctx.session ? ctx.session.username : null,
        role: ctx.session ? ctx.session.role : null,
        branchId: ctx.session && ctx.session.branchId ? ctx.session.branchId : 1,
      });
      if (r && r.status && r.body) return json(r.body, r.status);
      return json(r);
    },
  },

  // ── قطع الصيانة بمعرّف — db.js:40300 · 40382 · 40440 ─────────────

  // PUT /repair-parts/:id — db.js:40300 · جزئي
  'repair-part-detail': {
    method: 'GET',
    async run(ctx) { return json(ctx.repairParts.detail(ctx.params.id, actorOf(ctx))); },
  },

  'invoice-counter-update': {
    method: 'PUT',
    async run(ctx, request) {
      const p = await readBody(request);
      return json(ctx.miscOps.invoiceCounterUpdate(ctx.params.id, p, actorOf(ctx)));
    },
  },

  'repair-warranty': {
    method: 'PUT',
    async run(ctx, request) {
      const p = await readBody(request);
      return json(ctx.repairs.setWarranty(ctx.params.id, p, actorOf(ctx)));
    },
  },

  'repair-part-update': {
    method: 'PUT',
    async run(ctx, request) {
      const p = await readBody(request);
      return json(ctx.repairParts.update(ctx.params.id, p, {
        userId: ctx.session ? ctx.session.userId : null,
        username: ctx.session ? ctx.session.username : null,
      }));
    },
  },

  // DELETE /repair-parts/:id — db.js:40382 · مدير + فحص الاستخدام
  'repair-part-delete': {
    method: 'DELETE',
    async run(ctx) {
      return json(ctx.repairParts.remove(ctx.params.id, {
        userId: ctx.session ? ctx.session.userId : null,
        role: ctx.session ? ctx.session.role : null,
      }));
    },
  },

  // POST /repair-parts/:id/restore — db.js:40577 (NEW 4.3.1 M205).
  // Central gate already enforced repairs/write (POST); handler additionally
  // requires repairs/delete permission + admin role, as the original does.
  'repair-part-restore': {
    method: 'POST',
    async run(ctx) {
      const denial = authz.check(ctx.session ? ctx.session.permissions : null,
        `repair-parts/${ctx.params.id}/restore`, 'DELETE');
      if (denial) return fail(denial.error, denial.status);
      const admin = adminOnly(ctx);
      if (admin) return admin;
      return json(ctx.repairParts.restore(ctx.params.id, {
        userId: ctx.session ? ctx.session.userId : null,
        role: ctx.session ? ctx.session.role : null,
        branchId: currentBranchId(ctx.app.db),
      }));
    },
  },

  // POST /repair-parts/:id/adjust — db.js:40440 · فرق مُوقَّع، والكمية لا تسلب
  'repair-part-adjust': {
    method: 'POST',
    async run(ctx, request) {
      const p = await readBody(request);
      return json(ctx.repairParts.adjust(ctx.params.id, p, {
        userId: ctx.session ? ctx.session.userId : null,
        branchId: currentBranchId(ctx.app.db),
      }));
    },
  },

  // POST /repair-parts/:id/damage — db.js:5515 · حركة damaged + صفّ هالك
  'repair-part-damage': {
    method: 'POST',
    async run(ctx, request) {
      const p = await readBody(request);
      return json(ctx.repairParts.damage(ctx.params.id, p, {
        userId: ctx.session ? ctx.session.userId : null,
        username: ctx.session ? ctx.session.username : null,
        branchId: ctx.session ? ctx.session.branchId : 1,
      }));
    },
  },

  // DELETE /repair-parts-movements/:id — db.js:40204 · عكس التوريد السريع
  // (مدير فقط): كمية + خزنة + دين مورد في معاملة واحدة.
  'repair-part-movement-delete': {
    method: 'DELETE',
    async run(ctx) {
      return json(ctx.repairParts.deleteMovement(ctx.params.id, {
        userId: ctx.session ? ctx.session.userId : null,
        role: ctx.session ? ctx.session.role : null,
      }));
    },
  },

  // ── المخازن بمعرّف والتحويلات — db.js:25299 · 25431 · 25473 · 26106 · 30337 ──
  'warehouse-detail': {
    method: 'GET',
    async run(ctx) { return json(ctx.warehouses.get(ctx.params.id)); },
  },

  'warehouse-update': {
    method: 'PUT',
    async run(ctx, request) {
      const p = await readBody(request);
      return json(ctx.warehouses.update(ctx.params.id, p, {
        userId: ctx.session ? ctx.session.userId : null,
      }));
    },
  },

  // الحذف الناعم: عند وجود أصناف يردّ 200 بـ`needs_confirmation` لا 409 —
  // الشاشة تعرض تأكيدًا ثانيًا ثم تنادي بـ`?force=1` (دلالة الأصل).
  'warehouse-delete': {
    method: 'DELETE',
    async run(ctx, _request, url) {
      return json(ctx.warehouses.remove(ctx.params.id, {
        force: url.searchParams.get('force') === '1',
      }, { userId: ctx.session ? ctx.session.userId : null }));
    },
  },

  'warehouse-transfer-detail': {
    method: 'GET',
    async run(ctx) { return json(ctx.warehouses.getTransfer(ctx.params.id)); },
  },

  'warehouse-items-detail': {
    method: 'GET',
    async run(ctx, _request, url) {
      const denial = authz.check(ctx.session ? ctx.session.permissions : null, 'inventory', 'GET');
      if (denial) return fail(denial.error, denial.status);
      const id = parseInt(ctx.params.id, 10);
      // posInt عندهم يرمي Response يبتلعه catch فيردّ 500 فارغًا.
      if (!Number.isFinite(id) || id <= 0) return json({}, 500);
      return json(ctx.warehouses.warehouseItems(id, url));
    },
  },

  // ── الإكسسوار بمعرّف — db.js:26245 · 26802 · 26865 · 26931 ────────
  // الجسم في `AccessoryBackend`؛ هنا نقل الحمولة والردّ فقط.

  // GET /accessories/:id — db.js:26245 · `{accessory}` مع اسم المورد وهاتفه
  'accessory-detail': {
    method: 'GET',
    async run(ctx) { return json(ctx.accessories.get(ctx.params.id, actorOf(ctx))); },
  },

  // GET /devices/:id — db.js:5420 · الصفّ الخام كما في القاعدة.
  'device-detail': {
    method: 'GET',
    async run(ctx) { return json(ctx.devices.deviceRow(ctx.params.id)); },
  },

  // PATCH /devices/:id — db.js:5430 · `short_code` وحده.
  'device-short-code': {
    method: 'PATCH',
    async run(ctx, request) {
      const p = await readBody(request);
      return json(ctx.devices.updateShortCode(ctx.params.id, p));
    },
  },

  // POST /devices/:id/scrap — db.js:5457 · `{ reason }` → `{ ok, loss }`.
  'device-scrap': {
    method: 'POST',
    async run(ctx, request) {
      const p = await readBody(request);
      return json(ctx.devices.scrapDevice(ctx.params.id, p, {
        userId: ctx.session ? ctx.session.userId : null,
        username: ctx.session ? ctx.session.username : null,
      }));
    },
  },

  // PUT /accessories/:id — db.js:26802 · تحديث جزئي: المرسل فقط
  'accessory-update': {
    method: 'PUT',
    async run(ctx, request) {
      const p = await readBody(request);
      return json(ctx.accessories.update(ctx.params.id, p, actorOf(ctx)));
    },
  },

  // DELETE /accessories/:id — db.js:26931 · حذف ناعم + طابور سحابي
  'accessory-delete': {
    method: 'DELETE',
    async run(ctx) {
      return json(ctx.accessories.remove(ctx.params.id, actorOf(ctx)));
    },
  },

  // POST /accessories/:id/add-quantity — db.js:26865
  'accessory-add-quantity': {
    method: 'POST',
    async run(ctx, request) {
      const p = await readBody(request);
      return json(ctx.accessories.addQuantity(ctx.params.id, p, actorOf(ctx)));
    },
  },

  // POST /accessories/:id/damage — db.js:5501 · تعليم تالف/هالك: خصم مخزون
  // وسجل هالك، بلا حركة خزينة. حارس الحجز المعلّق يرجع {status, body}.
  'accessory-damage': {
    method: 'POST',
    async run(ctx, request) {
      const p = await readBody(request);
      const r = ctx.accessories.damage(ctx.params.id, p, actorOf(ctx));
      if (r && r.status && r.body) return json(r.body, r.status);
      return json(r);
    },
  },

  // ── فحص IMEI والبلاك ليست بمعرّف — db.js:23655 · 23792 · 23821 · 35223 ──

  // GET /check-imei/:imei — db.js:23655 · `raw` لأن الـIMEI نصّ قد يبدأ بصفر
  'check-imei': {
    method: 'GET',
    async run(ctx) { return json(ctx.guard.checkImei(ctx.params.id)); },
  },

  // PUT /blacklist/:id — db.js:23792 · تحديث جزئي
  'blacklist-update': {
    method: 'PUT',
    async run(ctx, request) {
      const p = await readBody(request);
      return json(ctx.guard.update(ctx.params.id, p, {
        userId: ctx.session ? ctx.session.userId : null,
      }));
    },
  },

  // DELETE /blacklist/:id — db.js:23821 · حذف حقيقي
  'blacklist-delete': {
    method: 'DELETE',
    async run(ctx) {
      return json(ctx.guard.remove(ctx.params.id, {
        userId: ctx.session ? ctx.session.userId : null,
      }));
    },
  },

  // PUT /barcode-config/:type — db.js:35223 · النوع من ثلاثة، ثم مدير
  'barcode-config-update': {
    method: 'PUT',
    async run(ctx, request) {
      const p = await readBody(request);
      return json(ctx.guard.updateBarcodeConfig(ctx.params.id, p, {
        role: ctx.session ? ctx.session.role : null,
        branchId: ctx.session ? ctx.session.branchId : 1,
      }));
    },
  },

  // PUT /settings/:key — db.js:24053 · مفتاح واحد بقيمته.
  // `ctx.params.id` من المسار الخام (حالة الحروف محفوظة)، و`p.key` يتقدّم عليه.
  'settings-update': {
    method: 'PUT',
    async run(ctx, request) {
      const p = await readBody(request);
      return settingsJson(() => ctx.settings.updateOne(ctx.params.id, p, actorOfSettings(ctx)));
    },
  },

  // GET /device-history/:id — db.js:10868
  'device-history': {
    method: 'GET',
    async run(ctx) {
      const r = ctx.views.deviceHistory(ctx.params.id);
      if (r && r.__status) return fail(r.error, r.__status);
      return json(r);
    },
  },

  // GET /repair-part-history/:id — db.js:10781
  'repair-part-history': {
    method: 'GET',
    async run(ctx) {
      const r = ctx.views.repairPartHistory(ctx.params.id);
      if (r && r.__status) return fail(r.error, r.__status);
      return json(r);
    },
  },

  // GET /invoice/:number — db.js:8234 · رقم الفاتورة نصّ، وقد يكون `RET-…`
  'invoice': {
    method: 'GET',
    async run(ctx) {
      const r = ctx.views.invoiceByNumber(ctx.params.id);
      if (r && r.__status) return fail(r.error, r.__status);
      return json(r);
    },
  },

  // ── الموظفون بمعرّف — db.js:21716-22962 ───────────────────────────
  // كلها POST بمعرّف، والجسر هنا يقرأ الجسم ويمرّر الفاعل من الجلسة.
  'employee-update': {
    method: 'POST',
    async run(ctx, request) {
      return employeeJsonAsync(async () => ctx.employees.update(employeeIdParam(ctx), await readBody(request), actorOf(ctx)));
    },
  },

  'employee-delete': {
    method: 'POST',
    async run(ctx) { return employeeJson(() => ctx.employees.remove(employeeIdParam(ctx), actorOf(ctx))); },
  },

  'employee-salary-delete': {
    method: 'POST',
    async run(ctx) {
      return employeeJson(() => ctx.employees.salaryDelete(ctx.params.id, actorOf(ctx)));
    },
  },

  'employee-salary-deduction-delete': {
    method: 'POST',
    async run(ctx) {
      return employeeJson(() => ctx.employees.salaryDeductionDelete(ctx.params.id));
    },
  },

  'employee-salary-pay': {
    method: 'POST',
    async run(ctx, request) {
      const p = await readBody(request).catch(() => ({}));
      return employeeJson(() => ctx.employees.salaryPay(ctx.params.id, p, actorOf(ctx)));
    },
  },

  'employee-attendance-delete': {
    method: 'POST',
    async run(ctx) {
      return employeeJson(() => ctx.employees.attendanceDelete(ctx.params.id, actorOf(ctx)));
    },
  },

  'attendance-session-update': {
    method: 'POST',
    async run(ctx, request) {
      const p = await readBody(request);
      return employeeJson(() => ctx.employees.attendanceSessionUpdate(ctx.params.id, p));
    },
  },

  'attendance-session-delete': {
    method: 'POST',
    async run(ctx) {
      return employeeJson(() => ctx.employees.attendanceSessionDelete(ctx.params.id));
    },
  },

  'employee-advance-approve': {
    method: 'POST',
    async run(ctx) { return advanceJson(() => ctx.employees.advanceApprove(ctx.params.id)); },
  },

  'employee-advance-reject': {
    method: 'POST',
    async run(ctx) { return advanceJson(() => ctx.employees.advanceReject(ctx.params.id)); },
  },

  'employee-advance-pay': {
    method: 'POST',
    async run(ctx, request) {
      const p = await readBody(request);
      return advanceJson(() => ctx.employees.advancePay(ctx.params.id, p));
    },
  },

  'employee-advance-delete': {
    method: 'POST',
    async run(ctx) {
      return advanceJson(() => ctx.employees.advanceDelete(ctx.params.id, actorOf(ctx)));
    },
  },

  'employee-deduction-delete': {
    method: 'POST',
    async run(ctx) {
      return employeeJson(() => ctx.employees.deductionDelete(ctx.params.id, actorOf(ctx)));
    },
  },

  'employee-bonus-delete': {
    method: 'POST',
    async run(ctx) { return employeeJson(() => ctx.employees.bonusDelete(ctx.params.id)); },
  },

  'employee-vacation-approve': {
    method: 'POST',
    async run(ctx) { return employeeJson(() => ctx.employees.vacationApprove(employeeIdParam(ctx))); },
  },

  'employee-vacation-reject': {
    method: 'POST',
    async run(ctx) { return employeeJson(() => ctx.employees.vacationReject(employeeIdParam(ctx))); },
  },

  'employee-vacation-delete': {
    method: 'POST',
    async run(ctx) { return employeeJson(() => ctx.employees.vacationDelete(employeeIdParam(ctx))); },
  },

  // ── الجرد بمعرّف — db.js:41834-42691 ──────────────────────────────
  'stocktake-detail': {
    method: 'GET',
    async run(ctx) { return json(ctx.stocktakes.detail(ctx.params.id)); },
  },

  'stocktake-items': {
    method: 'GET',
    async run(ctx, request, url) { return json(ctx.stocktakes.items(ctx.params.id, url)); },
  },

  'stocktake-item-update': {
    method: 'PUT',
    async run(ctx, request) {
      const p = await readBody(request);
      return json(ctx.stocktakes.updateItem(ctx.params.id, ctx.params.itemId, p, actorOf(ctx)));
    },
  },

  'stocktake-count': {
    method: 'POST',
    async run(ctx, request) {
      const p = await readBody(request);
      return json(ctx.stocktakes.count(ctx.params.id, p, actorOf(ctx)));
    },
  },

  'stocktake-count-batch': {
    method: 'POST',
    async run(ctx, request) {
      const p = await readBody(request);
      const out = ctx.stocktakes.countBatch(ctx.params.id, p, ctx.session);
      if (out && out.__status) return json(out.body, out.__status);
      return json(out);
    },
  },

  'stocktake-status': {
    method: 'PUT',
    async run(ctx, request, url) {
      const p = await readBody(request);
      return json(ctx.stocktakes.setStatus(ctx.params.id, p.status, actorOf(ctx), url));
    },
  },

  'stocktake-zero-uncounted': {
    method: 'POST',
    async run(ctx) { return json(ctx.stocktakes.zeroUncounted(ctx.params.id, actorOf(ctx))); },
  },

  'stocktake-commit-counted': {
    method: 'POST',
    async run(ctx, request) {
      const p = await readBody(request).catch(() => ({}));
      return json(ctx.stocktakes.commitCounted(ctx.params.id, p, actorOf(ctx)));
    },
  },

  'stocktake-complete': {
    method: 'POST',
    async run(ctx) { return json(ctx.stocktakes.complete(ctx.params.id, actorOf(ctx))); },
  },

  'stocktake-delete': {
    method: 'DELETE',
    async run(ctx) { return json(ctx.stocktakes.remove(ctx.params.id, actorOf(ctx))); },
  },

  'stocktake-variance-report': {
    method: 'GET',
    async run(ctx) { return json(ctx.stocktakes.varianceReport(ctx.params.id)); },
  },

  // ── الصيانة بمعرّف — db.js:35114 · 35262 · 35336 · 35365 · 35559 · 36855
  //    · 39234 · 38963 · 40474 ────────────────────────────────────────
  'repair-by-barcode': {
    method: 'GET',
    async run(ctx) { return json(ctx.repairs.byBarcode(ctx.params.id)); },
  },

  'repair-day-locked': {
    method: 'GET',
    async run(ctx) { return json(ctx.repairs.dayLocked(ctx.params.id)); },
  },

  'repair-invoice-detail': {
    method: 'GET',
    async run(ctx, _request, url) { return json(ctx.repairs.invoiceDetail(ctx.params.id, url)); },
  },

  'repair-detail': {
    method: 'GET',
    async run(ctx) { return json(ctx.repairs.detail(ctx.params.id)); },
  },

  'repair-adjustments': {
    method: 'GET',
    async run(ctx) { return json(ctx.repairs.adjustments(ctx.params.id)); },
  },

  'repair-aggregates': {
    method: 'GET',
    async run(ctx) { return json(ctx.repairs.aggregates(ctx.params.id)); },
  },

  'repair-events': {
    method: 'GET',
    async run(ctx) { return json(ctx.repairs.events(ctx.params.id)); },
  },

  'repair-payments': {
    method: 'GET',
    async run(ctx) { return json(ctx.repairs.payments(ctx.params.id)); },
  },

  // ── ✍️ أفعال التذكرة — db.js:35619 · 35891 · 37141 · 37337 · 36650 ──
  'repair-update': {
    method: 'PUT',
    async run(ctx, request) {
      const p = await readBody(request);
      return json(ctx.repairs.update(ctx.params.id, p, actorOf(ctx)));
    },
  },

  'repair-delete': {
    method: 'DELETE',
    async run(ctx, _request, url) { return json(ctx.repairs.remove(ctx.params.id, actorOf(ctx), url)); },
  },

  'repair-status': {
    method: 'PUT',
    async run(ctx, request) {
      const p = await readBody(request);
      return json(ctx.repairs.setStatus(ctx.params.id, p, actorOf(ctx)));
    },
  },

  'repair-payment-add': {
    method: 'POST',
    async run(ctx, request) {
      const p = await readBody(request);
      return json(ctx.repairs.addPayment(ctx.params.id, p, actorOf(ctx)));
    },
  },

  'repair-event-add': {
    method: 'POST',
    async run(ctx, request) {
      const p = await readBody(request);
      return json(ctx.repairs.addEvent(ctx.params.id, p, actorOf(ctx)));
    },
  },

  'repair-total-cost': {
    method: 'PUT',
    async run(ctx, request) {
      const p = await readBody(request);
      return json(ctx.repairs.setTotalCost(ctx.params.id, p, actorOf(ctx)));
    },
  },

  'repair-parts-list': {
    method: 'GET',
    async run(ctx) { return json(ctx.repairs.parts(ctx.params.id)); },
  },

  // POST /repairs/:id/parts/reserve — db.js:40840. أخطاؤه {error} بحالتها،
  // وposInt نصّ خام 400 (context.js:99) — لا code/details.
  'repair-part-reserve': {
    method: 'POST',
    async run(ctx, request) {
      const p = await readBody(request);
      try {
        return json(ctx.repairs.reservePart(ctx.params.id, p, actorOf(ctx)));
      } catch (e) {
        if (e && e.name === 'ReserveError') return json({ error: e.message }, e.status || 400);
        if (e instanceof BackendError && e.details && e.details.route === 'input') {
          return new Response(e.message, { status: 400 });
        }
        throw e;
      }
    },
  },

  // ── أفعال التذكرة التسعة — backend/repair-ticket-actions.js ─────────
  // ledgerActor عشان فحص employees/write في خصم القطعة التالفة.
  'repair-create-adjustment': {
    method: 'POST',
    async run(ctx, request) {
      const p = await readBody(request);
      return json(repairActions.createAdjustment(ctx.repairs, ctx.params.id, p, ledgerActor(ctx)));
    },
  },
  'repair-generate-invoice': {
    method: 'POST',
    async run(ctx, request) {
      const p = await readBody(request);
      return json(repairActions.generateInvoice(ctx.repairs, ctx.params.id, p, ledgerActor(ctx)));
    },
  },
  'repair-part-cancel': {
    method: 'POST',
    async run(ctx, request) {
      const p = await readBody(request);
      return json(repairActions.cancelPart(ctx.repairs, ctx.params.id, p, ledgerActor(ctx)));
    },
  },
  'repair-part-price': {
    method: 'POST',
    async run(ctx, request) {
      const p = await readBody(request);
      return json(repairActions.setPartPrice(ctx.repairs, ctx.params.id, p, ledgerActor(ctx)));
    },
  },
  'repair-part-damaged': {
    method: 'POST',
    async run(ctx, request) {
      const p = await readBody(request);
      return json(repairActions.markPartDamaged(ctx.repairs, ctx.params.id, p, ledgerActor(ctx)));
    },
  },
  'repair-part-damage-charge': {
    method: 'POST',
    async run(ctx, request) {
      const p = await readBody(request);
      return json(repairActions.setDamageCharge(ctx.repairs, ctx.params.id, p, ledgerActor(ctx)));
    },
  },
  'repair-redeem-loyalty': {
    method: 'POST',
    async run(ctx, request) {
      const p = await readBody(request);
      return json(repairActions.redeemLoyalty(ctx.repairs, ctx.params.id, p, ledgerActor(ctx)));
    },
  },
  'repair-refund': {
    method: 'POST',
    async run(ctx, request) {
      const p = await readBody(request);
      return json(repairActions.refundTicket(ctx.repairs, ctx.params.id, p, ledgerActor(ctx)));
    },
  },
  'repair-payment-edit': {
    method: 'PUT',
    async run(ctx, request) {
      const p = await readBody(request);
      return json(repairActions.editPayment(
        ctx.repairs, ctx.params.id, ctx.params.paymentId, p, ledgerActor(ctx)));
    },
  },

  'shift-closing-details': {
    method: '*',
    async run(ctx) {
      const r = ctx.views.shiftClosingDetails(ctx.params.id);
      if (r && r.__status) return fail(r.error, r.__status);
      return json(r);
    },
  },
  'repair-day-closing-details': {
    method: 'GET',
    async run(ctx) { return json(ctx.repairs.closingDetails(ctx.params.id)); },
  },

  // ── الأقساط بمعرّف — db.js:24244 · 24265 · 24482 · 24594 · 24813 ──
  'installment-plan-detail': {
    method: 'GET',
    async run(ctx, _request, url) { return json(ctx.installments.planDetail(ctx.params.id, url)); },
  },
  'installment-pay': {
    method: 'POST',
    async run(ctx, request) {
      const p = await readBody(request);
      return json(ctx.installments.pay(ctx.params.id, p, actorOf(ctx)));
    },
  },
  'installment-update': {
    method: 'POST',
    async run(ctx, request) {
      const p = await readBody(request);
      return json(ctx.installments.updatePlan(ctx.params.id, p, actorOf(ctx)));
    },
  },
  'installment-delete': {
    method: 'POST',
    async run(ctx, request) {
      const no = adminOnly(ctx); if (no) return no;
      return json(ctx.installments.deletePlan(ctx.params.id, actorOf(ctx)));
    },
  },
  'installment-settle': {
    method: 'POST',
    async run(ctx, request) {
      const p = await readBody(request);
      return json(ctx.installments.settlePlan(ctx.params.id, p, actorOf(ctx)));
    },
  },

  // GET /invoice-number/:type — db.js:23576 (ctx.params.id يحمل النوع النصّي)
  'invoice-number': {
    method: 'GET',
    async run(ctx) { return json(ctx.purchases.invoiceNumber(ctx.params.id)); },
  },

  // GET /return-lookup/:code — db.js:8143 (ctx.params.id يحمل الكود الخام)
  'return-lookup': {
    method: 'GET',
    async run(ctx) { return json(ctx.salesOps.returnLookup(ctx.params.id)); },
  },
  // GET /invoice-by-code/:code — db.js:8192
  'invoice-by-code': {
    method: 'GET',
    async run(ctx) { return json(ctx.salesOps.invoiceByCode(ctx.params.id)); },
  },

  // DELETE /device/:id — db.js:10068 · حذف نهائي لجهاز مؤرشف (بلا بيع)
  'device-delete': {
    method: 'DELETE',
    async run(ctx) { return json(ctx.miscOps.deviceDelete(ctx.params.id, actorOf(ctx))); },
  },
};

/**
 * ما يُنادى بلا جلسة.
 *
 * `login`: لا هوية بعد. `health`: فحص حياة لا يقرأ بيانات.
 * `users/setup-admin`: أول مالك — عامٌّ **فقط** ما دام لا مستخدم في
 * `auth_users`؛ وهذا هو معنى «أول تشغيل» عندهم (`db.js:4087` يفحص
 * `isSetupAlreadyDone()` قبل أن يسمح به). بعد ذلك يصبح مسارًا عاديًا.
 *
 * لا ثالث لهذين البابين: كل ما سواهما يمرّ بالجلسة أولًا، ثم بالصلاحية.
 */
const PUBLIC_ALWAYS = new Set([
  'login',
  // `auth/login` مرادف `login` في الأصل: `db.js:4212` يقرأ
  // `if ((route === 'login' || route === 'auth/login') && req.method === 'POST')`
  // — نفس المعالج لكليهما. ووضع العميل (LAN) ينادي عبر HTTP لا عبر
  // `authBridge`، فبلا هذا المدخل يرد 401 قبل أن يصل الطلب إلى معالجه.
  'auth/login',
  'health',
  // بوّابة الإقلاع: تُسأل قبل وجود أي حساب، وقبل الدخول — فعامة دائمًا.
  // (عندهم داخل الكتلة السابقة لـrequireAuth — db.js:3695 قبل 4151.)
  'settings/check-setup',
  // شاشة الدخول تنادي `users/active` قبل أي جلسة — والأصل يعفيها من
  // `requireAuth` صراحةً (`db/middleware.js:729`).
  'users/active',
]);
const PUBLIC_UNTIL_SETUP = new Set(['users/setup-admin', 'settings/first-setup']);
// مسارات قبل بوّابة requireAuth عندهم بفعلها وحده (db.js:2434-3605):
// شاشة الترخيص تسبق الدخول، وإعداد الشبكة وفحص طوابع LAN يُسألان قبل
// الجلسة. فعل آخر على نفس المسار يسقط للبوّابة كما عندهم (401 بلا جلسة).
const PUBLIC_METHOD = new Map([
  ['license/status', 'GET'],
  ['license/machine-id', 'GET'],
  ['license/activate', 'POST'],
  ['license/start-trial', 'POST'],
  ['license/trial-status', 'GET'],
  ['license/addons', 'GET'],
  ['license/transfer-info', 'GET'],
  ['license/check-user-limit', 'GET'],
  ['license/transfer', 'POST'],
  // دخول المالك بالبريد قبل أي جلسة (PRE_GATE عندهم) — خنقه داخله.
  ['auth/owner-login', 'POST'],
  // الإعداد الأول: status قراءة حالة، وcreate-admin حارسه عدد
  // المستخدمين داخل المعالج (403 بعد أول مستخدم).
  ['setup/status', 'GET'],
  ['setup/create-admin', 'POST'],
  // أقفال السجلات: حراس الجلسة/المدير داخل المعالجات كما عندهم،
  // وcheck بلا جلسة أصلًا.
  ['api/lock/acquire', 'POST'],
  ['api/lock/release', 'POST'],
  ['api/lock/check', 'GET'],
  ['api/lock/list', 'GET'],
  // configure مهجور بلا كتابة عندهم — ردّه الصريح قبل الجلسة.
  ['api/network/configure', 'POST'],
  ['api/network/current-config', 'GET'],
  // PRE_GATE عندهم (db/middleware.js:592) بلا فحص جلسة داخل المعالج،
  // واكتشاف الشبكة قبل الدخول يناديه — عام محليًا بـGET وحده؛ الحماية
  // من أجهزة LAN في HOST_ONLY (net/pairing.js) لا في بوابة الجلسة.
  ['api/network/local-ips', 'GET'],
  // ping/client-info: اكتشاف مضيف قبل الدخول، ردّ مقتضب بلا أسرار.
  ['api/network/ping', 'GET'],
  ['api/network/client-info', 'GET'],
  // register-client: اقتران قبل الدخول بـPIN المضيف (محدود المعدّل عنده).
  ['api/network/register-client', 'POST'],
  ['api/sync/check', 'POST'],
  // set-login أثناء الإعداد الأول بلا جلسة؛ بعد الإعداد المدير فقط داخل المعالج.
  ['mobile-link/set-login', 'POST'],
  // واجهة متجر العميل: زائر بلا حساب. الحماية: بوابة المتجر المفتوح،
  // سقوف طلبات معلّقة، idempotency، ولا بيانات حساسة في الردود.
  // على LAN يظل اقتران الجهاز مطلوبًا قبل الوصول أصلًا (net/pairing).
  ['storefront/catalog', 'GET'],
  ['storefront/item', 'GET'],
  ['storefront/cart', 'POST'],
  ['storefront/checkout', 'POST'],
  ['storefront/order', 'GET'],
  // حالة/زرع البيانات التجريبية قبل الدخول؛ الزرع نفسه يرفض أي قاعدة
  // غير فارغة، وبعد وجود مستخدمين يقرأ الجلسة ويشترط المدير.
  ['demo/status', 'GET'],
  ['demo/seed', 'POST'],
]);

/**
 * مسارات يعفيها الأصل من فحص الصلاحية المركزي (`db.js:4179-4187`).
 *
 *  • جلسة/دخول: `auth/verify` · `auth/verify-admin` · `session/keepalive` ·
 *    `users/update-login` — أي مستخدم مسجَّل يناديها.
 *  • بوّابة PRE_GATE: `system-info` (يكتفي بمصادقة) و`clear-all-data`
 *    (مصادقة + مدير داخلها) — عندهم تُعالَج **قبل** `requirePermission`.
 *
 * بدون هذا الإعفاء كان الكاشير يُرفض بـ403 عند `auth/verify-admin` رغم أن
 * الأصل يسمح له بها صراحةً (هي أداة الكاشير لتأكيد مدير قبل عملية حساسة).
 */
const AUTHZ_SKIP = new Set([
  // PRE_GATE عندهم (middleware.js:586): حراسها داخل المعالج (مدير/رئيسي).
  'create-backup', 'backup-history',
  'auth/verify', 'auth/verify-admin', 'session/keepalive',
  // db.js:4189 يعفي logout/auth/logout من الصلاحية المركزية (الجلسة لازمة
  // فقط) — بدونها الكاشير يُرفض 403 ولا تُدمَّر جلسته أصلًا.
  'auth/logout', 'logout',
  'users/active', 'system-info', 'clear-all-data',
  // ربط الموبايل: حراسه داخل المعالجات (مدير/إعداد أول)، لا صلاحية مركزية.
  'mobile-link/status', 'mobile-link/set-login', 'mobile-link/generate',
  'mobile-link/legacy-credentials', 'mobile-link/invite', 'mobile-link/reset',
  'mobile-link/link-by-code',
  // المحدّث: حارسه مدير داخل المعالج، لا صلاحية مركزية.
  'update/check', 'update/download', 'update/install',
  // البيانات التجريبية: حراسها داخل المعالجات (فارغة/مدير/علم demo).
  'demo/status', 'demo/seed', 'demo/reset',
  // أقفال السجلات PRE_GATE عندهم: جلسة/مدير داخل المعالج، لا مورد
  // صلاحية مركزي — وإلا رُفض الكاشير صاحب القفل نفسه بـ403.
  'api/lock/acquire', 'api/lock/release', 'api/lock/check', 'api/lock/list',
]);
// إعفاءات بفعل واحد: عندهم `users/update-login` معفاة بفعلها PUT وحده
// (db.js:4192) و`users/setup-admin` قبل البوابة بـPOST وحده (db.js:4093) —
// أفعال أخرى على نفس المسار تمرّ بفحص الصلاحية كأي مسار (users/write...).
const AUTHZ_SKIP_METHOD = new Map([
  ['users/update-login', 'PUT'],
  ['users/setup-admin', 'POST'],
  ['settings/first-setup', 'POST'],
]);

/**
 * أسماء بديلة لمسارات — اسمان عندهم، معالج واحد عندنا.
 *
 * `auth/login` ليس مسارًا ثانيًا: `db.js:4212` يقرأ الاسمين في شرط واحد
 * ويمرّرهما إلى نفس الجسم. تسجيله في `ROUTES` نسخةً ثانية كان يعني كودًا
 * مكرّرًا لا تناديه الشجرة (t74). البديل هنا: الاسم يُحلّ إلى مفتاحه قبل
 * البحث، فيصل إلى المعالج الوحيد بلا نسخة.
 *
 * لا يُضاف اسم هنا إلا بدليل سطري من الأصل يقرأ الاسمين معًا.
 */
const ALIASES = new Map([
  ['auth/login', 'login'],
  // db.js:4344: `logout` و`auth/logout` معالج واحد.
  ['logout', 'auth/logout'],
]);

/**
 * @param {{backend: Function, counter: Function}} deps
 *   backend() → {app, slice, returns, devices, clients, inventory, views, auth}
 *   counter(route, method, kind) → void   (يُحصي كل طلب للإقلاع)
 */
function createElosDb(deps) {
  const counter = deps.counter || (() => {});

  // نافذة التنصيب: تُفتح ١٥ دقيقة فقط عند نجاح إنشاء أول مالك في
  // هذه العملية، وتُغلق بنجاح set-login أو بانتهائها. بها يمرّ سيكل
  // الشاشة (setup-admin ← first-setup ← set-login بلا جلسة) دون أن
  // تبقى المسارات عامة لمجرد ضياع علامة الإعداد مع مستخدمين قائمين
  // (استعادة نسخة قديمة كانت تفتح الإعداد والربط لأي منادٍ).
  let setupWindow = null; // { until, firstSetupDone }
  const setupWindowActive = () => Boolean(setupWindow && Date.now() < setupWindow.until);

  // حدّ المعدل عندهم (db.js:2373-2421 + db/middleware.js:1023): المفتاح
  // الجلسة وحدها لا المسار، الكتابة 200/دقيقة (1000 لمسارات الاستيراد،
  // و100/30ث للبيع/المرتجع/حذف البيع)، وقراءة sales/accessory-movements/
  // repair-parts-sales ‏500/دقيقة. مسارات الترخيص مستثناة. OPTIONS عندنا
  // فحص CORS محلي لا طلب بيانات، فلا يُحتسب.
  const rateLimitStore = new Map();
  function checkRateLimit(sessionId, route, maxRequests, windowMs) {
    const critical = ['sell', 'return-sale', 'delete-sale'].includes(route);
    const actualMax = critical ? Math.floor(maxRequests / 2) : maxRequests;
    const actualWindow = critical ? Math.floor(windowMs / 2) : windowMs;
    const now = Date.now();
    const key = sessionId || 'anonymous';
    let record = rateLimitStore.get(key);
    if (!record || now > record.resetTime) {
      record = { count: 0, resetTime: now + actualWindow };
      rateLimitStore.set(key, record);
    }
    if (record.count >= actualMax) {
      const retryAfter = Math.ceil((record.resetTime - now) / 1000);
      return {
        allowed: false,
        retryAfter,
        message: `تم تجاوز الحد المسموح. يرجى المحاولة بعد ${retryAfter} ثانية`,
      };
    }
    record.count++;
    rateLimitStore.set(key, record);
    if (rateLimitStore.size > 100) {
      for (const [k, v] of rateLimitStore.entries()) {
        if (now > v.resetTime) rateLimitStore.delete(k);
      }
    }
    return { allowed: true };
  }

  /**
   * يحسم المعالج: فعلٌ إضافي على مسار مسجَّل ← مسار ثابت ← مسار بمعرّف.
   * يعيد `{run, params}` أو `null`.
   */
  // مسارات يقرأ الأصل معاملها من المسار الخام (حالة الحروف محفوظة):
  // return-lookup/invoice-by-code (db.js:8175/8224) وsettings/:key
  // (db.js:24102). التوجيه نفسه على المسار المصغَّر كما عندهم (db.js:2354).
  const PRESERVE_CASE = new Set(['return-lookup', 'invoice-by-code', 'settings-update', 'invoice']);
  function resolve(route, method, originalRoute) {
    const name = ALIASES.get(route) || route;
    const byMethod = ROUTES_METHOD[`${method} ${name}`];
    if (byMethod) return byMethod;

    const fixed = ROUTES[name];
    if (fixed && (fixed.method === method || fixed.method === '*')) return fixed;

    for (const d of DYNAMIC) {
      if (d.method !== method) continue;
      const m = d.re.exec(name);
      if (!m) continue;
      const spec = (d.key === 'held-invoices/detail' || d.key === 'held-purchases/detail') ? ROUTES[d.key] : DYNAMIC_ROUTES[d.key];
      if (!spec) continue;
      // `raw` يحفظ المقطع نصًّا: `invoice/RET-1001` ليس رقمًا.
      let rawParam = m[1];
      if (d.raw && PRESERVE_CASE.has(d.key) && originalRoute) {
        const om = new RegExp(d.re.source, 'i').exec(originalRoute);
        if (om) rawParam = om[1];
      }
      const params = { id: d.raw ? (d.lower ? rawParam.toLowerCase() : rawParam) : Number(m[1]) };
      // بعض المسارات تحمل معرّفين (`stocktakes/:id/items/:itemId`) — الاسم
      // الثاني يُعلَن في النمط نفسه، وإلا صار الرقم بلا اسم يُقرأ من `id`.
      if (d.second) params[d.second] = Number(m[2]);
      return Object.assign({}, spec, { params });
    }

    // الشراء من البائع بأفعاله الثلاثة — نسخة من توزيع الأصل
    // (`db/held-purchases.js:handle` عبر db.js:4209): المسار كله بحروف
    // صغيرة عندهم (db.js:2354)، والمعرّف يُفحص قبل الفعل (غير الرقمي
    // 400 validation)، والفعل يُقرأ من المقطع الثالث وحده فالمقاطع
    // الزائدة بعده لا تمنع التنفيذ، وما عدا ذلك يسقط لآخر المعالج
    // فيردّ 404 `Route not found` لا 501.
    if (name === 'branch-transfers/receive' && method === 'POST') {
      return Object.assign({}, DYNAMIC_ROUTES['branch-transfer-receive'], { params: { id: 'receive' } });
    }
    const heldPurchaseParts = name.toLowerCase().split('/');
    if (heldPurchaseParts[0] === 'held-purchases' && heldPurchaseParts.length >= 3) {
      const id = Number(heldPurchaseParts[1]);
      if (!Number.isInteger(id) || id <= 0) {
        return {
          method,
          params: {},
          async run() { return json({ error: 'رقم الطلب غير صحيح', error_code: 'validation' }, 400); },
        };
      }
      const action = heldPurchaseParts[2] || '';
      const key = action === 'context' && method === 'GET' ? 'held-purchase-context'
        : action === 'pay' && method === 'POST' ? 'held-purchase-pay'
          : action === 'cancel' && method === 'POST' ? 'held-purchase-cancel' : null;
      if (key) return Object.assign({}, DYNAMIC_ROUTES[key], { params: { id } });
      const lower = name.toLowerCase();
      return {
        method,
        params: {},
        async run() { return fail(`Route not found: ${lower}`, 404); },
      };
    }
    return null;
  }

  return async function handle(request) {
    let url;
    try {
      url = new URL(request.url);
    } catch (_err) {
      return fail('bad request', 400);
    }

    // `elos-db://clients?id=3` → "clients"
    // `elos-db://auth/logout`    → "auth/logout"
    // المسار يُلحق بالمضيف لأن `URL` يضع الأول في `hostname` والثاني في
    // `pathname`، وهم يكتبون المسار واحدًا في `db.js`. بدون هذا كان
    // `auth/logout` يُقرأ «auth» فلا يجد معالجه.
    if (process.env.ELOS_DEBUG_DB) process.stderr.write(`[elos-db] ${request.method} ${request.url}\n`);
    const host = String(url.hostname || '').toLowerCase();
    const rawTail = String(url.pathname || '').replace(/^\/+/, '').replace(/\/+$/, '');
    const tail = rawTail.toLowerCase();
    const route = tail ? `${host}/${tail}` : host;
    const originalRoute = rawTail ? `${host}/${rawTail}` : host;
    const method = String(request.method || 'GET').toUpperCase();

    // 🔭 نطاق الرؤية **لكل جلسة** — يُعلَّق على كائن الـurl بتاع الطلب ده.
    // على الـurl لا في متغيّر عام لأن الراوتس فيها `await`، و«الجلسة
    // الحالية» في متغيّر مشترك تتلخبط لو طلبان تداخلا؛ وكل طلب له كائن
    // url خاص به فلا سباق. (db.js:2360)
    url.__scope = viewScope.get(request.headers.get('x-session-id'));

    // الفحص المسبق لـCORS: لا عمل، ولا عدّ — ليس نداءً على سطحهم.
    if (method === 'OPTIONS') return new Response(null, { status: 204, headers: JSON_HEADERS });

    if (!route.startsWith('license/')) {
      const bulkRoutes = ['suppliers-add', 'clients-add', 'inventory-add', 'inventory-bulk-add',
        'accessories-add', 'warehouse-items', 'repair-parts', 'repair-parts-bulk-import', 'accessories-bulk-import'];
      const criticalReadRoutes = ['sales', 'accessory-movements', 'repair-parts-sales'];
      let limit = null;
      if (method !== 'GET') limit = bulkRoutes.some((br) => route.includes(br)) ? 1000 : 200;
      else if (criticalReadRoutes.some((cr) => route.includes(cr))) limit = 500;
      if (limit !== null) {
        const check = checkRateLimit(request.headers.get('x-session-id') || 'anonymous', route, limit, 60000);
        if (!check.allowed) {
          return fail(check.message, 429, {
            'Retry-After': check.retryAfter.toString(),
            'X-RateLimit-Limit': String(limit),
            'X-RateLimit-Remaining': '0',
            'X-RateLimit-Reset': new Date(Date.now() + check.retryAfter * 1000).toISOString(),
          });
        }
      }
    }

    const ctx = deps.backend();
    if (deps.lan && !ctx.lan) ctx.lan = typeof deps.lan === 'function' ? deps.lan() : deps.lan;
    const auth = ctx.auth;

    // ── البوابة: جلسة، ثم صلاحية ──────────────────────────────────
    // العامّ أثناء التنصيب مشروط بالعلامة **و**بعدم وجود مستخدمين،
    // أو بنافذة التنصيب القصيرة بعد إنشاء أول مالك (انظر setupWindow).
    // علامة ضائعة مع حسابات قائمة لا تعيد فتح الإعداد لأي منادٍ.
    let preUserCount = null;
    if (PUBLIC_UNTIL_SETUP.has(route) || route === 'mobile-link/set-login'
        || route === 'setup/create-admin') {
      try { preUserCount = ctx.auth.userCount(); } catch (_e) { preUserCount = 1; }
    }
    const windowForRoute = route === 'settings/first-setup'
      ? setupWindowActive() && !setupWindow.firstSetupDone
      : setupWindowActive();
    const needsSetup = !PUBLIC_ALWAYS.has(route) && PUBLIC_UNTIL_SETUP.has(route)
      ? !ctx.settings.isSetupCompleted() && (preUserCount === 0 || windowForRoute)
      : false;
    // health عامة بـGET فقط (خادمهم يردّ على /health بلا فعل آخر).
    const isPublic = (PUBLIC_ALWAYS.has(route) && !(route === 'health' && method !== 'GET'))
      || PUBLIC_METHOD.get(route) === method || needsSetup;

    let session = null;
    // `users/setup-admin` يقرأ الجلسة إن وُجدت حتى وهو «عام» قبل رفع
    // العلامة: معالجُه يفرّق بين لا جلسة (401) وغير مدير (403) ومدير
    // يعيد الضبط — وبلا هذا كان المدير يُرفض في منتصف التنصيب.
    if (!isPublic || route === 'users/setup-admin' || route === 'settings/first-setup' || route === 'demo/seed'
        || route === 'mobile-link/set-login' || route.startsWith('api/lock/')) {
      // requireAuth عندهم (middleware.js:749): جلسة حيّة لمستخدم معطّل/
      // محذوف ← تُحذف الجلسة والرد 403 لا 401. الفحص قبل session() لأنها
      // تحذف الصفّ عند القراءة.
      const _sid = request.headers.get('x-session-id');
      const _peek = _sid && auth.peekReject ? auth.peekReject(_sid) : null;
      // F8: keepalive نبضة لا نشاط — البوابة نفسها لا تُزلّق الخمول
      // قبل أن يصل الطلب لمعالجه (وإلا لم ينفع touch:false هناك).
      session = auth.session(_sid, route === 'session/keepalive' ? { touch: false } : undefined);
      // POST setup-admin بلا جلسة يصل معالجَه ليردّ رسالة الإعداد المكتمل
      // 401 حرفًا (db.js:4099) لا رسالة البوابة العامة.
      if (!session && !isPublic
          && !(route === 'users/setup-admin' && method === 'POST')
          && !(route === 'settings/first-setup' && method === 'POST')) {
        return _peek === 'inactive'
          ? fail('الحساب غير نشط أو محذوف', 403)
          : fail('غير مصرح - يرجى تسجيل الدخول', 401);
      }

      // صفّ مرآة في `users` لمستخدم الجلسة: `audit_log.user_id` مفتاح خارجي
      // إليه، وبلا الصفّ تسقط نسبة التدقيق لغير المدير (user_id=NULL).
      try {
        if (!session) throw new Error('no session');
        const uid = Number(session.userId);
        if (Number.isInteger(uid) && uid > 0) {
          ctx.app.db.prepare(
            `INSERT OR IGNORE INTO users (id, username, password_hash, role, is_active)
             VALUES (?, ?, '!', ?, 1)`
          ).run(uid, String(session.username || ('user' + uid)),
            ['admin', 'cashier', 'viewer'].includes(session.role) ? session.role : 'cashier');
        }
      } catch (_e) { /* المرآة لا تمنع الطلب */ }

      // إعفاءات الأصل الصريحة (db.js:4179-4187) — انظر `AUTHZ_SKIP`.
      if (session && !AUTHZ_SKIP.has(route) && AUTHZ_SKIP_METHOD.get(route) !== method
          && !route.startsWith('setup/')) {
        const denial = authz.check(session.permissions, route, method);
        if (denial) {
          // db.js:4193 — الرفض نفسه يُدقَّق.
          try {
            ctx.app.db.prepare('INSERT INTO audit_log(action, details, user_id) VALUES (?, ?, ?)')
              .run('PERMISSION_DENIED',
                JSON.stringify({ username: session.username, route, method }),
                Number.isInteger(Number(session.userId)) && Number(session.userId) > 0 ? Number(session.userId) : null);
          } catch (_e) { /* السجل لا يغيّر الرفض */ }
          return fail(denial.error, denial.status);
        }
      }
    }

    // سباق إلغاء الجلسة: التحقق الأول قبل قراءة الجسم، فطلبٌ بطيء
    // الجسم كان ينفّذ عملية حسّاسة بجلسة أُلغيت أثناء وصوله. السياسة:
    // الجسم يُستلم كاملًا (نسخة clone لا تستهلك الأصل) ثم تُعاد قراءة
    // الجلسة والصلاحية مباشرة قبل التنفيذ؛ بعدها التنفيذ متزامن في
    // معظمه فلا نقطة await بين إعادة التحقق والكتابة.
    if (session && method !== 'GET' && method !== 'HEAD') {
      const len = Number(request.headers.get('content-length')) || 0;
      if (request.body && len <= 16 * 1024 * 1024) {
        try { await request.clone().text(); } catch (_e) { /* الجسم الفاسد يعالجه المعالج */ }
      }
      const fresh = auth.session(request.headers.get('x-session-id'),
        route === 'session/keepalive' ? { touch: false } : undefined);
      if (!fresh) return fail('غير مصرح - يرجى تسجيل الدخول', 401);
      session = fresh;
      if (!AUTHZ_SKIP.has(route) && AUTHZ_SKIP_METHOD.get(route) !== method
          && !route.startsWith('setup/')) {
        const denial = authz.check(session.permissions, route, method);
        if (denial) return fail(denial.error, denial.status);
      }
    }

    const spec = resolve(route, method, originalRoute);

    if (!spec) {
      // عائلات منفّذة أصلًا لا تردّ 501 عندهم: فعلٌ خاطئ أو إجراء غير معروف
      // يسقط لآخر db.js فيردّ `404 Route not found: <route مُصغَّر>`
      // (db.js:42750) — بعد بوّابتي الجلسة والصلاحية كما هنا.
      // Batch17 expenses/closing: wrong method / unknown subroute falls
      // to end of db.js -> 404 Route not found, not 501.
      // Batch18: wrong method on implemented dashboard/reports/purchase
      // families -> 404 Route not found (union of cluster lists).
      // Batch19 cluster A: accessories فعل خاطئ (PUT/DELETE/PATCH) و
      // sales/purchases بمقطع زائد يسقطان لآخر db.js فيردّان 404 لا 501.
      if (route === 'accessories' || route.startsWith('sales/') || route.startsWith('purchases/')
        || route.startsWith('mobile-link/') || route.startsWith('storefront/')
        || route.startsWith('scanner/') || route.startsWith('wa-queue/')) {
        counter(route, method, 'implemented');
        return fail(`Route not found: ${route}`, 404);
      }
      if (['sales-general-stats', 'export-csv',
        'purchase-add', 'purchase-attachments', 'purchase-edit',
        'purchase-orders', 'purchase-orders-save', 'purchase-orders-mark-sent',
        'purchase-orders-delete',
        'expense-categories', 'expense-category-add', 'expense-category-toggle',
        'expense-recurring', 'expense-recurring-update', 'expense-recurring-generate',
        'expenses-list', 'expenses-summary', 'repair-day-closings',
        'dashboard-kpis', 'dashboard-timeseries', 'dashboard-alerts',
        'my-sales-target',
        'dashboard-extra-profits', 'general-accounts-summary', 'profit-statement',
        'vat-report', 'zakat-business-snapshot', 'sales-return-fees',
        'inventory-cost-changes'].includes(route)
        || /^repair-day-closings\//.test(route)) {
        counter(route, method, 'implemented');
        return fail(`Route not found: ${route}`, 404);
      }
      // Batch19 cluster B: devices/device/:id/invoice/:number wrong
      // method, bare device/invoice -> 404 Route not found (ref falls
      // through), not 501. Hyphenated siblings are not matched.
      if (/^(devices|device|invoice)(\/|$)/.test(route)) {
        counter(route, method, 'implemented');
        return fail(`Route not found: ${route}`, 404);
      }
      if (/^(held-invoices|invoice-by-code|return-lookup|invoice-number|stocktakes|store|store-requests|branch-requests|branch-transfers)(\/|$)/.test(route)
        || /^repair-parts(\/|$)/.test(route)
        || /^repair-parts-(bulk-import|movements)(\/|$)/.test(route)
        || /^repair-part-history(\/|$)/.test(route)
        || ['repair-parts-purchases', 'repair-parts-purchase-return',
          'repair-parts-pos-sales', 'repair-parts-sales',
          'repair-parts-sales-feed'].includes(route)) {
        counter(route, method, 'implemented');
        return fail(`Route not found: ${route.toLowerCase()}`, 404);
      }
      // Batch 9 tickets: wrong method on implemented repair routes falls
      // through to 404 in the original, except repairs/invoices +
      // repairs/attachments with GET/PUT/DELETE, which hit repairs/:id
      // first and throw posInt's raw 400 Response.
      if (['repairs', 'repairs-batch', 'repairs-customer-suggest',
        'repairs-warranty-check', 'qr'].includes(route)
        || /^repairs\/by-barcode(\/|$)/.test(route)
        || ((route === 'repairs/invoices' || route === 'repairs/attachments')
          && !['GET', 'PUT', 'DELETE'].includes(method))) {
        counter(route, method, 'implemented');
        return fail(`Route not found: ${route.toLowerCase()}`, 404);
      }
      if ((route === 'repairs/invoices' || route === 'repairs/attachments')
        && ['GET', 'PUT', 'DELETE'].includes(method)) {
        counter(route, method, 'implemented');
        return new Response('معرف التذكرة غير صحيح', { status: 400 });
      }
      // Batch 9 shift-cash: wrong method falls to repairs/:id handlers
      // (GET/PUT/DELETE -> posInt 400) or end of db.js (POST/PATCH -> 404).
      // Batch16: reserve بطريقة خاطئة/مقطع زائد يسقط لآخر db.js فيردّ 404.
      if (/^repairs\/[^/]+\/parts\/reserve(\/|$)/.test(route)) {
        counter(route, method, 'implemented');
        return fail(`Route not found: ${route.toLowerCase()}`, 404);
      }
      if (/^repairs\/(open-day|close-day|day-report|shift-cash|shift-details|shift-fund|shift-expense|shift-suppliers|shift-supplier-payment|client-batch-payment)$/.test(route)) {
        counter(route, method, 'implemented');
        if (method === 'GET' || method === 'PUT' || method === 'DELETE') {
          return new Response('معرف التذكرة غير صحيح', { status: 400 });
        }
        return fail(`Route not found: ${route.toLowerCase()}`, 404);
      }
      // Batch 9 commissions: PUT/DELETE (and GET pay-tech-commission)
      // fall to repairs/:id posInt 400; POST/PATCH -> 404.
      if (/^repairs\/(pending-commissions|pay-tech-commission|kpis|stats|damaged-parts)$/.test(route)) {
        counter(route, method, 'implemented');
        if (method === 'PUT' || method === 'DELETE'
          || (method === 'GET' && route === 'repairs/pay-tech-commission')) {
          return new Response('معرف التذكرة غير صحيح', { status: 400 });
        }
        return fail(`Route not found: ${route.toLowerCase()}`, 404);
      }
      // عائلات منفّذة أصلًا لا تردّ 501 عندهم: فعل خاطئ يسقط لآخر db.js
      // فيردّ `404 Route not found: <route>` (db.js:42750).
      // Batch16 session lifecycle: wrong method / extra segment on the
      // auth/session family falls to end of db.js -> 404 Route not found.
      if (/^(auth\/(login|verify|logout|owner-login)|login|logout|session\/keepalive|sessions|session-terminate)(\/|$)/.test(route)) {
        counter(route, method, 'implemented');
        return fail(`Route not found: ${route}`, 404);
      }
      // Batch15 employees: wrong method / unknown employee-* -> 404 Route not found
      if (/^employee(-|\/|$)/.test(route)
        || ['employees-basic', 'employees-stats'].includes(route)
        || /^drawer-employee-advance(\/|$)/.test(route)) {
        counter(route, method, 'implemented');
        return fail(`Route not found: ${route}`, 404);
      }
      if (/^(partners|partner-)/.test(route)) {
        counter(route, method, 'implemented');
        return fail(`Route not found: ${route}`, 404);
      }
      if (/^(client-statement|clients-payment|clients-payout|account-adjustment-add|account-adjustment-delete|account-receipt|account-disbursement|payment-wallets)(\/|$)/.test(route)) {
        counter(route, method, 'implemented');
        return fail(`Route not found: ${route.toLowerCase()}`, 404);
      }
      if (/^installment-(due|breakdown|pay|settle|update|delete|create|plans|stats)(\/|$)/.test(route)) {
        counter(route, method, 'implemented');
        return fail(`Route not found: ${route}`, 404);
      }
      if (/^(suppliers-payment|supplier-transactions|supplier-payments|supplier-sales-report)(\/|$)/.test(route)) {
        counter(route, method, 'implemented');
        return fail(`Route not found: ${route.toLowerCase()}`, 404);
      }
      // عائلات الإكسسوار/التجميع (batch10): فعل خاطئ يسقط لآخر db.js
      // فيردّ 404 — إلا accessories/average-prices بغير POST فيلتقطه
      // معالج accessories/:id فيردّ 500 بجسم فارغ (posInt يرمي Response).
      if (route === 'accessories/average-prices') {
        counter(route, method, 'implemented');
        return json({}, 500);
      }
      if (/^(accessories-bulk-import|accessory-movements|accessory-history|inventory-groups|inventory-group-units|inventory-skus-of|inventory-locations|product-search)(\/|$)/.test(route)) {
        counter(route, method, 'implemented');
        return fail(`Route not found: ${route}`, 404);
      }
      // Batch 13 cluster C: wrong method / unknown branch subroute -> 404
      // Route not found in the original, not 501 (known sync subroutes excluded).
      if (['branches', 'branches/current', 'branches-update', 'branches-delete',
        'branch-scope', 'branch-scopes', 'branch-search',
        // Batch14: wrong method / unknown partner-distribution subroute -> 404
        'partner-calculate-profits', 'partner-confirm-distribution',
        'partner-distribution-pay', 'partner-distribution-cancel'].includes(route)
        || /^partner-distributions\//.test(route)
        || (/^branches\//.test(route)
          && !['branches/current', 'branches/join-token', 'branches/set-sync-token',
            'branches/set-device', 'branches/join', 'branches/join-code',
            'branches/join-preview', 'branches/join-by-code'].includes(route))) {
        counter(route, method, 'implemented');
        return fail(`Route not found: ${route}`, 404);
      }
      // Batch16 account-admin: wrong method / extra segment falls to end of
      // db.js (404 Route not found), except users/:id-shaped fallthroughs:
      // DELETE users/update-login and PUT users/update-login/* hit the
      // users/:id handlers with a non-numeric id -> 404 user-not-found;
      // PUT users/setup-admin likewise (admin; cashier already gate-denied).
      if (route === 'users/update-login' && method === 'DELETE'
          || /^users\/update-login\//.test(route) && method === 'PUT'
          || route === 'users/setup-admin' && method === 'PUT') {
        counter(route, method, 'implemented');
        return fail('المستخدم غير موجود', 404);
      }
      if (['current-user-role', 'audit-log', 'users/update-login', 'users/setup-admin'].includes(route)
          || /^(current-user-role|audit-log|users\/update-login|users\/setup-admin)\//.test(route)) {
        counter(route, method, 'implemented');
        return fail(`Route not found: ${route}`, 404);
      }
      // Batch17: wrong method / extra segment falls to end of db.js
      // (404 Route not found) after auth+permission gates.
      if (/^(license\/(status|machine-id|activate|start-trial|trial-status|addons|transfer-info|check-user-limit|transfer)|wa-status|update-status|api\/sync\/check|api\/network\/(current-config|local-ips|configure)|api\/lock\/(acquire|release|check|list)|setup\/(status|create-admin)|branches\/(join-token|set-sync-token))(\/|$)/.test(route)
          || ['settings', 'settings/check-setup', 'settings/first-setup',
            'create-backup', 'backup-history', 'health'].includes(route)
          || /^(settings|create-backup|backup-history|health)\//.test(route)) {
        counter(route, method, 'implemented');
        return fail(`Route not found: ${route}`, 404);
      }
      // قسم الصيانة/المالية: فعل خاطئ على مسار معروف (خزنة/تحويلات/
      // محافظ/بيع قطعة/تتبّع صيانة/حضور/شفت مستخدم) يسقط لآخر db.js
      // فيردّ 404 Route not found لا 501 — كما أسماء ليست مسارات أصلًا
      // في هذا القسم (maintenance/repair/repairTickets/help/archive).
      // المجهول حقًّا خارج العائلات يبقى 501 صريحًا (لا نجاح وهمي).
      if (/^(safe([/-]|$)|transfer|wallet-sms|bank-accounts([/-]|$)|repair-part-sale$|repair-track\/|attendance-session|user-shift\/)/.test(route)
        || ['maintenance', 'repair', 'repairtickets', 'help', 'archive'].includes(route)) {
        counter(route, method, 'implemented');
        return fail(`Route not found: ${route}`, 404);
      }
      counter(route, method, 'stub');
      // مسارات منفَّذة بطريقة أخرى: الأصل يسقط لآخر المعالج فيردّ
      // 404 Route not found لا 501.
      if (['clients-add', 'clients-bulk-import', 'clients-delete', 'clients/top', 'blacklist',
        'purchase-invoices', 'accessory-purchases', 'suppliers-add', 'suppliers-bulk-import',
        'suppliers-update', 'suppliers-delete',
        'inventory-add', 'inventory-bulk-add', 'archive-device', 'device-brands',
        'devices/average-prices', 'check-imei',
        'inventory-min-stock', 'damaged-items', 'warehouses', 'warehouse-items',
        'shortages', 'shortages/summary', 'shortages/catalog-search',
        'warehouse-transfers/bulk',
        // Batch 12 delta-money: wrong method falls to end of db.js -> 404
        'transfers-daily-report', 'shift-close',
        // Batch 14 cluster C: partner monthly draws wrong method -> 404
        'partner-monthly-draw-set', 'partner-draws-due', 'partner-draw-pay',
        // Batch19 cluster C: users DELETE/PATCH and purchase-return
        // non-POST fall to end of db.js -> 404 Route not found.
        'users', 'purchase-return'].includes(route)
        || route.startsWith('blacklist/')
        || route.startsWith('check-imei/')
        || route.startsWith('device-history/')
        || route.startsWith('warehouse-items/')) {
        return fail(`Route not found: ${route}`, 404);
      }
      return notImplemented(route);
    }

    if (spec.blocked) {
      counter(route, method, 'blocked');
      return await spec.run({ ...ctx, params: {} }, request, url);
    }

    counter(route, method, 'implemented');
    const mutating = /^(POST|PUT|PATCH|DELETE)$/.test(method);
    const dbConn = ctx.app && ctx.app.db;
    const lastSafeEventId = () => {
      try { return dbConn.prepare('SELECT COALESCE(MAX(id), 0) AS m FROM safe_negative_events').get().m || 0; }
      catch (_e) { return 0; }
    };
    const safeEventBefore = mutating && dbConn ? lastSafeEventId() : 0;
    try {
      // فرع المستخدم يتقدّم على فرع الجهاز — يُضبط قبل التنفيذ مباشرةً،
      // وكل أجسام مسارات القراءة متزامنة فلا يتسلّل طلب بينهما.
      if (ctx.views && typeof ctx.views.useBranch === 'function') {
        ctx.views.useBranch(session ? session.branchId : 0);
      }
      const response = await spec.run(
        { ...ctx, session, setupWindow: windowForRoute, params: spec.params || {} }, request, url);
      // انتقالات نافذة التنصيب على نجاح الخطوات وحدها.
      if (response.status >= 200 && response.status < 300 && method === 'POST') {
        if ((route === 'users/setup-admin' || route === 'setup/create-admin') && preUserCount === 0) {
          setupWindow = { until: Date.now() + 15 * 60 * 1000, firstSetupDone: false };
        } else if (route === 'settings/first-setup' && setupWindowActive()) {
          setupWindow.firstSetupDone = true;
        } else if (route === 'mobile-link/set-login' && setupWindowActive()) {
          setupWindow = null;
        }
      }
      // ختم طابع الجدول لفحص LAN (db.js:43147 autoMarkModified).
      try { syncCheckOf(ctx).autoMarkModified(route, method, response.status); } catch (_e) {}
      // تحذير allow_warn عندهم header على الرد الناجح (db.js:42946-42963):
      // أحداث الرصيد السالب التي سببها هذا الطلب وحده.
      if (mutating && dbConn && response.status >= 200 && response.status < 300) {
        try {
          const events = dbConn.prepare(
            'SELECT * FROM safe_negative_events WHERE id > ? ORDER BY id'
          ).all(safeEventBefore);
          if (events.length) {
            const names = { cash: 'الكاش', mobile_wallet: 'المحفظة الإلكترونية', bank: 'الحساب البنكي' };
            const last = new Map();
            for (const ev of events) last.set(ev.wallet_id ? `id:${ev.wallet_id}` : `type:${ev.wallet_type}`, ev);
            const parts = [];
            for (const ev of last.values()) {
              let label = names[ev.wallet_type] || ev.wallet_type || 'المحفظة';
              if (ev.wallet_id) {
                const w = dbConn.prepare('SELECT name FROM payment_wallets WHERE id = ?').get(ev.wallet_id);
                if (w && w.name) label = w.name;
              }
              const bal = Number(ev.balance_after || 0).toLocaleString('en-US', {
                minimumFractionDigits: 2, maximumFractionDigits: 2,
              });
              parts.push(`«${label}» بقى ${bal} ج.م`);
            }
            const headers = new Headers(response.headers);
            headers.set('x-elos-safe-warning', encodeURIComponent('⚠️ رصيد الخزنة بالسالب: ' + parts.join(' · ')));
            return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
          }
        } catch (_e) { /* التحذير لا يمنع الرد */ }
      }
      return response;
    } catch (err) {
      return asResponse(err, route);
    } finally {
      if (ctx.views && typeof ctx.views.useBranch === 'function') ctx.views.useBranch(0);
    }
  };
}

/**
 * هل يستطيع المحلّل حسم هذا المسار؟
 *
 * المسار الثابت موجود في `ROUTES`. والمسار **بمعرّف** (`accessory-history/7`)
 * لا يظهر في `ROUTES` لأن مفتاحه النمط لا الاسم — فهو مسجَّل إذا طابق أحد
 * أنماط `DYNAMIC`. هذه دالة واحدة لمعنى «مسجَّل»، يستخدمها مولّد
 * `docs/route-reconciliation.md` كي لا يختلف التقرير عن المحلّل.
 */
function isRegistered(route) {
  if (ALIASES.has(route)) return true;
  if (Object.prototype.hasOwnProperty.call(ROUTES, route)) return true;
  // 🔴 المسار **بطريقة واحدة** يُسجَّل في `ROUTES_METHOD` لا في `ROUTES`
  //    (مثل `POST settings/first-setup` و`POST expense-category-add`).
  //    فحص `ROUTES` وحده كان يقول «غير مسجَّل» عن مسار منفَّذ ومُختبَر —
  //    قياس خاطئ يضخّم فجوة المطابقة ويجعل التقرير يتّهم الشريحة بما ليس فيها.
  for (const verb of ['GET', 'POST', 'PUT', 'PATCH', 'DELETE']) {
    if (Object.prototype.hasOwnProperty.call(ROUTES_METHOD, `${verb} ${route}`)) return true;
  }
  // المسار بمعرّف مفتاحه النمط لا الاسم — يُجرَّب كما هو ومع لاحقة معرّف.
  // والقالب النصّي (`held-invoices/:p/claim`) يُبدَّل معامله بـ0 فيُطابق regex.
  const concrete = String(route).replace(/:[A-Za-z0-9_]+/g, '0');
  return DYNAMIC.some((d) => d.re.test(route) || d.re.test(`${route}/0`)
    || d.re.test(concrete) || d.re.test(`${concrete}/0`));
}

module.exports = {
  createElosDb, ROUTES, ROUTES_METHOD, DYNAMIC, ALIASES, isRegistered,
  clientRow, inventoryRow, deviceRow, PUBLIC_ALWAYS, PUBLIC_UNTIL_SETUP, PUBLIC_METHOD,
};
