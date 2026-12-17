'use strict';

/**
 * 🔁 تكافؤ المخزون/المشتريات/الموردين — إعادة فحص 2026-12-17 مقابل 4.3.1.
 *
 *   POST pos-purchase                    db.js:5275
 *   POST bulk-purchase-reverse           db.js:11835
 *   POST money-transfer                  db.js:27995
 *   GET  transfers-report                db.js:28806
 *   PUT  purchase-invoices/:id/cancel    db.js:31380
 *   PUT  purchase-invoices/:id (تسوية)   db.js:31183 حارس 409
 *   تبويب مدة التحويلات + like_new + with_archived — تحويلات تقديم
 *   مملوكة في main/brand-scrub.js، ملفات البائع على القرص لا تُلمس.
 *
 * ما تحرسه: لا مسار 501 من الخمسة، مال/مخزون كل عملية، عزل الفروع،
 * وتعديل فاتورة التسوية لا يفكّ التسوية ولا يحرّك رصيد المورد.
 */

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const { AppDatabase } = require('../src/db');
const { SliceBackend } = require('../src/backend/slice');
const { PurchasesBackend } = require('../src/backend/purchases');
const { TransfersBackend } = require('../src/backend/transfers');
const { AccessoryBackend } = require('../src/backend/accessories');
const { createViews } = require('../src/main/db-views');
const { createAuth } = require('../src/main/auth');
const { createElosDb, ROUTES, ROUTES_METHOD, DYNAMIC, isRegistered } = require('../src/main/elos-db');
const authz = require('../src/main/authz');
const { fixVendorRuntime } = require('../src/main/brand-scrub');
const { tempDir, dbPaths, cleanup } = require('./helpers');

async function fresh(fn) {
  const dir = tempDir('elos-parity-inv-');
  const { dbPath, metaPath } = dbPaths(dir);
  const app = new AppDatabase({ dbPath, metaPath });
  app.open();
  const d = app.db;

  d.prepare("INSERT INTO branches (id, code, name, is_hq, is_active) VALUES (1,'HQ','الرئيسية',1,1),(2,'B2','فرع تاني',0,1)").run();
  d.prepare('UPDATE sync_control SET branch_id = 1 WHERE id = 1').run();
  d.prepare("INSERT INTO settings (branch_id, key, value, category) VALUES (0,'currency','EGP','general'),(0,'decimal_places','2','general')").run();
  d.prepare(`INSERT INTO payment_wallets (id, name, type, is_default, is_active, branch_id) VALUES
    (1,'كاش','cash',1,1,1),(2,'محفظة','mobile_wallet',1,1,1),(3,'بنك','bank',1,1,1),(4,'كاش فرع تاني','cash',1,1,2)`).run();
  d.prepare(`INSERT INTO safe_transactions (type, amount, category, description, payment_method, wallet_type, wallet_id, branch_id)
             VALUES ('deposit',1000000,'رصيد افتتاحي','رصيد افتتاحي','cash','cash',1,1)`).run();
  d.prepare(`INSERT INTO warehouses (id, name, type, is_active, branch_id) VALUES
    (1,'الأجهزة','devices',1,1),(2,'الإكسسوارات','accessories',1,1),(3,'قطع غيار','repair_parts',1,1),(7,'أجهزة فرع تاني','devices',1,2)`).run();
  d.prepare(`INSERT INTO suppliers (id, name, phone, balance, is_active, branch_id) VALUES
    (1,'مورد رئيسي','01011111111',5000,1,1),(2,'مورد فرع تاني','01022222222',7000,1,2)`).run();
  d.prepare(`INSERT INTO clients (id, name, phone, credit_limit, is_active, branch_id) VALUES
    (1,'أحمد','01012345678',100000,1,1),(2,'عميل فرع تاني','01099999999',100000,1,2)`).run();
  d.prepare(`INSERT INTO accessories (id, name, purchase_price, sale_price, sell_price, quantity, warehouse_id, is_active, branch_id)
             VALUES (1,'جراب',100,250,250,20,2,1,1)`).run();
  d.prepare(`INSERT INTO repair_parts (id, name, unit_cost, sell_price, qty, warehouse_id, is_active, branch_id)
             VALUES (1,'شاشة',300,600,5,3,1,1),(2,'شاشة مؤرشفة',300,600,5,3,0,1)`).run();

  const slice = new SliceBackend({ db: app });
  slice.provision();
  const views = createViews({ app });
  const ctx = {
    app, slice, views,
    purchases: new PurchasesBackend({ db: app, views }),
    transfers: new TransfersBackend({ db: app, views }),
    accessories: new AccessoryBackend({ db: app, views }),
    auth: createAuth({ app }),
  };
  ctx.auth.provision();
  ctx.auth.createUser({ username: 'owner', password: 'owner-1234', role: 'admin' });
  ctx.auth.createUser({ username: 'cashier1', password: 'cashier-1234', role: 'cashier', branchId: 1 });
  ctx.auth.createUser({ username: 'viewer1', password: 'viewer-1234', role: 'viewer', branchId: 1 });
  const sid = ctx.auth.login({ username: 'owner', password: 'owner-1234' }).sessionId;
  const cashierSid = ctx.auth.login({ username: 'cashier1', password: 'cashier-1234' }).sessionId;
  const viewerSid = ctx.auth.login({ username: 'viewer1', password: 'viewer-1234' }).sessionId;
  const handle = createElosDb({ backend: () => ctx, counter: () => {} });
  const call = async (route, method = 'GET', body = null, as = sid) => {
    const res = await handle({
      url: `elos-db://${route}`, method,
      text: async () => (body === null ? '' : JSON.stringify(body)),
      headers: new Map(as ? [['x-session-id', as]] : []),
    });
    return { status: res.status, body: await res.json() };
  };

  try {
    return await fn({ app, d, call, sid, cashierSid, viewerSid });
  } finally {
    app.close();
    cleanup(dir);
  }
}

