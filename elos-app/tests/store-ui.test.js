'use strict';
/** S5 — واجهة المتجر المملوكة: تنقّل بالصلاحية، شارة، عزل فروع. */
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { tempDir, dbPaths, cleanup } = require('./helpers');
const { navVisibility, shouldStopPolling } = require('../src/owned-ui/store/badge');
const { AppDatabase } = require('../src/db');
const { StoreRequestsBackend } = require('../src/backend/store-requests');

const ROOT = path.join(__dirname, '..');
const perms = (inv, sales) => ({ resources: {
  inventory: { read: inv }, sales: { read: sales } } });

test('S5 nav: مخزون فقط → متجر والشارة عليه', () => {
  assert.deepStrictEqual(navVisibility(perms(true, false), 'manager'),
    { store: true, requests: false, badgeOn: 'store' });
});
test('S5 nav: مبيعات فقط → طلبات والشارة عليها', () => {
  assert.deepStrictEqual(navVisibility(perms(false, true), 'cashier'),
    { store: false, requests: true, badgeOn: 'requests' });
});
test('S5 nav: الاتنين → متجر بس (قاعدة 4.3.1)', () => {
  assert.deepStrictEqual(navVisibility(perms(true, true), 'manager'),
    { store: true, requests: false, badgeOn: 'store' });
});
test('S5 nav: ولا واحدة → لا عناصر؛ أدمن → متجر', () => {
  assert.deepStrictEqual(navVisibility(perms(false, false), 'viewer'),
    { store: false, requests: false, badgeOn: null });
  assert.deepStrictEqual(navVisibility(null, 'admin'),
    { store: true, requests: false, badgeOn: 'store' });
});
test('S5 badge poll يقف على 401/403/404 بس', () => {
  assert.ok(shouldStopPolling(401) && shouldStopPolling(403) && shouldStopPolling(404));
  assert.ok(!shouldStopPolling(500) && !shouldStopPolling(429) && !shouldStopPolling(undefined));
});
test('S5 main يقدّم __owned ويحقن badge ويرسل store-requests:changed', () => {
  const main = fs.readFileSync(path.join(ROOT, 'src/main/main.js'), 'utf8');
  assert.ok(main.includes("url.pathname.startsWith('/__owned/')"));
  assert.ok(main.includes('<script src="app://elos/__owned/badge.js"></script>'));
  assert.ok(main.includes("win.webContents.send('store-requests:changed', payload)"));
  const preload = fs.readFileSync(path.join(ROOT, 'src/preload/preload.js'), 'utf8');
  assert.ok(preload.includes("exposeInMainWorld('storeBridge'"));
  assert.ok(preload.includes("ipcRenderer.on('store-requests:changed'"));
  // بوابة الشبكة: لا fetch ولا رابط wa.me في واجهتنا — IPC فقط.
  const ui = fs.readFileSync(path.join(ROOT, 'src/owned-ui/store/store.js'), 'utf8')
    + fs.readFileSync(path.join(ROOT, 'src/owned-ui/store/badge.js'), 'utf8');
  assert.ok(!/\bfetch\s*\(/.test(ui), 'fetch في الواجهة المملوكة يكسر بوابة الشبكة');
  assert.ok(!ui.includes('wa.me'), 'رابط wa.me في الواجهة يكسر t53');
  assert.ok(preload.includes("ipcRenderer.invoke('store:api'"));
  assert.ok(preload.includes("ipcRenderer.invoke('store:open-whatsapp'"));
  assert.ok(main.includes('STORE_API_ROUTES'));
  assert.ok(main.includes("ipcMain.handle('store:api'"));
});
test('S5 الواجهة تنادي مسارات المتجر الـ11 فعلًا', () => {
  const ui = fs.readFileSync(path.join(ROOT, 'src/owned-ui/store/store.js'), 'utf8')
    + fs.readFileSync(path.join(ROOT, 'src/owned-ui/store/badge.js'), 'utf8');
  for (const r of ['store/settings', 'store/summary', 'store/items', 'store/listing',
    'store/listings-bulk', 'store/photos', 'store-requests', 'store-requests/count',
    'store-requests/candidates', 'store-requests/accept', 'store-requests/reject']) {
    assert.ok(ui.includes(r), `الواجهة لا تنادي ${r}`);
  }
});
test('S5 عزل فروع: اسم/رقم زائر فرع تاني لا يظهر ولا يُقبل ولا يُرفض', () => {
  const dir = tempDir('elos-s5-');
  const appDb = new AppDatabase(dbPaths(dir)); appDb.open();
  try {
    const backend = new StoreRequestsBackend({ db: appDb });
    const db = appDb.db;
    const ins = db.prepare(`INSERT INTO store_requests
      (id, code, branch_id, kind, item_key, item_title, item_price, customer_name, customer_phone, status, expires_at)
      VALUES (?, ?, ?, 'accessory', '1', 'جراب', 100, ?, ?, 'pending', datetime('now','localtime','+1 day'))`);
    ins.run('req-own', 'OWN1', 1, 'زائر فرعنا', '01000000001');
    ins.run('req-other', 'OTH1', 2, 'زائر فرع تاني سري', '01099999999');
    const list = backend.list({ status: 'pending' });
    const json = JSON.stringify(list);
    assert.ok(json.includes('زائر فرعنا'));
    assert.ok(!json.includes('زائر فرع تاني سري'), 'اسم زائر الفرع التاني تسرّب');
    assert.ok(!json.includes('01099999999'), 'رقم زائر الفرع التاني تسرّب');
    assert.strictEqual(backend.count().pending, 1);
    assert.throws(() => backend.candidates('req-other'), /مش موجود/);
    assert.throws(() => backend.accept({ id: 'req-other' }, { userId: 1 }), /مش موجود/);
    assert.throws(() => backend.reject({ id: 'req-other' }, { userId: 1 }), /مش موجود/);
    const row = db.prepare("SELECT status FROM store_requests WHERE id='req-other'").get();
    assert.strictEqual(row.status, 'pending', 'طلب الفرع التاني اتعدّل');
  } finally {
    try { appDb.close(); } catch (_e) {}
    cleanup(dir);
  }
});

// ── Audit-D (modules 9-11) regressions ──
test('Audit-D: واجهة الطلبات تبعت UUID نصيًا لا Number(id)', () => {
  const ui = fs.readFileSync(path.join(ROOT, 'src/owned-ui/store/store.js'), 'utf8');
  assert.ok(!ui.includes('Number(id)'), 'Number(UUID)=NaN كان يفشل القبول/الرفض دائمًا');
});
test('Audit-D: تقارير الهامش/التوريد معزولة بالفرع وتتحقق من المدخلات', () => {
  const { createViews } = require('../src/main/db-views');
  const { ReportsOpsBackend } = require('../src/backend/reports-ops');
  const dir = tempDir('elos-auditD-');
  const appDb = new AppDatabase(dbPaths(dir)); appDb.open();
  try {
    const db = appDb.db;
    db.prepare("INSERT INTO branches (id,code,name,is_hq,is_active) VALUES (1,'HQ','hq',1,1),(2,'B2','b2',0,1)").run();
    db.prepare("INSERT INTO devices (id,type,model,condition,status,branch_id,expected_price,purchase_cost) VALUES (1,'Apple','iPhone','used','sold',2,1000,600),(2,'Apple','iPhone','used','sold',1,100,60)").run();
    db.prepare("INSERT INTO sales (device_id,sell_price,cost_at_sale,branch_id,status,created_at) VALUES (1,1000,600,2,'completed',datetime('now','localtime')),(2,100,60,1,'completed',datetime('now','localtime'))").run();
    const views = createViews({ app: appDb }); views.useBranch(2);
    const rep = new ReportsOpsBackend({ db: appDb, views });
    const margin = rep.pricingMargin(new URL('http://x/reports-pricing-margin'));
    assert.strictEqual(margin.byType.devices.retail.revenue, 1000, 'تسربت مبيعات فرع آخر');
    assert.strictEqual(margin.byType.devices.retail.count, 1);
    assert.throws(() => rep.pricingMargin(new URL('http://x/r?from=2026-02-30')), /نطاق التاريخ/);
    assert.throws(() => rep.itemPurchasesStats(new URL('http://x/r?type=bogus')), /نوع التقرير/);
    assert.throws(() => rep.itemPurchasesStats(new URL('http://x/r?supplier_id=abc')), /المورد/);
    // dashboard date valid in any TZ (Cairo regression)
    assert.deepStrictEqual(views.dashboardKpis(new URL('http://x/d?from=2020-01-02&to=2020-01-03')).period.from, '2020-01-02');
  } finally { try { appDb.close(); } catch (_e) {} cleanup(dir); }
});
test('Audit-D: طلب ستور بسعر ضخم يُقصّ وصفحة ضخمة لا 500', () => {
  const dir = tempDir('elos-auditD-');
  const appDb = new AppDatabase(dbPaths(dir)); appDb.open();
  try {
    const backend = new StoreRequestsBackend({ db: appDb });
    backend.ingest([{ id: '123e4567-e89b-12d3-a456-426614174000', code: 'ABCDEFGHJK', branch_id: 1,
      kind: 'accessory', item_key: '1', item_price: 1e15, customer_name: 'زائر', customer_phone: '0100',
      expires_at: new Date(Date.now() + 3600e3).toISOString() }], 1);
    assert.strictEqual(backend.list({}).items[0].item_price, null);
    assert.strictEqual(backend.list({ status: 'all', page: '99999999999999999999' }).page, 100000);
    assert.throws(() => backend.accept({ id: '123e4567-e89b-12d3-a456-426614174000', unit_price: 1e15 }, { userId: 1 }), /السعر/);
  } finally { try { appDb.close(); } catch (_e) {} cleanup(dir); }
});
test('Audit-D: المثبّت يحزم config الترخيص والطباعة بـCSP', () => {
  const yml = fs.readFileSync(path.join(ROOT, 'electron-builder.yml'), 'utf8');
  assert.ok(yml.includes('config/licence.json') && yml.includes('config/licence-keys.json'));
  const print = fs.readFileSync(path.join(ROOT, 'src/main/print.js'), 'utf8');
  assert.ok(print.includes('Content-Security-Policy'));
});
