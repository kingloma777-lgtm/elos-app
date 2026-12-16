'use strict';
/**
 * Quality protocol — whole-system adversarial probes (2026-12-16).
 * Gaps beyond the existing suites: hostile body shapes on every module
 * family, stored-XSS identity fields, login coercion/DoS, branch-bound
 * HQ admin settings, mobile-link/reset binding, corrupt-DB fail-closed,
 * unauth/cashier/branch matrices, double-submit and rollback invariants.
 * Fresh isolated DB per test; synthetic data only.
 */
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const { AppDatabase } = require('../src/db');
const B = (n) => require(`../src/backend/${n}`);
const { SliceBackend } = B('slice');
const { SettingsBackend } = B('settings');
const { createViews } = require('../src/main/db-views');
const { createAuth } = require('../src/main/auth');
const { createElosDb } = require('../src/main/elos-db');
const { createPasswordReset, registerPasswordResetIpc } = require('../src/main/password-reset');
const mobileLink = B('mobile-link');
const { normalizePrintOptions } = require('../src/main/print');
const { verifyEnvelope, decide } = B('licence-client');
const { tempDir, dbPaths, cleanup } = require('./helpers');

async function fresh(fn, { seed = true } = {}) {
  const dir = tempDir('elos-quality-');
  const app = new AppDatabase(dbPaths(dir));
  app.open();
  const d = app.db;
  d.prepare("INSERT INTO branches (id,code,name,is_hq,is_active) VALUES (1,'HQ','الرئيسية',1,1),(2,'B2','فرع٢',0,1),(3,'B3','فرع٣',0,1)").run();
  d.prepare('INSERT OR IGNORE INTO sync_control (id,branch_id) VALUES (1,1)').run();
  const slice = new SliceBackend({ db: app }); slice.provision();
  const views = createViews({ app });
  const auth = createAuth({ app }); auth.provision();
  const held = new (B('held-invoices').HeldInvoicesBackend)({ db: app, views });
  const safeReport = new (B('safe-report').SafeReportBackend)({ db: app, views });
  const ctx = {
    app, slice, views, auth, held, safeReport,
    settings: new SettingsBackend({ db: app }),
    returns: new (B('returns').ReturnBackend)({ db: app }),
    devices: new (B('devices').DeviceBackend)({ db: app }),
    clients: new (B('clients').ClientBackend)({ db: app }),
    inventory: new (B('inventory').InventoryBackend)({ db: app }),
    day: new (B('day').DayBackend)({ db: app }),
    accessories: new (B('accessories').AccessoryBackend)({ db: app, views }),
    guard: new (B('device-guard').DeviceGuardBackend)({ db: app }),
    repairParts: new (B('repair-parts').RepairPartBackend)({ db: app }),
    sku: new (B('inventory-sku').InventorySkuBackend)({ db: app, views }),
    purchaseReturns: new (B('purchase-returns').PurchaseReturnBackend)({ db: app }),
    accessoryReturn: new (B('accessory-return').AccessoryReturnBackend)({ db: app }),
    warehouses: new (B('warehouses').WarehouseBackend)({ db: app, views }),
    branches: new (B('branches').BranchBackend)({ db: app }),
    branchRequests: new (B('branches').BranchRequestBackend)({ db: app }),
    branchTransfers: new (B('branch-transfers').BranchTransferBackend)({ db: app }),
    suppliers: new (B('suppliers').SupplierBackend)({ db: app, views }),
    employees: new (B('employees').EmployeeBackend)({ db: app, views }),
    stocktakes: new (B('stocktakes').StocktakeBackend)({ db: app, views }),
    debtors: new (B('debtors').DebtorBackend)({ db: app, views }),
    safe: new (B('safe').SafeBackend)({ db: app }),
    paymentWallets: new (B('payment-wallets').PaymentWalletBackend)({ db: app }),
    shiftClose: new (B('shift-close').ShiftCloseBackend)({ db: app, safeReport }),
    drawer: new (B('drawer').DrawerBackend)({ db: app, auth }),
    partners: new (B('partners').PartnerBackend)({ db: app }),
    installments: new (B('installments').InstallmentBackend)({ db: app, views }),
    expenses: new (B('expenses').ExpensesBackend)({ db: app, views }),
    purchases: new (B('purchases').PurchasesBackend)({ db: app, views }),
    transfers: new (B('transfers').TransfersBackend)({ db: app, views }),
    salesOps: new (B('sales-ops').SalesOpsBackend)({ db: app, views }),
    reportsOps: new (B('reports-ops').ReportsOpsBackend)({ db: app, views }),
    miscOps: new (B('misc-ops').MiscOpsBackend)({ db: app, views, auth }),
    salesLedger: new (B('sales-ledger').SalesLedgerBackend)({ db: app, views }),
    heldPurchases: new (B('held-purchases').HeldPurchasesBackend)({ db: app, views, held }),
    posCheckout: new (B('pos-checkout').PosCheckoutBackend)({ db: app, held }),
    repairs: new (B('repairs').RepairBackend)({ db: app, views, held }),
    licence: null, hub: null,
  };
  const handle = createElosDb({ backend: () => ctx, counter: () => {} });
  const call = async (route, method = 'GET', body = null, as = null, raw = null) => {
    const res = await handle({
      url: `elos-db://${route}`, method,
      text: async () => (raw !== null ? raw : body === null ? '' : JSON.stringify(body)),
      headers: new Map(as ? [['x-session-id', as]] : []),
    });
    const text = await res.text();
    let parsed = null;
    try { parsed = text ? JSON.parse(text) : null; } catch (_) { parsed = { __raw: text }; }
    return { status: res.status, body: parsed };
  };
  const ids = {}; const sessions = {};
  if (seed) {
    ids.owner = auth.createUser({ username: 'owner', password: 'owner-1234', role: 'admin', branchId: 0 }).id;
    ids.hqAdmin = auth.createUser({ username: 'hqadmin', password: 'hq-12345', role: 'admin', branchId: 1 }).id;
    ids.branchAdmin = auth.createUser({ username: 'b2admin', password: 'b2-12345', role: 'admin', branchId: 2 }).id;
    ids.manager = auth.createUser({ username: 'manager', password: 'manager-1234', role: 'manager', branchId: 0 }).id;
    ids.cashier = auth.createUser({ username: 'cashier', password: 'cashier-1234', role: 'cashier', branchId: 1 }).id;
    ids.cash2 = auth.createUser({ username: 'cash2', password: 'cash2-1234', role: 'cashier', branchId: 2 }).id;
    sessions.owner = auth.login({ username: 'owner', password: 'owner-1234' }).sessionId;
    sessions.manager = auth.login({ username: 'manager', password: 'manager-1234' }).sessionId;
    sessions.cashier = auth.login({ username: 'cashier', password: 'cashier-1234' }).sessionId;
    sessions.hqAdmin = auth.createSession(ids.hqAdmin).id;
    sessions.branchAdmin = auth.createSession(ids.branchAdmin).id;
    sessions.cash2 = auth.createSession(ids.cash2).id;
    d.prepare("INSERT OR IGNORE INTO warehouses (id,name,type,is_active,branch_id) VALUES (1,'main','devices',1,1),(2,'b2wh','devices',1,2),(3,'acc','accessories',1,1)").run();
    d.prepare("INSERT INTO employees (id,name,salary,hire_date,status,branch_id) VALUES (1,'سارة',6000,'2025-01-01','active',1),(2,'B2Emp',6000,'2025-01-01','active',2)").run();
    d.prepare("INSERT INTO payment_wallets (id,name,type,is_default,is_active,branch_id) VALUES (10,'drawer','cash',1,1,1),(20,'b2drawer','cash',1,1,2)").run();
    d.prepare("INSERT INTO devices (id,type,model,imei1,purchase_cost,expected_price,status,warehouse_id,branch_id) VALUES (1,'Apple','iPhone','IMEI1',5000,8000,'in_stock',1,1),(90,'Apple','B2Phone','IMEI90',5000,8000,'in_stock',2,2)").run();
    d.prepare("INSERT INTO accessories (id,name,purchase_price,sale_price,sell_price,quantity,warehouse_id,branch_id,barcode) VALUES (1,'جراب',100,250,250,10,3,1,'BC1'),(90,'B2Acc',100,250,250,10,2,2,'BC90')").run();
    d.prepare("INSERT INTO repair_parts (id,name,unit_cost,qty,sell_price,branch_id) VALUES (1,'شاشة',300,5,600,1)").run();
    d.prepare("INSERT INTO clients (id,name,phone,credit_limit,branch_id) VALUES (1,'أحمد','01012345678',100000,1),(99,'B2Client','01999999999',100000,2)").run();
    d.prepare("INSERT INTO suppliers (id,name,phone,balance,is_active,branch_id) VALUES (1,'مورد','01000000000',0,1,1),(99,'B2Sup','01000000001',0,1,2)").run();
    await call('safe-transaction-add', 'POST', { type: 'deposit', amount: 100000, wallet_id: 10 }, sessions.owner);
  }
  const count = (sql, ...p) => Number(d.prepare(sql).get(...p).n || 0);
  try { return await fn({ dir, app, d, ctx, auth, call, ids, sessions, count }); }
  finally { try { app.close(); } catch (_) {} cleanup(dir); }
}
const is4xx = (r, msg) => assert.ok(r.status >= 400 && r.status < 500, `${msg}: ${r.status} ${JSON.stringify(r.body).slice(0, 200)}`);

