'use strict';

/**
 * 📦 المشتريات — الكتابات (Phase 5).
 *
 * المرجع: `D:\elos-full\db.js` — 11148 (attachments) · 11192 (purchase-add) ·
 * 11467 (purchase-edit) · 11873 (purchase-return) · 23570 (invoice-number) ·
 * 29494 (purchase-orders) + `db/purchase-edit.js` · `db/purchase-orders.js` ·
 * `db/purchase-attachments.js`.
 *
 * ما تحرسه هذه المجموعة:
 *   · `purchase-add`: صف التوريد + حركة الخزنة + دفتر المورد (قيدان) +
 *     إنشاء المورد تلقائيًا من الاسم وإعادة استخدامه + الصور + الحراسات.
 *   · `purchase-edit`: تعديل الإجمالي والمدفوع وصف الجهاز، حذف صف من الفاتورة
 *     (مع عكس القيود)، ورفض المدفوع فوق الإجمالي.
 *   · `purchase-return`: تسوية الاسترداد النقدي، التسوية العادية بخصم دين
 *     المورد، منع الإرجاع المكرر ومنع إرجاع جهاز مباع.
 *   · `purchase-attachments`: القراءة بالعملية أو بالجهاز، الاستبدال الكامل،
 *     ورفض الصورة غير الصالحة.
 *   · `purchase-orders*`: حفظ مسودة بحساب تكلفة الكتالوج، القائمة، القراءة،
 *     الإرسال، منع إعادة حفظ المُرسَل، حذف المسودة وإلغاء المُرسَل.
 *   · `invoice-number/:type`: عدّاد الفاتورة لكل فرع و404 للنوع المجهول.
 */

const test = require('node:test');
const assert = require('node:assert');

const { AppDatabase } = require('../src/db');
const { SliceBackend } = require('../src/backend/slice');
const { SettingsBackend } = require('../src/backend/settings');
const { PurchasesBackend } = require('../src/backend/purchases');
const { createViews } = require('../src/main/db-views');
const { createAuth } = require('../src/main/auth');
const { createElosDb } = require('../src/main/elos-db');
const { tempDir, dbPaths, cleanup } = require('./helpers');

const DATA_URL = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

async function fresh(fn) {
  const dir = tempDir('elos-purchases-w-');
  const { dbPath, metaPath } = dbPaths(dir);
  const app = new AppDatabase({ dbPath, metaPath });
  app.open();
  const d = app.db;

  d.prepare("INSERT INTO branches (id, code, name, is_hq, is_active) VALUES (1,'HQ','الرئيسية',1,1)").run();
  d.prepare('INSERT OR IGNORE INTO sync_control (id, branch_id) VALUES (1, 1)').run();
  d.prepare("INSERT INTO settings (branch_id, key, value, category) VALUES (0,'currency','EGP','general')").run();
  d.prepare("INSERT INTO settings (branch_id, key, value, category) VALUES (0,'decimal_places','2','general')").run();
  d.prepare("INSERT INTO payment_wallets (name, type, is_default, is_active, branch_id) VALUES ('كاش', 'cash', 1, 1, 1)").run();
  d.prepare("INSERT INTO payment_wallets (name, type, is_default, is_active, branch_id) VALUES ('محفظة', 'mobile_wallet', 1, 1, 1)").run();

  const slice = new SliceBackend({ db: app });
  slice.provision();
  const settings = new SettingsBackend({ db: app });
  const views = createViews({ app });
  const purchases = new PurchasesBackend({ db: app, views });
  const auth = createAuth({ app });
  auth.provision();
  auth.createUser({ username: 'owner', password: 'owner-1234', role: 'admin' });

  const ctx = { app, slice, settings, views, purchases, auth };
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

  seedBase(d);

  try {
    return await fn({ app, d, call });
  } finally {
    app.close();
    cleanup(dir);
  }
}

