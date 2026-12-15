'use strict';

/**
 * يستخرج جدول المسارات من مرجعهم حرفًا بحرف، ويكتبه كـfixture للاختبار.
 *
 * السبب: «استخرجه كما هو» تُثبت بملف مولَّد من مصدرهم، لا بجدول أعيد كتابته
 * باليد. لو انحرف جدولنا عن مرجعهم حرفًا واحدًا، t58 يفشل.
 *
 * التشغيل: node tools/extract-routes.js <مسار spa/app.js> <ملف الخروج>
 */

const fs = require('fs');
const path = require('path');

const src = process.argv[2];
const out = process.argv[3] || path.join(__dirname, '..', 'tests', 'fixtures', 'reference-routes.json');

if (!src) {
  console.error('الاستخدام: node tools/extract-routes.js <app.js> [خروج.json]');
  process.exit(1);
}

const text = fs.readFileSync(src, 'utf8');
const start = text.indexOf('router.registerAll(');
if (start < 0) throw new Error('لا registerAll في الملف');

// من أول { بعد القوس إلى }); المطابقة
const open = text.indexOf('{', start);
let depth = 0;
let end = -1;
for (let i = open; i < text.length; i += 1) {
  const c = text[i];
  if (c === '{') depth += 1;
  else if (c === '}') {
    depth -= 1;
    if (depth === 0) { end = i; break; }
  }
}
if (end < 0) throw new Error('لم أجد نهاية الكائن');

const literal = text.slice(open, end + 1);

// eslint-disable-next-line no-new-func
const table = new Function(`return (${literal});`)();

const order = Object.keys(table);
const routes = order.map((key) => {
  const r = table[key];
  return {
    key,
    title: r.title,
    icon: r.icon,
    pageFile: r.pageFile === undefined ? null : r.pageFile,
    iframe: r.iframe === undefined ? null : r.iframe,
    preload: r.preload === true,
    keepAlive: r.keepAlive === true,
    permissions: r.permissions === undefined ? [] : r.permissions,
  };
});

const payload = {
  source: path.basename(path.dirname(src)) + '/' + path.basename(src),
  extractedFrom: 'router.registerAll({...})',
  count: routes.length,
  routes,
};

fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, JSON.stringify(payload, null, 2) + '\n', 'utf8');
console.log(`استُخرج ${routes.length} مسارًا إلى ${out}`);