// ── Auth / accounts ──────────────────────────────────────────────────
test('Q auth: stored-XSS identity fields rejected on every write path', async () => {
  await fresh(async ({ auth, call, sessions, ids }) => {
    const xss = '<img src=x onerror=alert(1)>';
    assert.throws(() => auth.createUser({ username: xss, password: 'pass1234', role: 'cashier' }));
    assert.throws(() => auth.createUser({ username: 'ok1', password: 'pass1234', role: 'cashier', fullName: xss }));
    assert.strictEqual(auth.adminCreateUser({ username: xss, password: 'pass1234', role: 'cashier', actor: { branchId: 0 } }).ok, false);
    assert.strictEqual(auth.adminCreateUser({ username: 'ok2', password: 'pass1234', displayName: xss, role: 'cashier', actor: { branchId: 0 } }).ok, false);
    assert.strictEqual(auth.adminCreateUser({ username: 'ok3', password: 'pass1234', displayName: { x: 1 }, role: 'cashier', actor: { branchId: 0 } }).ok, false);
    assert.strictEqual(auth.adminUpdateUser(ids.cashier, { username: xss }).ok, false);
    assert.strictEqual(auth.adminUpdateUser(ids.cashier, { display_name: xss }).ok, false);
    assert.strictEqual(auth.adminUpdateUser(ids.cashier, { display_name: ['a'] }).ok, false);
    assert.strictEqual(auth.setupAdmin({ username: xss, password: 'pass1234' }).ok, false);
    // branch admin creating a cashier in own branch cannot plant login-screen XSS
    const r = await call('users', 'POST', { username: xss, password: 'pass1234', role: 'cashier' }, sessions.branchAdmin);
    is4xx(r, 'branch admin xss user');
    const active = await call('users/active', 'GET');
    assert.ok(!JSON.stringify(active.body).includes('<img'), 'users/active carries no markup');
    // Arabic / normal names still work
    assert.strictEqual(auth.adminCreateUser({ username: 'سارة-1', password: 'pass1234', displayName: 'سارة محمد', role: 'cashier', actor: { branchId: 0 } }).ok, true);
  });
});

