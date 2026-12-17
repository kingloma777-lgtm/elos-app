'use strict';

/**
 * 🏦 الخزنة — إضافة الحركة وتعديلها وحذفها والتحويل بين المحافظ والقوالب.
 *
 * المرجع: `D:\elos-full\db.js` — 18559 · 18773 · 18834 · 18906 · 18979 ·
 * 19109-19128 · `db/supplier-safe-reversal.js` · `db/stats.js:551`.
 *
 * ما تحرسه هذه المجموعة — **المال** لا الشكل:
 *   · **الرصيد لا يصير سالبًا**: سحب أكبر من المتاح يُرفض قبل أي كتابة،
 *     وتعديل مبلغ يجعل الرصيد سالبًا يُرفض كذلك.
 *   · **التحويل الداخلي رجلان مربوطتان**: المبلغ يخرج من مصدره ويدخل هدفه
 *     بنفس القيمة، والرجلان تشيران إلى بعضهما، وحذف واحدة يحذف الأخرى.
 *   · **التكرار في ٥ دقائق يُرفض** بنفس النوع والمبلغ والمحفظة، وعلى فرع
 *     الجهاز فقط — و`skip_duplicate_check` يفتح الباب صراحةً.
 *   · **حذف حركة مورد يعكس دفتره**: قيد `safe_tx_delete` بالمبلغ وبالإشارة
 *     الصحيحة، وإلا رجع المبلغ للخزنة وبقي المورد شايفه مستلمًا.
 *   · **التعديل للمعاملات اليدوية فقط**: أي `reference_type` أو رجل تحويل
 *     يُرفض، واللقطة قبل/بعد تُكتب في `safe_transaction_edits`.
 *   · **الحذف والتعديل للأدمن**: الدور لا الصلاحية.
 */

const test = require('node:test');
const assert = require('node:assert');

const { AppDatabase } = require('../src/db');
const { SliceBackend } = require('../src/backend/slice');
const { SettingsBackend } = require('../src/backend/settings');
const { SafeBackend } = require('../src/backend/safe');
const { SupplierBackend } = require('../src/backend/suppliers');
const { createViews } = require('../src/main/db-views');
const { createAuth } = require('../src/main/auth');
const { createElosDb, ROUTES, ROUTES_METHOD } = require('../src/main/elos-db');
const { tempDir, dbPaths, cleanup } = require('./helpers');

const VERBS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', '*']; // '*' = مسار بلا فحص فعل عند الأصل (method-agnostic)

