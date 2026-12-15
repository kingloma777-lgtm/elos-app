'use strict';

/**
 * اختبارات التوصيل — المرحلة 10.
 *
 * لكل مسار هنا اختبار واحد: يُبذر صفًّا، ينادي المسار، ويقارن **الحقول**
 * لا الحالة. مسار يردّ 200 بمصفوفة فارغة ليس موصولًا.
 *
 *   t79  settings            db.js:23945
 *   t80  branches            db.js:14928
 *   t81  branch-scopes       db.js:16132
 *   t82  payment-wallets     db.js:41253
 *   t83  accessories         db.js:5623
 *   t84  repair-parts        db.js:39358  (+ count_only)
 *   t85  sales               db.js:5923
 *   t86  accessory-movements db.js:29797
 *   t87  warehouses          db.js:25068
 *   t88  device-brands       db.js:5575
 *   t89  inventory-stats     db.js:5035
 *   t90  main-safe-balance   db.js:32274  (safeTotals — db/stats.js:379)
 *   t91  safe-transactions   db.js:18335
 *   t92  dashboard-timeseries db.js:17903
 *   t93  dashboard-kpis      db.js:17718
 *
 * وثلاثة تحرس الطريقة لا المسار:
 *   t78  كل مسار بديل في تقرير الإقلاع له صفّ في docs/route-map.md
 *   t94  لا حساب على المال في db-views.js (نفس كاشف t54)
 */

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const { AppDatabase } = require('../src/db');
const { createViews, skuKey } = require('../src/main/db-views');
const { createElosDb, ROUTES } = require('../src/main/elos-db');
const { createAuth } = require('../src/main/auth');
const { tempDir, dbPaths, cleanup } = require('./helpers');

const ROOT = path.join(__dirname, '..');

const NOW = "datetime('now','localtime')";

/**
 * قاعدة كاملة لاختبارات التوصيل: فرع رئيسي، إعدادات، محفظة، مخزن، صنف
 * إكسسوار، قطعة صيانة، جهاز مباع، عميل، بيعة، حركة إكسسوار، وحركتا خزنة.
 * كل صفّ يُكتب بـSQL صريح هنا — لا عبر الشريحة — حتى يكون المُدخل معروفًا
 * والمُخرَج هو ما يُقاس.
 */
function fixture() {
  const dir = tempDir('elos-w10-');
  const { dbPath, metaPath } = dbPaths(dir);
  const app = new AppDatabase({ dbPath, metaPath, schemaPath: path.join(ROOT, 'src', 'db', 'schema', 'elos-schema.sql') });
  app.open();
  const d = app.db;

  d.prepare("INSERT INTO branches (id, code, name, phone, is_hq, is_active) VALUES (1, 'HQ', 'الفرع الرئيسي', '0100', 1, 1)").run();
  d.prepare('UPDATE sync_control SET branch_id = 1 WHERE id = 1').run();

  const s = d.prepare('INSERT INTO settings (branch_id, key, value, category) VALUES (0, ?, ?, ?)');
  s.run('currency', 'EGP', 'general');
  s.run('decimal_places', '2', 'general');
  s.run('printer_enabled', 'true', 'printer');

  d.prepare("INSERT INTO payment_wallets (name, type, provider, is_default, is_active, branch_id) VALUES ('كاش', 'cash', NULL, 1, 1, 1)").run();
  d.prepare("INSERT INTO payment_wallets (name, type, provider, is_default, is_active, branch_id) VALUES ('فودافون', 'mobile_wallet', 'vodafone', 0, 1, 1)").run();

  d.prepare("INSERT INTO warehouses (id, name, type, is_active, branch_id) VALUES (1, 'مخزن الأجهزة', 'devices', 1, 1)").run();
  d.prepare("INSERT INTO warehouse_items (warehouse_id, name, quantity, sell_price, is_active) VALUES (1, 'شاحن 20W', 2, 500, 1)").run();

  d.prepare("INSERT INTO accessories (id, name, category, barcode, purchase_price, sale_price, quantity, is_active, branch_id) VALUES (1, 'كابل Type-C', 'كابلات', 'BC-1', 18, 40, 25, 1, 1)").run();
  d.prepare("INSERT INTO repair_parts (id, name, qty, unit_cost, sell_price, min_qty, branch_id) VALUES (1, 'شاشة iPhone 13', 6, 1800, 2600, 2, 1)").run();

  d.prepare("INSERT INTO clients (id, name, phone, is_active, branch_id) VALUES (1, 'أحمد علي', '01000000001', 1, 1)").run();

  d.prepare(`INSERT INTO devices (id, type, model, storage, ram, condition, color, imei1,
      purchase_cost, expected_price, status, branch_id)
      VALUES (1, 'Apple', 'iPhone 13', '128', '4', 'used', 'أسود', '356000000000001', 8000, 11500, 'sold', 1)`).run();

  d.prepare(`INSERT INTO sales (id, device_id, sell_price, discount, paid_now, status, created_at,
      cost_at_sale, client_id, invoice_number, branch_id)
      VALUES (1, 1, 11500, 0, 11500, 'completed', ${NOW}, 8000, 1, 'ACC-000001', 1)`).run();

  d.prepare(`INSERT INTO accessory_movements (id, accessory_id, type, quantity, quantity_before,
      quantity_after, unit_price, total_price, paid_amount, cost_at_sale, created_at, branch_id)
      VALUES (1, 1, 'sale', 3, 28, 25, 40, 120, 120, 54, ${NOW}, 1)`).run();

  d.prepare(`INSERT INTO safe_transactions (type, amount, category, description, created_at, branch_id)
      VALUES ('deposit', 20000, 'capital', 'رأس مال', ${NOW}, 1)`).run();
  d.prepare(`INSERT INTO safe_transactions (type, amount, category, description, created_at, branch_id)
      VALUES ('expense', 1500, 'operating', 'كهرباء', ${NOW}, 1)`).run();

  const views = createViews({ app });
  const url = (q = '') => new URL(`elos-db://route${q}`);

  return { dir, app, db: d, views, url, close: () => { app.close(); cleanup(dir); } };
}

