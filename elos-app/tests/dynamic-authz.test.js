'use strict';
/**
 * مصفوفة المسارات الديناميكية — كل نمط من 136 مصنّف، والأدوار تحسم.
 *
 * قبل exec-lan: 23 نمطًا (bank-accounts/purchase-invoices/stocktakes/
 * repair-day-closings/installment-*) تسقط إلى `unknown` فيُرفض صاحب
 * الصلاحية الصحيحة 403 ويمرّ المالك وحده. التصنيف المملوك في
 * authz.js يرث بدائل مسار الأساس من سجل الأصل نفسه.
 */
const test = require('node:test');
const assert = require('node:assert/strict');

const authz = require('../src/main/authz');
const { DYNAMIC, createElosDb } = require('../src/main/elos-db');
const { AppDatabase } = require('../src/db');
const { SliceBackend } = require('../src/backend/slice');
const { SettingsBackend } = require('../src/backend/settings');
const { createViews } = require('../src/main/db-views');
const { createAuth } = require('../src/main/auth');
const { tempDir, dbPaths, cleanup } = require('./helpers');

/** مسار ملموس من نمط: معرّف رقمي/نصّي مكانه، والمقاطع الاختيارية تُحذف. */
function concrete(re) {
  let s = re.source.replace(/^\^/, '').replace(/\$$/, '');
  s = s.replace(/\(\?:\\\/\(\.\*\)\)\?/g, '/7');
  s = s.replace(/\(\?:[^)]*\)\?/g, '');
  s = s.replace(/\(\?:[^)]*\)/g, '');
  s = s.replace(/\(\\d\+\)/g, '7');
  s = s.replace(/\(\[\^\/\]\+\)/g, '7');
  s = s.replace(/\(\.\+\)/g, '7');
  s = s.replace(/\(\.\*\)/g, '7');
  s = s.replace(/\(\[a-z\]\+\)/g, 'abc');
  s = s.replace(/\(\[a-z_\]\+\)/g, 'abc');
  s = s.replace(/\((cancel|decline)\)/g, '$1');
  s = s.replace(/\\\//g, '/');
  s = s.replace(/\/$/, '');
  return s;
}

const gen = authz.load();
const OWNER = gen.templates.admin;
const CASHIER = gen.templates.cashier;
const VIEWER = gen.templates.viewer;
const MANAGER = {
  resources: Object.fromEntries(
    gen.resources.map((r) => [r, { read: true, write: false, delete: false }])),
};

test('dynamic: 136 نمطًا وكلها مصنّفة — صفر unknown', () => {
  assert.strictEqual(DYNAMIC.length, 136);
  const unknown = [];
  for (const d of DYNAMIC) {
    const route = concrete(d.re);
    assert.ok(d.re.test(route), `المسار الملموس يطابق نمطه: ${route} ~ ${d.re}`);
    const info = authz.resourceFor(route, d.method);
    if (info.resource === 'unknown') unknown.push(`${d.method} ${route}`);
  }
  assert.deepStrictEqual(unknown, []);
});

test('dynamic: العائلات الـ23 ترث بدائل أساسها', () => {
  const cases = [
    ['bank-accounts/7', 'GET', 'cash_ledger', 'read'],
    ['bank-accounts/7', 'DELETE', 'cash_ledger', 'delete'],
    ['purchase-invoices/7', 'GET', 'purchases', 'read'],
    ['purchase-invoices/7', 'PUT', 'purchases', 'write'],
    ['purchase-invoices/7', 'DELETE', 'purchases', 'delete'],
    ['stocktakes/7', 'GET', 'inventory', 'read'],
    ['stocktakes/7/count', 'POST', 'inventory', 'write'],
    ['stocktakes/7', 'DELETE', 'inventory', 'delete'],
    ['repair-day-closings/7/details', 'GET', 'cash_ledger', 'read'],
    ['installment-plans/7', 'GET', 'sales', 'read'],
    ['installment-pay/7', 'POST', 'sales', 'write'],
    ['installment-delete/7', 'POST', 'sales', 'delete'],
    ['installment-settle/7', 'POST', 'sales', 'write'],
  ];
  for (const [route, method, resource, action] of cases) {
    const info = authz.resourceFor(route, method);
    assert.strictEqual(info.resource, resource, `${method} ${route}`);
    assert.strictEqual(info.action, action, `${method} ${route}`);
    assert.strictEqual(info.source, 'owned-prefix', `${method} ${route}`);
  }
  // حدّ البادئة لا يبتلع جارًا مشابهًا
  assert.strictEqual(authz.resourceFor('stocktakesx/7', 'GET').resource, 'unknown');
  assert.strictEqual(authz.resourceFor('installmentx/7', 'POST').resource, 'unknown');
});

