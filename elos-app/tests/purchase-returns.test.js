'use strict';

/**
 * مرتجع التوريد — `POST /accessory-purchase-return` و`POST /repair-parts-purchase-return`.
 *
 * المرجع: `D:\elos-full\db.js:12080` (بشكليه) و`:12446`.
 *
 * ما تحرسه هذه المجموعة — وهو **المال** لا الشكل:
 *   · **آجل المصدر أولًا**: مرتجع على توريدة آجلة بالكامل يخصم من حساب المورد
 *     ولا يدخل الخزنة قرشًا. هذا هو العيب الذي وُلد منه `supplier-return.js`.
 *   · **المدفوع وحده يُسترد**: توريدة مدفوعة ⇒ استرداد نقدي = قيد «مرتجع»
 *     + قيد «قبض» (صافي صفر على المخزَّن) + إيداع في الخزنة بنفس القيمة.
 *   · **المخزون والحركة**: الكمية تنقص، وتُكتب حركة `return` بكمية سالبة
 *     ومرجع المصدر الصحيح.
 *   · **حارس المتبقي**: لا يمكن إرجاع نفس الكمية مرتين (دين المورد يتخصم مرتين).
 *   · **حارس الفواتير المعلّقة**: 409 برمز `qty_reserved_by_hold`.
 *   · **الشكل القديم** (`movement_id`) يبقى على منطق الأصل: خصم من رصيد
 *     المورد الإجمالي، لا من آجل الحركة.
 */

const test = require('node:test');
const assert = require('node:assert');

const { AppDatabase } = require('../src/db');
const { SliceBackend } = require('../src/backend/slice');
const { DeviceBackend } = require('../src/backend/devices');
const { PurchaseReturnBackend } = require('../src/backend/purchase-returns');
const { createViews } = require('../src/main/db-views');
const { createAuth } = require('../src/main/auth');
const { createElosDb } = require('../src/main/elos-db');
const { tempDir, dbPaths, cleanup } = require('./helpers');

async function fresh(fn) {
  const dir = tempDir('elos-pret-');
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
  const purchaseReturns = new PurchaseReturnBackend({ db: app });
  const auth = createAuth({ app });
  auth.provision();
  auth.createUser({ username: 'owner', password: 'owner-1234', role: 'admin' });

  // مورد برصيد صفر: الدين ينشأ من التوريدات نفسها (كل حركة شراء تضيف آجلها).
  // بذره برصيد جاهز كان يجعل الرصيد لا يطابق مجموع التوريدات، فتصير الأرقام
  // المُتحقَّق منها أرقامًا مخترَعة لا نتيجة حساب.
  const supplierId = Number(d.prepare("INSERT INTO suppliers (name, balance, branch_id) VALUES ('مورد النور', 0, 1)").run().lastInsertRowid);

  // إكسسوار بكمية 10 — التكلفة 100 والسعر 250 (المرتجع يقيس على unit_price للحركة).
  const accId = Number(d.prepare(`INSERT INTO accessories (name, purchase_price, sale_price, quantity, branch_id)
                                  VALUES ('جراب شفاف', 100, 250, 10, 1)`).run().lastInsertRowid);

  // قطعة صيانة بكمية 10 وتكلفة 500.
  const partId = Number(d.prepare(`INSERT INTO repair_parts (name, unit_cost, qty, sell_price, branch_id)
                                   VALUES ('شاشة A54', 500, 10, 800, 1)`).run().lastInsertRowid);

  const ctx = { app, slice, devices, views, purchaseReturns, auth };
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

  /** حركة شراء إكسسوار — `paidMethod` يحدد الآجل/المدفوع في الشكل الجديد. */
  const purchaseMovement = ({ qty = 10, unit = 250, paid = 0, method = 'deferred' } = {}) => {
    const id = Number(d.prepare(`
      INSERT INTO accessory_movements (accessory_id, type, quantity, quantity_before, quantity_after,
        unit_price, total_price, paid_amount, payment_method, supplier_id, branch_id)
      VALUES (?, 'purchase', ?, 0, ?, ?, ?, ?, ?, ?, 1)
    `).run(accId, qty, qty, unit, qty * unit, paid, method, supplierId).lastInsertRowid);
    // الدين ينشأ بالتوريد — نفس ما يفعله مسار الشراء الحقيقي
    const unpaid = (method === 'deferred' ? qty * unit : qty * unit - paid);
    d.prepare('UPDATE suppliers SET balance = balance + ? WHERE id = ?').run(unpaid, supplierId);
    return id;
  };

  /** حركة شراء قطعة صيانة — الإجمالي/المدفوع من دفتر المورد. */
  const partMovement = ({ qty = 10, unit = 500, paid = 0 } = {}) => {
    const id = Number(d.prepare(`
      INSERT INTO repair_parts_movements (part_id, type, qty, unit_cost, reference_type, supplier_id, branch_id)
      VALUES (?, 'in', ?, ?, 'purchase', ?, 1)
    `).run(partId, qty, unit, supplierId).lastInsertRowid);
    d.prepare(`INSERT INTO supplier_transactions (supplier_id, type, amount, reference_type, reference_id, branch_id)
               VALUES (?, 'purchase', ?, 'repair_parts_purchase', ?, 1)`).run(supplierId, qty * unit, id);
    if (paid > 0) {
      d.prepare(`INSERT INTO supplier_transactions (supplier_id, type, amount, reference_type, reference_id, branch_id)
                 VALUES (?, 'payment', ?, 'repair_parts_purchase', ?, 1)`).run(supplierId, -paid, id);
    }
    d.prepare('UPDATE suppliers SET balance = balance + ? WHERE id = ?').run(qty * unit - paid, supplierId);
    return id;
  };

  const supplierBalance = () => Number(d.prepare('SELECT balance FROM suppliers WHERE id = ?').get(supplierId).balance);
  const accQty = () => Number(d.prepare('SELECT quantity FROM accessories WHERE id = ?').get(accId).quantity);
  const partQty = () => Number(d.prepare('SELECT qty FROM repair_parts WHERE id = ?').get(partId).qty);
  const safeTotal = () => Number(d.prepare("SELECT COALESCE(SUM(amount),0) AS t FROM safe_transactions WHERE type = 'deposit'").get().t);

  try {
    return await fn({
      app, d, call, sid, supplierId, accId, partId,
      purchaseMovement, partMovement, supplierBalance, accQty, partQty, safeTotal,
    });
  } finally {
    app.close();
    cleanup(dir);
  }
}