const count = (d, sql, ...a) => d.prepare(sql).get(...a).n;
const supBal = (d, id) => d.prepare('SELECT balance FROM suppliers WHERE id = ?').get(id).balance;

test('t-PARINV-1: pos-purchase والدرج قاصر ⇒ جهاز+توريد+سحب خزنة+خصم درج', async () => {
  await fresh(async ({ d, call }) => {
    const res = await call('pos-purchase', 'POST', {
      type: 'Apple', model: 'iPhone 12', imei1: '359000000000201',
      purchase_cost: 4000, expected_price: 6000, payment_method: 'cash', warehouse_id: 1,
    });
    assert.strictEqual(res.status, 200, JSON.stringify(res.body));
    assert.deepStrictEqual(
      { success: res.body.success, cost: res.body.cost, withdrawFromSafe: res.body.withdrawFromSafe },
      { success: true, cost: 4000, withdrawFromSafe: 4000 });
    assert.match(res.body.safeWithdrawInfo, /4000\.00/);
    const dev = d.prepare('SELECT * FROM devices WHERE id = ?').get(res.body.id);
    assert.strictEqual(dev.status, 'in_stock');
    assert.strictEqual(dev.purchase_cost, 4000);
    assert.strictEqual(dev.warehouse_id, 1);
    assert.strictEqual(dev.branch_id, 1);
    const pur = d.prepare('SELECT * FROM purchases WHERE device_id = ?').get(res.body.id);
    assert.strictEqual(pur.total_cost, 4000);
    assert.strictEqual(pur.paid_now, 4000);
    const safe = d.prepare("SELECT * FROM safe_transactions WHERE reference_type = 'pos_purchase'").get();
    assert.strictEqual(safe.type, 'withdrawal');
    assert.strictEqual(safe.amount, 4000);
    assert.strictEqual(safe.reference_id, res.body.id);
    const ledger = d.prepare('SELECT kind, amount, ref, wallet_type, wallet_id FROM cash_ledger ORDER BY id').all();
    assert.deepStrictEqual(ledger.map((r) => [r.kind, r.amount, r.ref]),
      [['in', 4000, 'safe_withdraw'], ['out', 4000, 'pos_purchase']]);
    assert.ok(ledger.every((r) => r.wallet_type === 'cash' && r.wallet_id === 1));
  });
});

