'use strict';

/**
 * 🛡️ Audit-A (deep) — مال/مخزون/نماذج: انحدار لعيوب وُجدت بالفزّ على
 * قاعدة معزولة طازجة (224+86 سيناريو): كمية كسرية، إجمالي لا يطابق،
 * مدفوع أكبر من المستحق، مرتجع مكرر/تراكمي، مخزون سالب بحركة،
 * توريد/أقساط سالبة أو ضخمة، حذف بلا صلاحية حذف، تاريخ تقرير غير صالح.
 * كل حالة مرفوضة يجب أن تترك القاعدة بلا أي كتابة.
 */

const test = require('node:test');
const assert = require('node:assert');

const { AppDatabase } = require('../src/db');
const { SliceBackend } = require('../src/backend/slice');
const { ReturnBackend } = require('../src/backend/returns');
const { DeviceBackend } = require('../src/backend/devices');
const { ClientBackend } = require('../src/backend/clients');
const { AccessoryBackend } = require('../src/backend/accessories');
const { RepairPartBackend } = require('../src/backend/repair-parts');
const { SettingsBackend } = require('../src/backend/settings');
const { SupplierBackend } = require('../src/backend/suppliers');
const { EmployeeBackend } = require('../src/backend/employees');
const { SafeBackend } = require('../src/backend/safe');
const { SafeReportBackend } = require('../src/backend/safe-report');
const { ShiftCloseBackend } = require('../src/backend/shift-close');
const { InstallmentBackend } = require('../src/backend/installments');
const { PurchasesBackend } = require('../src/backend/purchases');
const { SalesOpsBackend } = require('../src/backend/sales-ops');
const { ReportsOpsBackend } = require('../src/backend/reports-ops');
const { MiscOpsBackend } = require('../src/backend/misc-ops');
const { HeldInvoicesBackend } = require('../src/backend/held-invoices');
const { PosCheckoutBackend } = require('../src/backend/pos-checkout');
const { RepairBackend } = require('../src/backend/repairs');
const { InventoryBackend } = require('../src/backend/inventory');
const { createElosDb } = require('../src/main/elos-db');
const { createViews } = require('../src/main/db-views');
const { createAuth } = require('../src/main/auth');
const authz = require('../src/main/authz');
const { tempDir, dbPaths, cleanup } = require('./helpers');

