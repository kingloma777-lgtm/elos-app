'use strict';

/**
 * 🧾 المصروفات — العرض الموحّد والملخص والمصروفات المتكررة.
 *
 * المرجع: `D:\elos-full\db.js` — 19057 · 19074 · 19086 · 19223 · 19247.
 *
 * ما تحرسه هذه المجموعة:
 *   · تعريف واحد لـ«مصروف»: القائمة والملخص والخزينة على نفس الشرط.
 *   · التصنيف: تشغيلي / رواتب (رواتب + سلف + فئات رواتب) / مسحوبات مالك.
 *   · فئات المستخدم تدخل المصروف حتى لو لم تكن في القائمة الثابتة.
 *   · `editable = 1` للحركات اليدوية فقط (بلا reference_type وغير تحويل داخلي).
 *   · الفلاتر نفسها للقائمة والملخص (الفترة · الفئة · النوع · البحث).
 *   · المتكرر: `is_due` بحسب اليوم والشهر، والتوليد ذرّي مرة واحدة في الشهر.
 */

const test = require('node:test');
const assert = require('node:assert');

const { AppDatabase } = require('../src/db');
const { SliceBackend } = require('../src/backend/slice');
const { SettingsBackend } = require('../src/backend/settings');
const { ExpensesBackend } = require('../src/backend/expenses');
const { createViews } = require('../src/main/db-views');
const { createAuth } = require('../src/main/auth');
const { createElosDb } = require('../src/main/elos-db');
const { tempDir, dbPaths, cleanup } = require('./helpers');

async function fresh(fn) {
  const dir = tempDir('elos-expenses-');
  const { dbPath, metaPath } = dbPaths(dir);
  const app = new AppDatabase({ dbPath, metaPath });
  app.open();
  const d = app.db;

  d.prepare("INSERT INTO branches (id, code, name, is_hq, is_active) VALUES (1,'HQ','الرئيسية',1,1)").run();
  d.prepare('INSERT OR IGNORE INTO sync_control (id, branch_id) VALUES (1, 1)').run();
  d.prepare("INSERT INTO settings (branch_id, key, value, category) VALUES (0,'currency','EGP','general')").run();
  d.prepare("INSERT INTO settings (branch_id, key, value, category) VALUES (0,'decimal_places','2','general')").run();
  d.prepare("INSERT INTO payment_wallets (name, type, is_default, is_active, branch_id) VALUES ('كاش', 'cash', 1, 1, 1)").run();
  d.prepare("INSERT INTO payment_wallets (name, type, is_default, is_active, branch_id) VALUES ('محفظة', 'mobile_wallet', 1, 1, 1)").run();

  const slice = new SliceBackend({ db: app });
  slice.provision();
  const settings = new SettingsBackend({ db: app });
  const views = createViews({ app });
  const expenses = new ExpensesBackend({ db: app, views });
  const auth = createAuth({ app });
  auth.provision();
  auth.createUser({ username: 'owner', password: 'owner-1234', role: 'admin' });

  const ctx = { app, slice, settings, views, expenses, auth };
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

  // رصيد افتتاحي كافٍ كي لا يصطدم حارس الرصيد السالب عند إدخال مصروفات الاختبار
  d.prepare(
    "INSERT INTO safe_transactions (type, amount, category, description, payment_method, wallet_type, created_at, branch_id) VALUES ('deposit', 1000000, 'رصيد افتتاحي', 'رصيد افتتاحي', 'cash', 'cash', '2026-01-01 00:00:00', 1)"
  ).run();

  const addTx = (type, amount, category, opts = {}) => Number(d.prepare(
    `INSERT INTO safe_transactions (type, amount, category, description, payment_method, wallet_type, reference_type, sub_type, affects_capital, affects_profit, created_at, branch_id)
     VALUES (?, ?, ?, ?, 'cash', 'cash', ?, ?, ?, ?, ?, 1)`
  ).run(type, amount, category, opts.description || category, opts.reference_type || null,
    opts.sub_type || null, opts.affects_capital || 0, opts.affects_profit || 0,
    opts.created_at || '2026-12-10 10:00:00').lastInsertRowid);

  try {
    return await fn({ app, d, call, addTx });
  } finally {
    app.close();
    cleanup(dir);
  }
}

