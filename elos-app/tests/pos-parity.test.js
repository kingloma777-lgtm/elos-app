'use strict';
/**
 * مطابقة POS/مبيعات/عملاء/أقساط — إصلاحات إعادة فحص 2026-12-17:
 *   D1 المرتجع المجمّع: واجهة مملوكة (overlay) على client-returnable-items
 *      + return-invoice — تنفيذ متعدد الفواتير، نقدي/آجل، تالف بلا
 *      إعادة مخزون، تكرار بنفس مفتاح التكرار بلا خصم ثانٍ، عزل فرع.
 *   D2 إشعار واتساب الدفعة: نص نقي بالمبلغ والمتبقي من new_balance،
 *      واختيارات POS/عملاء/خزنة محقونة — الإرسال طابور/يدوي صادق.
 *   D3 حقول المتجر: show_* والوصف وتحديد الكل وترقيم الطلبات.
 * ذاتية الاحتواء: قاعدة مؤقتة، بلا شبكة، بلا بيانات إنتاج.
 */
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { tempDir, dbPaths, cleanup } = require('./helpers');
const { bulk, wa } = require('../src/owned-ui/pos-parity/pos-parity');

const ROOT = path.join(__dirname, '..');
const B = (f) => require(path.join(ROOT, 'src', 'backend', f));
const { AppDatabase } = require(path.join(ROOT, 'src', 'db'));
const { createViews } = require(path.join(ROOT, 'src', 'main', 'db-views'));
const { createAuth } = require(path.join(ROOT, 'src', 'main', 'auth'));
const { createElosDb } = require(path.join(ROOT, 'src', 'main', 'elos-db'));

const PW = 'PosParity123!';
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
const one = (sql, ...p) => db.prepare(sql).get(...p);
const all = (sql, ...p) => db.prepare(sql).all(...p);

function boot() {
  dir = tempDir('elos-pos-parity-');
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
  run("INSERT OR REPLACE INTO warehouses (id,name,type,is_storage_only,is_active,branch_id) VALUES (1,'المخزن الرئيسي','main',0,1,1),(2,'مخزن فرع2','main',0,1,2)");
  run("INSERT OR REPLACE INTO payment_wallets (id,name,type,is_default,is_active,branch_id) VALUES (10,'درج','cash',1,1,1),(12,'محفظة','mobile_wallet',1,1,1)");
  run("INSERT OR REPLACE INTO clients (id,name,phone,branch_id,is_active,credit_limit,visit_count,loyalty_points,opening_balance) VALUES (1,'عميل جملة','01000000001',1,1,0,0,0,0),(2,'عميل بلا رقم','',1,1,0,0,0,0)");
  run(`INSERT OR REPLACE INTO accessories (id,name,category,purchase_price,sale_price,sell_price,quantity,barcode,sku,branch_id) VALUES
    (1,'جراب','عام',50,120,120,10,'ACC-1','SKU-1',1),
    (2,'كابل','عام',20,50,50,10,'ACC-2','SKU-2',1),
    (3,'سماعة','عام',40,100,100,10,'ACC-3','SKU-3',1),
    (4,'جراب فرع2 السري','عام',40,90,90,5,'ACC-B2-SECRET','SKU-B2',2)`);
  for (const [type, prefix] of [['sale', 'SAL-'], ['return', 'RET-'], ['accessory_sale', 'ACC-']]) {
    run('INSERT OR IGNORE INTO invoice_counters (branch_id,type,prefix,last_number,padding) VALUES (1,?,?,200,6)', type, prefix);
  }
  // درج وخزنة ممولان — المرتجع النقدي يخرج من الدرج، والتحصيل من الخزنة يدخلها.
  run(`INSERT INTO cash_ledger (kind,amount,ref,note,wallet_type,wallet_id,branch_id,created_at)
       VALUES ('in',100000,'opening','تمويل درج','cash',10,1,datetime('now','localtime'))`);
  run(`INSERT INTO safe_transactions (type,amount,category,payment_method,wallet_type,wallet_id,branch_id,created_at)
       VALUES ('deposit',100000,'رصيد افتتاحي','cash','cash',10,1,datetime('now','localtime'))`);
}

async function login(username) {
  const out = await call('login', { method: 'POST', body: { username, password: PW }, session: null });
  assert.strictEqual(out.status, 200, `login ${username}: ${out.text.slice(0, 200)}`);
  return out.json.sessionId;
}