function seedBase(d) {
  // رصيد افتتاحي حتى لا تتدخل حماية الرصيد السالب
  d.prepare("INSERT INTO safe_transactions (type, amount, category, description, payment_method, wallet_type, created_at, branch_id) VALUES ('deposit', 1000000, 'رصيد افتتاحي', 'رصيد افتتاحي', 'cash', 'cash', '2026-01-01 00:00:00', 1)").run();
  d.prepare("INSERT INTO suppliers (id, name, phone, balance, branch_id) VALUES (1, 'مورد أ', '01000000001', 0, 1)").run();
  d.prepare("INSERT INTO suppliers (id, name, phone, balance, branch_id) VALUES (2, 'مورد ب', '01000000002', 10000, 1)").run();
  d.prepare("INSERT INTO suppliers (id, name, phone, balance, branch_id) VALUES (3, 'مورد ج', '01000000003', 0, 1)").run();
  d.prepare("INSERT INTO warehouses (id, name, type, is_active, branch_id) VALUES (50, 'المخزن الرئيسي', 'main', 1, 1)").run();

  const insDev = d.prepare(`INSERT INTO devices (id, type, model, storage, color, condition, purchase_cost, expected_price, status, imei1, warehouse_id, branch_id)
    VALUES (?, 'موبايل', ?, ?, 'أسود', 'used', 0, ?, 'in_stock', ?, 50, 1)`);
  const models = [['A55', '128', 12000], ['A15', '64', 6000], ['A35', '128', 9000], ['S24', '256', 25000], ['M15', '128', 7000], ['M25', '128', 8000], ['A05', '64', 5000]];
  models.forEach(([m, st, exp], i) => {
    insDev.run(i + 1, m, st, exp, `11111111111110${i + 1}`);
  });

  d.prepare("INSERT INTO accessories (id, name, category, barcode, brand, purchase_price, sale_price, sell_price, quantity, supplier_id, branch_id) VALUES (1, 'شاحن', 'اكسسوارات', 'BC-1', 'براند', 100, 150, 150, 20, 1, 1)").run();
  d.prepare("INSERT INTO accessory_movements (id, accessory_id, type, quantity, quantity_before, quantity_after, unit_price, total_price, paid_amount, payment_method, reference_type, supplier_id, notes, created_at, status, branch_id) VALUES (1, 1, 'purchase', 10, 0, 10, 100, 1000, 1000, 'cash', 'quick', 1, 'توريدة', '2026-12-01 10:00:00', 'completed', 1)").run();
}

function devBody(deviceId, extra) {
  const models = { 1: 'A55', 2: 'A15', 3: 'A35', 4: 'S24', 5: 'M15', 6: 'M25', 7: 'A05' };
  return Object.assign({
    device_id: deviceId, device_type: 'موبايل', device_model: models[deviceId], device_storage: '128',
    device_color: 'أسود', device_condition: 'used', imei1: `11111111111110${deviceId}`,
    purchase_type: 'quick', payment_method: 'cash',
  }, extra);
}

test('t-PURW-1: invoice-number/purchase — يزيد العدّاد ويبدأ من PUR-000001 و404 للنوع المجهول', async () => {
  await fresh(async ({ call }) => {
    const a = await call('invoice-number/purchase');
    assert.equal(a.status, 200);
    assert.deepEqual(a.body, { success: true, invoiceNumber: 'PUR-000001', type: 'purchase', number: 1 });

    const b = await call('invoice-number/purchase');
    assert.equal(b.body.invoiceNumber, 'PUR-000002');
    assert.equal(b.body.number, 2);

    const missing = await call('invoice-number/nope');
    assert.equal(missing.status, 404);
    assert.match(missing.body.error, /نوع الفاتورة غير موجود لهذا الفرع: nope/);

    // عدّاد البيع الافتراضي المزروع يعمل كذلك
    const sale = await call('invoice-number/sale');
    assert.equal(sale.status, 200);
    assert.equal(sale.body.invoiceNumber, 'SAL-000001');
  });
});

