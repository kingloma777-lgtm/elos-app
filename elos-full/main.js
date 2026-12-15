// main.js — Thin coordinator that imports from main/ modules
const { app, BrowserWindow, Menu, protocol, globalShortcut, screen, ipcMain, dialog, shell } = require('electron');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const http = require('http');
const os = require('os');
const _ctx = require('./db/context');

// Load .env file for Supabase credentials
try {
  const envPath = path.join(__dirname, '.env');
  if (fs.existsSync(envPath)) {
    const envContent = fs.readFileSync(envPath, 'utf8');
    for (const line of envContent.split('\n')) {
      const trimmed = line.trim();
      if (trimmed && !trimmed.startsWith('#')) {
        const eqIndex = trimmed.indexOf('=');
        if (eqIndex > 0) {
          const key = trimmed.substring(0, eqIndex).trim();
          const value = trimmed.substring(eqIndex + 1).trim();
          if (!process.env[key]) {
            process.env[key] = value;
          }
        }
      }
    }
  }
} catch(_) {}

// Import modules
const config = require('./config');
const { initDb } = require('./db');
const { LicenseManager } = require('./license');
const { initSync, startSyncTimer, stopSyncTimer, triggerFullSync, getSyncStatus, syncNow, setMobileRequestBridge, createRouteCaller } = require('./supabase-sync');
const network = require('./main/network');
const session = require('./main/session');
const windows = require('./main/windows');
const ipcHandlers = require('./main/ipc-handlers');
const httpServer = require('./main/http-server');

// ─────────────────────────────────────────────────────────────────────────
// Startup log to disk — نكتب مراحل الإقلاع في ملف عشان لو البرنامج هنج عند
// عميل (مفيش console في النسخة المثبتة) نعرف وقف عند أي خطوة بالظبط.
// ─────────────────────────────────────────────────────────────────────────
let STARTUP_LOG = null;
try {
  STARTUP_LOG = path.join(app.getPath('userData'), 'startup.log');
  // Rotate: امنع الملف نفسه من إنه يكبر بلا حدود (سقف ~1MB)
  try {
    const st = fs.statSync(STARTUP_LOG);
    if (st.size > 1024 * 1024) fs.writeFileSync(STARTUP_LOG, '');
  } catch (_) { /* الملف لسه مش موجود */ }
  fs.appendFileSync(STARTUP_LOG, `\n===== BOOT ${new Date().toISOString()} =====\n`);
} catch (_) { STARTUP_LOG = null; }

function logStartup(msg) {
  if (!STARTUP_LOG) return;
  try { fs.appendFileSync(STARTUP_LOG, `[${new Date().toISOString()}] ${msg}\n`); } catch (_) {}
}

// Safe Console - Prevent EPIPE errors on startup
// JSON.stringify جوه try — كائن circular ماينفعش يكسر الـ caller بتاع safeLog
const _fmtArg = (a) => {
  if (typeof a === 'string') return a;
  try { return JSON.stringify(a); } catch (_) { return String(a); }
};
const safeLog = (...args) => {
  try { if (process.stdout && process.stdout.writable) console.log(...args); } catch (e) { /* Ignore EPIPE */ }
  try { logStartup(args.map(_fmtArg).join(' ')); } catch (_) {}
};
const safeError = (...args) => {
  try { if (process.stderr && process.stderr.writable) console.error(...args); } catch (e) { /* Ignore EPIPE */ }
  try { logStartup('ERROR: ' + args.map(a => (a && a.stack) || _fmtArg(a)).join(' ')); } catch (_) {}
};
process.stdout?.on?.('error', (err) => { if (err.code === 'EPIPE') return; throw err; });
process.stderr?.on?.('error', (err) => { if (err.code === 'EPIPE') return; throw err; });

// ─────────────────────────────────────────────────────────────────────────
// Early Chromium cache purge — يشيل مجلدات الكاش التالفة/الضخمة على مستوى
// الملفات *قبل* app.whenReady، عشان Chromium ميهنجش وهو بيحمّل كاش تالف على
// جهاز قديم/قرص بطيء. بيمسح الكاش بس (آمن) — مش بيمسّ داتا الحسابات إطلاقاً
// (elos.db مخزّنة على بارتيشن منفصل، مش في userData).
// كان في تنظيف داخل whenReady عبر clearCache()، بس ده بييجي متأخر لو الهنج
// حصل أثناء تهيئة Chromium نفسها.
// ─────────────────────────────────────────────────────────────────────────
const CACHE_VERSION_FILE = 'cache-version.json';
const CACHE_BOOT_SENTINEL = 'cache-startup-pending.json';
let chromiumCachePolicy = { shouldPurge: true, reason: 'fail-safe: not evaluated' };

