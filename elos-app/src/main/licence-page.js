'use strict';

/**
 * كلمة واحدة في سياسة صفحة الترخيص، وسببها.
 *
 * `license.html` عندهم تعلن سياستها بنفسها:
 *
 *   connect-src 'self' http://127.0.0.1:* http://*:48572
 *
 * وهذا ليس عيبًا في صفحتهم: هم كتبوها على أساس أن هناك خادمًا محليًا على
 * المنفذ 48572 يجيب على `license/status` و`license/activate` وغيرهما. نحن
 * لا نشغّل خادمًا — الشبكة ممنوعة في هذا التطبيق — فنعيد الطلب إلى بروتوكولنا
 * المحلي `elos-db:`. فالتعارض من عندنا، لا من عندهم.
 *
 * ولا نُصلحه بتحرير ملفهم: الملف على القرص يبقى بايتًا بايتًا كما هو، وهذا
 * ما يفحصه t204. النسخة **المخدومة** فقط تكسب `elos-db:` في `connect-src`،
 * فتُتبع إعادة التوجيه التي أدخلناها.
 *
 * ولماذا لا نُصلحه بتمرير الطلب إلى خادم حقيقي: لأن فتح مقبس على 127.0.0.1
 * هو بالضبط ما يمنعه هذا التطبيق. البديل الوحيد المسموح هو أن نسمح للصفحة
 * ببروتوكولنا.
 */

const LOCAL_SCHEME = 'elos-db:';
const MARKER = 'connect-src';

/**
 * @param {string} html محتوى `license.html` كما هو على القرص
 * @returns {string} نفسه، إلا أن `connect-src` فيه يقبل `elos-db:`
 */
function allowLocalScheme(html) {
  if (typeof html !== 'string' || !html) return html;
  if (!html.includes('Content-Security-Policy')) return html;
  // idempotent: الخدمة مرتين لا تُضيف الكلمة مرتين.
  if (html.includes(LOCAL_SCHEME)) return html;
  if (!html.includes(MARKER)) return html;
  return html.replace(/(connect-src[^;"]*)/, `$1 ${LOCAL_SCHEME}`);
}

module.exports = { LOCAL_SCHEME, allowLocalScheme };
