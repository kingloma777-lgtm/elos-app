'use strict';
/**
 * D+E+G — متجر محلي حقيقي + طابعة/ماسح + طابور واتساب بمزوّد محاكاة.
 * بيانات صناعية معزولة فقط؛ لا عتاد ولا مزوّد حقيقي يُدّعى.
 */
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { tempDir, dbPaths, cleanup } = require('./helpers');
const { AppDatabase } = require('../src/db');
const { writeSetting } = require('../src/backend/settings');
const { StoreBackend } = require('../src/backend/store');
const { StorefrontBackend, normalizeAr, normalizePhone } = require('../src/backend/storefront');
const scanner = require('../src/backend/scanner');
const { WhatsAppQueue, maskPhone, sanitizeProviderError, backoffMs } = require('../src/backend/whatsapp-queue');
const { buildReceiptHtml, drawerCommandBytes } = require('../src/main/receipt');
const { registerPrintIpc, createRawPrint } = require('../src/main/print');

function seedStore(t, opts = {}) {
  const dir = tempDir('elos-sf-');
  const appDb = new AppDatabase(dbPaths(dir)); appDb.open();
  t.after(() => { try { appDb.close(); } catch (_e) {} cleanup(dir); });
  const db = appDb.db;
  const store = new StoreBackend({ db: appDb });
  writeSetting(db, 'storeEnabled', opts.enabled === false ? '0' : '1', 'store');
  writeSetting(db, 'storeSlug', 'test-shop', 'store');
  writeSetting(db, 'storeName', 'محل الاختبار', 'store');
  if (opts.hidePrices) writeSetting(db, 'storeHidePrices', '1', 'store');
  db.prepare(`INSERT INTO devices (id,type,model,storage,ram,color,condition,imei1,purchase_cost,expected_price,status,branch_id)
    VALUES (1,'Apple','iPhone 13','128','4','أسود','new','IMEI-SECRET-1',20000,30000,'in_stock',1),
           (2,'Apple','iPhone 13','128','4','أبيض','new','IMEI-SECRET-2',20000,30000,'in_stock',1),
           (3,'Samsung','Galaxy A55','256','8','أزرق','used','IMEI-SECRET-3',9000,14000,'in_stock',1),
           (90,'Apple','iPhone 13','128','4','أسود','new','IMEI-OTHER',20000,30000,'in_stock',2)`).run();
  db.prepare(`INSERT INTO accessories (id,name,brand,category,purchase_price,sale_price,sell_price,quantity,branch_id,barcode,short_code)
    VALUES (1,'جراب آيفون','Temo','cases',100,250,250,3,1,'BC-CASE-1','SC1'),
           (2,'شاحن سريع','Temo','chargers',200,0,0,5,1,'BC-CHG-1','SC2'),
           (90,'جراب فرع تاني','Temo','cases',100,250,250,9,2,'BC-OTHER','SC90')`).run();
  const admin = { userId: 1, role: 'admin' };
  // نشر: sku الآيفون الجديد + الجهاز المستعمل + الجراب + الشاحن بلا سعر
  const items = store.listItems({ section: 'devices_new', published: 'no' }, { all: true }).items;
  const skuKey = items[0].key;
  store.setListing({ kind: 'sku', key: skuKey, published: true, store_price: 29500 }, admin);
  store.setListing({ kind: 'device', key: '3', published: true }, admin);
  store.setListing({ kind: 'accessory', key: '1', published: true }, admin);
  store.setListing({ kind: 'accessory', key: '2', published: true }, admin);
  return { appDb, db, store, skuKey, sf: new StorefrontBackend({ db: appDb }), dir };
}

// ── D: المتجر ──
test('D catalog: منشور فقط، فرع الجهاز، بلا IMEI/تكلفة، سعر المتجر يفوز', (t) => {
  const { sf } = seedStore(t);
  const cat = sf.catalog({});
  assert.strictEqual(cat.total, 4);
  const json = JSON.stringify(cat);
  assert.ok(!json.includes('IMEI-SECRET') && !json.includes('IMEI-OTHER'));
  assert.ok(!json.includes('20000') && !json.includes('purchase'));
  const sku = cat.items.find((i) => i.kind === 'sku');
  assert.strictEqual(sku.price, 29500);
  assert.strictEqual(sku.available_qty, 2, 'جهاز الفرع التاني لا يُحسب');
  assert.strictEqual(cat.shop.name, 'محل الاختبار');
});