test('t-EXP-1: expenses-list تعرض المصروف الموحّد فقط وتستبعد غير المصروف', async () => {
  await fresh(async ({ d, call, addTx }) => {
    // فئة معرّفة للمستخدم كي يدخل تحويل داخلي بفئة معروفة (ويبقى غير قابل للتعديل)
    d.prepare("INSERT INTO expense_categories (name, kind, sort) VALUES ('تحويل', 'operating', 10)").run();
    const op = addTx('expense', 100, 'كهرباء');
    const sal = addTx('expense', 500, 'راتب', { reference_type: 'salary' });
    const adv = addTx('withdrawal', 200, 'سلف', { sub_type: 'advance' });
    const own = addTx('withdrawal', 300, 'سحب شخصي');
    const internal = addTx('withdrawal', 400, 'تحويل', { sub_type: 'internal_transfer' });
    // ليست مصروفًا: إيداع + مصروف بفئة غير معروفة
    addTx('deposit', 1000, 'إيداع');
    addTx('expense', 50, 'مصروف غير معروف بلا فئة');

    const r = await call('expenses-list');
    assert.equal(r.status, 200);
    const ids = r.body.map((x) => x.id);
    assert.ok(ids.includes(op));
    assert.ok(ids.includes(sal));
    assert.ok(ids.includes(adv));
    assert.ok(ids.includes(own));
    assert.ok(ids.includes(internal));
    assert.equal(r.body.length, 5);

    const byId = Object.fromEntries(r.body.map((x) => [x.id, x]));
    assert.equal(byId[op].kind, 'operating');
    assert.equal(byId[op].editable, 1);
    assert.equal(byId[sal].kind, 'salary');
    assert.equal(byId[adv].kind, 'salary');
    assert.equal(byId[own].kind, 'owner_withdrawal');
    assert.equal(byId[internal].editable, 0, 'تحويل داخلي ⇒ غير قابل للتعديل');
    assert.equal(byId[sal].editable, 0, 'له reference_type ⇒ غير قابل للتعديل');
  });
});

test('t-EXP-2: فئات المستخدم تدخل المصروف وتأخذ نوعها من جدول الفئات', async () => {
  await fresh(async ({ d, call, addTx }) => {
    d.prepare("INSERT INTO expense_categories (name, kind, sort) VALUES ('سامح', 'salary', 10)").run();
    d.prepare("INSERT INTO expense_categories (name, kind, sort) VALUES ('مسحوب عائلة', 'owner_withdrawal', 20)").run();
    d.prepare("INSERT INTO expense_categories (name, kind, sort) VALUES ('ضيافة', 'operating', 30)").run();

    const a = addTx('expense', 100, 'سامح');
    const b = addTx('withdrawal', 200, 'مسحوب عائلة');
    const c = addTx('expense', 300, 'ضيافة');

    const list = await call('expenses-list');
    const byId = Object.fromEntries(list.body.map((x) => [x.id, x]));
    assert.equal(byId[a].kind, 'salary');
    assert.equal(byId[b].kind, 'owner_withdrawal');
    assert.equal(byId[c].kind, 'operating');

    const sum = await call('expenses-summary');
    assert.equal(sum.body.total, 600);
    assert.equal(sum.body.salary, 100);
    assert.equal(sum.body.owner, 200);
    assert.equal(sum.body.operating, 300);
    assert.ok(sum.body.expense_keys.includes('سامح'));
    assert.ok(sum.body.expense_keys.includes('مسحوب عائلة'));
    assert.ok(sum.body.owner_withdrawal_keys.includes('مسحوب عائلة'));
  });
});

