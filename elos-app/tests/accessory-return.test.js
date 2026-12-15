'use strict';

/**
 * إرجاع إكسسوار مباع — `POST /accessory-return`.
 *
 * المرجع: `D:\elos-full\db.js:27333`.
 *
 * ما تحرسه هذه المجموعة:
 *   · **حارس الدرج**: الرفض قبل أي كتابة لو رصيد المحفظة التي سيُصرف منها
 *     لا يكفي — لا مجموع المحافظ كلها (كان يسمح بصرف من درج فارغ).
 *   · **الخروج المزدوج**: `cash_ledger` (out) و`safe_transactions`
 *     (`withdrawal` لا `refund` — الأخيرة خارج `CHECK type` فكان المسار
 *     يفشل دائمًا).
 *   · **إعادة الكمية**: `quantity_before`/`quantity_after` مكتوبان، وإلا
 *     يفشل الـINSERT بـNOT NULL (وهو ما كان يحدث عندهم).
 *   · **الآثار الجانبية**: عكس عمولة البائع · عكس نقاط الولاء · عكس دفتر
 *     المورد للبيع الآجل.
 *   · **الرفض**: 404 لحركة غير موجودة · 409 لمرتجع مسبق · 401 بلا جلسة.
 */

const test = require('node:test');
const assert = require('node:assert');

const { AppDatabase } = require('../src/db');
const { SliceBackend } = require('../src/backend/slice');
const { DeviceBackend } = require('../src/backend/devices');
const { AccessoryReturnBackend } = require('../src/backend/accessory-return');
const { createViews } = require('../src/main/db-views');
const { createAuth } = require('../src/main/auth');
const { createElosDb } = require('../src/main/elos-db');
const { tempDir, dbPaths, cleanup } = require('./helpers');

async function fresh(fn) {
  const dir = tempDir('elos-accret-');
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
  const accessoryReturn = new AccessoryReturnBackend({ db: app });
  const auth = createAuth({ app });
  auth.provision();
  auth.createUser({ username: 'owner', password: 'owner-1234', role: 'admin' });

  // محفظة كاش + درج فيه 5000 (قيد 'in')
  const walletId = Number(d.prepare(`INSERT INTO payment_wallets (name, type, is_active, is_default, branch_id)
                                     VALUES ('كاش سائل', 'cash', 1, 1, 1)`).run().lastInsertRowid);
  d.prepare(`INSERT INTO cash_ledger (kind, amount, ref, note, wallet_type, wallet_id, branch_id)
             VALUES ('in', 5000, 'opening', 'رصيد افتتاحي', 'cash', ?, 1)`).run(walletId);

  const accId = Number(d.prepare(`INSERT INTO accessories (name, purchase_price, sale_price, quantity, branch_id)
                                  VALUES ('جراب شفاف', 100, 250, 10, 1)`).run().lastInsertRowid);
  const clientId = Number(d.prepare("INSERT INTO clients (name, phone, branch_id) VALUES ('عميل نقدي', '01000000000', 1)").run().lastInsertRowid);
  const employeeId = Number(d.prepare("INSERT INTO employees (name, hire_date, branch_id) VALUES ('بائع أول', date('now'), 1)").run().lastInsertRowid);

  const ctx = { app, slice, devices, views, accessoryReturn, auth };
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

  /** حركة بيع إكسسوار — 2 قطعة × 250 = 500 مدفوعة نقدًا. */
  const saleMovement = ({ qty = 2, unit = 250, paid = 500, buyerSupplierId = null } = {}) => Number(d.prepare(`
    INSERT INTO accessory_movements (accessory_id, type, quantity, quantity_before, quantity_after,
      unit_price, total_price, paid_amount, payment_method, client_id, buyer_supplier_id, branch_id)
    VALUES (?, 'sale', ?, 10, 8, ?, ?, ?, 'cash', ?, ?, 1)
  `).run(accId, qty, unit, qty * unit, paid, clientId, buyerSupplierId).lastInsertRowid);

  const accQty = () => Number(d.prepare('SELECT quantity FROM accessories WHERE id = ?').get(accId).quantity);
  const drawerBalance = () => Number(d.prepare(
    "SELECT COALESCE(SUM(CASE kind WHEN 'in' THEN amount ELSE -amount END),0) AS b FROM cash_ledger WHERE branch_id = 1"
  ).get().b);
  const safeTotal = () => Number(d.prepare(
    "SELECT COALESCE(SUM(amount),0) AS t FROM safe_transactions WHERE type = 'withdrawal'"
  ).get().t);

  try {
    return await fn({
      app, d, call, sid, walletId, accId, clientId, employeeId,
      saleMovement, accQty, drawerBalance, safeTotal,
    });
  } finally {
    app.close();
    cleanup(dir);
  }
}

