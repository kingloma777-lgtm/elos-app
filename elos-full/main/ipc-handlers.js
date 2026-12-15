// main/ipc-handlers.js — IPC handler registration
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const platform = require('./platform');
const { resolveCashDrawerBytes } = require('./cash-drawer');
const waService = require('./whatsapp-service');

/**
 * Register all IPC handlers
 * @param {Object} deps - Dependencies
 * @param {Electron.IpcMain} deps.ipcMain
 * @param {Electron.App} deps.app
 * @param {typeof Electron.BrowserWindow} deps.BrowserWindow
 * @param {Electron.Dialog} deps.dialog
 * @param {Electron.Shell} deps.shell
 * @param {Function} deps.getMainWindow - getter for mainWindow
 * @param {Function} deps.getLoginWindow - getter for loginWindow
 * @param {Function} deps.createLoginWindow
 * @param {Function} deps.checkAndShowSetup
 * @param {Function} deps.saveClientModeConfig
 * @param {Function} deps.loadClientModeConfig
 * @param {Function} deps.isClientMode
 * @param {Function} deps.remoteLogin
 * @param {Function} deps.checkRateLimit
 * @param {Function} deps.clearRateLimit
 * @param {Function} deps.clearSession
 * @param {Function} deps.triggerFullSync
 * @param {Function} deps.getSyncStatus
 * @param {Function} deps.getSafeDataPath
 * @param {Function} deps.getDb
 * @param {Function} deps.dbReady
 * @param {Function} deps.getUserPermissions
 * @param {Object} deps.activeSessions
 * @param {string} deps.userDataPath
 */
