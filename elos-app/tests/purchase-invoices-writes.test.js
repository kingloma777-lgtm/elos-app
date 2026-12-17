'use strict';

/**
 * 🧾 كتابات التوريد الناقصة — تلف إكسسوار · تعديل جهاز عام ·
 * فواتير توريد إكسسوارات/قطع (إنشاء/تعديل/حذف) · حذف توريد جهاز.
 *
 *   POST   accessories/:id/damage     db.js:5501
 *   POST   update-device              db.js:10977
 *   POST   purchase-invoices          db.js:31338
 *   PUT    purchase-invoices/:id      db.js:31357
 *   DELETE purchase-invoices/:id      db.js:31466
 *   DELETE purchases/:id              db.js:11738
 *
 * ما تحرسه: مخزون لا يسلب ولا ينزل تحت المحجوز لفاتورة معلّقة، مال
 * الخزنة ودفتر المورد متطابقان مع المخزّن، باقي بلا مورد لا يتبخر،
 * تسوية فوق رصيد المورد مرفوضة، عزل الفروع (404 لا تسريب)، التعديل/
 * الحذف للمدير وممنوعان على مرتجع/متصرف، ولا كتابة جزئية عند الرفض.
 */

const test = require('node:test');
const assert = require('node:assert');

const { AppDatabase } = require('../src/db');
const { SliceBackend } = require('../src/backend/slice');
const { DeviceBackend } = require('../src/backend/devices');
const { AccessoryBackend } = require('../src/backend/accessories');
const { PurchasesBackend } = require('../src/backend/purchases');
const { createViews } = require('../src/main/db-views');
const { createAuth } = require('../src/main/auth');
const { createElosDb } = require('../src/main/elos-db');
const { tempDir, dbPaths, cleanup } = require('./helpers');

async function fresh(fn) {
  const dir = tempDir('elos-pinv-');
  const { dbPath, metaPath } = dbPaths(dir);
  const app = new AppDatabase({ dbPath, metaPath });
  app.open();
  const d = app.db;

  d.prepare("INSERT INTO branches (id, code, name, is_hq, is_active) VALUES (1,'HQ','الرئيسية',1,1)").run();
  d.prepare("INSERT INTO branches (id, code, name, is_hq, is_active) VALUES (2,'B2','فرع تاني',0,1)").run();
  d.prepare('UPDATE sync_control SET branch_id = 1 WHERE id = 1').run();
  d.prepare("INSERT INTO settings (branch_id, key, value, category) VALUES (0,'currency','EGP','general')").run();
  d.prepare("INSERT INTO settings (branch_id, key, value, category) VALUES (0,'decimal_places','2','general')").run();
  d.prepare("INSERT INTO payment_wallets (id, name, type, is_default, is_active, branch_id) VALUES (1,'كاش','cash',1,1,1)").run();
  d.prepare("INSERT INTO payment_wallets (id, name, type, is_default, is_active, branch_id) VALUES (2,'محفظة','mobile_wallet',1,1,1)").run();
  d.prepare("INSERT INTO payment_wallets (id, name, type, is_default, is_active, branch_id) VALUES (3,'محفظة فرع تاني','mobile_wallet',1,1,2)").run();
  d.prepare("INSERT INTO safe_transactions (type, amount, category, description, payment_method, wallet_type, branch_id) VALUES ('deposit',1000000,'رصيد افتتاحي','رصيد افتتاحي','cash','cash',1)").run();
  d.prepare("INSERT INTO suppliers (id, name, phone, balance, branch_id) VALUES (1,'مورد أ','01000000001',0,1)").run();
  d.prepare("INSERT INTO suppliers (id, name, phone, balance, branch_id) VALUES (2,'مورد ب','01000000002',10000,1)").run();
  d.prepare("INSERT INTO suppliers (id, name, phone, balance, branch_id) VALUES (3,'مورد فرع تاني','01000000003',5000,2)").run();
  d.prepare("INSERT INTO warehouses (id, name, type, is_active, branch_id) VALUES (50,'مخزن إكسسوارات','accessories',1,1)").run();
  d.prepare("INSERT INTO warehouses (id, name, type, is_active, branch_id) VALUES (51,'مخزن قطع','repair_parts',1,1)").run();
  d.prepare("INSERT INTO warehouses (id, name, type, is_active, branch_id) VALUES (52,'مخزن فرع تاني','accessories',1,2)").run();

  d.prepare(`INSERT INTO accessories (id, name, purchase_price, sale_price, sell_price, wholesale_price, quantity, warehouse_id, is_active, branch_id)
             VALUES (1,'شاحن',100,150,150,120,20,50,1,1)`).run();
  d.prepare(`INSERT INTO accessories (id, name, purchase_price, sale_price, sell_price, quantity, warehouse_id, is_active, branch_id)
             VALUES (2,'جراب',50,0,0,5,50,1,1)`).run();
  d.prepare(`INSERT INTO accessories (id, name, purchase_price, sale_price, sell_price, quantity, is_active, branch_id)
             VALUES (3,'شاحن فرع تاني',100,150,150,10,1,2)`).run();
  d.prepare(`INSERT INTO accessories (id, name, purchase_price, quantity, is_active, branch_id)
             VALUES (4,'محذوف',10,7,0,1)`).run();
  d.prepare(`INSERT INTO accessory_movements (id, accessory_id, type, quantity, quantity_before, quantity_after, unit_price, total_price, reference_type, branch_id)
             VALUES (1,1,'purchase',20,0,20,100,2000,'quick',1)`).run();
  d.prepare(`INSERT INTO repair_parts (id, name, unit_cost, sell_price, qty, warehouse_id, is_active, branch_id)
             VALUES (1,'شاشة',200,300,10,51,1,1)`).run();
  d.prepare(`INSERT INTO repair_parts_movements (id, part_id, type, qty, unit_cost, reference_type, branch_id)
             VALUES (1,1,'in',10,200,'quick',1)`).run();

  const dev = d.prepare(`INSERT INTO devices
    (id, type, model, storage, condition, status, imei1, purchase_cost, expected_price, short_code, branch_id)
    VALUES (?, ?, ?, '128', 'used', ?, ?, ?, ?, ?, ?)`);
  dev.run(11, 'Apple', 'iPhone 13', 'in_stock', '111111111111111', 9000, 12000, '000005', 1);
  dev.run(12, 'Apple', 'iPhone 12', 'sold', '222222222222222', 8000, 11000, '000007', 1);
  dev.run(13, 'Samsung', 'A54', 'archived', '333333333333333', 5000, 7000, null, 1);
  dev.run(14, 'Apple', 'iPhone 11', 'in_stock', '444444444444444', 6000, 8000, null, 2);
  dev.run(16, 'Apple', 'iPhone X', 'archived', '111111111111111', 4000, 6000, null, 1);

  const slice = new SliceBackend({ db: app });
  slice.provision();
  const views = createViews({ app });
  const ctx = {
    app, slice, views,
    devices: new DeviceBackend({ db: app }),
    accessories: new AccessoryBackend({ db: app, views }),
    purchases: new PurchasesBackend({ db: app, views }),
    auth: createAuth({ app }),
  };
  ctx.auth.provision();
  ctx.auth.createUser({ username: 'owner', password: 'owner-1234', role: 'admin' });
  ctx.auth.createUser({ username: 'cashier1', password: 'cashier-1234', role: 'cashier', branchId: 1 });
  const sid = ctx.auth.login({ username: 'owner', password: 'owner-1234' }).sessionId;
  const cashierSid = ctx.auth.login({ username: 'cashier1', password: 'cashier-1234' }).sessionId;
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
    return await fn({ app, d, call, sid, cashierSid });
  } finally {
    app.close();
    cleanup(dir);
  }
}