test('t-PARINV-2: pos-purchase درج كافٍ/صفر بلا سحب، ورفض بلا كتابة', async () => {
  await fresh(async ({ d, call }) => {
    d.prepare(`INSERT INTO cash_ledger (kind, amount, ref, wallet_type, wallet_id, branch_id)
               VALUES ('in', 10000, 'deposit', 'cash', 1, 1)`).run();
    const ok = await call('pos-purchase', 'POST', {
      type: 'Samsung', model: 'A55', imei1: '359000000000202',
      purchase_cost: 3000, expected_price: 4500, warehouse_id: 7,
    });
    assert.strictEqual(ok.status, 200, JSON.stringify(ok.body));
    assert.strictEqual(ok.body.withdrawFromSafe, 0);
    assert.strictEqual(ok.body.safeWithdrawInfo, null);
    // مخزن فرع آخر لا يُكتب فيه: يرجع لمخزن أجهزة فرع الجهاز
    assert.strictEqual(d.prepare('SELECT warehouse_id FROM devices WHERE id = ?').get(ok.body.id).warehouse_id, 1);
    assert.strictEqual(count(d, "SELECT COUNT(*) n FROM safe_transactions WHERE reference_type = 'pos_purchase'"), 0);

    const zero = await call('pos-purchase', 'POST', {
      type: 'Samsung', model: 'A15', imei1: '359000000000203', purchase_cost: 0, expected_price: 0,
    });
    assert.strictEqual(zero.status, 200, JSON.stringify(zero.body));

    const before = count(d, 'SELECT COUNT(*) n FROM devices');
    for (const [body, status] of [
      [{ type: 'Apple', model: '  ', purchase_cost: 100 }, 400],
      [{ type: 'Apple', model: 'X', purchase_cost: -100 }, 400],
      [{ type: 'Apple', model: 'X', purchase_cost: 1e15 }, 400],
      [{ type: 'Apple', model: 'X', purchase_cost: 100, supplier_id: 2 }, 404],
    ]) {
      const res = await call('pos-purchase', 'POST', body);
      assert.strictEqual(res.status, status, JSON.stringify(res.body));
    }
    assert.strictEqual(count(d, 'SELECT COUNT(*) n FROM devices'), before);
  });
});

test('t-PARINV-3: money-transfer عادي وآجل لعميل ⇒ صف + حركات درج وعمولة', async () => {
  await fresh(async ({ d, call }) => {
    const res = await call('money-transfer', 'POST', {
      transfer_type: 'instapay', direction: 'deposit', transfer_amount: 500,
      from_wallet_id: 1, to_wallet_id: 3, customer_name: 'زبون٢',
    });
    assert.strictEqual(res.status, 200, JSON.stringify(res.body));
    assert.deepStrictEqual(
      { ok: res.body.ok, commission: res.body.commission, direction: res.body.direction },
      { ok: true, commission: 5, direction: 'deposit' });
    const row = d.prepare('SELECT * FROM money_transfers WHERE id = ?').get(res.body.transfer_id);
    assert.strictEqual(row.independent, 0);
    assert.strictEqual(row.branch_id, 1);
    const ledger = d.prepare('SELECT kind, amount, ref, wallet_id FROM cash_ledger ORDER BY id').all();
    assert.deepStrictEqual(ledger.map((r) => [r.kind, r.amount, r.wallet_id]),
      [['out', 500, 1], ['in', 500, 3], ['in', 5, 1]]);
    assert.match(ledger[0].ref, /^money_transfer_out_/);
    assert.match(ledger[2].ref, /^money_transfer_commission_/);

    const deferred = await call('money-transfer', 'POST', {
      transfer_type: 'vodafone_cash', direction: 'withdraw', transfer_amount: 700,
      from_wallet_id: 2, client_id: 1, customer_name: 'أحمد',
    });
    assert.strictEqual(deferred.status, 200, JSON.stringify(deferred.body));
    assert.strictEqual(deferred.body.commission, 10);
    const dRow = d.prepare('SELECT * FROM money_transfers WHERE id = ?').get(deferred.body.transfer_id);
    assert.strictEqual(dRow.to_wallet_id, null);
    assert.strictEqual(dRow.client_id, 1);
    // الآجل خروج فقط: لا دخول وجهة ولا عمولة نقدية
    assert.strictEqual(count(d, 'SELECT COUNT(*) n FROM cash_ledger'), 4);
  });
});