async function fresh(fn) {
  const dir = tempDir('elos-auditA-');
  const { dbPath, metaPath } = dbPaths(dir);
  const app = new AppDatabase({ dbPath, metaPath });
  app.open();
  const d = app.db;
  d.prepare("INSERT INTO branches (id, code, name, is_hq, is_active) VALUES (1,'HQ','الرئيسية',1,1),(2,'B2','فرع٢',0,1)").run();
  d.prepare('UPDATE sync_control SET branch_id = 1 WHERE id = 1').run();
  d.prepare("INSERT INTO settings (branch_id, key, value, category) VALUES (0,'currency','EGP','general')").run();
  const slice = new SliceBackend({ db: app }); slice.provision();
  const views = createViews({ app });
  const auth = createAuth({ app }); auth.provision();
  const held = new HeldInvoicesBackend({ db: app, views });
  const safeReport = new SafeReportBackend({ db: app, views });
  const ctx = {
    app, slice, views, auth, held, safeReport,
    settings: new SettingsBackend({ db: app }),
    returns: new ReturnBackend({ db: app }),
    devices: new DeviceBackend({ db: app }),
    clients: new ClientBackend({ db: app }),
    inventory: new InventoryBackend({ db: app }),
    accessories: new AccessoryBackend({ db: app, views }),
    repairParts: new RepairPartBackend({ db: app }),
    suppliers: new SupplierBackend({ db: app, views }),
    employees: new EmployeeBackend({ db: app, views }),
    safe: new SafeBackend({ db: app }),
    shiftClose: new ShiftCloseBackend({ db: app, safeReport }),
    installments: new InstallmentBackend({ db: app, views }),
    purchases: new PurchasesBackend({ db: app, views }),
    salesOps: new SalesOpsBackend({ db: app, views }),
    reportsOps: new ReportsOpsBackend({ db: app, views }),
    miscOps: new MiscOpsBackend({ db: app, views, auth }),
    posCheckout: new PosCheckoutBackend({ db: app, held }),
    repairs: new RepairBackend({ db: app, views, held }),
    licence: null, hub: null,
  };
  const handle = createElosDb({ backend: () => ctx, counter: () => {} });
  const call = async (route, method = 'GET', body = null, as = null) => {
    const res = await handle({
      url: `elos-db://${route}`, method,
      text: async () => (body === null ? '' : JSON.stringify(body)),
      headers: new Map(as ? [['x-session-id', as]] : []),
    });
    const text = await res.text();
    let parsed = null;
    try { parsed = text ? JSON.parse(text) : null; } catch (_) { parsed = { __raw: text }; }
    return { status: res.status, body: parsed };
  };
  await call('users/setup-admin', 'POST', { username: 'owner', password: 'owner-1234', fullName: 'Owner' });
  await call('settings/first-setup', 'POST', { companyName: 'Audit Shop', shopPhone: '01000000000', country: 'EG', currency: 'EGP' });
  const sid = (await call('auth/login', 'POST', { username: 'owner', password: 'owner-1234' })).body.sessionId;
  auth.createUser({ username: 'cashier1', password: 'cashier-1234', role: 'cashier', branchId: 1 });
  const sidCash = (await call('auth/login', 'POST', { username: 'cashier1', password: 'cashier-1234' })).body.sessionId;

  d.prepare("INSERT OR IGNORE INTO warehouses (id,name,type,is_active,branch_id) VALUES (1,'main','devices',1,1)").run();
  d.prepare("INSERT INTO employees (id,name,salary,hire_date,status,branch_id) VALUES (1,'سارة',6000,'2025-01-01','active',1)").run();
  d.prepare("INSERT INTO payment_wallets (id,name,type,is_default,is_active,branch_id) VALUES (10,'drawer','cash',1,1,1),(12,'vodafone','mobile_wallet',1,1,1)").run();
  d.prepare("INSERT INTO devices (id,type,model,imei1,purchase_cost,expected_price,status,warehouse_id,branch_id) VALUES (1,'Apple','iPhone','111',5000,8000,'in_stock',1,1),(2,'Apple','iPhone2','222',5000,8000,'in_stock',1,1)").run();
  d.prepare("INSERT INTO accessories (id,name,purchase_price,sale_price,sell_price,quantity,branch_id) VALUES (1,'جراب',100,250,250,10,1)").run();
  d.prepare("INSERT INTO repair_parts (id,name,unit_cost,qty,sell_price,branch_id) VALUES (1,'شاشة',300,5,600,1)").run();
  d.prepare("INSERT INTO clients (id,name,phone,credit_limit,branch_id) VALUES (1,'أحمد','01012345678',100000,1),(99,'B2Client','01999999999',0,2)").run();
  d.prepare("INSERT INTO suppliers (id,name,phone,balance,is_active,branch_id) VALUES (1,'مورد','01000000000',0,1,1)").run();
  await call('safe-transaction-add', 'POST', { type: 'deposit', amount: 100000, wallet_id: 10 }, sid);

  const count = (sql, ...p) => Number(d.prepare(sql).get(...p).n || 0);
  try { return await fn({ app, d, ctx, call, sid, sidCash, count }); }
  finally { try { app.close(); } catch (_) {} cleanup(dir); }
}