test('t-EXP-3: expenses-summary تطابق صفوف القائمة بنفس الفلاتر', async () => {
  await fresh(async ({ call, addTx }) => {
    addTx('expense', 100, 'كهرباء', { created_at: '2026-11-05 10:00:00' });
    addTx('expense', 250, 'كهرباء', { created_at: '2026-12-05 10:00:00' });
    addTx('expense', 400, 'رواتب', { reference_type: 'salary', created_at: '2026-12-06 10:00:00' });
    addTx('withdrawal', 150, 'سحب شخصي', { created_at: '2026-12-07 10:00:00' });

    const all = await call('expenses-summary');
    assert.equal(all.status, 200);
    assert.equal(all.body.total, 900);
    assert.equal(all.body.operating, 350);
    assert.equal(all.body.salary, 400);
    assert.equal(all.body.owner, 150);
    assert.equal(all.body.count, 4);
    const elec = all.body.by_category.find((x) => x.category === 'كهرباء');
    assert.equal(elec.total, 350);
    assert.equal(elec.count, 2);

    for (const qs of ['from=2026-12-01&to=2026-12-31', 'kind=operating', 'category=كهرباء', 'search=250']) {
      const list = await call('expenses-list?' + qs);
      const sum = await call('expenses-summary?' + qs);
      assert.equal(sum.status, 200, qs);
      const sumRows = list.body.reduce((s, x) => s + x.amount, 0);
      assert.ok(Math.abs(sum.body.total - sumRows) < 0.001, `${qs}: الملخص ${sum.body.total} = مجموع الصفوف ${sumRows}`);
      assert.equal(sum.body.count, list.body.length, qs);
    }

    const dec = await call('expenses-summary?from=2026-12-01&to=2026-12-31');
    assert.equal(dec.body.total, 800);
    const op = await call('expenses-list?kind=operating');
    assert.equal(op.body.length, 2);
  });
});

test('t-EXP-4: تاريخ فلتر غير صالح يُرفض 400', async () => {
  await fresh(async ({ call }) => {
    const bad = await call('expenses-list?from=not-a-date');
    assert.equal(bad.status, 400);
    const bad2 = await call('expenses-summary?to=2026/12/01');
    assert.equal(bad2.status, 400);
  });
});

test('t-EXP-5: المتكرر — القائمة وحالة الاستحقاق والتحديث', async () => {
  await fresh(async ({ d, call }) => {
    const t1 = Number(d.prepare(
      "INSERT INTO safe_transaction_templates (name, type, amount, category, description, wallet_type, is_recurring, day_of_month) VALUES ('إيجار', 'expense', 1000, 'إيجار', 'إيجار المحل', 'cash', 1, 1)"
    ).run().lastInsertRowid);
    const t2 = Number(d.prepare(
      "INSERT INTO safe_transaction_templates (name, type, amount, category, is_recurring, day_of_month, last_generated_month) VALUES ('إنترنت', 'expense', 200, 'إنترنت', 1, 28, strftime('%Y-%m','now','localtime'))"
    ).run().lastInsertRowid);
    d.prepare(
      "INSERT INTO safe_transaction_templates (name, type, amount, category, is_recurring) VALUES ('قالب إيداع', 'deposit', 50, 'إيداع', 1)"
    ).run();
    d.prepare(
      "INSERT INTO safe_transaction_templates (name, type, amount, category, is_recurring, day_of_month) VALUES ('غير متكرر', 'expense', 70, 'أخرى', 0, 1)"
    ).run();

    const r = await call('expense-recurring');
    assert.equal(r.status, 200);
    assert.ok(Array.isArray(r.body));
    assert.deepEqual(r.body.map((x) => x.id), [t1, t2], 'مصروفات متكررة فقط');
    assert.equal(r.body[0].is_due, 1, 'يوم 1 ≤ اليوم ولم يولَّد هذا الشهر');
    assert.equal(r.body[1].is_due, 0, 'وُلّد هذا الشهر');

    const upd = await call('expense-recurring-update', 'POST', { id: t1, is_recurring: 0, day_of_month: 15 });
    assert.equal(upd.status, 200);
    const row = d.prepare('SELECT * FROM safe_transaction_templates WHERE id = ?').get(t1);
    assert.equal(row.is_recurring, 0);
    assert.equal(row.day_of_month, 15);

    const missing = await call('expense-recurring-update', 'POST', { id: 9999 });
    assert.equal(missing.status, 404);
  });
});

