'use strict';

/**
 * الجهاز بمعرّف — قراءة وتعديل الكود المختصر.
 *
 * المرجع: `D:\elos-full\db.js`
 *   5420 GET   devices/:id
 *   5430 PATCH devices/:id   (`short_code` وحده)
 *
 * ما تحرسه هذه المجموعة:
 *   · **الشكل الخام**: الردّ `{ device }` بأسماء أعمدة القاعدة
 *     (`short_code` · `purchase_cost`)، لأن شاشتهم تقرأها بهذه الأسماء.
 *   · **حقل واحد**: PATCH لا يكتب إلا `short_code`، وأي حقل آخر يُتجاهل
 *     بلا خطأ — دلالة الأصل، لا نقص.
 *   · **404 لا 200 فارغ**: معرّف غير موجود، و0 مرفوض قبل الوصول للقاعدة.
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
  const dir = tempDir('elos-dev-');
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

  // جهاز واحد حقيقي: `short_code` فارغ ابتداءً حتى يظهر أثر الكتابة.
  d.prepare(`INSERT INTO devices (id, type, model, storage, condition, status, purchase_cost, expected_price, branch_id)
             VALUES (7, 'Apple', 'iPhone 13', '128', 'used', 'in_stock', 9000, 12000, 1)`).run();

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

  try {
    return await fn({ app, d, call, sid });
  } finally {
    app.close();
    cleanup(dir);
  }
}

test('t-DEV-1 GET devices/:id يعيد الصفّ الخام بأسماء أعمدة القاعدة', () => fresh(async ({ call }) => {
  const r = await call('devices/7');
  assert.strictEqual(r.status, 200, JSON.stringify(r.body));
  assert.ok(r.body.device, 'الردّ بلا مفتاح device');
  assert.strictEqual(r.body.device.id, 7);
  assert.strictEqual(r.body.device.model, 'iPhone 13');
  // الأسماء الخام لا المحوَّلة: شاشتهم تقرأ `purchase_cost` لا `purchaseCost`.
  assert.strictEqual(r.body.device.purchase_cost, 9000);
  assert.strictEqual(r.body.device.short_code, null);
}));

test('t-DEV-2 معرّف غير موجود = 404، و0 مرفوض قبل القاعدة', () => fresh(async ({ call }) => {
  const missing = await call('devices/9999');
  assert.strictEqual(missing.status, 404, JSON.stringify(missing.body));

  const zero = await call('devices/0');
  assert.strictEqual(zero.status, 400, JSON.stringify(zero.body));
}));

test('t-DEV-3 PATCH يكتب short_code ويضبط updated_at', () => fresh(async ({ call, d }) => {
  const r = await call('devices/7', 'PATCH', { short_code: 'A-1042' });
  assert.strictEqual(r.status, 200, JSON.stringify(r.body));
  assert.strictEqual(r.body.success, true);
  assert.strictEqual(r.body.device.short_code, 'A-1042');

  const row = d.prepare('SELECT short_code, updated_at FROM devices WHERE id = 7').get();
  assert.strictEqual(row.short_code, 'A-1042', 'لم يُكتب في القاعدة');
  assert.ok(row.updated_at, 'updated_at لم يُضبط');
}));

test('t-DEV-4 PATCH لا يكتب إلا short_code — والحقول الأخرى تُتجاهل بلا خطأ', () => fresh(async ({ call, d }) => {
  const r = await call('devices/7', 'PATCH', { short_code: 'B-2', model: 'اسم مزيّف', purchase_cost: 1 });
  assert.strictEqual(r.status, 200, JSON.stringify(r.body));

  const row = d.prepare('SELECT model, purchase_cost, short_code FROM devices WHERE id = 7').get();
  assert.strictEqual(row.short_code, 'B-2');
  assert.strictEqual(row.model, 'iPhone 13', 'PATCH كتب حقلًا ليس من حقّه');
  assert.strictEqual(row.purchase_cost, 9000, 'PATCH كتب التكلفة');
}));

test('t-DEV-5 PATCH بلا short_code = 200 بلا تغيير (لا 400)', () => fresh(async ({ call, d }) => {
  const r = await call('devices/7', 'PATCH', {});
  assert.strictEqual(r.status, 200, JSON.stringify(r.body));
  assert.strictEqual(d.prepare('SELECT short_code FROM devices WHERE id = 7').get().short_code, null);
}));

test('t-DEV-6 PATCH على جهاز غير موجود = 404', () => fresh(async ({ call }) => {
  const r = await call('devices/9999', 'PATCH', { short_code: 'X' });
  assert.strictEqual(r.status, 404, JSON.stringify(r.body));
}));

test('t-DEV-7 بلا جلسة = 401 على الفعلين', () => fresh(async ({ call }) => {
  assert.strictEqual((await call('devices/7', 'GET', null, null)).status, 401);
  assert.strictEqual((await call('devices/7', 'PATCH', { short_code: 'X' }, null)).status, 401);
}));