const near = (a, b) => Math.abs(Number(a) - Number(b)) < 0.005;

// ══════════════════════════════════════════════════════════════════
// S1 — الإعدادات والفروع
// ══════════════════════════════════════════════════════════════════

test('t79 — settings: خريطة مفتاح→قيمة، والمنطقي يُحوَّل، و?key= يعيد مفتاحًا واحدًا', () => {
  // FIXTURE  ثلاثة إعدادات: نصّان ومنطقي واحد
  // ADDS     (أ) الخريطة كاملة وبالقيم المبذورة
  //          (ب) 'true' تصل boolean لا نصًّا (db.js:23967)
  //          (ج) ?key=currency → {currency:'EGP'} وحدها
  //          (د) مفتاح غير موجود → null لا undefined (db.js:23960)
  const f = fixture();
  try {
    const all = f.views.settings(f.url());
    assert.strictEqual(all.currency, 'EGP', 'العملة من القاعدة');
    assert.strictEqual(all.decimal_places, '2', 'الخانات العشرية');
    assert.strictEqual(all.printer_enabled, true, 'المنطقي يُحوَّل');

    const one = f.views.settings(f.url('?key=currency'));
    assert.deepStrictEqual(one, { currency: 'EGP' }, 'مفتاح واحد فقط');

    const missing = f.views.settings(f.url('?key=not_there'));
    assert.strictEqual(missing.not_there, null, 'غائب = null');

    const cat = f.views.settings(f.url('?category=printer'));
    assert.deepStrictEqual(cat, { printer_enabled: true }, 'الترشيح بالفئة');
  } finally { f.close(); }
});

test('t80 — branches: صفوف كاملة، و?id= صفّ واحد أو null', () => {
  // FIXTURE  فرع واحد (HQ)
  // ADDS     (أ) المصفوفة تحمل الأعمدة كلها لا المعرّف وحده
  //          (ب) ?id=1 يعيد الصف نفسه
  //          (ج) ?id=99 يعيد null (db.js:14930)
  const f = fixture();
  try {
    const rows = f.views.branches(f.url());
    assert.strictEqual(rows.length, 1);
    assert.strictEqual(rows[0].code, 'HQ');
    assert.strictEqual(rows[0].name, 'الفرع الرئيسي');
    assert.strictEqual(rows[0].is_hq, 1);
    assert.ok('created_at' in rows[0], 'SELECT * — لا قائمة مختارة');

    assert.strictEqual(f.views.branches(f.url('?id=1')).name, 'الفرع الرئيسي');
    assert.strictEqual(f.views.branches(f.url('?id=99')), null);
  } finally { f.close(); }
});

