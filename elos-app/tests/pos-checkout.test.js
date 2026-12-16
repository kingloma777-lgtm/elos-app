'use strict';

/**
 * 🧾 نقطة البيع — `POST pos-checkout` (db.js:7666-7945):
 *   · البوابة: صلاحية sales كتابة + 501 لغير POST
 *   · التحقق والأخطاء الخام (نصّية كما في الأصل) + الأخطاء المغلّفة بالمعاملة
 *   · سياسة البيع بالخسارة (block) · الحد الائتماني · المخزون والمحجوز
 *     (معلّقات + تذاكر صيانة)
 *   · الفاتورة الكاملة: جهاز + إكسسوار بدفع مقسوم + قطعة غيار:
 *     الصفوف الثلاثة + خصم المخزون + دفتر الدرج بالمحافظ + بائع الفاتورة +
 *     العمولة + نقاط الولاء + الضريبة + تحديث زيارة العميل + ملاحظة الفاتورة
 *   · idempotency برقم الفاتورة
 *   · البيع للمورد (قيد آجل واحد على دفتر المورد عبر supplierSaleLedger)
 *   · الفاتورة المعلّقة: عدم التطابق/الفاتورة الغائبة/الملكية (كاشير تاني/
 *     مشرف)/الإتمام/التكرار
 *   · الجملة (بلا نقاط ولاء) + توجيه طرق الدفع للمحافظ (instapay → mobile_wallet)
 */

const test = require('node:test');
const assert = require('node:assert');

const { AppDatabase } = require('../src/db');
const { SliceBackend } = require('../src/backend/slice');
const { HeldInvoicesBackend } = require('../src/backend/held-invoices');
const { PosCheckoutBackend } = require('../src/backend/pos-checkout');
const { createViews } = require('../src/main/db-views');
const { createAuth } = require('../src/main/auth');
const { createElosDb } = require('../src/main/elos-db');
const { tempDir, dbPaths, cleanup } = require('./helpers');

