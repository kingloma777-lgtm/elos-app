'use strict';

/**
 * P1/إكسسوارات — CRUD الإكسسوار عبر الموزِّع (`createElosDb`) لا الدالة وحدها.
 *
 * ما يُقاس: المسار والفعل، والبوابة (401 ثم 403)، وشكل الردّ كما تقرأه
 * الشاشة، والأثر في القاعدة (صفّ، حركة، طابور حذف، سجل تدقيق، إعادة تقييم).
 *
 * المرجع: `D:\elos-full\db.js`
 *   POST   /accessories                 26277 — الباركود والحركة الافتتاحية
 *   GET    /accessories/:id             26245 — `{accessory}` + المورد
 *   PUT    /accessories/:id             26802 — جزئي، والعمودان معًا
 *   DELETE /accessories/:id             26931 — ناعم + طابور سحابي
 *   POST   /accessories/:id/add-quantity 26865 — آخر سعر + حركة `in`
 *   POST   /accessories-bulk-import     26591 — صفّ خاطئ لا يُسقط الدفعة
 *   POST   /accessories/average-prices  26736 — توحيد صنفين فأكثر
 */

const test = require('node:test');
const assert = require('node:assert');

const { AppDatabase } = require('../src/db');
const { SliceBackend } = require('../src/backend/slice');
const { DayBackend } = require('../src/backend/day');
const { AccessoryBackend } = require('../src/backend/accessories');
const { createViews } = require('../src/main/db-views');
const { createAuth } = require('../src/main/auth');
const { createElosDb } = require('../src/main/elos-db');
const { tempDir, dbPaths, cleanup } = require('./helpers');

async function fresh(fn) {
  const dir = tempDir('elos-acc-crud-');
  const { dbPath, metaPath } = dbPaths(dir);
  const app = new AppDatabase({ dbPath, metaPath });
  app.open();
  const d = app.db;

  d.prepare("INSERT INTO branches (id, code, name, is_hq, is_active) VALUES (1,'HQ','الرئيسية',1,1)").run();
  d.prepare("INSERT INTO branches (id, code, name, is_hq, is_active) VALUES (2,'TNT','طنطا',0,1)").run();
  d.prepare('UPDATE sync_control SET branch_id = 1 WHERE id = 1').run();
  d.prepare("INSERT INTO settings (branch_id, key, value, category) VALUES (0,'currency','EGP','general')").run();
  d.prepare("INSERT INTO settings (branch_id, key, value, category) VALUES (0,'decimal_places','2','general')").run();
  d.prepare("INSERT INTO warehouses (id, name, type, branch_id, is_active) VALUES (1,'مخزن الإكسسوارات','accessories',1,1)").run();
  d.prepare("INSERT INTO warehouses (id, name, type, branch_id, is_active) VALUES (2,'مخزن طنطا','accessories',2,1)").run();

  const slice = new SliceBackend({ db: app });
  slice.provision();
  const day = new DayBackend({ db: app });
  const accessories = new AccessoryBackend({ db: app });
  const views = createViews({ app });

  const auth = createAuth({ app });
  auth.provision();
  auth.createUser({ username: 'owner', password: 'owner-1234', role: 'admin' });
  // دور قراءة فقط — لقياس 403 على مسارات الكتابة
  const readOnly = JSON.parse(JSON.stringify(auth.roleByName('cashier').permissions));
  readOnly.resources.accessories = { read: true, write: false, delete: false };
  d.prepare("INSERT INTO auth_roles (name, permissions, is_system) VALUES ('reader', ?, 0)")
    .run(JSON.stringify(readOnly));
  auth.createUser({ username: 'watcher', password: 'watcher-1234', role: 'reader' });

  const ctx = { app, slice, day, accessories, views, auth };
  const sid = auth.login({ username: 'owner', password: 'owner-1234' }).sessionId;
  const vid = auth.login({ username: 'watcher', password: 'watcher-1234' }).sessionId;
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
    return await fn({ app, d, ctx, auth, accessories, views, sid, vid, call, dir });
  } finally {
    app.close();
    cleanup(dir);
  }
}

const one = (d, sql, ...a) => d.prepare(sql).get(...a);

// ══════════════════════════════════════════════════════════════════
// POST /accessories — db.js:26277
// ══════════════════════════════════════════════════════════════════

