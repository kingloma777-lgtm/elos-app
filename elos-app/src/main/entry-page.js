'use strict';

/**
 * الوجهة الأولى — أي شاشة يفتحها المستخدم بعد الدخول.
 *
 * **المشكلة التي يحلّها هذا الملف.** قبل المرحلة 14 كان الدخول ينتهي بـ
 * `app.html` بلا مسار: الشِل يقرأ `location.hash` فلا يجد شيئًا، فيختار
 * لنفسه. عند الأدمن يقع على `home`، وعند الكاشير على `pos` — لأن كودهم
 * (`spa/app.js:311`) يكتب الهاش بنفسه لغير الأدمن. النتيجة أن **قرار
 * الوجهة كان في الريندرر**، وmain لا يعرف أين يهبط أحد.
 *
 * هنا القرار في main: أول صفحة في صلاحيات المستخدم **لها ملف على القرص**،
 * بترتيب شريطهم نفسه. وإن لم توجد واحدة، وجهة مسمّاة (`FALLBACK_ROUTE`)
 * وسطر في السجل — لا إطار فارغ.
 *
 * الملف منفصل عن `main.js` لسبب واحد: يُختبَر بلا Electron. `require`
 * لـ`main.js` يشغّل التطبيق كله؛ `require` لهذا الملف يفحص القرص فقط.
 */

const fs = require('fs');
const path = require('path');

const RENDERER = path.join(__dirname, '..', 'renderer');

/**
 * ملف الصفحة الذي يرسمه مسار — من القرص لا من التخمين.
 *
 * الشِل يرسم بعض المسارات من `pages/<route>.html` (الرئيسية `pages/home.html`،
 * والتذكيرات `pages/reminders.html`) والباقي من `<route>.html` في جذر
 * `renderer` (`pos.html`، `safe.html`، `repairs.html`). نفحص الاثنين.
 *
 * `null` تعني «لا ملف»، وهي التي تمنع الهبوط على `app.html#safe` حين يكون
 * مفتاح الصلاحية `cash.html` — وهو مفتاح بلا ملف، كما يقول `spa/app.js:644`
 * صراحةً («`index.html` و`cash.html` مالهمش ملفات»).
 */
function pageFileFor(route) {
  if (!route || !/^[a-z0-9-]+$/.test(route)) return null;
  if (fs.existsSync(path.join(RENDERER, `${route}.html`))) return `${route}.html`;
  if (fs.existsSync(path.join(RENDERER, 'pages', `${route}.html`))) return `pages/${route}.html`;
  return null;
}

/** الوجهة حين لا صفحة مسموحة موجودة. نفس ما يفعله `router.js:195` للكاشير. */
const FALLBACK_ROUTE = 'pos';

/**
 * أول صفحة في صلاحيات المستخدم لها ملف على القرص.
 *
 * الترتيب من شريطهم نفسه (`authz.gen.json.dock` — مولَّد من `app.html:1651+`
 * ويحرسه t144)، لا من قائمة نكتبها: ترتيب الشريط هو ترتيب الأهمية عندهم.
 *
 * الشرطان هما شرطا `canAccessRoute` في `spa/router.js:640`:
 *   · مفتاح الصفحة في `permissions.pages` (أو `*`)
 *   · المورد `read` في `permissions.resources` (أو `*`)
 * فلا نهبط على مسار يردّه الخادم بـ403 — وهو «إطار فارغ» بشكل آخر.
 *
 * @param {object|null} user     كائن المستخدم كما يعيده `login()`
 * @param {object} [catalogue]   محتوى `authz.gen.json` (يُقرأ افتراضيًا)
 * @returns {{route: string, file: string}|null}
 */
function landingRoute(user, catalogue) {
  const perms = (user && user.permissions) || {};
  const pages = Array.isArray(perms.pages) ? perms.pages : [];
  const resources = perms.resources || {};
  const allPages = pages.includes('*');
  const allResources = Boolean(resources['*']);

  let dock = [];
  try {
    dock = ((catalogue || require('./authz').load()).dock) || [];
  } catch (_err) {
    dock = [];
  }

  for (const item of dock) {
    if (!item || !item.route || !item.page) continue; // `help` بلا صفحة ولا مورد
    if (!allPages && !pages.includes(item.page)) continue;
    const res = item.resource;
    if (!allResources && !(res && resources[res] && resources[res].read)) continue;
    const file = pageFileFor(item.route);
    if (!file) continue;
    return { route: item.route, file };
  }
  return null;
}

/**
 * الصفحة التي تُحمَّل.
 *
 * بلا مستخدم: التنصيب إن كان الجدول فارغًا، وإلا الدخول — وهو ترتيب
 * `main/windows.js` عندهم.
 * بمستخدم: `app.html#<route>` — الهاش هو ما يقرأه راوترهم.
 *
 * @param {object|null} user
 * @param {() => number} [userCount]
 */
function entryPage(user, userCount) {
  if (!user) {
    const n = typeof userCount === 'function' ? Number(userCount()) || 0 : 0;
    return n === 0 ? 'first-setup.html' : 'login.html';
  }

  const pick = landingRoute(user);
  if (!pick) {
    process.stderr.write(
      `[entry] لا صفحة مسموحة لها ملف على القرص للمستخدم «${user.username || user.userId}»`
      + ` — الوجهة الاحتياطية «${FALLBACK_ROUTE}»\n`
    );
    return `app.html#${FALLBACK_ROUTE}`;
  }
  return `app.html#${pick.route}`;
}

module.exports = { entryPage, landingRoute, pageFileFor, FALLBACK_ROUTE };
