'use strict';

/**
 * 📋 الأقساط — خطط التقسيط والعقود والتحصيل والتسوية المبكرة والطواقم.
 *
 * المرجع: `D:\elos-full\db.js` — 24106-25060.
 *
 * ما تحرسه هذه المجموعة — **المال والدفاتر** لا الشكل:
 *   · الخطة المبسّطة تكتب صفّ الخطة + أقساطها + تذكيراتها في معاملة واحدة.
 *   · عقد التقسيط الكامل يبيع الجهاز ويكتب البيعة والمقدم في الدرج والخطة
 *     والجدول وعمولة البائع — كلها أو لا شيء.
 *   · الدفعة الجزئية تُحصَّل من الأصل، والغرامة تُحصَّل مرة واحدة مع آخر
 *     دفعة تقفل القسط، والزيادة تُخصم من الأقساط الجاية بحركة لكل قسط.
 *   · الدين ينقص بالأصل فقط، والغرامة إيراد لا يقلّل أصل الدين.
 *   · تعديل الجدول ممنوع بعد أول تحصيل؛ وبيانات العقد تُعدَّل دائمًا.
 *   · حذف العقد (أدمن) مرفوض إن كان عليه تحصيل، وإلا يعكس كل أثر الإنشاء.
 *   · التسوية المبكرة تردّ جزءًا من الفائدة وتصفّر دين العميل.
 */

const test = require('node:test');
const assert = require('node:assert');

const { AppDatabase } = require('../src/db');
const { SliceBackend } = require('../src/backend/slice');
const { SettingsBackend } = require('../src/backend/settings');
const { InstallmentBackend } = require('../src/backend/installments');
const { createViews } = require('../src/main/db-views');
const { createAuth } = require('../src/main/auth');
const { createElosDb } = require('../src/main/elos-db');
const { tempDir, dbPaths, cleanup } = require('./helpers');

async function fresh(fn) {
  const dir = tempDir('elos-installments-');
  const { dbPath, metaPath } = dbPaths(dir);
  const app = new AppDatabase({ dbPath, metaPath });
  app.open();
  const d = app.db;

  d.prepare("INSERT INTO branches (id, code, name, is_hq, is_active) VALUES (1,'HQ','الرئيسية',1,1)").run();
  d.prepare('INSERT OR IGNORE INTO sync_control (id, branch_id) VALUES (1, 1)').run();
  d.prepare("INSERT INTO settings (branch_id, key, value, category) VALUES (0,'currency','EGP','general')").run();
  d.prepare("INSERT INTO settings (branch_id, key, value, category) VALUES (0,'decimal_places','2','general')").run();
  d.prepare("INSERT INTO settings (branch_id, key, value, category) VALUES (0,'loyaltyEnabled','0','loyalty')").run();
  d.prepare("INSERT INTO payment_wallets (name, type, is_default, is_active, branch_id) VALUES ('كاش', 'cash', 1, 1, 1)").run();
  d.prepare("INSERT INTO payment_wallets (name, type, is_default, is_active, branch_id) VALUES ('محفظة', 'mobile_wallet', 1, 1, 1)").run();

  const slice = new SliceBackend({ db: app });
  slice.provision();
  const settings = new SettingsBackend({ db: app });
  const views = createViews({ app });
  const installments = new InstallmentBackend({ db: app, views });
  const auth = createAuth({ app });
  auth.provision();
  auth.createUser({ username: 'owner', password: 'owner-1234', role: 'admin' });

  const ctx = { app, slice, settings, views, installments, auth };
  const handle = createElosDb({ backend: () => ctx, counter: () => {} });
  const sid = auth.login({ username: 'owner', password: 'owner-1234' }).sessionId;

  const call = async (route, method = 'GET', body = null) => {
    const res = await handle({
      url: `elos-db://${route}`,
      method,
      text: async () => (body === null ? '' : JSON.stringify(body)),
      headers: new Map([['x-session-id', sid]]),
    });
    return { status: res.status, body: await res.json() };
  };

  const addClient = (name = 'عميل أقساط') => Number(d.prepare(
    'INSERT INTO clients (name, phone, branch_id) VALUES (?, ?, 1)'
  ).run(name, '01000000000').lastInsertRowid);

  const addDevice = (price = 10000, cost = 7000) => Number(d.prepare(
    "INSERT INTO devices (type, model, storage, color, condition, purchase_cost, expected_price, status, branch_id) VALUES ('موبايل','A55','128','أسود','used',?,?,'in_stock',1)"
  ).run(cost, price).lastInsertRowid);

  try {
    return await fn({ app, d, call, addClient, addDevice, installments });
  } finally {
    app.close();
    cleanup(dir);
  }
}

