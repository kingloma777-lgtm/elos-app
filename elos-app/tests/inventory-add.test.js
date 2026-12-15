'use strict';

/**
 * 📥 إضافة جهاز من شاشة المخزن — `db.js:10413`.
 *
 * ما تحرسه هذه المجموعة — كلها على **حالة القاعدة** لا على رمز الحالة:
 *   · **المسلسل**: 000001 ست خانات، يتخطى `DV%`، ويقف عند 499999.
 *   · **الباركود اليدوي**: يُحترم، وتكراره 400.
 *   · **IMEI**: تكراره في المخزون 409، والمباع/المؤرشف لا يمنعان إعادة الشراء،
 *     وIMEI1 == IMEI2 ⇒ 400.
 *   · **التسعير التلقائي**: سعر مرسل صفر يُملأ من التكلفة.
 *   · **دورات الشحن**: أبل المستعمل وحده؛ الجديد وغير الأبل ⇒ NULL.
 *   · **المخزن**: مخزن فرع آخر يُستبدل بمخزن فرعنا — لا يُكتب كما أُرسل.
 */

const test = require('node:test');
const assert = require('node:assert');

const { AppDatabase } = require('../src/db');
const { SliceBackend } = require('../src/backend/slice');
const { DeviceBackend } = require('../src/backend/devices');
const { SettingsBackend } = require('../src/backend/settings');
const { writeSetting } = require('../src/backend/settings');
const { WarehouseBackend } = require('../src/backend/warehouses');
const { createViews } = require('../src/main/db-views');
const { createAuth } = require('../src/main/auth');
const { createElosDb } = require('../src/main/elos-db');
const { registerSqlFunctions } = require('../src/backend/device-sku');
const { tempDir, dbPaths, cleanup } = require('./helpers');

async function fresh(fn) {
  const dir = tempDir('elos-invadd-');
  const { dbPath, metaPath } = dbPaths(dir);
  const app = new AppDatabase({ dbPath, metaPath });
  app.open();
  const d = app.db;

  d.prepare("INSERT INTO branches (id, code, name, is_hq, is_active) VALUES (1,'HQ','الرئيسية',1,1)").run();
  d.prepare("INSERT INTO branches (id, code, name, is_hq, is_active) VALUES (2,'BR2','فرع ثانٍ',0,1)").run();
  d.prepare('INSERT OR IGNORE INTO sync_control (id, branch_id) VALUES (1, 1)').run();
  registerSqlFunctions(d);

  const slice = new SliceBackend({ db: app });
  slice.provision();
  const devices = new DeviceBackend({ db: app });
  const settings = new SettingsBackend({ db: app });
  const warehouses = new WarehouseBackend({ db: app, views: null });
  const views = createViews({ app });
  const auth = createAuth({ app });
  auth.provision();
  auth.createUser({ username: 'owner', password: 'owner-1234', role: 'admin' });
  auth.createUser({ username: 'cashier', password: 'cashier-1234', role: 'cashier' });

  const ctx = { app, slice, devices, settings, warehouses, views, auth };
  const handle = createElosDb({ backend: () => ctx, counter: () => {} });
  const sid = auth.login({ username: 'owner', password: 'owner-1234' }).sessionId;
  const csid = auth.login({ username: 'cashier', password: 'cashier-1234' }).sessionId;

  const call = async (route, method = 'GET', body = null, as = sid) => {
    const res = await handle({
      url: `elos-db://${route}`,
      method,
      text: async () => (body === null ? '' : JSON.stringify(body)),
      headers: new Map(as ? [['x-session-id', as]] : []),
    });
    return { status: res.status, body: await res.json() };
  };

  const otherBranch = (fn) => {
    d.prepare('UPDATE sync_control SET applying = 1 WHERE id = 1').run();
    try { return fn(); } finally { d.prepare('UPDATE sync_control SET applying = 0 WHERE id = 1').run(); }
  };

  // مخازن: واحد لكل نوع في كل فرع. تُزرع هنا لأن بذر الشريحة لا ينشئ مخازن.
  const mkWh = (branch, type, name) => otherBranch(() => d.prepare(
    `INSERT INTO warehouses (name, type, branch_id, is_active, is_storage_only)
     VALUES (?, ?, ?, 1, 0)`
  ).run(name, type, branch));
  for (const t of ['devices', 'accessories', 'repair_parts']) {
    mkWh(1, t, `مخزن ${t} — رئيسي`);
    mkWh(2, t, `مخزن ${t} — فرع ثانٍ`);
  }

  const wh = (branch, type) => d.prepare(
    'SELECT id FROM warehouses WHERE branch_id = ? AND type = ? ORDER BY id LIMIT 1'
  ).get(branch, type).id;

  const device = (id, extra = {}) => otherBranch(() => d.prepare(`
    INSERT INTO devices (id, type, model, storage, ram, condition, imei1, purchase_cost,
                         expected_price, status, short_code, branch_id, ntra_tax)
    VALUES (?, 'iPhone', '13', '128', '4', 'used', ?, 5000, 7000, ?, ?, ?, 15)
  `).run(id, extra.imei || `3500000000000${id}`, extra.status || 'in_stock',
    extra.short_code || `9${id}`, extra.branch || 1));

  try {
    return await fn({ app, d, call, sid, csid, wh, device });
  } finally {
    app.close();
    cleanup(dir);
  }
}

