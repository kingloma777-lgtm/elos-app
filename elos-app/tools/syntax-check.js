'use strict';

/**
 * بوابة التركيب — أول خطوة في `npm test`، قبل أي اختبار وقبل بوابة الشبكة.
 *
 * لماذا: ملف لا يُحلَّل كان يظهر كـ«نافذة خطأ» بعد ثوانٍ من الإقلاع، أو كفشل
 * اختبار واحد غامض وسط مئة. هنا يفشل في أقل من ثانية، ويقول الملف والسطر.
 *
 * النطاق: كودنا — `src/main` · `src/preload` · `src/backend` · `src/db` ·
 * `tools` · `tests`. ولا `src/renderer`: تلك شجرتهم، وبصمتها يضمنها
 * `tools/verify-vendor.js` بايتًا ببايت، وتركيب 25 ميغابايت من JS في كل
 * تشغيل يضيف ثوانٍ بلا ضمانة جديدة.
 *
 * لا يكتب شيئًا، ولا يحلّل وحدة (لا `require`): `vm.Script` يبني الشيفرة
 * وحدها، فلا آثار جانبية ولا قاعدة تُفتح.
 */

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.join(__dirname, '..');
const ROOTS = ['src/main', 'src/preload', 'src/backend', 'src/db', 'tools', 'tests'];

function walk(dir, out = []) {
  let entries = [];
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (_) { return out; }
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else if (entry.name.endsWith('.js')) out.push(full);
  }
  return out;
}

function check(roots = ROOTS) {
  // الجذر قد يكون مجلدًا أو ملفًا: الاختبار يمرّر ملفًا واحدًا، والمشغّل
  // يمرّر مجلدات. بلا هذا كان الملف المفرد يُمرّ بصمت لأنه لا يُكنس.
  const files = [];
  for (const root of roots) {
    const full = path.isAbsolute(root) ? root : path.join(ROOT, root);
    let stat = null;
    try { stat = fs.statSync(full); } catch (_) { continue; }
    if (stat.isFile()) {
      if (full.endsWith('.js')) files.push(full);
    } else {
      walk(full, files);
    }
  }
  const failures = [];

  for (const file of files) {
    const src = fs.readFileSync(file, 'utf8');
    try {
      // eslint-disable-next-line no-new
      new vm.Script(src, { filename: file });
    } catch (err) {
      const rel = path.relative(ROOT, file).replace(/\\/g, '/');
      const where = err.stack ? String(err.stack).split('\n')[0] : '';
      failures.push({ file: rel, message: err.message, where });
    }
  }

  return { files: files.length, failures };
}

if (require.main === module) {
  const started = Date.now();
  const { files, failures } = check();
  const ms = Date.now() - started;

  if (failures.length) {
    console.log('── بوابة التركيب: فشل ──');
    for (const f of failures) console.log(`  ✖ ${f.file} — ${f.message}`);
    console.log(`  ${failures.length} ملفًا لا يُحلَّل من ${files} · ${ms} م.ث`);
    process.exit(1);
  }

  console.log(`── بوابة التركيب: ${files} ملفًا تُحلَّل · ${ms} م.ث ──`);
}

module.exports = { check, walk };