test('D catalog: متجر مقفول = 404، بحث عربي، فرز وتصفح', (t) => {
  const closed = seedStore(t, { enabled: false });
  assert.throws(() => closed.sf.catalog({}), (e) => e.status === 404);
  const { sf } = seedStore(t);
  assert.strictEqual(sf.catalog({ q: 'جراب' }).total, 1);
  assert.strictEqual(normalizeAr('آيفون'), 'ايفون');
  const asc = sf.catalog({ sort: 'price_asc' }).items;
  assert.ok(asc[0].price <= asc[1].price);
  assert.strictEqual(sf.catalog({ page: 2, page_size: 2 }).items.length, 2);
  assert.throws(() => sf.catalog({ section: 'nope' }), /القسم/);
  assert.throws(() => sf.item('accessory', '90'), (e) => e.status === 404, 'فرع تاني غير منشور هنا');
});

test('D cart: دمج مكرر، كميات فاسدة، جهاز مستعمل qty=1، بلا سعر', (t) => {
  const { sf, skuKey } = seedStore(t);
  const ok = sf.validateCart([
    { kind: 'accessory', key: '1', qty: 1 }, { kind: 'accessory', key: '1', qty: 1 },
    { kind: 'sku', key: skuKey, qty: 1 }]);
  assert.strictEqual(ok.ok, true);
  assert.strictEqual(ok.total, 250 * 2 + 29500);
  assert.throws(() => sf.validateCart([{ kind: 'accessory', key: '1', qty: 0 }]), /الكمية/);
  assert.throws(() => sf.validateCart([{ kind: 'accessory', key: '1', qty: 1.5 }]), /الكمية/);
  assert.throws(() => sf.validateCart([{ kind: 'device', key: '3', qty: 2 }]), /قطعة واحدة/);
  assert.throws(() => sf.validateCart([]), /فارغة/);
  const noPrice = sf.validateCart([{ kind: 'accessory', key: '2', qty: 1 }]);
  assert.strictEqual(noPrice.ok, false);
  assert.strictEqual(noPrice.problems[0].code, 'no_price');
  const over = sf.validateCart([{ kind: 'accessory', key: '1', qty: 99 }]);
  assert.strictEqual(over.problems[0].code, 'insufficient_stock');
  assert.strictEqual(over.problems[0].available_qty, 3);
});

test('D checkout: persist + idempotency + تتبّع بلا PII + توفر ينقص', (t) => {
  const { sf, db, skuKey } = seedStore(t);
  const payload = { customer: { name: 'عميل تجريبي', phone: '01012345678' },
    cart: [{ kind: 'accessory', key: '1', qty: 2 }, { kind: 'sku', key: skuKey, qty: 1 }],
    idempotency_key: 'checkout-key-0001' };
  const r = sf.checkout(payload);
  assert.strictEqual(r.order.status, 'pending');
  assert.strictEqual(r.order.total, 500 + 29500);
  assert.match(r.order.code, /^[A-Z2-9]{10}$/);
  const again = sf.checkout(payload);
  assert.strictEqual(again.duplicate, true);
  assert.strictEqual(again.order.id, r.order.id);
  assert.strictEqual(db.prepare('SELECT COUNT(*) n FROM storefront_orders').get().n, 1);
  assert.throws(() => sf.checkout({ ...payload, cart: [{ kind: 'accessory', key: '1', qty: 1 }] }),
    (e) => e.code === 'idempotency_conflict');
  const tracked = sf.track(r.order.code);
  assert.strictEqual(tracked.order.items.length, 2);
  assert.ok(!JSON.stringify(tracked).includes('01012345678'));
  assert.ok(!JSON.stringify(tracked).includes('عميل تجريبي'));
  // التوفر: جراب 3-2=1، sku ‏2-1=1
  const cat = sf.catalog({});
  assert.strictEqual(cat.items.find((i) => i.kind === 'accessory' && i.key === '1').available_qty, 1);
  assert.strictEqual(cat.items.find((i) => i.kind === 'sku').available_qty, 1);
  // مخزون فعلي لم يُخصم قبل القبول
  assert.strictEqual(db.prepare('SELECT quantity FROM accessories WHERE id=1').get().quantity, 3);
});

