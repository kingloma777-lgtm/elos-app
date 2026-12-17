'use strict';

/**
 * Violent audit modules 1-3 regression:
 * POS/sales/returns/money, inventory/devices/accessories,
 * clients/installments/debt/loyalty.
 *
 * Cases came from exhaustive fresh-DB probes (boundary, coercion,
 * Arabic/unicode, huge, duplicate, permission and branch injection).
 * Rejected writes assert both a 4xx response and unchanged domain state.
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
const { InstallmentBackend } = require('../src/backend/installments');
const { PurchasesBackend } = require('../src/backend/purchases');
const { SalesOpsBackend } = require('../src/backend/sales-ops');
const { ReportsOpsBackend } = require('../src/backend/reports-ops');
const { MiscOpsBackend } = require('../src/backend/misc-ops');
const { HeldInvoicesBackend } = require('../src/backend/held-invoices');
const { PosCheckoutBackend } = require('../src/backend/pos-checkout');
const { RepairBackend } = require('../src/backend/repairs');
const { InventoryBackend } = require('../src/backend/inventory');
const { StocktakeBackend } = require('../src/backend/stocktakes');
const { DebtorBackend } = require('../src/backend/debtors');
const { createElosDb } = require('../src/main/elos-db');
const { createViews } = require('../src/main/db-views');
const { createAuth } = require('../src/main/auth');
const { tempDir, dbPaths, cleanup } = require('./helpers');

async function fresh(fn) {
  const dir = tempDir('elos-violent13-');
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
    stocktakes: new StocktakeBackend({ db: app, views }),
    debtors: new DebtorBackend({ db: app, views }),
    safe: new SafeBackend({ db: app }),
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
  auth.createUser({ username: 'cash1', password: 'cash-1234', role: 'cashier', branchId: 1 });
  auth.createUser({ username: 'cash2', password: 'cash-1234', role: 'cashier', branchId: 2 });
  const cash = (await call('auth/login', 'POST', { username: 'cash1', password: 'cash-1234' })).body.sessionId;
  const cash2 = (await call('auth/login', 'POST', { username: 'cash2', password: 'cash-1234' })).body.sessionId;

  // first-setup زرع مخازن افتراضية 1..4 — نحذفها ونثبّت مخازن الاختبار
  d.prepare("DELETE FROM warehouses").run();
  d.prepare("INSERT INTO warehouses (id,name,type,is_active,branch_id) VALUES (1,'main','devices',1,1),(2,'b2wh','devices',1,2),(3,'acc','accessories',1,1)").run();
  d.prepare("INSERT INTO employees (id,name,salary,hire_date,status,branch_id) VALUES (1,'سارة',6000,'2025-01-01','active',1),(2,'B2Emp',6000,'2025-01-01','active',2)").run();
  d.prepare("INSERT INTO payment_wallets (id,name,type,is_default,is_active,branch_id) VALUES (10,'drawer','cash',1,1,1),(12,'vodafone','mobile_wallet',1,1,1),(20,'b2drawer','cash',1,1,2)").run();
  for (let i = 1; i <= 6; i++) {
    d.prepare("INSERT INTO devices (id,type,model,imei1,purchase_cost,expected_price,status,warehouse_id,branch_id) VALUES (?,?,?,?,5000,8000,'in_stock',1,1)")
      .run(i, 'Apple', 'iPhone' + i, 'IMEI' + i);
  }
  d.prepare("INSERT INTO devices (id,type,model,imei1,purchase_cost,expected_price,status,warehouse_id,branch_id) VALUES (90,'Apple','B2Phone','IMEI90',5000,8000,'in_stock',2,2)").run();
  d.prepare("INSERT INTO accessories (id,name,purchase_price,sale_price,sell_price,quantity,warehouse_id,branch_id,barcode) VALUES (1,'جراب',100,250,250,100,3,1,'BC1'),(2,'شاحن',50,120,120,3,3,1,'BC2'),(90,'B2Acc',100,250,250,10,2,2,'BC90')").run();
  d.prepare("INSERT INTO repair_parts (id,name,unit_cost,qty,sell_price,branch_id) VALUES (1,'شاشة',300,5,600,1),(90,'B2Part',300,5,600,2)").run();
  d.prepare("INSERT INTO clients (id,name,phone,credit_limit,branch_id) VALUES (1,'أحمد','01012345678',1000,1),(2,'منى','01087654321',100000,1),(99,'B2Client','01999999999',100000,2)").run();
  d.prepare("INSERT INTO suppliers (id,name,phone,balance,is_active,branch_id) VALUES (1,'مورد','01000000000',0,1,1)").run();
  await call('safe-transaction-add', 'POST', { type: 'deposit', amount: 100000, wallet_id: 10 }, sid);
  await call('safe-transaction-add', 'POST', { type: 'deposit', amount: 5000, wallet_id: 20 }, sid);

  const count = (sql, ...p) => Number(d.prepare(sql).get(...p).n || 0);
  const reject = async (route, method, body, as = sid) => {
    const r = await call(route, method, body, as);
    assert.ok(r.status >= 400 && r.status < 500,
      `${route} expected 4xx, got ${r.status}: ${JSON.stringify(r.body)} body=${JSON.stringify(body)}`);
    return r;
  };
  try { return await fn({ app, d, ctx, call, sid, cash, cash2, count, reject }); }
  finally { try { app.close(); } catch (_) {} cleanup(dir); }
}

const BAD = ['', null, true, [], {}, 'abc', '0x10', '1e15', '٢٥٠', -1, 1e15];

test('violent1-1 POS: coercion, fractional/truncated IDs, invoice and wallet/method injection rejected', async () => {
  await fresh(async ({ call, sid, cash, count, reject }) => {
    let seq = 0;
    const acc = (over = {}) => ({
      invoice_number: 'VA-' + (++seq), client_id: 2,
      items: [{ kind: 'accessory', accessory_id: 1, quantity: 1, unit_price: 250, total_price: 250, paid_amount: 250 }],
      ...over,
    });
    for (const v of BAD) {
      let b = acc(); b.items[0].quantity = v; await reject('pos-checkout', 'POST', b);
      b = acc(); b.items[0].paid_amount = v; await reject('pos-checkout', 'POST', b);
      b = acc(); b.items[0].accessory_id = v; await reject('pos-checkout', 'POST', b);
    }
    for (const v of [1.5, '1 OR 1=1', '1; DROP TABLE clients']) {
      const b = acc(); b.items[0].accessory_id = v; await reject('pos-checkout', 'POST', b);
      await reject('pos-checkout', 'POST', acc({ client_id: v }));
    }
    await reject('pos-checkout', 'POST', acc({ invoice_number: 123 }));
    await reject('pos-checkout', 'POST', acc({ invoice_number: 'X'.repeat(51) }));
    let b = acc(); b.items[0].payment_methods = [{ method: 'bitcoin', amount: 250 }];
    await reject('pos-checkout', 'POST', b);
    b = acc(); b.items[0].payment_methods = [{ method: 'cash', amount: 250, wallet_id: 20 }];
    await reject('pos-checkout', 'POST', b, cash);
    b = acc(); b.items[0].payment_methods = [{ method: 'cash', amount: 250, wallet_id: 777 }];
    await reject('pos-checkout', 'POST', b);
    assert.strictEqual(count('SELECT quantity n FROM accessories WHERE id=1'), 100);
    assert.strictEqual(count("SELECT COUNT(*) n FROM accessory_movements WHERE type='sale'"), 0);
    const ok = await call('pos-checkout', 'POST', acc(), sid);
    assert.strictEqual(ok.status, 200, JSON.stringify(ok.body));
    assert.strictEqual(count('SELECT quantity n FROM accessories WHERE id=1'), 99);
  });
});

test('violent1-2 returns: zero quantity is not return-all and over-refund is not clamped', async () => {
  await fresh(async ({ call, sid, d, count, reject }) => {
    const sale = await call('pos-checkout', 'POST', {
      invoice_number: 'VA-RET', client_id: 2,
      items: [{ kind: 'accessory', accessory_id: 1, quantity: 1, unit_price: 250, total_price: 250, paid_amount: 250 }],
    }, sid);
    assert.strictEqual(sale.status, 200, JSON.stringify(sale.body));
    const mov = d.prepare("SELECT * FROM accessory_movements WHERE type='sale'").get();
    for (const [key, item] of [
      ['zero', { sale_id: mov.id, item_type: 'accessory', return_quantity: 0, refund_amount: 250 }],
      ['bool', { sale_id: mov.id, item_type: 'accessory', return_quantity: true, refund_amount: 250 }],
      ['over', { sale_id: mov.id, item_type: 'accessory', return_quantity: 1, refund_amount: 251 }],
      ['frac-id', { sale_id: 1.5, item_type: 'accessory', return_quantity: 1, refund_amount: 250 }],
    ]) {
      await reject('return-invoice', 'POST', { invoice_number: 'VA-RET', idempotency_key: key, items: [item] });
    }
    assert.strictEqual(count('SELECT quantity n FROM accessories WHERE id=1'), 99);
    assert.strictEqual(count('SELECT COALESCE(refund_amount,0) n FROM accessory_movements WHERE id=?', mov.id), 0);
  });
});

test('violent1-3 safe/cash ledger: unknown kinds and coerced amounts rejected, no raw CHECK 500', async () => {
  await fresh(async ({ count, reject }) => {
    const before = count('SELECT COUNT(*) n FROM safe_transactions');
    for (const body of [
      { type: 'withdraw', amount: 100, wallet_id: 10 },
      { type: 'steal', amount: 100, wallet_id: 10 },
      { type: 'deposit', amount: true, wallet_id: 10 },
      { type: 'deposit', amount: '0x10', wallet_id: 10 },
      { type: 'deposit', amount: 0.001, wallet_id: 10 },
    ]) await reject('safe-transaction-add', 'POST', body);
    await reject('safe-transfer-add', 'POST', { from_wallet_id: 10, to_wallet_id: 12, amount: true });
    await reject('cash-ledger', 'POST', { kind: 'steal', amount: 100, wallet_id: 10 });
    await reject('cash-ledger', 'POST', { kind: 'out', amount: '0x10', wallet_id: 10 });
    assert.strictEqual(count('SELECT COUNT(*) n FROM safe_transactions'), before);
  });
});

test('violent1-4 direct sell routes: quantity/price coercion and huge device price rejected', async () => {
  await fresh(async ({ count, reject }) => {
    for (const v of [0, '', null, true, '0x10', 1.5]) {
      await reject('accessory-sale', 'POST', { accessory_id: 1, quantity: v, unit_price: 250, total_price: 250, paid_amount: 250 });
      await reject('repair-part-sale', 'POST', { part_id: 1, quantity: v, unit_price: 600, total_price: 600, paid_amount: 600 });
    }
    await reject('accessory-sale', 'POST', { accessory_id: true, quantity: 1, unit_price: 250, paid_amount: 250 });
    await reject('sell', 'POST', { id: 1, price: 1e15, amount_paid: 1e15 });
    await reject('sell', 'POST', { id: 1, price: 8000, amount_paid: 9000 });
    assert.strictEqual(count('SELECT quantity n FROM accessories WHERE id=1'), 100);
    assert.strictEqual(count('SELECT qty n FROM repair_parts WHERE id=1'), 5);
    assert.strictEqual(count("SELECT COUNT(*) n FROM devices WHERE id=1 AND status='in_stock'"), 1);
  });
});

test('violent1-5 held invoices: strict qty/price/global discount, omitted defaults still work', async () => {
  await fresh(async ({ call, sid, count, reject }) => {
    for (const v of [0, '', null, true, '0x10', 1.5]) {
      await reject('held-invoices', 'POST', { lines: [{ kind: 'accessory', item_id: 1, qty: v }] });
    }
    for (const v of [true, [], ' ', '0x10', 1e15, '1e15']) {
      await reject('held-invoices', 'POST', { lines: [{ kind: 'accessory', item_id: 1, qty: 1, unit_price: v }] });
    }
    await reject('held-invoices', 'POST', {
      lines: [{ kind: 'accessory', item_id: 1, qty: 1 }], global_discount: true,
    });
    assert.strictEqual(count('SELECT COUNT(*) n FROM held_invoices'), 0);
    const ok = await call('held-invoices', 'POST', { lines: [{ kind: 'accessory', item_id: 1 }] }, sid);
    assert.strictEqual(ok.status, 200, JSON.stringify(ok.body));
    assert.strictEqual(count('SELECT COUNT(*) n FROM held_invoices'), 1);
  });
});

test('violent2-1 accessory movements: unknown type, coerced qty, ghost FK and cross-branch are 4xx', async () => {
  await fresh(async ({ cash, count, reject }) => {
    for (const body of [
      { accessory_id: 2, type: 'steal', quantity: true, unit_price: 100 },
      { accessory_id: 2, type: '', quantity: 1, unit_price: 100 },
      { accessory_id: 2, type: null, quantity: 1, unit_price: 100 },
      { accessory_id: 2, type: 'purchase', quantity: true, unit_price: 100, paid_amount: 100 },
      { accessory_id: 2, type: 'damage', quantity: -5, unit_price: 100 },
    ]) await reject('accessory-movements', 'POST', body);
    const ghost = await reject('accessory-movements', 'POST', {
      accessory_id: 2, type: 'purchase', quantity: 1, unit_price: 100, paid_amount: 100, client_id: 999999,
    });
    assert.strictEqual(ghost.status, 409, JSON.stringify(ghost.body));
    const cross = await reject('accessories/90', 'PUT', { sale_price: 1 }, cash);
    assert.ok([403, 404].includes(cross.status), JSON.stringify(cross));
    assert.strictEqual(count('SELECT quantity n FROM accessories WHERE id=2'), 3);
  });
});

test('violent2-2 accessories/devices: empty name, average-price poison, IMEI case duplicate, fractional delete', async () => {
  await fresh(async ({ call, sid, d, count, reject }) => {
    const empty = await reject('accessories', 'POST', { name: '', purchase_price: 100, sale_price: 250, quantity: 1 });
    assert.strictEqual(empty.status, 400, JSON.stringify(empty.body));
    for (const v of [-1, true, '0x10', 1e15]) {
      const r = await call('accessories/average-prices', 'POST', {
        item_ids: [1, 2], avg_purchase_price: v, avg_sale_price: 250,
      }, sid);
      assert.strictEqual(r.body.success, false, JSON.stringify(r));
    }
    await reject('inventory-add', 'POST', {
      type: 'Apple', model: 'CaseDup', imei1: 'imei1', purchase_cost: 5000, expected_price: 8000, warehouse_id: 1,
    });
    await reject('delete-device', 'POST', { id: 1.5 });
    await reject('accessories/2/add-quantity', 'POST', { quantity: '1e15' });
    assert.ok(d.prepare('SELECT id FROM devices WHERE id=1').get());
    assert.strictEqual(count('SELECT quantity n FROM accessories WHERE id=2'), 3);
  });
});

test('violent2-3 stocktake: count/update quantities strict and completed stocktake cannot be recounted', async () => {
  await fresh(async ({ call, sid, d, reject }) => {
    const created = await call('stocktakes', 'POST', { warehouse_id: 3 }, sid);
    assert.strictEqual(created.status, 200, JSON.stringify(created.body));
    const id = created.body.stocktake_id;
    for (const v of [0, '', null, true, -5, 1.5, '0x10', 1e15]) {
      await reject(`stocktakes/${id}/count`, 'POST', { barcode: 'BC2', quantity: v });
    }
    const item = d.prepare('SELECT * FROM stocktake_items WHERE stocktake_id=? AND barcode=?').get(id, 'BC2');
    for (const v of [-1, 1.5, true, '0x10', 1e15]) {
      await reject(`stocktakes/${id}/items/${item.id}`, 'PUT', { counted_quantity: v });
    }
    assert.strictEqual(d.prepare('SELECT counted_quantity FROM stocktake_items WHERE id=?').get(item.id).counted_quantity, null);
    const counted = await call(`stocktakes/${id}/count`, 'POST', { barcode: 'BC2', quantity: 3 }, sid);
    assert.strictEqual(counted.status, 200, JSON.stringify(counted.body));
    await call(`stocktakes/${id}/zero-uncounted`, 'POST', {}, sid);
    const done = await call(`stocktakes/${id}/complete`, 'POST', {}, sid);
    assert.strictEqual(done.status, 200, JSON.stringify(done.body));
    await reject(`stocktakes/${id}/count`, 'POST', { barcode: 'BC2', quantity: 1 });
    await reject(`stocktakes/${id}/complete`, 'POST', {});
  });
});

test('violent3-1 clients: canonical phone duplicates and fractional delete rejected', async () => {
  await fresh(async ({ d, count, reject }) => {
    for (const phone of ['0101 234 5678', '+201012345678', '00201012345678', '٠١٠١٢٣٤٥٦٧٨']) {
      await reject('clients-add', 'POST', { name: 'مكرر', phone, credit_limit: 5000 });
    }
    await reject('clients-delete', 'POST', { id: 1.5 });
    assert.ok(d.prepare('SELECT id FROM clients WHERE id=1').get());
    assert.strictEqual(count("SELECT COUNT(*) n FROM clients WHERE phone='01012345678'"), 1);
  });
});

test('violent3-2 client money: unknown method/effect, huge adjustment and cross-branch writes rejected', async () => {
  await fresh(async ({ cash, count, reject }) => {
    const beforeAdj = count('SELECT COUNT(*) n FROM client_adjustments');
    await reject('clients-payment', 'POST', { client_id: 2, amount: true });
    const method = await reject('clients-payment', 'POST', { client_id: 2, amount: 10, payment_method: 'bitcoin' });
    assert.strictEqual(method.status, 400, JSON.stringify(method.body));
    await reject('account-adjustment-add', 'POST', {
      account_type: 'client', account_id: 2, amount: 1e15, effect: 'increase',
    });
    await reject('account-adjustment-add', 'POST', {
      account_type: 'client', account_id: 2, amount: 100, effect: 'steal',
    });
    await reject('account-adjustment-add', 'POST', {
      account_type: 'client', account_id: 99, amount: 100, effect: 'increase',
    }, cash);
    await reject('clients-payment', 'POST', { client_id: 99, amount: 100 }, cash);
    await reject('clients-update', 'POST', { id: 99, name: 'hacked' }, cash);
    assert.strictEqual(count('SELECT COUNT(*) n FROM client_adjustments'), beforeAdj);
  });
});

test('violent3-3 installments: coerced down payment/count, impossible dates and B2 plan by bound cashier rejected', async () => {
  await fresh(async ({ cash, count, reject }) => {
    const plan = (over = {}) => ({
      client_id: 2, total_amount: 3000, down_payment: 0,
      installments_count: 3, start_date: '2026-02-01', ...over,
    });
    for (const v of ['abc', '', null, true, [], {}, '0x10']) {
      await reject('installment-plans', 'POST', plan({ down_payment: v }));
    }
    await reject('installment-plans', 'POST', plan({ total_amount: true }));
    await reject('installment-plans', 'POST', plan({ installments_count: '1e15' }));
    await reject('installment-plans', 'POST', plan({ start_date: '2026-02-30' }));
    await reject('installment-plans', 'POST', plan({ start_date: '9999-12-31' }));
    await reject('installment-plans', 'POST', plan({ client_id: 99 }), cash);
    assert.strictEqual(count('SELECT COUNT(*) n FROM installment_plans'), 0);
  });
});

test('violent3-4 installment-due: HQ-bound cashier does not receive other-branch name/phone', async () => {
  await fresh(async ({ call, sid, cash, reject }) => {
    const created = await call('installment-plans', 'POST', {
      client_id: 99, total_amount: 9000, down_payment: 0,
      installments_count: 3, start_date: '2026-01-01',
    }, sid);
    assert.strictEqual(created.status, 200, JSON.stringify(created.body));
    const due = await call('installment-due?scope=all', 'GET', null, cash);
    assert.strictEqual(due.status, 200, JSON.stringify(due.body));
    const text = JSON.stringify(due.body);
    assert.ok(!text.includes('B2Client'), text);
    assert.ok(!text.includes('01999999999'), text);
    await reject('loyalty-adjust', 'POST', { client_id: 99, points: 100 }, cash);
  });
});

test('violent3-5 loyalty: coerced/fractional points rejected; signed admin correction remains bounded', async () => {
  await fresh(async ({ count, reject }) => {
    const before = count('SELECT COUNT(*) n FROM loyalty_transactions WHERE client_id=2');
    for (const v of [true, '0x10', 1.5, '', null, 1000001, -1000001]) {
      await reject('loyalty-adjust', 'POST', { client_id: 2, points: v });
    }
    assert.strictEqual(count('SELECT COUNT(*) n FROM loyalty_transactions WHERE client_id=2'), before);
  });
});

test('violent-global: FK/CHECK/branch engine errors map to 4xx without raw 500 leakage', async () => {
  await fresh(async ({ cash, reject }) => {
    const fk = await reject('accessory-movements', 'POST', {
      accessory_id: 2, type: 'purchase', quantity: 1, unit_price: 100, paid_amount: 100, supplier_id: 999999,
    });
    assert.strictEqual(fk.status, 409, JSON.stringify(fk.body));
    assert.ok(!JSON.stringify(fk.body).includes('FOREIGN KEY'), JSON.stringify(fk.body));
    const branch = await reject('accessories/90', 'DELETE', null, cash);
    assert.ok([403, 404].includes(branch.status), JSON.stringify(branch));
    assert.ok(!JSON.stringify(branch.body).toLowerCase().includes('trigger'), JSON.stringify(branch.body));
  });
});