const accQty = (d, id) => d.prepare('SELECT quantity FROM accessories WHERE id = ?').get(id).quantity;
const supBal = (d, id) => d.prepare('SELECT balance FROM suppliers WHERE id = ?').get(id).balance;
const count = (d, sql, ...a) => d.prepare(sql).get(...a).n;

// ── تلف إكسسوار ────────────────────────────────────────────────────

test('t-PINV-1: تلف إكسسوار ⇒ خصم + حركة + هالك بالتكلفة، بلا خزنة', async () => {
  await fresh(async ({ d, call }) => {
    const safeBefore = count(d, 'SELECT COUNT(*) n FROM safe_transactions');
    const res = await call('accessories/1/damage', 'POST', { qty: 3, reason: 'كسر في الشحن' });
    assert.strictEqual(res.status, 200, JSON.stringify(res.body));
    assert.deepStrictEqual(
      { ok: res.body.ok, loss: res.body.loss, remaining: res.body.remaining },
      { ok: true, loss: 300, remaining: 17 });
    assert.strictEqual(accQty(d, 1), 17);
    const mv = d.prepare("SELECT * FROM accessory_movements WHERE type = 'damaged'").get();
    assert.ok(mv);
    assert.strictEqual(mv.quantity, 3);
    assert.strictEqual(mv.quantity_before, 20);
    assert.strictEqual(mv.quantity_after, 17);
    assert.strictEqual(mv.branch_id, 1);
    const dmg = d.prepare("SELECT * FROM damaged_items WHERE item_type = 'accessory'").get();
    assert.strictEqual(dmg.qty, 3);
    assert.strictEqual(dmg.total_loss, 300);
    assert.strictEqual(dmg.reason, 'كسر في الشحن');
    assert.strictEqual(count(d, 'SELECT COUNT(*) n FROM safe_transactions'), safeBefore);
  });
});