test('t-PARINV-4: money-transfer مرفوض: نفس محفظة/بلا نوع/سالب/محفظة أو عميل فرع آخر', async () => {
  await fresh(async ({ d, call }) => {
    const cases = [
      [{ transfer_type: 'instapay', transfer_amount: 500, from_wallet_id: 1, to_wallet_id: 1 }, 400],
      [{ transfer_amount: 500, from_wallet_id: 1, to_wallet_id: 3 }, 400],
      [{ transfer_type: 'instapay', transfer_amount: -5, from_wallet_id: 1, to_wallet_id: 3 }, 400],
      [{ transfer_type: 'instapay', transfer_amount: 1e15, from_wallet_id: 1, to_wallet_id: 3 }, 400],
      [{ transfer_type: 'instapay', transfer_amount: 500, from_wallet_id: 4, to_wallet_id: 3 }, 400],
      [{ transfer_type: 'instapay', transfer_amount: 500, from_wallet_id: 1, client_id: 2 }, 404],
      [{ transfer_type: 'instapay', transfer_amount: 500, from_wallet_id: 1, to_wallet_id: 3, commission: -1 }, 400],
    ];
    for (const [body, status] of cases) {
      const res = await call('money-transfer', 'POST', body);
      assert.strictEqual(res.status, status, JSON.stringify(res.body));
    }
    assert.strictEqual(count(d, 'SELECT COUNT(*) n FROM money_transfers'), 0);
    assert.strictEqual(count(d, 'SELECT COUNT(*) n FROM cash_ledger'), 0);
  });
});

test('t-PARINV-5: transfers-report يجمع المستقل غير الملغي فقط وبنطاق التاريخ', async () => {
  await fresh(async ({ d, call }) => {
    d.prepare('UPDATE transfer_wallets SET balance = 20000, limit_monthly = 200000').run();
    const created = await call('transfer-create', 'POST', {
      transfer_type: 'vodafone_cash', direction: 'deposit', transfer_amount: 1000,
      from_wallet_id: 1, to_wallet_id: 2, customer_name: 'مستلم',
    });
    assert.strictEqual(created.status, 200, JSON.stringify(created.body));
    // تحويل درج (independent=0) لا يدخل تقرير قسم التحويلات
    const mt = await call('money-transfer', 'POST', {
      transfer_type: 'instapay', direction: 'withdraw', transfer_amount: 500,
      from_wallet_id: 1, to_wallet_id: 3,
    });
    assert.strictEqual(mt.status, 200, JSON.stringify(mt.body));

    const res = await call('transfers-report');
    assert.strictEqual(res.status, 200, JSON.stringify(res.body));
    assert.deepStrictEqual(
      { ok: res.body.ok, count: res.body.count, total_amount: res.body.total_amount,
        total_commission: res.body.total_commission, deposits: res.body.deposits, withdraws: res.body.withdraws },
      { ok: true, count: 1, total_amount: 1000, total_commission: 10, deposits: 1000, withdraws: 0 });

    const empty = await call('transfers-report?from=2020-01-01&to=2020-01-02');
    assert.strictEqual(empty.body.count, 0);
    const range = await call('transfers-report?from=2020-01-01&to=2999-12-31');
    assert.strictEqual(range.body.count, 1);
  });
});

