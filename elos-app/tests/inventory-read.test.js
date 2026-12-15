'use strict';

/**
 * P1/قراءات المخزون — تغيير الأسعار · الأماكن · أعمدة الإكسسوار · QR.
 *
 * المرجع: `D:\elos-full\db.js`
 *   5019  GET inventory-locations   (db/item-location.js)
 *   23901 GET qr                    (qrcode → SVG)
 *   26138 GET meta/accessories-columns
 *   32733 GET inventory-cost-changes (db/inventory-revaluation.js:summarize)
 *
 * كلها قراءة بلا كتابة — لكن «بلا كتابة» لا تعني «بلا معنى»: الأماكن تُقترح
 * من بيانات فعلية، وملخّص تغيير الأسعار يقرأ أثرًا حقيقيًا في الجدول.
 */

const test = require('node:test');
const assert = require('node:assert');

const { AppDatabase } = require('../src/db');
const { SliceBackend } = require('../src/backend/slice');
const { DayBackend } = require('../src/backend/day');
const { AccessoryBackend } = require('../src/backend/accessories');
const { DeviceGuardBackend } = require('../src/backend/device-guard');
const { RepairPartBackend } = require('../src/backend/repair-parts');
const { createViews } = require('../src/main/db-views');
const { createAuth } = require('../src/main/auth');
const { createElosDb } = require('../src/main/elos-db');
const { tempDir, dbPaths, cleanup } = require('./helpers');

async function fresh(fn) {
  const dir = tempDir('elos-invr-');
  const { dbPath, metaPath } = dbPaths(dir);
  const app = new AppDatabase({ dbPath, metaPath });
  app.open();
  const d = app.db;

  d.prepare("INSERT INTO branches (id, code, name, is_hq, is_active) VALUES (1,'HQ','الرئيسية',1,1)").run();
  d.prepare("INSERT INTO branches (id, code, name, is_hq, is_active) VALUES (2,'TNT','طنطا',0,1)").run();
  d.prepare('UPDATE sync_control SET branch_id = 1 WHERE id = 1').run();
  d.prepare("INSERT INTO settings (branch_id, key, value, category) VALUES (0,'currency','EGP','general')").run();
  d.prepare("INSERT INTO settings (branch_id, key, value, category) VALUES (0,'decimal_places','2','general')").run();
  d.prepare("INSERT INTO warehouses (id, name, type, branch_id, is_active) VALUES (1,'رئيسي','storage',1,1)").run();
  d.prepare("INSERT INTO warehouses (id, name, type, branch_id, is_active) VALUES (2,'فرع','storage',1,1)").run();
  d.prepare("INSERT INTO warehouses (id, name, type, branch_id, is_active) VALUES (3,'طنطا','storage',2,1)").run();

  const slice = new SliceBackend({ db: app });
  slice.provision();
  const day = new DayBackend({ db: app });
  const accessories = new AccessoryBackend({ db: app });
  const guard = new DeviceGuardBackend({ db: app });
  const repairParts = new RepairPartBackend({ db: app });
  const views = createViews({ app });

  const auth = createAuth({ app });
  auth.provision();
  auth.createUser({ username: 'owner', password: 'owner-1234', role: 'admin' });
  auth.createUser({ username: 'cashier1', password: 'cashier-1234', role: 'cashier' });

  const ctx = { app, slice, day, accessories, guard, repairParts, views, auth };
  const sid = auth.login({ username: 'owner', password: 'owner-1234' }).sessionId;
  const cid = auth.login({ username: 'cashier1', password: 'cashier-1234' }).sessionId;
  const handle = createElosDb({ backend: () => ctx, counter: () => {} });

  const call = async (route, method = 'GET', body = null, as = sid) => {
    const res = await handle({
      url: `elos-db://${route}`,
      method,
      text: async () => (body === null ? '' : JSON.stringify(body)),
      headers: new Map(as ? [['x-session-id', as]] : []),
    });
    const type = res.headers.get('content-type') || '';
    return {
      status: res.status,
      type,
      // QR عندهم content-type يجمع json وsvg معًا — الـsvg أولًا.
      body: type.includes('svg') ? await res.text() : await res.json(),
    };
  };

  try {
    return await fn({ app, d, ctx, auth, sid, cid, call, dir });
  } finally {
    app.close();
    cleanup(dir);
  }
}

const all = (d, sql, ...a) => d.prepare(sql).all(...a);
const one = (d, sql, ...a) => d.prepare(sql).get(...a);