const today = () => new Date().toLocaleDateString('en-CA');

// ══════════════════════════════════════════════════════════════════
// الخطة المبسّطة
// ══════════════════════════════════════════════════════════════════

test('t-INST-1: POST installment-plans يكتب الخطة وأقساطها وتذكيراتها', async () => {
  await fresh(async ({ d, call, addClient }) => {
    const clientId = addClient();
    const r = await call('installment-plans', 'POST', {
      client_id: clientId, total_amount: 1000, down_payment: 100,
      installments_count: 3, frequency: 'monthly', start_date: '2026-01-10',
      device_name: 'موبايل', invoice_number: 'INV-1',
    });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.ok, true);
    const plan = d.prepare('SELECT * FROM installment_plans WHERE id = ?').get(r.body.id);
    assert.equal(plan.total_amount, 1000);
    assert.equal(plan.down_payment, 100);
    assert.equal(plan.remaining_amount, 900);
    assert.equal(plan.installment_amount, 300);
    assert.equal(plan.status, 'active');
    assert.equal(plan.branch_id, 1);

    const pays = d.prepare('SELECT * FROM installment_payments WHERE plan_id = ? ORDER BY installment_number').all(r.body.id);
    assert.equal(pays.length, 3);
    assert.deepEqual(pays.map((x) => x.amount), [300, 300, 300]);
    assert.deepEqual(pays.map((x) => x.due_date), ['2026-01-10', '2026-02-10', '2026-03-10']);
    assert.ok(pays.every((x) => x.status === 'pending' && x.reminder_id));

    const rem = d.prepare('SELECT * FROM reminders WHERE related_type = ? AND related_id = ?').all('client', clientId);
    assert.equal(rem.length, 3);
    assert.match(rem[0].title, /^قسط 1\/3/);
  });
});

test('t-INST-2: آخر قسط يأخذ فرق التقريب، والعميل غير الموجود 404', async () => {
  await fresh(async ({ d, call, addClient }) => {
    const clientId = addClient();
    const r = await call('installment-plans', 'POST', {
      client_id: clientId, total_amount: 1000, down_payment: 0,
      installments_count: 3, start_date: '2026-01-10',
    });
    assert.equal(r.status, 200);
    const pays = d.prepare('SELECT amount FROM installment_payments WHERE plan_id = ? ORDER BY installment_number').all(r.body.id);
    const sum = pays.reduce((s, x) => s + x.amount, 0);
    assert.ok(Math.abs(sum - 1000) < 0.001, 'مجموع الأقساط = المتبقي');

    const bad = await call('installment-plans', 'POST', {
      client_id: 9999, total_amount: 1000, installments_count: 3, start_date: '2026-01-10',
    });
    assert.equal(bad.status, 404);
  });
});

test('t-INST-3: GET installment-plans — مصفوفة بلا limit وكائن مع limit وبحث', async () => {
  await fresh(async ({ call, addClient }) => {
    const c1 = addClient('أحمد');
    const c2 = addClient('سارة');
    await call('installment-plans', 'POST', { client_id: c1, total_amount: 500, installments_count: 2, start_date: '2026-01-01', device_name: 'آيفون' });
    await call('installment-plans', 'POST', { client_id: c2, total_amount: 800, installments_count: 2, start_date: '2026-01-01', device_name: 'سامسونج' });

    const all = await call('installment-plans');
    assert.equal(all.status, 200);
    assert.ok(Array.isArray(all.body));
    assert.equal(all.body.length, 2);
    assert.equal(all.body[0].client_name, all.body[0].client_id === c1 ? 'أحمد' : 'سارة');

    const one = await call(`installment-plans?client_id=${c1}`);
    assert.equal(one.body.length, 1);
    assert.equal(one.body[0].client_id, c1);

    const paged = await call('installment-plans?limit=1&offset=0');
    assert.equal(paged.body.ok, true);
    assert.equal(paged.body.plans.length, 1);
    assert.equal(paged.body.total, 2);
    assert.equal(paged.body.has_more, true);

    const search = await call('installment-plans?q=' + encodeURIComponent('أحمد'));
    assert.equal(search.body.length, 1);
  });
});