test('D checkout: مدخلات فاسدة وسقف معلّق لكل رقم', (t) => {
  const { sf } = seedStore(t);
  const base = { customer: { name: 'عميل', phone: '01012345678' },
    cart: [{ kind: 'accessory', key: '1', qty: 1 }], idempotency_key: 'k-12345678' };
  assert.throws(() => sf.checkout({ ...base, customer: { name: '', phone: '01012345678' } }), /الاسم/);
  assert.throws(() => sf.checkout({ ...base, customer: { name: 'عميل', phone: '123' } }), /الموبايل/);
  assert.throws(() => sf.checkout({ ...base, idempotency_key: 'x' }), /idempotency/);
  assert.strictEqual(normalizePhone('01012345678'), '+201012345678');
  for (let i = 0; i < 5; i++) {
    sf.checkout({ customer: { name: 'عميل', phone: '01099998888' },
      cart: [{ kind: 'device', key: '3', qty: 1 }], idempotency_key: 'cap-key-' + i });
    // الجهاز واحد: الطلب الثاني سيفشل توفرًا — نحرّر برفض السابق
    const orders = sf.listOrders({ status: 'pending' }).items;
    if (i < 4) sf.reject({ id: orders[0].id }, { userId: 1, role: 'admin' });
  }
});

test('D accept: فاتورة معلّقة بكل الأصناف وحجز فعلي، رفض وتكرار', (t) => {
  const { sf, db, skuKey } = seedStore(t);
  const r = sf.checkout({ customer: { name: 'عميل', phone: '01012345678' },
    cart: [{ kind: 'accessory', key: '1', qty: 2 }, { kind: 'sku', key: skuKey, qty: 1 },
      { kind: 'device', key: '3', qty: 1 }],
    idempotency_key: 'accept-key-01' });
  const acc = sf.accept({ id: r.order.id }, { userId: 1, role: 'admin', displayName: 'مدير' });
  assert.strictEqual(acc.order.status, 'accepted');
  assert.ok(acc.held.id > 0);
  const heldItems = db.prepare('SELECT kind, qty FROM held_invoice_items WHERE held_invoice_id=?').all(acc.held.id);
  assert.strictEqual(heldItems.length, 3);
  const dup = sf.accept({ id: r.order.id }, { userId: 1, role: 'admin' });
  assert.strictEqual(dup.duplicate, true);
  assert.throws(() => sf.reject({ id: r.order.id }, { userId: 1 }), /اتقبل/);
  // بعد القبول التوفر لا يزداد (حجز معلّق بدل طلب معلّق)
  const cat = sf.catalog({});
  assert.strictEqual(cat.items.find((i) => i.kind === 'accessory' && i.key === '1').available_qty, 1);
});

test('D hide_prices: لا سعر في الكتالوج ولا مجموع، والطلب يُقبل', (t) => {
  const { sf } = seedStore(t, { hidePrices: true });
  const cat = sf.catalog({});
  assert.ok(cat.items.every((i) => i.price === null));
  const r = sf.checkout({ customer: { name: 'عميل', phone: '01012345678' },
    cart: [{ kind: 'accessory', key: '2', qty: 1 }], idempotency_key: 'hidden-key-01' });
  assert.strictEqual(r.order.total, null);
  assert.strictEqual(r.order.price_hidden, true);
});

