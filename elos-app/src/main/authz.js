'use strict';

/**
 * فرض الصلاحية — يقرأ `authz.gen.json` ولا يخترع شيئًا.
 *
 * الملف المولَّد نسخة من `ROUTE_AUTHZ` و`getResourceFromRoute` عندهم
 * (`db/middleware.js`)، أنتجته `tools/authz-map.js`. فالسؤال «أي مورد
 * يحتاجه هذا المسار؟» جوابه من كودهم، لا من جدول نكتبه هنا.
 *
 * الترتيب نفسه الذي عندهم:
 *   ١. المدخل الصريح في السجل (`ROUTE_AUTHZ`) — أدقّ من البوادئ.
 *   ٢. قواعد البوادئ — بالترتيب الذي في الملف.
 *   ٣. `unknown` — مسار غير مصنّف: يُرفض لغير المالك ويُسجَّل.
 *
 * الفعل يُشتق من الطريقة كما في `normalizeAction` عندهم: DELETE→delete،
 * GET/HEAD→read، وما بينهما write.
 */

const path = require('path');
const fs = require('fs');

const GEN = path.join(__dirname, 'authz.gen.json');

let cache = null;

function load() {
  if (cache) return cache;
  cache = JSON.parse(fs.readFileSync(GEN, 'utf8'));
  // قواعد البوادئ مرتّبة كما وردت في الملف — لا نُعيد ترتيبها.
  cache.prefixRules = cache.prefixRules || [];
  return cache;
}

/** `GET`→read · `DELETE`→delete · غيرهما write — نفس `normalizeAction`. */
function actionFor(method) {
  const m = String(method || 'GET').toUpperCase();
  if (m === 'DELETE') return 'delete';
  if (m === 'GET' || m === 'HEAD') return 'read';
  return 'write';
}

/**
 * 🛡️ Audit-A: مسارات الحذف بـPOST (`clients-delete` وأخواتها) كانت
 * تُصنَّف write بقواعد البادئات، فدورٌ بلا صلاحية حذف (كاشير:
 * clients.delete=false) كان يحذف فعليًا. اسم المسار نفسه فعل حذف —
 * يُرقَّى الفعل إلى delete مهما كانت الطريقة.
 */
function isDeleteRoute(route) {
  const key = String(route || '');
  return /(^|[/-])delete($|[/-])/.test(key) || key.startsWith('delete-');
}

/**
 * المورد الذي يحكمه مسار.
 * يرجّع `{resource, action, source}` — و`resource: 'unknown'` يعني «غير مصنّف».
 */
function resourceFor(route, method) {
  const gen = load();
  const key = String(route || '');
  const action = isDeleteRoute(key) ? 'delete' : actionFor(method);

  // ١. مدخل صريح بالطريقة ثم بالمسار وحده — كما يفعل `getRouteAuthz` عندهم.
  const withMethod = gen.routes[`${String(method || 'GET').toUpperCase()} ${key}`];
  const bare = gen.routes[key];
  const entry = withMethod || bare;

  if (entry) {
    if (entry.session) return { resource: null, action, source: 'session', session: true };
    const first = (entry.requires || [])[0];
    if (first && first.res) {
      return {
        resource: first.res[0],
        alternatives: first.res.slice(),
        action: first.action || action,
        source: 'registry',
        clauses: entry.requires,
      };
    }
  }

  // ٢. بادئات السجل الصريح (`ROUTE_AUTHZ_PREFIX`) — **قبل** قواعد
  //    `getResourceFromRoute`، لأن `getRouteAuthz` عندهم يفحصها أولًا
  //    (`middleware.js:586-594`). وهي أدقّ: تحمل الفعل صراحةً في الغالب
  //    (`barcode-config/` ← `settings/write`)، وبعضها بلا فعل فيُشتقّ من
  //    الطريقة (`held-invoices/` ← `sales` بكل الأفعال).
  //
  //    إغفالها كان يُسقط أربع عشرة عائلة مسارات إلى `unknown` فيُرفض صاحب
  //    الصلاحية الصحيحة بـ403 — خلل حقيقي لا نقص تقرير.
  for (const rule of gen.authzPrefixRules || []) {
    if (rule.method && String(rule.method).toUpperCase() !== String(method || 'GET').toUpperCase()) continue;
    const base = String(rule.prefix || '');
    if (!(key === base || key === base.replace(/\/$/, '') || key.startsWith(base))) continue;
    const alternatives = Array.isArray(rule.res) ? rule.res.slice() : [rule.res];
    return {
      resource: alternatives[0],
      alternatives,
      action: rule.action || action,
      source: 'authz-prefix',
    };
  }

  // ٣. قواعد البوادئ — أول تطابق يفوز، بترتيب الملف.
  //
  //    القيمة قد تكون نصًّا (مورد واحد) أو مصفوفة موارد — لأن الأصل نفسه
  //    يستخدم `R(A([...], 'read'))` في `db/middleware.js:542` لمسار
  //    `check-imei/`، والمعنى هناك **OR**: يكفي أن يملك أحد الموارد.
  //    المصفوفة تبقى في `alternatives` ويحسمها `hasAny` في `check`.
  //
  //    وقاعدة تنتهي بـ`/` تحكم **جذرها** أيضًا: `check-imei/` عندهم قاعدة
  //    على مسار `check-imei/<imei>`، لكن الاسم المجرّد `check-imei` (بلا
  //    معرّف) هو المسار نفسه بلا معرّف — و`key.startsWith('check-imei/')`
  //    وحدها لا تطابقه فيسقط إلى `unknown` ويُرفض بـ403 بلا سبب. المقارنة
  //    بالجذر بعد حذف الشرطة الأخيرة تُغطّي الحالتين، ولا توسّع النطاق:
  //    `device-history` لا يطابق `device/` لأن المقارنة على الجذر بالتساوي.
  for (const [prefix, res] of gen.prefixRules) {
    if (key === prefix || key === prefix.replace(/\/$/, '') || key.startsWith(prefix)) {
      const alternatives = Array.isArray(res) ? res.slice() : [res];
      return { resource: alternatives[0], alternatives, action, source: 'prefix' };
    }
  }

  // ٤. لا تصنيف.
  return { resource: 'unknown', alternatives: ['unknown'], action, source: 'unmapped' };
}