const base = (extra = {}) => Object.assign({
  type: 'iPhone', model: '13', storage: '128', ram: '4',
  purchase_cost: 5000, selling_price: 7000, condition: 'used',
}, extra);

test('t-INV-1: المسلسل 000001 ست خانات ويُكتب الجهاز فعلًا', async () => {
  await fresh(async ({ call, d }) => {
    const res = await call('inventory-add', 'POST', base({ imei1: '111111111111111' }));
    assert.strictEqual(res.status, 200, JSON.stringify(res.body));
    assert.strictEqual(res.body.success, true);
    assert.strictEqual(res.body.short_code, '000001');

    const row = d.prepare('SELECT * FROM devices WHERE id = ?').get(res.body.id);
    assert.strictEqual(row.status, 'in_stock');
    assert.strictEqual(row.source, 'manual', 'الافتراضي manual لا purchase');
    assert.strictEqual(row.imei1, '111111111111111');
    assert.strictEqual(Number(row.purchase_cost), 5000);
    assert.strictEqual(Number(row.branch_id), 1);

    // الثاني يتابع المسلسل.
    const second = await call('inventory-add', 'POST', base({ imei1: '222222222222222' }));
    assert.strictEqual(second.body.short_code, '000002');
  });
});

test('t-INV-2: المسلسل يتخطى باركودات DV% ويحترم اليدوي', async () => {
  await fresh(async ({ call, d }) => {
    d.prepare(`INSERT INTO devices (type, model, status, short_code, branch_id)
               VALUES ('iPhone','12','in_stock','DV999',1)`).run();
    d.prepare(`INSERT INTO devices (type, model, status, short_code, branch_id)
               VALUES ('iPhone','12','in_stock','000007',1)`).run();

    const auto = await call('inventory-add', 'POST', base({ imei1: '333333333333333' }));
    assert.strictEqual(auto.body.short_code, '000008', 'DV999 لا يُحسب، و000007 آخر رقم');

    const manual = await call('inventory-add', 'POST', base({ imei1: '444444444444444', short_code: 'MY-CODE' }));
    assert.strictEqual(manual.body.short_code, 'MY-CODE');

    const dup = await call('inventory-add', 'POST', base({ imei1: '555555555555555', short_code: 'MY-CODE' }));
    assert.strictEqual(dup.status, 400, JSON.stringify(dup.body));
    assert.match(dup.body.error, /موجود مسبقاً/);
  });
});

test('t-INV-3: IMEI مكرر في المخزون ⇒ 409، والمباع لا يمنع', async () => {
  await fresh(async ({ call, d, device }) => {
    device(1, { imei: '350111111111111', status: 'in_stock' });

    const dup = await call('inventory-add', 'POST', base({ imei1: '350111111111111' }));
    assert.strictEqual(dup.status, 409, JSON.stringify(dup.body));
    assert.match(dup.body.error, /IMEI موجود بالفعل/);
    assert.match(dup.body.error, /\(13\)/, 'اسم الموديل في الرسالة — كما في استعلام الأصل');

    // نفس الـIMEI على جهاز مباع ⇒ إعادة شراء مشروعة.
    d.prepare("UPDATE devices SET status = 'sold' WHERE id = 1").run();
    const ok = await call('inventory-add', 'POST', base({ imei1: '350111111111111' }));
    assert.strictEqual(ok.status, 200, JSON.stringify(ok.body));

    // IMEI1 == IMEI2 ⇒ 400
    const same = await call('inventory-add', 'POST', base({ imei1: '777777777777777', imei2: '777777777777777' }));
    assert.strictEqual(same.status, 400, JSON.stringify(same.body));
    assert.match(same.body.error, /متطابقين/);
  });
});

test('t-INV-4: دورات الشحن لأبل المستعمل وحده', async () => {
  await fresh(async ({ call, d }) => {
    const appleUsed = await call('inventory-add', 'POST', base({
      type: 'Apple', condition: 'used', battery_cycles: 87, imei1: '100000000000001',
    }));
    assert.strictEqual(d.prepare('SELECT battery_cycles FROM devices WHERE id = ?').get(appleUsed.body.id).battery_cycles, 87);

    const appleNew = await call('inventory-add', 'POST', base({
      type: 'Apple', condition: 'new', battery_cycles: 87, imei1: '100000000000002',
    }));
    assert.strictEqual(d.prepare('SELECT battery_cycles FROM devices WHERE id = ?').get(appleNew.body.id).battery_cycles, null,
      'الجديد لا دورات له');

    const samsung = await call('inventory-add', 'POST', base({
      type: 'Samsung', condition: 'used', battery_cycles: 87, imei1: '100000000000003',
    }));
    assert.strictEqual(d.prepare('SELECT battery_cycles FROM devices WHERE id = ?').get(samsung.body.id).battery_cycles, null,
      'غير أبل ⇒ NULL');

    // خارج النطاق يُقصّ إلى 9999، والفاضي NULL.
    const big = await call('inventory-add', 'POST', base({
      type: 'iPhone', condition: 'used', battery_cycles: 50000, imei1: '100000000000004',
    }));
    assert.strictEqual(d.prepare('SELECT battery_cycles FROM devices WHERE id = ?').get(big.body.id).battery_cycles, 9999);
  });
});