async function fresh(fn) {
  const dir = tempDir('elos-safe-');
  const { dbPath, metaPath } = dbPaths(dir);
  const app = new AppDatabase({ dbPath, metaPath });
  app.open();
  const d = app.db;

  d.prepare("INSERT INTO branches (id, code, name, is_hq, is_active) VALUES (1,'HQ','الرئيسية',1,1)").run();
  d.prepare('INSERT OR IGNORE INTO sync_control (id, branch_id) VALUES (1, 1)').run();
  d.prepare("INSERT INTO settings (branch_id, key, value, category) VALUES (0,'currency','EGP','general')").run();
  d.prepare("INSERT INTO settings (branch_id, key, value, category) VALUES (0,'decimal_places','2','general')").run();

  const slice = new SliceBackend({ db: app });
  slice.provision();
  const settings = new SettingsBackend({ db: app });
  const views = createViews({ app });
  const safe = new SafeBackend({ db: app });
  const suppliers = new SupplierBackend({ db: app, views });
  const auth = createAuth({ app });
  auth.provision();
  auth.createUser({ username: 'owner', password: 'owner-1234', role: 'admin' });
  auth.createUser({ username: 'mgr', password: 'mgr-1234', role: 'manager' });

  // محافظ الفرع — الافتراضية لكل نوع، كما يزرعها المنتج عند أول تشغيل.
  const wallet = (name, type, isDefault = 0) => Number(d.prepare(
    'INSERT INTO payment_wallets (name, type, is_default, is_active, branch_id) VALUES (?, ?, ?, 1, 1)'
  ).run(name, type, isDefault).lastInsertRowid);
  const cashW = wallet('الخزنة النقدية', 'cash', 1);
  const bankW = wallet('البنك', 'bank', 1);

  const ctx = {
    app, slice, settings, views, safe, suppliers, auth,
  };
  const handle = createElosDb({ backend: () => ctx, counter: () => {} });
  const sid = auth.login({ username: 'owner', password: 'owner-1234' }).sessionId;
  const mid = auth.login({ username: 'mgr', password: 'mgr-1234' }).sessionId;

  const call = async (route, method = 'GET', body = null, as = sid) => {
    const res = await handle({
      url: `elos-db://${route}`,
      method,
      text: async () => (body === null ? '' : JSON.stringify(body)),
      headers: new Map(as ? [['x-session-id', as]] : []),
    });
    return { status: res.status, body: await res.json() };
  };

  const balance = (walletId) => Number(d.prepare(`
    SELECT COALESCE(SUM(CASE WHEN type IN ('deposit','sale') THEN amount
                             WHEN type IN ('withdrawal','purchase','expense','transfer') THEN -amount
                             ELSE 0 END), 0) v
    FROM safe_transactions
    WHERE deleted_at IS NULL AND branch_id = 1
      AND (wallet_id = ? OR (wallet_id IS NULL AND wallet_type = 'cash'))
  `).get(walletId).v) || 0;

  try {
    return await fn({
      app, d, call, sid, mid, safe, suppliers, balance, cashW, bankW,
    });
  } finally {
    app.close();
    cleanup(dir);
  }
}

test('t-SAFE-1: إضافة حركة — الإيداع يزيد الرصيد والسحب ينقصه', async () => {
  await fresh(async ({ d, call, balance, cashW }) => {
    const dep = await call('safe-transaction-add', 'POST', {
      type: 'deposit', amount: 1000, category: 'إيراد', description: 'إيداع',
    });
    assert.strictEqual(dep.status, 200, JSON.stringify(dep.body));
    assert.strictEqual(balance(cashW), 1000);

    const row = d.prepare('SELECT * FROM safe_transactions WHERE id = ?').get(dep.body.id);
    assert.strictEqual(row.wallet_id, cashW, 'المحفظة الافتراضية للنوع');
    assert.strictEqual(row.wallet_type, 'cash');
    assert.strictEqual(row.branch_id, 1);

    const wd = await call('safe-transaction-add', 'POST', {
      type: 'withdrawal', amount: 250, category: 'مصروف',
    });
    assert.strictEqual(wd.status, 200, JSON.stringify(wd.body));
    assert.strictEqual(balance(cashW), 750);
  });
});

test('t-SAFE-2: الرصيد لا يصير سالبًا — السحب فوق المتاح يُرفض قبل أي كتابة', async () => {
  await fresh(async ({ d, call, cashW }) => {
    await call('safe-transaction-add', 'POST', { type: 'deposit', amount: 100 });

    const bad = await call('safe-transaction-add', 'POST', {
      type: 'withdrawal', amount: 101, skip_duplicate_check: true,
    });
    assert.strictEqual(bad.status, 400, JSON.stringify(bad.body));
    assert.match(bad.body.error, /غير كافٍ/);

    assert.strictEqual(d.prepare(
      "SELECT COUNT(*) c FROM safe_transactions WHERE type = 'withdrawal'"
    ).get().c, 0, 'لا حركة مرفوضة مكتوبة');

    const ok = await call('safe-transaction-add', 'POST', {
      type: 'withdrawal', amount: 100, skip_duplicate_check: true,
    });
    assert.strictEqual(ok.status, 200, JSON.stringify(ok.body));
    assert.strictEqual(d.prepare('SELECT COUNT(*) c FROM safe_transactions WHERE wallet_id = ?').get(cashW).c, 2);
  });
});