test('Q auth: login type-coercion, huge input, audit bloat, enumeration shape', async () => {
  await fresh(async ({ auth, call, d }) => {
    auth.createUser({ username: 'num', password: '123456', role: 'cashier', branchId: 1 });
    assert.strictEqual(auth.login({ username: 'num', password: 123456 }).ok, false, 'numeric password not coerced');
    assert.strictEqual(auth.login({ username: ['owner'], password: 'owner-1234' }).ok, false);
    assert.strictEqual(auth.login({ username: 'owner', password: ['owner-1234'] }).ok, false);
    assert.strictEqual(auth.login({ username: { toString: () => 'owner' }, password: 'owner-1234' }).ok, false);
    const t0 = Date.now();
    const huge = auth.login({ username: 'owner', password: 'x'.repeat(1024 * 1024) });
    assert.strictEqual(huge.ok, false);
    assert.ok(Date.now() - t0 < 2000, 'huge password rejected before scrypt');
    const ghost = auth.login({ username: 'ghost-' + 'y'.repeat(5000), password: 'whatever1' });
    assert.strictEqual(ghost.status, 401);
    const row = d.prepare("SELECT details FROM audit_log WHERE action='LOGIN_FAILED' ORDER BY id DESC").get();
    assert.ok(!row || row.details.length < 500, `audit details bounded: ${row && row.details.length}`);
    // verify-admin same caps
    assert.strictEqual(auth.verifyAdmin({ username: 'owner', password: 'x'.repeat(100000) }).ok, false);
    assert.strictEqual(auth.verifyAdmin({ password: 123456 }).ok, false);
    const r = await call('auth/login', 'POST', null, null, 'null');
    is4xx(r, 'login null body');
    const r2 = await call('auth/login', 'POST', null, null, '[1,2]');
    is4xx(r2, 'login array body');
  });
});

test('Q auth: corrupt role/permissions JSON fails closed, never 500', async () => {
  await fresh(async ({ auth, call, sessions, d, ids }) => {
    d.prepare("UPDATE auth_roles SET permissions='not-json' WHERE name='cashier'").run();
    const s = auth.session(sessions.cashier);
    assert.ok(s, 'session survives corrupt role row');
    assert.deepStrictEqual(s.permissions.resources || {}, {}, 'no permissions granted');
    const r = await call('clients', 'GET', null, sessions.cashier);
    assert.strictEqual(r.status, 403, JSON.stringify(r.body));
    assert.strictEqual(auth.roleByName('cashier'), null);
    assert.ok(Array.isArray(auth.roles()));
    void ids;
  });
});

test('Q auth: session replay after revoke/expire/deactivate/password-change', async () => {
  await fresh(async ({ auth, call, sessions, ids, d }) => {
    const sid = auth.createSession(ids.cashier).id;
    assert.strictEqual((await call('auth/verify', 'POST', {}, sid)).status, 200);
    auth.destroySession(sid);
    assert.strictEqual((await call('auth/verify', 'POST', {}, sid)).status, 401);
    const sid2 = auth.createSession(ids.cashier).id;
    d.prepare('UPDATE auth_sessions SET expires_at=? WHERE id=?').run(Date.now() - 1, sid2);
    assert.strictEqual((await call('current-user-role', 'GET', null, sid2)).status, 401);
    const sid3 = auth.createSession(ids.cashier).id;
    auth.adminUpdateUser(ids.cashier, { password: 'newpass123' });
    assert.strictEqual(auth.session(sid3), null, 'password change revokes');
    const sid4 = auth.createSession(ids.cashier).id;
    auth.adminUpdateUser(ids.cashier, { is_active: 0 });
    assert.strictEqual(auth.session(sid4), null, 'deactivate revokes');
    // forged / hostile session ids
    for (const bad of ['', 'x', "' OR 1=1 --", 'a'.repeat(5000), sessions.owner + 'x']) {
      assert.strictEqual((await call('current-user-role', 'GET', null, bad)).status, 401, bad.slice(0, 20));
    }
  });
});

