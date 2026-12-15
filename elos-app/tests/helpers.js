'use strict';

const fs = require('fs');
const path = require('path');

const SCHEMA = path.join(__dirname, '..', 'src', 'db', 'schema', 'elos-schema.sql');
const BASELINE = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'config', 'baseline.ref.json'), 'utf8')).ref;

/**
 * جذر الملفات المؤقتة للاختبارات: داخل المشروع (tmp/) لا في مجلد النظام.
 * السبب: القرص C: على جهاز التطوير ممتلئ، و os.tmpdir() يقع عليه.
 * كما أن هذا يجعل الاختبارات معزولة وقابلة للتنظيف.
 */
const TMP_ROOT = process.env.ELOS_TEST_TMP || path.join(__dirname, '..', 'tmp');

/**
 * كنس المجلدات الميتة عند التحميل.
 *
 * السبب مُقاس لا مُتخيَّل: على Windows يبقى مقبض ملف SQLite مفتوحًا بعد
 * `close()`، فيفشل حذف مجلد الاختبار ويبقى على القرص. تراكم 10 آلاف مجلد
 * (23 غيغابايت) حتى امتلأ D: فصار كل اختبار يفشل بـENOSPC — أي أن فشل
 * بيئة يُقرأ كفشل كود. الكنس هنا يحذف ما هو أقدم من عشر دقائق فقط: أطول
 * تشغيل جارٍ (t48 يشغّل أسرابًا كعمليات منفصلة) دقيقتان، فالعشرة أضعاف
 * هامش آمن لا يمسّ مجلدات عملية شقيقة.
 */
const STALE_MS = 10 * 60 * 1000;

function sweepStale(now = Date.now()) {
  let removed = 0;
  let entries = [];
  try { entries = fs.readdirSync(TMP_ROOT, { withFileTypes: true }); } catch (_) { return 0; }
  for (const entry of entries) {
    if (!entry.isDirectory() || !entry.name.startsWith('elos-')) continue;
    const full = path.join(TMP_ROOT, entry.name);
    try {
      if (now - fs.statSync(full).mtimeMs < STALE_MS) continue;
      fs.rmSync(full, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
      removed += 1;
    } catch (_) { /* يبقى للكنس القادم */ }
  }
  return removed;
}

sweepStale();

/** مجلد مؤقت فريد لكل اختبار */
function tempDir(prefix = 'elos-test-') {
  fs.mkdirSync(TMP_ROOT, { recursive: true });
  return fs.mkdtempSync(path.join(TMP_ROOT, prefix));
}

function dbPaths(dir) {
  return {
    dbPath: path.join(dir, 'elos.db'),
    metaPath: path.join(dir, 'elos.meta.db'),
  };
}

/**
 * حذف مجلد الاختبار.
 *
 * `maxRetries` ليس تزيّنًا: على Windows يبقى مقبض ملف SQLite (‎-wal/-shm)
 * مفتوحًا لثوانٍ بعد `close()`، فيفشل الحذف بـEBUSY ويبقى المجلد. تراكم
 * هذه المجلدات بلغ 23 غيغابايت و10 آلاف مجلد حتى امتلأ القرص، فصار كل
 * اختبار يفشل بـENOSPC — وهو فشل بيئة يُقرأ كفشل كود. المحاولات هنا
 * تُنقص التراكم؛ ومَن يجد `tmp/` منتفخًا يحذف `tmp/elos-*` بلا خوف.
 */
function cleanup(dir) {
  try {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  } catch (_) { /* تجاهل */ }
}

/**
 * بديل ipcMain للاختبار: يسجّل المعالجات كما يفعل الحقيقي، ويستدعيها مباشرة.
 * مشترك بين ui.test.js (الشاشات) وdevices.test.js (الجهاز) — نفس المعالجات
 * التي يشغّلها المنتج، لا نسخة تشبهها.
 */
function fakeIpc() {
  const handlers = new Map();
  return {
    handlers,
    handle(channel, fn) { handlers.set(channel, fn); },
    invoke(channel, payload) {
      const fn = handlers.get(channel);
      if (!fn) throw new Error(`قناة غير مسجّلة: ${channel}`);
      return fn({}, payload);
    },
  };
}

/**
 * نصوص الشجرة المُستضافة: كل `.js` تحتها، بلا `libs/` — تلك مكتبات طرف ثالث
 * غير معدّلة، وفحصها يقيس مكتبة لا شاشتهم. تُستخدم للفحص الساكن في t66 وt68،
 * فالشاشة التي نشحنها هي ملفهم لا ملفنا المحذوف.
 */
function vendorSources() {
  const root = path.join(__dirname, '..', 'src', 'renderer');
  const out = [];
  (function walk(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name !== 'libs') walk(full);
      } else if (entry.name.endsWith('.js')) {
        out.push({ file: full, src: fs.readFileSync(full, 'utf8') });
      }
    }
  })(root);
  return out;
}

module.exports = { SCHEMA, BASELINE, tempDir, dbPaths, cleanup, fakeIpc, vendorSources };