function seedBulkPurchase(d, { purchaseId, deviceId, status = 'in_stock', branchId = 1 }) {
  d.prepare(`INSERT INTO devices (id, type, model, condition, status, purchase_cost, expected_price, warehouse_id, branch_id)
             VALUES (?, 'Apple', 'iPhone 13', 'used', ?, 5000, 8000, 1, ?)`).run(deviceId, status, branchId);
  d.prepare(`INSERT INTO purchases (id, device_id, supplier_id, total_cost, paid_now, payment_method, branch_id)
             VALUES (?, ?, 1, 5000, 2000, 'cash', ?)`).run(purchaseId, deviceId, branchId);
  d.prepare(`INSERT INTO safe_transactions (type, amount, category, payment_method, wallet_type, reference_type, reference_id, branch_id)
             VALUES ('purchase', 2000, 'توريد أجهزة', 'cash', 'cash', 'purchase', ?, ?)`).run(purchaseId, branchId);
  d.prepare(`INSERT INTO supplier_transactions (supplier_id, type, amount, balance_before, balance_after, reference_type, reference_id, branch_id)
             VALUES (1, 'purchase', 5000, 2000, 7000, 'purchase', ?, ?)`).run(purchaseId, branchId);
  d.prepare(`INSERT INTO supplier_transactions (supplier_id, type, amount, balance_before, balance_after, reference_type, reference_id, branch_id)
             VALUES (1, 'payment', 2000, 7000, 5000, 'purchase', ?, ?)`).run(purchaseId, branchId);
}

test('t-PARINV-6: bulk-purchase-reverse يعكس الكل ذرّيًا: جهاز/خزنة/دفتر مورد', async () => {
  await fresh(async ({ d, call }) => {
    seedBulkPurchase(d, { purchaseId: 10, deviceId: 10 });
    seedBulkPurchase(d, { purchaseId: 11, deviceId: 11 });
    const res = await call('bulk-purchase-reverse', 'POST', { purchase_ids: [10, 11, 10] });
    assert.strictEqual(res.status, 200, JSON.stringify(res.body));
    assert.deepStrictEqual(res.body, { success: true, reversed: 2 });
    assert.strictEqual(count(d, 'SELECT COUNT(*) n FROM purchases WHERE id IN (10, 11)'), 0);
    assert.strictEqual(count(d, 'SELECT COUNT(*) n FROM devices WHERE id IN (10, 11)'), 0);
    assert.strictEqual(count(d, "SELECT COUNT(*) n FROM safe_transactions WHERE reference_type = 'purchase'"), 0);
    assert.strictEqual(count(d, "SELECT COUNT(*) n FROM supplier_transactions WHERE reference_type = 'purchase'"), 0);
    // الدين المضاف لكل توريد 3000 اتعكس من الدفتر نفسه
    assert.strictEqual(supBal(d, 1), 5000 - 6000);
  });
});

test('t-PARINV-7: bulk-purchase-reverse حرّاس: فارغ/مفقود/مباع/مرتجع/فرع آخر/غير مدير — بلا عكس جزئي', async () => {
  await fresh(async ({ d, call, cashierSid }) => {
    seedBulkPurchase(d, { purchaseId: 10, deviceId: 10 });
    seedBulkPurchase(d, { purchaseId: 11, deviceId: 11, status: 'sold' });
    seedBulkPurchase(d, { purchaseId: 12, deviceId: 12, branchId: 2 });

    const cases = [
      [{ purchase_ids: [] }, 400],
      [{ purchase_ids: [99999] }, 400],
      [{ purchase_ids: [11] }, 400],
      [{ purchase_ids: [10, 11] }, 400], // صالح + مباع: الكل يترفض
      [{ purchase_ids: [12] }, 400],
    ];
    for (const [body, status] of cases) {
      const res = await call('bulk-purchase-reverse', 'POST', body);
      assert.strictEqual(res.status, status, JSON.stringify(res.body));
    }
    const nonAdmin = await call('bulk-purchase-reverse', 'POST', { purchase_ids: [10] }, cashierSid);
    assert.strictEqual(nonAdmin.status, 403, JSON.stringify(nonAdmin.body));
    assert.strictEqual(count(d, 'SELECT COUNT(*) n FROM purchases WHERE id IN (10, 11, 12)'), 3);
    assert.strictEqual(supBal(d, 1), 5000);
  });
});

