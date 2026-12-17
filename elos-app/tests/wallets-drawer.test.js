'use strict';

/**
 * 💳 المحافظ والحسابات البنكية ودرج الكاش.
 *
 * المرجع: `D:\elos-full\db.js` — 41253 · 41314 · 41376 · 41402 · 41449 ·
 * 41497 · 41525 · 41597 · 41643 · 41669 · 41718 · 18461 · 31621 · 33438.
 *
 * ما تحرسه هذه المجموعة — **المال** لا الشكل:
 *   · **محفظة كاش واحدة**: الثانية تعني أن «رصيد الكاش» في الشاشة لا يساوي
 *     ما في الدرج.
 *   · **الافتراضية لا تُحذف**: الصفوف القديمة بلا `wallet_id` تُنسب إليها،
 *     فحذفها يجعل حركات بلا محفظة ⇒ مال يختفي من «مجموع المحافظ».
 *   · **المستخدمة تُعطَّل لا تُحذف**: الحذف يترك `safe_transactions` تشير إلى العدم.
 *   · **الحساب البنكي ومحفظته معًا**: أحدهما بلا الآخر لا يقبل مالًا.
 *   · **التحويل للدرج يكتب صفّين**: سحب من الخزنة وداخل في الدرج — صفّ واحد
 *     يعني مالًا ظهر في مكان واختفى من آخر.
 *   · **الدرج لا يعدّ البيع مرتين**: `sale` في `cash_ledger` **و** في `sales`.
 */

const test = require('node:test');
const assert = require('node:assert');

const { AppDatabase } = require('../src/db');
const { SliceBackend } = require('../src/backend/slice');
const { SettingsBackend } = require('../src/backend/settings');
const { PaymentWalletBackend } = require('../src/backend/payment-wallets');
const { DrawerBackend } = require('../src/backend/drawer');
const { createViews } = require('../src/main/db-views');
const { createAuth } = require('../src/main/auth');
const { createElosDb } = require('../src/main/elos-db');
const { tempDir, dbPaths, cleanup } = require('./helpers');

async function fresh(fn) {
  const dir = tempDir('elos-wallets-');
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
  const paymentWallets = new PaymentWalletBackend({ db: app });
  const auth = createAuth({ app });
  auth.provision();
  auth.createUser({ username: 'owner', password: 'owner-1234', role: 'admin' });
  auth.createUser({ username: 'mgr', password: 'mgr-1234', role: 'manager' });
  const drawer = new DrawerBackend({ db: app, auth });

  const ctx = {
    app, slice, settings, views, paymentWallets, drawer, auth,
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
    const text = await res.text();
    let parsed = null;
    try { parsed = text ? JSON.parse(text) : null; } catch (_e) { parsed = { __raw: text }; }
    return { status: res.status, body: parsed };
  };

  try {
    return await fn({ app, d, call, sid, mid, paymentWallets, drawer });
  } finally {
    app.close();
    cleanup(dir);
  }
}

// ══════════════════════════════════════════════════════════════════
// المحافظ
// ══════════════════════════════════════════════════════════════════

test('t-WLT-1: القائمة تزرع الافتراضيات الثلاث مرة واحدة، والفلتر يطبّع mobile', async () => {
  await fresh(async ({ call, d }) => {
    const first = await call('payment-wallets');
    assert.strictEqual(first.status, 200, JSON.stringify(first.body));
    assert.strictEqual(first.body.length, 3, 'كاش + محفظة إلكترونية + بنك');
    assert.deepStrictEqual(
      first.body.map((w) => w.type).sort(),
      ['bank', 'cash', 'mobile_wallet']
    );

    const again = await call('payment-wallets');
    assert.strictEqual(again.body.length, 3, 'الزرع idempotent — لا تكرار');

    const mobile = await call('payment-wallets?type=mobile');
    assert.strictEqual(mobile.body.length, 1);
    assert.strictEqual(mobile.body[0].type, 'mobile_wallet', '«mobile» مرادف لا نوع رابع');

    assert.strictEqual(
      d.prepare("SELECT COUNT(*) c FROM payment_wallets WHERE type = 'cash'").get().c, 1
    );
  });
});