test('t-PR-1: توريدة آجلة بالكامل ⇒ خصم من حساب المورد، ولا قرش في الخزنة', async () => {
  await fresh(async ({ d, call, supplierId, purchaseMovement, supplierBalance, accQty, safeTotal }) => {
    const mv = purchaseMovement({ qty: 10, unit: 250, paid: 0, method: 'deferred' });
    const before = accQty();

    const res = await call('accessory-purchase-return', 'POST', {
      type: 'quick', purchase_id: mv, supplier_id: supplierId,
      items: [{ accessory_id: d.prepare('SELECT accessory_id AS a FROM accessory_movements WHERE id = ?').get(mv).a, quantity: 4, unit_price: 250, refund_amount: 1000 }],
      reason: 'بضاعة معيبة',
    });
    assert.strictEqual(res.status, 200, JSON.stringify(res.body));
    assert.strictEqual(res.body.success, true);
    assert.strictEqual(res.body.supplierBalanceUpdate, true);
    assert.strictEqual(res.body.supplierDebtOffset, 1000); // خصم آجل كامل
    assert.strictEqual(res.body.walletRefund, 0);          // لا استرداد نقدي

    assert.strictEqual(accQty(), before - 4);
    assert.strictEqual(supplierBalance(), 1500); // 2500 آجل التوريدة − 1000 مرتجع
    assert.strictEqual(safeTotal(), 0, 'الآجل لا يدخل الخزنة');

    const ret = d.prepare("SELECT * FROM accessory_movements WHERE type = 'return' AND reference_id = ?").get(mv);
    assert.ok(ret);
    assert.strictEqual(ret.quantity, -4);
    assert.strictEqual(ret.reference_type, 'quick_return');
    assert.strictEqual(ret.total_price, 1000);
  });
});

