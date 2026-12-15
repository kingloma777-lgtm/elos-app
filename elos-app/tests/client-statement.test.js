'use strict';

/**
 * 📄 كشف حساب العميل — `client-statement`.
 *
 * المرجع: `D:\elos-full\db.js:13859` (الراوت) و
 * `D:\elos-full\db\client-statement.js` (المنطق، 403 سطرًا).
 *
 * ما تحرسه هذه المجموعة:
 *   · **الرصيد رقم مطلق لا مجموع مدى**: فلتر التاريخ يقلّص الحركات
 *     (`period_*`) ولا يغيّر `client.balance` — وهو نفس ما يقرأه الجدول
 *     والحارس من `clientBalanceSQL`.
 *   · **المرتجعات تُحسب صافي**: جهاز مرتجع يطرح (refund + fee − paid)،
 *     وإكسسوار مرتجع بالكامل ليس دينًا، والمرتجع جزئيًا بنسبة الباقي.
 *   · **الدفعات من مصدرين** (`safe_transactions` + `cash_ledger` القديم)
 *     مدمجة ومرتّبة بالأحدث.
 *   · **تكافؤ حرفي مع الأصل**: عند وجود شجرة `D:\elos-full` تُشغَّل الدالة
 *     الأصلية على نفس القاعدة وتُقارَن النتيجة حقلًا بحقل. الاختبار يُتخطّى
 *     وحده لو الشجرة غير موجودة (تُبلَّغ `skipped` لا `pass`).
 */

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');

const { AppDatabase } = require('../src/db');
const { SliceBackend } = require('../src/backend/slice');
const { SettingsBackend } = require('../src/backend/settings');
const { createViews } = require('../src/main/db-views');
const { createAuth } = require('../src/main/auth');
const { createElosDb } = require('../src/main/elos-db');
const { clientStatementData } = require('../src/backend/client-statement');
const { tempDir, dbPaths, cleanup } = require('./helpers');

const ORIGINAL = 'D:/elos-full/db/client-statement.js';

async function fresh(fn) {
  const dir = tempDir('elos-cs-');
  const { dbPath, metaPath } = dbPaths(dir);
  const app = new AppDatabase({ dbPath, metaPath });
  app.open();
  const d = app.db;

  d.prepare("INSERT INTO branches (id, code, name, is_hq, is_active) VALUES (1,'HQ','الرئيسية',1,1)").run();
  d.prepare('INSERT OR IGNORE INTO sync_control (id, branch_id) VALUES (1, 1)').run();

  const slice = new SliceBackend({ db: app });
  slice.provision();
  const settings = new SettingsBackend({ db: app });
  const views = createViews({ app });
  const auth = createAuth({ app });
  auth.provision();
  auth.createUser({ username: 'owner', password: 'owner-1234', role: 'admin' });

  const ctx = { app, slice, settings, views, auth };
  const handle = createElosDb({ backend: () => ctx, counter: () => {} });
  const sid = auth.login({ username: 'owner', password: 'owner-1234' }).sessionId;

  const call = async (route, method = 'GET', body = null, as = sid) => {
    const res = await handle({
      url: `elos-db://${route}`,
      method,
      text: async () => (body === null ? '' : JSON.stringify(body)),
      headers: new Map(as ? [['x-session-id', as]] : []),
    });
    return { status: res.status, body: await res.json() };
  };

  const client = (id, extra = {}) => d.prepare(`
    INSERT INTO clients (id, name, phone, opening_balance, branch_id)
    VALUES (?, ?, ?, ?, 1)
  `).run(id, extra.name || `عميل ${id}`, extra.phone || `0100000${id}`,
    extra.opening_balance === undefined ? 0 : extra.opening_balance);

  const device = (id, extra = {}) => d.prepare(`
    INSERT INTO devices (id, type, model, storage, condition, imei1, purchase_cost, expected_price,
                         status, warehouse_id, branch_id, short_code)
    VALUES (?, 'iPhone', ?, '128', 'used', ?, 5000, 7000, 'sold', NULL, 1, ?)
  `).run(id, extra.model || '13', `35000000000${id}`, String(900 + id));

  try {
    return await fn({ app, d, call, sid, views, client, device });
  } finally {
    app.close();
    cleanup(dir);
  }
}