function fresh() {
  const dir = tempDir('elos-posc-');
  const { dbPath, metaPath } = dbPaths(dir);
  const app = new AppDatabase({ dbPath, metaPath });
  app.open();
  const d = app.db;

  d.prepare("INSERT INTO branches (id, code, name, is_hq, is_active) VALUES (1, 'HQ', 'الرئيسية', 1, 1)").run();
  d.prepare("INSERT INTO branches (id, code, name, is_hq, is_active) VALUES (2, 'BR2', 'فرع تاني', 0, 1)").run();
  d.prepare("INSERT INTO users (id, username, password_hash, role) VALUES (1, 'owner', 'x', 'admin')").run();
  d.prepare('INSERT OR IGNORE INTO sync_control (id, branch_id) VALUES (1, 1)').run();
  d.prepare('UPDATE sync_control SET branch_id = 1 WHERE id = 1').run();
  const setS = d.prepare("INSERT INTO settings (branch_id, key, value, category) VALUES (0, ?, ?, 'general')");
  setS.run('currency', 'EGP');
  setS.run('decimal_places', '2');
  setS.run('vatEnabled', 'true');
  setS.run('vatRate', '14');
  setS.run('loyaltyEnabled', 'true');

  const slice = new SliceBackend({ db: app });
  slice.provision();
  const views = createViews({ app });
  const auth = createAuth({ app });
  auth.provision();
  auth.createUser({ username: 'owner', password: 'owner-1234', role: 'admin', branchId: 1 });
  auth.createUser({ username: 'cashier', password: 'cashier-1234', role: 'cashier', branchId: 1 });
  auth.createUser({ username: 'cashier2', password: 'cashier-1234', role: 'cashier', branchId: 1 });
  d.prepare('INSERT INTO auth_roles (name, permissions, is_system) VALUES (?, ?, 0)')
    .run('salesro', JSON.stringify({ homePage: 'index.html', pages: ['index.html'], resources: { sales: { read: true, write: false } }, capabilities: {} }));
  auth.createUser({ username: 'salesro', password: 'pass-1234', role: 'salesro', branchId: 1 });

  d.prepare("INSERT OR IGNORE INTO warehouses (id, name, type, is_active, branch_id) VALUES (1, 'مخزن الأجهزة الرئيسي', 'devices', 1, 1)").run();
  d.prepare("INSERT INTO employees (id, name, job_title, salary, hire_date, status, branch_id, sales_commission_pct) VALUES (1, 'سارة', 'بائعة', 6000, '2025-01-01', 'active', 1, 10)").run();
  d.prepare("INSERT INTO employees (id, name, job_title, salary, hire_date, status, branch_id, sales_commission_pct) VALUES (2, 'موظف قديم', 'بائع', 5000, '2024-01-01', 'inactive', 1, 10)").run();

  d.prepare("INSERT INTO payment_wallets (id, name, type, is_default, is_active, branch_id) VALUES (10, 'الدرج الرئيسي', 'cash', 1, 1, 1)").run();
  d.prepare("INSERT INTO payment_wallets (id, name, type, is_default, is_active, branch_id) VALUES (12, 'فودافون كاش', 'mobile_wallet', 1, 1, 1)").run();
  d.prepare("INSERT INTO payment_wallets (id, name, type, is_default, is_active, branch_id) VALUES (13, 'حساب بنكي', 'bank', 1, 1, 1)").run();
  d.prepare("INSERT INTO payment_wallets (id, name, type, is_default, is_active, branch_id) VALUES (14, 'درج فرع 2', 'cash', 1, 1, 2)").run();

  const dev = d.prepare(`INSERT INTO devices (id, type, model, storage, color, condition, imei1, purchase_cost, expected_price, wholesale_price, status, warehouse_id, branch_id, held_invoice_id, created_at)
    VALUES (?, ?, ?, ?, ?, 'used', ?, ?, ?, ?, ?, 1, 1, ?, '2026-01-01 00:00:00')`);
  dev.run(1, 'Apple', 'iPhone 13', '128', 'أسود', '356000000000001', 9000, 12000, 11000, 'in_stock', null);
  dev.run(2, 'Apple', 'iPhone 12', '64', 'أبيض', '356000000000002', 5000, 8000, 7000, 'in_stock', null);
  dev.run(3, 'Apple', 'iPhone 11', '64', 'أحمر', '356000000000003', 4000, 5000, 4500, 'sold', null);
  dev.run(4, 'Apple', 'iPhone 14', '128', 'أزرق', '356000000000004', 8000, 10000, 9500, 'reserved', 500);
  dev.run(5, 'Samsung', 'A54', '128', 'أسود', '356000000000005', 6000, 7500, 7000, 'in_stock', null);

  d.prepare("INSERT INTO accessories (id, name, purchase_price, sale_price, sell_price, wholesale_price, quantity, branch_id) VALUES (1, 'جراب سيليكون', 100, 250, 250, 220, 10, 1)").run();
  d.prepare("INSERT INTO accessories (id, name, purchase_price, sale_price, sell_price, wholesale_price, quantity, branch_id) VALUES (2, 'شاحن', 50, 120, 120, 100, 1, 1)").run();
  d.prepare("INSERT INTO repair_parts (id, name, unit_cost, qty, sell_price, wholesale_price, branch_id) VALUES (1, 'شاشة', 300, 5, 600, 550, 1)").run();
  d.prepare("INSERT INTO repair_parts (id, name, unit_cost, qty, sell_price, wholesale_price, branch_id) VALUES (2, 'بطارية', 100, 2, 250, 220, 1)").run();
  d.prepare("INSERT INTO repair_tickets (id, ticket_no, customer_name, issue_description, status, branch_id) VALUES (1, 'T-1', 'عميل صيانة', 'شاشة', 'received', 1)").run();
  d.prepare("INSERT INTO repair_ticket_parts (ticket_id, part_id, qty, unit_cost, status, branch_id) VALUES (1, 2, 1, 100, 'reserved', 1)").run();

  d.prepare("INSERT INTO clients (id, name, phone, credit_limit, visit_count, branch_id) VALUES (1, 'أحمد العميل', '01012345678', 1000, 0, 1)").run();
  d.prepare("INSERT INTO clients (id, name, phone, credit_limit, visit_count, branch_id) VALUES (2, 'عميل نقدي', '01111111111', 0, 0, 1)").run();
  d.prepare("INSERT INTO suppliers (id, name, phone, balance, is_active, branch_id) VALUES (1, 'مورد الأجهزة', '01000000000', 5000, 1, 1)").run();
  d.prepare("INSERT INTO suppliers (id, name, phone, balance, is_active, branch_id) VALUES (2, 'مورد موقوف', '01000000001', 100, 0, 1)").run();

  d.prepare(`INSERT INTO held_invoices (id, branch_id, kind, number, status, source, subtotal, total, qr_token, claimed_by_user_id, claimed_by_name, claim_expires_at, expires_at, created_at, updated_at)
    VALUES (500, 1, 'sale', 'H-5000', 'claimed', 'desktop', 10000, 10000, 'QRHELD500', 1, 'owner', '2027-01-01 00:00:00', '2027-01-01 00:00:00', '2026-06-01 10:00:00', '2026-06-01 10:00:00')`).run();
  d.prepare(`INSERT INTO held_invoice_items (held_invoice_id, line_no, kind, item_id, label, imei1, qty, base_price, unit_price, discount, reserved)
    VALUES (500, 1, 'device', 4, 'Apple iPhone 14 128', '356000000000004', 1, 10000, 10000, 0, 1)`).run();

  const held = new HeldInvoicesBackend({ db: app, views });
  const posCheckout = new PosCheckoutBackend({ db: app, held });
  const ctx = { app, slice, views, auth, held, posCheckout };
  const handle = createElosDb({ backend: () => ctx, counter: () => {} });
  const sids = {
    owner: auth.login({ username: 'owner', password: 'owner-1234' }).sessionId,
    cashier: auth.login({ username: 'cashier', password: 'cashier-1234' }).sessionId,
    cashier2: auth.login({ username: 'cashier2', password: 'cashier-1234' }).sessionId,
    salesro: auth.login({ username: 'salesro', password: 'pass-1234' }).sessionId,
  };

  const call = async (route, method = 'POST', body = null, as = sids.owner) => {
    const res = await handle({
      url: `elos-db://${route}`,
      method,
      text: async () => (body === null ? '' : JSON.stringify(body)),
      headers: new Map([['x-session-id', as]]),
    });
    const text = await res.text();
    let parsed = null;
    try { parsed = text ? JSON.parse(text) : null; } catch (_e) { parsed = { __raw: text }; }
    return { status: res.status, body: parsed, text };
  };

  const count = (sql, ...p) => Number(d.prepare(sql).get(...p).n || 0);

  return { dir, app, db: d, held, posCheckout, call, sids, count, close: () => { app.close(); cleanup(dir); } };
}