function purgeChromiumCaches(userDataPath) {
  const CACHE_DIRS = [
    'Cache', 'Code Cache', 'GPUCache', 'DawnCache', 'DawnGraphiteCache',
    'DawnWebGPUCache', 'ShaderCache', 'GrShaderCache', 'GraphiteDawnCache'
  ];
  let allPurged = true;
  if (!userDataPath) {
    try { userDataPath = app.getPath('userData'); }
    catch (e) {
      logStartup(`[CACHE] cannot resolve userData for fail-safe purge: ${e.message}`);
      return false;
    }
  }
  for (const dir of CACHE_DIRS) {
    const target = path.join(userDataPath, dir);
    try {
      if (fs.existsSync(target)) {
        fs.rmSync(target, { recursive: true, force: true });
        logStartup(`[CACHE] purged ${dir}`);
      }
    } catch (e) {
      allPurged = false;
      logStartup(`[CACHE] failed to purge ${dir}: ${e.message}`);
    }
  }
  return allPurged;
}

function prepareChromiumCachePolicy() {
  const policy = {
    shouldPurge: true,
    reason: 'fail-safe',
    userDataPath: null,
    version: null,
    versionFile: null,
    sentinelFile: null,
    earlyPurgeSucceeded: false
  };

  try {
    policy.userDataPath = app.getPath('userData');
    policy.version = app.getVersion();
    policy.versionFile = path.join(policy.userDataPath, CACHE_VERSION_FILE);
    policy.sentinelFile = path.join(policy.userDataPath, CACHE_BOOT_SENTINEL);

    let cachedVersion = null;
    if (fs.existsSync(policy.versionFile)) {
      const saved = JSON.parse(fs.readFileSync(policy.versionFile, 'utf8'));
      cachedVersion = saved && saved.version;
      if (typeof cachedVersion !== 'string') throw new Error('invalid cache version metadata');
    }
    const previousBootIncomplete = fs.existsSync(policy.sentinelFile);
    const reasons = [];
    if (cachedVersion !== policy.version) reasons.push(`version ${cachedVersion || 'none'} -> ${policy.version}`);
    if (previousBootIncomplete) reasons.push('previous boot did not reach first render');
    policy.shouldPurge = reasons.length > 0;
    policy.reason = reasons.join('; ') || `warm boot ${policy.version}`;

    // يتكتب قبل whenReady وأي تهيئة Chromium؛ لو الإقلاع وقف قبل أول رسمة
    // هيفضل موجود ويجبر الإقلاع التالي على مسح تعافي.
    try {
      fs.writeFileSync(policy.sentinelFile, JSON.stringify({
        version: policy.version,
        startedAt: new Date().toISOString()
      }));
    } catch (e) {
      policy.shouldPurge = true;
      policy.reason += `; fail-safe sentinel write failed: ${e.message}`;
    }
  } catch (e) {
    policy.shouldPurge = true;
    policy.reason = `fail-safe metadata error: ${e.message}`;
    logStartup(`[CACHE] ${policy.reason}`);
  }

  if (policy.shouldPurge) {
    logStartup(`[CACHE] purge required: ${policy.reason}`);
    policy.earlyPurgeSucceeded = purgeChromiumCaches(policy.userDataPath);
    logStartup(`[CACHE] early purge ${policy.earlyPurgeSucceeded ? 'completed' : 'incomplete'}`);
  } else {
    logStartup(`[CACHE] purge skipped: ${policy.reason}`);
  }
  return policy;
}

function armCacheStartupSuccessSentinel(policy) {
  if (!policy || !policy.sentinelFile) return;
  let cleared = false;
  const clearAfterFirstRender = () => {
    if (cleared) return;
    cleared = true;
    app.removeListener('browser-window-created', onWindowCreated);
    try {
      fs.rmSync(policy.sentinelFile, { force: true });
      logStartup('[CACHE] startup sentinel cleared after first render');
    } catch (e) {
      // سيظل العلم موجوداً، وبالتالي الإقلاع التالي يعمل مسح تعافي تلقائياً.
      logStartup(`[CACHE] failed to clear startup sentinel: ${e.message}`);
    }
  };
  const onWindowCreated = (_event, win) => {
    const rendered = () => setImmediate(clearAfterFirstRender);
    win.once('ready-to-show', rendered);
    win.webContents.once('did-finish-load', () => {
      if (win.isVisible()) rendered();
    });
  };
  app.on('browser-window-created', onWindowCreated);
}

// ⚡ نفعّل window.gc() في الـ renderer عشان "تحرير الذاكرة" (memory relief) يقدر
// يرجّع الرام فوراً بعد تحرير الصفحات الخلفية بدل الانتظار للـ GC التلقائي.
try { app.commandLine.appendSwitch('js-flags', '--expose-gc'); } catch (_) {}

