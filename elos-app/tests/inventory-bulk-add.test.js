'use strict';

/**
 * 📥📥 إضافة دفعة أجهزة — `db.js:10524`.
 *
 * ما تحرسه هذه المجموعة:
 *   · **العدد**: `common.quantity` صفوف بلا IMEI تأخذ لون الكل، وسقفها 500،
 *     والسقف الكلي 1000.
 *   · **قيمة الصف تغلب المشتركة**: نوع/موديل/سعة/رام/تكلفة/سعر/بطارية/مكان.
 *   · **atomic**: صف مرفوض يُلغي الدفعة كلها (409) ولا يبقى أثر في القاعدة؛
 *     وبلا `atomic` يُضاف ما نجح ويُعاد المرفوض.
 *   · **سجل الشراء للشراء وحده**: `source=manual` من المخزن لا يضخّم
 *     `purchases`، و`skip_purchase_record` يمنع الازدواج مع `purchase-add`.
 */

const test = require('node:test');
const assert = require('node:assert');

const { AppDatabase } = require('../src/db');
const { SliceBackend } = require('../src/backend/slice');
const { DeviceBackend } = require('../src/backend/devices');
const { SettingsBackend } = require('../src/backend/settings');
const { createViews } = require('../src/main/db-views');
const { createAuth } = require('../src/main/auth');
const { createElosDb } = require('../src/main/elos-db');
const { registerSqlFunctions } = require('../src/backend/device-sku');
const { tempDir, dbPaths, cleanup } = require('./helpers');

async function fresh(fn) {
  const dir = tempDir('elos-bulk-');
  const { dbPath, metaPath } = dbPaths(dir);
  const app = new AppDatabase({ dbPath, metaPath });
  app.open();
  const d = app.db;

  d.prepare("INSERT INTO branches (id, code, name, is_hq, is_active) VALUES (1,'HQ','الرئيسية',1,1)").run();
  d.prepare('INSERT OR IGNORE INTO sync_control (id, branch_id) VALUES (1, 1)').run();
  registerSqlFunctions(d);

  const slice = new SliceBackend({ db: app });
  slice.provision();
  const devices = new DeviceBackend({ db: app });
  const settings = new SettingsBackend({ db: app });
  const views = createViews({ app });
  const auth = createAuth({ app });
  auth.provision();
  auth.createUser({ username: 'owner', password: 'owner-1234', role: 'admin' });

  const ctx = { app, slice, devices, settings, views, auth };
  const handle = createElosDb({ backend: () => ctx, counter: () => {} });
  const sid = auth.login({ username: 'owner', password: 'owner-1234' }).sessionId;

  const call = async (route, method = 'GET', body = null) => {
    const res = await handle({
      url: `elos-db://${route}`,
      method,
      text: async () => (body === null ? '' : JSON.stringify(body)),
      headers: new Map([['x-session-id', sid]]),
    });
    return { status: res.status, body: await res.json() };
  };

  d.prepare(`INSERT INTO warehouses (name, type, branch_id, is_active, is_storage_only)
             VALUES ('مخزن الأجهزة', 'devices', 1, 1, 0)`).run();

  try {
    return await fn({ app, d, call });
  } finally {
    app.close();
    cleanup(dir);
  }
}

const countDevices = (d) => d.prepare('SELECT COUNT(*) AS n FROM devices').get().n;

test('t-BULK-1: العدد بلا IMEI يأخذ لون الكل، والمسلسل يتتابع', async () => {
  await fresh(async ({ call, d }) => {
    const res = await call('inventory-bulk-add', 'POST', {
      common: { type: 'iPhone', model: '13', storage: '128', ram: '4', purchase_cost: 5000, expected_price: 7000, quantity: 3, color: 'أسود' },
    });
    assert.strictEqual(res.status, 200, JSON.stringify(res.body));
    assert.strictEqual(res.body.added, 3);
    assert.strictEqual(res.body.failed, 0);
    assert.strictEqual(countDevices(d), 3);

    const rows = d.prepare('SELECT short_code, color, imei1, status, source FROM devices ORDER BY id').all();
    assert.deepStrictEqual(rows.map((r) => r.short_code), ['000001', '000002', '000003']);
    assert.deepStrictEqual(rows.map((r) => r.color), ['أسود', 'أسود', 'أسود']);
    // الأصل يخزّن `''` لا NULL هنا: `(dev.imei1 || '').trim()` يمرّ كما هو.
    assert.deepStrictEqual(rows.map((r) => r.imei1), ['', '', '']);
    assert.strictEqual(rows[0].status, 'in_stock');
    assert.strictEqual(rows[0].source, 'bulk_add');
  });
});

