'use strict';

/**
 * P1/قطع الصيانة — حركات المخزون والتوريد السريع والاستيراد والهالك وسجل البيع.
 *
 * المرجع: `D:\elos-full\db.js`
 *   39646 استيراد جماعي · 39775 توحيد الأسعار · 39843 حركات · 39941 توريد سريع
 *   40204 حذف التوريد · 5515 هالك · 6102 سجل مبيعات قطع الغيار
 *
 * ما تحرسه هذه المجموعة (لا الشكل): أن التوريد السريع يكتب أربعة أشياء معًا
 * (كمية · حركة · خزنة · دين مورد) أو لا شيء، وأن الحذف يعكسها كلها، وأن
 * الآجل بلا مورد مرفوض فلا يتبخّر دين، وأن الهالك يصل لتقرير الهالك.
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
  const dir = tempDir('elos-rpm-');
  const { dbPath, metaPath } = dbPaths(dir);
  const app = new AppDatabase({ dbPath, metaPath });
  app.open();
  const d = app.db;

  d.prepare("INSERT INTO branches (id, code, name, is_hq, is_active) VALUES (1,'HQ','الرئيسية',1,1)").run();
  d.prepare("INSERT INTO branches (id, code, name, is_hq, is_active) VALUES (2,'TNT','طنطا',0,1)").run();
  d.prepare('UPDATE sync_control SET branch_id = 1 WHERE id = 1').run();
  d.prepare("INSERT INTO settings (branch_id, key, value, category) VALUES (0,'currency','EGP','general')").run();
  d.prepare("INSERT INTO settings (branch_id, key, value, category) VALUES (0,'decimal_places','2','general')").run();
  d.prepare("INSERT INTO warehouses (id, name, type, branch_id, is_active) VALUES (1,'قطع','repair_parts',1,1)").run();
  d.prepare("INSERT INTO warehouses (id, name, type, branch_id, is_active) VALUES (2,'قطع طنطا','repair_parts',2,1)").run();
  d.prepare("INSERT INTO suppliers (id, name, balance, branch_id) VALUES (1,'مورد الشاشات',0,1)").run();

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
    return { status: res.status, body: await res.json() };
  };

  /** إيداع في الخزنة — كل اختبار توريد نقدي يحتاجه، وإلا منعه حارس السالب. */
  const deposit = (amount, branch = 1) => d.prepare(`
    INSERT INTO safe_transactions (type, amount, category, description, payment_method, wallet_type, branch_id)
    VALUES ('deposit', ?, 'إيداع', 'رصيد افتتاحي', 'cash', 'cash', ?)
  `).run(amount, branch);

  try {
    return await fn({ app, d, ctx, auth, sid, cid, call, dir, deposit });
  } finally {
    app.close();
    cleanup(dir);
  }
}

const one = (d, sql, ...a) => d.prepare(sql).get(...a);
const all = (d, sql, ...a) => d.prepare(sql).all(...a);

/** قطعة صيانة جاهزة برصيد — تُعاد للاختبارات التي تبدأ من مخزون قائم. */
async function seedPart(call, fields = {}) {
  const r = await call('repair-parts', 'POST', {
    name: 'شاشة', unit_cost: 100, sell_price: 150, qty: 10, ...fields,
  });
  assert.strictEqual(r.status, 200, JSON.stringify(r.body));
  return r.body.id;
}

test('t-RPM-1 التوريد السريع نقدًا: كمية وحركة وخزنة، ودين صفر', () => fresh(async ({ call, d, deposit }) => {
  deposit(5000);
  const id = await seedPart(call, { name: 'شاشة A', qty: 2, unit_cost: 100 });

  const r = await call('repair-parts-movements', 'POST', {
    part_id: id, type: 'in', qty: 3, unit_cost: 120, paid_amount: 360, payment_method: 'cash',
  });
  assert.strictEqual(r.status, 200, JSON.stringify(r.body));
  assert.strictEqual(r.body.new_qty, 5, 'الكمية تراكمت');

  const part = one(d, 'SELECT qty, unit_cost FROM repair_parts WHERE id = ?', id);
  assert.strictEqual(Number(part.qty), 5);
  // «آخر سعر» يغيّر تكلفة المخزون القديم كذلك (db.js:40043).
  assert.strictEqual(Number(part.unit_cost), 120);

  const mv = one(d, 'SELECT * FROM repair_parts_movements WHERE id = ?', r.body.id);
  assert.strictEqual(mv.type, 'in');
  assert.strictEqual(mv.reference_type, 'quick', 'التوريد السريع مرجعه quick');
  assert.strictEqual(Number(mv.qty), 3);

  const safe = all(d, "SELECT * FROM safe_transactions WHERE reference_type = 'repair_parts_movement' AND reference_id = ?", r.body.id);
  assert.strictEqual(safe.length, 1, 'قيد خزنة واحد');
  assert.strictEqual(safe[0].type, 'purchase');
  assert.strictEqual(Number(safe[0].amount), 360);

  assert.strictEqual(r.body.supplierDebt, 0, 'مدفوع كامل ⇒ لا دين');
  assert.strictEqual(all(d, 'SELECT id FROM supplier_transactions').length, 0);
}));

