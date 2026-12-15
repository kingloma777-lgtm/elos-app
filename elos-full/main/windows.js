// main/windows.js — Window creation and management
const path = require('path');
const fs = require('fs');
const platform = require('./platform');
const { nativeImage } = require('electron');

// App icon (loaded once, reused for all windows)
let appIcon = null;
function getAppIcon() {
  if (appIcon) return appIcon;
  try {
    const icoPath = path.join(__dirname, '..', 'build', 'icon.ico');
    if (fs.existsSync(icoPath)) {
      appIcon = nativeImage.createFromPath(icoPath);
    }
  } catch (_) {}
  return appIcon;
}

// Window references
let mainWindow = null;
let splashWindow = null;
let loginWindow = null;
let setupWindow = null;
let licenseWindow = null;
let transferWindow = null;

// 🔒 License runtime enforcement state
let _licenseLocked = false;      // true لما البرنامج يكون مقفول على شاشة التفعيل
let _licenseWatchdog = null;     // مؤقّت إعادة التحقق الدوري

// Dependencies injected via init()
let app = null;
let BrowserWindow = null;
let screen = null;
let dialog = null;
let shell = null;
let Menu = null;
let globalShortcut = null;

// External function references
let clearSession = null;
let checkRateLimit = null;
let clearRateLimit = null;
let isClientMode = null;
let remoteLogin = null;
let getUserPermissions = null;
let activeSessions = null;
let licenseManager = null;
let dbReady = null;
let getDb = null;
let getCrypto = null;

/**
 * Initialize windows module with Electron dependencies and external functions
 */
function init(deps) {
  app = deps.app;
  BrowserWindow = deps.BrowserWindow;
  screen = deps.screen;
  dialog = deps.dialog;
  shell = deps.shell;
  Menu = deps.Menu;
  globalShortcut = deps.globalShortcut;
  clearSession = deps.clearSession;
  checkRateLimit = deps.checkRateLimit;
  clearRateLimit = deps.clearRateLimit;
  isClientMode = deps.isClientMode;
  remoteLogin = deps.remoteLogin;
  getUserPermissions = deps.getUserPermissions;
  activeSessions = deps.activeSessions;
  licenseManager = deps.licenseManager;
  dbReady = deps.dbReady;
  getDb = deps.getDb;
  getCrypto = deps.getCrypto;
}

// Helper to update mutable refs from outside
function updateRefs(refs) {
  if (refs.getUserPermissions !== undefined) getUserPermissions = refs.getUserPermissions;
  if (refs.activeSessions !== undefined) activeSessions = refs.activeSessions;
  if (refs.licenseManager !== undefined) licenseManager = refs.licenseManager;
  if (refs.dbReady !== undefined) dbReady = refs.dbReady;
  if (refs.getDb !== undefined) getDb = refs.getDb;
}

function showElosAlreadyRunningDialog(options = {}) {
  const title = options.title || '\u0627\u0644\u0628\u0631\u0646\u0627\u0645\u062c \u0645\u0641\u062a\u0648\u062d \u0628\u0627\u0644\u0641\u0639\u0644';
  const body = options.body || '\u0627\u0644\u0628\u0631\u0646\u0627\u0645\u062c \u064a\u0639\u0645\u0644 \u0628\u0627\u0644\u0641\u0639\u0644 \u0639\u0644\u0649 \u0647\u0630\u0627 \u0627\u0644\u062c\u0647\u0627\u0632.\n\n\u0625\u0630\u0627 \u0644\u0645 \u062a\u062c\u062f \u0646\u0627\u0641\u0630\u0629 \u0627\u0644\u0628\u0631\u0646\u0627\u0645\u062c:\n\u2022 \u062a\u062d\u0642\u0642 \u0645\u0646 \u0634\u0631\u064a\u0637 \u0627\u0644\u0645\u0647\u0627\u0645\n\u2022 \u0623\u0648 \u0623\u063a\u0644\u0642 \u0627\u0644\u0628\u0631\u0646\u0627\u0645\u062c \u0645\u0646 Task Manager\n\u2022 \u0623\u0648 \u0623\u0639\u062f \u062a\u0634\u063a\u064a\u0644 \u0627\u0644\u0643\u0645\u0628\u064a\u0648\u062a\u0631';

  app.whenReady().then(() => {
    const errWin = new BrowserWindow({
      width: 420,
      height: 340,
      resizable: false,
      frame: false,
      transparent: true,
      backgroundColor: '#00000000',
      hasShadow: false,
      title: title,
      center: true,
      alwaysOnTop: true,
      webPreferences: {
        contextIsolation: true,
        nodeIntegration: false,
        preload: path.join(__dirname, '..', 'preload-dialog.js')
      }
    });
    errWin.setMenuBarVisibility(false);
    const theme = require('electron').nativeTheme.shouldUseDarkColors ? 'dark' : 'light';
    errWin.loadFile(path.join(__dirname, '..', 'renderer', 'already-running.html'), {
      query: { theme, title, body }
    });
    errWin.on('closed', () => {
      if (options.onClose) options.onClose();
    });
  });
}

// ═══════════════════════════════════════════════════════════════════
// 🧙 نافذة الإعداد الأول — **مصدر واحد**
// ───────────────────────────────────────────────────────────────────
// كانت بتتعمل في تلات أماكن بكونفيج منسوخ، وكل مكان بيتصرّف بشكل مختلف
// لما العميل يقفل النافذة من غير ما يكمّل:
//   • بعد الدخول  → كان بيدخل البرنامج **بلا إعداد**
//   • بعد التفعيل → كان بيروح للوجن و**مفيش admin اتعمل**
//   • أول تشغيل   → كان بيتأكد ويقفل التطبيق ✅
// دلوقتي التلاتة بيعدّوا من هنا، والقاعدة واحدة:
//   🔴 **الإعداد مايتخطّاش.** لو اتقفل من غير إكمال، التطبيق بيقفل.
//
// وكمان frame: false — باقي شاشات البرنامج كلها كده، وfrom frame: true
// كانت بتيجي قايمة إلكترون الافتراضية (File/View) وفيها Reload وDevTools
// في وش العميل، وزرار X هو اللي بيفتح الثغرة أصلاً.
// ═══════════════════════════════════════════════════════════════════
function openSetupWindow(onCompleted) {
  const setupPath = path.join(__dirname, '..', 'renderer', 'first-setup.html');
  if (!fs.existsSync(setupPath)) return false;

  setupWindow = new BrowserWindow({
    // العرض على قد المحتوى (الكارت 900px) — مش maximize على شاشة 1920
    width: 1000,
    height: 760,
    minWidth: 900,
    minHeight: 600,
    resizable: true,
    ...platform.titleBarOptions({ frame: false }, { barHeight: 40 }),
    center: true,
    backgroundColor: '#0a0e14',
    icon: getAppIcon(),
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      preload: path.join(__dirname, '..', 'preload.js'),
      partition: 'persist:login'
    },
  });

  setupWindow.loadFile(setupPath);
  setupWindow.once('ready-to-show', () => {
    setupWindow.show();
    setupWindow.focus();
  });

  if (!app.isPackaged) setupWindow.webContents.openDevTools({ mode: 'detach' });

  setupWindow.on('closed', async () => {
    setupWindow = null;

    // 🔴 مانصدّقش إن الإعداد خلص لمجرد إن النافذة اتقفلت — نسأل الباك-إند.
    let completed = false;
    try {
      const res = await fetch('http://127.0.0.1:48572/settings/check-setup');
      if (res.ok) { const d = await res.json(); completed = !!(d && d.setupCompleted); }
    } catch (_) {}

    if (completed) {
      onCompleted();
    } else {
      console.log('[SETUP] اتقفل من غير إكمال → قفل التطبيق');
      app.quit();
    }
  });

  return true;
}