test('t-ACC-1 الإضافة: صفّ واحد، باركود في نطاق الإكسسوار، وحركة افتتاحية', () => fresh(async ({ call, d }) => {
  const r = await call('accessories', 'POST', {
    name: 'كابل Type-C', category: 'كابلات', purchase_price: 18, sale_price: 40, quantity: 10,
  });
  assert.strictEqual(r.status, 200, JSON.stringify(r.body));
  assert.strictEqual(r.body.success, true);
  assert.strictEqual(r.body.message, 'تم إضافة "كابل Type-C" بنجاح');

  // الباركود الآلي: 500000 ≤ code < 900000 — نطاق الإكسسوار (db.js:26327)
  const code = Number(r.body.short_code);
  assert.ok(code >= 500000 && code < 900000, `short_code=${r.body.short_code} خارج النطاق`);
  assert.strictEqual(r.body.barcode, undefined, 'الردّ بلا barcode كما الأصل');

  const acc = one(d, 'SELECT * FROM accessories WHERE id = ?', r.body.id);
  assert.strictEqual(acc.name, 'كابل Type-C');
  assert.strictEqual(acc.barcode, r.body.short_code, 'باركود الصفّ يأخذ الرقم المختصر');
  assert.strictEqual(Number(acc.sale_price), 40);
  // الإضافة تكتب كل عمود بما أُرسل (db.js:26353): `sell_price` لم يُرسَل فبقي
  // صفرًا. هذا سلوك الأصل نفسه لا سهو نقل — وt-ACC-3 يُثبت أن التسعير
  // التلقائي يملأ الاثنين حين يكونان صفرًا معًا.
  assert.strictEqual(Number(acc.sell_price), 0, 'sell_price كما أُرسل (لم يُرسَل)');
  assert.strictEqual(Number(acc.quantity), 10);
  assert.strictEqual(Number(acc.warehouse_id), 1, 'مخزن الإكسسوارات لا NULL');

  const mv = one(d, 'SELECT * FROM accessory_movements WHERE accessory_id = ?', r.body.id);
  assert.ok(mv, 'حركة افتتاحية موجودة');
  assert.strictEqual(mv.type, 'adjustment');
  assert.strictEqual(Number(mv.quantity_before), 0);
  assert.strictEqual(Number(mv.quantity_after), 10);

  const audit = one(d, "SELECT * FROM audit_log WHERE action = 'ACCESSORY_CREATED' ORDER BY id DESC LIMIT 1");
  assert.ok(audit, 'الإضافة مسجَّلة في سجل التدقيق');
}));

test('t-ACC-2 الباركود اليدوي المكرر يُرفض، والمحذوف لا يحجز باركوده', () => fresh(async ({ call, d }) => {
  // باركود يدوي خارج النطاق الآلي
  const first = await call('accessories', 'POST', { name: 'شاحن', barcode: 'CHG-001', purchase_price: 50 });
  assert.strictEqual(first.status, 200, JSON.stringify(first.body));

  const dup = await call('accessories', 'POST', { name: 'شاحن آخر', barcode: 'CHG-001' });
  assert.strictEqual(dup.status, 400);
  assert.match(dup.body.error, /CHG-001/);

  // حذف الأول ثم إعادة استخدام باركوده: المحذوف لا يحجز (db.js:26300)
  const del = await call(`accessories/${first.body.id}`, 'DELETE');
  assert.strictEqual(del.status, 200, JSON.stringify(del.body));

  const again = await call('accessories', 'POST', { name: 'شاحن ثالث', barcode: 'CHG-001' });
  assert.strictEqual(again.status, 200, JSON.stringify(again.body));
}));

test('t-ACC-3 بلا سعر بيع: التسعير التلقائي يملأ العمودين، والمُرسَل يبقى كما هو', () => fresh(async ({ call, d }) => {
  // بلا إعداد autoPricing ⇒ لا تسعير تلقائي، والصفر يبقى صفرًا (لا اختراع سعر)
  const off = await call('accessories', 'POST', { name: 'بلا سعر', purchase_price: 100 });
  assert.strictEqual(off.status, 200, JSON.stringify(off.body));
  assert.strictEqual(Number(one(d, 'SELECT sale_price FROM accessories WHERE id = ?', off.body.id).sale_price), 0);

  // بتسعير 25% وتقريب 5: 100 × 1.25 = 125
  d.prepare("INSERT INTO settings (branch_id, key, value, category) VALUES (0,'autoPricing',?,'pricing')")
    .run(JSON.stringify({ enabled: true, accessories: 25, round: 5 }));
  const on = await call('accessories', 'POST', { name: 'بسعر تلقائي', purchase_price: 100 });
  assert.strictEqual(on.status, 200, JSON.stringify(on.body));
  const row = one(d, 'SELECT sale_price, sell_price FROM accessories WHERE id = ?', on.body.id);
  assert.strictEqual(Number(row.sale_price), 125);
  assert.strictEqual(Number(row.sell_price), 125);

  // سعر مُرسَل > 0 لا يُلمس مهما كان الإعداد
  const sent = await call('accessories', 'POST', { name: 'سعر يدوي', purchase_price: 100, sale_price: 999 });
  assert.strictEqual(Number(one(d, 'SELECT sale_price FROM accessories WHERE id = ?', sent.body.id).sale_price), 999);
}));

