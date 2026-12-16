'use strict';

/**
 * اختبارات العملاء — t64..t66 (المرحلة 8 · القسم B).
 *
 * ما يُقاس هنا هو ما نُقل عن الأصل، لا ما اخترناه:
 *   الاسم إلزامي ≤ 100 حرف                db.js:12929
 *   الهاتف اختياري، وفريد على النشطين      db.js:12932-12944
 *   الفئة والنوع من قائمة مغلقة            db.js:12947-12948
 *   العنوان ≤ 200 حرف                      db.js:12952
 *   صف القائمة: الاسم · الهاتف · العنوان · الرصيد · عدد الفواتير · تاريخ
 *                                          clients.html:1480-1487
 *
 * كل اختبار يبدأ بكتلة FIXTURE / ADDS، وكل قياس يُقرأ باستعلام مستقل عن
 * الكود الذي كتب الصف.
 */

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');

const { AppDatabase } = require('../src/db');
const { SliceBackend } = require('../src/backend/slice');
const { ReturnBackend } = require('../src/backend/returns');
const { DeviceBackend } = require('../src/backend/devices');
const { ClientBackend } = require('../src/backend/clients');
const { InventoryBackend } = require('../src/backend/inventory');
const { CHANNELS, registerIpc } = require('../src/main/ipc');
const { tempDir, dbPaths, cleanup, fakeIpc, vendorSources } = require('./helpers');

const ROOT = path.join(__dirname, '..');

const SEED = { name: 'كابل شحن Type-C', purchasePrice: 25, salePrice: 40, openingQty: 10 };

const PHONE = {
  type: 'Apple',
  model: 'iPhone 13',
  storage: '128GB',
  color: 'أسود',
  condition: 'used',
  imei1: '356789012345678',
  purchaseCost: 500,
  expectedPrice: 700,
};

function fresh(fn) {
  const dir = tempDir('elos-clients-');
  const { dbPath, metaPath } = dbPaths(dir);
  const app = new AppDatabase({ dbPath, metaPath });
  app.open();
  const slice = new SliceBackend({ db: app });
  const returns = new ReturnBackend({ db: app });
  const devices = new DeviceBackend({ db: app });
  const clients = new ClientBackend({ db: app });
  const inventory = new InventoryBackend({ db: app });
  slice.provision();
  try {
    return fn({ app, slice, returns, devices, clients, inventory, dbPath, dir });
  } finally {
    app.close();
    cleanup(dir);
  }
}

function raw(dbPath, sql, params = []) {
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try { return db.prepare(sql).get(...params); } finally { db.close(); }
}

function rawAll(dbPath, sql, params = []) {
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try { return db.prepare(sql).all(...params); } finally { db.close(); }
}

// ══════════════════════════════════════════════════════════════════
// t64 — قواعد العميل: الاسم، الهاتف الفريد، الفئة، النوع
// ══════════════════════════════════════════════════════════════════