/** عميل واحد بحركة كاملة في كل مصدر يقدر الكشف يقرأ منه. */
function seedFull(d, clientId) {
  d.prepare(`
    INSERT INTO clients (id, name, phone, opening_balance, branch_id)
    VALUES (?, 'عميل كامل', '01000000001', 0, 1)
  `).run(clientId);

  // جهاز مبيع مكتمل: ١٠٠٠ − ١٠٠ خصم + ٥٠ رسوم − ٢٠٠ مدفوع = ٧٥٠
  d.prepare(`
    INSERT INTO devices (id, type, model, storage, condition, imei1, purchase_cost, expected_price,
                         status, warehouse_id, branch_id, short_code)
    VALUES (901, 'iPhone', '13', '128', 'used', '35000000901', 5000, 7000, 'sold', NULL, 1, '901')
  `).run();
  d.prepare(`
    INSERT INTO sales (id, device_id, client_id, sell_price, discount, extra_fees, paid_now,
                       status, created_at, invoice_number, branch_id)
    VALUES (1, 901, ?, 1000, 100, 50, 200, 'completed', '2026-01-05 10:00:00', 'INV-1', 1)
  `).run(clientId);

  // جهاز مرتجع: يطرح (٣٠٠ refund + ١٠ fee − ٤٠٠ مدفوع) = −٩٠ ⇒ يزيد ٩٠
  d.prepare(`
    INSERT INTO devices (id, type, model, storage, condition, imei1, purchase_cost, expected_price,
                         status, warehouse_id, branch_id, short_code)
    VALUES (902, 'iPhone', '12', '64', 'used', '35000000902', 4000, 5500, 'in_stock', NULL, 1, '902')
  `).run();
  d.prepare(`
    INSERT INTO sales (id, device_id, client_id, sell_price, discount, paid_now, status,
                       refund_amount, return_fee, created_at, returned_at, return_reason, invoice_number, branch_id)
    VALUES (2, 902, ?, 900, 0, 400, 'returned', 300, 10, '2026-01-06 10:00:00', '2026-01-07 10:00:00', 'عيب', 'INV-2', 1)
  `).run(clientId);

  // إكسسوار: ٢٠٠ − ٥٠ مدفوع = ١٥٠
  d.prepare(`
    INSERT INTO accessories (id, name, barcode, quantity, purchase_price, sell_price, branch_id)
    VALUES (801, 'شاحن', 'ACC-801', 10, 40, 90, 1)
  `).run();
  d.prepare(`
    INSERT INTO accessory_movements (id, accessory_id, client_id, type, quantity, quantity_before,
                                     quantity_after, total_price, paid_amount, status, created_at,
                                     invoice_number, branch_id)
    VALUES (1, 801, ?, 'sale', -2, 10, 8, 200, 50, 'completed', '2026-01-08 10:00:00', 'INV-3', 1)
  `).run(clientId);

  // قطعة غيار مدفوعة بالكامل ⇒ صفر دين
  d.prepare(`
    INSERT INTO repair_parts (id, name, qty, unit_cost, branch_id)
    VALUES (701, 'شاشة', 5, 300, 1)
  `).run();
  d.prepare(`
    INSERT INTO repair_parts_pos_sales (id, part_id, client_id, quantity, unit_price, total_price,
                                        paid_amount, status, created_at, branch_id)
    VALUES (1, 701, ?, 1, 100, 100, 100, 'completed', '2026-01-09 10:00:00', 1)
  `).run(clientId);

  // تذكرة صيانة: ٥٠٠ − ٥٠ خصم ثابت − ٢٠٠ مدفوع = ٢٥٠
  d.prepare(`
    INSERT INTO repair_tickets (id, ticket_no, client_id, customer_name, issue_description,
                                status, total_cost, discount_type, discount_value, created_at, branch_id)
    VALUES (1, 'R-1', ?, 'عميل كامل', 'شاشة مكسورة', 'delivered', 500, 'fixed', 50, '2026-01-10 10:00:00', 1)
  `).run(clientId);
  d.prepare(`
    INSERT INTO repair_payments (ticket_id, amount, kind, created_at, branch_id)
    VALUES (1, 200, 'partial', '2026-01-10 12:00:00', 1)
  `).run();

  // تحويل آجل: ٣٠٠ + ١٠ عمولة = ٣١٠
  d.prepare(`
    INSERT INTO money_transfers (id, client_id, transfer_type, transfer_amount, commission,
                                 created_at, notes, branch_id)
    VALUES (1, ?, 'vodafone', 300, 10, '2026-01-11 10:00:00', 'تحويل', 1)
  `).run(clientId);

  // دفعة من المصدر الجديد + دفعة من القديم
  d.prepare(`
    INSERT INTO safe_transactions (id, type, amount, reference_type, reference_id, description,
                                   created_at, branch_id)
    VALUES (1, 'deposit', 400, 'client_payment', ?, 'دفعة جديدة', '2026-01-12 10:00:00', 1)
  `).run(clientId);
  d.prepare(`
    INSERT INTO cash_ledger (kind, amount, ref, note, created_at, branch_id)
    VALUES ('in', 100, ?, 'دفعة قديمة', '2026-01-13 10:00:00', 1)
  `).run(`client_payment_${clientId}`);

  // مبلغ مدفوع للعميل
  d.prepare(`
    INSERT INTO safe_transactions (id, type, amount, reference_type, reference_id, description,
                                   created_at, branch_id)
    VALUES (2, 'withdrawal', 100, 'client_payout', ?, 'صرف للعميل', '2026-01-14 10:00:00', 1)
  `).run(clientId);

  // شراء جهاز من العميل
  d.prepare(`
    INSERT INTO purchases (id, client_id, source_type, total_cost, paid_now, device_type, device_model,
                           device_storage, device_color, notes, created_at, branch_id)
    VALUES (1, ?, 'customer', 400, 400, 'iPhone', '11', '64', 'أسود', 'شراء', '2026-01-15 10:00:00', 1)
  `).run(clientId);

  // قيد يدوي
  d.prepare(`
    INSERT INTO client_adjustments (id, client_id, amount, description, created_at, created_by, branch_id)
    VALUES (1, ?, 60, 'تسوية', '2026-01-16 10:00:00', 'owner', 1)
  `).run(clientId);
}

