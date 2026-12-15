'use strict';
// Exercise the app's receipt-print path and its keyboard-wedge barcode path.
const fs = require('fs');
const { CDP } = require('D:/ELOS-UI-CAPTURE-INTERNAL/_scratch/cdp.js');
const PORT = 9223;
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function attach(predicate, timeout = 30000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
    const t = list.find(predicate);
    if (t) {
      const c = new CDP(t.webSocketDebuggerUrl, 20000);
      await c.connect();
      c.autoDismissDialogs = true;
      await c.send('Page.enable');
      await c.send('Runtime.enable');
      try { await c.send('Page.bringToFront'); } catch {}
      c.target = t;
      return c;
    }
    await sleep(250);
  }
  throw new Error('target timeout');
}

async function main() {
  const c = await attach(t => t.url.includes('settings.html'));
  await c.send('Page.navigate', { url: 'app://elos/settings.html' });
  await sleep(2000);

  const bridge = await c.evaluate(`(async () => ({
    printSilent: typeof window.printBridge?.printSilent,
    getPrinters: typeof window.printBridge?.getPrinters,
    printers: window.printBridge ? await window.printBridge.getPrinters() : null
  }))()`, true);
  console.log('PRINT_BRIDGE:', JSON.stringify(bridge));

  const print = await c.evaluate(`(() => {
    let captured = '';
    const orig = window.open;
    window.open = () => ({
      document: { write(s) { captured += String(s); }, close() {} },
      focus() {}, print() {}, closed: false
    });
    try {
      const html = '<!doctype html><html><head><meta charset="utf-8"><title>ELOS print path test</title></head><body><h1>ELOS printer path test</h1><p>QR Test Store — 15/12/2026</p><p>Static receipt payload: 1 x TEST = 100.00</p></body></html>';
      window.printReceiptHTML(html, 'test');
    } finally { window.open = orig; }
    return { length: captured.length, hasWindowPrint: /window\\.print\\(\\)/.test(captured), head: captured.slice(0, 120) };
  })()`);
  console.log('PRINT_PATH:', JSON.stringify(print));

  // CDP Page.printToPDF is not exposed in this Electron build; the captured
  // print-window HTML above is the evidence for the app's print path.
  console.log('PRINT_PDF: skipped — Page.printToPDF unavailable in this Electron build');

  // ---- barcode scanner (keyboard wedge) ----
  await c.send('Page.navigate', { url: 'app://elos/pos.html' });
  await sleep(2500);
  const scanner = await c.evaluate(`(async () => {
    window._scannerConsumedAt = 0;
    document.body.focus();
    for (const ch of '123456') document.dispatchEvent(new KeyboardEvent('keypress', { key: ch, bubbles: true }));
    document.dispatchEvent(new KeyboardEvent('keypress', { key: 'Enter', bubbles: true }));
    await new Promise(r => setTimeout(r, 700));
    return {
      handlerPresent: typeof initBarcodeScanner === 'function',
      processPresent: typeof processBarcode === 'function',
      consumedAt: window._scannerConsumedAt || 0,
      title: document.title
    };
  })()`, true);
  console.log('SCANNER_PATH:', JSON.stringify(scanner));
  await c.screenshot('D:/temo/AUDIT-VERIFY/pos-scanner-test.png');
  c.close();

  const pass = print.length > 100 && print.hasWindowPrint && bridge.printSilent === 'function' && scanner.handlerPresent && scanner.consumedAt > 0;
  console.log(pass ? 'PRINTER_SCANNER_PATHS: PASS (no physical device involved)' : 'PRINTER_SCANNER_PATHS: FAIL');
  process.exit(pass ? 0 : 1);
}
main().catch(e => { console.error('CHECK_FAILED:', e.message); process.exit(1); });