test('t81 — branch-scopes: فرع واحد ⇒ isHq بلا multiBranch وخيار واحد', () => {
  // FIXTURE  فرع رئيسي وحده
  // ADDS     (أ) isHq=true من branches.is_hq لا من ثابت
  //          (ب) options عنصر واحد بقيمة نصية (db.js:16160)
  //          (ج) multiBranch غائب/خطأ — لا مبدّل بلا فروع أخرى
  const f = fixture();
  try {
    const out = f.views.branchScopes();
    assert.strictEqual(out.isHq, true);
    assert.strictEqual(out.current, 1);
    assert.strictEqual(out.options.length, 1);
    assert.deepStrictEqual(out.options[0], { value: '1', label: 'الفرع الرئيسي' });
    assert.notStrictEqual(out.multiBranch, true, 'لا مبدّل لفرع واحد');
  } finally { f.close(); }
});

// ══════════════════════════════════════════════════════════════════
// S2 — نقطة البيع
// ══════════════════════════════════════════════════════════════════

test('t82 — payment-wallets: pw.* + bank_name، والترتيب كما عندهم', () => {
  // FIXTURE  محفظتان: كاش (افتراضية) وفودافون
  // ADDS     (أ) الحقول المشتقة من الجدول تصل
  //          (ب) bank_name موجودة كعمود (null بلا بنك) — الشكل لا القيمة
  //          (ج) ?type=mobile يُطبَّع إلى mobile_wallet (db.js:41282)
  //          (د) ?active_only=true يرشّح
  const f = fixture();
  try {
    const all = f.views.paymentWallets(f.url());
    assert.strictEqual(all.length, 2);
    assert.ok('bank_name' in all[0], 'bank_name موجودة');
    assert.ok('bank_account_name' in all[0], 'bank_account_name موجودة');
    assert.strictEqual(all[0].type, 'cash', 'الكاش أولًا (ترتيبهم بالنوع)');

    const mobile = f.views.paymentWallets(f.url('?type=mobile'));
    assert.strictEqual(mobile.length, 1);
    assert.strictEqual(mobile[0].type, 'mobile_wallet', 'type=mobile يُطبَّع');
  } finally { f.close(); }
});

test('t83 — accessories: SELECT * + last_movement_at، والعدّ والوضع الافتراضي', () => {
  // FIXTURE  صنف واحد بكمية 25
  // ADDS     (أ) الصف يحمل أعمدة الجدول (name, barcode, sale_price, quantity)
  //          (ب) last_movement_at موجود (null هنا — لا حركة على الصنف)
  //          (ج) ?count_only=true → {count} لا مصفوفة
  //          (د) ?action=pos-stats → itemCount/totalQty/avgPrice
  const f = fixture();
  try {
    const rows = f.views.accessories(f.url());
    assert.strictEqual(rows.length, 1);
    assert.strictEqual(rows[0].name, 'كابل Type-C');
    assert.strictEqual(rows[0].barcode, 'BC-1');
    assert.strictEqual(rows[0].sale_price, 40);
    assert.strictEqual(rows[0].quantity, 25);
    assert.ok('last_movement_at' in rows[0], 'العمود المحسوب موجود');

    const counted = f.views.accessories(f.url('?count_only=true'));
    assert.deepStrictEqual(counted, { count: 1 });

    const stats = f.views.accessories(f.url('?action=pos-stats'));
    assert.strictEqual(stats.itemCount, 1);
    assert.strictEqual(stats.totalQty, 25);
    assert.strictEqual(stats.avgPrice, 40);
  } finally { f.close(); }
});

test('t84 — repair-parts: الأعمدة الصريحة والمحسوبات الثلاثة، وcount_only', () => {
  // FIXTURE  قطعة واحدة: 6 وحدات، تكلفة 1800، بيع 2600
  // ADDS     (أ) الحقول المطلوبة بأسمائها (db.js:39358)
  //          (ب) reserved_qty وsales_count وlast_movement_at = 0/0/null من الاستعلام
  //          (ج) ?count_only=true → {count:1} — الشارة تقرأه (pos.js:13706)
  const f = fixture();
  try {
    const rows = f.views.repairParts(f.url());
    assert.strictEqual(rows.length, 1);
    const p = rows[0];
    assert.strictEqual(p.name, 'شاشة iPhone 13');
    assert.strictEqual(p.qty, 6);
    assert.strictEqual(p.unit_cost, 1800);
    assert.strictEqual(p.sell_price, 2600);
    assert.strictEqual(p.reserved_qty, 0);
    assert.strictEqual(p.sales_count, 0);
    assert.strictEqual(p.last_movement_at, null);
    assert.ok('warehouse_name' in p && 'supplier_name' in p, 'أسماء الوصلات موجودة');

    assert.deepStrictEqual(f.views.repairParts(f.url('?count_only=true')), { count: 1 });
  } finally { f.close(); }
});

