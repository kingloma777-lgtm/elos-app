'use strict';

/**
 * P1 — وضع الجهاز: قرار واحد على القرص، وحالة لا نصّ.
 *
 * الحادثة التي يمنعها هذا الملف: الوضع كان يعيش في `localStorage` وحده،
 * فالريندرر يقرّر وmain لا يعرف. `api.js:152` يحوّل الطلبات إلى
 * `http://<ip>:48572` في وضع العميل، و`main.js:468` يلغي كل ما ليس إلى
 * `127.0.0.1:48572` — فيموت التطبيق، ولا شيء في main يستطيع أن يعرف السبب.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { tempDir, cleanup } = require('./helpers');
const {
  createDeviceMode,
  DeviceModeError,
  MODES,
  STATE_FILE,
  DEFAULT_PORT,
} = require('../src/device-mode');

const ROOT = path.join(__dirname, '..');

function fresh(now) {
  const dir = tempDir('elos-p1-');
  const mode = createDeviceMode({ dataDir: dir, now: now || (() => Date.UTC(2026, 0, 1)) });
  return { dir, mode, done: () => cleanup(dir) };
}

test('P1.1 لا ملف ⇒ «غير مُقرَّر»، لا «مستقل»', () => {
  const f = fresh();
  try {
    const s = f.mode.current();
    assert.strictEqual(s.mode, 'unconfigured', 'غياب القرار ليس قرارًا');
    assert.strictEqual(s.host, null);
    assert.strictEqual(s.corrupt, false);
    assert.ok(!fs.existsSync(f.mode.path), 'القراءة لا تُنشئ ملفًا');
  } finally { f.done(); }
});

test('P1.2 الضبط يُحفظ على القرص بصلاحية 0600 ويُقرأ بعد إعادة التركيب', () => {
  const f = fresh();
  try {
    const res = f.mode.set('standalone');
    assert.strictEqual(res.ok, true);
    assert.strictEqual(res.changed, true);
    assert.ok(fs.existsSync(f.mode.path));

    if (process.platform !== 'win32') {
      const st = fs.statSync(f.mode.path);
      assert.strictEqual(st.mode & 0o777, 0o600, 'ملف القرار ليس للقراءة العامة');
    }

    // تركيب ثانٍ على نفس المجلد يرى القرار — لا الذاكرة
    const again = createDeviceMode({ dataDir: f.dir });
    assert.strictEqual(again.current().mode, 'standalone', 'القرار محفوظ لا في الذاكرة');
  } finally { f.done(); }
});

test('P1.3 وضع العميل بلا عنوان يُرفض', () => {
  const f = fresh();
  try {
    assert.throws(() => f.mode.set('client'), (err) => {
      assert.ok(err instanceof DeviceModeError);
      assert.strictEqual(err.code, 'MISSING_HOST');
      return true;
    });
    assert.strictEqual(f.mode.current().mode, 'unconfigured', 'الرفض لا يترك أثرًا');
  } finally { f.done(); }
});

test('P1.4 العنوان يُتحقَّق: لا مخطَّط ولا منفذ داخل العنوان ولا IPv4 خارج المدى', () => {
  const f = fresh();
  try {
    for (const bad of ['http://192.168.1.5', '192.168.1.5:48572', '192.168.1', '999.1.1.1', 'a b', '']) {
      assert.throws(() => f.mode.set('client', { host: bad }), (err) => {
        assert.ok(['INVALID_ADDRESS', 'MISSING_HOST'].includes(err.code), `${bad} ⇒ ${err.code}`);
        return true;
      });
    }
    // الصالح يُقبل، والمنفذ الافتراضي هو نفسه في api.js وfirst-setup-screen.js
    const ok = f.mode.set('client', { host: '192.168.1.5' });
    assert.strictEqual(ok.ok, true);
    assert.deepStrictEqual(f.mode.current().host, { address: '192.168.1.5', port: DEFAULT_PORT });
    assert.strictEqual(DEFAULT_PORT, 48572, 'رقم المنفذ من الشيفرة القائمة لا من التخمين');
  } finally { f.done(); }
});

test('P1.5 المضيف لا يصير عميلًا بلا force وسبب مكتوب', () => {
  const f = fresh();
  try {
    f.mode.set('host');

    // (أ) مرفوض صراحةً
    assert.throws(() => f.mode.set('client', { host: '192.168.1.5' }), (err) => {
      assert.strictEqual(err.code, 'NEEDS_FORCE');
      assert.match(err.message, /القاعدة المرجعية/, 'الرفض يشرح لماذا');
      return true;
    });
    assert.strictEqual(f.mode.current().mode, 'host', 'الرفض لم يغيّر الوضع');

    // (ب) force بلا سبب ليس قرارًا
    assert.throws(() => f.mode.set('client', { host: '192.168.1.5', force: true }), (err) => {
      assert.strictEqual(err.code, 'FORCE_WITHOUT_REASON');
      return true;
    });

    // (ج) force + سبب ⇒ يمرّ، ويُسجَّل في التاريخ
    const forced = f.mode.set('client', { host: '192.168.1.5', force: true, reason: 'نقل القاعدة إلى مضيف جديد' });
    assert.strictEqual(forced.ok, true);
    const hist = f.mode.read().history;
    assert.strictEqual(hist.at(-1).forced, true);
    assert.strictEqual(hist.at(-1).reason, 'نقل القاعدة إلى مضيف جديد');
  } finally { f.done(); }
});

test('P1.6 العميل لا يصير مضيفًا: قاعدة فارغة تُعرض كأنها كل البيانات', () => {
  const f = fresh();
  try {
    f.mode.set('client', { host: '192.168.1.5' });
    assert.throws(() => f.mode.set('host'), (err) => {
      assert.strictEqual(err.code, 'NEEDS_FORCE');
      assert.match(err.message, /قاعدة فارغة/);
      return true;
    });
    // والرجوع إلى مستقل مسموح: لا يفقد شيئًا
    assert.strictEqual(f.mode.set('standalone').ok, true);
  } finally { f.done(); }
});

test('P1.7 الانتقال إلى الوضع نفسه لا يكتب، وتغيير المضيف يُحفظ', () => {
  const f = fresh();
  try {
    f.mode.set('standalone');
    const before = fs.readFileSync(f.mode.path, 'utf8');
    const noop = f.mode.set('standalone');
    assert.strictEqual(noop.changed, false, 'لا كتابة لانتقال لا يغيّر شيئًا');
    assert.strictEqual(fs.readFileSync(f.mode.path, 'utf8'), before);

    // لكن إعادة توجيه عميل إلى مضيف آخر قرار حقيقي ولو بقي الوضع
    f.mode.set('client', { host: '192.168.1.5' });
    const moved = f.mode.set('client', { host: '192.168.1.9' });
    assert.strictEqual(moved.changed, true, 'تغيير المضيف ليس لا-شيئًا');
    assert.strictEqual(f.mode.current().host.address, '192.168.1.9');
  } finally { f.done(); }
});

test('P1.8 الترخيص (N-1): العميل وحده لا يحتاج ترخيصًا خاصًا', () => {
  const f = fresh();
  try {
    assert.strictEqual(f.mode.needsOwnLicence(), true, 'غير المُقرَّر يحتاج ترخيصًا');

    f.mode.set('standalone');
    assert.strictEqual(f.mode.needsOwnLicence(), true);

    f.mode.set('host');
    assert.strictEqual(f.mode.needsOwnLicence(), true, 'المضيف يحمل الترخيص');

    f.mode.set('client', { host: '192.168.1.5', force: true, reason: 'اختبار' });
    assert.strictEqual(f.mode.needsOwnLicence(), false, 'العميل مغطّى بترخيص المضيف');
  } finally { f.done(); }
});

test('P1.9 ملف تالف لا يصير «مستقلًا» صامتًا، ويُبقي الترخيص مطلوبًا', () => {
  const f = fresh();
  try {
    fs.writeFileSync(f.mode.path, '{ هذا ليس JSON', 'utf8');
    const s = f.mode.current();
    assert.strictEqual(s.corrupt, true, 'التلف مُعلَن لا مُخفى');
    assert.strictEqual(s.mode, 'unconfigured', 'لا نُخمّن وضعًا من ملف تالف');
    assert.strictEqual(f.mode.needsOwnLicence(), true, 'فشل مغلق: الترخيص يبقى مطلوبًا');
  } finally { f.done(); }
});

test('P1.10 الكتابة ذرّية: لا ملفات مؤقتة باقية', () => {
  const f = fresh();
  try {
    f.mode.set('standalone');
    f.mode.set('host');
    const leftovers = fs.readdirSync(f.dir).filter((n) => n.includes('.tmp'));
    assert.deepStrictEqual(leftovers, [], 'لا بقايا كتابة نصفها');
    // والملف النهائي JSON صالح
    assert.strictEqual(JSON.parse(fs.readFileSync(f.mode.path, 'utf8')).mode, 'host');
    assert.ok(fs.existsSync(f.mode.path) && path.basename(f.mode.path) === STATE_FILE);
  } finally { f.done(); }
});

test('P1.11 canTransition جواب بلا أثر جانبي، والأوضاع الثلاثة وحدها', () => {
  const f = fresh();
  try {
    const before = fs.existsSync(f.mode.path);
    const v = f.mode.canTransition('client');
    assert.strictEqual(v.ok, true, 'من غير المُقرَّر إلى العميل مسموح');
    assert.strictEqual(fs.existsSync(f.mode.path), before, 'السؤال لا يكتب');

    assert.strictEqual(f.mode.canTransition('server').ok, false, 'لا وضع رابع');
    assert.strictEqual(f.mode.canTransition('server').code, 'INVALID_MODE');
    assert.deepStrictEqual([...MODES], ['standalone', 'host', 'client']);
  } finally { f.done(); }
});

test('P1.12 الوحدة لا تستورد Electron ولا الشبكة — تُختبَر بلا تطبيق', () => {
  const src = fs.readFileSync(path.join(ROOT, 'src', 'device-mode.js'), 'utf8');
  assert.ok(!/require\(['"]electron['"]\)/.test(src), 'لا Electron: الوحدة تُحمَّل في اختبار عادي');
  assert.ok(!/require\(['"](node:)?(http|https|net|tls|dgram)['"]\)/.test(src), 'لا شبكة في وحدة القرار');
});

test('P1.13 بوابة الإقلاع بسياسة معزولة — الافتراضي log-only والتنصيب/الدخول أولًا', () => {
  // main.js لا يُحمَّل في اختبار (يُقلع التطبيق كله)، فالفحص على المصدر —
  // نفس أسلوب t95/P0.6.
  //
  // تغيّر الموضوع في جولة «إزالة بوابة التفعيل»: كان الاختبار يشترط وجود
  // `if (needsOwnLicence && !gate.allow)`، وهو الشرط نفسه الذي أُزيل. صار
  // يشترط غيابه، ويشترط أن يبقى ما بعده — الشاشة والوحدات — على القرص.
  const raw = fs.readFileSync(path.join(ROOT, 'src', 'main', 'main.js'), 'utf8').replace(/\r\n/g, '\n');
  // التعليقات تُشال قبل الفحص: التعليق الذي يشرح ما أُزيل يذكر الشرط القديم
  // بنصّه، و`RegExp` لا يفرّق بين كود وتعليق. الفحص على الكود وحده.
  const src = raw
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '');

  // السياسة معزولة في config/licence.json وتحسمها licence.boot():
  // الافتراضي الموثّق log-only (لا هبوط على الترخيص)، وenforce قرار
  // مالك صريح في ملف البناء وحده. الإقلاع يقرأ الحسم لا البوابة خامًا.
  const licenceCfg = JSON.parse(
    fs.readFileSync(path.join(ROOT, 'config', 'licence.json'), 'utf8'));
  assert.strictEqual(licenceCfg.bootGate, 'log-only', 'الافتراضي الموثّق log-only');
  assert.ok(src.includes('backend().licence.boot()'), 'الإقلاع يحسم بالسياسة المعزولة');
  assert.ok(
    !src.includes('win.loadURL(`${APP_ORIGIN}/license.html`)'),
    'لا هبوط مباشر على شاشة الترخيص خارج حسم السياسة',
  );
  assert.ok(
    !/if \(needsOwnLicence && !gate\.allow\)/.test(src),
    'بوابة الترخيص لم تبقَ تمنع الإقلاع',
  );
  assert.ok(
    !/if \(!gate\.allow\) \{/.test(src),
    'ولا عادت البوابة القديمة التي تمنع كل الأوضاع',
  );
  assert.ok(
    src.includes('entryPage(null, () => backend().auth.userCount())'),
    'مسار العمل يهبط على صفحة التنصيب أو الدخول',
  );

  // الإزالة لا تعني الحذف: أنظمة الترخيص باقية على القرص.
  for (const rel of [
    path.join('src', 'renderer', 'license.html'),
    path.join('src', 'device-mode.js'),
    path.join('src', 'main', 'licence.js'),
    path.join('src', 'backend', 'licence-client.js'),
  ]) {
    assert.ok(fs.existsSync(path.join(ROOT, rel)), `${rel} باقٍ على القرص`);
  }
});