test('t-PARINV-8: إلغاء فاتورة إكسسوار يعكس المخزون والحالة فقط، وتكراره/فرع آخر مرفوض', async () => {
  await fresh(async ({ d, call, viewerSid }) => {
    const created = await call('purchase-invoices', 'POST', {
      type: 'accessories', supplier_id: 1, paid_amount: 100, payment_method: 'cash',
      items: [{ accessory_id: 1, quantity: 4, unit_price: 90, warehouse_id: 2 }],
    });
    assert.strictEqual(created.status, 200, JSON.stringify(created.body));
    const id = created.body.invoice_id;
    assert.strictEqual(d.prepare('SELECT quantity FROM accessories WHERE id = 1').get().quantity, 24);
    const balBefore = supBal(d, 1);
    const safeBefore = count(d, 'SELECT COUNT(*) n FROM safe_transactions');

    const viewer = await call(`purchase-invoices/${id}/cancel`, 'PUT', {}, viewerSid);
    assert.strictEqual(viewer.status, 403, JSON.stringify(viewer.body));

    const res = await call(`purchase-invoices/${id}/cancel`, 'PUT', {});
    assert.strictEqual(res.status, 200, JSON.stringify(res.body));
    assert.deepStrictEqual(res.body, { success: true, message: 'تم إلغاء الفاتورة بنجاح' });
    assert.strictEqual(d.prepare('SELECT quantity FROM accessories WHERE id = 1').get().quantity, 20);
    assert.strictEqual(d.prepare('SELECT status FROM purchase_invoices WHERE id = ?').get(id).status, 'cancelled');
    const mv = d.prepare("SELECT * FROM accessory_movements WHERE type = 'cancel'").get();
    assert.strictEqual(mv.quantity, -4);
    assert.strictEqual(mv.quantity_before, 24);
    assert.strictEqual(mv.quantity_after, 20);
    assert.strictEqual(mv.reference_type, 'invoice_cancel');
    // الإلغاء لا يعكس مالًا كما الأصل — الحذف هو العكس الكامل
    assert.strictEqual(supBal(d, 1), balBefore);
    assert.strictEqual(count(d, 'SELECT COUNT(*) n FROM safe_transactions'), safeBefore);

    const again = await call(`purchase-invoices/${id}/cancel`, 'PUT', {});
    assert.strictEqual(again.status, 400, JSON.stringify(again.body));
    const missing = await call('purchase-invoices/99999/cancel', 'PUT', {});
    assert.strictEqual(missing.status, 404, JSON.stringify(missing.body));
    d.prepare(`INSERT INTO purchase_invoices (id, invoice_number, total_amount, status, branch_id)
               VALUES (900, 'OTHER-BRANCH', 100, 'completed', 2)`).run();
    const other = await call('purchase-invoices/900/cancel', 'PUT', {});
    assert.strictEqual(other.status, 404, JSON.stringify(other.body));
  });
});