test('t-SAFE-3: التكرار في ٥ دقائق — 409، ويُفتح بـskip_duplicate_check', async () => {
  await fresh(async ({ call }) => {
    const first = await call('safe-transaction-add', 'POST', { type: 'deposit', amount: 500 });
    assert.strictEqual(first.status, 200, JSON.stringify(first.body));

    const dup = await call('safe-transaction-add', 'POST', { type: 'deposit', amount: 500 });
    assert.strictEqual(dup.status, 409, JSON.stringify(dup.body));
    // عقد الأصل حقول علوية بلا code/details
    assert.strictEqual(dup.body.duplicate, true);
    assert.strictEqual(dup.body.existing_id, first.body.id);
    assert.ok(dup.body.existing_time, 'وقت الحركة القائمة معلن');
    assert.strictEqual(dup.body.code, undefined);
    assert.strictEqual(dup.body.details, undefined);

    const forced = await call('safe-transaction-add', 'POST', {
      type: 'deposit', amount: 500, skip_duplicate_check: true,
    });
    assert.strictEqual(forced.status, 200, JSON.stringify(forced.body));
  });
});

test('t-SAFE-4: التحويل الداخلي — رجلان مربوطتان، والرصيد ينتقل، ولا تحويل لنفس المحفظة', async () => {
  await fresh(async ({ d, call, balance, cashW, bankW }) => {
    await call('safe-transaction-add', 'POST', { type: 'deposit', amount: 900, wallet_id: cashW });

    const tr = await call('safe-transfer-add', 'POST', {
      amount: 400, from_wallet_id: cashW, to_wallet_id: bankW, description: 'نقل للبنك',
    });
    assert.strictEqual(tr.status, 200, JSON.stringify(tr.body));

    const w = d.prepare('SELECT * FROM safe_transactions WHERE id = ?').get(tr.body.withdrawal_id);
    const dep = d.prepare('SELECT * FROM safe_transactions WHERE id = ?').get(tr.body.deposit_id);
    assert.strictEqual(w.type, 'withdrawal');
    assert.strictEqual(dep.type, 'deposit');
    assert.strictEqual(w.amount, dep.amount);
    assert.strictEqual(w.reference_type, 'internal_transfer');
    assert.strictEqual(w.reference_id, dep.id, 'ربط متبادل: السحب ← الإيداع');
    assert.strictEqual(dep.reference_id, w.id, 'ربط متبادل: الإيداع ← السحب');
    assert.strictEqual(w.affects_capital, 0);
    assert.strictEqual(w.affects_profit, 0);

    assert.strictEqual(balance(cashW), 500);
    assert.strictEqual(balance(bankW), 400);

    const same = await call('safe-transfer-add', 'POST', {
      amount: 10, from_wallet_id: cashW, to_wallet_id: cashW, skip_duplicate_check: true,
    });
    assert.strictEqual(same.status, 400);
    assert.match(same.body.error, /نفس المحفظة/);

    const over = await call('safe-transfer-add', 'POST', {
      amount: 501, from_wallet_id: cashW, to_wallet_id: bankW, skip_duplicate_check: true,
    });
    assert.strictEqual(over.status, 400);
    assert.match(over.body.error, /غير كافٍ/);
  });
});