test('t-CS-1: كشف حساب بلا رقم أو لعميل غير موجود', async () => {
  await fresh(async ({ call }) => {
    const noId = await call('client-statement');
    assert.strictEqual(noId.status, 400);
    assert.strictEqual(noId.body.error, 'معرف العميل مطلوب');

    const ghost = await call('client-statement?id=999');
    assert.strictEqual(ghost.status, 404);
    assert.strictEqual(ghost.body.error, 'العميل غير موجود');
  });
});

test('t-CS-2: كل مصدر يظهر في بابه، والمجاميع مطابقة للمعادلات', async () => {
  await fresh(async ({ d, call }) => {
    seedFull(d, 5);

    const res = await call('client-statement?id=5');
    assert.strictEqual(res.status, 200, JSON.stringify(res.body));
    const b = res.body;

    // الشكل كما في الأصل — عشرة أبواب لا أكثر ولا أقل
    assert.deepStrictEqual(Object.keys(b).sort(), [
      'accessory_sales', 'adjustments', 'client', 'deferred_transfers', 'payments',
      'payouts', 'purchases', 'repair_parts_sales', 'repair_tickets', 'sales',
    ]);

    assert.strictEqual(b.sales.length, 2);
    assert.strictEqual(b.accessory_sales.length, 1);
    assert.strictEqual(b.repair_parts_sales.length, 1);
    assert.strictEqual(b.repair_tickets.length, 1);
    assert.strictEqual(b.deferred_transfers.length, 1);
    assert.strictEqual(b.payments.length, 2, 'مصدران: الخزنة والدفتر القديم');
    assert.strictEqual(b.payouts.length, 1);
    assert.strictEqual(b.purchases.length, 1);
    assert.strictEqual(b.adjustments.length, 1);

    // الدفعات مدمجة ومرتّبة بالأحدث: القديمة ١٣ يناير أولًا
    assert.strictEqual(b.payments[0].created_at, '2026-01-13 10:00:00');
    assert.strictEqual(Number(b.payments[0].amount), 100);
    assert.strictEqual(b.payments[1].created_at, '2026-01-12 10:00:00');

    // المبيعات بالأحدث: المرتجع (٦ يناير) قبل المكتمل (٥ يناير)
    assert.deepStrictEqual(b.sales.map((s) => s.id), [2, 1]);

    // ٧٥٠ (مكتمل) + ٩٠ (مرتجع صافي) + ١٥٠ (إكسسوار) + ٠ (قطعة) + ٣١٠ (تحويل) + ٢٥٠ (صيانة)
    assert.strictEqual(b.client.period_debits, 1550);
    assert.strictEqual(b.client.period_credits, 500, '٤٠٠ + ١٠٠');
    assert.strictEqual(b.client.period_adjustments, 60);

    // الرصيد من المصدر الموحّد — لا نحسبه هنا، نقارنه بالمصدر نفسه
    const unified = d.prepare(`SELECT ${require('../src/main/balance-sql').clientBalanceSQL('c')} AS balance
                               FROM clients c WHERE c.id = 5`).get();
    assert.strictEqual(Number(b.client.balance), Number(unified.balance));
    assert.strictEqual(b.client.name, 'عميل كامل');
  });
});