function registerAll(deps) {
  const {
    ipcMain, app, BrowserWindow, dialog, shell,
    getMainWindow, getLoginWindow, createLoginWindow, checkAndShowSetup,
    saveClientModeConfig, loadClientModeConfig, clearClientModeConfig,
    saveNetworkConfig, loadNetworkConfig, getNetworkState,
    isClientMode, remoteLogin,
    checkRateLimit, clearRateLimit, clearSession,
    triggerFullSync, getSyncStatus,
    getSafeDataPath, getDb, dbReady, getUserPermissions, activeSessions,
    userDataPath, licenseManager, getHttpServer
  } = deps;

  // ═══════════════════════════════════════════════════════════════════
  // Window controls
  // ═══════════════════════════════════════════════════════════════════
  // 🔒 توكن الـ API المحلي للرندرر (بيتبعت في هيدر X-Elos-Local لطلبات /mobile-link/)
  ipcMain.on('elos:local-token', (event) => {
    event.returnValue = require('../config').LOCAL_API_TOKEN;
  });

  // نسخة التطبيق sync — عشان الـ preload يوزّعها لكل الصفحات (بما فيها الـ iframes
  // عبر localStorage) والفوتر ميبقاش مكتوب فيه رقم يدوي بيبوظ مع كل إصدار
  ipcMain.on('elos:app-version', (event) => {
    event.returnValue = app.getVersion();
  });

  // اسم النظام للواجهة (win32 / darwin) — الـ preload بيحطه class على الصفحة
  ipcMain.on('elos:platform', (event) => {
    event.returnValue = platform.name();
  });

  ipcMain.on('app-quit', () => {
    console.log('[MAIN] Logout requested, quitting app...');
    const mw = getMainWindow();
    if (mw && !mw.isDestroyed()) mw._forceClose = true;
    app.quit();
  });

  ipcMain.on('window-minimize', (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (win) win.minimize();
  });

  ipcMain.on('window-maximize-toggle', (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (win) {
      if (win.isMaximized()) {
        win.unmaximize();
      } else {
        win.maximize();
      }
    }
  });

  ipcMain.on('window-close', () => {
    const mw = getMainWindow();
    if (mw && !mw.isDestroyed()) {
      mw.close();
    } else {
      app.quit();
    }
  });

  // ✅ تحديث عدد السلة (يُستدعى من الـ renderer عند تغيير السلة)
  ipcMain.on('cart-count-update', (event, count) => {
    const mw = getMainWindow();
    if (mw && !mw.isDestroyed()) {
      mw._cartCount = count || 0;
    }
  });

  // ═══════════════════════════════════════════════════════════════════
  // App restart & navigation
  // ═══════════════════════════════════════════════════════════════════
  ipcMain.on('app:restart', () => {
    console.log('[MAIN] Restarting app...');
    app.relaunch();
    app.exit(0);
  });

  ipcMain.on('navigate:login', (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (win && !win.isDestroyed()) {
      win.close();
    }
    createLoginWindow();
  });

  // ═══════════════════════════════════════════════════════════════════
  // Printing
  // ═══════════════════════════════════════════════════════════════════
  ipcMain.on('print:silent', async (event, options = {}) => {
    let printWinRef = null, tmpFileRef = null; // للتنظيف لو loadFile رمى قبل الطباعة
    try {
      if (options.htmlContent) {
        // ✅ كتابة HTML في ملف مؤقت (أضمن من data URL)
        const tmpDir = app.getPath('temp');
        const tmpFile = path.join(tmpDir, `elos-print-${Date.now()}.html`);
        tmpFileRef = tmpFile;
        fs.writeFileSync(tmpFile, options.htmlContent, 'utf-8');
        console.log('[PRINT] Temp file written:', tmpFile, 'size:', options.htmlContent.length);

        const pwStr = String(options.paperWidth || '80');
        const paperWidthMicrons = pwStr === '58' ? 58000 : 80000;

        // نافذة مخفية عادية
        const printWin = new BrowserWindow({
          show: false,
          width: 800,
          height: 800,
          webPreferences: {
            nodeIntegration: false,
            contextIsolation: true
          }
        });

        printWinRef = printWin;
        await printWin.loadFile(tmpFile);
        await new Promise(resolve => setTimeout(resolve, 800));

        // لازم نحدّد pageSize (بدونه webContents.print بيطبع صفحة صغيرة/فاضية).
        // عرض الورق + ارتفاع كبير يطابق ورق الدرايفر. الدرايفر ده بيزيح المحتوى ~10mm
        // لليمين — بنعوّض الإزاحة في الـ HTML (المحتوى بيتعمل أضيق ومدفوع للشمال).
        // ⚠️ الارتفاع الافتراضي لازم يفضل 3276000 (بيطابق فورمة الدرايفر): تجربة
        // فعلية على POS-80 أثبتت إن عرض 80mm مع أي ارتفاع مخصوص بيتطبع صفحة فاضية.
        // ✂️ وضع اختياري (printerAutoCut من الإعدادات): عرض الصفحة = المساحة القابلة
        // للطباعة (72mm/48mm) + ارتفاع على قد المحتوى — العرض المنطقي ده هو اللي
        // بيخلي الدرايفر يقبل ارتفاع مخصوص، فالورق يتقص بعد آخر سطر بدل ما يلف
        // (حل مشكلة الدرايفرات اللي بتاخد طول الصفحة حرفيًا زي XP-Q371U).
        let customPageSize = options.pageSize;
        if (!customPageSize && options.autoCut) {
          try {
            const contentPx = await printWin.webContents.executeJavaScript(
              'document.body ? Math.max(document.body.scrollHeight, document.body.offsetHeight) : 0', true);
            // حارس: قياس صغير جدًا = صفحة لسه مش مترسمة → نرجع للوضع القديم بدل فاتورة مبتورة
            if (Number.isFinite(contentPx) && contentPx > 50) {
              const autoW = pwStr === '58' ? 48000 : 72000;
              // px → ميكرون على 96dpi (1px = 264.583µm) + هامش 5mm تحت، وحد أدنى 40mm
              const autoH = Math.max(40000, Math.ceil(contentPx * 264.5833) + 5000);
              customPageSize = { width: autoW, height: autoH };
            }
          } catch (e) {
            console.warn('[PRINT] autoCut measure failed, falling back to roll page:', e.message);
          }
        }
        if (!customPageSize) customPageSize = { width: paperWidthMicrons, height: 3276000 };
        // 🖨️ showDialog: نفس المسار بالظبط (نفس الـHTML ونفس pageSize) بس
        //    بديالوج اختيار الطابعة. الطباعة من نافذة منبثقة بـwindow.print()
        //    كانت بتسيب كروم يستخدم ورق الدرايفر ويعمل fit-to-printable —
        //    على ملصق 38×25 ده بيكبّر المحتوى فيقع نصه بره الاستيكر.
        const printOptions = {
          silent: !options.showDialog,
          printBackground: true,
          margins: { marginType: 'none', top: 0, bottom: 0, left: 0, right: 0 },
          pageSize: customPageSize,
          ...(options.deviceName ? { deviceName: options.deviceName } : {})
        };
        console.log('[PRINT] 🖨️', options.showDialog ? 'Dialog print' : 'Silent print', 'to:', options.deviceName || 'default', '| paper:', pwStr + 'mm', '| pageSize:', JSON.stringify(customPageSize));

        printWin.webContents.print(printOptions, (success, errorType) => {
          if (success) {
            console.log('[PRINT] ✅ Print job sent successfully');
          } else if (/cancel/i.test(String(errorType || ''))) {
            // المستخدم قفل ديالوج الطباعة — مش خطأ
            console.log('[PRINT] Print cancelled by user');
          } else {
            console.error('[PRINT] ❌ Print failed:', errorType);
            // ⚠️ الكولباك بيتنادى بعد ثواني (تايم أوت درايفر مثلاً) — لو نافذة
            // المرسِل اتقفلت في النص، send بترمي وتقتل البروسيس كله.
            if (!event.sender.isDestroyed()) event.sender.send('print:error', { error: errorType });
          }
          setTimeout(() => {
            try { fs.unlinkSync(tmpFile); } catch(e) {}
            if (!printWin.isDestroyed()) printWin.close();
          }, 1000);
        });
      } else {
        const win = BrowserWindow.fromWebContents(event.sender);
        if (!win || win.isDestroyed()) {
          console.error('[PRINT] Window not found or destroyed');
          return;
        }

        const printOptions = {
          silent: true,
          printBackground: true,
          deviceName: options.deviceName || undefined,
          ...options
        };

        win.webContents.print(printOptions, (success, errorType) => {
          if (success) {
            console.log('[PRINT] Print job sent successfully');
          } else {
            console.error('[PRINT] Print failed:', errorType);
            if (!event.sender.isDestroyed()) event.sender.send('print:error', { error: errorType });
          }
        });
      }
    } catch (error) {
      console.error('[PRINT] Error in print handler:', error);
      // تنظيف لو فشلنا قبل ما كولباك الطباعة ياخد مسؤولية التنظيف —
      // من غيره النافذة المخفية تفضل عايشة وHTML الفاتورة يتراكم في %TEMP%
      try { if (printWinRef && !printWinRef.isDestroyed()) printWinRef.destroy(); } catch (_) {}
      try { if (tmpFileRef) fs.unlinkSync(tmpFileRef); } catch (_) {}
      if (!event.sender.isDestroyed()) event.sender.send('print:error', { error: error.message });
    }
  });

  // 📄 تصدير HTML كملف PDF حقيقي (vector) عبر printToPDF الأصلي بتاع Chromium.
  // البديل (html2canvas) كان بيحوّل الفاتورة لصورة raster وبيقص الهيدر وبيضيّع
  // المسافات بين الكلمات العربية. هنا النص بيطلع سليم وقابل للتحديد وملف أصغر.
  ipcMain.handle('pdf:export-html', async (event, { html, fileName } = {}) => {
    let tmpFile = null;
    let pdfWin = null;
    try {
      if (!html) return { success: false, error: 'لا يوجد محتوى للتصدير' };

      const parentWin = BrowserWindow.fromWebContents(event.sender);
      const saveOpts = {
        title: 'حفظ الفاتورة PDF',
        defaultPath: fileName || 'invoice.pdf',
        filters: [{ name: 'PDF', extensions: ['pdf'] }]
      };
      const { canceled, filePath } = parentWin
        ? await dialog.showSaveDialog(parentWin, saveOpts)
        : await dialog.showSaveDialog(saveOpts);
      if (canceled || !filePath) return { success: false, canceled: true };

      // ملف مؤقت أضمن من data URL (نفس نمط print:silent)
      tmpFile = path.join(app.getPath('temp'), `elos-pdf-${Date.now()}.html`);
      fs.writeFileSync(tmpFile, html, 'utf-8');

      pdfWin = new BrowserWindow({
        show: false,
        width: 900,
        height: 1200,
        webPreferences: { nodeIntegration: false, contextIsolation: true }
      });
      await pdfWin.loadFile(tmpFile);
      // مهلة بسيطة لرسم اللوجو (base64) والخطوط قبل الالتقاط
      await new Promise(r => setTimeout(r, 500));

      const pdfData = await pdfWin.webContents.printToPDF({
        pageSize: 'A4',
        printBackground: true,
        margins: { top: 0.35, bottom: 0.35, left: 0.35, right: 0.35 } // بوصة
      });
      fs.writeFileSync(filePath, pdfData);
      console.log('[PDF] ✅ Exported:', filePath, `(${pdfData.length} bytes)`);
      return { success: true, path: filePath };
    } catch (error) {
      console.error('[PDF] ❌ Export failed:', error);
      return { success: false, error: error.message };
    } finally {
      if (tmpFile) { try { fs.unlinkSync(tmpFile); } catch (e) {} }
      if (pdfWin && !pdfWin.isDestroyed()) pdfWin.close();
    }
  });

  // ═══════════════════════════════════════════════════════════════════
  // 💬 WhatsApp invoice sending (main/whatsapp-service.js)
  // ═══════════════════════════════════════════════════════════════════
  ipcMain.handle('wa:status', () => waService.getStatus());
  ipcMain.handle('wa:start-pairing', async () => { await waService.start(); return waService.getStatus(); });
  ipcMain.handle('wa:logout', async () => { await waService.logout(); return waService.getStatus(); });
  ipcMain.handle('wa:toggle-pause', (event, v) => ({ paused: waService.setPaused(v) }));
  ipcMain.handle('wa:enqueue-invoice', (event, payload) => {
    try { return waService.enqueueInvoice(payload || {}); }
    catch (e) { return { success: false, error: e.message }; }
  });
  ipcMain.handle('wa:queue-list', (event, limit) => waService.queueList(limit || 100));
  ipcMain.handle('wa:log-list', (event, limit) => waService.logList(limit || 100));
  ipcMain.handle('wa:inbound-list', (event, limit) => waService.inboundPendingList(limit || 100));
  ipcMain.handle('wa:queue-retry', (event, id) => waService.queueRetry(id));
  ipcMain.handle('wa:queue-cancel', (event, id) => waService.queueCancel(id));

  ipcMain.handle('print:get-printers', async (event) => {
    try {
      const win = BrowserWindow.fromWebContents(event.sender);
      if (!win || !win.webContents) {
        console.error('[PRINT] No window found for printer query');
        return [];
      }

      let printers = [];

      // Try async first (Electron 33+), fallback to sync
      try {
        printers = await win.webContents.getPrintersAsync();
      } catch (e1) {
        console.log('[PRINT] getPrintersAsync failed, trying getPrinters():', e1.message);
        try {
          printers = win.webContents.getPrinters();
        } catch (e2) {
          console.log('[PRINT] getPrinters() failed, trying app level:', e2.message);
          try {
            printers = await app.getPrinterInfo();
          } catch (e3) {
            console.error('[PRINT] All printer APIs failed:', e3.message);
          }
        }
      }

      console.log('[PRINT] Found', printers.length, 'printers:', printers.map(p => p.name));
      return printers;
    } catch (error) {
      console.error('[PRINT] Error getting printers:', error);
      return [];
    }
  });

  // 🔓 فتح درج الكاش المعدني — أمر ESC/POS خام لطابعة الإيصالات عبر الـspooler
  // (ويندوز بس — التفاصيل في platform.kickCashDrawer)
  ipcMain.handle('drawer:kick', async (event, options = {}) => {
    if (!platform.isWindows()) {
      return { success: false, error: platform.CASH_DRAWER_UNSUPPORTED };
    }
    try {
      let printerName = String(options.deviceName || '').trim();
      if (!printerName) {
        // مفيش طابعة متحددة في الإعدادات → الطابعة الافتراضية
        let printers = [];
        try { printers = await event.sender.getPrintersAsync(); } catch (_) {}
        printerName = printers.find(p => p.isDefault)?.name || printers[0]?.name || '';
      }
      if (!printerName) {
        return { success: false, error: 'مفيش طابعة إيصالات — حدد الطابعة من الإعدادات' };
      }

      // الأمر من إعدادات درج الكاش (الافتراضي = نفس الأمر القديم بالظبط)
      const cmd = resolveCashDrawerBytes(options.command, options.custom);
      if (cmd.error) return { success: false, error: cmd.error, printerName };

      const result = await platform.kickCashDrawer(printerName, { bytes: cmd.bytes });
      console.log('[DRAWER] 🔓 kick →', printerName, '| cmd', options.command || 'both', '|', result.success ? 'OK' : result.error);
      // اسم الطابعة بيرجع عشان الرسالة تقول الأمر راح فين (أشهر سبب إن الدرج مايفتحش:
      // الأمر راح للطابعة الافتراضية ومش هي اللي الدرج متوصّل بيها)
      return { ...result, printerName };
    } catch (error) {
      console.error('[DRAWER] kick error:', error);
      return { success: false, error: error.message };
    }
  });

  // ═══════════════════════════════════════════════════════════════════
  // External links & version
  // ═══════════════════════════════════════════════════════════════════
  ipcMain.on('app:open-external', async (event, url) => {
    try {
      // 🔒 http/https/mailto/tel فقط — من غير الفلتر ده file:// أو UNC كانوا
      // بيشغّلوا برامج محلية، وأي XSS في الرندرر يتحوّل لتنفيذ أوامر على الجهاز
      const proto = new URL(String(url)).protocol;
      if (!['http:', 'https:', 'mailto:', 'tel:'].includes(proto)) {
        console.warn('[MAIN] Blocked open-external with protocol:', proto);
        return;
      }
      await shell.openExternal(url);
      console.log('[MAIN] Opened external URL:', url.substring(0, 50) + '...');
    } catch (error) {
      console.error('[MAIN] Error opening external URL:', error);
    }
  });

  ipcMain.handle('app:get-version', () => {
    return app.getVersion();
  });

  // 🗑️ مسح الذاكرة المؤقتة — كاش Chromium وكاش الكود المترجم.
  // آمن تمامًا على البيانات: `elos.db` مش في userData أصلاً (بارتيشن منفصل)،
  // والجلسة/الترخيص في localStorage مش في الكاش. بيرجّع الحجم قبل وبعد
  // عشان الواجهة تقول كام اتفضّى بدل «تم» مجردة.
  ipcMain.handle('app:clear-cache', async () => {
    try {
      const { session: electronSession } = require('electron');
      const s = electronSession.defaultSession;
      const before = await s.getCacheSize();
      await s.clearCache();
      await s.clearCodeCaches({});
      const after = await s.getCacheSize();
      return { ok: true, before, after, freed: Math.max(0, before - after) };
    } catch (error) {
      console.error('[CACHE] clear failed:', error && error.message);
      return { ok: false, error: (error && error.message) || 'فشل مسح الكاش' };
    }
  });

  // 🔄 فحص التحديثات — يقارن نسخة التطبيق بمانيفست version.json العام
  ipcMain.handle('app:check-update', async () => {
    try {
      const { checkForAppUpdate } = require('./update-checker');
      return await checkForAppUpdate(app.getVersion());
    } catch (error) {
      console.error('[UPDATE] check failed:', error.message);
      return { current: app.getVersion(), updateAvailable: false, forceUpdate: false, offline: true };
    }
  });

  // 📡 Device check-in — يبلّغ السيرفر بالنسخة الشغّالة (عند كل تسجيل دخول)
  ipcMain.handle('app:device-checkin', async () => {
    try {
      if (!licenseManager) return false;
      const lic = licenseManager.getCurrentLicense() || {};

      let companyName = null;
      try {
        const db = getDb && getDb();
        if (db) {
          const row = db.prepare("SELECT value FROM settings WHERE key = 'companyName'").get();
          companyName = row ? row.value : null;
        }
      } catch (e) {}

      // 🌍 دولة المحل للموبايل (العملة/الخانات/كود الموبايل) — renderer/js/country.js.
      //    الـproxy بيكتبها في user_metadata بتاع حساب المحل، والأبلكيشن بيقراها من جلسته.
      let locale = null;
      try {
        const db = getDb && getDb();
        if (db) {
          const _s = (k) => { const r = db.prepare('SELECT value FROM settings WHERE key = ?').get(k); return r ? r.value : null; };
          const ElosCountry = require('../renderer/js/country.js');
          const set = { country: _s('country'), currency: _s('currency') };
          const p = ElosCountry.get(set);
          const sym = ElosCountry.currencySymbol(set);
          const iso = ['EGP', 'SAR', 'AED', 'KWD', 'USD', 'EUR'].find(k => ElosCountry.currencySymbol({ currency: k }) === sym) || p.currencyIso;
          locale = { country: p.code, currency: sym, currencyIso: iso, moneyDecimals: p.moneyDecimals, phoneDial: p.dial };
          // 🧵 نشاط المحل (renderer/js/industry.js) — الأبلكيشن بيغيّر المسميات بيه.
          //    من الترخيص الموقّع بس (إضافة industry:<code>)، وإلا phones.
          try {
            const ElosIndustry = require('../renderer/js/industry.js');
            let addons = [];
            try { const lic = licenseManager && licenseManager.getCurrentLicense(); if (lic && lic.valid && Array.isArray(lic.addons)) addons = lic.addons; } catch (_) {}
            locale.industry = ElosIndustry.resolve(null, addons).code;
          } catch (_) {}
        }
      } catch (e) {}

      const { sendDeviceCheckin } = require('../supabase-sync');
      return await sendDeviceCheckin({
        machineId: licenseManager.getMachineId(),
        companyName,
        licenseType: lic.licenseType || (lic.isTrial ? 'TRIAL' : null),
        isTrial: !!lic.isTrial,
        isLifetime: !!lic.isLifetime,
        expiryDate: lic.expiryDate || null,
        // اسم العميل في الـCRM = اسم الشركة من إعدادات النظام (مش الاسم المضمّن في الترخيص وقت توليده)
        customerName: companyName || lic.customerName || null,
        appVersion: app.getVersion(),
        locale
      });
    } catch (error) {
      console.error('[CHECKIN] failed:', error.message);
      return false;
    }
  });

  // ═══════════════════════════════════════════════════════════════════
  // CLIENT MODE IPC HANDLERS
  // ═══════════════════════════════════════════════════════════════════
  ipcMain.handle('client:save-config', async (event, config) => {
    try {
      const result = saveClientModeConfig(userDataPath, config);
      return { success: result };
    } catch (error) {
      console.error('[CLIENT] Error saving config:', error);
      return { success: false, error: error.message };
    }
  });

  ipcMain.handle('client:get-config', async () => {
    try {
      const config = loadClientModeConfig(userDataPath);
      return { success: true, config };
    } catch (error) {
      return { success: false, error: error.message };
    }
  });

  ipcMain.handle('client:is-client-mode', async () => {
    return isClientMode(userDataPath);
  });

  // مسح وضع العميل → رجوع لمستقل/سيرفر
  ipcMain.handle('client:clear-config', async () => {
    try {
      const result = clearClientModeConfig(userDataPath);
      return { success: result };
    } catch (error) {
      console.error('[CLIENT] Error clearing config:', error);
      return { success: false, error: error.message };
    }
  });

  // ضبط دور الجهاز (standalone | server) — يُحفظ في userData/network-config.json
  ipcMain.handle('network:set-role', async (event, role) => {
    try {
      const result = saveNetworkConfig(userDataPath, { role: role === 'server' ? 'server' : 'standalone' });

      // إعادة ربط فورية: السيرفر بيسمع على loopback في الوضع المستقل، فتغيير
      // الدور لازم ياخد أثره على طول وإلا الجهاز الفرعي مش هيوصل والمستخدم
      // مايعرفش إن المطلوب إعادة تشغيل.
      let rebind = null;
      try {
        const srv = typeof getHttpServer === 'function' ? getHttpServer() : null;
        if (srv && typeof srv.elosRebind === 'function') rebind = srv.elosRebind();
      } catch (e) {
        rebind = { changed: false, error: e.message, requiresRestart: true };
      }

      return { success: result, rebind, requiresRestart: !!(rebind && rebind.requiresRestart) };
    } catch (error) {
      console.error('[NETWORK] Error setting role:', error);
      return { success: false, error: error.message };
    }
  });

  // حالة الشبكة الموحّدة (مصدر الحقيقة الوحيد للعرض)
  ipcMain.handle('network:get-state', async () => {
    try {
      return { success: true, state: getNetworkState(userDataPath) };
    } catch (error) {
      return { success: false, error: error.message };
    }
  });

  // ═══════════════════════════════════════════════════════════════════
  // 🔥 Windows Firewall helper — السبب الأشهر لفشل اتصال الأجهزة الفرعية
  //   فتح منفذ TCP 48572 (وارد) لجدار حماية ويندوز. الفتح يحتاج صلاحية مسؤول (UAC).
  // ═══════════════════════════════════════════════════════════════════
  const FIREWALL_RULE = 'ELOS Accounting';
  const FIREWALL_PORT = 48572;

  // فحص وجود القاعدة (قراءة لا تحتاج صلاحية عادةً)
  ipcMain.handle('network:firewall-status', () => platform.firewallRuleStatus(FIREWALL_RULE, FIREWALL_PORT));

  // فتح المنفذ (يطلب رفع صلاحية عبر UAC) — يضيف قاعدة واردة TCP
  ipcMain.handle('network:open-firewall', () => platform.openFirewallPort(FIREWALL_RULE, FIREWALL_PORT));

  // ═══════════════════════════════════════════════════════════════════
  // Sync handlers
  // ═══════════════════════════════════════════════════════════════════
  ipcMain.handle('sync:trigger', async () => {
    await triggerFullSync(getDb());
    return getSyncStatus();
  });

  ipcMain.handle('sync:status', () => getSyncStatus());

  // ═══════════════════════════════════════════════════════════════════
  // 🧾 P4 — الفاتورة المعلّقة: قناة واحدة 'held:changed' في الاتجاهين
  //   main → renderer: فاتورة اتغيّرت (طلب موبايل اتنفّذ / انتهت / claim رجع) → بادج+صوت في pos.js
  //   renderer → main: {panel:'open'} = لوحة الكاشير اتفتحت → الطابور سخن (markHot)
  //                    أي حاجة تانية = الواجهة غيّرت فاتورة → رفع sync_held_invoices بعد الـ debounce
  // ═══════════════════════════════════════════════════════════════════
  registerHeldChannel({ ipcMain, BrowserWindow });

  // ═══════════════════════════════════════════════════════════════════
  // Backup handlers
  // ═══════════════════════════════════════════════════════════════════
  ipcMain.handle('backup:show-save-dialog', async (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    const timestamp = new Date().toISOString().slice(0, 10);
    const { filePath, canceled } = await dialog.showSaveDialog(win, {
      title: '\u0627\u062e\u062a\u0631 \u0645\u0643\u0627\u0646 \u062d\u0641\u0638 \u0627\u0644\u0646\u0633\u062e\u0629 \u0627\u0644\u0627\u062d\u062a\u064a\u0627\u0637\u064a\u0629',
      defaultPath: `elos_backup_${timestamp}.db`,
      filters: [{ name: '\u0642\u0627\u0639\u062f\u0629 \u0628\u064a\u0627\u0646\u0627\u062a', extensions: ['db'] }],
      buttonLabel: '\u062d\u0641\u0638'
    });
    if (canceled || !filePath) return { canceled: true };
    return { canceled: false, filePath };
  });

  ipcMain.handle('backup:show-restore-dialog', async (event) => {
    if (isClientMode(userDataPath)) {
      return { success: false, error: '\u0648\u0636\u0639 \u0627\u0644\u0639\u0645\u064a\u0644: \u0627\u0644\u0627\u0633\u062a\u0639\u0627\u062f\u0629 \u062a\u062a\u0645 \u0639\u0644\u0649 \u0627\u0644\u062c\u0647\u0627\u0632 \u0627\u0644\u0631\u0626\u064a\u0633\u064a \u0641\u0642\u0637.' };
    }
    const win = BrowserWindow.fromWebContents(event.sender);
    const { filePaths, canceled } = await dialog.showOpenDialog(win, {
      title: '\u0627\u062e\u062a\u0631 \u0645\u0644\u0641 \u0627\u0644\u0646\u0633\u062e\u0629 \u0627\u0644\u0627\u062d\u062a\u064a\u0627\u0637\u064a\u0629 (\u0645\u0644\u0641 .db)',
      filters: [{ name: '\u0642\u0627\u0639\u062f\u0629 \u0628\u064a\u0627\u0646\u0627\u062a', extensions: ['db'] }],
      properties: ['openFile']
    });
    if (canceled || !filePaths || filePaths.length === 0) {
      return { success: false, canceled: true };
    }
    const sourcePath = filePaths[0];
    if (!fs.existsSync(sourcePath)) {
      return { success: false, error: '\u0627\u0644\u0645\u0644\u0641 \u063a\u064a\u0631 \u0645\u0648\u062c\u0648\u062f.' };
    }
    // \u26a0\ufe0f \u062a\u062d\u0642\u0642 \u0625\u0646 \u0627\u0644\u0645\u0644\u0641 \u0627\u0644\u0645\u062e\u062a\u0627\u0631 \u0642\u0627\u0639\u062f\u0629 SQLite \u0641\u0639\u0644\u0627\u064b \u2014 \u0645\u0646 \u063a\u064a\u0631 \u0627\u0644\u0641\u062d\u0635 \u062f\u0647 \u0627\u062e\u062a\u064a\u0627\u0631 \u0645\u0644\u0641 \u063a\u0644\u0637
    // \u0643\u0627\u0646 \u0628\u064a\u062f\u0648\u0633 \u0639\u0644\u0649 \u0642\u0627\u0639\u062f\u0629 \u0627\u0644\u0628\u064a\u0627\u0646\u0627\u062a \u0627\u0644\u062d\u064a\u0629 \u0628\u0645\u0644\u0641 \u0639\u0628\u064a\u0637 \u0648\u0645\u0641\u064a\u0634 \u0631\u062c\u0648\u0639.
    try {
      const fd = fs.openSync(sourcePath, 'r');
      const header = Buffer.alloc(16);
      fs.readSync(fd, header, 0, 16, 0);
      fs.closeSync(fd);
      if (!header.toString('utf8').startsWith('SQLite format 3')) {
        return { success: false, error: '\u0627\u0644\u0645\u0644\u0641 \u0627\u0644\u0645\u062e\u062a\u0627\u0631 \u0645\u0634 \u0645\u0644\u0641 \u0642\u0627\u0639\u062f\u0629 \u0628\u064a\u0627\u0646\u0627\u062a \u0635\u0627\u0644\u062d.' };
      }
    } catch (e) {
      return { success: false, error: e.message || '\u062a\u0639\u0630\u0651\u0631 \u0642\u0631\u0627\u0621\u0629 \u0627\u0644\u0645\u0644\u0641.' };
    }
    const dataPath = getSafeDataPath();
    const restoredMarker = path.join(dataPath, 'elos.db.restored');
    try {
      fs.copyFileSync(sourcePath, restoredMarker);
    } catch (e) {
      return { success: false, error: e.message || '\u0641\u0634\u0644 \u0646\u0633\u062e \u0627\u0644\u0645\u0644\u0641.' };
    }
    // \u26a0\ufe0f \u0644\u0627\u0632\u0645 _forceClose \u0642\u0628\u0644 quit \u2014 \u0645\u0646 \u063a\u064a\u0631\u0647\u0627 \u0647\u0648\u0643 \u062a\u062d\u0630\u064a\u0631 \u0627\u0644\u0633\u0644\u0629 (windows.js) \u0628\u064a\u0639\u0645\u0644
    // preventDefault \u0648\u064a\u0645\u0646\u0639 \u0627\u0644\u062e\u0631\u0648\u062c\u060c \u0648\u0627\u0644\u0645\u0627\u0631\u0643\u0631 \u064a\u0641\u0636\u0644 \u0639\u0644\u0649 \u0627\u0644\u062f\u064a\u0633\u0643 \u0648\u064a\u062f\u0648\u0633 \u0639\u0644\u0649 \u0627\u0644\u0642\u0627\u0639\u062f\u0629
    // \u0627\u0644\u062d\u064a\u0629 \u0641\u064a \u0623\u064a \u062a\u0634\u063a\u064a\u0644 \u062c\u0627\u064a \u0628\u0639\u062f \u0623\u064a\u0627\u0645 \u0645\u0646 \u0634\u063a\u0644 \u062d\u0642\u064a\u0642\u064a.
    const mw = getMainWindow();
    if (mw && !mw.isDestroyed()) mw._forceClose = true;
    app.relaunch();
    app.quit();
    return { success: true };
  });

  // ═══════════════════════════════════════════════════════════════════
  // Secure Auth IPC Handler
  // ═══════════════════════════════════════════════════════════════════
  ipcMain.on('auth:login-attempt', async (event, credentials) => {
    // حارس قبل الـ destructure — payload ناقص كان بيرمي قبل الـ try واللوجن يموت بصمت
    const { username, password } = (credentials && typeof credentials === 'object') ? credentials : {};
    const sender = event.sender;

    try {
      // CLIENT MODE - remote login
      if (isClientMode(userDataPath)) {
        console.log('[Auth] Client mode detected - forwarding login to remote server');
        try {
          const remoteResponse = await remoteLogin(username, password);

          activeSessions.set(remoteResponse.sessionId, {
            userId: remoteResponse.user?.id,
            username: remoteResponse.user?.username || username,
            role: remoteResponse.user?.role,
            permissions: remoteResponse.user?.permissions || null,
            loginTime: Date.now(),
            isRemote: true
          });

          const userData = {
            ...remoteResponse.user,
            sessionId: remoteResponse.sessionId
          };

          sender.send('auth:login-success', {
            sessionId: remoteResponse.sessionId,
            user: remoteResponse.user
          });

          console.log('[Auth] Remote login successful for:', username);

          const lw = getLoginWindow();
          const remoteShowTimer = setTimeout(async () => {
            if (lw && !lw.isDestroyed()) {
              lw.close();
            }
            await checkAndShowSetup(userData);
          }, 500);
          // نفس حماية اللوجن المحلي تحت: قفل سريع للنافذة قبل التايمر → إلغاء
          if (lw && !lw.isDestroyed()) lw.once('closed', () => clearTimeout(remoteShowTimer));

          return;
        } catch (remoteError) {
          console.error('[Auth] Remote login failed:', remoteError.message);
          sender.send('auth:login-error', { error: remoteError.message });
          return;
        }
      }

      // LOCAL/SERVER MODE
      const rateLimitCheck = checkRateLimit(username);
      if (!rateLimitCheck.allowed) {
        sender.send('auth:login-error', { error: rateLimitCheck.message });
        return;
      }

      let db = getDb();
      if (!dbReady() || !db) {
        console.log('[Auth] Waiting for database...');
        let waited = 0;
        while ((!dbReady() || !getDb()) && waited < 5000) {
          await new Promise(resolve => setTimeout(resolve, 100));
          waited += 100;
        }
      }

      db = getDb();
      if (!db) {
        console.error('[Auth] DB not initialized after waiting');
        sender.send('auth:login-error', { error: '\u062c\u0627\u0631\u064a \u062a\u062d\u0645\u064a\u0644 \u0627\u0644\u0646\u0638\u0627\u0645\u060c \u062d\u0627\u0648\u0644 \u0645\u0631\u0629 \u0623\u062e\u0631\u0649' });
        return;
      }

      const user = db.prepare('SELECT * FROM users WHERE username = ? COLLATE NOCASE').get(username);

      if (!user) {
        sender.send('auth:login-error', { error: '\u0627\u0633\u0645 \u0627\u0644\u0645\u0633\u062a\u062e\u062f\u0645 \u0623\u0648 \u0643\u0644\u0645\u0629 \u0627\u0644\u0645\u0631\u0648\u0631 \u063a\u064a\u0631 \u0635\u062d\u064a\u062d\u0629' });
        return;
      }

      if (!user.is_active) {
        sender.send('auth:login-error', { error: '\u0627\u0644\u062d\u0633\u0627\u0628 \u063a\u064a\u0631 \u0646\u0634\u0637' });
        return;
      }

      if (!user.password_hash) {
        console.error('[Auth] password_hash is missing for user:', username);
        sender.send('auth:login-error', { error: '\u062e\u0637\u0623 \u0641\u064a \u0628\u064a\u0627\u0646\u0627\u062a \u0627\u0644\u0645\u0633\u062a\u062e\u062f\u0645' });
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
        sender.send('auth:login-error', { error: '\u0627\u0633\u0645 \u0627\u0644\u0645\u0633\u062a\u062e\u062f\u0645 \u0623\u0648 \u0643\u0644\u0645\u0629 \u0627\u0644\u0645\u0631\u0648\u0631 \u063a\u064a\u0631 \u0635\u062d\u064a\u062d\u0629' });
        return;
      }

      // Success
      clearRateLimit(username);

      const sessionId = crypto.randomBytes(32).toString('hex');
      const perms = getUserPermissions ? getUserPermissions(user.id, user.role) : null;
      const userData = {
        id: user.id,
        username: user.username,
        display_name: user.display_name,
        role: user.role,
        sessionId: sessionId,
        permissions: perms
      };

      activeSessions.set(sessionId, {
        userId: user.id,
        username: user.username,
        role: user.role,
        loginTime: Date.now(),
        permissions: perms
      });

      sender.send('auth:login-success', {
        sessionId: sessionId,
        user: userData
      });

      console.log('[Auth] Login successful for:', username);

      const lw = getLoginWindow();
      const showTimer = setTimeout(async () => {
        if (lw && !lw.isDestroyed()) {
          lw.close();
        }
        await checkAndShowSetup(userData);
      }, 500);
      // لو المستخدم قفل نافذة اللوجن قبل ما التايمر يشتغل (خروج سريع → app.quit)
      // نلغي التايمر بدل ما checkAndShowSetup تحاول تعرض نافذة متدمرة.
      // في المسار الطبيعي close() اللي جوه التايمر بتطلّق 'closed' بعد ما التايمر
      // خلص فعلاً — فالإلغاء وقتها no-op.
      if (lw && !lw.isDestroyed()) lw.once('closed', () => clearTimeout(showTimer));

    } catch (e) {
      console.error('[Auth] Error:', e);
      sender.send('auth:login-error', { error: '\u062d\u062f\u062b \u062e\u0637\u0623 \u0641\u064a \u062a\u0633\u062c\u064a\u0644 \u0627\u0644\u062f\u062e\u0648\u0644' });
    }
  });
}

