'use strict';

const { contextBridge, ipcRenderer } = require('electron');

/**
 * جسر الـpreload — 28 دالة و3 قيم، لا أكثر.
 *
 * القائمة ليست اختيارًا: هي حصيلة مسح ثابت للشجرة المُستضافة، موثّقة صفًّا
 * بصفّ في `docs/preload-surface.md` مع `file:line` لأول نداء وعدد النداءات.
 * `tests/preload.test.js` (t71) يقارن مفاتيح هذا الملف بمفاتيح ذلك المستند
 * في الاتجاهين: لا اسم زائد، ولا اسم ناقص، ولا اسم مُعاد تسميته.
 *
 * ما لا يُعرَّض، ولماذا:
 *   · `api` — يُعرّضه preload مرجعهم ثم يطمسه ريندررهم: `api.js:285` يكتب
 *     `window.api = {…}`. عرضه هنا يجمّده (contextBridge يجمّد) فتفشل
 *     الكتابة صامتةً وتنكسر كل قراءة في `api.js`. لذلك لا يُعرَّض.
 *   · `elosWA` و`walletSmsBridge` — صفر نداء في الشجرة كلها.
 *
 * كل دالة غير منفّذة ترجع القيمة المحايدة لشكلها المُعلَن (`undefined` أو
 * `Promise<null>`) وتُبلّغ عن نفسها بسطر واحد، فيُحصيها main ويضعها في
 * `artifacts/phase9/stub-report.json`. لا دالة هنا تحسب أو تقرّب مبلغًا.
 */

const CHANNELS = Object.freeze({
  appVersion: 'elos:app-version',
  platform: 'elos:platform',
  hit: 'elos:bridge-hit',
});

/** يُبلّغ main بكل نداء: منفّذ أو بديل. مفتاحه (global, method) كما في المستند. */
function hit(global, method, kind) {
  try {
    ipcRenderer.send(CHANNELS.hit, { global, method, kind });
  } catch (_err) {
    /* لا نافذة بعد — لا شيء يُبلَّغ عنه */
  }
}

/** دالة بديلة: تسجّل النداء وترجع القيمة المحايدة لشكلها. */
const stub = (global, method, value) => (..._args) => {
  hit(global, method, 'stub');
  return value;
};

// ── قيم ────────────────────────────────────────────────────────────
// ELOS_LOCAL_TOKEN: توكنهم يحمي مسار /mobile-link في خادمهم الشبكي، ولا
// خادم عندنا. نصّ فارغ = «غير مهيّأ»، وكل قراءة عندهم تسقط إلى localStorage.
let appVersion = '';
let platform = '';
try {
  appVersion = String(ipcRenderer.sendSync(CHANNELS.appVersion) || '');
} catch (_err) { appVersion = ''; }
try {
  platform = String(ipcRenderer.sendSync(CHANNELS.platform) || '');
} catch (_err) { platform = ''; }

contextBridge.exposeInMainWorld('ELOS_LOCAL_TOKEN', '');
contextBridge.exposeInMainWorld('ELOS_APP_VERSION', appVersion);
contextBridge.exposeInMainWorld('ELOS_PLATFORM', platform);

// ── authBridge: 16 دالة ────────────────────────────────────────────
contextBridge.exposeInMainWorld('authBridge', {
  // المنفّذة الوحيدة: نسخة التطبيق — نصّ جاهز، لا حساب.
  getAppVersion: () => {
    hit('authBridge', 'getAppVersion', 'implemented');
    return Promise.resolve(appVersion);
  },

  // نوافذ — منفّذة في main (registerBridgeIpc): أزرار حقيقية لا بدائل صامتة
  restartApp: () => { hit('authBridge', 'restartApp', 'implemented'); ipcRenderer.send('app:restart'); },
  quitApp: () => { hit('authBridge', 'quitApp', 'implemented'); ipcRenderer.send('app:quit'); },
  minimizeWindow: () => { hit('authBridge', 'minimizeWindow', 'implemented'); ipcRenderer.send('window:minimize'); },
  maximizeToggleWindow: () => { hit('authBridge', 'maximizeToggleWindow', 'implemented'); ipcRenderer.send('window:maximize-toggle'); },
  closeWindow: () => { hit('authBridge', 'closeWindow', 'implemented'); ipcRenderer.send('window:close'); },
  navigateToLogin: () => { hit('authBridge', 'navigateToLogin', 'implemented'); ipcRenderer.send('app:navigate-login'); },

  // فتح رابط خارجي — main يقيّده بواتساب وموقع تيمو فقط
  openExternal: (url) => {
    hit('authBridge', 'openExternal', 'implemented');
    return ipcRenderer.invoke('app:open-external', { url: String(url || '') });
  },

  // جلسة ودخول — المرحلة 13: منفّذة. شاشتهم تنادي `sendLoginAttempt`
  // وتنتظر `auth:login-success` أو `auth:login-error`؛ main يخدمهما من
  // نفس دالة الدخول التي يخدمها `POST /login`.
  sendLoginAttempt: (credentials) => {
    hit('authBridge', 'sendLoginAttempt', 'implemented');
    ipcRenderer.send('auth:login-attempt', credentials);
  },
  onLoginSuccess: (callback) => {
    hit('authBridge', 'onLoginSuccess', 'implemented');
    ipcRenderer.on('auth:login-success', (_event, data) => callback(data));
  },
  onLoginError: (callback) => {
    hit('authBridge', 'onLoginError', 'implemented');
    ipcRenderer.on('auth:login-error', (_event, data) => callback(data));
  },
  deviceCheckin: stub('authBridge', 'deviceCheckin', Promise.resolve(null)),

  // تحديثات ونسخ احتياطية وإعداد عميل — خارج الشريحة
  checkAppUpdate: stub('authBridge', 'checkAppUpdate', Promise.resolve(null)),
  saveClientConfig: stub('authBridge', 'saveClientConfig', Promise.resolve(null)),
  showBackupSaveDialog: stub('authBridge', 'showBackupSaveDialog', Promise.resolve({ canceled: true })),
  showRestoreBackupDialog: stub('authBridge', 'showRestoreBackupDialog', Promise.resolve({ canceled: true })),
});

