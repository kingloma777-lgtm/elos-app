'use strict';

/**
 * اختبارات printBridge — المرحلة A (قائمة الطابعات + الطباعة الصامتة
 * + أخطاؤها)، ببدائل Electron محقونة: لا نافذة حقيقية ولا طابعة.
 *
 * ما يُثبَّت هنا: التطبيع يرفض الفاسد قبل فتح أي نافذة، أحجام
 * الصفحات كما عند المرجع (رول 80/58، A4، ملصق بالميكرون، قصّ على
 * قد المحتوى مع رجوع للرول عند قياس صغير)، اسم طابعة مجهول يفشل
 * بصوت عبر `print:error` ولا يُستبدل بالافتراضية، النجاح لا
 * يُسجَّل قبل كولباك Electron، والتنظيف (ملف مؤقت + نافذة) يحدث
 * في النجاح والفشل والإلغاء وفشل التحميل وانتهاء المهلة.
 * وإثراء الـpreload (autoCut/paperWidth من الإعدادات) بحدوده عند
 * المرجع: إيصالات حرارية فقط، لا ملصقات ولا A4.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');

const {
  PrintOptionsError,
  normalizePrintOptions,
  resolvePageSize,
  registerPrintIpc,
} = require('../src/main/print');

const HTML = '<html><body>receipt</body></html>';
const tick = (ms = 15) => new Promise((resolve) => { setTimeout(resolve, ms); });

// ══════════════════════════════════════════════════════════════════
// normalizePrintOptions
// ══════════════════════════════════════════════════════════════════

test('print normalize — defaults: 80mm roll, default printer, silent', () => {
  assert.deepEqual(normalizePrintOptions({ htmlContent: HTML }), {
    htmlContent: HTML,
    deviceName: undefined,
    paperWidth: '80',
    pageSize: undefined,
    showDialog: false,
    autoCut: false,
    copies: 1,
    retries: 0,
  });
});

test('print normalize — trims deviceName, accepts numeric paperWidth and label microns', () => {
  const n = normalizePrintOptions({
    htmlContent: HTML,
    deviceName: '  POS-80  ',
    paperWidth: 58,
    pageSize: { width: 38000, height: 25000 },
    showDialog: true,
    autoCut: true,
  });
  assert.equal(n.deviceName, 'POS-80');
  assert.equal(n.paperWidth, '58');
  assert.deepEqual(n.pageSize, { width: 38000, height: 25000 });
  assert.equal(n.showDialog, true);
  assert.equal(n.autoCut, true);
  assert.equal(normalizePrintOptions({ htmlContent: HTML, deviceName: '   ' }).deviceName, undefined);
  assert.equal(normalizePrintOptions({ htmlContent: HTML, pageSize: 'A4' }).pageSize, 'A4');
});

test('print normalize — unknown caller keys are dropped, never spread', () => {
  const n = normalizePrintOptions({ htmlContent: HTML, silent: false, copies: 2, retries: 1 });
  assert.equal('silent' in n, false);
  assert.equal(n.copies, 2);
  assert.equal(n.retries, 1);
  assert.throws(() => normalizePrintOptions({ htmlContent: HTML, copies: 99 }), /عدد النسخ/);
  assert.throws(() => normalizePrintOptions({ htmlContent: HTML, retries: 3 }), /إعادات المحاولة/);
});

test('print normalize — rejects invalid options with a named error', () => {
  const bad = [
    null,
    undefined,
    'receipt',
    {},
    { htmlContent: '' },
    { htmlContent: '   ' },
    { htmlContent: 42 },
    { htmlContent: HTML, paperWidth: '70' },
    { htmlContent: HTML, pageSize: 'A5' },
    { htmlContent: HTML, pageSize: { width: 0, height: 25000 } },
    { htmlContent: HTML, pageSize: { width: Number.NaN, height: 25000 } },
    { htmlContent: HTML, pageSize: { width: 38000 } },
    { htmlContent: HTML, showDialog: 'yes' },
    { htmlContent: HTML, autoCut: 1 },
    { htmlContent: HTML, deviceName: 42 },
  ];
  for (const options of bad) {
    assert.throws(
      () => normalizePrintOptions(options),
      (err) => err instanceof PrintOptionsError && err.code === 'E_PRINT_OPTIONS',
      `expected PrintOptionsError for ${JSON.stringify(options)}`,
    );
  }
});

// ══════════════════════════════════════════════════════════════════
// resolvePageSize
// ══════════════════════════════════════════════════════════════════

test('print pageSize — roll 80/58 uses driver-form height', () => {
  assert.deepEqual(
    resolvePageSize(normalizePrintOptions({ htmlContent: HTML })),
    { width: 80000, height: 3276000 },
  );
  assert.deepEqual(
    resolvePageSize(normalizePrintOptions({ htmlContent: HTML, paperWidth: '58' })),
    { width: 58000, height: 3276000 },
  );
});

test('print pageSize — explicit A4 and label microns pass through', () => {
  assert.equal(
    resolvePageSize(normalizePrintOptions({ htmlContent: HTML, pageSize: 'A4' })),
    'A4',
  );
  const label = { width: 38000, height: 25000 };
  const resolved = resolvePageSize(normalizePrintOptions({ htmlContent: HTML, pageSize: label }));
  assert.deepEqual(resolved, label);
  assert.notEqual(resolved, label);
  // الصريح يفوز حتى مع autoCut وقياس صالح
  assert.deepEqual(
    resolvePageSize(
      normalizePrintOptions({ htmlContent: HTML, pageSize: label, autoCut: true }),
      1000,
    ),
    label,
  );
});

test('print pageSize — autoCut measures content, with 40mm floor', () => {
  const n80 = normalizePrintOptions({ htmlContent: HTML, autoCut: true });
  assert.deepEqual(resolvePageSize(n80, 1000), { width: 72000, height: 269584 });
  assert.deepEqual(resolvePageSize(n80, 100), { width: 72000, height: 40000 });
  const n58 = normalizePrintOptions({ htmlContent: HTML, autoCut: true, paperWidth: '58' });
  assert.deepEqual(resolvePageSize(n58, 1000), { width: 48000, height: 269584 });
});

test('print pageSize — autoCut small/failed measure falls back to roll', () => {
  const n = normalizePrintOptions({ htmlContent: HTML, autoCut: true });
  const roll = { width: 80000, height: 3276000 };
  assert.deepEqual(resolvePageSize(n, 50), roll);
  assert.deepEqual(resolvePageSize(n, 0), roll);
  assert.deepEqual(resolvePageSize(n, undefined), roll);
  assert.deepEqual(resolvePageSize(n, Number.NaN), roll);
  assert.deepEqual(resolvePageSize(n, () => { throw new Error('no body'); }), roll);
});

// ══════════════════════════════════════════════════════════════════
// registerPrintIpc — بدائل Electron
// ══════════════════════════════════════════════════════════════════

function makeHarness(t, behavior = {}) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'elos-print-test-'));
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

  const handlers = {};
  const listeners = {};
  const ipcMain = {
    handle: (channel, fn) => { handlers[channel] = fn; },
    on: (channel, fn) => { listeners[channel] = fn; },
  };

  const windows = [];
  class FakeBrowserWindow {
    constructor(opts) {
      this.opts = opts;
      this.destroyed = false;
      this.closed = false;
      this.loadedFile = null;
      this.printCalls = [];
      this.wcHandlers = {};
      this.windowOpenHandler = null;
      const win = this;
      this.webContents = {
        setWindowOpenHandler: (fn) => { win.windowOpenHandler = fn; },
        on: (name, fn) => { win.wcHandlers[name] = fn; },
        executeJavaScript: async () => {
          if (behavior.measureError) throw new Error('measure boom');
          return behavior.measurePx;
        },
        print: (printOptions, callback) => {
          win.printCalls.push({ printOptions, callback });
          if (behavior.printThrows) throw new Error('print boom');
          if (behavior.printResult !== 'never') {
            const [success, errorType] = behavior.printResult || [true, undefined];
            callback(success, errorType);
          }
        },
      };
      windows.push(this);
    }

    async loadFile(file) {
      this.loadedFile = file;
      if (behavior.loadError) throw new Error('load boom');
    }

    isDestroyed() { return this.destroyed; }

    close() { this.closed = true; this.destroyed = true; }

    destroy() { this.destroyed = true; }

    static fromWebContents(sender) {
      return (sender && sender.__win) || null;
    }
  }

  const logs = { info: [], warn: [], error: [] };
  const log = {
    log: (...args) => logs.info.push(args.join(' ')),
    warn: (...args) => logs.warn.push(args.join(' ')),
    error: (...args) => logs.error.push(args.join(' ')),
  };

  registerPrintIpc({
    ipcMain,
    BrowserWindow: FakeBrowserWindow,
    app: { getPath: (name) => (name === 'temp' ? tmpDir : tmpDir) },
    log,
    settleMs: 0,
    cleanupDelayMs: 0,
    watchdogMs: behavior.watchdogMs || 0,
  });

  const sender = {
    sent: [],
    __win: behavior.senderWindow === undefined
      ? {
        isDestroyed: () => false,
        webContents: {
          getPrintersAsync: async () => {
            if (behavior.printersError) throw new Error('spooler down');
            return behavior.printers;
          },
        },
      }
      : behavior.senderWindow,
    isDestroyed: () => Boolean(behavior.senderDestroyed),
    send(channel, data) { this.sent.push({ channel, data }); },
  };

  return {
    tmpDir,
    handlers,
    listeners,
    windows,
    logs,
    sender,
    event: { sender },
    print: (options) => listeners['print:silent']({ sender }, options),
    getPrinters: () => handlers['print:get-printers']({ sender }),
    tempFiles: () => fs.readdirSync(tmpDir),
  };
}

// ── getPrinters ────────────────────────────────────────────────────

test('print getPrinters — returns the raw PrinterInfo list as-is', async (t) => {
  const printers = [
    { name: 'POS-80', isDefault: true },
    { name: 'Office A4', isDefault: false },
  ];
  const h = makeHarness(t, { printers });
  assert.equal(await h.getPrinters(), printers);
});

test('print getPrinters — no window or destroyed window returns []', async (t) => {
  const noWin = makeHarness(t, { senderWindow: null });
  assert.deepEqual(await noWin.getPrinters(), []);
  const destroyed = makeHarness(t, {
    senderWindow: { isDestroyed: () => true, webContents: {} },
  });
  assert.deepEqual(await destroyed.getPrinters(), []);
});

test('print getPrinters — async failure returns [] and logs, never rejects', async (t) => {
  const h = makeHarness(t, { printersError: true });
  assert.deepEqual(await h.getPrinters(), []);
  assert.ok(h.logs.error.some((line) => line.includes('spooler down')));
});

test('print getPrinters — non-array result returns [] and logs', async (t) => {
  const h = makeHarness(t, { printers: { name: 'POS-80' } });
  assert.deepEqual(await h.getPrinters(), []);
  assert.ok(h.logs.error.length > 0);
});

// ── printSilent ────────────────────────────────────────────────────

test('print silent — named 80mm printer: exact Electron options, hidden window, cleanup', async (t) => {
  const h = makeHarness(t);
  await h.print({ htmlContent: HTML, deviceName: 'POS-80' });
  await tick();

  assert.equal(h.windows.length, 1);
  const win = h.windows[0];
  assert.equal(win.opts.show, false);
  assert.equal(win.opts.webPreferences.nodeIntegration, false);
  assert.equal(win.opts.webPreferences.contextIsolation, true);
  assert.equal(win.opts.webPreferences.sandbox, true);
  assert.equal('preload' in win.opts.webPreferences, false);
  assert.deepEqual(win.windowOpenHandler(), { action: 'deny' });
  let prevented = false;
  win.wcHandlers['will-navigate']({ preventDefault: () => { prevented = true; } });
  assert.equal(prevented, true);

  assert.equal(win.printCalls.length, 1);
  assert.deepEqual(win.printCalls[0].printOptions, {
    silent: true,
    printBackground: true,
    margins: { marginType: 'none', top: 0, bottom: 0, left: 0, right: 0 },
    pageSize: { width: 80000, height: 3276000 },
    deviceName: 'POS-80',
  });
  assert.deepEqual(h.sender.sent, []);
  assert.equal(win.closed, true);
  assert.deepEqual(h.tempFiles(), []);
});

test('print silent — success is not logged before the Electron callback', async (t) => {
  const h = makeHarness(t, { printResult: 'never' });
  await h.print({ htmlContent: HTML, deviceName: 'POS-80' });
  assert.equal(h.logs.info.some((line) => line.includes('successfully')), false);
  assert.equal(h.tempFiles().length, 1);

  h.windows[0].printCalls[0].callback(true, undefined);
  await tick();
  assert.equal(h.logs.info.some((line) => line.includes('successfully')), true);
  assert.deepEqual(h.tempFiles(), []);
  assert.equal(h.windows[0].closed, true);
});

test('print silent — 58mm roll, A4 and label page sizes reach Electron', async (t) => {
  const h58 = makeHarness(t);
  await h58.print({ htmlContent: HTML, paperWidth: '58' });
  assert.deepEqual(h58.windows[0].printCalls[0].printOptions.pageSize,
    { width: 58000, height: 3276000 });

  const hA4 = makeHarness(t);
  await hA4.print({ htmlContent: HTML, pageSize: 'A4', deviceName: 'Office A4' });
  assert.equal(hA4.windows[0].printCalls[0].printOptions.pageSize, 'A4');

  const hLabel = makeHarness(t);
  await hLabel.print({ htmlContent: HTML, pageSize: { width: 38000, height: 25000 } });
  assert.deepEqual(hLabel.windows[0].printCalls[0].printOptions.pageSize,
    { width: 38000, height: 25000 });
});

test('print silent — autoCut measured height; small/failed measure falls back to roll', async (t) => {
  const measured = makeHarness(t, { measurePx: 1000 });
  await measured.print({ htmlContent: HTML, autoCut: true });
  assert.deepEqual(measured.windows[0].printCalls[0].printOptions.pageSize,
    { width: 72000, height: 269584 });

  const small = makeHarness(t, { measurePx: 20 });
  await small.print({ htmlContent: HTML, autoCut: true });
  assert.deepEqual(small.windows[0].printCalls[0].printOptions.pageSize,
    { width: 80000, height: 3276000 });

  const failed = makeHarness(t, { measureError: true });
  await failed.print({ htmlContent: HTML, autoCut: true });
  assert.deepEqual(failed.windows[0].printCalls[0].printOptions.pageSize,
    { width: 80000, height: 3276000 });
  assert.ok(failed.logs.warn.some((line) => line.includes('autoCut measure failed')));
});

test('print silent — empty deviceName omits the key (system default)', async (t) => {
  const h = makeHarness(t);
  await h.print({ htmlContent: HTML, deviceName: '' });
  assert.equal('deviceName' in h.windows[0].printCalls[0].printOptions, false);
});

test('print silent — showDialog prints non-silent; user cancel is not an error', async (t) => {
  const h = makeHarness(t, { printResult: [false, 'Print job cancelled'] });
  await h.print({ htmlContent: HTML, showDialog: true, pageSize: { width: 38000, height: 25000 } });
  await tick();
  assert.equal(h.windows[0].printCalls[0].printOptions.silent, false);
  assert.deepEqual(h.sender.sent, []);
  assert.equal(h.windows[0].closed, true);
  assert.deepEqual(h.tempFiles(), []);
});

test('print silent — unknown deviceName fails loudly, never substituted', async (t) => {
  const h = makeHarness(t, { printResult: [false, 'Invalid printer name'] });
  await h.print({ htmlContent: HTML, deviceName: 'Renamed-Printer' });
  await tick();
  assert.equal(h.windows.length, 1);
  assert.equal(h.windows[0].printCalls.length, 1);
  assert.equal(h.windows[0].printCalls[0].printOptions.deviceName, 'Renamed-Printer');
  assert.deepEqual(h.sender.sent, [
    { channel: 'print:error', data: { error: 'Invalid printer name' } },
  ]);
  assert.equal(h.windows[0].closed, true);
  assert.deepEqual(h.tempFiles(), []);
});

test('print silent — missing htmlContent errors with no window and no temp file', async (t) => {
  const h = makeHarness(t);
  await h.print({ deviceName: 'POS-80' });
  await h.print(undefined);
  assert.equal(h.windows.length, 0);
  assert.deepEqual(h.tempFiles(), []);
  assert.equal(h.sender.sent.length, 2);
  assert.ok(h.sender.sent.every((m) => m.channel === 'print:error'
    && typeof m.data.error === 'string' && m.data.error.length > 0));
});

test('print silent — invalid paperWidth errors before any window', async (t) => {
  const h = makeHarness(t);
  await h.print({ htmlContent: HTML, paperWidth: '70' });
  assert.equal(h.windows.length, 0);
  assert.equal(h.sender.sent.length, 1);
  assert.equal(h.sender.sent[0].channel, 'print:error');
});

test('print silent — loadFile failure destroys window, removes temp, sends error', async (t) => {
  const h = makeHarness(t, { loadError: true });
  await h.print({ htmlContent: HTML });
  await tick();
  assert.equal(h.windows[0].destroyed, true);
  assert.deepEqual(h.tempFiles(), []);
  assert.deepEqual(h.sender.sent, [
    { channel: 'print:error', data: { error: 'load boom' } },
  ]);
});

test('print silent — synchronous print throw errors and cleans up', async (t) => {
  const h = makeHarness(t, { printThrows: true });
  await h.print({ htmlContent: HTML });
  await tick();
  assert.equal(h.windows[0].destroyed, true);
  assert.deepEqual(h.tempFiles(), []);
  assert.deepEqual(h.sender.sent, [
    { channel: 'print:error', data: { error: 'print boom' } },
  ]);
});

test('print silent — destroyed sender: failure logs, send is skipped, no throw', async (t) => {
  const h = makeHarness(t, {
    printResult: [false, 'Invalid printer name'],
    senderDestroyed: true,
  });
  await h.print({ htmlContent: HTML, deviceName: 'Gone' });
  await tick();
  assert.deepEqual(h.sender.sent, []);
  assert.ok(h.logs.error.some((line) => line.includes('Invalid printer name')));
});

test('print silent — watchdog: silent job with no callback errors and cleans up', async (t) => {
  const h = makeHarness(t, { printResult: 'never', watchdogMs: 20 });
  await h.print({ htmlContent: HTML, deviceName: 'POS-80' });
  await tick(60);
  assert.equal(h.sender.sent.length, 1);
  assert.equal(h.sender.sent[0].channel, 'print:error');
  assert.equal(h.windows[0].destroyed, true);
  assert.deepEqual(h.tempFiles(), []);
  // كولباك متأخر بعد المهلة يُتجاهل — لا نجاح مُدّعى ولا خطأ ثانٍ
  h.windows[0].printCalls[0].callback(true, undefined);
  await tick();
  assert.equal(h.sender.sent.length, 1);
  assert.equal(h.logs.info.some((line) => line.includes('successfully')), false);
});

test('print silent — watchdog does not apply to dialog prints', async (t) => {
  const h = makeHarness(t, { printResult: 'never', watchdogMs: 20 });
  await h.print({ htmlContent: HTML, showDialog: true });
  await tick(60);
  assert.deepEqual(h.sender.sent, []);
  assert.equal(h.windows[0].destroyed, false);
  h.windows[0].printCalls[0].callback(true, undefined);
  await tick();
  assert.equal(h.windows[0].closed, true);
  assert.deepEqual(h.tempFiles(), []);
});

test('print silent — concurrent jobs get unique temp files', async (t) => {
  const h = makeHarness(t, { printResult: 'never' });
  await Promise.all([
    h.print({ htmlContent: HTML }),
    h.print({ htmlContent: HTML }),
  ]);
  assert.equal(h.windows.length, 2);
  assert.notEqual(h.windows[0].loadedFile, h.windows[1].loadedFile);
  assert.equal(h.tempFiles().length, 2);
  for (const win of h.windows) win.printCalls[0].callback(true, undefined);
  await tick();
  assert.deepEqual(h.tempFiles(), []);
});

// ══════════════════════════════════════════════════════════════════
// preload — إثراء autoCut/paperWidth وحدوده
// ══════════════════════════════════════════════════════════════════

function loadPreload(settings) {
  const exposed = {};
  const sent = [];
  const invoked = [];
  const listeners = {};
  const ipcRenderer = {
    send: (channel, data) => sent.push({ channel, data }),
    sendSync: () => '',
    invoke: (channel) => {
      invoked.push(channel);
      return Promise.resolve([{ name: 'POS-80', isDefault: true }]);
    },
    on: (channel, fn) => { listeners[channel] = fn; },
  };
  const code = fs.readFileSync(
    path.join(__dirname, '..', 'src', 'preload', 'preload.js'),
    'utf8',
  );
  vm.runInNewContext(code, {
    require: (id) => {
      assert.equal(id, 'electron');
      return {
        contextBridge: {
          exposeInMainWorld: (name, value) => { exposed[name] = value; },
        },
        ipcRenderer,
      };
    },
    module: { exports: {} },
    console,
    localStorage: {
      getItem: (key) => (key === 'appSettings' ? settings : null),
    },
  });
  const hits = () => sent
    .filter((m) => m.channel === 'elos:bridge-hit')
    .map((m) => m.data);
  const printSends = () => sent.filter((m) => m.channel === 'print:silent');
  return { exposed, sent, invoked, listeners, hits, printSends };
}

test('preload printBridge — same five keys, same order', () => {
  const { exposed } = loadPreload('{}');
  assert.deepEqual(Object.keys(exposed.printBridge), [
    'printSilent', 'getPrinters', 'openCashDrawer', 'exportPdf', 'onPrintError',
  ]);
});

test('preload printSilent — injects autoCut and paperWidth from settings', () => {
  const p = loadPreload(JSON.stringify({ printerAutoCut: true, printerPaperWidth: '58' }));
  const options = { htmlContent: HTML, deviceName: 'POS-80' };
  assert.equal(p.exposed.printBridge.printSilent(options), undefined);
  assert.deepEqual(p.printSends(), [{
    channel: 'print:silent',
    data: { htmlContent: HTML, deviceName: 'POS-80', autoCut: true, paperWidth: '58' },
  }]);
  assert.ok(p.hits().some((h) => h.global === 'printBridge'
    && h.method === 'printSilent' && h.kind === 'implemented'));
});

test('preload printSilent — no injection with explicit pageSize (labels/A4)', () => {
  const p = loadPreload(JSON.stringify({ printerAutoCut: true, printerPaperWidth: '58' }));
  p.exposed.printBridge.printSilent({ htmlContent: HTML, pageSize: 'A4' });
  p.exposed.printBridge.printSilent({
    htmlContent: HTML,
    pageSize: { width: 38000, height: 25000 },
  });
  for (const send of p.printSends()) {
    assert.equal('autoCut' in send.data, false);
    assert.equal('paperWidth' in send.data, false);
  }
});

test('preload printSilent — explicit autoCut skips the whole enrichment', () => {
  const p = loadPreload(JSON.stringify({ printerAutoCut: true, printerPaperWidth: '58' }));
  p.exposed.printBridge.printSilent({ htmlContent: HTML, autoCut: false });
  assert.deepEqual(p.printSends()[0].data, { htmlContent: HTML, autoCut: false });
});

test('preload printSilent — explicit paperWidth wins; autoCut still injected', () => {
  const p = loadPreload(JSON.stringify({ printerAutoCut: true, printerPaperWidth: '58' }));
  p.exposed.printBridge.printSilent({ htmlContent: HTML, paperWidth: '80' });
  assert.deepEqual(p.printSends()[0].data,
    { htmlContent: HTML, paperWidth: '80', autoCut: true });
});

test('preload printSilent — autoCut off in settings injects paperWidth only', () => {
  const p = loadPreload(JSON.stringify({ printerAutoCut: false, printerPaperWidth: '58' }));
  p.exposed.printBridge.printSilent({ htmlContent: HTML });
  assert.deepEqual(p.printSends()[0].data, { htmlContent: HTML, paperWidth: '58' });
});

test('preload printSilent — unreadable settings still sends the job', () => {
  const p = loadPreload('not json{');
  p.exposed.printBridge.printSilent({ htmlContent: HTML });
  assert.deepEqual(p.printSends()[0].data, { htmlContent: HTML });
});

test('preload getPrinters — invokes print:get-printers and returns its promise', async () => {
  const p = loadPreload('{}');
  const printers = await p.exposed.printBridge.getPrinters();
  assert.deepEqual(printers, [{ name: 'POS-80', isDefault: true }]);
  assert.deepEqual(p.invoked, ['print:get-printers']);
  assert.ok(p.hits().some((h) => h.method === 'getPrinters' && h.kind === 'implemented'));
});

test('preload onPrintError — forwards print:error payloads to the callback', () => {
  const p = loadPreload('{}');
  const received = [];
  p.exposed.printBridge.onPrintError((data) => received.push(data));
  assert.equal(typeof p.listeners['print:error'], 'function');
  p.listeners['print:error']({}, { error: 'Invalid printer name' });
  assert.deepEqual(received, [{ error: 'Invalid printer name' }]);
  assert.ok(p.hits().some((h) => h.method === 'onPrintError' && h.kind === 'implemented'));
});

test('preload printBridge — drawer and PDF invoke main channels', async () => {
  const p = loadPreload('{}');
  await p.exposed.printBridge.openCashDrawer({ deviceName: 'POS-80', command: 'both' });
  await p.exposed.printBridge.exportPdf({ html: HTML, fileName: 'x.pdf' });
  // قناتا preload الموحّدة؛ main يسجّل أيضًا اسمي exec-lan
  // (print:open-cash-drawer/print:export-pdf) كمرادفين لنفس المعالجين.
  assert.deepEqual(p.invoked, ['print:drawer', 'print:pdf']);
  assert.ok(p.hits().some((h) => h.method === 'openCashDrawer' && h.kind === 'implemented'));
  assert.ok(p.hits().some((h) => h.method === 'exportPdf' && h.kind === 'implemented'));
});
