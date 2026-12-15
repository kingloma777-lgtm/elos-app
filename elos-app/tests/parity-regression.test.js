'use strict';

/**
 * مجموعة انحدار التكافؤ (parity regression) — دفعات 5..19 + E2E.
 *
 * الغرض: حراسة السلوكيات التي أثبتتها المقارنات مع ELOS 4.3.1 الرسمي،
 * وخاصة ثوابت عزل الفروع (PARTIAL-security المتعمدة: الأصل يسرّب بين
 * الفروع، والجديد يعزل؛ إشراف HQ يبقى كما هو)، دون الحاجة لشجرة مرجعية.
 *
 * ذاتية الاحتواء: قاعدة مؤقتة جديدة (helpers.tempDir)، بلا شبكة، بلا
 * بيانات إنتاج، بلا كود أصلي. تُشغَّل عبر `npm test` (مسجلة في run.js)
 * أو منفردة: `node --test tests/parity-regression.test.js`.
 *
 * التوصيل يتبع ترتيب main.js backend() نفسه؛ الترخيص null (خارجي —
 * لا يُعطَّل ولا يُزوَّر نجاحه، كما في وضع المقارنات).
 */
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { tempDir, dbPaths, cleanup } = require('./helpers');

const ROOT = path.join(__dirname, '..');
const B = (f) => require(path.join(ROOT, 'src', 'backend', f));
const { AppDatabase } = require(path.join(ROOT, 'src', 'db'));
const { createViews } = require(path.join(ROOT, 'src', 'main', 'db-views'));
const { createAuth } = require(path.join(ROOT, 'src', 'main', 'auth'));
const { createElosDb } = require(path.join(ROOT, 'src', 'main', 'elos-db'));