test('t-PINV-2: تلف مرفوض: كمية صفر/كسر/أكبر من المتاح/فرع تاني/محذوف — بلا كتابة', async () => {
  await fresh(async ({ d, call }) => {
    for (const [route, body, want] of [
      ['accessories/1/damage', { qty: 0 }, 400],
      ['accessories/1/damage', { qty: 1.5 }, 400],
      ['accessories/1/damage', { qty: -2 }, 400],
      ['accessories/1/damage', { qty: 21 }, 400],
      ['accessories/3/damage', { qty: 1 }, 404],
      ['accessories/4/damage', { qty: 1 }, 404],
      ['accessories/99/damage', { qty: 1 }, 404],
    ]) {
      const res = await call(route, 'POST', body);
      assert.strictEqual(res.status, want, `${route} ${JSON.stringify(body)} ⇒ ${JSON.stringify(res.body)}`);
    }
    assert.strictEqual(accQty(d, 1), 20);
    assert.strictEqual(count(d, 'SELECT COUNT(*) n FROM damaged_items'), 0);
  });
});

test('t-PINV-3: تلف ينزل تحت المحجوز لفاتورة معلّقة ⇒ 409 qty_reserved_by_hold', async () => {
  await fresh(async ({ d, call }) => {
    d.prepare("INSERT INTO held_invoices (id, branch_id, kind, number, status, qr_token) VALUES (1,1,'sale','HLD-0001','open','tok-1')").run();
    d.prepare(`INSERT INTO held_invoice_items (held_invoice_id, line_no, kind, item_id, label, qty, base_price, unit_price, reserved)
               VALUES (1,1,'accessory',1,'شاحن',18,150,150,1)`).run();
    const res = await call('accessories/1/damage', 'POST', { qty: 3 });
    assert.strictEqual(res.status, 409, JSON.stringify(res.body));
    assert.strictEqual(res.body.error_code, 'qty_reserved_by_hold');
    assert.strictEqual(accQty(d, 1), 20);
    const ok = await call('accessories/1/damage', 'POST', { qty: 2 });
    assert.strictEqual(ok.status, 200, JSON.stringify(ok.body));
    assert.strictEqual(accQty(d, 1), 18);
  });
});

// ── تعديل جهاز عام ─────────────────────────────────────────────────

test('t-PINV-4: update-device من شاشة المخزون ⇒ حقول + باركود يدوي + دورات + إعادة تقييم تكلفة', async () => {
  await fresh(async ({ d, call }) => {
    const res = await call('update-device', 'POST', {
      id: 11, type: 'Apple', model: 'iPhone 13 Pro', storage: '256', ram: '6',
      color: 'أزرق', condition: 'used', battery_health: 89, battery_cycles: '300',
      has_box: 1, imei1: '111111111111111', imei2: '999999999999999',
      purchase_cost: 9500, ntra_tax: 100, expected_price: 13000, wholesale_price: 12000,
      notes: 'حالة ممتازة', location: 'رف 1', source: 'vendor', source_name: 'محل النور',
      short_code: 'MAN-1',
    });
    assert.strictEqual(res.status, 200, JSON.stringify(res.body));
    const dev = d.prepare('SELECT * FROM devices WHERE id = 11').get();
    assert.strictEqual(dev.model, 'iPhone 13 Pro');
    assert.strictEqual(dev.purchase_cost, 9500);
    assert.strictEqual(dev.battery_cycles, 300);
    assert.strictEqual(dev.short_code, 'MAN-1');
    assert.strictEqual(dev.location, 'رف 1');
    const cc = d.prepare("SELECT * FROM inventory_cost_changes WHERE item_type = 'device' AND item_id = 11").get();
    assert.ok(cc, 'تغيير التكلفة يُسجَّل');
    assert.strictEqual(cc.delta, 500);
    // نوع غير أبل ⇒ دورات الشحن تتمسح
    const res2 = await call('update-device', 'POST', { id: 11, type: 'Samsung' });
    assert.strictEqual(res2.status, 200, JSON.stringify(res2.body));
    assert.strictEqual(d.prepare('SELECT battery_cycles FROM devices WHERE id = 11').get().battery_cycles, null);
  });
});

test('t-PINV-5: استعادة أرشيف ⇒ in_stock، وتكرار IMEI عند الاستعادة ⇒ 409', async () => {
  await fresh(async ({ d, call }) => {
    const ok = await call('update-device', 'POST', { id: 13, status: 'in_stock' });
    assert.strictEqual(ok.status, 200, JSON.stringify(ok.body));
    assert.strictEqual(d.prepare('SELECT status FROM devices WHERE id = 13').get().status, 'in_stock');
    const dup = await call('update-device', 'POST', { id: 16, status: 'in_stock' });
    assert.strictEqual(dup.status, 409, JSON.stringify(dup.body));
    assert.strictEqual(d.prepare('SELECT status FROM devices WHERE id = 16').get().status, 'archived');
  });
});