test('t-PARINV-9: إلغاء فاتورة قطع صيانة يعكس كمية القطعة بحركة out', async () => {
  await fresh(async ({ d, call }) => {
    const created = await call('purchase-invoices', 'POST', {
      type: 'repair_parts', supplier_id: 1, paid_amount: 0, payment_method: 'deferred',
      items: [{ part_id: 1, quantity: 2, unit_price: 280, warehouse_id: 3 }],
    });
    assert.strictEqual(created.status, 200, JSON.stringify(created.body));
    assert.strictEqual(d.prepare('SELECT qty FROM repair_parts WHERE id = 1').get().qty, 7);
    const res = await call(`purchase-invoices/${created.body.invoice_id}/cancel`, 'PUT', {});
    assert.strictEqual(res.status, 200, JSON.stringify(res.body));
    assert.strictEqual(d.prepare('SELECT qty FROM repair_parts WHERE id = 1').get().qty, 5);
    const mv = d.prepare("SELECT * FROM repair_parts_movements WHERE reference_type = 'invoice_cancel'").get();
    assert.strictEqual(mv.type, 'out');
    assert.strictEqual(mv.qty, -2);
    assert.strictEqual(mv.part_id, 1);
  });
});

test('t-PARINV-10: تعديل فاتورة تسوية ⇒ 409 بلا أي حركة، وحذف حركتها بعدها يعمل', async () => {
  await fresh(async ({ d, call }) => {
    const created = await call('purchase-invoices', 'POST', {
      type: 'accessories', supplier_id: 1, paid_amount: 300, payment_method: 'cash',
      items: [{ accessory_id: 1, quantity: 2, unit_price: 90, warehouse_id: 2 }],
    });
    assert.strictEqual(created.status, 200, JSON.stringify(created.body));
    assert.strictEqual(created.body.settlementAmount, 120);
    assert.strictEqual(supBal(d, 1), 5000 + 180 - 300);
    const movement = d.prepare("SELECT id FROM accessory_movements WHERE type = 'purchase'").get();

    const edit = await call(`purchase-invoices/${created.body.invoice_id}`, 'PUT', {
      supplier_id: 1, paid_amount: 180, payment_method: 'cash',
      items: [{ accessory_id: 1, quantity: 2, unit_price: 90, warehouse_id: 2 }],
    });
    assert.strictEqual(edit.status, 409, JSON.stringify(edit.body));
    assert.strictEqual(edit.body.error,
      'المدفوع المسجّل على الفاتورة (180) مش مطابق لحركات الخزنة (300) — غالبًا حركة اتمسحت من الخزنة. راجعها قبل التعديل.');
    // لا فكّ تسوية ولا إعادة إنشاء حركة: الرصيد والمخزون والحركة كما هي
    assert.strictEqual(supBal(d, 1), 4880);
    assert.strictEqual(d.prepare('SELECT quantity FROM accessories WHERE id = 1').get().quantity, 22);
    assert.ok(d.prepare('SELECT id FROM accessory_movements WHERE id = ?').get(movement.id));

    const del = await call(`accessory-movements/${movement.id}`, 'DELETE');
    assert.strictEqual(del.status, 200, JSON.stringify(del.body));
    assert.strictEqual(d.prepare('SELECT quantity FROM accessories WHERE id = 1').get().quantity, 20);
  });
});

