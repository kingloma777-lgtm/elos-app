'use strict';

/**
 * مشغّل الاختبارات.
 * لا توجد وحدات أصلية (native) بعد الانتقال إلى node:sqlite المدمج،
 * لذلك تعمل الاختبارات في Node العادي — نفس المكتبة التي يعمل بها المنتج
 * داخل Electron، بلا أي ABI أو تجميع.
 */
const { spawnSync } = require('child_process');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const ENTRY = path.join(ROOT, 'tests', 'run.js');

console.log('── تشغيل الاختبارات ──');
console.log('  وقت التشغيل:', process.execPath);
console.log('');

// ── بوابة التركيب: أول خطوة، وأرخص خطوة ──
// ملف لا يُحلَّل يجب أن يفشل في أقل من ثانية وباسمه، لا كنافذة خطأ بعد
// الإقلاع ولا كفشل اختبار غامض. تسبق بوابة الشبكة والاختبارات.
const syntax = spawnSync(process.execPath, [path.join(ROOT, 'tools', 'syntax-check.js')], {
  encoding: 'utf8',
  env: { ...process.env },
});
if (syntax.stdout) process.stdout.write(syntax.stdout);
if (syntax.stderr) process.stderr.write(syntax.stderr);
if (syntax.status !== 0) {
  console.log('');
  console.log('── المحصلة: بوابة التركيب حمراء — أوقفت الاختبارات ──');
  process.exit(1);
}
console.log('');

// ── بوابة الشبكة: تُشغَّل قبل الاختبارات، وفشلها يُفشل التشغيل كله ──
const gate = spawnSync(process.execPath, [path.join(ROOT, 'tools', 'check-network.js')], {
  encoding: 'utf8',
  env: { ...process.env },
});
if (gate.stdout) process.stdout.write(gate.stdout);
if (gate.stderr) process.stderr.write(gate.stderr);
if (gate.status !== 0) {
  console.log('');
  console.log('── المحصلة: بوابة الشبكة حمراء — أوقفت الاختبارات ──');
  process.exit(1);
}
console.log('');

const res = spawnSync(process.execPath, ['--test-reporter=tap', ENTRY], {
  encoding: 'utf8',
  env: { ...process.env },
  // TAP لكل اختبار عربي الاسم + مخرجات التشخيص = أكثر من ميغابايت واحد.
  // السقف الافتراضي (1 MiB) يقتل العملية بـSIGTERM ويُفرغ المخرجات كلها،
  // فيبدو التشغيل «معلَّقًا» بلا رسالة. السقف هنا 64 MiB: لا يمنع شيئًا،
  // ويمنع قطع التشغيل عند حدود حجم لا علاقة لها بالاختبارات.
  maxBuffer: 64 * 1024 * 1024,
});

if (res.stdout) process.stdout.write(res.stdout);
if (res.stderr) process.stderr.write(res.stderr);

const out = `${res.stdout || ''}\n${res.stderr || ''}`;
const pass = /^# pass (\d+)$/m.exec(out);
const fail = /^# fail (\d+)$/m.exec(out);

console.log('');
if (pass || fail) {
  const p = pass ? Number(pass[1]) : 0;
  const f = fail ? Number(fail[1]) : 0;
  console.log(`── المحصلة: ${p + f} اختبار · نجح ${p} · فشل ${f} ──`);
} else {
  console.log('── لم أتمكن من قراءة المحصلة من مخرجات المشغّل ──');
}

process.exit(res.status === null ? 1 : res.status);