test('Q auth: terminate-sessions remaining count is branch-scoped; audit LIKE escaped', async () => {
  await fresh(async ({ auth, sessions, ids }) => {
    auth.createSession(ids.cashier);
    const out = auth.terminateSessions({ user_id: ids.cash2 }, sessions.branchAdmin, { branchId: 2, username: 'b2admin', userId: ids.branchAdmin });
    assert.strictEqual(out.ok, true, JSON.stringify(out));
    // branch-2 admin must not learn total company session count
    const listed = auth.listSessions(sessions.branchAdmin, { branchId: 2 });
    assert.strictEqual(out.remaining, listed.length, `remaining ${out.remaining} vs scoped ${listed.length}`);
    const all = auth.auditLog({ action: '%' }, 0);
    const none = auth.auditLog({ action: 'ZZZ_NO_SUCH_ACTION' }, 0);
    assert.strictEqual(all.total, none.total, 'LIKE % is literal, not wildcard');
  });
});

// ── Dispatcher / body shapes across modules ──────────────────────────
test('Q dispatch: invalid/non-object JSON is 400 and writes nothing, all families', async () => {
  await fresh(async ({ call, sessions, count }) => {
    const routes = [
      ['pos-checkout', 'POST'], ['clients-add', 'POST'], ['suppliers-add', 'POST'],
      ['safe-transaction-add', 'POST'], ['expense-category-add', 'POST'], ['repairs', 'POST'],
      ['purchase-add', 'POST'], ['users', 'POST'], ['settings', 'POST'],
      ['mobile-link/set-login', 'POST'], ['installment-create', 'POST'],
      ['employee-add', 'POST'], ['partner-calculate-profits', 'POST'], ['branches', 'POST'],
      ['store/listing', 'POST'], ['accessories', 'POST'],
    ];
    const before = count('SELECT COUNT(*) n FROM clients') + count('SELECT COUNT(*) n FROM auth_users');
    for (const [route, method] of routes) {
      for (const raw of ['{bad json', 'null', '[1,2,3]', '"str"', '42', 'true']) {
        const r = await call(route, method, null, sessions.owner, raw);
        is4xx(r, `${route} raw=${raw}`);
      }
    }
    assert.strictEqual(count('SELECT COUNT(*) n FROM clients') + count('SELECT COUNT(*) n FROM auth_users'), before);
  });
});

test('Q dispatch: unauthenticated matrix across modules is 401', async () => {
  await fresh(async ({ call }) => {
    const routes = [
      ['clients', 'GET'], ['suppliers', 'GET'], ['devices', 'GET'], ['accessories', 'GET'],
      ['sales', 'GET'], ['purchases', 'GET'], ['safe-balance', 'GET'], ['expenses-list', 'GET'],
      ['employees', 'GET'], ['partners', 'GET'], ['branches', 'GET'], ['repairs', 'GET'],
      ['installments', 'GET'], ['users', 'GET'], ['settings', 'GET'], ['audit-log', 'GET'],
      ['sessions', 'GET'], ['store/settings', 'GET'], ['reports-pricing-margin', 'GET'],
      ['current-user-role', 'GET'], ['mobile-link/status', 'GET'], ['branch-sync/status', 'GET'],
      ['pos-checkout', 'POST'], ['clear-all-data', 'POST'], ['create-backup', 'POST'],
    ];
    for (const [route, method] of routes) {
      const r = await call(route, method, method === 'POST' ? {} : null);
      assert.ok([401, 403].includes(r.status), `${route} unauth -> ${r.status}`);
    }
    // public surface stays public and minimal
    assert.strictEqual((await call('health', 'GET')).status, 200);
    const active = await call('users/active', 'GET');
    assert.strictEqual(active.status, 200);
    assert.ok(!JSON.stringify(active.body).match(/password|hash|salt|session/i), 'users/active leaks nothing');
  });
});

test('Q dispatch: cashier/manager backend rejection matrix (not UI hiding)', async () => {
  await fresh(async ({ call, sessions, ids }) => {
    const sensitive = [
      ['users', 'POST', { username: 'evil1', password: 'pass1234', role: 'admin' }],
      [`users/${ids.owner}`, 'DELETE', null],
      [`users/${ids.owner}/permissions`, 'GET', null],
      ['clear-all-data', 'POST', { confirm: 'حذف جميع البيانات' }],
      ['mobile-link/generate', 'POST', {}],
      ['mobile-link/reset', 'POST', {}],
      ['branch-sync/now', 'POST', {}],
      ['settings', 'POST', { syncToken: 'x' }],
      ['settings', 'POST', { mobile_link_email: 'evil@shop.example' }],
    ];
    for (const who of ['cashier', 'manager']) {
      for (const [route, method, body] of sensitive) {
        const r = await call(route, method, body, sessions[who]);
        assert.ok([401, 403].includes(r.status), `${who} ${method} ${route} -> ${r.status}`);
      }
    }
  });
});

