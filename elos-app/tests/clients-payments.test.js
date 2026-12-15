'use strict';

/**
 * 💰 تحصيل العملاء · دفعهم · الولاء · القيود اليدوية · سداد الموردين.
 *
 * المرجع: `D:\elos-full\db.js` — 13185 (clients-payment) · 13366 (loyalty-redeem)
 * · 13455 (loyalty-adjust) · 13483 (clients-payout) · 13717 (account-adjustment-add)
 * · 13812 (account-adjustment-delete) · 14449 + 14526 (suppliers-payment)
 * و`db/loyalty.js` · `db/repair-allocations.js`.
 *
 * ما تحرسه هذه المجموعة — **المال** لا الشكل:
 *   · التحصيل **لا يتجاوز** الرصيد المدين، والرصيد بعد التحصيل = قبل − المبلغ.
 *   · التحصيل من نقطة البيع يكتب في **الدرج** (`cash_ledger`)، ومن صفحة
 *     العملاء في **الخزنة** (`safe_transactions`) — ومكان واحد فقط لا الاثنان.
 *   · تحصيل الدين **ليس إيرادًا**: `affects_capital = 0` و`affects_profit = 0`.
 *   · الدفع للعميل لا يخرج من محفظة **أقل** من المبلغ (سياسة منع السالب)،
 *     ولا يُدفع لعميل غير دائن.
 *   · الولاء: الكسب بـ**floor تراكمي** (دفعتان ٦٠+٦٠ على معدل ١٠٠ = نقطة
 *     واحدة لا صفر)، والاستبدال **مقلَّم** على سقف الفاتورة الحقيقي، والتكرار
 *     لا يخصم مرتين.
 *   · القيد اليدوي على المورد يحرّك **الدفتر والرصيد المخزّن معًا**، وحذفه
 *     يعكس الاتجاه نفسه.
 *   · سداد المورد لا يتجاوز المستحق، ويُكتب في الدفتر دائمًا، ويخفض المخزّن
 *     بالقيمة نفسها التي يراها المشتق.
 */

const test = require('node:test');
const assert = require('node:assert');

const { AppDatabase } = require('../src/db');
const { SliceBackend } = require('../src/backend/slice');
const { SettingsBackend } = require('../src/backend/settings');
const { ClientBackend } = require('../src/backend/clients');
const { SupplierBackend } = require('../src/backend/suppliers');
const { createViews } = require('../src/main/db-views');
const { createAuth } = require('../src/main/auth');
const { createElosDb } = require('../src/main/elos-db');
const { clientBalanceSQL } = require('../src/main/balance-sql');
const { tempDir, dbPaths, cleanup } = require('./helpers');

async function fresh(fn) {
  const dir = tempDir('elos-pay-');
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
  const clients = new ClientBackend({ db: app });
  const suppliers = new SupplierBackend({ db: app, views });
  const auth = createAuth({ app });
  auth.provision();
  auth.createUser({ username: 'owner', password: 'owner-1234', role: 'admin' });

  const ctx = {
    app, slice, settings, views, clients, suppliers, auth,
  };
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

  /** تمويل الخزنة بإيداع حقيقي — لا تجاوز لمُشغِّر منع الرصيد السالب. */
  const fundSafe = (amount, walletType = 'cash') => {
    d.prepare(`
      INSERT INTO safe_transactions(type, amount, category, description, payment_method, wallet_type, created_by, branch_id)
      VALUES ('deposit', ?, 'إيداع', 'تمويل اختبار', 'cash', ?, 'owner', 1)
    `).run(amount, walletType);
  };

  const addClient = async (name = 'عميل آجل') => {
    const res = await call('clients-add', 'POST', { name });
    assert.strictEqual(res.status, 200, JSON.stringify(res.body));
    return res.body.id;
  };

  /** دين على العميل بقيد يدوي موجب — الطريق نفسه الذي تسلكه الشاشة. */
  const debit = async (clientId, amount) => {
    const res = await call('account-adjustment-add', 'POST', {
      account_type: 'client', account_id: clientId, amount, effect: 'increase', description: 'دين افتتاحي',
    });
    assert.strictEqual(res.status, 200, JSON.stringify(res.body));
  };

  /** رصيد العميل من التعريف الكانوني — لا من رقم يرجعه المسار. */
  const balanceOf = (clientId) => Number(d.prepare(
    `SELECT ${clientBalanceSQL('c')} AS b FROM clients c WHERE c.id = ?`
  ).get(clientId).b) || 0;

  const setLoyalty = (over = {}) => {
    const cfg = Object.assign({
      loyaltyEnabled: 'true',
      loyaltyEgpPerPointDevices: '100',
      loyaltyEgpPerPointAccessories: '20',
      loyaltyEgpPerPointRepairs: '50',
      loyaltyPointValueEgp: '0.5',
      loyaltyMaxRedeemPercent: '50',
      loyaltyMinRedeemPoints: '1',
    }, over);
    for (const [k, v] of Object.entries(cfg)) {
      d.prepare(`INSERT INTO settings (branch_id, key, value, category) VALUES (0, ?, ?, 'loyalty')`).run(k, v);
    }
  };

  try {
    return await fn({
      app, d, call, sid, clients, suppliers, addClient, debit, balanceOf, fundSafe, setLoyalty,
    });
  } finally {
    app.close();
    cleanup(dir);
  }
}