/**
 * هل يملك صاحب `permissions` هذا المورد بهذا الفعل؟
 * نفس `hasPermission` عندهم (`middleware.js:704`):
 *   `resources['*']` → الفعل عليه؛ وإلا `resources[resource][action] === true`.
 */
function hasPermission(permissions, resource, action) {
  if (!permissions || !permissions.resources) return false;
  const res = permissions.resources;
  if (res['*']) return res['*'][action] === true;
  const one = res[resource];
  if (!one) return false;
  return one[action] === true;
}

/** هل يملك أيًّا من البدائل؟ (المصادر داخل البند الواحد OR عندهم) */
function hasAny(permissions, alternatives, action) {
  return (alternatives || []).some((r) => hasPermission(permissions, r, action));
}

/**
 * البوابة الكاملة لمسار: يرجّع `null` إن كان مسموحًا، أو `{status, error}`
 * إن كان مرفوضًا — بنفس رسالة `denied()` عندهم.
 */
function check(permissions, route, method) {
  const info = resourceFor(route, method);

  if (info.session) return null; // بيانات الجلسة نفسها — كفى أنها موجودة

  // كل بند في `requires` لازم ينجح (AND)، والبدائل داخل البند OR.
  if (info.clauses && info.clauses.length) {
    for (const clause of info.clauses) {
      const act = clause.action || info.action;
      if (!hasAny(permissions, clause.res, act)) {
        return { status: 403, error: `ليس لديك صلاحية ${LABEL[act] || act} لـ ${clause.res.join('/')}` };
      }
    }
    return null;
  }

  // البدائل OR: مسار بقاعدة بادئة من نوع `R(A([...]))` يُقبل بأي مورد منها.
  // لمسار بمورد واحد `hasAny([r], a)` تساوي `hasPermission(r, a)` حرفًا —
  // فسلوك المسارات القائمة لا يتغيّر.
  const alternatives = (info.alternatives && info.alternatives.length) ? info.alternatives : [info.resource];
  if (hasAny(permissions, alternatives, info.action)) return null;

  return {
    status: 403,
    // `denied()` عندهم (middleware.js:765): المورد المجهول يُستبدل بـ«هذه
    // الخدمة» ويبقى فعل الصلاحية في النص — لا يُحذف.
    error: info.resource === 'unknown'
      ? `ليس لديك صلاحية ${LABEL[info.action] || info.action} لـ هذه الخدمة`
      : `ليس لديك صلاحية ${LABEL[info.action] || info.action} لـ ${alternatives.join('/')}`,
  };
}

const LABEL = { read: 'القراءة', write: 'التعديل', delete: 'الحذف' };

module.exports = { load, actionFor, isDeleteRoute, resourceFor, hasPermission, hasAny, check, GEN };
