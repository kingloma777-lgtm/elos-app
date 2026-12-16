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

const PRINT_CHANNELS = Object.freeze({
  silent: 'print:silent',
  getPrinters: 'print:get-printers',
  error: 'print:error',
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

  return {
    htmlContent,
    deviceName,
    paperWidth,
    pageSize: normalizePageSize(options.pageSize),
    showDialog: normalizeBoolean(options.showDialog, 'showDialog'),
    autoCut: normalizeBoolean(options.autoCut, 'autoCut'),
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
  async function handlePrintSilent(event, options) {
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
          if (settled) return;
          settled = true;
          sendError(`انتهت مهلة الطباعة (${Math.round(watchdogMs / 1000)} ثانية) دون رد من الطابعة`);
          cleanup(true);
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
      if (settled) return; // حارس المهلة أبلغ ونظّف أثناء التحميل
      await sleep(settleMs);
      if (settled) return;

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
      if (settled) return;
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

      if (settled) return;
      wc.print(printOptions, (success, errorType) => {
        if (settled) return; // كولباك متأخر بعد حارس المهلة — نُظّف وأُبلغ أصلًا
        settled = true;
        if (watchdog) { clearTimeout(watchdog); watchdog = null; }
        if (success) {
          log.info('[PRINT] ✅ Print job sent successfully');
        } else if (/cancel/i.test(String(errorType || ''))) {
          log.info('[PRINT] Print cancelled by user');
        } else {
          sendError(errorType || 'فشلت الطباعة');
        }
        const timer = setTimeout(() => cleanup(false), cleanupDelayMs);
        if (typeof timer.unref === 'function') timer.unref();
      });
    } catch (err) {
      if (!settled) {
        settled = true;
        cleanup(true);
        sendError(err && err.message ? err.message : err);
      } else {
        cleanup(true);
      }
    }
  }

  ipcMain.on(PRINT_CHANNELS.silent, handlePrintSilent);
}

module.exports = {
  PRINT_CHANNELS,
  PrintOptionsError,
  normalizePrintOptions,
  resolvePageSize,
  registerPrintIpc,
};