// ملاحظة: الـ purge نفسه بيتنفّذ بعد الحصول على الـ single-instance lock (تحت) —
// عشان نسخة تانية بتفتح بالغلط ماتمسحش كاش النسخة الشغّالة وهو مفتوح.

// Mutable state
let virtualServer = null;
let db;
let activeSessions;
let getUserPermissions;
let licenseManager;
let dbReady = false;
let SAFE_DATA_PATH = null;

// Safe Data Path - store data on non-system partition
// ═══════════════════════════════════════════════════════════════════
// 📁 مجلد بيانات المحل — المنطق نفسه في `main/data-path.js` (متجرّب في Jest)
// ═══════════════════════════════════════════════════════════════════
// ⚠️ الاختيار الأعمى بـ«أول حرف بارتيشن» كان بيكسر المحل: فلاشة بتاخد حرف
//    أقل من قرص البيانات → البرنامج يعمل مجلد فاضي عليها ويفتح قاعدة جديدة،
//    فالمحل يفتح ويلاقي بياناته «اتمسحت». دلوقتي: المسار المحفوظ أولاً، ثم
//    قاعدة موجودة فعلاً، ثم قرص ثابت — والفلاشة مستبعدة من التنصيب الجديد.
const dataPathModule = require('./main/data-path');
const platform = require('./main/platform');

/** نوع القرص (ثابت / قابل للفصل) — بيتقرا مرة واحدة عند الإقلاع */
let _driveKinds = null;
function getDriveKinds() {
  if (_driveKinds) return _driveKinds;
  _driveKinds = platform.driveKinds({ log: safeLog });
  return _driveKinds;
}

function getSafeDataPath() {
  const pointerFile = path.join(app.getPath('userData'), 'data-path.json');
  const io = {
    fs, path,
    env: process.env,
    systemDrive: (process.env.SystemDrive || 'C:').charAt(0).toUpperCase(),
    pointerFile,
    driveKind: letter => getDriveKinds().get(letter) || 'unknown',
    log: safeLog
  };

  let result = dataPathModule.resolveDataPath(io);

  // 🛑 المسار المحفوظ مش متوصل — ممنوع نبدأ قاعدة جديدة في صمت.
  if (result.status === 'missing') {
    const alternatives = result.candidates || [];
    const buttons = ['إعادة المحاولة', 'اختيار مجلد البيانات', 'إغلاق البرنامج'];
    if (alternatives.length) buttons.splice(2, 0, `استخدام ${alternatives[0]}`);

    const choice = dialog.showMessageBoxSync({
      type: 'error',
      title: 'مجلد البيانات مش متوصل',
      message: 'البرنامج مش لاقي مجلد البيانات:\n' + result.rememberedPath,
      detail:
        'ده معناه غالباً إن القرص أو البارتيشن اللي عليه بيانات المحل مش متوصل دلوقتي.\n\n' +
        'البرنامج مش هيفتح قاعدة جديدة عشان مايضيّعش شغلك. وصّل القرص واضغط إعادة المحاولة، ' +
        'أو اختار مكان مجلد البيانات بنفسك.',
      buttons,
      defaultId: 0,
      cancelId: buttons.length - 1,
      noLink: true
    });

    const pressed = buttons[choice];
    if (pressed === 'إعادة المحاولة') {
      result = dataPathModule.resolveDataPath(io);
      if (result.status === 'missing') { app.exit(0); return null; }
    } else if (pressed && pressed.startsWith('استخدام ')) {
      result = { status: 'ok', path: alternatives[0], source: 'user-picked-existing' };
    } else if (pressed === 'اختيار مجلد البيانات') {
      const picked = dialog.showOpenDialogSync({
        title: 'اختار مجلد بيانات المحل',
        properties: ['openDirectory', 'createDirectory']
      });
      if (!picked || !picked.length) { app.exit(0); return null; }
      result = { status: 'ok', path: picked[0], source: 'user-picked' };
    } else {
      app.exit(0);
      return null;
    }
  }

  // نفتكر الاختيار عشان تبديل حروف الأقراص مايغيّرش القرار تاني
  // (rememberChoice بتستثني ELOS_DATA_PATH — القرار الصريح مش بيتفتكر)
  dataPathModule.rememberChoice(fs, path, pointerFile, result);
  safeLog(`[DATA] مجلد البيانات: ${result.path} (${result.source})`);
  return result.path;
}

