'use strict';

/**
 * 🚚📦 قراءات الموردين والإكسسوارات.
 *
 * المرجع: `D:\elos-full\db.js` — 14729 (`supplier-payments`) · 14761
 * (`supplier-sales-report`) · 26997 (`accessory-sales`) · 10197
 * (`accessory-purchase-returns`).
 *
 * ما تحرسه هذه المجموعة:
 *   · **مدفوعات اليوم من مصدرين**: الجدول الجديد أولًا، ولو فاضي يُقرأ الدفتر
 *     القديم (`cash_ledger`) — باسم مورد مشتق من **نمط المرجع**، لأن الدفتر
 *     لا يحمل `supplier_id`.
 *   · **ربح المورد محسوب على أول شراء للجهاز** (`Map` بأول ظهور، نفس سلوك
 *     `find` عندهم) — لا على آخر شراء ولا على المتوسط.
 *   · **مبيعات الإكسسوار المرتجع لا تظهر**، وربح السطر =
 *     (سعر البيع − التكلفة) × الكمية، والشكل يضيف `total_amount` و`total`.
 *   · **مرتجع التوريد يُرشَّح بأثر شرائي** لا بنوع الحركة وحده، ونوع التسوية
 *     يُشتق من نص الملاحظات.
 */

const test = require('node:test');
const assert = require('node:assert');

const { AppDatabase } = require('../src/db');
const { SliceBackend } = require('../src/backend/slice');
const { SettingsBackend } = require('../src/backend/settings');
const { AccessoryBackend } = require('../src/backend/accessories');
const { SupplierBackend } = require('../src/backend/suppliers');
const { createViews } = require('../src/main/db-views');
const { createAuth } = require('../src/main/auth');
const { createElosDb } = require('../src/main/elos-db');
const { tempDir, dbPaths, cleanup } = require('./helpers');

async function fresh(fn) {
  const dir = tempDir('elos-sar-');
  const { dbPath, metaPath } = dbPaths(dir);
  const app = new AppDatabase({ dbPath, metaPath });
  app.open();
  const d = app.db;

  d.prepare("INSERT INTO branches (id, code, name, is_hq, is_active) VALUES (1,'HQ','الرئيسية',1,1)").run();
  d.prepare('INSERT OR IGNORE INTO sync_control (id, branch_id) VALUES (1, 1)').run();

  const slice = new SliceBackend({ db: app });
  slice.provision();
  const settings = new SettingsBackend({ db: app });
  const views = createViews({ app });
  const accessories = new AccessoryBackend({ db: app, views });
  const suppliers = new SupplierBackend({ db: app, views });
  const auth = createAuth({ app });
  auth.provision();
  auth.createUser({ username: 'owner', password: 'owner-1234', role: 'admin' });

  const ctx = { app, slice, settings, views, accessories, suppliers, auth };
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

  const supplier = (id, name) => d.prepare(
    'INSERT INTO suppliers (id, name, phone, opening_balance, balance, branch_id) VALUES (?, ?, ?, 0, 0, 1)'
  ).run(id, name, `0100000000${id}`);

  const acc = (id, extra = {}) => d.prepare(`
    INSERT INTO accessories (id, name, barcode, quantity, purchase_price, sell_price, category, brand, branch_id)
    VALUES (?, ?, ?, 10, ?, ?, 'شواحن', 'Anker', 1)
  `).run(id, extra.name || 'شاحن سريع', `ACC-${id}`,
    extra.cost === undefined ? 40 : extra.cost,
    extra.price === undefined ? 90 : extra.price);

  try {
    return await fn({ app, d, call, supplier, acc });
  } finally {
    app.close();
    cleanup(dir);
  }
}