test('t-CS-3: فلتر التاريخ يقلّص الحركة ولا يغيّر الرصيد', async () => {
  await fresh(async ({ call }) => {
    const all = await call('client-statement?id=5');
    // (بلا بيانات ⇒ الرصيد ٠، وهو اختبار صحة الشكل قبل الزرع)
    assert.strictEqual(all.status, 404, 'العميل غير موجود بعد');
  });
  await fresh(async ({ d, call }) => {
    seedFull(d, 5);

    const full = await call('client-statement?id=5');
    const narrow = await call('client-statement?id=5&from=2026-01-10&to=2026-01-12');

    assert.strictEqual(narrow.status, 200, JSON.stringify(narrow.body));
    assert.strictEqual(narrow.body.sales.length, 0, 'المبيعات قبل المدى');
    assert.strictEqual(narrow.body.accessory_sales.length, 0);
    assert.strictEqual(narrow.body.repair_tickets.length, 1, '١٠ يناير داخل المدى');
    assert.strictEqual(narrow.body.deferred_transfers.length, 1, '١١ يناير داخل المدى');
    assert.strictEqual(narrow.body.payments.length, 1, '١٢ يناير فقط');

    assert.strictEqual(
      Number(narrow.body.client.balance), Number(full.body.client.balance),
      'الرصيد رقم مطلق — الفلتر لا يمسّه'
    );
    assert.notStrictEqual(narrow.body.client.period_debits, full.body.client.period_debits);
    assert.strictEqual(narrow.body.client.period_credits, 400);
    assert.strictEqual(narrow.body.client.period_adjustments, 0, 'القيد في ١٦ يناير');

    // يوم النهاية داخل المدى (date(col) < date(?, '+1 day'))
    const lastDay = await call('client-statement?id=5&from=2026-01-12&to=2026-01-12');
    assert.strictEqual(lastDay.body.payments.length, 1);
    assert.strictEqual(lastDay.body.sales.length, 0);
  });
});

