const { contextBridge, ipcRenderer } = require('electron');

// ═══════════════════════════════════════════════════════════════════
// SESSION MANAGEMENT INJECTION - IMMEDIATE (before DOM loads)
// ═══════════════════════════════════════════════════════════════════

// Patch fetch IMMEDIATELY - don't wait for DOMContentLoaded!
if (!window._sessionInjected) {
  window._sessionInjected = true;

  console.log('[PRELOAD] 🔐 Injecting session management (immediate)...');

  const originalFetch = window.fetch;
  
  window.fetch = function(url, options = {}) {
    // Check if it's an elos-db request
    if (typeof url === 'string' && url.includes('elos-db://')) {
      // 🔭 نطاق الرؤية (الفرع الرئيسي بس) — بيتحقن **هنا** لأن الـpreload
      //    بيشتغل على **كل** نافذة وقبل أي سكريبت تاني. جرّبته في `api.js`
      //    و`user-controls.js` وماشتغلش: الصفحات مش كلها بتحمّلهم (صفحة
      //    المخزون مثلاً مابتحمّلش ولا واحد فيهم).
      //    القراءة بس — الكتابة بتفضل على فرع الجهاز مهما كان المعروض.
      try {
        const m = options && options.method ? String(options.method).toUpperCase() : 'GET';
        const scope = localStorage.getItem('elos_branch_scope') || 'me';
        if (m === 'GET' && scope !== 'me' && !/[?&]branch_scope=/.test(url)) {
          url += (url.includes('?') ? '&' : '?') + 'branch_scope=' + encodeURIComponent(scope);
        }
      } catch (_) { /* الافتراضي: فرعي */ }

      // احصل على sessionId لحظياً
      const sessionId = localStorage.getItem('sessionId');
      
      if (sessionId) {
        // CRITICAL: تأكد من إنشاء headers object بشكل صحيح
        if (!options.headers) {
          options.headers = {};
        }
        
        // التعامل مع Headers object
        if (options.headers instanceof Headers) {
          options.headers.set('x-session-id', sessionId);
        } else if (typeof options.headers === 'object') {
          // Plain object - هذا هو الأكثر شيوعاً
          options.headers['x-session-id'] = sessionId;
        }
        
        console.log('[PRELOAD] ✅ Added header to:', {
          url: url.substring(0, 50),
          method: options.method || 'GET',
          sessionId: sessionId.substring(0, 16) + '...',
          headers: options.headers
        });
      } else {
        console.warn('[PRELOAD] ⚠️ No sessionId in localStorage for:', url.substring(0, 50));
        console.warn('[PRELOAD] ⚠️ localStorage keys:', Object.keys(localStorage));
      }
    }
    
    return originalFetch.call(this, url, options);
  };

  console.log('[PRELOAD] ✅ Session management ready (immediate)');
}

// ═══════════════════════════════════════════════════════════════════
// OLD API (keeping for backward compatibility)
// ═══════════════════════════════════════════════════════════════════

// 🔒 توكن الـ API المحلي — بيحمي /mobile-link/ من صفحات الويب الخارجية
// (sendSync مقصودة: قيمة صغيرة بتتقري مرة واحدة وقت تحميل الـ preload)
try {
  const localToken = ipcRenderer.sendSync('elos:local-token');
  contextBridge.exposeInMainWorld('ELOS_LOCAL_TOKEN', localToken);
  // كمان في localStorage: الصفحات الكبيرة (settings.html) بتتحمل جوه iframe
  // والـ preload مبيشتغلش في الـ subframes — والـ localStorage مشترك بينهم.
  // مفيش خطر: مواقع الويب الخارجية origin مختلف ومش شايفاه.
  try { localStorage.setItem('ELOS_LOCAL_TOKEN', localToken); } catch (_) {}
} catch (_) {}