test('t-SAFE-5: حذف حركة — أدمن فقط، ويحذف رجل التحويل التوأم معها', async () => {
  await fresh(async ({ d, call, mid, balance, cashW, bankW }) => {
    await call('safe-transaction-add', 'POST', { type: 'deposit', amount: 900, wallet_id: cashW });
    const tr = await call('safe-transfer-add', 'POST', {
      amount: 300, from_wallet_id: cashW, to_wallet_id: bankW,
    });
    assert.strictEqual(tr.status, 200, JSON.stringify(tr.body));

    // مدير (لا أدمن) يُرفض — الدور لا الصلاحية
    const denied = await call('safe-transaction-delete', 'POST', { id: tr.body.withdrawal_id }, mid);
    assert.strictEqual(denied.status, 403, JSON.stringify(denied.body));

    const del = await call('safe-transaction-delete', 'POST', { id: tr.body.withdrawal_id });
    assert.strictEqual(del.status, 200, JSON.stringify(del.body));
    assert.strictEqual(del.body.paired_deleted, tr.body.deposit_id, 'الرجل الثانية تُحذف');

    const alive = d.prepare('SELECT COUNT(*) c FROM safe_transactions WHERE deleted_at IS NULL').get().c;
    assert.strictEqual(alive, 1, 'الإيداع الأصلي وحده باقٍ');
    assert.strictEqual(balance(cashW), 900, 'الرصيد رجع كما كان');
    assert.strictEqual(balance(bankW), 0);
  });
});

test('t-SAFE-6: حذف حركة مورد يعكس دفتره — قيد safe_tx_delete بالإشارة الصحيحة', async () => {
  await fresh(async ({ d, call, cashW }) => {
    // رصيد المورد مشتقّ: `opening_balance` + حركاته. الدين الافتتاحي ٢٠٠٠
    // هو ما يجعل السداد ممكنًا أصلًا (`suppliers-payment` يرفض رصيدًا صفرًا).
    const sup = d.prepare(
      "INSERT INTO suppliers(name, balance, opening_balance, branch_id) VALUES ('مورد', 2000, 2000, 1)"
    ).run();
    const supId = Number(sup.lastInsertRowid);
    await call('safe-transaction-add', 'POST', { type: 'deposit', amount: 2000, wallet_id: cashW });

    const pay = await call('suppliers-payment', 'POST', { supplier_id: supId, amount: 700 });
    assert.strictEqual(pay.status, 200, JSON.stringify(pay.body));
    assert.strictEqual(Number(d.prepare('SELECT balance b FROM suppliers WHERE id = ?').get(supId).b), 1300);

    const safeRow = d.prepare(
      "SELECT * FROM safe_transactions WHERE reference_type = 'supplier_payment' AND deleted_at IS NULL"
    ).get();
    assert.ok(safeRow);

    const del = await call('safe-transaction-delete', 'POST', { id: safeRow.id });
    assert.strictEqual(del.status, 200, JSON.stringify(del.body));
    assert.ok(del.body.supplier_reversed, 'عكس الدفتر معلن في الرد');
    assert.strictEqual(del.body.supplier_reversed.amount, 700);

    const rev = d.prepare(
      "SELECT * FROM supplier_transactions WHERE reference_type = 'safe_tx_delete'"
    ).get();
    assert.ok(rev, 'قيد عكسي مكتوب');
    assert.strictEqual(rev.type, 'adjustment');
    assert.strictEqual(rev.amount, 700, 'سداد ملغى ⇒ المستحق يزيد بالمبلغ');
    assert.strictEqual(rev.reference_id, safeRow.id);
    assert.strictEqual(Number(d.prepare('SELECT balance b FROM suppliers WHERE id = ?').get(supId).b), 2000,
      'المستحق رجع كما كان قبل السداد');
  });
});