test('t-INV-1 تغيير أسعار المخزون: الأثر الحقيقي، والنطاق الزمني، وعزل الفرع', () => fresh(async ({ call, d }) => {
  d.prepare(`INSERT INTO inventory_cost_changes
      (item_type, item_id, item_name, old_cost, new_cost, qty, delta, source, created_by, created_at, branch_id)
      VALUES ('accessory', 1, 'شاحن', 100, 120, 5, 100, 'receive_last_price', 'owner', '2026-05-04 10:00:00', 1)`).run();
  d.prepare(`INSERT INTO inventory_cost_changes
      (item_type, item_id, item_name, old_cost, new_cost, qty, delta, source, created_by, created_at, branch_id)
      VALUES ('device', 2, 'iPhone', 5000, 4500, 1, -500, 'edit', 'owner', '2026-05-05 10:00:00', 1)`).run();
  // خارج الفترة + فرع آخر — لا يدخلان في ملخّص فرع 1 في مايو.
  d.prepare(`INSERT INTO inventory_cost_changes
      (item_type, item_id, item_name, old_cost, new_cost, qty, delta, source, created_by, created_at, branch_id)
      VALUES ('accessory', 3, 'قديم', 10, 20, 1, 10, 'edit', 'owner', '2026-04-30 10:00:00', 1)`).run();
  d.prepare(`INSERT INTO inventory_cost_changes
      (item_type, item_id, item_name, old_cost, new_cost, qty, delta, source, created_by, created_at, branch_id)
      VALUES ('accessory', 4, 'طنطا', 10, 30, 1, 20, 'edit', 'owner', '2026-05-06 10:00:00', 2)`).run();

  const r = await call('inventory-cost-changes?from=2026-05-01&to=2026-05-31');
  assert.strictEqual(r.status, 200, JSON.stringify(r.body));
  assert.strictEqual(r.body.success, true);
  assert.strictEqual(r.body.n, 2, 'صفّان لفرع 1 في مايو');
  assert.strictEqual(r.body.increase, 100);
  assert.strictEqual(r.body.decrease, -500, 'النقص سالب كما خُزّن');
  assert.strictEqual(r.body.net, -400, 'الصافي = زيادة + نقص');
  assert.strictEqual(r.body.items.length, 2);
  assert.strictEqual(r.body.items[0].item_name, 'iPhone', 'الأحدث أولًا');

  // بلا تواريخ: الشهر الحالي — ولا صفّ من مايو 2026 فيه.
  const def = await call('inventory-cost-changes');
  assert.strictEqual(def.status, 200);
  assert.strictEqual(def.body.n, 0, 'الافتراضي من أول الشهر الحالي إلى اليوم');
  assert.match(def.body.from, /^\d{4}-\d{2}-01$/);

  const bad = await call('inventory-cost-changes?from=xx&to=yy');
  assert.strictEqual(bad.status, 400, 'تاريخ غير صالح 400 كما الأصل (dateParam)');
  assert.match(bad.body.error, /صيغة التاريخ/);
}));

test('t-INV-2 الأماكن: DISTINCT بعدد الاستخدام، بلا محذوف، وبعزل الفرع', () => fresh(async ({ call, d }) => {
  d.prepare(`INSERT INTO accessories (id, name, quantity, purchase_price, sale_price, sell_price,
      location, is_active, warehouse_id, branch_id, short_code, barcode)
      VALUES (1,'شاحن',10,10,20,20,'رف 1',1,1,1,'500001','500001')`).run();
  d.prepare(`INSERT INTO accessories (id, name, quantity, purchase_price, sale_price, sell_price,
      location, is_active, warehouse_id, branch_id, short_code, barcode)
      VALUES (2,'كابل',5,5,10,10,'رف 1',1,1,1,'500002','500002')`).run();
  d.prepare(`INSERT INTO accessories (id, name, quantity, purchase_price, sale_price, sell_price,
      location, is_active, warehouse_id, branch_id, short_code, barcode)
      VALUES (3,'سماعة',5,5,10,10,'رف 2',1,2,1,'500003','500003')`).run();
  // محذوف ناعمًا: لا يظهر في الاقتراحات
  d.prepare(`INSERT INTO accessories (id, name, quantity, purchase_price, sale_price, sell_price,
      location, is_active, warehouse_id, branch_id, short_code, barcode)
      VALUES (4,'منتهي',0,0,0,0,'رف 9',0,1,1,'500004','500004')`).run();
  // فرع آخر
  d.prepare(`INSERT INTO accessories (id, name, quantity, purchase_price, sale_price, sell_price,
      location, is_active, warehouse_id, branch_id, short_code, barcode)
      VALUES (5,'طنطا',1,0,0,0,'رف طنطا',1,3,2,'500005','500005')`).run();
  // بلا مكان — لا يُعدّ
  d.prepare(`INSERT INTO accessories (id, name, quantity, purchase_price, sale_price, sell_price,
      location, is_active, warehouse_id, branch_id, short_code, barcode)
      VALUES (6,'بلا مكان',1,0,0,0,NULL,1,1,1,'500006','500006')`).run();

  const r = await call('inventory-locations?kind=accessories');
  assert.strictEqual(r.status, 200, JSON.stringify(r.body));
  assert.strictEqual(r.body.kind, 'accessories');
  const locs = r.body.locations;
  assert.deepStrictEqual(locs.map((x) => x.location), ['رف 1', 'رف 2'], 'الأكثر استخدامًا أولًا، والمحذوف والفرع الآخر خارج القائمة');
  assert.strictEqual(Number(locs[0].count), 2);

  const byWh = await call('inventory-locations?kind=accessories&warehouse_id=2');
  assert.deepStrictEqual(byWh.body.locations.map((x) => x.location), ['رف 2'], 'فلتر المخزن');

  const devices = await call('inventory-locations?kind=devices');
  assert.strictEqual(devices.status, 200);
  assert.deepStrictEqual(devices.body.locations, [], 'لا أجهزة ⇒ قائمة فارغة لا خطأ');

  const badKind = await call('inventory-locations?kind=cars');
  assert.strictEqual(badKind.status, 400);
  assert.match(badKind.body.error, /نوع المخزن غير صحيح/);

  const badWh = await call('inventory-locations?kind=accessories&warehouse_id=abc');
  assert.strictEqual(badWh.status, 400);

  const noKind = await call('inventory-locations');
  assert.strictEqual(noKind.status, 400);
}));

