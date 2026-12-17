'use strict';

/**
 * الطباعة الصامتة وقائمة الطابعات — تنفيذ `printBridge` (المرحلة A).
 *
 * الريندرر المُستضاف ينادي الجسر أصلًا بشكل صحيح؛ الناقص كان هنا وفي
 * الـpreload: `getPrinters` كانت ترجع `[]` بالبناء، و`printSilent`
 * ترمي وسيطها. هذا الملف يخدم القناتين في العملية الرئيسية بنفس
 * سلوك المرجع 4.3.1 (`main/ipc-handlers.js` print:silent /
 * print:get-printers) مع ثلاثة فروق مقصودة:
 *
 *   1. لا فرع «اطبع نافذة المرسِل» عند غياب `htmlContent` — لا نداء
 *      في الريندرر يستعمله (9/9 ترسل HTML)، وكان ينشر خيارات المنادي
 *      فوق خيارات الطباعة (`...options`) فيسمح بتجاوز `silent`.
 *      هنا: غياب المحتوى خطأ صريح يصل بـ`print:error`، ولا نافذة
 *      تُفتح ولا ملف مؤقت يُكتب.
 *   2. لا بدائل قديمة لقائمة الطابعات (`webContents.getPrinters()` /
 *      `app.getPrinterInfo()`) — واجهات ميتة على Electron المثبّت
 *      (45.7.0). `getPrintersAsync()` وحده.
 *   3. اسم الملف المؤقت فريد (`pid + randomUUID`) لا `Date.now()` —
 *      طباعتان في نفس المللي ثانية لا تتصادمان.
 *
 * عقد الخطأ الصادق: `printSilent` إطلاق ونسيان كما عندهم (الريندرر
 * لا ينتظر ويُعلن «أُرسلت» فورًا — سلوك مورّد لا نغيّره)، لكن main
 * لا يسجّل نجاحًا قبل أن يقول كولباك Electron `success === true`،
 * وكل فشل (تحقق، تحميل، درايفر، استثناء، مهلة) يُسجَّل هنا ويُرسَل
 * `print:error {error}` إلى المرسِل. اسم طابعة مجهول/مُعاد تسميته
 * يمرّ كما هو إلى الدرايفر ويفشل بصوت — لا استبدال صامت بالافتراضية،
 * فإيصال على طابعة خاطئة بصمت أسوأ من رسالة خطأ. إلغاء المستخدم
 * لديالوج الطباعة ليس خطأ.
 *
 * الملف منفصل وقابل للاختبار بلا Electron — نفس نمط `ipc.js`:
 * كل شيء Electron يُحقن (`ipcMain`، `BrowserWindow`، `app`)،
 * والدالتان النقيّتان (`normalizePrintOptions`، `resolvePageSize`)
 * تُختبران مباشرة.
 */

const fsDefault = require('fs');
const path = require('path');
const { randomUUID } = require('crypto');
const { drawerCommandBytes } = require('./receipt');

const PRINT_CHANNELS = Object.freeze({
  silent: 'print:silent',
  getPrinters: 'print:get-printers',
  error: 'print:error',
  // اسما preload الموحّدة + اسما exec-lan مرادفان لنفس المعالجين —
  // لا معالجين متنافسين ولا قناة ميتة من أي مسار.
  pdf: 'print:pdf',
  drawer: 'print:drawer',
  openCashDrawer: 'print:open-cash-drawer',
  exportPdf: 'print:export-pdf',
});

/** سقف سخي لمحتوى HTML — إيصال بشعار مضمّن لا يقترب منه؛ حارس ضد اللامعقول فقط. */
const MAX_HTML_CHARS = 32 * 1024 * 1024;
/** سقف سخي لأبعاد صفحة بالميكرون (100 متر) — حارس ضد اللامعقول فقط. */
const MAX_PAGE_MICRONS = 100 * 1000 * 1000;
const MAX_DEVICE_NAME_CHARS = 1024;

/** ارتفاع ورق الرول بالميكرون — يطابق فورمة الدرايفر؛ ارتفاع مخصوص عند 80مم يطبع فارغًا (POS-80، مقيس عند المرجع). */
const ROLL_HEIGHT_MICRONS = 3276000;
/** مهلة استقرار المحتوى بعد التحميل قبل الطباعة — قيمة المرجع التجريبية. */
const DEFAULT_SETTLE_MS = 800;
/** تأخير التنظيف بعد كولباك الطباعة — قيمة المرجع. */
const DEFAULT_CLEANUP_DELAY_MS = 1000;
/**
 * حارس مهلة للطباعة الصامتة وحدها: لو لم ينادِ الدرايفر الكولباك
 * أبدًا لا تبقى نافذة مخفية وملف مؤقت للأبد، ويصل خطأ صريح.
 * طباعة الديالوج بلا حارس — المستخدم قد يأخذ دقائق مشروعة.
 */