test('t-PAY-1: تحصيل من صفحة العملاء — خزنة لا درج، بلا أثر على الربح، والرصيد ينقص بالمبلغ', async () => {
  await fresh(async ({ d, call, addClient, debit, balanceOf }) => {
    const id = await addClient();
    await debit(id, 1000);
    assert.strictEqual(balanceOf(id), 1000);

    const res = await call('clients-payment', 'POST', { client_id: id, amount: 400, notes: 'دفعة أولى' });
    assert.strictEqual(res.status, 200, JSON.stringify(res.body));
    assert.strictEqual(res.body.ok, true);
    assert.strictEqual(res.body.new_balance, 600);
    assert.strictEqual(res.body.from_pos, false);
    assert.deepStrictEqual(res.body.repair_allocations, []);

    // الخزنة وحدها — الدرج لم يُلمس
    const safe = d.prepare(
      "SELECT * FROM safe_transactions WHERE reference_type = 'client_payment' AND reference_id = ?"
    ).get(id);
    assert.ok(safe, 'قيد الخزنة مكتوب');
    assert.strictEqual(safe.type, 'deposit');
    assert.strictEqual(safe.sub_type, 'debt_collection');
    assert.strictEqual(safe.category, 'تحصيل ديون');
    assert.strictEqual(safe.amount, 400);
    assert.strictEqual(safe.affects_capital, 0, 'تحصيل الدين ليس رأس مال');
    assert.strictEqual(safe.affects_profit, 0, 'تحصيل الدين ليس ربحًا');
    assert.strictEqual(d.prepare("SELECT COUNT(*) c FROM cash_ledger").get().c, 0, 'الدرج لم يُلمس');

    assert.strictEqual(balanceOf(id), 600);
  });
});