async function saleAccessory(invoice, accessoryId, qty, unit, paid, method) {
  const res = await post('pos-checkout', {
    invoice_number: invoice, client_id: 1,
    customer_name: 'عميل جملة', customer_phone: '01000000001',
    items: [{
      kind: 'accessory', accessory_id: accessoryId, quantity: qty, unit_price: unit,
      discount: 0, total_price: qty * unit, extra_fees: 0, paid_amount: paid,
      payment_method: method,
      payment_methods: paid > 0 ? [{ method: 'cash', amount: paid, wallet_id: 10 }] : [],
    }],
  });
  assert.strictEqual(res.status, 200, `${invoice}: ${res.text.slice(0, 300)}`);
  return res.json;
}

before(async () => {
  boot();
  seed();
  ctx.auth.createUser({ username: 'admin', password: PW, fullName: 'المدير', role: 'admin' });
  ctx.auth.createUser({ username: 'manager1', password: PW, fullName: 'مدير قراءة', role: 'manager' });
  sessions.admin = await login('admin');
  sessions.manager1 = await login('manager1');
  // ثلاث فواتير للعميل نفسه: نقديتان وآجلة (مدفوع مقدّم 60 من 300)
  await saleAccessory('SAL-B1', 1, 4, 120, 480, 'cash');
  await saleAccessory('SAL-B2', 2, 2, 50, 100, 'cash');
  await saleAccessory('SAL-B3', 3, 3, 100, 60, 'deferred');
  // بيعة فرع تاني لنفس العميل — لا تظهر في قائمة فرع الجهاز (عزل مقصود)
  db.prepare(`INSERT INTO accessory_movements
    (accessory_id,type,quantity,quantity_before,quantity_after,unit_price,total_price,paid_amount,payment_method,client_id,invoice_number,branch_id,returned_quantity,created_at)
    VALUES (4,'sale',-1,5,4,90,90,90,'cash',1,'SAL-B9',2,0,datetime('now','localtime'))`).run();
});

after(() => {
  try { appDb.close(); } catch (_e) { /* مغلقة */ }
  cleanup(dir);
});

// ── منطق نقي ──
test('pos-parity bulk pure: فلترة بالكود/الاسم ومسح يعلّم أول متاح', () => {
  const items = [
    { item_type: 'accessory', sale_id: 1, item_name: 'جراب', invoice_number: 'SAL-1', available: 2, unit_refund: 120, codes: ['ACC-1'] },
    { item_type: 'accessory', sale_id: 2, item_name: 'كابل', invoice_number: 'SAL-2', available: 1, unit_refund: 50, codes: ['ACC-2'] },
  ];
  assert.strictEqual(bulk.filterItems(items, 'acc-1').length, 1);
  assert.strictEqual(bulk.filterItems(items, 'كاب').length, 1);
  assert.strictEqual(bulk.filterItems(items, 'SAL-').length, 2);
  assert.deepStrictEqual(bulk.pickByCode(items, {}, 'ACC-1'), { key: 'accessory:1', qty: 1 });
  assert.deepStrictEqual(bulk.pickByCode(items, { 'accessory:1': 2 }, 'ACC-1'),
    { error: 'كل الكمية اللي بالكود ده متعلّمة خلاص' });
  assert.ok(bulk.pickByCode(items, {}, 'NOPE').error);
  assert.ok(bulk.pickByCode(items, {}, '').error);
});