async function checkAndShowSetup(userData) {
  try {
    // CLIENT MODE - skip local setup
    if (isClientMode()) {
      console.log('[MAIN] Client mode - skipping local setup, using remote server settings');
      showMainWindow(userData);
      return;
    }

    // LOCAL/SERVER MODE - check initial setup
    const response = await fetch('http://127.0.0.1:48572/settings/check-setup');
    if (!response.ok) {
      console.log('[MAIN] Could not check setup status, showing main window');
      showMainWindow(userData);
      return;
    }

    const data = await response.json();

    if (!data.setupCompleted) {
      console.log('[MAIN] First setup required after login...');

      const opened = openSetupWindow(() => {
        console.log('[MAIN] Setup completed, showing main window');
        showMainWindow(userData);
      });

      if (!opened) {
        console.log('[MAIN] first-setup.html not found, showing main window');
        showMainWindow(userData);
      }
    } else {
      console.log('[MAIN] Setup already completed, showing main window');
      showMainWindow(userData);
    }
  } catch (error) {
    console.log('[MAIN] Error checking setup:', error.message);
    showMainWindow(userData);
  }
}

function createLoginWindow() {
  const crypto = require('crypto');

  // 🪟 النافذة بقت قابلة لتغيير الحجم (خطة الدخول والتفعيل §6.1):
  //    الافتراضي أوسع عشان الزحمة تفك، والحد الأدنى بيمنع المستخدم
  //    يوصّل التخطيط لحالة مكسورة. المحتوى نفسه له سقف عرض في الـCSS
  //    عشان مايتمطّطش على شاشة عريضة.
  // 🖥️ عرضية: التصميم الجديد لوحتان — المهمة يمين والبراند شمال.
  //    تحت 760 عرض لوحة البراند بتتخفي والمهمة بتاخد الشاشة كلها،
  //    فالحد الأدنى لسه شغّال من غير ما التخطيط يتكسر.
  loginWindow = new BrowserWindow({
    width: 940,
    height: 620,
    minWidth: 520,
    minHeight: 520,
    resizable: true,
    maximizable: false,
    ...platform.titleBarOptions({ frame: false }, { barHeight: 0 }),
    center: true,
    transparent: false,
    backgroundColor: '#0a0e14',
    icon: getAppIcon(),
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      preload: path.join(__dirname, '..', 'preload.js'),
      partition: 'persist:login'
    },
  });

  // 🔴 من غير الحارس ده، أي `window.open()` في الصفحة بيفتح **نافذة
  //    إلكترون جديدة فاضية** بتخطف الفوكس — فالبرنامج بيبان متجمّد.
  //    ده اللي كان بيحصل في مودال «مساعدة» لما حد يضغط واتساب أو البريد.
  //    نافذتا الترخيص والنقل عندهم نفس الحارس من الأول.
  loginWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (url && (url.startsWith('http://') || url.startsWith('https://') || url.startsWith('mailto:'))) {
      shell.openExternal(url).catch(err => {
        console.error('[LOGIN] Failed to open external URL:', err);
      });
    }
    return { action: 'deny' };
  });

  const loginPath = path.join(__dirname, '..', 'renderer', 'login.html');
  loginWindow.loadFile(loginPath);

  loginWindow.once('ready-to-show', () => {
    loginWindow.show();
    loginWindow.focus();
  });

  if (!app.isPackaged) loginWindow.webContents.openDevTools({ mode: 'detach' });

  loginWindow.webContents.on('console-message', async (event, level, message) => {
    if (message.includes('login-attempt:')) {
      const match = message.match(/login-attempt:(.+)/);
      if (match) {
        try {
          const { username, password } = JSON.parse(match[1]);

          // Rate Limiting check
          const rateLimitCheck = checkRateLimit(username);
          if (!rateLimitCheck.allowed) {
            loginWindow.webContents.executeJavaScript(`
              window.dispatchEvent(new MessageEvent('message', {
                data: { type: 'login-error', error: '${rateLimitCheck.message}' }
              }));
            `);
            return;
          }

          // Wait for DB readiness (max 5 seconds)
          const db = getDb();
          if (!dbReady() || !db) {
            console.log('[Login] Waiting for database...');
            let waited = 0;
            while ((!dbReady() || !getDb()) && waited < 5000) {
              await new Promise(resolve => setTimeout(resolve, 100));
              waited += 100;
            }
          }

          const currentDb = getDb();
          if (!currentDb) {
            console.error('[Login] DB not initialized after waiting');
            loginWindow.webContents.executeJavaScript(`
              window.dispatchEvent(new MessageEvent('message', {
                data: { type: 'login-error', error: '\u062c\u0627\u0631\u064a \u062a\u062d\u0645\u064a\u0644 \u0627\u0644\u0646\u0638\u0627\u0645\u060c \u062d\u0627\u0648\u0644 \u0645\u0631\u0629 \u0623\u062e\u0631\u0649' }
              }));
            `);
            return;
          }

          const user = currentDb.prepare('SELECT * FROM users WHERE username = ? COLLATE NOCASE').get(username);

          if (!user) {
            loginWindow.webContents.executeJavaScript(`
              window.dispatchEvent(new MessageEvent('message', {
                data: { type: 'login-error', error: '\u0627\u0633\u0645 \u0627\u0644\u0645\u0633\u062a\u062e\u062f\u0645 \u0623\u0648 \u0643\u0644\u0645\u0629 \u0627\u0644\u0645\u0631\u0648\u0631 \u063a\u064a\u0631 \u0635\u062d\u064a\u062d\u0629' }
              }));
            `);
            return;
          }

          if (!user.is_active) {
            loginWindow.webContents.executeJavaScript(`
              window.dispatchEvent(new MessageEvent('message', {
                data: { type: 'login-error', error: '\u0627\u0644\u062d\u0633\u0627\u0628 \u063a\u064a\u0631 \u0646\u0634\u0637' }
              }));
            `);
            return;
          }

          if (!user.password_hash) {
            console.error('[Login] password_hash is missing for user:', username);
            loginWindow.webContents.executeJavaScript(`
              window.dispatchEvent(new MessageEvent('message', {
                data: { type: 'login-error', error: '\u062e\u0637\u0623 \u0641\u064a \u0628\u064a\u0627\u0646\u0627\u062a \u0627\u0644\u0645\u0633\u062a\u062e\u062f\u0645' }
              }));
            `);
            return;
          }

          let isMatch = false;
          const stored = user.password_hash || '';

          // PBKDF2
          if (stored.includes(':')) {
            try {
              const [salt, hash] = stored.split(':');
              const verify = crypto.pbkdf2Sync(password, salt, 10000, 64, 'sha512').toString('hex');
              isMatch = (verify === hash);
            } catch (_) {
              isMatch = false;
            }
          // SHA-256
          } else if (/^[0-9a-f]{64}$/i.test(stored)) {
            try {
              const sha = crypto.createHash('sha256').update(password).digest('hex');
              isMatch = (sha === stored);
            } catch (_) {
              isMatch = false;
            }
          // Plain Text
          } else {
            isMatch = (password === stored);
          }

          if (!isMatch) {
            loginWindow.webContents.executeJavaScript(`
              window.dispatchEvent(new MessageEvent('message', {
                data: { type: 'login-error', error: '\u0627\u0633\u0645 \u0627\u0644\u0645\u0633\u062a\u062e\u062f\u0645 \u0623\u0648 \u0643\u0644\u0645\u0629 \u0627\u0644\u0645\u0631\u0648\u0631 \u063a\u064a\u0631 \u0635\u062d\u064a\u062d\u0629' }
              }));
            `);
            return;
          }

          // Success - clear rate limit
          clearRateLimit(username);

          const sessionId = crypto.randomBytes(32).toString('hex');
          const userPermissions = getUserPermissions ? getUserPermissions(user.id, user.role) : null;
          const userData = {
            id: user.id,
            username: user.username,
            display_name: user.display_name,
            role: user.role,
            sessionId: sessionId,
            permissions: userPermissions
          };

          activeSessions.set(sessionId, {
            userId: user.id,
            username: user.username,
            role: user.role,
            loginTime: Date.now(),
            permissions: userPermissions
          });

          // ⚠️ stringify مرتين: الجوانية بتعمل الـ JSON والبرانية بتحوّله لسترينج
          // literal سليم — الطريقة القديمة (هروب ' بس) كانت بتكسر JSON.parse لو
          // اسم العرض فيه " أو \
          loginWindow.webContents.executeJavaScript(`
            localStorage.setItem('sessionId', '${sessionId}');
            localStorage.setItem('currentUser', ${JSON.stringify(JSON.stringify(userData))});
            window.dispatchEvent(new MessageEvent('message', {
              data: { type: 'login-success' }
            }));
          `);

          const lwRef = loginWindow;
          const showTimer = setTimeout(async () => {
            if (loginWindow && !loginWindow.isDestroyed()) {
              loginWindow.close();
              loginWindow = null;
            }

            await checkAndShowSetup(userData);
          }, 500);
          // لو المستخدم قفل النافذة بسرعة قبل التايمر (→ app.quit) نلغيه بدل ما
          // checkAndShowSetup تحاول تعرض نافذة رئيسية متدمرة
          if (lwRef && !lwRef.isDestroyed()) lwRef.once('closed', () => clearTimeout(showTimer));

        } catch (e) {
          console.error('[Login] Error:', e);
          // \u0627\u0644\u062e\u0637\u0623 \u0646\u0641\u0633\u0647 \u0645\u0645\u0643\u0646 \u064a\u0643\u0648\u0646 \u0625\u0646 \u0627\u0644\u0646\u0627\u0641\u0630\u0629 \u0627\u062a\u062f\u0645\u0631\u062a \u2014 \u0645\u0646 \u063a\u064a\u0631 \u0627\u0644\u062d\u0627\u0631\u0633 \u062f\u0647 \u0627\u0644\u0640 catch \u064a\u0631\u0645\u064a \u062a\u0627\u0646\u064a
          if (loginWindow && !loginWindow.isDestroyed()) {
            loginWindow.webContents.executeJavaScript(`
              window.dispatchEvent(new MessageEvent('message', {
                data: { type: 'login-error', error: '\u062d\u062f\u062b \u062e\u0637\u0623 \u0641\u064a \u062a\u0633\u062c\u064a\u0644 \u0627\u0644\u062f\u062e\u0648\u0644' }
              }));
            `).catch(() => {});
          }
        }
      }
    }

    // 👤 دخول بالبريد — التحقق كله اتعمل في `db.js` (راوت `auth/owner-login`)
    //    والجلسة اتعملت فعلاً في `activeSessions` المشتركة. اللي ناقص هنا
    //    هو **انتقال النافذة** بس، وبنعيد استخدام نفس الكود بتاع الدخول
    //    العادي بدل ما نكتب مسار موازي لأهم لحظة في البرنامج.
    if (message.includes('owner-login-ok:')) {
      const m = message.match(/owner-login-ok:(.+)/);
      if (!m) return;
      try {
        const payload = JSON.parse(m[1]);
        const userData = {
          id: payload.user.id,
          username: payload.user.username,
          display_name: payload.user.displayName,
          role: payload.user.role,
          sessionId: payload.sessionId,
          permissions: payload.user.permissions || null,
        };
        // 🔒 الجلسة لازم تكون موجودة فعلاً في الخريطة المشتركة — الرسالة
        //    جاية من الـrenderer، فمابنصدّقهاش لوحدها.
        if (!activeSessions.get(payload.sessionId)) {
          console.error('[Login] owner-login: جلسة مش موجودة — اترفضت');
          loginWindow.webContents.executeJavaScript(`
            window.dispatchEvent(new MessageEvent('message', {
              data: { type: 'login-error', error: 'فشل إنشاء الجلسة — حاول تاني' }
            }));
          `).catch(() => {});
          return;
        }

        loginWindow.webContents.executeJavaScript(`
          localStorage.setItem('sessionId', '${payload.sessionId}');
          localStorage.setItem('currentUser', ${JSON.stringify(JSON.stringify(userData))});
          window.dispatchEvent(new MessageEvent('message', {
            data: { type: 'login-success' }
          }));
        `);

        const lwRef2 = loginWindow;
        const showTimer2 = setTimeout(async () => {
          if (loginWindow && !loginWindow.isDestroyed()) {
            loginWindow.close();
            loginWindow = null;
          }
          await checkAndShowSetup(userData);
        }, 500);
        if (lwRef2 && !lwRef2.isDestroyed()) lwRef2.once('closed', () => clearTimeout(showTimer2));
      } catch (e) {
        console.error('[Login] owner-login transition error:', e);
      }
      return;
    }

    if (message === 'window-close') {
      app.quit();
    }

    if (message === 'window-minimize') {
      loginWindow.minimize();
    }
  });

  loginWindow.webContents.on('did-finish-load', () => {
    loginWindow.webContents.executeJavaScript(`
      window.addEventListener('message', (e) => {
        if (e.data && e.data.type === 'login-success') {
          console.log('login-success');
        }
      });
    `);
  });

  loginWindow.on('closed', () => {
    loginWindow = null;
  });
}