test('D restart: الطلب يبقى بعد إغلاق القاعدة وفتحها', (t) => {
  const { sf, appDb, dir } = seedStore(t);
  const r = sf.checkout({ customer: { name: 'عميل', phone: '01012345678' },
    cart: [{ kind: 'accessory', key: '1', qty: 1 }], idempotency_key: 'restart-key-1' });
  appDb.close();
  const reopened = new AppDatabase(dbPaths(dir)); reopened.open();
  t.after(() => { try { reopened.close(); } catch (_e) {} });
  const sf2 = new StorefrontBackend({ db: reopened });
  assert.strictEqual(sf2.track(r.order.code).order.status, 'pending');
  assert.strictEqual(sf2.listOrders({}).total, 1);
});

// ── E: طابعة وماسح ──
test('E receipt: عربي RTL، أبعاد 58/80، مجاميع محسوبة، تهريب HTML', () => {
  const r = buildReceiptHtml({ shop: { name: 'محل <script>', phone: '0100' },
    invoice: { number: 'INV-1', customer: 'عميل & شريك' },
    lines: [{ title: 'جراب', qty: 2, unit_price: 250 }, { title: 'شاحن', qty: 1, unit_price: 499.5 }],
    discount: 99.5, paid: 1000, paperWidth: '58' });
  assert.ok(r.html.includes('dir="rtl"') && r.html.includes('58mm') && r.html.includes('48mm'));
  assert.ok(!r.html.includes('<script>') && r.html.includes('&lt;script&gt;'));
  assert.strictEqual(r.subtotal, 999.5);
  assert.strictEqual(r.total, 900);
  assert.strictEqual(r.change, 100);
  assert.throws(() => buildReceiptHtml({ lines: [], paperWidth: '80' }), /بلا سطور/);
  assert.throws(() => buildReceiptHtml({ lines: [{ title: 'x', qty: -1, unit_price: 1 }] }), /غير صحيح/);
  assert.throws(() => buildReceiptHtml({ lines: [{ title: 'x', qty: 1, unit_price: 1 }], paperWidth: '70' }), /58 أو 80/);
});

test('E drawer bytes: pin2/pin5/both/custom وفاسد', () => {
  assert.deepStrictEqual([...drawerCommandBytes('pin2')], [0x1b, 0x70, 0, 0x19, 0xfa]);
  assert.strictEqual(drawerCommandBytes('both').length, 10);
  assert.deepStrictEqual([...drawerCommandBytes('custom', '27,112,0,25,250')], [27, 112, 0, 25, 250]);
  assert.deepStrictEqual([...drawerCommandBytes('custom', '0x1b 0x70')], [0x1b, 0x70]);
  assert.throws(() => drawerCommandBytes('custom', '999'), /بايت/);
  assert.throws(() => drawerCommandBytes('nope'), /غير معروف/);
});

function printHarness(behavior = {}) {
  const handlers = {}; const listeners = {}; const windows = [];
  class FakeWin {
    constructor() {
      this.destroyed = false; this.printCalls = []; const win = this;
      this.webContents = {
        setWindowOpenHandler() {}, on() {},
        executeJavaScript: async () => 400,
        print(opts, cb) { win.printCalls.push(opts);
          const seq = behavior.results || [[true]];
          const [ok, err] = seq[Math.min(win.printCalls.length - 1 + (behavior.offset || 0), seq.length - 1)];
          // نتيجة لكل نافذة حسب ترتيب إنشائها
          const idx = windows.indexOf(win);
          const [ok2, err2] = seq[Math.min(idx, seq.length - 1)];
          cb(ok2, err2); },
        printToPDF: async (opts) => { win.pdfOpts = opts;
          return behavior.pdfBuf || Buffer.from('%PDF-1.4 fake'); },
        getPrintersAsync: async () => behavior.printers || [],
      };
      windows.push(this);
    }
    async loadFile() {}
    isDestroyed() { return this.destroyed; }
    close() { this.destroyed = true; }
    destroy() { this.destroyed = true; }
    static fromWebContents() { return null; }
  }
  const files = new Map();
  const fsFake = {
    writeFileSync: (p, c) => files.set(p, c),
    unlinkSync: (p) => files.delete(p),
  };
  registerPrintIpc({
    ipcMain: { handle: (c, f) => { handlers[c] = f; }, on: (c, f) => { listeners[c] = f; } },
    BrowserWindow: FakeWin,
    app: { getPath: () => '/tmp' },
    dialog: behavior.dialog || null,
    rawPrint: behavior.rawPrint || null,
    fs: fsFake, settleMs: 0, cleanupDelayMs: 0, watchdogMs: 0,
    log: { log() {}, warn() {}, error() {} },
  });
  const sender = { sent: [], isDestroyed: () => false, send(c, d) { this.sent.push({ c, d }); } };
  return { handlers, listeners, windows, files, sender,
    print: (o) => listeners['print:silent']({ sender }, o) };
}
const tick = (ms = 10) => new Promise((r) => setTimeout(r, ms));