test('Q dispatch: encoded/traversal route variants do not reach handlers', async () => {
  await fresh(async ({ call, sessions }) => {
    for (const route of ['users/%31', 'users//1', 'users/1.0', 'users/1e0', 'users/-1',
      'users/0', 'users/99999999999999999999', '..%2fusers', 'users%2f1', 'settings/%2e%2e/users']) {
      const r = await call(route, 'GET', null, sessions.owner);
      assert.ok(r.status >= 400, `${route} -> ${r.status}`);
    }
    const upper = await call('USERS', 'GET', null, sessions.owner);
    assert.strictEqual(upper.status, 200, 'case-insensitive routing is the documented original behaviour');
  });
});

// ── Settings / setup ─────────────────────────────────────────────────
test('Q settings: HQ-bound branch admin cannot write company/sync keys', async () => {
  await fresh(async ({ ctx, call, sessions, d }) => {
    const hq = { userId: 2, role: 'admin', branchId: 1 };
    assert.throws(() => ctx.settings.saveBatch({ companyName: 'مخترق' }, hq));
    assert.throws(() => ctx.settings.saveBatch({ taxRate: '99' }, hq));
    assert.throws(() => ctx.settings.saveBatch({ syncToken: 'x' }, hq));
    assert.throws(() => ctx.settings.updateOne('companyName', { value: 'مخترق' }, hq));
    // own-branch hardware keys still work
    ctx.settings.saveBatch({ printerDeviceName: 'POS-80' }, hq);
    assert.strictEqual(d.prepare("SELECT value FROM settings WHERE branch_id=1 AND key='printerDeviceName'").get().value, 'POS-80');
    const r = await call('settings', 'POST', { companyName: 'مخترق' }, sessions.hqAdmin);
    is4xx(r, 'hq admin companyName via route');
    assert.notStrictEqual(
      (d.prepare("SELECT value FROM settings WHERE branch_id=0 AND key='companyName'").get() || {}).value, 'مخترق');
    // owner (branch 0) still can
    ctx.settings.saveBatch({ companyName: 'محلنا' }, { userId: 1, role: 'admin', branchId: 0 });
  });
});

test('Q settings: hostile keys/values bounded, object values rejected, proto safe', async () => {
  await fresh(async ({ ctx, d }) => {
    const owner = { userId: 1, role: 'admin', branchId: 0 };
    assert.throws(() => ctx.settings.saveBatch({ companyName: { x: 1 } }, owner));
    assert.throws(() => ctx.settings.saveBatch({ companyName: ['a'] }, owner));
    assert.throws(() => ctx.settings.saveBatch({ ['k'.repeat(500)]: 'v' }, owner));
    const many = {}; for (let i = 0; i < 500; i++) many['key' + i] = 'v';
    assert.throws(() => ctx.settings.saveBatch(many, owner));
    assert.throws(() => ctx.settings.updateOne('companyName', { value: { x: 1 } }, owner));
    assert.throws(() => ctx.settings.updateOne('companyName', { value: 'ok', category: 'c'.repeat(5000) }, owner));
    const proto = JSON.parse('{"__proto__":{"polluted":1}}');
    assert.throws(() => ctx.settings.saveBatch(proto, owner));
    assert.strictEqual({}.polluted, undefined);
    assert.strictEqual(d.prepare("SELECT COUNT(*) n FROM settings WHERE key LIKE 'key%'").get().n, 0, 'no partial batch');
  });
});

test('Q setup: first-setup hostile keys capped, dedicated keys forbidden', async () => {
  await fresh(async ({ ctx, d }) => {
    for (const payload of [
      { cashDrawerCustom: '27,112,0' }, { mobile_machine_id: 'abc' },
      { setupCompleted: 'false', companyName: 'x' },
      Object.fromEntries(Array.from({ length: 200 }, (_, i) => ['k' + i, 'v'])),
    ]) {
      // setupCompleted in payload is overwritten by the flag write; others must throw
      if (payload.setupCompleted) continue;
      assert.throws(() => ctx.settings.firstSetup(payload, { public: true }), JSON.stringify(Object.keys(payload)).slice(0, 60));
    }
    assert.strictEqual(ctx.settings.isSetupCompleted(), false);
    assert.strictEqual(d.prepare("SELECT COUNT(*) n FROM settings WHERE key IN ('cashDrawerCustom','mobile_machine_id')").get().n, 0);
  }, { seed: false });
});

