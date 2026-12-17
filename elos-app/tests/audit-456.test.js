'use strict';

/**
 * 🛡️ Audit-456 — صيانة/توريد/موردين/خزنة/مصروفات/شفت/شركاء/موظفين:
 * دفعة على ملغية، توريد مكرر/مخزن وهمي/IMEI مكرر، توزيع شريك وهمي،
 * آلة حالات سلفة/إجازة، تحويل أنواع المال (true/[500])، سقوف وتواريخ.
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
const { PartnerBackend } = require('../src/backend/partners');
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
    partners: new PartnerBackend({ db: app }),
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

  // first-setup زرع مخازن افتراضية 1..4 — نحذفها ونثبّت مخازن الاختبار
  d.prepare("DELETE FROM warehouses").run();
  d.prepare("INSERT INTO warehouses (id,name,type,is_active,branch_id) VALUES (1,'main','devices',1,1),(2,'b2','devices',1,2)").run();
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


const TICKET = {
  customer_name: 'عميل صيانة', customer_phone: '01000000000', device_category: 'هاتف',
  device_model: 'X', issue_description: 'شاشة', package_price: 1000,
};

test('audit456-1 صيانة: لا دفعة على ملغية، لا مال بأنواع غريبة، لا سعر تحت المحصّل', async () => {
  await fresh(async ({ call, sid, d, count }) => {
    const t = (await call('repairs', 'POST', { ...TICKET, deposit_amount: 300, deposit_wallet_type: 'cash' }, sid)).body;
    for (const bad of [true, [100], { x: 1 }, 'abc', -5, 0, 1e15]) {
      const r = await call(`repairs/${t.id}/payments`, 'POST', { amount: bad, method: 'cash' }, sid);
      assert.ok(r.status >= 400, `${JSON.stringify(bad)} -> ${r.status}`);
    }
    assert.strictEqual(count('SELECT COUNT(*) n FROM repair_payments WHERE ticket_id=?', t.id), 1);
    const cut = await call(`repairs/${t.id}`, 'PUT', { package_price: 100 }, sid);
    assert.strictEqual(cut.status, 409, JSON.stringify(cut.body));
    await call(`repairs/${t.id}/status`, 'PUT', { status: 'cancelled' }, sid);
    await call(`repairs/${t.id}/status`, 'PUT', { status: 'cancelled' }, sid);
    assert.strictEqual(d.prepare('SELECT status FROM repair_tickets WHERE id=?').get(t.id).status, 'cancelled');
    const pay = await call(`repairs/${t.id}/payments`, 'POST', { amount: 100, method: 'cash' }, sid);
    assert.ok(pay.status >= 400, JSON.stringify(pay.body));
    assert.strictEqual(count('SELECT COUNT(*) n FROM repair_payments WHERE ticket_id=?', t.id), 1);
  });
});

test('audit456-2 توريد: مكرر/مخزن مجهول أو فرع آخر/IMEI مكرر يُرفض بلا دين ولا سحب', async () => {
  await fresh(async ({ call, sid, sidCash, d, count }) => {
    const body = (i, x = {}) => ({
      device_id: i, device_type: 'Apple', device_model: 'iPhone' + i, imei1: i === 1 ? '111' : '222',
      supplier_id: 1, total_cost: 5000, paid_now: 2000, payment_method: 'cash',
      purchase_type: 'quick', warehouse_id: 1, ...x,
    });
    const ok = await call('purchase-add', 'POST', body(1), sid);
    assert.strictEqual(ok.status, 200, JSON.stringify(ok.body));
    assert.strictEqual(d.prepare('SELECT balance FROM suppliers WHERE id=1').get().balance, 3000);
    const dup = await call('purchase-add', 'POST', body(1), sid);
    assert.strictEqual(dup.status, 409, JSON.stringify(dup.body));
    const whUnknown = await call('purchase-add', 'POST', body(2, { warehouse_id: 424242 }), sid);
    assert.ok(whUnknown.status >= 400, JSON.stringify(whUnknown.body));
    const whB2 = await call('purchase-add', 'POST', body(2, { warehouse_id: 2 }), sidCash);
    assert.ok(whB2.status >= 400, JSON.stringify(whB2.body));
    const imeiDup = await call('purchase-add', 'POST', body(2, { imei1: '111' }), sid);
    assert.strictEqual(imeiDup.status, 409, JSON.stringify(imeiDup.body));
    assert.strictEqual(count('SELECT COUNT(*) n FROM purchases'), 1);
    assert.strictEqual(d.prepare('SELECT balance FROM suppliers WHERE id=1').get().balance, 3000);
    assert.strictEqual(d.prepare('SELECT warehouse_id FROM devices WHERE id=2').get().warehouse_id, 1);
  });
});

test('audit456-3 موردون/خزنة: مال بأنواع غريبة وطريقة دفع وهمية وأرصدة ضخمة تُرفض', async () => {
  await fresh(async ({ call, sid, d, count }) => {
    d.prepare('UPDATE suppliers SET balance=3000 WHERE id=1').run();
    for (const bad of [
      ['suppliers-payment', { supplier_id: 1, amount: [100], payment_method: 'cash' }],
      ['suppliers-payment', { supplier_id: 1, amount: true, payment_method: 'cash' }],
      ['suppliers-payment', { supplier_id: 1, amount: 100, payment_method: 'bitcoin' }],
      ['suppliers-add', { name: 'ضخم', phone: '0155', opening_balance: 1e15 }],
      ['suppliers-update', { id: 1, balance: 1e15 }],
      ['safe-transaction-add', { type: 'expense', amount: true, wallet_id: 10, category: 'x', skip_duplicate_check: true }],
      ['safe-transaction-add', { type: 'expense', amount: [500], wallet_id: 10, category: 'y', skip_duplicate_check: true }],
      ['safe-transfer-add', { amount: [500], from_wallet_id: 10, to_wallet_id: 12, skip_duplicate_check: true }],
    ]) {
      const r = await call(bad[0], 'POST', bad[1], sid);
      assert.ok(r.status >= 400, `${bad[0]} ${JSON.stringify(bad[1])} -> ${r.status}`);
    }
    assert.strictEqual(d.prepare('SELECT balance FROM suppliers WHERE id=1').get().balance, 3000);
    assert.strictEqual(count("SELECT COUNT(*) n FROM safe_transactions WHERE type='expense'"), 0);
  });
});

test('audit456-4 شركاء: نسب تعديل وتوزيع وهمي ومعاملة ضخمة تُرفض قبل أي كتابة', async () => {
  await fresh(async ({ call, sid, d, count }) => {
    const p = (await call('partners-add', 'POST', { name: 'شريك', investment_amount: 50000, profit_share_all: 50, wallet_type: 'cash' }, sid)).body;
    assert.ok(p.id, JSON.stringify(p));
    for (const bad of [
      ['partners-update', { id: p.id, profit_share_all: 500 }],
      ['partners-update', { id: p.id, profit_share_all: -50 }],
      ['partner-transaction-add', { partner_id: p.id, type: 'investment', amount: 1e15 }],
      ['partner-transaction-add', { partner_id: p.id, type: 'investment', amount: [1000] }],
      ['partner-confirm-distribution', { month: '2026-11', distributions: [{ partner_id: p.id, total_share: -5000 }] }],
      ['partner-confirm-distribution', { month: '2026-10', distributions: [{ partner_id: p.id, total_share: 1e15 }] }],
      ['partner-confirm-distribution', { month: 'bogus', distributions: [{ partner_id: p.id, total_share: 100 }] }],
      ['partner-confirm-distribution', { month: '2026-13', distributions: [{ partner_id: p.id, total_share: 100 }] }],
      // صف سليم ثم صف وهمي: لا كتابة جزئية
      ['partner-confirm-distribution', { month: '2026-09', distributions: [{ partner_id: p.id, total_share: 100 }, { partner_id: 424242, total_share: 100 }] }],
    ]) {
      const r = await call(bad[0], 'POST', bad[1], sid);
      assert.ok(r.status >= 400, `${bad[0]} -> ${r.status} ${JSON.stringify(r.body)}`);
    }
    assert.strictEqual(count('SELECT COUNT(*) n FROM partner_profit_distributions'), 0);
    assert.strictEqual(d.prepare('SELECT profit_share_all FROM partners WHERE id=?').get(p.id).profit_share_all, 50);
    const ok = await call('partner-confirm-distribution', 'POST',
      { month: '2026-09', distributions: [{ partner_id: p.id, total_share: 1000 }] }, sid);
    assert.strictEqual(ok.status, 200, JSON.stringify(ok.body));
  });
});

test('audit456-5 موظفون: راتب/شهر/سنة/أقساط/حضور مستحيل يُرفض', async () => {
  await fresh(async ({ call, sid, count }) => {
    for (const bad of [
      ['employee-add', { name: 'سالب', salary: -1000, hire_date: '2026-01-01' }],
      ['employee-add', { name: 'ضخم', salary: 1e15, hire_date: '2026-01-01' }],
      ['employee-add', { name: 'عمولة', salary: 1000, hire_date: '2026-01-01', sales_commission_pct: 500 }],
      ['employee-update/1', { salary: -5000 }],
      ['employee-salary-add', { employee_id: 1, month: '13', year: 2026, base_salary: 6000 }],
      ['employee-salary-add', { employee_id: 1, month: '12', year: 99999, base_salary: 6000 }],
      ['employee-salary-add', { employee_id: 1, month: '12', year: 2026, base_salary: 1e15 }],
      ['employee-advance-add', { employee_id: 1, amount: 1000, status: 'active', installments_count: 0, payment_method: 'cash' }],
      ['employee-advance-add', { employee_id: 1, amount: 1000, status: 'active', installments_count: 100000, payment_method: 'cash' }],
      ['employee-advance-add', { employee_id: 1, amount: [1000], status: 'pending' }],
      ['employee-attendance-add', { employee_id: 1, date: '2099-01-01' }],
      ['employee-attendance-add', { employee_id: 1, date: '2026-02-31' }],
    ]) {
      const r = await call(bad[0], 'POST', bad[1], sid);
      assert.ok(r.status >= 400, `${bad[0]} ${JSON.stringify(bad[1])} -> ${r.status}`);
    }
    assert.strictEqual(count('SELECT COUNT(*) n FROM employee_salaries'), 0);
    assert.strictEqual(count('SELECT COUNT(*) n FROM employee_advances'), 0);
    assert.strictEqual(count('SELECT COUNT(*) n FROM employee_attendance'), 0);
  });
});

test('audit456-6 سلفة: آلة حالات — لا سداد قبل اعتماد ولا رفض بعد اعتماد', async () => {
  await fresh(async ({ call, sid, d }) => {
    const adv = (await call('employee-advance-add', 'POST',
      { employee_id: 1, amount: 1000, status: 'pending', installments_count: 2 }, sid)).body;
    assert.ok(adv.id, JSON.stringify(adv));
    const payEarly = await call(`employee-advance-pay/${adv.id}`, 'POST', { amount: 500 }, sid);
    assert.ok(payEarly.status >= 400, JSON.stringify(payEarly.body));
    const approve = await call(`employee-advance-approve/${adv.id}`, 'POST', {}, sid);
    assert.strictEqual(approve.status, 200, JSON.stringify(approve.body));
    const approve2 = await call(`employee-advance-approve/${adv.id}`, 'POST', {}, sid);
    assert.ok(approve2.status >= 400);
    const reject = await call(`employee-advance-reject/${adv.id}`, 'POST', {}, sid);
    assert.ok(reject.status >= 400);
    const pay = await call(`employee-advance-pay/${adv.id}`, 'POST', { amount: 500 }, sid);
    assert.strictEqual(pay.status, 200, JSON.stringify(pay.body));
    assert.strictEqual(d.prepare('SELECT paid_amount FROM employee_advances WHERE id=?').get(adv.id).paid_amount, 500);
    const del = await call(`employee-advance-delete/${adv.id}`, 'POST', {}, sid);
    assert.ok(del.status >= 400, 'حذف بعد سداد جزئي مرفوض');
  });
});

test('audit456-7 إجازة: الاعتماد مرة واحدة والرفض/الحذف بعد اعتماد يعيد الرصيد', async () => {
  await fresh(async ({ call, sid, d }) => {
    d.prepare('UPDATE employees SET vacation_balance=21 WHERE id=1').run();
    const vac = (await call('employee-vacation-add', 'POST',
      { employee_id: 1, type: 'annual', from_date: '2026-12-20', to_date: '2026-12-22' }, sid)).body;
    assert.ok(vac.id, JSON.stringify(vac));
    const a1 = await call(`employee-vacation-approve/${vac.id}`, 'POST', {}, sid);
    assert.strictEqual(a1.status, 200, JSON.stringify(a1.body));
    const balAfter = d.prepare('SELECT vacation_balance FROM employees WHERE id=1').get().vacation_balance;
    assert.ok(balAfter < 21, `balance ${balAfter}`);
    const a2 = await call(`employee-vacation-approve/${vac.id}`, 'POST', {}, sid);
    assert.ok(a2.status >= 400);
    assert.strictEqual(d.prepare('SELECT vacation_balance FROM employees WHERE id=1').get().vacation_balance, balAfter);
    const rej = await call(`employee-vacation-reject/${vac.id}`, 'POST', {}, sid);
    assert.strictEqual(rej.status, 200, JSON.stringify(rej.body));
    assert.strictEqual(d.prepare('SELECT vacation_balance FROM employees WHERE id=1').get().vacation_balance, 21);
  });
});

test('audit456-8 مسارات سليمة لا تنكسر: دفعة صيانة/سداد مورد/راتب وصرفه مرة', async () => {
  await fresh(async ({ call, sid, d }) => {
    const t = (await call('repairs', 'POST', { ...TICKET, deposit_amount: 200, deposit_wallet_type: 'cash' }, sid)).body;
    const pay = await call(`repairs/${t.id}/payments`, 'POST', { amount: 800, method: 'cash' }, sid);
    assert.strictEqual(pay.status, 200, JSON.stringify(pay.body));
    d.prepare('UPDATE suppliers SET balance=3000 WHERE id=1').run();
    const sp = await call('suppliers-payment', 'POST', { supplier_id: 1, amount: 1000, payment_method: 'cash' }, sid);
    assert.strictEqual(sp.status, 200, JSON.stringify(sp.body));
    assert.strictEqual(d.prepare('SELECT balance FROM suppliers WHERE id=1').get().balance, 2000);
    const sal = (await call('employee-salary-add', 'POST',
      { employee_id: 1, month: '12', year: 2026, base_salary: 6000 }, sid)).body;
    assert.ok(sal.id, JSON.stringify(sal));
    const spay = await call(`employee-salary-pay/${sal.id}`, 'POST', { payment_method: 'cash' }, sid);
    assert.strictEqual(spay.status, 200, JSON.stringify(spay.body));
    const spay2 = await call(`employee-salary-pay/${sal.id}`, 'POST', { payment_method: 'cash' }, sid);
    assert.ok(spay2.status >= 400);
  });
});
