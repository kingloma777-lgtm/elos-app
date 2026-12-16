'use strict';
/** تطهير الهوية: بيانات الشركة الأم لا تظهر في أي سطح مقدَّم للمستخدم. */
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { scrubBrand, supportConfig, PARENT_PATTERNS } = require('../src/main/brand-scrub');
const ROOT = path.join(__dirname, '..');
const SAMPLE = [
  'ossama3abss@gmail.com', 'https://wa.me/201550320914', '+20 155 032 0914',
  'EL OS ACCOUNTING SYSTEM', 'www.elos-system.com', 'support@elos.com',
  'مواعيد الدعم: كل يوم من 12 مساءً إلى 12 صباحاً عدا الجمعة والإجازات الرسمية.',
  '<title>تسجيل الدخول • ELOS Accounting</title>',
  'هنبعت كود على <b>بريد المحل</b>، وبيه تغيّر كلمة مرور المستخدم على الجهاز ده. <b>محتاج إنترنت</b>.',
].join('\n');
test('brand-scrub: بلا ضبط دعم تيمو تختفي بيانات الشركة الأم كلها', () => {
  const out = scrubBrand(SAMPLE, supportConfig({}));
  for (const re of PARENT_PATTERNS) assert.ok(!re.test(out), `بقي نمط أم: ${re}`);
  assert.ok(!/(?<![\w-])ELOS(?![\w-])/.test(out));
  assert.ok(out.includes('غير متاحة بعد في تيمو'));
  assert.ok(!out.includes('wa.me/2'));
});
test('brand-scrub: بضبط دعم تيمو تظهر بيانات تيمو لا الأم', () => {
  const cfg = supportConfig({ TEMO_SUPPORT_EMAIL: 'help@inseka.net',
    TEMO_SUPPORT_WHATSAPP: '201000000000', TEMO_SUPPORT_HOURS: 'يوميًا 9ص–9م' });
  const out = scrubBrand(SAMPLE, cfg);
  assert.ok(out.includes('help@inseka.net') && out.includes('wa.me/201000000000'));
  assert.ok(out.includes('يوميًا 9ص–9م'));
  for (const re of PARENT_PATTERNS) assert.ok(!re.test(out), `بقي نمط أم: ${re}`);
});
test('brand-scrub: main يطهّر كل نص مقدَّم والمعرفات الداخلية تبقى', () => {
  const main = fs.readFileSync(path.join(ROOT, 'src/main/main.js'), 'utf8');
  assert.ok(main.includes("require('./brand-scrub')"));
  assert.ok(main.includes('scrubBrand('));
  const out = scrubBrand('elos-db://x elos-theme ELOS_DATA_DIR app://elos/login.html',
    supportConfig({}));
  assert.strictEqual(out, 'elos-db://x elos-theme ELOS_DATA_DIR app://elos/login.html');
});