async function run(fn) {
  const f = fresh();
  try { await fn(f); } finally { f.close(); }
}

const dev = (id, price, extra) => Object.assign({ kind: 'device', id, price, discount: 0, extra_fees: 0, amount_paid: price, payment_method: 'cash' }, extra || {});

const fullPayload = () => ({
  invoice_number: 'INV-POS-1',
  client_id: 1,
  customer_name: 'أحمد <b>العميل</b>',
  customer_phone: '01012345678-extra',
  seller_employee_id: 1,
  invoice_note: 'شكراً لزيارتكم <script>x</script>',
  items: [
    dev(1, 12000, { discount: 500, extra_fees: 100, vat_amount: 1412.28, amount_paid: 8000, payment_method: 'cash' }),
    { kind: 'accessory', accessory_id: 1, quantity: 2, unit_price: 250, total_price: 500, discount: 0, extra_fees: 0,
      paid_amount: 500, payment_method: 'mixed',
      payment_methods: [{ method: 'cash', amount: 300 }, { method: 'mobile_wallet', amount: 200 }] },
    { kind: 'repair_part', part_id: 1, quantity: 1, unit_price: 600, total_price: 600, discount: 50, extra_fees: 20,
      paid_amount: 570, payment_method: 'bank' },
  ],
});

test('q01 البوابة + التحقق + الأخطاء الخام والمغلّفة', async () => {
  await run(async (f) => {
    const d = f.db;
    // صلاحية sales كتابة مطلوبة
    const r403 = await f.call('pos-checkout', 'POST', {}, f.sids.salesro);
    assert.strictEqual(r403.status, 403);
    assert.ok(r403.body.error);
    assert.strictEqual(r403.body.error_code, undefined);
    // GET غير مسجَّل
    const r501 = await f.call('pos-checkout', 'GET', null);
    assert.strictEqual(r501.status, 501);
    assert.strictEqual(r501.body.code, 'NOT_IMPLEMENTED');
    assert.strictEqual(r501.body.route, 'pos-checkout');

    const expect = async (body, status, msg, opts = {}) => {
      const r = await f.call('pos-checkout', 'POST', body, opts.as);
      assert.strictEqual(r.status, status, JSON.stringify(r.body));
      if (opts.raw) assert.deepStrictEqual(r.body, { __raw: msg });
      else assert.deepStrictEqual(r.body, { error: msg });
      return r;
    };

    await expect({}, 400, 'السلة فارغة');
    await expect({ seller_employee_id: 99, items: [dev(1, 12000)] }, 400, 'البائع ده مش موظف نشط');
    await expect({ seller_employee_id: 2, items: [dev(1, 12000)] }, 400, 'البائع ده مش موظف نشط');
    await expect({ client_id: 'abc', items: [dev(1, 12000)] }, 400, 'invalid_client_id', { raw: true });
    await expect({ supplier_id: 1, client_id: 1, items: [dev(1, 12000)] }, 400, 'لا يمكن اختيار عميل ومورد لنفس الفاتورة');
    await expect({ supplier_id: 99, items: [dev(1, 12000)] }, 404, 'المورد غير موجود أو غير نشط', { raw: true });
    await expect({ supplier_id: 2, items: [dev(1, 12000)] }, 404, 'المورد غير موجود أو غير نشط', { raw: true });
    await expect({ items: [dev(999, 1000)] }, 404, 'أحد الأجهزة غير موجود');
    await expect({ items: [dev(3, 5000)] }, 409, 'أحد الأجهزة تم بيعه بالفعل');
    await expect({ items: [{ kind: 'x' }] }, 400, 'فشل إتمام البيع (تم التراجع عن كل العملية): نوع صنف غير معروف: x');
    await expect({ items: [{ kind: 'accessory', accessory_id: 99, quantity: 1, unit_price: 100, total_price: 100, paid_amount: 100 }] },
      400, 'فشل إتمام البيع (تم التراجع عن كل العملية): الإكسسوار غير موجود');
    await expect({ items: [{ kind: 'repair_part', part_id: 99, quantity: 1, unit_price: 100, total_price: 100, paid_amount: 100 }] },
      400, 'فشل إتمام البيع (تم التراجع عن كل العملية): قطعة الغيار غير موجودة');
    // ⚠️ مطابقة سلوك الأصل: posInt/posNum داخل المعاملة يرمون Response بلا message
    //     فيسقط الشرط `txError.message.startsWith` بـ500 — نفس رسالة المحرّك.
    await expect({ items: [{ kind: 'device', id: 'abc', price: 100 }] }, 500,
      'Cannot read properties of undefined (reading \'startsWith\')');
    await expect({ items: [{ kind: 'device', id: 1, price: 0 }] }, 500,
      'Cannot read properties of undefined (reading \'startsWith\')');

    // أي فشل = تراجع كامل: لا صف بيع ولا درج
    assert.strictEqual(f.count('SELECT COUNT(*) n FROM sales'), 0);
    assert.strictEqual(f.count('SELECT COUNT(*) n FROM cash_ledger'), 0);
    assert.strictEqual(d.prepare('SELECT status FROM devices WHERE id = 1').get().status, 'in_stock');
  });
});

