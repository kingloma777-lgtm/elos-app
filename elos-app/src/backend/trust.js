'use strict';

/**
 * مرساة الثقة — من أين يأتي مفتاح التحقق، ومن أين لا يأتي أبدًا.
 *
 * القاعدة، وهي حرفية من `API.md`:
 *
 *   المفتاح يُقرأ من ملف داخل التطبيق، ولا يُقرأ من ردّ الخادم.
 *
 * لماذا هذا هو كل الفرق: عميلٌ يثق بمفتاح يورده الجواب نفسه يمكن لأي أحد
 * أن يوقّع له. فيصير التوقيع زينة، ويصير الترخيص سطرًا في ردّ HTTP.
 *
 * والمفتاح يُختار بـ `kid` من مجموعة محمولة مع التطبيق، لا بمفتاح واحد:
 * التدوير يحتاج أن يقبل العميل المفتاح السابق ما دام الخادم يوقّع به.
 * و`kid` غير الموجود في المجموعة يُرفض، ولو كان التوقيع سليمًا بمفتاح آخر —
 * لأن «سليم بمفتاح لا نثق به» هو تعريف «غير سليم».
 */

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

// يُحلّ من موضع هذا الملف، لا من مجلد التشغيل. داخل حزمة مغلقة (asar) يشير
// إلى المورد المحمول نفسه، وهو ما نريده: ملف واحد يسافر مع التطبيق.
const DEFAULT_KEYS_PATH = path.resolve(__dirname, '..', '..', 'config', 'licence-keys.json');

/** بصمة المفتاح العام: أول ١٦ حرفًا من sha256 لترميز SPKI/DER. نفس معادلة الخادم. */
function kidOf(key) {
  const publicKey = key && key.type === 'public' ? key : crypto.createPublicKey(key);
  return crypto
    .createHash('sha256')
    .update(publicKey.export({ type: 'spki', format: 'der' }))
    .digest('hex')
    .slice(0, 16);
}

function readPem(value) {
  if (!value) throw new Error('مفتاح بلا محتوى');
  const key = crypto.createPublicKey(value);
  if (key.asymmetricKeyType !== 'ed25519') {
    throw new Error('المفتاح ليس Ed25519: ' + key.asymmetricKeyType);
  }
  return key;
}

/**
 * يبني مجموعة ثقة من قائمة صريحة.
 *
 * @param {Array<{kid:string, publicKey:string}>} entries
 * @param {{includeTest?:boolean, source?:string}} [opts]
 */
function createKeySet(entries, opts = {}) {
  if (!Array.isArray(entries)) throw new Error('مجموعة المفاتيح ليست قائمة');
  const keys = new Map();
  const kids = [];

  for (const entry of entries) {
    if (!entry || typeof entry.kid !== 'string' || !entry.kid) {
      throw new Error('مدخل مفتاح بلا kid');
    }
    const key = readPem(entry.publicKey);
    // الـ kid ليس زينة: لو خالف بصمة المفتاح، فإما خطأ نسخ أو عبث. كلاهما
    // يُرفض عند التحميل، لا عند أول تحقق في وجه بائع.
    const derived = kidOf(key);
    if (derived !== entry.kid) {
      throw new Error(
        'kid لا يطابق المفتاح: المعلن ' + entry.kid + ' والمحسوب ' + derived
      );
    }
    if (keys.has(entry.kid)) throw new Error('kid مكرر: ' + entry.kid);
    keys.set(entry.kid, key);
    kids.push(entry.kid);
  }

  return {
    source: opts.source || 'inline',
    includeTest: Boolean(opts.includeTest),
    size: keys.size,
    kids: kids.slice(),
    has: (kid) => keys.has(String(kid || '')),
    /** المفتاح الموثوق لـ kid، أو null. لا يعيد شيئًا لـ kid غائب أو غريب. */
    get: (kid) => keys.get(String(kid || '')) || null,
  };
}

/**
 * يقرأ المجموعة من المورد المحمول.
 *
 * `includeTest` افتراضه `false`: بناء الشحن يثق بالإنتاج وحده. لا شيء في
 * البيئة يستطيع قلبه — يُمرَّر صراحةً، ولا يُقرأ من `process.env`، لأن متغيّر
 * بيئة يمكن ضبطه على جهاز العميل.
 */
function loadKeySet(opts = {}) {
  const keysPath = opts.keysPath || DEFAULT_KEYS_PATH;
  const includeTest = opts.includeTest === true;

  let raw;
  try {
    raw = fs.readFileSync(keysPath, 'utf8');
  } catch (err) {
    throw new Error('ملف مفاتيح الترخيص غير موجود: ' + keysPath + ' (' + err.code + ')');
  }

  let doc;
  try {
    doc = JSON.parse(raw);
  } catch (err) {
    throw new Error('ملف مفاتيح الترخيص ليس JSON سليمًا: ' + keysPath);
  }

  const production = Array.isArray(doc.production) ? doc.production : [];
  if (production.length === 0) {
    throw new Error('لا مفتاح إنتاج في ' + keysPath + ' — بناء لا يثق بشيء لا يتحقق من شيء');
  }

  const entries = production.slice();
  if (includeTest) {
    const test = Array.isArray(doc.test) ? doc.test : [];
    for (const entry of test) entries.push(entry);
  }

  return createKeySet(entries, {
    includeTest,
    source: keysPath,
  });
}

module.exports = { DEFAULT_KEYS_PATH, kidOf, createKeySet, loadKeySet };