test('t-PURW-2: purchase-add — صف + خزنة + دفتر مورد + مورد تلقائي + حراسات', async () => {
  await fresh(async ({ d, call }) => {
    const r = await call('purchase-add', 'POST', devBody(1, {
      supplier_id: 1, total_cost: 9000, paid_now: 5000, expected_price: 12000, ntra_tax: 100,
      warehouse_id: 50, notes: 'توريدة أولى',
    }));
    assert.equal(r.status, 200);
    assert.equal(r.body.success, true);
    assert.equal(r.body.supplierDebt, 4000);
    assert.equal(r.body.balanceWarning, null);
    assert.equal(r.body.attachment_id, null);
    const id = r.body.id;

    const p = d.prepare('SELECT * FROM purchases WHERE id = ?').get(id);
    assert.equal(p.device_id, 1);
    assert.equal(p.source_type, 'vendor');
    assert.equal(p.supplier_id, 1);
    assert.equal(p.total_cost, 9000);
    assert.equal(p.paid_now, 5000);
    assert.equal(p.payment_method, 'cash');
    assert.equal(p.device_model, 'A55');
    assert.equal(p.imei1, '111111111111101');
    assert.equal(p.purchase_type, 'quick');

    const tx = d.prepare("SELECT * FROM safe_transactions WHERE reference_type = 'purchase' AND reference_id = ?").get(id);
    assert.equal(tx.type, 'purchase');
    assert.equal(tx.amount, 5000);
    assert.equal(tx.category, 'توريد أجهزة');
    assert.equal(tx.description, 'توريد موبايل A55 - مورد');
    assert.equal(tx.payment_method, 'cash');
    assert.equal(tx.wallet_type, 'cash');
    assert.equal(tx.created_by, 'system');

    assert.equal(d.prepare('SELECT balance FROM suppliers WHERE id = 1').get().balance, 4000);
    const supTx = d.prepare('SELECT * FROM supplier_transactions WHERE supplier_id = 1 ORDER BY id').all();
    assert.equal(supTx.length, 2);
    assert.deepEqual(
      supTx.map((x) => [x.type, x.amount, x.balance_before, x.balance_after, x.notes]),
      [
        ['purchase', 9000, 0, 9000, 'توريد جهاز - موبايل A55'],
        ['payment', 5000, 9000, 4000, 'دفعة عند التوريد - موبايل A55'],
      ]
    );
    assert.equal(d.prepare('SELECT warehouse_id FROM devices WHERE id = 1').get().warehouse_id, 50);

    // اسم مورد جديد بلا supplier_id: يُنشأ مورد ويُقيَّد عليه الباقي
    const r3 = await call('purchase-add', 'POST', devBody(3, { party_name: 'مورد جديد', party_phone: '01099999999', total_cost: 2000, paid_now: 500 }));
    assert.equal(r3.status, 200);
    assert.equal(r3.body.supplierDebt, 1500);
    const sup = d.prepare("SELECT * FROM suppliers WHERE name = 'مورد جديد'").get();
    assert.equal(sup.balance, 1500);
    assert.equal(sup.phone, '01099999999');
    assert.equal(sup.notes, `تم إنشاؤه تلقائياً من توريد #${r3.body.id}`);
    assert.equal(d.prepare('SELECT supplier_id FROM purchases WHERE id = ?').get(r3.body.id).supplier_id, sup.id);

    // نفس الاسم: يُعاد استخدام المورد لا يتكرر
    const r4 = await call('purchase-add', 'POST', devBody(4, { party_name: 'مورد جديد', party_phone: '01099999999', total_cost: 800, paid_now: 0, payment_method: 'credit' }));
    assert.equal(r4.status, 200);
    assert.equal(r4.body.supplierDebt, 800);
    assert.equal(d.prepare("SELECT COUNT(*) AS n FROM suppliers WHERE name = 'مورد جديد'").get().n, 1);
    assert.equal(d.prepare('SELECT balance FROM suppliers WHERE id = ?').get(sup.id).balance, 2300);
    assert.equal(d.prepare('SELECT supplier_id FROM purchases WHERE id = ?').get(r4.body.id).supplier_id, sup.id);

    // حراسة: باقي بلا مورد ولا اسم
    const noParty = await call('purchase-add', 'POST', { device_id: 5, total_cost: 1000, paid_now: 400, purchase_type: 'quick' });
    assert.equal(noParty.status, 400);
    assert.equal(noParty.body.error, 'فيه 600.00 ج.م باقيين — اختار مورد أو اكتب اسمه عشان يتسجلوا عليه، أو ادفع المبلغ كله');

    // حراسة: رصيد الخزنة لا يكفي (Audit-A: المدفوع ≤ التكلفة أولًا،
    // فالسيناريو بتكلفة أكبر من المدفوع ليصل لحارس الخزنة نفسه)
    const neg = await call('purchase-add', 'POST', devBody(5, { supplier_id: 1, total_cost: 3000000, paid_now: 2000000 }));
    assert.equal(neg.status, 400);
    assert.match(neg.body.error, /رصيد الكاش غير كافٍ/);
    assert.equal(d.prepare('SELECT COUNT(*) AS n FROM purchases WHERE device_id = 5').get().n, 0, 'الرفض قبل أي كتابة');

    const noDev = await call('purchase-add', 'POST', { total_cost: 100 });
    assert.equal(noDev.status, 400);
    assert.equal(noDev.body.error, 'رقم الجهاز مطلوب');

    // مع صور: تُنشأ مجموعة صور وروابط
    const withAtt = await call('purchase-add', 'POST', devBody(7, { supplier_id: 1, total_cost: 3000, paid_now: 3000, attachments: [DATA_URL] }));
    assert.equal(withAtt.status, 200);
    assert.ok(withAtt.body.attachment_id > 0);
    assert.equal(d.prepare('SELECT COUNT(*) AS n FROM device_purchase_attachments').get().n, 1);
    const link = d.prepare('SELECT * FROM device_purchase_attachment_links').all();
    assert.equal(link.length, 1);
    assert.equal(link[0].purchase_id, withAtt.body.id);
    assert.equal(link[0].attachment_id, withAtt.body.attachment_id);
  });
});

