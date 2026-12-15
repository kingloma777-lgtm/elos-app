'use strict';

/**
 * مُتحقِّق الشجرة المُستضافة (vendored tree).
 *
 * الشجرة `src/renderer` ليست كودنا: هي ريندررهم منسوخًا بايتًا ببايت. لا
 * نُصلح فيها ولا نُنسّقها ولا نُحوّل نهايات أسطرها. الطريقة الوحيدة لإثبات
 * ذلك هي بصمة: لكل ملف sha256 محفوظة في `tools/vendor-manifest.json`،
 * وهذه الأداة تُعيد حسابها وتُقارن.
 *
 * الخروج: 0 = كل ملف مطابق وعدد الملفات = عدد القيود · 1 = أي اختلاف.
 *
 *   node tools/verify-vendor.js            تحقّق
 *   node tools/verify-vendor.js --write    أعد توليد البيان من الشجرة
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT = path.join(__dirname, '..');
const TREE = path.join(ROOT, 'src', 'renderer');
const MANIFEST = path.join(__dirname, 'vendor-manifest.json');

const relPosix = (p) => p.split(path.sep).join('/');

function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) walk(full, out);
    else if (e.isFile()) out.push(full);
  }
  return out;
}

const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

/** البيان كما هو على القرص الآن — مرتّبًا بالمسار حتى يكون الملف قابلًا للمقارنة. */
function buildManifest() {
  const files = walk(TREE)
    .map((full) => {
      const body = fs.readFileSync(full);
      return { path: relPosix(path.relative(TREE, full)), bytes: body.length, sha256: sha256(body) };
    })
    .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));

  return {
    note:
      'بصمات ريندررهم كما نُسخ إلى src/renderer. لا تُعدَّل قيمة هنا بيد: ' +
      'شغّل node tools/verify-vendor.js --write بعد نسخ جديد فقط.',
    source: 'elos-full/renderer',
    count: files.length,
    files,
  };
}

function readManifest() {
  const raw = JSON.parse(fs.readFileSync(MANIFEST, 'utf8'));
  if (!Array.isArray(raw.files)) throw new Error('vendor-manifest.json: لا حقل files');
  return raw;
}

/**
 * يقارن الشجرة بالبيان في الاتجاهين: ملف تغيّر، ملف غاب، ملف زائد.
 * يعيد قائمة مشكلات نصّية — فارغة تعني مطابقة تامة.
 */
function diff(tree, manifest) {
  const problems = [];
  const expected = new Map(manifest.files.map((f) => [f.path, f]));
  const actual = walk(tree).map((full) => relPosix(path.relative(tree, full))).sort();
  const actualSet = new Set(actual);

  for (const entry of manifest.files) {
    if (!actualSet.has(entry.path)) {
      problems.push(`غائب      ${entry.path}`);
      continue;
    }
    const body = fs.readFileSync(path.join(tree, entry.path));
    const got = sha256(body);
    if (body.length !== entry.bytes) {
      problems.push(`حجم       ${entry.path} — البيان ${entry.bytes} · القرص ${body.length}`);
    }
    if (got !== entry.sha256) {
      problems.push(`بصمة      ${entry.path} — البيان ${entry.sha256.slice(0, 16)}… · القرص ${got.slice(0, 16)}…`);
    }
  }

  for (const p of actual) {
    if (!expected.has(p)) problems.push(`زائد      ${p}`);
  }

  if (actual.length !== manifest.count) {
    problems.push(`عدد       البيان ${manifest.count} · القرص ${actual.length}`);
  }

  return problems;
}

function main() {
  const write = process.argv.includes('--write');

  if (write) {
    const m = buildManifest();
    fs.writeFileSync(MANIFEST, `${JSON.stringify(m, null, 2)}\n`);
    console.log(`── كتبت البيان: ${relPosix(path.relative(ROOT, MANIFEST))} — ${m.count} ملفًا ──`);
    return 0;
  }

  const manifest = readManifest();
  const problems = diff(TREE, manifest);
  const bytes = manifest.files.reduce((n, f) => n + f.bytes, 0);

  console.log('── مُتحقِّق الشجرة المُستضافة ──');
  console.log(`  الشجرة : ${relPosix(path.relative(ROOT, TREE))}`);
  console.log(`  البيان : ${manifest.count} ملفًا · ${bytes} بايت`);

  if (problems.length === 0) {
    console.log('  ✔ كل ملف مطابق للبيان بايتًا ببايت — ولا ملف زائد ولا غائب');
    return 0;
  }

  console.log(`  ✖ ${problems.length} اختلاف:`);
  for (const p of problems) console.log(`     · ${p}`);
  return 1;
}

if (require.main === module) process.exit(main());

module.exports = { buildManifest, diff, readManifest, walk, sha256, TREE, MANIFEST };
