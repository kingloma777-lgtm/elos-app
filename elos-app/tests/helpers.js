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
/** سقف محاولات الكنس الواحد: لا يُجمّد تحميل الاختبارات أمام آلاف المجلدات. */
const SWEEP_MAX = 300;
/** اسم مجلد نملكه: بادئة elos- ثم حروف mkdtemp/البادئات المستعملة فقط. */
const OWNED_NAME = /^elos-[A-Za-z0-9_-]+$/;

/**
 * حارس الملكية: لا نحذف إلا مجلدًا ابنًا مباشرًا لجذر tmp/ واسمه elos-*.
 * يمنع cleanup()/الكنس من مسّ أي مسار آخر لو مرّره مستدعٍ بالخطأ،
 * ويمنع الروابط الرمزية من تحويل الحذف إلى خارج الجذر.
 */
function isOwnedTempDir(dir) {
  if (typeof dir !== 'string' || !dir) return false;
  const resolved = path.resolve(dir);
  if (path.dirname(resolved) !== path.resolve(TMP_ROOT)) return false;
  if (!OWNED_NAME.test(path.basename(resolved))) return false;
  try { return !fs.lstatSync(resolved).isSymbolicLink(); } catch (_) { return true; }
}

/**
 * مسار Windows الطويل: البادئة \\?\ تتجاوز MAX_PATH (260) للمجلدات
 * المتداخلة (user-data/backup) التي يرفض rmSync حذفها بالمسار العادي.
 * لا تُغيّر الهدف — نفس المسار المطلق بعد حارس الملكية أعلاه.
 */
function rmTarget(dir) {
  const resolved = path.resolve(dir);
  if (process.platform !== 'win32' || resolved.startsWith('\\\\?\\')) return resolved;
  return '\\\\?\\' + resolved;
}

function tryRemove(dir, maxRetries) {
  fs.rmSync(rmTarget(dir), { recursive: true, force: true, maxRetries, retryDelay: 100 });
  return !fs.existsSync(dir);
}

/** أحدث mtime للمجلد وأبنائه المباشرين: الكتابة المتداخلة لا تُحدّث الأب. */
function newestMtimeMs(dir) {
  let newest = fs.statSync(dir).mtimeMs;
  let children = [];
  try { children = fs.readdirSync(dir); } catch (_) { return newest; }
  for (const child of children) {
    try { newest = Math.max(newest, fs.statSync(path.join(dir, child)).mtimeMs); } catch (_) { /* اختفى */ }
  }
  return newest;
}

function sweepStale(now = Date.now()) {
  let entries = [];
  try { entries = fs.readdirSync(TMP_ROOT, { withFileTypes: true }); } catch (_) { return 0; }
  const candidates = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || !OWNED_NAME.test(entry.name)) continue;
    const full = path.join(TMP_ROOT, entry.name);
    if (!isOwnedTempDir(full)) continue;
    try {
      const mtimeMs = newestMtimeMs(full);
      if (now - mtimeMs >= STALE_MS) candidates.push({ full, mtimeMs });
    } catch (_) { /* يبقى للكنس القادم */ }
  }
  candidates.sort((a, b) => a.mtimeMs - b.mtimeMs); // الأقدم أولًا: تقدّم مضمون كل كنس
  let removed = 0;
  for (const { full } of candidates.slice(0, SWEEP_MAX)) {
    try {
      // مقفل؟ يُتخطّى بهدوء للكنس القادم — لا قتل عمليات ولا كسر أقفال.
      if (tryRemove(full, 3)) removed += 1;
    } catch (_) { /* يبقى للكنس القادم */ }
  }
  return removed;
}

sweepStale();
// تشغيل طويل واحد لا يعيد تحميل helpers (require cache)، فالكنس عند
// التحميل وحده لا يمسّ ما تسرّب أثناء التشغيل نفسه. كنس دوري خفيف
// أثناء حياة العملية فقط (unref: لا يُبقي العملية حيّة).
const sweepTimer = setInterval(() => sweepStale(), 5 * 60 * 1000);
if (sweepTimer.unref) sweepTimer.unref();