test('t-SAFE-7: التعديل — يدوي فقط، ولقطة قبل/بعد، ورفض ما يجعل الرصيد سالبًا', async () => {
  await fresh(async ({ d, call, mid }) => {
    const dep = await call('safe-transaction-add', 'POST', {
      type: 'deposit', amount: 500, category: 'إيراد', description: 'قديم',
    });
    assert.strictEqual(dep.status, 200);

    const denied = await call('safe-transaction-edit', 'POST', { id: dep.body.id, amount: 600 }, mid);
    assert.strictEqual(denied.status, 403, JSON.stringify(denied.body));

    const ok = await call('safe-transaction-edit', 'POST', {
      id: dep.body.id, amount: 400, category: 'إيراد آخر', description: 'جديد',
    });
    assert.strictEqual(ok.status, 200, JSON.stringify(ok.body));

    const row = d.prepare('SELECT * FROM safe_transactions WHERE id = ?').get(dep.body.id);
    assert.strictEqual(row.amount, 400);
    assert.strictEqual(row.category, 'إيراد آخر');
    assert.strictEqual(row.description, 'جديد');
    assert.ok(row.edited_at, 'وقت التعديل مسجَّل');
    assert.strictEqual(row.edited_by, 'owner');

    const log = d.prepare('SELECT * FROM safe_transaction_edits WHERE transaction_id = ?').get(dep.body.id);
    assert.ok(log, 'لقطة قبل/بعد');
    assert.strictEqual(log.old_amount, 500);
    assert.strictEqual(log.new_amount, 400);
    assert.strictEqual(log.old_description, 'قديم');

    // حركة مرتبطة بعملية أخرى لا تُعدَّل
    d.prepare(`INSERT INTO safe_transactions(type, amount, reference_type, reference_id, wallet_type, branch_id)
      VALUES ('deposit', 100, 'sale', 1, 'cash', 1)`).run();
    const linkedId = Number(d.prepare("SELECT id FROM safe_transactions WHERE reference_type = 'sale'").get().id);
    const linked = await call('safe-transaction-edit', 'POST', { id: linkedId, amount: 50 });
    assert.strictEqual(linked.status, 400);
    assert.match(linked.body.error, /مرتبطة بعملية أخرى/);
  });
});

test('t-SAFE-8: التعديل لا يجعل المحفظة سالبة — الحارس على الرصيد بعد الاستبعاد', async () => {
  await fresh(async ({ call, d, cashW }) => {
    const dep = await call('safe-transaction-add', 'POST', { type: 'deposit', amount: 100 });
    assert.strictEqual(dep.status, 200);

    // تعديل الإيداع الوحيد إلى 0 مستحيل (المبلغ يجب أن يكون > 0)، لكن خفضه
    // مع وجود سحب مساوٍ يجعل الناتج سالبًا.
    await call('safe-transaction-add', 'POST', {
      type: 'withdrawal', amount: 100, skip_duplicate_check: true,
    });
    const bad = await call('safe-transaction-edit', 'POST', { id: dep.body.id, amount: 40 });
    assert.strictEqual(bad.status, 400, JSON.stringify(bad.body));
    assert.match(bad.body.error, /سالب/);
    assert.strictEqual(d.prepare('SELECT amount a FROM safe_transactions WHERE id = ?').get(dep.body.id).a, 100);
    assert.strictEqual(cashW > 0, true);
  });
});

test('t-SAFE-9: الحذف الجماعي — يعدّ التوائم ويحذفها، ويرفض القائمة الفارغة', async () => {
  await fresh(async ({ d, call, cashW, bankW }) => {
    await call('safe-transaction-add', 'POST', { type: 'deposit', amount: 900, wallet_id: cashW });
    const tr = await call('safe-transfer-add', 'POST', {
      amount: 200, from_wallet_id: cashW, to_wallet_id: bankW,
    });
    const plain = await call('safe-transaction-add', 'POST', { type: 'deposit', amount: 50, wallet_id: bankW });

    const empty = await call('safe-transactions-bulk-delete', 'POST', { ids: [] });
    assert.strictEqual(empty.status, 400);

    const res = await call('safe-transactions-bulk-delete', 'POST', {
      ids: [tr.body.withdrawal_id, plain.body.id],
    });
    assert.strictEqual(res.status, 200, JSON.stringify(res.body));
    assert.strictEqual(res.body.deleted, 3, 'رجل التحويل + توأمها + الإيداع الآخر');

    assert.strictEqual(d.prepare('SELECT COUNT(*) c FROM safe_transactions WHERE deleted_at IS NULL').get().c, 1);
  });
});

