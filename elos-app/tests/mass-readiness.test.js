'use strict';

/**
 * ELOS-MASS-PRODUCTION-READINESS-01 — انحدار الإصلاحات:
 * قبض/صرف الحساب (كان زرًا ميّتًا 501)، أسماء API الغائبة،
 * حملات واتساب المحلية الصادقة، وعزل فروع حذف البيعة/القيد.
 * بيانات اصطناعية معزولة فقط.
 */

const test = require('node:test');
const assert = require('node:assert');

const { AppDatabase } = require('../src/db');
const { SliceBackend } = require('../src/backend/slice');
const { SettingsBackend } = require('../src/backend/settings');
const { ClientBackend } = require('../src/backend/clients');
const { SupplierBackend } = require('../src/backend/suppliers');
const { SalesOpsBackend } = require('../src/backend/sales-ops');
const { DebtorBackend } = require('../src/backend/debtors');
const { createViews } = require('../src/main/db-views');
const { createAuth } = require('../src/main/auth');
const { createElosDb } = require('../src/main/elos-db');
const { clientBalanceSQL } = require('../src/main/balance-sql');
const { tempDir, dbPaths, cleanup } = require('./helpers');

async function fresh(fn) {
  const dir = tempDir('elos-mass-');
  const { dbPath, metaPath } = dbPaths(dir);
  const app = new AppDatabase({ dbPath, metaPath });
  app.open();
  const d = app.db;
  d.prepare("INSERT INTO branches (id, code, name, is_hq, is_active) VALUES (1,'HQ','الرئيسية',1,1),(2,'B2','فرع ٢',0,1)").run();
  d.prepare('INSERT OR IGNORE INTO sync_control (id, branch_id) VALUES (1, 1)').run();
  d.prepare("INSERT INTO settings (branch_id, key, value, category) VALUES (0,'currency','EGP','general'),(0,'decimal_places','2','general')").run();

  const slice = new SliceBackend({ db: app });
  slice.provision();
  const settings = new SettingsBackend({ db: app });
  const views = createViews({ app });
  const clients = new ClientBackend({ db: app });
  const suppliers = new SupplierBackend({ db: app, views });
  const salesOps = new SalesOpsBackend({ db: app, views });
  const debtors = new DebtorBackend({ db: app, views });
  const auth = createAuth({ app });
  auth.provision();
  auth.createUser({ username: 'owner', password: 'owner-1234', role: 'admin' });
  auth.createUser({ username: 'viewer1', password: 'viewer-1234', role: 'viewer' });

  const ctx = { app, slice, settings, views, clients, suppliers, salesOps, debtors, auth };
  const handle = createElosDb({ backend: () => ctx, counter: () => {} });
  const sid = auth.login({ username: 'owner', password: 'owner-1234' }).sessionId;
  const vid = auth.login({ username: 'viewer1', password: 'viewer-1234' }).sessionId;

  const call = async (route, method = 'GET', body = null, as = sid) => {
    const res = await handle({
      url: `elos-db://${route}`,
      method,
      text: async () => (body === null ? '' : JSON.stringify(body)),
      headers: new Map(as ? [['x-session-id', as]] : []),
    });
    return { status: res.status, body: await res.json() };
  };
  const addClient = async (name = 'عميل قبض') => {
    const res = await call('clients-add', 'POST', { name });
    assert.strictEqual(res.status, 200, JSON.stringify(res.body));
    return res.body.id;
  };
  const balanceOf = (clientId) => Number(d.prepare(
    `SELECT ${clientBalanceSQL('c')} AS b FROM clients c WHERE c.id = ?`
  ).get(clientId).b) || 0;
  const fundSafe = (amount) => {
    d.prepare(`INSERT INTO safe_transactions(type, amount, category, description, payment_method, wallet_type, created_by, branch_id)
      VALUES ('deposit', ?, 'إيداع', 'تمويل', 'cash', 'cash', 'owner', 1)`).run(amount);
  };

  try {
    return await fn({ app, d, call, sid, vid, addClient, balanceOf, fundSafe });
  } finally {
    app.close();
    cleanup(dir);
  }
}

test('mass: قبض عميل يحرّك الخزنة والرصيد المشتق، والصرف يعكسه', async () => {
  await fresh(async ({ d, call, addClient, balanceOf }) => {
    const id = await addClient();
    await call('account-adjustment-add', 'POST', {
      account_type: 'client', account_id: id, amount: 1000, effect: 'increase', description: 'دين',
    });
    assert.strictEqual(balanceOf(id), 1000);
    const r = await call('account-receipt', 'POST', {
      account_type: 'client', account_id: id, amount: 400, wallet_type: 'cash', notes: 'دفعة عربية',
    });
    assert.strictEqual(r.status, 200, JSON.stringify(r.body));
    assert.strictEqual(r.body.ok, true);
    assert.strictEqual(balanceOf(id), 600);
    const safe = d.prepare("SELECT * FROM safe_transactions WHERE reference_type='client_payment' AND reference_id=?").get(id);
    assert.strictEqual(safe.sub_type, 'client_receipt');
    assert.strictEqual(safe.description, 'دفعة عربية');

    const x = await call('account-disbursement', 'POST', {
      account_type: 'client', account_id: id, amount: 150, wallet_type: 'cash',
    });
    assert.strictEqual(x.status, 200, JSON.stringify(x.body));
    assert.strictEqual(balanceOf(id), 750);
  });
});

