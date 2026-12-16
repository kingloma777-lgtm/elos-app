'use strict';
/** تطهير الهوية: بيانات الشركة الأم لا تظهر في أي سطح مقدَّم للمستخدم. */
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { scrubBrand, supportConfig, PARENT_PATTERNS, TEMO_ICON_SVG, TEMO_ICON_URL } = require('../src/main/brand-scrub');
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
  // الاستعادة البريدية صارت عبر خادم تيمو: النص الأصلي صادق ويبقى.
  assert.ok(out.includes('هنبعت كود على <b>بريد المحل</b>'));
  assert.ok(!out.includes('غير متاحة بعد'));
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

test('brand-scrub: شعار البائع المرئي يُستبدل بأيقونة تيمو المملوكة', () => {
  const html = '<div class="brand-mark"><img src="assets/elos-icon-128.png" alt="ELOS"></div>';
  const out = scrubBrand(html, supportConfig({}));
  assert.ok(!out.includes('elos-icon'), 'بقي مرجع شعار البائع');
  assert.ok(out.includes(TEMO_ICON_URL) && out.includes('alt="تيمو"'));
  assert.ok(TEMO_ICON_SVG.includes('#0a1215') && TEMO_ICON_SVG.includes('#d7a13c'));
  const main = fs.readFileSync(path.join(ROOT, 'src/main/main.js'), 'utf8');
  assert.ok(main.includes("'/__owned/temo-icon.svg'") && main.includes('TEMO_ICON_SVG'));
});

test('brand-scrub: كل شعارات البائع (logo/ico/icon) تُستبدل بأيقونة تيمو', () => {
  const html = '<img src="assets/logo.png"><img src="assets/logo.ico">'
    + '<img src="./assets/elos-icon.png"><img src="assets/elos-icon-96.png">'
    + '<img src="assets/icon-48.png">';
  const out = scrubBrand(html, supportConfig({}));
  assert.ok(!/assets\/(logo|elos-icon|icon-48)/.test(out), 'بقي مرجع شعار بائع');
  assert.strictEqual(out.split(TEMO_ICON_URL).length - 1, 5);
});
test('brand-scrub: دومين متجر الشركة الأم لا يظهر', () => {
  const out = scrubBrand('https://shop.elos-store.com/r/', supportConfig({}));
  assert.ok(!out.includes('elos-store.com') && out.includes('inseka.net'));
  const store = fs.readFileSync(path.join(ROOT, 'src/backend/store.js'), 'utf8');
  const owned = fs.readFileSync(path.join(ROOT, 'src/owned-ui/store/store.js'), 'utf8');
  assert.ok(!store.includes('elos-store.com') && !owned.includes('elos-store.com'));
});
test('packaging: config runtime داخل الحزمة وعنوان الترخيص إنتاجي وعنوان النافذة تيمو', () => {
  const builder = fs.readFileSync(path.join(ROOT, 'electron-builder.yml'), 'utf8');
  assert.ok(builder.includes('- config/**'), 'config خارج الحزمة: loadKeySet سيرمي عند الإقلاع');
  const licence = JSON.parse(fs.readFileSync(path.join(ROOT, 'config/licence.json'), 'utf8'));
  assert.strictEqual(licence.baseUrl, 'https://inseka.net');
  const main = fs.readFileSync(path.join(ROOT, 'src/main/main.js'), 'utf8');
  assert.ok(!main.includes('ELOS V4'), 'عنوان نافذة الشركة الأم باقٍ');
  assert.ok(main.includes("ipcMain.on('window:minimize'"), 'تحكم النافذة غير منفّذ في main');
  const preload = fs.readFileSync(path.join(ROOT, 'src/preload/preload.js'), 'utf8');
  assert.ok(!preload.includes("stub('authBridge', 'minimizeWindow'"), 'زر تصغير صامت باقٍ');
});
test('brand-scrub: طباعة معرّف الجلسة في كونسول الريندرر محجوبة والتخزين باقٍ', () => {
  const src = [
    "console.log('[FETCH] 🔑 Session header added:', sessionId.substring(0, 16) + '...');",
    "Logger.log('[SESSION] ✅ Request:', { sessionId: sessionId.substring(0, 16) + '...' });",
    "Logger.log('[App] ✅ Session found:', sessionId.substring(0, 16) + '...');",
    "console.log('owner-login-ok:' + JSON.stringify({ sessionId: d.sessionId, user: d.user }));",
    "localStorage.setItem('sessionId', data.sessionId);",
    "options.headers['x-session-id'] = sessionId;",
  ].join('\n');
  const out = scrubBrand(src, supportConfig({}));
  assert.ok(!out.includes('sessionId.substring'), 'بقي مقطع جلسة مطبوع');
  assert.ok(!out.includes('sessionId: d.sessionId'), 'بقيت جلسة كاملة مطبوعة');
  assert.strictEqual(out.split("'<redacted>'").length - 1, 4);
  assert.ok(out.includes("localStorage.setItem('sessionId', data.sessionId)"), 'التخزين لا يُلمس');
  assert.ok(out.includes("options.headers['x-session-id'] = sessionId"), 'الهيدر لا يُلمس');
});