// ══════════════════════════════════════════════════════════════════════
// GET /supplier-payments — db.js:14729
// ══════════════════════════════════════════════════════════════════════
test('t-SR-1: مدفوعات المورد — الجدول الجديد أولًا ثم الدفتر القديم', async () => {
  await fresh(async ({ d, call, supplier }) => {
    supplier(1, 'مورد أ');

    // بلا أي مدفوعة ⇒ القائمة فارغة (المصدران فارغان)
    const empty = await call('supplier-payments?date=2026-03-01');
    assert.strictEqual(empty.status, 200);
    assert.deepStrictEqual(empty.body, []);

    // الدفتر القديم: المرجع `supplier_payment_1` هو ما يربطه بالمورد
    d.prepare(`
      INSERT INTO cash_ledger (kind, amount, ref, note, created_at, branch_id)
      VALUES ('out', 250, 'supplier_payment_1', 'سداد قديم', '2026-03-01 09:00:00', 1)
    `).run();
    // حركة ليست سداد مورد ⇒ لا تظهر
    d.prepare(`
      INSERT INTO cash_ledger (kind, amount, ref, note, created_at, branch_id)
      VALUES ('out', 99, 'expense_1', 'مصروف', '2026-03-01 10:00:00', 1)
    `).run();

    const old = await call('supplier-payments?date=2026-03-01');
    assert.strictEqual(old.status, 200, JSON.stringify(old.body));
    assert.strictEqual(old.body.length, 1);
    assert.strictEqual(Number(old.body[0].amount), 250);
    assert.strictEqual(old.body[0].supplier_name, 'مورد أ', 'الاسم من نمط المرجع');

    // الجدول الجديد بمدفوعة ⇒ يتقدّم على الدفتر القديم (لا دمج)
    d.prepare(`
      INSERT INTO supplier_transactions (supplier_id, type, amount, notes, created_at, branch_id)
      VALUES (1, 'payment', 300, 'سداد جديد', '2026-03-01 11:00:00', 1)
    `).run();
    d.prepare(`
      INSERT INTO supplier_transactions (supplier_id, type, amount, notes, created_at, branch_id)
      VALUES (1, 'payment', 50, 'سداد أقدم', '2026-03-01 08:00:00', 1)
    `).run();

    const fresh2 = await call('supplier-payments?date=2026-03-01');
    assert.strictEqual(fresh2.status, 200);
    assert.strictEqual(fresh2.body.length, 2, 'الدفتر القديم لا يُضاف');
    assert.deepStrictEqual(fresh2.body.map((r) => Number(r.amount)), [300, 50], 'الأحدث أولًا');
    assert.ok(fresh2.body.every((r) => r.supplier_name === 'مورد أ'));

    // يوم آخر ⇒ لا شيء
    const otherDay = await call('supplier-payments?date=2026-03-02');
    assert.deepStrictEqual(otherDay.body, []);
  });
});