test('t-WLT-2: الإنشاء — كاش ثانية مرفوضة، والبنكي بلا حساب مرفوض، وغير المدير ٤٠٣', async () => {
  await fresh(async ({ call, mid }) => {
    await call('payment-wallets'); // يزرع الافتراضيات

    const cash = await call('payment-wallets', 'POST', { name: 'كاش تاني', type: 'cash' });
    assert.strictEqual(cash.status, 400, JSON.stringify(cash.body));
    assert.match(cash.body.error, /محفظة كاش/);

    const bank = await call('payment-wallets', 'POST', { name: 'بنك بلا حساب', type: 'bank' });
    assert.strictEqual(bank.status, 400, JSON.stringify(bank.body));
    assert.match(bank.body.error, /حساب بنكي/);

    const noName = await call('payment-wallets', 'POST', { type: 'mobile_wallet' });
    assert.strictEqual(noName.status, 400);

    const denied = await call('payment-wallets', 'POST', { name: 'محفظة', type: 'mobile_wallet' }, mid);
    assert.strictEqual(denied.status, 403, JSON.stringify(denied.body));

    const ok = await call('payment-wallets', 'POST', {
      name: 'فودافون كاش', type: 'mobile_wallet', provider: 'Vodafone',
    });
    assert.strictEqual(ok.status, 200, JSON.stringify(ok.body));
    assert.ok(ok.body.wallet_id);

    const one = await call(`payment-wallets/${ok.body.wallet_id}`);
    assert.strictEqual(one.status, 200);
    assert.strictEqual(one.body.name, 'فودافون كاش');
    assert.strictEqual(one.body.provider, 'Vodafone');
    assert.strictEqual(one.body.branch_id, 1);

    const missing = await call('payment-wallets/9999');
    assert.strictEqual(missing.status, 404);
  });
});

test('t-WLT-3: التعديل — تعيين «افتراضي» يفضّ السابق في نفس النوع فقط', async () => {
  await fresh(async ({ call, d }) => {
    await call('payment-wallets');
    const created = await call('payment-wallets', 'POST', { name: 'اتصالات كاش', type: 'mobile_wallet' });
    const id = created.body.wallet_id;
    const oldDefault = Number(d.prepare(
      "SELECT id FROM payment_wallets WHERE type = 'mobile_wallet' AND is_default = 1"
    ).get().id);

    const upd = await call(`payment-wallets/${id}`, 'PUT', { is_default: true, name: 'اتصالات' });
    assert.strictEqual(upd.status, 200, JSON.stringify(upd.body));

    assert.strictEqual(Number(d.prepare('SELECT is_default FROM payment_wallets WHERE id = ?').get(id).is_default), 1);
    assert.strictEqual(
      Number(d.prepare('SELECT is_default FROM payment_wallets WHERE id = ?').get(oldDefault).is_default), 0,
      'الافتراضي السابق في نفس النوع يُفضّ'
    );
    assert.strictEqual(
      Number(d.prepare("SELECT is_default FROM payment_wallets WHERE type = 'cash'").get().is_default), 1,
      'نوع آخر لا يُمسّ'
    );

    const denied = await call(`payment-wallets/${id}`, 'PUT', { name: 'x' }, null);
    assert.strictEqual(denied.status, 401, 'بلا جلسة لا تعديل');
  });
});