test('q02 سياسة الخسارة + الحد الائتماني + المخزون والمحجوز', async () => {
  await run(async (f) => {
    const d = f.db;
    // block = رفض البيع تحت التكلفة (جهاز وإكسسوار)
    d.prepare("INSERT INTO settings (branch_id, key, value, category) VALUES (0, 'lossSalePolicy', 'block', 'general')").run();
    let r = await f.call('pos-checkout', 'POST', { items: [dev(1, 8000)] });
    assert.strictEqual(r.status, 400);
    assert.deepStrictEqual(r.body, { error: 'البيع بالخسارة غير مسموح — "Apple iPhone 13" سعره أقل من التكلفة (يمكن تغيير ذلك من الإعدادات)' });
    r = await f.call('pos-checkout', 'POST', { items: [{ kind: 'accessory', accessory_id: 1, quantity: 1, unit_price: 50, total_price: 50, paid_amount: 50 }] });
    assert.strictEqual(r.status, 400);
    assert.deepStrictEqual(r.body, { error: 'البيع بالخسارة غير مسموح — "جراب سيليكون" سعره أقل من التكلفة (يمكن تغيير ذلك من الإعدادات)' });
    d.prepare("DELETE FROM settings WHERE key = 'lossSalePolicy'").run();

    // الحد الائتماني: 12000−500+100−500 = 11100 > 1000
    r = await f.call('pos-checkout', 'POST', { client_id: 1, items: [dev(1, 12000, { discount: 500, extra_fees: 100, amount_paid: 500 })] });
    assert.strictEqual(r.status, 400);
    assert.deepStrictEqual(r.body, { error: 'تجاوز الحد الائتماني للعميل أحمد العميل. الحد: 1000، الرصيد الحالي: 0، الجديد: 11100' });
    d.prepare('UPDATE clients SET credit_limit = 50000 WHERE id = 1').run();

    // الإكسسوار: المحجوز لفواتير معلّقة (HeldError 409 بشكل held)
    r = await f.call('pos-checkout', 'POST', { items: [{ kind: 'accessory', accessory_id: 2, quantity: 2, unit_price: 120, total_price: 240, paid_amount: 240 }] });
    assert.strictEqual(r.status, 409);
    assert.strictEqual(r.body.error_code, 'insufficient_stock');
    assert.strictEqual(r.body.error, 'الكمية المتاحة من "شاحن" غير كافية — المخزون 1 منه 0 محجوز لفواتير معلّقة (المتاح 1)');
    assert.deepStrictEqual(r.body.details, { kind: 'accessory', item_id: 2, stock: 1, held_reserved: 0, ticket_reserved: 0, requested: 2 });

    // قطعة الغيار: المحجوز لتذاكر الصيانة (رسالة المعاملة المغلّفة)
    r = await f.call('pos-checkout', 'POST', { items: [{ kind: 'repair_part', part_id: 2, quantity: 2, unit_price: 250, total_price: 500, paid_amount: 500 }] });
    assert.strictEqual(r.status, 400);
    assert.deepStrictEqual(r.body, { error: 'فشل إتمام البيع (تم التراجع عن كل العملية): الكمية المتاحة من "بطارية" غير كافية — المخزون 2 منه 1 محجوز لتذاكر صيانة (المتاح للبيع 1)' });

    assert.strictEqual(f.count('SELECT COUNT(*) n FROM sales'), 0);
    assert.strictEqual(f.count('SELECT COUNT(*) n FROM accessory_movements'), 0);
    assert.strictEqual(d.prepare('SELECT quantity FROM accessories WHERE id = 2').get().quantity, 1);
    assert.strictEqual(d.prepare('SELECT qty FROM repair_parts WHERE id = 2').get().qty, 2);
  });
});

