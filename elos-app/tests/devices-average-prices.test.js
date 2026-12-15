'use strict';

/**
 * توحيد أسعار الأجهزة — `POST /devices/average-prices`.
 *
 * المرجع: `D:\elos-full\db.js:11068` · المستهلك: `renderer/inventory.js:847`.
 *
 * ما تحرسه هذه المجموعة:
 *   · **ذرّية المجموعة**: جهاز واحد غير متاح ⇒ 400 ولا يُعدَّل أي جهاز
 *     (لا نصف مجموعة بسعر ونصفها بآخر).
 *   · **الأثر على القاعدة**: `purchase_cost`/`expected_price` مكتوبان،
 *     و`updated_at` مضبوط، والعدد المُعاد = عدد الصفوف المعدَّلة فعلًا.
 *   · **بند إعادة التقييم**: تغيير التكلفة يُسجَّل في `inventory_cost_changes`
 *     بمصدر `average` — بلا هذا ينقص المخزون في الموقف بلا سبب معروف.
 *   · **الرفض**: أقل من جهازين · لا قيمة للتوحيد · معرّف غير موجود · 401.
 */

const test = require('node:test');
const assert = require('node:assert');

const { AppDatabase } = require('../src/db');
const { SliceBackend } = require('../src/backend/slice');
const { DeviceBackend } = require('../src/backend/devices');
const { createViews } = require('../src/main/db-views');
const { createAuth } = require('../src/main/auth');
const { createElosDb } = require('../src/main/elos-db');
const { tempDir, dbPaths, cleanup } = require('./helpers');

async function fresh(fn) {
  const dir = tempDir('elos-avgp-');
  const { dbPath, metaPath } = dbPaths(dir);
  const app = new AppDatabase({ dbPath, metaPath });
  app.open();
  const d = app.db;

  d.prepare("INSERT INTO branches (id, code, name, is_hq, is_active) VALUES (1,'HQ','الرئيسية',1,1)").run();
  d.prepare('UPDATE sync_control SET branch_id = 1 WHERE id = 1').run();

  const slice = new SliceBackend({ db: app });
  slice.provision();
  const devices = new DeviceBackend({ db: app });
  const views = createViews({ app });
  const auth = createAuth({ app });
  auth.provision();
  auth.createUser({ username: 'owner', password: 'owner-1234', role: 'admin' });

  // ثلاثة أجهزة متاحة + جهاز مباع. التكلفة 1000 والسعر 1500 ابتداءً.
  const add = (id, status, branch = 1) => d.prepare(`
    INSERT INTO devices (id, type, model, storage, condition, status, purchase_cost, expected_price, branch_id)
    VALUES (?, 'Apple', 'iPhone 13', '128', 'used', ?, 1000, 1500, ?)
  `).run(id, status, branch);
  add(21, 'in_stock');
  add(22, 'in_stock');
  add(23, 'in_stock');
  add(24, 'sold');
  add(25, 'in_stock', 2); // فرع آخر — لا يُمسّ

  const ctx = { app, slice, devices, views, auth };
  const sid = auth.login({ username: 'owner', password: 'owner-1234' }).sessionId;
  const handle = createElosDb({ backend: () => ctx, counter: () => {} });

  const call = async (route, method = 'GET', body = null, as = sid) => {
    const res = await handle({
      url: `elos-db://${route}`,
      method,
      text: async () => (body === null ? '' : JSON.stringify(body)),
      headers: new Map(as ? [['x-session-id', as]] : []),
    });
    return { status: res.status, body: await res.json() };
  };

  const cost = (id) => d.prepare('SELECT purchase_cost, expected_price, updated_at FROM devices WHERE id = ?').get(id);

  try {
    return await fn({ app, d, call, sid, cost });
  } finally {
    app.close();
    cleanup(dir);
  }
}

test('t-AVG-1: توحيد التكلفة والسعر على ثلاثة أجهزة متاحة', async () => {
  await fresh(async ({ d, call, cost }) => {
    const res = await call('devices/average-prices', 'POST', {
      device_ids: [21, 22, 23], avg_cost: 1200, avg_price: 1800,
    });
    assert.strictEqual(res.status, 200, JSON.stringify(res.body));
    assert.strictEqual(res.body.success, true);
    assert.strictEqual(res.body.updated, 3);
    assert.strictEqual(res.body.avg_cost, 1200);
    assert.strictEqual(res.body.avg_price, 1800);

    for (const id of [21, 22, 23]) {
      const row = cost(id);
      assert.strictEqual(row.purchase_cost, 1200);
      assert.strictEqual(row.expected_price, 1800);
      assert.ok(row.updated_at, 'updated_at مضبوط');
    }

    // بند إعادة التقييم: 200 فرق × 3 أجهزة
    const changes = d.prepare("SELECT * FROM inventory_cost_changes WHERE item_type = 'device' AND source = 'average'").all();
    assert.strictEqual(changes.length, 3);
    assert.strictEqual(changes[0].old_cost, 1000);
    assert.strictEqual(changes[0].new_cost, 1200);
    assert.strictEqual(changes[0].delta, 200);
  });
});