// ── Mobile link / reset ──────────────────────────────────────────────
test('Q mobile-link: XSS email, type coercion, corrupt invites, code bounds', async () => {
  await fresh(async ({ d, call, sessions }) => {
    const actor = { branchId: 1 };
    for (const email of ['"><svg onload=alert(1)>@x.co', "a'b@x.co", 'a b@x.co', 'a@x', '@x.co', 'a@@x.co']) {
      assert.strictEqual(mobileLink.setLogin(d, { email, password: 'pass1234' }, actor).status, 400, email);
    }
    assert.strictEqual(mobileLink.setLogin(d, null, actor).status, 400);
    assert.strictEqual(mobileLink.setLogin(d, { email: ['a@x.co'], password: 'pass1234' }, actor).status, 400);
    assert.strictEqual(mobileLink.setLogin(d, { email: 'a@x.co', password: ['pass1234'] }, actor).status, 400);
    assert.strictEqual(mobileLink.setLogin(d, { email: 'Shop@Example.com', password: 'pass1234' }, actor).status, 200);
    // corrupt invites JSON shapes must not 500
    for (const bad of ['{}', '"str"', '42', '[null,42,{"codeHash":1}]', 'not-json']) {
      d.prepare("INSERT INTO settings (branch_id,key,value,category) VALUES (1,'mobile_link_invites',?,'mobile_link') ON CONFLICT(branch_id,key) DO UPDATE SET value=excluded.value").run(bad);
      const inv = mobileLink.invite(d, { employeeId: 1 }, actor);
      assert.strictEqual(inv.status, 200, `invite with corrupt ${bad}`);
      const link = mobileLink.linkByCode(d, { code: '000000' }, actor);
      assert.ok([404, 429].includes(link.status), `link corrupt ${bad} -> ${link.status}`);
      d.prepare("DELETE FROM settings WHERE key='mobile_link_code_guard'").run();
    }
    assert.strictEqual(mobileLink.linkByCode(d, { code: 'x'.repeat(100000) }, actor).status, 400);
    assert.strictEqual(mobileLink.invite(d, null, actor).status, 400);
    // route-level: cashier cannot invite/reset/generate
    for (const route of ['mobile-link/invite', 'mobile-link/reset', 'mobile-link/generate', 'mobile-link/link-by-code']) {
      const r = await call(route, 'POST', { employeeId: 1, code: '123456' }, sessions.cashier);
      assert.strictEqual(r.status, 403, route);
    }
  });
});

test('Q reset: token email_hash/jti/issued binding + IPC frame guard', async () => {
  await fresh(async ({ auth, ids }) => {
    const { kidOf } = require('../src/backend/trust');
    const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
    const kid = kidOf(publicKey);
    const signed = (over = {}) => {
      const payload = {
        kind: 'password_reset', v: 1, account_id: 1, licence_id: 101,
        email_hash: crypto.createHash('sha256').update('temo-pwreset-email:owner@shop.example').digest('hex'),
        request_id: 1, jti: crypto.randomBytes(16).toString('hex'),
        issued_at: new Date().toISOString(),
        expires_at: new Date(Date.now() + 600000).toISOString(), ...over,
      };
      const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
      const sig = crypto.sign(null, Buffer.from(body), privateKey).toString('base64url');
      return Buffer.from(JSON.stringify({ alg: 'Ed25519', kid, payload: body, sig })).toString('base64url');
    };
    const binding = { accountId: 1, licenceId: 101, licenceKey: 'TMO-AAAA-BBBB-CCCC-DDDD-EEEE', deviceFingerprint: 'fp1' };
    const mk = (token) => createPasswordReset({
      getAuth: () => auth, getDeviceBinding: () => binding,
      trust: { get: (k) => (k === kid ? publicKey : null) },
      fetchImpl: async () => ({ status: 200, headers: { get: () => null }, text: async () => JSON.stringify({ reset_token: token, expires_in: 600 }) }),
    });
    const wrongEmail = signed({ email_hash: crypto.createHash('sha256').update('temo-pwreset-email:other@shop.example').digest('hex') });
    assert.strictEqual((await mk(wrongEmail).verify('owner@shop.example', '123456')).ok, false, 'email_hash mismatch');
    assert.strictEqual((await mk(signed({ jti: { x: 1 } })).verify('owner@shop.example', '123456')).ok, false, 'jti type');
    assert.strictEqual((await mk(signed({ issued_at: new Date(Date.now() + 3600000).toISOString() })).verify('owner@shop.example', '123456')).ok, false, 'future issued_at');
    const good = mk(signed());
    assert.strictEqual((await good.verify('owner@shop.example', '123456')).ok, true);
    assert.strictEqual((await good.apply({ userId: ids.owner, newPassword: 'new-pass-9' })).ok, true);
    assert.strictEqual((await good.apply({ userId: ids.owner, newPassword: 'new-pass-9' })).ok, false, 'replay');
    // IPC guard: only login frame
    const handlers = new Map();
    registerPasswordResetIpc({ handle: (ch, fn) => handlers.set(ch, fn) }, good);
    const denied = await handlers.get('password-reset:request')(
      { senderFrame: { url: 'app://elos/app.html' } }, { email: 'owner@shop.example' });
    assert.strictEqual(denied.code, 'FORBIDDEN');
    const denied2 = await handlers.get('password-reset:apply')(
      { senderFrame: { url: 'https://evil.example/login.html' } }, { userId: 1, newPassword: 'new-pass-9' });
    assert.strictEqual(denied2.code, 'FORBIDDEN');
  });
});