test('t-ACC-4 اسم فارغ ⇒ 500 فارغ كما الأصل (Response بلا message)، ولا صفّ يُكتب', () => fresh(async ({ call, d }) => {
  const before = Number(one(d, 'SELECT COUNT(*) AS c FROM accessories').c);
  const r = await call('accessories', 'POST', { name: '   ' });
  assert.strictEqual(r.status, 500, JSON.stringify(r.body));
  assert.strictEqual(Number(one(d, 'SELECT COUNT(*) AS c FROM accessories').c), before);
}));

// ══════════════════════════════════════════════════════════════════
// GET · PUT · DELETE — 26245 · 26802 · 26931
// ══════════════════════════════════════════════════════════════════

test('t-ACC-5 الفتح: `{accessory}` مع اسم المورد، والمؤرشف 404', () => fresh(async ({ call, d }) => {
  d.prepare("INSERT INTO suppliers (id, name, phone, is_active, branch_id) VALUES (1,'مورد','0111',1,1)").run();
  const made = await call('accessories', 'POST', { name: 'شاشة', purchase_price: 200, supplier_id: 1 });
  assert.strictEqual(made.status, 200, JSON.stringify(made.body));

  const got = await call(`accessories/${made.body.id}`);
  assert.strictEqual(got.status, 200);
  assert.ok(got.body.accessory, 'الشكل {accessory}');
  assert.strictEqual(got.body.accessory.name, 'شاشة');
  assert.strictEqual(got.body.accessory.supplier_name, 'مورد');
  assert.strictEqual(got.body.accessory.supplier_phone, '0111');

  await call(`accessories/${made.body.id}`, 'DELETE');
  const gone = await call(`accessories/${made.body.id}`);
  assert.strictEqual(gone.status, 404, 'المحذوف ناعمًا لا يُفتح');
}));

test('t-ACC-6 التعديل جزئي: الحقول المرسلة فقط، والعمودان معًا، والتكلفة تُسجَّل', () => fresh(async ({ call, d }) => {
  const made = await call('accessories', 'POST', {
    name: 'بطارية', purchase_price: 100, sale_price: 150, quantity: 4, min_stock: 2,
  });
  const id = made.body.id;

  const put = await call(`accessories/${id}`, 'PUT', { sell_price: 175 });
  assert.strictEqual(put.status, 200, JSON.stringify(put.body));

  const row = one(d, 'SELECT * FROM accessories WHERE id = ?', id);
  assert.strictEqual(Number(row.sale_price), 175, 'sale_price تبع sell_price');
  assert.strictEqual(Number(row.sell_price), 175);
  assert.strictEqual(Number(row.purchase_price), 100, 'التكلفة لم تُرسَل فلم تُمسّ');
  assert.strictEqual(row.name, 'بطارية', 'الاسم لم يُرسَل فلم يُمسّ');
  assert.strictEqual(Number(row.min_stock), 2);

  // تغيير التكلفة على صنف له كمية ← صفّ في «تغيير أسعار المخزون»
  await call(`accessories/${id}`, 'PUT', { purchase_price: 120 });
  const chg = one(d, 'SELECT * FROM inventory_cost_changes WHERE item_type = ? ORDER BY id DESC LIMIT 1', 'accessory');
  assert.ok(chg, 'إعادة التقييم مسجَّلة');
  assert.strictEqual(Number(chg.old_cost), 100);
  assert.strictEqual(Number(chg.new_cost), 120);
  assert.strictEqual(Number(chg.qty), 4);
  assert.strictEqual(Number(chg.delta), 80, '(120−100) × 4');
}));

