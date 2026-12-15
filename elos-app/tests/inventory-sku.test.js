'use strict';

/**
 * أصناف الأجهزة — التجميع والوحدات وكود الملصق والحد الأدنى.
 *
 * المرجع: `D:\elos-full\db.js`
 *   4917 GET  inventory-groups · 4963 GET inventory-min-stock
 *   4966 POST inventory-min-stock · 4979 GET inventory-group-units
 *   5001 GET  inventory-skus-of · 5007 GET inventory-sku-by-code
 *
 * ما تحرسه هذه المجموعة:
 *   · **المفتاح يُحسب في SQL** (`elos_sku_key`): جهازان بنفس الشركة/الموديل/
 *     المساحة/الرام/الحالة = صنف واحد، واسم الشركة يُوحَّد («ايفون» = Apple).
 *   · **السعر من أحدث جهاز** لا من أول ولا متوسط — قرارهم.
 *   · **الحالة الافتراضية `in_stock`**: البيع لا يظهر في المجمّع بالغلط.
 *   · **نطاق الفرع**: جهاز فرع آخر لا يُعدّ في صنف فرعي.
 *   · **كود الملصق** 9xxxxxx مشتق من المفتاح، ومسحه يعيد نفس السجل.
 */

const test = require('node:test');
const assert = require('node:assert');

const { AppDatabase } = require('../src/db');
const { SliceBackend } = require('../src/backend/slice');
const { DeviceBackend } = require('../src/backend/devices');
const { SettingsBackend } = require('../src/backend/settings');
const { InventorySkuBackend } = require('../src/backend/inventory-sku');
const { createViews } = require('../src/main/db-views');
const { createAuth } = require('../src/main/auth');
const { createElosDb } = require('../src/main/elos-db');
const { tempDir, dbPaths, cleanup } = require('./helpers');