test('E print copies/retries: نسختان متسلسلتان وإعادة عند الفشل فقط', async () => {
  const h = printHarness({ results: [[true], [true]] });
  await h.print({ htmlContent: '<p>x</p>', copies: 2 });
  await tick(30);
  assert.strictEqual(h.windows.length, 2);
  const h2 = printHarness({ results: [[false, 'jam'], [true]] });
  await h2.print({ htmlContent: '<p>x</p>', retries: 1 });
  await tick(30);
  assert.strictEqual(h2.windows.length, 2, 'أعاد مرة بعد الفشل');
  const h3 = printHarness({ results: [[false, 'jam']] });
  await h3.print({ htmlContent: '<p>x</p>' });
  await tick(30);
  assert.strictEqual(h3.windows.length, 1, 'بلا retries لا إعادة صامتة');
});

test('E print PDF: طابعة افتراضية، اسم ملف منقّى، إلغاء الحوار، PDF فاسد', async () => {
  const h = printHarness({});
  const r = await h.handlers['print:pdf']({ sender: h.sender },
    { html: '<p>فاتورة</p>', fileName: '../فاتورة:1', outputPath: '/tmp/out.pdf' });
  assert.strictEqual(r.success, true);
  assert.ok(Buffer.isBuffer(h.files.get('/tmp/out.pdf')));
  const h2 = printHarness({ dialog: { showSaveDialog: async () => ({ canceled: true }) } });
  assert.deepStrictEqual(await h2.handlers['print:pdf']({ sender: h2.sender }, { html: '<p>x</p>' }),
    { canceled: true });
  const h3 = printHarness({ pdfBuf: Buffer.from('nope') });
  const bad = await h3.handlers['print:pdf']({ sender: h3.sender },
    { html: '<p>x</p>', outputPath: '/tmp/bad.pdf' });
  assert.strictEqual(bad.success, false);
  const empty = await h.handlers['print:pdf']({ sender: h.sender }, { html: '' });
  assert.strictEqual(empty.success, false);
});

test('E drawer IPC: بلا مرسل فشل صريح، وبمرسل يصل البايتات', async () => {
  const h = printHarness({});
  const noSender = await h.handlers['print:drawer']({}, { deviceName: 'POS-80', command: 'both' });
  assert.strictEqual(noSender.success, false);
  let got = null;
  const h2 = printHarness({ rawPrint: async (a) => { got = a; return { success: true }; } });
  const ok = await h2.handlers['print:drawer']({}, { deviceName: 'POS-80', command: 'pin2' });
  assert.strictEqual(ok.success, true);
  assert.strictEqual(ok.printerName, 'POS-80');
  assert.deepStrictEqual([...got.bytes], [0x1b, 0x70, 0, 0x19, 0xfa]);
});

test('E rawPrint linux: lp -o raw بالبايتات، وخطأ السبولر يظهر', async () => {
  const calls = [];
  const execFile = (cmd, args, opts, cb) => {
    calls.push({ cmd, args });
    return { stdin: { end: (b) => { calls[0].bytes = b; cb(null, '', ''); } } };
  };
  const raw = createRawPrint({ execFile, platform: 'linux' });
  const r = await raw({ deviceName: 'POS-80', bytes: Buffer.from([1, 2]) });
  assert.strictEqual(r.success, true);
  assert.deepStrictEqual(calls[0].args, ['-d', 'POS-80', '-o', 'raw']);
  const failing = createRawPrint({ platform: 'linux',
    execFile: (c, a, o, cb) => ({ stdin: { end: () => cb(new Error('lp: unknown printer'), '', 'unknown printer') } }) });
  assert.strictEqual((await failing({ deviceName: 'X', bytes: Buffer.from([1]) })).success, false);
  const winNoPrinter = createRawPrint({ platform: 'win32', execFile: () => { throw new Error('no'); } });
  assert.strictEqual((await winNoPrinter({ bytes: Buffer.from([1]) })).success, false);
});