test('t-WLT-4: الحذف — الافتراضية ٤٠٣، والمستخدمة تُعطَّل، والفارغة تُحذف', async () => {
  await fresh(async ({ call, d }) => {
    await call('payment-wallets');
    const defId = Number(d.prepare(
      "SELECT id FROM payment_wallets WHERE type = 'cash' AND is_default = 1"
    ).get().id);

    const def = await call(`payment-wallets/${defId}`, 'DELETE');
    assert.strictEqual(def.status, 403, JSON.stringify(def.body));
    assert.match(def.body.error, /الافتراضية/);

    // محفظة مستخدمة في حركة ⇒ تعطيل لا حذف
    const used = await call('payment-wallets', 'POST', { name: 'محفظة مستخدمة', type: 'mobile_wallet' });
    d.prepare(`INSERT INTO safe_transactions(type, amount, wallet_type, wallet_id, branch_id)
      VALUES ('deposit', 100, 'mobile_wallet', ?, 1)`).run(used.body.wallet_id);
    const deact = await call(`payment-wallets/${used.body.wallet_id}`, 'DELETE');
    assert.strictEqual(deact.status, 200, JSON.stringify(deact.body));
    assert.strictEqual(deact.body.deactivated, true);
    const row = d.prepare('SELECT is_active FROM payment_wallets WHERE id = ?').get(used.body.wallet_id);
    assert.strictEqual(row.is_active, 0, 'معطَّلة لا محذوفة');
    assert.strictEqual(
      d.prepare('SELECT COUNT(*) c FROM safe_transactions WHERE wallet_id = ?').get(used.body.wallet_id).c, 1,
      'الحركة لم تفقد محفظتها'
    );

    // محفظة فارغة ⇒ حذف فعلي
    const free = await call('payment-wallets', 'POST', { name: 'محفظة فارغة', type: 'mobile_wallet' });
    const del = await call(`payment-wallets/${free.body.wallet_id}`, 'DELETE');
    assert.strictEqual(del.status, 200, JSON.stringify(del.body));
    assert.strictEqual(del.body.deactivated, false);
    assert.strictEqual(
      d.prepare('SELECT COUNT(*) c FROM payment_wallets WHERE id = ?').get(free.body.wallet_id).c, 0
    );
  });
});

// ══════════════════════════════════════════════════════════════════
// الحسابات البنكية
// ══════════════════════════════════════════════════════════════════

test('t-WLT-5: إنشاء حساب بنكي ينشئ محفظته معه، واسمها آخر ٤ أرقام', async () => {
  await fresh(async ({ call, d }) => {
    const res = await call('bank-accounts', 'POST', {
      bank_name: 'البنك الأهلي', account_number: '1234567890', iban: 'EG001',
    });
    assert.strictEqual(res.status, 200, JSON.stringify(res.body));
    assert.ok(res.body.account_id);
    assert.ok(res.body.wallet_id);

    const w = d.prepare('SELECT * FROM payment_wallets WHERE id = ?').get(res.body.wallet_id);
    assert.strictEqual(w.type, 'bank');
    assert.strictEqual(w.bank_id, res.body.account_id);
    assert.strictEqual(w.name, 'البنك الأهلي - 7890');
    assert.strictEqual(w.account_number, '1234567890');

    const list = await call('bank-accounts');
    assert.strictEqual(list.status, 200);
    assert.strictEqual(list.body.length, 1);
    assert.strictEqual(list.body[0].bank_name, 'البنك الأهلي');

    const one = await call(`bank-accounts/${res.body.account_id}`);
    assert.strictEqual(one.status, 200);
    assert.strictEqual(one.body.iban, 'EG001');

    const noBank = await call('bank-accounts', 'POST', { account_number: '1' });
    assert.strictEqual(noBank.status, 400);
    const noAcc = await call('bank-accounts', 'POST', { bank_name: 'بنك' });
    assert.strictEqual(noAcc.status, 400);
  });
});

test('t-WLT-6: sync-wallets ينشئ الناقص فقط، ولا يكرّر الموجود', async () => {
  await fresh(async ({ call, d }) => {
    const a = await call('bank-accounts', 'POST', { bank_name: 'بنك أ', account_number: '111' });
    assert.strictEqual(a.status, 200);
    // حساب بلا محفظة — كما يحدث في بيانات قديمة.
    d.prepare('DELETE FROM payment_wallets WHERE bank_id = ?').run(a.body.account_id);
    const b = await call('bank-accounts', 'POST', { bank_name: 'بنك ب', account_number: '222' });
    assert.strictEqual(b.status, 200);

    const sync = await call('bank-accounts/sync-wallets', 'POST', {});
    assert.strictEqual(sync.status, 200, JSON.stringify(sync.body));
    assert.strictEqual(sync.body.synced_count, 1, 'واحد فقط بلا محفظة');

    const again = await call('bank-accounts/sync-wallets', 'POST', {});
    assert.strictEqual(again.body.synced_count, 0, 'idempotent');
  });
});

