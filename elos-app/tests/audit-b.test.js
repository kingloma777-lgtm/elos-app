'use strict';
/** Audit-B انحدار: تحقق مبالغ الصيانة/الموظفين/الشركاء/الإعدادات/المستخدمين/المتجر. */
const test = require('node:test');
const assert = require('node:assert');
const { AppDatabase } = require('../src/db');
const { SliceBackend } = require('../src/backend/slice');
const { SettingsBackend } = require('../src/backend/settings');
const { RepairBackend } = require('../src/backend/repairs');
const { EmployeeBackend } = require('../src/backend/employees');
const { PartnerBackend } = require('../src/backend/partners');
const { createViews } = require('../src/main/db-views');
const { createAuth } = require('../src/main/auth');
const { createElosDb } = require('../src/main/elos-db');
const { tempDir, dbPaths, cleanup } = require('./helpers');

async function fresh(fn) {
  const dir = tempDir('elos-auditb-');
  const { dbPath, metaPath } = dbPaths(dir);
  const app = new AppDatabase({ dbPath, metaPath });
  app.open();
  const d = app.db;
  d.prepare("INSERT INTO branches (id,code,name,is_hq,is_active) VALUES (1,'HQ','الرئيسية',1,1)").run();
  d.prepare('INSERT OR IGNORE INTO sync_control (id, branch_id) VALUES (1, 1)').run();
  d.prepare("INSERT INTO settings (branch_id,key,value,category) VALUES (0,'currency','EGP','general')").run();
  d.prepare("INSERT INTO payment_wallets (name,type,is_default,is_active,branch_id) VALUES ('كاش','cash',1,1,1)").run();
  d.prepare("INSERT INTO employees (id,name,status,hire_date,branch_id,salary) VALUES (1,'موظف','active','2025-01-01',1,6000)").run();
  d.prepare("INSERT INTO accessories (id,name,purchase_price,sale_price,sell_price,quantity,branch_id) VALUES (1,'جراب',100,250,250,10,1)").run();
  const slice = new SliceBackend({ db: app }); slice.provision();
  const settings = new SettingsBackend({ db: app });
  const views = createViews({ app });
  const auth = createAuth({ app }); auth.provision();
  auth.createUser({ username: 'owner', password: 'owner-1234', role: 'admin' });
  const ctx = {
    app, slice, settings, views, auth,
    repairs: new RepairBackend({ db: app, views }),
    employees: new EmployeeBackend({ db: app, views }),
    partners: new PartnerBackend({ db: app }),
  };
  const handle = createElosDb({ backend: () => ctx, counter: () => {} });
  const sid = auth.login({ username: 'owner', password: 'owner-1234' }).sessionId;
  const call = async (route, method = 'GET', body = null) => {
    const res = await handle({
      url: `elos-db://${route}`, method,
      text: async () => (body === null ? '' : JSON.stringify(body)),
      headers: new Map([['x-session-id', sid]]),
    });
    return { status: res.status, body: await res.json() };
  };
  try { return await fn({ d, call }); } finally { app.close(); cleanup(dir); }
}

const TICKET = {
  customer_name: 'عميل', customer_phone: '01000000000', device_category: 'mobile',
  device_brand: 'Samsung', device_model: 'A55', issue_description: 'شاشة', package_price: 1000,
};

test('Audit-B صيانة: سعر/عربون مستحيل يُرفض بلا كتابة', async () => {
  await fresh(async ({ d, call }) => {
    for (const bad of [
      { ...TICKET, package_price: -500 },
      { ...TICKET, package_price: 'abc' },
      { ...TICKET, package_price: 1e15 },
      { ...TICKET, deposit_amount: -100, deposit_wallet_type: 'cash' },
      { ...TICKET, deposit_amount: 5000, deposit_wallet_type: 'cash' },
    ]) {
      const r = await call('repairs', 'POST', bad);
      assert.ok(r.status >= 400 && r.status < 500, `${r.status} ${JSON.stringify(r.body)}`);
    }
    assert.strictEqual(d.prepare('SELECT COUNT(*) n FROM repair_tickets').get().n, 0);
    assert.strictEqual(d.prepare('SELECT COUNT(*) n FROM repair_payments').get().n, 0);
    const ok = await call('repairs', 'POST', { ...TICKET, deposit_amount: 200, deposit_wallet_type: 'cash' });
    assert.strictEqual(ok.status, 200, JSON.stringify(ok.body));
  });
});