// Migrate old data to safe path (one-time)
function migrateDataIfNeeded(oldPath, newPath) {
  if (oldPath === newPath) return;
  for (const file of ['elos.db', 'license.enc', 'machine.id']) {
    const oldFile = path.join(oldPath, file);
    const newFile = path.join(newPath, file);
    try {
      if (fs.existsSync(oldFile) && !fs.existsSync(newFile)) {
        fs.copyFileSync(oldFile, newFile);
        safeLog(`[MIGRATE] Migrated ${file} to safe location`);
      }
    } catch (e) {
      safeError(`[MIGRATE] Failed to migrate ${file}:`, e.message);
    }
  }
}

// Initialize windows module early (needed for showElosAlreadyRunningDialog before app.whenReady)
windows.init({
  app, BrowserWindow, screen, dialog, shell, Menu, globalShortcut,
  clearSession: () => session.clearSession(),
  checkRateLimit: (u) => session.checkRateLimit(u),
  clearRateLimit: (u) => session.clearRateLimit(u),
  isClientMode: () => network.isClientMode(app.getPath('userData')),
  remoteLogin: (u, p) => network.remoteLogin(u, p),
  getUserPermissions: null,
  activeSessions: null,
  licenseManager: null,
  dbReady: () => dbReady,
  getDb: () => db,
  getCrypto: () => crypto
});

// Register custom protocol BEFORE app.whenReady
protocol.registerSchemesAsPrivileged([{
  scheme: 'elos-db',
  privileges: {
    standard: true,
    secure: true,
    supportFetchAPI: true,
    corsEnabled: true,
    bypassCSP: true
  }
}]);

// Single Instance Lock
const gotTheLock = app.requestSingleInstanceLock();
let isSecondInstance = false;

if (!gotTheLock) {
  console.log('[MAIN] Another instance is already running. Quitting...');
  isSecondInstance = true;
  windows.showElosAlreadyRunningDialog({
    title: '\u0627\u0644\u0628\u0631\u0646\u0627\u0645\u062c \u0645\u0641\u062a\u0648\u062d \u0628\u0627\u0644\u0641\u0639\u0644',
    body: '\u26a0\ufe0f \u0627\u0644\u0628\u0631\u0646\u0627\u0645\u062c \u064a\u0639\u0645\u0644 \u0628\u0627\u0644\u0641\u0639\u0644!\n\n\u0644\u0627 \u064a\u0645\u0643\u0646 \u0641\u062a\u062d \u0623\u0643\u062b\u0631 \u0645\u0646 \u0646\u0633\u062e\u0629 \u0645\u0646 \u0627\u0644\u0628\u0631\u0646\u0627\u0645\u062c \u0641\u064a \u0646\u0641\u0633 \u0627\u0644\u0648\u0642\u062a.\n\n\u0625\u0630\u0627 \u0644\u0645 \u062a\u062c\u062f \u0646\u0627\u0641\u0630\u0629 \u0627\u0644\u0628\u0631\u0646\u0627\u0645\u062c:\n\u2022 \u062a\u062d\u0642\u0642 \u0645\u0646 \u0634\u0631\u064a\u0637 \u0627\u0644\u0645\u0647\u0627\u0645\n\u2022 \u0623\u0648 \u0623\u063a\u0644\u0642 \u0627\u0644\u0628\u0631\u0646\u0627\u0645\u062c \u0645\u0646 Task Manager\n\u2022 \u0623\u0648 \u0623\u0639\u062f \u062a\u0634\u063a\u064a\u0644 \u0627\u0644\u0643\u0645\u0628\u064a\u0648\u062a\u0631',
    onClose: () => app.quit()
  });
} else {
  console.log('[MAIN] Single instance lock acquired');
  // قرار الكاش + علم الإقلاع هنا بس (بعد امتلاك الـlock) وقبل whenReady.
  // تحديث/إقلاع سابق فاشل/خطأ metadata = مسح؛ الإقلاع الدافي = احتفاظ بالكاش.
  logStartup('[MAIN] lock acquired, evaluating Chromium cache policy...');
  chromiumCachePolicy = prepareChromiumCachePolicy();
  armCacheStartupSuccessSentinel(chromiumCachePolicy);
  logStartup(`[MAIN] cache policy ready: ${chromiumCachePolicy.shouldPurge ? 'purge' : 'keep'} (${chromiumCachePolicy.reason})`);
}

// IPC handler for already-running dialog close button
ipcMain.on('already-running-dialog-closed', () => { app.quit(); });