test('t-WLT-7: حذف الحساب البنكي — يحذف محفظته، أو يعطّلهما معًا لو مستخدمة', async () => {
  await fresh(async ({ call, d }) => {
    const a = await call('bank-accounts', 'POST', { bank_name: 'بنك حر', account_number: '9001' });
    const del = await call(`bank-accounts/${a.body.account_id}`, 'DELETE');
    assert.strictEqual(del.status, 200, JSON.stringify(del.body));
    assert.strictEqual(del.body.deactivated, false);
    assert.strictEqual(d.prepare('SELECT COUNT(*) c FROM bank_accounts WHERE id = ?').get(a.body.account_id).c, 0);
    assert.strictEqual(d.prepare('SELECT COUNT(*) c FROM payment_wallets WHERE id = ?').get(a.body.wallet_id).c, 0,
      'المحفظة تُحذف أولًا وإلا فشل الحذف بالـFK');

    const b = await call('bank-accounts', 'POST', { bank_name: 'بنك مشغول', account_number: '9002' });
    d.prepare(`INSERT INTO safe_transactions(type, amount, wallet_type, wallet_id, branch_id)
      VALUES ('deposit', 50, 'bank', ?, 1)`).run(b.body.wallet_id);
    const deact = await call(`bank-accounts/${b.body.account_id}`, 'DELETE');
    assert.strictEqual(deact.status, 200, JSON.stringify(deact.body));
    assert.strictEqual(deact.body.deactivated, true);
    assert.strictEqual(
      d.prepare('SELECT is_active FROM bank_accounts WHERE id = ?').get(b.body.account_id).is_active, 0
    );
    assert.strictEqual(
      d.prepare('SELECT is_active FROM payment_wallets WHERE id = ?').get(b.body.wallet_id).is_active, 0,
      'المحفظة المرتبطة تُعطَّل معه'
    );
  });
});

test('t-WLT-8: تعديل الحساب البنكي — تعيين افتراضي يفضّ الآخرين', async () => {
  await fresh(async ({ call, d }) => {
    const a = await call('bank-accounts', 'POST', { bank_name: 'بنك ١', account_number: '1', is_default: true });
    const b = await call('bank-accounts', 'POST', { bank_name: 'بنك ٢', account_number: '2' });
    assert.strictEqual(Number(d.prepare('SELECT is_default FROM bank_accounts WHERE id = ?').get(a.body.account_id).is_default), 1);

    const upd = await call(`bank-accounts/${b.body.account_id}`, 'PUT', { is_default: true, account_name: 'حساب الشركة' });
    assert.strictEqual(upd.status, 200, JSON.stringify(upd.body));
    assert.strictEqual(Number(d.prepare('SELECT is_default FROM bank_accounts WHERE id = ?').get(a.body.account_id).is_default), 0);
    assert.strictEqual(Number(d.prepare('SELECT is_default FROM bank_accounts WHERE id = ?').get(b.body.account_id).is_default), 1);
    assert.strictEqual(d.prepare('SELECT account_name FROM bank_accounts WHERE id = ?').get(b.body.account_id).account_name, 'حساب الشركة');

    const missing = await call('bank-accounts/9999', 'PUT', { bank_name: 'x' });
    assert.strictEqual(missing.status, 404);
  });
});

// ══════════════════════════════════════════════════════════════════
// درج الكاش
// ══════════════════════════════════════════════════════════════════

