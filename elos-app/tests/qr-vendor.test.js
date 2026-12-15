'use strict';
/**
 * t-QR — مكتبة qrcode-generator تُخدَم من القرص، لا من CDN.
 *
 * العيب: `settings.html:2220` و`employees.js:4787` يطلبان
 * qrcode-generator@1.4.4 من cdn.jsdelivr.net، و`blockNetwork()` في
 * main.js يلغي كل https عدا ورقة الخطوط — فالمكتبة لا تصل أبدًا:
 * رمز الاقتران في الإعدادات يظهر «—»، ورمز ربط الموبايل يرمي
 * ReferenceError (settings-2.js:64 بلا حارس)، ورمز دعوة الموظف يختفي.
 *
 * الإصلاح على سابقة الخطوط: اعتراض المضيف والمسار بعينهما إلى مسار
 * محجوز same-origin، والملف مورّد محليًا تحت src/assets/vendor —
 * بلا لمس شجرة الريندرر وبلا فتح شبكة.
 *
 * هذا الاختبار ثابت + تنفيذ فعلي للمكتبة المورّدة في vm بنفس سطح
 * الاستدعاء الذي يستخدمه الريندرر حرفيًا. الفحص الحي في Electron
 * (ظهور الرمز في #pairingQR و#qr-canvas) يبقى خطوة تحقق يدوية/لاحقة
 * على غرار t-FONT.
 */

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const crypto = require('crypto');

const ROOT = path.join(__dirname, '..');
const SRC = path.join(ROOT, 'src');
const VENDOR_DIR = path.join(SRC, 'assets', 'vendor', 'qrcode-generator-1.4.4');
const LIB = path.join(VENDOR_DIR, 'qrcode.js');

// يُملأ بعد توريد الملف والتحقق من سلامة حزمة npm
// (qrcode-generator@1.4.4) — بصمة الملف كما وُضع على القرص،
// حتى أي انحراف لاحق يفشل بصوت عالٍ لا بصمت.
const EXPECTED_SHA256 = '18ae399f81182bc9de916e9c77b195df20cc58d6f2d55a62b085a299f1bf1780';

test('t-QR — المكتبة مورّدة محليًا برخصتها وترويستها', () => {
  assert.ok(fs.existsSync(LIB), 'src/assets/vendor/qrcode-generator-1.4.4/qrcode.js موجود');
  const src = fs.readFileSync(LIB, 'utf8');
  assert.ok(src.length > 10000, `حجم المكتبة معقول: ${src.length}`);
  assert.match(src, /Copyright \(c\) 2009 Kazuhiko Arase/, 'حقوق المؤلف في الترويسة');
  assert.match(src, /Licensed under the MIT license/, 'رخصة MIT في الترويسة');
  assert.match(src, /var qrcode = function/, 'العالمي qrcode كما يتوقعه الريندرر');

  const license = fs.readFileSync(path.join(VENDOR_DIR, 'LICENSE.txt'), 'utf8');
  assert.match(license, /MIT/, 'نص الرخصة محفوظ بجانب المكتبة');
  assert.match(license, /Kazuhiko Arase/, 'الرخصة باسم صاحبها');

  if (EXPECTED_SHA256) {
    const hash = crypto.createHash('sha256').update(fs.readFileSync(LIB)).digest('hex');
    assert.strictEqual(hash, EXPECTED_SHA256, 'بصمة الملف المورّد لم تنحرف');
  }
});

test('t-QR — سطح الاستدعاء الفعلي للريندرر يعمل: qrcode(0, M) + createImgTag', () => {
  const sandbox = {};
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(LIB, 'utf8'), sandbox, { filename: LIB });
  assert.strictEqual(typeof sandbox.qrcode, 'function', 'typeof qrcode === function');

  // settings.js:2943-2946 — رمز عنوان الاقتران
  const pairing = sandbox.qrcode(0, 'M');
  pairing.addData('http://192.168.1.10:48572');
  pairing.make();
  const pairingTag = pairing.createImgTag(5, 12);
  assert.match(pairingTag, /^<img /, 'وسم صورة كما يوضع في #pairingQR');
  assert.match(pairingTag, /data:image\/gif;base64,/, 'الصورة مضمّنة لا طلب شبكة');

  // settings-2.js:64-67 — رمز ربط الموبايل (بلا حارس في الأصل)
  const mobile = sandbox.qrcode(0, 'M');
  mobile.addData('elos-mobile-link-token-placeholder');
  mobile.make();
  assert.match(mobile.createImgTag(6, 16), /^<img /, 'وسم صورة كما يوضع في #qr-canvas');
});

test('t-QR — الاعتراض موجود وضيّق، والريندرر لم يُلمس', () => {
  const main = fs.readFileSync(path.join(SRC, 'main', 'main.js'), 'utf8');
  assert.match(main, /host === 'cdn\.jsdelivr\.net'/, 'المضيف بعينه');
  assert.match(
    main,
    /url\.pathname === '\/npm\/qrcode-generator@1\.4\.4\/qrcode\.min\.js'/,
    'المسار بعينه — لا سماح عام لـCDN'
  );
  assert.match(
    main,
    /redirectURL:\s*`\$\{APP_ORIGIN\}\/__qrcode-generator-1\.4\.4\.js`/,
    'الاعتراض إلى القرص'
  );
  assert.match(main, /'\/__qrcode-generator-1\.4\.4\.js'/, 'المسار المحجوز يُخدَم في serveRenderer');
  assert.match(main, /'vendor', 'qrcode-generator-1\.4\.4', 'qrcode\.js'/, 'من src/assets/vendor');

  // الطلبان الأصليان ما زالا كما هما في شجرتهم — الاعتراض يغطيهما معًا
  const settings = fs.readFileSync(path.join(SRC, 'renderer', 'settings.html'), 'utf8');
  assert.ok(
    settings.includes('https://cdn.jsdelivr.net/npm/qrcode-generator@1.4.4/qrcode.min.js'),
    'settings.html يطلب الرابط نفسه الذي نعترضه'
  );
  const employees = fs.readFileSync(path.join(SRC, 'renderer', 'employees.js'), 'utf8');
  assert.ok(
    employees.includes('https://cdn.jsdelivr.net/npm/qrcode-generator@1.4.4/qrcode.min.js'),
    'employees.js يطلب الرابط نفسه الذي نعترضه'
  );
});