test('dynamic: مصفوفة الأدوار على كل نمط', () => {
  for (const d of DYNAMIC) {
    const route = concrete(d.re);
    const info = authz.resourceFor(route, d.method);
    // المالك: الكل مسموح
    assert.strictEqual(authz.check(OWNER, route, d.method), null,
      `owner ${d.method} ${route}`);
    // المدير قراءة فقط: مسموح iff الفعل read
    const managerDenied = authz.check(MANAGER, route, d.method) !== null;
    assert.strictEqual(managerDenied, info.action !== 'read',
      `manager ${d.method} ${route} (${info.resource}/${info.action})`);
    // الكاشير/المشاهد: الحسم من قالب الدور نفسه على البدائل
    for (const [name, perms] of [['cashier', CASHIER], ['viewer', VIEWER]]) {
      const expected = authz.hasAny(perms, info.alternatives, info.action);
      const denied = authz.check(perms, route, d.method) !== null;
      assert.strictEqual(denied, !expected, `${name} ${d.method} ${route}`);
    }
    // بلا صلاحيات: الكل مرفوض
    assert.ok(authz.check(null, route, d.method), `anon ${d.method} ${route}`);
    assert.ok(authz.check({ resources: {} }, route, d.method), `empty ${d.method} ${route}`);
  }
});

function fixture() {
  const dir = tempDir('elos-dyn-');
  const app = new AppDatabase(dbPaths(dir));
  app.open();
  const d = app.db;
  d.prepare("INSERT INTO branches (id, code, name, is_hq, is_active) VALUES (1,'HQ','الرئيسية',1,1),(2,'BR2','فرع2',0,1)").run();
  d.prepare('INSERT OR IGNORE INTO sync_control (id, branch_id) VALUES (1, 1)').run();
  const slice = new SliceBackend({ db: app });
  slice.provision();
  const settings = new SettingsBackend({ db: app });
  const views = createViews({ app });
  const auth = createAuth({ app });
  auth.provision();
  const { PaymentWalletBackend } = require('../src/backend/payment-wallets');
  const { StocktakeBackend } = require('../src/backend/stocktakes');
  const { InstallmentBackend } = require('../src/backend/installments');
  const ctx = {
    app, slice, settings, views, auth,
    paymentWallets: new PaymentWalletBackend({ db: app }),
    stocktakes: new StocktakeBackend({ db: app, views }),
    installments: new InstallmentBackend({ db: app, views }),
  };
  const handle = createElosDb({ backend: () => ctx, counter: () => {} });
  const call = async (route, method = 'GET', body = null, sid = null) => {
    const res = await handle({
      url: `elos-db://${route}`,
      method,
      text: async () => (body === null ? '' : JSON.stringify(body)),
      headers: new Map(sid ? [['x-session-id', sid]] : []),
    });
    return { status: res.status, body: await res.json().catch(() => null) };
  };
  auth.createUser({ username: 'owner', password: 'owner-1234', role: 'admin', branchId: 0 });
  const cashierId = auth.createUser({ username: 'cashier', password: 'cashier-1234', role: 'cashier', branchId: 2 }).id;
  const sessions = {
    owner: auth.login({ username: 'owner', password: 'owner-1234' }).sessionId,
    cashier: auth.createSession(cashierId).id,
  };
  return { dir, app, auth, call, sessions, close() { try { app.close(); } catch (_e) {} cleanup(dir); } };
}

test('dynamic: عبر البوابة الحقيقية — جلسة/منتهية/فرع/معرّف فاسد', async () => {
  const f = fixture();
  try {
    // بلا جلسة: 401 على العائلات الخمس
    for (const route of ['bank-accounts/7', 'purchase-invoices/7', 'stocktakes/7',
      'repair-day-closings/7/details', 'installment-plans/7']) {
      assert.strictEqual((await f.call(route)).status, 401, route);
    }
    // جلسة منتهية/مختلقة: 401
    assert.strictEqual((await f.call('stocktakes/7', 'GET', null, 'dead-session')).status, 401);
    // كاشير فرع2: قراءة مخزون/خزنة مسموحة (404 لا 403)، كتابة جرد مرفوضة
    const read = await f.call('stocktakes/999', 'GET', null, f.sessions.cashier);
    assert.notStrictEqual(read.status, 403, JSON.stringify(read.body));
    const bank = await f.call('bank-accounts/999', 'GET', null, f.sessions.cashier);
    assert.notStrictEqual(bank.status, 403, JSON.stringify(bank.body));
    const count = await f.call('stocktakes/999/count', 'POST', {}, f.sessions.cashier);
    assert.strictEqual(count.status, 403, 'inventory/write ليست للكاشير');
    const pay = await f.call('installment-pay/999', 'POST', { amount: 1 }, f.sessions.cashier);
    assert.notStrictEqual(pay.status, 403, 'sales/write للكاشير — يصل للمعالج');
    // معرّف فاسد على نمط رقمي: لا 200 ولا انهيار
    for (const route of ['bank-accounts/abc', 'stocktakes/abc', 'purchase-invoices/abc',
      'installment-plans/abc', 'repair-day-closings/abc/details']) {
      const out = await f.call(route, 'GET', null, f.sessions.owner);
      assert.ok(out.status >= 400, `${route} => ${out.status}`);
    }
    // مالك على معرّف غائب: يصل للمعالج (404/400) لا بوابة
    const missing = await f.call('bank-accounts/999', 'GET', null, f.sessions.owner);
    assert.ok(missing.status >= 400 && missing.status !== 403, JSON.stringify(missing));
  } finally { f.close(); }
});