test('t64 — عميل جديد: الاسم إلزامي، والهاتف فريد بعد التطبيع، والفئة والنوع من قائمة مغلقة', () => {
  // FIXTURE  قاعدة فارغة
  // ADDS     (أ) عميل باسم فقط  ⇒  صف واحد، phone NULL، category regular، sales
  //          (ب) بلا اسم ⇒ E_INVALID_INPUT بلا صف · اسم 101 حرف ⇒ رفض
  //          (ج) هاتف «0100-123 4567» يُطبَّع إلى 01001234567، وتكراره يُرفض
  //              بـE_CLIENT_PHONE_EXISTS ومعه العميل القائم في details
  //          (د) فئة أو نوع خارج القائمة ⇒ رفض بلا صف
  //          (هـ) عنوان 201 حرف ⇒ رفض · هاتف 5 أرقام ⇒ رفض
  fresh(({ clients, dbPath }) => {
    const a = clients.create({ name: '  أحمد   علي  ' });
    assert.strictEqual(a.name, 'أحمد علي', 'الاسم يُنقّى ويُطوى فراغه');
    assert.strictEqual(a.phone, null, 'الهاتف اختياري');
    assert.strictEqual(a.category, 'regular', 'الفئة الافتراضية');
    assert.strictEqual(a.clientType, 'sales', 'النوع الافتراضي');
    assert.strictEqual(a.balance, 0);
    assert.strictEqual(a.invoiceCount, 0);
    assert.deepStrictEqual(a.invoices, [], 'لا فواتير بعد');

    const row = raw(dbPath, 'SELECT * FROM clients WHERE id = ?', [a.clientId]);
    assert.strictEqual(row.is_active, 1, 'العميل يُنشأ نشطًا');
    assert.strictEqual(Number(row.branch_id), 1);
    assert.strictEqual(Number(row.opening_balance), 0);
    assert.ok(row.created_at, 'تاريخ الإضافة مكتوب');

    // (ب) الاسم
    assert.throws(() => clients.create({ name: '   ' }), (e) => e.code === 'E_INVALID_INPUT');
    assert.throws(() => clients.create({ name: 'x'.repeat(101) }), (e) => e.code === 'E_INVALID_INPUT');
    assert.strictEqual(rawAll(dbPath, 'SELECT id FROM clients').length, 1, 'لا صف اخترع نفسه');

    // (ج) الهاتف: تطبيع ثم تفرّد
    const b = clients.create({ name: 'منى', phone: '0100-123 4567' });
    assert.strictEqual(b.phone, '01001234567', 'الفواصل والمسافات تُزال');

    let dup = null;
    assert.throws(
      () => clients.create({ name: 'منى الثانية', phone: '01001234567' }),
      (e) => {
        dup = e;
        return e.code === 'E_CLIENT_PHONE_EXISTS';
      }
    );
    assert.strictEqual(dup.details.existingClient.id, b.clientId, 'الرفض يسمّي العميل القائم');
    assert.strictEqual(dup.details.existingClient.name, 'منى');
    assert.strictEqual(dup.details.phone, '01001234567');

    // (د) الفئة والنوع
    assert.throws(() => clients.create({ name: 'س', category: 'gold' }), (e) => e.code === 'E_INVALID_INPUT');
    assert.throws(() => clients.create({ name: 'س', clientType: 'retail' }), (e) => e.code === 'E_INVALID_INPUT');

    // (هـ) الحدود
    assert.throws(() => clients.create({ name: 'س', address: 'x'.repeat(201) }), (e) => e.code === 'E_INVALID_INPUT');
    assert.throws(() => clients.create({ name: 'س', phone: '12345' }), (e) => e.code === 'E_INVALID_INPUT');

    assert.strictEqual(rawAll(dbPath, 'SELECT id FROM clients').length, 2, 'عميلان فقط: أحمد ومنى');
  });
});

// ══════════════════════════════════════════════════════════════════
// t65 — البيعة تحمل العميل، والدليل يعرض أعمدة قائمتهم
// ══════════════════════════════════════════════════════════════════

