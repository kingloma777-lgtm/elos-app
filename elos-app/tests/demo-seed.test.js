'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { AppDatabase } = require('../src/db');
const { SliceBackend } = require('../src/backend/slice');
const { SettingsBackend } = require('../src/backend/settings');
const { createViews } = require('../src/main/db-views');
const { createAuth } = require('../src/main/auth');
const { createElosDb } = require('../src/main/elos-db');
const { clientBalanceSQL } = require('../src/main/balance-sql');
const { tempDir, dbPaths, cleanup } = require('./helpers');

async function fresh(fn) {
  const dir = tempDir('elos-demo-');
  const { dbPath, metaPath } = dbPaths(dir);
  const app = new AppDatabase({ dbPath, metaPath });
  app.open();
  const slice = new SliceBackend({ db: app }); slice.provision();
  const settings = new SettingsBackend({ db: app });
  const views = createViews({ app });
  const auth = createAuth({ app }); auth.provision();
  const ctx = { app, slice, settings, views, auth };
  const handle = createElosDb({ backend: () => ctx, counter: () => {} });
  const call = async (route, method = 'GET', body = null, sid = null) => {
    const res = await handle({
      url: `elos-db://${route}`, method,
      text: async () => (body === null ? '' : JSON.stringify(body)),
      headers: new Map(sid ? [['x-session-id', sid]] : []),
    });
    return { status: res.status, body: await res.json() };
  };
  try { return await fn({ app, d: app.db, ctx, auth, call }); }
  finally { app.close(); cleanup(dir); }
}

async function seeded(fn) {
  return fresh(async (env) => {
    const r = await env.call('demo/seed', 'POST', { confirm: true });
    assert.strictEqual(r.status, 200, JSON.stringify(r.body));
    return fn({ ...env, seed: r.body });
  });
}
const login = async (call, u) => {
  const r = await call('auth/login', 'POST', { username: u, password: 'demo1234' });
  assert.strictEqual(r.status, 200, JSON.stringify(r.body));
  return r.body.sessionId;
};
const one = (d, sql, ...a) => d.prepare(sql).get(...a);

test('demo-1 زرع نوفمبر كامل: كل يوم عمليات وكل قسم فيه بيانات', () => seeded(async ({ d, seed }) => {
  assert.strictEqual(seed.alreadySeeded, false);
  assert.deepStrictEqual(seed.accounts.map((a) => a.username), ['owner', 'manager', 'cashier']);
  for (const t of ['sales', 'accessory_movements', 'purchases', 'purchase_invoices', 'clients',
    'suppliers', 'devices', 'accessories', 'repair_tickets', 'installment_plans',
    'safe_transactions', 'employees', 'partners', 'store_requests', 'money_transfers',
    'employee_attendance', 'employee_salaries', 'shift_closings', 'stocktakes']) {
    assert.ok(one(d, `SELECT COUNT(*) c FROM ${t}`).c > 0, t);
  }
  const days = one(d, `SELECT COUNT(DISTINCT date(created_at)) c FROM sales
    WHERE created_at LIKE '2026-11-%'`).c;
  assert.strictEqual(days, 30, 'مبيعات كل أيام نوفمبر');
  assert.ok(one(d, "SELECT COUNT(*) c FROM sales WHERE created_at LIKE '2026-11-%'").c >= 60);
  assert.ok(one(d, "SELECT COUNT(*) c FROM repair_tickets WHERE created_at LIKE '2026-11-%'").c >= 30);
  assert.strictEqual(one(d, "SELECT value FROM settings WHERE branch_id=0 AND key='demoMode'").value, 'true');
  assert.strictEqual(one(d, "SELECT value FROM settings WHERE branch_id=0 AND key='setupCompleted'").value, 'true');
}));