test('mass: صرف فوق رصيد المحفظة يُرفض بلا كتابة، ومدخلات فاسدة 400', async () => {
  await fresh(async ({ d, call, addClient }) => {
    const id = await addClient();
    const before = d.prepare('SELECT COUNT(*) c FROM safe_transactions').get().c;
    const over = await call('account-disbursement', 'POST', {
      account_type: 'client', account_id: id, amount: 99999, wallet_type: 'cash',
    });
    assert.strictEqual(over.status, 400, JSON.stringify(over.body));
    assert.strictEqual(d.prepare('SELECT COUNT(*) c FROM safe_transactions').get().c, before);
    for (const body of [
      { account_type: 'x', account_id: id, amount: 10 },
      { account_type: 'client', account_id: id, amount: 0 },
      { account_type: 'client', account_id: id, amount: -5 },
      { account_type: 'client', account_id: id, amount: 1e15 },
      { account_type: 'client', account_id: id, amount: 10, wallet_type: 'nope' },
    ]) {
      const res = await call('account-receipt', 'POST', body);
      assert.strictEqual(res.status, 400, JSON.stringify(body));
    }
    const ghost = await call('account-receipt', 'POST', { account_type: 'client', account_id: 999999, amount: 10 });
    assert.strictEqual(ghost.status, 404);
  });
});

test('mass: حساب فرع آخر 404 في القبض/الصرف، والمشاهد ممنوع', async () => {
  await fresh(async ({ d, call, vid }) => {
    const other = d.prepare("INSERT INTO clients (name, branch_id, is_active) VALUES ('عميل فرع آخر', 2, 1)").run().lastInsertRowid;
    const res = await call('account-receipt', 'POST', { account_type: 'client', account_id: Number(other), amount: 10 });
    assert.strictEqual(res.status, 404, JSON.stringify(res.body));
    const sup2 = d.prepare("INSERT INTO suppliers (name, branch_id, balance) VALUES ('مورد فرع آخر', 2, 0)").run().lastInsertRowid;
    const res2 = await call('account-disbursement', 'POST', { account_type: 'supplier', account_id: Number(sup2), amount: 10 });
    assert.strictEqual(res2.status, 404);
    const own = d.prepare("INSERT INTO clients (name, branch_id, is_active) VALUES ('عميلنا', 1, 1)").run().lastInsertRowid;
    const denied = await call('account-receipt', 'POST', { account_type: 'client', account_id: Number(own), amount: 10 }, vid);
    assert.strictEqual(denied.status, 403, JSON.stringify(denied.body));
  });
});

test('mass: قبض/صرف مورد يحرّك الرصيد المخزّن والدفتر والخزنة معًا', async () => {
  await fresh(async ({ d, call, fundSafe }) => {
    fundSafe(5000);
    const sup = d.prepare("INSERT INTO suppliers (name, branch_id, balance) VALUES ('مورد قبض', 1, 1000)").run().lastInsertRowid;
    const r = await call('account-receipt', 'POST', { account_type: 'supplier', account_id: Number(sup), amount: 300 });
    assert.strictEqual(r.status, 200, JSON.stringify(r.body));
    assert.strictEqual(r.body.balance_after, 1300);
    const x = await call('account-disbursement', 'POST', { account_type: 'supplier', account_id: Number(sup), amount: 500 });
    assert.strictEqual(x.body.balance_after, 800);
    assert.strictEqual(d.prepare('SELECT balance FROM suppliers WHERE id=?').get(sup).balance, 800);
    const rows = d.prepare('SELECT type, amount, balance_after FROM supplier_transactions WHERE supplier_id=? ORDER BY id').all(sup);
    assert.deepStrictEqual(rows.map((r2) => [r2.type, r2.amount, r2.balance_after]),
      [['receipt', 300, 1300], ['payment', 500, 800]]);
    const safe = d.prepare("SELECT reference_type FROM safe_transactions WHERE reference_id=? AND reference_type LIKE 'supplier_%' ORDER BY id").all(sup);
    assert.deepStrictEqual(safe.map((s) => s.reference_type), ['supplier_receipt', 'supplier_disbursement']);
  });
});