test('t-RPM-2 الآجل بلا مورد مرفوض: 400 ولا حركة يتيمة', () => fresh(async ({ call, d }) => {
  const id = await seedPart(call, { qty: 1 });

  const r = await call('repair-parts-movements', 'POST', {
    part_id: id, type: 'in', qty: 5, unit_cost: 100, payment_method: 'deferred',
  });
  assert.strictEqual(r.status, 400, JSON.stringify(r.body));
  assert.match(r.body.error, /مورد/);

  const part = one(d, 'SELECT qty FROM repair_parts WHERE id = ?', id);
  assert.strictEqual(Number(part.qty), 1, 'المخزون لم يتغيّر');
  assert.strictEqual(
    all(d, "SELECT id FROM repair_parts_movements WHERE type = 'in'").length, 0,
    'لا حركة توريد يتيمة — وإلا زاد المخزون في التقرير ونقص في الواقع'
  );
}));

test('t-RPM-3 الآجل على مورد: دين في الدفتر، والخزنة لا تُلمس', () => fresh(async ({ call, d }) => {
  const id = await seedPart(call, { qty: 1, unit_cost: 100 });

  const r = await call('repair-parts-movements', 'POST', {
    part_id: id, type: 'in', qty: 4, unit_cost: 100, total_price: 400,
    paid_amount: 150, payment_method: 'deferred', supplier_id: 1,
  });
  assert.strictEqual(r.status, 200, JSON.stringify(r.body));
  assert.strictEqual(r.body.supplierDebt, 250, 'المتبقي دين');

  assert.strictEqual(Number(one(d, 'SELECT balance FROM suppliers WHERE id = 1').balance), 250);

  const stx = all(d, 'SELECT * FROM supplier_transactions ORDER BY id');
  assert.strictEqual(stx.length, 2, 'توريد + سداد');
  assert.strictEqual(stx[0].type, 'purchase');
  assert.strictEqual(Number(stx[0].amount), 400, 'قيمة التوريد كاملة');
  assert.strictEqual(stx[1].type, 'payment');
  assert.strictEqual(Number(stx[1].amount), 150, 'السداد **بالموجب** — سالبًا كان يزيد الدين');
  assert.strictEqual(stx[1].reference_type, 'repair_parts_purchase');

  assert.strictEqual(
    all(d, "SELECT id FROM safe_transactions WHERE reference_type = 'repair_parts_movement'").length, 0,
    'الآجل لا يخصم من أي محفظة'
  );
}));

test('t-RPM-4 حارس الخزنة: رفض قبل أي كتابة', () => fresh(async ({ call, d }) => {
  const id = await seedPart(call, { qty: 1 });

  const r = await call('repair-parts-movements', 'POST', {
    part_id: id, type: 'in', qty: 2, unit_cost: 100, paid_amount: 500, payment_method: 'cash',
  });
  assert.strictEqual(r.status, 400, JSON.stringify(r.body));
  assert.match(r.body.error, /غير كافٍ/);

  assert.strictEqual(Number(one(d, 'SELECT qty FROM repair_parts WHERE id = ?', id).qty), 1);
  assert.strictEqual(all(d, "SELECT id FROM repair_parts_movements WHERE type = 'in'").length, 0);
  assert.strictEqual(all(d, "SELECT id FROM safe_transactions WHERE type = 'purchase'").length, 0);
}));