function createLicenseWindow() {
  // 🪟 نفس قرار §6.1 — وشيلنا transparent: النوافذ الشفافة في إلكترون
  //    بتتصرّف بشكل غير متوقع مع تغيير الحجم (حواف السحب بتضيع)،
  //    والصفحة أصلاً مالهاش حواف دائرية محتاجة شفافية.
  licenseWindow = new BrowserWindow({
    width: 640,
    height: 760,
    minWidth: 520,
    minHeight: 600,
    resizable: true,
    ...platform.titleBarOptions({ frame: false }),
    center: true,
    transparent: false,
    backgroundColor: '#0a0e14',
    icon: getAppIcon(),
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      preload: path.join(__dirname, '..', 'preload.js'),
      partition: 'persist:login'
    },
  });

  const licensePath = path.join(__dirname, '..', 'renderer', 'license.html');
  licenseWindow.loadFile(licensePath);

  // Prevent new windows from opening
  licenseWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (url && (url.startsWith('http://') || url.startsWith('https://'))) {
      shell.openExternal(url).catch(err => {
        console.error('[LICENSE] Failed to open external URL:', err);
      });
    }
    return { action: 'deny' };
  });

  licenseWindow.once('ready-to-show', () => {
    licenseWindow.show();
    licenseWindow.focus();
  });

  if (!app.isPackaged) licenseWindow.webContents.openDevTools({ mode: 'detach' });

  licenseWindow.webContents.on('console-message', async (event, level, message) => {
    if (message === 'license-activated') {
      console.log('[LICENSE] License activated');
      _licenseLocked = false; // فك القفل بعد التفعيل الناجح
      startLicenseWatchdog();  // إعادة تشغيل المراقبة على الترخيص الجديد
      setTimeout(async () => {
        if (licenseWindow && !licenseWindow.isDestroyed()) {
          licenseWindow.close();
          licenseWindow = null;
        }

        // Check initial setup after activation
        try {
          const response = await fetch('http://127.0.0.1:48572/settings/check-setup');
          const data = await response.json();

          if (!data.setupCompleted) {
            console.log('[LICENSE] First setup required after activation...');
            const opened = openSetupWindow(() => {
              console.log('[LICENSE] Setup completed after activation, showing login window');
              createLoginWindow();
            });
            if (!opened) {
              console.log('[LICENSE] first-setup.html not found, showing login window');
              createLoginWindow();
            }
          } else {
            console.log('[LICENSE] Setup already completed, showing login window');
            createLoginWindow();
          }
        } catch (e) {
          console.log('[LICENSE] Error checking setup, showing login window:', e.message);
          createLoginWindow();
        }
      }, 500);
    }

    if (message === 'window-close') {
      app.quit();
    }

    if (message === 'window-minimize') {
      licenseWindow.minimize();
    }

    // Restart app after first activation
    if (message === 'restart-after-activation') {
      console.log('[LICENSE] Restarting app after first activation...');
      app.relaunch();
      app.exit(0);
    }
  });

  licenseWindow.on('closed', () => {
    licenseWindow = null;
  });
}