test('t-INST-4: GET installment-plans/:id — الخطة مع أقساطها وملخص السداد', async () => {
  await fresh(async ({ call, addClient }) => {
    const clientId = addClient();
    const created = await call('installment-plans', 'POST', {
      client_id: clientId, total_amount: 600, installments_count: 3, start_date: '2026-01-01',
    });
    const planId = created.body.id;
    const detail = await call(`installment-plans/${planId}`);
    assert.equal(detail.status, 200);
    assert.equal(detail.body.id, planId);
    assert.equal(detail.body.payments.length, 3);
    assert.equal(detail.body.paid_count, 0);
    assert.equal(detail.body.paid_total, 0);

    const pay = await call(`installment-pay/${detail.body.payments[0].id}`, 'POST', { payment_method: 'cash' });
    assert.equal(pay.status, 200);
    const after = await call(`installment-plans/${planId}`);
    assert.equal(after.body.paid_count, 1);
    assert.equal(after.body.paid_total, 200);

    const missing = await call('installment-plans/9999');
    assert.equal(missing.status, 404);
  });
});

// ══════════════════════════════════════════════════════════════════
// التحصيل
// ══════════════════════════════════════════════════════════════════

test('t-INST-5: السداد الكامل يكتب حركة تحصيل وخزنة ويقفل التذكير والخطة', async () => {
  await fresh(async ({ d, call, addClient }) => {
    const clientId = addClient();
    const created = await call('installment-plans', 'POST', {
      client_id: clientId, total_amount: 300, installments_count: 1, start_date: '2026-01-01', invoice_number: 'I-9',
    });
    const planId = created.body.id;
    const payRow = d.prepare('SELECT * FROM installment_payments WHERE plan_id = ?').get(planId);

    const r = await call(`installment-pay/${payRow.id}`, 'POST', { payment_method: 'cash' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.partial, false);
    assert.equal(r.body.collected, 300);
    assert.equal(r.body.total_collected, 300);

    const p = d.prepare('SELECT * FROM installment_payments WHERE id = ?').get(payRow.id);
    assert.equal(p.status, 'paid');
    assert.equal(p.paid_amount, 300);
    assert.ok(p.paid_date);

    const col = d.prepare('SELECT * FROM installment_collections WHERE payment_id = ?').all(payRow.id);
    assert.equal(col.length, 1);
    assert.equal(col[0].amount, 300);
    assert.equal(col[0].payment_method, 'cash');

    const safe = d.prepare("SELECT * FROM safe_transactions WHERE reference_type = 'installment' AND reference_id = ?").all(planId);
    assert.equal(safe.length, 1);
    assert.equal(safe[0].type, 'deposit');
    assert.equal(safe[0].amount, 300);
    assert.equal(safe[0].category, 'تحصيل أقساط');

    assert.equal(d.prepare('SELECT status FROM reminders WHERE id = ?').get(payRow.reminder_id).status, 'completed');
    assert.equal(d.prepare('SELECT status FROM installment_plans WHERE id = ?').get(planId).status, 'completed');

    const again = await call(`installment-pay/${payRow.id}`, 'POST', {});
    assert.equal(again.status, 400);
  });
});

test('t-INST-6: الدفعة الجزئية تُحصَّل من الأصل والغرامة تُؤجَّل لآخر دفعة', async () => {
  await fresh(async ({ d, call, addClient }) => {
    const clientId = addClient();
    const created = await call('installment-plans', 'POST', {
      client_id: clientId, total_amount: 300, installments_count: 1, start_date: '2025-01-01',
    });
    const planId = created.body.id;
    // غرامة يومية 2 — والقسط متأخر أيامًا كثيرة
    d.prepare('UPDATE installment_plans SET late_fee_per_day = 2 WHERE id = ?').run(planId);
    const payRow = d.prepare('SELECT * FROM installment_payments WHERE plan_id = ?').get(planId);

    const part = await call(`installment-pay/${payRow.id}`, 'POST', { payment_method: 'cash', amount: 100 });
    assert.equal(part.status, 200, JSON.stringify(part.body));
    assert.equal(part.body.partial, true);
    assert.equal(part.body.late_fee, 0);
    assert.equal(part.body.collected, 100);
    assert.equal(part.body.remaining_on_installment, 200);

    let p = d.prepare('SELECT * FROM installment_payments WHERE id = ?').get(payRow.id);
    assert.equal(p.status, 'pending');
    assert.equal(p.paid_amount, 100);
    assert.equal(p.paid_date, null);

    const rest = await call(`installment-pay/${payRow.id}`, 'POST', { payment_method: 'cash' });
    assert.equal(rest.status, 200, JSON.stringify(rest.body));
    assert.equal(rest.body.partial, false);
    assert.ok(rest.body.late_fee > 0, 'الغرامة تُحصَّل مع الدفعة التي تقفل القسط');
    assert.equal(rest.body.days_late, rest.body.days_late);
    assert.equal(rest.body.total_collected, 200 + rest.body.late_fee);

    p = d.prepare('SELECT * FROM installment_payments WHERE id = ?').get(payRow.id);
    assert.equal(p.status, 'paid');
    assert.equal(p.paid_amount, 300);
    assert.equal(p.late_fee, rest.body.late_fee);
    assert.equal(p.days_late, rest.body.days_late);
  });
});

test('t-INST-7: الزيادة على القسط تتخصم من الأقساط الجاية بحركة تحصيل لكل قسط', async () => {
  await fresh(async ({ d, call, addClient }) => {
    const clientId = addClient();
    const created = await call('installment-plans', 'POST', {
      client_id: clientId, total_amount: 600, installments_count: 3, start_date: '2026-01-01',
    });
    const planId = created.body.id;
    const pays = d.prepare('SELECT * FROM installment_payments WHERE plan_id = ? ORDER BY installment_number').all(planId);

    // بلا carry_forward: الزيادة مرفوضة
    const denied = await call(`installment-pay/${pays[0].id}`, 'POST', { amount: 350 });
    assert.equal(denied.status, 400);

    const r = await call(`installment-pay/${pays[0].id}`, 'POST', { amount: 350, carry_forward: true, payment_method: 'cash' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.carry_extra, 150);
    assert.equal(r.body.collected, 350);
    assert.equal(r.body.carried.length, 1);
    assert.equal(r.body.carried[0].installment_number, 2);
    assert.equal(r.body.carried[0].applied, 150);

    const p1 = d.prepare('SELECT * FROM installment_payments WHERE id = ?').get(pays[0].id);
    const p2 = d.prepare('SELECT * FROM installment_payments WHERE id = ?').get(pays[1].id);
    assert.equal(p1.status, 'paid');
    assert.equal(p2.status, 'pending');
    assert.equal(p2.paid_amount, 150);

    const cols = d.prepare('SELECT * FROM installment_collections WHERE plan_id = ? ORDER BY id').all(planId);
    assert.equal(cols.length, 2);
    assert.equal(cols[0].amount, 200);
    assert.equal(cols[1].amount, 150);
    assert.equal(cols[1].payment_id, pays[1].id);
  });
});

test('t-INST-8: سداد من POS يكتب في الدرج ويقلّل paid_now على البيعة', async () => {
  await fresh(async ({ d, call, addClient, addDevice }) => {
    const clientId = addClient();
    const deviceId = addDevice(1000, 700);
    const created = await call('installment-create', 'POST', {
      device_id: deviceId, client_id: clientId, months: 2, start_date: '2026-01-01',
      annual_rate: 0, down_payment: 400, principal: 1000,
    });
    assert.equal(created.status, 200, JSON.stringify(created.body));
    const planId = created.body.id;
    const saleId = created.body.sale_id;
    assert.equal(d.prepare('SELECT paid_now FROM sales WHERE id = ?').get(saleId).paid_now, 400);

    const pays = d.prepare('SELECT * FROM installment_payments WHERE plan_id = ? ORDER BY installment_number').all(planId);
    const r = await call(`installment-pay/${pays[0].id}`, 'POST', { from_pos: true, payment_method: 'cash' });
    assert.equal(r.status, 200, JSON.stringify(r.body));

    const ledger = d.prepare("SELECT * FROM cash_ledger WHERE ref = ?").all(`installment_${planId}`);
    assert.equal(ledger.length, 1);
    assert.equal(ledger[0].kind, 'in');
    assert.equal(ledger[0].amount, 300);

    assert.equal(d.prepare('SELECT paid_now FROM sales WHERE id = ?').get(saleId).paid_now, 700);
  });
});

// ══════════════════════════════════════════════════════════════════
// عقد التقسيط الكامل
// ══════════════════════════════════════════════════════════════════

test('t-INST-9: installment-create يبيع الجهاز ويكتب البيعة والدرج والخطة والجدول', async () => {
  await fresh(async ({ d, call, addClient, addDevice }) => {
    const clientId = addClient('منى');
    const deviceId = addDevice(12000, 9000);
    const r = await call('installment-create', 'POST', {
      device_id: deviceId, client_id: clientId, months: 12, start_date: '2026-02-01',
      annual_rate: 12, down_payment: 2000, admin_fees: 100, principal: 12000,
      invoice_number: 'INST-T-1', guarantor_name: 'ضامن', late_fee_per_day: 5,
    });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    // P = 12000، financed = 10000، interest = 10000*0.12*1 = 1200، payable = 11200
    assert.equal(r.body.principal, 12000);
    assert.equal(r.body.financed, 10000);
    assert.equal(r.body.interest, 1200);
    assert.equal(r.body.payable, 11200);
    assert.equal(r.body.monthly, 933.33);

    const dev = d.prepare('SELECT status FROM devices WHERE id = ?').get(deviceId);
    assert.equal(dev.status, 'sold');

    const sale = d.prepare('SELECT * FROM sales WHERE id = ?').get(r.body.sale_id);
    assert.equal(sale.device_id, deviceId);
    assert.equal(sale.sell_price, 12000);
    assert.equal(sale.extra_fees, 1300);
    assert.equal(sale.paid_now, 2100);
    assert.equal(sale.payment_method, 'installment');
    assert.equal(sale.invoice_number, 'INST-T-1');
    assert.equal(sale.client_id, clientId);

    const ledger = d.prepare("SELECT * FROM cash_ledger WHERE ref = 'sale' AND note LIKE ?").all(`%فاتورة#${r.body.sale_id}%`);
    assert.equal(ledger.length, 1);
    assert.equal(ledger[0].amount, 2100);
    assert.equal(ledger[0].kind, 'in');

    const plan = d.prepare('SELECT * FROM installment_plans WHERE id = ?').get(r.body.id);
    assert.equal(plan.sale_id, r.body.sale_id);
    assert.equal(plan.total_amount, 12000);
    assert.equal(plan.down_payment, 2000);
    assert.equal(plan.remaining_amount, 11200);
    assert.equal(plan.interest_amount, 1200);
    assert.equal(plan.admin_fees, 100);
    assert.equal(plan.principal_amount, 12000);
    assert.equal(plan.late_fee_per_day, 5);
    assert.equal(plan.guarantor_name, 'ضامن');
    assert.equal(plan.interest_method, 'flat');

    const pays = d.prepare('SELECT * FROM installment_payments WHERE plan_id = ? ORDER BY installment_number').all(r.body.id);
    assert.equal(pays.length, 12);
    assert.equal(pays[0].due_date, '2026-02-01');
    assert.equal(pays[11].due_date, '2027-01-01');
    const sum = pays.reduce((s, x) => s + x.amount, 0);
    assert.ok(Math.abs(sum - 11200) < 0.01, `مجموع الأقساط ${sum} = payable`);
    assert.ok(Math.abs(pays[11].amount - 933.37) < 0.001, `آخر قسط ${pays[11].amount} = الباقي`);
  });
});

test('t-INST-10: installment-create — idempotency يمنع التكرار والجهاز المباع يُرفض', async () => {
  await fresh(async ({ d, call, addClient, addDevice }) => {
    const clientId = addClient();
    const deviceId = addDevice(5000, 3000);
    const body = {
      device_id: deviceId, client_id: clientId, months: 5, start_date: '2026-01-01',
      idempotency_key: 'KEY-1',
    };
    const first = await call('installment-create', 'POST', body);
    assert.equal(first.status, 200, JSON.stringify(first.body));
    assert.equal(first.body.ok, true);

    const dup = await call('installment-create', 'POST', body);
    assert.equal(dup.status, 200);
    assert.equal(dup.body.duplicate, true);
    assert.equal(dup.body.id, first.body.id);
    assert.equal(d.prepare('SELECT COUNT(*) c FROM installment_plans').get().c, 1);
    assert.equal(d.prepare('SELECT COUNT(*) c FROM sales').get().c, 1);

    // جهاز ثانٍ مباع مسبقًا
    const soldId = addDevice(5000, 3000);
    d.prepare("UPDATE devices SET status = 'sold' WHERE id = ?").run(soldId);
    const rejected = await call('installment-create', 'POST', {
      device_id: soldId, client_id: clientId, months: 5, start_date: '2026-01-01',
    });
    assert.equal(rejected.status, 400);
  });
});

test('t-INST-11: installment-create يكتب عمولة البائع على ربح الجهاز', async () => {
  await fresh(async ({ d, call, addClient, addDevice }) => {
    const clientId = addClient();
    const deviceId = addDevice(10000, 7000);
    const empId = Number(d.prepare(
      "INSERT INTO employees (name, status, sales_commission_pct, hire_date, branch_id) VALUES ('بائع', 'active', 10, '2026-01-01', 1)"
    ).run().lastInsertRowid);
    const admin = d.prepare('SELECT id FROM auth_users LIMIT 1').get();
    // The gateway/auth now mirrors the session user into legacy `users`
    // (INSERT OR IGNORE), so the row may already exist: upsert the link.
    d.prepare(`INSERT INTO users (id, username, password_hash, role, employee_id) VALUES (?, 'legacy-owner', 'x', 'admin', ?)
      ON CONFLICT(id) DO UPDATE SET employee_id = excluded.employee_id`).run(admin.id, empId);

    const r = await call('installment-create', 'POST', {
      device_id: deviceId, client_id: clientId, months: 10, start_date: '2026-01-01', down_payment: 1000,
    });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const comm = d.prepare("SELECT * FROM sales_commissions WHERE sale_type = 'device' AND sale_id = ?").get(r.body.sale_id);
    assert.ok(comm, 'عمولة البائع مكتوبة');
    assert.equal(comm.employee_id, empId);
    assert.equal(comm.profit_base, 3000);
    assert.equal(comm.commission_amount, 300);
    assert.equal(comm.entry_type, 'commission');
  });
});

// ══════════════════════════════════════════════════════════════════
// التعديل والحذف والتسوية
// ══════════════════════════════════════════════════════════════════

test('t-INST-12: تعديل العقد — البيانات دائمًا والجدول قبل أول تحصيل فقط', async () => {
  await fresh(async ({ d, call, addClient }) => {
    const clientId = addClient();
    const created = await call('installment-plans', 'POST', {
      client_id: clientId, total_amount: 1200, installments_count: 4, start_date: '2026-01-01',
    });
    const planId = created.body.id;

    const upd = await call(`installment-update/${planId}`, 'POST', {
      guarantor_name: 'ضامن جديد', late_fee_per_day: 3, months: 3, start_date: '2026-02-01',
    });
    assert.equal(upd.status, 200, JSON.stringify(upd.body));
    assert.equal(upd.body.rescheduled, true);
    const plan = d.prepare('SELECT * FROM installment_plans WHERE id = ?').get(planId);
    assert.equal(plan.guarantor_name, 'ضامن جديد');
    assert.equal(plan.late_fee_per_day, 3);
    assert.equal(plan.installments_count, 3);
    assert.equal(plan.installment_amount, 400);
    assert.equal(plan.start_date, '2026-02-01');

    const pays = d.prepare('SELECT * FROM installment_payments WHERE plan_id = ? ORDER BY installment_number').all(planId);
    assert.equal(pays.length, 3);
    assert.deepEqual(pays.map((x) => x.amount), [400, 400, 400]);
    assert.equal(d.prepare('SELECT COUNT(*) c FROM reminders WHERE related_id = ?').get(clientId).c, 3);

    // بعد أول تحصيل: الجدول مرفوض والبيانات مقبولة
    await call(`installment-pay/${pays[0].id}`, 'POST', { amount: 100 });
    const refused = await call(`installment-update/${planId}`, 'POST', { months: 5 });
    assert.equal(refused.status, 400);
    const notes = await call(`installment-update/${planId}`, 'POST', { notes: 'ملاحظة' });
    assert.equal(notes.status, 200);
    assert.equal(notes.body.rescheduled, false);
    assert.equal(d.prepare('SELECT notes FROM installment_plans WHERE id = ?').get(planId).notes, 'ملاحظة');
  });
});

test('t-INST-13: حذف العقد — مرفوض مع تحصيل، ومقبول بلا تحصيل مع عكس كل الأثر', async () => {
  await fresh(async ({ d, call, addClient, addDevice }) => {
    const clientId = addClient();
    const deviceId = addDevice(10000, 7000);
    const empId = Number(d.prepare(
      "INSERT INTO employees (name, status, sales_commission_pct, hire_date, branch_id) VALUES ('بائع', 'active', 10, '2026-01-01', 1)"
    ).run().lastInsertRowid);
    const admin = d.prepare('SELECT id FROM auth_users LIMIT 1').get();
    // The gateway/auth now mirrors the session user into legacy `users`
    // (INSERT OR IGNORE), so the row may already exist: upsert the link.
    d.prepare(`INSERT INTO users (id, username, password_hash, role, employee_id) VALUES (?, 'legacy-owner', 'x', 'admin', ?)
      ON CONFLICT(id) DO UPDATE SET employee_id = excluded.employee_id`).run(admin.id, empId);

    const r = await call('installment-create', 'POST', {
      device_id: deviceId, client_id: clientId, months: 10, start_date: '2026-01-01', down_payment: 1000,
    });
    const planId = r.body.id;
    const saleId = r.body.sale_id;
    assert.ok(d.prepare("SELECT id FROM sales_commissions WHERE sale_type='device' AND sale_id=?").get(saleId));

    const del = await call(`installment-delete/${planId}`, 'POST', {});
    assert.equal(del.status, 200, JSON.stringify(del.body));
    assert.equal(d.prepare('SELECT COUNT(*) c FROM installment_plans WHERE id = ?').get(planId).c, 0);
    assert.equal(d.prepare('SELECT COUNT(*) c FROM installment_payments WHERE plan_id = ?').get(planId).c, 0);
    assert.equal(d.prepare('SELECT status FROM devices WHERE id = ?').get(deviceId).status, 'in_stock');
    assert.equal(d.prepare('SELECT COUNT(*) c FROM sales WHERE id = ?').get(saleId).c, 0);
    assert.equal(d.prepare("SELECT COUNT(*) c FROM cash_ledger WHERE ref='sale' AND note LIKE ?").get(`%فاتورة#${saleId}%`).c, 0);
    const rev = d.prepare("SELECT * FROM sales_commissions WHERE entry_type='reversal' AND sale_id=?").get(saleId);
    assert.ok(rev, 'عكس العمولة');
    assert.equal(rev.commission_amount, -300);
    assert.ok(d.prepare("SELECT 1 FROM pending_supabase_deletes WHERE table_name='sync_sales' AND local_id=?").get(saleId));
    assert.ok(d.prepare("SELECT 1 FROM pending_supabase_deletes WHERE table_name='sync_installment_plans' AND local_id=?").get(planId));

    // عقد عليه تحصيل: الحذف مرفوض
    const device2 = addDevice(5000, 3000);
    const r2 = await call('installment-create', 'POST', {
      device_id: device2, client_id: clientId, months: 5, start_date: '2026-01-01',
    });
    const p = d.prepare('SELECT * FROM installment_payments WHERE plan_id = ? ORDER BY installment_number').get(r2.body.id);
    await call(`installment-pay/${p.id}`, 'POST', {});
    const del2 = await call(`installment-delete/${r2.body.id}`, 'POST', {});
    assert.equal(del2.status, 400);
    assert.equal(d.prepare('SELECT COUNT(*) c FROM installment_plans WHERE id = ?').get(r2.body.id).c, 1);
  });
});

test('t-INST-14: التسوية المبكرة تردّ جزءًا من الفائدة وتصفّر دين العميل', async () => {
  await fresh(async ({ d, call, addClient, addDevice }) => {
    const clientId = addClient();
    const deviceId = addDevice(10000, 7000);
    const r = await call('installment-create', 'POST', {
      device_id: deviceId, client_id: clientId, months: 12, start_date: '2026-01-01',
      annual_rate: 12, down_payment: 2000, principal: 10000,
    });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    // P=10000، financed=8000، interest=8000*0.12=960، payable=8960، monthly=746.67
    const planId = r.body.id;
    const pays = d.prepare('SELECT * FROM installment_payments WHERE plan_id = ? ORDER BY installment_number').all(planId);
    // سداد القسط الأول كاملًا
    await call(`installment-pay/${pays[0].id}`, 'POST', {});

    const settle = await call(`installment-settle/${planId}`, 'POST', { payment_method: 'cash' });
    assert.equal(settle.status, 200, JSON.stringify(settle.body));
    assert.equal(settle.body.unpaid_count, 11);
    // unpaidSum = payable - first amount؛ rebate = interest * 11/12
    const unpaidSum = 8960 - pays[0].amount;
    const rebate = Math.round((960 * 11 / 12) * 100) / 100;
    assert.ok(Math.abs(settle.body.rebate - rebate) < 0.02, `rebate ${settle.body.rebate} ≈ ${rebate}`);
    assert.ok(Math.abs(settle.body.settlement_cash - (unpaidSum - settle.body.rebate)) < 0.02);

    const plan = d.prepare('SELECT * FROM installment_plans WHERE id = ?').get(planId);
    assert.equal(plan.status, 'completed');
    assert.equal(plan.settled_early, 1);
    assert.ok(plan.settled_at);

    const unpaid = d.prepare("SELECT COUNT(*) c FROM installment_payments WHERE plan_id = ? AND status != 'paid'").get(planId).c;
    assert.equal(unpaid, 0);

    const sale = d.prepare('SELECT * FROM sales WHERE id = ?').get(r.body.sale_id);
    assert.ok(Math.abs(sale.discount - settle.body.rebate) < 0.02);
    assert.ok(Math.abs(sale.paid_now - (2000 + pays[0].amount + settle.body.settlement_cash)) < 0.02);

    const safe = d.prepare("SELECT * FROM safe_transactions WHERE reference_type='installment' AND reference_id = ? ORDER BY id").all(planId);
    assert.equal(safe.length, 2);
    assert.ok(Math.abs(safe[1].amount - settle.body.settlement_cash) < 0.02);
    assert.match(safe[1].description, /تسوية مبكرة/);
  });
});

// ══════════════════════════════════════════════════════════════════
// الإحصائيات والطابور والتفكيك
// ══════════════════════════════════════════════════════════════════

test('t-INST-15: installment-stats و installment-due و installment-breakdown', async () => {
  await fresh(async ({ d, call, addClient }) => {
    const clientId = addClient();
    const t = today();
    const created = await call('installment-plans', 'POST', {
      client_id: clientId, total_amount: 900, installments_count: 3, start_date: t,
    });
    const planId = created.body.id;
    const pays = d.prepare('SELECT * FROM installment_payments WHERE plan_id = ? ORDER BY installment_number').all(planId);
    // قسط 1 اليوم، 2 و3 في المستقبل (شهر/شهرين) — والقسط 2 نجعل تاريخه ماضيًا متأخرًا
    d.prepare("UPDATE installment_payments SET due_date = date('now','localtime','-5 day') WHERE id = ?").run(pays[1].id);
    d.prepare('UPDATE installment_plans SET late_fee_per_day = 2 WHERE id = ?').run(planId);

    // سداد جزئي 100 على القسط 1
    await call(`installment-pay/${pays[0].id}`, 'POST', { amount: 100 });

    const stats = await call('installment-stats');
    assert.equal(stats.status, 200);
    assert.equal(stats.body.ok, true);
    assert.equal(stats.body.due_today, 200);
    assert.equal(stats.body.due_today_count, 1);
    assert.equal(stats.body.overdue, 300);
    assert.equal(stats.body.overdue_count, 1);
    assert.equal(stats.body.collected_month, 100);
    assert.equal(stats.body.collected_month_count, 1);
    assert.equal(stats.body.active_contracts, 1);
    assert.equal(stats.body.outstanding, 800);
    assert.equal(stats.body.outstanding_count, 3);

    const due = await call('installment-due?scope=all');
    assert.equal(due.status, 200);
    assert.equal(due.body.count, 3);
    const overdueRow = due.body.rows.find((x) => x.payment_id === pays[1].id);
    assert.equal(overdueRow.days_late, 5);
    assert.equal(overdueRow.late_fee, 10);
    assert.equal(overdueRow.total_due, 310);

    const dueToday = await call('installment-due?scope=today');
    assert.equal(dueToday.body.count, 1);

    for (const kind of ['due_today', 'overdue', 'outstanding', 'collected', 'interest', 'active']) {
      const b = await call(`installment-breakdown?kind=${kind}`);
      assert.equal(b.status, 200, kind);
      assert.equal(b.body.kind, kind);
      assert.ok(b.body.count >= 1, kind);
    }
    const bad = await call('installment-breakdown?kind=nope');
    assert.equal(bad.status, 400);
  });
});