test('t-PR-2: توريدة مدفوعة ⇒ قيد مرتجع + قبض + إيداع بنفس القيمة', async () => {
  await fresh(async ({ d, call, supplierId, purchaseMovement, supplierBalance, safeTotal }) => {
    // توريدة مدفوعة بالكامل: 4 × 250 = 1000، فلا آجل عليها
    const mv = purchaseMovement({ qty: 4, unit: 250, paid: 1000, method: 'cash' });

    const res = await call('accessory-purchase-return', 'POST', {
      type: 'quick', purchase_id: mv, supplier_id: supplierId,
      items: [{ accessory_id: d.prepare('SELECT accessory_id AS a FROM accessory_movements WHERE id = ?').get(mv).a, quantity: 4, unit_price: 250, refund_amount: 1000 }],
      settlement_option: 'refund_cash', reason: 'إرجاع',
    });
    assert.strictEqual(res.status, 200, JSON.stringify(res.body));
    assert.strictEqual(res.body.walletRefund, 1000);
    assert.strictEqual(res.body.supplierDebtOffset, 0);

    // صافي الرصيد صفر: مرتجع 1000 ثم قبض 1000
    assert.strictEqual(supplierBalance(), 0);
    const ledger = d.prepare("SELECT type, amount FROM supplier_transactions WHERE reference_id = ? AND reference_type = 'quick_return' ORDER BY id").all(mv);
    assert.deepStrictEqual(ledger.map((r) => r.type), ['return', 'receipt']);
    assert.deepStrictEqual(ledger.map((r) => r.amount), [1000, 1000]);

    const safe = d.prepare("SELECT * FROM safe_transactions WHERE reference_type = 'quick_return' AND reference_id = ?").get(mv);
    assert.ok(safe, 'الإيداع مطلوب');
    assert.strictEqual(safe.type, 'deposit');
    assert.strictEqual(safe.amount, 1000);
    assert.strictEqual(safeTotal(), 1000);
  });
});

test('t-PR-3: إرجاع أكبر من المتبقي ⇒ 400 ولا كتابة', async () => {
  await fresh(async ({ d, call, supplierId, purchaseMovement, accQty }) => {
    const mv = purchaseMovement({ qty: 10, unit: 250 });
    const acc = d.prepare('SELECT accessory_id AS a FROM accessory_movements WHERE id = ?').get(mv).a;

    const first = await call('accessory-purchase-return', 'POST', {
      type: 'quick', purchase_id: mv, supplier_id: supplierId,
      items: [{ accessory_id: acc, quantity: 4, unit_price: 250, refund_amount: 1000 }],
    });
    assert.strictEqual(first.status, 200, JSON.stringify(first.body));
    const afterFirst = accQty();

    const second = await call('accessory-purchase-return', 'POST', {
      type: 'quick', purchase_id: mv, supplier_id: supplierId,
      items: [{ accessory_id: acc, quantity: 8, unit_price: 250, refund_amount: 2000 }],
    });
    assert.strictEqual(second.status, 400);
    assert.match(second.body.error, /المتبقي غير المرتجع/);
    assert.strictEqual(accQty(), afterFirst, 'الرفض لا يخصم مخزونًا');
  });
});

test('t-PR-4: صنف محجوز لفاتورة معلّقة ⇒ 409 برمز qty_reserved_by_hold', async () => {
  await fresh(async ({ d, call, supplierId, purchaseMovement, accId, accQty }) => {
    const mv = purchaseMovement({ qty: 10, unit: 250 });
    d.prepare(`INSERT INTO held_invoices (id, branch_id, kind, number, status, qr_token)
               VALUES (1, 1, 'sale', 'HLD-9', 'open', 'tok-9')`).run();
    d.prepare(`INSERT INTO held_invoice_items (held_invoice_id, line_no, kind, item_id, label, qty, base_price, unit_price, reserved)
               VALUES (1, 1, 'accessory', ?, 'جراب شفاف', 8, 250, 250, 1)`).run(accId);

    const res = await call('accessory-purchase-return', 'POST', {
      type: 'quick', purchase_id: mv, supplier_id: supplierId,
      items: [{ accessory_id: accId, quantity: 4, unit_price: 250, refund_amount: 1000 }],
    });
    assert.strictEqual(res.status, 409, JSON.stringify(res.body));
    assert.strictEqual(res.body.details.error_code, 'qty_reserved_by_hold');
    assert.strictEqual(accQty(), 10, 'الحارس يمنع قبل أي خصم');
  });
});

test('t-PR-5: بلا أصناف ⇒ 400', async () => {
  await fresh(async ({ call }) => {
    const res = await call('accessory-purchase-return', 'POST', { type: 'quick', purchase_id: 1, items: [] });
    assert.strictEqual(res.status, 400);
    assert.match(res.body.error, /صنف واحد على الأقل/);
  });
});