// نسخة التطبيق من package.json — مصدر واحد للحقيقة بدل أرقام يدوية في كل صفحة
try {
  const appVersion = ipcRenderer.sendSync('elos:app-version');
  contextBridge.exposeInMainWorld('ELOS_APP_VERSION', appVersion);
  try { localStorage.setItem('ELOS_APP_VERSION', appVersion); } catch (_) {}
} catch (_) {}

// 🍎 النظام — الصفحات بتعرف منه هي على الماك ولا لأ (class platform-darwin
// بيخفي أزرار ويندوز المرسومة، والماك بيعرض أزراره الملونة).
// في localStorage كمان عشان الصفحات اللي جوه iframe (الـ preload مش بيشتغل فيها)
// — renderer/js/platform-ui.js بيقراه من هناك.
try {
  const osName = ipcRenderer.sendSync('elos:platform');
  contextBridge.exposeInMainWorld('ELOS_PLATFORM', osName);
  try { localStorage.setItem('ELOS_PLATFORM', osName); } catch (_) {}
  const markRoot = () => document.documentElement.classList.add('platform-' + osName);
  if (document.documentElement) markRoot();
  else document.addEventListener('DOMContentLoaded', markRoot, { once: true });
} catch (_) {}

contextBridge.exposeInMainWorld('api', {
  list: (search = '') => ipcRenderer.invoke('trx:list', { search }),
  add: (trx) => ipcRenderer.invoke('trx:add', trx),
  update: (trx) => ipcRenderer.invoke('trx:update', trx),
  remove: (id) => ipcRenderer.invoke('trx:delete', id),
  summary: () => ipcRenderer.invoke('stats:summary')
});