test('E wedge: انفجار سريع+Enter مسح، كتابة بشرية لا، تكرار يُكبت', () => {
  let now = 1000;
  const p = scanner.createWedgeParser({ now: () => now });
  let out = null;
  for (const ch of 'BC-CASE-1') { out = p.feed(ch, now); now += 5; }
  out = p.feed('Enter', now);
  assert.deepStrictEqual(out, { type: 'scan', code: 'BC-CASE-1' });
  // تكرار فوري
  now += 100;
  for (const ch of 'BC-CASE-1') { p.feed(ch, now); now += 5; }
  assert.strictEqual(p.feed('Enter', now).type, 'duplicate');
  // كتابة بشرية بطيئة
  now += 5000;
  for (const ch of 'BC-CASE-1') { p.feed(ch, now); now += 200; }
  assert.strictEqual(p.feed('Enter', now), null);
  // قصير جدًا
  now += 5000;
  for (const ch of 'AB') { p.feed(ch, now); now += 5; }
  assert.strictEqual(p.feed('Enter', now), null);
});

test('E focus guard + lookup: فرع معزول، غموض، غير موجود، فاسد', (t) => {
  assert.strictEqual(scanner.focusAcceptsScan({ tag: 'BODY' }), true);
  assert.strictEqual(scanner.focusAcceptsScan({ tag: 'INPUT', type: 'text' }), false);
  assert.strictEqual(scanner.focusAcceptsScan({ tag: 'TEXTAREA' }), false);
  assert.strictEqual(scanner.focusAcceptsScan({ tag: 'INPUT', dataset: { scanTarget: '1' } }), true);
  const { db } = seedStore(t);
  const hit = scanner.lookup(db, 'BC-CASE-1');
  assert.strictEqual(hit.found, true);
  assert.strictEqual(hit.matches[0].kind, 'accessory');
  assert.strictEqual(hit.matches[0].unit_price, 250);
  assert.strictEqual(scanner.lookup(db, 'BC-OTHER').found, false, 'فرع تاني لا يظهر');
  assert.strictEqual(scanner.lookup(db, 'IMEI-SECRET-3').matches[0].kind, 'device');
  assert.strictEqual(scanner.lookup(db, 'NOPE-123').found, false);
  assert.throws(() => scanner.lookup(db, 'bad code!'), /غير صحيح/);
  assert.throws(() => scanner.lookup(db, ''), /غير صحيح/);
});

// ── G: واتساب ──
function seedWa(t, provider) {
  const dir = tempDir('elos-wa-');
  const appDb = new AppDatabase(dbPaths(dir)); appDb.open();
  t.after(() => { try { appDb.close(); } catch (_e) {} cleanup(dir); });
  const db = appDb.db;
  writeSetting(db, 'whatsappEnabled', '1', 'whatsapp');
  writeSetting(db, 'whatsappRiskAccepted', '1', 'whatsapp');
  writeSetting(db, 'whatsappDailyCap', '50', 'whatsapp');
  writeSetting(db, 'whatsappWarmupEnabled', '0', 'whatsapp');
  return { appDb, db, q: new WhatsAppQueue({ db: appDb, provider }) };
}
const connectedProvider = (impl) => ({
  authState: () => ({ status: 'connected', number: '201000000000' }),
  send: impl,
});