test('t-PINV-6: update-device مرفوض: مال سالب/بيع من التعديل/فرع تاني/محجوز/تكلفة مباع', async () => {
  await fresh(async ({ d, call }) => {
    d.prepare("INSERT INTO held_invoices (id, branch_id, kind, number, status, qr_token) VALUES (1,1,'sale','HLD-0001','open','tok-1')").run();
    d.prepare("INSERT INTO devices (id, type, model, condition, status, held_invoice_id, purchase_cost, branch_id) VALUES (15,'Apple','iPhone 14','used','reserved',1,10000,1)").run();
    const cases = [
      [{ id: 11, purchase_cost: -5 }, 400],
      [{ id: 11, expected_price: 'abc' }, 400],
      [{ id: 11, status: 'sold' }, 400],
      [{ id: 11, status: 'bogus' }, 400],
      [{ id: 11, condition: 'bogus' }, 400],
      [{ id: 14, model: 'X' }, 404],
      [{ id: 15, status: 'in_stock' }, 409],
      [{ id: 12, purchase_cost: 1 }, 400],
      [{ id: 11, imei1: '555', imei2: '555' }, 400],
    ];
    for (const [body, want] of cases) {
      const res = await call('update-device', 'POST', body);
      assert.strictEqual(res.status, want, `${JSON.stringify(body)} ⇒ ${JSON.stringify(res.body)}`);
    }
    assert.strictEqual(d.prepare('SELECT purchase_cost FROM devices WHERE id = 11').get().purchase_cost, 9000);
    assert.strictEqual(d.prepare('SELECT status FROM devices WHERE id = 11').get().status, 'in_stock');
  });
});

test('t-PINV-7: باركود آلي يتولد بعد أكبر كود، واليدوي المكرر ⇒ 409', async () => {
  await fresh(async ({ d, call }) => {
    const res = await call('update-device', 'POST', { id: 11, regenerate_short_code: true });
    assert.strictEqual(res.status, 200, JSON.stringify(res.body));
    assert.strictEqual(d.prepare('SELECT short_code FROM devices WHERE id = 11').get().short_code, '000008');
    const dup = await call('update-device', 'POST', { id: 11, short_code: '000007' });
    assert.strictEqual(dup.status, 409, JSON.stringify(dup.body));
  });
});

// ── إنشاء فاتورة توريد ─────────────────────────────────────────────

test('t-PINV-8: فاتورة إكسسوار دفع جزئي ⇒ مخزون/تكلفة/حركة/خزنة/دفتر مورد متطابقة', async () => {
  await fresh(async ({ d, call }) => {
    const res = await call('purchase-invoices', 'POST', {
      invoice_number: 'PINV-1', invoice_date: '2026-12-16', supplier_id: 1,
      paid_amount: 500, payment_method: 'cash', wallet_type: 'cash', wallet_id: null,
      items: [{ accessory_id: 1, quantity: 10, unit_price: 120, warehouse_id: 50 }],
    });
    assert.strictEqual(res.status, 200, JSON.stringify(res.body));
    assert.strictEqual(res.body.invoice_number, 'PINV-1');
    assert.strictEqual(res.body.supplierDebt, 700);
    assert.strictEqual(accQty(d, 1), 30);
    assert.strictEqual(d.prepare('SELECT purchase_price FROM accessories WHERE id = 1').get().purchase_price, 120);
    const inv = d.prepare('SELECT * FROM purchase_invoices WHERE id = ?').get(res.body.invoice_id);
    assert.strictEqual(inv.total_amount, 1200);
    assert.strictEqual(inv.paid_amount, 500);
    assert.strictEqual(inv.branch_id, 1);
    const mv = d.prepare("SELECT * FROM accessory_movements WHERE reference_type = 'invoice'").get();
    assert.strictEqual(mv.quantity_before, 20);
    assert.strictEqual(mv.quantity_after, 30);
    const safe = d.prepare("SELECT * FROM safe_transactions WHERE reference_type = 'purchase_invoice'").get();
    assert.strictEqual(safe.amount, 500);
    assert.strictEqual(safe.branch_id, 1);
    assert.strictEqual(supBal(d, 1), 700);
    const ledger = d.prepare("SELECT * FROM supplier_transactions WHERE reference_type = 'purchase_invoice' ORDER BY id").all();
    assert.strictEqual(ledger.length, 2);
    assert.strictEqual(ledger[0].type, 'purchase');
    assert.strictEqual(ledger[0].amount, 1200);
    assert.strictEqual(ledger[0].balance_after, 700);
    assert.strictEqual(ledger[1].type, 'payment');
    assert.strictEqual(ledger[1].amount, 500);
    const cc = d.prepare("SELECT * FROM inventory_cost_changes WHERE item_type = 'accessory' AND item_id = 1").get();
    assert.ok(cc);
    assert.strictEqual(cc.delta, 400); // (120-100) × 20 قديم
  });
});