test('t-PR-6: الشكل القديم (movement_id) — مرتجع كامل يقفل الحركة ويخصم الرصيد', async () => {
  await fresh(async ({ d, call, supplierId, purchaseMovement, supplierBalance, accQty }) => {
    const mv = purchaseMovement({ qty: 10, unit: 250, paid: 0, method: 'deferred' });
    const before = accQty();

    const res = await call('accessory-purchase-return', 'POST', {
      movement_id: mv, quantity: 10, reason: 'إرجاع كامل', refund_amount: 2500,
    });
    assert.strictEqual(res.status, 200, JSON.stringify(res.body));
    assert.strictEqual(res.body.success, true);
    assert.strictEqual(res.body.settlementRefund, 0); // المرتجع = الرصيد ⇒ لا تسوية

    assert.strictEqual(accQty(), before - 10);
    // منطق الأصل: خصم كامل قيمة المرتجع من رصيد المورد (2500 − 2500 = 0)
    assert.strictEqual(supplierBalance(), 0);

    const original = d.prepare('SELECT status, return_reason, refund_amount FROM accessory_movements WHERE id = ?').get(mv);
    assert.strictEqual(original.status, 'returned');
    assert.strictEqual(original.return_reason, 'إرجاع كامل');
    assert.strictEqual(original.refund_amount, 2500);

    const ret = d.prepare("SELECT * FROM accessory_movements WHERE type = 'return' AND reference_id = ?").get(mv);
    assert.strictEqual(ret.reference_type, 'purchase_return');
    assert.strictEqual(ret.quantity, -10);
  });
});

test('t-PR-7: الشكل القديم — حركة غير موجودة 404، وكمية أكبر من المشتراة 400', async () => {
  await fresh(async ({ call, purchaseMovement }) => {
    const missing = await call('accessory-purchase-return', 'POST', { movement_id: 99999, quantity: 1 });
    assert.strictEqual(missing.status, 404);

    const mv = purchaseMovement({ qty: 10, unit: 250 });
    const tooMany = await call('accessory-purchase-return', 'POST', { movement_id: mv, quantity: 11 });
    assert.strictEqual(tooMany.status, 400);
    assert.match(tooMany.body.error, /أكبر من الكمية المشتراة/);
  });
});

test('t-PR-8: قطع صيانة — مرتجع كامل يعلّم الحركة returned ويخصم الآجل', async () => {
  await fresh(async ({ d, call, supplierId, partId, partMovement, supplierBalance, partQty }) => {
    const mv = partMovement({ qty: 10, unit: 500, paid: 0 });
    const before = partQty();

    const res = await call('repair-parts-purchase-return', 'POST', {
      reference_type: 'quick', reference_id: mv, supplier_id: supplierId,
      items: [{ part_id: partId, quantity: 10, unit_cost: 500, refund_amount: 5000 }],
      reason: 'قطع غير مطابقة',
    });
    assert.strictEqual(res.status, 200, JSON.stringify(res.body));
    assert.strictEqual(res.body.success, true);
    assert.strictEqual(res.body.supplierDebtOffset, 5000);
    assert.strictEqual(res.body.walletRefund, 0);

    assert.strictEqual(partQty(), before - 10);
    assert.strictEqual(supplierBalance(), 0);

    const move = d.prepare("SELECT * FROM repair_parts_movements WHERE reference_id = ? AND type = 'out'").get(mv);
    assert.ok(move);
    assert.strictEqual(move.qty, -10);
    assert.strictEqual(move.reference_type, 'quick_return');
    assert.match(move.note, /قطع غير مطابقة/);

    assert.strictEqual(d.prepare('SELECT status FROM repair_parts_movements WHERE id = ?').get(mv).status, 'returned');
  });
});

test('t-PR-9: قطع صيانة — المرتجع الجزئي لا يقفل الحركة، والثاني يُكملها', async () => {
  await fresh(async ({ d, call, supplierId, partId, partMovement, partQty }) => {
    const mv = partMovement({ qty: 10, unit: 500, paid: 0 });
    const before = partQty();

    const first = await call('repair-parts-purchase-return', 'POST', {
      reference_type: 'quick', reference_id: mv, supplier_id: supplierId,
      items: [{ part_id: partId, quantity: 4, unit_cost: 500, refund_amount: 2000 }],
    });
    assert.strictEqual(first.status, 200, JSON.stringify(first.body));
    assert.strictEqual(d.prepare('SELECT status FROM repair_parts_movements WHERE id = ?').get(mv).status, 'completed');

    const second = await call('repair-parts-purchase-return', 'POST', {
      reference_type: 'quick', reference_id: mv, supplier_id: supplierId,
      items: [{ part_id: partId, quantity: 6, unit_cost: 500, refund_amount: 3000 }],
    });
    assert.strictEqual(second.status, 200, JSON.stringify(second.body));
    assert.strictEqual(d.prepare('SELECT status FROM repair_parts_movements WHERE id = ?').get(mv).status, 'returned');
    assert.strictEqual(partQty(), before - 10);
  });
});