test('q03 الفاتورة الكاملة: الصفوف + الدرج + البائع + العمولة + الولاء + الملاحظة + التكرار', async () => {
  await run(async (f) => {
    const d = f.db;
    d.prepare('UPDATE clients SET credit_limit = 50000 WHERE id = 1').run(); // الآجل 3600
    const r = await f.call('pos-checkout', 'POST', fullPayload());
    assert.strictEqual(r.status, 200, JSON.stringify(r.body));
    assert.deepStrictEqual(r.body, { ok: true, sale_ids: [1, 'acc_1', 'part_1'], count: 3 });

    // صف البيعة (جهاز)
    const sale = d.prepare('SELECT * FROM sales WHERE id = 1').get();
    assert.strictEqual(sale.device_id, 1);
    assert.strictEqual(sale.sell_price, 12000);
    assert.strictEqual(sale.discount, 500);
    assert.strictEqual(sale.extra_fees, 100);
    assert.strictEqual(sale.vat_amount, 1412.28);
    assert.strictEqual(sale.vat_rate, 14);
    assert.strictEqual(sale.customer_phone, '01012345678-extra'.replace(/[^\d+\-\s]/g, ''));
    assert.strictEqual(sale.client_id, 1);
    assert.strictEqual(sale.buyer_supplier_id, null);
    assert.strictEqual(sale.paid_now, 8000);
    assert.strictEqual(sale.payment_method, 'cash');
    assert.strictEqual(sale.invoice_number, 'INV-POS-1');
    assert.strictEqual(sale.user_id, 1);
    assert.strictEqual(sale.username, 'owner');
    assert.strictEqual(sale.cost_at_sale, 9000);
    assert.strictEqual(sale.is_wholesale, 0);
    assert.strictEqual(sale.status, 'completed');
    assert.strictEqual(sale.branch_id, 1);
    assert.strictEqual(sale.seller_employee_id, 1);
    assert.strictEqual(sale.seller_employee_name, 'سارة');
    assert.strictEqual(d.prepare('SELECT status FROM devices WHERE id = 1').get().status, 'sold');

    // حركة الإكسسوار
    const acc = d.prepare('SELECT * FROM accessory_movements WHERE id = 1').get();
    assert.strictEqual(acc.accessory_id, 1);
    assert.strictEqual(acc.type, 'sale');
    assert.strictEqual(acc.quantity, -2);
    assert.strictEqual(acc.quantity_before, 10);
    assert.strictEqual(acc.quantity_after, 8);
    assert.strictEqual(acc.unit_price, 250);
    assert.strictEqual(acc.total_price, 500);
    assert.strictEqual(acc.paid_amount, 500);
    assert.strictEqual(acc.discount, 0);
    assert.strictEqual(acc.extra_fees, 0);
    assert.strictEqual(acc.vat_amount, 0);
    assert.strictEqual(acc.vat_rate, 0);
    assert.strictEqual(acc.client_id, 1);
    assert.strictEqual(acc.payment_method, 'mixed');
    assert.deepStrictEqual(JSON.parse(acc.payment_methods), [{ method: 'cash', amount: 300 }, { method: 'mobile_wallet', amount: 200 }]);
    assert.strictEqual(acc.invoice_number, 'INV-POS-1');
    assert.strictEqual(acc.cost_at_sale, 100);
    assert.strictEqual(acc.is_wholesale, 0);
    assert.strictEqual(acc.seller_employee_id, 1);
    assert.strictEqual(acc.seller_employee_name, 'سارة');
    assert.strictEqual(d.prepare('SELECT quantity FROM accessories WHERE id = 1').get().quantity, 8);

    // بيع قطعة الغيار + حركة المخزون
    const ps = d.prepare('SELECT * FROM repair_parts_pos_sales WHERE id = 1').get();
    assert.strictEqual(ps.part_id, 1);
    assert.strictEqual(ps.movement_id, 1);
    assert.strictEqual(ps.quantity, 1);
    assert.strictEqual(ps.quantity_before, 5);
    assert.strictEqual(ps.quantity_after, 4);
    assert.strictEqual(ps.unit_price, 600);
    assert.strictEqual(ps.total_price, 600);
    assert.strictEqual(ps.paid_amount, 570);
    assert.strictEqual(ps.cost_price, 300);
    assert.strictEqual(ps.profit, 300);
    assert.strictEqual(ps.discount, 50);
    assert.strictEqual(ps.extra_fees, 20);
    assert.strictEqual(ps.vat_amount, 0);
    assert.strictEqual(ps.payment_method, 'bank');
    assert.strictEqual(ps.invoice_number, 'INV-POS-1');
    assert.strictEqual(ps.seller_employee_id, 1);
    assert.strictEqual(ps.seller_employee_name, 'سارة');
    const pm = d.prepare('SELECT * FROM repair_parts_movements WHERE id = 1').get();
    assert.strictEqual(pm.part_id, 1);
    assert.strictEqual(pm.type, 'pos_sale');
    assert.strictEqual(pm.qty, -1);
    assert.strictEqual(pm.unit_cost, 300);
    assert.strictEqual(pm.note, 'بيع POS - الفاتورة: INV-POS-1');
    assert.strictEqual(d.prepare('SELECT qty FROM repair_parts WHERE id = 1').get().qty, 4);

    // دفتر الدرج (4 صفوف: 8000 كاش + 300 كاش + 200 محفظة + 570 بنك)
    const led = d.prepare('SELECT kind, amount, ref, note, wallet_type, wallet_id, user_id, username FROM cash_ledger ORDER BY id').all();
    assert.deepStrictEqual(led.map((x) => ({ ...x })), [
      { kind: 'in', amount: 8000, ref: 'sale', note: 'بيع Apple - iPhone 13 - 128 - أسود - فاتورة#1 (cash)', wallet_type: 'cash', wallet_id: 10, user_id: 1, username: 'owner' },
      { kind: 'in', amount: 300, ref: 'sale', note: 'بيع جراب سيليكون - 2 قطعة (cash) (1/2)', wallet_type: 'cash', wallet_id: 10, user_id: 1, username: 'owner' },
      { kind: 'in', amount: 200, ref: 'sale', note: 'بيع جراب سيليكون - 2 قطعة (mobile_wallet) (2/2)', wallet_type: 'mobile_wallet', wallet_id: 12, user_id: 1, username: 'owner' },
      { kind: 'in', amount: 570, ref: 'sale', note: 'بيع قطعة شاشة - 1 (bank)', wallet_type: 'bank', wallet_id: 13, user_id: 1, username: 'owner' },
    ]);

    // العمولات: جهاز 1087.72×10% = 108.77 · إكسسوار 300×10% = 30 · قطعة 300×10% = 30
    const comm = d.prepare('SELECT employee_id, employee_name, user_id, invoice_number, sale_type, sale_id, profit_base, commission_pct, commission_amount, entry_type, status FROM sales_commissions ORDER BY id').all();
    assert.deepStrictEqual(comm.map((x) => ({ ...x })), [
      { employee_id: 1, employee_name: 'سارة', user_id: 1, invoice_number: 'INV-POS-1', sale_type: 'device', sale_id: 1, profit_base: 1087.72, commission_pct: 10, commission_amount: 108.77, entry_type: 'commission', status: 'pending' },
      { employee_id: 1, employee_name: 'سارة', user_id: 1, invoice_number: 'INV-POS-1', sale_type: 'accessory', sale_id: 1, profit_base: 300, commission_pct: 10, commission_amount: 30, entry_type: 'commission', status: 'pending' },
      { employee_id: 1, employee_name: 'سارة', user_id: 1, invoice_number: 'INV-POS-1', sale_type: 'repair_part', sale_id: 1, profit_base: 300, commission_pct: 10, commission_amount: 30, entry_type: 'commission', status: 'pending' },
    ]);

    // نقاط الولاء: 8000/100=80 · 500/20=25 · 570/50=11
    const loy = d.prepare('SELECT client_id, kind, points, ref_type, ref_id, amount_egp, rate_used, user_id, username FROM loyalty_transactions ORDER BY id').all();
    assert.deepStrictEqual(loy.map((x) => ({ ...x })), [
      { client_id: 1, kind: 'earn', points: 80, ref_type: 'sale', ref_id: '1', amount_egp: 8000, rate_used: 100, user_id: 1, username: 'owner' },
      { client_id: 1, kind: 'earn', points: 25, ref_type: 'accessory_sale', ref_id: '1', amount_egp: 500, rate_used: 20, user_id: 1, username: 'owner' },
      { client_id: 1, kind: 'earn', points: 11, ref_type: 'repair_part_sale', ref_id: '1', amount_egp: 570, rate_used: 50, user_id: 1, username: 'owner' },
    ]);
    const cl = d.prepare('SELECT visit_count, loyalty_points, last_visit FROM clients WHERE id = 1').get();
    assert.strictEqual(cl.visit_count, 1);
    assert.strictEqual(cl.loyalty_points, 116);
    assert.ok(cl.last_visit);

    // ملاحظة الفاتورة: السكربت محذوف
    const note = d.prepare("SELECT note FROM invoice_notes WHERE invoice_number = 'INV-POS-1'").get();
    assert.strictEqual(note.note, 'شكراً لزيارتكم');

    // تكرار نفس رقم الفاتورة = نجاح idempotent بلا خصم مزدوج
    const r2 = await f.call('pos-checkout', 'POST', fullPayload());
    assert.strictEqual(r2.status, 200);
    assert.deepStrictEqual(r2.body, { ok: true, sale_ids: [1, 'acc_1', 'part_1'], count: 3, duplicate: true });
    assert.strictEqual(f.count('SELECT COUNT(*) n FROM sales'), 1);
    assert.strictEqual(f.count('SELECT COUNT(*) n FROM accessory_movements'), 1);
    assert.strictEqual(f.count('SELECT COUNT(*) n FROM repair_parts_pos_sales'), 1);
    assert.strictEqual(f.count('SELECT COUNT(*) n FROM cash_ledger'), 4);
    assert.strictEqual(d.prepare('SELECT quantity FROM accessories WHERE id = 1').get().quantity, 8);
    assert.strictEqual(d.prepare('SELECT visit_count FROM clients WHERE id = 1').get().visit_count, 1);
  });
});