async function fresh(fn) {
  const dir = tempDir('elos-sku-');
  const { dbPath, metaPath } = dbPaths(dir);
  const app = new AppDatabase({ dbPath, metaPath });
  app.open();
  const d = app.db;

  d.prepare("INSERT INTO branches (id, code, name, is_hq, is_active) VALUES (1,'HQ','الرئيسية',1,1)").run();
  d.prepare("INSERT INTO branches (id, code, name, is_hq, is_active) VALUES (2,'TNT','طنطا',0,1)").run();
  d.prepare('UPDATE sync_control SET branch_id = 1 WHERE id = 1').run();

  const slice = new SliceBackend({ db: app });
  slice.provision();
  const devices = new DeviceBackend({ db: app });
  const settings = new SettingsBackend({ db: app });
  const views = createViews({ app });
  const sku = new InventorySkuBackend({ db: app, views });
  const auth = createAuth({ app });
  auth.provision();
  auth.createUser({ username: 'owner', password: 'owner-1234', role: 'admin' });

  // ثلاثة أجهزة: اثنان نفس الصنف (باسم شركة مختلف الكتابة) وواحد مباع،
  // وواحد لفرع آخر — كل حالة لها اختبارها.
  const dev = (id, type, model, storage, ram, condition, status, price, branch, created) => d.prepare(`
    INSERT INTO devices (id, type, model, storage, ram, condition, status, purchase_cost, expected_price, branch_id, created_at, imei1)
    VALUES (?, ?, ?, ?, ?, ?, ?, 5000, ?, ?, ?, ?)`
  ).run(id, type, model, storage, ram, condition, status, price, branch, created, `IMEI${id}`);

  dev(1, 'ايفون', 'iPhone 13', '128', '4', 'used', 'in_stock', 11000, 1, '2026-01-01 10:00:00');
  dev(2, 'Apple', 'iPhone 13', '128', '4', 'used', 'in_stock', 12000, 1, '2026-02-01 10:00:00');
  dev(3, 'Apple', 'iPhone 13', '128', '4', 'used', 'sold', 13000, 1, '2026-03-01 10:00:00');
  dev(4, 'Apple', 'iPhone 13', '128', '4', 'used', 'in_stock', 9900, 2, '2026-04-01 10:00:00');

  const ctx = { app, slice, devices, settings, views, sku, auth };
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

test('t-SKU-1 المجمّع: صنف واحد لجهازين، والسعر من أحدثهما، والكود 9xxxxxx', () => fresh(async ({ call }) => {
  const r = await call('inventory-groups');
  assert.strictEqual(r.status, 200, JSON.stringify(r.body));
  assert.strictEqual(r.body.length, 1, `عدد الأصناف: ${r.body.length}`);
  const g = r.body[0];
  assert.strictEqual(g.count, 2, 'جهازا نفس الصنف لم يُجمعا');
  assert.strictEqual(g.imei_count, 2);
  assert.strictEqual(g.price, 12000, 'السعر ليس من أحدث جهاز');
  assert.strictEqual(g.type, 'Apple', 'اسم الشركة لم يُوحَّد');
  assert.match(String(g.code), /^9\d{6}$/, `كود الملصق: ${g.code}`);
}));

test('t-SKU-2 الحالة الافتراضية in_stock: المباع لا يدخل المجمّع', () => fresh(async ({ call }) => {
  const def = await call('inventory-groups');
  assert.strictEqual(def.body[0].count, 2);

  const sold = await call('inventory-groups?status=sold');
  assert.strictEqual(sold.body[0].count, 1, 'المباع لم يُفصل');

  // حالة غير مسموحة تُستبدل بالافتراضية لا تُمرَّر خامًا (وإلا صار الاستعلام فارغًا)
  const bogus = await call("inventory-groups?status=' OR 1=1 --");
  assert.strictEqual(bogus.body[0].count, 2);
}));

test('t-SKU-3 نطاق الفرع: جهاز فرع آخر لا يُعدّ', () => fresh(async ({ call }) => {
  const r = await call('inventory-groups');
  assert.strictEqual(r.body[0].count, 2, 'جهاز الفرع الآخر دخل العدد');
  assert.strictEqual(r.body[0].total_cost, 10000, 'التكلفة شملت جهاز فرع آخر');
}));

test('t-SKU-4 وحدات الصنف: FIFO بالأقدم دخولًا', () => fresh(async ({ call }) => {
  const groups = await call('inventory-groups');
  const key = groups.body[0].sku_key;

  const units = await call(`inventory-group-units?sku_key=${encodeURIComponent(key)}`);
  assert.strictEqual(units.status, 200, JSON.stringify(units.body));
  assert.strictEqual(units.body.units.length, 2);
  assert.deepStrictEqual(units.body.units.map((u) => u.id), [1, 2], 'الترتيب ليس FIFO');
}));

test('t-SKU-5 الوحدات بالكود: نفس الناتج، وكود غير موجود 404، وبلا صنف 400', () => fresh(async ({ call }) => {
  const groups = await call('inventory-groups');
  const { code, sku_key: key } = groups.body[0];

  const byCode = await call(`inventory-group-units?code=${code}`);
  assert.strictEqual(byCode.status, 200);
  assert.strictEqual(byCode.body.sku_key, key, 'الكود أدى إلى صنف آخر');

  const missing = await call('inventory-group-units?code=9999999');
  assert.strictEqual(missing.status, 404, JSON.stringify(missing.body));

  const none = await call('inventory-group-units');
  assert.strictEqual(none.status, 400);
}));

test('t-SKU-6 أصناف أجهزة محددة: تجميع بالمعرّفات', () => fresh(async ({ call }) => {
  const r = await call('inventory-skus-of?ids=1,2,3,4');
  assert.strictEqual(r.status, 200, JSON.stringify(r.body));
  assert.strictEqual(r.body.length, 1, 'الأصناف لم تُجمع');
  assert.strictEqual(r.body[0].count, 4);
  assert.strictEqual(r.body[0].price, 9900, 'السعر ليس لأحدث جهاز (id=4)');
}));

test('t-SKU-7 مسح الملصق: صيغة خاطئة 400، وغير الموجود 404', () => fresh(async ({ call }) => {
  const groups = await call('inventory-groups');
  const { code, sku_key: key } = groups.body[0];

  const ok = await call(`inventory-sku-by-code?code=${code}`);
  assert.strictEqual(ok.status, 200, JSON.stringify(ok.body));
  assert.strictEqual(ok.body.sku_key, key);

  assert.strictEqual((await call('inventory-sku-by-code?code=123')).status, 400);
  assert.strictEqual((await call('inventory-sku-by-code?code=9999999')).status, 404);
}));

test('t-SKU-8 الحد الأدنى: يُكتب ويُقرأ ويُزال بالصفر', () => fresh(async ({ call, d }) => {
  const groups = await call('inventory-groups');
  const key = groups.body[0].sku_key;

  const before = await call('inventory-min-stock');
  assert.strictEqual(before.status, 200);
  assert.deepStrictEqual(before.body.map, {}, 'الخريطة ليست فارغة ابتداءً');

  const set = await call('inventory-min-stock', 'POST', { sku_key: key, min_qty: 5 });
  assert.strictEqual(set.status, 200, JSON.stringify(set.body));
  assert.strictEqual(set.body.map[key], 5);
  assert.strictEqual(set.body.status.items[0].state, 'low', 'الحالة ليست low عند 2 ≤ 5');
  assert.strictEqual(set.body.status.low_count, 1);

  const stored = d.prepare("SELECT value FROM settings WHERE key = 'deviceMinStock'").get();
  assert.ok(stored && stored.value.includes(key), 'الإعداد لم يُكتب في القاعدة');

  const audit = d.prepare("SELECT COUNT(*) n FROM audit_log WHERE action = 'DEVICE_MIN_STOCK_SET'").get().n;
  assert.strictEqual(audit, 1, 'لم يُسجَّل في سجل التدقيق');

  const cleared = await call('inventory-min-stock', 'POST', { sku_key: key, min_qty: 0 });
  assert.strictEqual(cleared.body.map[key], undefined, 'الصفر لم يُزل الحد');

  // تحقّق من الرفض: مفتاح ناقص، وكمية خارج النطاق
  assert.strictEqual((await call('inventory-min-stock', 'POST', { min_qty: 3 })).status, 400);
  assert.strictEqual((await call('inventory-min-stock', 'POST', { sku_key: key, min_qty: 100001 })).status, 400);
}));