/** P4 T3 — قناة 'held:changed' (منفصلة عشان تتجرّب من غير electron) */
function registerHeldChannel({ ipcMain, BrowserWindow }) {
  const heldSync = require('./held-sync');
  ipcMain.on('held:changed', (event, info) => {
    try {
      const i = info || {};
      if (i.panel === 'open') {
        require('./mobile-inbox').markHotAll();
        return;
      }
      if (i.panel === 'closed') return;
      heldSync.notifyChanged({ id: i.id != null ? i.id : null, number: i.number || null, kind: i.kind || null, source: 'desktop', reason: i.reason || 'ui' });
    } catch (e) { console.warn('[HELD] held:changed IPC:', e && e.message); }
  });
  return heldSync.onChanged((info) => {
    try {
      const payload = {
        id: info && info.id != null ? info.id : null, number: (info && info.number) || null,
        kind: (info && info.kind) || null, source: (info && info.source) || null,
        seller: (info && info.seller) || null, reason: (info && info.reason) || null,
      };
      for (const w of BrowserWindow.getAllWindows()) {
        if (w && !w.isDestroyed() && w.webContents && !w.webContents.isDestroyed()) w.webContents.send('held:changed', payload);
      }
    } catch (e) { console.warn('[HELD] held:changed broadcast:', e && e.message); }
  });
}

module.exports = { registerAll, registerHeldChannel };