// ───────────────────────────────────────────────────────────────────────
// 🔄 شاشة نقل التفعيل — تظهر لما الفولدر اتنقل لجهاز جديد (ترخيص محفوظ لجهاز آخر).
// زرار واحد بينقل المقعد للجهاز الحالي ويوقف القديم (عبر الـVPS، محتاج إنترنت).
// ───────────────────────────────────────────────────────────────────────
function createTransferWindow(_mismatch) {
  transferWindow = new BrowserWindow({
    width: 550,
    height: 700,
    resizable: false,
    frame: false,
    center: true,
    transparent: true,
    icon: getAppIcon(),
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      preload: path.join(__dirname, '..', 'preload.js'),
      partition: 'persist:login'
    },
  });

  const transferPath = path.join(__dirname, '..', 'renderer', 'transfer.html');
  transferWindow.loadFile(transferPath);

  transferWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (url && (url.startsWith('http://') || url.startsWith('https://'))) {
      shell.openExternal(url).catch(err => console.error('[TRANSFER] open external error:', err));
    }
    return { action: 'deny' };
  });

  transferWindow.once('ready-to-show', () => {
    transferWindow.show();
    transferWindow.focus();
  });

  if (!app.isPackaged) transferWindow.webContents.openDevTools({ mode: 'detach' });

  transferWindow.webContents.on('console-message', (event, level, message) => {
    if (message === 'transfer-success') {
      // اتنقل بنجاح → أعِد تشغيل البرنامج فيعدّي البوابة بالترخيص الجديد المربوط بالجهاز
      console.log('[TRANSFER] ✅ نقل ناجح — إعادة تشغيل');
      app.relaunch();
      app.exit(0);
    }
    if (message === 'window-close') app.quit();
    if (message === 'window-minimize' && transferWindow) transferWindow.minimize();
  });

  transferWindow.on('closed', () => {
    transferWindow = null;
  });
}

async function checkLicenseAndStart() {
  // 🖥️ وضع الجهاز الفرعي (client): مايملكش ترخيص محلي بالتصميم — بيرث ترخيص الجهاز
  // الرئيسي عبر الشبكة. لازم نتخطّى بوابة الترخيص المحلية بالكامل، وإلا الفرعي يفضل
  // يرجع لشاشة التفعيل في حلقة لا نهائية بعد كل restart. اللوجن نفسه (remoteLogin)
  // والـ checkAndShowSetup أصلاً بيستثنوا الفرعي، فهنا نروح للّوجن مباشرة.
  // (الـ watchdog مابيشتغلش لأننا بنرجع قبل ما نوصله — وده مطلوب، الفرعي ماعندوش ترخيص.)
  if (isClientMode && isClientMode()) {
    console.log('[LICENSE] Client mode — skipping local license gate, login uses server license');
    _licenseLocked = false;
    createLoginWindow();
    return;
  }

  // getCurrentLicense يشمل التجربة المجانية النشطة كترخيص صالح (مش بس license.enc)
  let license = licenseManager.getCurrentLicense();

  // 🔄 ترحيل تلقائي: ترخيص قديم (v1) محفوظ والإصدار الجديد بيرفضه → نحوّله v2 عبر الـVPS مرة واحدة.
  // الدالة بتعمل no-op لو مفيش ترخيص محفوظ (license.enc) أو لو هو أصلاً v2 — فالنداء آمن دايماً.
  // مهم: بنجرّب الترحيل كمان لو الترخيص الحالي "صالح" بس مجرد تجربة مجانية — لإن جهاز كان مفعّل
  // سنوي v1 والإصدار الجديد رفض ترخيصه فوقع لتجربة؛ التجربة بتخفي الـv1 فمايتحوّلش. الترخيص
  // الحقيقي المحفوظ المفروض يكسب التجربة. (تجربة من غير ترخيص محفوظ = no-op فوري بدون شبكة.)
  if ((!license.valid || license.isTrial) && typeof licenseManager.migrateLegacyLicenseIfNeeded === 'function') {
    const proxyBase = process.env.ELOS_SYNC_PROXY_URL || null;
    if (proxyBase) {
      try {
        const m = await licenseManager.migrateLegacyLicenseIfNeeded(proxyBase);
        if (m && m.migrated) {
          console.log('[LICENSE] ✅ ترخيص قديم اتحوّل تلقائياً لـv2 — إعادة فحص');
          license = licenseManager.getCurrentLicense();
        }
      } catch (e) { console.error('[LICENSE] migrate attempt error:', e.message); }
    }
  }

  // 🔄 نقل المقعد: لو فيه ترخيص v2 محفوظ بس مربوط بجهاز آخر (الفولدر اتنقل لجهاز جديد) →
  // شاشة النقل بدل شاشة التفعيل. بنفحص ده حتى لو الترخيص الحالي مجرد تجربة نشطة (الترخيص
  // المدفوع المنقول له الأولوية على التجربة). مايأثرش على الجهاز الفرعي (اتخطّى فوق).
  if (!license.valid || license.isTrial) {
    let savedMismatch = null;
    try {
      if (typeof licenseManager.getSavedLicenseMismatch === 'function') {
        savedMismatch = licenseManager.getSavedLicenseMismatch();
      }
    } catch (e) { console.error('[LICENSE] mismatch check error:', e.message); }
    if (savedMismatch) {
      console.log('[LICENSE] 🔄 ترخيص محفوظ لجهاز آخر — فتح شاشة نقل التفعيل');
      _licenseLocked = true;
      createTransferWindow(savedMismatch);
      return;
    }
  }

  if (!license.valid) {
    console.log('[LICENSE] No valid license:', license.error);
    _licenseLocked = true; // إحنا أصلاً على شاشة التفعيل
    createLicenseWindow();
    return;
  }

  console.log('[LICENSE] Valid license found:', license.typeName, license.isTrial ? '(TRIAL)' : '');
  console.log('[LICENSE] Expires:', license.expiryDate, `(${license.daysRemaining} days remaining)`);
  _licenseLocked = false;
  startLicenseWatchdog();

  // 📡 جهاز التجربة مابيعملش check-in مصادق (لسه مفيش محل) → نحدّث تليمتريته على السيرفر هنا
  //   عشان يفضل ظاهر ومحدّث في صفحة الأجهزة الفعّالة (fire-and-forget، مايعطّلش الإقلاع).
  if (license.isTrial && licenseManager && typeof licenseManager.refreshTrialTelemetry === 'function') {
    let trialAppVersion = null;
    try { trialAppVersion = require('electron').app.getVersion(); } catch (_) {}
    // 📱 الرقم اللي اتكتب في شاشة بدء التجربة — بيتبعت تاني عشان تجربة بدأت أوفلاين توصل برقمها
    const trialPhone = require('./trial-contact').read(licenseManager.dataPath);
    licenseManager.refreshTrialTelemetry({ proxyBase: process.env.ELOS_SYNC_PROXY_URL, appVersion: trialAppVersion, phone: trialPhone });
  }
  checkRemoteRevocation(); // فحص إيقاف فوري عند الإقلاع (fire-and-forget)

  // 🆕 أول تشغيل: لو الإعداد لسه ماخلصش → نفتح شاشة الإعداد مباشرة قبل اللوجن.
  // كده العميل يعمل حسابه وكلمة سره بنفسه، ومايحتاجش كلمة مرور admin الافتراضية.
  // (وضع الجهاز الفرعي بيتخطّى الإعداد لأنه بيرث من السيرفر.)
  try {
    if (!isClientMode || !isClientMode()) {
      const res = await fetch('http://127.0.0.1:48572/settings/check-setup');
      if (res.ok) {
        const data = await res.json();
        if (data && !data.setupCompleted) {
          console.log('[SETUP] First run — opening setup BEFORE login');
          startFirstSetup();
          return;
        }
      }
    }
  } catch (e) {
    console.log('[SETUP] check-setup failed, falling back to login:', e.message);
  }

  createLoginWindow();
}