test('t-PINV-9: فاتورة قطعة آجلة ⇒ دين مورد بلا خزنة، والمدفوع الشارد يُصفَّر', async () => {
  await fresh(async ({ d, call }) => {
    const safeBefore = count(d, 'SELECT COUNT(*) n FROM safe_transactions');
    const res = await call('purchase-invoices', 'POST', {
      supplier_id: 1, paid_amount: 999, payment_method: 'deferred',
      items: [{ part_id: 1, quantity: 4, unit_price: 250, warehouse_id: 51 }],
    });
    assert.strictEqual(res.status, 200, JSON.stringify(res.body));
    assert.match(res.body.invoice_number, /^PUR-\d{6}$/);
    const part = d.prepare('SELECT * FROM repair_parts WHERE id = 1').get();
    assert.strictEqual(part.qty, 14);
    assert.strictEqual(part.unit_cost, 250);
    const inv = d.prepare('SELECT * FROM purchase_invoices WHERE id = ?').get(res.body.invoice_id);
    assert.strictEqual(inv.paid_amount, 0);
    assert.strictEqual(inv.payment_method, 'deferred');
    assert.strictEqual(supBal(d, 1), 1000);
    assert.strictEqual(count(d, 'SELECT COUNT(*) n FROM safe_transactions'), safeBefore);
    const mv = d.prepare("SELECT * FROM repair_parts_movements WHERE reference_type = 'invoice'").get();
    assert.strictEqual(mv.qty, 4);
    assert.strictEqual(mv.branch_id, 1);
  });
});

test('t-PINV-10: رسوم موزعة + متوسط مرجح + سعر بيع جديد', async () => {
  await fresh(async ({ d, call }) => {
    const res = await call('purchase-invoices', 'POST', {
      supplier_id: null, paid_amount: 350, payment_method: 'cash',
      additional_fees: 50, distribute_fees: true, use_weighted_avg: true,
      items: [{ accessory_id: 2, quantity: 5, unit_price: 60, new_sell_price: 90 }],
    });
    assert.strictEqual(res.status, 200, JSON.stringify(res.body));
    const acc = d.prepare('SELECT * FROM accessories WHERE id = 2').get();
    assert.strictEqual(acc.quantity, 10);
    assert.strictEqual(acc.purchase_price, 60); // (5×50 + 5×70) / 10
    assert.strictEqual(acc.sell_price, 90);
    assert.strictEqual(acc.sale_price, 90);
    assert.strictEqual(d.prepare('SELECT total_amount FROM purchase_invoices').get().total_amount, 350);
  });
});

test('t-PINV-11: مدفوع فوق الإجمالي = تسوية رصيد سابق للمورد', async () => {
  await fresh(async ({ d, call }) => {
    const res = await call('purchase-invoices', 'POST', {
      supplier_id: 2, paid_amount: 5200, payment_method: 'cash',
      items: [{ accessory_id: 2, quantity: 2, unit_price: 100 }],
    });
    assert.strictEqual(res.status, 200, JSON.stringify(res.body));
    assert.strictEqual(res.body.settlementAmount, 5000);
    assert.strictEqual(res.body.supplierDebt, 0);
    assert.strictEqual(supBal(d, 2), 5000);
    const inv = d.prepare('SELECT * FROM purchase_invoices WHERE id = ?').get(res.body.invoice_id);
    assert.strictEqual(inv.paid_amount, 200); // المقصوص عند الإجمالي
    const safe = d.prepare("SELECT * FROM safe_transactions WHERE reference_type = 'purchase_invoice'").get();
    assert.strictEqual(safe.amount, 5200); // النقد الخارج كله
  });
});

test('t-PINV-12: إنشاء مرفوض بلا كتابة جزئية (آجل/باقي/تسوية/فرع تاني/رقم مكرر/طريقة)', async () => {
  await fresh(async ({ d, call }) => {
    const ok = await call('purchase-invoices', 'POST', {
      invoice_number: 'PINV-DUP', supplier_id: null, paid_amount: 100, payment_method: 'cash',
      items: [{ accessory_id: 1, quantity: 1, unit_price: 100 }],
    });
    assert.strictEqual(ok.status, 200, JSON.stringify(ok.body));
    const before = {
      inv: count(d, 'SELECT COUNT(*) n FROM purchase_invoices'),
      safe: count(d, 'SELECT COUNT(*) n FROM safe_transactions'),
      qty: accQty(d, 1),
      bal: supBal(d, 1),
    };
    const cases = [
      [{ payment_method: 'deferred', items: [{ accessory_id: 1, quantity: 1, unit_price: 100 }] }, 400],
      [{ paid_amount: 50, payment_method: 'cash', items: [{ accessory_id: 1, quantity: 1, unit_price: 100 }] }, 400],
      [{ supplier_id: 1, paid_amount: 99999, payment_method: 'cash', items: [{ accessory_id: 1, quantity: 1, unit_price: 100 }] }, 400],
      [{ supplier_id: 3, paid_amount: 0, payment_method: 'deferred', items: [{ accessory_id: 1, quantity: 1, unit_price: 100 }] }, 400],
      [{ paid_amount: 100, payment_method: 'cash', items: [{ accessory_id: 3, quantity: 1, unit_price: 100 }] }, 400],
      [{ paid_amount: 100, payment_method: 'cash', items: [{ accessory_id: 1, quantity: 1, unit_price: 100, warehouse_id: 52 }] }, 400],
      [{ paid_amount: 100, payment_method: 'mobile_wallet', wallet_type: 'mobile_wallet', wallet_id: 3, items: [{ accessory_id: 1, quantity: 1, unit_price: 100 }] }, 400],
      [{ invoice_number: 'PINV-DUP', paid_amount: 100, payment_method: 'cash', items: [{ accessory_id: 1, quantity: 1, unit_price: 100 }] }, 409],
      [{ paid_amount: 100, payment_method: 'bitcoin', items: [{ accessory_id: 1, quantity: 1, unit_price: 100 }] }, 400],
      [{ paid_amount: -1, payment_method: 'cash', items: [{ accessory_id: 1, quantity: 1, unit_price: 100 }] }, 400],
      [{ paid_amount: 100, payment_method: 'cash', items: [] }, 400],
      [{ paid_amount: 100, payment_method: 'cash', items: [{ accessory_id: 1, part_id: 1, quantity: 1, unit_price: 100 }] }, 400],
      [{ paid_amount: 100, payment_method: 'cash', items: [{ accessory_id: 1, quantity: 0, unit_price: 100 }] }, 400],
      [{ paid_amount: 100, payment_method: 'cash', items: [{ accessory_id: 1, quantity: 1, unit_price: 0 }] }, 400],
    ];
    for (const [body, want] of cases) {
      const res = await call('purchase-invoices', 'POST', body);
      assert.strictEqual(res.status, want, `${JSON.stringify(body)} ⇒ ${JSON.stringify(res.body)}`);
    }
    assert.strictEqual(count(d, 'SELECT COUNT(*) n FROM purchase_invoices'), before.inv);
    assert.strictEqual(count(d, 'SELECT COUNT(*) n FROM safe_transactions'), before.safe);
    assert.strictEqual(accQty(d, 1), before.qty);
    assert.strictEqual(supBal(d, 1), before.bal);
  });
});