test('t-BULK-2: سقف العدد 500 والكلي 1000', async () => {
  await fresh(async ({ call }) => {
    const over = await call('inventory-bulk-add', 'POST', {
      common: { type: 'iPhone', model: '13', quantity: 501 },
    });
    assert.strictEqual(over.status, 400, JSON.stringify(over.body));
    assert.match(over.body.error, /500/);

    const tooMany = await call('inventory-bulk-add', 'POST', {
      common: { type: 'iPhone', model: '13' },
      devices: Array.from({ length: 1001 }, () => ({})),
    });
    assert.strictEqual(tooMany.status, 400, JSON.stringify(tooMany.body));
    assert.match(tooMany.body.error, /1000/);
  });
});

test('t-BULK-3: قيمة الصف تغلب المشتركة في كل خانة', async () => {
  await fresh(async ({ call, d }) => {
    const res = await call('inventory-bulk-add', 'POST', {
      common: {
        type: 'iPhone', model: '13', storage: '128', ram: '4',
        purchase_cost: 5000, expected_price: 7000, battery_health: 90, location: 'رف A',
      },
      devices: [
        { model: '14', storage: '256', ram: '6', purchase_cost: 8000, expected_price: 11000, battery_health: 77, location: 'رف B', imei1: '900000000000001' },
        { imei1: '900000000000002' },   // يأخذ المشتركة بالكامل
      ],
    });
    assert.strictEqual(res.status, 200, JSON.stringify(res.body));

    const rows = d.prepare('SELECT * FROM devices ORDER BY id').all();
    assert.strictEqual(rows[0].model, '14');
    assert.strictEqual(rows[0].storage, '256');
    assert.strictEqual(rows[0].ram, '6');
    assert.strictEqual(Number(rows[0].purchase_cost), 8000);
    assert.strictEqual(Number(rows[0].expected_price), 11000);
    assert.strictEqual(Number(rows[0].battery_health), 77);
    assert.strictEqual(rows[0].location, 'رف B');

    assert.strictEqual(rows[1].model, '13');
    assert.strictEqual(rows[1].storage, '128');
    assert.strictEqual(Number(rows[1].purchase_cost), 5000);
    assert.strictEqual(Number(rows[1].battery_health), 90);
    assert.strictEqual(rows[1].location, 'رف A');
  });
});

test('t-BULK-4: بلا atomic يُضاف ما نجح، والـIMEI المكرر في errors', async () => {
  await fresh(async ({ call, d }) => {
    d.prepare(`INSERT INTO devices (type, model, status, imei1, branch_id)
               VALUES ('iPhone','12','in_stock','800000000000001',1)`).run();

    const res = await call('inventory-bulk-add', 'POST', {
      common: { type: 'iPhone', model: '13' },
      devices: [
        { imei1: '800000000000002' },                  // ينجح
        { imei1: '800000000000001' },                  // مكرر في المخزون
        { imei1: '800000000000003' },                  // ينجح
      ],
    });
    assert.strictEqual(res.status, 200, JSON.stringify(res.body));
    assert.strictEqual(res.body.added, 2);
    assert.strictEqual(res.body.failed, 1);
    assert.strictEqual(res.body.errors[0].index, 1);
    assert.match(res.body.errors[0].error, /IMEI موجود مسبقاً/);
    assert.strictEqual(countDevices(d), 3, 'جهاز سابق + اثنان جداد');
  });
});

test('t-BULK-5: atomic يُلغي الدفعة كلها ولا يترك أثرًا', async () => {
  await fresh(async ({ call, d }) => {
    d.prepare(`INSERT INTO devices (type, model, status, imei1, branch_id)
               VALUES ('iPhone','12','in_stock','700000000000001',1)`).run();
    const before = countDevices(d);

    const res = await call('inventory-bulk-add', 'POST', {
      atomic: true,
      common: { type: 'iPhone', model: '13' },
      devices: [
        { imei1: '700000000000002' },   // صحيح
        { imei1: '700000000000001' },   // مكرر ⇒ يُلغي الكل
      ],
    });
    assert.strictEqual(res.status, 409, JSON.stringify(res.body));
    assert.match(res.body.error, /الفاتورة لم تُسجل/);
    assert.match(res.body.error, /جهاز 2/);
    assert.strictEqual(countDevices(d), before, 'لا صفّ واحد بقي — التراجع كامل');

    // ولا باركود محروق: المسلسل يبدأ من حيث كان.
    const after = await call('inventory-bulk-add', 'POST', {
      common: { type: 'iPhone', model: '13' },
      devices: [{ imei1: '700000000000003' }],
    });
    assert.strictEqual(after.body.devices[0].short_code, '000001');
  });
});