const DEFAULT_WATCHDOG_MS = 180 * 1000;

/** خطأ تحقق مسمّى — كوده ثابت ورسالته تصل المستخدم كما هي في `print:error`. */
class PrintOptionsError extends Error {
  constructor(message) {
    super(message);
    this.name = 'PrintOptionsError';
    this.code = 'E_PRINT_OPTIONS';
  }
}

function reject(message) {
  throw new PrintOptionsError(message);
}

function normalizeBoolean(value, field) {
  if (value === undefined || value === null) return false;
  if (typeof value !== 'boolean') reject(`خيار الطباعة ${field} يجب أن يكون true أو false`);
  return value;
}

function normalizePageSize(value) {
  if (value === undefined || value === null) return undefined;
  if (value === 'A4') return 'A4';
  if (typeof value === 'object' && !Array.isArray(value)) {
    const width = Math.round(Number(value.width));
    const height = Math.round(Number(value.height));
    if (!Number.isFinite(width) || !Number.isFinite(height)
      || width <= 0 || height <= 0
      || width > MAX_PAGE_MICRONS || height > MAX_PAGE_MICRONS) {
      reject('أبعاد الصفحة يجب أن تكون أرقامًا موجبة بالميكرون');
    }
    return { width, height };
  }
  reject('حجم الصفحة غير مدعوم — A4 أو {width, height} بالميكرون');
  return undefined; // لا يُبلَغ
}

/**
 * تحقق وتطبيع خيارات `printSilent` كما يرسلها الريندرر فعلًا:
 * `htmlContent` دائمًا، و`deviceName` اختياري (غيابه = الافتراضية
 * باختيار الريندرر الصريح)، و`paperWidth` ‏'58'|'80'، و`pageSize`
 * ‏'A4' أو أبعاد ملصق بالميكرون، و`showDialog`/`autoCut` منطقيان.
 * أي شيء آخر يُرفض بخطأ مسمّى. المفاتيح الغريبة تُتجاهل — لا تُنشر
 * أبدًا فوق خيارات Electron.
 *
 * @param {object} options
 * @returns {{htmlContent: string, deviceName: (string|undefined),
 *   paperWidth: string, pageSize: (string|object|undefined),
 *   showDialog: boolean, autoCut: boolean}}
 */
function normalizePrintOptions(options) {
  if (!options || typeof options !== 'object' || Array.isArray(options)) {
    reject('لا يوجد محتوى للطباعة');
  }

  const htmlContent = options.htmlContent;
  if (typeof htmlContent !== 'string' || htmlContent.trim() === '') {
    reject('لا يوجد محتوى للطباعة');
  }
  if (htmlContent.length > MAX_HTML_CHARS) {
    reject('محتوى الطباعة أكبر من الحد المسموح');
  }

  let deviceName;
  if (options.deviceName !== undefined && options.deviceName !== null
    && options.deviceName !== '') {
    if (typeof options.deviceName !== 'string') {
      reject('اسم الطابعة يجب أن يكون نصًّا');
    }
    deviceName = options.deviceName.trim();
    if (deviceName === '') deviceName = undefined;
    else if (deviceName.length > MAX_DEVICE_NAME_CHARS) reject('اسم الطابعة طويل جدًّا');
  }

  let paperWidth = '80';
  if (options.paperWidth !== undefined && options.paperWidth !== null
    && options.paperWidth !== '') {
    const pw = String(options.paperWidth).trim();
    if (pw !== '58' && pw !== '80') reject('عرض الورق يجب أن يكون 58 أو 80');
    paperWidth = pw;
  }

  // نسخ وإعادة محاولة صريحة فقط: الافتراضي نسخة بلا إعادة — إعادة
  // تلقائية بعد فشل غامض قد تطبع إيصالين، فالقرار للمنادي وحده.
  let copies = 1;
  if (options.copies !== undefined && options.copies !== null) {
    copies = Number(options.copies);
    if (!Number.isInteger(copies) || copies < 1 || copies > 5) {
      reject('عدد النسخ يجب أن يكون عددًا صحيحًا من 1 لـ5');
    }
  }
  let retries = 0;
  if (options.retries !== undefined && options.retries !== null) {
    retries = Number(options.retries);
    if (!Number.isInteger(retries) || retries < 0 || retries > 2) {
      reject('عدد إعادات المحاولة يجب أن يكون من 0 لـ2');
    }
  }

  return {
    htmlContent,
    deviceName,
    paperWidth,
    pageSize: normalizePageSize(options.pageSize),
    showDialog: normalizeBoolean(options.showDialog, 'showDialog'),
    autoCut: normalizeBoolean(options.autoCut, 'autoCut'),
    copies,
    retries,
  };
}

