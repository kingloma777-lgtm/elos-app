'use strict';

const { contextBridge, ipcRenderer } = require('electron');

/**
 * جسر الـpreload — 35 دالة و3 قيم، لا أكثر.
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
 * كل دالة منفّذة في main وتُبلّغ عن نفسها بسطر واحد فيُحصيها main.
 * لا دالة هنا تحسب أو تقرّب مبلغًا، ولا توكن يعبر هذا الجسر.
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

// ── authBridge: 23 دالة ────────────────────────────────────────────
contextBridge.exposeInMainWorld('authBridge', {
  // المنفّذة الوحيدة: نسخة التطبيق — نصّ جاهز، لا حساب.
  getAppVersion: () => {
    hit('authBridge', 'getAppVersion', 'implemented');
    return Promise.resolve(appVersion);
  },

  // نوافذ — لا نافذة في شريحتنا تُدار من هنا بعد
  restartApp: () => { hit('authBridge', 'restartApp', 'implemented'); ipcRenderer.send('app:restart'); },
  quitApp: () => { hit('authBridge', 'quitApp', 'implemented'); ipcRenderer.send('app:quit'); },
  minimizeWindow: () => { hit('authBridge', 'minimizeWindow', 'implemented'); ipcRenderer.send('window:minimize'); },
  maximizeToggleWindow: () => { hit('authBridge', 'maximizeToggleWindow', 'implemented'); ipcRenderer.send('window:maximize-toggle'); },
  closeWindow: () => { hit('authBridge', 'closeWindow', 'implemented'); ipcRenderer.send('window:close'); },
  navigateToLogin: () => { hit('authBridge', 'navigateToLogin', 'implemented'); ipcRenderer.send('app:navigate-login'); },
  navigateToFirstSetup: () => { hit('authBridge', 'navigateToFirstSetup', 'implemented'); ipcRenderer.send('app:navigate-first-setup'); },

  // فتح رابط خارجي — يُلغى عندنا: لا شبكة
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
  deviceCheckin: () => {
    hit('authBridge', 'deviceCheckin', 'implemented');
    return ipcRenderer.invoke('auth:device-checkin');
  },

  // تحديثات ونسخ احتياطية وإعداد عميل وشبكة — تنفيذها في main
  // (bridge-ipc.js + net/service.js)، والتوكن لا يصل هنا أبدًا.
  checkAppUpdate: () => {
    hit('authBridge', 'checkAppUpdate', 'implemented');
    return ipcRenderer.invoke('app:check-update');
  },
  saveClientConfig: (config) => {
    hit('authBridge', 'saveClientConfig', 'implemented');
    return ipcRenderer.invoke('network:save-client-config', config || {});
  },
  getNetworkState: () => {
    hit('authBridge', 'getNetworkState', 'implemented');
    return ipcRenderer.invoke('network:get-state');
  },
  setNetworkRole: (role) => {
    hit('authBridge', 'setNetworkRole', 'implemented');
    return ipcRenderer.invoke('network:set-role', role);
  },
  clearClientConfig: () => {
    hit('authBridge', 'clearClientConfig', 'implemented');
    return ipcRenderer.invoke('network:clear-client-config');
  },
  getClientConfig: () => {
    hit('authBridge', 'getClientConfig', 'implemented');
    return ipcRenderer.invoke('network:get-client-config');
  },
  getFirewallStatus: () => {
    hit('authBridge', 'getFirewallStatus', 'implemented');
    return ipcRenderer.invoke('network:get-firewall-status');
  },
  openFirewallPort: () => {
    hit('authBridge', 'openFirewallPort', 'implemented');
    return ipcRenderer.invoke('network:open-firewall-port');
  },
  clearAppCache: () => {
    hit('authBridge', 'clearAppCache', 'implemented');
    return ipcRenderer.invoke('app:clear-cache');
  },
  // النسخ الاحتياطي: dialog حقيقي في main. الجلسة تمرّ ليتحقق main
  // من دور المدير والفرع الرئيسي قبل فتح أي dialog أو تجهيز استرجاع.
  showBackupSaveDialog: () => {
    hit('authBridge', 'showBackupSaveDialog', 'implemented');
    let sessionId = '';
    try { sessionId = localStorage.getItem('sessionId') || ''; } catch (_e) { sessionId = ''; }
    return ipcRenderer.invoke('backup:save-dialog', { sessionId });
  },
  showRestoreBackupDialog: () => {
    hit('authBridge', 'showRestoreBackupDialog', 'implemented');
    let sessionId = '';
    try { sessionId = localStorage.getItem('sessionId') || ''; } catch (_e) { sessionId = ''; }
    return ipcRenderer.invoke('backup:restore-dialog', { sessionId });
  },
});

// ── printBridge: 5 دوال ────────────────────────────────────────────
// الطباعة منفّذة (main/print.js): قائمة الطابعات، الطباعة الصامتة،
// أخطاؤها، تصدير PDF عبر printToPDF، ودرج الكاش بأمر ESC/POS خام.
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
  openCashDrawer: (options = {}) => {
    hit('printBridge', 'openCashDrawer', 'implemented');
    // إعدادات الدرج من appSettings إن لم يمرّر المنادي جهازًا/أمرًا.
    try {
      const s = JSON.parse(localStorage.getItem('appSettings') || '{}');
      if (!options.deviceName) options.deviceName = s.cashDrawerPrinter || s.printerDeviceName || '';
      if (!options.command) options.command = s.cashDrawerCommand || 'both';
      if (!options.custom) options.custom = s.cashDrawerCustom || '';
    } catch (_err) { /* main يطبّق افتراضياته */ }
    return ipcRenderer.invoke('print:drawer', options);
  },
  exportPdf: (options = {}) => {
    hit('printBridge', 'exportPdf', 'implemented');
    return ipcRenderer.invoke('print:pdf', options);
  },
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
  openWhatsApp: (phone, text) => {
    hit('storeBridge', 'openWhatsApp', 'implemented');
    return ipcRenderer.invoke('store:open-whatsapp', { phone, text });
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
  panelOpen: () => {
    hit('elosHeld', 'panelOpen', 'implemented');
    return ipcRenderer.invoke('held:panel-open');
  },
});

module.exports = { CHANNELS };