test('t-EXP-6: توليد المصروف المتكرر — ذرّي ومرة واحدة في الشهر', async () => {
  await fresh(async ({ d, call }) => {
    const tpl = Number(d.prepare(
      "INSERT INTO safe_transaction_templates (name, type, amount, category, description, wallet_type, is_recurring, day_of_month) VALUES ('إيجار', 'expense', 1000, 'إيجار', 'إيجار المحل', 'cash', 1, 1)"
    ).run().lastInsertRowid);

    const gen = await call('expense-recurring-generate', 'POST', { id: tpl });
    assert.equal(gen.status, 200, JSON.stringify(gen.body));
    assert.equal(gen.body.ok, true);
    assert.equal(gen.body.month, d.prepare("SELECT strftime('%Y-%m','now','localtime') m").get().m);

    const row = d.prepare('SELECT * FROM safe_transactions WHERE id = ?').get(gen.body.id);
    assert.equal(row.type, 'expense');
    assert.equal(row.amount, 1000);
    assert.equal(row.category, 'إيجار');
    assert.equal(row.description, `إيجار المحل (${gen.body.month})`);
    assert.equal(row.wallet_type, 'cash');
    assert.ok(row.wallet_id, 'المحفظة الافتراضية للنوع');
    assert.equal(row.affects_capital, 0);
    assert.equal(row.affects_profit, 1);
    assert.equal(row.created_by, 'owner');

    assert.equal(d.prepare('SELECT last_generated_month FROM safe_transaction_templates WHERE id = ?').get(tpl).last_generated_month, gen.body.month);

    const again = await call('expense-recurring-generate', 'POST', { id: tpl });
    assert.equal(again.status, 400);
    assert.equal(d.prepare("SELECT COUNT(*) c FROM safe_transactions WHERE type = 'expense'").get().c, 1);
  });
});

test('t-EXP-7: توليد المتكرر — فئة سحب شخصي رأسمالية، وقالب بلا مبلغ مرفوض', async () => {
  await fresh(async ({ d, call }) => {
    const own = Number(d.prepare(
      "INSERT INTO safe_transaction_templates (name, type, amount, category, wallet_type, is_recurring, day_of_month) VALUES ('سحب', 'expense', 500, 'سحب شخصي', 'cash', 1, 1)"
    ).run().lastInsertRowid);
    const zero = Number(d.prepare(
      "INSERT INTO safe_transaction_templates (name, type, amount, category, is_recurring, day_of_month) VALUES ('بلا مبلغ', 'expense', NULL, 'كهرباء', 1, 1)"
    ).run().lastInsertRowid);

    const g = await call('expense-recurring-generate', 'POST', { id: own });
    assert.equal(g.status, 200, JSON.stringify(g.body));
    const row = d.prepare('SELECT * FROM safe_transactions WHERE id = ?').get(g.body.id);
    assert.equal(row.affects_capital, 1);
    assert.equal(row.affects_profit, 0);
    assert.equal(row.description, `مصروف متكرر - سحب شخصي (${g.body.month})`);

    const bad = await call('expense-recurring-generate', 'POST', { id: zero });
    assert.equal(bad.status, 400);
  });
});