test('t-PINV-13: حارس الخزنة السالبة يمنع الدفع من محفظة فارغة', async () => {
  await fresh(async ({ d, call }) => {
    const res = await call('purchase-invoices', 'POST', {
      paid_amount: 100, payment_method: 'mobile_wallet',
      wallet_type: 'mobile_wallet', wallet_id: 2,
      items: [{ accessory_id: 1, quantity: 1, unit_price: 100 }],
    });
    assert.strictEqual(res.status, 400, JSON.stringify(res.body));
    assert.strictEqual(count(d, 'SELECT COUNT(*) n FROM purchase_invoices'), 0);
    assert.strictEqual(accQty(d, 1), 20);
  });
});

// ── تعديل فاتورة ───────────────────────────────────────────────────

test('t-PINV-14: تعديل فاتورة ⇒ مخزون وتكلفة وقيود فرق، نفس الرقم', async () => {
  await fresh(async ({ d, call }) => {
    const created = await call('purchase-invoices', 'POST', {
      invoice_number: 'PINV-EDIT', supplier_id: 1, paid_amount: 500, payment_method: 'cash',
      items: [{ accessory_id: 1, quantity: 10, unit_price: 120 }],
    });
    assert.strictEqual(created.status, 200, JSON.stringify(created.body));
    const id = created.body.invoice_id;
    const res = await call(`purchase-invoices/${id}`, 'PUT', {
      invoice_number: 'PINV-EDIT', supplier_id: 1, paid_amount: 600, payment_method: 'cash',
      items: [{ accessory_id: 1, quantity: 6, unit_price: 100 }],
    });
    assert.strictEqual(res.status, 200, JSON.stringify(res.body));
    assert.strictEqual(res.body.edited, true);
    assert.strictEqual(res.body.invoice_number, 'PINV-EDIT');
    assert.strictEqual(accQty(d, 1), 26);
    assert.strictEqual(d.prepare('SELECT purchase_price FROM accessories WHERE id = 1').get().purchase_price, 100);
    assert.strictEqual(supBal(d, 1), 0);
    const inv = d.prepare('SELECT * FROM purchase_invoices WHERE id = ?').get(id);
    assert.strictEqual(inv.total_amount, 600);
    assert.strictEqual(inv.paid_amount, 600);
    const safeNet = d.prepare(`SELECT COALESCE(SUM(CASE WHEN type='purchase' THEN amount ELSE -amount END),0) n
      FROM safe_transactions WHERE reference_type = 'purchase_invoice' AND reference_id = ?`).get(id).n;
    assert.strictEqual(safeNet, 600);
    assert.strictEqual(count(d, "SELECT COUNT(*) n FROM supplier_transactions WHERE reference_type = 'purchase_invoice'"), 4);
  });
});