// ═══════════════════════════════════════════════════════════════════
// 🔐 Secure Auth API - استخدام IPC بدلاً من executeJavaScript
// ═══════════════════════════════════════════════════════════════════
contextBridge.exposeInMainWorld('authBridge', {
  // استقبال بيانات تسجيل الدخول الناجح
  onLoginSuccess: (callback) => {
    ipcRenderer.on('auth:login-success', (event, data) => {
      callback(data);
    });
  },

  // استقبال خطأ تسجيل الدخول
  onLoginError: (callback) => {
    ipcRenderer.on('auth:login-error', (event, data) => {
      callback(data);
    });
  },

  // إرسال بيانات تسجيل الدخول
  sendLoginAttempt: (credentials) => {
    ipcRenderer.send('auth:login-attempt', credentials);
  },

  // إغلاق التطبيق
  quitApp: () => {
    ipcRenderer.send('app-quit');
  },

  // تصغير النافذة
  minimizeWindow: () => {
    ipcRenderer.send('window-minimize');
  },

  // تكبير/تصغير النافذة
  maximizeToggleWindow: () => {
    ipcRenderer.send('window-maximize-toggle');
  },

  // إغلاق النافذة
  closeWindow: () => {
    ipcRenderer.send('window-close');
  },

  // التحقق من السلة عند الإغلاق
  onCheckCart: (callback) => {
    ipcRenderer.on('app:check-cart', (event) => {
      callback(event);
    });
  },

  // ✅ تحديث عدد السلة في الـ main process (لمنع الإغلاق)
  updateCartCount: (count) => {
    ipcRenderer.send('cart-count-update', count);
  },

  // إعادة تشغيل التطبيق
  restartApp: () => {
    ipcRenderer.send('app:restart');
  },

  // الانتقال إلى صفحة تسجيل الدخول
  navigateToLogin: () => {
    ipcRenderer.send('navigate:login');
  },

  // فتح رابط خارجي بأمان (Electron shell.openExternal)
  openExternal: (url) => {
    ipcRenderer.send('app:open-external', url);
  },

  // الحصول على نسخة التطبيق (بدون auth)
  getAppVersion: () => {
    return ipcRenderer.invoke('app:get-version');
  },

  // 🔄 فحص التحديثات (يرجّع {current, latest, updateAvailable, forceUpdate, downloadUrl, notes, offline})
  checkAppUpdate: () => {
    return ipcRenderer.invoke('app:check-update');
  },

  // 🗑️ مسح كاش Chromium (يرجّع {ok, before, after, freed} بالبايت)
  clearAppCache: () => {
    return ipcRenderer.invoke('app:clear-cache');
  },

  // 📡 إبلاغ السيرفر إن النسخة شغّالة (عند تسجيل الدخول)
  deviceCheckin: () => {
    return ipcRenderer.invoke('app:device-checkin');
  },

  // ═══════════════════════════════════════════════════════════════════
  // 🔗 CLIENT MODE SUPPORT - دعم وضع العميل
  // ═══════════════════════════════════════════════════════════════════

  // حفظ إعدادات العميل (للاتصال بسيرفر بعيد)
  saveClientConfig: (config) => {
    return ipcRenderer.invoke('client:save-config', config);
  },

  // قراءة إعدادات العميل
  getClientConfig: () => {
    return ipcRenderer.invoke('client:get-config');
  },

  // التحقق من وضع العميل
  isClientMode: () => {
    return ipcRenderer.invoke('client:is-client-mode');
  },

  // مسح وضع العميل (الرجوع لمستقل/سيرفر)
  clearClientConfig: () => {
    return ipcRenderer.invoke('client:clear-config');
  },

  // ضبط دور الجهاز (standalone | server)
  setNetworkRole: (role) => {
    return ipcRenderer.invoke('network:set-role', role);
  },

  // حالة الشبكة الموحّدة (mode + serverIP + port)
  getNetworkState: () => {
    return ipcRenderer.invoke('network:get-state');
  },

  // جدار حماية ويندوز — حالة المنفذ + فتحه (UAC)
  getFirewallStatus: () => {
    return ipcRenderer.invoke('network:firewall-status');
  },
  openFirewallPort: () => {
    return ipcRenderer.invoke('network:open-firewall');
  },

  // اختيار مكان حفظ النسخة الاحتياطية (نافذة حفظ ملف)
  showBackupSaveDialog: () => {
    return ipcRenderer.invoke('backup:show-save-dialog');
  },

  // استعادة نسخة احتياطية (اختيار ملف .db ثم إعادة تشغيل البرنامج)
  showRestoreBackupDialog: () => {
    return ipcRenderer.invoke('backup:show-restore-dialog');
  }
});

// ═══════════════════════════════════════════════════════════════════
// 💬 WhatsApp API — إرسال الفواتير واتساب (main/whatsapp-service.js)
// ═══════════════════════════════════════════════════════════════════
contextBridge.exposeInMainWorld('elosWA', {
  // حالة الخدمة (status/qr/number/paused/عدادات)
  getStatus: () => ipcRenderer.invoke('wa:status'),

  // بدء الربط (يطلع QR في الحالة waiting_qr)
  startPairing: () => ipcRenderer.invoke('wa:start-pairing'),

  // فك الربط ومسح الجلسة
  logout: () => ipcRenderer.invoke('wa:logout'),

  // kill switch — إيقاف/استئناف الإرسال فوراً
  togglePause: (paused) => ipcRenderer.invoke('wa:toggle-pause', paused),

  // إدخال فاتورة (outbound → طابور إرسال | inbound → انتظار كلمة العميل)
  enqueueInvoice: (payload) => ipcRenderer.invoke('wa:enqueue-invoice', payload),

  // قوائم المراقبة
  queueList: (limit) => ipcRenderer.invoke('wa:queue-list', limit),
  logList: (limit) => ipcRenderer.invoke('wa:log-list', limit),
  inboundList: (limit) => ipcRenderer.invoke('wa:inbound-list', limit),
  queueRetry: (id) => ipcRenderer.invoke('wa:queue-retry', id),
  queueCancel: (id) => ipcRenderer.invoke('wa:queue-cancel', id),

  // بث تحديثات الحالة من الـ main
  onStatusUpdate: (callback) => {
    ipcRenderer.on('wa:status-update', (event, data) => callback(data));
  }
});