test('t-PURW-3: purchase-edit — تعديل الإجمالي والمدفوع والجهاز وحذف صف وعكس القيود', async () => {
  await fresh(async ({ d, call }) => {
    // فاتورة جماعية: جهازان ثم حذف الثاني بالتعديل
    const a5 = await call('purchase-add', 'POST', devBody(5, { supplier_id: 1, total_cost: 2000, paid_now: 2000, purchase_type: 'bulk' }));
    const a6 = await call('purchase-add', 'POST', devBody(6, { supplier_id: 1, total_cost: 2500, paid_now: 2500, purchase_type: 'bulk' }));
    assert.equal(a5.status, 200);
    assert.equal(a6.status, 200);
    const p5 = a5.body.id;
    const p6 = a6.body.id;

    const rem = await call('purchase-edit', 'POST', {
      purchase_ids: [p5, p6], rows: [{ purchase_id: p5, total_cost: 2100 }],
      supplier_id: 1, paid_total: 2100, payment_method: 'cash',
    });
    assert.equal(rem.status, 200);
    assert.equal(rem.body.success, true);
    assert.equal(rem.body.kept, 1);
    assert.equal(rem.body.removed, 1);
    assert.equal(rem.body.total, 2100);
    assert.equal(rem.body.paid, 2100);

    assert.equal(d.prepare('SELECT COUNT(*) AS n FROM purchases WHERE id = ?').get(p6).n, 0, 'صف محذوف');
    assert.equal(d.prepare('SELECT COUNT(*) AS n FROM devices WHERE id = 6').get().n, 0, 'جهاز الصف المحذوف يُحذف');
    const kept = d.prepare('SELECT * FROM purchases WHERE id = ?').get(p5);
    assert.equal(kept.total_cost, 2100);
    assert.equal(kept.paid_now, 2100);
    assert.equal(d.prepare('SELECT purchase_cost FROM devices WHERE id = 5').get().purchase_cost, 100, 'فرق الإجمالي يضاف لتكلفة الجهاز');
    const extra = d.prepare("SELECT * FROM safe_transactions WHERE reference_type = 'purchase' AND reference_id = ? ORDER BY id").all(p5);
    assert.equal(extra.length, 2, 'حركة أصلية + تصحيح زيادة');
    assert.equal(extra[1].amount, 100);
    assert.match(extra[1].description, /^تصحيح: زيادة مدفوع/);
    assert.equal(d.prepare('SELECT balance FROM suppliers WHERE id = 1').get().balance, 0, 'لا دين بعد دفع الإجمالي كاملًا');

    // تعديل: إجمالي 2000←2500، مدفوع 500←1000، وتغيير الموديل
    const add3 = await call('purchase-add', 'POST', devBody(3, { party_name: 'مورد جديد', total_cost: 2000, paid_now: 500 }));
    assert.equal(add3.status, 200);
    const p3 = add3.body.id;
    const supId = d.prepare("SELECT id FROM suppliers WHERE name = 'مورد جديد'").get().id;
    const ed = await call('purchase-edit', 'POST', {
      purchase_ids: [p3], rows: [{ purchase_id: p3, total_cost: 2500, model: 'A36' }],
      supplier_id: supId, paid_total: 1000, payment_method: 'cash',
    });
    assert.equal(ed.status, 200);
    assert.equal(ed.body.kept, 1);
    assert.equal(ed.body.removed, 0);
    assert.equal(ed.body.total, 2500);
    assert.equal(ed.body.paid, 1000);
    assert.equal(ed.body.supplierEntries, 2);
    assert.equal(ed.body.safeEntries, 1);

    const p3row = d.prepare('SELECT * FROM purchases WHERE id = ?').get(p3);
    assert.equal(p3row.total_cost, 2500);
    assert.equal(p3row.paid_now, 1000);
    assert.equal(p3row.device_model, 'A36');
    const dev3 = d.prepare('SELECT * FROM devices WHERE id = 3').get();
    assert.equal(dev3.model, 'A36');
    assert.equal(dev3.purchase_cost, 500, 'فرق 500 أُضيف لتكلفة الجهاز');
    const sup3 = d.prepare('SELECT balance FROM suppliers WHERE id = ?').get(supId);
    assert.equal(sup3.balance, 1500, '2000-500 ثم +500-500 = 1500');
    const p3tx = d.prepare("SELECT * FROM safe_transactions WHERE reference_type = 'purchase' AND reference_id = ? ORDER BY id").all(p3);
    assert.equal(p3tx.length, 2);
    assert.equal(p3tx[1].amount, 500);
    assert.match(p3tx[1].description, /^تصحيح: زيادة مدفوع/);

    // رفض: المدفوع أكبر من الإجمالي
    const bad = await call('purchase-edit', 'POST', {
      purchase_ids: [p3], rows: [{ purchase_id: p3, total_cost: 2500 }], supplier_id: supId, paid_total: 9999,
    });
    assert.equal(bad.status, 400);
    assert.equal(bad.body.error, 'المدفوع (9999) أكبر من إجمالي الفاتورة (2500)');
    assert.equal(d.prepare('SELECT total_cost FROM purchases WHERE id = ?').get(p3).total_cost, 2500, 'الرفض لا يغيّر شيئًا');

    const empty = await call('purchase-edit', 'POST', { purchase_ids: [], rows: [] });
    assert.equal(empty.status, 400);
    assert.equal(empty.body.error, 'مفيش توريدات للتعديل');
  });
});