test('t-PINV-15: تعديل ممنوع: متصرف/مرتجع مورد/غير مدير', async () => {
  await fresh(async ({ d, call, cashierSid }) => {
    const created = await call('purchase-invoices', 'POST', {
      supplier_id: 1, paid_amount: 0, payment_method: 'deferred',
      items: [{ accessory_id: 1, quantity: 10, unit_price: 100 }],
    });
    const id = created.body.invoice_id;
    const body = {
      supplier_id: 1, paid_amount: 0, payment_method: 'deferred',
      items: [{ accessory_id: 1, quantity: 2, unit_price: 100 }],
    };
    const nonAdmin = await call(`purchase-invoices/${id}`, 'PUT', body, cashierSid);
    assert.strictEqual(nonAdmin.status, 403, JSON.stringify(nonAdmin.body));
    d.prepare('UPDATE accessories SET quantity = 5 WHERE id = 1').run(); // اتصرف من الفاتورة
    const consumed = await call(`purchase-invoices/${id}`, 'PUT', body);
    assert.strictEqual(consumed.status, 409, JSON.stringify(consumed.body));
    d.prepare('UPDATE accessories SET quantity = 30 WHERE id = 1').run();
    d.prepare(`INSERT INTO accessory_movements (accessory_id, type, quantity, quantity_before, quantity_after, reference_type, reference_id, branch_id)
               VALUES (1,'return',1,30,29,'invoice_return',?,1)`).run(id);
    const returned = await call(`purchase-invoices/${id}`, 'PUT', body);
    assert.strictEqual(returned.status, 409, JSON.stringify(returned.body));
    assert.strictEqual(d.prepare('SELECT total_amount FROM purchase_invoices WHERE id = ?').get(id).total_amount, 1000);
  });
});

test('t-PINV-16: تعديل فاتورة فيها تسوية ⇒ 409 كما الأصل، بلا فكّ تسوية', async () => {
  await fresh(async ({ d, call }) => {
    const created = await call('purchase-invoices', 'POST', {
      supplier_id: 2, paid_amount: 5200, payment_method: 'cash',
      items: [{ accessory_id: 2, quantity: 2, unit_price: 100 }],
    });
    assert.strictEqual(created.status, 200, JSON.stringify(created.body));
    const id = created.body.invoice_id;
    assert.strictEqual(supBal(d, 2), 5000);
    const res = await call(`purchase-invoices/${id}`, 'PUT', {
      supplier_id: 2, paid_amount: 5300, payment_method: 'cash',
      items: [{ accessory_id: 2, quantity: 2, unit_price: 150 }],
    });
    // db.js:31183 — paid_amount مقصوص عند 200 والخزنة تحمل 5200
    assert.strictEqual(res.status, 409, JSON.stringify(res.body));
    assert.match(res.body.error, /\(200\) مش مطابق لحركات الخزنة \(5200\)/);
    assert.strictEqual(supBal(d, 2), 5000);
    const safeNet = d.prepare(`SELECT COALESCE(SUM(CASE WHEN type='purchase' THEN amount ELSE -amount END),0) n
      FROM safe_transactions WHERE reference_type = 'purchase_invoice' AND reference_id = ?`).get(id).n;
    assert.strictEqual(safeNet, 5200);
    assert.strictEqual(accQty(d, 2), 7);
  });
});

// ── حذف فاتورة ─────────────────────────────────────────────────────

test('t-PINV-17: حذف فاتورة ⇒ عكس مخزون وتكلفة وخزنة ودفتر مورد', async () => {
  await fresh(async ({ d, call }) => {
    const created = await call('purchase-invoices', 'POST', {
      supplier_id: 1, paid_amount: 400, payment_method: 'cash',
      items: [{ part_id: 1, quantity: 4, unit_price: 250 }],
    });
    assert.strictEqual(created.status, 200, JSON.stringify(created.body));
    const id = created.body.invoice_id;
    assert.strictEqual(supBal(d, 1), 600);
    const res = await call(`purchase-invoices/${id}`, 'DELETE');
    assert.strictEqual(res.status, 200, JSON.stringify(res.body));
    assert.strictEqual(res.body.success, true);
    const part = d.prepare('SELECT * FROM repair_parts WHERE id = 1').get();
    assert.strictEqual(part.qty, 10);
    assert.strictEqual(part.unit_cost, 200); // تكلفة ما قبل الفاتورة
    assert.strictEqual(supBal(d, 1), 0);
    assert.strictEqual(count(d, 'SELECT COUNT(*) n FROM purchase_invoices'), 0);
    assert.strictEqual(count(d, 'SELECT COUNT(*) n FROM purchase_invoice_items'), 0);
    assert.strictEqual(count(d, "SELECT COUNT(*) n FROM repair_parts_movements WHERE reference_type = 'invoice'"), 0);
    assert.strictEqual(count(d, "SELECT COUNT(*) n FROM safe_transactions WHERE reference_type = 'purchase_invoice'"), 0);
    assert.strictEqual(count(d, "SELECT COUNT(*) n FROM supplier_transactions WHERE reference_type = 'purchase_invoice'"), 0);
  });
});

test('t-PINV-18: حذف فاتورة ممنوع: متصرف منها/غير مدير/فرع تاني', async () => {
  await fresh(async ({ d, call, cashierSid }) => {
    const created = await call('purchase-invoices', 'POST', {
      supplier_id: 1, paid_amount: 0, payment_method: 'deferred',
      items: [{ accessory_id: 1, quantity: 10, unit_price: 100 }],
    });
    const id = created.body.invoice_id;
    const nonAdmin = await call(`purchase-invoices/${id}`, 'DELETE', null, cashierSid);
    assert.strictEqual(nonAdmin.status, 403, JSON.stringify(nonAdmin.body));
    d.prepare('UPDATE accessories SET quantity = 5 WHERE id = 1').run();
    const consumed = await call(`purchase-invoices/${id}`, 'DELETE');
    assert.strictEqual(consumed.status, 409, JSON.stringify(consumed.body));
    assert.strictEqual(count(d, 'SELECT COUNT(*) n FROM purchase_invoices'), 1);
    d.prepare(`INSERT INTO purchase_invoices (id, invoice_number, total_amount, status, branch_id)
               VALUES (900,'OTHER-BRANCH',100,'completed',2)`).run();
    const other = await call('purchase-invoices/900', 'DELETE');
    assert.strictEqual(other.status, 404, JSON.stringify(other.body));
  });
});