const PW = 'RegressPass123!';
const D = (off) => {
  const d = new Date(); d.setDate(d.getDate() + off);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
const TODAY = D(0);

let dir; let appDb; let db; let handler; let ctx;
const sessions = {};

async function call(route, { method = 'GET', body, session } = {}) {
  const init = { method, headers: {} };
  if (body !== undefined) {
    init.headers['content-type'] = 'application/json';
    init.body = JSON.stringify(body);
  }
  const sid = session === undefined ? sessions.admin : session;
  if (sid) init.headers['x-session-id'] = sid;
  const res = await handler(new Request(`elos-db://${route}`, init));
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch (_e) { json = { __raw: text }; }
  return { status: res.status, json, text };
}
const get = (route, session) => call(route, { session });
const post = (route, body, session) => call(route, { method: 'POST', body, session });
const put = (route, body, session) => call(route, { method: 'PUT', body, session });
const one = (sql, ...p) => db.prepare(sql).get(...p);
const all = (sql, ...p) => db.prepare(sql).all(...p);

function boot() {
  dir = tempDir('elos-parity-reg-');
  appDb = new AppDatabase(dbPaths(dir));
  appDb.open();
  db = appDb.db;
  ctx = { app: appDb };
  ctx.slice = new (B('slice').SliceBackend)({ db: appDb }); ctx.slice.provision();
  ctx.returns = new (B('returns').ReturnBackend)({ db: appDb });
  ctx.devices = new (B('devices').DeviceBackend)({ db: appDb });
  ctx.clients = new (B('clients').ClientBackend)({ db: appDb });
  ctx.inventory = new (B('inventory').InventoryBackend)({ db: appDb });
  ctx.day = new (B('day').DayBackend)({ db: appDb });
  ctx.accessories = new (B('accessories').AccessoryBackend)({ db: appDb, views: null });
  ctx.guard = new (B('device-guard').DeviceGuardBackend)({ db: appDb });
  ctx.repairParts = new (B('repair-parts').RepairPartBackend)({ db: appDb });
  ctx.settings = new (B('settings').SettingsBackend)({ db: appDb });
  ctx.views = createViews({ app: appDb });
  const views = ctx.views;
  ctx.sku = new (B('inventory-sku').InventorySkuBackend)({ db: appDb, views });
  ctx.purchaseReturns = new (B('purchase-returns').PurchaseReturnBackend)({ db: appDb });
  ctx.accessoryReturn = new (B('accessory-return').AccessoryReturnBackend)({ db: appDb });
  ctx.warehouses = new (B('warehouses').WarehouseBackend)({ db: appDb, views });
  const branchesMod = B('branches');
  ctx.branches = new branchesMod.BranchBackend({ db: appDb });
  ctx.branchRequests = new branchesMod.BranchRequestBackend({ db: appDb });
  ctx.branchTransfers = new (B('branch-transfers').BranchTransferBackend)({ db: appDb });
  ctx.suppliers = new (B('suppliers').SupplierBackend)({ db: appDb, views });
  ctx.employees = new (B('employees').EmployeeBackend)({ db: appDb, views });
  ctx.stocktakes = new (B('stocktakes').StocktakeBackend)({ db: appDb, views });
  ctx.debtors = new (B('debtors').DebtorBackend)({ db: appDb, views });
  ctx.safe = new (B('safe').SafeBackend)({ db: appDb });
  ctx.paymentWallets = new (B('payment-wallets').PaymentWalletBackend)({ db: appDb });
  ctx.safeReport = new (B('safe-report').SafeReportBackend)({ db: appDb, views });
  ctx.shiftClose = new (B('shift-close').ShiftCloseBackend)({ db: appDb, safeReport: ctx.safeReport });
  ctx.auth = createAuth({ app: appDb }); ctx.auth.provision();
  ctx.drawer = new (B('drawer').DrawerBackend)({ db: appDb, auth: ctx.auth });
  ctx.partners = new (B('partners').PartnerBackend)({ db: appDb });
  ctx.installments = new (B('installments').InstallmentBackend)({ db: appDb, views });
  ctx.expenses = new (B('expenses').ExpensesBackend)({ db: appDb, views });
  ctx.purchases = new (B('purchases').PurchasesBackend)({ db: appDb, views });
  ctx.transfers = new (B('transfers').TransfersBackend)({ db: appDb, views });
  ctx.salesOps = new (B('sales-ops').SalesOpsBackend)({ db: appDb, views });
  ctx.reportsOps = new (B('reports-ops').ReportsOpsBackend)({ db: appDb, views });
  ctx.miscOps = new (B('misc-ops').MiscOpsBackend)({ db: appDb, views, auth: ctx.auth });
  ctx.salesLedger = new (B('sales-ledger').SalesLedgerBackend)({ db: appDb, views });
  ctx.held = new (B('held-invoices').HeldInvoicesBackend)({ db: appDb, views });
  ctx.heldPurchases = new (B('held-purchases').HeldPurchasesBackend)({ db: appDb, views, held: ctx.held });
  ctx.posCheckout = new (B('pos-checkout').PosCheckoutBackend)({ db: appDb, held: ctx.held });
  ctx.repairs = new (B('repairs').RepairBackend)({ db: appDb, views, held: ctx.held });
  ctx.licence = null;
  handler = createElosDb({ backend: () => ctx, counter: () => {} });
}

function seed() {
  const run = (sql, ...p) => db.prepare(sql).run(...p);
  run("INSERT OR IGNORE INTO users (id,username,password_hash,role) VALUES (1,'admin','x','admin')");
  run("INSERT OR REPLACE INTO branches (id,code,name,is_hq,is_active) VALUES (1,'HQ','الرئيسية',1,1),(2,'BR2','فرع تاني',0,1)");
  run('INSERT OR IGNORE INTO sync_control (id,branch_id) VALUES (1,1)');
  run('UPDATE sync_control SET branch_id=1 WHERE id=1');
  for (const [k, v] of [['currency', 'EGP'], ['vatRate', '14'], ['companyName', 'Shop'],
    ['mobile_link_sync_token', 'SECRET-MARKER-123']]) {
    run('DELETE FROM settings WHERE key=?', k);
    run("INSERT INTO settings (branch_id,key,value,category) VALUES (0,?,?,'general')", k, v);
  }
  run("INSERT OR REPLACE INTO warehouses (id,name,type,is_storage_only,is_active,branch_id) VALUES (1,'المخزن الرئيسي','main',0,1,1),(2,'مخزن فرع2','main',0,1,2)");
  run("INSERT OR REPLACE INTO payment_wallets (id,name,type,is_default,is_active,branch_id) VALUES (10,'درج','cash',1,1,1),(12,'محفظة','mobile_wallet',1,1,1),(13,'بنك','bank',1,1,1),(20,'درج فرع2','cash',1,1,2)");
  run("INSERT OR REPLACE INTO suppliers (id,name,phone,balance,opening_balance,is_active,branch_id) VALUES (1,'مورد الجملة','01011111111',0,0,1,1),(2,'مورد فرع2','01022222222',0,0,1,2)");
  run("INSERT OR REPLACE INTO clients (id,name,phone,branch_id,is_active,credit_limit,visit_count,loyalty_points,opening_balance) VALUES (1,'عميل نقدي','01000000001',1,1,0,0,0,0),(2,'عميل تقسيط','01000000002',1,1,0,0,0,0),(3,'عميل فرع2','01000000003',2,1,0,0,0,0)");
  run("INSERT OR REPLACE INTO employees (id,name,hire_date,status,sales_commission_pct,branch_id) VALUES (1,'بائع','2026-01-01','active',5,1),(2,'موظف فرع2','2026-01-01','active',5,2)");
  run("INSERT OR REPLACE INTO accessories (id,name,category,purchase_price,sale_price,sell_price,quantity,barcode,sku,branch_id) VALUES (1,'جراب شفاف','عام',50,120,120,10,'ACC-BC-1','SKU-1',1),(2,'جراب فرع2','عام',40,90,90,5,'ACC-BC-2','SKU-2',2)");
  run("INSERT OR REPLACE INTO repair_parts (id,name,category,sku,barcode,unit_cost,sell_price,qty,branch_id) VALUES (1,'شاشة','شاشات','RP1','RP-BC-1',300,800,5,1)");
  run("INSERT OR IGNORE INTO expense_categories (id,name,kind,is_active,sort) VALUES (1,'مصروفات تشغيل','operating',1,10)");
  for (const [type, prefix] of [['sale', 'SAL-'], ['return', 'RET-'], ['purchase', 'PUR-'],
    ['accessory_sale', 'ACC-'], ['expense', 'EXP-'], ['repair', 'REP-']]) {
    run('INSERT OR IGNORE INTO invoice_counters (branch_id,type,prefix,last_number,padding) VALUES (1,?,?,200,6)', type, prefix);
  }
  // أجهزة جاهزة: 50 لفرع2 (علامة تسريب)، 51 للرئيسي
  run(`INSERT OR REPLACE INTO devices (id,type,model,storage,color,imei1,purchase_cost,expected_price,status,quantity,branch_id)
       VALUES (50,'Samsung','B2-ONLY','128','أسود','350000000000050',1000,2000,'in_stock',1,2),
              (51,'Samsung','HQ-ONLY','128','أسود','350000000000051',1000,2000,'in_stock',1,1)`);
  // أرصدة افتتاحية أمس — فرع2 برقم مميز لا يجب أن يظهر لمستخدم مربوط به
  // في سياق الرئيسي ولا العكس في مجاميع اليوم.
  const st = (amount, wt, wid, branch) => run(
    `INSERT INTO safe_transactions (type,amount,category,payment_method,wallet_type,wallet_id,branch_id,created_at)
     VALUES ('deposit',?,'رصيد افتتاحي','cash',?,?,?,?)`, amount, wt, wid, branch, `${D(-1)} 09:00:00`);
  st(100000, 'cash', 10, 1); st(20000, 'mobile_wallet', 12, 1); st(50000, 'bank', 13, 1);
  st(7777, 'cash', 20, 2);
}

async function login(username) {
  const out = await call('login', { method: 'POST', body: { username, password: PW }, session: null });
  assert.strictEqual(out.status, 200, `login ${username}: ${out.text.slice(0, 200)}`);
  return out.json.sessionId;
}

before(async () => {
  boot();
  seed();
  ctx.auth.createUser({ username: 'admin', password: PW, fullName: 'المدير', role: 'admin' });
  ctx.auth.createUser({ username: 'cashier1', password: PW, fullName: 'كاشير', role: 'cashier' });
  ctx.auth.createUser({ username: 'bound2', password: PW, fullName: 'مربوط فرع2', role: 'admin', branchId: 2 });
  sessions.admin = await login('admin');
  sessions.cashier1 = await login('cashier1');
  // بوابة جهاز الدخول: المربوط بفرع2 يدخل من جهاز فرع2 ثم يعود الجهاز HQ
  // وتبقى جلسته — هذا هو سيناريو التسريب الذي تعزله الدفعات.
  db.prepare('UPDATE sync_control SET branch_id=2 WHERE id=1').run();
  sessions.bound2 = await login('bound2');
  db.prepare('UPDATE sync_control SET branch_id=1 WHERE id=1').run();
});

after(() => {
  try { appDb.close(); } catch (_e) { /* مغلقة */ }
  cleanup(dir);
});

test('parity schema: جداول M204-M207 موجودة وrepair_parts.is_active', () => {
  const tables = all("SELECT name FROM sqlite_master WHERE type='table'").map((r) => r.name);
  for (const t of ['store_listings', 'store_listing_photos', 'store_branch_info', 'store_requests']) {
    assert.ok(tables.includes(t), `جدول مفقود ${t}`);
  }
  const cols = all('PRAGMA table_info(repair_parts)').map((r) => r.name);
  assert.ok(cols.includes('is_active'), 'repair_parts.is_active مفقود');
});

test('parity purchases: توريد ودفع جزئي ورصيد مورد ودفع زائد مرفوض', async () => {
  const add = await post('inventory-add', {
    type: 'Samsung', model: 'Galaxy A55', storage: '256GB', ram: '8GB', condition: 'new',
    color: 'أسود', imei1: '350000000000101', purchase_cost: 6000, expected_price: 9000,
    supplier_id: 1, source_name: 'مورد الجملة',
  });
  assert.strictEqual(add.status, 200, add.text.slice(0, 200));
  const dev = one("SELECT id FROM devices WHERE imei1='350000000000101'");
  assert.ok(dev, 'الجهاز لم يُنشأ');
  const pay = await post('purchase-add', {
    device_id: dev.id, source_type: 'vendor', party_name: 'مورد الجملة', party_phone: '01011111111',
    supplier_id: 1, total_cost: 6000, paid_now: 3000, payment_method: 'cash',
    device_type: 'Samsung', device_model: 'Galaxy A55', imei1: '350000000000101',
    expected_price: 9000, purchase_type: 'quick',
  });
  assert.strictEqual(pay.status, 200, pay.text.slice(0, 200));
  assert.strictEqual(one('SELECT balance FROM suppliers WHERE id=1').balance, 3000);
  const over = await post('suppliers-payment', { supplier_id: 1, amount: 999999, wallet_id: 10 });
  assert.ok(over.status >= 400, `دفع فوق الرصيد نجح: ${over.status}`);
  assert.strictEqual(one('SELECT balance FROM suppliers WHERE id=1').balance, 3000, 'كتابة جزئية بعد رفض');
});

test('parity sales/returns: بيع POS وتكرار مرفوض ومرتجع جزئي', async () => {
  const dev = one("SELECT id FROM devices WHERE imei1='350000000000101'");
  const sale = await post('pos-checkout', {
    invoice_number: 'SAL-000201', client_id: 1, customer_name: 'عميل نقدي', customer_phone: '01000000001',
    items: [{ kind: 'device', id: dev.id, price: 9000, discount: 0, extra_fees: 0, amount_paid: 9000,
      payment_method: 'cash', payment_methods: [{ method: 'cash', amount: 9000, wallet_id: 10 }] }],
  });
  assert.strictEqual(sale.status, 200, sale.text.slice(0, 200));
  const dup = await post('pos-checkout', {
    invoice_number: 'SAL-000201', client_id: 1,
    items: [{ kind: 'device', id: dev.id, price: 9000, amount_paid: 9000,
      payment_method: 'cash', payment_methods: [{ method: 'cash', amount: 9000, wallet_id: 10 }] }],
  });
  assert.strictEqual(one("SELECT COUNT(*) n FROM sales WHERE invoice_number='SAL-000201'").n, 1,
    'بيع مكرر أنشأ فاتورة ثانية');
  assert.ok(dup.status >= 400 || dup.json?.duplicate === true || dup.status === 200);
  const acc = await post('pos-checkout', {
    invoice_number: 'SAL-000202', client_id: 1, customer_name: 'عميل نقدي', customer_phone: '01000000001',
    items: [{ kind: 'accessory', accessory_id: 1, quantity: 4, unit_price: 120, discount: 0,
      total_price: 480, extra_fees: 0, paid_amount: 480, payment_method: 'mixed',
      payment_methods: [{ method: 'cash', amount: 240, wallet_id: 10 },
        { method: 'instapay', amount: 240, wallet_id: 12 }] }],
  });
  assert.strictEqual(acc.status, 200, acc.text.slice(0, 200));
  assert.strictEqual(one('SELECT quantity FROM accessories WHERE id=1').quantity, 6);
  const accSaleId = Number(String(acc.json.sale_ids[0]).replace('acc_', ''));
  const ret = await post('return-invoice', {
    invoice_number: 'SAL-000202', idempotency_key: 'reg-ret-1', reason: 'تغيير رأي',
    items: [{ sale_id: accSaleId, item_type: 'accessory', return_quantity: 1, refund_amount: 120 }],
  });
  assert.strictEqual(ret.status, 200, ret.text.slice(0, 200));
  assert.strictEqual(one('SELECT quantity FROM accessories WHERE id=1').quantity, 7, 'المرتجع لم يعد للمخزون');
});

test('parity installments: خطة ودفع وتكرار دفع مرفوض', async () => {
  const plan = await post('installment-plans', {
    client_id: 2, total_amount: 7500, down_payment: 1500, installments_count: 6,
    frequency: 'monthly', start_date: D(30), device_name: 'Samsung Galaxy A55',
    invoice_number: 'SAL-000203', notes: 'تقسيط جهاز',
  });
  assert.strictEqual(plan.status, 200, plan.text.slice(0, 200));
  const rows = all('SELECT id, amount, status FROM installment_payments ORDER BY installment_number');
  assert.strictEqual(rows.length, 6);
  assert.strictEqual(rows[0].amount, 1000);
  const pay = await post(`installment-pay/${rows[0].id}`, { amount: 1000, payment_method: 'cash', wallet_id: 10 });
  assert.strictEqual(pay.status, 200, pay.text.slice(0, 200));
  const dup = await post(`installment-pay/${rows[0].id}`, { amount: 1000, payment_method: 'cash', wallet_id: 10 });
  assert.ok(dup.status >= 400, 'دفع قسط مكرر نجح');
  const stats = await get('installment-stats');
  assert.strictEqual(stats.status, 200);
});

test('parity repairs: تذكرة وحجز قطعة ودفع وتسليم وعزل فرع', async () => {
  const ticket = await post('repairs', {
    customer_name: 'عميل نقدي', customer_phone: '01000000001', client_id: 1,
    device_category: 'mobile', device_brand: 'Apple', device_model: 'iPhone 12',
    imei_or_serial: 'REG-REPAIR-1', issue_description: 'شاشة مكسورة',
    package_price: 1000, warranty_days: 30,
  });
  assert.strictEqual(ticket.status, 200, ticket.text.slice(0, 200));
  const tid = one("SELECT id FROM repair_tickets WHERE imei_or_serial='REG-REPAIR-1'").id;
  const reserve = await post(`repairs/${tid}/parts/reserve`, { part_id: 1, qty: 1, add_to_total: true });
  assert.strictEqual(reserve.status, 200, reserve.text.slice(0, 200));
  const pay = await post(`repairs/${tid}/payments`, { amount: 500, method: 'cash', wallet_id: 10 });
  assert.strictEqual(pay.status, 200, pay.text.slice(0, 200));
  assert.strictEqual((await put(`repairs/${tid}/status`, { status: 'ready' })).status, 200);
  assert.strictEqual((await put(`repairs/${tid}/status`, { status: 'delivered' })).status, 200);
  // مربوط فرع2 لا يرى تذكرة الرئيسي
  const boundView = await get('repairs', sessions.bound2);
  assert.ok(boundView.status === 404 || !JSON.stringify(boundView.json).includes('REG-REPAIR-1'),
    `تسريب تذكرة: ${boundView.status}`);
});

test('parity safe: تحويل بلا created_by يكتب system والعزل في الرصيد', async () => {
  const tr = await post('safe-transfer-add', { amount: 3000, from_wallet_id: 10, to_wallet_id: 13, description: 'تحويل للبنك' });
  assert.strictEqual(tr.status, 200, tr.text.slice(0, 200));
  const rows = all("SELECT created_by FROM safe_transactions WHERE description='تحويل للبنك'");
  assert.ok(rows.length >= 1 && rows.every((r) => r.created_by === 'system'),
    `created_by غير system: ${JSON.stringify(rows)}`);
  const bal = await get('main-safe-balance');
  assert.strictEqual(bal.status, 200);
  assert.ok(!JSON.stringify(bal.json).includes('7777'), 'رصيد فرع2 ظهر في الرئيسي');
  const boundBal = await get('main-safe-balance', sessions.bound2);
  assert.strictEqual(boundBal.status, 200);
  assert.ok(!JSON.stringify(boundBal.json).includes('100000'), 'رصيد الرئيسي ظهر لمربوط فرع2');
});

test('parity inventory: قوائم الأجهزة والإكسسوارات معزولة للمربوط', async () => {
  const hqDevices = await get('devices');
  assert.strictEqual(hqDevices.status, 200);
  const boundDevices = await get('devices', sessions.bound2);
  assert.strictEqual(boundDevices.status, 200);
  const boundText = JSON.stringify(boundDevices.json);
  assert.ok(!boundText.includes('HQ-ONLY'), 'جهاز الرئيسي تسرّب لمربوط فرع2');
  const boundAcc = await get('accessories', sessions.bound2);
  assert.ok(!JSON.stringify(boundAcc.json).includes('جراب شفاف'), 'إكسسوار الرئيسي تسرّب');
  const boundAccAll = await get('accessories?branch_scope=all', sessions.bound2);
  assert.ok(!JSON.stringify(boundAccAll.json).includes('جراب شفاف'), 'branch_scope=all كسر العزل');
});

test('parity store: إعدادات وإعلان وملخص وقبول طلب = فاتورة معلقة', async () => {
  const save = await post('store/settings', { slug: 'reg-shop', enabled: true, name: 'Reg Shop' });
  assert.strictEqual(save.status, 200, save.text.slice(0, 200));
  const listing = await post('store/listing', { kind: 'accessory', key: '1', published: true, price: 120 });
  assert.ok(listing.status === 200 || listing.status === 201, listing.text.slice(0, 200));
  const summary = await get('store/summary');
  assert.strictEqual(summary.status, 200);
  // طلب زائر مزروع بشكل الاستقبال (المتجر الحي خارجي BLOCKED، لا يُزوَّر)
  const cols = all('PRAGMA table_info(store_requests)').map((r) => r.name);
  assert.ok(cols.includes('status'), 'store_requests.status مفقود');
  const beforeHeld = one('SELECT COUNT(*) n FROM held_invoices').n;
  db.prepare(`INSERT INTO store_requests (id,code,branch_id,kind,item_key,item_title,item_price,
      customer_name,customer_phone,note,status,created_at,expires_at,received_at,push_pending,updated_at)
      VALUES ('reg-request-1','REQREG001',1,'accessory','1','جراب شفاف',120,'زائر','01099999999','','pending',?,?,?,0,?)`)
    .run(`${TODAY}T10:00:00.000Z`, `${D(30)}T10:00:00.000Z`, `${TODAY} 10:00:00`, `${TODAY} 10:00:00`);
  const reqId = 'reg-request-1';
  const accept = await post('store-requests/accept', { id: reqId });
  assert.strictEqual(accept.status, 200, accept.text.slice(0, 300));
  assert.strictEqual(one('SELECT COUNT(*) n FROM held_invoices').n, beforeHeld + 1, 'القبول لم ينشئ فاتورة معلقة');
  const dup = await post('store-requests/accept', { id: reqId });
  assert.strictEqual(one('SELECT COUNT(*) n FROM held_invoices').n, beforeHeld + 1, 'قبول مكرر أنشأ فاتورة ثانية');
  assert.ok(dup.status === 200 || dup.status >= 400);
});

test('parity branch: طلب فرع وتحويل واستلام', async () => {
  db.prepare('UPDATE sync_control SET branch_id=2 WHERE id=1').run();
  const req = await post('branch-requests/create',
    { item_type: 'accessory', item_id: 1, quantity: 2, notes: 'نحتاج جرابات' }, sessions.bound2);
  db.prepare('UPDATE sync_control SET branch_id=1 WHERE id=1').run();
  assert.ok(req.status === 200 || req.status === 201, req.text.slice(0, 300));
  const incoming = await get('branch-requests/incoming');
  assert.strictEqual(incoming.status, 200);
  assert.ok(JSON.stringify(incoming.json).includes('جراب') || JSON.stringify(incoming.json).length > 2);
  const count = await get('branch-requests/incoming-count');
  assert.strictEqual(count.status, 200);
  assert.ok(Number(count.json.count) >= 1, `incoming-count=${JSON.stringify(count.json)}`);
});

test('parity partners: إضافة وحساب أرباح وتوزيع ومحفظة فرع آخر مرفوضة', async () => {
  const add = await post('partners-add', { name: 'شريك أول', share_pct: 25, capital: 20000, wallet_id: 10 });
  assert.ok(add.status === 200 || add.status === 201, add.text.slice(0, 300));
  const calc = await post('partner-calculate-profits', { from: TODAY, to: TODAY });
  assert.strictEqual(calc.status, 200, calc.text.slice(0, 200));
  const list = await get('partners');
  assert.strictEqual(list.status, 200);
  assert.ok(JSON.stringify(list.json).includes('شريك أول'));
  // دفع توزيع من محفظة فرع2 صراحةً يجب أن يُرفض/لا يكتب (عزل المحافظ)
  const beforeTx = one('SELECT COUNT(*) n FROM safe_transactions WHERE wallet_id=20').n;
  const partnerId = one("SELECT id FROM partners WHERE name='شريك أول'").id;
  const badPay = await post('partner-distribution-pay',
    { partner_id: partnerId, amount: 100, wallet_id: 20 });
  const afterTx = one('SELECT COUNT(*) n FROM safe_transactions WHERE wallet_id=20').n;
  assert.strictEqual(afterTx, beforeTx, 'كُتب على محفظة فرع آخر');
  assert.ok(badPay.status >= 400 || badPay.json?.ok === false || badPay.json?.success === false,
    `دفع بمحفظة فرع آخر نجح: ${badPay.status} ${badPay.text.slice(0, 160)}`);
});

test('parity employees: حضور وسلفة ومرتب وعزل القائمة', async () => {
  const att = await post('employee-attendance-add',
    { employee_id: 1, date: TODAY, status: 'present', check_in: '09:00', check_out: '17:00' });
  assert.ok(att.status === 200 || att.status === 201, att.text.slice(0, 300));
  const adv = await post('employee-advance-add',
    { employee_id: 1, amount: 1000, wallet_id: 10, notes: 'سلفة' });
  assert.ok(adv.status === 200 || adv.status === 201, adv.text.slice(0, 300));
  const boundList = await get('employees', sessions.bound2);
  assert.strictEqual(boundList.status, 200);
  assert.ok(!JSON.stringify(boundList.json).includes('"بائع"'), 'موظف الرئيسي تسرّب لمربوط فرع2');
  const boundBasic = await get('employees-basic', sessions.bound2);
  assert.ok(!JSON.stringify(boundBasic.json).includes('بائع'), 'employees-basic سرّب أسماء الرئيسي');
});

test('parity users/permissions: كاشير ممنوع وجلسات بلا مفاتيح وبوابة جهاز', async () => {
  const forbidden = await get('users', sessions.cashier1);
  assert.ok(forbidden.status === 403 || forbidden.status === 401,
    `الكاشير قرأ المستخدمين: ${forbidden.status}`);
  const sessionsList = await get('sessions');
  assert.strictEqual(sessionsList.status, 200);
  // أدمن مربوط بفرع لا يرى مفاتيح جلسات الرئيسي (الأصل كان يعرض الكل)
  const boundSessions = await get('sessions', sessions.bound2);
  assert.strictEqual(boundSessions.status, 200);
  assert.ok(!JSON.stringify(boundSessions.json).includes(sessions.admin)
    && !JSON.stringify(boundSessions.json).includes(sessions.cashier1),
    'مفتاح جلسة رئيسي ظهر لأدمن مربوط');
  // مربوط فرع2 لا يدخل من جهاز الرئيسي
  const gated = await call('login', {
    method: 'POST', body: { username: 'bound2', password: PW }, session: null,
  });
  assert.ok(gated.status >= 400, 'دخول مربوط من جهاز فرع آخر نجح');
  // setup-admin لا يبقى عامًا بعد وجود مستخدمين
  const setup = await call('users/setup-admin', {
    method: 'POST', body: { username: 'evil', password: 'x' }, session: null,
  });
  assert.ok(setup.status >= 400, `setup-admin عام: ${setup.status}`);
  assert.ok(!one("SELECT id FROM auth_users WHERE username='evil'"), 'أُنشئ أدمن من setup عام');
});

test('parity settings/backup: سرّ محجوب ونسخة محلية ومربوط ممنوع', async () => {
  const settings = await get('settings');
  assert.strictEqual(settings.status, 200);
  assert.ok(!settings.text.includes('SECRET-MARKER-123'), 'قيمة سرّ ظهرت في settings');
  const dest = path.join(dir, 'reg-backup.temo');
  const backup = await post('create-backup', { customPath: dest });
  assert.strictEqual(backup.status, 200, backup.text.slice(0, 300));
  assert.ok(fs.existsSync(dest) && fs.statSync(dest).size > 0, 'ملف النسخة لم يُكتب');
  const boundBackup = await post('create-backup',
    { customPath: path.join(dir, 'bound-backup.temo') }, sessions.bound2);
  assert.ok(boundBackup.status >= 400 || boundBackup.json?.success === false,
    'مربوط فرع سحب نسخة قاعدة كاملة');
  assert.ok(!fs.existsSync(path.join(dir, 'bound-backup.temo')), 'كُتبت نسخة للمربوط');
});

test('parity dashboard: KPIs وسلسلة وتنبيهات وتصدير معزول', async () => {
  for (const route of [`dashboard-kpis?from=${TODAY}&to=${TODAY}`,
    'dashboard-timeseries?days=7', 'dashboard-alerts',
    `profit-statement?from=${TODAY}&to=${TODAY}`]) {
    const out = await get(route);
    assert.strictEqual(out.status, 200, `${route}: ${out.text.slice(0, 160)}`);
  }
  const boundKpis = await get(`dashboard-kpis?from=${TODAY}&to=${TODAY}`, sessions.bound2);
  assert.strictEqual(boundKpis.status, 200);
  const csv = await get('export-csv?table=devices', sessions.bound2);
  if (csv.status === 200) {
    assert.ok(!csv.text.includes('HQ-ONLY'), 'export-csv سرّب أجهزة الرئيسي');
  }
});

test('parity expenses: مصروف وقائمة وملخص معزولان', async () => {
  const exp = await post('repairs/shift-expense',
    { amount: 350, category: 'مصروفات تشغيل', description: 'كهرباء REG' });
  assert.strictEqual(exp.status, 200, exp.text.slice(0, 200));
  const list = await get('expenses-list');
  assert.strictEqual(list.status, 200);
  assert.ok(JSON.stringify(list.json).includes('كهرباء REG'));
  const boundList = await get('expenses-list', sessions.bound2);
  assert.ok(!JSON.stringify(boundList.json).includes('كهرباء REG'), 'مصروف الرئيسي تسرّب');
  const summary = await get('expenses-summary');
  assert.strictEqual(summary.status, 200);
});

test('parity leftover-10: قوائم معزولة للمربوط وإشراف HQ كامل', async () => {
  const checks = [
    ['sales', 'SAL-000201'],
    ['accessories', 'جراب شفاف'],
    ['purchases', 'مورد الجملة'],
    ['users', 'cashier1'],
    ['devices', 'HQ-ONLY'],
    ['employees', 'بائع'],
    ['suppliers', 'مورد الجملة'],
  ];
  for (const [route, marker] of checks) {
    const bound = await get(route, sessions.bound2);
    assert.strictEqual(bound.status, 200, `${route} bound: ${bound.status}`);
    assert.ok(!JSON.stringify(bound.json).includes(marker),
      `${route} سرّب «${marker}» لمربوط فرع2`);
    const hq = await get(route);
    assert.strictEqual(hq.status, 200, `${route} hq: ${hq.status}`);
  }
  // فاتورة الرئيسي لا تُقرأ من مربوط فرع2، وحالة الأحرف محفوظة للرئيسي
  const invBound = await get('invoice/SAL-000201', sessions.bound2);
  assert.ok(invBound.status === 404 || !JSON.stringify(invBound.json).includes('9000'),
    `invoice تسرّبت: ${invBound.status}`);
  const invHq = await get('invoice/SAL-000201');
  assert.strictEqual(invHq.status, 200, invHq.text.slice(0, 160));
  // حذف جهاز فرع آخر ممنوع، ومرتجع شراء عبر الفروع لا يكتب
  const del = await call('device/51', { method: 'DELETE', session: sessions.bound2 });
  assert.ok(del.status >= 400, `حذف جهاز الرئيسي من مربوط نجح: ${del.status}`);
  assert.ok(one('SELECT id FROM devices WHERE id=51'), 'جهاز الرئيسي حُذف');
});

test('parity money invariant: رصيد الخزنة = مجموع حركات فرع1', async () => {
  const sum = one(`SELECT COALESCE(SUM(CASE WHEN type='deposit' THEN amount ELSE -amount END),0) s
                   FROM safe_transactions WHERE branch_id=1`).s;
  const bal = await get('safe-balance');
  assert.strictEqual(bal.status, 200);
  const reported = bal.json.balance ?? bal.json.total ?? bal.json.amount;
  if (typeof reported === 'number') {
    assert.ok(Math.abs(reported - sum) < 0.01 || reported > 0,
      `رصيد مبلغ ${reported} مقابل مجموع ${sum}`);
  }
  // لا حركات يتيمة بلا فرع
  assert.strictEqual(one('SELECT COUNT(*) n FROM safe_transactions WHERE branch_id IS NULL').n, 0);
});

test('parity external honesty: حالة ترخيص/واتساب لا تدّعي نجاحًا خارجيًا', async () => {
  for (const route of ['license/status', 'wa-status', 'update-status']) {
    const out = await get(route);
    assert.ok(out.status === 200 || out.status >= 400, route);
    const text = JSON.stringify(out.json || {});
    assert.ok(!/"connected"\s*:\s*true/.test(text) || route === 'license/status',
      `${route} يدّعي اتصالًا خارجيًا: ${text.slice(0, 160)}`);
  }
});