test('q04 البيع للمورد: قيد آجل واحد + إعفاء عند الدفع الكامل', async () => {
  await run(async (f) => {
    const d = f.db;
    // 8000 مدفوع 3000 → آجل 5000 على دفتر المورد (رصيده 5000 → 0)
    let r = await f.call('pos-checkout', 'POST', { invoice_number: 'INV-SUP-1', supplier_id: 1, items: [dev(2, 8000, { amount_paid: 3000 })] });
    assert.strictEqual(r.status, 200, JSON.stringify(r.body));
    assert.deepStrictEqual(r.body, { ok: true, sale_ids: [1], count: 1 });
    const sale = d.prepare('SELECT buyer_supplier_id, client_id, paid_now, payment_method, invoice_number FROM sales WHERE id = 1').get();
    assert.strictEqual(sale.buyer_supplier_id, 1);
    assert.strictEqual(sale.client_id, null);
    assert.strictEqual(sale.paid_now, 3000);
    assert.strictEqual(sale.invoice_number, 'INV-SUP-1');
    assert.strictEqual(d.prepare('SELECT balance FROM suppliers WHERE id = 1').get().balance, 0);
    const tx = d.prepare('SELECT * FROM supplier_transactions').all();
    assert.strictEqual(tx.length, 1);
    assert.strictEqual(tx[0].supplier_id, 1);
    assert.strictEqual(tx[0].type, 'sale');
    assert.strictEqual(tx[0].amount, 5000);
    assert.strictEqual(tx[0].balance_before, 5000);
    assert.strictEqual(tx[0].balance_after, 0);
    assert.strictEqual(tx[0].reference_type, 'pos_sale');
    assert.strictEqual(tx[0].reference_id, null);
    assert.strictEqual(tx[0].notes, 'بيع للمورد مورد الأجهزة - فاتورة INV-SUP-1');
    assert.strictEqual(tx[0].created_by, 'owner');
    assert.strictEqual(tx[0].branch_id, 1);

    // دفع كامل لمورد: لا قيد آجل جديد ولا تغيير في رصيده
    r = await f.call('pos-checkout', 'POST', { invoice_number: 'INV-SUP-2', supplier_id: 1, items: [dev(5, 7000, { amount_paid: 7000 })] });
    assert.strictEqual(r.status, 200, JSON.stringify(r.body));
    assert.strictEqual(f.count('SELECT COUNT(*) n FROM supplier_transactions'), 1);
    assert.strictEqual(d.prepare('SELECT balance FROM suppliers WHERE id = 1').get().balance, 0);
    assert.strictEqual(d.prepare('SELECT buyer_supplier_id FROM sales WHERE id = 2').get().buyer_supplier_id, 1);
  });
});