// أول تشغيل: شاشة الإعداد مباشرة (بدون لوجن). بعد ما تخلص → اللوجن بحساب العميل الجديد.
function startFirstSetup() {
  const opened = openSetupWindow(() => {
    console.log('[SETUP] Completed → showing login (customer logs in with their own account)');
    createLoginWindow();
  });
  if (!opened) {
    console.log('[SETUP] first-setup.html not found, falling back to login');
    createLoginWindow();
  }
}

// ───────────────────────────────────────────────────────────────────────
// 🔒 إعادة التحقق الدورية أثناء التشغيل — لو الترخيص خلص والبرنامج شغّال،
// يتقفل فوراً ويرجّع لشاشة التفعيل (مش بس عند الإقلاع).
// ───────────────────────────────────────────────────────────────────────
function startLicenseWatchdog() {
  if (_licenseWatchdog) {
    clearInterval(_licenseWatchdog);
    _licenseWatchdog = null;
  }
  _licenseWatchdog = setInterval(async () => {
    try {
      if (_licenseLocked || !licenseManager) return;
      // 1) فحص الترخيص المحلي (انتهاء / رجوع ساعة / إيقاف محفوظ)
      const lic = licenseManager.getCurrentLicense();
      if (!lic || !lic.valid) {
        console.warn('[LICENSE] 🔒 Runtime check failed — locking app:', lic && lic.error);
        lockDueToLicense(lic);
        return;
      }
      // 2) فحص الإيقاف عن بُعد من السيرفر (أونلاين؛ أوفلاين = نتجاهل)
      await checkRemoteRevocation();
    } catch (e) {
      console.error('[LICENSE] Watchdog error:', e.message);
    }
  }, 60 * 1000); // كل دقيقة
  console.log('[LICENSE] Runtime watchdog started (60s interval)');
}

// 🛑 فحص الإيقاف عن بُعد (kill-switch) من Supabase. أوفلاين/خطأ = نتجاهل (grace).
async function checkRemoteRevocation() {
  try {
    if (!licenseManager) return;
    const { checkDeviceRevoked } = require('../supabase-sync');
    const revoked = await checkDeviceRevoked(licenseManager.getMachineId());
    if (revoked === true) {
      licenseManager.setRevoked(true);
      console.warn('[LICENSE] 🛑 Device revoked remotely — locking');
      lockDueToLicense({ revoked: true, error: 'تم إيقاف هذا الترخيص. برجاء التواصل مع الدعم.' });
    } else if (revoked === false) {
      licenseManager.setRevoked(false); // اتلغى الإيقاف (دفع مثلاً)
    }
  } catch (e) {
    // أوفلاين/خطأ → نسيب الحالة زي ما هي (مانقفلش العميل)
  }
}

// قفل فوري بسبب انتهاء/إبطال الترخيص: تصفية الجلسات + إغلاق نوافذ العمل + شاشة التفعيل
function lockDueToLicense(validation) {
  if (_licenseLocked) return;
  _licenseLocked = true;
  console.warn('[LICENSE] 🔒 Locking application:', validation && validation.error);

  // 1) إبطال كل جلسات المستخدمين (الكاشير يتطرد فوراً)
  try {
    if (activeSessions && typeof activeSessions.clear === 'function') {
      activeSessions.clear();
    }
  } catch (_) {}

  // 2) اعرض شاشة التفعيل الأول (عشان البرنامج ما يوصلش لصفر نوافذ → app.quit)
  try {
    if (!licenseWindow || licenseWindow.isDestroyed()) {
      createLicenseWindow();
    }
  } catch (e) {
    console.error('[LICENSE] Failed to open license window on lock:', e.message);
  }

  // 3) اقفل نوافذ العمل
  try { if (mainWindow && !mainWindow.isDestroyed()) mainWindow.destroy(); } catch (_) {}
  try { if (loginWindow && !loginWindow.isDestroyed()) loginWindow.destroy(); } catch (_) {}
  try { if (setupWindow && !setupWindow.isDestroyed()) setupWindow.destroy(); } catch (_) {}
  mainWindow = null;
  loginWindow = null;
  setupWindow = null;
}