test('auditA-1 POS: كمية كسرية/إجمالي مخالف/مدفوع زائد/خصم زائد/ضخم تُرفض بلا كتابة', async () => {
  await fresh(async ({ call, sid, d, count }) => {
    const base = () => ({ invoice_number: 'X-' + Math.random(), client_id: 1, items: [{ kind: 'accessory', accessory_id: 1, quantity: 1, unit_price: 250, total_price: 250, paid_amount: 250 }] });
    const cases = [
      (b) => { b.items[0].quantity = 0.5; },
      (b) => { b.items[0].quantity = 1.5; b.items[0].total_price = 375; b.items[0].paid_amount = 375; },
      (b) => { b.items[0].total_price = 1; b.items[0].paid_amount = 1; },
      (b) => { b.items[0].paid_amount = 9999; },
      (b) => { b.items[0].discount = 9999; },
      (b) => { b.items[0].unit_price = 1e15; b.items[0].total_price = 1e15; b.items[0].paid_amount = 1e15; },
      (b) => { b.items = [{ kind: 'device', id: 1, price: 8000, discount: 9000, amount_paid: 0 }]; },
      (b) => { b.items = [{ kind: 'device', id: 1, price: 8000, amount_paid: 99999 }]; },
      (b) => { b.items[0].payment_methods = [{ method: 'cash', amount: -5 }]; },
    ];
    for (const mut of cases) {
      const b = base(); mut(b);
      const r = await call('pos-checkout', 'POST', b, sid);
      assert.strictEqual(r.status, 400, JSON.stringify(r.body));
    }
    assert.strictEqual(count('SELECT quantity n FROM accessories WHERE id=1'), 10);
    assert.strictEqual(count('SELECT COUNT(*) n FROM sales'), 0);
    assert.strictEqual(count("SELECT COUNT(*) n FROM accessory_movements WHERE type='sale'"), 0);
    // والسليم يعمل
    const ok = await call('pos-checkout', 'POST', base(), sid);
    assert.strictEqual(ok.status, 200, JSON.stringify(ok.body));
    assert.strictEqual(count('SELECT quantity n FROM accessories WHERE id=1'), 9);
    void d;
  });
});

test('auditA-2 مرتجع: بند مكرر يُرفض وreturn_all تراكمي لا مضاعف', async () => {
  await fresh(async ({ call, sid, d, count }) => {
    let r = await call('pos-checkout', 'POST', {
      invoice_number: 'RET-INV-1', client_id: 1,
      items: [{ kind: 'accessory', accessory_id: 1, quantity: 2, unit_price: 250, total_price: 500, paid_amount: 500 }],
    }, sid);
    assert.strictEqual(r.status, 200, JSON.stringify(r.body));
    const mov = d.prepare("SELECT * FROM accessory_movements WHERE type='sale'").get();
    // بند مكرر
    r = await call('return-invoice', 'POST', {
      invoice_number: 'RET-INV-1', idempotency_key: 'dup-lines',
      items: [
        { sale_id: mov.id, item_type: 'accessory', return_quantity: 1, refund_amount: 250 },
        { sale_id: mov.id, item_type: 'accessory', return_quantity: 1, refund_amount: 250 },
      ],
    }, sid);
    assert.strictEqual(r.status, 400, JSON.stringify(r.body));
    assert.strictEqual(count('SELECT quantity n FROM accessories WHERE id=1'), 8);
    // مرتجع جزئي واحد ثم return_all: الباقي فقط (250 ووحدة واحدة)
    r = await call('return-invoice', 'POST', {
      invoice_number: 'RET-INV-1', idempotency_key: 'part-1',
      items: [{ sale_id: mov.id, item_type: 'accessory', return_quantity: 1, refund_amount: 250 }],
    }, sid);
    assert.strictEqual(r.status, 200, JSON.stringify(r.body));
    assert.strictEqual(count('SELECT quantity n FROM accessories WHERE id=1'), 9);
    r = await call('return-invoice', 'POST', {
      invoice_number: 'RET-INV-1', idempotency_key: 'all-1', return_all: true, items: [],
    }, sid);
    assert.strictEqual(r.status, 200, JSON.stringify(r.body));
    assert.strictEqual(count('SELECT quantity n FROM accessories WHERE id=1'), 10, 'لا إعادة مخزون مضاعفة');
    const refunded = d.prepare('SELECT refund_amount FROM accessory_movements WHERE id=?').get(mov.id).refund_amount;
    assert.strictEqual(refunded, 500, 'الاسترداد التراكمي = المدفوع فقط');
  });
});