test('t-AR-1: مرتجع كامل — كمية تعود، درج ينقص، خزنة تخرج، حركة مرتجع بحدودها', async () => {
  await fresh(async ({ d, call, walletId, accId, saleMovement, accQty, drawerBalance, safeTotal }) => {
    const mv = saleMovement({ qty: 2, unit: 250, paid: 500 });
    const before = accQty();

    const res = await call('accessory-return', 'POST', { sale_id: mv, refund_amount: 500, reason: 'عيب صناعة' });
    assert.strictEqual(res.status, 200, JSON.stringify(res.body));
    assert.strictEqual(res.body.ok, true);
    assert.strictEqual(res.body.quantity, 2);
    assert.strictEqual(res.body.refund_amount, 500);

    assert.strictEqual(accQty(), before + 2);
    assert.strictEqual(drawerBalance(), 4500);
    assert.strictEqual(safeTotal(), 500);

    const sale = d.prepare('SELECT status, return_reason, refund_amount FROM accessory_movements WHERE id = ?').get(mv);
    assert.strictEqual(sale.status, 'returned');
    assert.strictEqual(sale.return_reason, 'عيب صناعة');
    assert.strictEqual(sale.refund_amount, 500);

    const ret = d.prepare("SELECT * FROM accessory_movements WHERE type = 'return' AND notes LIKE ?").get(`%#${mv}%`);
    assert.ok(ret, 'حركة المرتجع مطلوبة');
    assert.strictEqual(ret.quantity, 2);
    assert.strictEqual(ret.quantity_before, before);
    assert.strictEqual(ret.quantity_after, before + 2);

    const ledger = d.prepare("SELECT * FROM cash_ledger WHERE ref = 'accessory_return'").get();
    assert.ok(ledger);
    assert.strictEqual(ledger.kind, 'out');
    assert.strictEqual(ledger.amount, 500);
    assert.strictEqual(ledger.wallet_id, walletId);

    const safe = d.prepare("SELECT * FROM safe_transactions WHERE reference_type = 'sales_return' AND reference_id = ?").get(mv);
    assert.ok(safe);
    assert.strictEqual(safe.type, 'withdrawal', 'لا refund — خارج CHECK type');
    assert.strictEqual(safe.amount, 500);
    assert.strictEqual(safe.category, 'مرتجعات إكسسوارات');
  });
});

test('t-AR-2: رصيد الدرج لا يكفي ⇒ 400 قبل أي كتابة', async () => {
  await fresh(async ({ d, call, saleMovement, accQty, safeTotal }) => {
    const mv = saleMovement({ qty: 2, unit: 250, paid: 500 });
    const before = accQty();

    const res = await call('accessory-return', 'POST', { sale_id: mv, refund_amount: 99999 });
    assert.strictEqual(res.status, 400, JSON.stringify(res.body));
    assert.match(res.body.error, /رصيد المحفظة في الدرج/);

    assert.strictEqual(accQty(), before, 'الرفض لا يعيد كمية');
    assert.strictEqual(safeTotal(), 0);
    assert.strictEqual(d.prepare('SELECT status FROM accessory_movements WHERE id = ?').get(mv).status, 'completed');
  });
});