test('t-RPM-5 آخر سعر يسجّل إعادة تقييم، والمتوسط المرجّح لا', () => fresh(async ({ call, d, deposit }) => {
  deposit(9000);
  const id = await seedPart(call, { qty: 10, unit_cost: 100 });

  await call('repair-parts-movements', 'POST', {
    part_id: id, type: 'in', qty: 5, unit_cost: 200, paid_amount: 1000,
  });
  const lastPrice = all(d, "SELECT * FROM inventory_cost_changes WHERE item_type = 'repair_part' AND item_id = ?", id);
  assert.strictEqual(lastPrice.length, 1, '«آخر سعر» يعيد تقييم القديم');
  assert.strictEqual(lastPrice[0].source, 'receive_last_price');
  assert.strictEqual(Number(lastPrice[0].old_cost), 100);
  assert.strictEqual(Number(lastPrice[0].new_cost), 200);

  const id2 = await seedPart(call, { name: 'شاشة B', qty: 10, unit_cost: 100 });
  const r = await call('repair-parts-movements', 'POST', {
    part_id: id2, type: 'in', qty: 10, unit_cost: 200, paid_amount: 2000, use_weighted_avg: true,
  });
  assert.strictEqual(r.status, 200, JSON.stringify(r.body));
  const part = one(d, 'SELECT qty, unit_cost FROM repair_parts WHERE id = ?', id2);
  assert.strictEqual(Number(part.qty), 20);
  assert.strictEqual(Number(part.unit_cost), 150, '(10×100 + 10×200) ÷ 20');
  assert.strictEqual(
    all(d, "SELECT id FROM inventory_cost_changes WHERE item_id = ?", id2).length, 0,
    'المتوسط المرجّح امتزاج لا إعادة تقييم — فلا صفّ في «تغيير الأسعار»'
  );
}));

test('t-RPM-6 قائمة الحركات: المدفوع مشتق، وعزل الفرع', () => fresh(async ({ call, d, deposit }) => {
  deposit(5000);
  const id = await seedPart(call, { qty: 1 });

  const cash = await call('repair-parts-movements', 'POST', {
    part_id: id, type: 'in', qty: 2, unit_cost: 50, paid_amount: 100,
  });
  const debt = await call('repair-parts-movements', 'POST', {
    part_id: id, type: 'in', qty: 3, unit_cost: 50, paid_amount: 50, supplier_id: 1,
  });
  assert.strictEqual(cash.status, 200, JSON.stringify(cash.body));
  assert.strictEqual(debt.status, 200, JSON.stringify(debt.body));

  // حركة فرع آخر — لا تظهر في قائمة فرع 1.
  d.prepare(`INSERT INTO repair_parts_movements (part_id, type, qty, unit_cost, note, branch_id)
             VALUES (?, 'in', 9, 50, 'فرع طنطا', 2)`).run(id);

  const list = await call('repair-parts-movements', 'GET');
  assert.strictEqual(list.status, 200);
  const rows = list.body;
  assert.strictEqual(rows.length, 3, 'حركتان هنا وواحدة للفرع الآخر — والقائمة تعزل');

  const byId = new Map(rows.map((r) => [Number(r.id), r]));
  assert.strictEqual(Number(byId.get(cash.body.id).paid_amount), 100, 'بلا مورد ⇒ نقدي كامل');
  assert.strictEqual(Number(byId.get(debt.body.id).paid_amount), 50, 'مع مورد ⇒ مجموع السداد في الدفتر');
  assert.strictEqual(Number(byId.get(debt.body.id).supplier_id), 1);
  assert.strictEqual(byId.get(debt.body.id).supplier_name, 'مورد الشاشات');
}));