test('t-ACC-7 الحذف ناعم: is_active=0، الصفّ باقٍ، وطابور سحابي', () => fresh(async ({ call, d }) => {
  const made = await call('accessories', 'POST', { name: 'محذوف', quantity: 3 });
  const id = made.body.id;

  const del = await call(`accessories/${id}`, 'DELETE');
  assert.strictEqual(del.status, 200, JSON.stringify(del.body));
  assert.strictEqual(del.body.message, 'تم حذف الإكسسوار بنجاح');

  const row = one(d, 'SELECT * FROM accessories WHERE id = ?', id);
  assert.ok(row, 'الصفّ باقٍ — حذف ناعم');
  assert.strictEqual(Number(row.is_active), 0);

  const queued = one(d, 'SELECT * FROM pending_supabase_deletes WHERE table_name = ? AND local_id = ?',
    'sync_accessories', id);
  assert.ok(queued, 'الحذف في طابور السحابة');

  // والحذف الثاني 404 لا نجاح كاذب
  const twice = await call(`accessories/${id}`, 'DELETE');
  assert.strictEqual(twice.status, 404);
}));

// ══════════════════════════════════════════════════════════════════
// add-quantity — 26865
// ══════════════════════════════════════════════════════════════════

test('t-ACC-8 إضافة كمية: آخر سعر، حركة `in`، وإعادة تقييم', () => fresh(async ({ call, d }) => {
  const made = await call('accessories', 'POST', { name: 'كابل', purchase_price: 18, quantity: 10 });
  const id = made.body.id;

  const r = await call(`accessories/${id}/add-quantity`, 'POST', {
    quantity: 5, purchase_price: 20, notes: 'دفعة جديدة',
  });
  assert.strictEqual(r.status, 200, JSON.stringify(r.body));
  assert.strictEqual(r.body.newQuantity, 15);
  assert.strictEqual(r.body.message, 'تمت إضافة 5 وحدة بنجاح');

  const acc = one(d, 'SELECT quantity, purchase_price FROM accessories WHERE id = ?', id);
  assert.strictEqual(Number(acc.quantity), 15);
  assert.strictEqual(Number(acc.purchase_price), 20, 'آخر سعر');

  const mv = one(d, "SELECT * FROM accessory_movements WHERE accessory_id = ? AND type = 'in'", id);
  assert.ok(mv, 'حركة `in` مكتوبة');
  assert.strictEqual(Number(mv.quantity_before), 10);
  assert.strictEqual(Number(mv.quantity_after), 15);
  assert.strictEqual(Number(mv.total_price), 100);

  // كمية غير صحيحة ⇒ 400 بلا كتابة
  const bad = await call(`accessories/${id}/add-quantity`, 'POST', { quantity: 0 });
  assert.strictEqual(bad.status, 400);
  assert.strictEqual(Number(one(d, 'SELECT quantity FROM accessories WHERE id = ?', id).quantity), 15);
}));

// ══════════════════════════════════════════════════════════════════
// bulk-import — 26591
// ══════════════════════════════════════════════════════════════════

test('t-ACC-9 الاستيراد الجماعي: صفّ خاطئ لا يُسقط الدفعة، والباركودات فريدة', () => fresh(async ({ call, d }) => {
  const r = await call('accessories-bulk-import', 'POST', {
    items: [
      { name: 'صنف أ', purchase_price: 10, quantity: 2 },
      { name: '', purchase_price: 5 },
      { name: 'صنف ب', purchase_price: 20, barcode: 'BULK-1' },
      { name: 'صنف ج', purchase_price: 30, barcode: 'BULK-1' },
    ],
  });
  assert.strictEqual(r.status, 200, JSON.stringify(r.body));
  assert.strictEqual(r.body.added, 2, 'اثنان صحيحان');
  assert.strictEqual(r.body.failed, 2, 'اسم فارغ + باركود مكرر');
  assert.strictEqual(r.body.errors.length, 2);
  assert.deepStrictEqual(r.body.errors.map((e) => e.index).sort(), [1, 3]);

  const codes = d.prepare('SELECT short_code FROM accessories ORDER BY id').all().map((x) => x.short_code);
  assert.strictEqual(new Set(codes).size, codes.length, 'لا تكرار في الباركودات');

  const mv = one(d, "SELECT * FROM accessory_movements WHERE type = 'import' ORDER BY id LIMIT 1");
  assert.ok(mv, 'حركة استيراد للكمية الموجبة');

  const empty = await call('accessories-bulk-import', 'POST', { items: [] });
  assert.strictEqual(empty.status, 400);
}));

// ══════════════════════════════════════════════════════════════════
// average-prices — 26736
// ══════════════════════════════════════════════════════════════════

