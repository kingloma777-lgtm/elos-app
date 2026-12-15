'use strict';

/**
 * إصدار الأصول: بصمة قصيرة من محتوى الملف في رابط الـ CSS والـ JS.
 *
 * السبب: الملفات تُخدم بكاش سبعة أيام. بدون بصمة في الرابط، أي متصفح زار
 * الموقع قبل تعديل يظل يستخدم النسخة القديمة أسبوعًا كاملًا — وقد حدث فعلًا:
 * اللوحة الجديدة ظهرت قديمة لأن `app.css` القديم بقي في الكاش.
 *
 * البصمة تُحسب مرة عند الإقلاع: الملفات لا تتغيّر إلا بنشر، والنشر يعيد تشغيل
 * التطبيق. فالسعر صفر تقريبًا، والمكسب أن كل تعديل يصل من أول تحديث للصفحة.
 */

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const DIR = path.join(__dirname, 'public');
const versions = new Map();

function versionOf(name) {
  if (!versions.has(name)) {
    let hash = '0';
    try {
      hash = crypto.createHash('sha256').update(fs.readFileSync(path.join(DIR, name))).digest('hex').slice(0, 10);
    } catch (_err) {
      // ملف غير موجود: لا نكسر الصفحة، والرابط يعمل بلا بصمة.
    }
    versions.set(name, hash);
  }
  return versions.get(name);
}

/** `/assets/app.css?v=1a2b3c4d5e` — اسم الملف كما هو، والبصمة بعده. */
function url(name) {
  return '/assets/' + name + '?v=' + versionOf(name);
}

module.exports = { url, versionOf };