test('auditA-3 حركات/قطع: لا مخزون سالب ولا كمية كسرية ولا مدفوع زائد', async () => {
  await fresh(async ({ call, sid, count }) => {
    const cases = [
      ['accessory-movements', { accessory_id: 1, type: 'damage', quantity: -999, unit_price: 100 }],
      ['accessory-movements', { accessory_id: 1, type: 'adjustment', quantity: -999 }],
      ['accessory-movements', { accessory_id: 1, type: 'purchase', quantity: -5, unit_price: 100, total_price: 500, paid_amount: 500 }],
      ['accessory-movements', { accessory_id: 1, type: 'purchase', quantity: 1.5, unit_price: 100, total_price: 150, paid_amount: 150 }],
      ['repair-part-sale', { part_id: 1, quantity: 0.5, unit_price: 600, total_price: 300, paid_amount: 300 }],
      ['repair-part-sale', { part_id: 1, quantity: 1, unit_price: 600, total_price: 600, paid_amount: 9999 }],
      ['repair-parts', { name: 'قطعة سالبة', qty: -5, unit_cost: 10, sell_price: 20 }],
      ['accessories-bulk-import', { items: [{ name: 'سالب', quantity: -5, purchase_price: 10, sale_price: 20 }] }],
    ];
    for (const [route, body] of cases) {
      const r = await call(route, 'POST', body, sid);
      // الاستيراد الجماعي يرد 200 مع failed=1 بدل رفض الدفعة كلها
      if (route === 'accessories-bulk-import') {
        assert.strictEqual(r.body.added, 0, JSON.stringify(r.body));
      } else {
        assert.ok(r.status >= 400, `${route} ${JSON.stringify(r.body)}`);
      }
    }
    assert.strictEqual(count('SELECT quantity n FROM accessories WHERE id=1'), 10);
    assert.strictEqual(count('SELECT qty n FROM repair_parts WHERE id=1'), 5);
    assert.strictEqual(count('SELECT COUNT(*) n FROM accessories WHERE quantity < 0'), 0);
    assert.strictEqual(count('SELECT COUNT(*) n FROM repair_parts WHERE qty < 0'), 0);
  });
});