test('t-WLT-9: رصيد الدرج — البيع النقدي مرة واحدة، والمسحوب والوارد كما هما', async () => {
  await fresh(async ({ call, d }) => {
    const today = d.prepare("SELECT date('now','localtime') d").get().d;

    const device = Number(d.prepare(
      `INSERT INTO devices (type, model, condition, purchase_cost, expected_price, status, branch_id)
       VALUES ('mobile','موديل','new', 500, 1000, 'in_stock', 1)`
    ).run().lastInsertRowid);

    // بيع نقدي مكتمل ٤٠٠ مدفوع فورًا، وبيع آجل لا يخصّ الدرج
    d.prepare(`INSERT INTO sales (device_id, sell_price, paid_now, status, invoice_number, payment_method, branch_id, created_at)
      VALUES (?, 400, 400, 'completed', 'S-1', 'cash', 1, ?)`).run(device, `${today} 09:00:00`);
    d.prepare(`INSERT INTO sales (device_id, sell_price, paid_now, status, invoice_number, payment_method, branch_id, created_at)
      VALUES (?, 900, 0, 'completed', 'S-2', 'credit', 1, ?)`).run(device, `${today} 09:10:00`);

    // `sale` في دفتر الدرج مكتوب أيضًا — يجب ألّا يُعدّ مرتين
    d.prepare(`INSERT INTO cash_ledger(kind, amount, ref, wallet_type, branch_id, created_at)
      VALUES ('in', 400, 'sale', 'cash', 1, ?)`).run(`${today} 09:00:00`);
    // وارد من الخزنة ١٠٠، ومسحوب ٥٠
    d.prepare(`INSERT INTO cash_ledger(kind, amount, ref, wallet_type, branch_id, created_at)
      VALUES ('in', 100, 'safe_withdraw', 'cash', 1, ?)`).run(`${today} 10:00:00`);
    d.prepare(`INSERT INTO cash_ledger(kind, amount, ref, wallet_type, branch_id, created_at)
      VALUES ('out', 50, 'expense', 'cash', 1, ?)`).run(`${today} 11:00:00`);

    const res = await call('cash-drawer-balance');
    assert.strictEqual(res.status, 200, JSON.stringify(res.body));
    // ٤٠٠ (بيع مرة واحدة) + ١٠٠ − ٥٠ = ٤٥٠
    assert.strictEqual(res.body.balance, 450);
  });
});

test('t-WLT-10: تحويل للدرج — صفّان متطابقان في المبلغ، ويُرفض فوق الرصيد', async () => {
  await fresh(async ({ call, d }) => {
    await call('payment-wallets'); // يزرع محفظة الكاش الافتراضية
    const cashW = Number(d.prepare(
      "SELECT id FROM payment_wallets WHERE type = 'cash' AND is_default = 1"
    ).get().id);

    const empty = await call('transfer-to-cash-drawer', 'POST', { amount: 100 });
    assert.strictEqual(empty.status, 400, JSON.stringify(empty.body));
    assert.match(empty.body.error, /غير كافٍ/);

    d.prepare(`INSERT INTO safe_transactions(type, amount, wallet_type, wallet_id, branch_id, sub_type)
      VALUES ('deposit', 1000, 'cash', ?, 1, 'capital')`).run(cashW);

    const ok = await call('transfer-to-cash-drawer', 'POST', { amount: 250, notes: 'عهدة' });
    assert.strictEqual(ok.status, 200, JSON.stringify(ok.body));
    assert.strictEqual(ok.body.amount, 250);
    assert.strictEqual(ok.body.wallet_id, cashW);

    const out = d.prepare(
      "SELECT * FROM safe_transactions WHERE sub_type = 'to_cash_drawer'"
    ).get();
    assert.ok(out, 'سحب في الخزنة');
    assert.strictEqual(out.type, 'withdrawal');
    assert.strictEqual(out.amount, 250);
    assert.strictEqual(out.wallet_id, cashW);

    const inn = d.prepare("SELECT * FROM cash_ledger WHERE ref = 'safe_withdraw'").get();
    assert.ok(inn, 'داخل في الدرج');
    assert.strictEqual(inn.kind, 'in');
    assert.strictEqual(inn.amount, 250);
    assert.strictEqual(inn.wallet_id, cashW);
    assert.strictEqual(inn.note, 'عهدة');

    // الرصيد بعد التحويل ٧٥٠ ⇒ طلب ٨٠٠ يُرفض بلا كتابة
    const over = await call('transfer-to-cash-drawer', 'POST', { amount: 800 });
    assert.strictEqual(over.status, 400, JSON.stringify(over.body));
    assert.strictEqual(
      d.prepare("SELECT COUNT(*) c FROM safe_transactions WHERE sub_type = 'to_cash_drawer'").get().c, 1
    );
  });
});