test('t-PARINV-11: تحويلات التقديم: مدة التحويلات + like_new + with_archived، والبائع على القرص كما هو', async () => {
  const renderer = path.join(__dirname, '..', 'src', 'renderer');
  const read = (rel) => fs.readFileSync(path.join(renderer, rel), 'utf8');

  const transfersHtml = read('transfers.html');
  assert.ok(!transfersHtml.includes('twRepRangeBox'), 'ملف البائع لا يُعدَّل على القرص');
  const servedHtml = fixVendorRuntime(transfersHtml, '/transfers.html');
  for (const needle of ['data-m="range"', 'مدة (من يوم ليوم)', 'id="twRepFrom"', 'id="twRepTo"', 'twRepLoadRange()']) {
    assert.ok(servedHtml.includes(needle), `transfers.html المقدَّم ينقصه ${needle}`);
  }

  const transfersJs = read('transfers.js');
  assert.ok(!transfersJs.includes('twRepLoadRange'));
  const servedJs = fixVendorRuntime(transfersJs, '/transfers.js');
  for (const needle of ['function twRepLoadRange()', "m === 'range'", 'twRepRangeBox',
    'transfers-daily-report?from=', 'تاريخ البداية لازم يكون قبل تاريخ النهاية']) {
    assert.ok(servedJs.includes(needle), `transfers.js المقدَّم ينقصه ${needle}`);
  }
  // التركيب النحوي للملف المقدَّم كاملًا
  assert.doesNotThrow(() => new Function(servedJs));

  const inventoryHtml = read('inventory.html');
  assert.ok(!inventoryHtml.includes("'like_new'"));
  const servedInv = fixVendorRuntime(inventoryHtml, '/inventory.html');
  assert.ok(servedInv.includes("s === 'like_new' || s === 'like new' || s === 'كالجديد'"));

  const adapter = read('js/item-purchases-adapter.js');
  assert.ok(!adapter.includes('with_archived'));
  const servedAdapter = fixVendorRuntime(adapter, '/js/item-purchases-adapter.js');
  assert.ok(servedAdapter.includes("itemsList: 'repair-parts?all=true&with_archived=1'"));

  await fresh(async ({ call }) => {
    const res = await call('repair-parts?all=true&with_archived=1');
    assert.strictEqual(res.status, 200, JSON.stringify(res.body).slice(0, 200));
    const rows = Array.isArray(res.body) ? res.body : (res.body.parts || res.body.data || []);
    assert.ok(rows.some((r) => r.id === 2 && Number(r.is_active) === 0),
      'القطعة المؤرشفة تظهر في كتالوج تعديل الفاتورة');
    const range = await call('transfers-daily-report?from=2026-12-01&to=2026-12-31');
    assert.strictEqual(range.status, 200, JSON.stringify(range.body).slice(0, 200));
  });
});

test('t-PARINV-12: المسارات الخمسة مسجّلة ومصنّفة صلاحيًا ولا تردّ 501', async () => {
  assert.ok(ROUTES['transfers-report']);
  assert.ok(ROUTES_METHOD['POST pos-purchase']);
  assert.ok(ROUTES_METHOD['POST bulk-purchase-reverse']);
  assert.ok(ROUTES_METHOD['POST money-transfer']);
  assert.ok(DYNAMIC.some((x) => x.key === 'purchase-invoices/cancel' && x.method === 'PUT'));
  for (const [route, method] of [
    ['pos-purchase', 'POST'], ['bulk-purchase-reverse', 'POST'],
    ['money-transfer', 'POST'], ['transfers-report', 'GET'],
    ['purchase-invoices/7/cancel', 'PUT'],
  ]) {
    assert.ok(isRegistered(route, method), `${method} ${route} غير مسجّل`);
    assert.notStrictEqual(authz.resourceFor(route, method).resource, 'unknown',
      `${method} ${route} بلا تصنيف صلاحية`);
  }
  assert.deepStrictEqual(
    [authz.resourceFor('pos-purchase', 'POST').resource, authz.resourceFor('pos-purchase', 'POST').action],
    ['purchases', 'write']);
  assert.deepStrictEqual(
    [authz.resourceFor('bulk-purchase-reverse', 'POST').resource, authz.resourceFor('bulk-purchase-reverse', 'POST').action],
    ['purchases', 'delete']);
  assert.strictEqual(authz.resourceFor('money-transfer', 'POST').resource, 'cash_ledger');
  assert.strictEqual(authz.resourceFor('transfers-report', 'GET').resource, 'transfers');

  await fresh(async ({ call }) => {
    for (const [route, method, body] of [
      ['pos-purchase', 'POST', {}], ['bulk-purchase-reverse', 'POST', {}],
      ['money-transfer', 'POST', {}], ['transfers-report', 'GET', null],
      ['purchase-invoices/7/cancel', 'PUT', {}],
    ]) {
      const res = await call(route, method, body, null);
      assert.notStrictEqual(res.status, 501, `${method} ${route} ردّ 501`);
      assert.strictEqual(res.status, 401, `${method} ${route}: ${JSON.stringify(res.body)}`);
    }
  });
});