test('demo-2 ثوابت مخزون وأقساط وخزنة وموردين وصيانة', () => seeded(async ({ d }) => {
  // أجهزة مباعة ليست في المخزون، والمتاحة كمية موجبة
  assert.strictEqual(one(d, `SELECT COUNT(*) c FROM devices dv JOIN sales s ON s.device_id = dv.id
    WHERE s.status='completed' AND dv.status='in_stock'`).c, 0);
  assert.ok(one(d, "SELECT COUNT(*) c FROM devices WHERE status='in_stock'").c > 0);
  assert.strictEqual(one(d, 'SELECT COUNT(*) c FROM accessories WHERE quantity < 0').c, 0);
  assert.strictEqual(one(d, 'SELECT COUNT(*) c FROM repair_parts WHERE qty < 0').c, 0);
  // كمية إكسسوار = آخر حركة
  for (const a of d.prepare('SELECT id, quantity FROM accessories').all()) {
    const last = one(d, `SELECT quantity_after FROM accessory_movements
      WHERE accessory_id=? ORDER BY id DESC LIMIT 1`, a.id);
    assert.strictEqual(a.quantity, last.quantity_after, `accessory ${a.id}`);
  }
  // أقساط: مجموع الدفعات = المتبقي، والمدفوع مقدمًا + المتبقي = الإجمالي
  for (const p of d.prepare('SELECT * FROM installment_plans').all()) {
    const sum = one(d, 'SELECT COALESCE(SUM(amount),0) t, COUNT(*) c FROM installment_payments WHERE plan_id=?', p.id);
    assert.strictEqual(sum.c, p.installments_count);
    assert.ok(Math.abs(sum.t - p.remaining_amount) < 1, `plan ${p.id}`);
    assert.ok(Math.abs(p.down_payment + p.remaining_amount - p.total_amount) < 1);
  }
  // خزنة موجبة وموردون مخزّن = مشتق تقريبي عبر balance_before/after آخر حركة
  const safe = one(d, `SELECT COALESCE(SUM(CASE WHEN type IN ('deposit','sale') THEN amount
    WHEN type IN ('withdrawal','purchase','expense','transfer') THEN -amount ELSE 0 END),0) t
    FROM safe_transactions WHERE deleted_at IS NULL`).t;
  assert.ok(safe > 0, `safe ${safe}`);
  for (const s of d.prepare('SELECT id, balance FROM suppliers').all()) {
    const last = one(d, `SELECT balance_after FROM supplier_transactions
      WHERE supplier_id=? ORDER BY id DESC LIMIT 1`, s.id);
    if (last) assert.ok(Math.abs(s.balance - last.balance_after) < 0.01, `supplier ${s.id}`);
  }
  // صيانة مسلّمة مدفوعة بالكامل
  assert.strictEqual(one(d, `SELECT COUNT(*) c FROM repair_tickets rt WHERE rt.status='delivered'
    AND ABS(rt.total_cost - COALESCE((SELECT SUM(amount) FROM repair_payments rp WHERE rp.ticket_id=rt.id),0)) > 1`).c, 0);
  // رصيد عميل مشتق لا سالب بلا سبب
  const neg = one(d, `SELECT COUNT(*) c FROM clients c WHERE ${clientBalanceSQL('c')} < -1`).c;
  assert.strictEqual(neg, 0);
}));

test('demo-3 idempotent ورفض فوق بيانات حقيقية', () => seeded(async ({ call, d }) => {
  const before = one(d, 'SELECT COUNT(*) c FROM sales').c;
  const again = await call('demo/seed', 'POST', { confirm: true });
  assert.strictEqual(again.status, 200);
  assert.strictEqual(again.body.alreadySeeded, true);
  assert.strictEqual(one(d, 'SELECT COUNT(*) c FROM sales').c, before);
  const noConfirm = await call('demo/seed', 'POST', {});
  assert.strictEqual(noConfirm.status, 400);
}));

test('demo-4 قاعدة فيها بيانات حقيقية ترفض الزرع', () => fresh(async ({ call, d }) => {
  d.prepare("INSERT INTO clients (name, branch_id) VALUES ('عميل حقيقي', 1)").run();
  const r = await call('demo/seed', 'POST', { confirm: true });
  assert.strictEqual(r.status, 409, JSON.stringify(r.body));
  assert.strictEqual(one(d, 'SELECT COUNT(*) c FROM sales').c, 0);
}));

test('demo-5 حسابات demo تدخل وصلاحيات وعزل فرع', () => seeded(async ({ call, d }) => {
  const ownerSid = await login(call, 'owner');
  const cashierSid = await login(call, 'cashier');
  await login(call, 'manager');
  const status = await call('demo/status');
  assert.strictEqual(status.body.demoMode, true);
  assert.ok(status.body.counts.sales >= 60);
  // كاشير لا يعيد الضبط
  const denied = await call('demo/reset', 'POST', { confirm: true }, cashierSid);
  assert.strictEqual(denied.status, 403, JSON.stringify(denied.body));
  // بيانات فرع 2 موجودة ومعزولة بعلامة الفرع
  assert.ok(one(d, 'SELECT COUNT(*) c FROM devices WHERE branch_id=2').c > 0);
  assert.ok(one(d, 'SELECT COUNT(*) c FROM clients WHERE branch_id=2').c > 0);
  assert.ok(ownerSid);
}));

test('demo-6 إعادة ضبط مدير تعود فارغة وتسمح بزرع جديد', () => seeded(async ({ call, d }) => {
  const sid = await login(call, 'owner');
  const noConfirm = await call('demo/reset', 'POST', {}, sid);
  assert.strictEqual(noConfirm.status, 400);
  const r = await call('demo/reset', 'POST', { confirm: true }, sid);
  assert.strictEqual(r.status, 200, JSON.stringify(r.body));
  assert.strictEqual(r.body.empty, true);
  assert.strictEqual(one(d, 'SELECT COUNT(*) c FROM sales').c, 0);
  assert.strictEqual(one(d, 'SELECT COUNT(*) c FROM auth_users').c, 0);
  const status = await call('demo/status');
  assert.strictEqual(status.body.demoMode, false);
  assert.strictEqual(status.body.canSeed, true);
  const again = await call('demo/seed', 'POST', { confirm: true });
  assert.strictEqual(again.status, 200, JSON.stringify(again.body));
  assert.ok(one(d, 'SELECT COUNT(*) c FROM sales').c >= 60);
}));