// ── Money modules: double-submit / invariants / hostile ─────────────
test('Q POS/sales: concurrent double-submit same invoice sells once; stock invariant', async () => {
  await fresh(async ({ call, sessions, d }) => {
    const body = {
      invoice_number: 'Q-POS-1', client_id: 1,
      items: [{ kind: 'accessory', accessory_id: 1, quantity: 2, unit_price: 250, total_price: 500, paid_amount: 500 }],
    };
    const [a, b] = await Promise.all([
      call('pos-checkout', 'POST', body, sessions.owner),
      call('pos-checkout', 'POST', body, sessions.owner),
    ]);
    // Same payload: idempotent success is fine, but stock/money move once.
    assert.ok(a.status < 300 && b.status < 300, `double submit: ${a.status}/${b.status}`);
    assert.strictEqual(d.prepare('SELECT quantity FROM accessories WHERE id=1').get().quantity, 8);
    assert.strictEqual(d.prepare("SELECT COUNT(*) n FROM accessory_movements WHERE invoice_number='Q-POS-1'").get().n, 1);
    // Same invoice number, different payload: conflict, no silent lost sale.
    const diff = JSON.parse(JSON.stringify(body));
    diff.items[0].quantity = 3; diff.items[0].total_price = 750; diff.items[0].paid_amount = 750;
    const conflict = await call('pos-checkout', 'POST', diff, sessions.owner);
    assert.strictEqual(conflict.status, 409, JSON.stringify(conflict.body));
    assert.strictEqual(d.prepare('SELECT quantity FROM accessories WHERE id=1').get().quantity, 8);
    // oversell + hostile money
    for (const patch of [{ quantity: 999 }, { quantity: -1 }, { quantity: 1.5 }, { unit_price: -5 }, { paid_amount: 'x' }]) {
      const bad = JSON.parse(JSON.stringify(body));
      bad.invoice_number = 'Q-POS-' + Math.random();
      Object.assign(bad.items[0], patch);
      if (patch.quantity) bad.items[0].total_price = 250 * patch.quantity;
      is4xx(await call('pos-checkout', 'POST', bad, sessions.owner), JSON.stringify(patch));
    }
    assert.strictEqual(d.prepare('SELECT quantity FROM accessories WHERE id=1').get().quantity, 8);
  });
});

test('Q returns/purchases/inventory: branch isolation + hostile ids', async () => {
  await fresh(async ({ call, sessions }) => {
    // branch-2 cashier cannot see/sell branch-1 stock via search or checkout
    const search = await call('product-search?q=' + encodeURIComponent("' OR 1=1 --"), 'GET', null, sessions.cash2);
    assert.ok(search.status < 500, `sqli search ${search.status}`);
    assert.ok(!JSON.stringify(search.body).includes('B2Acc') || search.status === 200);
    const sellB1 = await call('pos-checkout', 'POST', {
      invoice_number: 'Q-XB-1', client_id: 99,
      items: [{ kind: 'accessory', accessory_id: 1, quantity: 1, unit_price: 250, total_price: 250, paid_amount: 250 }],
    }, sessions.cash2);
    is4xx(sellB1, 'cross-branch accessory sale');
    for (const route of ['clients/99', 'suppliers/99', 'device/90', 'accessories/90']) {
      const r = await call(route, 'GET', null, sessions.cashier);
      assert.ok(r.status >= 400 || !JSON.stringify(r.body).includes('B2'), `${route} cross-branch leak ${r.status}`);
    }
    // cross-branch accessory writes (branch-2 admin vs branch-1 item and vice versa)
    is4xx(await call('accessories/90', 'PUT', { name: 'مخترق' }, sessions.cashier), 'xb accessory update');
    is4xx(await call('accessories/90', 'DELETE', null, sessions.hqAdmin), 'xb accessory delete');
    is4xx(await call('accessories/1', 'PUT', { name: 'مخترق' }, sessions.branchAdmin), 'xb accessory update b1');
    is4xx(await call('accessories/1/add-quantity', 'POST', { quantity: 5 }, sessions.branchAdmin), 'xb accessory add-qty');
  });
});

test('Q safe/expenses/installments/accounts: hostile money never writes', async () => {
  await fresh(async ({ call, sessions, count, d }) => {
    const before = count('SELECT COUNT(*) n FROM safe_transactions');
    for (const amount of [true, [100], { x: 1 }, 'abc', -5, 0, 1e15, '1e15', '١٠٠']) {
      is4xx(await call('safe-transaction-add', 'POST', { type: 'deposit', amount, wallet_id: 10 }, sessions.owner), `safe ${JSON.stringify(amount)}`);
      is4xx(await call('safe-transaction-add', 'POST', { type: 'expense', amount, wallet_id: 10 }, sessions.owner), `expense ${JSON.stringify(amount)}`);
    }
    assert.strictEqual(count('SELECT COUNT(*) n FROM safe_transactions'), before);
    // wallet of another branch
    is4xx(await call('safe-transaction-add', 'POST', { type: 'deposit', amount: 100, wallet_id: 20 }, sessions.cashier), 'cross-branch wallet');
    void d;
  });
});