test('auditA-4 توريد/أقساط: سالب/زائد/ضخم/تاريخ غلط/عميل فرع آخر تُرفض', async () => {
  await fresh(async ({ call, sid, sidCash, count }) => {
    const cases = [
      ['purchase-add', { device_id: 1, supplier_id: 1, total_cost: -5000, paid_now: 0 }],
      ['purchase-add', { device_id: 1, supplier_id: 1, total_cost: 'abc', paid_now: 0 }],
      ['purchase-add', { device_id: 1, supplier_id: 1, total_cost: 5000, paid_now: -1000 }],
      ['purchase-add', { device_id: 1, supplier_id: 1, total_cost: 5000, paid_now: 99999 }],
      ['installment-plans', { client_id: 1, total_amount: 1000, down_payment: 5000, installments_count: 3, start_date: '2026-01-10' }],
      ['installment-plans', { client_id: 1, total_amount: 1000, down_payment: -500, installments_count: 3, start_date: '2026-01-10' }],
      ['installment-plans', { client_id: 1, total_amount: 1000, installments_count: 100000, start_date: '2026-01-10' }],
      ['installment-plans', { client_id: 1, total_amount: 1000, installments_count: 3, start_date: 'not-a-date' }],
      ['clients-add', { name: 'حد سالب', phone: '01555555555', credit_limit: -1000 }],
      ['inventory-add', { type: 'Apple', model: 'X', imei1: '999000000000001', purchase_cost: -5000, expected_price: 8000 }],
    ];
    for (const [route, body] of cases) {
      const r = await call(route, 'POST', body, sid);
      assert.ok(r.status >= 400 && r.status < 500, `${route} status=${r.status} ${JSON.stringify(r.body)}`);
    }
    assert.strictEqual(count('SELECT COUNT(*) n FROM purchases'), 0);
    assert.strictEqual(count('SELECT COUNT(*) n FROM installment_plans'), 0);
    // إدارة HQ تنشئ لعميل فرع آخر لكن الخطة تُختم بفرع العميل فلا تتسرب
    // لقائمة كاشير الفرع الأول.
    const hqPlan = await call('installment-plans', 'POST',
      { client_id: 99, total_amount: 1000, installments_count: 3, start_date: '2026-01-10' }, sid);
    assert.strictEqual(hqPlan.status, 200, JSON.stringify(hqPlan.body));
    assert.strictEqual(count('SELECT branch_id n FROM installment_plans WHERE id=' + hqPlan.body.id), 2);
    const cashList = await call('installment-plans', 'GET', null, sidCash);
    assert.ok(!JSON.stringify(cashList.body).includes('B2Client'), 'لا تسريب لعميل فرع آخر');
    assert.strictEqual(count('SELECT balance n FROM suppliers WHERE id=1'), 0);
  });
});

test('auditA-5 موظفون/درج/خزنة/شفت: سالب لا ينقلب موجبًا ولا يُقبل', async () => {
  await fresh(async ({ call, sid, count }) => {
    const cases = [
      ['drawer-employee-advance', { employee_id: 1, amount: -500 }],
      ['employee-advance-add', { employee_id: 1, amount: -500 }],
      ['employee-bonus-add', { employee_id: 1, amount: -500 }],
      ['employee-deduction-add', { employee_id: 1, amount: -500 }],
      ['employee-deduction-add', { employee_id: 1, amount: 99999999 }],
      ['cash-ledger', { kind: 'out', amount: -100, wallet_id: 10 }],
      ['safe-transaction-add', { type: 'deposit', amount: 1e15, wallet_id: 10 }],
      ['shift-close', { final_cash: -1000 }],
      ['shift-close', { sales_cash: -5000, final_cash: 0 }],
    ];
    for (const [route, body] of cases) {
      const r = await call(route, 'POST', body, sid);
      assert.ok(r.status >= 400, `${route} status=${r.status} ${JSON.stringify(r.body)}`);
    }
    assert.strictEqual(count('SELECT COUNT(*) n FROM employee_advances'), 0);
    assert.strictEqual(count('SELECT COUNT(*) n FROM employee_bonuses'), 0);
    assert.strictEqual(count('SELECT COUNT(*) n FROM employee_deductions'), 0);
    assert.strictEqual(count('SELECT COUNT(*) n FROM shift_closings'), 0);
  });
});

test('auditA-6 صلاحيات/تقارير: حذف POST يحتاج delete وتاريخ التقرير الغلط لا 500', async () => {
  await fresh(async ({ call, sid, sidCash, count }) => {
    assert.strictEqual(authz.resourceFor('clients-delete', 'POST').action, 'delete');
    assert.strictEqual(authz.resourceFor('suppliers-delete', 'POST').action, 'delete');
    // كاشير clients.delete=false في القالب
    const r = await call('clients-delete', 'POST', { id: 1 }, sidCash);
    assert.strictEqual(r.status, 403, JSON.stringify(r.body));
    assert.strictEqual(count('SELECT COUNT(*) n FROM clients WHERE id=1 AND is_active=1'), 1);
    const kpis = await call('dashboard-kpis?from=2026-13-45&to=bad', 'GET', null, sid);
    assert.strictEqual(kpis.status, 200, JSON.stringify(kpis.body).slice(0, 200));
  });
});