test('t65 — البيعة تُربط بالعميل: عمود client_id ولقطة الاسم، والدليل يعرض الفواتير', () => {
  // FIXTURE  عميل «أحمد علي» · صنف 10 وحدات بـ40 · جهاز بتكلفة 500 وسعر 700
  // ADDS     بيعة إكسسوار بكمية 1 ومعها clientId  ⇒  ACC-000001
  //          بيعة جهاز ومعها clientId              ⇒  SAL-000001
  //          ⇒ accessory_movements.client_id/client_name/client_phone مكتوبة
  //          ⇒ sales.client_id مكتوب
  //          ⇒ الدليل: invoiceCount 2، وget يعيد فاتورتين بالنوع
  //          (ب) عميل غير موجود: الرفض بلا حركة ولا بيعة، والجهاز يبقى in_stock
  //          (ج) صفّان آجلان يُكتبان في القاعدة مباشرةً (الواجهة ترفض الآجل):
  //              الرصيد = مجموع المتبقي من الجدولين — لا صفرًا مزروعًا
  fresh(({ app, slice, devices, clients, dbPath }) => {
    const c = clients.create({ name: 'أحمد علي', phone: '01001234567', address: 'المعادي' });
    const it = slice.createItem(SEED);
    const dev = devices.createDevice(PHONE);

    // (أ) الإكسسوار: العمود واللقطة
    const acc = slice.createSale({ itemId: it.itemId, quantity: 1, unitPrice: 40, clientId: c.clientId });
    assert.strictEqual(acc.clientId, c.clientId);
    assert.strictEqual(acc.clientName, 'أحمد علي');

    const mv = raw(dbPath, 'SELECT * FROM accessory_movements WHERE id = ?', [acc.saleId]);
    assert.strictEqual(Number(mv.client_id), c.clientId, 'الحركة تحمل client_id');
    assert.strictEqual(mv.client_name, 'أحمد علي', 'ولقطة الاسم');
    assert.strictEqual(mv.client_phone, '01001234567', 'ولقطة الهاتف');

    // الجهاز: sales.client_id
    const sal = devices.sellDevice({ deviceId: dev.deviceId, sellPrice: 700, clientId: c.clientId });
    assert.strictEqual(sal.clientId, c.clientId);
    assert.strictEqual(sal.clientName, 'أحمد علي');
    const srow = raw(dbPath, 'SELECT * FROM sales WHERE id = ?', [sal.saleId]);
    assert.strictEqual(Number(srow.client_id), c.clientId, 'البيعة تحمل client_id');

    // الدليل: عدد الفواتير ورصيد صفر (لا آجل في هذه الشريحة)
    const one = clients.get(c.clientId);
    assert.strictEqual(one.invoiceCount, 2, 'فاتورتان: جهاز وإكسسوار');
    assert.strictEqual(one.balance, 0, 'مدفوعتان بالكامل');
    assert.deepStrictEqual(
      Array.from(one.invoices.map((i) => i.kind)).sort(),
      ['accessory', 'device'],
      'الفاتورتان بنوعيهما'
    );

    const listed = clients.list({ q: '' });
    assert.strictEqual(listed.length, 1);
    assert.strictEqual(listed[0].invoiceCount, 2);

    // (ب) عميل غير موجود: لا حركة ولا بيعة ولا حالة تتغير
    const movementsBefore = rawAll(dbPath, 'SELECT id FROM accessory_movements').length;
    assert.throws(
      () => slice.createSale({ itemId: it.itemId, quantity: 1, unitPrice: 40, clientId: 9999 }),
      (e) => e.code === 'E_NOT_FOUND'
    );
    assert.strictEqual(
      rawAll(dbPath, 'SELECT id FROM accessory_movements').length,
      movementsBefore,
      'الرفض قبل أي كتابة'
    );

    assert.throws(
      () => devices.sellDevice({ deviceId: devices.createDevice({ ...PHONE, imei1: '222222222222222' }).deviceId, sellPrice: 700, clientId: 9999 }),
      (e) => e.code === 'E_NOT_FOUND'
    );
    const stillInStock = raw(dbPath, "SELECT COUNT(*) c FROM devices WHERE status = 'in_stock'").c;
    assert.strictEqual(Number(stillInStock), 1, 'الجهاز الثاني ما زال في المخزون');
    assert.strictEqual(rawAll(dbPath, 'SELECT id FROM sales').length, 1, 'بيعة واحدة فقط');

    // (ج) الرصيد يُحسب من الجدولين، لا يُزرع صفرًا.
    // البيع الآجل مرفوض في هذه الشريحة، فالطريق الوحيد لإثبات أن العمود
    // معادلة — لا قيمة ثابتة — هو صفّان يُكتبان في القاعدة مباشرةً. الشاشة
    // تعرض الرقم كما يصل؛ وهذا يقيس من أين يأتي.
    app.db.prepare(
      `INSERT INTO sales (device_id, sell_price, discount, paid_now, invoice_number,
                          client_id, status, branch_id, created_at)
       VALUES (?, 700, 0, 400, 'SAL-900001', ?, 'completed', 1, datetime('now','localtime'))`
    ).run(dev.deviceId, c.clientId);

    app.db.prepare(
      `INSERT INTO accessory_movements (accessory_id, type, quantity, quantity_before,
                                        quantity_after, unit_price, total_price, paid_amount,
                                        client_id, invoice_number, branch_id, created_at)
       VALUES (?, 'sale', -2, 10, 8, 40, 80, 30, ?, 'ACC-900001', 1, datetime('now','localtime'))`
    ).run(it.itemId, c.clientId);

    const owed = clients.get(c.clientId);
    assert.strictEqual(owed.balance, 350, 'متبقي 300 من الجهاز + 50 من الإكسسوار');
    assert.strictEqual(owed.invoiceCount, 4, 'فاتورتان نقديتان + صفّان آجلان');
    assert.strictEqual(clients.list({ q: '' })[0].balance, 350, 'والقائمة تعرض نفس الرقم');
  });
});

// ══════════════════════════════════════════════════════════════════
// t66 — الدليل من الشاشة: قنوات IPC، البحث العربي، والاختيار في شاشة البيع
// ══════════════════════════════════════════════════════════════════