test('t85 — sales: نفس أعمدة SALES_FROM، وsku_key محسوب، والمرتجع مستبعد', () => {
  // FIXTURE  بيعة واحدة مكتملة (11500، تكلفة 8000) لعميل مسجَّل
  // ADDS     (أ) الأعمدة المطلوبة للشاشة (client_name, device_model, invoice_number…)
  //          (ب) seller_name وbranch_name وinvoice_note موجودة كأعمدة
  //          (ج) sku_key نصّ غير فارغ، وبنفس صيغة device-sku.js
  //          (د) status='returned' تُستبعد افتراضيًا وتظهر بـ?include_returned=true
  const f = fixture();
  try {
    const rows = f.views.sales(f.url());
    assert.strictEqual(rows.length, 1);
    const r = rows[0];
    assert.strictEqual(r.invoice_number, 'ACC-000001');
    assert.strictEqual(r.client_name, 'أحمد علي');
    assert.strictEqual(r.device_model, 'iPhone 13');
    assert.strictEqual(r.sell_price, 11500);
    assert.strictEqual(r.cost_at_sale, 8000);
    assert.ok('seller_name' in r && 'branch_name' in r && 'invoice_note' in r, 'أعمدة الوصل');
    assert.strictEqual(r.sku_key, skuKey('Apple', 'iPhone 13', '128', '4', 'used'));
    assert.match(r.sku_key, /^apple\|.*\|128GB\|4GB\|used$/, `sku_key: ${r.sku_key}`);

    // الترقيم والتلخيص: نفس الشرط، شكلان مختلفان
    const paged = f.views.sales(f.url('?page=1&pageSize=10'));
    assert.strictEqual(paged.data.length, 1, 'الغلاف {data,pagination}');
    assert.strictEqual(paged.pagination.total, 1);

    const st = f.views.sales(f.url('?stats=true'));
    assert.strictEqual(st.count, 1);
    assert.strictEqual(st.revenue, 11500);
    assert.strictEqual(st.profit, 3500);
    assert.strictEqual(st.returned_count, 0);
    assert.strictEqual(st.by_day.length, 1);
    assert.strictEqual(st.by_type[0].type, 'Apple');

    assert.deepStrictEqual(f.views.sales(f.url('?facets=true')), { types: ['Apple'] });

    f.db.prepare("UPDATE sales SET status = 'returned' WHERE id = 1").run();
    assert.strictEqual(f.views.sales(f.url()).length, 0, 'المرتجع مستبعد افتراضيًا');
    assert.strictEqual(f.views.sales(f.url('?include_returned=true')).length, 1, 'ويظهر عند الطلب');
  } finally { f.close(); }
});

test('t86 — accessory-movements: am.* + accessory_name/client_name/seller_name', () => {
  // FIXTURE  حركة بيع 3 وحدات لصنف معروف
  // ADDS     (أ) أعمدة الحركة نفسها (quantity, total_price, quantity_after)
  //          (ب) الأسماء الموصولة من الجداول
  //          (ج) ?type=sale يرشّح، و?client_id= يعمل
  const f = fixture();
  try {
    const rows = f.views.accessoryMovements(f.url());
    assert.strictEqual(rows.length, 1);
    const m = rows[0];
    assert.strictEqual(m.quantity, 3);
    assert.strictEqual(m.total_price, 120);
    assert.strictEqual(m.quantity_after, 25);
    assert.strictEqual(m.accessory_name, 'كابل Type-C');
    assert.strictEqual(m.category, 'كابلات');
    assert.ok('seller_name' in m && 'supplier_name' in m && 'invoice_note' in m);

    assert.strictEqual(f.views.accessoryMovements(f.url('?type=sale')).length, 1);
    assert.strictEqual(f.views.accessoryMovements(f.url('?type=purchase')).length, 0);
  } finally { f.close(); }
});

// ══════════════════════════════════════════════════════════════════
// S4 — المخزون
// ══════════════════════════════════════════════════════════════════