test('t-CS-4: إكسسوار مرتجع بالكامل ليس دينًا، والجزئي بنسبة الباقي', async () => {
  await fresh(async ({ d, call }) => {
    d.prepare("INSERT INTO clients (id, name, phone, opening_balance, branch_id) VALUES (7, 'مرتجع', '01000000007', 0, 1)").run();
    d.prepare("INSERT INTO accessories (id, name, barcode, quantity, purchase_price, sell_price, branch_id) VALUES (802, 'جراب', 'ACC-802', 10, 10, 50, 1)").run();

    // مرتجع بالكامل: ٤٠٠ مقابل ٠ مدفوع ⇒ صفر دين
    d.prepare(`
      INSERT INTO accessory_movements (id, accessory_id, client_id, type, quantity, quantity_before,
                                       quantity_after, total_price, paid_amount, status, returned_quantity,
                                       created_at, branch_id)
      VALUES (1, 802, 7, 'sale', -4, 10, 6, 400, 0, 'returned', 4, '2026-02-01 10:00:00', 1)
    `).run();
    // جزئي: ٤ قطع، رجع ١ ⇒ ٣/٤ من ٢٠٠ = ١٥٠
    d.prepare(`
      INSERT INTO accessory_movements (id, accessory_id, client_id, type, quantity, quantity_before,
                                       quantity_after, total_price, paid_amount, status, returned_quantity,
                                       created_at, branch_id)
      VALUES (2, 802, 7, 'sale', -4, 6, 2, 200, 0, 'completed', 1, '2026-02-02 10:00:00', 1)
    `).run();

    const res = await call('client-statement?id=7');
    assert.strictEqual(res.status, 200, JSON.stringify(res.body));
    assert.strictEqual(res.body.client.period_debits, 150, '٤٠٠ مرتجع بالكامل + ١٥٠ جزئي');
  });
});

test('t-CS-5: تكافؤ حرفي مع الدالة الأصلية على نفس القاعدة', async (t) => {
  if (!fs.existsSync(ORIGINAL)) {
    t.skip(`شجرة الأصل غير موجودة: ${ORIGINAL}`);
    return;
  }
  // eslint-disable-next-line global-require, import/no-dynamic-require
  const original = require(ORIGINAL);
  const { clientBalanceSQL } = require('../src/main/balance-sql');
  // الأصل يفكّ `dateRangeSargable` من الـhelpers بلا قيمة افتراضية، فلازم
  // تُمرَّر له صراحةً — ونسختنا تفترضها لو غابت (لا فرق في الناتج).
  const { dateRangeSargable } = require('../src/backend/client-statement');

  await fresh(async ({ d }) => {
    seedFull(d, 5);

    const helpers = { clientBalanceSQL, dateRangeSargable };
    const mine = clientStatementData(d, 5, { from: null, to: null }, helpers);
    const theirs = original.clientStatementData(d, 5, { from: null, to: null }, helpers);

    // `client` صف قاعدة كامل: يُقارَن ككائن (الترتيب لا يهم)
    assert.deepStrictEqual(JSON.parse(JSON.stringify(mine)), JSON.parse(JSON.stringify(theirs)),
      'أي فرق بين نسختنا والأصل في نفس القاعدة = توقف');

    // وللمدى المفلتر كذلك
    const m2 = clientStatementData(d, 5, { from: '2026-01-10', to: '2026-01-12' }, helpers);
    const t2 = original.clientStatementData(d, 5, { from: '2026-01-10', to: '2026-01-12' }, helpers);
    assert.deepStrictEqual(JSON.parse(JSON.stringify(m2)), JSON.parse(JSON.stringify(t2)));

    // وحالات الرفض
    assert.deepStrictEqual(clientStatementData(d, null, {}, helpers), original.clientStatementData(d, null, {}, helpers));
    assert.deepStrictEqual(clientStatementData(d, 999, {}, helpers), original.clientStatementData(d, 999, {}, helpers));
  });
});