function showMainWindow(userData) {
  // ⚠️ بتتنادى من setTimeout بعد اللوجن — لو المستخدم قفل البرنامج بسرعة تكون
  // النافذة اتدمرت (app.quit) قبل ما التايمر يوصل هنا، وsetBounds على نافذة
  // متدمرة بترمي "Object has been destroyed" كـ unhandled rejection.
  if (!mainWindow || mainWindow.isDestroyed()) {
    console.log('[MAIN] showMainWindow skipped — window destroyed (app closing)');
    return;
  }
  const { workArea } = screen.getPrimaryDisplay();
  mainWindow.setBounds(workArea);
  if (!mainWindow.isMaximized()) mainWindow.maximize();
  mainWindow.show();
  mainWindow.focus();

  // Fix rendering after minimize/maximize
  // ⚠️ باج معروف في Electron/Chromium على ويندوز مع Display Scaling (125%/150%):
  // بعد الاستعادة من التصغير الصفحة بتترسم بتكبير غلط. تعيين *نفس* قيمة الزوم
  // بيتعمله تجاهل كـ no-op ومبيصلحش حاجة — فبنعمل "هزّة": قيمة مختلفة شوية
  // وبعدها القيمة الصح، عشان نجبر Chromium يعيد الرسم فعلاً. وبنكررها على
  // كذا توقيت لأن أول محاولة ممكن تسبق إعادة إنشاء سطح الرسم بعد الاستعادة.
  const enforceZoom = () => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    [60, 350, 1000].forEach(delay => setTimeout(() => {
      if (!mainWindow || mainWindow.isDestroyed()) return;
      try {
        // بنقرا target جوه التايمر — لو المستخدم كبّر بـ Ctrl+= في النص منرجعش القديم
        const target = mainWindow.customZoomFactor || 1.0;
        const wc = mainWindow.webContents;
        wc.setZoomFactor(target + 0.001); // هزّة
        setTimeout(() => {
          if (!mainWindow || mainWindow.isDestroyed()) return;
          wc.setZoomFactor(mainWindow.customZoomFactor || 1.0);
          wc.invalidate();
        }, 30);
      } catch (_) {}
    }, delay));
  };

  ['restore', 'maximize', 'unmaximize', 'focus'].forEach(ev => {
    mainWindow.removeAllListeners(ev);
    mainWindow.on(ev, enforceZoom);
  });
  enforceZoom(); // مرة عند العرض — تحييد أي زوم متخزن في بارتيشن persist:login

  // ⚠️ الهوكات دي بتتسجل مرة واحدة بس — showMainWindow بتتنادى مع كل تسجيل دخول
  // (خروج → دخول تاني)، ولو سجلناها كل مرة هتتراكم: تحذير السلة يظهر مرتين،
  // ونافذة اللوجن تتفتح مرتين عند الخروج.
  const firstShow = !mainWindow._lifecycleHooksInstalled;
  mainWindow._lifecycleHooksInstalled = true;

  // Check cart on close - prevent closing if cart has items + show in-app warning
  if (firstShow) mainWindow.on('close', (e) => {
    if (mainWindow._forceClose) return;

    if (mainWindow._cartCount > 0) {
      e.preventDefault();
      const count = mainWindow._cartCount;
      // ✅ عرض modal مخصص داخل البرنامج متماشي مع الثيم
      mainWindow.webContents.executeJavaScript(`
        (function() {
          // إزالة أي modal سابق
          var old = document.getElementById('cart-close-warning');
          if (old) old.remove();

          var overlay = document.createElement('div');
          overlay.id = 'cart-close-warning';
          overlay.style.cssText = 'position:fixed;top:0;left:0;width:100%;height:100%;background:rgba(0,0,0,0.6);z-index:999999;display:flex;align-items:center;justify-content:center;animation:fadeIn 0.2s ease';

          var modal = document.createElement('div');
          modal.style.cssText = 'background:#1e293b;border-radius:16px;padding:32px;max-width:420px;width:90%;text-align:center;box-shadow:0 20px 60px rgba(0,0,0,0.5);border:1px solid rgba(255,255,255,0.1);direction:rtl;animation:scaleIn 0.25s ease';

          modal.innerHTML = \`
            <div style="width:64px;height:64px;border-radius:50%;background:rgba(245,158,11,0.15);display:flex;align-items:center;justify-content:center;margin:0 auto 16px">
              <svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="#f59e0b" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                <path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/>
                <line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/>
              </svg>
            </div>
            <h3 style="color:#f1f5f9;font-size:18px;margin:0 0 8px;font-weight:600">لا يمكن إغلاق البرنامج</h3>
            <p style="color:#94a3b8;font-size:14px;margin:0 0 8px;line-height:1.6">
              يوجد <span style="color:#f59e0b;font-weight:700">${count}</span> منتج في سلة المشتريات
            </p>
            <p style="color:#64748b;font-size:13px;margin:0 0 24px;line-height:1.5">
              أفرغ السلة أولاً أو أتمم عملية البيع قبل إغلاق البرنامج
            </p>
            <button id="cart-close-warning-btn" style="background:linear-gradient(135deg,#f59e0b,#d97706);color:#fff;border:none;padding:10px 32px;border-radius:8px;font-size:14px;font-weight:600;cursor:pointer;transition:all 0.2s;font-family:inherit">
              حسناً، فهمت
            </button>
          \`;

          overlay.appendChild(modal);
          document.body.appendChild(overlay);

          // إغلاق بالضغط على الزر أو الخلفية
          document.getElementById('cart-close-warning-btn').onclick = function() { overlay.remove(); };
          overlay.onclick = function(ev) { if (ev.target === overlay) overlay.remove(); };

          // إضافة الأنيميشن
          var style = document.createElement('style');
          style.textContent = '@keyframes fadeIn{from{opacity:0}to{opacity:1}} @keyframes scaleIn{from{opacity:0;transform:scale(0.9)}to{opacity:1;transform:scale(1)}}';
          overlay.appendChild(style);
        })();
      `).catch(() => {});
    }
  });

  // SPA Mode: load app.html with default route based on role
  let defaultRoute = 'home';
  if (userData && userData.role) {
    switch (userData.role) {
      case 'cashier':
        defaultRoute = 'pos';
        break;
      case 'viewer':
        defaultRoute = 'inventory';
        break;
      default:
        defaultRoute = 'home';
    }
  }

  const appPath = path.join(__dirname, '..', 'renderer', 'app.html');

  // ⚠️ once مش on، ومسجّلة قبل الـ loadFile: البيانات المحقونة بتخص المستخدم
  // الحالي — لو فضلت on هتتراكم مع كل دخول ويتحقن مستخدم قديم فوق الجديد.
  mainWindow.webContents.once('did-finish-load', () => {
    if (mainWindow.isDestroyed()) return;
    if (userData) {
      // stringify مرتين — زي حقن اللوجن فوق: " أو \ في اسم العرض كانت بتكسر الـ JSON المتخزن
      mainWindow.webContents.executeJavaScript(`
        localStorage.setItem('sessionId', '${userData.sessionId}');
        localStorage.setItem('currentUser', ${JSON.stringify(JSON.stringify(userData))});
        window.currentUser = ${JSON.stringify(userData)};
        console.log('[MAIN] Session & User data injected:', window.currentUser.username);
      `);
    }
    // 🧠 بدء مراقب الذاكرة بعد تحميل الواجهة
    startMemoryWatchdog();
  });

  mainWindow.loadFile(appPath, { hash: defaultRoute });

  if (firstShow) mainWindow.webContents.on('console-message', (event, level, message) => {
    if (message === 'logout-request') {
      clearSession();
      // ⚠️ تصفير عدّاد السلة — من غيره لو المستخدم خرج والسلة فيها أصناف،
      // هوك القفل يمنع الخروج للأبد ويحقن التحذير في صفحة about:blank المخفية
      // (البرنامج يفضل شغال خفي ماسك قفل الـ single-instance).
      mainWindow._cartCount = 0;
      mainWindow.hide();
      // ⚠️ ضروري: تفريغ النافذة المخفية بالكامل. من غير ده، الدخول التالي
      // بـ hash مختلف (#home → #pos) يعتبره كروميم same-document navigation —
      // مفيش reload ولا did-finish-load ولا حقن لليوزر الجديد، فالواجهة تفضل
      // شغالة بحساب المستخدم القديم لحد ما البرنامج يتقفل خالص.
      // كمان بيوقف أي timers/polling شغالة بجلسة المستخدم القديم وهو مخفي.
      mainWindow.webContents.loadURL('about:blank').catch(() => {});
      createLoginWindow();
    } else if (typeof message === 'string' && message.startsWith('open-external:')) {
      // فتح رابط خارجي — أمان: دومينات موثوقة فقط (واتساب + سيرفر التحديثات + GitHub releases)
      const url = message.slice('open-external:'.length);
      const trustedHosts = ['wa.me', 'api.whatsapp.com', 'github.com', 'elos-system.com'];
      try {
        const u = new URL(url);
        if (u.protocol === 'https:' && trustedHosts.some(h => u.hostname === h || u.hostname.endsWith('.' + h))) {
          require('electron').shell.openExternal(url).catch(e => console.error('[MAIN] openExternal failed:', e.message));
        }
      } catch (_) { /* رابط مش صالح — تجاهل */ }
    }
  });

  if (!app.isPackaged) mainWindow.webContents.openDevTools({ mode: 'detach' });
}