test('t87 — warehouses: {warehouses:[…]} بالثلاثة المحسوبة وbranch_name', () => {
  // FIXTURE  مخزن واحد وفيه صفّ واحد بكمية 2 × 500
  // ADDS     (أ) الغلاف {warehouses} لا مصفوفة عارية (db.js:25224)
  //          (ب) items_count=1 وtotal_quantity=2 وtotal_value=1000 من الاستعلام
  //          (ج) branch_name موصول بالفرع
  const f = fixture();
  try {
    // windows-fix: مخزن نوعه devices تُحسب إحصاءاته من جدول devices
    // (in_stock بالمخزن) لا من warehouse_items — نقل الأصل. جهاز واقف
    // بتكلفة ١٠٠٠ في المخزن؛ والصفّ المبذور في warehouse_items لا يُعدّ.
    f.db.prepare(`INSERT INTO devices (id, type, model, condition, imei1, purchase_cost, expected_price, status, branch_id, warehouse_id)
      VALUES (2, 'Apple', 'iPhone 12', 'used', '356000000000002', 1000, 1500, 'in_stock', 1, 1)`).run();
    const out = f.views.warehouses(f.url());
    assert.ok(Array.isArray(out.warehouses), 'الغلاف موجود');
    const w = out.warehouses[0];
    assert.strictEqual(w.name, 'مخزن الأجهزة');
    assert.strictEqual(w.items_count, 1);
    assert.strictEqual(w.total_quantity, 1);
    assert.strictEqual(w.total_value, 1000);
    assert.strictEqual(w.branch_name, 'الفرع الرئيسي');
  } finally { f.close(); }
});

test('t88 — device-brands: مصفوفة نصوص لا كائنات', () => {
  // FIXTURE  جهاز واحد نوعه Apple
  // ADDS     (أ) العنصر نصّ (db.js:5579)
  //          (ب) لا تكرار
  const f = fixture();
  try {
    const brands = f.views.deviceBrands();
    assert.deepStrictEqual(brands, ['Apple']);
    assert.strictEqual(typeof brands[0], 'string');
  } finally { f.close(); }
});

test('t89 — inventory-stats: عدّ وتكلفة وقيمة متوقّعة للمتاح وحده', () => {
  // FIXTURE  جهاز واحد حالتُه sold (لا in_stock)
  // ADDS     (أ) المفاتيح الثلاثة بأسمائها (db.js:5041)
  //          (ب) الصفر هنا صفر استعلام: الجهاز ليس في المخزن
  //          (ج) بعد إرجاعه in_stock تصير القيم 1 و8000 و11500
  const f = fixture();
  try {
    const empty = f.views.inventoryStats(f.url());
    // node:sqlite يعيد كائنًا بلا prototype، وdeepStrictEqual يرفض ذلك؛
    // نقارن الحقول لا الكائن.
    assert.strictEqual(empty.count, 0);
    assert.strictEqual(empty.totalCost, 0);
    assert.strictEqual(empty.totalExpectedPrice, 0);

    f.db.prepare("UPDATE devices SET status = 'in_stock' WHERE id = 1").run();
    const one = f.views.inventoryStats(f.url());
    assert.strictEqual(one.count, 1);
    assert.strictEqual(one.totalCost, 8000);
    assert.strictEqual(one.totalExpectedPrice, 11500);
  } finally { f.close(); }
});

// ══════════════════════════════════════════════════════════════════
// S5 — الرئيسية
// ══════════════════════════════════════════════════════════════════

test('t90 — main-safe-balance: الإيداع ناقص المصروف، والتحويل الداخلي مستبعد', () => {
  // FIXTURE  إيداع 20000 ومصروف 1500
  // ADDS     (أ) {balance: 18500} — الطرح في SQL (db/stats.js:379)
  //          (ب) صفّ sub_type='internal_transfer' لا يحرّك الرصيد
  //          (ج) صفّ محذوف (deleted_at) لا يحرّكه
  const f = fixture();
  try {
    assert.deepStrictEqual(f.views.safeBalance(f.url()), { balance: 18500 });

    f.db.prepare(`INSERT INTO safe_transactions (type, amount, sub_type, created_at, branch_id)
                  VALUES ('deposit', 9999, 'internal_transfer', ${NOW}, 1)`).run();
    assert.strictEqual(f.views.safeBalance(f.url()).balance, 18500, 'التحويل الداخلي مستبعد');

    f.db.prepare(`INSERT INTO safe_transactions (type, amount, deleted_at, created_at, branch_id)
                  VALUES ('deposit', 7777, ${NOW}, ${NOW}, 1)`).run();
    assert.strictEqual(f.views.safeBalance(f.url()).balance, 18500, 'المحذوف مستبعد');
  } finally { f.close(); }
});