test('t-PAY-2: تحصيل من نقطة البيع — الدرج لا الخزنة، والسبب يُنظَّف من «فاتورة#»', async () => {
  await fresh(async ({ d, call, addClient, debit, balanceOf }) => {
    const id = await addClient('عميل نقطة البيع');
    await debit(id, 500);

    const res = await call('clients-payment', 'POST', {
      client_id: id, amount: 200, from_pos: true, notes: 'باقي فاتورة#12',
    });
    assert.strictEqual(res.status, 200, JSON.stringify(res.body));
    assert.strictEqual(res.body.from_pos, true);
    assert.strictEqual(res.body.new_balance, 300);

    const row = d.prepare("SELECT * FROM cash_ledger WHERE kind = 'in' AND ref = ?").get(`client_payment_${id}`);
    assert.ok(row, 'قيد الدرج مكتوب');
    assert.strictEqual(row.amount, 200);
    // حذف البيعة 12 يمسح أي `note` فيه «فاتورة#12» — لذا تُفصل بمسافة إلزامية.
    assert.ok(row.note.includes('فاتورة #12'), `السبب منقّى: ${row.note}`);
    assert.ok(!/فاتورة#/.test(row.note), 'لا يبقى «فاتورة#» ملتصقًا');
    assert.strictEqual(d.prepare(
      "SELECT COUNT(*) c FROM safe_transactions WHERE reference_type = 'client_payment'"
    ).get().c, 0, 'الخزنة لم تُلمس');

    assert.strictEqual(balanceOf(id), 300);
  });
});

test('t-PAY-3: حارس التحصيل — لا تحصيل بلا دين، ولا أكثر من المستحق', async () => {
  await fresh(async ({ call, addClient, debit }) => {
    const id = await addClient('بلا دين');

    const none = await call('clients-payment', 'POST', { client_id: id, amount: 100 });
    assert.strictEqual(none.status, 400);
    assert.match(none.body.error, /ليس لديه رصيد مدين/);

    await debit(id, 150);
    const over = await call('clients-payment', 'POST', { client_id: id, amount: 151 });
    assert.strictEqual(over.status, 400);
    assert.match(over.body.error, /أكبر من الرصيد المستحق/);

    const exact = await call('clients-payment', 'POST', { client_id: id, amount: 150 });
    assert.strictEqual(exact.status, 200, JSON.stringify(exact.body));
    assert.strictEqual(exact.body.new_balance, 0);
  });
});

test('t-PAY-4: الدفع للعميل — يرفض غير الدائن، ويرفض تجاوز الرصيد الدائن، ولا يخرج خزنة سالبة', async () => {
  await fresh(async ({ d, call, addClient, debit, balanceOf, fundSafe }) => {
    const id = await addClient('عميل دائن');

    // مدين ⇒ لا دفع
    await debit(id, 100);
    const debtor = await call('clients-payout', 'POST', { client_id: id, amount: 50 });
    assert.strictEqual(debtor.status, 400);
    assert.match(debtor.body.error, /ليس لديه رصيد دائن/);

    // رصيد دائن 300 بقيد سالب
    await call('account-adjustment-add', 'POST', {
      account_type: 'client', account_id: id, amount: 400, effect: 'decrease', description: 'رصيد دائن',
    });
    assert.strictEqual(balanceOf(id), -300);

    const over = await call('clients-payout', 'POST', { client_id: id, amount: 301 });
    assert.strictEqual(over.status, 400);
    assert.match(over.body.error, /أكبر من الرصيد الدائن/);

    // خزنة فارغة ⇒ رفض قبل أي كتابة
    const empty = await call('clients-payout', 'POST', { client_id: id, amount: 300 });
    assert.strictEqual(empty.status, 400, 'سياسة منع السالب ترفض');
    assert.match(empty.body.error, /غير كافٍ/);
    assert.strictEqual(d.prepare(
      "SELECT COUNT(*) c FROM safe_transactions WHERE reference_type = 'client_payout'"
    ).get().c, 0, 'لم تُكتب حركة مرفوضة');

    fundSafe(500);
    const ok = await call('clients-payout', 'POST', { client_id: id, amount: 300 });
    assert.strictEqual(ok.status, 200, JSON.stringify(ok.body));
    assert.strictEqual(ok.body.new_balance, 0);
    assert.strictEqual(balanceOf(id), 0);

    const out = d.prepare(
      "SELECT * FROM safe_transactions WHERE reference_type = 'client_payout'"
    ).get();
    assert.strictEqual(out.type, 'withdrawal');
    assert.strictEqual(out.sub_type, 'client_payout');
    assert.strictEqual(out.category, 'دفع للعميل');
    assert.strictEqual(out.affects_capital, 0);
    assert.strictEqual(out.affects_profit, 0);
  });
});

test('t-PAY-5: الولاء — الكسب بـfloor تراكمي على التحصيل، والاستبدال مقلَّم على سقف الفاتورة', async () => {
  await fresh(async ({ d, call, addClient, setLoyalty, balanceOf }) => {
    setLoyalty();
    const id = await addClient('عميل الولاء');

    // فاتورة جهاز صافية 1000، مدفوعة 0 ⇒ دين 1000 (معدل الجهاز 100)
    const dev = d.prepare(
      "INSERT INTO devices(type, model, purchase_cost, expected_price, status, branch_id) VALUES ('Apple','iPhone 13', 800, 1000, 'sold', 1)"
    ).run();
    d.prepare(`
      INSERT INTO sales(invoice_number, device_id, client_id, sell_price, discount, paid_now, status, branch_id, created_at)
      VALUES ('INV-1', ?, ?, 1000, 0, 0, 'completed', 1, datetime('now','localtime'))
    `).run(Number(dev.lastInsertRowid), id);
    assert.strictEqual(balanceOf(id), 1000);

    // دفعتان ٦٠ + ٦٠: floor تراكمي ⇒ نقطة واحدة، لا صفر ولا نقطتان
    const p1 = await call('clients-payment', 'POST', { client_id: id, amount: 60 });
    assert.strictEqual(p1.status, 200, JSON.stringify(p1.body));
    assert.strictEqual(Number(d.prepare('SELECT COALESCE(SUM(points),0) p FROM loyalty_transactions WHERE client_id = ?').get(id).p), 0);

    const p2 = await call('clients-payment', 'POST', { client_id: id, amount: 60 });
    assert.strictEqual(p2.status, 200, JSON.stringify(p2.body));
    assert.strictEqual(Number(d.prepare('SELECT COALESCE(SUM(points),0) p FROM loyalty_transactions WHERE client_id = ?').get(id).p), 1);

    // العمود المخزّن مقفول على الدفتر
    assert.strictEqual(
      Number(d.prepare('SELECT loyalty_points p FROM clients WHERE id = ?').get(id).p),
      1,
      'الرصيد المخزّن = مجموع الدفتر'
    );

    // استبدال: الرصيد 1 نقطة، والمطلوب 10 ⇒ يُقلَّم إلى الرصيد لا يُرفض.
    // سقف الفاتورة الحقيقي = 50% × netRecorded ÷ (1−50%) = 940 ⇒ لا يقيّد هنا.
    const red = await call('loyalty-redeem', 'POST', { client_id: id, invoice_number: 'INV-1', points: 10 });
    assert.strictEqual(red.status, 200, JSON.stringify(red.body));
    assert.strictEqual(red.body.duplicate, false);
    assert.strictEqual(red.body.points, 1, 'الرصيد نقطة واحدة ⇒ يُقلَّم إليها');
    assert.strictEqual(red.body.clamped, true);
    assert.strictEqual(red.body.value, 0.5);
    assert.strictEqual(red.body.balance, 0);

    /**
     * إعادة الطلب بعد استهلاك الرصيد بالكامل: الأصل يفحص **الحد الأدنى قبل**
     * كشف التكرار، فيردّ 400 «الحد الأدنى للاستبدال» لا `duplicate: true`.
     * هذا سلوكهم لا اختيارنا — والقيد نفسه لم يُضاعف (الدفتر سالب 1 فقط).
     */
    const again = await call('loyalty-redeem', 'POST', { client_id: id, invoice_number: 'INV-1', points: 1 });
    assert.strictEqual(again.status, 400, 'الرصيد صفر ⇒ الحد الأدنى أولًا');
    assert.match(again.body.error, /الحد الأدنى للاستبدال/);
    assert.strictEqual(Number(d.prepare(
      "SELECT COALESCE(SUM(points),0) p FROM loyalty_transactions WHERE client_id = ? AND kind = 'redeem'"
    ).get(id).p), -1, 'لا خصم مكرر');

    // التكرار الحقيقي: رصيد كافٍ + نفس الفاتورة ⇒ يُكشف بـ`duplicate` لا بخصم ثانٍ
    await call('loyalty-adjust', 'POST', { client_id: id, points: 5 });
    const dup = await call('loyalty-redeem', 'POST', { client_id: id, invoice_number: 'INV-1', points: 2 });
    assert.strictEqual(dup.status, 200, JSON.stringify(dup.body));
    assert.strictEqual(dup.body.duplicate, true, 'نفس الفاتورة ⇒ القيد موجود');
    assert.strictEqual(dup.body.points, 1, 'نقاط القيد السابق');
    assert.strictEqual(dup.body.value, 0);
    assert.strictEqual(dup.body.balance, 5, 'الرصيد لم يتغيّر بالتكرار');
  });
});

test('t-PAY-6: الولاء — تسوية يدوية بإشارة النقاط، ورفض النقاط الصفرية', async () => {
  await fresh(async ({ d, call, addClient }) => {
    const id = await addClient('عميل تسوية');

    const zero = await call('loyalty-adjust', 'POST', { client_id: id, points: 0 });
    assert.strictEqual(zero.status, 400);

    const add = await call('loyalty-adjust', 'POST', { client_id: id, points: 25, note: 'هدية' });
    assert.strictEqual(add.status, 200, JSON.stringify(add.body));
    assert.strictEqual(add.body.balance, 25);

    const sub = await call('loyalty-adjust', 'POST', { client_id: id, points: -5 });
    assert.strictEqual(sub.status, 200, JSON.stringify(sub.body));
    assert.strictEqual(sub.body.balance, 20);

    const rows = d.prepare("SELECT kind, points FROM loyalty_transactions WHERE client_id = ? ORDER BY id").all(id);
    assert.deepStrictEqual(rows.map((r) => r.points), [25, -5]);
    assert.ok(rows.every((r) => r.kind === 'adjust'));
    assert.strictEqual(Number(d.prepare('SELECT loyalty_points p FROM clients WHERE id = ?').get(id).p), 20);

    const ghost = await call('loyalty-adjust', 'POST', { client_id: 9999, points: 5 });
    assert.strictEqual(ghost.status, 404);
  });
});

test('t-PAY-7: القيد اليدوي على المورد — الدفتر والمخزّن معًا، والحذف يعكس الاتجاه', async () => {
  await fresh(async ({ d, call }) => {
    const sup = d.prepare(
      "INSERT INTO suppliers(name, balance, opening_balance, branch_id) VALUES ('مورد', 1000, 1000, 1)"
    ).run();
    const supId = Number(sup.lastInsertRowid);

    const inc = await call('account-adjustment-add', 'POST', {
      account_type: 'supplier', account_id: supId, amount: 250, effect: 'increase', description: 'زيادة',
    });
    assert.strictEqual(inc.status, 200, JSON.stringify(inc.body));
    assert.strictEqual(inc.body.balance_after, 1250);
    assert.strictEqual(Number(d.prepare('SELECT balance b FROM suppliers WHERE id = ?').get(supId).b), 1250);

    const tx = d.prepare("SELECT * FROM supplier_transactions WHERE supplier_id = ? AND type = 'adjustment'").get(supId);
    assert.strictEqual(tx.amount, 250);
    assert.strictEqual(tx.balance_before, 1000);
    assert.strictEqual(tx.balance_after, 1250);

    const dec = await call('account-adjustment-add', 'POST', {
      account_type: 'supplier', account_id: supId, amount: 100, effect: 'decrease',
    });
    assert.strictEqual(dec.body.balance_after, 1150);

    // حذف القيد الأول (‎+250) يعكس الاتجاه: 1150 − 250 = 900
    const del = await call('account-adjustment-delete', 'POST', { account_type: 'supplier', id: Number(tx.id) });
    assert.strictEqual(del.status, 200, JSON.stringify(del.body));
    assert.strictEqual(del.body.balance_after, 900);
    assert.strictEqual(Number(d.prepare('SELECT balance b FROM suppliers WHERE id = ?').get(supId).b), 900);
    assert.strictEqual(d.prepare('SELECT COUNT(*) c FROM supplier_transactions WHERE supplier_id = ? AND type = ?').get(supId, 'adjustment').c, 1);
  });
});

test('t-PAY-8: القيد اليدوي على العميل — حذف ناعم والرصيد المشتق يتصحّح وحده', async () => {
  await fresh(async ({ d, call, addClient, balanceOf }) => {
    const id = await addClient('عميل قيد');

    const add = await call('account-adjustment-add', 'POST', {
      account_type: 'client', account_id: id, amount: 300, effect: 'increase',
    });
    assert.strictEqual(add.status, 200, JSON.stringify(add.body));
    assert.ok(add.body.id > 0);
    assert.strictEqual(balanceOf(id), 300);

    const del = await call('account-adjustment-delete', 'POST', { account_type: 'client', id: add.body.id });
    assert.strictEqual(del.status, 200, JSON.stringify(del.body));
    assert.strictEqual(balanceOf(id), 0, 'الرصيد يُشتق من الصفوف الحيّة');

    const row = d.prepare('SELECT deleted_at FROM client_adjustments WHERE id = ?').get(add.body.id);
    assert.ok(row.deleted_at, 'حذف ناعم لا فعلي');

    const ghost = await call('account-adjustment-delete', 'POST', { account_type: 'client', id: add.body.id });
    assert.strictEqual(ghost.status, 404);
  });
});

test('t-PAY-9: سداد المورد — لا تجاوز للمستحق، والدفتر دائمًا، والمخزّن يطابق المشتق', async () => {
  await fresh(async ({ d, call, fundSafe }) => {
    const sup = d.prepare(
      "INSERT INTO suppliers(name, balance, opening_balance, branch_id) VALUES ('مورد سداد', 800, 800, 1)"
    ).run();
    const supId = Number(sup.lastInsertRowid);

    const over = await call('suppliers-payment', 'POST', { supplier_id: supId, amount: 900 });
    assert.strictEqual(over.status, 400);
    assert.match(over.body.error, /أكبر من المستحق/);

    const empty = await call('suppliers-payment', 'POST', { supplier_id: supId, amount: 500 });
    assert.strictEqual(empty.status, 400, 'خزنة فارغة ⇒ رفض قبل الكتابة');
    assert.match(empty.body.error, /غير كافٍ/);
    assert.strictEqual(d.prepare("SELECT COUNT(*) c FROM supplier_transactions WHERE type = 'payment'").get().c, 0);

    fundSafe(1000);
    const ok = await call('suppliers-payment', 'POST', { supplier_id: supId, amount: 500, notes: 'دفعة' });
    assert.strictEqual(ok.status, 200, JSON.stringify(ok.body));
    assert.strictEqual(ok.body.balance_after, 300);
    assert.strictEqual(ok.body.from_pos, false);

    const tx = d.prepare("SELECT * FROM supplier_transactions WHERE supplier_id = ? AND type = 'payment'").get(supId);
    assert.strictEqual(tx.amount, 500);
    assert.strictEqual(tx.balance_before, 800);
    assert.strictEqual(tx.balance_after, 300);

    const safe = d.prepare("SELECT * FROM safe_transactions WHERE reference_type = 'supplier_payment'").get();
    assert.strictEqual(safe.type, 'withdrawal');
    assert.strictEqual(safe.category, 'سداد موردين');
    assert.strictEqual(safe.amount, 500);

    // المخزّن مقفول على المشتق
    assert.strictEqual(Number(d.prepare('SELECT balance b FROM suppliers WHERE id = ?').get(supId).b), 300);
  });
});

test('t-PAY-10: سداد المورد من نقطة البيع — الدرج لا الخزنة، والدفتر يُكتب', async () => {
  await fresh(async ({ d, call }) => {
    const sup = d.prepare(
      "INSERT INTO suppliers(name, balance, opening_balance, branch_id) VALUES ('مورد POS', 400, 400, 1)"
    ).run();
    const supId = Number(sup.lastInsertRowid);

    const res = await call('suppliers-payment', 'POST', {
      supplier_id: supId, amount: 150, from_pos: true, payment_method: 'cash',
    });
    assert.strictEqual(res.status, 200, JSON.stringify(res.body));
    assert.strictEqual(res.body.from_pos, true);
    assert.strictEqual(res.body.balance_after, 250);

    const row = d.prepare("SELECT * FROM cash_ledger WHERE kind = 'out' AND ref = ?").get(`supplier_payment_${supId}`);
    assert.ok(row, 'قيد الدرج مكتوب');
    assert.strictEqual(row.amount, 150);
    assert.strictEqual(d.prepare("SELECT COUNT(*) c FROM safe_transactions WHERE reference_type = 'supplier_payment'").get().c, 0);
    assert.strictEqual(d.prepare("SELECT COUNT(*) c FROM supplier_transactions WHERE type = 'payment'").get().c, 1);
  });
});

test('t-PAY-11: مورد بلا دين — لا سداد سالب ولا تصفير صامت', async () => {
  await fresh(async ({ d, call, fundSafe }) => {
    fundSafe(1000);
    const sup = d.prepare(
      "INSERT INTO suppliers(name, balance, opening_balance, branch_id) VALUES ('مورد صفر', 0, 0, 1)"
    ).run();
    const supId = Number(sup.lastInsertRowid);

    const res = await call('suppliers-payment', 'POST', { supplier_id: supId, amount: 10 });
    assert.strictEqual(res.status, 400);
    assert.match(res.body.error, /لا يوجد رصيد مستحق/);

    const ghost = await call('suppliers-payment', 'POST', { supplier_id: 9999, amount: 10 });
    assert.strictEqual(ghost.status, 404);
  });
});
