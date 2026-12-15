'use strict';

/**
 * أرقام حقيقية عن تطبيق سطح المكتب، تُعرض على الصفحة.
 *
 * هذه ليست أرقام تسويق. كل واحد منها مقيس من `elos-app`، ومصدره مذكور هنا
 * حتى يمكن إعادة قياسه:
 *
 *   `screens` — عدد `src/renderer/*.html` بعد استثناء شاشات الإعداد والدخول
 *   والترخيص و«قاعدة البيانات مفتوحة»: ٣٩ ملفًا − ٧ = ٣٢ شاشة.
 *   (قيس بـ`ls src/renderer/*.html | grep -vE ...`)
 *
 *   `live` — يُحسب من `MODULES` في `site-content.js` ولا يُكتب هنا، حتى لا
 *   يعلن رقمُ الصفحة وحداتٍ ليست جاهزة.
 *
 *   `routes` — المسارات المسجّلة فعلًا في `elos-db.js`، من
 *   `node tools/route-reconcile.js`: ٩٥ مسارًا.
 *
 * مدة التجربة ليست هنا: مصدرها `config/prices.json` وهو ما يمنحه الخادم.
 */
const screens = 32;
const registeredRoutes = 95;

/** عدد الوحدات الجاهزة الآن، محسوبًا من الحالة لا من نصّ. */
function liveModules(content) {
  const modules = (content && content.modules) || [];
  return modules.filter((m) => m.status === 'live').length;
}

module.exports = { screens, registeredRoutes, liveModules };