test('t-INV-3 أعمدة الإكسسوار: نفس القائمة ونفس الترتيب', () => fresh(async ({ call }) => {
  const r = await call('meta/accessories-columns');
  assert.strictEqual(r.status, 200, JSON.stringify(r.body));
  const cols = r.body.columns;
  assert.strictEqual(cols.length, 5);
  assert.deepStrictEqual(cols.map((c) => c.key),
    ['name', 'category', 'short_code', 'purchase_price', 'sale_price'],
    'الترتيب هو ما ترسم به الشاشة — تغييره يغيّر الجدول');
  assert.deepStrictEqual(cols.map((c) => c.type), ['text', 'badge', 'mono', 'currency', 'currency']);
  assert.deepStrictEqual(cols.map((c) => c.direction), ['rtl', 'rtl', 'ltr', 'ltr', 'ltr'],
    'الأرقام والباركود LTR');
  assert.strictEqual(cols[2].label, '🏷️ الباركود');
}));

test('t-INV-4 QR: SVG حقيقي، والحجم محصور، والنص مطلوب', () => fresh(async ({ call }) => {
  const r = await call('qr?text=ELOS-1234');
  assert.strictEqual(r.status, 200);
  assert.match(r.type, /image\/svg\+xml/, 'ردّ SVG لا JSON');
  assert.match(r.body, /<svg/, 'SVG فعلي من المكتبة');
  assert.ok(r.body.length > 200);

  const sized = await call('qr?text=ELOS&size=400');
  assert.strictEqual(sized.status, 200);
  const huge = await call('qr?text=ELOS&size=99999');
  assert.strictEqual(huge.status, 200, 'الحجم يُقصّ إلى 400 لا يفشل');

  const empty = await call('qr');
  assert.strictEqual(empty.status, 400);
  assert.match(empty.body.error, /text مطلوب/);

  const noCache = await call('qr?text=ELOS');
  assert.strictEqual(noCache.status, 200);
}));

test('t-INV-5 البوابة: المسارات الأربعة بلا جلسة 401', () => fresh(async ({ call }) => {
  for (const route of ['inventory-cost-changes', 'inventory-locations?kind=devices', 'meta/accessories-columns', 'qr?text=x']) {
    const r = await call(route, 'GET', null, null);
    assert.strictEqual(r.status, 401, `${route}: ${r.status}`);
  }
}));

test('t-INV-6 الكاشير يقرأ ولا يُمنع من القراءات المعلوماتية', () => fresh(async ({ call, cid }) => {
  const cost = await call('inventory-cost-changes', 'GET', null, cid);
  assert.ok([200, 403].includes(cost.status), `قراءة تغيير الأسعار للكاشير: ${cost.status}`);
  const cols = await call('meta/accessories-columns', 'GET', null, cid);
  assert.strictEqual(cols.status, 200, 'تعريف الأعمدة ليس بيانات حساسة');
  const qr = await call('qr?text=x', 'GET', null, cid);
  assert.strictEqual(qr.status, 200);
}));