/**
 * حسم حجم الصفحة بترتيب المرجع: الصريح يفوز؛ ثم `autoCut` بارتفاع
 * على قد المحتوى (عرض منطقي 72/48مم هو ما يجعل الدرايفر يقبل
 * ارتفاعًا مخصوصًا فيُقصّ الورق بعد آخر سطر)؛ ثم رول بارتفاع
 * فورمة الدرايفر. قياس ≤50px يعني صفحة لم تُرسَم بعد — نرجع للرول
 * بدل إيصال مبتور.
 *
 * @param {object} normalized ناتج `normalizePrintOptions`
 * @param {(number|Function)} [measureContentPx] ارتفاع المحتوى بالبكسل،
 *   أو دالة ترجعه (رميها = قياس فاشل = رول)
 * @returns {(string|{width: number, height: number})}
 */
function resolvePageSize(normalized, measureContentPx) {
  if (normalized.pageSize !== undefined) {
    return typeof normalized.pageSize === 'object'
      ? { width: normalized.pageSize.width, height: normalized.pageSize.height }
      : normalized.pageSize;
  }

  const is58 = normalized.paperWidth === '58';
  if (normalized.autoCut) {
    let contentPx;
    try {
      contentPx = typeof measureContentPx === 'function'
        ? measureContentPx()
        : measureContentPx;
    } catch (_err) {
      contentPx = undefined;
    }
    if (Number.isFinite(contentPx) && contentPx > 50) {
      return {
        width: is58 ? 48000 : 72000,
        // px → ميكرون على 96dpi + هامش 5مم تحت، وحد أدنى 40مم (صيغة المرجع)
        height: Math.max(40000, Math.ceil(contentPx * 264.5833) + 5000),
      };
    }
  }

  return { width: is58 ? 58000 : 80000, height: ROLL_HEIGHT_MICRONS };
}

function makeLog(log) {
  if (typeof log === 'function') {
    return { info: log, warn: log, error: log };
  }
  const target = log || console;
  return {
    info: (...args) => (target.log || console.log).apply(target, args),
    warn: (...args) => (target.warn || target.log || console.warn).apply(target, args),
    error: (...args) => (target.error || target.log || console.error).apply(target, args),
  };
}

const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

/**
 * تسجيل قناتي الطباعة. كل اعتماديات Electron محقونة للاختبار.
 *
 * @param {object} deps
 * @param {{handle: Function, on: Function}} deps.ipcMain
 * @param {Function} deps.BrowserWindow منشئ النافذة المخفية، وله `fromWebContents`
 * @param {{getPath: Function}} deps.app
 * @param {object|Function} [deps.log] ‏console أو شبيهه
 * @param {object} [deps.fs] بديل اختبار لنظام الملفات
 * @param {number} [deps.settleMs] مهلة الاستقرار بعد التحميل
 * @param {number} [deps.cleanupDelayMs] تأخير التنظيف بعد الكولباك
 * @param {number} [deps.watchdogMs] حارس مهلة الطباعة الصامتة (0 = معطّل)
 */