test('t-PURW-4: purchase-return — استرداد نقدي وخصم دين ومنع التكرار وإرجاع المباع', async () => {
  await fresh(async ({ d, call }) => {
    const a1 = await call('purchase-add', 'POST', devBody(1, { supplier_id: 1, total_cost: 9000, paid_now: 5000, notes: 'توريدة أولى' }));
    const p1 = a1.body.id;
    assert.equal(d.prepare('SELECT balance FROM suppliers WHERE id = 1').get().balance, 4000);

    // استرداد نقدي: المورد مدين بـ4000 والباقي 5000 يرجع للخزنة
    const r1 = await call('purchase-return', 'POST', { purchase_id: p1, reason: 'عيب مصنع', refund_amount: 9000, settlement_option: 'refund_cash' });
    assert.equal(r1.status, 200);
    assert.deepEqual(r1.body, { success: true, message: 'تم إرجاع التوريد بنجاح', settlementRefund: 5000, settlementOption: 'refund_cash' });

    const ret = d.prepare('SELECT * FROM purchase_returns WHERE purchase_id = ?').get(p1);
    assert.equal(ret.item_type, 'device');
    assert.equal(ret.return_reason, 'عيب مصنع');
    assert.equal(ret.refund_amount, 9000);
    assert.equal(ret.status, 'completed');
    const dev1 = d.prepare('SELECT * FROM devices WHERE id = 1').get();
    assert.equal(dev1.status, 'returned');
    assert.match(dev1.notes, /\| مرتجع للمورد: عيب مصنع$/);
    assert.equal(d.prepare('SELECT balance FROM suppliers WHERE id = 1').get().balance, 0, 'دين المورد صُفّي');
    const dep = d.prepare("SELECT * FROM safe_transactions WHERE reference_type = 'purchase_return_settlement' AND reference_id = ?").get(p1);
    assert.equal(dep.type, 'deposit');
    assert.equal(dep.amount, 5000);
    assert.equal(dep.category, 'استرداد مرتجع مورد');
    assert.equal(dep.description, `استرداد فرق مرتجع #${p1} - كاش سائل`);
    assert.match(d.prepare('SELECT notes FROM purchases WHERE id = ?').get(p1).notes, /\| \[مرتجع\]$/);
    const adj = d.prepare("SELECT * FROM supplier_transactions WHERE supplier_id = 1 AND reference_type = 'purchase_return' AND reference_id = ? ORDER BY id").all(p1);
    assert.equal(adj.length, 1, 'قيد تسوية المرتجع');
    assert.equal(adj[0].type, 'adjustment');
    assert.equal(adj[0].amount, -9000);
    assert.equal(adj[0].balance_before, 4000);
    assert.equal(adj[0].balance_after, 0);
    assert.equal(adj[0].notes, `مرتجع توريد #${p1} - عيب مصنع | تسوية دين 4000.00 ج.م`);
    const receipt = d.prepare("SELECT * FROM supplier_transactions WHERE supplier_id = 1 AND reference_type = 'settlement_refund' AND reference_id = ?").get(p1);
    assert.equal(receipt.type, 'receipt');
    assert.equal(receipt.amount, 5000);
    assert.equal(receipt.balance_before, -5000);
    assert.equal(receipt.balance_after, 0);
    assert.equal(receipt.notes, 'استرداد فرق مرتجع: 5000.00 ج.م - كاش سائل');

    // منع الإرجاع مرتين
    const dup = await call('purchase-return', 'POST', { purchase_id: p1, reason: 'تاني' });
    assert.equal(dup.status, 400);
    assert.equal(dup.body.error, 'تم إرجاع هذا التوريد مسبقاً');

    // تسوية عادية: مورد ب رصيده 10000 ← 10000 - 4000 = 6000
    const a2 = await call('purchase-add', 'POST', devBody(2, { supplier_id: 2, total_cost: 4000, paid_now: 4000 }));
    const p2 = a2.body.id;
    assert.equal(d.prepare('SELECT balance FROM suppliers WHERE id = 2').get().balance, 10000);
    const r2 = await call('purchase-return', 'POST', { purchase_id: p2, reason: 'خطأ طلب', refund_amount: 4000 });
    assert.equal(r2.status, 200);
    assert.equal(r2.body.settlementRefund, 0);
    assert.equal(r2.body.settlementOption, null);
    assert.equal(d.prepare('SELECT balance FROM suppliers WHERE id = 2').get().balance, 6000);

    // جهاز مباع: يُرفض
    const a3 = await call('purchase-add', 'POST', devBody(3, { supplier_id: 1, total_cost: 1000, paid_now: 1000 }));
    d.prepare("UPDATE devices SET status = 'sold' WHERE id = 3").run();
    const sold = await call('purchase-return', 'POST', { purchase_id: a3.body.id, reason: 'عيب' });
    assert.equal(sold.status, 400);
    assert.equal(sold.body.error, 'لا يمكن إرجاع جهاز تم بيعه بالفعل');

    const missing = await call('purchase-return', 'POST', { purchase_id: 9999 });
    assert.equal(missing.status, 404);
    assert.equal(missing.body.error, 'التوريد غير موجود');
  });
});