/** مجلد مؤقت فريد لكل اختبار */
function tempDir(prefix = 'elos-test-') {
  // بادئة قصيرة آمنة وتبدأ بـelos- دائمًا، وإلا لن يجدها الكنس أبدًا.
  let safe = String(prefix).replace(/[\\/]/g, '-');
  if (!safe.startsWith('elos-')) safe = 'elos-' + safe;
  safe = safe.slice(0, 24);
  fs.mkdirSync(TMP_ROOT, { recursive: true });
  return fs.mkdtempSync(path.join(TMP_ROOT, safe));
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
/**
 * مجلدات فشل حذفها الآن (مقبض SQLite/Electron لم يُحرَّر بعد).
 * تُعاد محاولتها أثناء التشغيل نفسه بدل انتظار كنس التشغيل القادم
 * بعد عشر دقائق — وهو الانتظار الذي راكم ~150 مجلدًا كل تشغيل.
 */
const pendingCleanup = new Map(); // dir -> عدد المحاولات المؤجلة
const DEFERRED_DELAYS_MS = [5000, 15000, 30000, 60000, 120000];

function scheduleDeferredCleanup(dir) {
  const attempt = pendingCleanup.get(dir) || 0;
  if (attempt >= DEFERRED_DELAYS_MS.length) return; // الكنس الدوري يتولّى الباقي
  pendingCleanup.set(dir, attempt + 1);
  const timer = setTimeout(() => {
    try {
      if (tryRemove(dir, 5)) { pendingCleanup.delete(dir); return; }
    } catch (_) { /* ما زال مقفلًا */ }
    scheduleDeferredCleanup(dir);
  }, DEFERRED_DELAYS_MS[attempt]);
  if (timer.unref) timer.unref();
}

// محاولة أخيرة متزامنة عند الخروج الطبيعي للمجلدات المعلّقة فقط —
// لا لمجلدات لم يُطلب حذفها أصلًا.
process.once('exit', () => {
  for (const dir of pendingCleanup.keys()) {
    try { tryRemove(dir, 3); } catch (_) { /* الكنس القادم */ }
  }
});

function cleanup(dir) {
  if (!isOwnedTempDir(dir)) return false; // خارج tmp/elos-* : لا نمسّه
  try {
    // ميزانية إعادة أطول من 10×50ms: التعليق أعلاه يقول إن المقبض
    // يبقى «لثوانٍ» بعد close()، فخمسمئة ميلي ثانية لا تكفي بالتعريف.
    if (tryRemove(dir, 20)) { pendingCleanup.delete(dir); return true; }
  } catch (_) { /* مؤجَّل أدناه، لا مُبتلَع */ }
  scheduleDeferredCleanup(dir);
  return false;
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

/**
 * أمر تشغيل Electron للاختبارات الحقيقية (t72/t76/t-FONT).
 *
 * على Windows لا يتغيّر شيء. على Linux بلا شاشة (VM/CI) يحتاج Electron
 * إطارًا افتراضيًا، وكـroot يرفض الإقلاع أصلًا بلا --no-sandbox
 * (FATAL: Running as root without --no-sandbox). بلا هذا كانت الاختبارات
 * الحقيقية حمراء في أي بيئة Linux معزولة رغم سلامة المنتج — فشل بيئة
 * يُقرأ كفشل كود. المفاتيح تسبق '.' لأنها مفاتيح Chromium لا وسائط تطبيق.
 */
function electronCommand(electron, args, env = process.env) {
  const switches = [];
  if (process.platform === 'linux') {
    if (typeof process.getuid === 'function' && process.getuid() === 0) {
      switches.push('--no-sandbox');
    }
    if (!env.DISPLAY) switches.push('--ozone-platform=headless', '--disable-gpu');
  }
  return { command: electron, args: [...switches, ...args] };
}

module.exports = { SCHEMA, BASELINE, TMP_ROOT, tempDir, dbPaths, cleanup, sweepStale, isOwnedTempDir, fakeIpc, vendorSources, electronCommand };