test('t-RPM-7 حذف التوريد: مدير فقط، ويعكس الكمية والخزنة والدين', () => fresh(async ({ call, cid, d, deposit }) => {
  deposit(5000);
  const id = await seedPart(call, { qty: 1 });

  const made = await call('repair-parts-movements', 'POST', {
    part_id: id, type: 'in', qty: 4, unit_cost: 100, total_price: 400,
    paid_amount: 100, supplier_id: 1,
  });
  assert.strictEqual(made.status, 200, JSON.stringify(made.body));
  assert.strictEqual(Number(one(d, 'SELECT balance FROM suppliers WHERE id = 1').balance), 300);

  const notAdmin = await call(`repair-parts-movements/${made.body.id}`, 'DELETE', null, cid);
  assert.strictEqual(notAdmin.status, 403, 'الكاشير لا يحذف توريدًا');
  assert.ok(one(d, 'SELECT id FROM repair_parts_movements WHERE id = ?', made.body.id), 'لم يُحذف شيء');

  // نلتقط معرّف قيد الخزنة **قبل** الحذف: بعده لا يبقى صفّ يُقرأ منه.
  const safeId = Number(one(d,
    "SELECT id FROM safe_transactions WHERE reference_type = 'repair_parts_movement' AND reference_id = ?",
    made.body.id).id);

  const del = await call(`repair-parts-movements/${made.body.id}`, 'DELETE');
  assert.strictEqual(del.status, 200, JSON.stringify(del.body));
  assert.match(del.body.message, /عكس/);

  assert.strictEqual(Number(one(d, 'SELECT qty FROM repair_parts WHERE id = ?', id).qty), 1, 'الكمية رجعت');
  assert.strictEqual(all(d, "SELECT id FROM safe_transactions WHERE reference_type = 'repair_parts_movement'").length, 0);
  assert.strictEqual(all(d, "SELECT id FROM supplier_transactions WHERE reference_type = 'repair_parts_purchase'").length, 0);
  assert.strictEqual(Number(one(d, 'SELECT balance FROM suppliers WHERE id = 1').balance), 0, 'الدين رجع');
  assert.strictEqual(one(d, 'SELECT id FROM repair_parts_movements WHERE id = ?', made.body.id), undefined);

  // الشاهد السحابي: بلا كتابته يبقى قيد الخزنة الممسوح محسوبًا على الموبايل.
  assert.ok(
    one(d, "SELECT id FROM pending_supabase_deletes WHERE table_name = 'sync_safe_transactions' AND local_id = ?", safeId),
    'شاهد حذف سحابي لقيد الخزنة الممسوح'
  );
  assert.ok(
    one(d, "SELECT id FROM pending_supabase_deletes WHERE table_name = 'sync_supplier_transactions'"),
    'شاهد حذف سحابي لدفتر المورد'
  );
}));

test('t-RPM-7ب حذف التوريد مرفوض إذا بِيع جزء من الكمية (409)', () => fresh(async ({ call, d, deposit }) => {
  deposit(5000);
  const id = await seedPart(call, { qty: 0 });

  const made = await call('repair-parts-movements', 'POST', {
    part_id: id, type: 'in', qty: 4, unit_cost: 100, paid_amount: 400,
  });
  // بيع قطعتين — الكمية المورَّدة لم تعد كلها في المخزون.
  d.prepare('UPDATE repair_parts SET qty = 2 WHERE id = ?').run(id);

  const del = await call(`repair-parts-movements/${made.body.id}`, 'DELETE');
  assert.strictEqual(del.status, 409, JSON.stringify(del.body));
  assert.match(del.body.error, /لم تعد كلها متاحة/);
  assert.ok(one(d, 'SELECT id FROM repair_parts_movements WHERE id = ?', made.body.id), 'الحركة باقية');
  assert.strictEqual(Number(one(d, 'SELECT qty FROM repair_parts WHERE id = ?', id).qty), 2, 'المخزون لم يُكسر');
}));

test('t-RPM-8 الاستيراد الجماعي: صفّ فاشل لا يُسقط الدفعة، وملف تالف يُرفض كله', () => fresh(async ({ call, d }) => {
  const r = await call('repair-parts-bulk-import', 'POST', {
    items: [
      { name: 'شاشة 1', unit_cost: 100, qty: 2 },
      { name: '', unit_cost: 50 },
      { name: 'شاشة 3', unit_cost: 100, qty: 1, barcode: '90050' },
      { name: 'شاشة 4', unit_cost: 100, barcode: '90050' },
    ],
    movement_type: 'initial',
  });
  assert.strictEqual(r.status, 200, JSON.stringify(r.body));
  assert.strictEqual(r.body.added, 2);
  assert.strictEqual(r.body.failed, 2);
  assert.strictEqual(r.body.errors.length, 2);
  assert.match(JSON.stringify(r.body.errors), /موجود مسبقاً/, 'التكرار داخل الدفعة نفسها مرفوض');

  const rows = all(d, 'SELECT barcode, qty FROM repair_parts ORDER BY id');
  assert.strictEqual(rows.length, 2, 'الصفّان الصحيحان فقط');
  const codes = rows.map((x) => Number(x.barcode));
  assert.ok(codes.every((c) => c >= 90000 && c <= 99999), `باركودات في نطاق قطع الصيانة: ${codes}`);
  assert.ok(codes.includes(90050), 'الباركود اليدوي كما أُرسل');

  const mv = all(d, "SELECT type, qty FROM repair_parts_movements WHERE type = 'initial'");
  assert.strictEqual(mv.length, 2, 'حركة افتتاحية لكل صفّ فيه كمية');

  // ملف بترميز خطأ: يُرفض كله قبل أي كتابة.
  const before = all(d, 'SELECT id FROM repair_parts').length;
  const bad = await call('repair-parts-bulk-import', 'POST', {
    items: [{ name: '����X660', unit_cost: 10, qty: 1 }],
  });
  assert.strictEqual(bad.status, 400, JSON.stringify(bad.body));
  assert.match(bad.body.error, /ترميز الملف/);
  assert.strictEqual(all(d, 'SELECT id FROM repair_parts').length, before, 'ولا صفّ واحد دخل');
}));