// ══════════════════════════════════════════════════════════════════════
// GET /supplier-sales-report — db.js:14761
// ══════════════════════════════════════════════════════════════════════
test('t-SR-2: كشف مبيعات المورد — الشراء والبيع والربح', async () => {
  await fresh(async ({ d, call, supplier }) => {
    supplier(1, 'مورد أ');

    // جهاز اشتريناه من المورد بـ ١٠٠٠ وبِيع بـ ١٥٠٠
    d.prepare(`
      INSERT INTO devices (id, type, model, storage, condition, imei1, purchase_cost, expected_price,
                           status, warehouse_id, branch_id, short_code, supplier_id)
      VALUES (501, 'iPhone', '13', '128', 'used', '35000000501', 1000, 1500, 'sold', NULL, 1, '501', 1)
    `).run();
    d.prepare(`
      INSERT INTO purchases (id, device_id, supplier_id, source_type, total_cost, paid_now, created_at, branch_id)
      VALUES (1, 501, 1, 'vendor', 1000, 1000, '2026-04-01 10:00:00', 1)
    `).run();
    d.prepare(`
      INSERT INTO sales (id, device_id, client_id, sell_price, discount, paid_now, status, created_at, branch_id)
      VALUES (1, 501, NULL, 1500, 100, 900, 'completed', '2026-04-10 10:00:00', 1)
    `).run();

    // جهاز اشتريناه من مورد تاني — لا يظهر في كشف مورد أ.
    // المعرّف يُحسب وقت التشغيل: `slice.provision()` تبذر موردين، فأي رقم
    // ثابت قد يصطدم بها.
    const other = d.prepare('SELECT COALESCE(MAX(id), 0) + 1 AS n FROM suppliers').get().n;
    supplier(other, 'مورد ب');
    d.prepare(`
      INSERT INTO devices (id, type, model, storage, condition, imei1, purchase_cost, expected_price,
                           status, warehouse_id, branch_id, short_code, supplier_id)
      VALUES (502, 'iPhone', '12', '64', 'used', '35000000502', 800, 1100, 'in_stock', NULL, 1, '502', ?)
    `).run(other);
    d.prepare(`
      INSERT INTO purchases (id, device_id, supplier_id, source_type, total_cost, paid_now, created_at, branch_id)
      VALUES (3, 502, ?, 'vendor', 800, 800, '2026-04-02 10:00:00', 1)
    `).run(other);

    const res = await call('supplier-sales-report?supplier_id=1');
    assert.strictEqual(res.status, 200, JSON.stringify(res.body));
    assert.strictEqual(res.body.success, true);
    assert.strictEqual(res.body.supplier.name, 'مورد أ');
    assert.strictEqual(res.body.purchases.length, 1, 'مشتريات مورد آخر مستبعدة');
    assert.strictEqual(res.body.sales.length, 1);

    const st = res.body.stats;
    assert.strictEqual(st.total_purchased, 1);
    assert.strictEqual(st.total_sold, 1);
    assert.strictEqual(st.total_purchase_value, 1000);
    assert.strictEqual(st.total_sales_value, 1500);
    assert.strictEqual(st.total_discount, 100);
    assert.strictEqual(st.total_paid, 900);
    assert.strictEqual(st.total_profit, 500, '١٥٠٠ − ١٠٠٠');
    assert.strictEqual(st.profit_percentage, 50);

    // فلتر التاريخ يستبعد البيع في ١٠ أبريل ويُبقي الشراء في ١ أبريل
    const narrow = await call('supplier-sales-report?supplier_id=1&to=2026-04-03');
    assert.strictEqual(narrow.body.purchases.length, 1);
    assert.strictEqual(narrow.body.sales.length, 0, 'البيع بعد المدى');
    assert.strictEqual(narrow.body.stats.total_profit, 0);

    const noId = await call('supplier-sales-report');
    assert.strictEqual(noId.status, 400);
    const ghost = await call('supplier-sales-report?supplier_id=99');
    assert.strictEqual(ghost.status, 404);
  });
});