// ── حذف توريد جهاز ─────────────────────────────────────────────────

function seedDevicePurchase(d, { purchaseId, deviceId, status, branchId = 1 }) {
  d.prepare(`INSERT INTO devices (id, type, model, condition, status, purchase_cost, expected_price, branch_id)
             VALUES (?, 'Apple', 'iPhone 13', 'used', ?, 8000, 11000, ?)`).run(deviceId, status, branchId);
  d.prepare(`INSERT INTO purchases (id, device_id, supplier_id, total_cost, paid_now, payment_method, branch_id)
             VALUES (?, ?, 1, 8000, 3000, 'cash', ?)`).run(purchaseId, deviceId, branchId);
  d.prepare(`INSERT INTO safe_transactions (type, amount, category, payment_method, wallet_type, reference_type, reference_id, branch_id)
             VALUES ('purchase',3000,'توريد أجهزة','cash','cash','purchase',?,?)`).run(purchaseId, branchId);
  d.prepare(`INSERT INTO supplier_transactions (supplier_id, type, amount, balance_before, balance_after, reference_type, reference_id, branch_id)
             VALUES (1,'purchase',8000,0,8000,'purchase',?,?)`).run(purchaseId, branchId);
  d.prepare(`INSERT INTO supplier_transactions (supplier_id, type, amount, balance_before, balance_after, reference_type, reference_id, branch_id)
             VALUES (1,'payment',3000,8000,5000,'purchase',?,?)`).run(purchaseId, branchId);
}

test('t-PINV-19: حذف توريد جهاز في المخزون ⇒ جهاز وخزنة ودفتر مورد يتعكسوا', async () => {
  await fresh(async ({ d, call }) => {
    seedDevicePurchase(d, { purchaseId: 1, deviceId: 21, status: 'in_stock' });
    d.prepare('UPDATE suppliers SET balance = 5000 WHERE id = 1').run();
    const res = await call('purchases/1', 'DELETE');
    assert.strictEqual(res.status, 200, JSON.stringify(res.body));
    assert.strictEqual(res.body.success, true);
    assert.strictEqual(res.body.reversed.device_deleted, true);
    assert.strictEqual(count(d, 'SELECT COUNT(*) n FROM purchases WHERE id = 1'), 0);
    assert.strictEqual(count(d, 'SELECT COUNT(*) n FROM devices WHERE id = 21'), 0);
    assert.strictEqual(count(d, "SELECT COUNT(*) n FROM safe_transactions WHERE reference_type = 'purchase'"), 0);
    assert.strictEqual(count(d, "SELECT COUNT(*) n FROM supplier_transactions WHERE reference_type = 'purchase'"), 0);
    assert.strictEqual(supBal(d, 1), 0);
  });
});

test('t-PINV-20: حذف توريد ممنوع: جهاز مباع/مرتجع/غير مدير/فرع تاني — بلا كتابة', async () => {
  await fresh(async ({ d, call, cashierSid }) => {
    seedDevicePurchase(d, { purchaseId: 1, deviceId: 21, status: 'sold' });
    seedDevicePurchase(d, { purchaseId: 2, deviceId: 22, status: 'in_stock' });
    d.prepare("INSERT INTO purchase_returns (purchase_id, item_type, status, branch_id) VALUES (2,'device','completed',1)").run();
    seedDevicePurchase(d, { purchaseId: 3, deviceId: 23, status: 'in_stock', branchId: 2 });
    d.prepare('UPDATE suppliers SET balance = 15000 WHERE id = 1').run();

    const sold = await call('purchases/1', 'DELETE');
    assert.strictEqual(sold.status, 409, JSON.stringify(sold.body));
    const returned = await call('purchases/2', 'DELETE');
    assert.strictEqual(returned.status, 409, JSON.stringify(returned.body));
    const nonAdmin = await call('purchases/2', 'DELETE', null, cashierSid);
    assert.strictEqual(nonAdmin.status, 403, JSON.stringify(nonAdmin.body));
    const other = await call('purchases/3', 'DELETE');
    assert.strictEqual(other.status, 404, JSON.stringify(other.body));

    assert.strictEqual(count(d, 'SELECT COUNT(*) n FROM purchases'), 3);
    assert.strictEqual(count(d, 'SELECT COUNT(*) n FROM devices WHERE id IN (21,22,23)'), 3);
    assert.strictEqual(supBal(d, 1), 15000);
  });
});