function createSplashWindow() {
  splashWindow = new BrowserWindow({
    width: 500,
    height: 500,
    transparent: true,
    frame: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    resizable: false,
    center: true,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  // Load icon as base64 for splash (data: URL can't load file:// paths)
  let iconBase64 = '';
  try {
    const iconPath = path.join(__dirname, '..', 'renderer', 'assets', 'elos-icon-96.png');
    const fs = require('fs');
    if (fs.existsSync(iconPath)) {
      iconBase64 = fs.readFileSync(iconPath).toString('base64');
    }
  } catch (_) {}

  const splashContent = `
    <!DOCTYPE html>
    <html>
    <head>
      <meta charset="UTF-8">
      <style>
        * { margin: 0; padding: 0; box-sizing: border-box; }
        body {
          font-family: 'Segoe UI', Tahoma, Geneva, Verdana, sans-serif;
          display: flex;
          justify-content: center;
          align-items: center;
          height: 100vh;
          background: transparent;
          overflow: hidden;
        }
        .splash-container {
          background: radial-gradient(ellipse at 30% 20%, #0d1a2a 0%, #0a0e14 60%);
          width: 380px;
          height: 380px;
          border-radius: 50%;
          display: flex;
          flex-direction: column;
          justify-content: center;
          align-items: center;
          padding-bottom: 30px;
          animation: scaleIn 0.5s cubic-bezier(0.16, 1, 0.3, 1);
          border: 2px solid rgba(0, 188, 212, 0.2);
          box-shadow: 0 0 60px rgba(0, 188, 212, 0.08), inset 0 0 40px rgba(0, 0, 0, 0.3);
          position: relative;
          overflow: hidden;
        }
        .splash-container::before {
          content: '';
          position: absolute;
          top: 0; left: 0; right: 0; bottom: 0;
          background:
            radial-gradient(2px 2px at 20% 25%, rgba(0, 188, 212, 0.25), transparent),
            radial-gradient(2px 2px at 75% 30%, rgba(244, 81, 30, 0.2), transparent),
            radial-gradient(1.5px 1.5px at 50% 80%, rgba(0, 188, 212, 0.15), transparent),
            radial-gradient(2px 2px at 85% 75%, rgba(244, 81, 30, 0.15), transparent);
          animation: floatDots 6s ease-in-out infinite alternate;
          pointer-events: none;
        }
        @keyframes floatDots {
          0% { transform: translateY(0); opacity: 0.5; }
          100% { transform: translateY(-8px); opacity: 1; }
        }
        @keyframes scaleIn {
          from { opacity: 0; transform: scale(0.6); }
          to { opacity: 1; transform: scale(1); }
        }
        @keyframes iconGlow {
          0%, 100% { filter: drop-shadow(0 0 12px rgba(0, 188, 212, 0.3)); }
          50% { filter: drop-shadow(0 0 24px rgba(0, 188, 212, 0.5)); }
        }
        @keyframes fadeUp {
          from { opacity: 0; transform: translateY(10px); }
          to { opacity: 1; transform: translateY(0); }
        }
        .icon-container {
          width: 160px;
          height: 160px;
          margin-bottom: -10px;
          animation: iconGlow 3s ease-in-out infinite;
          position: relative;
          z-index: 1;
        }
        .icon-container img {
          width: 100%;
          height: 100%;
          object-fit: contain;
        }
        .logo-text {
          font-size: 42px;
          font-weight: 800;
          color: #e2e8f0;
          letter-spacing: 5px;
          position: relative;
          z-index: 1;
          animation: fadeUp 0.5s ease 0.2s backwards;
        }
        .subtitle {
          font-size: 12px;
          color: #F4511E;
          font-weight: 700;
          letter-spacing: 3px;
          margin-top: 4px;
          position: relative;
          z-index: 1;
          animation: fadeUp 0.5s ease 0.3s backwards;
        }
        .version {
          display: inline-block;
          font-size: 11px;
          font-weight: 800;
          letter-spacing: 2px;
          padding: 3px 12px;
          margin-top: 10px;
          border-radius: 20px;
          background: linear-gradient(135deg, #00BCD4, #0097A7);
          color: white;
          position: relative;
          z-index: 1;
          animation: fadeUp 0.5s ease 0.4s backwards;
        }
        .loader {
          width: 120px;
          height: 3px;
          background: rgba(255, 255, 255, 0.06);
          border-radius: 3px;
          margin-top: 18px;
          overflow: hidden;
          position: relative;
          z-index: 1;
        }
        .loader-bar {
          width: 0%;
          height: 100%;
          background: linear-gradient(90deg, #00BCD4, #F4511E);
          border-radius: 3px;
          animation: loading 1.8s ease-out forwards;
        }
        @keyframes loading {
          0% { width: 0%; }
          100% { width: 100%; }
        }
      </style>
    </head>
    <body>
      <div class="splash-container">
        <div class="icon-container">
          <img src="data:image/png;base64,${iconBase64}" alt="ELOS" style="${iconBase64 ? '' : 'display:none'}">
        </div>
        <div class="logo-text">ELOS</div>
        <div style="font-size:11px;color:#64748b;letter-spacing:2px;margin-top:2px;position:relative;z-index:1;animation:fadeUp 0.5s ease 0.25s backwards;">Mobile Suite</div>
        <div class="subtitle">Software Service</div>
        <div class="version">v${String(app.getVersion())}</div>
        <div class="loader">
          <div class="loader-bar"></div>
        </div>
      </div>
    </body>
    </html>
  `;

  splashWindow.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(splashContent)}`);

  return splashWindow;
}

async function createWindow() {
  createSplashWindow();

  const primaryDisplay = screen.getPrimaryDisplay();
  const { width: screenWidth, height: screenHeight } = primaryDisplay.workAreaSize;

  const baseWidth = 1920;
  let zoomFactor = screenWidth / baseWidth;
  zoomFactor = Math.max(0.7, Math.min(1.0, zoomFactor));

  console.log(`[DISPLAY] Screen: ${screenWidth}x${screenHeight}, Zoom Factor: ${(zoomFactor * 100).toFixed(0)}%`);

  mainWindow = new BrowserWindow({
    width: Math.min(1280, screenWidth - 50),
    height: Math.min(800, screenHeight - 50),
    show: false,
    fullscreen: false,
    fullscreenable: true,
    autoHideMenuBar: true,
    ...platform.titleBarOptions({ frame: false, titleBarStyle: 'hidden' }),
    icon: getAppIcon(),
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      preload: path.join(__dirname, '..', 'preload.js'),
      partition: 'persist:login',
      zoomFactor: zoomFactor
    },
  });

  mainWindow.customZoomFactor = zoomFactor;   // الزوم الحالي المقصود (بيتغير مع Ctrl+= / Ctrl+-)
  mainWindow.defaultZoomFactor = zoomFactor;  // الافتراضي المحسوب من الشاشة (بيرجعله Ctrl+0)

  setTimeout(() => {
    if (splashWindow && !splashWindow.isDestroyed()) {
      let opacity = 1;
      const fadeInterval = setInterval(() => {
        opacity -= 0.1;
        if (opacity <= 0) {
          clearInterval(fadeInterval);
          splashWindow.close();
          splashWindow = null;

          checkLicenseAndStart();
        } else {
          splashWindow.setOpacity(opacity);
        }
      }, 30);
    } else {
      checkLicenseAndStart();
    }

  }, 2000);

  const menu = Menu.buildFromTemplate(platform.appMenuTemplate([
    { label: 'File', submenu: [{ role: 'reload' }, { role: 'toggleDevTools' }, { type: 'separator' }, { role: 'quit' }] },
    { label: 'View', submenu: [
      {
        label: 'Toggle Maximize',
        accelerator: 'F11',
        click: () => {
          // بعد قفل الترخيص mainWindow بتتدمر وتتصفّر — F11 وقتها كان بيرمي TypeError
          if (!mainWindow || mainWindow.isDestroyed()) return;
          if (mainWindow.isMaximized()) mainWindow.unmaximize();
          else mainWindow.maximize();
        }
      },
      { type: 'separator' },
      {
        label: '\u062a\u0643\u0628\u064a\u0631 (Zoom In)',
        accelerator: 'CmdOrCtrl+Plus',
        click: () => adjustZoom(0.1)
      },
      // \u0646\u0641\u0633 \u0627\u0644\u062a\u0643\u0628\u064a\u0631 \u0628\u0633 \u0628\u0640 Ctrl+= (\u0645\u0646 \u063a\u064a\u0631 Shift) \u2014 \u0627\u0644\u0642\u0627\u0626\u0645\u0629 \u0645\u062e\u0641\u064a\u0629 \u0623\u0635\u0644\u0627\u064b \u0641\u0627\u0644\u062a\u0643\u0631\u0627\u0631 \u0645\u0634 \u0628\u0627\u064a\u0646
      {
        label: '\u062a\u0643\u0628\u064a\u0631 (Zoom In) =',
        accelerator: 'CmdOrCtrl+=',
        click: () => adjustZoom(0.1)
      },
      {
        label: '\u062a\u0635\u063a\u064a\u0631 (Zoom Out)',
        accelerator: 'CmdOrCtrl+-',
        click: () => adjustZoom(-0.1)
      },
      {
        label: '\u0625\u0639\u0627\u062f\u0629 \u0627\u0644\u062d\u062c\u0645 \u0627\u0644\u0627\u0641\u062a\u0631\u0627\u0636\u064a',
        accelerator: 'CmdOrCtrl+0',
        click: () => resetZoom()
      }
    ] },
  ], { isPackaged: app.isPackaged }));
  Menu.setApplicationMenu(menu);

  // ⚠️ ماتستخدمش globalShortcut هنا — بتسرق Ctrl+= / Ctrl+- / Ctrl+0 / F11 من
  // الويندوز كله حتى والبرنامج مصغّر في التاسك بار (العميل يضغطهم في Excel أو
  // Chrome يتصرفوا في برنامجنا بدل برنامجه). accelerators القائمة فوق بتشتغل
  // بس لما البرنامج يكون هو المُركَّز عليه — ودا الصح.
}

function adjustZoom(delta) {
  if (!mainWindow || mainWindow.isDestroyed()) return;

  // getZoomFactor بقت synchronous من Electron 8+ — كانت بتتنادى بـ .then() فكانت
  // بترمي TypeError والتكبير/التصغير كان مكسور خالص.
  const currentZoom = mainWindow.webContents.getZoomFactor();
  let newZoom = currentZoom + delta;
  newZoom = Math.max(0.5, Math.min(1.5, newZoom));
  // بنحدّث customZoomFactor عشان التكبير المقصود ميترجعش مع أول restore/focus
  mainWindow.customZoomFactor = newZoom;
  mainWindow.webContents.setZoomFactor(newZoom);
  console.log(`[ZOOM] Changed to ${(newZoom * 100).toFixed(0)}%`);
}

function resetZoom() {
  if (!mainWindow || mainWindow.isDestroyed()) return;

  const defaultZoom = mainWindow.defaultZoomFactor || 1.0;
  mainWindow.customZoomFactor = defaultZoom;
  mainWindow.webContents.setZoomFactor(defaultZoom);
  console.log(`[ZOOM] Reset to default: ${(defaultZoom * 100).toFixed(0)}%`);
}

// ═══════════════════════════════════════════════════════════════════════════
// 🧠 MEMORY WATCHDOG — يراقب رام عملية الـ renderer، ولو عدّت الحد على جهاز
// ضعيف بيطلب من الواجهة تحرير الصفحات الخلفية (window.__elosMemoryRelief) قبل
// ما الجهاز يختنق ويهنّج. بيسجّل الرام دورياً في startup.log لتأكيد الحالة.
// ═══════════════════════════════════════════════════════════════════════════
let _memoryWatchdog = null;
const MEM_RELIEF_KB = 1_200_000;    // ~1.17GB → حرّر الصفحات الخلفية
const MEM_CRITICAL_KB = 1_800_000;  // ~1.76GB → تحذير حرج

function _memLog(line) {
  try {
    const p = path.join(app.getPath('userData'), 'startup.log');
    fs.appendFileSync(p, `[${new Date().toISOString()}] ${line}\n`);
  } catch (_) {}
}

function startMemoryWatchdog() {
  if (_memoryWatchdog) { clearInterval(_memoryWatchdog); _memoryWatchdog = null; }
  let lastRelief = 0;
  _memoryWatchdog = setInterval(() => {
    try {
      if (!mainWindow || mainWindow.isDestroyed()) {
        clearInterval(_memoryWatchdog); _memoryWatchdog = null; return;
      }
      const rendererPid = mainWindow.webContents.getOSProcessId();
      const rec = app.getAppMetrics().find(m => m.pid === rendererPid);
      if (!rec || !rec.memory) return;
      const kb = rec.memory.workingSetSize; // بالكيلوبايت
      const mb = Math.round(kb / 1024);

      if (kb >= MEM_CRITICAL_KB) {
        _memLog(`[MEM] ⚠️ CRITICAL renderer=${mb}MB`);
        console.error(`[MEM] ⚠️ CRITICAL renderer=${mb}MB`);
      }

      if (kb >= MEM_RELIEF_KB) {
        const now = Date.now();
        // مانكررش الطلب أكتر من مرة كل دقيقتين
        if (now - lastRelief > 120000) {
          lastRelief = now;
          // 🛒 لو الكاشير عنده أصناف في السلة (POS في الخلفية) مانطردش صفحة POS —
          // السلة النشطة في الذاكرة بس، وطرد الـ iframe = ضياعها في صمت.
          // _cartCount بيتحدّث من pos.js عبر IPC (cart-count-update).
          const protectPos = (mainWindow._cartCount || 0) > 0;
          _memLog(`[MEM] renderer=${mb}MB ≥ threshold → memory relief${protectPos ? ' (protecting POS cart)' : ''}`);
          console.warn(`[MEM] renderer=${mb}MB ≥ threshold → memory relief`);
          mainWindow.webContents
            .executeJavaScript(`window.__elosMemoryRelief && window.__elosMemoryRelief(${protectPos})`)
            .catch(() => {});
        }
      } else {
        _memLog(`[MEM] renderer=${mb}MB`);
      }
    } catch (_) {}
  }, 60000);
  _memLog('[MEM] watchdog started');
}

// Getters for window references
function getMainWindow() { return mainWindow; }
function getLoginWindow() { return loginWindow; }
function getSplashWindow() { return splashWindow; }
function getSetupWindow() { return setupWindow; }
function getLicenseWindow() { return licenseWindow; }

module.exports = {
  init,
  updateRefs,
  showElosAlreadyRunningDialog,
  checkAndShowSetup,
  createLoginWindow,
  createLicenseWindow,
  checkLicenseAndStart,
  showMainWindow,
  createSplashWindow,
  createWindow,
  adjustZoom,
  resetZoom,
  getMainWindow,
  getLoginWindow,
  getSplashWindow,
  getSetupWindow,
  getLicenseWindow
};