test('t-WLT-11: التحويل بإذن — مدير بلا باسورد، وغير المدير بباسورد المدير', async () => {
  await fresh(async ({ call, d, mid, drawer }) => {
    await call('payment-wallets');
    const cashW = Number(d.prepare(
      "SELECT id FROM payment_wallets WHERE type = 'cash' AND is_default = 1"
    ).get().id);
    d.prepare(`INSERT INTO safe_transactions(type, amount, wallet_type, wallet_id, branch_id)
      VALUES ('deposit', 1000, 'cash', ?, 1)`).run(cashW);

    // ── الطبقة (١): البوابة ─────────────────────────────────────────
    // `safe-to-drawer-transfer` يحكمه `cash_ledger:write` في سجل الأصل
    // (`db/middleware.js` → `authz.gen.json`)، والمدير هنا لا يملكه. فالمدير
    // يُرفَض **قبل** الوصول إلى فحص الباسورد — وهذا سلوك الأصل نفسه لا اختلاف.
    const gate = await call('safe-to-drawer-transfer', 'POST', { amount: 100 }, mid);
    assert.strictEqual(gate.status, 403, JSON.stringify(gate.body));
    assert.strictEqual(
      d.prepare("SELECT COUNT(*) c FROM safe_transactions WHERE reference_type = 'drawer_transfer'").get().c, 0,
      'لا كتابة عند الرفض'
    );

    // ── الطبقة (٢): فحص الباسورد داخل الشريحة ──────────────────────
    const asManager = { role: 'manager', username: 'mgr', userId: null };

    assert.throws(
      () => drawer.safeToDrawer({ amount: 100 }, asManager),
      (e) => e.code === 'E_FORBIDDEN' && /باسورد المدير/.test(e.message),
      'غير المدير بلا باسورد مرفوض'
    );
    assert.throws(
      () => drawer.safeToDrawer({ amount: 100, admin_password: 'غلط' }, asManager),
      (e) => e.code === 'E_FORBIDDEN' && /غير صحيح/.test(e.message),
      'باسورد خاطئ مرفوض'
    );

    const byPassword = drawer.safeToDrawer(
      { amount: 100, admin_password: 'owner-1234', reason: 'عهدة كاشير' },
      asManager
    );
    assert.strictEqual(byPassword.success, true);
    assert.match(byPassword.message, /100\.00/);

    // ── الطبقة (٣): المدير عبر المسار ───────────────────────────────
    const asAdmin = await call('safe-to-drawer-transfer', 'POST', { amount: 50, reason: 'عهدة تانية' });
    assert.strictEqual(asAdmin.status, 200, JSON.stringify(asAdmin.body));

    const rows = d.prepare(
      "SELECT * FROM safe_transactions WHERE reference_type = 'drawer_transfer' ORDER BY id"
    ).all();
    assert.strictEqual(rows.length, 2);
    assert.strictEqual(rows[0].amount, 100);
    assert.strictEqual(rows[0].created_by, 'mgr');
    assert.strictEqual(rows[0].description, 'عهدة كاشير');
    assert.strictEqual(rows[1].created_by, 'owner');

    const ledger = d.prepare("SELECT COUNT(*) c FROM cash_ledger WHERE ref = 'safe_withdraw'").get().c;
    assert.strictEqual(ledger, 2, 'كل تحويل له صفّ داخل في الدرج');
  });
});