test('t-RPM-9 توحيد الأسعار: قطعتان على الأقل، والقيمة على الفرع وحده', () => fresh(async ({ call, d }) => {
  const a = await seedPart(call, { name: 'أ', unit_cost: 100, sell_price: 150, qty: 2 });
  const b = await seedPart(call, { name: 'ب', unit_cost: 120, sell_price: 170, qty: 2 });

  // 4.3.1: خطأ التحقق 200 {success:false} لا 400.
  const short = await call('repair-parts/average-prices', 'POST', { item_ids: [a], avg_purchase_price: 110 });
  assert.strictEqual(short.status, 200, 'قطعة واحدة ليست توحيدًا');
  assert.strictEqual(short.body.success, false);

  const none = await call('repair-parts/average-prices', 'POST', {
    item_ids: [a, b], avg_purchase_price: null, avg_sale_price: null,
  });
  assert.strictEqual(none.status, 200, 'بلا قيمة لا شيء يُوحَّد');
  assert.strictEqual(none.body.success, false);

  const r = await call('repair-parts/average-prices', 'POST', {
    item_ids: [a, b], avg_purchase_price: 110, avg_sale_price: 160,
  });
  assert.strictEqual(r.status, 200, JSON.stringify(r.body));
  assert.strictEqual(r.body.updated, 2);
  assert.strictEqual(Number(one(d, 'SELECT unit_cost FROM repair_parts WHERE id = ?', a).unit_cost), 110);
  assert.strictEqual(Number(one(d, 'SELECT sell_price FROM repair_parts WHERE id = ?', b).sell_price), 160);
  assert.strictEqual(
    all(d, "SELECT id FROM inventory_cost_changes WHERE source = 'average'").length, 2,
    'كل قطعة تغيّرت تكلفتها ولها كمية ⇒ صفّ إعادة تقييم'
  );
}));

test('t-RPM-10 الهالك: حركة damaged وصفّ في تقرير الهالك معًا', () => fresh(async ({ call, d }) => {
  const id = await seedPart(call, { name: 'شاشة تالفة', unit_cost: 100, qty: 5 });

  const tooMuch = await call(`repair-parts/${id}/damage`, 'POST', { qty: 9 });
  assert.strictEqual(tooMuch.status, 400, JSON.stringify(tooMuch.body));
  assert.match(tooMuch.body.error, /أكبر من المتاح/);

  const zero = await call(`repair-parts/${id}/damage`, 'POST', { qty: 0 });
  assert.strictEqual(zero.status, 400);

  const r = await call(`repair-parts/${id}/damage`, 'POST', { qty: 2, reason: 'كسر' });
  assert.strictEqual(r.status, 200, JSON.stringify(r.body));
  assert.strictEqual(r.body.loss, 200, 'الخسارة = التكلفة × الكمية');
  assert.strictEqual(r.body.remaining, 3);

  const mv = one(d, "SELECT * FROM repair_parts_movements WHERE type = 'damaged' AND part_id = ?", id);
  assert.strictEqual(Number(mv.qty), 2);
  assert.match(mv.note, /كسر/);

  const dmg = one(d, "SELECT * FROM damaged_items WHERE item_type = 'repair_part' AND item_id = ?", id);
  assert.ok(dmg, 'بلا صفّ الهالك تضيع الخسارة من الموقف المالي');
  assert.strictEqual(Number(dmg.total_loss), 200);
  assert.strictEqual(Number(dmg.qty), 2);
  assert.strictEqual(dmg.reason, 'كسر');
}));