test('t-PR-10: قطع صيانة بلا مورد + refund_to_wallet ⇒ إيداع بكامل المبلغ', async () => {
  await fresh(async ({ d, call, partId, partMovement, safeTotal }) => {
    const mv = partMovement({ qty: 4, unit: 500, paid: 0 });
    // نلغي ارتباط المورد في الحركة لتصير توريدًا نقديًا بلا طرف
    d.prepare('UPDATE repair_parts_movements SET supplier_id = NULL WHERE id = ?').run(mv);

    const res = await call('repair-parts-purchase-return', 'POST', {
      reference_type: 'quick', reference_id: mv,
      items: [{ part_id: partId, quantity: 4, unit_cost: 500, refund_amount: 2000 }],
      refund_to_wallet: true, wallet_type: 'cash',
    });
    assert.strictEqual(res.status, 200, JSON.stringify(res.body));
    assert.strictEqual(res.body.walletRefund, 2000);
    assert.strictEqual(res.body.supplierBalanceUpdate, false);
    assert.strictEqual(safeTotal(), 2000);

    const safe = d.prepare("SELECT * FROM safe_transactions WHERE reference_type = 'quick_return' AND reference_id = ?").get(mv);
    assert.strictEqual(safe.category, 'مرتجع مشتريات قطع صيانة');
  });
});

test('t-PR-11: قطعة محجوزة لفاتورة معلّقة ⇒ 409', async () => {
  await fresh(async ({ d, call, supplierId, partId, partMovement, partQty }) => {
    const mv = partMovement({ qty: 10, unit: 500 });
    d.prepare(`INSERT INTO held_invoices (id, branch_id, kind, number, status, qr_token)
               VALUES (2, 1, 'sale', 'HLD-10', 'open', 'tok-10')`).run();
    d.prepare(`INSERT INTO held_invoice_items (held_invoice_id, line_no, kind, item_id, label, qty, base_price, unit_price, reserved)
               VALUES (2, 1, 'repair_part', ?, 'شاشة A54', 9, 500, 500, 1)`).run(partId);

    const res = await call('repair-parts-purchase-return', 'POST', {
      reference_type: 'quick', reference_id: mv, supplier_id: supplierId,
      items: [{ part_id: partId, quantity: 4, unit_cost: 500, refund_amount: 2000 }],
    });
    assert.strictEqual(res.status, 409, JSON.stringify(res.body));
    assert.strictEqual(res.body.error_code, 'qty_reserved_by_hold'); // {error,error_code,details} كما الأصل
    assert.strictEqual(partQty(), 10);
  });
});

test('t-PR-13: الشكل القديم — keep_credit يبلّغ settlementRefund ولا يدفع نقدًا', async () => {
  await fresh(async ({ d, call, supplierId, purchaseMovement, supplierBalance, safeTotal }) => {
    const mv = purchaseMovement({ qty: 10, unit: 250, paid: 0, method: 'deferred' });
    // رصيد المورد أقل من قيمة المرتجع ⇒ الأصل يحسب فرقًا «قابلًا للتسوية»
    d.prepare('UPDATE suppliers SET balance = 1000 WHERE id = ?').run(supplierId);

    const res = await call('accessory-purchase-return', 'POST', {
      movement_id: mv, quantity: 10, reason: 'إرجاع', settlement_option: 'keep_credit',
    });
    assert.strictEqual(res.status, 200, JSON.stringify(res.body));
    // 🔒 دلالة الأصل (db.js:12139): الفرق يُبلَّغ في الردّ **حتى** مع keep_credit،
    //    لكنه لا يخرج من الخزنة — الرصيد يصير دائنًا (سالب) ولا قيد إيداع.
    assert.strictEqual(res.body.settlementRefund, 1500);
    assert.strictEqual(res.body.settlementOption, 'keep_credit');
    assert.strictEqual(supplierBalance(), 1000 - 2500);
    assert.strictEqual(safeTotal(), 0, 'keep_credit لا يدفع نقدًا مهما بلغ الفرق');
  });
});

test('t-PR-12: بلا جلسة ⇒ 401 على المسارين', async () => {
  await fresh(async ({ call }) => {
    const a = await call('accessory-purchase-return', 'POST', { type: 'quick', purchase_id: 1, items: [] }, null);
    assert.strictEqual(a.status, 401);
    const b = await call('repair-parts-purchase-return', 'POST', { reference_id: 1, items: [] }, null);
    assert.strictEqual(b.status, 401);
  });
});