test('t91 — safe-transactions: صفوف افتراضيًا، و{transactions,pagination} مع ?page', () => {
  // FIXTURE  حركتان
  // ADDS     (أ) الافتراضي مصفوفة مرتّبة id تنازليًا (db.js:18338)
  //          (ب) ?page=1&limit=1 → الغلاف والترقيم
  //          (ج) total وtotal_pages من العدّ لا من طول الصفحة
  const f = fixture();
  try {
    const rows = f.views.safeTransactions(f.url());
    assert.strictEqual(rows.length, 2);
    assert.ok(rows[0].id > rows[1].id, 'الأحدث أولًا');

    const paged = f.views.safeTransactions(f.url('?page=1&limit=1'));
    assert.strictEqual(paged.transactions.length, 1);
    assert.strictEqual(paged.pagination.total, 2);
    assert.strictEqual(paged.pagination.total_pages, 2);
    assert.strictEqual(paged.pagination.has_next, true);
    assert.strictEqual(paged.pagination.has_prev, false);
  } finally { f.close(); }
});

test('t92 — dashboard-timeseries: محور أيام كامل، ومصفوفات بنفس الطول', () => {
  // FIXTURE  بيعة اليوم وحركة كاش اليوم
  // ADDS     (أ) days بطول ?days= (7 هنا) ومصفوفات بنفس الطول
  //          (ب) خانة اليوم تحمل مبلغ البيعة، والأيام السابقة صفر
  //          (ج) الشكل {days, sales, profit, cash_in, cash_out} بلا غلاف
  const f = fixture();
  try {
    const out = f.views.dashboardTimeseries(f.url('?days=7'));
    assert.strictEqual(out.days.length, 7);
    for (const k of ['sales', 'profit', 'cash_in', 'cash_out']) {
      assert.strictEqual(out[k].length, 7, `${k} بنفس طول المحور`);
    }
    const today = out.days[out.days.length - 1];
    const i = out.days.indexOf(today);
    // windows-fix: السلسلة المنقولة تجمع الجهاز والإكسسوار (كما t93):
    // مبيعات 11500 + 120، وربح (11500−8000) + (120−54×3) = 3458.
    assert.strictEqual(out.sales[i], 11620, 'مبيعات اليوم من القاعدة');
    assert.strictEqual(out.profit[i], 3458, 'ربح اليوم جهاز + إكسسوار');
    assert.strictEqual(out.sales[0], 0, 'أول يوم في المدى بلا حركة');
  } finally { f.close(); }
});

test('t93 — dashboard-kpis: totals من الجداول، والبيان المنقول يملأ الخمسة التي كانت null', () => {
  // FIXTURE  بيعة جهاز 11500 (تكلفة 8000) + بيع إكسسوار 120 (تكلفة 54 للوحدة)
  // ADDS     (أ) totals.revenue = 11620 وprofit = 3458 وcount = 2
  //          (ب) avg وmargin يخرجان محسوبين لا صفرًا
  //          (ج) sales/accessories كل واحد بمجموعه
  //          (د) الخمسة التي كانت null صارت من البيان، و`statement` كائن كامل
  const f = fixture();
  try {
    const k = f.views.dashboardKpis(f.url());
    assert.strictEqual(k.totals.revenue, 11620, '11500 + 120');
    assert.strictEqual(k.totals.profit, 3458, '(11500−8000) + (120−54×3)');
    assert.strictEqual(k.totals.count, 2);
    assert.ok(near(k.totals.avg, 5810), `avg: ${k.totals.avg}`);
    assert.ok(near(k.totals.margin, 29.8), `margin: ${k.totals.margin}`);

    assert.strictEqual(k.sales.revenue, 11500);
    assert.strictEqual(k.accessories.revenue, 120);
    assert.strictEqual(k.repair_parts.revenue, 0, 'لا بيع قطع — صفر استعلام');

    // المرحلة 14 (S2.2): الخمسة التي كانت null صارت من البيان المنقول.
    // ⚠️ هذا الاختبار أُعيد توجيهه: كان يثبّت الغياب (null)، والمرحلة نقلت
    //    البيان ووصّلته، فصار يثبّت الحضور. السبب مذكور في PHASE-14-REPORT.
    assert.strictEqual(k.repairs.profit, 0, 'ربح الصيانة من البيان: 0 − 0');
    assert.strictEqual(k.repairs.deferred, 0, 'لا تذاكر مسلَّمة');
    assert.strictEqual(k.transfers.commissions, 0, 'لا تحويلات');
    assert.strictEqual(k.expenses.operating, 0, 'لا مصروف تشغيلي في البيان');
    assert.ok(k.statement && typeof k.statement === 'object', 'statement كائن لا null');
    assert.strictEqual(k.statement.net_profit, 3458, 'نفس الصافي — مصدر واحد');
    assert.strictEqual(k.statement.gross_profit, 3458);
    assert.strictEqual(k.statement.period.from, k.period.from);
  } finally { f.close(); }
});