test('t-SR-3: شراءان لنفس الجهاز — التكرار والاختيار كما في الأصل حرفيًا', async () => {
  await fresh(async ({ d, call, supplier }) => {
    supplier(1, 'مورد أ');

    // 🔴 **عيب محفوظ بقصد لا سهوًا.** الاستعلام يربط `sales` بـ`purchases`
    //    على الجهاز، فبيع واحد لجهاز له **شراءان** يظهر **مرتين** في
    //    `sales`، ويُحسب ربحه مرتين. و`Map` في الأصل يختار **أول ظهور**
    //    في ترتيب `created_at DESC` — أي **أحدث** شراء، لا أقدمه.
    //    النتيجة في هذا السيناريو: ٦٠٠ ربح و«٢ مبيعة» لبيع واحد.
    //    التصحيح يغيّر عقد الشاشة، فلا يُصلَح هنا: يُثبَّت ويُبلَّغ عنه.
    d.prepare(`
      INSERT INTO devices (id, type, model, storage, condition, imei1, purchase_cost, expected_price,
                           status, warehouse_id, branch_id, short_code, supplier_id)
      VALUES (503, 'iPhone', '11', '64', 'used', '35000000503', 1000, 1500, 'sold', NULL, 1, '503', 1)
    `).run();
    d.prepare(`
      INSERT INTO purchases (id, device_id, supplier_id, source_type, total_cost, paid_now, created_at, branch_id)
      VALUES (1, 503, 1, 'vendor', 1000, 1000, '2026-04-01 10:00:00', 1)
    `).run();
    d.prepare(`
      INSERT INTO purchases (id, device_id, supplier_id, source_type, total_cost, paid_now, created_at, branch_id)
      VALUES (2, 503, 1, 'vendor', 1200, 0, '2026-04-05 10:00:00', 1)
    `).run();
    d.prepare(`
      INSERT INTO sales (id, device_id, client_id, sell_price, discount, paid_now, status, created_at, branch_id)
      VALUES (1, 503, NULL, 1500, 0, 1500, 'completed', '2026-04-10 10:00:00', 1)
    `).run();

    const res = await call('supplier-sales-report?supplier_id=1');
    assert.strictEqual(res.status, 200, JSON.stringify(res.body));
    assert.strictEqual(res.body.purchases.length, 2);
    assert.strictEqual(res.body.sales.length, 2, 'بيع واحد يظهر مرتين (ربط الشراء)');
    assert.strictEqual(res.body.stats.total_sold, 2);
    assert.strictEqual(res.body.stats.total_sales_value, 3000);
    assert.strictEqual(res.body.stats.total_profit, 600, '(١٥٠٠ − ١٢٠٠) × ٢ — أحدث شراء');
  });
});

// ══════════════════════════════════════════════════════════════════════
// GET /accessory-sales — db.js:26997
// ══════════════════════════════════════════════════════════════════════
test('t-AR-1: مبيعات الإكسسوار — المرتجع مخفي والربح لكل سطر', async () => {
  await fresh(async ({ d, call, acc }) => {
    acc(801, { name: 'شاحن سريع', cost: 40, price: 90 });
    d.prepare("INSERT INTO clients (id, name, phone, opening_balance, branch_id) VALUES (1, 'أحمد', '01111111111', 0, 1)").run();

    d.prepare(`
      INSERT INTO accessory_movements (id, accessory_id, client_id, type, quantity, quantity_before,
                                       quantity_after, unit_price, total_price, paid_amount, status, created_at, branch_id)
      VALUES (1, 801, 1, 'sale', -2, 10, 8, 90, 180, 180, 'completed', '2026-05-01 10:00:00', 1)
    `).run();
    // مرتجع ⇒ مخفي
    d.prepare(`
      INSERT INTO accessory_movements (id, accessory_id, client_id, type, quantity, quantity_before,
                                       quantity_after, unit_price, total_price, paid_amount, status, created_at, branch_id)
      VALUES (2, 801, 1, 'sale', -1, 8, 7, 90, 90, 90, 'returned', '2026-05-02 10:00:00', 1)
    `).run();
    // حالة NULL ⇒ تُعدّ بيعًا (الشرط `status IS NULL OR status != 'returned'`)
    d.prepare(`
      INSERT INTO accessory_movements (id, accessory_id, client_id, type, quantity, quantity_before,
                                       quantity_after, unit_price, total_price, paid_amount, created_at, branch_id)
      VALUES (3, 801, NULL, 'sale', -1, 7, 6, 90, 90, 0, '2026-05-03 10:00:00', 1)
    `).run();
    // حركة ليست بيعًا ⇒ لا تظهر
    d.prepare(`
      INSERT INTO accessory_movements (id, accessory_id, type, quantity, quantity_before,
                                       quantity_after, created_at, branch_id)
      VALUES (4, 801, 'adjustment', 5, 6, 11, '2026-05-04 10:00:00', 1)
    `).run();

    const res = await call('accessory-sales');
    assert.strictEqual(res.status, 200, JSON.stringify(res.body));
    assert.deepStrictEqual(res.body.map((r) => r.id), [3, 1], 'الأحدث أولًا، والمرتجع مخفي');

    const first = res.body.find((r) => r.id === 1);
    assert.strictEqual(Number(first.profit), 100, '(٩٠ − ٤٠) × ٢');
    assert.strictEqual(Number(first.total_amount), 180);
    assert.strictEqual(Number(first.total), 180);
    assert.strictEqual(first.accessory_name, 'شاحن سريع');
    assert.strictEqual(first.client_name, 'أحمد');
    assert.strictEqual(first.customer_phone, '01111111111');

    const third = res.body.find((r) => r.id === 3);
    assert.strictEqual(third.client_name, null, 'بيع بدون عميل');

    // البحث بالاسم والهاتف
    const byName = await call(`accessory-sales?search=${encodeURIComponent('شاحن')}`);
    assert.strictEqual(byName.body.length, 2);
    const byPhone = await call('accessory-sales?search=0111');
    assert.strictEqual(byPhone.body.length, 1);
    const noHit = await call('accessory-sales?search=zzz');
    assert.deepStrictEqual(noHit.body, []);

    // المدى شامل الطرفين هنا (date(col) >= / <=) — سلوك هذا المسار وحده
    const range = await call('accessory-sales?from=2026-05-01&to=2026-05-01');
    assert.deepStrictEqual(range.body.map((r) => r.id), [1]);
  });
});