test('t-BULK-6: سجل الشراء للشراء وحده، وskip يمنع الازدواج', async () => {
  await fresh(async ({ call, d }) => {
    d.prepare("INSERT INTO suppliers (id, name, is_active, branch_id) VALUES (1,'مورد',1,1)").run();

    // إضافة من المخزن (source=manual) ⇒ لا سجل شراء.
    await call('inventory-bulk-add', 'POST', {
      common: { type: 'iPhone', model: '13', quantity: 2, source: 'manual' },
    });
    assert.strictEqual(d.prepare('SELECT COUNT(*) AS n FROM purchases').get().n, 0,
      'الإضافة من المخزن ليست معاملة شرائية');

    // شراء سريع بمورد ⇒ سجل لكل جهاز.
    const bought = await call('inventory-bulk-add', 'POST', {
      common: { type: 'iPhone', model: '14', quantity: 2, source: 'bulk_fast', supplier_id: 1, source_name: 'مورد' },
    });
    assert.strictEqual(bought.body.added, 2);
    const rows = d.prepare('SELECT * FROM purchases ORDER BY id').all();
    assert.strictEqual(rows.length, 2, 'سجل لكل جهاز');
    assert.strictEqual(rows[0].source_type, 'vendor');
    assert.strictEqual(Number(rows[0].supplier_id), 1);

    // skip_purchase_record ⇒ صفحة التوريد تسجّل توريدها بنفسها.
    const skipped = await call('inventory-bulk-add', 'POST', {
      skip_purchase_record: true,
      common: { type: 'iPhone', model: '15', quantity: 1, source: 'purchase', supplier_id: 1 },
    });
    assert.strictEqual(skipped.body.added, 1);
    assert.strictEqual(d.prepare('SELECT COUNT(*) AS n FROM purchases').get().n, 2, 'لم يُضف صفٌّ ثالث');
  });
});

test('t-BULK-7: skus تُعاد للتجميع بالصنف لا بالموديل', async () => {
  await fresh(async ({ call }) => {
    const res = await call('inventory-bulk-add', 'POST', {
      common: { type: 'iPhone', model: '13', purchase_cost: 5000, expected_price: 7000 },
      devices: [
        { storage: '128', imei1: '600000000000001' },
        { storage: '128', imei1: '600000000000002' },
        { storage: '256', imei1: '600000000000003' },
      ],
    });
    assert.strictEqual(res.status, 200, JSON.stringify(res.body));
    assert.strictEqual(res.body.skus.length, 2, 'سعتان ⇒ صنفان');

    // `skuDisplay` يوحّد كتابة السعة («128» ⇒ «128GB») والنوع («iPhone» ⇒ «Apple»)،
    // فالمفتاح هو المعيار لا النصّ المُرسَل.
    const byStorage = new Map(res.body.skus.map((s) => [s.storage, s]));
    assert.strictEqual(byStorage.get('128GB').count, 2);
    assert.strictEqual(byStorage.get('256GB').count, 1);
    assert.strictEqual(byStorage.get('128GB').type, 'Apple', 'توحيد الماركة كما في الأصل');
    assert.strictEqual(Number(byStorage.get('128GB').price), 7000, 'سعر أحدث صفّ في المجموعة');
    for (const s of res.body.skus) assert.ok(s.code, 'كود ملصق لكل صنف');
  });
});

test('t-BULK-8: تحقق المدخلات الأساسية', async () => {
  await fresh(async ({ call }) => {
    const noType = await call('inventory-bulk-add', 'POST', { common: { model: '13' }, devices: [{}] });
    assert.strictEqual(noType.status, 400);
    assert.match(noType.body.error, /نوع الجهاز/);

    const noModel = await call('inventory-bulk-add', 'POST', { common: { type: 'iPhone' }, devices: [{}] });
    assert.strictEqual(noModel.status, 400);
    assert.match(noModel.body.error, /الموديل/);

    const empty = await call('inventory-bulk-add', 'POST', { common: { type: 'iPhone', model: '13' } });
    assert.strictEqual(empty.status, 400);
    assert.match(empty.body.error, /جهاز واحد على الأقل/);
  });
});