// Second instance handler - focus existing window
app.on('second-instance', (event, commandLine, workingDirectory) => {
  console.log('[MAIN] Second instance attempted, focusing existing window...');
  const mainWin = windows.getMainWindow();
  const loginWin = windows.getLoginWindow();
  const licenseWin = windows.getLicenseWindow();
  const setupWin = windows.getSetupWindow();
  // ⚠️ mainWindow بتتعمل مخفية وفاضية عند الإقلاع (المحتوى بيتحمّل بعد اللوجن) —
  // لو فضّلناها وهي مش ظاهرة بنعرض نافذة سودا فاضية فوق شاشة اللوجن الحقيقية.
  const mainVisible = mainWin && !mainWin.isDestroyed() && mainWin.isVisible();
  const windowToFocus = (mainVisible ? mainWin : null) || loginWin || licenseWin || setupWin;
  if (windowToFocus) {
    if (windowToFocus.isMinimized()) windowToFocus.restore();
    windowToFocus.show();
    windowToFocus.focus();
  }
  console.log('[MAIN] Focused existing window instead of showing duplicate dialog');
});

// Main initialization
if (gotTheLock) {
  app.whenReady().then(async () => {
    console.log('[MAIN] App ready, initializing...');
    logStartup('[MAIN] app.whenReady reached');
    console.time('[MAIN] Total initialization time');

    // إشعارات Windows تحتاج AppUserModelId (فى الديف مش بيتظبط تلقائياً) —
    // من غيره new Notification() بيتبلع بصمت. نفس appId بتاع electron-builder.
    try { app.setAppUserModelId('com.elos.accounting'); } catch (_) {}

    // أحدث ملفات renderer بعد التحديث + تعافي من إقلاع فاشل، لكن مش كل إقلاع.
    if (chromiumCachePolicy.shouldPurge) {
      let inAppPurgeSucceeded = false;
      try {
        const { session: electronSession } = require('electron');
        await electronSession.defaultSession.clearCache();
        await electronSession.defaultSession.clearCodeCaches({});
        inAppPurgeSucceeded = true;
        console.log('[MAIN] Renderer cache cleared:', chromiumCachePolicy.reason);
        logStartup('[MAIN] renderer cache cleared (in-app): ' + chromiumCachePolicy.reason);
      } catch (e) {
        console.warn('[MAIN] clearCache failed:', e && e.message);
        logStartup('[CACHE] in-app purge failed: ' + (e && e.message));
      }

      // متسجّلش النسخة إلا لو المسح المبكر والمتأخر نجحوا؛ أي فشل يعيد المحاولة
      // في الإقلاع التالي بدل ما يثبت metadata كاذبة ويحتفظ بكاش محتمل التلف.
      if (chromiumCachePolicy.earlyPurgeSucceeded && inAppPurgeSucceeded && chromiumCachePolicy.versionFile) {
        try {
          fs.writeFileSync(chromiumCachePolicy.versionFile, JSON.stringify({
            version: chromiumCachePolicy.version,
            clearedAt: new Date().toISOString()
          }));
          logStartup(`[CACHE] recorded cleared version ${chromiumCachePolicy.version}`);
        } catch (e) {
          logStartup(`[CACHE] failed to record cleared version: ${e.message}`);
        }
      }
    } else {
      console.log('[MAIN] Renderer cache kept:', chromiumCachePolicy.reason);
      logStartup('[MAIN] renderer cache kept (warm boot): ' + chromiumCachePolicy.reason);
    }

    // Safe data path
    SAFE_DATA_PATH = getSafeDataPath();
    console.log('[MAIN] Data path:', SAFE_DATA_PATH);
    logStartup('[MAIN] data path = ' + SAFE_DATA_PATH);

    // 🔌 نسخة تشخيص مفصولة؟ لازم **هنا** بالظبط: بعد ما المسار اتحدد
    //    وقبل تهيئة الترخيص (أول حاجة بتنادي الشبكة). راجع detached-guard.js
    //    — القفل بيفضّي رابط الـproxy فكل القنوات بتقف من غير ما تعرف بيه.
    try {
      const guard = require('./main/detached-guard')
        .applyDetachedGuard(SAFE_DATA_PATH, (m) => { console.log(m); try { logStartup(m); } catch (_) {} });
      if (guard.detached) global.__ELOS_DETACHED__ = guard.marker || true;
    } catch (e) {
      console.error('[MAIN] detached guard failed:', e.message);
    }

    // Migrate old data
    const oldDataPath = app.getPath('userData');
    migrateDataIfNeeded(oldDataPath, SAFE_DATA_PATH);

    // Complete backup restore from previous run
    const restoredMarker = path.join(SAFE_DATA_PATH, 'elos.db.restored');
    if (fs.existsSync(restoredMarker)) {
      try {
        const dbPath = path.join(SAFE_DATA_PATH, 'elos.db');
        // ⚠️ شبكة أمان قبل الدوس على القاعدة الحية:
        // 1) الماركر لازم يكون SQLite صالح (ممكن يكون اتكتب من إصدار قديم من غير فحص)
        const fd = fs.openSync(restoredMarker, 'r');
        const header = Buffer.alloc(16);
        fs.readSync(fd, header, 0, 16, 0);
        fs.closeSync(fd);
        let bad = null;
        if (!header.toString('utf8').startsWith('SQLite format 3')) {
          bad = 'الملف مش قاعدة SQLite';
        } else {
          // 🔴 الترويسة لوحدها مابتكفيش: ملف اتقطع في النص أوله سليم وآخره
          //    ناقص، وبيعدّي الفحص القديم ويدوس على قاعدة شغّالة. الفحص ده
          //    بيمسك ده — والمكان هنا بقصد عشان يغطي **كل** مسارات الاستعادة
          //    (السحابية واليدوية من ملف) مش واحد بس.
          try {
            const Database = require('better-sqlite3');
            const probe = new Database(restoredMarker, { readonly: true, fileMustExist: true });
            try {
              const r = probe.pragma('integrity_check', { simple: true });
              if (r !== 'ok') bad = 'فحص السلامة فشل: ' + String(r).slice(0, 120);
            } finally { probe.close(); }
          } catch (e) {
            bad = 'تعذّر فتح النسخة: ' + e.message;
          }
        }
        if (bad) {
          // بنسيب الملف مكانه باسم تاني بدل ما نمسحه — لو العميل كلّم الدعم
          // يبقى فيه حاجة تتفحص، والأهم إن القاعدة الحية ما اتلمستش.
          try { fs.renameSync(restoredMarker, restoredMarker + '.rejected'); } catch (_) {
            try { fs.unlinkSync(restoredMarker); } catch (_) {}
          }
          console.error('[MAIN] Restore aborted: ' + bad);
          try { logStartup('[MAIN] restore rejected: ' + bad); } catch (_) {}
        } else {
          // 2) نسخة من القاعدة الحالية قبل الاستبدال — لو الاستعادة طلعت غلط فيه رجوع
          if (fs.existsSync(dbPath)) {
            fs.copyFileSync(dbPath, path.join(SAFE_DATA_PATH, 'elos.db.pre-restore'));
          }
          fs.copyFileSync(restoredMarker, dbPath);
          fs.unlinkSync(restoredMarker);
          console.log('[MAIN] Restore completed: database replaced from backup (previous DB kept as elos.db.pre-restore).');
        }
      } catch (e) {
        console.error('[MAIN] Restore failed:', e.message);
      }
    }

    // Initialize session module
    session.initSession(app.getPath('userData'), config);

    // Initialize license manager
    console.log('[MAIN] Initializing license manager...');
    logStartup('[MAIN] initializing license manager...');
    licenseManager = new LicenseManager(SAFE_DATA_PATH);
    console.log('[MAIN] Machine ID:', licenseManager.getMachineId());
    logStartup('[MAIN] license manager ready');

    // Initialize database
    console.log('[MAIN] Initializing database...');
    logStartup('[MAIN] initializing database (migrations)...');
    console.time('[MAIN] Database initialization');
    const dbInstance = initDb(SAFE_DATA_PATH, licenseManager);
    db = dbInstance.db;
    activeSessions = dbInstance.activeSessions;
    getUserPermissions = dbInstance.getUserPermissions;
    console.timeEnd('[MAIN] Database initialization');

    // ⛔ ترقية ناقصة = القاعدة مش معتمدة، حتى لو التطبيق قام عادي.
    //    كل ميجريشن ملفوفة بـtry/catch بتطبع وتكمل، فالخطأ كان بيضيع في اللوج
    //    والعميل يفضل شغال على قاعدة ناقصة من غير ما حد ياخد باله (UPG-003).
    if (dbInstance.migrationFailures && dbInstance.migrationFailures.length) {
      const failures = dbInstance.migrationFailures;
      const steps = failures.map(f => '• ' + f.step + ': ' + f.error).join('\n');
      const logFile = path.join(SAFE_DATA_PATH, 'migration-failures.log');
      console.error('[MAIN] ⛔ الترقية ما اكتملتش:\n' + steps);
      logStartup('[MAIN] MIGRATION FAILURES (' + failures.length + '): ' +
        failures.map(f => f.step).join(' | '));
      try {
        fs.writeFileSync(logFile, new Date().toISOString() + '\n' + steps + '\n', 'utf8');
      } catch (_) {}
      try {
        dialog.showErrorBox(
          'الترقية ما اكتملتش',
          'فيه ' + failures.length + ' خطوة ترقية فشلت، والبرنامج شغال على قاعدة ناقصة.\n\n' +
          steps + '\n\n' +
          'اقفل البرنامج وكلّم الدعم قبل ما تشتغل على البيانات دي — التفاصيل كمان في:\n' + logFile
        );
      } catch (_) {}
    }

    console.log('[MAIN] Database initialized');
    logStartup('[MAIN] database initialized OK');
    dbReady = true;

    // Update windows module with DB-dependent refs
    windows.updateRefs({
      getUserPermissions,
      activeSessions,
      licenseManager,
      dbReady: () => dbReady,
      getDb: () => db
    });

    // 🔴 التسجيل على الخدمة **مابقاش هنا**.
    //    كان بيتعمل حساب محل جديد وقت الإقلاع — قبل ما شاشة التفعيل
    //    تفتح أصلاً. فالعميل اللي بيعمل «رجّع محلك» كان جهازه حجز حساب
    //    بالفعل، وبعدين الاستعادة بتكتب حساب المحل القديم فوقه والأول
    //    يفضل يتيم على Supabase. وكل تركيب تجريبي اتساب كان بيسيب حساب.
    //    دلوقتي: الإقلاع بيحمّل الهوية المتخزّنة بس (من غير أي نداء شبكة)،
    //    والتسجيل بيحصل عند أول فعل بيحتاجه فعلاً — شوف main/provisioning.js
    //    و docs/orphan-shop-accounts-plan.md
    try {
      require('./main/provisioning').loadExisting(db);
    } catch (e) {
      console.error('[MAIN] Failed to load stored SHOP_ID:', e.message);
    }

    // Supabase sync initialization
    // P1 (docs/v5/P1-sync-accuracy-design.md 2.2): الملخصات وsync_kpis بتتحسب من
    // راوتات الديسكتوب نفسها (نفس handleProtocolRequest بجلسة نظام مؤقتة).
    initSync(db, { callRoute: createRouteCaller({ handleProtocolRequest: dbInstance.handleProtocolRequest, activeSessions, getUserPermissions }, () => db) });
    // 📥 جسر طلبات الموبايل: يسمح لدورة الـ sync بتطبيق طلبات الإضافة الواردة
    // من التطبيق عبر مسارات db.js نفسها (جلسة نظام مؤقتة بصلاحية admin)
    setMobileRequestBridge({
      handleProtocolRequest: dbInstance.handleProtocolRequest,
      activeSessions,
      getUserPermissions,
      // هوية الحاجز في طابور الموبايل (P0): بصمة مشتقة من رقم الجهاز + الفرع + النسخة
      getMachineId: () => { try { return licenseManager ? licenseManager.getMachineId() : null; } catch (_) { return null; } },
      appVersion: app.getVersion(),
    });
    startSyncTimer(db);

    // 🧾 P4: مزامنة حالة الفاتورة المعلّقة للموبايل + مؤقّت الانتهاء/التنبيه + إشعارات المالك
    try {
      const heldNotify = require('./main/held-notify');
      require('./db/held-purchases').setOwnerNotifier((n) => heldNotify.notifyOwners(n.title, n.message, n.data));
      require('./main/held-sync').start({ getDb: () => db, transport: require('./main/sync-transport'), log: console.log, recordError: (e) => console.error('[HELD-SYNC]', e && e.message) });
      require('./main/held-expiry').start({ getDb: () => db, log: console.log, recordError: (e) => console.error('[HELD-EXPIRY]', e && e.message) });
    } catch (e) {
      console.error('[HELD] start error:', e && e.message);
    }

    // مزامنة الفروع — مؤقّت مستقل عن مزامنة الموبايل.
    // بيشتغل دايماً، وبيقرر بنفسه كل دورة: لو المحل فرع واحد (المزامنة
    // مقفولة) بيرجع فوراً من غير أي نداء شبكة.
    try {
      require('./main/branch-sync').startTimer(db);
    } catch (e) {
      console.warn('[BRANCH-SYNC] تعذّر تشغيل المؤقّت:', e.message);
    }

    // Create HTTP server using module
    console.log('[MAIN] Creating HTTP Server...');
    console.time('[MAIN] HTTP Server creation');
    virtualServer = httpServer.createServer({
      dbInstance,
      getDb: () => db,
      syncNow,
      triggerFullSync,
      getSyncStatus,
      SERVER_HOST: network.SERVER_HOST,
      SERVER_PORT: network.SERVER_PORT,
      NETWORK_MODE: network.NETWORK_MODE,
      getLocalIPAddresses: network.getLocalIPAddresses,
      isSecondInstance,
      showElosAlreadyRunningDialog: windows.showElosAlreadyRunningDialog,
      safeLog,
      safeError,
      app,
      dirname: __dirname,
      // 🔴 لازم: `resolveBindHost` بيقرا `network-config.json` من هنا عشان
      //    يحدد الجهاز مستقل ولا سيرفر. من غيره المسار بيبقى `undefined`،
      //    الدور مابيتقراش، والجهاز بيفضل على loopback حتى لو المستخدم
      //    ضبطه «سيرفر» — والجهاز الفرعي مايوصلش.
      //    (وهو نفس المسار اللي شهادة HTTPS بتتولّد فيه.)
      dataPath: app.getPath('userData')
    });
    console.timeEnd('[MAIN] HTTP Server creation');

    // Register IPC handlers using module
    ipcHandlers.registerAll({
      ipcMain, app, BrowserWindow, dialog, shell,
      getMainWindow: windows.getMainWindow,
      getLoginWindow: windows.getLoginWindow,
      createLoginWindow: windows.createLoginWindow,
      checkAndShowSetup: windows.checkAndShowSetup,
      saveClientModeConfig: network.saveClientModeConfig,
      loadClientModeConfig: network.loadClientModeConfig,
      clearClientModeConfig: network.clearClientModeConfig,
      saveNetworkConfig: network.saveNetworkConfig,
      loadNetworkConfig: network.loadNetworkConfig,
      getNetworkState: network.getNetworkState,
      isClientMode: (udp) => network.isClientMode(udp || app.getPath('userData')),
      remoteLogin: network.remoteLogin,
      checkRateLimit: (u) => session.checkRateLimit(u),
      clearRateLimit: (u) => session.clearRateLimit(u),
      clearSession: () => session.clearSession(),
      triggerFullSync,
      getSyncStatus,
      getSafeDataPath,
      // عشان تغيير دور الجهاز (مستقل/سيرفر) يعيد ربط السيرفر فوراً
      getHttpServer: () => virtualServer,
      getDb: () => db,
      dbReady: () => dbReady,
      getUserPermissions: (...args) => getUserPermissions ? getUserPermissions(...args) : null,
      activeSessions: { set: (...a) => activeSessions.set(...a), get: (...a) => activeSessions.get(...a) },
      userDataPath: app.getPath('userData'),
      licenseManager
    });

    // 💬 خدمة واتساب (إرسال الفواتير) — بتشتغل تلقائياً لو مفعّلة من الإعدادات.
    // مش بتشتغل في وضع العميل (client mode) — جلسة واتساب واحدة على جهاز السيرفر بس
    // عشان جلستين ميتصارعوش على نفس حساب واتساب.
    try {
      if (!network.isClientMode(app.getPath('userData'))) {
        const waService = require('./main/whatsapp-service');
        waService.init({ app, BrowserWindow, getDb: () => db, safeLog, safeError });
        console.log('[MAIN] WhatsApp service initialized');
      } else {
        console.log('[MAIN] Client mode — WhatsApp service skipped (runs on server only)');
      }
    } catch (e) {
      safeError('[MAIN] WhatsApp service init failed:', e.message);
    }

    await new Promise(resolve => setTimeout(resolve, 100));

    // Create UI
    console.log('[MAIN] Creating UI...');
    console.time('[MAIN] UI creation');
    await windows.createWindow();
    console.timeEnd('[MAIN] UI creation');

    console.timeEnd('[MAIN] Total initialization time');
    console.log('[MAIN] App fully initialized and ready!');
  }).catch((e) => {
    // ⚠️ من غير الـ catch ده: أي خطأ في الإقلاع (قاعدة تالفة، ترخيص...) كان
    // بيتبلع في unhandledRejection والبروسيس يفضل شغال من غير أي نافذة —
    // العميل مش شايف حاجة ومش عارف يفرّق بينه وبين الهنج.
    console.error('[MAIN] FATAL: startup failed:', e);
    try { logStartup('[MAIN] FATAL startup error: ' + (e && e.stack || e)); } catch (_) {}
    try {
      dialog.showErrorBox('ELOS — خطأ في التشغيل',
        'حصل خطأ أثناء تشغيل البرنامج:\n\n' + (e && e.message ? e.message : String(e)) +
        '\n\nجرّب تعيد تشغيل البرنامج، ولو المشكلة استمرت كلّم الدعم.');
    } catch (_) {}
    app.quit();
  });
}

// Cleanup handlers
app.on('will-quit', () => {
  try { require('./main/whatsapp-service').stop(); } catch (_) {}
  stopSyncTimer();
  globalShortcut.unregisterAll();
  if (virtualServer) {
    virtualServer.close();
    console.log('[HTTP-SERVER] Server closed');
  }
});

app.on('window-all-closed', () => { if (platform.quitsWhenAllWindowsClosed()) app.quit(); });
app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) windows.createWindow(); });

process.on('unhandledRejection', (err) => { console.error('Unhandled promise rejection:', err); });