test('q05 الفاتورة المعلّقة: عدم التطابق + الملكية (كاشير/مشرف) + الإتمام + التكرار', async () => {
  await run(async (f) => {
    const d = f.db;
    // فاتورة 500 مسحوبة باسم owner (id 1) — كاشير تاني لا يدفعها
    const heldBody = (price) => ({
      held_invoice_id: 500, invoice_number: 'INV-HELD-1',
      items: [dev(4, price, { amount_paid: price })],
    });
    let r = await f.call('pos-checkout', 'POST', heldBody(9000), f.sids.cashier);
    assert.strictEqual(r.status, 409);
    assert.deepStrictEqual(r.body, { error: 'الفاتورة مع كاشير تاني', error_code: 'held_not_claimed_by_you' });

    // عدم تطابق السلة (صافي مختلف)
    r = await f.call('pos-checkout', 'POST', heldBody(9000));
    assert.strictEqual(r.status, 409);
    assert.deepStrictEqual(r.body, {
      error: 'إجمالي السلة مختلف عن الفاتورة المعلّقة — عدّل السعر/الخصم من اللوحة',
      error_code: 'held_items_mismatch',
      details: { held_net: 10000, cart_net: 9000 },
    });
    // فاتورة غير موجودة
    r = await f.call('pos-checkout', 'POST', { held_invoice_id: 999, items: [dev(4, 10000)] });
    assert.strictEqual(r.status, 404);
    assert.deepStrictEqual(r.body, { error: 'الفاتورة مش موجودة', error_code: 'not_found' });

    // الإتمام الصحيح (نفس المسحوب: owner)
    r = await f.call('pos-checkout', 'POST', heldBody(10000));
    assert.strictEqual(r.status, 200, JSON.stringify(r.body));
    assert.deepStrictEqual(r.body, { ok: true, sale_ids: [1], count: 1 });
    const h = d.prepare('SELECT status, invoice_number, result_ref, claim_expires_at FROM held_invoices WHERE id = 500').get();
    assert.strictEqual(h.status, 'completed');
    assert.strictEqual(h.invoice_number, 'INV-HELD-1');
    assert.deepStrictEqual(JSON.parse(h.result_ref), { sale_ids: [1] });
    assert.strictEqual(h.claim_expires_at, null);
    const dev4 = d.prepare('SELECT status, held_invoice_id FROM devices WHERE id = 4').get();
    assert.strictEqual(dev4.status, 'sold');
    assert.strictEqual(dev4.held_invoice_id, null);
    const ev = d.prepare('SELECT event, actor_user_id, actor_name, actor_source, details FROM held_invoice_events WHERE held_invoice_id = 500').all();
    assert.strictEqual(ev.length, 1);
    assert.strictEqual(ev[0].event, 'completed');
    assert.strictEqual(ev[0].actor_user_id, 1);
    assert.strictEqual(ev[0].actor_name, 'owner');
    assert.strictEqual(ev[0].actor_source, 'desktop');
    assert.deepStrictEqual(JSON.parse(ev[0].details), { invoice_number: 'INV-HELD-1', sale_ids: [1] });
    assert.strictEqual(f.count("SELECT COUNT(*) n FROM audit_log WHERE action = 'HELD_INVOICE_COMPLETED'"), 1);

    // تكرار دفع نفس المعلّقة → duplicate بلا صف بيع جديد
    r = await f.call('pos-checkout', 'POST', heldBody(10000));
    assert.strictEqual(r.status, 200);
    assert.deepStrictEqual(r.body, { ok: true, duplicate: true, held_invoice_id: 500, invoice_number: 'INV-HELD-1', sale_ids: [1], count: 1 });
    assert.strictEqual(f.count('SELECT COUNT(*) n FROM sales'), 1);
  });

  // مشرف (admin) يدفع فاتورة مسحوبة باسم كاشير → يُقبل ويُسجَّل completed_by_supervisor
  await run(async (f) => {
    const d = f.db;
    d.prepare("UPDATE held_invoices SET claimed_by_user_id = 3, claimed_by_name = 'cashier2' WHERE id = 500").run();
    const r = await f.call('pos-checkout', 'POST', { held_invoice_id: 500, invoice_number: 'INV-HELD-1', items: [dev(4, 10000)] });
    assert.strictEqual(r.status, 200, JSON.stringify(r.body));
    const evs = d.prepare('SELECT event, actor_name, details FROM held_invoice_events WHERE held_invoice_id = 500 ORDER BY id').all();
    assert.deepStrictEqual(evs.map((x) => x.event), ['completed_by_supervisor', 'completed']);
    assert.deepStrictEqual(JSON.parse(evs[0].details), { claimed_by_user_id: 3, claimed_by_name: 'cashier2' });
  });
});