// ── printBridge: 5 دوال ────────────────────────────────────────────
// الطباعة منفّذة (main/print.js): قائمة الطابعات، الطباعة الصامتة،
// وأخطاؤها. درج الكاش وتصدير PDF بديلان بعد — مرحلة لاحقة صريحة.
contextBridge.exposeInMainWorld('printBridge', {
  printSilent: (options = {}) => {
    hit('printBridge', 'printSilent', 'implemented');
    // إلحاق «قص على قد الفاتورة» وعرض الورق من الإعدادات هنا في مكان
    // واحد بدل ما كل مسار طباعة يمرّرهما بنفسه. يطبق على الإيصالات
    // الحرارية فقط (التي بلا pageSize صريح وبلا autoCut صريح) —
    // الملصقات وA4 ترسل pageSize بتاعها فلا تتأثر. الريندرر يعوّض
    // عرض الجسم على أساس نفس الفلاج، فلا بد أن يصل main كما هو.
    try {
      if (options.htmlContent && options.pageSize == null && options.autoCut == null) {
        const s = JSON.parse(localStorage.getItem('appSettings') || '{}');
        if (s.printerAutoCut) options.autoCut = true;
        if (!options.paperWidth && s.printerPaperWidth) options.paperWidth = s.printerPaperWidth;
      }
    } catch (_err) { /* إعدادات غير مقروءة — main يطبّق افتراضياته */ }
    ipcRenderer.send('print:silent', options);
  },
  getPrinters: () => {
    hit('printBridge', 'getPrinters', 'implemented');
    return ipcRenderer.invoke('print:get-printers');
  },
  openCashDrawer: stub('printBridge', 'openCashDrawer', Promise.resolve(null)),
  exportPdf: stub('printBridge', 'exportPdf', Promise.resolve({ canceled: true })),
  onPrintError: (callback) => {
    hit('printBridge', 'onPrintError', 'implemented');
    if (typeof callback === 'function') {
      ipcRenderer.on('print:error', (_event, data) => callback(data));
    }
  },
});

// ── storeBridge: 3 دوال (S5، واجهتنا المملوكة) ──
contextBridge.exposeInMainWorld('storeBridge', {
  // بديل fetch المحظور ببوابة الشبكة: main يتحقق من المسار وينفذ داخليًا.
  api: (path, opts) => {
    hit('storeBridge', 'api', 'implemented');
    return ipcRenderer.invoke('store:api', { path, ...(opts || {}) });
  },
  openWhatsApp: (phone) => {
    hit('storeBridge', 'openWhatsApp', 'implemented');
    return ipcRenderer.invoke('store:open-whatsapp', { phone });
  },
  onRequestsChanged: (callback) => {
    hit('storeBridge', 'onRequestsChanged', 'implemented');
    if (typeof callback === 'function') {
      ipcRenderer.on('store-requests:changed', (_event, data) => callback(data));
    }
  },
});

// ── resetBridge: 3 دوال (استعادة بريدية، واجهتنا المملوكة) ──
// الشبكة والتوكن في main وحدهما؛ هنا تمرير وسائط وردود بلا أسرار:
// الرد لا يحمل reset_token أبدًا، والتطبيق لا يقبل توكنًا من الصفحة.
contextBridge.exposeInMainWorld('resetBridge', {
  request: (email) => {
    hit('resetBridge', 'request', 'implemented');
    return ipcRenderer.invoke('password-reset:request', { email });
  },
  verify: (email, code) => {
    hit('resetBridge', 'verify', 'implemented');
    return ipcRenderer.invoke('password-reset:verify', { email, code });
  },
  apply: (userId, newPassword) => {
    hit('resetBridge', 'apply', 'implemented');
    return ipcRenderer.invoke('password-reset:apply', { userId, newPassword });
  },
});

// ── elosHeld: 1 دالة ───────────────────────────────────────────────
contextBridge.exposeInMainWorld('elosHeld', {
  panelOpen: stub('elosHeld', 'panelOpen', undefined),
});

module.exports = { CHANNELS };