test('Audit-B موظفون: مكافأة/خصم/سلفة غير موجبة ومجهول وحضور مكرر', async () => {
  await fresh(async ({ d, call }) => {
    for (const [route, body] of [
      ['employee-bonus-add', { employee_id: 1, amount: -500 }],
      ['employee-bonus-add', { employee_id: 1, amount: 0 }],
      ['employee-bonus-add', { employee_id: 1, amount: 'abc' }],
      ['employee-deduction-add', { employee_id: 1, amount: -500 }],
      ['employee-advance-add', { employee_id: 1, amount: -100 }],
      ['employee-bonus-add', { employee_id: 424242, amount: 100 }],
    ]) {
      const r = await call(route, 'POST', body);
      assert.ok(r.status >= 400 && r.status < 500, `${route} ${r.status} ${JSON.stringify(r.body)}`);
    }
    assert.strictEqual(d.prepare('SELECT COUNT(*) n FROM employee_bonuses').get().n, 0);
    assert.strictEqual(d.prepare('SELECT COUNT(*) n FROM employee_deductions').get().n, 0);
    assert.strictEqual(d.prepare('SELECT COUNT(*) n FROM employee_advances').get().n, 0);
    const a1 = await call('employee-attendance-add', 'POST', { employee_id: 1, date: '2026-12-16', status: 'present' });
    assert.strictEqual(a1.status, 200, JSON.stringify(a1.body));
    const a2 = await call('employee-attendance-add', 'POST', { employee_id: 1, date: '2026-12-16', status: 'absent' });
    assert.ok(a2.status >= 400, `dup attendance ${a2.status}`);
    const clock = await call('employee-clock', 'POST', { employee_id: 1, action: 'bogus' });
    assert.ok(clock.status >= 400, `bogus clock ${clock.status}`);
  });
});

test('Audit-B شركاء: استثمار سالب ونسب توزيع خارج 0-100', async () => {
  await fresh(async ({ d, call }) => {
    const bad = await call('partners-add', 'POST', { name: 'شريك', share_percentage: 10, investment_amount: -5000 });
    assert.ok(bad.status >= 400 && bad.status < 500, `${bad.status} ${JSON.stringify(bad.body)}`);
    const bad2 = await call('partners-add', 'POST', { name: 'شريك', share_percentage: 10, profit_share_all: 150 });
    assert.ok(bad2.status >= 400, `${bad2.status}`);
    assert.strictEqual(d.prepare('SELECT COUNT(*) n FROM partners').get().n, 0);
  });
});

test('Audit-B إعدادات: ضريبة/كسور/عملة مستحيلة تُرفض', async () => {
  await fresh(async ({ call }) => {
    for (const [key, value] of [['taxRate', '-50'], ['taxRate', '99999'], ['decimal_places', '-3'], ['decimal_places', '99'], ['currency', 'XXX1'], ['__proto__', 'x']]) {
      const r = await call(`settings/${key}`, 'PUT', { value });
      assert.ok(r.status >= 400 && r.status < 500, `${key}=${value} ${r.status}`);
    }
    const ok = await call('settings/taxRate', 'PUT', { value: '14' });
    assert.strictEqual(ok.status, 200, JSON.stringify(ok.body));
  });
});

test('Audit-B مستخدمون: فرع غير موجود واسم ضخم يُرفضان', async () => {
  await fresh(async ({ call }) => {
    const bad = await call('users', 'POST', { username: 'orphan', password: 'pass-1234', role: 'cashier', display_name: 'X', work_branch_id: 999 });
    assert.ok(bad.status >= 400, `${bad.status} ${JSON.stringify(bad.body)}`);
    const huge = await call('users', 'POST', { username: 'huge1', password: 'pass-1234', role: 'cashier', display_name: 'x'.repeat(5000) });
    assert.ok(huge.status >= 400, `${huge.status}`);
  });
});

test('Audit-B متجر: إعدادات مسطّحة تُحفظ فعلًا لا تُتجاهل', async () => {
  await fresh(async ({ call }) => {
    const r = await call('store/settings', 'POST', { slug: 'audit-shop', enabled: true, name: 'Audit Shop' });
    assert.strictEqual(r.status, 200, JSON.stringify(r.body).slice(0, 200));
    assert.strictEqual(r.body.company.slug, 'audit-shop');
    assert.strictEqual(r.body.company.enabled, true);
  });
});