test('q06 الجملة (بلا نقاط ولاء) + توجيه طرق الدفع (instapay → mobile_wallet)', async () => {
  await run(async (f) => {
    const d = f.db;
    const r = await f.call('pos-checkout', 'POST', {
      invoice_number: 'INV-WH-1',
      seller_employee_id: 1,
      items: [dev(5, 7500, { amount_paid: 7500, payment_method: 'instapay', is_wholesale: true })],
    });
    assert.strictEqual(r.status, 200, JSON.stringify(r.body));
    const sale = d.prepare('SELECT is_wholesale, seller_employee_id FROM sales WHERE id = 1').get();
    assert.strictEqual(sale.is_wholesale, 1);
    assert.strictEqual(f.count('SELECT COUNT(*) n FROM loyalty_transactions'), 0); // الجملة برّه الولاء
    // العمولة تُسجَّل على البائع (ربح 7500−6000 = 1500 → 150)
    const comm = d.prepare('SELECT sale_type, profit_base, commission_amount FROM sales_commissions').all();
    assert.deepStrictEqual(comm.map((x) => ({ ...x })), [{ sale_type: 'device', profit_base: 1500, commission_amount: 150 }]);
    // instapay → محفظة إلكترونية افتراضية (12)
    const led = d.prepare('SELECT amount, note, wallet_type, wallet_id FROM cash_ledger').all();
    assert.deepStrictEqual(led.map((x) => ({ ...x })), [
      { amount: 7500, note: 'بيع Samsung - A54 - 128 - أسود - فاتورة#1 (instapay)', wallet_type: 'mobile_wallet', wallet_id: 12 },
    ]);
  });
});

test('q07 سلامة مالية: كمية/سعر/مدفوع سالب أو كمية غير رقمية تُرفض بلا أي كتابة', async () => {
  await run(async (f) => {
    const d = f.db;
    const qty = () => f.count('SELECT quantity n FROM accessories WHERE id = 1');
    const partQty = () => f.count('SELECT qty n FROM repair_parts WHERE id = 1');
    const cases = [
      { kind: 'accessory', accessory_id: 1, quantity: -3, unit_price: 250, total_price: -750, paid_amount: -750 },
      { kind: 'accessory', accessory_id: 1, quantity: 0, unit_price: 250, total_price: 0, paid_amount: 0 },
      { kind: 'accessory', accessory_id: 1, quantity: 'two', unit_price: 250, total_price: 500, paid_amount: 500 },
      { kind: 'accessory', accessory_id: 1, quantity: 1, unit_price: -250, total_price: -250, paid_amount: -250 },
      { kind: 'accessory', accessory_id: 1, quantity: 1, unit_price: 250, total_price: 250, paid_amount: -250 },
      { kind: 'accessory', accessory_id: 1, quantity: 1, unit_price: 250, total_price: 250, paid_amount: 250, discount: -10 },
      { kind: 'repair_part', part_id: 1, quantity: -2, unit_price: 600, total_price: -1200, paid_amount: -1200 },
      { kind: 'device', id: 1, price: 12000, discount: -100, extra_fees: 0, amount_paid: 12000, payment_method: 'cash' },
      { kind: 'device', id: 1, price: 12000, discount: 0, extra_fees: 0, amount_paid: -12000, payment_method: 'cash' },
    ];
    for (let i = 0; i < cases.length; i += 1) {
      const r = await f.call('pos-checkout', 'POST', { invoice_number: 'INV-NEG-' + i, items: [cases[i]] });
      assert.strictEqual(r.status, 400, JSON.stringify(r.body));
      assert.strictEqual(qty(), 10, 'مخزون الإكسسوار لم يتغيّر');
      assert.strictEqual(partQty(), 5, 'مخزون القطعة لم يتغيّر');
      assert.strictEqual(f.count('SELECT COUNT(*) n FROM sales'), 0, 'لا بيع جهاز');
      assert.strictEqual(f.count("SELECT COUNT(*) n FROM accessory_movements WHERE type = 'sale'"), 0, 'لا حركة بيع');
      assert.strictEqual(f.count('SELECT COUNT(*) n FROM cash_ledger'), 0, 'لا قيد درج');
    }
    // والبيع السليم بعدها يعمل عاديًا
    const ok = await f.call('pos-checkout', 'POST', {
      invoice_number: 'INV-OK-1',
      items: [{ kind: 'accessory', accessory_id: 1, quantity: 2, unit_price: 250, total_price: 500, paid_amount: 500 }],
    });
    assert.strictEqual(ok.status, 200, JSON.stringify(ok.body));
    assert.strictEqual(qty(), 8);
  });
});