test('t-SAFE-10: القوالب — إضافة وقائمة وحذف، والنوع من ثلاثة فقط', async () => {
  await fresh(async ({ call }) => {
    const bad = await call('safe-transaction-templates', 'POST', { name: 'ق', type: 'sale' });
    assert.strictEqual(bad.status, 400);
    assert.match(bad.body.error, /نوع القالب/);

    const add = await call('safe-transaction-templates', 'POST', {
      name: 'كهرباء', type: 'expense', amount: 300, category: 'فواتير', is_recurring: true, day_of_month: 40,
    });
    assert.strictEqual(add.status, 200, JSON.stringify(add.body));

    const list = await call('safe-transaction-templates');
    assert.strictEqual(list.status, 200, JSON.stringify(list.body));
    assert.strictEqual(list.body.length, 1);
    assert.strictEqual(list.body[0].name, 'كهرباء');
    assert.strictEqual(list.body[0].is_recurring, 1);
    assert.strictEqual(list.body[0].day_of_month, 31, 'اليوم يُقيَّد بـ31');

    const del = await call(`safe-transaction-templates/${add.body.id}`, 'DELETE');
    assert.strictEqual(del.status, 200, JSON.stringify(del.body));
    const after = await call('safe-transaction-templates');
    assert.strictEqual(after.body.length, 0);
  });
});

test('t-SAFE-11: شكل مفاتيح السجل — كل مفتاح يحمل فعله، والمفتاح العاري في ROUTES وحده', async () => {
  // 🔴 مصيدة صامتة: مفتاح عاري (`safe-transaction-templates`) داخل
  //    `ROUTES_METHOD` لا يطابقه الموجّه أبدًا — المسار يردّ 501 وهو «مسجَّل».
  //    والقياس (gap) يعدّه ناقصًا، فيظهر الفرق بين تقريرين لنفس الكود.
  const badMethodKeys = Object.keys(ROUTES_METHOD).filter((k) => {
    const parts = k.split(' ');
    // '*' مشروع في ROUTES وحده — مفتاح ROUTES_METHOD بفعل حقيقي دائمًا
    return parts.length !== 2 || !VERBS.includes(parts[0]) || parts[0] === '*' || !parts[1];
  });
  assert.deepStrictEqual(badMethodKeys, [], 'مفاتيح بلا فعل في ROUTES_METHOD');

  const badPlainKeys = Object.keys(ROUTES).filter((k) => k.includes(' '));
  assert.deepStrictEqual(badPlainKeys, [], 'مفاتيح بفعل في ROUTES');

  for (const [key, spec] of Object.entries(ROUTES)) {
    assert.ok(VERBS.includes(spec.method), `ROUTES[${key}] بلا فعل صالح`);
    assert.ok(typeof spec.run === 'function', `ROUTES[${key}] بلا معالج`);
  }
  for (const [key, spec] of Object.entries(ROUTES_METHOD)) {
    const [verb, route] = key.split(' ');
    assert.strictEqual(spec.method, verb, `ROUTES_METHOD[${key}] فعله لا يطابق مفتاحه`);
    assert.ok(typeof spec.run === 'function', `ROUTES_METHOD[${key}] بلا معالج`);
    // الفعل الثاني على مسار مسجَّل بفعل آخر مشروع (`GET stocktakes` +
    // `POST stocktakes`). المكرّر الحقيقي هو نفس الفعل على نفس المسار:
    // الموجّه يقرأ `ROUTES_METHOD` أولًا فيفوز بها بصمت على `ROUTES`.
    const fixed = ROUTES[route];
    assert.ok(!(fixed && fixed.method === verb),
      `«${verb} ${route}» مسجَّل مرتين — المفتاح المكرّر يجعل الأخير يفوز بصمت`);
  }
});