function registerPrintIpc(deps) {
  const {
    ipcMain,
    BrowserWindow,
    app,
    dialog = null,
    rawPrint = null,
    fs = fsDefault,
    settleMs = DEFAULT_SETTLE_MS,
    cleanupDelayMs = DEFAULT_CLEANUP_DELAY_MS,
    watchdogMs = DEFAULT_WATCHDOG_MS,
  } = deps || {};
  if (!ipcMain || typeof ipcMain.handle !== 'function' || typeof ipcMain.on !== 'function') {
    throw new TypeError('registerPrintIpc: ipcMain with handle/on is required');
  }
  if (typeof BrowserWindow !== 'function') {
    throw new TypeError('registerPrintIpc: BrowserWindow constructor is required');
  }
  if (!app || typeof app.getPath !== 'function') {
    throw new TypeError('registerPrintIpc: app.getPath is required');
  }
  const log = makeLog(deps.log);

  // ── قائمة الطابعات ───────────────────────────────────────────────
  // الفشل يرجع [] + سجلّ في main (تكافؤ المرجع): [] تُظهر واجهة
  // الإدخال اليدوي وتسمح بالرجوع للقائمة المخزّنة، بينما الرفض
  // يتجاوز الرجوع للمخزّنة في قائمتي A4 والدرج. [] لا تُميَّز في
  // الواجهة عن «لا طابعات مثبّتة» — مقايضة موثّقة، والسجلّ يميّز.
  // ترجع كائنات PrinterInfo الخام كما هي: الريندرر يخزّنها كلها.
  ipcMain.handle(PRINT_CHANNELS.getPrinters, async (event) => {
    try {
      const win = BrowserWindow.fromWebContents(event && event.sender);
      if (!win || (typeof win.isDestroyed === 'function' && win.isDestroyed())
        || !win.webContents) {
        log.error('[PRINT] No window found for printer query');
        return [];
      }
      const printers = await win.webContents.getPrintersAsync();
      if (!Array.isArray(printers)) {
        log.error('[PRINT] getPrintersAsync returned a non-array');
        return [];
      }
      log.info('[PRINT] Found', printers.length, 'printers:',
        printers.map((p) => p && p.name).filter(Boolean));
      return printers;
    } catch (err) {
      log.error('[PRINT] Error getting printers:', err && err.message ? err.message : err);
      return [];
    }
  });

  // ── الطباعة الصامتة ──────────────────────────────────────────────
  // يرجع {dispatched, done}: dispatched عند تسليم المهمة للدرايفر
  // (عقد الإطلاق والنسيان للريندرر)، وdone عند كولباك النتيجة
  // (تحتاجه النسخ/الإعادة للتسلسل بلا تداخل). onResult اختياري
  // (exec-lan: درج عبر الطباعة الصامتة يحتاج النتيجة التفصيلية).
  function handlePrintSilent(event, options, onResult) {
    let resolveDispatched; let resolveDone;
    const dispatched = new Promise((r) => { resolveDispatched = r; });
    const done = new Promise((r) => { resolveDone = r; });
    handlePrintJob(event, options, (ok) => { resolveDispatched(ok); resolveDone(ok); },
      () => resolveDispatched(true), onResult);
    return { dispatched, done };
  }
  async function handlePrintJob(event, options, resolveJob, onDispatch, onResult) {
    const sender = event && event.sender;
    let printWin = null;
    let tmpFile = null;
    let settled = false;
    let cleaned = false;
    let watchdog = null;

    const sendError = (message) => {
      const error = String(message || 'فشلت الطباعة');
      log.error('[PRINT] ❌ Print failed:', error);
      try {
        if (sender && typeof sender.send === 'function'
          && !(typeof sender.isDestroyed === 'function' && sender.isDestroyed())) {
          sender.send(PRINT_CHANNELS.error, { error });
        }
      } catch (err) {
        log.error('[PRINT] Could not deliver print:error:', err && err.message ? err.message : err);
      }
    };

    const cleanup = (force) => {
      if (cleaned) return;
      cleaned = true;
      if (watchdog) { clearTimeout(watchdog); watchdog = null; }
      if (tmpFile) {
        try { fs.unlinkSync(tmpFile); } catch (_err) { /* ذهب أصلًا */ }
        tmpFile = null;
      }
      if (printWin) {
        try {
          if (!(typeof printWin.isDestroyed === 'function' && printWin.isDestroyed())) {
            if (force && typeof printWin.destroy === 'function') printWin.destroy();
            else printWin.close();
          }
        } catch (_err) { /* نافذة ذهبت */ }
        printWin = null;
      }
    };

    try {
      // التحقق أولًا: خيارات فاسدة لا تفتح نافذة ولا تكتب ملفًا.
      const normalized = normalizePrintOptions(options);

      // حارس المهلة يغطي المهمة الصامتة كلها (تحميل + طباعة) من هنا.
      if (!normalized.showDialog && watchdogMs > 0) {
        watchdog = setTimeout(() => {
          if (settled) { resolveJob(false); return; }
          settled = true;
          sendError(`انتهت مهلة الطباعة (${Math.round(watchdogMs / 1000)} ثانية) دون رد من الطابعة`);
          cleanup(true);
          resolveJob(false);
        }, watchdogMs);
        if (typeof watchdog.unref === 'function') watchdog.unref();
      }

      tmpFile = path.join(
        app.getPath('temp'),
        `elos-print-${process.pid}-${randomUUID()}.html`,
      );
      // CSP: إيصال فيه اسم عميل/منتج — لا صور/سكربتات خارجية ولا ملفات محلية.
      const csp = '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'; img-src data:; font-src data:">';
      fs.writeFileSync(tmpFile, csp + normalized.htmlContent, 'utf-8');
      log.info('[PRINT] Temp file written:', tmpFile, 'size:', normalized.htmlContent.length);

      // نافذة مخفية بلا preload وبلا nodeIntegration — مستند الطباعة
      // HTML من الريندرر، لا يحتاج أي جسر ولا يجب أن يملكه.
      printWin = new BrowserWindow({
        show: false,
        width: 800,
        height: 800,
        webPreferences: {
          nodeIntegration: false,
          contextIsolation: true,
          sandbox: true,
        },
      });
      const wc = printWin.webContents;
      if (wc && typeof wc.setWindowOpenHandler === 'function') {
        wc.setWindowOpenHandler(() => ({ action: 'deny' }));
      }
      if (wc && typeof wc.on === 'function') {
        wc.on('will-navigate', (e) => { e.preventDefault(); });
        wc.on('will-attach-webview', (e) => { e.preventDefault(); });
      }

      await printWin.loadFile(tmpFile);
      if (settled) { resolveJob(false); return; } // حارس المهلة أبلغ ونظّف أثناء التحميل
      await sleep(settleMs);
      if (settled) { resolveJob(false); return; }

      let contentPx;
      if (normalized.pageSize === undefined && normalized.autoCut) {
        try {
          contentPx = await wc.executeJavaScript(
            'document.body ? Math.max(document.body.scrollHeight, document.body.offsetHeight) : 0',
            true,
          );
        } catch (err) {
          log.warn('[PRINT] autoCut measure failed, falling back to roll page:',
            err && err.message ? err.message : err);
          contentPx = undefined;
        }
      }
      if (settled) { resolveJob(false); return; }
      const pageSize = resolvePageSize(normalized, contentPx);

      // خيارات Electron تُبنى صراحة هنا — لا نشر لخيارات المنادي.
      // deviceName الغائب يبقى غائبًا (الافتراضية)، والحاضر يمرّ كما
      // هو: المجهول يفشل عند الدرايفر ويصل خطؤه، لا يُستبدل بصمت.
      const printOptions = {
        silent: !normalized.showDialog,
        printBackground: true,
        margins: { marginType: 'none', top: 0, bottom: 0, left: 0, right: 0 },
        pageSize,
        ...(normalized.deviceName ? { deviceName: normalized.deviceName } : {}),
      };
      log.info('[PRINT] 🖨️', normalized.showDialog ? 'Dialog print' : 'Silent print',
        'to:', normalized.deviceName || 'default',
        '| paper:', `${normalized.paperWidth}mm`,
        '| pageSize:', JSON.stringify(pageSize));

      if (settled) { resolveJob(false); return; }
      onDispatch();
      wc.print(printOptions, (success, errorType) => {
        if (settled) { resolveJob(false); return; } // كولباك متأخر بعد حارس المهلة — نُظّف وأُبلغ أصلًا
        settled = true;
        if (typeof onResult === 'function') onResult({ success, errorType });
        if (watchdog) { clearTimeout(watchdog); watchdog = null; }
        if (success) {
          log.info('[PRINT] ✅ Print job sent successfully');
          resolveJob(true);
        } else if (/cancel/i.test(String(errorType || ''))) {
          log.info('[PRINT] Print cancelled by user');
          resolveJob(true); // إلغاء المستخدم ليس فشلًا يُعاد
        } else {
          sendError(errorType || 'فشلت الطباعة');
          resolveJob(false);
        }
        const timer = setTimeout(() => cleanup(false), cleanupDelayMs);
        if (typeof timer.unref === 'function') timer.unref();
      });
    } catch (err) {
      if (!settled) {
        settled = true;
        if (typeof onResult === 'function') onResult({ success: false, errorType: err && err.message });
        cleanup(true);
        sendError(err && err.message ? err.message : err);
      } else {
        cleanup(true);
      }
      resolveJob(false);
    }
  }

  // النسخ/الإعادة متسلسلة داخل المهمة: نسخة لا تبدأ قبل كولباك
  // سابقتها. مهام مستقلة تتوازى كما قبل (السبولر يرتّبها).
  function enqueuePrint(event, options) {
    let copies = 1; let retries = 0;
    try {
      const n = normalizePrintOptions(options);
      copies = n.copies; retries = n.retries;
    } catch (_e) { /* handlePrintSilent يبلّغ الخطأ مرة واحدة */ }
    const first = handlePrintSilent(event, options);
    if (copies > 1 || retries > 0) {
      (async () => {
        let ok = await first.done;
        let attempt = 0;
        while (!ok && attempt < retries) {
          attempt++;
          log.warn('[PRINT] retry', attempt, 'of', retries);
          ok = await handlePrintSilent(event, options).done;
        }
        for (let copy = 1; copy < copies; copy++) {
          ok = await handlePrintSilent(event, options).done;
          attempt = 0;
          while (!ok && attempt < retries) {
            attempt++;
            log.warn('[PRINT] retry', attempt, 'of', retries);
            ok = await handlePrintSilent(event, options).done;
          }
        }
      })().catch((e) => log.error('[PRINT] copies/retry failed:', e && e.message));
    }
    return first.dispatched;
  }
  ipcMain.on(PRINT_CHANNELS.silent, enqueuePrint);

  // ── تصدير PDF (طابعة افتراضية حقيقية عبر printToPDF) ──
  const handleExportPdf = async (event, options) => {
    try {
      const html = options && (options.html || options.htmlContent);
      if (typeof html !== 'string' || !html.trim()) return { success: false, error: 'لا يوجد محتوى للتصدير' };
      if (html.length > MAX_HTML_CHARS) return { success: false, error: 'محتوى التصدير أكبر من الحد المسموح' };
      let fileName = String((options && options.fileName) || 'temo.pdf')
        .replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').slice(0, 120);
      if (!/\.pdf$/i.test(fileName)) fileName += '.pdf';
      let target = options && options.outputPath ? String(options.outputPath) : null;
      if (!target) {
        if (!dialog || typeof dialog.showSaveDialog !== 'function') {
          return { success: false, error: 'نافذة الحفظ غير متاحة' };
        }
        const win = BrowserWindow.fromWebContents(event && event.sender);
        const picked = await dialog.showSaveDialog(win || undefined, {
          defaultPath: path.join(app.getPath('documents'), fileName),
          filters: [{ name: 'PDF', extensions: ['pdf'] }],
        });
        if (!picked || picked.canceled || !picked.filePath) return { canceled: true };
        target = picked.filePath;
      }
      const tmpFile = path.join(app.getPath('temp'), `elos-pdf-${process.pid}-${randomUUID()}.html`);
      const csp = '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'; img-src data:; font-src data:">';
      fs.writeFileSync(tmpFile, csp + html, 'utf-8');
      const pdfWin = new BrowserWindow({ show: false, width: 800, height: 1000,
        webPreferences: { nodeIntegration: false, contextIsolation: true, sandbox: true } });
      try {
        await pdfWin.loadFile(tmpFile);
        await sleep(settleMs);
        const paperWidth = String((options && options.paperWidth) || '');
        // pageSize في printToPDF بالبوصة (خلافًا لـprint بالميكرون):
        // عرض الورق الفعلي وارتفاع A4 كحد عملي بدل رول الدرايفر.
        const pageSize = paperWidth === '58' || paperWidth === '80'
          ? { width: Number(paperWidth) / 25.4, height: 297 / 25.4 }
          : 'A4';
        // هوامش printToPDF بالبوصة وبلا marginType (خلافًا لـprint).
        const buf = await pdfWin.webContents.printToPDF({
          printBackground: true, pageSize,
          margins: { top: 0, bottom: 0, left: 0, right: 0 },
        });
        if (!Buffer.isBuffer(buf) || buf.length < 5 || buf.slice(0, 4).toString() !== '%PDF') {
          return { success: false, error: 'لم يتولّد ملف PDF صالح' };
        }
        fs.writeFileSync(target, buf);
        log.info('[PRINT] PDF written:', target, buf.length, 'bytes');
        return { success: true, path: target, bytes: buf.length };
      } finally {
        try { if (!pdfWin.isDestroyed()) pdfWin.close(); } catch (_e) {}
        try { fs.unlinkSync(tmpFile); } catch (_e) {}
      }
    } catch (err) {
      log.error('[PRINT] PDF export failed:', err && err.message ? err.message : err);
      return { success: false, error: String((err && err.message) || err) };
    }
  };
  ipcMain.handle(PRINT_CHANNELS.pdf, handleExportPdf);
  ipcMain.handle(PRINT_CHANNELS.exportPdf, handleExportPdf);


  // بديل exec-lan للدرج بلا مُرسل خام: البايتات تُطبع صامتًا على
  // طابعة الإيصالات؛ نجاح الكولباك يعني «وصل الأمر للدرايفر» لا
  // «فتح الدرج» — الدرج الفعلي يعتمد على توصيله بالطابعة.
  function handleDrawerViaSilent(event, options = {}) {
    let bytes;
    try {
      bytes = drawerCommandBytes(options.command || 'both', options.custom || '');
    } catch (err) {
      return Promise.resolve({ success: false, error: err.message });
    }
    const deviceName = typeof options.deviceName === 'string' && options.deviceName.trim()
      ? options.deviceName.trim() : undefined;
    const html = '<pre style="font-family:monospace;font-size:1px;margin:0">'
      + bytes.toString('latin1').replace(/&/g, '&amp;').replace(/</g, '&lt;')
      + '</pre>';
    return new Promise((resolve) => {
      let settled = false;
      const done = (value) => { if (!settled) { settled = true; resolve(value); } };
      const timer = setTimeout(
        () => done({ success: false, error: 'انتهت مهلة أمر الدرج دون رد من الطابعة', printerName: deviceName || null }),
        15000,
      );
      if (timer.unref) timer.unref();
      const sender = event && event.sender;
      const fakeSender = {
        send: (channel, payload) => {
          if (channel === PRINT_CHANNELS.error) {
            clearTimeout(timer);
            done({ success: false, error: payload.error, printerName: deviceName || null });
          }
          if (sender && typeof sender.send === 'function') {
            try { sender.send(channel, payload); } catch (_e) { /* مغلقة */ }
          }
        },
        isDestroyed: () => false,
      };
      const job = handlePrintSilent({ sender: fakeSender }, {
        htmlContent: html, deviceName, paperWidth: '80',
      }, (result) => {
        clearTimeout(timer);
        done(result.success
          ? { success: true, printerName: deviceName || null }
          : { success: false, error: result.errorType || 'تعذّر فتح الدرج', printerName: deviceName || null });
      });
      job.done.then((ok) => {
        // مسارات لا تنادي onResult (مهلة/تحقق) لا تترك الدرج معلّقًا.
        clearTimeout(timer);
        if (!ok) done({ success: false, error: 'تعذّر فتح الدرج', printerName: deviceName || null });
      });
    });
  }

  // ── درج الكاش: بايتات ESC/POS خام لطابعة الإيصالات ──
  // Electron لا يملك RAW spooling؛ المُرسل يُحقن (main يبنيه حسب
  // النظام). بلا مُرسل الرد فشل صريح — لا نجاح مُلفَّق.
  const handleDrawerRaw = async (_event, options) => {
    const deviceName = options && options.deviceName ? String(options.deviceName).trim() : '';
    try {
      const bytes = drawerCommandBytes(options && options.command, options && options.custom);
      if (typeof rawPrint !== 'function') {
        return { success: false, printerName: deviceName || null,
          error: 'إرسال الأوامر الخام للطابعة غير متاح على هذا الجهاز' };
      }
      const res = await rawPrint({ deviceName: deviceName || undefined, bytes });
      if (res && res.success) return { success: true, printerName: deviceName || res.printerName || null };
      return { success: false, printerName: deviceName || null,
        error: String((res && res.error) || 'تعذّر إرسال أمر الدرج') };
    } catch (err) {
      return { success: false, printerName: deviceName || null,
        error: String((err && err.message) || err) };
    }
  };
  ipcMain.handle(PRINT_CHANNELS.drawer, handleDrawerRaw);
  // مرادف exec-lan: خام إن توفّر المُرسل (main يمرّره دائمًا)، وإلا
  // بديل LAN الأصلي — بايتات الدرج عبر الطباعة الصامتة نفسها.
  ipcMain.handle(PRINT_CHANNELS.openCashDrawer, async (event, options = {}) => {
    if (typeof rawPrint === 'function') return handleDrawerRaw(event, options);
    return handleDrawerViaSilent(event, options || {});
  });
}