test('t-RPM-11 سجل المبيعات: مصدران بأسماء حقول واحدة وترقيم على الخادم', () => fresh(async ({ call, d }) => {
  const id = await seedPart(call, { name: 'شاشة بيع', unit_cost: 100, sell_price: 150, qty: 20 });

  // بيع نقطة بيع
  d.prepare(`INSERT INTO repair_parts_pos_sales
      (part_id, quantity, unit_price, total_price, cost_price, client_name, client_phone,
       invoice_number, status, refund_amount, created_at, branch_id)
      VALUES (?, 2, 150, 300, 100, 'أحمد', '0100', 'POS-1', 'completed', 0, '2026-05-10 10:00:00', 1)`).run(id);

  // بيع من تذكرة صيانة
  d.prepare(`INSERT INTO repair_tickets (id, ticket_no, customer_name, customer_phone, device_model,
                issue_description, status, branch_id, delivered_at)
             VALUES (1,'T-1','منى','0111','iPhone 13','شاشة','delivered',1,'2026-05-11 12:00:00')`).run();
  d.prepare("INSERT INTO repair_invoices (id, invoice_no, ticket_id, created_at, branch_id) VALUES (1,'INV-1',1,'2026-05-11 12:00:00',1)").run();
  d.prepare(`INSERT INTO repair_invoice_items (invoice_id, type, ref_id, name, qty, unit_price, line_total, branch_id)
             VALUES (1, 'part', ?, 'شاشة بيع', 1, 150, 150, 1)`).run(id);

  // صفّ لفرع آخر — لا يظهر
  d.prepare(`INSERT INTO repair_parts_pos_sales
      (part_id, quantity, unit_price, total_price, cost_price, invoice_number, status, created_at, branch_id)
      VALUES (?, 5, 150, 750, 100, 'POS-2', 'completed', '2026-05-12 10:00:00', 2)`).run(id);

  const feed = await call('repair-parts-sales-feed?from=2026-05-01&to=2026-05-31', 'GET');
  assert.strictEqual(feed.status, 200, JSON.stringify(feed.body));
  assert.strictEqual(feed.body.total, 2, 'صفّان لفرع 1 — وصفّ فرع 2 خارج الحساب');
  assert.strictEqual(feed.body.page, 1);
  assert.strictEqual(feed.body.pageSize, 50);

  const sources = feed.body.data.map((r) => r.source).sort();
  assert.deepStrictEqual(sources, ['pos', 'repair_ticket']);

  const pos = feed.body.data.find((r) => r.source === 'pos');
  assert.strictEqual(Number(pos.unit_cost), 150, 'اسم تاريخي: unit_cost هنا سعر البيع');
  assert.strictEqual(Number(pos.cost_total), 200, 'التكلفة الحقيقية في cost_total');
  assert.strictEqual(pos.customer_name, 'أحمد');
  assert.strictEqual(pos.ticket_no, 'POS-1');

  const ticket = feed.body.data.find((r) => r.source === 'repair_ticket');
  assert.strictEqual(ticket.ticket_no, 'T-1');
  assert.strictEqual(ticket.customer_name, 'منى');
  assert.strictEqual(Number(ticket.net_total), 150);

  const onlyPos = await call('repair-parts-sales-feed?from=2026-05-01&to=2026-05-31&source=pos', 'GET');
  assert.strictEqual(onlyPos.body.total, 1);

  const searched = await call('repair-parts-sales-feed?from=2026-05-01&to=2026-05-31&search=منى', 'GET');
  assert.strictEqual(searched.body.total, 1, 'البحث يطال اسم عميل التذكرة');

  const facets = await call('repair-parts-sales-feed?from=2026-05-01&to=2026-05-31&facets=true', 'GET');
  assert.ok(Array.isArray(facets.body.categories), 'الوسوم قائمة فئات');

  const paged = await call('repair-parts-sales-feed?from=2026-05-01&to=2026-05-31&page=2&pageSize=1', 'GET');
  assert.strictEqual(paged.body.page, 2);
  assert.strictEqual(paged.body.pageSize, 1);
  assert.strictEqual(paged.body.totalPages, 2);
  assert.strictEqual(paged.body.data.length, 1);
}));

test('t-RPM-12 البوابة: بلا جلسة 401 على كل مسار جديد', () => fresh(async ({ call }) => {
  const routes = [
    ['repair-parts-movements', 'GET'],
    ['repair-parts-movements', 'POST'],
    ['repair-parts-movements/1', 'DELETE'],
    ['repair-parts-bulk-import', 'POST'],
    ['repair-parts/average-prices', 'POST'],
    ['repair-parts/1/damage', 'POST'],
    ['repair-parts-sales-feed', 'GET'],
  ];
  for (const [route, method] of routes) {
    const r = await call(route, method, method === 'GET' || method === 'DELETE' ? null : {}, null);
    assert.strictEqual(r.status, 401, `${method} ${route} بلا جلسة: ${r.status}`);
  }
}));