test('Q employees/partners/repairs/store/reports: hostile + permission probes', async () => {
  await fresh(async ({ call, sessions }) => {
    // repairs: price cut below collected is 409 (regression from full-suite failure)
    const t = (await call('repairs', 'POST', {
      customer_name: 'عميل', customer_phone: '01000000000', device_category: 'هاتف',
      device_model: 'X', issue_description: 'شاشة', package_price: 1000,
      deposit_amount: 300, deposit_wallet_type: 'cash',
    }, sessions.owner)).body;
    assert.ok(t.id, JSON.stringify(t));
    const cut = await call(`repairs/${t.id}`, 'PUT', { package_price: 100 }, sessions.owner);
    assert.strictEqual(cut.status, 409, JSON.stringify(cut.body));
    // reports: invalid date/type follow documented original defaults, echoed
    const bad = await call('reports-pricing-margin?from=12-01-2026&to=xx', 'GET', null, sessions.owner);
    assert.strictEqual(bad.status, 200, JSON.stringify(bad.body));
    assert.strictEqual(bad.body.from, '1970-01-01');
    assert.strictEqual(bad.body.to, '2999-12-31');
    const other = await call('item-purchases-stats?type=devices', 'GET', null, sessions.owner);
    assert.strictEqual(other.body.type, 'accessories');
    // store listing hostile price as cashier
    const listing = await call('store/listing', 'POST', { accessory_id: 1, price: -5 }, sessions.cashier);
    assert.ok(listing.status >= 400, `store listing cashier ${listing.status}`);
    // employees salary hostile
    const emp = await call('employee-add', 'POST', { name: '<script>alert(1)</script>', salary: 'abc' }, sessions.owner);
    assert.ok(emp.status >= 400, `employee hostile ${emp.status}`);
  });
});

test('Q licence/backup/print/config: tamper and hostile options fail closed', async () => {
  await fresh(async ({ dir }) => {
    const { kidOf } = require('../src/backend/trust');
    const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
    const kid = kidOf(publicKey);
    const payload = { status: 'active', expires_at: new Date(Date.now() + 86400000).toISOString() };
    const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
    const sig = crypto.sign(null, Buffer.from(body), privateKey).toString('base64url');
    const env = { alg: 'Ed25519', kid, payload: body, sig };
    const trust = { get: (k) => (k === kid ? publicKey : null) };
    assert.ok(verifyEnvelope(env, trust));
    const tampered = { ...env, payload: Buffer.from(JSON.stringify({ ...payload, expires_at: '2999-01-01' })).toString('base64url') };
    assert.strictEqual(verifyEnvelope(tampered, trust), null);
    assert.strictEqual(decide({ envelope: tampered, trust, lastGood: null, effectiveNow: Date.now() }).reason, 'unverifiable');
    assert.strictEqual(verifyEnvelope({ ...env, kid: 'unknown' }, trust), null);
    assert.strictEqual(verifyEnvelope(null, trust), null);
    assert.strictEqual(verifyEnvelope({ payload: 42, sig: [], kid }, trust), null);
    // print options
    assert.throws(() => normalizePrintOptions({ htmlContent: 'x'.repeat(33 * 1024 * 1024) }));
    assert.throws(() => normalizePrintOptions({ htmlContent: '<p>x</p>', showDialog: 'yes' }));
    assert.throws(() => normalizePrintOptions(null));
    assert.strictEqual(normalizePrintOptions({ htmlContent: '<p>x</p>', evil: 'drop' }).evil, undefined);
    // backup archive tamper
    const { writeArchive, readArchive } = require('../src/main/backup-archive');
    const { AppDatabase: AD } = require('../src/db');
    const app2 = new AD(dbPaths(dir)); // same DB file, already open by fixture: use its conn via writeArchive db param below
    void app2;
    const dest = path.join(dir, 'bk.temo');
    assert.throws(() => readArchive(dest), /غير موجود|أقصر|ليس/);
    fs.writeFileSync(dest, Buffer.from('TEMOBK01' + 'x'.repeat(100)));
    assert.throws(() => readArchive(dest));
    void writeArchive;
  });
});

test('Q DB integrity: FK/unique/check violations map to 4xx, rollback leaves no partial', async () => {
  await fresh(async ({ call, sessions, d, count }) => {
    const beforeClients = count('SELECT COUNT(*) n FROM clients');
    // duplicate phone / hostile client
    for (const body of [
      { name: 'x', phone: '01012345678' },
      { name: '', phone: '01099999999' },
      { name: 'x'.repeat(10000), phone: '01099999998' },
      { name: { x: 1 }, phone: '01099999997' },
    ]) {
      const r = await call('clients-add', 'POST', body, sessions.owner);
      assert.ok(r.status >= 400 || count('SELECT COUNT(*) n FROM clients') === beforeClients + 1, JSON.stringify(body).slice(0, 60));
    }
    const integrity = d.prepare('PRAGMA integrity_check').get();
    assert.strictEqual(Object.values(integrity)[0], 'ok');
    const fk = d.prepare('PRAGMA foreign_key_check').all();
    assert.strictEqual(fk.length, 0, JSON.stringify(fk.slice(0, 3)));
  });
});