test('t-AVG-2: جهاز مباع في المجموعة ⇒ success:false ولا يُعدَّل أي جهاز', async () => {
  await fresh(async ({ d, call, cost }) => {
    const res = await call('devices/average-prices', 'POST', {
      device_ids: [21, 24], avg_cost: 1200, avg_price: null,
    });
    // 4.3.1: الرفض 200 {success:false} لا 400.
    assert.strictEqual(res.status, 200, JSON.stringify(res.body));
    assert.strictEqual(res.body.success, false);
    assert.match(res.body.error, /غير متاح/);

    assert.strictEqual(cost(21).purchase_cost, 1000, 'لا تعديل جزئي');
    assert.strictEqual(cost(24).purchase_cost, 1000);
    assert.strictEqual(d.prepare('SELECT COUNT(*) AS n FROM inventory_cost_changes').get().n, 0);
  });
});

test('t-AVG-3: أقل من جهازين، أو بلا قيمة توحيد ⇒ success:false', async () => {
  await fresh(async ({ call }) => {
    const one = await call('devices/average-prices', 'POST', { device_ids: [21], avg_cost: 1200, avg_price: null });
    assert.strictEqual(one.status, 200);
    assert.strictEqual(one.body.success, false);
    assert.match(one.body.error, /جهازين على الأقل/);

    const none = await call('devices/average-prices', 'POST', { device_ids: [21, 22], avg_cost: null, avg_price: null });
    assert.strictEqual(none.status, 200);
    assert.strictEqual(none.body.success, false);
    assert.match(none.body.error, /قيمة واحدة على الأقل/);
  });
});

test('t-AVG-4: معرّف غير موجود ⇒ success:false ولا كتابة', async () => {
  await fresh(async ({ d, call, cost }) => {
    const res = await call('devices/average-prices', 'POST', {
      device_ids: [21, 999], avg_cost: null, avg_price: 1800,
    });
    assert.strictEqual(res.status, 200);
    assert.strictEqual(res.body.success, false);
    assert.match(res.body.error, /غير موجودة/);
    assert.strictEqual(cost(21).expected_price, 1500);
    assert.strictEqual(d.prepare('SELECT COUNT(*) AS n FROM inventory_cost_changes').get().n, 0);
  });
});

test('t-AVG-5: فرع آخر لا يُمسّ — النطاق على فرع الجلسة', async () => {
  await fresh(async ({ call, cost }) => {
    const res = await call('devices/average-prices', 'POST', {
      device_ids: [21, 25], avg_cost: 1200, avg_price: null,
    });
    // الجهاز 25 موجود لكن في فرع 2 ⇒ الصف يُحدَّث للأول وحده
    assert.strictEqual(res.status, 200, JSON.stringify(res.body));
    assert.strictEqual(res.body.updated, 1);
    assert.strictEqual(cost(21).purchase_cost, 1200);
    assert.strictEqual(cost(25).purchase_cost, 1000, 'جهاز الفرع الآخر كما هو');
  });
});

test('t-AVG-6: السعر وحده لا يكتب بند إعادة تقييم، والتكلفة وحدها تكتبه', async () => {
  await fresh(async ({ d, call, cost }) => {
    const priceOnly = await call('devices/average-prices', 'POST', {
      device_ids: [21, 22], avg_cost: null, avg_price: 1800,
    });
    assert.strictEqual(priceOnly.status, 200, JSON.stringify(priceOnly.body));
    assert.strictEqual(cost(21).expected_price, 1800);
    assert.strictEqual(cost(21).purchase_cost, 1000, 'التكلفة لم تُمسّ');
    assert.strictEqual(d.prepare('SELECT COUNT(*) AS n FROM inventory_cost_changes').get().n, 0,
      'تغيير السعر ليس إعادة تقييم مخزون');

    const costOnly = await call('devices/average-prices', 'POST', {
      device_ids: [21, 22], avg_cost: 1100, avg_price: null,
    });
    assert.strictEqual(costOnly.status, 200, JSON.stringify(costOnly.body));
    assert.strictEqual(d.prepare('SELECT COUNT(*) AS n FROM inventory_cost_changes').get().n, 2);
  });
});

test('t-AVG-7: بلا جلسة ⇒ 401', async () => {
  await fresh(async ({ call }) => {
    const res = await call('devices/average-prices', 'POST', { device_ids: [21, 22], avg_cost: 1200 }, null);
    assert.strictEqual(res.status, 401);
  });
});