test('t-AR-3: مرتجع مسبق ⇒ 409، وحركة غير موجودة ⇒ 404', async () => {
  await fresh(async ({ d, call, saleMovement }) => {
    const mv = saleMovement({ qty: 1, unit: 250, paid: 250 });
    const first = await call('accessory-return', 'POST', { sale_id: mv, refund_amount: 250 });
    assert.strictEqual(first.status, 200, JSON.stringify(first.body));

    const again = await call('accessory-return', 'POST', { sale_id: mv, refund_amount: 250 });
    assert.strictEqual(again.status, 409);
    assert.match(again.body.error, /مسبقاً|مسبقا/);

    const missing = await call('accessory-return', 'POST', { sale_id: 99999, refund_amount: 100 });
    assert.strictEqual(missing.status, 404);
  });
});

test('t-AR-4: بيع آجل لمورد ⇒ رصيده ينقص بقيد sale_return', async () => {
  await fresh(async ({ d, call, saleMovement }) => {
    const supId = Number(d.prepare("INSERT INTO suppliers (name, balance, branch_id) VALUES ('مورد الجملة', 1000, 1)").run().lastInsertRowid);
    // بيع للمورد: 4 × 250 = 1000، مدفوع 400 ⇒ آجل 600
    const mv = saleMovement({ qty: 4, unit: 250, paid: 400, buyerSupplierId: supId });

    const res = await call('accessory-return', 'POST', { sale_id: mv, refund_amount: 600 });
    assert.strictEqual(res.status, 200, JSON.stringify(res.body));

    assert.strictEqual(Number(d.prepare('SELECT balance FROM suppliers WHERE id = ?').get(supId).balance), 1600);
    const tx = d.prepare("SELECT * FROM supplier_transactions WHERE reference_type = 'pos_sale_return' AND reference_id = ?").get(mv);
    assert.ok(tx, 'قيد عكس دفتر المورد مطلوب');
    assert.strictEqual(tx.type, 'sale_return');
    assert.strictEqual(tx.amount, 600);
  });
});

test('t-AR-5: عكس عمولة البائع وعكس نقاط الولاء', async () => {
  await fresh(async ({ d, call, saleMovement, employeeId, clientId }) => {
    const mv = saleMovement({ qty: 2, unit: 250, paid: 500 });

    d.prepare(`INSERT INTO sales_commissions (employee_id, employee_name, sale_type, sale_id, profit_base, commission_pct, commission_amount, entry_type, status, branch_id)
               VALUES (?, 'بائع أول', 'accessory', ?, 300, 10, 30, 'commission', 'pending', 1)`).run(employeeId, mv);
    d.prepare(`INSERT INTO loyalty_transactions (client_id, kind, points, ref_type, ref_id, branch_id)
               VALUES (?, 'earn', 25, 'accessory_sale', ?, 1)`).run(clientId, String(mv));

    const res = await call('accessory-return', 'POST', { sale_id: mv, refund_amount: 500 });
    assert.strictEqual(res.status, 200, JSON.stringify(res.body));

    const rev = d.prepare("SELECT * FROM sales_commissions WHERE entry_type = 'reversal' AND sale_id = ?").get(mv);
    assert.ok(rev, 'صف عكس العمولة مطلوب');
    assert.strictEqual(rev.commission_amount, -30);
    assert.strictEqual(rev.status, 'pending');

    const pts = d.prepare("SELECT points FROM loyalty_transactions WHERE kind = 'reverse' AND ref_type = 'accessory_sale' AND ref_id = ?").get(String(mv));
    assert.ok(pts, 'قيد عكس النقاط مطلوب');
    assert.strictEqual(pts.points, -25);
  });
});

test('t-AR-6: بلا جلسة ⇒ 401', async () => {
  await fresh(async ({ call, saleMovement }) => {
    const mv = saleMovement({ qty: 1, unit: 250, paid: 250 });
    const res = await call('accessory-return', 'POST', { sale_id: mv, refund_amount: 250 }, null);
    assert.strictEqual(res.status, 401);
  });
});