test('t66 — الدليل عبر IPC: بحث عربي مُطبَّع، صفوف بأعمدة قائمتهم، وشاشة البيع تختار من الدليل', () => {
  // FIXTURE  ثلاثة عملاء: «أحمد علي» · «منى» (VIP) · «سعيد»
  // ADDS     (أ) البحث «احمد» بلا همزة يجد «أحمد علي»
  //          (ب) صف IPC يحمل أعمدة قائمتهم: الاسم والهاتف والعنوان والرصيد
  //              نصًّا وعدد الفواتير وتاريخ الإضافة
  //          (ج) sale عبر IPC مع clientId يعيد clientName
  //          (د) شاشة البيع تقرأ من client:list وتُرسل clientId — فحص ساكن
  fresh(({ app, slice, returns, devices, clients, inventory, dbPath }) => {
    const a = clients.create({ name: 'أحمد علي', phone: '01001234567', address: 'المعادي' });
    clients.create({ name: 'منى', phone: '01112223334', category: 'vip' });
    clients.create({ name: 'سعيد', phone: '01223334445' });

    const ipc = fakeIpc();
    registerIpc(ipc, { session: () => ({ userId: 1, username: 'owner', role: 'admin' }), backend: () => ({ app, slice, returns, devices, clients, inventory }) });

    // (أ) البحث بالتطبيع العربي
    const found = ipc.invoke(CHANNELS.clientList, { q: 'احمد' });
    assert.strictEqual(found.ok, true, JSON.stringify(found));
    assert.deepStrictEqual(Array.from(found.data.clients.map((c) => c.name)), ['أحمد علي'],
      '«احمد» تجد «أحمد»');
    const all = ipc.invoke(CHANNELS.clientList, { q: '' });
    assert.strictEqual(all.data.count, 3);

    // (ب) صف القائمة: كل عمود يصل جاهزًا
    const row = all.data.clients.find((c) => c.id === a.clientId);
    assert.strictEqual(row.name, 'أحمد علي');
    assert.strictEqual(row.phone, '01001234567');
    assert.strictEqual(row.address, 'المعادي');
    assert.strictEqual(row.categoryLabel, 'عادي');
    assert.strictEqual(row.clientTypeLabel, 'مبيعات');
    assert.strictEqual(row.balanceText, '0.00', 'الرصيد نصًّا بمنازل العملة');
    assert.strictEqual(row.invoiceCount, 0);
    assert.ok(row.createdAt, 'تاريخ الإضافة');
    assert.ok(row.searchText.includes('01001234567'), 'سطر بحث جاهز للشاشة');

    // (ج) البيع من الدليل
    const it = slice.createItem(SEED);
    const sold = ipc.invoke(CHANNELS.sale, {
      accessoryId: it.itemId,
      quantity: 1,
      paymentMethod: 'cash',
      clientId: a.clientId,
    });
    assert.strictEqual(sold.ok, true, JSON.stringify(sold));
    assert.strictEqual(sold.data.clientName, 'أحمد علي', 'الفاتورة تحمل اسم العميل');

    const after = ipc.invoke(CHANNELS.clientGet, a.clientId);
    assert.strictEqual(after.ok, true, JSON.stringify(after));
    assert.strictEqual(after.data.invoiceCount, 1);
    assert.strictEqual(after.data.invoices[0].invoiceNumber, sold.data.invoiceNumber);

    // (د) الشاشة التي نشحنها تقرأ الدليل من المسار الذي نفّذناه
    // كان هنا فحص لـ`pages/sale.js` عندنا: تقرأ `client:list` وتُرسل معرّف
    // الاختيار. الشجرة صارت شجرتهم، فالفحص صار على ملفهم — وهو أقوى: يُثبت
    // أن المسار الذي نفّذناه (`/clients`) هو ما تناديه الشاشة فعلًا، لا مسار
    // اخترناه من عندنا. وt74 يفحص الاتجاه المقابل: كل مسار منفّذ يُنادى.
    const sources = vendorSources();
    const readsDirectory = sources.filter((s) => /elos-db:\/\/clients\?all=1/.test(s.src));
    assert.ok(readsDirectory.length > 0,
      'لا شاشة في الشجرة تقرأ الدليل كاملًا من elos-db://clients?all=1');
    const sendsClientId = sources.filter((s) => /client_id:\s*[^,\n}]*[Cc]lient/.test(s.src));
    assert.ok(sendsClientId.length > 0, 'ولا طلب بيع يحمل client_id');

    assert.strictEqual(rawAll(dbPath, 'SELECT id FROM clients').length, 3, 'ثلاثة عملاء: لا صف زائد');
  });
});