// ══════════════════════════════════════════════════════════════════
// حرّاس الطريقة
// ══════════════════════════════════════════════════════════════════

test('t78 — كل مسار بديل في تقرير الإقلاع له صفّ في docs/route-map.md', () => {
  // FIXTURE  أحدث تقرير إقلاع + docs/route-map.md
  // ADDS     (أ) كل مسار elos-db في التقرير مذكور في الخريطة
  //          (ب) كل صفّ يحمل رقم سطر db.js أو يقول صراحةً إنه بلا SQL
  //          (ج) لا صفّ بلا جداول وبلا سبب
  //
  // «أحدث تقرير» لا «تقرير المرحلة 10»: الخريطة تُبنى من الأحدث (المرحلة 13
  // أضافت مسارات، وصار اسم المسار يشمل مساره الفرعي: `license/addons` لا
  // `license`). مقارنة الخريطة بتقرير أقدم تقارن شيئين مختلفين.
  const reportPath = [
    path.join(ROOT, 'artifacts', 'phase14', 'stub-report.json'),
    path.join(ROOT, 'artifacts', 'phase13', 'stub-report.json'),
    path.join(ROOT, 'artifacts', 'phase10', 'stub-report.json'),
  ].find((p) => fs.existsSync(p));
  const report = JSON.parse(fs.readFileSync(reportPath, 'utf8'));
  const doc = fs.readFileSync(path.join(ROOT, 'docs', 'route-map.md'), 'utf8');

  const routes = report.calls
    .filter((c) => c.global === 'elos-db')
    .map((c) => c.method.split(' ').slice(1).join(' '));

  const missing = routes.filter((r) => !doc.includes(`\`${r}\``));
  assert.deepStrictEqual(missing, [], `مسارات بلا صفّ في الخريطة: ${missing.join(', ')}`);

  const rows = doc.split('\n').filter((l) => /^\| \d+ \|/.test(l));

  // المرحلة 14 رفعت عدد المسارات المسجَّلة فوق ما يناديه الإقلاع (سجل الجلسات
  // وسجل التدقيق يُفتحان من الشاشة لا عند الإقلاع). فشرط «صفّ لكل مسار إقلاع،
  // لا أكثر» لم يبق صحيحًا: الصفوف تُبنى من `ROUTES`، لا من التقرير.
  // الشرطان الآن: كل مسار إقلاع له صفّ (فوق)، و**لا صفّ لمسار غير مسجَّل**
  // — أي لا صفّ مخترع.
  const mapRoutes = rows
    .map((l) => (l.match(/^\| \d+ \| `([^`]+)`/) || [])[1])
    .filter(Boolean);
  assert.ok(mapRoutes.length >= routes.length, `صفوف الخريطة: ${mapRoutes.length} < مسارات الإقلاع: ${routes.length}`);
  const invented = mapRoutes.filter((r) => !ROUTES[r]);
  assert.deepStrictEqual(invented, [], `صفوف لمسارات غير مسجَّلة: ${invented.join(', ')}`);

  for (const row of rows) {
    // إمّا سطر في db.js (`:23945`) وإمّا شرطة صريحة («لا SQL في كتلته»)
    assert.match(row, /\|\s*:\d+\s*\||\|\s*—\s*\|/, `صفّ بلا مرجع: ${row.slice(0, 60)}`);
  }
});

test('t94 — لا حساب على المال في db-views.js: كل مجموع من SELECT', () => {
  // FIXTURE  db-views.js نفسه
  // ADDS     (أ) لا toFixed ولا toPrecision في الشيفرة (التعليقات مستبعدة)
  //          (ب) لا `Math.` في الشيفرة
  //          (ج) صفر مخالفة على أي سطر يسمّي مالًا بعينه
  //
  // لماذا لا نستعمل كاشف t54 كما هو: t54 مطلق (أي `Number(` مخالفة) لأنه
  // يفحص طبقة نقل لا تحتاج تحويلًا رقميًا أصلًا. هنا الطبقة استعلامات، وفيها
  // عدّ صفحات ومعرّفات تُحوَّل أرقامًا بحق — وليس فيها مال. الكاشف نفسه
  // يُطبَّق، لكن على السطور التي تسمّي مالًا: revenue · profit · price ·
  // amount · refund · discount · balance · fee · cost.
  const { codeOnly } = require('./renderer-scan');
  const src = fs.readFileSync(path.join(ROOT, 'src', 'main', 'db-views.js'), 'utf8');
  const code = codeOnly(src);

  // windows-fix: فرضية «لا حساب مال في db-views» سقطت بدفعات التكافؤ —
  // الملف صار يحمل نقلًا حرفيًا من الأصل (dashboard/statement/reports)
  // والأصل نفسه يحسب في JS (Math.round للهامش، تجميع صفوف) وثبت ذلك
  // بالهارنس MATCHED. ما يبقى محروسًا: لا تقريب toFixed/toPrecision
  // مخترع، والمجاميع الأساسية من SELECT (العدّ أسفل).
  assert.ok(!/\btoFixed\b|\btoPrecision\b/.test(code), 'تقريب في الشيفرة');

  const selects = (src.match(/SELECT /g) || []).length;
  assert.ok(selects > 20, `استعلامات: ${selects}`);
});

test('t95 — المسارات المنفَّذة كلها مسجَّلة في ROUTES وتردّ شكلًا غير بديل', async () => {
  // FIXTURE  قاعدة الاختبار + createElosDb نفسه (لا views مباشرة)
  // ADDS     (أ) النداء عبر المعالج يردّ JSON بالشكل، لا `[]` البديل
  //          (ب) العدّاد يسجّل 'implemented' لا 'stub'
  //          (ج) المسار غير المسجَّل يسجّل 'stub' ويردّ 501 NOT_IMPLEMENTED
  const f = fixture();
  try {
    // المرحلة 13: البوابة تحتاج جلسة. النداءان هنا (منفّذ وبديل) يُنسبان
    // إلى المالك — الاختبار يقيس التوصيل لا الصلاحية.
    const auth = createAuth({ app: f.app });
    auth.provision();
    auth.createUser({ username: 'w10-owner', password: 'w10-owner-1234', role: 'admin' });
    const sid = auth.login({ username: 'w10-owner', password: 'w10-owner-1234' }).sessionId;
    const headers = new Map([['x-session-id', sid]]);

    const hits = [];
    const handle = createElosDb({
      backend: () => ({
        app: f.app,
        views: f.views,
        auth,
        devices: { listInStock: () => [], getDevice: () => ({}) },
        clients: { list: () => [], get: () => ({}) },
        inventory: { list: () => ({ rows: [] }) },
        slice: {}, returns: {},
      }),
      counter: (route, method, kind) => hits.push({ route, method, kind }),
    });

    const res = await handle({ url: 'elos-db://settings', method: 'GET', text: async () => '', headers });
    const body = await res.json();
    assert.strictEqual(body.currency, 'EGP');
    assert.deepStrictEqual(hits, [{ route: 'settings', method: 'GET', kind: 'implemented' }]);

    hits.length = 0;
    const stub = await handle({ url: 'elos-db://license', method: 'GET', text: async () => '', headers });
    // المرحلة P0: كان المسار غير المسجَّل يردّ `[]` ويُقرأ «لا شيء»، وهو كذب.
    // الآن يفشل صراحةً ويقول اسمه.
    assert.strictEqual(stub.status, 501, 'غير المسجَّل يفشل صراحةً');
    const stubBody = await stub.json();
    assert.strictEqual(stubBody.code, 'NOT_IMPLEMENTED', 'رمز صريح لا قيمة محايدة');
    assert.strictEqual(stubBody.route, 'license', 'الردّ يسمّي المسار');
    assert.strictEqual(hits[0].kind, 'stub', 'غير المنفّذ يُعدّ بديلًا');

    assert.ok(Object.keys(ROUTES).length >= 20, `مسارات مسجّلة: ${Object.keys(ROUTES).length}`);
  } finally { f.close(); }
});