/**
 * مُرسل خام افتراضي لدرج الكاش. لينكس: CUPS `lp -o raw`.
 * ويندوز: winspool RAW عبر PowerShell (اسم الطابعة والملف عبر بيئة
 * العملية لا داخل نص السكربت — لا حقن). execFile يُحقن للاختبار.
 * النجاح يعني أن السبولر قبل البايتات — فتح الدرج فيزيائيًا يعتمد
 * على توصيله بالطابعة، ولا يُدّعى أكثر من ذلك.
 */
function createRawPrint(deps = {}) {
  const execFile = deps.execFile || require('child_process').execFile;
  const platform = deps.platform || process.platform;
  const fs = deps.fs || fsDefault;
  const tmpDir = deps.tmpDir || require('os').tmpdir();
  return function rawPrint({ deviceName, bytes }) {
    return new Promise((resolve) => {
      const done = (err, stdout, stderr) => resolve(err
        ? { success: false, error: err.code === 'ENOENT'
            ? 'أداة الطباعة الخام (lp) غير مثبّتة على هذا الجهاز'
            : String((stderr || err.message || err)).trim().slice(0, 200) }
        : { success: true, printerName: deviceName || null });
      try {
        if (platform === 'linux' || platform === 'darwin') {
          const args = [...(deviceName ? ['-d', deviceName] : []), '-o', 'raw'];
          const child = execFile('lp', args, { timeout: 15000 }, done);
          if (child && child.stdin) { child.stdin.end(bytes); }
          return;
        }
        if (platform === 'win32') {
          if (!deviceName) {
            resolve({ success: false, error: 'اختر طابعة الإيصالات من الإعدادات أولًا' });
            return;
          }
          const tmpFile = path.join(tmpDir, `elos-drawer-${process.pid}-${randomUUID()}.bin`);
          fs.writeFileSync(tmpFile, bytes);
          const script = [
            'Add-Type -TypeDefinition @"',
            'using System;using System.Runtime.InteropServices;',
            'public class RawPrint{',
            '[DllImport("winspool.drv",CharSet=CharSet.Unicode)]public static extern bool OpenPrinter(string n,out IntPtr h,IntPtr d);',
            '[DllImport("winspool.drv")]public static extern bool ClosePrinter(IntPtr h);',
            '[StructLayout(LayoutKind.Sequential,CharSet=CharSet.Unicode)]public struct DOC{public string n;public string o;public string t;}',
            '[DllImport("winspool.drv",CharSet=CharSet.Unicode)]public static extern int StartDocPrinter(IntPtr h,int l,ref DOC d);',
            '[DllImport("winspool.drv")]public static extern bool EndDocPrinter(IntPtr h);',
            '[DllImport("winspool.drv")]public static extern bool StartPagePrinter(IntPtr h);',
            '[DllImport("winspool.drv")]public static extern bool EndPagePrinter(IntPtr h);',
            '[DllImport("winspool.drv")]public static extern bool WritePrinter(IntPtr h,byte[] b,int c,out int w);}',
            '"@',
            '$h=[IntPtr]::Zero',
            'if(-not [RawPrint]::OpenPrinter($env:TELO_PRINTER,[ref]$h,[IntPtr]::Zero)){throw "OpenPrinter failed"}',
            'try{$doc=New-Object RawPrint+DOC;$doc.n="TemoDrawer";$doc.t="RAW"',
            'if([RawPrint]::StartDocPrinter($h,1,[ref]$doc) -eq 0){throw "StartDocPrinter failed"}',
            '[void][RawPrint]::StartPagePrinter($h)',
            '$bytes=[IO.File]::ReadAllBytes($env:TELO_BYTES);$w=0',
            'if(-not [RawPrint]::WritePrinter($h,$bytes,$bytes.Length,[ref]$w)){throw "WritePrinter failed"}',
            '[void][RawPrint]::EndPagePrinter($h);[void][RawPrint]::EndDocPrinter($h)}',
            'finally{[void][RawPrint]::ClosePrinter($h)}',
          ].join('\n');
          execFile('powershell.exe',
            ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script],
            { timeout: 20000, env: { ...process.env, TELO_PRINTER: deviceName, TELO_BYTES: tmpFile } },
            (err, stdout, stderr) => {
              try { fs.unlinkSync(tmpFile); } catch (_e) {}
              done(err, stdout, stderr);
            });
          return;
        }
        resolve({ success: false, error: 'إرسال الأوامر الخام غير مدعوم على هذا النظام' });
      } catch (err) {
        resolve({ success: false, error: String((err && err.message) || err) });
      }
    });
  };
}

module.exports = {
  PRINT_CHANNELS,
  PrintOptionsError,
  normalizePrintOptions,
  resolvePageSize,
  drawerCommandBytes,
  registerPrintIpc,
  createRawPrint,
};