test('pos-parity bulk pure: تجميع الطلبات نقدي/آجل لكل فاتورة ومفاتيح تكرار', () => {
  const lines = [
    { key: 'accessory:1', item_type: 'accessory', sale_id: 1, invoice_number: 'SAL-1', return_quantity: 2, refund: 240, deferred: false },
    { key: 'accessory:2', item_type: 'accessory', sale_id: 2, invoice_number: 'SAL-1', return_quantity: 1, refund: 50, deferred: true, paid_part: 10 },
    { key: 'accessory:3', item_type: 'accessory', sale_id: 3, invoice_number: 'SAL-2', return_quantity: 1, refund: 100, deferred: false },
  ];
  const reqs = bulk.buildRequests(lines, {
    batchKey: 'BATCH1', reason: 'عيب', walletType: 'cash', walletId: 10,
    restock: { 'accessory:3': false },
  });
  assert.strictEqual(reqs.length, 3, 'نفس الفاتورة نقدي وآجل طلبان منفصلان');
  const deferred = reqs.find((r) => r.deferred);
  assert.strictEqual(deferred.body.wallet_id, null, 'الآجل بلا محفظة');
  assert.strictEqual(deferred.body.is_deferred_return, true);
  assert.strictEqual(deferred.body.idempotency_key, 'BATCH1:SAL-1:d');
  const damaged = reqs.find((r) => r.invoice_number === 'SAL-2');
  assert.strictEqual(damaged.body.items[0].restock, false);
  assert.strictEqual(damaged.body.restock, false);
  const s = bulk.summarize(lines.map((l) => ({ ...l, paid_unit: 0 })));
  assert.strictEqual(s.pieces, 4);
  assert.strictEqual(s.cashTotal, 340);
  assert.strictEqual(s.deferredTotal, 50);
});

test('pos-parity bulk pure: فشل جزئي يسمّي الفاشل والناجح يبقى', async () => {
  const reqs = [
    { invoice_number: 'SAL-1', deferred: false, lines: [{ item_name: 'جراب', invoice_number: 'SAL-1', return_quantity: 1, refund: 120 }], body: {} },
    { invoice_number: 'SAL-2', deferred: false, lines: [{ item_name: 'كابل', invoice_number: 'SAL-2', return_quantity: 1, refund: 50 }], body: {} },
  ];
  let n = 0;
  const result = await bulk.run(async () => {
    n += 1;
    return n === 1 ? { ok: true, data: { total_refund: 120, return_invoice_number: 'RET-1' } }
      : { ok: false, error: 'رصيد الدرج لا يكفي' };
  }, reqs);
  const out = bulk.outcome(result);
  assert.strictEqual(out.summary.pieces, 1);
  assert.strictEqual(out.summary.cashTotal, 120);
  assert.strictEqual(out.failedLines.length, 1);
  assert.strictEqual(out.failedLines[0].error, 'رصيد الدرج لا يكفي');
  const msg = bulk.buildMessage({
    shop: 'محل', customerName: 'عميل', reason: 'عيب', lines: out.lines, summary: out.summary,
  });
  assert.ok(msg.includes('جراب') && msg.includes('المبلغ المسترد: 120'));
});

test('pos-parity wa pure: إيصال دفعة بالمتبقي أو سداد كامل وطريقة الدفع', () => {
  const partial = wa.buildClientPaymentWaText({
    shopName: 'محل', clientName: 'عميل', amount: 30, remaining: 50, method: 'mobile_wallet',
  });
  assert.ok(partial.includes('المبلغ المستلم: 30.00 ج.م'));
  assert.ok(partial.includes('محفظة إلكترونية'));
  assert.ok(partial.includes('المتبقي عليك: 50.00 ج.م'));
  const full = wa.buildClientPaymentWaText({ shopName: 'محل', amount: 50, remaining: 0, method: 'cash' });
  assert.ok(full.includes('تم سداد المديونية بالكامل'));
  assert.ok(!full.includes('المتبقي عليك'));
  const bank = wa.buildClientPaymentWaText({ amount: 10, remaining: 0.001, method: 'bank', closing: 'أهلًا' });
  assert.ok(bank.includes('بنك / انستاباي') && bank.includes('أهلًا'));
  assert.notStrictEqual(wa.paymentRef(1), wa.paymentRef(2));
});