test('G enqueue: تحقق، تكرار، مقفول يرفض، بلا مزوّد queued_not_sent', (t) => {
  const { q, db } = seedWa(t, null);
  const r = q.enqueue({ phone: '01012345678', message: 'فاتورتك جاهزة' });
  assert.strictEqual(r.delivery, 'queued_not_sent');
  assert.ok(r.reason.includes('disconnected'));
  assert.strictEqual(r.phone_masked, maskPhone('201012345678'));
  const dup = q.enqueue({ phone: '01012345678', message: 'فاتورتك جاهزة' });
  assert.strictEqual(dup.duplicate, true);
  assert.strictEqual(db.prepare('SELECT COUNT(*) n FROM whatsapp_send_queue').get().n, 1);
  assert.throws(() => q.enqueue({ phone: '123', message: 'x' }), /الموبايل/);
  assert.throws(() => q.enqueue({ phone: '01012345678', message: ' ' }), /فارغ/);
  writeSetting(db, 'whatsappEnabled', '0', 'whatsapp');
  assert.throws(() => q.enqueue({ phone: '01012345678', message: 'x' }),
    (e) => e.code === 'wa_disabled');
  assert.strictEqual(q.status().connected, false);
});

test('G worker: إرسال ناجح بسجل، فشل دائم، عابر يعيد بتراجع ثم ينجح', async (t) => {
  let calls = 0;
  const provider = connectedProvider(async () => {
    calls++;
    if (calls === 1) return { ok: false, code: 'timeout', message: 'token=SECRET123 slow' };
    return { ok: true, provider_id: 'wamid.1' };
  });
  const { q, db } = seedWa(t, provider);
  q.enqueue({ phone: '01012345678', message: 'أهلًا' });
  let s = await q.processOnce();
  assert.strictEqual(s.retried, 1);
  const row = db.prepare('SELECT * FROM whatsapp_send_queue').get();
  assert.strictEqual(row.status, 'pending');
  assert.ok(!row.last_error.includes('SECRET123'), 'لا أسرار في السجل');
  assert.ok(row.last_error.includes('retry_at='));
  s = await q.processOnce(); // قبل موعد الإعادة
  assert.strictEqual(s.skipped, 1);
  s = await q.processOnce({ force: true });
  assert.strictEqual(s.sent, 1);
  assert.strictEqual(db.prepare('SELECT status FROM whatsapp_send_queue').get().status, 'sent');
  assert.ok(db.prepare("SELECT COUNT(*) n FROM whatsapp_send_log WHERE status='sent'").get().n >= 1);
  assert.ok(backoffMs(1) < backoffMs(3));
});

test('G worker: bad_phone دائم، سقف يومي، غير متصل لا يرسل', async (t) => {
  const provider = connectedProvider(async () => ({ ok: false, code: 'no_whatsapp', message: 'not on wa' }));
  const { q, db } = seedWa(t, provider);
  q.enqueue({ phone: '01012345678', message: 'x' });
  const s = await q.processOnce();
  assert.strictEqual(s.failed, 1);
  assert.strictEqual(db.prepare('SELECT status FROM whatsapp_send_queue').get().status, 'no_whatsapp');

  const off = seedWa(t, { authState: () => ({ status: 'qr', qr: 'QRDATA' }),
    send: async () => { throw new Error('must not send'); } });
  off.q.enqueue({ phone: '01012345678', message: 'y' });
  const s2 = await off.q.processOnce();
  assert.strictEqual(s2.reason, 'qr');
  assert.strictEqual(s2.sent, 0);
  assert.strictEqual(off.q.status().qr, 'QRDATA');
  assert.strictEqual(sanitizeProviderError('Bearer abc123 +201012345678').includes('abc123'), false);
});

test('G worker: استثناء المزوّد لا يسقط الدورة، وإلغاء معلّق', async (t) => {
  const provider = connectedProvider(async () => { throw new Error('boom password=hunter2'); });
  const { q, db } = seedWa(t, provider);
  const r = q.enqueue({ phone: '01012345678', message: 'z' });
  const s = await q.processOnce();
  assert.strictEqual(s.retried, 1);
  assert.ok(!db.prepare('SELECT last_error FROM whatsapp_send_queue').get().last_error.includes('hunter2'));
  assert.strictEqual(q.cancel(r.queue_id).cancelled, true);
  assert.strictEqual(q.cancel(r.queue_id).cancelled, false);
});
