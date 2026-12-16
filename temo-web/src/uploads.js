'use strict';

/**
 * صور لوحة المحتوى على القرص.
 *
 * اسم الملف مشتقّ من بصمة المحتوى، لا من اسم أرسله أحد: لا مسارات ولا `../`
 * ولا امتداد مفروض علينا. ونفس الصورة تُكتب مرة واحدة لأن الاسم نفسه.
 *
 * الحذف يحدث عند النشر فقط، وبقائمة `keep` صريحة: الصورة القديمة تبقى على
 * القرص ما دام المنشور يشير إليها، فلا تنكسر الصفحة الحيّة قبل النشر.
 */

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

// الاختبارات توجّه المجلد إلى مكان مؤقت، فلا تلوّث صور الموقع الحقيقية.
const DIR = process.env.UPLOADS_DIR
  ? path.resolve(process.env.UPLOADS_DIR)
  : path.join(__dirname, 'public', 'uploads');
const MAX_BYTES = 2 * 1024 * 1024;
const URL_PREFIX = '/assets/uploads/';

function ensureDir() {
  fs.mkdirSync(DIR, { recursive: true });
}

/** يكتب البايتات ويُرجع المسار العام. */
function save(data, ext) {
  // Defense in depth: caller sniffs magic bytes, but save() itself must
  // never write a traversal/executable extension or an oversize blob.
  if (!Buffer.isBuffer(data) || data.length === 0 || data.length > MAX_BYTES) {
    throw new Error('invalid upload data');
  }
  if (!['webp', 'png', 'jpg'].includes(ext)) throw new Error('invalid upload extension');
  ensureDir();
  const name = crypto.createHash('sha256').update(data).digest('hex').slice(0, 16) + '.' + ext;
  const full = path.join(DIR, name);
  if (!fs.existsSync(full)) fs.writeFileSync(full, data, { mode: 0o644 });
  return URL_PREFIX + name;
}

/** أسماء الملفات الموجودة حاليًا (بلا مسار). */
function list() {
  try {
    return fs
      .readdirSync(DIR)
      .filter((n) => /^[a-f0-9]{16}\.(webp|png|jpg)$/.test(n));
  } catch (_err) {
    return [];
  }
}

/**
 * يحذف كل ملف غير مذكور في `keep` (مجموعة مسارات عامة).
 * يُرجع المحذوف. لا يرمي لو فشل حذف ملف — الصفحة أهم من تنظيف القرص.
 */
function prune(keep) {
  const keepNames = new Set(
    [...keep].map((u) => String(u).split('/').pop()).filter((n) => n && n !== 'undefined')
  );
  const removed = [];
  const failed = [];
  for (const name of list()) {
    if (keepNames.has(name)) continue;
    try {
      fs.rmSync(path.join(DIR, name), { force: true });
      removed.push(name);
    } catch (_err) {
      failed.push(name);
    }
  }
  return { removed, failed };
}

/** كل مسارات الصور داخل كائن محتوى، للاستخدام في `prune`. */
function imagesIn(content) {
  const out = new Set();
  if (!content || typeof content !== 'object') return out;
  for (const screen of Array.isArray(content.screens) ? content.screens : []) {
    if (screen && screen.image) out.add(screen.image);
  }
  if (content.hero && content.hero.image) out.add(content.hero.image);
  // شعارات الهوية صور كأي صورة: نسيانها هنا يعني حذفها عند أي تنظيف.
  for (const key of ['wordmark', 'icon', 'share']) {
    if (content.brand && content.brand[key]) out.add(content.brand[key]);
  }
  return out;
}

module.exports = { DIR, MAX_BYTES, URL_PREFIX, save, list, prune, imagesIn };