// ── توصيل الواجهة المملوكة ──
test('pos-parity wiring: حقن في POS/عملاء/خزنة وallowlist وجسر إطار بلا fetch', () => {
  const main = fs.readFileSync(path.join(ROOT, 'src/main/main.js'), 'utf8');
  assert.ok(main.includes("'pos-parity.js': 'pos-parity'"));
  assert.ok(main.includes("rel === '/pos.html' || rel === '/clients.html' || rel === '/safe.html'"));
  assert.ok(main.includes('<script src="app://elos/__owned/pos-parity.js"></script>'));
  for (const r of ['client-returnable-items', 'return-invoice', 'clients']) {
    assert.ok(main.includes(`'${r}'`), `allowlist بلا ${r}`);
  }
  assert.ok(main.includes("'authBridge', 'printBridge', 'elosHeld', 'storeBridge'"),
    'storeBridge لا يصل إطارات POS/عملاء/خزنة');
  const ui = fs.readFileSync(path.join(ROOT, 'src/owned-ui/pos-parity/pos-parity.js'), 'utf8');
  assert.ok(!/\bfetch\s*\(/.test(ui), 'fetch في الكود المملوك يكسر بوابة الشبكة');
  assert.ok(!/https?:\/\//.test(ui), 'رابط خارجي حرفي في الكود المملوك');
  for (const id of ['btnOpenBulkReturn', 'bulkReturnModal', 'bulkReturnClientSearch',
    'bulkReturnClientResults', 'bulkReturnClientChip', 'bulkReturnCode', 'bulkReturnFilter',
    'bulkReturnList', 'bulkReturnOnlySel', 'bulkReturnReason', 'bulkReturnWallet',
    'bulkReturnWalletBox', 'bulkReturnSummary', 'bulkReturnMsg', 'bulkReturnConfirm',
    'bulkReturnWork', 'receiveClientWhatsapp', 'receiveClientWhatsappLabel',
    'receiveClientWhatsappNote', 'paymentWhatsapp', 'paymentWhatsappLabel',
    'paymentWhatsappNote', 'depositClientWhatsapp', 'depositClientWhatsappLabel',
    'depositClientWhatsappNote']) {
    assert.ok(ui.includes(id), `معرّف 4.3.1 مفقود: ${id}`);
  }
  for (const fn of ['openBulkReturnModal', 'closeBulkReturnModal', 'confirmBulkReturn',
    'bulkReturnChangeClient', 'renderBulkReturnClients', 'renderBulkReturnList',
    'onReceiveClientWhatsappToggle']) {
    assert.ok(ui.includes(`window.${fn}`), `معالج مفقود: ${fn}`);
  }
  // صدق الإرسال: طابور أو فتح يدوي أو تحذير — لا ادعاء إرسال متصل
  assert.ok(ui.includes('دخل طابور إرسال واتساب'));
  assert.ok(ui.includes('جارٍ فتح واتساب يدويًا'));
  assert.ok(ui.includes('إشعار الواتساب ماتبعتش'));
});

// ── مرتجع مجمّع على الروتات الحقيقية ──
test('pos-parity bulk e2e: قائمة قابلة للإرجاع معزولة بالفرع وبلا تسريب فرع2', async () => {
  const res = await get('client-returnable-items?client_id=1');
  assert.strictEqual(res.status, 200, res.text.slice(0, 300));
  const items = res.json.items;
  assert.strictEqual(items.length, 3, JSON.stringify(items.map((i) => i.invoice_number)));
  assert.ok(!res.text.includes('SAL-B9') && !res.text.includes('ACC-B2-SECRET')
    && !res.text.includes('فرع2 السري'), 'تسرّبت بيعة/كود فرع تاني');
  const deferred = items.find((i) => i.invoice_number === 'SAL-B3');
  assert.strictEqual(deferred.deferred, true);
  assert.strictEqual(deferred.available, 3);
  assert.strictEqual(deferred.unit_refund, 80, '(300-60)/3');
  assert.strictEqual(deferred.paid_unit, 20);
  const bad = await get('client-returnable-items?client_id=99999');
  assert.strictEqual(bad.status, 404);
  const noId = await get('client-returnable-items');
  assert.strictEqual(noId.status, 400);
});

test('pos-parity bulk e2e: تنفيذ متعدد الفواتير نقدي+آجل+تالف وثوابت مال/مخزون/درج', async () => {
  const list = (await get('client-returnable-items?client_id=1')).json.items;
  const byInvoice = (inv) => list.find((i) => i.invoice_number === inv);
  const sel = {};
  sel[bulk.keyOf(byInvoice('SAL-B1'))] = 2;
  sel[bulk.keyOf(byInvoice('SAL-B2'))] = 1;
  sel[bulk.keyOf(byInvoice('SAL-B3'))] = 2;
  const lines = bulk.selectedLines(list, sel);
  const s = bulk.summarize(lines);
  assert.strictEqual(s.pieces, 5);
  assert.strictEqual(s.invoices, 3);
  assert.strictEqual(s.cashTotal, 290, '2×120 + 1×50');
  assert.strictEqual(s.deferredTotal, 160, '2×80');
  assert.strictEqual(s.deferredPaid, 40, '2×20 مدفوع مقدّم لا يُرد');

  const cashOutBefore = one("SELECT COALESCE(SUM(amount),0) s FROM cash_ledger WHERE kind='out'").s;
  const requests = bulk.buildRequests(lines, {
    batchKey: 'pos-parity-batch-1', reason: 'عيب صناعة', walletType: 'cash', walletId: 10,
    restock: { [bulk.keyOf(byInvoice('SAL-B2'))]: false },
  });
  assert.strictEqual(requests.length, 3);
  const api = async (body) => {
    const r = await post('return-invoice', body);
    return r.status === 200
      ? { ok: true, data: r.json }
      : { ok: false, error: (r.json && r.json.error) || r.text };
  };
  const result = await bulk.run(api, requests);
  assert.deepStrictEqual(result.failed, [], JSON.stringify(result.failed));
  const out = bulk.outcome(result);
  assert.strictEqual(out.summary.cashTotal, 290);
  assert.strictEqual(out.summary.deferredTotal, 160);

  // مخزون: جراب 10-4+2=8 · كابل تالف 10-2+0=8 · سماعة 10-3+2=9
  assert.strictEqual(one('SELECT quantity FROM accessories WHERE id=1').quantity, 8);
  assert.strictEqual(one('SELECT quantity FROM accessories WHERE id=2').quantity, 8, 'التالف رجع المخزون');
  assert.strictEqual(one('SELECT quantity FROM accessories WHERE id=3').quantity, 9);
  // درج: خرج النقدي فقط 290، والآجل لم يُخرج فلوسًا
  const cashOutAfter = one("SELECT COALESCE(SUM(amount),0) s FROM cash_ledger WHERE kind='out'").s;
  assert.strictEqual(cashOutAfter - cashOutBefore, 290);
  // مديونية العميل: 240 - 160 = 80
  const client = await get('clients?id=1');
  assert.strictEqual(Math.round(Number(client.json.balance) * 100) / 100, 80, JSON.stringify(client.json));

  // إعادة إرسال نفس الدفعة بنفس المفاتيح: لا خصم ولا مخزون ثانٍ
  const again = await bulk.run(api, requests);
  assert.strictEqual(one('SELECT quantity FROM accessories WHERE id=1').quantity, 8, 'تكرار أعاد مخزونًا');
  assert.strictEqual(one('SELECT quantity FROM accessories WHERE id=3').quantity, 9);
  assert.strictEqual(one("SELECT COALESCE(SUM(amount),0) s FROM cash_ledger WHERE kind='out'").s,
    cashOutAfter, 'تكرار خصم من الدرج ثانية');
  assert.ok(again.done.length + again.failed.length === 3);
});

test('pos-parity bulk e2e: مدير قراءة فقط لا ينفّذ مرتجعًا ولا تتغير الحسابات', async () => {
  const list = await get('client-returnable-items?client_id=1', sessions.manager1);
  assert.strictEqual(list.status, 200, 'قراءة المبيعات للمدير');
  const cashBefore = one("SELECT COALESCE(SUM(amount),0) s FROM cash_ledger WHERE kind='out'").s;
  const denied = await post('return-invoice', {
    invoice_number: 'SAL-B1', idempotency_key: 'pos-parity-manager-1', reason: 'عيب',
    items: [{ sale_id: list.json.items[0].sale_id, item_type: 'accessory', return_quantity: 1 }],
    wallet_type: 'cash', wallet_id: 10,
  }, sessions.manager1);
  assert.ok(denied.status === 401 || denied.status === 403, `مدير قراءة نفّذ مرتجعًا: ${denied.status}`);
  assert.strictEqual(one("SELECT COALESCE(SUM(amount),0) s FROM cash_ledger WHERE kind='out'").s, cashBefore);
});

// ── تحصيل + new_balance ──
test('pos-parity payment: new_balance من السيرفر ودرج POS مقابل خزنة العملاء', async () => {
  // المتبقي بعد المرتجع المجمّع 80
  const drawerInBefore = one("SELECT COALESCE(SUM(amount),0) s FROM cash_ledger WHERE kind='in' AND ref LIKE '%client%'").s;
  const pay1 = await post('clients-payment', {
    client_id: 1, amount: 30, payment_method: 'cash', wallet_type: 'cash', wallet_id: 10, from_pos: true,
  });
  assert.strictEqual(pay1.status, 200, pay1.text.slice(0, 300));
  assert.strictEqual(Math.round(pay1.json.new_balance * 100) / 100, 50);
  const text = wa.buildClientPaymentWaText({
    shopName: 'محل', clientName: 'عميل جملة', amount: 30, remaining: pay1.json.new_balance, method: 'cash',
  });
  assert.ok(text.includes('المتبقي عليك: 50.00 ج.م'));
  assert.ok(one("SELECT COALESCE(SUM(amount),0) s FROM cash_ledger WHERE kind='in' AND ref LIKE '%client%'").s >= drawerInBefore);

  const safeBefore = one("SELECT COALESCE(SUM(amount),0) s FROM safe_transactions WHERE type='deposit'").s;
  const pay2 = await post('clients-payment', {
    client_id: 1, amount: 50, payment_method: 'cash', wallet_type: 'cash', wallet_id: 10,
  });
  assert.strictEqual(pay2.status, 200, pay2.text.slice(0, 300));
  assert.strictEqual(Math.round(pay2.json.new_balance * 100) / 100, 0);
  assert.ok(wa.buildClientPaymentWaText({ amount: 50, remaining: pay2.json.new_balance })
    .includes('تم سداد المديونية بالكامل'));
  assert.ok(one("SELECT COALESCE(SUM(amount),0) s FROM safe_transactions WHERE type='deposit'").s > safeBefore,
    'تحصيل صفحة العملاء لم يدخل الخزنة');

  const over = await post('clients-payment', {
    client_id: 1, amount: 10, payment_method: 'cash', wallet_type: 'cash', wallet_id: 10,
  });
  assert.ok(over.status >= 400, 'تحصيل فوق الرصيد نجح');
});

// ── حقول المتجر ──
test('pos-parity store: show_* ووصف وتحديد الكل وترقيم طلبات في الواجهة والباك إند', async () => {
  const html = fs.readFileSync(path.join(ROOT, 'src/owned-ui/store/store.html'), 'utf8');
  const js = fs.readFileSync(path.join(ROOT, 'src/owned-ui/store/store.js'), 'utf8');
  for (const name of ['show_new', 'show_used', 'show_accessories', 'show_parts']) {
    assert.ok(html.includes(`name="${name}"`), `حقل متجر مفقود: ${name}`);
    assert.ok(js.includes(`f.elements.${name}.checked`), `${name} لا يُقرأ/يُحفظ`);
  }
  for (const id of ['selectAll', 'reqPrev', 'reqNext', 'reqPageInfo', 'copySlug', 'logoHint', 'settingsDirty']) {
    assert.ok(html.includes(`id="${id}"`), `عنصر متجر مفقود: ${id}`);
  }
  assert.ok(js.includes('photoDesc') && js.includes('description: description.trim()'),
    'وصف المنتج لا يُحفظ من مودال الصور');
  assert.ok(js.includes("page=' + reqPage"), 'طلبات الحجز بلا ترقيم');

  const save = await post('store/settings', {
    company: {
      enabled: true, slug: 'pos-parity-shop', name: 'محل', color: '#123456',
      whatsapp: '01000000001', about: '', facebook: '', instagram: '',
      hide_prices: false, show_new: true, show_used: false,
      show_accessories: true, show_parts: false,
    },
    branch: { visible: true, address: '', hours: '', whatsapp: '', map_url: '' },
  });
  assert.strictEqual(save.status, 200, save.text.slice(0, 300));
  const read = await get('store/settings');
  assert.strictEqual(read.json.company.show_used, false);
  assert.strictEqual(read.json.company.show_parts, false);
  assert.strictEqual(read.json.company.show_new, true);

  const listing = await post('store/listing', {
    kind: 'accessory', key: '1', published: true, description: 'جراب شفاف ضد الصدمات',
  });
  assert.strictEqual(listing.status, 200, listing.text.slice(0, 300));
  const items = await get('store/items?section=accessories&page=1&page_size=50');
  const item = items.json.items.find((i) => i.key === '1');
  assert.ok(item, 'المنتج غير ظاهر في قائمة المتجر');
  assert.strictEqual(item.description, 'جراب شفاف ضد الصدمات');
  assert.strictEqual(item.base_price, 120, 'سعر البيع لا يصل الشاشة');
});
