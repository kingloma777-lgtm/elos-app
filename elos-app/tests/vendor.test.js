'use strict';

/**
 * t70 — الشجرة المُستضافة لم تُمسّ.
 *
 * الحارس الوحيد الصادق على «بايتًا ببايت» هو البصمة، لا الوصف. هذا الاختبار
 * يشغّل `tools/verify-vendor.js` كما يشغّله الإنسان، ويقبل صفرًا فقط، ثم
 * يقارن عدد الملفات على القرص بعدد قيود البيان — وإلا مرّ ملف زائد (خط
 * مستضاف، ورقة أنماط أُضيفت «مؤقتًا») بلا اعتراض.
 */

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const TOOL = path.join(ROOT, 'tools', 'verify-vendor.js');
const MANIFEST = path.join(ROOT, 'tools', 'vendor-manifest.json');
const TREE = path.join(ROOT, 'src', 'renderer');

test('t70 — كل ملف في src/renderer مطابق لبصمته في البيان، والعدد مطابق', () => {
  // FIXTURE  src/renderer (207 ملفًا) + tools/vendor-manifest.json
  // ADDS     (أ) المُتحقِّق يخرج بصفر، ومخرجاته تحمل عدد الملفات
  //          (ب) عدد الملفات على القرص = count في البيان = عدد القيود
  //          (ج) البيان نفسه لا يحمل قيدًا مكرّرًا ولا مسارًا مطلقًا
  const res = spawnSync(process.execPath, [TOOL], { encoding: 'utf8' });
  const out = `${res.stdout || ''}${res.stderr || ''}`;
  assert.strictEqual(res.status, 0, `المُتحقِّق خرج بـ${res.status}:\n${out}`);
  assert.match(out, /كل ملف مطابق للبيان/, out);

  const manifest = JSON.parse(fs.readFileSync(MANIFEST, 'utf8'));
  const paths = manifest.files.map((f) => f.path);

  assert.strictEqual(new Set(paths).size, paths.length, 'مسار مكرّر في البيان');
  for (const p of paths) {
    assert.ok(!path.isAbsolute(p), `مسار مطلق في البيان: ${p}`);
    assert.ok(!p.includes('\\'), `فاصل ويندوز في البيان: ${p}`);
  }

  const onDisk = [];
  (function walk(dir) {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) walk(full);
      else onDisk.push(path.relative(TREE, full).split(path.sep).join('/'));
    }
  })(TREE);

  assert.strictEqual(manifest.count, manifest.files.length, 'count لا يساوي عدد القيود');
  assert.strictEqual(onDisk.length, manifest.count, `على القرص ${onDisk.length} · البيان ${manifest.count}`);

  // الحجم المُعلَن هو الحجم الحقيقي — وإلا كان «مطابق» كلمة بلا معنى
  for (const f of manifest.files) {
    const real = fs.statSync(path.join(TREE, f.path)).size;
    assert.strictEqual(real, f.bytes, `${f.path}: الحجم`);
    assert.match(f.sha256, /^[0-9a-f]{64}$/, `${f.path}: بصمة غير سليمة`);
  }
});