test('t-PURW-5: purchase-attachments — قراءة بالعملية/الجهاز، استبدال كامل، ورفض غير الصالح', async () => {
  await fresh(async ({ d, call }) => {
    const add = await call('purchase-add', 'POST', devBody(7, { supplier_id: 1, total_cost: 3000, paid_now: 3000, attachments: [DATA_URL] }));
    assert.equal(add.status, 200);
    const pid = add.body.id;
    assert.equal(add.body.attachment_id, 1);

    const byP = await call(`purchase-attachments?purchase_id=${pid}`);
    assert.equal(byP.status, 200);
    assert.equal(byP.body.purchase_id, pid);
    assert.equal(byP.body.attachment_id, 1);
    assert.deepEqual(byP.body.purchase_ids, [pid]);
    assert.equal(byP.body.count, 1);
    assert.deepEqual(byP.body.attachments, [DATA_URL]);

    const byD = await call('purchase-attachments?device_id=7');
    assert.equal(byD.status, 200);
    assert.equal(byD.body.purchase_id, pid);
    assert.equal(byD.body.count, 1);

    // استبدال كامل بصورتين
    const rep = await call('purchase-attachments', 'POST', { purchase_id: pid, attachments: [DATA_URL, DATA_URL] });
    assert.equal(rep.status, 200);
    assert.equal(rep.body.ok, true);
    assert.deepEqual(rep.body.purchase_ids, [pid]);
    assert.equal(rep.body.count, 2);
    assert.equal(d.prepare('SELECT COUNT(*) AS n FROM device_purchase_attachments').get().n, 1, 'المجموعة القديمة استُبدلت');
    const after = await call(`purchase-attachments?purchase_id=${pid}`);
    assert.equal(after.body.count, 2);

    // صورة غير صالحة
    const bad = await call('purchase-attachments', 'POST', { purchase_id: pid, attachments: ['not-a-data-url'] });
    assert.equal(bad.status, 400);
    assert.equal(bad.body.error, 'فيه ملف مش صورة صالحة (JPEG/PNG/WebP)');

    const missing = await call('purchase-attachments', 'POST', { purchase_id: 9999, attachments: [] });
    assert.equal(missing.status, 404);
    assert.equal(missing.body.error, 'عملية شراء غير موجودة');

    const noId = await call('purchase-attachments', 'POST', { attachments: [] });
    assert.equal(noId.status, 400);
    assert.equal(noId.body.error, 'رقم عملية الشراء مطلوب');

    const noQuery = await call('purchase-attachments');
    assert.equal(noQuery.status, 400);
    assert.equal(noQuery.body.error, 'purchase_id أو device_id مطلوب');

    // جهاز بلا عملية شراء: استجابة افتراضية فارغة
    const none = await call('purchase-attachments?device_id=4');
    assert.equal(none.status, 200);
    assert.deepEqual(none.body, { purchase_id: null, attachment_id: null, purchase_ids: [], count: 0, attachments: [] });
  });
});

