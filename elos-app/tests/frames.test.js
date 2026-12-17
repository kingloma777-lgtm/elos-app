'use strict';

/**
 * اختبارات المرحلة 10 — الطريقة قبل المسارات.
 *
 *   t76 — جسر الإطار: يُثبت «قبل» و«بعد» على نفس الشيفرة.
 *   t77 — بوابة التركيب: تمسك ملفًا لا يُحلَّل، وتسبق بوابة الشبكة.
 *
 * t76 يشغّل Electron مرتين: مرة بـ`--no-frame-bridge` (الفجوة كما كانت)
 * ومرة عاديًا (بعد السدّ). الفرق بين التشغيلين هو الدليل، لا وصفًا.
 */

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const { tempDir, cleanup, electronCommand } = require('./helpers');

const ROOT = path.join(__dirname, '..');

function boot(extraArgs, out) {
  const electron = require('electron');
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE; // وإلا صار Electron نسخة Node بلا نوافذ

  // 🔒 عزلتان لا ثالثة لهما:
  //  (١) `ELOS_DATA_DIR` — وإلا كتبت الحَمالة في **قاعدة التطبيق الحقيقية**:
  //      البذر التجريبي (`ensureDemoUsers`) كان يزرع owner/manager/cashier
  //      في `data/db/elos.db`، فيفتح المالك التطبيق فيجد حسابات لم يسجّلها.
  //  (٢) `--user-data-dir` — قفل النسخة الواحدة (`requestSingleInstanceLock`)
  //      مفتاحه مجلد userData؛ فلو كان التطبيق مفتوحًا عند الإنسان، خرجت
  //      الحَمالة في التوّ بصفرٍ وكأنها نجحت، وضاع الملف الذي تنتظره.
  const dataDir = path.join(out, 'data');
  fs.mkdirSync(dataDir, { recursive: true });
  env.ELOS_DATA_DIR = dataDir;

  const launch = electronCommand(electron, [
    '.', '--phase9', out, '--size', '1440x900',
    `--user-data-dir=${path.join(out, 'user-data')}`,
    ...extraArgs,
  ], env);
  const res = spawnSync(launch.command, launch.args, {
    cwd: ROOT,
    encoding: 'utf8',
    env,
    timeout: 200000,
  });
  return res;
}

// ══════════════════════════════════════════════════════════════════
// t76 — جسر الإطار
// ══════════════════════════════════════════════════════════════════

test('t76 — الـpreload لا يدخل الإطار: الدليل قبل السدّ وبعده', { timeout: 480000 }, () => {
  // FIXTURE  تشغيلان حقيقيان: بـ--no-frame-bridge ثم بدونه
  // ADDS     (أ) «قبل»: ELOS_PLATFORM غير معرَّف داخل الإطار (undefined)
  //          (ب) «بعد»: معرَّف ويساوي platform — نفس القيمة التي يعرّضها preload
  //          (ج) الجسور الثلاثة كائنات داخل الإطار بعد السدّ
  //          (د) الإطار نفسه في الحالتين: app://elos، والمستند pos.html
  const before = tempDir('elos-p10-nofb-');
  const after = tempDir('elos-p10-fb-');

  try {
    const r1 = boot(['--no-frame-bridge'], before);
    assert.strictEqual(r1.status, 0, `التشغيل الأول خرج بـ${r1.status}\n${(r1.stderr || '').slice(-1200)}`);
    const noBridge = JSON.parse(fs.readFileSync(path.join(before, 'boot-pos.json'), 'utf8'));

    const r2 = boot([], after);
    assert.strictEqual(r2.status, 0, `التشغيل الثاني خرج بـ${r2.status}\n${(r2.stderr || '').slice(-1200)}`);
    const withBridge = JSON.parse(fs.readFileSync(path.join(after, 'boot-pos.json'), 'utf8'));

    // ── نفس الإطار في الحالتين: الفرق ليس في الصفحة بل في الجسر ──
    for (const probe of [noBridge, withBridge]) {
      assert.match(probe.iframeSrc || '', /pos\.html/, 'صفحتهم داخل الإطار');
      assert.strictEqual(probe.iframeBridge.origin, 'app://elos', 'نفس الأصل');
      assert.strictEqual(probe.iframeBridge.ready, 'complete', 'الإطار محمَّل');
    }

    // ── «قبل» ──
    assert.strictEqual(noBridge.iframeBridge.preloadValue, 'undefined',
      'بلا السدّ: ELOS_PLATFORM غير معرَّف داخل الإطار');
    assert.strictEqual(noBridge.iframeBridge.printBridge, 'undefined',
      'بلا السدّ: printBridge غير معرَّف داخل الإطار');

    // ── «بعد» ──
    assert.strictEqual(withBridge.iframeBridge.preloadValue, process.platform,
      'بعد السدّ: نفس قيمة ELOS_PLATFORM التي يعرّضها preload');
    assert.strictEqual(withBridge.iframeBridge.authBridge, 'object', 'authBridge داخل الإطار');
    assert.strictEqual(withBridge.iframeBridge.printBridge, 'object', 'printBridge داخل الإطار');
    assert.strictEqual(withBridge.iframeBridge.elosHeld, 'object', 'elosHeld داخل الإطار');

    // ── والجسر الحقيقي لا نسخة: الدالة موجودة على الكائن ──
    assert.ok(withBridge.iframeBridge.hasElosDb === 'function', 'fetch متاح في الإطار');
  } finally {
    cleanup(before);
    cleanup(after);
  }
});

// ══════════════════════════════════════════════════════════════════
// t77 — بوابة التركيب
// ══════════════════════════════════════════════════════════════════

test('t77 — بوابة التركيب تمسك ملفًا لا يُحلَّل، وتسبق بوابة الشبكة', () => {
  // FIXTURE  مجلد مؤقت فيه ملف سليم وملف مكسور
  // ADDS     (أ) السليم يمرّ بلا شكوى
  //          (ب) المكسور يُبلَّغ باسمه ورسالته
  //          (ج) run-tests.js يشغّل syntax-check قبل check-network
  const { check } = require('../tools/syntax-check');
  const dir = tempDir('elos-syn-');

  try {
    fs.writeFileSync(path.join(dir, 'good.js'), 'const a = 1;\nmodule.exports = a;\n');
    fs.writeFileSync(path.join(dir, 'bad.js'), 'const a = ;\n');

    const ok = check([path.join(dir, 'good.js')]);
    assert.strictEqual(ok.failures.length, 0, 'السليم لا يُبلَّغ');

    const bad = check([path.join(dir, 'bad.js')]);
    assert.strictEqual(bad.failures.length, 1, 'المكسور يُبلَّغ مرة');
    assert.match(bad.failures[0].file, /bad\.js$/, 'بالاسم لا برقم');
    assert.ok(bad.failures[0].message.length > 0, 'وبرسالة');

    const runner = fs.readFileSync(path.join(ROOT, 'tools', 'run-tests.js'), 'utf8');
    const iSyntax = runner.indexOf('syntax-check.js');
    const iNetwork = runner.indexOf('check-network.js');
    assert.ok(iSyntax > 0, 'البوابة مذكورة في المشغّل');
    assert.ok(iSyntax < iNetwork, 'وتُشغَّل قبل بوابة الشبكة');
    assert.match(runner.slice(iSyntax, iNetwork), /process\.exit\(1\)/, 'وفشلها يوقف التشغيل');
  } finally {
    cleanup(dir);
  }
});