// ══════════════════════════════════════════════════════════════════════
// GET /accessory-purchase-returns — db.js:10197
// ══════════════════════════════════════════════════════════════════════
test('t-AR-2: مرتجع التوريد — الأثر الشرائي ونوع التسوية من النص', async () => {
  await fresh(async ({ d, call, supplier, acc }) => {
    supplier(1, 'مورد أ');
    acc(801);

    const ins = (id, notes, refType, refId) => d.prepare(`
      INSERT INTO accessory_movements (id, accessory_id, supplier_id, type, quantity, quantity_before,
                                       quantity_after, unit_price, total_price, notes, reference_type, reference_id,
                                       refund_amount, created_at, branch_id)
      VALUES (?, 801, 1, 'return', 2, 10, 12, 40, 80, ?, ?, ?, 80, '2026-06-01 10:00:00', 1)
    `).run(id, notes, refType, refId);

    ins(1, 'مرتجع شراء — استرداد نقدي', 'purchase_return', 10);
    ins(2, 'مرتجع توريد — محفظة', null, null);
    ins(3, 'إرجاع — بنك', 'invoice_return', 11);
    ins(4, 'إرجاع — دائن', 'quick_return', 12);
    ins(5, 'إرجاع عادي', null, null);          // بلا أثر شرائي ⇒ مستبعد
    ins(6, 'مرتجع شراء بلا تصنيف', 'purchase_return', 13);

    const res = await call('accessory-purchase-returns');
    assert.strictEqual(res.status, 200, JSON.stringify(res.body));
    assert.strictEqual(res.body.success, true);
    assert.deepStrictEqual(res.body.data.map((r) => r.id).sort((a, b) => a - b), [1, 2, 3, 4, 6]);

    const byId = new Map(res.body.data.map((r) => [r.id, r]));
    assert.strictEqual(byId.get(1).settlement_type, 'استرداد نقدي');
    assert.strictEqual(byId.get(2).settlement_type, 'استرداد محفظة');
    assert.strictEqual(byId.get(3).settlement_type, 'استرداد بنكي');
    assert.strictEqual(byId.get(4).settlement_type, 'رصيد دائن');
    assert.strictEqual(byId.get(6).settlement_type, 'خصم من الرصيد', 'الافتراضي');

    assert.strictEqual(byId.get(1).supplier_name, 'مورد أ');
    assert.strictEqual(byId.get(1).accessory_name, 'شاحن سريع');
    assert.strictEqual(Number(byId.get(1).refund_amount), 80);
    assert.strictEqual(byId.get(1).return_reason, 'مرتجع شراء — استرداد نقدي');
  });
});