test('mass: أسماء API الغائبة تردّ بلا 501 (أرصدة/جلسة/ملخص)', async () => {
  await fresh(async ({ call }) => {
    for (const route of ['check-cash-balance?amount=10', 'drawer-guard-balance?type=cash', 'wallet-balance?type=cash', 'summary', 'session']) {
      const res = await call(route);
      assert.strictEqual(res.status, 200, `${route}: ${JSON.stringify(res.body)}`);
    }
    const sess = await call('session');
    assert.strictEqual(sess.body.user.username, 'owner');
    const anon = await call('session', 'GET', null, null);
    assert.strictEqual(anon.status, 401);
  });
});

test('mass: cancel-sale يلغي مرة واحدة ويردّ الدرج ويرجع الجهاز', async () => {
  await fresh(async ({ d, call }) => {
    const dev = d.prepare("INSERT INTO devices (type, model, status, branch_id, purchase_cost) VALUES ('phone','X','sold',1,100)").run().lastInsertRowid;
    const sale = d.prepare(`INSERT INTO sales (device_id, sell_price, paid_now, payment_method, status, branch_id, invoice_number)
      VALUES (?, 1000, 1000, 'cash', 'completed', 1, 'SAL-TEST-1')`).run(dev).lastInsertRowid;
    d.prepare(`INSERT INTO cash_ledger (kind, amount, ref, note, wallet_type, branch_id)
      VALUES ('in', 1000, 'sale', ?, 'cash', 1)`).run(`بيع - فاتورة#${sale}`);
    const r = await call('cancel-sale', 'POST', { sale_id: Number(sale) });
    assert.strictEqual(r.status, 200, JSON.stringify(r.body));
    assert.strictEqual(d.prepare('SELECT status FROM sales WHERE id=?').get(sale).status, 'cancelled');
    assert.strictEqual(d.prepare('SELECT status FROM devices WHERE id=?').get(dev).status, 'in_stock');
    const out = d.prepare("SELECT COALESCE(SUM(amount),0) t FROM cash_ledger WHERE ref='cancel'").get().t;
    assert.strictEqual(out, 1000);
    const again = await call('cancel-sale', 'POST', { sale_id: Number(sale) });
    assert.strictEqual(again.status, 409, JSON.stringify(again.body));
    assert.strictEqual(d.prepare("SELECT COALESCE(SUM(amount),0) t FROM cash_ledger WHERE ref='cancel'").get().t, 1000);
    const ghost = await call('cancel-sale', 'POST', { sale_id: 999999 });
    assert.strictEqual(ghost.status, 404);
  });
});

test('mass: حملات واتساب محلية صادقة — موقوفة بلا اتصال وwa-enqueue رفض صريح', async () => {
  await fresh(async ({ call }) => {
    const add = await call('wa-campaign-add', 'POST', {
      name: 'حملة اختبار', message_template: 'أهلا {الاسم}', daily_limit: 20,
      recipients: [
        { phone_e164: '+201000000001', name: 'أ' },
        { phone_e164: '+201000000001', name: 'مكرر' },
        { phone_e164: 'bad', name: 'فاسد' },
      ],
    });
    assert.strictEqual(add.status, 200, JSON.stringify(add.body));
    assert.strictEqual(add.body.total_recipients, 1);
    assert.strictEqual(add.body.status, 'paused');
    assert.strictEqual(add.body.connected, false);
    const list = await call('wa-campaigns');
    assert.strictEqual(list.body.campaigns.length, 1);
    assert.strictEqual(list.body.campaigns[0].cnt_pending, 1);
    const resume = await call('wa-campaign-action', 'POST', { id: add.body.id, action: 'resume' });
    assert.strictEqual(resume.body.status, 'paused');
    const cancel = await call('wa-campaign-action', 'POST', { id: add.body.id, action: 'cancel' });
    assert.strictEqual(cancel.body.status, 'cancelled');
    const enq = await call('wa-enqueue', 'POST', { phone: '+201000000001', message: 'x' });
    assert.strictEqual(enq.status, 503);
    assert.strictEqual(enq.body.code, 'wa_not_connected');
    const bad = await call('wa-campaign-add', 'POST', { name: '', message_template: '', recipients: [] });
    assert.strictEqual(bad.status, 400);
  });
});

test('mass: كاشف المسارات يرى المسار المبني بمتغيّر ثلاثي', () => {
  const fs = require('fs');
  const path = require('path');
  const src = fs.readFileSync(path.join(__dirname, '..', 'tools', 'route-reconcile.js'), 'utf8');
  assert.ok(src.includes('elos-db:'), 'detector present');
  const { execFileSync } = require('child_process');
  const out = execFileSync(process.execPath, [path.join(__dirname, '..', 'tools', 'route-reconcile.js')], { encoding: 'utf8' });
  assert.ok(!out.includes('account-receipt` | لم يُنفَّذ'), 'account-receipt not unimplemented');
});