// ═══════════════════════════════════════════════════════════════════
// 💬 Wallet SMS Bridge — رسائل المحافظ من موبايل صاحب المحل
// ═══════════════════════════════════════════════════════════════════
contextBridge.exposeInMainWorld('walletSmsBridge', {
  // بث وصول رسالة محفظة جديدة من الـ sync (شاشة التحويلات بتحدّث البانل بيه)
  onNew: (callback) => {
    ipcRenderer.on('wallet-sms:new', (event, data) => callback(data));
  }
});

// ═══════════════════════════════════════════════════════════════════
// 🧾 P4 — الفاتورة المعلّقة: قناة 'held:changed' (main/ipc-handlers.js)
contextBridge.exposeInMainWorld('elosHeld', {
  onChanged: (cb) => ipcRenderer.on('held:changed', (_e, d) => cb(d)),
  notify: (info) => ipcRenderer.send('held:changed', info || {}),
  panelOpen: () => ipcRenderer.send('held:changed', { panel: 'open' }),
});

// 🖨️ Print API - الطباعة المباشرة بدون Print Dialog
// ═══════════════════════════════════════════════════════════════════
contextBridge.exposeInMainWorld('printBridge', {
  // الطباعة المباشرة بدون فتح Print Dialog
  printSilent: (options = {}) => {
    // ✂️ إلحاق فلاج «قص على قد الفاتورة» من الإعدادات هنا في مكان واحد بدل ما
    // كل مسار طباعة يمرّره بنفسه. بيتطبق بس على الإيصالات الحرارية (اللي من غير
    // pageSize صريح) — الملصقات وA4 بتبعت pageSize بتاعها فمش بتتأثر.
    try {
      if (options.htmlContent && options.pageSize == null && options.autoCut == null) {
        const s = JSON.parse(localStorage.getItem('appSettings') || '{}');
        if (s.printerAutoCut) options.autoCut = true;
        if (!options.paperWidth && s.printerPaperWidth) options.paperWidth = s.printerPaperWidth;
      }
    } catch (e) {}
    ipcRenderer.send('print:silent', options);
  },

  // الحصول على قائمة الطابعات المتاحة
  getPrinters: () => {
    return ipcRenderer.invoke('print:get-printers');
  },

  // 🔓 فتح درج الكاش المعدني — أمر kick خام لطابعة الإيصالات
  // (طابعة الإعدادات printerDeviceName، أو الافتراضية لو مش متحددة)
  // طابعة الدرج: cashDrawerPrinter لو متحددة، وإلا طابعة الإيصالات، وإلا الافتراضية.
  // overrides من زرار «تجربة فتح الدرج» في الإعدادات (يجرّب قبل الحفظ).
  openCashDrawer: (overrides = {}) => {
    let s = {};
    try { s = JSON.parse(localStorage.getItem('appSettings') || '{}'); } catch (e) {}
    const o = overrides || {};
    const pick = (k, fallback) => (o[k] !== undefined ? o[k] : fallback);
    return ipcRenderer.invoke('drawer:kick', {
      deviceName: pick('deviceName', s.cashDrawerPrinter || s.printerDeviceName) || undefined,
      command: pick('command', s.cashDrawerCommand) || undefined,
      custom: pick('custom', s.cashDrawerCustom) || undefined
    });
  },

  // 📄 تصدير HTML كملف PDF (نافذة حفظ + printToPDF في الـ main)
  exportPdf: (payload) => {
    return ipcRenderer.invoke('pdf:export-html', payload);
  },

  // استقبال أخطاء الطباعة
  onPrintError: (callback) => {
    ipcRenderer.on('print:error', (event, data) => {
      callback(data);
    });
  }
});

console.log('[PRELOAD] ✅ Preload script loaded with secure auth bridge and print API');