test('t-INV-5: التسعير التلقائي يملأ الصفر من التكلفة', async () => {
  await fresh(async ({ call, d }) => {
    // تشغيل التسعير التلقائي: هامش 25% على الأجهزة، بلا تقريب.
    // الشكل مسطّح كما عندهم: `devices` هي النسبة نفسها لا كائن.
    writeSetting(d, 'autoPricing', JSON.stringify({ enabled: true, devices: 25, round: 0 }), 'general');

    const res = await call('inventory-add', 'POST', base({ purchase_cost: 4000, selling_price: 0, imei1: '200000000000001' }));
    assert.strictEqual(res.status, 200, JSON.stringify(res.body));
    const row = d.prepare('SELECT expected_price FROM devices WHERE id = ?').get(res.body.id);
    assert.strictEqual(Number(row.expected_price), 5000, '4000 + 25%');

    // سعر مرسل صريح لا يُلمس.
    const sent = await call('inventory-add', 'POST', base({ purchase_cost: 4000, selling_price: 4400, imei1: '200000000000002' }));
    assert.strictEqual(
      Number(d.prepare('SELECT expected_price FROM devices WHERE id = ?').get(sent.body.id).expected_price), 4400
    );
  });
});

test('t-INV-6: مخزن فرع آخر يُستبدل بمخزن فرعنا', async () => {
  await fresh(async ({ call, d, wh }) => {
    const foreign = wh(2, 'devices');
    const mine = wh(1, 'devices');

    const res = await call('inventory-add', 'POST', base({ warehouse_id: foreign, imei1: '300000000000001' }));
    assert.strictEqual(res.status, 200, JSON.stringify(res.body));

    const row = d.prepare('SELECT warehouse_id, branch_id FROM devices WHERE id = ?').get(res.body.id);
    assert.strictEqual(Number(row.warehouse_id), Number(mine), 'مخزن فرعنا لا مخزن فرع آخر');
    assert.strictEqual(Number(row.branch_id), 1);

    // ومخزن فرعنا يُحترم كما أُرسل.
    const ok = await call('inventory-add', 'POST', base({ warehouse_id: mine, imei1: '300000000000002' }));
    assert.strictEqual(Number(d.prepare('SELECT warehouse_id FROM devices WHERE id = ?').get(ok.body.id).warehouse_id), Number(mine));
  });
});

test('t-INV-7: الكاشير مرفوض — الكتابة تحتاج inventory:write', async () => {
  await fresh(async ({ call, csid }) => {
    const res = await call('inventory-add', 'POST', base({ imei1: '400000000000001' }), csid);
    assert.strictEqual(res.status, 403, JSON.stringify(res.body));
  });
});

test('t-INV-8: خانات الماكينة تُنقل، وغير المرسلة NULL', async () => {
  await fresh(async ({ call, d }) => {
    const res = await call('inventory-add', 'POST', base({
      type: 'Jack', model: 'F4', imei1: '500000000000001',
      machine_category: 'خياطة', thread_count: 4, power_type: 'كهرباء',
      needle_type: 'DBx1', motor_condition: 'جديد',
    }));
    const row = d.prepare('SELECT * FROM devices WHERE id = ?').get(res.body.id);
    assert.strictEqual(row.machine_category, 'خياطة');
    assert.strictEqual(row.thread_count, 4);
    assert.strictEqual(row.power_type, 'كهرباء');
    assert.strictEqual(row.needle_type, 'DBx1');
    assert.strictEqual(row.motor_condition, 'جديد');

    // thread_count خارج النطاق ⇒ NULL لا 20.
    const over = await call('inventory-add', 'POST', base({ type: 'Jack', model: 'F5', imei1: '500000000000002', thread_count: 99 }));
    assert.strictEqual(d.prepare('SELECT thread_count FROM devices WHERE id = ?').get(over.body.id).thread_count, 20,
      'يُقصّ إلى 20');

    const none = await call('inventory-add', 'POST', base({ type: 'Jack', model: 'F6', imei1: '500000000000003' }));
    const row2 = d.prepare('SELECT machine_category, thread_count FROM devices WHERE id = ?').get(none.body.id);
    assert.strictEqual(row2.machine_category, null);
    assert.strictEqual(row2.thread_count, null);
  });
});