test('t-ACC-10 توحيد الأسعار: صنفان على الأقل، وقيمة واحدة على الأقل', () => fresh(async ({ call, d }) => {
  const a = await call('accessories', 'POST', { name: 'أ', purchase_price: 10, sale_price: 20, quantity: 2 });
  const b = await call('accessories', 'POST', { name: 'ب', purchase_price: 30, sale_price: 40, quantity: 2 });

  // 4.3.1: خطأ التحقق 200 {success:false} (json(obj,400) عندهم يتجاهل الحالة).
  const one_ = await call('accessories/average-prices', 'POST', { item_ids: [a.body.id] });
  assert.strictEqual(one_.status, 200, 'صنف واحد مرفوض');
  assert.strictEqual(one_.body.success, false);

  const none = await call('accessories/average-prices', 'POST', {
    item_ids: [a.body.id, b.body.id], avg_purchase_price: null, avg_sale_price: null,
  });
  assert.strictEqual(none.status, 200, 'بلا قيمة مرفوض');
  assert.strictEqual(none.body.success, false);

  const r = await call('accessories/average-prices', 'POST', {
    item_ids: [a.body.id, b.body.id], avg_purchase_price: 25, avg_sale_price: 50,
  });
  assert.strictEqual(r.status, 200, JSON.stringify(r.body));
  assert.strictEqual(r.body.updated, 2);

  for (const id of [a.body.id, b.body.id]) {
    const row = one(d, 'SELECT purchase_price, sale_price, sell_price FROM accessories WHERE id = ?', id);
    assert.strictEqual(Number(row.purchase_price), 25);
    assert.strictEqual(Number(row.sale_price), 50);
    assert.strictEqual(Number(row.sell_price), 50);
  }
}));

// ══════════════════════════════════════════════════════════════════
// البوابة — 401 · 403 · العزل بين الفروع
// ══════════════════════════════════════════════════════════════════

test('t-ACC-11 بلا جلسة 401، ودور بلا write 403 قبل أي كتابة', () => fresh(async ({ call, vid, d }) => {
  const noSession = await call('accessories', 'POST', { name: 'x' }, null);
  assert.strictEqual(noSession.status, 401);

  const before = Number(one(d, 'SELECT COUNT(*) AS c FROM accessories').c);
  const forbidden = await call('accessories', 'POST', { name: 'x' }, vid);
  assert.strictEqual(forbidden.status, 403);
  assert.strictEqual(Number(one(d, 'SELECT COUNT(*) AS c FROM accessories').c), before, 'لا كتابة بعد الرفض');

  // القراءة مسموحة له
  const read = await call('accessories', 'GET', null, vid);
  assert.strictEqual(read.status, 200);
}));

test('t-ACC-12 العزل بين الفروع: مخزن فرع آخر لا يُقبل، والصنف يُسجَّل في فرع صاحبه', () => fresh(async ({ call, d, auth }) => {
  auth.createUser({ username: 'tanta', password: 'tanta-1234', role: 'admin', branchId: 2 });
  // بوابة فرع الجهاز (4.3.1): المربوط بفرع 2 يدخل من جهاز فرعه فقط.
  const tantaSid = auth.login({ username: 'tanta', password: 'tanta-1234', deviceBranchId: 2 }).sessionId;
  assert.ok(tantaSid, 'دخول مستخدم فرع طنطا');

  // يطلب مخزن الرئيسية (1) وهو من فرع 2 ← يُستبدل بمخزن فرعه (2)
  const made = await call('accessories', 'POST', {
    name: 'صنف طنطا', purchase_price: 10, quantity: 1, warehouse_id: 1,
  }, tantaSid);
  assert.strictEqual(made.status, 200, JSON.stringify(made.body));

  const row = one(d, 'SELECT branch_id, warehouse_id FROM accessories WHERE id = ?', made.body.id);
  assert.strictEqual(Number(row.branch_id), 2, 'الصنف في فرع صاحبه لا فرع آخر');
  assert.strictEqual(Number(row.warehouse_id), 2, 'مخزن فرع آخر مرفوض ← مخزن فرعه');

  // ومخزنه هو يُقبل كما هو
  const ok = await call('accessories', 'POST', { name: 'صنف طنطا ٢', quantity: 1, warehouse_id: 2 }, tantaSid);
  assert.strictEqual(Number(one(d, 'SELECT warehouse_id FROM accessories WHERE id = ?', ok.body.id).warehouse_id), 2);
}));