test('t-PURW-6: purchase-orders — مسودة بتكلفة الكتالوج، إرسال، منع إعادة الحفظ، حذف وإلغاء', async () => {
  await fresh(async ({ d, call }) => {
    const save = await call('purchase-orders-save', 'POST', {
      orders: [{
        supplier_id: 1, notes: 'طلب شهري', show_prices: 1,
        items: [
          { item_kind: 'accessory', item_ref: '1', name: 'شاحن', qty: 3, source: 'shortage' },
          { item_kind: 'free', name: 'بند حر', details: 'مواصفات', qty: 2 },
        ],
      }],
    });
    assert.equal(save.status, 200);
    assert.equal(save.body.ok, true);
    assert.equal(save.body.orders.length, 1);
    const o = save.body.orders[0];
    assert.equal(o.order_number, 'PO-000001');
    assert.equal(o.est_total, 300, 'تكلفة الشاحن 100 × 3');
    assert.equal(o.items_count, 2);
    const oid = o.id;

    const list = await call('purchase-orders');
    assert.equal(list.status, 200);
    assert.equal(list.body.total, 1);
    assert.equal(list.body.data[0].supplier_name, 'مورد أ');
    assert.equal(list.body.data[0].status, 'draft');
    assert.equal(list.body.data[0].est_total, 300);
    assert.equal(list.body.data[0].items_count, 2);

    const one = await call(`purchase-orders?id=${oid}`);
    assert.equal(one.status, 200);
    assert.equal(one.body.order.order_number, 'PO-000001');
    assert.equal(one.body.order.notes, 'طلب شهري');
    assert.equal(one.body.items.length, 2);
    assert.equal(one.body.items[0].item_kind, 'accessory');
    assert.equal(one.body.items[0].last_cost, 100);
    assert.equal(one.body.items[0].source, 'shortage');
    assert.equal(one.body.items[1].item_kind, 'free');
    assert.equal(one.body.items[1].source, 'manual');
    assert.equal(one.body.items[1].details, 'مواصفات');

    const missing = await call('purchase-orders?id=9999');
    assert.equal(missing.status, 404);
    assert.equal(missing.body.error, 'الطلب غير موجود');

    // إرسال
    const sent = await call('purchase-orders-mark-sent', 'POST', { id: oid, channel: 'service' });
    assert.equal(sent.status, 200);
    assert.equal(sent.body.ok, true);
    assert.equal(sent.body.order.status, 'sent');
    assert.equal(sent.body.order.sent_count, 1);
    assert.equal(sent.body.order.last_send_channel, 'service');

    // إعادة حفظ المُرسَل: 409
    const resave = await call('purchase-orders-save', 'POST', { orders: [{ id: oid, supplier_id: 1, items: [{ item_kind: 'free', name: 'x', qty: 1 }] }] });
    assert.equal(resave.status, 409);
    assert.equal(resave.body.error, 'الطلب اتبعت — اعمل نسخة جديدة');

    // حذف المُرسَل = إلغاء (يبقى في السجل)
    const delSent = await call('purchase-orders-delete', 'POST', { id: oid });
    assert.equal(delSent.status, 200);
    assert.deepEqual(delSent.body, { ok: true, deleted: false, cancelled: true });
    assert.equal(d.prepare('SELECT status FROM purchase_orders WHERE id = ?').get(oid).status, 'cancelled');

    // مسودة ثانية ثم حذفها نهائيًا
    const save2 = await call('purchase-orders-save', 'POST', { orders: [{ supplier_id: null, notes: 'مسودة', items: [{ item_kind: 'free', name: 'بند', qty: 1 }] }] });
    assert.equal(save2.status, 200);
    const oid2 = save2.body.orders[0].id;
    assert.equal(save2.body.orders[0].order_number, 'PO-000002');
    assert.equal(save2.body.orders[0].est_total, null, 'بند حر بلا تكلفة');
    const delDraft = await call('purchase-orders-delete', 'POST', { id: oid2 });
    assert.equal(delDraft.status, 200);
    assert.deepEqual(delDraft.body, { ok: true, deleted: true, cancelled: false });
    assert.equal((await call(`purchase-orders?id=${oid2}`)).status, 404);

    // رفض: طلب فارغ، كمية صفر، مورد غير موجود، صنف غير موجود
    const empty = await call('purchase-orders-save', 'POST', { orders: [{ supplier_id: 1, items: [] }] });
    assert.equal(empty.status, 400);
    assert.equal(empty.body.error, 'الطلب فاضي — ضيف صنف واحد على الأقل');
    const zeroQty = await call('purchase-orders-save', 'POST', { orders: [{ supplier_id: 1, items: [{ item_kind: 'free', name: 'x', qty: 0 }] }] });
    assert.equal(zeroQty.status, 400);
    assert.equal(zeroQty.body.error, 'الكمية لازم تكون أكبر من صفر');
    const badSup = await call('purchase-orders-save', 'POST', { orders: [{ supplier_id: 999, items: [{ item_kind: 'free', name: 'x', qty: 1 }] }] });
    assert.equal(badSup.status, 400);
    assert.equal(badSup.body.error, 'المورد غير موجود');
    const badItem = await call('purchase-orders-save', 'POST', { orders: [{ supplier_id: 1, items: [{ item_kind: 'accessory', item_ref: '999', name: 'مش موجود', qty: 1 }] }] });
    assert.equal(badItem.status, 400);
    assert.equal(badItem.body.error, 'الصنف «مش موجود» مش موجود في الفرع');
  });
});
